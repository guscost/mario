import fs from 'node:fs'
import path from 'node:path'
import { loadRomData } from '../../src/romLoader'
import { resolveAreaData } from '../../src/areaPointer'
import { MoviePlayer, parseMovieFile } from '../../src/movie'
import { GameAudio } from '../../src/gameAudio'
import { areaMusicTracks, eventMusicTracks } from '../../src/constants/musicData'
import { WorldOneGame } from '../../src/worldOneGame'

async function main(): Promise<void> {
  const outDir = process.argv[2] ?? path.resolve(__dirname, 'out')
  const fm2Path = process.argv[3] ?? path.resolve(__dirname, '../../Super Mario Bros. Warpless.fm2')
  const romPath = process.argv[4] ?? path.resolve(__dirname, '../../www/smb.nes')
  fs.mkdirSync(outDir, { recursive: true })
  loadRomData(new Uint8Array(fs.readFileSync(romPath)))
  const movie = await parseMovieFile(new Uint8Array(fs.readFileSync(fm2Path)), path.basename(fm2Path))
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.preparePowerOnTitle()
  const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  const player = new MoviePlayer(movie, { areaInitLagFrames: 0 })
  const operMode = (screen: WorldOneGame['screen']): number =>
    screen === 'title' ? 0 : screen === 'playing' || screen === 'areaTransition' ? 1 : screen === 'gameOver' ? 3 : 2
  const lines: string[] = ['frame,operMode,operTask,frameCounter,interval,prng,world,area,level,lives,score,coins,time,playerX,playerY,playerXSpeed,playerYSpeed,playerXMF,playerYMF,scrollX,scroll32,enemy0X,enemy0Y,enemy0Speed,enemy0State,enemy0Id,enemy1X,enemy1Y,enemy1Speed,enemy1State,enemy1Id,enemy2X,enemy2Y,enemy2Speed,enemy2State,enemy2Id,enemy3X,enemy3Y,enemy3Speed,enemy3State,enemy3Id,enemy4X,enemy4Y,enemy4Speed,enemy4State,enemy4Id,enemy5X,enemy5Y,enemy5Speed,enemy5State,enemy5Id']
  let frame = 0
  while (!player.finished) {
    const result = player.step(game, audio)
    frame++
    if (!result?.ranNmi) continue
    const attempt = game.attempt
    const p = attempt.player
    const slots = (attempt.enemies as unknown as { slots: unknown[] }).slots
    const enemyCols: string[] = []
    for (let slot = 0; slot < 6; slot++) {
      const e = slots[slot] as { x?: number; y?: number; xSpeed?: number; state?: unknown; id?: number } | undefined
      if (e && typeof e.x === 'number') {
        enemyCols.push(String(e.x), String(e.y ?? 0), String(e.xSpeed ?? 0), String(typeof e.state === 'number' ? e.state : 0), String(e.id ?? 0))
      } else {
        enemyCols.push('0', '0', '0', '0', '0')
      }
    }
    lines.push([
      String(frame), String(operMode(game.screen)), '0',
      String(game.frameCounterValue), String(game.intervalControlValue), game.randomRegisterHex,
      String(game.worldNumber), String((game as unknown as { areaNumber: number }).areaNumber), String(game.levelNumber),
      String(game.lives), String(game.score), String(game.coins),
      String(game.time ?? 0),
      String(p.x), String(p.y), String(p.xSpeed), String(p.ySpeed),
      String((p as unknown as { xMoveForce?: number }).xMoveForce ?? 0), String(p.yMoveForce),
      String(attempt.scrollX), String((attempt.scrollX >> 8) & 0xff),
      ...enemyCols,
    ].join(','))
  }
  fs.writeFileSync(path.join(outDir, 'port.csv'), lines.join('\n') + '\n')
  console.log(`wrote ${lines.length - 1} port rows to ${outDir}/port.csv`)

}
main()