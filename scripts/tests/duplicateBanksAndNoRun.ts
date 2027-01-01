import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AreaType } from '../../src/areaParser'
import { resolveAreaData } from '../../src/areaPointer'
import { Sfx_Blast, Sfx_BowserFall, Sfx_BowserFlame, Sfx_EnemySmack, Sfx_ExtraLife, Sfx_GrowPowerUp, Sfx_PowerUpGrab } from '../../src/constants/bitmasks'
import { Left_Dir, Right_Dir } from '../../src/constants/gameConstants'
import { BalancePlatform, BBill_CCheep_Frenzy, Bloober, Bowser, BowserFlame, BulletBill_FrenzyVar, BuzzyBeetle, DemotedRedKoopa, DummyEnemy, Fireworks, FirstShortFirebar, FlyCheepCheepFrenzy, Goomba, GreenKoopa, GreenParatroopaFly, GreenParatroopaJump, GreyCheepCheep, HammerBro, Lakitu, LargeLiftUp, LongFirebar, PiranhaPlant, Podoboo, RedCheepCheep, RedParatroopa, RetainerObject, SmallLiftDown, SmallLiftUp, Spiny, Stop_Frenzy } from '../../src/constants/enemyIds'
import { EnemySystem } from '../../src/enemies'
import { FireballSystem } from '../../src/fireballs'
import { FloatingScore } from '../../src/scorePopup'
import { decodeTile } from '../../src/chrDecoder'
import { MarioPlayer, PlayerState } from '../../src/player'
import { GroundPaletteData } from '../../src/constants/palettes'
import { resolvePalettes } from '../../src/paletteModel'
import { evaluateSpriteScanlines, normalEnemyEntries, spritePairEntries } from '../../src/spriteEvaluation'
import { bowserDisguiseBankY, composePlatformTiles, composePowerUpTiles, powerUpOverwritesOam, renderDummyEnemy } from '../../src/spriteRenderer'
import { WorldOneGame } from '../../src/worldOneGame'
import { flatGround, slotFiveBowserFixture, streamedCastleFlagFixture, primeRaisedCastleFlag } from './helpers'

function withReleasedBowserRear(game: WorldOneGame) {
  const { attempt, attempt: { enemies, player } } = game
  const stepAt = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    return game.step()
  }
  for (const x of [624, 640]) assert.ok(enemies.spawnPiranhaPlant({ x, y: 160 }))
  enemies.step(50, 0)
  enemies.step(160, 0)
  enemies.clearPiranhaPlants()
  enemies.step(220, 0)
  const boss = enemies.bowser
  assert.ok(boss && boss.frontSlot === 2 && enemies.longFirebars[0]?.duplicateSlot === 1)
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  enemies.step(160, 0)
  enemies.step(160, 0)
  assert.equal(enemies['slots'][1], undefined)
  assert.ok(enemies.spawnPiranhaPlant({ x: 624, y: 160 }))
  return { boss, stepAt }
}

function plainBowserRearMotionFixture() {
  const data = Uint8Array.of(0x48, 0xad, 0x07, 0x9f, 0x4b, Goomba, 0xff)
  const player = new MarioPlayer(90, 176)
  const enemies = new EnemySystem(data, flatGround(), 0, cue => player.queueSquareOneCue(cue))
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

  // Initialize the next owner before allowing the later Bowser slot to write over it.
  enemies['stepSlots'](2, 290, 0, player, false, true, 40)
  const walker = enemies['slots'][1]
  assert.ok(walker && typeof walker === 'object' && 'id' in walker && walker.id === Goomba)
  Object.assign(walker, { xPositionFraction: 0xc0, yPositionFraction: 0xff, ySpeed: 2, yMoveForce: 48 })
  stepAt(365)
  const copied = enemies['slots'][1]
  assert.ok(copied && typeof copied === 'object' && 'bowser' in copied && copied.bowser === boss)
  assert.deepEqual([copied.x, copied.xSpeed, copied.xPositionFraction, copied.yPositionFraction], [592, -8, 0x40, 0xff])

  boss.bodyControls = 0
  boss.movementSpeed = 2
  copied.frameTimer = 8 // Isolate the integer patrol and self-copy from a vertical jump.
  enemies['stepSlots'](2, 365, 0, player, false, true, 40, undefined, 0, 8)
  assert.deepEqual([copied.x, copied.xSpeed, copied.xPositionFraction], [610, -8, 0x40])
  return { enemies, player, stepAt, boss, copied }
}

function withReleasedFirebarTail(scorePending: boolean, ...records: number[]) {
  const data = Uint8Array.of(0x48, 0x80 | Goomba, 0x69, Goomba, 0xc6, LongFirebar, 0x36, 0x99, ...records, 0xff)
  const cues: number[] = []
  const enemies = new EnemySystem(data, flatGround(), 0, cue => cues.push(cue))
  const offsets = Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8)
  const step = (camera: number) => enemies.step(camera, 0, undefined, false, true, 0, undefined, 0, undefined, offsets, 0xe8)
  step(65)
  step(115)
  enemies['eraseSlot'](0)
  enemies['eraseSlot'](1)
  step(161)
  const [oldBar] = enemies.longFirebars
  assert.ok(oldBar && oldBar.duplicateSlot === 1)
  if (scorePending) assert.equal(enemies.hitByFireball(442, 166, 210, 250), true)
  const pending = oldBar.tail?.scorePopup
  enemies['eraseSlot'](0)
  step(210)
  step(270)
  if (scorePending) assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), offsets[1])
  return { enemies, cues, step, pending }
}

function withInactiveFrenzyDuplicate(retainedId: number, scorePending: boolean, ...records: number[]) {
  const fixture = withReleasedFirebarTail(scorePending, ...records)
  const { enemies, step } = fixture
  if (retainedId === Stop_Frenzy) enemies.queueAreaFrenzy(Stop_Frenzy)
  else {
    enemies['areaFrenzy'] = retainedId
    enemies['frenzyTimer'] = 2
  }
  step(270)
  enemies['areaFrenzy'] = undefined
  return fixture
}

function bowserWithRetainedFirebarLink() {
  const cues: number[] = []
  const squareTwo: number[] = []
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x80 | Goomba, 0x69, Goomba, 0xc6, LongFirebar,
    0x36, 0x80 | Bowser, 0xff), flatGround(), 0, cue => cues.push(cue), undefined, undefined, cue => squareTwo.push(cue))
  const offsets = Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8)
  const step = (camera: number, player?: MarioPlayer, phase?: number) =>
    enemies.step(camera, 0, player, false, true, (player?.x ?? camera) - camera, undefined, 0, phase, offsets, 0xe8)
  step(65)
  step(115)
  enemies['eraseSlot'](0)
  enemies['eraseSlot'](1)
  step(161)
  const [bar] = enemies.longFirebars
  assert.ok(bar && bar.duplicateSlot === 1)
  enemies['eraseSlot'](0)
  step(270)
  const boss = enemies.bowser
  assert.ok(boss)
  assert.deepEqual([boss.frontSlot, boss.rearSlot], [0, 2])
  assert.equal(enemies['slots'][1], bar)
  return { enemies, boss, bar, step, cues, squareTwo }
}

function releasedBowserRearFixture(replacement?: 'separate-bowser' | 'bowser' | 'firebar', star = false) {
  const data = [0x69, 0x86, 0xc6, LongFirebar, 0x36, 0xad]
  if (replacement) data.push(0x77, replacement === 'firebar' ? LongFirebar : Bowser)
  data.push(0xff)
  const enemies = new EnemySystem(Uint8Array.from(data), flatGround())
  const offsets = Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8)
  const step = (camera: number, player?: MarioPlayer) =>
    enemies.step(camera, 0, player, false, true, (player?.x ?? camera) - camera, undefined, 0, 2, offsets, 0xe8)
  step(65)
  assert.ok(enemies.spawnPiranhaPlant({ x: 392, y: 160 }))
  step(115)
  enemies['eraseSlot'](0)
  enemies.spawnJumpspring({ x: 20, y: 160 })
  step(161)
  const [bar] = enemies.longFirebars
  assert.ok(bar && bar.frontSlot === 2 && bar.duplicateSlot === 0)

  enemies['eraseSlot'](2)
  enemies.spawnJumpspring({ x: 20, y: 160 })
  step(270)
  const boss = enemies.bowser
  assert.ok(boss)
  assert.deepEqual([boss.frontSlot, boss.rearSlot], [3, 2])
  Object.assign(boss, { hitPoints: 1, bodyControls: 0x80, movingDirection: Right_Dir })
  if (star) {
    const player = new MarioPlayer(boss.x - 24, boss.y - 14)
    player.startStarInvincibility()
    step(300, player)
  } else step(replacement ? 300 : 330)
  const rear = boss.halves[1]
  const motion = enemies['retiredEnemyMotion'][2]
  assert.ok(motion)
  Object.assign(motion, { xSpeed: 16, ySpeed: -3, yMoveForce: 48, xPositionFraction: 0x40, yPositionFraction: 0xff })
  const pending = star ? rear.scorePopup
    : replacement === 'bowser' || replacement === 'firebar' ? new FloatingScore(244, 104, 2) : undefined
  if (pending) rear.scorePopup = pending
  if (replacement === 'separate-bowser') {
    enemies['eraseSlot'](1)
    enemies.spawnJumpspring({ x: 20, y: 160 })
  }
  enemies['eraseSlot'](3)
  step(330)
  assert.equal(enemies['slots'][0], bar, 'the lower duplicate checks its link before the copied rear releases')
  if (replacement === undefined || replacement === 'separate-bowser') {
    assert.equal(enemies['slots'][2], undefined)
    assert.equal(enemies['unreservedBowserRears'].get(2), rear)
  }
  return { enemies, boss, rear, motion, pending, step }
}

test('Bowser’s nonzero-state draws leave the last collision boxes for no-run replacements unless page two erases them', () => {
  for (const state of ['inverted', 'bridge-fall', 'page-two'] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0x86, 0x99, 0x86, 0x19, 0xff), flatGround())
    enemies.step(50, 0)
    const boss = enemies.bowser
    assert.ok(boss)
    Object.assign(boss, { bodyControls: 0x80, movingDirection: Right_Dir })
    enemies.step(100, 0)
    const boxes = boss.halves.map(half => half.collisionBox)
    assert.ok(boxes.every(Boolean))
    const erased = state === 'page-two'
    Object.assign(boss, { y: erased ? 0x180 : 160, ySpeed: 0, yMoveForce: 0, defeated: state !== 'bridge-fall' })
    if (erased) enemies['retiredDuplicatePageY'] = 0x100
    if (state === 'bridge-fall') {
      boss.bridgeCollapseOffset = 15
      const player = new MarioPlayer(140, 176)
      enemies.stepBridgeCollapse(100, player, 1)
      assert.equal(enemies.hitByFireball(324, 130, 100, 140), true)
      assert.equal(enemies.hitByFireball(324, 162, 100, 140), false)
    } else {
      enemies.step(100, 0)
      assert.equal(enemies.hitByFireball(324, 130, 100, 140), false)
    }
    assert.deepEqual(boss.halves.map(half => half.collisionBox), erased ? [undefined, undefined] : boxes)

    // NoRunCode leaves each saved box in place after taking over the erased flag.
    if (!erased) {
      enemies['eraseSlot'](boss.frontSlot)
      enemies['eraseSlot'](boss.rearSlot)
    }
    enemies.step(340, 0)
    for (const slot of [boss.frontSlot, boss.rearSlot]) {
      const replacement = enemies['slots'][slot]
      assert.ok(typeof replacement === 'object' && 'id' in replacement && replacement.id === 0x19)
    }
    assert.equal(enemies.hitByFireball(564, 130, 340, 380), !erased)
    assert.equal(enemies.hitByFireball(548, 138, 340, 380), !erased)
    assert.equal(enemies.hitByFireball(564, 162, 340, 380), false)
    assert.equal(enemies.hitByFireball(548, 170, 340, 380), false)
  }
})

test('a page-two Bowser front erases its own score but still copies an upright rear before duplicate cleanup', () => {
  for (const rearFirst of [false, true]) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
    if (rearFirst) assert.ok(enemies.spawnPiranhaPlant({ x: 20, y: 160 }))
    enemies.step(50, 0)
    const boss = enemies.bowser
    assert.ok(boss)
    assert.deepEqual([boss.frontSlot, boss.rearSlot], rearFirst ? [1, 0] : [0, 1])
    Object.assign(boss, { defeated: true, movingDirection: Right_Dir, y: 0x180, ySpeed: 0, yMoveForce: 0 })
    const pendingFront = boss.halves[0].scorePopup = new FloatingScore(220, 125, 2)
    for (let i = 0; i < 5; i++) pendingFront.step()
    const pendingRear = boss.halves[1].scorePopup = new FloatingScore(204, 136, 2)
    const offsets = Uint8Array.of(0x30, 0x48)
    enemies.step(100, 0, undefined, false, true, 0, undefined, 0, 2, offsets, 0xe8)

    assert.equal(enemies.bowser, undefined)
    assert.equal(boss.halves[0].scorePopup, undefined)
    assert.equal(enemies['retiredEnemyMotion'][boss.frontSlot]?.y, 0x180)
    const base = offsets[boss.frontSlot]
    assert.ok([0, 4, 8, 12, 16, 20].every(delta =>
      enemies.linkedTileOwners.has(base + delta) && enemies.linkedTileOwners.get(base + delta) === undefined))
    assert.deepEqual(enemies.sprites, [{ x: 204, y: 136, flipH: false, bowserPose: 'rear' }])
    assert.deepEqual(enemies.scorePopups, [{ x: 204, y: 127, scoreCode: 2 }])
    assert.equal(enemies.score, 0, 'the front is erased before its score credit pass')
    assert.equal(enemies['slots'][boss.rearSlot], rearFirst ? boss : undefined)
    assert.equal(enemies.hitByFireball(304, 138, 100, 140), rearFirst, 'the saved box requires the surviving flag')
    for (let i = 0; i < 5; i++) enemies.step(100, 0)
    assert.equal(enemies['slots'][boss.rearSlot], undefined)
    assert.equal(enemies['unreservedBowserRears'].get(boss.rearSlot)?.scorePopup, pendingRear)
    assert.equal(enemies.score, 200)
  }
})

test('a bridge-falling Bowser front erased on page two copies normal state before the next collapse pass', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
  enemies.step(50, 0)
  const boss = enemies.bowser
  assert.ok(boss)
  Object.assign(boss, { bridgeCollapseOffset: 15, movingDirection: Right_Dir, y: 0x180, ySpeed: 0, yMoveForce: 0 })
  const player = new MarioPlayer(140, 176)
  assert.equal(enemies.stepBridgeCollapse(100, player, 1), undefined)
  assert.equal(enemies.bowser, undefined)
  assert.deepEqual(boss.halves[1].collisionBox, { left: 304, top: 138, right: 320, bottom: 157 })
  assert.equal(enemies.stepBridgeCollapse(100, player, 2), 'finished')
})

test('a disguised Bowser front retires without canceling an ordinary duplicate score in either slot order', () => {
  for (const rearFirst of [false, true]) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
    if (rearFirst) assert.ok(enemies.spawnPiranhaPlant({ x: 20, y: 160 }))
    enemies.step(50, 0)
    enemies.step(100, 0)
    const boss = enemies.bowser
    assert.ok(boss)
    assert.deepEqual([boss.frontSlot, boss.rearSlot], rearFirst ? [1, 0] : [0, 1])
    for (let i = 0; i < 5; i++) assert.equal(enemies.hitByFireball(296, 138, 100, 140), true)
    assert.equal(boss.disguise, Goomba)
    const pending = boss.halves[1].scorePopup
    assert.ok(pending)
    boss.y = 0x100
    enemies.step(100, 0)
    assert.equal(enemies.bowser, undefined)
    assert.equal(enemies['slots'][boss.rearSlot], rearFirst ? boss : undefined)
    assert.equal(enemies.hitByFireball(296, 138, 100, 140), rearFirst, 'only a duplicate still holding its flag can catch a shot')
    assert.equal(enemies.scorePopups[0]?.scoreCode, 9)
    enemies.step(100, 0)
    assert.equal(enemies['slots'][boss.rearSlot], undefined)
    assert.equal(enemies['unreservedBowserRears'].get(boss.rearSlot)?.scorePopup, pending)
    for (let i = 0; i < 4; i++) enemies.step(100, 0)
    assert.equal(enemies.score, 5000)
  }
})

test('a rejected $17 fallback moves a released Bowser score to the alternate pair on its award tick', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x80 | Bowser, 0xff), flatGround())
  const offsets = Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8)
  const step = (camera: number) => enemies.step(camera, 0, undefined, false, true, 0, undefined, 0, undefined, offsets, 0xe8)
  step(50)
  step(100)
  const boss = enemies.bowser
  assert.ok(boss && boss.rearSlot === 1)
  enemies['eraseSlot'](0)
  boss.hitPoints = 1
  assert.equal(enemies.hitByFireball(296, 138, 100, 140), true)
  assert.equal(boss.halves[1].disguise, Goomba)
  const pending = boss.halves[1].scorePopup
  assert.ok(pending)
  for (let i = 0; i < 5; i++) step(100)
  const [before] = enemies.scorePopups
  assert.equal(enemies.scorePopupOamOffset(before), offsets[1])
  assert.equal(enemies.score, 0)

  enemies['areaFrenzy'] = BBill_CCheep_Frenzy
  enemies['frenzyTimer'] = 2
  step(100)
  const [after] = enemies.scorePopups
  assert.equal(enemies['slots'][1], undefined)
  assert.equal(enemies['unreservedBowserRears'].get(1)?.scorePopup, pending)
  assert.deepEqual(after, { ...before, y: before.y - 1 })
  assert.equal(enemies.scorePopupOamOffset(after), 0xe8)
  assert.equal(enemies.linkedTileOwners.has(offsets[1]), false)
  assert.equal(enemies.score, 5000)
  enemies['areaFrenzy'] = undefined
  step(100)
  assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), 0xe8)
  assert.equal(enemies.score, 5000)
})

test('an ordinary rear keeps its copied Bowser ID and saved box when a walker takes its link', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xc6, Goomba, 0xff), flatGround())
  const offsets = Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8)
  const step = (camera: number) => enemies.step(camera, 0, undefined, false, true, 0, undefined, 0, undefined, offsets, 0xe8)
  step(50)
  step(100)
  const boss = enemies.bowser
  assert.ok(boss && boss.rearSlot === 1)
  const rearMotion = enemies['retiredEnemyMotion'][boss.rearSlot]
  assert.ok(rearMotion)
  Object.assign(rearMotion, { xSpeed: 16, ySpeed: -3, yMoveForce: 48, xPositionFraction: 0x40, yPositionFraction: 0xff })
  for (let i = 0; i < 5; i++) assert.equal(enemies.hitByFireball(296, 138, 100, 140), true)
  assert.deepEqual([rearMotion.xSpeed, rearMotion.ySpeed, rearMotion.yMoveForce], [16, -3, 48],
    'the normally linked hit changes the front, not the struck slot')
  enemies['eraseSlot'](0)
  step(161)
  const walker = enemies['slots'][0]
  assert.ok(walker && typeof walker === 'object' && 'id' in walker && 'state' in walker && walker.id === Goomba)
  assert.equal(enemies['slots'][1], boss)
  assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), 0xe8)

  // Reproduce the shared HP reaching one again to exercise the copied-ID defeat branch.
  boss.hitPoints = 1
  assert.equal(enemies.hitByFireball(357, 138, 161, 201), true)
  assert.equal(enemies.hitByFireball(357, 138, 161, 201), false)
  assert.equal(walker.state, 'walking')
  assert.equal(boss.hitPoints, 0)
  assert.equal(boss.halves[1].disguise, Goomba)
  assert.deepEqual([rearMotion.xSpeed, rearMotion.ySpeed, rearMotion.yMoveForce, rearMotion.xPositionFraction, rearMotion.yPositionFraction],
    [0, -2, 0, 0x40, 0xff])
  step(161)
  assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), offsets[1])
  assert.equal(enemies.sprites.some(sprite => sprite.bowserPose?.startsWith('rear')), false)
  assert.equal(enemies['slots'][1], boss)
})

test('a replacement walker inherits the released Bowser score and can overwrite it on its credit tick', () => {
  for (const replaceAward of [false, true]) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xc6, 0x19, 0xc6, Goomba, 0xff), flatGround())
    const offsets = Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8)
    const step = (camera: number) => enemies.step(camera, 0, undefined, false, true, 0, undefined, 0, undefined, offsets, 0xe8)
    step(50)
    step(100)
    const boss = enemies.bowser
    assert.ok(boss && boss.rearSlot === 1)
    for (let i = 0; i < 5; i++) assert.equal(enemies.hitByFireball(296, 138, 100, 140), true)
    const pending = boss.halves[1].scorePopup
    assert.ok(pending)
    boss.y = 0x100
    step(100)
    assert.equal(enemies['slots'][1], undefined)
    assert.deepEqual(enemies.scorePopups, [{ x: 204, y: 127, scoreCode: 9 }])

    step(161)
    const walker = enemies['slots'][1]
    assert.ok(walker && typeof walker === 'object' && 'id' in walker && 'scorePopup' in walker && walker.id === Goomba)
    assert.equal(walker.scorePopup, pending)
    assert.deepEqual(enemies.scorePopups, [{ x: 204, y: 126, scoreCode: 9 }])
    assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), 0xe8)
    for (let i = 0; i < 3; i++) step(210)
    assert.equal(enemies.score, 0)

    if (replaceAward) assert.equal(enemies.hitByFireball(448, 120, 210, 250), true)
    step(210)
    assert.equal(enemies.score, replaceAward ? 0 : 5000)
    assert.equal(enemies.scorePopups[0]?.scoreCode, replaceAward ? 1 : 9)
    assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), replaceAward ? offsets[1] : 0xe8)
    for (let i = 0; i < 5; i++) step(210)
    assert.equal(enemies.score, replaceAward ? 100 : 5000)
  }
})

test('a rejected Lakitu erases the released rear score without consuming its stream record', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xc6, Lakitu, 0xff), flatGround())
  enemies.step(50, 0)
  enemies.step(100, 0)
  const boss = enemies.bowser
  assert.ok(boss && boss.rearSlot === 1)
  for (let i = 0; i < 5; i++) assert.equal(enemies.hitByFireball(296, 138, 100, 140), true)
  boss.y = 0x100
  enemies.step(100, 0)
  assert.equal(enemies.scorePopups[0]?.scoreCode, 9)

  enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
  enemies.step(161, 0)
  assert.equal(enemies['slots'][1], undefined)
  assert.deepEqual(enemies.scorePopups, [])
  assert.deepEqual(enemies.lakitus, [])
  enemies.queueAreaFrenzy(Stop_Frenzy)
  enemies.step(161, 0)
  assert.equal(enemies.lakitus[0]?.x, 448, 'retry uses the waiting record')
  for (let i = 0; i < 5; i++) enemies.step(161, 0)
  assert.equal(enemies.score, 0)
})

test('a plant or swimming fish inherits a released score in its own first sprite pair', () => {
  for (const id of [PiranhaPlant, GreyCheepCheep, RedCheepCheep]) {
    const isPlant = id === PiranhaPlant
    const data = Uint8Array.of(0x48, 0xad, 0xc6, 0x19, ...(isPlant ? [] : [0xc6, id]), 0xff)
    const enemies = new EnemySystem(data, flatGround(), 0, undefined, isPlant ? AreaType.Ground : AreaType.Water)
    const offsets = Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8)
    const step = (camera: number) => enemies.step(camera, 0, undefined, false, true, 0, undefined, 0, undefined, offsets, 0xe8)
    step(50)
    step(100)
    const boss = enemies.bowser
    assert.ok(boss && boss.rearSlot === 1)
    for (let i = 0; i < 5; i++) assert.equal(enemies.hitByFireball(296, 138, 100, 140), true)
    const pending = boss.halves[1].scorePopup
    assert.ok(pending)
    boss.y = 0x100
    step(100)
    assert.equal(enemies['slots'][1], undefined)
    assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), 0xe8)

    step(161)
    if (isPlant) {
      assert.equal(enemies['slots'][1], undefined)
      assert.ok(enemies.spawnPiranhaPlant({ x: 448, y: 160 }))
      const [plant] = enemies.pipePlants
      Object.assign(plant, { frameTimer: 0x40 })
    }
    const owner = isPlant ? enemies.pipePlants[0] : enemies.swimmingCheepCheeps[0]
    assert.ok(owner && enemies['slots'][1] === owner)
    assert.equal(owner.scorePopup, pending)
    if (!isPlant) {
      const [first] = enemies.scorePopups
      assert.equal(enemies.sprites.length, 0, 'initialization writes only the score')
      assert.deepEqual([first.x, first.y, enemies.scorePopupOamOffset(first)], [204, 126, offsets[1]])
    }

    step(210)
    const [staged] = enemies.scorePopups
    assert.deepEqual([staged.x, staged.y, staged.scoreCode], [204, 125, 9])
    assert.equal(enemies.scorePopupOamOffset(staged), offsets[1])
    assert.equal(enemies.linkedTileOwners.get(offsets[1]), staged)
    assert.equal(enemies.linkedTileOwners.get(offsets[1] + 4), staged)
    if (isPlant) {
      assert.deepEqual(enemies.sprites, [], 'a lowered plant skips its body writes')
      assert.deepEqual([...enemies.linkedTileOwners.keys()], [offsets[1], offsets[1] + 4])
    } else {
      const [body] = enemies.sprites
      assert.ok(body.fishFrame !== undefined)
      assert.deepEqual([8, 12, 16, 20].map(offset => enemies.linkedTileOwners.get(offsets[1] + offset)), Array(4).fill(body))
    }
    for (let i = 0; i < 2; i++) step(210)
    assert.equal(enemies.score, 0)
    step(210)
    assert.equal(enemies.score, 5000)
  }
})

test('a front-bank fireball defeat routes the score and frees the revealed bank only when it replaces the first pair', () => {
  for (const [world, [identity, scoreBank, bankY]] of ([
    [Goomba, 0xd0, 130], [GreenKoopa, 0xd0, 128], [BuzzyBeetle, 0xd0, 129], [Spiny, 0xd0, 128],
    [Lakitu, 0xa0, 128], [Bloober, 0xd0, 131], [HammerBro, 0xa0, 128], [undefined, 0xa0, undefined],
  ] as const).entries()) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround(), world)
    enemies.step(50, 0)
    enemies.step(100, 0)
    for (let i = 0; i < 5; i++) assert.equal(enemies.hitByFireball(320, 122, 100, 300), true)
    enemies.step(100, 0, undefined, false, true, 0, undefined, 0, undefined, Uint8Array.of(0xd0, 0xe8), 0xa0)
    assert.equal(enemies.spriteOamOffset(enemies.sprites[0]), 0xd0)
    assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), scoreBank)
    if (identity === undefined) {
      assert.deepEqual(enemies.sprites.map(s => [s.bowserPose, s.y, s.flipV]), [['front', 126, true], ['rear', 118, true]])
      assert.equal(enemies.hitByFireball(304, 130, 100, 300), false)
    } else {
      assert.deepEqual(enemies.sprites, [{ x: 220, y: 128, flipH: true, bowserDisguise: identity }])
      const [body] = enemies.sprites
      const [score] = enemies.scorePopups
      const y = bowserDisguiseBankY(body.y, identity)
      assert.equal(y, bankY)
      const crowd = [0x30, 0x48, 0x60].flatMap((offset, i) =>
        normalEnemyEntries(offset, 64 + i * 32, y, []))
      const disguise = normalEnemyEntries(0xd0, body.x, y, [scoreBank], body.y)
      const later = spritePairEntries(0xe8, y)
      const admitted = evaluateSpriteScanlines([...crowd, ...disguise, ...spritePairEntries(scoreBank, score.y), ...later])
      assert.deepEqual(Array.from(admitted.subarray(0xe8 >> 2, 0xf0 >> 2)), scoreBank === 0xd0 ? [0xff, 0xff] : [0, 0])
    }
  }
})

test('a long firebar reserves a duplicate slot without running a second rotation', () => {
  for (const occupied of [0, 4]) {
    const enemies = new EnemySystem(Uint8Array.of(0x46, 0x9f, 0xff), flatGround())
    for (let i = 0; i < occupied; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 360 + i * 20, y: 160 }), true)
    enemies.step(50, 0)
    const [bar] = enemies.longFirebars
    assert.deepEqual([enemies.longFirebars.length, bar.frontSlot, bar.duplicateSlot], [1, occupied, occupied + 1])
    for (let i = occupied + 2; i < 5; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 400 + i * 20, y: 160 }), true)
    assert.equal(enemies.spawnPiranhaPlant({ x: 500, y: 160 }), false)
    enemies.step(124, 0)
    assert.equal(bar.spinState, 0x28)
    assert.equal(enemies.sprites.filter(sprite => sprite.firebar).length, 1)
    enemies.step(397, 0)
    assert.deepEqual(enemies.longFirebars, [])
    assert.equal(enemies['slots'][occupied + 1], undefined)
  }
})

test('a second long firebar retargets later tail writes without changing an already-staged bank', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x46, 0x9f, 0x87, 0x1f, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  const stepAt = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step()
  }
  stepAt(50)
  assert.equal(enemies.longFirebars.length, 1)
  stepAt(90)
  const [first, second] = enemies.longFirebars
  assert.deepEqual([first.frontSlot, first.duplicateSlot, second.frontSlot, second.duplicateSlot], [0, 1, 2, 3])
  const staged = enemies.sprites[0]
  assert.ok(staged.firebar)
  const offsets = Array.from(attempt['enemySpriteOffsets'])
  assert.equal(staged.firebar.segments[5].oamOffset, offsets[1])

  second.spinState = 0x0700
  stepAt(156)
  assert.equal(attempt.enemySprites[0], staged)
  assert.equal(staged.firebar.segments[5].oamOffset, offsets[1])
  const bars = enemies.sprites.flatMap(draw => draw.firebar ? [draw.firebar] : [])
  assert.equal(bars.length, 2)
  const bank = attempt['enemySpriteOffsets'][3]
  for (const bar of bars) {
    assert.deepEqual(bar.segments.slice(5).map(({ oamOffset }) => oamOffset), [0, 4, 8, 12, 16, 20].map(n => bank + n))
  }
  assert.notEqual(bars[0].pivotOamOffset, bars[1].pivotOamOffset)
  assert.ok(bars[0].segments.slice(5).every(part => part.y < 240))
  assert.ok(bars[1].segments.slice(5).every(part => part.y === 0xf8))
})

test('Bowser and a long firebar share the latest duplicate bank without moving either reservation', () => {
  const base = resolveAreaData(0, 0)
  for (const bowserFirst of [false, true]) {
    const first = bowserFirst ? Bowser : LongFirebar
    const second = bowserFirst ? LongFirebar : Bowser
    const game = new WorldOneGame({
      ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x46, 0x80 | first, 0x88, second, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    stepAt(50)
    stepAt(90)
    const boss = enemies.bowser
    const [bar] = enemies.longFirebars
    assert.ok(boss && bar)
    const outgoingBank = attempt['enemySpriteOffsets'][1]
    const outgoingOwner = enemies.linkedTileOwners.get(outgoingBank)
    assert.ok(outgoingOwner)
    assert.equal(Boolean(outgoingOwner.bowserPose), bowserFirst)

    stepAt(156)
    assert.equal(attempt.linkedTileOwners.get(outgoingBank), outgoingOwner)
    const sharedBank = attempt['enemySpriteOffsets'][3]
    const rear = enemies.sprites.find(draw => draw.bowserPose?.startsWith('rear'))
    const barDraw = enemies.sprites.find(draw => draw.firebar)
    assert.ok(rear && barDraw?.firebar)
    assert.equal(enemies.spriteOamOffset(rear), sharedBank)
    assert.equal(barDraw.firebar.segments[5].oamOffset, sharedBank)
    const lastWriter = bowserFirst ? barDraw : rear
    for (let offset = 0; offset < 24; offset += 4) {
      assert.equal(enemies.linkedTileOwners.get(sharedBank + offset), lastWriter)
    }
    assert.equal(enemies['slots'][boss.rearSlot], boss)
    assert.ok(bar.duplicateSlot !== undefined)
    assert.equal(enemies['slots'][bar.duplicateSlot], bar)
    stepAt(156)
    assert.equal(attempt.linkedTileOwners.get(sharedBank), lastWriter)
  }
})

test('Bowser keeps the reused rear bank on its last X page without giving the empty slot a fireball target', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x48, 0x80 | Bowser, 0x87, LongFirebar, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  const stepAt = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step()
  }
  stepAt(50)
  stepAt(90)
  const boss = enemies.bowser
  const [bar] = enemies.longFirebars
  assert.ok(boss && bar?.duplicateSlot !== undefined)
  const slot = bar.duplicateSlot
  boss.movingDirection = Left_Dir
  player.growFromMushroom()
  stepAt(0)
  assert.equal(enemies.longFirebars.length, 0)
  assert.equal(enemies['slots'][slot], undefined)
  assert.equal(enemies.spawnPiranhaPlant({ x: 624, y: 160 }), true)
  assert.equal(enemies.spawnPiranhaPlant({ x: 640, y: 160 }), true)
  assert.equal(enemies['slots'][slot], enemies.pipePlants.find(plant => plant.x === 640))
  stepAt(160)
  assert.equal(enemies.sprites.some(sprite => sprite.bowserPose?.startsWith('rear')), false)

  enemies['eraseSlot'](slot)
  enemies.clearPiranhaPlants()
  assert.equal(enemies['slots'][slot], undefined)
  const rearX = 0x200 | ((boss.x + 16) & 0xff)
  stepAt(360)
  const rear = enemies.sprites.find(sprite => sprite.bowserPose?.startsWith('rear'))
  const bank = attempt['enemySpriteOffsets'][slot]
  assert.ok(rear)
  assert.equal(rear.x, rearX - 360)
  assert.equal(enemies.spriteOamOffset(rear), bank)
  assert.ok([0, 4, 8, 12, 16, 20].every(offset => enemies.linkedTileOwners.get(bank + offset) === rear))
  assert.equal(enemies.hitByFireball(rearX, rear.y + 2, attempt.scrollX, player.x), false)
  assert.equal(boss.hitPoints, 5)
  stepAt(160)
  assert.ok(attempt.enemySprites.includes(rear))
  assert.equal(attempt.linkedTileOwners.get(bank), rear)
  assert.equal(enemies.sprites.some(sprite => sprite.bowserPose?.startsWith('rear')), false)

  assert.equal(enemies.spawnPiranhaPlant({ x: 352, y: 160 }), true)
  assert.equal(enemies.spawnPiranhaPlant({ x: 368, y: 160 }), true)
  stepAt(160)
  const pageOneRear = enemies.sprites.find(sprite => sprite.bowserPose?.startsWith('rear'))
  assert.equal(pageOneRear?.x, 0x100 + ((boss.x + 16) & 0xff) - 160)
})

test('Bowser copies only low Y into a reused rear bank and retains its vertical page even after erase', () => {
  for (const oldY of [-0x80, 0x180]) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0x07, 0x9f, 0xff), flatGround())
    const player = new MarioPlayer(90, 176)
    const offsets = Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8)
    const step = (camera: number, phase: number, limit = 6) =>
      enemies['stepSlots'](limit, camera, 0, player, false, true, player.x - camera, undefined, 0, phase, offsets)
    step(50, 1)
    step(220, 2)
    const boss = enemies.bowser
    const [bar] = enemies.longFirebars
    assert.ok(boss && bar?.duplicateSlot === 3)
    const slot = bar.duplicateSlot
    boss.bodyControls |= 0x80
    boss.movingDirection = Left_Dir
    step(160, 3)
    assert.equal(enemies['slots'][slot], undefined)
    for (let i = 0; i < slot; i++) {
      if (enemies['slots'][i] === undefined) assert.ok(enemies.spawnPiranhaPlant({ x: 700 + 16 * i, y: 160 }))
    }
    assert.ok(enemies.spawnPiranhaPlant({ x: 592, y: oldY }))
    assert.equal(enemies['slots'][slot], enemies.pipePlants.find(plant => plant.x === 592))
    Object.assign(player, { x: 592, y: 118 })
    player.startStarInvincibility()

    // Isolate the first copy onto the live occupant before its own dispatch.
    step(420, 4, 1)
    if (oldY < 0) {
      const copied = enemies['slots'][slot]
      assert.ok(typeof copied === 'object' && 'bowser' in copied && copied.bowser === boss)
      assert.equal(copied.y, -120)
      assert.equal(enemies.hitByFireball(592, 138, 420, player.x), false)
      enemies['eraseSlot'](slot)
    } else {
      assert.equal(enemies['slots'][slot], undefined, 'the page-two draw erases the newly copied occupant')
    }
    step(420, 6)
    assert.equal(enemies['retiredEnemyMotion'][slot]?.y, oldY + 8)
    assert.equal(enemies.sprites.some(sprite => sprite.bowserPose?.startsWith('rear')), false)
    assert.deepEqual(enemies.scorePopups, [])
    assert.ok([0, 4, 8, 12, 16, 20].every(delta =>
      enemies.linkedTileOwners.has(offsets[slot] + delta) && enemies.linkedTileOwners.get(offsets[slot] + delta) === undefined))

    // A later in-range record writes page 1; the low-byte addition still has no carry.
    enemies['saveStreamPosition'](slot, 592, 160)
    boss.y = 0xf8
    step(420, 7)
    const rear = enemies.sprites.find(sprite => sprite.bowserPose?.startsWith('rear'))
    assert.deepEqual([rear?.x, rear?.y], [172, 0])
    assert.equal(enemies['retiredEnemyMotion'][slot]?.y, 0)
  }
})

test('a page-two Bowser rear clears its high-bit reservation and unpaid score before the later slot runs', () => {
  for (const page of [2, 3]) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0x07, 0x9f, 0xff), flatGround())
    const player = new MarioPlayer(90, 176)
    const step = (camera: number, phase: number) =>
      enemies.step(camera, 0, player, false, true, player.x - camera, undefined, 0, phase)
    step(50, 1)
    step(220, 2)
    const boss = enemies.bowser
    const [bar] = enemies.longFirebars
    const slot = bar?.duplicateSlot
    assert.ok(boss && slot === 3 && enemies['slots'][slot] === bar)
    boss.bodyControls |= 0x80
    boss.movingDirection = Left_Dir
    player.x = 460
    step(420, 5)
    boss.hitPoints = 1
    assert.equal(enemies.hitByFireball(592, 138, 420, player.x), true)
    assert.ok(bar.bowserRear?.scorePopup)
    enemies['retiredDuplicatePageY'] = (page - 1) << 8
    enemies['frenzyTimer'] = 3
    enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
    step(420, 7)

    assert.equal(enemies.bowser, boss)
    assert.equal(enemies.longFirebars[0], bar, 'only the rear slot is affected')
    assert.equal(enemies.sprites.some(sprite => sprite.bowserPose?.startsWith('rear')), false)
    if (page === 2) {
      const [fish] = enemies.flyingCheepCheeps
      assert.ok(fish && enemies['slots'][slot] === fish, 'the later slot can spawn on the clear tick')
      assert.deepEqual([fish.x, fish.y, fish.ySpeed, fish.yMoveForce], [592, 0x190, -2, 0])
      assert.deepEqual(enemies.scorePopups, [])
    } else {
      assert.equal(enemies['slots'][slot], bar, 'a different hidden page does not clear the flag')
      assert.equal(enemies.scorePopups[0]?.scoreCode, 9)
    }
    for (let i = 0; i < 5; i++) step(420, 8 + i)
    assert.equal(enemies.score, page === 2 ? 0 : 5000)
  }
})

test('Bowser copies only low X into an inactive stopped slot and keeps that page on later draws', () => {
  for (const queued of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x48, 0xad, 0x87, LongFirebar, ...(queued ? [] : [0x36, 0x80 | Stop_Frenzy]), 0xff),
    })
    const { attempt, attempt: { enemies, player } } = game
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    const rearDraw = () => enemies.sprites.find(sprite => sprite.bowserPose?.startsWith('rear'))
    stepAt(50)
    stepAt(90)
    const boss = enemies.bowser
    const [bar] = enemies.longFirebars
    assert.ok(boss && bar?.duplicateSlot === 3)
    player.growFromMushroom()
    stepAt(0)
    assert.equal(enemies['slots'][3], undefined)
    assert.deepEqual(enemies.longFirebars, [])

    // The left-facing add wraps from $f8 to $08 without carrying into the rear's page.
    boss.x = 0x1f8
    boss.movingDirection = Left_Dir
    if (queued) {
      assert.ok(enemies.spawnPiranhaPlant({ x: 640, y: 160 }))
      enemies.queueAreaFrenzy(Stop_Frenzy)
    }
    stepAt(270)
    const oldRear = rearDraw()
    assert.equal(oldRear?.x, 0x108 - 270, 'the earlier Bowser pass drew before the stop')
    const stopped = enemies['inactiveFrenzySlots'].get(3)
    assert.ok(stopped)
    assert.equal(stopped.x >> 8, queued ? 1 : 2)
    assert.equal(enemies['slots'][3], undefined)

    const camera = queued ? 200 : 360
    const expectedX = queued ? 0x108 : 0x208
    stepAt(camera)
    const copied = rearDraw()
    const bank = attempt['enemySpriteOffsets'][3]
    assert.ok(copied && copied.x === expectedX - camera)
    assert.ok(oldRear && attempt.enemySprites.includes(oldRear))
    assert.equal(enemies.linkedTileOwners.get(bank), copied)
    assert.equal(enemies['slots'][3], undefined, 'the copy does not restore the active flag')
    assert.equal(enemies['inactiveFrenzySlots'].has(3), false)
    assert.equal(enemies.hitByFireball(expectedX + 4, copied.y + 2, camera, player.x), false)
    assert.equal(boss.hitPoints, 5)
    stepAt(camera)
    assert.ok(attempt.enemySprites.includes(copied))
    assert.equal(attempt.linkedTileOwners.get(bank), copied)
    assert.equal(rearDraw()?.x, expectedX - camera, 'the page survives replacement of the inactive ID')
  }
})

test('a stopped slot five keeps the pending pickup award for the next Bowser copy', () => {
  for (const [queued, kind, erase] of [[true, 'star', false], [false, 'extraLife', false],
    [true, 'extraLife', true]] as const) {
    const fixture = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x48, 0x80 | Bowser, ...(queued ? [] : [0x88, Stop_Frenzy]), 0xff),
    })
    const { game, attempt, enemies, blockObjects, boss, stepAt } = slotFiveBowserFixture(fixture)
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
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    if (queued) enemies.queueAreaFrenzy(Stop_Frenzy)

    for (let age = 1; age <= 6; age++) {
      const stagedPickup = powerUp.scorePopup
      const [staged] = enemies.scorePopups
      if (queued && !erase && age === 3) boss.disguise = undefined
      if (erase && age === 5) enemies['eraseSlot'](5)
      const cue = stepAt(124)
      const credited = !erase && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.equal(attempt.pickupScoreSprite, age === 1 || !queued ? stagedPickup : undefined)
      assert.deepEqual(attempt.enemyScoreSprites, staged ? [staged] : [])
      assert.equal(enemies['slots'][5], undefined)

      const stopped = enemies['inactiveFrenzySlots'].get(5)
      const rear = enemies['unreservedBowserRears'].get(5)
      if (!queued) {
        assert.equal(enemies['stream']['offset'], 2, 'slot five cannot load an explicit $18')
        assert.equal(stopped, undefined)
        assert.equal(rear, undefined)
        assert.equal(powerUp['popup'], pending)
        assert.deepEqual(powerUp.scorePopup, {
          x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode,
          oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot],
        })
        assert.deepEqual(enemies.scorePopups, [])
        continue
      }
      assert.equal(powerUp.scorePopup, undefined)
      if (erase && age >= 5) {
        assert.equal(stopped, undefined)
        assert.equal(rear, undefined)
        assert.deepEqual(enemies.scorePopups, [])
      } else {
        if (erase || age < 3) {
          assert.equal(stopped?.id, Stop_Frenzy)
          assert.equal(stopped?.scorePopup, pending)
          assert.equal(rear, undefined)
        } else {
          assert.equal(stopped, undefined)
          assert.equal(rear?.bowser, boss)
          assert.equal(rear?.scorePopup, pending)
        }
        const [popup] = enemies.scorePopups
        assert.deepEqual(enemies.scorePopups, [{ x: pickup.x, y: pickup.y - age, scoreCode: pickup.scoreCode }])
        assert.equal(enemies.scorePopupOamOffset(popup), attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot])
      }
    }
  }
})

test('a block item takes over a stopped slot-five pickup award and erases it on retirement', () => {
  for (const [kind, retire] of [['star', false], ['extraLife', false], ['extraLife', true]] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
    })
    const { attempt, attempt: { enemies, player, blockObjects } } = game
    const { powerUp } = blockObjects
    attempt.scrollX = 160
    player.x = 200
    for (let slot = 0; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 512 + slot * 16, y: 160 }))
    powerUp.spawn(208, 192, kind)
    const original = powerUp['item']
    assert.ok(original)
    original.state = 0x80
    game['frameCounter'] = 1
    assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
    const pending = powerUp['popup']
    assert.ok(pending)
    enemies.queueAreaFrenzy(Stop_Frenzy)
    game.step()
    const [stoppedDraw] = enemies.scorePopups
    assert.ok(stoppedDraw)
    assert.equal(enemies['inactiveFrenzySlots'].get(5)?.scorePopup, pending)

    assert.equal(blockObjects.tryHit(18, 6, 0x57), 'bumped')
    const replacement = powerUp['item']
    assert.ok(replacement)
    assert.deepEqual([replacement.kind, replacement.x, replacement.y, replacement.state], ['star', 288, 120, 1])
    assert.equal(powerUp['popup'], pending)
    assert.equal(enemies['inactiveFrenzySlots'].has(5), false)
    assert.equal(game.step()?.squareTwo, Sfx_GrowPowerUp)
    assert.deepEqual(attempt.enemyScoreSprites, [stoppedDraw])
    assert.equal(attempt.pickupScoreSprite, undefined)

    for (let age = 3; age <= 6; age++) {
      const staged = powerUp.scorePopup
      if (retire && age === 5) {
        replacement.state = 0x80
        attempt.scrollX = 364
        player.x = 404
      }
      const cue = game.step()
      const credited = !retire && age >= 5
      assert.deepEqual([game.score, game.lives], [credited && kind === 'star' ? 1000 : 0, credited && kind === 'extraLife' ? 4 : 3])
      assert.equal(cue?.squareTwo, credited && kind === 'extraLife' && age === 5 ? Sfx_ExtraLife : undefined)
      assert.equal(attempt.pickupScoreSprite, staged)
      assert.deepEqual(attempt.enemyScoreSprites, [])
      assert.deepEqual(enemies.scorePopups, [])
      assert.equal(powerUp.sprite === undefined, !(retire && age === 5))
      if (retire && age >= 5) {
        assert.equal(powerUp.occupied, false)
        assert.equal(powerUp.scorePopup, undefined)
      } else {
        assert.equal(powerUp['item'], replacement)
        assert.deepEqual(powerUp.scorePopup, { ...stoppedDraw, y: stoppedDraw.y + 1 - age,
          oamOffset: attempt['blockSpriteOffsets'][blockObjects.alternateOamSlot] })
      }
    }
  }
})

test('an unspawned stream candidate changes the X page of Bowser’s empty rear bank', () => {
  for (const beyondLookahead of [true, false]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x48, 0xad, 0x87, LongFirebar, 0x36, 0x86, 0x46, 0x86, 0xff),
    })
    const { attempt, attempt: { enemies, player } } = game
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    const rearDraw = () => enemies.sprites.find(sprite => sprite.bowserPose?.startsWith('rear'))
    stepAt(50)
    stepAt(90)
    const boss = enemies.bowser
    assert.ok(boss && enemies.longFirebars[0]?.duplicateSlot === 3)
    player.growFromMushroom()
    stepAt(0)
    assert.equal(enemies['slots'][3], undefined)
    assert.ok(enemies.spawnPiranhaPlant({ x: 640, y: 160 }), 'occupy slot 2 so slot 3 reads the candidate first')
    Object.assign(boss, { x: 0x1f8, movingDirection: Left_Dir })

    stepAt(beyondLookahead ? 200 : 306)
    const oldRear = rearDraw()
    assert.equal(oldRear?.x, beyondLookahead ? 64 : undefined)
    assert.equal(enemies['slots'][3], undefined)
    const stream = enemies['stream']
    assert.deepEqual([stream['offset'], stream['page'], stream['pageSelected']],
      beyondLookahead ? [4, 2, true] : [6, 3, true], 'the page-advance bit latches even without a spawn')
    assert.equal(enemies['retiredDuplicatePageX'], 0x200, 'later free slots cannot change slot 3’s page')

    stepAt(360)
    const copied = rearDraw()
    const bank = attempt['enemySpriteOffsets'][3]
    assert.ok(copied && copied.x === 160 && copied.y === 136)
    assert.equal(enemies.linkedTileOwners.get(bank), copied)
    assert.equal(attempt.enemySprites.includes(copied), false)
    assert.equal(enemies['slots'][3], undefined)
    assert.equal(enemies.hitByFireball(524, 138, 360, player.x), false)
    stepAt(360)
    assert.ok(attempt.enemySprites.includes(copied))
    assert.equal(attempt.linkedTileOwners.get(bank), copied)
    assert.equal(rearDraw()?.x, beyondLookahead ? 160 : undefined, 'the next record changes the page only after slot 3 reads it')
    assert.equal(enemies['retiredDuplicatePageX'], 0x300)
  }
})

test('Star contact can score from a copied Bowser rear whose slot has no active flag', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x48, 0x80 | Bowser, 0x07, 0x80 | LongFirebar, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  const stepAt = (camera: number, x = camera + 40, y = 128) => {
    attempt.scrollX = camera
    Object.assign(player, { x, y, xSpeed: 0, ySpeed: 0, state: PlayerState.Jumping })
    game.step()
  }
  stepAt(50)
  stepAt(220)
  const boss = enemies.bowser
  const [bar] = enemies.longFirebars
  assert.ok(boss && bar?.duplicateSlot !== undefined)
  const slot = bar.duplicateSlot
  const originalRearBox = boss.halves[1].collisionBox
  assert.ok(originalRearBox)
  const originalRearCamera = attempt.scrollX
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  stepAt(160)
  assert.equal(enemies['slots'][slot], undefined)
  stepAt(420)
  const rear = enemies.sprites.find(sprite => sprite.bowserPose?.startsWith('rear'))
  assert.ok(rear)
  assert.equal(boss.halves[1].collisionBox, originalRearBox)
  const x = rear.x + attempt.scrollX
  assert.equal(enemies.hitByFireball(x, rear.y + 2, attempt.scrollX, player.x), false)
  player.startStarInvincibility()
  stepAt(420)
  stepAt(420, x, rear.y - 18)
  assert.equal(enemies['slots'][slot], undefined)
  assert.deepEqual([boss.defeated, boss.hitPoints, boss.halves[1].scorePopup], [false, 5, undefined])
  const [popup] = enemies.scorePopups
  assert.deepEqual(popup, { x: rear.x, y: rear.y - 11, scoreCode: 2 })
  const offset = enemies.scorePopupOamOffset(popup)
  assert.ok(offset !== undefined && attempt['blockSpriteOffsets'].includes(offset))
  for (let elapsed = 1; elapsed <= 5; elapsed++) {
    stepAt(420)
    if (elapsed === 1) assert.deepEqual(attempt.enemyScoreSprites, [popup])
    assert.equal(game.score, elapsed < 5 ? 0 : 200)
  }
  stepAt(160)
  assert.equal(enemies.hitByFireball(originalRearBox.left, originalRearBox.top, attempt.scrollX, player.x), false)
  const savedBoxX = originalRearBox.left - originalRearCamera + attempt.scrollX
  assert.equal(enemies.hitByFireball(savedBoxX, originalRearBox.top, attempt.scrollX, player.x), true)
  assert.equal(boss.hitPoints, 4)
})

test('passive Bowser rear Star writes survive an empty or high-bit slot and a later recopy', () => {
  for (const linked of [false, true]) {
    for (const recopy of [false, true]) {
      const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0x07, 0x9f, 0xff), flatGround())
      const player = new MarioPlayer(90, 176)
      const step = (camera: number, phase: number) =>
        enemies.step(camera, 0, player, false, true, player.x - camera, undefined, 0, phase)
      step(50, 1)
      step(220, 2)
      const boss = enemies.bowser
      const [bar] = enemies.longFirebars
      assert.ok(boss && bar?.duplicateSlot === 3)
      boss.bodyControls |= 0x80
      boss.movingDirection = Left_Dir
      if (!linked) step(160, 3)
      step(420, 5)
      assert.equal(enemies['slots'][3], linked ? bar : undefined)
      const residue = enemies['retiredEnemyMotion'][3]
      assert.ok(residue)
      Object.assign(residue, { yMoveForce: 48, xPositionFraction: 0x40, yPositionFraction: 0xff })

      Object.assign(player, { x: 592, y: 118 })
      player.startStarInvincibility()
      step(420, 6)
      assert.equal(enemies['slots'][3], linked ? bar : undefined, 'contact never activates the rear as a plain body')
      assert.deepEqual([boss.hitPoints, boss.defeated], [5, false])
      assert.deepEqual(enemies.scorePopups, [{ x: 172, y: 125, scoreCode: 2 }])
      const rear = linked ? bar.bowserRear : enemies['unreservedBowserRears'].get(3)
      assert.ok(rear?.defeated && rear.collisionBox, 'Star sets defeat without erasing the saved box')
      assert.equal(enemies.hitByFireball(592, 138, 420, player.x), false)

      player.x = 460
      if (recopy) step(420, 7)
      assert.equal(rear.defeated, !recopy)
      if (linked && recopy) assert.equal(enemies.hitByFireball(592, 138, 420, player.x), true)
      for (let slot = 0; slot < 3; slot++) {
        enemies['eraseSlot'](slot)
        assert.ok(enemies.spawnPiranhaPlant({ x: 700 + 16 * slot, y: 160 }))
      }
      if (linked) enemies['eraseSlot'](3)
      enemies['frenzyTimer'] = 3
      enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
      step(420, 8)
      const [fish] = enemies.flyingCheepCheeps
      assert.ok(fish && enemies['slots'][3] === fish)
      assert.deepEqual([fish.x, fish.y, fish.xSpeed, fish.ySpeed, fish.yMoveForce, fish.retainedDirection],
        [592, recopy ? 144 : 142, 16, -3, 48, recopy ? Left_Dir : Right_Dir])
      assert.deepEqual([fish.xPositionFraction, fish.yPositionFraction], [0x40, 0xff])
      step(420, 9)
      const sprite = enemies.sprites.find(draw => draw.fishFrame !== undefined)
      assert.deepEqual([sprite?.x, sprite?.y, sprite?.flipH], [172, recopy ? 152 : 150, recopy])
    }
  }
})

test('a fireball can defeat the copied Bowser rear in a firebar reservation without revealing the front', () => {
  for (const copyFirst of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x48, 0x80 | Bowser, 0x07, 0x80 | LongFirebar, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    if (!copyFirst) {
      for (let i = 0; i < 2; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 624 + i * 16, y: 160 }), true)
    }
    stepAt(50)
    stepAt(160)
    if (!copyFirst) enemies.clearPiranhaPlants()
    stepAt(220)
    const boss = enemies.bowser
    const [firebar] = enemies.longFirebars
    const slot = firebar?.duplicateSlot
    assert.ok(boss && slot !== undefined && enemies['slots'][slot] === firebar)
    assert.equal(boss.frontSlot < slot, copyFirst)
    assert.notEqual(slot, boss.rearSlot)
    const originalRearBox = boss.halves[1].collisionBox
    assert.ok(originalRearBox && originalRearBox.left < 0x200)
    player.growFromMushroom()
    boss.movingDirection = Left_Dir
    stepAt(420)
    const rear = enemies.sprites.find(sprite => sprite.bowserPose?.startsWith('rear'))
    assert.ok(rear)
    assert.equal(boss.halves[1].collisionBox, originalRearBox)
    const x = rear.x + attempt.scrollX
    assert.ok(x >= 0x200 && boss.x < 0x200)
    const motionBefore = enemies['retiredEnemyMotion'][slot]
    assert.ok(motionBefore)
    Object.assign(motionBefore, { xSpeed: 16, ySpeed: -3, yMoveForce: 48, xPositionFraction: 0x40, yPositionFraction: 0xff })
    const frontMotion = [boss.xSpeed, boss.ySpeed, boss.yMoveForce]
    const hitRear = () => enemies.hitByFireball(x + 3, rear.y + 2, attempt.scrollX + 3, player.x)
    for (let i = 0; i < 4; i++) assert.equal(hitRear(), true)
    assert.equal(boss.hitPoints, 1)
    assert.equal(enemies.lastEnemyRelativeX, rear.x - 3)
    assert.deepEqual([motionBefore.xSpeed, motionBefore.ySpeed, motionBefore.yMoveForce], [16, -3, 48])
    assert.equal(hitRear(), true)
    assert.equal(hitRear(), false, 'the struck slot stays defeated until the next rear copy')
    assert.deepEqual([boss.hitPoints, boss.defeated, boss.disguise], [0, false, undefined])
    assert.deepEqual([boss.xSpeed, boss.ySpeed, boss.yMoveForce], frontMotion)

    stepAt(420)
    const motionAfter = enemies['retiredEnemyMotion'][slot]
    assert.ok(motionAfter && enemies['slots'][slot] === firebar)
    assert.deepEqual(
      [motionAfter.xSpeed, motionAfter.ySpeed, motionAfter.yMoveForce, motionAfter.xPositionFraction, motionAfter.yPositionFraction],
      [0, -2, 0, 0x40, 0xff],
    )
    const [firstPopup] = enemies.scorePopups
    const bank = attempt['enemySpriteOffsets'][slot]
    assert.deepEqual(firstPopup, { x: rear.x - 3, y: rear.y - 9, scoreCode: 9 })
    const firstOffset = enemies.scorePopupOamOffset(firstPopup)
    if (copyFirst) assert.ok(firstOffset !== undefined && attempt['blockSpriteOffsets'].includes(firstOffset))
    else assert.equal(firstOffset, bank, 'the disguise still selects its own pair before Bowser copies the ID again')
    stepAt(420)
    assert.deepEqual(attempt.enemyScoreSprites, copyFirst ? [firstPopup] : [], 'the later copy overwrites an own-bank score')
    const [secondPopup] = enemies.scorePopups
    const secondOffset = enemies.scorePopupOamOffset(secondPopup)
    assert.ok(secondOffset !== undefined && attempt['blockSpriteOffsets'].includes(secondOffset))
    stepAt(420)
    assert.deepEqual(attempt.enemyScoreSprites, [secondPopup])
    for (let i = 0; i < 2; i++) stepAt(420)
    assert.equal(game.score, 0)
    stepAt(420)
    assert.equal(game.score, 5000)
    assert.equal(hitRear(), true)
    assert.equal(boss.hitPoints, 0xff, 'the next rear copy makes the slot hittable again without resetting shared HP')
  }
})

test('clearing the firebar reservation keeps the copied rear score, unlike a full slot erase', () => {
  for (const eraseRear of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x48, 0x80 | Bowser, 0x07, 0x80 | LongFirebar, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    for (let i = 0; i < 2; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 624 + i * 16, y: 160 }), true)
    stepAt(50)
    stepAt(160)
    enemies.clearPiranhaPlants()
    stepAt(220)
    const boss = enemies.bowser
    const [bar] = enemies.longFirebars
    const slot = bar?.duplicateSlot
    assert.ok(boss && slot !== undefined && slot < boss.frontSlot)
    player.growFromMushroom()
    boss.movingDirection = Left_Dir
    stepAt(420)
    const rear = enemies.sprites.find(sprite => sprite.bowserPose?.startsWith('rear'))
    assert.ok(rear)
    const x = rear.x + attempt.scrollX
    for (let i = 0; i < 5; i++) assert.equal(enemies.hitByFireball(x, rear.y + 2, attempt.scrollX, player.x), true)
    assert.deepEqual([boss.hitPoints, boss.defeated], [0, false])

    // Isolate the next slot dispatch with the firebar front already gone.
    enemies['eraseSlot'](bar.frontSlot)
    if (eraseRear) enemies['eraseSlot'](slot)
    stepAt(420)
    assert.equal(enemies['slots'][slot], undefined)
    const [firstPopup] = enemies.scorePopups
    if (eraseRear) assert.equal(firstPopup, undefined)
    else {
      assert.deepEqual(firstPopup, { x: rear.x, y: rear.y - 9, scoreCode: 9 })
      const base = attempt['enemySpriteOffsets'][slot]
      assert.equal(enemies.scorePopupOamOffset(firstPopup), base)
      const copy = enemies.sprites.find(sprite => sprite.bowserPose?.startsWith('rear'))
      assert.ok(copy && enemies.linkedTileOwners.get(base) === copy)
    }
    stepAt(420)
    assert.deepEqual(attempt.enemyScoreSprites, [])
    const [secondPopup] = enemies.scorePopups
    if (eraseRear) assert.equal(secondPopup, undefined)
    else {
      assert.deepEqual(secondPopup, { ...firstPopup, y: firstPopup.y - 1 })
      const offset = enemies.scorePopupOamOffset(secondPopup)
      assert.ok(offset !== undefined && attempt['blockSpriteOffsets'].includes(offset))
    }
    stepAt(420)
    assert.deepEqual(attempt.enemyScoreSprites, eraseRear ? [] : [secondPopup])
    for (let i = 0; i < 2; i++) stepAt(420)
    assert.equal(game.score, 0)
    stepAt(420)
    assert.equal(game.score, eraseRear ? 0 : 5000)
  }
})

test('a copied rear in a plain active slot replaces the old fireball target and takes its own fatal hit', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x48, 0x80 | Bowser, 0x07, 0x80 | LongFirebar, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  const stepAt = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step()
  }
  for (let i = 0; i < 2; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 624 + i * 16, y: 160 }), true)
  stepAt(50)
  stepAt(160)
  enemies.clearPiranhaPlants()
  stepAt(220)
  const boss = enemies.bowser
  const [bar] = enemies.longFirebars
  const slot = bar?.duplicateSlot
  assert.ok(boss && slot !== undefined && slot < boss.frontSlot)
  boss.bodyControls |= 0x80
  boss.movingDirection = Left_Dir
  stepAt(160)
  stepAt(160)
  assert.equal(enemies['slots'][slot], undefined)
  assert.equal(enemies.spawnPiranhaPlant({ x: 624, y: 160 }), true)
  assert.equal(enemies.spawnPiranhaPlant({ x: 550, y: 160 }), true)
  const plant = enemies.pipePlants.find(plant => plant.x === 550)
  assert.ok(plant && enemies['slots'][slot] === plant)
  stepAt(420)
  const rear = enemies.sprites.find(sprite => sprite.bowserPose?.startsWith('rear'))
  assert.ok(plant.collisionBox && rear)
  assert.equal(enemies.pipePlants.includes(plant), false)
  assert.equal(enemies.hitByFireball(plant.collisionBox.left, plant.collisionBox.top, attempt.scrollX, player.x), false)

  const hitRear = () => enemies.hitByFireball(rear.x + attempt.scrollX, rear.y + 2, attempt.scrollX, player.x)
  for (let i = 0; i < 5; i++) assert.equal(hitRear(), true)
  assert.equal(hitRear(), false)
  assert.deepEqual([boss.hitPoints, boss.defeated, boss.disguise], [0, false, undefined])
  stepAt(420)
  const [popup] = enemies.scorePopups
  const base = attempt['enemySpriteOffsets'][slot]
  assert.ok(enemies.sprites.some(sprite => sprite.bowserDisguise === Goomba))
  assert.equal(enemies.scorePopupOamOffset(popup), base)
  assert.equal(enemies.scorePopupSurvivesLinkedWrites(popup), false, 'the later rear copy overwrites the local disguise and score')
  stepAt(420)
  assert.deepEqual(attempt.enemyScoreSprites, [])
  const [nextPopup] = enemies.scorePopups
  stepAt(420)
  assert.deepEqual(attempt.enemyScoreSprites, [nextPopup])
  for (let i = 0; i < 2; i++) stepAt(420)
  assert.equal(game.score, 0)
  stepAt(420)
  assert.equal(game.score, 5000)
})

test('Bowser copies over a castle flag and the still-active slot dispatches Bowser next', () => {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0x48, 0x80 | Bowser, 0x07, 0x80 | LongFirebar, 0xff))
  const { attempt, attempt: { enemies } } = game
  const { boss, stepAt } = withReleasedBowserRear(game)
  attempt['columnStream'].step(32, false)
  stepAt(160)
  assert.equal(enemies.castleFlagSlot, 1)
  const column = attempt['parser'].castleFlagColumn
  assert.ok(column !== undefined)
  const flag = enemies.castleFlag
  assert.ok(flag)
  flag.y = 0x75
  const released = enemies['unreservedBowserRears'].get(1)
  const residue = enemies['retiredEnemyMotion'][1]
  assert.ok(released && residue)
  const pending = new FloatingScore(50, 130, 2)
  released.scorePopup = pending
  Object.assign(residue, { xSpeed: -16, xPositionFraction: 0x40 })

  stepAt(160)
  assert.equal(flag.y, 0x74, 'the lower flag ran once before being overwritten')
  assert.equal(enemies.castleFlagSlot, undefined)
  assert.equal(attempt['nextCastleFlagSprite'], undefined)
  const copy = enemies['slots'][1]
  assert.ok(copy && typeof copy === 'object' && 'bowser' in copy && copy.bowser === boss)
  assert.deepEqual([copy.x, copy.y], [boss.rearPosition(column * 16).x, (boss.y + 8) & 0xff])
  assert.deepEqual([copy.xSpeed, copy.xPositionFraction, copy.scorePopup], [-16, 0x40, pending])
  assert.deepEqual(enemies.scorePopups, [{ x: 50, y: 121, scoreCode: 2 }])

  stepAt(160)
  const bank = attempt['enemySpriteOffsets'][1]
  assert.ok(enemies.sprites.some(sprite => sprite.bowserPose?.startsWith('front') && enemies.spriteOamOffset(sprite) === bank))
  assert.equal(flag.y, 0x74, 'the copied slot no longer advances the flag task')
  assert.equal(attempt.castleFlagTask, 'raiseFlag')
  for (let i = 0; i < 4; i++) stepAt(160)
  assert.equal(game.score, 200)
  stepAt(160)
  assert.equal(game.score, 200)
})

test('Bowser copies over an active firework after its counter update and replaces its staged draw', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x48, 0x80 | Bowser, 0x07, 0x80 | LongFirebar, 0xff),
  })
  const { attempt, attempt: { enemies } } = game
  const { boss, stepAt } = withReleasedBowserRear(game)
  const residue = enemies['retiredEnemyMotion'][1]
  const released = enemies['unreservedBowserRears'].get(1)
  assert.ok(residue && released)
  Object.assign(residue, { xPositionFraction: 0x40, yMoveForce: 0x30 })
  const pending = new FloatingScore(50, 130, 2)
  released.scorePopup = pending
  assert.equal(enemies.reserveFireworkSlot(), 1)
  const burst = { x: 350, y: 96, frame: 0, timer: 2 }
  attempt['fireworks'].set(1, burst)

  boss.disguise = Goomba
  stepAt(160)
  boss.disguise = undefined
  const [staged] = attempt['nextFireworkSprites']
  assert.ok(staged && staged.frame === 0)
  stepAt(160)
  assert.equal(attempt.uploadedFireworkSprites[0], staged, 'the prior upload still shows the burst')
  assert.deepEqual([burst.frame, burst.timer], [1, 8], 'the lower slot advanced once before Bowser copied over it')
  assert.equal(enemies.hasFireworkSlot(1), false)
  assert.deepEqual(attempt['nextFireworkSprites'], [])
  const copy = enemies['slots'][1]
  assert.ok(copy && typeof copy === 'object' && 'bowser' in copy && copy.bowser === boss)
  assert.deepEqual([copy.x, copy.y], [boss.rearPosition(burst.x).x, (boss.y + 8) & 0xff])
  assert.deepEqual([copy.xSpeed, copy.ySpeed, copy.xPositionFraction, copy.yMoveForce], [1, 8, 0x40, 0x30])
  assert.equal(copy.scorePopup, pending)
  assert.deepEqual(enemies.scorePopups, [{ x: 50, y: 120, scoreCode: 2 }])

  stepAt(160)
  const bank = attempt['enemySpriteOffsets'][1]
  assert.ok(enemies.sprites.some(sprite => sprite.bowserPose?.startsWith('front') && enemies.spriteOamOffset(sprite) === bank))
  assert.deepEqual(attempt.uploadedFireworkSprites, [])
  for (let i = 0; i < 3; i++) stepAt(160)
  assert.equal(game.score, 200, 'only the old popup pays out')
})

test('a copied Bowser rear reads a wrapped firework countdown as signed Y speed', () => {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0x48, 0x80 | Bowser, 0x07, 0x80 | LongFirebar, 0xff))
  const { attempt, attempt: { enemies } } = game
  const { stepAt } = withReleasedBowserRear(game)
  assert.equal(enemies.reserveFireworkSlot(), 1)
  attempt['retainStreamFirework'](1, { x: 350, y: 96 }, { frame: 0, timer: 0 })
  stepAt(160)
  const copy = enemies['slots'][1]
  assert.ok(copy && typeof copy === 'object' && 'bowser' in copy)
  assert.deepEqual([copy.xSpeed, copy.ySpeed], [0, -1])
})

test('a terminal firework pays out before a later Bowser writes its inactive slot', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x48, 0x80 | Bowser, 0x07, 0x80 | LongFirebar, 0xff),
  })
  const { attempt, attempt: { enemies, player } } = game
  const { boss, stepAt } = withReleasedBowserRear(game)
  const residue = enemies['retiredEnemyMotion'][1]
  const released = enemies['unreservedBowserRears'].get(1)
  assert.ok(residue && released)
  Object.assign(residue, { xSpeed: -16, ySpeed: -3, xPositionFraction: 0x40, yMoveForce: 0x30 })
  const pending = new FloatingScore(50, 130, 2)
  released.scorePopup = pending
  assert.equal(enemies.reserveFireworkSlot(), 1)
  const burst = { x: 350, y: 96, frame: 2, timer: 2 }
  attempt['fireworks'].set(1, burst)

  boss.disguise = Goomba
  stepAt(160)
  boss.disguise = undefined
  const [staged] = attempt['nextFireworkSprites']
  assert.ok(staged && staged.frame === 2)
  assert.equal(stepAt(160)?.squareTwo, Sfx_Blast)
  assert.equal(game.score, 500)
  assert.equal(attempt.uploadedFireworkSprites[0], staged)
  assert.deepEqual(attempt['nextFireworkSprites'], [])
  assert.equal(enemies['slots'][1], undefined)
  const rear = enemies['unreservedBowserRears'].get(1)
  assert.ok(rear?.collisionBox && enemies['bowserIdAtSlot'](1) === rear)
  assert.equal(rear.scorePopup, pending)
  const position = boss.rearPosition(burst.x)
  const motion = enemies['retiredEnemyMotion'][1]
  assert.ok(motion)
  assert.deepEqual([motion.x, motion.y], [position.x, position.y])
  assert.deepEqual([motion.xSpeed, motion.ySpeed, motion.xPositionFraction, motion.yMoveForce], [3, 8, 0x40, 0x30])
  assert.equal(enemies.hitByFireball(rear.collisionBox.left + 8, rear.collisionBox.top, attempt.scrollX, player.x), false)
  assert.equal(boss.hitPoints, 5)

  assert.notEqual(stepAt(160)?.squareTwo, Sfx_Blast)
  assert.deepEqual(attempt.uploadedFireworkSprites, [])
  assert.equal(enemies['slots'][1], undefined)
  for (let i = 0; i < 3; i++) stepAt(160)
  assert.equal(game.score, 700)
})

test('a cooldown-rejected firework reads the copied Bowser slot’s last speed bytes', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x48, 0x80 | Bowser, 0x07, 0x80 | LongFirebar, 0x46, 0x80 | Fireworks, 0xff),
  })
  const { attempt, attempt: { enemies, player } } = game
  const { boss, stepAt } = withReleasedBowserRear(game)
  assert.equal(enemies.reserveFireworkSlot(), 1)
  attempt['fireworks'].set(1, { x: 350, y: 96, frame: 2, timer: 2 })
  stepAt(160)
  const copy = enemies['slots'][1]
  assert.ok(copy && typeof copy === 'object' && 'bowser' in copy && copy.collisionBox)
  enemies['eraseSlot'](boss.frontSlot)
  boss.hitPoints = 1
  assert.equal(enemies.hitByFireball(copy.collisionBox.left, copy.collisionBox.top, 160, player.x), true)
  assert.deepEqual([copy.xSpeed, copy.ySpeed], [0, -2])
  enemies['eraseSlot'](1)

  enemies['frenzyTimer'] = 2
  stepAt(577)
  assert.equal(enemies.hasFireworkSlot(1), true)
  assert.deepEqual(attempt['nextFireworkSprites'], [])
  const firework = attempt['fireworks'].get(1)
  assert.ok(firework)
  assert.deepEqual([firework.frame, firework.timer], [0, 0xfe])
  for (let i = 0; i < 12; i++) {
    assert.notEqual(stepAt(600)?.squareTwo, Sfx_Blast)
    assert.deepEqual(attempt['nextFireworkSprites'], [{ x: 232, y: 96, frame: 0, oamOffset: attempt['enemySpriteOffsets'][1] }])
    assert.equal(game.score, 0)
  }
  assert.deepEqual([firework.frame, firework.timer], [0, 0xf2])
})

test('a reused firework keeps a nonzero pose with a countdown longer than eight ticks', () => {
  const game = streamedCastleFlagFixture(false,
    Uint8Array.of(0x48, 0x80 | Bowser, 0x07, 0x80 | LongFirebar, 0x46, 0x80 | Fireworks, 0xff))
  const { attempt, attempt: { enemies } } = game
  const { boss, stepAt } = withReleasedBowserRear(game)
  assert.equal(enemies.reserveFireworkSlot(), 1)
  attempt['fireworks'].set(1, { x: 350, y: 96, frame: 0, timer: 2 })
  stepAt(160)
  const copy = enemies['slots'][1]
  assert.ok(copy && typeof copy === 'object' && 'bowser' in copy)
  Object.assign(copy, { xSpeed: 2, ySpeed: 9 })
  enemies['eraseSlot'](boss.frontSlot)
  enemies['eraseSlot'](1)

  enemies['frenzyTimer'] = 2
  stepAt(577)
  for (let i = 0; i < 8; i++) {
    assert.notEqual(stepAt(600)?.squareTwo, Sfx_Blast)
    assert.equal(attempt['nextFireworkSprites'][0]?.frame, 2)
  }
  assert.equal(stepAt(600)?.squareTwo, Sfx_Blast)
  assert.equal(game.score, 500)
})

test('a copied Bowser request uses the original front slot at flame allocation', () => {
  for (const eraseFront of [false, true]) {
    const { enemies, player, boss, copied } = plainBowserRearMotionFixture()
    boss.bodyControls |= 0x80
    boss.fireBreathTimer = 0
    enemies['stepSlots'](2, 365, 0, player, false, true, 40, undefined, 0, 9)
    assert.equal(boss.flameRequested, true)
    assert.equal(enemies.bowserFlames.length, 0)
    assert.notEqual(copied.x, boss.x)

    // The lower slot initializes the flame before either body runs again.
    enemies['eraseSlot'](0)
    if (eraseFront) enemies['eraseSlot'](boss.frontSlot)
    else boss.y += 3
    enemies['stepSlots'](1, 365, 0, player, false, true, 40, undefined, 0, 10)
    const [flame] = enemies.bowserFlames
    assert.ok(flame && enemies['slots'][0] === flame)
    if (eraseFront) {
      assert.deepEqual([flame.x, flame.y, flame.yMoveForce], [652, flame.targetY, 0])
      assert.ok(enemies['frenzyTimer'] > 0)
    } else {
      assert.deepEqual([flame.x, flame.y], [(boss.x & ~0xff) | ((boss.x - 14) & 0xff), (boss.y + 8) & 0xff])
      assert.equal(enemies['frenzyTimer'], 0)
    }
    assert.equal(enemies.takeNoiseCue(), Sfx_BowserFlame)
  }
})

test('a plain Bowser copy keeps horizontal slot motion through patrol, but a fatal hit clears its speed', () => {
  for (const fatal of [false, true]) {
    const { enemies, player, stepAt, boss, copied } = plainBowserRearMotionFixture()
    if (fatal) {
      boss.hitPoints = 1
      enemies.recordPowerUpRelativeX(0)
      assert.equal(enemies.hitByFireball(copied.x, copied.y + 2, 365, player.x), true)
      assert.equal(enemies.lastEnemyRelativeX, copied.x - 365)
      assert.equal(copied.disguise, Goomba)
      assert.equal(boss.defeated, false, 'only the copied body is defeated')
    }

    const y = copied.y
    enemies['eraseSlot'](1)
    enemies['eraseSlot'](boss.frontSlot)
    enemies['frenzyTimer'] = 3
    enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
    stepAt(380)
    const [fish] = enemies.flyingCheepCheeps
    assert.ok(fish && enemies['slots'][1] === fish)
    assert.deepEqual([fish.x, fish.y, fish.xSpeed, fish.ySpeed, fish.yMoveForce, fish.xPositionFraction, fish.yPositionFraction],
      [610, y + 8, fatal ? 0 : -8, fatal ? -2 : 2, fatal ? 0 : 48, 0x40, 0xff])
    stepAt(380)
    assert.deepEqual([fish.x, fish.y], fatal ? [610, y + 6] : [609, y + 11])
  }
})

test('a later copy from Bowser’s front restores facing but preserves Star kickback for the next slot owner', () => {
  for (const recopy of [false, true]) {
    const { enemies, player, stepAt, boss, copied } = plainBowserRearMotionFixture()
    boss.bodyControls |= 0x80
    Object.assign(player, { x: 607, y: 132 })
    player.startStarInvincibility()
    if (recopy) enemies.step(380, 0, player, false, true, 227, undefined, 0, 10)
    else enemies['stepSlots'](2, 380, 0, player, false, true, 227, undefined, 0, 10)
    assert.equal(boss.hitPoints, 5)
    assert.equal(boss.defeated, false)
    assert.equal(copied.defeated, !recopy)
    assert.equal(player.takeSquareOneCue(), Sfx_EnemySmack)
    assert.deepEqual(enemies.scorePopups, [{ x: 230, y: 133, scoreCode: 2 }])

    const [x, y, direction] = recopy ? [592, 136, Left_Dir] : [594, 150, Right_Dir]
    assert.deepEqual([copied.x, copied.y, copied.movingDirection, copied.xSpeed, copied.ySpeed, copied.yMoveForce],
      [x, y, direction, 16, -3, 48])
    assert.deepEqual([copied.xPositionFraction, copied.yPositionFraction], [0x40, 0xff])
    enemies['eraseSlot'](1)
    enemies['eraseSlot'](boss.frontSlot)
    enemies['frenzyTimer'] = 3
    enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
    stepAt(380)
    const [fish] = enemies.flyingCheepCheeps
    assert.ok(fish && enemies['slots'][1] === fish)
    assert.deepEqual([fish.x, fish.y, fish.xSpeed, fish.ySpeed, fish.yMoveForce, fish.retainedDirection],
      [x, y + 8, 16, -3, 48, direction])
    stepAt(380)
    assert.deepEqual([fish.x, fish.y], [x + 1, y + 6])
    const draw = enemies.sprites.find(sprite => sprite.fishFrame !== undefined)
    assert.deepEqual([draw?.x, draw?.y, draw?.flipH], [x - 380, y + 16, recopy])
  }
})

test('a plain active Bowser copy dispatches in slot order and its self-copy writes last within that pass', () => {
  for (const copyFirst of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x48, 0x80 | Bowser, 0x07, 0x80 | LongFirebar, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    if (!copyFirst) {
      for (let i = 0; i < 2; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 624 + i * 16, y: 160 }), true)
    }
    stepAt(50)
    stepAt(160)
    if (!copyFirst) enemies.clearPiranhaPlants()
    stepAt(220)
    const boss = enemies.bowser
    const [bar] = enemies.longFirebars
    const slot = bar?.duplicateSlot
    assert.ok(boss && slot !== undefined)
    assert.equal(boss.frontSlot < slot, copyFirst)
    boss.bodyControls |= 0x80
    boss.movingDirection = Left_Dir
    player.growFromMushroom()
    stepAt(160)
    stepAt(160)
    assert.equal(enemies['slots'][slot], undefined)
    assert.equal(enemies.spawnPiranhaPlant({ x: 624, y: 160 }), true)
    assert.equal(enemies.spawnPiranhaPlant({ x: 550, y: 160 }), true)
    assert.equal(enemies['slots'][slot], enemies.pipePlants.find(plant => plant.x === 550))
    stepAt(420)
    const copied = enemies['slots'][slot]
    assert.ok(copied && typeof copied === 'object' && 'bowser' in copied)
    const bankDraws = (base: number) => enemies.sprites.filter(sprite => sprite.bowserPose && enemies.spriteOamOffset(sprite) === base)
    assert.equal(bankDraws(attempt['enemySpriteOffsets'][slot]).length, copyFirst ? 3 : 1)

    stepAt(420)
    const base = attempt['enemySpriteOffsets'][slot]
    const x = 0x200 + ((boss.x + 16) & 0xff) - 420
    const y = (boss.y + 8) & 0xff
    const main = [x, y, 'rear']
    const selfFront = [x, y, 'frontOpen']
    const selfRear = [x + 16, y + 8, 'rear']
    const draws = bankDraws(base)
    assert.deepEqual(draws.map(sprite => [sprite.x, sprite.y, sprite.bowserPose]), copyFirst
      ? [main, selfFront, selfRear] : [selfFront, selfRear, main])
    const winner = draws.at(-1)
    assert.ok(winner)
    assert.deepEqual([copied.x - 420, copied.y], [winner.x, winner.y])
    assert.ok([0, 4, 8, 12, 16, 20].every(offset => enemies.linkedTileOwners.get(base + offset) === winner))
    stepAt(420)
    assert.equal(attempt.linkedTileOwners.get(base), winner)

    boss.bodyControls = 0
    boss.feetCounter = 10
    boss.fireBreathTimer = 10
    boss.frameTimer = 10
    copied.frameTimer = 10
    enemies.step(420, 0, undefined, false, true, 0, false, 0, 9, attempt['enemySpriteOffsets'])
    assert.deepEqual([boss.feetCounter, boss.fireBreathTimer, boss.frameTimer, copied.frameTimer], [8, 9, 9, 9])
  }
})

test('a fully hidden Bowser rear still clears every shared entry written by an earlier firebar', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xe6, 0x9f, 0x08, 0xad, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  for (const camera of [200, 220]) {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step()
  }
  const boss = enemies.bowser
  const [bar] = enemies.longFirebars
  assert.ok(boss && bar)
  boss.movingDirection = Right_Dir
  player.growFromMushroom()
  attempt.scrollX = 300
  player.x = 340
  game.step()
  const draw = enemies.sprites.find(sprite => sprite.firebar)?.firebar
  assert.ok(draw)
  assert.equal(enemies.sprites.some(sprite => sprite.bowserPose?.startsWith('rear')), false)
  const tail = draw.segments.slice(5)
  assert.equal(tail.length, 6)
  for (const { oamOffset, y } of tail) {
    assert.ok(oamOffset !== undefined && y < 240)
    assert.equal(enemies.linkedTileOwners.has(oamOffset), true)
    assert.equal(enemies.linkedTileOwners.get(oamOffset), undefined)
  }
})

test('retiring the latest linked front leaves the duplicate bank available for a later Goomba write', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x46, 0x9f, 0x87, 0x1f, 0xa6, Goomba, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  const stepAt = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step()
  }
  stepAt(50)
  stepAt(90)
  const [first, second] = enemies.longFirebars
  assert.equal(first.duplicateSlot, 1)
  assert.equal(second.duplicateSlot, 3)
  stepAt(0)
  assert.deepEqual(enemies.longFirebars, [first])
  assert.equal(enemies['slots'][3], undefined)
  assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true) // Leave slot 3 for the stream.

  stepAt(124)
  const prior = enemies.sprites.find(draw => draw.firebar)
  assert.ok(prior?.firebar)
  const bank = attempt['enemySpriteOffsets'][3]
  assert.equal(prior.firebar.segments[5].oamOffset, bank)
  assert.equal(enemies.linkedTileOwners.get(bank), prior)
  const goomba = enemies['slots'][3]
  assert.ok(goomba && 'id' in goomba && goomba.id === Goomba)

  stepAt(124)
  assert.equal(attempt.linkedTileOwners.get(bank), prior, 'the initializer made no sprite writes')
  const hiddenBank = attempt['enemySpriteOffsets'][3]
  const offsets = [0, 4, 8, 12, 16, 20]
  assert.ok(offsets.every(offset =>
    enemies.linkedTileOwners.has(hiddenBank + offset) && enemies.linkedTileOwners.get(hiddenBank + offset) === undefined))
  stepAt(176)
  assert.ok(attempt.linkedTileOwners.has(hiddenBank) && attempt.linkedTileOwners.get(hiddenBank) === undefined)
  const visibleBank = attempt['enemySpriteOffsets'][3]
  const body = enemies.sprites.find(draw => enemies.spriteOamOffset(draw) === visibleBank)
  assert.ok(body)
  assert.equal(enemies.normalSpriteOamY(body), body.y - 8)
  assert.ok(offsets.every(offset => enemies.linkedTileOwners.get(visibleBank + offset) === body))
  stepAt(176)
  assert.equal(attempt.linkedTileOwners.get(visibleBank), body)
})

test('a plant reusing a retired duplicate bank preserves the tail on a wait but clears it on an offscreen draw', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x46, 0x9f, 0x87, 0x1f, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  const stepAt = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step()
  }
  for (const camera of [50, 90, 0]) stepAt(camera)
  assert.equal(enemies.longFirebars.length, 1)
  assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true)
  assert.equal(enemies.spawnPiranhaPlant({ x: 384, y: 112 }), true)
  const plant = enemies.pipePlants[1]
  assert.equal(enemies['slots'][3], plant)
  Object.assign(plant, { frameTimer: 2, ySpeed: 1 })
  const tailAddresses = () => {
    const bar = enemies.sprites.find(draw => draw.firebar)
    assert.ok(bar?.firebar)
    const bank = attempt['enemySpriteOffsets'][3]
    const addresses = [0, 4, 8, 12, 16, 20].map(offset => bank + offset)
    assert.deepEqual(bar.firebar.segments.slice(5).map(part => part.oamOffset), addresses)
    return { bar, addresses }
  }

  stepAt(124)
  assert.equal(plant.frameTimer, 1)
  const waiting = tailAddresses()
  assert.ok(waiting.addresses.every(address => enemies.linkedTileOwners.get(address) === waiting.bar))
  assert.equal(enemies.sprites.some(draw => draw.piranhaFrame !== undefined), false)
  stepAt(124)
  assert.ok(waiting.addresses.every(address => attempt.linkedTileOwners.get(address) === waiting.bar))
  const hidden = tailAddresses()
  assert.ok(hidden.addresses.every(address =>
    enemies.linkedTileOwners.has(address) && enemies.linkedTileOwners.get(address) === undefined))
  assert.equal(enemies.sprites.some(draw => draw.piranhaFrame !== undefined), false)

  Object.assign(plant, { frameTimer: 2, ySpeed: -1 })
  stepAt(160)
  assert.ok(hidden.addresses.every(address =>
    attempt.linkedTileOwners.has(address) && attempt.linkedTileOwners.get(address) === undefined))
  const visible = tailAddresses()
  const draw = enemies.sprites.find(draw => draw.x === 224 && draw.piranhaFrame !== undefined)
  assert.ok(draw)
  assert.equal(plant.frameTimer, 1, 'upward motion draws even with a nonzero timer')
  assert.ok(visible.addresses.every(address => enemies.linkedTileOwners.get(address) === draw))
})

test('a waiting plant can write its score alone into a reused bank, subject to later firebar writes', () => {
  for (const barLater of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x46, 0x9f, 0x87, LongFirebar, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const stepAt = (camera: number, x = camera + 40, y = 128) => {
      attempt.scrollX = camera
      Object.assign(player, { x, y, xSpeed: 0, ySpeed: 0, state: PlayerState.Jumping })
      game.step()
    }
    if (barLater) {
      for (let i = 0; i < 2; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 512 + 16 * i, y: 160 }), true)
    }
    stepAt(50)
    if (barLater) enemies.clearPiranhaPlants()
    stepAt(90)
    stepAt(0)
    assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true)
    assert.equal(enemies.spawnPiranhaPlant({ x: 384, y: 112 }), true)
    const slot = barLater ? 1 : 3
    const plant = enemies.pipePlants.find(plant => plant.x === 384)
    assert.ok(plant && enemies['slots'][slot] === plant)
    plant.frameTimer = 0x40
    const bank = () => attempt['enemySpriteOffsets'][slot]
    const addresses = (base: number) => [0, 4, 8, 12, 16, 20].map(offset => base + offset)
    stepAt(160)
    stepAt(160)
    const waitingBase = bank()
    const waitingTail = enemies.sprites.find(sprite => sprite.firebar)
    assert.ok(waitingTail && addresses(waitingBase).every(address => enemies.linkedTileOwners.get(address) === waitingTail))

    player.startStarInvincibility()
    stepAt(160, plant.x, 100)
    assert.ok(addresses(waitingBase).every(address => attempt.linkedTileOwners.get(address) === waitingTail))
    assert.equal(plant.defeated, true)
    assert.equal(enemies.sprites.some(sprite => sprite.piranhaFrame !== undefined), false)
    const [impactPopup] = enemies.scorePopups
    const impactBase = bank()
    const impactTail = enemies.sprites.find(sprite => sprite.firebar)
    assert.ok(impactPopup && impactTail)
    assert.equal(enemies.scorePopupOamOffset(impactPopup), impactBase)
    assert.ok(addresses(impactBase).every((address, i) =>
      enemies.linkedTileOwners.get(address) === (!barLater && i < 2 ? impactPopup : impactTail)))

    stepAt(160)
    assert.deepEqual(attempt.enemyScoreSprites, barLater ? [] : [impactPopup])
    const draw = enemies.sprites.find(sprite => sprite.piranhaFrame !== undefined)
    const [nextPopup] = enemies.scorePopups
    const nextBase = bank()
    const nextTail = enemies.sprites.find(sprite => sprite.firebar)
    assert.ok(draw?.flipV && nextPopup && nextTail)
    assert.ok(addresses(nextBase).every((address, i) =>
      enemies.linkedTileOwners.get(address) === (barLater ? nextTail : i < 2 ? nextPopup : draw)))
    stepAt(160)
    assert.deepEqual(attempt.enemyScoreSprites, barLater ? [] : [nextPopup])
    for (let i = 0; i < 3; i++) stepAt(160)
    assert.equal(game.score, 200)
  }
})

test('a flame reusing the duplicate bank writes three tiles and clears the fourth only at the edge', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x46, 0x9f, 0x87, 0x1f, 0xa6, BowserFlame, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  const stepAt = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step()
  }
  for (const camera of [50, 90, 0]) stepAt(camera)
  assert.equal(enemies.longFirebars.length, 1)
  assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true)
  stepAt(124)
  const flame = enemies.bowserFlames[0]
  assert.ok(flame)
  assert.equal(enemies['slots'][3], flame)
  const initialBank = attempt['enemySpriteOffsets'][3]
  const initialBar = enemies.sprites.find(draw => draw.firebar)
  assert.ok(initialBar)
  assert.equal(enemies.linkedTileOwners.get(initialBank), initialBar, 'initialization does not draw')
  player.growFromMushroom()

  for (const [x, visible, clearFourth] of [
    [231, true, false], [232, true, true], [-23, true, false], [-24, false, true], [256, false, true],
  ] as const) {
    Object.assign(flame, { x: 124 + x })
    stepAt(124)
    const bank = attempt['enemySpriteOffsets'][3]
    const bar = enemies.sprites.find(draw => draw.firebar)
    const draw = enemies.sprites.find(draw => draw.bowserFlame)
    assert.ok(bar)
    assert.equal(draw !== undefined, visible)
    for (const offset of [0, 4, 8, 12, 16, 20]) {
      assert.equal(enemies.linkedTileOwners.has(bank + offset), true)
      const expected = offset < 12 ? draw : offset === 12 && clearFourth ? undefined : bar
      assert.equal(enemies.linkedTileOwners.get(bank + offset), expected, `X=${x}, offset=${offset}`)
    }
  }
  const outgoing = enemies.linkedTileOwners.get(attempt['enemySpriteOffsets'][3] + 16)
  const outgoingBank = attempt['enemySpriteOffsets'][3]
  Object.assign(flame, { defeated: true, x: 300 })
  stepAt(124)
  assert.ok(attempt.linkedTileOwners.has(outgoingBank + 12))
  assert.equal(attempt.linkedTileOwners.get(outgoingBank + 12), undefined)
  assert.equal(attempt.linkedTileOwners.get(outgoingBank + 16), outgoing)
  const bank = attempt['enemySpriteOffsets'][3]
  const bar = enemies.sprites.find(draw => draw.firebar)
  assert.ok(bar)
  assert.ok([0, 4, 8, 12, 16, 20].every(offset => enemies.linkedTileOwners.get(bank + offset) === bar))
})

test('Bullet Bills reuse the duplicate bank only on a graphics pass, including an offscreen draw', () => {
  const base = resolveAreaData(0, 0)
  for (const cannon of [false, true]) {
    const game = new WorldOneGame({
      ...base, objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x46, 0x9f, 0x87, 0x1f, ...(cannon ? [] : [0xa6, BulletBill_FrenzyVar]), 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    if (cannon) {
      for (let i = 0; i < 2; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 512 + 16 * i, y: 160 }), true)
    }
    stepAt(50)
    if (cannon) enemies.clearPiranhaPlants()
    stepAt(90)
    stepAt(0)
    const slot = cannon ? 1 : 3
    assert.equal(enemies.longFirebars.length, 1)
    assert.equal(enemies['slots'][slot], undefined)
    assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true)
    stepAt(124)
    const bank = attempt['enemySpriteOffsets'][slot]
    const original = enemies.sprites.find(draw => draw.firebar)
    assert.ok(original)
    assert.equal(enemies.linkedTileOwners.get(bank), original)

    if (cannon) {
      enemies.registerCannon({ x: 384, y: 120 })
      const allocate = () => {
        const muzzle = enemies['cannons'][0]
        assert.ok(muzzle)
        muzzle.timer = 0
        enemies['randomBits'].fill(0)
        enemies.stepCannons(124, player, true, true, 0, attempt['enemySpriteOffsets'])
        assert.ok(enemies.cannonBills[0])
        assert.equal(enemies.linkedTileOwners.get(bank), original, 'allocation does not draw')
      }
      allocate()
      enemies.stepCannons(124, player, true, true, 0, attempt['enemySpriteOffsets'])
      assert.equal(enemies.cannonBills.length, 0, 'initial launch outside the screen is rejected')
      assert.equal(enemies.linkedTileOwners.get(bank), original, 'rejected launch makes no writes')
      allocate()
    }
    const bill = (cannon ? enemies.cannonBills : enemies.frenzyBills)[0]
    assert.ok(bill)
    assert.equal(enemies['slots'][slot], bill)
    Object.assign(bill, { launched: true, x: 384, y: 112, xSpeed: 0 })
    const addresses = (base: number) => [0, 4, 8, 12, 16, 20].map(offset => base + offset)
    const cleared = (base: number, owners: typeof enemies.linkedTileOwners) =>
      addresses(base).every(address => owners.has(address) && owners.get(address) === undefined)
    stepAt(124)
    assert.equal(attempt.linkedTileOwners.get(bank), original)
    const hidden = attempt['enemySpriteOffsets'][slot]
    assert.ok(cleared(hidden, enemies.linkedTileOwners))
    stepAt(160)
    assert.ok(cleared(hidden, attempt.linkedTileOwners))
    const draw = enemies.sprites.find(draw => draw.bulletBill)
    assert.ok(draw)
    assert.equal(enemies.normalSpriteOamY(draw), cannon ? 111 : 112)
    assert.ok(addresses(attempt['enemySpriteOffsets'][slot]).every(address => enemies.linkedTileOwners.get(address) === draw))
  }
})

test('a late firebar replaces a frenzy Bill score, but not a cannon Bill score or either award', () => {
  for (const [cannon, barLater] of [[false, false], [false, true], [true, true]] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x46, 0x9f, 0x87, LongFirebar, ...(cannon ? [] : [0xa6, BulletBill_FrenzyVar]), 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const stepAt = (camera: number, x = camera + 40, y = 128) => {
      attempt.scrollX = camera
      Object.assign(player, { x, y, xSpeed: 0, ySpeed: 0, state: PlayerState.Jumping })
      game.step()
    }
    if (barLater) {
      for (let i = 0; i < 2; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 512 + 16 * i, y: 160 }), true)
    }
    stepAt(50)
    if (barLater) enemies.clearPiranhaPlants()
    stepAt(90)
    stepAt(0)
    assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true)
    stepAt(124)
    const slot = barLater ? 1 : 3
    if (cannon) {
      enemies.registerCannon({ x: 384, y: 120 })
      enemies['randomBits'].fill(0)
      enemies.stepCannons(160, player, true, false, 0, attempt['enemySpriteOffsets'])
    }
    const [bill] = cannon ? enemies.cannonBills : enemies.frenzyBills
    assert.ok(bill && enemies['slots'][slot] === bill)
    Object.assign(bill, { launched: true, x: 384, y: 112, xSpeed: 0 })
    stepAt(160)
    player.startStarInvincibility()
    stepAt(160, bill.x, 100)
    assert.equal(bill.defeated, true)

    if (cannon) {
      assert.deepEqual(enemies.scorePopups, [], 'cannon contact comes after the score pass')
      stepAt(160)
      assert.deepEqual(attempt.enemyScoreSprites, [])
    }
    const bank = attempt['enemySpriteOffsets'][slot]
    const [popup] = enemies.scorePopups
    const tail = enemies.sprites.find(sprite => sprite.firebar)
    const draw = enemies.sprites.find(sprite => sprite.bulletBill)
    assert.ok(popup && tail && draw)
    const offset = enemies.scorePopupOamOffset(popup)
    if (cannon) assert.ok(offset !== undefined && attempt['blockSpriteOffsets'].includes(offset))
    else assert.equal(offset, bank)
    const bodyOwner = !cannon && barLater ? tail : draw
    assert.ok([8, 12, 16, 20].every(offset => enemies.linkedTileOwners.get(bank + offset) === bodyOwner))
    const firstPairOwner = !cannon && !barLater ? popup : bodyOwner
    assert.ok([0, 4].every(offset => enemies.linkedTileOwners.get(bank + offset) === firstPairOwner))

    for (let ticksSincePopup = 1; ticksSincePopup <= 5; ticksSincePopup++) {
      stepAt(160)
      if (ticksSincePopup === 1) assert.deepEqual(attempt.enemyScoreSprites, !cannon && barLater ? [] : [popup])
      assert.equal(game.score, ticksSincePopup < 5 ? 0 : 200)
    }
  }
})

test('Cheep Cheep draws replace a stale tail, but initialization leaves it alone', () => {
  const base = resolveAreaData(0, 0)
  for (const swimming of [false, true]) {
    const game = new WorldOneGame({
      ...base, areaType: swimming ? AreaType.Water : AreaType.Ground, objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x46, 0x9f, 0x87, LongFirebar, 0xa6, swimming ? GreyCheepCheep : FlyCheepCheepFrenzy, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    if (!swimming) Object.assign(enemies, { secondaryHardMode: true })
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    for (const camera of [50, 90, 0]) stepAt(camera)
    assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true)
    stepAt(124)
    if (!swimming) enemies.queueAreaFrenzy(Stop_Frenzy)
    const slot = 3
    const fish = (swimming ? enemies.swimmingCheepCheeps : enemies.flyingCheepCheeps)[0]
    assert.ok(fish)
    assert.equal(enemies['slots'][slot], fish)
    const addresses = () => [0, 4, 8, 12, 16, 20].map(offset => attempt['enemySpriteOffsets'][slot] + offset)
    const initial = addresses()
    const tail = enemies.sprites.find(sprite => sprite.firebar)
    assert.ok(tail && initial.every(address => enemies.linkedTileOwners.get(address) === tail))

    Object.assign(fish, { x: 384, y: 112, xSpeed: 0, ySpeed: 0 })
    stepAt(124)
    assert.ok(initial.every(address => attempt.linkedTileOwners.get(address) === tail))
    const hidden = addresses()
    stepAt(160)
    assert.ok(hidden.every(address => attempt.linkedTileOwners.has(address) && attempt.linkedTileOwners.get(address) === undefined))
    const draw = enemies.sprites.find(sprite => sprite.fishFrame !== undefined)
    assert.ok(draw && addresses().every(address => enemies.linkedTileOwners.get(address) === draw))
    assert.ok(fish.collisionBox)
    assert.ok(enemies.hitByFireball(fish.collisionBox.left, fish.collisionBox.top, attempt.scrollX, player.x))
    stepAt(160)
    const [pair, right, ...body] = addresses()
    const [popup] = enemies.scorePopups
    const inverted = enemies.sprites.find(sprite => sprite.fishFrame !== undefined)
    assert.ok(popup && inverted?.flipV)
    assert.ok(body.every(address => enemies.linkedTileOwners.get(address) === inverted))
    assert.equal(enemies.linkedTileOwners.get(pair), swimming ? popup : inverted)
    assert.equal(enemies.linkedTileOwners.get(right), swimming ? popup : inverted)
    assert.equal(enemies.scorePopupOamOffset(popup) === pair, swimming)

    fish.y = 0x100
    stepAt(160)
    assert.deepEqual(attempt.enemyScoreSprites, [popup])
    assert.ok(addresses().every(address => enemies.linkedTileOwners.has(address) && enemies.linkedTileOwners.get(address) === undefined))
    assert.equal(enemies['slots'][slot], undefined)
  }
})

test('a later firebar can replace both the swimming Cheep Cheep and its earlier score draw', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), areaType: AreaType.Water, objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x46, 0x9f, 0x87, LongFirebar, 0xa6, RedCheepCheep, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  const stepAt = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step()
  }
  for (let i = 0; i < 2; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 512 + 16 * i, y: 160 }), true)
  stepAt(50)
  enemies.clearPiranhaPlants()
  stepAt(90)
  stepAt(0)
  assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true)
  stepAt(124)
  const [fish] = enemies.swimmingCheepCheeps
  assert.ok(fish)
  assert.equal(enemies['slots'][1], fish)
  Object.assign(fish, { x: 384, y: 112, xSpeed: 0 })
  stepAt(160)
  assert.ok(fish.collisionBox)
  assert.ok(enemies.hitByFireball(fish.collisionBox.left, fish.collisionBox.top, attempt.scrollX, player.x))
  stepAt(160)
  const [popup] = enemies.scorePopups
  const bar = enemies.sprites.find(sprite => sprite.firebar)
  const bank = attempt['enemySpriteOffsets'][1]
  assert.ok(popup && bar)
  assert.equal(enemies.scorePopupOamOffset(popup), bank)
  assert.ok([0, 4, 8, 12, 16, 20].every(offset => enemies.linkedTileOwners.get(bank + offset) === bar))
  stepAt(160)
  assert.deepEqual(attempt.enemyScoreSprites, [])
  assert.equal(attempt.linkedTileOwners.get(bank), bar)
  for (let i = 0; i < 4; i++) stepAt(160)
  assert.equal(game.score, 200, 'an overwritten score sprite still credits')
})

test('a reused bank follows Spiny egg, walker and score writes in either firebar draw order', () => {
  for (const barLater of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x46, 0x9f, 0x87, LongFirebar, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      Object.assign(player, { x: camera + 40, y: 128, ySpeed: 0, state: PlayerState.Jumping })
      game.step()
    }
    if (barLater) {
      for (let i = 0; i < 2; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 512 + 16 * i, y: 160 }), true)
    }
    stepAt(50)
    if (barLater) enemies.clearPiranhaPlants()
    stepAt(90)
    stepAt(0)
    const slot = barLater ? 1 : 3
    assert.equal(enemies['slots'][slot], undefined)
    enemies['spawnLakitu'](slot - 1, 360, 120, 3)
    stepAt(124)
    const [spiny] = enemies.spinies
    assert.ok(spiny)
    assert.equal(enemies['slots'][slot], spiny)
    const bar = () => {
      const tail = enemies.sprites.find(sprite => sprite.firebar)
      assert.ok(tail)
      return tail
    }
    const addresses = () => [0, 4, 8, 12, 16, 20].map(offset => attempt['enemySpriteOffsets'][slot] + offset)
    const initial = addresses()
    const originalTail = bar()
    assert.equal(enemies.sprites.some(sprite => sprite.spiny), false, 'the throw initializes without drawing')
    assert.ok(initial.every(address => enemies.linkedTileOwners.get(address) === originalTail))

    Object.assign(spiny, { x: 384, y: 112, xSpeed: 0, ySpeed: 0 })
    stepAt(124)
    assert.ok(initial.every(address => attempt.linkedTileOwners.get(address) === originalTail))
    const hidden = addresses()
    const hiddenTail = bar()
    stepAt(160)
    assert.ok(hidden.every(address => attempt.linkedTileOwners.has(address)
      && attempt.linkedTileOwners.get(address) === (barLater ? hiddenTail : undefined)))
    const egg = enemies.sprites.find(sprite => sprite.spiny)
    assert.equal(egg?.spiny?.egg, true)
    const eggOwner = barLater ? bar() : egg
    assert.ok(addresses().every(address => enemies.linkedTileOwners.get(address) === eggOwner))

    Object.assign(spiny, { y: 0x88, ySpeed: 0 })
    enemies['blocks'].setMetatile(24, 8, 0x54)
    stepAt(160)
    assert.equal(spiny.state, 'walking')
    assert.ok(enemies.sprites.find(sprite => sprite.spiny)?.spiny?.egg, 'the hatch tick writes the pre-move egg')
    stepAt(160)
    const walker = enemies.sprites.find(sprite => sprite.spiny)
    assert.equal(walker?.spiny?.egg, false)
    const walkerOwner = barLater ? bar() : walker
    assert.ok(addresses().every(address => enemies.linkedTileOwners.get(address) === walkerOwner))
    assert.ok(spiny.collisionBox)
    assert.ok(enemies.hitByFireball(spiny.collisionBox.left, spiny.collisionBox.top, attempt.scrollX, player.x))
    stepAt(160)
    const [popup] = enemies.scorePopups
    const defeated = enemies.sprites.find(sprite => sprite.spiny)
    const [left, right, ...body] = addresses()
    const tail = bar()
    assert.ok(popup && defeated?.flipV)
    assert.equal(enemies.scorePopupOamOffset(popup), left)
    assert.ok([left, right].every(address => enemies.linkedTileOwners.get(address) === (barLater ? tail : popup)))
    assert.ok(body.every(address => enemies.linkedTileOwners.get(address) === (barLater ? tail : defeated)))
    stepAt(160)
    assert.deepEqual(attempt.enemyScoreSprites, barLater ? [] : [popup])
    for (let i = 0; i < 4; i++) stepAt(160)
    assert.equal(game.score, 200)
  }
})

test('Lakitu writes all six reused entries in each pose while his score stays in the alternate bank', () => {
  for (const barLater of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x46, 0x9f, 0x87, LongFirebar, 0xa4, Lakitu, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      Object.assign(player, { x: camera + 40, y: 128, ySpeed: 0, state: PlayerState.Jumping })
      game.step()
    }
    if (barLater) {
      for (let i = 0; i < 2; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 512 + 16 * i, y: 160 }), true)
    }
    stepAt(50)
    if (barLater) enemies.clearPiranhaPlants()
    stepAt(90)
    stepAt(0)
    assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true)
    stepAt(124)
    const slot = barLater ? 1 : 3
    const [lakitu] = enemies.lakitus
    assert.ok(lakitu && enemies['slots'][slot] === lakitu)
    const addresses = () => [0, 4, 8, 12, 16, 20].map(offset => attempt['enemySpriteOffsets'][slot] + offset)
    const initial = addresses()
    const initialTail = enemies.sprites.find(sprite => sprite.firebar)
    assert.ok(initialTail && initial.every(address => enemies.linkedTileOwners.get(address) === initialTail))
    assert.equal(enemies.sprites.some(sprite => sprite.lakitu), false)

    Object.assign(lakitu, { x: 384, y: 112 })
    enemies['frenzyTimer'] = 0x12
    stepAt(124)
    assert.ok(initial.every(address => attempt.linkedTileOwners.get(address) === initialTail))
    const hidden = addresses()
    const hiddenOwner = barLater ? enemies.sprites.find(sprite => sprite.firebar) : undefined
    assert.equal(enemies.sprites.some(sprite => sprite.lakitu), false)
    for (const pose of ['raised', 'ducked', 'defeated'] as const) {
      if (pose === 'defeated') {
        assert.ok(lakitu.collisionBox)
        assert.ok(enemies.hitByFireball(lakitu.collisionBox.left, lakitu.collisionBox.top, attempt.scrollX, player.x))
      }
      stepAt(160)
      if (pose === 'raised') {
        assert.ok(hidden.every(address => attempt.linkedTileOwners.has(address) && attempt.linkedTileOwners.get(address) === hiddenOwner))
      }
      const body = enemies.sprites.find(sprite => sprite.lakitu)
      assert.ok(body)
      assert.equal(body.lakitu, pose === 'defeated' ? 'raised' : pose)
      assert.equal(Boolean(body.flipV), pose === 'defeated')
      const owner = barLater ? enemies.sprites.find(sprite => sprite.firebar) : body
      assert.ok(owner && addresses().every(address => enemies.linkedTileOwners.get(address) === owner))
    }

    const [popup] = enemies.scorePopups
    assert.ok(popup)
    const offset = enemies.scorePopupOamOffset(popup)
    assert.ok(offset !== undefined && attempt['blockSpriteOffsets'].includes(offset))
    assert.equal(addresses().includes(offset), false)
    stepAt(160)
    assert.deepEqual(attempt.enemyScoreSprites, [popup])
    for (let i = 0; i < 4; i++) stepAt(160)
    assert.equal(game.score, 200)
  }
})

test('Bloober overwrites a reused bank at the signed Y edge and stages its score after the extended head', () => {
  for (const barLater of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), areaType: AreaType.Water, objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x46, 0x9f, 0x87, LongFirebar, 0xa8, Bloober, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const stepAt = (camera: number, x = camera + 40, y = 128) => {
      attempt.scrollX = camera
      Object.assign(player, { x, y, xSpeed: 0, ySpeed: 0, state: PlayerState.Jumping })
      game.step()
    }
    if (barLater) {
      for (let i = 0; i < 2; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 512 + 16 * i, y: 160 }), true)
    }
    stepAt(50)
    if (barLater) enemies.clearPiranhaPlants()
    stepAt(90)
    stepAt(0)
    assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true)
    stepAt(124)
    const slot = barLater ? 1 : 3
    const [squid] = enemies.bloobers
    assert.ok(squid && enemies['slots'][slot] === squid)
    const addresses = () => [0, 4, 8, 12, 16, 20].map(offset => attempt['enemySpriteOffsets'][slot] + offset)
    const initial = addresses()
    const initialTail = enemies.sprites.find(sprite => sprite.firebar)
    assert.ok(initialTail && initial.every(address => enemies.linkedTileOwners.get(address) === initialTail))
    assert.equal(enemies.sprites.some(sprite => sprite.bloober), false)

    Object.assign(squid, { x: 384, y: -8, intervalTimer: 3 })
    stepAt(160)
    assert.ok(initial.every(address => attempt.linkedTileOwners.get(address) === initialTail))
    const hidden = addresses()
    const hiddenOwner = barLater ? enemies.sprites.find(sprite => sprite.firebar) : undefined
    assert.equal(enemies.sprites.some(sprite => sprite.bloober), false)
    Object.assign(squid, { y: -7, intervalTimer: 3 })
    stepAt(160)
    assert.ok(hidden.every(address => attempt.linkedTileOwners.has(address) && attempt.linkedTileOwners.get(address) === hiddenOwner))
    const edge = enemies.sprites.find(sprite => sprite.bloober)
    assert.ok(edge?.bloober === 'extended')
    assert.equal(enemies.normalSpriteOamY(edge), -4)
    const edgeOwner = barLater ? enemies.sprites.find(sprite => sprite.firebar) : edge
    assert.ok(edgeOwner && addresses().every(address => enemies.linkedTileOwners.get(address) === edgeOwner))

    Object.assign(squid, { y: 112, intervalTimer: 6 })
    stepAt(160)
    const compact = enemies.sprites.find(sprite => sprite.bloober)
    assert.ok(compact?.bloober === 'compact' && enemies.normalSpriteOamY(compact) === 112)
    const compactOwner = barLater ? enemies.sprites.find(sprite => sprite.firebar) : compact
    assert.ok(compactOwner && addresses().every(address => enemies.linkedTileOwners.get(address) === compactOwner))

    Object.assign(squid, { y: 112, intervalTimer: 3 })
    player.startStarInvincibility()
    stepAt(160, squid.x, 100)
    assert.equal(squid.defeated, true)
    const extended = enemies.sprites.find(sprite => sprite.bloober)
    const [popup] = enemies.scorePopups
    const [left, right, ...body] = addresses()
    assert.ok(popup && extended?.bloober === 'extended' && !extended.flipV)
    assert.equal(enemies.normalSpriteOamY(extended), 115)
    assert.equal(enemies.scorePopupOamOffset(popup), left)
    const tail = enemies.sprites.find(sprite => sprite.firebar)
    assert.ok(tail)
    assert.ok([left, right].every(address => enemies.linkedTileOwners.get(address) === (barLater ? tail : popup)))
    assert.ok(body.every(address => enemies.linkedTileOwners.get(address) === (barLater ? tail : extended)))
    stepAt(160)
    assert.deepEqual(attempt.enemyScoreSprites, barLater ? [] : [popup])
    const defeated = enemies.sprites.find(sprite => sprite.bloober)
    assert.ok(defeated?.bloober === 'compact' && defeated.flipV)
    for (let i = 0; i < 4; i++) stepAt(160)
    assert.equal(game.score, 200)
  }
})

test('Hammer Bro overwrites the stale tail while a later hammer still owns the shared middle pair', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x46, 0x9f, 0x87, LongFirebar, 0xa6, HammerBro, 0xff),
  })
  const { attempt } = game
  const { enemies, player, blockObjects: { miscObjects } } = attempt
  const hammerOwner = { x: 216, y: 96, movingDirection: Right_Dir, throwingHammer: true }
  assert.equal(miscObjects.spawnHammer(hammerOwner, 1, slot => enemies['slots'][slot] !== undefined), true)
  const stepAt = (camera: number) => {
    attempt.scrollX = camera
    Object.assign(player, { x: camera + 40, y: 128, ySpeed: 0, state: PlayerState.Jumping })
    game.step()
  }
  stepAt(50)
  assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true)
  stepAt(90)
  stepAt(0)
  assert.equal(enemies.spawnPiranhaPlant({ x: 528, y: 160 }), true)
  stepAt(124)
  const slot = 4
  const [bro] = enemies.hammerBros
  assert.ok(bro && enemies['slots'][slot] === bro)
  const bank = () => attempt['enemySpriteOffsets'][slot]
  const addresses = (base: number) => [0, 4, 8, 12, 16, 20].map(offset => base + offset)
  const initial = bank()
  const tail = enemies.sprites.find(sprite => sprite.firebar)
  assert.ok(tail && addresses(initial).every(address => enemies.linkedTileOwners.get(address) === tail))
  assert.equal(enemies.sprites.some(sprite => sprite.hammerBro), false)
  assert.deepEqual(miscObjects.hammerOamWrites, [initial + 8])

  Object.assign(bro, { x: 384, y: 112, throwTimer: 0x30 })
  stepAt(124)
  assert.ok(addresses(initial).every(address => attempt.linkedTileOwners.get(address) === tail))
  const hidden = bank()
  stepAt(160)
  assert.ok(addresses(hidden).every(address => attempt.linkedTileOwners.has(address) && attempt.linkedTileOwners.get(address) === undefined))
  assert.deepEqual(attempt.hammerOamWrites, [hidden + 8])
  const walking = enemies.sprites.find(sprite => sprite.hammerBro)
  assert.ok(walking?.hammerBro?.startsWith('walk') && addresses(bank()).every(address => enemies.linkedTileOwners.get(address) === walking))
  bro.throwingHammer = true
  stepAt(160)
  const throwing = enemies.sprites.find(sprite => sprite.hammerBro)
  const throwingBank = bank()
  assert.ok(throwing?.hammerBro?.startsWith('throw')
    && addresses(throwingBank).every(address => enemies.linkedTileOwners.get(address) === throwing))
  assert.ok(bro.collisionBox)
  assert.ok(enemies.hitByFireball(bro.collisionBox.left, bro.collisionBox.top, attempt.scrollX, player.x))
  hammerOwner.x = 480
  stepAt(160)
  assert.deepEqual(attempt.hammerSprites.map(sprite => sprite.oamOffset), [throwingBank + 8])
  const defeated = enemies.sprites.find(sprite => sprite.hammerBro)
  const defeatedBank = bank()
  const [popup] = enemies.scorePopups
  assert.ok(defeated?.hammerBro === 'defeated'
    && addresses(defeatedBank).every(address => enemies.linkedTileOwners.get(address) === defeated))
  assert.ok(popup)
  const offset = enemies.scorePopupOamOffset(popup)
  assert.ok(offset !== undefined && attempt['blockSpriteOffsets'].includes(offset))
  stepAt(160)
  assert.deepEqual(attempt.hammerSprites, [])
  assert.deepEqual(attempt.hammerOamWrites, [defeatedBank + 8], 'the offscreen hammer still clears the shared middle pair')
  assert.deepEqual(attempt.enemyScoreSprites, [popup])
  stepAt(160)
  assert.deepEqual(attempt.hammerOamWrites, [], 'the retired hammer stops writing on the next pass')
  for (let i = 0; i < 3; i++) stepAt(160)
  assert.equal(game.score, 1000)
})

test('Podoboo clears a reused bank while waiting and relaunches without losing its alternate score', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), areaType: AreaType.Castle, objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x46, 0x9f, 0x87, LongFirebar, 0xa8, Podoboo, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  const stepAt = (camera: number, x = camera + 40, y = 128) => {
    attempt.scrollX = camera
    Object.assign(player, { x, y, xSpeed: 0, ySpeed: 0, state: PlayerState.Jumping })
    game.step()
  }
  for (const camera of [50, 90, 0]) stepAt(camera)
  assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true)
  stepAt(124)
  const slot = 3
  const [jumper] = enemies.podoboos
  assert.ok(jumper && enemies['slots'][slot] === jumper)
  const bank = () => attempt['enemySpriteOffsets'][slot]
  const addresses = (base: number) => [0, 4, 8, 12, 16, 20].map(offset => base + offset)
  const cleared = (base: number, owners: typeof enemies.linkedTileOwners) =>
    addresses(base).every(address => owners.has(address) && owners.get(address) === undefined)
  const initial = bank()
  const tail = enemies.sprites.find(sprite => sprite.firebar)
  assert.ok(tail && addresses(initial).every(address => enemies.linkedTileOwners.get(address) === tail))
  assert.equal(jumper.y, 0x102)

  const camera = 180
  stepAt(camera)
  assert.ok(addresses(initial).every(address => attempt.linkedTileOwners.get(address) === tail))
  const waiting = bank()
  assert.ok(cleared(waiting, enemies.linkedTileOwners))
  assert.equal(jumper.intervalTimer, 1)
  jumper.intervalTimer = 0
  stepAt(camera)
  assert.ok(cleared(waiting, attempt.linkedTileOwners))
  assert.ok(cleared(bank(), enemies.linkedTileOwners), 'the launch uses the pre-move, still-hidden Y')
  assert.ok(jumper.y >= 240 && jumper.ySpeed < 0)

  for (let i = 0; jumper.y >= 240 && i < 6; i++) stepAt(camera)
  const entryY = jumper.y
  assert.ok(entryY >= 232 && entryY < 240)
  stepAt(camera)
  const entry = enemies.sprites.find(sprite => sprite.podoboo)
  assert.ok(entry && addresses(bank()).every(address => enemies.linkedTileOwners.get(address) === entry))
  assert.equal(enemies.normalSpriteOamY(entry), entryY)
  assert.deepEqual(normalEnemyEntries(bank(), entry.x, entryY, []), [
    { oamOffset: bank(), y: entryY }, { oamOffset: bank() + 4, y: entryY },
  ])

  for (let i = 0; jumper.y > 136 && i < 30; i++) stepAt(camera)
  assert.ok(jumper.y <= 136 && jumper.ySpeed < 0)
  if ((game['frameCounter'] & 1) === 0) stepAt(camera)
  player.startStarInvincibility()
  stepAt(camera, jumper.x, jumper.y - 12)
  const impact = enemies.sprites.find(sprite => sprite.podoboo)
  const [popup] = enemies.scorePopups
  assert.ok(popup && impact && !impact.flipV && jumper.defeated)
  const offset = enemies.scorePopupOamOffset(popup)
  assert.ok(offset !== undefined && attempt['blockSpriteOffsets'].includes(offset))
  assert.ok(addresses(bank()).every(address => enemies.linkedTileOwners.get(address) === impact))
  stepAt(camera)
  assert.deepEqual(attempt.enemyScoreSprites, [popup])
  const inverted = enemies.sprites.find(sprite => sprite.podoboo)
  assert.ok(inverted?.flipV && addresses(bank()).every(address => enemies.linkedTileOwners.get(address) === inverted))
  jumper.intervalTimer = 0
  stepAt(camera)
  assert.ok(!jumper.defeated && jumper.y >= 240)
  stepAt(camera)
  assert.ok(cleared(bank(), enemies.linkedTileOwners) && enemies.scorePopups.length === 1)
  for (let i = 0; i < 2; i++) stepAt(camera)
  assert.equal(game.score, 200)
})

test('a reused Paratroopa bank keeps the winged impact draw and follows the demoted Koopa score bank', () => {
  for (const [id, star, barLater] of [
    [RedParatroopa, false, false], [GreenParatroopaJump, true, false], [GreenParatroopaFly, true, true],
  ] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x46, 0x9f, 0x87, LongFirebar, 0xa9, id, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const stepAt = (camera: number, x = camera + 40, y = 128, ySpeed = 0) => {
      attempt.scrollX = camera
      Object.assign(player, { x, y, xSpeed: 0, ySpeed, yMoveForce: 0, yPositionFraction: 0, state: PlayerState.Jumping })
      game.step()
    }
    if (barLater) {
      for (let i = 0; i < 2; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 512 + 16 * i, y: 160 }), true)
    }
    stepAt(50)
    if (barLater) enemies.clearPiranhaPlants()
    stepAt(90)
    stepAt(0)
    assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true)
    stepAt(124)
    const slot = barLater ? 1 : 3
    const winged = (id === RedParatroopa ? enemies.redParatroopas
      : id === GreenParatroopaJump ? enemies.bouncingParatroopas : enemies.flyingParatroopas)[0]
    assert.ok(winged && enemies['slots'][slot] === winged)
    const addresses = () => [0, 4, 8, 12, 16, 20].map(offset => attempt['enemySpriteOffsets'][slot] + offset)
    const tail = () => {
      const bar = enemies.sprites.find(sprite => sprite.firebar)
      assert.ok(bar)
      return bar
    }
    const initial = addresses()
    const initialTail = tail()
    assert.ok(initial.every(address => enemies.linkedTileOwners.get(address) === initialTail))
    assert.equal(enemies.sprites.some(sprite => sprite.koopa?.startsWith('wing')), false)

    Object.assign(winged, { x: 384, y: 152 })
    stepAt(124)
    assert.ok(initial.every(address => attempt.linkedTileOwners.get(address) === initialTail))
    const hidden = addresses()
    const hiddenOwner = barLater ? tail() : undefined
    stepAt(160)
    assert.ok(hidden.every(address => attempt.linkedTileOwners.has(address)
      && attempt.linkedTileOwners.get(address) === hiddenOwner))
    stepAt(160)

    Object.assign(winged, { x: 384, y: 152 })
    if (star) player.startStarInvincibility()
    stepAt(160, winged.x, winged.y - 14, 2)
    const impact = enemies.sprites.find(sprite => sprite.koopa?.startsWith('wing'))
    const [popup] = enemies.scorePopups
    const demoted = enemies['slots'][slot]
    assert.ok(popup && impact && demoted && 'shellChain' in demoted)
    assert.equal(demoted.state, star ? 'defeated' : 'walking')
    assert.equal(impact.red === true, id === RedParatroopa)
    const [left, right, ...body] = addresses()
    assert.equal(enemies.scorePopupOamOffset(popup) === left, star)
    const impactOwner = barLater ? tail() : impact
    assert.ok(body.every(address => enemies.linkedTileOwners.get(address) === impactOwner))
    assert.ok([left, right].every(address => enemies.linkedTileOwners.get(address) === (star && !barLater ? popup : impactOwner)))

    stepAt(160)
    assert.deepEqual(attempt.enemyScoreSprites, barLater ? [] : [popup])
    const koopa = enemies.sprites.find(sprite => sprite.koopa)
    assert.ok(koopa?.koopa && (star ? koopa.koopa === 'upsideDownShell' : koopa.koopa.startsWith('walk')))
    assert.equal(koopa.red === true, id === RedParatroopa)
    const [nextLeft, nextRight, ...nextBody] = addresses()
    const nextOwner = barLater ? tail() : koopa
    const [nextPopup] = enemies.scorePopups
    assert.ok(nextPopup && nextBody.every(address => enemies.linkedTileOwners.get(address) === nextOwner))
    assert.ok([nextLeft, nextRight].every(address => enemies.linkedTileOwners.get(address) === (star && !barLater ? nextPopup : nextOwner)))
    stepAt(160)
    assert.deepEqual(attempt.enemyScoreSprites, barLater ? [] : [nextPopup])
    for (let i = 0; i < 3; i++) stepAt(160)
    assert.equal(game.score, star ? 200 : 400)
  }
})

test('Toad and Peach write all six reused entries even when only one column or no artwork is visible', () => {
  for (const [world, castleRescue] of [[0, 'retainer'], [7, 'princess']] as const) {
    for (const barLater of [false, true]) {
      const game = new WorldOneGame({
        ...resolveAreaData(0, 0), areaType: AreaType.Castle, objectData: Uint8Array.of(0xfd),
        enemyData: Uint8Array.of(0x46, 0x9f, 0x87, LongFirebar, 0xa8, RetainerObject, 0xff),
      })
      if (world !== 0) {
        game['currentWorld'] = world
        game['startAttempt'](game.attempt.area, 0, true)
      }
      const { attempt } = game
      const { enemies, player } = attempt
      const stepAt = (camera: number) => {
        attempt.scrollX = camera
        Object.assign(player, { x: camera + 40, y: 128, ySpeed: 0, state: PlayerState.Jumping })
        game.step()
      }
      if (barLater) {
        for (let i = 0; i < 2; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 512 + 16 * i, y: 160 }), true)
      }
      stepAt(50)
      if (barLater) enemies.clearPiranhaPlants()
      stepAt(90)
      stepAt(0)
      assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true)
      stepAt(124)
      const bank = () => attempt['enemySpriteOffsets'][barLater ? 1 : 3]
      const addresses = (base: number) => [0, 4, 8, 12, 16, 20].map(offset => base + offset)
      const initial = bank()
      const tail = enemies.sprites.find(sprite => sprite.firebar)
      assert.ok(tail && addresses(initial).every(address => enemies.linkedTileOwners.get(address) === tail))
      assert.equal(enemies.sprites.some(sprite => sprite.castleRescue), false)

      let previous: { base: number; owner: typeof tail | undefined } = { base: initial, owner: tail }
      for (const x of [256, 255, 216]) {
        stepAt(416 - x)
        assert.ok(addresses(previous.base).every(address => attempt.linkedTileOwners.has(address)
          && attempt.linkedTileOwners.get(address) === previous.owner))
        const base = bank()
        const draw = enemies.sprites.find(sprite => sprite.castleRescue)
        const owner = barLater ? enemies.sprites.find(sprite => sprite.firebar) : draw
        if (x === 256) assert.equal(draw, undefined)
        else {
          assert.ok(draw)
          assert.deepEqual([draw.castleRescue, draw.x, enemies.normalSpriteOamY(draw)], [castleRescue, x, 0xb8])
          const entries = normalEnemyEntries(base, draw.x, draw.y, [])
          assert.deepEqual(entries.map(entry => entry.oamOffset), x === 255 ? [base, base + 8, base + 16] : addresses(base))
        }
        assert.ok(addresses(base).every(address => enemies.linkedTileOwners.has(address)
          && enemies.linkedTileOwners.get(address) === owner))
        previous = { base, owner }
      }
    }
  }
})

test('a small lift writes both halves of a reused bank without compacting hidden decks', () => {
  for (const barLater of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x46, 0x9f, 0x87, LongFirebar, 0xa0, barLater ? SmallLiftDown : SmallLiftUp, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      Object.assign(player, { x: camera + 40, y: 128, ySpeed: 0, state: PlayerState.Jumping })
      game.step()
    }
    if (barLater) {
      for (let i = 0; i < 2; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 512 + 16 * i, y: 160 }), true)
    }
    stepAt(50)
    if (barLater) enemies.clearPiranhaPlants()
    stepAt(90)
    stepAt(0)
    assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true)
    stepAt(124)
    const slot = barLater ? 1 : 3
    const [lift] = enemies.smallLifts
    assert.ok(lift && enemies['slots'][slot] === lift)
    const bank = () => attempt['enemySpriteOffsets'][slot]
    const addresses = (base: number) => [0, 4, 8, 12, 16, 20].map(offset => base + offset)
    let uploadedBase = bank()
    const initial = enemies.sprites.find(sprite => sprite.firebar)
    assert.ok(initial && addresses(uploadedBase).every(address => enemies.linkedTileOwners.get(address) === initial))
    assert.equal(enemies.sprites.some(sprite => sprite.platformTiles === 3), false)
    let previous = addresses(uploadedBase).map(address => enemies.linkedTileOwners.get(address))

    for (const [x, y, expectedDecks] of [
      [256, 64, []], [255, 0, [[128, 12]]], [228, 128, [[128, 0]]], [228, 64, [[64, 0], [192, 12]]],
    ] as const) {
      lift.y = y
      stepAt(lift.x - x)
      assert.ok(addresses(uploadedBase).every((address, i) => attempt.linkedTileOwners.has(address)
        && attempt.linkedTileOwners.get(address) === previous[i]))

      const base = bank()
      const decks = enemies.sprites.filter(sprite => sprite.platformTiles === 3)
      assert.deepEqual(decks.map(deck => [deck.y, enemies.spriteOamOffset(deck)]),
        expectedDecks.map(([deckY, offset]) => [deckY, base + offset]))
      if (x === 255) {
        assert.deepEqual(composePlatformTiles(x, decks[0].y, 3, base + 12), [{ x, y: 128, oamOffset: base + 12 }])
      }
      const bar = enemies.sprites.find(sprite => sprite.firebar)
      assert.ok(bar)
      assert.ok(addresses(base).every((address, i) => {
        const deck = decks.find(sprite => enemies.spriteOamOffset(sprite) === base + (i < 3 ? 0 : 12))
        return enemies.linkedTileOwners.has(address) && enemies.linkedTileOwners.get(address) === (barLater ? bar : deck)
      }))
      uploadedBase = base
      previous = addresses(base).map(address => enemies.linkedTileOwners.get(address))
    }
  }
})

test('a large platform writes the whole reused bank even with four visible tiles or a hidden deck', () => {
  for (const [narrow, barLater] of [[false, false], [true, false], [false, true]] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), areaType: narrow ? AreaType.Castle : AreaType.Ground, objectData: Uint8Array.of(0xfd),
      enemyData: Uint8Array.of(0x46, 0x9f, 0x87, LongFirebar, 0xa8, narrow ? BalancePlatform : LargeLiftUp, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    const stepAt = (camera: number) => {
      attempt.scrollX = camera
      Object.assign(player, { x: camera + 40, y: 128, ySpeed: 0, state: PlayerState.Jumping })
      game.step()
    }
    if (barLater) {
      for (let i = 0; i < 2; i++) assert.equal(enemies.spawnPiranhaPlant({ x: 512 + 16 * i, y: 160 }), true)
    }
    stepAt(50)
    if (barLater) enemies.clearPiranhaPlants()
    stepAt(90)
    stepAt(0)
    assert.equal(enemies.spawnPiranhaPlant({ x: 512, y: 160 }), true)
    stepAt(124)
    const slot = barLater ? 1 : 3
    const [lift] = narrow ? enemies.balanceLifts : enemies.verticalLifts
    assert.ok(lift && enemies['slots'][slot] === lift)
    const bank = () => attempt['enemySpriteOffsets'][slot]
    const addresses = (base: number) => [0, 4, 8, 12, 16, 20].map(offset => base + offset)
    const initialBase = bank()
    const initialTail = enemies.sprites.find(sprite => sprite.firebar)
    assert.ok(initialTail && addresses(initialBase).every(address => enemies.linkedTileOwners.get(address) === initialTail))
    assert.equal(enemies.sprites.some(sprite => sprite.platformTiles), false)
    const cleared = (base: number, owners: typeof enemies.linkedTileOwners) =>
      addresses(base).every(address => owners.has(address) && owners.get(address) === undefined)
    stepAt(lift.x - 256)
    assert.ok(addresses(initialBase).every(address => attempt.linkedTileOwners.get(address) === initialTail))
    assert.equal(enemies.sprites.some(sprite => sprite.platformTiles), false)
    const hiddenBase = bank()
    stepAt(lift.x - 200)
    if (!barLater) assert.ok(cleared(hiddenBase, attempt.linkedTileOwners))
    const base = bank()
    const deck = enemies.sprites.find(sprite => sprite.platformTiles)
    const tail = enemies.sprites.find(sprite => sprite.firebar)
    const tileCount = narrow ? 4 : 6
    assert.ok(deck && tail)
    assert.deepEqual([deck.x, deck.y, deck.platformTiles], [200, lift.y, tileCount])
    assert.ok(addresses(base).every((address, i) => enemies.linkedTileOwners.has(address)
      && enemies.linkedTileOwners.get(address) === (barLater ? tail : i < tileCount ? deck : undefined)))
    if (narrow) {
      lift.y = 0x200
      stepAt(lift.x - 200)
      assert.ok(attempt.linkedTileOwners.get(base) === deck && attempt.linkedTileOwners.get(base + 20) === undefined)
      assert.equal(enemies['slots'][slot], undefined)
      assert.ok(cleared(bank(), enemies.linkedTileOwners), 'balance retirement still clears all six entries')
    }
  }
})

test('a slot-five item replaces long firebar entries only after it stages a draw', () => {
  const base = resolveAreaData(0, 0)
  for (const [x, crossing, surviving] of [
    [84, undefined, [16, 20]], [0, undefined, [20]], [256, undefined, []],
    [84, 'bottom', []], [-73, 'left', []],
  ] as const) {
    const game = new WorldOneGame({
      ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x46, 0x9f, 0xff),
    })
    const { attempt } = game
    const { enemies, player, blockObjects: { powerUp } } = attempt
    for (let slot = 0; slot < 4; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 512 + 16 * slot, y: 160 }), true)
    attempt.scrollX = 65
    player.x = 105
    game.step()
    const [bar] = enemies.longFirebars
    assert.ok(bar)
    assert.equal(enemies['slots'][5], bar)

    attempt.scrollX = 124
    player.x = 164
    game.step()
    const outgoing = enemies.sprites.find(draw => draw.firebar)
    assert.ok(outgoing)
    powerUp.spawn(124 + x, 112, crossing ? 'star' : 'flower')
    assert.equal(enemies['slots'][5], undefined)
    assert.equal(powerUp.occupied, true)
    assert.ok(powerUp['item'])
    powerUp['item'].state = 5
    game.step()
    assert.ok(attempt.enemySprites.includes(outgoing))
    assert.equal(powerUp.sprite, undefined)
    if (crossing === 'bottom') {
      Object.assign(powerUp['item'], { state: 0x80, y: 254, ySpeed: 3 })
    } else if (crossing === 'left') {
      Object.assign(powerUp['item'], { state: 0x80, x: 124 + x + 1, xSpeed: -0x10 })
    }
    game.step()
    assert.equal(attempt.powerUpSprite, undefined)
    assert.equal(powerUp.occupied, !crossing)
    game.step()

    const item = attempt.powerUpSprite
    const firebar = attempt.enemySprites.find(draw => draw.firebar)?.firebar
    assert.ok(item?.oamOffset !== undefined && firebar)
    const bank = item.oamOffset
    assert.equal(item.x, x)
    if (crossing) {
      assert.equal(item.y, crossing === 'bottom' ? 265 : 112)
      assert.deepEqual(composePowerUpTiles(item.x, item.y, bank), [])
      assert.equal(powerUp.sprite, undefined, 'the masked write only uploads once')
    }
    assert.equal(firebar.segments.length, 11, 'the saved link still drives the entire hazard')
    assert.deepEqual(firebar.segments.slice(5).map(({ oamOffset }) => oamOffset), [0, 4, 8, 12, 16, 20].map(n => bank + n))
    assert.deepEqual(firebar.segments.slice(5).flatMap(({ oamOffset }) => {
      assert.ok(oamOffset !== undefined)
      return powerUpOverwritesOam(item.x, item.y, bank, oamOffset) ? [] : [oamOffset - bank]
    }), surviving)
  }
})

test('a hidden spring or growing vine stages its takeover only when the slot dispatches its graphics', () => {
  const base = resolveAreaData(0, 0)
  for (const replacement of ['linkedSpring', 'plainSpring', 'vine'] as const) {
    const game = new WorldOneGame({
      ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x46, 0x9f, 0xff),
    })
    const { attempt } = game
    const { enemies, player } = attempt
    for (let slot = 0; slot < 4; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 512 + 16 * slot, y: 160 }), true)
    attempt.scrollX = 65
    player.x = 105
    game.step()
    assert.equal(enemies.longFirebars[0]?.duplicateSlot, 5)
    attempt.scrollX = 124
    player.x = 164
    game.step()

    if (replacement !== 'vine') {
      if (replacement === 'plainSpring') attempt.blockObjects.powerUp.spawn(208, 112)
      enemies.spawnJumpspring({ x: 384, y: 112 }) // Fully hidden at relative X=260.
      game.step()
      assert.deepEqual(attempt.specialBankWrites, [])
      assert.deepEqual(enemies.specialBankWrites, replacement === 'plainSpring' ? [0xa8] : [])
    } else {
      enemies.spawnVine(208, 112)
      const vine = enemies['slots'][5]
      assert.ok(vine && 'height' in vine)
      vine.height = 6
      game.step()
      assert.deepEqual(enemies.specialBankWrites, [])
      vine.height = 8
      game.step()
      assert.deepEqual(attempt.specialBankWrites, [])
      assert.deepEqual(enemies.specialBankWrites, [0x28])
    }
    const writes = enemies.specialBankWrites.slice()
    game.step()
    const bar = attempt.enemySprites.find(draw => draw.firebar)?.firebar
    assert.ok(bar)
    assert.equal(bar.segments.length, 11)
    assert.deepEqual(attempt.specialBankWrites, writes)
    if (writes.length) assert.equal(bar.segments[5].oamOffset, writes[0])
    else assert.ok(bar.segments[5].oamOffset !== undefined, 'the skipped spring leaves the tail bank intact')
    assert.equal(attempt.enemySprites.some(draw => draw.vineHeight !== undefined), replacement === 'vine')
    assert.equal(attempt.enemySprites.some(draw => draw.jumpspringFrame !== undefined), false)
  }
})

test('a later castle flag clears or reissues an earlier explicit firework request before the next scan', () => {
  for (const reissues of [false, true]) {
    const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf6, 0x96, 0xff))
    const { attempt, attempt: { enemies, player } } = game
    assert.ok(enemies.spawnPiranhaPlant({ x: 640, y: 160 }))
    assert.ok(enemies.spawnPiranhaPlant({ x: 656, y: 160 }))
    attempt['columnStream'].step(32, false)
    game.step()
    game.step()
    assert.equal(enemies.castleFlagSlot, 2)
    enemies['eraseSlot'](0)
    if (reissues) primeRaisedCastleFlag(attempt)
    else attempt.castleFlagTask = 'waiting'
    attempt.fireworksRemaining = 1
    enemies['frenzyTimer'] = 2
    attempt.scrollX = 241
    player.x = 281
    game.step()
    assert.equal(enemies.hasFireworkSlot(0), true, 'the explicit slot stays active despite cooldown')
    assert.equal(enemies['frenzyTimer'], 1)
    assert.equal(attempt.fireworksRemaining, 1)
    assert.deepEqual(attempt['nextFireworkSprites'], [])

    // The freed slot is visited before the flag can dispatch again.
    enemies['eraseSlot'](1)
    game.step()
    assert.equal(enemies.hasFireworkSlot(1), reissues)
    assert.equal(attempt.fireworksRemaining, reissues ? 0 : 1)
    assert.equal(enemies['frenzyTimer'], reissues ? 0x20 : 0)
    assert.equal(attempt.castleFlagTask, reissues ? 'areaEndDelay' : 'waiting')
    assert.deepEqual(attempt['nextFireworkSprites'].map(({ x, y, frame }) => [x, y, frame]), [[255, 96, 0]])

    game.step()
    const staged = attempt['nextFireworkSprites']
    assert.deepEqual(staged.map(({ x, y, frame }) => [x, y, frame]),
      reissues ? [[255, 96, 0], [95, 96, 0]] : [[255, 96, 0]])
    if (reissues) assert.notEqual(staged[0].oamOffset, staged[1].oamOffset)
    game.step()
    assert.deepEqual(attempt.uploadedFireworkSprites, staged)
  }
})

test('a castle flag clears a running fish frenzy but does not erase the active fish or clear a queued request', () => {
  const game = streamedCastleFlagFixture(false)
  const { attempt, attempt: { enemies } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  assert.equal(enemies.castleFlagSlot, 0)

  enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
  game.step()
  const [fish] = enemies.flyingCheepCheeps
  assert.ok(fish, 'the one-shot queue survives flag dispatch')
  assert.equal(enemies['slots'][1], fish)
  Object.assign(fish, { x: 260, y: 100 })
  enemies['frenzyTimer'] = 1
  game.step()
  assert.deepEqual(enemies.flyingCheepCheeps, [fish], 'later empty slots do not consume the old buffer')
  assert.equal(enemies['frenzyTimer'], 0)
  const staged = enemies.sprites[0]
  assert.ok(staged?.fishFrame !== undefined)
  assert.deepEqual([staged.x, staged.y], [100, 108])
  game.step()
  assert.deepEqual(attempt.enemySprites, [staged])
  assert.deepEqual(enemies.flyingCheepCheeps, [fish])
})

test('a queued stop cancels the raised flag’s request before the next free slot', () => {
  const game = streamedCastleFlagFixture(false)
  const { attempt, attempt: { enemies } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  assert.equal(enemies.castleFlagSlot, 0)

  primeRaisedCastleFlag(attempt)
  attempt.fireworksRemaining = 1
  enemies.queueAreaFrenzy(Stop_Frenzy)
  game.step()
  assert.equal(attempt.fireworksRemaining, 1)
  assert.equal(enemies['slots'][1], undefined, 'the stop clears its own slot')
  assert.equal(enemies.hasFireworkSlot(2), false)
  assert.equal(enemies['frenzyTimer'], 0)
  game.step()
  assert.equal(enemies.hasFireworkSlot(1), true, 'the flag can request a fresh burst on its next dispatch')
  assert.deepEqual(attempt['nextFireworkSprites'], [])
  assert.equal(attempt.fireworksRemaining, 0)
})

test('a cooldown-rejected fish record supersedes the flag request even before the next flag dispatch', () => {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf6, 0x80 | FlyCheepCheepFrenzy, 0xff))
  const { attempt, attempt: { enemies, player } } = game
  assert.ok(enemies.spawnPiranhaPlant({ x: 640, y: 160 }))
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  assert.equal(enemies.castleFlagSlot, 1)

  primeRaisedCastleFlag(attempt)
  attempt.fireworksRemaining = 1
  attempt.scrollX = 241
  player.x = 281
  enemies['frenzyTimer'] = 2
  game.step()
  const [rejected] = enemies.flyingCheepCheeps
  assert.ok(rejected)
  assert.equal(enemies['slots'][2], rejected)
  assert.deepEqual([rejected.x, rejected.y, rejected.boundBoxControl], [496, 104, 0])
  assert.equal(enemies['frenzyTimer'], 1)

  enemies['eraseSlot'](0)
  game.step()
  const [spawned, active] = enemies.flyingCheepCheeps
  assert.ok(spawned)
  assert.equal(enemies['slots'][0], spawned)
  assert.equal(active, rejected)
  assert.ok(enemies['frenzyTimer'] > 0)
  assert.equal(attempt.fireworksRemaining, 1)
  assert.deepEqual(attempt['nextFireworkSprites'], [])
})

test('a fatal Bowser fireball clears the recurring fish request, not active fish or the area queue', () => {
  for (const mode of ['nonfatal', 'fatal', 'fatal-with-queue'] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0xad, 0xff), flatGround())
    const player = new MarioPlayer(140, 176)
    enemies.step(50, 0)
    const boss = enemies.bowser
    assert.ok(boss)
    const fatal = mode !== 'nonfatal'
    Object.assign(boss, { bodyControls: 0x80, movingDirection: Right_Dir, hitPoints: fatal ? 1 : 2 })
    enemies.queueAreaFrenzy(FlyCheepCheepFrenzy)
    enemies.step(100, 0, player)
    const [fish] = enemies.flyingCheepCheeps
    assert.ok(fish)
    Object.assign(fish, { x: 200, y: 100 })
    enemies['frenzyTimer'] = 1
    if (mode === 'fatal-with-queue') enemies.queueAreaFrenzy(BBill_CCheep_Frenzy)
    assert.equal(enemies['hasFrenzyRequest'], true)

    assert.equal(enemies.hitByFireball(324, 122, 100, player.x), true)
    assert.equal(boss.hitPoints, fatal ? 0 : 1)
    assert.equal(enemies['hasFrenzyRequest'], !fatal)
    assert.equal(enemies['frenzyTimer'], 1)
    enemies.step(100, 0, player)
    assert.deepEqual(enemies.flyingCheepCheeps, [fish])
    assert.equal(enemies.frenzyBills.length, mode === 'fatal-with-queue' ? 1 : 0)
    assert.equal(enemies['frenzyTimer'], mode === 'fatal-with-queue' ? 0x20 : 0)
  }
})

test('a fatal linked-rear shot clears a pending firework request without taking the flag’s count', () => {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf8, 0xad, 0xff))
  const { attempt, attempt: { enemies, player } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  attempt.scrollX = 241
  player.x = 281
  game.step()
  const boss = enemies.bowser
  assert.ok(boss)
  Object.assign(boss, { x: 480, y: 128, bodyControls: 0x80, movingDirection: Right_Dir, hitPoints: 1 })
  enemies.step(241, 0, player)
  primeRaisedCastleFlag(attempt)
  attempt.fireworksRemaining = 1
  enemies['frenzyTimer'] = 2
  enemies['stepSlots'](1, 241, 0, player, false, true, 40)
  assert.equal(enemies['fireworkRequested'], true)

  assert.equal(enemies.hitByFireball(468, 157, 241, player.x), true)
  assert.equal(boss.disguise, Goomba)
  assert.equal(enemies['hasFrenzyRequest'], false)
  assert.equal(attempt.fireworksRemaining, 1)
  assert.equal(enemies['frenzyTimer'], 1)

  game.step()
  assert.equal(enemies.hasFireworkSlot(3), true, 'the flag can issue a new request on its next dispatch')
  assert.equal(attempt.fireworksRemaining, 0)
})

test('Bowser clears an earlier fireworks request and only replaces it on a mouth close', () => {
  for (const breath of ['counting', 'opening', 'closing'] as const) {
    const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf8, 0xad, 0xff))
    const { attempt, attempt: { enemies, player } } = game
    attempt['columnStream'].step(32, false)
    game.step()
    game.step()
    assert.equal(enemies.castleFlagSlot, 0)
    attempt.scrollX = 241
    player.x = 281
    game.step()
    const boss = enemies.bowser
    assert.ok(boss)
    assert.deepEqual([boss.frontSlot, boss.rearSlot], [1, 2])

    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    Object.assign(boss, { x: 440, y: 120, bodyControls: breath === 'closing' ? 0x80 : 0, fireBreathTimer: breath === 'counting' ? 2 : 1 })
    const cues = game.step()
    assert.equal(attempt.fireworksRemaining, 1, 'Bowser clears the earlier request before slot 3')
    assert.equal(enemies.hasFireworkSlot(3), false)
    assert.equal(boss.flameRequested, breath === 'closing')
    assert.equal(cues?.noise, breath === 'closing' ? Sfx_BowserFlame : undefined)
    if (breath === 'closing') {
      const [flame] = enemies.bowserFlames
      assert.ok(flame)
      assert.equal(enemies['slots'][3], flame)
      assert.deepEqual([flame.x, flame.y], [(boss.x & ~0xff) | ((boss.x - 14) & 0xff), (boss.y + 8) & 0xff])
      assert.equal(enemies.sprites.some(sprite => sprite.bowserFlame), false, 'initialization does not draw')
      game.step()
      const draw = enemies.sprites.find(sprite => sprite.bowserFlame)
      assert.ok(draw)
      game.step()
      assert.ok(attempt.enemySprites.includes(draw))
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
    } else {
      assert.deepEqual(enemies.bowserFlames, [])
    }
  }
})

test('moving Lakitu replaces an earlier fireworks request but frozen or defeated Lakitu leaves it alone', () => {
  for (const mode of ['chasing', 'retreating', 'frozen', 'defeated'] as const) {
    const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf6, 0x80 | Lakitu, 0xff))
    const { attempt, attempt: { enemies, player } } = game
    attempt['columnStream'].step(32, false)
    game.step()
    game.step()
    assert.equal(enemies.castleFlagSlot, 0)
    attempt.scrollX = 241
    player.x = 281
    game.step()
    const [lakitu] = enemies.lakitus
    assert.ok(lakitu && enemies['slots'][1] === lakitu)

    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    Object.assign(lakitu, { x: 360, y: 100, retreating: mode === 'retreating', defeated: mode === 'defeated' })
    if (mode === 'frozen') player.growFromMushroom()
    game.step()
    const firework = mode === 'frozen' || mode === 'defeated'
    assert.equal(enemies.hasFireworkSlot(2), firework, mode)
    assert.equal(attempt.fireworksRemaining, firework ? 0 : 1, mode)
    assert.equal(enemies['frenzyTimer'], firework ? 0x20 : mode === 'chasing' ? 0x80 : 0, mode)
    assert.deepEqual(attempt['nextFireworkSprites'], [])
    if (mode === 'chasing') {
      const [egg] = enemies.spinies
      assert.ok(egg && enemies['slots'][2] === egg)
      assert.deepEqual([egg.x, egg.y, egg.state], [lakitu.x, 92, 'egg'])
      assert.equal(enemies.sprites.some(sprite => sprite.spiny), false, 'initialization does not draw')
      game.step()
      const staged = enemies.sprites.find(sprite => sprite.spiny?.egg)
      assert.ok(staged)
      game.step()
      assert.ok(attempt.enemySprites.includes(staged))
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
    } else {
      assert.deepEqual(enemies.spinies, [])
    }
  }
})

test('a Lakitu record rejected by fireworks blocks later slots until it qualifies or scrolls past', () => {
  for (const skip of [false, true]) {
    const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf6, 0x80 | Lakitu, 0xff))
    const { attempt, attempt: { enemies, player } } = game
    attempt['columnStream'].step(32, false)
    game.step()
    game.step()
    assert.equal(enemies.castleFlagSlot, 0)

    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    attempt.scrollX = 241
    player.x = 281
    for (let tick = 0; tick < 2; tick++) {
      game.step()
      assert.deepEqual(enemies.lakitus, [])
      assert.deepEqual(attempt.fireworkSprites, [])
      assert.equal(attempt.fireworksRemaining, 1, 'no later slot reaches the terminator')
      assert.equal(enemies['frenzyTimer'], 0)
    }

    if (skip) {
      attempt.scrollX++
      player.x++
    } else {
      attempt.castleFlagTask = 'waiting'
    }
    game.step()
    if (skip) {
      assert.deepEqual(enemies.lakitus, [])
      assert.equal(enemies.hasFireworkSlot(1), false, 'the first free slot skips the old record')
      assert.equal(enemies.hasFireworkSlot(2), true, 'the next slot reaches the terminator')
      assert.equal(attempt.fireworksRemaining, 0)
      assert.deepEqual(attempt['nextFireworkSprites'], [])
      game.step()
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
      const [staged] = attempt['nextFireworkSprites']
      assert.deepEqual(staged, { x: 94, y: 96, frame: 0, oamOffset: attempt['enemySpriteOffsets'][2] })
      game.step()
      assert.deepEqual(attempt.uploadedFireworkSprites, [staged])
    } else {
      const [lakitu] = enemies.lakitus
      assert.ok(lakitu && enemies['slots'][1] === lakitu)
      assert.deepEqual([lakitu.x, lakitu.y], [496, 104], 'the page-select bit was applied only once')
      assert.equal(attempt.fireworksRemaining, 1)
      assert.deepEqual(attempt.fireworkSprites, [])
      assert.equal(enemies.sprites.some(sprite => sprite.lakitu), false, 'initialization does not draw')
    }
  }
})

test('a cooldown-rejected Spiny record replaces fireworks and advances to the next record', () => {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf6, 0x80 | Spiny, 0xf6, Goomba, 0xff))
  const { attempt, attempt: { enemies, player } } = game
  assert.ok(enemies.spawnPiranhaPlant({ x: 640, y: 160 }))
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  assert.equal(enemies.castleFlagSlot, 1)

  primeRaisedCastleFlag(attempt)
  attempt.fireworksRemaining = 1
  attempt.scrollX = 241
  player.x = 281
  enemies['frenzyTimer'] = 2
  game.step()
  const [spiny] = enemies.spinies
  assert.ok(spiny && enemies['slots'][2] === spiny)
  assert.deepEqual([spiny.x, spiny.y, spiny.state, spiny.boundBoxControl], [496, 104, 'walking', 0])
  const goomba = enemies['slots'][3]
  assert.ok(goomba && typeof goomba === 'object' && 'id' in goomba && goomba.id === Goomba)
  assert.equal(enemies['frenzyTimer'], 1)
  assert.equal(enemies.sprites.some(sprite => sprite.spiny), false, 'initialization does not draw')

  enemies['eraseSlot'](0)
  attempt.scrollX = 256
  player.x = 296
  game.step()
  assert.equal(enemies['frenzyTimer'], 0x80, 'the earlier slot reaches the Spiny request, not fireworks')
  assert.equal(enemies['lakituReappearCount'], 1)
  assert.equal(enemies['slots'][0], undefined, 'the fallback did not activate itself')
  assert.equal(attempt.fireworksRemaining, 1)
  assert.deepEqual(spiny.collisionBox, { left: 498, top: 112, right: 510, bottom: 136 })
  const staged = enemies.sprites.find(sprite => sprite.spiny)
  assert.deepEqual([staged?.x, staged?.y, staged?.spiny?.egg], [240, 112, false])
  assert.equal(attempt.enemySprites.some(sprite => sprite.spiny), false)
  game.step()
  assert.ok(staged && attempt.enemySprites.includes(staged))
  assert.deepEqual(attempt.uploadedFireworkSprites, [])
})

test('an explicit Spiny launch uses the record slot and only replaces its position for an eligible throw', () => {
  for (const playerY of [0x2b, 0x2c]) {
    const player = new MarioPlayer(105, playerY)
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x80 | Lakitu, 0x56, Spiny, 0xff), flatGround())
    enemies.step(20, 0, player)
    const [lakitu] = enemies.lakitus
    assert.ok(lakitu)
    enemies['retiredEnemyMotion'][1] = {
      x: 0, y: 0, xSpeed: -8, xPositionFraction: 0xc0, ySpeed: -2, yMoveForce: 0x40,
      yPositionFraction: 0x80, movingDirection: 2, boundBoxControl: 3,
    }
    enemies.step(65, 0, player)
    const [spiny] = enemies.spinies
    assert.ok(spiny && enemies['slots'][1] === spiny)
    assert.equal(enemies['frenzyTimer'], 0x80, 'the timer reloads even when the height gate rejects the throw')
    assert.deepEqual([spiny.xPositionFraction, spiny.yPositionFraction], [0xc0, 0x80])
    assert.deepEqual([spiny.x, spiny.y, spiny.state, spiny.boundBoxControl, spiny.xSpeed, spiny.ySpeed, spiny.yMoveForce, spiny.movingDirection],
      playerY === 0x2c ? [lakitu.x, lakitu.y - 8, 'egg', 9, 0, -3, 0, 1] : [336, 104, 'walking', 3, -8, -2, 0x40, 2])
  }
})

test('explicit and fallback Spiny eggs retain the reused slot’s fractions through flight and hatching', () => {
  for (const explicit of [false, true]) {
    for (const retained of [false, true]) {
      const data = Uint8Array.of(0x48, 0x80 | Lakitu, 0x59, RedParatroopa, ...(explicit ? [0x76, Spiny] : []), 0xff)
      const enemies = new EnemySystem(data, flatGround())
      const player = new MarioPlayer(180, 176)
      enemies.step(50, 0, player)
      const [previous] = enemies.redParatroopas
      assert.ok(previous && enemies['slots'][1] === previous)
      const xFraction = retained ? 0xc0 : 0
      const yFraction = retained ? 0xff : 0
      Object.assign(previous, { xPositionFraction: xFraction, yPositionFraction: yFraction,
        xSpeed: 16, ySpeed: 2, yMoveForce: 48 })
      enemies['eraseSlot'](1)
      const [lakitu] = enemies.lakitus
      Object.assign(lakitu, { y: 104 })

      const step = () => enemies.step(80, 0, player)
      step()
      const [egg] = enemies.spinies
      assert.ok(egg && enemies['slots'][1] === egg)
      const launchX = egg.x
      assert.deepEqual([launchX, egg.y, egg.xSpeed, egg.ySpeed, egg.yMoveForce], [lakitu.x, 96, 0, -3, 0])
      assert.deepEqual([egg.xPositionFraction, egg.yPositionFraction], [xFraction, yFraction])
      assert.equal(enemies.sprites.some(sprite => sprite.spiny), false)
      step()
      assert.equal(egg.y, 93)
      step()
      assert.equal(egg.y, retained ? 91 : 90)
      step()
      assert.equal(enemies.sprites.find(sprite => sprite.spiny)?.y, retained ? 99 : 98)

      for (let age = 3; age < 120 && egg.state === 'egg'; age++) {
        assert.deepEqual([egg.x, egg.xPositionFraction], [launchX, xFraction])
        step()
      }
      assert.equal(egg.state, 'walking')
      assert.equal(enemies.sprites.find(sprite => sprite.spiny)?.spiny?.egg, true, 'the hatch tick draws before walking')
      assert.equal(Math.abs(egg.xSpeed), 8)
      assert.equal(egg.x, launchX + Number(retained) - Number(egg.xSpeed < 0), 'the hatch step uses the retained X fraction')
    }
  }
})

test('a Spiny record reserves its slot during the seventh missing-Lakitu attempt', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x46, 0x80 | Spiny, 0xff), flatGround())
  for (let i = 0; i < 4; i++) assert.ok(enemies.spawnPiranhaPlant({ x: 320 + i * 16, y: 160 }))
  enemies['lakituReappearCount'] = 6
  enemies.step(65, 0)
  assert.ok(enemies.spinies[0] && enemies['slots'][4] === enemies.spinies[0])
  assert.equal(enemies['lakituReappearCount'], 7)
  assert.equal(enemies['frenzyTimer'], 0x80)
  assert.deepEqual(enemies.lakitus, [])

  enemies['eraseSlot'](3)
  enemies['frenzyTimer'] = 1
  enemies.step(82, 0)
  assert.ok(enemies.lakitus[0] && enemies['slots'][3] === enemies.lakitus[0])
  assert.equal(enemies['lakituReappearCount'], 0)
})

test('an explicit $13 holds its slot through the left bound and delays a pending firework', () => {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf6, 0x80 | DummyEnemy, 0xff))
  const { attempt, attempt: { enemies, player, blockObjects } } = game
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  assert.equal(enemies.castleFlagSlot, 0)
  for (const x of [560, 576, 592]) assert.ok(enemies.spawnPiranhaPlant({ x, y: 160 }))
  const step = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step()
  }
  blockObjects.powerUp.spawn(550, 128, 'flower')
  primeRaisedCastleFlag(attempt)
  attempt.fireworksRemaining = 1
  step(241)
  const dummy = enemies['slots'][4]
  assert.ok(dummy && typeof dummy === 'object' && 'id' in dummy && dummy.id === DummyEnemy && 'x' in dummy && 'y' in dummy)
  assert.deepEqual([dummy.x, dummy.y], [496, 104])
  assert.equal(enemies.sprites.some(sprite => sprite.dummy), false)
  assert.equal(attempt.fireworksRemaining, 1)

  step(340)
  const staged = enemies.sprites.find(sprite => sprite.dummy)
  assert.deepEqual([staged?.x, staged?.y], [156, 104])
  assert.equal(attempt.enemySprites.some(sprite => sprite.dummy), false)
  step(568)
  assert.ok(staged && attempt.enemySprites.includes(staged))
  assert.equal(enemies['slots'][4], dummy, 'the left retention bound is inclusive')
  assert.deepEqual([dummy.x, dummy.y], [496, 104], 'the normal pass does not move the dummy')
  assert.equal(attempt.fireworksRemaining, 1)
  step(569)
  assert.equal(enemies['slots'][4], undefined)
  assert.equal(attempt.fireworksRemaining, 1, 'erasure does not redispatch the current slot')
  step(569)
  assert.equal(enemies.hasFireworkSlot(4), true)
  assert.equal(attempt.fireworksRemaining, 0)
})

test('explicit $19 and $1a still block fireworks after scrolling past the ordinary bounds', () => {
  for (const id of [0x19, 0x1a]) {
    const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf6, 0x80 | id, 0xff))
    const { attempt, attempt: { enemies, player, blockObjects } } = game
    attempt['columnStream'].step(32, false)
    game.step()
    game.step()
    assert.equal(enemies.castleFlagSlot, 0)
    for (const x of [560, 576, 592]) assert.ok(enemies.spawnPiranhaPlant({ x, y: 160 }))
    blockObjects.powerUp.spawn(550, 128, 'flower')
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    const residue = {
      x: 320, y: 90, xSpeed: -8, xPositionFraction: 0x80, ySpeed: -2, yMoveForce: 0x40,
      yPositionFraction: 0x20, movingDirection: 2, boundBoxControl: 3,
    }
    enemies['retiredEnemyMotion'][4] = residue

    const step = (camera: number) => {
      attempt.scrollX = camera
      player.x = camera + 40
      game.step()
    }
    step(241)
    const reservation = enemies['slots'][4]
    assert.ok(reservation && typeof reservation === 'object' && 'id' in reservation && 'x' in reservation && 'y' in reservation)
    assert.deepEqual([reservation.id, reservation.x, reservation.y], [id, 496, 96])
    for (const camera of [340, 569, 569]) {
      step(camera)
      assert.equal(enemies['slots'][4], reservation)
      assert.equal(attempt.fireworksRemaining, 1)
      assert.deepEqual(attempt['nextFireworkSprites'], [])
      assert.ok(enemies.sprites.every(sprite => enemies.spriteOamOffset(sprite) !== attempt['enemySpriteOffsets'][4]))
    }

    enemies.clearPiranhaPlants()
    step(569)
    assert.equal(enemies.hasFireworkSlot(1), true, 'the request was not cleared by the no-run record')
    assert.equal(enemies['slots'][4], reservation)
    assert.equal(attempt.fireworksRemaining, 0)
    enemies['clearOrdinaryEnemies']()
    assert.equal(enemies['slots'][4], undefined)
    assert.deepEqual(enemies['retiredEnemyMotion'][4], { ...residue, x: 496, y: 96 })
  }
})

test('a no-run record advances the stream without replacing an earlier long firebar tail write', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x46, 0x80 | LongFirebar, 0x86, 0x1a, 0x86, Goomba, 0xff),
  })
  const { attempt, attempt: { enemies, player } } = game
  const step = (camera: number) => {
    attempt.scrollX = camera
    player.x = camera + 40
    game.step()
  }
  step(50)
  assert.equal(enemies.longFirebars[0]?.duplicateSlot, 1)
  enemies['eraseSlot'](1)
  step(90)
  const reservation = enemies['slots'][1]
  const goomba = enemies['slots'][2]
  assert.ok(reservation && typeof reservation === 'object' && 'id' in reservation && reservation.id === 0x1a)
  assert.ok(goomba && typeof goomba === 'object' && 'id' in goomba && goomba.id === Goomba, 'the next slot consumes the following record')

  step(180)
  const bar = enemies.sprites.find(sprite => sprite.firebar)
  const bank = attempt['enemySpriteOffsets'][1]
  assert.ok(bar && [0, 4, 8, 12, 16, 20].every(offset => enemies.linkedTileOwners.get(bank + offset) === bar))
  assert.equal(enemies['slots'][1], reservation)
  step(180)
  assert.ok(attempt.enemySprites.includes(bar))
  assert.ok([0, 4, 8, 12, 16, 20].every(offset => attempt.linkedTileOwners.get(bank + offset) === bar))
})

test('no-run records consume a shot only at the previous unmasked screen-relative box', () => {
  for (const id of [BBill_CCheep_Frenzy, 0x19, 0x1a]) {
    for (const masked of [false, true]) {
      const noise: number[] = []
      const enemies = new EnemySystem(Uint8Array.of(0x48, 0x80 | Goomba, 0xc6, id, 0xff), flatGround(), 0,
        cue => noise.push(cue))
      enemies.step(65, 0)
      enemies.step(100, 0)
      const walker = enemies['slots'][0]
      assert.ok(walker && typeof walker === 'object' && 'y' in walker)
      if (masked) {
        walker.y = 240
        enemies.step(100, 0)
        assert.equal(enemies['slots'][0], walker)
      }
      enemies['eraseSlot'](0)
      assert.equal(enemies.hitByFireball(315, 150, 100, 140), false, 'the saved box alone does not activate a slot')

      if (id === BBill_CCheep_Frenzy) enemies['frenzyTimer'] = 2
      enemies.step(161, 0)
      const reservation = enemies['slots'][0]
      assert.ok(reservation && typeof reservation === 'object' && 'id' in reservation && 'x' in reservation && 'y' in reservation)
      assert.deepEqual([reservation.id, reservation.x, reservation.y], [id, 448, 96])
      if (id === BBill_CCheep_Frenzy) enemies.queueAreaFrenzy(Stop_Frenzy)
      enemies.step(210, 0)
      assert.equal(enemies.hitByFireball(320, 150, 210, 250), false, 'the old world position does not follow the camera')
      assert.equal(enemies.hitByFireball(440, 96, 210, 250), false, 'the new position does not refresh the box')
      assert.equal(enemies.hitByFireball(424, 150, 210, 250), false)
      assert.equal(enemies.hitByFireball(425, 150, 210, 250), !masked, 'the saved screen-space edge is inclusive')
      assert.equal(enemies['slots'][0], reservation)
      assert.deepEqual(enemies.scorePopups, [])
      assert.deepEqual(noise, [])
    }
  }
})

test('a shot hitting a higher no-run slot still defeats the lower walker in the same scan', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x80 | Goomba, 0x48, Goomba, 0xc6, 0x19, 0xff), flatGround())
  enemies.step(65, 0)
  enemies.step(100, 0)
  const walker = enemies['slots'][0]
  assert.ok(walker && typeof walker === 'object' && 'state' in walker)
  enemies['eraseSlot'](1)
  enemies.step(161, 0)
  const reservation = enemies['slots'][1]
  assert.ok(reservation && typeof reservation === 'object' && 'id' in reservation && reservation.id === 0x19)
  enemies.step(100, 0)
  assert.equal(enemies.hitByFireball(320, 150, 100, 140), true)
  assert.equal(enemies['slots'][1], reservation)
  assert.equal(walker.state, 'defeated')
})

test('ordinary initialization masks an inherited box before the new actor draws', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x80 | Goomba, 0xa6, Goomba, 0xe6, 0x1a, 0xff), flatGround())
  enemies.step(65, 0)
  enemies.step(100, 0)
  enemies['eraseSlot'](0)
  enemies.step(130, 0)
  const intermediate = enemies['slots'][0]
  assert.ok(intermediate && typeof intermediate === 'object' && 'id' in intermediate && intermediate.id === Goomba)
  enemies['eraseSlot'](0)
  enemies.step(180, 0)
  const reservation = enemies['slots'][0]
  assert.ok(reservation && typeof reservation === 'object' && 'id' in reservation && reservation.id === 0x1a)
  assert.equal(enemies.hitByFireball(395, 150, 180, 220), false)
})

test('an inherited small-lift box keeps the deck selected before movement', () => {
  for (const [camera, playerX, playerY, frozen, savedY] of [
    [100, 338, 32, false, 64], [100, 338, 160, false, 192],
    [100, 338, 176, false, 192], [100, 140, 160, false, 64],
    [100, 338, 160, true, 64], [92, 338, 160, false, 64],
    [76, 338, 160, false, undefined],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x44, 0x80 | SmallLiftUp, 0xc6, 0x19, 0xff), flatGround())
    enemies.step(50, 0)
    const lift = enemies.smallLifts[0]
    assert.ok(lift)
    const player = new MarioPlayer(playerX, playerY)
    player.state = PlayerState.Falling
    player.ySpeed = 2
    if (frozen) player.growFromMushroom()
    enemies.step(camera, 0, player)
    if (!frozen) assert.equal(lift.y, 63)
    enemies['eraseSlot'](0)
    enemies.step(161, 0)
    const reservation = enemies['slots'][0]
    assert.ok(reservation && typeof reservation === 'object' && 'id' in reservation && reservation.id === 0x19)
    const shotX = 161 + Math.min(lift.x - camera, 247)
    for (const deckY of [64, 192]) {
      assert.equal(enemies.hitByFireball(shotX, deckY + 6, 161, 201), deckY === savedY,
        `camera=${camera}, player=(${playerX},${playerY}), frozen=${frozen}`)
    }
  }
})

test('a large lift replaces the saved box before moving without replacing the inherited mask', () => {
  for (const [area, masked, width] of [
    [AreaType.Ground, false, 48], [AreaType.Castle, false, 32], [AreaType.Ground, true, 48],
  ] as const) {
    const enemies = new EnemySystem(Uint8Array.of(0x48, 0x80 | Goomba, 0xa6, LargeLiftUp, 0x36, 0x9a, 0xff),
      flatGround(), 0, undefined, area)
    enemies.step(65, 0)
    enemies.step(100, 0)
    const walker = enemies['slots'][0]
    assert.ok(walker && typeof walker === 'object' && 'y' in walker)
    if (masked) {
      walker.y = 240
      enemies.step(100, 0)
    }
    enemies['eraseSlot'](0)
    enemies.step(130, 0)
    const lift = enemies['slots'][0]
    assert.ok(lift && typeof lift === 'object' && 'x' in lift && 'y' in lift)
    assert.deepEqual([lift.x, lift.y], [428, 96])
    enemies.step(240, 0)
    assert.equal(lift.y, 95)
    enemies['eraseSlot'](0)
    enemies.step(270, 0)
    const reservation = enemies['slots'][0]
    assert.ok(reservation && typeof reservation === 'object' && 'id' in reservation && reservation.id === 0x1a)
    const right = 270 + 428 - 240 + width
    assert.equal(enemies.hitByFireball(right, 109, 270, 310), !masked, 'includes the pre-move lower-right edge')
    assert.equal(enemies.hitByFireball(right + 1, 109, 270, 310), false)
    assert.equal(enemies.hitByFireball(right, 110, 270, 310), false)
    assert.equal(enemies.hitByFireball(493, 150, 270, 310), false, 'the walker box was replaced')
  }
})

test('live small lifts consume both shots on an even tick at the saved second deck', () => {
  for (const id of [SmallLiftUp, SmallLiftDown]) {
    const blocks = flatGround()
    const player = new MarioPlayer(338, 160)
    Object.assign(player, { big: true, status: 'fire', ySpeed: 2, state: PlayerState.Falling })
    const enemies = new EnemySystem(Uint8Array.of(0x44, 0x80 | id, 0xff), blocks, 0, cue => player.queueSquareOneCue(cue))
    const shots = new FireballSystem(blocks, enemies)
    enemies.step(50, 0)
    assert.equal(enemies.hitByFireball(434, 198, 210, player.x), false, 'the lift has not saved a box yet')
    enemies.step(100, 0, player)
    const [lift] = enemies.smallLifts
    assert.ok(lift)
    assert.equal(player.state, PlayerState.Grounded)
    const riderState = [player.x, player.y, player.ySpeed, lift.y, lift.yPositionFraction]
    assert.equal(enemies.hitByFireball(434, 64, 210, player.x), false, 'only the last tested deck can be hit')
    for (const [index, shot] of shots['slots'].entries()) Object.assign(shot, { state: 1, x: 434 + index, y: 198 })

    shots.step(3, 210, undefined, player)
    assert.deepEqual(shots['slots'].map(shot => shot.state), [1, 1])
    shots.step(4, 210, undefined, player)
    assert.deepEqual(shots['slots'].map(shot => shot.state), [0x80, 0x80])
    assert.deepEqual(shots.sprites.map(sprite => sprite.kind), ['fireball', 'fireball'])
    shots.step(5, 210, undefined, player)
    assert.deepEqual(shots.sprites.map(sprite => sprite.kind), ['explosion', 'explosion'])
    assert.equal(enemies.smallLifts[0], lift)
    assert.deepEqual([player.x, player.y, player.ySpeed, lift.y, lift.yPositionFraction], riderState)
    assert.equal(enemies.score, 0)
    assert.deepEqual(enemies.scorePopups, [])
    assert.equal(player.takeSquareOneCue(), undefined)
  }
})

test('small lifts use the saved mask while large lifts remain excluded from shots', () => {
  for (const id of [SmallLiftDown, LargeLiftUp]) {
    const enemies = new EnemySystem(Uint8Array.of(0x44, 0x80 | id, 0xff), flatGround())
    enemies.step(50, 0)
    enemies.step(84, 0)
    assert.equal(enemies.hitByFireball(457, 64, 210, 250), id === SmallLiftDown,
      'relative X=248 retains an unmasked box, but the large-platform ID is skipped')
    enemies.step(76, 0)
    assert.equal(enemies.hitByFireball(457, -1, 210, 250), false, 'the $ff sentinel cannot hit while masked')
  }
})

test('firebar fronts consume shots at inherited unmasked boxes without taking damage', () => {
  for (const id of [FirstShortFirebar, LongFirebar]) {
    for (const masked of [false, true]) {
      const cues: number[] = []
      const enemies = new EnemySystem(Uint8Array.of(0x48, 0x80 | Goomba, 0xc6, id, 0xff),
        flatGround(), 0, cue => cues.push(cue))
      enemies.step(65, 0)
      enemies.step(100, 0)
      const walker = enemies['slots'][0]
      assert.ok(walker && typeof walker === 'object' && 'y' in walker)
      if (masked) {
        walker.y = 240
        enemies.step(100, 0)
      }
      enemies['eraseSlot'](0)
      enemies.step(161, 0)
      enemies.step(210, 0)
      const bar = enemies.sprites.find(sprite => sprite.firebar)
      assert.ok(bar)
      assert.deepEqual([bar.x, bar.y], [242, 100])
      assert.equal(enemies.hitByFireball(445, 100, 210, 250), false, 'the visible pivot does not write a box')
      assert.equal(enemies.hitByFireball(425, 150, 210, 250), !masked)
      assert.equal(enemies.hitByFireball(425, 150, 210, 250), !masked, 'a front hit does not defeat it')
      assert.deepEqual(cues, [])
      assert.deepEqual(enemies.scorePopups, [])
    }
  }
})

test('a long firebar duplicate is hit as a retained Koopa without stopping the bar', () => {
  const cues: number[] = []
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x80 | Goomba, 0x69, Goomba, 0xc6, LongFirebar, 0x36, 0x80 | LongFirebar, 0xff),
    flatGround(), 0, cue => cues.push(cue))
  const offsets = Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8)
  const step = (camera: number) => enemies.step(camera, 0, undefined, false, true, 0, undefined, 0, undefined, offsets, 0xe8)
  step(65)
  step(115)
  enemies['eraseSlot'](0)
  enemies['eraseSlot'](1)
  step(161)
  const [bar] = enemies.longFirebars
  assert.ok(bar && bar.duplicateSlot === 1)
  assert.equal(enemies.hitByFireball(442, 166, 210, 250), true)
  assert.equal(enemies.hitByFireball(442, 166, 210, 250), false, 'only the linked tail is defeated by the first shot')
  assert.deepEqual(cues, [Sfx_EnemySmack])
  step(210)
  assert.equal(enemies.sprites.filter(sprite => sprite.firebar).length, 1)
  assert.equal(enemies.sprites[0].firebar?.segments.length, 11)
  const [popup] = enemies.scorePopups
  assert.deepEqual(popup, { x: 238, y: 85, scoreCode: 2 }, 'uses the tail coordinates copied before the pivot shift')
  assert.equal(enemies.scorePopupOamOffset(popup), offsets[1])
  assert.equal(enemies.linkedTileOwners.get(offsets[1]), popup)
  assert.equal(enemies.score, 0)

  enemies['eraseSlot'](0)
  step(210)
  assert.equal(enemies['slots'][1], undefined)
  assert.equal(enemies.scorePopups[0]?.scoreCode, 2, 'a flag-only release does not cancel the popup')
  for (let i = 0; i < 4; i++) step(210)
  assert.equal(enemies.score, 200)

  step(270)
  assert.equal(enemies.longFirebars[0]?.duplicateSlot, 1)
  assert.equal(enemies.hitByFireball(502, 166, 270, 310), false, 'another duplicate preserves the released tail state')
})

test('a replacement loaded into the linked front slot keeps a struck firebar duplicate reserved', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x80 | Goomba, 0x69, Goomba, 0xc6, LongFirebar,
    0x36, 0x80 | Goomba, 0x36, Goomba, 0xff), flatGround())
  enemies.step(65, 0)
  enemies.step(115, 0)
  enemies['eraseSlot'](0)
  enemies['eraseSlot'](1)
  enemies.step(161, 0)
  const [bar] = enemies.longFirebars
  assert.ok(bar && bar.duplicateSlot === 1)
  assert.equal(enemies.hitByFireball(442, 166, 210, 250), true)
  enemies['eraseSlot'](0)
  enemies.step(270, 0)
  const replacement = enemies['slots'][0]
  assert.ok(replacement && typeof replacement === 'object' && 'id' in replacement && replacement.id === Goomba)
  assert.equal(enemies['slots'][1], bar, 'the flag test sees the earlier slot loaded this pass')
  assert.notEqual(enemies['slots'][2], undefined, 'the following record advances past the reserved duplicate')
  assert.equal(enemies.scorePopups[0]?.scoreCode, 2)
  for (let i = 0; i < 5; i++) enemies.step(270, 0)
  assert.equal(enemies.score, 200)
  assert.equal(enemies['slots'][1], bar)
  assert.equal(enemies.hitByFireball(502, 166, 270, 310), false)
  enemies['eraseSlot'](0)
  enemies.step(270, 0)
  assert.equal(enemies['slots'][1], undefined)
  assert.equal(enemies.scorePopups[0]?.scoreCode, 2, 'the empty link only clears the flag')
})

test('no-run records move a released duplicate score to the alternate bank without drawing a body', () => {
  for (const id of [BBill_CCheep_Frenzy, 0x19, 0x1a]) {
    const data = Uint8Array.of(0x48, 0x80 | Goomba, 0x69, Goomba, 0xc6, LongFirebar,
      0x36, 0x80 | 0x19, 0x36, id, 0xff)
    const enemies = new EnemySystem(data, flatGround())
    const offsets = Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8)
    const step = (camera: number) => enemies.step(camera, 0, undefined, false, true, 0, undefined, 0, undefined, offsets, 0xe8)
    step(65)
    step(115)
    enemies['eraseSlot'](0)
    enemies['eraseSlot'](1)
    step(161)
    const [bar] = enemies.longFirebars
    assert.ok(bar && bar.duplicateSlot === 1)
    assert.equal(enemies.hitByFireball(442, 166, 210, 250), true)
    const pending = bar.tail?.scorePopup
    assert.ok(pending)
    enemies['eraseSlot'](0)
    step(210)
    assert.equal(enemies['slots'][1], undefined)
    const [released] = enemies.scorePopups
    assert.deepEqual(released, { x: 238, y: 85, scoreCode: 2 })
    assert.equal(enemies.scorePopupOamOffset(released), offsets[1])

    if (id === BBill_CCheep_Frenzy) enemies['frenzyTimer'] = 8
    step(270)
    const owner = enemies['slots'][1]
    assert.ok(owner && typeof owner === 'object' && 'id' in owner && 'scorePopup' in owner && owner.id === id)
    assert.equal(owner.scorePopup, pending)
    for (let age = 2; age <= 7; age++) {
      assert.deepEqual(enemies.sprites, [])
      assert.equal(enemies.linkedTileOwners.size, 0, 'no writes to the old tail bank')
      const [staged] = enemies.scorePopups
      assert.deepEqual(staged, { x: 238, y: 86 - age, scoreCode: 2 })
      assert.equal(enemies.scorePopupOamOffset(staged), 0xe8)
      assert.equal(enemies.score, age < 6 ? 0 : 200)
      assert.equal(enemies['slots'][1], owner)
      step(270)
    }
  }
})

test('explicit and queued frenzy stops reroute a pending score without occupying the slot', () => {
  for (const queued of [false, true]) {
    const data = Uint8Array.of(0x48, 0x80 | Goomba, 0x69, Goomba, 0xc6, LongFirebar,
      0x36, 0x99, ...(queued ? [] : [0x36, Stop_Frenzy]), 0x46, Goomba, 0xff)
    const enemies = new EnemySystem(data, flatGround())
    const offsets = Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8)
    const step = (camera: number) => enemies.step(camera, 0, undefined, false, true, 0, undefined, 0, undefined, offsets, 0xe8)
    step(65)
    step(115)
    enemies['eraseSlot'](0)
    enemies['eraseSlot'](1)
    step(161)
    const [bar] = enemies.longFirebars
    assert.ok(bar && bar.duplicateSlot === 1)
    assert.equal(enemies.hitByFireball(442, 166, 210, 250), true)
    const pending = bar.tail?.scorePopup
    assert.ok(pending)
    enemies['eraseSlot'](0)
    step(210)
    assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), offsets[1])

    if (queued) {
      step(270)
      assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), offsets[1])
      enemies.queueAreaFrenzy(Stop_Frenzy)
    }
    let age = queued ? 3 : 2
    for (let i = 0; i < 2; i++, age++) {
      step(270)
      assert.equal(enemies['slots'][1], undefined)
      assert.equal(enemies['slots'][2], undefined)
      assert.equal(enemies['stream']['offset'], 8, 'the stop does not consume an enemy record')
      assert.deepEqual(enemies.sprites, [])
      assert.deepEqual(enemies.scorePopups, [{ x: 238, y: 86 - age, scoreCode: 2 }])
      assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), 0xe8)
      assert.equal(enemies.score, 0)
    }
    assert.equal(enemies.hitByFireball(502, 166, 270, 310), false)

    step(306)
    const walker = enemies['slots'][queued ? 1 : 2]
    assert.ok(walker && typeof walker === 'object' && 'id' in walker && walker.id === Goomba)
    assert.equal('scorePopup' in walker ? walker.scorePopup : undefined, queued ? pending : undefined)
    assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), 0xe8)
    assert.deepEqual(enemies.scorePopups, [{ x: 238, y: 86 - age, scoreCode: 2 }])
    assert.equal(enemies.score, 0)
    for (; age < 6; age++) step(306)
    assert.equal(enemies.score, 200)
    step(306)
    assert.equal(enemies.score, 200)
  }
})

test('a castle flag inherits the released slot’s defeat bit and pending popup', () => {
  for (const resetState of [false, true]) {
    const { enemies, step } = withReleasedFirebarTail(true, 0x46, LongFirebar)
    if (resetState) {
      enemies['areaFrenzy'] = BBill_CCheep_Frenzy
      enemies['frenzyTimer'] = 1
      enemies['spawnFrenzyFallback'](1, 270 + 255)
    }
    assert.equal(enemies.reserveCastleFlagSlot(450), 1)
    step(270)
    assert.equal(enemies.hitByFireball(502, 166, 270, 310), resetState)
    assert.deepEqual(enemies.scorePopups, [{ x: 238, y: 83, scoreCode: 2 }])
    assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), 0xe8)
    for (let i = 0; i < 3; i++) step(270)
    assert.equal(enemies.score, 200)
  }
})

test('a new duplicate inherits a stopped or rejected frenzy slot until its first Bowser rear copy', () => {
  for (const [id, scorePending, retainedId] of [
    [LongFirebar, true, Stop_Frenzy], [LongFirebar, false, Stop_Frenzy], [Bowser, true, Stop_Frenzy],
    [LongFirebar, true, BBill_CCheep_Frenzy], [LongFirebar, false, BBill_CCheep_Frenzy], [Bowser, true, BBill_CCheep_Frenzy],
    [LongFirebar, true, FlyCheepCheepFrenzy], [LongFirebar, false, FlyCheepCheepFrenzy], [Bowser, true, FlyCheepCheepFrenzy],
  ] as const) {
    const masked = retainedId === FlyCheepCheepFrenzy
    const { enemies, cues, step, pending } = withInactiveFrenzyDuplicate(retainedId, scorePending, 0x46, id)
    assert.equal(enemies['slots'][1], undefined)
    if (scorePending) {
      assert.deepEqual(enemies.scorePopups, [{ x: 238, y: 83, scoreCode: 2 }])
      assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), 0xe8)
    }
    assert.equal(enemies.hitByFireball(502, 166, 270, 310), false)
    enemies['eraseSlot'](0)
    step(306)

    const owner = id === Bowser ? enemies.bowser : enemies.longFirebars[0]
    assert.ok(owner && enemies['slots'][1] === owner)
    assert.equal(enemies.sprites.length, 0, 'initialization has not drawn or copied Bowser rear state')
    for (let i = 0; i < 2; i++) assert.equal(enemies.hitByFireball(538, 166, 306, 346), !masked)
    assert.deepEqual(cues, scorePending ? [Sfx_EnemySmack] : [], 'no defeat on either new hit')
    if (id === Bowser) {
      const boss = enemies.bowser
      assert.ok(boss && boss.halves[1].retainedNoRunId === retainedId)
      assert.equal(boss.hitPoints, masked ? 5 : 3)
      assert.equal(boss.halves[1].scorePopup, pending)
    } else {
      const [bar] = enemies.longFirebars
      assert.equal(bar.tail?.id, retainedId)
      assert.equal(bar.tail?.scorePopup, pending)
    }
    if (scorePending) {
      const [staged] = enemies.scorePopups
      assert.deepEqual(staged, { x: 238, y: 82, scoreCode: 2 })
      assert.equal(enemies.scorePopupOamOffset(staged), 0xe8)
    }

    step(355)
    assert.equal(enemies.hitByFireball(587, 166, 355, 395), id === LongFirebar && !masked, 'a firebar keeps the old box and mask')
    if (id === Bowser) {
      const boss = enemies.bowser
      assert.ok(boss)
      const rear = boss.halves[1]
      assert.equal(rear.retainedNoRunId, undefined)
      if (masked) {
        assert.ok(rear.collisionBox)
        assert.equal(enemies.hitByFireball(rear.collisionBox.left, rear.collisionBox.top, 355, 395), true)
        assert.equal(boss.hitPoints, 4, 'the first Bowser rear copy replaces the ID and unmasks the new box')
      }
    }
    step(355)
    assert.equal(enemies.score, scorePending ? 200 : 0)
    step(355)
    assert.equal(enemies.score, scorePending ? 200 : 0)
  }
})

test('a cooldown-rejected flame replaces a released frenzy ID without replacing its mask or award', () => {
  for (const prior of [Stop_Frenzy, BBill_CCheep_Frenzy, FlyCheepCheepFrenzy]) {
    for (const newFront of [LongFirebar, Bowser]) {
      const { enemies, cues, step, pending } = withInactiveFrenzyDuplicate(prior, true, 0x46, LongFirebar, 0x86, newFront)
      enemies['eraseSlot'](0)
      step(306)
      assert.equal(enemies.longFirebars[0]?.tail?.id, prior)
      enemies['eraseSlot'](0)
      step(306)
      assert.equal(enemies['slots'][1], undefined)
      assert.equal(enemies['inactiveFrenzySlots'].get(1)?.scorePopup, pending)
      enemies.queueAreaFrenzy(prior)
      assert.equal(enemies['queuedAreaFrenzy'], undefined, 'the released slot still has its prior ID')

      enemies['pendingFlame'] = true
      enemies['frenzyTimer'] = 2
      step(306)
      assert.equal(enemies['slots'][1], undefined)
      assert.equal(enemies['pendingFlame'], true)
      assert.equal(enemies.takeNoiseCue(), undefined)
      assert.equal(enemies.score, 200, 'the pending popup still credits on the rejection frame')
      assert.deepEqual(enemies.scorePopups, [{ x: 238, y: 80, scoreCode: 2 }])
      assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), 0xe8)
      enemies['pendingFlame'] = false

      step(370)
      const boss = enemies.bowser
      const tail = enemies.longFirebars[0]?.tail
      assert.equal(boss?.halves[1].retainedNoRunId ?? tail?.id, BowserFlame)
      assert.equal(boss?.halves[1].scorePopup ?? tail?.scorePopup, pending)
      assert.equal(enemies.hitByFireball(602, 166, 370, 410), prior !== FlyCheepCheepFrenzy)
      if (newFront === Bowser) assert.equal(boss?.hitPoints, prior === FlyCheepCheepFrenzy ? 5 : 4)
      assert.deepEqual(cues, [Sfx_EnemySmack])
      assert.deepEqual(enemies.scorePopups, [{ x: 238, y: 79, scoreCode: 2 }])
      assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), 0xe8)
      assert.equal(enemies.score, 200)
      assert.equal(enemies.bowserFlames.length, 0)
      enemies.queueAreaFrenzy(prior)
      assert.equal(enemies['queuedAreaFrenzy'], prior, 'the replaced ID no longer suppresses the command')
    }
  }
})

test('a duplicate can inherit a cooldown-rejected firework without launching it or resetting an award', () => {
  for (const [prior, newFront] of [
    [Stop_Frenzy, LongFirebar], [Stop_Frenzy, Bowser], [FlyCheepCheepFrenzy, Bowser],
  ] as const) {
    const { enemies, cues, step, pending } = withInactiveFrenzyDuplicate(prior, true, 0x46, LongFirebar, 0x86, newFront)
    enemies['eraseSlot'](0)
    step(306)
    assert.equal(enemies.reserveCastleFlagSlot(672), 2)
    enemies['eraseSlot'](0)
    step(306)
    enemies['fireworkRequested'] = true
    enemies['frenzyTimer'] = 2
    step(306)
    assert.equal(enemies['slots'][1], undefined)
    assert.equal(enemies['frenzyIdAtSlot'](1), Fireworks)
    assert.equal(enemies['frenzyTimer'], 1)
    assert.equal(enemies.score, 200)

    step(370)
    const boss = enemies.bowser
    const tail = enemies.longFirebars[0]?.tail
    assert.equal(boss?.halves[1].retainedNoRunId ?? tail?.id, Fireworks)
    assert.equal(boss?.halves[1].scorePopup ?? tail?.scorePopup, pending)
    assert.equal(enemies.castleFlagSlot, 2)
    assert.equal(enemies.hasFireworkSlot(1), false)
    assert.equal(enemies.hitByFireball(602, 166, 370, 410), prior === Stop_Frenzy)
    if (newFront === Bowser) assert.equal(boss?.hitPoints, prior === Stop_Frenzy ? 4 : 5)
    assert.deepEqual(cues, [Sfx_EnemySmack])
    assert.deepEqual(enemies.scorePopups, [{ x: 238, y: 79, scoreCode: 2 }])
    assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), 0xe8)
    assert.equal(enemies.score, 200)
  }
})

test('a completed firework leaves its ID, saved mask, and pending popup for the next duplicate', () => {
  for (const prior of [Stop_Frenzy, FlyCheepCheepFrenzy]) {
    const { enemies, cues, step, pending } = withInactiveFrenzyDuplicate(prior, true, 0x46, LongFirebar)
    assert.equal(enemies.reserveFireworkSlot(), 1)
    step(270)
    assert.deepEqual(enemies.scorePopups, [{ x: 238, y: 82, scoreCode: 2 }])
    assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), 0xe8)
    const spent = { x: 532, y: 104, frame: 3, timer: 8 }
    enemies.releaseFireworkSlot(1, spent)
    assert.equal(enemies['slots'][1], undefined)
    assert.equal(enemies['frenzyIdAtSlot'](1), Fireworks)
    assert.equal(enemies.hitByFireball(502, 166, 270, 310), false)
    step(270)
    assert.equal(enemies.score, 0)

    enemies['eraseSlot'](0)
    step(306)
    const [bar] = enemies.longFirebars
    assert.equal(bar?.tail?.id, Fireworks)
    assert.equal(bar?.tail?.scorePopup, pending)
    assert.equal(enemies.hitByFireball(538, 166, 306, 346), prior === Stop_Frenzy)
    assert.deepEqual(cues, [Sfx_EnemySmack])
    assert.deepEqual(enemies.scorePopups, [{ x: 238, y: 80, scoreCode: 2 }])
    assert.equal(enemies.scorePopupOamOffset(enemies.scorePopups[0]), 0xe8)
    assert.equal(enemies.score, 200)
  }
})

test('a duplicate linked to a newly loaded Bowser routes damage to him and the score to its own slot', () => {
  const { enemies, boss, bar, step, cues } = bowserWithRetainedFirebarLink()
  for (let hp = 4; hp >= 0; hp--) {
    assert.equal(enemies.hitByFireball(502, 166, 270, 310), true)
    assert.equal(boss.hitPoints, hp)
  }
  assert.equal(boss.disguise, Goomba)
  assert.deepEqual(cues, [Sfx_EnemySmack])
  step(270)
  const [popup] = enemies.scorePopups
  assert.deepEqual(popup, { x: 178, y: 87, scoreCode: 9 })
  assert.equal(enemies.scorePopupOamOffset(popup), 0xe8, 'the struck Koopa ID still has normal state')
  assert.equal(enemies['slots'][1], bar)
  for (let i = 0; i < 5; i++) step(270)
  assert.equal(enemies.score, 5000)
})

test('an eligible duplicate can take the last HP from a Star-defeated Bowser and earn its own award', () => {
  const { enemies, boss, bar, step, cues, squareTwo } = bowserWithRetainedFirebarLink()
  Object.assign(boss, { bodyControls: 0x80, movingDirection: Right_Dir, hitPoints: 1, yMoveForce: 48 })
  const player = new MarioPlayer(boss.x - 8, boss.y - 22)
  player.startStarInvincibility()
  step(330, player, 2)
  assert.deepEqual([boss.defeated, boss.disguise, boss.hitPoints, boss.xSpeed, boss.ySpeed, boss.yMoveForce],
    [true, undefined, 1, 16, -3, 48])
  const starAward = boss.halves[0].scorePopup
  assert.ok(starAward)
  assert.equal(enemies.hitByFireball(564, 98, 330, player.x), false, 'a direct hit still skips the defeated front')
  assert.equal(enemies.hitByFireball(562, 166, 330, player.x), true, 'the firebar duplicate is not defeated')
  assert.deepEqual([boss.hitPoints, boss.disguise, boss.xSpeed, boss.ySpeed, boss.yMoveForce], [0, Goomba, 0, -2, 0])
  assert.equal(boss.halves[0].scorePopup, starAward)
  assert.deepEqual(cues, [Sfx_EnemySmack, Sfx_EnemySmack])
  assert.deepEqual(squareTwo, [Sfx_BowserFall])

  step(330)
  const [, popup] = enemies.scorePopups
  assert.deepEqual(popup, { x: 118, y: 87, scoreCode: 9 })
  assert.equal(enemies.scorePopupOamOffset(popup), 0xe8)
  assert.equal(enemies['slots'][1], bar)
  for (let i = 0; i < 4; i++) step(330)
  assert.equal(enemies.score, 200)
  step(330)
  assert.equal(enemies.score, 5200)
})

test('a fireball link stops at the passive Bowser copy and awards the struck firebar duplicate', () => {
  for (const target of ['uncopied', 'bowser-rear', 'firebar-rear'] as const) {
    const copied = target !== 'uncopied'
    const redirected = target === 'firebar-rear'
    const data = [0x69, 0x86, 0xc6, LongFirebar, 0x36, 0xad, ...(redirected ? [0xa7, LongFirebar] : []), 0xff]
    const enemies = new EnemySystem(Uint8Array.from(data), flatGround())
    const offsets = Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8)
    const step = (camera: number) =>
      enemies.step(camera, 0, undefined, false, true, 0, undefined, 0, 2, offsets, 0xe8)
    for (const x of [360, 376, 392]) assert.ok(enemies.spawnPiranhaPlant({ x, y: 160 }))
    step(65)
    step(115)
    enemies['eraseSlot'](0)
    enemies['eraseSlot'](3)
    step(161)
    const [bar] = enemies.longFirebars
    assert.ok(bar && bar.frontSlot === 0 && bar.duplicateSlot === 3)
    enemies['eraseSlot'](0)
    assert.ok(enemies.spawnPiranhaPlant({ x: redirected ? 500 : 20, y: 160 }))
    enemies['eraseSlot'](1)
    step(270)
    const boss = enemies.bowser
    assert.ok(boss)
    assert.deepEqual([boss.frontSlot, boss.rearSlot], [1, redirected ? 4 : 0])
    assert.equal(enemies['slots'][3], bar)
    Object.assign(boss, { hitPoints: 1, bodyControls: 0x80, movingDirection: Right_Dir, xSpeed: 8, ySpeed: 2, yMoveForce: 32 })
    const camera = redirected ? 380 : copied ? 330 : 270
    if (redirected) {
      enemies['eraseSlot'](0)
      assert.ok(enemies.spawnPiranhaPlant({ x: 20, y: 160 }))
      enemies['eraseSlot'](2)
      step(camera)
    }
    if (copied) step(camera)
    const rear = redirected ? enemies.longFirebars.find(candidate => candidate.duplicateSlot === 0)?.bowserRear : boss.halves[1]
    assert.ok(rear)
    const motion = enemies['retiredEnemyMotion'][0]
    assert.ok(motion)
    Object.assign(motion, { xSpeed: 16, ySpeed: -3, yMoveForce: 48, xPositionFraction: 0x40, yPositionFraction: 0xff })
    assert.equal(enemies.hitByFireball(camera + 232, 166, camera, 310), true)
    assert.deepEqual([boss.hitPoints, boss.disguise, boss.defeated, boss.xSpeed, boss.ySpeed, boss.yMoveForce],
      [copied ? 0 : 1, undefined, false, 8, 2, 32])
    assert.deepEqual([rear.disguise, Boolean(rear.defeated)], [copied ? Goomba : undefined, copied])
    assert.deepEqual([motion.xSpeed, motion.ySpeed, motion.yMoveForce, motion.xPositionFraction, motion.yPositionFraction],
      copied ? [0, -2, 0, 0x40, 0xff] : [16, -3, 48, 0x40, 0xff])
    assert.equal(rear.scorePopup, undefined)

    step(camera)
    const [popup] = enemies.scorePopups
    if (copied) {
      assert.deepEqual(popup, { x: 448 - camera, y: 87, scoreCode: 9 })
      assert.equal(enemies.scorePopupOamOffset(popup), 0xe8)
      assert.equal(rear.disguise, undefined, 'the next copy restores the rear ID')
      assert.deepEqual([enemies['retiredEnemyMotion'][0]?.xSpeed, enemies['retiredEnemyMotion'][0]?.ySpeed], [0, -2])
      for (let i = 0; i < 5; i++) step(camera)
      assert.equal(enemies.score, 5000)
    } else {
      assert.notEqual(popup?.scoreCode, 9, 'a reservation alone does not write the copied Bowser ID')
    }
  }
})

test('a fireball link reads an inactive Bowser copy after flag-only release, but not after full erasure', () => {
  for (const erase of [false, true]) {
    const { enemies, boss, rear, motion, step } = releasedBowserRearFixture()
    if (erase) enemies['eraseSlot'](2)

    assert.equal(enemies.hitByFireball(548, 106, 330, 370), false, 'the empty rear is not a direct target')
    assert.equal(enemies.hitByFireball(562, 166, 330, 370), true)
    assert.deepEqual([boss.hitPoints, boss.disguise, rear.disguise], erase ? [1, undefined, undefined] : [0, undefined, Goomba])
    assert.deepEqual([motion.xSpeed, motion.ySpeed, motion.yMoveForce, motion.xPositionFraction, motion.yPositionFraction],
      erase ? [16, -3, 48, 0x40, 0xff] : [0, -2, 0, 0x40, 0xff])
    assert.equal(rear.scorePopup, undefined)

    step(330)
    assert.equal(enemies['slots'][0], undefined)
    assert.deepEqual(enemies.scorePopups, [{ x: 118, y: erase ? 85 : 87, scoreCode: erase ? 2 : 9 }])
    for (let i = 0; i < 5; i++) step(330)
    assert.equal(enemies.score, erase ? 200 : 5000)
  }
})

test('a new Bowser resets the HP used by a retained copy without taking its fatal writes', () => {
  const { enemies, boss: oldBoss, rear, motion, step } = releasedBowserRearFixture('separate-bowser')
  const boss = enemies.bowser
  assert.ok(boss && boss !== oldBoss)
  assert.deepEqual([boss.frontSlot, boss.rearSlot, boss.hitPoints], [3, 1, 5])
  Object.assign(boss, { xSpeed: 8, ySpeed: 2, yMoveForce: 32 })
  for (let hp = 4; hp > 0; hp--) {
    assert.equal(enemies.hitByFireball(562, 166, 330, 370), true)
    assert.equal(boss.hitPoints, hp)
    assert.equal(rear.disguise, undefined)
    assert.deepEqual([motion.xSpeed, motion.ySpeed, motion.yMoveForce], [16, -3, 48])
  }
  assert.equal(enemies.hitByFireball(562, 166, 330, 370), true)
  assert.deepEqual([boss.hitPoints, boss.disguise, boss.defeated, boss.xSpeed, boss.ySpeed, boss.yMoveForce],
    [0, undefined, false, 8, 2, 32])
  assert.equal(rear.disguise, Goomba)
  assert.deepEqual([motion.xSpeed, motion.ySpeed, motion.yMoveForce, motion.xPositionFraction, motion.yPositionFraction],
    [0, -2, 0, 0x40, 0xff])
  assert.equal(rear.scorePopup, undefined)
  step(330)
  assert.deepEqual(enemies.scorePopups, [{ x: 118, y: 87, scoreCode: 9 }])
})

test('a new duplicate inherits a released Bowser ID and saved box before its first draw', () => {
  for (const kind of ['bowser', 'firebar'] as const) {
    const { enemies, boss: oldBoss, rear, motion, pending, step } = releasedBowserRearFixture(kind)
    const boss = enemies.bowser
    const bar = enemies.longFirebars[0]
    const owner = kind === 'bowser' ? boss : bar
    const retained = kind === 'bowser' ? boss?.halves[1] : bar?.bowserRear
    assert.ok(owner && retained && enemies['slots'][2] === owner)
    assert.equal(retained.bowser, oldBoss)
    assert.ok(pending && retained.scorePopup === pending, 'the reservation preserves the old award and timer')
    assert.equal(retained.collisionBox, rear.collisionBox)
    assert.deepEqual([retained.worldX, retained.y, motion.x, motion.y], [624, 112, 624, 112])
    assert.equal(enemies.hitByFireball(370, 106, 330, 370), false, 'reservation does not refresh the box')

    if (boss) {
      assert.equal(enemies.hitByFireball(562, 166, 330, 370), true, 'the earlier tail can link to the retained ID')
      assert.equal(boss.hitPoints, 4)
      for (let hp = 3; hp > 0; hp--) {
        assert.equal(enemies.hitByFireball(574, 106, 330, 370), true)
        assert.equal(boss.hitPoints, hp)
      }
    }
    assert.equal(enemies.hitByFireball(574, 106, 330, 370), true)
    assert.equal(oldBoss.hitPoints, 0)
    assert.equal(boss?.disguise, kind === 'bowser' ? Goomba : undefined)
    assert.equal(retained.disguise, kind === 'firebar' ? Goomba : undefined)
    assert.deepEqual([motion.xSpeed, motion.ySpeed, motion.yMoveForce, motion.xPositionFraction, motion.yPositionFraction],
      kind === 'firebar' ? [0, -2, 0, 0x40, 0xff] : [16, -3, 48, 0x40, 0xff])
    step(330)
    assert.deepEqual(enemies.scorePopups, [{ x: 38, y: 103, scoreCode: 9 }])
  }
})

test('a reservation keeps a Star-defeated rear masked from fireballs until a normal-state recopy', () => {
  for (const kind of ['bowser', 'firebar'] as const) {
    const { enemies, boss: oldBoss, pending, step } = releasedBowserRearFixture(kind, true)
    const boss = enemies.bowser
    const retained = kind === 'bowser' ? boss?.halves[1] : enemies.longFirebars[0]?.bowserRear
    assert.ok(retained?.defeated && retained.collisionBox && pending && retained.scorePopup === pending)
    assert.equal(oldBoss.defeated, false)
    const hp = oldBoss.hitPoints
    assert.equal(enemies.hitByFireball(574, 106, 330, 370), false)
    assert.equal(oldBoss.hitPoints, hp)

    if (boss) {
      Object.assign(boss, { bodyControls: 0x80, movingDirection: Right_Dir })
      step(380)
      assert.equal(retained.defeated, false)
      assert.equal(retained.scorePopup, pending)
      assert.equal(enemies.hitByFireball(612, 141, 380, 420), true)
      assert.equal(boss.hitPoints, hp - 1)
    }
  }
})

test('stomping a stationary $13 record changes its ID after the current draw', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x80 | DummyEnemy, 0xff), flatGround())
  enemies.step(50, 0)
  const player = new MarioPlayer(320, 112)
  player.state = PlayerState.Jumping
  player.ySpeed = 2
  enemies.step(100, 0, player)
  assert.equal(enemies.sprites[0]?.dummy, 'alternate')
  const enemy = enemies['slots'][0]
  assert.ok(enemy && typeof enemy === 'object' && 'id' in enemy && enemy.id === DemotedRedKoopa)
  assert.equal(player.ySpeed, -4)
  assert.equal(enemies.scorePopups[0]?.scoreCode, 3)
  enemies.step(100, 0)
  assert.equal(enemies.sprites[0]?.red, true)
})

test('a $13 record keeps its retained motion bytes when a walker collides with it', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x48, 0x80 | Goomba, 0x48, DummyEnemy, 0xff), flatGround())
  enemies['retiredEnemyMotion'][1] = {
    x: 0, y: 0, xSpeed: -8, xPositionFraction: 0x80,
    ySpeed: -3, yMoveForce: 0x40, yPositionFraction: 0x20, movingDirection: 2, boundBoxControl: 9,
  }
  enemies.step(50, 0)
  const walk = enemies['slots'][0]
  const dummy = enemies['slots'][1]
  assert.ok(walk && typeof walk === 'object' && 'xSpeed' in walk && walk.xSpeed < 0)
  assert.ok(dummy && typeof dummy === 'object' && 'xSpeed' in dummy && 'yMoveForce' in dummy && 'xPositionFraction' in dummy)
  enemies.step(100, 0)
  enemies.step(100, 0)
  assert.ok(walk.xSpeed > 0, 'the collision still turns the walker')
  assert.deepEqual([dummy.x, dummy.y, dummy.xSpeed, dummy.xPositionFraction, dummy.yMoveForce], [320, 136, -8, 0x80, 0x40])
  assert.equal(enemies.sprites.find(sprite => sprite.dummy)?.flipH, true)
})

test('$13 sprite rows use the wrapped lookup and both attribute flips', () => {
  for (const [pose, swap, defeated, tiles] of [
    ['base', false, false, [0xfc, 0x0c, 0xfc, 0xaa, 0xab, 0xac]],
    ['alternate', true, false, [0xfc, 0xad, 0xae, 0xfc, 0xb0, 0xaf]],
    ['base', false, true, [0xfc, 0x0c, 0xab, 0xac, 0xfc, 0xaa]],
  ] as const) {
    const pixels = new Set<number>()
    const canvas = { fillStyle: '', fillRect(x: number, y: number) { pixels.add(y * 256 + x) } }
    renderDummyEnemy(canvas, 16, 64, resolvePalettes(GroundPaletteData, 0x22), pose, swap, defeated, 7, (x, y) => x === 24 && y >= 72)
    const expected = tiles.flatMap((tile, index) => Array.from(decodeTile(tile)).flatMap((color, i) => {
      const x = 23 + 8 * (index & 1) - (i & 7)
      const y = 71 + 8 * (index >> 1) - (i >> 3)
      return color && (x !== 24 || y < 72) ? [y * 256 + x] : []
    }))
    assert.ok(expected.length > 0)
    assert.deepEqual(pixels, new Set(expected), `${pose}, swap=${swap}, defeated=${defeated}`)
  }
})

test('a rejected explicit flame replaces an earlier firework request for the next eligible scan', () => {
  const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf6, 0x95, 0xf6, Goomba, 0xff))
  const { attempt, attempt: { enemies, player } } = game
  assert.ok(enemies.spawnPiranhaPlant({ x: 640, y: 160 }))
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  assert.equal(enemies.castleFlagSlot, 1)

  primeRaisedCastleFlag(attempt)
  attempt.fireworksRemaining = 1
  attempt.scrollX = 241
  player.x = 281
  enemies['frenzyTimer'] = 2
  assert.notEqual(game.step()?.noise, Sfx_BowserFlame)
  const [rejected] = enemies.bowserFlames
  assert.ok(rejected && enemies['slots'][2] === rejected)
  assert.deepEqual([rejected.x, rejected.y, rejected.boundBoxControl], [496, 96, 0])
  const walker = enemies['slots'][3]
  assert.ok(walker && typeof walker === 'object' && 'id' in walker && walker.id === Goomba)
  assert.equal(enemies.sprites.some(sprite => sprite.bowserFlame), false)

  enemies['eraseSlot'](0)
  assert.equal(game.step()?.noise, Sfx_BowserFlame)
  const [edge, retained] = enemies.bowserFlames
  assert.equal(enemies['slots'][0], edge)
  assert.equal(retained, rejected)
  assert.deepEqual([edge.x, edge.y, edge.boundBoxControl], [528, edge.targetY, 8])
  const staged = enemies.sprites.find(sprite => sprite.bowserFlame)
  assert.deepEqual(staged, { x: 253, y: 96, flipH: false, flipV: undefined, bowserFlame: true })
  game.step()
  assert.ok(staged && attempt.enemySprites.includes(staged))
  assert.deepEqual(attempt.uploadedFireworkSprites, [])
  assert.equal(attempt.fireworksRemaining, 1)
})

test('an explicit edge flame leaves a request that can launch another flame after cooldown', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x46, 0x95, 0xff), flatGround())
  enemies.step(65, 0)
  const [first] = enemies.bowserFlames
  assert.equal(first?.x, 352)
  assert.equal(enemies['frenzyTimer'], 0xdf)
  assert.equal(enemies.takeNoiseCue(), Sfx_BowserFlame)
  enemies['frenzyTimer'] = 1
  enemies.step(75, 0)
  const [original, next] = enemies.bowserFlames
  assert.equal(original, first)
  assert.equal(next?.x, 362)
  assert.equal(enemies['frenzyTimer'], 0x60)
  assert.equal(enemies.takeNoiseCue(), Sfx_BowserFlame)
})

test('a cooldown-rejected flame uses the retired slot fraction, force, and box', () => {
  const enemies = new EnemySystem(Uint8Array.of(0x46, 0x95, 0xff), flatGround())
  enemies['retiredEnemyMotion'][0] = {
    x: 0, y: 0, xSpeed: 16, ySpeed: -3, movingDirection: Right_Dir,
    xPositionFraction: 0x80, yPositionFraction: 1, yMoveForce: 1, boundBoxControl: 3,
  }
  enemies['frenzyTimer'] = 3
  enemies.step(65, 0)
  const [flame] = enemies.bowserFlames
  assert.ok(flame)
  assert.deepEqual([flame.x, flame.y, flame.targetY, flame.xPositionFraction, flame.boundBoxControl], [320, 96, 128, 0x80, 3])
  assert.deepEqual([flame.xSpeed, flame.ySpeed, flame.movingDirection], [16, -3, Right_Dir])
  enemies.step(75, 0)
  assert.deepEqual([flame.x, flame.y, flame.xPositionFraction], [319, 97, 0x40])
  assert.deepEqual(flame.collisionBox, { left: 321, top: 106, right: 330, bottom: 118 })
})

test('an explicit firework with a zero count uses the wrapped flag pattern and stops automatic launches', () => {
  for (const [pattern, x, y] of [[3, 432, 112], [5, 336, 96]] as const) {
    const game = streamedCastleFlagFixture(false, Uint8Array.of(0xf6, 0x96, 0xff))
    const { attempt, attempt: { enemies, player } } = game
    attempt['columnStream'].step(32, false)
    game.step()
    game.step()
    assert.equal(enemies.castleFlagSlot, 0)
    attempt.castleFlagTask = 'waiting'
    attempt.fireworksRemaining = 0
    attempt.fireworksPattern = pattern
    attempt.scrollX = 241
    player.x = 281
    game.step()

    assert.equal(attempt.fireworksRemaining, 0xff)
    assert.equal(enemies['frenzyTimer'], 0x20)
    assert.equal(enemies.hasFireworkSlot(1), true)
    assert.deepEqual(attempt['nextFireworkSprites'], [])
    primeRaisedCastleFlag(attempt)
    game.step()
    assert.equal(attempt.castleFlagTask, 'areaEndDelay', 'the flag treats $ff as a negative count')
    const [first] = attempt['nextFireworkSprites']
    assert.deepEqual(first, { x: x - 241, y, frame: 0, oamOffset: attempt['enemySpriteOffsets'][1] })
    game.step()
    assert.equal(attempt.uploadedFireworkSprites[0], first)
    for (let age = 3; age < 24; age++) assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
    assert.equal(game.step()?.squareTwo, Sfx_Blast)
    assert.equal(game.score, 500)
    for (let tick = 0; tick < 16; tick++) assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
    assert.equal(enemies['frenzyTimer'], 0)
    assert.equal(attempt.fireworksRemaining, 0xff)
    assert.deepEqual(attempt.fireworkSprites, [])
    assert.equal(game.score, 500)
  }
})

test('a fresh cooldown-rejected firework is active and its zero timer wraps instead of expiring', () => {
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd),
    enemyData: Uint8Array.of(0x46, 0x96, 0x46, Goomba, 0xff),
  })
  const { attempt, attempt: { enemies, player } } = game
  enemies['frenzyTimer'] = 2
  attempt.scrollX = 65
  player.x = 105
  game.step()
  assert.equal(enemies.hasFireworkSlot(0), true)
  const walker = enemies['slots'][1]
  assert.ok(walker && typeof walker === 'object' && 'id' in walker && walker.id === Goomba)
  assert.deepEqual(attempt['nextFireworkSprites'], [])

  attempt.scrollX = 96
  player.x = 136
  for (let tick = 1; tick <= 9; tick++) {
    assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
    const [staged] = attempt['nextFireworkSprites']
    assert.deepEqual(staged, { x: 224, y: 96, frame: 0, oamOffset: attempt['enemySpriteOffsets'][0] })
    assert.equal(game.score, 0)
  }
})
