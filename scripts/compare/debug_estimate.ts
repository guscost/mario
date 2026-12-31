import fs from 'node:fs'
import path from 'node:path'
import { loadRomData } from '../../src/romLoader'
import { resolveAreaData } from '../../src/areaPointer'
import { MoviePlayer, parseMovieFile } from '../../src/movie'
import { WorldOneGame } from '../../src/worldOneGame'
import { GameAudio } from '../../src/gameAudio'
import { areaMusicTracks, eventMusicTracks } from '../../src/constants/musicData'

const root = '/Users/gus/Documents/GitHub/mario'
loadRomData(new Uint8Array(fs.readFileSync(path.join(root, 'www/smb.nes'))))

async function main(): Promise<void> {
  const file = process.argv[2]
  const target = Number(process.argv[3])
  const movie = await parseMovieFile(new Uint8Array(fs.readFileSync(path.join(root, file))), file)
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.preparePowerOnTitle()
  const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  const player = new MoviePlayer(movie)
  while (!player.finished && player.frameIndex <= target) {
    const result = player.step(game, audio)
    if (!result) break
    if (player.frameIndex >= target - 3 && player.frameIndex <= target) {
      console.log(`--- FM2 frame ${player.frameIndex} ranNmi=${result.ranNmi} overran=${game.nmiOverranOnLastStep} enemyCycles=${(game.attempt as any).enemies.estimatedEnemyCycles}`)
    }
    if (player.frameIndex === target) {
      const a: any = game.attempt
      console.log('frame', player.frameIndex, 'ranNmi', result.ranNmi, 'nmiOverranOnLastStep', game.nmiOverranOnLastStep)
      console.log('estimatedNmiOverran (recomputed)', a.estimatedNmiOverran)
      console.log('playerControl: crouching', a.player.isCrouching, 'scrolled', a.scrolledThisStep, 'scrollLocked', a.scrollLocked, 'xSpeed', a.player.xSpeed, 'state', a.player.state, 'hit', a.blockObjects.hitThisStep)
      console.log('fireballCycles', a.fireballs.estimatedCycles, 'airBubbles', a.airBubbles !== undefined)
      console.log('enemyCycles', a.enemies.estimatedEnemyCycles, 'slotFivePowerUpCycles', a.slotFivePowerUpCycles)
      console.log('playerGfx', a.player.throwingRows)
      console.log('block: steppedActive', a.blockObjects.steppedActiveBlock, 'hasActive', a.blockObjects.hasActiveBlock, 'steppedShattered', a.blockObjects.steppedShatteredCount, 'wroteTile', a.blockObjects.wroteBlockTileThisStep)
      console.log('miscCycles', a.blockObjects.miscObjects.estimatedCycles)
      console.log('cannonCycles', a.enemies.estimatedCannonCycles)
      console.log('timerWrote', a.timerWroteThisStep, 'colorWrote', a.colorWroteThisStep)
      console.log('lastStepTask', a.columnStream.lastStepTask, 'parserDue', a.columnStream.parserDue, 'hasPendingRemoval', a.blockObjects.hasPendingRemoval)
      console.log('slots:', a.enemies.slots.map((s: any, i: number) => s ? `${i}:${s.constructor.name}@${s.x},${s.y} state=${s.state ?? ''} id=${s.id ?? ''} ySpeed=${s.ySpeed} frameTimer=${s.frameTimer} defeated=${s.defeated} scorePopup=${s.scorePopup !== undefined}` : `${i}:.`).join(' | '))
      console.log('miscObjects internals:', JSON.stringify(a.blockObjects.miscObjects, (k, v) => typeof v === 'function' ? undefined : v, 1)?.slice(0, 2000))
      console.log('fireballs:', a.fireballs.slots.map((f: any, i: number) => `${i}:state=${f.state} x=${f.x} y=${f.y}`).join(' | '))
      console.log('miscObjects:', a.blockObjects.miscObjects.objects?.map((o: any) => `${o.constructor.name}@${o.x},${o.y} state=${o.state}`).join(' | '))
      console.log('player x,y', a.player.x, a.player.y, 'scrollX', a.scrollX, 'phase', a.lastStepPhase)
      const pc = (a.player.isCrouching && !a.scrolledThisStep ? 2955 : !a.scrolledThisStep && (a.scrollLocked || a.player.xSpeed === 0) ? 2950 : a.player.state === 0 ? 3230 : 3175) + (a.blockObjects.hitThisStep === 'shattered' ? 1200 : a.blockObjects.hitThisStep === 'bumped' ? 920 : 0)
      const blk = 112 + (a.blockObjects.steppedActiveBlock ? 1080 + (a.blockObjects.hasActiveBlock ? 275 : 0) : 0) + a.blockObjects.steppedShatteredCount * 1000 + (a.blockObjects.wroteBlockTileThisStep && a.blockObjects.hitThisStep === undefined ? 290 : 0)
      const tmr = 111 + (a.timerWroteThisStep ? 297 : 0) + (a.colorWroteThisStep ? 200 : 0)
      const t = a.columnStream.lastStepTask
      const prs = t === 7 || t === 3 ? 2530 : t === 6 || t === 2 ? 2480 : t === 5 || t === 1 ? 2120 : t === 4 ? 145 : t === 0 ? 644 : a.blockObjects.hasPendingRemoval ? 15 : 29
      console.log('MANUAL TOTAL', pc + a.fireballs.estimatedCycles + (a.airBubbles !== undefined ? 450 : 0) + a.enemies.estimatedEnemyCycles + a.slotFivePowerUpCycles + (a.player.throwingRows !== 0 ? 1800 : 1295) + blk + a.blockObjects.miscObjects.estimatedCycles + a.enemies.estimatedCannonCycles + tmr + prs, { pc, blk, tmr, prs, task: t })
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
