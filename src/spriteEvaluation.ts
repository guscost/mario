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

export const SPRITE_ZERO_ENTRY = { oamOffset: 0, y: 0x18 } as const

export function evaluateSpriteScanlines(entries: readonly SpriteEntry[], maxSpritesPerScanline = 8): Uint8Array {
  const admitted = new Uint8Array(64)
  const counts = new Uint8Array(VISIBLE_SCANLINES)
  for (const { oamOffset, y } of entries.slice().sort((a, b) => a.oamOffset - b.oamOffset)) {
    for (let row = 0; row < 8 && y + row < counts.length; row++) {
      const scanline = y + row
      if (scanline < 0 || (maxSpritesPerScanline > 0 && counts[scanline] >= maxSpritesPerScanline)) continue
      counts[scanline]++
      admitted[oamOffset >> 2] |= 1 << row
    }
  }
  return admitted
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
