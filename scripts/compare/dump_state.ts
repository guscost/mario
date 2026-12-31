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
  const maxFrame = Number(process.argv[3] ?? 1e9)
  const movie = await parseMovieFile(new Uint8Array(fs.readFileSync(path.join(root, file))), file)
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.preparePowerOnTitle()
  const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  const player = new MoviePlayer(movie)
  const out: string[] = []
  while (!player.finished && player.frameIndex <= maxFrame) {
    const result = player.step(game, audio)
    if (!result) break
    const p = game.attempt.player
    out.push([
      player.frameIndex, result.ranNmi ? 1 : 0, game.screen, game.worldNumber, game.levelNumber,
      game.currentAreaNumber, game.frameCounterValue, game.intervalControlValue,
      p.x, p.y, p.state, p.xSpeed, p.ySpeed, p.form, game.lives, game.coins,
      game.attempt.scrollX, game.randomRegisterHex, game.attempt.castleEndTask ?? '-',
    ].join('\t'))
  }
  fs.writeFileSync(process.argv[4] ?? '/tmp/dump.tsv', out.join('\n') + '\n')
  console.log('wrote', out.length, 'rows')
}

main().catch((e) => { console.error(e); process.exit(1) })
