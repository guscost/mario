import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { AreaType } from '../../src/areaParser'
import { getAreaDataAddrs, registerAreaData, resolveAreaData } from '../../src/areaPointer'
import { AXE_METATILE } from '../../src/blockBuffer'
import { Sfx_Blast, Sfx_BowserFall, Sfx_BowserFlame, Sfx_BrickShatter, Sfx_EnemySmack, Sfx_Fireball, Sfx_PipeDown_Injury } from '../../src/constants/bitmasks'
import { CastleMusic, EndOfCastleMusic, GameOverMusic, Silence, VictoryMusic } from '../../src/constants/bitmasks'
import { A_Button, B_Button, Left_Dir, Right_Dir, Start_Button } from '../../src/constants/gameConstants'
import { Bloober, Bowser, BowserFlame, BuzzyBeetle, FlyCheepCheepFrenzy, Goomba, GreenKoopa, HammerBro, Lakitu, PiranhaPlant, Podoboo, RedParatroopa, Spiny } from '../../src/constants/enemyIds'
import { NTSC_FRAME_RATE } from '../../src/constants/gameTimers'
import { EnemySystem } from '../../src/enemies'
import { FireballSystem } from '../../src/fireballs'
import { resolveMetatileByte } from '../../src/metatileResolver'
import { decodeTile } from '../../src/chrDecoder'
import { MarioPlayer, PlayerState } from '../../src/player'
import { CastlePaletteData, GroundPaletteData } from '../../src/constants/palettes'
import { resolveAreaPalettes, resolvePalettes } from '../../src/paletteModel'
import { evaluateSpriteScanlines, normalEnemyEntries } from '../../src/spriteEvaluation'
import { bowserDisguiseBankY, bowserFlameTileX, bowserHalfOffscreenY, renderBowserDisguise, renderBowserFlameTile, renderBowserHalf, renderCastleRescue } from '../../src/spriteRenderer'
import { GameAudio } from '../../src/gameAudio'
import { WorldOneGame } from '../../src/worldOneGame'
import { finishIntermission, stagedStandingRetry, flatGround, recordAudioSources, makeFireMario } from './helpers'

function setupBridgeCastle(enemyData: Uint8Array): WorldOneGame {
  const sources = { areaData: [], enemyData: [] }
  registerAreaData(sources, 0x60, Uint8Array.of(0x50, 0x01, 0x0d, 0x44, 0xcd, 0x43, 0xdd, 0x42, 0xfd), enemyData)
  const game = new WorldOneGame(getAreaDataAddrs(0x60, sources), sources)
  game.step()
  game.attempt.scrollX = 48
  game.step()
  game.step()
  return game
}

function touchBridgeAxe(game: WorldOneGame): void {
  const { player } = game.attempt
  player.x = 212
  player.y = 0x67
  player.state = PlayerState.Falling
  player.ySpeed = 1
  game.step()
  assert.equal(game.attempt.castleEndTask, 'bridgeCollapse')
}

function setupVictoryWalk(
  scrollX: number, lockCamera: boolean, enemyData = Uint8Array.of(0xff), world = 0,
  sources: Parameters<typeof registerAreaData>[0] = { areaData: [], enemyData: [] },
): WorldOneGame {
  registerAreaData(sources, 0x60, Uint8Array.of(0x50, 0x01, ...(lockCamera ? [0x3d, 0x46] : []),
    0xdd, 0x42, 0x45, 0x80, 0x65, 0x80, 0xfd), enemyData)
  const game = new WorldOneGame(getAreaDataAddrs(0x60, sources), sources)
  if (world !== 0) {
    game['currentWorld'] = world
    game['startAttempt'](game.attempt.area, 0, true)
  }
  game.step()
  enterVictoryWalk(game, scrollX)
  return game
}

function enterVictoryWalk(game: WorldOneGame, scrollX: number): void {
  const { attempt } = game
  attempt.scrollX = scrollX
  attempt.player.x = 206
  attempt.player.y = 0x67
  attempt.player.state = PlayerState.Falling
  attempt.player.ySpeed = 1
  game.step()
  assert.equal(attempt.castleEndTask, 'bridgeCollapse')
  assert.equal(game.step()?.eventMusic, Silence)
  assert.equal(attempt.castleEndTask, 'setupVictory')
  assert.equal(game.step()?.eventMusic, EndOfCastleMusic)
  assert.equal(attempt.castleEndTask, 'victoryWalk')
  assert.deepEqual([attempt.player.x, attempt.player.y, attempt.scrollX], [206, 104, scrollX])
}

test('Bowser initializes once at the encoded position and reserves the first free rear slot', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0x59, 0x28, 0xff), flatGround())
  enemies.step(0, 0)
  enemies.step(50, 7)
  assert.equal(enemies.bowser, undefined)
  enemies.step(50, 0)
  const boss = enemies.bowser
  assert.deepEqual({ ...boss, hitPoints: boss?.hitPoints }, {
    frontSlot: 0, rearSlot: 1, x: 320, y: 128, originX: 320,
    bodyControls: 0, bridgeCollapseOffset: 0, fireBreathTimer: 0xdf, flameRequested: false, movingDirection: 0xdf,
    feetCounter: 0x20, frameTimer: 0x20, hitPoints: 5, movementSpeed: 2, patrolRange: 0,
    xSpeed: 0, xPositionFraction: 0, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0,
    defeated: false, halves: [
      { screenX: 0, y: 0, playerContact: false }, { screenX: 0, y: 0, playerContact: false },
    ],
  })
  assert.equal(enemies.horizontalPlatforms.length, 1)
  assert.equal(enemies.spawnPiranhaPlant({ x: 450, y: 160 }), true)
  assert.equal(enemies.spawnPiranhaPlant({ x: 466, y: 160 }), true)
  assert.equal(enemies.spawnPiranhaPlant({ x: 482, y: 160 }), false)
  const player = new MarioPlayer(320, 96)
  assert.equal(enemies.hitByFireball(320, 128, 100, player.x), false)
  enemies.step(100, 0, player)
  assert.equal(player.isDying, false)
  enemies.step(400, 0)
  assert.equal(enemies.bowser, boss)
  assert.deepEqual([boss?.y, boss?.hitPoints], [128, 5])
})

test('Bowser front setup retains retired motion bytes through patrol and resets only the written bytes on jump or defeat', () => {
  for (const path of ['jump', 'fireball', 'star'] as const) {
    const data = Uint8Array.of(0x46, 0x80 | RedParatroopa, 0x68, Bowser, 0xff)
    const enemies = new EnemySystem(data, flatGround())
    enemies.step(20, 0)
    const [previous] = enemies.redParatroopas
    assert.ok(previous && enemies['slots'][0] === previous)
    Object.assign(previous, { xSpeed: 16, ySpeed: 2, yMoveForce: 48, xPositionFraction: 0xc0,
      yPositionFraction: 0xff, movingDirection: Left_Dir })
    enemies['eraseSlot'](0)
    const player = new MarioPlayer(160, 176)
    const step = (phase: number) => enemies.step(120, 0, player, false, true, player.x - 120, undefined, 0, phase)
    enemies.step(65, 0, player)
    const boss = enemies.bowser
    assert.ok(boss)
    assert.deepEqual([boss.x, boss.y, boss.movingDirection, boss.frameTimer, boss.hitPoints], [352, 128, 0xdf, 32, 5])
    assert.deepEqual([boss.xSpeed, boss.ySpeed, boss.yMoveForce, boss.xPositionFraction, boss.yPositionFraction], [16, 2, 48, 0xc0, 0xff])
    assert.equal(enemies.sprites.length, 0)
    step(4)
    assert.deepEqual([boss.x, boss.y, boss.xSpeed, boss.ySpeed, boss.yMoveForce, boss.xPositionFraction, boss.yPositionFraction],
      [354, 128, 16, 2, 48, 0xc0, 0xff], 'integer patrol leaves slot physics unchanged')
    assert.equal(enemies.sprites.find(sprite => sprite.bowserPose === 'front')?.x, 234)

    if (path === 'jump') {
      boss.frameTimer = 2
      step(5)
      assert.deepEqual([boss.y, boss.ySpeed, boss.yMoveForce, boss.yPositionFraction], [127, -2, 0, 0xff])
      step(6)
      assert.deepEqual([boss.y, boss.ySpeed, boss.yMoveForce, boss.yPositionFraction], [125, -2, 15, 0xff])
      step(7)
      assert.deepEqual([boss.y, boss.ySpeed, boss.yMoveForce, boss.yPositionFraction], [124, -2, 30, 14])
      assert.equal(boss.xSpeed, 16)
    } else if (path === 'fireball') {
      boss.hitPoints = 1
      assert.equal(enemies.hitByFireball(boss.x, boss.y + 2, 120, player.x), true)
      assert.equal(boss.disguise, Goomba)
      assert.deepEqual([boss.xSpeed, boss.ySpeed, boss.yMoveForce, boss.xPositionFraction, boss.yPositionFraction], [0, -2, 0, 0xc0, 0xff])
      step(5)
      assert.equal(boss.y, 126)
      step(6)
      assert.equal(boss.y, 125, 'defeated gravity uses the retained Y fraction')
    } else {
      Object.assign(player, { x: 360, y: 104 })
      player.startStarInvincibility()
      step(6)
      assert.equal(boss.defeated, true)
      assert.deepEqual([boss.hitPoints, boss.xSpeed, boss.ySpeed, boss.yMoveForce, boss.movingDirection], [5, -16, -3, 48, Left_Dir])
      step(7)
      assert.equal(boss.y, 124, 'Star’s retained vertical force carries on the first defeated move')
    }
  }
})

test('Bowser samples his patrol range at the origin and updates his feet only once per paired slot', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
  enemies.step(50, 0)
  const boss = enemies.bowser!
  let frame = 1
  for (const [target, expected] of [
    [3, [320, 2, 0, 30, 0, 0xdf, 30, 221]],
    [4, [322, 2, 17, 29, 0, 0xdf, 29, 220]],
    [16, [328, 2, 17, 17, 0, Left_Dir, 17, 208]],
    [33, [336, 2, 17, 32, 1, Left_Dir, 0, 191]],
    [36, [338, -1, 17, 29, 1, Left_Dir, 0, 188]],
    [108, [320, -1, 17, 21, 1, Left_Dir, 59, 116]],
    [132, [314, -1, 49, 29, 0, Left_Dir, 35, 92]],
    [336, [271, 1, 49, 17, 1, Left_Dir, 0, 111]],
  ] as const) {
    while (frame < target) {
      enemies.step(100, 0)
      frame++
    }
    assert.deepEqual([
      boss.x, boss.movementSpeed, boss.patrolRange, boss.feetCounter, boss.bodyControls,
      boss.movingDirection, boss.frameTimer, boss.fireBreathTimer,
    ], expected, `frame ${target}`)
  }
})

test('Bowser turns toward a player behind him, stops at the chase limit, and holds state during a freeze', () => {
  const blocks = flatGround()
  const enemies = new EnemySystem(Uint8Array.of(0xc8, 0xad, 0xff), blocks)
  const player = new MarioPlayer(480, 176)
  enemies.step(150, 0, player)
  const boss = enemies.bowser!
  for (let frame = 2; frame <= 20; frame++) enemies.step(150, 0, player)
  const state = () => [boss.x, boss.movingDirection, boss.feetCounter, boss.frameTimer, boss.fireBreathTimer]
  assert.deepEqual(state(), [456, Right_Dir, 13, 32, 32])
  player.growFromMushroom()
  for (let frame = 21; frame <= 79; frame++) {
    enemies.step(150, 0, player, true)
    player.step(blocks)
  }
  assert.deepEqual(state(), [456, Right_Dir, 13, 32, 32])
  player.x = 400
  enemies.step(150, 0, player)
  assert.deepEqual(state(), [458, Left_Dir, 12, 31, 31])
})

test('Bowser’s patrol writes the low X byte without carrying into the page', () => {
  const enemies = new EnemySystem(Uint8Array.of(0xf8, 0xad, 0xff), flatGround())
  enemies.step(210, 0)
  for (let frame = 2; frame <= 31; frame++) enemies.step(210, 0)
  assert.equal(enemies.bowser?.x, 510)
  enemies.step(210, 0)
  assert.equal(enemies.bowser?.x, 256)
})

test('staged Bowser patrol uses initialized fourth and sixteenth frames without shifting timers', () => {
  const game = stagedStandingRetry({
    ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x48, 0x80 | Bowser, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  attempt.scrollX = 65
  player.x = 140
  game.step()
  const boss = enemies.bowser
  assert.ok(boss)
  attempt.scrollX = 100
  for (let phase = 172; phase <= 176; phase++) {
    game.step()
    const reset = phase === 176
    assert.deepEqual([boss.x, boss.movingDirection, boss.y], reset ? [324, Left_Dir, 128] : [322, 0xdf, 128])
    assert.deepEqual([boss.feetCounter, boss.frameTimer, boss.fireBreathTimer], [203 - phase, 203 - phase, 394 - phase])
    assert.deepEqual(enemies.sprites.map(sprite => [sprite.bowserPose, sprite.x, sprite.flipH]),
      reset ? [['front', 224, true], ['rear', 240, true]] : [['front', 222, true], ['rear', 206, true]])
  }
})

test('Bowser primes his jump at timer one, then reloads a pause when gravity returns him to Y=$80', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
  enemies.step(50, 0)
  const boss = enemies.bowser!
  let frame = 1
  for (const [target, expected] of [
    [31, [128, 0, 0, 0, 2]],
    [32, [127, -2, 0, 0, 1]],
    [33, [125, -2, 15, 0, 0]],
    [67, [91, 0, 13, 221, 0]],
    [101, [126, 2, 11, 118, 0]],
    [102, [128, 2, 26, 129, 65]],
    [103, [128, 2, 26, 129, 64]],
    [166, [127, -2, 0, 129, 1]],
    [236, [129, 2, 26, 2, 65]],
  ] as const) {
    while (frame < target) {
      enemies.step(100, 0)
      frame++
    }
    assert.deepEqual([boss.y, boss.ySpeed, boss.yMoveForce, boss.yPositionFraction, boss.frameTimer], expected, `frame ${target}`)
  }
})

test('Bowser holds his airborne position and fractions during a master freeze', () => {
  const blocks = flatGround()
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), blocks)
  const player = new MarioPlayer(80, 176)
  enemies.step(50, 0, player)
  const boss = enemies.bowser!
  const state = () => [boss.y, boss.ySpeed, boss.yMoveForce, boss.yPositionFraction, boss.frameTimer]
  for (let frame = 2; frame <= 34; frame++) enemies.step(100, 0, player)
  assert.deepEqual(state(), [123, -2, 30, 15, 0])
  player.growFromMushroom()
  for (let tick = 0; tick < 59; tick++) {
    enemies.step(100, 0, player)
    player.step(blocks)
  }
  assert.deepEqual(state(), [123, -2, 30, 15, 0])
  enemies.step(100, 0, player)
  assert.deepEqual(state(), [121, -2, 45, 45, 0])
})

test('Bowser draws his paired halves after motion and selects mouth and foot poses independently', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
  enemies.step(50, 0)
  assert.deepEqual(enemies.sprites, [])
  let frame = 1
  for (const [target, expected] of [
    [2, [[200, 128, true, 'front'], [184, 136, true, 'rear']]],
    [4, [[202, 128, true, 'front'], [186, 136, true, 'rear']]],
    [16, [[208, 128, true, 'front'], [224, 136, true, 'rear']]],
    [33, [[216, 125, true, 'front'], [232, 133, true, 'rearAlternate']]],
    [224, [[171, 108, true, 'frontOpen'], [187, 116, true, 'rear']]],
  ] as const) {
    while (frame < target) {
      enemies.step(120, 0)
      frame++
    }
    assert.deepEqual(enemies.sprites.map(s => [s.x, s.y, s.flipH, s.bowserPose]), expected, `frame ${target}`)
  }
})

test('Bowser clips each half independently and preserves its pose when frozen', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
  enemies.step(50, 0)
  const player = new MarioPlayer(370, 176)
  enemies.step(72, 0, player)
  assert.deepEqual(enemies.sprites, [
    { x: 248, y: 128, flipH: false, bowserPose: 'front' },
    { x: 232, y: 136, flipH: false, bowserPose: 'rear' },
  ])
  player.growFromMushroom()
  enemies.step(100, 0, player)
  const sprites = [...enemies.sprites]
  assert.deepEqual(sprites, [
    { x: 220, y: 128, flipH: false, bowserPose: 'front' },
    { x: 204, y: 136, flipH: false, bowserPose: 'rear' },
  ])
  enemies.step(100, 0, player)
  assert.deepEqual(enemies.sprites, sprites)
})

test('Bowser’s inverted rear masks rows using the Y before subtracting 16', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
  enemies.step(50, 0)
  const boss = enemies.bowser
  assert.ok(boss)
  Object.assign(boss, { defeated: true, y: 4, ySpeed: 0, yMoveForce: 0, movingDirection: Right_Dir })
  enemies.step(100, 0, undefined, false, true, 0, false, 0, 2, Uint8Array.of(0x30, 0x48))
  const rear = enemies.sprites[1]
  assert.ok(rear?.bowserPose === 'rear' && rear.flipV)
  const y = enemies.normalSpriteOamY(rear)
  assert.equal(y, -4)
  const entries = normalEnemyEntries(0x48, rear.x, y, [], bowserHalfOffscreenY(y, rear.bowserPose, rear.flipV))
  assert.deepEqual(entries.map(({ oamOffset, y }) => [oamOffset, y]),
    [[0x50, 4], [0x54, 4], [0x58, 12], [0x5c, 12]])
  assert.deepEqual(normalEnemyEntries(0x48, rear.x, 217, [], bowserHalfOffscreenY(217, rear.bowserPose, rear.flipV))
    .map(({ y }) => y), [217, 217, 225, 225])

  const pixels = new Set<number>()
  const canvas = { fillStyle: '', fillRect(x: number, y: number) { pixels.add(y * 256 + x) } }
  renderBowserHalf(canvas, rear.x, y, resolvePalettes(CastlePaletteData, 0x0f), rear.bowserPose, rear.flipH, rear.flipV)
  const expected = [0xc6, 0xc5, 0xc4, 0xc3].flatMap((tile, i) =>
    Array.from(decodeTile(tile)).flatMap((color, px) =>
      color ? [(11 + 8 * (i >> 1) - (px >> 3)) * 256 + rear.x + 8 * (i & 1) + (px & 7)] : []))
  assert.deepEqual(pixels, new Set(expected))
})

test('Bowser’s page-zero rear wraps each OAM row after the pre-adjustment mask', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
  enemies.step(50, 0)
  const boss = enemies.bowser
  assert.ok(boss)
  boss.movingDirection = Right_Dir
  enemies['retiredDuplicatePageY'] = -0x100
  const bank = 0x48
  for (const [lowY, inverted, rows] of [
    [0xf8, false, []],
    [0xf8, true, []],
    [0xf9, false, [[1, 1, 0xc6, 0xc5], [2, 9, 0xc8, 0xc7]]],
    [0xf9, true, [[0, 233, 0xc8, 0xc7]]],
    [0xff, true, [[0, 239, 0xc8, 0xc7]]],
    [0x00, false, []],
  ] as const) {
    enemies.hideSprites()
    Object.assign(boss, { y: (lowY - 8) & 0xff, defeated: inverted })
    enemies['processBowserPair'](boss, 100, undefined, Uint8Array.of(0x30, bank))
    const rear = enemies.sprites.find(sprite => sprite.bowserPose === 'rear')
    if (rows.length === 0) {
      assert.equal(rear, undefined)
      assert.ok([0, 4, 8, 12, 16, 20].every(delta =>
        enemies.linkedTileOwners.has(bank + delta) && enemies.linkedTileOwners.get(bank + delta) === undefined))
      continue
    }
    assert.ok(rear?.bowserPose === 'rear')
    const y = enemies.normalSpriteOamY(rear)
    assert.equal(y, lowY - 0x100 - (inverted ? 16 : 0))
    const entries = normalEnemyEntries(bank, rear.x, y, [], bowserHalfOffscreenY(y, rear.bowserPose, rear.flipV), true)
    assert.deepEqual(entries, rows.flatMap(([row, top]) =>
      [0, 4].map(offset => ({ oamOffset: bank + 8 * row + offset, y: top }))))

    const pixels = new Set<number>()
    const canvas = { fillStyle: '', fillRect(x: number, y: number) { if (y < 240) pixels.add(y * 256 + x) } }
    renderBowserHalf(canvas, rear.x, y, resolvePalettes(CastlePaletteData, 0x0f), rear.bowserPose, rear.flipH, rear.flipV)
    const expected = rows.flatMap(([, top, left, right]) => [left, right].flatMap((tile, col) =>
      Array.from(decodeTile(tile)).flatMap((color, px) => {
        const pixelY = top + (inverted ? 7 - (px >> 3) : px >> 3)
        return color && pixelY < 240 ? [pixelY * 256 + rear.x + 8 * col + (px & 7)] : []
      })))
    assert.deepEqual(pixels, new Set(expected))
  }
})

test('a hidden page-zero Bowser rear still checks Star contact at its wrapped box edge', () => {
  for (const [playerY, phase, hit] of [[5, 2, true], [6, 2, false], [5, 3, false]] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
    enemies.step(50, 0)
    const boss = enemies.bowser
    assert.ok(boss)
    const slot = boss.rearSlot
    enemies['eraseSlot'](slot)
    enemies['retiredDuplicatePageY'] = -0x100
    Object.assign(boss, { bodyControls: 0x80, movingDirection: Right_Dir, y: 0xf0 })
    const player = new MarioPlayer(304, playerY)
    Object.assign(player, { big: true, status: 'big' })
    player.startStarInvincibility()
    enemies.step(100, 0, player, false, true, 204, undefined, 0, phase)

    assert.equal(enemies['slots'][slot], undefined)
    assert.equal(enemies.sprites.some(sprite => sprite.bowserPose === 'rear'), false)
    assert.deepEqual(enemies.scorePopups, hit ? [{ x: 204, y: 237, scoreCode: 2 }] : [])
    const motion = enemies['retiredEnemyMotion'][slot]
    assert.equal(motion?.y, hit ? -10 : -8)
    if (hit) assert.deepEqual([motion?.xSpeed, motion?.ySpeed, motion?.movingDirection], [16, -3, Right_Dir])
    assert.equal(enemies.hitByFireball(304, 5, 100, player.x), false, 'an empty flag still excludes the rear from shots')
    assert.equal(boss.hitPoints, 5)
  }
})

test('a front Star hit at page-zero low $ff feeds the stun position and facing into the same rear copy', () => {
  for (const [playerY, hit] of [[0, true], [1, false]] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
    enemies.step(50, 0)
    const boss = enemies.bowser
    assert.ok(boss)
    Object.assign(boss, { bodyControls: 0x80, movingDirection: Right_Dir, y: -1 })
    const player = new MarioPlayer(321, playerY)
    player.startStarInvincibility()
    enemies.step(100, 0, player, false, true, 221, undefined, 0, 2)

    assert.deepEqual([boss.y, boss.defeated, boss.movingDirection, boss.hitPoints],
      hit ? [-3, true, Left_Dir, 5] : [-1, false, Right_Dir, 5])
    assert.deepEqual(enemies.sprites, [
      { x: 220, y: -1, flipH: false, bowserPose: 'frontOpen' },
      hit ? { x: 236, y: -11, flipH: true, flipV: true, bowserPose: 'rear' }
        : { x: 204, y: 7, flipH: false, bowserPose: 'rear' },
    ])
    assert.deepEqual(enemies.scorePopups, hit ? [{ x: 220, y: 244, scoreCode: 2 }] : [])
  }
})

test('page-zero Bowser halves save wrapped fireball edges only once low Y reaches $f1', () => {
  for (const target of ['front', 'rear', 'redirected'] as const) {
    for (const [lowY, hit] of [[0xf0, false], [0xf1, true]] as const) {
      const redirected = target === 'redirected'
      const data = redirected ? [0x48, 0xad, 0x07, 0x9f, 0xff] : [0x48, 0xad, 0xff]
      const enemies = new EnemySystem(Uint8Array.from(data), flatGround())
      enemies.step(50, 0)
      if (redirected) enemies.step(220, 0)
      const boss = enemies.bowser
      assert.ok(boss)
      const camera = redirected ? 420 : 100
      const x = redirected ? 592 : target === 'front' ? 320 : 304
      if (redirected) enemies.step(camera, 0)
      if (target !== 'front') enemies['retiredDuplicatePageY'] = -0x100
      Object.assign(boss, {
        bodyControls: 0x80, movingDirection: redirected ? Left_Dir : Right_Dir,
        y: lowY - (target === 'front' ? 0x100 : 8),
      })
      enemies.step(camera, 0)
      assert.equal(enemies.sprites.some(sprite => sprite.bowserPose === (target === 'front' ? 'frontOpen' : 'rear')), false)

      // The camera can advance before the fireball uses the prior screen-relative box.
      const edgeY = (lowY + 21) & 0xff
      assert.equal(enemies.hitByFireball(x + 3 - 8, edgeY + 1, camera + 3, camera + 40), false)
      assert.equal(enemies.hitByFireball(x + 3 - 9, edgeY, camera + 3, camera + 40), false)
      assert.equal(enemies.hitByFireball(x + 3 - 8, edgeY, camera + 3, camera + 40), hit, `target=${target}, lowY=${lowY}`)
      assert.equal(boss.hitPoints, hit ? 4 : 5)
    }
  }
})

test('Bowser checks the last reachable lower player edge without extending Mario’s vertical gate', () => {
  for (const rear of [false, true]) {
    for (const [lowY, playerY, hit] of [[0xed, 207, true], [0xed, 206, false], [0xee, 207, false], [0xed, 208, false]] as const) {
      const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
      enemies.step(50, 0)
      const boss = enemies.bowser
      assert.ok(boss)
      Object.assign(boss, { bodyControls: 0x80, movingDirection: Right_Dir, y: lowY - (rear ? 8 : 0) })
      const player = new MarioPlayer(rear ? 304 : 321, playerY)
      player.startStarInvincibility()
      enemies.step(100, 0, player, false, true, player.x - 100, undefined, 0, 2)

      assert.deepEqual(enemies.scorePopups, hit ? [{ x: rear ? 204 : 220, y: 226, scoreCode: 2 }] : [])
      assert.equal(boss.defeated, hit && !rear)
      assert.equal(boss.hitPoints, 5)
    }
  }
})

test('Bowser compares the saved landing box but checks Mario’s live vertical position', () => {
  for (const rear of [false, true]) {
    for (const [initialY, outsideLiveGate, hit] of [
      [176, false, false], [177, false, true], [177, true, false],
    ] as const) {
      const ground = flatGround()
      const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), ground)
      enemies.step(50, 0)
      const boss = enemies.bowser
      assert.ok(boss)
      Object.assign(boss, { bodyControls: 0x80, movingDirection: Right_Dir, y: rear ? 200 : 208 })
      const player = new MarioPlayer(rear ? 304 : 321, initialY)
      Object.assign(player, { ySpeed: 1, state: PlayerState.Falling })
      player.startStarInvincibility()
      player.step(ground, 0, () => ({ minX: 100, maxX: 339 }))
      assert.equal(player.y, 176)
      if (outsideLiveGate) player.y = 208
      enemies.step(100, 0, player, false, true, player.x - 100, undefined, 0, 2)

      assert.deepEqual(enemies.scorePopups, hit ? [{ x: rear ? 204 : 220, y: 197, scoreCode: 2 }] : [])
      assert.deepEqual([boss.defeated, boss.hitPoints], [hit && !rear, 5])
      const draw = enemies.sprites.find(sprite => sprite.bowserPose === 'rear')
      assert.deepEqual([draw?.x, draw?.y, Boolean(draw?.flipV)],
        hit && !rear ? [236, 198, true] : [204, rear ? 208 : 216, false])
    }
  }
})

test('Bowser’s lower fireball box wraps at $ef but is masked at $f0', () => {
  for (const rear of [false, true]) {
    for (const [lowY, hit] of [[0xef, true], [0xf0, false]] as const) {
      const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
      enemies.step(50, 0)
      const boss = enemies.bowser
      assert.ok(boss)
      const shotX = (rear ? 304 : 320) + 4
      Object.assign(boss, { bodyControls: 0x80, movingDirection: Right_Dir, y: lowY - (rear ? 8 : 0) })
      enemies.step(100, 0)

      assert.equal(enemies.hitByFireball(shotX + 3, 5, 103, 140), false)
      assert.equal(enemies.hitByFireball(shotX + 3, 4, 103, 140), hit)
      assert.equal(enemies.hitByFireball(shotX + 3, 239, 103, 140), hit)
      assert.equal(boss.hitPoints, hit ? 3 : 5)
    }
  }
})

test('Bowser injures descending Mario on either inclusive body box, separately from sprite clipping', () => {
  for (const [camera, x, y, hit] of [
    [100, 307, 98, true], [100, 306, 98, false], [100, 307, 97, false],
    [100, 293, 106, true], [100, 293, 105, false],
    [327, 327, 98, true], [328, 328, 98, false],
    [73, 307, 98, true], [72, 307, 98, true], [65, 307, 98, true], [64, 307, 98, false],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
    enemies.step(50, 0)
    const player = new MarioPlayer(x, y)
    player.state = PlayerState.Falling
    player.ySpeed = 2
    enemies.step(camera, 0, player)
    assert.equal(player.isDying, hit, `camera=${camera}, position=${x},${y}`)
    assert.equal(enemies.score, 0)
  }
})

test('Bowser body contact waits for an even tick of unfrozen player control', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
  enemies.step(50, 0)
  const player = new MarioPlayer(307, 104)
  enemies.step(100, 0, player, true)
  enemies.step(100, 0, player)
  assert.equal(player.isDying, false)
  const frozen = new MarioPlayer(player.x, player.y)
  frozen.growFromMushroom()
  frozen.startStarInvincibility()
  enemies.step(100, 0, frozen)
  assert.equal(enemies.score, 0)
  enemies.step(100, 0, player)
  assert.equal(player.isDying, false)
  enemies.step(100, 0, player)
  assert.equal(player.isDying, true)
})

test('Star Mario defeats Bowser through the front first, then the upside-down pair falls and clears the slots', () => {
  const cues: number[] = []
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround(), 0, cue => cues.push(cue))
  enemies.step(50, 0)
  assert.equal(enemies.spawnPiranhaPlant({ x: 400, y: 160 }), true)
  const player = new MarioPlayer(309, 106)
  player.startStarInvincibility()
  enemies.step(100, 0, player)
  assert.deepEqual([enemies.bowser?.defeated, enemies.bowser?.y, player.isDying, enemies.score], [true, 126, false, 0])
  assert.deepEqual(cues, [Sfx_EnemySmack])
  assert.deepEqual(enemies.sprites.filter(s => s.bowserPose).map(s => [s.y, s.flipV]), [[128, undefined], [118, true]])
  assert.equal(enemies.scorePopups.length, 1)
  enemies.step(100, 0, player)
  assert.deepEqual(enemies.sprites.filter(s => s.bowserPose).map(s => [s.y, s.flipV]), [[123, true], [115, true]])
  for (let i = 0; i < 3; i++) enemies.step(100, 0, player)
  assert.equal(enemies.score, 0)
  enemies.step(100, 0, player)
  assert.equal(enemies.score, 200)
  const boss = enemies.bowser!
  for (let i = 0; i < 200 && boss.y < 0xe0; i++) enemies.step(100, 0, player)
  assert.ok(boss.y === 0xe0 || boss.y === 0xe1)
  assert.equal(enemies.bowser, boss)
  enemies.step(100, 0, player)
  assert.equal(enemies.bowser, undefined)
  assert.equal(enemies.pipePlants.length, 0)
  assert.equal(enemies.score, 200)
})

test('rear-only Star contact resets the pending score without defeating the front, including a slot-five rear', () => {
  const cues: number[] = []
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround(), 0, cue => cues.push(cue))
  for (const x of [350, 370, 390, 410]) enemies.spawnPiranhaPlant({ x, y: 160 })
  enemies.step(50, 0)
  const player = new MarioPlayer(293, 106)
  player.startStarInvincibility()
  for (let i = 0; i < 3; i++) {
    enemies.step(100, 0, player)
    assert.deepEqual([enemies.bowser?.rearSlot, enemies.bowser?.defeated, enemies.bowser?.hitPoints, enemies.score],
      [5, false, 5, 0])
    assert.equal(enemies.scorePopups.length, 1)
    assert.equal(enemies.sprites.some(s => s.bowserPose && s.flipV), false)
  }
  assert.deepEqual(cues, [Sfx_EnemySmack, Sfx_EnemySmack])
  player.x = 250
  for (let i = 0; i < 4; i++) enemies.step(100, 0, player)
  assert.equal(enemies.score, 0)
  enemies.step(100, 0, player)
  assert.equal(enemies.score, 200)
})

test('staged Bowser front and rear Star contact use even initialized phases and keep their separate awards', () => {
  for (const rear of [false, true]) {
    const game = stagedStandingRetry({
      ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x48, 0x80 | Bowser, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    if (rear) {
      for (const x of [370, 390, 410, 430]) assert.equal(enemies.spawnPiranhaPlant({ x, y: 160 }), true)
    }
    attempt.scrollX = 65
    player.x = 140
    game.step()
    const boss = enemies.bowser
    assert.ok(boss)
    assert.equal(boss.rearSlot, rear ? 5 : 1)
    if (rear) Object.assign(boss, { bodyControls: 0x80 })
    attempt.scrollX = 100
    game.step()
    Object.assign(player, {
      x: rear ? 293 : 318, y: 106, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping,
    })
    player.startStarInvincibility()

    assert.equal(game.step()?.squareOne, undefined)
    const { collisionBox } = boss.halves[rear ? 1 : 0]
    assert.ok(collisionBox && player.overlapsBox(collisionBox))
    assert.deepEqual([boss.defeated, enemies.scorePopups.length], [false, 0])
    assert.equal(game.step()?.squareOne, Sfx_EnemySmack)
    assert.deepEqual([boss.defeated, boss.hitPoints, game.score], [!rear, 5, 0])
    assert.deepEqual(enemies.sprites.filter(sprite => sprite.bowserPose).map(sprite => [sprite.y, !!sprite.flipV]),
      rear ? [[128, false], [136, false]] : [[128, false], [118, true]])
    assert.deepEqual(enemies.scorePopups, [{ x: rear ? 204 : 222, y: rear ? 125 : 117, scoreCode: 2 }])

    assert.equal(game.step()?.squareOne, undefined)
    assert.equal(enemies.scorePopups[0]?.y, rear ? 124 : 116)
    assert.equal(game.step()?.squareOne, rear ? Sfx_EnemySmack : undefined)
    if (rear) assert.deepEqual(enemies.scorePopups, [{ x: 204, y: 125, scoreCode: 2 }])
    assert.equal(boss.defeated, !rear)
    player.x = 250
    const creditPhase = rear ? 181 : 179
    for (let phase = 177; phase <= creditPhase + 1; phase++) {
      game.step()
      assert.deepEqual([game.score, game.hudScore], [phase >= creditPhase ? 200 : 0, phase > creditPhase ? 200 : 0])
    }
  }
})

test('a front Star hit does not cancel the flame Bowser already requested on that tick', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
  enemies.step(50, 0)
  for (let frame = 2; frame <= 255; frame++) enemies.step(100, 0)
  const boss = enemies.bowser!
  const player = new MarioPlayer(boss.x - 3, boss.y - 20)
  player.startStarInvincibility()
  enemies.step(100, 0, player)
  assert.equal(boss.defeated, true)
  assert.deepEqual(enemies.bowserFlames.map(flame => [flame.x, flame.y]), [[(boss.x & ~0xff) | ((boss.x - 14) & 0xff), boss.y + 8]])
})

test('fireballs hit the saved Bowser boxes at inclusive edges, excluding masked and slot-five halves', () => {
  const make = () => new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
  const enemies = make()
  enemies.step(50, 0)
  assert.equal(enemies.hitByFireball(320, 122, 75, 300), false)
  enemies.step(64, 0)
  assert.equal(enemies.hitByFireball(320, 122, 75, 300), false)
  enemies.step(100, 0)
  assert.equal(enemies.hitByFireball(314, 122, 103, 300), false)
  assert.equal(enemies.hitByFireball(315, 122, 103, 300), true)
  assert.equal(enemies.bowser?.hitPoints, 4)

  const full = make()
  for (const x of [350, 370, 390, 410]) full.spawnPiranhaPlant({ x, y: 160 })
  full.step(50, 0)
  full.step(100, 0)
  assert.equal(full.hitByFireball(304, 130, 100, 300), false)
  assert.equal(full.hitByFireball(312, 130, 100, 300), true)
  assert.equal(full.bowser?.hitPoints, 4)
})

test('Bowser’s saved fireball boxes admit X=-7 and X=255, but mask the next pixel', () => {
  for (const rear of [false, true]) {
    for (const [screenX, shotX, missX, hit] of [
      [-8, 8, 9, false], [-7, 9, 10, true], [255, 247, 246, true], [256, 247, 246, false],
    ] as const) {
      const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
      enemies.step(50, 0)
      const boss = enemies.bowser
      assert.ok(boss)
      Object.assign(boss, { bodyControls: 0x80, movingDirection: Left_Dir })
      const camera = boss.x + (rear ? 16 : 0) - screenX
      enemies.step(camera, 0)
      const y = rear ? 157 : 122 // Choose the vertical edge outside the other half's box.
      assert.equal(enemies.hitByFireball(camera + 3 + missX, y, camera + 3, 140), false)
      assert.equal(enemies.hitByFireball(camera + 3 + shotX, y, camera + 3, 140), hit)
      assert.equal(boss.hitPoints, hit ? 4 : 5)
    }
  }
})

test('on an even tick one fireball can hit both halves, then explodes', () => {
  const blocks = flatGround()
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), blocks)
  const shots = new FireballSystem(blocks, enemies)
  const player = makeFireMario(blocks, 300)
  player.y = 126
  enemies.step(50, 0)
  enemies.step(100, 0)
  shots.step(1, 100, B_Button, player)
  assert.equal(enemies.bowser?.hitPoints, 5)
  shots.step(2, 100, B_Button, player)
  assert.equal(enemies.bowser?.hitPoints, 3)
  assert.equal(shots.sprites[0].kind, 'fireball')
  shots.step(3, 100, 0, player)
  assert.deepEqual(shots.sprites, [{ kind: 'explosion', x: 312, y: 134, frame: 0 }])
})

test('front and linked-rear fireball hits project the struck slot even after the camera advances', () => {
  for (const rear of [false, true]) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
    enemies.step(50, 0)
    const boss = enemies.bowser
    assert.ok(boss)
    Object.assign(boss, { bodyControls: 0x80, movingDirection: Right_Dir, hitPoints: 2 })
    const camera = rear ? 311 : 327
    enemies.step(camera, 0)
    const hitY = rear ? 157 : 122
    enemies.recordPowerUpRelativeX(0x40)
    assert.equal(enemies.hitByFireball(camera + 3 + 5, hitY, camera + 3, 140), true)
    assert.equal(enemies.lastEnemyRelativeX, 0xf6, 'nonfatal hits write the struck slot’s wrapped X')
    assert.equal(boss.hitPoints, 1)

    boss.y += 4 // Change the front position without replacing the saved hit boxes.
    assert.equal(enemies.hitByFireball(camera + 4 + 5, hitY, camera + 4, 140), true)
    assert.equal(enemies.lastEnemyRelativeX, 0xf5)
    assert.equal(boss.disguise, Goomba)
    enemies.step(camera + 4, 0)
    assert.deepEqual(enemies.scorePopups, [{ x: 0xf5, y: rear ? 127 : 123, scoreCode: 9 }])
  }
})

test('the fifth fireball hit reveals the World 1 Goomba, queues both cues, and credits the struck half', () => {
  const squareOne: number[] = []
  const squareTwo: number[] = []
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround(), 0,
    cue => squareOne.push(cue), undefined, undefined, cue => squareTwo.push(cue))
  enemies.step(50, 0)
  enemies.step(100, 0)
  const boss = enemies.bowser!
  for (let hit = 0; hit < 4; hit++) assert.equal(enemies.hitByFireball(320, 122, 100, 300), true)
  assert.deepEqual([boss.hitPoints, boss.defeated, enemies.score, squareOne, squareTwo], [1, false, 0, [], []])
  assert.equal(enemies.hitByFireball(315, 130, 103, 300), true) // scan strikes rear first, then skips defeated front
  assert.deepEqual([boss.hitPoints, boss.disguise, boss.ySpeed, boss.yMoveForce, enemies.score], [0, Goomba, -2, 0, 0])
  assert.deepEqual([squareOne, squareTwo], [[Sfx_EnemySmack], [Sfx_BowserFall]])
  assert.equal(enemies.hitByFireball(320, 122, 100, 300), false)
  enemies.step(103, 0, undefined, false, true, 0, undefined, 0, undefined, Uint8Array.of(0x88, 0xa0), 0x58)
  assert.deepEqual(enemies.sprites, [{ x: 217, y: 128, flipH: true, bowserDisguise: Goomba }])
  assert.equal(enemies.spriteOamOffset(enemies.sprites[0]), 0x88)
  assert.equal(boss.y, 126)
  assert.deepEqual(enemies.scorePopups, [{ x: 201, y: 127, scoreCode: 9 }])
  assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), 0x58)
  for (let i = 0; i < 4; i++) enemies.step(103, 0)
  assert.equal(enemies.score, 0)
  enemies.step(103, 0)
  assert.equal(enemies.score, 5000)
  assert.equal(enemies.hitByFireball(307, 130, 103, 300), true) // the undrawn duplicate retains its saved box
  assert.equal(boss.hitPoints, 0xff)
  assert.equal(enemies.spawnPiranhaPlant({ x: 400, y: 160 }), true)
  for (let i = 0; i < 100 && enemies.bowser; i++) enemies.step(103, 0)
  assert.equal(enemies.bowser, undefined)
  assert.equal(enemies.pipePlants.length, 1)
  assert.equal(enemies.score, 5000)
  assert.deepEqual([squareOne, squareTwo], [[Sfx_EnemySmack], [Sfx_BowserFall]])
})

test('Bowser holds his patrol while his mouth is open and requests one flame on each close', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
  enemies.step(50, 0)
  const boss = enemies.bowser!
  const requests: number[][] = []
  for (let frame = 2; frame <= 1660; frame++) {
    enemies.step(100, 0)
    if (frame === 224) assert.deepEqual([boss.x, boss.y, boss.feetCounter, boss.bodyControls, boss.fireBreathTimer], [291, 108, 1, 0x80, 32])
    if (frame === 225) assert.deepEqual([boss.x, boss.y, boss.feetCounter, boss.bodyControls, boss.fireBreathTimer], [291, 109, 1, 0x80, 31])
    if (boss.flameRequested) {
      assert.equal(boss.bodyControls & 0x80, 0)
      requests.push([frame, boss.fireBreathTimer])
    }
  }
  assert.deepEqual(requests, [
    [256, 191], [479, 64], [575, 191], [798, 191], [1021, 191],
    [1244, 64], [1340, 64], [1436, 191], [1659, 191],
  ])
})

test('Bowser’s open-mouth countdown freezes, and Worlds 6 and 7 do not request flames', () => {
  const blocks = flatGround()
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), blocks)
  const player = new MarioPlayer(80, 176)
  enemies.step(50, 0, player)
  const boss = enemies.bowser!
  for (let frame = 2; frame <= 255; frame++) enemies.step(100, 0, player)
  player.growFromMushroom()
  for (let frame = 0; frame < 59; frame++) {
    enemies.step(100, 0, player)
    player.step(blocks)
  }
  assert.deepEqual([boss.bodyControls & 0x80, boss.fireBreathTimer, boss.flameRequested], [0x80, 1, false])
  enemies.step(100, 0, player)
  assert.deepEqual([boss.bodyControls & 0x80, boss.fireBreathTimer, boss.flameRequested], [0, 191, true])

  for (const world of [5, 6, 7]) {
    const later = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), blocks, world,
      undefined, undefined, undefined, undefined, true)
    later.step(50, 0)
    let requested = false
    for (let frame = 2; frame <= 256; frame++) {
      later.step(100, 0)
      requested ||= later.bowser!.flameRequested
    }
    assert.deepEqual([requested, later.bowser?.fireBreathTimer], world === 7 ? [true, 175] : [false, 0])
  }
})

test('a scripted edge flame loads the shared breath delay and the next flame record stays active during it', () => {
  const enemies = new EnemySystem(
    Uint8Array.of(0x48, 0x95, 0x58, 0x15, 0x78, 0x2d, 0xff), flatGround(),
  )
  enemies.step(50, 0)
  assert.deepEqual(enemies.bowserFlames.map(f => [f.x, f.y, f.targetY, f.yMoveForce, f.xPositionFraction, f.boundBoxControl]),
    [[337, 112, 112, 0, 0, 8], [336, 128, 144, 0, 0, 0]])
  assert.equal(enemies.bowser, undefined)
  assert.equal(enemies.takeNoiseCue(), Sfx_BowserFlame)
  enemies.step(100, 0)
  assert.equal(enemies.bowser?.frontSlot, 2)
  for (let frame = 3; frame <= 257; frame++) enemies.step(50, 0)
  assert.equal(enemies.bowser?.fireBreathTimer, 64)
  assert.equal(enemies.bowserFlames.length, 3)
})

test('an explicit mouth flame consumes the frenzy request before a later free slot', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0x58, 0x15, 0xff), flatGround())
  enemies.step(20, 0)
  const boss = enemies.bowser
  assert.ok(boss)
  enemies.step(65, 0)
  const [flame] = enemies.bowserFlames
  assert.ok(flame)
  assert.equal(enemies['slots'][2], flame)
  assert.deepEqual([flame.x, flame.y], [(boss.x & ~0xff) | ((boss.x - 14) & 0xff), (boss.y + 8) & 0xff])
  assert.equal(enemies['frenzyTimer'], 0)
  assert.equal(enemies.takeNoiseCue(), Sfx_BowserFlame)
  assert.equal(enemies.bowserFlames.length, 1)
})

test('a breath request spawns one flame from Bowser’s mouth in a later free slot', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0x78, 0x06, 0xff), flatGround())
  enemies.step(50, 0)
  for (let frame = 2; frame <= 255; frame++) enemies.step(50, 0)
  assert.deepEqual(enemies.bowserFlames, [])
  assert.equal(enemies.takeNoiseCue(), undefined)
  enemies.step(50, 0)
  assert.equal(enemies.takeNoiseCue(), Sfx_BowserFlame)
  assert.deepEqual(enemies.bowserFlames.map(f => [f.x, f.y, f.targetY, f.yMoveForce, f.xPositionFraction, f.boundBoxControl]),
    [[277, 137, 144, 1, 0, 8]])
  assert.equal(enemies.sprites.some(s => s.bowserFlame), false)
  assert.equal(enemies.hitByFireball(277, 137, 50, 100), false)
  enemies.step(50, 0)
  assert.equal(enemies.bowserFlames.length, 1)
  assert.equal(enemies.takeNoiseCue(), undefined)
  assert.equal(enemies.hitByFireball(277, 137, 50, 100), true)
  assert.deepEqual(enemies.sprites.filter(s => s.bowserFlame),
    [{ x: 225, y: 138, flipH: false, flipV: undefined, bowserFlame: true }])
})

test('a lower free slot consumes the prior breath request only if a later castle flag did not clear it', () => {
  for (const castleFlag of [false, true]) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
    assert.equal(enemies.spawnPiranhaPlant({ x: 60, y: 160 }), true)
    enemies.step(50, 0)
    assert.deepEqual([enemies.bowser?.frontSlot, enemies.bowser?.rearSlot], [1, 2])
    for (const x of [350, 370]) assert.equal(enemies.spawnPiranhaPlant({ x, y: 160 }), true)
    if (castleFlag) assert.equal(enemies.reserveCastleFlagSlot(), 5)
    else enemies.spawnJumpspring({ x: 350, y: 160 })
    for (let frame = 2; frame <= 256; frame++) enemies.step(100, 0)
    assert.equal(enemies.bowser?.flameRequested, true)
    assert.deepEqual(enemies.bowserFlames, [])
    enemies.step(100, 0)
    assert.equal(enemies.bowser?.flameRequested, false)
    assert.equal(enemies.bowserFlames.length, castleFlag ? 0 : 1)
    assert.equal(enemies.takeNoiseCue(), castleFlag ? undefined : Sfx_BowserFlame)
  }
})

test('Bowser flames move left from offscreen at both speed presets and despawn after the left bound', () => {
  for (const [hardMode, lastActiveTick, firstX, lastX, lastFraction] of [[false, 247, 327, 28, 64], [true, 224, 326, 29, 0]] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x95, 0xff), flatGround(), 0,
      undefined, undefined, undefined, undefined, hardMode)
    enemies.step(50, 0)
    const flame = enemies.bowserFlames[0]
    for (let tick = 0; tick < 8; tick++) enemies.step(50, 0)
    assert.deepEqual([flame.x, flame.y, flame.xPositionFraction], [firstX, 112, 0])
    for (let tick = 8; tick < lastActiveTick; tick++) enemies.step(100, 0)
    assert.equal(enemies.bowserFlames[0], flame)
    assert.deepEqual([flame.x, flame.xPositionFraction], [lastX, lastFraction])
    enemies.step(100, 0)
    assert.equal(enemies.bowserFlames.includes(flame), false)
  }
})

test('a mouth flame holds its fractions during a freeze and stops steering at its target', () => {
  const blocks = flatGround()
  for (const [record, startY, ticksToTarget] of [[0x48, 136, 8], [0x4b, 184, 40]]) {
    const enemies = new EnemySystem(Uint8Array.of(record, 0xad, 0x58, 0x15, 0xff), blocks)
    const player = new MarioPlayer(80, 176)
    enemies.step(50, 0, player)
    const flame = enemies.bowserFlames[0]
    assert.deepEqual([flame.x, flame.y, flame.targetY], [306, startY, 144])
    enemies.step(100, 0, player, true)
    const sign = Math.sign(144 - startY)
    assert.deepEqual([flame.x, flame.y, flame.xPositionFraction], [304, startY + sign, 192])
    player.growFromMushroom()
    for (let tick = 0; tick < 59; tick++) {
      enemies.step(100, 0, player, true)
      player.step(blocks)
    }
    assert.deepEqual([flame.x, flame.y, flame.xPositionFraction], [304, startY + sign, 192])
    for (let tick = 1; tick < ticksToTarget; tick++) enemies.step(100, 0, player)
    assert.deepEqual([flame.x, flame.y, flame.xPositionFraction], [306 - ticksToTarget * 1.25, 144, 0])
    enemies.step(100, 0, player)
    assert.deepEqual([flame.x, flame.y], [304 - ticksToTarget * 1.25, 144])
  }
})

test('Bowser flames use post-move edge positions and keep animating through a freeze', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x95, 0xff), flatGround())
  enemies.step(50, 0)
  enemies.step(87, 0)
  assert.equal(enemies.sprites[0]?.x, 248)
  enemies.step(87, 0)
  assert.deepEqual(enemies.sprites, [{ x: 247, y: 112, flipH: false, flipV: true, bowserFlame: true }])
  const player = new MarioPlayer(180, 176)
  player.growFromMushroom()
  enemies.step(87, 0, player)
  assert.deepEqual(enemies.sprites, [{ x: 247, y: 112, flipH: false, flipV: undefined, bowserFlame: true }])
  enemies.step(79, 0, player)
  assert.equal(enemies.sprites[0]?.x, 255)
  assert.deepEqual(enemies.bowserFlames[0]?.collisionBox, { left: 334, right: 334, top: 116, bottom: 120 })
  enemies.step(78, 0, player)
  assert.deepEqual(enemies.sprites, [])
  assert.equal(enemies.bowserFlames[0]?.collisionBox, undefined)
  enemies.step(357, 0, player)
  assert.equal(enemies.sprites[0]?.x, -23)
  enemies.step(358, 0, player)
  assert.deepEqual(enemies.sprites, [])
})

test('staged Bowser flames flip on initialized bit 1 even when travel is frozen', () => {
  const game = stagedStandingRetry({
    ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x48, 0x80 | BowserFlame, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  attempt.scrollX = 65
  player.x = 140
  assert.equal(game.step()?.noise, Sfx_BowserFlame)
  const [flame] = enemies.bowserFlames
  assert.ok(flame)
  assert.equal(flame.x, 352)

  attempt.scrollX = 103
  game.step()
  const heldPosition = [flame.x, flame.y, flame.xPositionFraction]
  assert.deepEqual([flame.x, flame.xPositionFraction], [350, 0xc0])
  assert.deepEqual(enemies.sprites, [{ x: 247, y: flame.y, flipH: false, flipV: undefined, bowserFlame: true }])

  player.growFromMushroom()
  for (const [camera, x, flipV] of [[103, 247, undefined], [357, -7, true], [357, -7, true], [357, -7, undefined]] as const) {
    attempt.scrollX = camera
    game.step()
    assert.deepEqual([flame.x, flame.y, flame.xPositionFraction], heldPosition)
    assert.deepEqual(enemies.sprites, [{ x, y: flame.y, flipH: false, flipV, bowserFlame: true }])
  }
})

test('a late Bowser flame keeps its bank and tile indices when a hammer shares its first pair', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, areaType: AreaType.Castle, objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x46, 0x80 | Goomba, 0x46, Goomba, 0x46, Goomba, 0x46, Goomba, 0x46, BowserFlame, 0xff),
  })
  const { attempt } = game
  const { enemies, player, blockObjects: { miscObjects } } = attempt
  const owner = { x: 200, y: 96, movingDirection: Right_Dir, throwingHammer: true }
  assert.equal(miscObjects.spawnHammer(owner, 0, slot => enemies['slots'][slot] !== undefined), true)
  game.step()
  attempt.scrollX = 65
  player.x = 105
  game.step()
  const [flame] = enemies.bowserFlames
  assert.ok(flame)
  assert.equal(enemies['slots'][4], flame)
  enemies['slots'].fill(undefined, 0, 4)
  Object.assign(flame, { x: 230, y: 120 })
  player.growFromMushroom()

  game.step()
  assert.equal(attempt.enemySprites.some(draw => draw.bowserFlame), false)
  flame.x = 58
  game.step()
  const centered = attempt.enemySprites.find(draw => draw.bowserFlame)
  assert.ok(centered)
  assert.deepEqual([centered.x, centered.flipV, enemies.spriteOamOffset(centered), attempt.hammerOamWrites],
    [165, true, 0x90, [0x90]])
  game.step()
  const edge = attempt.enemySprites.find(draw => draw.bowserFlame)
  assert.ok(edge)
  assert.deepEqual([edge.x, edge.flipV, enemies.spriteOamOffset(edge), attempt.hammerOamWrites],
    [-7, undefined, 0xe8, [0xe8]])
  const tiles: number[][] = []
  const canvas = { fillStyle: '', fillRect(x: number, y: number) { tiles.push([x, y]) } }
  renderBowserFlameTile(canvas, edge.x, edge.y, resolvePalettes(GroundPaletteData, 0x22), 2)
  assert.ok(tiles.length > 0)
  assert.ok(tiles.every(([x, y]) => x >= 9 && x <= 16 && y >= 120 && y <= 127))
})

test('Bowser flame edge masks retain physical addresses and cull only the crowded rows', () => {
  const crowd = [0x30, 0x48, 0x60].flatMap((offset, i) =>
    normalEnemyEntries(offset, 64 + i * 32, 100, []))
  crowd.push(...normalEnemyEntries(0x78, 255, 80, []))
  const palettes = resolvePalettes(CastlePaletteData, 0x0f)
  for (const [x, visible] of [[-7, [[1, 1], [2, 9]]], [247, [[0, 247], [1, 255]]]] as const) {
    const entries = [0, 1, 2].flatMap(segment => bowserFlameTileX(x, segment) === undefined
      ? [] : [{ oamOffset: 0x90 + 4 * segment, y: 100 }])
    const admitted = evaluateSpriteScanlines([...crowd, ...entries])
    assert.deepEqual(Array.from(admitted.subarray(0x90 >> 2, 0x9c >> 2)),
      x < 0 ? [0, 0xff, 0xf0] : [0xff, 0xf0, 0])
    const pixels = new Set<number>()
    const canvas = { fillStyle: '', fillRect(px: number, y: number) { if (px < 256) pixels.add(y * 256 + px) } }
    for (let segment = 0; segment < 3; segment++) {
      renderBowserFlameTile(canvas, x, 100, palettes, segment, true, admitted[(0x90 >> 2) + segment])
    }
    const expected = visible.flatMap(([segment, left], i) =>
      Array.from(decodeTile(0x51 + segment)).flatMap((color, pixel) => {
        const row = 7 - (pixel >> 3)
        const px = left + (pixel & 7)
        return color && row >= 4 * i && px < 256 ? [(100 + row) * 256 + px] : []
      }))
    assert.ok(expected.length > 0)
    assert.deepEqual(pixels, new Set(expected))
  }
})

test('Bowser flame contact uses the narrow post-move box, not the full sprite or a stomp', () => {
  for (const [camera, x, y, hit] of [
    [100, 328, 84, true], [100, 327, 84, false], [100, 328, 83, false],
    [100, 350, 84, false], [79, 328, 84, false], [80, 328, 84, true], [87, 328, 84, true],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x95, 0xff), flatGround())
    enemies.step(50, 0)
    const player = new MarioPlayer(x, y)
    player.state = PlayerState.Falling
    player.ySpeed = 2
    enemies.step(camera, 0, player)
    assert.equal(player.isDying, hit, `camera=${camera}, position=${x},${y}`)
    assert.equal(enemies.score, 0)
  }
})

test('Bowser’s flame compares its post-move box with Mario’s saved landing edges', () => {
  for (const [x, initialY, phase, outsideLiveGate, hit] of [
    [342, 176, 2, false, false],
    [342, 177, 2, false, true],
    [343, 177, 2, false, false],
    [342, 177, 3, false, false],
    [342, 177, 2, true, false],
  ] as const) {
    const ground = flatGround()
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x95, 0xff), ground)
    enemies.step(50, 0)
    const [flame] = enemies.bowserFlames
    assert.ok(flame)
    Object.assign(flame, { y: 206, yMoveForce: 0 })
    const player = new MarioPlayer(x, initialY)
    Object.assign(player, { ySpeed: 1, state: PlayerState.Falling })
    player.startStarInvincibility()
    player.step(ground, 0, () => ({ minX: 100, maxX: 355 }))
    assert.equal(player.y, 176)
    if (outsideLiveGate) player.y = 208
    enemies.step(100, 0, player, false, true, x - 100, undefined, 0, phase)

    assert.equal(flame.defeated, hit)
    assert.deepEqual(enemies.scorePopups, hit ? [{ x: 235, y: 195, scoreCode: 2 }] : [])
    const draw = enemies.sprites[0]
    assert.deepEqual([draw?.x, draw?.y, draw?.bowserFlame], [235, 206, true], 'contact follows the flame draw')
  }
})

test('Bowser flames check for Mario only on even ticks during normal control', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x95, 0xff), flatGround())
  enemies.step(50, 0)
  const player = new MarioPlayer(328, 84)
  enemies.step(100, 0, player, true)
  assert.equal(player.isDying, false)
  enemies.step(100, 0, player)
  assert.equal(player.isDying, false)
  enemies.step(100, 0, player)
  assert.equal(player.isDying, true)
})

test('star contact defeats a Bowser flame once, without stopping its offscreen travel', () => {
  const cues: number[] = []
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x95, 0xff), flatGround(), 0, cue => cues.push(cue))
  enemies.step(50, 0)
  const flame = enemies.bowserFlames[0]
  const player = new MarioPlayer(328, 84)
  player.startStarInvincibility()
  enemies.step(100, 0, player)
  assert.deepEqual([flame.defeated, flame.y, player.isDying, enemies.score, cues],
    [true, 110, false, 0, [Sfx_EnemySmack]])
  assert.equal(enemies.sprites[0]?.bowserFlame, true)
  assert.deepEqual(enemies.scorePopups, [{ x: 235, y: 101, scoreCode: 2 }])
  assert.equal(enemies.hitByFireball(333, 108, 100, player.x), false)
  for (let elapsed = 1; elapsed <= 6; elapsed++) {
    enemies.step(100, 0, player)
    assert.deepEqual(enemies.sprites, [])
    if (elapsed === 1) assert.equal(flame.x, 334)
    assert.deepEqual(enemies.scorePopups, [{ x: 235, y: 101 - elapsed, scoreCode: 2 }])
    assert.equal(enemies.score, elapsed < 5 ? 0 : 200)
  }
  assert.deepEqual(cues, [Sfx_EnemySmack])
})

test('a Star-stunned flame keeps its fixed travel but passes the stun speeds and facing to a replacement fish', () => {
  for (const [area, playerX, direction, xSpeed, ySpeed] of [
    [AreaType.Ground, 328, Right_Dir, 16, -3],
    [AreaType.Water, 337, Left_Dir, -16, -1],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x95, 0xff), flatGround(), 0, undefined, area)
    enemies['retiredEnemyMotion'][0] = {
      x: 0, y: 0, xSpeed: 7, ySpeed: 2, movingDirection: Left_Dir,
      xPositionFraction: 255, yPositionFraction: 0, yMoveForce: 1, boundBoxControl: 9,
    }
    enemies.step(50, 0)
    const [flame] = enemies.bowserFlames
    assert.ok(flame)
    assert.deepEqual([flame.xSpeed, flame.ySpeed, flame.movingDirection, flame.xPositionFraction], [7, 2, Left_Dir, 0])
    const targetY = flame.y
    const player = new MarioPlayer(playerX, targetY - 28)
    player.startStarInvincibility()
    const step = (camera: number, phase: number) =>
      enemies.step(camera, 0, player, false, true, player.x - camera, undefined, 0, phase)
    step(100, 2)
    assert.deepEqual([flame.x, flame.y, flame.defeated, flame.xSpeed, flame.ySpeed, flame.movingDirection],
      [335, targetY - 2, true, xSpeed, ySpeed, direction])
    step(100, 3)
    assert.deepEqual([flame.x, flame.y, flame.xPositionFraction], [334, targetY - 2, 0x80])
    step(500, 4)
    assert.equal(enemies.bowserFlames.length, 0)

    player.x = 140
    enemies['frenzyTimer'] = 3
    enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
    step(100, 5)
    const [fish] = enemies.flyingCheepCheeps
    assert.ok(fish && enemies['slots'][0] === fish)
    assert.deepEqual([fish.x, fish.y, fish.xSpeed, fish.ySpeed, fish.retainedDirection, fish.xPositionFraction,
      fish.yMoveForce, fish.yPositionFraction],
    [333, targetY + 6, xSpeed, ySpeed, direction, 0x40, 0, flame.yPositionFraction])
  }
})

test('staged plant, Podoboo, and flame Star contacts skip the odd overlap and credit after the even hit', () => {
  for (const id of [PiranhaPlant, Podoboo, BowserFlame]) {
    const game = stagedStandingRetry({
      ...resolveAreaData(0, 0),
      enemyData: id === PiranhaPlant ? Uint8Array.of(0xff) : Uint8Array.of(0x48, 0x80 | id, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    attempt.scrollX = 65
    player.x = 140
    game.step()
    attempt.scrollX = 100
    game.step()
    if (id === PiranhaPlant) assert.equal(enemies.spawnPiranhaPlant({ x: 320, y: 136 }), true)
    const [hazard] = id === PiranhaPlant ? enemies.pipePlants : id === Podoboo ? enemies.podoboos : enemies.bowserFlames
    assert.ok(hazard)
    if (id === Podoboo) Object.assign(hazard, { y: 136, ySpeed: -1, yMoveForce: 0, yPositionFraction: 0, intervalTimer: 2 })
    if (id === BowserFlame) attempt.scrollX = 128
    Object.assign(player, {
      x: hazard.x - 4, y: hazard.y - (id === BowserFlame ? 25 : 10),
      ySpeed: 0, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping,
    })
    player.startStarInvincibility()

    assert.equal(game.step()?.squareOne, undefined, `odd phase for ID ${id}`)
    assert.ok(hazard.collisionBox && player.overlapsBox(hazard.collisionBox))
    assert.equal(hazard.defeated, false)
    assert.equal(game.step()?.squareOne, Sfx_EnemySmack, `even phase for ID ${id}`)
    assert.equal(hazard.defeated, true)
    assert.equal(enemies.sprites.length, 1)
    assert.equal(enemies.scorePopups[0]?.scoreCode, 2)
    assert.equal(game.score, 0)

    for (let phase = 175; phase <= 180; phase++) {
      game.step()
      if (id !== PiranhaPlant && phase === 175) {
        assert.equal(enemies.spriteOamOffset(attempt.enemySprites[0]), 0x88)
        assert.equal(enemies.scorePopupOamOffset(attempt.enemyScoreSprites[0]), 0x58)
      }
      assert.deepEqual([game.score, game.hudScore], [phase >= 179 ? 200 : 0, phase === 180 ? 200 : 0])
    }
  }
})

test('Bowser flame cleanup cancels its Star award if the flame crosses the bound on the credit tick', () => {
  for (const camera of [401, 402]) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x95, 0xff), flatGround())
    enemies.step(50, 0)
    const player = new MarioPlayer(328, 84)
    player.startStarInvincibility()
    for (let frame = 2; frame <= 6; frame++) enemies.step(100, 0, player)
    const [flame] = enemies.bowserFlames
    assert.equal(flame.defeated, true)
    assert.equal(enemies.score, 0)
    enemies.step(camera, 0, player)
    assert.equal(flame.x, 329)
    const retained = camera === 401
    assert.deepEqual(enemies.bowserFlames, retained ? [flame] : [])
    assert.deepEqual(enemies.scorePopups, retained ? [{ x: 235, y: 96, scoreCode: 2 }] : [])
    assert.equal(enemies.score, retained ? 200 : 0)
    enemies.step(402, 0, player)
    assert.deepEqual(enemies.bowserFlames, [])
    assert.deepEqual(enemies.scorePopups, [])
    assert.equal(enemies.score, retained ? 200 : 0)
  }
})

test('fireballs use the flame’s saved narrow box and both offscreen masks', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x95, 0xff), flatGround())
  enemies.step(50, 0)
  assert.equal(enemies.hitByFireball(333, 108, 100, 300), false)
  enemies.step(87, 0) // origin at screen X=248
  assert.equal(enemies.hitByFireball(333, 108, 87, 300), true)
  enemies.step(341, 0) // origin at screen X=-7
  assert.equal(enemies.hitByFireball(341, 108, 341, 300), false, 'the shot is itself offscreen')
  assert.equal(enemies.hitByFireball(342, 108, 341, 300), true)
  enemies.step(341, 0) // origin at screen X=-8, with part of the sprite still onscreen
  assert.equal(enemies.sprites[0]?.bowserFlame, true)
  assert.equal(enemies.hitByFireball(342, 108, 341, 300), false)
  enemies.step(100, 0) // saved box begins at (338,116)
  assert.equal(enemies.hitByFireball(332, 108, 103, 300), false)
  assert.equal(enemies.hitByFireball(333, 107, 103, 300), false)
  assert.equal(enemies.hitByFireball(333, 108, 103, 300), true)
})

test('the flame’s lower box reaches Mario at Y=235 and admits shots through $ef but not $f0', () => {
  for (const [origin, playerHit, shotHit] of [
    [235, true, true], [236, false, true], [0xef, false, true], [0xf0, false, false],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x95, 0xff), flatGround())
    enemies.step(50, 0)
    const [flame] = enemies.bowserFlames
    assert.ok(flame)
    Object.assign(flame, { y: origin, yMoveForce: 0 })
    const player = new MarioPlayer(330, 207)
    enemies.step(100, 0, player, false, true, 230, undefined, 0, 2)
    assert.equal(player.isDying, playerHit)
    assert.equal(enemies.hitByFireball(344, 236, 103, player.x), shotHit)
    assert.equal(flame.defeated, false, 'a shot can explode without damaging the flame')
  }
})

test('a fireball explodes on an even tick without stopping or weakening Bowser’s flame', () => {
  const blocks = flatGround()
  const cues: number[] = []
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x95, 0xff), blocks, 0, cue => cues.push(cue))
  const shots = new FireballSystem(blocks, enemies)
  const player = makeFireMario(blocks, 325)
  player.y = 104
  enemies.step(50, 0)
  assert.equal(enemies.takeNoiseCue(), Sfx_BowserFlame)
  const flame = enemies.bowserFlames[0]
  enemies.step(100, 0)
  shots.step(1, 100, B_Button, player)
  enemies.step(100, 0)
  shots.step(2, 100, B_Button, player)
  assert.equal(shots.sprites[0].kind, 'fireball')
  const victim = new MarioPlayer(326, 84)
  enemies.step(100, 0, victim)
  assert.equal(victim.isDying, true)
  assert.equal(enemies.sprites[0]?.bowserFlame, true)
  shots.step(3, 100, 0, player)
  assert.deepEqual(shots.sprites, [{ kind: 'explosion', x: 337, y: 112, frame: 0 }])
  assert.equal(enemies.bowserFlames[0], flame)
  assert.deepEqual([flame.x, flame.y, flame.defeated, enemies.score], [333, 112, false, 0])
  assert.deepEqual(cues, [])
  assert.equal(enemies.takeNoiseCue(), undefined)
  assert.deepEqual(enemies.scorePopups, [])
})

test('hitting a higher-slot flame does not end the scan before an overlapping Bowser half', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0x58, 0x15, 0xff), flatGround())
  enemies.step(50, 0)
  enemies.step(100, 0)
  assert.equal(enemies.hitByFireball(310, 133, 100, 300), true)
  assert.equal(enemies.bowser?.hitPoints, 4)
  assert.equal(enemies.bowserFlames[0]?.defeated, false)
})

test('only the selected downward foot probe triggers an axe, even beyond normal landing depth', () => {
  for (const [x, y, speed, expectedColumn] of [
    [124, 0x67, 1, 8], [132, 0x67, 1, 9], [124, 0x64, -1, undefined],
    [116, 0x70, 0, undefined], [120, 0x75, -1, undefined],
  ] as const) {
    const blocks = flatGround()
    blocks.setMetatile(8, 6, AXE_METATILE)
    const player = new MarioPlayer(x, y)
    player.state = PlayerState.Falling
    player.ySpeed = speed
    player.step(blocks)
    assert.deepEqual(player.axeContact, expectedColumn === undefined ? undefined : { column: expectedColumn, row: 6 })
    if (expectedColumn !== undefined) assert.deepEqual([player.xSpeed, player.y, player.state], [0x18, 0x68, PlayerState.Falling])
  }

  const blocks = flatGround()
  blocks.setMetatile(7, 6, 0x51)
  blocks.setMetatile(8, 6, AXE_METATILE)
  const player = new MarioPlayer(124, 0x60)
  player.step(blocks)
  assert.equal(player.state, PlayerState.Grounded)
  assert.equal(player.axeContact, undefined)
})

test('the castle axe clears the probed collision cell, uploads a blank, and hands off before gameplay runs', () => {
  for (const [x, eraseColumn] of [[126, 8], [132, 9]]) {
    const sources = { areaData: [], enemyData: [] }
    registerAreaData(sources, 0x60, Uint8Array.of(0x50, 0x01, 0x8d, 0x42, 0x96, 0x00, 0xfd),
      Uint8Array.of(0x18, 0xad, 0xff))
    const game = new WorldOneGame(getAreaDataAddrs(0x60, sources), sources)
    game.step()
    const { attempt } = game
    const { player, world, enemies } = attempt
    const blocks = attempt['parser'].blockBuffer
    const boss = enemies.bowser
    assert.ok(boss)
    const timer = boss.frameTimer
    const tiles = (column: number) => [
      world.getTile(column * 2, 16), world.getTile(column * 2, 17),
      world.getTile(column * 2 + 1, 16), world.getTile(column * 2 + 1, 17),
    ]
    const original = tiles(eraseColumn)
    const palette = world.getPalette(eraseColumn * 2, 16)
    const neighboringTile = blocks.getMetatile(eraseColumn === 8 ? 9 : 8, 6)
    assert.notEqual(blocks.getMetatile(eraseColumn, 6), 0)
    player.x = x
    player.y = 0x67
    player.state = PlayerState.Falling
    player.ySpeed = 1
    assert.equal(game.step(), undefined)
    assert.equal(attempt.castleEndTask, 'bridgeCollapse')
    assert.equal(blocks.getMetatile(eraseColumn, 6), 0)
    assert.equal(blocks.getMetatile(eraseColumn === 8 ? 9 : 8, 6), neighboringTile)
    assert.deepEqual(tiles(eraseColumn), original)
    assert.equal(boss.frameTimer, timer)

    for (let i = 0; i < 30; i++) game.step(Right_Dir | A_Button | B_Button)
    assert.deepEqual(tiles(eraseColumn), [...resolveMetatileByte(0).tiles])
    assert.equal(world.getPalette(eraseColumn * 2, 16), palette)
    assert.deepEqual([player.x, player.y, player.xSpeed, boss.frameTimer], [x, 0x68, 0x18, timer])
    assert.deepEqual([game.score, game.coins, game.time, game.nextArea], [0, 0, 400, undefined])
  }
})

test('victory draws the queued Star palette and retains it after the Star timer expires', () => {
  const game = setupBridgeCastle(Uint8Array.of(0x18, 0xad, 0xff))
  const { attempt } = game
  const { player } = attempt
  player.startStarInvincibility()
  game.step()
  assert.deepEqual([attempt.playerPalette, attempt['queuedStarPalette']], [0, 2])
  player['starTimer'] = 1
  touchBridgeAxe(game)
  assert.equal(attempt.playerPalette, 0)

  for (let tick = 0; tick < 22; tick++) {
    game.step()
    assert.equal(attempt.playerPalette, 2)
  }
  assert.equal(attempt.castleEndTask, 'bridgeCollapse')
  assert.equal(player.isStarInvincible, false)
})

test('the axe sequence expires an existing throw overlay without stepping the projectile', () => {
  const game = setupBridgeCastle(Uint8Array.of(0x18, 0xad, 0xff))
  const { attempt } = game
  const { player, fireballs } = attempt
  Object.assign(player, { big: true, status: 'fire' })
  assert.equal(game.step(B_Button)?.squareOne, Sfx_Fireball)
  assert.equal(player.throwingRows, 4)
  const lastGameplayShot = fireballs.sprites.slice()
  touchBridgeAxe(game)
  assert.equal(attempt.axeContactFrame, true)
  assert.equal(attempt.axeSpriteUploadEmpty, false)
  assert.equal(attempt.spriteCastleEndTask, undefined)
  assert.equal(attempt.playerSprite.artwork.throwingRows, 4)
  assert.deepEqual(attempt.fireballDraw.sprites, lastGameplayShot)
  const [shot] = fireballs['slots']
  const shotPosition = [shot.x, shot.y, shot.state]
  const playerPosition = [player.x, player.y]
  const timer = player['walkTimer']
  assert.ok(timer > 1)

  for (let tick = 1; tick <= timer + 1; tick++) {
    assert.equal(game.step(B_Button | Left_Dir)?.squareOne, undefined)
    assert.equal(attempt.axeContactFrame, false)
    assert.equal(attempt.axeSpriteUploadEmpty, tick === 1)
    assert.deepEqual([player.x, player.y], playerPosition)
    assert.deepEqual([shot.x, shot.y, shot.state], shotPosition)
    assert.deepEqual(fireballs.sprites, [])
    assert.equal(player.throwingRows, tick <= timer ? 3 : 0)
    assert.equal(player['fireballThrowingTimer'], Math.max(0, timer - tick))
    if (tick === 2) assert.equal(attempt.playerSprite.artwork.throwingRows, 3)
  }
})

test('Bowser uploads the front and sixth-slot rear banks across axe contact and collapse', () => {
  const game = setupBridgeCastle(Uint8Array.of(0x18, 0x86, 0x18, Goomba, 0x18, Goomba, 0x18, Goomba, 0x18, Bowser, 0xff))
  const { attempt } = game
  const { enemies } = attempt
  const boss = enemies.bowser
  assert.ok(boss)
  assert.deepEqual([boss.frontSlot, boss.rearSlot], [4, 5])
  const banks = (sprites: typeof attempt.enemySprites) => sprites.filter(draw => draw.bowserPose)
    .map(draw => [draw.bowserPose, enemies.spriteOamOffset(draw)])
  assert.deepEqual(banks(enemies.sprites), [['front', 0x90], ['rear', 0xa8]])

  touchBridgeAxe(game)
  assert.deepEqual(banks(attempt.enemySprites), [['front', 0x90], ['rear', 0xa8]])
  boss.feetCounter = 1
  assert.equal(game.step()?.squareTwo, Sfx_Blast)
  assert.equal(attempt.axeSpriteUploadEmpty, true)
  assert.deepEqual(banks(enemies.sprites), [['front', 0x58], ['rearAlternate', 0x70]])
  game.step()
  assert.equal(attempt.axeSpriteUploadEmpty, false)
  assert.deepEqual(banks(attempt.enemySprites), [['front', 0x58], ['rearAlternate', 0x70]])
  const [front, rear] = attempt.enemySprites.filter(draw => draw.bowserPose)
  assert.equal(enemies.normalSpriteOamY(front), front.y)
  assert.equal(enemies.normalSpriteOamY(rear), front.y + 8)
  assert.equal(rear.flipV, undefined)
  assert.deepEqual(banks(enemies.sprites), [['front', 0x90], ['rearAlternate', 0xa8]])

  Object.assign(boss, { bridgeCollapseOffset: 15, y: 0xde, ySpeed: 2 })
  game.step()
  assert.equal(boss.y, 0xe0)
  const outgoing = enemies.sprites.slice()
  assert.ok(outgoing.some(sprite => sprite.bowserPose?.startsWith('rear')))
  assert.equal(game.step()?.eventMusic, Silence)
  assert.deepEqual(attempt.enemySprites, outgoing)
  assert.equal(enemies.bowser, undefined)
  assert.equal(enemies['slots'][5], boss, 'victory dispatches slot zero only, so the duplicate flag is not checked')
  assert.equal(game.step()?.eventMusic, EndOfCastleMusic)
  assert.deepEqual(attempt.enemySprites, [])
  assert.equal(enemies['slots'][5], boss)
})

test('the bridge uploads 15 patches with sound, then Bowser falls upright and clears the enemy slots', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const game = setupBridgeCastle(Uint8Array.of(0x18, 0xad, 0x28, 0x15, 0xff))
  const { attempt } = game
  const { world, enemies, player } = attempt
  const boss = enemies.bowser!
  assert.equal(boss.feetCounter, 30)
  assert.equal(enemies.bowserFlames.length, 1)
  touchBridgeAxe(game)

  const cells = [[13, 6], [12, 7], ...Array.from({ length: 13 }, (_, i) => [12 - i, 8])]
  const read = (column: number, row: number) => {
    const x = column * 2
    const y = (row + 2) * 2
    return [world.getTile(x, y), world.getTile(x, y + 1), world.getTile(x + 1, y), world.getTile(x + 1, y + 1)]
  }
  const original = cells.map(([column, row]) => read(column, row))
  const blank = [...resolveMetatileByte(0).tiles]
  for (const tiles of original) assert.notDeepEqual(tiles, blank)
  const blocks = game.attempt['parser'].blockBuffer
  const originalCollision = cells.map(([column, row]) => blocks.getMetatile(column, row))
  assert.deepEqual(originalCollision.slice(0, 3), [AXE_METATILE, 0, 0x89])

  const first = 30
  const last = first + 4 * 14
  for (let tick = 1; tick <= last + 1; tick++) {
    const removal = tick >= first && tick <= last && (tick - first) % 4 === 0
    const stagedSprites = enemies.sprites.slice()
    const cue = game.step(A_Button | B_Button | Right_Dir)
    audio.step(cue)
    assert.equal(cue?.squareTwo, removal ? (tick === last ? Sfx_BowserFall : Sfx_Blast) : undefined)
    assert.equal(cue?.noise, removal ? Sfx_BrickShatter : undefined)
    assert.equal(cue?.eventMusic, undefined)
    assert.deepEqual(cells.map(([column, row], i) => read(column, row)), original.map((tiles, i) =>
      tick > first + i * 4 ? blank : tiles))
    assert.deepEqual([boss.x, boss.y, game.attempt.castleEndTask], [272, 128, 'bridgeCollapse'])
    assert.deepEqual(enemies.sprites.map(s => [s.bowserPose, s.flipV]), [
      ['front', undefined], [boss.bridgeCollapseOffset % 2 ? 'rearAlternate' : 'rear', undefined],
    ])
    if (tick > 1) assert.deepEqual(attempt.enemySprites, stagedSprites)
  }
  const starts = cells.flatMap((_, index) => {
    const upload = first + 4 * index + 1
    return [upload, upload]
  })
  assert.deepEqual(sounds.map(sound => Math.round(sound.startedAt! * NTSC_FRAME_RATE)), starts)
  assert.notEqual(sounds.at(-2)?.buffer, sounds[0].buffer)
  assert.equal(sounds.at(-1)?.buffer, sounds[1].buffer)
  assert.deepEqual([boss.bridgeFalling, boss.ySpeed, boss.yMoveForce], [true, 0, 0x0f])
  assert.deepEqual(cells.map(([column, row]) => blocks.getMetatile(column, row)), originalCollision)
  for (let i = 0; i < 6; i++) {
    const stagedY = boss.y
    game.step()
    assert.equal(attempt.enemySprites[0]?.y, stagedY)
  }
  assert.equal(boss.y, 129)
  for (let i = 0; i < 100 && boss.y < 0xe0; i++) assert.equal(game.step(), undefined)
  assert.ok(boss.y === 0xe0 || boss.y === 0xe1)
  assert.equal(game.attempt.castleEndTask, 'bridgeCollapse')
  const outgoingSprites = enemies.sprites.slice()
  assert.equal(game.step()?.eventMusic, Silence)
  assert.equal(game.attempt.castleEndTask, 'setupVictory')
  assert.equal(enemies.bowser, undefined)
  assert.deepEqual(enemies.bowserFlames, [])
  assert.deepEqual(enemies.sprites, [])
  assert.deepEqual(attempt.enemySprites, outgoingSprites)
  assert.equal(game.step()?.eventMusic, EndOfCastleMusic)
  assert.deepEqual(attempt.enemySprites, [])
  assert.deepEqual([player.x, player.y, game.score, game.time], [212, 104, 0, 400])
})

test('staged bridge Bowser uses initialized contact parity without shifting bridge writes', () => {
  const sources = { areaData: new Array<Uint8Array>(), enemyData: new Array<Uint8Array>() }
  registerAreaData(sources, 0x60, Uint8Array.of(0x50, 1, 0x0d, 0x44, 0xcd, 0x43, 0xdd, 0x42, 0xfd),
    Uint8Array.of(0x18, 0x80 | Bowser, 0xff))
  const game = stagedStandingRetry(getAreaDataAddrs(0x60, sources))
  const { attempt } = game
  const { enemies, player, world } = attempt
  attempt.scrollX = 48
  for (let phase = 171; phase <= 173; phase++) game.step()
  touchBridgeAxe(game)
  const boss = enemies.bowser
  assert.ok(boss)
  Object.assign(boss, { feetCounter: 2, x: player.x + 4 })
  Object.assign(player, { big: true, status: 'big' })
  // Exercise a collapse where the local enemy count and the NMI byte disagree.
  enemies['frame']++
  const axeTile = world.getTile(26, 16)
  assert.notEqual(axeTile, 0x124)

  assert.equal(game.step(), undefined)
  assert.equal(game['frameCounter'], 175)
  const { collisionBox } = boss.halves[0]
  assert.ok(collisionBox && player.overlapsBox(collisionBox))
  assert.deepEqual([player.isInjuryRecovering, boss.halves[0].playerContact, boss.feetCounter], [false, false, 1])

  const cue = game.step()
  assert.deepEqual([game['frameCounter'], cue?.squareOne, cue?.squareTwo, cue?.noise, cue?.queueForNextSoundPass],
    [176, Sfx_PipeDown_Injury, Sfx_Blast, Sfx_BrickShatter, true])
  assert.deepEqual([player.isInjuryRecovering, boss.halves[0].playerContact, boss.feetCounter, boss.bridgeCollapseOffset],
    [true, true, 4, 1])
  assert.equal(world.getTile(26, 16), axeTile)
  assert.equal(game.step(), undefined)
  assert.deepEqual([world.getTile(26, 16), boss.y, boss.feetCounter], [0x124, 128, 3])
})

test('synchronous bridge Bowser skips the odd frame after the axe', () => {
  const game = setupBridgeCastle(Uint8Array.of(0x18, 0x80 | Bowser, 0xff))
  const { enemies, player } = game.attempt
  touchBridgeAxe(game)
  const boss = enemies.bowser
  assert.ok(boss)
  boss.x = player.x + 4
  Object.assign(player, { big: true, status: 'big' })

  assert.equal(game.step()?.squareOne, undefined)
  assert.deepEqual([game['frameCounter'], boss.halves[0].playerContact, boss.feetCounter], [5, false, 29])
  assert.equal(game.step()?.squareOne, Sfx_PipeDown_Injury)
  assert.deepEqual([game['frameCounter'], boss.halves[0].playerContact, boss.feetCounter], [6, true, 28])
})

test('bridge collapse skips straight to victory setup if Bowser is absent or already defeated', () => {
  for (const aliveAtStart of [false, true]) {
    const game = setupBridgeCastle(aliveAtStart ? Uint8Array.of(0x18, 0xad, 0xff) : Uint8Array.of(0xff))
    const { enemies, world } = game.attempt
    if (aliveAtStart) {
      for (let hit = 0; hit < 5; hit++) assert.equal(enemies.hitByFireball(272, 122, 48, 200), true)
      game.step()
      assert.equal(enemies.bowser?.defeated, true)
    }
    const bridgeTile = world.getTile(24, 20)
    touchBridgeAxe(game)
    const cue = game.step()
    assert.deepEqual([cue?.eventMusic, cue?.squareTwo, cue?.noise], [Silence, undefined, undefined])
    assert.equal(game.attempt.castleEndTask, 'setupVictory')
    assert.equal(enemies.bowser, undefined)
    assert.equal(world.getTile(24, 20), bridgeTile)
    assert.equal(game.step()?.eventMusic, EndOfCastleMusic)
  }
})

test('a straddled axe can restart victory setup until Mario descends past its collision row', () => {
  const game = setupBridgeCastle(Uint8Array.of(0xff))
  const { attempt, attempt: { player } } = game
  const blocks = attempt['parser'].blockBuffer
  assert.equal(blocks.getMetatile(13, 6), AXE_METATILE)
  Object.assign(player, { x: 217, y: 96, state: PlayerState.Falling, ySpeed: 4 })

  game.step()
  assert.equal(attempt.castleEndTask, 'bridgeCollapse')
  assert.equal(blocks.getMetatile(13, 6), AXE_METATILE)
  assert.equal(game.step()?.eventMusic, Silence)
  assert.equal(game.step()?.eventMusic, EndOfCastleMusic)

  game.step()
  assert.equal(attempt.castleEndTask, 'bridgeCollapse')
  assert.equal(blocks.getMetatile(13, 6), AXE_METATILE)
  assert.equal(attempt.enemies.bowser, undefined)
  assert.equal(game.step()?.eventMusic, Silence)
  assert.equal(game.step()?.eventMusic, EndOfCastleMusic)

  for (let tick = 0; tick < 20 && player.y < 112; tick++) game.step()
  assert.ok(player.y >= 112)
  assert.equal(attempt.castleEndTask, 'victoryWalk')
  assert.equal(blocks.getMetatile(13, 6), AXE_METATILE)
  assert.equal(game.step()?.eventMusic, undefined)
  assert.equal(attempt.castleEndTask, 'victoryWalk')
})

test('castle music cuts on victory setup and the fanfare begins on the first walk tick', async t => {
  const notes = recordAudioSources(t)
  const castle = {
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(32),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88, 0, 0xa0),
  }
  const fanfare = { ...castle, data: Uint8Array.of(0x80, 4, 0) }
  const audio = new GameAudio({ [CastleMusic]: castle }, { [EndOfCastleMusic]: fanfare })
  await audio.activate()
  const game = setupBridgeCastle(Uint8Array.of(0xff))
  const { attempt } = game
  touchBridgeAxe(game)
  const startingX = attempt.player.x
  const step = () => audio.step(game.step(0, audio.eventMusicActive), attempt)
  audio.step(undefined, attempt)
  assert.equal(notes.length, 1)

  step()
  assert.deepEqual([attempt.castleEndTask, attempt.player.x], ['setupVictory', startingX])
  assert.equal(notes[0].stoppedAt, undefined)

  step()
  assert.deepEqual([attempt.castleEndTask, attempt.player.x], ['victoryWalk', startingX])
  assert.equal(Math.round(notes[0].stoppedAt! * NTSC_FRAME_RATE), 3)
  assert.equal(audio.eventMusicActive, false)
  assert.equal(notes.length, 1)

  step()
  assert.ok(attempt.player.x > startingX)
  assert.equal(audio.eventMusicActive, true)
  assert.deepEqual(notes.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [1, 4])
  assert.notEqual(notes[1].buffer, notes[0].buffer)
})

test('victory loads one enemy slot, then draws the stationary rescue sprite at the clipped screen edges', () => {
  for (const [world, castleRescue] of [[0, 'retainer'], [7, 'princess']] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x93, 0xb5, 0xa8, 0x15, 0xff), flatGround(), world)
    const player = new MarioPlayer(400, 176)
    const stepVictory = (camera: number, tasks = 0, base = 0x30) =>
      enemies.stepVictory(camera, tasks, player, player.x - camera, undefined, Uint8Array.of(base))
    stepVictory(80)
    stepVictory(145, 7)
    assert.deepEqual(enemies.sprites, [])
    stepVictory(145)
    assert.deepEqual(enemies.sprites, []) // the initializer does not draw
    stepVictory(145, 0, 0x88)
    assert.deepEqual(enemies.sprites, [{ x: 255, y: 0xb8, flipH: false, castleRescue }])
    assert.equal(enemies.spriteOamOffset(enemies.sprites[0]), 0x88)
    assert.equal(enemies.bowserFlames.length, 0)

    stepVictory(160, 7, 0xd0)
    assert.deepEqual(enemies.sprites, [{ x: 240, y: 0xb8, flipH: false, castleRescue }])
    assert.equal(enemies.spriteOamOffset(enemies.sprites[0]), 0xd0)
    assert.equal(enemies.hitByFireball(400, 184, 160, player.x), false)
    assert.equal(player.isDying, false)
    assert.equal(enemies.score, 0)

    stepVictory(400, 0, 0x88)
    const [edge] = enemies.sprites
    const y = enemies.normalSpriteOamY(edge)
    assert.equal(y, 0xb8)
    const entries = normalEnemyEntries(0x88, edge.x, y, [])
    assert.deepEqual(entries, [{ oamOffset: 0x8c, y }, { oamOffset: 0x94, y: y + 8 }, { oamOffset: 0x9c, y: y + 16 }])
    const crowd = [0x28, 0x40, 0x58].flatMap((offset, i) =>
      normalEnemyEntries(offset, 64 + i * 32, y, []))
    crowd.push(...normalEnemyEntries(0x70, 184, y - 20, []))
    const admitted = evaluateSpriteScanlines([...crowd, ...entries])
    assert.deepEqual(entries.map(({ oamOffset }) => admitted[oamOffset >> 2]), [0xf0, 0xff, 0xff])
    const pixels = new Set<number>()
    const canvas = { fillStyle: '', fillRect(x: number, y: number) { pixels.add(y * 256 + x) } }
    renderCastleRescue(canvas, edge.x, y, resolvePalettes(CastlePaletteData, 0x0f), castleRescue, 7, (x, py) =>
      (admitted[(0x88 >> 2) + 2 * ((py - y) >> 3) + Number(x >= 8)] & (1 << ((py - y) & 7))) === 0)
    const tiles = castleRescue === 'retainer' ? [0xcd, 0xce, 0xcf] : [0x7b, 0xdb, 0xd8]
    const expected = tiles.flatMap((tile, row) => Array.from(decodeTile(tile)).flatMap((color, i) => {
      const py = i >> 3
      const px = i & 7
      return color && (row !== 0 || py >= 4)
        ? [(y + row * 8 + py) * 256 + 8 + (castleRescue === 'retainer' || row === 2 ? 7 - px : px)] : []
    }))
    assert.ok(expected.some(pixel => pixel < (y + 8) * 256))
    assert.deepEqual(pixels, new Set(expected))

    stepVictory(407)
    assert.deepEqual(enemies.sprites, [{ x: -7, y: 0xb8, flipH: false, castleRescue }])
    stepVictory(408)
    assert.deepEqual(enemies.sprites, [])
  }
})

test('a victory firebar compares its scrolled pivot with the previous player sprite X', () => {
  for (const [x, hit] of [[312, true], [327, false]] as const) {
    const game = setupVictoryWalk(50, true, Uint8Array.of(0x46, 0x9b, 0xff))
    const { attempt } = game
    const { player, enemies } = attempt
    attempt.scrollX = 100
    attempt.spriteX = x - 100
    Object.assign(player, {
      x, y: 76, xSpeed: 0, xSpeedAbsolute: 0, xMoveForce: 0, xPositionFraction: 0,
      ySpeed: 0, yMoveForce: 0, movingDirection: Right_Dir, state: PlayerState.Grounded,
    })
    game.step()
    const bar = enemies.sprites[0]
    assert.ok(bar?.firebar)
    assert.deepEqual([attempt.scrollX, attempt.spriteX, bar.x, bar.y], [101, x - 101, 223, 100])
    assert.equal(player.isDying, hit)
  }
})

test('a staged victory firebar uses initialized artwork phase without shifting its collision or scroll', () => {
  const sources = { areaData: new Array<Uint8Array>(), enemyData: new Array<Uint8Array>() }
  registerAreaData(sources, 0x60, Uint8Array.of(0x50, 1, 0x3d, 0x46, 0xdd, 0x42, 0x45, 0x80, 0x65, 0x80, 0xfd),
    Uint8Array.of(0x46, 0x9b, 0xff))
  const game = stagedStandingRetry(getAreaDataAddrs(0x60, sources))
  enterVictoryWalk(game, 50)
  const { attempt } = game
  const { player, enemies } = attempt
  Object.assign(attempt, { scrollX: 100, spriteX: 212 })
  Object.assign(player, {
    x: 312, y: 76, big: true, status: 'big', state: PlayerState.Grounded, movingDirection: Right_Dir,
    xSpeed: 0, xSpeedAbsolute: 0, xMoveForce: 0, xPositionFraction: 0, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0,
  })

  const [firebar] = enemies.shortFirebars
  assert.ok(firebar)
  for (const [phase, scroll, x, flip, pivotOamOffset] of [
    [174, 101, 223, true, 0x88], [175, 103, 221, true, 0xd0], [176, 104, 220, false, 0x30],
  ] as const) {
    const stagedSprites = enemies.sprites.slice()
    const stagedScroll = attempt.scrollX
    const cue = game.step()
    assert.equal(cue?.squareOne, phase === 174 ? Sfx_PipeDown_Injury : undefined)
    assert.equal(player.isInjuryRecovering, true)
    assert.deepEqual([game['frameCounter'], attempt.scrollX, firebar.spinState], [phase, scroll, 0x28])
    assert.equal(attempt.backgroundScrollX, stagedScroll)
    assert.deepEqual(attempt.enemySprites, stagedSprites)
    assert.deepEqual(enemies.sprites, [{
      x, y: 100, flipH: flip,
      firebar: { alternate: flip, pivotOamOffset, segments: [92, 84, 76, 68, 60].map((y, i) => ({ x, y, oamOffset: pivotOamOffset + 4 * (i + 1) })) },
    }])
  }
})

test('a nonfatal victory firebar hit plays its injury cue on the following sound pass', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const game = setupVictoryWalk(50, true, Uint8Array.of(0x46, 0x9b, 0xff))
  const { attempt } = game
  const { player, enemies } = attempt
  Object.assign(attempt, { scrollX: 100, spriteX: 212 })
  Object.assign(player, {
    x: 312, y: 76, big: true, status: 'fire', state: PlayerState.Grounded, movingDirection: Right_Dir,
    xSpeed: 0, xSpeedAbsolute: 0, xMoveForce: 0, xPositionFraction: 0, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0,
  })
  player.uploadPlayerPalette(true)

  assert.equal(game.stepWithAudio(0, audio)?.squareOne, Sfx_PipeDown_Injury)
  assert.deepEqual([player.isInjuryRecovering, player.isFiery, player.usesFieryPalette, sounds.length],
    [true, false, true, 0])
  assert.equal(game.stepWithAudio(0, audio)?.squareOne, undefined)
  assert.deepEqual([attempt.castleEndTask, attempt.scrollX, player.x, player.y, player.usesFieryPalette],
    ['victoryWalk', 103, 312, 76, false])
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [2])

  game.step()
  assert.deepEqual([enemies.sprites[0]?.firebar?.alternate, enemies.sprites[0]?.flipH], [true, false])
  game.step()
  assert.deepEqual([game['frameCounter'], attempt.scrollX, enemies.sprites[0]?.x,
    enemies.sprites[0]?.firebar?.alternate, enemies.sprites[0]?.flipH], [8, 106, 218, false, true])
})

test('a firebar probes the last visible player X when injury blink ends during victory scrolling', () => {
  const game = setupVictoryWalk(50, true, Uint8Array.of(0x46, 0x9b, 0xff))
  const { attempt } = game
  const { player, enemies } = attempt
  Object.assign(attempt, { scrollX: 100, spriteX: 210 })
  Object.assign(player, {
    x: 310, y: 76, xSpeed: 0, xSpeedAbsolute: 0, xPositionFraction: 0, xMoveForce: 0,
    ySpeed: 0, yMoveForce: 0, yPositionFraction: 0, movingDirection: Right_Dir, state: PlayerState.Grounded,
    frame: 4, injuryTimer: 1,
  })
  game['intervalControl'] = 1

  game.step()
  assert.deepEqual([attempt.scrollX, player.x, attempt.spriteX, player.isSpriteVisible, player.isDying],
    [101, 310, 210, false, false])
  game.step()
  assert.deepEqual([attempt.scrollX, enemies.sprites[0]?.x, player.isDying], [103, 221, true])
})

test('victory forces a 1/2-pixel scroll cadence through the lock and streams the destination page', () => {
  const game = setupVictoryWalk(48, true, Uint8Array.of(0x0f, 2, 0x90, 0x35, 0xff))
  const { attempt } = game
  const { player, world } = attempt
  const blocks = attempt['parser'].blockBuffer
  const markerTile = world.getTile(12, 14)
  let waitingForCamera = false
  let rescueAppearedAt: number | undefined
  let ticks = 0
  while (attempt.castleEndTask === 'victoryWalk' && ticks < 400) {
    const before = attempt.scrollX
    const stagedX = attempt.spriteX
    assert.equal(game.step(Left_Dir | A_Button | B_Button, true), undefined)
    ticks++
    assert.deepEqual([attempt.backgroundScrollX, attempt.playerSprite.x], [before, stagedX])
    if (before < 512) assert.equal(attempt.scrollX - before, ticks % 2 ? 1 : 2)
    else assert.equal(attempt.scrollX, before)
    if (player.x >= 0x260 && attempt.scrollX < 512) waitingForCamera = true
    if (attempt.enemies.sprites.length > 0) rescueAppearedAt ??= attempt.scrollX
  }
  assert.equal(waitingForCamera, true)
  assert.equal(attempt.castleEndTask, 'victoryMessages')
  assert.equal(attempt.scrollX, 513)
  assert.equal(player.x >> 8, 2)
  assert.ok(player.x >= 0x260)
  assert.equal(player.facingLeft, false)
  assert.equal(blocks.getMetatile(38, 5), 0xc1)
  assert.notEqual(world.getTile(12, 14), markerTile)
  assert.equal(rescueAppearedAt, 402)
  game.step()
  assert.deepEqual(attempt.enemies.sprites, [{ x: 143, y: 0xb8, flipH: false, castleRescue: 'retainer' }])
  assert.deepEqual([game.score, game.time, game.nextArea], [0, 400, undefined])
})

test('victory waits for Mario when the camera reaches the destination page first', () => {
  const game = setupVictoryWalk(0, false)
  const { attempt } = game
  const { player } = attempt
  player.x = attempt.spriteX = 64
  player.y = 176
  player.state = PlayerState.Grounded
  player.ySpeed = 0
  for (let i = 0; i < 250 && attempt.scrollX < 0x100; i++) game.step()
  assert.equal(attempt.scrollX >> 8, 1)
  assert.ok(player.x < 0x160)
  assert.equal(attempt.castleEndTask, 'victoryWalk')
  for (let i = 0; i < 100 && attempt.castleEndTask === 'victoryWalk'; i++) game.step()
  assert.equal(attempt.castleEndTask, 'victoryMessages')
  assert.equal(player.x >> 8, 1)
  assert.ok(player.x >= 0x160)
  const position = [player.x, player.y, attempt.scrollX, attempt.spriteX]
  assert.equal(game.step(Left_Dir | A_Button), undefined)
  assert.deepEqual([player.x, player.y, attempt.scrollX, attempt.spriteX], position)
})

test('victory messages and the world-end countdown animate retained walk speed without moving Mario', () => {
  const game = setupVictoryWalk(0, true)
  const { attempt } = game
  const { player } = attempt
  attempt.scrollX = 0x100
  attempt.spriteX = 0x60
  Object.assign(player, {
    x: 0x160, y: 176, xSpeed: 0x10, xSpeedAbsolute: 0x10, xPositionFraction: 0, xMoveForce: 0xff,
    movingDirection: Right_Dir, state: PlayerState.Grounded, walkTimer: 2,
  })
  game.step()
  const animation = () => [player.pose, player['walkFrame'], player['walkTimer']]
  assert.equal(attempt.castleEndTask, 'victoryMessages')
  assert.deepEqual(animation(), ['walk1', 0, 1])

  for (let tick = 1; tick <= 258; tick++) {
    const stagedPose = player.pose
    assert.equal(game.step(Left_Dir | A_Button | B_Button), undefined)
    assert.deepEqual([player.x, player.y, player.xSpeed, attempt.scrollX], [0x161, 176, 0x10, 0x100])
    assert.equal(attempt.playerSprite.artwork.pose, stagedPose)
    if (tick === 1) assert.deepEqual(animation(), ['walk1', 1, 4])
    if (tick === 2) assert.deepEqual(animation(), ['walk2', 1, 3])
    if (tick === 257) assert.deepEqual(animation(), ['walk2', 2, 4])
    if (tick === 258) assert.deepEqual(animation(), ['walk3', 2, 3])
  }
  assert.equal(attempt.castleEndTask, 'endWorld')
})

test('castle victory messages upload one tick after each counter beat and seed the end timer at the original boundary', () => {
  for (const world of [0, 7]) {
    const game = setupVictoryWalk(0, true, Uint8Array.of(0x90, 0xb5, 0xff), world)
    const { attempt } = game
    for (let i = 0; i < 250 && attempt.castleEndTask === 'victoryWalk'; i++) game.step()
    assert.equal(attempt.castleEndTask, 'victoryMessages')
    assert.equal(attempt.scrollX >> 8, 1)

    const lines = [
      { x: 8, y: 10, width: 16, edges: [0x1d, 0x2b], queueTick: 1 },
      { x: 5, y: 14, width: 22, edges: [0x0b, 0x17], queueTick: world === 0 ? 129 : Infinity },
      { x: 5, y: 16, width: 15, edges: [0x0a, 0x2b], queueTick: world === 0 ? 129 : Infinity },
      { x: 7, y: 13, width: 19, edges: [0x22, 0xaf], queueTick: world === 7 ? 193 : Infinity },
      { x: 3, y: 15, width: 27, edges: [0x20, 0xaf], queueTick: world === 7 ? 257 : Infinity },
      { x: 10, y: 18, width: 13, edges: [0x19, 0x0b], queueTick: world === 7 ? 321 : Infinity },
      { x: 8, y: 20, width: 17, edges: [0x1d, 0x0d], queueTick: world === 7 ? 385 : Infinity },
    ]
    const edges = ({ x, y, width }: typeof lines[number]) => [
      attempt.world.getTile(32 + x, y), attempt.world.getTile(32 + x + width - 1, y),
    ]
    const before = lines.map(edges)
    const attributes = attempt.world.attribute.slice()
    const lastTick = world === 0 ? 257 : 448
    const position = [attempt.player.x, attempt.player.y, attempt.scrollX]
    for (let tick = 1; tick <= lastTick; tick++) {
      const staged = attempt.enemies.sprites[0]
      const stagedOffset = staged && attempt.enemies.spriteOamOffset(staged)
      assert.equal(game.step(Left_Dir | A_Button | B_Button, true)?.eventMusic,
        world === 7 && tick === 193 ? VictoryMusic : undefined)
      if (tick === 2) {
        assert.ok(staged?.castleRescue && stagedOffset !== undefined)
        assert.equal(attempt.enemySprites[0], staged)
        assert.equal(attempt.enemies.spriteOamOffset(attempt.enemySprites[0]), stagedOffset)
        assert.notEqual(attempt.enemies.spriteOamOffset(attempt.enemies.sprites[0]), stagedOffset)
      }
      assert.deepEqual(lines.map(edges), lines.map((line, i) =>
        tick > line.queueTick ? line.edges.map(tile => 0x100 + tile) : before[i]), `world ${world + 1}, tick ${tick}`)
      assert.equal(attempt.castleEndTask, tick < lastTick ? 'victoryMessages' : 'endWorld')
      assert.equal(attempt.worldEndTimer, tick < lastTick ? 0 : 6)
    }
    assert.deepEqual(attempt.world.attribute, attributes)
    assert.deepEqual([attempt.player.x, attempt.player.y, attempt.scrollX], position)
    assert.equal(attempt.enemies.sprites[0]?.castleRescue, world === 0 ? 'retainer' : 'princess')
    game.step(B_Button)
    assert.equal(game.nextArea, undefined)
  }
})

test('the world-end timer uses the running interval phase and commits the next world only when its streams are ready', () => {
  for (const [world, pointer] of [[0, 0x28], [6, 0x30], [7, undefined]] as const) {
    const sources = { areaData: [], enemyData: [] }
    const game = setupVictoryWalk(0, true, Uint8Array.of(0x90, 0xb5, 0xff), world, sources)
    const { attempt } = game
    game.levelNumber = 3
    game.lives = 2
    Object.assign(attempt.player, { big: true, status: 'big' })
    attempt['parser'].blockBuffer.setMetatile(2, 5, 0xc2)
    assert.equal(attempt.blockObjects.tryCollectCoin(2, 5), true)
    const registerNext = (areaPointer: number) =>
      registerAreaData(sources, areaPointer, Uint8Array.of(0xd0, 1, 0xfd), Uint8Array.of(0xff))
    if (world === 6) registerNext(0x30)

    let runningTicks = 4 // startup, axe, cleanup and victory setup
    for (let i = 0; i < 800 && attempt.castleEndTask !== 'endWorld'; i++) {
      game.step()
      runningTicks++
    }
    assert.deepEqual([attempt.castleEndTask, attempt.worldEndTimer, game.nextArea], ['endWorld', 6, undefined])

    if (world === 0) {
      game.step(Start_Button)
      for (let i = 0; i < 50; i++) game.step()
      assert.equal(game.paused, true)
      assert.equal(attempt.worldEndTimer, 6)
    }
    const firstInterval = 21 - ((runningTicks - 1) % 21)
    const expiredAt = firstInterval + 5 * 21
    const decrements: number[] = []
    let previousTimer = 6
    for (let tick = 1; tick <= expiredAt; tick++) {
      const actorFrame = attempt.enemies['frame']
      const stagedSprites = attempt.enemies.sprites.slice()
      const cue = game.step(world === 0 && tick === 1 ? Start_Button : 0, true)
      assert.equal(cue?.eventMusic, undefined)
      assert.equal(attempt.enemies['frame'], actorFrame + Number(tick !== expiredAt || pointer === undefined))
      assert.deepEqual(attempt.enemySprites, stagedSprites)
      if (previousTimer !== attempt.worldEndTimer) {
        decrements.push(tick)
        previousTimer = attempt.worldEndTimer
      }
      if (tick < expiredAt) assert.equal(game.nextArea, undefined)
    }
    assert.deepEqual(decrements, Array.from({ length: 6 }, (_, i) => firstInterval + i * 21))
    assert.equal(attempt.worldEndTimer, 0)

    if (pointer === undefined) {
      for (let i = 0; i < 21; i++) assert.equal(game.step(), undefined)
      assert.deepEqual([game.attempt, game.worldNumber, game.nextArea], [attempt, 7, undefined])
      continue
    }
    if (world === 0) {
      const request = game.nextArea
      assert.deepEqual(request, { worldNumber: 1, levelNumber: 0, areaNumber: 0, areaPointer: 0x28 })
      assert.equal(attempt.enemySprites[0]?.castleRescue, 'retainer')
      const actorFrame = attempt.enemies['frame']
      const stagedPose = attempt.playerArtwork.bigPose
      for (let i = 0; i < 25; i++) {
        assert.equal(game.step(), undefined)
        assert.deepEqual([attempt.enemySprites, attempt.playerSprite.artwork.bigPose], [[], stagedPose])
      }
      assert.equal(attempt.enemies['frame'], actorFrame)
      assert.equal(game.nextArea, request)
      assert.equal(game.attempt, attempt)
      assert.deepEqual([game.worldNumber, game.levelNumber, game.screen], [0, 3, 'playing'])
      registerNext(pointer)
      game.step()
    }
    const destination = game.attempt
    assert.deepEqual([game.nextArea, game.worldNumber, game.levelNumber, game.screen],
      [undefined, world + 1, 0, 'areaIntro'])
    assert.deepEqual([game.visiblePlayfield, game.playfieldAttempt, game.displayHud.worldNumber, game.displayHud.levelNumber],
      ['full', attempt, world, 3])
    assert.deepEqual([destination.area.areaPointer, destination.scrollX, destination.player.form, destination.hidden1UpAvailable],
      [pointer, 0, 'big', true])
    assert.deepEqual(game.step(), { areaMusic: Silence })
    assert.deepEqual([game.visiblePlayfield, game.playfieldAttempt, attempt.enemySprites], ['full', attempt, []])
    game.step()
    assert.deepEqual([game.visiblePlayfield, game.playfieldAttempt], [undefined, destination])
    finishIntermission(game)
    assert.deepEqual([game.screen, game.time, game.score, game.coins, game.lives], ['playing', undefined, 200, 1, 2])
    game.step()
    assert.deepEqual([game.time, game.hudTime], [200, undefined])
  }
})

test('world advance holds outgoing music through commit and cuts it after initialization', async t => {
  const sounds = recordAudioSources(t)
  const fanfare = {
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(32),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  }
  for (const waitTicks of [0, 6]) {
    const sources = { areaData: [], enemyData: [] }
    const game = setupVictoryWalk(0, true, Uint8Array.of(0xff), 0, sources)
    const outgoing = game.attempt
    outgoing.castleEndTask = 'endWorld'
    const audio = new GameAudio(undefined, { [EndOfCastleMusic]: fanfare })
    await audio.activate()
    const noteIndex = sounds.length
    audio.step({ eventMusic: EndOfCastleMusic }, outgoing)
    const note = sounds[noteIndex]
    const step = () => {
      const cue = game.step(0, audio.eventMusicActive)
      audio.step(cue, game.screen === 'playing' ? game.attempt : undefined, game.paused)
      return cue
    }
    for (let i = 0; i < waitTicks; i++) {
      step()
      assert.deepEqual([game.screen, game.attempt, game.nextArea?.areaPointer], ['playing', outgoing, 0x28])
      assert.equal(note.stoppedAt, undefined)
    }
    registerAreaData(sources, 0x28, Uint8Array.of(0xd0, 1, 0xfd), Uint8Array.of(0xff))
    step()
    assert.deepEqual([game.screen, game.worldNumber, game.nextArea], ['areaIntro', 1, undefined])
    assert.equal(audio.eventMusicActive, true)
    assert.deepEqual(step(), { areaMusic: Silence })
    assert.equal(note.stoppedAt, undefined)
    step()
    assert.equal(audio.eventMusicActive, false)
    assert.equal(Math.round(note.stoppedAt! * NTSC_FRAME_RATE), waitTicks + 4)
  }
})

test('selector starts queue area silence on the first setup tick, not while waiting for streams', () => {
  for (const waitTicks of [0, 5]) {
    const sources = { areaData: [], enemyData: [] }
    const registerDestination = () =>
      registerAreaData(sources, 0x28, Uint8Array.of(0xd0, 1, 0xfd), Uint8Array.of(0xff))
    if (waitTicks === 0) registerDestination()
    const game = new WorldOneGame(resolveAreaData(0, 0), sources)
    game.screen = 'title'
    game['_worldSelectUnlocked'] = true
    assert.equal(game.step(B_Button), undefined)
    assert.equal(game.selectedWorld, 1)
    assert.equal(game.step(Start_Button), undefined)

    if (waitTicks > 0) {
      for (let tick = 1; tick <= waitTicks; tick++) {
        assert.equal(game.step(), undefined)
        assert.equal(game.screen, 'title')
        assert.equal(game.nextArea?.areaPointer, 0x28)
      }
      registerDestination()
      assert.equal(game.step(), undefined)
    }
    assert.equal(game.screen, 'areaIntro')
    assert.equal(game.worldNumber, 1)
    assert.equal(game.attempt.primaryHardMode, true)
    assert.deepEqual(game.step(), { areaMusic: Silence })
    for (let tick = 2; tick <= 7; tick++) {
      assert.equal(game.preparingIntermission, true)
      assert.equal(game.step(), undefined)
    }
    assert.equal(game.preparingIntermission, false)
  }
})

test('World 8 unlocks the selector on held B at expiry and starts a fresh hard-mode run', async t => {
  const notes = recordAudioSources(t)
  const audio = new GameAudio(undefined, {
    [VictoryMusic]: {
      headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
      data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(32),
      frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
    },
  })
  await audio.activate()
  const sources = { areaData: [], enemyData: [] }
  const game = setupVictoryWalk(0, true, Uint8Array.of(0x90, 0xb5, 0xff), 7, sources)
  const { attempt } = game
  game.levelNumber = 3
  Object.assign(attempt.player, { big: true, status: 'big' })
  attempt['parser'].blockBuffer.setMetatile(2, 5, 0xc2)
  assert.equal(attempt.blockObjects.tryCollectCoin(2, 5), true)
  let audioTick = 0
  const stepWithAudio = (buttons = 0) => {
    const cue = game.step(buttons, audio.eventMusicActive)
    audio.step(cue, game.screen === 'playing' ? game.attempt : undefined, game.paused)
    audioTick++
    return cue
  }
  let victoryRequestTick = 0
  let notesBeforeVictory = 0
  for (let i = 0; i < 800 && attempt.castleEndTask !== 'endWorld'; i++) {
    const previousNoteCount = notes.length
    if (stepWithAudio()?.eventMusic === VictoryMusic) {
      victoryRequestTick = audioTick
      notesBeforeVictory = previousNoteCount
    }
  }
  assert.equal(attempt.worldEndTimer, 6)
  assert.ok(victoryRequestTick > 0)
  assert.equal(Math.round(notes[notesBeforeVictory].startedAt! * NTSC_FRAME_RATE), victoryRequestTick + 1)
  assert.equal(audio.eventMusicActive, true)
  let silence = 0
  for (let i = 0; i < 126 && game.screen === 'playing'; i++) {
    const actorFrame = attempt.enemies['frame']
    const cue = stepWithAudio(B_Button | Right_Dir)
    assert.equal(attempt.enemies['frame'], actorFrame + Number(attempt.worldEndTimer !== 0))
    if (cue?.eventMusic === Silence) silence++
    if (attempt.worldEndTimer !== 0) {
      assert.equal(game.screen, 'playing')
      assert.equal(game.worldSelectUnlocked, false)
    }
  }
  assert.deepEqual([attempt.worldEndTimer, silence, game.screen, game.worldSelectUnlocked, game.selectedWorld, game.lives],
    [0, 1, 'title', true, 0, 0])
  assert.deepEqual([game.visiblePlayfield, attempt.enemySprites[0]?.castleRescue, game.displayHud.worldNumber, game.displayHud.levelNumber],
    ['full', 'princess', 7, 3])
  const finalNote = notes.at(-1)!
  assert.equal(audio.eventMusicActive, true)
  assert.equal(finalNote.stoppedAt, undefined)

  const exitTick = audioTick
  const notesAtExit = notes.length
  const lastActorFrame = attempt.enemies['frame']
  for (let i = 0; i < 15; i++) {
    assert.equal(stepWithAudio(B_Button), undefined)
    assert.equal(game.visiblePlayfield, i === 0 ? 'full' : undefined)
    assert.deepEqual(attempt.enemySprites, [])
    assert.equal(attempt.enemies['frame'], lastActorFrame)
  }
  assert.equal(audio.eventMusicActive, false)
  assert.equal(Math.round(finalNote.stoppedAt! * NTSC_FRAME_RATE), exitTick + 1)
  assert.equal(notes.length, notesAtExit)
  assert.equal(game.selectedWorld, 0)
  game.step(B_Button)
  assert.equal(game.selectedWorld, 1)
  for (let i = 0; i < 16 * 7; i++) game.step(B_Button)
  assert.equal(game.selectedWorld, 0)
  for (let i = 0; i < 16; i++) game.step(B_Button | Right_Dir)
  assert.equal(game.selectedWorld, 0)
  game.step(B_Button)
  assert.equal(game.selectedWorld, 1)
  game.step(Start_Button)
  const request = game.nextArea
  assert.deepEqual(request, { worldNumber: 1, levelNumber: 0, areaNumber: 0, areaPointer: 0x28 })
  for (let i = 0; i < 32; i++) game.step(B_Button)
  assert.equal(game.nextArea, request)
  assert.deepEqual([game.screen, game.selectedWorld, game.worldNumber], ['title', 1, 7])
  assert.equal(attempt.primaryHardMode, false)
  registerAreaData(sources, 0x28, Uint8Array.of(0xd0, 1, 0xfd), Uint8Array.of(0x46, 0xdb, 0xff))
  game.step()
  assert.deepEqual([game.screen, game.worldNumber, game.levelNumber, game.score, game.coins, game.lives, game.attempt.player.form],
    ['areaIntro', 1, 0, 0, 0, 3, 'small'])
  assert.equal(game.nextArea, undefined)
  assert.equal(game.worldSelectUnlocked, true)
  assert.deepEqual([game.attempt.primaryHardMode, game.attempt.secondaryHardMode], [true, true])
  finishIntermission(game)
  game.attempt.scrollX = 50
  game.attempt.player.x = 90
  game.step()
  assert.equal(game.attempt.enemies.shortFirebars.length, 1)

  registerAreaData(sources, 0x29, Uint8Array.of(0xd0, 1, 0xfd), Uint8Array.of(0xff))
  game.attempt.castleFlagTask = 'areaReady'
  game.step()
  assert.deepEqual([game.levelNumber, game.attempt.primaryHardMode, game.attempt.secondaryHardMode], [1, true, true])
  finishIntermission(game)
  game.attempt.player.y = 0x500
  game.step()
  game.step()
  assert.equal(game.screen, 'retry')
  finishIntermission(game)
  assert.deepEqual([game.screen, game.attempt.primaryHardMode, game.attempt.secondaryHardMode], ['playing', true, true])

  game.lives = 1
  game.screen = 'playing'
  game.attempt.player.y = 0x500
  game.step()
  game.step()
  assert.equal(game.screen, 'gameOver')
  assert.equal(game.step()?.eventMusic, GameOverMusic)
  for (let tick = 2; tick <= 7; tick++) game.step()
  assert.equal(game.step(Start_Button)?.eventMusic, Silence)
  assert.deepEqual([game.screen, game.worldSelectUnlocked, game.selectedWorld], ['title', true, 0])
})

test('area initialization switches the secondary enemy gates at World 5-3 without enabling primary mode', () => {
  const sources = { areaData: [], enemyData: [] }
  registerAreaData(sources, 0x60, Uint8Array.of(0xd0, 1, 0xfd), Uint8Array.of(0x46, 0xdb, 0x58, 0x15, 0xff))
  const area = getAreaDataAddrs(0x60, sources)
  for (const [world, level, hard] of [[3, 3, false], [4, 1, false], [4, 2, true], [5, 0, true]] as const) {
    const game = new WorldOneGame(area, sources)
    game['currentWorld'] = world
    game.levelNumber = level
    game['startAttempt'](area, 0, true)
    const { enemies } = game.attempt
    enemies.step(50, 0)
    enemies.step(100, 0)
    assert.equal(game.attempt.primaryHardMode, false)
    assert.equal(enemies.shortFirebars.length, Number(hard))
    assert.equal(enemies.bowserFlames[0]?.xPositionFraction, hard ? 0xa0 : 0xc0)
  }
})

test('renderBowserDisguise renders all seven world disguises with their bank offsets, palettes, and vertical clipping', () => {
  const palettes = resolvePalettes(CastlePaletteData, 0x0f)
  const disguises = [Goomba, GreenKoopa, BuzzyBeetle, Spiny, Lakitu, Bloober, HammerBro] as const
  for (const identity of disguises) {
    const pixels: Array<{ x: number; y: number }> = []
    const canvas = {
      fillStyle: '',
      fillRect(x: number, y: number) { pixels.push({ x, y }) },
    }
    renderBowserDisguise(canvas, 80, 120, palettes, identity, false)
    assert.ok(pixels.length > 0, `disguise $${identity.toString(16)} should draw visible pixels`)
    const minY = Math.min(...pixels.map(p => p.y))
    assert.ok(minY >= bowserDisguiseBankY(120, identity))

    // Clipping when y < -7 draws nothing.
    pixels.length = 0
    renderBowserDisguise(canvas, 80, -8, palettes, identity, false)
    assert.equal(pixels.length, 0)
  }
})

test('World 1-4 loads BowserPaletteData into sprite palette 1 once the Axe column is scrolled into view', () => {
  const castle = resolveAreaData(0, 4)
  const game = new WorldOneGame(castle)
  assert.equal(game.attempt.bowserPaletteLoaded, false)
  assert.deepEqual(
    resolveAreaPalettes(castle.areaType, game.attempt.backgroundColorCtrl, castle.header.areaStyle, game.attempt.bowserPaletteLoaded).palettes.sprite[1],
    [0x0f, 0x1c, 0x36, 0x17],
  )
  // Advance the column stream across the castle until AxeObj is parsed.
  while (!game.attempt.bowserPaletteLoaded && game.attempt.scrollX < 2560) {
    game.attempt['columnStream'].step(32, true)
    game.attempt['columnStream'].upload()
  }
  assert.equal(game.attempt.bowserPaletteLoaded, true)
  assert.deepEqual(
    resolveAreaPalettes(castle.areaType, game.attempt.backgroundColorCtrl, castle.header.areaStyle, game.attempt.bowserPaletteLoaded).palettes.sprite[1],
    [0x0f, 0x1a, 0x30, 0x27],
  )
})
