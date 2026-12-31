import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { type TestContext } from 'node:test'
import { loadRomData } from '../../src/romLoader'
import { resolveAreaData } from '../../src/areaPointer'
import { BlockBuffer } from '../../src/blockBuffer'
import { B_Button, Left_Dir, Right_Dir } from '../../src/constants/gameConstants'
import { Bowser } from '../../src/constants/enemyIds'
import { MarioPlayer } from '../../src/player'
import { WorldOneGame } from '../../src/worldOneGame'

function resolveTestRomPath(): string {
  const args = process.argv.slice(2)
  const romFlagIndex = args.indexOf('--rom')
  if (romFlagIndex !== -1 && args[romFlagIndex + 1]) {
    return path.resolve(args[romFlagIndex + 1])
  }
  const romFlagEq = args.find(arg => arg.startsWith('--rom='))
  if (romFlagEq) return path.resolve(romFlagEq.slice('--rom='.length))
  const positionalNes = args.find(arg => !arg.startsWith('-') && arg.endsWith('.nes'))
  if (positionalNes) return path.resolve(positionalNes)
  if (process.env.SMB_ROM) return path.resolve(process.env.SMB_ROM)
  return path.resolve(__dirname, '../../www/smb.nes')
}

const TEST_ROM_PATH = resolveTestRomPath()

if (!fs.existsSync(TEST_ROM_PATH)) {
  throw new Error(
    `SMB1 ROM not found at ${TEST_ROM_PATH}. Pass a ROM path via --rom <path> or SMB_ROM=<path>, or place smb.nes in www/.`,
  )
}

export const TEST_ROM_BYTES = new Uint8Array(fs.readFileSync(TEST_ROM_PATH))

loadRomData(TEST_ROM_BYTES)

export function finishIntermission(game: WorldOneGame, buttons = 0): void {
  const screen = game.screen
  assert.ok(screen === 'areaIntro' || screen === 'areaTransition' || screen === 'retry' || screen === 'timeUp')
  const limit = screen === 'areaTransition' ? 24 : screen === 'timeUp' ? 154 : 171
  for (let tick = 0; tick < limit && game.screen === screen; tick++) game.step(buttons)
  assert.notEqual(game.screen, screen)
  if (game.screen === 'playing' && game.attempt.awaitingEntranceSetup) game.step(buttons)
}

export function stagedStandingRetry(area = { ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0xff) }): WorldOneGame {
  const game = new WorldOneGame(area)
  for (let tick = 1; tick <= 16; tick++) game.step()
  game.attempt.player.y = 0x500
  game.step()
  game.step()
  finishIntermission(game)
  game.step()
  game.step()
  assert.equal(game['frameCounter'], 170)
  return game
}

export function flatGround(): BlockBuffer {
  const blocks = new BlockBuffer()
  const column = new Uint8Array(13)
  column[11] = 0x54
  for (let x = 0; x < 32; x++) blocks.writeColumn(x, column)
  return blocks
}

export function slotFiveBowserFixture(game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0x80 | Bowser, 0xff),
  })) {
  const { attempt, attempt: { enemies, player, blockObjects } } = game
  for (let slot = 0; slot < 4; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 512 + slot * 16, y: 160 }))
  const stepAt = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    return game.step()
  }
  stepAt(65)
  const boss = enemies.bowser
  assert.ok(boss?.rearSlot === 5)
  boss.movingDirection = Left_Dir
  return { game, attempt, enemies, player, blockObjects, boss, stepAt }
}

export function recordAudioSources(t: TestContext, clock = { currentTime: 0 }) {
  class RecordedSource {
    buffer?: { duration: number; getChannelData(index: number): Float32Array }
    startedAt?: number
    stoppedAt?: number
    offset = 0
    playbackRate = { value: 1 }
    connect(): void {}
    start(time: number, offset = 0): void {
      this.startedAt = time
      this.offset = offset
    }
    stop(time: number): void { this.stoppedAt = time }
  }
  const sources: RecordedSource[] = []
  const originalContext = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext')
  Object.defineProperty(globalThis, 'AudioContext', {
    configurable: true,
    value: class {
      get currentTime(): number { return clock.currentTime }
      readonly sampleRate = 48000
      readonly state = 'running'
      createBuffer(_channels: number, samples: number, rate: number) {
        const pcm = new Float32Array(samples)
        return { duration: samples / rate, getChannelData: () => pcm }
      }
      createBufferSource() {
        const source = new RecordedSource()
        sources.push(source)
        return source
      }
    },
  })
  t.after(() => {
    if (originalContext) Object.defineProperty(globalThis, 'AudioContext', originalContext)
    else Reflect.deleteProperty(globalThis, 'AudioContext')
  })
  return sources
}

export function makeFireMario(blocks: BlockBuffer, x: number): MarioPlayer {
  const player = new MarioPlayer(x, 176)
  player.growFromMushroom()
  for (let frame = 0; frame < 59; frame++) player.step(blocks)
  player.applyGrowthPowerUp()
  for (let frame = 0; frame < 63; frame++) player.step(blocks)
  return player
}

export function setupWorldOneFlagpole(
  idleTimerUnits = 0, game = new WorldOneGame(resolveAreaData(0, 0)),
): WorldOneGame {
  const { player } = game.attempt
  for (let tick = 0; tick < idleTimerUnits * 24; tick++) game.step()
  for (let tick = 0; tick < 2200 && game.attempt.scrollX < 3024; tick++) {
    // Let ordinary scrolling and parser tasks run while avoiding earlier terrain and enemies.
    player.y = -64
    player.ySpeed = player.yMoveForce = 0
    game.step(Right_Dir | B_Button)
  }
  player.x = 3158
  player.y = 0x68
  player.xSpeed = player.xPositionFraction = player.yPositionFraction = 0
  player.ySpeed = player.yMoveForce = 0
  return game
}

export function streamedCastleFlagFixture(
  full: boolean, enemyData = Uint8Array.of(0xff), objectData = Uint8Array.of(0x6f, 0xa6, 0xfd),
): WorldOneGame {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, objectData, enemyData })
  const { attempt } = game
  attempt.scrollX = 160
  attempt.player.x = 200
  attempt.castleFlagTask = 'raiseFlag'
  if (full) for (let slot = 0; slot < 5; slot++) {
    assert.equal(attempt.enemies.spawnPiranhaPlant({ x: 512 + slot * 16, y: 160 }), true)
  }
  return game
}

export function primeRaisedCastleFlag(attempt: WorldOneGame['attempt']): void {
  const flag = attempt.enemies.castleFlag
  assert.ok(flag)
  flag.y = 0x71
  attempt.castleFlagTask = 'flagRaised'
}
