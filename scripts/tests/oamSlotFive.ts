import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { AreaType } from '../../src/areaParser'
import { resolveAreaData } from '../../src/areaPointer'
import { BlockBuffer, STRUCK_BLOCK_METATILE, VINE_METATILE } from '../../src/blockBuffer'
import { Sfx_Blast, Sfx_BowserFlame, Sfx_Bump, Sfx_EnemySmack, Sfx_EnemyStomp, Sfx_ExtraLife, Sfx_GrowPowerUp, Sfx_PowerUpGrab } from '../../src/constants/bitmasks'
import { Sfx_GrowVine } from '../../src/constants/bitmasks'
import { A_Button, Left_Dir, Right_Dir } from '../../src/constants/gameConstants'
import { BBill_CCheep_Frenzy, Bowser, BulletBill_FrenzyVar, Fireworks, FlyCheepCheepFrenzy, Goomba, LongFirebar, PiranhaPlant, Spiny, Stop_Frenzy } from '../../src/constants/enemyIds'
import { EnemySystem } from '../../src/enemies'
import { PowerUpSlot } from '../../src/powerUps'
import { FloatingScore } from '../../src/scorePopup'
import { decodeTile } from '../../src/chrDecoder'
import { MarioPlayer, PlayerState } from '../../src/player'
import { GroundPaletteData } from '../../src/constants/palettes'
import { resolvePalettes } from '../../src/paletteModel'
import { evaluateSpriteScanlines, normalEnemyEntries, spritePairEntries } from '../../src/spriteEvaluation'
import { composeFlagpoleTiles, composePowerUpTiles, composeVineTiles, paintSpriteLayers, queueSpriteRows, renderJumpspring, renderVineTile, type SpriteLayer } from '../../src/spriteRenderer'
import { WorldOneGame } from '../../src/worldOneGame'
import { flatGround, slotFiveBowserFixture, streamedCastleFlagFixture, primeRaisedCastleFlag } from './helpers'

function slotFiveLinkedBowserFixture() {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0x80 | Bowser, 0xff),
  })
  const { attempt, attempt: { enemies, player, blockObjects } } = game
  const { powerUp } = blockObjects
  const stepAt = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step()
  }
  for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + slot * 16, y: 160 }))
  enemies['eraseSlot'](3)
  stepAt(65)
  const boss = enemies.bowser
  assert.ok(boss?.rearSlot === 5)
  powerUp.retainDisplacedMotion({ frameTimer: 8, xSpeed: -16, ySpeed: -3, movingDirection: Left_Dir,
    xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  powerUp.intervalTimer = 7
  return { game, attempt, enemies, player, blockObjects, powerUp, stepAt, boss }
}

function slotFiveFlagpoleFixture(column = 23) {
  const fixture = slotFiveLinkedBowserFixture()
  fixture.attempt['claimFlagpoleSlot'](column)
  assert.equal(fixture.enemies['specialSlotFlagOverride'], 0x84)
  return fixture
}

function releasedSlotFiveFlagpoleFixture(keepFront = false, column = 23) {
  const fixture = slotFiveFlagpoleFixture(column)
  const { attempt, enemies, stepAt, boss } = fixture
  if (keepFront) boss.disguise = Goomba
  else enemies['eraseSlot'](3)
  stepAt(124)
  assert.equal(enemies['specialSlotFlagOverride'], 0x84)
  enemies['eraseSlot'](4)
  stepAt(124)
  assert.equal(enemies['specialSlotFlagOverride'], 0)
  if (!keepFront) {
    assert.ok(enemies.spawnPiranhaPlant({ x: 640, y: 160 }))
    assert.equal(enemies['findDuplicateSlot'](4), 5)
  }
  assert.equal(attempt['flagpoleOwnsSlot'], true)
  assert.equal(attempt.flagpoleSprite?.y, 48)
  return fixture
}

function plainSlotFiveBowserFixture(game?: WorldOneGame) {
  const fixture = slotFiveBowserFixture(game)
  const { enemies, blockObjects, boss, stepAt } = fixture
  blockObjects.powerUp.spawn(368, 112)
  stepAt(124)
  const copy = enemies['slots'][5]
  assert.ok(copy && typeof copy === 'object' && 'bowser' in copy && copy.bowser === boss)
  return { ...fixture, copy }
}

function bowserFireworkPickupFixture(kind: 'star' | 'extraLife', enemyData = Uint8Array.of(0x0f, 2, 0x48, Bowser, 0xff)) {
  const game = streamedCastleFlagFixture(false, enemyData)
  const { attempt, attempt: { enemies, player, blockObjects } } = game
  const { powerUp } = blockObjects
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  assert.equal(enemies.castleFlagSlot, 0)
  for (let slot = 1; slot < 4; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + slot * 16, y: 160 }))
  attempt.scrollX = 321
  player.x = 361
  game.step(0, true)
  const boss = enemies.bowser
  assert.ok(boss?.frontSlot === 4 && boss.rearSlot === 5)
  enemies['eraseSlot'](5)
  boss.disguise = Goomba
  boss.movingDirection = Left_Dir
  boss.fireBreathTimer = 0x40
  attempt.scrollX = 300
  player.x = 340
  powerUp.spawn(348, 192, kind)
  const item = powerUp['item']
  assert.ok(item)
  item.state = 0x80
  game['frameCounter'] = 1
  assert.equal(game.step(0, true)?.squareTwo, Sfx_PowerUpGrab)
  const pending = powerUp['popup']
  const pickup = powerUp.scorePopup
  assert.ok(pending && pickup)
  return { game, attempt, enemies, player, blockObjects, boss, pending, pickup }
}

function slotFiveBillPickupFixture(kind: 'star' | 'extraLife',
  game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })) {
  const { attempt, attempt: { enemies, player, blockObjects } } = game
  const { powerUp } = blockObjects
  attempt.scrollX = 160
  player.x = 200
  for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 512 + slot * 16, y: 160 }))
  powerUp.spawn(208, 192, kind)
  const item = powerUp['item']
  assert.ok(item)
  item.state = 0x80
  game['frameCounter'] = 1
  assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
  const pickup = powerUp.scorePopup
  const pending = powerUp['popup']
  assert.ok(pickup && pending)
  return { game, attempt, enemies, player, blockObjects, powerUp, pickup, pending }
}

function queuedBillPickupFixture(kind: 'star' | 'extraLife', cooldown: number, game?: WorldOneGame) {
  const fixture = slotFiveBillPickupFixture(kind, game)
  const { attempt, enemies, pickup, pending } = fixture
  enemies['frenzyTimer'] = cooldown
  enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
  fixture.game.step()
  const reservation = enemies['slots'][5]
  assert.ok(reservation && typeof reservation === 'object' && 'id' in reservation && reservation.id === BBill_CCheep_Frenzy)
  assert.equal('scorePopup' in reservation && reservation.scorePopup, pending)
  assert.equal(attempt.pickupScoreSprite, pickup)
  assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }])
  return { ...fixture, reservation }
}

function streamedJumpspringFixture(full: boolean): WorldOneGame {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0x86, 0x8b, 0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt, attempt: { enemies, player } } = game
  attempt.scrollX = 160
  player.x = 200
  if (full) for (let slot = 0; slot < 5; slot++) {
    assert.equal(enemies.spawnPiranhaPlant({ x: 512 + slot * 16, y: 160 }), true)
  }
  return game
}

function slotFiveVineWithKoopaPopup(enemyData = Uint8Array.of(0xff), objectData = Uint8Array.of(0xfd)) {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData, enemyData,
  })
  const { attempt, attempt: { enemies, player, blockObjects } } = game
  const { powerUp } = blockObjects
  const step = (camera = 65, playerX = camera + 40) => {
    attempt.scrollX = camera
    player.x = playerX
    game.step()
  }
  powerUp.retainDisplacedMotion({ frameTimer: 7, xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  powerUp.rearmFromOrdinarySlot(false, { x: 192, y: 121 })
  powerUp.intervalTimer = 7
  attempt['parser'].blockBuffer.setMetatile(12, 7, STRUCK_BLOCK_METATILE)
  game['intervalControl'] = 10
  step()
  const koopa = enemies['slots'][5]
  assert.ok(koopa && typeof koopa === 'object' && 'retainedSlotKoopa' in koopa && koopa.retainedSlotKoopa)
  const retainedKoopa = koopa.retainedSlotKoopa
  assert.ok(retainedKoopa.scorePopup)

  enemies.spawnVine(224, 192)
  const vine = enemies['slots'][5]
  assert.ok(vine && 'height' in vine)
  vine.height = 7
  game['frameCounter'] = 1
  game['intervalControl'] = 0
  step()
  const draw = enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
  const [vinePopup] = enemies.scorePopups
  assert.ok(draw && vinePopup?.scoreCode === 1 && vine.tailSlot === 0)
  return { game, attempt, enemies, blockObjects, powerUp, step, retainedKoopa, vine, draw, vinePopup }
}

function liveSlotFiveFireworkBeforeCompletion() {
  const game = streamedCastleFlagFixture(false)
  const { attempt, attempt: { enemies, player, blockObjects } } = game
  const { powerUp } = blockObjects
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  powerUp.spawn(288, 112, 'flower')
  const previous = powerUp['item']
  assert.ok(previous)
  Object.assign(previous, { xSpeed: -0x20, ySpeed: -2, movingDirection: Left_Dir,
    xPositionFraction: 0x95, yPositionFraction: 0x98, yMoveForce: 0x68, intervalTimer: 7 })
  powerUp.displace(true)
  for (let slot = 1; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + slot * 16, y: 160 }))
  primeRaisedCastleFlag(attempt)
  attempt.fireworksRemaining = 1
  game.step()
  for (let tick = 1; tick < 24; tick++) game.step()
  const burst = attempt['fireworks'].get(5)
  const [staged] = attempt['nextFireworkSprites']
  assert.ok(burst && staged)
  assert.deepEqual([burst.frame, burst.timer], [2, 1])
  return { game, attempt, enemies, player, blockObjects, powerUp, burst, staged }
}

function slotFiveFireworkPickupFixture(kind: 'star' | 'extraLife', game = streamedCastleFlagFixture(false)) {
  const { attempt, attempt: { enemies, blockObjects } } = game
  const { powerUp } = blockObjects
  attempt['columnStream'].step(32, false)
  game.step()
  assert.equal(enemies.castleFlagSlot, 0)
  for (let slot = 1; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + slot * 16, y: 160 }))
  powerUp.spawn(208, 192, kind)
  const item = powerUp['item']
  assert.ok(item)
  item.state = 0x80
  game['frameCounter'] = 1
  assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
  const pending = powerUp['popup']
  const pickup = powerUp.scorePopup
  assert.ok(pending && pickup)
  return { game, attempt, enemies, blockObjects, powerUp, pending, pickup }
}

function queueAreaFixtureColumn(attempt: WorldOneGame['attempt'], target: number): void {
  const stream = attempt['columnStream']
  const parser = attempt['parser']
  const column = () => parser.currentPageLoc * 16 + parser.currentColumnPos
  const distance = target - column()
  stream.step(distance * 16, false)
  for (let tick = 0; tick < distance * 4 && column() < target; tick++) {
    stream.upload()
    stream.step(0)
  }
  assert.equal(column(), target)
}

function twoCastleFlagsFixture(reserveMiddleSlot = false) {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0x6f, 0xa6, 0xef, 0x26, 0xfd),
    enemyData: Uint8Array.of(0xff),
  })
  const { attempt, attempt: { enemies, player } } = game
  const step = (camera: number, eventMusicActive = false) => {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step(0, eventMusicActive)
  }
  attempt['columnStream'].step(32, false)
  step(160)
  step(160)
  if (reserveMiddleSlot) assert.ok(enemies.spawnPiranhaPlant({ x: 640, y: 160 }))
  attempt['columnStream'].step(128, false)
  for (let tick = 0; tick < 40 && attempt['parser'].castleFlagColumn !== 32; tick++) step(225)
  assert.equal(attempt['parser'].castleFlagColumn, 32)
  assert.equal(enemies.castleFlagSlot, reserveMiddleSlot ? 2 : 1)
  return { game, attempt, enemies, step }
}

function loweredCastleFlagAfterCallerMovement() {
  const game = streamedCastleFlagFixture(true, Uint8Array.of(0xe8, 0xae, 0xf8, 0x2e, 0xff))
  const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  assert.equal(enemies.castleFlagSlot, 5)
  attempt['castleFlagY'] = 0x71
  attempt.castleFlagTask = 'flagRaised'
  attempt.fireworksRemaining = 1
  powerUp.retainDisplacedMotion({ ySpeed: 2 })
  enemies['eraseSlot'](0)
  attempt.scrollX = 225
  player.x = 265
  game.step()
  const alias = powerUp['item']
  assert.ok(alias)
  alias.state = 0x11
  game['frameCounter'] = 3
  game.step()
  game.step()
  game.step()
  assert.deepEqual([alias.x, alias.y, attempt.castleFlagSprite?.y], [386, 0x72, 0x72])
  return { game, attempt, enemies, powerUp }
}

function rearmSpentFirework(kind: 'star' | 'mushroom' | 'extraLife' = 'star') {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf8, 0xae, 0xff))
  const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  powerUp.spawn(200, 128, kind)
  powerUp.displace()
  for (let slot = 1; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + slot * 16, y: 160 }))
  primeRaisedCastleFlag(attempt)
  attempt.fireworksRemaining = 1
  game.step()
  for (let tick = 0; tick < 24; tick++) game.step()
  assert.equal(game.score, 500)

  enemies['eraseSlot'](1)
  attempt.scrollX = 241
  player.x = 281
  game.step()
  const item = powerUp['item']
  const burst = attempt['fireworks'].get(5)
  assert.ok(item && burst)
  return { game, attempt, enemies, player, powerUp, item, burst }
}

test('Bowser alone can reserve the sixth slot when all ordinary slots are occupied', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
  for (const x of [350, 370, 390, 410]) assert.equal(enemies.spawnPiranhaPlant({ x, y: 160 }), true)
  enemies.step(50, 0)
  assert.deepEqual([enemies.bowser?.frontSlot, enemies.bowser?.rearSlot], [4, 5])
  assert.equal(enemies.pipePlants.length, 4)
  assert.equal(enemies.spawnPiranhaPlant({ x: 430, y: 160 }), false)
})

test('linked enemies wait for a real duplicate slot instead of sharing an item or flag bank', () => {
  const base = resolveAreaData(0, 0)
  for (const id of [Bowser, LongFirebar]) {
    for (const [flag, occupied] of [[false, 3], [false, 4], [true, 4]] as const) {
      const game = new WorldOneGame({
        ...base, objectData: flag ? Uint8Array.of(0x6d, 0x41, 0xfd) : Uint8Array.of(0xfd),
        enemyData: Uint8Array.of(0x48, 0x80 | id, 0xff),
      })
      const { attempt } = game
      const { enemies, player, blockObjects: { powerUp } } = attempt
      for (let slot = 0; slot < occupied; slot++) {
        assert.equal(enemies.spawnPiranhaPlant({ x: 512 + slot * 16, y: 160 }), true)
      }
      attempt.scrollX = 65
      player.x = 105
      if (flag) {
        assert.ok(attempt.flagpole)
      } else {
        powerUp.spawn(208, 112, 'flower')
        assert.ok(powerUp['item'])
        powerUp['item'].state = 6
      }
      const linkedSlots = () => id === Bowser
        ? enemies.bowser && [enemies.bowser.frontSlot, enemies.bowser.rearSlot]
        : enemies.longFirebars[0] && [enemies.longFirebars[0].frontSlot, enemies.longFirebars[0].duplicateSlot]
      game.step()
      if (occupied === 3) {
        assert.deepEqual(linkedSlots(), [3, 4])
        assert.equal(powerUp.occupied, true)
        continue
      }
      assert.equal(linkedSlots(), undefined)
      assert.equal(enemies['slots'][4], undefined)
      if (flag) {
        game.step()
        assert.ok(attempt.flagpoleSprite)
        assert.equal(linkedSlots(), undefined)
        continue
      }
      const staged = powerUp.sprite
      assert.ok(staged)
      powerUp.displace()
      game.step()
      assert.deepEqual(linkedSlots(), [4, 5])
      assert.deepEqual(attempt.powerUpSprite, { ...staged, x: staged.x - 65 })
      assert.equal(attempt.enemySprites.some(draw => draw.bowserPose || draw.firebar), false)
      assert.equal(enemies['slots'][5], enemies['slots'][4])
    }
  }
})

test('Bowser reclaims slot five and runs another pass only if the replacement wrote a plain flag', () => {
  const base = resolveAreaData(0, 0)
  for (const [replacement, plain] of [
    ['item', true], ['vine', true], ['castleFlag', true], ['spring', false], ['flagpole', false],
  ] as const) {
    const game = new WorldOneGame({
      ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xad, 0xff),
    })
    const { attempt } = game
    const { enemies, player, blockObjects } = attempt
    for (let slot = 0; slot < 4; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 512 + slot * 16, y: 160 }), true)
    attempt.scrollX = 65
    player.x = 105
    game.step()
    const boss = enemies.bowser
    assert.ok(boss?.rearSlot === 5)
    attempt.scrollX = 124
    player.x = 164
    game.step()
    const outgoing = enemies.sprites.find(draw => draw.bowserPose?.startsWith('rear'))
    assert.ok(outgoing)
    boss.movingDirection = Left_Dir
    player.growFromMushroom()

    if (replacement === 'item') {
      assert.equal(blockObjects.tryHit(23, 5, 0xc1), 'bumped')
      assert.ok(blockObjects.powerUp['item'])
      blockObjects.powerUp['item'].state = 6
    } else if (replacement === 'vine') enemies.spawnVine(368, 112)
    else if (replacement === 'castleFlag') assert.equal(enemies.reserveCastleFlagSlot(368), 5)
    else if (replacement === 'spring') enemies.spawnJumpspring({ x: 368, y: 112 })
    else attempt['claimFlagpoleSlot'](23)
    assert.notEqual(enemies['slots'][5], boss)
    game.step()
    assert.ok(attempt.enemySprites.includes(outgoing))
    assert.equal(enemies['slots'][5] === boss, !plain, replacement)
    assert.equal(blockObjects.powerUp.occupied, false)
    assert.equal(enemies.castleFlagSlot, undefined)
    assert.equal(attempt['flagpoleOwnsSlot'], false)
    assert.equal(enemies.sprites.some(draw => draw.jumpspringFrame !== undefined), false)
    assert.equal(enemies.sprites.some(draw => draw.vineHeight !== undefined), false)
    const bank = attempt['enemySpriteOffsets'][5]
    const x = 0x100 + ((boss.x + 16) & 0xff) - 124
    const y = (boss.y + 8) & 0xff
    const draws = enemies.sprites.filter(draw => draw.bowserPose && enemies.spriteOamOffset(draw) === bank)
    assert.deepEqual(draws.map(draw => [draw.x, draw.y, draw.bowserPose]),
      plain ? [[x, y, 'rear'], [x, y, 'front'], [x + 16, y + 8, 'rear']] : [[x, y, 'rear']], replacement)
    const rear = draws.at(-1)
    assert.ok(rear)
    assert.equal(enemies.linkedTileOwners.get(bank), rear)
    game.step()
    assert.ok(attempt.enemySprites.includes(rear))
    assert.equal(attempt.linkedTileOwners.get(bank), rear)
    assert.equal(attempt.powerUpSprite, undefined)

    for (let hit = 0; hit < 5; hit++) assert.equal(enemies.hitByFireball(boss.x, boss.y + 4, 124, player.x), true)
    assert.equal(boss.disguise, Goomba)
    if (!plain) enemies.spawnVine(240, 112)
    enemies.spawnJumpspring({ x: 240, y: 112 })
    const spring = enemies['slots'][5]
    assert.ok(spring)
    assert.notEqual(spring, boss)
    game.step()
    assert.equal(enemies['slots'][5], spring)
    boss.y = 0x100
    game.step()
    assert.equal(enemies.bowser, undefined)
    assert.equal(enemies['slots'][5], spring)
    game.step()
    assert.ok(attempt.enemySprites.some(draw => draw.jumpspringFrame !== undefined))
    assert.equal(attempt.enemySprites.some(draw => draw.bowserPose || draw.bowserDisguise !== undefined), false)
  }
})

test('an incremented slot-five duplicate follows its new link after Bowser retires', () => {
  for (const [front, replacement] of [[4, 'none'], [4, 'spring'], [4, 'flagpole'], [3, 'spring']] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x48, 0xad, 0xc7, LongFirebar, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    for (let slot = 0; slot < 5; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 624 + slot * 16, y: 160 }), true)
    enemies['eraseSlot'](front)
    stepAt(65)
    stepAt(124)
    const boss = enemies.bowser
    assert.ok(boss?.rearSlot === 5 && boss.frontSlot === front)
    boss.movingDirection = Left_Dir
    boss.bodyControls |= 0x80
    if (replacement === 'spring') enemies.spawnJumpspring({ x: 368, y: 112 })
    else if (replacement === 'flagpole') attempt['claimFlagpoleSlot'](23)
    stepAt(124)
    const bank = attempt['enemySpriteOffsets'][5]
    const stagedRear = enemies.sprites.find(sprite => sprite.bowserPose?.startsWith('rear'))
    assert.ok(stagedRear && enemies.linkedTileOwners.get(bank) === stagedRear)
    for (let hit = 0; hit < 5; hit++) assert.equal(enemies.hitByFireball(boss.x, boss.y + 4, 124, player.x), true)
    assert.equal(boss.disguise, Goomba)
    boss.y = 0x100
    stepAt(124)
    assert.equal(attempt.linkedTileOwners.get(bank), stagedRear, 'clearing a flag does not change the pending upload')
    assert.equal(enemies.bowser, undefined)
    assert.equal(enemies['slots'][5] === boss, replacement !== 'none')
    assert.equal(enemies.sprites.some(sprite => sprite.bowserPose), false)

    // The next linked enemy needs slot five: the former front is its only free ordinary slot.
    stepAt(172)
    assert.equal(enemies.longFirebars.length, replacement === 'none' ? 1 : 0)
    if (front === 3) {
      const nextLink = enemies['slots'][4]
      assert.ok(nextLink)
      enemies['eraseSlot'](4)
      stepAt(124)
      assert.equal(enemies['slots'][5], undefined, '$83 -> $84 follows slot four, rather than the former front')
      stepAt(172)
      assert.equal(enemies.longFirebars.length, 1)
    }
  }
})

test('a spring that loses its high-bit link keeps its timers and can be rearmed by an ordinary power-up record', () => {
  for (const rearm of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x48, 0x80 | Bowser, 0xd8, 0x2e, 0xff),
    })
    const { attempt, attempt: { enemies, player, blockObjects } } = game
    const { powerUp } = blockObjects
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + slot * 16, y: 160 }))
    enemies['eraseSlot'](3)
    stepAt(65)
    assert.equal(enemies.bowser?.rearSlot, 5)
    powerUp.retainDisplacedMotion({ frameTimer: 8, xSpeed: -16, ySpeed: -3, movingDirection: Left_Dir,
      xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
    powerUp.intervalTimer = 7
    enemies.spawnJumpspring({ x: 368, y: 112 })
    const spring = enemies['slots'][5]
    assert.ok(spring && 'fixedY' in spring)
    assert.equal(enemies['specialSlotFlagOverride'], 0x84)
    enemies['eraseSlot'](3)
    stepAt(124)
    assert.equal(enemies['slots'][5], spring, 'the incremented link still points to slot four')
    enemies['eraseSlot'](4)
    stepAt(124)
    assert.equal(enemies['slots'][5], undefined)
    assert.ok(!enemies.sprites.some(sprite => sprite.jumpspringFrame !== undefined))
    assert.equal(powerUp.intervalTimer, 7)
    assert.equal(powerUp.enemyFrameTimer, 6)

    if (rearm) {
      stepAt(177)
      assert.equal(enemies['slots'][5], spring, 'the physical spring ID and fixed position survive the flag clear')
      assert.ok(enemies.sprites.some(sprite => sprite.jumpspringFrame === 0 && sprite.y === 112))
    } else {
      assert.equal(blockObjects.tryHit(16, 5, 0x57), 'bumped')
      stepAt(124)
      assert.ok(!enemies.sprites.some(sprite => sprite.jumpspringFrame !== undefined))
    }
    const item = powerUp['item']
    assert.ok(item)
    assert.deepEqual([item.x, item.y, item.xSpeed, item.ySpeed], rearm ? [368, 112, 112, -3] : [256, 103, 112, -3])
    assert.deepEqual([item.xPositionFraction, item.yPositionFraction, item.yMoveForce, item.intervalTimer, powerUp.enemyFrameTimer],
      [0x95, 0xb0, 0x6c, 7, 5])
  }
})

test('a flagpole whose high-bit link clears still slides by ID and passes motion to the block Star', () => {
  const { game, attempt, player, blockObjects, powerUp, stepAt } = releasedSlotFiveFlagpoleFixture()
  const pole = attempt.flagpole
  assert.ok(pole)
  player.y = 0x68
  pole.grab(player.y)
  player.grabFlagpole(pole.x, attempt.scrollX)
  stepAt(124)
  assert.equal(pole.flagY, 50)
  const lastFlag = attempt['nextFlagpoleSprite']
  assert.ok(lastFlag)
  assert.equal(blockObjects.tryHit(16, 5, 0x57), 'bumped')
  assert.equal(attempt['flagpoleOwnsSlot'], false)
  const star = powerUp['item']
  assert.ok(star)
  assert.deepEqual([star.xSpeed, star.ySpeed, star.xPositionFraction, star.yPositionFraction, star.yMoveForce],
    [-16, -3, 0x95, 0xaf, 0x6c])
  assert.deepEqual([star.intervalTimer, powerUp.enemyFrameTimer], [7, 5])
  stepAt(124)
  assert.equal(attempt.flagpoleSprite, lastFlag)
  stepAt(124)
  assert.equal(attempt.flagpoleSprite, undefined)
  assert.equal(game.score, 0)
})

test('a frenzy write to the released flagpole slot stops new flag staging, even if initialization is rejected', () => {
  const { attempt, enemies, powerUp, stepAt } = releasedSlotFiveFlagpoleFixture()
  assert.ok(enemies.spawnPiranhaPlant({ x: 656, y: 160 }))
  const staged = attempt['nextFlagpoleSprite']
  assert.ok(staged)
  enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
  enemies['frenzyTimer'] = 2
  stepAt(124)
  assert.equal(enemies['frenzyIdAtSlot'](5), BBill_CCheep_Frenzy)
  assert.equal(attempt.flagpoleSprite, staged)
  assert.equal(attempt['nextFlagpoleSprite'], undefined)
  assert.deepEqual([powerUp.enemyFrameTimer, powerUp.intervalTimer], [5, 7])
})

test('Bowser copies over a released flagpole without activating slot five or losing its page or motion', () => {
  const { game, attempt, enemies, player, blockObjects, powerUp, stepAt, boss } = releasedSlotFiveFlagpoleFixture(true, 39)
  stepAt(380)
  const flag = attempt['nextFlagpoleSprite']
  assert.ok(flag && flag.x === 236)
  boss.disguise = undefined
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  player.growFromMushroom()

  stepAt(380)
  assert.equal(attempt.flagpoleSprite, flag)
  const position = boss.rearPosition(616)
  const copied = enemies['unreservedBowserRears'].get(5)
  assert.ok(copied && enemies['bowserIdAtSlot'](5) === copied)
  assert.equal(attempt['nextFlagpoleSprite'], undefined)
  assert.equal(enemies['slots'][5], undefined)
  const motion = enemies['retiredEnemyMotion'][5]
  assert.ok(motion)
  assert.deepEqual([motion.x, motion.y], [position.x, position.y])
  assert.deepEqual([motion.xSpeed, motion.ySpeed, motion.xPositionFraction, motion.yPositionFraction, motion.yMoveForce],
    [-16, -3, 0x95, 0xb0, 0x6c])
  const bank = attempt['enemySpriteOffsets'][5]
  const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === bank)
  assert.deepEqual(draws.map(({ x, y }) => [x, y]), [[position.x - 380, position.y]])

  stepAt(380)
  assert.equal(attempt.flagpoleSprite, undefined)
  assert.ok(attempt.enemySprites.includes(draws[0]))
  const next = enemies['retiredEnemyMotion'][5]
  assert.deepEqual([next?.x, next?.y, next?.ySpeed], [position.x, position.y, -3], 'the second copy still reads the pole page')
  assert.equal(enemies['slots'][5], undefined)
  assert.equal(blockObjects.tryHit(26, 5, 0x57), 'bumped')
  assert.deepEqual(powerUp.motionSpeeds, { xSpeed: -16, ySpeed: -3 })
  assert.deepEqual([powerUp.enemyFrameTimer, powerUp.intervalTimer, game.score], [5, 7, 0])
})

test('Bowser copies over a still-linked flagpole without resetting its motion, timers, or link', () => {
  const { attempt, enemies, player, blockObjects, powerUp, stepAt, boss } = slotFiveFlagpoleFixture(39)
  boss.disguise = Goomba
  stepAt(380)
  const flag = attempt['nextFlagpoleSprite']
  assert.ok(flag && flag.x === 236)
  boss.disguise = undefined
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  player.growFromMushroom()

  stepAt(380)
  assert.equal(attempt.flagpoleSprite, flag)
  assert.equal(attempt['nextFlagpoleSprite'], undefined)
  assert.equal(enemies['slots'][5], boss)
  assert.equal(enemies['specialSlotFlagOverride'], 0x84)
  assert.deepEqual([powerUp.enemyFrameTimer, powerUp.intervalTimer], [7, 7])
  const position = boss.rearPosition(616)
  const motion = enemies['retiredEnemyMotion'][5]
  assert.ok(motion)
  assert.deepEqual(motion, { ...position, xSpeed: -16, ySpeed: -3, xPositionFraction: 0x95,
    yPositionFraction: 0xb0, yMoveForce: 0x6c, movingDirection: Left_Dir, boundBoxControl: 10 })
  const bank = attempt['enemySpriteOffsets'][5]
  const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === bank)
  assert.deepEqual(draws.map(({ x, y }) => [x, y]), [[position.x - 380, position.y]])

  enemies['eraseSlot'](3)
  stepAt(380)
  assert.equal(enemies['slots'][5], boss, 'the link follows slot four, not Bowser’s former front')
  assert.equal(attempt.flagpoleSprite, undefined)
  assert.ok(attempt.enemySprites.includes(draws[0]))
  enemies['eraseSlot'](4)
  stepAt(380)
  assert.equal(enemies['slots'][5], undefined)
  assert.equal(enemies['bowserIdAtSlot'](5), boss.halves[1])
  assert.equal(blockObjects.tryHit(26, 5, 0x57), 'bumped')
  assert.deepEqual(powerUp.motionSpeeds, { xSpeed: -16, ySpeed: -3 })
  assert.deepEqual([powerUp.enemyFrameTimer, powerUp.intervalTimer], [7, 7])
})

test('Bowser copies over a still-linked spring and passes its retained motion through flag-only release', () => {
  const { attempt, enemies, player, blockObjects, powerUp, stepAt, boss } = slotFiveLinkedBowserFixture()
  enemies.spawnJumpspring({ x: 616, y: 112 })
  assert.equal(enemies['specialSlotFlagOverride'], 0x84)
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  player.growFromMushroom()

  stepAt(380)
  assert.equal(enemies['slots'][5], boss)
  assert.equal(enemies['specialSlotFlagOverride'], 0x84)
  assert.deepEqual([powerUp.enemyFrameTimer, powerUp.intervalTimer], [8, 7])
  const position = boss.rearPosition(616)
  assert.deepEqual(enemies['retiredEnemyMotion'][5], { ...position, xSpeed: 112, ySpeed: -3, xPositionFraction: 0x95,
    yPositionFraction: 0xb0, yMoveForce: 0x6c, movingDirection: Left_Dir, boundBoxControl: 10 })
  const bank = attempt['enemySpriteOffsets'][5]
  const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === bank)
  assert.deepEqual(draws.map(({ x, y }) => [x, y]), [[position.x - 380, position.y]])
  assert.ok(!enemies.sprites.some(sprite => sprite.jumpspringFrame !== undefined))

  enemies['eraseSlot'](3)
  stepAt(380)
  assert.equal(enemies['slots'][5], boss)
  assert.ok(attempt.enemySprites.includes(draws[0]))
  enemies['eraseSlot'](4)
  stepAt(380)
  assert.equal(enemies['slots'][5], undefined)
  assert.equal(enemies['bowserIdAtSlot'](5), boss.halves[1])
  assert.equal(blockObjects.tryHit(26, 5, 0x57), 'bumped')
  assert.deepEqual(powerUp.motionSpeeds, { xSpeed: 112, ySpeed: -3 })
  assert.deepEqual([powerUp.enemyFrameTimer, powerUp.intervalTimer], [8, 7])
})

test('Bowser copies over a released spring without reactivating it or losing its motion on recopy', () => {
  const { attempt, enemies, player, blockObjects, powerUp, stepAt, boss } = slotFiveLinkedBowserFixture()
  enemies.spawnJumpspring({ x: 616, y: 112 })
  boss.disguise = Goomba
  stepAt(380)
  assert.equal(enemies['specialSlotFlagOverride'], 0x84)
  enemies['eraseSlot'](4)
  stepAt(380)
  assert.equal(enemies['slots'][5], undefined)
  assert.equal(enemies['releasedSlotFiveSpring']?.x, 616)
  assert.deepEqual([powerUp.enemyFrameTimer, powerUp.intervalTimer], [6, 7])
  boss.disguise = undefined
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  player.growFromMushroom()

  const position = boss.rearPosition(616)
  for (let i = 0; i < 2; i++) {
    stepAt(380)
    assert.equal(enemies['slots'][5], undefined)
    assert.equal(enemies['releasedSlotFiveSpring'], undefined)
    assert.equal(enemies['bowserIdAtSlot'](5), enemies['unreservedBowserRears'].get(5))
    assert.ok(enemies['bowserIdAtSlot'](5))
    assert.deepEqual(enemies['retiredEnemyMotion'][5], { ...position, xSpeed: 112, ySpeed: -3, xPositionFraction: 0x95,
      yPositionFraction: 0xb0, yMoveForce: 0x6c, movingDirection: Left_Dir, boundBoxControl: 10 })
    const bank = attempt['enemySpriteOffsets'][5]
    const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === bank)
    assert.deepEqual(draws.map(({ x, y }) => [x, y]), [[position.x - 380, position.y]])
  }
  assert.equal(blockObjects.tryHit(26, 5, 0x57), 'bumped')
  assert.deepEqual(powerUp.motionSpeeds, { xSpeed: 112, ySpeed: -3 })
  assert.deepEqual([powerUp.enemyFrameTimer, powerUp.intervalTimer], [6, 7])
})

test('Bowser copies over a plain-active spring and runs the second pass with the retained timer', () => {
  const { attempt, enemies, blockObjects, boss, stepAt } = slotFiveBowserFixture()
  const { powerUp } = blockObjects
  powerUp.retainDisplacedMotion({ frameTimer: 8, xSpeed: -16, ySpeed: -3, movingDirection: Right_Dir,
    xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  powerUp.intervalTimer = 7
  powerUp.spawn(368, 112)
  enemies.spawnJumpspring({ x: 616, y: 144 })
  assert.equal(enemies['specialSlotFlagOverride'], 2)
  boss.bodyControls |= 0x80

  stepAt(380)
  const copy = enemies['slots'][5]
  assert.ok(copy && typeof copy === 'object' && 'bowser' in copy && copy.bowser === boss)
  assert.equal(enemies['specialSlotFlagOverride'], 2)
  assert.deepEqual([copy.frameTimer, copy.xSpeed, copy.ySpeed, copy.xPositionFraction, copy.yPositionFraction, copy.yMoveForce],
    [7, -112, -3, 0x95, 0xb0, 0x6c])
  assert.equal(copy.movingDirection, Left_Dir)
  const bank = attempt['enemySpriteOffsets'][5]
  const position = boss.rearPosition(616)
  const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === bank)
  assert.deepEqual(draws.map(({ x, y, bowserPose }) => [x, y, bowserPose?.startsWith('front')]),
    [[position.x - 380, position.y, false], [position.x - 380, position.y, true], [position.x + 16 - 380, position.y + 8, false]])
  assert.ok(!enemies.sprites.some(sprite => sprite.jumpspringFrame !== undefined))
  assert.equal(enemies.linkedTileOwners.get(bank), draws[2])

  stepAt(380)
  assert.equal(copy.frameTimer, 6)
  assert.equal(copy.yPositionFraction, 0xb0)
  assert.equal(attempt.linkedTileOwners.get(bank), draws[2])
})

test('real Bowser fall clears ordinary flags but leaves slot five to its own dispatch', () => {
  for (const replacement of ['none', 'selfLink', 'plainSpring'] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), areaType: AreaType.Castle, objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x48, 0xad, 0xff),
    })
    game['currentWorld'] = 7
    game['startAttempt'](game.attempt.area, 0, true)
    const { attempt } = game
    const { enemies, player, blockObjects } = attempt
    for (let slot = 0; slot < 4; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 624 + slot * 16, y: 160 }), true)
    attempt.scrollX = 65
    player.x = 105
    game.step()
    attempt.scrollX = 124
    player.x = 164
    game.step()
    const boss = enemies.bowser
    assert.ok(boss?.rearSlot === 5)
    if (replacement === 'selfLink') {
      enemies.spawnJumpspring({ x: 368, y: 112 })
      game.step()
    }
    for (let hit = 0; hit < 5; hit++) assert.equal(enemies.hitByFireball(boss.x, boss.y + 4, 124, player.x), true)
    assert.deepEqual([boss.defeated, boss.disguise], [true, undefined])
    Object.assign(boss, { y: 0xde, ySpeed: 2, yPositionFraction: 0 })
    game.step()
    assert.equal(boss.y, 0xe0)
    const rear = enemies.sprites.find(sprite => sprite.bowserPose?.startsWith('rear'))
    assert.ok(rear?.flipV)
    if (replacement === 'plainSpring') {
      blockObjects.powerUp.spawn(368, 112)
      enemies.spawnJumpspring({ x: 368, y: 112 })
    }
    const reserved = enemies['slots'][5]
    game.step()
    assert.ok(attempt.enemySprites.includes(rear))
    assert.equal(enemies.bowser, undefined)
    assert.equal(enemies['slots'].slice(0, 5).every(slot => slot === undefined), true)
    assert.equal(enemies['slots'][5], replacement === 'none' ? undefined : reserved)
    const spring = enemies.sprites.find(sprite => sprite.jumpspringFrame !== undefined)
    assert.equal(spring !== undefined, replacement === 'plainSpring')
    game.step()
    assert.ok(!attempt.enemySprites.some(sprite => sprite.bowserPose))
    assert.equal(attempt.enemySprites.find(sprite => sprite.jumpspringFrame !== undefined), spring)
  }
})

test('a slot-five Bowser copy uses the replacing power-up page and remains outside the fireball scan', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xad, 0xff),
  })
  const { attempt } = game
  const { enemies, player, blockObjects } = attempt
  for (let slot = 0; slot < 4; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 724 + slot * 16, y: 160 }), true)
  attempt.scrollX = 65
  player.x = 105
  game.step()
  const boss = enemies.bowser
  assert.ok(boss?.rearSlot === 5)
  boss.movingDirection = Left_Dir
  player.growFromMushroom()
  blockObjects.powerUp.spawn(0x220, 112)
  attempt.scrollX = 420
  player.x = 460
  game.step()
  const bank = attempt['enemySpriteOffsets'][5]
  const rear = enemies.linkedTileOwners.get(bank)
  assert.ok(rear && 'bowserPose' in rear)
  const worldX = 0x200 + ((boss.x + 32) & 0xff)
  assert.deepEqual([rear.x, rear.y], [worldX - 420, boss.y + 16])
  assert.equal(enemies.hitByFireball(worldX, rear.y + 2, 420, player.x), false)
  assert.equal(boss.hitPoints, 5)
  game.step()
  assert.equal(attempt.linkedTileOwners.get(bank), rear)
})

test('Bowser’s same-scan live firework copy advances the inherited pickup without a blast', () => {
  for (const [kind, copyAge, erase] of [['star', 25, false], ['extraLife', 4, false], ['extraLife', 4, true]] as const) {
    const { game, attempt, enemies, player, blockObjects, boss, pending, pickup } = bowserFireworkPickupFixture(kind)
    player.x = 420
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    for (let age = 1; age < copyAge; age++) assert.equal(game.step(0, true)?.squareTwo, undefined)
    const burst = attempt['fireworks'].get(5)
    assert.ok(burst && enemies.hasFireworkSlot(5))
    const counters = copyAge === 25 ? [2, 1] : [0, 6]
    assert.deepEqual([burst.frame, burst.timer], counters)
    const [lastBurst] = attempt['nextFireworkSprites']
    assert.ok(lastBurst)
    const [lastPopup] = enemies.scorePopups
    assert.deepEqual(lastPopup, { x: pickup.x, y: pickup.y - (copyAge - 1), scoreCode: pickup.scoreCode })
    boss.disguise = undefined
    player.growFromMushroom()

    for (let age = copyAge; age <= copyAge + 3; age++) {
      const staged = [...enemies.scorePopups]
      if (erase && age === 5) {
        boss.disguise = Goomba
        enemies['eraseSlot'](5)
      }
      const cue = game.step(0, true)
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.deepEqual(attempt.uploadedFireworkSprites, age === copyAge ? [lastBurst] : [])
      assert.deepEqual([burst.frame, burst.timer], counters)
      assert.equal(enemies.hasFireworkSlot(5), false)
      assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
      const copy = enemies['slots'][5]
      if (erase && age >= 5) {
        assert.equal(copy, undefined)
        assert.deepEqual(enemies.scorePopups, [])
      } else {
        assert.ok(copy && typeof copy === 'object' && 'bowser' in copy && copy.bowser === boss)
        assert.equal(copy.scorePopup, pending)
        assert.deepEqual([copy.xSpeed, copy.ySpeed], counters)
        const bank = attempt['enemySpriteOffsets'][5]
        const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === bank)
        assert.equal(draws.length, 3)
        assert.equal(enemies.linkedTileOwners.get(bank), draws[2])
        const [popup] = enemies.scorePopups
        assert.deepEqual(enemies.scorePopups, [{ ...lastPopup, y: pickup.y - age }])
        assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      }
    }
  }
})

test('Bowser’s passive rear inherits the rejected firework’s pickup without spending a burst', () => {
  for (const [kind, erase] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const { game, attempt, enemies, player, blockObjects, boss, pending, pickup } = bowserFireworkPickupFixture(kind)
    attempt.scrollX = 380
    player.x = 420
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    enemies['frenzyTimer'] = 2
    assert.equal(game.step(0, true)?.squareTwo, undefined)
    assert.equal(attempt.pickupScoreSprite, pickup)
    assert.equal(enemies['slots'][5], undefined)
    assert.equal(enemies['frenzyIdAtSlot'](5), Fireworks)
    const rejected = enemies['inactiveFrenzySlots'].get(5)
    assert.ok(rejected)
    assert.equal(rejected.scorePopup, pending)
    assert.equal(rejected.x >> 8, 2)
    assert.equal(enemies['frenzyTimer'], 1)
    assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }])
    boss.disguise = undefined

    for (let age = 2; age <= 6; age++) {
      const staged = [...enemies.scorePopups]
      if (erase && age === 5) enemies['retiredDuplicatePageY'] = 0x100
      const cue = game.step(0, true)
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.equal(attempt.fireworksRemaining, 1)
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
      assert.equal(enemies['frenzyTimer'], 0)
      assert.equal(enemies['slots'][5], undefined)
      assert.equal(enemies['frenzyIdAtSlot'](5), undefined)
      assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
      const rear = enemies['unreservedBowserRears'].get(5)
      const bank = attempt['enemySpriteOffsets'][5]
      const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === bank)
      if (erase && age >= 5) {
        assert.equal(rear, undefined)
        assert.deepEqual(enemies.scorePopups, [])
        assert.deepEqual(draws, [])
      } else {
        assert.equal(rear?.bowser, boss)
        assert.equal(rear?.scorePopup, pending)
        const { x, y } = boss.rearPosition(rejected.x, rejected.y & ~0xff)
        assert.deepEqual(draws.map(draw => [draw.x, draw.y]), [[x - 380, y]])
        const [popup] = enemies.scorePopups
        assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }])
        assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      }
    }
  }
})

test('Bowser’s passive rear keeps the spent firework’s popup and prevents a stale rearm', () => {
  for (const kind of ['star', 'extraLife'] as const) {
    const { game, attempt, enemies, player, blockObjects, boss, pending, pickup } = bowserFireworkPickupFixture(kind,
      Uint8Array.of(0x0f, 2, 0x48, Bowser, 0xd8, 0x2e, 0xff))
    player.x = 420
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    for (let age = 1; age <= 25; age++) {
      const cue = game.step(0, true)
      assert.equal(cue?.squareTwo, age === 25 ? Sfx_Blast : kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
    }

    const spent = enemies['inactiveFrenzySlots'].get(5)
    assert.ok(spent)
    assert.equal(spent.id, Fireworks)
    assert.equal(spent.scorePopup, pending)
    assert.equal(enemies['slots'][5], undefined)
    assert.equal(attempt.uploadedFireworkSprites.length, 1)
    const paidScore = kind === 'star' ? 1500 : 500
    const paidLives = kind === 'extraLife' ? 4 : 3
    assert.deepEqual([game.score, game.lives], [paidScore, paidLives])
    boss.disguise = undefined
    player.growFromMushroom()

    for (let age = 26; age <= 49; age++) {
      const staged = [...enemies.scorePopups]
      assert.equal(game.step(0, true)?.squareTwo, undefined)
      assert.deepEqual([game.score, game.lives], [paidScore, paidLives])
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.equal(enemies['slots'][5], undefined)
      assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
      const rear = enemies['unreservedBowserRears'].get(5)
      assert.ok(rear?.bowser === boss)
      assert.equal(rear.scorePopup, age < 48 ? pending : undefined)
      const motion = enemies['retiredEnemyMotion'][5]
      assert.deepEqual([motion?.xSpeed, motion?.ySpeed], [3, 8])
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, age < 48 ? [{ x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }] : [])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
    }

    boss.disguise = Goomba
    enemies['eraseSlot'](1)
    attempt.scrollX = 465
    player.x = 505
    assert.equal(game.step(0, true)?.squareTwo, Sfx_GrowPowerUp)
    assert.equal(enemies.hasFireworkSlot(5), false)
    assert.deepEqual(attempt['nextFireworkSprites'], [])
    assert.equal(enemies['retiredSlotFiveFirework'], undefined)
    assert.deepEqual([game.score, game.lives], [paidScore, paidLives])
  }
})

test('Bowser’s same-scan copy inherits the queued $17 reservation’s pickup award', () => {
  for (const [kind, erase] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const { game, attempt, enemies, player, blockObjects, boss, pending, pickup } = bowserFireworkPickupFixture(kind)
    attempt.scrollX = 380
    player.x = 420
    // Keep the rejected reservation on the visible page without moving the pickup popup.
    enemies['saveStreamPosition'](5, 0x240, 128)
    enemies['frenzyTimer'] = 2
    enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
    assert.equal(game.step(0, true)?.squareTwo, undefined)
    assert.equal(attempt.pickupScoreSprite, pickup)
    const reservation = enemies['slots'][5]
    assert.ok(reservation)
    assert.equal(enemies['frenzyIdAtSlot'](5), BBill_CCheep_Frenzy)
    assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }])
    assert.equal(enemies.sprites.some(draw => draw.bowserPose || draw.bulletBill), false)
    boss.disguise = undefined
    player.growFromMushroom()

    for (let age = 2; age <= 6; age++) {
      const staged = [...enemies.scorePopups]
      if (erase && age === 5) {
        const copy = enemies['slots'][5]
        assert.ok(copy && typeof copy === 'object' && 'bowser' in copy && 'ySpeed' in copy)
        boss.disguise = Goomba
        copy.y |= 0x100
      }
      const cue = game.step(0, true)
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.equal(enemies['frenzyIdAtSlot'](5), undefined)
      assert.equal(enemies.sprites.some(draw => draw.bulletBill), false)
      const copy = enemies['slots'][5]
      const bank = attempt['enemySpriteOffsets'][5]
      const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === bank)
      if (erase && age >= 5) {
        assert.equal(copy, undefined)
        assert.deepEqual(enemies.scorePopups, [])
        assert.deepEqual(draws, [])
      } else {
        assert.ok(copy && typeof copy === 'object' && 'bowser' in copy && copy.bowser === boss)
        assert.equal(copy.scorePopup, pending)
        assert.equal(draws.length, 3)
        assert.equal(enemies.linkedTileOwners.get(bank), draws[2])
        const [popup] = enemies.scorePopups
        assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }])
        assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      }
    }
  }
})

test('Bowser’s same-scan copy inherits the live slot-five Bill’s pickup', () => {
  for (const [kind, erase] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const { game, attempt, enemies, player, blockObjects, boss, pending, pickup } = bowserFireworkPickupFixture(kind)
    player.x = 420
    enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
    assert.equal(game.step(0, true)?.squareTwo, Sfx_Blast)
    const [bill] = enemies.frenzyBills
    assert.ok(bill)
    assert.equal(bill.scorePopup, pending)
    attempt.scrollX = 380
    game.step(0, true)
    game.step(0, true)
    const lastBill = enemies.sprites.find(draw => draw.bulletBill)
    assert.ok(lastBill)
    assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - 3, scoreCode: pickup.scoreCode }])
    const motion = [bill.xSpeed, bill.ySpeed, bill.xPositionFraction, bill.yPositionFraction, bill.yMoveForce]
    boss.disguise = undefined
    player.growFromMushroom()

    for (let age = 4; age <= 6; age++) {
      const staged = [...enemies.scorePopups]
      if (erase && age === 5) {
        const copy = enemies['slots'][5]
        assert.ok(copy && typeof copy === 'object' && 'bowser' in copy && 'ySpeed' in copy)
        boss.disguise = Goomba
        copy.y |= 0x100
      }
      const cue = game.step(0, true)
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.deepEqual(attempt.enemySprites.filter(draw => draw.bulletBill), age === 4 ? [lastBill] : [])
      assert.deepEqual(enemies.frenzyBills, [])
      assert.equal(enemies['frenzyTimer'], 30)
      const copy = enemies['slots'][5]
      const bank = attempt['enemySpriteOffsets'][5]
      const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === bank)
      if (erase && age >= 5) {
        assert.equal(copy, undefined)
        assert.deepEqual(enemies.scorePopups, [])
        assert.deepEqual(draws, [])
      } else {
        assert.ok(copy && typeof copy === 'object' && 'bowser' in copy && copy.bowser === boss)
        assert.equal(copy.scorePopup, pending)
        assert.deepEqual([copy.xSpeed, copy.ySpeed, copy.xPositionFraction, copy.yPositionFraction, copy.yMoveForce], motion)
        assert.equal(draws.length, 3)
        assert.equal(enemies.linkedTileOwners.get(bank), draws[2])
        const [popup] = enemies.scorePopups
        assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }])
        assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      }
    }
  }
})

test('a passive Bowser copy inherits an inactive $17 pickup and clears the request before a Bill can retry', () => {
  for (const [kind, erase] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const { game, attempt, enemies, player, blockObjects, boss, pending, pickup } = bowserFireworkPickupFixture(kind)
    enemies['eraseSlot'](0)
    assert.ok(enemies.spawnPiranhaPlant({ x: 640, y: 160 }))
    attempt.scrollX = 380
    player.x = 420
    enemies['saveStreamPosition'](5, 0x240, 128)
    enemies['areaFrenzy'] = BBill_CCheep_Frenzy
    enemies['frenzyTimer'] = 2
    assert.equal(game.step(0, true)?.squareTwo, undefined)
    assert.equal(enemies['slots'][5], undefined)
    const rejected = enemies['inactiveFrenzySlots'].get(5)
    assert.equal(rejected?.scorePopup, pending)
    assert.equal(enemies['frenzyIdAtSlot'](5), BBill_CCheep_Frenzy)
    assert.deepEqual([rejected?.x, rejected?.y], [0x240, 128])
    boss.disguise = undefined

    for (let age = 2; age <= 6; age++) {
      const staged = [...enemies.scorePopups]
      const isBowserRear = (draw: (typeof enemies.sprites)[number]) => draw.bowserPose?.startsWith('rear')
      const stagedRear = enemies.sprites.find(isBowserRear)
      if (erase && age === 5) enemies['retiredDuplicatePageY'] = 0x100
      const retry = erase && age === 6
      if (retry) {
        boss.disguise = Goomba
        enemies['areaFrenzy'] = BBill_CCheep_Frenzy
      }
      const cue = game.step(0, true)
      const erased = erase && age >= 5
      const credited = !erase && age >= 5
      assert.equal(cue?.squareTwo, retry ? Sfx_Blast : credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
      assert.equal(enemies['frenzyIdAtSlot'](5), undefined)
      assert.equal(enemies['areaFrenzy'], retry ? BBill_CCheep_Frenzy : undefined)
      assert.equal(enemies['frenzyTimer'], retry ? 0x20 : 0)
      assert.equal(enemies.sprites.some(draw => draw.bulletBill), false)

      const rear = enemies['unreservedBowserRears'].get(5)
      const draws = enemies.sprites.filter(isBowserRear)
      if (retry) {
        const [bill] = enemies.frenzyBills
        assert.ok(bill)
        assert.equal(enemies['slots'][5], bill)
        assert.equal(bill.scorePopup, undefined)
      } else {
        assert.equal(enemies['slots'][5], undefined)
        assert.deepEqual(enemies.frenzyBills, [])
      }
      if (erased) {
        assert.equal(rear, undefined)
        assert.deepEqual(draws, [])
        assert.deepEqual(enemies.scorePopups, [])
        if (age === 5) {
          assert.ok(stagedRear)
          assert.ok(attempt.enemySprites.includes(stagedRear))
        }
      } else {
        assert.equal(rear?.bowser, boss)
        assert.equal(rear?.scorePopup, pending)
        const { x, y } = boss.rearPosition(0x200, 0)
        assert.deepEqual(draws.map(draw => [draw.x, draw.y]), [[x - attempt.scrollX, y]])
        const [popup] = enemies.scorePopups
        assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }])
        assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      }
    }
  }
})

test('a passive slot-five Bowser rear inherits a real pickup without reactivating the slot', () => {
  for (const [kind, erase] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const { game, attempt, enemies, blockObjects, boss, stepAt } = slotFiveBowserFixture()
    const { powerUp } = blockObjects
    enemies['eraseSlot'](5)
    boss.disguise = Goomba
    boss.fireBreathTimer = 0x20
    powerUp.spawn(172, 192, kind)
    const item = powerUp['item']
    assert.ok(item)
    item.state = 0x80
    game['frameCounter'] = 1
    assert.equal(stepAt(124)?.squareTwo, Sfx_PowerUpGrab)
    const pickup = powerUp.scorePopup
    const pending = powerUp['popup']
    assert.ok(pickup && pending)
    assert.equal(powerUp.occupied, false)
    assert.equal(enemies['slots'][5], undefined)
    assert.equal(enemies['unreservedBowserRears'].has(5), false)
    boss.disguise = undefined

    for (let age = 1; age <= 6; age++) {
      const [staged] = enemies.scorePopups
      if (erase && age === 5) enemies['retiredDuplicatePageY'] = 0x100
      const cue = stepAt(124)
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.equal(attempt.pickupScoreSprite, age === 1 ? pickup : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged ? [staged] : [])
      assert.equal(enemies['slots'][5], undefined)
      assert.equal(powerUp.scorePopup, undefined)

      const bank = attempt['enemySpriteOffsets'][5]
      const rear = enemies['unreservedBowserRears'].get(5)
      if (erase && age >= 5) {
        assert.equal(rear, undefined)
        assert.deepEqual(enemies.scorePopups, [])
        assert.equal(enemies.linkedTileOwners.get(bank), undefined)
      } else {
        assert.ok(rear?.bowser === boss)
        assert.equal(rear.scorePopup, pending)
        assert.equal(enemies.linkedTileOwners.get(bank)?.x, rear.screenX)
        const [popup] = enemies.scorePopups
        assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }])
        assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      }
    }
  }
})

test('a block Star replacing a plain slot-five Bowser copy inherits its current motion', () => {
  const { game, attempt, enemies, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture()
  Object.assign(copy, { xSpeed: -16, ySpeed: -3, movingDirection: Left_Dir,
    xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  const bank = attempt['enemySpriteOffsets'][5]
  const staged = enemies.linkedTileOwners.get(bank)
  assert.ok(staged && 'bowserPose' in staged)
  blockObjects.powerUp.intervalTimer = 7

  assert.equal(blockObjects.tryHit(16, 5, 0x57), 'bumped')
  const star = blockObjects.powerUp['item']
  assert.ok(star)
  assert.deepEqual([star.x, star.y, star.xSpeed, star.ySpeed, star.movingDirection], [256, 104, -16, -3, Left_Dir])
  assert.deepEqual([star.xPositionFraction, star.yPositionFraction, star.yMoveForce, star.intervalTimer], [0x95, 0xb0, 0x6c, 7])
  enemies['eraseSlot'](boss.frontSlot)
  star.state = 0x11
  game['frameCounter'] = 3
  stepAt(124)
  assert.equal(attempt.linkedTileOwners.get(bank), staged)
  assert.deepEqual([star.state, star.y, star.xSpeed, star.ySpeed], [0x80, 103, 0x10, -3])
  attempt['parser'].blockBuffer.setMetatile(16, 5, 0)
  stepAt(124)
  assert.deepEqual([star.x, star.y, game.score], [257, 101, 0])
})

test('a block Star preserves a slot-five Bowser popup on its original credit tick', () => {
  const { game, attempt, enemies, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture()
  let oldCallbacks = 0
  const pending = new FloatingScore(80, 130, 9, () => oldCallbacks++)
  for (let i = 0; i < 4; i++) pending.step()
  copy.scorePopup = pending
  copy.disguise = Goomba
  boss.disguise = Goomba // Keep the original front from recopying the slot while it dispatches.
  stepAt(124)
  const [oldPopup] = enemies.scorePopups
  assert.deepEqual(oldPopup, { x: 80, y: 117, scoreCode: 9 })
  assert.equal(enemies.scorePopupOamOffset(oldPopup), attempt['enemySpriteOffsets'][5])
  assert.equal(game.score, 0)

  assert.equal(blockObjects.tryHit(16, 5, 0x57), 'bumped')
  enemies['eraseSlot'](boss.frontSlot)
  stepAt(124)
  assert.deepEqual(attempt.enemyScoreSprites, [oldPopup])
  const replacement = blockObjects.powerUp.scorePopup
  assert.deepEqual(replacement, { x: 80, y: 116, scoreCode: 9,
    oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot] })
  assert.equal(game.score, 5000)
  assert.equal(game.hudScore, 0)
  assert.equal(oldCallbacks, 0, 'only the new score owner credits the pending award')

  stepAt(124)
  assert.deepEqual(attempt.pickupScoreSprite, replacement)
  assert.equal(game.hudScore, 5000)
  stepAt(124)
  assert.equal(game.score, 5000)
})

test('a block Star inherits an erased page-two Bowser copy’s motion but not its timers or popup', () => {
  const { game, attempt, enemies, player, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture()
  const { powerUp } = blockObjects
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  Object.assign(copy, { frameTimer: 6, xSpeed: -16, ySpeed: -3,
    xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  powerUp.retainDisplacedMotion({ frameTimer: 7, xSpeed: 24, ySpeed: 2 })
  powerUp.intervalTimer = 7
  const pending = new FloatingScore(80, 130, 9)
  for (let i = 0; i < 4; i++) pending.step()
  copy.scorePopup = pending
  player.growFromMushroom()
  stepAt(124)
  const [oldPopup] = enemies.scorePopups
  assert.deepEqual(oldPopup, { x: 80, y: 117, scoreCode: 9 })

  copy.y |= 0x100
  stepAt(124)
  assert.equal(enemies['slots'][5], undefined)
  assert.deepEqual(attempt.enemyScoreSprites, [oldPopup], 'the previous popup still uploads on the erasure tick')
  assert.deepEqual(enemies.scorePopups, [])
  assert.equal(game.score, 0)

  assert.equal(blockObjects.tryHit(16, 5, 0x57), 'bumped')
  const star = powerUp['item']
  assert.ok(star)
  assert.deepEqual([star.x, star.y, star.xSpeed, star.ySpeed, star.movingDirection], [256, 104, -16, -3, Left_Dir])
  assert.deepEqual([star.xPositionFraction, star.yPositionFraction, star.yMoveForce, star.intervalTimer, powerUp.enemyFrameTimer],
    [0x95, 0xb0, 0x6c, 0, 0])
  enemies['eraseSlot'](boss.frontSlot)
  player['growthTimer'] = 0
  star.state = 0x11
  game['frameCounter'] = 3
  stepAt(124)
  assert.deepEqual(attempt.enemyScoreSprites, [])
  assert.equal(attempt.pickupScoreSprite, undefined)
  attempt['parser'].blockBuffer.setMetatile(16, 5, 0)
  stepAt(124)
  assert.deepEqual([star.x, star.y, game.score], [257, 101, 0])
})

test('page-two erasure of a high-bit Bowser rear hands its own motion to the block Star', () => {
  const { game, attempt, enemies, player, blockObjects, boss, stepAt } = slotFiveBowserFixture()
  const { powerUp } = blockObjects
  boss.bodyControls |= 0x80
  Object.assign(boss, { xSpeed: 8, ySpeed: 2, yPositionFraction: 0x40 })
  player.growFromMushroom()
  stepAt(124)
  assert.equal(enemies['slots'][5], boss)
  const motion = enemies['retiredEnemyMotion'][5]
  assert.ok(motion)
  Object.assign(motion, { xSpeed: -16, ySpeed: -3, xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  powerUp.retainDisplacedMotion({ frameTimer: 7, xSpeed: 24, ySpeed: 2 })
  powerUp.intervalTimer = 7
  const pending = new FloatingScore(80, 130, 9)
  for (let i = 0; i < 4; i++) pending.step()
  boss.halves[1].scorePopup = pending
  stepAt(124)
  const [oldPopup] = enemies.scorePopups
  assert.deepEqual(oldPopup, { x: 80, y: 117, scoreCode: 9 })

  enemies['retiredDuplicatePageY'] = 0x100
  stepAt(124)
  assert.equal(enemies['slots'][5], undefined)
  assert.deepEqual(attempt.enemyScoreSprites, [oldPopup])
  assert.deepEqual(enemies.scorePopups, [])
  assert.equal(game.score, 0)

  assert.equal(blockObjects.tryHit(16, 5, 0x57), 'bumped')
  const star = powerUp['item']
  assert.ok(star)
  assert.deepEqual([star.x, star.y, star.xSpeed, star.ySpeed, star.movingDirection], [256, 104, -16, -3, Left_Dir])
  assert.deepEqual([star.xPositionFraction, star.yPositionFraction, star.yMoveForce, star.intervalTimer, powerUp.enemyFrameTimer],
    [0x95, 0xb0, 0x6c, 0, 0])
  assert.deepEqual([boss.xSpeed, boss.ySpeed, boss.yPositionFraction], [8, 2, 0x40])
})

test('a flag-only slot-five Bowser release preserves motion, timers, and the next popup credit', () => {
  const { game, attempt, enemies, player, blockObjects, boss, stepAt } = slotFiveBowserFixture()
  const { powerUp } = blockObjects
  boss.bodyControls |= 0x80
  player.growFromMushroom()
  stepAt(124)
  assert.equal(enemies['slots'][5], boss)
  const rear = boss.halves[1]
  const motion = enemies['retiredEnemyMotion'][5]
  assert.ok(motion)
  Object.assign(motion, { xSpeed: -16, ySpeed: -3, xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  powerUp.retainDisplacedMotion({ frameTimer: 7, xSpeed: 24, ySpeed: 2 })
  powerUp.intervalTimer = 7
  const pending = new FloatingScore(80, 130, 9)
  for (let i = 0; i < 4; i++) pending.step()
  rear.scorePopup = pending

  enemies['eraseSlot'](boss.frontSlot)
  stepAt(124)
  assert.equal(enemies['slots'][5], undefined)
  assert.equal(enemies['unreservedBowserRears'].get(5), rear)
  assert.equal(enemies['retiredEnemyMotion'][5], motion)
  assert.equal(enemies['bowserIdAtSlot'](5), rear)
  assert.equal(powerUp.intervalTimer, 7)
  assert.equal(powerUp.enemyFrameTimer, 7)
  const [oldPopup] = enemies.scorePopups
  assert.deepEqual(oldPopup, { x: 80, y: 117, scoreCode: 9 })

  assert.equal(blockObjects.tryHit(16, 5, 0x57), 'bumped')
  const star = powerUp['item']
  assert.ok(star)
  assert.deepEqual([star.x, star.y, star.xSpeed, star.ySpeed, star.movingDirection], [256, 104, -16, -3, Left_Dir])
  assert.deepEqual([star.xPositionFraction, star.yPositionFraction, star.yMoveForce, star.intervalTimer, powerUp.enemyFrameTimer],
    [0x95, 0xb0, 0x6c, 7, 7])
  assert.equal(enemies['bowserIdAtSlot'](5), undefined)
  stepAt(124)
  assert.deepEqual(attempt.enemyScoreSprites, [oldPopup])
  const replacement = powerUp.scorePopup
  assert.deepEqual(replacement, { x: 80, y: 116, scoreCode: 9, oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot] })
  assert.equal(enemies.score, 0)
  assert.equal(game.score, 5000)
  stepAt(124)
  assert.deepEqual(attempt.pickupScoreSprite, replacement)
  assert.equal(game.score, 5000)
})

test('Bowser recopy keeps the block motion but writes the front’s facing before slot-five movement', () => {
  const { attempt, enemies, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture()
  Object.assign(copy, { frameTimer: 0, xSpeed: -16, ySpeed: -3, movingDirection: Right_Dir,
    xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  assert.equal(blockObjects.tryHit(16, 5, 0x57), 'bumped')
  assert.equal(blockObjects.powerUp.motionSpeeds?.ySpeed, -3)
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  stepAt(124)

  const recopy = enemies['slots'][5]
  assert.ok(recopy && typeof recopy === 'object' && 'bowser' in recopy && recopy.bowser === boss)
  assert.equal(blockObjects.powerUp.occupied, false)
  assert.deepEqual([recopy.xSpeed, recopy.ySpeed, recopy.movingDirection, recopy.defeated], [-16, -3, Left_Dir, false])
  assert.deepEqual([recopy.xPositionFraction, recopy.yPositionFraction, recopy.yMoveForce], [0x95, 0x1c, 0x7b])
  const first = boss.rearPosition(256)
  const bank = attempt['enemySpriteOffsets'][5]
  const draw = enemies.linkedTileOwners.get(bank)
  assert.ok(draw && 'bowserPose' in draw)
  assert.deepEqual([draw.x, draw.y], [first.x + 16 - 124, first.y + 6])
  stepAt(124)
  assert.equal(attempt.linkedTileOwners.get(bank), draw)
})

test('Bowser recopy keeps the slot-five frame timer through block setup and freeze', () => {
  const { attempt, enemies, player, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture()
  Object.assign(copy, { frameTimer: 4, ySpeed: -3, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  assert.equal(blockObjects.tryHit(16, 5, 0x57), 'bumped')
  boss.disguise = Goomba
  stepAt(124)
  assert.equal(blockObjects.powerUp.occupied, true, 'the timer runs even while the item owns slot five')

  boss.disguise = undefined
  boss.bodyControls |= 0x80
  player.growFromMushroom()
  stepAt(124)
  const recopy = enemies['slots'][5]
  assert.ok(recopy && typeof recopy === 'object' && 'bowser' in recopy && recopy.bowser === boss)
  assert.deepEqual([recopy.frameTimer, recopy.ySpeed, recopy.yPositionFraction, recopy.yMoveForce], [3, -3, 0xb0, 0x6c])

  player['growthTimer'] = 0
  const rearY = () => {
    const draw = enemies.linkedTileOwners.get(attempt['enemySpriteOffsets'][5])
    assert.ok(draw && 'bowserPose' in draw)
    return draw.y
  }
  const nominalY = boss.rearPosition(256).y + 8
  stepAt(124)
  assert.deepEqual([recopy.frameTimer, rearY(), recopy.yPositionFraction], [2, nominalY, 0xb0])
  stepAt(124)
  assert.deepEqual([recopy.frameTimer, rearY(), recopy.ySpeed, recopy.yMoveForce], [1, nominalY - 1, -2, 0])
  stepAt(124)
  assert.deepEqual([rearY(), recopy.yMoveForce], [nominalY - 2, 0x0f])
  assert.ok(recopy.frameTimer > 1, 'the gravity pass at Y >= $80 reloads the pause timer')
})

test('Bowser recopy takes back the block popup before the sixth-slot score pass', () => {
  const { game, attempt, enemies, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture()
  const pending = new FloatingScore(80, 130, 9)
  for (let i = 0; i < 4; i++) pending.step()
  copy.scorePopup = pending
  stepAt(124)
  const [oldPopup] = enemies.scorePopups
  assert.deepEqual(oldPopup, { x: 80, y: 117, scoreCode: 9 })

  assert.equal(blockObjects.tryHit(16, 5, 0x57), 'bumped')
  assert.ok(blockObjects.powerUp.occupied)
  stepAt(124)
  const recopy = enemies['slots'][5]
  assert.ok(recopy && typeof recopy === 'object' && 'bowser' in recopy && recopy.bowser === boss)
  assert.equal(recopy.scorePopup, pending)
  assert.equal(blockObjects.powerUp.occupied, false)
  assert.equal(blockObjects.powerUp.scorePopup, undefined)
  assert.deepEqual(attempt.enemyScoreSprites, [oldPopup])
  const [popup] = enemies.scorePopups
  assert.deepEqual(popup, { x: 80, y: 116, scoreCode: 9 })
  assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
  assert.equal(enemies.score, 5000)
  assert.equal(attempt.powerUpScore, 0)

  stepAt(124)
  assert.deepEqual(attempt.enemyScoreSprites, [popup])
  assert.equal(attempt.pickupScoreSprite, undefined)
  assert.equal(game.hudScore, 5000)
  assert.equal(game.score, 5000)
})

test('Bowser copies over a live slot-five firework before its terminal dispatch', () => {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0x0f, 2, 0x48, Bowser, 0xff))
  const { attempt, attempt: { enemies, player, blockObjects } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  assert.equal(enemies.castleFlagSlot, 0)
  for (let slot = 1; slot < 4; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + slot * 16, y: 160 }))
  const stepAt = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    return game.step()
  }
  stepAt(321)
  const boss = enemies.bowser
  assert.ok(boss?.frontSlot === 4 && boss.rearSlot === 5)
  boss.movingDirection = Left_Dir
  enemies['eraseSlot'](5)
  blockObjects.powerUp.retainDisplacedMotion({ frameTimer: 5 })
  primeRaisedCastleFlag(attempt)
  attempt.fireworksRemaining = 1
  boss.disguise = Goomba
  stepAt(300)
  const burst = attempt['fireworks'].get(5)
  assert.ok(burst)
  Object.assign(burst, { frame: 2, timer: 2 })
  boss.disguise = Goomba
  stepAt(300)
  const [staged] = attempt['nextFireworkSprites']
  assert.ok(staged)
  assert.equal(burst.timer, 1)
  boss.disguise = undefined
  player.growFromMushroom()

  assert.notEqual(stepAt(300)?.squareTwo, Sfx_Blast)
  assert.deepEqual(attempt.uploadedFireworkSprites, [staged])
  assert.equal(burst.timer, 1, 'Bowser runs before the slot-five terminal dispatch')
  assert.equal(enemies.hasFireworkSlot(5), false)
  const copy = enemies['slots'][5]
  assert.ok(copy && typeof copy === 'object' && 'bowser' in copy && copy.bowser === boss)
  assert.deepEqual([copy.xSpeed, copy.ySpeed], [2, 1])
  assert.equal(copy.frameTimer, 3, 'the frame timer ticks on launch and on the live burst tick, then holds during freeze')
  const bank = attempt['enemySpriteOffsets'][5]
  const first = boss.rearPosition(burst.x)
  const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === bank)
  assert.deepEqual(draws.map(({ x, y, bowserPose }) => [x, y, bowserPose?.startsWith('front')]),
    [[first.x - 300, first.y, false], [first.x - 300, first.y, true], [first.x + 16 - 300, first.y + 8, false]])
  assert.equal(enemies.linkedTileOwners.get(bank), draws[2])
  assert.equal(enemies.hitByFireball(copy.x, copy.y + 2, 300, player.x), false)
  assert.equal(boss.hitPoints, 5)
  boss.bodyControls |= 0x80
  player['growthTimer'] = 0
  stepAt(300)
  assert.deepEqual(attempt.uploadedFireworkSprites, [])
  assert.equal(attempt.linkedTileOwners.get(bank), draws[2])
  const nextRear = enemies.linkedTileOwners.get(attempt['enemySpriteOffsets'][5])
  assert.ok(nextRear && 'bowserPose' in nextRear)
  assert.deepEqual([copy.frameTimer, nextRear.y, copy.yMoveForce], [2, boss.rearPosition(burst.x).y + 8, 0])
  assert.equal(game.score, 0)
})

test('a land frenzy Bill can use slot five without blocking the ordinary Bill scan', () => {
  const cues: number[] = []
  const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround(), 0,
    undefined, AreaType.Ground, undefined, cue => cues.push(cue))
  for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + slot * 16, y: 160 }))
  const offsets = Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8)
  const step = (camera: number, task = 0) =>
    enemies.step(camera, task, undefined, false, true, 0, false, 0, undefined, offsets)
  enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
  step(100, 7)
  assert.equal(enemies['slots'][5], undefined)
  step(100)
  const [sixth] = enemies.frenzyBills
  assert.ok(sixth && enemies['slots'][5] === sixth)
  assert.equal(sixth.x, 387)
  assert.equal(enemies.sprites.some(sprite => sprite.bulletBill), false)
  assert.deepEqual(cues, [Sfx_Blast])

  step(160)
  const draw = enemies.sprites.find(sprite => sprite.bulletBill)
  assert.ok(draw && enemies.spriteOamOffset(draw) === 0xa8)
  assert.equal(enemies.hitByFireball(sixth.x, sixth.y + 14, 160, 200), false, 'the fireball scan still ends at slot four')
  for (let tick = 1; tick < 32; tick++) step(160)
  assert.equal(enemies['frenzyTimer'], 0)
  enemies['eraseSlot'](0)
  step(160)
  assert.ok(enemies.frenzyBills[0] && enemies['slots'][0] === enemies.frenzyBills[0])
  assert.equal(enemies.frenzyBills[1], sixth)
  assert.deepEqual(cues, [Sfx_Blast, Sfx_Blast])
})

test('Bowser copies over a slot-five frenzy Bill using its live motion and the retained frame timer', () => {
  const { attempt, enemies, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture()
  const { powerUp } = blockObjects
  Object.assign(copy, { xSpeed: 16, ySpeed: -3, yMoveForce: 0x6c, xPositionFraction: 0x95, yPositionFraction: 0xb0 })
  enemies['eraseSlot'](5, true)
  powerUp.retainDisplacedMotion({ frameTimer: 7, xSpeed: 32, ySpeed: 2, xPositionFraction: 0x95,
    yPositionFraction: 0xb0, yMoveForce: 0x10, movingDirection: Right_Dir })
  boss.disguise = Goomba
  enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
  assert.equal(stepAt(65)?.squareTwo, Sfx_Blast)
  const [bill] = enemies.frenzyBills
  assert.ok(bill && enemies['slots'][5] === bill)
  assert.deepEqual([bill.x, bill.xSpeed, bill.xPositionFraction, bill.yPositionFraction], [352, 16, 0, 0])
  stepAt(124)
  const billDraw = enemies.sprites.find(sprite => sprite.bulletBill)
  assert.ok(billDraw && billDraw.x === 228)
  assert.deepEqual([bill.x, bill.xSpeed, bill.xPositionFraction, powerUp.enemyFrameTimer], [350, -24, 0x80, 5])

  boss.disguise = undefined
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  stepAt(124)
  assert.ok(attempt.enemySprites.includes(billDraw))
  assert.equal(enemies.frenzyBills.length, 0)
  const rear = enemies['slots'][5]
  assert.ok(rear && typeof rear === 'object' && 'bowser' in rear && rear.bowser === boss)
  assert.deepEqual([rear.frameTimer, enemies['frenzyTimer']], [4, 0x1e])
  assert.deepEqual([rear.xSpeed, rear.ySpeed, rear.xPositionFraction, rear.yPositionFraction, rear.yMoveForce, rear.movingDirection],
    [-24, -3, 0x80, 0, 0x6c, Left_Dir])
  const bank = attempt['enemySpriteOffsets'][5]
  const position = boss.rearPosition(bill.x)
  const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === bank)
  assert.deepEqual(draws.map(({ x, y, bowserPose }) => [x, y, bowserPose?.startsWith('front')]),
    [[position.x - 124, position.y, false], [position.x - 124, position.y, true], [position.x + 16 - 124, position.y + 8, false]])
  assert.equal(enemies.linkedTileOwners.get(bank), draws[2])

  stepAt(124)
  assert.equal(rear.frameTimer, 3)
  assert.equal(attempt.linkedTileOwners.get(bank), draws[2])
  assert.ok(!attempt.enemySprites.includes(billDraw))
})

test('slot-five frenzy attempts honor each initializer limit and let Bowser breathe into the free bank', () => {
  const player = new MarioPlayer(90, 176)
  for (const [area, frenzy, queued, reloads] of [
    [AreaType.Water, BBill_CCheep_Frenzy, true, false], [AreaType.Water, BBill_CCheep_Frenzy, false, false],
    [AreaType.Ground, FlyCheepCheepFrenzy, true, true], [AreaType.Ground, FlyCheepCheepFrenzy, false, true],
    [AreaType.Ground, Spiny, false, false],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround(), 0, undefined, area)
    for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + slot * 16, y: 160 }))
    if (queued) enemies.queueAreaFrenzy(frenzy)
    else enemies['areaFrenzy'] = frenzy
    enemies.step(50, 0, player)
    assert.equal(enemies['slots'][5] !== undefined, queued, 'queued rejection keeps its flag')
    assert.equal(enemies.swimmingCheepCheeps.length, 0)
    assert.equal(enemies.flyingCheepCheeps[0]?.y, queued && frenzy === FlyCheepCheepFrenzy ? -0xf8 : undefined)
    assert.equal(enemies['frenzyTimer'] > 0, reloads)
    if (frenzy === Spiny) assert.equal(enemies['lakituReappearCount'], 0)
  }

  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x80 | Bowser, 0xff), flatGround())
  enemies.step(65, 0, player)
  const boss = enemies.bowser
  assert.ok(boss?.rearSlot === 1)
  for (let i = 0; i < 3; i++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + i * 16, y: 160 }))
  boss.bodyControls |= 0x80
  boss.fireBreathTimer = 1
  enemies.step(124, 0, player)
  const [flame] = enemies.bowserFlames
  assert.ok(flame && enemies['slots'][5] === flame)
  assert.deepEqual([flame.x, flame.y], [boss.x - 14, boss.y + 8])
  assert.equal(enemies.takeNoiseCue(), Sfx_BowserFlame)
  assert.equal(enemies.sprites.some(sprite => sprite.bowserFlame), false)
  enemies.step(124, 0, player, false, true, 0, false, 0, undefined, Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8))
  const draw = enemies.sprites.find(sprite => sprite.bowserFlame)
  assert.ok(draw && enemies.spriteOamOffset(draw) === 0xa8)
})

test('Bowser copies over a slot-five frenzy flame using its live motion and the retained frame timer', () => {
  const { attempt, enemies, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture()
  const { powerUp } = blockObjects
  Object.assign(copy, { xSpeed: -16, ySpeed: -3 })
  enemies['eraseSlot'](5, true)
  powerUp.retainDisplacedMotion({ frameTimer: 7, xSpeed: 32, ySpeed: 2, xPositionFraction: 0x95,
    yPositionFraction: 0xb0, yMoveForce: 0x6c, movingDirection: Right_Dir })
  boss.bodyControls |= 0x80
  boss.fireBreathTimer = 1
  assert.equal(stepAt(124)?.noise, Sfx_BowserFlame)
  const [flame] = enemies.bowserFlames
  assert.ok(flame && enemies['slots'][5] === flame)
  assert.deepEqual([flame.x, flame.y, flame.xPositionFraction], [boss.x - 14, boss.y + 8, 0])
  boss.disguise = Goomba
  stepAt(124)
  const flameDraw = enemies.sprites.find(sprite => sprite.bowserFlame)
  assert.ok(flameDraw)
  assert.deepEqual([flame.xSpeed, flame.ySpeed, flame.xPositionFraction, powerUp.enemyFrameTimer], [-16, -3, 0xc0, 5])
  const flameMotion = [flame.xSpeed, flame.ySpeed, flame.xPositionFraction, flame.yPositionFraction, flame.yMoveForce]

  boss.disguise = undefined
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  stepAt(124)
  assert.ok(attempt.enemySprites.includes(flameDraw))
  assert.equal(enemies.bowserFlames.length, 0)
  const rear = enemies['slots'][5]
  assert.ok(rear && typeof rear === 'object' && 'bowser' in rear && rear.bowser === boss)
  assert.equal(rear.frameTimer, 4)
  assert.deepEqual([rear.xSpeed, rear.ySpeed, rear.xPositionFraction, rear.yPositionFraction, rear.yMoveForce], flameMotion)
  assert.equal(rear.movingDirection, Left_Dir)
  const bank = attempt['enemySpriteOffsets'][5]
  const position = boss.rearPosition(flame.x)
  const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === bank)
  assert.deepEqual(draws.map(({ x, y, bowserPose }) => [x, y, bowserPose?.startsWith('front')]),
    [[position.x - 124, position.y, false], [position.x - 124, position.y, true], [position.x + 16 - 124, position.y + 8, false]])
  assert.equal(enemies.linkedTileOwners.get(bank), draws[2])

  stepAt(124)
  assert.equal(rear.frameTimer, 3)
  assert.equal(attempt.linkedTileOwners.get(bank), draws[2])
  assert.ok(!attempt.enemySprites.includes(flameDraw))
})

test('a rejected queued water frenzy keeps slot five reserved until another setup replaces it', () => {
  for (const queued of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), areaType: AreaType.Water, objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0xa6, 0x80 | LongFirebar, 0xff),
    })
    const { attempt } = game
    const { enemies, player, blockObjects } = attempt
    for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + slot * 16, y: 160 }))
    const step = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    if (queued) enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
    step(50)
    const reservation = enemies['slots'][5]
    assert.equal(reservation !== undefined, queued)
    assert.equal(enemies['frenzyTimer'], 0)
    assert.deepEqual(enemies.sprites, [])
    enemies['eraseSlot'](0)
    enemies.queueAreaFrenzy(Stop_Frenzy)
    step(132)
    assert.equal(enemies['slots'][0], undefined, 'the stop clears only its own slot')
    step(132)
    assert.equal(enemies.longFirebars.length, queued ? 0 : 1)
    if (queued) {
      assert.equal(enemies['slots'][5], reservation)
      blockObjects.powerUp.spawn(208, 112)
      assert.equal(enemies['slots'][5], undefined)
      step(132)
      assert.equal(enemies.longFirebars.length, 0, 'the live power-up still reserves the bank')
      blockObjects.powerUp.displace()
      step(132)
      assert.equal(enemies.longFirebars[0]?.duplicateSlot, 5)
    }
  }
})

test('a queued cooldown-rejected $17 owns the slot-five pickup until full erasure', () => {
  for (const [kind, erase] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const cooldown = erase ? 8 : 2
    const { game, attempt, enemies, blockObjects, powerUp, pickup, reservation } = queuedBillPickupFixture(kind, cooldown)
    for (let age = 2; age <= 6; age++) {
      const staged = [...enemies.scorePopups]
      if (erase && age === 5) enemies['eraseSlot'](5)
      const cue = game.step()
      const credited = !erase && age >= 5
      const erased = erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.equal(powerUp.scorePopup, undefined)
      assert.equal(enemies['slots'][5], erased ? undefined : reservation)
      assert.equal(enemies['frenzyTimer'], Math.max(0, cooldown - age))
      assert.deepEqual(enemies.sprites, [])
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, erased ? [] : [{ x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
    }
  }
})

test('a cooldown-rejected $17 fallback keeps the pickup while inactive and through a successful retry', () => {
  for (const [kind, cooldown, erase] of [['star', 8, false], ['extraLife', 5, false], ['extraLife', 8, true]] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pickup, pending } = slotFiveBillPickupFixture(kind)
    enemies['areaFrenzy'] = BBill_CCheep_Frenzy
    enemies['frenzyTimer'] = cooldown
    for (let age = 1; age <= 6; age++) {
      const staged = [...enemies.scorePopups]
      if (erase && age === 5) enemies['eraseSlot'](5)
      const cue = game.step()
      const erased = erase && age >= 5
      const launched = age >= cooldown
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.equal(attempt.pickupScoreSprite, age === 1 ? pickup : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(powerUp.scorePopup, undefined)
      const [bill] = enemies.frenzyBills
      assert.equal(enemies['slots'][5], launched ? bill : undefined)
      assert.equal(enemies['frenzyIdAtSlot'](5), launched ? undefined : BBill_CCheep_Frenzy)
      assert.equal(enemies['frenzyTimer'], launched ? 0x20 - (age - cooldown) : cooldown - age)
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, erased ? [] : [{ x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      if (launched) {
        assert.ok(bill)
        assert.equal(bill.scorePopup, pending)
        assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
      } else {
        assert.equal(enemies['inactiveFrenzySlots'].get(5)?.scorePopup, erased ? undefined : pending)
      }
    }
  }
})

test('a land $17 Bill launching directly into slot five inherits the pickup before its first draw', () => {
  for (const [kind, queued, retire] of [
    ['star', true, false], ['extraLife', false, false], ['extraLife', true, true],
  ] as const) {
    const { game, attempt, enemies, player, blockObjects, powerUp, pickup, pending } = slotFiveBillPickupFixture(kind)
    if (queued) enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
    else enemies['areaFrenzy'] = BBill_CCheep_Frenzy
    assert.equal(enemies['slots'][5], undefined)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(game.step()?.squareTwo, Sfx_Blast)
    const [bill] = enemies.frenzyBills
    assert.ok(bill)
    assert.equal(enemies['slots'][5], bill)
    assert.equal(bill.scorePopup, pending)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(attempt.pickupScoreSprite, pickup)
    assert.equal(attempt.enemySprites.some(draw => draw.bulletBill), false)
    const launchPopup = { x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [launchPopup])

    attempt.scrollX = 205
    player.x = 245
    for (let age = 2; age <= 6; age++) {
      const staged = [...enemies.scorePopups]
      if (retire && age === 5) {
        attempt.scrollX = bill.x + 0x49
        player.x = attempt.scrollX + 40
      }
      const cue = game.step()
      const credited = !retire && age >= 5
      const retired = retire && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.equal(powerUp.scorePopup, undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.enemySprites.some(draw => draw.bulletBill), age >= 3 && !(retire && age === 6))
      assert.equal(enemies['slots'][5], retired ? undefined : bill)
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, retired ? [] : [{ ...launchPopup, y: pickup.y - age }])
      if (popup) {
        assert.equal(bill.scorePopup, pending)
        assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      }
      if (retired) {
        attempt.scrollX = 205
        player.x = 245
      }
    }
  }
})

test('a block item inherits the live slot-five Bill’s pickup popup', () => {
  for (const [kind, retire] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const { game, attempt, enemies, player, blockObjects, powerUp, pickup, pending } = slotFiveBillPickupFixture(kind)
    enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
    assert.equal(game.step()?.squareTwo, Sfx_Blast)
    const [bill] = enemies.frenzyBills
    assert.ok(bill)
    assert.equal(bill.scorePopup, pending)
    attempt.scrollX = 205
    player.x = 245
    game.step()
    game.step()
    assert.equal(attempt.enemySprites.some(draw => draw.bulletBill), true)
    const [lastBill] = enemies.sprites.filter(draw => draw.bulletBill)
    assert.ok(lastBill)
    const lastBillScore = { x: pickup.x, y: pickup.y - 3, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [lastBillScore])

    assert.equal(blockObjects.tryHit(21, 6, 0x57), 'bumped')
    const item = powerUp['item']
    assert.ok(item)
    assert.deepEqual([item.kind, item.x, item.y, item.state], ['star', 336, 120, 1])
    assert.equal(powerUp['popup'], pending)
    assert.equal(enemies['slots'][5], undefined)
    assert.deepEqual(enemies.frenzyBills, [])

    for (let age = 4; age <= 7; age++) {
      const staged = powerUp.scorePopup
      if (retire && age === 5) {
        item.state = 0x80
        attempt.scrollX = item.x + 0x4c
        player.x = attempt.scrollX + 40
      }
      const cue = game.step()
      const credited = !retire && age >= 5
      const retired = retire && age >= 5
      const retried = retire && age === 6
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, age === 4 ? Sfx_GrowPowerUp : retried ? Sfx_Blast
        : credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.equal(attempt.pickupScoreSprite, staged)
      assert.deepEqual(attempt.enemyScoreSprites, age === 4 ? [lastBillScore] : [])
      assert.deepEqual(attempt.enemySprites.filter(draw => draw.bulletBill), age === 4 ? [lastBill]
        : retire && age === 7 ? enemies.sprites.filter(draw => draw.bulletBill) : [])
      assert.deepEqual(enemies.scorePopups, [])
      assert.equal(enemies.frenzyBills.length, retire && age >= 6 ? 1 : 0)
      if (retried) assert.equal(enemies.frenzyBills[0].scorePopup, undefined)
      assert.equal(powerUp.occupied, !retired)
      assert.deepEqual(powerUp.scorePopup, retired ? undefined : {
        ...lastBillScore, y: pickup.y - age, oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot],
      })
    }
  }
})

test('a block item inherits the pickup award from queued and inactive $17 reservations', () => {
  for (const queued of [true, false]) for (const [kind, retire] of [
    ['star', false], ['extraLife', false], ['extraLife', true],
  ] as const) {
    const cooldown = retire ? (queued ? 8 : 6) : 2
    const { game, attempt, enemies, player, blockObjects, powerUp, pickup, pending } = queued
      ? queuedBillPickupFixture(kind, cooldown) : slotFiveBillPickupFixture(kind)
    if (!queued) {
      enemies['areaFrenzy'] = BBill_CCheep_Frenzy
      enemies['frenzyTimer'] = cooldown
      assert.equal(game.step()?.squareTwo, undefined)
      assert.equal(enemies['slots'][5], undefined)
      assert.equal(enemies['frenzyIdAtSlot'](5), BBill_CCheep_Frenzy)
      assert.equal(enemies['inactiveFrenzySlots'].get(5)?.scorePopup, pending)
      assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }])
    }
    const rejectedDraws = [...enemies.scorePopups]
    assert.equal(blockObjects.tryHit(18, 6, 0x57), 'bumped')
    const item = powerUp['item']
    assert.ok(item)
    assert.deepEqual([item.kind, item.x, item.y, item.state], ['star', 288, 120, 1])
    assert.equal(powerUp['popup'], pending)
    assert.equal(enemies['slots'][5], undefined)
    assert.equal(enemies['frenzyIdAtSlot'](5), undefined)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)

    for (let age = 2; age <= 6; age++) {
      const staged = powerUp.scorePopup
      if (retire && age === 5) {
        item.state = 0x80
        attempt.scrollX = 364
        player.x = 404
      }
      const cue = game.step()
      const retired = retire && age >= 5
      const credited = !retire && age >= 5
      const retried = retire && age === 6
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, age === 2 ? Sfx_GrowPowerUp : retried ? Sfx_Blast
        : credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.equal(attempt.pickupScoreSprite, staged)
      assert.deepEqual(attempt.enemyScoreSprites, age === 2 ? rejectedDraws : [])
      assert.deepEqual(enemies.scorePopups, [])
      assert.equal(enemies.sprites.some(draw => draw.bulletBill), false)
      assert.equal(enemies.frenzyBills.length, retried ? 1 : 0)
      assert.equal(enemies['slots'][5], retried ? enemies.frenzyBills[0] : undefined)
      if (retried) assert.equal(enemies.frenzyBills[0].scorePopup, undefined)
      assert.equal(powerUp.occupied, !retired)
      assert.deepEqual(powerUp.scorePopup, retired ? undefined : {
        x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode,
        oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot],
      })
    }
  }
})

test('a block vine inherits the pickup from queued and inactive $17 reservations before drawing', () => {
  for (const queued of [true, false]) for (const [kind, erase] of [
    ['star', false], ['extraLife', false], ['extraLife', true],
  ] as const) {
    const cooldown = erase ? (queued ? 8 : 6) : 2
    const { game, attempt, enemies, player, blockObjects, pickup, pending } = queued
      ? queuedBillPickupFixture(kind, cooldown) : slotFiveBillPickupFixture(kind)
    if (!queued) {
      enemies['areaFrenzy'] = BBill_CCheep_Frenzy
      enemies['frenzyTimer'] = cooldown
      assert.equal(game.step()?.squareTwo, undefined)
      assert.equal(enemies['slots'][5], undefined)
      assert.equal(enemies['frenzyIdAtSlot'](5), BBill_CCheep_Frenzy)
      assert.equal(enemies['inactiveFrenzySlots'].get(5)?.scorePopup, pending)
    }
    const rejectedDraw = { x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [rejectedDraw])
    assert.equal(blockObjects.tryHit(20, 7, 0x56), 'bumped')
    const vine = enemies['slots'][5]
    assert.ok(vine && typeof vine === 'object' && 'height' in vine)
    assert.deepEqual([vine.x, vine.y, vine.height], [320, 144, 0])
    assert.equal(vine.scorePopup, pending)
    assert.equal(enemies['fallbackFrenzyIds'][5], undefined)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)

    // Reach drawable height early enough to exercise cleanup on the credit tick.
    if (erase) vine.height = 8
    for (let age = 2; age <= 6; age++) {
      const staged = [...enemies.scorePopups]
      if (erase && age === 5) {
        attempt.scrollX = 320
        player.x = 360
      }
      if (erase && age === 6) {
        attempt.scrollX = 160
        player.x = 200
      }
      const cue = game.step()
      const credited = !erase && age >= 5
      const erased = erase && age >= 5
      const retried = !queued && erase && age === 6
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, age === 2 ? Sfx_GrowVine : retried ? Sfx_Blast
        : credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.equal(enemies.sprites.some(draw => draw.bulletBill), false)
      assert.equal(attempt.enemySprites.some(draw => draw.vineHeight !== undefined), erase && age >= 3)
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, erased ? [] : [{ ...rejectedDraw, y: pickup.y - age }])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      assert.equal(enemies.frenzyBills.length, retried ? 1 : 0)
      assert.equal(enemies['slots'][5], retried ? enemies.frenzyBills[0] : erased ? undefined : vine)
      if (retried) assert.equal(enemies.frenzyBills[0].scorePopup, undefined)
      assert.equal(enemies['vineHistory'], erased ? undefined : vine)
    }
  }
})

test('a block vine inherits the live slot-five Bill’s pickup before drawing', () => {
  for (const [kind, erase] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const { game, attempt, enemies, player, blockObjects, pickup, pending } = slotFiveBillPickupFixture(kind)
    enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
    assert.equal(game.step()?.squareTwo, Sfx_Blast)
    assert.equal(enemies.frenzyBills[0]?.scorePopup, pending)
    attempt.scrollX = 205
    player.x = 245
    game.step()
    game.step()
    const lastBill = enemies.sprites.find(draw => draw.bulletBill)
    assert.ok(lastBill)
    const lastScore = { x: pickup.x, y: pickup.y - 3, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [lastScore])

    assert.equal(blockObjects.tryHit(22, 7, 0x56), 'bumped')
    const vine = enemies['slots'][5]
    assert.ok(vine && typeof vine === 'object' && 'height' in vine)
    assert.deepEqual([vine.x, vine.y, vine.height], [352, 144, 0])
    assert.equal(vine.scorePopup, pending)
    assert.deepEqual(enemies.frenzyBills, [])

    // Reach drawable height early enough to exercise cleanup on the credit tick.
    if (erase) vine.height = 8
    for (let age = 4; age <= 7; age++) {
      const staged = [...enemies.scorePopups]
      if (erase && age === 5) {
        attempt.scrollX = 352
        player.x = 392
      }
      const cue = game.step()
      const credited = !erase && age >= 5
      const erased = erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, age === 4 ? Sfx_GrowVine
        : credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.deepEqual(attempt.enemySprites.filter(draw => draw.bulletBill), age === 4 ? [lastBill] : [])
      assert.deepEqual(enemies.frenzyBills, [])
      if (!erase) assert.equal(attempt.enemySprites.some(draw => draw.vineHeight !== undefined), false)
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, erased ? [] : [{ ...lastScore, y: pickup.y - age }])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      assert.equal(enemies['slots'][5], erased ? undefined : vine)
      assert.equal(enemies['vineHistory'], erased ? undefined : vine)
    }
  }
})

test('Bowser copies over a rejected slot-five water frenzy without clearing its retained motion or timer', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), areaType: AreaType.Water, objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x48, 0x80 | Bowser, 0xff),
  })
  const { attempt, enemies, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture(game)
  const { powerUp } = blockObjects
  Object.assign(copy, { x: 288, y: 96, xSpeed: -16, ySpeed: -3, movingDirection: Right_Dir,
    xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  enemies['eraseSlot'](5, true)
  powerUp.retainDisplacedMotion({ frameTimer: 7, xSpeed: 32, ySpeed: 2, xPositionFraction: 0x40,
    yPositionFraction: 0x80, yMoveForce: 0x10, movingDirection: Right_Dir })
  boss.disguise = Goomba
  enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
  stepAt(124)
  const reservation = enemies['slots'][5]
  assert.ok(reservation && typeof reservation === 'object' && 'id' in reservation)
  assert.deepEqual([reservation.id, reservation.x, reservation.y], [BBill_CCheep_Frenzy, 288, 96])
  assert.equal(enemies['frenzyTimer'], 0)

  stepAt(124)
  const noRunBank = attempt['enemySpriteOffsets'][5]
  assert.equal(enemies['slots'][5], reservation)
  assert.equal(powerUp.enemyFrameTimer, 5)
  assert.ok(enemies.sprites.every(sprite => enemies.spriteOamOffset(sprite) !== noRunBank))
  assert.equal(enemies.linkedTileOwners.has(noRunBank), false)

  boss.disguise = undefined
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  stepAt(124)
  assert.equal(attempt.linkedTileOwners.has(noRunBank), false)
  const rear = enemies['slots'][5]
  assert.ok(rear && typeof rear === 'object' && 'bowser' in rear && rear.bowser === boss)
  assert.equal(rear.frameTimer, 4)
  assert.deepEqual([rear.xSpeed, rear.ySpeed, rear.xPositionFraction, rear.yPositionFraction, rear.yMoveForce, rear.movingDirection],
    [-16, -3, 0x95, 0xb0, 0x6c, Left_Dir])
  const bank = attempt['enemySpriteOffsets'][5]
  const position = boss.rearPosition(reservation.x)
  const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === bank)
  assert.deepEqual(draws.map(({ x, y, bowserPose }) => [x, y, bowserPose?.startsWith('front')]),
    [[position.x - 124, position.y, false], [position.x - 124, position.y, true], [position.x + 16 - 124, position.y + 8, false]])
  assert.equal(enemies.linkedTileOwners.get(bank), draws[2])

  stepAt(124)
  assert.equal(rear.frameTimer, 3)
  assert.equal(attempt.linkedTileOwners.get(bank), draws[2])
})

test('a rejected Bill or fish frenzy on cooldown holds its queued slot but not a fallback slot', () => {
  for (const area of [AreaType.Ground, AreaType.Water]) {
    for (const queued of [false, true]) {
      const enemies = new EnemySystem(Uint8Array.of(0xff), flatGround(), 0, undefined, area)
      const actors = () => area === AreaType.Water ? enemies.swimmingCheepCheeps : enemies.frenzyBills
      enemies['frenzyTimer'] = 2
      if (queued) enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
      else enemies['areaFrenzy'] = BBill_CCheep_Frenzy
      enemies.step(50, 0)
      const reserved = enemies['slots'][0]
      assert.equal(reserved !== undefined, queued)
      assert.equal(enemies['frenzyTimer'], 1)
      assert.deepEqual(actors(), [])
      enemies.step(50, 0)
      const [actor] = actors()
      assert.ok(actor && enemies['slots'][queued ? 1 : 0] === actor)
      if (queued) assert.equal(enemies['slots'][0], reserved)
    }
  }
})

test('an ordinary Bill rejects a queued land frenzy without drawing or freeing the rejected slot', () => {
  for (const queued of [false, true]) {
    const cues: number[] = []
    const enemies = new EnemySystem(Uint8Array.of(0x46, 0x80 | BulletBill_FrenzyVar, 0xe6, Goomba, 0xff),
      flatGround(), 0, undefined, AreaType.Ground, undefined, cue => cues.push(cue))
    const offsets = Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8)
    const step = (camera: number) =>
      enemies.step(camera, 0, undefined, false, true, 0, false, 0, undefined, offsets)
    step(65)
    const [bill] = enemies.frenzyBills
    assert.ok(bill && enemies['slots'][0] === bill)
    assert.equal(enemies['frenzyTimer'], 0)
    if (queued) enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
    else enemies['areaFrenzy'] = BBill_CCheep_Frenzy
    step(100)
    const reserved = enemies['slots'][1]
    assert.equal(reserved !== undefined, queued)
    assert.deepEqual(enemies.frenzyBills, [bill])
    assert.deepEqual(cues, [])
    assert.equal(enemies['frenzyTimer'], 0)
    assert.deepEqual(enemies.sprites.map(sprite => enemies.spriteOamOffset(sprite)), [offsets[0]])
    step(180)
    step(230)
    const walker = enemies.sprites.find(sprite => sprite.x >= 248 && !sprite.bulletBill)
    assert.ok(walker)
    assert.equal(enemies.spriteOamOffset(walker), offsets[queued ? 2 : 1])
    assert.deepEqual(enemies.frenzyBills, [bill])
    assert.equal(enemies['slots'][1] === reserved, queued)
  }
})

test('Bowser copies over a rejected slot-five flying fish using its current motion and retained frame timer', () => {
  for (const cooldown of [false, true]) {
    const { attempt, enemies, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture()
    const { powerUp } = blockObjects
    Object.assign(copy, { x: 288, y: 88, xSpeed: -8, ySpeed: -3, movingDirection: Right_Dir,
      xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
    enemies['eraseSlot'](5, true)
    powerUp.retainDisplacedMotion({ frameTimer: 7, xSpeed: 32, ySpeed: 2, xPositionFraction: 0x95,
      yPositionFraction: 0xb0, yMoveForce: 0x10, movingDirection: Right_Dir })
    boss.disguise = Goomba
    enemies['frenzyTimer'] = cooldown ? 10 : 0
    enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
    stepAt(124)
    const [fish] = enemies.flyingCheepCheeps
    assert.ok(fish && enemies['slots'][5] === fish)
    assert.deepEqual([fish.x, fish.y, fish.ySpeed, fish.yMoveForce, fish.retainedDirection],
      cooldown ? [288, 96, -3, 0x6c, Right_Dir] : [288, 96, 0, 0, Left_Dir])
    stepAt(124)
    const fishDraw = enemies.sprites.find(sprite => sprite.fishFrame !== undefined)
    assert.ok(fishDraw && fishDraw.x === 164 && fishDraw.y === 104)
    assert.equal(powerUp.enemyFrameTimer, 5)
    const frenzyTimer = enemies['frenzyTimer']
    assert.ok(cooldown ? frenzyTimer === 8 : frenzyTimer >= 0x0f)

    boss.disguise = undefined
    boss.bodyControls |= 0x80
    boss.movingDirection = Left_Dir
    stepAt(124)
    assert.ok(attempt.enemySprites.includes(fishDraw))
    assert.equal(enemies.flyingCheepCheeps.length, 0)
    const rear = enemies['slots'][5]
    assert.ok(rear && typeof rear === 'object' && 'bowser' in rear && rear.bowser === boss)
    assert.deepEqual([rear.frameTimer, enemies['frenzyTimer']], [4, frenzyTimer - 1])
    assert.deepEqual([rear.xSpeed, rear.ySpeed, rear.xPositionFraction, rear.yPositionFraction, rear.yMoveForce, rear.movingDirection],
      cooldown ? [-8, -3, 0x15, 0x1c, 0x79, Left_Dir] : [-8, 0, 0x15, 0xb0, 0x0d, Left_Dir])
    const bank = attempt['enemySpriteOffsets'][5]
    const position = boss.rearPosition(fish.x)
    const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === bank)
    assert.deepEqual(draws.map(({ x, y, bowserPose }) => [x, y, bowserPose?.startsWith('front')]),
      [[position.x - 124, position.y, false], [position.x - 124, position.y, true], [position.x + 16 - 124, position.y + 8, false]])
    assert.equal(enemies.linkedTileOwners.get(bank), draws[2])

    stepAt(124)
    assert.equal(rear.frameTimer, 3)
    assert.equal(attempt.linkedTileOwners.get(bank), draws[2])
    assert.ok(!attempt.enemySprites.includes(fishDraw))
  }
})

test('collecting a power-up clears FrenzyEnemyTimer via slot-5 EraseEnemyObject', () => {
  const game = new WorldOneGame({ ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
  const { attempt } = game
  const { enemies, player, blockObjects } = attempt
  attempt.scrollX = 160
  player.x = 200
  blockObjects.powerUp.spawn(208, 192, 'mushroom')
  const item = blockObjects.powerUp['item']
  assert.ok(item)
  item.state = 0x80
  enemies['frenzyTimer'] = 25
  game['frameCounter'] = 1
  assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
  assert.equal(enemies['frenzyTimer'], 0)
})

test('a parsed fallback spring replaces the live item without discarding its staged upload', () => {
  for (const full of [false, true]) {
    const game = streamedJumpspringFixture(full)
    const { attempt, attempt: { enemies, blockObjects: { powerUp } } } = game
    powerUp.spawn(288, 112, 'flower')
    assert.ok(powerUp['item'])
    powerUp['item'].state = 6
    const springDraw = () => attempt.enemySprites.find(draw => draw.jumpspringFrame !== undefined)

    attempt['columnStream'].step(32, false)
    game.step()
    const stagedItem = powerUp.sprite
    assert.ok(stagedItem)
    assert.equal(powerUp.occupied, !full)
    assert.equal(attempt.powerUpSprite, undefined)
    assert.equal(springDraw(), undefined)

    game.step()
    assert.deepEqual(attempt.powerUpSprite, { ...stagedItem, x: stagedItem.x - 160 })
    assert.equal(springDraw(), undefined)
    assert.equal(powerUp.sprite === undefined, full)
    game.step()
    const spring = springDraw()
    assert.ok(spring)
    assert.equal(spring.x, 224)
    assert.equal(attempt.powerUpSprite === undefined, full)
    if (attempt.powerUpSprite) assert.notEqual(enemies.spriteOamOffset(spring), attempt.powerUpSprite.oamOffset)
  }
})

test('a parsed spring inherits the pickup award only in slot five and retirement cancels it there', () => {
  for (const [full, retire, kind] of [[true, false, 'star'], [true, true, 'star'],
    [true, false, 'extraLife'], [false, true, 'star']] as const) {
    const game = streamedJumpspringFixture(full)
    const { attempt, attempt: { enemies, player, blockObjects } } = game
    const { powerUp } = blockObjects
    powerUp.spawn(208, 192, kind)
    const item = powerUp['item']
    assert.ok(item)
    item.state = 0x80
    attempt['columnStream'].step(32, false)
    game['frameCounter'] = 1
    assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
    const slot = full ? 5 : 0
    assert.ok(enemies['slots'][slot])
    assert.equal(powerUp.occupied, false)
    const pickup = powerUp.scorePopup
    assert.ok(pickup)
    assert.equal(pickup.scoreCode, kind === 'star' ? 6 : 0x0b)

    game.step()
    assert.equal(attempt.pickupScoreSprite, pickup)
    const springDraw = enemies.sprites.find(draw => draw.jumpspringFrame !== undefined)
    assert.equal(springDraw?.x, 224)
    const nextPopup = { x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }
    const alternateOffset = attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot]
    const [springPopup] = enemies.scorePopups
    if (full) {
      assert.deepEqual(springPopup, nextPopup)
      assert.ok(springPopup)
      assert.equal(enemies.scorePopupOamOffset(springPopup), alternateOffset)
      assert.equal(powerUp.scorePopup, undefined)
    } else {
      assert.equal(springPopup, undefined)
      assert.deepEqual(powerUp.scorePopup, { ...nextPopup, oamOffset: alternateOffset })
    }

    if (retire) {
      attempt.scrollX = 457
      player.x = 497
    }
    game.step()
    assert.equal(attempt.enemySprites.find(draw => draw.jumpspringFrame !== undefined), springDraw)
    assert.equal(attempt.enemyScoreSprites[0], springPopup)
    assert.equal(enemies['slots'][slot] === undefined, retire)
    if (retire) {
      attempt.scrollX = 160
      player.x = 200
    }
    assert.deepEqual([game.score, game.lives], [0, 3])
    for (let age = 3; age <= 6; age++) {
      const cue = game.step()
      const credited = !(full && retire) && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      if (retire) {
        assert.equal(attempt.enemySprites.some(draw => draw.jumpspringFrame !== undefined), false)
        assert.deepEqual(attempt.enemyScoreSprites, [])
        assert.equal(attempt.pickupScoreSprite?.scoreCode, full ? undefined : 6)
      }
    }
  }
})

test('a parsed fallback spring takes the stopped pickup award and cancels it on retirement', () => {
  for (const [kind, retire] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const game = streamedJumpspringFixture(true)
    const { attempt, attempt: { enemies, player, blockObjects } } = game
    const { powerUp } = blockObjects
    powerUp.spawn(208, 192, kind)
    const item = powerUp['item']
    assert.ok(item)
    item.state = 0x80
    game['frameCounter'] = 1
    assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
    const pending = powerUp['popup']
    const pickup = powerUp.scorePopup
    assert.ok(pending && pickup)
    assert.equal(enemies['slots'][5], undefined)

    enemies.queueAreaFrenzy(Stop_Frenzy)
    attempt['columnStream'].step(32, false)
    game.step()
    assert.equal(attempt.pickupScoreSprite, pickup)
    const afterStop = { x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [afterStop], 'the stop drew before the spring parse')
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(enemies['specialSlotFlagOverride'], 1)
    const spring = enemies['slots'][5]
    assert.ok(spring && typeof spring === 'object' && 'fixedY' in spring)
    assert.equal(spring.scorePopup, pending)

    const springSprite = () => attempt.enemySprites.find(draw => draw.jumpspringFrame !== undefined)
    for (let age = 2; age <= 6; age++) {
      const [staged] = enemies.scorePopups
      if (retire && age === 5) {
        attempt.scrollX = 457
        player.x = 497
      }
      const cue = game.step()
      const credited = !retire && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged ? [staged] : [])
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.equal(springSprite()?.x, age >= 3 && !(retire && age >= 6) ? 224 : undefined)
      if (retire && age >= 5) {
        assert.equal(enemies['slots'][5], undefined)
        assert.deepEqual(enemies.scorePopups, [])
      } else {
        const [popup] = enemies.scorePopups
        assert.deepEqual(enemies.scorePopups, [{ ...afterStop, y: pickup.y - age }])
        assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      }
    }
  }
})

test('a parsed spring inherits the pickup from queued and inactive $17 reservations', () => {
  for (const queued of [true, false]) for (const [kind, retire] of [
    ['star', false], ['extraLife', false], ['extraLife', true],
  ] as const) {
    const cooldown = queued ? (retire ? 8 : 2) : (retire ? 6 : 3)
    const fixture = streamedJumpspringFixture(false)
    const { game, attempt, enemies, player, blockObjects, pickup, pending } = queued
      ? queuedBillPickupFixture(kind, cooldown, fixture) : slotFiveBillPickupFixture(kind, fixture)
    if (!queued) {
      enemies['areaFrenzy'] = BBill_CCheep_Frenzy
      enemies['frenzyTimer'] = cooldown
      assert.equal(game.step()?.squareTwo, undefined)
      assert.equal(enemies['slots'][5], undefined)
      assert.equal(enemies['frenzyIdAtSlot'](5), BBill_CCheep_Frenzy)
      assert.equal(enemies['inactiveFrenzySlots'].get(5)?.scorePopup, pending)
    }
    const priorDraws = [...enemies.scorePopups]
    attempt['columnStream'].step(32, false)
    game.step()
    assert.deepEqual(attempt.enemyScoreSprites, priorDraws)
    const lastReservationDraw = { x: pickup.x, y: pickup.y - 2, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [lastReservationDraw])
    assert.equal(enemies['fallbackFrenzyIds'][5], undefined)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(enemies['specialSlotFlagOverride'], queued ? 2 : 1)
    const spring = enemies['slots'][5]
    assert.ok(spring && typeof spring === 'object' && 'fixedY' in spring)
    assert.deepEqual([spring.x, spring.fixedY, spring.scorePopup], [384, 128, pending])

    for (let age = 3; age <= 6; age++) {
      const staged = [...enemies.scorePopups]
      if (retire && age === 5) {
        attempt.scrollX = 457
        player.x = 497
      }
      if (retire && age === 6) {
        attempt.scrollX = 160
        player.x = 200
      }
      const cue = game.step()
      const credited = !retire && age >= 5
      const retired = retire && age >= 5
      const retried = !queued && retire && age === 6
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, retried ? Sfx_Blast : credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.equal(enemies.sprites.some(draw => draw.bulletBill), false)
      assert.equal(enemies['frenzyTimer'], retried ? 0x20 : Math.max(0, cooldown - age))
      assert.equal(attempt.enemySprites.find(draw => draw.jumpspringFrame !== undefined)?.x,
        age >= 4 && !(retire && age === 6) ? 224 : undefined)
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, retired ? [] : [{ ...lastReservationDraw, y: pickup.y - age }])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      assert.equal(enemies.frenzyBills.length, retried ? 1 : 0)
      assert.equal(enemies['slots'][5], retried ? enemies.frenzyBills[0] : retired ? undefined : spring)
      if (retried) assert.equal(enemies.frenzyBills[0].scorePopup, undefined)
    }
  }
})

test('a parsed spring inherits the live slot-five Bill’s pickup until retirement', () => {
  for (const [kind, retire] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const { game, attempt, enemies, player, blockObjects, pickup, pending } = slotFiveBillPickupFixture(
      kind, streamedJumpspringFixture(false))
    enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
    assert.equal(game.step()?.squareTwo, Sfx_Blast)
    assert.equal(enemies.frenzyBills[0]?.scorePopup, pending)
    attempt.scrollX = 205
    player.x = 245
    game.step()
    const priorDraws = [...enemies.scorePopups]

    attempt['columnStream'].step(32, false)
    assert.equal(game.step()?.squareTwo, undefined)
    assert.deepEqual(attempt.enemyScoreSprites, priorDraws)
    assert.equal(attempt.enemySprites.some(draw => draw.bulletBill), true)
    assert.equal(enemies['specialSlotFlagOverride'], 2)
    assert.deepEqual(enemies.frenzyBills, [])
    const spring = enemies['slots'][5]
    assert.ok(spring && typeof spring === 'object' && 'fixedY' in spring)
    assert.deepEqual([spring.x, spring.fixedY, spring.scorePopup], [384, 128, pending])
    const lastBill = enemies.sprites.find(draw => draw.bulletBill)
    assert.ok(lastBill)
    const lastBillScore = { x: pickup.x, y: pickup.y - 3, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [lastBillScore])

    for (let age = 4; age <= 6; age++) {
      const staged = [...enemies.scorePopups]
      if (retire && age === 5) {
        attempt.scrollX = 457
        player.x = 497
      }
      const cue = game.step()
      const credited = !retire && age >= 5
      const retired = retire && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.deepEqual(attempt.enemySprites.filter(draw => draw.bulletBill), age === 4 ? [lastBill] : [])
      assert.equal(attempt.enemySprites.find(draw => draw.jumpspringFrame !== undefined)?.x,
        age >= 5 && !(retire && age === 6) ? 179 : undefined)
      assert.deepEqual(enemies.frenzyBills, [])
      assert.equal(enemies['slots'][5], retired ? undefined : spring)
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, retired ? [] : [{ ...lastBillScore, y: pickup.y - age }])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
    }
  }
})

test('a power-up block replaces a fallback spring without erasing its preceding draw', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
  const { attempt } = game
  const { enemies, blockObjects } = attempt
  for (let slot = 0; slot < 5; slot++) {
    assert.equal(enemies.spawnPiranhaPlant({ x: 512 + 16 * slot, y: 160 }), true)
  }
  enemies.spawnJumpspring({ x: 144, y: 112 })
  game.step()
  const stagedSpring = enemies.sprites.find(draw => draw.jumpspringFrame !== undefined)
  assert.ok(stagedSpring)

  assert.equal(blockObjects.tryHit(13, 5, 0xc1), 'bumped')
  assert.ok(blockObjects.powerUp['item'])
  assert.equal(enemies['slots'][5], undefined)
  blockObjects.powerUp['item'].state = 6
  game.step()
  assert.ok(attempt.enemySprites.includes(stagedSpring))
  assert.equal(attempt.powerUpSprite, undefined)
  assert.ok(blockObjects.powerUp.sprite)
  game.step()
  assert.equal(attempt.enemySprites.some(draw => draw.jumpspringFrame !== undefined), false)
  assert.equal(attempt.powerUpSprite?.x, 208)
})

test('a compressed slot-five spring passes signed fixed Y and retained vertical motion to a block Star', () => {
  for (const [collected, fixedY, xSpeed] of [[false, 112, 112], [true, 144, -112]] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
    })
    const { attempt, attempt: { enemies, player, blockObjects } } = game
    const { powerUp } = blockObjects
    for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 512 + 16 * slot, y: 160 }))
    powerUp.spawn(64, 160, 'star')
    const previous = powerUp['item']
    assert.ok(previous)
    Object.assign(previous, { state: 0x80, xSpeed: -0x20, movingDirection: Left_Dir, ySpeed: -2,
      xPositionFraction: 0x95, yPositionFraction: 0x60, yMoveForce: 0x50 })
    powerUp.step(2, 0, false)
    if (collected) assert.equal(powerUp.collect(2, 0, new MarioPlayer(64, 144)), 'star')

    enemies.spawnJumpspring({ x: 144, y: fixedY })
    assert.equal(powerUp.occupied, false)
    player['jumpspring'] = { phase: 2, ticks: 3, launchSpeed: -7 }
    game.step()
    const springDraw = enemies.sprites.find(draw => draw.jumpspringFrame === 2)
    assert.deepEqual([springDraw?.x, springDraw?.y], [144, fixedY + 16])
    player['jumpspring'] = undefined
    assert.equal(blockObjects.tryHit(10, 8, 0x57), 'bumped')
    const item = powerUp['item']
    assert.ok(item)
    assert.deepEqual([item.x, item.y, item.xSpeed, item.movingDirection, item.ySpeed, item.xPositionFraction, item.yPositionFraction, item.yMoveForce],
      [160, 152, xSpeed, Left_Dir, -2, 0x95, 0xb0, 0x6c])
    game.step()
    assert.equal(attempt.enemySprites[0], springDraw)
    for (let phase = 3; phase <= 69; phase++) game.step()
    assert.deepEqual([item.x, item.y, item.xPositionFraction, item.yPositionFraction, item.yMoveForce], [161, 134, 0x95, 0x1c, 0x88])
    assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [160, 143])
    game.step()
    assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [161, 142])
  }
})

test('a compressed spring overwrites a firework’s pose byte but keeps its countdown for the next block Star', () => {
  const { game, attempt, enemies, player, blockObjects, burst, staged } = liveSlotFiveFireworkBeforeCompletion()
  enemies.spawnJumpspring({ x: 304, y: 112 })
  assert.equal(enemies['specialSlotFlagOverride'], 2)
  assert.equal(enemies.hasFireworkSlot(5), false)
  player['jumpspring'] = { phase: 2, ticks: 3, launchSpeed: -7 }
  assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual(attempt.uploadedFireworkSprites, [staged])
  const draw = enemies.sprites.find(sprite => sprite.jumpspringFrame === 2)
  assert.deepEqual([draw?.x, draw?.y], [144, 128])
  assert.deepEqual([burst.frame, burst.timer], [2, 1])

  player['jumpspring'] = undefined
  const interval = blockObjects.powerUp.intervalTimer
  assert.equal(blockObjects.tryHit(16, 8, 0x57), 'bumped')
  const star = blockObjects.powerUp['item']
  assert.ok(star)
  assert.deepEqual([star.xSpeed, star.ySpeed, star.movingDirection], [112, 1, Left_Dir])
  assert.deepEqual([star.xPositionFraction, star.yPositionFraction, star.yMoveForce, star.intervalTimer],
    [0x95, 0x98, 0x68, interval])
  game.step()
  assert.ok(draw && attempt.enemySprites.includes(draw))
  assert.deepEqual(attempt.uploadedFireworkSprites, [])
  assert.equal(game.score, 0)
})

test('a compressed spring passes a slot-five Bowser frame timer through the next block item', () => {
  const { attempt, enemies, player, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture()
  Object.assign(copy, { frameTimer: 6, ySpeed: -3, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  blockObjects.powerUp.intervalTimer = 7
  boss.disguise = Goomba
  enemies.spawnJumpspring({ x: 304, y: 112 })
  assert.equal(enemies['specialSlotFlagOverride'], 2)
  player['jumpspring'] = { phase: 2, ticks: 3, launchSpeed: -7 }
  stepAt(124)
  assert.equal(player['jumpspring']?.ticks, 2)
  assert.ok(enemies.sprites.some(sprite => sprite.jumpspringFrame === 2 && sprite.y === 128))

  player['growthTimer'] = 0xff
  stepAt(124)
  assert.equal(player['jumpspring']?.ticks, 2)
  const spring = enemies.sprites.find(sprite => sprite.jumpspringFrame === 2)
  assert.ok(spring)

  player['growthTimer'] = 0
  player['jumpspring'] = undefined
  assert.equal(blockObjects.tryHit(16, 5, 0x57), 'bumped')
  assert.equal(blockObjects.powerUp.intervalTimer, 7)
  boss.disguise = undefined
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  stepAt(124)
  assert.ok(attempt.enemySprites.includes(spring))
  const recopy = enemies['slots'][5]
  assert.ok(recopy && typeof recopy === 'object' && 'bowser' in recopy && recopy.bowser === boss)
  assert.deepEqual([recopy.frameTimer, recopy.xSpeed, recopy.ySpeed, recopy.yPositionFraction, recopy.yMoveForce], [4, 112, -3, 0xb0, 0x6c])
  const draw = enemies.linkedTileOwners.get(attempt['enemySpriteOffsets'][5])
  assert.ok(draw && 'bowserPose' in draw)
  assert.equal(draw.y, boss.rearPosition(256).y + 8, 'the inherited timer suppresses gravity')
})

test('a sixth-slot spring keeps its top row when a later hammer replaces its middle pair', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
  const { attempt } = game
  const { enemies, player, blockObjects: { miscObjects } } = attempt
  const owner = { x: 200, y: 96, movingDirection: Right_Dir, throwingHammer: true }
  assert.equal(miscObjects.spawnHammer(owner, 4, slot => enemies['slots'][slot] !== undefined), true)
  for (let slot = 0; slot < 5; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 320 + slot * 16, y: 160 }), true)
  enemies.spawnJumpspring({ x: 160, y: 144 })
  const palettes = resolvePalettes(GroundPaletteData, 0x22)

  const draw = () => {
    const spring = attempt.enemySprites.find(sprite => sprite.jumpspringFrame !== undefined)
    assert.ok(spring?.jumpspringFrame !== undefined)
    const frame = spring.jumpspringFrame
    const offset = enemies.spriteOamOffset(spring)
    assert.ok(offset !== undefined)
    const bankY = enemies.normalSpriteOamY(spring)
    assert.equal(bankY, spring.y)
    if (frame === 2) {
      const springEntries = normalEnemyEntries(offset, spring.x, bankY, attempt.hammerOamWrites)
      const blankY = bankY + 16
      const crowd = [0x30, 0x48, 0x60].flatMap((base, i) =>
        normalEnemyEntries(base, 64 + i * 32, blankY - 8, []))
      const masksAt = (y: number) =>
        evaluateSpriteScanlines([...crowd, ...springEntries, ...spritePairEntries(0xd8, y)]).subarray(0xd8 >> 2, 0xe0 >> 2)
      assert.deepEqual(Array.from(masksAt(blankY)), [0, 0], 'the untouched blank lower pair takes both slots')
      assert.deepEqual(Array.from(masksAt(blankY - 8)), [0xff, 0xff], 'the later hammer clears the blank middle pair')
    }
    const rows = new Set<number>()
    const canvas = { fillStyle: '', fillRect(_x: number, y: number) { rows.add((y - spring.y) >> 3) } }
    const layers: SpriteLayer[] = []
    queueSpriteRows(layers, offset, attempt.hammerOamWrites, mask => {
      renderJumpspring(canvas, spring.x, spring.y, palettes, frame, mask)
    })
    paintSpriteLayers(layers)
    return [frame, offset, attempt.hammerOamWrites[0], [...rows].sort()]
  }

  game.step()
  assert.deepEqual(attempt.enemySprites, [])
  player['jumpspring'] = { phase: 1, ticks: 3, launchSpeed: -7 }
  game.step()
  assert.deepEqual(draw(), [0, 0x28, 0x30, [0, 2]])
  player['jumpspring'] = { phase: 2, ticks: 3, launchSpeed: -7 }
  game.step()
  assert.deepEqual(draw(), [1, 0x70, 0x78, [0]])
  game.step()
  assert.deepEqual(draw(), [2, 0xa8, 0xb0, [0]])
})

test('landing on a displaced slot-five jumpspring starts compression but cannot launch Mario', () => {
  const game = streamedJumpspringFixture(true)
  const { attempt, attempt: { enemies, player, blockObjects } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  assert.ok(enemies.sprites.some(draw => draw.jumpspringFrame === 0))
  assert.equal(blockObjects.tryHit(13, 5, 0xc1), 'bumped')
  assert.ok(blockObjects.powerUp.occupied)
  assert.equal(enemies['slots'][5], undefined)

  Object.assign(player, { x: 386, y: 94, ySpeed: 2, state: PlayerState.Falling })
  game.step()
  assert.deepEqual([player.x, player.y, player.ySpeed, player.state], [386, 96, 0, PlayerState.Grounded])
  assert.equal(player['jumpspring']?.phase, 1)

  for (let tick = 0; tick < 16; tick++) {
    const cue = game.step(Right_Dir | (tick & 1 ? A_Button : 0))
    assert.equal(cue?.squareOne, undefined)
    assert.deepEqual([player.x, player.y, player.ySpeed], [386, 96, 0])
    assert.equal(enemies.sprites.some(draw => draw.jumpspringFrame !== undefined), false)
  }
  assert.deepEqual(player['jumpspring'], { phase: 1, ticks: 0, launchSpeed: -7 })
})

test('an ordinary stream power-up rearms slot five and its later dispatch skips the remaining enemy slots', () => {
  for (const occupied of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x48, 0xae, 0x66, Goomba, 0xff),
    })
    const { attempt } = game
    const { enemies, player, blockObjects: { powerUp } } = attempt
    const step = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      return game.step()
    }
    powerUp.spawn(216, 128, 'star')
    const previous = powerUp['item']
    assert.ok(previous)
    previous.state = 6
    step(0)
    assert.ok(powerUp.sprite)
    if (!occupied) powerUp.displace()
    assert.equal(step(65)?.squareTwo, Sfx_GrowPowerUp)
    const alias = enemies['slots'][0]
    const walker = enemies['slots'][1]
    assert.ok(alias !== undefined && walker && typeof walker === 'object' && 'id' in walker && walker.id === Goomba)
    assert.ok(attempt.powerUpSprite, 'the setup does not undo an already staged draw')
    const setupDraw = enemies.sprites[0]
    if (occupied) assert.equal(setupDraw, undefined, 'an existing real item takes its own handler')
    else assert.deepEqual(setupDraw, { x: 151, y: 120, flipH: false, koopa: 'walk2' })
    step(116)
    assert.equal(attempt.enemySprites[0], setupDraw)
    const item = powerUp['item']
    assert.ok(item)
    assert.deepEqual([item.x, item.y, item.kind, item.state], [216, 120, 'star', 1], 'the record coordinates belong to slot zero')
    assert.equal(item.yMoveForce, occupied ? 0 : 0x3d, 'the setup-frame gravity survives the handoff')
    for (let frame = 4; frame <= 20; frame++) {
      step(116)
      assert.equal(walker.x, 352)
      assert.deepEqual(enemies.sprites, [])
    }
    assert.deepEqual([item.y, item.state, powerUp.sprite?.oamOffset], [115, 6, attempt['enemySpriteOffsets'][5]])
    assert.equal(attempt.powerUpSprite, undefined)
    step(116)
    assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [100, 123])
    assert.equal(attempt.powerUpSprite?.behindBackground, occupied, 'only the direct Koopa pass clears the priority')
    assert.equal(enemies['slots'][0], alias)
  }
})

test('a supported slot-five Koopa lands during ordinary power-up setup and does not start growing', () => {
  for (const frozen of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
    })
    const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
    const step = (camera: number, x = camera + 40, y = 160) => {
      attempt.scrollX = camera
      Object.assign(player, { x, y, xSpeed: 0, ySpeed: 1, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
      return game.step()
    }
    powerUp.spawn(216, 129)
    powerUp.displace()
    step(0)
    attempt['parser'].blockBuffer.setMetatile(14, 7, 0x54)
    if (frozen) {
      player.growFromMushroom()
      player.startStarInvincibility()
    }

    assert.equal(step(65, frozen ? 216 : 105, frozen ? 116 : 160)?.squareTwo, Sfx_GrowPowerUp)
    const setupDraw = enemies.sprites[0]
    assert.deepEqual(setupDraw, { x: 151, y: 121, flipH: false, koopa: frozen ? 'walk1' : 'walk2' })
    assert.deepEqual(enemies.scorePopups, [], 'frozen Mario control must not defeat the overlapping Koopa')
    assert.deepEqual(attempt.enemySprites, [], 'setup graphics wait for DMA')
    step(65)
    assert.equal(attempt.enemySprites[0], setupDraw)
    const item = powerUp['item']
    assert.ok(item)
    assert.deepEqual([item.x, item.y, item.state, item.ySpeed, item.yMoveForce], [216, 120, 0, 0, 0])
    for (let frame = 4; frame <= 24; frame++) step(65)
    assert.equal(item.state, 0, 'the alias handler exits without growing a zero-state item')
    assert.equal(attempt.powerUpSprite, undefined)
    assert.deepEqual(attempt.enemySprites, [])
  }
})

test('a slot-five setup Koopa turns an overlapping enemy on an odd frozen tick without moving', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x46, 0x80 | Goomba, 0x68, 0x2e, 0xff),
  })
  const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
  powerUp.spawn(216, 129)
  powerUp.displace()
  attempt.scrollX = 33
  player.x = 73
  game.step()
  const walker = enemies['slots'][0]
  assert.ok(walker && typeof walker === 'object' && 'xSpeed' in walker && 'id' in walker && walker.id === Goomba)
  Object.assign(walker, { x: 216, y: 121 })
  const initialSpeed = walker.xSpeed
  player.growFromMushroom()
  game.step()
  assert.equal(walker.xSpeed, initialSpeed, 'the record is still out of range')

  attempt.scrollX = 97
  player.x = 137
  game.step()
  assert.equal(walker.xSpeed, -initialSpeed)
  assert.equal(walker.x, 216)
  const koopa = enemies['slots'][5]
  assert.ok(koopa && typeof koopa === 'object' && 'retainedSlotKoopa' in koopa && koopa.retainedSlotKoopa)
  const { x, y, state, yMoveForce } = koopa.retainedSlotKoopa
  assert.deepEqual([x, y, state, yMoveForce], [216, 121, 1, 0])
})

test('a setup-pass slot-five block hit uses the current X and keeps the staged pre-stun pose', () => {
  for (const [screenX, oldId, newId, frozen, underwater] of [
    [0x0d, 0, 1, false, false], [0x0e, 1, 0, true, false], [0x09, 0, 1, true, true], [-3, 1, 1, true, false],
  ] as const) {
    const area = resolveAreaData(0, 0)
    const game = new WorldOneGame({
      ...area, areaType: underwater ? AreaType.Water : area.areaType,
      objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
    })
    const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
    const x = 65 + screenX
    const column = (x + 8) >> 4
    const blocks = attempt['parser'].blockBuffer
    const step = () => {
      Object.assign(player, { x: 105, y: 160, xSpeed: 0, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
      return game.step()
    }
    step()
    powerUp.rearmFromOrdinarySlot(false, { x, y: 121 })
    const item = powerUp['item']
    assert.ok(item)
    item.localId = oldId
    enemies.recordPowerUpRelativeX(0x0a)
    blocks.setMetatile(column, 7, STRUCK_BLOCK_METATILE)
    attempt.scrollX = 65
    if (frozen) player.growFromMushroom()

    assert.equal(step()?.squareOne, undefined, 'the direct block stun does not queue a smack')
    assert.equal(blocks.getMetatile(column, 7), 0)
    const [staged] = enemies.sprites
    assert.deepEqual(staged, { x: screenX, y: 121, flipH: false, koopa: frozen ? 'walk1' : 'walk2', ...(oldId === 1 ? { red: true } : {}) })
    assert.deepEqual(attempt.enemySprites, [])
    const koopa = enemies['slots'][5]
    assert.ok(koopa && typeof koopa === 'object' && 'retainedSlotKoopa' in koopa && koopa.retainedSlotKoopa)
    const motion = koopa.retainedSlotKoopa
    assert.deepEqual([motion.id, motion.state, motion.x, motion.y, motion.xSpeed, motion.ySpeed, motion.yMoveForce, motion.movingDirection],
      [newId, 2, x - Number(!frozen), frozen ? 119 : 116, -0x10, underwater ? -1 : -3, frozen ? 0 : 0x3d, Left_Dir])
    const [popup] = enemies.scorePopups
    assert.deepEqual(popup, { x: screenX & 0xff, y: 112, scoreCode: 1 })
    assert.equal(enemies.scorePopupOamOffset(popup), attempt['enemySpriteOffsets'][5])

    step()
    assert.equal(attempt.enemySprites[0], staged)
    assert.equal(attempt.enemyScoreSprites[0], popup)
    assert.equal(powerUp['item']?.localId, newId)
    assert.equal(powerUp['item']?.state, 2)
    for (let phase = 4; phase <= 7; phase++) {
      step()
      assert.equal(game.score, phase === 7 ? 100 : 0)
      assert.equal(attempt.powerUpSprite, undefined)
    }
    for (let phase = 8; phase <= 17; phase++) step()
    assert.equal(powerUp['item']?.state, 6)
    assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y],
      [motion.x - 65, motion.y + 4], 'the first later draw is grown power-up art, not a recolored Koopa')
    assert.equal(game.score, 100)
  }
})

test('a slot-five block stun can be kicked using its pre-stun box even at the clipped edges', () => {
  for (const [screenX, contactPhase, kicks] of [
    [13, 2, true], [-7, 2, true], [-8, 2, false], [253, 2, true], [255, 2, true], [256, 2, false], [13, 3, false],
  ] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
    })
    const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
    const x = 65 + screenX
    const blocks = attempt['parser'].blockBuffer
    const step = (playerX = 105, y = 160) => {
      Object.assign(player, { x: playerX, y, xSpeed: 0, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
      return game.step()
    }
    for (let phase = 1; phase < contactPhase; phase++) step()
    powerUp.rearmFromOrdinarySlot(false, { x, y: 121 })
    const column = (x + 8) >> 4
    blocks.setMetatile(column, 7, STRUCK_BLOCK_METATILE)
    attempt.scrollX = 65
    attempt['scrollLocked'] = true

    const contactX = screenX < 0 ? 65 : Math.min(308, x - 4)
    if (screenX >= 254) {
      player['big'] = true
      player.x = 307
      player.y = 133
      player['controlCollisionBox'] = undefined
      player['injuryControl'] = 0xc9
      assert.equal(game.step()?.squareOne, kicks ? Sfx_EnemySmack : undefined)
    } else {
      assert.equal(step(contactX, 121)?.squareOne, kicks ? Sfx_EnemySmack : undefined)
    }
    const preStunBox = { left: Math.max(65, x + 2), top: 130, right: Math.min(320, x + 14), bottom: 142 }
    assert.equal(player.overlapsBox(preStunBox), true)
    assert.equal(player.overlapsBox({ ...preStunBox, top: 128, bottom: 140 }), false, 'the post-stun box would miss')
    assert.equal(blocks.getMetatile(column, 7), 0)
    const koopa = enemies['slots'][5]
    assert.ok(koopa && typeof koopa === 'object' && 'retainedSlotKoopa' in koopa && koopa.retainedSlotKoopa)
    const live = koopa.retainedSlotKoopa
    const direction = screenX < 0 ? -1 : 1
    const staged = enemies.sprites[0]
    const popup = enemies.scorePopups[0]
    assert.deepEqual(staged, { x: screenX, y: 121, flipH: false, koopa: 'walk2' })
    assert.deepEqual([live.x, live.y, live.state, live.xSpeed, live.ySpeed, live.yMoveForce, live.playerContact],
      [x + direction * (kicks ? 3 : 1), kicks ? 119 : 116, kicks ? 0x82 : 2,
        direction * (kicks ? 0x30 : 0x10), -3, kicks ? 0 : 0x3d, kicks])
    assert.deepEqual(popup, { x: screenX & 0xff, y: kicks ? 110 : 112, scoreCode: kicks ? 0x0a : 1 })
    assert.equal(enemies.scorePopupOamOffset(popup), attempt['enemySpriteOffsets'][5])

    step()
    assert.equal(attempt.enemySprites[0], staged)
    assert.equal(attempt.enemyScoreSprites[0], popup)
    assert.equal(attempt.powerUpSprite, undefined)
    const item = powerUp['item']
    assert.ok(item)
    if (kicks) {
      assert.deepEqual([item.x, item.y, item.state, item.xSpeed], [x + direction * 6, 119, 0xc2, direction * 0x30])
      assert.deepEqual([powerUp.sprite?.x, powerUp.sprite?.y, powerUp.sprite?.behindBackground], [item.x, 127, false])
    }
    for (let elapsed = 2; elapsed <= 6; elapsed++) {
      step()
      assert.equal(game.score, elapsed < 5 ? 0 : kicks ? 8000 : 100)
    }
  }
})

test('Star contact after a slot-five block stun replaces the award and releases the defeated alias on its next growth tick', () => {
  for (const [screenX, underwater] of [[13, false], [-7, true]] as const) {
    const area = resolveAreaData(0, 0)
    const game = new WorldOneGame({
      ...area, areaType: underwater ? AreaType.Water : area.areaType,
      objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
    })
    const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
    const x = 65 + screenX
    const blocks = attempt['parser'].blockBuffer
    const step = (playerX = 105, y = 160) => {
      Object.assign(player, { x: playerX, y, xSpeed: 0, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
      return game.step()
    }
    step()
    powerUp.rearmFromOrdinarySlot(false, { x, y: 121 })
    const column = (x + 8) >> 4
    blocks.setMetatile(column, 7, STRUCK_BLOCK_METATILE)
    attempt.scrollX = 65
    player.startStarInvincibility()

    assert.equal(step(screenX < 0 ? 65 : x - 4, 121)?.squareOne, Sfx_EnemySmack)
    assert.equal(blocks.getMetatile(column, 7), 0)
    assert.equal(player.isDying, false)
    const koopa = enemies['slots'][5]
    assert.ok(koopa && typeof koopa === 'object' && 'retainedSlotKoopa' in koopa && koopa.retainedSlotKoopa)
    const live = koopa.retainedSlotKoopa
    const direction = underwater ? -1 : 1
    const stunSpeed = underwater ? -1 : -3
    assert.deepEqual([live.x, live.y, live.id, live.state, live.xSpeed, live.ySpeed, live.yMoveForce, live.playerContact],
      [x + direction, 117 + stunSpeed, underwater ? 0 : 1, 0x22, direction * 0x10, stunSpeed, 0x3d, false])
    const staged = enemies.sprites[0]
    const popup = enemies.scorePopups[0]
    const oamOffset = attempt['enemySpriteOffsets'][5]
    assert.deepEqual(staged, { x: screenX, y: 121, flipH: false, koopa: 'walk2' })
    assert.deepEqual(popup, { x: screenX & 0xff, y: 108, scoreCode: 2 })
    assert.equal(enemies.scorePopupOamOffset(popup), oamOffset)

    step()
    assert.equal(attempt.enemySprites[0], staged)
    assert.equal(attempt.enemyScoreSprites[0], popup)
    assert.equal(attempt.powerUpSprite, undefined)
    const item = powerUp['item']
    assert.ok(item)
    assert.equal(item.state, 0x22)
    const aliasOffset = attempt['enemySpriteOffsets'][5]
    assert.deepEqual(powerUp.sprite, { x: live.x, y: live.y + 8, behindBackground: false, oamOffset: aliasOffset })
    step()
    assert.deepEqual(attempt.powerUpSprite, { x: live.x - 65, y: live.y + 8, behindBackground: false, oamOffset: aliasOffset })
    assert.deepEqual([item.x, item.y, item.state, item.xSpeed, item.movingDirection, item.ySpeed],
      [live.x, live.y - 1, 0x80, 0x10, Right_Dir, stunSpeed])
    assert.equal(game.score, 0)
    for (let elapsed = 3; elapsed <= 6; elapsed++) {
      step()
      assert.equal(game.score, elapsed < 5 ? 0 : 200)
    }
  }
})

test('an ordinary power-up alias keeps the spring collision ID even when its item sprite is visible', () => {
  for (const star of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
    })
    const { attempt } = game
    const { enemies, player, blockObjects: { powerUp } } = attempt
    for (let i = 0; i < 5; i++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + i * 16, y: 160 }))
    enemies.spawnJumpspring({ x: 216, y: 120 })
    const spring = enemies['slots'][5]
    assert.ok(spring)
    enemies['eraseSlot'](0)
    attempt.scrollX = 65
    const step = (x = 105, y = 160, ySpeed = 0) => {
      Object.assign(player, { x, y, xSpeed: 0, ySpeed, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
      return game.step()
    }
    for (let frame = 1; frame <= 20; frame++) step()
    assert.ok(powerUp.sprite)
    assert.equal(enemies['slots'][5], spring)
    if (star) player.startStarInvincibility()
    assert.equal(step(216, 115, 1)?.squareOne, undefined, 'overlap on the odd frame is ignored')
    assert.equal(player.isDying, false)
    assert.ok(attempt.powerUpSprite && attempt.powerUpSprite.y === 123)
    const impact = step(216, 115, 1)
    assert.notEqual(impact?.squareTwo, Sfx_PowerUpGrab)
    assert.equal(enemies['slots'][5], spring)
    assert.equal(player.isDying, !star, 'a spring ID takes the injury path even on descending contact')
    assert.equal(game.score, 0)
    if (star) {
      assert.equal(impact?.squareOne, Sfx_EnemySmack)
      const [popup] = enemies.scorePopups
      assert.equal(popup?.scoreCode, 2)
      assert.ok(popup && attempt['blockSpriteOffsets'].includes(enemies.scorePopupOamOffset(popup) ?? -1))
      assert.equal(powerUp['item']?.y, 113)
      assert.equal(powerUp.sprite?.y, 123, 'the impact frame has already drawn the pre-hit pose')
      for (let elapsed = 1; elapsed <= 5; elapsed++) {
        step()
        if (elapsed === 1) assert.equal(attempt.enemyScoreSprites[0], popup)
        assert.equal(game.score, elapsed < 5 ? 0 : 200)
      }
    }
  }
})

test('ordinary power-up growth writes the spring’s fixed Y only on release', () => {
  for (const [state, nextState, fixedY] of [[0x10, 0x11, 120], [0x11, 0x80, 16]] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
    })
    const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
    for (let i = 0; i < 5; i++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + i * 16, y: 160 }))
    enemies.spawnJumpspring({ x: 216, y: 120 })
    const spring = enemies['slots'][5]
    assert.ok(spring && 'fixedY' in spring)
    enemies['eraseSlot'](0)
    attempt.scrollX = 65
    player.x = 105
    game.step()
    const alias = powerUp['item']
    assert.ok(alias)
    assert.equal(alias.xSpeed, 120)

    alias.state = state
    game['frameCounter'] = 3
    game.step()
    assert.deepEqual([alias.state, alias.xSpeed, spring.fixedY], [nextState, fixedY, fixedY])
    assert.equal(enemies['slots'][5], spring)
    const itemDraw = powerUp.sprite
    assert.ok(itemDraw)

    enemies['eraseSlot'](0)
    player['jumpspring'] = { phase: 2, ticks: 3, launchSpeed: -7 }
    game.step()
    assert.equal(attempt.powerUpSprite?.y, itemDraw.y)
    const draw = enemies.sprites.find(sprite => sprite.jumpspringFrame === 2)
    assert.deepEqual([draw?.x, draw?.y], [151, fixedY + 16])
    game.step()
    assert.ok(draw && attempt.enemySprites.includes(draw))
    assert.equal(attempt.powerUpSprite, undefined)
  }
})

test('an uncompressed spring resumes at the removed power-up caller’s live Y, not fixed Y', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
  })
  const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
  for (let i = 0; i < 5; i++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + i * 16, y: 160 }))
  enemies.spawnJumpspring({ x: 216, y: 120 })
  const spring = enemies['slots'][5]
  assert.ok(spring && 'fixedY' in spring)
  enemies['eraseSlot'](0)
  attempt.scrollX = 65
  player.x = 105
  game.step()
  const alias = powerUp['item']
  assert.ok(alias)
  alias.state = 6
  game['frameCounter'] = 3
  for (let tick = 0; tick < 9; tick++) game.step()
  assert.deepEqual([alias.y, spring.fixedY], [117, 120])
  assert.equal(enemies['slots'][5], spring)

  enemies['eraseSlot'](0)
  game.step()
  assert.equal(attempt.powerUpSprite?.y, 125)
  const normal = enemies.sprites.find(sprite => sprite.jumpspringFrame === 0)
  assert.deepEqual([normal?.x, normal?.y], [151, 117])

  player['jumpspring'] = { phase: 2, ticks: 3, launchSpeed: -7 }
  game.step()
  assert.ok(normal && attempt.enemySprites.includes(normal))
  assert.equal(attempt.powerUpSprite, undefined)
  const compressed = enemies.sprites.find(sprite => sprite.jumpspringFrame === 2)
  assert.deepEqual([compressed?.x, compressed?.y], [151, 136])
})

test('a spring resumes on the page reached by a moving ordinary power-up caller', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
  })
  const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
  for (let i = 0; i < 5; i++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + i * 16, y: 160 }))
  enemies.spawnJumpspring({ x: 240, y: 120 })
  const spring = enemies['slots'][5]
  assert.ok(spring && 'fixedY' in spring)
  enemies['eraseSlot'](0)
  attempt.scrollX = 65
  player.x = 105
  game.step()
  const alias = powerUp['item']
  assert.ok(alias)
  alias.state = 0x11
  game['frameCounter'] = 3
  game.step()
  assert.deepEqual([alias.x, alias.xSpeed, spring.fixedY], [240, 16, 16])
  for (let tick = 0; tick < 15; tick++) game.step()
  assert.equal(alias.x, 255)
  game.step()
  assert.equal(alias.x, 256)
  assert.equal(enemies['slots'][5], spring)

  enemies['eraseSlot'](0)
  game.step()
  assert.equal(attempt.powerUpSprite?.x, 191)
  const draw = enemies.sprites.find(sprite => sprite.jumpspringFrame === 0)
  assert.deepEqual([draw?.x, draw?.y], [191, alias.y])
  game.step()
  assert.ok(draw && attempt.enemySprites.includes(draw))
  assert.equal(attempt.powerUpSprite, undefined)
})

test('a second ordinary power-up caller reads spring compression before or on its setup scan', () => {
  for (const compressOnRearm of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0x98, 0x2e, 0xff),
    })
    const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
    for (let i = 0; i < 5; i++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + i * 16, y: 160 }))
    enemies.spawnJumpspring({ x: 216, y: 120 })
    const spring = enemies['slots'][5]
    assert.ok(spring && 'fixedY' in spring)
    enemies['eraseSlot'](0)
    attempt.scrollX = 65
    player.x = 105
    game.step()
    const first = powerUp['item']
    assert.ok(first)
    first.state = 6
    game['frameCounter'] = 3
    for (let tick = 0; tick < 9; tick++) game.step()
    assert.equal(first.y, 117)

    enemies['eraseSlot'](0)
    if (!compressOnRearm) player['jumpspring'] = { phase: 2, ticks: 3, launchSpeed: -7 }
    game.step()
    const staged = enemies.sprites.find(sprite => sprite.jumpspringFrame === (compressOnRearm ? 0 : 2))
    assert.deepEqual([staged?.y, spring.fixedY], [compressOnRearm ? 117 : 136, 120])

    player['jumpspring'] = compressOnRearm ? { phase: 2, ticks: 3, launchSpeed: -7 } : undefined
    attempt.scrollX = 124
    player.x = 164
    game.step()
    assert.ok(staged && attempt.enemySprites.includes(staged))
    assert.equal(enemies['slots'][5], spring)
    const second = powerUp['item']
    assert.ok(second && second !== first)
    assert.deepEqual([second.x, second.state, second.xSpeed], [216, 1, 120])
    if (!compressOnRearm) assert.equal(second.y, 136)
    assert.equal(powerUp.sprite, undefined)
    const compressed = compressOnRearm ? enemies.sprites.find(sprite => sprite.jumpspringFrame === 2) : undefined
    if (compressOnRearm) assert.equal(compressed?.y, 136)

    player['jumpspring'] = undefined
    game['frameCounter'] = 3
    game.step()
    if (compressed) assert.ok(attempt.enemySprites.includes(compressed))
    assert.deepEqual([second.y, second.state], [135, 2])
    for (let tick = 0; tick < 16; tick++) game.step()
    assert.deepEqual([second.y, second.state, powerUp.sprite?.y], [131, 6, 139])
    game.step()
    assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [92, 139])
  }
})

test('a power-up alias uses the physical owner’s right exemption and erases that owner on retirement', () => {
  for (const owner of ['spring', 'vine', 'castleFlag', 'flagpole'] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
    })
    const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
    const step = (scrollX: number) => {
      attempt.scrollX = scrollX
      Object.assign(player, { x: scrollX + 40, y: 160, xSpeed: 0, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
      game.step()
    }
    for (let i = 0; i < 5; i++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + i * 16, y: 160 }))
    if (owner === 'spring') enemies.spawnJumpspring({ x: 216, y: 120 })
    else if (owner === 'castleFlag') assert.equal(enemies.reserveCastleFlagSlot(216), 5)
    else if (owner === 'flagpole') attempt['claimFlagpoleSlot'](14)
    else {
      enemies.spawnVine(216, 120)
      enemies['eraseSlot'](1)
      step(0)
      assert.equal(enemies['slots'][1], enemies['slots'][5], 'the vine has a linked tail')
    }
    const tip = enemies['slots'][5]
    enemies['eraseSlot'](0)
    step(65)
    const item = powerUp['item']
    assert.ok(item, owner)
    assert.deepEqual([item.x, item.y], [216, owner === 'flagpole' ? 48 : owner === 'castleFlag' ? 144 : owner === 'vine' ? 119 : 120])
    const placeSlotAtX = (x: number) => {
      if (owner === 'castleFlag') {
        const flag = enemies.castleFlag
        assert.ok(flag)
        flag.x = x
      } else item.x = x
    }
    placeSlotAtX(392)
    Object.assign(item, { state: 6, intervalTimer: 7 })
    const armScore = () => {
      powerUp['popup'] = new FloatingScore(80, 120, 1)
      for (let i = 0; i < 5; i++) powerUp.stepScorePopup()
    }
    armScore()
    step(65)
    assert.equal(powerUp.occupied, owner !== 'vine', owner)
    assert.equal(game.score, owner === 'vine' ? 0 : 100)
    const rightDraw = powerUp.sprite
    assert.ok(rightDraw)
    if (owner === 'vine') {
      assert.equal(enemies['slots'][5], undefined)
      assert.equal(enemies['slots'][1], tip, 'alias retirement does not call KillVine on the linked tail')
      assert.equal(powerUp.scorePopup, undefined)
      step(65)
      assert.deepEqual(attempt.powerUpSprite, { ...rightDraw, x: 327 })
      continue
    }

    assert.equal(enemies['slots'][5], tip)
    if (owner === 'flagpole') assert.equal(attempt['flagpoleOwnsSlot'], true)
    placeSlotAtX(248)
    step(320)
    assert.equal(powerUp.occupied, true, 'the left limit is inclusive')
    placeSlotAtX(247)
    armScore()
    step(320)
    assert.equal(powerUp.occupied, false)
    assert.equal(enemies['slots'][5], undefined)
    assert.equal(enemies['specialSlotFlagOverride'], undefined)
    assert.equal(attempt['flagpoleOwnsSlot'], false)
    assert.equal(powerUp.intervalTimer, 0)
    assert.equal(powerUp.scorePopup, undefined)
    assert.equal(game.score, 100, 'the left exit cancels the new award')
    step(320)
    const masked = attempt.powerUpSprite
    assert.ok(masked)
    assert.equal(masked.x, -73)
    assert.deepEqual(composePowerUpTiles(masked.x, masked.y), [])
  }
})

test('a cleared slot-five ID kicks aliased power-up art and writes the score over its first pair', () => {
  for (const direction of [-1, 1]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
    })
    const { attempt } = game
    const { enemies, player, blockObjects: { powerUp } } = attempt
    // Leave the position bytes behind, but no active power-up ID.
    powerUp.spawn(216, 128)
    powerUp.displace()
    attempt.scrollX = 65
    const step = (x = 105, y = 160) => {
      Object.assign(player, { x, y, xSpeed: 0, ySpeed: 1, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
      return game.step()
    }
    for (let frame = 1; frame <= 20; frame++) step()
    const item = powerUp['item']
    assert.ok(item && enemies['slots'][5] === undefined)
    const contactX = direction === 1 ? 216 : 224
    assert.equal(step(contactX, 115)?.squareOne, undefined)
    assert.equal(item.state, 6)
    const impact = step(contactX, 115)
    assert.equal(impact?.squareOne, Sfx_EnemySmack)
    assert.notEqual(impact?.squareTwo, Sfx_PowerUpGrab)
    assert.deepEqual([item.x, item.y, item.state, item.xSpeed], [216, 115, 0x86, direction * 0x30])
    assert.equal(player.isDying, false)
    const popup = powerUp.scorePopup
    const base = attempt['enemySpriteOffsets'][5]
    assert.deepEqual(popup, { x: 151, y: 106, scoreCode: 0x0a, oamOffset: base })
    assert.equal(game.score, 0)
    step()
    assert.deepEqual([item.x, item.y], [216 + direction * 3, 115])
    assert.equal(attempt.pickupScoreSprite, popup)
    assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.oamOffset], [151, base])
    assert.equal(powerUp.sprite?.behindBackground, false, 'a kick preserves the priority cleared by normal dispatch')
    for (let elapsed = 2; elapsed <= 5; elapsed++) {
      step()
      assert.equal(game.score, elapsed < 5 ? 0 : 8000)
    }
  }
})

test('a kicked alias keeps its stored priority through Star defeat and clears it on release', () => {
  const blocks = new BlockBuffer()
  blocks.setMetatile(6, 7, 0x54)
  const slot = new PowerUpSlot(blocks)
  slot.rearmFromOrdinarySlot(false, { x: 96, y: 120 })
  const item = slot['item']
  assert.ok(item)
  item.state = 6
  const player = new MarioPlayer(96, 112)
  const step = (phase: number) => slot.step(phase, 0, false, player.x, 0xa8, true, 'koopa')
  const contact = (phase: number) => slot.contactAliasedEnemy(phase, 0, player, 'koopa', 0, 0x10, player.x)

  step(2)
  assert.equal(contact(2), 'smack')
  step(3)
  assert.equal(item.state, 0x86)
  assert.equal(slot.sprite?.behindBackground, true)
  player.startStarInvincibility()
  step(4)
  assert.equal(contact(4), 'smack')
  for (let phase = 5; phase <= 7; phase++) step(phase)
  assert.equal(item.state, 0x22)
  const held = slot.sprite
  assert.deepEqual(held, { x: 102, y: 126, behindBackground: true, oamOffset: 0xa8 })

  step(8)
  assert.deepEqual([item.x, item.y, item.state, item.xSpeed, item.movingDirection], [102, 117, 0x80, 0x10, Right_Dir])
  assert.deepEqual(slot.sprite, { x: 102, y: 125, behindBackground: false, oamOffset: 0xa8 })
  assert.equal(held?.behindBackground, true, 'release does not edit the preceding staged draw')
})

test('power-up growth release wraps the low Y byte without changing the vertical page', () => {
  for (const [initialY, expectedY, alias] of [[0, 255, false], [-256, -1, true]] as const) {
    const slot = new PowerUpSlot(new BlockBuffer())
    if (alias) slot.rearmFromOrdinarySlot(false, { x: 96, y: initialY })
    else slot.spawn(96, initialY + 8)
    const item = slot['item']
    assert.ok(item)
    item.state = alias ? 0x22 : 0x11
    slot.step(3, 0, false, undefined, 0xa8, alias, 'koopa')
    assert.equal(item.y, initialY)
    slot.step(4, 0, false, undefined, 0xa8, alias, 'koopa')
    assert.deepEqual([item.y, item.state], [expectedY, 0x80])
    assert.deepEqual(slot.sprite, { x: 96, y: expectedY + 8, behindBackground: false, oamOffset: 0xa8 })
    assert.equal(composePowerUpTiles(96, expectedY + 8).length, alias ? 4 : 0, 'draw masking uses the retained page')
  }
})

test('stomping a kicked power-up alias replaces its pending award and resumes growth', () => {
  for (const chain of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
    })
    const { attempt } = game
    const { enemies, player, blockObjects: { powerUp } } = attempt
    powerUp.spawn(216, 133)
    powerUp.displace()
    attempt.scrollX = 65
    for (let column = 13; column <= 16; column++) attempt['parser'].blockBuffer.setMetatile(column, 7, 0x54)
    const step = (x = 105, y = 160, ySpeed = 1) => {
      Object.assign(player, { x, y, xSpeed: 0, ySpeed, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
      return game.step()
    }
    for (let frame = 1; frame <= 21; frame++) step()
    assert.equal(step(216, 104)?.squareOne, Sfx_EnemySmack)
    assert.equal(powerUp.scorePopup?.scoreCode, 0x0a)
    const item = powerUp['item']
    assert.ok(item)
    for (let frame = 23; frame <= 25; frame++) step()
    assert.equal(item.x, 225)
    if (chain) {
      enemies['stompTimer'] = 2
      player.stompChain = 1
    }
    assert.equal(step(227, 104, chain ? -1 : 1)?.squareOne, Sfx_EnemyStomp)
    assert.deepEqual([item.x, item.y, item.state, item.intervalTimer, player.ySpeed, player.stompChain, enemies['stompTimer']],
      [228, 120, 4, 0x10, -4, chain ? 2 : 1, chain ? 2 : 1])
    assert.equal(player.isDying, false)
    assert.equal(attempt.pickupScoreSprite?.scoreCode, 0x0a)
    const popup = powerUp.scorePopup
    const code = chain ? 3 : 1
    assert.deepEqual(popup, { x: 163, y: 111, scoreCode: code, oamOffset: attempt['enemySpriteOffsets'][5] })

    for (let elapsed = 1; elapsed <= 6; elapsed++) {
      step()
      if (elapsed === 1) {
        assert.equal(attempt.pickupScoreSprite, popup)
        assert.ok(attempt.powerUpSprite, 'the stomp still uploads the pre-contact draw')
      } else assert.equal(attempt.powerUpSprite, undefined)
      assert.equal(item.x, 228, 'growth no longer uses the retained shell speed')
      assert.equal(game.score, elapsed < 5 ? 0 : chain ? 400 : 100)
    }
    assert.deepEqual([item.state, item.y], [6, 118])
    step()
    assert.equal(attempt.powerUpSprite?.y, 126)
  }
})

test('renewed side contact turns a kicked alias only for the saved side and a vulnerable Mario', () => {
  for (const [direction, savedLeft, immune, latched, turns] of [
    [1, true, false, false, true], [-1, false, false, false, true], [1, false, false, false, false],
    [1, true, true, false, false], [1, true, false, true, false],
  ] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
    })
    const { attempt } = game
    const { player, blockObjects: { powerUp } } = attempt
    powerUp.spawn(216, 133)
    powerUp.displace()
    attempt.scrollX = 65
    for (let column = 12; column <= 16; column++) attempt['parser'].blockBuffer.setMetatile(column, 7, 0x54)
    const step = (x = 105, y = 160, ySpeed = 1) => {
      Object.assign(player, { x, y, xSpeed: 0, ySpeed, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
      return game.step()
    }
    for (let frame = 1; frame <= 21; frame++) step()
    assert.equal(step(direction === 1 ? 216 : 224, 104)?.squareOne, Sfx_EnemySmack)
    const item = powerUp['item']
    assert.ok(item)
    step() // An odd-frame miss is not enough to clear the latch.
    if (latched) step(216, 104, -1)
    else step()
    step()
    if (immune) player['injuryTimer'] = 3
    const hitX = 216 + direction * 12
    attempt['spriteX'] = hitX - 65 - Number(savedLeft)
    const hit = step(hitX + (savedLeft ? 2 : -2), 104, -1)
    assert.equal(player.isDying, !immune && !latched)
    assert.notEqual(hit?.squareOne, Sfx_EnemyStomp)
    const nextDirection = turns ? -direction : direction
    assert.deepEqual([item.x, item.state, item.xSpeed, item.movingDirection],
      [hitX, 0x86, nextDirection * 0x30, nextDirection === 1 ? Right_Dir : Left_Dir])
    assert.equal(powerUp.scorePopup?.scoreCode, 0x0a, 'side contact does not replace the pending kick award')
    assert.equal(powerUp.sprite?.x, hitX, 'the sprite is staged before reversal')
  }
})

test('a kicked alias sets its falling bit at a ledge, slows in the air, and regains full speed on landing', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
  })
  const { attempt } = game
  const { player, blockObjects: { powerUp } } = attempt
  const blocks = attempt['parser'].blockBuffer
  blocks.setMetatile(14, 7, 0x54)
  for (let column = 15; column <= 20; column++) blocks.setMetatile(column, 8, 0x54)
  powerUp.spawn(216, 133)
  powerUp.displace()
  attempt.scrollX = 65
  const step = (x = 105, y = 160) => {
    Object.assign(player, { x, y, xSpeed: 0, ySpeed: 1, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
    return game.step()
  }
  for (let frame = 1; frame <= 21; frame++) step()
  assert.equal(step(216, 104)?.squareOne, Sfx_EnemySmack)
  const item = powerUp['item']
  assert.ok(item)
  for (let x = 219; x <= 231; x += 3) {
    step()
    assert.deepEqual([item.x, item.y, item.state, item.yMoveForce], [x, 120, 0x86, 0x3d])
  }
  step()
  assert.deepEqual([item.x, item.y, item.state], [234, 120, 0xc6])
  for (const [x, fraction, force] of [[235, 0x80, 0x7a], [237, 0, 0xb7]]) {
    step()
    assert.deepEqual([item.x, item.xPositionFraction, item.xSpeed, item.yMoveForce, item.state], [x, fraction, 0x30, force, 0xc6])
  }
  for (let tick = 0; tick < 30 && item.state === 0xc6; tick++) step()
  assert.deepEqual([item.state, item.y, item.ySpeed, item.yMoveForce], [0x86, 136, 0, 0])
  const landedX = item.x
  const landedSprite = powerUp.sprite
  assert.ok(landedSprite && landedSprite.y === 144)
  step()
  assert.deepEqual([item.x, item.y], [landedX + 3, 136])
  assert.deepEqual(attempt.powerUpSprite, { ...landedSprite, x: landedX - 65 })
})

test('a struck block replaces a cleared-ID alias kick award using the preceding enemy relative X', () => {
  for (const precedingEnemy of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: precedingEnemy
        ? Uint8Array.of(0x46, 0x80 | Goomba, 0x58, 0x2e, 0xff)
        : Uint8Array.of(0x48, 0xae, 0xff),
    })
    const { attempt } = game
    const { enemies, player, blockObjects: { powerUp } } = attempt
    const blocks = attempt['parser'].blockBuffer
    powerUp.spawn(214, 133)
    powerUp.displace()
    attempt.scrollX = 65
    const step = (x = 105, y = 160) => {
      Object.assign(player, { x, y, xSpeed: 0, ySpeed: 1, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
      return game.step()
    }
    for (let frame = 1; frame <= 21; frame++) step()
    assert.equal(step(214, 104)?.squareOne, Sfx_EnemySmack)
    const kick = powerUp.scorePopup
    assert.equal(kick?.scoreCode, 0x0a)
    const item = powerUp['item']
    assert.ok(item)
    const walker = enemies['slots'][0]
    if (precedingEnemy) {
      assert.ok(walker && typeof walker === 'object' && 'x' in walker && 'y' in walker)
      Object.assign(walker, { x: 190, y: 120 })
    }
    attempt.scrollX = 66
    blocks.setMetatile(14, 6, 0x54)
    blocks.setMetatile(14, 7, STRUCK_BLOCK_METATILE)
    assert.equal(step()?.squareOne, undefined, 'the terrain hit does not queue a smack')
    assert.deepEqual([item.x, item.y, item.state, item.xSpeed, item.ySpeed, item.movingDirection], [217, 118, 0x82, 0x10, -3, Right_Dir])
    assert.equal(blocks.getMetatile(14, 7), 0, 'the marker in the post-move cell is consumed')
    assert.equal(blocks.getMetatile(14, 6), 0x54, 'the hit skips the leading side probe')
    assert.equal(attempt.pickupScoreSprite, kick)
    const popup = powerUp.scorePopup
    const base = attempt['enemySpriteOffsets'][5]
    assert.deepEqual(popup, { x: precedingEnemy ? 124 : 149, y: 111, scoreCode: 1, oamOffset: base })
    for (let elapsed = 1; elapsed <= 6; elapsed++) {
      step()
      if (elapsed === 1) {
        assert.equal(attempt.pickupScoreSprite, popup)
        assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y, attempt.powerUpSprite?.oamOffset], [151, 126, base])
      }
      assert.equal(game.score, elapsed < 5 ? 0 : 100)
    }
  }
})

test('struck-block demotion uses the saved X byte and retains the Koopa ID through a rearm', () => {
  const blocks = new BlockBuffer()
  const slot = new PowerUpSlot(blocks)
  slot.rearmFromOrdinarySlot(false, { x: 214, y: 120 })
  for (const [savedX, expectedId] of [
    [0x08, 0], [0x09, 1], [0x0a, 1], [0x0c, 1], [0x0e, 0], [0x0d, 1], [0x10, 0], [0x0f, 1], [0x11, 1],
  ]) {
    const item = slot['item']
    assert.ok(item)
    Object.assign(item, { x: 214, y: 120, state: 0x86, xSpeed: 0x30, ySpeed: 0, behindBackground: false })
    blocks.setMetatile(14, 7, STRUCK_BLOCK_METATILE)
    slot.step(2, 66, false, 105, 0x70, true, 'koopa', savedX)

    assert.equal(item.localId, expectedId, `saved X=$${savedX.toString(16)}`)
    assert.deepEqual([item.x, item.y, item.state, item.kind], [217, 118, 0x82, 'mushroom'])
    assert.deepEqual(slot.sprite, { x: 217, y: 126, behindBackground: false, oamOffset: 0x70 })
    slot.stepScorePopup(0x20, 0x70)
    assert.deepEqual(slot.scorePopup, { x: savedX, y: 111, scoreCode: 1, oamOffset: 0x70 })
    slot.rearmFromOrdinarySlot(false)
    assert.equal(slot['item']?.localId, expectedId)
  }
  slot.displace()
  slot.rearmFromOrdinarySlot(false)
  assert.equal(slot['item']?.localId, 0, 'erasure clears the physical ID')
})

test('clearing the ordinary power-up caller leaves a normal slot-five Koopa and its pending score', () => {
  for (const [savedX, rearm, frozen] of [[0x0e, false, false], [0x0d, true, false], [0x0d, true, true]] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x46, 0x80 | Goomba, 0x58, 0x2e, ...(rearm ? [0x88, 0x2e] : []), 0xff),
    })
    const { attempt } = game
    const { enemies, player, blockObjects: { powerUp } } = attempt
    const step = (x = 105, y = 160) => {
      Object.assign(player, { x, y, xSpeed: 0, ySpeed: 1, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
      return game.step()
    }
    powerUp.spawn(214, 133)
    powerUp.displace()
    attempt.scrollX = 65
    for (let frame = 1; frame <= 21; frame++) step()
    assert.equal(step(214, 104)?.squareOne, Sfx_EnemySmack)
    const item = powerUp['item']
    const walker = enemies['slots'][0]
    assert.ok(item && walker && typeof walker === 'object' && 'x' in walker && 'y' in walker)
    Object.assign(item, { xPositionFraction: 0xc0, yPositionFraction: 0x40, yMoveForce: 0x74, intervalTimer: 0x0e })
    Object.assign(walker, { x: 66 + savedX, y: 120 })
    attempt.scrollX = 66
    attempt['parser'].blockBuffer.setMetatile(14, 7, STRUCK_BLOCK_METATILE)
    step()
    const aliasPopup = powerUp.scorePopup
    assert.equal(aliasPopup?.scoreCode, 1)

    enemies['clearOrdinaryEnemies']()
    step()
    const koopa = enemies['slots'][5]
    assert.ok(koopa && typeof koopa === 'object' && 'id' in koopa && 'retainedSlotKoopa' in koopa)
    assert.equal(koopa.id, savedX & 1)
    assert.ok(koopa.retainedSlotKoopa)
    const { x, y, xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce, intervalTimer } = koopa.retainedSlotKoopa
    assert.deepEqual([x, y, xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce, intervalTimer],
      [217, 115, 0x10, -3, 0x40, 0xb4, 0xb1, 0x0e])
    assert.equal(attempt.pickupScoreSprite, aliasPopup)
    assert.equal(attempt.powerUpSprite?.x, 151, 'DMA still uploads the last mushroom draw')
    const [staged] = enemies.sprites
    assert.deepEqual(staged, { x: 151, y: 126, flipH: false, koopa: 'upsideDownShell', ...(rearm ? { red: true } : {}) })
    const popup = enemies.scorePopups[0]
    assert.deepEqual(popup, { x: savedX, y: 110, scoreCode: 1 })
    assert.equal(enemies.scorePopupOamOffset(popup), attempt['enemySpriteOffsets'][5])

    step()
    assert.equal(attempt.powerUpSprite, undefined)
    assert.equal(attempt.enemySprites[0], staged)
    assert.equal(attempt.enemyScoreSprites[0], popup)
    const lastPosition = { x: koopa.x, y: koopa.y }
    if (rearm) attempt.scrollX = 81
    if (frozen) player.growFromMushroom()
    step()
    if (rearm) {
      const setupKoopa = enemies['slots'][5]
      assert.ok(setupKoopa && typeof setupKoopa === 'object' && 'retainedSlotKoopa' in setupKoopa)
      assert.equal(setupKoopa.retainedSlotKoopa?.state, 1)
      assert.deepEqual(enemies.sprites[0], { x: lastPosition.x - 81, y: lastPosition.y, flipH: false, koopa: 'walk1', red: true })
      const setupPopup = enemies.scorePopups[0]
      assert.equal(setupPopup?.scoreCode, 1)
      assert.ok(attempt['blockSpriteOffsets'].includes(enemies.scorePopupOamOffset(setupPopup) ?? -1), 'rearm state 1 selects the alternate score pair')
      const resumedPosition = { x: setupKoopa.x, y: setupKoopa.y }
      assert.deepEqual([setupKoopa.x, setupKoopa.y, setupKoopa.xPositionFraction, setupKoopa.yPositionFraction, setupKoopa.yMoveForce, setupKoopa.ySpeed],
        frozen ? [216, 113, 0xc0, 0x65, 0xee, -3] : [217, 111, 0xc0, 0x53, 0x2b, -2])
      step()
      const newItem = powerUp['item']
      assert.ok(newItem)
      assert.deepEqual([newItem.localId, newItem.x, newItem.y, newItem.state], [1, resumedPosition.x, resumedPosition.y, 1])
      assert.equal(enemies['slots'][5], undefined)
      assert.equal(powerUp.scorePopup?.scoreCode, 1)
    } else step()
    assert.equal(game.score, 0)
    step()
    assert.equal(player.isFrozen, frozen)
    assert.equal(game.score, 100, 'the original popup credits on its original fifth tick')
    step()
    assert.equal(game.score, 100)
  }
})

test('a block Star overwrites a direct slot-five Koopa without resetting motion, interval, or pending score', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
  })
  const { attempt, attempt: { enemies, player, blockObjects } } = game
  const { powerUp } = blockObjects
  player.x = 105
  game.step()
  powerUp.rearmFromOrdinarySlot(false, { x: 78, y: 121 })
  const original = powerUp['item']
  assert.ok(original)
  Object.assign(original, { intervalTimer: 7, xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  attempt.scrollX = 65
  attempt['parser'].blockBuffer.setMetatile(5, 7, STRUCK_BLOCK_METATILE)
  game.step()
  const [koopa] = enemies.sprites
  const [score] = enemies.scorePopups
  assert.deepEqual(koopa, { x: 13, y: 121, flipH: false, koopa: 'walk2' })
  assert.deepEqual(score, { x: 13, y: 112, scoreCode: 1 })
  assert.equal(enemies.scorePopupOamOffset(score), attempt['enemySpriteOffsets'][5])
  enemies['clearOrdinaryEnemies']()

  attempt['parser'].blockBuffer.setMetatile(10, 8, 0x57)
  Object.assign(player, { x: 153, y: 150, xSpeed: 0, ySpeed: -2, yPositionFraction: 0, yMoveForce: 0, state: PlayerState.Jumping })
  game['intervalControl'] = 0
  assert.equal(game.step()?.squareOne, Sfx_Bump)
  assert.equal(enemies['slots'][5], undefined)
  const item = powerUp['item']
  assert.ok(item)
  assert.deepEqual([item.x, item.y, item.kind, item.localId, item.state, item.intervalTimer],
    [160, 152, 'star', 0x2e, 1, 6], 'the shared timer edge precedes the player’s block hit')
  assert.deepEqual([item.xSpeed, item.movingDirection, item.ySpeed, item.xPositionFraction, item.yPositionFraction, item.yMoveForce],
    [-0x10, Left_Dir, -3, 0x95, 0x1c, 0xa9])

  assert.equal(attempt.enemySprites[0], koopa)
  assert.equal(attempt.enemyScoreSprites[0], score)
  const replacementScore = powerUp.scorePopup
  assert.deepEqual(replacementScore, { x: 13, y: 111, scoreCode: 1, oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot] })
  player.x = 105
  game.step()
  assert.equal(attempt.pickupScoreSprite, replacementScore)
  for (let phase = 5; phase <= 8; phase++) {
    game.step()
    assert.equal(game.score, phase >= 7 ? 100 : 0)
  }
  for (let phase = 9; phase <= 69; phase++) game.step()
  assert.deepEqual([item.x, item.y, item.xPositionFraction, item.yPositionFraction, item.yMoveForce], [161, 132, 0x95, 0xc5, 0xc5])
  assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [95, 143])
  game.step()
  assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [96, 140])
  assert.equal(game.score, 100)
})

test('Bowser copies over a direct slot-five Koopa without resetting its two timers or pending score', () => {
  const { game, attempt, enemies, blockObjects, boss, stepAt } = plainSlotFiveBowserFixture()
  const { powerUp } = blockObjects
  enemies['eraseSlot'](5, true)
  powerUp.retainDisplacedMotion({ frameTimer: 6, xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  powerUp.rearmFromOrdinarySlot(false, { x: 288, y: 121 })
  powerUp.intervalTimer = 7
  attempt['parser'].blockBuffer.setMetatile(18, 7, STRUCK_BLOCK_METATILE)
  game['intervalControl'] = 10
  boss.disguise = Goomba
  stepAt(124)
  const koopa = enemies['slots'][5]
  assert.ok(koopa && typeof koopa === 'object' && 'retainedSlotKoopa' in koopa && koopa.retainedSlotKoopa)
  const { scorePopup, xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce, intervalTimer } = koopa.retainedSlotKoopa
  assert.ok(scorePopup)
  const koopaDraw = enemies.sprites.find(sprite => sprite.koopa)
  const [oldPopup] = enemies.scorePopups
  assert.ok(koopaDraw && oldPopup?.scoreCode === 1)
  assert.equal(enemies.scorePopupOamOffset(oldPopup), attempt['enemySpriteOffsets'][5])
  assert.deepEqual([powerUp.enemyFrameTimer, intervalTimer], [5, 7])

  boss.disguise = undefined
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  game['intervalControl'] = 0
  stepAt(124)
  assert.ok(attempt.enemySprites.includes(koopaDraw))
  assert.equal(attempt.enemyScoreSprites[0], oldPopup)
  const rear = enemies['slots'][5]
  assert.ok(rear && typeof rear === 'object' && 'bowser' in rear && rear.bowser === boss)
  assert.deepEqual([rear.frameTimer, powerUp.intervalTimer], [4, 6])
  assert.deepEqual([rear.xSpeed, rear.ySpeed, rear.xPositionFraction, rear.yPositionFraction, rear.yMoveForce, rear.movingDirection],
    [xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce, Left_Dir])
  assert.equal(rear.scorePopup, scorePopup)
  const [popup] = enemies.scorePopups
  assert.deepEqual(popup, { ...oldPopup, y: oldPopup.y - 1 })
  assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
  const bank = attempt['enemySpriteOffsets'][5]
  const position = boss.rearPosition(koopa.x)
  const rearDraw = enemies.linkedTileOwners.get(bank)
  assert.ok(rearDraw && 'bowserPose' in rearDraw && rearDraw.bowserPose?.startsWith('rear'))
  assert.deepEqual([rearDraw.x, rearDraw.y], [position.x + 16 - 124, position.y + 8])

  stepAt(124)
  assert.deepEqual([rear.frameTimer, powerUp.intervalTimer], [3, 6])
  assert.equal(attempt.linkedTileOwners.get(bank), rearDraw)
  assert.equal(attempt.enemyScoreSprites[0], popup)
  for (const score of [0, 0, 100, 100]) {
    stepAt(124)
    assert.equal(game.score, score)
  }
})

test('a block Star inherits an offscreen Koopa’s last slot-five motion but not its timer or award', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
  })
  const { attempt, attempt: { enemies, player, blockObjects } } = game
  const { powerUp } = blockObjects
  player.x = 105
  game.step()
  powerUp.rearmFromOrdinarySlot(false, { x: 78, y: 121 })
  const original = powerUp['item']
  assert.ok(original)
  Object.assign(original, { intervalTimer: 7, xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  attempt.scrollX = 65
  attempt['parser'].blockBuffer.setMetatile(5, 7, STRUCK_BLOCK_METATILE)
  game.step()
  const [score] = enemies.scorePopups
  assert.deepEqual(score, { x: 13, y: 112, scoreCode: 1 })
  enemies['clearOrdinaryEnemies']()

  attempt.scrollX = 150
  player.x = 190
  game.step()
  assert.equal(enemies['slots'][5], undefined, 'movement crosses the inclusive left bound at X=77')
  assert.equal(attempt.enemyScoreSprites[0], score, 'erasure does not change the previous upload')
  assert.deepEqual(enemies.scorePopups, [], 'the erased score does not stage again')

  assert.equal(blockObjects.tryHit(16, 8, 0x57), 'bumped')
  const item = powerUp['item']
  assert.ok(item)
  assert.deepEqual([item.x, item.y, item.kind, item.state, item.intervalTimer], [256, 152, 'star', 1, 0])
  assert.deepEqual([item.xSpeed, item.movingDirection, item.ySpeed, item.xPositionFraction, item.yPositionFraction, item.yMoveForce],
    [-0x10, Left_Dir, -3, 0x95, 0xc5, 0xe6])
  game.step()
  assert.deepEqual(attempt.enemyScoreSprites, [])
  assert.equal(attempt.pickupScoreSprite, undefined)
  for (let phase = 5; phase <= 69; phase++) game.step()
  assert.deepEqual([item.x, item.y, item.ySpeed, item.xPositionFraction, item.yPositionFraction, item.yMoveForce],
    [257, 133, -2, 0x95, 0xab, 2])
  assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [106, 143])
  game.step()
  assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [107, 141])
  assert.equal(game.score, 0, 'the retired Koopa’s unpaid score never credits')
})

test('a falling direct slot-five Koopa keeps its award through the page crossing but not the next draw', () => {
  for (const crossingPhase of [6, 7]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x48, 0xae, 0xff),
    })
    const { attempt, attempt: { enemies, player, blockObjects } } = game
    const { powerUp } = blockObjects
    player.x = 105
    game.step()
    powerUp.rearmFromOrdinarySlot(false, { x: 78, y: 121 })
    attempt.scrollX = 65
    attempt['parser'].blockBuffer.setMetatile(5, 7, STRUCK_BLOCK_METATILE)
    game.step()
    const koopa = enemies['slots'][5]
    assert.ok(koopa && typeof koopa === 'object' && 'retainedSlotKoopa' in koopa)
    assert.equal(enemies.scorePopups[0]?.scoreCode, 1)
    enemies['clearOrdinaryEnemies']()
    for (let phase = 3; phase < crossingPhase; phase++) game.step()

    Object.assign(koopa, { x: 200, y: 254, xSpeed: -0x10, ySpeed: 3, xPositionFraction: 0x40,
      yPositionFraction: 0x40, yMoveForce: 0x20, intervalTimer: 7 })
    game['intervalControl'] = 0
    game.step()
    assert.equal(enemies['slots'][5], koopa)
    assert.ok(koopa.retainedSlotKoopa)
    assert.deepEqual([koopa.x, koopa.y, koopa.retainedSlotKoopa.intervalTimer], [199, 257, 6])
    const lastScore = enemies.scorePopups[0]
    assert.equal(lastScore?.scoreCode, 1)
    assert.deepEqual(enemies.sprites, [])
    const points = crossingPhase === 7 ? 100 : 0
    assert.equal(game.score, points)

    game.step()
    assert.equal(enemies['slots'][5], undefined)
    assert.deepEqual(attempt.enemySprites, [])
    assert.equal(attempt.enemyScoreSprites[0], lastScore)
    assert.deepEqual(enemies.scorePopups, [])
    assert.deepEqual([koopa.x, koopa.y], [198, 257], 'the masked draw clears state before horizontal movement')
    assert.equal(game.score, points)

    assert.equal(blockObjects.tryHit(16, 8, 0x57), 'bumped')
    const item = powerUp['item']
    assert.ok(item)
    assert.deepEqual([item.xSpeed, item.ySpeed, item.xPositionFraction, item.yPositionFraction, item.yMoveForce, item.intervalTimer],
      [-0x10, 3, 0x40, 0x60, 0x5d, 0])
    game.step()
    assert.deepEqual(attempt.enemyScoreSprites, [])
    assert.equal(attempt.pickupScoreSprite, undefined)
    assert.equal(game.score, points)
  }
})

test('an empty slot five reads an entrance and initializes a stream power-up without stepping it early', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x4e, 0xa5, 3, 0x48, 0x2e, 0x5e, 0x25, 2, 0xff),
  })
  const { attempt } = game
  const { enemies, player, blockObjects: { powerUp } } = attempt
  for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + slot * 16, y: 160 }))
  const step = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    return game.step()
  }
  attempt['tasks']['taskNumber'] = 7
  step(65)
  assert.equal(enemies.entrance, undefined)
  attempt['tasks']['taskNumber'] = 0
  step(65)
  assert.deepEqual(enemies.entrance, { kind: 'entrance', x: 320, areaPointer: 0xa5, world: 0, page: 3 })

  game['frameCounter'] = 3
  assert.equal(step(65)?.squareTwo, Sfx_GrowPowerUp)
  const item = powerUp['item']
  assert.ok(item)
  assert.deepEqual([item.x, item.y, item.kind, item.state, powerUp.sprite], [320, 128, 'mushroom', 1, undefined])
  for (let tick = 0; tick < 20; tick++) step(100)
  assert.deepEqual([item.y, item.state], [123, 6])
  assert.equal(enemies.entrance?.page, 3, 'the occupying item keeps the next entrance pending')
  assert.equal(attempt.powerUpSprite, undefined)
  powerUp.displace()
  step(100)
  assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [220, 131])
  assert.equal(enemies.entrance?.page, 2)
})

test('the frenzy fallback reserves an inert tail for a displaced single-section vine', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x46, 0x86, 0xf6, Goomba, 0xff),
  })
  const { attempt } = game
  const { enemies, player, blockObjects } = attempt
  const step = () => {
    attempt.scrollX = 50
    player.x = 90
    return game.step()
  }
  for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + slot * 16, y: 160 }))
  enemies.spawnVine(160, 144)
  const vine = enemies['slots'][5]
  assert.ok(vine && 'height' in vine)
  vine.height = 48
  step()
  assert.equal(vine.tailSlot, undefined)

  blockObjects.powerUp.spawn(208, 112, 'flower')
  enemies['eraseSlot'](0)
  step()
  const walker = enemies['slots'][0]
  assert.ok(walker && typeof walker === 'object' && 'id' in walker && walker.id === Goomba,
    'the in-window stream record takes priority')
  assert.equal(vine.tailSlot, undefined)
  enemies['eraseSlot'](0)
  enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
  step()
  assert.ok(enemies.frenzyBills[0], 'the frenzy takes priority over the vine fallback')
  assert.equal(vine.tailSlot, undefined)
  enemies.queueAreaFrenzy(Stop_Frenzy)
  const frenzySlot = enemies['slots'].indexOf(enemies.frenzyBills[0])
  assert.ok(frenzySlot >= 0)
  enemies['eraseSlot'](frenzySlot)
  let linkCue = step()
  if (vine.tailSlot === undefined) linkCue = step()
  const tail = vine.tailSlot
  assert.ok(tail !== undefined, 'the beyond-lookahead record allows the fallback once the frenzy stops')
  assert.equal(enemies['slots'][tail], vine)
  assert.equal(vine.height, 48)
  assert.equal(blockObjects.powerUp.occupied, true)
  assert.equal(linkCue?.squareTwo, Sfx_GrowVine)
  step()
  assert.equal(attempt.enemySprites.some(sprite => sprite.vineHeight !== undefined), false)
  assert.equal(enemies['slots'][tail], vine)
})

test('task seven blocks vine linking, but a master freeze does not block enemy allocation', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x46, 0x80 | Goomba, 0xff), flatGround())
  const player = new MarioPlayer(90, 176)
  player.growFromMushroom()
  enemies.spawnVine(160, 144)
  const tip = enemies['slots'][5]
  assert.ok(tip && typeof tip === 'object' && 'height' in tip)
  tip.height = 47
  const step = (camera: number, task: number, phase: number) =>
    enemies.step(camera, task, player, false, false, player.x - camera, false, 0, phase)

  step(50, 0x0f, 2)
  assert.equal(tip.height, 48, 'task seven gates loading, not the live tip')
  assert.equal(tip.tailSlot, undefined)
  assert.equal(enemies['slots'][0], undefined)
  step(50, 6, 3)
  const walker = enemies['slots'][0]
  assert.ok(walker && typeof walker === 'object' && 'id' in walker && walker.id === Goomba)
  assert.equal(tip.tailSlot, 1)
  assert.ok(enemies.sprites.some(sprite => sprite.linkedVine && sprite.vineHeight === 49))
  assert.equal(enemies.sprites.length, 1, 'the newly loaded walker has not dispatched')

  step(100, 7, 4)
  assert.ok(player.isFrozen)
  assert.equal(walker.x, 320)
  assert.ok(enemies.sprites.some(sprite => sprite.x === 220 && sprite.y === 112))
})

test('the sixth-slot vine fallback revives the tip using the aliased setup coordinates', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt } = game
  const { enemies, player, blockObjects: { powerUp }, fireballs } = attempt
  attempt.scrollX = 100
  player.x = 140
  for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + slot * 16, y: 160 }))
  enemies.spawnVine(160, 144)
  const original = enemies['slots'][5]
  assert.ok(original && 'height' in original)
  original.height = 48
  powerUp.spawn(208, 112, 'flower')
  const item = powerUp['item']
  assert.ok(item)
  item.state = 6
  game.step()
  assert.equal(enemies['slots'][5], undefined)
  assert.ok(powerUp.sprite)
  assert.equal(original.tailSlot, undefined)

  fireballs['slots'][1].y = 1
  powerUp.displace()
  assert.equal(game.step()?.squareTwo, Sfx_GrowVine)
  const revived = enemies['slots'][5]
  assert.ok(revived && 'height' in revived && attempt.powerUpSprite)
  assert.deepEqual([revived.x, revived.y, revived.startY, revived.height, revived.tailSlot], [0x100 + PiranhaPlant, 0, 144, 48, 5])
  assert.equal(enemies.sprites.some(sprite => sprite.vineHeight !== undefined), false, 'setup ends the slot dispatch')

  game.step()
  const draw = enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
  assert.ok(draw?.vineHeight !== undefined && draw.vineHeight > 48)
  const bank = enemies.spriteOamOffset(draw)
  assert.deepEqual([draw.y, draw.vineStartY, draw.vineTailOamOffset], [255, 144, bank])
  const tiles = composeVineTiles(draw.x, draw.y, draw.vineHeight, true, bank, draw.vineTailOamOffset, draw.vineStartY)
  assert.deepEqual(tiles.map(tile => [tile.index, tile.y]), [[6, 47], [7, 55], [8, 63], [9, 71], [10, 79], [11, 87]])
  assert.equal(attempt.enemySprites.some(sprite => sprite.vineHeight !== undefined), false)
  game.step()
  assert.ok(attempt.enemySprites.includes(draw))
  assert.equal(attempt.powerUpSprite, undefined)
})

test('a linked vine uploads the shuffled slot-five tip and ordinary-slot tail together', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
  const { attempt } = game
  const { enemies } = attempt
  for (let slot = 0; slot < 3; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 200 + slot * 16, y: 160 }), true)
  enemies.spawnVine(96, 240)
  game.step()
  const vine = enemies['slots'][5]
  assert.ok(vine && 'tailSlot' in vine)
  assert.equal(vine.tailSlot, 3)
  vine.height = 96
  const banks = (sprites: typeof attempt.enemySprites) => {
    const draw = sprites.find(sprite => sprite.vineHeight !== undefined)
    return draw && [draw.y, enemies.spriteOamOffset(draw), draw.vineTailOamOffset]
  }

  game.step()
  assert.equal(banks(attempt.enemySprites), undefined)
  assert.deepEqual(banks(enemies.sprites), [144, 0x70, 0x40])
  assert.deepEqual(enemies.specialBankWrites, [0x70, 0x40])
  game.step()
  assert.deepEqual(banks(attempt.enemySprites), [144, 0x70, 0x40])
  assert.deepEqual(attempt.specialBankWrites, [0x70, 0x40])
  assert.deepEqual(banks(enemies.sprites), [144, 0xa8, 0x78])
  game.step()
  assert.deepEqual(banks(attempt.enemySprites), [144, 0xa8, 0x78])
  assert.deepEqual(banks(enemies.sprites), [144, 0x28, 0xd0])
})

test('a vine tail keeps writing its saved bank after ordinary cleanup and yields to a late cannon draw', () => {
  for (const cannon of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), areaType: AreaType.Castle, objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x48, 0xad, 0xff),
    })
    game['currentWorld'] = 7
    game['startAttempt'](game.attempt.area, 0, true)
    const { attempt } = game
    const { enemies, player } = attempt
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    stepAt(65)
    enemies.spawnVine(208, 216)
    stepAt(124)
    const vine = enemies['slots'][5]
    const boss = enemies.bowser
    assert.ok(boss && vine && 'tailSlot' in vine)
    vine.height = 96
    const slot = vine.tailSlot
    assert.equal(slot, 2)
    stepAt(124)
    for (let hit = 0; hit < 5; hit++) assert.equal(enemies.hitByFireball(boss.x, boss.y + 4, 124, player.x), true)
    const outgoing = enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
    assert.ok(outgoing)
    boss.y = 0xe0
    stepAt(124)
    assert.ok(attempt.enemySprites.includes(outgoing))
    assert.equal(enemies['slots'][slot], undefined)
    assert.equal(enemies['slots'][5], vine)
    assert.equal(vine.tailSlot, slot)
    const bank = () => attempt['enemySpriteOffsets'][slot]
    const offsets = [0, 4, 8, 12, 16, 20]
    const checkedVine = () => {
      const draw = enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
      assert.ok(draw && draw.vineTailOamOffset === bank())
      assert.ok(offsets.every(offset => enemies.linkedTileOwners.get(bank() + offset) === draw))
      return draw
    }
    const emptyTail = checkedVine()
    for (let i = 0; i < slot; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 624 + i * 16, y: 160 }), true)

    if (cannon) {
      enemies.registerCannon({ x: 360, y: 120 })
      enemies['randomBits'].fill(0)
      enemies.stepCannons(124, player, true, false, 0, attempt['enemySpriteOffsets'])
      const [bill] = enemies.cannonBills
      assert.equal(enemies['slots'][slot], bill)
      assert.equal(enemies.linkedTileOwners.get(bank()), emptyTail, 'cannon initialization does not write')
      stepAt(124)
      const draw = enemies.sprites.find(sprite => sprite.bulletBill)
      assert.ok(draw && enemies.spriteOamOffset(draw) === bank())
      assert.ok(offsets.every(offset => enemies.linkedTileOwners.get(bank() + offset) === draw))
      Object.assign(bill, { x: 384, xSpeed: 0 })
      stepAt(124)
      assert.ok(offsets.every(offset => enemies.linkedTileOwners.has(bank() + offset)
        && enemies.linkedTileOwners.get(bank() + offset) === undefined), 'a late masked Bill clears the vine tail')
    } else {
      assert.equal(enemies.spawnPiranhaPlant({ x: 260, y: 145 }), true)
      const plant = enemies.pipePlants.find(plant => plant.x === 260)
      assert.ok(plant && enemies['slots'][slot] === plant)
      stepAt(124)
      assert.ok(enemies.sprites.some(sprite => sprite.piranhaFrame !== undefined && enemies.spriteOamOffset(sprite) === bank()))
      checkedVine()
      assert.ok(plant.collisionBox)
      assert.equal(enemies.hitByFireball(plant.collisionBox.left, plant.collisionBox.top, 124, player.x), true)
      stepAt(124)
      const [popup] = enemies.scorePopups
      assert.equal(enemies.scorePopupOamOffset(popup), bank())
      checkedVine()
      for (let elapsed = 1; elapsed <= 5; elapsed++) {
        stepAt(124)
        assert.deepEqual(attempt.enemyScoreSprites, [])
        assert.equal(game.score, elapsed < 5 ? 0 : 200)
      }
      stepAt(208)
      assert.equal(enemies['slots'][5], undefined)
      assert.equal(enemies['slots'][slot], undefined, 'KillVine erases the saved tail slot, including its new occupant')
    }
  }
})

test('a vine block displaces the live power-up but preserves its last staged draw', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
  const { attempt } = game
  const { enemies, blockObjects } = attempt
  const { powerUp } = blockObjects
  powerUp.spawn(208, 112, 'flower')
  assert.ok(powerUp['item'])
  powerUp['item'].state = 6
  game.step()
  const stagedItem = powerUp.sprite
  assert.ok(stagedItem)

  assert.equal(blockObjects.tryHit(6, 7, 0x56), 'bumped')
  assert.equal(powerUp.occupied, false)
  const vine = enemies['slots'][5]
  assert.ok(vine && 'height' in vine)
  vine.height = 8
  game.step()
  assert.deepEqual(attempt.powerUpSprite, stagedItem)
  assert.equal(attempt.enemySprites.some(draw => draw.vineHeight !== undefined), false)
  game.step()
  assert.equal(attempt.powerUpSprite, undefined)
  assert.equal(attempt.enemySprites[0]?.vineHeight, 9)
})

test('a block vine advances a pending pickup, including through a stop, until offscreen cleanup', () => {
  for (const stopped of [false, true]) for (const [kind, retire] of [
    ['star', false], ['extraLife', false], ['extraLife', true],
  ] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
    })
    const { attempt, attempt: { enemies, player, blockObjects } } = game
    const { powerUp } = blockObjects
    attempt.scrollX = 160
    player.x = 200
    powerUp.spawn(208, 192, kind)
    const item = powerUp['item']
    assert.ok(item)
    item.state = 0x80
    game['frameCounter'] = 1
    assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
    const pickup = powerUp.scorePopup
    const pending = powerUp['popup']
    assert.ok(pickup && pending)

    if (stopped) {
      for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 512 + slot * 16, y: 160 }))
      enemies.queueAreaFrenzy(Stop_Frenzy)
      game.step()
      assert.equal(attempt.pickupScoreSprite, pickup)
      assert.equal(enemies['inactiveFrenzySlots'].get(5)?.scorePopup, pending)
      assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }])
      enemies.clearPiranhaPlants()
    }
    const stopDraws = [...enemies.scorePopups]

    assert.equal(blockObjects.tryHit(24, 7, 0x56), 'bumped')
    const vine = enemies['slots'][5]
    assert.ok(vine && 'height' in vine)
    assert.equal(vine.scorePopup, pending)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(powerUp['popup'], undefined)
    assert.equal(game.step()?.squareTwo, Sfx_GrowVine)
    const tail = vine.tailSlot
    assert.ok(tail !== undefined && tail < 5)
    assert.equal(enemies['slots'][tail], vine)
    assert.equal(attempt.pickupScoreSprite, stopped ? undefined : pickup)
    assert.deepEqual(attempt.enemyScoreSprites, stopDraws)
    const firstAge = stopped ? 2 : 1
    const first = { x: pickup.x, y: pickup.y - firstAge, scoreCode: pickup.scoreCode }
    const [firstPopup] = enemies.scorePopups
    assert.deepEqual(enemies.scorePopups, [first])
    assert.equal(enemies.scorePopupOamOffset(firstPopup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
    assert.equal(enemies.sprites.some(draw => draw.vineHeight !== undefined), false)

    // Bring the cleanup case to drawable height before the scheduled credit tick.
    if (retire) vine.height = 8
    for (let age = firstAge + 1; age <= 6; age++) {
      const [staged] = enemies.scorePopups
      if (retire && age === 5) {
        attempt.scrollX = 384
        player.x = 424
      }
      const cue = game.step()
      const credited = !retire && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged ? [staged] : [])
      assert.equal(attempt.pickupScoreSprite, undefined)
      if (retire && age === 5) {
        assert.ok(staged)
        assert.ok(attempt.enemySprites.some(draw => draw.vineHeight !== undefined))
        assert.deepEqual([enemies['slots'][5], enemies['slots'][tail], enemies['vineHistory']], [undefined, undefined, undefined])
        assert.deepEqual(enemies.scorePopups, [])
      } else if (!retire) {
        assert.ok(vine.height < 8)
        assert.deepEqual(enemies.scorePopups, [{ ...first, y: pickup.y - age }])
        assert.equal(enemies.sprites.some(draw => draw.vineHeight !== undefined), false)
      }
    }
  }
})

test('a linked slot-five vine leaves inherited motion for a later block Star', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, header: { ...base.header, terrainControl: 0 },
    objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { attempt, attempt: { enemies, blockObjects } } = game
  const { powerUp } = blockObjects
  powerUp.spawn(64, 160, 'star')
  const previous = powerUp['item']
  assert.ok(previous)
  Object.assign(previous, { state: 0x80, xSpeed: -0x20, movingDirection: Left_Dir, ySpeed: -2,
    xPositionFraction: 0x95, yPositionFraction: 0x60, yMoveForce: 0x50 })
  powerUp.step(2, 0, false)

  assert.equal(blockObjects.tryHit(6, 11, 0x56), 'bumped')
  assert.equal(powerUp.occupied, false)
  for (let phase = 1; phase <= 112; phase++) game.step()
  const [vine] = enemies.sprites
  assert.ok(vine?.linkedVine && vine.vineTailOamOffset !== undefined)
  assert.deepEqual([vine.x, vine.y, vine.vineHeight], [96, 152, 56])

  assert.equal(blockObjects.tryHit(10, 8, 0x57), 'bumped')
  const item = powerUp['item']
  assert.ok(item)
  assert.deepEqual([item.x, item.y, item.xSpeed, item.movingDirection, item.ySpeed, item.xPositionFraction, item.yPositionFraction, item.yMoveForce],
    [160, 152, -0x20, Left_Dir, -2, 0x95, 0xb0, 0x6c])
  game.step()
  assert.equal(attempt.enemySprites[0], vine)
  game.step()
  assert.deepEqual(attempt.enemySprites, [])
  for (let phase = 115; phase <= 181; phase++) game.step()
  assert.deepEqual([item.x, item.y, item.xPositionFraction, item.yPositionFraction, item.yMoveForce], [161, 134, 0x95, 0x1c, 0x88])
  assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [160, 143])
  game.step()
  assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [161, 142])
})

test('a block vine preserves a displaced firework’s speeds through growth', () => {
  const { game, attempt, enemies, blockObjects, powerUp, burst, staged } = liveSlotFiveFireworkBeforeCompletion()
  assert.equal(blockObjects.tryHit(18, 10, 0x56), 'bumped')
  assert.equal(enemies.hasFireworkSlot(5), false)
  assert.equal(enemies['specialSlotFlagOverride'], undefined, 'the vine starts with a plain active flag')
  assert.equal(game.step()?.squareTwo, Sfx_GrowVine)
  assert.deepEqual(attempt.uploadedFireworkSprites, [staged])
  assert.deepEqual([burst.frame, burst.timer], [2, 1])

  for (let tick = 0; tick < 20; tick++) assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual(attempt.uploadedFireworkSprites, [])
  const vine = enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
  assert.ok(vine?.vineHeight)
  assert.deepEqual([vine.x, vine.y], [128, 192 - vine.vineHeight])
  const interval = powerUp.intervalTimer
  assert.equal(blockObjects.tryHit(16, 8, 0x57), 'bumped')
  const star = powerUp['item']
  assert.ok(star)
  assert.deepEqual([star.xSpeed, star.ySpeed, star.movingDirection], [2, 1, Left_Dir])
  assert.deepEqual([star.xPositionFraction, star.yPositionFraction, star.yMoveForce, star.intervalTimer],
    [0x95, 0x98, 0x68, interval])
  game.step()
  assert.ok(attempt.enemySprites.includes(vine))
  assert.equal(game.score, 0)
})

test('a block vine carries the slot-five Bowser frame timer through growth and recopy', () => {
  const { attempt, enemies, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture()
  Object.assign(copy, { frameTimer: 26, ySpeed: -3, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  boss.disguise = Goomba
  assert.equal(blockObjects.tryHit(18, 10, 0x56), 'bumped')
  assert.equal(enemies['specialSlotFlagOverride'], undefined)
  assert.equal(stepAt(124)?.squareTwo, Sfx_GrowVine)
  for (let tick = 0; tick < 20; tick++) stepAt(124)
  const vine = enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
  assert.ok(vine?.vineHeight)
  assert.deepEqual([vine.x, vine.y], [164, 192 - vine.vineHeight])

  assert.equal(blockObjects.tryHit(16, 5, 0x57), 'bumped')
  boss.disguise = undefined
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  stepAt(124)
  assert.ok(attempt.enemySprites.includes(vine))
  const recopy = enemies['slots'][5]
  assert.ok(recopy && typeof recopy === 'object' && 'bowser' in recopy && recopy.bowser === boss)
  assert.deepEqual([recopy.frameTimer, recopy.ySpeed, recopy.yPositionFraction, recopy.yMoveForce], [4, -3, 0xb0, 0x6c])
  const rear = enemies.linkedTileOwners.get(attempt['enemySpriteOffsets'][5])
  assert.ok(rear && 'bowserPose' in rear)
  assert.equal(rear.y, boss.rearPosition(256).y + 8)
  stepAt(124)
  assert.ok(attempt.enemySprites.includes(rear))
  assert.ok(!attempt.enemySprites.includes(vine))
})

test('a block vine carries a direct slot-five Koopa’s motion, timers, and popup into Bowser’s copy', () => {
  const { game, attempt, enemies, blockObjects, boss, stepAt } = plainSlotFiveBowserFixture()
  const { powerUp } = blockObjects
  enemies['eraseSlot'](5, true)
  powerUp.retainDisplacedMotion({ frameTimer: 7, xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  powerUp.rearmFromOrdinarySlot(false, { x: 288, y: 121 })
  powerUp.intervalTimer = 7
  attempt['parser'].blockBuffer.setMetatile(18, 7, STRUCK_BLOCK_METATILE)
  game['intervalControl'] = 10
  boss.disguise = Goomba
  stepAt(124)
  const koopa = enemies['slots'][5]
  assert.ok(koopa && typeof koopa === 'object' && 'retainedSlotKoopa' in koopa && koopa.retainedSlotKoopa)
  const { scorePopup, xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce, movingDirection } = koopa.retainedSlotKoopa
  const motion = { xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce, movingDirection }
  const [oldPopup] = enemies.scorePopups
  assert.ok(scorePopup && oldPopup?.scoreCode === 1)
  assert.equal(enemies.scorePopupOamOffset(oldPopup), attempt['enemySpriteOffsets'][5])

  assert.equal(blockObjects.tryHit(19, 10, 0x56), 'bumped')
  const vine = enemies['slots'][5]
  assert.ok(vine && 'height' in vine)
  assert.deepEqual([vine.x, vine.y, powerUp.enemyFrameTimer, powerUp.intervalTimer], [304, 192, 6, 7])
  assert.deepEqual(powerUp.displacedMotion, motion)
  vine.height = 7
  game['frameCounter'] = 1
  game['intervalControl'] = 0
  assert.equal(stepAt(124)?.squareTwo, Sfx_GrowVine)
  const vineDraw = enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
  assert.ok(vineDraw?.vineHeight === 8)
  assert.equal(attempt.enemyScoreSprites[0], oldPopup)
  const [vinePopup] = enemies.scorePopups
  assert.deepEqual(vinePopup, { ...oldPopup, y: oldPopup.y - 1 })
  assert.equal(enemies.scorePopupOamOffset(vinePopup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
  assert.deepEqual([powerUp.enemyFrameTimer, powerUp.intervalTimer], [5, 6])
  assert.deepEqual(powerUp.displacedMotion, motion)

  boss.disguise = undefined
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  stepAt(124)
  assert.ok(attempt.enemySprites.includes(vineDraw))
  assert.equal(attempt.enemyScoreSprites[0], vinePopup)
  const rear = enemies['slots'][5]
  assert.ok(rear && typeof rear === 'object' && 'bowser' in rear && rear.bowser === boss)
  assert.deepEqual([rear.frameTimer, powerUp.intervalTimer], [4, 6])
  assert.deepEqual([rear.xSpeed, rear.ySpeed, rear.xPositionFraction, rear.yPositionFraction, rear.yMoveForce, rear.movingDirection],
    [xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce, Left_Dir])
  assert.equal(rear.scorePopup, scorePopup)
  const [rearPopup] = enemies.scorePopups
  assert.deepEqual(rearPopup, { ...vinePopup, y: vinePopup.y - 1 })
  assert.equal(enemies.scorePopupOamOffset(rearPopup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
  stepAt(124)
  assert.equal(attempt.enemyScoreSprites[0], rearPopup)
  assert.equal(attempt.enemySprites.includes(vineDraw), false)
  for (const score of [0, 100, 100]) {
    stepAt(124)
    assert.equal(game.score, score)
  }
})

test('a block Star inherits a vine’s pending popup without moving it to the new block', () => {
  const { game, attempt, enemies, blockObjects, powerUp, step, retainedKoopa, vine, draw, vinePopup } = slotFiveVineWithKoopaPopup()
  const { scorePopup, xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce } = retainedKoopa
  assert.equal(blockObjects.tryHit(16, 6, 0x57), 'bumped')
  const star = powerUp['item']
  assert.ok(star)
  assert.equal(powerUp['popup'], scorePopup)
  assert.deepEqual([star.x, star.y, star.kind, star.state, star.intervalTimer, powerUp.enemyFrameTimer], [256, 120, 'star', 1, 6, 5])
  assert.deepEqual([star.xSpeed, star.ySpeed, star.xPositionFraction, star.yPositionFraction, star.yMoveForce],
    [xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce])
  step()
  assert.ok(attempt.enemySprites.includes(draw))
  assert.equal(attempt.enemyScoreSprites[0], vinePopup)
  const itemPopup = powerUp.scorePopup
  assert.deepEqual(itemPopup, { ...vinePopup, y: vinePopup.y - 1,
    oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot] })
  step()
  assert.equal(attempt.pickupScoreSprite, itemPopup)
  assert.equal(attempt.enemyScoreSprites.length, 0)
  assert.equal(attempt.enemySprites.includes(draw), false)
  assert.equal(enemies['slots'][0], vine)
  for (const score of [0, 100, 100]) {
    step()
    assert.equal(game.score, score)
  }
})

test('a fallback spring increments the vine’s flag and passes its pending score to a later block Star', () => {
  const { game, attempt, enemies, blockObjects, powerUp, step, retainedKoopa, vine, draw, vinePopup } = slotFiveVineWithKoopaPopup()
  for (let slot = 1; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 512 + 16 * slot, y: 160 }))
  enemies.spawnJumpspring({ x: 256, y: 112 })
  assert.equal(enemies['specialSlotFlagOverride'], 2)
  assert.deepEqual([powerUp.enemyFrameTimer, powerUp.intervalTimer], [5, 6])
  const motion = powerUp.displacedMotion
  assert.ok(motion)
  assert.deepEqual([motion.ySpeed, motion.xPositionFraction, motion.yPositionFraction, motion.yMoveForce, motion.movingDirection],
    [retainedKoopa.ySpeed, retainedKoopa.xPositionFraction, retainedKoopa.yPositionFraction, retainedKoopa.yMoveForce, retainedKoopa.movingDirection])

  step()
  assert.ok(attempt.enemySprites.includes(draw))
  assert.equal(attempt.enemyScoreSprites[0], vinePopup)
  const springDraw = enemies.sprites.find(sprite => sprite.jumpspringFrame !== undefined)
  const [springPopup] = enemies.scorePopups
  assert.ok(springDraw?.x === 191 && springDraw.y === 112)
  assert.deepEqual(springPopup, { ...vinePopup, y: vinePopup.y - 1 })
  assert.equal(enemies.scorePopupOamOffset(springPopup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
  assert.equal(enemies['slots'][0], vine)

  assert.equal(blockObjects.tryHit(17, 6, 0x57), 'bumped')
  assert.equal(powerUp['popup'], retainedKoopa.scorePopup)
  step()
  assert.ok(attempt.enemySprites.includes(springDraw))
  assert.equal(attempt.enemyScoreSprites[0], springPopup)
  assert.equal(powerUp.scorePopup?.y, springPopup.y - 1)
  for (const score of [0, 100, 100]) {
    step()
    assert.equal(game.score, score)
  }
})

test('an ordinary caller advances a retained spring or vine popup unless Star contact replaces it', () => {
  for (const [owner, star] of [['spring', false], ['spring', true], ['vine', false], ['vine', true]] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, step, retainedKoopa, vine } =
      slotFiveVineWithKoopaPopup(Uint8Array.of(0x98, 0xae, 0xff))
    for (let slot = 1; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 512 + 16 * slot, y: 160 }))
    if (owner === 'spring') enemies.spawnJumpspring({ x: 256, y: 112 })
    const tip = enemies['slots'][5]
    assert.ok(tip && typeof tip === 'object' && 'scorePopup' in tip && tip.scorePopup === retainedKoopa.scorePopup)
    enemies['eraseSlot'](1)
    step(124)
    const [tipPopup] = enemies.scorePopups
    assert.ok(tipPopup && !enemies.ordinaryPowerUpDispatched)
    const height = vine.height
    const alias = powerUp['item']
    assert.ok(alias)
    alias.state = 6

    const { player } = attempt
    if (star) {
      player.startStarInvincibility()
      Object.assign(player, { y: alias.y - 3, ySpeed: 1, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
    }
    step(124, star ? alias.x + 1 : 164)
    assert.equal(enemies.ordinaryPowerUpDispatched, true)
    assert.equal(attempt.enemyScoreSprites[0], tipPopup)
    assert.ok(powerUp.sprite)
    assert.ok(!enemies.sprites.some(sprite => sprite.jumpspringFrame !== undefined || sprite.vineHeight !== undefined))
    assert.equal(enemies['slots'][0], vine)
    assert.equal(vine.height, height)

    if (star) {
      assert.notEqual(tip.scorePopup, retainedKoopa.scorePopup)
      assert.deepEqual(enemies.scorePopups.map(popup => popup.scoreCode), [2])
      assert.equal(powerUp.scorePopup, undefined)
      for (const score of [0, 0, 0, 0, 200, 200]) {
        step(124)
        assert.equal(game.score, score)
      }
    } else {
      const [aliasPopup] = enemies.scorePopups
      assert.deepEqual(aliasPopup, { ...tipPopup, y: tipPopup.y - 1 })
      assert.equal(enemies.scorePopupOamOffset(aliasPopup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      step(124)
      assert.equal(attempt.enemyScoreSprites[0], aliasPopup)
      assert.equal(game.score, 0)
      step(124)
      assert.equal(game.score, 100)
      enemies['eraseSlot'](1)
      step(124)
      assert.equal(game.score, 100)
      assert.equal(enemies.scorePopups[0]?.y, tipPopup.y - 4)
    }
  }
})

test('a Star-hit vine or spring passes its popup and kickback to a block item, but erasure cancels the award', () => {
  for (const [owner, erase] of [['vine', false], ['vine', true], ['spring', false], ['spring', true]] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, step, retainedKoopa, vine } =
      slotFiveVineWithKoopaPopup(Uint8Array.of(0x98, 0xae, 0xff))
    for (let slot = 1; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 512 + 16 * slot, y: 160 }))
    if (owner === 'spring') enemies.spawnJumpspring({ x: 224, y: 112 })
    const tip = enemies['slots'][5]
    assert.ok(tip && typeof tip === 'object' && 'scorePopup' in tip && 'y' in tip)
    enemies['eraseSlot'](1)
    step(124)
    const alias = powerUp['item']
    assert.ok(alias)
    alias.state = 6
    const { player } = attempt
    player.startStarInvincibility()
    Object.assign(player, { y: alias.y - 3, ySpeed: 1, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
    step(124, alias.x + 1)
    const { xPositionFraction, yPositionFraction, yMoveForce } = retainedKoopa
    assert.deepEqual([alias.xSpeed, alias.ySpeed, alias.movingDirection], [-16, -3, Left_Dir])
    const [hitPopup] = enemies.scorePopups
    assert.deepEqual(hitPopup, { x: 100, y: tip.y - 9, scoreCode: 2 })
    if ('fixedY' in tip) assert.equal(tip.fixedY, 0xf0)

    enemies['eraseSlot'](1)
    const eraseCamera = owner === 'spring' ? 297 : 224
    step(erase ? eraseCamera : 124)
    assert.equal(attempt.enemyScoreSprites[0], hitPopup)
    assert.equal(game.score, 0)
    if (erase) {
      assert.equal(enemies['slots'][5], undefined)
      assert.equal(enemies['slots'][0], owner === 'spring' ? vine : undefined)
      assert.equal(enemies.scorePopups.length, 0)
      for (let tick = 0; tick < 6; tick++) step(eraseCamera)
      assert.equal(game.score, 0)
      continue
    }

    const [directPopup] = enemies.scorePopups
    assert.deepEqual(directPopup, { ...hitPopup, y: hitPopup.y - 1 })
    const popup = tip.scorePopup
    assert.ok(popup && popup !== retainedKoopa.scorePopup)
    assert.equal(blockObjects.tryHit(16, 6, 0x57), 'bumped')
    const item = powerUp['item']
    assert.ok(item)
    assert.equal(powerUp['popup'], popup)
    assert.deepEqual([item.x, item.y, item.xSpeed, item.ySpeed, item.movingDirection, item.xPositionFraction, item.yPositionFraction, item.yMoveForce],
      [256, 120, -16, -3, Left_Dir, xPositionFraction, yPositionFraction, yMoveForce])
    step(124)
    assert.equal(attempt.enemyScoreSprites[0], directPopup)
    assert.equal(powerUp.scorePopup?.y, directPopup.y - 1)
    for (const score of [0, 0, 200, 200]) {
      step(124)
      assert.equal(game.score, score)
    }
  }
})

test('a linked vine resumes growth from the low Y left by an ordinary power-up caller', () => {
  const { game, attempt, enemies, powerUp, step, vine } = slotFiveVineWithKoopaPopup(Uint8Array.of(0x98, 0xae, 0xff))
  assert.deepEqual([vine.y, vine.height, vine.startY], [184, 8, 192])
  game['frameCounter'] = 0
  step(124)
  const alias = powerUp['item']
  assert.ok(alias)
  assert.equal(alias.y, 184)
  alias.state = 6
  game['frameCounter'] = 3
  for (let tick = 0; tick < 9; tick++) step(124)
  assert.deepEqual([alias.y, vine.height, vine.startY], [181, 8, 192])

  enemies['eraseSlot'](1)
  game['frameCounter'] = 1
  step(124)
  assert.equal(attempt.powerUpSprite?.y, 189)
  const draw = enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
  assert.deepEqual([draw?.x, draw?.y, draw?.vineHeight, draw?.vineStartY], [100, 180, 9, 192])
  assert.equal(enemies['slots'][0], vine)
  step(124)
  assert.ok(draw && attempt.enemySprites.includes(draw))
  assert.equal(attempt.powerUpSprite, undefined)
})

test('a linked vine resumes on the caller’s new page and writes collision in the new column', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x98, 0xae, 0xff),
  })
  const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
  const blocks = attempt['parser'].blockBuffer
  const step = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step()
  }
  enemies.spawnVine(240, 144)
  const vine = enemies['slots'][5]
  assert.ok(vine && 'height' in vine)
  vine.height = 40
  step(65)
  assert.equal(enemies['slots'][0], vine)
  assert.equal(blocks.getMetatile(15, 5), VINE_METATILE)

  game['frameCounter'] = 0
  step(124)
  const alias = powerUp['item']
  assert.ok(alias)
  assert.deepEqual([alias.x, alias.y], [240, 104])
  alias.state = 0x11
  game['frameCounter'] = 3
  step(124)
  for (let tick = 0; tick < 15; tick++) step(124)
  assert.equal(alias.x, 255)
  step(124)
  assert.deepEqual([alias.x, alias.y], [256, 128])
  assert.equal(blocks.getMetatile(16, 7), 0)

  enemies['eraseSlot'](1)
  game['frameCounter'] = 0
  step(124)
  assert.equal(attempt.powerUpSprite?.x, 132)
  const draw = enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
  assert.deepEqual([draw?.x, draw?.y, draw?.vineHeight], [132, 128, 40])
  assert.equal(blocks.getMetatile(15, 5), VINE_METATILE)
  assert.equal(blocks.getMetatile(15, 7), 0)
  assert.equal(blocks.getMetatile(16, 7), VINE_METATILE)
  assert.equal(enemies['slots'][0], vine)
  step(124)
  assert.ok(draw && attempt.enemySprites.includes(draw))
  assert.equal(attempt.powerUpSprite, undefined)
})

test('a second ordinary power-up caller reads vine growth before or on its setup scan', () => {
  for (const growOnRearm of [false, true]) {
    const { game, attempt, enemies, powerUp, step, vine } =
      slotFiveVineWithKoopaPopup(Uint8Array.of(0x98, 0xae, 0xc8, 0x2e, 0xff))
    game['frameCounter'] = 0
    step(124)
    const first = powerUp['item']
    assert.ok(first)
    first.state = 6
    game['frameCounter'] = 3
    for (let tick = 0; tick < 9; tick++) step(124)
    assert.equal(first.y, 181)

    enemies['eraseSlot'](1)
    game['frameCounter'] = growOnRearm ? 0 : 1
    step(124)
    const previousDraw = enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
    assert.deepEqual([previousDraw?.y, previousDraw?.vineHeight], growOnRearm ? [181, 8] : [180, 9])

    game['frameCounter'] = growOnRearm ? 1 : 0
    step(156)
    assert.ok(previousDraw && attempt.enemySprites.includes(previousDraw))
    assert.equal(enemies.ordinaryPowerUpDispatched, false)
    const setupDraw = enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
    assert.deepEqual([setupDraw?.x, setupDraw?.y, setupDraw?.vineHeight, setupDraw?.vineStartY], [68, 180, 9, 192])
    const second = powerUp['item']
    assert.ok(second && second !== first)
    assert.deepEqual([second.x, second.y, second.state], [224, 180, 1])

    game['frameCounter'] = 3
    step(156)
    assert.ok(setupDraw && attempt.enemySprites.includes(setupDraw))
    assert.equal(enemies.ordinaryPowerUpDispatched, true)
    assert.deepEqual([second.y, second.state, vine.height], [179, 2, 9])
    for (let tick = 0; tick < 17; tick++) step(156)
    assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [68, 183])
    assert.equal(enemies['slots'][0], vine)
  }
})

test('Bowser copies directly over a growing vine without releasing its tail', () => {
  const { game, attempt, enemies, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture()
  Object.assign(copy, { frameTimer: 8, xSpeed: -16, ySpeed: -3, movingDirection: Right_Dir,
    xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  enemies['eraseSlot'](0)
  boss.disguise = Goomba
  assert.equal(blockObjects.tryHit(18, 10, 0x56), 'bumped')
  stepAt(124)
  const vine = enemies['slots'][5]
  assert.ok(vine && 'height' in vine && vine.tailSlot === 0)
  vine.height = 54
  game['frameCounter'] = 1
  stepAt(124)
  stepAt(124)
  assert.equal(vine.height, 56)
  assert.equal(blockObjects.powerUp.enemyFrameTimer, 5)
  const bank = attempt['enemySpriteOffsets'][5]
  const tailBank = attempt['enemySpriteOffsets'][0]
  const vineDraw = enemies.linkedTileOwners.get(bank)
  assert.ok(vineDraw && 'vineHeight' in vineDraw)
  assert.equal(enemies.linkedTileOwners.get(tailBank), vineDraw)

  boss.disguise = undefined
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  stepAt(124)
  assert.equal(attempt.linkedTileOwners.get(tailBank), vineDraw)
  assert.equal(enemies['slots'][0], vine)
  assert.equal(vine.height, 56)
  const recopy = enemies['slots'][5]
  assert.ok(recopy && typeof recopy === 'object' && 'bowser' in recopy && recopy.bowser === boss)
  assert.deepEqual([recopy.frameTimer, recopy.xSpeed, recopy.ySpeed, recopy.xPositionFraction,
    recopy.yPositionFraction, recopy.yMoveForce, recopy.movingDirection], [4, -16, -3, 0x95, 0xb0, 0x6c, Left_Dir])
  const position = boss.rearPosition(vine.x)
  const copyBank = attempt['enemySpriteOffsets'][5]
  const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === copyBank)
  assert.deepEqual(draws.map(({ x, y, bowserPose }) => [x, y, bowserPose?.startsWith('front')]),
    [[position.x - 124, position.y, false], [position.x - 124, position.y, true], [position.x + 16 - 124, position.y + 8, false]])
  assert.equal(enemies.linkedTileOwners.get(copyBank), draws[2])

  stepAt(124)
  assert.equal(recopy.frameTimer, 3)
  assert.equal(attempt.linkedTileOwners.get(copyBank), draws[2])
  assert.ok(!attempt.enemySprites.includes(vineDraw))
  assert.ok(attempt.enemySprites.includes(draws[2]))
  assert.equal(enemies['slots'][0], vine)
})

test('replacing a linked vine tip preserves its last upload and leaves the tail slot inert', () => {
  const base = resolveAreaData(0, 0)
  for (const replacement of ['power-up', 'spring'] as const) {
    const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
    const { attempt } = game
    const { enemies, blockObjects } = attempt
    enemies.spawnVine(96, 208)
    const vine = enemies['slots'][5]
    assert.ok(vine && 'height' in vine)
    vine.height = 96
    game.step()
    const tail = vine.tailSlot
    assert.ok(tail !== undefined)
    const [stagedVine] = enemies.sprites
    assert.ok(stagedVine.linkedVine && stagedVine.vineTailOamOffset !== undefined)
    for (let slot = 0; slot < 4; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 512 + 16 * slot, y: 160 }), true)

    if (replacement === 'power-up') {
      assert.equal(blockObjects.tryHit(13, 5, 0xc1), 'bumped')
      assert.ok(blockObjects.powerUp['item'])
      blockObjects.powerUp['item'].state = 6
    } else {
      enemies.spawnJumpspring({ x: 208, y: 112 })
    }
    assert.notEqual(enemies['slots'][5], vine)
    assert.equal(enemies['slots'][tail], vine)
    assert.equal(enemies.entranceVineReady, true)
    game.step()
    assert.deepEqual(attempt.enemySprites, [stagedVine])
    game.step()
    assert.equal(attempt.enemySprites.some(draw => draw.vineHeight !== undefined), false)
    assert.equal(attempt.enemySprites.some(draw => draw.jumpspringFrame !== undefined), replacement === 'spring')
    assert.equal(attempt.powerUpSprite !== undefined, replacement === 'power-up')
    assert.equal(enemies['slots'][tail], vine)
    assert.equal(enemies.spawnPiranhaPlant({ x: 640, y: 160 }), false)
  }
})

test('a second vine setup after power-up takeover retains height and overwrites its own first section', () => {
  for (const [relocatedY, visible] of [[80, [6, 7, 8]], [144, []]] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
    })
    const { attempt } = game
    const { enemies, blockObjects } = attempt
    for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 624 + slot * 16, y: 160 }))
    enemies.spawnVine(96, 144)
    const original = enemies['slots'][5]
    assert.ok(original && 'height' in original)
    original.height = 16
    game.step()
    const firstDraw = enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
    assert.deepEqual([firstDraw?.x, firstDraw?.y], [96, 128])

    blockObjects.powerUp.spawn(208, 112, 'flower')
    const item = blockObjects.powerUp['item']
    assert.ok(item)
    item.state = 6
    game.step()
    assert.equal(attempt.enemySprites[0], firstDraw)
    assert.ok(blockObjects.powerUp.sprite)
    enemies.spawnVine(144, relocatedY)
    const replacement = enemies['slots'][5]
    assert.ok(replacement && 'height' in replacement)
    assert.deepEqual([replacement.height, replacement.y, replacement.tailSlot], [16, relocatedY, 5])
    game.step()
    const draw = enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
    const bank = attempt['enemySpriteOffsets'][5]
    assert.ok(draw?.vineHeight !== undefined && attempt.powerUpSprite)
    assert.deepEqual([draw.x, draw.y, draw.vineHeight, draw.vineStartY, draw.vineTailOamOffset],
      [144, relocatedY - 1, 17, 144, bank])
    const tiles = composeVineTiles(draw.x, draw.y, draw.vineHeight, true, bank, draw.vineTailOamOffset, draw.vineStartY)
    assert.deepEqual(tiles.map(tile => [tile.index, tile.oamOffset, tile.y]),
      visible.map(index => [index, bank + 4 * (index - 6), relocatedY - 1 + 8 * index]))
    assert.deepEqual(enemies.specialBankWrites, [bank, bank])
    assert.ok([0, 4, 8, 12, 16, 20].every(offset => enemies.linkedTileOwners.get(bank + offset) === draw))
    game.step()
    assert.equal(attempt.enemySprites[0], draw)
    assert.equal(attempt.powerUpSprite, undefined)

    attempt.scrollX = 144
    game.step()
    assert.equal(enemies['slots'][5], undefined)
    enemies.spawnVine(240, 176)
    const fresh = enemies['slots'][5]
    assert.ok(fresh && 'height' in fresh)
    assert.deepEqual([fresh.height, fresh.y, fresh.tailSlot], [0, 176, undefined])
  }
})

test('a growing linked vine admits only existing tail rows and cannot occlude on crowded scanlines', () => {
  const vine = composeVineTiles(212, 40, 55, true, 0xa8, 0x90)
  const tail = vine.slice(6)
  assert.deepEqual(tail.map(({ x, y, oamOffset }) => [x, y, oamOffset]), [[212, 88, 0x90]])
  assert.equal(composeVineTiles(250, 40, 55, true, 0xa8, 0x90)[1].x, 0)

  const crowd = [0x30, 0x48, 0x60].flatMap((offset, i) =>
    normalEnemyEntries(offset, 64 + i * 32, 88, []))
  crowd.push(...normalEnemyEntries(0x78, 184, 68, []))
  const admitted = evaluateSpriteScanlines([
    ...crowd, ...vine.flatMap(({ oamOffset, y }) => oamOffset === undefined ? [] : [{ oamOffset, y }]),
  ])
  assert.equal(admitted[0x90 >> 2], 0xf0)
  const painted = new Set<number>()
  const restored = new Set<number>()
  const canvas = { fillStyle: '', fillRect(x: number, y: number) { painted.add(y * 256 + x) } }
  renderVineTile(canvas, tail[0].x, tail[0].y, tail[0].index, resolvePalettes(GroundPaletteData, 0x22), (x, y) => {
    if ((x & 1) !== 0) return false
    restored.add(y * 256 + x)
    return true
  }, admitted[0x90 >> 2])
  const expected = Array.from(decodeTile(0xe1)).flatMap((color, i) =>
    color && i >= 32 ? [(88 + (i >> 3)) * 256 + 212 + (i & 7)] : [])
  assert.deepEqual(restored, new Set(expected.filter(pixel => pixel % 2 === 0)))
  assert.deepEqual(painted, new Set(expected.filter(pixel => pixel % 2 === 1)))
  assert.ok(restored.size && painted.size)
})

test('streaming a flagpole replaces the live slot-five item but leaves its final upload intact', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0x8d, 0xc1, 0xfd), enemyData: Uint8Array.of(0xff) })
  const { attempt } = game
  const { powerUp } = attempt.blockObjects
  attempt.scrollX = 160
  attempt.player.x = 200
  powerUp.spawn(288, 112, 'flower')
  assert.ok(powerUp['item'])
  powerUp['item'].state = 6

  attempt['columnStream'].step(32, false)
  game.step()
  assert.equal(attempt.flagpole?.x, 384)
  assert.equal(powerUp.occupied, false)
  const stagedItem = powerUp.sprite
  assert.ok(stagedItem)
  assert.equal(attempt.flagpoleSprite, undefined)
  game.step()
  assert.deepEqual(attempt.powerUpSprite, { ...stagedItem, x: stagedItem.x - 160 })
  assert.equal(attempt.flagpoleSprite, undefined)
  game.step()
  assert.equal(attempt.powerUpSprite, undefined)
  assert.equal(attempt.flagpoleSprite?.x, 216)
})

test('a parsed flagpole keeps direct and stopped pickup scores through flag-only release but not erasure', () => {
  for (const stopped of [false, true]) for (const [kind, action] of [
    ['star', 'keep'], ['extraLife', 'release'], ['extraLife', 'erase'],
  ] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0x8d, 0xc1, 0xfd), enemyData: Uint8Array.of(0xff),
    })
    const { attempt, attempt: { enemies, player, blockObjects } } = game
    const { powerUp } = blockObjects
    attempt.scrollX = 160
    player.x = 200
    powerUp.spawn(208, 192, kind)
    const item = powerUp['item']
    assert.ok(item)
    item.state = 0x80
    if (!stopped) attempt['columnStream'].step(32, false)
    game['frameCounter'] = 1
    assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
    const pickup = powerUp.scorePopup
    const pending = powerUp['popup']
    assert.ok(pickup && pending)

    if (stopped) {
      assert.equal(attempt.flagpole, undefined)
      for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 512 + slot * 16, y: 160 }))
      enemies.queueAreaFrenzy(Stop_Frenzy)
      attempt['columnStream'].step(32, false)
      game.step()
      assert.equal(attempt.pickupScoreSprite, pickup)
      assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }])
      assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
      enemies.clearPiranhaPlants()
    }
    const pole = attempt.flagpole
    assert.ok(pole)
    assert.deepEqual([pole.x, pole.flagY, pole.scoreY, pole.score], [384, 0x30, 0xb0, 0])
    assert.equal(attempt['flagpoleOwnsSlot'], true)
    assert.equal(enemies['specialSlotFlagOverride'], 1)
    assert.equal(powerUp['popup'], pending)

    const firstAge = stopped ? 2 : 1
    for (let age = firstAge; age <= 6; age++) {
      const staged = powerUp.scorePopup
      const enemyDraws = [...enemies.scorePopups]
      const flag = attempt['nextFlagpoleSprite']
      // A real pickup clears the slot flag. Seed a link to exercise flag-only release separately.
      if (action === 'release' && age === 2) enemies['specialSlotFlagOverride'] = 0x84
      if (action === 'erase' && age === 5) enemies['eraseSlot'](5)
      const cue = game.step()
      const credited = action !== 'erase' && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.equal(attempt.pickupScoreSprite, staged)
      assert.deepEqual(attempt.enemyScoreSprites, enemyDraws)
      assert.deepEqual(enemies.scorePopups, [])
      assert.equal(attempt.flagpoleSprite, flag)
      assert.equal(attempt.flagpoleSprite?.x, age > firstAge && !(action === 'erase' && age === 6) ? 216 : undefined)
      assert.equal(attempt.flagpoleSprite?.score, undefined)
      if (action === 'erase' && age >= 5) {
        assert.equal(attempt['flagpoleOwnsSlot'], false)
        assert.equal(powerUp.scorePopup, undefined)
        assert.equal(attempt['nextFlagpoleSprite'], undefined)
      } else {
        assert.equal(powerUp['popup'], pending)
        assert.equal(attempt['flagpoleOwnsSlot'], true)
        assert.deepEqual(powerUp.scorePopup, {
          x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode,
          oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot],
        })
        if (action === 'release' && age >= 2) assert.equal(enemies['specialSlotFlagOverride'], 0)
      }
    }
    if (stopped && action === 'keep') {
      player.y = 0x68
      pole.grab(player.y)
      player.grabFlagpole(pole.x, attempt.scrollX)
      game.step()
      game.step()
      const flag = attempt.flagpoleSprite
      const score = attempt.pickupScoreSprite
      assert.ok(flag?.score && score?.scoreCode === 6)
      assert.notEqual(flag.score.y, score.y)
      assert.ok(composeFlagpoleTiles(flag).every(tile => tile.oamOffset !== score.oamOffset))
      assert.equal(game.score, 1000, 'starting the slide does not credit the pole score')
    }
  }
})

test('a parsed flagpole inherits queued and inactive $17 pickups separately from the slide score', () => {
  for (const queued of [true, false]) for (const [kind, erase] of [
    ['star', false], ['extraLife', false], ['extraLife', true],
  ] as const) {
    const fixture = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0x8d, 0xc1, 0xfd), enemyData: Uint8Array.of(0xff),
    })
    const cooldown = queued ? (erase ? 8 : 2) : (erase ? 6 : 3)
    const { game, attempt, enemies, player, blockObjects, powerUp, pickup, pending } = queued
      ? queuedBillPickupFixture(kind, cooldown, fixture) : slotFiveBillPickupFixture(kind, fixture)
    if (!queued) {
      enemies['areaFrenzy'] = BBill_CCheep_Frenzy
      enemies['frenzyTimer'] = cooldown
      assert.equal(game.step()?.squareTwo, undefined)
      assert.equal(enemies['slots'][5], undefined)
      assert.equal(enemies['frenzyIdAtSlot'](5), BBill_CCheep_Frenzy)
      assert.equal(enemies['inactiveFrenzySlots'].get(5)?.scorePopup, pending)
    }
    const previous = [...enemies.scorePopups]
    attempt['columnStream'].step(32, false)
    game.step()
    assert.deepEqual(attempt.enemyScoreSprites, previous)
    const lastReservationDraw = { x: pickup.x, y: pickup.y - 2, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [lastReservationDraw])
    assert.equal(enemies['slots'][5], undefined)
    assert.equal(enemies['specialSlotFlagOverride'], queued ? 2 : 1)
    assert.equal(enemies['frenzyIdAtSlot'](5), undefined)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    const pole = attempt.flagpole
    assert.ok(pole)
    assert.deepEqual([pole.x, pole.flagY, pole.scoreY, pole.score], [384, 0x30, 0xb0, 0])
    assert.equal(powerUp['popup'], pending)

    for (let age = 3; age <= 6; age++) {
      const staged = powerUp.scorePopup
      if (!erase && age === 4) {
        player.y = 0x68
        pole.grab(player.y)
        player.grabFlagpole(pole.x, attempt.scrollX)
      }
      if (erase && age === 5) enemies['eraseSlot'](5)
      const cue = game.step()
      const credited = !erase && age >= 5
      const retried = !queued && erase && age === 6
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, retried ? Sfx_Blast : credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, age === 3 ? [lastReservationDraw] : [])
      assert.deepEqual(enemies.scorePopups, [])
      assert.equal(attempt.pickupScoreSprite, staged)
      assert.equal(enemies.sprites.some(draw => draw.bulletBill), false)
      assert.equal(enemies.frenzyBills.length, retried ? 1 : 0)
      if (retried) assert.equal(enemies.frenzyBills[0].scorePopup, undefined)
      const flag = attempt.flagpoleSprite
      assert.equal(flag !== undefined, age >= 4 && !(erase && age === 6))
      assert.equal(flag?.score !== undefined, !erase && age >= 5)
      if (flag?.score && staged) assert.ok(composeFlagpoleTiles(flag).every(tile => tile.oamOffset !== staged.oamOffset))
      assert.deepEqual(powerUp.scorePopup, erase && age >= 5 ? undefined : {
        ...lastReservationDraw, y: pickup.y - age, oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot],
      })
    }
  }
})

test('a parsed flagpole inherits the live slot-five Bill’s pickup separately from the slide score', () => {
  for (const [kind, erase] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const { game, attempt, enemies, player, blockObjects, powerUp, pickup, pending } = slotFiveBillPickupFixture(kind,
      new WorldOneGame({ ...resolveAreaData(0, 0), objectData: Uint8Array.of(0x8d, 0xc1, 0xfd), enemyData: Uint8Array.of(0xff) }))
    enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
    assert.equal(game.step()?.squareTwo, Sfx_Blast)
    attempt.scrollX = 205
    player.x = 245
    game.step()
    const previous = [...enemies.scorePopups]
    attempt['columnStream'].step(32, false)
    assert.equal(game.step()?.squareTwo, undefined)
    assert.deepEqual(attempt.enemyScoreSprites, previous)
    assert.equal(attempt.enemySprites.some(draw => draw.bulletBill), true)
    const lastBill = enemies.sprites.find(draw => draw.bulletBill)
    assert.ok(lastBill)
    const lastScore = { x: pickup.x, y: pickup.y - 3, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [lastScore])
    assert.deepEqual(enemies.frenzyBills, [])
    assert.equal(enemies['specialSlotFlagOverride'], 2)
    const pole = attempt.flagpole
    assert.ok(pole)
    assert.deepEqual([pole.x, pole.flagY, pole.scoreY, pole.score], [384, 0x30, 0xb0, 0])
    assert.equal(powerUp['popup'], pending)

    for (let age = 4; age <= 7; age++) {
      const staged = powerUp.scorePopup
      if (!erase && age === 5) {
        player.y = 0x68
        pole.grab(player.y)
        player.grabFlagpole(pole.x, attempt.scrollX)
      }
      if (erase && age === 5) enemies['eraseSlot'](5)
      const cue = game.step()
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, age === 4 ? [lastScore] : [])
      assert.deepEqual(attempt.enemySprites.filter(draw => draw.bulletBill), age === 4 ? [lastBill] : [])
      assert.deepEqual(enemies.frenzyBills, [])
      assert.deepEqual(enemies.scorePopups, [])
      assert.equal(attempt.pickupScoreSprite, staged)
      const flag = attempt.flagpoleSprite
      assert.equal(flag !== undefined, age >= 5 && !(erase && age >= 6))
      assert.equal(flag?.score !== undefined, !erase && age >= 6)
      if (flag?.score && staged) assert.ok(composeFlagpoleTiles(flag).every(tile => tile.oamOffset !== staged.oamOffset))
      assert.deepEqual(powerUp.scorePopup, erase && age >= 5 ? undefined : {
        ...lastScore, y: pickup.y - age, oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot],
      })
    }
  }
})

test('a slot-five firework inherits direct and stopped pickup awards, but erasure cancels unpaid credit', () => {
  for (const [kind, stop, erase] of [
    ['star', true, false], ['extraLife', true, false], ['star', false, false], ['extraLife', false, false], ['extraLife', false, true],
  ] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(kind)
    if (stop) {
      enemies.queueAreaFrenzy(Stop_Frenzy)
      game.step()
      assert.equal(attempt.pickupScoreSprite, pickup)
      const stopped = enemies['inactiveFrenzySlots'].get(5)
      assert.equal(stopped?.id, Stop_Frenzy)
      assert.equal(stopped?.scorePopup, pending)
      assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }])
    }
    assert.equal(enemies['slots'][5], undefined)

    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    const launchAge = stop ? 2 : 1
    const completionAge = launchAge + 3 * 8
    for (let age = launchAge; age <= (erase ? 6 : completionAge + 1); age++) {
      const [staged] = enemies.scorePopups
      if (erase && age === 5) enemies['eraseSlot'](5)
      const cue = game.step(0, true)
      assert.deepEqual(attempt.enemyScoreSprites, staged ? [staged] : [])
      assert.equal(attempt.pickupScoreSprite, age === 1 ? pickup : undefined)
      assert.equal(powerUp.scorePopup, undefined)
      const erased = erase && age >= 5
      const credited = !erase && age >= 5
      if (erased) {
        assert.deepEqual(enemies.scorePopups, [])
        assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
      } else {
        const [popup] = enemies.scorePopups
        assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }])
        assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      }
      assert.equal(enemies.hasFireworkSlot(5), !erased && age < completionAge)
      assert.equal(attempt.fireworksRemaining, 0)
      assert.deepEqual([game.score, game.lives], [
        (kind === 'star' && credited ? 1000 : 0) + (age >= completionAge ? 500 : 0),
        kind === 'extraLife' && credited ? 4 : 3,
      ])
      assert.equal(cue?.squareTwo, age === completionAge ? Sfx_Blast
        : kind === 'extraLife' && credited && age === 5 ? Sfx_ExtraLife : undefined)
      assert.equal(attempt.uploadedFireworkSprites.length, age >= launchAge + 2 && age <= (erase ? 5 : completionAge) ? 1 : 0)
      if (age >= completionAge) {
        assert.equal(enemies['slots'][5], undefined)
        const spent = enemies['inactiveFrenzySlots'].get(5)
        assert.equal(spent?.id, Fireworks)
        assert.equal(spent?.scorePopup, pending)
      }
    }
  }
})

test('a cooldown-rejected slot-five firework preserves the pickup through retry but not full erasure', () => {
  for (const [cooldown, erase] of [[3, false], [8, false], [8, true]] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture('extraLife')
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    enemies['frenzyTimer'] = cooldown

    for (let age = 1; age <= 6; age++) {
      const [staged] = enemies.scorePopups
      if (erase && age === 5) {
        enemies['eraseSlot'](5)
        attempt.fireworksRemaining = 0
      }
      const cue = game.step(0, true)
      const erased = erase && age >= 5
      const launched = age >= cooldown
      assert.equal(enemies.hasFireworkSlot(5), launched)
      assert.equal(attempt.fireworksRemaining, launched || erased ? 0 : 1)
      assert.equal(attempt.uploadedFireworkSprites.length, age >= cooldown + 2 ? 1 : 0)
      assert.equal(attempt.pickupScoreSprite, age === 1 ? pickup : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged ? [staged] : [])
      assert.equal(powerUp.scorePopup, undefined)
      assert.equal(game.score, 0)
      assert.equal(game.lives, !erase && age >= 5 ? 4 : 3)
      assert.equal(cue?.squareTwo, !erase && age === 5 ? Sfx_ExtraLife : undefined)
      if (erased) {
        assert.deepEqual(enemies.scorePopups, [])
        assert.equal(enemies['frenzyIdAtSlot'](5), undefined)
      } else {
        if (!launched) {
          assert.equal(enemies['slots'][5], undefined)
          assert.equal(enemies['frenzyIdAtSlot'](5), Fireworks)
          assert.equal(attempt['fireworks'].has(5), false)
        }
        assert.equal(enemies['inactiveFrenzySlots'].get(5)?.scorePopup, pending)
        const [popup] = enemies.scorePopups
        assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }])
        assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      }
    }
  }
})

test('a block item inherits the rejected firework’s pickup award before its retry', () => {
  for (const [kind, retire] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(kind)
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    enemies['frenzyTimer'] = 2
    game.step(0, true)
    assert.equal(attempt.pickupScoreSprite, pickup)
    assert.equal(enemies['frenzyIdAtSlot'](5), Fireworks)
    assert.equal(enemies.hasFireworkSlot(5), false)
    const rejectedDraws = [...enemies.scorePopups]
    assert.deepEqual(rejectedDraws, [{ x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }])

    assert.equal(blockObjects.tryHit(18, 6, 0x57), 'bumped')
    const replacement = powerUp['item']
    assert.ok(replacement)
    assert.deepEqual([replacement.kind, replacement.x, replacement.y, replacement.state], ['star', 288, 120, 1])
    assert.equal(powerUp['popup'], pending)
    assert.equal(enemies['frenzyIdAtSlot'](5), undefined)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)

    for (let age = 2; age <= 6; age++) {
      const staged = powerUp.scorePopup
      if (retire && age === 5) {
        replacement.state = 0x80
        attempt.scrollX = 364
        attempt.player.x = 404
      }
      const cue = game.step(0, true)
      const credited = !retire && age >= 5
      const launched = retire && age === 6
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, age === 2 ? Sfx_GrowPowerUp
        : credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.equal(attempt.pickupScoreSprite, staged)
      assert.deepEqual(attempt.enemyScoreSprites, age === 2 ? rejectedDraws : [])
      assert.deepEqual(enemies.scorePopups, [])
      assert.equal(enemies.hasFireworkSlot(5), launched)
      assert.equal(attempt.fireworksRemaining, launched ? 0 : 1)
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
      if (retire && age >= 5) {
        assert.equal(powerUp.occupied, false)
        assert.equal(powerUp.scorePopup, undefined)
        attempt.scrollX = 160
        attempt.player.x = 200
      } else {
        assert.equal(powerUp['item'], replacement)
        assert.deepEqual(powerUp.scorePopup, {
          x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode,
          oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot],
        })
      }
    }
  }
})

test('a parsed spring inherits the rejected firework’s pickup award before the next retry', () => {
  for (const [kind, retire] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(kind,
      streamedCastleFlagFixture(false, Uint8Array.of(0xff), Uint8Array.of(0x6f, 0xa6, 0xe6, 0x0b, 0xfd)))
    queueAreaFixtureColumn(attempt, 30)
    const { player } = attempt
    attempt.scrollX = 300
    player.x = 340
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    enemies['frenzyTimer'] = 5
    game.step(0, true)
    assert.equal(attempt.pickupScoreSprite, pickup)
    assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }])
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(enemies['frenzyIdAtSlot'](5), undefined)
    assert.equal(enemies['specialSlotFlagOverride'], 1)
    const spring = enemies['slots'][5]
    assert.ok(spring && typeof spring === 'object' && 'fixedY' in spring)
    assert.deepEqual([spring.x, spring.fixedY, spring.scorePopup], [480, 128, pending])

    for (let age = 2; age <= 6; age++) {
      const staged = [...enemies.scorePopups]
      if (retire && age === 5) {
        attempt.scrollX = 553
        player.x = 593
      }
      const cue = game.step(0, true)
      const credited = !retire && age >= 5
      const retried = retire && age === 6
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(powerUp.scorePopup, undefined)
      assert.equal(attempt.enemySprites.find(draw => draw.jumpspringFrame !== undefined)?.x,
        age >= 3 && !retried ? 180 : undefined)
      assert.equal(enemies.hasFireworkSlot(5), retried)
      assert.equal(attempt.fireworksRemaining, retried ? 0 : 1)
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
      if (retire && age >= 5) {
        assert.deepEqual(enemies.scorePopups, [])
        if (age === 5) assert.equal(enemies['slots'][5], undefined)
        attempt.scrollX = 300
        player.x = 340
      } else {
        const [popup] = enemies.scorePopups
        assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }])
        assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      }
    }
  }
})

test('a block vine inherits the rejected firework’s pickup award before visible growth', () => {
  for (const [kind, retire] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(kind)
    const { player } = attempt
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    enemies['frenzyTimer'] = 5
    game.step(0, true)
    assert.equal(attempt.pickupScoreSprite, pickup)
    assert.equal(enemies['frenzyIdAtSlot'](5), Fireworks)
    assert.equal(enemies.hasFireworkSlot(5), false)
    const rejectedDraw = { x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [rejectedDraw])

    assert.equal(blockObjects.tryHit(20, 7, 0x56), 'bumped')
    const vine = enemies['slots'][5]
    assert.ok(vine && typeof vine === 'object' && 'height' in vine)
    assert.equal(vine.scorePopup, pending)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(enemies['fallbackFrenzyIds'][5], undefined)
    for (let age = 2; age <= 6; age++) {
      const staged = [...enemies.scorePopups]
      if (retire && age === 5) {
        attempt.scrollX = 320
        player.x = 360
      }
      const cue = game.step(0, true)
      const credited = !retire && age >= 5
      const retried = retire && age === 6
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, age === 2 ? Sfx_GrowVine
        : credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.equal(powerUp.scorePopup, undefined)
      assert.equal(enemies.hasFireworkSlot(5), retried)
      assert.equal(attempt.fireworksRemaining, retried ? 0 : 1)
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
      assert.equal(attempt.enemySprites.some(draw => draw.vineHeight !== undefined), retire && age >= 4 && age <= 6)
      if (retire && age >= 5) {
        assert.deepEqual(enemies.scorePopups, [])
        assert.equal(enemies['vineHistory'], undefined)
        if (age === 5) {
          assert.equal(enemies['slots'][5], undefined)
          attempt.scrollX = 160
          player.x = 200
        }
      } else {
        const [popup] = enemies.scorePopups
        assert.deepEqual(enemies.scorePopups, [{ ...rejectedDraw, y: pickup.y - age }])
        assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      }
      if (retire && age === 2) vine.height = 8
    }
  }
})

test('a parsed flagpole inherits the rejected firework’s pickup separately from the slide score', () => {
  for (const [kind, erase] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(kind,
      streamedCastleFlagFixture(false, Uint8Array.of(0xff), Uint8Array.of(0x6f, 0xa6, 0xed, 0x41, 0xfd)))
    queueAreaFixtureColumn(attempt, 30)
    const { player } = attempt
    attempt.scrollX = 300
    player.x = 340
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    enemies['frenzyTimer'] = 8
    game.step(0, true)
    assert.equal(attempt.pickupScoreSprite, pickup)
    assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }])
    const pole = attempt.flagpole
    assert.ok(pole)
    assert.deepEqual([pole.x, pole.flagY, pole.scoreY, pole.score], [480, 0x30, 0xb0, 0])
    assert.equal(enemies['specialSlotFlagOverride'], 1)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(enemies['frenzyIdAtSlot'](5), undefined)
    assert.equal(powerUp['popup'], pending)

    for (let age = 2; age <= 6; age++) {
      const enemyDraws = [...enemies.scorePopups]
      const pickupDraw = powerUp.scorePopup
      if (kind === 'star' && age === 4) {
        player.y = 0x68
        pole.grab(player.y)
        player.grabFlagpole(pole.x, attempt.scrollX)
      }
      if (erase && age === 5) enemies['eraseSlot'](5)
      const cue = game.step(0, true)
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, enemyDraws)
      assert.equal(attempt.pickupScoreSprite, pickupDraw)
      assert.deepEqual(enemies.scorePopups, [])
      assert.equal(enemies.hasFireworkSlot(5), false)
      assert.equal(attempt.fireworksRemaining, 1)
      assert.equal(attempt.flagpoleSprite !== undefined, age >= 3 && !(erase && age === 6))
      assert.equal(pole.score, 0)
      if (kind === 'star' && age >= 5) {
        const flag = attempt.flagpoleSprite
        assert.ok(flag?.score && pickupDraw)
        assert.notEqual(flag.score.y, pickupDraw.y)
        assert.ok(composeFlagpoleTiles(flag).every(tile => tile.oamOffset !== pickupDraw.oamOffset))
      }
      if (erase && age >= 5) {
        assert.equal(attempt['flagpoleOwnsSlot'], false)
        assert.equal(powerUp.scorePopup, undefined)
      } else {
        assert.deepEqual(powerUp.scorePopup, {
          x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode,
          oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot],
        })
      }
    }
  }
})

test('a block item inherits the spent firework’s popup and terminal motion without paying again', () => {
  for (const kind of ['star', 'extraLife'] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(kind)
    const retained = { xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c, movingDirection: Left_Dir }
    powerUp.retainDisplacedMotion(retained)
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    for (let age = 1; age <= 25; age++) {
      const cue = game.step(0, true)
      assert.equal(cue?.squareTwo, age === 25 ? Sfx_Blast : kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
    }

    const paidScore = kind === 'star' ? 1500 : 500
    const paidLives = kind === 'extraLife' ? 4 : 3
    assert.deepEqual([game.score, game.lives], [paidScore, paidLives])
    assert.equal(enemies.hasFireworkSlot(5), false)
    assert.equal(enemies['frenzyIdAtSlot'](5), Fireworks)
    assert.equal(enemies['inactiveFrenzySlots'].get(5)?.scorePopup, pending)
    assert.equal(attempt.uploadedFireworkSprites.length, 1)
    const [spentDraw] = enemies.scorePopups
    assert.deepEqual(spentDraw, { x: pickup.x, y: pickup.y - 25, scoreCode: pickup.scoreCode })

    assert.equal(blockObjects.tryHit(18, 6, 0x57), 'bumped')
    const replacement = powerUp['item']
    assert.ok(replacement)
    assert.deepEqual([replacement.kind, replacement.x, replacement.y, replacement.state], ['star', 288, 120, 1])
    assert.equal(powerUp['popup'], pending)
    assert.equal(enemies['frenzyIdAtSlot'](5), undefined)
    assert.deepEqual([replacement.xSpeed, replacement.ySpeed, replacement.xPositionFraction, replacement.yPositionFraction,
      replacement.yMoveForce, replacement.movingDirection], [3, 8, 0x95, 0xb0, 0x6c, Left_Dir])

    for (let age = 26; age <= 49; age++) {
      const pickupDraw = powerUp.scorePopup
      const cue = game.step(0, true)
      assert.equal(cue?.squareTwo, age === 26 ? Sfx_GrowPowerUp : undefined)
      assert.deepEqual([game.score, game.lives], [paidScore, paidLives])
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
      assert.deepEqual(attempt.enemyScoreSprites, age === 26 ? [spentDraw] : [])
      assert.deepEqual(enemies.scorePopups, [])
      assert.equal(attempt.pickupScoreSprite, pickupDraw)
      assert.deepEqual(powerUp.scorePopup, age < 48 ? {
        ...spentDraw, y: pickup.y - age, oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot],
      } : undefined)
    }
  }
})

test('a parsed spring inherits the spent firework’s popup and only overwrites its X speed', () => {
  for (const kind of ['star', 'extraLife'] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(kind,
      streamedCastleFlagFixture(false, Uint8Array.of(0xff), Uint8Array.of(0x6f, 0xa6, 0xe6, 0x0b, 0xfd)))
    const retained = { xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c, movingDirection: Left_Dir }
    powerUp.retainDisplacedMotion(retained)
    attempt.scrollX = 300
    attempt.player.x = 340
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 2
    for (let age = 1; age <= 24; age++) {
      const cue = game.step(0, true)
      assert.equal(cue?.squareTwo, kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
    }

    queueAreaFixtureColumn(attempt, 30)
    attempt['columnStream'].step(32, false)
    assert.equal(enemies.hasFireworkSlot(5), true)
    assert.equal(game.step(0, true)?.squareTwo, Sfx_Blast)
    const paidScore = kind === 'star' ? 1500 : 500
    const paidLives = kind === 'extraLife' ? 4 : 3
    assert.deepEqual([game.score, game.lives], [paidScore, paidLives])
    assert.equal(attempt.uploadedFireworkSprites.length, 1)
    const spentDraw = { x: pickup.x, y: pickup.y - 25, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [spentDraw])
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(enemies['retiredSlotFiveFirework'], undefined)
    assert.equal(enemies['specialSlotFlagOverride'], 1)
    const spring = enemies['slots'][5]
    assert.ok(spring && typeof spring === 'object' && 'fixedY' in spring)
    assert.deepEqual([spring.x, spring.fixedY, spring.scorePopup], [480, 128, pending])
    assert.deepEqual(powerUp.displacedMotion, { ...retained, xSpeed: -128, ySpeed: 8 })

    for (let age = 26; age <= 49; age++) {
      const staged = [...enemies.scorePopups]
      assert.equal(game.step(0, true)?.squareTwo, undefined)
      assert.deepEqual([game.score, game.lives], [paidScore, paidLives])
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
      assert.equal(attempt.fireworksRemaining, 1)
      assert.equal(attempt.enemySprites.find(draw => draw.jumpspringFrame !== undefined)?.x, age >= 27 ? 180 : undefined)
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, age < 48 ? [{ ...spentDraw, y: pickup.y - age }] : [])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
    }
  }
})

test('a parsed spring inherits the live firework’s pickup but cancels the blast', () => {
  for (const [kind, parseAge, retire] of [['star', 24, false], ['extraLife', 3, false], ['extraLife', 3, true]] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(kind,
      streamedCastleFlagFixture(false, Uint8Array.of(0xff), Uint8Array.of(0x6f, 0xa6, 0xe6, 0x0b, 0xfd)))
    const retained = { xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c, movingDirection: Left_Dir }
    powerUp.retainDisplacedMotion(retained)
    const { player } = attempt
    attempt.scrollX = 300
    player.x = 340
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 2
    for (let age = 1; age < parseAge; age++) assert.equal(game.step(0, true)?.squareTwo, undefined)
    const burst = attempt['fireworks'].get(5)
    assert.ok(burst && enemies.hasFireworkSlot(5))

    queueAreaFixtureColumn(attempt, 30)
    attempt['columnStream'].step(32, false)
    assert.equal(game.step(0, true)?.squareTwo, undefined)
    const counters = parseAge === 24 ? [2, 1] : [0, 6]
    assert.deepEqual([burst.frame, burst.timer], counters)
    assert.equal(enemies['specialSlotFlagOverride'], 2)
    assert.equal(enemies.hasFireworkSlot(5), false)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    const spring = enemies['slots'][5]
    assert.ok(spring && typeof spring === 'object' && 'fixedY' in spring)
    assert.deepEqual([spring.x, spring.fixedY, spring.scorePopup], [480, 128, pending])
    assert.deepEqual(powerUp.displacedMotion, { ...retained, xSpeed: -128, ySpeed: counters[1] })
    const [lastBurst] = attempt['nextFireworkSprites']
    assert.ok(lastBurst)
    assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - parseAge, scoreCode: pickup.scoreCode }])

    for (let age = parseAge + 1; age <= parseAge + 4; age++) {
      const staged = [...enemies.scorePopups]
      if (retire && age === 5) {
        attempt.scrollX = 553
        player.x = 593
      }
      const cue = game.step(0, true)
      const credited = !retire && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.deepEqual(attempt.uploadedFireworkSprites, age === parseAge + 1 ? [lastBurst] : [])
      assert.deepEqual([burst.frame, burst.timer], counters)
      assert.equal(attempt.fireworksRemaining, 1)
      assert.equal(attempt.enemySprites.find(draw => draw.jumpspringFrame !== undefined)?.x,
        age >= parseAge + 2 && !(retire && age >= 6) ? 180 : undefined)
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, retire && age >= 5 ? [] : [{ x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      if (retire && age === 5) {
        assert.equal(enemies['slots'][5], undefined)
        attempt.scrollX = 300
        player.x = 340
      }
    }
  }
})

test('a block vine inherits the spent firework’s popup and terminal motion before drawing', () => {
  for (const kind of ['star', 'extraLife'] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(kind)
    const retained = { xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c, movingDirection: Left_Dir }
    powerUp.retainDisplacedMotion(retained)
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    for (let age = 1; age <= 25; age++) {
      const cue = game.step(0, true)
      assert.equal(cue?.squareTwo, age === 25 ? Sfx_Blast : kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
    }

    const paidScore = kind === 'star' ? 1500 : 500
    const paidLives = kind === 'extraLife' ? 4 : 3
    assert.deepEqual([game.score, game.lives], [paidScore, paidLives])
    assert.equal(enemies['frenzyIdAtSlot'](5), Fireworks)
    assert.equal(attempt.uploadedFireworkSprites.length, 1)
    const spentDraw = { x: pickup.x, y: pickup.y - 25, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [spentDraw])

    assert.equal(blockObjects.tryHit(20, 7, 0x56), 'bumped')
    const vine = enemies['slots'][5]
    assert.ok(vine && typeof vine === 'object' && 'height' in vine)
    assert.deepEqual([vine.x, vine.y, vine.height], [320, 144, 0])
    assert.equal(vine.scorePopup, pending)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(enemies['retiredSlotFiveFirework'], undefined)
    const motion = { ...retained, xSpeed: 3, ySpeed: 8 }
    assert.deepEqual(powerUp.displacedMotion, motion)

    for (let age = 26; age <= 49; age++) {
      const staged = [...enemies.scorePopups]
      assert.equal(game.step(0, true)?.squareTwo, age === 26 ? Sfx_GrowVine : undefined)
      assert.deepEqual([game.score, game.lives], [paidScore, paidLives])
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
      assert.equal(attempt.enemySprites.some(draw => draw.vineHeight !== undefined), age >= 42)
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, age < 48 ? [{ ...spentDraw, y: pickup.y - age }] : [])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
    }
    assert.deepEqual(powerUp.displacedMotion, motion)
  }
})

test('a block vine inherits the live firework’s pickup before drawing but cancels the blast', () => {
  for (const [kind, takeoverAge, retire] of [['star', 24, false], ['extraLife', 3, false], ['extraLife', 3, true]] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(kind)
    const retained = { xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c, movingDirection: Left_Dir }
    powerUp.retainDisplacedMotion(retained)
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    for (let age = 1; age <= takeoverAge; age++) assert.equal(game.step(0, true)?.squareTwo, undefined)
    const burst = attempt['fireworks'].get(5)
    assert.ok(burst && enemies.hasFireworkSlot(5))
    const [frame, timer] = takeoverAge === 24 ? [2, 1] : [0, 6]
    assert.deepEqual([burst.frame, burst.timer], [frame, timer])
    const [lastBurst] = attempt['nextFireworkSprites']
    assert.ok(lastBurst)

    assert.equal(blockObjects.tryHit(20, 7, 0x56), 'bumped')
    const vine = enemies['slots'][5]
    assert.ok(vine && typeof vine === 'object' && 'height' in vine)
    assert.deepEqual([vine.x, vine.y, vine.height], [320, 144, 0])
    assert.equal(vine.scorePopup, pending)
    assert.equal(enemies.hasFireworkSlot(5), false)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    const motion = { ...retained, xSpeed: frame, ySpeed: timer }
    assert.deepEqual(powerUp.displacedMotion, motion)

    // Let KillVine run on the credit tick without waiting for natural growth.
    if (retire) vine.height = 8
    for (let age = takeoverAge + 1; age <= takeoverAge + 4; age++) {
      const staged = [...enemies.scorePopups]
      if (retire && age === 5) {
        attempt.scrollX = 320
        attempt.player.x = 360
      }
      const cue = game.step(0, true)
      const credited = !retire && age >= 5
      const retired = retire && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, age === takeoverAge + 1 ? Sfx_GrowVine
        : credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.deepEqual(attempt.uploadedFireworkSprites, age === takeoverAge + 1 ? [lastBurst] : [])
      assert.deepEqual([burst.frame, burst.timer], [frame, timer])
      assert.equal(attempt.enemySprites.some(draw => draw.vineHeight !== undefined), retire && age >= 5 && age <= 6)
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, retired ? [] : [{ x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      if (retired) {
        assert.equal(enemies['slots'][5], undefined)
        assert.equal(enemies['vineHistory'], undefined)
      } else {
        assert.deepEqual(powerUp.displacedMotion, motion)
      }
    }
  }
})

test('a parsed flagpole inherits the spent firework’s popup and terminal speeds on the blast scan', () => {
  for (const kind of ['star', 'extraLife'] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(kind,
      streamedCastleFlagFixture(false, Uint8Array.of(0xff), Uint8Array.of(0x6f, 0xa6, 0xed, 0x41, 0xfd)))
    const retained = { xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c, movingDirection: Left_Dir }
    powerUp.retainDisplacedMotion(retained)
    const { player } = attempt
    attempt.scrollX = 300
    player.x = 340
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 2
    for (let age = 1; age <= 24; age++) {
      const cue = game.step(0, true)
      assert.equal(cue?.squareTwo, kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
    }

    queueAreaFixtureColumn(attempt, 30)
    attempt['columnStream'].step(32, false)
    assert.equal(enemies.hasFireworkSlot(5), true)
    assert.equal(game.step(0, true)?.squareTwo, Sfx_Blast)
    const paidScore = kind === 'star' ? 1500 : 500
    const paidLives = kind === 'extraLife' ? 4 : 3
    assert.deepEqual([game.score, game.lives], [paidScore, paidLives])
    assert.equal(attempt.uploadedFireworkSprites.length, 1)
    const spentDraw = { x: pickup.x, y: pickup.y - 25, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [spentDraw])
    const pole = attempt.flagpole
    assert.ok(pole)
    assert.deepEqual([pole.x, pole.flagY, pole.scoreY, pole.score], [480, 0x30, 0xb0, 0])
    assert.equal(enemies['specialSlotFlagOverride'], 1)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(enemies['retiredSlotFiveFirework'], undefined)
    assert.equal(powerUp['popup'], pending)
    assert.deepEqual(powerUp.displacedMotion, { ...retained, xSpeed: 3, ySpeed: 8 })

    for (let age = 26; age <= 49; age++) {
      const pickupDraw = powerUp.scorePopup
      if (age === 29) {
        player.y = 0x68
        pole.grab(player.y)
        player.grabFlagpole(pole.x, attempt.scrollX)
      }
      assert.equal(game.step(0, true)?.squareTwo, undefined)
      assert.deepEqual([game.score, game.lives], [paidScore, paidLives])
      assert.deepEqual(attempt.enemyScoreSprites, age === 26 ? [spentDraw] : [])
      assert.deepEqual(enemies.scorePopups, [])
      assert.equal(attempt.pickupScoreSprite, pickupDraw)
      assert.deepEqual(powerUp.scorePopup, age < 48 ? {
        ...spentDraw, y: pickup.y - age, oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot],
      } : undefined)
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
      assert.equal(attempt.fireworksRemaining, 1)
      const flag = attempt.flagpoleSprite
      assert.equal(flag !== undefined, age >= 27)
      assert.equal(flag?.score !== undefined, age >= 30)
      if (flag?.score && pickupDraw) {
        assert.notEqual(flag.score.y, pickupDraw.y)
        assert.ok(composeFlagpoleTiles(flag).every(tile => tile.oamOffset !== pickupDraw.oamOffset))
      }
    }
    assert.deepEqual(powerUp.displacedMotion, { ...retained, xSpeed: 3, ySpeed: 8, yPositionFraction: 0xb0 - 21 })
  }
})

test('a parsed flagpole inherits the live firework’s pickup but cancels the blast', () => {
  for (const [kind, parseAge, erase] of [['star', 24, false], ['extraLife', 3, false], ['extraLife', 3, true]] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(kind,
      streamedCastleFlagFixture(false, Uint8Array.of(0xff), Uint8Array.of(0x6f, 0xa6, 0xed, 0x41, 0xfd)))
    const retained = { xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c, movingDirection: Left_Dir }
    powerUp.retainDisplacedMotion(retained)
    const { player } = attempt
    attempt.scrollX = 300
    player.x = 340
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 2
    for (let age = 1; age < parseAge; age++) assert.equal(game.step(0, true)?.squareTwo, undefined)
    const burst = attempt['fireworks'].get(5)
    assert.ok(burst && enemies.hasFireworkSlot(5))

    queueAreaFixtureColumn(attempt, 30)
    attempt['columnStream'].step(32, false)
    assert.equal(game.step(0, true)?.squareTwo, undefined)
    const [frame, timer] = parseAge === 24 ? [2, 1] : [0, 6]
    assert.deepEqual([burst.frame, burst.timer], [frame, timer])
    assert.equal(enemies['specialSlotFlagOverride'], 2)
    assert.equal(enemies.hasFireworkSlot(5), false)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    const pole = attempt.flagpole
    assert.ok(pole)
    assert.deepEqual([pole.x, pole.flagY, pole.scoreY, pole.score], [480, 0x30, 0xb0, 0])
    assert.equal(powerUp['popup'], pending)
    const motion = { ...retained, xSpeed: frame, ySpeed: timer }
    assert.deepEqual(powerUp.displacedMotion, motion)
    const [lastBurst] = attempt['nextFireworkSprites']
    assert.ok(lastBurst)
    const lastScore = { x: pickup.x, y: pickup.y - parseAge, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [lastScore])

    for (let age = parseAge + 1; age <= parseAge + 4; age++) {
      const staged = powerUp.scorePopup
      if (!erase && age === parseAge + 2) {
        player.y = 0x68
        pole.grab(player.y)
        player.grabFlagpole(pole.x, attempt.scrollX)
      }
      if (erase && age === 5) enemies['eraseSlot'](5)
      const cue = game.step(0, true)
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, age === parseAge + 1 ? [lastScore] : [])
      assert.equal(attempt.pickupScoreSprite, staged)
      assert.deepEqual(enemies.scorePopups, [])
      assert.deepEqual(attempt.uploadedFireworkSprites, age === parseAge + 1 ? [lastBurst] : [])
      assert.deepEqual([burst.frame, burst.timer], [frame, timer])
      assert.equal(attempt.fireworksRemaining, 1)
      const flag = attempt.flagpoleSprite
      assert.equal(flag !== undefined, age >= parseAge + 2 && !(erase && age >= 6))
      assert.equal(flag?.score !== undefined, !erase && age >= parseAge + 3)
      if (flag?.score && staged) assert.ok(composeFlagpoleTiles(flag).every(tile => tile.oamOffset !== staged.oamOffset))
      assert.deepEqual(powerUp.scorePopup, erase && age >= 5 ? undefined : {
        ...lastScore, y: pickup.y - age, oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot],
      })
    }
    if (!erase) assert.deepEqual(powerUp.displacedMotion, { ...motion, yPositionFraction: 0xb0 - 3 })
  }
})

test('a flagpole takes a live firework’s speed bytes and only changes the Y fraction during its slide', () => {
  const { game, attempt, enemies, player, blockObjects, powerUp, burst, staged } = liveSlotFiveFireworkBeforeCompletion()
  attempt['claimFlagpoleSlot'](24)
  assert.equal(enemies['specialSlotFlagOverride'], 2)
  assert.equal(enemies.hasFireworkSlot(5), false)
  const pole = attempt.flagpole
  assert.ok(pole)
  assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual(attempt.uploadedFireworkSprites, [staged])
  assert.deepEqual([burst.frame, burst.timer], [2, 1])

  player.y = 0x68
  pole.grab(player.y)
  player.grabFlagpole(pole.x, attempt.scrollX)
  assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual(attempt.uploadedFireworkSprites, [])
  assert.equal(pole.flagY, 50)
  const interval = powerUp.intervalTimer
  assert.equal(blockObjects.tryHit(16, 8, 0x57), 'bumped')
  const star = powerUp['item']
  assert.ok(star)
  assert.deepEqual([star.xSpeed, star.ySpeed, star.movingDirection], [2, 1, Left_Dir])
  assert.deepEqual([star.xPositionFraction, star.yPositionFraction, star.yMoveForce, star.intervalTimer],
    [0x95, 0x97, 0x68, interval])
  assert.equal(game.score, 0)
})

test('a flagpole slide changes the inherited fraction without resetting the Bowser frame timer', () => {
  const { attempt, enemies, player, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture()
  const { powerUp } = blockObjects
  Object.assign(copy, { frameTimer: 6, ySpeed: -3, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  powerUp.intervalTimer = 7
  boss.disguise = Goomba
  attempt['claimFlagpoleSlot'](20)
  assert.equal(enemies['specialSlotFlagOverride'], 2)
  const pole = attempt.flagpole
  assert.ok(pole)
  stepAt(124)
  player.y = 0x68
  pole.grab(player.y)
  player.grabFlagpole(pole.x, attempt.scrollX)
  stepAt(124)
  assert.equal(pole.flagY, 50)
  const lastFlag = attempt['nextFlagpoleSprite']
  assert.ok(lastFlag)
  assert.equal(powerUp.yPositionFraction, 0xaf)

  assert.equal(blockObjects.tryHit(16, 5, 0x57), 'bumped')
  assert.equal(powerUp.intervalTimer, 7)
  boss.disguise = undefined
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  stepAt(124)
  assert.equal(attempt.flagpoleSprite, lastFlag)
  const recopy = enemies['slots'][5]
  assert.ok(recopy && typeof recopy === 'object' && 'bowser' in recopy && recopy.bowser === boss)
  assert.deepEqual([recopy.frameTimer, recopy.ySpeed, recopy.yPositionFraction, recopy.yMoveForce], [3, -3, 0xaf, 0x6c])
  const draw = enemies.linkedTileOwners.get(attempt['enemySpriteOffsets'][5])
  assert.ok(draw && 'bowserPose' in draw)
  assert.equal(draw.y, boss.rearPosition(256).y + 8, 'the inherited timer suppresses gravity')
})

test('a replacement block Star uses the slot-five fraction left by a waiting or sliding flag', () => {
  for (const sliding of [false, true]) {
    const base = resolveAreaData(0, 0)
    const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0x8d, 0xc1, 0xfd), enemyData: Uint8Array.of(0xff) })
    const { attempt, attempt: { player, blockObjects } } = game
    const { powerUp } = blockObjects
    attempt.scrollX = 160
    player.x = 200
    powerUp.spawn(288, 112, 'flower')
    const previous = powerUp['item']
    assert.ok(previous)
    Object.assign(previous, { state: 6, xSpeed: -0x20, movingDirection: Left_Dir,
      ySpeed: -2, xPositionFraction: 0x95, yPositionFraction: 0x98, yMoveForce: 0x68 })
    attempt['columnStream'].step(32, false)
    for (let phase = 1; phase <= 3; phase++) game.step()
    const pole = attempt.flagpole
    assert.ok(pole && attempt.flagpoleSprite && !powerUp.occupied)
    if (sliding) {
      player.y = 0x68
      pole.grab(player.y)
      player.grabFlagpole(pole.x, attempt.scrollX)
    }
    game.step()
    const lastFlag = attempt['nextFlagpoleSprite']
    assert.ok(lastFlag)
    assert.deepEqual([lastFlag.y, lastFlag.score?.y], sliding ? [50, 174] : [48, undefined])

    assert.equal(blockObjects.tryHit(16, 8, 0x57), 'bumped')
    const item = powerUp['item']
    assert.ok(item)
    assert.deepEqual([item.x, item.y, item.xSpeed, item.movingDirection, item.ySpeed, item.xPositionFraction, item.yPositionFraction, item.yMoveForce],
      [256, 152, -0x20, Left_Dir, -2, 0x95, sliding ? 0x97 : 0x98, 0x68])
    game.step()
    assert.equal(attempt.flagpoleSprite, lastFlag)
    for (let phase = 6; phase <= 73; phase++) {
      player.x = 200
      player.y = 160
      game.step()
    }
    assert.deepEqual([item.x, item.y, item.xPositionFraction, item.yPositionFraction, item.yMoveForce],
      [257, sliding ? 133 : 134, 0x95, sliding ? 0xff : 0, 0x84])
    assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [96, 143])
    game.step()
    assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [97, sliding ? 141 : 142])
  }
})

test('only the castle flag’s slot-five fallback replaces a live item, preserving its pending upload', () => {
  for (const full of [false, true]) {
    const game = streamedCastleFlagFixture(full)
    const { attempt } = game
    const { enemies, blockObjects: { powerUp } } = attempt
    powerUp.spawn(288, 112, 'flower')
    assert.ok(powerUp['item'])
    powerUp['item'].state = 6

    attempt['columnStream'].step(32, false)
    game.step()
    assert.equal(enemies.castleFlagSlot, full ? 5 : 0)
    assert.equal(powerUp.occupied, !full)
    const stagedItem = powerUp.sprite
    assert.ok(stagedItem)
    assert.equal(attempt.castleFlagSprite, undefined)
    game.step()
    assert.deepEqual(attempt.powerUpSprite, { ...stagedItem, x: stagedItem.x - 160 })
    assert.equal(attempt.uploadedCastleFlagSprite, undefined)
    assert.deepEqual(attempt.castleFlagSprite, { x: 384, y: 143 })
    game.step()
    const flag = attempt.uploadedCastleFlagSprite
    assert.ok(flag)
    assert.equal(flag.y, 143)
    assert.equal(attempt.powerUpSprite === undefined, full)
    if (attempt.powerUpSprite) assert.notEqual(attempt.powerUpSprite.oamOffset, flag.oamOffset)
  }
})

test('a newly parsed castle flag starts rising while the previous flag’s fireworks count remains', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0x6f, 0xa6, 0xef, 0x26, 0xfd),
    enemyData: Uint8Array.of(0xff),
  })
  const { attempt, attempt: { enemies, player, blockObjects } } = game
  const step = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step()
  }
  for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + slot * 16, y: 160 }))
  attempt.castleFlagTask = 'raiseFlag'
  attempt['columnStream'].step(32, false)
  step(160)
  step(160)
  assert.equal(enemies.castleFlagSlot, 5)
  assert.equal(enemies.castleFlagWorldX, 384)
  attempt['castleFlagY'] = 0x71
  attempt.fireworksRemaining = 1
  step(300)
  const oldFlag = attempt['nextCastleFlagSprite']
  assert.ok(oldFlag && oldFlag.x === 84 && oldFlag.y === 0x71)
  assert.equal(attempt.castleFlagTask, 'flagRaised')
  assert.equal(enemies['fireworkRequested'], true)

  assert.equal(blockObjects.tryHit(20, 8, 0x57), 'bumped')
  assert.equal(enemies.castleFlagSlot, undefined)
  attempt['columnStream'].step(128, false)
  step(300)
  assert.equal(attempt.uploadedCastleFlagSprite, oldFlag)
  for (let tick = 0; tick < 40 && enemies.castleFlagSlot === undefined; tick++) step(300)
  assert.equal(enemies.castleFlagSlot, 5)
  assert.equal(enemies.castleFlagWorldX, 512)
  assert.equal(attempt['nextCastleFlagSprite'], undefined, 'parsing is later than the actor scan')
  assert.equal(attempt.fireworksRemaining, 1)

  step(300)
  const firstRise = attempt['nextCastleFlagSprite']
  assert.deepEqual([firstRise?.x, firstRise?.y], [212, 0x8f])
  assert.equal(attempt.castleFlagTask, 'raiseFlag')
  assert.equal(enemies['fireworkRequested'], false)
  step(300)
  assert.equal(attempt.uploadedCastleFlagSprite, firstRise)
  assert.equal(attempt.castleFlagSprite?.y, 0x8e)
  assert.equal(attempt.fireworksRemaining, 1)
})

test('a second castle overwrites the live slot-five flag without replacing its staged draw or state', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0x6f, 0xa6, 0xef, 0x26, 0xfd),
    enemyData: Uint8Array.of(0xff),
  })
  const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
  const step = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step()
  }
  for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + slot * 16, y: 160 }))
  attempt['columnStream'].step(32, false)
  step(160)
  step(160)
  assert.equal(enemies.castleFlagSlot, 5)
  assert.equal(enemies.castleFlagWorldX, 384)
  primeRaisedCastleFlag(attempt)
  attempt.fireworksPattern = 3
  attempt.fireworksRemaining = 2
  const motion = { xSpeed: -16, ySpeed: -3, xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c }
  powerUp.retainDisplacedMotion({ ...motion, frameTimer: 80 })
  powerUp.intervalTimer = 7

  attempt['columnStream'].step(128, false)
  let previousFrameTimer = powerUp.enemyFrameTimer
  for (let tick = 0; tick < 40 && attempt['parser'].castleFlagColumn !== 32; tick++) {
    game['intervalControl'] = 10
    previousFrameTimer = powerUp.enemyFrameTimer
    step(300)
  }
  assert.equal(attempt['parser'].castleFlagColumn, 32)
  assert.equal(enemies.castleFlagSlot, 5)
  assert.equal(enemies.castleFlagWorldX, 512)
  assert.deepEqual([attempt.fireworksPattern, attempt.fireworksRemaining, powerUp.intervalTimer], [3, 2, 7])
  assert.equal(powerUp.enemyFrameTimer, previousFrameTimer - 1)
  assert.deepEqual(powerUp.displacedMotion, motion)
  const oldDraw = attempt['nextCastleFlagSprite']
  assert.deepEqual([oldDraw?.x, oldDraw?.y], [84, 0x71])

  step(300)
  assert.equal(attempt.uploadedCastleFlagSprite, oldDraw)
  assert.deepEqual([attempt['nextCastleFlagSprite']?.x, attempt['nextCastleFlagSprite']?.y], [212, 0x8f])
  assert.equal(enemies['fireworkRequested'], false)
  assert.equal(attempt.fireworksRemaining, 2)
})

test('a parsed slot-five castle flag inherits a Koopa’s motion, timers, state, and pending popup', () => {
  const game = streamedCastleFlagFixture(true)
  const { attempt, attempt: { enemies, blockObjects: { powerUp }, blockObjects } } = game
  powerUp.retainDisplacedMotion({ frameTimer: 12, xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  powerUp.rearmFromOrdinarySlot(false, { x: 288, y: 121 })
  powerUp.intervalTimer = 7
  attempt['parser'].blockBuffer.setMetatile(18, 7, STRUCK_BLOCK_METATILE)
  game['intervalControl'] = 10
  game.step()
  const koopa = enemies['slots'][5]
  assert.ok(koopa && typeof koopa === 'object' && 'retainedSlotKoopa' in koopa && koopa.retainedSlotKoopa?.scorePopup)

  attempt['columnStream'].step(32, false)
  game['intervalControl'] = 0
  game.step()
  assert.equal(enemies.castleFlagSlot, 5)
  const { scorePopup, xSpeed, ySpeed, movingDirection, xPositionFraction, yPositionFraction, yMoveForce, state, intervalTimer } = koopa.retainedSlotKoopa
  const motion = { xSpeed, ySpeed, movingDirection, xPositionFraction, yPositionFraction, yMoveForce }
  const koopaDraw = enemies.sprites.find(sprite => sprite.koopa)
  const [koopaPopup] = enemies.scorePopups
  assert.ok(koopaDraw && koopaPopup)
  assert.equal(enemies.scorePopupOamOffset(koopaPopup), attempt['enemySpriteOffsets'][5])
  assert.equal(enemies.castleFlagWorldX, 384)
  assert.deepEqual([attempt.fireworksPattern, powerUp.enemyFrameTimer, powerUp.intervalTimer], [state, 10, 6])
  assert.equal(intervalTimer, 6)
  assert.deepEqual(powerUp.displacedMotion, motion)

  game.step()
  assert.ok(attempt.enemySprites.includes(koopaDraw))
  assert.equal(attempt.enemyScoreSprites[0], koopaPopup)
  const flag = attempt['nextCastleFlagSprite']
  assert.deepEqual([flag?.x, flag?.y], [224, 0x8f])
  const [flagPopup] = enemies.scorePopups
  assert.deepEqual(flagPopup, { ...koopaPopup, y: koopaPopup.y - 1 })
  assert.equal(enemies.scorePopupOamOffset(flagPopup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])

  assert.equal(blockObjects.tryHit(20, 6, 0x57), 'bumped')
  assert.equal(powerUp['popup'], scorePopup)
  const item = powerUp['item']
  assert.ok(item)
  assert.deepEqual([item.x, item.y, item.intervalTimer, powerUp.enemyFrameTimer], [320, 120, 6, 9])
  assert.deepEqual([item.xSpeed, item.ySpeed, item.xPositionFraction, item.yPositionFraction, item.yMoveForce],
    [xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce])
  game.step()
  assert.equal(attempt.uploadedCastleFlagSprite, flag)
  assert.equal(attempt.enemyScoreSprites[0], flagPopup)
  assert.equal(powerUp.scorePopup?.y, flagPopup.y - 1)
  for (const score of [0, 100, 100]) {
    game.step()
    assert.equal(game.score, score)
  }
})

test('a parsed castle flag takes the vine’s pending popup but leaves its linked tail reserved', () => {
  const { game, attempt, enemies, blockObjects, powerUp, step, retainedKoopa, vine, vinePopup } =
    slotFiveVineWithKoopaPopup(Uint8Array.of(0xff), Uint8Array.of(0x6f, 0xa6, 0xfd))
  assert.equal(vine.tailSlot, 0)
  for (let slot = 1; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 512 + 16 * slot, y: 160 }))
  const motion = powerUp.displacedMotion
  assert.ok(motion)
  vine.height = 55
  attempt.castleFlagTask = 'raiseFlag'
  attempt['columnStream'].step(32, false)
  game['intervalControl'] = 0
  step(160)
  const draw = enemies.sprites.find(sprite => sprite.vineHeight !== undefined)
  const [oldPopup] = enemies.scorePopups
  assert.ok(draw?.linkedVine && draw.vineTailOamOffset !== undefined)
  assert.deepEqual(oldPopup, { ...vinePopup, y: vinePopup.y - 1 })
  assert.equal(enemies.castleFlagSlot, 5)
  assert.equal(enemies.castleFlagWorldX, 384)
  assert.equal(enemies['slots'][0], vine)
  assert.equal(attempt['nextCastleFlagSprite'], undefined)
  assert.deepEqual([powerUp.enemyFrameTimer, powerUp.intervalTimer], [4, 5])
  assert.deepEqual(powerUp.displacedMotion, motion)

  step(160)
  assert.ok(attempt.enemySprites.includes(draw))
  assert.equal(attempt.linkedTileOwners.get(draw.vineTailOamOffset), draw)
  assert.equal(attempt.enemyScoreSprites[0], oldPopup)
  assert.equal(enemies['slotFiveCastleFlagScore'].scorePopup, retainedKoopa.scorePopup)
  assert.equal(vine.scorePopup, undefined)
  assert.ok(!enemies.sprites.some(sprite => sprite.vineHeight !== undefined))
  const flag = attempt['nextCastleFlagSprite']
  assert.deepEqual([flag?.x, flag?.y], [224, 0x8f])
  const [flagPopup] = enemies.scorePopups
  assert.deepEqual(flagPopup, { ...oldPopup, y: oldPopup.y - 1 })
  assert.equal(enemies.scorePopupOamOffset(flagPopup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])

  step(160)
  assert.equal(attempt.uploadedCastleFlagSprite, flag)
  assert.equal(attempt.enemyScoreSprites[0], flagPopup)
  assert.ok(!attempt.enemySprites.includes(draw))
  assert.equal(enemies['slots'][0], vine)
  assert.equal(game.score, 0)
  step(160)
  assert.equal(game.score, 100)
  step(160)
  assert.equal(game.score, 100)
})

test('a parsed castle flag keeps a compressed spring’s pending popup and signed fixed-Y byte', () => {
  const { game, attempt, enemies, blockObjects, powerUp, step, retainedKoopa, vine, vinePopup } =
    slotFiveVineWithKoopaPopup(Uint8Array.of(0xff), Uint8Array.of(0x6f, 0xa6, 0xfd))
  for (let slot = 1; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 512 + 16 * slot, y: 160 }))
  const previousMotion = powerUp.displacedMotion
  assert.ok(previousMotion)
  enemies.spawnJumpspring({ x: 224, y: 0x90 })
  const spring = enemies['slots'][5]
  assert.ok(spring && typeof spring === 'object' && 'fixedY' in spring)
  attempt.player['jumpspring'] = { phase: 2, ticks: 3, launchSpeed: -7 }
  attempt.castleFlagTask = 'raiseFlag'
  attempt['columnStream'].step(32, false)
  game['intervalControl'] = 0
  step(160)
  attempt.player['jumpspring'] = undefined

  const draw = enemies.sprites.find(sprite => sprite.jumpspringFrame === 2)
  const [springPopup] = enemies.scorePopups
  assert.deepEqual([draw?.x, draw?.y, spring.fixedY], [64, 0xa0, 0x90])
  assert.deepEqual(springPopup, { ...vinePopup, y: vinePopup.y - 1 })
  assert.equal(enemies.castleFlagSlot, 5)
  assert.equal(enemies.castleFlagWorldX, 384)
  assert.equal(attempt['nextCastleFlagSprite'], undefined)
  assert.equal(spring.scorePopup, undefined)
  assert.deepEqual(powerUp.displacedMotion, { ...previousMotion, xSpeed: -112 })
  assert.deepEqual([powerUp.enemyFrameTimer, powerUp.intervalTimer], [4, 5])

  step(160)
  assert.ok(draw && attempt.enemySprites.includes(draw))
  assert.equal(attempt.enemyScoreSprites[0], springPopup)
  const flag = attempt['nextCastleFlagSprite']
  assert.deepEqual([flag?.x, flag?.y], [224, 0x8f])
  const [flagPopup] = enemies.scorePopups
  assert.deepEqual(flagPopup, { ...springPopup, y: springPopup.y - 1 })
  assert.equal(enemies.scorePopupOamOffset(flagPopup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
  assert.equal(enemies['slots'][0], vine)

  assert.equal(blockObjects.tryHit(20, 6, 0x57), 'bumped')
  assert.equal(powerUp['popup'], retainedKoopa.scorePopup)
  assert.deepEqual([powerUp.worldX, powerUp.worldY, powerUp.motionSpeeds?.xSpeed], [320, 120, -112])
  step(160)
  assert.equal(attempt.uploadedCastleFlagSprite, flag)
  assert.equal(attempt.enemyScoreSprites[0], flagPopup)
  assert.equal(powerUp.scorePopup?.y, flagPopup.y - 1)
  for (const score of [0, 100, 100]) {
    assert.equal(game.score, score)
    step(160)
  }
})

test('a second parsed castle flag keeps both reservations and fireworks use the highest slot', () => {
  for (const secondInLowerSlot of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0x6f, 0xa6, 0xef, 0x26, 0xfd),
      enemyData: Uint8Array.of(0x0f, 2, 0x46, 0x16, 0xff),
    })
    const { attempt, attempt: { enemies, player } } = game
    const step = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    if (secondInLowerSlot) assert.ok(enemies.spawnPiranhaPlant({ x: 640, y: 160 }))
    attempt['columnStream'].step(32, false)
    step(160)
    step(160)
    const firstSlot = secondInLowerSlot ? 1 : 0
    assert.equal(enemies.castleFlagSlot, firstSlot)
    const firstFlag = enemies['slots'][firstSlot]
    assert.ok(firstFlag)
    attempt.fireworksPattern = 5
    if (secondInLowerSlot) enemies['eraseSlot'](0)
    attempt['columnStream'].step(128, false)
    for (let tick = 0; tick < 40 && attempt['parser'].castleFlagColumn !== 32; tick++) step(225)
    assert.equal(attempt['parser'].castleFlagColumn, 32)
    assert.equal(enemies['slots'][firstSlot], firstFlag)
    assert.equal(enemies['slots'][1 - firstSlot], firstFlag, 'the other slot also holds the castle flag ID')
    assert.equal(enemies.castleFlagSlot, 1)

    attempt.fireworksRemaining = 1
    step(321)
    assert.equal(enemies.hasFireworkSlot(2), false, 'the first parser task gates empty-slot loading')
    step(321)
    const [x, y] = secondInLowerSlot ? [368, 48] : [464, 96]
    assert.deepEqual(attempt['fireworks'].get(2), { x, y, frame: 0, timer: 8 })
    assert.equal(attempt.fireworksRemaining, 0)
    step(321)
    step(321)
    assert.deepEqual(attempt.uploadedFireworkSprites.map(burst => [burst.x, burst.y]), [[x - 321, y]])
  }
})

test('two castle flags execute the shared task in slot order and upload independent heights', () => {
  const { game, attempt, enemies, step } = twoCastleFlagsFixture()
  attempt.castleFlagTask = 'selectFireworks'
  attempt['timeRemaining'] = 1
  step(300)
  assert.deepEqual([attempt.castleFlagTask, game.time, game.score, attempt.fireworksRemaining], ['awardTime', 0, 50, 1])
  assert.deepEqual([enemies.castleFlagAt(0)?.state, attempt.fireworksPattern], [5, 0])
  assert.deepEqual(attempt.uploadedCastleFlagSprites, [])

  step(300)
  assert.equal(attempt.castleFlagTask, 'raiseFlag')
  assert.deepEqual(attempt.uploadedCastleFlagSprites, [])
  step(300)
  assert.deepEqual(attempt.uploadedCastleFlagSprites.map(({ x, y }) => [x, y]), [[212, 143]])

  const banks = attempt['enemySpriteOffsets'].slice(0, 2)
  step(300)
  assert.deepEqual(attempt.uploadedCastleFlagSprites, [
    { x: 84, y: 143, oamOffset: banks[0] },
    { x: 212, y: 142, oamOffset: banks[1] },
  ])
  assert.equal(attempt.fireworksRemaining, 1)
})

test('castle flag exit completion keeps draws through the first eligible slot', () => {
  for (const firstExpiredSlot of [0, 1]) {
    const { game, attempt, enemies, step } = twoCastleFlagsFixture()
    const low = enemies.castleFlagAt(0)
    const high = enemies.castleFlagAt(1)
    assert.ok(low && high)
    low.y = high.y = 0x71
    low.intervalTimer = firstExpiredSlot === 0 ? 1 : 3
    high.intervalTimer = firstExpiredSlot === 1 ? 1 : 3
    attempt.castleFlagTask = 'areaEndDelay'

    game['intervalControl'] = 0
    step(300, true)
    assert.equal(attempt.castleFlagTask, 'areaEndDelay')
    assert.deepEqual([low.intervalTimer, high.intervalTimer], firstExpiredSlot === 0 ? [0, 2] : [2, 0])
    game['intervalControl'] = 0
    step(301)
    assert.deepEqual(attempt.uploadedCastleFlagSprites.map(draw => draw.x), [84, 212])
    assert.deepEqual([low.intervalTimer, high.intervalTimer], firstExpiredSlot === 0 ? [0, 1] : [1, 0])
    assert.equal(attempt.castleFlagTask, 'areaReady')
    assert.equal(game.nextArea, undefined)

    step(301)
    assert.deepEqual(attempt.uploadedCastleFlagSprites.map(({ x, y }) => [x, y]),
      firstExpiredSlot === 0 ? [[83, 0x71]] : [[83, 0x71], [211, 0x71]])
    assert.equal(game.nextArea, undefined)
    assert.equal(game.attempt.area.areaPointer, 0x29)
  }
})

test('a second castle flag can finish the exit delay on the scan that first arms it', () => {
  for (const [upperInterval, musicActive, expectedTask] of [
    [0, false, 'areaReady'],
    [1, false, 'areaReady'],
    [2, false, 'areaEndDelay'],
    [0, true, 'areaEndDelay'],
  ] as const) {
    const { game, attempt, enemies, step } = twoCastleFlagsFixture()
    const low = enemies.castleFlagAt(0)
    const high = enemies.castleFlagAt(1)
    assert.ok(low && high)
    low.y = 0x71
    high.y = 0x70
    high.intervalTimer = upperInterval
    attempt.castleFlagTask = 'raiseFlag'
    game['intervalControl'] = 0
    step(300, musicActive)

    assert.deepEqual([low.intervalTimer, high.intervalTimer], [6, Math.max(0, upperInterval - 1)])
    assert.equal(attempt.castleFlagTask, expectedTask)
    assert.equal(game.nextArea, undefined)
    assert.deepEqual(attempt.uploadedCastleFlagSprites, [])

    step(300, musicActive)
    assert.deepEqual(attempt.uploadedCastleFlagSprites.map(({ x, y }) => [x, y]), [[84, 0x71], [212, 0x70]])
    assert.equal(game.nextArea, undefined)
    assert.equal(game.attempt.area.areaPointer, expectedTask === 'areaReady' ? 0x29 : attempt.area.areaPointer)
    assert.equal(low.intervalTimer, 6)
  }
})

test('a free slot between two castle flags spends the lower flag’s request using the higher flag', () => {
  for (const freeMiddleSlot of [true, false]) {
    const { attempt, enemies, step } = twoCastleFlagsFixture(true)
    step(300) // Finish the parser pass that gates empty-slot loading after allocation.
    const low = enemies.castleFlagAt(0)
    const high = enemies.castleFlagAt(2)
    assert.ok(low && high)
    Object.assign(low, { y: 0x71, state: 5 })
    Object.assign(high, { y: 0x72, state: 1 })
    attempt.castleFlagTask = 'raiseFlag'
    attempt.fireworksRemaining = 1
    if (freeMiddleSlot) enemies['eraseSlot'](1)

    step(300, true)
    assert.deepEqual([low.y, high.y], [0x71, 0x71])
    assert.equal(enemies['fireworkRequested'], false, 'the rising higher flag clears the request before slot three')
    assert.equal(enemies.hasFireworkSlot(3), false)
    assert.equal(attempt.fireworksRemaining, freeMiddleSlot ? 0 : 1)
    const burst = { x: 512, y: 64, frame: 0, timer: 8 }
    assert.deepEqual(attempt['fireworks'].get(1), freeMiddleSlot ? burst : undefined)
    assert.deepEqual(attempt['nextFireworkSprites'], [])

    step(300, true)
    assert.deepEqual(attempt.uploadedCastleFlagSprites.map(({ x, y }) => [x, y]), [[84, 0x71], [212, 0x71]])
    assert.equal(attempt.castleFlagTask, freeMiddleSlot ? 'areaEndDelay' : 'flagRaised')
    if (!freeMiddleSlot) assert.deepEqual(attempt['fireworks'].get(3), burst)
    assert.deepEqual(attempt.uploadedFireworkSprites, [])

    step(300, true)
    const expected = { x: 212, y: 64, frame: 0 }
    const uploaded = () => attempt.uploadedFireworkSprites.map(({ x, y, frame }) => ({ x, y, frame }))
    assert.deepEqual(uploaded(), freeMiddleSlot ? [expected] : [])
    if (!freeMiddleSlot) {
      step(300, true)
      assert.deepEqual(uploaded(), [expected])
    }
  }
})

test('a castle flag only stages a draw when the enemy scan reaches it before a power-up alias', () => {
  for (const full of [false, true]) {
    const game = streamedCastleFlagFixture(full, Uint8Array.of(0xe8, 0xae, 0xff))
    const { attempt, attempt: { enemies, player } } = game
    attempt['columnStream'].step(32, false)
    game.step()
    game.step()
    assert.equal(enemies.castleFlagSlot, full ? 5 : 0)
    assert.equal(attempt.castleFlagSprite?.y, 143)

    if (full) enemies['eraseSlot'](0)
    attempt.scrollX = 225
    player.x = 265
    game.step()
    assert.equal(enemies.ordinaryPowerUpDispatched, false, 'loading the record does not end the scan')
    const lastDraw = attempt['nextCastleFlagSprite']
    assert.equal(lastDraw?.y, 142)
    game.step()
    assert.equal(enemies.ordinaryPowerUpDispatched, true)
    assert.equal(attempt.uploadedCastleFlagSprite, lastDraw)
    assert.equal(enemies.castleFlagDispatched, !full)
    assert.equal(attempt.castleFlagSprite?.y, 141, 'the flag task or the alias growth tick writes the same low Y')
    game.step()
    assert.equal(attempt.uploadedCastleFlagSprite?.y, full ? undefined : 141)
    assert.equal(enemies.castleFlagSlot, full ? 5 : 0, 'skipping the flag does not erase it')
  }
})

test('a castle flag caller starts after the setup-scan rise and hands its new Y back to the flag task', () => {
  const game = streamedCastleFlagFixture(true, Uint8Array.of(0xe8, 0xae, 0xff))
  const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  assert.equal(enemies.castleFlagSlot, 5)
  attempt['castleFlagY'] = 0x75
  enemies['eraseSlot'](0)
  attempt.scrollX = 225
  player.x = 265
  game['frameCounter'] = 0
  game['intervalControl'] = 10
  powerUp.intervalTimer = 7
  game.step()
  const setupDraw = attempt['nextCastleFlagSprite']
  const alias = powerUp['item']
  assert.ok(alias && setupDraw)
  assert.equal(enemies.ordinaryPowerUpDispatched, false)
  assert.deepEqual([alias.x, alias.y, alias.state, setupDraw.y], [384, 0x74, 1, 0x74])

  alias.state = 6
  game['frameCounter'] = 3
  game.step()
  assert.equal(attempt.uploadedCastleFlagSprite, setupDraw)
  assert.equal(enemies.castleFlagDispatched, false)
  assert.deepEqual([alias.y, attempt.castleFlagSprite?.y, powerUp.intervalTimer], [0x73, 0x73, 7])
  for (let tick = 0; tick < 4; tick++) game.step()
  assert.equal(alias.y, 0x72)

  enemies['eraseSlot'](0)
  game.step()
  assert.equal(attempt.powerUpSprite?.y, 0x7a)
  assert.equal(enemies.castleFlagDispatched, true)
  const resumed = attempt['nextCastleFlagSprite']
  assert.equal(resumed?.y, 0x71)
  assert.equal(attempt.castleFlagTask, 'raiseFlag')
  game.step()
  assert.equal(attempt.uploadedCastleFlagSprite, resumed)
  assert.equal(attempt.castleFlagTask, 'areaEndDelay')
  assert.equal(powerUp.intervalTimer, 6)
})

test('a lowered castle flag rises again before requesting its remaining firework', () => {
  const { game, attempt, enemies, powerUp } = loweredCastleFlagAfterCallerMovement()
  assert.equal(enemies.castleFlagDispatched, false)
  assert.equal(attempt.fireworksRemaining, 1)

  enemies['eraseSlot'](0)
  game.step()
  assert.equal(powerUp.state, 1, 'the second record rearms before the flag dispatch')
  assert.equal(enemies.ordinaryPowerUpDispatched, false)
  const raised = attempt['nextCastleFlagSprite']
  assert.deepEqual([raised?.x, raised?.y], [161, 0x71])
  assert.equal(enemies['fireworkRequested'], false)
  assert.equal(attempt.fireworksRemaining, 1)

  enemies['eraseSlot'](0)
  game.step()
  assert.equal(attempt.uploadedCastleFlagSprite, raised)
  assert.equal(enemies.hasFireworkSlot(0), false)
  assert.equal(enemies['fireworkRequested'], true)
  game.step()
  assert.deepEqual(attempt['fireworks'].get(0), { x: 386, y: 64, frame: 0, timer: 8 })
  assert.equal(attempt.fireworksRemaining, 0)
  assert.equal(attempt.castleFlagTask, 'areaEndDelay')
})

test('an earlier free slot can spend a pending burst before the lowered castle flag resumes', () => {
  const { game, attempt, enemies, powerUp } = loweredCastleFlagAfterCallerMovement()
  assert.equal(enemies['fireworkRequested'], true, 'the skipped flag has not cleared its old request')
  enemies['eraseSlot'](0)
  enemies['eraseSlot'](1)
  game.step()

  const burst = attempt['fireworks'].get(1)
  assert.ok(burst)
  assert.deepEqual(burst, { x: 386, y: 64, frame: 0, timer: 8 })
  assert.equal(powerUp.state, 1, 'the first slot rearms the caller before the second slot takes the request')
  assert.equal(attempt.fireworksRemaining, 0)
  assert.equal(enemies['fireworkRequested'], false)
  const raised = attempt['nextCastleFlagSprite']
  assert.deepEqual([raised?.x, raised?.y], [161, 0x71])
  assert.equal(attempt.castleFlagTask, 'raiseFlag', 'the height check precedes the exit timer write')
  assert.equal(powerUp.intervalTimer, 0)
  assert.deepEqual(attempt['nextFireworkSprites'], [])

  enemies['eraseSlot'](0)
  game.step()
  assert.equal(attempt.uploadedCastleFlagSprite, raised)
  assert.equal(attempt.castleFlagTask, 'areaEndDelay')
  assert.equal(powerUp.intervalTimer, 6)
  assert.equal(burst.timer, 7)
  const [staged] = attempt['nextFireworkSprites']
  assert.deepEqual([staged?.x, staged?.y, staged?.frame], [161, 64, 0])
  assert.deepEqual(attempt.uploadedFireworkSprites, [])
  game.step()
  assert.deepEqual(attempt.uploadedFireworkSprites, [staged])
})

test('a castle flag’s resumed draw and next firework use the caller’s live X', () => {
  const game = streamedCastleFlagFixture(true, Uint8Array.of(0xe8, 0xae, 0xff))
  const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  assert.equal(enemies.castleFlagSlot, 5)
  assert.equal(attempt['parser'].castleFlagColumn, 24)
  attempt['castleFlagY'] = 0x72
  enemies['eraseSlot'](0)
  attempt.scrollX = 225
  player.x = 265
  game.step()
  const alias = powerUp['item']
  assert.ok(alias)
  assert.equal(alias.x, 384)
  alias.state = 0x11
  game['frameCounter'] = 3
  game.step()
  for (let tick = 0; tick < 16; tick++) game.step()
  assert.equal(alias.x, 400)
  assert.equal(attempt.fireworkSprites.length, 0)

  attempt.castleFlagTask = 'selectFireworks'
  attempt['timeRemaining'] = 1
  enemies['eraseSlot'](0)
  game.step()
  assert.equal(attempt.powerUpSprite?.x, 175)
  assert.equal(attempt.fireworksRemaining, 1)
  primeRaisedCastleFlag(attempt)
  game.step()
  const stagedFlag = attempt['nextCastleFlagSprite']
  assert.equal(stagedFlag?.x, 175)
  assert.equal(enemies.hasFireworkSlot(0), false)
  assert.equal(attempt.fireworksRemaining, 1)

  game.step()
  assert.equal(attempt.uploadedCastleFlagSprite, stagedFlag)
  assert.equal(enemies.hasFireworkSlot(0), true)
  assert.equal(attempt.fireworksRemaining, 0)
  assert.deepEqual(attempt['fireworks'].get(0), { x: 384, y: 48, frame: 0, timer: 8 })
  game.step()
  const [stagedBurst] = attempt['nextFireworkSprites']
  assert.deepEqual([stagedBurst?.x, stagedBurst?.y], [159, 48])
  game.step()
  assert.deepEqual(attempt.uploadedFireworkSprites, [stagedBurst])
})

test('a castle firework uses the state left by the ordinary caller instead of the timer pattern', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  for (const [caller, x, y] of [['none', 368, 48], ['setup', 384, 64], ['grow', 432, 112], ['release', undefined, undefined]] as const) {
    const game = streamedCastleFlagFixture(true, caller === 'none' ? Uint8Array.of(0xff) : Uint8Array.of(0xe8, 0xae, 0xff))
    const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
    attempt['columnStream'].step(32, false)
    game.step()
    game.step()
    assert.equal(enemies.castleFlagSlot, 5)
    attempt.castleFlagTask = 'selectFireworks'
    attempt['timeRemaining'] = 1
    game.step()
    assert.deepEqual([attempt.fireworksRemaining, attempt.fireworksPattern], [1, 5])
    attempt.castleFlagTask = 'flagRaised'
    attempt['castleFlagY'] = 0x71
    attempt.scrollX = 225
    player.x = 265
    enemies['eraseSlot'](0)
    game.step()
    assert.equal(enemies.hasFireworkSlot(0), false)
    assert.equal(attempt.fireworksRemaining, 1)

    if (caller !== 'none') {
      const item = powerUp['item']
      assert.ok(item && item.state === 1)
      if (caller === 'grow' || caller === 'release') {
        if (caller === 'release') item.state = 0x11
        game['frameCounter'] = 3
        game.step()
        assert.equal(item.state, caller === 'release' ? 0x80 : 2)
        assert.equal(attempt.fireworksRemaining, 1)
      }
      enemies['eraseSlot'](0)
    }

    game.step()
    if (caller === 'release') {
      game.step()
      assert.equal(enemies.hasFireworkSlot(0), false)
      assert.equal(attempt.fireworksRemaining, 1)
      assert.deepEqual(attempt['nextFireworkSprites'], [])
      continue
    }
    assert.equal(attempt.fireworksRemaining, 0)
    assert.deepEqual(attempt['fireworks'].get(0), { x, y, frame: 0, timer: 8 })
    game.step()
    const [staged] = attempt['nextFireworkSprites']
    assert.deepEqual([staged?.x, staged?.y], [x - 225, y])
    game.step()
    assert.deepEqual(attempt.uploadedFireworkSprites, [staged])
  }
  assert.equal(warn.mock.callCount(), 1)
  assert.match(String(warn.mock.calls[0].arguments[0]), /invalid position index 128/)
})

test('an explicit firework samples the flag state from its own position in the caller setup scan', () => {
  for (const callerFirst of [false, true]) {
    const game = streamedCastleFlagFixture(true, callerFirst
      ? Uint8Array.of(0xe8, 0xae, 0xe6, 0x16, 0xff)
      : Uint8Array.of(0xe6, 0x96, 0xe8, 0x2e, 0xff))
    const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
    attempt['columnStream'].step(32, false)
    game.step()
    game.step()
    assert.equal(enemies.castleFlagSlot, 5)
    attempt.castleFlagTask = 'selectFireworks'
    attempt['timeRemaining'] = 1
    game.step()
    assert.deepEqual([attempt.fireworksRemaining, attempt.fireworksPattern], [1, 5])
    attempt.castleFlagTask = 'flagRaised'
    attempt['castleFlagY'] = 0x71
    attempt.scrollX = 225
    player.x = 265
    enemies['eraseSlot'](0)
    enemies['eraseSlot'](1)
    game.step()

    const burstSlot = callerFirst ? 1 : 0
    const callerSlot = callerFirst ? 0 : 1
    const [x, y] = callerFirst ? [384, 64] : [368, 48]
    const burst = attempt['fireworks'].get(burstSlot)
    assert.ok(burst)
    assert.deepEqual(burst, { x, y, frame: 0, timer: 8 })
    assert.deepEqual([powerUp.state, attempt.fireworksPattern, attempt.fireworksRemaining], [1, 1, 0])
    assert.equal(enemies.ordinaryPowerUpDispatched, false)
    assert.equal(enemies.castleFlagDispatched, true)
    assert.equal(attempt.castleFlagTask, 'areaEndDelay')
    assert.deepEqual(attempt['nextFireworkSprites'], [])

    game.step()
    assert.equal(enemies.ordinaryPowerUpDispatched, true)
    assert.equal(burst.timer, callerFirst ? 8 : 7)
    assert.equal(attempt['nextFireworkSprites'].length, callerFirst ? 0 : 1)
    assert.deepEqual(attempt.uploadedFireworkSprites, [])
    enemies['eraseSlot'](callerSlot)
    game.step()
    const [staged] = attempt['nextFireworkSprites']
    assert.deepEqual([staged?.x, staged?.y, staged?.frame], [x - 225, y, 0])
    assert.equal(attempt.uploadedFireworkSprites.length, callerFirst ? 0 : 1)
    game.step()
    assert.deepEqual(attempt.uploadedFireworkSprites, [staged])
  }
})

test('a cooldown-rejected firework keeps its record while a later fallback samples the grown flag state', () => {
  const game = streamedCastleFlagFixture(true, Uint8Array.of(0xe8, 0xae, 0xe6, 0x16, 0xff))
  const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  assert.equal(enemies.castleFlagSlot, 5)
  attempt.castleFlagTask = 'selectFireworks'
  attempt['timeRemaining'] = 1
  game.step()
  assert.deepEqual([attempt.fireworksRemaining, attempt.fireworksPattern], [1, 5])
  attempt.castleFlagTask = 'flagRaised'
  attempt['castleFlagY'] = 0x71
  attempt.scrollX = 225
  player.x = 265
  enemies['eraseSlot'](0)
  enemies['eraseSlot'](1)
  const residue = enemies['retiredEnemyMotion'][1]
  assert.ok(residue)
  Object.assign(residue, { xSpeed: 1, ySpeed: 9 })
  enemies['frenzyTimer'] = 2
  game.step()

  const rejected = attempt['fireworks'].get(1)
  assert.ok(rejected && enemies.hasFireworkSlot(1))
  assert.deepEqual(rejected, { x: 480, y: 96, frame: 1, timer: 9 })
  assert.deepEqual([attempt.fireworksRemaining, attempt.fireworksPattern, enemies['frenzyTimer']], [1, 1, 1])
  assert.deepEqual(attempt['nextFireworkSprites'], [])

  game['frameCounter'] = 3
  game.step()
  assert.equal(enemies.ordinaryPowerUpDispatched, true)
  assert.deepEqual([powerUp.state, attempt.fireworksPattern, enemies['frenzyTimer']], [2, 2, 0])
  assert.equal(rejected.timer, 9)
  assert.equal(enemies.hasFireworkSlot(0), false)

  enemies['eraseSlot'](0)
  attempt.scrollX = 241
  player.x = 281
  game.step()
  const fallback = attempt['fireworks'].get(0)
  assert.deepEqual(fallback, { x: 432, y: 112, frame: 0, timer: 8 })
  assert.equal(attempt['fireworks'].get(1), rejected)
  assert.deepEqual([rejected.x, rejected.y, rejected.frame, rejected.timer], [480, 96, 1, 8])
  assert.deepEqual([attempt.fireworksRemaining, enemies['frenzyTimer'], attempt.castleFlagTask], [0, 32, 'areaEndDelay'])
  const stagedRejected = attempt['nextFireworkSprites'][0]
  assert.deepEqual(stagedRejected, { x: 239, y: 96, frame: 1, oamOffset: attempt['enemySpriteOffsets'][1] })
  assert.equal(attempt['nextFireworkSprites'].length, 1)
  game.step()
  assert.deepEqual(attempt.uploadedFireworkSprites, [stagedRejected])
  const stagedBoth = attempt['nextFireworkSprites']
  assert.deepEqual(stagedBoth.map(({ x, y, frame }) => [x, y, frame]), [[191, 112, 0], [239, 96, 1]])
  game.step()
  assert.deepEqual(attempt.uploadedFireworkSprites, stagedBoth)
})

test('a Star-hit slot-five castle flag keeps its popup through task resumption and block setup', () => {
  for (const erase of [false, true]) {
    const game = streamedCastleFlagFixture(true, Uint8Array.of(0xe8, 0xae, 0xff))
    const { attempt, attempt: { enemies, player, blockObjects } } = game
    const { powerUp } = blockObjects
    const step = (camera = 225, x = camera + 40) => {
      attempt.scrollX = camera
      player.x = x
      game.step()
    }
    powerUp.retainDisplacedMotion({ frameTimer: 12, xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
    powerUp.intervalTimer = 7
    game['intervalControl'] = 10
    attempt['columnStream'].step(32, false)
    step(160)
    step(160)
    assert.equal(enemies.castleFlagSlot, 5)
    enemies['eraseSlot'](0)
    step()
    const flag = attempt['nextCastleFlagSprite']
    const alias = powerUp['item']
    assert.ok(flag && alias)
    alias.state = 6
    player.startStarInvincibility()
    Object.assign(player, { y: alias.y - 3, ySpeed: 1, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
    game['frameCounter'] = 3
    step(225, alias.x + 1)
    assert.equal(attempt.uploadedCastleFlagSprite, flag)
    const hitY = flag.y - 3
    assert.equal(attempt.castleFlagSprite?.y, hitY)
    assert.deepEqual([alias.xSpeed, alias.ySpeed, alias.movingDirection], [-16, -3, Left_Dir])
    const [hitPopup] = enemies.scorePopups
    assert.deepEqual(hitPopup, { x: 159, y: alias.y - 9, scoreCode: 2 })
    assert.equal(powerUp.scorePopup, undefined)

    if (erase) {
      step(457)
      assert.equal(attempt.enemyScoreSprites[0], hitPopup)
      assert.equal(enemies.castleFlagSlot, undefined)
      assert.equal(enemies.scorePopups.length, 0)
      for (let tick = 0; tick < 6; tick++) step(457)
      assert.equal(game.score, 0)
      continue
    }

    enemies['eraseSlot'](0)
    step()
    assert.equal(attempt.enemyScoreSprites[0], hitPopup)
    assert.equal(attempt.castleFlagSprite?.y, hitY - 1)
    const [flagPopup] = enemies.scorePopups
    assert.deepEqual(flagPopup, { ...hitPopup, y: hitPopup.y - 1 })
    assert.equal(enemies.scorePopupOamOffset(flagPopup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
    assert.equal(blockObjects.tryHit(26, 6, 0x57), 'bumped')
    const item = powerUp['item']
    assert.ok(item)
    assert.deepEqual([item.x, item.y, item.xSpeed, item.ySpeed, item.xPositionFraction, item.yPositionFraction, item.yMoveForce, item.intervalTimer],
      [416, 120, -16, -3, 0x95, 0xb0, 0x6c, 7])
    step()
    assert.equal(attempt.enemyScoreSprites[0], flagPopup)
    assert.equal(attempt.uploadedCastleFlagSprite?.y, hitY - 1)
    assert.equal(powerUp.scorePopup?.y, flagPopup.y - 1)
    assert.equal(enemies.castleFlagSlot, undefined)
    for (const score of [0, 0, 200, 200]) {
      step()
      assert.equal(game.score, score)
    }
  }
})

test('a skipped slot-five flag neither schedules the castle delay nor advances it when the timer expires', () => {
  const game = streamedCastleFlagFixture(true, Uint8Array.of(0xe8, 0xae, 0xff))
  const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  assert.equal(enemies.castleFlagSlot, 5)
  enemies['eraseSlot'](0)
  attempt.scrollX = 225
  player.x = 265
  game.step()

  attempt.castleFlagTask = 'flagRaised'
  attempt['castleFlagY'] = 0x71
  game.step()
  assert.equal(attempt.castleFlagTask, 'flagRaised', 'the skipped flag does not start the countdown')
  assert.equal(powerUp.intervalTimer, 0)
  attempt.castleFlagTask = 'areaEndDelay'
  powerUp.intervalTimer = 1
  game['intervalControl'] = 0
  game.step()
  assert.equal(powerUp.intervalTimer, 0, 'the shared timer still ticks before the scan')
  assert.equal(attempt.castleFlagTask, 'areaEndDelay')
  assert.equal(game.nextArea, undefined)

  enemies['eraseSlot'](0)
  game.step()
  assert.equal(attempt.castleFlagTask, 'areaReady', 'the still-live flag resumes once the scan reaches it')
})

test('a skipped ordinary castle flag’s interval expires before its exit check can run', () => {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0xe8, 0xae, 0xff))
  const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
  assert.ok(enemies.spawnPiranhaPlant({ x: 640, y: 160 }))
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  const flag = enemies.castleFlagAt(1)
  assert.ok(flag)
  flag.y = 0x71
  game.step()
  assert.equal(attempt.castleFlagTask, 'areaEndDelay')
  assert.equal(flag.intervalTimer, 6)

  enemies['eraseSlot'](0)
  attempt.scrollX = 225
  player.x = 265
  game.step()
  const lastDraw = attempt['nextCastleFlagSprite']
  assert.deepEqual([lastDraw?.x, lastDraw?.y], [159, 0x71])
  assert.equal(enemies.ordinaryPowerUpDispatched, false)
  assert.equal(flag.intervalTimer, 6)
  powerUp.intervalTimer = 9

  for (let edge = 1; edge <= 6; edge++) {
    game['intervalControl'] = 0
    game.step()
    assert.equal(attempt.uploadedCastleFlagSprite, edge === 1 ? lastDraw : undefined)
    assert.equal(enemies.ordinaryPowerUpDispatched, true)
    assert.equal(enemies.castleFlagDispatched, false)
    assert.equal(attempt['nextCastleFlagSprite'], undefined)
    assert.deepEqual([flag.intervalTimer, powerUp.intervalTimer], [6 - edge, 9 - edge])
    assert.equal(attempt.castleFlagTask, 'areaEndDelay')
    assert.equal(game.nextArea, undefined)
  }

  enemies['eraseSlot'](0)
  game.step()
  assert.equal(attempt.uploadedCastleFlagSprite, undefined)
  assert.equal(attempt.castleFlagTask, 'areaReady')
  assert.equal(game.nextArea, undefined)
  const resumed = attempt['nextCastleFlagSprite']
  assert.deepEqual([resumed?.x, resumed?.y], [159, 0x71])
  game.step()
  assert.equal(attempt.uploadedCastleFlagSprite, resumed)
  assert.equal(game.nextArea, undefined)
  assert.equal(game.attempt.area.areaPointer, 0x29)
})

test('a firework after a power-up alias holds its countdown and pays out only after dispatch resumes', () => {
  for (const skipped of [false, true]) {
    const game = streamedCastleFlagFixture(false, Uint8Array.of(0xe8, 0xae, 0xff))
    const { attempt, attempt: { enemies, player } } = game
    attempt['columnStream'].step(32, false)
    game.step()
    game.step()
    assert.equal(enemies.castleFlagSlot, 0)

    if (skipped) assert.ok(enemies.spawnPiranhaPlant({ x: 640, y: 160 }))
    const slot = enemies.reserveFireworkSlot()
    assert.equal(slot, skipped ? 2 : 1)
    if (slot === undefined) assert.fail('expected a reserved firework slot')
    if (skipped) enemies['eraseSlot'](1)
    const aliasSlot = skipped ? 1 : 2
    const burst = { x: 300, y: 104, frame: 2, timer: 3 }
    attempt['fireworks'].set(slot, burst)
    attempt.scrollX = 225
    player.x = 265

    game.step()
    assert.equal(enemies.ordinaryPowerUpDispatched, false)
    assert.equal(burst.timer, 2, 'loading the alias still allows the full scan')
    const [lastDraw] = attempt['nextFireworkSprites']
    assert.ok(lastDraw)
    assert.deepEqual([lastDraw.x, lastDraw.y, lastDraw.frame], [75, 104, 2])

    if (skipped) {
      primeRaisedCastleFlag(attempt)
      attempt.fireworksRemaining = 1
      enemies['frenzyTimer'] = 1
    }
    game.step()
    assert.equal(attempt.uploadedFireworkSprites[0], lastDraw)
    assert.equal(burst.timer, skipped ? 2 : 1)
    assert.equal(attempt['nextFireworkSprites'][0]?.frame, skipped ? undefined : 2)
    assert.equal(game.score, 0)

    if (skipped) {
      assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
      assert.equal(attempt['fireworks'].get(slot), burst)
      assert.equal(attempt.fireworksRemaining, 1)
      assert.equal(burst.timer, 2)
      assert.equal(game.score, 0)

      attempt['castleFlagY'] = 0x75
      attempt.castleFlagTask = 'raiseFlag'
      enemies['eraseSlot'](aliasSlot)
      game.step()
      assert.equal(burst.timer, 1)
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
      assert.equal(attempt['nextFireworkSprites'][0]?.frame, 2)
    }

    const [finalDraw] = attempt['nextFireworkSprites']
    assert.equal(game.step()?.squareTwo, Sfx_Blast)
    assert.equal(attempt.uploadedFireworkSprites[0], finalDraw)
    assert.equal(enemies.hasFireworkSlot(slot), false)
    assert.equal(enemies['frenzyIdAtSlot'](slot), Fireworks)
    assert.equal(game.score, 500)
    game.step()
    assert.deepEqual(attempt.uploadedFireworkSprites, [])
    assert.equal(game.score, 500)
  }
})

test('the flag can initialize another burst in a reached free slot while a later burst is held', () => {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0xe8, 0xae, 0xff))
  const { attempt, attempt: { enemies, player } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  assert.equal(enemies.castleFlagSlot, 0)

  for (let i = 0; i < 3; i++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + i * 16, y: 160 }))
  assert.equal(enemies.reserveFireworkSlot(), 4)
  const held = { x: 300, y: 104, frame: 2, timer: 3 }
  attempt['fireworks'].set(4, held)
  enemies['eraseSlot'](3)
  attempt.scrollX = 225
  player.x = 265
  game.step()
  assert.equal(held.timer, 2)

  enemies['eraseSlot'](2)
  primeRaisedCastleFlag(attempt)
  attempt.fireworksRemaining = 1
  enemies['frenzyTimer'] = 1
  game.step()
  assert.equal(held.timer, 2)
  assert.equal(attempt.fireworksRemaining, 0)
  assert.equal(enemies['frenzyTimer'], 0x20)
  assert.deepEqual(attempt.uploadedFireworkSprites.map(draw => draw.frame), [2])
  assert.deepEqual(attempt['nextFireworkSprites'], [], 'initialization does not draw')
  assert.equal(attempt['fireworks'].get(2)?.timer, 8)
  assert.equal(attempt['fireworks'].get(4), held)

  game.step()
  assert.deepEqual(attempt['nextFireworkSprites'].map(draw => draw.frame), [0])
  assert.equal(held.timer, 2)
  enemies['eraseSlot'](3)
  game.step()
  const draws = attempt['nextFireworkSprites']
  assert.deepEqual(draws.map(draw => draw.frame), [0, 2])
  assert.notEqual(draws[0].oamOffset, draws[1].oamOffset)
  assert.equal(game.step()?.squareTwo, Sfx_Blast)
  assert.equal(attempt.uploadedFireworkSprites, draws)
  assert.equal(game.score, 500)
  assert.equal(attempt['fireworks'].has(4), false)
  assert.equal(attempt['fireworks'].get(2)?.timer, 5)
})

test('a fallback castle flag preserves a live firework’s speeds through flag rise and the exit timer write', () => {
  const { game, attempt, enemies, blockObjects, powerUp, burst, staged } = liveSlotFiveFireworkBeforeCompletion()
  enemies['eraseSlot'](0)
  assert.ok(enemies.spawnPiranhaPlant({ x: 640, y: 160 }))
  assert.equal(enemies.reserveCastleFlagSlot(384), 5)
  assert.equal(enemies.hasFireworkSlot(5), false)
  assert.equal(enemies['specialSlotFlagOverride'], undefined, 'the castle flag uses a plain active flag, not an increment')
  attempt.castleFlagTask = 'raiseFlag'
  attempt['castleFlagY'] = 0x72
  assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual(attempt.uploadedFireworkSprites, [staged])
  assert.equal(attempt.castleFlagSprite?.y, 0x71)
  assert.deepEqual([burst.frame, burst.timer], [2, 1])

  assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual(attempt.uploadedFireworkSprites, [])
  assert.equal(attempt.uploadedCastleFlagSprite?.y, 0x71)
  assert.equal(attempt.castleFlagTask, 'areaEndDelay')
  assert.equal(powerUp.intervalTimer, 6)

  assert.equal(blockObjects.tryHit(16, 8, 0x57), 'bumped')
  const star = powerUp['item']
  assert.ok(star)
  assert.deepEqual([star.xSpeed, star.ySpeed, star.movingDirection], [2, 1, Left_Dir])
  assert.deepEqual([star.xPositionFraction, star.yPositionFraction, star.yMoveForce, star.intervalTimer],
    [0x95, 0x98, 0x68, 6])
  assert.equal(game.score, 0)
})

test('a fallback castle flag passes the Bowser frame timer through its rise and exit interval setup', () => {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0x48, 0x80 | Bowser, 0xff))
  const { attempt, enemies, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture(game)
  const { powerUp } = blockObjects
  Object.assign(copy, { frameTimer: 6, ySpeed: -3, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  powerUp.intervalTimer = 7
  boss.disguise = Goomba
  attempt['columnStream'].step(32, false)
  stepAt(124)
  assert.equal(enemies.castleFlagSlot, 5)
  assert.equal(enemies['specialSlotFlagOverride'], undefined)
  attempt['castleFlagY'] = 0x72
  stepAt(124)
  assert.equal(attempt.castleFlagSprite?.y, 0x71)
  assert.equal(powerUp.intervalTimer, 7)
  stepAt(124)
  assert.equal(attempt.castleFlagTask, 'areaEndDelay')
  assert.equal(powerUp.intervalTimer, 6)
  const lastFlag = attempt['nextCastleFlagSprite']
  assert.ok(lastFlag)

  assert.equal(blockObjects.tryHit(16, 5, 0x57), 'bumped')
  assert.equal(powerUp.intervalTimer, 6)
  boss.disguise = undefined
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  stepAt(124)
  assert.equal(attempt.uploadedCastleFlagSprite, lastFlag)
  assert.equal(enemies.castleFlagSlot, undefined)
  const recopy = enemies['slots'][5]
  assert.ok(recopy && typeof recopy === 'object' && 'bowser' in recopy && recopy.bowser === boss)
  assert.deepEqual([recopy.frameTimer, recopy.ySpeed, recopy.yPositionFraction, recopy.yMoveForce], [2, -3, 0xb0, 0x6c])
  const draw = enemies.linkedTileOwners.get(attempt['enemySpriteOffsets'][5])
  assert.ok(draw && 'bowserPose' in draw)
  assert.equal(draw.y, boss.rearPosition(256).y + 8)
  stepAt(124)
  assert.equal(attempt.uploadedCastleFlagSprite, undefined)
})

test('a parsed castle flag takes over a plain Bowser rear’s popup on its original credit tick', () => {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0x48, 0x80 | Bowser, 0xff))
  const { attempt, enemies, blockObjects, boss, copy, stepAt } = plainSlotFiveBowserFixture(game)
  const { powerUp } = blockObjects
  const motion = { xSpeed: -16, ySpeed: -3, movingDirection: Left_Dir,
    xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c }
  let oldCallbacks = 0
  const pending = new FloatingScore(80, 130, 9, () => oldCallbacks++)
  for (let tick = 0; tick < 4; tick++) pending.step()
  Object.assign(copy, motion, { frameTimer: 8, scorePopup: pending })
  powerUp.intervalTimer = 7
  boss.disguise = Goomba
  boss.bodyControls |= 0x80
  attempt['columnStream'].step(32, false)
  game['intervalControl'] = 0
  stepAt(160)
  const bank = attempt['enemySpriteOffsets'][5]
  const oldRear = enemies.linkedTileOwners.get(bank)
  const [oldPopup] = enemies.scorePopups
  assert.ok(oldRear && 'bowserPose' in oldRear)
  assert.deepEqual(oldPopup, { x: 80, y: 117, scoreCode: 9 })
  assert.equal(enemies.castleFlagSlot, 5)
  assert.deepEqual([enemies.castleFlagWorldX, powerUp.enemyFrameTimer, powerUp.intervalTimer], [384, 7, 6])
  assert.deepEqual(powerUp.displacedMotion, motion)
  assert.equal(attempt['nextCastleFlagSprite'], undefined)
  assert.equal(game.score, 0)

  stepAt(160)
  assert.equal(attempt.linkedTileOwners.get(bank), oldRear)
  assert.equal(attempt.enemyScoreSprites[0], oldPopup)
  assert.deepEqual([attempt['nextCastleFlagSprite']?.x, attempt['nextCastleFlagSprite']?.y], [224, 0x8f])
  const [flagPopup] = enemies.scorePopups
  assert.deepEqual(flagPopup, { ...oldPopup, y: oldPopup.y - 1 })
  assert.equal(enemies.scorePopupOamOffset(flagPopup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
  assert.equal(enemies['slotFiveCastleFlagScore'].scorePopup, pending)
  assert.equal(copy.scorePopup, undefined)
  assert.deepEqual([game.score, game.hudScore, oldCallbacks], [5000, 0, 0])

  stepAt(160)
  assert.equal(attempt.enemyScoreSprites[0], flagPopup)
  assert.ok(!attempt.enemySprites.includes(oldRear))
  assert.deepEqual([game.score, oldCallbacks], [5000, 0])
  for (let tick = 0; tick < 8 && game.hudScore === 0; tick++) stepAt(160)
  assert.deepEqual([game.score, game.hudScore, oldCallbacks], [5000, 5000, 0])
})

test('a parsed castle flag inherits the popup and motion of a flag-only released slot-five rear', () => {
  const { game, attempt, enemies, blockObjects, boss, stepAt } =
    slotFiveBowserFixture(streamedCastleFlagFixture(false, Uint8Array.of(0x48, 0x80 | Bowser, 0xff)))
  const { powerUp } = blockObjects
  boss.bodyControls |= 0x80
  stepAt(124)
  const rear = boss.halves[1]
  const residue = enemies['retiredEnemyMotion'][5]
  assert.ok(residue)
  const motion = { xSpeed: -16, ySpeed: -3, movingDirection: Left_Dir,
    xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c }
  Object.assign(residue, motion)
  powerUp.retainDisplacedMotion({ frameTimer: 8, xSpeed: 24, ySpeed: 2 })
  powerUp.intervalTimer = 7
  const pending = new FloatingScore(80, 130, 9)
  for (let tick = 0; tick < 3; tick++) pending.step()
  rear.scorePopup = pending

  enemies['eraseSlot'](boss.frontSlot)
  game['intervalControl'] = 10
  stepAt(160)
  assert.equal(enemies['slots'][5], undefined)
  assert.equal(enemies['unreservedBowserRears'].get(5), rear)
  assert.deepEqual(enemies.scorePopups, [{ x: 80, y: 118, scoreCode: 9 }])

  assert.ok(enemies.spawnPiranhaPlant({ x: 640, y: 160 }))
  attempt['columnStream'].step(32, false)
  game['intervalControl'] = 0
  stepAt(160)
  const [oldPopup] = enemies.scorePopups
  assert.deepEqual(oldPopup, { x: 80, y: 117, scoreCode: 9 })
  assert.equal(enemies.castleFlagSlot, 5)
  assert.equal(enemies['unreservedBowserRears'].has(5), false)
  assert.deepEqual([enemies.castleFlagWorldX, powerUp.enemyFrameTimer, powerUp.intervalTimer], [384, 6, 6])
  assert.deepEqual(powerUp.displacedMotion, motion)
  assert.equal(game.score, 0)

  stepAt(160)
  assert.equal(attempt.enemyScoreSprites[0], oldPopup)
  const [flagPopup] = enemies.scorePopups
  assert.deepEqual(flagPopup, { ...oldPopup, y: oldPopup.y - 1 })
  assert.equal(enemies.scorePopupOamOffset(flagPopup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
  assert.equal(enemies['slotFiveCastleFlagScore'].scorePopup, pending)
  assert.equal(game.score, 5000)
  stepAt(160)
  assert.deepEqual([attempt.uploadedCastleFlagSprite?.x, attempt.uploadedCastleFlagSprite?.y], [224, 0x8f])
  assert.equal(attempt.enemyScoreSprites[0], flagPopup)
  assert.equal(game.score, 5000)
})

test('a slot-five castle flag takes over a pickup popup on the parse scan and erasure cancels unpaid credit', () => {
  for (const kind of ['star', 'extraLife'] as const) for (const erase of [false, true]) {
    const game = streamedCastleFlagFixture(true)
    const { attempt, attempt: { enemies, blockObjects: { powerUp } } } = game
    powerUp.spawn(208, 192, kind)
    const item = powerUp['item']
    assert.ok(item)
    item.state = 0x80
    attempt['columnStream'].step(32, false)
    game['frameCounter'] = 1
    assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
    assert.equal(powerUp.occupied, false)
    assert.equal(enemies.castleFlagSlot, 5)
    const pickup = powerUp.scorePopup
    assert.ok(pickup)
    assert.equal(pickup.scoreCode, kind === 'star' ? 6 : 0x0b)
    assert.deepEqual([game.score, game.lives], [0, 3])

    game.step()
    assert.equal(attempt.pickupScoreSprite, pickup)
    const [flagPopup] = enemies.scorePopups
    assert.deepEqual(flagPopup, { x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode })
    assert.equal(powerUp.scorePopup, undefined)

    if (erase) enemies['eraseSlot'](5)
    game.step()
    assert.equal(attempt.enemyScoreSprites[0], flagPopup)
    assert.equal(enemies.scorePopups.length, erase ? 0 : 1)
    for (let age = 3; age <= 6; age++) {
      const cue = game.step()
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [
        credited && kind === 'star' ? 1000 : 0,
        credited && kind === 'extraLife' ? 4 : 3,
      ])
      assert.equal(cue?.squareTwo, !erase && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      if (erase) {
        assert.equal(attempt.pickupScoreSprite, undefined)
        assert.deepEqual(attempt.enemyScoreSprites, [])
      }
    }
  }
})

test('a parsed slot-five castle flag takes over a stopped pickup without a second score pass', () => {
  for (const [kind, erase] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const game = streamedCastleFlagFixture(true)
    const { attempt, attempt: { enemies, blockObjects } } = game
    const { powerUp } = blockObjects
    powerUp.spawn(208, 192, kind)
    const item = powerUp['item']
    assert.ok(item)
    item.state = 0x80
    game['frameCounter'] = 1
    assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
    const pickup = powerUp.scorePopup
    const pending = powerUp['popup']
    assert.ok(pickup && pending)
    assert.equal(enemies.castleFlagSlot, undefined)

    enemies.queueAreaFrenzy(Stop_Frenzy)
    attempt['columnStream'].step(32, false)
    game.step()
    assert.equal(enemies.castleFlagSlot, 5)
    assert.equal(attempt.pickupScoreSprite, pickup)
    const stoppedDraw = { x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [stoppedDraw], 'the stop drew before the castle parse')
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(enemies['slotFiveCastleFlagScore'].scorePopup, pending)

    for (let age = 2; age <= 6; age++) {
      const [staged] = enemies.scorePopups
      if (erase && age === 5) enemies['eraseSlot'](5)
      const cue = game.step()
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged ? [staged] : [])
      assert.equal(attempt.pickupScoreSprite, undefined)
      if (erase && age >= 5) {
        assert.equal(enemies.castleFlagSlot, undefined)
        assert.deepEqual(enemies.scorePopups, [])
      } else {
        assert.equal(enemies.castleFlagSlot, 5)
        const [popup] = enemies.scorePopups
        assert.deepEqual(enemies.scorePopups, [{ ...stoppedDraw, y: pickup.y - age }])
        assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      }
    }
  }
})

test('a parsed slot-five castle flag inherits the pickup from queued and inactive $17 reservations', () => {
  for (const queued of [true, false]) for (const [kind, erase] of [
    ['star', false], ['extraLife', false], ['extraLife', true],
  ] as const) {
    const fixture = streamedCastleFlagFixture(false)
    const { game, attempt, enemies, blockObjects, pickup, pending } = queued
      ? queuedBillPickupFixture(kind, 2, fixture) : slotFiveBillPickupFixture(kind, fixture)
    if (!queued) {
      enemies['areaFrenzy'] = BBill_CCheep_Frenzy
      enemies['frenzyTimer'] = 3
      assert.equal(game.step()?.squareTwo, undefined)
      assert.equal(enemies['slots'][5], undefined)
      assert.equal(enemies['frenzyIdAtSlot'](5), BBill_CCheep_Frenzy)
      assert.equal(enemies['inactiveFrenzySlots'].get(5)?.scorePopup, pending)
    }
    assert.equal(enemies.castleFlagSlot, undefined)
    const lastReservationDraws = [...enemies.scorePopups]
    attempt['columnStream'].step(32, false)
    game.step()
    assert.equal(enemies.castleFlagSlot, 5)
    assert.equal(enemies.castleFlagWorldX, 384)
    assert.equal(enemies['fallbackFrenzyIds'][5], undefined)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(enemies['frenzyTimer'], queued ? 0 : 1)
    assert.equal(enemies['slotFiveCastleFlagScore'].scorePopup, pending)
    assert.deepEqual(attempt.enemyScoreSprites, lastReservationDraws)
    const finalReservationDraw = { x: pickup.x, y: pickup.y - 2, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [finalReservationDraw])

    for (let age = 3; age <= 6; age++) {
      const staged = [...enemies.scorePopups]
      if (erase && age === 5) enemies['eraseSlot'](5)
      const cue = game.step()
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.equal(attempt.uploadedCastleFlagSprites.some(draw => draw.x === 224), age >= 4 && !(erase && age === 6))
      assert.deepEqual(enemies.frenzyBills, [])
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, erase && age >= 5 ? [] : [{ ...finalReservationDraw, y: pickup.y - age }])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
    }
  }
})

test('a parsed castle flag inherits the live slot-five Bill’s pickup without losing its final draw', () => {
  for (const [kind, erase] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const { game, attempt, enemies, player, blockObjects, pickup, pending } = slotFiveBillPickupFixture(kind, streamedCastleFlagFixture(false))
    enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
    assert.equal(game.step()?.squareTwo, Sfx_Blast)
    assert.equal(enemies.frenzyBills[0]?.scorePopup, pending)
    attempt.scrollX = 205
    player.x = 245
    game.step()
    const priorDraws = [...enemies.scorePopups]

    attempt['columnStream'].step(32, false)
    assert.equal(game.step()?.squareTwo, undefined)
    assert.deepEqual(attempt.enemyScoreSprites, priorDraws)
    assert.equal(attempt.enemySprites.some(draw => draw.bulletBill), true)
    assert.equal(enemies.castleFlagSlot, 5)
    assert.equal(enemies.castleFlagWorldX, 384)
    assert.equal(enemies['slotFiveCastleFlagScore'].scorePopup, pending)
    assert.deepEqual(enemies.frenzyBills, [])
    const [lastBill] = enemies.sprites.filter(draw => draw.bulletBill)
    assert.ok(lastBill)
    const lastBillScore = { x: pickup.x, y: pickup.y - 3, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [lastBillScore])

    for (let age = 4; age <= 6; age++) {
      const staged = [...enemies.scorePopups]
      if (erase && age === 5) enemies['eraseSlot'](5)
      const cue = game.step()
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.deepEqual(attempt.enemySprites.filter(draw => draw.bulletBill), age === 4 ? [lastBill] : [])
      assert.equal(attempt.uploadedCastleFlagSprites.some(draw => draw.x === 179), age >= 5 && !(erase && age === 6))
      assert.deepEqual(enemies.frenzyBills, [])
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, erase && age >= 5 ? [] : [{ ...lastBillScore, y: pickup.y - age }])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
    }
  }
})

test('a second parsed castle flag takes the rejected firework’s pending pickup award', () => {
  for (const [kind, erase] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(kind,
      streamedCastleFlagFixture(false, Uint8Array.of(0xff), Uint8Array.of(0x6f, 0xa6, 0xef, 0x26, 0xfd)))
    const { player } = attempt
    queueAreaFixtureColumn(attempt, 32)
    assert.equal(enemies.castleFlagWorldX, 384)
    attempt.scrollX = 300
    player.x = 340
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    enemies['frenzyTimer'] = 8
    game.step(0, true)
    assert.equal(attempt.pickupScoreSprite, pickup)
    const rejectedDraw = { x: pickup.x, y: pickup.y - 1, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [rejectedDraw])
    assert.equal(enemies.castleFlagSlot, 5)
    assert.equal(enemies.castleFlagWorldX, 512)
    assert.equal(enemies['frenzyIdAtSlot'](5), undefined)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(enemies['slotFiveCastleFlagScore'].scorePopup, pending)

    for (let age = 2; age <= 6; age++) {
      const staged = [...enemies.scorePopups]
      if (erase && age === 5) enemies['eraseSlot'](5)
      const cue = game.step(0, true)
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(powerUp.scorePopup, undefined)
      assert.equal(attempt.fireworksRemaining, 1)
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
      assert.equal(attempt.uploadedCastleFlagSprites.some(draw => draw.x === 212), age >= 3 && !(erase && age === 6))
      if (erase && age >= 5) {
        assert.equal(enemies.castleFlagSlot, 0)
        assert.deepEqual(enemies.scorePopups, [])
      } else {
        const [popup] = enemies.scorePopups
        assert.deepEqual(enemies.scorePopups, [{ ...rejectedDraw, y: pickup.y - age }])
        assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      }
    }
  }
})

test('a second parsed castle flag takes the spent firework’s popup on the blast scan', () => {
  for (const kind of ['star', 'extraLife'] as const) {
    const { game, attempt, enemies, blockObjects, pending, pickup } = slotFiveFireworkPickupFixture(kind,
      streamedCastleFlagFixture(false, Uint8Array.of(0xff), Uint8Array.of(0x6f, 0xa6, 0xef, 0x26, 0xfd)))
    attempt.scrollX = 300
    attempt.player.x = 340
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 2
    for (let age = 1; age <= 24; age++) {
      const cue = game.step(0, true)
      assert.equal(cue?.squareTwo, kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
    }

    queueAreaFixtureColumn(attempt, 32)
    attempt['columnStream'].step(32, false)
    assert.equal(enemies.castleFlagSlot, 0)
    assert.equal(enemies.hasFireworkSlot(5), true)
    assert.equal(game.step(0, true)?.squareTwo, Sfx_Blast)
    const paidScore = kind === 'star' ? 1500 : 500
    const paidLives = kind === 'extraLife' ? 4 : 3
    assert.deepEqual([game.score, game.lives], [paidScore, paidLives])
    assert.equal(attempt.uploadedFireworkSprites.length, 1)
    const spentDraw = { x: pickup.x, y: pickup.y - 25, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [spentDraw])
    assert.equal(enemies.castleFlagSlot, 5)
    assert.equal(enemies.castleFlagWorldX, 512)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(enemies['retiredSlotFiveFirework'], undefined)
    assert.equal(enemies['slotFiveCastleFlagScore'].scorePopup, pending)

    for (let age = 26; age <= 49; age++) {
      const staged = [...enemies.scorePopups]
      assert.equal(game.step(0, true)?.squareTwo, undefined)
      assert.deepEqual([game.score, game.lives], [paidScore, paidLives])
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
      assert.equal(attempt.fireworksRemaining, 1)
      assert.equal(attempt.uploadedCastleFlagSprites.some(draw => draw.x === 212), age >= 27)
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, age < 48 ? [{ ...spentDraw, y: pickup.y - age }] : [])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
    }
  }
})

test('a second parsed castle flag takes the live firework’s pickup but cancels its blast', () => {
  for (const [kind, parseAge, erase] of [['star', 24, false], ['extraLife', 3, false], ['extraLife', 3, true]] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(kind,
      streamedCastleFlagFixture(false, Uint8Array.of(0xff), Uint8Array.of(0x6f, 0xa6, 0xef, 0x26, 0xfd)))
    attempt.scrollX = 300
    attempt.player.x = 340
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 2
    for (let age = 1; age < parseAge; age++) assert.equal(game.step(0, true)?.squareTwo, undefined)
    const burst = attempt['fireworks'].get(5)
    assert.ok(burst && enemies.hasFireworkSlot(5))

    queueAreaFixtureColumn(attempt, 32)
    attempt['columnStream'].step(32, false)
    assert.equal(enemies.castleFlagSlot, 0)
    assert.equal(game.step(0, true)?.squareTwo, undefined)
    const counters = parseAge === 24 ? [2, 1] : [0, 6]
    assert.deepEqual([burst.frame, burst.timer], counters)
    assert.deepEqual(powerUp.displacedMotion && [powerUp.displacedMotion.xSpeed, powerUp.displacedMotion.ySpeed], counters)
    assert.equal(enemies.castleFlagSlot, 5)
    assert.equal(enemies.castleFlagWorldX, 512)
    assert.equal(enemies.hasFireworkSlot(5), false)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(enemies['slotFiveCastleFlagScore'].scorePopup, pending)
    const [lastBurst] = attempt['nextFireworkSprites']
    assert.ok(lastBurst)
    assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - parseAge, scoreCode: pickup.scoreCode }])

    for (let age = parseAge + 1; age <= parseAge + 4; age++) {
      const staged = [...enemies.scorePopups]
      if (erase && age === 5) enemies['eraseSlot'](5)
      const cue = game.step(0, true)
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.deepEqual(attempt.uploadedFireworkSprites, age === parseAge + 1 ? [lastBurst] : [])
      assert.deepEqual([burst.frame, burst.timer], counters)
      assert.equal(attempt.fireworksRemaining, 1)
      assert.equal(attempt.uploadedCastleFlagSprites.some(draw => draw.x === 212), age >= parseAge + 2 && !(erase && age >= 6))
      const [popup] = enemies.scorePopups
      assert.deepEqual(enemies.scorePopups, erase && age >= 5 ? [] : [{ x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
    }
  }
})

test('an ordinary-slot castle flag does not take over or cancel the slot-five pickup award', () => {
  const game = streamedCastleFlagFixture(false)
  const { attempt, attempt: { enemies, blockObjects: { powerUp } } } = game
  powerUp.spawn(208, 192, 'star')
  const item = powerUp['item']
  assert.ok(item)
  item.state = 0x80
  attempt['columnStream'].step(32, false)
  game['frameCounter'] = 1
  assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
  assert.equal(enemies.castleFlagSlot, 0)
  enemies['eraseSlot'](0)

  for (let age = 1; age <= 6; age++) {
    game.step()
    assert.equal(attempt.pickupScoreSprite?.scoreCode, 6)
    assert.deepEqual(attempt.enemyScoreSprites, [])
    assert.equal(game.score, age < 5 ? 0 : 1000)
  }
})

test('Bowser copies over a slot-five castle flag and uses the retained frame timer, not the exit interval', () => {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0x48, 0x80 | Bowser, 0xff))
  const { attempt, enemies, blockObjects, boss, stepAt } = slotFiveBowserFixture(game)
  const { powerUp } = blockObjects
  powerUp.retainDisplacedMotion({ frameTimer: 8, xSpeed: -16, ySpeed: -3, movingDirection: Right_Dir,
    xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })
  boss.disguise = Goomba
  attempt['columnStream'].step(32, false)
  stepAt(124)
  assert.equal(enemies.castleFlagSlot, 5)
  attempt['castleFlagY'] = 0x72
  stepAt(124)
  stepAt(124)
  assert.equal(attempt.castleFlagTask, 'areaEndDelay')
  assert.deepEqual([powerUp.enemyFrameTimer, powerUp.intervalTimer], [5, 6])
  const flag = attempt['nextCastleFlagSprite']
  assert.ok(flag && flag.y === 0x71)

  boss.disguise = undefined
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  stepAt(124)
  assert.equal(attempt.uploadedCastleFlagSprite, flag)
  assert.equal(enemies.castleFlagSlot, undefined)
  const copy = enemies['slots'][5]
  assert.ok(copy && typeof copy === 'object' && 'bowser' in copy && copy.bowser === boss)
  assert.deepEqual([copy.frameTimer, powerUp.intervalTimer], [4, 6])
  assert.deepEqual([copy.xSpeed, copy.ySpeed, copy.xPositionFraction, copy.yPositionFraction, copy.yMoveForce, copy.movingDirection],
    [-16, -3, 0x95, 0xb0, 0x6c, Left_Dir])
  const bank = attempt['enemySpriteOffsets'][5]
  const position = boss.rearPosition(384)
  const draws = enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === bank)
  assert.deepEqual(draws.map(({ x, y, bowserPose }) => [x, y, bowserPose?.startsWith('front')]),
    [[position.x - 124, position.y, false], [position.x - 124, position.y, true], [position.x + 16 - 124, position.y + 8, false]])
  assert.equal(enemies.linkedTileOwners.get(bank), draws[2])

  stepAt(124)
  assert.equal(copy.frameTimer, 3)
  assert.equal(attempt.uploadedCastleFlagSprite, undefined)
  assert.equal(attempt.linkedTileOwners.get(bank), draws[2])
  assert.equal(attempt.castleFlagTask, 'areaEndDelay')
})

test('a raised slot-five castle flag leaves inherited motion for a later block Star', () => {
  const game = streamedCastleFlagFixture(true)
  const { attempt, attempt: { enemies, blockObjects } } = game
  const { powerUp } = blockObjects
  powerUp.spawn(288, 112, 'flower')
  const previous = powerUp['item']
  assert.ok(previous)
  Object.assign(previous, { state: 6, xSpeed: -0x20, movingDirection: Left_Dir,
    ySpeed: -2, xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c })

  attempt['columnStream'].step(32, false)
  for (let phase = 1; phase <= 32; phase++) game.step()
  assert.equal(enemies.castleFlagSlot, 5)
  assert.equal(powerUp.occupied, false)
  const lastFlag = attempt['nextCastleFlagSprite']
  assert.deepEqual([lastFlag?.x, lastFlag?.y], [224, 0x71])

  assert.equal(blockObjects.tryHit(16, 8, 0x57), 'bumped')
  const item = powerUp['item']
  assert.ok(item)
  assert.deepEqual([item.x, item.y, item.xSpeed, item.movingDirection, item.ySpeed, item.xPositionFraction, item.yPositionFraction, item.yMoveForce],
    [256, 152, -0x20, Left_Dir, -2, 0x95, 0xb0, 0x6c])
  game.step()
  assert.equal(attempt.uploadedCastleFlagSprite, lastFlag)
  for (let phase = 34; phase <= 101; phase++) game.step()
  assert.equal(attempt.uploadedCastleFlagSprite, undefined)
  assert.deepEqual([item.x, item.y, item.xPositionFraction, item.yPositionFraction, item.yMoveForce], [257, 134, 0x95, 0x1c, 0x88])
  assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [96, 143])
  game.step()
  assert.deepEqual([attempt.powerUpSprite?.x, attempt.powerUpSprite?.y], [97, 142])
})

test('a block power-up inherits the castle flag countdown only from a slot-five overwrite', () => {
  for (const handoff of ['ordinary', 'overwrite', 'erase'] as const) {
    const full = handoff !== 'ordinary'
    const game = streamedCastleFlagFixture(full)
    const { attempt, attempt: { enemies, blockObjects } } = game
    const { powerUp } = blockObjects
    attempt['columnStream'].step(32, false)
    for (let phase = 1; phase <= 32; phase++) game.step()
    assert.equal(enemies.castleFlagSlot, full ? 5 : 0)

    const intervalStep = () => {
      game['intervalControl'] = 0
      game.step()
    }
    intervalStep()
    assert.equal(attempt.castleFlagTask, 'areaEndDelay')
    assert.equal(powerUp.intervalTimer, full ? 6 : 0, 'loading the countdown follows this frame’s timer tick')
    game.step()
    assert.equal(powerUp.intervalTimer, full ? 6 : 0)
    intervalStep()
    assert.equal(powerUp.intervalTimer, full ? 5 : 0)
    const stagedFlag = attempt['nextCastleFlagSprite']
    assert.ok(stagedFlag)
    if (handoff === 'erase') enemies['eraseSlot'](5)

    assert.equal(blockObjects.tryHit(16, 8, 0x57), 'bumped')
    assert.equal(enemies.castleFlagSlot, full ? undefined : 0)
    const item = powerUp['item']
    assert.ok(item)
    assert.equal(item.intervalTimer, handoff === 'overwrite' ? 5 : 0)
    game.step()
    assert.equal(attempt.uploadedCastleFlagSprite, stagedFlag)
    assert.equal(item.intervalTimer, handoff === 'overwrite' ? 5 : 0)
    if (handoff === 'overwrite') {
      for (let ticks = 4; ticks >= 0; ticks--) {
        intervalStep()
        assert.equal(item.intervalTimer, ticks)
      }
      assert.equal(attempt.uploadedCastleFlagSprite, undefined)
      assert.equal(attempt.castleFlagTask, 'areaEndDelay', 'the replacement cannot finish the castle task')
      assert.equal(game.nextArea, undefined)
    }
  }
})

test('the castle flag redraws in the current camera and shuffled bank through the exit delay', () => {
  for (const full of [false, true]) {
    const game = streamedCastleFlagFixture(full)
    const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
    const step = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    attempt['columnStream'].step(32, false)
    step(160)
    step(160)
    const slot = full ? 5 : 0
    assert.equal(enemies.castleFlagSlot, slot)
    attempt['castleFlagY'] = 0x72
    step(225)
    let previous = attempt['nextCastleFlagSprite']
    assert.deepEqual(previous, { x: 159, y: 0x71, oamOffset: attempt['enemySpriteOffsets'][slot] })
    step(226)
    assert.equal(attempt.uploadedCastleFlagSprite, previous)
    assert.equal(attempt.castleFlagTask, 'areaEndDelay')
    previous = attempt['nextCastleFlagSprite']
    assert.deepEqual(previous, { x: 158, y: 0x71, oamOffset: attempt['enemySpriteOffsets'][slot] })
    const count = () => full ? powerUp.intervalTimer : enemies.castleFlag?.intervalTimer
    assert.equal(count(), 6)

    const banks = new Set<number>()
    for (let edge = 1; edge <= 6; edge++) {
      const camera = 226 + edge
      game['intervalControl'] = 0
      step(camera)
      assert.equal(attempt.uploadedCastleFlagSprite, previous)
      const staged = attempt['nextCastleFlagSprite']
      assert.ok(staged)
      assert.deepEqual(staged, { x: 384 - camera, y: 0x71, oamOffset: attempt['enemySpriteOffsets'][slot] })
      banks.add(staged.oamOffset)
      assert.equal(count(), 6 - edge)
      assert.equal(attempt.castleFlagTask, edge === 6 ? 'areaReady' : 'areaEndDelay')
      assert.equal(game.nextArea, undefined)
      previous = staged
    }
    assert.ok(banks.size > 1)
    step(232)
    assert.equal(attempt.uploadedCastleFlagSprite, previous, 'the ready tick uploads the last redraw before the next area')
  }
})

test('a block Star inherits the completed firework’s speed bytes only when it used slot five', () => {
  for (const burstSlot of [4, 5]) {
    const game = streamedCastleFlagFixture(false)
    const { attempt, attempt: { enemies, player, blockObjects } } = game
    const { powerUp } = blockObjects
    attempt['columnStream'].step(32, false)
    game.step()
    game.step()
    powerUp.spawn(288, 112, 'flower')
    const previous = powerUp['item']
    assert.ok(previous)
    Object.assign(previous, { xSpeed: -0x20, ySpeed: -2, movingDirection: Left_Dir,
      xPositionFraction: 0x95, yPositionFraction: 0xb0, yMoveForce: 0x6c, intervalTimer: 7 })
    powerUp.displace(true)
    powerUp.retainDisplacedMotion({ frameTimer: 30 })
    for (let slot = 1; slot < burstSlot; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + slot * 16, y: 160 }))
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    game.step()
    assert.equal(enemies.hasFireworkSlot(burstSlot), true)
    for (let tick = 1; tick < 24; tick++) game.step()
    assert.equal(game.step()?.squareTwo, Sfx_Blast)
    assert.equal(game.score, 500)
    assert.equal(enemies['frenzyIdAtSlot'](burstSlot), Fireworks)

    const interval = powerUp.intervalTimer
    assert.equal(blockObjects.tryHit(20, 5, 0x57), 'bumped')
    const star = powerUp['item']
    assert.ok(star)
    const [xSpeed, ySpeed] = burstSlot === 5 ? [3, 8] : [-0x20, -2]
    assert.deepEqual([star.x, star.y, star.xSpeed, star.ySpeed, star.movingDirection], [320, 104, xSpeed, ySpeed, Left_Dir])
    assert.deepEqual([star.xPositionFraction, star.yPositionFraction, star.yMoveForce, star.intervalTimer], [0x95, 0xb0, 0x6c, interval])
    assert.equal(powerUp.enemyFrameTimer, 5, 'setup leaves the independent countdown after 25 ticks')

    attempt.scrollX = 241
    player.x = 281
    attempt['parser'].blockBuffer.setMetatile(20, 6, 0)
    star.state = 0x11
    game['frameCounter'] = 3
    game.step()
    assert.deepEqual([star.state, star.y, star.xSpeed, star.ySpeed], [0x80, 103, 0x10, ySpeed])
    game.step()
    assert.deepEqual([star.x, star.y], [321, burstSlot === 5 ? 112 : 102])
    assert.equal(game.score, 500)
  }
})

test('a block Star replaces a live slot-five firework before its terminal dispatch', () => {
  const game = streamedCastleFlagFixture(false)
  const { attempt, attempt: { enemies, player, blockObjects } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  for (let slot = 1; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + slot * 16, y: 160 }))
  primeRaisedCastleFlag(attempt)
  attempt.fireworksRemaining = 1
  game.step()
  assert.equal(enemies.hasFireworkSlot(5), true)
  for (let tick = 1; tick < 24; tick++) game.step()
  const burst = attempt['fireworks'].get(5)
  assert.ok(burst)
  assert.deepEqual([burst.frame, burst.timer], [2, 1])
  const [staged] = attempt['nextFireworkSprites']
  assert.ok(staged)

  assert.equal(blockObjects.tryHit(20, 5, 0x57), 'bumped')
  const star = blockObjects.powerUp['item']
  assert.ok(star)
  assert.deepEqual([star.x, star.y, star.xSpeed, star.ySpeed], [320, 104, 2, 1])
  assert.equal(enemies.hasFireworkSlot(5), false)
  attempt.scrollX = 241
  player.x = 281
  attempt['parser'].blockBuffer.setMetatile(20, 6, 0)
  star.state = 0x11
  game['frameCounter'] = 3
  assert.equal(game.step()?.squareTwo, Sfx_GrowPowerUp)
  assert.deepEqual(attempt.uploadedFireworkSprites, [staged])
  assert.deepEqual([burst.frame, burst.timer], [2, 1], 'the replaced burst never reaches its terminal dispatch')
  assert.deepEqual([star.state, star.y, star.xSpeed, star.ySpeed], [0x80, 103, 0x10, 1])
  assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual(attempt.uploadedFireworkSprites, [])
  assert.deepEqual([star.x, star.y, game.score], [321, 104, 0])
})

test('a block item inherits a live firework’s pickup popup without paying the canceled blast', () => {
  for (const [kind, takeoverAge, retire] of [
    ['star', 24, false], ['extraLife', 4, false], ['extraLife', 4, true],
  ] as const) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(kind)
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    for (let age = 1; age <= takeoverAge; age++) assert.equal(game.step(0, true)?.squareTwo, undefined)
    const burst = attempt['fireworks'].get(5)
    assert.ok(burst)
    const [frame, timer] = takeoverAge === 24 ? [2, 1] : [0, 5]
    assert.deepEqual([burst.frame, burst.timer], [frame, timer])
    const stagedBurst = [...attempt['nextFireworkSprites']]
    assert.equal(stagedBurst.length, 1)
    const stagedScore = { x: pickup.x, y: pickup.y - takeoverAge, scoreCode: pickup.scoreCode }
    assert.deepEqual(enemies.scorePopups, [stagedScore])

    assert.equal(blockObjects.tryHit(18, 6, 0x57), 'bumped')
    const item = powerUp['item']
    assert.ok(item)
    assert.deepEqual([item.x, item.y, item.xSpeed, item.ySpeed], [288, 120, frame, timer])
    assert.equal(powerUp['popup'], pending)
    assert.equal(enemies.hasFireworkSlot(5), false)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)

    for (let age = takeoverAge + 1; age <= takeoverAge + 3; age++) {
      const stagedPickup = powerUp.scorePopup
      if (retire && age === 5) {
        item.state = 0x80
        attempt.scrollX = 364
        attempt.player.x = 404
      }
      const cue = game.step(0, true)
      const first = age === takeoverAge + 1
      const credited = !retire && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, age === 5 && credited ? Sfx_ExtraLife : first ? Sfx_GrowPowerUp : undefined)
      assert.deepEqual(attempt.uploadedFireworkSprites, first ? stagedBurst : [])
      assert.deepEqual(attempt.enemyScoreSprites, first ? [stagedScore] : [])
      assert.equal(attempt.pickupScoreSprite, stagedPickup)
      assert.deepEqual(enemies.scorePopups, [])
      assert.deepEqual([burst.frame, burst.timer], [frame, timer])
      assert.equal(powerUp.occupied, !retire)
      assert.deepEqual(powerUp.scorePopup, retire ? undefined : {
        ...stagedScore, y: pickup.y - age, oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot],
      })
    }
  }
})

test('a rearmed slot-five firework keeps its counters until Star contact writes the aliased speeds', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  for (const [replaced, pendingFireworks] of [[false, false], [false, true], [true, false]] as const) {
    const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf8, 0xae, 0xff))
    const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
    attempt['columnStream'].step(32, false)
    game.step()
    game.step()
    for (let slot = 1; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + slot * 16, y: 160 }))
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = pendingFireworks ? 2 : 1
    game.step()
    const burst = attempt['fireworks'].get(5)
    assert.ok(burst)
    const [x, y] = pendingFireworks ? [384, 64] : [336, 96]
    assert.deepEqual(burst, { x, y, frame: 0, timer: 8 })
    for (let age = 1; age < 24; age++) game.step()
    assert.equal(game.step()?.squareTwo, Sfx_Blast)
    assert.equal(enemies.hasFireworkSlot(5), false)
    assert.equal(game.score, 500)
    if (pendingFireworks) {
      game.step()
      assert.equal(enemies.hasFireworkSlot(5), false)
      assert.equal(attempt.fireworksRemaining, 1, 'a rejected request does not initialize or steal the old counters')
    }

    if (replaced) powerUp.spawn(320, 128)
    enemies['eraseSlot'](1)
    const step = (x = 281, y = 160) => {
      attempt.scrollX = 241
      Object.assign(player, { x, y, xSpeed: 0, ySpeed: 0, yPositionFraction: 0, yMoveForce: 0, state: PlayerState.Jumping })
      return game.step()
    }
    assert.equal(step()?.squareTwo, Sfx_GrowPowerUp)
    const item = powerUp['item']
    assert.ok(item)
    assert.deepEqual([item.x, item.y, item.state], replaced ? [320, 119, 2] : [x, y, 1])
    assert.equal(enemies.hasFireworkSlot(5), !replaced)
    const [staged] = attempt['nextFireworkSprites']
    assert.deepEqual(staged, replaced ? undefined : { x: x - 241, y, frame: 3, oamOffset: attempt['enemySpriteOffsets'][5] })
    if (replaced) continue

    assert.equal(attempt['fireworks'].get(5), burst)
    assert.deepEqual([burst.frame, burst.timer], [3, 7])
    step()
    assert.equal(attempt.uploadedFireworkSprites[0], staged)
    step()
    assert.deepEqual(attempt.uploadedFireworkSprites, [])
    for (let tick = 0; tick < 24 && item.state < 6; tick++) assert.notEqual(step()?.squareTwo, Sfx_Blast)
    assert.equal(item.state, 6)
    assert.deepEqual([burst.frame, burst.timer], [3, 7], 'the alias holds the physical explosion counters')
    player.startStarInvincibility()
    const contactOffset = pendingFireworks ? 4 : 0
    step(item.x + contactOffset, item.y)
    assert.equal(step(item.x + contactOffset, item.y)?.squareOne, Sfx_EnemySmack)
    assert.equal(powerUp.scorePopup?.scoreCode, 2, 'the retained firework is a hazard, not a collectible or Koopa')
    assert.equal(burst.y, item.y, 'contact’s low-byte stun displacement also reaches the burst')
    const pose = pendingFireworks ? 0xf0 : 0x10
    assert.deepEqual([burst.frame, burst.timer], [pose, 0xfd])
    assert.ok(attempt['blockSpriteOffsets'].includes(powerUp.scorePopup?.oamOffset ?? -1))
    assert.equal(game.score, 500)

    attempt.castleFlagTask = 'waiting'
    enemies['eraseSlot'](1)
    const warnings = warn.mock.callCount()
    for (let i = 1; i <= 7; i++) {
      assert.notEqual(step()?.squareTwo, Sfx_Blast)
      assert.equal(enemies.hasFireworkSlot(5), true)
      assert.deepEqual([burst.frame, burst.timer], [pose, 0xfd - i])
      assert.deepEqual(attempt['nextFireworkSprites'], [])
    }
    assert.equal(warn.mock.callCount(), warnings + 1)
    assert.equal(game.score, 700, 'only the older burst and the Star hit have paid out')
  }
})

test('slot-five growth completion writes the rearmed firework pose without reloading its timer', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf8, 0xae, 0xff))
  const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  for (let slot = 1; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + slot * 16, y: 160 }))
  primeRaisedCastleFlag(attempt)
  attempt.fireworksRemaining = 1
  game.step()
  for (let tick = 0; tick < 24; tick++) game.step()
  assert.equal(game.score, 500)

  enemies['eraseSlot'](1)
  const step = () => {
    attempt.scrollX = 241
    Object.assign(player, { x: 281, y: 160, xSpeed: 0, ySpeed: 0, yPositionFraction: 0, yMoveForce: 0, state: PlayerState.Jumping })
    return game.step()
  }
  step()
  const item = powerUp['item']
  const burst = attempt['fireworks'].get(5)
  assert.ok(item && burst)
  item.state = 0x10
  game['frameCounter'] = 3
  step()
  assert.equal(item.state, 0x11)
  assert.deepEqual([burst.frame, burst.timer], [3, 7])
  for (let i = 0; i < 3; i++) {
    step()
    assert.equal(item.state, 0x11)
    assert.deepEqual([burst.frame, burst.timer], [3, 7])
  }
  step()
  assert.equal(item.state, 0x80)
  assert.deepEqual([burst.frame, burst.timer], [0x10, 7])
  assert.equal(powerUp.scorePopup, undefined)

  enemies['eraseSlot'](1)
  for (let timer = 6; timer >= 1; timer--) {
    assert.notEqual(step()?.squareTwo, Sfx_Blast)
    assert.deepEqual([burst.frame, burst.timer], [0x10, timer])
    assert.deepEqual(attempt['nextFireworkSprites'], [])
    assert.equal(game.score, 500)
  }
  assert.equal(warn.mock.callCount(), 1)
  assert.equal(step()?.squareTwo, Sfx_Blast)
  assert.equal(enemies.hasFireworkSlot(5), false)
  assert.deepEqual([burst.frame, burst.timer], [0x11, 8])
  assert.equal(game.score, 1000)
})

test('an active Star item shares the rearmed firework countdown with gravity and landing', () => {
  const { game, attempt, enemies, player, powerUp, item, burst } = rearmSpentFirework()
  Object.assign(item, { state: 0x80, y: 90, xSpeed: 0, ySpeed: -2, yPositionFraction: 0, yMoveForce: 0xf0 })
  burst.timer = 2
  const blocks = attempt['parser'].blockBuffer
  const below = (item.x + 8) >> 4
  blocks.setMetatile(below, 5, 0)

  player['growthTimer'] = 0xff
  game.step()
  assert.deepEqual([item.y, burst.frame, burst.timer], [90, 3, 2], 'frozen movement does not write the countdown')
  player['growthTimer'] = 0
  game.step()
  assert.deepEqual([item.y, item.ySpeed, burst.timer], [92, 3, 3], 'gravity reads the countdown and writes back after carry')

  blocks.setMetatile(below, 5, 0x54)
  game.step()
  assert.deepEqual([burst.y, item.ySpeed, burst.frame, burst.timer], [88, -3, 3, 0xfd])
  assert.deepEqual(attempt['nextFireworkSprites'], [])
  assert.equal(powerUp.scorePopup, undefined)

  enemies['eraseSlot'](1)
  assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual([burst.frame, burst.timer], [3, 0xfc])
  assert.deepEqual(attempt['nextFireworkSprites'], [{ x: 95, y: 88, frame: 3, oamOffset: attempt['enemySpriteOffsets'][5] }])
  assert.equal(game.score, 500)
})

test('an active Star item shares the rearmed pose with horizontal movement and wall reversal', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const { game, attempt, enemies, item, burst } = rearmSpentFirework()
  Object.assign(item, { state: 0x80, y: 90, xSpeed: 0, xPositionFraction: 0xf0, movingDirection: 0 })
  burst.timer = 0
  const blocks = attempt['parser'].blockBuffer
  const left = item.x >> 4
  blocks.setMetatile(left, 4, 0x54)
  blocks.setMetatile(left + 1, 4, 0x54)
  const startX = item.x
  game.step()
  assert.deepEqual([item.x, item.xPositionFraction, burst.frame], [startX + 1, 0x20, 3])
  assert.equal(item.movingDirection, 0, 'a non-directional byte suppresses both wall probes')

  blocks.setMetatile(left + 1, 4, 0)
  item.movingDirection = Left_Dir
  assert.notEqual(game.step()?.squareOne, Sfx_Bump)
  assert.deepEqual([item.x, item.xPositionFraction, item.xSpeed, item.movingDirection, burst.frame],
    [startX + 1, 0x50, -3, Right_Dir, 0xfd], 'the probe follows direction, not the positive speed')

  blocks.setMetatile(left, 4, 0)
  game.step()
  game.step()
  assert.deepEqual([burst.x, item.xPositionFraction, burst.frame, burst.timer], [startX, 0xf0, 0xfd, 0])

  enemies['eraseSlot'](1)
  assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual([burst.frame, burst.timer], [0xfd, 0xff])
  assert.deepEqual(attempt['nextFireworkSprites'], [])
  assert.equal(warn.mock.callCount(), 1)
  assert.equal(game.score, 500)
})

test('a mushroom or 1-up over a rearmed firework moves without running normal terrain collision', () => {
  for (const kind of ['mushroom', 'extraLife'] as const) {
    const { game, attempt, enemies, powerUp, item, burst } = rearmSpentFirework(kind)
    Object.assign(item, { state: 0x80, y: 90, xSpeed: 0, xPositionFraction: 0xf0, movingDirection: Right_Dir })
    burst.timer = 2
    const blocks = attempt['parser'].blockBuffer
    const startX = item.x
    const column = startX >> 4
    blocks.setMetatile(column, 5, STRUCK_BLOCK_METATILE)
    blocks.setMetatile(column + 1, 4, 0x54)

    assert.notEqual(game.step()?.squareOne, Sfx_Bump)
    assert.deepEqual([item.x, item.y, item.xPositionFraction, item.state, item.movingDirection], [startX + 1, 90, 0x20, 0x80, Right_Dir])
    assert.equal(blocks.getMetatile(column, 5), STRUCK_BLOCK_METATILE)
    assert.deepEqual([burst.frame, burst.timer], [3, 2])
    assert.equal(powerUp.scorePopup, undefined)

    blocks.setMetatile(column, 5, 0)
    game.step()
    assert.deepEqual([item.y, item.xPositionFraction, item.state, burst.timer], [90, 0x50, 0x80, 2])

    Object.assign(item, { state: 0xc0, ySpeed: -2, yPositionFraction: 0, yMoveForce: 0xf0 })
    blocks.setMetatile(column, 5, 0x54)
    game.step()
    assert.deepEqual([burst.x, burst.y, item.xPositionFraction, item.state], [startX, 92, 0, 0xc0])
    assert.deepEqual([burst.frame, burst.timer], [3, 3], 'the temporary X-speed adjustment is restored, but gravity writes Y speed')

    enemies['eraseSlot'](1)
    for (const timer of [2, 1]) {
      assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
      assert.equal(burst.timer, timer)
      assert.deepEqual(attempt['nextFireworkSprites'], [{ x: startX - 241, y: 92, frame: 3, oamOffset: attempt['enemySpriteOffsets'][5] }])
    }
    assert.equal(game.step()?.squareTwo, Sfx_Blast)
    assert.equal(game.score, 1000)
  }
})

test('offscreen firework alias erasure keeps final motion but discards the ID and unpaid score', () => {
  for (const right of [false, true]) {
    const { game, attempt, enemies, powerUp, item, burst } = rearmSpentFirework('mushroom')
    Object.assign(item, { x: right ? 567 : 170, y: 90, state: 0xc0, intervalTimer: 7, xPositionFraction: 0x40,
      yPositionFraction: 0, yMoveForce: 0xf0, movingDirection: right ? Right_Dir : Left_Dir })
    Object.assign(burst, { frame: right ? 0x28 : 0xd8, timer: 2 })
    const pending = new FloatingScore(50, 96, 2)
    for (let i = 0; i < 4; i++) pending.step()
    powerUp['popup'] = pending

    game.step()
    assert.equal(item.x, right ? 568 : 169, 'the last in-bounds position retains the slot')
    assert.equal(enemies.hasFireworkSlot(5), true)
    const popup = powerUp.scorePopup
    assert.ok(popup)
    assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
    assert.equal(enemies.hasFireworkSlot(5), false)
    assert.equal(enemies['frenzyIdAtSlot'](5), undefined)
    assert.equal(attempt['fireworks'].has(5), false)
    assert.equal(powerUp.intervalTimer, 0)
    assert.deepEqual(attempt.pickupScoreSprite, popup, 'the previous popup still uploads on the erasure frame')
    assert.equal(game.score, 500)
    assert.deepEqual(enemies['retiredEnemyMotion'][5], {
      x: right ? 569 : 168, y: 96, xSpeed: right ? 0x28 : -0x28, ySpeed: 3,
      xPositionFraction: 0x40, yPositionFraction: 0x1d, yMoveForce: 0x6a,
      movingDirection: right ? Right_Dir : Left_Dir, boundBoxControl: 3,
    })
    assert.deepEqual([powerUp.sprite?.x, powerUp.sprite?.y], [right ? 569 : 168, 104])

    powerUp.spawn(320, 112, 'star')
    const replacement = powerUp['item']
    assert.ok(replacement)
    assert.deepEqual([replacement.x, replacement.y, replacement.xSpeed, replacement.ySpeed, replacement.xPositionFraction,
      replacement.yPositionFraction, replacement.yMoveForce, replacement.intervalTimer],
    [320, 104, right ? 0x28 : -0x28, 3, 0x40, 0x1d, 0x6a, 0])
    game.step()
    assert.equal(attempt.pickupScoreSprite, undefined)
    assert.equal(game.score, 500)
  }
})

test('an ordinary power-up caller advances a rearmed firework’s inherited popup until resume or replacement', () => {
  for (const replace of [false, true]) {
    const { game, attempt, enemies, blockObjects, powerUp, pending, pickup } = slotFiveFireworkPickupFixture(
      replace ? 'star' : 'extraLife', streamedCastleFlagFixture(false, Uint8Array.of(0xf8, 0xae, 0xff)))
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    for (let age = 1; age <= 25; age++) {
      const cue = game.step(0, true)
      assert.equal(cue?.squareTwo, age === 25 ? Sfx_Blast : !replace && age === 5 ? Sfx_ExtraLife : undefined)
    }

    const { player } = attempt
    enemies['eraseSlot'](1)
    attempt.scrollX = 241
    player.x = 281
    assert.equal(game.step(0, true)?.squareTwo, Sfx_GrowPowerUp)
    assert.equal(enemies['inactiveFrenzySlots'].get(5)?.scorePopup, pending)
    const item = powerUp['item']
    const burst = attempt['fireworks'].get(5)
    assert.ok(item && burst)
    assert.deepEqual([burst.frame, burst.timer], [3, 7])
    let replacedDraw: typeof pickup | undefined
    for (let age = 27; age <= (replace ? 35 : 49); age++) {
      const staged = [...enemies.scorePopups]
      if (replace && age === 28) {
        item.state = 6
        Object.assign(player, { x: item.x, y: item.y, xSpeed: 0, ySpeed: 0, yPositionFraction: 0,
          yMoveForce: 0, state: PlayerState.Jumping })
      } else if (replace && age === 29) player.x = 281
      if (!replace && age === 31) enemies['eraseSlot'](1)

      const cue = game.step(0, true)
      assert.equal(cue?.squareOne, replace && age === 28 ? Sfx_EnemySmack : undefined)
      assert.equal(cue?.squareTwo, !replace && age === 37 ? Sfx_Blast : undefined)
      assert.equal(game.score, replace ? 1500 + (age >= 33 ? 200 : 0) : 500 + (age >= 37 ? 500 : 0))
      assert.equal(game.lives, replace ? 3 : 4)
      assert.deepEqual(attempt.enemyScoreSprites, staged)
      assert.equal(attempt.pickupScoreSprite, undefined)
      assert.equal(powerUp.scorePopup, undefined)
      if (age === 27) assert.deepEqual(attempt.uploadedFireworkSprites.map(draw => draw.frame), [3])
      if (age === 28) assert.deepEqual(attempt.uploadedFireworkSprites, [])
      if (!replace && age <= 30) assert.equal(burst.timer, 7)
      const [popup] = enemies.scorePopups
      if (replace && age === 28) {
        assert.deepEqual(popup, { x: item.x - 241, y: item.y - 9, scoreCode: 2 })
        replacedDraw = popup
      }
      const expected = replacedDraw ? { ...replacedDraw, y: replacedDraw.y - (age - 28) }
        : { x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }
      assert.deepEqual(enemies.scorePopups, age < 48 ? [expected] : [])
      if (popup) assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
    }
  }
})

test('a rearmed firework resumes at the alias’s position and awards on the next terminal counter', () => {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf8, 0xae, 0x48, 0xae, 0xff))
  const { attempt, attempt: { enemies, player, blockObjects: { powerUp } } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  powerUp.spawn(200, 128, 'star')
  powerUp.displace()
  for (let slot = 1; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + slot * 16, y: 160 }))
  primeRaisedCastleFlag(attempt)
  attempt.fireworksRemaining = 1
  game.step()
  for (let age = 1; age <= 24; age++) game.step()
  assert.equal(game.score, 500)
  assert.equal(enemies.hasFireworkSlot(5), false)

  enemies['eraseSlot'](1)
  attempt.scrollX = 241
  player.x = 281
  game.step()
  const item = powerUp['item']
  const burst = attempt['fireworks'].get(5)
  assert.ok(item && burst)
  assert.deepEqual(burst, { x: 336, y: 96, frame: 3, timer: 7, drawn: true })
  for (let phase = 29; phase <= 32; phase++) game.step()
  assert.equal(powerUp.sprite, undefined, 'the alias rose without drawing')
  assert.deepEqual(burst, { x: 336, y: 95, frame: 3, timer: 7, drawn: true })

  Object.assign(item, { state: 0x80, xPositionFraction: 0xf0 })
  game.step()
  assert.deepEqual(burst, { x: 337, y: 102, frame: 3, timer: 7, drawn: true })
  const lastAlias = powerUp.sprite
  assert.ok(lastAlias)

  enemies['eraseSlot'](1)
  assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual(attempt.powerUpSprite, { ...lastAlias, x: 96 })
  assert.deepEqual(burst, { x: 337, y: 102, frame: 3, timer: 6, drawn: true })
  assert.deepEqual(attempt['nextFireworkSprites'], [{ x: 96, y: 102, frame: 3, oamOffset: attempt['enemySpriteOffsets'][5] }])
  for (let age = 27; age <= 31; age++) assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
  assert.equal(attempt.powerUpSprite, undefined)
  assert.equal(game.score, 500)
  const final = attempt['nextFireworkSprites'][0]
  assert.equal(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual([burst.frame, burst.timer], [4, 8])
  assert.equal(enemies.hasFireworkSlot(5), false)
  assert.equal(powerUp.occupied, false)
  assert.deepEqual(attempt.uploadedFireworkSprites, [final])
  assert.equal(game.score, 1000)
  assert.equal(game.hudScore, 500)
  game.step()
  assert.deepEqual(attempt.uploadedFireworkSprites, [])
  assert.equal(game.hudScore, 1000)

  attempt.scrollX = 321
  player.x = 361
  assert.equal(game.step()?.squareTwo, Sfx_GrowPowerUp)
  assert.equal(attempt['fireworks'].get(5), burst)
  assert.deepEqual(burst, { x: 337, y: 102, frame: 4, timer: 7, drawn: true })
  const poseFour = attempt['nextFireworkSprites'][0]
  assert.deepEqual(poseFour, { x: 16, y: 102, frame: 4, oamOffset: attempt['enemySpriteOffsets'][5] })
  assert.deepEqual(attempt.uploadedFireworkSprites, [])

  assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual(attempt.uploadedFireworkSprites, [poseFour])
  assert.deepEqual(attempt['nextFireworkSprites'], [])
  assert.deepEqual([burst.frame, burst.timer], [4, 7], 'the second caller holds the burst too')
  enemies['eraseSlot'](1)
  for (let timer = 6; timer >= 1; timer--) {
    assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
    assert.equal(burst.timer, timer)
    assert.equal(attempt['nextFireworkSprites'][0]?.frame, 4)
  }
  const lastPoseFour = attempt['nextFireworkSprites'][0]
  assert.equal(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual([burst.frame, burst.timer], [5, 8])
  assert.deepEqual(attempt.uploadedFireworkSprites, [lastPoseFour])
  assert.deepEqual(attempt['nextFireworkSprites'], [], 'the terminal pass does not draw pose 5')
  assert.equal(enemies.hasFireworkSlot(5), false)
  assert.equal(game.score, 1500)
  assert.equal(game.hudScore, 1000)
  game.step()
  assert.deepEqual(attempt.uploadedFireworkSprites, [])
  assert.equal(game.hudScore, 1500)
})

test('an explicit firework starts at the flag but a cooldown rejection reuses the slot counters at the record position', () => {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf6, 0x96, 0xf6, Goomba, 0x46, 0x96, 0xff))
  const { attempt, attempt: { enemies, player } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  attempt.castleFlagTask = 'waiting'
  attempt.fireworksRemaining = 2
  attempt.scrollX = 241
  player.x = 281
  game.step()
  const walker = enemies['slots'][2]
  assert.ok(walker && typeof walker === 'object' && 'id' in walker && walker.id === Goomba)
  assert.equal(enemies.hasFireworkSlot(1), true)
  assert.equal(attempt.fireworksRemaining, 1)
  assert.equal(enemies['frenzyTimer'], 32)
  assert.deepEqual(attempt['nextFireworkSprites'], [])
  assert.deepEqual(attempt['fireworks'].get(1), { x: 384, y: 64, frame: 0, timer: 8 })

  for (let age = 1; age < 24; age++) game.step()
  assert.equal(game.step()?.squareTwo, Sfx_Blast)
  assert.equal(game.score, 500)
  assert.equal(enemies.hasFireworkSlot(1), false)
  attempt.scrollX = 321
  player.x = 361
  game.step()
  assert.equal(enemies['frenzyTimer'], 7)
  assert.equal(enemies.hasFireworkSlot(1), true)
  assert.equal(attempt.fireworksRemaining, 1, 'rejecting the initializer does not consume the flag count')
  assert.deepEqual(attempt['nextFireworkSprites'], [])
  game.step()
  const rejectedDraw = attempt['nextFireworkSprites'][0]
  assert.deepEqual(rejectedDraw, { x: 255, y: 96, frame: 3, oamOffset: attempt['enemySpriteOffsets'][1] })
  game.step()
  assert.equal(attempt.uploadedFireworkSprites[0], rejectedDraw)
  for (let tick = 3; tick <= 7; tick++) assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
  assert.equal(game.step()?.squareTwo, Sfx_Blast)
  assert.equal(game.score, 1000)
  assert.equal(enemies.hasFireworkSlot(1), false)
})

test('an active firework consumes a shot at its old unmasked box without changing the burst', () => {
  for (const masked of [false, true]) {
    const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf8, 0x80 | Goomba, 0xff))
    const { attempt, attempt: { enemies, player } } = game
    attempt['columnStream'].step(32, false)
    game.step()
    game.step()
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      return game.step()
    }
    attempt.castleFlagTask = 'waiting'
    stepAt(241)
    stepAt(270)
    const box = enemies['savedFireballBoxes'][1]
    assert.ok(box && box.left > 0 && box.left < 248)
    enemies['eraseSlot'](1)
    if (masked) {
      enemies['areaFrenzy'] = FlyCheepCheepFrenzy
      enemies['frenzyTimer'] = 1
      enemies['spawnFrenzyFallback'](1, 270 + 255)
      enemies['areaFrenzy'] = undefined
    }
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    stepAt(270)
    const burst = attempt['fireworks'].get(1)
    assert.ok(burst && enemies.hasFireworkSlot(1))
    assert.equal(burst.timer, 8)

    const camera = 277
    enemies.recordPowerUpRelativeX(0x66)
    assert.equal(enemies.hitByFireball(burst.x, burst.y, camera, camera + 40), false, 'the visible burst is not the old box')
    assert.equal(enemies.hitByFireball(camera + box.left, box.top, camera, camera + 40), !masked)
    assert.equal(enemies.lastEnemyRelativeX, masked ? 0x66 : (burst.x - camera) & 0xff)
    assert.equal(burst.timer, 8)
    assert.equal(game.score, 0)

    for (let age = 1; age < 24; age++) {
      assert.notEqual(stepAt(270)?.squareOne, Sfx_EnemySmack)
      assert.deepEqual([burst.frame, burst.timer], [Math.floor(age / 8), 8 - age % 8])
    }
    assert.equal(stepAt(270)?.squareTwo, Sfx_Blast)
    assert.equal(game.score, 500)
    assert.deepEqual(enemies.scorePopups, [])
    assert.equal(enemies.hitByFireball(270 + box.left, box.top, 270, 310), false)
  }
})
