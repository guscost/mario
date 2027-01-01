/**
 * World/area pointer resolution tables, populated at startup from PRG-ROM
 * ($9cb4 WorldAddrOffsets, $9cbc AreaAddrOffsets, $9ce0 EnemyAddrHOffsets,
 * $9d28 AreaDataHOffsets).
 */
import { MinusWorld } from './gameConstants'

export const WorldAddrOffsets = new Uint8Array(8)
export const AreaAddrOffsets = new Uint8Array(36)
export const EnemyAddrHOffsets = new Uint8Array(4)
export const AreaDataHOffsets = new Uint8Array(4)
export let minusWorldAreaPointer: number | undefined

export function loadAreaPointerData(prgRom: Uint8Array): void {
  const worldTableStart = 0x1cb4
  const areaTableStart = 0x1cbc
  WorldAddrOffsets.set(prgRom.subarray(worldTableStart, areaTableStart))
  AreaAddrOffsets.set(prgRom.subarray(areaTableStart, 0x1ce0))
  // The blank warp label selects world $23; both lookups read past their tables.
  minusWorldAreaPointer = prgRom[areaTableStart + prgRom[worldTableStart + MinusWorld]]
  EnemyAddrHOffsets.set(prgRom.subarray(0x1ce0, 0x1ce4))
  AreaDataHOffsets.set(prgRom.subarray(0x1d28, 0x1d2c))
}

