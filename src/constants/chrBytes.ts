/**
 * CHR-ROM buffer (`$0000-$1fff`) and `TitleScreenData` slice (`$1ec0`),
 * populated at startup by extracting the 8KB CHR bank from the iNES ROM.
 */
export const CHR_ROM_SIZE = 0x2000
export const TITLE_SCREEN_DATA_OFFSET = 0x1ec0
export const TITLE_SCREEN_DATA_LENGTH = 0x13a

/**
 * 8KB CHR-ROM buffer (pattern table 0 at $0000-$0FFF for sprites, pattern
 * table 1 at $1000-$1FFF for background, with TitleScreenData at $1ec0).
 * Populated at startup by extracting CHR-ROM from the NES ROM.
 */
export const chrBytes = new Uint8Array(CHR_ROM_SIZE)

/**
 * Title-screen VRAM buffer view into CHR-ROM at $1ec0 (TitleScreenDataOffset),
 * matching DrawTitleScreen's $13a-byte copy terminated by $00.
 */
export const TitleScreenData = chrBytes.subarray(
  TITLE_SCREEN_DATA_OFFSET,
  TITLE_SCREEN_DATA_OFFSET + TITLE_SCREEN_DATA_LENGTH,
)

let chrRevision = 0

export function getChrRevision(): number {
  return chrRevision
}

export function isChrLoaded(): boolean {
  return chrRevision > 0
}

export function loadChrBytes(bytes: Uint8Array): void {
  if (bytes.length !== CHR_ROM_SIZE) {
    throw new RangeError(`Expected ${CHR_ROM_SIZE} bytes of CHR-ROM, got ${bytes.length}`)
  }
  chrBytes.set(bytes)
  chrRevision++
}
