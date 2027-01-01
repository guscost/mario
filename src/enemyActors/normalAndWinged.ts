/**
 * Ground-walking, shell, and winged Koopa/Goomba/Buzzy/Dummy enemy actors
 * (`RunNormalEnemies`, `EnemyToBGCollisionDet`, `MoveNormalEnemy`,
 * `MoveRedPTroopa`, `MoveJumpPTroopa`, `MoveFlyGreenPTroopa` in
 * `docs/SMBDIS_ASM.txt`).
 */
import { STRUCK_BLOCK_METATILE, type BlockBuffer } from '../blockBuffer'
import { BuzzyBeetle, DemotedRedKoopa, DummyEnemy, Goomba, GreenKoopa, RedKoopa } from '../constants/enemyIds'
import { Left_Dir, Right_Dir } from '../constants/gameConstants'
import { blocksEnemy } from '../metatileResolver'
import {
  imposeGravity,
  moveHorizontalPatrol,
  moveObjectHorizontally,
  moveVerticalPatrol,
  signedByte,
} from '../objectMotion'
import type { CollisionBox } from '../player'
import type { ActiveSlotKoopa } from '../powerUps'
import type { FloatingScore } from '../scorePopup'
import {
  retainedEnemyBox,
  stunDemotionId,
  type EnemySprite,
  type NormalEnemyId,
  type RetiredEnemyMotion,
} from './tablesAndBoxes'

export interface SpinyDemotionSource {
  x: number
  y: number
  boundBoxControl: number
  xSpeed: number
  xPositionFraction: number
  ySpeed: number
  yMoveForce: number
  yPositionFraction: number
  playerContact: boolean
  enemyContacts: number
  screenX: number
  scorePopup?: FloatingScore
  collisionBox?: CollisionBox
}

export class NormalEnemy {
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
    public id: NormalEnemyId,
    public x: number,
    public y: number,
    private readonly walkingSpeed: number,
    private falling = id === RedKoopa,
    private readonly inheritedBoxControl?: number,
  ) {
    this.xSpeed = -walkingSpeed
  }

  static fromRetainedMotion(
    id: typeof DummyEnemy | typeof GreenKoopa,
    x: number,
    y: number,
    walkingSpeed: number,
    residue?: RetiredEnemyMotion,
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

  static fromDemotedSpiny(
    id: typeof GreenKoopa | typeof DemotedRedKoopa,
    spiny: SpinyDemotionSource,
    walkingSpeed: number,
  ): NormalEnemy {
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
    const {
      id, x, y, xSpeed, ySpeed, xPositionFraction, yPositionFraction,
      yMoveForce, intervalTimer, playerContact, scorePopup, state,
    } = retained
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
      return {
        x, y: this.y, flipH: ((this.retainedDirection ?? 0) & Left_Dir) !== 0,
        flipV: defeated ? true : undefined, dummy: !defeated && !frozen && (frame & 8) === 0 ? 'alternate' : 'base',
      }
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

export abstract class ParatroopaEnemy {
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

export class RedParatroopaEnemy extends ParatroopaEnemy {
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

export class BouncingParatroopaEnemy extends ParatroopaEnemy {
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

export class FlyingParatroopaEnemy extends ParatroopaEnemy {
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
