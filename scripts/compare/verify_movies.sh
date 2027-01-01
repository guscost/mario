npx tsx -e '
import fs from "node:fs"
import path from "node:path"
import { loadRomData } from "./src/romLoader"
import { resolveAreaData } from "./src/areaPointer"
import { MoviePlayer, parseMovieFile } from "./src/movie"
import { WorldOneGame } from "./src/worldOneGame"
import { GameAudio } from "./src/gameAudio"
import { areaMusicTracks, eventMusicTracks } from "./src/constants/musicData"
import { MinusWorld } from "./src/constants/gameConstants"

loadRomData(new Uint8Array(fs.readFileSync("www/smb.nes")))

async function main() {
  for (const file of fs.readdirSync("movies").filter(f => f.endsWith(".bk2") || f.endsWith(".fm2")).sort()) {
    const bytes = new Uint8Array(fs.readFileSync(path.join("movies", file)))
    try {
      const movie = await parseMovieFile(bytes, file)
      const game = new WorldOneGame(resolveAreaData(0, 0))
      game.preparePowerOnTitle()
      const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
      const player = new MoviePlayer(movie)
      let lag = 0
      let axe84 = -1
      while (!player.finished) {
        const res = player.step(game, audio)
        if (!res?.ranNmi) lag++
        if (axe84 < 0 && game.worldNumber === 7 && game.levelNumber === 3 && game.attempt.castleEndTask === "bridgeCollapse") {
          axe84 = player.frameIndex
        }
      }
      const world = game.worldNumber === MinusWorld ? "" : game.worldNumber + 1
      console.log(`${file}: frames=${movie.frames.length} boot=${player.resolvedBootFrames} lag=${lag} screen=${game.screen} world=${world}-${game.levelNumber+1} castleEnd=${game.attempt.castleEndTask ?? "-"} axe84=${axe84} pos=(${game.attempt.player.x},${game.attempt.player.y}) lives=${game.lives} score=${game.score}`)
    } catch (err) {
      console.log(`${file}: REJECTED -> ${(err as Error).message}`)
    }
  }
}
main()
'