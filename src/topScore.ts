/**
 * Top score (docs/SMBDIS_ASM.txt `TopScoreDisplay` $07d7-$07dc,
 * `UpdateTopScore` / `TopScoreCheck`) and warm-boot retention on reset
 * (the `Start` warm-boot check: six digits each 0-9 plus the $a5
 * `WarmBootValidation` signature at $07ff).
 */

export const WARM_BOOT_VALIDATION = 0xa5

export class TopScoreStore {
  private digits = new Uint8Array(6)
  private warmBootSignature = false

  /** UpdateTopScore: keep the higher of the two players' scores. */
  update(marioScore: number, luigiScore: number): void {
    if (marioScore > this.value) this.set(marioScore)
    if (luigiScore > this.value) this.set(luigiScore)
    this.warmBootSignature = true
  }

  get value(): number {
    let tens = 0
    for (const digit of this.digits) tens = tens * 10 + digit
    return tens * 10
  }

  get warmBootValid(): boolean {
    return this.warmBootSignature
  }

  /** Reset: a warm boot preserves the top score only if every digit is 0-9 and the signature matches. */
  reset(): void {
    if (!this.warmBootSignature || this.digits.some(digit => digit > 9)) this.digits.fill(0)
  }

  private set(score: number): void {
    const tens = Math.min(Math.floor(score / 10), 999999)
    const text = String(tens).padStart(6, '0')
    for (let i = 0; i < 6; i++) this.digits[i] = Number(text[i])
  }
}
