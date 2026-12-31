import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveAreaData } from '../../src/areaPointer'
import { A_Button, B_Button, Right_Dir } from '../../src/constants/gameConstants'
import { DropPlatform, Goomba, HorizontalMovingPlatform, LargeLiftUp, RedParatroopa, RightMovingPlatform, SmallLiftUp, VerticalMovingPlatform } from '../../src/constants/enemyIds'
import { EnemySystem } from '../../src/enemies'
import { Nametable } from '../../src/nametableModel'
import { decodeTile } from '../../src/chrDecoder'
import { MarioPlayer, PlayerState } from '../../src/player'
import { GroundPaletteData } from '../../src/constants/palettes'
import { resolvePalettes } from '../../src/paletteModel'
import { evaluateSpriteScanlines, normalEnemyEntries } from '../../src/spriteEvaluation'
import { composePlatformTiles, renderPlatformTile } from '../../src/spriteRenderer'
import { WorldOneGame } from '../../src/worldOneGame'
import { VramBuffer1Budget } from '../../src/vramBuffer1Budget'
import { stagedStandingRetry, flatGround } from './helpers'

function jumpspringFixture(): WorldOneGame {
  const base = resolveAreaData(0, 0)
  return new WorldOneGame({
    ...base, header: { ...base.header, terrainControl: 0 },
    objectData: Uint8Array.of(0x68, 0x0b, 0xfd), enemyData: Uint8Array.of(0xff),
  })
}

test('balance lifts link in stream order, move oppositely under a rider, and queue rope tiles', () => {
  for (const hard of [false, true]) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xa4, 0x68, 0x24, 0xff), flatGround(), 0,
      undefined, undefined, undefined, undefined, hard)
    const world = new Nametable(64)
    enemies.step(50, 0)
    const [partner, driver] = enemies.balanceLifts
    const offset = hard ? 8 : 0
    const player = new MarioPlayer(356 + offset, 94)
    player.state = PlayerState.Falling
    for (let i = 0; i < 11; i++) {
      enemies.uploadPlatformRopes(world)
      enemies.step(130, 0, player)
      if (i === 0) {
        assert.equal(world.getTile(46, 15), 0)
        assert.deepEqual(enemies.sprites.map(s => [s.x, s.y, s.platformTiles]),
          [[190 + offset, 126, hard ? 4 : 6], [222 + offset, 126, hard ? 4 : 6]])
      }
    }
    assert.deepEqual([partner.y, driver.y, driver.yPositionFraction, player.y], [125, 127, 19, 95])
    assert.deepEqual(enemies.sprites.map(s => s.y), [126, 127])
    assert.equal(player.state, PlayerState.Grounded)
    enemies.uploadPlatformRopes(world)
    assert.deepEqual([world.getTile(46, 15), world.getTile(47, 15)], [0x1a2, 0x1a3])
    assert.deepEqual([world.getTile(42, 16), world.getTile(43, 16)], [0x124, 0x124])
  }
})

test('a full buffer skips a moving balance lift’s rope writes without stopping it', () => {
  for (const offset of [31, 32]) {
    const budget = new VramBuffer1Budget()
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xa4, 0x68, 0x24, 0xff), flatGround(), 0,
      undefined, undefined, undefined, undefined, false, false, undefined, undefined, budget)
    const world = new Nametable(64)
    enemies.step(50, 0)
    const player = new MarioPlayer(356, 94)
    player.state = PlayerState.Falling
    budget.offset = offset
    enemies.step(130, 0, player)
    enemies.uploadPlatformRopes(world)
    assert.equal(player.state, PlayerState.Grounded)
    assert.notEqual(enemies.balanceLifts[1].yMoveForce, 0)
    assert.deepEqual([world.getTile(46, 15), world.getTile(47, 15)],
      offset === 31 ? [0x1a2, 0x1a3] : [0, 0])
  }
})

test('the other lift clamps at the top without a rider, but a rider on the opposite lift drops the pair', () => {
  for (const keepRiding of [false, true]) {
    const enemies = new EnemySystem(Uint8Array.of(0x43, 0xa4, 0x68, 0x24, 0xff), flatGround())
    enemies.step(50, 0)
    const [partner, driver] = enemies.balanceLifts
    const rider = new MarioPlayer(356, 94)
    for (let i = 0; i < 11; i++) enemies.step(130, 0, rider)
    assert.deepEqual([partner.y, driver.y], [45, 127])
    enemies.step(130, 0, keepRiding ? rider : undefined)
    assert.equal(driver.falling, keepRiding)
    if (!keepRiding) {
      assert.deepEqual([partner.y, driver.y, driver.yMoveForce, enemies.score], [47, 127, 0, 0])
      continue
    }
    assert.equal(enemies.score, 0)
    for (let i = 0; i < 4; i++) enemies.step(130, 0, rider)
    assert.equal(enemies.score, 0)
    enemies.step(130, 0, rider)
    assert.deepEqual([enemies.score, partner.y, driver.y, rider.y], [1000, 46, 128, 96])
  }
})

test('a drop platform moves only under a rider and resumes from its retained fractions', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xa9, 0xff), flatGround())
  enemies.step(50, 0)
  const [platform] = enemies.dropPlatforms
  const state = () => [platform.y, platform.ySpeed, platform.yMoveForce, platform.yPositionFraction]
  assert.equal(platform.x, 320)
  for (let i = 0; i < 12; i++) enemies.step(100, 0)
  assert.deepEqual(state(), [128, 0, 0, 0])
  assert.deepEqual(enemies.sprites, [{ x: 220, y: 128, flipH: false, platformTiles: 6 }])

  const player = new MarioPlayer(324, 96)
  player.state = PlayerState.Falling
  player.ySpeed = 2
  for (const expected of [
    [128, 0, 127, 0], [128, 0, 254, 127], [129, 1, 125, 125], [130, 1, 252, 250], [132, 2, 123, 246],
  ]) {
    enemies.step(100, 0, player)
    assert.deepEqual(state(), expected)
    assert.deepEqual([player.y, player.ySpeed, player.state, enemies.sprites[0].y],
      [expected[0] - 32, 0, PlayerState.Grounded, expected[0]])
  }
  player.x = 400
  for (let i = 0; i < 12; i++) enemies.step(100, 0, player)
  assert.deepEqual(state(), [132, 2, 123, 246])

  const frozen = new MarioPlayer(324, 100)
  frozen.growFromMushroom()
  enemies.step(100, 0, frozen)
  assert.deepEqual(state(), [132, 2, 123, 246])
  player.x = 324
  enemies.step(100, 0, player)
  assert.deepEqual(state(), [135, 2, 0, 113])
  assert.equal(player.y, 103)
  enemies.step(100, 0, player)
  assert.equal(platform.y, 137)
})

test('a rightward platform starts on landing, carries on the next tick, and keeps moving after Mario jumps off', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, header: { ...base.header, terrainControl: 0 }, objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x48, 0xaa, 0xff),
  })
  const { attempt } = game
  const { player, enemies } = attempt
  attempt.scrollX = 50
  player.x = 90
  game.step()
  const [platform] = enemies.rightwardPlatforms
  attempt.scrollX = 100
  for (let i = 0; i < 12; i++) game.step()
  assert.deepEqual([platform.x, platform.y, platform.xSpeed], [320, 128, 0])

  Object.assign(player, { x: 324, y: 94, ySpeed: 2, state: PlayerState.Falling, xPositionFraction: 0x40 })
  game.step()
  assert.deepEqual([attempt.scrollX, platform.x, platform.xSpeed, player.x, player.y, player.state],
    [100, 320, 16, 324, 96, PlayerState.Grounded])
  game.step()
  assert.deepEqual([attempt.scrollX, platform.x, player.x, enemies.sprites[0].x], [100, 321, 325, 221])
  game.step()
  assert.deepEqual([attempt.scrollX, platform.x, player.x, player.xPositionFraction], [101, 322, 326, 0x40])

  game.step(A_Button)
  assert.deepEqual([attempt.scrollX, platform.x, player.x, player.state], [102, 323, 326, PlayerState.Jumping])
  game.step()
  assert.deepEqual([attempt.scrollX, platform.x, player.x], [102, 324, 326])

  player.growFromMushroom()
  for (let i = 0; i < 12; i++) game.step()
  assert.deepEqual([platform.x, platform.xSpeed, platform.xPositionFraction], [324, 16, 0])
})

test('horizontal platforms retain their record coordinates and use the shared large-platform slots', () => {
  const data = Uint8Array.of(0x48, 0xa8, 0x59, 0x28, 0x6b, 0x68, 0xff)
  const enemies = new EnemySystem(data, flatGround())
  const state = (system: EnemySystem) => system.horizontalPlatforms.map(p =>
    [p.x, p.y, p.primaryCounter, p.secondaryCounter, p.xPositionFraction, p.boundBoxControl])
  enemies.step(0, 0)
  enemies.step(50, 7)
  assert.deepEqual(state(enemies), [])
  enemies.step(50, 0)
  const expected = [[320, 128, 0, 0, 0, 6], [336, 144, 0, 0, 0, 6]]
  assert.deepEqual(state(enemies), expected)
  enemies.step(100, 0)
  assert.equal(enemies.hitByFireball(320, 128, 100, 328), false)
  for (const x of [430, 446, 462]) assert.equal(enemies.spawnPiranhaPlant({ x, y: 160 }), true)
  assert.equal(enemies.spawnPiranhaPlant({ x: 478, y: 160 }), false)
  enemies.step(393, 0)
  assert.deepEqual(enemies.horizontalPlatforms.map(p => p.x), [335])
  assert.equal(enemies.spawnPiranhaPlant({ x: 478, y: 160 }), true)

  const castle = new EnemySystem(data, flatGround(), 0, undefined, 3)
  castle.step(50, 0)
  assert.deepEqual(state(castle), expected.map(p => [...p.slice(0, -1), 5]))
})

test('horizontal platforms accelerate and brake in both directions and return to their starting fraction', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x08, 0xa8, 0xff), flatGround())
  enemies.step(0, 0)
  const [platform] = enemies.horizontalPlatforms
  let frame = 1
  for (const [target, expected] of [
    [3, [256, 0, 0, 0]],
    [4, [255, 240, 0, 1]],
    [59, [229, 192, 0, 14]],
    [60, [228, 224, 1, 14]],
    [64, [225, 112, 1, 13]],
    [120, [203, 128, 2, 0]],
    [124, [203, 144, 2, 1]],
    [180, [230, 160, 3, 14]],
    [240, [256, 0, 4, 0]],
    [244, [255, 240, 4, 1]],
  ] as const) {
    while (frame < target) {
      enemies.step(0, 0)
      frame++
    }
    assert.deepEqual(
      [platform.x, platform.xPositionFraction, platform.primaryCounter, platform.secondaryCounter], expected, `frame ${target}`,
    )
  }
  assert.equal(platform.y, 128)
})

test('horizontal platform draws at the updated viewport edge and holds that X during a freeze', () => {
  const blocks = flatGround()
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xa8, 0xff), blocks)
  const player = new MarioPlayer(80, 176)
  enemies.step(50, 0, player)
  const [platform] = enemies.horizontalPlatforms
  const state = () => [platform.x, platform.xPositionFraction, platform.primaryCounter, platform.secondaryCounter]
  for (let frame = 2; frame <= 3; frame++) enemies.step(64, 0, player, true)
  assert.deepEqual(enemies.sprites, [])
  enemies.step(64, 0, player, true)
  assert.deepEqual(state(), [319, 240, 0, 1])
  const sprite = { x: 255, y: 128, flipH: false, platformTiles: 6 }
  assert.deepEqual(enemies.sprites, [sprite])
  player.growFromMushroom()
  for (let frame = 5; frame <= 63; frame++) {
    enemies.step(64, 0, player, true)
    player.step(blocks)
  }
  assert.deepEqual(state(), [319, 240, 0, 1])
  assert.deepEqual(enemies.sprites, [sprite])
  enemies.step(64, 0, player, true)
  assert.deepEqual(state(), [319, 208, 0, 2])
})

test('Mario rides a horizontal platform through its turn and the camera consumes carry one tick later', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, header: { ...base.header, terrainControl: 0 }, objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x48, 0xa8, 0xff),
  })
  const attempt = game.attempt
  const { player, enemies } = attempt
  attempt.scrollX = 50
  player.x = 90
  game.step()
  const [platform] = enemies.horizontalPlatforms
  attempt.scrollX = 100
  player.x = 324
  player.xPositionFraction = 0x40
  player.y = 95
  player.ySpeed = 2
  player.state = PlayerState.Falling
  for (let frame = 2; frame <= 129; frame++) {
    game.step()
    assert.deepEqual([player.x - platform.x, player.y, player.state, player.xPositionFraction],
      [4, 96, PlayerState.Grounded, 0x40], `rider at frame ${frame}`)
    assert.equal(attempt.scrollX, 100, `camera at frame ${frame}`)
  }
  assert.deepEqual([platform.x, player.x], [268, 272])

  game.step(A_Button | Right_Dir)
  assert.deepEqual([attempt.scrollX, player.x, player.state], [101, 272, PlayerState.Jumping])
  assert.ok(player.y + 32 < platform.y)
  game.step()
  assert.equal(attempt.scrollX, 101)
})

test('a staged horizontal platform uses initialized patrol edges and carries Mario through the turn', () => {
  const base = resolveAreaData(0, 0)
  const game = stagedStandingRetry({
    ...base, header: { ...base.header, terrainControl: 0 }, objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x48, 0xa8, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  attempt.scrollX = 65
  player.x = 140
  game.step()
  const [platform] = enemies.horizontalPlatforms
  assert.ok(platform)
  attempt.scrollX = 100
  Object.assign(player, { x: 324, xPositionFraction: 0x40, y: 95, ySpeed: 2, state: PlayerState.Falling })
  const checkpoints = new Map([
    [172, [319, 0xf0, 0, 1]], [175, [319, 0xc0, 0, 1]], [224, [296, 0x60, 0, 14]],
    [228, [292, 0xe0, 1, 14]], [284, [267, 0x80, 1, 0]], [288, [267, 0x80, 2, 0]],
    [292, [267, 0x90, 2, 1]], [297, [268, 0, 2, 2]],
  ])
  for (let phase = 172; phase <= 297; phase++) {
    game.step()
    const expected = checkpoints.get(phase)
    if (expected) {
      assert.deepEqual([platform.x, platform.xPositionFraction, platform.primaryCounter, platform.secondaryCounter], expected, `phase ${phase}`)
      assert.equal(enemies.sprites[0].x, platform.x - 100)
    }
    assert.deepEqual([attempt.scrollX, player.x - platform.x, player.y, player.xPositionFraction], [100, 4, 96, 0x40])
  }
  game.step()
  assert.equal(attempt.scrollX, 101)
})

test('horizontal platform carry uses the pre-move box and skips scripted or frozen control', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xa8, 0xff), flatGround())
  enemies.step(50, 0)
  const player = new MarioPlayer(365, 97)
  player.state = PlayerState.Falling
  player.ySpeed = 2
  enemies.step(150, 0, player, true)
  enemies.step(150, 0, player, true)
  assert.equal(player.state, PlayerState.Falling)
  assert.equal(enemies.step(150, 0, player), -1) // Player left edge touches only the pre-move box.
  assert.deepEqual([player.x, player.y, player.state], [364, 96, PlayerState.Grounded])
  assert.equal(enemies.step(150, 0, player, true), 0)
  player.growFromMushroom()
  player.y = 97
  assert.equal(enemies.step(150, 0, player), 0)
  assert.deepEqual([player.x, player.y], [364, 97])
})

test('reused platform slots inherit residual subpixel fractions and aliased slot bytes', () => {
  // Goomba leaves Enemy_X_MoveForce ($0401,x) for a subsequent HorizontalMovingPlatform in slot 0.
  {
    const enemies = new EnemySystem(Uint8Array.of(0x46, 0x80 | Goomba, 0x68, HorizontalMovingPlatform, 0xff), flatGround())
    enemies.step(20, 0)
    const goomba = enemies['slots'][0]
    assert.ok(goomba && 'xPositionFraction' in goomba)
    goomba.xPositionFraction = 0x80
    enemies['eraseSlot'](0)
    enemies.step(65, 0)
    const [platform] = enemies.horizontalPlatforms
    assert.ok(platform)
    assert.equal(platform.xPositionFraction, 0x80)
    enemies.step(65, 0, undefined, false, true, 0, false, 0, 0)
    assert.deepEqual([platform.x, platform.xPositionFraction], [352, 0x70])
  }

  // RedParatroopa writes originY to RedPTroopaOrigXPos ($0401,x = Enemy_X_MoveForce,x).
  {
    const enemies = new EnemySystem(Uint8Array.of(0x43, 0x80 | RedParatroopa, 0x68, HorizontalMovingPlatform, 0xff), flatGround())
    enemies.step(20, 0)
    const [troopa] = enemies.redParatroopas
    assert.ok(troopa)
    assert.equal(troopa.xPositionFraction, 0x38)
    enemies['eraseSlot'](0)
    enemies.step(65, 0)
    assert.equal(enemies.horizontalPlatforms[0]?.xPositionFraction, 0x38)
  }

  // OscillatingPlatform writes topY to YPlatformTopYPos ($0401,x) and PipePlant writes upY to $0417,x.
  {
    const enemies = new EnemySystem(Uint8Array.of(0x46, 0x80 | VerticalMovingPlatform, 0x68, HorizontalMovingPlatform, 0xff), flatGround())
    enemies.step(20, 0)
    assert.equal(enemies.oscillatingPlatforms[0]?.topY, 0x60)
    enemies['eraseSlot'](0)
    enemies.step(65, 0)
    assert.equal(enemies.horizontalPlatforms[0]?.xPositionFraction, 0x60)
  }
  {
    const enemies = new EnemySystem(Uint8Array.of(0x68, 0x80 | LargeLiftUp, 0xff), flatGround())
    assert.ok(enemies.spawnPiranhaPlant({ x: 320, y: 0xa0 }))
    enemies['eraseSlot'](0)
    enemies.step(65, 0)
    assert.equal(enemies.verticalLifts[0]?.yPositionFraction, 0x88)
  }
})

test('jumpspring animation feeds JumpspringAnimCtrl into Player_X_Scroll and pre-BG box drives enemy contact', () => {
  // MovePlayerHorizontally exits with A = JumpspringAnimCtrl while a jumpspring compresses/decompresses.
  const blocks = flatGround()
  blocks.setMetatile(10, 9, 0x67)
  blocks.setMetatile(10, 10, 0x68)
  const player = new MarioPlayer(160, 144)
  player.state = PlayerState.Falling
  player.ySpeed = 2
  const displacements: (number | undefined)[] = []
  player.step(blocks, 0, d => { displacements.push(d); return { minX: 0, maxX: 255 } })
  player.step(blocks, 0, d => { displacements.push(d); return { minX: 0, maxX: 255 } })
  assert.equal(displacements[1], 1)

  // PlayerSubs computes the player bounding box before PlayerBGCollision impedes horizontal movement.
  const wallBlocks = flatGround()
  for (let row = 0; row < 12; row++) wallBlocks.setMetatile(12, row, 0x54)
  const wallPlayer = new MarioPlayer(179, 176, 'big')
  wallPlayer.xSpeed = 0x10
  wallPlayer.step(wallBlocks, Right_Dir)
  // Before PlayerBGCollision, x=179 gives right=193; the right side probe (179+13=192) hits column 12
  // and impedes the player back to x=178 (post-BG right=192), while enemy contact still uses right=193.
  assert.equal(wallPlayer.x, 178)
  assert.equal(wallPlayer.collisionBox.right, 192)
  assert.equal(wallPlayer.overlapsBox({ left: 193, right: 200, top: 184, bottom: 200 }), true)
})

test('balance platform driver uses the previous-frame box for a higher-slot partner and grabFlagpole keeps xSpeedAbsolute', () => {
  // Higher-slot partner (slot 3) has not updated EnemyBoundingBoxCoord yet when slot 0 runs LargePlatformCollision.
  const enemies = new EnemySystem(Uint8Array.of(0x45, 0xa4, 0x88, 0x24, 0xff), flatGround())
  // Pre-occupy slots 0..2 so the first balance platform lands in slot 3, then free slot 0 for its driver.
  for (let i = 0; i < 3; i++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + i * 16, y: 160 }))
  enemies.step(20, 0)
  const [partner] = enemies.balanceLifts
  assert.ok(partner && enemies['slots'][3] === partner)
  enemies['eraseSlot'](0)
  enemies.step(100, 0)
  const driver = enemies.balanceLifts.find(lift => lift !== partner)
  assert.ok(driver && enemies['slots'][0] === driver)
  // Step once at scrollX = 160 so slot 3 records its unclipped screen-relative box [160..208] (world [320..368]).
  enemies.step(160, 0)
  // Next frame scrolls to 163: partner world right is still 368, but its stale screen-relative right (208)
  // projects to 208 + 163 = 371 at the new scroll, keeping a player with left=370 (x=368) grounded for one frame.
  const player = new MarioPlayer(368, partner.y - 32, 'big')
  player.state = PlayerState.Falling
  player.ySpeed = 0
  enemies.step(163, 0, player)
  assert.equal(player.state, PlayerState.Grounded)

  // PutPlayerOnVine zeroes xSpeed and xMoveForce but leaves xSpeedAbsolute intact for mid-air step-off acceleration.
  const blocks = flatGround()
  const runner = new MarioPlayer(40, 176, 'big')
  for (let i = 0; i < 30; i++) runner.step(blocks, Right_Dir | B_Button)
  assert.ok(runner['xSpeedAbsolute'] >= 0x19)
  runner.grabFlagpole(160, 0)
  assert.equal(runner.xSpeed, 0)
  assert.ok(runner['xSpeedAbsolute'] >= 0x19)
})

test('oscillating platforms keep their encoded position and initialize both patrol branches', () => {
  const data = Uint8Array.of(0x46, 0xa5, 0x58, 0x25, 0x6b, 0x65, 0xff)
  const enemies = new EnemySystem(data, flatGround())
  const state = (system: EnemySystem) => system.oscillatingPlatforms.map(p =>
    [p.x, p.y, p.topY, p.centerY, p.ySpeed, p.yMoveForce, p.boundBoxControl])
  enemies.step(0, 0)
  enemies.step(50, 7)
  assert.deepEqual(state(enemies), [])
  enemies.step(50, 0)
  const expected = [[320, 96, 96, 160, 0, 0, 6], [336, 128, 128, 64, 0, 0, 6]]
  assert.deepEqual(state(enemies), expected)
  enemies.step(100, 0)
  assert.equal(enemies.hitByFireball(320, 96, 100, 328), false)
  for (const x of [430, 446, 462]) assert.equal(enemies.spawnPiranhaPlant({ x, y: 160 }), true)
  assert.equal(enemies.spawnPiranhaPlant({ x: 478, y: 160 }), false)
  enemies.step(393, 0)
  assert.deepEqual(enemies.oscillatingPlatforms.map(p => p.x), [336])
  assert.equal(enemies.spawnPiranhaPlant({ x: 478, y: 160 }), true)

  const castle = new EnemySystem(Uint8Array.of(0x4b, 0xa5, 0xff), flatGround(), 0, undefined, 3)
  castle.step(50, 0)
  assert.deepEqual(state(castle), [[320, 176, 80, 112, 0, 0, 5]])
  castle.step(100, 0)
  assert.deepEqual(castle.sprites, [{ x: 220, y: 176, flipH: false, platformTiles: 4 }])
})

test('oscillating platform reverses at center and resumes after returning to its top threshold', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x46, 0xa5, 0xff), flatGround())
  enemies.step(50, 0)
  const [platform] = enemies.oscillatingPlatforms
  let frame = 1
  for (const [target, expected] of [
    [83, [160, 1, 154, 221]],
    [84, [162, 1, 149, 119]],
    [165, [227, 0, 0, 84]],
    [333, [89, 0, 0, 48]],
    [335, [89, 0, 0, 0]],
    [336, [90, 0, 0, 0]],
    [384, [96, 0, 0, 0]],
    [385, [96, 0, 5, 0]],
  ] as const) {
    while (frame < target) {
      enemies.step(100, 0)
      frame++
    }
    assert.deepEqual([platform.y, platform.ySpeed, platform.yMoveForce, platform.yPositionFraction], expected, `frame ${target}`)
  }
  assert.equal(platform.x, 320)
})

test('staged Red Paratroopa and oscillating platform recover their vertical patrol on initialized eighth frames', () => {
  for (const platform of [false, true]) {
    const base = resolveAreaData(0, 0)
    const game = stagedStandingRetry({
      ...base, header: { ...base.header, terrainControl: 0 }, objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(platform ? 0x46 : 0x43, platform ? 0xa5 : 0x8f, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    attempt.scrollX = 65
    player.x = 140
    game.step()
    const [patrol] = platform ? enemies.oscillatingPlatforms : enemies.redParatroopas
    assert.ok(patrol)
    const top = platform ? 96 : 56
    Object.assign(patrol, { y: top - 2, yPositionFraction: 0x80 })
    attempt.scrollX = 100
    if (platform) Object.assign(player, { x: 324, y: top - 35, ySpeed: 2, state: PlayerState.Falling })

    for (let phase = 172; phase <= 185; phase++) {
      const preMoveY = phase <= 176 ? top - 2 : phase <= 184 ? top - 1 : top
      const postMoveY = phase < 176 ? top - 2 : phase < 184 ? top - 1 : top
      game.step()
      assert.deepEqual([patrol.y, patrol.ySpeed, patrol.yMoveForce, patrol.yPositionFraction],
        [postMoveY, 0, phase < 185 ? 0 : platform ? 5 : 3, 0], `phase ${phase}`)
      assert.equal(enemies.sprites[0].y, platform ? postMoveY : preMoveY)
      if (platform) assert.deepEqual([player.x, player.y, player.state], [324, postMoveY - 32, PlayerState.Grounded])
    }
  }
})

test('an upward oscillating platform draws at post-move Y and holds its sprite through a master freeze', () => {
  const blocks = flatGround()
  const enemies = new EnemySystem(Uint8Array.of(0x4b, 0xa5, 0xff), blocks)
  const player = new MarioPlayer(80, 176)
  enemies.step(50, 0, player)
  assert.deepEqual(enemies.sprites, [])
  const [platform] = enemies.oscillatingPlatforms
  const state = () => [platform.y, platform.ySpeed, platform.yMoveForce, platform.yPositionFraction]
  enemies.step(100, 0, player, true)
  enemies.step(100, 0, player, true)
  assert.deepEqual(state(), [175, -1, 246, 251])
  const sprite = { x: 220, y: 175, flipH: false, platformTiles: 6 }
  assert.deepEqual(enemies.sprites, [sprite])
  player.growFromMushroom()
  for (let frame = 0; frame < 59; frame++) {
    enemies.step(100, 0, player, true)
    assert.deepEqual(enemies.sprites, [sprite])
    player.step(blocks)
  }
  assert.deepEqual(state(), [175, -1, 246, 251])
  enemies.step(100, 0, player, true)
  assert.deepEqual(state(), [175, -1, 241, 241])
})

test('an oscillating platform leaving the active Y page does not wrap its sprite or reposition a rider', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xa5, 0xff), flatGround())
  enemies.step(50, 0)
  for (let frame = 2; frame <= 147; frame++) enemies.step(100, 0)
  assert.deepEqual(enemies.sprites, [{ x: 220, y: 0, flipH: false, platformTiles: 6 }])
  const player = new MarioPlayer(324, 160)
  player.state = PlayerState.Falling
  player.ySpeed = 2
  enemies.step(100, 0, player)
  assert.equal(enemies.oscillatingPlatforms[0].y, -1)
  assert.deepEqual(enemies.sprites, [])
  assert.deepEqual([player.y, player.ySpeed, player.state], [160, 2, PlayerState.Falling])
})

test('Mario rides an oscillating platform through a reversal and jumps from it', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, header: { ...base.header, terrainControl: 0 }, objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x46, 0xa5, 0xff),
  })
  const { player, enemies } = game.attempt
  game.attempt.scrollX = 50
  player.x = 90
  game.step()
  const [platform] = enemies.oscillatingPlatforms
  game.attempt.scrollX = 100
  player.x = 324
  player.y = 63
  player.state = PlayerState.Falling
  player.ySpeed = 2
  game.step()
  assert.deepEqual([player.y, player.ySpeed, player.state, player.pose], [64, 0, PlayerState.Grounded, 'standing'])
  for (let frame = 3; frame <= 190; frame++) {
    game.step()
    assert.equal(player.y + 32, platform.y, `riding frame ${frame}`)
    assert.equal(player.state, PlayerState.Grounded)
    if (frame === 165) assert.equal(platform.y, 227)
  }
  assert.ok(platform.y < 227)
  game.step(A_Button)
  assert.equal(player.state, PlayerState.Jumping)
  assert.ok(player.y + 32 < platform.y)
})

test('up and down lifts spawn through normal lookahead with unshifted Y and different motion seeds', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xa6, 0x5b, 0x27, 0x6b, 0x06, 0xff), flatGround())
  enemies.step(0, 0)
  enemies.step(50, 7)
  assert.deepEqual(enemies.verticalLifts, [])
  enemies.step(50, 0)
  const state = () => enemies.verticalLifts.map(({ x, y, ySpeed, yMoveForce, boundBoxControl }) =>
    [x, y, ySpeed, yMoveForce, boundBoxControl])
  assert.deepEqual(state(), [[332, 128, -1, 0x10, 6], [348, 176, 0, 0xf0, 6]])
  assert.equal(enemies.spawnPiranhaPlant({ x: 360, y: 160 }), true)
  assert.equal(enemies.spawnPiranhaPlant({ x: 376, y: 160 }), true)
  assert.equal(enemies.spawnPiranhaPlant({ x: 392, y: 160 }), false)
  enemies.step(100, 0)
  assert.equal(enemies.hitByFireball(332, 128, 100, 200), false)
  enemies.step(405, 0)
  assert.deepEqual(state(), [[348, 177, 0, 0xf0, 6]])
  assert.equal(enemies.spawnPiranhaPlant({ x: 392, y: 160 }), true)
})

test('castle lifts use the narrower box and hard-only lifts are skipped in normal mode', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, areaType: 3, enemyData: Uint8Array.of(0x08, 0xe6, 0x1b, 0x27, 0xff) })
  game.step()
  assert.deepEqual(game.attempt.enemies.verticalLifts.map(({ x, y, boundBoxControl }) => [x, y, boundBoxControl]),
    [[284, 176, 5]])
  game.attempt.enemies.step(50, 0)
  assert.deepEqual(game.attempt.enemies.sprites.map(({ x, y, platformTiles }) => [x, y, platformTiles]), [[234, 176, 4]])
})

test('secondary hard mode shortens supported large platforms and their inclusive landing edges', () => {
  for (const [id, xOffset] of [[0x25, 0], [0x26, 12], [0x27, 12], [0x28, 0], [0x29, 0], [0x2a, 0]]) {
    for (const [hard, playerOffset, lands] of [
      [false, 45, true], [false, 46, false], [true, 29, true], [true, 30, false],
    ] as const) {
      const enemies = new EnemySystem(Uint8Array.of(0x48, 0x80 | id, 0xff), flatGround(), 0,
        undefined, undefined, undefined, undefined, hard)
      enemies.step(50, 0)
      const player = new MarioPlayer(320 + xOffset + playerOffset, 96)
      player.state = PlayerState.Falling
      player.ySpeed = 2
      enemies.step(150, 0, player)
      const [sprite] = enemies.sprites
      assert.equal(sprite.platformTiles, hard ? 4 : 6)
      assert.equal(sprite.x, 170 + xOffset)
      assert.equal(player.state, lands ? PlayerState.Grounded : PlayerState.Falling)
      assert.deepEqual([player.y, player.ySpeed], lands ? [sprite.y - 32, 0] : [96, 2])
    }
  }
})

test('large lifts draw at post-move Y and keep visible segments during a freeze', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xa6, 0xff), flatGround())
  const player = new MarioPlayer(80, 144)
  const sprites = () => enemies.sprites.map(({ x, y, platformTiles }) => [x, y, platformTiles])
  enemies.step(50, 0, player)
  enemies.step(76, 0, player)
  assert.deepEqual(sprites(), [])
  enemies.step(77, 0, player)
  assert.deepEqual(sprites(), [[255, 126, 6]])
  player.growFromMushroom()
  enemies.step(371, 0, player)
  assert.deepEqual(sprites(), [[-39, 126, 6]])
  enemies.step(372, 0, player)
  assert.deepEqual(sprites(), [])
  assert.equal(enemies.verticalLifts.length, 1)
})

test('vertical lifts keep their fractional phase through a freeze and move during scripted control', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xa6, 0x5b, 0x27, 0xff), flatGround())
  const player = new MarioPlayer(80, 144)
  const state = () => enemies.verticalLifts.map(({ y, yPositionFraction }) => [y, yPositionFraction])
  enemies.step(50, 0, player)
  enemies.step(50, 0, player, true)
  assert.deepEqual(state(), [[127, 16], [176, 240]])
  player.growFromMushroom()
  for (let frame = 0; frame < 8; frame++) enemies.step(50, 0, player, true)
  assert.deepEqual(state(), [[127, 16], [176, 240]])

  const resumedPlayer = new MarioPlayer(80, 144)
  for (let frame = 0; frame < 14; frame++) enemies.step(50, 0, resumedPlayer)
  assert.deepEqual(state(), [[113, 240], [190, 16]])
  enemies.step(50, 0, resumedPlayer)
  assert.deepEqual(state(), [[113, 0], [191, 0]])
})

test('vertical lifts wrap the position byte in both directions without leaving their slots', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x40, 0xa6, 0x5b, 0x27, 0xff), flatGround())
  const heights = () => enemies.verticalLifts.map(({ y }) => y)
  const downLift = () => enemies.sprites.find(({ x }) => x === 248)
  enemies.step(50, 0)
  enemies.step(100, 0)
  assert.deepEqual(heights(), [255, 176])
  for (let frame = 1; frame < 85; frame++) enemies.step(100, 0)
  assert.deepEqual(heights(), [176, 255])
  enemies.step(100, 0)
  assert.deepEqual(heights(), [175, 0])
  assert.equal(downLift(), undefined)
  enemies.step(100, 0)
  assert.equal(downLift()?.y, 1)
})

test('Mario lands at the moved lift height, rides in both directions, and can jump or walk off', () => {
  const base = resolveAreaData(0, 0)
  for (const id of [0xa6, 0xa7]) {
    const game = new WorldOneGame({ ...base, enemyData: Uint8Array.of(0x18, id, 0xff) })
    const { player, enemies } = game.attempt
    game.step()
    game.attempt.scrollX = 120
    player.x = 291
    player.y = 94
    player.state = PlayerState.Falling
    player.ySpeed = 2
    player.yMoveForce = 0xa0
    player.yPositionFraction = 0x80
    game.step()
    const firstHeight = id === 0xa6 ? 127 : 128
    assert.deepEqual([player.y, player.state, player.ySpeed, player.yMoveForce, player.yPositionFraction],
      [firstHeight - 32, PlayerState.Grounded, 0, 0, 0x20])
    assert.equal(player.pose, 'standing')
    for (let frame = 2; frame <= 16; frame++) {
      game.step()
      assert.equal(player.y + 32, enemies.verticalLifts[0].y)
      assert.equal(player.state, PlayerState.Grounded)
    }
    if (id === 0xa6) {
      const lastY = player.y
      game.step(A_Button)
      assert.equal(player.state, PlayerState.Jumping)
      assert.ok(player.y < lastY - 1)
    } else {
      for (let frame = 0; frame < 70 && player.state === PlayerState.Grounded; frame++) game.step(Right_Dir)
      assert.equal(player.state, PlayerState.Falling)
      assert.ok(player.x + 3 > enemies.verticalLifts[0].x + 48)
    }
  }
})

test('large lift contacts distinguish top penetration, underside, and both side edges', () => {
  const contact = (x: number, y: number, ySpeed: number, xSpeed = 0, castle = false) => {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xa6, 0xff), flatGround(), 0, undefined, castle ? 3 : 1)
    const player = new MarioPlayer(x, y)
    player.state = PlayerState.Falling
    player.ySpeed = ySpeed
    player.xSpeed = xSpeed
    enemies.step(50, 0, player)
    enemies.step(150, 0, player)
    return player
  }
  assert.equal(contact(344, 101, 2).y, 95)
  assert.equal(contact(344, 102, 2).state, PlayerState.Falling)
  assert.equal(contact(344, 100, -1).state, PlayerState.Falling)
  assert.equal(contact(344, 118, -2).ySpeed, 1)
  assert.equal(contact(344, 117, -2).ySpeed, -2)
  const left = contact(319, 110, 0, 12)
  const rightTouch = contact(377, 110, 0, -12)
  const right = contact(376, 110, 0, -12)
  assert.deepEqual([left.x, left.xSpeed, left.rightBlocked], [318, 0, true])
  assert.deepEqual([rightTouch.x, rightTouch.xSpeed, rightTouch.sideCollisionTimer], [377, -12, 0])
  assert.deepEqual([right.x, right.xSpeed, right.sideCollisionTimer], [377, 0, 16])
  assert.equal(contact(362, 101, 2, 0, true).state, PlayerState.Falling)
  assert.equal(contact(362, 101, 2).state, PlayerState.Grounded)
})

test('a vertical lift does not take control of a frozen or scripted Mario', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xa6, 0xff), flatGround())
  const player = new MarioPlayer(344, 99)
  player.state = PlayerState.Falling
  enemies.step(50, 0, player)
  enemies.step(100, 0, player, true)
  assert.deepEqual([player.y, player.state, enemies.verticalLifts[0].y], [99, PlayerState.Falling, 127])
  player.growFromMushroom()
  enemies.step(100, 0, player)
  assert.deepEqual([player.y, enemies.verticalLifts[0].y], [99, 127])
})

test('small lifts draw both decks before moving and carry Mario on the deck he landed on', () => {
  for (const [id, deckOffset, firstMove, secondMove] of [
    [0xab, 0, -1, -2], [0xab, 128, -1, -2], [0xac, 0, 0, 1], [0xac, 128, 0, 1],
  ]) {
    const enemies = new EnemySystem(Uint8Array.of(0x44, id, 0xff), flatGround())
    enemies.step(50, 0)
    assert.equal(enemies.smallLifts.length, 1)
    const [lift] = enemies.smallLifts
    assert.deepEqual([lift.x, lift.y, lift.boundBoxControl], [332, 64, 4])
    const player = new MarioPlayer(338, 32 + deckOffset)
    player.state = PlayerState.Falling
    player.ySpeed = 2
    const decks = () => enemies.sprites.map(({ x, y, platformTiles }) => [x, y, platformTiles])
    enemies.step(100, 0, player)
    assert.deepEqual(decks(), [[232, 64, 3], [232, 192, 3]])
    assert.deepEqual([player.y, player.ySpeed, player.state], [32 + deckOffset + firstMove, 0, PlayerState.Grounded])
    enemies.step(100, 0, player)
    assert.deepEqual(decks(), [[232, 64 + firstMove, 3], [232, 192 + firstMove, 3]])
    assert.equal(player.y, 32 + deckOffset + secondMove)

    const fraction = lift.yPositionFraction
    player.growFromMushroom()
    player.y++
    enemies.step(100, 0, player)
    assert.deepEqual(decks(), [[232, 64 + secondMove, 3], [232, 192 + secondMove, 3]])
    assert.deepEqual([lift.y, lift.yPositionFraction, player.y],
      [64 + secondMove, fraction, 33 + deckOffset + secondMove])
  }
})

test('small lift collision uses its inclusive 24-pixel box and distinct screen-edge gates', () => {
  for (const [x, scrollX, playerOffset, y, lands] of [
    [231, 101, 21, 32, true], [231, 101, 22, 32, false],
    [232, 100, 6, 37, true], [232, 100, 6, 38, false],
    [239, 93, 6, 32, true], [240, 92, 6, 32, false],
    [-7, 339, 6, 32, true], [-8, 340, 6, 32, false],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x44, 0xab, 0xff), flatGround())
    enemies.step(50, 0)
    const player = new MarioPlayer(332 + playerOffset, y)
    player.state = PlayerState.Falling
    player.ySpeed = 2
    enemies.step(scrollX, 0, player)
    assert.equal(enemies.sprites[0].x, x)
    assert.equal(player.state, lands ? PlayerState.Grounded : PlayerState.Falling, `screen X ${x}, player X offset ${playerOffset}, Y ${y}`)
  }
})

test('small lifts wrap the position byte without drawing the deck hidden at the top', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x40, 0xab, 0xff), flatGround())
  enemies.step(50, 0)
  const player = new MarioPlayer(338, 96)
  player.state = PlayerState.Falling
  player.ySpeed = 2
  enemies.step(100, 0, player)
  assert.deepEqual(enemies.sprites, [{ x: 232, y: 128, flipH: false, platformTiles: 3 }])
  assert.deepEqual([enemies.smallLifts[0].y, player.y], [255, 95])
  enemies.step(100, 0, player)
  assert.deepEqual(enemies.sprites, [{ x: 232, y: 127, flipH: false, platformTiles: 3 }])
  assert.deepEqual([enemies.smallLifts[0].y, player.y], [254, 94])
})

test('a small lift uploads the second OAM deck without compacting the hidden first deck', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x40, 0x80 | SmallLiftUp, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  attempt.scrollX = 65
  player.x = 105
  game.step()
  const [lift] = enemies.smallLifts
  assert.ok(lift)
  attempt.scrollX = 100
  player.x = 140
  const decks = (sprites: typeof attempt.enemySprites) => sprites.map(sprite => [sprite.x, sprite.y, enemies.spriteOamOffset(sprite)])

  game.step()
  assert.deepEqual(attempt.enemySprites, [])
  assert.deepEqual(decks(enemies.sprites), [[232, 128, 0xdc]])
  assert.equal(lift.y, 255)
  lift.y = 64
  game.step()
  assert.deepEqual(decks(attempt.enemySprites), [[232, 128, 0xdc]])
  const [deck] = attempt.enemySprites
  assert.ok(deck.platformTiles !== undefined)
  const tiles = composePlatformTiles(deck.x, deck.y, deck.platformTiles, enemies.spriteOamOffset(deck))
  const crowd = [0x30, 0x48, 0x60].flatMap((offset, i) =>
    normalEnemyEntries(offset, 64 + i * 32, 128, []))
  crowd.push(...normalEnemyEntries(0x78, 255, 108, []))
  const entries = tiles.flatMap(({ oamOffset, y }) => oamOffset === undefined ? [] : [{ oamOffset, y }])
  const admitted = evaluateSpriteScanlines([...crowd, ...entries])
  assert.deepEqual(Array.from(admitted.subarray(0xdc >> 2, 0xe8 >> 2)), [0xff, 0xf0, 0])
  const pixels = new Set<number>()
  const canvas = { fillStyle: '', fillRect(x: number, y: number) { pixels.add(y * 256 + x) } }
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const { x, y, oamOffset } of tiles) {
    assert.ok(oamOffset !== undefined)
    renderPlatformTile(canvas, x, y, palettes, false, admitted[oamOffset >> 2])
  }
  const pattern = decodeTile(0x5b)
  const expected = [[232, 0], [240, 4]].flatMap(([left, firstRow]) =>
    Array.from(pattern).flatMap((color, i) =>
      color && (i >> 3) >= firstRow ? [(128 + (i >> 3)) * 256 + left + (i & 7)] : []))
  assert.deepEqual(pixels, new Set(expected))
  assert.deepEqual(decks(enemies.sprites), [[232, 64, 0x30], [232, 192, 0x3c]])
  game.step()
  assert.deepEqual(decks(attempt.enemySprites), [[232, 64, 0x30], [232, 192, 0x3c]])
})

test('jumpsprings use the sixth slot if needed, survive offscreen right, and release the slot offscreen left', () => {
  const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround())
  for (let i = 0; i < 5; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 320 + 16 * i, y: 160 }), true)
  enemies.spawnJumpspring({ x: 480, y: 160 })
  enemies.step(0, 0)
  const spring = () => enemies.sprites.find(sprite => sprite.jumpspringFrame !== undefined)
  assert.equal(spring(), undefined)
  assert.equal(enemies.pipePlants.length, 5)
  enemies.step(250, 0)
  assert.deepEqual(spring(), { x: 230, y: 160, flipH: false, jumpspringFrame: 0 })
  enemies.step(553, 0)
  enemies.step(250, 0)
  assert.equal(spring(), undefined)
})

test('a parsed jumpspring compresses for twelve ticks and only a fresh late A press boosts its launch', () => {
  for (const [presses, launchSpeed, footY] of [
    [[], -7, 128], [[2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], -7, 128],
    [[4, 5, 7], -12, 128], [[13], -12, 144],
  ] as const) {
    const game = jumpspringFixture()
    const { enemies, player } = game.attempt
    // Land on the lower metatile from the side without putting Mario's head under the upper one.
    const x = footY === 144 ? 108 : 98
    player.x = x
    game.step()
    assert.deepEqual(enemies.sprites, [{ x: 96, y: 160, flipH: false, jumpspringFrame: 0 }])
    player.y = footY - 2
    player.state = PlayerState.Falling
    player.ySpeed = 2
    const pressed = new Set<number>(presses)
    const positions = [2, 4, 6, 8, 10, 12, 14, 16, 14, 12, 10, 8, 6]
    for (let frame = 1; frame <= positions.length; frame++) {
      const cues = game.step((pressed.has(frame) ? A_Button : 0) | (frame > 1 ? Right_Dir : 0))
      const art = frame <= 4 || (frame >= 9 && frame <= 12) ? [168, 1]
        : frame <= 8 ? [176, 2] : [160, 0]
      assert.deepEqual(enemies.sprites.map(s => [s.y, s.jumpspringFrame]), [art], `sprite on tick ${frame}`)
      assert.deepEqual([player.x, player.y, player.ySpeed], [
        x, footY + positions[frame - 1], frame === 13 ? launchSpeed : 0,
      ], `player on tick ${frame}`)
      assert.equal(cues?.squareOne, undefined, 'spring does not play the normal jump cue')
    }
    game.step()
    assert.deepEqual([player.y, player.state], [footY + 6, PlayerState.Falling])
    game.step()
    assert.equal(player.y, footY + 6 + launchSpeed)
  }
})

test('the first spring landing resets the stomp chain, but continued compression does not', () => {
  const game = jumpspringFixture()
  const { player } = game.attempt
  game.step()
  Object.assign(player, { x: 98, y: 126, ySpeed: 2, state: PlayerState.Falling, stompChain: 1 })
  game.step()
  assert.deepEqual([player.state, player.y, player.stompChain], [PlayerState.Grounded, 130, 0])

  player.stompChain = 1
  game.step()
  assert.deepEqual([player.state, player.y, player.stompChain], [PlayerState.Grounded, 132, 1])
})

test('a master freeze holds the spring pose, rider, and compression timer', () => {
  const game = jumpspringFixture()
  const { enemies, player } = game.attempt
  player.x = 98
  player.y = 126
  player.state = PlayerState.Falling
  player.ySpeed = 2
  for (let frame = 1; frame <= 6; frame++) game.step()
  player.growFromMushroom()
  const heldSprite = enemies.sprites.find(sprite => sprite.jumpspringFrame !== undefined)
  assert.equal(heldSprite?.jumpspringFrame, 2)
  for (let frame = 0; frame < 64 && player.isFrozen; frame++) {
    game.step(A_Button)
    assert.equal(player.y, 140)
    assert.deepEqual(enemies.sprites, [heldSprite])
  }
  assert.equal(player.isFrozen, false)
  for (let frame = 7; frame <= 13; frame++) {
    game.step(A_Button)
    assert.equal(enemies.sprites[0].jumpspringFrame, frame <= 8 ? 2 : frame <= 12 ? 1 : 0)
  }
  assert.deepEqual([player.y, player.ySpeed], [134, -7])
})

test('DropPlatform pauses when Mario jumps off and RightMovingPlatform keeps gliding rightward across page boundaries', () => {
  const dropGame = new WorldOneGame({
    ...resolveAreaData(0, 0),
    objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x48, 0x80 | DropPlatform, 0xff),
  })
  dropGame.attempt.scrollX = 50
  dropGame.step()
  dropGame.attempt.scrollX = 100
  const drop = dropGame.attempt.enemies.dropPlatforms[0]
  assert.ok(drop)
  // Stand on the drop platform to make it descend, then jump off and confirm it holds Y.
  dropGame.attempt.player.x = drop.x + 8
  dropGame.attempt.player.y = drop.y - 32
  dropGame.attempt.player.state = PlayerState.Falling
  dropGame.attempt.player.ySpeed = 2
  for (let tick = 0; tick < 6; tick++) dropGame.step()
  const descendedY = drop.y
  assert.ok(descendedY > 128)
  dropGame.attempt.player.y = 40 // move Mario off platform
  dropGame.attempt.player.ySpeed = -3
  dropGame.step()
  assert.equal(drop.y, descendedY)

  const rightGame = new WorldOneGame({
    ...resolveAreaData(0, 0),
    objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x48, 0x80 | RightMovingPlatform, 0xff),
  })
  rightGame.attempt.scrollX = 50
  rightGame.step()
  rightGame.attempt.scrollX = 100
  const rightPlat = rightGame.attempt.enemies.rightwardPlatforms[0]
  assert.ok(rightPlat)
  const startX = rightPlat.x
  rightGame.attempt.player.x = rightPlat.x + 8
  rightGame.attempt.player.y = rightPlat.y - 32
  rightGame.attempt.player.state = PlayerState.Falling
  rightGame.attempt.player.ySpeed = 2
  rightGame.step()
  // Even after Mario jumps off, the rightward platform keeps advancing smoothly.
  rightGame.attempt.player.y = 40
  for (let tick = 0; tick < 40; tick++) rightGame.step()
  assert.ok(rightPlat.x > startX + 20)
})
