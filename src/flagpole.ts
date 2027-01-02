/**
 * End-of-level flagpole (`FlagpoleRoutine` / `FlagpoleSlide` in
 * `docs/SMBDIS_ASM.txt`): computes grab height score tier (100-5000 pts) and
 * steps the descending flag and rising score popup sprites in lockstep.
 */
import { Down_Dir } from './constants/gameConstants'
import { FlagpoleScoreDigits, FlagpoleScoreMods } from './constants/gameTimers'

const SCORE_HEIGHTS = [0x00, 0x22, 0x50, 0x68, 0x90]

export type FlagpolePhase = 'waiting' | 'sliding' | 'finished'

export interface FlagpoleSprite {
  x: number
  y: number
  oamOffset: number
  score?: { index: number; y: number }
}

export class Flagpole {
  phase: FlagpolePhase = 'waiting'
  flagY = 0x30
  scoreY = 0xb0
  scoreIndex = 0
  score = 0
  private flagFraction = 0
  private scoreFraction = 0

  constructor(readonly x: number) {}

  sprite(scrollX: number, oamOffset: number): FlagpoleSprite {
    return { x: this.x - 8 - scrollX, y: this.flagY, oamOffset,
      score: this.phase === 'waiting' ? undefined : { index: this.scoreIndex, y: this.scoreY } }
  }

  grab(playerY: number): void {
    if (this.phase !== 'waiting') return
    let index = SCORE_HEIGHTS.length - 1
    while (index > 0 && playerY < SCORE_HEIGHTS[index]) index--
    this.scoreIndex = index
    this.phase = 'sliding'
  }

  slideButtons(playerY: number): number {
    return this.phase === 'sliding' && playerY < 0x9e ? Down_Dir : 0
  }

  step(playerY: number, yPositionFraction = this.flagFraction, allowBaseClipSkip = true): number {
    if (this.phase !== 'sliding') return yPositionFraction
    if (this.flagY >= 0xaa || (allowBaseClipSkip && playerY >= 0xa2)) {
      const index = this.scoreIndex
      this.score = FlagpoleScoreMods[index] * 10 ** (6 - FlagpoleScoreDigits[index])
      this.phase = 'finished'
      return yPositionFraction
    }

    const flagFraction = yPositionFraction + 0xff
    this.flagFraction = flagFraction & 0xff
    this.flagY += 1 + (flagFraction >> 8)
    const scoreFraction = this.scoreFraction - 0xff
    this.scoreFraction = scoreFraction & 0xff
    this.scoreY -= scoreFraction < 0 ? 2 : 1
    return this.flagFraction
  }
}
