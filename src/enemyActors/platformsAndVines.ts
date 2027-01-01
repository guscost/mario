/**
 * Platform, lift, jumpspring, and climbing-vine actors (`MovePlatforms`,
 * `BalancePlatform`, `SmallPlatform`, `JumpspringHandler`, `VineObjectHandler`
 * in `docs/SMBDIS_ASM.txt`).
 */
import {
  imposeGravity,
  moveHorizontalPatrol,
  moveObjectHorizontally,
  moveObjectVertically,
  moveVerticalPatrol,
  signedByte,
} from '../objectMotion'
import type { FloatingScore } from '../scorePopup'
import { ORDINARY_ENEMY_SLOTS, type EnemyPositionFractions } from './tablesAndBoxes'

export class BalanceLift {
  yPositionFraction: number
  ySpeed = 0
  yMoveForce = 0
  falling = false
  scorePopup?: FloatingScore

  constructor(
    readonly x: number,
    public y: number,
    readonly slot: number,
    readonly partner?: BalanceLift,
    fractions?: EnemyPositionFractions,
  ) {
    this.yPositionFraction = fractions?.yPositionFraction ?? 0
  }

  stop(): void {
    this.ySpeed = this.yMoveForce = 0
  }
}

export class DroppingPlatform {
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

export class Vine {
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

export class Jumpspring {
  y: number
  scorePopup?: FloatingScore

  constructor(public x: number, public fixedY: number) {
    this.y = fixedY
  }

  get xSpeed(): number {
    return signedByte(this.fixedY)
  }
}

export class VerticalLift {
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

export class OscillatingPlatform {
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

export class HorizontalPlatform {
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

export class RightwardPlatform {
  xSpeed = 0
  xPositionFraction: number

  constructor(public x: number, readonly y: number, readonly boundBoxControl: 5 | 6, fractions?: EnemyPositionFractions) {
    this.xPositionFraction = fractions?.xPositionFraction ?? 0
  }

  move(): void {
    moveObjectHorizontally(this)
  }
}
