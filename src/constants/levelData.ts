/**
 * All 34 area and enemy data streams, extracted at startup from PRG-ROM using
 * AreaDataAddrLow/High ($9d2c/$9d4e) and EnemyDataAddrLow/High ($9ce4/$9d06).
 * E_GroundArea9 shares E_GroundArea10's $FF terminator, as in the original.
 */

const PRG_ROM_SIZE = 0x8000
const PRG_CPU_BASE = 0x8000
const STREAM_COUNT = 34
const ENEMY_ADDR_LOW_OFFSET = 0x1ce4
const ENEMY_ADDR_HIGH_OFFSET = 0x1d06
const AREA_ADDR_LOW_OFFSET = 0x1d2c
const AREA_ADDR_HIGH_OFFSET = 0x1d4e

export const areaDataStreams: Uint8Array[] = []
export const enemyDataStreams: Uint8Array[] = []

function extractTerminatedStreams(
  prgRom: Uint8Array,
  addrLowOffset: number,
  addrHighOffset: number,
  terminator: number,
  minLength: number,
  label: string,
): Uint8Array[] {
  const streams: Uint8Array[] = []
  for (let i = 0; i < STREAM_COUNT; i++) {
    const cpuAddr = prgRom[addrLowOffset + i] | (prgRom[addrHighOffset + i] << 8)
    const start = cpuAddr - PRG_CPU_BASE
    if (start < 0 || start >= prgRom.length) {
      throw new Error(`Unsupported NES ROM: invalid Super Mario Bros. ${label} stream address.`)
    }
    let end = start
    while (end < prgRom.length && prgRom[end] !== terminator) end++
    if (end >= prgRom.length || end - start + 1 < minLength) {
      throw new Error(`Unsupported NES ROM: unterminated Super Mario Bros. ${label} stream.`)
    }
    streams.push(prgRom.slice(start, end + 1))
  }
  return streams
}

export interface ExtractedLevelData {
  areaStreams: Uint8Array[]
  enemyStreams: Uint8Array[]
}

export function extractLevelData(prgRom: Uint8Array): ExtractedLevelData {
  if (prgRom.length !== PRG_ROM_SIZE) {
    throw new RangeError(`Expected ${PRG_ROM_SIZE} bytes of PRG-ROM, got ${prgRom.length}`)
  }
  return {
    areaStreams: extractTerminatedStreams(
      prgRom, AREA_ADDR_LOW_OFFSET, AREA_ADDR_HIGH_OFFSET, 0xfd, 3, 'area',
    ),
    enemyStreams: extractTerminatedStreams(
      prgRom, ENEMY_ADDR_LOW_OFFSET, ENEMY_ADDR_HIGH_OFFSET, 0xff, 1, 'enemy',
    ),
  }
}

export function applyLevelData({ areaStreams, enemyStreams }: ExtractedLevelData): void {
  areaDataStreams.splice(0, areaDataStreams.length, ...areaStreams)
  enemyDataStreams.splice(0, enemyDataStreams.length, ...enemyStreams)
}

export function loadLevelData(prgRom: Uint8Array): void {
  applyLevelData(extractLevelData(prgRom))
}
