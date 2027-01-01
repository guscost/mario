import fs from 'node:fs'
import { loadRomData } from '/Users/gus/Documents/GitHub/mario/src/romLoader'
import { resolveAreaData } from '/Users/gus/Documents/GitHub/mario/src/areaPointer'
import { MoviePlayer, parseMovieFile } from '/Users/gus/Documents/GitHub/mario/src/movie'
import { WorldOneGame } from '/Users/gus/Documents/GitHub/mario/src/worldOneGame'
import { GameAudio } from '/Users/gus/Documents/GitHub/mario/src/gameAudio'
import { areaMusicTracks, eventMusicTracks } from '/Users/gus/Documents/GitHub/mario/src/constants/musicData'
import { A_Button, B_Button, Down_Dir, Left_Dir, Right_Dir } from '/Users/gus/Documents/GitHub/mario/src/constants/gameConstants'

async function main() {
  loadRomData(fs.readFileSync('www/smb.nes'))
  const name = 'smb1 playaround2.fm2'
  const movie = await parseMovieFile(fs.readFileSync(`movies/${name}`), name)
  let closest = 100
  const offset = Number(process.argv[2] ?? 0)
  for (const wait of [30, 31, 29, 32, 28]) {
  for (const [brake, braking] of [[25, 20], [29, 14], [29, 20], [21, 20]]) {
    for (const duration of [23, 25, 27, 29, 31, 33, 35, 40]) {
      const jump = 16 + offset
      const resume = 10287 + wait
      const game = new WorldOneGame(resolveAreaData(0, 0))
      game.preparePowerOnTitle()
      const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
      const frames = movie.frames.slice(0, 11500).map((f, i) => {
        const frame = i + 1
        if (frame < 10271) return f
        if (frame < 10287) return { ...f, buttons: Right_Dir | B_Button }
        if (frame < resume) return { ...f, buttons: 0 }
        const steer = frame >= resume + jump + brake && frame < resume + jump + brake + braking ? Left_Dir : Right_Dir
        return { ...f, buttons: steer | B_Button | (frame >= resume + jump && frame < resume + jump + duration ? A_Button : 0) }
      })
      const tape = new MoviePlayer({ header: movie.header, frames })
      while (tape.frameIndex < 10271) tape.step(game, audio)
      let axeFrame = 0
      while (tape.frameIndex < 10650) {
        tape.step(game, audio)
        const a = game.attempt
        if (a.castleEndTask === 'bridgeCollapse' && !axeFrame) {
          axeFrame = tape.frameIndex
          const boss = a.enemies.bowser
          if (boss && !boss.defeated) {
            const gap = Math.abs(boss.x - a.player.x)
            if (gap <= closest) {
              closest = gap
              console.log('live Axe', { wait, brake, braking, axeFrame, player: [a.player.x, a.player.y], boss: [boss.x, boss.y, boss.movingDirection], gap })
            }
          }
        }
        if (a.player.form === 'small') {
          if (a.castleEndTask !== undefined && a.player.isBig) {
            console.log('FOUND', { wait, jump, duration, brake, braking, axeFrame, injuryFrame: tape.frameIndex })
            return
          }
          break
        }
        if (a.castleEndTask === 'setupVictory') break
        if (!axeFrame && a.player.x >= 2260) {
          console.log('PASSED', { wait, brake, braking, frame: tape.frameIndex, p: [a.player.x, a.player.y, a.player.xSpeed] })
          break
        }
      }
      }
    }
  }
  console.log('No match', { closest, offset })
}
main().catch(error => { console.error(error); process.exitCode = 1 })
