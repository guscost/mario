/**
 * Floating score popups (`FloateyNumbersRoutine` / `SetupFloateyNumber` in
 * `docs/SMBDIS_ASM.txt`): rises for 48 frames (`$30`) and awards points or
 * 1-UP when the countdown passes `$2b`.
 */
export const EXTRA_LIFE_CODE = 0x0b
export const ENEMY_POINTS = [0, 100, 200, 400, 500, 800, 1000, 2000, 4000, 5000, 8000]
export const KICK_POINTS = [10, 6, 4]

export interface ScorePopupSprite {
  x: number
  y: number
  scoreCode: number
}

export class FloatingScore {
  private ticks = 0x30

  constructor(
    private readonly x: number, private y: number, private readonly scoreCode: number,
    private onAward?: (scoreCode: number) => void,
  ) {
    this.y &= 0xff
  }

  get awardCodeThisTick(): number | undefined {
    return this.ticks === 0x2b ? this.scoreCode : undefined
  }

  setAwardHandler(onAward?: (scoreCode: number) => void): void {
    this.onAward = onAward
  }

  step(): ScorePopupSprite | undefined {
    if (this.ticks === 0) return undefined

    const award = this.awardCodeThisTick
    if (award !== undefined) this.onAward?.(award)
    this.ticks--
    const rising = this.y >= 0x18
    if (rising) this.y--
    // Below the rise cutoff the comparison leaves a borrow for the sprite's Y subtraction.
    return { x: this.x, y: (this.y - (rising ? 8 : 9)) & 0xff, scoreCode: this.scoreCode }
  }
}
