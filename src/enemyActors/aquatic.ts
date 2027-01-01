/**
 * Aquatic and aerial Cheep-Cheep and Bloober enemy actors (`MoveFlyingCheepCheep`,
 * `MoveSwimmingCheepCheep`, `MoveBloober` in `docs/SMBDIS_ASM.txt`).
 */
import { GreyCheepCheep, RedCheepCheep } from '../constants/enemyIds'
import { Left_Dir, Right_Dir } from '../constants/gameConstants'
import { imposeGravity, moveObjectHorizontally } from '../objectMotion'
import type { CollisionBox, MarioPlayer } from '../player'
import type { FloatingScore } from '../scorePopup'
import {
  checkpointEnemyY,
  flyingFishForceThresholds,
  retainedEnemyBox,
  type EnemyPositionFractions,
  type RetiredEnemyMotion,
} from './tablesAndBoxes'

export abstract class CheepCheepEnemy {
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

export class FlyingCheepCheepEnemy extends CheepCheepEnemy {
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

export class SwimmingCheepCheepEnemy extends CheepCheepEnemy {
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

export class BlooberEnemy {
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
