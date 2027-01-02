/**
 * iNES ROM parser and PRG/CHR data extractor: validates a 32KB PRG + 8KB CHR
 * Super Mario Bros. NROM image (with or without a 512-byte trainer) and
 * populates all runtime lookup tables, level/enemy streams, music tracks, and
 * CHR pattern tables.
 */
import { loadAreaParserData } from './areaParser'
import { applyIpsPatch } from './ipsPatch'
import { loadAreaPointerData } from './constants/areaPointers'
import { CHR_ROM_SIZE, TITLE_SCREEN_DATA_LENGTH, TITLE_SCREEN_DATA_OFFSET, loadChrBytes } from './constants/chrBytes'
import { loadGameConstantsData } from './constants/gameConstants'
import { loadGameTimerData } from './constants/gameTimers'
import { applyLevelData, extractLevelData } from './constants/levelData'
import { loadMetatileGraphics } from './constants/metatileGraphics'
import { loadMusicData } from './constants/musicData'
import { loadPaletteData } from './constants/palettes'
import { loadPhysicsData } from './constants/physics'
import { loadSceneryData } from './constants/scenery'
import { loadTerrainData } from './constants/terrain'
import { loadVictoryMessages } from './constants/victoryMessages'
import { loadDemoScriptData } from './demoScript'
import { loadEnemyTablesData } from './enemies'
import { loadAudioTablesData } from './gameAudio'
import { loadMetatileBoundsData } from './metatileResolver'
import { Nametable } from './nametableModel'
import { loadPlayerTablesData } from './player'
import { loadSpriteRendererData } from './spriteRenderer'
import { loadWorldTablesData } from './worldOneGame'

const INES_HEADER_SIZE = 16
const INES_TRAINER_SIZE = 512
const PRG_BANK_SIZE = 16384
const EXPECTED_PRG_BANKS = 2
const EXPECTED_CHR_BANKS = 1
const PRG_ROM_SIZE = EXPECTED_PRG_BANKS * PRG_BANK_SIZE

export const ROM_CACHE_STORAGE_KEY = 'smb-cached-rom'

export interface RomCacheStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function encodeRomBase64(bytes: Uint8Array): string {
  const chunkSize = 0x2000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

export function decodeRomBase64(encoded: string): Uint8Array {
  const binary = atob(encoded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export function saveCachedRom(
  romBytes: Uint8Array,
  storage: RomCacheStorage = window.localStorage,
): void {
  parseInesRom(romBytes)
  storage.setItem(ROM_CACHE_STORAGE_KEY, encodeRomBase64(romBytes))
}

export function clearCachedRom(storage: RomCacheStorage = window.localStorage): void {
  storage.removeItem(ROM_CACHE_STORAGE_KEY)
}

export function loadCachedRom(
  storage: RomCacheStorage = window.localStorage,
): Uint8Array | undefined {
  let raw: string | null
  try {
    raw = storage.getItem(ROM_CACHE_STORAGE_KEY)
  } catch {
    return undefined
  }
  if (!raw) return undefined
  try {
    const bytes = decodeRomBase64(raw)
    parseInesRom(bytes)
    return bytes
  } catch {
    try { storage.removeItem(ROM_CACHE_STORAGE_KEY) } catch {}
    return undefined
  }
}

export interface ParsedRom {
  prgRom: Uint8Array
  chrRom: Uint8Array
}

export function parseInesRom(romBytes: Uint8Array): ParsedRom {
  if (
    romBytes.length < INES_HEADER_SIZE
    || romBytes[0] !== 0x4e
    || romBytes[1] !== 0x45
    || romBytes[2] !== 0x53
    || romBytes[3] !== 0x1a
  ) {
    throw new Error('Invalid NES ROM: missing iNES header.')
  }

  const prgBanks = romBytes[4]
  const chrBanks = romBytes[5]
  const mapperLow = romBytes[6] >> 4
  if (prgBanks !== EXPECTED_PRG_BANKS || chrBanks !== EXPECTED_CHR_BANKS || mapperLow !== 0) {
    throw new Error(
      `Unsupported NES ROM: expected Super Mario Bros. (NROM, ${EXPECTED_PRG_BANKS}x16KB PRG, ${EXPECTED_CHR_BANKS}x8KB CHR).`,
    )
  }

  const hasTrainer = (romBytes[6] & 0x04) !== 0
  const prgOffset = INES_HEADER_SIZE + (hasTrainer ? INES_TRAINER_SIZE : 0)
  const chrOffset = prgOffset + PRG_ROM_SIZE
  const requiredSize = chrOffset + CHR_ROM_SIZE
  if (romBytes.length < requiredSize) {
    throw new Error(`Truncated NES ROM: expected at least ${requiredSize} bytes, got ${romBytes.length}.`)
  }

  const prgRom = romBytes.subarray(prgOffset, chrOffset)
  const chrRom = romBytes.subarray(chrOffset, requiredSize)

  const titleSlice = chrRom.subarray(TITLE_SCREEN_DATA_OFFSET, TITLE_SCREEN_DATA_OFFSET + TITLE_SCREEN_DATA_LENGTH)
  if (titleSlice[0] < 0x20 || titleSlice[0] >= 0x28) {
    throw new Error('Unsupported NES ROM: CHR-ROM does not contain Super Mario Bros. title screen data.')
  }
  try {
    new Nametable().applyVramUpdates(titleSlice)
  } catch {
    throw new Error('Unsupported NES ROM: CHR-ROM does not contain Super Mario Bros. title screen data.')
  }

  return { prgRom, chrRom }
}

export function loadRomData(romBytes: Uint8Array): void {
  loadRomDataWithPatch(romBytes)
}

/**
 * Applies an IPS patch to a copy of `romBytes`, then loads the patched image.
 * The patch is applied before parsing, so every table loader reads the
 * patched bytes; this only works for patches that keep the fixed PRG/CHR
 * table offsets intact (as `Super Kaizo Bros.ips` does).
 */
export function loadRomDataWithPatch(romBytes: Uint8Array, patchBytes?: Uint8Array): void {
  const { prgRom, chrRom } = parseInesRom(patchBytes ? applyIpsPatch(romBytes, patchBytes) : romBytes)
  // Validate level and music tables before committing any PRG/CHR buffers.
  const levelData = extractLevelData(prgRom)
  loadMusicData(prgRom)
  applyLevelData(levelData)
  loadAreaPointerData(prgRom)
  loadMetatileGraphics(prgRom)
  loadPaletteData(prgRom)
  loadSceneryData(prgRom)
  loadTerrainData(prgRom)
  loadVictoryMessages(prgRom)
  loadPhysicsData(prgRom)
  loadGameTimerData(prgRom)
  loadGameConstantsData(prgRom)
  loadDemoScriptData(prgRom)
  loadAreaParserData(prgRom)
  loadEnemyTablesData(prgRom)
  loadAudioTablesData(prgRom)
  loadMetatileBoundsData(prgRom)
  loadPlayerTablesData(prgRom)
  loadSpriteRendererData(prgRom)
  loadWorldTablesData(prgRom)
  loadChrBytes(chrRom)
}
