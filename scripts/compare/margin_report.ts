/**
 * Margin report: for each Mesen lag frame, what did the TS estimate total
 * (and breakdown) look like on the preceding frame? And for predicted
 * false positives, how far over budget were they? This shows which
 * subsystems are under/over-estimated and how much headroom the EA has.
 *
 * Usage: npx tsx scripts/compare/margin_report.ts <movie> <trace.tsv> [params.json]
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
import { deriveMesenLagSet } from './lag_fitness'

const root = path.resolve(__dirname, '../..')
loadRomData(new Uint8Array(fs.readFileSync(path.join(root, 'www/smb.nes'))))

async function main(): Promise<void> {
  const [file, tracePath, paramsPath] = process.argv.slice(2)
  if (!file || !tracePath) throw new Error('usage: margin_report.ts <movie> <trace.tsv> [params.json]')
  const params: NmiEstimateParams = resolveNmiEstimateParams(
    paramsPath ? JSON.parse(fs.readFileSync(paramsPath, 'utf8')) : undefined,
  )
  const movie = await parseMovieFile(new Uint8Array(fs.readFileSync(path.join(root, file))), file)
  const expected = deriveMesenLagSet(tracePath)
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.setEstimateParams(params)
  game.preparePowerOnTitle()
  const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  const player = new MoviePlayer(movie)

  const missed: { frame: number; total: number; breakdown: string }[] = []
  const falsePositives: { frame: number; total: number }[] = []
  const hitTotals: number[] = []
  while (!player.finished) {
    const result = player.step(game, audio)
    if (!result) break
    if (!result.ranNmi) continue
    const breakdown = game.attempt.lastEstimateBreakdown
    if (!breakdown) continue
    const nextFrame = player.frameIndex + 1
    if (expected.has(nextFrame) && !breakdown.overran) {
      missed.push({ frame: nextFrame, total: breakdown.total, breakdown: JSON.stringify(breakdown) })
    } else if (breakdown.overran && !expected.has(nextFrame)) {
      falsePositives.push({ frame: nextFrame, total: breakdown.total })
    } else if (breakdown.overran) {
      hitTotals.push(breakdown.total)
    }
  }
  console.log(`${file}: expected=${expected.size} missed=${missed.length} falsePositives=${falsePositives.length} hits=${hitTotals.length}`)
  console.log('missed margins (budget - total), sorted ascending:')
  for (const m of [...missed].sort((a, b) => (params.budget - a.total) - (params.budget - b.total)).slice(0, 20)) {
    console.log(`  frame ${m.frame}: total=${m.total} margin=${params.budget - m.total} ${m.breakdown}`)
  }
  console.log('false-positive margins (total - budget), sorted descending:')
  for (const f of [...falsePositives].sort((a, b) => b.total - a.total).slice(0, 10)) {
    console.log(`  frame ${f.frame}: total=${f.total} over=${f.total - params.budget}`)
  }
  if (hitTotals.length) {
    console.log(`hit totals: min=${Math.min(...hitTotals)} max=${Math.max(...hitTotals)}`)
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
