/**
 * Resolves raw metatile bytes (bits 7-6 = palette group, bits 5-0 = metatile ID
 * within `PaletteN_MTiles`) into 2x2 CHR tile quads, block-buffer solidity
 * entries (`BlockBuffLowBounds`), and enemy/coin collision predicates.
 */
import { BG_TILE_BANK_OFFSET } from './chrDecoder'
import {
  COIN_METATILE,
  FLAGPOLE_BALL_METATILE,
  FLAGPOLE_SHAFT_METATILE,
  HIDDEN_1UP_METATILE,
  HIDDEN_COIN_METATILE,
  UNDERGROUND_COIN_METATILE,
  VINE_METATILE,
} from './constants/metatiles'
import type { Metatile4 } from './nametableModel'
import { Palette0_MTiles, Palette1_MTiles, Palette2_MTiles, Palette3_MTiles } from './constants/metatileGraphics'

const PALETTE_TABLES = [Palette0_MTiles, Palette1_MTiles, Palette2_MTiles, Palette3_MTiles] as const

export interface ResolvedMetatile {
  tiles: Metatile4
  paletteIndex: number
}

export function resolveMetatileTilePair(byte: number, pairOffset: 0 | 2): [number, number] {
  const table = PALETTE_TABLES[(byte & 0xc0) >> 6]
  const offset = (byte & 0x3f) * 4 + pairOffset
  return [table[offset] ?? 0, table[offset + 1] ?? 0]
}

export function resolveMetatileByte(byte: number): ResolvedMetatile {
  const paletteIndex = (byte & 0xc0) >> 6
  const [tl, bl] = resolveMetatileTilePair(byte, 0)
  const [tr, br] = resolveMetatileTilePair(byte, 2)
  const tiles: Metatile4 = [
    BG_TILE_BANK_OFFSET + tl,
    BG_TILE_BANK_OFFSET + bl,
    BG_TILE_BANK_OFFSET + tr,
    BG_TILE_BANK_OFFSET + br,
  ]
  return { tiles, paletteIndex }
}

// AreaParserCore compares the full metatile byte against its palette group's inclusive bound.
const BlockBuffLowBounds = new Uint8Array(4)

export function loadMetatileBoundsData(prgRom: Uint8Array): void {
  BlockBuffLowBounds.set(prgRom.subarray(0x1504, 0x1508))
}

export function toBlockBufferMetatile(byte: number): number {
  return byte >= BlockBuffLowBounds[byte >> 6] ? byte : 0
}

/** True if the metatile can block movement; climbable tiles are handled separately. */
export function isSolidMetatileByte(byte: number): boolean {
  if (byte === FLAGPOLE_BALL_METATILE || byte === FLAGPOLE_SHAFT_METATILE || byte === VINE_METATILE) return false
  return toBlockBufferMetatile(byte) !== 0
}

export function isCoinMetatile(metatile: number): boolean {
  return metatile === COIN_METATILE || metatile === UNDERGROUND_COIN_METATILE
}

export function blocksEnemy(metatile: number | undefined): boolean {
  return metatile !== undefined
    && metatile !== 0
    && metatile !== VINE_METATILE
    && !isCoinMetatile(metatile)
    && metatile !== HIDDEN_COIN_METATILE
    && metatile !== HIDDEN_1UP_METATILE
}

