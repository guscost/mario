/**
 * Shared enemy PRG-ROM lookup tables, sprite/pose types, bounding-box
 * builders, and offscreen/demotion helpers used across the enemy subsystem.
 */
import {
  Bloober,
  Bowser,
  BuzzyBeetle,
  DemotedRedKoopa,
  DummyEnemy,
  Goomba,
  GreenKoopa,
  HammerBro,
  Lakitu,
  PiranhaPlant,
  RedKoopa,
  Spiny,
} from '../constants/enemyIds'
import type { CollisionBox } from '../player'
import type { RetainedPowerUpMotion, RetainedSlotKoopa } from '../powerUps'
import type { FloatingScore } from '../scorePopup'

export const ORDINARY_ENEMY_SLOTS = 5
export const MASKED_ENEMY_BOX: CollisionBox = { left: 0xff, right: 0xff, top: 0xff, bottom: 0xff }
export const FIREWORKS_INTERVAL = 0x20
export const CastleFlagSlot = Symbol('CastleFlagSlot')
export const FireworkSlot = Symbol('FireworkSlot')
export const OrdinaryPowerUpSlot = Symbol('OrdinaryPowerUpSlot')

export const bowserPatrolRanges = new Uint8Array(4)
export const bowserFlameTimers = new Uint8Array(8)
export const bowserFlameHeights = new Uint8Array(4)
export const frenzyHeights = new Uint8Array(8)
export const flyingFishOffsets = new Uint8Array(16)
export const flyingFishSpeeds = new Uint8Array(12)
export const flyingFishDelays = new Uint8Array(4)
// The unchecked 4-bit lookup continues into FlyCCBPriority and the first six instruction bytes.
export const flyingFishForceThresholds = new Uint8Array(16)
export const bowserIdentities = [Goomba, GreenKoopa, BuzzyBeetle, Spiny, Lakitu, Bloober, HammerBro, Bowser] as const
export const bridgeCollapseData = new Uint8Array(15)
const firebarOffsetsFlat = new Uint8Array(99)
export const firebarOffsets = Array.from({ length: 11 }, (_, row) => firebarOffsetsFlat.subarray(row * 9, (row + 1) * 9))
export const firebarMirror = new Uint8Array(4)

export function loadEnemyTablesData(prgRom: Uint8Array): void {
  flyingFishOffsets.set(prgRom.subarray(0x4488, 0x4498))
  flyingFishSpeeds.set(prgRom.subarray(0x4498, 0x44a4))
  flyingFishDelays.set(prgRom.subarray(0x44a4, 0x44a8))
  bowserFlameHeights.set(prgRom.subarray(0x459d, 0x45a1))
  frenzyHeights.set(prgRom.subarray(0x4692, 0x469a))
  firebarOffsetsFlat.set(prgRom.subarray(0x4cc7, 0x4d2a))
  firebarMirror.set(prgRom.subarray(0x4d2a, 0x4d2e))
  flyingFishForceThresholds.set(prgRom.subarray(0x4ed5, 0x4ee5))
  bridgeCollapseData.set(prgRom.subarray(0x4fdd, 0x4fec))
  bowserPatrolRanges.set(prgRom.subarray(0x5061, 0x5065))
  bowserFlameTimers.set(prgRom.subarray(0x51d1, 0x51d9))
}

export type KoopaPose =
  | 'walk1'
  | 'walk2'
  | 'wing1'
  | 'wing2'
  | 'shell'
  | 'wakingShell'
  | 'upsideDownShell'
  | 'wakingUpsideDownShell'
export type BowserPose = 'front' | 'frontOpen' | 'rear' | 'rearAlternate'
export type BowserDisguise = Exclude<(typeof bowserIdentities)[number], typeof Bowser>
export type CastleRescuePose = 'retainer' | 'princess'
export type HammerBroPose = 'walk1' | 'walk2' | 'throw1' | 'throw2' | 'defeated'

export interface FirebarSegment {
  x: number
  y: number
  oamOffset?: number
}

export interface EnemySprite {
  x: number
  y: number
  flipH: boolean
  flipV?: true
  flattened?: true
  koopa?: KoopaPose
  red?: true
  buzzy?: true
  piranhaFrame?: 0 | 1
  platformTiles?: 3 | 4 | 6
  jumpspringFrame?: 0 | 1 | 2
  vineHeight?: number
  vineStartY?: number
  linkedVine?: true
  vineTailOamOffset?: number
  firebar?: { alternate: boolean; pivotOamOffset?: number; segments: readonly FirebarSegment[] }
  bowserFlame?: true
  podoboo?: true
  hammerBro?: HammerBroPose
  bulletBill?: { behindBackground: boolean }
  fishFrame?: 0 | 1
  greyFish?: true
  bloober?: 'compact' | 'extended'
  lakitu?: 'raised' | 'ducked'
  spiny?: { egg: boolean; alternate: boolean }
  dummy?: 'base' | 'alternate'
  bowserPose?: BowserPose
  bowserDisguise?: BowserDisguise
  castleRescue?: CastleRescuePose
}

export interface ScoreTarget {
  screenX: number
  y: number
  scorePopup?: FloatingScore
}

export type ScoreRecipient = Pick<ScoreTarget, 'y' | 'scorePopup'>

export type NormalEnemyId =
  | typeof Goomba
  | typeof GreenKoopa
  | typeof RedKoopa
  | typeof DemotedRedKoopa
  | typeof BuzzyBeetle
  | typeof DummyEnemy

export interface FireworkState {
  x: number
  y: number
  frame: number
  timer: number
  drawn?: true
  warnedPose?: number
}

export interface RetiredEnemyMotion {
  x: number
  y: number
  xSpeed: number
  xPositionFraction: number
  ySpeed: number
  yMoveForce: number
  yPositionFraction: number
  movingDirection: number
  boundBoxControl: number
}

export type EnemyPositionFractions = Partial<Pick<RetiredEnemyMotion, 'xPositionFraction' | 'yPositionFraction'>>

export function savedEnemyBoxInView(screenX: number, y: number): boolean {
  return screenX >= -7 && screenX <= 255 && y >= -15 && y < 0xf0
}

export function nearFirebarPoint(a: number, b: number): boolean {
  return Math.abs(((a - b + 0x80) & 0xff) - 0x80) < 8
}

export function limitedLeftBound(screenLeftX: number): number {
  const low = screenLeftX & 0xff
  const page = screenLeftX >> 8
  // OffscreenBoundsCheck LimitB (HammerBro/PiranhaPlant): C=1, adc #$38; ExtendLB: sbc #$48.
  const added = low + 0x39
  const sub = (added & 0xff) - 0x48 - (added > 0xff ? 0 : 1)
  return ((page - (sub < 0 ? 1 : 0)) << 8) | (sub & 0xff)
}

export function koopaBox(x: number, y: number): CollisionBox {
  return { left: x + 2, top: y + 9, right: x + 14, bottom: y + 21 }
}

export function smallEnemyBox(x: number, y: number): CollisionBox {
  return { left: x + 3, top: y + 14, right: x + 13, bottom: y + 20 }
}

export function flameBox(x: number, y: number): CollisionBox {
  return { left: x + 6, top: y + 4, right: x + 10, bottom: y + 8 }
}

export function clipEnemyBox(box: CollisionBox, screenLeftX: number): CollisionBox {
  const screenRightX = screenLeftX + 255
  return {
    ...box,
    left: Math.min(Math.max(box.left, screenLeftX), screenRightX),
    right: Math.min(Math.max(box.right, screenLeftX), screenRightX),
  }
}

export function retainedKoopaMotion(koopa: RetainedSlotKoopa): RetainedPowerUpMotion {
  const { xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce, movingDirection, intervalTimer } = koopa
  return { xSpeed, ySpeed, xPositionFraction, yPositionFraction, yMoveForce, movingDirection, intervalTimer }
}

export function checkpointEnemyY(y: number): number {
  return (y & ~0xff) | ((y + 8) & 0xff)
}

const RETAINED_ENEMY_BOX_OFFSETS: readonly (readonly [number, number, number, number])[] = [
  [2, 8, 14, 32], [3, 20, 13, 32], [2, 20, 14, 32], [2, 9, 14, 21],
  [0, 0, 24, 6], [0, 0, 32, 13], [0, 0, 48, 13], [0, 0, 8, 8],
  [6, 4, 10, 8], [3, 14, 13, 20], [0, 2, 16, 21], [4, 4, 12, 28],
]

export function retainedEnemyBox(x: number, y: number, control: number): CollisionBox {
  const [left, top, right, bottom] = RETAINED_ENEMY_BOX_OFFSETS[control]
  return { left: x + left, top: y + top, right: x + right, bottom: y + bottom }
}

export function fireworkSpeeds({ frame, timer }: Pick<FireworkState, 'frame' | 'timer'>): Pick<RetiredEnemyMotion, 'xSpeed' | 'ySpeed'> {
  // The explosion pose and countdown alias the enemy's two speed bytes.
  return { xSpeed: frame < 0x80 ? frame : frame - 0x100, ySpeed: timer < 0x80 ? timer : timer - 0x100 }
}

export function outsidePowerUpBounds(x: number, screenLeftX: number, koopa: boolean, retainRight = false): boolean {
  const position = x & 0xffff
  const left = (screenLeftX - (koopa ? 0x49 : 0x48)) & 0xffff
  if (((position - left) & 0x8000) !== 0) return true
  if (retainRight) return false
  // The left page subtraction supplies the carry to the right-edge addition.
  const right = (screenLeftX + 0xff + 0x48 + Number(position >= left)) & 0xffff
  return ((position - right) & 0x8000) === 0
}

export function stunDemotionId(accumulator: number): typeof GreenKoopa | typeof DemotedRedKoopa | undefined {
  if (accumulator === 0x09 || (accumulator >= PiranhaPlant && accumulator < Lakitu)) {
    return (accumulator & 1) === 0 ? GreenKoopa : DemotedRedKoopa
  }
}
