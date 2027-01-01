import assert from 'node:assert/strict'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { loadRomData } from '/Users/gus/Documents/GitHub/mario/src/romLoader'
import { resolveAreaData } from '/Users/gus/Documents/GitHub/mario/src/areaPointer'
import { MoviePlayer, parseMovieFile } from '/Users/gus/Documents/GitHub/mario/src/movie'
import { WorldOneGame } from '/Users/gus/Documents/GitHub/mario/src/worldOneGame'
import { GameAudio } from '/Users/gus/Documents/GitHub/mario/src/gameAudio'
import { areaMusicTracks, eventMusicTracks } from '/Users/gus/Documents/GitHub/mario/src/constants/musicData'
import { A_Button, B_Button, Left_Dir, Right_Dir } from '/Users/gus/Documents/GitHub/mario/src/constants/gameConstants'
import { PlayerState } from '/Users/gus/Documents/GitHub/mario/src/player'

async function main() {
  loadRomData(fs.readFileSync('www/smb.nes'))
  const root = '/Users/gus/.copilot/session-state/e74cf3d0-d453-4640-9858-e8e1d553986d/files'
  const name = 'small-fire-candidate.fm2'
  const template = fs.readFileSync(`${root}/${name}`)
  const movie = await parseMovieFile(template, name)
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.preparePowerOnTitle()
  const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  const neutral = { buttons: 0, buttons2: 0, power: false, reset: false }
  const frames = [...movie.frames.slice(0, 10380), ...Array(2600).fill(neutral)]
  const tape = new MoviePlayer({ header: movie.header, frames })
  const step = (buttons: number, count = 1) => {
    for (let i = 0; i < count; i++) {
      assert.ok(!tape.finished)
      frames[tape.frameIndex] = { ...neutral, buttons }
      tape.step(game, audio)
    }
  }
  while (tape.frameIndex < 10380) tape.step(game, audio)
  while (game.worldNumber === 0 || game.screen !== 'playing' || game.attempt.entranceActive) step(0)
  const a = game.attempt
  const p = a.player
  const trace = () => {
    const item = a.blockObjects.powerUp['item']
    console.log(tape.frameIndex, [p.x, p.y, p.xSpeed, p.ySpeed, p.form, p.isBig, p.state, a.scrollX],
      item ? [item.kind, item.x, item.y, item.state] : undefined,
      a.enemies['slots'].filter(e => !!e && typeof e === 'object' && 'shellChain' in e && Math.abs(e.x - p.x) < 110)
        .map(e => [e.id, e.x, e.y, e.state]))
  }
  trace()
  while (p.x < 219) step(Right_Dir | B_Button)
  const approach = (x: number) => {
    for (let i = 0; i < 250; i++) {
      const dx = x - p.x
      if (Math.abs(dx) <= 2 && Math.abs(p.xSpeed) < 2) return
      const braking = Math.abs(p.xSpeed) < 5 ? 1 : Math.ceil(p.xSpeed * p.xSpeed / 39)
      step(Math.abs(dx) <= braking && Math.sign(dx) === Math.sign(p.xSpeed) ? 0 : dx < 0 ? Left_Dir : Right_Dir)
    }
    throw new Error('Approach timed out')
  }
  approach(253)
  trace()
  step(A_Button, 30)
  trace()
  let last = ''
  for (let i = 0; i < 150 && p.form === 'small'; i++) {
    const item = a.blockObjects.powerUp['item']
    const key = [p.form, item?.state, Math.floor(p.x / 8), Math.floor(p.y / 8)].join('/')
    if (key !== last) trace()
    last = key
    const move = !item || Math.abs(item.x - p.x) < 4 ? 0 : item.x > p.x ? Right_Dir : Left_Dir
    const jump = item && item.y < p.y - 12 && p.state === PlayerState.Grounded && i % 10 === 0 ? A_Button : 0
    step(move | jump)
  }
  trace()
  assert.equal(p.form, 'big')
  step(0, 62)
  assert.equal(p.isBig, false)
  const runTo = (x: number, jump = false) => {
    let jumpHeld = false
    for (let i = 0; i < 400 && p.x < x; i++) {
      if (p.state === PlayerState.Grounded) jumpHeld = jump && !jumpHeld
      step(Right_Dir | B_Button | (jumpHeld ? A_Button : 0))
      if (p.form !== 'big') { trace(); throw new Error('Lost power-up') }
    }
    trace()
    assert.ok(p.x >= x, 'Could not reach ' + x)
  }
  runTo(796, true)
  runTo(810)
  approach(811)
  trace()
  const steerAt = Number(process.argv[2] ?? 33)
  step(A_Button, steerAt)
  step(A_Button | Left_Dir, 52 - steerAt)
  trace()
  approach(786)
  trace()
  approach(845)
  trace()
  step(A_Button, 35)
  trace()
  if (p.form !== 'big') throw new Error('Lost power-up at flower')
  approach(829)
  step(0, 1)
  trace()
  for (let i = 0; i < 52 && p.form === 'big'; i++) {
    step(A_Button | (p.x < 846 ? Right_Dir : 0))
    if (i % 5 === 0) trace()
  }
  trace()
  assert.equal(p.form, 'fire')
  assert.equal(p.isBig, false)
  step(0, 66)
  step(B_Button)
  assert.equal(a.fireballs.estimateCounts.spawned, 1)
  step(0, 7)
  assert.equal(a.fireballs.sprites.some(sprite => sprite.kind === 'fireball'), true)
  trace()
  const sourceHeader = template.toString('utf8').split(/\r?\n/)
  const header = sourceHeader.slice(0, sourceHeader.findIndex(line => line.startsWith('|')))
    .map(line => line.startsWith('guid ') ? `guid ${randomUUID().toUpperCase()}` : line)
  header.push('comment Branches from flamexx\'s smb1 playaround2 at frame 10271.',
    'comment An axe-adjacent Bowser hit, then two World 2-1 pickups, produce Small Fire Mario without RAM edits.')
  const format = 'RLDUTSBA'
  const rows = frames.slice(0, tape.frameIndex).map(frame =>
    `|0|${[...format].map((letter, index) => (frame.buttons & (1 << index)) !== 0 ? letter : '.').join('')}|||`)
  fs.writeFileSync(`${root}/small-fire-complete.fm2`, [...header, ...rows].join('\n') + '\n')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
