import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { AreaType, createAreaColumnParser } from '../../src/areaParser'
import { getAreaDataAddrs, registerAreaData, resolveAreaData } from '../../src/areaPointer'
import { BlockBuffer, STRUCK_BLOCK_METATILE } from '../../src/blockBuffer'
import { Sfx_Blast, Sfx_Bump, Sfx_EnemySmack, Sfx_EnemyStomp, Sfx_PipeDown_Injury } from '../../src/constants/bitmasks'
import { B_Button, Down_Dir, Left_Dir, Right_Dir } from '../../src/constants/gameConstants'
import { BBill_CCheep_Frenzy, Bloober, Bowser, BulletBill_FrenzyVar, BuzzyBeetle, FirstShortFirebar, FlyCheepCheepFrenzy, Goomba, GreenKoopa, GreyCheepCheep, HammerBro, Lakitu, LongFirebar, Podoboo, RedCheepCheep, RedKoopa, RedParatroopa, Spiny, Stop_Frenzy } from '../../src/constants/enemyIds'
import { NTSC_FRAME_RATE } from '../../src/constants/gameTimers'
import { EnemySystem } from '../../src/enemies'
import { EnemyDataStream } from '../../src/enemyData'
import { FireballSystem } from '../../src/fireballs'
import { MiscObjects } from '../../src/miscObjects'
import { decodeTile } from '../../src/chrDecoder'
import { MarioPlayer, PlayerState } from '../../src/player'
import { CastlePaletteData, GroundPaletteData, WaterPaletteData } from '../../src/constants/palettes'
import { resolvePalettes } from '../../src/paletteModel'
import { evaluateSpriteScanlines, normalEnemyEntries, spritePairEntries } from '../../src/spriteEvaluation'
import { GoombaPose, hammerTileYs, paintSpriteLayers, queueSpriteRows, renderBloober, renderBulletBill, renderCheepCheep, renderEnemySprite, renderFireballTile, renderHammerBro, renderKoopa, renderLakitu, renderPiranhaPlant, renderPodoboo, renderSpiny, type SpriteLayer } from '../../src/spriteRenderer'
import { GameAudio } from '../../src/gameAudio'
import { WorldOneGame } from '../../src/worldOneGame'
import { stagedStandingRetry, flatGround, recordAudioSources } from './helpers'

function frenzyBillPairFixture(shellFirst: boolean) {
  const player = new MarioPlayer(300, 176)
  const ids = shellFirst ? [GreenKoopa, BulletBill_FrenzyVar] : [BulletBill_FrenzyVar, GreenKoopa]
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80 | ids[0], 0x6b, ids[1], 0xff), flatGround(), 0,
    cue => player.queueSquareOneCue(cue))
  enemies.step(97, 0, player)
  const koopa = enemies['slots'][shellFirst ? 0 : 1]
  assert.ok(koopa && 'shellChain' in koopa)
  const [bill] = enemies.frenzyBills
  return { player, enemies, koopa, bill, advance: () => enemies.step(128, 0, player) }
}

function flyingFishPairFixture(areaType = AreaType.Ground) {
  const player = new MarioPlayer(400, 176)
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80, 0xff), flatGround(), 0,
    cue => player.queueSquareOneCue(cue), areaType)
  enemies.step(97, 0, player)
  enemies.queueAreaFrenzy(0x14)
  enemies.step(160, 0, player)
  enemies.queueAreaFrenzy(0x18)
  enemies.step(160, 0, player)
  const koopa = enemies['slots'][0]
  const [fish] = enemies.flyingCheepCheeps
  assert.ok(koopa && 'shellChain' in koopa)
  assert.equal(enemies['slots'][1], fish)
  Object.assign(fish, { x: 360, y: 183, xSpeed: 0x10, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0 })
  return { player, enemies, koopa, fish }
}

function lakituCombatFixture() {
  const player = new MarioPlayer(260, 176, 'big')
  const enemies = new EnemySystem(Uint8Array.of(0x44, 0x91, 0xff), flatGround(), 0, cue => player.queueSquareOneCue(cue))
  enemies.step(65, 0, player)
  const advance = () => enemies.step(100, 0, player)
  advance()
  return { player, enemies, lakitu: enemies.lakitus[0], advance }
}

function spinyCombatFixture() {
  const blocks = flatGround()
  const player = new MarioPlayer(260, 176, 'big')
  const enemies = new EnemySystem(Uint8Array.of(0x44, 0x91, 0xff), blocks, 0, cue => player.queueSquareOneCue(cue))
  enemies.step(65, 0, player)
  const advance = () => enemies.step(80, 0, player)
  advance()
  advance()
  return { blocks, player, enemies, spiny: enemies.spinies[0], advance }
}

function hammerBroPairFixture(shellFirst: boolean, throwingHammer: boolean) {
  const player = new MarioPlayer(400, 176)
  const ids = shellFirst ? [GreenKoopa, HammerBro] : [HammerBro, GreenKoopa]
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80 | ids[0], 0x6b, ids[1], 0xff), flatGround(), 0,
    cue => player.queueSquareOneCue(cue))
  enemies.step(97, 0, player)
  const koopa = enemies['slots'][shellFirst ? 0 : 1]
  const bro = enemies['slots'][shellFirst ? 1 : 0]
  assert.ok(koopa && 'shellChain' in koopa && bro && 'throwingHammer' in bro)
  bro.jumpTimer = 12
  bro.throwingHammer = throwingHammer
  return { player, enemies, koopa, bro, advance: () => enemies.step(128, 0, player) }
}

function podobooPairFixture(shellFirst: boolean) {
  const player = new MarioPlayer(400, 176)
  const ids = shellFirst ? [GreenKoopa, Podoboo] : [Podoboo, GreenKoopa]
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80 | ids[0], 0x6b, ids[1], 0xff), flatGround(), 0,
    cue => player.queueSquareOneCue(cue), AreaType.Castle)
  enemies.step(97, 0, player)
  const koopa = enemies['slots'][shellFirst ? 0 : 1]
  const jumper = enemies['slots'][shellFirst ? 1 : 0]
  assert.ok(koopa && 'shellChain' in koopa && jumper && 'defeated' in jumper)
  assert.equal(jumper, enemies.podoboos[0])
  Object.assign(jumper, { y: 182, ySpeed: -1, intervalTimer: 2 })
  const advance = (intervalTick = false) => enemies.step(128, 0, player, false, true, 272, intervalTick)
  return { player, enemies, koopa, jumper, advance }
}

test('pipe plants share ordinary enemy slots and release them after scrolling off the left edge', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0xff), flatGround())
  enemies.step(97, 0)
  for (const x of [360, 376, 392, 408]) assert.equal(enemies.spawnPiranhaPlant({ x, y: 160 }), true)
  assert.equal(enemies.spawnPiranhaPlant({ x: 424, y: 160 }), false)
  const state = () => {
    const { x, y, downY, upY, ySpeed, moving, frameTimer, boundBoxControl } = enemies.pipePlants[0]
    return [x, y, downY, upY, ySpeed, moving, frameTimer, boundBoxControl]
  }
  const start = [360, 160, 160, 136, 1, false, 0, 9]
  assert.deepEqual(state(), start)
  const player = new MarioPlayer(360, 136)
  for (let frame = 0; frame < 4; frame++) enemies.step(128, 0, player)
  assert.deepEqual(state(), start)
  assert.equal(enemies.sprites.filter(sprite => sprite.piranhaFrame === undefined).length, 1)
  assert.equal(player.isDying, false)
  assert.equal(enemies.score, 0)

  enemies.step(376, 0)
  assert.equal(enemies.spawnPiranhaPlant({ x: 440, y: 160 }), false)
  enemies.step(377, 0)
  assert.equal(enemies.spawnPiranhaPlant({ x: 440, y: 160 }), true)
  assert.deepEqual(enemies.pipePlants.map(plant => plant.x), [440, 376, 392, 408])
})

test('pipe plants rise on odd ticks, wait 64 active ticks at each bound, and retreat beside Mario', () => {
  const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround())
  enemies.spawnPiranhaPlant({ x: 104, y: 160 })
  const plant = enemies.pipePlants[0]
  const player = new MarioPlayer(72, 144)
  const advance = (ticks: number) => {
    for (let frame = 0; frame < ticks; frame++) enemies.step(0, 0, player, true)
  }
  advance(3)
  assert.equal(plant.y, 160)
  player.x = 137
  advance(1)
  assert.deepEqual([plant.y, plant.ySpeed, plant.moving], [160, -1, true])
  advance(1)
  assert.equal(plant.y, 159)
  player.x = 104
  advance(46)
  assert.deepEqual([plant.y, plant.moving, plant.frameTimer], [136, false, 64])
  player.growFromMushroom()
  advance(8)
  assert.deepEqual([plant.y, plant.frameTimer], [136, 64])
  for (let frame = 0; frame < 59; frame++) player.step(flatGround())
  advance(63)
  assert.deepEqual([plant.y, plant.frameTimer], [136, 1])
  advance(1)
  assert.deepEqual([plant.y, plant.ySpeed, plant.moving], [137, 1, true])
  advance(46)
  assert.deepEqual([plant.y, plant.moving, plant.frameTimer], [160, false, 64])
  advance(64)
  assert.deepEqual([plant.y, plant.moving, plant.frameTimer], [160, false, 0])
  player.x = 71
  advance(2)
  assert.equal(plant.y, 159)
})

test('staged pipe plants use initialized artwork and move only on odd initialized frames', () => {
  const game = stagedStandingRetry()
  const { enemies, player } = game.attempt
  assert.equal(enemies.spawnPiranhaPlant({ x: 104, y: 160 }), true)
  const [plant] = enemies.pipePlants
  const draw = () => enemies.sprites.map(sprite => [sprite.x, sprite.y, sprite.piranhaFrame])

  player.x = 72
  game.step()
  assert.deepEqual(draw(), [[104, 160, 0]])
  assert.deepEqual([plant.y, plant.moving], [160, false])
  player.x = 71
  game.step()
  assert.deepEqual(draw(), [[104, 160, 0]])
  assert.deepEqual([plant.y, plant.ySpeed, plant.moving], [160, -1, true])
  game.step()
  assert.deepEqual(draw(), [[104, 160, 0]])
  assert.equal(plant.y, 159)
  for (let phase = 174; phase <= 176; phase++) game.step()
  assert.deepEqual(draw(), [[104, 158, 1]])
  assert.equal(plant.y, 158)

  player.growFromMushroom()
  game.step()
  assert.deepEqual(draw(), [[104, 158, 0]])
  assert.equal(plant.y, 158)
})

test('a falling Mario takes damage only on even ticks at the plant box edge, without a stomp', () => {
  const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround())
  enemies.spawnPiranhaPlant({ x: 104, y: 160 })
  const player = new MarioPlayer(93, 142)
  player.state = PlayerState.Falling
  player.ySpeed = 2
  enemies.step(0, 0, player)
  enemies.step(0, 0, player)
  assert.equal(player.isDying, false) // one pixel left of the box
  player.x++
  enemies.step(0, 0, player)
  assert.equal(player.isDying, false) // odd tick
  enemies.step(0, 0, player, true)
  assert.equal(player.isDying, false) // scripted movement
  enemies.step(112, 0, player)
  enemies.step(112, 0, player)
  assert.equal(player.isDying, false) // masked offscreen at relX = -8
  player.y = 141
  enemies.step(0, 0, player)
  enemies.step(0, 0, player)
  assert.equal(player.isDying, false) // one pixel above the box
  player.y++
  enemies.step(0, 0, player)
  assert.equal(player.isDying, false)
  enemies.step(0, 0, player)
  assert.equal(player.isDying, true)
  assert.equal(player.takeSquareOneCue(), undefined)
  assert.equal(enemies.score, 0)
})

test('star contact defeats a raised plant once without bouncing Mario', () => {
  const player = new MarioPlayer(64, 144)
  const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround(), 0, cue => player.queueSquareOneCue(cue))
  enemies.spawnPiranhaPlant({ x: 104, y: 160 })
  for (let frame = 0; frame < 47; frame++) enemies.step(0, 0, player)
  assert.equal(enemies.pipePlants[0].y, 136)
  player.x = 104
  player.y = 118
  player.ySpeed = 2
  player.startStarInvincibility()
  enemies.step(0, 0, player)
  assert.deepEqual([enemies.pipePlants[0].y, enemies.score, player.ySpeed], [159, 0, 2])
  assert.equal(player.takeSquareOneCue(), Sfx_EnemySmack)
  assert.deepEqual(enemies.scorePopups, [{ x: 104, y: 150, scoreCode: 2 }])
  assert.deepEqual([enemies.sprites[0].y, enemies.sprites[0].flipV], [136, undefined])
  for (let elapsed = 1; elapsed <= 6; elapsed++) {
    enemies.step(0, 0, player)
    assert.deepEqual([enemies.sprites[0].y, enemies.sprites[0].flipV, enemies.score], [159, true, elapsed < 5 ? 0 : 200])
  }
  assert.equal(player.takeSquareOneCue(), undefined)
  assert.equal(player.isDying, false)
})

test('a plant defeat uploads its score in place of the first body row without shifting credit', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
  const { attempt } = game
  const { enemies, player } = attempt
  assert.equal(enemies.spawnPiranhaPlant({ x: 104, y: 160 }), true)
  const [plant] = enemies.pipePlants
  const palettes = resolvePalettes(GroundPaletteData, 0x22)

  game.step()
  Object.assign(plant, { y: 136, ySpeed: -1 })
  Object.assign(player, { x: 104, y: 118, ySpeed: 2, state: PlayerState.Falling })
  player.startStarInvincibility()
  assert.equal(game.step()?.squareOne, Sfx_EnemySmack)
  assert.deepEqual([plant.y, attempt.enemyScoreSprites.length, game.score], [159, 0, 0])

  for (const [offset, y, flip] of [[0xd0, 136, undefined], [0x30, 159, true]] as const) {
    game.step()
    const [body] = attempt.enemySprites
    const [score] = attempt.enemyScoreSprites
    assert.ok(body.piranhaFrame !== undefined)
    const frame = body.piranhaFrame
    const write = enemies.scorePopupOamOffset(score)
    assert.deepEqual([enemies.spriteOamOffset(body), write, body.y, body.flipV], [offset, offset, y, flip])
    const bankY = enemies.normalSpriteOamY(body)
    assert.equal(bankY, y)
    if (!flip) {
      const crowd = [0x30, 0x48, 0x60].flatMap((base, i) =>
        normalEnemyEntries(base, 128 + 32 * i, bankY + 8, []))
      const admitted = evaluateSpriteScanlines([
        ...crowd, ...normalEnemyEntries(offset, body.x, bankY, [offset]), ...spritePairEntries(write, score.y),
      ])
      assert.deepEqual(Array.from(admitted.subarray(offset >> 2, (offset >> 2) + 6)),
        [0xff, 0xff, 0x3f, 0x3f, 0xc0, 0xc0])
    }
    const rows = new Set<number>()
    const canvas = { fillStyle: '', fillRect(_x: number, y: number) { rows.add((y - body.y) >> 3) } }
    const layers: SpriteLayer[] = []
    assert.ok(write !== undefined)
    queueSpriteRows(layers, offset, [write], mask => {
      renderPiranhaPlant(canvas, body.x, body.y, palettes, frame, () => false, body.flipV, mask)
    })
    paintSpriteLayers(layers)
    assert.deepEqual([...rows].sort(), [1, 2])
  }
  for (let tick = 5; tick <= 8; tick++) {
    game.step()
    assert.deepEqual([game.score, game.hudScore], [tick < 7 ? 0 : 200, tick < 8 ? 0 : 200])
  }
})

test('pipe plant sprites use pre-move Y and frame bit 3, then disappear during the lowered wait', () => {
  const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround())
  const player = new MarioPlayer(64, 144)
  enemies.spawnPiranhaPlant({ x: 104, y: 160 })
  enemies.step(0, 0, player)
  assert.equal(enemies.sprites[0].y, 160)
  assert.equal(enemies.pipePlants[0].y, 159)
  assert.equal(enemies.sprites[0].piranhaFrame, 1)
  for (let frame = 2; frame <= 8; frame++) enemies.step(0, 0, player)
  assert.equal(enemies.sprites[0].piranhaFrame, 0)
  for (let frame = 9; frame <= 16; frame++) enemies.step(0, 0, player)
  assert.equal(enemies.sprites[0].piranhaFrame, 1)
  player.growFromMushroom()
  enemies.step(0, 0, player)
  assert.equal(enemies.sprites[0].piranhaFrame, 0)

  const retreat = new EnemySystem(Uint8Array.of(0xff), flatGround())
  retreat.spawnPiranhaPlant({ x: 104, y: 160 })
  const away = new MarioPlayer(64, 144)
  for (let frame = 1; frame <= 157; frame++) retreat.step(0, 0, away)
  assert.equal(retreat.pipePlants[0].y, 160)
  assert.equal(retreat.sprites[0].y, 159)
  retreat.step(0, 0, away)
  assert.equal(retreat.sprites.length, 0)
})

test('a bouncing Green Paratroopa reads the wrapped floor before movement without consuming the marker', () => {
  for (const [x, y, bounces] of [[96, 5, false], [96, 6, true], [96, 7, true], [352, 6, false]] as const) {
    const blocks = new BlockBuffer()
    const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x8e, 0xff), blocks)
    enemies.step(97, 0)
    const [jumper] = enemies.bouncingParatroopas
    assert.ok(jumper)
    blocks.setMetatile(22, 2, STRUCK_BLOCK_METATILE)
    Object.assign(jumper, { x, y, ySpeed: 1, yMoveForce: 0x20, yPositionFraction: 0x40 })

    enemies.step(x === 96 ? 0 : 128, 0)

    assert.deepEqual([jumper.x, jumper.y, jumper.ySpeed, jumper.yMoveForce, jumper.yPositionFraction],
      [x - 1, bounces ? 5 : y + 1, bounces ? -3 : 1, bounces ? 0x1c : 0x3c, bounces ? 0x40 : 0x60], `X=${x}, Y=${y}`)
    assert.equal(blocks.getMetatile(22, 2), STRUCK_BLOCK_METATILE)
  }
})

test('Green Paratroopa bounces at the floor and draws each wing pose before moving', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x4b, 0x8e, 0xff), flatGround())
  enemies.step(65, 7)
  assert.equal(enemies.bouncingParatroopas.length, 0)
  enemies.step(65, 0)
  const [enemy] = enemies.bouncingParatroopas
  assert.deepEqual([enemy.x, enemy.y, enemy.xSpeed, enemy.ySpeed, enemy.boundBoxControl], [320, 184, -8, 0, 3])
  let tick = 0
  for (const [target, x, y, speed, pose, drawY] of [
    [1, 319, 184, 0, 'wing2', 184],
    [11, 314, 181, -3, 'wing1', 188],
    [38, 301, 142, 0, 'wing1', 142],
    [67, 286, 181, -3, 'wing2', 185],
  ] as const) {
    while (tick < target) {
      enemies.step(120, 0)
      tick++
    }
    assert.deepEqual([enemy.x, enemy.y, enemy.ySpeed], [x, y, speed])
    assert.deepEqual(enemies.sprites.map(sprite => [sprite.koopa, sprite.y, sprite.red]), [[pose, drawY, undefined]])
  }
  const before = [enemy.x, enemy.y, enemy.xPositionFraction, enemy.yPositionFraction]
  const frozen = new MarioPlayer(180, 176)
  frozen.growFromMushroom()
  enemies.step(120, 0, frozen)
  assert.deepEqual([enemy.x, enemy.y, enemy.xPositionFraction, enemy.yPositionFraction], before)
  assert.equal(enemies.sprites[0].koopa, 'wing1')
})

test('Green Paratroopa turns at solid side tiles and ordinary enemy contacts', () => {
  const blocks = flatGround()
  blocks.setMetatile(20, 5, 0x54)
  const wall = new EnemySystem(Uint8Array.of(0x46, 0x8e, 0xff), blocks)
  wall.step(65, 0)
  wall.step(120, 0)
  const [jumper] = wall.bouncingParatroopas
  assert.deepEqual([jumper.xSpeed, jumper.movingDirection, wall.sprites[0].flipH], [8, Right_Dir, true])
  wall.step(120, 0)
  assert.deepEqual([jumper.x, wall.sprites[0].flipH], [321, false])

  const pair = new EnemySystem(Uint8Array.of(0x4b, 0x8e, 0x4b, 6, 0xff), flatGround())
  pair.step(65, 0)
  pair.step(120, 0)
  assert.equal(pair.bouncingParatroopas[0].xSpeed, -8)
  pair.step(120, 0)
  assert.equal(pair.bouncingParatroopas[0].xSpeed, 8)
  for (let tick = 0; tick < 4; tick++) pair.step(120, 0)
  assert.equal(pair.bouncingParatroopas[0].xSpeed, 8)
})

test('stomp and fireball demotion keep both Green Paratroopa variants green', () => {
  for (const [id, stomp] of [[0x8e, true], [0x8e, false], [0x90, true], [0x90, false]] as const) {
    const player = new MarioPlayer(stomp ? 318 : 180, 161)
    player.state = PlayerState.Falling
    player.ySpeed = 2
    const enemies = new EnemySystem(Uint8Array.of(0x4b, id, 0xff), flatGround(), 0, cue => player.queueSquareOneCue(cue))
    enemies.step(65, 0, player)
    enemies.step(120, 0, player)
    if (stomp) {
      assert.equal(player.ySpeed, -4)
      assert.equal(enemies.sprites[0].koopa, 'wing2')
      player.x = 180
    } else {
      assert.equal(enemies.hitByFireball(313, 193, 120, player.x), false)
      assert.equal(enemies.hitByFireball(314, 193, 120, player.x), true)
    }
    assert.equal(enemies.bouncingParatroopas.length, 0)
    assert.equal(enemies.flyingParatroopas.length, 0)
    enemies.step(120, 0, player)
    assert.deepEqual([enemies.sprites[0].koopa, enemies.sprites[0].red, enemies.score, player.takeSquareOneCue()],
      [stomp ? 'walk2' : 'upsideDownShell', undefined, 0, stomp ? Sfx_EnemyStomp : Sfx_EnemySmack])
    assert.equal(enemies.scorePopups[0]?.scoreCode, stomp ? 3 : 2)
    for (let frame = 4; frame <= 9; frame++) {
      enemies.step(120, 0, player)
      assert.equal(enemies.score, frame < (stomp ? 7 : 8) ? 0 : stomp ? 400 : 200)
    }
  }
})

test('flying Green Paratroopa uses the wider patrol, frame-based sway, and pre-move facing', () => {
  const data = Uint8Array.of(0x48, 0xd0, 0xff)
  const normal = new EnemySystem(data, flatGround())
  normal.step(65, 0)
  assert.equal(normal.flyingParatroopas.length, 0)
  const enemies = new EnemySystem(data, flatGround(), 0, undefined, undefined, undefined, undefined, true)
  enemies.step(65, 0)
  const [enemy] = enemies.flyingParatroopas
  assert.deepEqual([enemy.x, enemy.y, enemy.xSpeed, enemy.boundBoxControl], [320, 136, 0, 3])
  let frame = 1
  for (const [target, x, y, fraction, primary, secondary, drawY, flipH] of [
    [4, 319, 135, 240, 0, 1, 136, true],
    [64, 289, 122, 0, 0, 16, 121, true],
    [80, 271, 126, 80, 1, 19, 125, true],
    [156, 225, 129, 0, 1, 0, 130, true],
    [160, 225, 128, 0, 2, 0, 129, true],
    [161, 225, 128, 0, 2, 0, 128, false],
    [320, 320, 122, 0, 4, 0, 121, false],
  ] as const) {
    while (frame < target) {
      enemies.step(120, 0)
      frame++
    }
    assert.deepEqual([enemy.x, enemy.y, enemy.xPositionFraction, enemy.primaryCounter, enemy.secondaryCounter],
      [x, y, fraction, primary, secondary], `frame ${target}`)
    assert.deepEqual([enemies.sprites[0].y, enemies.sprites[0].flipH, enemies.sprites[0].red], [drawY, flipH, undefined])
  }
  const player = new MarioPlayer(180, 176)
  player.growFromMushroom()
  for (let tick = 0; tick < 4; tick++) enemies.step(120, 0, player)
  assert.deepEqual([enemy.x, enemy.y, enemy.primaryCounter, enemy.secondaryCounter], [320, 122, 4, 0])
  assert.equal(enemies.sprites[0].koopa, 'wing1')
  for (let tick = 0; tick < 4; tick++) enemies.step(120, 0)
  assert.deepEqual([enemy.x, enemy.y, enemy.xPositionFraction, enemy.secondaryCounter], [319, 123, 240, 1])
})

test('staged flying Green Paratroopa updates sway and horizontal patrol on the initialized frame', () => {
  const game = stagedStandingRetry({
    ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x48, 0x90, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  attempt.scrollX = 65
  player.x = 140
  game.step()
  const [winged] = enemies.flyingParatroopas
  assert.ok(winged)
  attempt.scrollX = 100

  const checkpoints = new Map([
    [172, [319, 135, 1, 136]], [175, [319, 135, 1, 135]], [176, [319, 134, 2, 135]],
    [191, [316, 131, 5, 131]], [192, [315, 132, 6, 131]],
  ])
  for (let phase = 172; phase <= 192; phase++) {
    game.step()
    const expected = checkpoints.get(phase)
    if (expected) {
      assert.deepEqual([winged.x, winged.y, winged.secondaryCounter, enemies.sprites[0].y], expected, `phase ${phase}`)
    }
  }

  player.growFromMushroom()
  const position = [winged.x, winged.y, winged.xPositionFraction]
  for (let phase = 193; phase <= 196; phase++) game.step()
  assert.deepEqual([winged.x, winged.y, winged.xPositionFraction], position)
  assert.equal(enemies.sprites[0].koopa, 'wing1')
})

test('flying Green Paratroopa keeps its course through terrain and an ordinary enemy overlap', () => {
  const blocks = flatGround()
  blocks.setMetatile(20, 5, 0x54)
  const enemies = new EnemySystem(Uint8Array.of(0x46, 0x90, 0x46, 6, 0xff), blocks)
  enemies.step(65, 0)
  enemies.step(120, 0)
  enemies.step(120, 0)
  const [flyer] = enemies.flyingParatroopas
  assert.equal(flyer.movingDirection, Left_Dir)
  enemies.step(120, 0)
  assert.deepEqual([flyer.x, flyer.y, flyer.movingDirection, flyer.xSpeed], [319, 103, Left_Dir, -1])
})

test('Red Paratroopa lookahead initializes both patrol centers and uses the ordinary slots', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x47, 0x8f, 0x58, 0x0f, 0x67, 0x4f, 0xff), flatGround())
  const state = () => enemies.redParatroopas.map(p =>
    [p.x, p.y, p.originY, p.centerY, p.ySpeed, p.yMoveForce, p.boundBoxControl, p.movingDirection])
  enemies.step(0, 0)
  enemies.step(50, 7)
  assert.deepEqual(state(), [])
  enemies.step(50, 0)
  const expected = [[320, 120, 120, 168, 0, 0, 3, Left_Dir], [336, 136, 136, 104, 0, 0, 3, Left_Dir]]
  assert.deepEqual(state(), expected)

  const player = new MarioPlayer(320, 104)
  player.state = PlayerState.Falling
  enemies.step(100, 0, player, true)
  assert.equal(player.isDying, false)
  assert.equal(enemies.score, 0)
  for (const x of [430, 446, 462]) assert.equal(enemies.spawnPiranhaPlant({ x, y: 160 }), true)
  assert.equal(enemies.spawnPiranhaPlant({ x: 478, y: 160 }), false)
  enemies.step(392, 0)
  assert.deepEqual(enemies.redParatroopas.map(p => p.x), [320, 336])
  enemies.step(393, 0)
  assert.deepEqual(enemies.redParatroopas.map(p => p.x), [336])
  assert.equal(enemies.spawnPiranhaPlant({ x: 478, y: 160 }), true)
})

test('Red Paratroopa reverses acceleration after crossing its center and creeps back from above its origin', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x43, 0x8f, 0xff), flatGround())
  enemies.step(50, 0)
  const [enemy] = enemies.redParatroopas
  const state = () => [enemy.y, enemy.ySpeed, enemy.yMoveForce, enemy.yPositionFraction]
  let frame = 1
  for (const [target, expected] of [
    [17, [57, 0, 48, 104]],
    [93, [105, 1, 20, 14]],
    [94, [106, 1, 17, 34]],
    [373, [51, 0, 0, 116]],
    [375, [51, 0, 0, 0]],
    [376, [52, 0, 0, 0]],
    [407, [55, 0, 0, 0]],
    [408, [56, 0, 0, 0]],
    [409, [56, 0, 3, 0]],
  ] as const) {
    while (frame < target) {
      enemies.step(100, 0)
      frame++
    }
    assert.deepEqual(state(), expected, `frame ${target}`)
  }
  assert.equal(enemy.x, 320)
})

test('Red Paratroopa draws its pre-move wing pose and keeps its patrol phase during a master freeze', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x8f, 0xff), flatGround())
  const player = new MarioPlayer(80, 176)
  enemies.step(50, 0, player)
  const [enemy] = enemies.redParatroopas
  const state = () => [enemy.y, enemy.ySpeed, enemy.yMoveForce, enemy.yPositionFraction]
  enemies.step(100, 0, player, true)
  assert.deepEqual(state(), [136, -1, 253, 0])
  assert.deepEqual(enemies.sprites, [{ x: 220, y: 136, koopa: 'wing2', flipH: true, red: true }])
  enemies.step(100, 0, player, true)
  assert.deepEqual(state(), [135, -1, 250, 253])
  assert.equal(enemies.sprites[0].y, 136)
  for (let frame = 4; frame <= 8; frame++) enemies.step(100, 0, player, true)
  assert.equal(enemies.sprites[0].koopa, 'wing1')
  const beforeFreeze = state()
  player.growFromMushroom()
  for (let frame = 0; frame < 59; frame++) {
    enemies.step(100, 0, player, true)
    player.step(flatGround())
    assert.equal(enemies.sprites[0].koopa, 'wing1')
  }
  assert.deepEqual(state(), beforeFreeze)
  enemies.step(100, 0, player, true)
  assert.equal(enemies.sprites[0].koopa, 'wing2')
  assert.equal(enemies.sprites[0].y, beforeFreeze[0])
  assert.notDeepEqual(state(), beforeFreeze)
})

test('staged Paratroopas switch wing poses on initialized bit 3, independently of patrol', () => {
  for (const [id, movedY] of [[0x0e, 137], [RedParatroopa, 135], [0x10, 134]] as const) {
    const game = stagedStandingRetry({
      ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x48, 0x80 | id, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    attempt.scrollX = 65
    player.x = 140
    game.step()
    const [winged] = id === RedParatroopa ? enemies.redParatroopas
      : id === 0x0e ? enemies.bouncingParatroopas : enemies.flyingParatroopas
    assert.ok(winged)
    attempt.scrollX = 100
    game.step()
    assert.deepEqual([enemies.sprites[0].koopa, enemies.sprites[0].x, enemies.sprites[0].y, !!enemies.sprites[0].red],
      ['wing1', 220, 136, id === RedParatroopa])

    for (let phase = 173; phase <= 175; phase++) game.step()
    const { x, y } = winged
    game.step()
    assert.deepEqual([enemies.sprites[0].koopa, enemies.sprites[0].x, enemies.sprites[0].y, winged.y],
      ['wing2', x - 100, y, movedY])
    const stagedWing = enemies.sprites[0]
    assert.equal(enemies.spriteOamOffset(stagedWing), 0x30)

    const held = [winged.x, winged.y, winged.xPositionFraction, winged.yPositionFraction]
    player.growFromMushroom()
    game.step()
    assert.equal(attempt.enemySprites[0], stagedWing)
    assert.equal(enemies.spriteOamOffset(attempt.enemySprites[0]), 0x30)
    assert.equal(enemies.spriteOamOffset(enemies.sprites[0]), 0x88)
    assert.equal(enemies.sprites[0].koopa, 'wing1')
    assert.deepEqual([winged.x, winged.y, winged.xPositionFraction, winged.yPositionFraction], held)
  }
})

test('a demoted Red Paratroopa walks away from Mario with retained fractions and can fall off a ledge', () => {
  for (const [playerX, fraction, speed, firstX, firstFraction] of [
    [255, 0x80, 8, 257, 0], [256, 0x40, 8, 256, 0xc0], [257, 0x40, -8, 255, 0xc0],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x08, 0x8f, 0xff), flatGround())
    const player = new MarioPlayer(playerX, 113)
    player.ySpeed = 2
    enemies.step(0, 0)
    const [paratroopa] = enemies.redParatroopas
    assert.ok(paratroopa)
    Object.assign(paratroopa, {
      xPositionFraction: fraction, ySpeed: 2, yMoveForce: 0x74, yPositionFraction: 0xa0,
    })
    enemies.step(80, 0, player)

    const [walker] = enemies['slots']
    assert.ok(walker && 'shellChain' in walker)
    assert.equal(enemies.sprites[0].koopa, 'wing2')
    assert.deepEqual([walker.x, walker.xSpeed, walker.xPositionFraction], [firstX, speed, firstFraction])
    assert.deepEqual([walker.y, walker.ySpeed, walker.yMoveForce, walker.yPositionFraction], [136, 0, 0, 0xa0])
    assert.equal(enemies.scorePopups[0]?.x, 176)
    assert.equal(enemies.scorePopups[0]?.scoreCode, 3)

    enemies.step(80, 0)
    assert.deepEqual(enemies.sprites[0], { x: firstX - 80, y: 136, koopa: 'walk2', flipH: speed < 0, red: true })
    assert.deepEqual([walker.xSpeed, walker.yMoveForce, walker.yPositionFraction], [speed, 0x3d, 0xa0])
  }
})

test('a quick second Red Paratroopa stomp replaces the pending wing-removal award', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x8f, 0xff), flatGround())
  const player = new MarioPlayer(320, 113)
  player.state = PlayerState.Falling
  player.ySpeed = 2
  enemies.step(50, 0, player)
  enemies.step(100, 0, player)
  assert.equal(enemies.redParatroopas.length, 0)
  assert.equal(enemies.sprites[0].koopa, 'wing2')
  assert.equal(enemies.scorePopups[0].scoreCode, 3)
  assert.deepEqual([enemies.score, player.ySpeed, player.takeSquareOneCue()], [0, -4, Sfx_EnemyStomp])

  enemies.step(100, 0, player)
  assert.deepEqual(enemies.sprites, [{ x: 221, y: 136, koopa: 'walk2', flipH: false, red: true }])
  player.y = 80
  enemies.step(100, 0, player)
  player.y = 114
  player.ySpeed = 2
  enemies.step(100, 0, player)
  enemies.step(100, 0, player)
  assert.deepEqual([enemies.score, player.ySpeed, player.takeSquareOneCue()], [0, -4, Sfx_EnemyStomp])
  assert.equal(enemies.scorePopups[0]?.scoreCode, 1)
  enemies.step(100, 0, player)
  assert.equal(enemies.sprites[0].koopa, 'shell')
  for (let frame = 8; frame <= 12; frame++) {
    enemies.step(100, 0)
    assert.equal(enemies.score, frame < 11 ? 0 : 100)
  }
})

test('Red Paratroopa side contact waits for an even control tick, while star contact defeats it', () => {
  for (const star of [false, true]) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x8f, 0xff), flatGround())
    const player = new MarioPlayer(316, 132)
    enemies.step(50, 0, player)
    enemies.step(100, 0, player, true)
    enemies.step(100, 0, player)
    assert.equal(player.isDying, false)
    assert.equal(enemies.redParatroopas.length, 1)
    if (star) player.startStarInvincibility()
    enemies.step(100, 0, player)
    assert.equal(player.isDying, !star)
    assert.equal(enemies.redParatroopas.length, star ? 0 : 1)
    assert.equal(enemies.score, 0)
    if (star) {
      assert.equal(player.ySpeed, 0)
      assert.equal(enemies.sprites[0].koopa, 'wing2')
      assert.equal(enemies.scorePopups[0]?.scoreCode, 2)
      enemies.step(100, 0, player)
      assert.equal(enemies.sprites[0].koopa, 'upsideDownShell')
      assert.equal(enemies.sprites[0].red, true)
      for (let frame = 6; frame <= 10; frame++) {
        enemies.step(100, 0, player)
        assert.equal(enemies.score, frame < 9 ? 0 : 200)
      }
    }
  }
})

test('staged Red Paratroopa contact uses the even initialized frame for demotion and Star defeat', () => {
  for (const star of [false, true]) {
    const game = stagedStandingRetry({
      ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x48, 0x80 | RedParatroopa, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    attempt.scrollX = 65
    player.x = 140
    game.step()
    const [winged] = enemies.redParatroopas
    assert.ok(winged)
    attempt.scrollX = 100
    game.step()
    Object.assign(player, { x: 316, y: 124, ySpeed: -1, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
    if (star) player.startStarInvincibility()

    assert.equal(game.step()?.squareOne, undefined)
    assert.equal(enemies.redParatroopas[0], winged)
    assert.ok(winged.collisionBox && player.overlapsBox(winged.collisionBox))
    assert.equal(game.step()?.squareOne, star ? Sfx_EnemySmack : Sfx_EnemyStomp)
    assert.equal(enemies.redParatroopas.length, 0)
    const replacement = enemies['slots'][0]
    assert.ok(replacement && 'shellChain' in replacement)
    assert.deepEqual([replacement.state, player.ySpeed, enemies.sprites[0].koopa, enemies.sprites[0].red],
      [star ? 'defeated' : 'walking', star ? -1 : -4, 'wing1', true])
    assert.deepEqual(enemies.scorePopups, [{ x: 220, y: star ? 124 : 126, scoreCode: star ? 2 : 3 }])
    const impact = enemies.sprites[0]

    game.step()
    const [popup] = attempt.enemyScoreSprites
    assert.equal(attempt.enemySprites[0], impact)
    assert.equal(enemies.spriteOamOffset(impact), 0x88)
    const popupBank = enemies.scorePopupOamOffset(popup)
    assert.equal(popupBank, star ? 0x88 : 0x58)
    const bankY = enemies.normalSpriteOamY(impact)
    assert.equal(bankY, impact.y)
    const wingEntries = normalEnemyEntries(0x88, impact.x, bankY, [popupBank])
    const crowd = [0x30, 0x48, 0x60].flatMap((offset, i) =>
      normalEnemyEntries(offset, 64 + i * 32, bankY, []))
    const admitted = evaluateSpriteScanlines([
      ...crowd, ...wingEntries, ...spritePairEntries(popupBank, popup.y), ...spritePairEntries(0xe8, bankY),
    ])
    assert.deepEqual(Array.from(admitted.subarray(0xe8 >> 2, 0xf0 >> 2)), star ? [0xff, 0xff] : [0, 0])
    const rows = new Set<number>()
    const canvas = { fillStyle: '', fillRect(_x: number, y: number) { rows.add((y - impact.y) >> 3) } }
    const layers: SpriteLayer[] = []
    assert.ok(popupBank !== undefined)
    queueSpriteRows(layers, 0x88, [popupBank], mask => {
      renderKoopa(canvas, impact.x, impact.y, resolvePalettes(GroundPaletteData, 0x22), 'wing1', impact.flipH, true, false, mask)
    })
    paintSpriteLayers(layers)
    assert.deepEqual([...rows].sort(), star ? [1, 2] : [0, 1, 2])
    assert.deepEqual([enemies.sprites[0].koopa, enemies.sprites[0].red], [star ? 'upsideDownShell' : 'walk1', true])
    const value = star ? 200 : 400
    for (let phase = 176; phase <= 180; phase++) {
      game.step()
      assert.deepEqual([game.score, game.hudScore], [phase >= 179 ? value : 0, phase === 180 ? value : 0])
    }
  }
})

test('winged Koopa art skips hidden columns and negative row origins', () => {
  const pixels = new Set<number>()
  const canvas = { fillStyle: '', fillRect(x: number, y: number) { pixels.add(y * 256 + x) } }
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  renderKoopa(canvas, 0, -7, palettes, 'wing1', false)
  const expected = [0xa7, 0xa9].flatMap((tile, row) =>
    Array.from(decodeTile(tile)).flatMap((color, i) => color ? [(1 + 8 * row + (i >> 3)) * 256 + 8 + (i & 7)] : []))
  assert.ok(expected.length > 0)
  assert.deepEqual(pixels, new Set(expected))

  pixels.clear()
  renderKoopa(canvas, 8, -8, palettes, 'wing1', false)
  assert.equal(pixels.size, 0)
})

test('a rising Mario only demotes a Red Paratroopa from strictly above the height cutoff or with a live timer', () => {
  for (const [y, timer, stomped] of [[123, 0, true], [124, 0, false], [125, 0, false], [124, 2, true]] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x8f, 0xff), flatGround())
    const player = new MarioPlayer(320, y)
    player.state = PlayerState.Jumping
    player.ySpeed = -1
    enemies.step(50, 0)
    enemies['stompTimer'] = timer
    enemies.step(100, 0, player)
    assert.equal(player.isDying, !stomped, `Y=${y}, timer=${timer}`)
    assert.equal(enemies.redParatroopas.length, stomped ? 0 : 1)
    assert.equal(enemies.scorePopups[0]?.scoreCode, stomped ? 3 : undefined)
  }
})

test('Red Paratroopa contact stops at player Y $d0, before the stomp height calculation can wrap', () => {
  for (const [y, enemyY, contact] of [[0xcf, 224, true], [0xd0, 224, false], [0xf4, 232, false]] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x4d, 0x8f, 0xff), flatGround())
    const player = new MarioPlayer(320, y, 'big')
    enemies.step(50, 0)
    Object.assign(enemies.redParatroopas[0], { y: enemyY })
    enemies.step(100, 0, player)
    assert.equal(player.ySpeed, contact ? -4 : 0, `Y=${y}`)
    assert.equal(enemies.redParatroopas.length, contact ? 0 : 1, `Y=${y}`)
    assert.equal(enemies.scorePopups[0]?.scoreCode, contact ? 3 : undefined, `Y=${y}`)
  }
})

test('Hammer Bro draws before moving, jumps through platforms on his frame timer, and shimmies on frame bit 6', () => {
  const blocks = flatGround()
  blocks.setMetatile(22, 10, 0x54)
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x85, 0xff), blocks)
  enemies.step(97, 0)
  const [bro] = enemies.hammerBros
  assert.deepEqual([bro.x, bro.y, bro.intervalTimer, bro.jumpTimer, bro.xSpeed], [352, 184, 0x80, 0, 0])
  const player = new MarioPlayer(400, 176)
  enemies.step(128, 0, player)
  assert.deepEqual(enemies.sprites[0], { x: 224, y: 184, flipH: true, hammerBro: 'walk2' })
  assert.deepEqual([bro.y, bro.ySpeed, bro.yMoveForce, bro.jumpTimer, bro.frameTimer, bro.xSpeed, bro.movingDirection],
    [178, -6, 0x3d, 0xbf, 0x20, 4, Right_Dir])
  for (let frame = 3; frame <= 8; frame++) enemies.step(128, 0, player)
  assert.equal(enemies.sprites[0]?.hammerBro, 'walk1')
  assert.ok(bro.y < 152)
  assert.equal(bro.airborne, true)
  for (let frame = 9; frame <= 63; frame++) enemies.step(128, 0, player)
  assert.deepEqual([bro.x, bro.xPositionFraction, bro.xSpeed], [367, 128, 4])
  enemies.step(128, 0, player)
  assert.deepEqual([bro.x, bro.xPositionFraction, bro.xSpeed, bro.movingDirection], [367, 64, -4, Right_Dir])
  assert.equal(enemies.sprites[0]?.flipH, false)
})

test('Hammer Bro setup keeps slot fractions and the jump timer but resets the throw and walking timers', () => {
  for (const timed of [false, true]) {
    const data = Uint8Array.of(0x4b, 0x80 | (timed ? HammerBro : RedParatroopa), 0xab, HammerBro, 0xff)
    const enemies = new EnemySystem(data, flatGround())
    const player = new MarioPlayer(240, 176)
    enemies['randomBits'].fill(0) // Select the $c0 jump delay.
    enemies.step(50, 0, player)
    enemies.step(75, 0, player)
    const previous = timed ? enemies.hammerBros[0] : enemies.redParatroopas[0]
    assert.ok(previous && enemies['slots'][0] === previous)
    const savedTimer = timed ? enemies.hammerBros[0].jumpTimer : 0
    assert.equal(savedTimer, timed ? 0xc0 : 0)
    Object.assign(previous, { xPositionFraction: 0xc0, yPositionFraction: 0xff, xSpeed: 16, ySpeed: 2, yMoveForce: 48,
      ...(timed ? { throwTimer: 0x2f, intervalTimer: 3 } : {}) })
    enemies['eraseSlot'](0)
    enemies.step(135, 0, player)
    const [bro] = enemies.hammerBros
    assert.ok(bro && enemies['slots'][0] === bro)
    assert.deepEqual([bro.x, bro.y, bro.jumpTimer, bro.throwTimer, bro.intervalTimer, bro.xSpeed, bro.ySpeed, bro.yMoveForce],
      [416, 184, savedTimer, 0, 0x80, 0, 0, 0])
    assert.deepEqual([bro.xPositionFraction, bro.yPositionFraction], [0xc0, 0xff])
    assert.equal(enemies.sprites.length, 0)

    enemies.step(200, 0, player)
    assert.deepEqual([bro.x, bro.xPositionFraction, bro.y, bro.jumpTimer, bro.frameTimer],
      [417, 0, timed ? 184 : 178, timed ? 0xbf : 0xc0, timed ? 0 : 0x20])
    assert.equal(enemies.sprites[0]?.x, 216, 'the first draw precedes the shimmy carry')
    enemies.step(200, 0, player)
    assert.equal(enemies.sprites[0]?.x, 217)
    assert.equal(bro.y, timed ? 184 : 173, 'the new jump uses the retained Y fraction after force builds')
  }
})

test('Bowser’s rear copy preserves the live Hammer Bro jump timer for a later Bro in that slot', () => {
  const blocks = flatGround()
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0x07, 0x9f, 0x4b, HammerBro, 0xab, HammerBro, 0xff), blocks)
  const player = new MarioPlayer(90, 176)
  const stepAt = (camera: number) => {
    player.x = camera + 40
    enemies.step(camera, 0, player)
  }
  for (const x of [624, 640]) assert.ok(enemies.spawnPiranhaPlant({ x, y: 160 }))
  stepAt(50)
  stepAt(160)
  enemies.clearPiranhaPlants()
  stepAt(220)
  const boss = enemies.bowser
  assert.ok(boss && boss.frontSlot === 2 && enemies.longFirebars[0]?.duplicateSlot === 1)
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  stepAt(160)
  stepAt(160)
  assert.equal(enemies['slots'][1], undefined)
  assert.ok(enemies.spawnPiranhaPlant({ x: 624, y: 160 }))

  // Prepare the live Bro in the freed bank without running the later Bowser slot yet.
  enemies['randomBits'].fill(0)
  for (const camera of [290, 365]) {
    player.x = camera + 40
    enemies['stepSlots'](2, camera, 0, player, false, true, 40)
  }
  const [oldBro] = enemies.hammerBros
  assert.ok(oldBro && enemies['slots'][1] === oldBro)
  assert.deepEqual([oldBro.y, oldBro.jumpTimer], [178, 0xc0])
  stepAt(365)
  const copy = enemies['slots'][1]
  assert.ok(copy && typeof copy === 'object' && 'bowser' in copy && copy.bowser === boss)
  assert.equal(oldBro.jumpTimer, 0xbf, 'the Bro moved earlier in the copy frame')

  enemies['eraseSlot'](1)
  enemies['eraseSlot'](boss.frontSlot)
  stepAt(400)
  const [newBro] = enemies.hammerBros
  assert.ok(newBro && enemies['slots'][1] === newBro)
  assert.deepEqual([newBro.x, newBro.y, newBro.jumpTimer, newBro.throwTimer], [672, 184, 0xbf, 0])
  stepAt(450)
  assert.deepEqual([newBro.y, newBro.jumpTimer, newBro.frameTimer], [184, 0xbe, 0], 'the saved timer delays the replacement jump')
})

test('a parsed cannon reserves a slot, launches, then plays its blast on the next sound pass', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const sources = { areaData: [], enemyData: [] }
  registerAreaData(sources, 0x24, Uint8Array.of(0xd0, 0x81, 0x47, 0x90, 0xfd), Uint8Array.of(0xff))
  const game = new WorldOneGame(getAreaDataAddrs(0x24, sources), sources)
  const { enemies, player } = game.attempt
  const step = () => {
    const cue = game.step()
    audio.step(cue)
    return cue
  }
  game.attempt.scrollX = 100
  player.x = 140
  assert.equal(step()?.squareTwo, undefined)
  const [bill] = enemies.cannonBills
  assert.deepEqual([bill.x, bill.y, bill.launched], [320, 136, false])
  assert.equal(enemies.sprites.length, 0)
  assert.equal(step()?.squareTwo, Sfx_Blast)
  assert.equal(sounds.length, 0)
  assert.deepEqual([bill.x, bill.xPositionFraction, bill.xSpeed], [318, 128, -24])
  assert.deepEqual(enemies.sprites[0], { x: 218, y: 135, flipH: true, bulletBill: { behindBackground: true } })
  assert.equal(enemies.hitByFireball(313, 142, 100, 140), true)
  assert.equal(bill.defeated, false)
  assert.equal(game.score, 0)
  for (let tick = 3; tick <= 11; tick++) {
    assert.equal(step()?.squareTwo, undefined)
    assert.equal(enemies.sprites[0].bulletBill?.behindBackground, true)
  }
  assert.equal(enemies.cannonBills.filter(candidate => !candidate.launched).length, 1)
  assert.equal(step()?.squareTwo, Sfx_Blast)
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [3])
  assert.deepEqual([bill.x, bill.frameTimer, enemies.sprites[0].bulletBill?.behindBackground], [303, 0, false])
  assert.equal(step()?.squareTwo, undefined)
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [3, 13])
})

test('cannon proximity uses the low-byte carry and rejects page-zero and offscreen launches', () => {
  for (const [x, marioX, camera, launches] of [
    [320, 282, 100, false], [320, 281, 100, true], [320, 360, 100, false], [320, 361, 100, true],
    [240, 100, 0, false], [320, 280, 64, false],
  ] as const) {
    const cues: number[] = []
    const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround(), 0,
      undefined, undefined, undefined, cue => cues.push(cue))
    const player = new MarioPlayer(marioX, 176)
    enemies.registerCannon({ x, y: 144 })
    enemies.step(camera, 0, player)
    enemies.stepCannons(camera, player, true, true)
    assert.equal(enemies.cannonBills.length, x < 256 ? 0 : 1)
    enemies.step(camera, 0, player)
    enemies.stepCannons(camera, player, true, true)
    assert.deepEqual(cues, launches ? [Sfx_Blast] : [])
    assert.equal(enemies.cannonBills[0]?.xSpeed, launches ? (x > marioX ? -24 : 24) : undefined)
  }
})

test('a reused cannon slot draws its inherited facing while frozen and carries motion into launch', () => {
  for (const direction of [Left_Dir, Right_Dir]) {
    const cues: number[] = []
    const enemies = new EnemySystem(Uint8Array.of(0x46, 0x80 | RedParatroopa, 0xff), flatGround(), 0,
      undefined, undefined, undefined, cue => cues.push(cue))
    const player = new MarioPlayer(140, 176)
    enemies.step(20, 0, player)
    const [previous] = enemies.redParatroopas
    assert.ok(previous && enemies['slots'][0] === previous)
    for (const x of [400, 416]) assert.ok(enemies.spawnPiranhaPlant({ x, y: 160 }))
    Object.assign(previous, { movingDirection: direction, xPositionFraction: 0xc0, yPositionFraction: 0xff,
      xSpeed: 16, ySpeed: 2, yMoveForce: 48 })
    enemies['eraseSlot'](0)
    enemies['randomBits'].fill(0)
    enemies.registerCannon({ x: 320, y: 144 })
    const step = () => {
      enemies.step(100, 0, player)
      enemies.stepCannons(100, player, !player.isFrozen, true)
    }
    const billDraw = () => enemies.sprites.find(sprite => sprite.bulletBill)
    step()
    const [bill] = enemies.cannonBills
    assert.ok(bill && enemies['slots'][0] === bill)
    assert.deepEqual([bill.x, bill.y, bill.movingDirection, bill.xSpeed, bill.ySpeed, bill.yMoveForce], [320, 136, direction, 16, 2, 48])
    assert.deepEqual([bill.xPositionFraction, bill.yPositionFraction, bill.launched, billDraw()], [0xc0, 0xff, false, undefined])

    player.growFromMushroom()
    step()
    assert.deepEqual([bill.x, bill.y, bill.xPositionFraction, bill.yPositionFraction, bill.launched], [320, 136, 0xc0, 0xff, false])
    assert.deepEqual(billDraw(), { x: 220, y: 135, flipH: direction === Left_Dir, bulletBill: { behindBackground: false } })
    assert.deepEqual(cues, [])

    player['growthTimer'] = 0
    step()
    assert.deepEqual([bill.x, bill.y, bill.xPositionFraction, bill.movingDirection, bill.xSpeed, bill.launched],
      [319, 136, 0x40, Left_Dir, -24, true])
    assert.deepEqual(billDraw(), { x: 219, y: 135, flipH: true, bulletBill: { behindBackground: true } })
    assert.deepEqual(cues, [Sfx_Blast])

    step()
    player.startStarInvincibility()
    Object.assign(player, { x: 308, y: 124 })
    step()
    assert.deepEqual([bill.defeated, bill.x, bill.y, bill.yPositionFraction, bill.yMoveForce], [true, 316, 134, 0xff, 48])
    step()
    assert.deepEqual([bill.x, bill.y, bill.yPositionFraction, bill.yMoveForce], [317, 132, 47, 109])
  }
})

test('a proximity-rejected cannon launch leaves its attempted facing and speed for the next owner', () => {
  for (const [camera, playerX, priorDirection, direction, speed] of [
    [100, 335, Left_Dir, Right_Dir, 24],
    [100, 305, Right_Dir, Left_Dir, -24],
    [64, 300, Right_Dir, Right_Dir, 16],
    [328, 340, Left_Dir, Left_Dir, 16],
  ] as const) {
    const cues: number[] = []
    const enemies = new EnemySystem(Uint8Array.of(0x46, 0x80 | RedParatroopa, 0xff), flatGround(), 0,
      undefined, undefined, undefined, cue => cues.push(cue))
    const player = new MarioPlayer(140, 176)
    enemies.step(20, 0, player)
    const [previous] = enemies.redParatroopas
    assert.ok(previous && enemies['slots'][0] === previous)
    for (const x of [400, 416]) assert.ok(enemies.spawnPiranhaPlant({ x, y: 160 }))
    Object.assign(previous, { movingDirection: priorDirection, xSpeed: 16, ySpeed: 2, yMoveForce: 48,
      xPositionFraction: 0xc0, yPositionFraction: 0xff })
    enemies['eraseSlot'](0)
    enemies['randomBits'].fill(0)
    enemies.registerCannon({ x: 320, y: 144 })
    enemies.stepCannons(100, player, true, true)
    assert.equal(enemies.cannonBills[0]?.launched, false)

    player.x = playerX
    enemies.step(camera, 0, player)
    enemies.stepCannons(camera, player, true, true)
    assert.equal(enemies['slots'][0], undefined)
    assert.equal(enemies.sprites.some(sprite => sprite.bulletBill), false)
    assert.deepEqual(cues, [])

    player.x = 140
    enemies['frenzyTimer'] = 3
    enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
    enemies.step(100, 0, player)
    const [fish] = enemies.flyingCheepCheeps
    assert.ok(fish && enemies['slots'][0] === fish)
    assert.deepEqual([fish.x, fish.y, fish.xSpeed, fish.ySpeed, fish.yMoveForce, fish.retainedDirection],
      [320, 144, speed, 2, 48, direction], `rejection at relative X=${320 - camera}`)
    assert.deepEqual([fish.xPositionFraction, fish.yPositionFraction], [0xc0, 0xff])
    enemies.step(100, 0, player)
    const draw = enemies.sprites.find(sprite => sprite.fishFrame !== undefined)
    assert.deepEqual([draw?.x, draw?.y, draw?.flipH], [220, 152, direction === Left_Dir])
  }
})

test('a parsed frenzy command clears the queue on an ordinary matching ID, even after a flag-only stop', () => {
  for (const [id, command] of [[FlyCheepCheepFrenzy, 0x48], [BBill_CCheep_Frenzy, 0x49], [Stop_Frenzy, 0x4a]] as const) {
    const area = resolveAreaData(0, 0)
    const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround())
    const player = new MarioPlayer(140, 176)
    const parse = () => createAreaColumnParser(Uint8Array.of(0x0d, command, 0xfd), area.header, area.areaType, 0, 0,
      { onFrenzyParsed: request => enemies.queueAreaFrenzy(request) }).parseColumn()
    enemies['frenzyTimer'] = id === BBill_CCheep_Frenzy ? 3 : 0
    parse()
    enemies['stepSlots'](1, 100, 0, player, false, true, 40)
    if (id === Stop_Frenzy) assert.equal(enemies['slots'][0], undefined)
    else assert.ok(enemies['slots'][0])
    const recurring = enemies['areaFrenzy']
    const cooldown = enemies['frenzyTimer']
    enemies.queueAreaFrenzy(id === Stop_Frenzy ? FlyCheepCheepFrenzy : Stop_Frenzy)
    assert.notEqual(enemies['queuedAreaFrenzy'], undefined)
    parse()
    assert.deepEqual([enemies['queuedAreaFrenzy'], enemies['areaFrenzy'], enemies['frenzyTimer']], [undefined, recurring, cooldown])
    enemies['eraseSlot'](0)
    parse()
    assert.equal(enemies['queuedAreaFrenzy'], id, 'full erasure removes the matching ID')
  }
})

test('rejected fallback IDs suppress area commands until the empty slot gets a different ID', () => {
  for (const id of [FlyCheepCheepFrenzy, BBill_CCheep_Frenzy]) {
    const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround())
    const player = new MarioPlayer(140, 176)
    const step = () => enemies['stepSlots'](1, 100, 0, player, false, true, 40)
    enemies['areaFrenzy'] = id
    enemies['frenzyTimer'] = 3
    step()
    assert.equal(enemies['slots'][0], undefined)
    enemies.queueAreaFrenzy(id)
    assert.equal(enemies['queuedAreaFrenzy'], undefined, 'the rejected fallback wrote its ID without setting a flag')
    assert.equal(enemies['frenzyTimer'], 2)

    const otherId = id === FlyCheepCheepFrenzy ? BBill_CCheep_Frenzy : FlyCheepCheepFrenzy
    enemies['areaFrenzy'] = otherId
    step()
    enemies.queueAreaFrenzy(otherId)
    assert.equal(enemies['queuedAreaFrenzy'], undefined)
    enemies.queueAreaFrenzy(id)
    assert.equal(enemies['queuedAreaFrenzy'], id, 'a different fallback replaces the earlier ID')

    enemies.queueAreaFrenzy(Stop_Frenzy)
    step()
    enemies.queueAreaFrenzy(Stop_Frenzy)
    assert.equal(enemies['queuedAreaFrenzy'], undefined, 'a queued stop replaces the rejected fallback ID')
    enemies.queueAreaFrenzy(otherId)
    assert.equal(enemies['queuedAreaFrenzy'], otherId)
    enemies['eraseSlot'](0)
    enemies.queueAreaFrenzy(Stop_Frenzy)
    assert.equal(enemies['queuedAreaFrenzy'], Stop_Frenzy)
  }
})

test('area frenzy admission ignores slot five and a Bill whose ID already changed from $17', () => {
  for (const slotFive of [false, true]) {
    const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround())
    if (slotFive) {
      for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 320 + 16 * slot, y: 160 }))
      enemies['frenzyTimer'] = 3
    }
    enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
    enemies['stepSlots'](slotFive ? 6 : 1, 100, 0, undefined, false, true, 0)
    if (slotFive) {
      const owner = enemies['slots'][5]
      assert.ok(typeof owner === 'object' && 'id' in owner && owner.id === BBill_CCheep_Frenzy)
    } else assert.equal(enemies['slots'][0], enemies.frenzyBills[0])
    enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
    assert.equal(enemies['queuedAreaFrenzy'], BBill_CCheep_Frenzy)
  }
})

test('area objects spawn an offscreen Bill before stream parsing and play its blast next pass', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const sources = { areaData: [], enemyData: [] }
  registerAreaData(sources, 0x2a, Uint8Array.of(0xd0, 1, 0xcd, 0x49, 0x8d, 0xca, 0xfd), Uint8Array.of(0xff))
  const game = new WorldOneGame(getAreaDataAddrs(0x2a, sources), sources)
  const { enemies, player } = game.attempt
  const step = () => {
    const cue = game.step()
    audio.step(cue)
    return cue
  }
  game.attempt.scrollX = 100
  player.x = 140
  assert.equal(step()?.squareTwo, Sfx_Blast)
  assert.equal(sounds.length, 0)
  const [bill] = enemies.frenzyBills
  assert.deepEqual([bill.x, bill.y, enemies.sprites.length], [387, 152, 0])
  game.attempt['parser'].parseColumn() // column 24, the first column after preload
  for (let i = 2; i <= 23; i++) assert.equal(step()?.squareTwo, undefined)
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [2])
  assert.equal(enemies.frenzyBills[0], bill)
  assert.deepEqual(enemies.sprites[0], { x: 255, y: 152, flipH: true, bulletBill: { behindBackground: false } })
  enemies.step(500, 0)
  for (let i = 0; i < 40; i++) enemies.step(500, 0)
  assert.deepEqual(enemies.frenzyBills, [])
})

test('ordinary Bill frenzy waits for a free slot, keeps one active, and uses all eight heights before repeating', () => {
  const cues: number[] = []
  const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround(), 0,
    undefined, undefined, undefined, cue => cues.push(cue))
  let camera = 100
  const step = (tasks = 0) => enemies['stepSlots'](5, camera, tasks, undefined, false, true, 0)
  enemies.queueAreaFrenzy(0x17)
  step(7)
  assert.equal(enemies.frenzyBills.length, 0)
  step()
  const usedHeights = new Set<number>()
  for (let spawn = 1; spawn <= 9; spawn++) {
    const [bill] = enemies.frenzyBills
    assert.equal(enemies.frenzyBills.length, 1)
    assert.equal(bill.x, camera + 287)
    assert.equal(usedHeights.has(bill.y), spawn === 9)
    usedHeights.add(bill.y)
    if (spawn === 9) break
    for (let tick = 0; tick < 32; tick++) step()
    assert.equal(enemies.frenzyBills[0], bill)
    assert.equal(cues.length, spawn)
    camera += 400
    step()
    if (enemies.frenzyBills.length === 0) step()
  }
  assert.deepEqual([...usedHeights].sort((a, b) => a - b), [40, 56, 72, 88, 104, 120, 152, 168])
  assert.deepEqual(cues, Array(9).fill(Sfx_Blast))
})

test('a frenzy Bill starts its stomp or Star popup on the impact tick and falls without horizontal motion', () => {
  for (const star of [false, true]) {
    const player = new MarioPlayer(315, 118)
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x88, 0xff), flatGround(), 0, cue => player.queueSquareOneCue(cue))
    enemies.step(50, 0)
    enemies.step(100, 0)
    const [bill] = enemies.frenzyBills
    assert.equal(enemies.hitByFireball(315, 142, 100, 140), true)
    assert.equal(bill.defeated, false)
    player.ySpeed = 2
    if (star) player.startStarInvincibility()
    enemies.step(100, 0, player)
    enemies.step(100, 0, player)
    const x = bill.x
    assert.deepEqual([bill.defeated, player.ySpeed, enemies.score], [true, star ? 2 : -3, 0])
    assert.equal(player.takeSquareOneCue(), star ? Sfx_EnemySmack : Sfx_EnemyStomp)
    assert.deepEqual(enemies.scorePopups, [{ x: x - 100, y: star ? 125 : 127, scoreCode: 2 }])
    assert.equal(enemies.sprites[0].y, 136)
    for (let elapsed = 1; elapsed <= 6; elapsed++) {
      enemies.step(100, 0)
      if (elapsed === 1) assert.equal(enemies.sprites[0].y, star ? 131 : 134)
      assert.deepEqual([bill.x, enemies.sprites[0]?.flipV], [x, undefined])
      assert.equal(enemies.score, elapsed < 5 ? 0 : 200)
    }
  }
})

test('direct Bills retain both fractions while land frenzy clears them but keeps vertical force', () => {
  for (const path of ['direct', 'queued', 'fallback'] as const) {
    const direct = path === 'direct'
    const data = Uint8Array.of(0x46, 0x80 | RedParatroopa, ...(direct ? [0x66, BulletBill_FrenzyVar] : []), 0xff)
    const enemies = new EnemySystem(data, flatGround())
    const player = new MarioPlayer(200, 160)
    enemies.step(20, 0, player)
    const [previous] = enemies.redParatroopas
    assert.ok(previous && enemies['slots'][0] === previous)
    Object.assign(previous, { xPositionFraction: 0xc0, yPositionFraction: 0xff, xSpeed: 16, ySpeed: 2, yMoveForce: 48 })
    enemies['eraseSlot'](0)
    enemies['randomBits'].fill(0)
    if (path === 'queued') enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
    if (path === 'fallback') enemies['areaFrenzy'] = BBill_CCheep_Frenzy
    enemies.step(90, 0, player)
    const [bill] = enemies.frenzyBills
    assert.ok(bill && enemies['slots'][0] === bill)
    const [x, y] = direct ? [352, 104] : [377, 72]
    assert.deepEqual([bill.x, bill.y, bill.xSpeed, bill.ySpeed, bill.yMoveForce, bill.movingDirection], [x, y, 16, 2, 48, Left_Dir])
    assert.deepEqual([bill.xPositionFraction, bill.yPositionFraction], direct ? [0xc0, 0xff] : [0, 0])
    assert.equal(enemies.sprites.length, 0)

    const camera = x - 232
    enemies.step(camera, 0, player)
    const firstX = x - (direct ? 1 : 2)
    assert.deepEqual([bill.x, bill.y, bill.xSpeed, bill.xPositionFraction], [firstX, y, -0x18, direct ? 0x40 : 0x80])
    assert.deepEqual(enemies.sprites.map(sprite => [sprite.x, sprite.y]), [[232, y]])
    player.startStarInvincibility()
    Object.assign(player, { x: firstX - 5, y: y - 12 })
    enemies.step(camera, 0, player)
    assert.equal(bill.defeated, true)
    assert.deepEqual([bill.x, bill.y, bill.ySpeed, bill.yPositionFraction, bill.yMoveForce], [firstX, y - (direct ? 4 : 5), -3, direct ? 47 : 48, 76])
    assert.equal(enemies.scorePopups[0]?.scoreCode, 2)
  }
})

test('a cannon Bill starts its popup in the next ordinary pass and credits six ticks after contact', () => {
  for (const star of [false, true]) {
    const player = new MarioPlayer(140, 176)
    const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround(), 0, cue => player.queueSquareOneCue(cue))
    enemies.registerCannon({ x: 320, y: 144 })
    const advance = (camera = 100) => {
      enemies.step(camera, 0, player)
      enemies.stepCannons(camera, player, true, true)
    }
    for (let frame = 1; frame <= 3; frame++) advance()
    const [bill] = enemies.cannonBills
    assert.deepEqual([bill.launched, bill.x], [true, 317])
    Object.assign(player, { x: 312, y: 118, ySpeed: 2 })
    if (star) player.startStarInvincibility()
    advance()
    assert.deepEqual([bill.defeated, bill.x, player.ySpeed, enemies.score], [true, 315, star ? 2 : -3, 0])
    assert.equal(player.takeSquareOneCue(), star ? Sfx_EnemySmack : Sfx_EnemyStomp)
    assert.equal(enemies.sprites[0]?.y, 133)
    assert.deepEqual(enemies.scorePopups, [])
    for (let elapsed = 1; elapsed <= 7; elapsed++) {
      advance(103)
      assert.deepEqual(enemies.scorePopups, [{ x: 215, y: (star ? 125 : 127) - elapsed + 1, scoreCode: 2 }])
      assert.equal(bill.x, star ? 315 + elapsed : 315)
      assert.equal(enemies.score, elapsed < 6 ? 0 : 200)
      assert.equal(player.takeSquareOneCue(), undefined)
    }
  }
})

test('a staged cannon Bill skips odd contact and keeps its popup and credit on subsequent passes', () => {
  const game = stagedStandingRetry()
  const { attempt } = game
  const { enemies, player } = attempt
  attempt.scrollX = 100
  player.x = 140
  enemies.registerCannon({ x: 320, y: 144 })

  assert.equal(game.step()?.squareTwo, undefined)
  const [bill] = enemies.cannonBills
  assert.deepEqual([bill.launched, bill.x], [false, 320])
  assert.equal(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual([bill.launched, bill.x], [true, 318])
  game.step()
  game.step()

  Object.assign(player, { x: 312, y: 118, ySpeed: 2, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
  assert.equal(game.step()?.squareOne, undefined)
  assert.deepEqual([bill.defeated, bill.x], [false, 314])
  assert.equal(game.step()?.squareOne, Sfx_EnemyStomp)
  assert.deepEqual([bill.defeated, bill.x, bill.y, player.ySpeed], [true, 312, 134, -3])
  assert.deepEqual(enemies.scorePopups, [])

  game.step()
  assert.deepEqual(enemies.scorePopups, [{ x: 212, y: 127, scoreCode: 2 }])
  const stagedScore = enemies.scorePopups[0]
  assert.equal(enemies.scorePopupOamOffset(stagedScore), 0x58)
  assert.equal(enemies.spriteOamOffset(enemies.sprites[0]), 0xb8)
  for (let elapsed = 2; elapsed <= 6; elapsed++) {
    game.step()
    if (elapsed === 2) {
      assert.equal(attempt.enemyScoreSprites[0], stagedScore)
      assert.equal(enemies.spriteOamOffset(attempt.enemySprites[0]), 0xb8)
    }
    assert.deepEqual([game.score, game.hudScore], [elapsed === 6 ? 200 : 0, 0])
  }
  game.step()
  assert.equal(game.hudScore, 200)
})

test('a cannon Bill at logical Y=0 stages wrapped artwork rows without its blank pair', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
  const { attempt } = game
  const { enemies, player } = attempt
  attempt.scrollX = 100
  player.x = 140
  enemies.registerCannon({ x: 320, y: 144 })
  game.step()
  const [bill] = enemies.cannonBills
  assert.ok(bill)
  Object.assign(bill, { y: 0, launched: true, xSpeed: 0 })
  game.step()
  game.step()
  const [body] = attempt.enemySprites
  assert.ok(body?.bulletBill)
  const offset = enemies.spriteOamOffset(body)
  const bankY = enemies.normalSpriteOamY(body)
  assert.ok(offset !== undefined && bankY !== undefined)
  assert.equal(body.y, 0xff)
  assert.deepEqual(normalEnemyEntries(offset, body.x, bankY, []).map(e => [e.oamOffset - offset, e.y]),
    [[8, 7], [12, 7], [16, 15], [20, 15]])
})

test('a staged frenzy Bill skips odd player contact and draws its popup on the even stomp', () => {
  const game = stagedStandingRetry({
    ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x48, 0x88, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  attempt.scrollX = 65
  player.x = 140
  game.step()
  const [bill] = enemies.frenzyBills
  assert.equal(bill.x, 320)
  attempt.scrollX = 100
  game.step()
  assert.equal(bill.x, 318)

  Object.assign(player, { x: 312, y: 118, ySpeed: 2, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
  assert.equal(game.step()?.squareOne, undefined)
  assert.deepEqual([bill.defeated, bill.x], [false, 317])
  assert.equal(game.step()?.squareOne, Sfx_EnemyStomp)
  assert.deepEqual([bill.defeated, bill.x, bill.y, player.ySpeed], [true, 317, 134, -3])
  assert.equal(enemies.sprites[0]?.y, 136)
  assert.deepEqual(enemies.scorePopups, [{ x: 217, y: 127, scoreCode: 2 }])

  for (let elapsed = 1; elapsed <= 5; elapsed++) {
    game.step()
    if (elapsed === 1) {
      const [body] = attempt.enemySprites
      const [score] = attempt.enemyScoreSprites
      const offset = enemies.spriteOamOffset(body)
      assert.equal(offset, 0x88)
      assert.equal(enemies.scorePopupOamOffset(score), offset)
      const bankY = enemies.normalSpriteOamY(body)
      assert.equal(bankY, body.y)
      assert.deepEqual(normalEnemyEntries(offset, body.x, bankY, [offset]).map(e => e.oamOffset - offset),
        [8, 12, 16, 20])
      const rows = new Set<number>()
      const canvas = { fillStyle: '', fillRect(_x: number, y: number) { rows.add((y - body.y) >> 3) } }
      const palettes = resolvePalettes(GroundPaletteData, 0x22)
      const layers: SpriteLayer[] = []
      queueSpriteRows(layers, offset, [offset], mask => {
        renderBulletBill(canvas, body.x, body.y, palettes, body.flipH, undefined, mask)
      })
      paintSpriteLayers(layers)
      assert.deepEqual([...rows].sort(), [1, 2])
    }
    assert.equal(game.score, elapsed < 5 ? 0 : 200)
  }
})

test('a shell defeats a frenzy Bill in either slot order without flipping its sprite or moving it sideways', () => {
  for (const shellFirst of [true, false]) {
    const { player, enemies, koopa: shell, bill, advance } = frenzyBillPairFixture(shellFirst)
    shell.state = 'sliding'
    shell.xSpeed = -0x30
    advance()
    assert.equal(bill.defeated, false)
    advance()
    const stoppedX = shellFirst ? 350 : 349
    assert.deepEqual([bill.defeated, bill.x, bill.xSpeed, bill.y, bill.ySpeed], [true, stoppedX, 16, shellFirst ? 179 : 182, -3])
    assert.deepEqual([shell.shellChain, enemies.score, player.takeSquareOneCue()], [1, 0, Sfx_EnemySmack])
    assert.equal(enemies.sprites.find(sprite => sprite.bulletBill)?.y, 184)
    assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), shellFirst ? [4] : [])
    advance()
    assert.deepEqual(enemies.sprites.find(sprite => sprite.bulletBill),
      { x: stoppedX - 128, y: shellFirst ? 179 : 182, flipH: true, bulletBill: { behindBackground: false } })
    assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), [4])
    for (let elapsed = 2; elapsed <= 7; elapsed++) advance()
    assert.deepEqual([bill.x, shell.shellChain, enemies.score, player.takeSquareOneCue()], [stoppedX, 1, 500, undefined])
  }
})

test('staged frenzy Bill pairs use odd initialized frames in either slot order', () => {
  for (const shellFirst of [true, false]) {
    const ids = shellFirst ? [GreenKoopa, BulletBill_FrenzyVar] : [BulletBill_FrenzyVar, GreenKoopa]
    const game = stagedStandingRetry({
      ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x6b, 0x80 | ids[0], 0x6b, ids[1], 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    attempt.scrollX = 97
    player.x = 300
    game.step()
    const [bill] = enemies.frenzyBills
    const shell = enemies['slots'][shellFirst ? 0 : 1]
    assert.ok(shell && 'shellChain' in shell)
    assert.ok(bill)
    shell.state = 'sliding'
    shell.xSpeed = -0x30
    attempt.scrollX = 128

    assert.equal(game.step()?.squareOne, undefined)
    assert.deepEqual([bill.defeated, shell.shellChain], [false, 0])
    assert.equal(game.step()?.squareOne, Sfx_EnemySmack)
    assert.deepEqual([bill.defeated, shell.shellChain], [true, 1])
    assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), shellFirst ? [4] : [])
    game.step()
    assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), [4])
  }
})

test('a walking Koopa turns once on overlapping a frenzy Bill without turning the Bill', () => {
  const { koopa, bill, advance } = frenzyBillPairFixture(true)
  koopa.xSpeed = -0x10
  advance()
  assert.equal(koopa.xSpeed, -0x10)
  for (let i = 0; i < 3; i++) {
    advance()
    assert.deepEqual([koopa.xSpeed, bill.xSpeed, bill.movingDirection], [0x10, -0x18, Left_Dir])
  }
})

test('sliding shells leave launched cannon Bills untouched in either slot order', () => {
  for (const shellFirst of [true, false]) {
    const player = new MarioPlayer(300, 176)
    const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80, 0xff), flatGround())
    enemies.registerCannon({ x: 352, y: 192 })
    enemies.step(97, 0, player)
    enemies.stepCannons(128, player, true, true)
    const shell = enemies['slots'][0]
    const [bill] = enemies.cannonBills
    assert.ok(shell && 'shellChain' in shell && bill)
    if (!shellFirst) {
      const slot = enemies['slots'].indexOf(bill)
      assert.ok(slot > 0)
      enemies['slots'][0] = enemies['slots'][slot]
      enemies['slots'][slot] = shell
    }
    Object.assign(shell, { state: 'sliding', xSpeed: -0x30 })
    enemies.step(128, 0, player)
    enemies.stepCannons(128, player, true, true)
    assert.deepEqual([bill.launched, bill.x, shell.x], [true, 350, 349])
    enemies.step(128, 0, player)
    enemies.stepCannons(128, player, true, true)
    assert.deepEqual([bill.defeated, bill.x, shell.shellChain, enemies.score], [false, 349, 0, 0])
  }
})

test('flying Cheep Cheeps use the stationary, walking, and unsigned fast-player launch presets', () => {
  for (const [playerSpeed, x, xSpeed] of [[0, 244, -6], [8, 260, 16], [0x19, 308, 24], [-1, 308, 24]]) {
    const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround())
    const player = new MarioPlayer(180, 176)
    player.xSpeed = playerSpeed
    enemies.queueAreaFrenzy(0x14)
    enemies.step(100, 0, player)
    const [fish] = enemies.flyingCheepCheeps
    assert.deepEqual([fish.x, fish.y, fish.xSpeed, fish.ySpeed], [x, 248, xSpeed, -5])
    assert.deepEqual(enemies.sprites, [])
  }
  for (const hard of [false, true]) {
    const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround(), 0,
      undefined, undefined, undefined, undefined, hard)
    for (let i = 0; i < 3; i++) enemies.spawnPiranhaPlant({ x: 360 + i * 20, y: 160 })
    enemies.queueAreaFrenzy(0x14)
    const player = new MarioPlayer(180, 176)
    enemies.step(100, 0, player)
    const [fish] = enemies.flyingCheepCheeps
    assert.equal(fish.y, hard ? 0xf8 : -0xf8)
    assert.equal(enemies['slots'][3], fish)
    enemies.clearPiranhaPlants()
    for (let i = 0; i < 15; i++) enemies.step(100, 0, player)
    assert.deepEqual(enemies.flyingCheepCheeps, [fish])
    enemies.step(100, 0, player)
    assert.equal(enemies.flyingCheepCheeps.length, 2)
    assert.equal(enemies.flyingCheepCheeps[0].y, 0xf8)
  }
})

test('a rejected queued flying fish draws and moves with residue from its reused slot', () => {
  for (const cooldown of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: cooldown ? Uint8Array.of(0x46, 0x80 | RedParatroopa, 0xff) : Uint8Array.of(0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const step = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    const slot = cooldown ? 0 : 5
    if (cooldown) step(65)
    else {
      for (let i = 0; i < 5; i++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + i * 16, y: 160 }))
      enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
      step(100)
    }
    const previous = cooldown ? enemies.redParatroopas[0] : enemies.frenzyBills[0]
    assert.ok(previous && enemies['slots'][slot] === previous)
    Object.assign(previous, { x: 320, y: 112, xSpeed: cooldown ? -8 : 16, movingDirection: Right_Dir,
      xPositionFraction: 64, yPositionFraction: 240, ySpeed: 2, yMoveForce: 48 })
    enemies['eraseSlot'](slot)
    enemies['frenzyTimer'] = cooldown ? 3 : 0
    enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
    step(100)
    const [fish] = enemies.flyingCheepCheeps
    assert.ok(fish && enemies['slots'][slot] === fish)
    assert.deepEqual([fish.x, fish.y, fish.xSpeed, fish.ySpeed, fish.yMoveForce, fish.boundBoxControl], cooldown
      ? [320, 120, -8, 2, 48, 3] : [320, 120, 16, 0, 0, 9])
    assert.deepEqual([fish.xPositionFraction, fish.yPositionFraction], [64, 240])
    assert.equal(enemies.sprites.some(sprite => sprite.fishFrame !== undefined), false)
    step(100)
    const draw = enemies.sprites.find(sprite => sprite.fishFrame !== undefined)
    assert.ok(draw)
    assert.deepEqual([draw.x, draw.y, draw.flipH, enemies.spriteOamOffset(draw)],
      [220, 128, !cooldown, attempt['enemySpriteOffsets'][slot]])
    assert.deepEqual([fish.x, fish.y], cooldown ? [319, 123] : [321, 120])
    assert.deepEqual(fish.collisionBox, cooldown
      ? { left: 322, top: 129, right: 334, bottom: 141 }
      : { left: 323, top: 134, right: 333, bottom: 140 })
    step(100)
    assert.ok(attempt.enemySprites.includes(draw))
  }
})

test('queued flying fish inherit a skipped record’s position writes before the low-Y checkpoint', () => {
  for (const [camera, candidate, retainedY, expectedY] of [
    [161, [0xc6, 0x40 | Goomba], 136, 104],
    [161, [0xce, 0x25, 3], 136, 232],
    [130, [0xc6, 0x40 | Goomba], 136, 144],
    [194, [0xc6, 0x40 | Goomba], 136, 144],
    [130, [0xc6, 0x40 | Goomba], 0xfc, 4],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x86, ...candidate, 0xff), flatGround())
    enemies.step(50, 0)
    const walker = enemies['slots'][0]
    assert.ok(walker && typeof walker === 'object' && 'y' in walker)
    walker.y = retainedY
    enemies['eraseSlot'](0)
    enemies.step(camera, 0)
    assert.equal(enemies['slots'][0], undefined)
    enemies['frenzyTimer'] = 3
    enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
    enemies.step(210, 0)
    const [fish] = enemies.flyingCheepCheeps
    assert.ok(fish && enemies['slots'][0] === fish)
    assert.deepEqual([fish.x, fish.y, fish.boundBoxControl], [448, expectedY, 9], `candidate at camera ${camera}`)
    assert.equal(enemies.sprites.some(sprite => sprite.fishFrame !== undefined), false)
    enemies.step(210, 0)
    assert.deepEqual(enemies.sprites.filter(sprite => sprite.fishFrame !== undefined).map(sprite => [sprite.x, sprite.y]),
      [[238, expectedY + 8]])
  }
})

test('rejected low-ID fallbacks advance only the empty slot’s low Y before queued reuse', () => {
  for (const [frenzy, camera, retainedY, expectedY] of [
    [FlyCheepCheepFrenzy, 161, 136, 128],
    [Spiny, 130, 0xf0, 0x10],
    [Spiny, 130, -0x100, -0xe0],
    [BBill_CCheep_Frenzy, 161, 136, 104],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x86, 0xc6, 0x46, 0xff), flatGround())
    enemies.step(50, 0)
    const walker = enemies['slots'][0]
    assert.ok(walker && typeof walker === 'object' && 'y' in walker)
    walker.y = retainedY
    enemies['eraseSlot'](0)
    enemies.step(camera, 0)

    enemies['areaFrenzy'] = frenzy
    enemies['frenzyTimer'] = 8
    enemies.step(camera, 7)
    for (let i = 0; i < 3; i++) {
      enemies.step(camera, 0)
      assert.equal(enemies['slots'][0], undefined)
      assert.deepEqual(enemies.sprites, [])
    }
    // Inject the queue to isolate initializer reuse from area-command ID admission.
    enemies['queuedAreaFrenzy'] = FlyCheepCheepFrenzy
    enemies.step(210, 0)
    const [fish] = enemies.flyingCheepCheeps
    assert.ok(fish && enemies['slots'][0] === fish)
    assert.deepEqual([fish.x, fish.y, fish.boundBoxControl], [448, expectedY, 9], `fallback ID ${frenzy} at camera ${camera}`)
    assert.equal(enemies.sprites.length, 0, 'activation does not draw')
    enemies.step(210, 0)
    assert.deepEqual(enemies.sprites.filter(sprite => sprite.fishFrame !== undefined).map(sprite => [sprite.x, sprite.y]),
      expectedY < 0 ? [] : [[238, expectedY + 8]])
  }
})

test('a slot-limited flying-fish fallback leaves SmallBBox writes for a later queued fish', () => {
  for (const secondaryHardMode of [false, true]) {
    for (const cooldown of [false, true]) {
      const slot = secondaryHardMode ? 4 : 3
      const enemies = new EnemySystem(Uint8Array.of(0x46, 0x80 | RedParatroopa, 0xff), flatGround(), 0,
        undefined, undefined, undefined, undefined, secondaryHardMode)
      const player = new MarioPlayer(140, 160)
      for (let i = 0; i < slot; i++) assert.ok(enemies.spawnPiranhaPlant({ x: 360 + i * 20, y: 160 }))
      enemies.step(50, 0, player)
      const [previous] = enemies.redParatroopas
      assert.ok(previous && enemies['slots'][slot] === previous)
      Object.assign(previous, { y: 112, xSpeed: 16, movingDirection: Right_Dir,
        xPositionFraction: 64, yPositionFraction: 240, ySpeed: 2, yMoveForce: 48 })
      enemies['eraseSlot'](slot)

      enemies['areaFrenzy'] = FlyCheepCheepFrenzy
      enemies['frenzyTimer'] = cooldown ? 3 : 0
      enemies.step(100, 0, player)
      assert.equal(enemies['slots'][slot], undefined)
      assert.deepEqual(enemies.flyingCheepCheeps, [])
      const delay = enemies['frenzyTimer']
      if (cooldown) assert.equal(delay, 2)
      else assert.ok(delay >= 0x10, 'the slot-limit exit still reloads the cooldown')

      enemies['queuedAreaFrenzy'] = FlyCheepCheepFrenzy
      enemies.step(100, 0, player)
      assert.equal(enemies['frenzyTimer'], delay - 1, 'the queued request exits on cooldown')
      const [fish] = enemies.flyingCheepCheeps
      assert.ok(fish && enemies['slots'][slot] === fish)
      assert.deepEqual([fish.x, fish.y, fish.xSpeed, fish.xPositionFraction, fish.yPositionFraction], [320, 128, 16, 64, 240])
      assert.deepEqual([fish.ySpeed, fish.yMoveForce, fish.retainedDirection, fish.boundBoxControl],
        cooldown ? [2, 48, Right_Dir, 3] : [0, 0, Left_Dir, 9])
      assert.equal(enemies.sprites.some(sprite => sprite.fishFrame !== undefined), false)
      enemies.step(100, 0, player)
      const draw = enemies.sprites.find(sprite => sprite.fishFrame !== undefined)
      assert.ok(draw)
      assert.deepEqual([draw.x, draw.y, draw.flipH, fish.x, fish.y], [220, 136, !cooldown, 321, cooldown ? 131 : 128])
      assert.deepEqual(fish.collisionBox, cooldown
        ? { left: 322, top: 137, right: 334, bottom: 149 }
        : { left: 323, top: 142, right: 333, bottom: 148 })
    }
  }
})

test('successful flying-fish launches replace coordinates and speeds but integrate retained fractions', () => {
  for (const path of ['explicit', 'queued', 'fallback'] as const) {
    for (const fraction of [0, 0xff]) {
      const data = Uint8Array.of(0x46, 0x80 | RedParatroopa, ...(path === 'explicit' ? [0x66, FlyCheepCheepFrenzy] : []), 0xff)
      const enemies = new EnemySystem(data, flatGround())
      const player = new MarioPlayer(350, 160)
      enemies.step(20, 0, player)
      const [previous] = enemies.redParatroopas
      assert.ok(previous && enemies['slots'][0] === previous)
      Object.assign(previous, { y: 112, xSpeed: -8, ySpeed: 2, yMoveForce: 48,
        xPositionFraction: fraction, yPositionFraction: fraction })
      enemies['eraseSlot'](0)
      enemies['randomBits'].fill(0) // Select a stationary-player launch with subpixel X speed.
      if (path === 'queued') enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
      if (path === 'fallback') enemies['areaFrenzy'] = FlyCheepCheepFrenzy
      enemies.step(90, 0, player)

      const [fish] = enemies.flyingCheepCheeps
      assert.ok(fish && enemies['slots'][0] === fish)
      assert.deepEqual([fish.x, fish.y, fish.xSpeed, fish.ySpeed, fish.yMoveForce, fish.boundBoxControl], [222, 248, 14, -5, 0, 9], path)
      assert.deepEqual([fish.xPositionFraction, fish.yPositionFraction], [fraction, fraction], path)
      assert.deepEqual(enemies.sprites, [])
      const carry = Number(fraction !== 0)
      enemies.step(100, 0, player)
      assert.deepEqual([fish.x, fish.y], [222 + carry, 243], 'X carries first; the launch has zero Y force')
      enemies.step(100, 0, player)
      assert.deepEqual([fish.x, fish.y], [223 + carry, 238 + carry], 'the next tick can carry on Y')
      enemies.step(100, 0, player)
      assert.deepEqual(enemies.sprites.map(sprite => [sprite.x, sprite.y]), [[123 + carry, 246 + carry]], 'the first draw uses pre-move coordinates')
    }
  }
})

test('the area flying-fish command launches a fish and the stop command preserves its fixed-point arc', () => {
  const sources = { areaData: [], enemyData: [] }
  registerAreaData(sources, 0x27, Uint8Array.of(0xd0, 1, 0xcd, 0x48, 0x8d, 0xca, 0xfd), Uint8Array.of(0xff))
  const game = new WorldOneGame(getAreaDataAddrs(0x27, sources), sources)
  const { enemies, player } = game.attempt
  game.attempt.scrollX = 100
  player.x = 180
  game.step()
  const [fish] = enemies.flyingCheepCheeps
  game.attempt['parser'].parseColumn()
  let frame = 1
  for (const [tick, state] of [
    [2, [243, 243, -5, 29, 0]], [6, [242, 223, -5, 81, 194]],
    [34, [231, 112, -4, 205, 160]], [90, [210, 17, -1, 229, 108]], [145, [190, 91, 2, 224, 152]],
  ] as const) {
    while (frame < tick) {
      game.step()
      frame++
    }
    assert.deepEqual([fish.x, fish.y, fish.ySpeed, fish.yMoveForce, fish.yPositionFraction], state)
    assert.deepEqual(enemies.flyingCheepCheeps, [fish])
  }
  assert.equal(enemies.sprites[0].fishFrame, 1)
})

test('a flying Cheep Cheep uses its pre-move box and falls inverted when hit by a fireball', () => {
  const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround())
  enemies.queueAreaFrenzy(0x14)
  enemies.step(100, 0, new MarioPlayer(180, 176))
  enemies.queueAreaFrenzy(0x18)
  for (let frame = 2; frame <= 20; frame++) enemies.step(100, 0)
  assert.equal(enemies.hitByFireball(235, 171, 103, 180), false)
  assert.equal(enemies.hitByFireball(235, 172, 103, 180), true)
  const [fish] = enemies.flyingCheepCheeps
  assert.deepEqual([fish.x, fish.y, fish.xSpeed, fish.ySpeed, enemies.score], [236, 160, 0x10, -3, 0])
  enemies.step(103, 0)
  // SetStun updates Enemy_MovingDir from PlayerEnemyDiff (236 >= 180 -> Right_Dir, flipH: false).
  assert.deepEqual(enemies.sprites[0], { x: 133, y: 168, flipH: false, flipV: true, fishFrame: 0 })
  assert.deepEqual(enemies.scorePopups, [{ x: 133, y: 151, scoreCode: 2 }])
  assert.equal(fish.x, 236)
  assert.equal(enemies.hitByFireball(235, 172, 103, 180), false)
  for (let elapsed = 1; elapsed <= 6; elapsed++) {
    enemies.step(106, 0)
    assert.equal(enemies.scorePopups[0]?.x, 133)
    assert.equal(enemies.score, elapsed < 5 ? 0 : 200)
  }
})

test('stomping a flying Cheep Cheep bounces immediately but credits the pre-stun popup later', () => {
  const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround())
  enemies.queueAreaFrenzy(0x14)
  enemies.step(100, 0, new MarioPlayer(180, 176))
  enemies.queueAreaFrenzy(0x18)
  for (let frame = 2; frame <= 21; frame++) enemies.step(100, 0)
  const [fish] = enemies.flyingCheepCheeps
  const { x, y } = fish
  const player = new MarioPlayer(x, y - 14)
  player.state = PlayerState.Falling
  player.ySpeed = 2
  enemies.step(100, 0, player)
  assert.deepEqual([fish.defeated, fish.x, fish.y, fish.ySpeed, fish.yMoveForce, player.ySpeed, enemies.score],
    [true, x, y - 2, 0, 0x1c, -3, 0])
  assert.equal(player.takeSquareOneCue(), Sfx_EnemyStomp)
  assert.equal(enemies.sprites[0].flipV, undefined)
  assert.deepEqual(enemies.scorePopups, [{ x: x - 100, y: y - 9, scoreCode: 2 }])
  for (let elapsed = 1; elapsed <= 6; elapsed++) {
    enemies.step(100, 0)
    assert.equal(enemies.sprites[0]?.flipV, true)
    assert.equal(fish.x, x)
    assert.equal(enemies.score, elapsed < 5 ? 0 : 200)
  }
})

test('sliding shells hit flying Cheep Cheeps on odd frames using saved boxes in both slot orders', () => {
  for (const shellFirst of [true, false]) {
    const { player, enemies, koopa: shell, fish } = flyingFishPairFixture()
    const previousHits = shellFirst ? 0 : 1
    Object.assign(shell, { x: 353, y: 184, xSpeed: -0x30, state: 'sliding', shellChain: previousHits })
    if (!shellFirst) [enemies['slots'][0], enemies['slots'][1]] = [enemies['slots'][1], shell]

    enemies.step(160, 0, player)
    assert.deepEqual([shell.x, fish.x, fish.defeated, enemies.score], [350, 361, false, 0])
    enemies.step(160, 0, player)
    const scoreCode = 4 + previousHits
    const points = shellFirst ? 500 : 800
    const stoppedX = shellFirst ? 361 : 362
    assert.deepEqual([fish.x, fish.y, fish.xSpeed, fish.ySpeed, fish.defeated],
      [stoppedX, shellFirst ? 178 : 181, -0x10, -3, true])
    assert.deepEqual([shell.shellChain, enemies.score, player.takeSquareOneCue()], [previousHits + 1, 0, Sfx_EnemySmack])
    assert.equal(enemies.sprites.find(sprite => sprite.fishFrame !== undefined)?.flipV, undefined)
    assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), shellFirst ? [scoreCode] : [])

    enemies.step(160, 0, player)
    assert.deepEqual(enemies.sprites.find(sprite => sprite.fishFrame !== undefined),
      { x: stoppedX - 160, y: shellFirst ? 186 : 189, flipH: true, flipV: true, fishFrame: 0 })
    assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), [scoreCode])
    for (let elapsed = 2; elapsed <= 7; elapsed++) enemies.step(160, 0, player)
    assert.deepEqual([fish.x, shell.shellChain, enemies.score, player.takeSquareOneCue()],
      [stoppedX, previousHits + 1, points, undefined])
  }
})

test('ordinary flying Cheep Cheep contact turns the walker once on land and not in water', () => {
  for (const areaType of [AreaType.Ground, AreaType.Water]) {
    const { player, enemies, koopa, fish } = flyingFishPairFixture(areaType)
    Object.assign(koopa, { x: 357, y: 184, xSpeed: -0x10 })
    enemies.step(160, 0, player)
    assert.equal(koopa.xSpeed, -0x10)
    for (let frame = 5; frame <= 7; frame++) {
      enemies.step(160, 0, player)
      assert.deepEqual([koopa.xSpeed, fish.xSpeed, fish.defeated, enemies.score],
        [areaType === AreaType.Ground ? 0x10 : -0x10, 0x10, false, 0])
    }
  }
})

test('underwater frenzy uses the shared height cycle and fills only slots zero through two with fish', () => {
  const cues: number[] = []
  const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround(), 1,
    undefined, 0, undefined, cue => cues.push(cue), true)
  enemies.queueAreaFrenzy(0x17)
  enemies.step(100, 0)
  const [grey] = enemies.swimmingCheepCheeps
  assert.deepEqual([grey.x, grey.y, grey.xSpeed], [387, 152, -4])
  for (let frame = 2; frame <= 97; frame++) {
    enemies.step(100, 0)
    if (frame === 32) assert.equal(enemies.swimmingCheepCheeps.length, 1)
    if (frame === 33) {
      const red = enemies.swimmingCheepCheeps[1]
      assert.deepEqual([red.x, red.y, red.xSpeed], [387, 88, -8])
    }
    if (frame === 65) {
      const third = enemies.swimmingCheepCheeps[2]
      assert.deepEqual([third.x, third.y, third.xSpeed], [387, 120, -4])
    }
  }
  assert.deepEqual(enemies.swimmingCheepCheeps.map(({ x, y }) => [x, y]), [[363, 152], [355, 88], [379, 116]])
  assert.deepEqual([enemies.frenzyBills.length, cues], [0, []])
  enemies.queueAreaFrenzy(0x18)
  enemies.step(500, 0)
  enemies.step(500, 0)
  assert.deepEqual(enemies.swimmingCheepCheeps, [])
})

test('only the later slots oscillate vertically and the fractional borrow reverses at 15 pixels', () => {
  const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround(), 1, undefined, 0)
  for (let i = 0; i < 2; i++) enemies.spawnPiranhaPlant({ x: 320 + 20 * i, y: 168 })
  enemies.queueAreaFrenzy(0x17)
  enemies.step(100, 0)
  enemies.queueAreaFrenzy(0x18)
  const [fish] = enemies.swimmingCheepCheeps
  assert.equal(fish.y, 72)
  enemies.step(100, 0)
  assert.deepEqual([fish.x, fish.y, fish.yPositionFraction], [386, 71, 224])
  for (let frame = 3; frame <= 114; frame++) enemies.step(100, 0)
  assert.deepEqual([fish.y, fish.yPositionFraction], [57, 224])
  enemies.step(100, 0)
  assert.deepEqual([fish.y, fish.yPositionFraction], [58, 0])
})

test('explicit swimming fish retain both fractions while water frenzy clears both before swimming', () => {
  for (const id of [GreyCheepCheep, RedCheepCheep, BBill_CCheep_Frenzy]) {
    const frenzy = id === BBill_CCheep_Frenzy
    const data = Uint8Array.of(0x46, 0x80 | RedParatroopa, ...(frenzy ? [] : [0x66, id]), 0xff)
    const enemies = new EnemySystem(data, flatGround(), 1, undefined, AreaType.Water)
    for (const x of [400, 416]) assert.ok(enemies.spawnPiranhaPlant({ x, y: 160 }))
    enemies.step(20, 0)
    const [previous] = enemies.redParatroopas
    assert.ok(previous && enemies['slots'][2] === previous)
    Object.assign(previous, { xPositionFraction: 0xc0, yPositionFraction: 0x40, ySpeed: -2, yMoveForce: 48 })
    enemies['eraseSlot'](2)
    enemies['randomBits'].fill(0) // Select upwards movement and the first frenzy height.
    if (frenzy) enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
    enemies.step(90, 0)
    const [fish] = enemies.swimmingCheepCheeps
    assert.ok(fish && enemies['slots'][2] === fish)
    const [x, y] = frenzy ? [377, 72] : [352, 104]
    assert.deepEqual([fish.x, fish.y, fish.ySpeed, fish.yMoveForce], [x, y, 0, y])
    assert.deepEqual([fish.xPositionFraction, fish.yPositionFraction], frenzy ? [0, 0] : [0xc0, 0x40])
    assert.equal(enemies.sprites.some(sprite => sprite.fishFrame !== undefined), false)
    const camera = x - 232
    enemies.step(camera, 0)
    const borrow = Number(frenzy)
    assert.deepEqual([fish.x, fish.y, fish.xPositionFraction, fish.yPositionFraction],
      [x - borrow, y - borrow, frenzy ? 0xc0 : id === GreyCheepCheep ? 0x80 : 0x40, frenzy ? 0xe0 : 0x20])
    const fishDraw = () => enemies.sprites.filter(sprite => sprite.fishFrame !== undefined).map(sprite => [sprite.x, sprite.y])
    assert.deepEqual(fishDraw(), [[232, y + 8]])
    enemies.step(camera, 0)
    assert.deepEqual(fishDraw(), [[232 - borrow, y + 8 - borrow]])
  }
})

test('Lakitu spawns at the stream height, draws before moving, and brakes before turning back left', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x44, 0x91, 0xff), new BlockBuffer())
  const player = new MarioPlayer(280, 176)
  enemies.step(0, 0, player)
  enemies.step(65, 7, player)
  assert.equal(enemies.lakitus.length, 0)
  enemies.step(65, 0, player)
  const [lakitu] = enemies.lakitus
  assert.deepEqual([lakitu.x, lakitu.y, lakitu.movingDirection], [320, 72, Left_Dir])
  const advance = (scrollAmount = 0, camera = 80) =>
    enemies.step(camera, 0, player, false, true, player.x - camera, undefined, scrollAmount)

  advance()
  assert.deepEqual(enemies.sprites, [{ x: 240, y: 72, flipH: true, lakitu: 'ducked' }])
  assert.deepEqual([lakitu.x, lakitu.xSpeed, lakitu.xPositionFraction], [319, -10, 96])
  advance()
  assert.deepEqual(enemies.sprites.find(sprite => sprite.lakitu), { x: 239, y: 72, flipH: true, lakitu: 'raised' })
  player.x = 400
  player.xSpeed = 0x19
  advance(1)
  assert.deepEqual([lakitu.x, lakitu.xSpeed, lakitu.movingDirection, enemies.sprites[0].flipH], [320, 32, Right_Dir, true])
  advance(2)
  assert.deepEqual([lakitu.x, lakitu.xSpeed, enemies.sprites[0].flipH], [323, 48, false])
  player.x = 250
  for (let speed = 47; speed >= 1; speed--) {
    advance(2, 144)
    assert.deepEqual([lakitu.xSpeed, lakitu.movingDirection], [speed, Right_Dir])
  }
  advance(2, 144)
  assert.deepEqual([lakitu.xSpeed, lakitu.movingDirection, enemies.sprites[0].flipH], [-5, Left_Dir, false])
})

test('Lakitu holds his throw pose through freeze and retreats when the frenzy ends', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x44, 0x91, 0xff), new BlockBuffer())
  const player = new MarioPlayer(260, 176)
  enemies.step(65, 0, player)
  const [lakitu] = enemies.lakitus
  const advance = () => {
    player.x = lakitu.x - 60
    enemies.step(80, 0, player)
  }
  advance()
  for (let tick = 0; tick < 112; tick++) advance()
  assert.equal(enemies.sprites[0].lakitu, 'raised')
  player.growFromMushroom()
  const position = [lakitu.x, lakitu.y, lakitu.xPositionFraction]
  for (let tick = 0; tick < 12; tick++) advance()
  assert.deepEqual([lakitu.x, lakitu.y, lakitu.xPositionFraction], position)
  assert.equal(enemies.sprites[0].lakitu, 'raised')
  const resumed = new MarioPlayer(lakitu.x - 60, 176)
  enemies.step(80, 0, resumed)
  assert.equal(enemies.sprites[0].lakitu, 'ducked')
  enemies.queueAreaFrenzy(0x18)
  enemies.step(80, 0, resumed)
  const x = lakitu.x
  resumed.x = x + 80
  enemies.step(80, 0, resumed)
  assert.deepEqual([lakitu.x, lakitu.xSpeed, lakitu.movingDirection], [x - 1, -0x10, Left_Dir])
  for (let tick = 0; tick < 320 && enemies.lakitus.length > 0; tick++) enemies.step(80, 0, resumed)
  assert.equal(enemies.lakitus.length, 0)
  assert.deepEqual(enemies.sprites, [])
})

test('Lakitu injures on side contact but a stomp drops him immediately and credits 800 later', () => {
  for (const stomp of [false, true]) {
    const { enemies, player, lakitu, advance } = lakituCombatFixture()
    const x = lakitu.x
    player.x = x - 4
    player.y = lakitu.y + 12
    player.state = PlayerState.Falling
    player.ySpeed = stomp ? 2 : 0
    advance()
    assert.equal(player.form, 'big', 'contact is skipped on the odd frame')
    assert.equal(player.takeSquareOneCue(), undefined)
    const impactX = lakitu.x
    advance()
    assert.equal(enemies.sprites.find(sprite => sprite.lakitu)?.flipV, undefined)
    assert.equal(player.form, stomp ? 'big' : 'small')
    assert.equal(player.takeSquareOneCue(), stomp ? Sfx_EnemyStomp : Sfx_PipeDown_Injury)
    assert.deepEqual([lakitu.defeated, enemies.score], [stomp, 0])
    if (stomp) {
      assert.deepEqual([player.ySpeed, lakitu.x, lakitu.y, lakitu.xSpeed, lakitu.ySpeed],
        [-3, impactX, 70, 0, 0])
      assert.deepEqual(enemies.scorePopups, [{ x: impactX - 100, y: 63, scoreCode: 5 }])
      player.x = 260
      advance()
      const sprite = enemies.sprites.find(sprite => sprite.lakitu)
      assert.deepEqual([sprite?.lakitu, sprite?.flipH, sprite?.flipV], ['raised', true, true])
      assert.equal(enemies.score, 0)
      for (let elapsed = 2; elapsed <= 90 && enemies.lakitus.length > 0; elapsed++) {
        assert.equal(lakitu.x, impactX)
        advance()
        assert.equal(enemies.score, elapsed < 5 ? 0 : 800)
      }
      assert.equal(enemies.lakitus.length, 0)
      assert.equal(enemies.score, 800)
    }
  }
})

test('staged Lakitu and Spiny contacts use even initialized frames but keep distinct responses', () => {
  for (const stompLakitu of [true, false]) {
    const game = stagedStandingRetry({
      ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x44, 0x80 | Lakitu, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    attempt.scrollX = 65
    player.x = 140
    game.step()
    const [lakitu] = enemies.lakitus
    assert.ok(lakitu)
    attempt.scrollX = 100
    game.step()
    const [egg] = enemies.spinies
    assert.ok(egg)
    Object.assign(player, {
      x: 316, y: stompLakitu ? 80 : 44, ySpeed: 2, yPositionFraction: 0, yMoveForce: 0, big: true, status: 'big', state: PlayerState.Jumping,
    })

    assert.equal(game.step()?.squareOne, undefined)
    const target = stompLakitu ? lakitu : egg
    assert.ok(target.collisionBox && player.overlapsBox(target.collisionBox))
    assert.deepEqual([lakitu.defeated, egg.state, player.isInjuryRecovering], [false, 'egg', false])
    assert.equal(game.step()?.squareOne, stompLakitu ? Sfx_EnemyStomp : Sfx_PipeDown_Injury)
    assert.deepEqual([lakitu.defeated, egg.state, player.isInjuryRecovering], [stompLakitu, 'egg', !stompLakitu])
    if (stompLakitu) {
      assert.equal(player.ySpeed, -3)
      assert.deepEqual(enemies.scorePopups, [{ x: lakitu.x - 100, y: 63, scoreCode: 5 }])
    } else {
      assert.deepEqual(enemies.scorePopups, [])
    }

    for (let phase = 175; phase <= 180; phase++) {
      game.step()
      if (stompLakitu && phase === 175) {
        assert.equal(enemies.spriteOamOffset(attempt.enemySprites[0]), 0x88)
        assert.equal(enemies.scorePopupOamOffset(attempt.enemyScoreSprites[0]), 0x58)
      }
      assert.deepEqual([game.score, game.hudScore, enemies.spinies.length],
        [stompLakitu && phase >= 179 ? 800 : 0, stompLakitu && phase === 180 ? 800 : 0, 1])
    }
  }
})

test('a late Lakitu keeps his cloud row when a hammer replaces his middle pair', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x46, 0x80 | Goomba, 0x46, Goomba, 0x46, Goomba, 0x46, Goomba, 0x46, Lakitu, 0xff),
  })
  const { attempt } = game
  const { enemies, player, blockObjects: { miscObjects } } = attempt
  const owner = { x: 200, y: 96, movingDirection: Right_Dir, throwingHammer: true }
  assert.equal(miscObjects.spawnHammer(owner, 1, slot => enemies['slots'][slot] !== undefined), true)
  game.step()
  attempt.scrollX = 65
  player.x = 105
  game.step()
  assert.equal(enemies['slots'][4], enemies.lakitus[0])
  enemies['slots'].fill(undefined, 0, 4)
  Object.assign(enemies.lakitus[0], { x: 230, y: 128 })
  player.growFromMushroom()

  enemies['frenzyTimer'] = 0x10
  game.step()
  assert.equal(attempt.enemySprites.some(sprite => sprite.lakitu), false)
  enemies['frenzyTimer'] = 0x0f
  game.step()
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const [expectedPose, expectedBase, expectedRows] of [
    ['raised', 0x90, [0, 2]], ['ducked', 0xe8, [2]],
  ] as const) {
    const body = attempt.enemySprites.find(sprite => sprite.lakitu)
    assert.ok(body)
    assert.equal(body.lakitu, expectedPose)
    assert.equal(enemies.spriteOamOffset(body), expectedBase)
    assert.deepEqual(attempt.hammerOamWrites, [expectedBase + 8])
    const bankY = enemies.normalSpriteOamY(body)
    assert.equal(bankY, body.y)
    const entries = normalEnemyEntries(expectedBase, body.x, bankY, attempt.hammerOamWrites)
    assert.deepEqual(entries.map(({ oamOffset, y }) => [oamOffset - expectedBase, y - bankY]),
      [[0, 0], [4, 0], [16, 16], [20, 16]])
    if (expectedPose === 'ducked') {
      const crowd = [0x30, 0x48, 0x60].flatMap((offset, i) =>
        normalEnemyEntries(offset, 64 + i * 32, bankY, []))
      const masksAt = (y: number) =>
        evaluateSpriteScanlines([...crowd, ...entries, ...spritePairEntries(0xf0, y)]).subarray(0xf0 >> 2, 0xf8 >> 2)
      assert.deepEqual(Array.from(masksAt(bankY)), [0, 0], 'the ducked head is blank, not hidden')
      assert.deepEqual(Array.from(masksAt(bankY + 8)), [0xff, 0xff], 'a later clear frees only the middle band')
    }
    const rows = new Set<number>()
    const canvas = { fillStyle: '', fillRect(_x: number, y: number) { rows.add((y - body.y) >> 3) } }
    const layers: SpriteLayer[] = []
    queueSpriteRows(layers, expectedBase, attempt.hammerOamWrites, mask => {
      renderLakitu(canvas, body.x, body.y, palettes, body.lakitu === 'ducked', body.flipH, body.flipV, mask)
    })
    paintSpriteLayers(layers)
    assert.deepEqual([...rows].sort(), expectedRows)
    game.step()
  }
})

test('Star and saved-box fireball hits defeat Lakitu immediately and credit one delayed award', () => {
  for (const star of [false, true]) {
    const { enemies, player, lakitu, advance } = lakituCombatFixture()
    const camera = star ? 100 : 103
    const eggs = enemies.spinies.length
    if (star) {
      advance()
      player.startStarInvincibility()
      player.x = lakitu.x + 4
      player.y = lakitu.y + 12
      advance()
      assert.equal(enemies.sprites.find(sprite => sprite.lakitu)?.flipV, undefined)
      assert.equal(player.form, 'big')
      assert.equal(lakitu.movingDirection, Left_Dir)
    } else {
      assert.equal(enemies.hitByFireball(316, 81, camera, player.x), false)
      assert.equal(enemies.hitByFireball(317, 81, camera, player.x), true)
      assert.deepEqual([lakitu.y, lakitu.ySpeed, lakitu.xSpeed], [70, -3, 16])
      assert.equal(lakitu.movingDirection, Right_Dir)
      assert.equal(enemies.hitByFireball(317, 81, camera, player.x), false)
      enemies.step(camera, 0, player)
      assert.equal(enemies.sprites.find(sprite => sprite.lakitu)?.flipV, true)
    }
    assert.equal(lakitu.defeated, true)
    assert.equal(player.takeSquareOneCue(), Sfx_EnemySmack)
    const x = lakitu.x
    assert.deepEqual(enemies.scorePopups, [{ x: x - camera, y: 61, scoreCode: 2 }])
    assert.equal(enemies.score, 0)
    enemies['frenzyTimer'] = 1
    for (let elapsed = 1; elapsed <= 6; elapsed++) {
      enemies.step(camera + 3, 0, player)
      assert.deepEqual([lakitu.x, enemies.score, enemies.spinies.length], [x, elapsed < 5 ? 0 : 200, eggs])
      assert.equal(enemies.scorePopups[0]?.x, x - camera)
      const sprite = enemies.sprites.find(sprite => sprite.lakitu)
      assert.deepEqual([sprite?.lakitu, sprite?.flipH, sprite?.flipV], ['raised', star, true])
    }
    assert.equal(player.takeSquareOneCue(), undefined)
  }
})

test('Lakitu returns on the seventh attempt after removal, in the highest free slot with box 8', () => {
  const { enemies, player, lakitu, advance } = lakituCombatFixture()
  assert.equal(enemies.hitByFireball(314, 81, 100, player.x), true)
  // The next attempt sees the defeated Lakitu, so it reloads the timer without counting toward respawn.
  enemies['frenzyTimer'] = 1
  advance()
  assert.equal(enemies['lakituReappearCount'], 0)
  assert.equal(enemies['frenzyTimer'], 128)
  for (let tick = 0; tick < 127; tick++) advance()
  assert.equal(enemies.lakitus.length, 0)
  player.y = 43
  for (let tick = 0; tick < 6 * 128; tick++) {
    advance()
    assert.equal(enemies.lakitus.length, 0)
  }
  for (let slot = 0; slot < 3; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 360 + slot * 16, y: 160 }), true)
  player.x = 447
  advance()
  const [returned] = enemies.lakitus
  assert.notEqual(returned, lakitu)
  assert.equal(enemies['slots'][4], returned)
  assert.equal(enemies['slots'][3], undefined)
  assert.deepEqual([returned.x, returned.y, returned.boundBoxControl], [387, 32, 8])
  assert.equal(enemies['lakituReappearCount'], 0)
  assert.equal(enemies.sprites.some(sprite => sprite.lakitu), false)
  enemies.step(150, 0, player)
  assert.equal(enemies.hitByFireball(returned.x - 3, 36, 150, player.x), false)
  assert.equal(enemies.hitByFireball(returned.x - 2, 41, 150, player.x), false)
  assert.equal(enemies.hitByFireball(returned.x - 2, 36, 150, player.x), true)
})

test('explicit Lakitu setup preserves both fractions while a respawn clears only the X fraction', () => {
  for (const respawn of [false, true]) {
    const data = Uint8Array.of(0x46, 0x80 | RedParatroopa, ...(respawn ? [] : [0x68, Lakitu]), 0xff)
    const enemies = new EnemySystem(data, flatGround())
    const player = new MarioPlayer(200, 40)
    for (let i = 0; i < 4; i++) assert.ok(enemies.spawnPiranhaPlant({ x: 400 + i * 16, y: 160 }))
    enemies.step(20, 0, player)
    const [previous] = enemies.redParatroopas
    assert.ok(previous && enemies['slots'][4] === previous)
    Object.assign(previous, { xPositionFraction: 0xc0, yPositionFraction: 0xff, xSpeed: 16, ySpeed: 2, yMoveForce: 48 })
    enemies['eraseSlot'](4)
    if (respawn) {
      enemies['areaFrenzy'] = Spiny
      enemies['lakituReappearCount'] = 6
    }
    enemies.step(65, 0, player)
    const [lakitu] = enemies.lakitus
    assert.ok(lakitu && enemies['slots'][4] === lakitu)
    const [x, y, boundBox] = respawn ? [352, 32, 8] : [352, 136, 3]
    assert.deepEqual([lakitu.x, lakitu.y, lakitu.boundBoxControl], [x, y, boundBox])
    assert.deepEqual([lakitu.xSpeed, lakitu.ySpeed, lakitu.yMoveForce, lakitu.movingDirection], [0, 0, 0, Left_Dir])
    assert.deepEqual([lakitu.xPositionFraction, lakitu.yPositionFraction], [respawn ? 0 : 0xc0, 0xff])
    assert.equal(enemies.sprites.some(sprite => sprite.lakitu), false)
    enemies.step(120, 0, player)
    assert.deepEqual([lakitu.x, lakitu.xSpeed, lakitu.xPositionFraction, lakitu.y, lakitu.yPositionFraction],
      [x - Number(respawn), -5, respawn ? 0xb0 : 0x70, y, 0xff])
    assert.equal(enemies.sprites.find(sprite => sprite.lakitu)?.x, x - 120, 'the first draw uses pre-move X')

    assert.equal(enemies.hitByFireball(x, y + 8, 120, player.x), true)
    enemies.step(120, 0, player)
    assert.equal(lakitu.y, y - 5)
    enemies.step(120, 0, player)
    assert.equal(lakitu.y, y - 7, 'the retained Y fraction carries on the second defeated step')
  }
})

test('full enemy slots and parser task 7 defer the respawn check; EndFrenzy cancels it', () => {
  const { enemies, player } = lakituCombatFixture()
  const advance = (task = 0) => enemies.step(400, task, player)
  advance()
  assert.equal(enemies.lakitus.length, 0)
  for (let slot = 0; slot < 5; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 520 + slot * 16, y: 160 }), true)
  for (let tick = 0; tick < 900; tick++) advance()
  assert.deepEqual([enemies['frenzyTimer'], enemies['lakituReappearCount']], [0, 0])
  enemies.clearPiranhaPlants()

  for (let tick = 0; tick < 8; tick++) advance(7)
  assert.equal(enemies['lakituReappearCount'], 0)
  for (let tick = 0; tick < 6 * 128; tick++) advance()
  assert.equal(enemies['lakituReappearCount'], 6)
  assert.equal(enemies.lakitus.length, 0)
  enemies.queueAreaFrenzy(0x18)
  for (let tick = 0; tick < 900; tick++) advance()
  assert.equal(enemies.lakitus.length, 0)
  assert.equal(enemies['lakituReappearCount'], 6)
})

test('a Spiny egg has no horizontal launch speed and draws as an egg on the hatch tick', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x44, 0x91, 0xff), flatGround())
  const player = new MarioPlayer(260, 176)
  enemies.step(65, 0, player)
  const advance = () => enemies.step(80, 0, player)
  const sprite = () => enemies.sprites.find(sprite => sprite.spiny)
  advance()
  const [spiny] = enemies.spinies
  assert.deepEqual([spiny.x, spiny.y, spiny.xSpeed, spiny.ySpeed], [enemies.lakitus[0].x, 64, 0, -3])
  assert.equal(sprite(), undefined)
  advance()
  assert.deepEqual([spiny.x, spiny.y, sprite()?.y, sprite()?.spiny?.egg], [319, 61, 72, true])
  for (let tick = 3; tick <= 88; tick++) {
    advance()
    assert.equal(spiny.x, 319)
    assert.equal(spiny.state, 'egg')
    if (tick === 26) assert.equal(spiny.y, 26)
  }
  advance()
  assert.deepEqual([spiny.state, spiny.y, spiny.xSpeed, sprite()?.y, sprite()?.spiny?.egg],
    ['walking', 184, -8, 193, true])
  advance()
  assert.deepEqual([sprite()?.x, sprite()?.y, sprite()?.spiny?.egg], [238, 192, false])
})

test('staged Spiny uses the initialized heading and artwork phase across hatching and byte wrap', () => {
  for (const [spawn, hatch, direction, xAtHatch, xNext] of [
    [175, 7, Left_Dir, 318, 318],
    [176, 8, Right_Dir, 319, 320],
  ] as const) {
    const game = stagedStandingRetry({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x44, 0x80 | Lakitu, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    for (let phase = 171; phase < spawn - 1; phase++) game.step()
    attempt.scrollX = 65
    player.x = 140
    game.step()
    attempt.scrollX = 128
    game.step()
    const [spiny] = enemies.spinies
    assert.ok(spiny)
    const sprite = () => enemies.sprites.find(enemy => enemy.spiny)
    assert.deepEqual([game['frameCounter'], spiny.x, spiny.y, spiny.ySpeed], [spawn, 319, 64, -3])

    for (let age = 1; age <= 87; age++) {
      game.step()
      assert.deepEqual([spiny.state, spiny.x], ['egg', 319])
      if (age === 1) assert.deepEqual(sprite()?.spiny, { egg: true, alternate: true })
    }
    assert.equal(spiny.y, 185)
    game.step()
    assert.deepEqual([game['frameCounter'], spiny.state, spiny.movingDirection, spiny.x, spiny.y, spiny.xPositionFraction],
      [hatch, 'walking', direction, xAtHatch, 184, 0x80])
    assert.deepEqual([sprite()?.x, sprite()?.y, sprite()?.spiny], [191, 193, { egg: true, alternate: hatch === 7 }])

    game.step()
    assert.deepEqual([sprite()?.x, sprite()?.flipH, sprite()?.spiny, spiny.x, spiny.xPositionFraction],
      [xAtHatch - 128, direction === Left_Dir, { egg: false, alternate: false }, xNext, 0])
    const stagedWalker = sprite()
    const bank = () => attempt.enemySprites.find(draw => draw.spiny)
    const hatchDraw = bank()
    assert.ok(hatchDraw && stagedWalker)
    const hatchBank = hatch === 7 ? 0x48 : 0xa0
    assert.deepEqual([hatchDraw.spiny?.egg, enemies.spriteOamOffset(hatchDraw)], [true, hatchBank])
    assert.equal(enemies.normalSpriteOamY(hatchDraw), 185)
    game.step()
    const walker = bank()
    assert.equal(walker, stagedWalker)
    assert.ok(walker)
    assert.equal(enemies.spriteOamOffset(walker), hatch === 7 ? 0xa0 : 0xe8)
  }
})

test('Spiny throws wait for a free slot and still reload the cadence when Mario is too high', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x44, 0x91, 0xff), new BlockBuffer())
  const player = new MarioPlayer(260, 43)
  enemies.step(65, 0, player)
  for (let slot = 0; slot < 4; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 360 + slot * 16, y: 160 }), true)
  const advance = () => {
    player.x = enemies.lakitus[0].x - 60
    enemies.step(80, 0, player)
  }
  player.y = 44
  for (let tick = 0; tick < 3; tick++) advance()
  assert.equal(enemies.spinies.length, 0)
  enemies.clearPiranhaPlants()

  player.y = 43
  advance()
  assert.equal(enemies.spinies.length, 0)
  player.y = 44
  for (let tick = 0; tick < 127; tick++) {
    advance()
    assert.equal(enemies.spinies.length, 0)
  }
  advance()
  assert.equal(enemies.spinies.length, 1)
})

test('descending contact injures Mario instead of stomping an egg or a hatched Spiny', () => {
  for (const hatched of [false, true]) {
    const { enemies, player, spiny, advance } = spinyCombatFixture()
    if (hatched) for (let tick = 3; tick <= 90; tick++) advance()
    assert.equal(spiny.state, hatched ? 'walking' : 'egg')
    player.x = spiny.x
    player.y = spiny.y - 18
    player.state = PlayerState.Falling
    player.ySpeed = 2
    advance()
    assert.equal(player.form, 'small')
    assert.equal(player.takeSquareOneCue(), Sfx_PipeDown_Injury)
    assert.equal(spiny.state, hatched ? 'walking' : 'egg')
    assert.equal(enemies.score, 0)
  }
})

test('Star contact and fireballs defeat Spiny eggs once and use the inverted walker art', () => {
  for (const star of [false, true]) {
    const { enemies, player, spiny, advance } = spinyCombatFixture()
    const { x, y } = spiny
    const camera = star ? 80 : 83
    if (star) {
      player.startStarInvincibility()
      player.x = x - 4
      player.y = spiny.y - 18
      advance()
      assert.equal(player.form, 'big')
      assert.equal(enemies.sprites.find(sprite => sprite.spiny)?.spiny?.egg, true)
    } else {
      assert.equal(enemies.hitByFireball(x - 3, 70, camera, player.x), false)
      assert.equal(enemies.hitByFireball(x - 2, 70, camera, player.x), true)
      assert.deepEqual([spiny.x, spiny.y, spiny.xSpeed, spiny.ySpeed], [x, 59, 16, -3])
      assert.equal(enemies.hitByFireball(x - 2, 70, camera, player.x), false)
      enemies.step(camera, 0, player)
      assert.equal(enemies.sprites.find(sprite => sprite.spiny)?.flipV, true)
    }
    assert.equal(player.takeSquareOneCue(), Sfx_EnemySmack)
    assert.equal(spiny.state, 'defeated')
    assert.deepEqual(enemies.scorePopups, [{ x: x - camera, y: y - 11, scoreCode: 2 }])
    assert.equal(enemies.score, 0)
    for (let elapsed = 1; elapsed <= 6; elapsed++) {
      enemies.step(camera + 3, 0, player)
      const sprite = enemies.sprites.find(sprite => sprite.spiny)
      assert.equal(sprite?.flipV, true)
      assert.deepEqual(sprite?.spiny, { egg: false, alternate: false })
      assert.equal(enemies.scorePopups[0]?.x, x - camera)
      assert.equal(enemies.score, elapsed < 5 ? 0 : 200)
    }
    assert.equal(player.takeSquareOneCue(), undefined)
  }
})

test('a Spiny defeat score fills the egg and inverted walker bank without removing either body row', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x44, 0x80 | Lakitu, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  attempt.scrollX = 65
  player.x = 140
  game.step()
  attempt.scrollX = 100
  game.step()
  const [spiny] = enemies.spinies
  assert.ok(spiny)
  Object.assign(spiny, { x: 320, y: 96, xSpeed: 0, ySpeed: 0, yMoveForce: 0 })
  Object.assign(player, { x: 105, y: 102, ySpeed: 0, state: PlayerState.Jumping })
  game.step()
  Object.assign(player, { x: 316, y: 80, ySpeed: 2, state: PlayerState.Jumping })
  player.startStarInvincibility()
  assert.equal(game.step()?.squareOne, Sfx_EnemySmack)
  assert.deepEqual(attempt.enemyScoreSprites, [])

  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const [expectedBase, egg, flipV] of [[0xa0, true, undefined], [0xe8, false, true]] as const) {
    game.step()
    const body = attempt.enemySprites.find(draw => draw.spiny)
    assert.ok(body?.spiny)
    const { alternate } = body.spiny
    const [score] = attempt.enemyScoreSprites
    assert.deepEqual([enemies.spriteOamOffset(body), enemies.scorePopupOamOffset(score), body.spiny.egg, body.flipV],
      [expectedBase, expectedBase, egg, flipV])
    const bankY = enemies.normalSpriteOamY(body)
    assert.equal(bankY, body.y - 8)
    const entries = normalEnemyEntries(expectedBase, body.x, bankY, [expectedBase])
    assert.deepEqual(entries.map(({ oamOffset, y }) => [oamOffset - expectedBase, y]),
      [[8, body.y], [12, body.y], [16, body.y + 8], [20, body.y + 8]])
    const rows = new Set<number>()
    const canvas = { fillStyle: '', fillRect(_x: number, y: number) { rows.add((y - body.y) >> 3) } }
    const layers: SpriteLayer[] = []
    queueSpriteRows(layers, expectedBase, [expectedBase], mask => {
      renderSpiny(canvas, body.x, body.y, palettes, egg, alternate, body.flipH, flipV, mask)
    })
    paintSpriteLayers(layers)
    assert.deepEqual([...rows].sort(), [0, 1])
  }
  for (let tick = 7; tick <= 10; tick++) {
    game.step()
    assert.deepEqual([game.score, game.hudScore], [tick < 9 ? 0 : 200, tick < 10 ? 0 : 200])
  }
})

test('sliding shells defeat Spiny eggs in either slot order with one chain award', () => {
  for (const shellFirst of [false, true]) {
    const player = new MarioPlayer(260, 176)
    const enemies = new EnemySystem(Uint8Array.of(0x44, 0x91, 0x5b, 0, 0xff), flatGround(), 0,
      cue => player.queueSquareOneCue(cue))
    enemies.step(65, 0, player)
    enemies.step(80, 0, player)
    enemies.step(80, 0, player)
    const [spiny] = enemies.spinies
    const shell = enemies['slots'][1]
    assert.ok(typeof shell === 'object' && 'shellChain' in shell)
    shell.state = 'sliding'
    shell.x = spiny.x
    shell.y = spiny.y
    shell.xSpeed = 0x30
    if (!shellFirst) [enemies['slots'][1], enemies['slots'][2]] = [enemies['slots'][2], shell]
    enemies.step(100, 0, player)
    enemies.step(100, 0, player)
    assert.deepEqual([spiny.state, shell.shellChain, enemies.score], ['defeated', 1, 0])
    assert.equal(player.takeSquareOneCue(), Sfx_EnemySmack)
    for (let elapsed = 1; elapsed <= 7; elapsed++) enemies.step(100, 0, player)
    assert.equal(enemies.score, 500)
    assert.equal(player.takeSquareOneCue(), undefined)
  }
})

test('a bumped block stuns a walking Spiny for 100 points without defeating it', () => {
  const { blocks, player, enemies, spiny, advance } = spinyCombatFixture()
  for (let tick = 3; tick <= 90; tick++) advance()
  const x = spiny.x
  const column = (x + 8) >> 4
  blocks.setMetatile(column, 11, STRUCK_BLOCK_METATILE)
  advance()
  assert.deepEqual([spiny.state, spiny.y, spiny.xSpeed, blocks.getMetatile(column, 11), enemies.score],
    ['stunned', 179, 16, 0, 0])
  assert.deepEqual(enemies.scorePopups, [{ x: x - 80, y: 175, scoreCode: 1 }])
  assert.equal(player.takeSquareOneCue(), undefined)
  blocks.setMetatile(column, 11, 0x54)
  for (let elapsed = 1; elapsed <= 80 && spiny.state !== 'walking'; elapsed++) {
    advance()
    assert.equal(enemies.score, elapsed < 5 ? 0 : 100)
  }
  assert.equal(spiny.state, 'walking')
  assert.equal(enemies.score, 100)
})

test('staged Spiny recovers from a block stun using initialized parity without moving on the recovery tick', () => {
  for (const [hit, recovery, fraction, direction, xMoved, movedFraction] of [
    [173, 200, 0xa0, Right_Dir, 348, 0x20],
    [174, 201, 0x40, Left_Dir, 346, 0xc0],
  ] as const) {
    const game = stagedStandingRetry({
      ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x44, 0x80 | Lakitu, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const blocks = attempt['parser'].blockBuffer
    attempt.scrollX = 65
    player.x = 140
    game.step()
    attempt.scrollX = 128
    game.step()
    const [spiny] = enemies.spinies
    assert.ok(spiny)
    for (let phase = 173; phase < hit; phase++) game.step()
    Object.assign(spiny, {
      state: 'walking', x: 320, y: 184, xSpeed: -8, ySpeed: 0, xPositionFraction: fraction, yPositionFraction: 0, yMoveForce: 0,
    })
    blocks.setMetatile(20, 11, STRUCK_BLOCK_METATILE)
    assert.equal(game.step()?.squareOne, undefined)
    assert.deepEqual([spiny.state, spiny.x, spiny.y, blocks.getMetatile(20, 11)], ['stunned', 321, 179, 0])
    assert.deepEqual(enemies.scorePopups, [{ x: 192, y: 175, scoreCode: 1 }])
    blocks.setMetatile(20, 11, 0x54)

    for (let phase = hit + 1; phase < recovery; phase++) {
      game.step()
      assert.equal(spiny.state, 'stunned')
      assert.equal(game.score, phase >= hit + 5 ? 100 : 0)
    }
    game.step()
    assert.deepEqual([game['frameCounter'], spiny.state, spiny.movingDirection, spiny.x, spiny.y, spiny.xPositionFraction],
      [recovery, 'walking', direction, 347, 184, fraction])
    assert.equal(enemies.sprites.find(sprite => sprite.spiny)?.flipH, false)

    game.step()
    const sprite = enemies.sprites.find(sprite => sprite.spiny)
    assert.deepEqual([sprite?.x, sprite?.flipH, spiny.x, spiny.xPositionFraction, game.score],
      [219, direction === Left_Dir, xMoved, movedFraction, 100])
  }
})

test('Bloober accelerates and brakes every eight frames, then floats on the shared interval clock', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x87, 0xff), flatGround(), 1, undefined, 0)
  const player = new MarioPlayer(390, 176)
  enemies.step(50, 0, player)
  const [squid] = enemies.bloobers
  assert.deepEqual([squid.x, squid.y, squid.swimSpeed, enemies.sprites.length], [320, 136, 0, 0])
  let frame = 1
  for (const [target, state, sprite] of [
    [8, [321, 135, 1, 0, 0], ['extended', 139]],
    [16, [330, 126, 2, 1, 0], ['extended', 131]],
    [24, [345, 111, 1, 1, 0], ['extended', 115]],
    [32, [352, 104, 0, 2, 2], ['extended', 107]],
    [42, [352, 109, 0, 2, 2], ['extended', 111]],
    [43, [352, 109, 0, 2, 1], ['compact', 109]],
    [64, [352, 120, 0, 2, 0], ['extended', 122]],
  ] as const) {
    while (frame < target) {
      enemies.step(150, 0, player, true)
      frame++
    }
    assert.deepEqual([squid.x, squid.y, squid.swimSpeed, squid.swimPhase, squid.intervalTimer], state)
    assert.deepEqual([enemies.sprites[0]?.bloober, enemies.sprites[0]?.y], sprite)
  }
  player.y = 136
  enemies.step(150, 0, player, true)
  assert.equal(squid.swimPhase, 0)
  const pos = [squid.x, squid.y, squid.swimSpeed]
  player.growFromMushroom()
  for (let i = 0; i < 12; i++) enemies.step(150, 0, player)
  assert.deepEqual([squid.x, squid.y, squid.swimSpeed], pos)
  assert.equal(enemies.sprites[0]?.bloober, 'compact')
})

test('staged Bloober swim and drift use initialized phase without changing interval edges', () => {
  const base = resolveAreaData(0, 0)
  const game = stagedStandingRetry({ ...base, areaType: AreaType.Water, enemyData: Uint8Array.of(0x48, 0x80 | Bloober, 0xff) })
  const { attempt } = game
  const { enemies, player } = attempt
  attempt.scrollX = 65
  player.x = 140
  game.step()
  const [squid] = enemies.bloobers
  assert.ok(squid)
  attempt.scrollX = 100

  const checkpoints = new Map([
    [175, [136, 0, 0, 0]], [176, [135, 1, 0, 0]], [184, [126, 2, 1, 0]],
    [192, [111, 1, 1, 0]], [200, [104, 0, 2, 2]], [201, [104, 0, 2, 2]],
    [202, [105, 0, 2, 2]], [212, [110, 0, 2, 2]], [213, [110, 0, 2, 1]],
    [233, [120, 0, 2, 1]],
  ])
  for (let phase = 172; phase <= 233; phase++) {
    game.step()
    const expected = checkpoints.get(phase)
    if (expected) {
      assert.deepEqual([squid.y, squid.swimSpeed, squid.swimPhase, squid.intervalTimer], expected, `phase ${phase}`)
    }
  }
  player.y = 136
  game.step()
  assert.deepEqual([squid.y, squid.swimSpeed, squid.swimPhase, squid.intervalTimer], [120, 0, 0, 0])
  for (let phase = 235; phase < 240; phase++) game.step()
  assert.deepEqual([squid.y, squid.swimSpeed], [120, 0])
  game.step()
  assert.deepEqual([squid.y, squid.swimSpeed], [119, 1])
})

test('Bloober pursuit uses slot parity and the secondary hard-mode random mask', () => {
  for (const [oddSlot, hard, expectedX] of [[false, false, 330], [false, true, 310], [true, false, 330]] as const) {
    const blocks = flatGround()
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x87, 0xff), blocks, 1, undefined, 0, undefined, undefined, hard)
    if (oddSlot) enemies.spawnPiranhaPlant({ x: 360, y: 168 })
    const player = new MarioPlayer(390, 176)
    if (oddSlot) player.step(blocks, Right_Dir)
    enemies.step(50, 0)
    enemies.step(100, 0, player, true)
    assert.equal(enemies.bloobers[0].movingRight, true)
    player.x = 230
    for (let frame = 3; frame <= 16; frame++) enemies.step(100, 0, player, true)
    assert.equal(enemies.bloobers[0].x, expectedX)
  }
})

test('Bloober masks columns with offscreen tile origins in every pose', () => {
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const [extended, flipV, tiles] of [
    [false, false, [0xdc, 0xdf]], [true, false, [0xdc, 0xdd, 0xde]], [false, true, [0xdf, 0xdc]],
  ] as const) {
    for (const [x, columns] of [
      [-8, []], [-7, [1]], [0, [1]], [1, [0, 1]], [247, [0, 1]], [248, [0]], [255, [0]], [256, []],
    ] as const) {
      const pixels = new Set<number>()
      const canvas = {
        fillStyle: '',
        fillRect(px: number, y: number) {
          if (px >= 0 && px < 256) pixels.add(y * 256 + px)
        },
      }
      renderBloober(canvas, x, 100, palettes, extended, flipV)
      const expected = new Set<number>()
      for (const column of columns) {
        const origin = x + column * 8
        for (const [row, tile] of tiles.entries()) {
          const pattern = decodeTile(tile)
          const y = 100 + (row + (extended ? 0 : 1)) * 8
          for (let py = 0; py < 8; py++) {
            for (let px = 0; px < 8 && origin + px < 256; px++) {
              if (pattern[(flipV ? 7 - py : py) * 8 + (column === 1 ? 7 - px : px)]) {
                expected.add((y + py) * 256 + origin + px)
              }
            }
          }
        }
      }
      assert.deepEqual(pixels, expected, `relative X=${x}, extended=${extended}, inverted=${flipV}`)
    }
  }
})

test('Bloober keeps visible rows at the vertical edges without clipping negative tile origins into view', () => {
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const [y, timer, frozen, rows, admittedOrigins] of [
    [-8, 2, false, [], []],
    [-7, 2, false, [[0xdd, 4], [0xde, 12]], [4, 12]],
    [-4, 2, false, [[0xdd, 7], [0xde, 15]], [7, 15]],
    [-3, 2, false, [[0xdc, 0], [0xdd, 8], [0xde, 16]], [0, 8, 16]],
    [-7, 1, false, [[0xdc, 1], [0xdf, 9]], [1, 9]],
    [-7, 2, true, [[0xdc, 4], [0xdf, 12]], [4, 12]],
    [220, 2, false, [[0xdc, 223], [0xdd, 231], [0xde, 239]], [223, 231, 239]],
    [224, 2, true, [[0xdc, 235]], [227, 235]],
    [232, 2, false, [[0xdc, 235]], [235]],
    [236, 2, true, [], [239]],
    [237, 2, false, [], []],
    [240, 2, false, [], []],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x87, 0xff), new BlockBuffer())
    const player = new MarioPlayer(150, 176)
    if (frozen) player.growFromMushroom()
    enemies.step(50, 0)
    const [squid] = enemies.bloobers
    assert.ok(squid)
    Object.assign(squid, { y, intervalTimer: timer })
    enemies.step(100, 0, player, false, !frozen, 50, false, 0, 2, Uint8Array.of(0x90))
    const entries = enemies.sprites.flatMap(sprite => {
      const bankY = enemies.normalSpriteOamY(sprite)
      const offset = enemies.spriteOamOffset(sprite)
      assert.ok(bankY !== undefined && offset !== undefined)
      return normalEnemyEntries(offset, sprite.x, bankY, [])
    })
    assert.deepEqual(entries.map(entry => entry.y), admittedOrigins.flatMap(y => [y, y]), `bank rows at Y=${y}`)

    const pixels = new Set<number>()
    const canvas = {
      fillStyle: '',
      fillRect(x: number, py: number) {
        if (py >= 0 && py < 240) pixels.add(py * 256 + x)
      },
    }
    for (const sprite of enemies.sprites) {
      renderBloober(canvas, sprite.x, sprite.y, palettes, sprite.bloober === 'extended', sprite.flipV)
    }
    const expected = new Set<number>()
    for (const [tile, origin] of rows) {
      const pattern = decodeTile(tile)
      for (let py = 0; py < 8 && origin + py < 240; py++) {
        for (let px = 0; px < 8; px++) {
          if (!pattern[py * 8 + px]) continue
          expected.add((origin + py) * 256 + 220 + px)
          expected.add((origin + py) * 256 + 235 - px)
        }
      }
    }
    assert.deepEqual(pixels, expected, `Y=${y}, timer=${timer}, frozen=${frozen}`)
  }
})

test('Bloober contact uses the clipped box and offscreen mask rather than its visible sprite rows', () => {
  for (const [x, y, playerX, playerY, contact] of [
    [220, -13, 220, 0, false],
    [220, -12, 220, 0, true],
    [-8, 136, 0, 118, false],
    [-7, 136, 0, 118, true],
    [255, 136, 242, 118, true],
    [256, 136, 242, 118, false],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x87, 0xff), new BlockBuffer(), 0, undefined, AreaType.Water)
    const player = new MarioPlayer(100 + playerX, playerY, 'big')
    enemies.step(50, 0)
    const [squid] = enemies.bloobers
    assert.ok(squid)
    Object.assign(squid, { x: 100 + x, y, intervalTimer: 2 })

    enemies.step(100, 0, player)

    assert.equal(player.isInjuryRecovering, contact, `X=${x}, Y=${y}`)
    assert.equal(squid.defeated, false)
    if (y < 0) assert.deepEqual(enemies.sprites, [])
    if (x === 255) assert.equal(enemies.sprites[0]?.x, 255)
    if (x === 256) assert.deepEqual(enemies.sprites, [])
  }
})

test("fireballs test both ends of Bloober's saved Y box at the byte seam", () => {
  for (const [enemyY, shotY, offsetX, hits] of [
    [235, 0, 0, false], [235, -7, 0, true],
    [236, 0, 0, true], [236, 1, 0, false],
    [239, 3, 0, true], [239, 4, 0, false], [239, 3, 14, false],
    [240, -7, 0, false],
    [-15, 5, 0, true], [-15, 6, 0, false], [-14, -7, 0, true],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x87, 0xff), new BlockBuffer(), 0, undefined, AreaType.Water)
    enemies.step(50, 0)
    const [squid] = enemies.bloobers
    assert.ok(squid)
    Object.assign(squid, { y: enemyY })
    enemies.step(100, 0)
    Object.assign(squid, { y: 80 })

    assert.equal(enemies.hitByFireball(323 + offsetX, shotY, 103, 250), hits,
      `enemy Y=${enemyY}, fireball Y=${shotY}, X offset=${offsetX}`)
    assert.equal(squid.defeated, hits)
  }
})

test('Bloober uses box 9 and credits Star and fireball defeats after the popup delay', () => {
  for (const hit of ['contact', 'star', 'fireball'] as const) {
    const cues: number[] = []
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x87, 0xff), flatGround(), 1, cue => cues.push(cue), AreaType.Water)
    enemies.step(50, 0)
    const player = new MarioPlayer(320, 118)
    player.ySpeed = 2
    const fireball = hit === 'fireball'
    const camera = fireball ? 103 : 100
    if (hit === 'star') player.startStarInvincibility()
    enemies.step(100, 0, fireball ? undefined : player)
    const [squid] = enemies.bloobers
    assert.equal(player.isDying, hit === 'contact')
    assert.equal(enemies.sprites[0]?.flipV, undefined)
    if (hit === 'contact') {
      assert.equal(squid.defeated, false) // Descending Mario cannot stomp underwater.
      assert.equal(enemies.score, 0)
      assert.deepEqual(enemies.scorePopups, [])
      continue
    }
    if (fireball) {
      assert.equal(enemies.hitByFireball(318, 141, camera, 260), false)
      assert.equal(enemies.hitByFireball(318, 142, camera, 260), true)
      assert.equal(enemies.hitByFireball(318, 142, camera, 260), false)
      enemies.step(camera, 0)
      assert.deepEqual(enemies.sprites[0], { x: 217, y: 137, flipH: false, flipV: true, bloober: 'compact' })
    }
    assert.deepEqual([squid.defeated, squid.x, squid.y, squid.ySpeed, squid.yMoveForce, player.ySpeed],
      [true, 320, 133, -1, 0x0f, 2])
    assert.deepEqual(cues, [Sfx_EnemySmack])
    assert.deepEqual(enemies.scorePopups, [{ x: 320 - camera, y: 125, scoreCode: 2 }])
    assert.equal(enemies.score, 0)
    for (let elapsed = 1; elapsed <= 6; elapsed++) {
      enemies.step(camera + 3, 0)
      assert.equal(squid.x, 320)
      assert.equal(enemies.sprites[0]?.flipV, true)
      assert.equal(enemies.scorePopups[0]?.x, 320 - camera)
      assert.equal(enemies.score, elapsed < 5 ? 0 : 200)
    }
  }
})

test('Bloober resets its swim direction but keeps the slot fractions through swimming and defeat', () => {
  for (const retained of [false, true]) {
    const enemies = new EnemySystem(Uint8Array.of(0x46, 0x80 | RedParatroopa, 0x68, Bloober, 0xff),
      flatGround(), 1, undefined, AreaType.Water)
    const player = new MarioPlayer(359, 176)
    enemies.step(20, 0, player)
    const [previous] = enemies.redParatroopas
    assert.ok(previous && enemies['slots'][0] === previous)
    const xFraction = retained ? 0xc0 : 0
    const yFraction = retained ? 0xff : 0
    Object.assign(previous, { movingDirection: Right_Dir, xPositionFraction: xFraction, yPositionFraction: yFraction,
      xSpeed: 16, ySpeed: -2, yMoveForce: 48 })
    enemies['eraseSlot'](0)
    enemies['randomBits'].fill(0xff) // Keep the turn gate closed through the first stroking phase.
    enemies.step(90, 0, player)
    const [squid] = enemies.bloobers
    assert.ok(squid && enemies['slots'][0] === squid)
    assert.deepEqual([squid.x, squid.y, squid.movingRight, squid.swimSpeed, squid.ySpeed, squid.yMoveForce], [352, 136, false, 0, 0, 0])
    assert.equal(enemies.sprites.length, 0)

    for (let frame = 3; frame <= 8; frame++) enemies.step(120, 0, player)
    assert.ok((enemies['randomBits'][1] & 0x3f) !== 0)
    assert.deepEqual([squid.x, squid.y, squid.xPositionFraction, squid.yPositionFraction, squid.yMoveForce],
      [351, 135, xFraction, yFraction, 1])

    assert.equal(enemies.hitByFireball(349, 150, 120, player.x), true)
    enemies.step(120, 0, player)
    const yAfterGravity = retained ? 133 : 132
    assert.deepEqual([squid.x, squid.y, squid.yPositionFraction, squid.yMoveForce], [351, yAfterGravity, retained ? 0 : 1, 16])
    const drawY = () => enemies.sprites.find(sprite => sprite.bloober)?.y
    assert.equal(drawY(), 136, 'the first defeated draw precedes gravity')
    enemies.step(120, 0, player)
    assert.equal(drawY(), yAfterGravity + 3)
    enemies['eraseSlot'](0)
    assert.equal(enemies['retiredEnemyMotion'][0]?.xPositionFraction, xFraction)
  }
})

test('a queued fish inherits retired Bloober swim bytes or the speeds written by its defeat', () => {
  for (const path of ['swim', 'odd-slot swim', 'fireball', 'stomp'] as const) {
    const oddSlot = path === 'odd-slot swim'
    const slot = Number(oddSlot)
    const enemies = new EnemySystem(Uint8Array.of(0x46, 0x80 | RedParatroopa, 0x68, Bloober, 0xff),
      flatGround(), 1, undefined, path === 'stomp' ? AreaType.Ground : AreaType.Water)
    if (oddSlot) assert.ok(enemies.spawnPiranhaPlant({ x: 400, y: 160 }))
    const player = new MarioPlayer(200, 176)
    enemies.step(20, 0, player)
    const [previous] = enemies.redParatroopas
    assert.ok(previous && enemies['slots'][slot] === previous)
    Object.assign(previous, { xPositionFraction: 0xff, yPositionFraction: 0xc0 })
    enemies['eraseSlot'](slot)
    enemies['randomBits'].fill(0) // Let each stroke's direction check run.
    enemies.step(90, 0, player)
    const [squid] = enemies.bloobers
    assert.ok(squid && enemies['slots'][slot] === squid)
    for (let frame = 3; frame <= 16; frame++) enemies.step(120, 0, player)
    assert.deepEqual([squid.x, squid.y, squid.swimSpeed, squid.swimPhase], [342, 126, 2, 1])

    if (path === 'fireball') {
      assert.equal(enemies.hitByFireball(342, 142, 120, player.x), true)
    } else if (path === 'stomp') {
      enemies.step(120, 0, player)
      Object.assign(player, { x: squid.x - 5, y: squid.y - 12, ySpeed: 2 })
      enemies.step(120, 0, player)
      assert.equal(squid.defeated, true)
    }
    const [x, y] = [squid.x, squid.y]
    enemies['eraseSlot'](slot)
    Object.assign(player, { x: 200, y: 176, ySpeed: 0 })
    enemies['frenzyTimer'] = 3
    enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
    enemies.step(120, 0, player)
    const [fish] = enemies.flyingCheepCheeps
    assert.ok(fish && enemies['slots'][slot] === fish)
    const motion = path === 'fireball' ? [16, -1, 2, Right_Dir] : path === 'stomp' ? [0, 0, 15, Left_Dir]
      : [2, 1, 2, oddSlot ? 0 : Left_Dir]
    assert.deepEqual([fish.xSpeed, fish.ySpeed, fish.yMoveForce, fish.retainedDirection], motion, path)
    assert.deepEqual([fish.x, fish.y, fish.xPositionFraction, fish.yPositionFraction], [x, y + 8, 0xff, 0xc0])
    enemies.step(120, 0, player)
    const draw = enemies.sprites.find(sprite => sprite.fishFrame !== undefined)
    assert.deepEqual([draw?.x, draw?.y, draw?.flipH], [x - 120, y + 16, motion[3] === Left_Dir])
  }
})

test('rising Bloober contact uses strict height on land, then the remaining stomp timer', () => {
  for (const [areaType, y, timer, stomped] of [
    [AreaType.Ground, 123, 0, true], [AreaType.Ground, 124, 0, false],
    [AreaType.Ground, 124, 1, false], [AreaType.Ground, 124, 2, true],
    [AreaType.Water, 123, 2, false],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x87, 0xff), flatGround(), 0, undefined, areaType)
    const player = new MarioPlayer(320, y)
    player.ySpeed = -1
    enemies.step(50, 0)
    enemies['stompTimer'] = timer

    enemies.step(100, 0, player)

    assert.equal(player.isDying, !stomped, `area=${areaType}, Y=${y}, timer=${timer}`)
    assert.equal(enemies.bloobers[0].defeated, stomped)
    assert.equal(player.takeSquareOneCue(), stomped ? Sfx_EnemyStomp : undefined)
    assert.equal(enemies.scorePopups[0]?.scoreCode, stomped ? 6 : undefined)
  }
})

test('a land Bloober stomp anchors its popup before the stun and delays the 1000-point award', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x87, 0xff), flatGround())
  const player = new MarioPlayer(320, 118)
  player.ySpeed = 2
  enemies.step(50, 0)
  const [squid] = enemies.bloobers
  assert.ok(squid)
  Object.assign(squid, { intervalTimer: 1, ySpeed: 1, yMoveForce: 2, yPositionFraction: 0xa0 })

  enemies.step(100, 0, player)

  assert.deepEqual([squid.defeated, squid.x, squid.y, squid.ySpeed, squid.yMoveForce, squid.yPositionFraction],
    [true, 320, 134, 0, 0x0f, 0xa0])
  assert.equal(enemies.sprites[0]?.flipV, undefined)
  assert.deepEqual([player.ySpeed, player.takeSquareOneCue(), player.stompChain], [-3, Sfx_EnemyStomp, 0])
  assert.deepEqual(enemies.scorePopups, [{ x: 220, y: 127, scoreCode: 6 }])
  assert.equal(enemies.score, 0)
  for (let elapsed = 1; elapsed <= 6; elapsed++) {
    enemies.step(103, 0)
    assert.equal(enemies.sprites[0]?.flipV, true)
    assert.equal(squid.x, 320)
    assert.deepEqual(enemies.scorePopups, [{ x: 220, y: 127 - elapsed, scoreCode: 6 }])
    assert.equal(enemies.score, elapsed < 5 ? 0 : 1000)
  }
})

test('staged Bloober contact uses the even initialized frame without changing height checks or awards', () => {
  for (const [water, y, speed, cue, value] of [
    [false, 125, -1, Sfx_EnemyStomp, 1000],
    [false, 126, -1, Sfx_PipeDown_Injury, 0],
    [true, 126, 2, Sfx_EnemySmack, 200],
  ] as const) {
    const base = resolveAreaData(0, 0)
    const game = stagedStandingRetry({
      ...base,
      areaType: water ? AreaType.Water : AreaType.Ground,
      header: { ...base.header, terrainControl: 0 },
      objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x48, 0x80 | Bloober, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    attempt.scrollX = 65
    player.x = 140
    game.step()
    const [squid] = enemies.bloobers
    assert.ok(squid)
    attempt.scrollX = 100
    game.step()
    Object.assign(squid, { intervalTimer: 1 })
    Object.assign(player, {
      x: 316, y, ySpeed: speed, yMoveForce: 0, yPositionFraction: 0,
      big: value === 0, status: value === 0 ? 'big' : 'small', state: PlayerState.Jumping,
    })
    if (water) player.startStarInvincibility()

    assert.equal(game.step()?.squareOne, undefined)
    assert.ok(squid.collisionBox && player.overlapsBox(squid.collisionBox))
    assert.deepEqual([squid.defeated, player.isInjuryRecovering, player.isDying], [false, false, false])
    assert.equal(game.step()?.squareOne, cue)
    assert.deepEqual([squid.defeated, player.isInjuryRecovering], [value !== 0, value === 0])
    assert.equal(player.y, y + speed * 2)
    assert.deepEqual(enemies.scorePopups, value === 0 ? [] : [
      { x: 220, y: water ? 125 : 127, scoreCode: water ? 2 : 6 },
    ])

    for (let phase = 175; phase <= 180; phase++) {
      game.step()
      assert.deepEqual([game.score, game.hudScore], [phase >= 179 ? value : 0, phase === 180 ? value : 0])
    }
  }
})

test('a Bloober score replaces the extended head pair but keeps both inverted compact rows', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, areaType: AreaType.Water, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0x80 | Bloober, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  attempt.scrollX = 65
  player.x = 140
  game.step()
  attempt.scrollX = 100
  Object.assign(player, { x: 316, y: 126, ySpeed: 2, state: PlayerState.Jumping })
  player.startStarInvincibility()
  assert.equal(game.step()?.squareOne, Sfx_EnemySmack)
  assert.deepEqual(attempt.enemyScoreSprites, [])

  for (const [offset, pose, flipped] of [[0xd0, 'extended', undefined], [0x30, 'compact', true]] as const) {
    game.step()
    const [body] = attempt.enemySprites
    const [score] = attempt.enemyScoreSprites
    assert.deepEqual([enemies.spriteOamOffset(body), enemies.scorePopupOamOffset(score), body.bloober, body.flipV],
      [offset, offset, pose, flipped])
    assert.equal(enemies.normalSpriteOamY(body), body.y)
    const rows = new Set<number>()
    const canvas = { fillStyle: '', fillRect(_x: number, y: number) { rows.add((y - body.y) >> 3) } }
    const palettes = resolvePalettes(WaterPaletteData, 0x22)
    const layers: SpriteLayer[] = []
    queueSpriteRows(layers, offset, [offset], mask => {
      renderBloober(canvas, body.x, body.y, palettes, pose === 'extended', flipped, mask)
    })
    paintSpriteLayers(layers)
    assert.deepEqual([...rows].sort(), [1, 2])
  }
  for (let tick = 5; tick <= 8; tick++) {
    game.step()
    assert.deepEqual([game.score, game.hudScore], [tick < 7 ? 0 : 200, tick < 8 ? 0 : 200])
  }
})

test('a submerged Cheep Cheep injures descending Mario instead of accepting a stomp', () => {
  for (const star of [false, true]) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x8a, 0xff), flatGround(), 1, undefined, 0)
    enemies.step(50, 0)
    const player = new MarioPlayer(320, 132)
    player.ySpeed = 2
    if (star) player.startStarInvincibility()
    enemies.step(100, 0, player)
    const [fish] = enemies.swimmingCheepCheeps
    assert.equal(player.isDying, !star)
    assert.equal(fish.defeated, star)
    assert.equal(enemies.score, 0)
    if (star) {
      assert.deepEqual([fish.x, fish.y, fish.ySpeed, fish.yMoveForce, player.ySpeed], [320, 133, -1, 0x88 + 0x0f, 2])
      assert.equal(enemies.sprites[0].flipV, undefined)
      assert.deepEqual(enemies.scorePopups, [{ x: 220, y: 125, scoreCode: 2 }])
      for (let elapsed = 1; elapsed <= 6; elapsed++) {
        enemies.step(100, 0)
        assert.equal(enemies.sprites[0]?.flipV, true)
        assert.equal(enemies.sprites[0]?.greyFish, true)
        assert.equal(enemies.score, elapsed < 5 ? 0 : 200)
      }
    }
  }
})

test('staged Cheep Cheep contact uses even initialized frames for land stomps and water injury', () => {
  for (const water of [false, true]) {
    const base = resolveAreaData(0, 0)
    const game = stagedStandingRetry({
      ...base,
      areaType: water ? AreaType.Water : AreaType.Ground,
      header: { ...base.header, terrainControl: 0 },
      objectData: Uint8Array.of(0xfd),
      enemyData: water ? Uint8Array.of(0x48, 0x80 | GreyCheepCheep, 0xff) : Uint8Array.of(0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    attempt.scrollX = 65
    player.x = 140
    if (!water) enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
    game.step()
    const [fish] = water ? enemies.swimmingCheepCheeps : enemies.flyingCheepCheeps
    assert.ok(fish)
    attempt.scrollX = 100
    if (!water) enemies.queueAreaFrenzy(Stop_Frenzy)
    game.step()
    if (!water) {
      Object.assign(fish, { x: 320, y: 136, xSpeed: 0x10, ySpeed: -1, xPositionFraction: 0, yPositionFraction: 0, yMoveForce: 0 })
    }
    Object.assign(player, {
      x: 316, y: 126, ySpeed: 2, yPositionFraction: 0, yMoveForce: 0,
      big: water, status: water ? 'big' : 'small', state: PlayerState.Jumping,
    })

    assert.equal(game.step()?.squareOne, undefined)
    assert.ok(fish.collisionBox && player.overlapsBox(fish.collisionBox))
    assert.deepEqual([fish.defeated, player.isInjuryRecovering, enemies.scorePopups.length], [false, false, 0])
    assert.equal(game.step()?.squareOne, water ? Sfx_PipeDown_Injury : Sfx_EnemyStomp)
    assert.deepEqual([fish.defeated, player.isInjuryRecovering], [!water, water])
    if (water) {
      assert.deepEqual([enemies.scorePopups.length, game.score], [0, 0])
    } else {
      assert.deepEqual([fish.x, fish.y, player.ySpeed, enemies.sprites[0].flipV], [321, 133, -3, undefined])
      assert.deepEqual(enemies.scorePopups, [{ x: 221, y: 126, scoreCode: 2 }])
      for (let phase = 175; phase <= 180; phase++) {
        game.step()
        if (phase === 175) {
          assert.equal(enemies.spriteOamOffset(attempt.enemySprites[0]), 0x88)
          assert.equal(enemies.scorePopupOamOffset(attempt.enemyScoreSprites[0]), 0x58)
          const body = attempt.enemySprites[0]
          const bankY = enemies.normalSpriteOamY(body)
          assert.equal(bankY, body.y - 8)
          assert.deepEqual(normalEnemyEntries(0x88, body.x, bankY, []).map(entry => entry.y),
            [bankY, bankY, body.y, body.y, body.y + 8, body.y + 8])
        }
        assert.deepEqual([game.score, game.hudScore], [phase >= 179 ? 200 : 0, phase === 180 ? 200 : 0])
      }
    }
  }
})

test('a swimming Cheep Cheep score uses the blank top pair without replacing either fish row', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, areaType: AreaType.Water, objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x48, 0x80 | GreyCheepCheep, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  attempt.scrollX = 65
  player.x = 140
  game.step()
  attempt.scrollX = 100
  Object.assign(player, { x: 316, y: 126, ySpeed: 2, state: PlayerState.Jumping })
  player.startStarInvincibility()
  assert.equal(game.step()?.squareOne, Sfx_EnemySmack)
  assert.deepEqual(attempt.enemyScoreSprites, [])
  game.step()
  const [body] = attempt.enemySprites
  const [score] = attempt.enemyScoreSprites
  const offset = enemies.spriteOamOffset(body)
  assert.deepEqual([offset, enemies.scorePopupOamOffset(score)], [0xd0, 0xd0])
  const bankY = enemies.normalSpriteOamY(body)
  assert.equal(bankY, body.y - 8)
  assert.deepEqual(normalEnemyEntries(0xd0, body.x, bankY, [0xd0]).map(entry => entry.y),
    [body.y, body.y, body.y + 8, body.y + 8])
  assert.ok(body.fishFrame !== undefined)
  const frame = body.fishFrame
  const rows = new Set<number>()
  const canvas = { fillStyle: '', fillRect(_x: number, y: number) { rows.add((y - body.y) >> 3) } }
  const palettes = resolvePalettes(WaterPaletteData, 0x22)
  const layers: SpriteLayer[] = []
  assert.ok(offset !== undefined)
  queueSpriteRows(layers, offset, [offset], mask => {
    renderCheepCheep(canvas, body.x, body.y, palettes, frame, body.flipH, body.flipV, body.greyFish, mask)
  })
  paintSpriteLayers(layers)
  assert.deepEqual([...rows].sort(), [0, 1])
  for (let tick = 4; tick <= 8; tick++) {
    game.step()
    assert.deepEqual([game.score, game.hudScore], [tick < 7 ? 0 : 200, tick < 8 ? 0 : 200])
  }
})

test('swimming and flying Cheep Cheeps retain their blank pair below the artwork cutoff', () => {
  const base = resolveAreaData(0, 0)
  for (const water of [true, false]) {
    const game = new WorldOneGame({
      ...base, areaType: water ? AreaType.Water : AreaType.Ground, objectData: Uint8Array.of(0xfd),
      enemyData: water ? Uint8Array.of(0x48, 0x80 | GreyCheepCheep, 0xff) : Uint8Array.of(0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    attempt.scrollX = 65
    player.x = 105
    if (!water) enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
    game.step()
    const [fish] = water ? enemies.swimmingCheepCheeps : enemies.flyingCheepCheeps
    assert.ok(fish)
    if (!water) enemies.queueAreaFrenzy(Stop_Frenzy)
    const x = water ? 255 : 220
    Object.assign(fish, { x: attempt.scrollX + x, y: 236, xSpeed: 0, ySpeed: 0 })
    game.step()
    game.step()
    const body = attempt.enemySprites.find(draw => draw.fishFrame !== undefined)
    assert.ok(body?.fishFrame !== undefined)
    const offset = enemies.spriteOamOffset(body)
    const bankY = enemies.normalSpriteOamY(body)
    assert.ok(offset !== undefined && bankY !== undefined)
    assert.equal(body.x, x)
    const entries = normalEnemyEntries(offset, body.x, bankY, [])
    assert.deepEqual(entries, (water ? [offset] : [offset, offset + 4]).map(oamOffset => ({ oamOffset, y: 236 })))
    const canvas = { fillStyle: '', fillRect() { assert.fail('The blank-only draw painted artwork') } }
    renderCheepCheep(canvas, body.x, body.y, resolvePalettes(WaterPaletteData, 0x22), body.fishFrame, body.flipH)
  }
})

test('staged Cheep Cheep artwork uses initialized bit 3 and holds the base pose when frozen', () => {
  for (const id of [GreyCheepCheep, RedCheepCheep, FlyCheepCheepFrenzy]) {
    const flying = id === FlyCheepCheepFrenzy
    const base = resolveAreaData(0, 0)
    const game = stagedStandingRetry({
      ...base,
      areaType: flying ? AreaType.Ground : AreaType.Water,
      header: { ...base.header, terrainControl: 0 },
      objectData: Uint8Array.of(0xfd),
      enemyData: flying ? Uint8Array.of(0xff) : Uint8Array.of(0x48, 0x80 | id, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    attempt.scrollX = 65
    player.x = 140
    if (flying) enemies.queueAreaFrenzy(id)
    game.step()
    const [fish] = flying ? enemies.flyingCheepCheeps : enemies.swimmingCheepCheeps
    assert.ok(fish)
    attempt.scrollX = 100
    if (flying) {
      enemies.queueAreaFrenzy(Stop_Frenzy)
      Object.assign(fish, { x: 320, y: 136, xSpeed: 0x10, ySpeed: -1 })
    }
    const draw = () => enemies.sprites.map(sprite => [sprite.x, sprite.y, sprite.fishFrame, !!sprite.greyFish])
    game.step()
    assert.deepEqual(draw(), [[220, 144, 0, id === GreyCheepCheep]])

    for (let phase = 173; phase <= 175; phase++) game.step()
    const { x, y } = fish
    game.step()
    assert.deepEqual(draw(), [[x - 100, y + 8, 1, id === GreyCheepCheep]])
    assert.notEqual(fish.x, x)

    const frozenPosition = [fish.x, fish.y]
    player.growFromMushroom()
    game.step()
    assert.deepEqual(draw(), [[frozenPosition[0] - 100, frozenPosition[1] + 8, 0, id === GreyCheepCheep]])
    assert.deepEqual([fish.x, fish.y], frozenPosition)
  }
})

test('secondary mode shortens the shimmy before left pursuit, and a freeze holds both jump timers', () => {
  const blocks = flatGround()
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x85, 0xff), blocks, 0,
    undefined, undefined, undefined, undefined, true)
  const player = new MarioPlayer(300, 176)
  enemies.step(97, 0, player)
  const [bro] = enemies.hammerBros
  assert.equal(bro.intervalTimer, 0x50)
  for (let tick = 1; tick <= 0x4f; tick++) enemies.step(128, 0, player, false, true, 172, true)
  assert.equal(bro.intervalTimer, 1)
  assert.equal(bro.xSpeed, -4)
  player.growFromMushroom()
  const before = [bro.x, bro.y, bro.frameTimer, bro.jumpTimer]
  for (let i = 0; i < 22; i++) enemies.step(128, 0, player)
  assert.deepEqual([bro.x, bro.y, bro.frameTimer, bro.jumpTimer, bro.intervalTimer], [...before, 1])
  const active = new MarioPlayer(300, 176)
  enemies.step(128, 0, active, false, true, 172, true)
  assert.deepEqual([bro.intervalTimer, bro.xSpeed, bro.movingDirection], [0, -8, Left_Dir])
})

test('Hammer Bro checks wrapped floor bytes at Y $06 and $07 without consuming a struck-block marker', () => {
  for (const [x, y, tile, expected] of [
    [96, 5, STRUCK_BLOCK_METATILE, [5, 0, 0x74, 0xa0, false]],
    [96, 6, STRUCK_BLOCK_METATILE, [1, -4, 0xb1, 0x14, true]],
    [96, 7, STRUCK_BLOCK_METATILE, [2, -4, 0xb1, 0x14, true]],
    [96, 6, 0x54, [8, 0, 0, 0xa0, false]],
    [352, 6, STRUCK_BLOCK_METATILE, [7, 0, 0xb1, 0x14, false]],
  ] as const) {
    const blocks = new BlockBuffer()
    const cues: number[] = []
    const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x85, 0xff), blocks, 0, cue => cues.push(cue))
    enemies.step(97, 0)
    const [bro] = enemies.hammerBros
    assert.ok(bro)
    blocks.setMetatile(22, 2, tile)
    Object.assign(bro, { x, y, jumpTimer: 8, yMoveForce: 0x74, yPositionFraction: 0xa0 })

    enemies.step(x === 96 ? 0 : 128, 0)

    assert.deepEqual([bro.y, bro.ySpeed, bro.yMoveForce, bro.yPositionFraction, bro.defeated],
      expected, `X=${x}, Y=${y}, tile=${tile}`)
    assert.equal(blocks.getMetatile(22, 2), tile)
    assert.deepEqual(cues, bro.defeated ? [Sfx_EnemySmack] : [])
    assert.equal(enemies.scorePopups[0]?.scoreCode, bro.defeated ? 6 : undefined)
  }
})

test('Hammer Bro awards 1000 at the popup credit tick for each direct defeat path', () => {
  for (const method of ['stomp', 'star', 'fireball', 'block'] as const) {
    const blocks = flatGround()
    const cues: number[] = []
    const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x85, 0xff), blocks, 0, cue => cues.push(cue))
    const player = new MarioPlayer(method === 'block' ? 320 : 352, 156)
    player.ySpeed = 2
    if (method === 'star') player.startStarInvincibility()
    enemies.step(97, 0)
    if (method === 'block') blocks.setMetatile(22, 11, STRUCK_BLOCK_METATILE)
    enemies.step(128, 0, method === 'fireball' ? undefined : player)
    const [bro] = enemies.hammerBros
    const fireball = method === 'fireball'
    const camera = fireball ? 131 : 128
    if (fireball) {
      assert.equal(enemies.hitByFireball(350, 180, camera, 320), false)
      assert.equal(enemies.hitByFireball(351, 180, camera, 320), true)
      enemies.step(camera, 0)
      assert.equal(enemies.sprites[0].hammerBro, 'defeated')
    } else {
      assert.equal(enemies.sprites[0].hammerBro, 'walk2')
    }
    if (method === 'stomp') {
      assert.equal(player.ySpeed, -3)
      assert.equal(player.takeSquareOneCue(), Sfx_EnemyStomp)
    } else assert.equal(player.ySpeed, 2)
    assert.equal(bro.defeated, true)
    assert.equal(bro.ySpeed, method === 'stomp' ? 0 : method === 'block' ? -4 : -3)
    assert.deepEqual(cues, method === 'stomp' ? [] : [Sfx_EnemySmack])
    if (method === 'block') assert.equal(blocks.getMetatile(22, 11), STRUCK_BLOCK_METATILE)
    assert.deepEqual(enemies.scorePopups, [{ x: fireball ? 221 : 224, y: fireball ? 167 : method === 'stomp' ? 175 : 173, scoreCode: 6 }])
    assert.equal(enemies.score, 0)
    for (let elapsed = 1; elapsed <= 6; elapsed++) {
      enemies.step(camera, 0)
      assert.equal(enemies.sprites[0]?.hammerBro, 'defeated')
      assert.equal(enemies.score, elapsed < 5 ? 0 : 1000)
    }
    assert.equal(enemies.hitByFireball(352, 180, camera, 320), false)
  }
})

test('staged Hammer Bro artwork uses the initialized phase without changing wind-up or shimmy', () => {
  const game = stagedStandingRetry({
    ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x6b, 0x80 | HammerBro, 0xff),
  })
  const { attempt } = game
  const { enemies, player, blockObjects: { miscObjects } } = attempt
  attempt.scrollX = 97
  player.x = 300
  game.step()
  const [bro] = enemies.hammerBros
  assert.ok(bro)
  attempt.scrollX = 128

  game.step()
  assert.deepEqual([enemies.sprites[0].hammerBro, enemies.sprites[0].y, bro.y, miscObjects.hammers.length],
    ['walk1', 184, 178, 0])
  game.step()
  assert.deepEqual([enemies.sprites[0].hammerBro, bro.throwingHammer, miscObjects.hammers[0]?.y],
    ['walk1', true, 162])
  game.step()
  assert.equal(enemies.sprites[0].hammerBro, 'throw1')
  game.step()
  game.step()
  assert.deepEqual([enemies.sprites[0].hammerBro, enemies.sprites[0].y, bro.xSpeed, bro.y, miscObjects.hammers[0]?.y],
    ['throw2', 161, 4, 156, 146])

  const position = [bro.x, bro.y]
  player.growFromMushroom()
  game.step()
  assert.equal(enemies.sprites[0].hammerBro, 'throw1')
  assert.deepEqual([bro.x, bro.y], position)
  assert.deepEqual(miscObjects.hammers, [{ x: bro.x + 2, y: 146, pose: 0, oamOffset: 0x30 }])
})

test('staged Hammer Bro shimmy reverses on initialized bit 6 without changing facing or pursuit', () => {
  const game = stagedStandingRetry({
    ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x6b, 0x80 | HammerBro, 0xff),
  })
  const { attempt } = game
  const { enemies, player, blockObjects: { miscObjects } } = attempt
  attempt.scrollX = 97
  player.x = 300
  game.step()
  const [bro] = enemies.hammerBros
  assert.ok(bro)
  attempt.scrollX = 128
  for (let phase = 172; phase <= 186; phase++) game.step()
  assert.equal(bro.throwingHammer, true)
  game.step()
  assert.deepEqual([bro.throwingHammer, miscObjects.hammers[0]], [false, { x: 358, y: 106, pose: 2, oamOffset: 0x78 }])

  for (let phase = 188; phase <= 191; phase++) game.step()
  assert.deepEqual([bro.x, bro.xPositionFraction, bro.xSpeed, bro.movingDirection, bro.throwTimer],
    [357, 0, 4, Left_Dir, 30])
  game.step()
  assert.deepEqual([bro.x, bro.xPositionFraction, bro.xSpeed, bro.movingDirection, bro.throwTimer],
    [356, 0xc0, -4, Left_Dir, 29])
  assert.deepEqual([enemies.sprites[0].x, enemies.sprites[0].flipH], [229, true])

  Object.assign(bro, { intervalTimer: 0 })
  game.step()
  assert.deepEqual([bro.x, bro.xPositionFraction, bro.xSpeed, bro.movingDirection, bro.throwTimer],
    [356, 0x40, -8, Left_Dir, 28])
})

test('staged Hammer Bro contact waits for an even frame without canceling his winding-up hammer', () => {
  for (const star of [false, true]) {
    const game = stagedStandingRetry({
      ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x6b, 0x80 | HammerBro, 0xff),
    })
    const { attempt } = game
    const { enemies, player, blockObjects: { miscObjects } } = attempt
    attempt.scrollX = 97
    player.x = 300
    game.step()
    const [bro] = enemies.hammerBros
    assert.ok(bro)
    attempt.scrollX = 128
    game.step()
    Object.assign(player, { x: 348, y: 156, ySpeed: 2, yPositionFraction: 0, yMoveForce: 0, state: PlayerState.Jumping })
    if (star) player.startStarInvincibility()

    assert.equal(game.step()?.squareOne, undefined)
    assert.ok(bro.collisionBox && player.overlapsBox(bro.collisionBox))
    assert.deepEqual([bro.defeated, bro.throwingHammer], [false, true])
    assert.deepEqual(miscObjects.hammers, [{ x: 354, y: 162, pose: 0, oamOffset: 0xb0 }])
    assert.equal(game.step()?.squareOne, star ? Sfx_EnemySmack : Sfx_EnemyStomp)
    assert.deepEqual([bro.defeated, bro.throwingHammer, player.ySpeed, enemies.sprites[0].hammerBro],
      [true, true, star ? 2 : -3, 'throw1'])
    assert.deepEqual(enemies.scorePopups, [{ x: 224, y: star ? 161 : 163, scoreCode: 6 }])

    player.x = 300
    for (let phase = 175; phase <= 186; phase++) {
      game.step()
      if (phase === 175 || phase === 176) {
        const [draw] = attempt.enemySprites
        assert.deepEqual([draw.hammerBro, enemies.spriteOamOffset(draw), enemies.scorePopupOamOffset(attempt.enemyScoreSprites[0])],
          phase === 175 ? ['throw1', 0x88, 0x58] : ['defeated', 0xd0, 0xa0])
      }
      assert.deepEqual([bro.throwingHammer, miscObjects.hammers[0]?.pose], [true, 0])
      assert.deepEqual([game.score, game.hudScore], [phase >= 179 ? 1000 : 0, phase >= 180 ? 1000 : 0])
    }
    game.step()
    assert.equal(bro.throwingHammer, false)
    const [released] = miscObjects.hammers
    assert.deepEqual(released, { x: bro.x + 2, y: bro.y - 10, pose: 2, oamOffset: 0x78 })
    game.step()
    assert.deepEqual(miscObjects.hammers, [{ x: released.x + (star ? 1 : -1), y: released.y - 2, pose: 3, oamOffset: 0xb0 }])
  }
})

test('a late Hammer Bro keeps his outer rows when a hammer takes the middle pair', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x46, 0x80 | Goomba, 0x46, Goomba, 0x46, Goomba, 0x46, Goomba, 0x46, HammerBro, 0xff),
  })
  const { attempt } = game
  const { enemies, player, blockObjects: { miscObjects } } = attempt
  const owner = { x: 200, y: 96, movingDirection: Right_Dir, throwingHammer: true }
  assert.equal(miscObjects.spawnHammer(owner, 1, slot => enemies['slots'][slot] !== undefined), true)
  game.step()
  attempt.scrollX = 65
  player.x = 105
  game.step()
  const [bro] = enemies.hammerBros
  assert.ok(bro)
  assert.equal(enemies['slots'][4], bro)
  enemies['slots'].fill(undefined, 0, 4)
  Object.assign(bro, { x: 230, y: 128, throwingHammer: true })
  player.growFromMushroom()

  game.step()
  assert.equal(attempt.enemySprites.some(draw => draw.hammerBro), false)
  bro.defeated = true
  game.step()
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const [expectedPose, expectedBase] of [['throw1', 0x90], ['defeated', 0xe8]] as const) {
    const body = attempt.enemySprites.find(draw => draw.hammerBro)
    assert.ok(body)
    assert.equal(body.hammerBro, expectedPose)
    assert.equal(enemies.spriteOamOffset(body), expectedBase)
    assert.deepEqual(attempt.hammerOamWrites, [expectedBase + 8])
    const bankY = enemies.normalSpriteOamY(body)
    assert.equal(bankY, body.y)
    const entries = normalEnemyEntries(expectedBase, body.x, bankY, attempt.hammerOamWrites)
    assert.deepEqual(entries.map(({ oamOffset, y }) => [oamOffset - expectedBase, y - bankY]),
      [[0, 0], [4, 0], [16, 16], [20, 16]])
    if (expectedPose === 'throw1') {
      const crowd = [0x30, 0x48, 0x60].flatMap((offset, i) =>
        normalEnemyEntries(offset, 64 + i * 32, bankY, []))
      const scoreMasks = [bankY, bankY + 8, bankY + 16].map(y =>
        evaluateSpriteScanlines([...crowd, ...entries, ...spritePairEntries(0xd8, y)])[0xd8 >> 2])
      assert.deepEqual(scoreMasks, [0, 0xff, 0], 'the shared hammer frees only the old middle band')
    }
    const rows = new Set<number>()
    const canvas = { fillStyle: '', fillRect(_x: number, y: number) { rows.add((y - body.y) >> 3) } }
    const layers: SpriteLayer[] = []
    queueSpriteRows(layers, expectedBase, attempt.hammerOamWrites, mask => {
      renderHammerBro(canvas, body.x, body.y, palettes, expectedPose, body.flipH, mask)
    })
    paintSpriteLayers(layers)
    assert.deepEqual([...rows].sort(), [0, 2])
    if (expectedPose === 'throw1') game.step()
  }
})

test('shell contact defeats Hammer Bros except when the throwing Bro occupies the higher slot', () => {
  for (const shellFirst of [true, false]) {
    for (const throwing of [false, true]) {
      const { player, enemies, koopa: shell, bro, advance } = hammerBroPairFixture(shellFirst, throwing)
      if (!throwing) bro.frameTimer = 10 // Airborne alone is not the alternate state.
      const priorHits = shellFirst ? 0 : 1
      Object.assign(shell, { state: 'sliding', xSpeed: -0x30, shellChain: priorHits })
      advance()
      assert.deepEqual([bro.defeated, enemies.score], [false, 0])
      advance()
      if (shellFirst && throwing) {
        assert.deepEqual([bro.defeated, shell.shellChain, enemies.score, player.takeSquareOneCue()], [false, 0, 0, undefined])
        bro.throwingHammer = false
        advance()
        assert.equal(bro.defeated, false)
        advance()
      }
      const scoreCode = 4 + priorHits
      const points = shellFirst ? 500 : 800
      assert.deepEqual([bro.defeated, bro.xSpeed, bro.ySpeed, shell.shellChain, enemies.score, player.takeSquareOneCue()],
        [true, -0x10, -3, priorHits + 1, 0, Sfx_EnemySmack])
      assert.equal(enemies.sprites.some(sprite => sprite.hammerBro === 'defeated'), false)
      assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), shellFirst ? [scoreCode] : [])
      const { x, y } = bro
      advance()
      assert.deepEqual(enemies.sprites.find(sprite => sprite.hammerBro),
        { x: x - 128, y, flipH: true, hammerBro: 'defeated' })
      assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), [scoreCode])
      assert.ok(bro.x < x && bro.y < y)
      for (let elapsed = 2; elapsed <= 7; elapsed++) advance()
      assert.deepEqual([shell.shellChain, enemies.score, player.takeSquareOneCue()], [priorHits + 1, points, undefined])
    }
  }
})

test('a throwing Hammer Bro latches ordinary contact but does not turn the walker', () => {
  for (const shellFirst of [true, false]) {
    const { koopa, bro, advance } = hammerBroPairFixture(shellFirst, true)
    koopa.xSpeed = -0x10
    advance()
    advance()
    assert.equal(koopa.xSpeed, -0x10)
    bro.throwingHammer = false
    advance()
    advance()
    assert.equal(koopa.xSpeed, -0x10)
    koopa.x = 320
    advance()
    advance()
    koopa.x = 352
    advance()
    advance()
    assert.deepEqual([koopa.xSpeed, bro.xSpeed], [0x10, 4])
  }
})

test('Hammer Bro winds up after jumping and releases a hammer with his current facing', () => {
  for (const hard of [false, true]) {
    const misc = new MiscObjects()
    const player = new MarioPlayer(400, 176)
    const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x85, 0xff), flatGround(), 0,
      undefined, undefined, undefined, undefined, hard, false, misc)
    enemies.step(97, 0)
    const [bro] = enemies.hammerBros
    for (let frame = 2; frame <= 18; frame++) {
      if (hard && frame === 17) player.x = 300
      enemies.step(128, 0, player)
      if (frame === 3) assert.equal(bro.throwTimer, hard ? 0x1c : 0x30)
      if (frame >= 4 && frame <= 17) assert.match(enemies.sprites[0].hammerBro!, /^throw/)
      misc.step(frame, 0, 128, player)
      if (frame === 2) assert.equal(misc.hammers.length, 0)
      if (frame >= 3 && frame <= 17) {
        assert.deepEqual(misc.hammers, [{ x: bro.x + 2, y: bro.y - 10, pose: 0 }])
        assert.equal(bro.throwingHammer, frame !== 17)
      }
    }
    assert.equal(enemies.sprites[0].hammerBro, 'walk2')
    assert.deepEqual(misc.hammers, [{ x: hard ? 357 : 359, y: 104, pose: 0 }])
  }
})

test('Bowser admits a hammer on a fourth-frame gravity step in Worlds 6–8', () => {
  for (const [world, phase, timer, frozen, blocked, admitted] of [
    [4, 8, 1, false, false, false],
    [5, 8, 1, false, false, true],
    [6, 8, 1, false, false, true],
    [7, 8, 1, false, false, true],
    [7, 9, 1, false, false, false],
    [7, 8, 2, false, false, false],
    [7, 8, 1, true, false, false],
    [7, 8, 1, false, true, false],
  ] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), areaType: AreaType.Castle, objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x48, 0xad, 0xff),
    })
    game['currentWorld'] = world
    game['startAttempt'](game.attempt.area, 0, true)
    const { enemies, player, blockObjects } = game.attempt
    const misc = blockObjects.miscObjects
    enemies.step(50, 0)
    const boss = enemies.bowser
    assert.ok(boss)
    Object.assign(boss, { bodyControls: 0x80, frameTimer: timer, y: 127, ySpeed: 1 })
    game['randomRegister'][1] = 0x0c
    if (blocked) blockObjects.powerUp.spawn(400, 112)
    if (frozen) player.growFromMushroom()

    enemies.step(100, 0, player, false, !frozen, 40, undefined, 0, phase)
    assert.deepEqual([boss.y, boss.frameTimer > 1], frozen ? [127, false] : timer === 2 ? [126, false] : [128, true])
    misc.step(phase, 0, 100, player, Uint8Array.of(0x90, 0xa8, 0xc0))
    assert.deepEqual(misc.hammers, admitted ? [{ x: 322, y: 118, pose: 0, oamOffset: 0xb0 }] : [],
      `world=${world + 1}, phase=${phase}, timer=${timer}, frozen=${frozen}, blocked=${blocked}`)
  }
})

test('a held Bowser hammer follows its physical slot through erasure, replacement, and release', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), areaType: AreaType.Castle, objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x48, 0xad, 0xc6, HammerBro, 0xff),
  })
  game['currentWorld'] = 5
  game['startAttempt'](game.attempt.area, 0, true)
  const { enemies, blockObjects: { miscObjects: misc } } = game.attempt
  enemies.step(50, 0)
  const boss = enemies.bowser
  assert.ok(boss)
  Object.assign(boss, { bodyControls: 0x80, frameTimer: 1, y: 127, ySpeed: 1, movingDirection: Right_Dir })
  game['randomRegister'][1] = 1
  enemies.step(100, 0, undefined, false, true, 0, undefined, 0, 8)
  misc.step(8, 0, 100)
  assert.deepEqual(misc.hammers, [{ x: 322, y: 118, pose: 0 }])

  enemies['eraseSlot'](0)
  boss.x = 370
  boss.y = 140
  enemies['saveStreamPosition'](0, 336)
  misc.step(9, 0, 100)
  assert.deepEqual(misc.hammers, [{ x: 338, y: 118, pose: 0 }], 'scratch X and retained Y survive an empty flag')

  enemies.step(160, 0)
  const [bro] = enemies.hammerBros
  assert.ok(bro && enemies['slots'][0] === bro)
  Object.assign(bro, { movingDirection: Left_Dir, throwingHammer: true })
  for (let phase = 10; phase <= 21; phase++) misc.step(phase, 0, 220)
  assert.deepEqual(misc.hammers, [{ x: 450, y: 94, pose: 0 }])
  assert.equal(bro.throwingHammer, true)
  misc.step(22, 0, 220)
  assert.deepEqual(misc.hammers, [{ x: 450, y: 94, pose: 1 }])
  assert.equal(bro.throwingHammer, false)
  Object.assign(bro, { x: 470, y: 120, movingDirection: Right_Dir })
  misc.step(23, 0, 220)
  assert.deepEqual(misc.hammers, [{ x: 449, y: 92, pose: 1 }], 'flight uses the facing sampled at release, not later owner changes')
})

test('the hammer allocator checks its mapped enemy slot and shares coin slots', () => {
  const misc = new MiscObjects()
  const owner = { x: 100, y: 100, movingDirection: Right_Dir, throwingHammer: true }
  const blocked: number[] = []
  for (const random of [0x09, 0x0c, 0x08]) {
    assert.equal(misc.spawnHammer(owner, random, slot => { blocked.push(slot); return true }), false)
  }
  assert.deepEqual(blocked, [4, 5, 6])
  assert.equal(misc.spawnHammer(owner, 8, () => false), true)
  assert.equal(misc.spawnHammer(owner, 8, () => false), false)
  misc.spawnCoin(80, 144)
  misc.spawnCoin(96, 144)
  misc.step(1, 0)
  assert.deepEqual(misc.sprites.map(s => s.x), [85, 101])
  assert.equal(misc.hammers.length, 1)
  misc.spawnCoin(112, 144)
  misc.step(2, 0)
  assert.equal(misc.hammers.length, 0)
  assert.deepEqual(misc.sprites.map(s => s.x), [117, 85, 101])
})

test('hammer contact uses the saved box on odd ticks, reverses once with a star, and holds during a freeze', () => {
  const misc = new MiscObjects()
  const owner = { x: 100, y: 100, movingDirection: Right_Dir, throwingHammer: true }
  assert.equal(misc.spawnHammer(owner, 1, () => false), true)
  for (let frame = 1; frame <= 15; frame++) misc.step(frame, 0)
  assert.equal(owner.throwingHammer, false)
  const player = new MarioPlayer(100, 56)
  player.startStarInvincibility()
  misc.step(16, 0, 0, player)
  assert.deepEqual(misc.hammers, [{ x: 103, y: 88, pose: 0 }])
  misc.step(17, 0, 0, player)
  assert.deepEqual(misc.hammers, [{ x: 104, y: 86, pose: 0 }])
  assert.equal(player.isDying, false)
  misc.step(18, 0, 0, player)
  assert.deepEqual(misc.hammers, [{ x: 103, y: 84, pose: 0 }])
  const frozen = new MarioPlayer(60, 100)
  frozen.growFromMushroom()
  misc.step(23, 0, 0, frozen)
  assert.deepEqual(misc.hammers, [{ x: 103, y: 84, pose: 0 }])
  misc.step(24, 0, 0, player)
  assert.deepEqual(misc.hammers, [{ x: 102, y: 82, pose: 2 }])

  const live = new MiscObjects()
  live.spawnHammer(owner, 0, () => false)
  const victim = new MarioPlayer(100, 56)
  for (let frame = 1; frame <= 16; frame++) live.step(frame, 0, 0, victim)
  assert.equal(victim.isDying, false)
  live.step(17, 0, 0, victim)
  assert.equal(victim.isDying, true)
  live.step(18, 0, 104, victim)
  assert.deepEqual(live.hammers, [])
})

test('hammer contact uses byte Y edges without the ordinary climbing or player Y gates', () => {
  for (const [state, playerY, ownerY, big, hit] of [
    [PlayerState.Climbing, 60, 100, false, true],
    [PlayerState.Falling, 208, 228, true, true],
    [PlayerState.Falling, 256, 44, false, true],
    [PlayerState.Falling, 255, 44, false, false],
  ] as const) {
    const misc = new MiscObjects()
    assert.ok(misc.spawnHammer({ x: 100, y: ownerY, movingDirection: Right_Dir }, 1, () => false))
    for (let phase = 1; phase <= 16; phase++) misc.step(phase, 0)
    const player = new MarioPlayer(100, playerY)
    player.state = state
    Object.assign(player, { big, status: big ? 'big' : 'small' })
    misc.step(17, 0, 0, player)
    const hammer = misc['slots'][1]
    assert.ok(hammer && 'xSpeed' in hammer)
    assert.deepEqual([hammer.xSpeed, player.isDying, player.isInjuryBlinking],
      [hit ? -16 : 16, hit && !big, hit && big])
  }
})

test('late hammer contact uses Mario’s box before a terrain or platform landing snaps him up', () => {
  for (const terrain of [false, true]) {
    for (const [initialY, hit] of [[176, false], [177, true]] as const) {
      const misc = new MiscObjects()
      assert.ok(misc.spawnHammer({ x: 200, y: 222, movingDirection: Right_Dir }, 1, () => false))
      for (let phase = 1; phase <= 16; phase++) misc.step(phase, 0, 100)
      const player = new MarioPlayer(200, initialY)
      Object.assign(player, { ySpeed: 1, state: PlayerState.Falling })
      player.step(terrain ? flatGround() : new BlockBuffer(), 0, () => ({ minX: 100, maxX: 339 }))
      if (!terrain) player.landOnPlatform(208)
      assert.equal(player.y, 176)
      misc.step(17, 0, 100, player)
      const hammer = misc['slots'][1]
      assert.ok(hammer && 'xSpeed' in hammer)
      assert.deepEqual([player.isDying, hammer.xSpeed], [hit, hit ? -16 : 16])
    }
  }
})

test('hammer contact sees the shared offscreen bits from a coin or the preceding frame’s retirement', () => {
  for (const source of ['clear-coin', 'edge-coin', 'retired-hammer'] as const) {
    const misc = new MiscObjects()
    assert.ok(misc.spawnHammer({ x: 100, y: 100, movingDirection: Right_Dir }, 1, () => false))
    for (let phase = 1; phase <= 15; phase++) misc.step(phase, 0)
    if (source === 'retired-hammer') {
      assert.ok(misc.spawnHammer({ x: 254, y: 100, movingDirection: Right_Dir }, 0, () => false))
    }
    misc.step(16, 0)
    if (source !== 'retired-hammer') misc.spawnCoin(source === 'clear-coin' ? 226 : 227, 160)
    else assert.equal(misc['slots'][0], undefined)
    const player = new MarioPlayer(100, 56)
    player.startStarInvincibility()
    misc.step(17, 0, 0, player)
    assert.equal(misc.hammers[0]?.x, 104, 'contact does not change the position already reached')
    misc.step(18, 0, 0, player)
    assert.equal(misc.hammers[0]?.x, source === 'clear-coin' ? 103 : 105)
    if (source === 'retired-hammer') {
      misc.step(19, 0, 0, player)
      misc.step(20, 0, 0, player)
      assert.equal(misc.hammers[0]?.x, 105, 'the surviving hammer refreshes the scratch and contact resumes')
    }
  }
})

test('reused misc slots inherit fractional vertical force and fraction from retired hammers and coins', () => {
  const reused = new MiscObjects()
  assert.ok(reused.spawnHammer({ x: 4, y: 120, movingDirection: Left_Dir }, 8, () => false))
  // Step 15 charging frames + airborne frames until the hammer crosses the left screen edge with non-zero yMoveForce.
  let phase = 1
  while (reused['slots'][8] !== undefined) reused.step(phase++, 0, 0)

  const fresh = new MiscObjects()
  assert.ok(reused.spawnHammer({ x: 200, y: 105, movingDirection: Left_Dir }, 8, () => false))
  assert.ok(fresh.spawnHammer({ x: 200, y: 105, movingDirection: Left_Dir }, 8, () => false))
  for (let i = 0; i < 40; i++) {
    reused.step(phase + i, 0, 0)
    fresh.step(phase + i, 0, 0)
  }
  assert.ok((reused.hammers[0]?.y ?? 0) > (fresh.hammers[0]?.y ?? 0),
    'retained Misc_Y_MoveForce/Misc_YMF_Dummy pulls the respawned hammer lower')
})

test('GetMiscBoundBox X=slot+9 offset bug clamps right-screen hammer hitboxes using block or prior misc X', () => {
  for (const [blockX, shouldHit] of [[0, false], [260, true]] as const) {
    const misc = new MiscObjects(undefined, [0, blockX, 0, 0])
    assert.ok(misc.spawnHammer({ x: 310, y: 100, movingDirection: Right_Dir }, 1, () => false))
    for (let phase = 1; phase <= 16; phase++) misc.step(phase, 0, 100)
    const player = new MarioPlayer(312, 70)
    misc.step(17, 0, 100, player)
    assert.equal(player.isDying, shouldHit, `slot 1 with blockSlotX[1]=${blockX}`)
  }

  for (const [slot0X, shouldHit] of [[120, false], [260, true]] as const) {
    const misc = new MiscObjects()
    assert.ok(misc.spawnHammer({ x: slot0X, y: 200, movingDirection: Right_Dir }, 0, () => false))
    assert.ok(misc.spawnHammer({ x: 310, y: 100, movingDirection: Right_Dir }, 4, () => false))
    for (let phase = 1; phase <= 16; phase++) misc.step(phase, 0, 100)
    const player = new MarioPlayer(312, 70)
    misc.step(17, 0, 100, player)
    assert.equal(player.isDying, shouldHit, `slot 4 with misc slot 0 at x=${slot0X}`)
  }
})

test('a staged hammer spins on the initialized phase and reverses on odd saved-box contact', () => {
  const game = stagedStandingRetry()
  const { attempt } = game
  const { player, blockObjects: { miscObjects } } = attempt
  const owner = { x: 100, y: 100, movingDirection: Right_Dir, throwingHammer: true }
  assert.equal(miscObjects.spawnHammer(owner, 1, () => false), true)
  for (let phase = 171; phase <= 184; phase++) {
    const staged = miscObjects.hammers.slice()
    game.step()
    assert.equal(owner.throwingHammer, true)
    assert.deepEqual(miscObjects.hammers, [{ x: 102, y: 90, pose: 0, oamOffset: [0xf0, 0x60, 0x98][(phase - 171) % 3] }])
    assert.deepEqual(attempt.hammerSprites, staged)
  }
  game.step()
  assert.equal(owner.throwingHammer, false)
  assert.deepEqual(miscObjects.hammers, [{ x: 102, y: 90, pose: 2, oamOffset: 0x98 }])
  assert.deepEqual(attempt.hammerSprites, [{ x: 102, y: 90, pose: 0, oamOffset: 0x60 }])

  Object.assign(player, { x: 90, y: 60, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
  player.startStarInvincibility()
  game.step()
  assert.deepEqual(miscObjects.hammers, [{ x: 103, y: 88, pose: 2, oamOffset: 0xf0 }])
  assert.deepEqual(attempt.hammerSprites, [{ x: 102, y: 90, pose: 2, oamOffset: 0x98 }])
  game.step()
  assert.deepEqual(miscObjects.hammers, [{ x: 104, y: 86, pose: 2, oamOffset: 0x60 }])
  assert.equal(player.isDying, false)

  // Mario's right edge is 103; only the saved box reaches it on phase 187.
  game.step()
  assert.deepEqual(miscObjects.hammers, [{ x: 103, y: 84, pose: 3, oamOffset: 0x98 }])
  assert.deepEqual(attempt.hammerSprites, [{ x: 104, y: 86, pose: 2, oamOffset: 0x60 }])
  game.step()
  assert.deepEqual(attempt.hammerSprites, [{ x: 103, y: 84, pose: 3, oamOffset: 0x98 }])
  assert.deepEqual(miscObjects.hammers, [{ x: 102, y: 82, pose: 3, oamOffset: 0xf0 }])
})

test('a staged hammer, coin and normal enemy trade priority across the miscellaneous bank shuffle', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x6b, 0x86, 0xff) })
  const { attempt } = game
  const { player, enemies, blockObjects: { miscObjects } } = attempt
  attempt.scrollX = 97
  player.x = 137
  game.step()
  const [goomba] = enemies['slots']
  assert.ok(goomba)
  Object.assign(goomba, { x: 258, y: 119, state: 'defeated' })
  const owner = { x: 262, y: 138, movingDirection: Right_Dir, throwingHammer: true }
  assert.equal(miscObjects.spawnHammer(owner, 0, slot => enemies['slots'][slot] !== undefined), true)
  miscObjects.spawnCoin(262, 148)
  game.step()
  assert.deepEqual(attempt.hammerSprites, [])

  for (const [expectedOffsets, expectedOrder] of [
    [[0x58, 0xd0, 0x98], ['enemy', 'coin', 'hammer']],
    [[0x90, 0x30, 0xd0], ['coin', 'hammer', 'enemy']],
    [[0xe8, 0x88, 0x50], ['hammer', 'enemy', 'coin']],
  ] as const) {
    game.step()
    const offsets = [attempt.hammerSprites[0]?.oamOffset, enemies.spriteOamOffset(attempt.enemySprites[0]),
      attempt.jumpingCoinSprites[0]?.oamOffset]
    const names = ['hammer', 'enemy', 'coin']
    const order: string[] = []
    assert.deepEqual(offsets, expectedOffsets)
    paintSpriteLayers(offsets.map((oamOffset, index) => ({ oamOffset, paint: () => order.push(names[index]) })))
    assert.deepEqual(order, expectedOrder)
  }
})

test('hammer vertical retirement clears both entries at -8 and $e0, not at the adjacent visible positions', () => {
  for (const [y, speed, rows] of [
    [-5, -2, [{ oamOffset: 0x9c, y: 1 }]],
    [-6, -2, []],
    [222, 1, [{ oamOffset: 0x98, y: 223 }, { oamOffset: 0x9c, y: 231 }]],
    [223, 1, []],
  ] as const) {
    const misc = new MiscObjects()
    assert.ok(misc.spawnHammer({ x: 100, y: 100, movingDirection: Right_Dir }, 1, () => false))
    for (let phase = 1; phase <= 15; phase++) misc.step(phase, 0)
    const hammer = misc['slots'][1]
    assert.ok(hammer && 'xSpeed' in hammer)
    Object.assign(hammer, { y, ySpeed: speed, xSpeed: 0 })
    const offsets = Uint8Array.of(0x90)
    misc.step(16, 0, 0, undefined, offsets)
    assert.deepEqual(misc.hammerOamWrites, [0x98])
    if (rows.length) {
      assert.equal(misc['slots'][1], hammer)
      const [draw] = misc.hammers
      assert.ok(draw && draw.y === y + speed)
      assert.deepEqual(spritePairEntries(draw.oamOffset, ...hammerTileYs(draw.y, draw.pose)), rows)
    } else {
      assert.equal(misc['slots'][1], undefined)
      assert.deepEqual(misc.hammers, [])
      misc.step(17, 0, 0, undefined, offsets)
      assert.deepEqual(misc.hammerOamWrites, [])
    }
  }
})

test('late enemy allocation shares one OAM row with a hammer through its offscreen retirement upload', () => {
  const base = resolveAreaData(0, 0)
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const [miscSlot, id, remaining, restored] of [
    [0, Goomba, [0, 1], [0, 1]], [1, Goomba, [1], [0, 1]], [2, GreenKoopa, [0, 1], [0, 1, 2]],
  ] as const) {
    const game = new WorldOneGame({
      ...base, objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x6b, 0x80 | Goomba, 0x6b, Goomba, 0x6b, Goomba, 0x6b, Goomba, 0x6b, id, 0xff),
    })
    const { attempt } = game
    const { enemies, player, blockObjects: { miscObjects } } = attempt
    const owner = { x: 205, y: 100, movingDirection: Right_Dir, throwingHammer: true }
    assert.equal(miscObjects.spawnHammer(owner, miscSlot, slot => enemies['slots'][slot] !== undefined), true)
    game.step()
    attempt.scrollX = 97
    player.x = 137
    game.step()
    const enemy = enemies['slots'][4]
    assert.ok(enemy, 'the enemy allocator does not reserve an active hammer bank')
    enemies['slots'].fill(undefined, 0, 4)
    Object.assign(enemy, { x: 280, y: 112 })

    const paintedRows = () => {
      const [sprite] = attempt.enemySprites
      const offset = enemies.spriteOamOffset(sprite)
      assert.ok(offset !== undefined)
      const rows = new Set<number>()
      const canvas = { fillStyle: '', fillRect(_x: number, y: number) { rows.add((y - sprite.y) >> 3) } }
      const layers: SpriteLayer[] = []
      queueSpriteRows(layers, offset, attempt.hammerOamWrites, mask => {
        if (sprite.koopa) renderKoopa(canvas, sprite.x, sprite.y, palettes, sprite.koopa, sprite.flipH, false, false, mask)
        else renderEnemySprite(canvas, sprite.x, sprite.y, palettes, GoombaPose, 3, sprite.flipH, sprite.flipV, mask)
      })
      paintSpriteLayers(layers)
      return [...rows].sort()
    }

    game.step()
    assert.deepEqual(attempt.enemySprites, [])
    owner.x = 400
    game.step()
    assert.equal(attempt.hammerSprites.length, 1)
    assert.deepEqual(attempt.hammerOamWrites, [0x90 + miscSlot * 8])
    assert.deepEqual(paintedRows(), remaining)
    game.step()
    assert.deepEqual(attempt.hammerSprites, [])
    assert.deepEqual(attempt.hammerOamWrites, [0xe8 + miscSlot * 8])
    assert.deepEqual(paintedRows(), remaining)
    game.step()
    assert.deepEqual(attempt.hammerOamWrites, [])
    assert.deepEqual(paintedRows(), restored)
  }
})

test('a power-up reserves slot five before emergence, but can share an already issued hammer bank', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x6b, 0x80 | HammerBro, 0xff),
  })
  const { attempt } = game
  const { player, enemies, blockObjects: { powerUp, miscObjects } } = attempt
  attempt.scrollX = 97
  player.x = 137
  game.step()
  const [bro] = enemies.hammerBros
  Object.assign(bro, { x: 320, y: 115, jumpTimer: 10, throwTimer: 0 })
  powerUp.spawn(280, 144, 'flower')
  game['randomRegister'][1] = 8
  game.step()
  assert.deepEqual([powerUp.occupied, powerUp.sprite, bro.throwTimer, miscObjects.hammers.length], [true, undefined, 0x2f, 0])

  Object.assign(powerUp['item']!, { x: 0, state: 0x80 })
  game.step()
  assert.equal(powerUp.occupied, false)
  Object.assign(bro, { throwTimer: 0 })
  game['randomRegister'][1] = 8
  game.step()
  assert.equal(bro.throwingHammer, true)
  assert.equal(miscObjects.hammers[0]?.oamOffset, 0x30)

  powerUp.spawn(280, 144, 'flower')
  powerUp['item']!.state = 0x80
  game.step()
  game.step()
  const offset = attempt.powerUpSprite?.oamOffset
  assert.equal(offset, 0x70)
  assert.deepEqual(attempt.hammerOamWrites, [0x78])
  const masks: number[] = []
  const layers: SpriteLayer[] = []
  queueSpriteRows(layers, offset, attempt.hammerOamWrites, mask => masks.push(mask), 2)
  paintSpriteLayers(layers)
  assert.deepEqual(masks, [1])
})

test('Podoboos start below the screen, jump on interval edges, and retain the position fraction on relaunch', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x8c, 0xff), flatGround())
  enemies.step(50, 0)
  const [jumper] = enemies.podoboos
  assert.deepEqual([jumper.x, jumper.y, jumper.intervalTimer], [320, 258, 1])
  let frame = 1
  for (const [target, state, sprite] of [
    [21, [278, 2, 48, 200, 1], undefined],
    [22, [252, -6, 11, 183, 15], undefined],
    [27, [224, -6, 151, 6, 15], [237, undefined]],
    [77, [87, 0, 15, 128, 13], [95, undefined]],
    [78, undefined, [95, true]],
    [147, [265, 3, 84, 156, 10], undefined],
    [336, [873, 3, 56, 244, 1], undefined],
    [337, [252, -7, 167, 127, 15], undefined],
  ] as const) {
    while (frame < target) {
      enemies.step(100, 0)
      frame++
    }
    if (state) assert.deepEqual([jumper.y, jumper.ySpeed, jumper.yMoveForce, jumper.yPositionFraction, jumper.intervalTimer], state)
    assert.deepEqual(enemies.sprites.map(s => [s.y, s.flipV]), sprite ? [sprite] : [])
    assert.equal(enemies.podoboos[0], jumper)
  }
  enemies.step(393, 0)
  assert.equal(enemies.podoboos.length, 1)
  enemies.step(394, 0)
  assert.deepEqual(enemies.podoboos, [])
})

test('a Podoboo keeps both fractions and the old X speed through setup and its first leap', () => {
  for (const retained of [false, true]) {
    const enemies = new EnemySystem(Uint8Array.of(0x46, 0x80 | RedParatroopa, 0x68, Podoboo, 0xff), flatGround())
    enemies.step(20, 0)
    const [previous] = enemies.redParatroopas
    assert.ok(previous && enemies['slots'][0] === previous)
    const yFraction = retained ? 0xff : 0
    Object.assign(previous, { xPositionFraction: 0xc0, yPositionFraction: yFraction,
      xSpeed: 16, ySpeed: -2, yMoveForce: 48, movingDirection: Right_Dir })
    enemies['eraseSlot'](0)
    enemies.step(90, 0)
    const [jumper] = enemies.podoboos
    assert.ok(jumper && enemies['slots'][0] === jumper)
    assert.deepEqual([jumper.x, jumper.y, jumper.intervalTimer, jumper.movingDirection], [352, 258, 1, Left_Dir])
    assert.deepEqual([jumper.xSpeed, jumper.ySpeed, jumper.yMoveForce, jumper.xPositionFraction, jumper.yPositionFraction],
      [16, 0, 0, 0xc0, yFraction])
    assert.equal(enemies.sprites.length, 0)

    enemies['randomBits'].fill(0) // Select launch force $80.
    const step = (intervalEdge = false) => enemies.step(120, 0, undefined, false, true, 0, intervalEdge)
    step(true)
    const carry = Number(retained)
    assert.deepEqual([jumper.x, jumper.y, jumper.intervalTimer, jumper.ySpeed, jumper.yMoveForce, jumper.yPositionFraction],
      [352, 251 + carry, 6, -7, 156, 128 - carry])
    assert.equal(enemies.sprites.length, 0, 'the launch itself still draws from below the screen')
    step()
    step()
    assert.equal(jumper.y, 238 + carry)
    step()
    assert.deepEqual(enemies.sprites.map(sprite => [sprite.x, sprite.y]), [[232, 246 + carry]])

    enemies['eraseSlot'](0)
    enemies['frenzyTimer'] = 3
    enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
    step()
    const [fish] = enemies.flyingCheepCheeps
    assert.ok(fish)
    assert.deepEqual([fish.x, fish.xSpeed, fish.xPositionFraction, fish.retainedDirection], [352, 16, 0xc0, Left_Dir])
  }
})

test('a Podoboo below its artwork cutoff still stages its blank first pair', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x8c, 0xff), flatGround())
  enemies.step(50, 0)
  const [jumper] = enemies.podoboos
  jumper.y = 236
  const player = new MarioPlayer(72, 176)
  player.growFromMushroom()
  enemies.step(100, 0, player, false, false, 0, false, 0, 1, Uint8Array.of(0xa8))
  const [body] = enemies.sprites
  assert.ok(body?.podoboo)
  const base = enemies.spriteOamOffset(body)
  const bankY = enemies.normalSpriteOamY(body)
  assert.ok(base !== undefined && bankY !== undefined)
  const entries = normalEnemyEntries(base, body.x, bankY, [])
  assert.deepEqual(entries, [{ oamOffset: 0xa8, y: 236 }, { oamOffset: 0xac, y: 236 }])
  const crowd = [0x30, 0x48, 0x60].flatMap((offset, i) =>
    normalEnemyEntries(offset, 64 + i * 32, 236, []))
  const score = spritePairEntries(0xd8, 236)
  assert.equal(evaluateSpriteScanlines([...crowd, ...score])[0xd8 >> 2], 0x0f)
  assert.equal(evaluateSpriteScanlines([...crowd, ...entries, ...score])[0xd8 >> 2], 0)
  const canvas = { fillStyle: '', fillRect() { assert.fail('The blank-only draw painted artwork') } }
  renderPodoboo(canvas, body.x, body.y, resolvePalettes(CastlePaletteData, 0x0f), body.flipV)
})

test('a Podoboo uses a supplied interval edge and freezes its timer and motion with the player', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x8c, 0xff), flatGround())
  enemies.step(50, 0)
  const [jumper] = enemies.podoboos
  for (let i = 0; i < 25; i++) enemies.step(100, 0, undefined, false, true, 0, false)
  assert.equal(jumper.intervalTimer, 1)
  assert.ok(jumper.y >= 258)
  enemies.step(100, 0, undefined, false, true, 0, true)
  assert.ok(jumper.y < 258)
  const before = [jumper.y, jumper.intervalTimer, jumper.yPositionFraction]
  const player = new MarioPlayer(72, 176)
  player.growFromMushroom()
  for (let i = 0; i < 22; i++) enemies.step(100, 0, player)
  assert.deepEqual([jumper.y, jumper.intervalTimer, jumper.yPositionFraction], before)
})

test('Podoboos injure rather than allowing a stomp, stop fireballs, and can be temporarily defeated by a star', () => {
  for (const [playerY, star, hurt] of [[139, false, false], [140, false, true], [140, true, false]] as const) {
    const cues: number[] = []
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x8c, 0xff), flatGround(), 0, cue => cues.push(cue))
    enemies.step(50, 0)
    for (let t = 2; t <= 41; t++) enemies.step(100, 0)
    const [jumper] = enemies.podoboos
    assert.equal(enemies.hitByFireball(314, 168, 100, 300), false)
    assert.equal(enemies.hitByFireball(315, 168, 100, 300), true)
    assert.equal(jumper.defeated, false)
    assert.equal(enemies.score, 0)
    const player = new MarioPlayer(320, playerY)
    player.ySpeed = 2
    if (star) player.startStarInvincibility()
    const impactY = jumper.y
    enemies.step(100, 0, player)
    assert.equal(player.isDying, hurt)
    assert.equal(jumper.defeated, star)
    assert.deepEqual(cues, star ? [Sfx_EnemySmack] : [])
    assert.equal(enemies.score, 0)
    if (star) {
      assert.deepEqual(enemies.scorePopups, [{ x: 220, y: impactY - 11, scoreCode: 2 }])
      assert.equal(enemies.sprites[0].flipV, undefined)
      assert.equal(enemies.hitByFireball(315, 164, 100, 300), false)
      enemies.step(100, 0)
      assert.equal(enemies.sprites[0].flipV, true)
      for (let t = 44; t <= 337; t++) {
        enemies.step(100, 0)
        assert.equal(enemies.score, t < 47 ? 0 : 200)
      }
      assert.equal(jumper.defeated, false)
    }
  }
})

test('a Podoboo relaunch on or just after a Star hit preserves the unpaid popup', () => {
  for (const relaunchFrame of [42, 43]) {
    const player = new MarioPlayer(320, 140)
    const cues: number[] = []
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x8c, 0xff), flatGround(), 0, cue => cues.push(cue), AreaType.Castle)
    enemies.step(50, 0)
    for (let frame = 2; frame <= 41; frame++) enemies.step(100, 0)
    const [jumper] = enemies.podoboos
    const impactY = jumper.y
    Object.assign(jumper, { intervalTimer: 1 })
    player.startStarInvincibility()
    for (let frame = 42; frame <= 49; frame++) {
      const camera = frame === 42 ? 100 : 103
      enemies.step(camera, 0, player, false, true, player.x - camera, frame === relaunchFrame)
      assert.equal(enemies.podoboos[0], jumper)
      assert.equal(jumper.defeated, frame < relaunchFrame)
      assert.deepEqual([jumper.xSpeed, jumper.movingDirection], [16, frame < relaunchFrame ? Right_Dir : Left_Dir])
      if (frame === relaunchFrame) {
        assert.deepEqual([jumper.x, jumper.y, jumper.ySpeed], [320, 252, -7])
        assert.ok(jumper.intervalTimer >= 6)
      }
      assert.deepEqual(enemies.scorePopups, [{ x: 220, y: impactY - 11 - (frame - 42), scoreCode: 2 }])
      assert.equal(enemies.score, frame < 47 ? 0 : 200)
    }
    assert.deepEqual(cues, [Sfx_EnemySmack])
  }
})

test('a queued fish inherits Podoboo’s kickback speed before and after relaunch but not the same facing', () => {
  for (const relaunch of [false, true]) {
    const player = new MarioPlayer(320, 132)
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x8c, 0xff), flatGround(), 0, undefined, AreaType.Castle)
    enemies.step(50, 0)
    const [jumper] = enemies.podoboos
    assert.ok(jumper)
    Object.assign(jumper, { y: 144, yMoveForce: 64, yPositionFraction: 224 })
    player.startStarInvincibility()
    const step = (intervalEdge = false) => enemies.step(100, 0, player, false, true, player.x - 100, intervalEdge)
    step()
    assert.deepEqual([jumper.x, jumper.y, jumper.xSpeed, jumper.ySpeed, jumper.movingDirection, jumper.defeated],
      [320, 140, 16, -3, Right_Dir, true])

    player.x = 140
    if (relaunch) {
      enemies['randomBits'].fill(0) // Select launch force $80.
      step(true)
      assert.deepEqual([jumper.x, jumper.y, jumper.xSpeed, jumper.ySpeed, jumper.movingDirection, jumper.defeated],
        [320, 251, 16, -7, Left_Dir, false])
    }
    enemies['eraseSlot'](0)
    enemies['frenzyTimer'] = 3
    enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
    step()
    const [fish] = enemies.flyingCheepCheeps
    assert.ok(fish && enemies['slots'][0] === fish)
    assert.deepEqual([fish.x, fish.y, fish.xSpeed, fish.ySpeed, fish.yMoveForce, fish.retainedDirection, fish.yPositionFraction],
      relaunch ? [320, 3, 16, -7, 156, Left_Dir, 160] : [320, 148, 16, -3, 92, Right_Dir, 32])
    step()
    const draw = enemies.sprites.find(sprite => sprite.fishFrame !== undefined)
    assert.deepEqual([draw?.x, draw?.y, draw?.flipH], [220, relaunch ? 11 : 156, relaunch])
  }
})

test('a late Podoboo keeps its physical rows when a hammer shares its bank', () => {
  const base = resolveAreaData(0, 0)
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const [miscSlot, expectedRows] of [[0, [0, 1]], [1, [1]], [2, [0]]] as const) {
    const game = new WorldOneGame({
      ...base, areaType: AreaType.Castle, objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x46, 0x80 | Goomba, 0x46, Goomba, 0x46, Goomba, 0x46, Goomba, 0x46, Podoboo, 0xff),
    })
    const { attempt } = game
    const { enemies, player, blockObjects: { miscObjects } } = attempt
    const owner = { x: 200, y: 96, movingDirection: Right_Dir, throwingHammer: true }
    assert.equal(miscObjects.spawnHammer(owner, miscSlot, slot => enemies['slots'][slot] !== undefined), true)
    game.step()
    attempt.scrollX = 65
    player.x = 105
    game.step()
    const [jumper] = enemies.podoboos
    assert.ok(jumper)
    assert.equal(enemies['slots'][4], jumper)
    enemies['slots'].fill(undefined, 0, 4)
    Object.assign(jumper, { y: 120, ySpeed: -1 })
    player.growFromMushroom()

    game.step()
    assert.equal(attempt.enemySprites.some(draw => draw.podoboo), false)
    jumper.ySpeed = 1
    game.step()
    for (const [offset, flipV] of [[0x90, undefined], [0xe8, true]] as const) {
      const body = attempt.enemySprites.find(draw => draw.podoboo)
      assert.ok(body)
      assert.deepEqual([enemies.spriteOamOffset(body), body.flipV], [offset, flipV])
      assert.equal(enemies.normalSpriteOamY(body), body.y - 8)
      assert.deepEqual(attempt.hammerOamWrites, [offset + miscSlot * 8])
      const rows = new Set<number>()
      const canvas = { fillStyle: '', fillRect(_x: number, y: number) { rows.add((y - body.y) >> 3) } }
      const layers: SpriteLayer[] = []
      queueSpriteRows(layers, offset, attempt.hammerOamWrites, mask => {
        renderPodoboo(canvas, body.x, body.y, palettes, flipV, mask)
      })
      paintSpriteLayers(layers)
      assert.deepEqual([...rows].sort(), expectedRows)
      if (flipV === undefined) game.step()
    }
  }
})

test('shells temporarily defeat Podoboos in either slot order without resetting the relaunch timer', () => {
  for (const shellFirst of [true, false]) {
    const { player, enemies, koopa: shell, jumper, advance } = podobooPairFixture(shellFirst)
    shell.state = 'sliding'
    shell.xSpeed = -0x30
    advance()
    assert.equal(jumper.defeated, false)
    advance()
    assert.deepEqual([jumper.x, jumper.y, jumper.ySpeed, jumper.intervalTimer, jumper.defeated],
      [352, shellFirst ? 176 : 178, -3, 2, true])
    assert.deepEqual([jumper.xSpeed, jumper.movingDirection], [-16, Left_Dir])
    assert.deepEqual([shell.shellChain, enemies.score, player.takeSquareOneCue()], [1, 0, Sfx_EnemySmack])
    assert.equal(enemies.sprites.find(sprite => sprite.podoboo)?.flipV, undefined)
    assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), shellFirst ? [4] : [])
    advance(true)
    assert.deepEqual(enemies.sprites.find(sprite => sprite.podoboo),
      { x: 224, y: shellFirst ? 184 : 186, flipH: false, flipV: true, podoboo: true })
    assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), [4])
    assert.deepEqual([jumper.x, jumper.intervalTimer, jumper.defeated], [352, 1, true])
    advance(true)
    assert.equal(jumper.defeated, false)
    assert.equal(enemies.score, 0)
    assert.ok(jumper.y >= 251 && jumper.ySpeed < 0 && jumper.intervalTimer >= 6)
    for (let i = 0; i < 7; i++) advance()
    const relaunched = enemies.sprites.find(sprite => sprite.podoboo)
    assert.ok(relaunched && !relaunched.flipV)
    assert.deepEqual([jumper.x, shell.shellChain, enemies.score, player.takeSquareOneCue()], [352, 1, 500, undefined])
  }
})

test('a walking Koopa turns once on overlapping a jumping Podoboo', () => {
  const { koopa, jumper, advance } = podobooPairFixture(true)
  koopa.xSpeed = -0x10
  advance()
  assert.equal(koopa.xSpeed, -0x10)
  for (let i = 0; i < 3; i++) {
    advance()
    assert.deepEqual([koopa.xSpeed, jumper.x, jumper.ySpeed, jumper.defeated], [0x10, 352, -1, false])
  }
})

test('short firebars initialize four spin variants in ordinary slots and skip hard-only records', () => {
  const enemies = new EnemySystem(
    Uint8Array.of(0x46, 0xdb, 0x47, 0x1b, 0x48, 0x1c, 0x59, 0x1d, 0x5a, 0x1e, 0xff),
    flatGround(), 0, undefined, 3,
  )
  enemies.step(0, 0)
  enemies.step(50, 7)
  assert.deepEqual(enemies.shortFirebars, [])
  enemies.step(50, 0)
  const state = () => enemies.shortFirebars.map(f =>
    [f.id, f.x, f.y, f.spinSpeed, f.counterClockwise, f.spinState, f.boundBoxControl])
  const expected = [
    [0x1b, 324, 116, 0x28, false, 0, 3], [0x1c, 324, 132, 0x38, false, 0, 3],
    [0x1d, 340, 148, 0x28, true, 0, 3], [0x1e, 340, 164, 0x38, true, 0, 3],
  ]
  assert.deepEqual(state(), expected)
  const player = new MarioPlayer(320, 176)
  enemies.step(100, 0, player)
  assert.equal(enemies.hitByFireball(324, 116, 100, player.x), false)
  assert.equal(player.isDying, false)
  assert.equal(enemies.spawnPiranhaPlant({ x: 400, y: 160 }), true)
  assert.equal(enemies.spawnPiranhaPlant({ x: 416, y: 160 }), false)
  enemies.step(397, 0)
  assert.deepEqual(enemies.shortFirebars.map(f => f.id), [0x1d, 0x1e])
  assert.equal(enemies.spawnPiranhaPlant({ x: 416, y: 160 }), true)
})

test('short firebars accumulate fractional turns in both directions and wrap at 32 steps', () => {
  const enemies = new EnemySystem(
    Uint8Array.of(0x46, 0x9b, 0x46, 0x1c, 0x46, 0x1d, 0x46, 0x1e, 0xff), flatGround(),
  )
  enemies.step(50, 0)
  const states = () => enemies.shortFirebars.map(bar => bar.spinState)
  let ticks = 0
  for (const [target, expected] of [
    [1, [40, 56, 8152, 8136]],
    [7, [280, 392, 7912, 7800]],
    [52, [2080, 2912, 6112, 5280]],
    [154, [6160, 432, 2032, 7760]],
    [1024, [0, 0, 0, 0]],
  ] as const) {
    while (ticks < target) {
      enemies.step(100, 0)
      ticks++
    }
    assert.deepEqual(states(), expected, `after ${target} rotation ticks`)
  }
})

test('short firebar rotation uses the packed offscreen gate and master freeze', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x46, 0x9b, 0xff), flatGround())
  const blocks = flatGround()
  const player = new MarioPlayer(80, 176)
  enemies.step(50, 0, player)
  const [bar] = enemies.shortFirebars
  for (const [camera, expected] of [[68, 0], [69, 40], [323, 80], [324, 80]]) {
    enemies.step(camera, 0, player, true)
    assert.equal(bar.spinState, expected, `camera X=${camera}`)
  }
  player.growFromMushroom()
  for (let frame = 0; frame < 59; frame++) {
    enemies.step(100, 0, player, true)
    player.step(blocks)
  }
  assert.equal(bar.spinState, 80)
  enemies.step(100, 0, player, true)
  assert.equal(bar.spinState, 120)
})

test('short firebars draw five lookup-table offsets from the post-spin angle and hide wrapped segments', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x46, 0x9b, 0xff), flatGround())
  enemies.step(50, 0)
  assert.deepEqual(enemies.sprites, [])
  const positions = () => enemies.sprites[0].firebar?.segments.map(({ x, y }) => [x, y])
  enemies.step(124, 0)
  assert.deepEqual(enemies.sprites.map(({ x, y, flipH, firebar }) => [x, y, flipH, firebar?.alternate]), [[200, 100, false, false]])
  assert.deepEqual(positions(), [[200, 92], [200, 84], [200, 76], [200, 68], [200, 60]])
  for (let tick = 2; tick <= 7; tick++) enemies.step(124, 0)
  assert.equal(enemies.sprites[0].flipH, true)
  assert.deepEqual(positions(), [[201, 93], [203, 85], [204, 77], [206, 69], [207, 61]])
  for (let tick = 8; tick <= 52; tick++) enemies.step(124, 0)
  assert.equal(enemies.sprites[0].firebar?.alternate, true)
  assert.deepEqual(positions(), [[208, 100], [216, 100], [224, 100], [232, 100], [240, 100]])
  enemies.step(77, 0)
  assert.deepEqual(positions(), [[255, 100]])
  enemies.step(76, 0)
  assert.deepEqual(positions(), [])
  enemies.step(68, 0)
  assert.deepEqual(enemies.sprites, [])
})

test('the first staged enemy upload retains the firebar draw from setup, including an empty draw', () => {
  for (const alreadyActive of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x06, 0x80 | FirstShortFirebar, 0xff),
    })
    game.attempt.player.y = 0x500
    game.step()
    game.step()
    assert.equal(game.screen, 'retry')
    for (let tick = 0; tick < 171 && game.screen === 'retry'; tick++) game.step()
    const { attempt } = game
    const { enemies } = attempt
    assert.equal(attempt.awaitingEntranceSetup, true)
    const moveCamera = () => {
      attempt.scrollX = 60
      attempt.player.x = 100
    }
    if (alreadyActive) {
      enemies.step(0, 0)
      enemies.shortFirebars[0].spinState = 0xb0
      moveCamera()
    }

    game.step()
    assert.equal(game.visiblePlayfield, 'background')
    const [bar] = enemies.shortFirebars
    assert.ok(bar)
    const setupSprites = enemies.sprites.slice()
    assert.equal(setupSprites.length, alreadyActive ? 1 : 0)
    assert.equal(bar.spinState, alreadyActive ? 0xd8 : 0)
    if (!alreadyActive) moveCamera()

    game.step()
    assert.equal(game.visiblePlayfield, 'full')
    assert.equal(bar.spinState, alreadyActive ? 0x100 : 0x28)
    assert.equal(enemies.sprites.length, 1)
    assert.notDeepEqual(enemies.sprites, setupSprites)
    assert.deepEqual(attempt.enemySprites, setupSprites)

    const stagedSprites = enemies.sprites.slice()
    game.step()
    assert.deepEqual(attempt.enemySprites, stagedSprites)
  }
})

test('staged firebar artwork advances on the initialized frame while rotation is held', () => {
  for (const [id, segmentCount] of [[FirstShortFirebar, 5], [LongFirebar, 11]] as const) {
    const game = stagedStandingRetry({
      ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x46, 0x80 | id, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    attempt.scrollX = 65
    player.x = 140
    game.step()
    const [bar] = id === LongFirebar ? enemies.longFirebars : enemies.shortFirebars
    assert.ok(bar)
    attempt.scrollX = 124
    game.step()
    const segments = Array.from({ length: segmentCount }, (_, i) => ({ x: 200, y: 92 - 8 * i }))
    const assertDraw = (flipH: boolean, alternate: boolean, pivotOamOffset: number, duplicate: number) => {
      assert.deepEqual(enemies.sprites, [{ x: 200, y: 100, flipH, firebar: {
        alternate, pivotOamOffset,
        segments: segments.map((part, i) => ({ ...part, oamOffset: i < 5 ? pivotOamOffset + 4 * (i + 1) : duplicate + 4 * (i - 5) })),
      } }])
    }
    assertDraw(true, true, 0xd0, 0xe8)
    assert.equal(bar.spinState, 0x28)

    Object.assign(player, { x: 320, y: 76 })
    attempt.spriteX = 196
    player.growFromMushroom()
    for (let phase = 173; phase <= 230; phase++) {
      assert.equal(game.step()?.squareOne, undefined)
      assert.equal(bar.spinState, 0x28)
      if (phase === 175) assertDraw(true, true, 0xd0, 0xe8)
      if (phase === 176) assertDraw(false, false, 0x30, 0x48)
    }
    assert.equal(game.step()?.squareOne, Sfx_PipeDown_Injury)
    assert.equal(player.isInjuryRecovering, true)
    assert.equal(bar.spinState, 0x50)
  }
})

test('firebar uploads retain their physical banks when segments wrap offscreen', () => {
  const base = resolveAreaData(0, 0)
  for (const id of [FirstShortFirebar, LongFirebar]) {
    const game = new WorldOneGame({
      ...base, areaType: AreaType.Castle, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x46, 0x80 | id, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    for (let slot = 0; slot < 4; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 360 + slot * 20, y: 160 }), true)
    attempt.scrollX = 65
    player.x = 105
    game.step()
    const long = id === LongFirebar
    const [bar] = long ? enemies.longFirebars : enemies.shortFirebars
    assert.deepEqual([bar.frontSlot, bar.duplicateSlot], [4, long ? 5 : undefined])
    attempt.scrollX = 77
    player.x = 117
    bar.spinState = 0x07ff

    game.step()
    assert.equal(attempt.enemySprites.some(sprite => sprite.firebar), false)
    const staged = enemies.sprites.find(sprite => sprite.firebar)?.firebar
    assert.ok(staged)
    assert.equal(staged.pivotOamOffset, 0x58)
    assert.deepEqual(staged.segments.map(part => part.oamOffset),
      long ? [0x5c, 0x60, 0x64, 0x68, 0x6c, 0x70, 0x74, 0x78, 0x7c, 0x80, 0x84] : [0x5c])
    if (long) assert.deepEqual([staged.segments[5].y, staged.segments.at(-1)?.y], [0xf8, 0xf8])
    game.step()
    assert.equal(attempt.enemySprites.find(sprite => sprite.firebar)?.firebar, staged)
  }
})

test('a long firebar admits staggered rows of the duplicate bank without reviving wrapped segments', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x46, 0x9f, 0xff), flatGround())
  enemies.step(50, 0)
  const [bar] = enemies.longFirebars
  bar.spinState = 0x0900
  const { x, y, flipH, firebar } = bar.sprite(200, 12, Uint8Array.of(0x30, 0xa8))
  assert.equal(firebar.pivotOamOffset, 0x30)
  const crowd = [0x48, 0x60, 0x78].flatMap((offset, i) =>
    normalEnemyEntries(offset, 64 + i * 32, 108, []))
  const admitted = evaluateSpriteScanlines([
    ...crowd, { oamOffset: 0x30, y },
    ...firebar.segments.flatMap(({ oamOffset, y }) => oamOffset === undefined ? [] : [{ oamOffset, y }]),
  ])
  assert.deepEqual(Array.from(admitted.subarray(0xa8 >> 2, 0xc0 >> 2)), [0xe0, 0xf0, 0, 0, 0, 0])
  const pixels = new Set<number>()
  const canvas = { fillStyle: '', fillRect(px: number, py: number) { if (px < 256) pixels.add(py * 256 + px) } }
  const palettes = resolvePalettes(CastlePaletteData, 0x0f)
  for (const part of firebar.segments.slice(5)) {
    assert.ok(part.oamOffset !== undefined)
    renderFireballTile(canvas, part.x, part.y, palettes, firebar.alternate, flipH, admitted[part.oamOffset >> 2])
  }
  assert.equal(x, 200)
  const pattern = decodeTile(0x65)
  const expected = [[247, 109, 5], [255, 111, 4]].flatMap(([left, top, firstRow]) =>
    Array.from(pattern).flatMap((color, i) => {
      const row = 7 - (i >> 3)
      const px = left + 7 - (i & 7)
      return color && row >= firstRow && px < 256 ? [(top + row) * 256 + px] : []
    }))
  assert.ok(expected.length > 0)
  assert.deepEqual(pixels, new Set(expected))
})

test('the long firebar uses eleven lookup rows and skips both horizontal angles without clearing the fraction', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x46, 0x9f, 0xff), flatGround())
  enemies.step(50, 0)
  const [bar] = enemies.longFirebars
  enemies.step(124, 0)
  const segments = () => enemies.sprites[0].firebar?.segments.map(({ x, y }) => [x, y])
  assert.deepEqual(segments(), Array.from({ length: 11 }, (_, i) => [200, 92 - 8 * i]))
  let ticks = 1
  for (const [target, phase] of [[51, 0x07f8], [52, 0x0920], [147, 0x17f8], [148, 0x1920], [192, 0]] as const) {
    for (; ticks < target; ticks++) enemies.step(170, 0)
    assert.equal(bar.spinState, phase)
    if (target === 52) assert.deepEqual(segments()?.at(-1), [240, 117])
  }
  const player = new MarioPlayer(250, 176)
  player.growFromMushroom()
  enemies.step(124, 0, player)
  assert.equal(bar.spinState, 0)
  assert.equal(segments()?.length, 11)
})

test('the long tip hits beyond a short firebar and retains the hidden OAM collision Y on wrap', () => {
  for (const [id, y, hit] of [[0x1f, 36, true], [0x1f, 28, false], [0x1b, 36, false]] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x49, 0x80 | id, 0xff), flatGround())
    enemies.step(50, 0)
    const mario = new MarioPlayer(320, y)
    enemies.step(124, 0, mario)
    assert.equal(mario.isDying, hit)
  }
  const enemies = new EnemySystem(Uint8Array.of(0x46, 0x9f, 0xff), flatGround())
  enemies.step(50, 0)
  for (let i = 0; i < 51; i++) enemies.step(124, 0)
  const mario = new MarioPlayer(150, 224)
  enemies.step(77, 0, mario)
  assert.deepEqual(enemies.sprites[0]?.firebar?.segments.at(-1), { x: 77, y: 0xf8 })
  assert.equal(mario.isDying, true)
})

test('short firebars use strict byte-distance probes and the previous sprite X, even during scripted movement', () => {
  for (const [camera, spriteX, playerY, killed] of [
    [100, 227, 83, true], [100, 228, 83, false], [100, 227, 84, false], [84, 236, 76, false], [100, 220, -1, false],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x46, 0x9b, 0xff), flatGround())
    enemies.step(50, 0)
    const player = new MarioPlayer(100, playerY)
    enemies.step(camera, 0, player, true, true, spriteX)
    assert.equal(player.isDying, killed, `camera=${camera}, spriteX=${spriteX}, Y=${playerY}`)
    assert.equal(enemies.score, 0)
  }
})

test('nonfatal firebar damage plays on the next pass even if the normal palette upload waits', async t => {
  const sounds = recordAudioSources(t)
  for (const coin of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), areaType: AreaType.Castle,
      objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x46, 0x9b, 0xff),
    })
    const { attempt } = game
    const { player, blockObjects } = attempt
    attempt.scrollX = 50
    game.step()
    Object.assign(attempt, { scrollX: 100, spriteX: 220 })
    Object.assign(player, { x: 320, y: 100, big: true, status: 'fire', state: PlayerState.Grounded })
    player.uploadPlayerPalette(true)
    if (coin) attempt['parser'].blockBuffer.setMetatile(20, 6, 0xc2)

    const audio = new GameAudio()
    await audio.activate()
    const noteIndex = sounds.length
    const hit = game.step()
    assert.equal(hit?.squareOne, Sfx_PipeDown_Injury)
    audio.step(hit)
    assert.equal(sounds.length, noteIndex)
    assert.deepEqual([player.isFiery, attempt.playerArtwork.usesFieryPalette, blockObjects.hasPendingRemoval],
      [false, true, coin])
    assert.deepEqual([attempt.playerSprite.artwork.isSpriteVisible, attempt.playerSprite.artwork.usesFieryPalette],
      [true, true])
    assert.equal(attempt['vramBuffer1'].offset, coin ? 21 : 7)

    audio.step(game.step())
    assert.deepEqual(sounds.slice(noteIndex).map(sound => Math.round(sound.startedAt! * NTSC_FRAME_RATE)), coin ? [2, 2] : [2])
    assert.equal(Math.round(sounds[noteIndex].buffer!.duration * NTSC_FRAME_RATE), 46)
    assert.equal(attempt.playerArtwork.usesFieryPalette, coin)
    assert.equal(attempt.playerArtwork.isSpriteVisible, false)
    assert.deepEqual([attempt.playerSprite.artwork.isSpriteVisible, attempt.playerSprite.artwork.usesFieryPalette],
      [true, coin])
    if (coin) {
      assert.equal(blockObjects.hasPendingRemoval, false)
      assert.equal(attempt['vramBuffer1'].offset, 21)
    }
    audio.step(game.step())
    assert.deepEqual([attempt.playerSprite.artwork.isSpriteVisible, attempt.playerSprite.artwork.usesFieryPalette],
      [false, false])
    assert.equal(sounds.length, noteIndex + (coin ? 2 : 1))
    audio.step(game.step())
    assert.deepEqual([attempt.playerSprite.artwork.isSpriteVisible, attempt.playerSprite.artwork.usesFieryPalette],
      [true, false])
  }
})

test('the rotating tip can hit on an odd frame without using the pivot or the previous angle', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x46, 0x9b, 0xff), flatGround())
  enemies.step(0, 0)
  enemies.step(50, 0)
  const player = new MarioPlayer(334, 37)
  for (let tick = 1; tick <= 6; tick++) {
    enemies.step(100, 0, player)
    assert.equal(player.isDying, false)
  }
  enemies.step(100, 0, player)
  assert.equal(player.isDying, true)
})

test('crouching, star invincibility, and a master freeze prevent firebar injury', () => {
  const blocks = flatGround()
  for (const mode of ['standing', 'crouched', 'star', 'frozen']) {
    const enemies = new EnemySystem(Uint8Array.of(0x4b, 0x9b, 0xff), blocks)
    const player = new MarioPlayer(320, 176, 'big')
    enemies.step(50, 0, player)
    if (mode === 'crouched') {
      player.step(blocks, Down_Dir)
      assert.equal(player.isCrouching, true)
    }
    if (mode === 'star') player.startStarInvincibility()
    if (mode === 'frozen') player.applyGrowthPowerUp()
    enemies.step(100, 0, player)
    assert.equal(player.form, mode === 'standing' ? 'small' : mode === 'frozen' ? 'fire' : 'big', mode)
    assert.equal(player.isBig, true, mode)
    assert.equal(player.takeSquareOneCue(), mode === 'standing' ? Sfx_PipeDown_Injury : undefined, mode)
    assert.equal(enemies.shortFirebars.length, 1)
    assert.equal(enemies.score, 0)
  }
})

test('World 1-1 enemy stream distinguishes entrances, individual spawns, and groups', () => {
  const stream = new EnemyDataStream(resolveAreaData(0, 0).enemyData)
  assert.deepEqual(stream.take(255), { kind: 'entrance', x: 272, areaPointer: 0xc2, world: 0, page: 0 })
  assert.equal(stream.take(303), undefined)
  assert.deepEqual(stream.take(304), { kind: 'enemy', id: 6, x: 352, y: 176, hardOnly: false })
  assert.equal(stream.take(591), undefined)
  assert.equal(stream.take(591), undefined)
  assert.deepEqual(stream.take(592), { kind: 'enemy', id: 6, x: 640, y: 176, hardOnly: false })
  assert.deepEqual(stream.take(816), { kind: 'group', id: 6, x: 864, y: 176, count: 2, hardOnly: false })
  assert.deepEqual(stream.take(1232), { kind: 'enemy', id: 6, x: 1280, y: 48, hardOnly: false })
})

test('enemy page commands latch across lookahead, and records already inside the view are skipped', () => {
  const stream = new EnemyDataStream(Uint8Array.of(0x0f, 3, 0x1b, 0x86, 0x2b, 0x46, 0xff))
  assert.equal(stream.take(735), undefined)
  assert.equal(stream.take(735), undefined)
  assert.equal(stream.take(785), undefined) // first enemy is already inside the view; consume it
  assert.deepEqual(stream.take(785), { kind: 'enemy', id: 6, x: 800, y: 176, hardOnly: true })
  assert.equal(stream.take(785), undefined)
  assert.throws(() => new EnemyDataStream(Uint8Array.of(0x1e, 0xc2)).take(255), /Truncated enemy stream/)
})

test('rejected explicit frenzy records keep the slot and advance the stream in the same pass', () => {
  for (const [area, id, cooldown, firstSlot] of [
    [AreaType.Ground, FlyCheepCheepFrenzy, 0, 3],
    [AreaType.Ground, FlyCheepCheepFrenzy, 3, 0],
    [AreaType.Water, BBill_CCheep_Frenzy, 0, 3],
  ] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), areaType: area, objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x46, 0x80 | id, 0x46, Goomba, 0x6e, 0x25, 3, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    for (let slot = 0; slot < firstSlot; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + slot * 16, y: 160 }))
    enemies['frenzyTimer'] = cooldown
    attempt.scrollX = 65
    player.x = 105
    assert.equal(game.step()?.squareTwo, undefined)
    const first = enemies['slots'][firstSlot]
    const walker = enemies['slots'][firstSlot + 1]
    assert.ok(first !== undefined, 'initializer rejection does not clear the record flag')
    assert.ok(walker && typeof walker === 'object' && 'id' in walker && walker.id === Goomba && walker.x === 320)
    assert.deepEqual(enemies.entrance, { kind: 'entrance', world: 0, page: 3, areaPointer: 0x25, x: 352 })
    assert.deepEqual(enemies.sprites, [])
    const [fish] = enemies.flyingCheepCheeps
    if (id === FlyCheepCheepFrenzy) {
      assert.ok(fish === first && fish !== undefined)
      assert.deepEqual([fish.x, fish.y, fish.ySpeed, fish.boundBoxControl], [320, 104, 0, cooldown ? 0 : 9])
    } else {
      assert.equal(fish, undefined)
      assert.deepEqual(enemies.swimmingCheepCheeps, [])
    }

    attempt.scrollX = 100
    player.x = 140
    game.step()
    const bank = attempt['enemySpriteOffsets'][firstSlot]
    const draw = enemies.sprites.find(sprite => enemies.spriteOamOffset(sprite) === bank)
    if (fish) {
      assert.ok(draw?.fishFrame !== undefined)
      assert.deepEqual([draw.x, enemies.normalSpriteOamY(draw), draw.flipH], [220, 104, cooldown === 0])
      game.step()
      assert.ok(attempt.enemySprites.includes(draw))
    } else {
      assert.equal(draw, undefined)
      assert.equal(enemies['slots'][firstSlot], first)
    }
  }
})

test('slot five blocks ordinary records before lookahead or page changes', () => {
  let fallback = 0
  const positions: number[] = []
  const onFallback = () => fallback++
  const stream = new EnemyDataStream(Uint8Array.of(0x0f, 1, 0x46, Goomba, 0x4e, 0x25, 3, 0xff))
  const takeSpecial = (right: number) => stream.take(right, onFallback, undefined, { specialSlot: true, onPosition: x => positions.push(x) })
  assert.equal(takeSpecial(250), undefined)
  assert.equal(takeSpecial(320), undefined)
  assert.equal(fallback, 0)
  assert.deepEqual(positions, [])
  assert.deepEqual(stream.take(320), { kind: 'enemy', id: Goomba, x: 320, y: 96, hardOnly: false })
  assert.deepEqual(takeSpecial(320), { kind: 'entrance', x: 320, areaPointer: 0x25, world: 0, page: 3 })
  assert.equal(takeSpecial(320), undefined)
  assert.equal(fallback, 1, 'the terminator bypasses the sixth-slot record filter')
  assert.deepEqual(positions, [320], 'only the accepted entrance writes a position')
})

test('an explicit stop record holds its page latch until the right edge passes it', () => {
  for (const secondaryHardMode of [false, true]) {
    const stream = new EnemyDataStream(Uint8Array.of(0x48, 0xc0 | Stop_Frenzy, 0x68, 0x80 | Goomba, 0xff))
    const take = (right: number) => stream.take(right, undefined, undefined, { secondaryHardMode })
    const stop = { kind: 'enemy', id: Stop_Frenzy, x: 320, y: 128, hardOnly: true }
    assert.deepEqual(take(319), stop)
    if (secondaryHardMode) {
      assert.deepEqual(take(320), stop)
      assert.deepEqual(take(320), stop)
      assert.equal(take(321), undefined, 'the passed record consumes a slot attempt without dispatching')
    }
    assert.deepEqual(take(575), { kind: 'enemy', id: Goomba, x: 608, y: 128, hardOnly: false })
  }
})

test('an in-range stop retries without loading the following enemy until the camera passes it', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x48, 0x80 | Stop_Frenzy, 0x66, Goomba, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  const step = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step()
  }
  for (let tick = 0; tick < 2; tick++) {
    enemies['areaFrenzy'] = BBill_CCheep_Frenzy
    step(65)
    assert.equal(enemies['areaFrenzy'], undefined, 'the in-range stop ran again')
    assert.ok(enemies['slots'].every(slot => slot === undefined))
  }
  step(66)
  assert.equal(enemies['slots'][0], undefined)
  const walker = enemies['slots'][1]
  assert.ok(walker && typeof walker === 'object' && 'id' in walker && walker.id === Goomba && walker.x === 352)
  assert.deepEqual(enemies.sprites, [])
  step(116)
  assert.equal(attempt.enemySprites.length, 0)
  const [draw] = enemies.sprites
  assert.ok(draw && draw.x === 236)
  step(116)
  assert.equal(attempt.enemySprites[0], draw)
})

test('first Goomba waits through task seven and walks a half pixel per tick with eight-tick flips', () => {
  const enemies = new EnemySystem(resolveAreaData(0, 0).enemyData, flatGround())
  enemies.step(0, 0)
  enemies.step(49, 7)
  enemies.step(97, 0)
  assert.equal(enemies.sprites.length, 0) // newly initialized, not yet rendered

  const visible = []
  for (let frame = 0; frame < 5; frame++) {
    enemies.step(100, 0)
    visible.push({ ...enemies.sprites[0] })
  }
  assert.deepEqual(visible, [
    { x: 252, y: 192, flipH: false },
    { x: 251, y: 192, flipH: false },
    { x: 251, y: 192, flipH: false },
    { x: 250, y: 192, flipH: false },
    { x: 250, y: 192, flipH: true },
  ])
})

test('staged ordinary enemy artwork uses the initialized phase and still suppresses animation during freeze', () => {
  for (const [id, resting] of [[Goomba, false], [GreenKoopa, false], [BuzzyBeetle, false], [GreenKoopa, true]] as const) {
    const game = stagedStandingRetry({
      ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x6b, 0x80 | id, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    attempt.scrollX = 97
    player.x = 140
    game.step()
    const [enemy] = enemies['slots']
    assert.ok(enemy && 'shellChain' in enemy)
    if (resting) Object.assign(enemy, { state: 'stunned', intervalTimer: 4, xSpeed: 0 })
    attempt.scrollX = 128

    const pose = () => id === Goomba ? enemies.sprites[0].flipH : enemies.sprites[0].koopa
    const basePose = id === Goomba ? true : resting ? 'shell' : 'walk1'
    const alternate = id === Goomba ? false : resting ? 'wakingShell' : 'walk2'
    game.step()
    assert.deepEqual([enemies.sprites[0].x, pose()], [224, basePose])
    for (let phase = 173; phase <= 175; phase++) game.step()
    game.step()
    assert.deepEqual([enemies.sprites[0].x, pose()], [resting ? 224 : 222, alternate])

    const x = enemy.x
    player.growFromMushroom()
    game.step()
    assert.deepEqual([enemies.sprites[0].x, enemy.x, pose()], [x - 128, x, basePose])
    if (resting) assert.equal(enemy.intervalTimer, 4)
  }
})

test('Goombas reverse at a normal wall and fall when walking off the floor', () => {
  const data = resolveAreaData(0, 0).enemyData
  const solid = flatGround()
  const column = new Uint8Array(13)
  column[10] = 0x14
  column[11] = 0x54
  solid.writeColumn(20, column)
  const wall = new EnemySystem(data, solid)
  wall.step(97, 0)
  const positions: number[] = []
  for (let frame = 0; frame < 37; frame++) {
    wall.step(100, 0)
    if (frame >= 32) positions.push(wall.sprites[0].x + 100)
  }
  assert.deepEqual(positions, [336, 335, 336, 336, 337])

  const ledge = new BlockBuffer()
  column[10] = 0
  ledge.writeColumn(22, column)
  const falling = new EnemySystem(data, ledge)
  falling.step(97, 0)
  for (let frame = 0; frame < 33; frame++) falling.step(100, 0)
  assert.ok(falling.sprites[0].y > 192)
  for (let frame = 0; frame < 40; frame++) falling.step(100, 0)
  assert.equal(falling.sprites.length, 0)
})

test('an unsupported Goomba checks only its leading side before its first falling step', () => {
  for (const [x, speed, wallColumn, expectedSpeed, expectedX] of [
    [343, 8, 22, -8, 342], [343, 8, 21, 8, 343],
    [344, -8, 21, 8, 344], [344, -8, 22, -8, 343],
  ] as const) {
    const blocks = new BlockBuffer()
    blocks.setMetatile(wallColumn, 10, 0x14)
    const cues: number[] = []
    const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0xff), blocks, 0, cue => cues.push(cue))
    enemies.step(97, 0)
    const [walker] = enemies['slots']
    assert.ok(walker && 'shellChain' in walker)
    Object.assign(walker, { x, xSpeed: speed, xPositionFraction: 0x40, yPositionFraction: 0xa0 })

    enemies.step(128, 0)

    assert.deepEqual([walker.x, walker.xSpeed, walker.xPositionFraction], [expectedX, expectedSpeed, 0xc0])
    assert.deepEqual([walker.y, walker.ySpeed, walker.yMoveForce, walker.yPositionFraction], [184, 0, 0x3d, 0xa0])
    assert.deepEqual(cues, [])
  }
})

test('Goombas reverse only on odd ticks, once per overlap, and can collide again after separating', () => {
  const blocks = flatGround()
  const column = new Uint8Array(13)
  column[10] = 0x14
  column[11] = 0x54
  blocks.writeColumn(20, column)
  blocks.writeColumn(25, column)
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0x7b, 0x06, 0xff), blocks)
  enemies.step(97, 0)

  const checkpoints = new Map<number, number[]>([
    [39, [337, 349]], [41, [338, 348]], [43, [338, 349]], [45, [337, 350]],
    [64, [343, 360]], [120, [371, 381]], [123, [369, 382]], [133, [364, 380]],
  ])
  for (let frame = 2; frame <= 133; frame++) {
    enemies.step(135, 0)
    const expected = checkpoints.get(frame)
    if (expected !== undefined) assert.deepEqual(enemies.sprites.map(sprite => sprite.x + 135), expected)
  }
  assert.equal(enemies.score, 0)
})

test('a flattened Goomba keeps its enemy box but stays still when another hits it', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0x7b, 0x06, 0xff), flatGround())
  const player = new MarioPlayer(352, 166)
  player.state = PlayerState.Jumping
  player.ySpeed = 2
  enemies.step(97, 0)
  enemies.step(135, 0, player)
  for (let frame = 3; frame <= 13; frame++) enemies.step(135, 0)
  assert.deepEqual(enemies.sprites.map(sprite => sprite.x + 135), [352, 362])
  enemies.step(135, 0)
  assert.deepEqual(enemies.sprites.map(sprite => sprite.x + 135), [352, 363])
  assert.equal(enemies.sprites[0].flattened, true)
  assert.equal(enemies.score, 100)
})

test('World 1-1 includes a green Koopa at X=$6b0', () => {
  const stream = new EnemyDataStream(resolveAreaData(0, 0).enemyData)
  const records = Array.from({ length: 9 }, () => stream.take(1664))
  assert.ok(records.some(record => record?.kind === 'enemy' && record.id === 0 && record.x === 1712 && record.y === 176))
})

test('Koopa stomp stops its motion, and a later touch kicks the shell away at three pixels per tick', () => {
  for (const direction of [-1, 1]) {
    const blocks = flatGround()
    const player = new MarioPlayer(352, 161)
    const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80, 0xff), blocks, 0, cue => player.queueSquareOneCue(cue))
    player.state = PlayerState.Jumping
    player.ySpeed = 2
    enemies.step(97, 0, player)
    enemies.step(128, 0, player)
    assert.equal(enemies.sprites[0].koopa, 'walk2')
    assert.equal(enemies.score, 0)
    assert.equal(enemies.scorePopups[0]?.scoreCode, 1)
    assert.equal(player.ySpeed, -4)
    assert.equal(player.takeSquareOneCue(), Sfx_EnemyStomp)
    enemies.step(128, 0, player)
    enemies.step(128, 0, player)
    assert.deepEqual(enemies.sprites, [{ x: 224, y: 194, flipH: false, koopa: 'shell' }])
    assert.equal(enemies.score, 0) // original contact still latched
    assert.equal(enemies.scorePopups[0]?.scoreCode, 1)

    player.x = 320
    enemies.step(128, 0, player)
    enemies.step(128, 0, player)
    assert.equal(enemies.score, 0)
    player.x = 352 - direction * 8
    player.y = 176
    player.state = PlayerState.Falling
    player.ySpeed = 0
    player.step(blocks)
    assert.equal(player.state, PlayerState.Grounded)
    enemies.step(128, 0, player)
    assert.equal(enemies.score, 100)
    enemies.step(128, 0, player)
    assert.equal(player.takeSquareOneCue(), Sfx_EnemySmack)
    assert.equal(enemies.scorePopups[0]?.scoreCode, 3)
    enemies.step(128, 0, player)
    assert.equal(player.takeSquareOneCue(), undefined)
    assert.equal(enemies.sprites[0].x, 224 + direction * 3)
    assert.equal(enemies.score, 100)
    for (let frame = 10; frame <= 14; frame++) {
      enemies.step(128, 0, player)
      assert.equal(enemies.score, frame < 13 ? 100 : 500)
    }
    assert.equal(player.isDying, false)
  }
})

test('an early Koopa kick replaces the stomp popup but still uses the live stomp chain', () => {
  const player = new MarioPlayer(352, 161)
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80, 0xff), flatGround())
  player.state = PlayerState.Jumping
  player.ySpeed = 2
  enemies.step(97, 0, player)
  for (let frame = 2; frame <= 12; frame++) {
    if (frame === 3) player.x = 320
    if (frame === 6) {
      player.x = 344
      player.y = 176
    }
    if (frame === 7) player.x = 320
    enemies.step(128, 0, player)
    if (frame === 2) assert.equal(enemies.scorePopups[0]?.scoreCode, 1)
    if (frame === 6) assert.equal(enemies.scorePopups[0]?.scoreCode, 4)
    assert.equal(enemies.score, frame < 11 ? 0 : 500)
  }
})

test('riding a moving lift preserves the stomp chain for the next shell kick', () => {
  const player = new MarioPlayer(352, 161)
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80, 0x74, 0x2b, 0xff), flatGround())
  player.state = PlayerState.Jumping
  player.ySpeed = 2
  enemies.step(97, 0, player)
  enemies.step(128, 0, player)
  assert.equal(enemies.scorePopups[0]?.scoreCode, 1)
  enemies.step(156, 0)

  const [lift] = enemies.smallLifts
  player.x = lift.x + 6
  player.y = lift.y - 0x20
  player.ySpeed = 0
  player.state = PlayerState.Falling
  const boardingY = player.y
  enemies.step(156, 0, player)
  assert.deepEqual([player.state, player.y], [PlayerState.Grounded, boardingY - 1])
  enemies.step(156, 0, player)
  assert.equal(player.y, boardingY - 2)

  player.x = 344
  player.y = 176
  player.state = PlayerState.Falling
  enemies.step(128, 0, player)
  assert.equal(enemies.scorePopups[0]?.scoreCode, 4)
})

test('an untouched shell warns before reviving on the interval clock', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80, 0xff), flatGround())
  const player = new MarioPlayer(352, 161)
  player.ySpeed = 2
  enemies.step(97, 0, player)
  enemies.step(128, 0, player)
  let warned = false
  for (let frame = 3; frame <= 337; frame++) {
    enemies.step(128, 0)
    const sprite = enemies.sprites[0]
    warned ||= sprite.koopa === 'wakingShell'
    assert.equal(sprite.x, 224)
  }
  assert.equal(warned, true)
  enemies.step(128, 0)
  assert.equal(enemies.sprites[0].y, 184)
  assert.equal(enemies.sprites[0].flipH, true)
  enemies.step(128, 0)
  assert.equal(enemies.sprites[0].x, 223)
})

test('staged shells revive at the same interval edge but choose direction from the initialized frame', () => {
  for (const [id, intervals, wakePhase, fraction, speed, movedX, movedFraction] of [
    [GreenKoopa, 1, 192, 0xa0, 8, 353, 0x20],
    [BuzzyBeetle, 2, 213, 0x40, -8, 351, 0xc0],
  ] as const) {
    const game = stagedStandingRetry({
      ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x6b, 0x80 | id, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    attempt.scrollX = 97
    player.x = 140
    game.step()
    const [shell] = enemies['slots']
    assert.ok(shell && 'shellChain' in shell)
    Object.assign(shell, { state: 'stunned', intervalTimer: intervals, xSpeed: 0, xPositionFraction: fraction })
    attempt.scrollX = 128

    for (let phase = 172; phase < wakePhase; phase++) game.step()
    assert.deepEqual([shell.intervalTimer, shell.state, shell.x, shell.xPositionFraction], [1, 'stunned', 352, fraction])
    game.step()
    assert.deepEqual([game['frameCounter'], shell.intervalTimer, shell.state, shell.x, shell.xPositionFraction, shell.xSpeed],
      [wakePhase, 0, 'walking', 352, fraction, speed])
    assert.deepEqual([enemies.sprites[0].x, enemies.sprites[0].koopa], [224, id === GreenKoopa ? 'wakingShell' : 'shell'])

    game.step()
    assert.deepEqual([enemies.sprites[0].x, enemies.sprites[0].flipH, shell.x, shell.xPositionFraction],
      [224, speed < 0, movedX, movedFraction])
  }
})

test('primary mode replaces single and grouped Goombas and gives normal walkers the faster speed', () => {
  for (const [record, count, replaced] of [[0x86, 1, true], [0xb8, 3, true], [0x80, 1, false]] as const) {
    for (const hard of [false, true]) {
      const enemies = new EnemySystem(Uint8Array.of(0x6b, record, 0xff), flatGround(), 0,
        undefined, undefined, undefined, undefined, hard, hard)
      enemies.step(97, 0)
      enemies.step(160, 0)
      const start = enemies.sprites.map(sprite => sprite.x)
      assert.equal(start.length, count)
      assert.equal(enemies.sprites.every(sprite => sprite.buzzy === (hard && replaced ? true : undefined)), true)
      for (let i = 0; i < 4; i++) enemies.step(160, 0)
      assert.deepEqual(enemies.sprites.map(sprite => sprite.x), start.map(x => x - (hard ? 3 : 2)))
    }
  }
})

test('Buzzy Beetles consume fireballs without harm, then stomp and revive on the shorter hard-mode timer', () => {
  const blocks = flatGround()
  const player = new MarioPlayer(352, 161)
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0xff), blocks, 0,
    cue => player.queueSquareOneCue(cue), undefined, undefined, undefined, true, true)
  enemies.step(97, 0)
  player.ySpeed = 2
  enemies.step(128, 0, player)
  assert.equal(player.takeSquareOneCue(), Sfx_EnemyStomp)
  assert.equal(player.ySpeed, -4)
  assert.equal(enemies.score, 0)
  enemies.step(128, 0)
  assert.deepEqual(enemies.sprites, [{ x: 224, y: 194, flipH: false, koopa: 'shell', buzzy: true }])

  const shooter = new MarioPlayer(334, 180, 'fire')
  const shots = new FireballSystem(blocks, enemies)
  shots.step(1, 128, B_Button, shooter)
  shots.step(2, 128, B_Button, shooter)
  shots.step(3, 128, 0, shooter)
  assert.deepEqual(shots.sprites, [{ kind: 'explosion', x: 346, y: 188, frame: 0 }])
  assert.equal(enemies.score, 0)
  assert.equal(player.takeSquareOneCue(), undefined)
  for (let frame = 4; frame <= 232; frame++) {
    enemies.step(128, 0)
    assert.equal(enemies.sprites[0].koopa, 'shell')
    assert.equal(enemies.score, frame < 7 ? 0 : 100)
  }
  enemies.step(128, 0)
  assert.deepEqual(enemies.sprites, [{ x: 224, y: 192, flipH: false, koopa: 'walk1', buzzy: true }])
  for (let i = 0; i < 4; i++) enemies.step(128, 0)
  assert.equal(enemies.sprites[0].x, 227)
})

test('an explicit Buzzy Beetle can be knocked into a shell, kicked, and defeated by Star Mario', () => {
  const blocks = flatGround()
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x82, 0xff), blocks)
  enemies.step(97, 0)
  blocks.setMetatile(22, 11, STRUCK_BLOCK_METATILE)
  enemies.step(128, 0)
  blocks.setMetatile(22, 11, 0x54)
  enemies.step(128, 0)
  assert.equal(enemies.sprites[0].koopa, 'upsideDownShell')
  const player = new MarioPlayer(352, 157)
  enemies.step(128, 0, player)
  assert.equal(enemies.score, 0)
  assert.equal(enemies.scorePopups[0]?.scoreCode, 10)
  enemies.step(128, 0)
  assert.equal(enemies.sprites[0].koopa, 'upsideDownShell')
  player.x = 365
  player.y = 161
  player.startStarInvincibility()
  enemies.step(128, 0, player)
  assert.equal(enemies.score, 0)
  assert.equal(enemies.scorePopups[0]?.scoreCode, 2)
  assert.equal(enemies.hitByFireball(360, 178, 128, 365), false)
  for (let frame = 7; frame <= 12; frame++) {
    enemies.step(128, 0)
    assert.equal(enemies.score, frame < 11 ? 0 : 200)
  }
})

test('ordinary enemy floor probes start at Y $06 and can consume a marker across the collision bank seam', () => {
  for (const [x, y, hit] of [[96, 5, false], [96, 6, true], [352, 6, false]] as const) {
    const blocks = new BlockBuffer()
    const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0xff), blocks)
    enemies.step(97, 0)
    const [walker] = enemies['slots']
    assert.ok(walker && 'shellChain' in walker)
    blocks.setMetatile(22, 2, STRUCK_BLOCK_METATILE)
    Object.assign(walker, { x, y })

    enemies.step(x === 96 ? 0 : 128, 0)

    assert.equal(blocks.getMetatile(22, 2), hit ? 0 : STRUCK_BLOCK_METATILE, `X=${x}, Y=${y}`)
    assert.equal(walker.state, hit ? 'defeated' : 'walking')
    assert.equal(walker.yMoveForce, y === 5 ? 0 : 0x3d)
  }
})

test('ordinary enemy floor and side probes stop when Y plus $3e wraps at $c2', () => {
  for (const y of [0xc1, 0xc2]) {
    for (const floorMarker of [false, true]) {
      const blocks = new BlockBuffer()
      const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0xff), blocks)
      enemies.step(97, 0)
      const [walker] = enemies['slots']
      assert.ok(walker && 'shellChain' in walker)
      if (floorMarker) blocks.setMetatile(21, 11, STRUCK_BLOCK_METATILE)
      blocks.setMetatile(22, 11, 0x14)
      Object.assign(walker, { x: 343, y, xSpeed: 8 })

      enemies.step(128, 0)

      const probes = y === 0xc1
      if (floorMarker) {
        assert.equal(blocks.getMetatile(21, 11), probes ? 0 : STRUCK_BLOCK_METATILE)
        assert.equal(walker.state, probes ? 'defeated' : 'walking')
      } else {
        assert.deepEqual([walker.xSpeed, walker.yMoveForce], probes ? [-8, 0x3d] : [8, 0])
      }
    }
  }
})

test('ordinary enemy landing accepts Y nibbles $08 through $0c even while rising', () => {
  for (const [y, row, lands] of [[0xb7, 10, false], [0xb8, 11, true], [0xbc, 11, true], [0xbd, 11, false]] as const) {
    const blocks = new BlockBuffer()
    const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x86, 0xff), blocks)
    enemies.step(97, 0)
    enemies.step(128, 0)
    const [walker] = enemies['slots']
    assert.ok(walker && 'shellChain' in walker)
    blocks.setMetatile(22, row, 0x54)
    Object.assign(walker, { x: 346, y, ySpeed: -2, yMoveForce: 0x74, yPositionFraction: 0xa0 })

    enemies.step(128, 0)

    assert.deepEqual([walker.y, walker.ySpeed, walker.yMoveForce, walker.yPositionFraction],
      lands ? [0xb8, 0, 0, 0xa0] : [y - 1, -2, 0xb1, 0x14], `Y=${y.toString(16)}`)
  }
})

test('a falling Koopa faces Mario before its landing step, while a Goomba keeps its heading', () => {
  for (const [id, speed, playerX, landedSpeed, landedX] of [
    [GreenKoopa, -8, 260, 8, 256],
    [RedKoopa, 8, 256, -8, 255],
    [RedKoopa, -8, 252, -8, 255],
    [BuzzyBeetle, 8, 252, -8, 255],
    [Goomba, -8, 260, -8, 255],
    [Goomba, 8, 252, 8, 256],
  ] as const) {
    const blocks = new BlockBuffer()
    const enemies = new EnemySystem(Uint8Array.of(0x0b, 0x80 | id, 0xff), blocks)
    const player = new MarioPlayer(playerX, 112)
    enemies.step(0, 0)
    const [walker] = enemies['slots']
    assert.ok(walker && 'shellChain' in walker)
    enemies.step(80, 0, player)
    blocks.setMetatile(16, 11, 0x54)
    Object.assign(walker, {
      x: 256, y: 188, xSpeed: speed, xPositionFraction: 0x40,
      ySpeed: 2, yMoveForce: 0x74, yPositionFraction: 0xa0,
    })
    enemies.step(80, 0, player)
    assert.deepEqual([walker.x, walker.xSpeed, walker.xPositionFraction], [landedX, landedSpeed, 0xc0], `ID=${id}, Mario X=${playerX}`)
    assert.deepEqual([walker.y, walker.ySpeed, walker.yMoveForce, walker.yPositionFraction], [184, 0, 0, 0xa0])
  }
})

test('a red Koopa falls onto its first platform and reverses at the ledge instead of walking off', () => {
  const blocks = new BlockBuffer()
  for (let column = 20; column <= 23; column++) blocks.setMetatile(column, 11, 0x54)
  const red = new EnemySystem(Uint8Array.of(0x6a, 0x83, 0xff), blocks)
  const green = new EnemySystem(Uint8Array.of(0x6a, 0x80, 0xff), blocks)
  const frames = new Map([[2, [224, 168, true]], [16, [217, 184, true]], [83, [183, 184, true]], [84, [184, 184, false]]])
  red.step(97, 0)
  green.step(97, 0)
  for (let frame = 2; frame <= 110; frame++) {
    red.step(128, 0)
    green.step(128, 0)
    const sprite = red.sprites[0]
    const expected = frames.get(frame)
    if (expected) {
      assert.equal(sprite.red, true)
      assert.deepEqual([sprite.x, sprite.y, sprite.flipH], expected)
    }
  }
  assert.equal(red.sprites[0].y, 184)
  assert.ok(green.sprites[0] === undefined || green.sprites[0].y > 184)
})

test('red Koopa shells keep their color through the shared stomp and wake cycle', () => {
  const player = new MarioPlayer(352, 161)
  const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x83, 0xff), flatGround())
  player.state = PlayerState.Jumping
  player.ySpeed = 2
  enemies.step(97, 0, player)
  enemies.step(128, 0, player)
  assert.equal(enemies.score, 0)
  assert.equal(player.ySpeed, -4)
  enemies.step(128, 0)
  assert.deepEqual(enemies.sprites[0], { x: 224, y: 194, flipH: false, koopa: 'shell', red: true })
  for (let frame = 4; frame <= 338; frame++) enemies.step(128, 0)
  assert.equal(enemies.score, 100)
  assert.equal(enemies.sprites[0].red, true)
  assert.equal(enemies.sprites[0].y, 184)
  assert.match(enemies.sprites[0].koopa!, /^walk/)
})

test('kicked shells slow at ledges, rebound from walls in midair, and recover full speed on landing', () => {
  for (const wall of [false, true]) {
    const blocks = flatGround()
    for (let column = 20; column <= 22; column++) blocks.setMetatile(column, 7, 0x54)
    if (wall) blocks.setMetatile(24, 6, 0x54)
    const player = new MarioPlayer(352, 97)
    const enemies = new EnemySystem(Uint8Array.of(0x67, 0x80 | (wall ? RedKoopa : GreenKoopa), 0xff), blocks, 0,
      cue => player.queueSquareOneCue(cue))
    player.state = PlayerState.Jumping
    player.ySpeed = 2
    enemies.step(97, 0, player)
    const [shell] = enemies['slots']
    assert.ok(shell && 'shellChain' in shell)
    const advance = () => enemies.step(160, 0, player)
    advance()
    assert.equal(shell.state, 'stunned')
    assert.equal(player.takeSquareOneCue(), Sfx_EnemyStomp)
    Object.assign(player, { x: 324, y: 112, ySpeed: 0, state: PlayerState.Falling })
    player.step(blocks)
    player.x = 300
    for (let frame = 3; frame <= 5; frame++) advance()
    player.x = 344
    advance()
    assert.deepEqual([shell.state, shell.x, shell.y, player.takeSquareOneCue()], ['sliding', 355, 120, Sfx_EnemySmack])
    player.x = 300
    advance()
    advance()
    assert.deepEqual([shell.x, shell.y, shell.yMoveForce], [361, 120, 0])
    for (const expected of [
      [362, 120, 0x80, 0x3d],
      [364, 120, 0, 0x7a],
      [365, 120, 0x80, 0xb7],
      [367, 121, 0, 0xf4],
      [368, 122, 0x80, 0x31],
    ]) {
      advance()
      assert.deepEqual([shell.x, shell.y, shell.xPositionFraction, shell.yMoveForce], expected)
      assert.equal(shell.xSpeed, 0x30)
    }
    advance()
    assert.deepEqual([shell.x, shell.y, shell.xSpeed, shell.xPositionFraction, player.takeSquareOneCue()],
      [wall ? 367 : 370, 123, wall ? -0x30 : 0x30, 0, wall ? Sfx_Bump : undefined])

    for (let frame = 15; frame <= 36; frame++) {
      advance()
      assert.equal(player.takeSquareOneCue(), wall && frame === 16 ? Sfx_Bump : undefined)
      if (wall && frame === 15) assert.deepEqual([shell.x, shell.xPositionFraction, shell.xSpeed], [365, 0x80, -0x30])
      if (wall && frame === 16) assert.deepEqual([shell.x, shell.y, shell.xSpeed], [367, 126, 0x30])
    }
    assert.deepEqual([shell.x, shell.y, shell.ySpeed, shell.yMoveForce], [wall ? 397 : 403, 186, 3, 0x3d])
    const previousX = shell.x
    advance()
    assert.deepEqual([shell.state, shell.y, shell.ySpeed, shell.yMoveForce, shell.x - previousX, enemies.score],
      ['sliding', 184, 0, 0, 3, 400])
    assert.equal(!!enemies.sprites[0].red, wall)
  }
})

test('enemy group records spawn 2- and 3-enemy Goomba/Koopa packs at both heights and substitute Buzzy Beetles in PrimaryHardMode', () => {
  // $37-$3a: 2/3 Goombas at low ($b0) / high ($70); $3b-$3e: 2/3 Green Koopas at low / high.
  const normal = new EnemySystem(Uint8Array.of(0x40, 0x80 | 0x38, 0xff), flatGround(), 0)
  normal.step(50, 0)
  normal.step(120, 0)
  assert.equal(normal.sprites.length, 3)
  assert.ok(normal.sprites.every(g => g.koopa === undefined))

  const hard = new EnemySystem(Uint8Array.of(0x40, 0x80 | 0x39, 0xff), flatGround(), 0, undefined, AreaType.Ground, undefined, undefined, false, true)
  hard.step(50, 0)
  hard.step(120, 0)
  assert.equal(hard.sprites.length, 2)
  assert.ok(hard.sprites.every(k => k.buzzy === true))

  const koopaPack = new EnemySystem(Uint8Array.of(0x40, 0x80 | 0x3c, 0xff), flatGround(), 0)
  koopaPack.step(50, 0)
  koopaPack.step(120, 0)
  assert.equal(koopaPack.sprites.length, 3)
  assert.ok(koopaPack.sprites.every(k => k.koopa !== undefined && !k.buzzy && !k.red))
})
