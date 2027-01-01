/**
 * Underwater air bubbles (`AirBubbleSub`, `SetupBubble`, `DrawBubble` in
 * `docs/SMBDIS_ASM.txt`): up to three rising bubble slots seeded from
 * `PseudoRandomBitReg` low bits during water areas.
 */
import type { MarioPlayer } from './player'

const BUBBLE_INACTIVE_Y = 0xf8
const bubbleRise = [0xff, 0x50]
const bubbleDelays = [0x40, 0x20]

export type BubbleOrigin = Pick<MarioPlayer, 'x' | 'y' | 'facingLeft'>

export interface BubbleSprite {
  x: number
  y: number
  oamOffset?: number
}

interface BubbleSlot extends BubbleSprite {
  fraction: number
}

export class AirBubbles {
  private readonly slots: BubbleSlot[] = Array.from({ length: 3 }, () => ({ x: 0, y: 0, fraction: 0 }))
  private readonly visible: BubbleSprite[] = []
  private timer = 0x04
  private firstPass = true

  constructor(private readonly randomLowBit: (byteIndex: number) => number, entrance: BubbleOrigin) {
    // Entrance_GameTimerSetup uses slot 0 and reads $f9/$04 via the jump table's stale $07.
    this.positionBubble(this.slots[0], entrance)
    this.moveBubble(this.slots[0], 0xf9)
  }

  get sprites(): readonly BubbleSprite[] {
    return this.visible
  }

  step(player: BubbleOrigin, scrollX: number, timersRunning: boolean, spriteOffsets?: Uint8Array): void {
    if (!this.firstPass && timersRunning && this.timer > 0) this.timer--
    this.firstPass = false
    this.visible.length = 0
    for (let slot = this.slots.length - 1; slot >= 0; slot--) {
      const bubble = this.slots[slot]
      const random = this.randomLowBit(slot + 1)
      if (bubble.y === BUBBLE_INACTIVE_Y) {
        if (this.timer !== 0) continue
        this.positionBubble(bubble, player)
        this.timer = bubbleDelays[random]
      }

      this.moveBubble(bubble, bubbleRise[random])

      const x = bubble.x - scrollX
      // DrawBubble tests packed horizontal bit 3, not the live fireball mask.
      if (player.y >= 0 && player.y < 0x100 && bubble.y < 240 && x > 0 && x <= 0xff) {
        const sprite: BubbleSprite = { x, y: bubble.y }
        if (spriteOffsets) sprite.oamOffset = spriteOffsets[slot]
        this.visible.push(sprite)
      }
    }
  }

  private positionBubble(bubble: BubbleSlot, player: BubbleOrigin): void {
    // Facing right leaves carry set when adding the eight-pixel offset.
    bubble.x = player.x + (player.facingLeft ? 0 : 9)
    bubble.y = (player.y + 8) & 0xff
  }

  private moveBubble(bubble: BubbleSlot, rise: number): void {
    const fraction = bubble.fraction - rise
    bubble.fraction = fraction & 0xff
    const y = (bubble.y + (fraction >> 8)) & 0xff
    bubble.y = y < 0x20 ? BUBBLE_INACTIVE_Y : y
  }
}