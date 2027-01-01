/**
 * Lag-frame fitness harness: replays a movie with given NMI estimate
 * parameters and scores the predicted lag set against Mesen ground truth.
 *
 * Ground truth is derived from a `mesen_run.tsv` trace (see
 * `scripts/compare/checkpoint.sh`): a frame is a lag frame when the
 * end-of-frame `frameCounter` and `prng` are unchanged from the previous
 * row (the NMI was dropped). Only gameplay frames (OperMode 1, task 3)
 * count; boot and area-init lags are modeled separately by `MoviePlayer`.
 *
 * Usage:
 *   npx tsx scripts/compare/lag_fitness.ts <movie> <trace.tsv> [maxFrame] [params.json]
 *   npx tsx scripts/compare/lag_fitness.ts --all [params.json]
 *
 * With `--all`, every movie in `MOVIES` is scored and a combined fitness
 * (mean per-movie F1, with a first-divergence bonus) is printed as JSON.
 * `params.json` is a partial `NmiEstimateParams` override; omit it for the
 * defaults in `src/nmiEstimate.ts`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { loadRomData } from '../../src/romLoader'
import { resolveAreaData } from '../../src/areaPointer'
import { MoviePlayer, parseMovieFile } from '../../src/movie'
import { WorldOneGame } from '../../src/worldOneGame'
import { GameAudio } from '../../src/gameAudio'
import { areaMusicTracks, eventMusicTracks } from '../../src/constants/musicData'
import { resolveNmiEstimateParams, type NmiEstimateParams } from '../../src/nmiEstimate'

const root = path.resolve(__dirname, '../..')
loadRomData(new Uint8Array(fs.readFileSync(path.join(root, 'www/smb.nes'))))

export interface MovieSpec {
  file: string
  trace: string
  /** FM2 frames to replay; defaults to the whole movie. */
  maxFrame?: number
}

export const MOVIES: MovieSpec[] = [
  { file: 'movies/smb1 playaround2.fm2', trace: '/tmp/mesen_run_playaround/mesen_run.tsv' },
  { file: 'movies/SMB1-45403-updated.fm2', trace: '/tmp/mesen_run_43405/mesen_run.tsv' },
  { file: 'movies/Super Mario Bros. Warpless.fm2', trace: '/tmp/mesen_run_warpless/mesen_run.tsv' },
  { file: 'movies/smb_all items, rta rule_NTA2008.fm2', trace: '/tmp/mesen_run_allitems/mesen_run.tsv' },
  { file: 'movies/4-2 playaround.fm2', trace: '/tmp/mesen_run_42playaround/mesen_run.tsv' },
  { file: 'movies/SMB_NoLeft_TAS_HappyLee, Kriller37, Mars608 & KFCMario.fm2', trace: '/tmp/mesen_run_noleft/mesen_run.tsv' },
  { file: 'movies/SMB1_no_wrong_warp_DJ,NTA.fm2', trace: '/tmp/mesen_run_smbnowrongwarp/mesen_run.tsv' },
  { file: 'movies/smbwarpedbysullyrox.fm2', trace: '/tmp/mesen_run_sullyrox/mesen_run.tsv' },
  { file: 'movies/Super Mario Bros.bk2', trace: '/tmp/mesen_run_super_mario_bros/mesen_run.tsv' },
  { file: 'movies/smb1 tas.bk2', trace: '/tmp/mesen_run_smb1_tas/mesen_run.tsv' },
  { file: 'movies/sullyrox-quicknes.bk2', trace: '/tmp/mesen_run_sullyrox_quicknes/mesen_run.tsv' },
]

export function deriveMesenLagSet(tracePath: string): Set<number> {
  const lags = new Set<number>()
  let prev: { frameCounter: string; prng: string } | undefined
  for (const line of fs.readFileSync(tracePath, 'utf8').split('\n')) {
    if (!line || line.startsWith('frame\t')) continue
    const c = line.split('\t')
    if (c.length < 19) continue
    const row = { frameCounter: c[6], prng: c[18] }
    if (prev && row.frameCounter === prev.frameCounter && row.prng === prev.prng
      && c[1] === '1' && c[2] === '3') {
      lags.add(Number(c[0]))
    }
    prev = row
  }
  return lags
}

export interface LagFitness {
  movie: string
  maxFrame: number
  predicted: number[]
  expected: number[]
  tp: number
  fp: number
  fn: number
  precision: number
  recall: number
  f1: number
  /** First FM2 frame where predicted and expected lag sets disagree (0 = perfect). */
  firstDivergence: number
  /** First frame where the TS state diverges from the trace on a compared field. */
  firstStateDivergence: number
  /** Number of compared fields mismatching at firstStateDivergence. */
  firstStateDivergenceFields: number
  /**
   * Margin score in [0, 1] over frames up to the first lag divergence:
   * 1 for a correct over/under call, decaying exponentially with the
   * distance from the budget (scale 500 cycles). Gives the EA a gradient
   * on near-miss frames where binary F1 is flat.
   */
  marginScore: number
  /** Final TS state summary, for completion checks. */
  final: { screen: string; world: number; level: number; area: number; lives: number; coins: number; score: number }
}

export async function evaluateMovie(
  spec: MovieSpec, params: NmiEstimateParams, maxFrame?: number, fitnessConfig: FitnessConfig = DEFAULT_FITNESS_CONFIG,
): Promise<LagFitness> {
  const movie = await parseMovieFile(
    new Uint8Array(fs.readFileSync(path.join(root, spec.file))), spec.file,
  )
  const limit = maxFrame ?? movie.frames.length
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.setEstimateParams(params)
  game.preparePowerOnTitle()
  const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  const player = new MoviePlayer(movie)

  const expected = deriveMesenLagSet(spec.trace)
  const predicted: number[] = []
  let firstStateDivergence = 0
  let firstStateDivergenceFields = 0
  // Margin accumulation stops at the first lag divergence: after that the
  // TS state has desynced from Mesen, so totals are no longer comparable.
  let marginSum = 0
  let marginCount = 0
  let marginActive = true

  // Lightweight state comparison against the trace, mirroring compare_run.ts
  // but only until the first divergence (the EA cares about lag sets; this
  // catches desyncs that lag-set F1 alone would miss).
  const trace = new Map<number, string[]>()
  if (fs.existsSync(spec.trace)) {
    for (const line of fs.readFileSync(spec.trace, 'utf8').split('\n')) {
      if (!line || line.startsWith('frame\t')) continue
      const c = line.split('\t')
      if (c.length >= 19) trace.set(Number(c[0]), c)
    }
  }

  while (!player.finished && player.frameIndex <= limit) {
    const result = player.step(game, audio)
    if (!result) break
    if (!result.ranNmi) continue
    // A gameplay overrun on this frame drops the *next* NMI; boot and
    // area-init lags are modeled separately and are not gameplay lags.
    if (game.nmiOverranOnLastStep) predicted.push(player.frameIndex + 1)
    if (marginActive) {
      const breakdown = game.attempt.lastEstimateBreakdown
      if (breakdown) {
        const nextFrame = player.frameIndex + 1
        const shouldLag = expected.has(nextFrame)
        // Only frames within `marginWindow` cycles of the budget carry
        // signal: far below-budget frames are trivially correct and would
        // let a "predict nothing" genome score a perfect margin. Lag frames
        // count extra, since they are the rare, informative cases.
        if (Math.abs(breakdown.total - params.budget) <= fitnessConfig.marginWindow) {
          const correct = breakdown.overran === shouldLag
          const weight = shouldLag ? fitnessConfig.marginLagWeight : 1
          marginSum += weight * (correct ? 1 : Math.exp(-Math.abs(breakdown.total - params.budget) / fitnessConfig.marginScale))
          marginCount += weight
        }
        if (breakdown.overran !== shouldLag) marginActive = false
      }
    }
    if (firstStateDivergence === 0 && trace.size > 0) {
      const row = trace.get(player.frameIndex)
      // Mesen endFrame rows on the first task-3 frame of each area still
      // show zeroed player RAM (the "zero-frame" artifact); skip those rows.
      if (row && row[1] === '1' && row[2] === '3' && Number(row[8]) > 0 && Number(row[10]) > 0) {
        const p = game.attempt.player
        const got = [
          game.worldNumber, game.levelNumber, game.currentAreaNumber,
          game.frameCounterValue, game.intervalControlValue,
          p.x & 0xffff, (p.y < 0 ? 0 : 1 + (p.y >> 8)) & 0xff, p.y & 0xff,
          p.state, p.xSpeed, p.ySpeed,
          p.isGrowingFromMushroom ? 1 : p.form === 'fire' ? 2 : p.form === 'big' ? 1 : 0,
          game.lives - 1, game.coins, game.attempt.scrollX & 0xffff, game.randomRegisterHex,
        ]
        const want = [
          Number(row[3]), Number(row[4]), Number(row[5]), Number(row[6]), Number(row[7]),
          Number(row[8]), Number(row[9]), Number(row[10]), Number(row[11]), Number(row[12]),
          Number(row[13]), Number(row[14]), Number(row[15]), Number(row[16]), Number(row[17]), row[18],
        ]
        const fields = got.filter((v, i) => v !== want[i]).length
        if (fields > 0) {
          firstStateDivergence = player.frameIndex
          firstStateDivergenceFields = fields
        }
      }
    }
  }

  const predictedSet = new Set(predicted)
  const expectedInRange = [...expected].filter(f => f <= limit)
  const tp = expectedInRange.filter(f => predictedSet.has(f)).length
  const fp = predicted.filter(f => !expected.has(f)).length
  const fn = expectedInRange.length - tp
  const precision = tp + fp === 0 ? 1 : tp / (tp + fp)
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn)
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall)
  const allFrames = [...new Set([...predicted, ...expectedInRange])].sort((a, b) => a - b)
  const firstDivergence = allFrames.find(f => predictedSet.has(f) !== expected.has(f)) ?? 0

  return {
    movie: spec.file, maxFrame: limit, predicted, expected: expectedInRange,
    tp, fp, fn, precision, recall, f1, firstDivergence,
    firstStateDivergence, firstStateDivergenceFields,
    marginScore: marginCount === 0 ? 0 : marginSum / marginCount,
    final: {
      screen: game.screen, world: game.worldNumber + 1, level: game.levelNumber + 1,
      area: game.currentAreaNumber, lives: game.lives, coins: game.coins, score: game.score,
    },
  }
}

/**
 * Tunable fitness knobs, shared by `lag_fitness.ts`, `evolve_worker.ts`,
 * `evolve.ts`, and `hill_climb.ts`. Every field is overridable via a
 * `fitness.json` (partial) or CLI flags; defaults reproduce the original
 * scoring.
 */
export interface FitnessConfig {
  /** Margin window: only frames within this many cycles of the budget score. */
  marginWindow: number
  /** Exponential decay scale (cycles) for wrong-side margin scores. */
  marginScale: number
  /** Weight for lag frames in the margin score (non-lag frames weigh 1). */
  marginLagWeight: number
  /** Weight of mean per-movie F1 in `combinedFitness`. */
  weightMeanF1: number
  /** Weight of pooled micro-F1 in `combinedFitness`. */
  weightMicroF1: number
  /** Weight of mean margin score in `combinedFitness`. */
  weightMargin: number
  /** Weight of the perfect-lag-set bonus in `combinedFitness`. */
  weightPerfect: number
}

export const DEFAULT_FITNESS_CONFIG: FitnessConfig = {
  marginWindow: 3000,
  marginScale: 500,
  marginLagWeight: 2,
  weightMeanF1: 0.4,
  weightMicroF1: 0.4,
  weightMargin: 0.15,
  weightPerfect: 0.05,
}

export function resolveFitnessConfig(overrides?: Partial<FitnessConfig> | null): FitnessConfig {
  return overrides ? { ...DEFAULT_FITNESS_CONFIG, ...overrides } : { ...DEFAULT_FITNESS_CONFIG }
}

export function combinedFitness(results: LagFitness[], config: FitnessConfig = DEFAULT_FITNESS_CONFIG): number {
  if (results.length === 0) return 0
  const meanF1 = results.reduce((sum, r) => sum + r.f1, 0) / results.length
  // Micro-F1 over pooled tp/fp/fn: a candidate that predicts no lags at all
  // scores 0 here even though zero-lag movies give it free macro-F1, so the
  // search cannot win by being conservative.
  const tp = results.reduce((sum, r) => sum + r.tp, 0)
  const fp = results.reduce((sum, r) => sum + r.fp, 0)
  const fn = results.reduce((sum, r) => sum + r.fn, 0)
  const precision = tp + fp === 0 ? 0 : tp / (tp + fp)
  const recall = tp + fn === 0 ? 0 : tp / (tp + fn)
  const microF1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall)
  // Bonus for matching the full lag set (F1 already captures this, but the
  // bonus breaks ties between candidates with equal F1 on lag-dense movies).
  const perfect = results.filter(r => r.firstDivergence === 0).length / results.length
  // Margin term: rewards near-miss totals on the right side of the budget
  // before the first divergence, giving the EA a gradient where binary
  // F1 is flat. Weighted below F1 so exact lag sets still dominate.
  const meanMargin = results.reduce((sum, r) => sum + r.marginScore, 0) / results.length
  return config.weightMeanF1 * meanF1 + config.weightMicroF1 * microF1
    + config.weightMargin * meanMargin + config.weightPerfect * perfect
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const opt = (name: string, fallback?: string): string | undefined => {
    const i = args.indexOf(name)
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback
  }
  const fitnessConfig = resolveFitnessConfig(
    opt('--fitness') ? JSON.parse(fs.readFileSync(opt('--fitness')!, 'utf8')) : undefined,
  )
  if (args[0] === '--all') {
    const params = resolveNmiEstimateParams(
      args[1] ? JSON.parse(fs.readFileSync(args[1], 'utf8')) : undefined,
    )
    const results: LagFitness[] = []
    for (const spec of MOVIES) {
      const result = await evaluateMovie(spec, params, undefined, fitnessConfig)
      results.push(result)
      console.log(`${spec.file}: F1=${result.f1.toFixed(4)} P=${result.precision.toFixed(3)} R=${result.recall.toFixed(3)} ` +
        `tp=${result.tp} fp=${result.fp} fn=${result.fn} firstDiv=${result.firstDivergence} ` +
        `firstStateDiv=${result.firstStateDivergence} final=${JSON.stringify(result.final)}`)
    }
    console.log(JSON.stringify({ fitness: combinedFitness(results, fitnessConfig), results }, null, 2))
    return
  }
  const [file, tracePath, maxFrameArg, paramsPath] = args
  if (!file || !tracePath) {
    console.error('usage: lag_fitness.ts <movie> <trace.tsv> [maxFrame] [params.json] [--fitness <fitness.json>] | --all [params.json] [--fitness <fitness.json>]')
    process.exit(1)
  }
  const params = resolveNmiEstimateParams(
    paramsPath ? JSON.parse(fs.readFileSync(paramsPath, 'utf8')) : undefined,
  )
  const result = await evaluateMovie(
    { file, trace: tracePath }, params, maxFrameArg ? Number(maxFrameArg) : undefined, fitnessConfig,
  )
  console.log(JSON.stringify(result, null, 2))
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
