/**
 * Area parser (`AreaParserCore` / `ProcessAreaData` / `DecodeAreaData` in
 * `docs/SMBDIS_ASM.txt`): decodes each area's 2-byte header and object stream
 * one metatile column at a time into a 13-row `MetatileBuffer` and rolling
 * 32-column `BlockBuffer`, firing callbacks for level-object runtime spawns
 * (Piranha Plants, Bullet Bill cannons, jumpsprings, flagpoles, castle flags,
 * whirlpools, frenzies, scroll locks, and Bowser's palette load).
 */

import { AXE_METATILE, BlockBuffer, JUMPSPRING_BOTTOM, JUMPSPRING_TOP } from './blockBuffer'
import { BBill_CCheep_Frenzy, FlyCheepCheepFrenzy, Stop_Frenzy } from './constants/enemyIds'
import type { GlitchToggles } from './glitches'
import {
  BRICK_WITHOUT_LINE_METATILE,
  FLAGPOLE_BALL_METATILE,
  FLAGPOLE_SHAFT_METATILE,
  QUESTION_COIN_METATILE,
  USED_BLOCK_METATILE,
  WATER_PIPE_BOTTOM_METATILE,
  WATER_PIPE_TOP_METATILE,
} from './constants/metatiles'
import {
  BSceneDataOffsets,
  BackSceneryData,
  BackSceneryMetatiles,
  FSceneDataOffsets,
  ForeSceneryData,
} from './constants/scenery'
import { TerrainMetatiles, TerrainRenderBits } from './constants/terrain'

const Bitmasks = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80] as const

export const AreaType = {
  Water: 0,
  Ground: 1,
  Underground: 2,
  Castle: 3,
} as const
export type AreaType = (typeof AreaType)[keyof typeof AreaType]

export interface AreaHeader {
  foregroundScenery: number
  backgroundColorCtrl: number
  playerEntranceCtrl: number
  gameTimerSetting: number
  terrainControl: number
  backgroundScenery: number
  areaStyle: number
  cloudTypeOverride: number
}

/** Decodes the 2-byte area header (`ProcessAreaData` header bytes 0 and 1). */
export function decodeAreaHeader(byte0: number, byte1: number): AreaHeader {
  const rawFS = byte0 & 0x07
  const foregroundScenery = rawFS >= 4 ? 0 : rawFS
  const backgroundColorCtrl = rawFS >= 4 ? rawFS : 0
  const playerEntranceCtrl = (byte0 >> 3) & 0x07
  const gameTimerSetting = (byte0 >> 6) & 0x03

  const terrainControl = byte1 & 0x0f
  const backgroundScenery = (byte1 >> 4) & 0x03
  const rawStyle = (byte1 >> 6) & 0x03
  const cloudTypeOverride = rawStyle === 3 ? 1 : 0
  const areaStyle = rawStyle === 3 ? 0 : rawStyle

  return {
    foregroundScenery,
    backgroundColorCtrl,
    playerEntranceCtrl,
    gameTimerSetting,
    terrainControl,
    backgroundScenery,
    areaStyle,
    cloudTypeOverride,
  }
}

export interface PiranhaPlantSpawn {
  x: number
  /** Pipe-mouth Y, including the status bar. */
  y: number
}

export interface CannonSpawn { x: number; y: number }
export interface JumpspringSpawn { x: number; y: number }
export interface WhirlpoolBounds { left: number; length: number }

class AreaParserState {
  flagpoleColumn?: number
  castleFlagColumn?: number
  onPiranhaPlantParsed?: (spawn: PiranhaPlantSpawn) => void
  onCannonParsed?: (spawn: CannonSpawn) => void
  onJumpspringParsed?: (spawn: JumpspringSpawn) => void
  onFlagpoleParsed?: (column: number) => void
  onCastleFlagParsed?: () => void
  onWhirlpoolParsed?: (bounds: WhirlpoolBounds) => void
  onFrenzyParsed?: (id: number) => void
  onScrollLockParsed?: (warpZone: boolean) => void
  coinBrickParsed = false
  hidden1UpAvailable = false
  areaData: Uint8Array
  areaDataOffset = 0
  currentColumnPos = 0
  currentPageLoc = 0
  areaObjectPageSel = 0
  areaObjectPageLoc = 0
  behindAreaParserFlag = 0
  objectOffset = 2
  areaObjectLength: Int16Array = new Int16Array(3).fill(-1)
  areaObjOffsetBuffer: Int32Array = new Int32Array(3)
  loopCommand = false
  readonly collisionProbeTail = new Uint8Array(14)
  readonly metatileBuffer = this.collisionProbeTail.subarray(1)

  areaType: number
  readonly areaStyle: number
  worldNumber: number
  terrainControl: number
  backgroundScenery: number
  foregroundScenery: number
  backgroundColorCtrl: number
  cloudTypeOverride: number
  bowserPaletteLoaded = false
  staircaseControl = 0

  constructor(areaData: Uint8Array, header: AreaHeader, areaType: number, worldNumber: number, readonly areaNumber: number) {
    this.areaData = areaData
    this.areaType = areaType
    this.areaStyle = header.areaStyle
    this.worldNumber = worldNumber
    this.terrainControl = header.terrainControl
    this.backgroundScenery = header.backgroundScenery
    this.foregroundScenery = header.foregroundScenery
    this.backgroundColorCtrl = header.backgroundColorCtrl
    this.cloudTypeOverride = header.cloudTypeOverride
  }

  /** RenderUnderPart: writes `tile` from `startRow` downward for `height` extra rows,
   * honoring the original's "wait one row" priority rules for certain existing tiles. */
  renderUnderPart(startRow: number, height: number, tile: number): void {
    let x = startRow
    let h = height
    for (;;) {
      const cur = this.metatileBuffer[x]
      let draw = true
      if (cur !== 0) {
        if (cur === 0x17 || cur === 0x1a) draw = false
        else if (cur === 0xc0) draw = true
        else if (cur >= 0xc0) draw = false
        else if (cur === 0x54) draw = tile !== 0x50
      }
      if (draw) this.metatileBuffer[x] = tile
      x++
      if (x >= 13) break
      h--
      if (h < 0) break
    }
  }

  /** GetLrgObjAttrib: reads the object's own 2 bytes (via the offset buffer) for row + length/height. */
  getLrgObjAttrib(x: number): { row: number; len: number } {
    const y = this.areaObjOffsetBuffer[x]
    const row = this.areaData[y] & 0x0f
    const len = this.areaData[y + 1] & 0x0f
    return { row, len }
  }

  /** ChkLrgObjFixedLength: initializes AreaObjectLength[x] to `defaultLen` on first visit. */
  chkLrgObjFixedLength(x: number, defaultLen: number): { len: number; justStarting: boolean } {
    if (this.areaObjectLength[x] >= 0) {
      return { len: this.areaObjectLength[x], justStarting: false }
    }
    this.areaObjectLength[x] = defaultLen
    return { len: defaultLen, justStarting: true }
  }

  /** ChkLrgObjLength: like ChkLrgObjFixedLength, but the default length comes from the object's own bytes. */
  chkLrgObjLength(x: number): { row: number; len: number; justStarting: boolean } {
    const { row, len } = this.getLrgObjAttrib(x)
    const result = this.chkLrgObjFixedLength(x, len)
    return { row, len: result.len, justStarting: result.justStarting }
  }

  getAreaObjXPosition(): number {
    return this.currentColumnPos * 16
  }
}

// ---------------------------------------------------------------------------
// Object handlers. Each receives (state, bufX, id) where `id` is the raw
// pre-adder object identifier (`AreaParserJumpEngine` in docs/SMBDIS_ASM.txt).
// ---------------------------------------------------------------------------

type Handler = (s: AreaParserState, x: number, id: number) => void

const VerticalPipeData = new Uint8Array(8)
const SolidBlockMetatiles = new Uint8Array(4)
const BrickMetatiles = new Uint8Array(5)
const CoinMetatileData = new Uint8Array(4)
const HoleMetatiles = new Uint8Array(4)
const PulleyRopeMetatiles = new Uint8Array(3)
const CastleMetatiles = new Uint8Array(55)
const StaircaseHeightData = new Uint8Array(9)
const StaircaseRowData = new Uint8Array(9)
const BrickQBlockMetatiles = new Uint8Array(14)
const SidePipeShaftData = new Uint8Array(4)
const SidePipeTopPart = new Uint8Array(4)
const SidePipeBottomPart = new Uint8Array(4)

export function loadAreaParserData(prgRom: Uint8Array): void {
  PulleyRopeMetatiles.set(prgRom.subarray(0x17b7, 0x17ba))
  CastleMetatiles.set(prgRom.subarray(0x17cf, 0x1806))
  SidePipeShaftData.set(prgRom.subarray(0x189f, 0x18a3))
  SidePipeTopPart.set(prgRom.subarray(0x18a3, 0x18a7))
  SidePipeBottomPart.set(prgRom.subarray(0x18a7, 0x18ab))
  VerticalPipeData.set(prgRom.subarray(0x18dd, 0x18e5))
  CoinMetatileData.set(prgRom.subarray(0x19ee, 0x19f2))
  SolidBlockMetatiles.set(prgRom.subarray(0x1a25, 0x1a29))
  BrickMetatiles.set(prgRom.subarray(0x1a29, 0x1a2e))
  StaircaseHeightData.set(prgRom.subarray(0x1aa5, 0x1aae))
  StaircaseRowData.set(prgRom.subarray(0x1aae, 0x1ab7))
  HoleMetatiles.set(prgRom.subarray(0x1b3d, 0x1b41))
  BrickQBlockMetatiles.set(prgRom.subarray(0x3de8, 0x3df6))
}

function verticalPipe(s: AreaParserState, x: number): void {
  const { len: remaining, justStarting } = s.chkLrgObjFixedLength(x, 1)
  const { row, len } = s.getLrgObjAttrib(x)
  if (justStarting && (s.worldNumber !== 0 || s.areaNumber !== 0)) {
    s.onPiranhaPlantParsed?.({
      x: s.currentPageLoc * 256 + s.getAreaObjXPosition() + 8,
      y: row * 16 + 32,
    })
  }
  const height = len & 0x07
  const pipeDataIdx = remaining + ((len & 0x08) === 0 ? 4 : 0)
  s.metatileBuffer[row] = VerticalPipeData[pipeDataIdx]
  s.renderUnderPart(row + 1, height - 1, VerticalPipeData[pipeDataIdx + 2])
}

function rowOfBricks(s: AreaParserState, x: number): void {
  const areaTypeIdx = s.cloudTypeOverride ? 4 : s.areaType
  const tile = BrickMetatiles[areaTypeIdx]
  const { row } = s.chkLrgObjLength(x)
  s.renderUnderPart(row, 0, tile)
}

function rowOfSolidBlocks(s: AreaParserState, x: number): void {
  const tile = SolidBlockMetatiles[s.areaType]
  const { row } = s.chkLrgObjLength(x)
  s.renderUnderPart(row, 0, tile)
}

function rowOfCoins(s: AreaParserState, x: number): void {
  const tile = CoinMetatileData[s.areaType]
  const { row } = s.chkLrgObjLength(x)
  s.renderUnderPart(row, 0, tile)
}

function columnOfBricks(s: AreaParserState, x: number): void {
  // ColumnOfBricks and ColumnOfSolidBlocks call GetLrgObjAttrib directly (not
  // ChkLrgObjLength/ChkLrgObjFixedLength): they render a vertical stack in a
  // single column pass without reserving an AreaObjectLength slot.
  const tile = BrickMetatiles[s.areaType]
  const { row, len } = s.getLrgObjAttrib(x)
  s.renderUnderPart(row, len, tile)
}

function columnOfSolidBlocks(s: AreaParserState, x: number): void {
  const tile = SolidBlockMetatiles[s.areaType]
  const { row, len } = s.getLrgObjAttrib(x)
  s.renderUnderPart(row, len, tile)
}

function holeEmpty(s: AreaParserState, x: number): void {
  const { len, justStarting } = s.chkLrgObjLength(x)
  if (justStarting && s.areaType === AreaType.Water) {
    s.onWhirlpoolParsed?.({
      left: s.currentPageLoc * 256 + s.getAreaObjXPosition() - 16,
      length: ((len + 2) * 16) & 0xff,
    })
  }
  const tile = HoleMetatiles[s.areaType]
  s.renderUnderPart(8, 0x0f, tile)
}

function pulleyRopeObject(s: AreaParserState, x: number): void {
  const { len, justStarting } = s.chkLrgObjLength(x)
  let idx = 0
  if (!justStarting) {
    idx = len > 0 ? 1 : 2
  }
  s.metatileBuffer[0] = PulleyRopeMetatiles[idx]
}

function bridgeAt(row: number): Handler {
  return (s, x) => {
    s.chkLrgObjLength(x)
    s.metatileBuffer[row] = 0x0b
    s.renderUnderPart(row + 1, 0, 0x63)
  }
}

function holeWater(s: AreaParserState, x: number): void {
  s.chkLrgObjLength(x)
  s.metatileBuffer[10] = 0x86
  s.renderUnderPart(11, 1, 0x87)
}

function questionBlockRowHigh(s: AreaParserState, x: number): void {
  s.chkLrgObjLength(x)
  s.metatileBuffer[3] = QUESTION_COIN_METATILE
}

function questionBlockRowLow(s: AreaParserState, x: number): void {
  s.chkLrgObjLength(x)
  s.metatileBuffer[7] = QUESTION_COIN_METATILE
}

function endlessRope(s: AreaParserState): void {
  s.renderUnderPart(0, 0x0f, 0x40)
}

function balancePlatRope(s: AreaParserState, x: number): void {
  s.renderUnderPart(1, 0x0f, 0x44)
  const { len } = s.getLrgObjAttrib(x)
  s.renderUnderPart(1, len, 0x40)
}

function castleObject(s: AreaParserState, x: number): void {
  const { len: row } = s.getLrgObjAttrib(x)
  const { len } = s.chkLrgObjFixedLength(x, 4)
  for (let rowIdx = row, dataIdx = len; rowIdx < 11; rowIdx++, dataIdx += 5) {
    s.metatileBuffer[rowIdx] = CastleMetatiles[dataIdx]
  }
  if (s.currentPageLoc === 0) return
  if (len === 1 || (row === 0 && len === 3)) {
    s.metatileBuffer[10] = BRICK_WITHOUT_LINE_METATILE
  } else if (len === 2) {
    s.castleFlagColumn = (s.currentPageLoc << 4) | s.currentColumnPos
    s.onCastleFlagParsed?.()
  }
}

function staircaseObject(s: AreaParserState, x: number): void {
  const { justStarting } = s.chkLrgObjLength(x)
  if (justStarting) s.staircaseControl = 9
  s.staircaseControl--
  const idx = s.staircaseControl
  const row = StaircaseRowData[idx]
  const height = StaircaseHeightData[idx]
  s.renderUnderPart(row, height, 0x61)
}

function jumpspring(s: AreaParserState, x: number): void {
  const { row } = s.getLrgObjAttrib(x)
  s.onJumpspringParsed?.({ x: (s.currentPageLoc * 16 + s.currentColumnPos) * 16, y: row * 16 + 32 })
  s.metatileBuffer[row] = JUMPSPRING_TOP
  s.metatileBuffer[row + 1] = JUMPSPRING_BOTTOM
}

function questionBlock(s: AreaParserState, x: number, id: number): void {
  const tile = BrickQBlockMetatiles[id]
  const { row } = s.getLrgObjAttrib(x)
  s.renderUnderPart(row, 0, tile)
}

function hidden1UpBlock(s: AreaParserState, x: number, id: number): void {
  if (!s.hidden1UpAvailable) return
  s.hidden1UpAvailable = false
  brickWithItem(s, x, id)
}

function brickWithItem(s: AreaParserState, x: number, id: number): void {
  const adder = s.areaType === AreaType.Ground ? 0 : 5
  const y = adder + id
  const tile = BrickQBlockMetatiles[y]
  const { row } = s.getLrgObjAttrib(x)
  s.renderUnderPart(row, 0, tile)
}

function brickWithCoins(s: AreaParserState, x: number, id: number): void {
  s.coinBrickParsed = true
  brickWithItem(s, x, id)
}

function waterPipe(s: AreaParserState, x: number): void {
  const { row } = s.getLrgObjAttrib(x)
  s.metatileBuffer[row] = WATER_PIPE_TOP_METATILE
  s.metatileBuffer[row + 1] = WATER_PIPE_BOTTOM_METATILE
}

function emptyBlock(s: AreaParserState, x: number): void {
  const { row } = s.getLrgObjAttrib(x)
  s.renderUnderPart(row, 0, USED_BLOCK_METATILE)
}

function introPipe(s: AreaParserState, x: number): void {
  const { len } = s.chkLrgObjFixedLength(x, 3)
  if (renderSidewaysPipe(s, len, 10)) {
    s.metatileBuffer.fill(0, 0, 7)
    s.metatileBuffer[7] = VerticalPipeData[len]
  }
}

function exitPipe(s: AreaParserState, x: number): void {
  const { len } = s.chkLrgObjFixedLength(x, 3)
  renderSidewaysPipe(s, len, s.getLrgObjAttrib(x).len)
}

function renderSidewaysPipe(s: AreaParserState, remaining: number, heightNibble: number): boolean {
  const vLen = heightNibble - 2
  const shaftTile = SidePipeShaftData[remaining]
  const baseRow = vLen + 1
  if (shaftTile !== 0x00) {
    s.renderUnderPart(0, vLen, shaftTile)
  }
  s.metatileBuffer[baseRow] = SidePipeTopPart[remaining]
  s.metatileBuffer[baseRow + 1] = SidePipeBottomPart[remaining]
  return shaftTile !== 0
}

function flagBallsResidual(s: AreaParserState, x: number): void {
  const { row } = s.getLrgObjAttrib(x)
  s.renderUnderPart(2, row, 0x6d)
}

function flagpoleObject(s: AreaParserState): void {
  s.metatileBuffer[0] = FLAGPOLE_BALL_METATILE
  s.renderUnderPart(1, 8, FLAGPOLE_SHAFT_METATILE)
  s.metatileBuffer[10] = 0x61
  s.flagpoleColumn = (s.currentPageLoc << 4) | s.currentColumnPos
  s.onFlagpoleParsed?.(s.flagpoleColumn)
}

function axeObj(s: AreaParserState, x: number, id: number): void {
  s.bowserPaletteLoaded = true
  chainObj(s, x, id)
}
const C_ObjectRow = [0x06, 0x07, 0x08] as const
const C_ObjectMetatile = [AXE_METATILE, 0x0c, 0x89] as const
function chainObj(s: AreaParserState, _x: number, id: number): void {
  const idx = id - 2
  const row = C_ObjectRow[idx]
  const tile = C_ObjectMetatile[idx]
  if (row === undefined) return
  s.renderUnderPart(row, 0, tile)
}

function castleBridgeObj(s: AreaParserState, x: number, id: number): void {
  s.chkLrgObjFixedLength(x, 12)
  chainObj(s, x, id)
}

function scrollLockObjectWarp(s: AreaParserState): void {
  s.onScrollLockParsed?.(true)
}
function scrollLockObject(s: AreaParserState): void {
  s.onScrollLockParsed?.(false)
}
const areaFrenzyIds = [FlyCheepCheepFrenzy, BBill_CCheep_Frenzy, Stop_Frenzy]

function areaFrenzy(s: AreaParserState, _x: number, id: number): void {
  s.onFrenzyParsed?.(areaFrenzyIds[id - 8])
}
function loopCmdE(): void {
  // The enemy pass evaluates the flag set by DecodeAreaData.
}

function alterAreaAttributes(s: AreaParserState, x: number): void {
  const y = s.areaObjOffsetBuffer[x] + 1
  const b = s.areaData[y]
  if ((b & 0x40) === 0) {
    s.terrainControl = b & 0x0f
    s.backgroundScenery = (b & 0x30) >> 4
  } else {
    const v = b & 0x07
    if (v >= 4) {
      s.backgroundColorCtrl = v
      s.foregroundScenery = 0
    } else {
      s.foregroundScenery = v
    }
  }
}

function areaStyleObject(s: AreaParserState, x: number): void {
  if (s.areaStyle === 2) {
    const { row, len } = s.getLrgObjAttrib(x)
    s.metatileBuffer[row] = 0x64
    if (len >= 1) s.metatileBuffer[row + 1] = 0x65
    if (len >= 2) s.renderUnderPart(row + 2, len - 2, 0x66)
    s.onCannonParsed?.({ x: (s.currentPageLoc * 16 + s.currentColumnPos) * 16, y: row * 16 + 32 })
    return
  }
  if (s.areaStyle !== 0 && s.areaStyle !== 1) return

  const { row, len, justStarting } = s.chkLrgObjLength(x)
  if (s.areaStyle === 1) {
    if (justStarting || len === 0) {
      s.renderUnderPart(row, 0, justStarting ? 0x19 : 0x1b)
    } else {
      s.metatileBuffer[row] = 0x1a
      if (len === (s.getLrgObjAttrib(x).len >> 1)) {
        s.metatileBuffer[row + 1] = 0x4f
        s.renderUnderPart(row + 2, 0x0f, 0x50)
      }
    }
    return
  }
  if (justStarting && (s.currentPageLoc !== 0 || s.currentColumnPos !== 0)) {
    s.renderUnderPart(row, 0, 0x16)
  } else if (!justStarting && len === 0) {
    s.renderUnderPart(row, 0, 0x18)
  } else {
    s.metatileBuffer[row] = 0x17
    s.renderUnderPart(row + 1, 0x0f, 0x4c)
  }
}

const HANDLERS: Handler[] = [
  // Large objects, rows 0-11 (adder 0)
  verticalPipe,
  areaStyleObject,
  rowOfBricks,
  rowOfSolidBlocks,
  rowOfCoins,
  columnOfBricks,
  columnOfSolidBlocks,
  verticalPipe,
  // Row 12 special objects (adder 8)
  holeEmpty,
  pulleyRopeObject,
  bridgeAt(6),
  bridgeAt(7),
  bridgeAt(9),
  holeWater,
  questionBlockRowHigh,
  questionBlockRowLow,
  // Row 15 special objects (adder 16)
  endlessRope,
  balancePlatRope,
  castleObject,
  staircaseObject,
  exitPipe,
  flagBallsResidual,
  // Small objects, rows 0-11 (adder 22)
  questionBlock,
  questionBlock,
  questionBlock,
  hidden1UpBlock,
  brickWithItem,
  brickWithItem,
  brickWithItem,
  brickWithCoins,
  brickWithItem,
  waterPipe,
  emptyBlock,
  jumpspring,
  // Row 13 objects with d6 set (adder 34)
  introPipe,
  flagpoleObject,
  axeObj,
  chainObj,
  castleBridgeObj,
  scrollLockObjectWarp,
  scrollLockObject,
  scrollLockObject,
  areaFrenzy,
  areaFrenzy,
  areaFrenzy,
  loopCmdE,
  // Row 14 handler (fixed id 0x2e = 46)
  alterAreaAttributes,
]

const LARGE_OBJECT_ADDER = 0
const ROW_12_ADDER = 8
const ROW_15_ADDER = 16
const SMALL_OBJECT_ADDER = 22
const ROW_13_ADDER = 34
const ALTER_AREA_HANDLER_INDEX = 46

// ---------------------------------------------------------------------------
// DecodeAreaData / ProcessAreaData port
// ---------------------------------------------------------------------------

function decodeAreaData(s: AreaParserState, x: number): void {
  const y = s.areaObjectLength[x] >= 0 ? s.areaObjOffsetBuffer[x] : s.areaDataOffset
  const b0 = s.areaData[y]
  if (b0 === 0xfd) return
  const rowNibble = b0 & 0x0f

  let adder: number
  let id: number

  if (rowNibble === 0x0e) {
    runObject(s, x, ALTER_AREA_HANDLER_INDEX, 0x2e)
    return
  }
  if (rowNibble === 0x0d) {
    const b1 = s.areaData[y + 1]
    if ((b1 & 0x40) === 0) return // page-control object; already handled by ProcessAreaData
    if ((b1 & 0x7f) === 0x4b) s.loopCommand = true
    id = b1 & 0x3f
    adder = ROW_13_ADDER
    runObject(s, x, adder + id, id)
    return
  }
  if (rowNibble === 0x0f) {
    adder = ROW_15_ADDER
    const b1 = s.areaData[y + 1]
    id = (b1 & 0x70) >> 4
  } else if (rowNibble === 0x0c) {
    adder = ROW_12_ADDER
    const b1 = s.areaData[y + 1]
    id = (b1 & 0x70) >> 4
  } else {
    // ordinary rows 0-11
    const b1 = s.areaData[y + 1]
    if ((b1 & 0x70) !== 0) {
      let val = b1 & 0x70
      if (val === 0x70 && (b1 & 0x08) !== 0) val = 0x00
      adder = LARGE_OBJECT_ADDER
      id = val >> 4
    } else {
      adder = SMALL_OBJECT_ADDER
      id = b1 & 0x0f
    }
  }
  runObject(s, x, adder + id, id)
}

/** NormObj/RunAObj: handles the page/column "is this object at our current position" gating,
 * then either continues an in-progress object or starts a new one and dispatches it. */
function runObject(s: AreaParserState, x: number, dispatchIndex: number, id: number): void {
  if (s.areaObjectLength[x] >= 0) {
    HANDLERS[dispatchIndex]?.(s, x, id)
    return
  }
  if (s.areaObjectPageLoc !== s.currentPageLoc) {
    return
  }
  const y = s.areaDataOffset
  const objColumn = (s.areaData[y] & 0xf0) >> 4
  if (objColumn !== s.currentColumnPos) return
  s.areaObjOffsetBuffer[x] = s.areaDataOffset
  incAreaObjOffset(s)
  HANDLERS[dispatchIndex]?.(s, x, id)
}

function incAreaObjOffset(s: AreaParserState): void {
  s.areaDataOffset += 2
  s.areaObjectPageSel = 0
}

/** ProcessAreaData: one column's worth of object-stream processing, across the 3 concurrent object slots. */
function processAreaData(s: AreaParserState): void {
  // Bound parser work even for malformed or out-of-order object records.
  let guard = 0
  do {
    s.behindAreaParserFlag = 0
    for (let x = 2; x >= 0; x--) {
      s.objectOffset = x
      const b0 = s.areaData[s.areaDataOffset]
      if (b0 !== 0xfd && s.areaObjectLength[x] < 0) {
        const b1 = s.areaData[s.areaDataOffset + 1]
        if ((b1 & 0x80) !== 0 && s.areaObjectPageSel === 0) {
          s.areaObjectPageSel = 1
          s.areaObjectPageLoc++
        }
        const rowNibble = b0 & 0x0f
        if (rowNibble === 0x0d) {
          // Only treat as a page-control record (skipping decode without rereading
          // AreaObjectPageLoc) when both d6 is clear and AreaObjectPageSel is 0;
          // otherwise fall through to CheckRear / DecodeAreaData.
          if ((b1 & 0x40) === 0 && s.areaObjectPageSel === 0) {
            s.areaObjectPageLoc = b1 & 0x1f
            s.areaObjectPageSel = 1
            incAreaObjOffset(s)
            advanceLength(s, x)
            continue
          }
        }
        if (s.areaObjectPageLoc < s.currentPageLoc) {
          s.behindAreaParserFlag = 1
          incAreaObjOffset(s)
        } else {
          decodeAreaData(s, x)
        }
      } else {
        decodeAreaData(s, x)
      }
      advanceLength(s, x)
    }
    guard++
  } while (s.behindAreaParserFlag !== 0 && guard < 1000)
}

function advanceLength(s: AreaParserState, x: number): void {
  if (s.areaObjectLength[x] < 0) return
  s.areaObjectLength[x]--
}

/** AreaParserCore's RenderSceneryTerrain: fills MetatileBuffer with background/foreground
 * scenery and terrain for the current column, before ProcessAreaData overwrites with objects. */
function renderSceneryTerrain(s: AreaParserState): void {
  s.metatileBuffer.fill(0)

  if (s.backgroundScenery !== 0) {
    const pageOffset = s.currentPageLoc % 3
    const idx = (pageOffset << 4) + BSceneDataOffsets[s.backgroundScenery - 1] + s.currentColumnPos
    const val = BackSceneryData[idx]
    if (val !== 0) {
      const lowNibble = (val & 0x0f) - 1
      let metatileOffset = lowNibble * 3
      let row = (val & 0xf0) >> 4
      let counter = 3
      for (;;) {
        s.metatileBuffer[row] = BackSceneryMetatiles[metatileOffset]
        metatileOffset++
        row++
        if (row === 0x0b) break
        counter--
        if (counter === 0) break
      }
    }
  }

  if (s.foregroundScenery !== 0) {
    let y = FSceneDataOffsets[s.foregroundScenery - 1]
    for (let col = 0; col < 13; col++) {
      const val = ForeSceneryData[y]
      if (val !== 0) s.metatileBuffer[col] = val
      y++
    }
  }

  let terrainTile: number
  if (s.areaType === AreaType.Water && s.worldNumber === 7) {
    terrainTile = 0x62
  } else {
    terrainTile = TerrainMetatiles[s.areaType]
    if (s.cloudTypeOverride) terrainTile = 0x88
  }

  let col = 0
  let y = s.terrainControl * 2
  outer: for (;;) {
    let bits = TerrainRenderBits[y]
    y++
    if (s.cloudTypeOverride && col !== 0) bits &= 0x08
    for (let bit = 0; bit < 8; bit++) {
      if (bits & Bitmasks[bit]) s.metatileBuffer[col] = terrainTile
      col++
      if (col === 13) break outer
      if (s.areaType === AreaType.Underground && col === 11) terrainTile = 0x54
    }
  }
}

export interface ParsedArea {
  columns: Uint8Array[] // one 13-byte MetatileBuffer per column
}

export interface AreaColumnParserOptions {
  readProbeSpillByte?: (address: number) => number | undefined
  clearProbeSpillByte?: (address: number) => boolean
  glitches?: Readonly<Pick<GlitchToggles, 'collisionProbeSpillover'>>
  onCoinBrickParsed?: () => void
  hidden1UpAvailable?: boolean
  areaNumber?: number
  onPiranhaPlantParsed?: (spawn: PiranhaPlantSpawn) => void
  onCannonParsed?: (spawn: CannonSpawn) => void
  onJumpspringParsed?: (spawn: JumpspringSpawn) => void
  onFlagpoleParsed?: (column: number) => void
  onCastleFlagParsed?: () => void
  onWhirlpoolParsed?: (bounds: WhirlpoolBounds) => void
  onFrenzyParsed?: (id: number) => void
  onScrollLockParsed?: (warpZone: boolean) => void
}

export interface AreaColumnParser {
  readonly blockBuffer: BlockBuffer
  readonly currentColumnPos: number
  readonly currentPageLoc: number
  readonly loopCommand: boolean
  readonly metatileBuffer: Uint8Array
  readonly hidden1UpAvailable: boolean
  readonly flagpoleColumn: number | undefined
  readonly castleFlagColumn: number | undefined
  readonly backgroundColorCtrl: number
  readonly bowserPaletteLoaded: boolean
  clearLoopCommand(): void
  rewindLoop(areaDataOffset: number): void
  parseColumn(): void
  incrementColumn(): void
}

export function createAreaColumnParser(
  objectData: Uint8Array,
  header: AreaHeader,
  areaType: number,
  worldNumber: number,
  startPage = 0,
  options: AreaColumnParserOptions = {},
): AreaColumnParser {
  const state = new AreaParserState(objectData, header, areaType, worldNumber, options.areaNumber ?? 0)
  state.hidden1UpAvailable = options.hidden1UpAvailable ?? false
  function incrementColumn(): void {
    state.currentColumnPos = (state.currentColumnPos + 1) & 0x0f
    if (state.currentColumnPos === 0) state.currentPageLoc++
    state.collisionProbeTail[0] = (state.collisionProbeTail[0] + 1) & 0x1f
  }

  // Replay prior columns to reconstruct object/terrain state before a halfway entrance.
  while (state.currentPageLoc < startPage) {
    renderSceneryTerrain(state)
    processAreaData(state)
    incrementColumn()
  }
  // Backloading skips loop markers and non-row-14 runtime triggers behind the entrance page.
  state.loopCommand = false
  state.bowserPaletteLoaded = false
  state.onPiranhaPlantParsed = options.onPiranhaPlantParsed
  state.onCannonParsed = options.onCannonParsed
  state.onJumpspringParsed = options.onJumpspringParsed
  state.onFlagpoleParsed = options.onFlagpoleParsed
  state.onCastleFlagParsed = options.onCastleFlagParsed
  state.onWhirlpoolParsed = options.onWhirlpoolParsed
  state.onFrenzyParsed = options.onFrenzyParsed
  state.onScrollLockParsed = options.onScrollLockParsed

  const blockBuffer = new BlockBuffer(
    state.collisionProbeTail,
    options.readProbeSpillByte,
    options.clearProbeSpillByte,
    options.glitches,
  )
  return {
    blockBuffer,
    get currentColumnPos() {
      return state.currentColumnPos
    },
    get currentPageLoc() {
      return state.currentPageLoc
    },
    get loopCommand() {
      return state.loopCommand
    },
    clearLoopCommand(): void {
      state.loopCommand = false
    },
    rewindLoop(areaDataOffset: number): void {
      if (areaDataOffset >= state.areaData.length) {
        throw new RangeError(`Castle loop offset $${areaDataOffset.toString(16)} is outside the area stream`)
      }
      state.currentPageLoc -= 4
      state.areaObjectPageLoc -= 4
      state.areaObjectPageSel = 0
      state.areaDataOffset = areaDataOffset
    },
    get metatileBuffer() {
      return state.metatileBuffer
    },
    get hidden1UpAvailable() {
      return state.hidden1UpAvailable
    },
    get flagpoleColumn() {
      return state.flagpoleColumn
    },
    get castleFlagColumn() {
      return state.castleFlagColumn
    },
    get backgroundColorCtrl() {
      return state.backgroundColorCtrl
    },
    get bowserPaletteLoaded() {
      return state.bowserPaletteLoaded
    },
    parseColumn(): void {
      state.coinBrickParsed = false
      renderSceneryTerrain(state)
      processAreaData(state)
      if (state.coinBrickParsed) options.onCoinBrickParsed?.()
      const column = (state.currentPageLoc << 4) | state.currentColumnPos
      blockBuffer.writeColumn(column, state.metatileBuffer)
    },
    incrementColumn,
  }
}

/**
 * Runs the area parser for `columnCount` columns starting at column 0 / page 0.
 * `objectData` is the level-object byte stream AFTER the 2-byte header.
 */
export function parseArea(
  objectData: Uint8Array,
  header: AreaHeader,
  areaType: number,
  worldNumber: number,
  columnCount: number,
): ParsedArea {
  const parser = createAreaColumnParser(objectData, header, areaType, worldNumber)
  const columns: Uint8Array[] = []

  for (let i = 0; i < columnCount; i++) {
    parser.parseColumn()
    columns.push(parser.metatileBuffer.slice())
    parser.incrementColumn()
  }

  return { columns }
}
