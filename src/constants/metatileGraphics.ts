/**
 * Metatile-to-tile mapping tables for each palette group (4-byte column-major
 * entries: [top-left, bottom-left, top-right, bottom-right]), populated at
 * startup from PRG-ROM ($8b10-$8ca3).
 */

export const Palette0_MTiles = new Uint8Array(156)
export const Palette1_MTiles = new Uint8Array(184)
export const Palette2_MTiles = new Uint8Array(40)
export const Palette3_MTiles = new Uint8Array(24)

export function loadMetatileGraphics(prgRom: Uint8Array): void {
  Palette0_MTiles.set(prgRom.subarray(0x0b10, 0x0bac))
  Palette1_MTiles.set(prgRom.subarray(0x0bac, 0x0c64))
  Palette2_MTiles.set(prgRom.subarray(0x0c64, 0x0c8c))
  Palette3_MTiles.set(prgRom.subarray(0x0c8c, 0x0ca4))
}

