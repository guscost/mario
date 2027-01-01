import fs from 'node:fs'
import path from 'node:path'
import { loadRomData } from '../../src/romLoader'
import { resolveAreaData } from '../../src/areaPointer'
import { MoviePlayer, parseMovieFile } from '../../src/movie'
import { WorldOneGame } from '../../src/worldOneGame'
import { GameAudio } from '../../src/gameAudio'
import { areaMusicTracks, eventMusicTracks } from '../../src/constants/musicData'
import { computeNmiEstimateBreakdown, resolveNmiEstimateParams } from '../../src/nmiEstimate'

const root = '/Users/gus/Documents/GitHub/mario'
loadRomData(new Uint8Array(fs.readFileSync(path.join(root, 'www/smb.nes'))))

async function main(): Promise<void> {
  const file = process.argv[2]
  const target = Number(process.argv[3])
  const params = resolveNmiEstimateParams(
    process.argv[4] ? JSON.parse(fs.readFileSync(process.argv[4], 'utf8')) : undefined,
  )
  const movie = await parseMovieFile(new Uint8Array(fs.readFileSync(path.join(root, file))), file)
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.setEstimateParams(params)
  game.preparePowerOnTitle()
  const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  const player = new MoviePlayer(movie)
  while (!player.finished && player.frameIndex <= target) {
    const result = player.step(game, audio)
    if (!result) break
    if (player.frameIndex >= target - 3 && player.frameIndex <= target) {
      console.log(`--- FM2 frame ${player.frameIndex} ranNmi=${result.ranNmi} overran=${game.nmiOverranOnLastStep} enemyCounts=${JSON.stringify((game.attempt as any).enemies.enemyCounts)}`)
    }
    if (player.frameIndex === target) {
      const a: any = game.attempt
      console.log('frame', player.frameIndex, 'ranNmi', result.ranNmi, 'nmiOverranOnLastStep', game.nmiOverranOnLastStep)
      console.log('estimatedNmiOverran (recomputed)', a.estimatedNmiOverran)
      console.log('playerControl: crouching', a.player.isCrouching, 'scrolled', a.scrolledThisStep, 'scrollLocked', a.scrollLocked, 'xSpeed', a.player.xSpeed, 'state', a.player.state, 'hit', a.blockObjects.hitThisStep, 'shatteredWithCoinAbove', a.blockObjects.shatteredWithCoinAbove, 'collectedCoins', a.blockObjects.collectedCoinsThisStep)
      console.log('fireballCounts', a.fireballs.estimateCounts, 'airBubbles', a.airBubbles !== undefined)
      console.log('enemyCounts', a.enemies.enemyCounts, 'slotFiveState', a.slotFiveState, 'slotFiveIsFlower', a.slotFiveIsFlower)
      console.log('playerGfx', a.player.throwingRows)
      console.log('block: steppedActive', a.blockObjects.steppedActiveBlock, 'hasActive', a.blockObjects.hasActiveBlock, 'steppedShattered', a.blockObjects.steppedShatteredCount, 'wroteTile', a.blockObjects.wroteBlockTileThisStep)
      console.log('miscCounts', a.blockObjects.miscObjects.estimateCounts)
      console.log('cannonCounts', a.enemies.cannonCounts)
      console.log('timerWrote', a.timerWroteThisStep, 'colorWrote', a.colorWroteThisStep)
      console.log('lastStepTask', a.columnStream.lastStepTask, 'parserDue', a.columnStream.parserDue, 'hasPendingRemoval', a.blockObjects.hasPendingRemoval)
      console.log('slots:', a.enemies.slots.map((s: any, i: number) => s ? `${i}:${s.constructor.name}@${s.x},${s.y} state=${s.state ?? ''} id=${s.id ?? ''} ySpeed=${s.ySpeed} frameTimer=${s.frameTimer} defeated=${s.defeated} scorePopup=${s.scorePopup !== undefined}` : `${i}:.`).join(' | '))
      console.log('fireballs:', a.fireballs.slots.map((f: any, i: number) => `${i}:state=${f.state} x=${f.x} y=${f.y}`).join(' | '))
      console.log('player x,y', a.player.x, a.player.y, 'scrollX', a.scrollX, 'phase', a.lastStepPhase)
      console.log('lastEstimateBreakdown', JSON.stringify(a.lastEstimateBreakdown))
      // Recompute from the same inputs the engine used, to confirm the
      // breakdown the harness scores is the one the engine priced.
      const recomputed = computeNmiEstimateBreakdown({
        suppressed: a.castleEndTask !== undefined || a.pipeTransitionComplete || a.cloudExitComplete
          || a.axeContactFrame || a.castleExitDrawHeld,
        isCrouching: a.player.isCrouching,
        scrolledThisStep: a.scrolledThisStep,
        scrollLocked: a.scrollLocked,
        playerXSpeed: a.player.xSpeed,
        playerState: a.player.state,
        hitThisStep: a.blockObjects.hitThisStep,
        shatteredWithCoinAbove: a.blockObjects.shatteredWithCoinAbove,
        collectedCoins: a.blockObjects.collectedCoinsThisStep,
        throwingRows: a.player.throwingRows,
        fireball: a.fireballs.estimateCounts,
        airBubbleSlots: a.airBubbles ? 3 : 0,
        enemy: a.enemies.enemyCounts,
        slotFiveState: a.slotFiveState,
        slotFiveIsFlower: a.slotFiveIsFlower,
        slotFivePhase: a.lastStepPhase,
        steppedActiveBlock: a.blockObjects.steppedActiveBlock,
        hasActiveBlock: a.blockObjects.hasActiveBlock,
        steppedShatteredCount: a.blockObjects.steppedShatteredCount,
        wroteBlockTileThisStep: a.blockObjects.wroteBlockTileThisStep,
        hasPendingRemoval: a.blockObjects.hasPendingRemoval,
        misc: a.blockObjects.miscObjects.estimateCounts,
        cannon: a.enemies.cannonCounts,
        timerWroteThisStep: a.timerWroteThisStep,
        colorWroteThisStep: a.colorWroteThisStep,
        parserTask: a.columnStream.lastStepTask,
      }, params)
      console.log('RECOMPUTED TOTAL', recomputed.total, 'overran', recomputed.overran, JSON.stringify(recomputed))
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
