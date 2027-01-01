/**
 * CHR-ROM tile decoding.
 *
 * Each 8x8 tile is stored as 16 bytes: 8 bytes of bitplane 0 (low bit) followed by
 * 8 bytes of bitplane 1 (high bit). The MSB of each byte is the leftmost pixel.
 * Combining the two bitplanes yields a 2-bit palette index (0-3) per pixel.
 *
 * The full CHR-ROM is 8192 bytes = 512 tiles, organized as two 256-tile banks:
 *   - Bank 0 (flat tile index 0-255):   PPU pattern table 0, $0000-$0FFF (sprites in SMB)
 *   - Bank 1 (flat tile index 256-511): PPU pattern table 1, $1000-$1FFF (background in SMB)
 *
 * Background metatile graphics tables (Palette0_MTiles etc.) store raw tile IDs
 * relative to bank 1, so callers must add BG_TILE_BANK_OFFSET to get the flat index.
 */
import { chrBytes, getChrRevision, isChrLoaded } from './constants/chrBytes'

const TILE_SIZE_BYTES = 16
const TILE_W = 8
const TILE_H = 8
const TILE_PIXELS = TILE_W * TILE_H
const CHR_TILE_COUNT = 512

export const BG_TILE_BANK_OFFSET = 256

const decodedChrPixels = new Uint8Array(CHR_TILE_COUNT * TILE_PIXELS)
const decodedTileBlank = new Uint8Array(CHR_TILE_COUNT)
const tileViews: readonly Uint8Array[] = Array.from(
  { length: CHR_TILE_COUNT },
  (_, index) => decodedChrPixels.subarray(index * TILE_PIXELS, (index + 1) * TILE_PIXELS),
)
const emptyTile = new Uint8Array(TILE_PIXELS)
let cachedRevision = -1

function syncDecodedChr(): void {
  if (!isChrLoaded()) {
    throw new Error('CHR-ROM has not been loaded yet')
  }
  const revision = getChrRevision()
  if (cachedRevision === revision) return
  for (let tileIndex = 0; tileIndex < CHR_TILE_COUNT; tileIndex++) {
    const base = tileIndex * TILE_SIZE_BYTES
    const dstBase = tileIndex * TILE_PIXELS
    let nonZero = 0
    for (let row = 0; row < TILE_H; row++) {
      const plane0 = chrBytes[base + row]
      const plane1 = chrBytes[base + TILE_H + row]
      nonZero |= plane0 | plane1
      const rowBase = dstBase + (row << 3)
      decodedChrPixels[rowBase] = ((plane0 >> 7) & 1) | (((plane1 >> 7) & 1) << 1)
      decodedChrPixels[rowBase + 1] = ((plane0 >> 6) & 1) | (((plane1 >> 6) & 1) << 1)
      decodedChrPixels[rowBase + 2] = ((plane0 >> 5) & 1) | (((plane1 >> 5) & 1) << 1)
      decodedChrPixels[rowBase + 3] = ((plane0 >> 4) & 1) | (((plane1 >> 4) & 1) << 1)
      decodedChrPixels[rowBase + 4] = ((plane0 >> 3) & 1) | (((plane1 >> 3) & 1) << 1)
      decodedChrPixels[rowBase + 5] = ((plane0 >> 2) & 1) | (((plane1 >> 2) & 1) << 1)
      decodedChrPixels[rowBase + 6] = ((plane0 >> 1) & 1) | (((plane1 >> 1) & 1) << 1)
      decodedChrPixels[rowBase + 7] = (plane0 & 1) | ((plane1 & 1) << 1)
    }
    decodedTileBlank[tileIndex] = nonZero === 0 ? 1 : 0
  }
  cachedRevision = revision
}

/** Returns the flat 512*64 decoded 2-bit CHR pixel buffer (`tileIndex * 64 + row * 8 + col`). */
export function ensureDecodedChrPixels(): Uint8Array {
  syncDecodedChr()
  return decodedChrPixels
}

/** Returns a 512-byte table where entry `i` is 1 when all 64 pixels of tile `i` are transparent (0). */
export function ensureDecodedTileBlankFlags(): Uint8Array {
  syncDecodedChr()
  return decodedTileBlank
}

/** Decodes a tile (by flat index 0-511) into a 64-byte array of 2-bit palette indices (row-major). */
export function decodeTile(tileIndex: number): Uint8Array {
  syncDecodedChr()
  return tileViews[tileIndex] ?? emptyTile
}
