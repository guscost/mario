/**
 * Tracks `VRAM_Buffer1_Offset` (`$0300` in `docs/SMBDIS_ASM.txt`), excluding
 * its trailing `$00` terminator, to reproduce hardware contention between
 * block/HUD/palette writes and `ColorRotation` / `BlockObjMT_Updater`.
 */
export class VramBuffer1Budget {
  offset = 0
  hasScoreWrite = false
  hasCoinWrite = false
  hasTimerWrite = false
  pendingPlayerPalette?: boolean

  clear(): void {
    this.offset = 0
    this.hasScoreWrite = this.hasCoinWrite = this.hasTimerWrite = false
    this.pendingPlayerPalette = undefined
  }

  addTilePairWrites(): void {
    this.offset += 2 * (3 + 2)
  }

  addScoreAndCoinWrite(): void {
    this.offset += (3 + 6) + (3 + 2)
    this.hasScoreWrite = this.hasCoinWrite = true
  }

  addScoreAndTimerWrite(): void {
    this.offset += (3 + 6) + (3 + 3)
    this.hasScoreWrite = this.hasTimerWrite = true
  }

  addTimerWrite(): void {
    this.offset += 3 + 3
    this.hasTimerWrite = true
  }

  addPlayerPaletteWrite(fiery: boolean): void {
    this.offset += 3 + 4
    this.pendingPlayerPalette = fiery
  }

  tryAddColorWrite(): boolean {
    if (this.offset >= 0x31) return false
    this.offset += 3 + 4
    return true
  }
}
