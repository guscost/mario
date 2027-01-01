import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AreaType, createAreaColumnParser, parseArea } from '../../src/areaParser'
import { getAreaDataAddrs, hasAreaData, registerAreaData, resolveAreaData } from '../../src/areaPointer'
import { BlockBuffer, VINE_METATILE } from '../../src/blockBuffer'
import { Sfx_Fireball, Sfx_PipeDown_Injury, Sfx_PowerUpGrab, Sfx_SmallJump } from '../../src/constants/bitmasks'
import { CastleMusic, CloudMusic, DeathMusic, EndOfCastleMusic, GroundMusic, PipeIntroMusic, Silence, UndergroundMusic } from '../../src/constants/bitmasks'
import { Sfx_GrowVine } from '../../src/constants/bitmasks'
import { A_Button, B_Button, Down_Dir, HalfwayPageNybbles, Left_Dir, Right_Dir, Start_Button, Up_Dir } from '../../src/constants/gameConstants'
import { Bowser } from '../../src/constants/enemyIds'
import { NTSC_FRAME_RATE } from '../../src/constants/gameTimers'
import { EnemySystem } from '../../src/enemies'
import { resolveMetatileByte } from '../../src/metatileResolver'
import { MarioPlayer, PlayerState } from '../../src/player'
import { GameAudio } from '../../src/gameAudio'
import { WorldOneGame } from '../../src/worldOneGame'
import { finishIntermission, recordAudioSources, setupWorldOneFlagpole } from './helpers'

function positionAtWorldOneBonusPipe(game: WorldOneGame): void {
  const { attempt } = game
  const { player } = attempt
  for (let tick = 0; tick < 800 && attempt.scrollX < 800; tick++) {
    player.y = -64
    player.ySpeed = player.yMoveForce = 0
    game.step(Right_Dir | B_Button)
  }
  player.x = 920
  player.y = 112
  player.xSpeed = player.xPositionFraction = player.ySpeed = player.yPositionFraction = player.yMoveForce = 0
  game.step()
}

function worldEightPipeFixture(entrancePage?: number): WorldOneGame {
  const sources = { areaData: new Array<Uint8Array>(), enemyData: new Array<Uint8Array>() }
  registerAreaData(sources, 0x65, Uint8Array.of(
    0x50, 1, 0x0e, 1, 0x1e, 1, 0x2e, 1, 0x3e, 1, 0x4e, 1,
    0x0d, 1, 0x39, 0x73,
    0x0d, 3, 0x39, 0x7b, 0x4d, 0x4b,
    0x0d, 5, 0x16, 0x7e, 0x0d, 6,
    0x0e, 1, 0x1e, 1, 0x2e, 1, 0x3e, 1, 0x4e, 1, 0x5e, 1,
    // The second rewind offset $26 starts here.
    0x0d, 7, 0x39, 0x73, 0xed, 0x4b,
    0x0d, 8, 0x49, 0x7b,
    0x0d, 9, 0x84, 0x7a,
    0x0d, 11, 0x0e, 1, 0x1e, 1, 0x2e, 1, 0x3e, 1, 0x0d, 12,
    // The final rewind offset $40 starts here.
    0x39, 0x73, 0x0d, 13, 0x45, 0x7f, 0x0d, 14, 0x3d, 0x4b, 0x46, 0x7e,
    0x0d, 16, 0x39, 0x73, 0xfd,
  ), Uint8Array.of(
    0x0f, 3, 0x8e, 0x65, 0xe1, 0x0f, 5, 0x3e, 0xe5, 0xe7,
    0x0f, 8, 0x5e, 0x65, 0xe1, 0x0f, 9, 0xfe, 0x65, 0xec,
    0x0f, 13, 0x4e, 0x65, 0xe1, 0x0f, 14, 0x4e, 2, 0xe0, 0x0f, 17, 0x78, 0x2d, 0xff,
  ))
  registerAreaData(sources, 2, Uint8Array.of(0x58, 0x0b, 0x39, 0x73, 0x0d, 4, 0x45, 9, 0xed, 0x47, 0xfd),
    Uint8Array.of(0x0f, 4, 0x2e, 0x65, 0xf0, 0xff))
  const game = new WorldOneGame(resolveAreaData(0, 0), sources)
  game['loadRequestedArea']({ worldNumber: 7, levelNumber: 3, areaNumber: 3, areaPointer: 0x65, entrancePage }, false)
  finishIntermission(game)
  if (entrancePage === undefined) {
    game.step()
  } else {
    for (let tick = 0; tick < 96; tick++) game.step()
  }
  return game
}

function advanceCastleRoute(game: WorldOneGame, ready: () => boolean): void {
  const { player } = game.attempt
  for (let tick = 0; tick < 900 && !ready(); tick++) {
    player.y = -64
    player.state = PlayerState.Grounded
    player.ySpeed = player.yMoveForce = 0
    game.step(Right_Dir | B_Button)
  }
  assert.equal(ready(), true)
}

function highVineFixture(enemyData: Uint8Array) {
  const base = resolveAreaData(0, 0)
  const sources = { areaData: new Array<Uint8Array>(), enemyData: new Array<Uint8Array>() }
  const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0x62, 5, 0xfd), enemyData }, sources)
  const { player } = game.attempt
  player.x = 98
  player.y = 59
  player.state = PlayerState.Jumping
  player.ySpeed = -2
  for (let frame = 0; frame < 95; frame++) game.step()
  player.x = 88
  player.y = 32
  player.state = PlayerState.Falling
  player.xSpeed = player.xPositionFraction = player.ySpeed = player.yMoveForce = player.yPositionFraction = 0
  game.step()
  return { game, sources }
}

test('vertical pipes publish one centered plant position on their first column outside World 1-1', () => {
  const { header, areaType } = resolveAreaData(0, 0)
  const objects = Uint8Array.of(0xf8, 0x71, 0x18, 0xf9, 0xfd)
  for (const [worldNumber, areaNumber, startPage, expected] of [
    [0, 0, 0, []],
    [0, 2, 0, [{ x: 248, y: 160 }, { x: 280, y: 160 }]],
    [1, 0, 0, [{ x: 248, y: 160 }, { x: 280, y: 160 }]],
    [0, 2, 1, [{ x: 280, y: 160 }]],
  ] as const) {
    const spawns: { x: number; y: number }[] = []
    const parser = createAreaColumnParser(objects, header, areaType, worldNumber, startPage, {
      areaNumber, onPiranhaPlantParsed: spawn => spawns.push(spawn),
    })
    for (let column = startPage * 16; column <= 18; column++) {
      parser.parseColumn()
      if (column >= 15) {
        assert.equal(parser.metatileBuffer[8], [0x12, 0x13, 0x10, 0x11][column - 15])
        assert.equal(spawns.length, expected.filter(spawn => spawn.x < (column + 1) * 16).length)
      }
      parser.incrementColumn()
    }
    assert.deepEqual(spawns, expected)
  }
})

test('Down only starts vertical entry with one foot on each half of a leads-somewhere pipe', () => {
  const area = resolveAreaData(0, 0)
  const parser = createAreaColumnParser(area.objectData, area.header, area.areaType, 0)
  for (let column = 0; column <= 58; column++) {
    parser.parseColumn()
    parser.incrementColumn()
  }
  for (const [x, y, buttons, expected] of [
    [456, 144, Down_Dir, false],
    [915, 112, Down_Dir, false],
    [916, 112, Down_Dir, true],
    [924, 112, Down_Dir, true],
    [925, 112, Down_Dir, false],
    [920, 112, 0, false],
    [920, 112, Down_Dir | Right_Dir, false],
  ] as const) {
    const player = new MarioPlayer(x, y)
    player.step(parser.blockBuffer, buttons)
    assert.equal(player.verticalPipeContact, expected)
    assert.equal(player.y, y)
  }
  const big = new MarioPlayer(920, 112, 'big')
  big.step(parser.blockBuffer, Down_Dir)
  assert.equal(big.isCrouching, true)
  assert.equal(big.verticalPipeContact, true)
})

test('the real World 1-1 pipe sinks Mario for 48 ticks and hands off to the enemy-stream destination', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0), { areaData: [], enemyData: [] })
  positionAtWorldOneBonusPipe(game)
  const { attempt } = game
  const { player } = attempt
  const time = game.time
  const camera = attempt.scrollX
  assert.equal(game.step(Down_Dir)?.squareOne, Sfx_PipeDown_Injury)
  assert.deepEqual([player.y, attempt.playerBehindBackground, game.time], [112, true, time])

  for (let tick = 1; tick <= 47; tick++) {
    assert.equal(game.step(Down_Dir | Right_Dir | A_Button | B_Button)?.squareOne, undefined)
    assert.equal(attempt.playerSprite.y, 111 + tick)
  }
  assert.deepEqual([player.x, player.y, attempt.scrollX, game.time, game.nextArea], [920, 159, camera, time, undefined])
  game.step()
  assert.deepEqual([player.y, attempt.verticalPipeComplete, game.nextArea], [160, true, undefined])
  assert.equal(attempt.playerSprite.y, 159)
  game.step()
  const request = game.nextArea
  assert.deepEqual(request, { worldNumber: 0, levelNumber: 0, areaNumber: 0, areaPointer: 0xc2, entrancePage: 0 })
  for (let tick = 0; tick < 30; tick++) assert.equal(game.step()?.squareOne, undefined)
  assert.equal(game.nextArea, request)
  assert.deepEqual([game.attempt.player.y, game.lives, game.time], [160, 3, time])
  assert.equal(attempt.playerSprite.y, 159)
})

test('vertical pipe contact clears the Star palette for one draw without ending invincibility', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0x49, 0x79, 0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  const { player } = attempt
  Object.assign(player, { x: 72, y: 144 })
  player.startStarInvincibility()
  for (let tick = 0; tick < 4; tick++) game.step()
  assert.equal(attempt.playerPalette, 1)

  assert.equal(game.step(Down_Dir)?.squareOne, Sfx_PipeDown_Injury)
  assert.deepEqual([player.y, attempt.playerBehindBackground, attempt.playerPalette, player.isStarInvincible],
    [144, true, 0, true])
  assert.equal(game.step()?.squareOne, undefined)
  assert.deepEqual([player.y, attempt.playerBehindBackground, attempt.playerPalette, player.isStarInvincible],
    [145, true, 2, true])
})

test('a side mouth can reload the vertical pipe timer without switching to a side exit', () => {
  for (const [camera, countdown] of [[0, 0xa0], [0x100, 0x34]]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0),
      objectData: Uint8Array.of(0x47, camera === 0 ? 0x09 : 0x89, 0x49, 0x79, 0xfd),
      enemyData: Uint8Array.of(0xff),
    })
    const { attempt } = game
    const { player } = attempt
    const x = camera + 72
    attempt.scrollX = camera
    attempt.spriteX = 72
    Object.assign(player, { x, y: 144 })

    assert.equal(game.step(Down_Dir)?.squareOne, Sfx_PipeDown_Injury)
    assert.deepEqual([player.verticalPipeContact, player.sidePipeContact], [true, true])
    assert.equal(attempt.sideExitPhase, undefined)

    for (let tick = 1; tick <= countdown; tick++) {
      assert.equal(game.step(Right_Dir)?.eventMusic, undefined)
      assert.deepEqual([player.x, player.y, attempt.verticalPipeComplete, attempt.sideExitPhase],
        [x, (144 + tick) & 0xff, tick === countdown, undefined])
    }
  }
})

test('vertical pipe descent resumes saved camera movement as the side collision timer expires', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0x69, 0xf9, 0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  const { player } = attempt
  attempt.scrollX = 165
  attempt.spriteX = 197
  Object.assign(player, {
    x: 362, y: 144, xSpeed: 0x20, xSpeedAbsolute: 0x20, xPositionFraction: 0x10,
    movingDirection: Right_Dir, sideCollisionTimer: 3,
  })
  assert.equal(game.step(Down_Dir)?.squareOne, Sfx_PipeDown_Injury)
  assert.deepEqual([player.x, attempt.scrollX, player.sideCollisionTimer], [364, 165, 2])

  for (let tick = 1; tick <= 48; tick++) {
    const previousCamera = attempt.scrollX
    game.step(Left_Dir)
    const camera = tick <= 45 ? 165 + (tick - 1) * 2 : 253 + tick - 45
    assert.deepEqual([player.x, player.y, attempt.scrollX, attempt.spriteX, player.sideCollisionTimer, attempt.verticalPipeComplete],
      [364, 144 + tick, camera, 364 - camera, tick === 1 ? 1 : 0, tick === 48], `descent tick ${tick}`)
    assert.deepEqual([attempt.playerSprite.x, attempt.fireballDraw.scrollX], [364 - previousCamera, previousCamera])
  }
})

test('vertical pipe descent animates retained walking speed until the terminal draw is skipped', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0x49, 0x79, 0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  const { player } = attempt
  Object.assign(player, { x: 72, y: 144, xSpeed: 0x10, xSpeedAbsolute: 0x10, movingDirection: Right_Dir, walkTimer: 1 })
  const animation = () => [player.pose, player['walkFrame'], player['walkTimer']]
  assert.equal(game.step(Down_Dir)?.squareOne, Sfx_PipeDown_Injury)
  assert.deepEqual(animation(), ['walk1', 1, 4])

  const poses = ['walk1', 'walk2', 'walk3']
  for (let tick = 1; tick < 48; tick++) {
    game.step(Left_Dir)
    assert.deepEqual([player.x, player.y, player.xSpeed], [72, 144 + tick, 0x0f])
    assert.deepEqual(animation(), [poses[Math.ceil(tick / 4) % 3], (1 + (tick >> 2)) % 3, 4 - (tick % 4)],
      `descent tick ${tick}`)
  }
  game.step()
  assert.equal(attempt.verticalPipeComplete, true)
  assert.deepEqual(animation(), ['walk1', 0, 0])
})

test('a landing throw keeps its directional feet on vertical pipe contact, then draws all four rows', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0x49, 0x79, 0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  const { player } = attempt
  Object.assign(player, {
    x: 72, y: 143, ySpeed: 1, state: PlayerState.Falling, big: true, status: 'fire', movingDirection: Right_Dir,
  })
  assert.equal(game.step(Down_Dir | Right_Dir | B_Button)?.squareOne, Sfx_Fireball)
  assert.equal(player.verticalPipeContact, true)
  assert.deepEqual([player.x, player.y, player.xSpeed, player.bigPose, player.throwingRows],
    [72, 144, 0, 'walk1', 3])
  assert.deepEqual([attempt.playerSprite.y, attempt.playerSprite.behindBackground, attempt.playerSprite.artwork.throwingRows],
    [143, false, 0])
  assert.deepEqual(attempt.fireballDraw.sprites, [])
  const contactShot = attempt.fireballs.sprites.slice()

  assert.equal(game.step(Left_Dir | B_Button)?.squareOne, undefined)
  assert.deepEqual([player.x, player.y, player.xSpeed, player.bigPose, player.throwingRows],
    [72, 145, 0, 'standing', 4])
  assert.deepEqual([attempt.playerSprite.y, attempt.playerSprite.behindBackground, attempt.playerSprite.artwork.throwingRows],
    [144, true, 3])
  assert.deepEqual(attempt.fireballDraw.sprites, contactShot)
  game.step()
  assert.deepEqual([attempt.playerSprite.y, attempt.playerSprite.artwork.throwingRows], [145, 4])
})

test('vertical pipe descent preserves the entry B latch and updates fireballs until the transition tick', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0x49, 0x79, 0xfd), enemyData: Uint8Array.of(0x0e, 0xc2, 0, 0xff),
  })
  const { player, fireballs } = game.attempt
  Object.assign(player, { x: 72, y: 144, big: true, status: 'fire' })
  game.step()
  const [live, blast] = fireballs['slots']
  const seedShots = () => {
    Object.assign(live, { state: 1, x: 120, y: 96, xSpeed: 0x40, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0 })
    Object.assign(blast, { state: 0x80, x: 160, y: 96 })
  }
  seedShots()
  assert.equal(game.step(Down_Dir | B_Button)?.squareOne, Sfx_PipeDown_Injury)
  assert.equal(fireballs['previousBHeld'], true)
  assert.deepEqual([live.x, live.yMoveForce, blast.state], [124, 0x50, 0x81])
  assert.equal(game.step()?.squareOne, undefined)
  assert.equal(fireballs['previousBHeld'], true)
  assert.deepEqual([player.y, live.x, live.yMoveForce, blast.state], [145, 128, 0xa0, 0x82])
  assert.deepEqual(fireballs.sprites.map(({ kind, x }) => [kind, x]), [['fireball', 128], ['explosion', 160]])

  for (let tick = 2; tick <= 46; tick++) assert.equal(game.step(tick % 2 ? 0 : B_Button)?.squareOne, undefined)
  seedShots()
  game.step()
  assert.deepEqual([player.y, live.x, live.yMoveForce, blast.state], [191, 124, 0x50, 0x81])
  assert.equal(game.step(B_Button)?.squareOne, undefined)
  assert.equal(game.attempt.verticalPipeComplete, true)
  assert.equal(fireballs['previousBHeld'], true)
  assert.deepEqual([player.y, live.x, live.yMoveForce, blast.state], [192, 124, 0x50, 0x81])
  assert.deepEqual(fireballs.sprites, [])
})

test('loading a bonus room uses the recorded page, carries the running timer, and keeps the main retry area', () => {
  const main = resolveAreaData(0, 0)
  const mainEnemyData = main.enemyData.slice()
  mainEnemyData[2] = 1
  const areaData: Uint8Array[] = []
  const enemyData: Uint8Array[] = []
  const game = new WorldOneGame({ ...main, enemyData: mainEnemyData }, { areaData, enemyData })
  const aboveGround = game.attempt
  aboveGround.blockObjects.tryHit(16, 7, 0xc0)
  aboveGround.player.growFromMushroom()
  for (let tick = 0; tick < 59; tick++) game.step()
  aboveGround.player.applyGrowthPowerUp()
  for (let tick = 0; tick < 63; tick++) game.step()
  game.lives = 2
  positionAtWorldOneBonusPipe(game)
  const timeAtPipe = game.time
  assert.ok(timeAtPipe !== undefined)
  game.step(Down_Dir)
  for (let tick = 0; tick < 49; tick++) game.step()
  assert.deepEqual([game.nextArea?.areaPointer, game.nextArea?.entrancePage], [0xc2, 1])

  areaData[27] = Uint8Array.of(0x48, 0x01, 0x47, 0xa0, 0xfd)
  game.step()
  assert.equal(game.attempt, aboveGround)
  enemyData[30] = Uint8Array.of(0xff)
  game.step()
  const room = game.attempt
  assert.equal(room.musicTrack, UndergroundMusic)
  assert.deepEqual([room.area.areaPointer, room.scrollX, room.player.x, room.player.y, room.player.form],
    [0xc2, 256, 280, 0x20, 'fire'])
  finishIntermission(game)
  assert.equal(room.world.getTile(40, 18), resolveMetatileByte(0x52).tiles[0])
  assert.deepEqual([game.screen, game.levelNumber, game.score, game.coins, game.lives, game.time, game.nextArea],
    ['playing', 0, 200, 1, 2, undefined, undefined])

  for (let tick = 0; tick < 16; tick++) game.step(Left_Dir | A_Button | B_Button)
  assert.deepEqual([room.player.x, room.player.y, game.time], [280, 0x30, undefined])
  game.step()
  assert.equal(game.time, timeAtPipe - 1)
  for (let tick = 0; tick < 24; tick++) game.step()
  assert.equal(game.time, timeAtPipe - 2)

  room.player.dieFromEnemy()
  for (let tick = 0; tick < 400 && game.screen === 'playing'; tick++) game.step()
  assert.deepEqual([game.screen, game.lives], ['retry', 1])
  finishIntermission(game)
  assert.equal(game.attempt.entranceActive, true)
  game.step()
  assert.deepEqual([game.attempt.area.areaPointer, game.attempt.player.form, game.time, game.score, game.coins],
    [0x25, 'small', 400, 200, 1])
})

test('a pending timer reload survives a zero-setting area and is consumed by the first timed pipe arrival', () => {
  for (const [header, firstTime] of [[0x10, 300], [0x50, 399]]) {
    const sources = { areaData: [], enemyData: [] }
    registerAreaData(sources, 0x28, Uint8Array.of(header, 1, 0xfd), Uint8Array.of(0x0e, 0xc2, 0x20, 0xff))
    registerAreaData(sources, 0xc2, Uint8Array.of(0x88, 1, 0xfd), Uint8Array.of(0x0e, 0xc0, 0x20, 0xff))
    registerAreaData(sources, 0xc0, Uint8Array.of(0xc8, 1, 0xfd), Uint8Array.of(0xff))

    const game = new WorldOneGame(resolveAreaData(0, 0), sources)
    game.attempt['timeRemaining'] = 137
    game.attempt.warpDestinationWorld = 1
    game.attempt['verticalPipeTicks'] = 0
    game.step()
    finishIntermission(game)
    game.step()
    assert.equal(game.time, header === 0x10 ? 136 : 400)

    const arrive = (pointer: number, expectedTime: number) => {
      assert.equal(game.attempt.enemies.entrance?.areaPointer, pointer)
      game.attempt['verticalPipeTicks'] = 0
      game.step()
      finishIntermission(game)
      for (let tick = 0; tick < 16; tick++) game.step()
      assert.deepEqual([game.attempt.area.areaPointer, game.attempt.entranceActive, game.time, game.hudTime],
        [pointer, true, undefined, undefined])
      game.step()
      assert.deepEqual([game.attempt.entranceActive, game.time], [false, expectedTime])
    }
    arrive(0xc2, firstTime)
    if (header === 0x10) assert.equal(game.hudTime, undefined)
    game.step()
    assert.equal(game.hudTime, firstTime)
    arrive(0xc0, firstTime - 1)
  }
})

test('a pipe handoff clears both fireball slots and samples held B only after control returns', () => {
  const base = resolveAreaData(0, 0)
  for (const [areaType, destination, header, entryTicks, readyY, waitTicks] of [
    [AreaType.Ground, 0xc2, 0x48, 17, 0x30, 0],
    [AreaType.Castle, 0x01, 0x48, 96, 0x90, 0],
    [AreaType.Ground, 0xc2, 0x50, 1, 0xb0, 0],
    [AreaType.Ground, 0xc2, 0x48, 17, 0x30, 8],
  ] as const) {
    const sources = { areaData: [], enemyData: [] }
    const registerDestination = () => registerAreaData(sources, destination, Uint8Array.of(header, 0x01, 0xfd), Uint8Array.of(0xff))
    if (!waitTicks) registerDestination()
    const game = new WorldOneGame({
      ...base, areaType, objectData: Uint8Array.of(0x49, 0x79, 0xfd),
      enemyData: Uint8Array.of(0x0e, destination, 0, 0xff),
    }, sources)
    const outside = game.attempt
    Object.assign(outside.player, { x: 72, y: 144, big: true, status: 'fire' })
    game.step()
    assert.equal(game.step(Down_Dir | B_Button)?.squareOne, Sfx_PipeDown_Injury)
    for (let tick = 0; tick < 48; tick++) assert.equal(game.step(B_Button)?.squareOne, undefined)
    assert.equal(outside.verticalPipeComplete, true)
    assert.equal(game.nextArea, undefined)
    const carriedTime = outside.time
    assert.ok(carriedTime !== undefined)

    outside.fireballs['counter'] = 1
    for (const [index, shot] of outside.fireballs['slots'].entries()) {
      Object.assign(shot, { state: index === 0 ? 1 : 0x80, xPositionFraction: 0xc0,
        yPositionFraction: 0xa0, yMoveForce: 0xa0, bouncing: true })
    }
    for (let tick = 0; tick < waitTicks; tick++) {
      const buttons = B_Button | (tick % 2 === 0 ? Start_Button : 0)
      assert.equal(game.step(buttons), undefined)
      assert.deepEqual([game.attempt, game.screen, game.nextArea?.areaPointer, game.paused],
        [outside, 'playing', destination, false])
    }
    if (waitTicks) registerDestination()
    const held = B_Button | Start_Button
    assert.equal(game.step(held)?.squareOne, undefined)
    assert.equal(game.paused, false)

    const room = game.attempt
    assert.notEqual(room, outside)
    assert.deepEqual([room.area.areaPointer, room.player.form, room.fireballs.sprites], [destination, 'fire', []])
    const tileCount = () => room.world.tiles.reduce((count, tile) => count + Number(tile !== 0), 0)
    const spawnY = room.player.y
    assert.deepEqual([game.screen, tileCount()], ['areaTransition', 0])
    for (const shot of room.fireballs['slots']) {
      assert.deepEqual([shot.state, shot.xPositionFraction, shot.yPositionFraction, shot.yMoveForce, shot['bouncing']],
        [0, 0, 0, 0, false])
    }
    const reveal = waitTicks ? 24 : 23
    for (let tick = 1; tick <= reveal; tick++) {
      assert.equal(game.step(held), undefined)
      assert.deepEqual([game.screen, tileCount(), room.enemies['frame'], room.player.y, game.hudTime],
        [tick === reveal ? 'playing' : 'areaTransition',
          Math.max(0, Math.min(12, tick - (reveal - 16))) * 104, 0, spawnY, undefined])
      assert.equal(game.visiblePlayfield, undefined)
    }
    assert.equal(game.step(held)?.squareOne, undefined)
    assert.equal(game.paused, false)
    assert.deepEqual([room.enemies['frame'], room.player.y, room.entranceActive], [1, spawnY, true])
    assert.equal(game.visiblePlayfield, 'background')
    const spawnX = room.spriteX
    const behindBackground = room.playerBehindBackground

    if (entryTicks === 1) {
      const { powerUp } = room.blockObjects
      powerUp.spawn(room.player.x, spawnY + 16, 'flower')
      powerUp['item']!.state = 0x80
    }
    for (let tick = 1; tick <= entryTicks; tick++) {
      assert.equal(room.entranceActive, true, `destination=${destination}, entrance tick=${tick}`)
      const previousY = room.playerDrawY
      const previousPose = room.playerArtwork.bigPose
      const cues = game.step(B_Button)
      assert.deepEqual([cues?.squareOne, cues?.squareTwo], [undefined, undefined])
      assert.deepEqual(room.fireballs.sprites, [])
      assert.equal(game.visiblePlayfield, 'full')
      assert.deepEqual([room.playerSprite.y, room.playerSprite.artwork.bigPose], [previousY, previousPose])
      if (tick === 1) {
        assert.deepEqual([room.playerSprite.x, room.playerSprite.y, room.playerSprite.artwork.bigPose,
          room.playerSprite.behindBackground, room.playerSprite.artwork.usesFieryPalette],
          [spawnX, spawnY, 'standing', behindBackground, true])
        if (areaType === AreaType.Castle) assert.equal(room.player.y, spawnY - 1)
        else if (entryTicks > 1) assert.equal(room.playerArtwork.bigPose, 'walk1')
      }
    }
    assert.deepEqual([room.entranceActive, room.player.y, game.time, game.hudTime],
      [false, readyY, carriedTime - 1, undefined])
    const readyPose = room.playerArtwork.bigPose
    assert.equal(game.step(B_Button)?.squareOne, Sfx_Fireball)
    assert.equal(game.hudTime, carriedTime - 1)
    assert.deepEqual([room.playerSprite.y, room.playerSprite.artwork.bigPose, room.playerSprite.artwork.throwingRows],
      [readyY, readyPose, 0])
    assert.deepEqual(room.fireballDraw.sprites, [])
    assert.deepEqual(room.fireballs['slots'].map(shot => shot.state), [1, 0])
    assert.deepEqual(room.fireballs.sprites.map(({ x, y }) => [x, y]), [[room.player.x + 8, room.player.y + 4]])
    const launchSprites = room.fireballs.sprites.slice()
    const throwY = room.playerDrawY
    const throwingRows = room.playerArtwork.throwingRows
    assert.equal(game.step(B_Button)?.squareOne, undefined)
    assert.deepEqual(room.fireballs['slots'].map(shot => shot.state), [1, 0])
    assert.notDeepEqual(room.fireballs.sprites, launchSprites)
    assert.deepEqual(room.fireballDraw.sprites, launchSprites)
    assert.deepEqual([room.playerSprite.y, room.playerSprite.artwork.throwingRows], [throwY, throwingRows])
    game.step(Start_Button)
    assert.equal(game.paused, true)
    assert.deepEqual(room.fireballDraw.sprites, room.fireballs.sprites)
  }
})

test('a neutral pipe drop samples power-ups on the initialization clock with ready or delayed streams', () => {
  for (const delayed of [false, true]) {
    const sources = { areaData: [], enemyData: [] }
    const registerDestination = () =>
      registerAreaData(sources, 0xc2, Uint8Array.of(0x48, 1, 0xfd), Uint8Array.of(0xff))
    if (!delayed) registerDestination()
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0x49, 0x79, 0xfd),
      enemyData: Uint8Array.of(0x0e, 0xc2, 0, 0xff),
    }, sources)
    Object.assign(game.attempt.player, { x: 72, y: 144 })
    assert.equal(game.step(Down_Dir)?.squareOne, Sfx_PipeDown_Injury)
    for (let tick = 0; tick < 48; tick++) game.step()
    if (delayed) {
      for (let tick = 0; tick < 5; tick++) assert.equal(game.step(), undefined)
      assert.equal(game.nextArea?.areaPointer, 0xc2)
      registerDestination()
    }
    assert.deepEqual(game.step(), { areaMusic: Silence })
    const { attempt } = game
    const { player, blockObjects: { powerUp } } = attempt
    for (let tick = 0; tick < (delayed ? 24 : 23); tick++) game.step()
    assert.equal(game.screen, 'playing')
    assert.equal(attempt.awaitingEntranceSetup, true)
    powerUp.spawn(96, 144, 'flower')
    powerUp['item']!.state = 5
    game.step()
    assert.equal(powerUp.sprite?.y, delayed ? undefined : 143)
    assert.deepEqual([attempt.entranceActive, player.x, player.y], [true, 24, 32])

    for (let tick = 0; tick < 14; tick++) game.step()
    powerUp.spawn(24, 64, 'flower')
    powerUp['item']!.state = 0x80
    const held = Right_Dir | A_Button | B_Button
    for (let tick = 0; tick < 2; tick++) {
      assert.equal(game.step(held)?.squareTwo, undefined)
      assert.equal(attempt.entranceActive, true)
      assert.ok(powerUp['item'])
    }
    assert.equal(game.step(held)?.squareTwo, delayed ? Sfx_PowerUpGrab : undefined)
    assert.deepEqual([attempt.entranceActive, player.x, player.y, player.isFrozen], [false, 24, 48, delayed])
    if (!delayed) assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
    assert.equal(powerUp['item'], undefined)
  }
})

test('a side exit samples B on contact, clears it on the forced walk, and skips the terminal actor pass', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), areaType: AreaType.Underground,
    objectData: Uint8Array.of(0x6f, 0x4a, 0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  const { player, fireballs } = attempt
  Object.assign(player, { x: 83, y: 176, big: true, status: 'fire' })
  const [live, blast] = fireballs['slots']
  Object.assign(blast, { state: 0x80, x: 160, y: 96 })

  const cue = game.step(Right_Dir | B_Button)
  assert.equal(cue?.squareOne, Sfx_Fireball)
  audio.step(cue)
  assert.equal(sounds.length, 0)
  assert.equal(game.attempt.sideExitPhase, 'entering')
  assert.equal(fireballs['previousBHeld'], true)
  assert.deepEqual([live.x, live.y, blast.state], [91, 180, 0x81])
  assert.equal(attempt.playerSprite.behindBackground, false)
  assert.deepEqual(attempt.fireballDraw.sprites, [])
  const contactDraw = fireballs.sprites.slice()

  const walkCue = game.step(Left_Dir | A_Button | B_Button)
  assert.equal(walkCue?.squareOne, undefined)
  audio.step(walkCue)
  assert.deepEqual(sounds.map(sound => Math.round(sound.startedAt! * NTSC_FRAME_RATE)), [2])
  assert.equal(Math.round(sounds[0].buffer!.duration * NTSC_FRAME_RATE), 4)
  assert.equal(fireballs['previousBHeld'], false)
  assert.deepEqual(fireballs.sprites.map(({ kind, x }) => [kind, x]), [['fireball', 95], ['explosion', 160]])
  assert.equal(attempt.playerSprite.behindBackground, true)
  assert.deepEqual(attempt.fireballDraw.sprites, contactDraw)
  assert.equal(blast.state, 0x82)

  for (let tick = 2; tick <= 158; tick++) game.step()
  Object.assign(live, { state: 1, x: 120, y: 96, xSpeed: 0x40, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0 })
  Object.assign(blast, { state: 0x80, x: 160, y: 96 })
  game.step()
  assert.equal(game.attempt.sideExitPhase, 'entering')
  assert.deepEqual([live.x, live.yMoveForce, blast.state], [124, 0x50, 0x81])
  const lastDraw = fireballs.sprites.slice()

  assert.equal(game.step(B_Button)?.squareOne, undefined)
  assert.equal(game.attempt.sideExitPhase, 'complete')
  assert.deepEqual([live.x, live.yMoveForce, blast.state], [124, 0x50, 0x81])
  assert.deepEqual(fireballs.sprites, [])
  assert.deepEqual(attempt.fireballDraw.sprites, lastDraw)
})

test('side-pipe contact selects its countdown from the camera page after scrolling', () => {
  for (const [cameraX, sideCollisionTimer, contactCameraX, countdown] of [
    [254, 0, 255, 0xa0], [255, 0, 256, 0x34], [255, 2, 255, 0xa0],
  ] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), areaType: AreaType.Underground,
      objectData: Uint8Array.of(0x6f, 0xca, 0xfd), enemyData: Uint8Array.of(0xff),
    })
    const attempt = game.attempt
    const { player } = attempt
    attempt.scrollX = cameraX
    Object.assign(player, { x: 338, xSpeed: 0x10, xSpeedAbsolute: 0x10, movingDirection: Right_Dir, sideCollisionTimer })
    attempt.spriteX = player.x - cameraX

    assert.equal(game.step(Right_Dir)?.squareOne, Sfx_PipeDown_Injury)
    assert.deepEqual([player.x, attempt.scrollX, attempt.sideExitPhase, attempt['pipeChangeTicks']],
      [339, contactCameraX, 'entering', countdown])

    for (let tick = 1; tick < countdown; tick++) game.step()
    assert.deepEqual([attempt.sideExitPhase, attempt['pipeChangeTicks']], ['entering', 1])
    game.step()
    assert.equal(attempt.sideExitPhase, 'complete')
  }
})

test('side pipes require the exact right-facing byte, not both horizontal buttons', () => {
  for (const [areaType, objects] of [
    [AreaType.Underground, Uint8Array.of(0x6f, 0x4a, 0xfd)],
    [AreaType.Water, Uint8Array.of(0x69, 0x09, 0xfd)],
  ] as const) {
    for (const directions of [Right_Dir, Right_Dir | Left_Dir]) {
      const game = new WorldOneGame({
        ...resolveAreaData(0, 0), areaType, objectData: objects, enemyData: Uint8Array.of(0xff),
      })
      const { attempt } = game
      const { player } = attempt
      Object.assign(player, { x: 82, xSpeed: 0x10, xSpeedAbsolute: 0x10, movingDirection: Right_Dir })
      const enters = directions === Right_Dir

      assert.equal(game.step(directions)?.squareOne, enters ? Sfx_PipeDown_Injury : undefined)
      assert.deepEqual([player.facingBits, player.movingRight, player.state], [directions, true, PlayerState.Grounded])
      assert.deepEqual([player.x, player.xSpeed, player.rightBlocked, player.sideCollisionTimer],
        enters ? [83, 0x10, false, 0] : [82, 0, true, 0x10])
      assert.deepEqual([attempt.sideExitPhase, attempt.playerBehindBackground, attempt['pipeChangeTicks']],
        enters ? ['entering', true, 0xa0] : [undefined, false, 0])
    }
  }
})

test('side-pipe entry sound uses the current Star palette bits, not the previous draw or Star status', async t => {
  const sounds = recordAudioSources(t)
  for (const [elapsed, previousDrawPalette, contactPalette, sound] of [
    [2, 0, 1, undefined], [8, 3, 0, Sfx_PipeDown_Injury],
  ] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), areaType: AreaType.Underground,
      objectData: Uint8Array.of(0x6f, 0x4a, 0xfd), enemyData: Uint8Array.of(0xff),
    })
    const { attempt } = game
    const { player } = attempt
    player.startStarInvincibility()
    for (let tick = 0; tick < elapsed; tick++) game.step()
    assert.equal(attempt.playerPalette, previousDrawPalette)
    Object.assign(player, { x: 82, xSpeed: 0x10, xSpeedAbsolute: 0x10, movingDirection: Right_Dir })

    const audio = new GameAudio()
    await audio.activate()
    const noteIndex = sounds.length
    const cue = game.step(Right_Dir)
    assert.equal(cue?.squareOne, sound)
    audio.step(cue)
    assert.equal(sounds.length, noteIndex)
    assert.deepEqual([player.x, player.isStarInvincible, attempt.playerPalette], [83, true, contactPalette])
    assert.deepEqual([attempt.sideExitPhase, attempt.playerBehindBackground, attempt['pipeChangeTicks']], ['entering', true, 0xa0])
    audio.step(game.step())
    assert.deepEqual(sounds.slice(noteIndex).map(source => Math.round(source.startedAt! * NTSC_FRAME_RATE)),
      sound === undefined ? [] : [2])
  }
})

test('the bonus-room side pipe returns Mario to the recorded page and raises him through the main level pipe', () => {
  const main = resolveAreaData(0, 0)
  const areaData: Uint8Array[] = []
  const enemyData: Uint8Array[] = []
  areaData[27] = Uint8Array.of(0x48, 0x01, 0x6f, 0x4a, 0xfd)
  enemyData[30] = Uint8Array.of(0x1e, 0xa5, 0x0a, 0xff)
  const game = new WorldOneGame(main, { areaData, enemyData })
  game.attempt.blockObjects.tryHit(16, 7, 0xc0)
  positionAtWorldOneBonusPipe(game)
  game.step(Down_Dir)
  for (let tick = 0; tick < 49; tick++) game.step()
  const room = game.attempt
  assert.equal(room.area.areaPointer, 0xc2)
  finishIntermission(game)
  const entryCues = []
  for (let tick = 0; tick < 120 && !room.sideExitPhase; tick++) {
    const cue = game.step(Right_Dir)?.squareOne
    if (cue !== undefined) entryCues.push(cue)
  }
  assert.deepEqual(entryCues, [Sfx_PipeDown_Injury])
  assert.deepEqual([room.sideExitPhase, room.player.x, room.playerBehindBackground], ['entering', 83, true])
  const timeAtExit = game.time
  assert.ok(timeAtExit !== undefined)
  for (let tick = 0; tick < 159; tick++) {
    assert.equal(game.step(Left_Dir | A_Button | B_Button)?.squareOne, undefined)
  }
  assert.equal(room.sideExitPhase, 'entering')
  game.step()
  assert.equal(room.sideExitPhase, 'complete')
  assert.equal(game.nextArea, undefined)
  const terminalSprite = room.playerSprite
  game.step()
  assert.deepEqual(game.nextArea, {
    worldNumber: 0, levelNumber: 0, areaNumber: 0, areaPointer: 0xa5, entrancePage: 10, pipeExit: true,
  })
  assert.deepEqual([room.player.x, room.player.y, game.time], [96, 176, timeAtExit])
  assert.deepEqual(room.playerSprite, terminalSprite)

  areaData[8] = main.areaData
  enemyData[11] = main.enemyData
  game.step()
  const surface = game.attempt
  finishIntermission(game)
  assert.equal(surface.musicTrack, GroundMusic)
  assert.deepEqual([surface.area.areaPointer, surface.scrollX, surface.player.x, surface.player.y], [0xa5, 2560, 2616, 0xf0])
  assert.deepEqual([game.nextArea, game.screen, game.levelNumber, game.score, game.coins, game.lives],
    [undefined, 'playing', 0, 200, 1, 3])
  for (let tick = 1; tick <= 95; tick++) {
    assert.equal(game.step(Left_Dir | A_Button)?.squareOne, undefined)
    assert.deepEqual([surface.player.y, surface.playerSprite.y, surface.playerSprite.behindBackground],
      [0xf0 - tick, 0xf1 - tick, true])
  }
  assert.deepEqual([surface.player.x, surface.player.y, surface.playerBehindBackground, game.time], [2616, 0x91, true, undefined])
  game.step(Left_Dir | A_Button)
  assert.deepEqual([surface.player.y, surface.entranceActive, game.time], [0x90, false, timeAtExit - 1])
  assert.deepEqual([surface.playerSprite.y, surface.playerSprite.behindBackground], [0x91, true])
  game.step()
  assert.deepEqual([surface.player.x, surface.player.y, surface.playerBehindBackground, game.hudTime], [2616, 0x90, false, timeAtExit - 1])
  assert.deepEqual([surface.playerSprite.y, surface.playerSprite.behindBackground], [0x90, true])
  game.step()
  assert.equal(surface.playerSprite.behindBackground, false)
})

test('the warp-zone marker releases the first camera lock once, and the final lock clears the plants', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, areaType: 2, header: { ...base.header, terrainControl: 1 },
    objectData: Uint8Array.of(0x0d, 0x02, 0x29, 0x7a, 0x6d, 0x47, 0xad, 0x45, 0xfd),
    enemyData: Uint8Array.of(0x0f, 1, 0xa2, 0x34, 0xff),
  })
  const a = game.attempt
  const advance = (y = 161) => {
    a.player.y = y
    a.player.state = PlayerState.Grounded
    a.player.ySpeed = a.player.yMoveForce = 0
    game.step(Right_Dir)
  }
  for (let frame = 0; frame < 300 && a.scrollX < 256; frame++) advance()
  const firstLock = a.scrollX
  assert.ok(firstLock >= 256 && firstLock <= 259)
  assert.notEqual(a.world.getTile(36, 12), 0x120)
  for (let i = 0; i < 4; i++) assert.equal(a.enemies.spawnPiranhaPlant({ x: 576 + i * 16, y: 160 }), true)
  assert.equal(a.enemies.spawnPiranhaPlant({ x: 640, y: 160 }), false)
  for (let frame = 0; frame < 12; frame++) advance()
  assert.equal(a.scrollX, firstLock)

  advance(160)
  assert.equal(a.scrollX, firstLock)
  assert.equal(a.enemies.spawnPiranhaPlant({ x: 640, y: 160 }), true)
  advance()
  assert.ok(a.scrollX > firstLock)
  for (let frame = 0; frame < 100 && a.scrollX < 320; frame++) advance()
  const lastLock = a.scrollX
  assert.ok(lastLock >= 320 && lastLock <= 323)
  assert.equal(a.enemies.pipePlants.length, 0)
  for (let frame = 0; frame < 12; frame++) advance(160)
  assert.equal(a.scrollX, lastLock)
})

test('the terminal warp lock uploads the sign, pipe labels, and palette spans once to nametable B', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, areaType: 2, header: { ...base.header, terrainControl: 1 },
    objectData: Uint8Array.of(0x0d, 0x02, 0x6d, 0x45, 0xfd),
    enemyData: Uint8Array.of(0xff),
  })
  const a = game.attempt
  for (let frame = 0; frame < 300 && a.scrollX < 256; frame++) game.step(Right_Dir)
  assert.ok(a.scrollX >= 256)
  assert.equal(a.world.getTile(36, 12), 0x124)

  a.world.attribute.fill(0x55)
  const expectedAttributes = a.world.attribute.slice()
  expectedAttributes.fill(0xaa, 57, 63)
  expectedAttributes.fill(0xaa, 73, 78)
  a.world.setTile(4, 12, 0x101)
  a.world.setTile(35, 12, 0x102)
  a.world.setTile(57, 12, 0x103)
  const pipeLabels = () => [37, 45, 53].map(x => a.world.getTile(x, 17))
  assert.deepEqual(pipeLabels(), [0x124, 0x124, 0x124])

  game.step()
  const banner = Array.from({ length: 21 }, (_, i) => {
    const tile = a.world.getTile(36 + i, 12) - 0x100
    return tile === 0x24 ? ' ' : tile === 0x2b ? '!' : String.fromCharCode(tile + 55)
  }).join('')
  assert.equal(banner, 'WELCOME TO WARP ZONE!')
  assert.deepEqual(pipeLabels(), [0x104, 0x103, 0x102])
  assert.deepEqual(a.world.attribute, expectedAttributes)
  assert.deepEqual([4, 35, 57].map(x => a.world.getTile(x, 12)), [0x101, 0x102, 0x103])

  a.world.setTile(36, 12, 0x124)
  for (let frame = 0; frame < 8; frame++) game.step()
  assert.equal(a.world.getTile(36, 12), 0x124)
  assert.deepEqual(pipeLabels(), [0x104, 0x103, 0x102])
})

test('World 1 warp pipes latch a fresh world and preserve progress until its streams are available', async t => {
  const sounds = recordAudioSources(t)
  const music = {
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(32),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  }
  for (const [x, world, pointer, registered] of [
    [328, 3, 0x22, false], [360, 2, 0x24, false], [424, 1, 0x28, false], [424, 1, 0x28, true],
  ] as const) {
    const sources = { areaData: [], enemyData: [] }
    registerAreaData(sources, 0xc0,
      Uint8Array.of(0x50, 1, 0x37, 0x03, 0x0d, 1, 0x48, 0x7a, 0x68, 0x7a, 0xa8, 0x7a, 0x8d, 0xc5, 0xfd),
      Uint8Array.of(0xff))
    const registerDestination = () =>
      registerAreaData(sources, pointer, Uint8Array.of(0xd0, 1, 0xfd), Uint8Array.of(0x1e, 0xc2, world << 5, 0xff))
    if (registered) registerDestination()
    const game = new WorldOneGame(getAreaDataAddrs(0xc0, sources), sources)
    game.levelNumber = 1
    game.lives = 2
    const a = game.attempt
    const { player } = a
    assert.equal(a.hidden1UpAvailable, false)
    a.blockObjects.tryHit(6, 7, 0xc0)
    player.growFromMushroom()
    for (let tick = 0; tick < 59; tick++) game.step()
    for (let tick = 0; tick < 300 && a.scrollX < 288; tick++) {
      player.y = 64
      player.state = PlayerState.Grounded
      game.step(Right_Dir)
    }
    assert.ok(a.scrollX >= 288 && a.scrollX <= 291)
    player.x = x
    player.y = 128
    player.xSpeed = player.xPositionFraction = player.ySpeed = player.yMoveForce = 0
    const time = game.time
    const audio = new GameAudio(undefined, { [EndOfCastleMusic]: music })
    await audio.activate()
    const firstNote = sounds.length
    audio.step({ eventMusic: EndOfCastleMusic }, a)
    const stepWithAudio = (buttons = 0) => {
      const cue = game.step(buttons, audio.eventMusicActive)
      audio.step(cue, game.screen === 'playing' ? game.attempt : undefined, game.paused)
      return cue
    }
    const cue = stepWithAudio(Down_Dir)
    assert.deepEqual([cue?.squareOne, cue?.eventMusic], [Sfx_PipeDown_Injury, Silence])
    assert.equal(sounds.length, firstNote + 1)
    assert.equal(sounds[firstNote].stoppedAt, undefined)
    assert.equal(stepWithAudio(Down_Dir | Right_Dir), undefined)
    assert.deepEqual(sounds.slice(firstNote).map(sound => Math.round(sound.startedAt! * NTSC_FRAME_RATE)), [1, 3])
    assert.equal(sounds[firstNote].stoppedAt, sounds[firstNote + 1].startedAt)
    for (let tick = 1; tick < 48; tick++) assert.equal(stepWithAudio(Down_Dir | Right_Dir), undefined)
    assert.equal(game.nextArea, undefined)
    assert.deepEqual([player.x, player.y, a.verticalPipeComplete, game.time], [x, 176, true, time])

    if (!registered) {
      assert.equal(stepWithAudio(), undefined)
      const request = game.nextArea
      assert.deepEqual(request, { worldNumber: world, levelNumber: 0, areaNumber: 0, areaPointer: pointer })
      for (let tick = 0; tick < 5; tick++) assert.equal(stepWithAudio(Down_Dir), undefined)
      assert.equal(game.nextArea, request)
      assert.equal(game.attempt, a)
      assert.deepEqual([game.worldNumber, game.levelNumber, game.score, game.coins, game.lives], [0, 1, 200, 1, 2])
      registerDestination()
    }
    assert.deepEqual(stepWithAudio(), { areaMusic: Silence })
    const arrival = game.attempt
    assert.deepEqual([game.worldNumber, game.levelNumber, game.screen, game.nextArea], [world, 0, 'areaIntro', undefined])
    assert.deepEqual([arrival.scrollX, arrival.player.x, arrival.player.y, arrival.player.form, arrival.hidden1UpAvailable],
      [0, 40, 176, 'big', true])
    const ticksToCard = registered ? 6 : 7
    for (let tick = 1; tick < ticksToCard; tick++) {
      assert.equal(game.preparingIntermission, true)
      game.step(Right_Dir)
    }
    assert.equal(game.preparingIntermission, true)
    game.step(Right_Dir)
    assert.deepEqual([game.screen, game.preparingIntermission, game['intermissionIntervals'], arrival.timerDigits],
      ['areaIntro', false, 7, 201])
    finishIntermission(game, Right_Dir)
    assert.deepEqual([game.screen, arrival.entranceActive, game.time, game.hudTime, game.score, game.coins, game.lives],
      ['playing', true, undefined, undefined, 200, 1, 2])
    game.step(Right_Dir)
    assert.deepEqual([arrival.player.x, arrival.player.y, arrival.player.xSpeed, arrival.entranceActive, game.time, game.hudTime],
      [40, 176, 0, false, 200, undefined])
    assert.equal(arrival.enemies.entrance?.world, world)
    game.step(Right_Dir)
    assert.ok(arrival.player.xSpeed > 0)
    assert.equal(game.hudTime, 200)

    arrival.scrollX = 6 * 256 - Number(world === 3)
    arrival.player.dieFromEnemy()
    for (let tick = 0; tick < 400 && game.screen === 'playing'; tick++) game.step()
    assert.deepEqual([game.screen, game.worldNumber, game.lives], ['retry', world, 1])
    finishIntermission(game)
    assert.deepEqual([game.attempt.area.areaPointer, game.attempt.player.form, game.attempt.scrollX, game.time],
      [pointer, 'small', world === 3 ? 0 : 6 * 256, undefined])
    game.step()
    assert.equal(game.time, 200)
  }
})

test('the ground warp room reached by a World 4 vine labels and routes the 8, 7, and 6 pipes', () => {
  for (const [x, world, pointer] of [[808, 7, 0x30], [872, 6, 0x33], [936, 5, 0x2e]]) {
    const sources = { areaData: new Array<Uint8Array>(), enemyData: new Array<Uint8Array>() }
    registerAreaData(sources, 0x22, Uint8Array.of(0x50, 1, 0x62, 5, 0xfd), Uint8Array.of(0x3e, 0x2f, 0x60, 0xff))
    registerAreaData(sources, 0x2f,
      Uint8Array.of(0x10, 1, 0x4c, 0, 0x0d, 3, 0x28, 0x7a, 0x68, 0x7a, 0xa8, 0x7a, 0x6d, 0xc5, 0xfd),
      Uint8Array.of(0xff))
    const game = new WorldOneGame(resolveAreaData(0, 0), sources)
    game.screen = 'title'
    game['_worldSelectUnlocked'] = true
    for (let selection = 0; selection < 3; selection++) {
      game.step(B_Button)
      for (let tick = 0; tick < 16; tick++) game.step()
    }
    game.step(Start_Button)
    finishIntermission(game)
    const source = game.attempt.player
    source.x = 98
    source.y = 59
    source.state = PlayerState.Jumping
    source.ySpeed = -2
    for (let tick = 0; tick < 95; tick++) game.step()
    source.x = 88
    source.y = 32
    source.state = PlayerState.Falling
    source.xSpeed = source.xPositionFraction = source.ySpeed = source.yMoveForce = source.yPositionFraction = 0
    game.step()
    game.step(Up_Dir)
    for (let tick = 0; tick < 69; tick++) game.step()
    const room = game.attempt
    assert.deepEqual([game.worldNumber, room.area.areaPointer], [3, 0x2f])
    finishIntermission(game)
    for (let tick = 1; tick <= 316; tick++) game.step()
    assert.equal(room.entranceActive, false)

    const { player, world: nametable } = room
    const advance = () => {
      player.y = -64
      player.state = PlayerState.Grounded
      player.ySpeed = player.yMoveForce = 0
      game.step(Right_Dir | B_Button)
    }
    for (let tick = 0; tick < 800 && !room['scrollLocked']; tick++) advance()
    assert.ok(room.scrollX >= 768 && room.scrollX <= 771)
    assert.equal(room.enemies.pipePlants.length, 0)
    const labels = () => [37, 45, 53].map(col => nametable.getTile(col, 17))
    assert.deepEqual(labels(), [0x124, 0x124, 0x124])
    const camera = room.scrollX
    advance()
    assert.deepEqual(labels(), [0x108, 0x107, 0x106])
    assert.equal(nametable.getTile(36, 12), 0x120)
    assert.equal(room.scrollX, camera)

    player.x = x
    player.y = 128
    player.xSpeed = player.xPositionFraction = player.ySpeed = player.yMoveForce = 0
    const cue = game.step(Down_Dir)
    assert.deepEqual([cue?.squareOne, cue?.eventMusic, room.warpDestinationWorld], [Sfx_PipeDown_Injury, Silence, world])
    for (let tick = 0; tick < 48; tick++) game.step()
    assert.equal(game.nextArea, undefined)
    assert.equal(room.verticalPipeComplete, true)
    game.step()
    assert.deepEqual(game.nextArea, { worldNumber: world, levelNumber: 0, areaNumber: 0, areaPointer: pointer })
    assert.equal(game.attempt, room)
    registerAreaData(sources, pointer, Uint8Array.of(0x90, 1, 0xfd), Uint8Array.of(0xff))
    game.step()
    assert.deepEqual([game.worldNumber, game.screen, game.nextArea, game.attempt.scrollX], [world, 'areaIntro', undefined, 0])
    finishIntermission(game)
    game.step()
    assert.deepEqual([game.time, game.attempt.hidden1UpAvailable], [300, true])
  }
})

test('World 4-2 underground blanks the outer labels and only the middle pipe warps to World 5', () => {
  const sources = { areaData: new Array<Uint8Array>(), enemyData: new Array<Uint8Array>() }
  registerAreaData(sources, 0x41,
    Uint8Array.of(0x50, 1, 0x0d, 1, 0x68, 0x7a, 0xad, 0x47, 0x6d, 0xc5, 0xfd),
    Uint8Array.of(0x0f, 1, 0x0e, 0x2f, 0x60, 0x72, 0x34, 0xff))
  const game = new WorldOneGame(resolveAreaData(0, 0), sources)
  game['loadRequestedArea']({ worldNumber: 3, levelNumber: 1, areaNumber: 2, areaPointer: 0x41 }, false)
  finishIntermission(game)
  game.step()
  const room = game.attempt
  const { player, world } = room
  const blocks = room['parser'].blockBuffer
  const advance = () => {
    player.y = -64
    player.state = PlayerState.Grounded
    player.ySpeed = player.yMoveForce = 0
    game.step(Right_Dir | B_Button)
  }
  for (let tick = 0; tick < 300 && room['warpZoneControl'] !== 5; tick++) advance()
  assert.ok(room.scrollX >= 256 && room.scrollX <= 259)
  assert.equal(room.enemies.entrance?.areaPointer, 0x2f)
  assert.equal(room.enemies.pipePlants.length, 0)

  const labelColumns = [37, 45, 53]
  assert.deepEqual(labelColumns.map(col => world.getTile(col, 17)), [0x124, 0x124, 0x124])
  for (const col of labelColumns) world.setTile(col, 17, 0x109)
  const camera = room.scrollX
  advance()
  assert.deepEqual(labelColumns.map(col => world.getTile(col, 17)), [0x124, 0x105, 0x124])
  assert.equal(world.getTile(36, 12), 0x120)
  assert.equal(room.scrollX, camera)

  const standOnPipe = (x: number) => {
    player.x = x
    player.y = 128
    player.state = PlayerState.Grounded
    player.xSpeed = player.xPositionFraction = player.ySpeed = player.yMoveForce = 0
  }
  for (const x of [296, 424]) {
    blocks.setMetatile(x >> 4, 8, 0x10)
    blocks.setMetatile((x >> 4) + 1, 8, 0x11)
    standOnPipe(x)
    assert.equal(game.step(Down_Dir), undefined)
    assert.equal(player.verticalPipeContact, true)
    assert.equal(room.playerBehindBackground, false)
  }
  standOnPipe(360)
  const cue = game.step(Down_Dir)
  assert.deepEqual([cue?.squareOne, cue?.eventMusic, room.warpDestinationWorld], [Sfx_PipeDown_Injury, Silence, 4])
  for (let tick = 0; tick < 48; tick++) game.step()
  assert.deepEqual([room.verticalPipeComplete, game.nextArea], [true, undefined])
  game.step()
  assert.deepEqual(game.nextArea, { worldNumber: 4, levelNumber: 0, areaNumber: 0, areaPointer: 0x2a })
  assert.deepEqual([game.attempt, game.worldNumber, game.levelNumber], [room, 3, 1])
  registerAreaData(sources, 0x2a, Uint8Array.of(0x90, 1, 0xfd), Uint8Array.of(0xff))
  game.step()
  assert.deepEqual([game.worldNumber, game.levelNumber, game.screen, game.attempt.scrollX], [4, 0, 'areaIntro', 0])
})

test('World 4-4 checks both parser-page routes and retries the same room after a four-page rewind', () => {
  const terrain = (count: number) => Array.from({ length: count }, (_, col) => [(col << 4) | 0x0e, 1]).flat()
  const sources = { areaData: new Array<Uint8Array>(), enemyData: new Array<Uint8Array>() }
  registerAreaData(sources, 0x61, Uint8Array.of(
    0x50, 1, ...terrain(9), // First rewind offset follows at $12.
    0x0d, 1, ...terrain(12), 0x0d, 3, 0x04, 0x3f, 0x0d, 4, 0x04, 0x37, 0xcd, 0x4b,
    0x0d, 5, 0x0e, 1, 0x0d, 8, 0x04, 0x37, 0xcd, 0x4b, 0x0d, 9, 0xfd,
  ), Uint8Array.of(0x0f, 4, 0x49, 0x1b, 0x0f, 8, 0x49, 0x1b, 0xff))
  const game = new WorldOneGame(resolveAreaData(0, 0), sources)
  game['loadRequestedArea']({ worldNumber: 3, levelNumber: 3, areaNumber: 4, areaPointer: 0x61 }, false)
  finishIntermission(game)
  game.step()
  const room = game.attempt
  const { player, world, enemies } = room
  const parser = room['parser']
  const approaching = (page: number) => {
    const ready = () => parser.loopCommand && parser.currentPageLoc === page && parser.currentColumnPos === 0
    for (let tick = 0; tick < 900 && !ready(); tick++) {
      player.y = -64
      player.state = PlayerState.Grounded
      player.ySpeed = player.yMoveForce = 0
      game.step(Right_Dir | B_Button)
    }
    assert.equal(ready(), true, `pending check at page ${page}`)
  }
  const check = (y: number, airborne = false) => {
    player.y = airborne ? y + 1 : y
    player.state = airborne ? PlayerState.Falling : PlayerState.Grounded
    player.xSpeed = player.xPositionFraction = player.yMoveForce = player.yPositionFraction = 0
    player.ySpeed = airborne ? -1 : 0
    game.step()
  }

  approaching(5)
  room.upload()
  const before = [room.scrollX, player.x]
  const tiles = world.tiles.slice()
  const attributes = world.attribute.slice()
  const time = game.time
  assert.equal(enemies.shortFirebars.length, 1)
  check(176)
  assert.deepEqual([room.scrollX, player.x, player.y, parser.currentPageLoc, parser.loopCommand],
    [before[0] - 0x400, before[1] - 0x400, 176, 1, false])
  assert.deepEqual(world.tiles, tiles)
  assert.deepEqual(world.attribute, attributes)
  assert.equal(enemies.shortFirebars.length, 0)
  assert.equal(game.lives, 3)
  assert.ok(game.time !== undefined && time !== undefined && game.time <= time)

  approaching(5)
  assert.equal(enemies.shortFirebars.length, 1, 'rewound enemy stream respawns the firebar')
  check(64, true)
  assert.deepEqual([player.y, player.state, parser.currentPageLoc], [64, PlayerState.Falling, 1])

  approaching(5)
  check(64)
  assert.deepEqual([player.state, parser.currentPageLoc, parser.loopCommand], [PlayerState.Grounded, 5, false])
  approaching(9)
  const second = [room.scrollX, player.x]
  check(64)
  assert.deepEqual([room.scrollX, player.x, parser.currentPageLoc], [second[0] - 0x400, second[1] - 0x400, 5])
  approaching(9)
  check(176)
  assert.deepEqual([player.state, parser.currentPageLoc, parser.loopCommand], [PlayerState.Grounded, 9, false])
})

test('World 7-4 resolves only after three checks and resets each group for a retry', () => {
  const terrain = (count: number) => Array.from({ length: count }, (_, col) => [(col << 4) | 0x0e, 1]).flat()
  const marker = (page: number) => [0x0d, page, 0x4e, 1, 0xcd, 0x4b]
  const sources = { areaData: new Array<Uint8Array>(), enemyData: new Array<Uint8Array>() }
  registerAreaData(sources, 0x64, Uint8Array.of(
    0x50, 1, ...terrain(7),
    0x0d, 2, ...terrain(8), ...[3, 4, 5].flatMap(marker),
    0x0d, 6, 0x4e, 1, ...[7, 8, 9].flatMap(marker), 0xfd,
  ), Uint8Array.of(0x0f, 3, 0x49, 0x1b, 0x0f, 7, 0x49, 0x1b, 0xff))
  const game = new WorldOneGame(resolveAreaData(0, 0), sources)
  game['loadRequestedArea']({ worldNumber: 6, levelNumber: 3, areaNumber: 4, areaPointer: 0x64 }, false)
  finishIntermission(game)
  game.step()
  const room = game.attempt
  const { player, enemies } = room
  const parser = room['parser']

  for (const [page, y, rewind, airborne] of [
    [4, 64, false, false], [5, 128, false, false], [6, 64, true, false],
    [4, 176, false, false], [5, 128, false, false], [6, 64, false, false],
    [8, 64, false, false], [9, 128, false, true], [10, 64, true, false],
    [8, 64, false, false], [9, 128, false, false], [10, 64, false, false],
  ] as const) {
    const ready = () => parser.loopCommand && parser.currentPageLoc === page && parser.currentColumnPos === 0
    for (let tick = 0; tick < 900 && !ready(); tick++) {
      player.y = -64
      player.state = PlayerState.Grounded
      player.ySpeed = player.yMoveForce = 0
      game.step(Right_Dir | B_Button)
    }
    assert.equal(ready(), true, `pending check at page ${page}`)
    const x = player.x
    const camera = room.scrollX
    const firebars = enemies.shortFirebars.length
    for (const foot of [x + 3, x + 12]) parser.blockBuffer.setMetatile(foot >> 4, y >> 4, 0x62)
    player.y = airborne ? y + 1 : y
    player.state = airborne ? PlayerState.Falling : PlayerState.Grounded
    player.xSpeed = player.xPositionFraction = player.yMoveForce = player.yPositionFraction = 0
    player.ySpeed = airborne ? -1 : 0
    game.step()
    const back = rewind ? 0x400 : 0
    assert.deepEqual([player.x, room.scrollX, parser.currentPageLoc, parser.loopCommand],
      [x - back, camera - back, page - (rewind ? 4 : 0), false], `check at page ${page}`)
    assert.deepEqual([player.y, player.state], [y, airborne ? PlayerState.Falling : PlayerState.Grounded])
    assert.equal(enemies.shortFirebars.length, rewind ? 0 : firebars)
  }
  assert.equal(game.attempt, room)
  assert.equal(game.lives, 3)
})

test('World 8-4 pipes return to page one or advance to page seven or twelve with a castle rise', () => {
  for (const [entrance, camera, x, y, pointer, page] of [
    [undefined, 712, 0x338, 144, 0x65, 1], [undefined, 1120, 0x518, 96, 0xe5, 7],
    [7, 2010, 0x848, 144, 0x65, 1], [7, 2320, 0x988, 64, 0x65, 12],
  ] as const) {
    const game = worldEightPipeFixture(entrance)
    const source = game.attempt
    const { player } = source
    advanceCastleRoute(game, () => source.scrollX >= camera)
    const time = game.time
    assert.ok(time !== undefined)
    player.x = x
    player.y = y
    player.state = PlayerState.Grounded
    player.xSpeed = player.xPositionFraction = player.ySpeed = player.yMoveForce = player.yPositionFraction = 0
    const cue = game.step(Down_Dir)
    assert.equal(cue?.squareOne, Sfx_PipeDown_Injury)
    assert.equal(cue?.eventMusic, undefined)
    assert.equal(source.playerBehindBackground, true)
    for (let tick = 0; tick < 48; tick++) game.step(Right_Dir | A_Button)
    assert.deepEqual([source.verticalPipeComplete, player.y, game.time], [true, y + 48, time])
    game.step()
    const room = game.attempt
    finishIntermission(game)
    assert.deepEqual([room.area.areaPointer, room.scrollX, room.player.x, room.player.y, room.playerBehindBackground,
      room.musicTrack, game.worldNumber, game.levelNumber, game.screen, game.lives],
    [pointer, page * 256, page * 256 + 0x38, 0xf0, true, CastleMusic, 7, 3, 'playing', 3])
    for (let tick = 0; tick < 95; tick++) game.step(Left_Dir | A_Button)
    assert.deepEqual([room.player.y, room.player.x, room.entranceActive], [0x91, page * 256 + 0x38, true])
    game.step(Left_Dir | A_Button)
    assert.deepEqual([room.player.y, room.player.x, room.entranceActive, game.time],
      [0x90, page * 256 + 0x38, false, time - 1])
  }
})

test('walking past World 8-4’s first-room pipes rewinds and parses the room again', () => {
  const game = worldEightPipeFixture()
  const room = game.attempt
  const parser = room['parser']
  const gate = () => parser.loopCommand && parser.currentPageLoc === 6 && parser.currentColumnPos === 0
  advanceCastleRoute(game, gate)
  const camera = room.scrollX
  const x = room.player.x
  room.player.xSpeed = room.player.xPositionFraction = 0
  room.player.state = PlayerState.Falling
  game.step()
  assert.deepEqual([room.scrollX, room.player.x, parser.currentPageLoc, parser.loopCommand, game.nextArea],
    [camera - 0x400, x - 0x400, 2, false, undefined])

  advanceCastleRoute(game, () => room.scrollX >= 712)
  assert.deepEqual([parser.blockBuffer.getMetatile(51, 9), parser.blockBuffer.getMetatile(52, 9), room.enemies.entrance?.page],
    [0x10, 0x11, 1])
  advanceCastleRoute(game, gate)
  game.step()
  assert.equal(parser.currentPageLoc, 2)
  assert.equal(game.attempt, room)
  assert.equal(game.lives, 3)
})

test('bypassing the second World 8-4 room rewinds four pages and re-arms its pipe routes', () => {
  const game = worldEightPipeFixture(7)
  const room = game.attempt
  const { player } = room
  const parser = room['parser']
  const gate = () => parser.loopCommand && parser.currentPageLoc === 11 && parser.currentColumnPos === 0
  advanceCastleRoute(game, gate)
  const camera = room.scrollX
  const x = player.x
  player.xSpeed = player.xPositionFraction = player.ySpeed = player.yMoveForce = 0
  player.state = PlayerState.Falling
  game.step()
  assert.deepEqual([room.scrollX, player.x, parser.currentPageLoc, parser.loopCommand, game.nextArea],
    [camera - 0x400, x - 0x400, 7, false, undefined])

  advanceCastleRoute(game, () => room.scrollX >= 2320)
  assert.deepEqual([parser.blockBuffer.getMetatile(152, 4), parser.blockBuffer.getMetatile(153, 4), room.enemies.entrance?.page],
    [0x10, 0x11, 12])
  player.x = 0x988
  player.y = 64
  player.state = PlayerState.Grounded
  player.xSpeed = player.xPositionFraction = player.ySpeed = player.yMoveForce = 0
  assert.equal(game.step(Down_Dir)?.squareOne, Sfx_PipeDown_Injury)
  for (let tick = 0; tick < 49; tick++) game.step()
  assert.deepEqual([game.attempt.scrollX, game.attempt.player.y, game.lives], [12 * 256, 240, 3])
})

test('World 8-4 rewinds a final-room bypass but proceeds to Bowser after the water exit', () => {
  const game = worldEightPipeFixture(12)
  const castle = game.attempt
  const parser = castle['parser']
  const player = castle.player
  advanceCastleRoute(game, () => parser.loopCommand && parser.currentPageLoc === 16 && parser.currentColumnPos === 0)
  const camera = castle.scrollX
  const x = player.x
  player.xSpeed = player.xPositionFraction = player.ySpeed = player.yMoveForce = 0
  player.state = PlayerState.Falling
  game.step()
  assert.deepEqual([castle.scrollX, player.x, parser.currentPageLoc, parser.loopCommand],
    [camera - 0x400, x - 0x400, 12, false])
  assert.equal(game.attempt, castle)

  advanceCastleRoute(game, () => castle.scrollX >= 3544)
  assert.equal(castle.enemies.entrance?.areaPointer, 2)
  player.x = 0xe48
  player.y = 96
  player.state = PlayerState.Grounded
  player.xSpeed = player.xPositionFraction = player.ySpeed = player.yMoveForce = 0
  assert.equal(game.step(Down_Dir)?.squareOne, Sfx_PipeDown_Injury)
  for (let tick = 0; tick < 49; tick++) game.step()
  const water = game.attempt
  assert.equal(water.area.areaPointer, 2)
  finishIntermission(game)
  for (let tick = 0; tick < 96; tick++) game.step()
  for (let tick = 0; tick < 2500 && !water['scrollLocked']; tick++) {
    water.player.y = 0
    water.player.state = PlayerState.Grounded
    water.player.ySpeed = water.player.yMoveForce = 0
    game.step(Right_Dir | B_Button)
  }
  assert.equal(water.scrollX, 896)
  const swimmer = water.player
  swimmer.x = 0x433
  swimmer.y = 0x70
  swimmer.state = PlayerState.Grounded
  swimmer.xSpeed = swimmer.xPositionFraction = swimmer.ySpeed = swimmer.yMoveForce = 0
  assert.equal(water.playerBehindBackground, true)
  assert.equal(game.step(Right_Dir)?.squareOne, undefined)
  assert.equal(water.sideExitPhase, 'entering')
  for (let tick = 0; tick < 53; tick++) game.step()
  const finalRoom = game.attempt
  assert.deepEqual([finalRoom.area.areaPointer, finalRoom.scrollX, finalRoom.player.y, finalRoom['parser'].loopCommand],
    [0x65, 0x1000, 240, false])
  finishIntermission(game)
  for (let tick = 0; tick < 96; tick++) game.step()
  assert.equal(finalRoom.entranceActive, false)
  advanceCastleRoute(game, () => finalRoom.enemies.bowser !== undefined)
  assert.ok(finalRoom.scrollX >= 0x1000)
  assert.equal(game.attempt, finalRoom)
  assert.equal(game.lives, 3)
})

test('vine contact below Y 32 forces ascent and requests the active enemy-stream destination after crossing Y -28', () => {
  const { game } = highVineFixture(Uint8Array.of(0x2e, 0x34, 0, 0x3e, 0x2b, 3, 0x4e, 0x34, 0x21, 0xff))
  const { attempt } = game
  const { player } = attempt
  assert.deepEqual([player.x, player.y, player.state, player.vineAutoClimbing], [89, 32, PlayerState.Climbing, false])
  const time = game.time
  attempt['timerTicks'] = 1
  game.step(Up_Dir)
  assert.deepEqual([player.y, player.vineAutoClimbing, game.time], [31, true, time])
  assert.equal(attempt.playerSprite.y, 32)
  const ignored = Down_Dir | Right_Dir | A_Button | B_Button
  for (let tick = 1; tick <= 67; tick++) {
    const previousY = player.y
    assert.equal(game.step(ignored), undefined)
    assert.deepEqual([player.x, player.state, attempt.scrollX, game.time, game.nextArea],
      [89, PlayerState.Climbing, 0, time, undefined])
    assert.equal(attempt.playerSprite.y, previousY)
  }
  assert.deepEqual([player.y, player.vineAscentComplete], [-28, false])
  game.step(ignored)
  assert.deepEqual([player.y, player.vineAscentComplete, game.nextArea], [-29, true, undefined])
  assert.equal(attempt.playerSprite.y, -28)
  const lastActorFrame = attempt.enemies['frame']
  assert.equal(game.step(ignored), undefined)
  assert.equal(attempt.playerSprite.y, -29)
  const request = game.nextArea
  assert.deepEqual(request, {
    worldNumber: 0, levelNumber: 0, areaNumber: 0, areaPointer: 0x2b, entrancePage: 3, vineEntrance: true,
  })
  for (let tick = 0; tick < 30; tick++) assert.equal(game.step(ignored), undefined)
  assert.equal(game.nextArea, request)
  assert.equal(game.attempt, attempt)
  assert.deepEqual([player.y, game.lives, game.time], [-29, 3, time])
  assert.equal(attempt.playerSprite.y, -29)
  assert.equal(attempt.enemies['frame'], lastActorFrame)
})

test('a completed vine ascent without a world-matching entrance record surfaces the missing destination', () => {
  const { game } = highVineFixture(Uint8Array.of(0x3e, 0x2b, 0x20, 0xff))
  game.step(Up_Dir)
  for (let tick = 0; tick < 68; tick++) game.step()
  assert.equal(game.nextArea, undefined)
  assert.throws(() => game.step(), /Vine transition has no active destination in the enemy stream/)
})

test('vine arrival keeps music on setup, grows with sound on the next tick, and waits for both sections', async t => {
  const sounds = recordAudioSources(t)
  for (const page of [0, 3]) {
    const { game, sources } = highVineFixture(Uint8Array.of(0x3e, 0x2b, page, 0xff))
    const source = game.attempt
    const sourceBlocks = source['parser'].blockBuffer
    sourceBlocks.setMetatile(2, 5, 0xc2)
    assert.equal(source.blockObjects.tryCollectCoin(2, 5), true)
    game.lives = 2
    game.step(Up_Dir)
    for (let tick = 0; tick < 68; tick++) game.step()
    const time = game.time
    assert.ok(time !== undefined)
    const registerDestination = () => registerAreaData(sources, 0x2b,
      Uint8Array.of(0xb0, 0xc1, ...(page === 0 ? [] : [0x0d, page]), 0x4c, 0, 0xfd), Uint8Array.of(0xff))
    if (page === 0) registerDestination()
    assert.deepEqual(game.step(), page === 0 ? { holdAreaMusic: true } : undefined)
    if (page !== 0) {
      assert.equal(game.attempt, source)
      assert.equal(game.nextArea?.entrancePage, page)
      registerDestination()
      assert.deepEqual(game.step(), { holdAreaMusic: true })
    }
    const { attempt } = game
    const { player, enemies, world } = attempt
    const blocks = attempt['parser'].blockBuffer
    assert.deepEqual([game.screen, game.time, enemies['slots'][5], player.state],
      ['areaTransition', undefined, undefined, PlayerState.Grounded])
    for (let tick = 1; tick <= 24; tick++) {
      assert.deepEqual(game.step(Down_Dir | Left_Dir), tick === 1 ? { areaMusic: Silence } : undefined)
      assert.deepEqual([game.screen, enemies['slots'][5], enemies['frame'], player.y],
        [tick === 24 ? 'playing' : 'areaTransition', undefined, 0, 0xf0])
    }
    assert.deepEqual([game.screen, game.worldNumber, game.levelNumber, game.lives, game.coins, game.score, game.time, game.nextArea],
      ['playing', 0, 0, 2, 1, 200, time, undefined])
    assert.deepEqual([attempt.area.areaPointer, attempt.musicTrack, attempt.scrollX, player.x, player.y],
      [0x2b, CloudMusic, page * 256, page * 256 + 0x38, 0xf0])
    assert.equal(game['checkpointArea'], source.area)
    const holeTile = world.getTile((page * 32 + 8) & 63, 26)
    const climb = () => [player.x - attempt.scrollX, player.y, player.state, player.facingLeft, attempt.entranceActive]
    const ignored = Down_Dir | Left_Dir | A_Button | B_Button
    const audio = new GameAudio({
      [CloudMusic]: {
        headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
        data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(32),
        frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
      },
    })
    await audio.activate()
    const firstSound = sounds.length
    audio.step(undefined, attempt)
    assert.equal(sounds.length, firstSound)
    for (let tick = 1; tick <= 192; tick++) {
      const previousVine = enemies.sprites[0]
      const sound = game.step(ignored)
      if (tick <= 2) audio.step(sound, attempt)
      assert.equal(sound?.squareTwo, tick === 1 ? Sfx_GrowVine : undefined)
      assert.deepEqual(climb(), [56, 240, PlayerState.Climbing, false, true])
      assert.deepEqual(attempt.enemySprites[0], previousVine)
      if (tick === 1) {
        assert.equal(enemies['frame'], 1)
        assert.ok(enemies['slots'][5])
      }
      if (tick === 15) assert.deepEqual(enemies.sprites, [])
      if (tick === 16 || tick === 96 || tick === 191 || tick === 192) {
        assert.equal(enemies.sprites[0].vineHeight, tick === 16 ? 8 : tick === 96 ? 48 : tick === 191 ? 95 : 96)
        assert.equal(enemies.sprites[0].linkedVine, true)
      }
    }
    assert.deepEqual(sounds.slice(firstSound).map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [2, 3])
    assert.equal(sounds[firstSound].stoppedAt, sounds[firstSound + 1].startedAt)
    assert.equal(Math.round(sounds[firstSound + 1].buffer!.duration * NTSC_FRAME_RATE), 63)
    assert.equal(blocks.getMetatile(page * 16 + 4, 9), VINE_METATILE)
    game.step(ignored)
    assert.deepEqual(climb(), [56, 239, PlayerState.Climbing, false, true])
    assert.equal(attempt.playerSprite.y, 240)
    assert.equal(attempt.enemySprites[0].vineHeight, 96)
    assert.equal(blocks.getMetatile(4, 11), 0x08)
    assert.equal(world.getTile((page * 32 + 8) & 63, 26), holeTile)
    for (let tick = 0; tick < 99; tick++) game.step(ignored)
    assert.deepEqual(climb(), [56, 152, PlayerState.Climbing, false, true])
    game.step(ignored)
    assert.deepEqual(climb(), [71, 152, PlayerState.Climbing, true, true])
    assert.deepEqual([attempt.playerSprite.x, attempt.playerSprite.y, attempt.playerSprite.artwork.spriteFlipH], [56, 152, false])
    for (let tick = 0; tick < 23; tick++) game.step(ignored)
    assert.deepEqual(climb(), [71, 152, PlayerState.Climbing, true, true])
    assert.equal(game.time, time)
    game.step(ignored)
    assert.deepEqual(climb(), [75, 152, PlayerState.Falling, false, false])
    assert.equal(game.time, time - 1)
    assert.equal(attempt.playerBehindBackground, true)
    assert.deepEqual([attempt.playerSprite.x, attempt.playerSprite.behindBackground], [71, true])
    game.step(Left_Dir)
    assert.ok(player.x < page * 256 + 75, 'normal input is accepted on the next tick')
    assert.equal(attempt.playerBehindBackground, false)
    assert.deepEqual([attempt.playerSprite.x, attempt.playerSprite.behindBackground], [75, true])
    assert.equal(game.hudTime, time - 1)
  }
})

test('a vine arrival collects an overlapping power-up on its even step-off tick', () => {
  const { game, sources } = highVineFixture(Uint8Array.of(0x3e, 0x2b, 0, 0xff))
  registerAreaData(sources, 0x2b, Uint8Array.of(0xb0, 0xc1, 0x4c, 0, 0xfd), Uint8Array.of(0xff))
  game.step(Up_Dir)
  for (let tick = 0; tick < 68; tick++) game.step()
  game.step()
  const { attempt } = game
  const { player, blockObjects: { powerUp } } = attempt
  assert.equal(attempt.area.areaPointer, 0x2b)
  finishIntermission(game)
  for (let tick = 1; tick < 315; tick++) game.step()
  powerUp.spawn(75, 172, 'flower')
  powerUp['item']!.state = 0x80

  const ignored = Down_Dir | Left_Dir | A_Button | B_Button
  assert.equal(game.step(ignored)?.squareTwo, undefined)
  assert.deepEqual([game['frameCounter'], player.x, player.y, attempt.entranceActive], [83, 71, 152, true])
  assert.ok(powerUp['item'])

  assert.equal(game.step(ignored)?.squareTwo, Sfx_PowerUpGrab)
  assert.deepEqual([game['frameCounter'], player.x, player.y, attempt.entranceActive, attempt.playerBehindBackground, player.isFrozen],
    [84, 75, 152, false, true, true])
  assert.equal(powerUp['item'], undefined)
  assert.equal(game.hudScore, 0)
})

test('the entrance vine links in a free enemy slot and releases both slots when scrolled away', () => {
  const enemies = new EnemySystem(Uint8Array.of(0xff), new BlockBuffer())
  for (let slot = 0; slot < 5; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 200 + slot * 16, y: 160 }), true)
  enemies.spawnVine(64, 0xf0)
  for (let tick = 0; tick < 110; tick++) enemies.step(0, 0)
  const vine = () => enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
  assert.equal(vine()?.vineHeight, 48)
  assert.equal(vine()?.linkedVine, undefined)
  assert.equal(enemies.entranceVineReady, false)
  enemies.clearPiranhaPlants()
  enemies.step(0, 0)
  assert.deepEqual([vine()?.vineHeight, vine()?.linkedVine], [49, true])
  enemies.step(64, 0)
  assert.equal(vine()?.x, 0)
  enemies.step(65, 0)
  assert.equal(vine(), undefined)
  for (let slot = 0; slot < 5; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 200 + slot * 16, y: 160 }), true)
})

test('a cloud drop waits for Y $300, then returns to the recorded page with the carried timer', () => {
  const { game, sources } = highVineFixture(Uint8Array.of(0x3e, 0x2b, 0, 0xff))
  const main = game.attempt
  registerAreaData(sources, 0x2b, Uint8Array.of(0, 0xc1, 0x4c, 0, 0xfd),
    Uint8Array.of(0x2e, 0x24, 1, 0x3e, 0x28, 3, 0x4e, 0x24, 0x22, 0xff))
  game.step(Up_Dir)
  for (let tick = 0; tick < 69; tick++) game.step()
  const cloud = game.attempt
  assert.equal(cloud.area.areaPointer, 0x2b)
  finishIntermission(game)
  for (let tick = 1; tick <= 316; tick++) game.step()
  assert.equal(cloud.entranceActive, false)
  const blocks = cloud['parser'].blockBuffer
  blocks.setMetatile(6, 5, 0xc2)
  assert.equal(cloud.blockObjects.tryCollectCoin(6, 5), true)
  cloud.blockObjects.takeSquareTwoCue()
  game.lives = 2
  const player = cloud.player
  const time = game.time
  assert.ok(time !== undefined)
  player.x = 160
  player.y = 0xff
  player.state = PlayerState.Falling
  player.ySpeed = 4
  assert.equal(game.step(Right_Dir)?.eventMusic, undefined)
  assert.ok(player.y >= 0x100)
  const scroll = cloud.scrollX
  for (let tick = 0; tick < 10; tick++) {
    assert.equal(game.step(Right_Dir)?.eventMusic, undefined)
    assert.equal(cloud.scrollX, scroll)
  }
  player.y = 0x2ff
  player.ySpeed = player.yMoveForce = player.yPositionFraction = 0
  game.step()
  assert.deepEqual([player.y, cloud.cloudExitComplete, game.nextArea], [0x2ff, false, undefined])
  player.ySpeed = 1
  const lastActorFrame = cloud.enemies['frame']
  game.step()
  assert.deepEqual([player.y, cloud.cloudExitComplete, game.nextArea], [0x300, true, undefined])
  assert.equal(cloud.playerSprite.y, 0x2ff)
  assert.equal(game.step(0, true), undefined)
  const request = game.nextArea
  assert.deepEqual(request, {
    worldNumber: 0, levelNumber: 0, areaNumber: 0, areaPointer: 0x28, entrancePage: 3, cloudReturn: true,
  })
  for (let tick = 0; tick < 12; tick++) assert.equal(game.step(Right_Dir), undefined)
  assert.deepEqual([game.attempt, game.nextArea, player.y, game.lives, game.time], [cloud, request, 0x300, 2, time])
  assert.deepEqual([cloud.playerSprite.y, cloud.enemies['frame']], [0x2ff, lastActorFrame])

  registerAreaData(sources, 0x28, Uint8Array.of(0x88, 1, 0xfd), Uint8Array.of(0xff))
  assert.deepEqual(game.step(), { areaMusic: Silence })
  const returned = game.attempt
  const x = 3 * 256 + 0x28
  assert.deepEqual([returned.area.areaPointer, returned.scrollX, returned.player.x, returned.player.y,
    returned.entranceActive, returned.playerBehindBackground, returned.musicTrack, returned.timerDigits, game.hudTime, game.nextArea],
  [0x28, 3 * 256, x, 0, true, false, GroundMusic, time, undefined, undefined])
  assert.deepEqual([game.screen, game.worldNumber, game.levelNumber, game.lives, game.score, game.coins],
    ['areaTransition', 0, 0, 2, 200, 1])
  assert.equal(game['checkpointArea'], main.area)
  assert.equal(returned.world.tiles.some(tile => tile !== 0), false)
  const held = Right_Dir | A_Button | B_Button
  for (let tick = 1; tick <= 24; tick++) {
    assert.equal(game.step(held), undefined)
    assert.deepEqual([game.screen, returned.enemies['frame'], returned.player.y, game.hudTime],
      [tick === 24 ? 'playing' : 'areaTransition', 0, 0, undefined])
  }
  assert.equal(game.time, time)
  assert.equal(game.step(held), undefined)
  assert.deepEqual([returned.enemies['frame'], returned.player.x, returned.player.y], [1, x, 0])
  for (let tick = 0; tick < 27; tick++) {
    assert.equal(game.step(held)?.squareOne, undefined)
    assert.deepEqual([returned.player.x, returned.entranceActive, game.time, game.hudTime], [x, true, time, undefined])
  }
  assert.equal(returned.player.y, 50)
  assert.equal(game.step(held)?.squareOne, undefined)
  assert.deepEqual([returned.player.x, returned.entranceActive, game.time, game.hudTime], [x, false, time - 1, undefined])
  game.step(Right_Dir)
  assert.equal(game.hudTime, time - 1)
  for (let tick = 1; tick < 8; tick++) game.step(Right_Dir)
  assert.ok(returned.player.x > x)
})

test('a pre-registered cloud return counts the commit tick as area initialization', () => {
  const base = resolveAreaData(0, 0)
  const sources = { areaData: [], enemyData: [] }
  registerAreaData(sources, 0x28, Uint8Array.of(0x88, 1, 0xfd), Uint8Array.of(0xff))
  const game = new WorldOneGame({
    ...base, header: { ...base.header, cloudTypeOverride: 1 },
    objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x0e, 0x28, 3, 0xff),
  }, sources)
  const source = game.attempt
  Object.assign(source.player, { x: 120, big: true, status: 'fire' })
  assert.equal(game.step(B_Button)?.squareOne, Sfx_Fireball)
  const precedingShots = source.fireballs.sprites.slice()
  assert.equal(precedingShots.length, 1)
  const time = game.time!
  Object.assign(source.player, { y: 0x2ff, xSpeed: 0x20, state: PlayerState.Falling, ySpeed: 1, yMoveForce: 0, yPositionFraction: 0 })
  assert.equal(game.step(Right_Dir, true), undefined)
  assert.deepEqual([source.player.y, source.cloudExitComplete, game.nextArea], [0x300, true, undefined])
  assert.ok(source.scrollX > 0)
  assert.deepEqual([source.playerSprite.x, source.fireballDraw.scrollX, source.fireballDraw.sprites],
    [120, 0, precedingShots])

  const held = A_Button | Right_Dir
  assert.deepEqual(game.step(held, true), { areaMusic: Silence })
  const { attempt } = game
  assert.deepEqual([game.screen, attempt.scrollX, attempt.player.x, attempt.player.y, game.lives],
    ['areaTransition', 768, 808, 0, 3])
  for (let tick = 2; tick <= 23; tick++) {
    assert.equal(game.step(held), undefined)
    assert.equal(game.screen, 'areaTransition')
  }
  game.step(held)
  assert.deepEqual([game.screen, attempt.awaitingEntranceSetup, game.time, game.hudTime], ['playing', true, time, undefined])
  game.step(held)
  assert.deepEqual([attempt.enemies['frame'], attempt.player.y, attempt.awaitingEntranceSetup], [1, 0, false])
  for (let tick = 26; tick <= 52; tick++) game.step(held)
  assert.deepEqual([attempt.player.x, attempt.player.y, attempt.entranceActive, game.time], [808, 50, true, time])
  game.step(held)
  assert.deepEqual([attempt.entranceActive, game.time, game.hudTime], [false, time - 1, undefined])
  game.step(held)
  assert.equal(game.hudTime, time - 1)
})

test('running out of time in a cloud area still routes to death, not a cloud return', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, header: { ...base.header, cloudTypeOverride: 1 } })
  const { attempt } = game
  attempt['timerTicks'] = attempt['timeRemaining'] = 0
  assert.equal(game.step()?.eventMusic, DeathMusic)
  assert.equal(attempt.timedOut, true)
  for (let tick = 0; tick < 15; tick++) game.step(0, true)
  Object.assign(attempt.player, { y: 0x300, ySpeed: 4 })
  assert.equal(attempt.cloudExitComplete, false)
  assert.equal(game.step(0, true), undefined)
  assert.deepEqual([game.lives, game.nextArea], [3, undefined])
  assert.equal(game.step(), undefined)
  assert.equal(game.step()?.eventMusic, Silence)
  assert.deepEqual([game.screen, game.lives, game.nextArea], ['timeUp', 2, undefined])
})

test('the intro pipe draws its mouth, elbow, and capped shaft in their encoded columns', () => {
  const { header, areaType } = resolveAreaData(0, 0)
  const objects = Uint8Array.of(0x6d, 0x40, 0xfd)
  const { columns } = parseArea(objects, header, areaType, 0, 10)
  assert.deepEqual(columns.slice(6).map(column => [...column.slice(7, 11)]), [
    [0, 0, 0x1c, 0x1f], [0, 0, 0x1d, 0x20],
    [0x10, 0x14, 0x1e, 0x21], [0x11, 0x15, 0x15, 0x15],
  ])
})

test('local area registration checks record boundaries and installs both streams at the resolved indices', () => {
  const sources = { areaData: [] as Uint8Array[], enemyData: [] as Uint8Array[] }
  const area = Uint8Array.of(0x38, 0x01, 0x67, 0x20, 0x6d, 0x40, 0xfd)
  const enemies = Uint8Array.of(0x1e, 0xa5, 0xff, 0xff)
  assert.throws(() => registerAreaData(sources, 0x29, Uint8Array.of(0x38, 0x01, 0x67, 0xfd), enemies), /final \$FD/)
  assert.throws(() => registerAreaData(sources, 0x29, area, enemies.subarray(0, 3)), /final \$FF/)
  assert.deepEqual(sources, { areaData: [], enemyData: [] })
  assert.equal(hasAreaData(0x29, sources), false)
  assert.equal(hasAreaData(0x29), true)
  registerAreaData(sources, 0x29, area, enemies)
  const resolved = getAreaDataAddrs(0x29, sources)
  assert.deepEqual([resolved.areaDataOffset, resolved.enemyDataOffset, resolved.header.playerEntranceCtrl], [12, 15, 7])
  assert.deepEqual(resolved.areaData, area)
  assert.deepEqual(resolved.enemyData, enemies)
  area[0] = enemies[0] = 0
  assert.equal(resolved.areaData[0], 0x38)
  assert.equal(resolved.enemyData[0], 0x1e)
})

test('the registered World 1-2 entrance preserves progress through the underground handoff', () => {
  const areaData: Uint8Array[] = []
  const enemyData: Uint8Array[] = []
  const game = new WorldOneGame(resolveAreaData(0, 0), { areaData, enemyData })
  const completed = game.attempt
  game.lives = 2
  completed.blockObjects.tryHit(16, 7, 0xc0)
  completed.player.growFromMushroom()
  for (let tick = 0; tick < 59; tick++) game.step()
  completed.player.applyGrowthPowerUp()
  for (let tick = 0; tick < 63; tick++) game.step()
  setupWorldOneFlagpole(0, game)
  for (let tick = 0; tick < 800 && !game.nextArea; tick++) game.step()
  assert.equal(game.nextArea?.areaPointer, 0x29)
  assert.deepEqual([game.score, game.coins, game.lives, completed.player.form], [16300, 1, 2, 'fire'])

  areaData[12] = Uint8Array.of(0x38, 0x01, 0x67, 0x20, 0x6d, 0x40, 0xfd)
  assert.equal(game.step()?.eventMusic, undefined)
  assert.equal(game.attempt, completed)
  enemyData[15] = Uint8Array.of(0xff)
  assert.equal(game.step()?.eventMusic, undefined)
  const entrance = game.attempt
  assert.equal(entrance.musicTrack, PipeIntroMusic)
  assert.notEqual(entrance, completed)
  assert.deepEqual([game.screen, game.levelNumber, game.nextArea, entrance.area.areaPointer], ['areaIntro', 1, undefined, 0x29])
  assert.deepEqual([entrance.scrollX, entrance.player.x, entrance.player.y, entrance.player.form], [0, 40, 176, 'fire'])
  assert.deepEqual([game.score, game.coins, game.lives, game.time], [16300, 1, 2, undefined])

  assert.equal(game.screen, 'areaIntro')
  finishIntermission(game, Right_Dir)
  assert.equal(game.screen, 'playing')
  assert.equal(entrance.world.getTile(12, 18), resolveMetatileByte(0x51).tiles[0])
  const advance = (ticks: number) => {
    for (let tick = 0; tick < ticks; tick++) {
      assert.equal(game.step(Left_Dir | A_Button | B_Button)?.squareOne, undefined)
    }
  }
  advance(66)
  assert.deepEqual([entrance.pipeIntroPhase, entrance.player.x, entrance.player.xSpeed, entrance.playerBehindBackground],
    ['approach', 82, 0x0c, false])
  const lastApproachX = entrance.spriteX
  assert.equal(game.step(Left_Dir | A_Button | B_Button)?.squareOne, Sfx_PipeDown_Injury)
  assert.deepEqual([entrance.pipeIntroPhase, entrance.player.x, entrance.playerBehindBackground], ['entering', 83, true])
  assert.deepEqual([entrance.playerSprite.x, entrance.playerSprite.behindBackground], [lastApproachX, false])
  assert.equal(entrance['pipeChangeTicks'], 0xa0)
  const contactX = entrance.spriteX
  advance(1)
  assert.equal(entrance['pipeChangeTicks'], 0x9f)
  assert.deepEqual([entrance.playerSprite.x, entrance.playerSprite.behindBackground], [contactX, true])
  advance(22)
  assert.deepEqual([entrance.player.x, entrance['pipeChangeTicks']], [95, 0x9f])
  advance(1)
  assert.deepEqual([entrance.player.x, entrance['pipeChangeTicks']], [96, 0x9e])
  advance(1)
  assert.deepEqual([entrance.player.x, entrance.player.xSpeed, entrance['pipeChangeTicks']], [96, 0, 0x9d])
  advance(3)
  assert.deepEqual([entrance.player.x, entrance.player.y, entrance.player.xSpeed, entrance.scrollX], [96, 176, 0, 16])
  advance(152)
  const [shot, blast] = entrance.fireballs['slots']
  Object.assign(shot, { state: 1, x: 120, y: 96, xSpeed: 0x40 })
  Object.assign(blast, { state: 0x80, x: 160, y: 96 })
  advance(1)
  assert.deepEqual([entrance.pipeIntroPhase, game.nextArea], ['entering', undefined])
  assert.deepEqual(entrance.fireballs.sprites.map(({ kind, x }) => [kind, x]), [['fireball', 124], ['explosion', 160]])
  assert.deepEqual([shot.yMoveForce, blast.state], [0x50, 0x81])
  const lastStagedFireballs = entrance.fireballs.sprites.slice()

  const transitionCues = game.step(Left_Dir | A_Button | B_Button)
  assert.equal(transitionCues?.eventMusic, Silence)
  assert.equal(transitionCues?.queueForNextSoundPass, true)
  assert.equal(transitionCues?.squareOne, undefined)
  assert.deepEqual([entrance.pipeIntroPhase, game.nextArea], ['complete', undefined])
  assert.deepEqual([shot.x, shot.yMoveForce, blast.state, entrance.fireballs.sprites], [124, 0x50, 0x81, []])
  assert.deepEqual(entrance.fireballDraw.sprites, lastStagedFireballs)
  const terminalSprite = entrance.playerSprite
  advance(1)
  assert.deepEqual(game.nextArea, { worldNumber: 0, levelNumber: 1, areaNumber: 2, areaPointer: 0xc0 })
  advance(30)
  assert.deepEqual([entrance.player.x, entrance.fireballs.sprites.length, game.score, game.coins, game.lives, game.time],
    [96, 0, 16300, 1, 2, undefined])
  assert.deepEqual(entrance.playerSprite, terminalSprite)
  assert.deepEqual(entrance.fireballDraw.sprites, lastStagedFireballs)

  areaData[25] = Uint8Array.of(0x48, 0x01, 0x67, 0x20, 0x98, 0x71, 0xfd)
  game.step()
  assert.equal(game.attempt, entrance)
  registerAreaData({ areaData, enemyData }, 0xc0, areaData[25], Uint8Array.of(0xff))
  game.step()
  const underground = game.attempt
  assert.deepEqual([game.screen, game.levelNumber, game.nextArea, underground.area.areaPointer],
    ['areaTransition', 1, undefined, 0xc0])
  assert.deepEqual([underground.player.x, underground.player.y, underground.scrollX, underground.player.form],
    [40, 0x20, 0, 'fire'])
  assert.deepEqual([game.score, game.coins, game.lives, game.time], [16300, 1, 2, undefined])
  finishIntermission(game)
  assert.deepEqual(underground.enemies.pipePlants.map(({ x, downY, upY }) => [x, downY, upY]), [[152, 160, 136]])
  assert.equal(underground.world.getTile(12, 18), resolveMetatileByte(0x52).tiles[0])
  advance(16)
  assert.deepEqual([underground.player.y, underground.entranceActive, game.time, game.hudTime],
    [0x30, true, undefined, undefined])
  advance(1)
  assert.deepEqual([underground.player.y, underground.entranceActive, game.time, game.hudTime],
    [0x30, false, 400, undefined])
  game.step()
  assert.equal(game.hudTime, 400)
})

test('a timed pipe intro hands off to a drop or standing entrance without a second card', () => {
  for (const [header, dropTicks, readyY, time, waitTicks] of [[0x08, 16, 48, 300, 0], [0xd0, 0, 176, 200, 0], [0x08, 16, 48, 300, 8]]) {
    const sources = { areaData: [], enemyData: [] }
    registerAreaData(sources, 0x29, Uint8Array.of(0xb8, 1, 0x67, 0x20, 0x6d, 0x40, 0xfd), Uint8Array.of(0xff))
    const registerDestination = () => registerAreaData(sources, 0xc0, Uint8Array.of(header, 1, 0xfd), Uint8Array.of(0xff))
    if (!waitTicks) registerDestination()
    const game = setupWorldOneFlagpole(310, new WorldOneGame(resolveAreaData(0, 0), sources))
    for (let tick = 0; tick < 800 && game.attempt.area.areaPointer !== 0x29; tick++) game.step()
    const intro = game.attempt
    assert.deepEqual([intro.area.areaPointer, game.screen], [0x29, 'areaIntro'])
    finishIntermission(game)
    for (let tick = 0; tick < 400 && intro.pipeIntroPhase !== 'complete'; tick++) {
      game.step()
      assert.equal(game.hudTime, undefined)
    }
    assert.equal(game.attempt, intro)
    assert.deepEqual([intro.pipeIntroPhase, intro.timerDigits, game.nextArea], ['complete', 301, undefined])

    const held = A_Button | Right_Dir
    for (let tick = 0; tick < waitTicks; tick++) {
      assert.equal(game.step(held), undefined)
      assert.equal(game.attempt, intro)
      assert.deepEqual([game.screen, game.nextArea?.areaPointer], ['playing', 0xc0])
    }
    if (waitTicks) registerDestination()
    assert.deepEqual(game.step(held), { areaMusic: Silence })
    const { attempt } = game
    assert.deepEqual([game.screen, attempt.area.areaPointer, attempt.world.tiles.some(tile => tile !== 0)],
      ['areaTransition', 0xc0, false])
    assert.equal(attempt.timerDigits, time + 1)
    const spawnY = attempt.player.y
    const reveal = waitTicks ? 24 : 23
    for (let tick = 1; tick <= reveal; tick++) {
      assert.equal(game.step(held), undefined)
      assert.deepEqual([game.screen, attempt.enemies['frame'], attempt.player.y, game.hudTime],
        [tick === reveal ? 'playing' : 'areaTransition', 0, spawnY, undefined])
    }
    assert.equal(game.step(held), undefined)
    assert.deepEqual([attempt.enemies['frame'], attempt.player.y], [1, spawnY])
    for (let tick = 0; tick < dropTicks; tick++) game.step(held)
    assert.deepEqual([attempt.player.x, attempt.player.y, attempt.entranceActive, game.time, game.hudTime],
      [40, readyY, true, undefined, undefined])
    assert.equal(game.step(held)?.squareOne, undefined)
    assert.deepEqual([attempt.player.x, attempt.player.y, attempt.entranceActive, game.time, game.hudTime],
      [40, readyY, false, time, undefined])
    const first = game.step(held)
    if (dropTicks === 0) assert.equal(first?.squareOne, Sfx_SmallJump)
    assert.equal(game.hudTime, time)
  }
})

test('a non-alternate castle reached from a scripted intro still shows the lives card', () => {
  const sources = { areaData: [], enemyData: [] }
  registerAreaData(sources, 0x26, Uint8Array.of(0x38, 1, 0x67, 0x20, 0x6d, 0x40, 0xfd), Uint8Array.of(0xff))
  registerAreaData(sources, 0x60, Uint8Array.of(0xd0, 1, 0xfd), Uint8Array.of(0xff))
  const game = new WorldOneGame(resolveAreaData(0, 0), sources)
  game['loadRequestedArea']({ worldNumber: 0, levelNumber: 2, areaNumber: 3, areaPointer: 0x26 }, true)
  assert.equal(game.screen, 'areaIntro')
  finishIntermission(game)
  for (let tick = 0; tick < 400 && game.attempt.pipeIntroPhase !== 'complete'; tick++) game.step()
  assert.equal(game.attempt.pipeIntroPhase, 'complete')

  const held = A_Button | Right_Dir
  assert.deepEqual(game.step(held), { areaMusic: Silence })
  const { attempt } = game
  assert.deepEqual([game.screen, attempt.area.areaPointer, attempt.musicTrack, game.lives, game.levelNumber],
    ['areaIntro', 0x60, CastleMusic, 3, 2])
  for (let tick = 2; tick <= 6; tick++) {
    assert.equal(game.step(held), undefined)
    assert.equal(game.preparingIntermission, true)
  }
  game.step(held)
  assert.deepEqual([game.screen, game.preparingIntermission, game['intermissionIntervals']], ['areaIntro', false, 7])
  finishIntermission(game, held)
  assert.deepEqual([game.screen, attempt.player.x, attempt.player.y, attempt.entranceActive, game.hudTime],
    ['playing', 40, 176, true, undefined])
  assert.equal(game.step(held)?.squareOne, undefined)
  assert.deepEqual([attempt.player.y, game.time, game.hudTime], [176, 200, undefined])
  assert.equal(game.step(held)?.squareOne, Sfx_SmallJump)
  assert.equal(game.hudTime, 200)
})

test('the underground drop defers input and the fresh clock, then clears background priority', () => {
  const areaData: Uint8Array[] = []
  const enemyData: Uint8Array[] = []
  areaData[25] = Uint8Array.of(0x48, 0x01, 0xfd)
  enemyData[28] = Uint8Array.of(0xff)
  const game = new WorldOneGame(getAreaDataAddrs(0xc0, { areaData, enemyData }))
  const { player } = game.attempt
  assert.equal(game.attempt.playerBehindBackground, true)
  for (let tick = 0; tick < 16; tick++) game.step(Right_Dir | A_Button | B_Button)
  assert.deepEqual([player.x, player.y, game.attempt.entranceActive, game.time, game.hudTime],
    [40, 0x30, true, undefined, undefined])
  game.step(Right_Dir)
  assert.deepEqual([player.x, player.y, game.attempt.entranceActive, game.time, game.hudTime],
    [40, 0x30, false, 400, undefined])

  for (let tick = 0; tick < 5; tick++) game.step(Right_Dir)
  assert.ok(player.xSpeed > 0)
  assert.equal(game.hudTime, 400)
  assert.equal(game.attempt.playerBehindBackground, true)
  game.step(Right_Dir)
  assert.deepEqual([player.y, game.attempt.playerBehindBackground], [0x40, false])
  for (let tick = 0; tick < 17; tick++) game.step()
  assert.equal(game.time, 400)
  assert.equal(game.step()?.squareTwo, undefined)
  assert.deepEqual([game.time, game.hudTime], [399, 400])
  game.step()
  assert.equal(game.hudTime, 399)
})

test('World 1-2 returns to the surface, then the ground-level finishes advance to World 1-4', () => {
  const main = resolveAreaData(0, 0)
  const sources = { areaData: [], enemyData: [] }
  registerAreaData(sources, 0x25, main.areaData, main.enemyData)
  registerAreaData(sources, 0x29, Uint8Array.of(0x38, 1, 0x6d, 0x40, 0xfd), Uint8Array.of(0xff))
  registerAreaData(sources, 0xc0, Uint8Array.of(0xc8, 1, 0x0d, 1, 0x28, 0x37, 0x6f, 0x47, 0xfd),
    Uint8Array.of(0xee, 0x25, 0x0b, 0xff))
  const game = setupWorldOneFlagpole(310, new WorldOneGame(main, sources))
  for (let tick = 0; tick < 1000 && game.attempt.area.areaPointer !== 0xc0; tick++) game.step()
  const underground = game.attempt
  assert.equal(underground.area.areaPointer, 0xc0)
  finishIntermission(game)
  for (let tick = 0; tick < 100 && underground.entranceActive; tick++) game.step()
  const { player } = underground
  for (let tick = 0; tick < 300 && underground.scrollX < 256; tick++) {
    player.y = 64
    player.state = PlayerState.Grounded
    player.ySpeed = player.yMoveForce = 0
    game.step(Right_Dir)
  }
  assert.equal(underground.enemies.entrance?.page, 11)
  assert.ok(underground.scrollX >= 256)
  player.x = 333
  player.y = 128
  player.xSpeed = player.xPositionFraction = player.ySpeed = player.yMoveForce = 0
  const cues = []
  for (let tick = 0; tick < 40 && !underground.sideExitPhase; tick++) {
    const cue = game.step(Right_Dir)?.squareOne
    if (cue !== undefined) cues.push(cue)
  }
  assert.deepEqual(cues, [Sfx_PipeDown_Injury])
  const carriedTime = game.time!
  const carriedScore = game.score
  for (let tick = 0; tick < 51; tick++) game.step(Left_Dir | A_Button)
  assert.deepEqual([underground.sideExitPhase, player.x, player.y, game.time], ['entering', 352, 128, carriedTime])
  game.step()
  assert.equal(underground.sideExitPhase, 'complete')
  assert.equal(game.attempt, underground)
  game.step()

  const surface = game.attempt
  finishIntermission(game)
  assert.deepEqual([game.worldNumber, game.levelNumber, game.screen, surface.area.areaPointer, surface.scrollX],
    [0, 1, 'playing', 0x25, 11 * 256])
  assert.deepEqual([surface.musicTrack, surface.player.x, surface.player.y, surface.playerBehindBackground, game.time],
    [GroundMusic, 2872, 240, true, undefined])
  for (let tick = 0; tick < 96; tick++) game.step(Left_Dir | A_Button)
  assert.deepEqual([surface.player.x, surface.player.y, game.time, game.score, game.lives],
    [2872, 144, carriedTime - 1, carriedScore, 3])
  setupWorldOneFlagpole(0, game)
  for (let tick = 0; tick < 1000 && !game.nextArea; tick++) game.step()
  assert.deepEqual(game.nextArea, { worldNumber: 0, levelNumber: 2, areaNumber: 3, areaPointer: 0x26 })
  assert.equal(game.attempt, surface)

  registerAreaData(sources, 0x26, Uint8Array.of(0x90, 1, 0x04, 0x40, 0x0d, 0x02, 0x6d, 0x41, 0xaf, 0x20, 0xfd),
    Uint8Array.of(0xff))
  game.step()
  const treetops = game.attempt
  assert.deepEqual([game.screen, game.levelNumber, treetops.area.areaPointer], ['areaIntro', 2, 0x26])
  finishIntermission(game)
  game.step()
  assert.equal(game.time, 300)
  assert.equal(treetops.blockObjects.tryCollectCoin(0, 4), true)
  const p = treetops.player
  for (let tick = 0; tick < 500 && treetops.scrollX < 500; tick++) {
    p.y = -64
    p.ySpeed = p.yMoveForce = 0
    game.step(Right_Dir | B_Button)
  }
  const poleX = 38 * 16
  assert.equal(treetops.flagpole?.x, poleX)
  p.x = poleX - 10
  p.y = 104
  p.xSpeed = p.xPositionFraction = p.yPositionFraction = p.ySpeed = p.yMoveForce = 0
  assert.equal(game.step()?.eventMusic, Silence)
  assert.equal(treetops.flagpole?.phase, 'sliding')
  for (let tick = 0; tick < 800 && treetops.castleFlagTask !== 'areaReady'; tick++) game.step()
  assert.equal(treetops.castleFlagSprite?.x, 44 * 16)
  assert.ok(p.x >= 42 * 16 && p.x < 43 * 16)
  assert.equal(game.time, 0)

  assert.equal(game.step()?.eventMusic, Silence)
  const nextCastle = game.nextArea
  assert.deepEqual(nextCastle, { worldNumber: 0, levelNumber: 3, areaNumber: 4, areaPointer: 0x60 })
  const finishScore = game.score
  assert.ok(finishScore > carriedScore + 600)
  for (let tick = 0; tick < 8; tick++) assert.equal(game.step(Right_Dir)?.eventMusic, undefined)
  assert.equal(game.nextArea, nextCastle)
  assert.deepEqual([game.attempt, game.levelNumber, game.score, game.coins], [treetops, 2, finishScore, 1])

  registerAreaData(sources, 0x60, Uint8Array.of(0x9b, 0x07, 0xfd), Uint8Array.of(0xff))
  game.step()
  const castle = game.attempt
  assert.deepEqual([game.screen, game.levelNumber, game.nextArea, castle.area.areaPointer, castle.musicTrack],
    ['areaIntro', 3, undefined, 0x60, CastleMusic])
  finishIntermission(game)
  assert.deepEqual([game.screen, game.time, game.score, game.coins, game.lives], ['playing', undefined, finishScore, 1, 3])
  game.step()
  assert.deepEqual([game.time, game.hudTime], [300, undefined])
})

test('only the current third area’s coin byte can arm the next world’s hidden 1-UP', () => {
  for (const [world, third, castle, next, count, eligible] of [
    [0, 0x26, 0x60, 0x28, 20, false],
    [0, 0x26, 0x60, 0x28, 21, true],
    [0, 0x26, 0x60, 0x28, 256 + 20, false],
    [3, 0x2c, 0x61, 0x2a, 26, false],
    [3, 0x2c, 0x61, 0x2a, 27, true],
  ] as const) {
    const sources = { areaData: new Array<Uint8Array>(), enemyData: new Array<Uint8Array>() }
    const hiddenBlockArea = Uint8Array.of(0x90, 1, 0x06, 3, 0xfd)
    const noEnemies = Uint8Array.of(0xff)
    registerAreaData(sources, third, hiddenBlockArea, noEnemies)
    const game = new WorldOneGame(getAreaDataAddrs(third, sources), sources)
    const collect = (coins: number) => {
      const { attempt } = game
      const { blockBuffer } = attempt['parser']
      for (let i = 0; i < coins; i++) {
        blockBuffer.setMetatile(4, 7, 0xc2)
        assert.equal(attempt.blockObjects.tryCollectCoin(4, 7), true)
      }
    }
    assert.equal(game.attempt.hidden1UpAvailable, false)
    collect(99)
    game['loadRequestedArea']({ worldNumber: world, levelNumber: 2, areaNumber: 3, areaPointer: third }, false)
    finishIntermission(game)
    assert.equal(game.attempt.hidden1UpAvailable, false)
    collect(count - 1)
    assert.equal(game.attempt.blockObjects.tryHit(2, 7, 0xc0), 'bumped')
    assert.equal(game.coins, (99 + count) % 100)
    game.attempt.castleFlagTask = 'areaReady'
    assert.equal(game.step()?.eventMusic, Silence)
    const request = game.nextArea
    assert.deepEqual(request, { worldNumber: world, levelNumber: 3, areaNumber: 4, areaPointer: castle })
    game.step()
    assert.equal(game.nextArea, request)
    registerAreaData(sources, castle, Uint8Array.of(0x90, 1, 0xfd), noEnemies)
    game.step()
    assert.equal(game.attempt.hidden1UpAvailable, eligible)
    finishIntermission(game)
    game.attempt.castleEndTask = 'endWorld'
    registerAreaData(sources, next, hiddenBlockArea, noEnemies)
    game.step()
    assert.equal(game.worldNumber, world + 1)
    finishIntermission(game)
    assert.equal(game.attempt['parser'].blockBuffer.getMetatile(0, 6), eligible ? 0x60 : 0)
    assert.equal(game.attempt.hidden1UpAvailable, false)
    assert.equal(game.coins, (99 + count) % 100)
  }
})

test('water bonus room ($00) and day/night cloud bonus areas ($2b/$34) resolve with proper areaType, cloud override, and palettes', () => {
  const waterBonus = getAreaDataAddrs(0x00)
  assert.equal(waterBonus.areaType, AreaType.Water)
  assert.equal(waterBonus.header.foregroundScenery, 1)
  const waterGame = new WorldOneGame(waterBonus)
  waterGame.step()
  assert.notEqual(waterGame.attempt.player.swimFrame, undefined)

  const cloudDay = getAreaDataAddrs(0x2b)
  const cloudNight = getAreaDataAddrs(0x34)
  assert.equal(cloudDay.header.cloudTypeOverride, 1)
  assert.equal(cloudDay.header.backgroundColorCtrl, 0)
  assert.equal(cloudNight.header.cloudTypeOverride, 1)
  assert.equal(cloudNight.header.backgroundColorCtrl, 6)
})

test('HalfwayPageNybbles resolves halfway pages across all 8 worlds and replays AlterAreaAttributes for 3-1, 6-1, and 7-1', () => {
  for (let world = 0; world < 8; world++) {
    for (let level = 0; level < 4; level++) {
      const packed = HalfwayPageNybbles[world * 2 + (level >> 1)]
      const page = (level & 1) === 0 ? packed >> 4 : packed & 0x0f
      assert.ok(page >= 0 && page <= 15)
    }
  }
  for (const [world, expectedBgc] of [[2, 6], [5, 4], [6, 5]] as const) {
    const halfwayPage = HalfwayPageNybbles[world * 2] >> 4
    assert.ok(halfwayPage > 0)
    const area = resolveAreaData(world, 0)
    const parser = createAreaColumnParser(area.objectData, area.header, area.areaType, world, halfwayPage)
    assert.equal(parser.backgroundColorCtrl, expectedBgc)
    parser.parseColumn()
    assert.notEqual(parser.metatileBuffer[5], 0x45)
  }
})
