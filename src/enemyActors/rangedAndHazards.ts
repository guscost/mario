/**
 * Ranged, projectile, pipe, lava, and sentinel enemy actors (`MovePiranhaPlant`,
 * `BulletBillHandler`, `MoveLakitu`, `MoveSpiny`, `ProcHammerBro`, `MovePodoboo`,
 * `RetainerObject`, `NoRunCode` in `docs/SMBDIS_ASM.txt`) plus enemy-pair
 * collision predicates.
 */
import { STRUCK_BLOCK_METATILE, type BlockBuffer } from '../blockBuffer'
import {
  BBill_CCheep_Frenzy,
  BowserFlame,
  Fireworks,
  FlyCheepCheepFrenzy,
  Stop_Frenzy,
} from '../constants/enemyIds'
import { Left_Dir, Right_Dir } from '../constants/gameConstants'
import { blocksEnemy } from '../metatileResolver'
import { imposeGravity, moveObjectHorizontally } from '../objectMotion'
import type { CollisionBox, MarioPlayer } from '../player'
import type { FloatingScore } from '../scorePopup'
import { FlyingCheepCheepEnemy } from './aquatic'
import { NormalEnemy, ParatroopaEnemy } from './normalAndWinged'
import {
  clipEnemyBox,
  flameBox,
  koopaBox,
  smallEnemyBox,
  type EnemyPositionFractions,
  type RetiredEnemyMotion,
} from './tablesAndBoxes'

export class PipePlant {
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

export class BulletBillEnemy {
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

export class LakituEnemy {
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

export class SpinyEnemy {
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

export class HammerBroEnemy {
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

  constructor(
    public x: number,
    public y: number,
    secondaryHardMode: boolean,
    fractions?: EnemyPositionFractions,
    public jumpTimer = 0,
  ) {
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

export class PodobooEnemy {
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

export class RetainerEnemy {
  readonly y = 0xb8

  constructor(readonly x: number) {}
}

export type NoRunEnemyId =
  | typeof FlyCheepCheepFrenzy
  | typeof BowserFlame
  | typeof Fireworks
  | typeof BBill_CCheep_Frenzy
  | typeof Stop_Frenzy
  | 0x19
  | 0x1a

export class NoRunEnemy {
  scorePopup?: FloatingScore

  constructor(
    readonly id: NoRunEnemyId,
    public x: number,
    public y: number,
  ) {}
}

export type EnemyPairTarget =
  | NormalEnemy
  | ParatroopaEnemy
  | SpinyEnemy
  | FlyingCheepCheepEnemy
  | HammerBroEnemy
  | PodobooEnemy
  | BulletBillEnemy

export function isEnemyPairTarget(enemy: unknown): enemy is EnemyPairTarget {
  return enemy instanceof NormalEnemy
    || enemy instanceof ParatroopaEnemy
    || enemy instanceof SpinyEnemy
    || enemy instanceof FlyingCheepCheepEnemy
    || enemy instanceof HammerBroEnemy
    || enemy instanceof PodobooEnemy
    || (enemy instanceof BulletBillEnemy && !enemy.fromCannon)
}

export function canCollideInEnemyPair(enemy: EnemyPairTarget): boolean {
  if (enemy instanceof FlyingCheepCheepEnemy || enemy instanceof HammerBroEnemy
    || enemy instanceof PodobooEnemy || enemy instanceof BulletBillEnemy) {
    // The pair scan needs the right sprite column onscreen.
    return !enemy.defeated && enemy.screenX <= 247
  }
  return enemy instanceof ParatroopaEnemy || enemy.state !== 'defeated'
}
