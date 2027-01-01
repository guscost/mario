/**
 * Area pointer resolution (`FindAreaPointer`, `GetAreaDataAddrs`, `GetAreaType`
 * in `docs/SMBDIS_ASM.txt`): maps `(WorldNumber, AreaNumber)` through the ROM's
 * world/area offset tables to the corresponding level and enemy byte streams.
 */
import { AreaHeader, decodeAreaHeader } from './areaParser'
import {
  AreaAddrOffsets,
  AreaDataHOffsets,
  EnemyAddrHOffsets,
  minusWorldAreaPointer,
  WorldAddrOffsets,
} from './constants/areaPointers'
import { MinusWorld } from './constants/gameConstants'
import { areaDataStreams, enemyDataStreams } from './constants/levelData'

export interface AreaDataSources {
  areaData: readonly (Uint8Array | undefined)[]
  enemyData: readonly (Uint8Array | undefined)[]
}

type WritableAreaDataSources = {
  areaData: (Uint8Array | undefined)[]
  enemyData: (Uint8Array | undefined)[]
}

/** Data streams extracted from PRG-ROM, indexed like the original pointer tables. */
export const availableAreaData: AreaDataSources = {
  areaData: areaDataStreams,
  enemyData: enemyDataStreams,
}

export interface ResolvedAreaData {
  areaPointer: number
  areaType: number
  areaDataOffset: number
  enemyDataOffset: number
  header: AreaHeader
  areaData: Uint8Array
  objectData: Uint8Array
  enemyData: Uint8Array
}

/** GetAreaType: pointer bits d6-d5 encode water, ground, underground, or castle. */
export function getAreaType(areaPointer: number): number {
  return (areaPointer & 0x60) >> 5
}

/** FindAreaPointer: resolve WorldNumber and AreaNumber through the two offset tables. */
export function findAreaPointer(worldNumber: number, areaNumber: number): number {
  if (worldNumber === MinusWorld && areaNumber === 0 && minusWorldAreaPointer !== undefined) return minusWorldAreaPointer
  const worldOffset = WorldAddrOffsets[worldNumber]
  if (worldOffset === undefined) {
    throw new RangeError(`Invalid world number: ${worldNumber}`)
  }
  const areaPointer = AreaAddrOffsets[worldOffset + areaNumber]
  if (areaPointer === undefined) {
    throw new RangeError(`Invalid area number ${areaNumber} for world ${worldNumber}`)
  }
  return areaPointer
}

function getAreaDataOffsets(areaPointer: number) {
  const areaType = getAreaType(areaPointer)
  const index = areaPointer & 0x1f
  return {
    areaType,
    areaDataOffset: AreaDataHOffsets[areaType] + index,
    enemyDataOffset: EnemyAddrHOffsets[areaType] + index,
  }
}

export function hasAreaData(areaPointer: number, sources: AreaDataSources = availableAreaData): boolean {
  const { areaDataOffset, enemyDataOffset } = getAreaDataOffsets(areaPointer)
  return sources.areaData[areaDataOffset] !== undefined && sources.enemyData[enemyDataOffset] !== undefined
}

/** Register a complete pair at the indices derived from the packed area pointer. */
export function registerAreaData(
  sources: WritableAreaDataSources, areaPointer: number, area: Uint8Array, enemies: Uint8Array,
): void {
  if (!Number.isInteger(areaPointer) || areaPointer < 0 || areaPointer > 0xff) {
    throw new RangeError('Area pointer must be a byte')
  }
  let objectOffset = 2
  while (objectOffset < area.length && area[objectOffset] !== 0xfd) objectOffset += 2
  if (area[objectOffset] !== 0xfd || objectOffset !== area.length - 1) {
    throw new RangeError('Area file must contain a two-byte header, complete object pairs, and a final $FD')
  }
  let enemyOffset = 0
  while (enemyOffset < enemies.length && enemies[enemyOffset] !== 0xff) {
    enemyOffset += (enemies[enemyOffset] & 0x0f) === 0x0e ? 3 : 2
  }
  if (enemies[enemyOffset] !== 0xff || enemyOffset !== enemies.length - 1) {
    throw new RangeError('Enemy file must contain complete enemy records and a final $FF')
  }

  const { areaDataOffset, enemyDataOffset } = getAreaDataOffsets(areaPointer)
  sources.areaData[areaDataOffset] = area.slice()
  sources.enemyData[enemyDataOffset] = enemies.slice()
}

/** GetAreaDataAddrs: resolve a packed pointer into the original level/enemy table indices. */
export function getAreaDataAddrs(
  areaPointer: number,
  sources: AreaDataSources = availableAreaData,
): ResolvedAreaData {
  const { areaType, areaDataOffset, enemyDataOffset } = getAreaDataOffsets(areaPointer)
  const selectedAreaData = sources.areaData[areaDataOffset]
  const selectedEnemyData = sources.enemyData[enemyDataOffset]

  if (selectedAreaData === undefined || selectedEnemyData === undefined) {
    throw new RangeError(
      `Area data is not available for pointer 0x${areaPointer.toString(16).padStart(2, '0')} ` +
        `(area index ${areaDataOffset}, enemy index ${enemyDataOffset})`,
    )
  }
  if (selectedAreaData.length < 3) {
    throw new RangeError('Area data must contain a two-byte header and an object stream')
  }

  return {
    areaPointer,
    areaType,
    areaDataOffset,
    enemyDataOffset,
    header: decodeAreaHeader(selectedAreaData[0], selectedAreaData[1]),
    areaData: selectedAreaData,
    objectData: selectedAreaData.slice(2),
    enemyData: selectedEnemyData,
  }
}

export function resolveAreaData(worldNumber: number, areaNumber: number): ResolvedAreaData {
  return getAreaDataAddrs(findAreaPointer(worldNumber, areaNumber))
}
