/**
 * Terrain generation data (metatiles and render bitmasks per terrain control
 * value), populated at startup from PRG-ROM ($93d8-$93fb).
 */

export const TerrainMetatiles = new Uint8Array(4)
export const TerrainRenderBits = new Uint8Array(32)

export function loadTerrainData(prgRom: Uint8Array): void {
  TerrainMetatiles.set(prgRom.subarray(0x13d8, 0x13dc))
  TerrainRenderBits.set(prgRom.subarray(0x13dc, 0x13fc))
}

