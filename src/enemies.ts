/**
 * Enemy, platform, frenzy, cannon, firebar, and Bowser subsystem
 * (`EnemiesAndLoopsCore`, `RunEnemyObjectsCore`, `ProcessCannons`,
 * `ProcFirebar`, `RunBowser`, `MovePlatforms`, `EnemyToBGCollisionDet`,
 * `EnemiesCollision`, `PlayerEnemyCollision`, `FireballEnemyCollision` in
 * `docs/SMBDIS_ASM.txt`).
 *
 * Models the 5 ordinary enemy slots (`$00-$04`) plus special slot 5 (`$05`),
 * including slot-5 aliasing, Bowser / long-firebar duplicate-slot linking,
 * retired-slot motion/score residue, and frame-delayed fireball hitboxes.
 */
import { AreaType, type CannonSpawn, type JumpspringSpawn, type PiranhaPlantSpawn } from './areaParser'
import { STRUCK_BLOCK_METATILE, VINE_METATILE, type BlockBuffer } from './blockBuffer'
import {
  Sfx_Blast, Sfx_BowserFall, Sfx_BowserFlame, Sfx_BrickShatter, Sfx_Bump, Sfx_EnemySmack, Sfx_GrowPowerUp, Sfx_GrowVine,
  type NoiseCue, type SquareOneCue, type SquareTwoCue,
} from './constants/bitmasks'
import {
  BalancePlatform, BBill_CCheep_Frenzy, Bloober, Bowser, BowserFlame, BulletBill_FrenzyVar, BuzzyBeetle, DemotedRedKoopa, DropPlatform, DummyEnemy, FirstShortFirebar, FlyCheepCheepFrenzy,
  Fireworks, FlyingCheepCheep, Goomba, GreenKoopa, GreenParatroopaFly, GreenParatroopaJump, GreyCheepCheep, HammerBro, HorizontalMovingPlatform, Lakitu, LargeLiftDown, LargeLiftUp, LastShortFirebar, LongFirebar,
  PiranhaPlant, Podoboo, PowerUpObject, RedCheepCheep, RedKoopa, RedParatroopa, RetainerObject, RightMovingPlatform, SmallLiftDown, SmallLiftUp,
  Spiny, Stop_Frenzy, VerticalMovingPlatform, WarpZoneObject,
} from './constants/enemyIds'
import { Left_Dir, Right_Dir, World1, World2, World6, World8 } from './constants/gameConstants'
import { EnemyDataStream, type EnemyEntrance } from './enemyData'
import { blocksEnemy } from './metatileResolver'
import type { HammerOwner, MiscObjects } from './miscObjects'
import type { Nametable } from './nametableModel'
import { imposeGravity, moveHorizontalPatrol, moveObjectHorizontally, moveObjectVertically, moveVerticalPatrol, signedByte } from './objectMotion'
import { boxesOverlap, playerInVerticalContactRange, PlayerState, type CollisionBox, type MarioPlayer } from './player'
import type { ActiveSlotKoopa, AliasedPowerUpContact, PowerUpMotion, PowerUpTakeover, RearmedSlotPosition, RetainedPowerUpMotion, RetainedSlotKoopa } from './powerUps'
import { DEFAULT_NMI_ESTIMATE_PARAMS, type CannonEstimateCounts, type EnemyEstimateCounts, type FireballEstimateCounts, type NmiEstimateParams } from './nmiEstimate'
import { advanceRandomRegister, createRandomRegister } from './randomRegister'
import { ENEMY_POINTS, EXTRA_LIFE_CODE, FloatingScore, KICK_POINTS, type ScorePopupSprite } from './scorePopup'
import type { VramBuffer1Budget } from './vramBuffer1Budget'

const ORDINARY_ENEMY_SLOTS = 5
const MASKED_ENEMY_BOX: CollisionBox = { left: 0xff, right: 0xff, top: 0xff, bottom: 0xff }
const FIREWORKS_INTERVAL = 0x20
const CastleFlagSlot = Symbol('CastleFlagSlot')
const FireworkSlot = Symbol('FireworkSlot')
const OrdinaryPowerUpSlot = Symbol('OrdinaryPowerUpSlot')
const bowserPatrolRanges = new Uint8Array(4)
const bowserFlameTimers = new Uint8Array(8)
const bowserFlameHeights = new Uint8Array(4)
const frenzyHeights = new Uint8Array(8)
const flyingFishOffsets = new Uint8Array(16)
const flyingFishSpeeds = new Uint8Array(12)
const flyingFishDelays = new Uint8Array(4)
// The unchecked 4-bit lookup continues into FlyCCBPriority and the first six instruction bytes.
const flyingFishForceThresholds = new Uint8Array(16)
const bowserIdentities = [Goomba, GreenKoopa, BuzzyBeetle, Spiny, Lakitu, Bloober, HammerBro, Bowser] as const
const bridgeCollapseData = new Uint8Array(15)
const firebarOffsetsFlat = new Uint8Array(99)
const firebarOffsets = Array.from({ length: 11 }, (_, row) => firebarOffsetsFlat.subarray(row * 9, (row + 1) * 9))
const firebarMirror = new Uint8Array(4)

export function loadEnemyTablesData(prgRom: Uint8Array): void {
  flyingFishOffsets.set(prgRom.subarray(0x4488, 0x4498))
  flyingFishSpeeds.set(prgRom.subarray(0x4498, 0x44a4))
  flyingFishDelays.set(prgRom.subarray(0x44a4, 0x44a8))
  bowserFlameHeights.set(prgRom.subarray(0x459d, 0x45a1))
  frenzyHeights.set(prgRom.subarray(0x4692, 0x469a))
  firebarOffsetsFlat.set(prgRom.subarray(0x4cc7, 0x4d2a))
  firebarMirror.set(prgRom.subarray(0x4d2a, 0x4d2e))
  flyingFishForceThresholds.set(prgRom.subarray(0x4ed5, 0x4ee5))
  bridgeCollapseData.set(prgRom.subarray(0x4fdd, 0x4fec))
  bowserPatrolRanges.set(prgRom.subarray(0x5061, 0x5065))
  bowserFlameTimers.set(prgRom.subarray(0x51d1, 0x51d9))
}

export type KoopaPose = 'walk1' | 'walk2' | 'wing1' | 'wing2' | 'shell' | 'wakingShell' | 'upsideDownShell' | 'wakingUpsideDownShell'
export type BowserPose = 'front' | 'frontOpen' | 'rear' | 'rearAlternate'
export type BowserDisguise = Exclude<typeof bowserIdentities[number], typeof Bowser>
export type CastleRescuePose = 'retainer' | 'princess'
export type HammerBroPose = 'walk1' | 'walk2' | 'throw1' | 'throw2' | 'defeated'

interface FirebarSegment {
  x: number
  y: number
  oamOffset?: number
}

interface EnemySprite {
  x: number
  y: number
  flipH: boolean
  flipV?: true
  flattened?: true
  koopa?: KoopaPose
  red?: true
  buzzy?: true
  piranhaFrame?: 0 | 1
  platformTiles?: 3 | 4 | 6
  jumpspringFrame?: 0 | 1 | 2
  vineHeight?: number
  vineStartY?: number
  linkedVine?: true
  vineTailOamOffset?: number
  firebar?: { alternate: boolean; pivotOamOffset?: number; segments: readonly FirebarSegment[] }
  bowserFlame?: true
  podoboo?: true
  hammerBro?: HammerBroPose
  bulletBill?: { behindBackground: boolean }
  fishFrame?: 0 | 1
  greyFish?: true
  bloober?: 'compact' | 'extended'
  lakitu?: 'raised' | 'ducked'
  spiny?: { egg: boolean; alternate: boolean }
  dummy?: 'base' | 'alternate'
  bowserPose?: BowserPose
  bowserDisguise?: BowserDisguise
  castleRescue?: CastleRescuePose
}

function savedEnemyBoxInView(screenX: number, y: number): boolean {
  return screenX >= -7 && screenX <= 255 && y >= -15 && y < 0xf0
}

function nearFirebarPoint(a: number, b: number): boolean {
  return Math.abs(((a - b + 0x80) & 0xff) - 0x80) < 8
}

function limitedLeftBound(screenLeftX: number): number {
  const low = screenLeftX & 0xff
  const page = screenLeftX >> 8
  // OffscreenBoundsCheck LimitB (HammerBro/PiranhaPlant): C=1, adc #$38; ExtendLB: sbc #$48.
  const added = low + 0x39
  const sub = (added & 0xff) - 0x48 - (added > 0xff ? 0 : 1)
  return ((page - (sub < 0 ? 1 : 0)) << 8) | (sub & 0xff)
}

function koopaBox(x: number, y: number): CollisionBox {
  return { left: x + 2, top: y + 9, right: x + 14, bottom: y + 21 }
}

function smallEnemyBox(x: number, y: number): CollisionBox {
  return { left: x + 3, top: y + 14, right: x + 13, bottom: y + 20 }
}

function flameBox(x: number, y: number): CollisionBox {
  return { left: x + 6, top: y + 4, right: x + 10, bottom: y + 8 }
}

function clipEnemyBox(box: CollisionBox, screenLeftX: number): CollisionBox {
  const screenRightX = screenLeftX + 255
  return {
    ...box,
    left: Math.min(Math.max(box.left, screenLeftX), screenRightX),
    right: Math.min(Math.max(box.right, screenLeftX), screenRightX),
  }
}

interface ScoreTarget {
  screenX: number
  y: number
  scorePopup?: FloatingScore
}

type ScoreRecipient = Pick<ScoreTarget, 'y' | 'scorePopup'>

type EnemyId = typeof Goomba | typeof GreenKoopa | typeof RedKoopa | typeof DemotedRedKoopa | typeof BuzzyBeetle | typeof DummyEnemy

export interface FireworkState {
  x: number
  y: number
  frame: number
  timer: number
  drawn?: true
  warnedPose?: number
}

export function fireworkSpeeds({ frame, timer }: Pick<FireworkState, 'frame' | 'timer'>): Pick<RetiredEnemyMotion, 'xSpeed' | 'ySpeed'> {
  // The explosion pose and countdown alias the enemy's two speed bytes.
  return { xSpeed: frame < 0x80 ? frame : frame - 0x100, ySpeed: timer < 0x80 ? timer : timer - 0x100 }
}

export function outsidePowerUpBounds(x: number, screenLeftX: number, koopa: boolean, retainRight = false): boolean {
  const position = x & 0xffff
  const left = (screenLeftX - (koopa ? 0x49 : 0x48)) & 0xffff
  if (((position - left) & 0x8000) !== 0) return true
  if (retainRight) return false
  // The left page subtraction supplies the carry to the right-edge addition.
  const right = (screenLeftX + 0xff + 0x48 + Number(position >= left)) & 0xffff
  return ((position - right) & 0x8000) === 0
}

export function stunDemotionId(accumulator: number): typeof GreenKoopa | typeof DemotedRedKoopa | undefined {
  if (accumulator === 0x09 || (accumulator >= PiranhaPlant && accumulator < Lakitu)) {
    return (accumulator & 1) === 0 ? GreenKoopa : DemotedRedKoopa
  }
}

class NormalEnemy {
  xSpeed: number
  xPositionFraction = 0
  ySpeed = 0
  yMoveForce = 0
  yPositionFraction = 0
  intervalTimer = 0
  state: 'walking' | 'knocked' | 'upsideDown' | 'stunned' | 'sliding' | 'defeated' = 'walking'
  shellChain = 0
  private slidingPose: 'upsideDown' | 'rightSideUp' | 'walking' = 'rightSideUp'
  private retainedDirection?: number
  private retainedStateOne = false
  playerContact = false
  enemyContacts = 0
  screenX = 0
  scorePopup?: FloatingScore
  collisionBox?: CollisionBox
  constructor(
    public id: EnemyId, public x: number, public y: number,
    private readonly walkingSpeed: number, private falling = id === RedKoopa, private readonly inheritedBoxControl?: number,
  ) {
    this.xSpeed = -walkingSpeed
  }

  static fromRetainedMotion(id: typeof DummyEnemy | typeof GreenKoopa, x: number, y: number,
    walkingSpeed: number, residue?: RetiredEnemyMotion,
  ): NormalEnemy {
    const enemy = new NormalEnemy(id, x, y, walkingSpeed, false, residue?.boundBoxControl ?? 0)
    enemy.xSpeed = residue?.xSpeed ?? 0
    enemy.xPositionFraction = residue?.xPositionFraction ?? 0
    enemy.ySpeed = residue?.ySpeed ?? 0
    enemy.yMoveForce = residue?.yMoveForce ?? 0
    enemy.yPositionFraction = residue?.yPositionFraction ?? 0
    enemy.retainedDirection = residue?.movingDirection ?? 0
    return enemy
  }

  static fromDemotedSpiny(id: typeof GreenKoopa | typeof DemotedRedKoopa, spiny: SpinyEnemy, walkingSpeed: number): NormalEnemy {
    const enemy = new NormalEnemy(id, spiny.x, spiny.y, walkingSpeed, true, spiny.boundBoxControl)
    enemy.state = 'knocked'
    enemy.xSpeed = spiny.xSpeed
    enemy.xPositionFraction = spiny.xPositionFraction
    enemy.ySpeed = spiny.ySpeed
    enemy.yMoveForce = spiny.yMoveForce
    enemy.yPositionFraction = spiny.yPositionFraction
    enemy.playerContact = spiny.playerContact
    enemy.enemyContacts = spiny.enemyContacts
    enemy.screenX = spiny.screenX
    enemy.scorePopup = spiny.scorePopup
    enemy.collisionBox = spiny.collisionBox
    return enemy
  }

  static fromSlotKoopa(retained: ActiveSlotKoopa, walkingSpeed: number): NormalEnemy {
    const { id, x, y, xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce, intervalTimer, playerContact, scorePopup, state } = retained
    const pose = state & 0x1f
    const enemy = new NormalEnemy(id, x, y, walkingSpeed, (state & 0x40) !== 0 || state === 1 || state === 2)
    Object.assign(enemy, { xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce, intervalTimer, playerContact, scorePopup })
    enemy.retainedDirection = retained.movingDirection
    enemy.retainedStateOne = state === 1
    enemy.state = (state & 0x20) !== 0 ? 'defeated' : (state & 0x80) !== 0 ? 'sliding'
      : pose < 2 ? 'walking' : pose === 2 ? 'knocked' : pose === 4 ? 'stunned' : 'upsideDown'
    if (enemy.state === 'sliding') enemy.slidingPose = pose < 2 ? 'walking' : pose === 4 ? 'rightSideUp' : 'upsideDown'
    return enemy
  }

  get retainedSlotKoopa(): ActiveSlotKoopa | undefined {
    const { id, x, y, xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce, intervalTimer, playerContact, scorePopup } = this
    if (id !== GreenKoopa && id !== DemotedRedKoopa) return
    const movingDirection = this.retainedDirection ?? (xSpeed < 0 ? Left_Dir : Right_Dir)
    const state = this.state === 'walking' ? Number(this.falling)
      : this.state === 'sliding' ? (this.falling ? 0xc0 : 0x80) | (this.slidingPose === 'walking' ? 0 : this.slidingPose === 'upsideDown' ? 2 : 4)
        : this.state === 'knocked' ? 2 : this.state === 'upsideDown' ? 3 : this.state === 'stunned' ? 4 : 0x22
    return { id, x, y, xSpeed, ySpeed, movingDirection, xPositionFraction, yPositionFraction, yMoveForce, intervalTimer, playerContact, scorePopup, state }
  }

  get boundBoxControl(): number {
    return this.inheritedBoxControl ?? (this.id === Goomba ? 9 : 3)
  }

  box(): CollisionBox {
    return retainedEnemyBox(this.x, this.y, this.boundBoxControl)
  }

  get restingShell(): boolean {
    return this.state === 'stunned' || this.state === 'upsideDown'
  }

  get flattened(): boolean {
    return this.id === Goomba && this.state === 'stunned'
  }

  clearForBottomMask(): void {
    this.id = GreenKoopa
    this.state = 'walking'
    this.falling = this.retainedStateOne = false
    this.intervalTimer = this.shellChain = 0
    this.scorePopup = undefined
  }

  sprite(screenLeftX: number, frame: number, frozen: boolean): EnemySprite {
    const x = this.x - screenLeftX
    if (this.id === DummyEnemy) {
      const defeated = this.state === 'defeated'
      return { x, y: this.y, flipH: ((this.retainedDirection ?? 0) & Left_Dir) !== 0,
        flipV: defeated ? true : undefined, dummy: !defeated && !frozen && (frame & 8) === 0 ? 'alternate' : 'base' }
    }
    if (this.id !== Goomba) {
      const buzzy = this.id === BuzzyBeetle
      const red = this.id === RedKoopa || this.id === DemotedRedKoopa
      const color = buzzy ? { buzzy: true as const } : red ? { red: true as const } : undefined
      const alternate = !frozen && (frame & 8) === 0
      if (this.state === 'defeated' || this.state === 'knocked' || this.state === 'upsideDown'
        || (this.state === 'sliding' && this.slidingPose === 'upsideDown')) {
        const waking = !buzzy && this.state !== 'defeated' && this.state !== 'sliding' && this.intervalTimer < 5 && alternate
        return { x, y: this.y + (buzzy ? 9 : 8), flipH: false, koopa: waking ? 'wakingUpsideDownShell' : 'upsideDownShell', ...color }
      }
      if (this.state === 'walking' || (this.state === 'sliding' && this.slidingPose === 'walking')) {
        const flipH = this.retainedDirection === undefined ? this.xSpeed < 0 : this.retainedDirection === Left_Dir
        return { x, y: this.y + (buzzy ? 8 : 0), flipH, koopa: alternate && this.state === 'walking' ? 'walk2' : 'walk1', ...color }
      }
      const waking = !buzzy && this.state === 'stunned' && this.intervalTimer < 5 && alternate
      return { x, y: this.y + 10, flipH: false, koopa: waking ? 'wakingShell' : 'shell', ...color }
    }
    if (this.flattened) {
      return { x, y: this.y + 17, flipH: false, flattened: true }
    }
    if (this.state === 'defeated') {
      return { x, y: this.y + 10, flipH: this.xSpeed < 0, flipV: true }
    }
    return {
      x,
      y: this.y + 8,
      flipH: (this.xSpeed < 0) !== (!frozen && (frame & 8) === 0),
    }
  }

  checkBackground(blocks: BlockBuffer, playerX: number | undefined, underwater = false): 'struckBlock' | 'shellBump' | undefined {
    if (this.id === DummyEnemy) return
    // SubtEnemyYPos gates the collision probes with an eight-bit addition.
    if (((this.y + 0x3e) & 0xff) < 0x44) return
    const belowScreen = this.retainedDirection !== undefined && this.y >= 0x100
    const probeX = this.x + 8
    const probeY = this.y + 0x18
    const under = blocks.readProbeByteAtPixel(probeX, probeY)
    if (under === STRUCK_BLOCK_METATILE) {
      blocks.clearProbeByteAtPixel(probeX, probeY)
      this.hitFromBelow(playerX ?? this.x, underwater)
      return 'struckBlock'
    }

    const penetration = ((this.y & 0x0f) - 8) & 0xff
    if (!blocksEnemy(under) || penetration >= 5) {
      if (this.id === RedKoopa && this.state === 'walking' && !this.falling) {
        this.turnAround()
        return
      }
      this.falling = true
      if (this.state === 'upsideDown' || this.state === 'stunned') this.state = 'knocked'
    } else if (this.falling) {
      if (this.state === 'walking' && this.id !== Goomba && playerX !== undefined
        && (this.retainedStateOne
          ? this.retainedDirection === (playerX <= this.x ? Right_Dir : Left_Dir)
          : (this.xSpeed < 0) !== (playerX <= this.x))) this.turnAround()
      this.y = (this.y & (belowScreen ? ~0x0f : 0xf0)) | 8
      this.ySpeed = this.yMoveForce = 0
      this.falling = false
      this.retainedStateOne = false
      if (this.state === 'knocked') {
        this.state = 'upsideDown'
        this.intervalTimer = 0x10
      }
      return
    }
    if (!this.restingShell && (belowScreen ? this.y & 0xff : this.y) >= 0x20) {
      const useByteProbe = this.retainedStateOne || belowScreen
      const direction = useByteProbe ? this.retainedDirection : this.xSpeed < 0 ? Left_Dir : Right_Dir
      if (direction !== Left_Dir && direction !== Right_Dir) return
      const sideX = this.x + (direction === Left_Dir ? 0 : 0x10)
      const side = useByteProbe ? blocks.readProbeByteAtPixel(sideX, this.y + 0x14)
        : blocks.getMetatileAtPixel(sideX, this.y + 0x14)
      if (blocksEnemy(side)) {
        this.turnAround()
        if (this.state === 'sliding') return 'shellBump'
      }
    }
  }

  move(frame: number): void {
    if (this.id === DummyEnemy) return
    if (this.falling || this.state === 'defeated') imposeGravity(this, 0x3d, 3)
    if (!this.restingShell) {
      const slowdown = this.state === 'sliding' && this.falling ? (this.xSpeed < 0 ? 0x18 : -0x18) : 0
      moveObjectHorizontally(this, this.xSpeed + slowdown)
    } else if (this.id !== Goomba && this.intervalTimer === 0) {
      this.state = 'walking'
      this.xSpeed = (frame & 1) === 0 ? this.walkingSpeed : -this.walkingSpeed
      if (this.retainedDirection !== undefined) this.retainedDirection = this.xSpeed < 0 ? Left_Dir : Right_Dir
    }
  }

  turnAround(): void {
    if (this.id === DummyEnemy) return
    this.xSpeed = -this.xSpeed
    if (this.retainedDirection !== undefined) this.retainedDirection ^= Left_Dir | Right_Dir
  }

  kick(playerX: number): void {
    this.slidingPose = this.state === 'stunned' ? 'rightSideUp' : 'upsideDown'
    // State $02 supplies its own gravity. A kick makes it $82, which moves only horizontally until bit 6 is set.
    if (this.state === 'knocked') this.falling = false
    this.state = 'sliding'
    this.xSpeed = playerX <= this.x ? 0x30 : -0x30
    if (this.retainedDirection !== undefined) this.retainedDirection = this.xSpeed < 0 ? Left_Dir : Right_Dir
  }

  stomp(revivalTimer: number): void {
    this.retainedStateOne = false
    this.falling = false
    this.state = 'stunned'
    this.intervalTimer = revivalTimer
  }

  demoteDummy(playerX: number): void {
    this.id = DemotedRedKoopa
    this.xSpeed = this.x >= playerX ? 8 : -8
    this.ySpeed = this.yMoveForce = 0
    this.retainedDirection = undefined
  }

  defeat(playerX: number, ySpeed = -3): void {
    this.state = 'defeated'
    this.retainedStateOne = false
    this.launchFromBlock(playerX, ySpeed)
  }

  private hitFromBelow(playerX: number, underwater: boolean): void {
    this.retainedStateOne = false
    if (this.id === Goomba) {
      // KillEnemyAboveBlock stuns once, then GiveOEPoints falls through to SetStun again.
      this.defeat(playerX)
    } else if (this.state === 'sliding') {
      // SetStun replaces the pose bits without clearing the sliding or falling bits.
      this.slidingPose = 'upsideDown'
    } else {
      this.state = 'knocked'
      this.falling = true
    }
    const retainedKoopa = this.retainedDirection !== undefined
    // The score setup leaves the projected X byte in A before the stun compares it.
    this.id = stunDemotionId(this.screenX & 0xff) ?? this.id
    this.launchFromBlock(playerX, retainedKoopa && underwater ? -1 : -3)
  }

  private launchFromBlock(playerX: number, ySpeed = -3): void {
    const raisedY = this.y - 2
    this.y = this.retainedDirection === undefined ? raisedY : (this.y & ~0xff) | (raisedY & 0xff)
    this.ySpeed = ySpeed
    this.xSpeed = this.x >= playerX ? 0x10 : -0x10
    if (this.retainedDirection !== undefined) this.retainedDirection = this.xSpeed < 0 ? Left_Dir : Right_Dir
  }
}

class PipePlant {
  readonly upY: number
  y: number
  ySpeed = 1
  moving = false
  frameTimer = 0
  readonly boundBoxControl = 9
  defeated = false
  defeatedYSpeed = 0
  movingDirection: number = Left_Dir
  playerContact = false
  screenX = 0
  scorePopup?: FloatingScore
  collisionBox?: CollisionBox

  constructor(readonly x: number, readonly downY: number) {
    this.y = downY
    this.upY = downY - 0x18
  }

  step(frame: number, player: MarioPlayer): void {
    if (this.frameTimer !== 0) return
    if (!this.moving) {
      // PlayerEnemyDiff supplies the low byte of the absolute distance.
      if (this.ySpeed > 0 && (Math.abs(this.x - player.x) & 0xff) < 0x21) return
      this.ySpeed = -this.ySpeed
      this.moving = true
    }
    if ((frame & 1) === 0 || player.isFrozen) return
    this.y += this.ySpeed
    if (this.y === (this.ySpeed < 0 ? this.upY : this.downY)) {
      this.moving = false
      this.frameTimer = 0x40
    }
  }

  box(): CollisionBox {
    return smallEnemyBox(this.x, this.y)
  }
}

class BulletBillEnemy {
  xSpeed = 0
  xPositionFraction = 0
  ySpeed = 0
  yMoveForce = 0
  yPositionFraction = 0
  movingDirection: number = Left_Dir
  frameTimer = 0
  launched = false
  defeated = false
  playerContact = false
  enemyContacts = 0
  screenX = 0
  scorePopup?: FloatingScore
  collisionBox?: CollisionBox

  constructor(public x: number, public y: number, readonly fromCannon: boolean) {}

  stun(playerX: number): void {
    this.defeated = true
    this.y = (this.y - 2) & 0xff
    this.ySpeed = -3
    this.xSpeed = this.x >= playerX ? 0x10 : -0x10
  }

  launch(playerX: number): boolean {
    const delta = this.x - playerX
    // SetupBB writes these before the proximity check, and KillBB leaves them in the slot.
    this.movingDirection = delta < 0 ? Right_Dir : Left_Dir
    this.xSpeed = delta < 0 ? 0x18 : -0x18
    // PlayerEnemyDiff leaves its page-subtraction carry set when the cannon is to Mario's right.
    if (((delta + 0x28 + Number(delta >= 0)) & 0xff) < 0x50) return false
    this.launched = true
    this.frameTimer = 0x0a
    return true
  }
}

type EnemyPositionFractions = Partial<Pick<RetiredEnemyMotion, 'xPositionFraction' | 'yPositionFraction'>>

abstract class CheepCheepEnemy {
  yPositionFraction: number
  yMoveForce = 0
  xPositionFraction: number
  defeated = false
  playerContact = false
  screenX = 0
  scorePopup?: FloatingScore
  collisionBox?: CollisionBox

  constructor(public x: number, public y: number, public xSpeed: number, public ySpeed: number, fractions?: EnemyPositionFractions) {
    this.xPositionFraction = fractions?.xPositionFraction ?? 0
    this.yPositionFraction = fractions?.yPositionFraction ?? 0
  }

  abstract move(): void

  defeat(speed: number): void {
    this.defeated = true
    this.y = (this.y - 2) & 0xff
    this.ySpeed = speed
    if (speed === 0) this.yMoveForce = 0
  }
}

class FlyingCheepCheepEnemy extends CheepCheepEnemy {
  enemyContacts = 0
  retainedDirection?: number
  boundBoxControl = 9

  constructor(x: number, xSpeed: number, fractions?: EnemyPositionFractions) {
    super(x, 0xf8, xSpeed, -5, fractions)
  }

  static fromRejectedRequest(residue: Partial<RetiredEnemyMotion>): FlyingCheepCheepEnemy {
    const fish = new FlyingCheepCheepEnemy(residue.x ?? 0, residue.xSpeed ?? 0, residue)
    // CheckpointEnemyID adds eight without changing the vertical page, even for a queued request.
    fish.y = checkpointEnemyY(residue.y ?? -0x100)
    fish.ySpeed = residue.ySpeed ?? 0
    fish.yMoveForce = residue.yMoveForce ?? 0
    fish.retainedDirection = residue.movingDirection ?? 0
    fish.boundBoxControl = residue.boundBoxControl ?? 0
    return fish
  }

  box(): CollisionBox {
    return retainedEnemyBox(this.x, this.y, this.boundBoxControl)
  }

  move(): void {
    if (this.defeated) {
      imposeGravity(this, 0x1c, 3)
      return
    }
    moveObjectHorizontally(this)
    imposeGravity(this, 0x0d, 5)
    const difference = (this.y - flyingFishForceThresholds[this.yMoveForce >> 4] + 0x80) & 0xff
    if (Math.abs(difference - 0x80) < 8) this.yMoveForce = (this.yMoveForce + 0x10) & 0xff
  }
}

interface RetiredEnemyMotion {
  x: number
  y: number
  xSpeed: number
  xPositionFraction: number
  ySpeed: number
  yMoveForce: number
  yPositionFraction: number
  movingDirection: number
  boundBoxControl: number
}

function retainedKoopaMotion(koopa: RetainedSlotKoopa): RetainedPowerUpMotion {
  const { xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce, movingDirection, intervalTimer } = koopa
  return { xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce, movingDirection, intervalTimer }
}

function checkpointEnemyY(y: number): number {
  return (y & ~0xff) | ((y + 8) & 0xff)
}

const retainedEnemyBoxOffsets = [
  [2, 8, 14, 32], [3, 20, 13, 32], [2, 20, 14, 32], [2, 9, 14, 21],
  [0, 0, 24, 6], [0, 0, 32, 13], [0, 0, 48, 13], [0, 0, 8, 8],
  [6, 4, 10, 8], [3, 14, 13, 20], [0, 2, 16, 21], [4, 4, 12, 28],
]

function retainedEnemyBox(x: number, y: number, control: number): CollisionBox {
  const [left, top, right, bottom] = retainedEnemyBoxOffsets[control]
  return { left: x + left, top: y + top, right: x + right, bottom: y + bottom }
}

class SwimmingCheepCheepEnemy extends CheepCheepEnemy {
  private readonly originY: number

  constructor(
    x: number, y: number, readonly id: typeof GreyCheepCheep | typeof RedCheepCheep,
    private readonly slot: number, private swimmingDown: boolean, fractions?: EnemyPositionFractions,
  ) {
    super(x, y, id === GreyCheepCheep ? -4 : -8, 0, fractions)
    this.originY = y
    // InitCheepCheep stores originY in CheepCheepOrigYPos ($0434,x = Enemy_Y_MoveForce,x).
    this.yMoveForce = y & 0xff
  }

  move(): void {
    if (this.defeated) {
      imposeGravity(this, 0x0f, 2)
      return
    }
    moveObjectHorizontally(this)
    if (this.slot < 2) return
    const fraction = this.yPositionFraction + (this.swimmingDown ? 0x20 : -0x20)
    this.y += fraction >> 8
    this.yPositionFraction = fraction & 0xff
    const difference = ((this.y - this.originY + 0x80) & 0xff) - 0x80
    if (Math.abs(difference) >= 0x0f) this.swimmingDown = difference < 0
  }
}

class BlooberEnemy {
  readonly xPositionFraction: number
  ySpeed = 0
  yMoveForce = 0
  yPositionFraction: number
  swimSpeed = 0
  intervalTimer = 0
  movingDirection: number = Left_Dir
  defeated = false
  playerContact = false
  screenX = 0
  scorePopup?: FloatingScore
  collisionBox?: CollisionBox

  constructor(public x: number, public y: number, private readonly slot: number, fractions?: EnemyPositionFractions) {
    this.xPositionFraction = fractions?.xPositionFraction ?? 0
    this.yPositionFraction = fractions?.yPositionFraction ?? 0
  }

  get xSpeed(): number {
    return this.swimSpeed
  }

  get swimPhase(): number {
    return this.ySpeed
  }

  get movingRight(): boolean {
    return this.movingDirection === Right_Dir
  }

  move(frame: number, random: number, secondaryHardMode: boolean, player?: MarioPlayer): void {
    if (this.defeated) {
      imposeGravity(this, 0x0f, 2)
      return
    }
    if (player && (random & (secondaryHardMode ? 0x03 : 0x3f)) === 0) {
      this.movingDirection = (this.slot & 1) !== 0 ? player.movingDirectionBits : this.x < player.x ? Right_Dir : Left_Dir
    }
    if (this.swimPhase === 2) {
      if (this.intervalTimer === 0 && (!player || ((this.y + 0x10) & 0xff) >= (player.y & 0xff))) {
        this.ySpeed = 0
      } else if ((frame & 1) === 0) {
        this.y = (this.y & ~0xff) | ((this.y + 1) & 0xff)
      }
    } else if ((frame & 7) === 0) {
      this.swimSpeed = this.yMoveForce += this.swimPhase === 0 ? 1 : -1
      if (this.swimPhase === 0 && this.swimSpeed === 2) this.ySpeed = 1
      else if (this.swimPhase === 1 && this.swimSpeed === 0) {
        this.ySpeed = 2
        this.intervalTimer = 2
      }
    }
    const y = (this.y - this.yMoveForce) & 0xff
    if (y >= 0x20) this.y = (this.y & ~0xff) | y
    this.x += this.movingRight ? this.swimSpeed : -this.swimSpeed
  }
}

class LakituEnemy {
  xSpeed = 0
  xPositionFraction = 0
  ySpeed = 0
  yMoveForce = 0
  yPositionFraction = 0
  movingDirection = Left_Dir
  retreating = false
  defeated = false
  playerContact = false
  screenX = 0
  scorePopup?: FloatingScore
  collisionBox?: CollisionBox

  constructor(public x: number, public y: number, readonly boundBoxControl: 3 | 8) {}

  box(): CollisionBox {
    return this.boundBoxControl === 8 ? flameBox(this.x, this.y) : koopaBox(this.x, this.y)
  }

  move(playerX: number, playerSpeed: number, scrollAmount: number): void {
    if (this.defeated) {
      imposeGravity(this, 0x3d, 3)
      return
    }
    if (this.retreating) {
      this.movingDirection = Left_Dir
      this.xSpeed = -0x10
    } else {
      const delta = this.x - playerX
      const distance = Math.min(Math.abs(delta) & 0xff, 0x3c)
      const towardPlayer = delta < 0 ? Right_Dir : Left_Dir
      if (distance === 0x3c && towardPlayer !== this.movingDirection) {
        if (this.movingDirection === Right_Dir && --this.xSpeed !== 0) {
          moveObjectHorizontally(this)
          return
        }
        this.movingDirection = towardPlayer
      }
      // The rightward direction byte doubles as the nonzero Y speed read by PlayerLakituDiff.
      const scrolling = this.movingDirection === Right_Dir && playerSpeed !== 0 && scrollAmount !== 0
      const base = !scrolling ? 0x15 : (playerSpeed & 0xff) >= 0x19 && scrollAmount >= 2 ? 0x40 : 0x30
      const speed = base - 1 - (distance >> 2)
      this.xSpeed = this.movingDirection === Left_Dir ? -speed : speed
    }
    moveObjectHorizontally(this)
  }

  defeat(playerX: number, water: boolean, stomped: boolean): void {
    this.defeated = true
    this.y = (this.y & ~0xff) | ((this.y - 2) & 0xff)
    if (stomped) {
      this.xSpeed = this.ySpeed = this.yMoveForce = 0
    } else {
      this.movingDirection = this.x >= playerX ? Right_Dir : Left_Dir
      this.xSpeed = this.movingDirection === Right_Dir ? 0x10 : -0x10
      this.ySpeed = water ? -1 : -3
    }
  }
}

class SpinyEnemy {
  xSpeed = 0
  xPositionFraction = 0
  ySpeed = -3
  yMoveForce = 0
  yPositionFraction = 0
  state: 'egg' | 'walking' | 'falling' | 'stunned' | 'recovering' | 'defeated' = 'egg'
  movingDirection = Right_Dir
  playerContact = false
  enemyContacts = 0
  screenX = 0
  scorePopup?: FloatingScore
  collisionBox?: CollisionBox

  constructor(public x: number, public y: number, readonly boundBoxControl = 9) {}

  static fromRecord(x: number, y: number, residue?: RetiredEnemyMotion): SpinyEnemy {
    const enemy = new SpinyEnemy(x, (y + 8) & 0xff, residue?.boundBoxControl ?? 0)
    enemy.state = 'walking'
    enemy.xSpeed = residue?.xSpeed ?? 0
    enemy.xPositionFraction = residue?.xPositionFraction ?? 0
    enemy.ySpeed = residue?.ySpeed ?? 0
    enemy.yMoveForce = residue?.yMoveForce ?? 0
    enemy.yPositionFraction = residue?.yPositionFraction ?? 0
    enemy.movingDirection = residue?.movingDirection ?? 0
    return enemy
  }

  checkBackground(blocks: BlockBuffer, frame: number, playerX: number, water: boolean): boolean {
    if (this.state !== 'defeated' && this.y >= 0x25 && this.y < 0xc2) {
      const column = (this.x + 8) >> 4
      const row = (this.y + 0x18 - 0x20) >> 4
      const under = blocks.getMetatile(column, row)
      if (under === STRUCK_BLOCK_METATILE) {
        blocks.setMetatile(column, row, 0)
        this.state = 'stunned'
        this.launchFromBlock(playerX, water)
        return true
      }
      const onFloor = blocksEnemy(under) && (((this.y & 0x0f) - 8) & 0xff) < 5
      if (onFloor && this.state !== 'walking') {
        if (this.state === 'stunned') {
          this.state = 'recovering'
        } else {
          const faceLeft = (frame & 7) !== 0 && this.x >= playerX
          this.state = 'walking'
          this.movingDirection = faceLeft ? Left_Dir : Right_Dir
          this.xSpeed = faceLeft ? -8 : 8
        }
        this.y = (this.y & ~0x0f) | 8
        this.ySpeed = this.yMoveForce = 0
      } else {
        if (!onFloor && this.state === 'walking') this.state = 'falling'
        if (this.movingDirection === Left_Dir || this.movingDirection === Right_Dir) {
          const sideX = this.x + (this.movingDirection === Left_Dir ? 0 : 16)
          if (blocksEnemy(blocks.getMetatileAtPixel(sideX, this.y + 0x14))) this.turnAround()
        }
      }
    }
    return false
  }

  move(frame: number, walkingSpeed: number): void {
    if (this.state === 'recovering') {
      this.state = 'walking'
      this.movingDirection = (frame & 1) === 0 ? Right_Dir : Left_Dir
      this.xSpeed = this.movingDirection === Right_Dir ? walkingSpeed : -walkingSpeed
      return
    }
    if (this.state !== 'walking') imposeGravity(this, this.state === 'egg' ? 0x20 : 0x3d, 3)
    moveObjectHorizontally(this)
  }

  turnAround(): void {
    this.xSpeed = -this.xSpeed
    this.movingDirection = this.movingDirection === Left_Dir ? Right_Dir : Left_Dir
  }

  defeat(playerX: number, water: boolean): void {
    this.state = 'defeated'
    this.launchFromBlock(playerX, water)
  }

  private launchFromBlock(playerX: number, water: boolean): void {
    this.y = (this.y & ~0xff) | ((this.y - 2) & 0xff)
    this.ySpeed = water ? -1 : -3
    this.movingDirection = this.x >= playerX ? Right_Dir : Left_Dir
    this.xSpeed = this.movingDirection === Right_Dir ? 0x10 : -0x10
  }
}

type EnemyPairTarget = NormalEnemy | ParatroopaEnemy | SpinyEnemy | FlyingCheepCheepEnemy | HammerBroEnemy | PodobooEnemy | BulletBillEnemy

function isEnemyPairTarget(enemy: unknown): enemy is EnemyPairTarget {
  return enemy instanceof NormalEnemy || enemy instanceof ParatroopaEnemy
    || enemy instanceof SpinyEnemy || enemy instanceof FlyingCheepCheepEnemy
    || enemy instanceof HammerBroEnemy || enemy instanceof PodobooEnemy
    || (enemy instanceof BulletBillEnemy && !enemy.fromCannon)
}

function canCollideInEnemyPair(enemy: EnemyPairTarget): boolean {
  if (enemy instanceof FlyingCheepCheepEnemy || enemy instanceof HammerBroEnemy
    || enemy instanceof PodobooEnemy || enemy instanceof BulletBillEnemy) {
    // The pair scan needs the right sprite column onscreen.
    return !enemy.defeated && enemy.screenX <= 247
  }
  return enemy instanceof ParatroopaEnemy || enemy.state !== 'defeated'
}

class HammerBroEnemy {
  xSpeed = 0
  xPositionFraction: number
  ySpeed = 0
  yMoveForce = 0
  yPositionFraction: number
  throwTimer = 0
  throwingHammer = false
  frameTimer = 0
  intervalTimer: number
  airborne = false
  defeated = false
  movingDirection: number = Left_Dir
  playerContact = false
  enemyContacts = 0
  screenX = 0
  scorePopup?: FloatingScore
  collisionBox?: CollisionBox

  constructor(public x: number, public y: number, secondaryHardMode: boolean, fractions?: EnemyPositionFractions, public jumpTimer = 0) {
    this.intervalTimer = secondaryHardMode ? 0x50 : 0x80
    this.xPositionFraction = fractions?.xPositionFraction ?? 0
    this.yPositionFraction = fractions?.yPositionFraction ?? 0
  }

  checkBackground(blocks: BlockBuffer, playerX: number, random: number): boolean {
    if (this.defeated || this.y < 6 || this.y >= 0xc2) return false
    const under = blocks.readProbeByteAtPixel(this.x + 8, this.y + 0x18)
    if (under === STRUCK_BLOCK_METATILE) {
      this.defeat(playerX, -4)
      return true
    }
    if (under === undefined || under === 0 || this.frameTimer !== 0) {
      this.airborne = true
      return false
    }
    this.y = (this.y & 0xf0) | 8
    this.ySpeed = this.yMoveForce = 0
    this.airborne = false
    const sideX = this.x + (this.movingDirection === Right_Dir ? 16 : 0)
    if (this.y >= 0x20 && blocksEnemy(blocks.getMetatileAtPixel(sideX, this.y + 0x14))) {
      this.startJump(-6, 0x20, random)
    }
    return false
  }

  move(
    frame: number, playerX: number, random: number, nextRandom: number, secondaryHardMode: boolean, spawnHammer?: () => boolean,
  ): void {
    if (!this.defeated) {
      if (this.jumpTimer > 0) {
        this.jumpTimer--
        if (spawnHammer) {
          if (this.throwTimer === 0) {
            this.throwTimer = secondaryHardMode ? 0x1c : 0x30
            if (spawnHammer()) this.throwingHammer = true
            else this.throwTimer--
          } else {
            this.throwTimer--
          }
        }
      } else if (!this.airborne) {
        const shortJump = this.y < 0x70 || (this.y < 0x80 && (random & 1) !== 0)
        const longPass = secondaryHardMode && this.y < 0x70 && (nextRandom & 1) !== 0
        this.startJump(shortJump ? -3 : -6, longPass ? 0x37 : 0x20, random)
      }
      this.movingDirection = this.x < playerX ? Right_Dir : Left_Dir
      this.xSpeed = this.movingDirection === Left_Dir && this.intervalTimer === 0 ? -8 : (frame & 0x40) === 0 ? 4 : -4
    }
    if (this.airborne || this.defeated) imposeGravity(this, 0x3d, 3)
    moveObjectHorizontally(this)
  }

  defeat(playerX: number, speed: number, stomped = false): void {
    this.defeated = true
    this.y = (this.y & ~0xff) | ((this.y - 2) & 0xff)
    this.ySpeed = speed
    if (stomped) {
      this.xSpeed = this.yMoveForce = 0
    } else {
      this.movingDirection = this.x >= playerX ? Right_Dir : Left_Dir
      this.xSpeed = this.movingDirection === Right_Dir ? 0x10 : -0x10
    }
  }

  private startJump(speed: number, duration: number, random: number): void {
    this.airborne = true
    this.ySpeed = speed
    this.frameTimer = duration
    this.jumpTimer = random | 0xc0
  }
}

class PodobooEnemy {
  xSpeed: number
  readonly xPositionFraction: number
  movingDirection: number = Left_Dir
  y = 0x102
  ySpeed = 0
  yMoveForce = 0
  yPositionFraction: number
  intervalTimer = 1
  defeated = false
  playerContact = false
  enemyContacts = 0
  screenX = 0
  scorePopup?: FloatingScore
  collisionBox?: CollisionBox

  constructor(readonly x: number, residue?: RetiredEnemyMotion) {
    this.xSpeed = residue?.xSpeed ?? 0
    this.xPositionFraction = residue?.xPositionFraction ?? 0
    this.yPositionFraction = residue?.yPositionFraction ?? 0
  }

  defeat(playerX: number, speed: number): void {
    this.defeated = true
    this.y = (this.y & ~0xff) | ((this.y - 2) & 0xff)
    this.ySpeed = speed
    this.movingDirection = this.x >= playerX ? Right_Dir : Left_Dir
    this.xSpeed = this.movingDirection === Right_Dir ? 0x10 : -0x10
  }

  move(random: number): void {
    if (this.intervalTimer === 0) {
      this.y = 0x102
      this.movingDirection = Left_Dir
      this.ySpeed = -7
      this.yMoveForce = random | 0x80
      this.intervalTimer = (random & 0x0f) | 6
      this.defeated = false
    }
    imposeGravity(this, 0x1c, 3)
  }

  box(screenLeftX: number): CollisionBox | undefined {
    if (this.screenX < -7 || this.screenX > 255 || this.y < 0 || this.y >= 240 || this.defeated) return
    return clipEnemyBox(smallEnemyBox(this.x, this.y), screenLeftX)
  }
}

class BalanceLift {
  yPositionFraction: number
  ySpeed = 0
  yMoveForce = 0
  falling = false
  scorePopup?: FloatingScore

  constructor(readonly x: number, public y: number, readonly slot: number, readonly partner?: BalanceLift, fractions?: EnemyPositionFractions) {
    this.yPositionFraction = fractions?.yPositionFraction ?? 0
  }

  stop(): void {
    this.ySpeed = this.yMoveForce = 0
  }
}

class DroppingPlatform {
  yPositionFraction: number
  ySpeed = 0
  yMoveForce = 0

  constructor(readonly x: number, public y: number, readonly boundBoxControl: 5 | 6, fractions?: EnemyPositionFractions) {
    this.yPositionFraction = fractions?.yPositionFraction ?? 0
  }

  move(): void {
    imposeGravity(this, 0x7f, 2)
  }
}

class Vine {
  height: number
  tailSlot?: number
  scorePopup?: FloatingScore
  readonly startY: number
  private growthOriginY: number

  constructor(public x: number, y: number, previous?: Vine) {
    this.height = previous?.height ?? 0
    this.startY = previous?.startY ?? y
    this.growthOriginY = y + this.height
    if (previous) this.tailSlot = previous.tailSlot ?? ORDINARY_ENEMY_SLOTS
  }

  get y(): number {
    return (this.growthOriginY - this.height) & 0xff
  }

  set y(y: number) {
    this.growthOriginY = (y & 0xff) + this.height
  }
}

class Jumpspring {
  y: number
  scorePopup?: FloatingScore

  constructor(public x: number, public fixedY: number) {
    this.y = fixedY
  }

  get xSpeed(): number {
    return signedByte(this.fixedY)
  }
}

class VerticalLift {
  readonly x: number
  yPositionFraction: number
  readonly ySpeed: -1 | 0
  readonly yMoveForce: number

  constructor(up: boolean, x: number, public y: number, readonly boundBoxControl: 4 | 5 | 6, fractions?: EnemyPositionFractions) {
    this.x = x + 0x0c
    this.ySpeed = up ? -1 : 0
    this.yMoveForce = up ? 0x10 : 0xf0
    this.yPositionFraction = fractions?.yPositionFraction ?? 0
  }

  move(): void {
    moveObjectVertically(this)
    // MoveLiftPlatforms writes only the position low byte.
    this.y &= 0xff
  }
}

class OscillatingPlatform {
  readonly topY: number
  readonly centerY: number
  ySpeed = 0
  yMoveForce = 0
  yPositionFraction: number

  constructor(readonly x: number, public y: number, readonly boundBoxControl: 5 | 6, fractions?: EnemyPositionFractions) {
    this.topY = y < 0x80 ? y : (-y & 0xff)
    this.centerY = y + (y < 0x80 ? 0x40 : -0x40)
    this.yPositionFraction = fractions?.yPositionFraction ?? 0
  }

  get xPositionFraction(): number {
    return this.topY
  }

  get xSpeed(): number {
    return signedByte(this.centerY)
  }

  move(frame: number): void {
    moveVerticalPatrol(this, frame, this.topY, this.centerY, 5, 3)
  }
}

class HorizontalPlatform {
  primaryCounter = 0
  secondaryCounter = 0
  xPositionFraction: number
  xSpeed = 0

  constructor(public x: number, readonly y: number, readonly boundBoxControl: 5 | 6, fractions?: EnemyPositionFractions) {
    this.xPositionFraction = fractions?.xPositionFraction ?? 0
  }

  move(frame: number): void {
    moveHorizontalPatrol(this, frame, 0x0e)
  }
}

class RightwardPlatform {
  xSpeed = 0
  xPositionFraction: number

  constructor(public x: number, readonly y: number, readonly boundBoxControl: 5 | 6, fractions?: EnemyPositionFractions) {
    this.xPositionFraction = fractions?.xPositionFraction ?? 0
  }

  move(): void {
    moveObjectHorizontally(this)
  }
}

class FirebarEnemy {
  bowserRear?: RedirectedBowserRear
  readonly x: number
  readonly y: number
  readonly spinSpeed: number
  readonly counterClockwise: boolean
  readonly boundBoxControl = 3
  spinState = 0
  lastVisibleBalls = 0

  constructor(readonly id: number, x: number, y: number, readonly frontSlot: number,
    readonly duplicateSlot?: number, readonly tail?: NormalEnemy | NoRunEnemy,
  ) {
    const variant = id - FirstShortFirebar
    this.x = x + 4
    this.y = (y + 4) & 0xff
    this.spinSpeed = (variant & 1) === 0 ? 0x28 : 0x38
    this.counterClockwise = (variant & 2) !== 0
  }

  stepRotation(frozen: boolean): void {
    if (!frozen) {
      const delta = this.counterClockwise ? -this.spinSpeed : this.spinSpeed
      this.spinState = (this.spinState + delta) & 0x1fff
    }
    const angle = this.spinState >> 8
    if (this.id === LongFirebar && (angle === 8 || angle === 24)) this.spinState += 0x100
  }

  sprite(screenX: number, frame: number, spriteOffsets?: Uint8Array, tailSlot = this.duplicateSlot) {
    const x = screenX & 0xff
    const angle = this.spinState >> 8
    const horizontal = angle & 0x0f
    const vertical = (angle + 8) & 0x0f
    const mirror = firebarMirror[angle >> 3]
    const segments: FirebarSegment[] = []
    const pivotOamOffset = spriteOffsets?.[this.frontSlot]
    const duplicateOamOffset = tailSlot === undefined ? undefined : spriteOffsets?.[tailSlot]
    const segmentCount = this.id === LongFirebar ? 11 : 5
    let visibleBalls = 0
    for (let segment = 0; segment < segmentCount; segment++) {
      const offsets = firebarOffsets[segment]
      const dx = offsets[Math.min(horizontal, 16 - horizontal)]
      const dy = offsets[Math.min(vertical, 16 - vertical)]
      const segmentX = (x + ((mirror & 1) !== 0 ? dx : -dx)) & 0xff
      const hidden = Math.abs(segmentX - x) >= 0x59
      if (!hidden) visibleBalls++
      if (hidden && this.id !== LongFirebar) continue
      const y = hidden ? 0xf8 : (this.y + ((mirror & 2) !== 0 ? dy : -dy)) & 0xff
      const part: FirebarSegment = { x: segmentX, y }
      const base = segment < 5 ? pivotOamOffset : duplicateOamOffset
      if (base !== undefined) part.oamOffset = base + 4 * (segment < 5 ? segment + 1 : segment - 5)
      segments.push(part)
    }
    this.lastVisibleBalls = visibleBalls
    const firebar = { alternate: (frame & 4) !== 0, segments, ...(pivotOamOffset === undefined ? {} : { pivotOamOffset }) }
    return { x, y: this.y, flipH: (frame & 8) !== 0, firebar }
  }
}

type BowserHalf = 0 | 1
interface BowserHalfContact extends ScoreTarget {
  playerContact: boolean
  collisionBox?: CollisionBox
  defeated?: boolean
}

interface BowserDuplicateContact extends BowserHalfContact {
  bowser?: BowserEnemy
  disguise?: BowserDisguise
  copiedSlot?: number
  worldX?: number
  retainedNoRunId?: NoRunEnemy['id']
}

interface RedirectedBowserRear extends BowserDuplicateContact {
  bowser: BowserEnemy
  defeated: boolean
  x: number
}

interface BowserBody {
  x: number
  y: number
  xSpeed: number
  ySpeed: number
  yMoveForce: number
  yPositionFraction: number
  movingDirection: number
  frameTimer: number
  defeated: boolean
  disguise?: BowserDisguise
}

class OccupiedBowserRear implements RedirectedBowserRear, BowserBody {
  defeated = false
  disguise?: BowserDisguise
  movingDirection = Left_Dir
  frameTimer = 0
  screenX = 0
  xSpeed = 0
  xPositionFraction = 0
  y = 0
  ySpeed = 0
  yPositionFraction = 0
  yMoveForce = 0
  playerContact = false
  collisionBox?: CollisionBox

  constructor(public bowser: BowserEnemy, public x: number, public scorePopup?: FloatingScore) {}
}

class BowserEnemy {
  readonly originX: number
  readonly #health: { hitPoints: number }
  bodyControls = 0
  bridgeCollapseOffset = 0
  fireBreathTimer = 0xdf
  flameRequested = false
  movingDirection = 0xdf
  feetCounter = 0x20
  frameTimer = 0x20
  movementSpeed = 2
  patrolRange = 0
  xSpeed: number
  xPositionFraction: number
  ySpeed: number
  yMoveForce: number
  yPositionFraction: number
  defeated = false
  disguise?: BowserDisguise
  readonly halves: [BowserHalfContact, BowserDuplicateContact] = [
    { screenX: 0, y: 0, playerContact: false },
    { screenX: 0, y: 0, playerContact: false },
  ]

  constructor(
    readonly frontSlot: number, readonly rearSlot: number, public x: number, public y: number,
    health: { hitPoints: number }, residue?: RetiredEnemyMotion,
  ) {
    this.originX = x
    this.#health = health
    this.hitPoints = 5
    this.xSpeed = residue?.xSpeed ?? 0
    this.xPositionFraction = residue?.xPositionFraction ?? 0
    this.ySpeed = residue?.ySpeed ?? 0
    this.yMoveForce = residue?.yMoveForce ?? 0
    this.yPositionFraction = residue?.yPositionFraction ?? 0
  }

  get hitPoints(): number {
    return this.#health.hitPoints
  }

  set hitPoints(value: number) {
    this.#health.hitPoints = value
  }

  get bridgeFalling(): boolean {
    return this.bridgeCollapseOffset === bridgeCollapseData.length
  }

  tickTimers(): void {
    if (this.frameTimer > 0) this.frameTimer--
    if (this.fireBreathTimer > 0) this.fireBreathTimer--
  }

  patrol(frame: number, randomByte: number, playerX: number | undefined, body: BowserBody = this): void {
    if ((this.bodyControls & 0x80) !== 0) return
    if (--this.feetCounter === 0) {
      this.feetCounter = 0x20
      this.bodyControls ^= 1
    }
    if ((frame & 0x0f) === 0) body.movingDirection = Left_Dir
    const x = body.x & 0xff
    if (body.frameTimer !== 0 && playerX !== undefined && playerX > body.x) {
      body.movingDirection = Right_Dir
      this.movementSpeed = 2
      body.frameTimer = this.fireBreathTimer = 0x20
      if (x >= 0xc8) return
    }
    if ((frame & 3) !== 0) return
    if (x === (this.originX & 0xff)) this.patrolRange = bowserPatrolRanges[randomByte & 3]
    // GetDToO writes only Bowser's low X byte, without carrying into the page.
    body.x = (body.x & ~0xff) | ((x + this.movementSpeed) & 0xff)
    if (body.movingDirection === Right_Dir) return
    const distance = ((body.x - this.originX + 0x80) & 0xff) - 0x80
    if (Math.abs(distance) >= this.patrolRange) this.movementSpeed = distance < 0 ? 1 : -1
  }

  rearPosition(rearPageX = this.originX, rearPageY = 0, body: BowserBody = this): { x: number; y: number } {
    const offset = (body.movingDirection & Right_Dir) !== 0 ? -16 : 16
    // CopyFToR leaves the destination's current page bytes alone.
    return { x: (rearPageX & ~0xff) | ((body.x + offset) & 0xff), y: rearPageY | ((body.y + 8) & 0xff) }
  }

  sprite(half: BowserHalf, x: number, y: number, body: BowserBody): EnemySprite | undefined {
    const drawY = body.defeated && half === 1 ? y - 16 : y
    if (x < -7 || x > 255 || y < -7 || y >= 0xf8 || drawY >= 240) return
    const flipH = (body.movingDirection & Left_Dir) !== 0
    const bowserPose = half === 0
      ? (this.bodyControls & 0x80) !== 0 ? 'frontOpen' : 'front'
      : (this.bodyControls & 1) !== 0 ? 'rearAlternate' : 'rear'
    return body.defeated ? { x, y: drawY, flipH, flipV: true, bowserPose } : { x, y: drawY, flipH, bowserPose }
  }

  dropDisguise(): void {
    if (this.disguise === Bloober) imposeGravity(this, 0x0f, 2)
    else imposeGravity(this, 0x3d, 3)
  }
}

class BowserFlameEnemy {
  xSpeed: number
  xPositionFraction = 0
  ySpeed: number
  movingDirection: number
  defeated = false
  playerContact = false
  screenX = 0
  scorePopup?: FloatingScore
  collisionBox?: CollisionBox

  constructor(
    public x: number, public y: number, readonly targetY: number | undefined, readonly yMoveForce: number,
    private readonly travelXSpeed: number, residue?: RetiredEnemyMotion, readonly yPositionFraction = 0, readonly boundBoxControl = 8,
  ) {
    this.xSpeed = residue?.xSpeed ?? 0
    this.ySpeed = residue?.ySpeed ?? 0
    this.movingDirection = residue?.movingDirection ?? 0
  }

  move(): void {
    moveObjectHorizontally(this, this.travelXSpeed)
    if (this.y !== this.targetY) this.y = (this.y + this.yMoveForce) & 0xff
  }

  stun(playerX: number, ySpeed: number): void {
    this.defeated = true
    this.y = (this.y & ~0xff) | ((this.y - 2) & 0xff)
    this.ySpeed = ySpeed
    this.movingDirection = this.x >= playerX ? Right_Dir : Left_Dir
    this.xSpeed = this.movingDirection === Right_Dir ? 0x10 : -0x10
  }

  box(screenLeftX: number): CollisionBox | undefined {
    if (!savedEnemyBoxInView(this.x - screenLeftX, this.y)) return
    return clipEnemyBox(retainedEnemyBox(this.x, this.y, this.boundBoxControl), screenLeftX)
  }
}

class RetainerEnemy {
  readonly y = 0xb8

  constructor(readonly x: number) {}
}

class NoRunEnemy {
  scorePopup?: FloatingScore

  constructor(
    readonly id: typeof FlyCheepCheepFrenzy | typeof BowserFlame | typeof Fireworks
      | typeof BBill_CCheep_Frenzy | typeof Stop_Frenzy | 0x19 | 0x1a,
    public x: number, public y: number,
  ) {}
}

abstract class ParatroopaEnemy {
  readonly boundBoxControl = 3
  movingDirection: typeof Left_Dir | typeof Right_Dir = Left_Dir
  xPositionFraction = 0
  y: number
  ySpeed = 0
  yMoveForce = 0
  yPositionFraction = 0
  playerContact = false
  enemyContacts = 0
  collisionBox?: CollisionBox

  constructor(readonly koopaId: typeof GreenKoopa | typeof DemotedRedKoopa, public x: number, recordY: number) {
    this.y = recordY + 8
  }

  demote(screenX: number, walkingSpeed: number): NormalEnemy {
    const koopa = new NormalEnemy(this.koopaId, this.x, this.y, walkingSpeed, false)
    koopa.screenX = screenX
    koopa.collisionBox = this.collisionBox
    koopa.playerContact = this.playerContact
    koopa.enemyContacts = this.enemyContacts
    koopa.xPositionFraction = this.xPositionFraction
    koopa.yPositionFraction = this.yPositionFraction
    return koopa
  }

  abstract move(frame: number): void
}

class RedParatroopaEnemy extends ParatroopaEnemy {
  readonly originY: number
  readonly centerY: number
  xSpeed: number

  constructor(x: number, recordY: number) {
    super(DemotedRedKoopa, x, recordY)
    this.originY = this.y
    this.centerY = this.originY + (this.originY < 0x80 ? 0x30 : -0x20)
    // InitRedPTroopa stores Enemy_Y_Position in RedPTroopaOrigXPos ($0401,x = Enemy_X_MoveForce,x)
    // and the center Y in RedPTroopaCenterYPos ($58,x = Enemy_X_Speed,x).
    this.xPositionFraction = this.originY & 0xff
    this.xSpeed = signedByte(this.centerY)
  }

  move(frame: number): void {
    moveVerticalPatrol(this, frame, this.originY, this.centerY, 3, 2)
  }
}

class BouncingParatroopaEnemy extends ParatroopaEnemy {
  xSpeed = -8

  constructor(x: number, recordY: number) {
    super(GreenKoopa, x, recordY)
  }

  checkBackground(blocks: BlockBuffer): void {
    if (((this.y + 0x3e) & 0xff) < 0x44) return
    if (((this.ySpeed + 2) & 0xff) >= 3
      && blocksEnemy(blocks.readProbeByteAtPixel(this.x + 8, this.y + 0x18))) {
      this.y = (this.y & 0xf0) | 8
      this.ySpeed = -3
      this.yMoveForce = 0
    }
    if (this.y >= 0x20) {
      const sideX = this.x + (this.movingDirection === Left_Dir ? 0 : 16)
      if (blocksEnemy(blocks.getMetatileAtPixel(sideX, this.y + 0x14))) this.turnAround()
    }
  }

  move(): void {
    imposeGravity(this, 0x1c, 3)
    moveObjectHorizontally(this)
  }

  turnAround(): void {
    this.xSpeed = -this.xSpeed
    this.movingDirection = this.movingDirection === Left_Dir ? Right_Dir : Left_Dir
  }
}

class FlyingParatroopaEnemy extends ParatroopaEnemy {
  primaryCounter = 0
  secondaryCounter = 0
  xSpeed = 0

  constructor(x: number, recordY: number) {
    super(GreenKoopa, x, recordY)
  }

  move(frame: number): void {
    moveHorizontalPatrol(this, frame, 0x13)
    this.movingDirection = (this.primaryCounter & 2) !== 0 ? Right_Dir : Left_Dir
    if ((frame & 3) === 0) this.y = (this.y + ((frame & 0x40) !== 0 ? 1 : -1)) & 0xff
  }
}

export class EnemySystem {
  private readonly stream: EnemyDataStream
  private readonly largePlatformBoxControl: 5 | 6
  private readonly cannons = new Array<(CannonSpawn & { timer: number }) | undefined>(6).fill(undefined)
  private cannonOffset = 0
  private currentEntrance?: EnemyEntrance
  private readonly slots = new Array<
    NormalEnemy | PipePlant | BalanceLift | DroppingPlatform | VerticalLift | OscillatingPlatform | HorizontalPlatform | RightwardPlatform | ParatroopaEnemy
    | FirebarEnemy | BowserEnemy | OccupiedBowserRear | BowserFlameEnemy | PodobooEnemy | HammerBroEnemy | BulletBillEnemy | CheepCheepEnemy
    | BlooberEnemy | LakituEnemy | SpinyEnemy | RetainerEnemy | NoRunEnemy | Jumpspring | Vine
    | typeof CastleFlagSlot | typeof FireworkSlot | typeof OrdinaryPowerUpSlot | typeof WarpZoneObject | undefined
  >(ORDINARY_ENEMY_SLOTS + 1).fill(undefined)
  private readonly output: EnemySprite[] = []
  private readonly spriteBaseOffsets = new WeakMap<EnemySprite, number>()
  private readonly normalSpriteBankY = new WeakMap<EnemySprite, number>()
  private readonly stagedSpecialBankWrites: number[] = []
  private readonly stagedLinkedTileOwners = new Map<number, EnemySprite | ScorePopupSprite | undefined>()
  ordinaryPowerUpDispatched = false
  castleFlagDispatched = false
  private readonly popupOutput: ScorePopupSprite[] = []
  private readonly popupOffsets = new WeakMap<ScorePopupSprite, { oamOffset: number; linked: boolean }>()
  private unpairedBalanceLift?: BalanceLift
  private latestLinkedEnemy?: BowserEnemy | FirebarEnemy
  private readonly bowserHealth = { hitPoints: 0 }
  private retiredDuplicatePageX?: number
  private retiredDuplicatePageY?: number
  private readonly retiredEnemyMotion: (RetiredEnemyMotion | undefined)[] = []
  private readonly hammerBroJumpTimers = new Uint8Array(ORDINARY_ENEMY_SLOTS)
  private readonly streamPositions: (Partial<Pick<RetiredEnemyMotion, 'x' | 'y'>> | undefined)[] = []
  private readonly savedFireballBoxes = new Array<CollisionBox>(ORDINARY_ENEMY_SLOTS)
    .fill({ left: 0, right: 0, top: 0, bottom: 0 })
  private readonly fireballBoxMasked = new Uint8Array(ORDINARY_ENEMY_SLOTS)
  private readonly unreservedBowserRears = new Map<number, BowserDuplicateContact>()
  private readonly unreservedFirebarTails = new Map<number, NormalEnemy>()
  private readonly inactiveFrenzySlots = new Map<number, NoRunEnemy>()
  private readonly fallbackFrenzyIds: (number | undefined)[] = []
  private specialSlotFlagOverride?: number
  private readonly castleFlags: ({ x: number | undefined; y?: number; state: number; intervalTimer: number } | undefined)[] = []
  private readonly slotFiveCastleFlagScore: Pick<ScoreTarget, 'scorePopup'> = {}
  private vineHistory?: Vine
  private enemyGraphicsScratch = 0
  private enemyRelativeX = 0
  private readonly pendingRopeWrites: number[] = []
  private readonly randomBits: Uint8Array
  private frame = 0
  private lastScreenLeftX = 0
  private intervalControl = 0
  private stompTimer = 0
  private flameTimerIndex = 0
  private frenzyTimer = 0
  private fireworkRequested = false
  private retiredSlotFiveFirework?: FireworkState
  private releasedSlotFiveSpring?: Jumpspring
  private lakituReappearCount = 0
  private queuedAreaFrenzy?: number
  private areaFrenzy?: typeof BBill_CCheep_Frenzy | typeof FlyCheepCheepFrenzy | typeof Spiny
  private frenzyHeightMask = 0
  private pendingFlame = false
  private bowserFrontSlot?: number
  private noiseCue?: NoiseCue
  private _score = 0
  private _extraLives = 0
  private _enemyCounts: EnemyEstimateCounts = emptyEnemyCounts()
  private _cannonCounts: CannonEstimateCounts = emptyCannonCounts()
  private readonly estimateParams: NmiEstimateParams

  constructor(
    data: Uint8Array, private readonly blocks: BlockBuffer, private readonly worldNumber: number = World1,
    private readonly queueSquareOneCue?: (cue: SquareOneCue) => void,
    private readonly areaType: number = AreaType.Ground,
    private readonly releaseWarpZoneLock?: () => boolean,
    private readonly queueSquareTwoCue?: (cue: SquareTwoCue) => void,
    private readonly secondaryHardMode = false,
    private readonly primaryHardMode = false,
    private readonly miscObjects?: Pick<MiscObjects, 'spawnHammer'>,
    private readonly checkAreaLoop?: () => number | undefined,
    private readonly vramBuffer1?: VramBuffer1Budget,
    private readonly sharedRandomRegister?: Uint8Array,
    private readonly specialSlotOccupied?: () => boolean,
    private readonly onSpecialSlotClaim?: (
      preservePowerUpMotion?: boolean, retainedMotion?: RetainedPowerUpMotion,
    ) => PowerUpTakeover | undefined,
    private readonly externalSpecialSlotPosition?: () => { x: number; y: number; motion?: Readonly<Partial<PowerUpMotion>> } | undefined,
    private readonly spawnStreamPowerUp?: (x: number, y: number, big: boolean) => void,
    private readonly secondFireballY?: () => number,
    private readonly rearmStreamPowerUp?: (big: boolean, position?: RearmedSlotPosition, koopa?: RetainedSlotKoopa) => void,
    private readonly dispatchOrdinaryPowerUp?: (
      phase: number, scrollX: number, oamOffset: number | undefined, contact: AliasedPowerUpContact | undefined,
      stompTimer: number, revivalTimer: number, playerControl: boolean, koopa?: ActiveSlotKoopa,
    ) => 'stomp' | 'smack' | { replacementPopup: FloatingScore | undefined; spring?: { x: number; y: number; xSpeed: number }; vine?: { x: number; y: number }; castleFlagX?: number }
      | { retiredFireworkMotion?: Readonly<Partial<PowerUpMotion>> } | undefined,
    private readonly releasePowerUpKoopa?: () => ActiveSlotKoopa | undefined,
    private readonly onSpecialSlotErased?: (motion?: PowerUpMotion & { x: number; y: number }) => void,
    private readonly castleActors?: {
      flag: (slot: number, phase: number) => boolean
      initializeFirework: (slot: number) => FireworkState | undefined
      retainStreamFirework: (
        slot: number, position: { x: number; y: number }, counters: Pick<FireworkState, 'frame' | 'timer'>,
      ) => void
      firework: (slot: number, screenLeftX: number) => void
      fireworkState: (slot: number) => FireworkState | undefined
      replaceFireworkWithRear: (slot: number) => (ReturnType<typeof fireworkSpeeds> & { frameTimer?: number }) | undefined
      rearmSlotFiveFirework: (retired?: FireworkState) => FireworkState | undefined
    },
    private readonly takeSlotFivePickupScore?: () => FloatingScore | undefined,
    estimateParams: NmiEstimateParams = DEFAULT_NMI_ESTIMATE_PARAMS,
  ) {
    this.estimateParams = estimateParams
    this.randomBits = sharedRandomRegister ?? createRandomRegister()
    this.stream = new EnemyDataStream(data)
    this.largePlatformBoxControl = areaType === AreaType.Castle || secondaryHardMode ? 5 : 6
  }

  /** Work counts for the last enemy step; the engine prices them (see `nmiEstimate.ts`). */
  get enemyCounts(): EnemyEstimateCounts {
    return this._enemyCounts
  }

  /** Work counts for the last `stepCannons`; the engine prices them (see `nmiEstimate.ts`). */
  get cannonCounts(): CannonEstimateCounts {
    return this._cannonCounts
  }

  checkFireballHit(x: number, y: number, screenLeftX: number, playerX: number): {
    hit: boolean; counts: Pick<FireballEstimateCounts, 'hitCheckRuns' | 'hitCheckPlatform' | 'hitCheckFlattened'
      | 'hitCheckMasked' | 'hitCheckLeft' | 'hitCheckRight' | 'hitCheckOverlap'>
  } {
    const screenX = x - screenLeftX
    const counts = { hitCheckRuns: 1, hitCheckPlatform: 0, hitCheckFlattened: 0, hitCheckMasked: 0,
      hitCheckLeft: 0, hitCheckRight: 0, hitCheckOverlap: 0 }
    for (let slot = 0; slot < ORDINARY_ENEMY_SLOTS; slot++) {
      const enemy = this.slots[slot]
      if (enemy === undefined) continue
      if (enemy instanceof NormalEnemy && enemy.state === 'defeated') continue
      if (enemy instanceof PipePlant && enemy.defeated) continue
      if (enemy instanceof SpinyEnemy && enemy.state === 'defeated') continue
      if ((enemy instanceof HammerBroEnemy || enemy instanceof PodobooEnemy || enemy instanceof BulletBillEnemy
        || enemy instanceof CheepCheepEnemy || enemy instanceof BlooberEnemy || enemy instanceof LakituEnemy
        || enemy instanceof BowserFlameEnemy) && enemy.defeated) continue
      if (enemy instanceof Vine || enemy instanceof Jumpspring || enemy instanceof RetainerEnemy) continue
      if (enemy instanceof VerticalLift || enemy instanceof BalanceLift || enemy instanceof OscillatingPlatform
        || enemy instanceof HorizontalPlatform || enemy instanceof DroppingPlatform || enemy instanceof RightwardPlatform) {
        if (!(enemy instanceof VerticalLift && enemy.boundBoxControl === 4)) {
          counts.hitCheckPlatform++
          continue
        }
      }
      if (enemy instanceof NormalEnemy && enemy.flattened) {
        counts.hitCheckFlattened++
        continue
      }
      if (this.fireballBoxMasked[slot]) {
        counts.hitCheckMasked++
        continue
      }
      const box = this.savedFireballBoxes[slot]
      // FireballEnemyCDLoop evaluates enemy_UL <= fb_DR, then enemy_UL <= fb_UL (only if enemy_UL > fb_UL does it immediately exit on enemy_UL > fb_DR).
      if (box.left > screenX + 8) counts.hitCheckLeft++
      else if (box.right < screenX) counts.hitCheckRight++
      else counts.hitCheckOverlap++
    }
    return { hit: this.hitByFireball(x, y, screenLeftX, playerX), counts }
  }

  get sprites(): readonly EnemySprite[] {
    return this.output
  }

  get lastEnemyRelativeX(): number {
    return this.enemyRelativeX
  }

  recordPowerUpRelativeX(x: number | undefined): void {
    if (x !== undefined) this.enemyRelativeX = x
  }

  private projectEnemyX(worldX: number, screenLeftX: number): number {
    const x = worldX - screenLeftX
    this.enemyRelativeX = x & 0xff
    return x
  }

  spriteOamOffset(sprite: EnemySprite): number | undefined {
    return this.spriteBaseOffsets.get(sprite)
  }

  normalSpriteOamY(sprite: EnemySprite): number | undefined {
    return this.normalSpriteBankY.get(sprite)
  }

  get specialBankWrites(): readonly number[] {
    return this.stagedSpecialBankWrites
  }

  get linkedTileOwners(): ReadonlyMap<number, EnemySprite | ScorePopupSprite | undefined> {
    return this.stagedLinkedTileOwners
  }

  get scorePopups(): readonly ScorePopupSprite[] {
    return this.popupOutput
  }

  scorePopupOamOffset(sprite: ScorePopupSprite): number | undefined {
    return this.popupOffsets.get(sprite)?.oamOffset
  }

  scorePopupSurvivesLinkedWrites(sprite: ScorePopupSprite): boolean {
    const placement = this.popupOffsets.get(sprite)
    if (!placement) return true
    const first = this.stagedLinkedTileOwners.get(placement.oamOffset)
    const second = this.stagedLinkedTileOwners.get(placement.oamOffset + 4)
    if (placement.linked) return first === sprite && second === sprite
    // The slot-five vine can write over a score from a newly reused ordinary slot.
    return !((first && 'vineHeight' in first) || (second && 'vineHeight' in second))
  }

  get entrance(): Readonly<EnemyEntrance> | undefined {
    return this.currentEntrance
  }

  get score(): number {
    return this._score
  }

  get extraLives(): number {
    return this._extraLives
  }

  /** FindEmptyEnemySlot / InitPiranhaPlant: the pipe gets one allocation attempt. */
  spawnPiranhaPlant({ x, y }: PiranhaPlantSpawn): boolean {
    const slot = this.slots.indexOf(undefined)
    if (slot === -1 || slot >= ORDINARY_ENEMY_SLOTS) return false
    const plant = new PipePlant(x, y)
    this.inheritReleasedDuplicateScore(slot, plant)
    this.slots[slot] = plant
    return true
  }

  spawnJumpspring({ x, y }: JumpspringSpawn): void {
    const empty = this.slots.indexOf(undefined)
    // Jumpspring uses slot five when FindEmptyEnemySlot exhausts slots zero through four.
    const slot = empty === -1 ? ORDINARY_ENEMY_SLOTS : empty
    const spring = new Jumpspring(x, y)
    if (slot === ORDINARY_ENEMY_SLOTS) {
      const tip = this.slots[slot]
      const inactiveFireworkPopup = this.displaceInactiveSlotFiveFirework()
      const inactiveBillPopup = this.displaceInactiveSlotFiveBill()
      const { koopa, fireworkMotion, bowserMotion, slotPopup } = this.displaceSpecialSlotActor(true)
      const motion = koopa ? retainedKoopaMotion(koopa) : bowserMotion ?? fireworkMotion
      // Jumpspring_FixedYPos aliases Enemy_X_Speed.
      this.onSpecialSlotClaim?.(true, { ...motion, xSpeed: spring.xSpeed })
      const priorPopup = tip instanceof Vine || tip instanceof Jumpspring || tip instanceof NoRunEnemy
        || tip instanceof BulletBillEnemy || tip === FireworkSlot
        ? slotPopup : inactiveFireworkPopup
      spring.scorePopup = priorPopup ?? inactiveBillPopup ?? this.displaceStoppedSlotFive() ?? this.takeSlotFivePickupScore?.()
      spring.scorePopup?.setAwardHandler(this.creditPoints)
    }
    this.slots[slot] = spring
  }

  get slotFiveSpringOrVinePosition(): Readonly<{ x: number; y: number }> | undefined {
    const tip = this.slots[ORDINARY_ENEMY_SLOTS]
    return tip instanceof Jumpspring || tip instanceof Vine ? tip : undefined
  }

  displaceSpecialSlotActor(incrementsFlag = false): {
    koopa?: ActiveSlotKoopa
    fireworkMotion?: ReturnType<typeof fireworkSpeeds>
    bowserMotion?: RetainedPowerUpMotion
    slotPopup?: FloatingScore
    flagpolePopup?: FloatingScore
  } {
    const tip = this.slots[ORDINARY_ENEMY_SLOTS]
    const noRunSlot = tip instanceof NoRunEnemy
    const koopa = tip instanceof NormalEnemy ? tip.retainedSlotKoopa : undefined
    const burst = tip === FireworkSlot ? this.castleActors?.fireworkState(ORDINARY_ENEMY_SLOTS) : undefined
    const releasedRear = tip === undefined ? this.unreservedBowserRears.get(ORDINARY_ENEMY_SLOTS) : undefined
    const motion = tip instanceof OccupiedBowserRear ? tip : releasedRear ? this.retiredEnemyMotion[ORDINARY_ENEMY_SLOTS] : undefined
    const bowserMotion = motion ? {
      xSpeed: motion.xSpeed, ySpeed: motion.ySpeed, movingDirection: motion.movingDirection,
      xPositionFraction: motion.xPositionFraction, yPositionFraction: motion.yPositionFraction, yMoveForce: motion.yMoveForce,
      frameTimer: tip instanceof OccupiedBowserRear ? tip.frameTimer : undefined,
    } : undefined
    const duplicate = (tip instanceof FirebarEnemy && tip.duplicateSlot === ORDINARY_ENEMY_SLOTS)
      || (tip instanceof BowserEnemy && tip.rearSlot === ORDINARY_ENEMY_SLOTS)
    const flag = this.specialSlotFlagOverride ?? (duplicate ? 0x80 | tip.frontSlot
      : tip !== undefined || this.specialSlotOccupied?.() ? 1 : 0)
    const slotPopup = tip instanceof OccupiedBowserRear || tip instanceof Vine || tip instanceof Jumpspring
      || tip instanceof BulletBillEnemy || noRunSlot
      ? tip.scorePopup : tip === CastleFlagSlot ? this.slotFiveCastleFlagScore.scorePopup
      : tip === FireworkSlot ? this.inactiveFrenzySlots.get(ORDINARY_ENEMY_SLOTS)?.scorePopup : releasedRear?.scorePopup
    // An overwrite leaves the recorded vine sections and growth state intact.
    if (tip instanceof NormalEnemy || tip instanceof Jumpspring || tip instanceof Vine || tip === CastleFlagSlot || tip instanceof OccupiedBowserRear
      || tip instanceof BulletBillEnemy || tip instanceof BowserFlameEnemy || tip instanceof FlyingCheepCheepEnemy
      || tip === FireworkSlot || noRunSlot || duplicate) {
      this.eraseSlot(ORDINARY_ENEMY_SLOTS, true)
    }
    this.specialSlotFlagOverride = incrementsFlag ? (flag + 1) & 0xff : undefined
    this.retiredSlotFiveFirework = undefined
    this.releasedSlotFiveSpring = undefined
    if (releasedRear) this.unreservedBowserRears.delete(ORDINARY_ENEMY_SLOTS)
    return { koopa, fireworkMotion: burst && fireworkSpeeds(burst), bowserMotion, slotPopup,
      flagpolePopup: burst || noRunSlot || tip instanceof BulletBillEnemy ? slotPopup : undefined }
  }

  displaceStoppedSlotFive(): FloatingScore | undefined {
    const stopped = this.inactiveFrenzySlots.get(ORDINARY_ENEMY_SLOTS)
    if (stopped?.id !== Stop_Frenzy) return
    this.inactiveFrenzySlots.delete(ORDINARY_ENEMY_SLOTS)
    return stopped.scorePopup
  }

  displaceInactiveSlotFiveBill(): FloatingScore | undefined {
    const slot = ORDINARY_ENEMY_SLOTS
    if (this.slots[slot] !== undefined || this.fallbackFrenzyIds[slot] !== BBill_CCheep_Frenzy) return
    const retained = this.inactiveFrenzySlots.get(slot)
    this.fallbackFrenzyIds[slot] = undefined
    this.inactiveFrenzySlots.delete(slot)
    return retained?.scorePopup
  }

  displaceInactiveSlotFiveFirework(): FloatingScore | undefined {
    const slot = ORDINARY_ENEMY_SLOTS
    if (this.slots[slot] !== undefined) return
    const retained = this.inactiveFrenzySlots.get(slot)
    if (this.fallbackFrenzyIds[slot] !== Fireworks
      && !(this.retiredSlotFiveFirework && retained?.id === Fireworks)) return
    this.fallbackFrenzyIds[slot] = undefined
    this.retiredSlotFiveFirework = undefined
    this.inactiveFrenzySlots.delete(slot)
    return retained?.scorePopup
  }

  get castleFlagSlot(): number | undefined {
    const slot = this.slots.lastIndexOf(CastleFlagSlot)
    return slot === -1 ? undefined : slot
  }

  get castleFlag() {
    const slot = this.castleFlagSlot
    return slot === undefined ? undefined : this.castleFlagAt(slot)
  }

  castleFlagAt(slot: number) {
    return this.slots[slot] === CastleFlagSlot ? this.castleFlags[slot] : undefined
  }

  get castleFlagWorldX(): number | undefined {
    return this.castleFlag?.x
  }

  tickOrdinaryCastleFlagIntervals(): void {
    for (let slot = 0; slot < ORDINARY_ENEMY_SLOTS; slot++) {
      const flag = this.castleFlagAt(slot)
      if (flag && flag.intervalTimer > 0) flag.intervalTimer--
    }
  }

  reserveCastleFlagSlot(x?: number): number {
    const free = this.slots.indexOf(undefined)
    const slot = free === -1 ? ORDINARY_ENEMY_SLOTS : free
    const previousOwner = this.slots[slot]
    const carriesPopup = previousOwner instanceof Vine || previousOwner instanceof Jumpspring || previousOwner instanceof OccupiedBowserRear
    const previousFlag = this.castleFlagAt(slot)
    let state = previousFlag?.state ?? 0
    if (slot === ORDINARY_ENEMY_SLOTS) {
      const inactiveFireworkPopup = this.displaceInactiveSlotFiveFirework()
      const inactiveBillPopup = this.displaceInactiveSlotFiveBill()
      const { koopa, bowserMotion, fireworkMotion, slotPopup } = this.displaceSpecialSlotActor()
      this.onSpecialSlotClaim?.(true, koopa ? retainedKoopaMotion(koopa) : bowserMotion ?? fireworkMotion)
      if (koopa) {
        state = koopa.state
        this.slotFiveCastleFlagScore.scorePopup = koopa.scorePopup
      } else {
        const popup = slotPopup ?? inactiveFireworkPopup ?? inactiveBillPopup
          ?? this.displaceStoppedSlotFive() ?? this.takeSlotFivePickupScore?.()
        popup?.setAwardHandler(this.creditPoints)
        this.slotFiveCastleFlagScore.scorePopup = popup
        if (carriesPopup) previousOwner.scorePopup = undefined
      }
    }
    this.slots[slot] = CastleFlagSlot
    this.castleFlags[slot] = { x, state, intervalTimer: previousFlag?.intervalTimer ?? 0 }
    return slot
  }

  reserveFireworkSlot(): number | undefined {
    const slot = this.slots.indexOf(undefined)
    if (slot === -1 || slot >= ORDINARY_ENEMY_SLOTS) return
    this.slots[slot] = FireworkSlot
    return slot
  }

  releaseFireworkSlot(slot: number, burst: FireworkState): void {
    // FireworksSoundScore clears only the flag, leaving the ID, saved box, and score behind.
    if (!this.hasFireworkSlot(slot)) return
    const spent = new NoRunEnemy(Fireworks, burst.x, burst.y)
    this.inheritReleasedDuplicateScore(slot, spent)
    this.slots[slot] = undefined
    this.fallbackFrenzyIds[slot] = undefined
    this.inactiveFrenzySlots.set(slot, spent)
    this.rememberFireworkMotion(slot, burst)
    this.saveStreamPosition(slot, burst.x, burst.y)
    if (slot === ORDINARY_ENEMY_SLOTS) {
      this.specialSlotFlagOverride = undefined
      this.retiredSlotFiveFirework = burst
    }
  }

  private rememberFireworkMotion(slot: number, burst: FireworkState): void {
    this.retiredEnemyMotion[slot] = {
      xPositionFraction: 0, yMoveForce: 0, yPositionFraction: 0, movingDirection: 0, boundBoxControl: 0,
      ...this.retiredEnemyMotion[slot],
      x: burst.x, y: burst.y, ...fireworkSpeeds(burst),
    }
  }

  hasFireworkSlot(slot: number): boolean {
    return this.slots[slot] === FireworkSlot
  }

  spawnVine(x: number, y: number): void {
    const tip = this.slots[ORDINARY_ENEMY_SLOTS]
    const inactiveFireworkPopup = this.displaceInactiveSlotFiveFirework()
    const inactiveBillPopup = this.displaceInactiveSlotFiveBill()
    const inheritsSlotPopup = tip === FireworkSlot || tip instanceof NoRunEnemy || tip instanceof BulletBillEnemy
    const displaced = inheritsSlotPopup || tip instanceof OccupiedBowserRear || tip instanceof NormalEnemy
      ? this.displaceSpecialSlotActor() : undefined
    const koopa = displaced?.koopa
    this.onSpecialSlotClaim?.(true, koopa ? retainedKoopaMotion(koopa) : displaced?.bowserMotion ?? displaced?.fireworkMotion)
    this.retiredSlotFiveFirework = undefined
    this.releasedSlotFiveSpring = undefined
    this.specialSlotFlagOverride = undefined
    const vine = new Vine(x, y, this.vineHistory)
    const priorPopup = tip instanceof Vine ? tip.scorePopup : inheritsSlotPopup ? displaced?.slotPopup : koopa?.scorePopup
    vine.scorePopup = priorPopup ?? inactiveFireworkPopup ?? inactiveBillPopup
      ?? this.displaceStoppedSlotFive() ?? this.takeSlotFivePickupScore?.()
    vine.scorePopup?.setAwardHandler(this.creditPoints)
    this.slots[ORDINARY_ENEMY_SLOTS] = this.vineHistory = vine
  }

  get entranceVineReady(): boolean {
    return this.vineHistory?.height === 0x60
  }

  get pipePlants(): readonly Readonly<PipePlant>[] {
    return this.slots.filter((enemy): enemy is PipePlant => enemy instanceof PipePlant)
  }

  clearPiranhaPlants(): void {
    for (let slot = 0; slot < ORDINARY_ENEMY_SLOTS; slot++) {
      if (this.slots[slot] instanceof PipePlant) this.eraseSlot(slot)
    }
  }

  get verticalLifts(): readonly Readonly<VerticalLift>[] {
    return this.slots.filter((enemy): enemy is VerticalLift => enemy instanceof VerticalLift && enemy.boundBoxControl !== 4)
  }

  get smallLifts(): readonly Readonly<VerticalLift>[] {
    return this.slots.filter((enemy): enemy is VerticalLift => enemy instanceof VerticalLift && enemy.boundBoxControl === 4)
  }

  get balanceLifts(): readonly Readonly<BalanceLift>[] {
    return this.slots.filter((enemy): enemy is BalanceLift => enemy instanceof BalanceLift)
  }

  get dropPlatforms(): readonly Readonly<DroppingPlatform>[] {
    return this.slots.filter((enemy): enemy is DroppingPlatform => enemy instanceof DroppingPlatform)
  }

  uploadPlatformRopes(nametable: Nametable): void {
    if (this.pendingRopeWrites.length === 0) return
    nametable.applyVramUpdates(Uint8Array.of(...this.pendingRopeWrites, 0))
    this.pendingRopeWrites.length = 0
  }

  get oscillatingPlatforms(): readonly Readonly<OscillatingPlatform>[] {
    return this.slots.filter((enemy): enemy is OscillatingPlatform => enemy instanceof OscillatingPlatform)
  }

  get horizontalPlatforms(): readonly Readonly<HorizontalPlatform>[] {
    return this.slots.filter((enemy): enemy is HorizontalPlatform => enemy instanceof HorizontalPlatform)
  }

  get rightwardPlatforms(): readonly Readonly<RightwardPlatform>[] {
    return this.slots.filter((enemy): enemy is RightwardPlatform => enemy instanceof RightwardPlatform)
  }

  get shortFirebars(): readonly Readonly<FirebarEnemy>[] {
    return this.slots.filter((enemy): enemy is FirebarEnemy => enemy instanceof FirebarEnemy && enemy.id !== LongFirebar)
  }

  get longFirebars(): readonly Readonly<FirebarEnemy>[] {
    return this.slots.filter((enemy, slot): enemy is FirebarEnemy =>
      enemy instanceof FirebarEnemy && enemy.id === LongFirebar && enemy.frontSlot === slot)
  }

  get bowser(): Readonly<BowserEnemy> | undefined {
    return this.findBowser()
  }

  get bowserFlames(): readonly Readonly<BowserFlameEnemy>[] {
    return this.slots.filter((enemy): enemy is BowserFlameEnemy => enemy instanceof BowserFlameEnemy)
  }

  get podoboos(): readonly Readonly<PodobooEnemy>[] {
    return this.slots.filter((enemy): enemy is PodobooEnemy => enemy instanceof PodobooEnemy)
  }

  get hammerBros(): readonly Readonly<HammerBroEnemy>[] {
    return this.slots.filter((enemy): enemy is HammerBroEnemy => enemy instanceof HammerBroEnemy)
  }

  get cannonBills(): readonly Readonly<BulletBillEnemy>[] {
    return this.slots.filter((enemy): enemy is BulletBillEnemy => enemy instanceof BulletBillEnemy && enemy.fromCannon)
  }

  get frenzyBills(): readonly Readonly<BulletBillEnemy>[] {
    return this.slots.filter((enemy): enemy is BulletBillEnemy => enemy instanceof BulletBillEnemy && !enemy.fromCannon)
  }

  get flyingCheepCheeps(): readonly Readonly<FlyingCheepCheepEnemy>[] {
    return this.slots.filter((enemy): enemy is FlyingCheepCheepEnemy => enemy instanceof FlyingCheepCheepEnemy)
  }

  get swimmingCheepCheeps(): readonly Readonly<SwimmingCheepCheepEnemy>[] {
    return this.slots.filter((enemy): enemy is SwimmingCheepCheepEnemy => enemy instanceof SwimmingCheepCheepEnemy)
  }

  get bloobers(): readonly Readonly<BlooberEnemy>[] {
    return this.slots.filter((enemy): enemy is BlooberEnemy => enemy instanceof BlooberEnemy)
  }

  get lakitus(): readonly Readonly<LakituEnemy>[] {
    return this.slots.filter((enemy): enemy is LakituEnemy => enemy instanceof LakituEnemy)
  }

  get spinies(): readonly Readonly<SpinyEnemy>[] {
    return this.slots.filter((enemy): enemy is SpinyEnemy => enemy instanceof SpinyEnemy)
  }

  queueAreaFrenzy(id: number): void {
    // AreaFrenzy compares ID bytes in ordinary slots, not active flags.
    for (let slot = ORDINARY_ENEMY_SLOTS - 1; slot >= 0; slot--) {
      if (this.frenzyIdAtSlot(slot) === id) {
        this.queuedAreaFrenzy = undefined
        return
      }
    }
    this.queuedAreaFrenzy = id
  }

  private frenzyIdAtSlot(slot: number): number | undefined {
    const owner = this.slots[slot]
    const fallback = this.fallbackFrenzyIds[slot]
    if (owner === undefined) return fallback ?? this.inactiveFrenzySlots.get(slot)?.id
    if (owner instanceof FlyingCheepCheepEnemy) return FlyCheepCheepFrenzy
    if (owner instanceof NoRunEnemy) return owner.id
    if (owner instanceof BowserEnemy && slot !== owner.frontSlot) {
      return fallback ?? owner.halves[1].retainedNoRunId
    }
    if (owner instanceof FirebarEnemy && owner.duplicateSlot === slot && !owner.bowserRear) {
      return fallback ?? (owner.tail instanceof NoRunEnemy ? owner.tail.id : undefined)
    }
  }

  registerCannon(spawn: CannonSpawn): void {
    this.cannons[this.cannonOffset] = { ...spawn, timer: this.cannons[this.cannonOffset]?.timer ?? 0 }
    this.cannonOffset = (this.cannonOffset + 1) % this.cannons.length
  }

  clearCannonBills(): void {
    for (let slot = 0; slot < 3; slot++) {
      const enemy = this.slots[slot]
      if (enemy instanceof BulletBillEnemy && enemy.fromCannon) this.eraseSlot(slot)
    }
  }

  stepCannons(
    screenLeftX: number, player: MarioPlayer, timersRunning: boolean, playerControl: boolean, phase = this.frame,
    spriteOffsets?: Uint8Array,
  ): void {
    const counts = emptyCannonCounts()
    this._cannonCounts = counts
    if (this.areaType === AreaType.Water) {
      counts.water = true
      return
    }
    for (let slot = 2; slot >= 0; slot--) {
      const enemy = this.slots[slot]
      if (enemy instanceof BulletBillEnemy && enemy.fromCannon) {
        const prevLaunched = enemy.launched
        this.stepCannonBill(enemy, slot, screenLeftX, player, timersRunning, playerControl, phase, spriteOffsets?.[slot])
        if (this.slots[slot] !== enemy) counts.billErased++
        else if (prevLaunched) counts.billLaunched++
        else counts.billUnlaunched++
      } else if (enemy === undefined) {
        const index = this.randomBits[slot + 1] & (this.secondaryHardMode ? 7 : 15)
        const cannon = this.cannons[index]
        if (!cannon || cannon.x < 0x100) continue
        if (cannon.timer > 0) cannon.timer--
        else if (!player.isFrozen) {
          cannon.timer = 0x0e
          this.spawnBill(slot, cannon.x, (cannon.y - 8) & 0xff, 'cannon')
          counts.spawned++
        }
      }
    }
  }

  private stepCannonBill(
    bill: BulletBillEnemy, slot: number, screenLeftX: number, player: MarioPlayer, timersRunning: boolean, playerControl: boolean,
    phase: number, oamOffset?: number,
  ): void {
    const x = bill.x - screenLeftX
    if (x < -0x48 || x >= 255 + 0x48) {
      this.eraseSlot(slot)
      return
    }
    if (timersRunning && bill.frameTimer > 0) bill.frameTimer--
    if (!player.isFrozen) {
      if (!bill.launched) {
        if (x < -7 || x > 255 || !bill.launch(player.x)) {
          this.eraseSlot(slot)
          return
        }
        this.queueSquareTwoCue?.(Sfx_Blast)
      }
      if (bill.defeated) imposeGravity(bill, 0x3d, 3)
      moveObjectHorizontally(bill)
    }
    this.updateBillBox(bill, slot, screenLeftX)
    if (playerControl) this.checkBillContact(bill, player, phase)
    this.drawBill(bill, slot, oamOffset)
    if (bill.y >= 0x100) this.eraseSlot(slot)
  }

  private updateBillBox(bill: BulletBillEnemy, slot: number, screenLeftX: number): void {
    bill.screenX = this.projectEnemyX(bill.x, screenLeftX)
    this.saveFireballBox(slot, bill, screenLeftX, 9)
    bill.collisionBox = !bill.defeated && bill.screenX >= -7 && bill.screenX <= 255 && bill.y >= 0 && bill.y < 240
      ? clipEnemyBox(smallEnemyBox(bill.x, bill.y), screenLeftX) : undefined
  }

  private checkBillContact(bill: BulletBillEnemy, player: MarioPlayer, phase: number): void {
    const box = bill.collisionBox
    if (box && !player.isFrozen && (phase & 1) === 0) {
      if (!player.overlapsBox(box)) {
        bill.playerContact = false
      } else if (player.isStarInvincible || !bill.playerContact) {
        bill.playerContact = true
        if (player.isStarInvincible || player.ySpeed > 0 || player.y + 12 < bill.y || this.stompTimer !== 0) {
          if (player.isStarInvincible) {
            bill.stun(player.x)
            this.queuePoints(bill, 2)
            this.queueSquareOneCue?.(Sfx_EnemySmack)
          } else {
            this.queuePoints(bill, 2)
            bill.defeated = true
            bill.y = (bill.y - 2) & 0xff
            bill.xSpeed = bill.ySpeed = bill.yMoveForce = 0
            player.bounceFromStomp(-3)
          }
        } else {
          player.takeEnemyHit()
        }
      }
    }
  }

  private drawBill(bill: BulletBillEnemy, slot: number, oamOffset?: number): void {
    this.enemyGraphicsScratch = BulletBill_FrenzyVar
    const bankY = bill.fromCannon ? bill.y - 1 : bill.y
    const draw: EnemySprite | undefined = bill.screenX >= -7 && bill.screenX <= 255 && bill.y >= 0 && bankY < 240
      ? {
        x: bill.screenX, y: bankY & 0xff, flipH: (bill.movingDirection & Left_Dir) !== 0,
        bulletBill: { behindBackground: bill.frameTimer > 0 },
      } : undefined
    if (oamOffset !== undefined && (this.sharedDuplicate?.slot === slot
      || (bill.fromCannon && this.stagedSpecialBankWrites.includes(oamOffset)))) this.writeLinkedBank(oamOffset, draw)
    if (draw) {
      this.normalSpriteBankY.set(draw, bankY)
      if (oamOffset !== undefined) this.spriteBaseOffsets.set(draw, oamOffset)
      this.output.push(draw)
    }
  }

  takeNoiseCue(): NoiseCue | undefined {
    const cue = this.noiseCue
    this.noiseCue = undefined
    return cue
  }

  get redParatroopas(): readonly Readonly<RedParatroopaEnemy>[] {
    return this.slots.filter((enemy): enemy is RedParatroopaEnemy => enemy instanceof RedParatroopaEnemy)
  }

  get bouncingParatroopas(): readonly Readonly<BouncingParatroopaEnemy>[] {
    return this.slots.filter((enemy): enemy is BouncingParatroopaEnemy => enemy instanceof BouncingParatroopaEnemy)
  }

  get flyingParatroopas(): readonly Readonly<FlyingParatroopaEnemy>[] {
    return this.slots.filter((enemy): enemy is FlyingParatroopaEnemy => enemy instanceof FlyingParatroopaEnemy)
  }

  hideSprites(): void {
    this.ordinaryPowerUpDispatched = false
    this.castleFlagDispatched = false
    this.output.length = 0
    this.popupOutput.length = 0
    this.stagedSpecialBankWrites.length = 0
    this.stagedLinkedTileOwners.clear()
  }

  stepBridgeCollapse(
    screenLeftX: number, player: MarioPlayer, nmiFrame?: number, spriteOffsets?: Uint8Array,
  ): number | 'finished' | undefined {
    // Bridge collapse runs no slot loop; clear counts so the engine does
    // not price the previous frame's enemy work.
    this._enemyCounts = emptyEnemyCounts()
    this.hideSprites()
    const bowser = this.findBowser()
    if (!bowser || bowser.defeated || (bowser.bridgeFalling && (bowser.y & 0xff) >= 0xe0)) {
      this.clearOrdinaryEnemies()
      return 'finished'
    }

    this.frame++
    let eraseAddress: number | undefined
    if (bowser.bridgeFalling) {
      imposeGravity(bowser, 0x0f, 2)
    } else if (--bowser.feetCounter === 0) {
      bowser.feetCounter = 4
      bowser.bodyControls ^= 1
      eraseAddress = 0x2200 + bridgeCollapseData[bowser.bridgeCollapseOffset++]
      this.noiseCue = Sfx_BrickShatter
      if (bowser.bridgeFalling) {
        bowser.ySpeed = bowser.yMoveForce = 0
        this.queueSquareTwoCue?.(Sfx_BowserFall)
      } else {
        this.queueSquareTwoCue?.(Sfx_Blast)
      }
    }
    this.processBowserPair(bowser, screenLeftX, ((nmiFrame ?? this.frame) & 1) === 0 ? player : undefined, spriteOffsets)
    return eraseAddress
  }

  private findBowser(): BowserEnemy | undefined {
    return this.slots.find((enemy, slot): enemy is BowserEnemy => enemy instanceof BowserEnemy && enemy.frontSlot === slot)
  }

  private findDuplicateSlot(front: number): number | undefined {
    const duplicate = this.slots.findIndex((enemy, slot) =>
      slot !== front && enemy === undefined && (slot !== ORDINARY_ENEMY_SLOTS || !this.externalSpecialSlotActive))
    return duplicate < 0 ? undefined : duplicate
  }

  private get externalSpecialSlotActive(): boolean {
    return this.specialSlotFlagOverride !== 0 && this.specialSlotOccupied?.() === true
  }

  private get sharedDuplicate(): { slot: number; pageX: number; pageY: number } | undefined {
    const latest = this.latestLinkedEnemy
    if (!latest) return
    const slot = latest instanceof BowserEnemy ? latest.rearSlot : latest.duplicateSlot
    if (slot === undefined) return
    const occupant = this.slots[slot]
    const stopped = occupant === undefined
      ? this.inactiveFrenzySlots.get(slot) ?? (slot === ORDINARY_ENEMY_SLOTS ? this.releasedSlotFiveSpring : undefined)
      : undefined
    const flag = this.castleFlagAt(slot)
    const external = occupant === CastleFlagSlot ? (flag?.x === undefined ? undefined : { x: flag.x, y: flag.y ?? 0x90 })
      : occupant === FireworkSlot ? this.castleActors?.fireworkState(slot)
      : slot === ORDINARY_ENEMY_SLOTS ? this.externalSpecialSlotPosition?.() : undefined
    const positioned = stopped ?? external ?? (occupant instanceof NormalEnemy || occupant instanceof PipePlant || occupant instanceof BowserFlameEnemy
      || occupant instanceof OccupiedBowserRear
      || occupant instanceof BulletBillEnemy || occupant instanceof CheepCheepEnemy || occupant instanceof SpinyEnemy
      || occupant instanceof LakituEnemy || occupant instanceof BlooberEnemy || occupant instanceof HammerBroEnemy
      || occupant instanceof PodobooEnemy || occupant instanceof ParatroopaEnemy || occupant instanceof RetainerEnemy || occupant instanceof NoRunEnemy
      || occupant instanceof VerticalLift || occupant instanceof BalanceLift || occupant instanceof OscillatingPlatform
      || occupant instanceof HorizontalPlatform || occupant instanceof DroppingPlatform || occupant instanceof RightwardPlatform
      || occupant instanceof Jumpspring || occupant instanceof Vine
      ? occupant : undefined)
    const firebarTail = occupant instanceof FirebarEnemy && occupant.duplicateSlot === slot && !occupant.bowserRear
      ? occupant.tail : undefined
    const pageX = positioned?.x ?? this.retiredDuplicatePageX ?? (latest instanceof BowserEnemy ? latest.originX : latest.x)
    const pageY = (positioned?.y ?? firebarTail?.y ?? this.retiredDuplicatePageY ?? 0) & ~0xff
    return { slot, pageX, pageY }
  }

  private saveStreamPosition(slot: number, x: number, y?: number): void {
    this.streamPositions[slot] = { x, y: y ?? this.streamPositions[slot]?.y }
    if (this.sharedDuplicate?.slot === slot) {
      this.retiredDuplicatePageX = x & ~0xff
      if (y !== undefined) this.retiredDuplicatePageY = y & ~0xff
    }
    const stopped = this.inactiveFrenzySlots.get(slot)
    if (stopped) {
      stopped.x = x
      if (y !== undefined) stopped.y = y
    }
  }

  private writeLinkedBank(base: number, sprite?: EnemySprite, tileCount = 6): void {
    for (let index = 0; index < 6; index++) {
      this.stagedLinkedTileOwners.set(base + index * 4, index < tileCount ? sprite : undefined)
    }
  }

  private saveFireballBox(slot: number, { x, y }: { x: number; y: number }, screenLeftX: number, control: number): void {
    if (slot >= ORDINARY_ENEMY_SLOTS) return
    const relativeX = x - screenLeftX
    const masked = !savedEnemyBoxInView(relativeX, y)
    this.fireballBoxMasked[slot] = Number(masked)
    this.savedFireballBoxes[slot] = masked ? MASKED_ENEMY_BOX : clipEnemyBox(retainedEnemyBox(relativeX, y, control), 0)
  }

  private saveLargePlatformFireballBox(slot: number, { x, y }: { x: number; y: number }, screenLeftX: number, control: number): void {
    if (slot >= ORDINARY_ENEMY_SLOTS) return
    const relativeX = x - screenLeftX
    // LargePlatformBoundBox checks raw X bits but does not write EnemyOffscrBitsMasked.
    this.savedFireballBoxes[slot] = relativeX < -47 || relativeX > 255 ? MASKED_ENEMY_BOX
      : clipEnemyBox(retainedEnemyBox(relativeX, y & 0xff, control), 0)
  }

  private saveSmallLiftFireballBox(slot: number, lift: VerticalLift, screenLeftX: number, player?: MarioPlayer): void {
    if (slot >= ORDINARY_ENEMY_SLOTS) return
    const relativeX = lift.x - screenLeftX
    const masked = relativeX < -7 || relativeX > 255
    this.fireballBoxMasked[slot] = Number(masked)
    const base = masked ? MASKED_ENEMY_BOX : clipEnemyBox(retainedEnemyBox(relativeX, lift.y, 4), 0)
    this.savedFireballBoxes[slot] = base
    if (!player || player.isFrozen || !playerInVerticalContactRange(player.y) || masked || relativeX >= 240) return
    const playerBox = clipEnemyBox(player.collisionBox, screenLeftX)
    playerBox.left -= screenLeftX
    playerBox.right -= screenLeftX
    if (base.top >= 0x20 && boxesOverlap(playerBox, base, true)) return
    const second = { ...base, top: (base.top + 0x80) & 0xff, bottom: (base.bottom + 0x80) & 0xff }
    // A second miss adds $80 again and restores the base box.
    if (second.top >= 0x20 && boxesOverlap(playerBox, second, true)) this.savedFireballBoxes[slot] = second
  }

  hitByFireball(x: number, y: number, screenLeftX: number, playerX: number): boolean {
    // Fireballs run before this tick's enemy boxes replace the previous screen-relative boxes.
    const screenX = x - screenLeftX
    const screenShot = { left: screenX, top: y, right: screenX + 8, bottom: y + 8 }
    const left = screenX + this.lastScreenLeftX
    const shot = { left, top: y, right: left + 8, bottom: y + 8 }
    const hitsSavedBox = (slot: number) => !this.fireballBoxMasked[slot] && screenX > 0 && screenX < 248
      && boxesOverlap(screenShot, this.savedFireballBoxes[slot], true)
    let hit = false
    for (let slot = ORDINARY_ENEMY_SLOTS - 1; slot >= 0; slot--) {
      const enemy = this.slots[slot]
      if (enemy === FireworkSlot || enemy === CastleFlagSlot) {
        // CastleObject writes the flag and ID, but only a fallback initializer clears the old state.
        if (enemy === CastleFlagSlot && this.fallbackFrenzyIds[slot] === undefined
          && (this.unreservedFirebarTails.get(slot)?.state === 'defeated' || this.unreservedBowserRears.get(slot)?.defeated)) continue
        if (!hitsSavedBox(slot)) continue
        const objectX = enemy === CastleFlagSlot ? this.castleFlags[slot]?.x : this.castleActors?.fireworkState(slot)?.x
        if (objectX === undefined) continue
        this.projectEnemyX(objectX, screenLeftX)
        hit = true
        continue
      }
      if (enemy instanceof NoRunEnemy || (enemy instanceof VerticalLift && enemy.boundBoxControl === 4)) {
        if (hitsSavedBox(slot)) {
          this.projectEnemyX(enemy.x, screenLeftX)
          hit = true
        }
        continue
      }
      if (enemy instanceof OccupiedBowserRear || (enemy instanceof FirebarEnemy && slot === enemy.duplicateSlot)) {
        const rear = enemy instanceof OccupiedBowserRear ? enemy : enemy.bowserRear
        if (rear?.collisionBox && !rear.defeated && hitsSavedBox(slot)) {
          if (enemy instanceof FirebarEnemy) this.hitFirebarDuplicate(enemy, rear, slot, screenLeftX, playerX)
          else {
            this.projectEnemyX(rear.x, screenLeftX)
            this.hitCopiedBowserRear(rear.bowser, rear, slot)
          }
          hit = true
        } else if (!rear && enemy instanceof FirebarEnemy && enemy.tail
          && !(enemy.tail instanceof NormalEnemy && enemy.tail.state === 'defeated') && hitsSavedBox(slot)) {
          this.hitFirebarDuplicate(enemy, enemy.tail, slot, screenLeftX, playerX)
          hit = true
        }
        continue
      }
      if (enemy instanceof FirebarEnemy) {
        if (hitsSavedBox(slot)) {
          this.projectEnemyX(enemy.x, screenLeftX)
          hit = true
        }
        continue
      }
      if (enemy instanceof BowserEnemy) {
        if (slot === enemy.frontSlot) {
          const front = enemy.halves[0]
          if (enemy.defeated || !front.collisionBox || !hitsSavedBox(slot)) continue
          this.projectEnemyX(enemy.x, screenLeftX)
          front.y = enemy.y
          this.hitBowser(enemy, front)
        } else {
          const rear = enemy.halves[1]
          if (rear.worldX === undefined || rear.defeated || (!rear.retainedNoRunId && !rear.collisionBox) || !hitsSavedBox(slot)) continue
          this.projectEnemyX(rear.worldX, screenLeftX)
          this.hitLinkedBowser(enemy, rear, slot)
        }
        hit = true
        continue
      }
      if (enemy instanceof BowserFlameEnemy) {
        if (!enemy.defeated && hitsSavedBox(slot)) {
          this.projectEnemyX(enemy.x, screenLeftX)
          hit = true
        }
        continue
      }
      if (!(enemy instanceof NormalEnemy || enemy instanceof PipePlant || enemy instanceof ParatroopaEnemy
        || enemy instanceof PodobooEnemy || enemy instanceof HammerBroEnemy
        || enemy instanceof BulletBillEnemy || enemy instanceof CheepCheepEnemy || enemy instanceof BlooberEnemy
        || enemy instanceof SpinyEnemy || enemy instanceof LakituEnemy)
        || !hitsSavedBox(slot)) continue
      this.projectEnemyX(enemy.x, screenLeftX)
      if (enemy instanceof PipePlant || enemy instanceof PodobooEnemy || enemy instanceof BulletBillEnemy) {
        if (enemy.defeated) continue
        // ChkOtherEnemies leaves these hazards alone after setting the explosion.
        if (enemy instanceof PipePlant) {
          enemy.screenX = enemy.x - screenLeftX
          this.defeatPlant(enemy, playerX)
        }
      } else if (enemy instanceof ParatroopaEnemy) {
        this.slots[slot] = this.defeatParatroopa(enemy, enemy.x - screenLeftX, playerX)
      } else if (enemy instanceof HammerBroEnemy) {
        if (enemy.defeated) continue
        enemy.screenX = enemy.x - screenLeftX
        this.defeatHammerBro(enemy, playerX, this.areaType === AreaType.Water ? -1 : -3)
      } else if (enemy instanceof CheepCheepEnemy) {
        if (enemy.defeated) continue
        enemy.screenX = enemy.x - screenLeftX
        this.defeatFish(enemy, false, playerX)
      } else if (enemy instanceof BlooberEnemy) {
        if (enemy.defeated) continue
        enemy.screenX = enemy.x - screenLeftX
        this.defeatBloober(enemy, playerX, false)
      } else if (enemy instanceof SpinyEnemy) {
        if (enemy.state === 'defeated') continue
        enemy.screenX = enemy.x - screenLeftX
        this.defeatAndAward(enemy, playerX)
      } else if (enemy instanceof LakituEnemy) {
        if (enemy.defeated) continue
        enemy.screenX = enemy.x - screenLeftX
        this.defeatLakitu(enemy, playerX)
      } else {
        if (enemy.state === 'defeated' || enemy.flattened) continue
        if (enemy.id !== BuzzyBeetle) {
          enemy.screenX = enemy.x - screenLeftX
          this.defeatAndAward(enemy, playerX, enemy.screenX, enemy.id === DummyEnemy && this.areaType === AreaType.Water)
        }
      }
      hit = true
    }
    return hit
  }

  step(
    screenLeftX: number, areaTasksRemaining: number, areaPlayer?: MarioPlayer,
    scriptedMovement = false, timersRunning = !areaPlayer?.isFrozen,
    playerSpriteX = (areaPlayer?.x ?? screenLeftX) - screenLeftX,
    sharedIntervalTick?: boolean,
    scrollAmount = 0,
    nmiFrame?: number,
    spriteOffsets?: Uint8Array,
    popupAlternateOffset?: number,
    slotFiveTimerTicked = false,
  ): number {
    return this.stepSlots(this.slots.length, screenLeftX, areaTasksRemaining, areaPlayer, scriptedMovement,
      timersRunning, playerSpriteX, sharedIntervalTick, scrollAmount, nmiFrame, spriteOffsets, popupAlternateOffset, slotFiveTimerTicked)
  }

  stepVictory(
    screenLeftX: number, areaTasksRemaining: number, player: MarioPlayer, playerSpriteX: number, nmiFrame?: number, spriteOffsets?: Uint8Array,
  ): void {
    this.stepSlots(1, screenLeftX, areaTasksRemaining, player, false, !player.isFrozen, playerSpriteX, undefined, 0, nmiFrame, spriteOffsets)
  }

  tickSpecialKoopaInterval(): void {
    const koopa = this.slots[ORDINARY_ENEMY_SLOTS]
    if (koopa instanceof NormalEnemy && koopa.intervalTimer > 0) koopa.intervalTimer--
  }

  tickSlotFiveBowserFrameTimer(): void {
    const body = this.slots[ORDINARY_ENEMY_SLOTS]
    if (body instanceof OccupiedBowserRear && body.frameTimer > 0) body.frameTimer--
  }

  private stepSlots(
    slotLimit: number, screenLeftX: number, areaTasksRemaining: number, areaPlayer: MarioPlayer | undefined,
    scriptedMovement: boolean, timersRunning: boolean, playerSpriteX: number, sharedIntervalTick?: boolean,
    scrollAmount = 0, nmiFrame?: number, spriteOffsets?: Uint8Array, popupAlternateOffset?: number,
    slotFiveTimerTicked = false,
  ): number {
    // Reset up front so early returns below never leave stale counts for
    // the engine to price; the accounting loop reuses this same object.
    this._enemyCounts = emptyEnemyCounts()
    const player = scriptedMovement ? undefined : areaPlayer
    let platformDisplacement = 0
    this.lastScreenLeftX = screenLeftX
    let screenRightX = screenLeftX + 255
    const outsideOrdinaryBounds = (x: number, leftMargin = 0x48) => x < screenLeftX - leftMargin || x >= screenRightX + 0x48
    this.frame++
    const phase = nmiFrame ?? this.frame
    const evenContactFrame = (phase & 1) === 0
    const canLoadEnemies = (areaTasksRemaining & 7) !== 7
    if (timersRunning && this.frenzyTimer > 0) this.frenzyTimer--
    if (slotLimit > ORDINARY_ENEMY_SLOTS && timersRunning && !slotFiveTimerTicked) this.tickSlotFiveBowserFrameTimer()
    if (!this.sharedRandomRegister) advanceRandomRegister(this.randomBits)
    const intervalTick = timersRunning && --this.intervalControl < 0
    if (intervalTick) this.intervalControl = 20
    if (slotLimit > ORDINARY_ENEMY_SLOTS && sharedIntervalTick === undefined && intervalTick) this.tickSpecialKoopaInterval()
    if (timersRunning && this.stompTimer > 0) this.stompTimer--
    this.hideSprites()
    // The score pass still runs after an empty slot's spawn check.
    const finishSlot = (slot: number) => {
      const owner = this.slots[slot]
      if (owner !== undefined) this.streamPositions[slot] = undefined
      const ownOffset = spriteOffsets?.[slot]
      if (owner instanceof NoRunEnemy) {
        this.inheritReleasedDuplicateScore(slot, owner)
        this.composeScorePopup(owner, popupAlternateOffset)
        return
      }
      if (slot === ORDINARY_ENEMY_SLOTS && owner instanceof BulletBillEnemy && !owner.fromCannon) {
        if (this.inactiveFrenzySlots.get(slot)?.id === BBill_CCheep_Frenzy) this.inheritReleasedDuplicateScore(slot, owner)
        this.composeBillScore(slot, owner, ownOffset, popupAlternateOffset)
      }
      if (slot === ORDINARY_ENEMY_SLOTS && (owner instanceof Vine || owner instanceof Jumpspring)) {
        this.composeScorePopup(owner, popupAlternateOffset)
      }
      if (slot === ORDINARY_ENEMY_SLOTS && owner === CastleFlagSlot) {
        this.composeScorePopup(this.slotFiveCastleFlagScore, popupAlternateOffset)
      }
      if (slot < ORDINARY_ENEMY_SLOTS && owner instanceof NormalEnemy) {
        if (this.inheritReleasedDuplicateScore(slot, owner)) this.composeNormalEnemyScore(slot, owner, ownOffset, popupAlternateOffset)
        return
      }
      if (slot < ORDINARY_ENEMY_SLOTS && owner instanceof SwimmingCheepCheepEnemy) {
        if (this.inheritReleasedDuplicateScore(slot, owner)) {
          this.composeScorePopup(owner, ownOffset, this.sharedDuplicate?.slot === slot)
        }
        return
      }
      const alternateScoreOwner = owner === FireworkSlot || owner === CastleFlagSlot
      const keepReleasedScore = owner === undefined || alternateScoreOwner
      const stopped = this.inactiveFrenzySlots.get(slot)
      if (stopped) {
        if (keepReleasedScore) this.composeScorePopup(stopped, popupAlternateOffset)
        else this.inactiveFrenzySlots.delete(slot)
      }
      const alternatePair = alternateScoreOwner || this.retainedFallbackId(slot) !== undefined
      const tail = this.unreservedFirebarTails.get(slot)
      if (tail) {
        if (!keepReleasedScore) this.unreservedFirebarTails.delete(slot)
        else if (alternatePair) this.composeScorePopup(tail, popupAlternateOffset)
        else this.composeFirebarTailScore(tail, ownOffset, popupAlternateOffset)
      }
      const rear = this.unreservedBowserRears.get(slot)
      if (!rear) return
      if (keepReleasedScore) {
        this.composeBowserScore(rear, alternatePair ? undefined : rear.disguise, ownOffset, popupAlternateOffset, true)
      }
      else this.unreservedBowserRears.delete(slot)
    }
    const counts = this._enemyCounts
    let preSlotEnemy: typeof this.slots[number]
    let prePlantVisible = false
    // Post-step adjustments replace the pre-step class charge for pipe
    // plants and slot-5 vines, so `estimateSlotCounts` reports the class it
    // charged and `accountSlotCounts` retracts it before charging the
    // post-step class instead.
    let preSlotClass: keyof EnemyEstimateCounts | undefined
    const accountSlotCounts = (slot: number) => {
      const post = this.slots[slot]
      if (preSlotEnemy === undefined && post !== undefined && slot < ORDINARY_ENEMY_SLOTS) {
        if (post instanceof PipePlant) counts.spawnedPipePlant++
        else counts.spawned++
      } else if (preSlotEnemy instanceof PipePlant) {
        if (preSlotClass) counts[preSlotClass]--
        if (post === undefined) counts.pipePlantErased++
        else if (preSlotEnemy.defeated) {
          if (prePlantVisible) counts.pipePlantDefeatedVisible++
          else counts.pipePlantDefeatedHidden++
        } else if (prePlantVisible) {
          // Visible plants still skip EnemiesCollision and the background
          // collision core, so they cost less than a normal enemy; the
          // on-screen charge is the off-screen one plus the sprite writes
          // and player-collision core that visibility enables. Even frames
          // also run PlayerEnemyCollision's collision core.
          if (preSlotEnemy.x > screenLeftX - 16 && preSlotEnemy.x < screenLeftX + 256) counts.pipePlantVisibleOnscreen++
          else counts.pipePlantVisibleOffscreen++
          if (evenContactFrame) counts.pipePlantEvenExtra++
        } else {
          // Hidden in the pipe: EnemyGfxHandler returns before writing sprites and
          // PlayerEnemyCollision leaves before the collision core, so only the
          // RunNormalEnemies prologue (offscreen bits, relative position, bound
          // box, background/enemy collision checks) and MovePiranhaPlant's early
          // exits run. Charge half the visible cost.
          if (preSlotEnemy.x > screenLeftX - 16 && preSlotEnemy.x < screenLeftX + 256) counts.pipePlantHiddenOnscreen++
          else counts.pipePlantHiddenOffscreen++
        }
      } else if (preSlotEnemy instanceof Vine && slot === ORDINARY_ENEMY_SLOTS) {
        if (preSlotClass) counts[preSlotClass]--
        if (preSlotEnemy.height < 8) counts.vineShort++
        else counts.vineSpecial++
      }
      if (post && typeof post === 'object' && 'scorePopup' in post && post.scorePopup !== undefined
        && !(post instanceof PipePlant)) counts.scorePopup++
      finishSlot(slot)
    }
    for (let slot = 0; slot < slotLimit; accountSlotCounts(slot++)) {
      preSlotEnemy = this.slots[slot]
      if (preSlotEnemy instanceof PipePlant) {
        const nextTimer = timersRunning && preSlotEnemy.frameTimer > 0 ? preSlotEnemy.frameTimer - 1 : preSlotEnemy.frameTimer
        prePlantVisible = preSlotEnemy.ySpeed < 0 || nextTimer === 0
      } else prePlantVisible = false
      preSlotClass = this.estimateSlotCounts(slot, screenLeftX, evenContactFrame, canLoadEnemies, counts)
      const ownOffset = spriteOffsets?.[slot]
      const special = slot === ORDINARY_ENEMY_SLOTS
      if (special && this.slots[slot] === undefined && this.externalSpecialSlotActive
        && ((this.specialSlotFlagOverride ?? 0) & 0x80) === 0) {
        const retained = this.releasePowerUpKoopa?.()
        if (!retained) continue
        const koopa = NormalEnemy.fromSlotKoopa(retained, this.normalWalkingSpeed)
        koopa.scorePopup?.setAwardHandler(this.creditPoints)
        this.slots[slot] = koopa
      }
      const enemy = this.slots[slot]
      const specialFlag = slot === ORDINARY_ENEMY_SLOTS
        ? this.specialSlotFlagOverride ?? (enemy instanceof BowserEnemy ? 0x80 | enemy.frontSlot : undefined) : undefined
      if (specialFlag !== undefined && (specialFlag & 0x80) !== 0) {
        const link = specialFlag & 0x0f
        const rear = enemy instanceof BowserEnemy ? enemy.halves[1] : undefined
        // ChkBowserF checks the linked flag, which may now be the slot's own flag.
        if (link !== slot && link < this.slots.length && this.slots[link] === undefined) {
          if (rear) this.releaseBowserRear(slot, rear)
          else if (enemy instanceof Jumpspring) {
            this.releasedSlotFiveSpring = enemy
            this.slots[slot] = undefined
            this.specialSlotFlagOverride = undefined
          } else if (enemy === undefined && this.externalSpecialSlotActive) {
            // The pole still dispatches by ID, even when slot five is free for allocation.
            this.specialSlotFlagOverride = 0
          } else this.eraseSlot(slot)
        } else if (rear) this.composeBowserScore(rear, undefined, ownOffset, popupAlternateOffset)
        continue
      }
      if (enemy === undefined && canLoadEnemies) {
        const newScreenLeft = this.checkAreaLoop?.()
        if (newScreenLeft !== undefined) {
          this.stream.rewind()
          this.clearOrdinaryEnemies()
          this.hideSprites()
          screenLeftX = this.lastScreenLeftX = newScreenLeft
          screenRightX = screenLeftX + 255
        }
      }
      if (enemy instanceof BowserEnemy) {
        if (slot !== enemy.frontSlot) {
          const rear = enemy.halves[1]
          if (this.slots[enemy.frontSlot] === undefined) {
            this.releaseBowserRear(slot, rear)
          } else {
            this.composeBowserScore(rear, rear.disguise, ownOffset, popupAlternateOffset, true)
          }
          continue
        }
        if (enemy.disguise !== undefined) {
          this.enemyGraphicsScratch = enemy.disguise
          const x = this.projectEnemyX(enemy.x, screenLeftX)
          if (enemy.y >= 0x100 || outsideOrdinaryBounds(enemy.x) || (enemy.disguise === HammerBro && x < -16)) {
            this.eraseSlot(enemy.frontSlot)
            continue
          }
          if (x > -16 && x < 256 && enemy.y < 240) {
            const draw: EnemySprite = { x, y: enemy.y, flipH: (enemy.movingDirection & Left_Dir) !== 0, bowserDisguise: enemy.disguise }
            if (ownOffset !== undefined) this.spriteBaseOffsets.set(draw, ownOffset)
            this.output.push(draw)
          }
          if (!areaPlayer?.isFrozen) enemy.dropDisguise()
        } else {
          if (enemy.defeated) {
            if ((enemy.y & 0xff) >= 0xe0) {
              this.clearOrdinaryEnemies()
              continue
            }
            imposeGravity(enemy, 0x0f, 2)
          } else {
            if (timersRunning) enemy.tickTimers()
            if (!areaPlayer?.isFrozen) {
              this.moveBowserBody(enemy, enemy, slot, phase, areaPlayer?.x)
            }
            this.updateBowserBreath(enemy)
          }
          this.processBowserPair(enemy, screenLeftX, evenContactFrame ? player : undefined, spriteOffsets)
        }
        this.composeBowserScore(enemy.halves[0], enemy.disguise, ownOffset, popupAlternateOffset)
        continue
      }
      if (enemy instanceof FirebarEnemy && slot === enemy.duplicateSlot) {
        const rear = enemy.bowserRear
        if (this.slots[enemy.frontSlot] === undefined) {
          const fallbackId = this.fallbackFrenzyIds[slot]
          this.eraseSlot(slot)
          // ChkBowserF clears only the flag; the outer loop still stages the slot's score.
          this.fallbackFrenzyIds[slot] = fallbackId
          if (rear) this.unreservedBowserRears.set(slot, rear)
          else if (enemy.tail instanceof NoRunEnemy) this.inactiveFrenzySlots.set(slot, enemy.tail)
          else if (enemy.tail) this.unreservedFirebarTails.set(slot, enemy.tail)
        } else if (rear) this.composeBowserScore(rear, rear.disguise, ownOffset, popupAlternateOffset, true)
        else if (enemy.tail) this.composeFirebarTailScore(enemy.tail, ownOffset, popupAlternateOffset)
        continue
      }
      if (enemy instanceof OccupiedBowserRear) {
        if (enemy.disguise !== undefined) {
          this.enemyGraphicsScratch = enemy.disguise
          const x = this.projectEnemyX(enemy.x, screenLeftX)
          if (enemy.y >= 0x100 || outsideOrdinaryBounds(enemy.x) || (enemy.disguise === HammerBro && x < -16)) {
            this.eraseSlot(slot)
            continue
          }
          const draw: EnemySprite | undefined = x > -16 && x < 256 && enemy.y < 240
            ? { x, y: enemy.y, flipH: (enemy.movingDirection & Left_Dir) !== 0, bowserDisguise: enemy.disguise } : undefined
          if (ownOffset !== undefined) this.writeLinkedBank(ownOffset, draw)
          if (draw) {
            if (ownOffset !== undefined) this.spriteBaseOffsets.set(draw, ownOffset)
            this.output.push(draw)
          }
          if (!areaPlayer?.isFrozen) {
            const slow = enemy.disguise === Bloober
            imposeGravity(enemy, slow ? 0x0f : 0x3d, slow ? 2 : 3)
          }
        } else {
          const bowser = enemy.bowser
          if (enemy.defeated) {
            if ((enemy.y & 0xff) >= 0xe0) {
              this.clearOrdinaryEnemies()
              if (slot === ORDINARY_ENEMY_SLOTS) this.composeBowserScore(enemy, undefined, ownOffset, popupAlternateOffset)
              continue
            }
            imposeGravity(enemy, 0x0f, 2)
          } else {
            if (!special && timersRunning && enemy.frameTimer > 0) enemy.frameTimer--
            if (!areaPlayer?.isFrozen) {
              this.moveBowserBody(bowser, enemy, slot, phase, areaPlayer?.x)
            }
            this.updateBowserBreath(bowser)
          }
          this.processBowserPair(bowser, screenLeftX, evenContactFrame ? player : undefined, spriteOffsets, { slot, body: enemy })
        }
        this.composeBowserScore(enemy, enemy.disguise, ownOffset, popupAlternateOffset, true)
        continue
      }
      if (enemy instanceof Jumpspring) {
        const x = this.projectEnemyX(enemy.x, screenLeftX)
        const sprite = areaPlayer?.stepJumpspring(enemy.y, enemy.fixedY, timersRunning)
        if (sprite) enemy.y = sprite.y
        this.enemyGraphicsScratch = 0x18 + (sprite?.frame ?? 0)
        if (slot === ORDINARY_ENEMY_SLOTS && ownOffset !== undefined) this.stagedSpecialBankWrites.push(ownOffset)
        if (x >= -7 && x <= 255) {
          const draw: EnemySprite = { x, y: enemy.y, flipH: false, jumpspringFrame: sprite?.frame ?? 0 }
          this.normalSpriteBankY.set(draw, draw.y)
          if (ownOffset !== undefined) this.spriteBaseOffsets.set(draw, ownOffset)
          this.output.push(draw)
        }
        if (x < -0x48) this.eraseSlot(slot)
        continue
      }
      if (enemy instanceof Vine) {
        if (slot !== ORDINARY_ENEMY_SLOTS) continue
        const linked = enemy.tailSlot !== undefined
        if (enemy.height < (linked ? 0x60 : 0x30) && (phase & 2) !== 0) enemy.height++
        if (enemy.height < 8) continue
        const x = this.projectEnemyX(enemy.x, screenLeftX)
        const y = enemy.y
        const sprite: EnemySprite = { x, y, flipH: false, vineHeight: enemy.height, ...(linked ? { linkedVine: true } : {}) }
        if (((enemy.startY - y) & 0xff) !== enemy.height) sprite.vineStartY = enemy.startY
        if (ownOffset !== undefined) this.spriteBaseOffsets.set(sprite, ownOffset)
        const tailOffset = enemy.tailSlot === undefined ? undefined : spriteOffsets?.[enemy.tailSlot]
        if (tailOffset !== undefined) sprite.vineTailOamOffset = tailOffset
        for (const base of [ownOffset, tailOffset]) {
          if (base === undefined) continue
          this.stagedSpecialBankWrites.push(base)
          this.writeLinkedBank(base, sprite)
        }
        this.output.push(sprite)
        if (x <= 0 || x > 247) {
          if (enemy.tailSlot !== undefined && enemy.tailSlot !== slot) this.eraseSlot(enemy.tailSlot)
          this.eraseSlot(slot)
          this.vineHistory = undefined
          continue
        }
        if (enemy.height >= 0x20) {
          const column = (enemy.x + 4) >> 4
          const row = (((y + 16) & 0xff) - 32) >> 4
          if (row >= 0 && row < 13 && this.blocks.getMetatile(column, row) === 0) {
            this.blocks.setMetatile(column, row, VINE_METATILE)
          }
        }
        continue
      }
      if (enemy instanceof NoRunEnemy) continue
      if (enemy === OrdinaryPowerUpSlot) {
        // PowerUpObjHandler returns with X=5, ending the gameplay enemy loop.
        this.ordinaryPowerUpDispatched = true
        const tip = this.slots[ORDINARY_ENEMY_SLOTS]
        const koopa = tip instanceof NormalEnemy ? tip.retainedSlotKoopa : undefined
        if (koopa) this.slots[ORDINARY_ENEMY_SLOTS] = undefined
        const hazard = tip instanceof Jumpspring ? 'spring' : tip instanceof Vine ? 'vine'
          : tip === CastleFlagSlot ? 'castleFlag' : tip === FireworkSlot ? 'firework' : undefined
        const contact = tip === undefined || koopa ? 'koopa'
          : hazard
        const result = this.dispatchOrdinaryPowerUp?.(phase, screenLeftX, spriteOffsets?.[ORDINARY_ENEMY_SLOTS], contact,
          this.stompTimer, this.primaryHardMode ? 0x0b : 0x10, player !== undefined, koopa)
        if (result === 'stomp') this.stompTimer++
        const scoreOwner = tip instanceof Jumpspring || tip instanceof Vine ? tip
          : tip === CastleFlagSlot ? this.slotFiveCastleFlagScore
          : tip === FireworkSlot ? this.inactiveFrenzySlots.get(ORDINARY_ENEMY_SLOTS) : undefined
        if (typeof result === 'object' && 'replacementPopup' in result) {
          if (tip instanceof Jumpspring && result.spring) {
            tip.fixedY = result.spring.xSpeed & 0xff
            tip.x = result.spring.x
            tip.y = result.spring.y
          }
          if (tip instanceof Vine && result.vine) {
            tip.x = result.vine.x
            tip.y = result.vine.y
          }
          const flag = this.castleFlags[ORDINARY_ENEMY_SLOTS]
          if (tip === CastleFlagSlot && flag && result.castleFlagX !== undefined) flag.x = result.castleFlagX
          if (scoreOwner && result.replacementPopup) {
            scoreOwner.scorePopup = result.replacementPopup
            scoreOwner.scorePopup.setAwardHandler(this.creditPoints)
          }
        } else if (typeof result === 'object' && contact !== undefined) {
          this.eraseSlot(ORDINARY_ENEMY_SLOTS)
          const retired = this.retiredEnemyMotion[ORDINARY_ENEMY_SLOTS]
          if (result.retiredFireworkMotion && retired) {
            Object.assign(retired, result.retiredFireworkMotion, { boundBoxControl: 3 })
          } else {
            // Other aliases keep their final position in the power-up slot.
            this.retiredEnemyMotion[ORDINARY_ENEMY_SLOTS] = undefined
          }
        } else if (result === 'smack' && tip === FireworkSlot && scoreOwner?.scorePopup) {
          scoreOwner.scorePopup = this.takeSlotFivePickupScore?.()
          scoreOwner.scorePopup?.setAwardHandler(this.creditPoints)
        }
        if (scoreOwner && this.slots[ORDINARY_ENEMY_SLOTS] === tip) {
          this.composeScorePopup(scoreOwner, popupAlternateOffset)
        }
        break
      }
      if (enemy === CastleFlagSlot) {
        this.castleFlagDispatched = true
        this.pendingFlame = false
        this.areaFrenzy = undefined
        this.fireworkRequested = this.castleActors?.flag(slot, phase) ?? false
        continue
      }
      if (enemy === FireworkSlot) {
        this.castleActors?.firework(slot, screenLeftX)
        continue
      }
      if (special && !(enemy instanceof NormalEnemy || enemy instanceof BulletBillEnemy
        || enemy instanceof BowserFlameEnemy || enemy instanceof FlyingCheepCheepEnemy)) {
        if (enemy === undefined && canLoadEnemies && !this.loadQueuedFrenzy(slot, screenRightX, areaPlayer)) {
          const record = this.stream.take(screenRightX, () => this.spawnFrenzyFallback(slot, screenRightX, areaPlayer), undefined,
            { specialSlot: true, secondaryHardMode: this.secondaryHardMode, onPosition: (x, y) => this.saveStreamPosition(slot, x, y) })
          if (record?.kind === 'entrance') {
            if (record.world === this.worldNumber) this.currentEntrance = record
          } else if (record?.kind === 'enemy' && record.id === PowerUpObject && (!record.hardOnly || this.secondaryHardMode)) {
            this.spawnStreamPowerUp?.(record.x, record.y, areaPlayer?.isBig ?? false)
          }
        }
        continue
      }
      if (enemy instanceof LakituEnemy) {
        this.enemyGraphicsScratch = Lakitu
        const x = enemy.screenX = this.projectEnemyX(enemy.x, screenLeftX)
        let draw: EnemySprite | undefined
        if (x >= -7 && x <= 255 && enemy.y < 240) {
          draw = { x, y: enemy.y, flipH: enemy.movingDirection === Left_Dir,
            ...(enemy.defeated ? { flipV: true as const } : {}),
            lakitu: !enemy.defeated && this.frenzyTimer < 0x10 ? 'ducked' : 'raised' }
          this.normalSpriteBankY.set(draw, draw.y)
          if (ownOffset !== undefined) this.spriteBaseOffsets.set(draw, ownOffset)
          this.output.push(draw)
        }
        if (ownOffset !== undefined && this.sharedDuplicate?.slot === slot) this.writeLinkedBank(ownOffset, draw)
        this.saveFireballBox(slot, enemy, screenLeftX, enemy.boundBoxControl)
        if (enemy.y >= 0x100) {
          this.eraseSlot(slot)
          continue
        }
        const box = enemy.collisionBox = !enemy.defeated && x >= -7 && x <= 255 && enemy.y >= 0 && enemy.y < 240
          ? clipEnemyBox(enemy.box(), screenLeftX) : undefined
        if (box && player && !player.isFrozen && evenContactFrame) {
          if (!player.overlapsBox(box)) enemy.playerContact = false
          else if (player.isStarInvincible) this.defeatLakitu(enemy, player.x)
          else if (!enemy.playerContact) {
            enemy.playerContact = true
            if (this.areaType !== AreaType.Water && this.qualifiesForStomp(player, enemy.y)) {
              this.queuePoints(enemy, 5)
              enemy.defeat(player.x, false, true)
              player.bounceFromStomp(-3)
            } else player.takeEnemyHit()
          }
        }
        if (!areaPlayer?.isFrozen) {
          if (!enemy.defeated) {
            this.fireworkRequested = false
            this.pendingFlame = false
            this.areaFrenzy = enemy.retreating ? undefined : Spiny
          }
          enemy.move(areaPlayer?.x ?? screenLeftX, areaPlayer?.xSpeed ?? 0, scrollAmount)
        }
        if (outsideOrdinaryBounds(enemy.x)) this.eraseSlot(slot)
        else this.composeScorePopup(enemy, popupAlternateOffset)
        continue
      }
      if (enemy instanceof SpinyEnemy) {
        this.enemyGraphicsScratch = Spiny
        const x = enemy.screenX = this.projectEnemyX(enemy.x, screenLeftX)
        const frozen = areaPlayer?.isFrozen ?? false
        const egg = enemy.state === 'egg'
        const defeated = enemy.state === 'defeated'
        const linked = ownOffset !== undefined && this.sharedDuplicate?.slot === slot
        let draw: EnemySprite | undefined
        if (x >= -7 && x <= 255 && enemy.y < 240) {
          draw = { x, y: enemy.y + 8, flipH: egg || enemy.movingDirection === Left_Dir,
            flipV: defeated ? true : undefined, spiny: { egg, alternate: !defeated && !frozen && (phase & 8) === 0 } }
          this.normalSpriteBankY.set(draw, enemy.y)
          if (ownOffset !== undefined) this.spriteBaseOffsets.set(draw, ownOffset)
          this.output.push(draw)
        }
        if (linked) this.writeLinkedBank(ownOffset, draw)
        this.saveFireballBox(slot, enemy, screenLeftX, enemy.boundBoxControl)
        if (enemy.y >= 0x100) {
          this.eraseSlot(slot)
          continue
        }
        const box = enemy.collisionBox = !defeated && x >= -7 && x <= 255 && enemy.y >= 0 && enemy.y < 240
          ? clipEnemyBox(retainedEnemyBox(enemy.x, enemy.y, enemy.boundBoxControl), screenLeftX) : undefined
        if (!frozen) {
          let active: SpinyEnemy | NormalEnemy = enemy
          if (enemy.checkBackground(this.blocks, phase, areaPlayer?.x ?? enemy.x, this.areaType === AreaType.Water)) {
            this.queuePoints(enemy, 1, enemy.y + 2)
            // SetupFloateyNumber leaves Enemy_Rel_XPos in A before ChkToStunEnemies runs.
            const demotedId = stunDemotionId(enemy.screenX & 0xff)
            if (demotedId !== undefined) {
              const koopa = NormalEnemy.fromDemotedSpiny(demotedId, enemy, this.normalWalkingSpeed)
              this.slots[slot] = koopa
              active = koopa
            }
          }
          if (box) {
            this.checkEnemyContacts(slot, active, box, areaPlayer?.x, phase)
            if (evenContactFrame && player) {
              if (active instanceof NormalEnemy) this.checkPlayerContact(active, box, player, false)
              else this.checkSpinyContact(active, box, player)
            }
          }
          if (!areaPlayer?.isFrozen) {
            if (active instanceof NormalEnemy) active.move(phase)
            else active.move(phase, this.normalWalkingSpeed)
          }
          if (active instanceof NormalEnemy) {
            if (outsideOrdinaryBounds(active.x, 0x49)) this.eraseSlot(slot)
            else this.composeNormalEnemyScore(slot, active, ownOffset, popupAlternateOffset)
            continue
          }
        }
        if (outsideOrdinaryBounds(enemy.x)) this.eraseSlot(slot)
        else this.composeScorePopup(enemy, ownOffset, linked)
        continue
      }
      if (enemy instanceof BlooberEnemy) {
        this.enemyGraphicsScratch = Bloober
        if ((sharedIntervalTick ?? (timersRunning && intervalTick)) && enemy.intervalTimer > 0) enemy.intervalTimer--
        const x = enemy.screenX = this.projectEnemyX(enemy.x, screenLeftX)
        const linked = ownOffset !== undefined && this.sharedDuplicate?.slot === slot
        let draw: EnemySprite | undefined
        if (x >= -7 && x <= 255 && enemy.y >= -7 && enemy.y < 240) {
          const raised = enemy.intervalTimer !== 1 && enemy.intervalTimer < 5
          const extended = raised && !enemy.defeated && !areaPlayer?.isFrozen
          draw = { x, y: enemy.y + (raised ? 3 : 0), flipH: false,
            flipV: enemy.defeated ? true : undefined, bloober: extended ? 'extended' : 'compact' }
          this.normalSpriteBankY.set(draw, draw.y)
          if (ownOffset !== undefined) this.spriteBaseOffsets.set(draw, ownOffset)
          this.output.push(draw)
        }
        if (linked) this.writeLinkedBank(ownOffset, draw)
        this.saveFireballBox(slot, enemy, screenLeftX, 9)
        if (enemy.y >= 0x100) {
          this.eraseSlot(slot)
          continue
        }
        // GetMaskedOffScrBits tests bit 6 for contact, even when bit 7 hides the sprite.
        const box = enemy.collisionBox = !enemy.defeated && x >= -7 && x <= 255 && enemy.y >= -15 && enemy.y < 240
          ? clipEnemyBox(smallEnemyBox(enemy.x, enemy.y), screenLeftX) : undefined
        if (box && player && !player.isFrozen && evenContactFrame) {
          if (!player.overlapsBox(box)) enemy.playerContact = false
          else if (player.isStarInvincible) this.defeatBloober(enemy, player.x, false)
          else if (!enemy.playerContact) {
            enemy.playerContact = true
            if (this.areaType !== AreaType.Water && this.qualifiesForStomp(player, enemy.y)) {
              this.defeatBloober(enemy, player.x, true)
              player.bounceFromStomp(-3)
            } else player.takeEnemyHit()
          }
        }
        if (!areaPlayer?.isFrozen) enemy.move(phase, this.randomBits[slot + 1], this.secondaryHardMode, areaPlayer)
        if (outsideOrdinaryBounds(enemy.x, 0x49)) this.eraseSlot(slot)
        else this.composeScorePopup(enemy, enemy.defeated ? ownOffset : popupAlternateOffset, enemy.defeated && linked)
        continue
      }
      if (enemy instanceof CheepCheepEnemy) {
        this.enemyGraphicsScratch = enemy instanceof SwimmingCheepCheepEnemy ? enemy.id : FlyingCheepCheep
        const x = enemy.screenX = this.projectEnemyX(enemy.x, screenLeftX)
        const visible = x >= -7 && x <= 255 && enemy.y >= 0 && enemy.y < 240
        const linked = ownOffset !== undefined && this.sharedDuplicate?.slot === slot
        const swimming = enemy instanceof SwimmingCheepCheepEnemy
        let draw: EnemySprite | undefined
        if (visible) {
          const alternate = !enemy.defeated && !areaPlayer?.isFrozen && (phase & 8) === 0
          const flipH = enemy instanceof FlyingCheepCheepEnemy && enemy.retainedDirection !== undefined
            ? (enemy.retainedDirection & Left_Dir) !== 0 : enemy.xSpeed < 0
          draw = { x, y: enemy.y + 8, flipH,
            flipV: enemy.defeated ? true : undefined, fishFrame: alternate ? 1 : 0,
            ...(swimming && enemy.id === GreyCheepCheep ? { greyFish: true } : {}) }
          this.normalSpriteBankY.set(draw, enemy.y)
          if (ownOffset !== undefined) this.spriteBaseOffsets.set(draw, ownOffset)
          this.output.push(draw)
        }
        if (linked) this.writeLinkedBank(ownOffset, draw)
        this.saveFireballBox(slot, enemy, screenLeftX, enemy instanceof FlyingCheepCheepEnemy ? enemy.boundBoxControl : 9)
        if (enemy.y >= 0x100) {
          if (enemy.y < 0x200 && !areaPlayer?.isFrozen) moveObjectHorizontally(enemy)
          this.eraseSlot(slot)
          continue
        }
        enemy.collisionBox = !enemy.defeated && x >= -7 && x <= 255 && enemy.y >= 0 && enemy.y < 240
          ? clipEnemyBox(enemy instanceof FlyingCheepCheepEnemy ? enemy.box() : smallEnemyBox(enemy.x, enemy.y), screenLeftX)
          : undefined
        const box = enemy.collisionBox
        if (box && enemy instanceof FlyingCheepCheepEnemy && !areaPlayer?.isFrozen) {
          this.checkEnemyContacts(slot, enemy, box, areaPlayer?.x, phase)
        }
        if (box && player && !player.isFrozen && evenContactFrame) {
          if (!player.overlapsBox(box)) {
            enemy.playerContact = false
          } else if (player.isStarInvincible) {
            this.defeatFish(enemy, false, player.x)
          } else if (!enemy.playerContact) {
            enemy.playerContact = true
            if (this.areaType !== AreaType.Water && (player.ySpeed > 0 || player.y + 12 < enemy.y || this.stompTimer !== 0)) {
              this.defeatFish(enemy, true, player.x)
              player.bounceFromStomp(-3)
            } else {
              player.takeEnemyHit()
            }
          }
        }
        if (!areaPlayer?.isFrozen) enemy.move()
        if (swimming && outsideOrdinaryBounds(enemy.x, 0x49)) this.eraseSlot(slot)
        else this.composeScorePopup(enemy, swimming ? ownOffset : popupAlternateOffset, swimming && linked)
        continue
      }
      if (enemy instanceof BulletBillEnemy) {
        if (enemy.fromCannon) {
          // The popup pass runs before ProcessCannons moves the Bill and checks for new hits.
          this.composeScorePopup(enemy, popupAlternateOffset)
          continue
        }
        this.updateBillBox(enemy, slot, screenLeftX)
        this.drawBill(enemy, slot, ownOffset)
        if (enemy.y >= 0x100) {
          this.eraseSlot(slot)
          continue
        }
        const box = enemy.collisionBox
        if (box && !areaPlayer?.isFrozen) this.checkEnemyContacts(slot, enemy, box, areaPlayer?.x, phase)
        if (player) this.checkBillContact(enemy, player, phase)
        if (!areaPlayer?.isFrozen) {
          if (enemy.defeated) imposeGravity(enemy, 0x1c, 3)
          else {
            enemy.xSpeed = -0x18
            moveObjectHorizontally(enemy)
          }
        }
        if (outsideOrdinaryBounds(enemy.x, 0x49)) this.eraseSlot(slot)
        else if (!special) this.composeBillScore(slot, enemy, ownOffset, popupAlternateOffset)
        continue
      }
      if (enemy instanceof RetainerEnemy) {
        this.enemyGraphicsScratch = 0x15
        const x = this.projectEnemyX(enemy.x, screenLeftX)
        let draw: EnemySprite | undefined
        if (x >= -7 && x <= 255) {
          draw = { x, y: enemy.y, flipH: false, castleRescue: this.worldNumber >= World8 ? 'princess' : 'retainer' }
          this.normalSpriteBankY.set(draw, draw.y)
          if (ownOffset !== undefined) this.spriteBaseOffsets.set(draw, ownOffset)
          this.output.push(draw)
        }
        if (ownOffset !== undefined && this.sharedDuplicate?.slot === slot) this.writeLinkedBank(ownOffset, draw)
        continue
      }
      if (enemy instanceof HammerBroEnemy) {
        this.enemyGraphicsScratch = HammerBro
        const x = enemy.screenX = this.projectEnemyX(enemy.x, screenLeftX)
        if (timersRunning && enemy.frameTimer > 0) enemy.frameTimer--
        if ((sharedIntervalTick ?? (timersRunning && intervalTick)) && enemy.intervalTimer > 0) enemy.intervalTimer--
        let draw: EnemySprite | undefined
        if (x >= -7 && x <= 255 && enemy.y >= 0 && enemy.y < 240) {
          const alternate = (phase & 8) === 0 && !areaPlayer?.isFrozen
          const hammerBro = enemy.defeated ? 'defeated' : enemy.throwingHammer ? (alternate ? 'throw2' : 'throw1') : alternate ? 'walk2' : 'walk1'
          draw = { x, y: enemy.y, flipH: enemy.movingDirection === Left_Dir, hammerBro }
          this.normalSpriteBankY.set(draw, draw.y)
          if (ownOffset !== undefined) this.spriteBaseOffsets.set(draw, ownOffset)
          this.output.push(draw)
        }
        if (ownOffset !== undefined && this.sharedDuplicate?.slot === slot) this.writeLinkedBank(ownOffset, draw)
        this.saveFireballBox(slot, enemy, screenLeftX, 11)
        if (enemy.y >= 0x100) {
          this.eraseSlot(slot)
          continue
        }
        enemy.collisionBox = !enemy.defeated && x >= -7 && x <= 255 && enemy.y >= 0 && enemy.y < 240
          ? clipEnemyBox({ left: enemy.x + 4, right: enemy.x + 12, top: enemy.y + 4, bottom: enemy.y + 28 }, screenLeftX)
          : undefined
        const playerX = areaPlayer?.x ?? screenLeftX
        const random = this.randomBits[slot + 1]
        if (enemy.checkBackground(this.blocks, playerX, random)) {
          this.queuePoints(enemy, 6)
          this.queueSquareOneCue?.(Sfx_EnemySmack)
        }
        const box = enemy.collisionBox
        if (box && !enemy.defeated && !areaPlayer?.isFrozen) {
          this.checkEnemyContacts(slot, enemy, box, areaPlayer?.x, phase)
        }
        if (box && !enemy.defeated && player && !player.isFrozen && evenContactFrame) {
          if (!player.overlapsBox(box)) {
            enemy.playerContact = false
          } else if (player.isStarInvincible) {
            this.defeatHammerBro(enemy, player.x, this.areaType === AreaType.Water ? -1 : -3)
          } else if (!enemy.playerContact) {
            enemy.playerContact = true
            if (this.areaType !== AreaType.Water && (player.ySpeed > 0 || this.stompTimer !== 0)) {
              this.queuePoints(enemy, 6)
              enemy.defeat(player.x, 0, true)
              player.bounceFromStomp(-3)
            } else {
              player.takeEnemyHit()
            }
          }
        }
        if (!areaPlayer?.isFrozen) {
          const spawnHammer = this.miscObjects && x >= 1 && x <= 247
            ? () => this.spawnHammer(slot, enemy)
            : undefined
          enemy.move(phase, playerX, random, this.randomBits[slot + 2], this.secondaryHardMode, spawnHammer)
        }
        if (enemy.x < limitedLeftBound(screenLeftX) || enemy.x >= screenRightX + 0x48) this.eraseSlot(slot)
        else this.composeScorePopup(enemy, popupAlternateOffset)
        continue
      }
      if (enemy instanceof PodobooEnemy) {
        this.enemyGraphicsScratch = Podoboo
        if ((sharedIntervalTick ?? (timersRunning && intervalTick)) && enemy.intervalTimer > 0) enemy.intervalTimer--
        const x = enemy.screenX = this.projectEnemyX(enemy.x, screenLeftX)
        let draw: EnemySprite | undefined
        if (x >= -7 && x <= 255 && enemy.y >= 0 && enemy.y < 240) {
          draw = { x, y: enemy.y + 8, flipH: false, flipV: enemy.defeated || enemy.ySpeed >= 0 ? true : undefined, podoboo: true }
          this.normalSpriteBankY.set(draw, enemy.y)
          if (ownOffset !== undefined) this.spriteBaseOffsets.set(draw, ownOffset)
          this.output.push(draw)
        }
        if (ownOffset !== undefined && this.sharedDuplicate?.slot === slot) this.writeLinkedBank(ownOffset, draw)
        this.saveFireballBox(slot, enemy, screenLeftX, 9)
        const box = enemy.collisionBox = enemy.box(screenLeftX)
        if (box && !areaPlayer?.isFrozen) this.checkEnemyContacts(slot, enemy, box, areaPlayer?.x, phase)
        if (box && player && !player.isFrozen && evenContactFrame) {
          this.checkHazardContact(enemy, player, player.overlapsBox(box))
        }
        if (!areaPlayer?.isFrozen) enemy.move(this.randomBits[slot + 1])
        if (outsideOrdinaryBounds(enemy.x, 0x49)) this.eraseSlot(slot)
        else this.composeScorePopup(enemy, popupAlternateOffset)
        continue
      }
      if (enemy instanceof BowserFlameEnemy) {
        if (!areaPlayer?.isFrozen) enemy.move()
        const x = this.projectEnemyX(enemy.x, screenLeftX)
        enemy.screenX = x
        if (!enemy.defeated) {
          const draw: EnemySprite | undefined = x > -24 && x <= 255 && enemy.y < 240
            ? { x, y: enemy.y, flipH: false, flipV: (phase & 2) !== 0 ? true : undefined, bowserFlame: true }
            : undefined
          if (ownOffset !== undefined && this.sharedDuplicate?.slot === slot) {
            for (let offset = 0; offset < 12; offset += 4) this.stagedLinkedTileOwners.set(ownOffset + offset, draw)
            // Packed X bit 0 also clears the unused fourth tile when its column is offscreen.
            if (x <= -24 || x >= 232) this.stagedLinkedTileOwners.set(ownOffset + 12, undefined)
          }
          if (draw) {
            if (ownOffset !== undefined) this.spriteBaseOffsets.set(draw, ownOffset)
            this.output.push(draw)
          }
        }
        this.saveFireballBox(slot, enemy, screenLeftX, enemy.boundBoxControl)
        enemy.collisionBox = enemy.defeated ? undefined : enemy.box(screenLeftX)
        const box = enemy.collisionBox
        if (box && player && !player.isFrozen && evenContactFrame && playerInVerticalContactRange(player.y)) {
          this.checkHazardContact(enemy, player, boxesOverlap(box, player.collisionBoxForLateContact(screenLeftX), true))
        }
        if (outsideOrdinaryBounds(enemy.x)) this.eraseSlot(slot)
        else this.composeScorePopup(enemy, popupAlternateOffset)
        continue
      }
      if (enemy === WarpZoneObject) {
        if (this.releaseWarpZoneLock?.()) this.eraseSlot(slot)
        continue
      }
      if (enemy instanceof FirebarEnemy) {
        const x = enemy.x - screenLeftX
        // ProcFirebar tests bit 3 of Enemy_OffscreenBits (bit 7 of XOffscreenBitsData): clear for 1 <= x <= 255.
        if (x >= 1 && x <= 255) {
          this.projectEnemyX(enemy.x, screenLeftX)
          enemy.stepRotation(areaPlayer?.isFrozen ?? false)
          this.enemyGraphicsScratch = enemy.spinState >> 8
          const tailSlot = enemy.id === LongFirebar ? this.sharedDuplicate?.slot ?? enemy.duplicateSlot : undefined
          const sprite = enemy.sprite(x, phase, spriteOffsets, tailSlot)
          counts.firebarBalls += enemy.lastVisibleBalls
          const { pivotOamOffset, segments } = sprite.firebar
          if (pivotOamOffset !== undefined) this.stagedLinkedTileOwners.set(pivotOamOffset, sprite)
          for (const { oamOffset } of segments) {
            if (oamOffset !== undefined) this.stagedLinkedTileOwners.set(oamOffset, sprite)
          }
          this.output.push(sprite)
          if (areaPlayer?.canTakeEnemyHit && areaPlayer.y >= 0 && areaPlayer.y < 0x100) {
            const playerX = playerSpriteX + 4
            const y = areaPlayer.y
            const tall = areaPlayer.isBig && !areaPlayer.isCrouching
            const hits = (point: { x: number; y: number }) => point.x < 0xf0 && nearFirebarPoint(playerX, point.x)
              && (nearFirebarPoint(y + 24, point.y)
                || (tall && (nearFirebarPoint(y, point.y) || nearFirebarPoint(y + 12, point.y))))
            if (hits(sprite) || sprite.firebar.segments.some(hits)) areaPlayer.takeEnemyHit()
          }
        }
        if (outsideOrdinaryBounds(enemy.x)) this.eraseSlot(slot)
        continue
      }
      if (enemy instanceof BalanceLift) {
        this.saveLargePlatformFireballBox(slot, enemy, screenLeftX, this.largePlatformBoxControl)
        const linked = ownOffset !== undefined && this.sharedDuplicate?.slot === slot
        if (enemy.y >= 0x200) {
          // RunLargePlatform still draws after BalancePlatform erases the slot.
          this.projectEnemyX(enemy.x, screenLeftX)
          if (linked) this.writeLinkedBank(ownOffset)
          this.eraseSlot(slot)
          continue
        }
        const hiddenBeforeMove = enemy.y < 0 || enemy.y >= 0xf8
        if (!areaPlayer?.isFrozen) this.moveBalancePair(enemy, screenLeftX, player)
        this.drawPlatform(enemy, screenLeftX, this.largePlatformBoxControl === 5 ? 4 : 6, hiddenBeforeMove, ownOffset, linked)
        const award = enemy.scorePopup?.awardCodeThisTick
        if (award !== undefined) this.creditPoints(award)
        this.composeScorePopup(enemy, popupAlternateOffset)
        if (outsideOrdinaryBounds(enemy.x)) this.eraseSlot(slot)
        continue
      }
      if (enemy instanceof VerticalLift && enemy.boundBoxControl === 4) {
        this.saveSmallLiftFireballBox(slot, enemy, screenLeftX, areaPlayer)
        const linked = ownOffset !== undefined && this.sharedDuplicate?.slot === slot
        this.stepSmallLift(enemy, screenLeftX, areaPlayer?.isFrozen ?? false, player, ownOffset, linked)
        if (outsideOrdinaryBounds(enemy.x)) this.eraseSlot(slot)
        continue
      }
      if (enemy instanceof VerticalLift || enemy instanceof OscillatingPlatform
        || enemy instanceof HorizontalPlatform || enemy instanceof DroppingPlatform || enemy instanceof RightwardPlatform) {
        this.saveLargePlatformFireballBox(slot, enemy, screenLeftX, enemy.boundBoxControl)
        const hiddenBeforeMove = enemy.y <= -8 || enemy.y >= 0xf8
        const platformTiles = enemy.boundBoxControl === 5 ? 4 : 6
        if (!areaPlayer?.isFrozen) {
          const previousX = enemy.x
          const landed = player && this.landsOnPlatform(enemy, player, screenLeftX, platformTiles)
          if (!(enemy instanceof DroppingPlatform) || landed) enemy.move(phase)
          if (landed && enemy.y >= 0 && enemy.y < 0x100) {
            if (enemy instanceof RightwardPlatform) enemy.xSpeed = 0x10
            if (enemy instanceof HorizontalPlatform || enemy instanceof RightwardPlatform) {
              platformDisplacement = enemy.x - previousX
              player.x += platformDisplacement
            }
            player.landOnPlatform(enemy.y)
          }
        }
        const linked = ownOffset !== undefined && this.sharedDuplicate?.slot === slot
        this.drawPlatform(enemy, screenLeftX, platformTiles, hiddenBeforeMove, ownOffset, linked)
        if (outsideOrdinaryBounds(enemy.x)) this.eraseSlot(slot)
        continue
      }
      if (enemy instanceof ParatroopaEnemy) {
        const bouncing = enemy instanceof BouncingParatroopaEnemy
        this.enemyGraphicsScratch = bouncing ? GreenParatroopaJump : enemy instanceof RedParatroopaEnemy
          ? RedParatroopa : GreenParatroopaFly
        const frozen = areaPlayer?.isFrozen ?? false
        const x = this.projectEnemyX(enemy.x, screenLeftX)
        const linked = ownOffset !== undefined && this.sharedDuplicate?.slot === slot
        let draw: EnemySprite | undefined
        if (x > -16 && x < 256 && enemy.y > -24 && enemy.y < 240) {
          draw = {
            x, y: enemy.y, flipH: enemy.movingDirection === Left_Dir,
            ...(enemy.koopaId === DemotedRedKoopa ? { red: true as const } : {}),
            koopa: !frozen && (phase & 8) === 0 ? 'wing2' : 'wing1',
          }
          this.normalSpriteBankY.set(draw, draw.y)
          if (ownOffset !== undefined) this.spriteBaseOffsets.set(draw, ownOffset)
          this.output.push(draw)
        }
        if (linked) this.writeLinkedBank(ownOffset, draw)
        this.saveFireballBox(slot, enemy, screenLeftX, enemy.boundBoxControl)
        if (bouncing && enemy.y >= 0x100) {
          if (enemy.y < 0x200 && !frozen) moveObjectHorizontally(enemy)
          this.eraseSlot(slot)
          continue
        }
        enemy.collisionBox = x >= -7 && x <= 255 && enemy.y >= 0 && enemy.y < 240
          ? clipEnemyBox(koopaBox(enemy.x, enemy.y), screenLeftX) : undefined
        if (bouncing && !frozen) enemy.checkBackground(this.blocks)
        let koopa: NormalEnemy | undefined
        if (!frozen && enemy.collisionBox) {
          koopa = this.checkEnemyContacts(slot, enemy, enemy.collisionBox, areaPlayer?.x, phase)
          if (!koopa && evenContactFrame && player) {
            koopa = this.checkParatroopaContact(enemy, enemy.collisionBox, x, player)
          }
        }
        if (koopa) {
          this.slots[slot] = koopa
          koopa.move(phase)
          const ownScorePair = koopa.state !== 'walking'
          this.composeScorePopup(koopa, ownScorePair ? ownOffset : popupAlternateOffset, linked && ownScorePair)
        } else if (!areaPlayer?.isFrozen) {
          enemy.move(phase)
        }
        if (outsideOrdinaryBounds(koopa?.x ?? enemy.x, koopa ? 0x49 : 0x48)) this.eraseSlot(slot)
        continue
      }
      if (enemy instanceof PipePlant) {
        if (timersRunning && enemy.frameTimer > 0) enemy.frameTimer--
        const x = this.projectEnemyX(enemy.x, screenLeftX)
        enemy.screenX = x
        const linked = ownOffset !== undefined && this.sharedDuplicate?.slot === slot
        if (enemy.defeated || enemy.ySpeed < 0 || enemy.frameTimer === 0) {
          this.enemyGraphicsScratch = PiranhaPlant
          const draw: EnemySprite | undefined = x > -16 && x < 256 ? {
            x, y: enemy.y, flipH: false, flipV: enemy.defeated ? true : undefined,
            piranhaFrame: !enemy.defeated && !areaPlayer?.isFrozen && (phase & 8) === 0 ? 1 : 0,
          } : undefined
          if (linked) this.writeLinkedBank(ownOffset, draw)
          if (draw) {
            this.normalSpriteBankY.set(draw, draw.y)
            if (ownOffset !== undefined) this.spriteBaseOffsets.set(draw, ownOffset)
            this.output.push(draw)
          }
        }
        this.saveFireballBox(slot, enemy, screenLeftX, enemy.boundBoxControl)
        enemy.collisionBox = !enemy.defeated && x >= -7 && x <= 255 && enemy.y < 240 ? clipEnemyBox(enemy.box(), screenLeftX) : undefined
        if (enemy.collisionBox && player && !player.isFrozen && evenContactFrame) {
          this.checkHazardContact(enemy, player, player.overlapsBox(enemy.collisionBox))
        }
        if (!enemy.defeated && areaPlayer) enemy.step(phase, areaPlayer)
        if (enemy.x < limitedLeftBound(screenLeftX)) this.eraseSlot(slot)
        else this.composeScorePopup(enemy, ownOffset, linked)
        continue
      }
      if (enemy !== undefined) {
        if (!special) this.inheritReleasedDuplicateScore(slot, enemy)
        const freezeSource = special ? areaPlayer : player
        this.enemyGraphicsScratch = enemy.id
        if (!special && (sharedIntervalTick ?? intervalTick) && enemy.intervalTimer > 0) enemy.intervalTimer--
        // RunNormalEnemies writes its sprites before checking terrain and moving.
        const sprite = enemy.sprite(screenLeftX, phase, freezeSource?.isFrozen ?? false)
        this.enemyRelativeX = sprite.x & 0xff
        enemy.screenX = sprite.x
        const visible = sprite.x > -16 && sprite.x < 256 && sprite.y < 240
        const linked = ownOffset !== undefined && this.sharedDuplicate?.slot === slot
        if (linked) {
          this.writeLinkedBank(ownOffset, visible ? sprite : undefined)
        }
        if (visible) {
          this.output.push(sprite)
          if (ownOffset !== undefined) {
            this.spriteBaseOffsets.set(sprite, ownOffset)
            const firstVisibleRow = sprite.flattened ? 2 : sprite.dummy || (sprite.koopa?.startsWith('walk') && !sprite.buzzy) ? 0 : 1
            this.normalSpriteBankY.set(sprite, sprite.y - firstVisibleRow * 8)
          }
        }
        this.saveFireballBox(slot, enemy, screenLeftX, enemy.boundBoxControl)
        // SprObjectOffscrChk erases on Y page two before the remaining normal-enemy routines run.
        const erasedByBottomMask = enemy.y >= 0x100 && enemy.y < 0x200
        if (erasedByBottomMask) enemy.clearForBottomMask()
        const boxInView = sprite.x >= -7 && sprite.x <= 255 && enemy.y >= -15 && enemy.y < 240
        enemy.collisionBox = enemy.state !== 'defeated' && boxInView
          ? clipEnemyBox(enemy.box(), screenLeftX)
          : undefined
        // Direct slot-five dispatch checks terrain and enemy pairs before the master movement gate.
        if (special || !freezeSource?.isFrozen) {
          const beforeTerrainY = enemy.y
          const backgroundHit = enemy.state !== 'defeated'
            ? enemy.checkBackground(this.blocks, areaPlayer?.x, special && this.areaType === AreaType.Water) : undefined
          if (backgroundHit === 'struckBlock') {
            if (enemy.id === Goomba) this.queueSquareOneCue?.(Sfx_EnemySmack)
            // The struck-block routine places the number before its final two-pixel stun displacement.
            if (special) this.queuePoints(enemy, 1, beforeTerrainY, this.enemyRelativeX)
            else this.queuePoints(enemy, 1, enemy.y + 2)
          } else if (backgroundHit === 'shellBump' && slot < ORDINARY_ENEMY_SLOTS) {
            this.queueSquareOneCue?.(Sfx_Bump)
          }
          if (enemy.state !== 'defeated' && enemy.collisionBox !== undefined) {
            this.checkEnemyContacts(slot, enemy, enemy.collisionBox, freezeSource?.x, phase)
            if (evenContactFrame && player && !player.isFrozen && (!enemy.flattened || player.isStarInvincible)) {
              this.checkPlayerContact(enemy, enemy.collisionBox, player, special)
            }
          }
          if (!freezeSource?.isFrozen) enemy.move(phase)
        }
        const outsideBounds = special || enemy.id === DummyEnemy
          ? outsidePowerUpBounds(enemy.x, screenLeftX, special)
          : outsideOrdinaryBounds(enemy.x, enemy.id < PiranhaPlant ? 0x49 : 0x48)
        if (erasedByBottomMask || (!player?.isFrozen && enemy.id === Goomba && enemy.restingShell && enemy.intervalTimer === 0x0e)
          || outsideBounds) {
          this.eraseSlot(slot)
        } else this.composeNormalEnemyScore(slot, enemy, ownOffset, popupAlternateOffset)
      } else if (canLoadEnemies) {
        if (this.loadQueuedFrenzy(slot, screenRightX, areaPlayer)) continue
        let duplicateSlot: number | undefined
        const record = this.stream.take(screenRightX, () => this.spawnFrenzyFallback(slot, screenRightX, areaPlayer), (id, hardOnly) => {
          if (hardOnly && !this.secondaryHardMode) return true
          if (id !== LongFirebar && (id !== Bowser || this.bowser)) return true
          duplicateSlot = this.findDuplicateSlot(slot)
          return duplicateSlot !== undefined
        }, {
          secondaryHardMode: this.secondaryHardMode,
          onPosition: (x, y) => this.saveStreamPosition(slot, x, y),
          onLakituRejected: this.hasFrenzyRequest ? () => {
            this.fireballBoxMasked[slot] = 1
            this.eraseSlot(slot)
          } : undefined,
        })
        if (record === undefined) continue
        if (record.kind === 'entrance') {
          if (record.world === this.worldNumber) this.currentEntrance = record
          continue
        }
        if (record.hardOnly && !this.secondaryHardMode) continue
        this.fallbackFrenzyIds[slot] = undefined
        if (record.kind === 'enemy' && record.id < BowserFlame) this.fireballBoxMasked[slot] = 1
        if (record.kind === 'enemy' && record.id === Fireworks) {
          this.pendingFlame = false
          this.areaFrenzy = undefined
          this.fireworkRequested = true
          this.slots[slot] = FireworkSlot
          if (!this.tryInitializeFirework(slot)) {
            const { xSpeed = 0, ySpeed = 0 } = this.retiredEnemyMotion[slot] ?? {}
            this.castleActors?.retainStreamFirework(slot, record, { frame: xSpeed & 0xff, timer: ySpeed & 0xff })
          }
          continue
        }
        if (record.kind === 'enemy' && record.id === PowerUpObject) {
          this.slots[slot] = OrdinaryPowerUpSlot
          this.specialSlotFlagOverride = 1
          if (this.slots[ORDINARY_ENEMY_SLOTS] === undefined && this.releasedSlotFiveSpring) {
            this.slots[ORDINARY_ENEMY_SLOTS] = this.releasedSlotFiveSpring
            this.releasedSlotFiveSpring = undefined
          }
          const tip = this.slots[ORDINARY_ENEMY_SLOTS]
          const firework = tip === FireworkSlot || (tip === undefined && this.retiredSlotFiveFirework)
            ? this.castleActors?.rearmSlotFiveFirework(this.retiredSlotFiveFirework) : undefined
          if (firework) {
            this.slots[ORDINARY_ENEMY_SLOTS] = FireworkSlot
            this.retiredSlotFiveFirework = undefined
          }
          const flag = this.castleFlagAt(ORDINARY_ENEMY_SLOTS)
          const position: RearmedSlotPosition | undefined = tip instanceof Jumpspring || tip instanceof Vine ? { x: tip.x, y: tip.y, live: true }
            : firework ?? (typeof tip === 'object' && 'x' in tip && 'y' in tip ? tip
              : flag?.x !== undefined ? { x: flag.x, y: flag.y ?? 0x90, live: true }
              : this.retiredEnemyMotion[ORDINARY_ENEMY_SLOTS])
          const koopa = tip instanceof NormalEnemy ? tip.retainedSlotKoopa : undefined
          if (koopa) this.slots[ORDINARY_ENEMY_SLOTS] = undefined
          this.rearmStreamPowerUp?.(areaPlayer?.isBig ?? false, position, koopa)
          this.queueSquareTwoCue?.(Sfx_GrowPowerUp)
          continue
        }
        if (record.kind === 'enemy' && record.id === Lakitu) {
          this.spawnLakitu(slot, record.x, record.y + 8, 3)
          continue
        }
        if (record.kind === 'enemy' && record.id === DummyEnemy) {
          this.slots[slot] = NormalEnemy.fromRetainedMotion(DummyEnemy, record.x, (record.y + 8) & 0xff,
            this.normalWalkingSpeed, this.retiredEnemyMotion[slot])
          continue
        }
        if (record.kind === 'enemy' && (record.id === 0x19 || record.id === 0x1a)) {
          this.slots[slot] = new NoRunEnemy(record.id, record.x, record.y)
          continue
        }
        if (record.kind === 'enemy' && record.id === RightMovingPlatform) {
          this.slots[slot] = new RightwardPlatform(record.x, record.y, this.largePlatformBoxControl, this.retiredEnemyMotion[slot])
          continue
        }
        if (record.kind === 'enemy' && record.id === DropPlatform) {
          this.slots[slot] = new DroppingPlatform(record.x, record.y, this.largePlatformBoxControl, this.retiredEnemyMotion[slot])
          continue
        }
        if (record.kind === 'enemy' && record.id === BalancePlatform) {
          const pending = this.unpairedBalanceLift
          const partner = pending && this.slots[pending.slot] === pending ? pending : undefined
          const lift = new BalanceLift(record.x + (this.secondaryHardMode ? 8 : 0), (record.y - 2) & 0xff, slot, partner,
            this.retiredEnemyMotion[slot])
          this.slots[slot] = lift
          this.unpairedBalanceLift = partner ? undefined : lift
          continue
        }
        if (record.kind === 'enemy' && record.id === Bloober) {
          this.slots[slot] = new BlooberEnemy(record.x, record.y + 8, slot, this.retiredEnemyMotion[slot])
          continue
        }
        if (record.kind === 'enemy' && (record.id === GreyCheepCheep || record.id === RedCheepCheep)) {
          this.slots[slot] = new SwimmingCheepCheepEnemy(record.x, record.y + 8, record.id, slot,
            (this.randomBits[slot] & 0x10) !== 0, this.retiredEnemyMotion[slot])
          continue
        }
        if (record.kind === 'enemy' && (record.id === Spiny || record.id === BBill_CCheep_Frenzy
          || record.id === FlyCheepCheepFrenzy || record.id === Stop_Frenzy)) {
          this.initializeFrenzyRequest(record.id, slot, screenRightX, areaPlayer, record)
          continue
        }
        if (record.kind === 'enemy' && record.id === BulletBill_FrenzyVar) {
          this.spawnBill(slot, record.x, record.y + 8, 'direct')
          continue
        }
        if (record.kind === 'enemy' && record.id === HammerBro) {
          this.slots[slot] = new HammerBroEnemy(record.x, record.y + 8, this.secondaryHardMode,
            this.retiredEnemyMotion[slot], this.hammerBroJumpTimers[slot])
          continue
        }
        if (record.kind === 'enemy' && record.id === Podoboo) {
          this.slots[slot] = new PodobooEnemy(record.x, this.retiredEnemyMotion[slot])
          continue
        }
        if (record.kind === 'enemy' && record.id === RetainerObject) {
          this.slots[slot] = new RetainerEnemy(record.x)
          continue
        }
        if (record.kind === 'enemy' && record.id === BowserFlame) {
          this.fireworkRequested = false
          this.areaFrenzy = undefined
          this.pendingFlame = true
          this.spawnBowserFlame(slot, screenRightX, record)
          continue
        }
        if (record.kind === 'enemy' && (record.id === Bowser || record.id === LongFirebar)) {
          if (record.id === Bowser && this.bowser) continue
          if (duplicateSlot === undefined) throw new Error('Linked enemy admitted without a duplicate slot')
          const linked = record.id === Bowser ? this.createBowser(slot, duplicateSlot, record.x, record.y)
            : this.createLongFirebar(slot, duplicateSlot, record.x, record.y)
          this.latestLinkedEnemy = linked
          this.retiredDuplicatePageX = undefined
          this.retiredDuplicatePageY = undefined
          if (duplicateSlot === ORDINARY_ENEMY_SLOTS && this.specialSlotFlagOverride === 0) {
            this.specialSlotFlagOverride = 0x80 | slot
          }
          this.slots[slot] = this.slots[duplicateSlot] = linked
          continue
        }
        if (record.kind === 'enemy' && record.id >= FirstShortFirebar && record.id <= LastShortFirebar) {
          const bar = new FirebarEnemy(record.id, record.x, record.y, slot)
          const residue = this.retiredEnemyMotion[slot]
          if (residue) bar.spinState = (residue.ySpeed & 0x1f) << 8
          this.slots[slot] = bar
          continue
        }
        if (record.kind === 'enemy' && record.id === WarpZoneObject) {
          this.slots[slot] = WarpZoneObject
          continue
        }
        if (record.kind === 'enemy' && record.id === VerticalMovingPlatform) {
          this.slots[slot] = new OscillatingPlatform(record.x, record.y, this.largePlatformBoxControl, this.retiredEnemyMotion[slot])
          continue
        }
        if (record.kind === 'enemy' && record.id === HorizontalMovingPlatform) {
          this.slots[slot] = new HorizontalPlatform(record.x, record.y, this.largePlatformBoxControl, this.retiredEnemyMotion[slot])
          continue
        }
        if (record.kind === 'enemy' && (record.id === LargeLiftUp || record.id === LargeLiftDown)) {
          this.slots[slot] = new VerticalLift(record.id === LargeLiftUp, record.x, record.y, this.largePlatformBoxControl,
            this.retiredEnemyMotion[slot])
          continue
        }
        if (record.kind === 'enemy' && (record.id === SmallLiftUp || record.id === SmallLiftDown)) {
          this.slots[slot] = new VerticalLift(record.id === SmallLiftUp, record.x, record.y, 4, this.retiredEnemyMotion[slot])
          continue
        }
        if (record.kind === 'enemy' && record.id === RedParatroopa) {
          const troopa = new RedParatroopaEnemy(record.x, record.y)
          const residue = this.retiredEnemyMotion[slot]
          if (residue) troopa.yPositionFraction = residue.yPositionFraction
          this.slots[slot] = troopa
          continue
        }
        if (record.kind === 'enemy' && record.id === GreenParatroopaJump) {
          const troopa = new BouncingParatroopaEnemy(record.x, record.y)
          const residue = this.retiredEnemyMotion[slot]
          if (residue) {
            troopa.xPositionFraction = residue.xPositionFraction
            troopa.yPositionFraction = residue.yPositionFraction
            troopa.ySpeed = residue.ySpeed
            troopa.yMoveForce = residue.yMoveForce
          }
          this.slots[slot] = troopa
          continue
        }
        if (record.kind === 'enemy' && record.id === GreenParatroopaFly) {
          const troopa = new FlyingParatroopaEnemy(record.x, record.y)
          const residue = this.retiredEnemyMotion[slot]
          if (residue) {
            troopa.xPositionFraction = residue.xPositionFraction
            troopa.yPositionFraction = residue.yPositionFraction
          }
          this.slots[slot] = troopa
          continue
        }
        const id = record.id === Goomba && this.primaryHardMode ? BuzzyBeetle : record.id
        if (id !== Goomba && id !== GreenKoopa && id !== RedKoopa && id !== BuzzyBeetle) continue
        if (record.kind === 'enemy') {
          const spawned = new NormalEnemy(id, record.x, record.y + 8, this.normalWalkingSpeed)
          const residue = this.retiredEnemyMotion[slot]
          if (residue) {
            spawned.xPositionFraction = residue.xPositionFraction
            spawned.yPositionFraction = residue.yPositionFraction
          }
          this.slots[slot] = spawned
        } else {
          let count = 0
          for (let i = 0; i < ORDINARY_ENEMY_SLOTS && count < record.count; i++) {
            if (this.slots[i] !== undefined) continue
            this.fireballBoxMasked[i] = 1
            const spawned = new NormalEnemy(id, screenRightX + count * 0x18, record.y + 8, this.normalWalkingSpeed)
            const residue = this.retiredEnemyMotion[i]
            if (residue) {
              spawned.xPositionFraction = residue.xPositionFraction
              spawned.yPositionFraction = residue.yPositionFraction
            }
            this.slots[i] = spawned
            count++
          }
        }
      }
    }
    return platformDisplacement
  }

  private estimateSlotCounts(
    slot: number, screenLeftX: number, evenContactFrame: boolean, canLoadEnemies: boolean,
    counts: EnemyEstimateCounts,
  ): keyof EnemyEstimateCounts | undefined {
    // Only pipe plants and slot-5 vines are retracted post-step; other
    // classes return undefined and are never decremented.
    const charge = (key: keyof EnemyEstimateCounts): keyof EnemyEstimateCounts | undefined => {
      counts[key]++
      return key === 'pipePlant' || key === 'vineSpecial' ? key : undefined
    }
    counts.slots++
    const enemy = this.slots[slot]
    if (enemy === undefined) {
      if (slot === ORDINARY_ENEMY_SLOTS) return charge('emptySpecial')
      return charge(canLoadEnemies ? 'empty' : 'emptyNoLoad')
    }
    if (enemy instanceof BowserEnemy) {
      if (slot !== enemy.frontSlot) return charge('emptyNoLoad')
      if (enemy.frameTimer === 0) counts.bowserJump++
      return charge(enemy.disguise !== undefined ? 'bowserDisguise' : evenContactFrame ? 'bowserEven' : 'bowserOdd')
    }
    if (enemy instanceof OccupiedBowserRear) {
      if (enemy.frameTimer === 0) counts.bowserJump++
      return charge(enemy.disguise !== undefined ? 'bowserDisguise' : evenContactFrame ? 'bowserEven' : 'bowserOdd')
    }
    if (enemy instanceof BowserFlameEnemy) return charge('bowserFlame')
    if (enemy instanceof FirebarEnemy) {
      if (slot === enemy.duplicateSlot) return charge('emptyNoLoad')
      const x = enemy.x - screenLeftX
      if (x < 1 || x > 255) return charge('firebarOffscreen')
      return charge(enemy.id === LongFirebar ? 'firebarLong' : 'firebarShort')
    }
    if (enemy instanceof PipePlant) return charge('pipePlant')
    if (enemy instanceof PodobooEnemy) return charge(enemy.y >= 240 ? 'podobooHigh' : 'podobooLow')
    if (enemy instanceof HammerBroEnemy) {
      const relX = enemy.x - screenLeftX
      if (enemy.defeated) return charge(relX < -7 || relX > 255 ? 'normalDefeatedOffscreen' : 'normalDefeated')
      if (!evenContactFrame && relX >= -7 && relX <= 255 && enemy.y >= 0 && enemy.y < 240) {
        counts.normalPairOdd += this.slots.slice(0, slot).filter(other => other !== undefined
          && !(other instanceof PipePlant) && !(other instanceof LakituEnemy)).length
      }
      return charge('hammerBro')
    }
    if (enemy instanceof BulletBillEnemy) return charge(enemy.fromCannon ? 'bulletBillCannon' : 'bulletBill')
    if (enemy instanceof LakituEnemy) return charge('lakitu')
    if (enemy instanceof SpinyEnemy) return charge('spiny')
    if (enemy instanceof BlooberEnemy || enemy instanceof CheepCheepEnemy) return charge('blooberCheep')
    if (enemy instanceof ParatroopaEnemy) {
      return charge(enemy.x - screenLeftX > 255 ? 'paratroopaOffscreen' : 'paratroopa')
    }
    if (enemy instanceof BalanceLift) {
      if (!enemy.partner || this.slots[enemy.partner.slot] !== enemy.partner) {
        const width = this.largePlatformBoxControl === 5 ? 32 : 48
        return charge(enemy.x < screenLeftX + 256 && enemy.x + width >= screenLeftX ? 'platformOnscreen' : 'platformOffscreen')
      }
      return charge('balanceLift')
    }
    if (enemy instanceof VerticalLift && enemy.boundBoxControl === 4) {
      const x = enemy.x - screenLeftX
      return charge(x >= -7 && x <= 239 ? 'smallLiftOnscreen' : 'smallLiftOffscreen')
    }
    if (enemy instanceof VerticalLift || enemy instanceof OscillatingPlatform
      || enemy instanceof HorizontalPlatform || enemy instanceof DroppingPlatform || enemy instanceof RightwardPlatform) {
      const width = enemy.boundBoxControl === 5 ? 32 : 48
      return charge(enemy.x < screenLeftX + 256 && enemy.x + width >= screenLeftX ? 'platformOnscreen' : 'platformOffscreen')
    }
    if (enemy instanceof Jumpspring) return charge('jumpspring')
    if (enemy instanceof Vine) return charge(slot === ORDINARY_ENEMY_SLOTS ? 'vineSpecial' : 'vine')
    if (enemy instanceof RetainerEnemy) return charge('retainer')
    if (enemy instanceof NoRunEnemy || enemy === WarpZoneObject) return charge('noRun')
    if (enemy === CastleFlagSlot || enemy === FireworkSlot) return charge('castleFlag')
    if (enemy === OrdinaryPowerUpSlot) return charge('ordinaryPowerUp')
    if (enemy instanceof NormalEnemy) {
      const relX = enemy.x - screenLeftX
      const offscreen = relX < -7 || relX > 255
      if (enemy.state === 'defeated') return charge(offscreen ? 'normalDefeatedOffscreen' : 'normalDefeated')
      if (enemy.state === 'sliding') return charge('normalSliding')
      if (enemy.state === 'stunned') return charge('normalStunned')
      if (offscreen) return charge(relX < -16 ? 'normalOffscreenFar' : 'normalOffscreen')
      // Odd frames run EnemiesCollision against each collidable previous slot
      // (plants and Lakitus exit early); even frames run PlayerEnemyCollision.
      counts.normalBase++
      if (!evenContactFrame) {
        counts.normalPairOdd += this.slots.slice(0, slot).filter(other => other !== undefined
          && !(other instanceof PipePlant) && !(other instanceof LakituEnemy)).length
      } else counts.normalPairEven++
      return
    }
    counts.fallback++
    return
  }

  private get normalWalkingSpeed(): number {
    return this.primaryHardMode ? 0x0c : 0x08
  }

  private get hasFrenzyRequest(): boolean {
    return this.fireworkRequested || this.areaFrenzy !== undefined || this.pendingFlame
  }

  private clearFrenzyBuffer(): void {
    this.fireworkRequested = false
    this.areaFrenzy = undefined
    this.pendingFlame = false
  }

  private createLongFirebar(slot: number, duplicateSlot: number, x: number, y: number): FirebarEnemy {
    // DuplicateEnemyObj copies position before InitShortFirebar shifts the pivot; it leaves ID and state alone.
    const rear = this.takeReleasedBowserRear(duplicateSlot, x, y)
    const tail = rear ? undefined : this.takeRetainedNoRunTail(duplicateSlot, x, y) ?? this.unreservedFirebarTails.get(duplicateSlot)
      ?? NormalEnemy.fromRetainedMotion(GreenKoopa, x, y, this.normalWalkingSpeed, this.retiredEnemyMotion[duplicateSlot])
    if (tail) {
      tail.x = x
      tail.y = y
    }
    this.unreservedFirebarTails.delete(duplicateSlot)
    const bar = new FirebarEnemy(LongFirebar, x, y, slot, duplicateSlot, tail)
    const residue = this.retiredEnemyMotion[slot]
    if (residue) bar.spinState = (residue.ySpeed & 0x1f) << 8
    bar.bowserRear = rear
    return bar
  }

  private createBowser(slot: number, duplicateSlot: number, x: number, y: number): BowserEnemy {
    this.bowserFrontSlot = slot
    const bowser = new BowserEnemy(slot, duplicateSlot, x, y, this.bowserHealth, this.retiredEnemyMotion[slot])
    const rear = this.takeReleasedBowserRear(duplicateSlot, x, y)
    if (rear) {
      bowser.halves[1] = rear
      return bowser
    }
    const tail = this.takeRetainedNoRunTail(duplicateSlot, x, y)
    if (tail) {
      tail.scorePopup?.setAwardHandler()
      Object.assign(bowser.halves[1], { retainedNoRunId: tail.id, worldX: x, y, scorePopup: tail.scorePopup })
    }
    return bowser
  }

  private takeReleasedBowserRear(slot: number, x: number, y: number): RedirectedBowserRear | undefined {
    if (this.retainedFallbackId(slot) !== undefined) return
    const rear = this.unreservedBowserRears.get(slot)
    if (!rear?.bowser) return
    this.unreservedBowserRears.delete(slot)
    rear.scorePopup?.setAwardHandler()
    const motion = this.retiredEnemyMotion[slot]
    if (motion) Object.assign(motion, { x, y })
    return { ...rear, bowser: rear.bowser, copiedSlot: slot, defeated: rear.defeated ?? false, worldX: x, x, y }
  }

  private retainedFallbackId(slot: number) {
    const id = this.fallbackFrenzyIds[slot]
    return id === FlyCheepCheepFrenzy || id === BowserFlame || id === Fireworks || id === BBill_CCheep_Frenzy
      ? id : undefined
  }

  private takeRetainedNoRunTail(slot: number, x: number, y: number): NoRunEnemy | undefined {
    const id = this.retainedFallbackId(slot)
    if (id !== undefined) {
      this.fallbackFrenzyIds[slot] = undefined
      // A reserved $14 doesn't run the fish handler. Its CheckpointEnemyID mask still gates the saved box.
      const tail = new NoRunEnemy(id, x, y)
      this.inheritReleasedDuplicateScore(slot, tail)
      return tail
    }
    const tail = this.inactiveFrenzySlots.get(slot)
    if (tail) {
      tail.x = x
      tail.y = y
      this.inactiveFrenzySlots.delete(slot)
    }
    return tail
  }

  private releaseBowserRear(slot: number, rear: BowserDuplicateContact): void {
    const duplicate = this.sharedDuplicate
    if (duplicate?.slot === slot) {
      this.retiredDuplicatePageX = duplicate.pageX & ~0xff
      this.retiredDuplicatePageY = duplicate.pageY
    }
    // ChkBowserF clears the flag, not the slot's ID, motion, timers, or popup.
    this.slots[slot] = undefined
    if (slot === ORDINARY_ENEMY_SLOTS) this.specialSlotFlagOverride = this.externalSpecialSlotActive ? 0 : undefined
    if (!rear.retainedNoRunId) {
      this.unreservedBowserRears.set(slot, rear)
      return
    }
    const stopped = new NoRunEnemy(rear.retainedNoRunId, rear.worldX ?? 0, rear.y)
    stopped.scorePopup = rear.scorePopup
    stopped.scorePopup?.setAwardHandler(this.creditPoints)
    this.inactiveFrenzySlots.set(slot, stopped)
  }

  private stepSmallLift(
    lift: VerticalLift, screenLeftX: number, frozen: boolean, player?: MarioPlayer, oamOffset?: number, linked = false,
  ): void {
    const x = this.projectEnemyX(lift.x, screenLeftX)
    const secondY = (lift.y + 0x80) & 0xff
    let riderOffset: number | undefined
    // The packed X mask rejects the box at -8 on the left and at 240 on the right.
    if (!frozen && player && x >= -7 && x <= 239) {
      const left = Math.max(lift.x, screenLeftX)
      const right = Math.min(lift.x + 24, screenLeftX + 255)
      const contactAt = (y: number) => y < 0x20 ? 'miss'
        : player.checkPlatformContact({ left, right, top: y, bottom: y + 6 })
      const first = contactAt(lift.y)
      if (first === 'landing') riderOffset = 0
      else if (first === 'miss' && contactAt(secondY) === 'landing') riderOffset = 0x80
    }
    for (const [index, y] of [lift.y, secondY].entries()) {
      const base = oamOffset === undefined ? undefined : oamOffset + 12 * index
      const deck = x > -16 && x < 256 && y >= 0x20 && y < 240
        ? this.stagePlatformDeck(x, y, 3, base) : undefined
      if (linked && base !== undefined) {
        for (let offset = 0; offset < 12; offset += 4) this.stagedLinkedTileOwners.set(base + offset, deck)
      }
    }
    if (!frozen) {
      lift.move()
      if (player && riderOffset !== undefined) player.landOnPlatform((lift.y + riderOffset) & 0xff)
    }
  }

  private landsOnPlatform(
    platform: { x: number; y: number }, player: MarioPlayer, screenLeftX: number, platformTiles: 4 | 6,
  ): boolean {
    const right = platform.x + platformTiles * 8
    return platform.y >= 0 && platform.y < 0x100 && platform.x < screenLeftX + 256 && right >= screenLeftX
      && player.checkPlatformContact({
        left: Math.max(platform.x, screenLeftX), right: Math.min(right, screenLeftX + 255),
        top: platform.y, bottom: platform.y + 0x0d,
      }) === 'landing'
  }

  private drawPlatform(
    platform: { x: number; y: number }, screenLeftX: number, platformTiles: 4 | 6, hiddenBeforeMove: boolean,
    oamOffset: number | undefined, linked: boolean,
  ): void {
    const x = this.projectEnemyX(platform.x, screenLeftX)
    const deck = !hiddenBeforeMove && platform.y >= 0 && platform.y < 240 && x > -(platformTiles - 1) * 8 && x < 256
      ? this.stagePlatformDeck(x, platform.y, platformTiles, oamOffset) : undefined
    if (linked && oamOffset !== undefined) this.writeLinkedBank(oamOffset, deck, platformTiles)
  }

  private stagePlatformDeck(x: number, y: number, platformTiles: 3 | 4 | 6, oamOffset?: number): EnemySprite {
    const sprite: EnemySprite = { x, y, flipH: false, platformTiles }
    if (oamOffset !== undefined) this.spriteBaseOffsets.set(sprite, oamOffset)
    this.output.push(sprite)
    return sprite
  }

  private moveBalancePair(driver: BalanceLift, screenLeftX: number, player?: MarioPlayer): void {
    const partner = driver.partner
    if (!partner || this.slots[partner.slot] !== partner) return
    const tiles = this.largePlatformBoxControl === 5 ? 4 : 6
    let rider: BalanceLift | undefined
    if (player) {
      // LargePlatformCollision runs before a higher-slot partner updates its bounding box for this frame.
      const savedPartnerBox = partner.slot > driver.slot ? this.savedFireballBoxes[partner.slot] : undefined
      const partnerLanded = savedPartnerBox !== undefined
        ? (savedPartnerBox !== MASKED_ENEMY_BOX && partner.y >= 0 && partner.y < 0x100
          && player.checkPlatformContact({
            left: savedPartnerBox.left + screenLeftX, right: savedPartnerBox.right + screenLeftX,
            top: savedPartnerBox.top, bottom: savedPartnerBox.bottom,
          }) === 'landing')
        : this.landsOnPlatform(partner, player, screenLeftX, tiles)
      if (partnerLanded) rider = partner
      if (this.landsOnPlatform(driver, player, screenLeftX, tiles)) rider = driver
      if (rider) player.state = PlayerState.Grounded
    }

    if (driver.falling) {
      imposeGravity(driver, 0x20, 3)
      imposeGravity(partner, 0x20, 3)
    } else {
      const upper = (driver.y & 0xff) <= 0x2d ? driver : (partner.y & 0xff) <= 0x2d ? partner : undefined
      if (upper) {
        if (player && rider && rider !== upper) {
          driver.falling = true
          driver.scorePopup = new FloatingScore(player.x - screenLeftX, player.y, 6)
        } else {
          upper.y = (upper.y & ~0xff) | 0x2f
        }
        driver.stop()
        partner.stop()
        return
      }

      const oldY = driver.y
      const force = driver.yMoveForce + 5
      const nextSpeed = driver.ySpeed + (force >> 8)
      if (!rider && nextSpeed === 0 && (force & 0xff) < 0x0b) {
        driver.stop()
        partner.stop()
      } else {
        const up = rider ? rider === partner : nextSpeed >= 0
        imposeGravity(driver, 5, 3, up ? 0x0a : 0)
      }
      // The opposite platform receives the difference in low Y only.
      partner.y = (partner.y & ~0xff) | ((partner.y + oldY - driver.y) & 0xff)
      if ((driver.ySpeed !== 0 || driver.yMoveForce !== 0) && (this.vramBuffer1?.offset ?? 0) < 0x20) {
        this.queuePlatformRope(driver, driver.ySpeed >= 0)
        this.queuePlatformRope(partner, driver.ySpeed < 0)
        this.vramBuffer1?.addTilePairWrites()
      }
    }
    if (rider && player && rider.y >= 0 && rider.y < 0x100) player.landOnPlatform(rider.y)
  }

  private queuePlatformRope(platform: BalanceLift, extend: boolean): void {
    const x = platform.x + (this.secondaryHardMode ? 8 : 24)
    const y = (platform.y + (extend ? 0 : 8)) & 0xff
    let address = 0x2000 | ((x & 0x100) << 2) | ((y >> 3) << 5) | ((x & 0xf0) >> 3)
    if ((platform.y & 0xff) >= 0xe8) address &= ~0x40
    this.pendingRopeWrites.push(address >> 8, address & 0xff, 2, extend ? 0xa2 : 0x24, extend ? 0xa3 : 0x24)
  }

  private nextFlameDelay(): number {
    const delay = bowserFlameTimers[this.flameTimerIndex]
    this.flameTimerIndex = (this.flameTimerIndex + 1) & 7
    return delay - (this.secondaryHardMode ? 0x10 : 0)
  }

  private initializeFrenzyRequest(
    id: number, slot: number, screenRightX: number, player?: MarioPlayer, record?: { x: number; y: number },
  ): void {
    if (slot === ORDINARY_ENEMY_SLOTS) this.replaceReleasedExternalSlot()
    this.fallbackFrenzyIds[slot] = undefined
    if (slot === ORDINARY_ENEMY_SLOTS) {
      this.retiredSlotFiveFirework = undefined
      this.releasedSlotFiveSpring = undefined
    }
    this.fireworkRequested = false
    this.pendingFlame = false
    const residue = this.retiredEnemyMotion[slot]
    const scratch = record ?? this.streamPositions[slot]
    const x = scratch?.x ?? residue?.x
    const y = scratch?.y ?? residue?.y
    const spinyRecord = id === Spiny ? record : undefined
    this.areaFrenzy = spinyRecord ? Spiny : id === FlyCheepCheepFrenzy || id === BBill_CCheep_Frenzy ? id : undefined
    if (spinyRecord) {
      // The explicit flag is already set when the initializer searches for a respawn slot.
      this.slots[slot] = SpinyEnemy.fromRecord(spinyRecord.x, spinyRecord.y, this.retiredEnemyMotion[slot])
    }
    if (id === Stop_Frenzy) {
      for (const enemy of this.slots) {
        if (enemy instanceof LakituEnemy) enemy.retreating = true
      }
      // EndFrenzy clears the flag, but the new ID still selects the alternate score pair.
      let stopped = this.inactiveFrenzySlots.get(slot)
      if (stopped?.id !== Stop_Frenzy) {
        const duplicate = record ? undefined : this.sharedDuplicate
        const stopX = scratch?.x ?? (duplicate?.slot === slot ? duplicate.pageX : x ?? 0)
        const stopY = duplicate?.slot === slot ? duplicate.pageY | ((y ?? 0) & 0xff) : y ?? -0x100
        stopped = new NoRunEnemy(Stop_Frenzy, stopX, stopY)
        this.inheritReleasedDuplicateScore(slot, stopped)
        this.inactiveFrenzySlots.set(slot, stopped)
      } else if (record) {
        stopped.x = record.x
        stopped.y = record.y
      }
      if (slot === ORDINARY_ENEMY_SLOTS && !stopped.scorePopup) {
        stopped.scorePopup = this.takeSlotFivePickupScore?.()
        stopped.scorePopup?.setAwardHandler(this.creditPoints)
      }
      return
    }
    this.spawnAreaFrenzy(slot, screenRightX, player)
    // The queue and StrID set the active flag before dispatching the initializer.
    if (id === BBill_CCheep_Frenzy && this.slots[slot] === undefined) {
      const reservation = new NoRunEnemy(id, x ?? 0, y ?? -0x100)
      if (slot === ORDINARY_ENEMY_SLOTS) {
        reservation.scorePopup = this.takeSlotFivePickupScore?.()
        reservation.scorePopup?.setAwardHandler(this.creditPoints)
      }
      this.slots[slot] = reservation
    } else if (id === FlyCheepCheepFrenzy && this.slots[slot] === undefined) {
      this.slots[slot] = FlyingCheepCheepEnemy.fromRejectedRequest({ ...this.retiredEnemyMotion[slot], x, y })
    }
  }

  private loadQueuedFrenzy(slot: number, screenRightX: number, player?: MarioPlayer): boolean {
    const id = this.queuedAreaFrenzy
    if (id === undefined) return false
    this.queuedAreaFrenzy = undefined
    if (slot < ORDINARY_ENEMY_SLOTS && id < BowserFlame) this.fireballBoxMasked[slot] = 1
    this.initializeFrenzyRequest(id, slot, screenRightX, player)
    return true
  }

  private tryInitializeFirework(slot: number): boolean {
    if (this.frenzyTimer !== 0) return false
    const burst = this.castleActors?.initializeFirework(slot)
    if (!burst) return false
    this.slots[slot] = FireworkSlot
    if (slot === ORDINARY_ENEMY_SLOTS) {
      this.retiredSlotFiveFirework = undefined
      this.retainInactiveSlotFivePickupScore(Fireworks, burst)
    }
    this.frenzyTimer = FIREWORKS_INTERVAL
    return true
  }

  private retainInactiveSlotFivePickupScore(id: typeof Fireworks | typeof BBill_CCheep_Frenzy, position?: { x: number; y: number }): void {
    const popup = this.takeSlotFivePickupScore?.()
    if (!popup) return
    const slot = ORDINARY_ENEMY_SLOTS
    let scoreOwner = this.inactiveFrenzySlots.get(slot)
    if (!scoreOwner || position || (id === BBill_CCheep_Frenzy && scoreOwner.id !== id)) {
      const duplicate = position ? undefined : this.sharedDuplicate
      const saved = position ?? this.streamPositions[slot] ?? this.retiredEnemyMotion[slot]
      const x = saved?.x ?? (duplicate?.slot === slot ? duplicate.pageX : 0)
      const y = duplicate?.slot === slot ? duplicate.pageY | ((saved?.y ?? 0) & 0xff) : saved?.y ?? -0x100
      scoreOwner = new NoRunEnemy(id, x, y)
      this.inactiveFrenzySlots.set(slot, scoreOwner)
    }
    popup.setAwardHandler(this.creditPoints)
    scoreOwner.scorePopup = popup
  }

  private spawnFrenzyFallback(slot: number, screenRightX: number, player?: MarioPlayer): void {
    if (this.fireworkRequested && this.castleFlagSlot === undefined) this.fireworkRequested = false
    if (slot === ORDINARY_ENEMY_SLOTS && this.hasFrenzyRequest) {
      this.releasedSlotFiveSpring = undefined
      this.replaceReleasedExternalSlot()
    }
    if (this.fireworkRequested) {
      const launched = this.tryInitializeFirework(slot)
      this.fallbackFrenzyIds[slot] = launched ? undefined : Fireworks
      if (!launched && slot === ORDINARY_ENEMY_SLOTS) this.retainInactiveSlotFivePickupScore(Fireworks)
      return
    }
    if (slot === ORDINARY_ENEMY_SLOTS && (this.pendingFlame || this.areaFrenzy !== undefined)) {
      this.retiredSlotFiveFirework = undefined
    }
    if (this.pendingFlame) {
      this.spawnBowserFlame(slot, screenRightX)
      this.fallbackFrenzyIds[slot] = this.slots[slot] === undefined ? BowserFlame : undefined
    } else if (this.areaFrenzy !== undefined) {
      const id = this.areaFrenzy
      if (id < BowserFlame) {
        const position = this.streamPositions[slot]
        const y = position?.y ?? this.retiredEnemyMotion[slot]?.y ?? -0x100
        this.streamPositions[slot] = { ...position, y: checkpointEnemyY(y) }
        if (slot < ORDINARY_ENEMY_SLOTS) this.fireballBoxMasked[slot] = 1
      }
      this.spawnAreaFrenzy(slot, screenRightX, player)
      // StrFre writes the ID even if the initializer never sets the flag.
      this.fallbackFrenzyIds[slot] = this.slots[slot] === undefined ? id : undefined
      if (slot === ORDINARY_ENEMY_SLOTS && this.slots[slot] === undefined && id === BBill_CCheep_Frenzy) {
        this.retainInactiveSlotFivePickupScore(id)
      }
    } else if (this.vineHistory && this.vineHistory.tailSlot === undefined) {
      this.fallbackFrenzyIds[slot] = undefined
      if (slot === ORDINARY_ENEMY_SLOTS) {
        // JumpEngine leaves Y=$60: Setup_Vine reads $d6, $ef and cleared $0137.
        this.spawnVine(((this.secondFireballY?.() ?? 0) & 0xff) * 0x100 + this.enemyGraphicsScratch, 0)
      } else {
        this.vineHistory.tailSlot = slot
        this.slots[slot] = this.vineHistory
      }
      this.queueSquareTwoCue?.(Sfx_GrowVine)
    }
  }

  private spawnAreaFrenzy(slot: number, screenRightX: number, player?: MarioPlayer): void {
    if (this.frenzyTimer !== 0) return
    if (this.areaFrenzy === Spiny) {
      if (slot >= ORDINARY_ENEMY_SLOTS) return
      this.frenzyTimer = 0x80
      let highestFreeSlot = -1
      for (let i = ORDINARY_ENEMY_SLOTS - 1; i >= 0; i--) {
        const lakitu = this.slots[i]
        if (lakitu === undefined && highestFreeSlot === -1) highestFreeSlot = i
        if (lakitu instanceof LakituEnemy) {
          if (player && (player.y & 0xff) >= 0x2c && !lakitu.defeated && !lakitu.retreating) {
            const reserved = this.slots[slot]
            const fractions = reserved instanceof SpinyEnemy ? reserved : this.retiredEnemyMotion[slot]
            const egg = new SpinyEnemy(lakitu.x, (lakitu.y - 8) & 0xff)
            egg.xPositionFraction = fractions?.xPositionFraction ?? 0
            egg.yPositionFraction = fractions?.yPositionFraction ?? 0
            this.slots[slot] = egg
          }
          return
        }
      }
      if (++this.lakituReappearCount >= 7 && highestFreeSlot !== -1) {
        // PutAtRightExtent falls through to FinishFlame and replaces box 3 with box 8.
        this.spawnLakitu(highestFreeSlot, screenRightX + 0x20, 0x20, 8)
      }
    } else if (this.areaFrenzy === BBill_CCheep_Frenzy) {
      if (this.areaType !== AreaType.Water) this.spawnFrenzyBill(slot, screenRightX)
      else if (slot < 3) {
        const seed = this.randomBits[slot]
        const red = ((Number(seed >= 0xaa) + Number(this.worldNumber !== World2)) & 1) !== 0
        this.slots[slot] = new SwimmingCheepCheepEnemy(screenRightX + 0x20, this.nextFrenzyHeight(slot),
          red ? RedCheepCheep : GreyCheepCheep, slot, (seed & 0x10) !== 0)
        this.frenzyTimer = 0x20
      }
    } else if (this.areaFrenzy === FlyCheepCheepFrenzy) {
      const nextSeed = this.randomBits[slot + 1] & 3
      this.frenzyTimer = flyingFishDelays[nextSeed]
      if (!player || slot >= (this.secondaryHardMode ? 4 : 3)) {
        // SmallBBox has already run, even when the slot never becomes active.
        this.retiredEnemyMotion[slot] = {
          x: 0, y: -0x100, xSpeed: 0, xPositionFraction: 0, yPositionFraction: 0,
          ...this.retiredEnemyMotion[slot],
          ySpeed: 0, yMoveForce: 0, movingDirection: Left_Dir, boundBoxControl: 9,
        }
        return
      }

      const playerSpeed = player.xSpeed & 0xff
      const speedIndex = (this.randomBits[slot] & 3) + (playerSpeed === 0 ? 0 : playerSpeed < 0x19 ? 4 : 8)
      const positionIndex = playerSpeed === 0 && nextSeed !== 0 ? this.randomBits[slot + 2] & 0x0f : speedIndex
      const sign = (positionIndex & 2) !== 0 ? 1 : -1
      const x = player.x + sign * flyingFishOffsets[positionIndex]
      const xSpeed = (playerSpeed === 0 ? -sign : 1) * flyingFishSpeeds[speedIndex]
      this.slots[slot] = new FlyingCheepCheepEnemy(x, xSpeed, this.retiredEnemyMotion[slot])
    }
  }

  private spawnLakitu(slot: number, x: number, y: number, boundBoxControl: 3 | 8): void {
    this.lakituReappearCount = 0
    const lakitu = new LakituEnemy(x, y, boundBoxControl)
    const residue = this.retiredEnemyMotion[slot]
    // Only the respawn reaches FinishFlame, which clears the horizontal fraction.
    if (boundBoxControl === 3) lakitu.xPositionFraction = residue?.xPositionFraction ?? 0
    lakitu.yPositionFraction = residue?.yPositionFraction ?? 0
    this.slots[slot] = lakitu
  }

  private spawnFrenzyBill(slot: number, screenRightX: number): void {
    if (this.frenzyTimer !== 0 || this.slots.some((enemy, slot) =>
      slot < ORDINARY_ENEMY_SLOTS && enemy instanceof BulletBillEnemy && !enemy.fromCannon)) return
    this.spawnBill(slot, screenRightX + 0x20, this.nextFrenzyHeight(slot), 'frenzy')
    this.frenzyTimer = 0x20
    this.queueSquareTwoCue?.(Sfx_Blast)
  }

  private spawnBill(slot: number, x: number, y: number, kind: 'cannon' | 'direct' | 'frenzy'): void {
    const bill = new BulletBillEnemy(x, y, kind === 'cannon')
    if (slot === ORDINARY_ENEMY_SLOTS && kind === 'frenzy') {
      bill.scorePopup = this.takeSlotFivePickupScore?.()
      bill.scorePopup?.setAwardHandler(this.creditPoints)
    }
    const residue = this.retiredEnemyMotion[slot]
    if (kind === 'cannon') bill.movingDirection = residue?.movingDirection ?? 0
    if (residue) {
      bill.xSpeed = residue.xSpeed
      bill.ySpeed = residue.ySpeed
      bill.yMoveForce = residue.yMoveForce
      if (kind !== 'frenzy') {
        bill.xPositionFraction = residue.xPositionFraction
        bill.yPositionFraction = residue.yPositionFraction
      }
    }
    this.slots[slot] = bill
  }

  private nextFrenzyHeight(slot: number): number {
    if (this.frenzyHeightMask === 0xff) this.frenzyHeightMask = 0
    let index = this.randomBits[slot] & 7
    while ((this.frenzyHeightMask & (1 << index)) !== 0) index = (index + 1) & 7
    this.frenzyHeightMask |= 1 << index
    return frenzyHeights[index] + 8
  }

  private spawnHammer(enemySlot: number, owner: HammerOwner): boolean {
    return this.miscObjects?.spawnHammer(() => this.readHammerOwner(enemySlot, owner), this.randomBits[1], slot =>
      this.slots[slot] !== undefined || (slot === ORDINARY_ENEMY_SLOTS && this.externalSpecialSlotActive)) ?? false
  }

  private replaceReleasedExternalSlot(): void {
    if (this.specialSlotFlagOverride !== 0) return
    this.onSpecialSlotClaim?.(true)
    this.specialSlotFlagOverride = undefined
  }

  private readHammerOwner(slot: number, original: HammerOwner): HammerOwner {
    const owner = this.slots[slot]
    const residue = this.retiredEnemyMotion[slot]
    const movingDirection = residue?.movingDirection ?? original.movingDirection
    if (owner instanceof BowserEnemy && owner.frontSlot !== slot) {
      const rear = owner.halves[1]
      return { x: rear.worldX ?? owner.originX, y: rear.worldX === undefined ? owner.y : rear.y, movingDirection }
    }
    if (owner instanceof FirebarEnemy && owner.duplicateSlot === slot) {
      const rear = owner.bowserRear ?? owner.tail
      const tailKoopa = rear instanceof NormalEnemy ? rear.retainedSlotKoopa : undefined
      if (rear) return { x: rear.x, y: rear.y, movingDirection: tailKoopa?.movingDirection ?? movingDirection }
    }
    if (typeof owner === 'object' && 'x' in owner && 'y' in owner) {
      if ('movingDirection' in owner) return owner
      if (owner instanceof NormalEnemy) {
        const direction = owner.retainedSlotKoopa?.movingDirection ?? (owner.xSpeed < 0 ? Left_Dir : Right_Dir)
        return { x: owner.x, y: owner.y, movingDirection: direction }
      }
      return { x: owner.x, y: owner.y, movingDirection }
    }
    const position = (slot === ORDINARY_ENEMY_SLOTS ? this.externalSpecialSlotPosition?.() : undefined)
      ?? this.inactiveFrenzySlots.get(slot) ?? this.streamPositions[slot]
    return { x: position?.x ?? residue?.x ?? original.x, y: position?.y ?? residue?.y ?? original.y, movingDirection }
  }

  private moveBowserBody(bowser: BowserEnemy, body: BowserBody, slot: number, phase: number, playerX?: number): void {
    const random = this.randomBits[slot]
    bowser.patrol(phase, random, playerX, body)
    if (body.frameTimer === 1) {
      body.y = (body.y & ~0xff) | ((body.y - 1) & 0xff)
      body.ySpeed = -2
      body.yMoveForce = 0
    } else if (body.frameTimer === 0) {
      imposeGravity(body, 0x0f, 2)
      if (this.worldNumber >= World6 && (phase & 3) === 0) this.spawnHammer(slot, body)
      if ((body.y & 0xff) >= 0x80) body.frameTimer = bowserPatrolRanges[random & 3]
    }
  }

  private updateBowserBreath(bowser: BowserEnemy): void {
    this.clearFrenzyBuffer()
    bowser.flameRequested = false
    if (bowser.fireBreathTimer !== 0 || (this.worldNumber >= World6 && this.worldNumber !== World8)) return
    bowser.bodyControls ^= 0x80
    if ((bowser.bodyControls & 0x80) !== 0) {
      bowser.fireBreathTimer = 0x20
    } else {
      bowser.fireBreathTimer = this.nextFlameDelay()
      bowser.flameRequested = true
      this.pendingFlame = true
    }
  }

  private flameMouthPosition(spawnSlot: number): { x: number; y: number } | undefined {
    const slot = this.bowserFrontSlot
    // The initializer has already written the flame ID into its own slot.
    if (slot === undefined || slot === spawnSlot) return
    const target = this.bowserIdAtSlot(slot)
    if (target instanceof BowserEnemy || target instanceof OccupiedBowserRear) return target
    if (!target) return
    const residue = this.retiredEnemyMotion[slot]
    if (!residue) return
    const scratch = this.streamPositions[slot]
    return { x: scratch?.x ?? residue.x, y: scratch?.y ?? residue.y }
  }

  private spawnBowserFlame(slot: number, screenRightX: number, record?: { x: number; y: number }): void {
    // SFlmX subtracts one pixel plus $40 or $60 of a pixel each tick.
    const travelXSpeed = this.secondaryHardMode ? -0x16 : -0x14
    const residue = this.retiredEnemyMotion[slot]
    if (this.frenzyTimer !== 0) {
      if (record) {
        // The target selector aliases the slot's vertical fraction byte.
        const targetIndex = residue?.yPositionFraction ?? 0
        const flame = new BowserFlameEnemy(record.x, record.y, bowserFlameHeights[targetIndex], residue?.yMoveForce ?? 0,
          travelXSpeed, residue, targetIndex, residue?.boundBoxControl ?? 0)
        flame.xPositionFraction = residue?.xPositionFraction ?? 0
        this.slots[slot] = flame
      }
      return
    }
    this.noiseCue = Sfx_BowserFlame
    const targetIndex = this.randomBits[slot] & 3
    const targetY = bowserFlameHeights[targetIndex]
    const mouth = this.flameMouthPosition(slot)
    if (mouth) {
      // SpawnFromMouth subtracts from the low X byte and copies Bowser's page unchanged.
      const x = (mouth.x & ~0xff) | ((mouth.x - 0x0e) & 0xff)
      const y = (mouth.y + 8) & 0xff
      this.slots[slot] = new BowserFlameEnemy(x, y, targetY, targetY < y ? 0xff : 1, travelXSpeed, residue, targetIndex)
      this.pendingFlame = false
    } else {
      this.frenzyTimer = this.nextFlameDelay() + 0x20
      this.slots[slot] = new BowserFlameEnemy(screenRightX + 0x20, targetY, targetY, 0, travelXSpeed, residue, targetIndex)
    }
  }

  private hitBowser(bowser: BowserEnemy, struck: ScoreRecipient): void {
    // The scan checks the struck slot's state; a link resolves by ID alone.
    bowser.hitPoints = (bowser.hitPoints - 1) & 0xff
    if (bowser.hitPoints !== 0) return
    const identity = bowserIdentities[this.worldNumber]
    if (identity !== Bowser) bowser.disguise = identity
    bowser.defeated = true
    bowser.xSpeed = 0
    bowser.yMoveForce = 0
    bowser.ySpeed = -2
    bowser.flameRequested = false
    this.queueBowserDefeatScore(struck)
  }

  private hitFirebarDuplicate(
    bar: FirebarEnemy, struck: NormalEnemy | NoRunEnemy | RedirectedBowserRear, slot: number, screenLeftX: number, playerX: number,
  ): void {
    this.projectEnemyX(struck.x, screenLeftX)
    const previousScore = struck.scorePopup
    if (this.hitBowserAtLink(bar.frontSlot, struck)) {
      if ((struck instanceof NormalEnemy || struck instanceof NoRunEnemy) && struck.scorePopup !== previousScore) {
        struck.scorePopup?.setAwardHandler(this.creditPoints)
      }
    } else if (struck instanceof NormalEnemy) {
      struck.screenX = this.enemyRelativeX
      this.defeatAndAward(struck, playerX, struck.screenX, this.areaType === AreaType.Water)
    } else if (!(struck instanceof NoRunEnemy)) {
      this.hitCopiedBowserRear(struck.bowser, struck, slot)
    }
  }

  private bowserIdAtSlot(slot: number): BowserEnemy | BowserDuplicateContact | undefined {
    const target = this.slots[slot]
    if (target instanceof BowserEnemy) {
      if (target.frontSlot === slot) return target.disguise === undefined ? target : undefined
      const rear = target.halves[1]
      return rear.copiedSlot === slot && rear.disguise === undefined ? rear : undefined
    }
    const rear = target instanceof OccupiedBowserRear ? target
      : target instanceof FirebarEnemy && target.duplicateSlot === slot ? target.bowserRear
      : target === undefined && this.retainedFallbackId(slot) === undefined ? this.unreservedBowserRears.get(slot) : undefined
    return rear?.bowser && rear.disguise === undefined ? rear : undefined
  }

  private hitBowserAtLink(slot: number, struck: ScoreRecipient): boolean {
    // The link names a physical ID byte, not a second flag to follow.
    const target = this.bowserIdAtSlot(slot)
    if (target instanceof BowserEnemy) this.hitBowser(target, struck)
    else if (target?.bowser) this.hitCopiedBowserRear(target.bowser, target, slot, struck)
    else return false
    return true
  }

  private hitLinkedBowser(owner: BowserEnemy, rear: BowserDuplicateContact, slot: number): void {
    if (!this.hitBowserAtLink(owner.frontSlot, rear) && !rear.retainedNoRunId) this.hitCopiedBowserRear(owner, rear, slot)
  }

  private hitCopiedBowserRear(
    bowser: BowserEnemy, rear: BowserDuplicateContact, slot: number, struck: ScoreRecipient = rear,
  ): void {
    bowser.hitPoints = (bowser.hitPoints - 1) & 0xff
    if (bowser.hitPoints !== 0) return
    // Resolving the flag did not redirect the hit to the original Bowser slot.
    rear.defeated = true
    const identity = bowserIdentities[this.worldNumber]
    rear.disguise = identity === Bowser ? undefined : identity
    const motion = rear instanceof OccupiedBowserRear ? rear : this.retiredEnemyMotion[slot]
    if (motion) {
      motion.xSpeed = 0
      motion.ySpeed = -2
      motion.yMoveForce = 0
    }
    this.queueBowserDefeatScore(struck)
  }

  private queueBowserDefeatScore(struck: ScoreRecipient): void {
    this.clearFrenzyBuffer()
    struck.scorePopup = new FloatingScore(this.enemyRelativeX, struck.y, 9)
    this.queueSquareOneCue?.(Sfx_EnemySmack)
    this.queueSquareTwoCue?.(Sfx_BowserFall)
  }

  private processBowserPair(
    bowser: BowserEnemy, screenLeftX: number, player?: MarioPlayer, spriteOffsets?: Uint8Array,
    extra?: { slot: number; body: OccupiedBowserRear },
  ): void {
    const body = extra?.body ?? bowser
    const front = extra?.slot ?? bowser.frontSlot
    this.processBowserHalf(bowser, body, 0, front, body, extra?.body ?? bowser.halves[0],
      screenLeftX, bowser.bridgeFalling, player, spriteOffsets?.[front])
    const falling = bowser.bridgeFalling && this.slots[front] === body
    const duplicate = this.sharedDuplicate
    const rear = duplicate?.slot ?? bowser.rearSlot
    this.fallbackFrenzyIds[rear] = undefined
    // The destination can also be the current body. Compute the copy before changing it.
    const position = bowser.rearPosition(duplicate?.pageX, duplicate?.pageY, body)
    const reservation = this.slots[rear]
    const releasedSpring = rear === ORDINARY_ENEMY_SLOTS && reservation === undefined ? this.releasedSlotFiveSpring : undefined
    if (rear === ORDINARY_ENEMY_SLOTS) {
      this.releasedSlotFiveSpring = undefined
      this.retiredSlotFiveFirework = undefined
    }
    const liveFirework = reservation === FireworkSlot
    const flagPopup = rear === ORDINARY_ENEMY_SLOTS && reservation === CastleFlagSlot ? this.slotFiveCastleFlagScore.scorePopup : undefined
    const ordinaryCastleActor = rear < ORDINARY_ENEMY_SLOTS && (reservation === CastleFlagSlot || liveFirework)
    const specialTakeover = rear === ORDINARY_ENEMY_SLOTS
      && (releasedSpring !== undefined || liveFirework || reservation instanceof NormalEnemy || reservation instanceof Jumpspring
        || reservation instanceof Vine || reservation === CastleFlagSlot
        || reservation instanceof BulletBillEnemy || reservation instanceof BowserFlameEnemy
        || reservation instanceof FlyingCheepCheepEnemy
        || reservation instanceof NoRunEnemy
        || this.specialSlotOccupied?.() === true)
    const specialFlag = releasedSpring ? 0 : this.specialSlotFlagOverride
    const poleMotion = specialTakeover ? this.externalSpecialSlotPosition?.()?.motion : undefined
    const keepSpringMotion = releasedSpring !== undefined || reservation instanceof Jumpspring
    const plainSpecialTakeover = specialTakeover && specialFlag !== 0 && (specialFlag === undefined || (specialFlag & 0x80) === 0)
    const fireworkMotion = liveFirework && (ordinaryCastleActor || plainSpecialTakeover)
      ? this.castleActors?.replaceFireworkWithRear(rear) : undefined
    let powerUp: PowerUpTakeover | undefined
    let actorMotion: Partial<PowerUpMotion> | undefined
    if (specialTakeover) {
      if (specialFlag === 0) this.retiredDuplicatePageX = position.x & ~0xff
      // A direct firework copy replaces the ID without erasing a pending score.
      const koopa = liveFirework ? undefined : this.displaceSpecialSlotActor().koopa
      const movingActor = reservation instanceof BowserFlameEnemy || reservation instanceof FlyingCheepCheepEnemy
        || (reservation instanceof BulletBillEnemy && !reservation.fromCannon)
        ? reservation : undefined
      // A rejected $17 leaves motion in the retired slot bytes rather than on the reservation.
      const motion = movingActor ?? (reservation instanceof NoRunEnemy && reservation.id === BBill_CCheep_Frenzy
        ? this.retiredEnemyMotion[rear] : undefined)
      if (motion) actorMotion = {
        xSpeed: motion.xSpeed, ySpeed: motion.ySpeed, yMoveForce: motion.yMoveForce,
        xPositionFraction: motion.xPositionFraction, yPositionFraction: motion.yPositionFraction,
        movingDirection: motion instanceof FlyingCheepCheepEnemy ? motion.retainedDirection : motion.movingDirection,
      }
      const retainedMotion = koopa ? retainedKoopaMotion(koopa) : actorMotion
      powerUp = this.onSpecialSlotClaim?.(specialFlag === 0 || poleMotion !== undefined || keepSpringMotion
        || reservation instanceof Vine || reservation === CastleFlagSlot || retainedMotion !== undefined, retainedMotion)
      this.specialSlotFlagOverride = specialFlag === 0 ? undefined : specialFlag
    }
    const originalRear = bowser.halves[1]
    let contact: BowserHalfContact = originalRear
    let formerTail: NormalEnemy | undefined
    if (reservation instanceof FirebarEnemy && reservation.duplicateSlot === rear) {
      if (!reservation.bowserRear && reservation.tail instanceof NormalEnemy) formerTail = reservation.tail
      const redirected = reservation.bowserRear ??= { bowser, defeated: false, x: position.x, screenX: 0, y: 0, playerContact: false }
      if (reservation.tail?.scorePopup) {
        redirected.scorePopup = reservation.tail.scorePopup
        redirected.scorePopup.setAwardHandler()
        reservation.tail.scorePopup = undefined
      }
      redirected.bowser = bowser
      redirected.defeated = body.defeated
      redirected.x = position.x
      redirected.disguise = undefined
      contact = redirected
    } else if (ordinaryCastleActor || plainSpecialTakeover
      || reservation instanceof OccupiedBowserRear
      || reservation instanceof NoRunEnemy
      || (rear < ORDINARY_ENEMY_SLOTS && typeof reservation === 'object'
        && !(reservation instanceof BowserEnemy || reservation instanceof FirebarEnemy || reservation instanceof Vine))) {
      const { x } = position
      let copied: OccupiedBowserRear
      if (reservation instanceof OccupiedBowserRear) copied = reservation
      else {
        if (reservation instanceof HammerBroEnemy) this.hammerBroJumpTimers[rear] = reservation.jumpTimer
        const inheritCastleMotion = ordinaryCastleActor || liveFirework
        const inherited = inheritCastleMotion ? this.retiredEnemyMotion[rear] : typeof reservation === 'object' ? reservation : undefined
        copied = new OccupiedBowserRear(bowser, x, flagPopup ?? (inherited && 'scorePopup' in inherited ? inherited.scorePopup : undefined))
        if (inheritCastleMotion) this.inheritReleasedDuplicateScore(rear, copied)
        copied.scorePopup?.setAwardHandler()
        if (inherited && 'frameTimer' in inherited) copied.frameTimer = inherited.frameTimer
        if (inherited && 'xSpeed' in inherited) copied.xSpeed = inherited.xSpeed
        if (inherited && 'xPositionFraction' in inherited) copied.xPositionFraction = inherited.xPositionFraction
        if (inherited && 'ySpeed' in inherited) copied.ySpeed = inherited.ySpeed
        if (inherited && 'yPositionFraction' in inherited) copied.yPositionFraction = inherited.yPositionFraction
        if (inherited && 'yMoveForce' in inherited) copied.yMoveForce = inherited.yMoveForce
        if (fireworkMotion) Object.assign(copied, fireworkMotion)
      }
      Object.assign(copied, powerUp?.motion ?? actorMotion)
      if (powerUp) {
        copied.frameTimer = powerUp.frameTimer
        if (powerUp.popup) {
          powerUp.popup.setAwardHandler()
          copied.scorePopup = powerUp.popup
        }
      }
      copied.x = x
      copied.bowser = bowser
      copied.defeated = body.defeated
      copied.disguise = undefined
      copied.movingDirection = body.movingDirection
      this.slots[rear] = copied
      contact = copied
    } else if (specialTakeover && specialFlag !== 0) {
      // INC on the old duplicate flag doesn't make it eligible for a plain-active dispatch.
      this.slots[rear] = bowser
      this.retiredDuplicatePageX = position.x & ~0xff
    } else if (reservation === undefined) {
      const unreserved: BowserDuplicateContact = this.unreservedBowserRears.get(rear) ?? { screenX: 0, y: 0, playerContact: false }
      const stopped = this.inactiveFrenzySlots.get(rear)
      if (stopped) {
        unreserved.scorePopup ??= stopped.scorePopup
        unreserved.scorePopup?.setAwardHandler()
        // CopyFToR changes the inactive ID and low X, not the page the stop left behind.
        this.retiredDuplicatePageX = position.x & ~0xff
        this.inactiveFrenzySlots.delete(rear)
      }
      if (rear === ORDINARY_ENEMY_SLOTS && !unreserved.scorePopup) {
        unreserved.scorePopup = this.takeSlotFivePickupScore?.()
        unreserved.scorePopup?.setAwardHandler()
      }
      unreserved.bowser = bowser
      unreserved.defeated = body.defeated
      unreserved.disguise = undefined
      this.unreservedBowserRears.set(rear, unreserved)
      contact = unreserved
    }
    if (contact === originalRear) {
      originalRear.bowser = bowser
      originalRear.copiedSlot = rear
      originalRear.defeated = body.defeated
      originalRear.disguise = undefined
      originalRear.worldX = position.x
      delete originalRear.retainedNoRunId
    }
    if (!(contact instanceof OccupiedBowserRear)) {
      // A passive rear writes slot bytes without becoming a dispatchable body.
      const residue = formerTail ?? this.retiredEnemyMotion[rear]
      const sharedMotion = keepSpringMotion ? powerUp?.motion : poleMotion
      this.retiredEnemyMotion[rear] = {
        ...position,
        xSpeed: sharedMotion?.xSpeed ?? releasedSpring?.xSpeed ?? residue?.xSpeed ?? 0,
        ySpeed: sharedMotion?.ySpeed ?? residue?.ySpeed ?? 0,
        yMoveForce: sharedMotion?.yMoveForce ?? residue?.yMoveForce ?? 0,
        xPositionFraction: sharedMotion?.xPositionFraction ?? residue?.xPositionFraction ?? 0,
        yPositionFraction: sharedMotion?.yPositionFraction ?? residue?.yPositionFraction ?? 0,
        movingDirection: body.movingDirection,
        boundBoxControl: body.defeated || falling ? residue?.boundBoxControl ?? 0 : 10,
      }
      if (duplicate) this.retiredDuplicatePageY = duplicate.pageY
      this.streamPositions[rear] = undefined
    }
    this.processBowserHalf(bowser, body, 1, rear, position, contact, screenLeftX, falling, player, spriteOffsets?.[rear])
  }

  private processBowserHalf(
    bowser: BowserEnemy, body: BowserBody, half: BowserHalf, slot: number, position: { x: number; y: number }, contact: BowserHalfContact,
    screenLeftX: number, falling: boolean, player?: MarioPlayer, oamOffset?: number,
  ): void {
    const { x, y } = position
    this.enemyGraphicsScratch = 0x16 + half
    contact.screenX = this.projectEnemyX(x, screenLeftX)
    contact.y = y
    const sprite = bowser.sprite(half, contact.screenX, y, body)
    if (oamOffset !== undefined) {
      // A masked half still writes (and hides) all six entries.
      this.writeLinkedBank(oamOffset, sprite)
    }
    if (sprite) {
      this.normalSpriteBankY.set(sprite, sprite.y)
      if (oamOffset !== undefined) this.spriteBaseOffsets.set(sprite, oamOffset)
      this.output.push(sprite)
    }
    const erased = (y >> 8) === 1
    // Nonzero state skips the box update, unless the graphics pass erased that state.
    if (!erased && (body.defeated || falling)) return
    this.saveFireballBox(slot, position, screenLeftX, 10)
    contact.collisionBox = undefined
    if (erased) {
      contact.scorePopup = undefined
      this.eraseSlot(slot)
      if (half === 0) body.defeated = false // CopyFToR still runs, with the erased front's cleared state.
      const residue = this.retiredEnemyMotion[slot]
      if (residue) residue.boundBoxControl = 10
      return
    }
    if (!savedEnemyBoxInView(contact.screenX, y)) return
    const box = contact.collisionBox = clipEnemyBox(retainedEnemyBox(x, y, 10), screenLeftX)
    if (!player || player.isFrozen || !playerInVerticalContactRange(player.y)) return
    if (!boxesOverlap(box, player.collisionBoxForLateContact(screenLeftX), true)) {
      contact.playerContact = false
    } else if (player.isStarInvincible) {
      const defeatedY = (y & ~0xff) | ((y - 2) & 0xff)
      const struckBody = half === 0 ? body : contact instanceof OccupiedBowserRear ? contact : undefined
      if (struckBody) struckBody.defeated = true
      if (half === 1) {
        contact.defeated = true
        contact.y = defeatedY
      }
      const motion = struckBody ?? this.retiredEnemyMotion[slot]
      if (motion) {
        motion.y = defeatedY
        motion.ySpeed = this.areaType === AreaType.Water ? -1 : -3
        motion.movingDirection = x >= player.x ? Right_Dir : Left_Dir
        motion.xSpeed = motion.movingDirection === Right_Dir ? 0x10 : -0x10
      }
      // A rear-only defeat is overwritten next update, so repeated hits can reset its pending award.
      contact.scorePopup = new FloatingScore(contact.screenX, defeatedY, 2)
      this.queueSquareOneCue?.(Sfx_EnemySmack)
    } else if (!contact.playerContact) {
      contact.playerContact = true
      player.takeEnemyHit()
    }
  }

  private checkParatroopaContact(
    enemy: ParatroopaEnemy, box: CollisionBox, screenX: number, player: MarioPlayer,
  ): NormalEnemy | undefined {
    if (!player.overlapsBox(box)) {
      enemy.playerContact = false
      return
    }
    if (player.isStarInvincible) return this.defeatParatroopa(enemy, screenX, player.x)
    if (enemy.playerContact) return
    enemy.playerContact = true
    if (this.areaType === AreaType.Water
      || (player.ySpeed <= 0 && player.y + 0x0c >= enemy.y && this.stompTimer === 0)) {
      if (this.areaType !== AreaType.Water && enemy instanceof BouncingParatroopaEnemy && player.canTakeEnemyHit
        && ((player.x < enemy.x) === (enemy.movingDirection === Right_Dir))) enemy.turnAround()
      player.takeEnemyHit()
      return
    }

    const koopa = enemy.demote(screenX, this.normalWalkingSpeed)
    koopa.xSpeed = enemy.x >= player.x ? 8 : -8
    this.queuePoints(koopa, 3)
    player.bounceFromStomp()
    return koopa
  }

  private stunParatroopa(enemy: ParatroopaEnemy, screenX: number, playerX: number): NormalEnemy {
    const koopa = enemy.demote(screenX, this.normalWalkingSpeed)
    koopa.yMoveForce = enemy.yMoveForce
    koopa.defeat(playerX)
    if (this.areaType === AreaType.Water) koopa.ySpeed = -1
    return koopa
  }

  private defeatParatroopa(enemy: ParatroopaEnemy, screenX: number, playerX: number): NormalEnemy {
    const koopa = this.stunParatroopa(enemy, screenX, playerX)
    this.queuePoints(koopa, 2)
    this.queueSquareOneCue?.(Sfx_EnemySmack)
    return koopa
  }

  private checkHazardContact(hazard: PipePlant | BowserFlameEnemy | PodobooEnemy, player: MarioPlayer, overlaps: boolean): void {
    if (!overlaps) {
      hazard.playerContact = false
    } else if (player.isStarInvincible) {
      if (hazard instanceof PipePlant) {
        this.defeatPlant(hazard, player.x)
      } else {
        if (hazard instanceof PodobooEnemy) {
          hazard.defeat(player.x, this.areaType === AreaType.Water ? -1 : -3)
        } else {
          hazard.stun(player.x, this.areaType === AreaType.Water ? -1 : -3)
        }
        this.queuePoints(hazard, 2)
        this.queueSquareOneCue?.(Sfx_EnemySmack)
      }
    } else if (!hazard.playerContact) {
      hazard.playerContact = true
      player.takeEnemyHit()
    }
  }

  private defeatPlant(plant: PipePlant, playerX: number): void {
    plant.defeated = true
    // CMP leaves carry set for ADC #$18; SetStun then subtracts two and writes Enemy_X_Speed, Enemy_Y_Speed, and Enemy_MovingDir.
    plant.y = (plant.y + 0x17) & 0xff
    const toRight = plant.x >= playerX
    plant.ySpeed = toRight ? 0x10 : -0x10
    plant.defeatedYSpeed = this.areaType === AreaType.Water ? -1 : -3
    plant.movingDirection = toRight ? Right_Dir : Left_Dir
    this.queuePoints(plant, 2)
    this.queueSquareOneCue?.(Sfx_EnemySmack)
  }

  private defeatHammerBro(enemy: HammerBroEnemy, playerX: number, speed: number): void {
    enemy.defeat(playerX, speed)
    this.queuePoints(enemy, 6)
    this.queueSquareOneCue?.(Sfx_EnemySmack)
  }

  private defeatBloober(enemy: BlooberEnemy, playerX: number, stomped: boolean): void {
    if (stomped) this.queuePoints(enemy, 6)
    enemy.defeated = true
    enemy.y = (enemy.y - 2) & 0xff
    enemy.ySpeed = stomped ? 0 : -1
    if (stomped) {
      enemy.swimSpeed = enemy.yMoveForce = 0
    } else {
      enemy.movingDirection = enemy.x >= playerX ? Right_Dir : Left_Dir
      enemy.swimSpeed = enemy.movingDirection === Right_Dir ? 0x10 : -0x10
      this.queuePoints(enemy, 2)
      this.queueSquareOneCue?.(Sfx_EnemySmack)
    }
  }

  private defeatFish(enemy: CheepCheepEnemy, stomped: boolean, playerX: number): void {
    if (stomped) {
      this.queuePoints(enemy, 2)
      if (enemy instanceof FlyingCheepCheepEnemy && enemy.retainedDirection === undefined) {
        enemy.retainedDirection = enemy.xSpeed < 0 ? Left_Dir : Right_Dir
      }
      enemy.xSpeed = 0
      enemy.defeat(0)
    } else {
      const movingRight = enemy.x >= playerX
      if (enemy instanceof FlyingCheepCheepEnemy) enemy.retainedDirection = movingRight ? Right_Dir : Left_Dir
      enemy.xSpeed = movingRight ? 0x10 : -0x10
      enemy.defeat(this.areaType === AreaType.Water ? -1 : -3)
      this.queuePoints(enemy, 2)
      this.queueSquareOneCue?.(Sfx_EnemySmack)
    }
  }

  private checkEnemyContacts(
    slot: number, enemy: EnemyPairTarget, box: CollisionBox, playerX: number | undefined, phase: number,
  ): NormalEnemy | undefined {
    if ((phase & 1) === 0 || this.areaType === AreaType.Water) return
    // Lower slots have already moved; their boxes still describe this tick's pre-move positions.
    const mask = 0x80 >> slot
    for (let otherSlot = slot - 1; otherSlot >= 0; otherSlot--) {
      const other = this.slots[otherSlot]
      if (!canCollideInEnemyPair(enemy)) break
      if (!isEnemyPairTarget(other) || other.collisionBox === undefined || !canCollideInEnemyPair(other)) continue
      const otherBox = other.collisionBox

      if (!boxesOverlap(box, otherBox)) {
        other.enemyContacts &= ~mask
        continue
      }
      const sliding = enemy instanceof NormalEnemy && enemy.state === 'sliding'
      const otherSliding = other instanceof NormalEnemy && other.state === 'sliding'
      if (!sliding && !otherSliding) {
        if ((other.enemyContacts & mask) !== 0) continue
        other.enemyContacts |= mask
      }
      // A throwing Bro takes the state >= 6 exit, unless the higher slot is already a shell.
      if ((enemy instanceof HammerBroEnemy && enemy.throwingHammer)
        || (!sliding && other instanceof HammerBroEnemy && other.throwingHammer)) continue
      if (sliding) {
        if (otherSliding) {
          // The higher slot's generic defeat award overwrites the provisional 1000.
          this.defeatShellTarget(slot, enemy, playerX ?? other.x, 2)
        }
        // SetupFloateyNumber reads the current slot's relative X even when awarding a lower slot.
        this.defeatShellTarget(otherSlot, other, playerX ?? enemy.x, 4 + enemy.shellChain++, enemy.screenX)
      } else if (otherSliding) {
        const koopa = this.defeatShellTarget(slot, enemy, playerX ?? other.x, 4 + other.shellChain++)
        if (koopa) return koopa
      } else {
        if (other instanceof NormalEnemy || other instanceof SpinyEnemy || other instanceof BouncingParatroopaEnemy) other.turnAround()
        if (enemy instanceof NormalEnemy || enemy instanceof SpinyEnemy || enemy instanceof BouncingParatroopaEnemy) enemy.turnAround()
      }
    }
  }

  private defeatShellTarget(
    slot: number, enemy: EnemyPairTarget, playerX: number, scoreIndex: number, popupX?: number,
  ): NormalEnemy | undefined {
    if (enemy instanceof ParatroopaEnemy) {
      const koopa = this.stunParatroopa(enemy, enemy.x - this.lastScreenLeftX, playerX)
      this.slots[slot] = koopa
      this.queuePoints(koopa, scoreIndex, undefined, popupX)
      this.queueSquareOneCue?.(Sfx_EnemySmack)
      return koopa
    }
    if (enemy instanceof FlyingCheepCheepEnemy) {
      enemy.xSpeed = enemy.x >= playerX ? 0x10 : -0x10
      enemy.defeat(-3)
    } else if (enemy instanceof HammerBroEnemy) {
      enemy.defeat(playerX, -3)
    } else if (enemy instanceof PodobooEnemy) {
      enemy.defeat(playerX, -3)
    } else if (enemy instanceof BulletBillEnemy) {
      enemy.stun(playerX)
    } else if (enemy instanceof SpinyEnemy) {
      enemy.defeat(playerX, false)
    } else {
      enemy.defeat(playerX)
    }
    this.queuePoints(enemy, scoreIndex, undefined, popupX)
    this.queueSquareOneCue?.(Sfx_EnemySmack)
  }

  clearFrenzyTimer(): void {
    this.frenzyTimer = 0
  }

  private clearOrdinaryEnemies(): void {
    this.clearFrenzyBuffer()
    for (let slot = ORDINARY_ENEMY_SLOTS - 1; slot >= 0; slot--) this.eraseSlot(slot)
  }

  private eraseSlot(slot: number, replacing = false): void {
    this.fallbackFrenzyIds[slot] = undefined
    const owner = this.slots[slot]
    if (owner === FireworkSlot) {
      const burst = this.castleActors?.fireworkState(slot)
      if (burst) this.rememberFireworkMotion(slot, burst)
    }
    if (owner instanceof HammerBroEnemy) this.hammerBroJumpTimers[slot] = owner.jumpTimer
    if (owner !== undefined) this.streamPositions[slot] = undefined
    const linkedBowserRear = owner instanceof BowserEnemy && slot !== owner.frontSlot
      && owner.halves[1].worldX !== undefined && !owner.halves[1].retainedNoRunId
    const enemy = owner instanceof FirebarEnemy && owner.duplicateSlot === slot ? (owner.bowserRear ? undefined : owner.tail)
      : linkedBowserRear ? undefined : owner
    const koopa = slot === ORDINARY_ENEMY_SLOTS && !replacing && owner instanceof NormalEnemy
      ? owner.retainedSlotKoopa : undefined
    if (enemy instanceof NoRunEnemy) {
      this.retiredEnemyMotion[slot] = {
        xSpeed: 0, xPositionFraction: 0, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0, movingDirection: 0, boundBoxControl: 0,
        ...this.retiredEnemyMotion[slot],
        x: enemy.x, y: enemy.y,
      }
    } else if (typeof enemy === 'object' && 'x' in enemy && 'y' in enemy) {
      const previous = this.retiredEnemyMotion[slot]
      const xSpeed = enemy instanceof FirebarEnemy ? signedByte(enemy.spinState & 0xff)
        : enemy instanceof PipePlant ? enemy.ySpeed
        : enemy instanceof HorizontalPlatform || enemy instanceof FlyingParatroopaEnemy ? enemy.secondaryCounter
        : 'xSpeed' in enemy ? enemy.xSpeed : previous?.xSpeed ?? 0
      const ySpeed = enemy instanceof FirebarEnemy ? ((enemy.spinState >> 8) & 0x1f)
        : enemy instanceof PipePlant ? (enemy.defeated ? enemy.defeatedYSpeed : Number(enemy.moving))
        : enemy instanceof HorizontalPlatform || enemy instanceof FlyingParatroopaEnemy ? enemy.primaryCounter
        : enemy instanceof RightwardPlatform ? 0
        : 'ySpeed' in enemy ? enemy.ySpeed : previous?.ySpeed ?? 0
      const boundBoxControl = 'boundBoxControl' in enemy ? enemy.boundBoxControl
        : enemy instanceof RetainerEnemy || enemy instanceof Vine ? 0
        : enemy instanceof BowserEnemy || enemy instanceof OccupiedBowserRear ? 10
        : enemy instanceof HammerBroEnemy ? 11 : 9
      this.retiredEnemyMotion[slot] = {
        x: enemy.x, y: enemy.y, xSpeed, boundBoxControl,
        xPositionFraction: 'xPositionFraction' in enemy ? enemy.xPositionFraction : previous?.xPositionFraction ?? 0,
        yPositionFraction: enemy instanceof PipePlant ? (enemy.upY & 0xff)
          : 'yPositionFraction' in enemy ? enemy.yPositionFraction : previous?.yPositionFraction ?? 0,
        ySpeed,
        yMoveForce: enemy instanceof PipePlant ? (enemy.downY & 0xff)
          : enemy instanceof HorizontalPlatform || enemy instanceof RightwardPlatform ? 0
          : 'yMoveForce' in enemy ? enemy.yMoveForce : previous?.yMoveForce ?? 0,
        movingDirection: enemy instanceof FlyingCheepCheepEnemy && enemy.retainedDirection !== undefined ? enemy.retainedDirection
          : koopa?.movingDirection ?? ('movingDirection' in enemy && enemy.movingDirection !== undefined
            ? enemy.movingDirection : xSpeed < 0 ? Left_Dir : Right_Dir),
      }
    }
    const duplicate = this.sharedDuplicate
    if (duplicate?.slot === slot) {
      // EraseEnemyObject does not clear the page bytes read by CopyFToR.
      this.retiredDuplicatePageX = duplicate.pageX & ~0xff
      this.retiredDuplicatePageY = duplicate.pageY
    }
    this.slots[slot] = undefined
    if (owner === CastleFlagSlot) this.castleFlags[slot] = undefined
    if (slot === ORDINARY_ENEMY_SLOTS) {
      if (owner === CastleFlagSlot) this.slotFiveCastleFlagScore.scorePopup = undefined
      this.specialSlotFlagOverride = undefined
      this.retiredSlotFiveFirework = undefined
      this.releasedSlotFiveSpring = undefined
      if (!replacing) {
        const motion = owner instanceof OccupiedBowserRear || linkedBowserRear ? this.retiredEnemyMotion[slot] : koopa
        this.onSpecialSlotErased?.(motion)
      }
    }
    this.unreservedBowserRears.delete(slot)
    this.unreservedFirebarTails.delete(slot)
    this.inactiveFrenzySlots.delete(slot)
    const mask = 0x80 >> slot
    for (let otherSlot = 0; otherSlot < slot; otherSlot++) {
      const other = this.slots[otherSlot]
      if (isEnemyPairTarget(other)) other.enemyContacts &= ~mask
    }
  }

  private checkPlayerContact(enemy: NormalEnemy, box: CollisionBox, player: MarioPlayer, slotFive: boolean): void {
    if (!player.overlapsBox(box)) {
      enemy.playerContact = false
      return
    }
    const popupX = slotFive ? this.enemyRelativeX : enemy.screenX
    if (player.isStarInvincible) {
      this.defeatAndAward(enemy, player.x, popupX, (slotFive || enemy.id === DummyEnemy) && this.areaType === AreaType.Water)
      return
    }
    if (enemy.playerContact) return
    enemy.playerContact = true

    if (this.areaType === AreaType.Water) {
      player.takeEnemyHit()
    } else if (enemy.restingShell || enemy.state === 'knocked') {
      if (enemy.id === Goomba) return
      enemy.kick(player.x)
      const scoreIndex = enemy.intervalTimer < 3 ? KICK_POINTS[enemy.intervalTimer] : 3 + player.stompChain
      this.queuePoints(enemy, scoreIndex, enemy.y, popupX)
      this.queueSquareOneCue?.(Sfx_EnemySmack)
    } else if (enemy.id === DummyEnemy && this.qualifiesForStomp(player, enemy.y)) {
      enemy.demoteDummy(player.x)
      this.queuePoints(enemy, 3)
      player.bounceFromStomp()
    } else if (player.ySpeed > 0 || this.stompTimer !== 0) {
      enemy.stomp(this.primaryHardMode ? 0x0b : 0x10)
      player.bounceFromStomp()
      this.queuePoints(enemy, ++player.stompChain + this.stompTimer)
      this.stompTimer++
    } else if (player.canTakeEnemyHit) {
      if ((player.x < enemy.x) === (enemy.xSpeed > 0)) enemy.turnAround()
      player.takeEnemyHit()
    }
  }

  private checkSpinyContact(enemy: SpinyEnemy, box: CollisionBox, player: MarioPlayer): void {
    if (!player.overlapsBox(box)) {
      enemy.playerContact = false
    } else if (player.isStarInvincible) {
      this.defeatAndAward(enemy, player.x)
    } else if (!enemy.playerContact) {
      enemy.playerContact = true
      if (!this.qualifiesForStomp(player, enemy.y) && player.canTakeEnemyHit
        && ((player.x < enemy.x) === (enemy.movingDirection === Right_Dir))) enemy.turnAround()
      player.takeEnemyHit()
    }
  }

  private qualifiesForStomp(player: MarioPlayer, enemyY: number): boolean {
    return player.ySpeed > 0 || ((player.y + 0x0c) & 0xff) < (enemyY & 0xff) || this.stompTimer !== 0
  }

  private defeatLakitu(enemy: LakituEnemy, playerX: number): void {
    enemy.defeat(playerX, this.areaType === AreaType.Water, false)
    this.queuePoints(enemy, 2)
    this.queueSquareOneCue?.(Sfx_EnemySmack)
  }

  private defeatAndAward(enemy: NormalEnemy | SpinyEnemy, playerX: number, popupX = enemy.screenX, underwater = false): void {
    if (enemy instanceof SpinyEnemy) enemy.defeat(playerX, this.areaType === AreaType.Water)
    else enemy.defeat(playerX, underwater ? -1 : -3)
    this.queuePoints(enemy, enemy instanceof NormalEnemy && enemy.id === Goomba ? 1 : 2, enemy.y, popupX)
    this.queueSquareOneCue?.(Sfx_EnemySmack)
  }

  private readonly creditPoints = (index: number): void => {
    if (index < ENEMY_POINTS.length) {
      this._score += ENEMY_POINTS[index]
    } else {
      this._extraLives++
    }
    this.vramBuffer1?.addScoreAndCoinWrite()
  }

  private queuePoints(enemy: ScoreTarget, index: number, popupY = enemy.y, popupX = enemy.screenX): void {
    enemy.scorePopup = new FloatingScore(popupX, popupY, Math.min(index, EXTRA_LIFE_CODE), this.creditPoints)
  }

  private composeScorePopup(enemy: Pick<ScoreTarget, 'scorePopup'>, oamOffset?: number, linked = false): void {
    if (!enemy.scorePopup) return
    const sprite = enemy.scorePopup.step()
    if (sprite) {
      if (oamOffset !== undefined) {
        this.popupOffsets.set(sprite, { oamOffset, linked })
        if (linked) {
          this.stagedLinkedTileOwners.set(oamOffset, sprite)
          this.stagedLinkedTileOwners.set(oamOffset + 4, sprite)
        }
      }
      this.popupOutput.push(sprite)
    }
    else enemy.scorePopup = undefined
  }

  private composeBowserScore(
    half: BowserHalfContact, disguise: BowserDisguise | undefined, ownOffset?: number, alternateOffset?: number, linked = false,
  ): void {
    const scoreCode = half.scorePopup?.awardCodeThisTick
    if (scoreCode !== undefined) this.creditPoints(scoreCode)
    const ownPair = disguise === Goomba || disguise === GreenKoopa || disguise === BuzzyBeetle
      || disguise === Spiny || disguise === Bloober
    this.composeScorePopup(half, ownPair ? ownOffset : alternateOffset, linked && ownPair)
  }

  private composeBillScore(slot: number, bill: BulletBillEnemy, ownOffset?: number, alternateOffset?: number): void {
    const linked = bill.defeated && ownOffset !== undefined && this.sharedDuplicate?.slot === slot
    this.composeScorePopup(bill, bill.defeated ? ownOffset : alternateOffset, linked)
  }

  private composeFirebarTailScore(tail: NormalEnemy | NoRunEnemy, ownOffset?: number, alternateOffset?: number): void {
    const ownPair = tail instanceof NormalEnemy && tail.state === 'defeated'
    this.composeScorePopup(tail, ownPair ? ownOffset : alternateOffset, ownPair)
  }

  private inheritReleasedDuplicateScore(slot: number, enemy: Pick<ScoreTarget, 'scorePopup'>): boolean {
    const tail = this.unreservedFirebarTails.get(slot)
    const rear = this.unreservedBowserRears.get(slot)
    const stopped = this.inactiveFrenzySlots.get(slot)
    const inherited = tail?.scorePopup ?? rear?.scorePopup ?? stopped?.scorePopup
    if (tail) this.unreservedFirebarTails.delete(slot)
    if (rear) this.unreservedBowserRears.delete(slot)
    if (stopped) this.inactiveFrenzySlots.delete(slot)
    if (!inherited || enemy.scorePopup) return false
    inherited.setAwardHandler(this.creditPoints)
    enemy.scorePopup = inherited
    return true
  }

  private composeNormalEnemyScore(slot: number, enemy: NormalEnemy, ownOffset?: number, alternateOffset?: number): void {
    const ownPair = enemy.state !== 'walking' && enemy.id !== DummyEnemy
    this.composeScorePopup(enemy, ownPair ? ownOffset : alternateOffset, ownPair && this.sharedDuplicate?.slot === slot)
  }
}

function emptyCannonCounts(): CannonEstimateCounts {
  return { water: false, billLaunched: 0, billUnlaunched: 0, billErased: 0, spawned: 0 }
}

function emptyEnemyCounts(): EnemyEstimateCounts {
  return {
    slots: 0, empty: 0, emptySpecial: 0, emptyNoLoad: 0, bowserDisguise: 0, bowserEven: 0,
    bowserOdd: 0, bowserJump: 0, bowserFlame: 0, firebarOffscreen: 0, firebarLong: 0,
    firebarShort: 0, firebarBalls: 0, pipePlant: 0, podobooHigh: 0, podobooLow: 0, hammerBro: 0,
    bulletBillCannon: 0,
    bulletBill: 0, lakitu: 0, spiny: 0, blooberCheep: 0, paratroopaOffscreen: 0,
    paratroopa: 0, balanceLift: 0, smallLiftOnscreen: 0, smallLiftOffscreen: 0,
    platformOnscreen: 0, platformOffscreen: 0, jumpspring: 0, vineSpecial: 0, vine: 0,
    retainer: 0, noRun: 0, castleFlag: 0, ordinaryPowerUp: 0, normalDefeatedOffscreen: 0,
    normalDefeated: 0, normalSliding: 0, normalStunned: 0, normalOffscreenFar: 0,
    normalOffscreen: 0, normalBase: 0, normalPairOdd: 0, normalPairEven: 0, fallback: 0,
    scorePopup: 0, spawned: 0, spawnedPipePlant: 0, pipePlantErased: 0,
    pipePlantDefeatedVisible: 0, pipePlantDefeatedHidden: 0, pipePlantVisibleOnscreen: 0,
    pipePlantVisibleOffscreen: 0, pipePlantHiddenOnscreen: 0, pipePlantHiddenOffscreen: 0,
    pipePlantEvenExtra: 0, vineShort: 0,
  }
}
