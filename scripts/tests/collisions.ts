import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AreaAttempt } from '../../src/areaAttempt'
import { AreaType, createAreaColumnParser } from '../../src/areaParser'
import { getAreaDataAddrs, registerAreaData, resolveAreaData } from '../../src/areaPointer'
import { BlockBuffer, isJumpspringMetatile, JUMPSPRING_BOTTOM, JUMPSPRING_TOP, STRUCK_BLOCK_METATILE, VINE_METATILE } from '../../src/blockBuffer'
import { BlockObjects } from '../../src/blockObjects'
import { Sfx_BrickShatter, Sfx_Bump, Sfx_CoinGrab, Sfx_EnemySmack, Sfx_EnemyStomp, Sfx_ExtraLife, Sfx_Fireball, Sfx_GrowPowerUp, Sfx_PipeDown_Injury, Sfx_PowerUpGrab } from '../../src/constants/bitmasks'
import { DeathMusic, GroundMusic, Silence, StarPowerMusic } from '../../src/constants/bitmasks'
import { Sfx_GrowVine } from '../../src/constants/bitmasks'
import { A_Button, B_Button, Left_Dir, Right_Dir } from '../../src/constants/gameConstants'
import { Bloober, BuzzyBeetle, FlyCheepCheepFrenzy, Goomba, GreenKoopa, HammerBro, RedKoopa, Stop_Frenzy } from '../../src/constants/enemyIds'
import { NTSC_FRAME_RATE } from '../../src/constants/gameTimers'
import { GROUND_BRICK_COINS } from '../../src/constants/metatiles'
import { EnemySystem } from '../../src/enemies'
import { FireballSystem } from '../../src/fireballs'
import { MiscObjects } from '../../src/miscObjects'
import { PowerUpSlot } from '../../src/powerUps'
import { resolveMetatileByte } from '../../src/metatileResolver'
import { Nametable } from '../../src/nametableModel'
import { FloatingScore } from '../../src/scorePopup'
import { decodeTile } from '../../src/chrDecoder'
import { boxesOverlap, MarioPlayer, PlayerState } from '../../src/player'
import { GroundPaletteData } from '../../src/constants/palettes'
import { paletteColorToRGB, resolvePalettes } from '../../src/paletteModel'
import { createRandomRegister } from '../../src/randomRegister'
import { evaluateSpriteScanlines, normalEnemyEntries } from '../../src/spriteEvaluation'
import { composePowerUpTiles, composeSpriteQuad, renderBlockBounce, renderBrickChunk, renderExplosion, renderFireball, renderFireFlower, renderMushroom, renderPowerUpStar, renderScorePopup } from '../../src/spriteRenderer'
import { GameAudio } from '../../src/gameAudio'
import { WorldOneGame } from '../../src/worldOneGame'
import { VramBuffer1Budget } from '../../src/vramBuffer1Budget'
import { finishIntermission, stagedStandingRetry, flatGround, recordAudioSources, makeFireMario } from './helpers'

test('Mario lands on the mushroom cap but passes through the stem, which preserves cracked rock terrain', () => {
  const { header, areaType } = resolveAreaData(0, 0)
  const parser = createAreaColumnParser(Uint8Array.of(0xe6, 0x14, 0xfd),
    { ...header, terrainControl: 1, backgroundScenery: 0, areaStyle: 1 }, areaType, 0)
  for (let i = 0; i < 20; i++) {
    parser.parseColumn()
    if (i === 16) assert.deepEqual([...parser.metatileBuffer.slice(6)], [0x1a, 0x4f, 0x50, 0x50, 0x50, 0x54, 0x54])
    parser.incrementColumn()
  }
  const { blockBuffer } = parser
  assert.deepEqual([6, 7, 8, 12].map(row => blockBuffer.getMetatile(16, row)), [0x1a, 0, 0, 0x54])

  const player = new MarioPlayer(258, 94)
  player.state = PlayerState.Falling
  player.ySpeed = 2
  player.step(blockBuffer)
  assert.deepEqual([player.y, player.ySpeed, player.state], [96, 0, PlayerState.Grounded])
  player.y = 120
  player.state = PlayerState.Falling
  player.ySpeed = 2
  player.step(blockBuffer)
  assert.deepEqual([player.y, player.state], [122, PlayerState.Falling])
})

test('block buffer preserves collision IDs at each threshold and overwrites a reused bank', () => {
  const buffer = new BlockBuffer()
  const source = Uint8Array.of(0x0f, 0x10, 0x50, 0x51, 0x87, 0x88, 0xbf, 0xc0, 0x24, 0x25, 0x26, 0xc2, 0)
  buffer.writeColumn(0, source)
  buffer.writeColumn(16, new Uint8Array(13).fill(0x54))
  assert.deepEqual(Array.from(source, (_, row) => buffer.getMetatile(0, row)), [
    0, 0x10, 0, 0x51, 0, 0x88, 0xbf, 0xc0, 0x24, 0x25, 0x26, 0xc2, 0,
  ])

  buffer.writeColumn(32, new Uint8Array(13).fill(0x0f))
  assert.equal(buffer.getMetatile(32, 8), 0)
  assert.equal(buffer.getMetatile(0, 8), 0)
  assert.equal(buffer.getMetatile(16, 8), 0x54)
})

test('small Mario falls at NES fixed-point speed and lands off his right foot across a page boundary', () => {
  const blocks = new BlockBuffer()
  const ground = new Uint8Array(13)
  ground[11] = 0x54
  blocks.writeColumn(16, ground)
  const player = new MarioPlayer(0xf4, 0xa0)
  const positions: number[] = []

  for (let frame = 0; frame < 16; frame++) {
    player.step(blocks)
    positions.push(player.y)
  }

  assert.deepEqual(positions, [160, 160, 160, 160, 160, 161, 162, 163, 164, 165, 167, 168, 170, 172, 174, 176])
  assert.equal(player.state, PlayerState.Grounded)
  assert.equal(player.ySpeed, 0)
  assert.equal(player.yMoveForce, 0)
  assert.equal(player.yPositionFraction, 104)
  player.step(blocks)
  assert.equal(player.y, 0xb0)
  assert.equal(player.state, PlayerState.Grounded)
})

test('descending feet land at four pixels of overlap but impede horizontal motion at five', () => {
  const blocks = flatGround()
  for (const [direction, xSpeed] of [[Right_Dir, 0x10], [Left_Dir, -0x10]]) {
    for (const deep of [false, true]) {
      const player = new MarioPlayer(64, deep ? 179 : 178)
      player.state = PlayerState.Falling
      player.ySpeed = 1
      player.yMoveForce = 0x90
      player.yPositionFraction = 0xa0
      player.xSpeed = xSpeed
      player['xSpeedAbsolute'] = 0x10
      player['xMoveForce'] = 0x54
      player.xPositionFraction = 0x80

      player.step(blocks)

      assert.deepEqual([player.y, player.ySpeed, player.yMoveForce, player.yPositionFraction, player.state],
        deep ? [181, 1, 0xb8, 0x30, PlayerState.Falling] : [176, 0, 0, 0x30, PlayerState.Grounded])
      assert.deepEqual([player.x, player.xSpeed, player['xSpeedAbsolute'], player['xMoveForce'], player.xPositionFraction],
        [deep ? 64 : 64 + xSpeed / 16, deep ? 0 : xSpeed, 0x10, 0x54, 0x80])
      assert.deepEqual([player['collisionBits'], player.sideCollisionTimer],
        [(Left_Dir | Right_Dir) & ~(deep ? direction : 0), deep ? 0x10 : 0])
    }
  }

  const rising = new MarioPlayer(0x28, 0xb1)
  rising.state = PlayerState.Falling
  rising.ySpeed = -1
  rising.step(blocks)
  assert.equal(rising.y, 0xb0)
  assert.equal(rising.state, PlayerState.Falling)
})

test('left-foot contact with a collectible, invisible, or climbable tile does not land on the right foot', () => {
  const blocks = new BlockBuffer()
  const column = new Uint8Array(13)
  column[11] = 0x54
  blocks.writeColumn(3, column)

  for (const metatile of [0x24, VINE_METATILE, 0x5f, 0x60, 0xc2, 0xc3, 0xc5]) {
    column[11] = metatile
    blocks.writeColumn(2, column)
    const player = new MarioPlayer(0x28, 0xb0)
    player.step(blocks)
    assert.equal(player.state, PlayerState.Falling)
  }
})

test('the small-player head probe stops upward motion differently on solid and bumpable blocks', () => {
  const blocks = new BlockBuffer()
  const column = new Uint8Array(13)
  column[11] = 0x54

  for (const [metatile, expectedSpeed] of [[0x61, 1], [0xc0, 0], [0xc2, -4]]) {
    column[8] = metatile
    blocks.writeColumn(3, column)
    const player = new MarioPlayer(0x28, 0xb0)
    for (let frame = 0; frame < 4; frame++) player.step(blocks, A_Button)
    assert.equal(player.y, 160)
    assert.equal(player.ySpeed, -4)
    player.step(blocks, A_Button)
    assert.equal(player.y, 157)
    assert.equal(player.ySpeed, expectedSpeed)
  }
})

test('ordinary side contact stops movement and leaves the opposite direction usable', () => {
  const blocks = flatGround()
  const pipeColumn = new Uint8Array(13)
  pipeColumn[10] = 0x10
  pipeColumn[11] = 0x14
  blocks.writeColumn(4, pipeColumn)
  for (const [startX, approach, retreat, expectedX] of [
    [40, Right_Dir, Left_Dir, 50],
    [90, Left_Dir, Right_Dir, 78],
  ]) {
    const player = new MarioPlayer(startX, 176)
    for (let frame = 0; frame < 24; frame++) player.step(blocks, approach)
    assert.deepEqual([player.x, player.xSpeed, player.y], [expectedX, 0, 176])
    assert.equal(player.sideCollisionTimer, 0x10)
    for (let frame = 0; frame < 36; frame++) player.step(blocks, approach)
    assert.equal(player.x, expectedX)
    for (let frame = 0; frame < 12; frame++) player.step(blocks, retreat)
    assert.ok(retreat === Left_Dir ? player.x < expectedX : player.x > expectedX)
  }
})

test('wall contacts correct stationary or inward motion and preserve outward motion and fractions', () => {
  const blocks = flatGround()
  blocks.setMetatile(4, 10, 0x14)
  for (const [wall, contactX, inward] of [[Right_Dir, 51, 1], [Left_Dir, 77, -1]] as const) {
    for (const stepX of [inward, 0, -inward]) {
      const player = new MarioPlayer(contactX - stepX, 176)
      player.state = PlayerState.Falling
      player.xSpeed = stepX * 0x10
      player.xPositionFraction = 0xf0
      player['xMoveForce'] = 0x90
      player['xSpeedAbsolute'] = stepX === 0 ? 0x0a : 0x10
      player.sideCollisionTimer = 3
      const corrects = stepX * inward >= 0
      player.step(blocks)
      assert.deepEqual([
        player.x, player.xSpeed, player.sideCollisionTimer, player['collisionBits'],
        player['xSpeedAbsolute'], player['xMoveForce'], player.xPositionFraction,
      ], [
        corrects ? contactX - inward : contactX, corrects ? 0 : stepX * 0x10,
        corrects ? 0x10 : 2, (Left_Dir | Right_Dir) & ~wall, stepX === 0 ? 0x0a : 0x10, 0x90, 0xf0,
      ], `wall=${wall}, displacement=${stepX}`)

      if (corrects) {
        player.step(blocks)
        assert.deepEqual([player.x, player['xSpeedAbsolute'], player.sideCollisionTimer],
          [contactX - inward, 0, 0x0f])
      }
    }
  }
})

test('blocked directions survive outside the active Y page and reset after reentry', () => {
  const blocks = flatGround()
  blocks.setMetatile(4, 10, 0x14)
  for (const [edgeY, outward] of [[0, -1], [255, 1]]) {
    const player = new MarioPlayer(51, 176)
    player.step(blocks)
    assert.equal(player.rightBlocked, true)
    player.y = edgeY
    player.ySpeed = outward
    player.state = PlayerState.Falling

    player.step(blocks, Right_Dir)
    assert.deepEqual([player.x, player.y, player.rightBlocked], [50, edgeY + outward, true])
    player.step(blocks, Right_Dir)
    assert.equal(player.rightBlocked, true)
    assert.equal(player['xMoveForce'], 0)

    player.y = edgeY + outward
    player.ySpeed = -outward
    player.yMoveForce = player.yPositionFraction = 0
    player.step(blocks, Right_Dir)
    assert.deepEqual([player.x, player.y, player['xMoveForce'], player.rightBlocked], [50, edgeY, 0, false])
    player.step(blocks, Right_Dir)
    assert.notEqual(player['xMoveForce'], 0)
  }
})

test('World 1-1 first pipe starts at the object row and collides above the ground', () => {
  const area = resolveAreaData(0, 0)
  const parser = createAreaColumnParser(area.objectData, area.header, area.areaType, 0)
  for (let x = 0; x <= 39; x++) {
    parser.parseColumn()
    parser.incrementColumn()
  }
  const blocks = parser.blockBuffer
  assert.deepEqual([9, 10, 11].map(row => blocks.getMetatile(28, row)), [0x12, 0x14, 0x54])
  assert.deepEqual([9, 10, 11].map(row => blocks.getMetatile(29, row)), [0x13, 0x15, 0x54])
  assert.deepEqual([8, 9, 10, 11].map(row => blocks.getMetatile(38, row)), [0x12, 0x14, 0x14, 0x54])

  const player = new MarioPlayer(408, 176)
  for (let frame = 0; frame < 60; frame++) player.step(blocks, Right_Dir)
  assert.deepEqual([player.x, player.y], [434, 176])
})

test('wall turns are immediate but only sliding shells play a bump on the next sound pass', async t => {
  const sounds = recordAudioSources(t)
  for (const sliding of [false, true]) {
    for (const direction of [-1, 1]) {
      const id = sliding ? RedKoopa : Goomba
      const game = new WorldOneGame({
        ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x6b, 0x80 | id, 0xff),
      })
      const { attempt } = game
      attempt.scrollX = 128
      attempt.player.x = 300
      attempt.enemies.step(97, 0)
      const [enemy] = attempt.enemies['slots']
      assert.ok(enemy && 'shellChain' in enemy)
      const speed = direction * (sliding ? 0x30 : 8)
      Object.assign(enemy, { y: 120, xSpeed: speed, state: sliding ? 'sliding' : 'walking' })
      attempt['parser'].blockBuffer.setMetatile(direction === 1 ? 23 : 22, 6, 0x54)
      const audio = new GameAudio()
      await audio.activate()
      const firstSound = sounds.length
      const turn = game.step()
      audio.step(turn)
      assert.equal(turn?.squareOne, sliding ? Sfx_Bump : undefined)
      assert.equal(sounds.length, firstSound)
      assert.deepEqual([enemy.xSpeed, enemy.x, enemy.xPositionFraction, enemy.yMoveForce],
        [-speed, 352 + Math.floor(-direction * (sliding ? 1.5 : 0.5)), 128, 0x3d])
      const afterTurn = game.step()
      audio.step(afterTurn)
      assert.equal(afterTurn?.squareOne, undefined)
      assert.equal(enemy.xSpeed, -speed)
      assert.deepEqual(sounds.slice(firstSound).map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), sliding ? [2] : [])
    }
  }
})

test('a shell can defeat Goombas in either slot order without scoring the same target twice', () => {
  for (const shellFirst of [true, false]) {
    const data = shellFirst ? Uint8Array.of(0x6b, 0x80, 0x8b, 6, 0xff) : Uint8Array.of(0x6b, 0x86, 0x8b, 0, 0xff)
    const blocks = flatGround()
    const player = new MarioPlayer(shellFirst ? 352 : 384, 161)
    const enemies = new EnemySystem(data, blocks, 0, cue => player.queueSquareOneCue(cue))
    player.state = PlayerState.Jumping
    player.ySpeed = 2
    enemies.step(97, 0, player)
    const hitFrame = shellFirst ? 13 : 17
    for (let frame = 2; frame <= hitFrame; frame++) {
      if (frame === 3) player.x = 320
      if (frame === 6) {
        player.x = shellFirst ? 344 : 392
        player.y = 176
        player.ySpeed = 0
        player.state = PlayerState.Falling
        player.step(blocks)
      }
      if (frame === 7) player.x = shellFirst ? 330 : 403
      enemies.step(160, 0, player)
      const cue = player.takeSquareOneCue()
      if (frame === hitFrame) assert.equal(cue, Sfx_EnemySmack)
      if (frame === hitFrame - 1) assert.equal(enemies.score, 400)
    }
    assert.equal(enemies.score, 400)
    assert.equal(enemies.sprites.some(sprite => sprite.flipV), false)
    assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), shellFirst ? [3, 4] : [3])
    enemies.step(160, 0, player)
    assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), shellFirst ? [3, 4] : [4, 3])
    const defeated = enemies.sprites.find(sprite => sprite.flipV)
    assert.ok(defeated)
    assert.equal(defeated.y, shellFirst ? 189 : 192)
    assert.equal(defeated.flipH, !shellFirst)
    for (let frame = 0; frame < 60; frame++) enemies.step(160, 0, player)
    assert.equal(enemies.sprites.some(sprite => sprite.flipV), false)
    assert.equal(enemies.score, 900)
    assert.equal(player.isDying, false)
    assert.equal(player.takeSquareOneCue(), undefined)
  }
})

test('a moving shell defeats a winged Red Paratroopa in either slot order for one chain award', () => {
  for (const shellFirst of [true, false]) {
    const data = shellFirst ? Uint8Array.of(0x6b, 0x80, 0x8b, 0x0f, 0xff) : Uint8Array.of(0x6b, 0x8f, 0x8b, 0, 0xff)
    const blocks = flatGround()
    const player = new MarioPlayer(shellFirst ? 352 : 384, 161)
    const enemies = new EnemySystem(data, blocks, 0, cue => player.queueSquareOneCue(cue))
    player.state = PlayerState.Jumping
    player.ySpeed = 2
    enemies.step(97, 0, player)
    enemies.step(160, 0, player)
    player.x = 320
    for (let frame = 3; frame <= 5; frame++) enemies.step(160, 0, player)
    player.x = shellFirst ? 344 : 392
    player.y = 176
    player.ySpeed = 0
    player.state = PlayerState.Falling
    player.step(blocks)
    enemies.step(160, 0, player)
    assert.equal(enemies.score, 0)
    assert.equal(player.takeSquareOneCue(), Sfx_EnemySmack)
    player.x = shellFirst ? 330 : 403
    let impactFrame = 7
    for (; impactFrame <= 19; impactFrame++) {
      enemies.step(160, 0, player)
      if (enemies.redParatroopas.length === 0) break
      assert.equal(enemies.score, impactFrame < 11 ? 0 : 400)
    }
    assert.equal(impactFrame, 13)
    assert.equal(enemies.score, 400)
    assert.equal(player.takeSquareOneCue(), Sfx_EnemySmack)
    assert.ok(enemies.sprites.some(sprite => sprite.koopa?.startsWith('wing')))
    assert.equal(enemies.scorePopups.some(popup => popup.scoreCode === 4), shellFirst)
    enemies.step(160, 0, player)
    assert.ok(enemies.sprites.some(sprite => sprite.red && sprite.koopa === 'upsideDownShell'))
    assert.ok(enemies.scorePopups.some(popup => popup.scoreCode === 4))
    for (let frame = 0; frame < 20; frame++) enemies.step(160, 0, player)
    assert.equal(enemies.score, 900)
    assert.equal(player.takeSquareOneCue(), undefined)
  }
})

test('ordinary Koopa contact reverses only the walker and latches until the pair separates', () => {
  for (const flyerFirst of [true, false]) {
    const data = flyerFirst
      ? Uint8Array.of(0x6b, 0x8f, 0x6b, 0, 0xff)
      : Uint8Array.of(0x6b, 0x80, 0x6b, 0x0f, 0xff)
    const enemies = new EnemySystem(data, flatGround())
    enemies.step(97, 0)
    const poses = () => [enemies.sprites.find(s => !s.red)?.flipH, enemies.sprites.find(s => s.red)?.flipH]
    enemies.step(160, 0)
    assert.deepEqual(poses(), [true, true])
    enemies.step(160, 0) // odd contact frame still draws original facing
    assert.deepEqual(poses(), [true, true])
    for (let frame = 4; frame <= 7; frame++) {
      enemies.step(160, 0)
      assert.deepEqual(poses(), [false, true])
    }
    assert.equal(enemies.redParatroopas[0].x, 352)
    assert.equal(enemies.score, 0)
  }
})

test('opposing sliding shells both lose, but only the higher slot advances its score chain', () => {
  for (const [higherChain, chainCode, points, lives] of [[1, 5, 1000, 0], [7, 0x0b, 200, 1]]) {
    const lowerRed = higherChain === 7
    const lowerId = lowerRed ? RedKoopa : GreenKoopa
    const higherId = lowerRed ? GreenKoopa : RedKoopa
    const player = new MarioPlayer(353, 145)
    const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80 | lowerId, 0x6b, higherId, 0xff), flatGround(), 0,
      cue => player.queueSquareOneCue(cue))
    enemies.step(97, 0, player)
    const [lower, higher] = enemies['slots']
    assert.ok(lower && 'shellChain' in lower && higher && 'shellChain' in higher)
    Object.assign(lower, { state: 'sliding', x: 356, xSpeed: 0x30, shellChain: 2, enemyContacts: 0x40 })
    Object.assign(higher, { state: 'sliding', x: 350, xSpeed: -0x30, shellChain: higherChain })

    const advance = () => enemies.step(160, 0, player)
    advance()
    assert.deepEqual([lower.x, higher.x, enemies.score], [359, 347, 0])
    // The boxes touch at X=361 before the lower shell moves three pixels clear.
    advance()
    assert.deepEqual([lower.state, lower.x, lower.y, lower.xSpeed, lower.ySpeed, lower.shellChain],
      ['defeated', 362, 182, 0x10, -3, 2])
    assert.deepEqual([higher.state, higher.x, higher.y, higher.xSpeed, higher.ySpeed, higher.shellChain],
      ['defeated', 346, 179, -0x10, -3, higherChain + 1])
    assert.deepEqual(enemies.sprites.map(sprite => sprite.koopa), ['shell', 'shell'])
    assert.deepEqual(enemies.scorePopups, [{ x: 187, y: 173, scoreCode: 2 }])
    assert.deepEqual([enemies.score, enemies.extraLives, player.takeSquareOneCue()], [0, 0, Sfx_EnemySmack])

    advance()
    assert.deepEqual(enemies.sprites.map(({ x, y, koopa, red }) => [x, y, koopa, !!red]),
      [[202, 190, 'upsideDownShell', lowerRed], [186, 187, 'upsideDownShell', !lowerRed]])
    assert.deepEqual([lower.x, lower.y, higher.x, higher.y], [363, 179, 345, 176])
    assert.deepEqual(enemies.scorePopups, [{ x: 187, y: 173, scoreCode: chainCode }, { x: 187, y: 172, scoreCode: 2 }])
    for (let frame = 5; frame <= 10; frame++) {
      advance()
      assert.deepEqual([enemies.score, enemies.extraLives], [frame < 8 ? 0 : frame === 8 ? 200 : points, frame < 9 ? 0 : lives])
      assert.equal(player.takeSquareOneCue(), undefined)
    }
  }
})

test('staged opposing shells use odd initialized frames and retain their slot-ordered awards', () => {
  const game = stagedStandingRetry({
    ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x6b, 0x80 | GreenKoopa, 0x6b, RedKoopa, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  attempt.scrollX = 97
  player.x = 300
  game.step()
  const [lower, higher] = enemies['slots']
  assert.ok(lower && 'shellChain' in lower && higher && 'shellChain' in higher)
  Object.assign(lower, { state: 'sliding', x: 356, xSpeed: 0x30, shellChain: 2, enemyContacts: 0x40 })
  Object.assign(higher, { state: 'sliding', x: 350, xSpeed: -0x30, shellChain: 1 })
  attempt.scrollX = 160

  assert.equal(game.step()?.squareOne, undefined)
  assert.deepEqual([lower.state, lower.x, higher.state, higher.x], ['sliding', 359, 'sliding', 347])
  assert.equal(game.step()?.squareOne, Sfx_EnemySmack)
  assert.deepEqual([lower.state, lower.x, higher.state, higher.x], ['defeated', 362, 'defeated', 348])
  assert.deepEqual([lower.shellChain, higher.shellChain], [2, 2])
  assert.deepEqual(enemies.sprites.map(sprite => sprite.koopa), ['shell', 'shell'])
  assert.deepEqual(enemies.scorePopups, [{ x: 187, y: 173, scoreCode: 2 }])

  game.step()
  assert.deepEqual(enemies.scorePopups, [{ x: 187, y: 173, scoreCode: 5 }, { x: 187, y: 172, scoreCode: 2 }])
  for (let phase = 175; phase <= 180; phase++) {
    game.step()
    assert.equal(game.score, phase < 178 ? 0 : phase === 178 ? 200 : 1000)
    assert.equal(game.hudScore, phase < 179 ? 0 : phase === 179 ? 200 : 1000)
  }
})

test('a shell-chain life credits five ticks after the popup and plays on the next sound pass', async t => {
  const sounds = recordAudioSources(t)
  for (const shellFirst of [true, false]) {
    const sources = { areaData: [], enemyData: [] }
    const data = shellFirst ? Uint8Array.of(0x6b, 0x80, 0x6b, Goomba, 0xff)
      : Uint8Array.of(0x6b, 0x80 | Goomba, 0x6b, GreenKoopa, 0xff)
    registerAreaData(sources, 0x25, Uint8Array.of(0xd0, 1, 0xfd), data)
    const game = new WorldOneGame(getAreaDataAddrs(0x25, sources), sources)
    const { attempt } = game
    const { enemies, player } = attempt
    game.attempt.scrollX = 97
    player.x = 140
    game.step()
    game.attempt.scrollX = 128
    player.x = 300
    const shell = enemies['slots'][shellFirst ? 0 : 1]
    assert.ok(shell && 'shellChain' in shell)
    Object.assign(shell, { state: 'sliding', xSpeed: 0x30, shellChain: 7 })
    const firstPopup = shellFirst ? 3 : 4
    const lifeFrame = firstPopup + 5
    const audio = new GameAudio()
    await audio.activate()
    const firstSound = sounds.length
    for (let frame = 2; frame <= lifeFrame + 1; frame++) {
      const staged = enemies.scorePopups.slice()
      const cue = game.step()
      audio.step(cue)
      assert.equal(shell.shellChain, frame < 3 ? 7 : 8)
      assert.equal(enemies.scorePopups.some(popup => popup.scoreCode === 0x0b), frame >= firstPopup)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.enemyScoreSprites.some(popup => popup.scoreCode === 0x0b), frame > firstPopup)
      assert.equal(game.lives, frame < lifeFrame ? 3 : 4)
      assert.equal(game.score, 0)
      assert.equal(cue?.squareOne, frame === 3 ? Sfx_EnemySmack : undefined)
      assert.equal(cue?.squareTwo, frame === lifeFrame ? Sfx_ExtraLife : undefined)
      if (frame === lifeFrame) assert.equal(sounds.length, firstSound + 1)
    }
    assert.deepEqual(sounds.slice(firstSound).map(note => 1 + Math.round(note.startedAt! * NTSC_FRAME_RATE)), [4, lifeFrame + 1])
  }
})

test('shell kicks and Star defeats move immediately but play the shared smack on the next pass', async t => {
  const sounds = recordAudioSources(t)
  for (const [star, id, state, score] of [[false, GreenKoopa, 'sliding', 400], [true, Goomba, 'defeated', 100]] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x6b, 0x80 | id, 0xff),
    })
    const { attempt } = game
    const { player, enemies } = attempt
    attempt.scrollX = 97
    player.x = 140
    game.step()
    Object.assign(attempt, { scrollX: 128, spriteX: 216 })
    player.x = 344
    const enemy = enemies['slots'][0]
    assert.ok(enemy && 'shellChain' in enemy)
    if (star) player.startStarInvincibility()
    else Object.assign(enemy, { state: 'stunned', intervalTimer: 16, xSpeed: 0 })
    const audio = new GameAudio()
    await audio.activate()
    const firstSound = sounds.length
    const step = () => {
      const cue = game.step()
      audio.step(cue)
      return cue
    }

    assert.equal(step()?.squareOne, Sfx_EnemySmack)
    assert.deepEqual([enemy.state, enemy.xSpeed, game.score, sounds.length],
      [state, star ? 0x10 : 0x30, 0, firstSound])
    for (let tick = 2; tick <= 7; tick++) {
      assert.equal(step()?.squareOne, undefined)
      assert.deepEqual([game.score, game.hudScore], [tick >= 6 ? score : 0, tick === 7 ? score : 0])
      assert.deepEqual(sounds.slice(firstSound).map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [2])
    }
  }
})

test('shell chains award the seven point tiers before granting an extra life', () => {
  const data = Uint8Array.of(
    0x6b, 0x80, 0x8b, 6, 0xab, 6, 0xcb, 6, 0xeb, 6,
    0x0b, 0x86, 0x2b, 6, 0x4b, 6, 0x6b, 6, 0x8b, 6, 0xab, 6,
    0xcb, 6, 0xeb, 6, 0x0b, 0x86, 0x2b, 6, 0x4b, 6, 0xff,
  )
  const blocks = flatGround()
  const enemies = new EnemySystem(data, blocks)
  const player = new MarioPlayer(352, 161)
  player.state = PlayerState.Jumping
  player.ySpeed = 2
  enemies.step(97, 0, player)
  const scores: number[] = []
  let previous = 0
  let firstLifePopup: number | undefined
  for (let frame = 2; frame <= 122; frame++) {
    if (frame === 3) player.x = 320
    if (frame === 6) {
      player.x = 344
      player.y = 176
      player.ySpeed = 0
      player.state = PlayerState.Falling
      player.step(blocks)
    }
    if (frame === 7) player.y = 30
    enemies.step(150 + Math.max(0, frame - 7) * 3, 0, player)
    if (enemies.score !== previous) {
      scores.push(enemies.score - previous)
      previous = enemies.score
    }
    if (enemies.scorePopups.some(popup => popup.scoreCode === 0x0b)) firstLifePopup ??= frame
    assert.equal(enemies.extraLives, firstLifePopup !== undefined && frame >= firstLifePopup + 5 ? 1 : 0)
  }
  assert.deepEqual(scores, [400, 500, 800, 1000, 2000, 4000, 5000, 8000])
  assert.equal(enemies.extraLives, 1)
})

test('a stomp popup stays at its hit-time screen X and rises for 48 ticks even during a player freeze', () => {
  const blocks = flatGround()
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80, 0xff), blocks)
  const player = new MarioPlayer(352, 161)
  player.state = PlayerState.Jumping
  player.ySpeed = 2
  enemies.step(97, 0, player)
  enemies.step(128, 0, player)
  assert.deepEqual(enemies.scorePopups, [{ x: 224, y: 175, scoreCode: 1 }])

  player.growFromMushroom()
  enemies.step(150, 0, player)
  assert.equal(enemies.sprites[0].x, 202)
  assert.deepEqual(enemies.scorePopups, [{ x: 224, y: 174, scoreCode: 1 }])
  for (let frame = 4; frame <= 49; frame++) enemies.step(150, 0, player)
  assert.deepEqual(enemies.scorePopups, [{ x: 224, y: 128, scoreCode: 1 }])
  enemies.step(150, 0, player)
  assert.deepEqual(enemies.scorePopups, [])
  assert.equal(enemies.score, 100)
})

test('an even-tick stomp bounces Mario and draws the Goomba flattened through its expiry tick', () => {
  const blocks = flatGround()
  const enemies = new EnemySystem(resolveAreaData(0, 0).enemyData, blocks)
  const player = new MarioPlayer(341, 166)
  player.state = PlayerState.Jumping
  player.ySpeed = 2

  enemies.step(96, 0, player)
  enemies.step(96, 0, player)
  enemies.step(120, 0, player)
  assert.equal(enemies.score, 0)
  assert.equal(player.ySpeed, 2)
  assert.equal(player.takeSquareOneCue(), undefined)
  enemies.step(120, 0, player)
  assert.equal(enemies.score, 0)
  assert.equal(enemies.scorePopups[0]?.scoreCode, 1)
  assert.equal(player.ySpeed, -4)
  assert.equal(player.takeSquareOneCue(), Sfx_EnemyStomp)
  assert.equal(player.isDying, false)
  assert.equal(enemies.sprites[0].flattened, undefined)

  player.step(blocks)
  assert.equal(player.y, 162)
  for (let frame = 5; frame <= 43; frame++) {
    enemies.step(120, 0, player)
    assert.deepEqual(enemies.sprites, [{ x: 231, y: 201, flipH: false, flattened: true }])
    assert.equal(enemies.score, frame < 9 ? 0 : 100)
  }
  enemies.step(120, 0, player)
  assert.equal(enemies.sprites.length, 0)
  assert.deepEqual(enemies.scorePopups, [])
  assert.equal(enemies.score, 100)
  assert.equal(player.takeSquareOneCue(), undefined)
})

test('enemy stomps play before the flattened or shell upload without moving the credit', async t => {
  const sounds = recordAudioSources(t)
  for (const id of [Goomba, GreenKoopa]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x6b, 0x80 | id, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    attempt.scrollX = 97
    player.x = 140
    game.step()
    Object.assign(attempt, { scrollX: 128, spriteX: 224 })
    Object.assign(player, { x: 352, y: 164, state: PlayerState.Jumping, ySpeed: 2 })
    const audio = new GameAudio()
    await audio.activate()
    const firstSound = sounds.length
    const step = () => {
      const cue = game.step()
      audio.step(cue)
      return cue
    }

    assert.equal(step()?.squareOne, Sfx_EnemyStomp)
    assert.deepEqual([player.ySpeed, game.score, enemies.scorePopups[0]?.scoreCode], [-4, 0, 1])
    assert.equal(sounds.length, firstSound)
    assert.deepEqual(attempt.enemySprites, [])
    const contactSprites = enemies.sprites.slice()
    assert.equal(step()?.squareOne, undefined)
    assert.deepEqual(attempt.enemySprites, contactSprites)
    assert.equal(enemies.scorePopupOamOffset(attempt.enemyScoreSprites[0]), enemies.spriteOamOffset(contactSprites[0]))
    assert.equal(attempt.enemySprites[0]?.flattened, undefined)
    assert.notEqual(attempt.enemySprites[0]?.koopa, 'shell')
    assert.equal(id === Goomba ? enemies.sprites[0].flattened : enemies.sprites[0].koopa, id === Goomba ? true : 'shell')
    assert.deepEqual(sounds.slice(firstSound).map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [2])

    for (let tick = 3; tick <= 7; tick++) {
      const stagedSprites = enemies.sprites.slice()
      assert.equal(step()?.squareOne, undefined)
      assert.deepEqual(attempt.enemySprites, stagedSprites)
      assert.deepEqual([game.score, game.hudScore], [tick >= 6 ? 100 : 0, tick === 7 ? 100 : 0])
    }
    assert.equal(sounds.length, firstSound + 1)
  }
})

test('alternate score writes share the explosion and block bank without losing either award', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x6b, 0x80 | HammerBro, 0x7b, GreenKoopa, 0xff),
  })
  const { attempt } = game
  const { enemies, player, blockObjects, fireballs } = attempt
  attempt.scrollX = 97
  player.x = 137
  game.step()
  const [bro, koopa] = enemies['slots']
  assert.ok(bro && koopa && 'screenX' in bro && 'screenX' in koopa)
  Object.assign(bro, { x: 258, y: 96, defeated: true })
  Object.assign(koopa, { x: 330, y: 96 })
  enemies['queuePoints'](bro, 6, 104, 145)
  enemies['queuePoints'](koopa, 3, 104, 213)
  Object.assign(player, { big: true, status: 'fire' })
  Object.assign(fireballs['slots'][0], { state: 0x80, x: 253, y: 104 })
  const offsets = (popups: typeof attempt.enemyScoreSprites) => popups.map(popup => [popup.x, enemies.scorePopupOamOffset(popup)])

  game.step()
  assert.deepEqual(offsets(enemies.scorePopups), [[145, 0xa0], [213, 0xa0]])
  assert.deepEqual(attempt.enemyScoreSprites, [])
  assert.deepEqual(attempt.fireballDraw.sprites, [])
  game.step()
  assert.deepEqual(offsets(attempt.enemyScoreSprites), [[213, 0xa0]])
  assert.deepEqual(attempt.fireballDraw, {
    scrollX: 97, sprites: [{ kind: 'explosion', x: 253, y: 104, frame: 0, oamOffset: 0xa0 }],
  })
  assert.equal(blockObjects.tryHit(12, 6, 0x51, true), 'shattered')
  game.step()
  game.step()
  assert.deepEqual(offsets(attempt.enemyScoreSprites), [[213, 0x68]])
  assert.deepEqual(attempt.fireballDraw.sprites, [])
  assert.equal(fireballs.sprites[0]?.kind, 'explosion', 'the block replaces the upload, not the live explosion')
  for (let tick = 6; tick <= 19; tick++) {
    game.step()
    assert.deepEqual([game.score, game.hudScore], [tick < 7 ? 50 : 1450, tick < 8 ? 50 : 1450])
  }

  assert.equal(blockObjects.tryHit(13, 6, 0x51), 'bumped')
  game.step()
  assert.deepEqual(offsets(enemies.scorePopups), [[145, 0xa0], [213, 0xa0]])
  game.step()
  assert.deepEqual(attempt.enemyScoreSprites, [], 'older debris writes the selected alternate pair after both scores')
  assert.equal(game.score, 1450)
})

test('staged normal enemies stomp on even initialized frames and preserve the popup delay', () => {
  for (const id of [Goomba, GreenKoopa, BuzzyBeetle]) {
    const game = stagedStandingRetry({
      ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x4b, 0x80 | id, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    attempt.scrollX = 65
    player.x = 140
    game.step()
    attempt.scrollX = 100
    game.step()
    Object.assign(player, { x: 316, y: 167, ySpeed: 2, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })

    assert.equal(game.step()?.squareOne, undefined)
    assert.deepEqual([player.ySpeed, enemies.scorePopups.length], [2, 0])
    assert.equal(game.step()?.squareOne, Sfx_EnemyStomp)
    assert.deepEqual([player.ySpeed, enemies.scorePopups[0]?.scoreCode, game.score], [-4, 1, 0])
    assert.notEqual(enemies.sprites[0].flattened, true)
    assert.notEqual(enemies.sprites[0].koopa, 'shell')

    game.step()
    assert.equal(id === Goomba ? enemies.sprites[0].flattened : enemies.sprites[0].koopa, id === Goomba ? true : 'shell')
    for (let phase = 176; phase <= 180; phase++) {
      game.step()
      assert.deepEqual([game.score, game.hudScore], [phase >= 179 ? 100 : 0, phase === 180 ? 100 : 0])
    }
  }
})

test('normal enemy contact on land requires descent or a live stomp timer, even when Mario is high enough', () => {
  for (const id of [GreenKoopa, BuzzyBeetle, RedKoopa, Goomba]) {
    for (const [ySpeed, timer, stomped, scoreCode] of [
      [0, 0, false, undefined], [-1, 1, false, undefined], [-1, 2, true, 2], [1, 0, true, 1],
    ] as const) {
      const player = new MarioPlayer(352, 171)
      const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80 | id, 0xff), flatGround())
      enemies.step(97, 0)
      player.ySpeed = ySpeed
      enemies['stompTimer'] = timer
      enemies.step(128, 0, player)
      assert.deepEqual([player.isDying, player.takeSquareOneCue(), enemies.scorePopups[0]?.scoreCode],
        [!stomped, stomped ? Sfx_EnemyStomp : undefined, scoreCode], `id=${id}, ySpeed=${ySpeed}, timer=${timer}`)
    }
  }
})

test('normal enemies hurt Mario underwater before the stomp or shell kick branches', () => {
  for (const restingShell of [false, true]) {
    const player = new MarioPlayer(352, 171, 'small', true)
    const id = restingShell ? GreenKoopa : Goomba
    const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80 | id, 0xff), flatGround(), 0, undefined, AreaType.Water)
    enemies.step(97, 0)
    const [enemy] = enemies['slots']
    assert.ok(enemy && 'shellChain' in enemy)
    if (restingShell) {
      enemy.state = 'stunned'
      enemy.intervalTimer = 0x10
    }
    player.ySpeed = 1
    enemies.step(128, 0, player)
    assert.equal(player.isDying, true)
    assert.equal(player.takeSquareOneCue(), undefined)
    assert.deepEqual(enemies.scorePopups, [])
  }
})

test('a second Goomba on the same tick extends the stomp chain rather than hurting Mario', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0x6b, 0x06, 0xff), flatGround())
  const player = new MarioPlayer(342, 173)
  player.ySpeed = 1
  enemies.step(97, 0, player)
  enemies.step(120, 0, player)

  assert.equal(player.isDying, false)
  assert.equal(player.ySpeed, -4)
  assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), [1, 3])
  assert.equal(enemies.score, 0)
  for (let frame = 3; frame <= 8; frame++) {
    enemies.step(120, 0, player)
    assert.equal(enemies.score, frame < 7 ? 0 : 500)
  }
})

test('erasing a flattened Goomba on its credit tick drops the unpaid stomp popup', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0xff), flatGround())
  const player = new MarioPlayer(352, 166)
  player.state = PlayerState.Jumping
  player.ySpeed = 2
  enemies.step(97, 0, player)
  for (let frame = 2; frame <= 6; frame++) enemies.step(128, 0, player)
  assert.equal(enemies.scorePopups[0]?.scoreCode, 1)
  assert.equal(enemies.score, 0)
  enemies.step(430, 0)
  assert.equal(enemies['slots'][0], undefined)
  assert.deepEqual(enemies.scorePopups, [])
  for (let frame = 8; frame <= 13; frame++) enemies.step(430, 0)
  assert.equal(enemies.score, 0)
})

test('side contact freezes the small player before the death arc and ignores movement input', () => {
  const blocks = flatGround()
  const enemies = new EnemySystem(resolveAreaData(0, 0).enemyData, blocks)
  const player = new MarioPlayer(342, 176)
  player.xSpeed = 24
  enemies.step(97, 0, player)
  enemies.step(120, 0, player)
  assert.equal(player.isDying, true)
  assert.notEqual(player.takeSquareOneCue(), Sfx_EnemyStomp)
  assert.equal(enemies.score, 0)
  assert.equal(player.xSpeed, 0)
  for (let frame = 0; frame < 15; frame++) player.step(blocks, A_Button | Right_Dir)
  assert.equal(player.y, 176)
  player.step(blocks, A_Button | Right_Dir)
  assert.deepEqual([player.x, player.y], [342, 172])
  for (let frame = 0; frame < 120; frame++) player.step(blocks, A_Button | Right_Dir)
  assert.ok(player.y > 240)
  assert.equal(player.x, 342)
})

test('fatal contact with the first Goomba requests death music once before the death arc', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  const { attempt } = game
  for (let frame = 1; frame < 190; frame++) assert.equal(game.step(Right_Dir)?.eventMusic, undefined)
  assert.equal(attempt.player.isDying, false)
  const { x, artwork: { pose } } = attempt.playerSprite
  const contact = game.step(Right_Dir)
  assert.deepEqual([contact?.eventMusic, contact?.queueForNextSoundPass], [DeathMusic, true])
  assert.deepEqual([attempt.player.isDying, attempt.player.y, game.lives], [true, 176, 3])
  assert.equal(attempt.playerArtwork.isDying, true)
  assert.deepEqual([attempt.playerSprite.x, attempt.playerSprite.artwork.pose, attempt.playerSprite.artwork.isDying],
    [x, pose, false])
  const contactSpriteX = attempt.spriteX
  assert.equal(game.step(Right_Dir), undefined)
  assert.deepEqual([attempt.playerSprite.x, attempt.playerSprite.y, attempt.playerSprite.artwork.isDying],
    [contactSpriteX, 176, true])
  for (let frame = 1; frame < 400 && game.screen === 'playing'; frame++) {
    const cue = game.step(Right_Dir)?.eventMusic
    assert.equal(cue, game.screen === 'retry' ? Silence : undefined)
  }
  assert.deepEqual([game.screen, game.lives], ['retry', 2])
  assert.equal(game.step()?.eventMusic, undefined)
})

test('fatal hammer and cannon hits upload the live draw before the stationary death pose', () => {
  for (const hazard of ['hammer', 'cannon']) {
    const game = new WorldOneGame({ ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0xff) })
    const { attempt } = game
    const { player, enemies, blockObjects: { miscObjects } } = attempt
    if (hazard === 'hammer') {
      assert.equal(miscObjects.spawnHammer({ x: 100, y: 100, movingDirection: Right_Dir, throwingHammer: true }, 1, () => false), true)
      for (let tick = 0; tick < 16; tick++) game.step()
      Object.assign(player, { x: 100, y: 56, state: PlayerState.Falling })
    } else {
      attempt.scrollX = 100
      player.x = 140
      enemies.registerCannon({ x: 320, y: 144 })
      for (let tick = 0; tick < 3; tick++) game.step()
      assert.equal(enemies.cannonBills[0]?.launched, true)
      Object.assign(player, { x: 312, y: 128, state: PlayerState.Falling })
    }

    const previousX = attempt.spriteX
    const cue = game.step()
    assert.deepEqual([cue?.eventMusic, cue?.queueForNextSoundPass, player.isDying, player.isFrozen],
      [DeathMusic, true, true, true], hazard)
    const hitPosition = [attempt.spriteX, player.y]
    assert.deepEqual([attempt.playerSprite.x, attempt.playerSprite.artwork.isDying], [previousX, false])
    assert.deepEqual([attempt.playerArtwork.pose, attempt.playerArtwork.isDying], ['walk1', false])

    assert.equal(game.step(), undefined)
    assert.equal(attempt.playerArtwork.isDying, true)
    assert.deepEqual([attempt.playerSprite.x, attempt.playerSprite.y, attempt.playerSprite.artwork.isDying],
      [...hitPosition, false])
    assert.equal(game.step(), undefined)
    assert.deepEqual([attempt.playerSprite.x, attempt.playerSprite.y, attempt.playerSprite.artwork.isDying],
      [...hitPosition, true])
  }
})

test('a brick bump stages blank VRAM and a collision marker, then restores the original tile', () => {
  const blocks = flatGround()
  const world = new Nametable(64)
  const objects = new BlockObjects(blocks, world)
  const brick = resolveMetatileByte(0x51)
  const column = 15, row = 7
  blocks.setMetatile(column, row, 0x51)
  world.setMetatile(column, row + 2, brick.tiles, brick.paletteIndex)

  assert.equal(objects.tryHit(column, row, 0x51), 'bumped')
  assert.equal(blocks.getMetatile(column, row), 0x23)
  assert.equal(objects.tryHit(column + 1, row, 0xc0), undefined)
  objects.step(0)
  assert.equal(world.getTile(30, 18), 0x145)
  assert.equal(objects.sprite, undefined)

  const trajectory = []
  for (let frame = 1; frame <= 14; frame++) {
    objects.upload()
    assert.equal(world.getTile(30, 18), 0x124)
    assert.equal(world.getPalette(30, 18), 1)
    trajectory.push(objects.sprite?.y)
    objects.step(frame)
    assert.equal(blocks.getMetatile(column, row), frame === 14 ? 0x51 : 0x23)
  }
  assert.deepEqual(trajectory, [142, 140, 138, 137, 137, 136, 136, 136, 137, 138, 139, 140, 142, 144])

  objects.upload()
  assert.equal(objects.sprite, undefined)
  assert.equal(world.getTile(30, 18), 0x145)
  assert.equal(world.getTile(31, 19), 0x147)
  assert.equal(objects.score, 0)
  assert.equal(objects.coins, 0)
})

test('block bounces use the area’s brick tiles and keep used-block quadrant flips', () => {
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const [ground, used, tiles, paletteIndex] of [
    [true, false, [0x85, 0x85, 0x86, 0x86], 3],
    [false, false, [0x86, 0x86, 0x86, 0x86], 3],
    [true, true, [0x87, 0x87, 0x87, 0x87], 3],
    [false, true, [0x87, 0x87, 0x87, 0x87], 1],
  ] as const) {
    const actual = new Array<string | undefined>(256).fill(undefined)
    const canvas = {
      fillStyle: '',
      fillRect(x: number, y: number) { actual[y * 16 + x - 1] = this.fillStyle },
    }
    renderBlockBounce(canvas, 1, 0, palettes, used, ground)

    const expected = new Array<string | undefined>(256).fill(undefined)
    for (const [i, tile] of tiles.entries()) {
      const pixels = decodeTile(tile)
      const right = (i & 1) !== 0
      const bottom = i >= 2
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const index = pixels[(used && bottom ? 7 - y : y) * 8 + (used && right ? 7 - x : x)]
          if (index !== 0) {
            const rgb = paletteColorToRGB(palettes.sprite[paletteIndex][index])
            expected[(y + Number(bottom) * 8) * 16 + x + Number(right) * 8] = `rgb(${rgb.join(',')})`
          }
        }
      }
    }
    assert.deepEqual(actual, expected, `ground=${ground}, used=${used}`)
  }
})

test('block bounce edges hide whole sprite columns before canvas clipping', () => {
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const [x, visible] of [
    [-8, []], [-7, [1, 8]], [-1, [7, 14]], [0, [8, 15]],
    [1, [1, 16]], [247, [247, 255]], [248, [248, 255]], [255, [255, 255]], [256, []],
  ] as const) {
    const pixels = new Set<number>()
    const canvas = {
      fillStyle: '',
      fillRect(px: number) { if (px >= 0 && px < 256) pixels.add(px) },
    }
    renderBlockBounce(canvas, x, 100, palettes, false, true)
    const expected = visible.length === 0 ? [] : Array.from({ length: visible[1] - visible[0] + 1 }, (_, i) => visible[0] + i)
    assert.deepEqual([...pixels].sort((a, b) => a - b), expected, `screen X=${x}`)
  }
})

test('a left-edge bounce keeps the right column addresses and draws only admitted rows', () => {
  const crowd = [0x30, 0x48, 0x60].flatMap((offset, i) =>
    normalEnemyEntries(offset, 64 + i * 32, 100, []))
  crowd.push(...normalEnemyEntries(0x78, 184, 80, []))
  const base = 0xd8
  const entries = composeSpriteQuad(0, 100, base).flatMap(({ oamOffset, y }) =>
    oamOffset === undefined ? [] : [{ oamOffset, y }])
  const rows = evaluateSpriteScanlines([...crowd, ...entries]).subarray(base >> 2, (base >> 2) + 4)
  assert.deepEqual(Array.from(rows), [0, 0xf0, 0, 0xff])
  const pixels = new Set<number>()
  const canvas = { fillStyle: '', fillRect(x: number, y: number) { pixels.add(y * 256 + x) } }
  renderBlockBounce(canvas, 0, 100, resolvePalettes(GroundPaletteData, 0x22), true, true, rows)
  const expected = [100, 108].flatMap((top, quadrant) => Array.from(decodeTile(0x87)).flatMap((color, i) => {
    const row = quadrant === 0 ? i >> 3 : 7 - (i >> 3)
    return color && (quadrant !== 0 || row >= 4) ? [(top + row) * 256 + 15 - (i & 7)] : []
  }))
  assert.ok(expected.some(pixel => pixel < 108 * 256))
  assert.deepEqual(pixels, new Set(expected))
})

test('a settled block waits for empty buffer 1 without drawing another bounce frame', () => {
  const blocks = flatGround()
  const world = new Nametable(64)
  const budget = new VramBuffer1Budget()
  const objects = new BlockObjects(blocks, world, undefined, AreaType.Ground, budget)
  const brick = resolveMetatileByte(0x51)
  blocks.setMetatile(15, 7, 0x51)
  world.setMetatile(15, 9, brick.tiles, brick.paletteIndex)
  assert.equal(objects.tryHit(15, 7, 0x51), 'bumped')
  objects.step(0)
  for (let frame = 1; frame <= 13; frame++) {
    objects.upload(1)
    budget.clear()
    objects.step(frame)
  }

  budget.addTimerWrite()
  objects.upload(2)
  assert.deepEqual(objects.sprite, { x: 240, y: 144, used: false })
  objects.step(14)
  assert.equal(blocks.getMetatile(15, 7), STRUCK_BLOCK_METATILE)
  assert.equal(budget.offset, 6)

  objects.upload(2)
  assert.equal(objects.sprite, undefined)
  objects.step(15)
  assert.equal(blocks.getMetatile(15, 7), STRUCK_BLOCK_METATILE)
  assert.equal(budget.offset, 6)

  objects.upload(1)
  budget.clear()
  objects.step(16)
  assert.equal(blocks.getMetatile(15, 7), 0x51)
  assert.equal(world.getTile(30, 18), 0x124)
  assert.equal(budget.offset, 10)
  objects.upload(2)
  objects.step(17)
  assert.equal(world.getTile(30, 18), 0x124)
  assert.equal(budget.offset, 10)
  objects.upload(1)
  assert.equal(world.getTile(30, 18), 0x145)
  assert.equal(world.getPalette(30, 18), 1)
  assert.equal(objects.sprite, undefined)
})

test('head contact spends the first question block once and replaces its odd-page tiles', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  const { player, world, blockObjects } = game.attempt
  game.attempt.scrollX = 127
  player.x = 256
  for (let tick = 0; tick < 16; tick++) game.step(A_Button)
  assert.deepEqual(blockObjects.sprite, { x: 129, y: 136, used: true, oamOffset: 0xd8 })
  assert.deepEqual(blockObjects.miscObjects.sprites, [{ x: 261, y: 99, spinFrame: 0, oamOffset: 0x50 }])
  assert.equal(world.getTile(32, 18), 0x124)
  assert.equal(game.coins, 1)
  assert.equal(game.score, 200)

  for (let tick = 0; tick < 14; tick++) game.step()
  assert.equal(blockObjects.sprite, undefined)
  assert.deepEqual([
    world.getTile(32, 18), world.getTile(32, 19), world.getTile(33, 18), world.getTile(33, 19),
  ], [0x157, 0x159, 0x158, 0x15a])
  assert.equal(world.getPalette(32, 18), 3)
  for (let tick = 0; tick < 20; tick++) game.step(A_Button)
  assert.equal(blockObjects.sprite, undefined)
  assert.equal(game.coins, 1)
  assert.equal(game.score, 200)
})

test('block coins credit score and the 100th-coin life before the 200-point sprite appears', () => {
  for (const initialCoins of [0, 99]) {
    const game = new WorldOneGame({ ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0xff) })
    const { player, parser, blockObjects } = game.attempt
    for (let coin = 0; coin < initialCoins; coin++) {
      parser.blockBuffer.setMetatile(3, 10, 0xc2)
      assert.equal(blockObjects.tryCollectCoin(3, 10), true)
    }
    blockObjects.takeSquareTwoCue()
    game.attempt.scrollX = 127
    player.x = 256
    for (let frame = 1; frame <= 88; frame++) {
      const cue = game.step(frame <= 16 ? A_Button : 0)?.squareTwo
      const total = initialCoins + Number(frame >= 10)
      assert.deepEqual([game.score, game.coins, game.lives], [total * 200, total % 100, 3 + Number(total === 100)])
      assert.equal(cue, frame === 10 ? initialCoins === 99 ? Sfx_ExtraLife : Sfx_CoinGrab : undefined)
      if (frame === 10) assert.equal(game.attempt['vramBuffer1'].offset, 24)
      const [sprite] = blockObjects.miscObjects.sprites
      if (frame < 10 || frame >= 87) assert.equal(sprite, undefined)
      else if (frame < 41) assert.notEqual(sprite?.spinFrame, undefined)
      else {
        assert.ok(sprite)
        assert.equal(sprite.spinFrame, undefined)
      }
    }
  }
})

test('a jumping coin becomes a screen-fixed score sprite and expires on state $30', () => {
  const coins = new MiscObjects()
  coins.spawnCoin(256, 144)
  const positions = new Map<number, [number, number, number | undefined]>([
    [10, [261, 123, 1]], [11, [261, 118, 1]], [12, [261, 113, 2]],
    [24, [261, 85, 0]], [40, [261, 118, 0]], [41, [261, 123, undefined]],
    [42, [263, 122, undefined]], [43, [265, 122, undefined]], [86, [351, 100, undefined]],
  ])
  for (let frame = 10; frame < 87; frame++) {
    coins.step(frame, 2)
    const expected = positions.get(frame)
    if (expected !== undefined) {
      assert.equal(coins.sprites.length, 1)
      const [sprite] = coins.sprites
      assert.deepEqual([sprite.x, sprite.y, sprite.spinFrame], expected)
    }
  }
  coins.step(87, 2)
  assert.equal(coins.sprites.length, 0)
})

test('a staged jumping coin spins and raises its score sprite on the initialized frame phase', () => {
  const game = stagedStandingRetry()
  const { attempt } = game
  const { player, blockObjects: { miscObjects } } = attempt
  for (let phase = 171; phase < 175; phase++) game.step()
  attempt['parser'].blockBuffer.setMetatile(8, 7, 0xc0)
  Object.assign(player, { x: 128, y: 140, ySpeed: -2, state: PlayerState.Jumping })

  assert.equal(game.step()?.squareTwo, Sfx_CoinGrab)
  assert.deepEqual([game.coins, game.score, game.hudCoins, game.hudScore], [1, 200, 0, 0])
  assert.deepEqual(miscObjects.sprites, [{ x: 133, y: 123, spinFrame: 3, oamOffset: 0x98 }])
  assert.deepEqual(attempt.jumpingCoinSprites, [])
  game.step()
  assert.deepEqual([game.hudCoins, game.hudScore], [1, 200])
  assert.deepEqual(miscObjects.sprites, [{ x: 133, y: 118, spinFrame: 0, oamOffset: 0xd0 }])
  assert.deepEqual(attempt.jumpingCoinSprites, [{ x: 133, y: 123, spinFrame: 3, oamOffset: 0x98 }])

  for (let phase = 177; phase <= 205; phase++) game.step()
  assert.equal(miscObjects.sprites[0]?.spinFrame, 2)
  for (const [y, oamOffset] of [[122, 0xd0], [122, 0x50], [121, 0x98]]) {
    const staged = miscObjects.sprites.slice()
    assert.equal(game.step()?.squareTwo, undefined)
    assert.deepEqual(miscObjects.sprites, [{ x: 133, y, spinFrame: undefined, oamOffset }])
    assert.deepEqual(attempt.jumpingCoinSprites, staged)
  }
  for (let phase = 209; phase <= 251; phase++) game.step()
  assert.deepEqual(miscObjects.sprites, [{ x: 133, y: 100, spinFrame: undefined, oamOffset: 0xd0 }])
  game.step()
  assert.deepEqual(miscObjects.sprites, [])
  assert.deepEqual(attempt.jumpingCoinSprites, [{ x: 133, y: 100, spinFrame: undefined, oamOffset: 0xd0 }])
  game.step()
  assert.deepEqual(attempt.jumpingCoinSprites, [])
  assert.deepEqual([game.coins, game.score, game.hudCoins, game.hudScore], [1, 200, 1, 200])
})

test('overlapping coin animations reuse the highest miscellaneous slot only when all three are occupied', () => {
  const coins = new MiscObjects()
  for (const x of [32, 48, 64, 80]) coins.spawnCoin(x, 144)
  coins.step(1, 0)
  assert.deepEqual(coins.sprites.map(sprite => sprite.x), [85, 53, 69])
  for (let frame = 2; frame <= 78; frame++) coins.step(frame, 0)
  assert.equal(coins.sprites.length, 0)
  coins.spawnCoin(96, 144)
  coins.step(79, 0)
  assert.deepEqual(coins.sprites, [{ x: 101, y: 123, spinFrame: 3 }])
})

test('the actual World 1-1 mushroom block plays the reveal on the next pass and releases after 17 rises', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const game = new WorldOneGame(resolveAreaData(0, 0))
  const { player, world, blockObjects } = game.attempt
  game.attempt.scrollX = 127
  player.x = 328
  const mushroomFrames = new Map<number, [number, number, boolean]>([
    [28, [336, 139, true]], [31, [336, 139, true]], [32, [336, 138, true]],
    [75, [336, 128, true]], [76, [336, 127, false]], [77, [337, 127, false]],
  ])
  for (let frame = 1; frame <= 77; frame++) {
    const sound = game.step(frame <= 10 ? A_Button : 0)
    audio.step(sound)
    assert.equal(sound?.squareTwo, frame === 10 ? Sfx_GrowPowerUp : undefined)
    if (frame === 10) assert.equal(sound?.squareOne, Sfx_Bump)
    const sprite = blockObjects.powerUp.sprite
    if (frame < 28) assert.equal(sprite, undefined)
    const expected = mushroomFrames.get(frame)
    if (expected !== undefined) {
      assert.ok(sprite)
      assert.deepEqual([sprite.x, sprite.y, sprite.behindBackground], expected)
    }
  }
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [2, 11, 11])
  assert.equal(Math.round(sounds[2].buffer!.duration * NTSC_FRAME_RATE), 31)
  assert.equal(world.getTile(42, 18), 0x157)
  assert.equal(game.coins, 0)
  assert.equal(game.score, 0)
})

test('flower, star, and hidden 1-UP blocks queue the same reveal, replacing a coin cleared above the hit', () => {
  for (const metatile of [0xc1, 0x57, 0x60]) {
    const blocks = flatGround()
    const objects = new BlockObjects(blocks, new Nametable(64))
    blocks.setMetatile(8, 6, 0xc2)
    blocks.setMetatile(8, 7, metatile)

    assert.equal(objects.tryHit(8, 7, metatile, true), 'bumped')
    assert.equal(objects.takeSquareTwoCue(), Sfx_GrowPowerUp)
    assert.equal(objects.tryHit(8, 7, metatile, true), undefined)
    assert.equal(objects.takeSquareTwoCue(), undefined)
    assert.deepEqual([objects.coins, objects.score], [1, 200])
  }
})

test('either vine brick plays growth sound after the hit and grows before writing climb markers', async t => {
  const sounds = recordAudioSources(t)
  const base = resolveAreaData(0, 0)
  for (const [areaType, metatile] of [[1, 0x56], [2, 0x5b]]) {
    const game = new WorldOneGame({
      ...base, areaType, objectData: Uint8Array.of(0x67, 5, 0xfd), enemyData: Uint8Array.of(0xff),
    })
    const { enemies, player, blockObjects, world } = game.attempt
    const { blockBuffer } = game.attempt['parser']
    assert.equal(blockBuffer.getMetatile(6, 7), metatile)
    if (areaType === 2) {
      player.growFromMushroom()
      for (let frame = 0; frame < 64 && player.isFrozen; frame++) player.step(blockBuffer)
      assert.equal(player.form, 'big')
    }
    player.x = 98
    player.y = player.isBig ? 152 : 137
    player.state = PlayerState.Jumping
    player.ySpeed = -2
    const background = [14, 15, 16, 17].map(y => world.getTile(12, y))
    const poses = new Map([[14, undefined], [15, 8], [16, 8], [17, 8], [18, 9], [62, 31], [63, 32], [95, 48], [100, 50]])
    const audio = new GameAudio()
    await audio.activate()
    const firstSound = sounds.length
    for (let frame = 1; frame <= 100; frame++) {
      const sound = game.step()
      audio.step(sound)
      assert.equal(sound?.squareTwo, frame === 1 ? Sfx_GrowVine : undefined)
      if (frame === 1) assert.equal(sound?.squareOne, Sfx_Bump)
      if (poses.has(frame)) {
        const height = poses.get(frame)
        assert.deepEqual(enemies.sprites, height === undefined ? []
          : [{ x: 96, y: 144 - height, flipH: false, vineHeight: height, linkedVine: true,
              vineTailOamOffset: game.attempt['enemySpriteOffsets'][0] }], `pose on frame ${frame}`)
      }
      if (frame === 62) assert.equal(blockBuffer.getMetatile(6, 6), 0)
      if (frame === 63) assert.equal(blockBuffer.getMetatile(6, 6), VINE_METATILE)
      if (frame === 66) assert.equal(blockBuffer.getMetatile(6, 5), VINE_METATILE)
    }
    assert.deepEqual(sounds.slice(firstSound).map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [2, 2])
    assert.equal(Math.round(sounds[firstSound + 1].buffer!.duration * NTSC_FRAME_RATE), 63)
    assert.equal(blockBuffer.getMetatile(6, 7), 0xc4)
    assert.equal(world.getTile(12, 18), 0x157)
    assert.deepEqual([14, 15, 16, 17].map(y => world.getTile(12, y)), background)
    assert.deepEqual([game.score, game.coins, blockObjects.powerUp.sprite], [0, 0, undefined])
  }
})

test('a released mushroom reverses against terrain, falls from the ledge, and lands on the floor', () => {
  const blocks = flatGround()
  blocks.setMetatile(8, 7, 0xc4)
  blocks.setMetatile(9, 6, 0x14)
  blocks.setMetatile(9, 7, 0x14)
  const slot = new PowerUpSlot(blocks)
  slot.spawn(128, 144)
  for (let frame = 10; frame <= 77; frame++) slot.step(frame, 0, false)
  assert.deepEqual(slot.sprite, { x: 129, y: 127, behindBackground: false })
  slot.step(78, 0, false)
  assert.equal(slot.sprite?.x, 128)
  for (let frame = 79; frame <= 120; frame++) slot.step(frame, 0, false)
  assert.deepEqual(slot.sprite, { x: 86, y: 192, behindBackground: false })
  slot.step(121, 0, true)
  assert.deepEqual(slot.sprite, { x: 86, y: 192, behindBackground: false })
  slot.step(122, 200, false)
  assert.equal(slot.occupied, false)
  assert.deepEqual(slot.sprite, { x: 85, y: 192, behindBackground: false })
  assert.deepEqual(composePowerUpTiles(85 - 200, 192), [])
  slot.step(123, 200, false)
  assert.equal(slot.sprite, undefined)
})

test('released mushrooms consume a wrapped struck-block marker only when their post-move Y enables the probe', () => {
  for (const [kind, x, y, playerX, underwater, hit] of [
    ['mushroom', 96, 5, 96, false, false],
    ['mushroom', 96, 6, 97, false, true],
    ['extraLife', 96, 7, 96, true, true],
    ['extraLife', 352, 6, 352, false, false],
  ] as const) {
    const blocks = new BlockBuffer()
    const slot = new PowerUpSlot(blocks, underwater)
    blocks.setMetatile(22, 2, STRUCK_BLOCK_METATILE)
    slot.spawn(x - 1, y + 8, kind)
    const item = slot['item']
    assert.ok(item)
    Object.assign(item, { state: 0x80, xSpeed: 0x10, xPositionFraction: 0x40, yMoveForce: 0x74, yPositionFraction: 0xa0 })

    slot.step(2, x === 96 ? 0 : 128, false, playerX)

    assert.deepEqual([item.x, item.y, item.xSpeed, item.ySpeed, item.state],
      hit ? [x, y - 2, playerX <= x ? 0x10 : -0x10, underwater ? -1 : -3, 0x82] : [x, y, 0x10, 0, 0x80])
    assert.deepEqual([item.xPositionFraction, item.yMoveForce, item.yPositionFraction], [0x40, 0x74, 0xa0])
    assert.equal(blocks.getMetatile(22, 2), hit ? 0 : STRUCK_BLOCK_METATILE)
    assert.equal(slot.stepScorePopup(), undefined)
    if (hit) {
      slot.step(3, 0, false, playerX)
      assert.deepEqual([item.x, item.y, item.yMoveForce], [x + (playerX <= x ? 1 : -1), y - 2, 0x74])
    }
  }
})

test('a star uses the wrapped floor probe after moving without consuming the struck-block marker', () => {
  for (const [x, probeY, bounces] of [[96, 5, false], [96, 6, true], [96, 7, true], [352, 6, false]] as const) {
    const blocks = new BlockBuffer()
    const slot = new PowerUpSlot(blocks)
    blocks.setMetatile(22, 2, STRUCK_BLOCK_METATILE)
    slot.spawn(x - 1, probeY + 7, 'star')
    const item = slot['item']
    assert.ok(item)
    Object.assign(item, { state: 0x80, xSpeed: 0x10, ySpeed: 1, yMoveForce: 0x20, yPositionFraction: 0x40 })

    slot.step(2, x === 96 ? 0 : 128, false)

    assert.deepEqual([item.x, item.y, item.ySpeed, item.yMoveForce, item.yPositionFraction],
      [x, bounces ? 8 : probeY, bounces ? -3 : 1, bounces ? 0 : 0x3c, 0x60], `X=${x}, Y=${probeY}`)
    assert.equal(blocks.getMetatile(22, 2), STRUCK_BLOCK_METATILE)
  }
})

test('wrapped star probes see the hard-mode flag, frenzy queue, and coin-brick flag only while set', () => {
  const area = resolveAreaData(0, 0)
  for (const flagSet of [false, true]) {
    const attempt = new AreaAttempt(area, 0, false, 0, 0, createRandomRegister(), { primaryHardMode: flagSet })
    const objects = attempt.blockObjects
    if (flagSet) objects.tryHit(2, 4, GROUND_BRICK_COINS)
    const slot = objects.powerUp
    slot.spawn(440, 14, 'star')
    const star = slot['item']
    assert.ok(star)
    Object.assign(star, { x: 440, y: 6, state: 0x80, xSpeed: 0, ySpeed: 1 })
    slot.step(2, 256, false)
    assert.equal(star.ySpeed, flagSet ? -3 : 1)

    if (flagSet) attempt.enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
    Object.assign(star, { x: 456, y: 6, ySpeed: 1, yMoveForce: 0, yPositionFraction: 0 })
    slot.step(3, 256, false)
    assert.equal(star.ySpeed, flagSet ? -3 : 1)

    Object.assign(star, { x: 432, y: 236, xSpeed: 0x10, ySpeed: 0, xPositionFraction: 0, yPositionFraction: 0, yMoveForce: 0 })
    slot.step(4, 256, false)
    assert.equal(star.xSpeed, flagSet ? -0x10 : 0x10)
  }
})

test('a mushroom clears the fireball counter when a wrapped probe sees the struck-block byte', () => {
  const area = resolveAreaData(0, 0)
  const attempt = new AreaAttempt(area, 0, false, 0, 0, createRandomRegister(), { form: 'fire' })
  const { fireballs, player, blockObjects } = attempt
  for (let i = 0; i < STRUCK_BLOCK_METATILE; i++) {
    fireballs.step(i * 2, 100, B_Button, player)
    assert.equal(fireballs.estimateCounts.spawned, 1)
    fireballs.step(i * 2 + 1, 100, 0, player)
  }
  const slot = blockObjects.powerUp
  slot.spawn(472, 14, 'mushroom')
  const mushroom = slot['item']
  assert.ok(mushroom)
  Object.assign(mushroom, { x: 472, y: 6, state: 0x80, xSpeed: 0 })
  slot.step(2, 256, false, player.x)
  assert.deepEqual([mushroom.y, mushroom.ySpeed, mushroom.state], [4, -3, 0x82])
  assert.equal(attempt['parser'].blockBuffer.readProbeByteAtPixel(480, 0x10), 0)

  fireballs.step(72, 0, B_Button, player)
  assert.equal(fireballs['slots'][0].state, 1, 'clearing the byte selects the first shot slot again')
})

test('a wrapped Star probe bounces on the last duplicate slot once a linked enemy reserves it', () => {
  const area = { ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x48, 0xad, 0xff) }
  const attempt = new AreaAttempt(area, 0, false, 0, 0, createRandomRegister())
  const slot = attempt.blockObjects.powerUp
  slot.spawn(488, 14, 'star')
  const star = slot['item']
  assert.ok(star)
  const drop = () => {
    Object.assign(star, { x: 488, y: 6, state: 0x80, xSpeed: 0, ySpeed: 1, yMoveForce: 0, yPositionFraction: 0 })
    slot.step(2, 256, false)
    return star.ySpeed
  }
  assert.equal(drop(), 1)
  attempt.enemies.step(50, 0)
  assert.ok(attempt.enemies.bowser)
  assert.equal(drop(), -3)
})

test('a bottom-edge Star turns around on the last jumping-coin slot after a coin spawns', () => {
  const attempt = new AreaAttempt(resolveAreaData(0, 0), 0, false, 0, 0, createRandomRegister())
  const { powerUp, miscObjects } = attempt.blockObjects
  powerUp.spawn(352, 244, 'star')
  const star = powerUp['item']
  assert.ok(star)
  const move = () => {
    Object.assign(star, { x: 352, y: 236, state: 0x80, xSpeed: 0x10, ySpeed: 0, xPositionFraction: 0, yMoveForce: 0, yPositionFraction: 0 })
    powerUp.step(2, 256, false)
    return star.xSpeed
  }
  assert.equal(move(), 0x10)
  miscObjects.spawnCoin(80, 144)
  assert.equal(move(), -0x10)
})

test('a wrapped Star probe bounces on a running frenzy, not a queued start request', () => {
  const area = { ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0xff) }
  const attempt = new AreaAttempt(area, 0, false, 0, 0, createRandomRegister())
  const slot = attempt.blockObjects.powerUp
  slot.spawn(424, 14, 'star')
  const star = slot['item']
  assert.ok(star)
  const drop = () => {
    Object.assign(star, { x: 424, y: 6, state: 0x80, xSpeed: 0, ySpeed: 1, yMoveForce: 0, yPositionFraction: 0 })
    slot.step(2, 256, false)
    return star.ySpeed
  }
  attempt.enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
  assert.equal(drop(), 1)
  attempt.enemies.step(256, 0)
  assert.equal(drop(), -3)
  attempt.enemies.queueAreaFrenzy(Stop_Frenzy)
  attempt.enemies.step(256, 0)
  assert.equal(drop(), 1)
})

test('wrapped terrain probes see hammer ownership and contact latches, including after a failed spawn', () => {
  const attempt = new AreaAttempt(resolveAreaData(0, 0), 0, false, 0, 0, createRandomRegister())
  const { miscObjects } = attempt.blockObjects
  const blocks = attempt['parser'].blockBuffer
  const owner = { x: 100, y: 100, movingDirection: Right_Dir }
  const probeOwner = () => blocks.readProbeByteAtPixel(496, 0xf0)
  const probeContact = () => blocks.readProbeByteAtPixel(496, 0)
  assert.deepEqual([probeOwner(), probeContact()], [0, 0])
  assert.equal(miscObjects.spawnHammer(owner, 1, () => false, 3), true)
  assert.equal(miscObjects.spawnHammer(owner, 1, () => false, 4), false)
  assert.deepEqual([probeOwner(), probeContact()], [3, 0])

  for (let phase = 1; phase <= 16; phase++) miscObjects.step(phase, 0)
  const player = new MarioPlayer(100, 56)
  player.startStarInvincibility()
  miscObjects.step(17, 0, 0, player)
  assert.deepEqual([probeOwner(), probeContact()], [3, 1])
  player.x = 200
  miscObjects.step(18, 0, 0, player)
  miscObjects.step(19, 0, 0, player)
  assert.deepEqual([probeOwner(), probeContact()], [3, 0])
})

test('a released star checks its leading side even when its floor probe is gated off', () => {
  for (const [x, y, speed, wallColumn, wallRow, reverses] of [
    [96, 0xc2, 16, 7, 11, true],
    [96, 0xdb, 16, 7, 12, true],
    [96, 0xdc, 16, 23, 0, true],
    [96, 0xdc, 16, 22, 0, false],
    [96, 0xec, -16, 22, 1, true],
    [352, 0xdc, 16, 7, 0, false],
  ] as const) {
    const blocks = new BlockBuffer()
    const slot = new PowerUpSlot(blocks)
    blocks.setMetatile(wallColumn, wallRow, 0x14)
    if (y === 0xc2) blocks.setMetatile(6, 11, 0x54)
    slot.spawn(x - speed / 16, y + 7, 'star')
    const item = slot['item']
    assert.ok(item)
    Object.assign(item, { state: 0x80, xSpeed: speed, ySpeed: 1, yMoveForce: 0x20, yPositionFraction: 0x40 })

    slot.step(2, x === 96 ? 0 : 128, false)

    assert.deepEqual([item.x, item.y, item.xSpeed, item.ySpeed, item.yMoveForce, item.yPositionFraction],
      [x, y, reverses ? -speed : speed, 1, 0x3c, 0x60], `X=${x}, Y=${y.toString(16)}, wall=${wallColumn}`)
  }
})

test('power-up sprites hide both rows at logical Y -8 without wrapping at the bottom edge', () => {
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  const pixels = new Set<number>()
  const canvas = {
    fillStyle: '',
    fillRect(x: number, y: number) {
      if (y >= 0 && y < 240) pixels.add(y * 256 + x)
    },
  }
  for (const [logicalY, visible] of [
    [-9, false], [-8, false], [-7, true],
    [223, true], [224, true], [231, true], [232, false], [240, false], [248, false],
  ] as const) {
    pixels.clear()
    const y = logicalY + 8
    renderPowerUpStar(canvas, 64, y, palettes, 1)
    const expected = new Set<number>()
    if (visible) {
      for (const [index, tile] of [0x8d, 0x8d, 0xe4, 0xe4].entries()) {
        const pattern = decodeTile(tile)
        const row = y + (index >> 1) * 8
        for (let py = 0; py < 8 && row + py < 240; py++) {
          for (let px = 0; px < 8; px++) {
            if (pattern[py * 8 + px]) expected.add((row + py) * 256 + 64 + ((index & 1) ? 15 - px : px))
          }
        }
      }
    }
    assert.deepEqual(pixels, expected, `logical Y=${logicalY}`)
  }

  for (const y of [0, 1]) {
    pixels.clear()
    renderMushroom(canvas, 64, y, palettes, false)
    assert.equal(pixels.size !== 0, y === 1)
    pixels.clear()
    renderFireFlower(canvas, 64, y, palettes, 1)
    assert.equal(pixels.size !== 0, y === 1)
  }
})

test('only admitted rows of a mirrored power-up tile reach the background priority check', () => {
  const slot = new PowerUpSlot(flatGround())
  slot.spawn(0, 100, 'flower')
  assert.ok(slot['item'])
  slot['item'].state = 6
  slot.step(1, 0, false, undefined, 0xa8)
  const sprite = slot.sprite
  assert.ok(sprite?.behindBackground && sprite.flowerPalette !== undefined)

  const crowd = [0x30, 0x48, 0x60].flatMap((offset, i) =>
    normalEnemyEntries(offset, 64 + i * 32, 100, []))
  crowd.push(...normalEnemyEntries(0x78, 184, 80, []))
  const entries = composePowerUpTiles(sprite.x, sprite.y, sprite.oamOffset).flatMap(({ oamOffset, y }) =>
    oamOffset === undefined ? [] : [{ oamOffset, y }])
  const masks = evaluateSpriteScanlines([...crowd, ...entries]).subarray(0xa8 >> 2, 0xb8 >> 2)
  assert.deepEqual(Array.from(masks), [0, 0xf0, 0, 0xff])
  const painted = new Set<number>()
  const restored = new Set<number>()
  const canvas = { fillStyle: '', fillRect(x: number, y: number) { painted.add(y * 256 + x) } }
  renderFireFlower(canvas, sprite.x, sprite.y, resolvePalettes(GroundPaletteData, 0x22), sprite.flowerPalette, (x, y) => {
    if ((x & 1) !== 0) return false
    restored.add(y * 256 + x)
    return true
  }, undefined, masks)
  const expected = [0xd6, 0xd9].flatMap((tile, row) => Array.from(decodeTile(tile)).flatMap((color, i) =>
    color && (row !== 0 || i >= 32) ? [(100 + 8 * row + (i >> 3)) * 256 + 15 - (i & 7)] : []))
  assert.deepEqual(restored, new Set(expected.filter(pixel => pixel % 2 === 0)))
  assert.deepEqual(painted, new Set(expected.filter(pixel => pixel % 2 === 1)))
  assert.ok(restored.size && painted.size)
})

test('power-up columns hide at the exact left edge and clip at the right without wrapping', () => {
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const [x, columns] of [
    [-9, []], [-8, []], [-7, [1]], [-1, [1]], [0, [1]], [1, [0, 1]],
    [247, [0, 1]], [248, [0]], [255, [0]], [256, []],
  ] as const) {
    const pixels = new Set<number>()
    const canvas = {
      fillStyle: '',
      fillRect(px: number, y: number) {
        if (px >= 0 && px < 256) pixels.add(y * 256 + px)
      },
    }
    renderMushroom(canvas, x, 100, palettes, false)
    const expected = new Set<number>()
    for (const column of columns) {
      const origin = x + column * 8
      for (let row = 0; row < 2; row++) {
        const pattern = decodeTile(0x76 + row * 2 + column)
        for (let py = 0; py < 8; py++) {
          for (let px = 0; px < 8 && origin + px < 256; px++) {
            if (pattern[py * 8 + px]) expected.add((100 + row * 8 + py) * 256 + origin + px)
          }
        }
      }
    }
    assert.deepEqual(pixels, expected, `relative X=${x}`)
  }
})

test('the real World 1-1 star brick spends, releases a flashing star, and bounces on the floor', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  const { player, world, blockObjects } = game.attempt
  for (let tick = 0; tick < 1300 && game.attempt.scrollX < 1480; tick++) {
    player.y = -64
    player.ySpeed = player.yMoveForce = 0
    game.step(Right_Dir | B_Button)
  }
  player.x = 1608
  player.y = 176
  player.state = PlayerState.Grounded
  player.xSpeed = player.ySpeed = player.xPositionFraction = player.yPositionFraction = player.yMoveForce = 0

  const samples = new Map<number, [number, number, boolean, number]>([
    [29, [1616, 139, true, 2]], [31, [1616, 139, true, 3]],
    [77, [1616, 127, false, 2]], [78, [1617, 127, false, 2]],
    [113, [1652, 192, false, 0]], [114, [1653, 189, false, 0]],
  ])
  for (let frame = 1; frame <= 114; frame++) {
    game.step(frame <= 10 ? A_Button : 0)
    const star = blockObjects.powerUp.sprite
    if (frame < 29) assert.equal(star, undefined)
    const expected = samples.get(frame)
    if (expected) {
      assert.ok(star)
      assert.deepEqual([star.x, star.y, star.behindBackground, star.starPalette], expected)
    }
  }
  assert.equal(world.getTile((101 * 2) & 63, 18), 0x157)
  assert.deepEqual([game.score, game.coins, player.form], [0, 0, 'small'])
})

test('the underground star brick bumps for Big Mario and the star reverses while airborne', () => {
  const blocks = flatGround()
  blocks.setMetatile(8, 7, 0x5c)
  const wall = new Uint8Array(13).fill(0x54, 6)
  blocks.writeColumn(10, wall)
  const objects = new BlockObjects(blocks, new Nametable(64))
  assert.equal(objects.tryHit(8, 7, 0x5c, true), 'bumped')
  const samples = new Map<number, [number, number]>([
    [84, [144, 140]], [85, [143, 141]], [104, [128, 192]], [105, [127, 189]],
  ])
  for (let frame = 1; frame <= 105; frame++) {
    objects.upload()
    objects.tickTimers(false)
    objects.powerUp.step(frame, 0, false)
    objects.step(frame)
    const expected = samples.get(frame)
    if (expected) assert.deepEqual([objects.powerUp.sprite?.x, objects.powerUp.sprite?.y], expected)
  }
  assert.equal(blocks.getMetatile(8, 7), 0xc4)
  assert.equal(objects.score, 0)
})

test('a power-up leaving horizontal bounds stages its masked write and cancels a ripe award', () => {
  for (const [alias, scrollX, insideX, speed] of [
    [false, 320, 248, -0x10], [true, 320, 247, -0x10],
    [false, 72, 399, 0x10], [true, 72, 398, 0x10], [true, 73, 400, 0x10],
  ] as const) {
    const slot = new PowerUpSlot(new BlockBuffer())
    slot.spawn(insideX - Math.sign(speed), 128, 'star')
    if (alias) {
      slot.displace()
      slot.rearmFromOrdinarySlot(false)
    }
    const item = slot['item']
    assert.ok(item)
    Object.assign(item, { state: 0x80, xSpeed: speed, intervalTimer: 7 })
    slot['popup'] = new FloatingScore(80, 120, 1)
    for (let tick = 0; tick < 4; tick++) assert.equal(slot.stepScorePopup(), undefined)

    slot.step(5, scrollX, false, undefined, 0x70, alias, 'koopa')
    assert.equal(slot.worldX, insideX)
    assert.equal(slot.stepScorePopup(), undefined)
    assert.equal(slot['popup']?.awardCodeThisTick, 1)
    const lastScore = slot.scorePopup

    const outsideX = insideX + Math.sign(speed)
    assert.equal(slot.step(6, scrollX, false, undefined, 0x70, alias, 'koopa'), (outsideX - scrollX) & 0xff)
    assert.equal(slot.occupied, false)
    assert.equal(slot.intervalTimer, 0)
    const sprite = slot.sprite
    assert.deepEqual([sprite?.x, sprite?.y, sprite?.oamOffset], [outsideX, 128, 0x70])
    assert.deepEqual(composePowerUpTiles(outsideX - scrollX, 128, 0x70), [])
    assert.equal(slot.scorePopup, lastScore)
    assert.equal(slot.stepScorePopup(), undefined)
    assert.equal(slot.scorePopup, undefined)
    slot.step(7, scrollX, false, undefined, 0x70, alias, 'koopa')
    assert.equal(slot.sprite, undefined)
  }
})

test('a falling power-up cancels an award due on its masked page-two draw', () => {
  for (const alias of [false, true]) {
    const slot = new PowerUpSlot(new BlockBuffer())
    slot.spawn(96, 160, 'star')
    if (alias) {
      slot.displace()
      slot.rearmFromOrdinarySlot(false)
    }
    const item = slot['item']
    assert.ok(item)
    Object.assign(item, { state: 0x80, y: 254, ySpeed: 3, yPositionFraction: 0x40, yMoveForce: 0x20, intervalTimer: 7 })
    slot['popup'] = new FloatingScore(80, 120, 1)
    for (let tick = 0; tick < 5; tick++) assert.equal(slot.stepScorePopup(), undefined)
    assert.equal(slot['popup']?.awardCodeThisTick, 1)
    const stagedScore = slot.scorePopup

    slot.step(6, 0, false, undefined, 0x70, alias, 'koopa')
    assert.equal(slot.occupied, false)
    assert.equal(slot.intervalTimer, 0)
    assert.equal(slot.scorePopup, stagedScore, 'erasure leaves the previous staging alone until the score pass')
    assert.deepEqual([slot.sprite?.x, slot.sprite?.y], [96, 265])
    assert.equal(slot.stepScorePopup(), undefined)
    assert.equal(slot.scorePopup, undefined)

    slot.spawn(160, 160, 'star')
    const replacement = slot['item']
    assert.ok(replacement)
    assert.deepEqual([replacement.ySpeed, replacement.yPositionFraction, replacement.yMoveForce, replacement.intervalTimer],
      [3, 0x60, 0x3c, 0])
  }
})

test('a star falling through a pit clears its slot without probing below the playfield', () => {
  const slot = new PowerUpSlot(new BlockBuffer())
  slot.spawn(128, 144, 'star')
  for (let frame = 1; frame <= 68; frame++) slot.step(frame, 64, false)
  assert.equal(slot.sprite?.behindBackground, false)
  for (let frame = 69; frame <= 160; frame++) slot.step(frame, 64, false)
  assert.equal(slot.sprite, undefined)
})

test('star pickup starts sound and music on the next pass without shifting invincibility or points', async t => {
  const sounds = recordAudioSources(t)
  const ground = {
    headerOrder: Uint8Array.of(0, 0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(32),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88, 0, 0xa0),
  }
  const star = {
    ...ground,
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 3, 0, 0),
    data: Uint8Array.of(0x80, 2, 0, 0x80, 4, 0),
  }
  const audio = new GameAudio({ [GroundMusic]: ground, [StarPowerMusic]: star })
  await audio.activate()
  const game = new WorldOneGame({ ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0xff) })
  const { attempt } = game
  const { player, blockObjects } = attempt
  const advance = (ticks: number) => {
    for (let tick = 0; tick < ticks; tick++) {
      const stagedPalette = attempt.playerPalette
      const wasInvincible = player.isStarInvincible
      assert.equal(game.step()?.areaMusic, undefined)
      if (wasInvincible) assert.equal(attempt.playerSprite.palette, stagedPalette)
    }
  }
  blockObjects.powerUp.spawn(40, 208, 'star')
  advance(19)
  assert.deepEqual([game.score, player.isStarInvincible], [0, false])
  audio.step(undefined, game.attempt)
  const pickup = game.step()
  audio.step(pickup, game.attempt)
  assert.equal(pickup?.squareTwo, Sfx_PowerUpGrab)
  assert.equal(pickup?.areaMusic, StarPowerMusic)
  assert.equal(sounds.length, 1)
  assert.equal(sounds[0].stoppedAt, undefined)
  assert.deepEqual([game.score, game.coins, game.lives, player.form, player.isStarInvincible, game.attempt.playerPalette],
    [0, 0, 3, 'small', true, 0])
  const next = game.step()
  assert.equal(next?.squareTwo, undefined)
  audio.step(next, game.attempt)
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [1, 3, 3])
  assert.equal(sounds[0].stoppedAt, sounds[1].startedAt)
  assert.equal(Math.round(sounds[1].buffer!.duration * NTSC_FRAME_RATE), 53)
  assert.equal(blockObjects.powerUp.sprite, undefined)
  assert.equal(game.attempt.playerPalette, 2)
  assert.equal(attempt.playerSprite.palette, 0)
  game.step()
  assert.equal(game.attempt.playerPalette, 2)
  assert.equal(attempt.playerSprite.palette, 2)
  game.step()
  assert.equal(game.attempt.playerPalette, 3)
  assert.equal(attempt.playerSprite.palette, 2)
  player.takeEnemyHit()
  assert.equal(player.isDying, false)

  advance(1)
  assert.equal(game.score, 0)
  advance(1)
  assert.equal(game.score, 1000)
  advance(565)
  assert.equal(game.attempt.playerPalette, 1)
  advance(2)
  assert.equal(game.attempt.playerPalette, 1)
  game.step()
  assert.equal(game.attempt.playerPalette, 2)
  advance(78)
  assert.equal(game.step()?.areaMusic, GroundMusic)
  assert.equal(player.isStarInvincible, true)
  advance(63)
  assert.equal(player.isStarInvincible, true)
  game.step()
  assert.deepEqual([player.isStarInvincible, game.attempt.playerPalette], [false, 3])
  game.step()
  assert.deepEqual([game.score, game.attempt.playerPalette], [1000, 0])
  assert.equal(attempt.playerSprite.palette, 3)
  game.step()
  assert.equal(attempt.playerSprite.palette, 0)
  player.takeEnemyHit()
  assert.equal(player.isDying, true)
})

test('Star music restore consumes every held-zero request on the following sound pass', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio({
    [GroundMusic]: {
      headerOrder: Uint8Array.of(0, 0), headers: Uint8Array.of(0, 0, 0, 3, 0, 0),
      data: Uint8Array.of(0x80, 2, 0, 0x80, 4, 0), noteLengths: Uint8Array.of(32),
      frequencyRegisters: Uint8Array.of(0, 0, 0, 0, 0, 0xa0),
    },
  })
  await audio.activate()
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  const { player, blockObjects } = attempt
  for (let tick = 0; tick < 41; tick++) game.step()
  Object.assign(player, { x: 64, big: true, status: 'big', starTimer: 4 })
  blockObjects.powerUp.spawn(64, 192, 'flower')
  blockObjects.powerUp['item']!.state = 0x80

  const step = () => {
    const cue = game.step()
    audio.step(cue, attempt)
    return cue
  }
  audio.step(undefined, attempt)
  const groundTriangle = sounds[0].buffer
  const pickup = step()
  assert.deepEqual([pickup?.squareTwo, pickup?.areaMusic, player.isChangingToFire],
    [Sfx_PowerUpGrab, GroundMusic, true])
  assert.equal(sounds.length, 1)
  for (let tick = 1; tick <= 63; tick++) {
    assert.equal(step()?.areaMusic, GroundMusic, `transformation tick ${tick}`)
    assert.deepEqual([player.starIntervalsRemaining, game['intervalControl']], [4, 0])
  }
  assert.equal(player.isChangingToFire, false)
  assert.equal(step()?.areaMusic, undefined)
  assert.deepEqual([player.starIntervalsRemaining, game['intervalControl']], [3, 20])
  assert.equal(step()?.areaMusic, undefined)
  assert.deepEqual(sounds.filter(note => note.buffer === groundTriangle)
    .map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [1, ...Array.from({ length: 64 }, (_, tick) => tick + 3)])
})

test('collecting a star preserves Fire Mario and does not freeze throwing', () => {
  const blocks = flatGround()
  const slot = new PowerUpSlot(blocks)
  const player = new MarioPlayer(40, 176, 'fire')
  slot.spawn(40, 208, 'star')
  for (let frame = 1; frame <= 20; frame++) slot.step(frame, 0, false)
  assert.equal(slot.collect(20, 0, player), 'star')
  assert.equal(slot.collect(20, 0, player), undefined)
  assert.deepEqual([player.form, player.isStarInvincible, player.isFrozen], ['fire', true, false])
  const fireballs = new FireballSystem(blocks)
  fireballs.step(21, 0, B_Button, player)
  assert.equal(fireballs.sprites[0]?.kind, 'fireball')

  player.x = 341
  player.y = 166
  player.ySpeed = 2
  const enemies = new EnemySystem(resolveAreaData(0, 0).enemyData, blocks)
  enemies.step(97, 0, player)
  enemies.step(97, 0, player)
  enemies.step(120, 0, player)
  enemies.step(120, 0, player)
  assert.deepEqual([player.ySpeed, player.isDying], [2, false])
})

test('Star Mario defeats a walking Goomba on an even contact tick without bouncing or scoring twice', () => {
  const enemies = new EnemySystem(resolveAreaData(0, 0).enemyData, flatGround())
  const player = new MarioPlayer(341, 176)
  player.startStarInvincibility()
  enemies.step(96, 0, player)
  enemies.step(96, 0, player)
  enemies.step(120, 0, player)
  assert.equal(enemies.score, 0)
  enemies.step(120, 0, player)
  assert.deepEqual([enemies.score, player.ySpeed, player.isDying], [0, 0, false])
  assert.equal(enemies.scorePopups[0]?.scoreCode, 1)
  assert.notEqual(player.takeSquareOneCue(), Sfx_EnemyStomp)
  assert.equal(enemies.sprites[0].flipV, undefined)
  enemies.step(120, 0, player)
  assert.equal(enemies.sprites[0].flipV, true)
  for (let frame = 6; frame <= 65; frame++) {
    enemies.step(120, 0, player)
    assert.equal(enemies.score, frame < 9 ? 0 : 100)
  }
  assert.deepEqual([enemies.score, enemies.sprites.length], [100, 0])
})

test('Star Mario defeats a resting Koopa shell even when ordinary contact is latched', () => {
  const player = new MarioPlayer(352, 161)
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80, 0xff), flatGround(), 0, cue => player.queueSquareOneCue(cue))
  player.state = PlayerState.Jumping
  player.ySpeed = 2
  enemies.step(97, 0, player)
  enemies.step(128, 0, player)
  assert.equal(enemies.score, 0)

  player.y = 176
  player.ySpeed = 0
  player.state = PlayerState.Grounded
  player.startStarInvincibility()
  enemies.step(128, 0, player)
  enemies.step(128, 0, player)
  assert.deepEqual([enemies.score, enemies.sprites[0].koopa, player.ySpeed], [0, 'shell', 0])
  assert.equal(enemies.scorePopups[0]?.scoreCode, 2)
  assert.equal(player.takeSquareOneCue(), Sfx_EnemySmack)
  enemies.step(128, 0, player)
  assert.deepEqual([enemies.sprites[0].x, enemies.sprites[0].koopa], [225, 'upsideDownShell'])
  for (let frame = 6; frame <= 17; frame++) {
    enemies.step(128, 0, player)
    assert.equal(enemies.score, frame < 9 ? 0 : 200)
  }
  assert.equal(enemies.score, 200)
})

test('a flattened Goomba hit by Star Mario on its expiry tick still plays the defeat arc', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0xff), flatGround())
  const player = new MarioPlayer(342, 166)
  player.state = PlayerState.Jumping
  player.ySpeed = 2
  enemies.step(97, 0)
  for (let frame = 2; frame <= 21; frame++) enemies.step(128, 0)
  enemies.step(128, 0, player)
  assert.equal(enemies.score, 0)
  for (let frame = 23; frame <= 63; frame++) enemies.step(128, 0)
  assert.equal(enemies.sprites[0].flattened, true)

  player.y = 176
  player.ySpeed = 0
  player.startStarInvincibility()
  enemies.step(128, 0, player)
  assert.equal(enemies.score, 100)
  enemies.step(128, 0, player)
  assert.equal(enemies.sprites[0].flipV, true)
  for (let frame = 66; frame <= 70; frame++) {
    enemies.step(128, 0, player)
    assert.equal(enemies.score, frame < 69 ? 100 : 200)
  }
})

test('Star contact replaces the unpaid Goomba stomp and restarts the credit timer', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0xff), flatGround(), 0, cue => player.queueSquareOneCue(cue))
  const player = new MarioPlayer(352, 166)
  player.state = PlayerState.Jumping
  player.ySpeed = 2
  enemies.step(97, 0, player)
  enemies.step(128, 0, player)
  assert.equal(player.takeSquareOneCue(), Sfx_EnemyStomp)
  assert.equal(enemies.score, 0)

  player.startStarInvincibility()
  enemies.step(128, 0, player)
  enemies.step(128, 0, player)
  assert.equal(player.takeSquareOneCue(), Sfx_EnemySmack)
  assert.equal(enemies.sprites[0].flattened, true)
  for (let frame = 5; frame <= 10; frame++) {
    enemies.step(128, 0, player)
    assert.equal(enemies.sprites[0].flipV, true)
    assert.equal(enemies.score, frame < 9 ? 0 : 100)
  }
})

test('an offscreen power-up can be picked up from relative X -7 through 255 with its box clipped to the screen', () => {
  const scrollX = 243
  for (const [x, playerX, collects] of [
    [-8, 0, false], [-7, 0, true], [-7, 5, false], [0, 0, true],
    [241, 239, true], [247, 239, true], [255, 244, true], [256, 244, false], [247, 253, false],
  ] as const) {
    const slot = new PowerUpSlot(new BlockBuffer())
    const player = new MarioPlayer(scrollX + playerX, 176)
    slot.spawn(scrollX + x, 184, 'flower')
    const item = slot['item']
    assert.ok(item)
    item.state = 0x80
    slot.step(2, scrollX, false, undefined, undefined, false, undefined, 0, undefined, true)

    assert.equal(slot.collect(2, scrollX, player), collects ? 'growth' : undefined, `X=${x}, player X=${playerX}`)
    if (!collects) slot.trimOffscreen(scrollX)
    assert.equal(player.isGrowingFromMushroom, collects)
    slot.stepScorePopup()
    assert.deepEqual(slot.scorePopup, collects ? { x: x & 0xff, y: 167, scoreCode: 6 } : undefined)
  }
})

test('a left-edge power-up score wraps its second tile origin without wrapping the first tile pixels', () => {
  const pixels = new Set<number>()
  const canvas = {
    fillStyle: '',
    fillRect(x: number, y: number) {
      if (x >= 0 && x < 256) pixels.add(y * 256 + x)
    },
  }
  renderScorePopup(canvas, { x: 253, y: 100, scoreCode: 6 }, resolvePalettes(GroundPaletteData, 0x22))
  const expected = new Set<number>()
  for (const [tile, x] of [[0xf6, 253], [0x50, 5]]) {
    const pattern = decodeTile(tile)
    for (let y = 0; y < 8; y++) {
      for (let px = 0; px < 8 && x + px < 256; px++) {
        if (pattern[y * 8 + px]) expected.add((100 + y) * 256 + x + px)
      }
    }
  }
  assert.deepEqual(pixels, expected)
})

test('block power-up setup subtracts eight from the low Y byte on vertical page one', () => {
  for (const [blockY, spawnY, firstDrawY, firstVisibleFrame] of [
    [0, 0xf8, 251, 68], [7, 0xff, 258, undefined], [8, 0x00, 259, undefined],
  ] as const) {
    const slot = new PowerUpSlot(new BlockBuffer())
    const player = new MarioPlayer(64, 0, 'big')
    slot.spawn(64, blockY, 'star')
    const item = slot['item']
    assert.ok(item)
    assert.equal(item.y, spawnY)
    let firstVisible: number | undefined
    for (let frame = 1; frame <= 68; frame++) {
      slot.step(frame, 0, false)
      const sprite = slot.sprite
      if (frame === 20) assert.equal(sprite?.y, firstDrawY)
      if (sprite && composePowerUpTiles(sprite.x, sprite.y).length !== 0) {
        firstVisible ??= frame
        assert.ok(sprite.y >= 232, 'the wrapped item can only appear at the bottom edge')
      }
      assert.equal(slot.collect(frame, 0, player), undefined)
    }
    assert.equal(firstVisible, firstVisibleFrame)
    assert.equal(player.isStarInvincible, false)
  }
})

test('a replacement block star inherits motion bytes even after the previous item is collected', () => {
  for (const collected of [false, true]) {
    const slot = new PowerUpSlot(new BlockBuffer())
    slot.spawn(64, 160, 'star')
    const previous = slot['item']
    assert.ok(previous)
    Object.assign(previous, { state: 0x80, xSpeed: -0x20, movingDirection: Left_Dir, ySpeed: -2,
      xPositionFraction: 0x95, yPositionFraction: 0x60, yMoveForce: 0x50, intervalTimer: 7 })
    slot.step(2, 0, false)
    if (collected) assert.equal(slot.collect(2, 0, new MarioPlayer(64, 144)), 'star')

    slot.spawn(160, 160, 'star')
    const item = slot['item']
    assert.ok(item)
    assert.deepEqual([item.x, item.y, item.state, item.intervalTimer], [160, 152, 1, collected ? 0 : 7])
    assert.deepEqual([item.xSpeed, item.movingDirection, item.ySpeed, item.xPositionFraction, item.yPositionFraction, item.yMoveForce],
      [-0x20, Left_Dir, -2, 0x95, 0xb0, 0x6c])
    for (let frame = 3; frame <= 68; frame++) slot.step(frame, 0, false)
    assert.deepEqual([item.x, item.y, item.state, item.xSpeed, item.movingDirection], [160, 135, 0x80, 0x10, Right_Dir])

    slot.step(69, 0, false)
    assert.deepEqual([item.x, item.y, item.ySpeed, item.xPositionFraction, item.yPositionFraction, item.yMoveForce],
      [161, 134, -2, 0x95, 0x1c, 0x88])
    assert.deepEqual([slot.sprite?.x, slot.sprite?.y], [161, 142])
  }
})

test('a hidden power-up can overlap Big Mario at the top and anchors its popup to the Y byte', () => {
  for (const [y, form, collects] of [
    [-16, 'big', false], [-14, 'big', false], [-13, 'big', true],
    [-8, 'big', true], [-7, 'big', true], [-8, 'small', false],
  ] as const) {
    const slot = new PowerUpSlot(new BlockBuffer())
    const player = new MarioPlayer(64, 0, form)
    slot.spawn(64, 8, 'star')
    const item = slot['item']
    assert.ok(item)
    Object.assign(item, { y, state: 0x80, behindBackground: false })
    slot.step(2, 0, false)

    assert.equal(slot.collect(2, 0, player), collects ? 'star' : undefined, `Y=${y}, form=${form}`)
    assert.equal(player.isStarInvincible, collects)
    for (let elapsed = 0; elapsed <= 6; elapsed++) {
      assert.equal(slot.stepScorePopup(), collects && elapsed === 5 ? 'points' : undefined)
      assert.deepEqual(slot.scorePopup, collects ? { x: 64, y: (y & 0xff) - 9 - elapsed, scoreCode: 6 } : undefined)
    }
  }
})

test('score popups use byte Y and keep awarding points when a borrowed row is offscreen', () => {
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const [anchor, positions, visible] of [
    [8, [255, 255], false], [9, [0, 0], true], [0x17, [14, 14], true],
    [0x18, [15, 14], true], [-13, [234, 233], true],
  ] as const) {
    const awards: number[] = []
    const score = new FloatingScore(64, anchor, 6, code => awards.push(code))
    for (let elapsed = 0; elapsed < 6; elapsed++) {
      const sprite = score.step()
      assert.ok(sprite)
      if (elapsed < positions.length) assert.equal(sprite.y, positions[elapsed], `anchor=${anchor}, tick=${elapsed}`)
      assert.deepEqual(awards, elapsed < 5 ? [] : [6])
      if (elapsed !== 0) continue
      const pixels: number[] = []
      const canvas = {
        fillStyle: '',
        fillRect(_x: number, y: number) {
          if (y >= 0 && y < 240) pixels.push(y)
        },
      }
      renderScorePopup(canvas, sprite, palettes)
      assert.equal(pixels.length > 0, visible, `anchor=${anchor}`)
    }
  }
})

test('ordinary power-up popups report points once, five ticks after pickup', () => {
  const blocks = flatGround()
  for (const kind of ['mushroom', 'flower', 'star'] as const) {
    const slot = new PowerUpSlot(blocks)
    const player = new MarioPlayer(40, 176, kind === 'flower' ? 'big' : 'small')
    slot.spawn(40, 208, kind)
    for (let frame = 1; frame <= 20; frame++) slot.step(frame, 0, false)
    assert.equal(slot.collect(20, 0, player), kind === 'star' ? 'star' : 'growth')
    assert.equal(slot.stepScorePopup(), undefined)
    assert.deepEqual(slot.scorePopup, { x: 40, y: 186, scoreCode: 6 })

    slot.step(21, 16, player.isFrozen)
    assert.equal(slot.sprite, undefined)
    assert.equal(slot.stepScorePopup(), undefined)
    assert.deepEqual(slot.scorePopup, { x: 40, y: 185, scoreCode: 6 })
    for (let frame = 22; frame <= 67; frame++) {
      assert.equal(slot.stepScorePopup(), frame === 25 ? 'points' : undefined)
    }
    assert.deepEqual(slot.scorePopup, { x: 40, y: 139, scoreCode: 6 })
    slot.stepScorePopup()
    assert.equal(slot.scorePopup, undefined)
  }
})

test('World 1-1 mushroom pickup plays on the next pass and keeps the growth transition', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const game = new WorldOneGame(resolveAreaData(0, 0))
  const { player, blockObjects } = game.attempt
  game.attempt.scrollX = 127
  player.x = 328
  for (let frame = 1; frame <= 157; frame++) {
    assert.notEqual(game.step(frame <= 10 ? A_Button : frame > 80 ? Right_Dir : 0)?.squareTwo, Sfx_PowerUpGrab)
  }
  assert.equal(game.score, 0)
  assert.ok(blockObjects.powerUp.sprite)
  const pickup = game.step(Right_Dir)
  assert.equal(pickup?.squareTwo, Sfx_PowerUpGrab)
  audio.step(pickup)
  assert.equal(sounds.length, 0)
  assert.equal(game.score, 0)
  assert.equal(blockObjects.powerUp.scorePopup?.scoreCode, 6)
  assert.equal(game.coins, 0)
  assert.equal(player.isFrozen, true)
  assert.equal(player.isBig, false)
  const pickupX = player.x
  const pickupScroll = game.attempt.scrollX

  for (let frame = 159; frame <= 217; frame++) {
    const cue = game.step(Right_Dir)
    assert.equal(cue?.squareTwo, undefined)
    audio.step(cue)
    assert.equal(game.score, frame < 163 ? 0 : 1000)
    assert.equal(player.x, pickupX)
    assert.equal(player.y, 176)
    assert.equal(game.attempt.scrollX, pickupScroll)
    assert.equal(blockObjects.powerUp.sprite, undefined)
    if (frame === 164) assert.equal(player.isBig, false)
    if (frame === 165) assert.equal(player.isBig, true)
    if (frame === 168) assert.equal(player.sizePose, 'intermediate')
    if (frame === 188) assert.equal(player.sizePose, 'big')
  }
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [2])
  assert.equal(player.isFrozen, false)
  assert.equal(player.sizePose, 'big')
  game.step(Right_Dir)
  assert.ok(player.x > pickupX)
})

test('mushroom growth keeps the pickup B latch through the final held tick', () => {
  for (const pickupHeld of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
    })
    const { player, fireballs, blockObjects: { powerUp } } = game.attempt
    game.step()
    powerUp.spawn(player.x, player.y + 16, 'mushroom')
    powerUp['item']!.state = 0x80

    assert.equal(game.step(pickupHeld ? B_Button : 0)?.squareTwo, Sfx_PowerUpGrab)
    assert.equal(fireballs['previousBHeld'], pickupHeld)
    const opposite = pickupHeld ? 0 : B_Button
    for (let tick = 1; tick <= 59; tick++) {
      assert.equal(game.step(opposite)?.squareOne, undefined)
      assert.equal(fireballs['previousBHeld'], pickupHeld, `growth tick ${tick}`)
      assert.equal(player.isFrozen, tick < 59)
    }
    game.step(opposite)
    assert.equal(fireballs['previousBHeld'], !pickupHeld)
    assert.deepEqual(fireballs.sprites, [])
  }
})

test('mushroom growth keeps the walk pose until the size artwork takes over', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  const { player, blockObjects: { powerUp } } = attempt
  game.step()
  Object.assign(player, { x: 64, xSpeed: 0x10, xSpeedAbsolute: 0x10, movingDirection: Right_Dir, walkTimer: 1 })
  powerUp.spawn(64, 192)
  powerUp['item']!.state = 0x80

  assert.equal(game.step(Right_Dir)?.squareTwo, Sfx_PowerUpGrab)
  assert.deepEqual([player.x, attempt.playerArtwork.pose, player['walkTimer']], [65, 'walk1', 4])
  for (let tick = 1; tick <= 6; tick++) {
    game.step(Left_Dir | A_Button)
    assert.deepEqual([player.x, player.y, player.xSpeed, player.isBig, attempt.playerArtwork.pose, player['walkTimer']],
      [65, 176, 0x10, false, 'walk2', 4], `growth tick ${tick}`)
  }
  game.step()
  assert.deepEqual([player.isBig, attempt.playerArtwork.sizePose, attempt.playerArtwork.pose], [true, 'small', 'standing'])
})

test('the mushroom growth flag clears with a final Small draw before the live Big pose resumes', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  const { player, blockObjects: { powerUp } } = attempt
  game.step()
  Object.assign(player, { x: 64, xSpeed: 0x10, xSpeedAbsolute: 0x10, movingDirection: Right_Dir, walkTimer: 1 })
  powerUp.spawn(64, 192)
  powerUp['item']!.state = 0x80
  assert.equal(game.step(Right_Dir)?.squareTwo, Sfx_PowerUpGrab)
  for (let tick = 1; tick <= 45; tick++) game.step()
  assert.equal(attempt.playerArtwork.sizePose, 'big')

  game.step()
  assert.deepEqual([player.x, player.isBig, player.isFrozen, attempt.playerArtwork.sizePose, attempt.playerArtwork.pose],
    [65, true, true, 'small', 'standing'])
  game.step(Left_Dir | A_Button)
  assert.deepEqual([player.x, player.isBig, player.isFrozen, attempt.playerArtwork.sizePose, attempt.playerArtwork.bigPose],
    [65, true, true, 'big', 'walk1'])
})

test('staged mushroom growth draws on initialized fourth frames without changing the size or control ticks', () => {
  for (const [pickup, firstAdvance, reset] of [[172, 180, 216], [250, 260, 296]] as const) {
    const game = stagedStandingRetry()
    const { attempt } = game
    const { player, fireballs, blockObjects: { powerUp } } = attempt
    for (let phase = 171; phase < pickup; phase++) game.step()
    Object.assign(player, { x: 64, xSpeed: 0x10, xSpeedAbsolute: 0x10, movingDirection: Right_Dir })
    powerUp.spawn(64, 192, 'mushroom')
    powerUp['item']!.state = 0x80
    const previousX = attempt.spriteX
    assert.equal(game.step(Right_Dir | B_Button)?.squareTwo, Sfx_PowerUpGrab)
    const pickupX = player.x
    assert.equal(attempt.playerSprite.x, previousX)

    for (let phase = pickup + 1; phase <= pickup + 59; phase++) {
      const stagedSize = attempt.playerArtwork.sizePose
      game.step(Right_Dir)
      assert.equal(player.x, pickupX, `held X at phase ${phase}`)
      assert.equal(player.isBig, phase >= pickup + 7, `physical size at phase ${phase}`)
      assert.equal(player.isFrozen, phase < pickup + 59, `control hold at phase ${phase}`)
      assert.equal(fireballs['previousBHeld'], true, `held B latch at phase ${phase}`)
      assert.equal(attempt.playerSprite.artwork.sizePose, stagedSize, `uploaded draw at phase ${phase}`)
      if (phase === firstAdvance - 1 || phase === reset) assert.equal(attempt.playerArtwork.sizePose, 'small')
      if (phase === firstAdvance) assert.equal(attempt.playerArtwork.sizePose, 'intermediate')
      if (phase === reset - 1 || phase === reset + 1) assert.equal(attempt.playerArtwork.sizePose, 'big')
    }
    game.step(Right_Dir)
    assert.ok(player.x > pickupX)
    assert.equal(fireballs['previousBHeld'], false)
    assert.equal(attempt.playerSprite.x, pickupX - attempt.scrollX)
  }
})

test('big Mario senses an overhead tile and a high wall that small Mario misses', () => {
  const blocks = flatGround()
  blocks.setMetatile(2, 8, 0xc4)
  const small = new MarioPlayer(32, 165)
  const big = new MarioPlayer(32, 165)
  big.growFromMushroom()
  for (let frame = 0; frame < 59; frame++) big.step(blocks)
  assert.equal(big.isBig, true)
  for (const player of [small, big]) {
    player.state = PlayerState.Jumping
    player.ySpeed = -1
    player.step(blocks)
    assert.equal(player.y, 164)
  }
  assert.equal(small.ySpeed, -1)
  assert.equal(big.ySpeed, 1)

  blocks.setMetatile(2, 8, 0)
  blocks.setMetatile(3, 9, 0xc4)
  for (const player of [small, big]) {
    player.y = 176
    player.ySpeed = 0
    player.state = PlayerState.Grounded
    player.step(blocks, Right_Dir)
  }
  for (let frame = 0; frame < 24; frame++) {
    small.step(blocks, Right_Dir)
    big.step(blocks, Right_Dir)
  }
  assert.ok(small.x > 40)
  assert.equal(big.x, 34)
})

test('shattering a brick stages the collision removal and renders two mirrored debris pairs', () => {
  const blocks = flatGround()
  const world = new Nametable(64)
  const objects = new BlockObjects(blocks, world)
  const brick = resolveMetatileByte(0x52)
  blocks.setMetatile(16, 7, 0x52)
  world.setMetatile(16, 9, brick.tiles, brick.paletteIndex)

  assert.equal(objects.tryHit(16, 7, 0x52, true), 'shattered')
  assert.equal(objects.score, 50)
  assert.equal(blocks.getMetatile(16, 7), 0x23)
  objects.step(7, 128)
  assert.equal(world.getTile(32, 18), 0x147)
  assert.equal(objects.chunks.length, 0)

  objects.upload()
  assert.deepEqual(objects.chunks.map(({ screenX, y }) => [screenX, y]), [[127, 138], [136, 138], [127, 148], [136, 148]])
  assert.ok(objects.chunks.every(chunk => chunk.flipH && !chunk.flipV))
  assert.equal(world.getTile(32, 18), 0x124)
  assert.equal(world.getPalette(32, 18), 1)
  objects.step(8, 128)
  assert.equal(blocks.getMetatile(16, 7), 0)
  for (let frame = 9; frame <= 70; frame++) {
    objects.upload()
    objects.step(frame, 128)
  }
  objects.upload()
  assert.equal(objects.chunks.length, 0)
  assert.equal(world.getTile(33, 19), 0x124)
  assert.equal(objects.score, 50)
})

test('staged debris uploads the initialized flips from its composition tick', () => {
  const game = stagedStandingRetry()
  const { blockObjects, player, world } = game.attempt
  for (let phase = 171; phase < 175; phase++) game.step()
  const brick = resolveMetatileByte(0x52)
  game.attempt['parser'].blockBuffer.setMetatile(8, 7, 0x52)
  world.setMetatile(8, 9, brick.tiles, brick.paletteIndex)
  Object.assign(player, { x: 128, y: 154, ySpeed: -2, big: true, status: 'big', state: PlayerState.Jumping })
  assert.equal(game.step()?.noise, Sfx_BrickShatter)
  assert.deepEqual([blockObjects.chunks.length, world.getTile(16, 18), game.hudScore], [0, brick.tiles[0], 0])
  game.step()
  assert.deepEqual(blockObjects.chunks.map(({ screenX, y, flipH, flipV }) => [screenX, y, flipH, flipV]), [
    [127, 138, true, true], [136, 138, true, true], [127, 148, true, true], [136, 148, true, true],
  ])
  assert.deepEqual([world.getTile(16, 18), game.hudScore], [0x124, 50])

  game.step()
  assert.deepEqual(blockObjects.chunks.map(({ screenX, y, flipH, flipV }) => [screenX, y, flipH, flipV]), [
    [126, 132, false, false], [137, 132, false, false], [126, 144, false, false], [137, 144, false, false],
  ])
})

test('brick debris masks the left pairs and compares mirrored X as OAM bytes', () => {
  for (const [camera, positions] of [
    [265, [255]], [257, []], [256, [7]], [255, [9]], [254, [1, 10]],
    [9, [246, 255]], [8, [247]], [0, [255, 7]],
  ] as const) {
    const objects = new BlockObjects(flatGround(), new Nametable(64))
    assert.equal(objects.tryHit(16, 7, 0x51, true), 'shattered')
    objects.step(7, camera)
    objects.upload()
    assert.deepEqual(objects.chunks.map(({ screenX, y }) => [screenX, y]),
      [138, 148].flatMap(y => positions.map(x => [x, y])), `camera X=${camera}`)
  }
})

test('high brick debris wraps and masks its upper row without retiring until the bottom limit', () => {
  const objects = new BlockObjects(flatGround(), new Nametable(64))
  assert.equal(objects.tryHit(6, 0, 0x51, true), 'shattered')
  const rowsByFrame = new Map([
    [6, [0, 20]], [7, [252, 18]], [8, [16]], [9, [15]],
    [32, [251, 67]], [33, [255, 73]], [34, [3, 79]],
    [55, [153, 245]], [56, [161, 249]], [57, [169, 248]],
    [65, [234, 248]], [66, [242, 248]], [67, []],
  ])
  for (let frame = 1; frame <= 67; frame++) {
    objects.step(frame)
    objects.upload()
    const rows = rowsByFrame.get(frame)
    if (rows !== undefined) {
      assert.deepEqual(objects.chunks.map(chunk => chunk.y), rows.flatMap(y => [y, y]), `frame ${frame}`)
    }
  }
})

test('lower debris keeps its OAM pair and admits partial rows while the upper pair is hidden', () => {
  const objects = new BlockObjects(flatGround(), new Nametable(64))
  assert.equal(objects.tryHit(6, 0, 0x51, true), 'shattered')
  for (let frame = 1; frame <= 8; frame++) objects.step(frame, 0, false, Uint8Array.of(0xd8, 0xe8))
  objects.upload()
  assert.deepEqual(objects.chunks.map(chunk => [chunk.y, chunk.oamOffset]), [[16, 0xe0], [16, 0xe4]])
  const crowd = [0x30, 0x48, 0x60].flatMap((offset, i) =>
    normalEnemyEntries(offset, 24 + i * 32, 16, []))
  crowd.push(...normalEnemyEntries(0x78, 184, -4, []))
  const entries = objects.chunks.flatMap(({ oamOffset, y }) => oamOffset === undefined ? [] : [{ oamOffset, y }])
  const admitted = evaluateSpriteScanlines([...crowd, ...entries])
  assert.deepEqual(Array.from(admitted.subarray(0xd8 >> 2, 0xe8 >> 2)), [0, 0, 0xf0, 0xf0])
  const pixels = new Set<number>()
  const canvas = { fillStyle: '', fillRect(x: number, y: number) { pixels.add(y * 256 + x) } }
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const chunk of objects.chunks) {
    assert.ok(chunk.oamOffset !== undefined)
    renderBrickChunk(canvas, chunk.screenX, chunk.y, palettes, chunk.flipH, chunk.flipV, chunk.endOfLevel,
      admitted[chunk.oamOffset >> 2])
  }
  const pattern = decodeTile(0x84)
  const expected = objects.chunks.flatMap(({ screenX }) => Array.from(pattern).flatMap((color, i) =>
    color && i < 32 ? [(23 - (i >> 3)) * 256 + screenX + (i & 7)] : []))
  assert.ok(expected.length > 0)
  assert.deepEqual(pixels, new Set(expected))
})

test('retired debris leaves separate slot fractions for the next bounce or shatter', () => {
  for (const shattersOnReuse of [false, true]) {
    const objects = new BlockObjects(flatGround(), new Nametable(64))
    let frame = 0
    const advance = (ticks: number) => {
      for (let tick = 0; tick < ticks; tick++) {
        objects.step(++frame)
        objects.upload()
        objects.tickTimers(false)
      }
    }
    assert.equal(objects.tryHit(6, 7, 0x51, true), 'shattered')
    advance(53)
    assert.deepEqual(objects.chunks, [])

    assert.equal(objects.tryHit(7, 7, 0x51), 'bumped')
    advance(3)
    assert.equal(objects.sprite?.y, 138) // The other slot starts with no fraction.
    advance(13)

    assert.equal(objects.tryHit(8, 7, 0x51, shattersOnReuse), shattersOnReuse ? 'shattered' : 'bumped')
    advance(3)
    if (shattersOnReuse) {
      assert.deepEqual(objects.chunks.map(chunk => chunk.y), [127, 127, 141, 141])
      advance(11)
      assert.deepEqual(objects.chunks.map(chunk => chunk.y), [88, 88, 125, 125])
    } else {
      assert.equal(objects.sprite?.y, 139)
      advance(13)
      assert.equal(objects.tryHit(9, 7, 0x51), 'bumped')
      advance(16)
      assert.equal(objects.tryHit(10, 7, 0x51, true), 'shattered')
      advance(14)
      assert.deepEqual(objects.chunks.map(chunk => chunk.y), [89, 89, 125, 125])
    }
  }
})

test('shatter and bounce replacements wait for buffer 1 and restore slot 1 before slot 0', () => {
  for (const shatterFirst of [false, true]) {
    const blocks = flatGround()
    const world = new Nametable(64)
    const budget = new VramBuffer1Budget()
    const objects = new BlockObjects(blocks, world, undefined, AreaType.Ground, budget)
    const brick = resolveMetatileByte(0x51)
    for (const column of [15, 16]) {
      blocks.setMetatile(column, 7, 0x51)
      world.setMetatile(column, 9, brick.tiles, brick.paletteIndex)
    }
    const uploadBuffer1 = () => {
      objects.upload(1)
      budget.clear()
    }
    assert.equal(objects.tryHit(15, 7, 0x51, shatterFirst), shatterFirst ? 'shattered' : 'bumped')
    objects.step(0)
    uploadBuffer1()
    budget.addTimerWrite()
    for (let frame = 1; frame <= 16; frame++) {
      objects.upload(2)
      objects.tickTimers(false)
      objects.step(frame)
    }
    assert.equal(objects.sprite, undefined)
    assert.equal(blocks.getMetatile(15, 7), STRUCK_BLOCK_METATILE)
    assert.equal(budget.offset, 6)

    assert.equal(objects.tryHit(16, 7, 0x51, true), 'shattered')
    objects.step(17)
    assert.equal(blocks.getMetatile(16, 7), STRUCK_BLOCK_METATILE)
    assert.equal(objects.score, shatterFirst ? 100 : 50)
    uploadBuffer1()
    // An intervening nametable write makes the final shatter patch observable.
    world.setMetatile(16, 9, brick.tiles, brick.paletteIndex)
    objects.step(18)
    assert.deepEqual([blocks.getMetatile(15, 7), blocks.getMetatile(16, 7)], [STRUCK_BLOCK_METATILE, 0])
    assert.equal(budget.offset, 10)
    assert.equal(world.getTile(32, 18), 0x145)
    objects.upload(2)
    objects.step(19)
    assert.equal(blocks.getMetatile(15, 7), STRUCK_BLOCK_METATILE)

    uploadBuffer1()
    assert.equal(world.getTile(32, 18), 0x124)
    assert.equal(world.getPalette(32, 18), 1)
    objects.step(20)
    assert.equal(blocks.getMetatile(15, 7), shatterFirst ? 0 : 0x51)
    assert.equal(budget.offset, 10)
    assert.equal(world.getTile(30, 18), 0x124)
    uploadBuffer1()
    assert.equal(world.getTile(30, 18), shatterFirst ? 0x124 : 0x145)
    assert.ok(objects.chunks.length > 0)
  }
})

test('a reused block slot keeps its pending flag but replaces the new block, not the old one', () => {
  const blocks = flatGround()
  const world = new Nametable(64)
  const budget = new VramBuffer1Budget()
  const objects = new BlockObjects(blocks, world, undefined, AreaType.Ground, budget)
  for (const [column, row, metatile] of [[14, 7, 0x51], [15, 7, 0x52], [16, 6, 0xc0]]) {
    const { tiles, paletteIndex } = resolveMetatileByte(metatile)
    blocks.setMetatile(column, row, metatile)
    world.setMetatile(column, row + 2, tiles, paletteIndex)
  }
  const upload = (buffer: 1 | 2) => {
    objects.upload(buffer)
    if (buffer === 1) budget.clear()
  }
  const stepThrough = (first: number, last: number, buffer: 1 | 2) => {
    for (let frame = first; frame <= last; frame++) {
      upload(buffer)
      objects.tickTimers(false)
      objects.step(frame)
    }
  }
  assert.equal(objects.tryHit(14, 7, 0x51), 'bumped')
  objects.step(0)
  upload(1)
  budget.addTimerWrite()
  stepThrough(1, 16, 2)
  assert.equal(objects.tryHit(15, 7, 0x52, true), 'shattered')
  stepThrough(17, 32, 2)
  assert.equal(objects.tryHit(16, 6, 0xc0), 'bumped')
  objects.step(32)
  assert.deepEqual([blocks.getMetatile(14, 7), blocks.getMetatile(15, 7), blocks.getMetatile(16, 6)],
    [STRUCK_BLOCK_METATILE, STRUCK_BLOCK_METATILE, STRUCK_BLOCK_METATILE])

  stepThrough(33, 33, 1)
  assert.equal(blocks.getMetatile(15, 7), 0)
  assert.equal(blocks.getMetatile(16, 6), STRUCK_BLOCK_METATILE)
  stepThrough(34, 34, 1)
  assert.equal(blocks.getMetatile(14, 7), STRUCK_BLOCK_METATILE)
  assert.equal(blocks.getMetatile(16, 6), 0xc4)
  assert.equal(world.getTile(32, 16), 0x124)
  assert.equal(budget.offset, 10)
  stepThrough(35, 35, 2)
  assert.equal(world.getTile(32, 16), 0x124)
  stepThrough(36, 36, 1)
  assert.equal(world.getTile(32, 16), 0x157)
  assert.equal(world.getTile(28, 18), 0x124)
  assert.equal(objects.sprite?.used, true)
  stepThrough(37, 45, 1)
  stepThrough(46, 46, 1)
  assert.equal(budget.offset, 10)
  stepThrough(47, 47, 1)
  assert.equal(objects.sprite, undefined)
  assert.equal(budget.offset, 0)
})

test('Big Mario breaks a real brick but still bumps the neighboring item block', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  const { player, world, blockObjects } = game.attempt
  game.attempt.scrollX = 127
  player.x = 312
  player.growFromMushroom()
  for (let frame = 0; frame < 59; frame++) game.step()
  for (let frame = 0; frame < 5; frame++) assert.equal(game.step(A_Button)?.noise, undefined)
  const shatter = game.step(A_Button)
  assert.equal(shatter?.noise, Sfx_BrickShatter)
  assert.equal(shatter?.squareOne, undefined)
  assert.equal(game.score, 50)
  assert.equal(player.ySpeed, -2)
  assert.equal(world.getTile(40, 18), 0x145)
  assert.equal(world.getTile(42, 18), 0x153)

  for (let frame = 0; frame < 60; frame++) assert.equal(game.step()?.noise, undefined)
  assert.equal(world.getTile(40, 18), 0x124)
  assert.equal(player.y, 176)
  player.x = 328
  for (let frame = 0; frame < 10; frame++) assert.equal(game.step(A_Button)?.noise, undefined)
  assert.deepEqual(blockObjects.sprite?.used, true)
  assert.equal(blockObjects.chunks.length, 0)
  assert.equal(game.score, 50)
  for (let frame = 0; frame < 70; frame++) game.step()
  assert.equal(world.getTile(42, 18), 0x157)
  assert.ok(blockObjects.powerUp.sprite)
  assert.equal(blockObjects.powerUp.sprite.flowerPalette !== undefined, true)
})

test('only the first enemy above a struck block consumes its marker and earns points', () => {
  const blocks = flatGround()
  const world = new Nametable(64)
  const objects = new BlockObjects(blocks, world)
  const player = new MarioPlayer(320, 176)
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0x6b, 6, 0xff), blocks, 0, cue => player.queueSquareOneCue(cue))
  enemies.step(97, 0, player)
  blocks.setMetatile(22, 11, 0x51)
  assert.equal(objects.tryHit(22, 11, 0x51), 'bumped')
  enemies.step(128, 0, player)
  assert.equal(blocks.getMetatile(22, 11), 0)
  assert.equal(enemies.score, 0)
  assert.deepEqual(enemies.scorePopups, [{ x: 224, y: 173, scoreCode: 1 }])
  assert.equal(player.takeSquareOneCue(), Sfx_EnemySmack)
  assert.equal(enemies.sprites.length, 2)

  for (let frame = 3; frame <= 18; frame++) {
    objects.step(frame - 1)
    objects.upload()
    enemies.step(128, 0, player)
    if (frame === 3) {
      assert.deepEqual(enemies.sprites[0], { x: 225, y: 187, flipH: false, flipV: true })
      assert.equal(enemies.sprites[1].flipV, undefined)
    }
    assert.equal(enemies.score, frame < 7 ? 0 : 100)
  }
  assert.equal(blocks.getMetatile(22, 11), 0x51)
})

test('a Koopa hit from below lands in a stationary upside-down shell', () => {
  const blocks = flatGround()
  const player = new MarioPlayer(320, 176)
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80, 0xff), blocks)
  enemies.step(97, 0, player)
  blocks.setMetatile(22, 11, STRUCK_BLOCK_METATILE)
  enemies.step(128, 0, player)
  assert.equal(blocks.getMetatile(22, 11), 0)
  blocks.setMetatile(22, 11, 0x54)
  enemies.step(128, 0, player)
  assert.equal(enemies.sprites[0].y, 187)
  for (let frame = 4; frame <= 34; frame++) enemies.step(128, 0, player)
  assert.deepEqual(enemies.sprites, [{ x: 251, y: 192, flipH: false, koopa: 'upsideDownShell' }])
  assert.equal(enemies.score, 100)
})

test('a shell kick replaces a pending block award but cannot undo one already credited', () => {
  for (const kickFrame of [8, 10]) {
    const blocks = flatGround()
    const player = new MarioPlayer(300, 176)
    const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80, 0xff), blocks)
    enemies.step(97, 0, player)
    const [shell] = enemies['slots']
    assert.ok(shell && 'shellChain' in shell)
    for (let frame = 2; frame <= kickFrame + 6; frame++) {
      if (frame === 3) blocks.setMetatile(22, 11, STRUCK_BLOCK_METATILE)
      if (frame === 4) blocks.setMetatile(22, 11, 0x54)
      if (frame === kickFrame) {
        player.x = shell.x - 8
        player.y = shell.y - 13
      } else {
        player.x = 300
      }
      enemies.step(128, 0, player)
      if (frame === 3) assert.equal(enemies.scorePopups[0]?.scoreCode, 1)
      if (frame === kickFrame) assert.equal(enemies.scorePopups[0]?.scoreCode, 10)
      const blockPoints = kickFrame > 8 && frame >= 8 ? 100 : 0
      const kickPoints = frame >= kickFrame + 5 ? 8000 : 0
      assert.equal(enemies.score, blockPoints + kickPoints, `kick on ${kickFrame}, score on ${frame}`)
    }
  }
})

test('kicking a block-bumped shell pauses its vertical update for the kick and keeps it upside down', () => {
  for (const sameTick of [true, false]) {
    const blocks = flatGround()
    const player = new MarioPlayer(sameTick ? 346 : 320, sameTick ? 165 : 157)
    const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80 | (sameTick ? RedKoopa : GreenKoopa), 0xff), blocks, 0,
      cue => player.queueSquareOneCue(cue))
    enemies.step(97, 0, player)
    const [shell] = enemies['slots']
    assert.ok(shell && 'shellChain' in shell)
    const advance = () => enemies.step(128, 0, player)
    blocks.setMetatile(22, 11, STRUCK_BLOCK_METATILE)
    advance()
    assert.equal(blocks.getMetatile(22, 11), 0)
    blocks.setMetatile(22, 11, 0x54)
    if (!sameTick) {
      assert.deepEqual([shell.state, shell.x, shell.y], ['knocked', 353, 179])
      advance()
      assert.deepEqual([shell.x, shell.y, shell.yMoveForce, shell.yPositionFraction], [354, 176, 122, 61])
      player.x = 362
      advance()
    }

    assert.deepEqual([shell.state, shell.x, shell.y, shell.xSpeed, shell.ySpeed, shell.yMoveForce, shell.yPositionFraction],
      sameTick ? ['sliding', 355, 182, 48, -3, 0, 0] : ['sliding', 351, 176, -48, -3, 122, 61])
    assert.equal(player.takeSquareOneCue(), Sfx_EnemySmack)
    assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), [10])
    player.x = 300
    advance()
    assert.deepEqual(enemies.sprites[0], sameTick
      ? { x: 227, y: 190, koopa: 'upsideDownShell', flipH: false, red: true }
      : { x: 223, y: 184, koopa: 'upsideDownShell', flipH: false })
    assert.deepEqual([shell.x, shell.y, shell.xPositionFraction, shell.yMoveForce, shell.yPositionFraction],
      sameTick ? [356, 179, 128, 61, 0] : [349, 173, 128, 183, 183])
  }
})

test('a block bump inverts a sliding shell without changing whether gravity runs on the impact tick', () => {
  for (const falling of [false, true]) {
    const blocks = flatGround()
    const objects = new BlockObjects(blocks, new Nametable(64))
    const player = new MarioPlayer(falling ? 320 : 400, 176)
    const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80, 0xff), blocks, 0, cue => player.queueSquareOneCue(cue))
    enemies.step(97, 0, player)
    const [shell] = enemies['slots']
    assert.ok(shell && 'shellChain' in shell)
    shell.state = 'stunned'
    shell.kick(320)
    const advance = () => enemies.step(128, 0, player)
    const column = falling ? 23 : 22
    if (falling) {
      shell.x = 359
      blocks.setMetatile(22, 11, 0)
      advance()
      assert.deepEqual([shell.x, shell.xPositionFraction, shell.yMoveForce], [360, 128, 61])
    }
    blocks.setMetatile(column, 11, 0x51)
    assert.equal(objects.tryHit(column, 11, 0x51), 'bumped')
    advance()
    assert.deepEqual([shell.state, shell.x, shell.xSpeed, shell.y, shell.ySpeed, shell.yMoveForce, shell.yPositionFraction],
      falling ? ['sliding', 360, 16, 179, -3, 122, 61] : ['sliding', 351, -16, 182, -3, 0, 0])
    assert.equal(blocks.getMetatile(column, 11), 0)
    assert.equal(enemies.sprites[0].koopa, 'shell')
    assert.deepEqual(enemies.scorePopups, [{ x: falling ? 232 : 224, y: 175, scoreCode: 1 }])
    assert.equal(player.takeSquareOneCue(), undefined)

    advance()
    assert.deepEqual(enemies.sprites[0], { x: falling ? 232 : 223, y: falling ? 187 : 190, koopa: 'upsideDownShell', flipH: false })
    assert.deepEqual([shell.x, shell.y, shell.xPositionFraction, enemies.score], falling ? [359, 176, 128, 0] : [351, 179, 128, 0])
    for (let elapsed = 2; elapsed <= 5; elapsed++) {
      advance()
      assert.equal(enemies.score, elapsed < 5 ? 0 : 100)
    }
  }
})

test('bumping or breaking a brick collects a normal coin directly above it without erasing its neighbor', () => {
  for (const big of [false, true]) {
    const blocks = flatGround()
    const world = new Nametable(64)
    const objects = new BlockObjects(blocks, world)
    for (const [column, row, metatile] of [[16, 7, 0x51], [16, 6, 0xc2], [17, 6, 0xc2], [16, 5, 0xc2]]) {
      blocks.setMetatile(column, row, metatile)
      const { tiles, paletteIndex } = resolveMetatileByte(metatile)
      world.setMetatile(column, row + 2, tiles, paletteIndex)
    }

    objects.tryHit(16, 7, 0x51, big)
    assert.equal(objects.takeNoiseCue(), big ? Sfx_BrickShatter : undefined)
    assert.equal(objects.takeSquareTwoCue(), Sfx_CoinGrab)
    assert.equal(objects.coins, 1)
    assert.equal(objects.score, big ? 250 : 200)
    assert.equal(blocks.getMetatile(16, 6), 0)
    assert.equal(blocks.getMetatile(16, 5), 0xc2)
    assert.equal(blocks.getMetatile(17, 6), 0xc2)
    assert.equal(world.getTile(32, 16), 0x1a5)
    objects.miscObjects.step(10, 0)
    assert.deepEqual(objects.miscObjects.sprites, [{ x: 261, y: 123, spinFrame: 1 }])

    objects.upload()
    assert.equal(world.getTile(32, 16), 0x124)
    assert.equal(world.getTile(32, 18), 0x124)
    assert.equal(world.getTile(34, 16), 0x1a5)
    assert.equal(world.getPalette(32, 16), 3)
  }
})

test('a head pickup takes priority over the feet even without rising or penetrating a tile', () => {
  const blocks = flatGround()
  const world = new Nametable(64)
  const objects = new BlockObjects(blocks, world)
  const player = new MarioPlayer(248, 176)
  blocks.setMetatile(16, 10, 0xc2)
  blocks.setMetatile(15, 11, 0xc2)
  const { tiles, paletteIndex } = resolveMetatileByte(0xc2)
  world.setMetatile(16, 12, tiles, paletteIndex)

  player.step(blocks, 0, undefined, objects)
  assert.equal(objects.score, 200)
  assert.equal(objects.coins, 1)
  assert.equal(blocks.getMetatile(16, 10), 0)
  assert.equal(blocks.getMetatile(15, 11), 0xc2)
  assert.equal(world.getTile(32, 24), 0x1a5)
  objects.upload()
  assert.equal(world.getTile(32, 24), 0x124)
  assert.equal(world.getPalette(32, 24), 3)
  player.step(blocks, 0, undefined, objects)
  assert.equal(objects.coins, 2)
  player.step(blocks, 0, undefined, objects)
  objects.miscObjects.step(3, 0)
  assert.equal(objects.score, 400)
  assert.equal(objects.miscObjects.sprites.length, 0)
})

test('an underwater coin credits on contact and replaces all four tiles without changing the palette', () => {
  for (const initialCoins of [0, 99]) {
    const sources = { areaData: [], enemyData: [] }
    registerAreaData(sources, 0x00, Uint8Array.of(0x50, 1, 0x2a, 0x41, 0xfd), Uint8Array.of(0xff))
    const game = new WorldOneGame(getAreaDataAddrs(0x00, sources), sources)
    const { player, parser, blockObjects, world } = game.attempt
    for (let coin = 0; coin < initialCoins; coin++) {
      parser.blockBuffer.setMetatile(0, 5, 0xc3)
      assert.equal(blockObjects.tryCollectCoin(0, 5), true)
    }
    blockObjects.upload()
    blockObjects.takeSquareTwoCue()
    const readCoinTiles = (x: number) =>
      [world.getTile(x, 24), world.getTile(x, 25), world.getTile(x + 1, 24), world.getTile(x + 1, 25)]
    assert.equal(parser.blockBuffer.getMetatile(2, 10), 0xc3)
    const originalTiles = resolveMetatileByte(0xc3).tiles
    assert.deepEqual(readCoinTiles(4), [...originalTiles])
    const cue = initialCoins === 99 ? Sfx_ExtraLife : Sfx_CoinGrab
    const reward = [(initialCoins + 1) * 200, (initialCoins + 1) % 100, initialCoins === 99 ? 4 : 3]

    player.x = 33
    assert.equal(game.step()?.squareTwo, cue)
    assert.equal(parser.blockBuffer.getMetatile(2, 10), 0)
    assert.deepEqual([game.score, game.coins, game.lives], reward)
    assert.equal(game.attempt['vramBuffer1'].offset, 14)
    assert.deepEqual(readCoinTiles(4), [...originalTiles])

    assert.equal(game.step()?.squareTwo, undefined)
    assert.deepEqual(readCoinTiles(4), [0x126, 0x126, 0x126, 0x126])
    assert.equal(world.getPalette(4, 24), 3)
    assert.deepEqual(readCoinTiles(6), [...originalTiles])
    assert.equal(parser.blockBuffer.getMetatile(3, 10), 0xc3)
    assert.deepEqual(blockObjects.miscObjects.sprites, [])
    assert.deepEqual([game.score, game.coins, game.lives], reward)
  }
})

test('the right foot collects a coin only when the left foot finds empty space', () => {
  const blocks = flatGround()
  const objects = new BlockObjects(blocks, new Nametable(64))
  const player = new MarioPlayer(36, 176)
  blocks.setMetatile(3, 11, 0xc2)
  player.step(blocks, 0, undefined, objects)
  assert.equal(player.state, PlayerState.Grounded)
  assert.equal(objects.coins, 0)
  assert.equal(blocks.getMetatile(3, 11), 0xc2)

  blocks.setMetatile(2, 11, 0)
  player.step(blocks, 0, undefined, objects)
  assert.equal(blocks.getMetatile(3, 11), 0)
  assert.equal(objects.coins, 1)
  assert.equal(player.state, PlayerState.Falling)
})

test('both side probes collect loose coins without stopping horizontal movement', () => {
  for (const [x, column, metatile, direction] of [[45, 2, 0xc2, Left_Dir], [35, 3, 0xc3, Right_Dir]]) {
    const blocks = flatGround()
    const objects = new BlockObjects(blocks, new Nametable(64))
    const player = new MarioPlayer(x, 176)
    blocks.setMetatile(column, 10, metatile)

    player.step(blocks, direction, undefined, objects)
    assert.equal(objects.coins, 1)
    assert.equal(objects.takeSquareTwoCue(), Sfx_CoinGrab)
    assert.equal(player.takeSquareOneCue(), undefined)
    assert.equal(blocks.getMetatile(column, 10), 0)
    assert.equal(player.sideCollisionTimer, 0)
    player.step(blocks, direction, undefined, objects)
    assert.equal(objects.coins, 1)
    assert.equal(objects.takeSquareTwoCue(), undefined)
  }
})

test('side probes visit upper and lower on the left before the right, skipping upper pipe tops and climbables', () => {
  for (const [upperLeft, lowerLeft, coins, x] of [
    [0x51, 0xc2, [], 69], [0x5f, 0xc2, [], 68],
    [0x1c, 0xc2, [[4, 10]], 68], [0x6b, 0xc2, [[4, 10]], 68],
    [VINE_METATILE, 0xc2, [[4, 10]], 68], [0x6d, 0xc2, [[4, 10]], 68],
    [0xc2, 0xc2, [[4, 9]], 68], [0, 0, [[5, 9]], 68],
  ] as const) {
    const blocks = flatGround()
    const objects = new BlockObjects(blocks, new Nametable(64))
    const player = new MarioPlayer(68, 176, 'big')
    blocks.setMetatile(4, 9, upperLeft)
    blocks.setMetatile(4, 10, lowerLeft)
    blocks.setMetatile(5, 9, 0xc2)
    blocks.setMetatile(5, 10, 0xc2)

    player.step(blocks, 0, undefined, objects)
    assert.deepEqual([player.x, objects.coins], [x, coins.length], `upper-left=${upperLeft}`)
    assert.deepEqual([blocks.getMetatile(4, 9), blocks.getMetatile(4, 10), blocks.getMetatile(5, 9), blocks.getMetatile(5, 10)],
      [upperLeft, lowerLeft, 0xc2, 0xc2].map((tile, i) =>
        coins.some(([column, row]) => column === 4 + (i >> 1) && row === 9 + (i & 1)) ? 0 : tile),
      `upper-left=${upperLeft}`)
  }
})

test('the 100th coin credits a life immediately and plays the award on the next sound pass', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const game = new WorldOneGame(resolveAreaData(0, 0))
  const { player, parser, blockObjects } = game.attempt
  for (let coin = 0; coin < 98; coin++) {
    parser.blockBuffer.setMetatile(3, 10, 0xc2)
    assert.equal(blockObjects.tryCollectCoin(3, 10), true)
  }
  for (const [cue, tally, lives] of [[Sfx_CoinGrab, 99, 3], [Sfx_ExtraLife, 0, 4]] as const) {
    player.x = 35
    parser.blockBuffer.setMetatile(3, 10, 0xc2)
    const request = game.step(Right_Dir)
    assert.equal(request?.squareTwo, cue)
    audio.step(request)
    assert.equal(sounds.length, tally === 99 ? 0 : 1)
    assert.deepEqual([game.coins, game.lives], [tally, lives])
  }
  const next = game.step()
  assert.equal(next?.squareTwo, undefined)
  audio.step(next)
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [2, 3])
  assert.equal(sounds[0].stoppedAt, sounds[1].startedAt)
  assert.equal(Math.round(sounds[1].buffer!.duration * NTSC_FRAME_RATE), 47)
  assert.equal(game.score, 20000)
})

test('multi-coin bricks restore before the eleventh interval tick and pay one final coin on expiry', () => {
  for (const [metatile, finalHit, frozenTicks] of [[0x58, 232, 0], [0x5d, 268, 36]]) {
    const blocks = flatGround()
    const objects = new BlockObjects(blocks, new Nametable(64))
    blocks.setMetatile(16, 7, metatile)

    for (let frame = 1; frame <= finalHit + 16; frame++) {
      objects.upload()
      objects.tickTimers(frame > 60 && frame <= 60 + frozenTicks)
      if (frame === 1 || frame === finalHit - 21 || frame === finalHit) {
        assert.equal(blocks.getMetatile(16, 7), metatile)
        assert.equal(objects.tryHit(16, 7, metatile, true), 'bumped')
      }
      if (frame === finalHit + 1) assert.equal(objects.sprite?.used, true)
      objects.step(frame)
    }

    assert.equal(objects.coins, 3)
    assert.equal(objects.score, 600)
    assert.equal(blocks.getMetatile(16, 7), 0xc4)
    assert.equal(objects.chunks.length, 0)
  }
})

test('parsing another multi-coin brick clears the shared timer flag', () => {
  const area = resolveAreaData(0, 0)
  const parser = createAreaColumnParser(Uint8Array.of(0x07, 0x07, 0x47, 0x07, 0xfd),
    area.header, area.areaType, 0, 0, { onCoinBrickParsed: () => objects.resetBrickCoinTimerFlag() })
  const objects = new BlockObjects(parser.blockBuffer, new Nametable(64))
  const blocks = parser.blockBuffer
  parser.parseColumn()
  assert.equal(blocks.getMetatile(0, 7), 0x58)
  for (let frame = 1; frame <= 232; frame++) {
    objects.upload()
    objects.tickTimers(false)
    if (frame === 1) objects.tryHit(0, 7, 0x58)
    objects.step(frame)
  }
  for (let column = 1; column <= 4; column++) {
    parser.incrementColumn()
    parser.parseColumn()
  }
  assert.equal(blocks.getMetatile(4, 7), 0x58)
  assert.equal(objects.tryHit(4, 7, 0x58), 'bumped')
  for (let frame = 233; frame <= 249; frame++) {
    objects.upload()
    objects.tickTimers(false)
    objects.step(frame)
  }
  assert.equal(blocks.getMetatile(4, 7), 0x58)
  assert.equal(objects.coins, 2)
})

test('the first World 1-1 hidden 1-UP is collision-only and consumes the area flag', () => {
  const area = resolveAreaData(0, 0)
  for (const available of [true, false]) {
    const parser = createAreaColumnParser(area.objectData, area.header, area.areaType, 0, 0,
      { hidden1UpAvailable: available })
    for (let column = 0; column <= 63; column++) {
      parser.parseColumn()
      assert.equal(parser.metatileBuffer.includes(0x60), false)
      parser.incrementColumn()
    }
    assert.equal(parser.hidden1UpAvailable, available)
    parser.parseColumn()
    assert.equal(parser.blockBuffer.getMetatile(64, 6), available ? 0x60 : 0)
    const { tiles } = resolveMetatileByte(parser.metatileBuffer[6])
    assert.deepEqual(tiles, [0x124, 0x124, 0x124, 0x124])
    assert.equal(parser.hidden1UpAvailable, false)
  }
})

test('a hidden 1-UP grants one delayed life, stages both sounds, and stays unavailable on retry', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0),
    objectData: Uint8Array.of(0x46, 0x03, 0xfd),
    enemyData: Uint8Array.of(0xff),
  })
  const { player, world, blockObjects } = game.attempt
  assert.equal(world.getTile(8, 16), 0x124)
  assert.equal(game.attempt.hidden1UpAvailable, false)
  player.x = 56
  for (let frame = 0; frame < 18; frame++) game.step(A_Button)
  for (let frame = 0; frame < 150 && blockObjects.powerUp.sprite?.y !== 192; frame++) game.step()
  const mushroom = blockObjects.powerUp.sprite
  assert.ok(mushroom?.extraLife)
  assert.equal(mushroom.y, 192)
  assert.equal(world.getTile(8, 16), 0x157)
  player.x = mushroom.x - 6
  let audioTick = 0
  const step = (buttons = 0, competingCoin = false) => {
    const cue = game.step(buttons)
    audio.step(competingCoin ? { ...cue, squareTwo: Sfx_CoinGrab } : cue)
    audioTick++
    return cue?.squareTwo
  }
  const pickupCues = []
  for (let frame = 0; frame < 4 && !blockObjects.powerUp.scorePopup; frame++) {
    const cue = step(Right_Dir)
    if (cue !== undefined) pickupCues.push(cue)
  }
  assert.deepEqual(pickupCues, [Sfx_PowerUpGrab])
  assert.equal(sounds.length, 0)
  const pickupTick = audioTick
  assert.equal(blockObjects.powerUp.scorePopup?.scoreCode, 0x0b)
  for (let frame = 0; frame < 4; frame++) assert.equal(step(), undefined)
  assert.equal(game.lives, 3)
  assert.equal(step(), Sfx_ExtraLife)
  const creditTick = audioTick
  assert.deepEqual([game.lives, game.score, game.coins, player.isBig, player.isFrozen], [4, 0, 0, false, false])
  assert.equal(sounds.length, 1)
  assert.equal(sounds[0].stoppedAt, undefined)
  for (let frame = 1; frame <= 48; frame++) assert.equal(step(0, frame === 48), undefined)
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [pickupTick + 1, creditTick + 1])
  assert.equal(sounds[0].stoppedAt, sounds[1].startedAt)
  assert.equal(Math.round(sounds[1].buffer!.duration * NTSC_FRAME_RATE), 47)
  assert.equal(step(0, true), undefined)
  assert.equal(Math.round(sounds[2].startedAt! * NTSC_FRAME_RATE), creditTick + 49)
  assert.equal(blockObjects.powerUp.scorePopup, undefined)
  assert.equal(game.lives, 4)

  player.y = 0x500
  game.step()
  game.step()
  finishIntermission(game)
  assert.equal(game.lives, 3)
  assert.equal(game.attempt.hidden1UpAvailable, false)
  game.attempt.player.x = 56
  for (let frame = 0; frame < 100; frame++) game.step(A_Button)
  assert.equal(game.attempt.world.getTile(8, 16), 0x124)
  assert.equal(game.attempt.blockObjects.powerUp.sprite, undefined)
})

test('a collected mushroom uploads its final sprite and popup without delaying removal or score', () => {
  const game = new WorldOneGame({ ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0xff) })
  const { attempt } = game
  const { player, blockObjects: { powerUp } } = attempt
  player.x = 56
  powerUp.spawn(64, 192)
  Object.assign(powerUp['item']!, { state: 0x80, xSpeed: 0x10 })
  game.step()
  assert.equal(powerUp.sprite?.x, 65)
  assert.equal(attempt.powerUpSprite, undefined)

  assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
  assert.equal(powerUp['item'], undefined)
  assert.equal(player.isGrowingFromMushroom, true)
  assert.deepEqual([powerUp.sprite?.x, attempt.powerUpSprite?.x, game.score], [66, 65, 0])
  assert.equal(attempt.pickupScoreSprite, undefined)
  assert.deepEqual(powerUp.scorePopup, { x: 66, y: 175, scoreCode: 6, oamOffset: 0xa0 })

  game.step()
  assert.equal(powerUp.sprite, undefined)
  assert.equal(attempt.powerUpSprite?.x, 66)
  assert.deepEqual(attempt.pickupScoreSprite, { x: 66, y: 175, scoreCode: 6, oamOffset: 0xa0 })
  assert.equal(powerUp.scorePopup?.y, 174)
  game.step()
  assert.equal(attempt.powerUpSprite, undefined)
  for (let tick = 3; tick <= 4; tick++) game.step()
  assert.deepEqual([game.score, game.hudScore], [0, 0])
  game.step()
  assert.deepEqual([game.score, game.hudScore], [1000, 0])
  game.step()
  assert.deepEqual([game.score, game.hudScore], [1000, 1000])
  assert.equal(attempt.pickupScoreSprite?.y, 170)
  for (let tick = 9; tick <= 49; tick++) game.step()
  const lastPopup = { x: 66, y: 128, scoreCode: 6, oamOffset: 0x58 }
  assert.deepEqual(powerUp.scorePopup, lastPopup)
  game.step()
  assert.equal(powerUp.scorePopup, undefined)
  assert.deepEqual(attempt.pickupScoreSprite, lastPopup)
  game.step()
  assert.equal(attempt.pickupScoreSprite, undefined)
  assert.deepEqual([game.score, game.hudScore], [1000, 1000])
})

test('the pickup score writes after enemy scores without dropping their credits', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x6b, 0x80 | HammerBro, 0xff),
  })
  const { attempt } = game
  const { player, enemies, blockObjects: { powerUp } } = attempt
  attempt.scrollX = 97
  player.x = 153
  game.step()
  const [bro] = enemies.hammerBros
  Object.assign(bro, { x: 320, y: 112, defeated: true })
  enemies['queuePoints'](bro, 6, 104, 145)
  powerUp.spawn(161, 192)
  Object.assign(powerUp['item']!, { state: 0x80, xSpeed: 0x10 })
  assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
  assert.equal(enemies.scorePopups.length, 1)
  assert.equal(attempt.pickupScoreSprite, undefined)

  game.step()
  assert.deepEqual([attempt.enemyScoreSprites, attempt.pickupScoreSprite?.oamOffset, attempt.powerUpSprite?.oamOffset],
    [[], 0xa0, 0x70])
  for (let tick = 4; tick <= 8; tick++) {
    game.step()
    assert.deepEqual([game.score, game.hudScore], [tick < 7 ? 0 : 2000, tick < 8 ? 0 : 2000])
  }
})

test('the original question block releases a stationary Fire Flower for Super Mario', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  const { player, world, blockObjects } = game.attempt
  game.attempt.scrollX = 127
  player.x = 328
  player.growFromMushroom()
  for (let frame = 0; frame < 59; frame++) game.step()
  for (let frame = 0; frame < 12; frame++) game.step(A_Button)
  for (let frame = 0; frame < 73; frame++) game.step()
  assert.equal(world.getTile(42, 18), 0x157)
  const flower = blockObjects.powerUp.sprite
  assert.deepEqual(flower, { x: 336, y: 127, behindBackground: false, flowerPalette: 1, oamOffset: 0xa8 })
  for (let frame = 0; frame < 4; frame++) game.step()
  assert.deepEqual(blockObjects.powerUp.sprite, { ...flower, flowerPalette: 3, oamOffset: 0x28 })
  assert.equal(game.score, 0)
  assert.equal(game.coins, 0)

  player.x = 318
  player.y = 112
  player.state = PlayerState.Grounded
  for (let frame = 0; frame < 35 && !player.isFiery; frame++) game.step(Right_Dir)
  assert.equal(player.isFiery, true)
  assert.equal(game.score, 0)
  assert.equal(player.isFrozen, true)
  assert.equal(player.spritePalette, 0)
  const pickupX = player.x
  const pickupScroll = game.attempt.scrollX
  const palettes = new Set<number>()
  for (let frame = 1; frame <= 63; frame++) {
    game.step(Right_Dir)
    assert.equal(game.score, frame < 5 ? 0 : 1000)
    palettes.add(player.spritePalette)
    assert.equal(player.x, pickupX)
    assert.equal(game.attempt.scrollX, pickupScroll)
    assert.equal(player.isFrozen, frame < 63)
    assert.equal(blockObjects.powerUp.sprite, undefined)
  }
  assert.equal(palettes.size, 4)
  assert.equal(player.spritePalette, 0)
  game.step(Right_Dir)
  assert.ok(player.x > pickupX)
  assert.equal(game.score, 1000)
  player.takeEnemyHit()
  assert.equal(player.isFiery, false)
  assert.equal(player.form, 'small')
  assert.equal(player.isBig, true)
  assert.equal(player.isDying, false)
})

test('Fire Flower pickup plays on the next pass even if the Fire palette upload waits', async t => {
  const sounds = recordAudioSources(t)
  for (const coin of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
    })
    const { attempt } = game
    const { player, blockObjects: { powerUp } } = attempt
    game.step()
    Object.assign(player, { x: 64, big: true, status: 'big' })
    powerUp.spawn(64, 192, 'flower')
    powerUp['item']!.state = 0x80
    if (coin) attempt['parser'].blockBuffer.setMetatile(4, 11, 0xc2)

    const audio = new GameAudio()
    await audio.activate()
    const noteIndex = sounds.length
    const pickup = game.step()
    assert.equal(pickup?.squareTwo, Sfx_PowerUpGrab)
    audio.step(pickup)
    assert.equal(sounds.length, noteIndex)
    assert.deepEqual([player.isFiery, player.isChangingToFire, attempt.playerArtwork.usesFieryPalette],
      [true, true, false])
    assert.equal(attempt['vramBuffer1'].offset, coin ? 21 : 7)

    audio.step(game.step())
    assert.deepEqual(sounds.slice(noteIndex).map(sound => Math.round(sound.startedAt! * NTSC_FRAME_RATE)), [2])
    assert.equal(Math.round(sounds[noteIndex].buffer!.duration * NTSC_FRAME_RATE), 53)
    assert.equal(attempt.playerArtwork.usesFieryPalette, !coin)
    if (coin) {
      assert.equal(attempt['vramBuffer1'].offset, 21)
      audio.step(game.step())
      assert.equal(attempt.playerArtwork.usesFieryPalette, true)
      assert.equal(sounds.length, noteIndex + 1)
    }
  }
})

test('Fire Flower artwork advances an expired walk pose but holds motion and the reloaded timer', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  const { player, blockObjects: { powerUp } } = attempt
  game.step()
  Object.assign(player, {
    x: 64, big: true, status: 'big', xSpeed: 0x10, xSpeedAbsolute: 0x10, movingDirection: Right_Dir, walkTimer: 1,
  })
  powerUp.spawn(64, 192, 'flower')
  powerUp['item']!.state = 0x80

  assert.equal(game.step(Right_Dir)?.squareTwo, Sfx_PowerUpGrab)
  assert.deepEqual([player.x, attempt.playerArtwork.bigPose, player['walkTimer']], [65, 'walk1', 4])
  for (let tick = 1; tick <= 63; tick++) {
    game.step(Left_Dir | A_Button)
    assert.deepEqual([player.x, player.y, player.xSpeed, attempt.playerArtwork.bigPose, player['walkTimer']],
      [65, 176, 0x10, 'walk2', 4], `transformation tick ${tick}`)
  }
  assert.equal(player.isChangingToFire, false)
})

test('an airborne Fire Flower pickup draws the newly grounded pose on contact', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  const { player, blockObjects: { powerUp } } = attempt
  game.step()
  Object.assign(player, { x: 64, y: 96, big: true, status: 'big', state: PlayerState.Falling })
  powerUp.spawn(64, 112, 'flower')
  powerUp['item']!.state = 0x80
  assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
  assert.equal(attempt.playerArtwork.bigPose, 'standing')
})

test('the final Fire Flower draw resets palette zero before Star colors resume', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  const { player, blockObjects: { powerUp } } = attempt
  for (let tick = 0; tick < 5; tick++) game.step()
  Object.assign(player, { x: 64, big: true, status: 'big' })
  player.startStarInvincibility()
  powerUp.spawn(64, 192, 'flower')
  powerUp['item']!.state = 0x80
  assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)

  for (let tick = 0; tick < 62; tick++) game.step()
  assert.deepEqual([player.isChangingToFire, attempt.playerPalette, attempt['queuedStarPalette']], [true, 1, 2])
  assert.equal(game.step(B_Button)?.squareOne, undefined)
  assert.deepEqual([player.isChangingToFire, player.isStarInvincible, attempt.playerPalette, attempt['queuedStarPalette']],
    [false, true, 0, 2])
  assert.equal(game.step(B_Button)?.squareOne, Sfx_Fireball)
  assert.equal(attempt.playerPalette, 2)
})

test('a synchronous entrance uses the game frame for Fire Flower flashes without moving the upload or reset', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, areaType: AreaType.Water, header: { ...base.header, playerEntranceCtrl: 1, terrainControl: 0 },
    objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  const { player, blockObjects } = attempt
  for (let frame = 1; frame <= 21; frame++) game.step()
  Object.assign(player, { x: 64, y: 96, big: true, status: 'big' })
  player.startStarInvincibility()
  blockObjects.powerUp.spawn(64, 112, 'flower')
  blockObjects.powerUp['item']!.state = 0x80

  assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
  assert.equal(player.usesFieryPalette, false)
  blockObjects.clearMetatile(8, 8)
  game.step()
  assert.deepEqual([player.usesFieryPalette, attempt.playerPalette], [false, 1])
  assert.deepEqual([attempt.playerSprite.artwork.usesFieryPalette, attempt.playerSprite.palette], [false, 0])
  game.step()
  assert.deepEqual([player.usesFieryPalette, attempt.playerPalette], [true, 2])
  assert.deepEqual([attempt.playerSprite.artwork.usesFieryPalette, attempt.playerSprite.palette], [true, 1])

  for (let frame = 25; frame <= 84; frame++) {
    const stagedPalette = attempt.playerPalette
    game.step()
    assert.equal(attempt.playerSprite.palette, stagedPalette)
  }
  assert.deepEqual([player.isChangingToFire, attempt.playerPalette], [true, 1])
  assert.equal(game.step(B_Button)?.squareOne, undefined)
  assert.deepEqual([player.isChangingToFire, attempt.playerPalette], [false, 0])
  assert.equal(attempt.playerSprite.palette, 1)
  assert.equal(game.step(B_Button)?.squareOne, Sfx_Fireball)
  assert.equal(attempt.playerPalette, 2)
  assert.equal(attempt.playerSprite.palette, 0)
  assert.deepEqual(attempt.fireballDraw.sprites, [])
  const stagedShot = attempt.fireballs.sprites.slice()
  assert.equal(stagedShot.length, 1)
  game.step(B_Button)
  assert.equal(attempt.playerSprite.palette, 2)
  assert.deepEqual(attempt.fireballDraw.sprites, stagedShot)
})

test('the Fire Flower transition preserves the pickup B latch through the final palette tick', () => {
  for (const { pickupHeld, heldFrom, heldAtControl, firesAtControl } of [
    { pickupHeld: false, heldFrom: 17, heldAtControl: true, firesAtControl: true },
    { pickupHeld: false, heldFrom: 63, heldAtControl: false, firesAtControl: false },
    { pickupHeld: true, heldFrom: 63, heldAtControl: true, firesAtControl: false },
  ]) {
    const game = new WorldOneGame(resolveAreaData(0, 0))
    const { player, fireballs, blockObjects } = game.attempt
    player.growFromMushroom()
    for (let tick = 0; tick < 59; tick++) game.step()
    blockObjects.powerUp.spawn(player.x, player.y + 16, 'flower')
    for (let tick = 0; tick < 76 && !player.isFiery; tick++) game.step(pickupHeld ? B_Button : 0)
    assert.equal(player.isFiery && player.isFrozen, true)

    for (let tick = 1; tick <= 63; tick++) {
      assert.equal(game.step(tick >= heldFrom ? B_Button : 0)?.squareOne, undefined, `palette tick ${tick}`)
      assert.deepEqual(fireballs.sprites, [])
    }
    assert.equal(player.isFrozen, false)
    assert.equal(game.step(heldAtControl ? B_Button : 0)?.squareOne, firesAtControl ? Sfx_Fireball : undefined)
    assert.equal(fireballs.sprites.length, Number(firesAtControl))
    assert.equal(player.throwingRows, firesAtControl ? 4 : 0)
    if (!firesAtControl) {
      game.step()
      assert.equal(game.step(B_Button)?.squareOne, Sfx_Fireball)
    } else {
      assert.equal(game.step(B_Button)?.squareOne, undefined)
    }
  }
})

test('growth bricks select the item at spawn, but pickup uses Mario’s current size', () => {
  const blocks = flatGround()
  const objects = new BlockObjects(blocks, new Nametable(64))
  blocks.setMetatile(4, 7, 0x55)
  assert.equal(objects.tryHit(4, 7, 0x55, true), 'bumped')
  for (let frame = 1; frame <= 68; frame++) {
    objects.upload()
    objects.tickTimers(false)
    objects.step(frame)
    objects.powerUp.step(frame, 0, false)
  }
  assert.ok(objects.powerUp.sprite?.flowerPalette)
  assert.equal(blocks.getMetatile(4, 7), 0xc4)
  const small = new MarioPlayer(64, 112)
  assert.equal(objects.powerUp.collect(68, 0, small), 'growth')
  assert.equal(small.isFiery, false)
  for (let frame = 0; frame < 59; frame++) small.step(blocks)
  assert.equal(small.isBig, true)
  assert.equal(small.isFiery, false)
})

test('only accepted fiery B presses launch and emit a cue, respecting both slots', () => {
  const blocks = flatGround()
  const shots = new FireballSystem(blocks)
  const player = makeFireMario(blocks, 40)
  const small = new MarioPlayer(40, 176)
  shots.step(1, 0, B_Button, small)
  assert.equal(small.takeSquareOneCue(), undefined)
  shots.step(2, 0, B_Button, player)
  assert.deepEqual(shots.sprites, [])
  shots.step(3, 0, 0, player)
  shots.step(4, 0, B_Button, player)
  assert.equal(player.takeSquareOneCue(), Sfx_Fireball)
  assert.deepEqual(shots.sprites, [{ kind: 'fireball', x: 48, y: 180, alternate: true, flip: false }])
  shots.step(5, 0, B_Button, player)
  assert.equal(player.takeSquareOneCue(), undefined)
  assert.deepEqual(shots.sprites.map(shot => shot.x), [52])
  shots.step(6, 0, 0, player)
  player.step(blocks, Left_Dir)
  const leftSpawn = player.x
  shots.step(7, 0, B_Button, player)
  assert.equal(player.takeSquareOneCue(), Sfx_Fireball)
  assert.deepEqual(shots.sprites.map(shot => shot.x), [60, leftSpawn])
  shots.step(8, 0, 0, player)
  shots.step(9, 0, B_Button, player)
  assert.equal(player.takeSquareOneCue(), undefined)
  assert.deepEqual(shots.sprites.map(shot => shot.x), [68, leftSpawn - 8])
  for (let frame = 10; frame <= 65; frame++) shots.step(frame, 0, B_Button, player)
  assert.deepEqual(shots.sprites, [])
  assert.equal(player.takeSquareOneCue(), undefined)
})

test('fireball launch and first movement combine page carry and borrow before drawing', () => {
  for (const [x, facing, fraction, firstX, firstFraction, nextX] of [
    [248, Right_Dir, 0, 256, 0, 260],
    [252, Right_Dir, 0, 260, 0, 264],
    [252, Left_Dir, 0, 252, 0, 248],
    [259, Right_Dir | Left_Dir, 0x90, 255, 0xf0, 248],
    [259, Right_Dir | Left_Dir, 0xa0, 256, 0, 248],
  ] as const) {
    const player = new MarioPlayer(x, 100, 'fire')
    player['facingDirection'] = facing
    const shots = new FireballSystem(new BlockBuffer())
    const [shot] = shots['slots']
    shot.xPositionFraction = fraction

    shots.step(1, 112, B_Button, player)

    assert.equal(player.takeSquareOneCue(), Sfx_Fireball)
    assert.deepEqual(shots.sprites, [{ kind: 'fireball', x: firstX, y: 104, alternate: false, flip: false }])
    assert.equal(shot.xPositionFraction, firstFraction, `player X=${x}, facing=${facing}, fraction=${fraction}`)

    shots.step(2, 112, 0, player)
    assert.deepEqual(shots.sprites, [{ kind: 'fireball', x: nextX, y: 108, alternate: false, flip: false }])
  }
})

test('pressing B on the selected fireball slot expiration tick requires another press to launch', () => {
  for (const selected of [0, 1]) {
    const blocks = flatGround()
    const player = makeFireMario(blocks, 64)
    const shots = new FireballSystem(blocks)
    shots['counter'] = selected
    blocks.setMetatile(7, 6, 0x54)
    Object.assign(shots['slots'][selected], { state: 1, x: 104, y: 121, xSpeed: 0x40, ySpeed: -1 })
    shots.step(1, 0, 0, player)
    assert.equal(player.takeSquareOneCue(), Sfx_Bump)
    for (let frame = 2; frame <= 7; frame++) {
      shots.step(frame, 0, 0, player)
      assert.deepEqual(shots.sprites, [{ kind: 'explosion', x: 108, y: 120, frame: (frame - 2) >> 1 }])
    }

    for (const [frame, buttons] of [[8, B_Button], [9, B_Button], [10, 0]]) {
      shots.step(frame, 0, buttons, player)
      assert.deepEqual(shots.sprites, [], `selected slot=${selected}, frame=${frame}`)
      assert.equal(player.takeSquareOneCue(), undefined)
    }
    shots.step(11, 0, B_Button, player)
    assert.deepEqual(shots.sprites, [{ kind: 'fireball', x: 72, y: 180, alternate: false, flip: true }])
    assert.equal(player.takeSquareOneCue(), Sfx_Fireball)
    assert.deepEqual(shots['slots'].map(shot => shot.state), selected === 0 ? [1, 0] : [0, 1])
  }
})

test('an erased fractional fireball keeps its X carry through a launch in the other slot', () => {
  const shots = new FireballSystem(new BlockBuffer())
  const player = new MarioPlayer(34, 100, 'fire')
  const [first, second] = shots['slots']
  const both = Left_Dir | Right_Dir
  player['facingDirection'] = both
  shots.step(1, 24, B_Button, player)
  assert.equal(player.takeSquareOneCue(), Sfx_Fireball)
  assert.deepEqual(shots.sprites.map(sprite => sprite.x), [30])

  shots.step(2, 24, 0, player)
  assert.deepEqual(shots.sprites, [])
  assert.deepEqual([first.state, first.x, first.xPositionFraction], [0, 22, 0xc0])

  player.x = 64
  player['facingDirection'] = Right_Dir
  shots.step(3, 24, B_Button, player)
  assert.equal(player.takeSquareOneCue(), Sfx_Fireball)
  assert.deepEqual(shots.sprites.map(sprite => sprite.x), [72])
  assert.deepEqual([first.state, first.xPositionFraction, second.xPositionFraction], [0, 0xc0, 0])

  shots.step(4, 24, 0, player)
  player['facingDirection'] = both
  shots.step(5, 24, B_Button, player)
  assert.equal(player.takeSquareOneCue(), Sfx_Fireball)
  assert.deepEqual(shots.sprites.map(sprite => sprite.x), [61, 80])
  assert.deepEqual([first.xPositionFraction, second.xPositionFraction], [0x20, 0])
})

test('a reused fireball retains its vertical fractions and bounce latch until a clear probe', () => {
  for (const solidOnRelaunch of [true, false]) {
    const blocks = flatGround()
    const player = makeFireMario(blocks, 28)
    const shots = new FireballSystem(blocks)
    player.y = 109
    blocks.setMetatile(3, 5, STRUCK_BLOCK_METATILE)
    blocks.setMetatile(3, 6, STRUCK_BLOCK_METATILE)
    shots.step(1, 0, B_Button, player)
    assert.equal(player.takeSquareOneCue(), Sfx_Fireball)
    shots.step(2, 0, 0, player)
    shots.step(3, 0, 0, player)
    assert.deepEqual(shots.sprites.map(({ x, y }) => [x, y]), [[44, 120]])
    assert.equal(player.takeSquareOneCue(), undefined) // First contact ricochets silently.
    shots.step(4, 48, 0, player)
    assert.deepEqual(shots.sprites, [])
    assert.equal(player.takeSquareOneCue(), Sfx_Bump) // Contact queues a bump before erasure.

    shots.step(5, 36, B_Button, player) // Launch and erase the other slot.
    assert.deepEqual(shots.sprites, [])
    assert.equal(player.takeSquareOneCue(), Sfx_Fireball)
    shots.step(6, 0, 0, player)
    player.x = 40
    if (!solidOnRelaunch) blocks.setMetatile(3, 5, 0)

    shots.step(7, 0, B_Button, player)
    // Retained position fraction $a0 plus move force $a0 carries into the initial +4 step.
    assert.deepEqual(shots.sprites, [{ kind: 'fireball', x: 48, y: 114, alternate: true, flip: false }])
    assert.equal(player.takeSquareOneCue(), solidOnRelaunch ? Sfx_Bump : Sfx_Fireball)
    if (solidOnRelaunch) {
      shots.step(8, 0, 0, player)
      assert.deepEqual(shots.sprites, [{ kind: 'explosion', x: 48, y: 114, frame: 0 }])
      assert.equal(player.takeSquareOneCue(), undefined)
    } else {
      blocks.setMetatile(3, 5, STRUCK_BLOCK_METATILE)
      shots.step(8, 0, 0, player)
      assert.deepEqual(shots.sprites.map(({ kind, y }) => [kind, y]), [['fireball', 117]])
      assert.equal(player.takeSquareOneCue(), undefined) // The clear probe reset the latch.
      shots.step(9, 0, 0, player)
      assert.equal(player.takeSquareOneCue(), Sfx_Bump)
    }
  }
})

test('losing Fire power hides both shots on the next pass and preserves their flight and explosion state', () => {
  const blocks = flatGround()
  const player = makeFireMario(blocks, 40)
  const contacts: number[] = []
  const shots = new FireballSystem(blocks, {
    hitByFireball: (x) => contacts.push(x) === 1,
  })
  let frame = 0
  const stepShots = (buttons: number) => shots.step(++frame, 0, buttons, player)
  stepShots(B_Button)
  assert.equal(player.takeSquareOneCue(), Sfx_Fireball)
  stepShots(0)
  stepShots(B_Button)
  assert.equal(player.takeSquareOneCue(), Sfx_Fireball)
  const injuryFrame = [
    { kind: 'explosion', x: 52, y: 184, frame: 0 },
    { kind: 'fireball', x: 48, y: 180, alternate: false, flip: false },
  ]
  assert.deepEqual(shots.sprites, injuryFrame)

  player.takeEnemyHit()
  assert.equal(player.isFiery, false)
  assert.equal(player.takeSquareOneCue(), Sfx_PipeDown_Injury)
  assert.deepEqual(shots.sprites, injuryFrame) // Enemy injury follows this tick's fireball pass.
  const tickWithoutFire = () => {
    player.step(blocks, B_Button)
    stepShots(B_Button)
    assert.deepEqual(shots.sprites, [])
    assert.equal(player.takeSquareOneCue(), undefined)
  }
  for (let tick = 0; tick < 55; tick++) tickWithoutFire()
  player.growFromMushroom()
  for (let tick = 0; tick < 59; tick++) tickWithoutFire()
  assert.equal(player.isBig, true)
  assert.deepEqual(contacts, [52])

  player.applyGrowthPowerUp()
  assert.equal(player.isFrozen, true)
  stepShots(B_Button)
  assert.deepEqual(shots.sprites, [
    injuryFrame[0],
    { kind: 'fireball', x: 52, y: 184, alternate: true, flip: false },
  ])
  assert.deepEqual(contacts, [52, 52])
  assert.equal(player.takeSquareOneCue(), undefined)
  stepShots(B_Button)
  assert.deepEqual(shots.sprites[0], { kind: 'explosion', x: 52, y: 184, frame: 1 })
})

test('a ground bounce uses the snapped Y and a pipe impact plays three two-tick explosion frames', () => {
  const blocks = flatGround()
  blocks.setMetatile(28, 9, 0x12)
  blocks.setMetatile(28, 10, 0x14)
  const shots = new FireballSystem(blocks)
  const player = makeFireMario(blocks, 400)
  const travel: number[][] = []
  for (let frame = 1; frame <= 10; frame++) {
    shots.step(frame, 224, B_Button, player)
    assert.equal(shots.sprites.length, 1)
    const [shot] = shots.sprites
    assert.equal(shot.kind, 'fireball')
    assert.equal(player.takeSquareOneCue(), frame === 1 ? Sfx_Fireball : frame === 10 ? Sfx_Bump : undefined)
    if (frame >= 7) travel.push([shot.x, shot.y])
  }
  assert.deepEqual(travel, [[432, 199], [436, 203], [440, 197], [444, 194]])
  for (let frame = 11; frame <= 16; frame++) {
    shots.step(frame, 224, B_Button, player)
    assert.deepEqual(shots.sprites, [{ kind: 'explosion', x: 444, y: 194, frame: (frame - 11) >> 1 }])
    assert.equal(player.takeSquareOneCue(), undefined)
  }
  shots.step(17, 224, B_Button, player)
  assert.deepEqual(shots.sprites, [])
})

test('fireballs bounce on a struck block without consuming it, but pass through the original non-solids', () => {
  for (const metatile of [0, VINE_METATILE, 0xc2, 0xc3, 0x5f, 0x60, STRUCK_BLOCK_METATILE]) {
    const blocks = flatGround()
    const player = makeFireMario(blocks, 40)
    const shots = new FireballSystem(blocks)
    player.y = 109
    blocks.setMetatile(3, 5, metatile)

    shots.step(1, 0, B_Button, player)
    assert.deepEqual(shots.sprites, [{ kind: 'fireball', x: 48, y: 113, alternate: false, flip: false }])
    assert.equal(player.takeSquareOneCue(), Sfx_Fireball)
    shots.step(2, 0, B_Button, player)
    const struck = metatile === STRUCK_BLOCK_METATILE
    const y = struck ? 109 : 117
    assert.deepEqual(shots.sprites, [{ kind: 'fireball', x: 52, y, alternate: false, flip: false }])
    assert.equal(player.takeSquareOneCue(), struck ? Sfx_Bump : undefined)
    shots.step(3, 0, B_Button, player)
    assert.deepEqual(shots.sprites, [struck
      ? { kind: 'explosion', x: 52, y, frame: 0 }
      : { kind: 'fireball', x: 56, y: 120, alternate: false, flip: false }])
    assert.equal(player.takeSquareOneCue(), undefined)
    assert.equal(blocks.getMetatile(3, 5), metatile)
  }
})

test('a bottom-edge fireball can bounce on the live parser column byte beyond the second collision bank', () => {
  const area = resolveAreaData(0, 0)
  const parser = createAreaColumnParser(area.objectData, area.header, area.areaType, 0)
  const blocks = parser.blockBuffer
  const fireAtBottom = () => {
    const shots = new FireballSystem(blocks)
    shots.step(1, 128, B_Button, new MarioPlayer(244, 228, 'fire'))
    return shots.estimateCounts.bounced
  }
  assert.equal(fireAtBottom(), 0)
  for (let i = 0; i < 16; i++) parser.incrementColumn()
  assert.equal(fireAtBottom(), 1)

  parser.parseColumn()
  assert.equal(blocks.readProbeByteAtPixel(448, 0xf0), parser.metatileBuffer[11])
  parser.metatileBuffer[0] = STRUCK_BLOCK_METATILE
  assert.equal(blocks.readProbeByteAtPixel(272, 0xf0), STRUCK_BLOCK_METATILE)
  blocks.clearProbeByteAtPixel(272, 0xf0)
  assert.equal(parser.metatileBuffer[0], 0)
  assert.equal(blocks.readProbeByteAtPixel(480, 0xf0), undefined)
})

test('fireball erasure uses the packed offscreen mask at all four edges', () => {
  const blocks = flatGround()
  const player = makeFireMario(blocks, 40)
  const camera = 205
  for (const [x, visible] of [[-7, false], [0, false], [1, true], [239, true], [240, true], [247, true], [248, false]]) {
    const shots = new FireballSystem(blocks)
    player.x = camera + x - 8
    player.y = 109
    shots.step(1, camera, B_Button, player)
    assert.deepEqual(shots.sprites.map(shot => shot.x - camera), visible ? [x] : [], `relative X=${x}`)
  }
  for (const [y, visible] of [[-8, false], [-7, true], [-1, true], [0, true], [239, true], [240, false]]) {
    const shots = new FireballSystem(blocks)
    const [shot] = shots['slots']
    // Seed the upper-edge cases without going through the launch height gate.
    shot.state = 1
    shot.x = 40
    shot.y = y
    shots.step(1, 0, 0, player)
    assert.deepEqual(shots.sprites.map(sprite => sprite.y), visible ? [y] : [], `Y=${y}`)
  }
})

test('moving shots use their own staged addresses and only paint admitted rows of the flipped tile', () => {
  const blocks = flatGround()
  const shots = new FireballSystem(blocks)
  const camera = 41
  const [first, second] = shots['slots']
  Object.assign(first, { state: 1, x: camera + 247, y: 100 })
  Object.assign(second, { state: 1, x: camera + 216, y: -1 })
  const offsets = { fireball: Uint8Array.of(0xc8, 0xcc), explosion: Uint8Array.of(0xa0, 0xb0) }
  shots.step(12, camera, 0, makeFireMario(blocks, 40), offsets)
  const entries = shots.sprites.flatMap(({ oamOffset, y }) => oamOffset === undefined ? [] : [{ oamOffset, y: y & 0xff }])
  const enemies = [0x30, 0x48, 0x60].flatMap((offset, i) =>
    normalEnemyEntries(offset, 64 + i * 32, 100, []))
  enemies.push(...normalEnemyEntries(0x78, 184, 80, []))
  const admitted = evaluateSpriteScanlines([...enemies, ...entries])
  assert.deepEqual(entries.map(({ oamOffset }) => admitted[oamOffset >> 2]), [0xf0, 0])

  const pixels = new Set<number>()
  const canvas = { fillStyle: '', fillRect(x: number, y: number) { pixels.add(y * 256 + x) } }
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  shots.sprites.forEach((sprite, index) =>
    renderFireball(canvas, sprite, shots.spriteScrollX, palettes, admitted[offsets.fireball[index] >> 2]))
  const expected = Array.from(decodeTile(0x65)).flatMap((color, i) =>
    color && i < 32 ? [(107 - (i >> 3)) * 256 + 254 - (i & 7)] : [])
  assert.ok(expected.length > 0)
  assert.deepEqual(pixels, new Set(expected))
})

test('a fireball can queue a terrain impact on its erasure tick without drawing or scanning enemies', () => {
  for (const erasedX of [0, 248]) {
    const blocks = flatGround()
    const player = makeFireMario(blocks, 280)
    player.y = 109
    blocks.setMetatile(18, 5, STRUCK_BLOCK_METATILE)
    const shots = new FireballSystem(blocks, {
      hitByFireball: () => assert.fail('Erased shot reached enemy collision'),
    })
    shots.step(1, 80, B_Button, player)
    assert.equal(shots.sprites[0]?.kind, 'fireball')
    assert.equal(player.takeSquareOneCue(), Sfx_Fireball)
    shots.step(2, 292 - erasedX, B_Button, player)
    assert.equal(player.takeSquareOneCue(), Sfx_Bump)
    assert.deepEqual(shots.sprites, [])
    shots.step(3, 80, 0, player)
    assert.deepEqual(shots.sprites, [])
  }
})

test('explosions wrap each tile origin as an OAM byte without wrapping individual pixels', () => {
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const [x, y, frame, tile, left, right, top, bottom] of [
    [112, 112, 0, 0x68, 108, 116, 108, 116],
    [1, 112, 2, 0x66, 253, 5, 108, 116],
    [251, 112, 1, 0x67, 247, 255, 108, 116],
    [252, 112, 1, 0x67, 248, 0, 108, 116],
    [112, 1, 0, 0x68, 108, 116, 253, 5],
    [112, 252, 2, 0x66, 108, 116, 248, 0],
    [-1, -1, 2, 0x66, 251, 3, 251, 3],
    [1, 93, 3, 0xbc, 253, 5, 89, 97],
    [252, 93, 3, 0xbc, 248, 0, 89, 97],
    [16, 93, 4, 0xec, 12, 20, 89, 97],
  ] as const) {
    const actual = new Map<number, string>()
    const canvas = {
      fillStyle: '',
      fillRect(px: number, py: number) {
        if (px >= 0 && px < 256 && py >= 0 && py < 240) actual.set(py * 256 + px, this.fillStyle)
      },
    }
    renderExplosion(canvas, x, y, frame, palettes)

    const expected = new Map<number, string>()
    const pattern = decodeTile(tile)
    for (const [originX, originY, flipH, flipV] of [
      [left, top, false, false], [right, top, true, false],
      [left, bottom, false, true], [right, bottom, true, true],
    ] as const) {
      for (let py = 0; py < 8 && originY + py < 240; py++) {
        for (let px = 0; px < 8 && originX + px < 256; px++) {
          const ink = pattern[(flipV ? 7 - py : py) * 8 + (flipH ? 7 - px : px)]
          if (ink === 0) continue
          const rgb = paletteColorToRGB(palettes.sprite[2][ink])
          expected.set((originY + py) * 256 + originX + px, `rgb(${rgb.join(',')})`)
        }
      }
    }
    assert.deepEqual(actual, expected, `frame ${frame} at (${x}, ${y})`)
  }
})

test('the bottom fireball probe can reach the next collision bank before erasure', () => {
  const blocks = flatGround()
  const player = makeFireMario(blocks, 40)
  player.y = 235
  blocks.setMetatile(19, 0, STRUCK_BLOCK_METATILE)
  blocks.setMetatile(3, 12, 0x54)
  const shots = new FireballSystem(blocks)
  shots.step(1, 0, B_Button, player)
  assert.equal(shots.sprites[0]?.y, 239)
  assert.equal(player.takeSquareOneCue(), Sfx_Fireball)
  shots.step(2, 0, B_Button, player)
  assert.equal(shots.sprites[0]?.y, 229)
  assert.equal(player.takeSquareOneCue(), Sfx_Bump)
})

test('one shot can defeat overlapping Goomba and Koopa boxes on an even tick, then explodes', () => {
  const blocks = flatGround()
  const player = makeFireMario(blocks, 326)
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0x6b, 0, 0xff), blocks, 0, cue => player.queueSquareOneCue(cue))
  const shots = new FireballSystem(blocks, enemies)
  enemies.step(97, 0, player)
  enemies.step(128, 0, player)
  for (let frame = 1; frame <= 3; frame++) {
    shots.step(frame, 128, B_Button, player)
    enemies.step(128, 0, player)
    assert.equal(enemies.score, 0)
    assert.equal(player.takeSquareOneCue(), frame === 1 ? Sfx_Fireball : undefined)
  }
  shots.step(4, 128, B_Button, player)
  enemies.step(128, 0, player)
  assert.equal(enemies.score, 0)
  assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), [1, 2])
  assert.equal(player.takeSquareOneCue(), Sfx_EnemySmack)
  assert.equal(enemies.sprites[0].flipV, true)
  assert.equal(enemies.sprites[1].koopa, 'upsideDownShell')
  assert.equal(shots.sprites[0].kind, 'fireball')

  shots.step(5, 128, B_Button, player)
  assert.deepEqual(shots.sprites, [{ kind: 'explosion', x: 346, y: 190, frame: 0 }])
  enemies.step(128, 0, player)
  for (let frame = 6; frame <= 80; frame++) {
    shots.step(frame, 128, B_Button, player)
    enemies.step(128, 0, player)
    assert.equal(enemies.score, frame < 9 ? 0 : 300)
  }
  assert.equal(enemies.score, 300)
  assert.equal(player.takeSquareOneCue(), undefined)
  assert.deepEqual(enemies.sprites, [])
  assert.deepEqual(shots.sprites, [])
})

test('fireballs use the previous camera for contact but the current camera for the defeat popup', () => {
  const blocks = flatGround()
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0xff), blocks)
  enemies.step(97, 0)
  enemies.step(98, 0)
  assert.equal(enemies.hitByFireball(352, 198, 98, 320), false) // no visible enemy box yet
  enemies.step(128, 0)
  assert.equal(enemies.hitByFireball(348, 190, 131, 320), false)
  assert.equal(enemies.hitByFireball(349, 189, 131, 320), false)
  assert.equal(enemies.hitByFireball(349, 190, 131, 320), true)
  assert.equal(enemies.hitByFireball(349, 190, 131, 320), false)
  assert.equal(enemies.score, 0)
  enemies.step(131, 0)
  assert.deepEqual(enemies.scorePopups, [{ x: 220, y: 173, scoreCode: 1 }])
  for (let elapsed = 1; elapsed <= 6; elapsed++) {
    enemies.step(134, 0)
    assert.equal(enemies.scorePopups[0]?.x, 220)
    assert.equal(enemies.score, elapsed < 5 ? 0 : 100)
  }
})

test('a fireball hits the previous plant box but places the defeat popup at the current camera X', () => {
  const cues: number[] = []
  const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround(), 0, cue => cues.push(cue))
  enemies.spawnPiranhaPlant({ x: 104, y: 160 })
  const player = new MarioPlayer(64, 144)
  assert.equal(enemies.hitByFireball(104, 166, 0, player.x), false) // no saved box yet
  enemies.step(0, 0, player)
  assert.equal(enemies.pipePlants[0].y, 159)
  assert.equal(enemies.hitByFireball(102, 165, 3, player.x), false) // would hit the new Y, not the saved Y
  assert.equal(enemies.hitByFireball(101, 166, 3, player.x), false)
  assert.equal(enemies.hitByFireball(102, 166, 3, player.x), true)
  assert.equal(enemies.hitByFireball(102, 166, 3, player.x), false)
  assert.deepEqual([enemies.pipePlants[0].defeated, enemies.score, cues], [true, 0, [Sfx_EnemySmack]])
  enemies.step(3, 0, player)
  assert.deepEqual(enemies.scorePopups, [{ x: 101, y: 173, scoreCode: 2 }])
  assert.deepEqual(enemies.sprites[0], { x: 101, y: 182, flipH: false, flipV: true, piranhaFrame: 0 })
  for (let elapsed = 1; elapsed <= 6; elapsed++) {
    enemies.step(6, 0, player)
    assert.equal(enemies.scorePopups[0]?.x, 101)
    assert.equal(enemies.score, elapsed < 5 ? 0 : 200)
  }

  const offscreen = new EnemySystem(Uint8Array.of(0xff), flatGround())
  offscreen.spawnPiranhaPlant({ x: 245, y: 160 })
  offscreen.step(0, 0, player)
  assert.equal(offscreen.hitByFireball(240, 166, 0, player.x), true)

  const masked = new EnemySystem(Uint8Array.of(0xff), flatGround())
  masked.spawnPiranhaPlant({ x: 256, y: 160 })
  masked.step(0, 0, player)
  assert.equal(masked.hitByFireball(247, 166, 0, player.x), false)
})

test('fireball slot zero gets first contact with a shared target before slot one scans', () => {
  for (const [id, defeated] of [[Goomba, true], [BuzzyBeetle, false]] as const) {
    const blocks = flatGround()
    const player = makeFireMario(blocks, 150)
    const cues: number[] = []
    const enemies = new EnemySystem(Uint8Array.of(0x4b, 0x80 | id, 0xff), blocks, 0, cue => cues.push(cue))
    enemies.step(50, 0)
    enemies.step(100, 0)
    const shots = new FireballSystem(blocks, enemies)
    shots['counter'] = 1
    const [first, second] = shots['slots']
    Object.assign(first, { state: 1, x: 320, y: 190, xSpeed: -0x40 })
    Object.assign(second, { state: 1, x: 324, y: 190, xSpeed: 0x40 })

    shots.step(2, 100, 0, player)

    assert.deepEqual(shots.sprites.map(({ x, kind }) => [x, kind]), [[316, 'fireball'], [328, 'fireball']])
    assert.deepEqual([first.state, second.state], [0x80, defeated ? 1 : 0x80])
    assert.deepEqual(cues, defeated ? [Sfx_EnemySmack] : [])
    enemies.step(100, 0)
    assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), defeated ? [1] : [])

    shots.step(3, 100, 0, player)
    assert.deepEqual(shots.sprites.map(({ x, kind }) => [x, kind]),
      [[316, 'explosion'], defeated ? [332, 'fireball'] : [328, 'explosion']])
    for (let elapsed = 1; elapsed <= 6; elapsed++) {
      enemies.step(100, 0)
      assert.equal(enemies.score, defeated && elapsed >= 5 ? 100 : 0)
    }
  }
})

test('a first terrain ricochet checks the pre-snap fireball box and keeps the snapped explosion origin', () => {
  for (const [enemyY, hits] of [[117, true], [118, false], [100, false]] as const) {
    const blocks = new BlockBuffer()
    const player = makeFireMario(blocks, 150)
    const cues: number[] = []
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x87, 0xff), blocks, 0, cue => cues.push(cue))
    enemies.step(50, 0)
    const [squid] = enemies.bloobers
    assert.ok(squid)
    Object.assign(squid, { y: enemyY, intervalTimer: 1 })
    enemies.step(100, 0)

    blocks.setMetatile(20, 6, 0x54)
    const shots = new FireballSystem(blocks, enemies)
    const [shot] = shots['slots']
    Object.assign(shot, { state: 1, x: 316, y: 122, xSpeed: 0x40, ySpeed: 1 })
    shots.step(2, 100, 0, player)

    assert.deepEqual(shots.sprites, [{ kind: 'fireball', x: 320, y: 123, alternate: false, flip: false }])
    assert.deepEqual([shot.y, shot.ySpeed, shot.state, squid.defeated], [120, -3, hits ? 0x80 : 1, hits], `Bloober Y=${enemyY}`)
    assert.equal(player.takeSquareOneCue(), undefined) // The terrain ricochet itself is silent.
    assert.deepEqual(cues, hits ? [Sfx_EnemySmack] : [])
    shots.step(3, 100, 0, player)
    assert.deepEqual(shots.sprites, hits
      ? [{ kind: 'explosion', x: 320, y: 120, frame: 0 }]
      : [{ kind: 'fireball', x: 324, y: 117, alternate: false, flip: false }])
  }
})

test('a winged Red Paratroopa takes a fireball at the previous box edge and is defeated once', () => {
  const cues: number[] = []
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x8f, 0xff), flatGround(), 0, cue => cues.push(cue))
  enemies.step(50, 0)
  assert.equal(enemies.hitByFireball(320, 145, 50, 300), false)
  enemies.step(75, 0)
  assert.equal(enemies.hitByFireball(323, 145, 75, 300), false) // fireball X >= 248 offscreen
  enemies.step(100, 0)
  assert.equal(enemies.redParatroopas[0].y, 135)
  assert.equal(enemies.hitByFireball(317, 136, 103, 300), false) // one pixel above the saved box
  assert.equal(enemies.hitByFireball(316, 137, 103, 300), false) // one pixel left after camera correction
  assert.equal(enemies.hitByFireball(317, 137, 103, 300), true)
  assert.equal(enemies.hitByFireball(317, 137, 103, 300), false)
  assert.deepEqual([enemies.redParatroopas.length, enemies.score, cues], [0, 0, [Sfx_EnemySmack]])

  enemies.step(103, 0)
  assert.deepEqual(enemies.sprites, [{ x: 217, y: 141, koopa: 'upsideDownShell', flipH: false, red: true }])
  assert.deepEqual(enemies.scorePopups, [{ x: 217, y: 124, scoreCode: 2 }])
  for (let elapsed = 1; elapsed <= 6; elapsed++) {
    enemies.step(106, 0)
    assert.equal(enemies.scorePopups[0]?.x, 217)
    assert.equal(enemies.score, elapsed < 5 ? 0 : 200)
  }

  const masked = new EnemySystem(Uint8Array.of(0x48, 0x8f, 0xff), flatGround())
  masked.step(50, 0)
  masked.step(64, 0)
  assert.equal(masked.hitByFireball(311, 145, 64, 300), false) // masked box at relX = 256
})

test('a launched fireball keeps its impact sprite for one frame and then explodes after hitting a plant', () => {
  const blocks = flatGround()
  const player = makeFireMario(blocks, 84)
  player.y = 140
  const enemies = new EnemySystem(Uint8Array.of(0xff), blocks, 0, cue => player.queueSquareOneCue(cue))
  const shots = new FireballSystem(blocks, enemies)
  enemies.spawnPiranhaPlant({ x: 104, y: 136 })
  enemies.step(0, 0, player, true)
  shots.step(1, 0, B_Button, player)
  assert.equal(player.takeSquareOneCue(), Sfx_Fireball)
  assert.equal(enemies.score, 0)
  for (let frame = 2; frame <= 4; frame++) shots.step(frame, 0, 0, player)
  enemies.step(0, 0, player)
  assert.equal(enemies.score, 0)
  assert.equal(player.takeSquareOneCue(), Sfx_EnemySmack)
  assert.equal(shots.sprites[0].kind, 'fireball')
  assert.equal(enemies.sprites[0]?.flipV, true)
  for (let frame = 5; frame <= 10; frame++) {
    shots.step(frame, 0, 0, player)
    enemies.step(0, 0, player)
    if (frame === 5) assert.equal(shots.sprites[0]?.kind, 'explosion')
    assert.equal(enemies.score, frame < 9 ? 0 : 200)
  }
})

test('block draws replace only the matching explosion OAM group, even offscreen', () => {
  const base = resolveAreaData(0, 0)
  for (const [blockSlot, shatter, firstShot, secondShot, otherExplosion] of [
    [0, false, 0x84, 0xcc, 0xe8], [1, true, 0x80, 0xc8, 0xd8],
  ] as const) {
    const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
    const { attempt } = game
    const { player, fireballs, blockObjects } = attempt
    Object.assign(player, { big: true, status: 'fire' })
    const [masked, other] = [fireballs['slots'][blockSlot], fireballs['slots'][blockSlot ^ 1]]
    Object.assign(masked, { state: 0x80, x: 72, y: 96 })
    Object.assign(other, { state: 1, x: 112, y: 96 })
    blockObjects['nextSlot'] = blockSlot
    assert.equal(blockObjects.tryHit(16, 6, 0x51, shatter), shatter ? 'shattered' : 'bumped')
    const drawn = () => attempt.fireballDraw.sprites.map(sprite => [sprite.kind, sprite.oamOffset])

    game.step()
    assert.deepEqual(drawn(), [])
    assert.equal(fireballs.sprites.length, 2)
    game.step()
    assert.deepEqual(drawn(), [['fireball', firstShot]])
    if (!shatter) assert.equal(blockObjects.sprite?.x, 256)
    assert.equal(masked.state, 0x82)

    other.state = 0x80
    game.step()
    assert.deepEqual(drawn(), [['fireball', secondShot]])
    assert.deepEqual(fireballs.sprites.map(sprite => sprite.kind), ['explosion', 'explosion'])
    game.step()
    assert.deepEqual(drawn(), [['explosion', otherExplosion]])
    assert.equal(masked.state, 0x84)
  }
})

test('a staged fireball skips an odd-frame overlap, then draws the even-frame impact before exploding', () => {
  const game = stagedStandingRetry()
  const { player, fireballs, enemies } = game.attempt
  player.x = 64
  assert.equal(enemies.spawnPiranhaPlant({ x: 77, y: 136 }), true)
  for (let phase = 171; phase < 175; phase++) game.step()
  Object.assign(player, {
    big: true, status: 'fire', y: 140, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping,
  })

  assert.equal(game.step(B_Button)?.squareOne, Sfx_Fireball)
  assert.deepEqual(fireballs.sprites, [{ kind: 'fireball', x: 72, y: 144, alternate: true, flip: true, oamOffset: 0xc8 }])
  assert.equal(enemies.pipePlants[0].defeated, false)
  assert.equal(game.step(B_Button)?.squareOne, Sfx_EnemySmack)
  assert.deepEqual(fireballs.sprites, [{ kind: 'fireball', x: 76, y: 148, alternate: false, flip: false, oamOffset: 0x28 }])
  assert.equal(enemies.pipePlants[0].defeated, true)

  for (const [elapsed, frame] of [0, 0, 1, 1, 2, 2].entries()) {
    assert.equal(game.step()?.squareOne, undefined)
    assert.deepEqual(fireballs.sprites, [{ kind: 'explosion', x: 76, y: 148, frame, oamOffset: [0x58, 0xa0, 0xd8][elapsed % 3] }])
    assert.equal(game.score, elapsed < 4 ? 0 : 200)
  }
  game.step()
  assert.deepEqual(fireballs.sprites, [])
})

test('a flattened Goomba does not absorb a fireball or award points again', () => {
  const blocks = flatGround()
  const player = new MarioPlayer(352, 166)
  player.state = PlayerState.Jumping
  player.ySpeed = 2
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0xff), blocks)
  enemies.step(97, 0, player)
  enemies.step(128, 0, player)
  enemies.step(128, 0, player)
  assert.equal(enemies.sprites[0].flattened, true)
  assert.equal(enemies.hitByFireball(352, 198, 128, player.x), false)
  assert.equal(enemies.score, 0)
  for (let frame = 4; frame <= 8; frame++) {
    enemies.step(128, 0, player)
    assert.equal(enemies.score, frame < 7 ? 0 : 100)
  }
})

test('only an accepted launch starts or refreshes the stationary throwing pose', () => {
  const blocks = flatGround()
  const player = makeFireMario(blocks, 40)
  const shots = new FireballSystem(blocks)
  for (let frame = 1; frame <= 11; frame++) {
    const buttons = frame === 2 || frame === 4 ? 0 : B_Button
    player.step(blocks, buttons)
    shots.step(frame, 0, buttons, player)
    player.updateFireballThrow(buttons)
    assert.equal(player.throwingRows, frame <= 9 ? 4 : 0)
    assert.equal(shots.sprites.length, frame < 3 ? 1 : 2)
    assert.equal(player.pose, 'standing')
  }
})

test('a walk timer reload cancels the throw overlay before the standing zero-timer draw', () => {
  const base = resolveAreaData(0, 0)
  for (const walk of [false, true]) {
    const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
    const { attempt } = game
    const { player } = attempt
    Object.assign(player, { x: 64, big: true, status: 'fire' })
    assert.equal(game.step(B_Button)?.squareOne, Sfx_Fireball)
    assert.deepEqual([attempt.playerSprite.artwork.throwingRows, attempt.fireballDraw.sprites], [0, []])
    const directions = walk ? Right_Dir : 0
    for (let tick = 2; tick <= 6; tick++) {
      const { spriteX, playerDrawY, playerArtwork: { bigPose, throwingRows } } = attempt
      const stagedShots = attempt.fireballs.sprites.slice()
      game.step(directions)
      assert.deepEqual([attempt.playerSprite.x, attempt.playerSprite.y, attempt.playerSprite.artwork.bigPose,
        attempt.playerSprite.artwork.throwingRows, attempt.fireballDraw.sprites],
      [spriteX, playerDrawY, bigPose, throwingRows, stagedShots])
    }
    assert.deepEqual([player.throwingRows, player['walkTimer'], player['fireballThrowingTimer']],
      [walk ? 3 : 4, 1, 1])

    game.step(directions)
    assert.deepEqual([player.pose, player.throwingRows, player['walkTimer'], player['fireballThrowingTimer']],
      walk ? ['walk1', 0, 7, 0] : ['standing', 4, 0, 0])
    assert.equal(attempt.playerSprite.artwork.throwingRows, walk ? 3 : 4)
    game.step(directions)
    assert.deepEqual([player.pose, player.throwingRows], [walk ? 'walk2' : 'standing', 0])
    assert.equal(attempt.playerSprite.artwork.throwingRows, walk ? 0 : 4)
    game.step(directions)
    assert.equal(attempt.playerSprite.artwork.throwingRows, 0)
  }
})

test('a fireball launched on the walk timer expiry tick holds the current walk frame', () => {
  const base = resolveAreaData(0, 0)
  for (const launch of [false, true]) {
    const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
    const { player } = game.attempt
    Object.assign(player, { x: 64, big: true, status: 'fire' })
    for (let tick = 1; tick <= 7; tick++) game.step(Right_Dir)
    assert.deepEqual([player.pose, player['walkTimer'], player['walkFrame']], ['walk2', 1, 1])

    assert.equal(game.step(Right_Dir | (launch ? B_Button : 0))?.squareOne, launch ? Sfx_Fireball : undefined)
    assert.deepEqual([player.pose, player.throwingRows, player['walkTimer'], player['walkFrame']],
      launch ? ['walk2', 3, 6, 1] : ['walk2', 0, 7, 2])
    game.step(Right_Dir)
    assert.deepEqual([player.pose, player.throwingRows], launch ? ['walk2', 3] : ['walk3', 0])
  }
})

test('a same-tick fireball replaces the jump cue on the next pass and keeps the throwing pose', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const game = new WorldOneGame(resolveAreaData(0, 0))
  const { attempt } = game
  const { player, fireballs } = attempt
  player.growFromMushroom()
  for (let frame = 0; frame < 59; frame++) game.step()
  player.applyGrowthPowerUp()
  for (let frame = 0; frame < 63; frame++) game.step()
  const launch = game.step(A_Button | B_Button | Right_Dir)
  audio.step(launch)
  assert.equal(launch?.squareOne, Sfx_Fireball)
  assert.equal(sounds.length, 0)
  assert.equal(player.pose, 'jump')
  assert.equal(player.throwingRows, 3)
  assert.equal(fireballs.sprites.length, 1)
  assert.deepEqual(attempt.fireballDraw.sprites, [])
  assert.equal(attempt.playerSprite.artwork.throwingRows, 0)
  const stagedShot = fireballs.sprites.slice()
  player.takeEnemyHit()
  audio.step(game.step())
  assert.deepEqual(attempt.fireballDraw.sprites, stagedShot)
  assert.deepEqual([attempt.playerSprite.artwork.pose, attempt.playerSprite.artwork.throwingRows], ['jump', 3])
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [2])
  assert.equal(Math.round(sounds[0].buffer!.duration * NTSC_FRAME_RATE), 4)
  assert.equal(player.throwingRows, 0)
})

test('fireball terrain sound waits for the next pass even if the impact shot is erased', async t => {
  const sounds = recordAudioSources(t)
  for (const erase of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
    })
    const { attempt } = game
    const { fireballs, player } = attempt
    Object.assign(player, { x: 80, big: true, status: 'fire' })
    const [shot] = fireballs['slots']
    Object.assign(shot, { state: 1, x: 48, y: 109, ySpeed: 4 })
    game.attempt['parser'].blockBuffer.setMetatile(3, 5, 0x51)
    const audio = new GameAudio()
    await audio.activate()
    const firstSound = sounds.length
    const bounce = game.step()
    audio.step(bounce)
    assert.equal(bounce?.squareOne, undefined)
    assert.deepEqual([shot.y, shot.ySpeed], [112, -3])
    assert.equal(fireballs.sprites[0]?.y, 113)
    assert.deepEqual(attempt.fireballDraw.sprites, [])
    const bounceSprite = fireballs.sprites.slice()

    if (erase) game.attempt.scrollX = 48
    const impact = game.step()
    audio.step(impact)
    assert.equal(impact?.squareOne, Sfx_Bump)
    assert.deepEqual(attempt.fireballDraw, { sprites: bounceSprite, scrollX: 0 })
    assert.equal(shot.state, erase ? 0 : 0x80)
    assert.equal(sounds.length, firstSound)

    const impactSprite = fireballs.sprites.slice()
    audio.step(game.step())
    assert.deepEqual(attempt.fireballDraw.sprites, impactSprite)
    assert.equal(fireballs.sprites[0]?.kind, erase ? undefined : 'explosion')
    assert.deepEqual(sounds.slice(firstSound).map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [3])
    if (!erase) {
      for (const frame of [0, 0, 1, 1, 2, 2]) {
        assert.equal(game.step(), undefined)
        const sprite = attempt.fireballDraw.sprites[0]
        assert.equal(sprite?.kind === 'explosion' ? sprite.frame : undefined, frame)
      }
      assert.deepEqual(fireballs.sprites, [])
      game.step()
      assert.deepEqual(attempt.fireballDraw.sprites, [])
    }
  }
})

test('boxesOverlap handles inclusive edges, disjoint boxes, and byte-wrapped vertical coordinates', () => {
  const a = { left: 10, top: 20, right: 20, bottom: 30 }
  assert.equal(boxesOverlap(a, { left: 20, top: 30, right: 25, bottom: 35 }), true)
  assert.equal(boxesOverlap(a, { left: 21, top: 20, right: 25, bottom: 30 }), false)
  assert.equal(boxesOverlap(a, { left: 10, top: 31, right: 20, bottom: 40 }), false)

  // byteY wraps vertically across $ff -> $00.
  assert.equal(boxesOverlap({ left: 10, top: 0xf8, right: 20, bottom: 0x08 }, { left: 10, top: 0x02, right: 20, bottom: 0x10 }, true), true)
  assert.equal(boxesOverlap({ left: 10, top: 0xf8, right: 20, bottom: 0x08 }, { left: 10, top: 0x10, right: 20, bottom: 0x20 }, true), false)
})

test('BlockBuffer identifies jumpspring tiles, wraps every 32 columns, and validates row and column bounds', () => {
  assert.equal(isJumpspringMetatile(JUMPSPRING_TOP), true)
  assert.equal(isJumpspringMetatile(JUMPSPRING_BOTTOM), true)
  assert.equal(isJumpspringMetatile(0x54), false)

  const buffer = new BlockBuffer()
  const col = new Uint8Array(13)
  col[11] = 0x54
  buffer.writeColumn(3, col)
  assert.equal(buffer.getMetatile(3, 11), 0x54)
  assert.equal(buffer.getMetatile(35, 11), 0x54) // 32-column wraparound alias

  assert.throws(() => buffer.writeColumn(0, new Uint8Array(12)), RangeError)
  assert.throws(() => buffer.getMetatile(0, -1), RangeError)
  assert.throws(() => buffer.getMetatile(0, 13), RangeError)
})

test('underwater fireballs defeat Bloobers and Star Mario defeats underwater enemies without taking damage', () => {
  const water = resolveAreaData(1, 2) // World 2-2 water area
  const game = new WorldOneGame({ ...water, enemyData: Uint8Array.of(0x46, 0x80 | Bloober, 0xff) })
  const { player, enemies } = game.attempt
  game.attempt.scrollX = 50
  Object.assign(player, { big: true, status: 'big' })
  player['status'] = 'fire'
  player.x = 260
  player.y = 112
  game.step()
  assert.equal(enemies.bloobers.length, 1)
  const bloober = enemies.bloobers[0]
  Object.assign(bloober, { x: player.x + 24, y: player.y })
  // Throw a fireball underwater and let it hit the Bloober.
  game.step(B_Button)
  for (let tick = 0; tick < 25 && !bloober.defeated; tick++) game.step()
  assert.equal(bloober.defeated, true)

  // Star Mario underwater defeats a Bloober on contact without dying.
  const starGame = new WorldOneGame({ ...water, enemyData: Uint8Array.of(0x46, 0x80 | Bloober, 0xff) })
  starGame.attempt.scrollX = 50
  starGame.attempt.player.startStarInvincibility()
  starGame.attempt.player.x = 260
  starGame.attempt.player.y = 112
  starGame.step()
  const target = starGame.attempt.enemies.bloobers[0]
  Object.assign(target, { x: starGame.attempt.player.x, y: starGame.attempt.player.y })
  for (let tick = 0; tick < 4; tick++) starGame.step()
  assert.equal(starGame.attempt.player.isDying, false)
  assert.equal(target.defeated, true)
})

test('loose coin pickup works while crouching and while swimming', () => {
  // Big Mario crouching still collects loose coins via his lower side probe.
  const sources = { areaData: [], enemyData: [] }
  registerAreaData(sources, 0x20, Uint8Array.of(0x50, 1, 0x4a, 0x40, 0xfd), Uint8Array.of(0xff))
  const game = new WorldOneGame(getAreaDataAddrs(0x20, sources), sources)
  const { player, parser } = game.attempt
  Object.assign(player, { big: true, status: 'big' })
  assert.equal(parser.blockBuffer.getMetatile(4, 10), 0xc2)
  player.x = 58
  player.y = 176
  game.step(Right_Dir | 0x04) // Right + Down (crouching)
  assert.equal(game.coins, 1)
  assert.equal(parser.blockBuffer.getMetatile(4, 10), 0)
})
