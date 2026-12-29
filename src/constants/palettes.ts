/**
 * PPU palette RAM data for each area type (water, ground, underground, castle,
 * etc.), populated at startup from PRG-ROM ($89c3, $8ca4-$8d53).
 */

export const BackgroundColors = new Uint8Array(8)
export const ColorRotatePalette = new Uint8Array(6)
export const Palette3Data = new Uint8Array(16)
export const WaterPaletteData = new Uint8Array(36)
export const GroundPaletteData = new Uint8Array(36)
export const UndergroundPaletteData = new Uint8Array(36)
export const CastlePaletteData = new Uint8Array(36)
export const DaySnowPaletteData = new Uint8Array(8)
export const NightSnowPaletteData = new Uint8Array(8)
export const MushroomPaletteData = new Uint8Array(8)
export const BowserPaletteData = new Uint8Array(8)

export function loadPaletteData(prgRom: Uint8Array): void {
  BackgroundColors.set(prgRom.subarray(0x05cf, 0x05d7))
  ColorRotatePalette.set(prgRom.subarray(0x09c3, 0x09c9))
  Palette3Data.set(prgRom.subarray(0x09d1, 0x09e1))
  WaterPaletteData.set(prgRom.subarray(0x0ca4, 0x0cc8))
  GroundPaletteData.set(prgRom.subarray(0x0cc8, 0x0cec))
  UndergroundPaletteData.set(prgRom.subarray(0x0cec, 0x0d10))
  CastlePaletteData.set(prgRom.subarray(0x0d10, 0x0d34))
  DaySnowPaletteData.set(prgRom.subarray(0x0d34, 0x0d3c))
  NightSnowPaletteData.set(prgRom.subarray(0x0d3c, 0x0d44))
  MushroomPaletteData.set(prgRom.subarray(0x0d44, 0x0d4c))
  BowserPaletteData.set(prgRom.subarray(0x0d4c, 0x0d54))
}

