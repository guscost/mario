/**
 * PPU palette RAM resolution.
 *
 * Each `*PaletteData` table in src/constants/palettes.ts is the raw PPU-write byte
 * stream: a 3-byte header ($3F hi-addr, $00 lo-addr, $20 write-length) followed by
 * 32 data bytes ($3F00-$3F1F): 4 background palettes then 4 sprite palettes, 4 colors
 * each. Per docs/FACTS.md, palette entry 0 ($3F00) is the shared backdrop color for
 * ALL 8 palettes on real hardware, and SMB overwrites it at runtime via SetBGColor
 * rather than relying on the raw table value — so callers must supply the actual
 * backdrop color explicitly instead of trusting data[3].
 */
import { nesPalette } from './constants/nesPalette'
import {
  BackgroundColors,
  BowserPaletteData,
  CastlePaletteData,
  DaySnowPaletteData,
  GroundPaletteData,
  MushroomPaletteData,
  NightSnowPaletteData,
  Palette3Data,
  UndergroundPaletteData,
  WaterPaletteData,
} from './constants/palettes'

const HEADER_LEN = 3
const PALETTES_PER_GROUP = 4
const COLORS_PER_PALETTE = 4
const AreaPaletteData = [WaterPaletteData, GroundPaletteData, UndergroundPaletteData, CastlePaletteData]

export interface ResolvedPalettes {
  bg: number[][]
  sprite: number[][]
}

export interface PlayfieldPalettes {
  palettes: ResolvedPalettes
  fieryPalettes: { sprite: number[][] }
  luigiPalettes: { sprite: number[][] }
}

export function resolvePalettes(data: Uint8Array, backdropColor: number): ResolvedPalettes {
  const bg: number[][] = []
  const sprite: number[][] = []

  for (let p = 0; p < PALETTES_PER_GROUP; p++) {
    const off = HEADER_LEN + p * COLORS_PER_PALETTE
    bg.push([backdropColor, data[off + 1], data[off + 2], data[off + 3]])
  }
  for (let p = 0; p < PALETTES_PER_GROUP; p++) {
    const off = HEADER_LEN + PALETTES_PER_GROUP * COLORS_PER_PALETTE + p * COLORS_PER_PALETTE
    sprite.push([backdropColor, data[off + 1], data[off + 2], data[off + 3]])
  }

  return { bg, sprite }
}

/**
 * Resolves playfield BG/sprite palettes matching GetAreaPalette, GetBackgroundColor,
 * GetAlternatePalette1, GetPlayerColors, and AxeObj's BowserPaletteData load.
 */
export function resolveAreaPalettes(
  areaType: number,
  backgroundColorCtrl: number,
  areaStyle: number,
  bowserPalette = false,
): PlayfieldPalettes {
  const backdropColor = BackgroundColors[backgroundColorCtrl || areaType]
  const basePaletteData = backgroundColorCtrl === 7 ? CastlePaletteData : AreaPaletteData[areaType]
  const palettes = resolvePalettes(basePaletteData, backdropColor)
  if (backgroundColorCtrl === 5) {
    palettes.bg[0].splice(1, 3, ...DaySnowPaletteData.subarray(4, 7))
  } else if (backgroundColorCtrl === 6) {
    palettes.bg[0].splice(1, 3, ...NightSnowPaletteData.subarray(4, 7))
  }
  if (areaStyle === 1) {
    palettes.bg[0].splice(1, 3, ...MushroomPaletteData.subarray(4, 7))
  }
  if (bowserPalette) {
    palettes.sprite[1].splice(1, 3, ...BowserPaletteData.subarray(4, 7))
  }
  return {
    palettes,
    fieryPalettes: { sprite: [[backdropColor, 0x37, 0x27, 0x16], ...palettes.sprite.slice(1)] },
    luigiPalettes: { sprite: [[backdropColor, 0x30, 0x27, 0x19], ...palettes.sprite.slice(1)] },
  }
}

/** Applies ColorRotation's Palette3Data[areaType] update to BG palette 3. */
export function applyBackgroundPalette3Rotation(
  palettes: ResolvedPalettes,
  areaType: number,
  rotatingColor: number,
  rotated: boolean,
): void {
  palettes.bg[3][1] = rotatingColor
  if (rotated) {
    const off = areaType * 4
    palettes.bg[3][2] = Palette3Data[off + 2]
    palettes.bg[3][3] = Palette3Data[off + 3]
  }
}

/** Precomputed [r, g, b] triples for every NES palette index (0-63). */
export const NES_PALETTE_RGB: readonly (readonly [number, number, number])[] = nesPalette.map(hex => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
])

/** Also map canvas rgb strings for every NES palette index (0-63). */
export const NES_PALETTE_STRING: readonly string[] = NES_PALETTE_RGB.map(([r,g,b]) => `rgb(${r},${g},${b})`)

/** Converts an NES palette index (0-63) into an [r, g, b] triple. */
export function paletteColorToRGB(colorIndex: number): [number, number, number] {
  return [...NES_PALETTE_RGB[colorIndex]]
}

/** Converts an NES palette index (0-63) into a canvas rgb string. */
export function paletteColorToString(colorIndex: number): string {
  return NES_PALETTE_STRING[colorIndex]
}
