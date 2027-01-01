/**
 * Hardware PPU per-scanline sprite evaluation: admits up to 8 8x8 OAM sprite
 * entries per scanline (in ascending OAM address order, starting with Sprite 0
 * at `$0200`) and drops lower-priority sprite scanlines when exceeded.
 */
export interface SpriteEntry {
  oamOffset: number
  y: number
}

const VISIBLE_SCANLINES = 240
const scratchCounts = new Uint8Array(VISIBLE_SCANLINES)

export const SPRITE_ZERO_ENTRY = { oamOffset: 0, y: 0x18 } as const

/**
 * Zero-allocation scanline evaluator operating on parallel `offsets`/`ys`
 * buffers (`0..count-1`), sorting entries stably in ascending OAM order and
 * populating `admitted` (`Uint8Array(64)`).
 */
export function evaluatePackedSpriteScanlines(
  offsets: Int16Array,
  ys: Int16Array,
  count: number,
  maxSpritesPerScanline: number,
  admitted: Uint8Array,
  counts: Uint8Array = scratchCounts,
): Uint8Array {
  admitted.fill(0)
  counts.fill(0)
  // Stable insertion sort by ascending oamOffset (typical count is 10..45).
  for (let i = 1; i < count; i++) {
    const keyOffset = offsets[i]
    const keyY = ys[i]
    let j = i - 1
    while (j >= 0 && offsets[j] > keyOffset) {
      offsets[j + 1] = offsets[j]
      ys[j + 1] = ys[j]
      j--
    }
    offsets[j + 1] = keyOffset
    ys[j + 1] = keyY
  }
  for (let i = 0; i < count; i++) {
    const slot = offsets[i] >> 2
    const y = ys[i]
    const rowEnd = y + 8 < VISIBLE_SCANLINES ? 8 : VISIBLE_SCANLINES - y
    for (let row = y < 0 ? -y : 0; row < rowEnd; row++) {
      const scanline = y + row
      if (maxSpritesPerScanline > 0 && counts[scanline] >= maxSpritesPerScanline) continue
      counts[scanline]++
      admitted[slot] |= 1 << row
    }
  }
  return admitted
}

export function evaluateSpriteScanlines(entries: readonly SpriteEntry[], maxSpritesPerScanline = 8): Uint8Array {
  const n = entries.length
  const offsets = new Int16Array(n)
  const ys = new Int16Array(n)
  for (let i = 0; i < n; i++) {
    offsets[i] = entries[i].oamOffset
    ys[i] = entries[i].y
  }
  return evaluatePackedSpriteScanlines(offsets, ys, n, maxSpritesPerScanline, new Uint8Array(64))
}

export function playerSpriteEntries(y: number, visible: boolean): SpriteEntry[] {
  const entries: SpriteEntry[] = []
  if (!visible) return entries
  // RenderPlayerSub writes all four pairs, including blank tiles.
  for (let row = 0; row < 4; row++) {
    const origin = y + row * 8
    if (origin < 0 || origin >= VISIBLE_SCANLINES) continue
    const pair = 4 + row * 8
    entries.push({ oamOffset: pair, y: origin }, { oamOffset: pair + 4, y: origin })
  }
  return entries
}

export function spritePairEntries(oamOffset: number | undefined, firstY: number, secondY = firstY): SpriteEntry[] {
  if (oamOffset === undefined) return []
  const entries: SpriteEntry[] = []
  const first = firstY & 0xff
  const second = secondY & 0xff
  if (first < VISIBLE_SCANLINES) entries.push({ oamOffset, y: first })
  if (second < VISIBLE_SCANLINES) entries.push({ oamOffset: oamOffset + 4, y: second })
  return entries
}

export function normalEnemyEntries(
  base: number, x: number, y: number, replacedPairs: readonly number[], offscreenY = y, wrapY = false,
): SpriteEntry[] {
  const entries: SpriteEntry[] = []
  if (offscreenY < -7) return entries
  for (let row = 0; row < 3; row++) {
    const pair = base + row * 8
    const rowY = y + row * 8
    const origin = wrapY ? rowY & 0xff : rowY
    if (origin < 0 || origin >= VISIBLE_SCANLINES || offscreenY + row * 8 >= 0xf8 || replacedPairs.includes(pair)) continue
    if (x > 0 && x < 256) entries.push({ oamOffset: pair, y: origin })
    if (x >= -7 && x <= 247) entries.push({ oamOffset: pair + 4, y: origin })
  }
  return entries
}
