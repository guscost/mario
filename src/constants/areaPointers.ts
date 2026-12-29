/**
 * World/area pointer resolution tables, populated at startup from PRG-ROM
 * ($9cb4 WorldAddrOffsets, $9cbc AreaAddrOffsets, $9ce0 EnemyAddrHOffsets,
 * $9d28 AreaDataHOffsets).
 */

export const WorldAddrOffsets = new Uint8Array(8)
export const AreaAddrOffsets = new Uint8Array(36)
export const EnemyAddrHOffsets = new Uint8Array(4)
export const AreaDataHOffsets = new Uint8Array(4)

export function loadAreaPointerData(prgRom: Uint8Array): void {
  WorldAddrOffsets.set(prgRom.subarray(0x1cb4, 0x1cbc))
  AreaAddrOffsets.set(prgRom.subarray(0x1cbc, 0x1ce0))
  EnemyAddrHOffsets.set(prgRom.subarray(0x1ce0, 0x1ce4))
  AreaDataHOffsets.set(prgRom.subarray(0x1d28, 0x1d2c))
}

