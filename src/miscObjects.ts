/**
 * Miscellaneous object pool (`MiscObjectsCore` in `docs/SMBDIS_ASM.txt`):
 * 9 shared slots (`$00-$05` for Hammer Bro / Bowser hammers, `$06-$08` for
 * block-spawned jumping coins) with shared `Misc_OffscreenBits` contact gating.
 */
import { Right_Dir } from './constants/gameConstants'
import { imposeGravity, moveObjectHorizontally } from './objectMotion'
import { boxesOverlap, type CollisionBox, type MarioPlayer } from './player'
import { DEFAULT_NMI_ESTIMATE_PARAMS, type MiscEstimateCounts, type NmiEstimateParams } from './nmiEstimate'

export interface JumpingCoinSprite {
  x: number
  y: number
  spinFrame?: number
  oamOffset?: number
}

class JumpingCoin {
  ySpeed = -5
  yPositionFraction = 0
  yMoveForce = 0
  state = 1

  constructor(public x: number, public y: number) {}

  tick(frame: number, scrollAmount: number): boolean {
    if (this.state === 1) {
      imposeGravity(this, 0x50, 6)
      if (this.ySpeed === 5) this.state++
    } else {
      this.x += scrollAmount
      if (++this.state === 0x30) return false
    }
    if (this.state >= 2 && (frame & 1) === 0) this.y--
    return true
  }
}

export interface HammerSprite {
  x: number
  y: number
  pose: number
  oamOffset?: number
}

export interface HammerOwner {
  x: number
  y: number
  movingDirection: number
  throwingHammer?: boolean
}

function hasOffscreenBits(x: number, y: number, rightLimit: number): boolean {
  return x <= 0 || x >= rightLimit || y < -7 || y >= 0xe0
}

class Hammer {
  state = 0x10
  private collisionBox?: CollisionBox
  private boxScreenLeftX = 0
  private playerContact = false
  private positioned = false
  x = 0
  y = 0
  xSpeed = 0
  ySpeed = 0
  xPositionFraction = 0
  yPositionFraction = 0
  yMoveForce = 0

  constructor(private readonly readOwner: () => HammerOwner) {}

  step(frame: number, screenLeftX: number, offscreenBitsSet: boolean, player?: MarioPlayer): HammerSprite | false | undefined {
    if (!player?.isFrozen) {
      if (this.state === 1) {
        imposeGravity(this, 0x10, 4)
        moveObjectHorizontally(this)
        if ((frame & 1) !== 0 && !offscreenBitsSet && this.collisionBox && player) {
          const box = this.collisionBox
          const scroll = screenLeftX - this.boxScreenLeftX
          const overlap = boxesOverlap({ ...box, left: box.left + scroll, right: box.right + scroll },
            player.collisionBoxForLateContact(screenLeftX), true)
          if (overlap && !this.playerContact) {
            this.xSpeed = -this.xSpeed
            player.takeEnemyHit()
          }
          this.playerContact = overlap
        }
      } else {
        const owner = this.readOwner()
        if (this.state === 2) {
          if (owner.throwingHammer) owner.throwingHammer = false
          this.xSpeed = owner.movingDirection === Right_Dir ? 0x10 : -0x10
          this.ySpeed = -2
        }
        this.state--
        this.x = owner.x + 2
        this.y = (owner.y - 10) & 0xff
        this.positioned = true
      }
    }
    const x = this.x - screenLeftX
    if (!this.positioned) return
    // DrawHammer's $fc mask allows the last seven pixels of the page above the screen.
    if (hasOffscreenBits(x, this.y, 0xf8)) return false
    this.boxScreenLeftX = screenLeftX
    this.collisionBox = { left: this.x, right: this.x + 8, top: this.y, bottom: this.y + 8 }
    return { x: this.x, y: this.y, pose: this.state === 1 && !player?.isFrozen ? (frame >> 2) & 3 : 0 }
  }
}

export class MiscObjects {
  private readonly slots = new Array<JumpingCoin | Hammer | undefined>(9).fill(undefined)
  private offscreenBitsSet = false
  private readonly visible: JumpingCoinSprite[] = []
  private readonly visibleHammers: HammerSprite[] = []
  private readonly stagedHammerOamWrites: number[] = []
  private _estimateCounts: MiscEstimateCounts = emptyMiscCounts()

  constructor(
    // Retained for API compatibility; the engine prices `estimateCounts`.
    private readonly params: NmiEstimateParams = DEFAULT_NMI_ESTIMATE_PARAMS,
  ) {
    void params
  }

  /** Work counts for the last step; the engine prices them (see `nmiEstimate.ts`). */
  get estimateCounts(): MiscEstimateCounts {
    return this._estimateCounts
  }

  get sprites(): readonly JumpingCoinSprite[] {
    return this.visible
  }

  get hammers(): readonly HammerSprite[] {
    return this.visibleHammers
  }

  get hammerOamWrites(): readonly number[] {
    return this.stagedHammerOamWrites
  }

  spawnCoin(blockX: number, blockY: number): void {
    // FindEmptyMiscSlot scans slots 8 through 6, overwriting 8 only if all are occupied.
    const free = this.slots.lastIndexOf(undefined)
    this.slots[free >= 6 ? free : 8] = new JumpingCoin(blockX + 5, blockY - 16)
  }

  spawnHammer(owner: HammerOwner | (() => HammerOwner), random: number, enemySlotOccupied: (slot: number) => boolean): boolean {
    const slot = (random & 7) || (random & 8)
    if (this.slots[slot] !== undefined || enemySlotOccupied(4 + Math.floor(slot / 3))) return false
    this.slots[slot] = new Hammer(typeof owner === 'function' ? owner : () => owner)
    return true
  }

  step(frame: number, scrollAmount: number, screenLeftX = 0, player?: MarioPlayer, spriteBases?: Uint8Array): void {
    this.visible.length = 0
    this.visibleHammers.length = 0
    this.stagedHammerOamWrites.length = 0
    const counts = emptyMiscCounts()
    this._estimateCounts = counts
    const oddFrame = (frame & 1) !== 0
    for (let i = this.slots.length - 1; i >= 0; i--) {
      const object = this.slots[i]
      if (object === undefined) continue
      const oamOffset = spriteBases === undefined ? undefined : spriteBases[Math.floor(i / 3)] + (i % 3) * 8
      if (object instanceof Hammer) {
        const airborne = object.state === 1
        const checkHit = airborne && oddFrame && !this.offscreenBitsSet && !player?.isFrozen
        const sprite = object.step(frame, screenLeftX, this.offscreenBitsSet, player)
        if (sprite === undefined) counts.hammerUnpositioned++
        else if (sprite === false) counts.hammerOffscreen++
        else if (airborne) {
          if (checkHit) counts.hammerAirborneHit++
          else counts.hammerAirborne++
        } else counts.hammerCharging++
        // Contact reads the last misc object's bits before RunHSubs overwrites them.
        if (sprite !== undefined) this.offscreenBitsSet = hasOffscreenBits(object.x - screenLeftX, object.y, 0xe8)
        // Offscreen retirement still writes both Y bytes.
        if (sprite !== undefined && oamOffset !== undefined) this.stagedHammerOamWrites.push(oamOffset)
        if (sprite === false) this.slots[i] = undefined
        else if (sprite) {
          if (oamOffset !== undefined) sprite.oamOffset = oamOffset
          this.visibleHammers.push(sprite)
        }
      } else if (!object.tick(frame, scrollAmount)) {
        this.slots[i] = undefined
        counts.coinExpired++
      } else {
        this.offscreenBitsSet = hasOffscreenBits(object.x - screenLeftX, object.y, 0xe8)
        const sprite: JumpingCoinSprite = { x: object.x, y: object.y, spinFrame: object.state === 1 ? (frame >> 1) & 3 : undefined }
        if (oamOffset !== undefined) sprite.oamOffset = oamOffset
        this.visible.push(sprite)
        counts.coin++
      }
    }
  }
}

function emptyMiscCounts(): MiscEstimateCounts {
  return {
    hammerUnpositioned: 0, hammerOffscreen: 0, hammerAirborneHit: 0, hammerAirborne: 0,
    hammerCharging: 0, coinExpired: 0, coin: 0,
  }
}
