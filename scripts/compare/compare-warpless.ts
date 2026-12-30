import fs from 'node:fs'
import path from 'node:path'
import { loadRomData } from '../../src/romLoader'
import { resolveAreaData } from '../../src/areaPointer'
import { MoviePlayer, parseMovieFile } from '../../src/movie'
import { WorldOneGame } from '../../src/worldOneGame'
import { GameAudio } from '../../src/gameAudio'
import { areaMusicTracks, eventMusicTracks } from '../../src/constants/musicData'
import { parseRandomRegisterHex } from '../../src/worldOneGame'

const root = path.resolve(__dirname, '../..')
loadRomData(new Uint8Array(fs.readFileSync(path.join(root, 'www/smb.nes'))))

async function main(): Promise<void> {
const movie = await parseMovieFile(
  new Uint8Array(fs.readFileSync(path.join(root, 'Super Mario Bros. Warpless.fm2'))),
  'Super Mario Bros. Warpless.fm2',
)
console.log('movie frames:', movie.frames.length, 'header:', movie.header)

const game = new WorldOneGame(resolveAreaData(0, 0))
game.preparePowerOnTitle({
  intervalControl: 0x14,
  frameCounter: 0,
  prngSeed: parseRandomRegisterHex('a5000000000000'),
  prngInitialShifts: 1,
  worldSelectUnlocked: false,
})
const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
const player = new MoviePlayer(movie)

interface TraceRow {
  frame: number
  operMode: number
  operModeTask: number
  world: number
  level: number
  area: number
  frameCounter: number
  intervalTimerControl: number
  playerX: number
  playerYHigh: number
  playerY: number
  playerState: number
  playerXSpeed: number
  playerYSpeed: number
  playerStatus: number
  lives: number
  coins: number
  screenLeftX: number
  prng: string
  oam: string
}

const trace = new Map<number, TraceRow>()
for (const line of fs.readFileSync(path.join(root, 'mesen_run.tsv'), 'utf8').split('\n')) {
  if (!line || line.startsWith('frame\t')) continue
  const c = line.split('\t')
  if (c.length < 20) continue
  trace.set(Number(c[0]), {
    frame: Number(c[0]), operMode: Number(c[1]), operModeTask: Number(c[2]),
    world: Number(c[3]), level: Number(c[4]), area: Number(c[5]),
    frameCounter: Number(c[6]), intervalTimerControl: Number(c[7]),
    playerX: Number(c[8]), playerYHigh: Number(c[9]), playerY: Number(c[10]),
    playerState: Number(c[11]), playerXSpeed: Number(c[12]), playerYSpeed: Number(c[13]),
    playerStatus: Number(c[14]), lives: Number(c[15]), coins: Number(c[16]),
    screenLeftX: Number(c[17]), prng: c[18], oam: c[19],
  })
}
console.log('trace rows:', trace.size)

const statusOf = (form: string) => (form === 'fire' ? 2 : form === 'big' ? 1 : 0)

let firstDivergence: number | undefined
let mismatches = 0
const perField = new Map<string, number>()
const firstByField = new Map<string, number>()
const maxFrame = Number(process.argv[2] ?? 67117)

while (!player.finished && player.frameIndex <= maxFrame) {
  const result = player.step(game, audio)
  if (!result) break
  const fm2Frame = player.frameIndex // 1-based FM2 frame number
  if (fm2Frame >= 4950 && fm2Frame <= 5070) {
    const pu = game.attempt.blockObjects.powerUp
    console.log(`[PU] fm2=${fm2Frame} occupied=${pu.occupied} worldX=${pu.worldX} worldY=${pu.worldY} state=${pu.state} sprite=${JSON.stringify(pu.sprite)} player.x=${game.attempt.player.x} player.y=${game.attempt.player.y} form=${game.attempt.player.form} scrollX=${game.attempt.scrollX}`)
  }
  if (fm2Frame >= 22723 && fm2Frame <= 23000) {
    const slots = (game.attempt.enemies as unknown as { slots: unknown[] }).slots
      .map((s: unknown) => s ? `${(s as { constructor: { name: string } }).constructor.name}@x=${(s as { x: number }).x},y=${(s as { y: number }).y}` : 'empty')
      .join(' | ')
    console.log(`[23spawn] fm2=${fm2Frame} screen=${game.screen} world=${game.worldNumber} level=${game.levelNumber} area=${game['areaNumber'] as number} scrollX=${game.attempt.scrollX} player.x=${game.attempt.player.x} slots: ${slots}`)
  }
  if (fm2Frame >= 13600 && fm2Frame <= 13950) {
    const slots = (game.attempt.enemies as unknown as { slots: unknown[] }).slots
    const key = slots.map((s: unknown) => s ? (s as { constructor: { name: string } }).constructor.name : '-').join(',')
    const prev = (globalThis as unknown as { _prevSlots?: string })._prevSlots
    if (prev !== undefined && key !== prev) {
      const spawned = slots.map((s: unknown, i: number) => prev.split(',')[i] === '-' && s ? `slot${i}=${(s as { constructor: { name: string } }).constructor.name}@x=${(s as { x: number }).x},y=${(s as { y: number }).y},xs=${(s as { xSpeed?: number }).xSpeed ?? '?'},xf=${(s as { xPositionFraction?: number }).xPositionFraction ?? '?'}` : undefined).filter(Boolean).join(' ')
      if (spawned) console.log(`[22spawn] fm2=${fm2Frame} player.x=${game.attempt.player.x} player.xs=${game.attempt.player.xSpeed} ${spawned}`)
    }
    ;(globalThis as unknown as { _prevSlots?: string })._prevSlots = key
  }
  if (fm2Frame >= 13655 && fm2Frame <= 13895) {
    const p = game.attempt.player
    const slots = (game.attempt.enemies as unknown as { slots: unknown[] }).slots
      .map((s: unknown) => s ? `${(s as { constructor: { name: string } }).constructor.name}@x=${(s as { x: number }).x},y=${(s as { y: number }).y},ys=${(s as { ySpeed?: number }).ySpeed ?? '?'},mf=${(s as { yMoveForce?: number }).yMoveForce ?? '?'},xs=${(s as { xSpeed?: number }).xSpeed ?? '?'},xf=${(s as { xPositionFraction?: number }).xPositionFraction ?? '?'},yf=${(s as { yPositionFraction?: number }).yPositionFraction ?? '?'},def=${(s as { defeated?: boolean }).defeated ?? '?'}` : 'empty')
      .join(' | ')
    console.log(`[22b] fm2=${fm2Frame} player.x=${p.x} y=${p.y} state=${p.state} xs=${p.xSpeed} ys=${p.ySpeed} scrollX=${game.attempt.scrollX} slots: ${slots}`)
  }
  if (fm2Frame >= 13935 && fm2Frame <= 13950) {
    const p = game.attempt.player
    const slots = (game.attempt.enemies as unknown as { slots: unknown[] }).slots
      .map((s: unknown) => s ? `${(s as { constructor: { name: string } }).constructor.name}@x=${(s as { x: number }).x},y=${(s as { y: number }).y},ys=${(s as { ySpeed?: number }).ySpeed ?? '?'},mf=${(s as { yMoveForce?: number }).yMoveForce ?? '?'},xs=${(s as { xSpeed?: number }).xSpeed ?? '?'}` : 'empty')
      .join(' | ')
    console.log(`[22] fm2=${fm2Frame} player.x=${p.x} y=${p.y} state=${p.state} xs=${p.xSpeed} ys=${p.ySpeed} yFrac=${p.yPositionFraction} yMoveForce=${p.yMoveForce} scrollX=${game.attempt.scrollX} slots: ${slots}`)
  }
  if (fm2Frame >= 14400 && fm2Frame <= 14680) {
    const p = game.attempt.player
    const slots = (game.attempt.enemies as unknown as { slots: unknown[] }).slots
      .map((s: unknown) => s ? `${(s as { constructor: { name: string } }).constructor.name}@x=${(s as { x: number }).x},y=${(s as { y: number }).y},ys=${(s as { ySpeed?: number }).ySpeed ?? '?'},mf=${(s as { yMoveForce?: number }).yMoveForce ?? '?'}` : 'empty')
      .join(' | ')
    console.log(`[23] fm2=${fm2Frame} screen=${game.screen} world=${game.worldNumber} level=${game.levelNumber} area=${game['areaNumber'] as number} player.x=${p.x} y=${p.y} state=${p.state} xs=${p.xSpeed} ys=${p.ySpeed} yFrac=${p.yPositionFraction} yMoveForce=${p.yMoveForce} scrollX=${game.attempt.scrollX} slots: ${slots}`)
  }
  const row = trace.get(fm2Frame)
  if (!row) continue
  // The trace's endFrame callback fires after the NMI for frames that ran one;
  // lag frames (boot / area-init) leave RAM untouched, so only compare ranNmi frames.
  if (!result.ranNmi) continue
  const p = game.attempt.player
  const got: Record<string, number | string> = {
    world: game.worldNumber,
    level: game.levelNumber,
    area: game['areaNumber'] as number,
    frameCounter: game.frameCounterValue,
    intervalTimerControl: game.intervalControlValue,
    playerX: p.x,
    playerYHigh: p.y >> 8,
    playerY: p.y & 0xff,
    playerState: p.state,
    playerXSpeed: p.xSpeed,
    playerYSpeed: p.ySpeed,
    playerStatus: statusOf(p.form),
    lives: game.lives,
    coins: game.coins,
    screenLeftX: game.attempt.scrollX,
    prng: game.randomRegisterHex,
  }
  // During OperMode 0 (title) and OperMode 1 tasks 0-2 (area intro / entrance
  // setup) hardware RAM for player/lives/coins/scroll is still zeroed or
  // pre-initialized; the port pre-constructs the attempt. Only compare those
  // fields once gameplay (OperMode 1, task 3) begins.
  const gameplayFields = new Set(['playerX', 'playerYHigh', 'playerY', 'playerState', 'playerXSpeed', 'playerYSpeed', 'playerStatus', 'lives', 'coins', 'screenLeftX'])
  for (const [field, value] of Object.entries(got)) {
    if (!(row.operMode === 1 && row.operModeTask === 3) && gameplayFields.has(field)) continue
    if (value !== row[field as keyof TraceRow]) {
      mismatches++
      perField.set(field, (perField.get(field) ?? 0) + 1)
      if (!firstByField.has(field)) {
        firstByField.set(field, fm2Frame)
        console.log(`FIRST ${field} DIVERGENCE at FM2 frame ${fm2Frame} (ranNmi=${result.ranNmi})`)
        console.log('  expected:', row[field as keyof TraceRow], 'got:', value)
        console.log('  expected row:', JSON.stringify(row, (k, v) => k === 'oam' ? v.slice(0, 64) + '...' : v))
        console.log('  got:', JSON.stringify(got))
        console.log('  screen:', game.screen, 'areaNumber:', game['areaNumber'] as number,
          'player:', JSON.stringify({ x: p.x, y: p.y, state: p.state, xSpeed: p.xSpeed, ySpeed: p.ySpeed, form: p.form, xFrac: p.xPositionFraction, yFrac: p.yPositionFraction, yMoveForce: p.yMoveForce }))
      }
    }
  }
}

console.log('stopped at FM2 frame', player.frameIndex, 'mismatches:', mismatches)
console.log('per-field mismatches:', Object.fromEntries(perField))
console.log('first divergence per field:', Object.fromEntries(firstByField))

}
main().catch((error) => { console.error(error); process.exit(1) })
