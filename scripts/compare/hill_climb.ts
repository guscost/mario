/**
 * Coordinate-wise hill climbing over `NmiEstimateParams`, seeded from a
 * genome (default: the hand-tuned defaults). Sweeps each parameter by
 * multiplicative steps, keeps any improvement, and repeats until a full
 * pass finds nothing. Complements `evolve.ts`: the EA explores globally,
 * hill climbing polishes the parameters that actually move the needle.
 *
 * Usage:
 *   npx tsx scripts/compare/hill_climb.ts [--seed <genome.json>]
 *     [--steps 0.05,0.1,0.2] [--passes 3] [--out /tmp/hill_best.json]
 *     [--holdout <movie-substring>] [--workers 8] [--fitness <fitness.json>]
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_NMI_ESTIMATE_PARAMS, type NmiEstimateParams } from '../../src/nmiEstimate'
import { estimateParamBounds } from './evolve'

type Genome = Record<keyof NmiEstimateParams, number>
const PARAM_KEYS = Object.keys(DEFAULT_NMI_ESTIMATE_PARAMS) as (keyof NmiEstimateParams)[]
const BOUNDS = estimateParamBounds()

function clamp(key: keyof NmiEstimateParams, value: number): number {
  const [lo, hi] = BOUNDS[key]
  return Math.max(lo, Math.min(hi, Math.round(value)))
}

interface EvalResult {
  fitness: number
  perMovie: Record<string, { f1: number; tp: number; fp: number; fn: number; firstDivergence: number }>
}

function evaluate(genome: Genome, holdout: string | undefined, fitnessPath?: string): Promise<EvalResult> {
  return new Promise((resolve, reject) => {
    const paramsPath = `/tmp/hill_params_${process.pid}_${Math.random().toString(36).slice(2)}.json`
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
      if (code !== 0) return reject(new Error(`worker exited ${code}: ${stderr.slice(-2000)}`))
      try {
        resolve(JSON.parse(stdout.trim().split('\n').pop()!))
      } catch (error) {
        reject(new Error(`bad worker output: ${stdout.slice(-500)} (${error})`))
      }
    })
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
        results[index] = await evaluate(genomes[index], holdout, fitnessPath)
      } catch (error) {
        console.error(`candidate ${index} failed:`, error)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(workers, genomes.length) }, run))
  return results
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const opt = (name: string, fallback: string): string => {
    const i = args.indexOf(name)
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback
  }
  const seedPath = args.includes('--seed') ? opt('--seed', '') : ''
  const steps = opt('--steps', '0.05,0.1,0.2').split(',').map(Number)
  const maxPasses = Number(opt('--passes', '3'))
  const outPath = opt('--out', '/tmp/hill_best.json')
  const holdout = args.includes('--holdout') ? opt('--holdout', '') || undefined : undefined
  const workers = Number(opt('--workers', '8'))
  const fitnessPath = args.includes('--fitness') ? opt('--fitness', '') || undefined : undefined

  let current: Genome = seedPath && fs.existsSync(seedPath)
    ? { ...DEFAULT_NMI_ESTIMATE_PARAMS, ...JSON.parse(fs.readFileSync(seedPath, 'utf8')) }
    : { ...DEFAULT_NMI_ESTIMATE_PARAMS }
  let currentResult = await evaluate(current, holdout, fitnessPath)
  console.log(`seed fitness=${currentResult.fitness.toFixed(4)} perMovie=${JSON.stringify(currentResult.perMovie)}`)

  for (let pass = 0; pass < maxPasses; pass++) {
    let improved = false
    for (const key of PARAM_KEYS) {
      const candidates: Genome[] = []
      for (const step of steps) {
        // Zero-valued knobs (e.g. `enemyBowserJump`) cannot move
        // multiplicatively; nudge them by an absolute amount instead.
        const deltas = current[key] === 0 ? [-step * 100, step * 100] : [current[key] * (1 - step), current[key] * (1 + step)]
        for (const value of deltas) {
          const candidate: Genome = { ...current, [key]: clamp(key, value) }
          if (candidate[key] !== current[key]) candidates.push(candidate)
        }
      }
      const results = await evaluatePool(candidates, holdout, workers, fitnessPath)
      let bestIndex = -1
      let bestFitness = currentResult.fitness
      results.forEach((result, i) => {
        if (result && result.fitness > bestFitness) {
          bestFitness = result.fitness
          bestIndex = i
        }
      })
      if (bestIndex >= 0) {
        console.log(`pass ${pass}: ${key} ${current[key]} -> ${candidates[bestIndex][key]} fitness ${currentResult.fitness.toFixed(4)} -> ${bestFitness.toFixed(4)}`)
        current = candidates[bestIndex]
        currentResult = results[bestIndex]!
        improved = true
        fs.writeFileSync(outPath, JSON.stringify({ genome: current, fitness: currentResult.fitness, perMovie: currentResult.perMovie }, null, 2))
      }
    }
    console.log(`pass ${pass} done: fitness=${currentResult.fitness.toFixed(4)} improved=${improved}`)
    if (!improved) break
  }
  console.log('BEST', JSON.stringify({ genome: current, fitness: currentResult.fitness, perMovie: currentResult.perMovie }, null, 2))
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
