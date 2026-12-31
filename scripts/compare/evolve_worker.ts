/**
 * Single-candidate evaluation worker for `evolve.ts`. Reads a partial
 * `NmiEstimateParams` JSON file, scores it against all movies (optionally
 * excluding a holdout), and prints one JSON line on stdout:
 * `{ fitness, perMovie: { <movie>: { f1, tp, fp, fn, firstDivergence } } }`.
 */
import fs from 'node:fs'
import { combinedFitness, evaluateMovie, MOVIES, resolveFitnessConfig } from './lag_fitness'
import { resolveNmiEstimateParams } from '../../src/nmiEstimate'

async function main(): Promise<void> {
  const paramsPath = process.argv[2]
  if (!paramsPath) throw new Error('usage: evolve_worker.ts <params.json> [--holdout <substring>] [--fitness <fitness.json>]')
  const holdoutIndex = process.argv.indexOf('--holdout')
  const holdout = holdoutIndex >= 0 ? process.argv[holdoutIndex + 1] : undefined
  const fitnessIndex = process.argv.indexOf('--fitness')
  const fitnessConfig = resolveFitnessConfig(
    fitnessIndex >= 0 && process.argv[fitnessIndex + 1]
      ? JSON.parse(fs.readFileSync(process.argv[fitnessIndex + 1], 'utf8')) : undefined,
  )
  const params = resolveNmiEstimateParams(JSON.parse(fs.readFileSync(paramsPath, 'utf8')))
  const specs = MOVIES.filter(spec => !holdout || !spec.file.includes(holdout))
  const results = []
  for (const spec of specs) results.push(await evaluateMovie(spec, params, undefined, fitnessConfig))
  const perMovie: Record<string, { f1: number; tp: number; fp: number; fn: number; firstDivergence: number }> = {}
  for (const result of results) {
    perMovie[result.movie] = {
      f1: result.f1, tp: result.tp, fp: result.fp, fn: result.fn, firstDivergence: result.firstDivergence,
    }
  }
  console.log(JSON.stringify({ fitness: combinedFitness(results, fitnessConfig), perMovie }))
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
