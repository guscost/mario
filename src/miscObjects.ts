/**
 * Miscellaneous object pool (`MiscObjectsCore` in `docs/SMBDIS_ASM.txt`):
 * 9 shared slots (`$00-$05` for Hammer Bro / Bowser hammers, `$06-$08` for
 * block-spawned jumping coins) with shared `Misc_OffscreenBits` contact gating.
 */
import { Right_Dir } from './constants/gameConstants'
import { DEFAULT_GLITCH_TOGGLES, type GlitchToggles } from './glitches'
import { imposeGravity, moveObjectHorizontally } from './objectMotion'
import { boxesOverlap, type CollisionBox, type MarioPlayer } from './player'
import { DEFAULT_NMI_ESTIMATE_PARAMS, type MiscEstimateCounts, type NmiEstimateParams } from './nmiEstimate'

export interface JumpingCoinSprite {
  x: number
  y: number
  spinFrame?: number
  oamOffset?: number
}

interface MiscSlotResidue {
  x: number
  xPositionFraction: number
  yPositionFraction: number
  yMoveForce: number
  collisionFlag: boolean
}

class JumpingCoin {
  ySpeed = -5
  yPositionFraction: number
  yMoveForce: number
  state = 1

  constructor(public x: number, public y: number, residue: MiscSlotResidue) {
    this.yPositionFraction = residue.yPositionFraction
    this.yMoveForce = residue.yMoveForce
  }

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

/**
 * GetMiscBoundBox adds 9 (SprObj_BoundBoxCtrl offset) instead of 13
 * (SprObject_PageLoc/X_Pos offset) before CheckRightScreenBBox, so slots 0-3
 * test Block_PageLoc/X_Pos[0..3] and slots 4-8 test Misc_PageLoc/X_Pos[slot-4]
 * against the screen midpoint when clamping horizontal bounding-box edges.
 */
function buildMiscCollisionBox(hammerX: number, hammerY: number, screenLeftX: number, refX: number): CollisionBox {
  let ulX = (hammerX - screenLeftX) & 0xff
  let drX = (ulX + 8) & 0xff
  const midX = (screenLeftX + 0x80) & 0xffff
  if ((refX & 0xffff) < midX) {
    if (ulX >= 0xa0) {
      if (drX >= 0x80) drX = 0
      ulX = 0
    }
  } else if (drX < 0x80) {
    if (ulX < 0x80) ulX = 0xff
    drX = 0xff
  }
  return { left: screenLeftX + ulX, right: screenLeftX + drX, top: hammerY, bottom: hammerY + 8 }
}

class Hammer {
  state = 0x10
  private collisionBox?: CollisionBox
  private boxScreenLeftX = 0
  private positioned = false
  x: number
  y = 0
  xSpeed = 0
  ySpeed = 0
  xPositionFraction: number
  yPositionFraction: number
  yMoveForce: number

  constructor(private readonly readOwner: () => HammerOwner, private readonly residue: MiscSlotResidue) {
    this.x = residue.x
    this.xPositionFraction = residue.xPositionFraction
    this.yPositionFraction = residue.yPositionFraction
    this.yMoveForce = residue.yMoveForce
  }

  step(
    frame: number, screenLeftX: number, offscreenBitsSet: boolean, refX: number, player?: MarioPlayer,
    checkContact = (frame & 1) !== 0,
  ): HammerSprite | false | undefined {
    if (!player?.isFrozen) {
      if (this.state === 1) {
        imposeGravity(this, 0x10, 4)
        moveObjectHorizontally(this)
        if (checkContact && !offscreenBitsSet && this.collisionBox && player) {
          const box = this.collisionBox
          const scroll = screenLeftX - this.boxScreenLeftX
          const overlap = boxesOverlap({ ...box, left: box.left + scroll, right: box.right + scroll },
            player.collisionBoxForLateContact(screenLeftX), true)
          if (overlap) {
            if (!this.residue.collisionFlag) {
              this.residue.collisionFlag = true
              this.xSpeed = -this.xSpeed
              player.takeEnemyHit()
            }
          } else {
            this.residue.collisionFlag = false
          }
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
      this.residue.x = this.x
      this.residue.xPositionFraction = this.xPositionFraction
      this.residue.yPositionFraction = this.yPositionFraction
      this.residue.yMoveForce = this.yMoveForce
    }
    const x = this.x - screenLeftX
    if (!this.positioned) return
    // DrawHammer's $fc mask allows the last seven pixels of the page above the screen.
    if (hasOffscreenBits(x, this.y, 0xf8)) return false
    this.boxScreenLeftX = screenLeftX
    this.collisionBox = buildMiscCollisionBox(this.x, this.y, screenLeftX, refX)
    return { x: this.x, y: this.y, pose: this.state === 1 && !player?.isFrozen ? (frame >> 2) & 3 : 0 }
  }
}

export class MiscObjects {
  private readonly slots = new Array<JumpingCoin | Hammer | undefined>(9).fill(undefined)
  private readonly hammerOwnerSlots = new Uint8Array(this.slots.length)
  private lastCoinSlot = 0
  private readonly slotResidue: MiscSlotResidue[] = Array.from({ length: 9 }, () => ({
    x: 0, xPositionFraction: 0, yPositionFraction: 0, yMoveForce: 0, collisionFlag: false,
  }))
  private offscreenBitsSet = false
  private readonly visible: JumpingCoinSprite[] = []
  private readonly visibleHammers: HammerSprite[] = []
  private readonly stagedHammerOamWrites: number[] = []
  private _estimateCounts: MiscEstimateCounts = emptyMiscCounts()

  constructor(
    // Retained for API compatibility; the engine prices `estimateCounts`.
    _params: NmiEstimateParams = DEFAULT_NMI_ESTIMATE_PARAMS,
    private readonly blockSlotX: readonly number[] = [0, 0, 0, 0],
    private readonly glitches: Readonly<Pick<GlitchToggles, 'alternatingFrameCollisions'>> = DEFAULT_GLITCH_TOGGLES,
  ) {}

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

  readProbeSpillByte(address: number): number | undefined {
    if (address >= 0x06ae && address <= 0x06b6) return this.hammerOwnerSlots[address - 0x06ae]
    if (address === 0x06b7) return this.lastCoinSlot
    if (address >= 0x06be && address <= 0x06c6) return Number(this.slotResidue[address - 0x06be].collisionFlag)
  }

  spawnCoin(blockX: number, blockY: number): void {
    // FindEmptyMiscSlot scans slots 8 through 6, overwriting 8 only if all are occupied.
    const free = this.slots.lastIndexOf(undefined)
    const slot = free >= 6 ? free : 8
    this.lastCoinSlot = slot
    const residue = this.slotResidue[slot]
    residue.x = blockX + 5
    this.slots[slot] = new JumpingCoin(residue.x, blockY - 16, residue)
  }

  spawnHammer(owner: HammerOwner | (() => HammerOwner), random: number, enemySlotOccupied: (slot: number) => boolean, ownerSlot = 0): boolean {
    const slot = (random & 7) || (random & 8)
    if (this.slots[slot] !== undefined || enemySlotOccupied(4 + Math.floor(slot / 3))) return false
    this.hammerOwnerSlots[slot] = ownerSlot
    this.slots[slot] = new Hammer(typeof owner === 'function' ? owner : () => owner, this.slotResidue[slot])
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
        const checkContact = !this.glitches.alternatingFrameCollisions || oddFrame
        const checkHit = airborne && oddFrame && !this.offscreenBitsSet && !player?.isFrozen
        const refX = i < 4 ? (this.blockSlotX[i] ?? 0) : this.slotResidue[i - 4].x
        const sprite = object.step(frame, screenLeftX, this.offscreenBitsSet, refX, player, checkContact)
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
      } else {
        const alive = object.tick(frame, scrollAmount)
        const residue = this.slotResidue[i]
        residue.x = object.x
        residue.yPositionFraction = object.yPositionFraction
        residue.yMoveForce = object.yMoveForce
        if (!alive) {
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
}

function emptyMiscCounts(): MiscEstimateCounts {
  return {
    hammerUnpositioned: 0, hammerOffscreen: 0, hammerAirborneHit: 0, hammerAirborne: 0,
    hammerCharging: 0, coinExpired: 0, coin: 0,
  }
}
