/**
 * Internal nametable state model: a grid of background tile indices plus an
 * attribute table (2 bits per 2x2-tile quadrant, packed 4 quadrants per byte),
 * matching the NES PPU nametable/attribute-table layout (`$2000-$27ff`) and
 * `WritePPUReg1` / `UpdateScreen` VRAM buffer command format.
 *
 * For horizontal scrolling, two 32-tile PPU nametables can be represented
 * side by side in the same grid.
 */

import { BG_TILE_BANK_OFFSET } from './chrDecoder'

export const NAMETABLE_WIDTH_TILES = 32
export const NAMETABLE_HEIGHT_TILES = 30

export type Metatile4 = [number, number, number, number]

export class Nametable {
  tiles: Uint16Array
  attribute: Uint8Array
  widthTiles: number
  heightTiles: number

  constructor(widthTiles: number = NAMETABLE_WIDTH_TILES, heightTiles: number = NAMETABLE_HEIGHT_TILES) {
    this.widthTiles = widthTiles
    this.heightTiles = heightTiles
    this.tiles = new Uint16Array(widthTiles * heightTiles)
    this.attribute = new Uint8Array((widthTiles >> 2) * Math.ceil(heightTiles / 4))
  }

  applyVramUpdates(buffer: Uint8Array): void {
    let offset = 0
    while (offset < buffer.length) {
      const high = buffer[offset++]
      if (high === 0) return
      if (offset + 2 > buffer.length) throw new RangeError('Truncated VRAM update header')

      let address = (high << 8) | buffer[offset++]
      const flags = buffer[offset++]
      const stride = (flags & 0x80) !== 0 ? 32 : 1
      const repeat = (flags & 0x40) !== 0
      const count = (flags & 0x3f) || 256
      const payloadLength = repeat ? 1 : count
      if (offset + payloadLength > buffer.length) throw new RangeError('Truncated VRAM update payload')

      for (let i = 0; i < count; i++, address += stride) {
        const local = address & 0x03ff
        // The second nametable page ($2400-$27ff) mirrors the first in a
        // 32-wide model, so page-1 writes (e.g. the Kaizo title screen's
        // attribute record at $2424) fold onto the same grid; a 64-wide
        // model keeps the two pages side by side.
        const pageX = this.widthTiles > NAMETABLE_WIDTH_TILES
          ? ((address & 0x0400) >> 10) * NAMETABLE_WIDTH_TILES
          : 0
        if (address < 0x2000 || address >= 0x2800 || pageX + NAMETABLE_WIDTH_TILES > this.widthTiles) {
          throw new RangeError(`VRAM update outside the mapped nametables: $${address.toString(16)}`)
        }
        const byte = buffer[offset + (repeat ? 0 : i)]
        if (local >= 0x03c0) {
          const attribute = local - 0x03c0
          const row = attribute >> 3
          if (row * 4 >= this.heightTiles) throw new RangeError('VRAM update outside the attribute rows')
          this.attribute[row * (this.widthTiles >> 2) + (pageX >> 2) + (attribute & 7)] = byte
        } else {
          const row = local >> 5
          if (row >= this.heightTiles) throw new RangeError('VRAM update outside the tile rows')
          this.setTile(pageX + (local & 0x1f), row, BG_TILE_BANK_OFFSET + byte)
        }
      }
      offset += payloadLength
    }
    throw new RangeError('Unterminated VRAM update buffer')
  }

  setTile(tileX: number, tileY: number, tileIndex: number): void {
    this.tiles[tileY * this.widthTiles + tileX] = tileIndex
  }

  getTile(tileX: number, tileY: number): number {
    return this.tiles[tileY * this.widthTiles + tileX]
  }

  /** Sets the 2-bit palette index for the 2x2-tile quadrant containing (tileX, tileY). */
  setPalette(tileX: number, tileY: number, paletteIndex: number): void {
    const attrCols = this.widthTiles >> 2
    const attrIndex = (tileY >> 2) * attrCols + (tileX >> 2)
    const quadCol = (tileX >> 1) & 1
    const quadRow = (tileY >> 1) & 1
    const shift = (quadRow * 2 + quadCol) * 2
    const mask = 0b11 << shift
    this.attribute[attrIndex] = (this.attribute[attrIndex] & ~mask) | ((paletteIndex & 0b11) << shift)
  }

  getPalette(tileX: number, tileY: number): number {
    const attrCols = this.widthTiles >> 2
    const attrIndex = (tileY >> 2) * attrCols + (tileX >> 2)
    const quadCol = (tileX >> 1) & 1
    const quadRow = (tileY >> 1) & 1
    const shift = (quadRow * 2 + quadCol) * 2
    return (this.attribute[attrIndex] >> shift) & 0b11
  }

  /**
   * Places a 16x16 metatile (2x2 tiles) at metatile grid coordinates.
   * `tiles` is column-major `[top-left, bottom-left, top-right, bottom-right]`,
   * matching the `PaletteN_MTiles` table layout in PRG-ROM.
   */
  setMetatile(metatileCol: number, metatileRow: number, tiles: Metatile4, paletteIndex: number): void {
    const tx = metatileCol * 2
    const ty = metatileRow * 2
    const [tl, bl, tr, br] = tiles
    this.setTile(tx, ty, tl)
    this.setTile(tx, ty + 1, bl)
    this.setTile(tx + 1, ty, tr)
    this.setTile(tx + 1, ty + 1, br)
    this.setPalette(tx, ty, paletteIndex)
    this.setPalette(tx + 1, ty, paletteIndex)
    this.setPalette(tx, ty + 1, paletteIndex)
    this.setPalette(tx + 1, ty + 1, paletteIndex)
  }
}
