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
  const movie = await parseMovieFile(new Uint8Array(fs.readFileSync(path.join(root, file))), file)
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.preparePowerOnTitle()
  const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  const player = new MoviePlayer(movie)
  let lagFrames = 0
  let lastArea = -1
  let lastWorld = -1
  let lastLevel = -1
  while (!player.finished) {
    const before = player.frameIndex
    const result = player.step(game, audio)
    if (!result) break
    if (!result.ranNmi) lagFrames++
    if (game.worldNumber !== lastWorld || game.levelNumber !== lastLevel || game.currentAreaNumber !== lastArea) {
      console.log(`frame ${player.frameIndex}: world ${game.worldNumber + 1}-${game.levelNumber + 1} area ${game.currentAreaNumber} screen=${game.screen} castleEndTask=${game.attempt.castleEndTask ?? '-'}`)
      lastWorld = game.worldNumber; lastLevel = game.levelNumber; lastArea = game.currentAreaNumber
    }
    void before
  }
  console.log(`DONE ${file}: frames=${player.frameIndex} lagFrames=${lagFrames} screen=${game.screen} world=${game.worldNumber + 1}-${game.levelNumber + 1} area=${game.currentAreaNumber} castleEndTask=${game.attempt.castleEndTask ?? '-'} player=(${game.attempt.player.x},${game.attempt.player.y}) lives=${game.lives} coins=${game.coins} score=${game.score}`)
}

main().catch((e) => { console.error(e); process.exit(1) })
