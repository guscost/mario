import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AirBubbles } from '../../src/airBubbles'
import { AreaType, createAreaColumnParser, parseArea } from '../../src/areaParser'
import { getAreaDataAddrs, registerAreaData, resolveAreaData } from '../../src/areaPointer'
import { BlockBuffer, VINE_METATILE } from '../../src/blockBuffer'
import { BlockObjects } from '../../src/blockObjects'
import { Sfx_CoinGrab, Sfx_EnemyStomp, Sfx_Fireball, Sfx_PipeDown_Injury, Sfx_PowerUpGrab, Sfx_SmallJump } from '../../src/constants/bitmasks'
import { DeathMusic, GameOverMusic, GroundMusic, Silence, TimeRunningOutMusic } from '../../src/constants/bitmasks'
import { A_Button, B_Button, Down_Dir, Left_Dir, Right_Dir, Select_Button, Start_Button, Up_Dir } from '../../src/constants/gameConstants'
import { BBill_CCheep_Frenzy, FirstShortFirebar } from '../../src/constants/enemyIds'
import { NTSC_FRAME_RATE } from '../../src/constants/gameTimers'
import { EnemySystem } from '../../src/enemies'
import { FireballSystem } from '../../src/fireballs'
import { resolveMetatileByte } from '../../src/metatileResolver'
import { Nametable } from '../../src/nametableModel'
import { decodeTile } from '../../src/chrDecoder'
import { MarioPlayer, PlayerState } from '../../src/player'
import { GroundPaletteData, WaterPaletteData } from '../../src/constants/palettes'
import { paletteColorToRGB, resolvePalettes } from '../../src/paletteModel'
import { evaluateSpriteScanlines, normalEnemyEntries } from '../../src/spriteEvaluation'
import { renderAirBubble, renderBigMario, renderSmallMario, renderSwimmingMario } from '../../src/spriteRenderer'
import { GameAudio } from '../../src/gameAudio'
import { DASH_TILE, gameTextTile, SPACE_TILE, writeWarpZone } from '../../src/gameText'
import { imposeGravity, moveHorizontalPatrol, moveObjectHorizontally, moveObjectVertically, moveVerticalPatrol, signedByte } from '../../src/objectMotion'
import { advanceRandomRegister, createRandomRegister } from '../../src/randomRegister'
import { WorldOneGame } from '../../src/worldOneGame'
import { finishIntermission, stagedStandingRetry, flatGround, recordAudioSources } from './helpers'

function whirlpoolFixture(record = 0x2c, attribute = 0x82): WorldOneGame {
  const sources = { areaData: [], enemyData: [] }
  registerAreaData(sources, 1, Uint8Array.of(0xd0, 1, record, attribute, 0xfd), Uint8Array.of(0xff))
  return new WorldOneGame(getAreaDataAddrs(1, sources), sources)
}

test('Mario lands on the canopy, walks off the tree edge, and falls through the trunk', () => {
  const { header, areaType } = resolveAreaData(0, 0)
  const parser = createAreaColumnParser(Uint8Array.of(0x46, 0x13, 0xfd),
    { ...header, terrainControl: 0, backgroundScenery: 0 }, areaType, 0)
  for (let column = 0; column < 10; column++) {
    parser.parseColumn()
    parser.incrementColumn()
  }
  const player = new MarioPlayer(70, 90)
  player.state = PlayerState.Falling
  player.ySpeed = 2
  for (let frame = 0; frame < 8 && player.state !== PlayerState.Grounded; frame++) player.step(parser.blockBuffer)
  assert.deepEqual([player.y, player.state], [96, PlayerState.Grounded])
  for (let frame = 0; frame < 80 && player.state === PlayerState.Grounded; frame++) player.step(parser.blockBuffer, Right_Dir)
  assert.equal(player.state, PlayerState.Falling)
  assert.ok(player.x + 3 >= 128)

  const below = new MarioPlayer(86, 108)
  below.state = PlayerState.Falling
  below.ySpeed = 2
  for (let frame = 0; frame < 8; frame++) below.step(parser.blockBuffer)
  assert.ok(below.y > 112)
  assert.equal(below.state, PlayerState.Falling)
})

test('a ledge fall uses the current walk frame and advances it only after drawing the landing tick', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0x46, 0x13, 0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { player } = game.attempt
  player.x = 108
  player.y = 96
  for (let tick = 1; tick <= 29; tick++) game.step(Right_Dir)
  assert.deepEqual([player.x, player.y, player.state, player.pose], [124, 96, PlayerState.Grounded, 'walk2'])

  for (let tick = 30; tick <= 62; tick++) {
    game.step(Right_Dir)
    assert.equal(player.state, PlayerState.Falling, `tick ${tick}`)
    assert.equal(player.pose, 'walk3', `tick ${tick}`)
  }
  game.step(Right_Dir)
  assert.deepEqual([player.y, player.state, player.pose], [176, PlayerState.Grounded, 'walk3'])
  game.step(Right_Dir)
  assert.equal(player.pose, 'walk1')
})

test('holding A extends the standing jump, but holding it through landing does not jump again', () => {
  const blocks = new BlockBuffer()
  const ground = new Uint8Array(13)
  ground[11] = 0x54
  blocks.writeColumn(2, ground)

  const simulateJump = (held: (frame: number) => boolean) => {
    const player = new MarioPlayer(0x28, 0xb0)
    let apexY = player.y
    let landingFrame = 0
    for (let frame = 1; frame <= 64; frame++) {
      player.step(blocks, held(frame) ? A_Button : 0)
      apexY = Math.min(apexY, player.y)
      if (player.state === PlayerState.Grounded && landingFrame === 0) landingFrame = frame
    }
    return { apexY, landingFrame, y: player.y, state: player.state }
  }

  assert.deepEqual(simulateJump(() => true), { apexY: 110, landingFrame: 53, y: 176, state: PlayerState.Grounded })
  assert.deepEqual(simulateJump(frame => frame === 1), { apexY: 152, landingFrame: 21, y: 176, state: PlayerState.Grounded })
  assert.deepEqual(simulateJump(frame => frame !== 2), { apexY: 152, landingFrame: 21, y: 176, state: PlayerState.Grounded })
})

test('underwater strokes require a new press, reuse the active stroke window, and respect the surface', () => {
  const blocks = new BlockBuffer()
  const player = new MarioPlayer(64, 112, 'small', true)
  player.step(blocks)
  player.step(blocks, A_Button)
  assert.deepEqual([player.y, player.ySpeed, player.yMoveForce, player.yPositionFraction], [110, -2, 0x8d, 0x80])
  assert.equal(player.takeSquareOneCue(), Sfx_EnemyStomp)
  player.step(blocks, A_Button)
  assert.deepEqual([player.y, player.yMoveForce, player.takeSquareOneCue()], [109, 0x9a, undefined])
  player.step(blocks)
  assert.equal(player.yMoveForce, 0xa4)
  player.step(blocks, A_Button)
  assert.deepEqual([player.ySpeed, player.yMoveForce, player.takeSquareOneCue()], [-2, 0x8d, Sfx_EnemyStomp])

  for (let i = 0; i < 32; i++) player.step(blocks)
  player.ySpeed = -1
  player.step(blocks, A_Button)
  assert.equal(player.takeSquareOneCue(), undefined)
  player.step(blocks)
  player.ySpeed = 0
  player.step(blocks, A_Button)
  assert.equal(player.takeSquareOneCue(), Sfx_EnemyStomp)

  const surface = new MarioPlayer(64, 0x13, 'small', true)
  surface.step(blocks, A_Button)
  assert.deepEqual([surface.y, surface.ySpeed, surface.yMoveForce, surface.takeSquareOneCue()], [0x13, 0, 0x98, Sfx_EnemyStomp])
})

test('holding or releasing A changes swim force at Y=$14 before the surface override takes over', () => {
  for (const held of [true, false]) {
    const player = new MarioPlayer(64, 0x16, 'small', true)
    const blocks = flatGround()
    const step = (buttons: number) => {
      player.step(blocks, buttons)
      return [player.y, player.ySpeed, player.yMoveForce, player.yPositionFraction]
    }
    assert.deepEqual(step(A_Button), [0x14, -2, 0x8d, 0x80])
    assert.equal(player.takeSquareOneCue(), Sfx_EnemyStomp)
    const buttons = held ? A_Button : 0
    assert.deepEqual(step(buttons), [0x13, -2, held ? 0x9a : 0x97, 0x0d])
    assert.deepEqual(step(buttons), [0x11, -2, held ? 0xb2 : 0xaf, held ? 0xa7 : 0xa4])
    for (let tick = 4; tick < 16; tick++) player.step(blocks, buttons)
    assert.deepEqual(step(buttons), held ? [8, -1, 0xea, 0x01] : [7, -1, 0xe7, 0xd7])
    assert.equal(player.takeSquareOneCue(), undefined)
  }
})

test('water areas cap seabed walking even with B and preserve horizontal drift while swimming', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, areaType: 0, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
  const { player } = game.attempt
  const blocks = flatGround()
  for (let i = 0; i < 60; i++) player.step(blocks, Right_Dir | B_Button)
  assert.deepEqual([player.xSpeed, player.y, player.state], [0x10, 176, PlayerState.Grounded])
  player.step(blocks, A_Button | Left_Dir)
  assert.equal(player.facingLeft, true)
  assert.ok(player.xSpeed > 0)
  const speed = player.xSpeed
  const x = player.x
  for (let i = 0; i < 6; i++) player.step(blocks)
  assert.equal(player.xSpeed, speed)
  assert.ok(player.x > x)
})

test('swimming skid clears speed and move force below $0b, before applying directional friction', () => {
  for (const [speed, buttons, expected] of [
    [0x0a, Left_Dir, [64, -1, 0x68, 0xe0, true, false]],
    [0x0b, Left_Dir, [65, 10, 0xf8, 0x90, true, true]],
    [0x0a, B_Button, [64, 0, 0, 0xf0, false, true]],
    [0x0a, A_Button, [65, 10, 0x90, 0x90, false, true]],
    [0x0a, 0, [65, 10, 0x90, 0x90, false, true]],
  ] as const) {
    const player = new MarioPlayer(64, 112, 'small', true)
    player.state = PlayerState.Jumping
    player['movingDirection'] = Right_Dir
    player.xSpeed = player['xSpeedAbsolute'] = speed
    player['xMoveForce'] = 0x90
    player.xPositionFraction = 0xf0
    player.step(flatGround(), buttons)
    assert.deepEqual([
      player.x, player.xSpeed, player['xMoveForce'], player.xPositionFraction, player.facingLeft, player.movingRight,
    ], expected, `speed=${speed}, buttons=${buttons}`)
  }
})

test('underwater fireball input uses the pre-move Y gate and clears a held B latch outside it', () => {
  const base = resolveAreaData(0, 0)
  for (const [y, speed, wasHeld] of [[0xd0, -1, false], [0xd0, -1, true], [-1, 1, false], [0xcf, 1, false]] as const) {
    const game = new WorldOneGame({
      ...base, header: { ...base.header, terrainControl: 0 }, areaType: AreaType.Water,
      objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
    })
    const { player, fireballs } = game.attempt
    player.growFromMushroom()
    for (let tick = 0; tick < 59; tick++) game.step()
    player.applyGrowthPowerUp()
    for (let tick = 0; tick < 63; tick++) game.step()
    if (wasHeld) assert.equal(game.step(B_Button)?.squareOne, Sfx_Fireball)
    player.y = y
    player.ySpeed = speed
    player.yMoveForce = player.yPositionFraction = 0
    player.state = PlayerState.Jumping

    const allowed = y === 0xcf
    const cue = game.step(B_Button)?.squareOne
    assert.equal(player.y, y + speed)
    assert.equal(cue, allowed ? Sfx_Fireball : undefined, `B sampled at Y=${y}`)
    assert.equal(fireballs.sprites.length, Number(wasHeld || allowed))
    if (allowed) {
      assert.equal(fireballs.sprites[0].y, 0xd4)
    } else {
      assert.equal(game.step(B_Button)?.squareOne, Sfx_Fireball, `held B on reentry from Y=${y}`)
      assert.equal(fireballs.sprites.length, wasHeld ? 2 : 1)
    }
  }
})

test('underwater fireball launches preserve the NES speed for both direction bits', () => {
  const base = resolveAreaData(0, 0)
  for (const [directions, expectedX, speed, fraction] of [
    [Right_Dir, [104, 108, 112], 0x40, 0],
    [Left_Dir, [95, 91, 87], -0x40, 0],
    [Left_Dir | Right_Dir, [92, 84, 77], -122, 0x20],
  ] as const) {
    const game = new WorldOneGame({
      ...base, header: { ...base.header, terrainControl: 0 }, areaType: AreaType.Water,
      objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
    })
    const { player, fireballs } = game.attempt
    Object.assign(player, {
      x: 96, y: 112, big: true, status: 'fire', state: PlayerState.Jumping,
      facingDirection: Right_Dir, movingDirection: Right_Dir,
    })

    assert.equal(game.step(B_Button | directions)?.squareOne, Sfx_Fireball)
    assert.equal(player['facingDirection'], directions)
    assert.deepEqual(fireballs.sprites.map(({ x, y }) => [x, y]), [[expectedX[0], 116]])
    for (const x of expectedX.slice(1)) {
      game.step()
      assert.deepEqual(fireballs.sprites.map(sprite => sprite.x), [x])
    }
    const [shot] = fireballs['slots']
    assert.deepEqual([shot.xSpeed, shot.xPositionFraction], [speed, fraction])
  }
})

test('Big Mario uses the swimming head offset and cannot bump a brick underwater', () => {
  const blocks = new BlockBuffer()
  const objects = new BlockObjects(blocks, new Nametable(64))
  blocks.setMetatile(4, 1, 0x51)
  const player = new MarioPlayer(64, 0x3e, 'big', true)
  player.step(blocks, A_Button, undefined, objects)
  assert.equal(player.y, 0x3c)
  assert.equal(player.ySpeed, 1)
  assert.equal(blocks.getMetatile(4, 1), 0x51)
  assert.equal(objects.score, 0)
})

test('swim artwork cycles through three poses, finishes its stroke after expiry, and idles on pose zero', () => {
  const blocks = new BlockBuffer()
  const player = new MarioPlayer(64, 144, 'small', true)
  const poses: Array<number | undefined> = []
  const kicks: boolean[] = []
  for (let frame = 1; frame <= 53; frame++) {
    const buttons = frame === 2 ? A_Button : 0
    player.step(blocks, buttons)
    player.updateSwimAnimation(buttons)
    poses.push(player.swimFrame)
    kicks.push(player.swimKickColumn !== undefined)
  }
  assert.deepEqual(poses, [
    0, 0, ...Array(7).fill(1), ...Array(7).fill(2),
    ...Array(7).fill(0), ...Array(7).fill(1), ...Array(7).fill(2), ...Array(16).fill(0),
  ])
  assert.deepEqual(kicks.slice(0, 9), [true, true, true, false, false, false, false, true, true])
})

test('swim animation speeds up with horizontal motion and yields to the seabed and growth poses', () => {
  const blocks = flatGround()
  const player = new MarioPlayer(64, 176, 'big', true)
  const tick = (buttons: number) => {
    player.step(blocks, buttons)
    player.updateSwimAnimation(buttons)
  }
  for (let i = 0; i < 40; i++) tick(Right_Dir)
  assert.equal(player.swimFrame, undefined)
  tick(A_Button | Right_Dir)
  const poses = [player.swimFrame]
  for (let i = 0; i < 8; i++) {
    tick(0)
    poses.push(player.swimFrame)
  }
  assert.deepEqual(poses, [1, 2, 2, 2, 2, 0, 0, 0, 0])
  const small = new MarioPlayer(64, 144, 'small', true)
  small.step(new BlockBuffer(), A_Button)
  small.updateSwimAnimation(A_Button)
  assert.equal(small.swimFrame, 0)
  small.growFromMushroom()
  assert.equal(small.swimFrame, undefined)
})

test('a swim kick uses the right-facing bit and the active artwork phase independently of sprite mirroring', () => {
  const base = resolveAreaData(0, 0)
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  const area = {
    ...base, header: { ...base.header, terrainControl: 0 }, areaType: AreaType.Water,
    objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  }
  for (const [tick, directions, facing, fire, frame, throwRows, feet, staged] of [
    [1, 0, Right_Dir, true, 1, 4, [0x31, 0x0f]],
    [1, Left_Dir, Left_Dir, true, 1, 3, [0x2d, 0x31]],
    [4, 0, Left_Dir, true, 1, 4, [0x0f, 0x0e]],
    [4, Right_Dir, Right_Dir, true, 1, 3, [0x2c, 0x2d]],
    [1, Left_Dir | Right_Dir, Left_Dir | Right_Dir, true, 1, 3, [0x31, 0x2c]],
    [1, Left_Dir, Left_Dir, false, 2, 0, [0x49, 0x48]],
    [1, Left_Dir | Right_Dir, Left_Dir | Right_Dir, false, 2, 0, [0x46, 0x48]],
    [172, 0, Right_Dir, true, 1, 4, [0x0e, 0x0f], true],
    [176, Left_Dir | Right_Dir, Left_Dir | Right_Dir, true, 1, 3, [0x31, 0x2c], true],
  ] as const) {
    const game = staged ? stagedStandingRetry(area) : new WorldOneGame(area)
    const { player } = game.attempt
    for (let elapsed = staged ? 171 : 1; elapsed < tick; elapsed++) game.step()
    Object.assign(player, {
      x: 96, y: 112, big: fire, status: fire ? 'fire' : 'small', state: PlayerState.Jumping,
      facingDirection: Right_Dir, movingDirection: Right_Dir, walkFrame: frame,
    })
    if (directions === 0) player['facingDirection'] = facing

    assert.equal(game.step(directions | (fire ? B_Button : 0))?.squareOne, fire ? Sfx_Fireball : undefined)
    assert.equal(player.throwingRows, throwRows)
    const swimFrame = player.swimFrame
    assert.equal(swimFrame, frame)
    assert.equal(player['facingDirection'], facing)
    const flip = (facing & Left_Dir) !== 0
    assert.equal(player.spriteFlipH, flip)
    const pixels = new Map<number, string>()
    const canvas = {
      fillStyle: '',
      fillRect(x: number, y: number) {
        if (y >= 136) pixels.set(y * 256 + x, this.fillStyle)
      },
    }
    renderSwimmingMario(canvas, 96, 112, palettes, fire, swimFrame, player.swimKickColumn, player.spriteFlipH, 0, player.throwingRows)
    const expected = new Map<number, string>()
    for (const [column, tile] of feet.entries()) {
      const pattern = decodeTile(tile)
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const ink = pattern[y * 8 + (flip ? 7 - x : x)]
          if (ink) expected.set((136 + y) * 256 + 96 + column * 8 + x,
            `rgb(${paletteColorToRGB(palettes.sprite[0][ink]).join(',')})`)
        }
      }
    }
    assert.deepEqual(pixels, expected, `tick=${tick}, facing=${facing}, rows=${throwRows}`)
  }
})

test('synchronous water entrances keep swim kicks on the game frame across the ready tick', () => {
  const base = resolveAreaData(0, 0)
  const area = {
    ...base, areaType: AreaType.Water, header: { ...base.header, playerEntranceCtrl: 1, terrainControl: 0 },
    objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  }
  for (const restart of [false, true]) {
    const game = new WorldOneGame(area)
    if (restart) {
      game.lives = 1
      game.attempt.player.y = 0x500
      for (let tick = 0; tick < 9; tick++) game.step()
      assert.equal(game.screen, 'gameOver')
      game.step(Start_Button)
      assert.equal(game.screen, 'playing')
    }
    const { attempt } = game
    const { player } = attempt
    for (let tick = 1; tick <= 16; tick++) assert.equal(game.step(A_Button)?.squareOne, undefined)
    assert.deepEqual([player.y, attempt.entranceActive, game.hudTime], [48, true, undefined])

    assert.equal(game.step(A_Button)?.squareOne, undefined)
    assert.deepEqual([player.y, player['frame'], attempt.entranceActive, game.hudTime], [48, 16, false, undefined])
    assert.equal(game.step(A_Button)?.squareOne, Sfx_EnemyStomp)
    assert.deepEqual([player.y, player.swimKickColumn, game.hudTime], [46, 0, 400])
    assert.equal(attempt.playerSprite.y, 48)

    for (let tick = 19; tick <= 25; tick++) {
      const { playerDrawY, playerArtwork: { swimFrame, swimKickColumn } } = attempt
      assert.equal(game.step(A_Button)?.squareOne, undefined)
      assert.deepEqual([attempt.playerSprite.y, attempt.playerSprite.artwork.swimFrame,
        attempt.playerSprite.artwork.swimKickColumn], [playerDrawY, swimFrame, swimKickColumn])
      if (tick === 20) assert.deepEqual([player.y, player.swimKickColumn, attempt.playerSprite.artwork.swimKickColumn],
        [43, undefined, 0])
      if (tick === 24) assert.deepEqual([player.y, player.swimKickColumn, attempt.playerSprite.artwork.swimKickColumn],
        [38, 0, undefined])
    }
  }
})

test('the entrance bubble seeds slot zero and normal bubbles allocate higher slots once ready', () => {
  const player = { x: 250, y: 184, facingLeft: false }
  const bubbles = new AirBubbles(() => 1, player)
  assert.deepEqual(bubbles.sprites, [])
  for (let frame = 1; frame <= 97; frame++) {
    if (frame === 2) {
      player.x = 260
      player.facingLeft = true
    }
    if (frame === 34) player.x = 270
    bubbles.step(player, 32, true)
    if (frame === 1) assert.deepEqual(bubbles.sprites, [{ x: 227, y: 190 }])
    if (frame === 23) assert.deepEqual(bubbles.sprites, [{ x: 227, y: 183 }])
    if (frame === 24) assert.deepEqual(bubbles.sprites, [{ x: 228, y: 192 }, { x: 227, y: 183 }])
    if (frame === 56) assert.deepEqual(bubbles.sprites, [{ x: 228, y: 182 }, { x: 238, y: 192 }, { x: 227, y: 173 }])
  }
  assert.deepEqual(bubbles.sprites, [{ x: 228, y: 169 }, { x: 238, y: 179 }, { x: 227, y: 160 }])
})

test('an entrance bubble that retires immediately still sets a four-tick timer after setup', () => {
  const swimmer = { x: 100, y: 24, facingLeft: false }
  const bubbles = new AirBubbles(() => 0, swimmer)
  swimmer.y = 64
  for (let tick = 1; tick <= 4; tick++) {
    bubbles.step(swimmer, 0, true)
    assert.deepEqual(bubbles.sprites, [])
  }
  bubbles.step(swimmer, 0, true)
  assert.deepEqual(bubbles.sprites, [{ x: 109, y: 71 }])
})

test('air bubbles keep rising while the timer is frozen and reuse their fraction after reaching the surface', () => {
  const swimmer = { x: 100, y: 26, facingLeft: true }
  const bubbles = new AirBubbles(() => 1, swimmer)
  bubbles.step(swimmer, 0, true)
  assert.deepEqual(bubbles.sprites, [{ x: 100, y: 32 }])
  for (let i = 0; i < 40; i++) bubbles.step(swimmer, 0, false)
  assert.deepEqual(bubbles.sprites, [])
  for (let i = 0; i < 3; i++) bubbles.step(swimmer, 0, true)
  assert.deepEqual(bubbles.sprites, [])
  bubbles.step(swimmer, 0, true)
  assert.deepEqual(bubbles.sprites, [{ x: 100, y: 34 }])
  for (let i = 0; i < 31; i++) bubbles.step(swimmer, 0, true)
  assert.deepEqual(bubbles.sprites, [])
  bubbles.step(swimmer, 0, true)
  assert.deepEqual(bubbles.sprites, [{ x: 100, y: 34 }])
})

test('water-area bubbles share the seeded random stream', () => {
  const base = resolveAreaData(0, 0)
  const water = new WorldOneGame({ ...base, areaType: 0, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
  const { airBubbles } = water.attempt
  assert.ok(airBubbles)
  assert.equal(new WorldOneGame(base).attempt.airBubbles, undefined)
  water.step()
  assert.deepEqual(airBubbles.sprites, [{ x: 49, y: 182, oamOffset: 0x24 }])
  water.step()
  assert.deepEqual(airBubbles.sprites, [{ x: 49, y: 181, oamOffset: 0x24 }])
})

test('the first underwater retry upload retains the bubble from the entrance setup pass', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, areaType: 0, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
  for (let tick = 0; tick < 42; tick++) game.step()
  game.attempt.player.y = 0x500
  game.step()
  game.step()
  finishIntermission(game)
  const { attempt } = game
  assert.equal(game.visiblePlayfield, 'background')
  assert.deepEqual(attempt.airBubbles?.sprites, [{ x: 49, y: 182, oamOffset: 0x24 }])

  game.step()
  assert.equal(game.visiblePlayfield, 'full')
  assert.deepEqual(attempt.airBubbles?.sprites, [{ x: 49, y: 181, oamOffset: 0x24 }])
  assert.deepEqual(attempt.bubbleSprites, [{ x: 49, y: 182, oamOffset: 0x24 }])

  game.step()
  assert.deepEqual(attempt.airBubbles?.sprites, [{ x: 49, y: 180, oamOffset: 0x24 }])
  assert.deepEqual(attempt.bubbleSprites, [{ x: 49, y: 181, oamOffset: 0x24 }])
})

test('ordinary bubble uploads retain the last surface row and defer a reused slot draw', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, areaType: 0, header: { ...base.header, playerEntranceCtrl: 1 },
    objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  assert.ok(attempt.airBubbles)
  const samples = new Map([
    [1, [undefined, 38]], [2, [38, 37]], [8, [32, undefined]], [9, [undefined, 43]],
    [10, [43, 42]], [21, [32, undefined]], [22, [undefined, undefined]],
    [73, [undefined, 183]], [74, [183, 183]],
  ])
  for (let tick = 1; tick <= 74; tick++) {
    game.step()
    const expected = samples.get(tick)
    if (expected) {
      assert.deepEqual([attempt.bubbleSprites[0]?.y, attempt.airBubbles.sprites[0]?.y], expected, `tick ${tick}`)
    }
  }
})

test('bubble offsets stay with their physical slots across sparse draws and pause', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, areaType: AreaType.Water, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
  const { attempt } = game
  const { airBubbles } = attempt
  assert.ok(airBubbles)
  const slots = airBubbles['slots']
  for (const [index, slot] of slots.entries()) Object.assign(slot, { x: 56 + index * 8, y: 120, fraction: 0 })
  const offsets = (sprites: typeof attempt.bubbleSprites) => sprites.map(sprite => [sprite.x, sprite.oamOffset])

  game.step()
  assert.deepEqual(attempt.bubbleSprites, [])
  assert.deepEqual(offsets(airBubbles.sprites), [[72, 0x7c], [64, 0x78], [56, 0x24]])
  slots[1].x = 0
  game.step()
  assert.deepEqual(offsets(attempt.bubbleSprites), [[72, 0x7c], [64, 0x78], [56, 0x24]])
  assert.deepEqual(offsets(airBubbles.sprites), [[72, 0xc4], [56, 0x24]])

  game.step(Start_Button)
  assert.equal(game.paused, true)
  for (let tick = 0; tick < 44; tick++) game.step()
  assert.deepEqual(offsets(attempt.bubbleSprites), [[72, 0xc4], [56, 0x24]])
  slots[1].x = 64
  game.step(Start_Button)
  assert.equal(game.paused, false)
  assert.deepEqual(offsets(attempt.bubbleSprites), [[72, 0xc4], [56, 0x24]])
  game.step()
  assert.deepEqual(offsets(attempt.bubbleSprites), [[72, 0xfc], [64, 0xf8], [56, 0x24]])
})

test('a late bubble loses its crowded rows without counting a skipped or retired sibling', () => {
  const swimmer = { x: 100, y: 96, facingLeft: true }
  const bubbles = new AirBubbles(() => 1, swimmer)
  const [skipped, visible, retired] = bubbles['slots']
  Object.assign(skipped, { x: 0, y: 101, fraction: 0 })
  Object.assign(visible, { x: 216, y: 101, fraction: 0 })
  Object.assign(retired, { x: 224, y: 32, fraction: 0 })
  bubbles.step(swimmer, 0, true, Uint8Array.of(0x24, 0xf8, 0xfc))
  assert.deepEqual(bubbles.sprites, [{ x: 216, y: 100, oamOffset: 0xf8 }])

  const enemies = [0x30, 0x48, 0x60].flatMap((offset, i) =>
    normalEnemyEntries(offset, 64 + i * 32, 100, []))
  enemies.push(...normalEnemyEntries(0x78, 184, 80, []))
  const admitted = evaluateSpriteScanlines([
    ...enemies, ...bubbles.sprites.flatMap(({ oamOffset, y }) => oamOffset === undefined ? [] : [{ oamOffset, y }]),
  ])
  assert.equal(admitted[0xf8 >> 2], 0xf0)
  const pixels = new Set<number>()
  const canvas = { fillStyle: '', fillRect(x: number, y: number) { pixels.add(y * 256 + x) } }
  const [bubble] = bubbles.sprites
  renderAirBubble(canvas, bubble.x, bubble.y, resolvePalettes(WaterPaletteData, 0x22), admitted[0xf8 >> 2])
  const expected = Array.from(decodeTile(0x74)).flatMap((color, i) =>
    color && i >= 32 ? [(100 + (i >> 3)) * 256 + 216 + (i & 7)] : [])
  assert.ok(expected.length > 0)
  assert.deepEqual(pixels, new Set(expected))
})

test('bubbles and frenzy fish use the same NMI random phase after pause', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, areaType: 0, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
  const { airBubbles, enemies } = game.attempt
  assert.ok(airBubbles)
  for (let tick = 1; tick <= 8; tick++) game.step()
  game.step(Start_Button)
  assert.equal(game.paused, true)
  for (let tick = 10; tick <= 55; tick++) game.step()
  assert.deepEqual(airBubbles.sprites, [{ x: 49, y: 175, oamOffset: 0x24 }])
  assert.deepEqual([...game['randomRegister']], [0x56, 0x9e, 0x33, 0x0f, 0x69, 0x77, 0xa5])

  enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
  game.step(Start_Button)
  assert.equal(game.paused, false)
  assert.deepEqual(game.attempt.bubbleSprites, [{ x: 49, y: 175, oamOffset: 0x24 }])
  assert.deepEqual(airBubbles.sprites, [{ x: 49, y: 183, oamOffset: 0xfc }, { x: 49, y: 175, oamOffset: 0x24 }])
  assert.deepEqual(enemies.swimmingCheepCheeps.map(({ x, y }) => [x, y]), [[287, 88]])
})

test('bubble bit 3 hides origins at or left of X=0 but allows the last screen column', () => {
  const swimmer = { x: 300, y: 160, facingLeft: true }
  const bubbles = new AirBubbles(() => 0, swimmer)
  for (const [tick, [x, playerY, visible]] of ([
    [-8, 160, false], [-7, 160, false], [-1, 160, false], [0, 160, false], [1, 160, true],
    [247, 160, true], [248, 160, true], [255, 160, true], [256, 160, false],
    [1, -1, false], [1, 256, false], [1, 160, true],
  ] as const).entries()) {
    swimmer.y = playerY
    bubbles.step(swimmer, swimmer.x - x, false)
    assert.deepEqual(bubbles.sprites, visible ? [{ x, y: 166 - tick }] : [], `X=${x}, player Y=${playerY}`)
  }
})

test('only empty holes in water register a whirlpool, once per hole with a byte-sized length', () => {
  const { header } = resolveAreaData(0, 0)
  const objects = Uint8Array.of(0x4c, 0x50, 0x2c, 0x82, 0x8c, 0x0e, 0xfd)
  for (const areaType of [0, 1]) {
    const bounds: Array<{ left: number; length: number }> = []
    const parser = createAreaColumnParser(objects, header, areaType, 0, 0, {
      onWhirlpoolParsed: whirlpool => bounds.push(whirlpool),
    })
    for (let i = 0; i < 40; i++) {
      parser.parseColumn()
      parser.incrementColumn()
    }
    assert.deepEqual(bounds, areaType === 0 ? [{ left: 272, length: 64 }, { left: 368, length: 0 }] : [])
  }
})

test('whirlpools pull on inclusive edges after drawing, favor right at center, and respect a right wall', () => {
  for (const [x, expectedX, drawnY, finalY] of [
    [271, 271, 101, 101], [272, 273, 101, 102], [304, 305, 101, 102], [336, 335, 101, 102], [337, 337, 101, 101],
  ] as const) {
    const game = whirlpoolFixture()
    const { attempt } = game
    attempt.scrollX = 100
    Object.assign(attempt.player, { x, y: 100, ySpeed: 1, state: PlayerState.Jumping })
    game.step()
    assert.deepEqual([attempt.player.x, attempt.spriteX, attempt.playerDrawY, attempt.player.y],
      [expectedX, x - 100, drawnY, finalY])
    game.step()
    assert.equal(attempt.player.x, expectedX)
  }

  const game = whirlpoolFixture()
  const { attempt } = game
  attempt.scrollX = 100
  Object.assign(attempt.player, { x: 275, y: 100, ySpeed: 1, state: PlayerState.Jumping })
  attempt['parser'].blockBuffer.setMetatile(18, 5, 0x54)
  game.step()
  assert.deepEqual([attempt.player.x, attempt.player.rightBlocked, attempt.playerDrawY, attempt.player.y], [274, true, 101, 102])

  const shallow = whirlpoolFixture(0x2c, 0x02)
  const { player } = shallow.attempt
  Object.assign(player, { x: 48, y: 100, ySpeed: 1, state: PlayerState.Jumping })
  shallow.step()
  assert.deepEqual([player.x, player.y], [48, 101])
})

test('the next stroke uses whirlpool entry 6 and returns to entry 5 after leaving', () => {
  const game = whirlpoolFixture()
  const { attempt } = game
  const { player } = attempt
  attempt.scrollX = 100
  Object.assign(player, { x: 300, y: 100, state: PlayerState.Jumping })
  game.step()
  assert.equal(game.step(A_Button)?.squareOne, Sfx_EnemyStomp)
  assert.deepEqual([player.y, player.ySpeed, player.yMoveForce, attempt.playerDrawY], [98, -1, 0x14, 99])
  player.x = 340
  game.step()
  assert.equal(game.step(A_Button)?.squareOne, Sfx_EnemyStomp)
  assert.deepEqual([player.ySpeed, player.yMoveForce, player.yPositionFraction], [-2, 0x8d, 0x80])

  player.x = 300
  player.growFromMushroom()
  const before = [player.x, player.y, player.yMoveForce]
  game.step()
  assert.deepEqual([player.x, player.y, player.yMoveForce], before)
})

test('a staged whirlpool nudges on odd initialized frames but pulls vertically on both', () => {
  const game = stagedStandingRetry(whirlpoolFixture().attempt.area)
  const { attempt } = game
  const { player } = attempt
  attempt.scrollX = 100
  Object.assign(player, { x: 300, y: 100, ySpeed: 1, state: PlayerState.Jumping })
  const position = () => [player.x, attempt.spriteX, attempt.playerDrawY, player.y]

  game.step()
  assert.deepEqual(position(), [301, 200, 101, 102])
  game.step()
  assert.deepEqual(position(), [301, 201, 103, 104])
  assert.deepEqual([attempt.backgroundScrollX, attempt.playerSprite.x, attempt.playerSprite.y], [100, 200, 101])

  assert.equal(game.step(A_Button)?.squareOne, Sfx_EnemyStomp)
  assert.deepEqual(position(), [302, 201, 103, 102])
  assert.deepEqual([player.ySpeed, player.yMoveForce], [-1, 0x14])
  assert.deepEqual([attempt.playerSprite.x, attempt.playerSprite.y], [201, 103])
})

test('walking preserves fractional X, skids on reversal, and stops after release', () => {
  const blocks = flatGround()
  const player = new MarioPlayer(40, 176)
  for (let frame = 0; frame < 40; frame++) player.step(blocks, Right_Dir)
  assert.deepEqual([player.x, player.xSpeed], [70, 24])

  player.step(blocks, Left_Dir)
  assert.deepEqual([player.x, player.xSpeed, player.facingLeft, player.pose], [72, 23, true, 'skid'])
  for (let frame = 0; frame < 26; frame++) player.step(blocks, Left_Dir)
  assert.deepEqual([player.x, player.xSpeed], [77, -10])
  for (let frame = 0; frame < 50; frame++) player.step(blocks)
  assert.deepEqual([player.x, player.xSpeed, player.pose], [72, 0, 'standing'])
})

test('holding Left and Right preserves rightward speed but brakes leftward speed as on the NES', () => {
  const blocks = flatGround()
  for (const [initialDirection, afterFour, afterFifty] of [
    [Right_Dir, [49, 16, 236, 64], [117, 24, 140, 0]],
    [Left_Dir, [31, 1, 48, 112], [34, 1, 48, 80]],
  ] as const) {
    const player = new MarioPlayer(40, 176)
    for (let i = 0; i < 14; i++) player.step(blocks, initialDirection | B_Button)
    const movement = () => [player.x, player.xSpeed, player['xMoveForce'], player.xPositionFraction]
    for (let i = 0; i < 4; i++) player.step(blocks, Left_Dir | Right_Dir)
    assert.deepEqual(movement(), afterFour)
    for (let i = 4; i < 50; i++) player.step(blocks, Left_Dir | Right_Dir)
    assert.deepEqual(movement(), afterFifty)
  }
})

test('holding Left and Right in a jump keeps the old facing until ground movement resumes', () => {
  const blocks = flatGround()
  const both = Left_Dir | Right_Dir
  const player = new MarioPlayer(40, 176)
  for (let i = 0; i < 15; i++) player.step(blocks, Left_Dir | B_Button)
  for (let i = 0; i < 23; i++) player.step(blocks, both | A_Button)
  assert.deepEqual([player.x, player.y, player.xSpeed, player.facingBits], [22, 115, 0, Left_Dir])
  for (let i = 0; i < 29; i++) player.step(blocks, both)
  assert.deepEqual([player.x, player.y, player.xSpeed, player.facingBits], [49, 176, 24, both])
})

test('neutral braking can carry across zero when facing against the drift', () => {
  const blocks = flatGround()
  for (const [facing, moving, speed, force, fraction, crossed, stopped] of [
    [Left_Dir, Right_Dir, 1, 0x20, 0, [63, -1, 1, 0xf0, 0xf0, Left_Dir], [63, 0, 0, 0x88, 0xf0, Left_Dir]],
    [Right_Dir, Left_Dir, -1, 0xe0, 0xf0, [65, 1, 1, 0x10, 0, Right_Dir], [65, 0, 0, 0x78, 0, Right_Dir]],
  ] as const) {
    const player = new MarioPlayer(64, 176)
    player['facingDirection'] = facing
    player['movingDirection'] = moving
    player.xSpeed = speed
    player['xSpeedAbsolute'] = 1
    player['xMoveForce'] = force
    player.xPositionFraction = fraction
    const read = () => [player.x, player.xSpeed, player['xSpeedAbsolute'],
      player['xMoveForce'], player.xPositionFraction, player['movingDirection']]
    player.step(blocks)
    assert.deepEqual(read(), crossed)
    player.step(blocks)
    assert.deepEqual(read(), stopped)
    player.step(blocks)
    assert.deepEqual(read(), stopped, 'zero speed preserves both fractions')
  }
})

test('neutral air skips the absolute speed refresh, but neutral ground refreshes it at rest', () => {
  const blocks = flatGround()
  const player = new MarioPlayer(64, 112)
  player.state = PlayerState.Falling
  player['xSpeedAbsolute'] = 0x10
  player['xMoveForce'] = 0x78
  player.xPositionFraction = 0xf0
  player.step(blocks)
  assert.deepEqual([player.xSpeed, player['xSpeedAbsolute'], player['xMoveForce'], player.xPositionFraction], [0, 0x10, 0x78, 0xf0])
  player.y = 176
  player.state = PlayerState.Grounded
  player.step(blocks)
  assert.deepEqual([player.xSpeed, player['xSpeedAbsolute'], player['xMoveForce'], player.xPositionFraction], [0, 0, 0x78, 0xf0])
})

test('ground skid uses sampled directional input before the crouch movement mask', () => {
  const blocks = flatGround()
  const stopped = [64, 0, 0, 0xf0]
  const braking = [65, 9, 0xf8, 0x80]
  for (const [speed, buttons, motion, crouching] of [
    [0x0a, Up_Dir, stopped, false],
    [0x0a, Down_Dir, stopped, true],
    [0x0a, Down_Dir | Left_Dir, stopped, false],
    [0x0a, Down_Dir | Right_Dir, braking, false],
    [0x0a, 0, braking, false],
    [0x0b, Down_Dir, [65, 10, 0xf8, 0x90], true],
  ] as const) {
    const player = new MarioPlayer(64, 176, 'big')
    player['movingDirection'] = Right_Dir
    player.xSpeed = player['xSpeedAbsolute'] = speed
    player['xMoveForce'] = 0x90
    player.xPositionFraction = 0xf0
    player.step(blocks, buttons)
    assert.deepEqual([player.x, player.xSpeed, player['xMoveForce'], player.xPositionFraction],
      motion, `speed=${speed}, buttons=${buttons}`)
    assert.deepEqual([player.state, player.isCrouching, player.facingLeft], [PlayerState.Grounded, crouching, false])
  }
})

test('the viewport clamp handles exact left-edge contact and leaves room for both player columns on the right', () => {
  const base = resolveAreaData(0, 0)
  for (const [x, speed, expectedX, expectedSpeed] of [[1, -0x10, 0, 0], [238, 0x10, 239, 0x10], [239, 0x10, 239, 0]]) {
    const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
    const attempt = game.attempt
    attempt.scrollX = 250
    const { player } = attempt
    player.x = attempt.scrollX + x
    player.y = 112
    player.xSpeed = speed
    player.state = PlayerState.Falling
    game.step()
    assert.deepEqual([attempt.scrollX, attempt.spriteX, player.xSpeed], [250, expectedX, expectedSpeed], `start X=${x}`)
  }
})

test('the ground skid pose lasts through speed $09 even though the movement reset uses $0b', () => {
  const blocks = flatGround()
  const turningPlayer = (speed: number) => {
    const player = new MarioPlayer(64, 176)
    player['movingDirection'] = Right_Dir
    player.xSpeed = player['xSpeedAbsolute'] = speed
    player.xPositionFraction = 0xf0
    const step = (buttons: number) => {
      player.step(blocks, buttons)
      return [player.x, player.xSpeed, player.facingLeft, player.movingRight, player.pose]
    }
    return step
  }

  const drift = turningPlayer(0x0b)
  assert.deepEqual(drift(Left_Dir), [65, 0x0a, true, true, 'skid'])
  assert.deepEqual(drift(0), [66, 0x09, true, true, 'skid'])
  assert.deepEqual(drift(0), [66, 0x08, true, true, 'walk1'])

  const reset = turningPlayer(0x0a)
  assert.deepEqual(reset(Left_Dir), [64, -1, true, false, 'walk1'])
})

test('B raises the speed cap and selects the running jump entry when A is pressed', () => {
  const blocks = flatGround()
  const player = new MarioPlayer(40, 176)
  for (let frame = 0; frame < 50; frame++) player.step(blocks, Right_Dir | B_Button)
  assert.equal(player.xSpeed, 40)
  player.step(blocks, Right_Dir | B_Button | A_Button)
  assert.deepEqual([player.xSpeed, player.y, player.ySpeed, player.yMoveForce], [40, 171, -5, 0x28])

  for (let frame = 0; frame < 5; frame++) player.step(blocks, A_Button)
  assert.equal(player.xSpeed, 40) // no horizontal input while in the air keeps momentum
})

test('dry-land jump force changes at the cached speed thresholds', () => {
  const blocks = flatGround()
  for (const [absolute, speed, riseForce, fallForce] of [
    [0x08, -4, 0x20, 0x70], [0x09, -4, 0x20, 0x70],
    [0x0f, -4, 0x20, 0x70], [0x10, -4, 0x1e, 0x60],
    [0x18, -4, 0x1e, 0x60], [0x19, -5, 0x28, 0x90],
    [0x1b, -5, 0x28, 0x90], [0x1c, -5, 0x28, 0x90],
  ] as const) {
    const player = new MarioPlayer(128, 176)
    player.xSpeed = -absolute
    player['xSpeedAbsolute'] = absolute
    player.step(blocks, A_Button)
    assert.deepEqual([player.y, player.ySpeed, player.yMoveForce], [176 + speed, speed, riseForce], `speed=${absolute}`)
    player.step(blocks)
    assert.deepEqual([player.y, player.yMoveForce], [176 + speed * 2, riseForce + fallForce], `release at speed=${absolute}`)
  }
})

test('a jump immediately after a running wall contact uses the stale running magnitude', () => {
  const blocks = flatGround()
  blocks.setMetatile(4, 10, 0x14)
  for (const wait of [false, true]) {
    const player = new MarioPlayer(49, 176)
    player.xSpeed = player['xSpeedAbsolute'] = 0x27
    player['xMoveForce'] = 0x30
    player['movingDirection'] = Right_Dir
    player.step(blocks, Right_Dir | B_Button)
    assert.deepEqual([player.x, player.xSpeed, player['xSpeedAbsolute'], player.rightBlocked], [50, 0, 0x28, true])
    if (wait) {
      player.step(blocks)
      assert.equal(player['xSpeedAbsolute'], 0)
    }
    player.step(blocks, A_Button)
    assert.deepEqual([player.x, player.xSpeed, player.y, player.ySpeed, player.yMoveForce],
      wait ? [50, 0, 172, -4, 0x20] : [50, 0, 171, -5, 0x28])
  }
})

test('airborne steering selects its cap and friction at cached speed $19 regardless of B or the run timer', () => {
  const blocks = flatGround()
  for (const [direction, before, buttons, runTimer, force, expected] of [
    [Right_Dir, 0x18, Right_Dir | B_Button, 5, 0xff, [66, 0x18, 0x18, 0x97, 0, 4]],
    [Left_Dir, -0x18, Left_Dir | B_Button, 5, 0, [63, -0x18, 0x18, 0x68, 0, 4]],
    [Right_Dir, 0x19, Right_Dir, 0, 0xff, [66, 0x1a, 0x1a, 0xe3, 0x20, 0]],
    [Left_Dir, -0x19, Left_Dir, 0, 0, [62, -0x1a, 0x1a, 0x1c, 0xe0, 0]],
  ] as const) {
    const player = new MarioPlayer(64, 112)
    player.state = PlayerState.Falling
    player.xSpeed = before
    player['xSpeedAbsolute'] = Math.abs(before)
    player['movingDirection'] = player['facingDirection'] = direction
    player['runningTimer'] = runTimer
    player['xMoveForce'] = force
    player.xPositionFraction = 0x80
    player.step(blocks, buttons)
    assert.deepEqual([player.x, player.xSpeed, player['xSpeedAbsolute'],
      player['xMoveForce'], player.xPositionFraction, player['runningTimer']], expected, `speed=${before}`)
  }
})

test('the first airborne steer after a wall stop uses the retained running friction', () => {
  const blocks = flatGround()
  blocks.setMetatile(4, 10, 0x14)
  const player = new MarioPlayer(49, 176)
  player.xSpeed = player['xSpeedAbsolute'] = 0x27
  player['movingDirection'] = Right_Dir
  player['xMoveForce'] = 0x30
  const motion = () => [player.x, player.xSpeed, player['xSpeedAbsolute'], player['xMoveForce'], player.xPositionFraction]

  player.step(blocks, Right_Dir | B_Button)
  player.step(blocks, A_Button)
  assert.deepEqual(motion(), [50, 0, 0x28, 0x14, 0x80])
  player.step(blocks, A_Button | Left_Dir)
  assert.deepEqual(motion(), [50, -1, 1, 0x30, 0x70])
  player.step(blocks, A_Button | Left_Dir)
  assert.deepEqual(motion(), [50, -3, 3, 0x90, 0x40])
})

test('running keeps the cap for nine same-direction ticks after B release', () => {
  const blocks = flatGround()
  for (const [direction, sign, lastRunX, firstWalkX, firstWalkForce] of [
    [Right_Dir, 1, 86, 88, 0xd4], [Left_Dir, -1, 41, 40, 0x2c],
  ] as const) {
    const player = new MarioPlayer(220, 176)
    for (let tick = 0; tick < 50; tick++) player.step(blocks, direction | B_Button)
    assert.equal(player.xSpeed, sign * 0x28)
    player.x = 64
    player.xPositionFraction = player['xMoveForce'] = 0

    for (let tick = 1; tick <= 9; tick++) {
      player.step(blocks, direction)
      assert.equal(player.xSpeed, sign * 0x28, `release tick ${tick}, direction ${direction}`)
    }
    assert.deepEqual([player.x, player.xPositionFraction], [lastRunX, 0x80])
    player.step(blocks, direction)
    assert.deepEqual([player.x, player.xSpeed, player.xPositionFraction, player['xMoveForce']],
      [firstWalkX, sign * 0x18, 0, firstWalkForce])
  }
})

test('B alone does not refresh the running timer while Mario brakes', () => {
  const blocks = flatGround()
  const player = new MarioPlayer(40, 176)
  for (let tick = 0; tick < 50; tick++) player.step(blocks, Right_Dir | B_Button)
  player['xMoveForce'] = 0

  player.step(blocks, B_Button)
  assert.equal(player.xSpeed, 39)
  for (let tick = 2; tick <= 9; tick++) {
    player.step(blocks, Right_Dir)
    assert.equal(player.xSpeed, 40, `tick ${tick} after leaving the run`)
  }
  player.step(blocks, Right_Dir)
  assert.equal(player.xSpeed, 24)
})

test('Start freezes gameplay, rejects presses during the debounce, and resumes the same timer interval', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  for (let frame = 0; frame < 23; frame++) game.step(Right_Dir)
  const { attempt } = game
  const state = () => [attempt.player.x, attempt.player.y, attempt.scrollX, game.time, game.score, game.lives]
  const beforePause = state()
  game.step(Start_Button | Right_Dir)
  assert.equal(game.paused, true)
  assert.deepEqual(state(), beforePause)

  game.step(Right_Dir)
  game.step(Start_Button | Right_Dir)
  for (let frame = 0; frame < 60; frame++) game.step(Start_Button | Right_Dir)
  assert.equal(game.paused, true)
  assert.equal(game.attempt, attempt)
  assert.deepEqual(state(), beforePause)

  game.step(Right_Dir)
  game.step(Start_Button | Right_Dir)
  assert.equal(game.paused, false)
  assert.ok(attempt.player.x > beforePause[0]!)
  assert.equal(game.time, 399)
  game.step(Start_Button)
  assert.equal(game.paused, false)
})

test('pause needs a filtered no-Start sample after the debounce before accepting another press', () => {
  for (const firstPress of [43, 44, 45]) {
    const game = new WorldOneGame(resolveAreaData(0, 0))
    game.step(Start_Button)
    assert.equal(game.paused, true)
    for (let tick = 1; tick <= 45; tick++) {
      game.step(tick < firstPress ? 0 : Start_Button)
      assert.equal(game.paused, firstPress !== 45 || tick < 45, `first press=${firstPress}, tick=${tick}`)
    }
    if (firstPress !== 45) {
      game.step()
      game.step(Start_Button)
      assert.equal(game.paused, false)
    }
  }
})

test('a Select overlap masks Start without advancing the latch, then pause holds the frame byte before wrap', () => {
  const area = { ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0xff) }
  const game = new WorldOneGame(area)
  const uninterrupted = new WorldOneGame(area)
  const { enemies, blockObjects } = game.attempt
  const phase = () => [game['frameCounter'], enemies['frame'], game['intervalControl']]
  for (let tick = 0; tick < 253; tick++) game.step()
  game.step(Select_Button)
  game.step(Select_Button | Start_Button)
  assert.equal(game.paused, false)
  assert.deepEqual(phase(), [255, 255, 18])

  const flower = blockObjects.powerUp
  flower.spawn(104, 144, 'flower')
  assert.ok(flower['item'])
  flower['item'].state = 5
  game.step(Start_Button)
  assert.equal(game.paused, true)
  for (let tick = 1; tick <= 44; tick++) game.step(Select_Button | Start_Button)
  game.step(Select_Button)
  game.step(Select_Button | Start_Button)
  assert.equal(game.paused, true)
  assert.deepEqual(phase(), [255, 255, 18])
  assert.equal(flower.sprite, undefined)

  game.step(Start_Button)
  assert.equal(game.paused, false)
  assert.deepEqual(phase(), [0, 256, 17])
  assert.ok(flower.sprite)
  for (let tick = 0; tick < 303; tick++) uninterrupted.step()
  assert.deepEqual(game['randomRegister'], uninterrupted['randomRegister'])
})

test('a surviving retry preserves the pause debounce until live gameplay resumes', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.step(Start_Button)
  assert.equal(game.paused, true)
  for (let tick = 0; tick < 44; tick++) game.step()
  game.attempt.player.y = 0x500
  game.step(Start_Button)
  assert.equal(game.paused, false)
  assert.equal(game.step()?.eventMusic, Silence)
  assert.equal(game.screen, 'retry')

  finishIntermission(game)
  game.step(Start_Button)
  assert.equal(game.paused, false)
  // Deduction, entrance setup, and ready have each spent one of the 43 ticks.
  for (let tick = 0; tick < 39; tick++) game.step()
  game.step(Start_Button)
  assert.equal(game.paused, false)
  game.step(Start_Button)
  assert.equal(game.paused, false)
  game.step()
  game.step(Start_Button)
  assert.equal(game.paused, true)
})

test('pausing before entrance setup keeps the first playfield visible without uploading actors', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.attempt.player.y = 0x500
  game.step()
  game.step()
  assert.equal(game.screen, 'retry')
  for (let tick = 0; tick < 171 && game.screen === 'retry'; tick++) game.step()
  const { attempt } = game
  assert.deepEqual([game.screen, game.visiblePlayfield, attempt.awaitingEntranceSetup], ['playing', undefined, true])

  game.step(Start_Button)
  assert.deepEqual([game.paused, game.visiblePlayfield, attempt.enemies['frame']], [true, 'background', 0])
  for (let tick = 0; tick < 44; tick++) game.step()
  assert.deepEqual([game.paused, game.visiblePlayfield, attempt.enemies['frame']], [true, 'background', 0])

  game.step(Start_Button)
  assert.deepEqual([game.paused, game.visiblePlayfield, attempt.enemies['frame']], [false, 'background', 1])
  game.step()
  assert.deepEqual([game.visiblePlayfield, attempt.enemies['frame']], ['full', 2])
})

test('retry rebuilds the area from the start and retains earned score; game over needs a fresh Start press', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  for (let frame = 1; frame <= 219; frame++) game.step(Right_Dir | (frame >= 140 ? A_Button : 0))
  assert.equal(game.score, 100)
  const first = game.attempt
  first.player.dieFromEnemy()
  for (let frame = 0; frame < 400 && game.screen === 'playing'; frame++) game.step()
  assert.deepEqual([game.screen, game.lives, game.score], ['retry', 2, 100])

  assert.equal(game.attempt, first)
  finishIntermission(game, Start_Button)
  assert.notEqual(game.attempt, first)
  assert.deepEqual([game.screen, game.attempt.scrollX, game.attempt.player.x, game.score], ['playing', 0, 40, 100])
  assert.equal(game.paused, false)

  for (const remaining of [1, 0]) {
    for (let frame = 0; frame < 600 && game.screen === 'playing'; frame++) {
      const cue = game.step(Right_Dir | Start_Button)?.eventMusic
      if (game.lives === 0) assert.equal(cue, Silence)
      else assert.notEqual(cue, GameOverMusic)
    }
    assert.equal(game.lives, remaining)
    if (remaining > 0) {
      assert.equal(game.screen, 'retry')
      finishIntermission(game, Start_Button)
      assert.equal(game.paused, false)
    }
  }
  assert.equal(game.screen, 'gameOver')
  assert.equal(game.score, 100)
  const lastAttempt = game.attempt
  assert.equal(game.preparingIntermission, true)
  for (let tick = 1; tick <= 7; tick++) {
    const cue = game.step(tick === 2 ? 0 : Start_Button)
    assert.equal(cue?.eventMusic, tick === 1 ? GameOverMusic : undefined)
    assert.deepEqual([game.screen, game.preparingIntermission, game.attempt], ['gameOver', tick < 7, lastAttempt])
    assert.equal(game.visibleIntermissionCard, undefined)
  }
  assert.equal(game.step(Start_Button)?.eventMusic, undefined)
  assert.equal(game.screen, 'gameOver')
  assert.equal(game.visibleIntermissionCard, 'gameOver')
  assert.equal(game.step()?.eventMusic, undefined)
  assert.equal(game.step(Start_Button)?.eventMusic, Silence)
  assert.deepEqual([game.screen, game.lives, game.score, game.attempt.player.x], ['playing', 3, 0, 40])
  assert.equal(game.visiblePlayfield, 'full')
  game.step(Start_Button)
  assert.equal(game.paused, false)
})

test('halfway retry rebuilds both nametables and an actual pit fall locks the camera and costs one life', () => {
  const area = resolveAreaData(0, 0)
  const game = new WorldOneGame(area)
  game.attempt.scrollX = 5 * 256
  game.attempt.player.y = 0x500
  game.step()
  game.step()
  finishIntermission(game)
  const attempt = game.attempt
  assert.deepEqual([attempt.scrollX, attempt.spriteX, attempt.player.x, attempt.player.y], [1280, 40, 1320, 176])
  const { columns } = parseArea(area.objectData, area.header, area.areaType, 0, 104)
  for (const column of [80, 86, 95, 96, 103]) {
    const tileX = (column * 2) & 63
    for (let row = 0; row < 13; row++) {
      const { tiles, paletteIndex } = resolveMetatileByte(columns[column][row])
      assert.equal(attempt.world.getTile(tileX, 4 + row * 2), tiles[0])
      assert.equal(attempt.world.getPalette(tileX, 4 + row * 2), paletteIndex)
    }
  }

  game.step() // Ready tick before measuring the controlled run.
  for (let frame = 0; frame < 87; frame++) assert.equal(game.step(Right_Dir)?.eventMusic, undefined)
  assert.equal(game.step(Right_Dir)?.eventMusic, DeathMusic)
  const lockedX = attempt.scrollX
  const timeAtPit = game.time
  assert.equal(attempt.player.y, 0x100)
  assert.equal(attempt.player.isDying, false) // a pit doesn't play the enemy-hit arc
  for (let frame = 0; frame < 242; frame++) assert.equal(game.step(Right_Dir)?.eventMusic, undefined)
  assert.equal(game.step(Right_Dir)?.eventMusic, Silence)
  assert.deepEqual([game.screen, game.lives, attempt.scrollX, attempt.player.y], ['retry', 1, lockedX, 0x500])
  assert.equal(attempt.time, timeAtPit)
  finishIntermission(game)
  assert.equal(game.attempt.scrollX, 1280)
  assert.equal(game.lives, 1)
})

test('retry uses the level checkpoint and overrides header entrance only after the camera reaches it', () => {
  const base = resolveAreaData(0, 0)
  const area = {
    ...base, areaType: 2, header: { ...base.header, playerEntranceCtrl: 1 },
    objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  }
  for (const [level, camera, page] of [[1, 1535, 0], [1, 1536, 6], [2, 1024, 4], [3, 1536, 0]]) {
    const game = new WorldOneGame(area)
    game.levelNumber = level
    game.attempt.scrollX = camera
    game.attempt.player.x = camera + 200
    game.attempt.player.y = 0x500
    game.step()
    game.step()
    assert.equal(game.screen, 'retry')
    finishIntermission(game)
    const a = game.attempt
    assert.deepEqual([a.scrollX, a.player.x, a.player.y, a.entranceActive, a.playerBehindBackground, game.time],
      [page * 256, page * 256 + 40, page === 0 ? 32 : 176, true, page === 0, undefined])
    assert.equal(a.area.header.playerEntranceCtrl, 1)
  }
})

test('retry captures the checkpoint camera page on life deduction, not before or after', () => {
  const boundary = 5 * 256
  for (const [deductionCamera, retryCamera] of [[boundary - 1, 0], [boundary, boundary]]) {
    const game = new WorldOneGame(resolveAreaData(0, 0))
    const { attempt } = game
    const otherCamera = deductionCamera === boundary ? boundary - 1 : boundary
    attempt.scrollX = otherCamera
    Object.assign(attempt.player, { x: otherCamera + 40, y: 0x500 })
    game.step()
    assert.equal(game.screen, 'playing')

    attempt.scrollX = deductionCamera
    assert.equal(game.step()?.eventMusic, Silence)
    assert.deepEqual([game.screen, game.lives], ['retry', 2])
    attempt.scrollX = otherCamera
    finishIntermission(game)
    assert.deepEqual([game.screen, game.attempt.scrollX, game.attempt.player.x], ['playing', retryCamera, retryCamera + 40])
  }
})

test('an ordinary retry seeds its lives card after seven setup ticks', () => {
  for (const [phaseBeforeDeduction, phaseAtSeed, expiry] of [[1, 14, 148], [7, 20, 154], [8, 0, 134]]) {
    const game = new WorldOneGame(resolveAreaData(0, 0))
    game['intervalControl'] = phaseBeforeDeduction
    const old = game.attempt
    old.lifeLossReady = true
    assert.equal(game.step()?.eventMusic, Silence)
    assert.deepEqual([game.screen, game.lives, game['intermissionIntervals']], ['retry', 2, 0])
    const held = A_Button | Right_Dir
    for (let tick = 1; tick < 7; tick++) {
      assert.deepEqual(game.step(held), tick === 1 ? { areaMusic: Silence } : undefined)
      assert.equal(game.preparingIntermission, true)
    }
    game.step(held)
    assert.deepEqual([game.preparingIntermission, game['intervalControl'], game['intermissionIntervals'],
      game.visibleIntermissionCard, old.player.x, old.player.y], [false, phaseAtSeed, 7, undefined, 40, 176])
    game.step(held)
    assert.deepEqual([game.visibleIntermissionCard, game.visibleIntermissionPlayer], ['retry', true])
    for (let tick = 9; tick < expiry; tick++) game.step(held)
    assert.equal(game.attempt, old)
    assert.equal(game.screen, 'retry')
    game.step(held)
    assert.equal(game.attempt, old)
    assert.equal(game.screen, 'retry')
    assert.equal(game.preloadingArea, false)
    assert.deepEqual([game.visibleIntermissionCard, game.visibleIntermissionPlayer], ['retry', true])
    assert.equal(game.step(held), undefined)
    assert.notEqual(game.attempt, old)
    assert.equal(game.preloadingArea, true)
    assert.deepEqual([game.visibleIntermissionCard, game.visibleIntermissionPlayer], ['retry', false])
    assert.equal(game.attempt.world.getTile(0, 4), 0)
    finishIntermission(game, held)
    assert.deepEqual([game.screen, game.attempt.player.x, game.attempt.player.y, game.attempt.entranceActive],
      ['playing', 40, 176, true])
  }
})

test('life-loss cards rebuild score and coins when the last gameplay upload only erases a coin', () => {
  for (const [lives, timedOut, card, seedTick] of [
    [2, false, 'retry', 7], [1, true, 'timeUp', 6], [1, false, 'gameOver', 7],
  ] as const) {
    const game = new WorldOneGame(resolveAreaData(0, 0))
    game.lives = lives
    const outgoing = game.attempt
    const { world, player } = outgoing
    const coin = resolveMetatileByte(0xc2)
    outgoing['parser'].blockBuffer.setMetatile(2, 10, 0xc2)
    world.setMetatile(2, 12, coin.tiles, coin.paletteIndex)
    player.x = 33
    const hud = () => [game.hudScore, game.hudCoins]
    assert.equal(game.step()?.squareTwo, Sfx_CoinGrab)
    assert.deepEqual([game.score, game.coins, ...hud()], [200, 1, 0, 0])
    assert.equal(world.getTile(4, 24), coin.tiles[0])

    Object.assign(outgoing, { lifeLossReady: true, timedOut })
    assert.equal(game.step()?.eventMusic, Silence)
    assert.notEqual(world.getTile(4, 24), coin.tiles[0])
    assert.equal(game.visiblePlayfield, 'full')
    assert.equal(game.playfieldAttempt, outgoing)
    assert.deepEqual([game.displayHud.score, game.displayHud.coins, game.displayHud.time], [0, 0, 400])
    game.step()
    assert.equal(game.visiblePlayfield, undefined)
    for (let tick = 2; tick <= seedTick; tick++) game.step()
    assert.deepEqual([game.visibleIntermissionCard, ...hud()], [undefined, 0, 0])

    game.step()
    assert.deepEqual([game.visibleIntermissionCard, ...hud()], [card, 200, 1])
    assert.deepEqual([outgoing.uploadedScore, outgoing.uploadedCoins], [0, 0])
  }
})

test('new-area lives cards seed seven ticks after committing the destination streams', () => {
  for (const [phaseBeforeLoad, phaseAtSeed, expiry] of [[1, 14, 148], [7, 20, 154], [8, 0, 134]]) {
    const sources = { areaData: [], enemyData: [] }
    const game = new WorldOneGame(resolveAreaData(0, 0), sources)
    const source = game.attempt
    source.warpDestinationWorld = 1
    source['verticalPipeTicks'] = 0
    for (let tick = 0; tick < 8; tick++) game.step()
    assert.deepEqual([game.screen, game.preparingIntermission, game.attempt, game.nextArea?.areaPointer],
      ['playing', false, source, 0x28])

    registerAreaData(sources, 0x28, Uint8Array.of(0xd0, 1, 0xfd), Uint8Array.of(0xff))
    game['intervalControl'] = phaseBeforeLoad
    const held = A_Button | Right_Dir
    game.step(held)
    assert.deepEqual([game.screen, game.preparingIntermission, game['intermissionIntervals'], game.nextArea],
      ['areaIntro', true, 0, undefined])
    const { attempt } = game
    const { world } = attempt
    const tileCount = () => world.tiles.reduce((count, tile) => count + Number(tile !== 0), 0)
    assert.equal(tileCount(), 0)
    for (let tick = 1; tick < 7; tick++) {
      assert.equal(game.step(held), undefined)
      assert.equal(game.preparingIntermission, true)
    }
    game.step(held)
    assert.deepEqual([game.preparingIntermission, game['intervalControl'], game['intermissionIntervals'], game.visibleIntermissionCard],
      [false, phaseAtSeed, 7, undefined])
    game.step(held)
    assert.deepEqual([game.visibleIntermissionCard, game.visibleIntermissionPlayer], ['areaIntro', true])
    for (let tick = 9; tick < expiry; tick++) game.step(held)
    assert.deepEqual([game.screen, game.attempt.player.x, game.attempt.player.y, game.hudTime],
      ['areaIntro', 40, 176, undefined])
    game.step(held)
    assert.deepEqual([game.screen, game.preloadingArea, tileCount()], ['areaIntro', false, 0])
    assert.deepEqual([game.visibleIntermissionCard, game.visibleIntermissionPlayer], ['areaIntro', true])
    for (let tick = 1; tick <= 12; tick++) {
      assert.equal(game.step(held), undefined)
      assert.deepEqual([game.screen, game.preloadingArea, tileCount(), attempt.player.y],
        ['areaIntro', true, (tick - 1) * 104, 176])
      assert.deepEqual([game.visibleIntermissionCard, game.visibleIntermissionPlayer],
        [tick === 1 ? 'areaIntro' : undefined, false])
    }
    for (let tick = 13; tick <= 16; tick++) {
      assert.equal(game.step(held), undefined)
      assert.deepEqual([game.screen, game.preloadingArea, tileCount(), attempt.enemies['frame']],
        ['areaIntro', true, 1248, 0])
    }
    assert.equal(game.step(held), undefined)
    assert.deepEqual([game.screen, game.preloadingArea, game['intervalControl'], attempt.enemies['frame'], game.hudTime],
      ['playing', false, 3, 0, undefined])
    assert.equal(game.step(held)?.squareOne, undefined)
    assert.deepEqual([attempt.player.y, attempt.entranceActive, attempt.enemies['frame'], game.time, game.hudTime],
      [176, true, 1, undefined, undefined])
    assert.equal(game.step(held)?.squareOne, undefined)
    assert.deepEqual([attempt.player.y, attempt.entranceActive, game.time, game.hudTime],
      [176, false, 200, undefined])
    assert.equal(game.step(held)?.squareOne, Sfx_SmallJump)
    assert.deepEqual([game['intervalControl'], game.hudTime], [0, 200])
  }
})

test('TIME UP seeds after six setup ticks without delaying last-life music', () => {
  for (const [lives, phaseBeforeDeduction, phaseAtSeed, expiry] of [[2, 6, 20, 153], [2, 7, 0, 133], [1, 1, 15, 148]]) {
    const game = new WorldOneGame(resolveAreaData(0, 0))
    game.lives = lives
    game['intervalControl'] = phaseBeforeDeduction
    Object.assign(game.attempt, { lifeLossReady: true, timedOut: true })
    assert.equal(game.step()?.eventMusic, Silence)
    assert.deepEqual([game.screen, game.lives, game['intermissionIntervals']], ['timeUp', lives - 1, 0])
    for (let tick = 1; tick < 6; tick++) {
      const cue = game.step()
      assert.equal(cue?.eventMusic, lives === 1 && tick === 1 ? GameOverMusic : undefined)
      assert.equal(cue?.areaMusic, lives > 1 && tick === 1 ? Silence : undefined)
      assert.deepEqual([game.preparingIntermission, game['intermissionIntervals']], [true, 0])
    }
    assert.equal(game.step(), undefined)
    assert.deepEqual([game.preparingIntermission, game['intervalControl'], game['intermissionIntervals'], game.visibleIntermissionCard],
      [false, phaseAtSeed, 7, undefined])
    game.step()
    assert.equal(game.visibleIntermissionCard, 'timeUp')
    for (let tick = 8; tick < expiry; tick++) game.step()
    assert.deepEqual([game.screen, game['intermissionIntervals']], ['timeUp', 1])
    assert.equal(game.step(), undefined)
    assert.equal(game.screen, 'timeUp')
    assert.equal(game.step(), undefined)
    assert.equal(game.screen, lives === 1 ? 'gameOver' : 'retry')
    assert.equal(game.visibleIntermissionCard, 'timeUp')
    game.step()
    assert.equal(game.visibleIntermissionCard, lives === 1 ? 'gameOver' : 'retry')
    if (lives > 1) {
      for (let tick = 2; tick < 146; tick++) game.step()
      assert.equal(game.screen, 'retry')
      game.step()
      assert.equal(game.screen, 'retry')
      finishIntermission(game)
      assert.equal(game.screen, 'playing')
    }
  }
})

test('a retry keeps the shared interval phase and delivers the next edge to the new player', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  for (let tick = 0; tick < 16; tick++) game.step()
  game.attempt.player.y = 0x500
  game.step()
  game.step()
  assert.equal(game.screen, 'retry')
  finishIntermission(game)
  assert.equal(game.screen, 'playing')

  const { player } = game.attempt
  player['starTimer'] = 5
  for (let tick = 0; tick < 2; tick++) {
    game.step()
    assert.equal(player.starIntervalsRemaining, 5)
  }
  game.step()
  assert.equal(player.starIntervalsRemaining, 4)
})

test('the random register advances through the lives card and carries into the retry actors', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  const outgoing = game.attempt
  for (let tick = 1; tick <= 16; tick++) game.step()
  outgoing.player.y = 0x500
  game.step()
  game.step()
  assert.equal(game.screen, 'retry')

  for (let tick = 19; tick <= 25; tick++) game.step()
  assert.equal(game.attempt, outgoing)
  assert.equal(game.preparingIntermission, false)
  assert.deepEqual([...game['randomRegister']], [0xda, 0x5d, 0xe9, 0x52, 0x80, 0, 0])

  finishIntermission(game)
  assert.notEqual(game.attempt, outgoing)
  assert.equal(game.attempt.awaitingEntranceSetup, false)
  const expected = [0x05, 0x87, 0x8c, 0x83, 0x9a, 0x9d, 0xa8]
  assert.deepEqual([...game['randomRegister']], expected)
  assert.deepEqual([...game.attempt.enemies['randomBits']], expected)
})

test('a standing retry readies before accepting held input and queues the fresh timer on that ready tick', () => {
  const area = resolveAreaData(0, 0)
  const direct = new WorldOneGame(area)
  assert.equal(direct.step(A_Button)?.squareOne, Sfx_SmallJump)
  assert.deepEqual([direct.attempt.playerSprite.y, direct.attempt.playerSprite.artwork.pose], [172, 'jump'])

  for (const [pageX, playerEntranceCtrl, spawnY] of [[0, 2, 176], [0, 3, 80], [1280, 2, 176]]) {
    const game = new WorldOneGame({ ...area, header: { ...area.header, playerEntranceCtrl } })
    game.attempt.scrollX = pageX
    game.attempt.player.y = 0x500
    game.step()
    game.step()
    const held = A_Button | Right_Dir
    finishIntermission(game, held)

    const { attempt } = game
    const snapshot = () => [attempt.player.x, attempt.player.y, attempt.entranceActive, game.time, game.hudTime]
    assert.deepEqual(snapshot(), [pageX + 40, spawnY, true, undefined, undefined])
    assert.equal(game.step(held)?.squareOne, undefined)
    assert.deepEqual(snapshot(), [pageX + 40, spawnY, false, 400, undefined])
    assert.equal(game.step(held)?.squareOne, Sfx_SmallJump)
    assert.equal(attempt.player.y, spawnY - 4)
    assert.deepEqual([attempt.playerSprite.y, attempt.playerSprite.artwork.pose], [spawnY, 'standing'])
    assert.deepEqual([game.time, game.hudTime], [400, 400])
    assert.equal(game.step(held)?.squareOne, undefined)
    assert.ok(attempt.player.y < spawnY - 4)
    assert.deepEqual([attempt.playerSprite.y, attempt.playerSprite.artwork.pose], [spawnY - 4, 'jump'])
    for (let tick = 3; tick < 24; tick++) game.step()
    assert.deepEqual([game.time, game.hudTime], [400, 400])
    game.step()
    assert.deepEqual([game.time, game.hudTime], [399, 400])
    game.step()
    assert.deepEqual([game.time, game.hudTime], [399, 399])
  }
})

test('a neutral retry drop queues the first timer write even when a pickup freezes Mario on ready', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, areaType: AreaType.Underground,
    header: { ...base.header, playerEntranceCtrl: 1, gameTimerSetting: 2 },
    objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  game.attempt.player.y = 0x500
  game.step()
  game.step()
  finishIntermission(game)

  const { attempt } = game
  const { player, blockObjects: { powerUp } } = attempt
  const held = A_Button | Right_Dir
  assert.deepEqual([player.x, player.y, attempt.entranceActive, game.time, game.hudTime],
    [40, 32, true, undefined, undefined])
  for (let tick = 0; tick < 14; tick++) game.step(held)
  powerUp.spawn(40, 64, 'flower')
  powerUp['item']!.state = 0x80
  for (let tick = 0; tick < 2; tick++) {
    assert.equal(game.step(held)?.squareTwo, undefined)
    assert.deepEqual([attempt.entranceActive, game.time, game.hudTime], [true, undefined, undefined])
  }
  const cue = game.step(held)
  assert.deepEqual([cue?.squareOne, cue?.squareTwo], [undefined, Sfx_PowerUpGrab])
  assert.deepEqual([player.x, player.y, player.isFrozen, attempt.entranceActive, game.time, game.hudTime],
    [40, 48, true, false, 300, undefined])
  assert.deepEqual([attempt.playerSprite.artwork.pose, attempt.playerArtwork.pose], ['walk1', 'standing'])
  game.step(held)
  assert.deepEqual([player.isFrozen, game.time, game.hudTime], [true, 300, 300])
  assert.deepEqual([attempt.playerSprite.y, attempt.playerSprite.artwork.pose], [48, 'standing'])
})

test('retry power-ups use the setup clock for emergence and collision parity on ready', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, areaType: AreaType.Underground,
    header: { ...base.header, playerEntranceCtrl: 1, gameTimerSetting: 2 },
    objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  for (let tick = 1; tick <= 16; tick++) game.step()
  game.attempt.player.y = 0x500
  game.step()
  game.step()
  assert.equal(game.screen, 'retry')
  for (let tick = 19; tick <= 186; tick++) game.step()

  const { attempt } = game
  assert.equal(attempt.awaitingEntranceSetup, true)
  const { powerUp } = attempt.blockObjects
  powerUp.spawn(96, 144, 'flower')
  powerUp['item']!.state = 5
  game.step()
  assert.deepEqual(powerUp.sprite, { x: 96, y: 143, behindBackground: true, flowerPalette: 1, oamOffset: 0x28 })
  assert.equal(attempt.awaitingEntranceSetup, false)

  for (let tick = 188; tick <= 201; tick++) game.step()
  powerUp.spawn(40, 64, 'flower')
  powerUp['item']!.state = 0x80
  game.step()
  game.step()
  assert.equal(attempt.entranceActive, true)

  assert.equal(game.step()?.squareTwo, undefined)
  assert.deepEqual([attempt.entranceActive, attempt.player.isFrozen, game.time, game.hudTime],
    [false, false, 300, undefined])
  assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
  assert.deepEqual([attempt.player.isFrozen, game.time, game.hudTime], [true, 300, 300])
})

test('a halfway retry with timer setting zero resumes the saved digits, including 000', () => {
  for (const enteringTime of [101, 1]) {
    const sources = { areaData: [], enemyData: [] }
    registerAreaData(sources, 0x28, Uint8Array.of(0x10, 1, 0xfd), Uint8Array.of(0xff))
    const game = new WorldOneGame(resolveAreaData(0, 0), sources)
    game.attempt['timeRemaining'] = enteringTime
    game.attempt.warpDestinationWorld = 1
    game.attempt['verticalPipeTicks'] = 0
    game.step()
    assert.deepEqual([game.screen, game.worldNumber], ['areaIntro', 1])
    finishIntermission(game)
    assert.deepEqual([game.time, game.hudTime], [undefined, undefined])
    game.step()
    assert.deepEqual([game.time, game.hudTime], [enteringTime - 1, undefined])
    game.step()
    assert.equal(game.hudTime, enteringTime - 1)

    const pageX = 6 * 256
    game.attempt.scrollX = pageX
    Object.assign(game.attempt.player, { x: pageX + 40, y: 0x500 })
    game.step()
    assert.equal(game.step()?.eventMusic, Silence)
    assert.deepEqual([game.screen, game.lives], ['retry', 2])
    finishIntermission(game)
    assert.deepEqual([game.attempt.scrollX, game.attempt.entranceActive, game.time, game.hudTime],
      [pageX, true, undefined, undefined])
    if (enteringTime === 1) {
      assert.equal(game.step()?.eventMusic, DeathMusic)
      assert.deepEqual([game.time, game.hudTime, game.attempt.timedOut, game.attempt.player.isDying],
        [0, undefined, true, true])
    } else {
      assert.equal(game.step()?.eventMusic, TimeRunningOutMusic)
      assert.deepEqual([game.time, game.hudTime, game.attempt.timedOut], [99, undefined, false])
      game.step()
      assert.equal(game.hudTime, 99)
    }
  }
})

test('fatal hits and pits use the current death-music pass and deduct on the following tick', () => {
  for (const [pit, deathTick, crossingTick, threshold, noteTicks] of [
    [false, 190, 398, 0x300, 180], [false, 190, 398, 0x300, 207], [false, 190, 398, 0x300, 250],
    [true, 88, 330, 0x500, 200], [true, 88, 330, 0x500, 241], [true, 88, 330, 0x500, 250],
  ] as const) {
    const game = new WorldOneGame(resolveAreaData(0, 0))
    if (pit) {
      game.attempt.scrollX = 5 * 256
      game.attempt.player.y = 0x500
      game.step()
      game.step()
      finishIntermission(game)
      game.step() // Ready tick before measuring the controlled run.
    }
    const audio = new GameAudio(undefined, {
      [DeathMusic]: {
        headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
        data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(noteTicks),
        frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
      },
    })
    const { attempt, lives } = game
    const onset = deathTick + 1
    const terminator = onset + noteTicks
    const schedulingTick = Math.max(crossingTick, terminator)
    for (let tick = 1; tick <= schedulingTick; tick++) {
      const beforeY = attempt.player.y
      const actorFrame = attempt.enemies['frame']
      const cues = game.stepWithAudio(Right_Dir, audio)
      assert.equal(cues?.eventMusic, tick === deathTick ? DeathMusic : undefined)
      assert.equal(audio.eventMusicActive, tick >= onset && tick < terminator)
      assert.equal(attempt.player.y >= threshold, tick >= crossingTick)
      assert.equal(attempt.lifeLossReady, tick === schedulingTick)
      assert.deepEqual([game.screen, game.lives], ['playing', lives])
      if (tick === schedulingTick) {
        assert.ok(attempt.player.y > beforeY)
        assert.equal(attempt.enemies['frame'], actorFrame + 1)
      }
    }
    const finalY = attempt.player.y
    const finalActorFrame = attempt.enemies['frame']
    const lastHud = game.displayHud
    assert.equal(game.stepWithAudio(Right_Dir, audio)?.eventMusic, Silence)
    assert.deepEqual([game.screen, game.lives, attempt.player.y], ['retry', lives - 1, finalY])
    assert.equal(game.visiblePlayfield, 'full')
    assert.equal(game.playfieldAttempt, attempt)
    assert.deepEqual(game.displayHud, lastHud)
    assert.equal(attempt.enemies['frame'], finalActorFrame)
    assert.equal(game.attempt, attempt)
    finishIntermission(game)
    assert.deepEqual([game.screen, game.lives, game.attempt.scrollX], ['playing', lives - 1, pit ? 1280 : 0])
  }
})

test('death releases both timer banks and actor motion on tick 255 while music still delays life loss', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x46, 0x80 | FirstShortFirebar, 0xff),
  })
  const audio = new GameAudio(undefined, {
    [DeathMusic]: {
      headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
      data: Uint8Array.of(0x80, 2, 2, 0), noteLengths: Uint8Array.of(130),
      frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
    },
  })
  const { attempt } = game
  const { player, enemies, fireballs } = attempt
  attempt.scrollX = 65
  player.x = 140
  game.stepWithAudio(0, audio)
  const [bar] = enemies.shortFirebars
  assert.ok(bar)
  attempt.scrollX = 124
  for (let tick = 2; tick <= 20; tick++) game.stepWithAudio(0, audio)
  attempt['timeRemaining'] = 0
  attempt['timerTicks'] = 1
  bar.spinState = 0xb0
  player['sideCollisionTimer'] = 2
  player['injuryTimer'] = 2
  assert.equal(game.stepWithAudio(0, audio)?.eventMusic, DeathMusic)
  assert.equal(game['intervalControl'], 0)

  for (let tick = 1; tick <= 254; tick++) game.stepWithAudio(Right_Dir | B_Button, audio)
  assert.equal(audio.eventMusicActive, true)
  assert.equal(attempt.lifeLossReady, false)
  assert.deepEqual([player.isFrozen, game['intervalControl'], player['sideCollisionTimer'], player['injuryTimer'], bar.spinState],
    [true, 0, 1, 2, 0xd8])

  const { x, y } = player
  assert.equal(game.stepWithAudio(Right_Dir | B_Button, audio), undefined)
  assert.deepEqual([player.isDying, player.isFrozen, player.x, player.y, fireballs['previousBHeld']],
    [true, false, x, y + 4, false])
  assert.deepEqual([game['intervalControl'], player['sideCollisionTimer'], player['injuryTimer'], bar.spinState],
    [20, 0, 1, 0x100])
  assert.deepEqual([game.screen, game.lives, attempt.lifeLossReady, audio.eventMusicActive], ['playing', 3, false, true])

  for (let tick = 256; tick <= 261; tick++) game.stepWithAudio(Right_Dir | B_Button, audio)
  assert.deepEqual([game.screen, game.lives, attempt.lifeLossReady, audio.eventMusicActive], ['playing', 3, true, false])
  const actorFrame = enemies['frame']
  assert.equal(game.stepWithAudio(0, audio)?.eventMusic, Silence)
  assert.deepEqual([game.screen, game.lives, enemies['frame']], ['timeUp', 2, actorFrame])
})

test('a vine grows in the reserved slot through a master freeze without replacing solid terrain', () => {
  const blocks = flatGround()
  blocks.setMetatile(10, 5, 0x54)
  const enemies = new EnemySystem(Uint8Array.of(0xff), blocks)
  for (let i = 0; i < 5; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 208 + i * 16, y: 160 }), true)
  enemies.spawnVine(160, 144)
  const player = new MarioPlayer(64, 112)
  player.growFromMushroom()
  const vine = () => enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
  for (let frame = 1; frame <= 95; frame++) enemies.step(0, 0, player)
  assert.equal(enemies.pipePlants.length, 5)
  assert.equal(vine()?.vineHeight, 48)
  assert.deepEqual([blocks.getMetatile(10, 5), blocks.getMetatile(10, 6)], [0x54, VINE_METATILE])
  enemies.step(160, 0, player)
  assert.equal(vine()?.x, 0, 'sprites are composed before the left-edge slot erase')
  enemies.step(161, 0, player)
  assert.equal(vine(), undefined)
})

test('only the narrow lower side contact grabs a vine, with facing corrected near the left edge', () => {
  const blocks = new BlockBuffer()
  blocks.setMetatile(6, 5, VINE_METATILE)
  for (const x of [85, 86, 87, 88, 89, 90]) {
    const player = new MarioPlayer(x, 100)
    player.step(blocks)
    const grabs = x >= 86 && x <= 89
    assert.deepEqual([player.x, player.state, player.flagpoleContact],
      [grabs ? 89 : x, grabs ? PlayerState.Climbing : PlayerState.Falling, undefined])
  }
  const big = new MarioPlayer(89, 104, 'big')
  big.step(blocks)
  assert.equal(big.state, PlayerState.Falling, 'only the upper probe touches the marker')

  const nearEdge = new MarioPlayer(89, 100)
  nearEdge.step(blocks, 0, () => ({ minX: 80, maxX: 319 }))
  assert.deepEqual([nearEdge.x, nearEdge.facingLeft, nearEdge.state], [103, true, PlayerState.Climbing])
})

test('residual climbable tiles attach from the lower probe without starting a scripted ascent', () => {
  const blocks = new BlockBuffer()
  for (const row of [0, 1]) blocks.setMetatile(6, row, 0x6d)
  for (const x of [85, 86, 89, 90]) {
    const player = new MarioPlayer(x, 27, 'big')
    player['xMoveForce'] = 0x90
    player.xPositionFraction = 0x40
    player.yPositionFraction = 0x40
    player.step(blocks)
    const attaches = x >= 86 && x <= 89
    assert.deepEqual([player.x, player.state, player['xMoveForce'], player.xPositionFraction],
      attaches ? [89, PlayerState.Climbing, 0, 0x40] : [x, PlayerState.Falling, 0x90, 0x40], `X=${x}`)
    assert.equal(player.flagpoleContact, undefined)
    assert.equal(player.vineAutoClimbing, false)
    if (attaches) {
      for (let tick = 0; tick < 8; tick++) player.step(blocks, Up_Dir)
      assert.deepEqual([player.x, player.y, player.yPositionFraction, player.state, player.vineAutoClimbing],
        [89, 20, 0x40, PlayerState.Climbing, false])
      player.step(blocks)
      assert.deepEqual([player.y, player.ySpeed, player.pose], [20, 0, 'climb1'])
    }
  }
})

test('vine climbing preserves fixed-point motion, animates, stops with no input, and detaches below the markers', () => {
  const blocks = new BlockBuffer()
  for (const row of [5, 6]) blocks.setMetatile(6, row, VINE_METATILE)
  const player = new MarioPlayer(89, 112)
  player.yPositionFraction = 0x40
  player.step(blocks)
  assert.equal(player.state, PlayerState.Climbing)
  for (let frame = 1; frame <= 8; frame++) {
    player.step(blocks, Up_Dir | A_Button)
    assert.equal(player.pose, frame === 1 ? 'climb1' : 'climb2')
    assert.equal(player.state, PlayerState.Climbing)
  }
  assert.deepEqual([player.x, player.y, player.yPositionFraction, player.takeSquareOneCue()], [89, 105, 0x40, undefined])
  player.step(blocks)
  assert.deepEqual([player.y, player.ySpeed, player.yPositionFraction, player.pose], [105, 0, 0x40, 'climb1'])
  for (let frame = 0; frame < 3; frame++) player.step(blocks, Down_Dir)
  assert.deepEqual([player.y, player.yPositionFraction, player.state], [111, 0x3d, PlayerState.Climbing])
  for (let frame = 0; frame < 5; frame++) player.step(blocks, Down_Dir)
  assert.deepEqual([player.y, player.state], [121, PlayerState.Falling])
})

test('climb reversals change the next reload, and stopping resets the pose but not the countdown', () => {
  const player = new MarioPlayer(89, 100)
  const blocks = new BlockBuffer()
  player.beginVineEntrance()
  for (const [buttons, pose, timer] of [
    [Down_Dir, 'climb1', 4], [Up_Dir, 'climb2', 3], [0, 'climb1', 2], [0, 'climb1', 1],
    [Up_Dir, 'climb1', 8], [Down_Dir, 'climb2', 7],
    ...[6, 5, 4, 3, 2, 1, 4].map(timer => [Down_Dir, 'climb2', timer] as const),
    [Down_Dir, 'climb1', 3],
  ] as const) {
    player.step(blocks, buttons, undefined, undefined, undefined, true)
    assert.deepEqual([player.pose, player['walkTimer']], [pose, timer])
  }
})

test('moving climb contact draws the inherited third walk index until the shared timer expires', () => {
  const blocks = new BlockBuffer()
  blocks.setMetatile(6, 6, 0x6d)
  for (const form of ['small', 'big'] as const) {
    const player = new MarioPlayer(89, 112, form)
    player.state = PlayerState.Falling
    player.ySpeed = 1
    player['walkFrame'] = 2
    player['walkTimer'] = 3
    player.step(blocks)
    assert.deepEqual([player.state, player.pose], [PlayerState.Climbing, 'climbOverflow'])
    for (const pose of ['climbOverflow', 'climbOverflow', 'climb1']) {
      player.step(blocks, Up_Dir)
      assert.deepEqual([player.state, player.pose], [PlayerState.Climbing, pose])
    }
  }
})

test('the inherited third climb frame uses Small death art without the death flip override and Big crouch art', () => {
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const [size, firstRow, tiles] of [
    ['small', 2, [0x9e, 0x9e, 0x9f, 0x9f]],
    ['big', 1, [0x08, 0x09, 0x58, 0x59, 0x5a, 0x5a]],
  ] as const) {
    const actual = new Map<number, string>()
    const canvas = {
      fillStyle: '',
      fillRect(x: number, y: number) { actual.set(y * 16 + x, this.fillStyle) },
    }
    if (size === 'small') renderSmallMario(canvas, 0, 16, palettes, 'climbOverflow', true)
    else renderBigMario(canvas, 0, 0, palettes, 'climbOverflow', true)

    const expected = new Map<number, string>()
    for (const [i, tile] of tiles.entries()) {
      const pattern = decodeTile(tile)
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const flip = size === 'small' || i !== 5
          const ink = pattern[y * 8 + (flip ? 7 - x : x)]
          if (ink === 0) continue
          const rgb = paletteColorToRGB(palettes.sprite[0][ink])
          expected.set(((firstRow + (i >> 1)) * 8 + y) * 16 + (1 - (i & 1)) * 8 + x, `rgb(${rgb.join(',')})`)
        }
      }
    }
    assert.equal(actual.size, expected.size, size)
    for (const [offset, rgb] of expected) assert.equal(actual.get(offset), rgb, `${size} at pixel ${offset}`)
  }
})

test('the flagpole slide uses the shared climb countdown, including when it stops and resumes', () => {
  const player = new MarioPlayer(89, 100)
  const blocks = new BlockBuffer()
  player.grabFlagpole(96, 0)
  for (const [buttons, pose, timer] of [
    [Down_Dir, 'climb1', 4], [Down_Dir, 'climb2', 3], [Down_Dir, 'climb2', 2],
    [Down_Dir, 'climb2', 1], [Down_Dir, 'climb2', 4], [0, 'climb1', 3],
    [Down_Dir, 'climb1', 2], [Down_Dir, 'climb1', 1], [Down_Dir, 'climb1', 4], [Down_Dir, 'climb2', 3],
  ] as const) {
    player.step(blocks, buttons)
    assert.deepEqual([player.pose, player['walkTimer']], [pose, timer])
  }
})

test('vine sidesteps respect the cooldown, cross pages without writing scroll displacement, and let Mario step away', () => {
  const blocks = new BlockBuffer()
  blocks.setMetatile(16, 6, VINE_METATILE)
  const player = new MarioPlayer(249, 112)
  const bounds = { minX: 112, maxX: 351 }
  player.step(blocks, 0, distance => {
    assert.equal(distance, 0)
    return bounds
  })
  const scrollView = (distance: number | undefined) => {
    assert.equal(distance, undefined)
    return bounds
  }
  for (let frame = 1; frame < 24; frame++) {
    player.step(blocks, Right_Dir, scrollView)
    assert.equal(player.x, 249)
  }
  player.step(blocks, Right_Dir, scrollView)
  assert.deepEqual([player.x, player.facingLeft, player.state], [263, true, PlayerState.Climbing])
  player.step(blocks, Left_Dir, scrollView)
  assert.equal(player.x, 263)
  player.step(blocks, 0, scrollView)
  player.step(blocks, Left_Dir, scrollView)
  assert.deepEqual([player.x, player.facingLeft, player.state], [249, false, PlayerState.Climbing])
  player.step(blocks, 0, scrollView)
  player.step(blocks, Left_Dir, scrollView)
  assert.deepEqual([player.x, player.state], [245, PlayerState.Falling])
})

test('ordinary movement primes the sidestep cooldown before any climb contact', () => {
  for (const state of [PlayerState.Grounded, PlayerState.Falling]) {
    const player = new MarioPlayer(89, 100)
    player.state = state
    player.step(new BlockBuffer())
    assert.equal(player['climbSideTimer'], 0x18)
  }
})

test('attaching during shrink keeps the old sidestep timer until movement resumes', () => {
  for (const timer of [0, 7]) {
    const blocks = new BlockBuffer()
    blocks.setMetatile(6, 5, 0x6d)
    const player = new MarioPlayer(89, 100, 'big')
    player['climbSideTimer'] = timer
    player.takeEnemyHit()
    for (let tick = 1; tick <= 15; tick++) player.step(blocks, Right_Dir)
    assert.equal(player.state, PlayerState.Jumping)
    for (let tick = 16; tick <= 52; tick++) {
      player.step(blocks, Right_Dir)
      assert.deepEqual([player.x, player.state, player['climbSideTimer']], [89, PlayerState.Climbing, timer])
    }
    player.step(blocks, Right_Dir)
    assert.deepEqual([player.x, player.facingLeft, player['climbSideTimer']],
      timer === 0 ? [103, true, 0x18] : [89, false, timer])
  }
})

test('climbing and sidesteps reuse the last movement step rather than scrolling by the sidestep', () => {
  const base = resolveAreaData(0, 0)
  for (const displacement of [0, 2]) {
    const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0x8f, 0x55, 0xfd), enemyData: Uint8Array.of(0xff) })
    const attempt = game.attempt
    const { player } = attempt
    player.x = attempt.spriteX = 121 - displacement
    player.y = 104
    player.state = PlayerState.Falling
    player.xSpeed = displacement * 16
    for (const [buttons, x, y, scrollSteps, facingLeft] of [
      [0, 121, 104, 1, false],
      [Up_Dir, 121, 103, 2, false],
      [Right_Dir, 135, 103, 3, true],
      [0, 135, 103, 4, true],
    ] as const) {
      game.step(buttons)
      assert.deepEqual([player.x, player.y, attempt.scrollX, player.state, player.facingLeft],
        [x, y, scrollSteps * displacement, PlayerState.Climbing, facingLeft])
    }
  }
})

test('climb sidesteps mask directions for motion but use the full input for facing', () => {
  const both = Left_Dir | Right_Dir
  for (const [allowed, expectedX, facing, timer] of [
    [Left_Dir, 124, 0, 0x18], [Right_Dir, 142, 0, 0x18], [0, 128, Right_Dir, 0],
  ] as const) {
    const player = new MarioPlayer(128, 100)
    player.beginVineEntrance()
    player['collisionBits'] = allowed
    player.step(new BlockBuffer(), both, undefined, undefined, undefined, true)
    assert.deepEqual([player.x, player['facingDirection'], player.spriteFlipH, player['climbSideTimer']],
      [expectedX, facing, false, timer], `allowed=${allowed}`)
  }
})

test('pressing both horizontal buttons can reattach with facing byte zero', () => {
  for (const [column, x, scroll, expectedX] of [[6, 89, 0, 234], [32, 505, 300, 2442]] as const) {
    const blocks = new BlockBuffer()
    blocks.setMetatile(column, 5, 0x6d)
    const player = new MarioPlayer(x, 100)
    const bounds = () => ({ minX: scroll, maxX: scroll + 239 })
    player.step(blocks, 0, bounds)
    player.step(blocks, 0, bounds) // Release horizontal input to clear the sidestep timer.
    player.step(blocks, Left_Dir | Right_Dir, bounds)
    assert.deepEqual([player.x, player.state, player.spriteFlipH], [expectedX, PlayerState.Climbing, false])
  }
})

test('a dual-button vine exit can retain zero facing for the next fireball launch', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0x6f, 0x55, 0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { player, fireballs } = game.attempt
  Object.assign(player, { x: 89, y: 100, big: true, status: 'fire', state: PlayerState.Falling })
  game.step()
  assert.deepEqual([player.x, player.state, player.facingBits], [89, PlayerState.Climbing, Right_Dir])
  game.step()
  game.step(Right_Dir)
  assert.deepEqual([player.x, player.state, player.facingBits], [103, PlayerState.Climbing, Left_Dir])
  game.step()
  game.step(Left_Dir | Right_Dir)
  assert.deepEqual([player.x, player.state, player.facingBits], [107, PlayerState.Falling, 0])

  assert.equal(game.step(B_Button)?.squareOne, Sfx_Fireball)
  assert.equal(player.facingBits, 0)
  assert.deepEqual(fireballs.sprites.map(({ x, y }) => [x, y]), [[105, 104]])
  game.step()
  assert.deepEqual(fireballs.sprites.map(({ x, y }) => [x, y]), [[100, 101]])
  const [shot] = fireballs['slots']
  assert.deepEqual([shot.xSpeed, shot.xPositionFraction], [-87, 0x20])
})

test('climbing changes the X page only for a zero block-buffer pointer low byte', () => {
  for (const metatile of [0x6d, 0x25]) {
    for (const [column, x, scroll, facingLeft, expectedX, expectedLeft] of [
      [16, 249, 64, false, 249, false],
      [16, 249, 64, true, 7, true],
      [16, 263, 64, false, 505, false],
      [32, 505, 300, false, 505, false],
      [32, 505, 300, true, 519, true],
      [32, 519, 512, false, 519, true],
      [32, 519, 513, false, 775, true],
    ] as const) {
      const blocks = new BlockBuffer()
      blocks.setMetatile(column, 5, metatile)
      const player = new MarioPlayer(x, 100)
      player['facingDirection'] = facingLeft ? Left_Dir : Right_Dir
      player.step(blocks, 0, () => ({ minX: scroll, maxX: scroll + 239 }))
      if (metatile === 0x25) {
        assert.equal(player.flagpoleContact, column)
        player.grabFlagpole(column * 16, scroll, true)
      }
      assert.deepEqual([player.x, player.facingLeft, player.state], [expectedX, expectedLeft, PlayerState.Climbing],
        `metatile=${metatile}, column=${column}, X=${x}, camera=${scroll}, facingLeft=${facingLeft}`)
    }
  }
})

test('crouching keeps momentum under a high wall and only shortens the vertical collision box', () => {
  const blocks = flatGround()
  blocks.setMetatile(6, 9, 0xc4)
  const player = new MarioPlayer(24, 176, 'big')
  for (let tick = 0; tick < 42; tick++) player.step(blocks, Right_Dir | B_Button)
  const runningSpeed = player.xSpeed
  assert.equal(player.x, 73)

  player.step(blocks, Down_Dir)
  assert.deepEqual([player.x, player.y, player.bigPose], [76, 176, 'crouch'])
  assert.ok(player.xSpeed > 0 && player.xSpeed < runningSpeed)
  for (let tick = 0; tick < 15; tick++) player.step(blocks, Down_Dir)
  assert.deepEqual([player.x, player.y, player.bigPose], [104, 176, 'crouch'])
  const atShoulder = { left: 106, top: 184, right: 106, bottom: 195 }
  const atCrouchTop = { ...atShoulder, bottom: 196 }
  assert.equal(player.overlapsBox(atShoulder), false)
  assert.equal(player.overlapsBox(atCrouchTop), true)
  player.step(blocks, Down_Dir | Right_Dir)
  assert.equal(player.isCrouching, false)
  assert.equal(player.overlapsBox({ ...atShoulder, right: 115 }), true)
})

test('a jump started while crouching retains its short head probe after Down is released in the air', () => {
  const blocks = flatGround()
  blocks.setMetatile(2, 8, 0xc4)
  const standing = new MarioPlayer(32, 176, 'big')
  const crouched = new MarioPlayer(32, 176, 'big')
  standing.step(blocks, A_Button)
  crouched.step(blocks, A_Button | Down_Dir)
  standing.step(blocks, Down_Dir)
  crouched.step(blocks)
  assert.deepEqual([standing.y, standing.ySpeed, standing.bigPose], [168, 1, 'jump'])
  assert.deepEqual([crouched.y, crouched.ySpeed, crouched.bigPose], [168, -4, 'crouch'])

  blocks.setMetatile(2, 8, 0)
  for (let tick = 0; tick < 75; tick++) crouched.step(blocks)
  assert.deepEqual([crouched.y, crouched.bigPose, crouched.isCrouching], [176, 'standing', false])
})

test('Fire Mario cannot start a throw while crouching or by holding B as he stands up', () => {
  const blocks = flatGround()
  const player = new MarioPlayer(40, 176, 'fire')
  const fireballs = new FireballSystem(blocks)
  for (const [index, buttons] of [Down_Dir | B_Button, B_Button, 0, B_Button].entries()) {
    player.step(blocks, buttons)
    fireballs.step(index + 1, 0, buttons, player)
    assert.equal(fireballs.sprites.length, index === 3 ? 1 : 0)
    assert.equal(player.takeSquareOneCue(), index === 3 ? Sfx_Fireball : undefined)
  }
})

test('taking a hit while big shrinks Mario and blocks repeat damage until blinking expires', () => {
  const blocks = flatGround()
  const player = new MarioPlayer(40, 176)
  player.growFromMushroom()
  for (let frame = 0; frame < 59; frame++) player.step(blocks)
  assert.equal(player.isBig, true)
  player.takeEnemyHit()
  assert.equal(player.takeSquareOneCue(), Sfx_PipeDown_Injury)
  assert.equal(player.form, 'small')
  assert.equal(player.isBig, true)
  assert.equal(player.isDying, false)
  player.takeEnemyHit()
  assert.equal(player.takeSquareOneCue(), undefined)
  for (let frame = 0; frame < 15; frame++) player.step(blocks, Right_Dir)
  assert.equal(player.isBig, false)
  assert.equal(player.x, 40)
  assert.equal(player.canTakeEnemyHit, false)
  assert.equal(player.isSpriteVisible, true)
  player.step(blocks, Right_Dir)
  assert.equal(player.isSpriteVisible, false)
  player.takeEnemyHit()
  assert.equal(player.isDying, false)
  for (let frame = 16; frame < 55; frame++) player.step(blocks)
  for (let interval = 0; interval < 7; interval++) {
    player.tickIntervalTimers()
    assert.equal(player.canTakeEnemyHit, false)
  }
  player.tickIntervalTimers()
  assert.equal(player.canTakeEnemyHit, true)
  player.takeEnemyHit()
  assert.equal(player.isDying, true)
  assert.equal(player.takeSquareOneCue(), undefined)
})

test('injury resumes control before shrink movement and holds timers until tick 56', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  const { player, blockObjects } = game.attempt
  player.growFromMushroom()
  for (let tick = 0; tick < 59; tick++) game.step()
  player.xSpeed = player['xSpeedAbsolute'] = 0x10
  player['movingDirection'] = Right_Dir
  player.takeEnemyHit()
  player['walkTimer'] = 3
  blockObjects['cooldown'] = 5
  game['intervalControl'] = 0
  for (let tick = 1; tick <= 15; tick++) game.step(Right_Dir)
  assert.equal(player.x, 40)
  game.step(Right_Dir | A_Button)
  assert.equal(player['previousJumpHeld'], true, 'control samples A on tick 16')
  assert.equal(player.x, 40, 'size animation still holds displacement')
  assert.equal(player.isFrozen, true)
  for (let tick = 17; tick <= 53; tick++) game.step(Right_Dir)
  assert.equal(player.x, 40)
  game.step(Right_Dir)
  assert.ok(player.x > 40, 'movement resumes after the final size-change draw')
  const previousX = player.x
  game.step(Right_Dir)
  assert.equal(player.x, previousX)
  assert.equal(player.isFrozen, false)
  assert.deepEqual([player['walkTimer'], blockObjects['cooldown'], player['injuryTimer']], [3, 5, 8])
  game.step(Right_Dir)
  assert.ok(player.x > previousX)
  assert.deepEqual([player['walkTimer'], blockObjects['cooldown'], player['injuryTimer']], [2, 4, 7])
})

test('injury keeps the hit-frame B latch through the initial hold and skips sampling on tick 55', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { player, fireballs } = game.attempt
  Object.assign(player, { big: true, status: 'fire' })
  assert.equal(game.step(B_Button)?.squareOne, Sfx_Fireball)
  player.takeEnemyHit()

  for (let tick = 1; tick <= 15; tick++) {
    game.step()
    assert.equal(fireballs['previousBHeld'], true, `injury tick ${tick}`)
  }
  game.step()
  assert.equal(fireballs['previousBHeld'], false)
  for (let tick = 17; tick < 54; tick++) game.step()
  assert.equal(game.step(B_Button)?.squareOne, undefined)
  assert.equal(fireballs['previousBHeld'], true)
  game.step()
  assert.equal(player.isFrozen, false)
  assert.equal(fireballs['previousBHeld'], true)
  game.step()
  assert.equal(fireballs['previousBHeld'], false)
})

test('shrink reuses the saved displacement without bypassing the camera or side-contact gates', () => {
  const base = resolveAreaData(0, 0)
  for (const blocked of [false, true]) {
    const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
    const attempt = game.attempt
    const { player } = attempt
    player.growFromMushroom()
    for (let tick = 0; tick < 59; tick++) game.step()
    player.x = attempt.spriteX = 113
    player.y = 112
    player.state = PlayerState.Falling
    player.xSpeed = 0x20
    game.step()
    assert.deepEqual([player.x, attempt.scrollX, attempt.spriteX], [115, 2, 113])
    player.takeEnemyHit()
    if (blocked) player.sideCollisionTimer = 1
    let expectedSpriteX = 113
    for (let tick = 1; tick <= 49; tick++) {
      game.step()
      const expectedScroll = blocked || tick <= 15 ? 2 : Math.min(36, tick - 12)
      if (tick % 2 === 0) expectedSpriteX = 115 - expectedScroll
      assert.deepEqual([player.x, attempt.scrollX, attempt.spriteX], [115, expectedScroll, expectedSpriteX],
        `shrink tick ${tick}, blocked=${blocked}`)
    }
    assert.equal(player.sideCollisionTimer, Number(blocked))
  }
})

test('shrink hold still refreshes the run timer and primes jumps without integrating motion', () => {
  const blocks = flatGround()
  const player = new MarioPlayer(64, 176, 'big')
  player.xSpeed = player['xSpeedAbsolute'] = 0x10
  player['movingDirection'] = Right_Dir
  player['xMoveForce'] = 0x90
  player.xPositionFraction = 0x20
  player.yPositionFraction = 0x99
  player.takeEnemyHit()
  player.takeSquareOneCue()
  for (let tick = 1; tick <= 16; tick++) player.step(blocks)
  assert.equal(player.state, PlayerState.Grounded)
  player.step(blocks, Left_Dir | B_Button)
  assert.equal(player['runningTimer'], 0)
  assert.equal(player.facingLeft, false)
  player.step(blocks, Right_Dir | B_Button)
  assert.equal(player['runningTimer'], 0x0a)
  const horizontal = [64, 0x10, 0x90, 0x20]
  assert.deepEqual([player.x, player.xSpeed, player['xMoveForce'], player.xPositionFraction], horizontal)
  assert.equal(player.yPositionFraction, 0x99)

  player.step(blocks, A_Button | Right_Dir)
  assert.equal(player.takeSquareOneCue(), Sfx_SmallJump)
  assert.deepEqual([player.y, player.ySpeed, player.yMoveForce, player.yPositionFraction, player['swimTimer']],
    [176, -4, 0, 0, 0x20])
  player.step(blocks, A_Button | Right_Dir)
  assert.equal(player.takeSquareOneCue(), undefined)
  assert.deepEqual([player.x, player.xSpeed, player['xMoveForce'], player.xPositionFraction], horizontal)
  assert.deepEqual([player.y, player['runningTimer'], player['swimTimer']], [176, 0x0a, 0x20])
})

test('shrink hold sets climb speed and animation reload without moving the climber', () => {
  const blocks = new BlockBuffer()
  const player = new MarioPlayer(89, 112, 'big')
  player.takeEnemyHit()
  for (let tick = 1; tick <= 15; tick++) player.step(blocks)
  player.beginVineEntrance()
  player.yPositionFraction = 0x40
  for (const [buttons, speed, force, reload] of [[Up_Dir, -1, 0x20, 8], [Down_Dir, 1, 0xff, 4]]) {
    player.step(blocks, buttons, undefined, undefined, undefined, true)
    assert.deepEqual([player.x, player.y, player.yPositionFraction, player.ySpeed, player.yMoveForce, player['walkTimerSet']],
      [89, 112, 0x40, speed, force, reload])
  }
})

test('injury clears powered status immediately but changes the collision box on tick 15', () => {
  const blocks = flatGround()
  const player = new MarioPlayer(64, 176, 'fire')
  const shoulder = { left: 66, right: 66, top: 184, bottom: 195 }
  player.step(blocks)
  player.takeEnemyHit()
  assert.deepEqual([player.form, player.isFiery, player.isBig, player.overlapsBox(shoulder)], ['small', false, true, true])
  for (let tick = 1; tick <= 14; tick++) {
    player.step(blocks)
    assert.equal(player.overlapsBox(shoulder), true)
  }
  player.step(blocks) // Global frame 16: the first shrink draw advances to the big swim frame.
  assert.deepEqual([player.isBig, player.overlapsBox(shoulder), player.shrinkSwimPose], [false, false, 'big'])
  for (let tick = 16; tick <= 51; tick++) {
    player.step(blocks)
    if (player.isSpriteVisible) assert.equal(player.shrinkSwimPose, (((tick + 1) >> 2) & 1) === 0 ? 'big' : 'small')
  }
  assert.equal(player.shrinkSwimPose, 'small', 'the expiry frame still draws the small swim pose')
  player.step(blocks)
  assert.equal(player.shrinkSwimPose, undefined)
})

test('hidden injury frames let the animation timer expire without consuming the next pose', () => {
  const blocks = flatGround()
  for (const climbing of [false, true]) {
    const player = new MarioPlayer(64, 176, 'big')
    player.step(blocks)
    player.takeEnemyHit()
    for (let tick = 0; tick < 55; tick++) player.step(blocks)
    if (climbing) {
      player.y = 112
      player.beginVineEntrance()
    } else {
      player.state = PlayerState.Grounded
      player.xSpeed = player['xSpeedAbsolute'] = 0x10
      player['movingDirection'] = Right_Dir
    }
    const before = player.pose
    player['walkFrame'] = climbing ? 2 : 1
    player['walkTimer'] = 1
    const buttons = climbing ? Up_Dir : Right_Dir
    player.step(blocks, buttons, undefined, undefined, undefined, climbing)
    assert.equal(player.isSpriteVisible, false)
    assert.ok(climbing ? player.y < 112 : player.x > 64)
    assert.deepEqual([player.pose, player['walkFrame'], player['walkTimer']], [before, climbing ? 2 : 1, 0])

    player.step(blocks, buttons, undefined, undefined, undefined, climbing)
    assert.equal(player.isSpriteVisible, true)
    assert.deepEqual([player.pose, player['walkFrame'], player['walkTimer']],
      climbing ? ['climbOverflow', 0, 8] : ['walk2', 2, 4])
  }
})

test('an injury-hidden frame does not consume the fireball throw pose timer', () => {
  const blocks = flatGround()
  const player = new MarioPlayer(64, 176, 'fire')
  player['injuryTimer'] = 3
  player.startFireballThrow()
  player.step(blocks)
  player.updateFireballThrow(0)
  assert.equal(player.isSpriteVisible, false)
  assert.deepEqual([player.throwingRows, player['fireballThrowingTimer'], player['walkTimer']], [0, 7, 5])

  player.step(blocks)
  player.updateFireballThrow(0)
  assert.equal(player.isSpriteVisible, true)
  assert.deepEqual([player.throwingRows, player['fireballThrowingTimer'], player['walkTimer']], [4, 4, 4])
})

test('staged injury blink skips pose and throw updates on odd initialized frames', () => {
  const game = stagedStandingRetry()
  const { attempt } = game
  const { player } = attempt
  Object.assign(player, {
    x: 64, big: true, status: 'fire', injuryTimer: 3, pose: 'walk1', walkFrame: 1, walkTimer: 3, fireballThrowingTimer: 7,
  })
  const lastSpriteX = attempt.spriteX

  game.step(Right_Dir)
  assert.deepEqual([player.isSpriteVisible, attempt.spriteX], [false, lastSpriteX])
  assert.deepEqual([player.pose, player['walkFrame'], player['walkTimer']], ['walk1', 1, 2])
  assert.deepEqual([player.throwingRows, player['fireballThrowingTimer']], [0, 7])

  game.step(Right_Dir)
  assert.deepEqual([player.isSpriteVisible, attempt.spriteX], [true, player.x - attempt.scrollX])
  assert.deepEqual([player.pose, player['walkFrame'], player['walkTimer']], ['walk2', 1, 1])
  assert.deepEqual([player.throwingRows, player['fireballThrowingTimer']], [3, 1])

  game.step(Right_Dir)
  assert.deepEqual([player.isSpriteVisible, player['walkFrame'], player['walkTimer']], [false, 1, 0])
  game.step(Right_Dir)
  assert.deepEqual([player.isSpriteVisible, player.pose, player['walkFrame']], [true, 'walk2', 2])
})

test('staged injury shrink advances on the same frame clock as the blink', () => {
  const game = stagedStandingRetry()
  const { player } = game.attempt
  Object.assign(player, { x: 64, big: true, status: 'big', xSpeed: 0x10, xSpeedAbsolute: 0x10, movingDirection: Right_Dir })
  player.takeEnemyHit()

  for (let tick = 1; tick <= 15; tick++) game.step(Right_Dir)
  assert.deepEqual([player.isBig, player.isSpriteVisible, player.shrinkSwimPose, player.x], [false, false, undefined, 64])
  game.step(Right_Dir)
  assert.deepEqual([player.shrinkSwimPose, player.x], ['small', 64])
  game.step(Right_Dir)
  game.step(Right_Dir)
  assert.deepEqual([player.shrinkSwimPose, player.x], ['big', 64])

  for (let tick = 19; tick <= 54; tick++) game.step(Right_Dir)
  assert.deepEqual([player.shrinkSwimPose, player.x], ['small', 64])
  game.step(Right_Dir)
  assert.deepEqual([player.isFrozen, player.isSpriteVisible, player.x], [false, false, 64])
  game.step(Right_Dir)
  assert.equal(player.shrinkSwimPose, undefined)
  assert.ok(player.x > 64)
})

test('the countdown resumes its partial 24-tick interval after the growth animation', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  assert.equal(game.time, 400)
  for (let frame = 0; frame < 23; frame++) game.step()
  assert.equal(game.time, 400)

  game.attempt.player.growFromMushroom()
  for (let frame = 0; frame < 59; frame++) game.step()
  assert.equal(game.attempt.player.isFrozen, false)
  assert.equal(game.time, 400)
  game.step()
  assert.equal(game.time, 399)
  for (let frame = 0; frame < 23; frame++) game.step()
  assert.equal(game.time, 399)
  assert.equal(game.step()?.squareTwo, undefined)
  assert.equal(game.time, 398)
})

test('the gameplay timer queues one warning at 100 and plays it with the 099 upload', async t => {
  const sounds = recordAudioSources(t)
  const track = {
    headerOrder: Uint8Array.of(0, 6), headers: Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0, 0x80, 6, 0),
    noteLengths: Uint8Array.of(6, 0, 0, 0, 0, 0, 0, 0, 2),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88, 0, 0, 1, 0x32),
  }
  const audio = new GameAudio({ [GroundMusic]: track }, {
    [TimeRunningOutMusic]: { ...track, headerOrder: Uint8Array.of(6) },
  })
  await audio.activate()
  const game = new WorldOneGame(resolveAreaData(0, 0))
  for (let frame = 0; frame < 300 * 24; frame++) assert.equal(game.step()?.eventMusic, undefined)
  assert.equal(game.time, 100)
  for (let frame = 0; frame < 23; frame++) assert.equal(game.step()?.eventMusic, undefined)
  assert.equal(game.time, 100)
  const step = () => {
    const cue = game.step(0, audio.eventMusicActive)
    audio.step(cue, game.attempt)
    return cue
  }
  audio.step(undefined, game.attempt)
  assert.equal(step()?.eventMusic, TimeRunningOutMusic)
  assert.deepEqual([game.time, game.hudTime, audio.eventMusicActive, sounds.length], [99, 100, false, 1])
  assert.equal(sounds[0].stoppedAt, undefined)
  assert.equal(step()?.eventMusic, undefined)
  assert.deepEqual([game.time, game.hudTime, audio.eventMusicActive], [99, 99, true])
  assert.equal(sounds[0].stoppedAt, sounds[1].startedAt)
  for (let frame = 1; frame <= 2; frame++) assert.equal(step()?.eventMusic, undefined)
  assert.equal(audio.eventMusicActive, false)
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [1, 3, 5])
  assert.equal(Math.round(sounds[2].buffer!.duration * NTSC_FRAME_RATE), 2)
  assert.notEqual(sounds[2].buffer, sounds[1].buffer)
  for (let frame = 3; frame < 48; frame++) assert.equal(game.step()?.eventMusic, undefined)
  assert.equal(game.time, 97)
})

test('a fresh area with no timer setting has no countdown or timeout', () => {
  const area = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...area, header: { ...area.header, gameTimerSetting: 0 } })
  for (let frame = 0; frame < 100; frame++) game.step()
  assert.equal(game.time, undefined)
  assert.equal(game.attempt.player.isDying, false)
})

test('000 lasts one interval, then timeout kills even Fire Mario and shows TIME UP before the retry', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  const { player } = game.attempt
  const advance = (frames: number) => {
    for (let frame = 0; frame < frames; frame++) game.step()
  }
  player.growFromMushroom()
  advance(59)
  player.applyGrowthPowerUp()
  advance(63)
  assert.equal(player.isFiery, true)

  advance(400 * 24)
  assert.deepEqual([game.time, player.isDying, game.lives], [0, false, 3])
  for (let frame = 0; frame < 23; frame++) assert.equal(game.step()?.eventMusic, undefined)
  assert.deepEqual([game.time, player.isDying], [0, false])
  assert.equal(game.step()?.eventMusic, DeathMusic)
  assert.deepEqual([game.time, player.isDying, player.isBig, player.isFiery], [0, true, false, false])

  for (let frame = 0; frame < 400 && game.screen === 'playing'; frame++) {
    const cue = game.step()?.eventMusic
    assert.equal(cue, game.screen === 'timeUp' ? Silence : undefined)
    if (game.screen === 'playing') assert.equal(game.attempt.playerArtwork.usesFieryPalette, true)
  }
  assert.deepEqual([game.screen, game.time, game.lives], ['timeUp', undefined, 2])
  finishIntermission(game)
  assert.deepEqual([game.screen, game.time, game.lives], ['retry', undefined, 2])
  finishIntermission(game)
  assert.deepEqual([game.screen, game.time, game.lives, game.attempt.playerArtwork.usesFieryPalette], ['playing', undefined, 2, false])
  game.step()
  assert.deepEqual([game.time, game.hudTime], [400, undefined])
  advance(23)
  assert.equal(game.time, 400)
  game.step()
  assert.equal(game.time, 399)
})

test('death holds the timeout-frame B latch during both the hold and the arc', () => {
  for (const held of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
    })
    const { attempt } = game
    const { player, fireballs } = attempt
    attempt['timeRemaining'] = 0
    attempt['timerTicks'] = 1
    assert.equal(game.step(held ? B_Button : 0)?.eventMusic, DeathMusic)
    assert.equal(fireballs['previousBHeld'], held)
    const startY = player.y
    const opposite = held ? 0 : B_Button
    for (let tick = 1; tick <= 16; tick++) {
      assert.equal(game.step(opposite)?.squareOne, undefined)
      assert.equal(fireballs['previousBHeld'], held, `death tick ${tick}`)
      assert.equal(player.y, tick === 16 ? startY - 4 : startY)
    }
    for (let tick = 0; tick < 750 && game.attempt === attempt; tick++) game.step(opposite)
    assert.notEqual(game.attempt, attempt)
    assert.equal(fireballs['previousBHeld'], held)
    assert.equal(game.attempt.fireballs['previousBHeld'], false)
  }
})

test('the moving death task consumes platform scroll once and clamps horizontal viewport edges', () => {
  for (const [x, carry, camera, clampedX] of [
    [220, 3, 103, 220], [99, 0, 100, 100], [341, 0, 100, 339],
  ] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
    })
    const { attempt } = game
    const { player } = attempt
    attempt['timeRemaining'] = 0
    attempt['timerTicks'] = 1
    assert.equal(game.step()?.eventMusic, DeathMusic)
    Object.assign(attempt, { scrollX: 100, spriteX: x - 100, savedScrollDisplacement: 5, platformDisplacement: carry })
    player.x = x

    for (let tick = 1; tick <= 15; tick++) game.step(Right_Dir)
    assert.deepEqual([player.x, player.y, attempt.scrollX, attempt['platformDisplacement']], [x, 176, 100, carry])

    game.step(Right_Dir)
    assert.deepEqual([player.x, player.y, player.xSpeed, attempt.scrollX, attempt['platformDisplacement']],
      [clampedX, 172, 0, camera, 0])
    game.step(Right_Dir)
    assert.deepEqual([player.x, attempt.scrollX, attempt['savedScrollDisplacement']], [clampedX, camera, 0])
  }
})

test('timeout uploads the last Fire Mario throw before the first stationary death draw', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio(undefined, {
    [DeathMusic]: {
      headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
      data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(16),
      frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
    },
  })
  await audio.activate()
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  Object.assign(attempt.player, { big: true, status: 'fire' })
  attempt.player.uploadPlayerPalette(true)
  attempt['timeRemaining'] = 0
  attempt['timerTicks'] = 1
  const cues = game.step(B_Button)
  audio.step(cues, attempt)
  assert.deepEqual([cues?.squareOne, cues?.eventMusic, attempt.timedOut], [Sfx_Fireball, DeathMusic, true])
  assert.equal(sounds.length, 0)
  assert.deepEqual([attempt.player.isDying, attempt.player.isFiery], [true, false])
  assert.deepEqual([attempt.playerArtwork.isDying, attempt.playerArtwork.usesFieryPalette,
    attempt.playerArtwork.sizePose, attempt.playerArtwork.throwingRows], [false, true, 'big', 4])
  assert.equal(attempt.playerSprite.artwork.throwingRows, 0)
  assert.deepEqual(attempt.fireballDraw.sprites, [])
  const lastShot = attempt.fireballs.sprites.slice()
  assert.equal(lastShot.length, 1)

  const firstDeathTick = game.step(B_Button)
  assert.equal(firstDeathTick?.eventMusic, undefined)
  audio.step(firstDeathTick, attempt)
  assert.equal(audio.eventMusicActive, true)
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [2, 2])
  assert.equal(sounds[0].stoppedAt, sounds[0].startedAt)
  assert.deepEqual([attempt.playerArtwork.isDying, attempt.playerArtwork.usesFieryPalette, attempt.playerArtwork.sizePose],
    [true, true, 'small'])
  assert.deepEqual([attempt.playerSprite.artwork.isDying, attempt.playerSprite.artwork.throwingRows], [false, 4])
  assert.deepEqual(attempt.fireballDraw.sprites, lastShot)
  assert.deepEqual(attempt.fireballs.sprites, [])

  assert.equal(game.step(B_Button), undefined)
  assert.deepEqual([attempt.playerSprite.y, attempt.playerSprite.artwork.isDying,
    attempt.playerSprite.artwork.usesFieryPalette], [176, true, true])
  assert.deepEqual(attempt.fireballDraw.sprites, [])
})

test('death holds entrance background priority until the moving control pass', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, header: { ...base.header, playerEntranceCtrl: 1 },
    objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  const { player } = attempt
  for (let tick = 0; tick < 30 && attempt.entranceActive; tick++) game.step()
  assert.equal(attempt.entranceActive, false)
  assert.equal(attempt.playerBehindBackground, true)
  Object.assign(player, { y: 63, state: PlayerState.Grounded })
  attempt['timeRemaining'] = 0
  attempt['timerTicks'] = 1
  assert.equal(game.step()?.eventMusic, DeathMusic)
  assert.equal(attempt.playerBehindBackground, true)

  // Place the death hold high enough to expose an early priority clear.
  player.y = 68
  for (let tick = 0; tick < 15; tick++) {
    game.step()
    assert.equal(attempt.playerBehindBackground, true)
  }
  game.step()
  assert.deepEqual([player.y, attempt.playerBehindBackground], [64, false])
})

test('a timeout during injury invincibility keeps the last sprite X on hidden death frames', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  const { player } = attempt
  Object.assign(player, { big: true, status: 'big' })
  player.takeEnemyHit()
  for (let tick = 0; tick < 55; tick++) game.step()
  assert.equal(player.isFrozen, false)
  attempt['timeRemaining'] = 0
  attempt['timerTicks'] = 1
  assert.equal(game.step()?.eventMusic, DeathMusic)
  assert.equal(attempt.timedOut, true)
  const injuryTimer = player['injuryTimer']
  assert.ok(injuryTimer > 0)
  const lastX = attempt.spriteX
  player.x++

  assert.equal(game.step()?.eventMusic, undefined)
  assert.deepEqual([player.isSpriteVisible, attempt.spriteX, player['injuryTimer']], [false, lastX, injuryTimer])
  assert.deepEqual([attempt.playerSprite.artwork.isSpriteVisible, attempt.playerSprite.artwork.isDying], [true, false])
  assert.equal(game.step()?.eventMusic, undefined)
  assert.deepEqual([player.isSpriteVisible, attempt.spriteX, player['injuryTimer']],
    [true, player.x - attempt.scrollX, injuryTimer])
  assert.equal(attempt.playerSprite.artwork.isSpriteVisible, false)
  game.step()
  assert.deepEqual([attempt.playerSprite.artwork.isSpriteVisible, attempt.playerSprite.artwork.isDying, attempt.playerSprite.x],
    [true, true, player.x - attempt.scrollX])
})

test('a last-life timeout queues Game Over music at setup but holds the TIME UP countdown until death thaws', () => {
  const area = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...area, header: { ...area.header, gameTimerSetting: 3 } })
  game.lives = 1
  let deathTick = 0
  let tick = 0
  for (; tick < 201 * 24; tick++) {
    const cue = game.step()?.eventMusic
    if (cue === DeathMusic) deathTick = tick + 1
    assert.notEqual(cue, GameOverMusic)
  }
  for (; tick < 201 * 24 + 400 && game.screen === 'playing'; tick++) {
    const cue = game.step()?.eventMusic
    if (cue === DeathMusic) deathTick = tick + 1
    else assert.equal(cue, game.screen === 'timeUp' ? Silence : undefined)
  }
  assert.deepEqual([game.screen, game.lives], ['timeUp', 0])
  assert.ok(deathTick > 0 && tick + 6 < deathTick + 255)
  const retainedPhase = game['intervalControl']
  assert.equal(game.step()?.eventMusic, GameOverMusic)
  for (++tick; tick < deathTick + 254; tick++) {
    assert.equal(game.step()?.eventMusic, undefined)
  }
  assert.deepEqual([game.screen, game.preparingIntermission, game['intervalControl'], game['intermissionIntervals']],
    ['timeUp', false, retainedPhase, 7])
  const toGameOver = retainedPhase + 6 * 21 + 2
  for (let elapsed = 1; elapsed < toGameOver; elapsed++) {
    assert.equal(game.step(), undefined)
    assert.equal(game.screen, 'timeUp')
  }
  assert.equal(game.step(), undefined)
  assert.equal(game.screen, 'gameOver')
})

test('only the final fatal hit carries the death hold into the card, and immediate restart drops it', () => {
  for (const lives of [2, 1]) {
    const game = new WorldOneGame(resolveAreaData(0, 0))
    game.lives = lives
    for (let tick = 1; tick <= 190; tick++) game.step(Right_Dir)
    const outgoing = game.attempt
    assert.equal(outgoing.player.isDying, true)
    for (let tick = 0; tick < 255 && game.screen === 'playing'; tick++) game.step()
    assert.deepEqual([game.screen, game.lives], [lives === 2 ? 'retry' : 'gameOver', lives - 1])

    const phase = game['intervalControl']
    const dispatches = outgoing.enemies['frame']
    for (let tick = 1; tick <= 7; tick++) game.step()
    assert.equal(outgoing.enemies['frame'], dispatches)
    assert.equal(game['intervalControl'], lives === 2 ? (phase + 21 - 7) % 21 : phase)

    if (lives === 1) {
      assert.equal(game.step(Start_Button)?.eventMusic, Silence)
      assert.deepEqual([game.screen, game.lives, game.hudTime, game['frameCounter'], game['intervalControl']],
        ['playing', 3, 400, 0, phase])
      assert.equal(game.step(A_Button | Start_Button)?.squareOne, Sfx_SmallJump)
      assert.equal(game.paused, false)
      assert.equal(game['intervalControl'], (phase + 20) % 21)
      assert.deepEqual([game.attempt.playerSprite.y, game.attempt.playerSprite.artwork.pose], [172, 'jump'])
    }
  }
})

test('DemoEngine replays the scripted actions for their timings, then ends', () => {
  const { DemoEngine, DemoActionData, DemoTimingData } = require('../../src/demoScript')
  const engine = new DemoEngine()
  const seen: number[] = []
  for (let tick = 0; tick < 2000 && !engine.finished; tick++) seen.push(engine.step()!)
  assert.equal(engine.finished, true)
  assert.equal(engine.step(), 0)
  assert.deepEqual(seen.slice(0, DemoTimingData[0]), Array(DemoTimingData[0]).fill(DemoActionData[0]))
  assert.deepEqual(seen.slice(DemoTimingData[0], DemoTimingData[0] + DemoTimingData[1]),
    Array(DemoTimingData[1]).fill(DemoActionData[1]))
  assert.equal(seen.length, DemoTimingData.slice(0, -2).reduce((sum, n) => sum + n, 0) + 1)
})

test('transposePlayers swaps only in 2-player games with a live offscreen player', () => {
  const { createPlayerSave, transposePlayers } = require('../../src/playerSave')
  const on = createPlayerSave(0, 0); on.lives = 2
  const off = createPlayerSave(0, 0); off.lives = 3
  assert.deepEqual(transposePlayers(0, 0, on, off), { currentPlayer: 0, swapped: false })
  assert.deepEqual(transposePlayers(1, 0, on, off), { currentPlayer: 1, swapped: true })
  assert.deepEqual([on.lives, off.lives], [3, 2])
  off.lives = 0xff
  assert.deepEqual(transposePlayers(1, 1, on, off), { currentPlayer: 1, swapped: false })
})

test('TopScoreStore keeps the max and survives a warm-boot reset only', () => {
  const { TopScoreStore } = require('../../src/topScore')
  const store = new TopScoreStore()
  store.update(100, 0)
  store.update(50, 200)
  assert.equal(store.value, 200)
  store.reset()
  assert.equal(store.value, 200)
  store.update(1234560, 0)
  store.reset()
  assert.equal(store.value, 1234560)
  const cold = new TopScoreStore()
  cold.reset()
  assert.equal(cold.value, 0)
})

test('2-player start swaps to Luigi after the first death and back after the second', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.screen = 'title'
  game.step(Select_Button)
  assert.equal(game.numberOfPlayers, 1)
  game.step(Start_Button)
  finishIntermission(game)
  assert.deepEqual([game.currentPlayer, game.isLuigi, game.lives], [0, false, 3])
  game['scoreBeforeAttempt'] = 500
  game.attempt.player.dieFromEnemy()
  for (let tick = 0; tick < 400 && game.screen === 'playing'; tick++) game.step()
  assert.deepEqual([game.screen, game.currentPlayer, game.isLuigi, game.lives, game.score], ['retry', 1, true, 3, 0])
  finishIntermission(game)
  assert.deepEqual([game.currentPlayer, game.isLuigi, game.lives, game.score], [1, true, 3, 0])
  // Controller 1 pauses even while Luigi (Controller 2) is active.
  game.step(Start_Button, false, 0)
  assert.equal(game.paused, true)
  for (let tick = 0; tick < 0x2c; tick++) game.step(0, false, Start_Button)
  assert.equal(game.paused, true)
  game.step(Start_Button, false, 0)
  assert.equal(game.paused, false)
  game['scoreBeforeAttempt'] = 300
  game.attempt.player.dieFromEnemy()
  for (let tick = 0; tick < 400 && game.screen === 'playing'; tick++) game.step()
  assert.deepEqual([game.screen, game.currentPlayer, game.isLuigi, game.lives, game.score], ['retry', 0, false, 2, 500])
  finishIntermission(game)
  assert.deepEqual([game.currentPlayer, game.isLuigi, game.lives, game.score], [0, false, 2, 500])
})

test('A+Start continues at the world where the game ended', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.screen = 'title'
  game.step(Select_Button)
  game.step(Start_Button)
  finishIntermission(game)
  game['currentWorld'] = 2
  game['onscreenSave'].worldNumber = 2
  game['offscreenSave'].worldNumber = 2
  game.lives = 1
  game.attempt.player.dieFromEnemy()
  for (let tick = 0; tick < 400 && game.screen === 'playing'; tick++) game.step()
  for (let tick = 0; tick < 10 && game.preparingIntermission; tick++) game.step()
  assert.equal(game.screen, 'gameOver')
  for (let tick = 0; tick < 400 && game.screen === 'gameOver'; tick++) game.step()
  assert.equal(game.screen, 'retry')
  assert.equal(game.currentPlayer, 1)
  finishIntermission(game)
  assert.equal(game.screen, 'playing')
  game.lives = 1
  game.attempt.player.dieFromEnemy()
  for (let tick = 0; tick < 400 && game.screen === 'playing'; tick++) game.step()
  for (let tick = 0; tick < 10 && game.preparingIntermission; tick++) game.step()
  assert.equal(game.screen, 'gameOver')
  for (let tick = 0; tick < 400 && game.screen === 'gameOver'; tick++) game.step()
  assert.equal(game.screen, 'title')
  assert.equal(game.continueWorldNumber, 2)
  game.step(A_Button | Start_Button)
  assert.equal(game.screen, 'areaIntro')
  assert.equal(game.worldNumber, 2)
})

test('demo expiry starts the demo on the title screen, moves Mario, and resets on death or Start', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.screen = 'title'
  game['demoTimer'] = 0
  game.step()
  assert.deepEqual([game.inDemo, game.screen, game.visiblePlayfield, game.hudTime], [true, 'title', 'full', undefined])
  for (let tick = 0; tick < 120; tick++) game.step()
  assert.ok(game.attempt.player.x > 100, `expected demo Mario to run right, got x=${game.attempt.player.x}`)
  assert.ok(game.attempt.scrollX > 0, `expected demo camera to scroll, got scrollX=${game.attempt.scrollX}`)
  assert.deepEqual([game.hudScore, game.hudTime], [0, undefined])
  game.attempt.player.dieFromEnemy()
  for (let tick = 0; tick < 400 && game.inDemo; tick++) game.step()
  assert.deepEqual([game.screen, game.inDemo, game.demoTimerRemaining], ['title', false, 0x18])

  game['demoTimer'] = 0
  game.step()
  assert.equal(game.inDemo, true)
  game.step(Start_Button)
  assert.deepEqual([game.screen, game.inDemo, game.demoTimerRemaining], ['title', false, 0x18])
})

test('1-player game over timer expiry returns to the title screen for A+Start continue', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.screen = 'title'
  game.step(Start_Button)
  finishIntermission(game)
  game['currentWorld'] = 3
  game.lives = 1
  game.attempt.player.dieFromEnemy()
  for (let tick = 0; tick < 400 && game.screen === 'playing'; tick++) game.step()
  for (let tick = 0; tick < 10 && game.preparingIntermission; tick++) game.step()
  assert.equal(game.screen, 'gameOver')
  for (let tick = 0; tick < 500 && game.screen === 'gameOver'; tick++) game.step()
  assert.deepEqual([game.screen, game.continueWorldNumber], ['title', 3])
  game.step(A_Button | Start_Button)
  assert.deepEqual([game.screen, game.worldNumber], ['areaIntro', 3])
})

test('reset preserves the top score and restores the title screen', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.screen = 'title'
  game.step(Start_Button)
  finishIntermission(game)
  game['scoreBeforeAttempt'] = 5000
  game.step()
  assert.equal(game.topScore, 5000)
  game.reset()
  assert.deepEqual([game.screen, game.topScore, game.lives, game.numberOfPlayers], ['title', 5000, 3, 0])
})

test('objectMotion integrates fixed-point horizontal/vertical motion, patrols, and gravity clamps', () => {
  assert.equal(signedByte(0x7f), 127)
  assert.equal(signedByte(0x80), -128)
  assert.equal(signedByte(0xff), -1)

  const h = { x: 10, xSpeed: 8, xPositionFraction: 0x80 }
  moveObjectHorizontally(h)
  assert.deepEqual(h, { x: 11, xSpeed: 8, xPositionFraction: 0x00 })
  moveObjectHorizontally(h, -8)
  assert.deepEqual(h, { x: 10, xSpeed: 8, xPositionFraction: 0x80 })

  const hp = { x: 50, xSpeed: 0, xPositionFraction: 0, primaryCounter: 0, secondaryCounter: 0 }
  moveHorizontalPatrol(hp, 0, 2)
  assert.equal(hp.secondaryCounter, 1)
  assert.equal(hp.xSpeed, -1)

  const v = { y: 100, ySpeed: 2, yMoveForce: 0x80, yPositionFraction: 0xc0 }
  moveObjectVertically(v)
  assert.deepEqual(v, { y: 103, ySpeed: 2, yMoveForce: 0x80, yPositionFraction: 0x40 })

  const g = { y: 100, ySpeed: 4, yMoveForce: 0x70, yPositionFraction: 0 }
  imposeGravity(g, 0x20, 4)
  assert.equal(g.ySpeed, 4)
  assert.equal(g.yMoveForce, 0) // clamped at maximumSpeed

  const up = { y: 100, ySpeed: -4, yMoveForce: 0x70, yPositionFraction: 0 }
  imposeGravity(up, 0, 3, 0x20)
  assert.equal(up.ySpeed, -3)
  assert.equal(up.yMoveForce, 0xff)

  const vp = { y: 40, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0x55 }
  moveVerticalPatrol(vp, 0, 48, 80, 0x10, 2)
  assert.equal(vp.y, 41)
  assert.equal(vp.yPositionFraction, 0)
})

test('randomRegister initializes to $A5 and shifts its 7-byte LFSR with XOR feedback', () => {
  const reg = createRandomRegister()
  assert.deepEqual([...reg], [0xa5, 0, 0, 0, 0, 0, 0])
  advanceRandomRegister(reg)
  // bit 1 of 0xa5 (0) XOR bit 1 of 0x00 (0) = 0; 0xa5 >> 1 = 0x52 with carry 1 into byte 1.
  assert.deepEqual([...reg], [0x52, 0x80, 0, 0, 0, 0, 0])
  advanceRandomRegister(reg)
  // bit 1 of 0x52 (1) XOR bit 1 of 0x80 (0) = 1 -> MSB of byte 0 becomes 1.
  assert.deepEqual([...reg], [0xa9, 0x40, 0, 0, 0, 0, 0])
})

test('gameTextTile maps characters and writeWarpZone writes welcome banner and pipe numbers for all groups', () => {
  assert.equal(gameTextTile('0'), 0x00)
  assert.equal(gameTextTile('9'), 0x09)
  assert.equal(gameTextTile('A'), 0x0a)
  assert.equal(gameTextTile('Z'), 0x23)
  assert.equal(gameTextTile('-'), DASH_TILE)
  assert.equal(gameTextTile('!'), 0x2b)
  assert.equal(gameTextTile('?'), SPACE_TILE)

  for (const [group, expected] of [
    [4, [4, 3, 2]],
    [5, [SPACE_TILE, 5, SPACE_TILE]],
    [6, [8, 7, 6]],
  ] as const) {
    const nt = new Nametable(64, 30)
    writeWarpZone(nt, group)
    assert.equal(nt.getTile(36, 12) & 0xff, gameTextTile('W'))
    assert.deepEqual(
      [nt.getTile(37, 17) & 0xff, nt.getTile(45, 17) & 0xff, nt.getTile(53, 17) & 0xff],
      [...expected],
    )
  }
})

test('2-player mode displays LUIGI on Luigi’s turn and lets Mario keep playing after Luigi runs out of lives', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.screen = 'title'
  game.step(Select_Button)
  assert.equal(game.numberOfPlayers, 1)
  game.step(Start_Button)
  finishIntermission(game)
  assert.equal(game.displayHud.playerName, 'MARIO')

  // Kill Mario -> swaps to Luigi (lives=3, playerName='LUIGI').
  game.attempt.player.y = 0x500
  game.step(); game.step()
  finishIntermission(game)
  assert.equal(game.isLuigi, true)
  assert.equal(game.displayHud.playerName, 'LUIGI')
  assert.equal(game.lives, 3)

  // Drop Luigi to his final life and kill him -> LUIGI GAME OVER card, then resumes Mario's remaining lives.
  game['lives'] = 1
  game.attempt.player.y = 0x500
  game.step(); game.step()
  assert.equal(game.screen, 'gameOver')
  assert.equal(game.intermissionPlayerName, 'LUIGI')
  for (let tick = 0; tick < 500 && game.screen === 'gameOver'; tick++) game.step()
  assert.equal(game.isLuigi, false)
  assert.equal(game.lives, 2)
  finishIntermission(game)
  assert.equal(game.screen, 'playing')
  assert.equal(game.displayHud.playerName, 'MARIO')
})

test('World Select cycles Worlds 1-8 with B debounce and starts selected worlds in PrimaryHardMode', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.preparePowerOnTitle({ worldSelectUnlocked: true })
  assert.equal(game.worldSelectUnlocked, true)
  for (let setup = 0; setup < 24; setup++) game.step(0)
  for (let step = 0; step < 5; step++) {
    game.step(B_Button)
    for (let wait = 0; wait < 18; wait++) game.step(0)
  }
  game.step(Start_Button)
  finishIntermission(game)
  assert.equal(game.worldNumber, 5) // World 6-1
  assert.equal(game.attempt.backgroundColorCtrl, 4)
})
