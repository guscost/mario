/**
 * Player fireballs (`ProcFireball_Bubble` / `FireballObjCore` in
 * `docs/SMBDIS_ASM.txt`): two alternating projectile slots with terrain bounce,
 * explosion frames, offscreen erasure, and even-frame enemy hitbox checks.
 */
import type { BlockBuffer } from './blockBuffer'
import { Sfx_Bump } from './constants/bitmasks'
import { B_Button } from './constants/gameConstants'
import type { EnemySystem } from './enemies'
import { DEFAULT_GLITCH_TOGGLES, type GlitchToggles } from './glitches'
import { blocksEnemy } from './metatileResolver'
import { imposeGravity, moveObjectHorizontally } from './objectMotion'
import { PlayerState, type MarioPlayer } from './player'
import { DEFAULT_NMI_ESTIMATE_PARAMS, type FireballEstimateCounts, type NmiEstimateParams } from './nmiEstimate'

export type FireballSprite = (
  | { kind: 'fireball'; x: number; y: number; alternate: boolean; flip: boolean }
  | { kind: 'explosion'; x: number; y: number; frame: number }
) & { oamOffset?: number }

// Facing $00 and $03 read the LDA #$18 and STX zp opcodes outside FireballXSpdData.
const launchSpeedsByFacing = [0xa9 - 0x100, 0x40, -0x40, 0x86 - 0x100]

class Fireball {
  state = 0
  x = 0
  y = 0
  xSpeed = 0
  ySpeed = 0
  xPositionFraction = 0
  yPositionFraction = 0
  yMoveForce = 0
  bouncedOnLastStep = false
  private bouncing = false

  launch(player: MarioPlayer): void {
    const xSpeed = launchSpeedsByFacing[player.facingBits]
    if (xSpeed === undefined) throw new RangeError(`Unsupported fireball facing byte: ${player.facingBits}`)
    // FireballObjCore reuses the slot's motion fractions and bounce latch.
    this.state = 1
    this.x = player.x + 4
    this.y = player.y
    this.xSpeed = xSpeed
    this.ySpeed = 4
  }

  step(blocks: BlockBuffer, scrollX: number, frame: number, player: MarioPlayer): FireballSprite | undefined {
    this.bouncedOnLastStep = false
    if (this.state === 0) return
    if (this.state >= 0x80) {
      const explosionFrame = (this.state++ & 0x07) >> 1
      if (explosionFrame < 3) return { kind: 'explosion', x: this.x, y: this.y, frame: explosionFrame }
      this.state = 0
      return
    }

    imposeGravity(this, 0x50, 3)
    moveObjectHorizontally(this)
    const { x, y } = this
    const screenX = x - scrollX
    const metatile = (y & 0xff) >= 0x18 ? blocks.readProbeByteAtPixel(x + 4, y + 8) : undefined
    if (metatile !== undefined && blocksEnemy(metatile)) {
      if (this.ySpeed < 0 || this.bouncing) {
        this.state = 0x80
        player.queueSquareOneCue(Sfx_Bump)
      } else {
        this.ySpeed = -3
        this.y &= ~7
        this.bouncing = true
        this.bouncedOnLastStep = true
      }
    } else {
      this.bouncing = false
    }

    // FBall_OffscreenBits & $cc uses the pre-snap position, but erases after the terrain probe.
    if (screenX <= 0 || screenX >= 248 || y <= -8 || y >= 240) {
      this.state = 0
      return
    }

    // The impact tick still draws the ordinary projectile at its pre-snap position.
    return { kind: 'fireball', x, y, alternate: (frame & 4) !== 0, flip: (frame & 8) !== 0 }
  }
}

export interface FireballSlotState {
  xPositionFraction: number
  yPositionFraction: number
  yMoveForce: number
}

export class FireballSystem {
  private readonly slots = [new Fireball(), new Fireball()]
  private readonly visible: FireballSprite[] = []
  private _spriteScrollX = 0
  private _estimateCounts: FireballEstimateCounts = emptyFireballCounts()
  private counter = 0
  private previousBHeld = false

  constructor(
    private readonly blocks: BlockBuffer,
    private readonly enemies?: Pick<EnemySystem, 'hitByFireball'> & Partial<Pick<EnemySystem, 'checkFireballHit'>>,
    initialSlotStates?: readonly FireballSlotState[],
    // Retained for API compatibility; the engine prices `estimateCounts`.
    _params: NmiEstimateParams = DEFAULT_NMI_ESTIMATE_PARAMS,
    private readonly glitches: Readonly<Pick<GlitchToggles, 'alternatingFrameCollisions'>> = DEFAULT_GLITCH_TOGGLES,
  ) {
    if (initialSlotStates) {
      for (let i = 0; i < 2; i++) {
        const state = initialSlotStates[i]
        if (state) {
          this.slots[i].xPositionFraction = state.xPositionFraction
          this.slots[i].yPositionFraction = state.yPositionFraction
          this.slots[i].yMoveForce = state.yMoveForce
        }
      }
    }
  }

  getSlotStates(): FireballSlotState[] {
    return this.slots.map(s => ({
      xPositionFraction: s.xPositionFraction,
      yPositionFraction: s.yPositionFraction,
      yMoveForce: s.yMoveForce,
    }))
  }

  get counterByte(): number {
    return this.counter
  }

  clearCounter(): void {
    this.counter = 0
  }

  get sprites(): readonly FireballSprite[] {
    return this.visible
  }

  get spriteScrollX(): number {
    return this._spriteScrollX
  }

  get secondSlotY(): number {
    return this.slots[1].y
  }

  /** Work counts for the last step; the engine prices them (see `nmiEstimate.ts`). */
  get estimateCounts(): FireballEstimateCounts {
    return this._estimateCounts
  }

  hideSprites(): void {
    this.visible.length = 0
  }

  step(
    frame: number, scrollX: number, sampledButtons: number | undefined, player: MarioPlayer,
    spriteOffsets?: { fireball: Uint8Array; explosion: Uint8Array },
  ): void {
    this._spriteScrollX = scrollX
    let bPressed = false
    if (sampledButtons !== undefined) {
      const bHeld = (sampledButtons & B_Button) !== 0
      bPressed = bHeld && !this.previousBHeld
      this.previousBHeld = bHeld
    }
    this.hideSprites()
    const counts = emptyFireballCounts()
    this._estimateCounts = counts
    // Non-fiery Mario skips both slot updates; no fireball sprites are composed this tick.
    if (!player.isFiery) {
      counts.nonFiery = true
      return
    }

    const nextSlot = this.counter & 1
    const slot = this.slots[nextSlot]
    let spawnedSlot = -1
    if (bPressed && !player.isFrozen && !player.isCrouching
      && player.state !== PlayerState.Climbing && player.y >= 0 && player.y < 0x100 && slot.state === 0) {
      spawnedSlot = nextSlot
      slot.launch(player)
      player.startFireballThrow()
      this.counter = (this.counter + 1) & 0xff
      counts.spawned++
    }

    const checkHit = !this.glitches.alternatingFrameCollisions || (frame & 1) === 0
    for (const [index, fireball] of this.slots.entries()) {
      const prevState = fireball.state
      const sprite = fireball.step(this.blocks, scrollX, frame, player)
      let hit = false
      if (sprite?.kind === 'fireball' && fireball.state === 1 && checkHit) {
        const result = this.enemies?.checkFireballHit?.(sprite.x, sprite.y, scrollX, player.x)
        if (result !== undefined) {
          hit = result.hit
          counts.hitCheckRuns += result.counts.hitCheckRuns
          counts.hitCheckPlatform += result.counts.hitCheckPlatform
          counts.hitCheckFlattened += result.counts.hitCheckFlattened
          counts.hitCheckMasked += result.counts.hitCheckMasked
          counts.hitCheckLeft += result.counts.hitCheckLeft
          counts.hitCheckRight += result.counts.hitCheckRight
          counts.hitCheckOverlap += result.counts.hitCheckOverlap
        } else if (this.enemies?.hitByFireball(sprite.x, sprite.y, scrollX, player.x)) {
          hit = true
          counts.hitCheckFallback++
        }
        if (hit) fireball.state = 0x80
      }
      if (prevState >= 0x80) {
        if (fireball.state === 0) counts.explosionDone++
        else counts.explosionActive++
      } else if (prevState === 1) {
        if (fireball.state === 0) counts.erased++
        else counts.active++
        if (fireball.bouncedOnLastStep) counts.bounced++
        if (index === spawnedSlot) counts.spawnedActive++
        if (hit) counts.hit++
      }
      if (sprite !== undefined) {
        if (spriteOffsets) sprite.oamOffset = spriteOffsets[sprite.kind][index]
        this.visible.push(sprite)
      }
    }
  }
}

function emptyFireballCounts(): FireballEstimateCounts {
  return {
    nonFiery: false, spawned: 0, explosionActive: 0, explosionDone: 0, active: 0, bounced: 0, erased: 0,
    spawnedActive: 0, hit: 0, hitCheckRuns: 0, hitCheckPlatform: 0, hitCheckFlattened: 0,
    hitCheckMasked: 0, hitCheckLeft: 0, hitCheckRight: 0, hitCheckOverlap: 0, hitCheckFallback: 0,
  }
}
