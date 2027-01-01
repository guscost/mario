/**
 * Background renderer: composites a `Nametable` + resolved palettes into a
 * 256x240 `ImageData` matching the native NES PPU framebuffer resolution.
 */
import { decodeTile, ensureDecodedChrPixels, ensureDecodedTileBlankFlags } from './chrDecoder'
import { Nametable, NAMETABLE_WIDTH_TILES, NAMETABLE_HEIGHT_TILES } from './nametableModel'
import { NES_PALETTE_RGBA32, NES_PALETTE_STRING, ResolvedPalettes } from './paletteModel'

export const CANVAS_WIDTH = 256
export const CANVAS_HEIGHT = 240
const VISIBLE_WIDTH_TILES = NAMETABLE_WIDTH_TILES // one screen's worth of tile columns
const scratchBgColors32 = new Uint32Array(16)

function wrap(value: number, width: number): number {
  const remainder = value % width
  return remainder < 0 ? remainder + width : remainder
}

export function packBackgroundColors32(palettes: ResolvedPalettes, out: Uint32Array = scratchBgColors32): Uint32Array {
  for (let p = 0; p < 4; p++) {
    const pal = palettes.bg[p]
    const base = p << 2
    out[base] = NES_PALETTE_RGBA32[pal[0]]
    out[base + 1] = NES_PALETTE_RGBA32[pal[1]]
    out[base + 2] = NES_PALETTE_RGBA32[pal[2]]
    out[base + 3] = NES_PALETTE_RGBA32[pal[3]]
  }
  return out
}

export function isBackgroundPixelOpaque(nametable: Nametable, x: number, y: number): boolean {
  if (y < 0 || y >= nametable.heightTiles * 8) return false
  const chrPixels = ensureDecodedChrPixels()
  const tileX = wrap(x >> 3, nametable.widthTiles)
  const tileIndex = nametable.tiles[(y >> 3) * nametable.widthTiles + tileX]
  return chrPixels[(tileIndex << 6) | ((y & 7) << 3) | (x & 7)] !== 0
}

/**
 * Software-framebuffer equivalent of `restoreOccludedBackground`: when the
 * background pixel at `(x, y)` is opaque, restores its exact RGBA32 color into
 * `pixels32` (overwriting any lower-priority sprite pixel drawn earlier) and
 * returns `true` so the occluded front sprite skips drawing.
 */
export function occludeFramebufferSpritePixel(
  pixels32: Uint32Array,
  statusBar: Nametable,
  hudTileRows: number,
  world: Nametable,
  scrollX: number,
  bgColors32: Uint32Array,
  x: number,
  y: number,
): boolean {
  if (x < 0 || x >= CANVAS_WIDTH || y < 0 || y >= CANVAS_HEIGHT) return false
  const inHud = y < hudTileRows * 8
  const source = inHud ? statusBar : world
  if (y >= source.heightTiles * 8) return false
  const sampleX = inHud ? x : x + scrollX
  const widthTiles = source.widthTiles
  const tileX = wrap(sampleX >> 3, widthTiles)
  const tileY = y >> 3
  const tileIndex = source.tiles[tileY * widthTiles + tileX]
  const chrPixels = ensureDecodedChrPixels()
  const chrColor = chrPixels[(tileIndex << 6) | ((y & 7) << 3) | (sampleX & 7)]
  if (chrColor === 0) return false
  const attrByte = source.attribute[(tileY >> 2) * (widthTiles >> 2) + (tileX >> 2)]
  const paletteIndex = (attrByte >> (((tileY & 2) << 1) | (tileX & 2))) & 3
  pixels32[(y << 8) | x] = bgColors32[(paletteIndex << 2) | chrColor]
  return true
}

export function restoreOccludedBackground(
  ctx: Pick<CanvasRenderingContext2D, 'putImageData'>,
  background: ImageData,
  isOpaque: (x: number, y: number) => boolean,
): (x: number, y: number) => boolean {
  return (x, y) => {
    if (x < 0 || x >= background.width || y < 0 || y >= background.height || !isOpaque(x, y)) return false
    // The front sprite wins over other sprites before its background priority is applied.
    ctx.putImageData(background, 0, 0, x, y, 1, 1)
    return true
  }
}

function drawTileGridFixed32(
  pixels32: Uint32Array,
  chrPixels: Uint8Array,
  tileBlank: Uint8Array,
  bgColors32: Uint32Array,
  source: Nametable,
  tileRowStart: number,
  tileRowEnd: number,
  tileOffsetX: number,
): void {
  const tiles = source.tiles
  const attrs = source.attribute
  const widthTiles = source.widthTiles
  const attrCols = widthTiles >> 2
  for (let ty = tileRowStart; ty < tileRowEnd; ty++) {
    const tileRowBase = ty * widthTiles
    const attrRowBase = (ty >> 2) * attrCols
    const rowShiftPart = (ty & 2) << 1
    const baseScreenY = ty << 3
    for (let screenTx = 0; screenTx < VISIBLE_WIDTH_TILES; screenTx++) {
      let tx = screenTx + tileOffsetX
      if (tx >= widthTiles) tx %= widthTiles
      const tileIndex = tiles[tileRowBase + tx]
      const paletteIndex = (attrs[attrRowBase + (tx >> 2)] >> (rowShiftPart | (tx & 2))) & 3
      const palBase = paletteIndex << 2
      const screenX = screenTx << 3
      if (tileBlank[tileIndex] !== 0) {
        const c0 = bgColors32[palBase]
        for (let py = 0; py < 8; py++) {
          const dst = ((baseScreenY + py) << 8) | screenX
          pixels32[dst] = c0
          pixels32[dst + 1] = c0
          pixels32[dst + 2] = c0
          pixels32[dst + 3] = c0
          pixels32[dst + 4] = c0
          pixels32[dst + 5] = c0
          pixels32[dst + 6] = c0
          pixels32[dst + 7] = c0
        }
      } else {
        const chrBase = tileIndex << 6
        for (let py = 0; py < 8; py++) {
          const src = chrBase + (py << 3)
          const dst = ((baseScreenY + py) << 8) | screenX
          pixels32[dst] = bgColors32[palBase + chrPixels[src]]
          pixels32[dst + 1] = bgColors32[palBase + chrPixels[src + 1]]
          pixels32[dst + 2] = bgColors32[palBase + chrPixels[src + 2]]
          pixels32[dst + 3] = bgColors32[palBase + chrPixels[src + 3]]
          pixels32[dst + 4] = bgColors32[palBase + chrPixels[src + 4]]
          pixels32[dst + 5] = bgColors32[palBase + chrPixels[src + 5]]
          pixels32[dst + 6] = bgColors32[palBase + chrPixels[src + 6]]
          pixels32[dst + 7] = bgColors32[palBase + chrPixels[src + 7]]
        }
      }
    }
  }
}

function drawTileGridScrolled32(
  pixels32: Uint32Array,
  chrPixels: Uint8Array,
  tileBlank: Uint8Array,
  bgColors32: Uint32Array,
  source: Nametable,
  tileRowStart: number,
  tileRowEnd: number,
  pixelOffsetX: number,
): void {
  const tiles = source.tiles
  const attrs = source.attribute
  const widthTiles = source.widthTiles
  const attrCols = widthTiles >> 2
  const tileBase = Math.floor(pixelOffsetX / 8)
  const fracX = pixelOffsetX - tileBase * 8
  if (!Number.isInteger(fracX)) {
    for (let ty = tileRowStart; ty < tileRowEnd; ty++) {
      const tileRowBase = ty * widthTiles
      const attrRowBase = (ty >> 2) * attrCols
      const rowShiftPart = (ty & 2) << 1
      const baseScreenY = ty << 3
      for (let strip = 0; strip < VISIBLE_WIDTH_TILES + 1; strip++) {
        const tx = (tileBase + strip) % widthTiles
        const tileIndex = tiles[tileRowBase + tx]
        const palBase = ((attrs[attrRowBase + (tx >> 2)] >> (rowShiftPart | (tx & 2))) & 3) << 2
        const chrBase = tileIndex << 6
        for (let py = 0; py < 8; py++) {
          const screenY = baseScreenY + py
          for (let px = 0; px < 8; px++) {
            const screenX = strip * 8 + px - fracX
            if (screenX >= 0 && screenX < CANVAS_WIDTH && Number.isInteger(screenX)) {
              pixels32[(screenY << 8) | screenX] = bgColors32[palBase + chrPixels[chrBase + (py << 3) + px]]
            }
          }
        }
      }
    }
    return
  }

  for (let ty = tileRowStart; ty < tileRowEnd; ty++) {
    const tileRowBase = ty * widthTiles
    const attrRowBase = (ty >> 2) * attrCols
    const rowShiftPart = (ty & 2) << 1
    const baseScreenY = ty << 3

    // Left partial strip (strip = 0): px = fracX..7 -> screenX = 0..(7 - fracX)
    {
      let tx = tileBase
      if (tx >= widthTiles) tx %= widthTiles
      const tileIndex = tiles[tileRowBase + tx]
      const palBase = ((attrs[attrRowBase + (tx >> 2)] >> (rowShiftPart | (tx & 2))) & 3) << 2
      if (tileBlank[tileIndex] !== 0) {
        const c0 = bgColors32[palBase]
        const count = 8 - fracX
        for (let py = 0; py < 8; py++) {
          const dst = (baseScreenY + py) << 8
          for (let x = 0; x < count; x++) pixels32[dst + x] = c0
        }
      } else {
        const chrBase = tileIndex << 6
        for (let py = 0; py < 8; py++) {
          const src = chrBase + (py << 3)
          const dst = (baseScreenY + py) << 8
          for (let px = fracX; px < 8; px++) {
            pixels32[dst + px - fracX] = bgColors32[palBase + chrPixels[src + px]]
          }
        }
      }
    }

    // Interior full strips (strip = 1..31): all 8 pixels guaranteed inside [1..255]
    for (let strip = 1; strip < VISIBLE_WIDTH_TILES; strip++) {
      let tx = tileBase + strip
      if (tx >= widthTiles) tx %= widthTiles
      const tileIndex = tiles[tileRowBase + tx]
      const palBase = ((attrs[attrRowBase + (tx >> 2)] >> (rowShiftPart | (tx & 2))) & 3) << 2
      const screenX = (strip << 3) - fracX
      if (tileBlank[tileIndex] !== 0) {
        const c0 = bgColors32[palBase]
        for (let py = 0; py < 8; py++) {
          const dst = ((baseScreenY + py) << 8) + screenX
          pixels32[dst] = c0
          pixels32[dst + 1] = c0
          pixels32[dst + 2] = c0
          pixels32[dst + 3] = c0
          pixels32[dst + 4] = c0
          pixels32[dst + 5] = c0
          pixels32[dst + 6] = c0
          pixels32[dst + 7] = c0
        }
      } else {
        const chrBase = tileIndex << 6
        for (let py = 0; py < 8; py++) {
          const src = chrBase + (py << 3)
          const dst = ((baseScreenY + py) << 8) + screenX
          pixels32[dst] = bgColors32[palBase + chrPixels[src]]
          pixels32[dst + 1] = bgColors32[palBase + chrPixels[src + 1]]
          pixels32[dst + 2] = bgColors32[palBase + chrPixels[src + 2]]
          pixels32[dst + 3] = bgColors32[palBase + chrPixels[src + 3]]
          pixels32[dst + 4] = bgColors32[palBase + chrPixels[src + 4]]
          pixels32[dst + 5] = bgColors32[palBase + chrPixels[src + 5]]
          pixels32[dst + 6] = bgColors32[palBase + chrPixels[src + 6]]
          pixels32[dst + 7] = bgColors32[palBase + chrPixels[src + 7]]
        }
      }
    }

    // Right partial strip (strip = 32): px = 0..(fracX - 1) -> screenX = (256 - fracX)..255
    {
      const tx = (tileBase + VISIBLE_WIDTH_TILES) % widthTiles
      const tileIndex = tiles[tileRowBase + tx]
      const palBase = ((attrs[attrRowBase + (tx >> 2)] >> (rowShiftPart | (tx & 2))) & 3) << 2
      const baseX = CANVAS_WIDTH - fracX
      if (tileBlank[tileIndex] !== 0) {
        const c0 = bgColors32[palBase]
        for (let py = 0; py < 8; py++) {
          const dst = ((baseScreenY + py) << 8) + baseX
          for (let px = 0; px < fracX; px++) pixels32[dst + px] = c0
        }
      } else {
        const chrBase = tileIndex << 6
        for (let py = 0; py < 8; py++) {
          const src = chrBase + (py << 3)
          const dst = ((baseScreenY + py) << 8) + baseX
          for (let px = 0; px < fracX; px++) {
            pixels32[dst + px] = bgColors32[palBase + chrPixels[src + px]]
          }
        }
      }
    }
  }
}

export function renderBackgroundInto(
  pixels32: Uint32Array,
  nametable: Nametable,
  palettes: ResolvedPalettes,
  scrollPixelX = 0,
  overlay?: { nametable: Nametable; tileRows: number },
  bgColors32: Uint32Array = packBackgroundColors32(palettes),
): Uint32Array {
  const chrPixels = ensureDecodedChrPixels()
  const tileBlank = ensureDecodedTileBlankFlags()
  const overlayRows = overlay?.tileRows ?? 0
  const wrappedScrollX = wrap(scrollPixelX, nametable.widthTiles * 8)
  if (Number.isInteger(wrappedScrollX) && (wrappedScrollX & 7) === 0) {
    drawTileGridFixed32(pixels32, chrPixels, tileBlank, bgColors32, nametable, overlayRows, NAMETABLE_HEIGHT_TILES, wrappedScrollX >> 3)
  } else {
    drawTileGridScrolled32(pixels32, chrPixels, tileBlank, bgColors32, nametable, overlayRows, NAMETABLE_HEIGHT_TILES, wrappedScrollX)
  }
  if (overlay) {
    drawTileGridFixed32(pixels32, chrPixels, tileBlank, bgColors32, overlay.nametable, 0, overlayRows, 0)
  }
  return bgColors32
}

/**
 * `scrollPixelX` selects the world pixel mapped to screen column 0. Tile
 * lookups wrap across the resident nametables. Fine scrolling renders one
 * extra tile column (`VISIBLE_WIDTH_TILES + 1`) starting at
 * `floor(scrollPixelX / 8)`, then samples that wider strip with a per-pixel
 * offset of `scrollPixelX % 8` so the visible image shifts smoothly instead
 * of snapping in 8px increments.
 *
 * `overlay`, if given, is composited on top at a FIXED screen position
 * (unaffected by `scrollPixelX`) for its first `overlay.tileRows` tile rows —
 * used for the status bar HUD while the playfield scrolls underneath it.
 */
export function renderBackground(
  ctx: Pick<CanvasRenderingContext2D, 'createImageData' | 'putImageData'>,
  nametable: Nametable,
  palettes: ResolvedPalettes,
  scrollPixelX = 0,
  overlay?: { nametable: Nametable; tileRows: number },
): ImageData {
  const imageData = ctx.createImageData(CANVAS_WIDTH, CANVAS_HEIGHT)
  const data = imageData.data
  if ((data.byteOffset & 3) === 0) {
    const pixels32 = new Uint32Array(data.buffer, data.byteOffset, CANVAS_WIDTH * CANVAS_HEIGHT)
    renderBackgroundInto(pixels32, nametable, palettes, scrollPixelX, overlay)
  } else {
    const aligned = new Uint32Array(CANVAS_WIDTH * CANVAS_HEIGHT)
    renderBackgroundInto(aligned, nametable, palettes, scrollPixelX, overlay)
    data.set(new Uint8Array(aligned.buffer))
  }
  ctx.putImageData(imageData, 0, 0)
  return imageData
}

/**
 * Draws a single 16x16 metatile (2x2 background tiles, `[tl, bl, tr, br]`) as
 * a floating overlay at an arbitrary pixel position using BG palettes.
 */
export function renderMetatileSprite(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  tiles: [number, number, number, number],
  palettes: ResolvedPalettes,
  paletteIndex: number,
): void {
  const [tl, bl, tr, br] = tiles
  const palette = palettes.bg[paletteIndex]
  const positions: [number, number, number][] = [
    [tl, x, y],
    [tr, x + 8, y],
    [bl, x, y + 8],
    [br, x + 8, y + 8],
  ]
  for (const [tileIndex, tx, ty] of positions) {
    const pixels = decodeTile(tileIndex)
    for (let py = 0; py < 8; py++) {
      for (let px = 0; px < 8; px++) {
        const colorIndex = pixels[py * 8 + px]
        if (colorIndex === 0) continue // transparent (backdrop)
        ctx.fillStyle = NES_PALETTE_STRING[palette[colorIndex]]
        ctx.fillRect(tx + px, ty + py, 1, 1)
      }
    }
  }
}
