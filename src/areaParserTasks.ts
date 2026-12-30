/**
 * Eight-step area parser task cycle (`AreaParserTasks` / `AreaParserTaskControl`
 * in `docs/SMBDIS_ASM.txt`): alternates column parsing, left/right metatile
 * column VRAM staging, column increments, and packed attribute-table writes.
 */
import type { createAreaColumnParser } from './areaParser'
import { resolveMetatileTilePair } from './metatileResolver'

type ColumnParser = Pick<ReturnType<typeof createAreaColumnParser>, 'currentColumnPos' | 'metatileBuffer' | 'parseColumn' | 'incrementColumn'>

export class AreaParserTaskHandler {
  private taskNumber = 0
  private nextTileAddress: number
  private attributeBuffer = new Uint8Array(7)
  private vramBuffer: number[] = []

  constructor(private parser: ColumnParser, startPage = 0) {
    this.nextTileAddress = (startPage & 1) === 0 ? 0x2080 : 0x2480
  }

  get remainingTasks(): number {
    return this.taskNumber
  }

  get hasPendingVramUpdates(): boolean {
    return this.vramBuffer.length !== 0
  }

  step(): number {
    if (this.taskNumber === 0) this.taskNumber = 8
    switch (this.taskNumber) {
      case 8:
      case 4:
        this.parser.parseColumn()
        break
      case 7:
      case 6:
      case 3:
      case 2:
        this.renderAreaGraphics()
        break
      case 5:
      case 1:
        this.parser.incrementColumn()
        break
    }
    if (--this.taskNumber === 0) this.renderAttributeTables()
    return this.taskNumber
  }

  takeVramUpdates(): Uint8Array {
    this.vramBuffer.push(0)
    const updates = Uint8Array.from(this.vramBuffer)
    this.vramBuffer.length = 0
    return updates
  }

  private renderAreaGraphics(): void {
    const metatiles = this.parser.metatileBuffer
    const pairOffset = (this.taskNumber & 1) === 1 ? 0 : 2
    const columnShift = (this.parser.currentColumnPos & 1) * 2
    this.vramBuffer.push(this.nextTileAddress >> 8, this.nextTileAddress & 0xff, 0x80 | (metatiles.length * 2))
    for (let row = 0; row < metatiles.length; row++) {
      const metatile = metatiles[row]
      this.vramBuffer.push(...resolveMetatileTilePair(metatile, pairOffset))
      const shift = (row & 1) * 4 + columnShift
      this.attributeBuffer[row >> 1] |= (metatile >> 6) << shift
    }

    this.nextTileAddress++
    if ((this.nextTileAddress & 0x1f) === 0) {
      this.nextTileAddress = 0x2080 | ((this.nextTileAddress ^ 0x0400) & 0x0400)
    }
  }

  private renderAttributeTables(): void {
    // The tile cursor is already four tiles past the start of this column set.
    const nextColumn = this.nextTileAddress & 0x1f
    const pageBit = (this.nextTileAddress & 0x0400) ^ (nextColumn < 4 ? 0x0400 : 0)
    const attributeColumn = ((nextColumn - 4) & 0x1f) >> 2
    let address = (0x23c8 | pageBit) + attributeColumn
    for (const attribute of this.attributeBuffer) {
      this.vramBuffer.push(address >> 8, address & 0xff, 1, attribute)
      address += 8
    }
    this.attributeBuffer.fill(0)
  }
}
