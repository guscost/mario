/**
 * Castle firebar, Bowser (two-slot linked body + disguises + bridge collapse),
 * and Bowser flame actors (`ProcFirebar`, `RunBowser`, `RunBowserFlame` in
 * `docs/SMBDIS_ASM.txt`).
 */
import { Bloober, FirstShortFirebar, LongFirebar } from '../constants/enemyIds'
import { Left_Dir, Right_Dir } from '../constants/gameConstants'
import { imposeGravity, moveObjectHorizontally } from '../objectMotion'
import type { CollisionBox } from '../player'
import type { FloatingScore } from '../scorePopup'
import type { NormalEnemy } from './normalAndWinged'
import type { NoRunEnemy, NoRunEnemyId } from './rangedAndHazards'
import {
  bowserPatrolRanges,
  bridgeCollapseData,
  clipEnemyBox,
  firebarMirror,
  firebarOffsets,
  retainedEnemyBox,
  savedEnemyBoxInView,
  type BowserDisguise,
  type EnemySprite,
  type FirebarSegment,
  type RetiredEnemyMotion,
  type ScoreTarget,
} from './tablesAndBoxes'

export type BowserHalf = 0 | 1

export interface BowserHalfContact extends ScoreTarget {
  playerContact: boolean
  collisionBox?: CollisionBox
  defeated?: boolean
}

export interface BowserDuplicateContact extends BowserHalfContact {
  bowser?: BowserEnemy
  disguise?: BowserDisguise
  copiedSlot?: number
  worldX?: number
  retainedNoRunId?: NoRunEnemyId
}

export interface RedirectedBowserRear extends BowserDuplicateContact {
  bowser: BowserEnemy
  defeated: boolean
  x: number
}

export interface BowserBody {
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

export class FirebarEnemy {
  bowserRear?: RedirectedBowserRear
  readonly x: number
  readonly y: number
  readonly spinSpeed: number
  readonly counterClockwise: boolean
  readonly boundBoxControl = 3
  spinState = 0
  lastVisibleBalls = 0

  constructor(
    readonly id: number,
    x: number,
    y: number,
    readonly frontSlot: number,
    readonly duplicateSlot?: number,
    readonly tail?: NormalEnemy | NoRunEnemy,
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

  sprite(screenX: number, frame: number, spriteOffsets?: Uint8Array, tailSlot = this.duplicateSlot): EnemySprite & {
    firebar: NonNullable<EnemySprite['firebar']>
  } {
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

export class OccupiedBowserRear implements RedirectedBowserRear, BowserBody {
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

export class BowserEnemy {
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
    readonly frontSlot: number,
    readonly rearSlot: number,
    public x: number,
    public y: number,
    health: { hitPoints: number },
    residue?: RetiredEnemyMotion,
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

export class BowserFlameEnemy {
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
    public x: number,
    public y: number,
    readonly targetY: number | undefined,
    readonly yMoveForce: number,
    private readonly travelXSpeed: number,
    residue?: RetiredEnemyMotion,
    readonly yPositionFraction = 0,
    readonly boundBoxControl = 8,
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
