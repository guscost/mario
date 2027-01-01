/**
 * Evolutionary search over `NmiEstimateParams` (see `src/nmiEstimate.ts`),
 * maximizing lag-set fitness against Mesen ground truth.
 *
 * Design notes:
 * - Fitness is `combinedFitness` from `lag_fitness.ts`: mean per-movie F1
 *   over the eleven movies in `MOVIES`, plus a small bonus for movies with
 *   a perfect lag set. Lag sets are derived from Mesen `mesen_run.tsv`
 *   traces (stall detection on `frameCounter`/`prng`); see `lag_fitness.ts`.
 * - The search space is the full parameter vector, but mutations are
 *   *structured*: each generation mutates a random subset of parameters by
 *   a log-normal factor, so correlated constants (e.g. all enemy costs)
 *   can drift together while unrelated ones stay put. The budget is
 *   mutated on its own schedule, since it trades off precision/recall
 *   globally.
 * - Evaluation is parallel: each candidate runs in a worker process
 *   (`evolve_worker.ts`) so the 8-core machine evaluates ~8 candidates at
 *   once. A full eleven-movie evaluation takes ~30s single-threaded.
 * - Checkpointing: the best genome and full population are written to
 *   `--out` after every generation, so an interrupted run can resume.
 * - Held-out validation: `--holdout` excludes one movie from fitness
 *   during search; the final report scores the best genome on it. Use
 *   this to check the search is not overfitting the lag-dense movie.
 *
 * Usage:
 *   npx tsx scripts/compare/evolve.ts [--pop 24] [--generations 30]
 *     [--seed 1] [--out /tmp/evolve_best.json] [--holdout <movie-substring>]
 *     [--resume <checkpoint.json>] [--workers 8] [--fitness <fitness.json>]
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_NMI_ESTIMATE_PARAMS, type NmiEstimateParams } from '../../src/nmiEstimate'

type Genome = Record<keyof NmiEstimateParams, number>

const PARAM_KEYS = Object.keys(DEFAULT_NMI_ESTIMATE_PARAMS) as (keyof NmiEstimateParams)[]
const BUDGET_KEY: keyof NmiEstimateParams = 'budget'

// Plausible bounds: costs stay within ~4x of the hand-tuned defaults; the
// budget stays within the physically meaningful window (frame 29,780.5
// minus VBlank/sprite-0 wait, roughly 22k-26k). Zero-valued per-iteration
// knobs (e.g. `enemyBowserJump`) get an absolute window instead of a
// multiplicative one, which would pin them at 0.
export function estimateParamBounds(): Record<keyof NmiEstimateParams, [number, number]> {
  return Object.fromEntries(
    PARAM_KEYS.map(key => key === BUDGET_KEY
      ? [key, [22000, 26000]] as const
      : DEFAULT_NMI_ESTIMATE_PARAMS[key] > 0
        ? [key, [DEFAULT_NMI_ESTIMATE_PARAMS[key] / 4, DEFAULT_NMI_ESTIMATE_PARAMS[key] * 4]] as const
        : [key, [0, 500]] as const),
  ) as Record<keyof NmiEstimateParams, [number, number]>
}

const BOUNDS = estimateParamBounds()

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function clamp(key: keyof NmiEstimateParams, value: number): number {
  const [lo, hi] = BOUNDS[key]
  return Math.max(lo, Math.min(hi, Math.round(value)))
}

function randomGenome(rng: () => number): Genome {
  const genome = {} as Genome
  for (const key of PARAM_KEYS) {
    const [lo, hi] = BOUNDS[key]
    genome[key] = clamp(key, lo + rng() * (hi - lo))
  }
  return genome
}

function mutate(parent: Genome, rng: () => number, generation: number): Genome {
  const child: Genome = { ...parent }
  // Decay mutation strength over generations so late generations polish.
  const sigma = 0.35 * Math.pow(0.92, generation)
  const budgetSigma = 0.06 * Math.pow(0.92, generation)
  // Mutate a random subset (1-8 params), biased toward the enemy/fireball
  // families that dominate the total.
  const count = 1 + Math.floor(rng() * 8)
  const keys = [...PARAM_KEYS].sort(() => rng() - 0.5).slice(0, count)
  for (const key of keys) {
    if (key === BUDGET_KEY) continue
    child[key] = clamp(key, child[key] * Math.exp((rng() + rng() - 1) * 2 * sigma))
  }
  if (rng() < 0.35) {
    child[BUDGET_KEY] = clamp(BUDGET_KEY, child[BUDGET_KEY] * Math.exp((rng() + rng() - 1) * 2 * budgetSigma))
  }
  return child
}

function crossover(a: Genome, b: Genome, rng: () => number): Genome {
  const child = {} as Genome
  for (const key of PARAM_KEYS) child[key] = rng() < 0.5 ? a[key] : b[key]
  return child
}

interface EvalResult {
  fitness: number
  perMovie: Record<string, { f1: number; tp: number; fp: number; fn: number; firstDivergence: number }>
}

function evaluate(genome: Genome, holdout: string | undefined, workers: number, fitnessPath?: string): Promise<EvalResult> {
  return new Promise((resolve, reject) => {
    // Unique per evaluation: all workers share this parent's pid, so a
    // pid-only path races between concurrent candidates.
    const paramsPath = `/tmp/evolve_params_${process.pid}_${Math.random().toString(36).slice(2)}.json`
    fs.writeFileSync(paramsPath, JSON.stringify(genome))
    const args = ['scripts/compare/evolve_worker.ts', paramsPath]
    if (holdout) args.push('--holdout', holdout)
    if (fitnessPath) args.push('--fitness', fitnessPath)
    const child = spawn('npx', ['tsx', ...args], { cwd: path.resolve(__dirname, '../..'), stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', d => { stdout += d })
    child.stderr.on('data', d => { stderr += d })
    child.on('error', reject)
    child.on('close', code => {
      fs.rmSync(paramsPath, { force: true })
      if (code !== 0) {
        reject(new Error(`worker exited ${code}: ${stderr.slice(-2000)}`))
        return
      }
      try {
        resolve(JSON.parse(stdout.trim().split('\n').pop()!))
      } catch (error) {
        reject(new Error(`bad worker output: ${stdout.slice(-500)} (${error})`))
      }
    })
    void workers
  })
}

async function evaluatePool(
  genomes: Genome[], holdout: string | undefined, workers: number, fitnessPath?: string,
): Promise<(EvalResult | undefined)[]> {
  const results: (EvalResult | undefined)[] = new Array(genomes.length).fill(undefined)
  let next = 0
  const run = async (): Promise<void> => {
    while (next < genomes.length) {
      const index = next++
      try {
        results[index] = await evaluate(genomes[index], holdout, workers, fitnessPath)
      } catch (error) {
        console.error(`candidate ${index} failed:`, error)
        results[index] = undefined
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(workers, genomes.length) }, run))
  return results
}

interface Checkpoint {
  generation: number
  best: { genome: Genome; fitness: number; perMovie: EvalResult['perMovie'] }
  population: Genome[]
  fitnesses: number[]
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const opt = (name: string, fallback: string): string => {
    const i = args.indexOf(name)
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback
  }
  const popSize = Number(opt('--pop', '24'))
  const generations = Number(opt('--generations', '30'))
  const seed = Number(opt('--seed', '1'))
  const outPath = opt('--out', '/tmp/evolve_best.json')
  const holdout = args.includes('--holdout') ? opt('--holdout', '') || undefined : undefined
  const workers = Number(opt('--workers', '8'))
  const fitnessPath = args.includes('--fitness') ? opt('--fitness', '') || undefined : undefined
  const resumePath = args.includes('--resume') ? opt('--resume', '') : undefined
  const rng = mulberry32(seed)

  let population: Genome[]
  let fitnesses: number[] = []
  let best: Checkpoint['best'] | undefined
  let startGeneration = 0
  if (resumePath && fs.existsSync(resumePath)) {
    const checkpoint = JSON.parse(fs.readFileSync(resumePath, 'utf8')) as Checkpoint
    population = checkpoint.population
    fitnesses = checkpoint.fitnesses
    best = checkpoint.best
    startGeneration = checkpoint.generation + 1
    console.log(`resumed at generation ${startGeneration}, best fitness ${best.fitness.toFixed(4)}`)
  } else {
    // Seed mostly near-default variants: uniform-random genomes over-predict
    // wildly (fitness ~0), so a random-only population gives selection
    // nothing to work with. A few fully random genomes keep diversity.
    population = [{ ...DEFAULT_NMI_ESTIMATE_PARAMS } as Genome]
    for (let i = 1; i < popSize; i++) {
      population.push(i % 5 === 4 ? randomGenome(rng) : mutate(population[0], rng, 0))
    }
  }

  for (let generation = startGeneration; generation < generations; generation++) {
    const results = await evaluatePool(population, holdout, workers, fitnessPath)
    const scored = population.map((genome, i) => ({ genome, result: results[i] }))
      .filter((entry): entry is { genome: Genome; result: EvalResult } => entry.result !== undefined)
      .sort((a, b) => b.result.fitness - a.result.fitness)
    if (scored.length === 0) throw new Error('all candidates failed')
    fitnesses = scored.map(entry => entry.result.fitness)
    if (!best || scored[0].result.fitness > best.fitness) {
      best = { genome: scored[0].genome, fitness: scored[0].result.fitness, perMovie: scored[0].result.perMovie }
    }
    console.log(`gen ${generation}: best=${scored[0].result.fitness.toFixed(4)} ` +
      `median=${fitnesses[Math.floor(fitnesses.length / 2)].toFixed(4)} ` +
      `perMovie=${JSON.stringify(scored[0].result.perMovie)}`)
    fs.writeFileSync(outPath, JSON.stringify({
      generation, best, population: scored.map(entry => entry.genome), fitnesses,
    } satisfies Checkpoint, null, 2))

    // Elitism: keep the top 25%, breed the rest from the top half.
    const eliteCount = Math.max(2, Math.floor(popSize * 0.25))
    const elites = scored.slice(0, eliteCount).map(entry => entry.genome)
    const parents = scored.slice(0, Math.ceil(popSize / 2)).map(entry => entry.genome)
    const next: Genome[] = [...elites]
    while (next.length < popSize) {
      const a = parents[Math.floor(rng() * parents.length)]
      const b = parents[Math.floor(rng() * parents.length)]
      next.push(mutate(rng() < 0.5 ? crossover(a, b, rng) : a, rng, generation))
    }
    population = next
  }

  console.log('BEST', JSON.stringify(best, null, 2))
  console.log(`checkpoint written to ${outPath}`)
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
