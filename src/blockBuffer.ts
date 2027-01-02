/**
 * Rolling two-page collision block buffer (`BlockBuffer_1` / `BlockBuffer_2`,
 * `$0500-$069f` in `docs/SMBDIS_ASM.txt`): two 16x13 metatile banks aliased
 * every 32 world columns, including byte-offset wraparound for enemy/fireball
 * terrain probes (`BlockBufferChk_Enemy` / `BlockBufferChk_FBall`). The live
 * area parser supplies the column byte and raw metatiles at `$06a0-$06ad`.
 */
import {
  AXE_METATILE,
  JUMPSPRING_BOTTOM,
  JUMPSPRING_TOP,
  STRUCK_BLOCK_METATILE,
  VINE_METATILE,
} from './constants/metatiles'
import { DEFAULT_GLITCH_TOGGLES, type GlitchToggles } from './glitches'
import { toBlockBufferMetatile } from './metatileResolver'

export { AXE_METATILE, JUMPSPRING_BOTTOM, JUMPSPRING_TOP, STRUCK_BLOCK_METATILE, VINE_METATILE }

const PAGE_WIDTH = 16
const PLAYFIELD_ROWS = 13
const PAGE_SIZE = PAGE_WIDTH * PLAYFIELD_ROWS
const BLOCK_BUFFER_BASE = 0x0500

export function isJumpspringMetatile(metatile: number): boolean {
  return metatile === JUMPSPRING_TOP || metatile === JUMPSPRING_BOTTOM
}

function columnOffset(column: number): number {
  return ((column >> 4) & 1) * PAGE_SIZE + (column & 0x0f)
}

/** Two 16-column banks. World columns alias every 32 columns. */
export class BlockBuffer {
  private readonly metatiles = new Uint8Array(2 * PAGE_SIZE)

  constructor(
    private readonly parserBytes?: Uint8Array,
    private readonly readProbeSpillByte?: (address: number) => number | undefined,
    private readonly clearProbeSpillByte?: (address: number) => boolean,
    private readonly glitches: Readonly<Pick<GlitchToggles, 'collisionProbeSpillover'>> = DEFAULT_GLITCH_TOGGLES,
  ) {}

  writeColumn(column: number, metatiles: Uint8Array): void {
    if (metatiles.length !== PLAYFIELD_ROWS) throw new RangeError('A block buffer column must contain 13 metatiles')

    const start = columnOffset(column)
    for (let row = 0; row < PLAYFIELD_ROWS; row++) {
      this.metatiles[start + row * PAGE_WIDTH] = toBlockBufferMetatile(metatiles[row])
    }
  }

  getMetatile(column: number, row: number): number {
    return this.metatiles[this.index(column, row)]
  }

  setMetatile(column: number, row: number, metatile: number): void {
    this.metatiles[this.index(column, row)] = metatile
  }

  getMetatileAtPixel(worldX: number, screenY: number): number {
    return this.getMetatile(worldX >> 4, (screenY - 0x20) >> 4)
  }

  readProbeByteAtPixel(worldX: number, screenY: number): number | undefined {
    if (!this.glitches.collisionProbeSpillover && !this.isInPlayfieldY(screenY)) return undefined
    const address = this.probeAddress(worldX, screenY)
    if (address < this.metatiles.length) return this.metatiles[address]
    return this.parserBytes?.[address - this.metatiles.length] ?? this.readProbeSpillByte?.(BLOCK_BUFFER_BASE + address)
  }

  clearProbeByteAtPixel(worldX: number, screenY: number): void {
    if (!this.glitches.collisionProbeSpillover && !this.isInPlayfieldY(screenY)) return
    const address = this.probeAddress(worldX, screenY)
    if (address < this.metatiles.length) {
      this.metatiles[address] = 0
      return
    }
    const parserIndex = address - this.metatiles.length
    if (this.parserBytes && parserIndex < this.parserBytes.length) {
      this.parserBytes[parserIndex] = 0
      return
    }
    if (!this.clearProbeSpillByte?.(BLOCK_BUFFER_BASE + address)) {
      throw new RangeError('Probe address outside the block buffer')
    }
  }

  private isInPlayfieldY(screenY: number): boolean {
    return screenY >= 0x20 && screenY < 0xf0
  }

  private probeAddress(worldX: number, screenY: number): number {
    const yOffset = ((screenY & 0xf0) - 0x20) & 0xff
    // The NES adds the byte offset to the bank address, which can cross into the next bank.
    return columnOffset(worldX >> 4) + yOffset
  }

  private index(column: number, row: number): number {
    if (!Number.isInteger(row) || row < 0 || row >= PLAYFIELD_ROWS) throw new RangeError('Block buffer row outside the playfield')
    return columnOffset(column) + row * PAGE_WIDTH
  }
}
