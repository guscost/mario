/**
 * Interactive block objects (`BlockObjectsCore`, `BlockBumpedChk`,
 * `BrickShatter`, `BlockObjMT_Updater` in `docs/SMBDIS_ASM.txt`): handles
 * bumped `?`/brick blocks, multi-coin brick timers, shattered brick chunks,
 * deferred metatile replacements in `VRAM_Buffer1`, and spawned coins/vines/items.
 */
import { AreaType } from './areaParser'
import { STRUCK_BLOCK_METATILE, type BlockBuffer } from './blockBuffer'
import { Sfx_BrickShatter, Sfx_CoinGrab, Sfx_GrowPowerUp, Sfx_GrowVine, type NoiseCue, type SquareTwoCue } from './constants/bitmasks'
import { INTERVAL_TIMER_RELOAD } from './constants/gameTimers'
import {
  ALT_BRICK_1UP,
  ALT_BRICK_COINS,
  ALT_BRICK_MUSHROOM,
  ALT_BRICK_STAR,
  ALT_BRICK_VINE,
  BRICK_WITHOUT_LINE_METATILE,
  BRICK_WITH_LINE_METATILE,
  COIN_METATILE,
  GROUND_BRICK_1UP,
  GROUND_BRICK_COINS,
  GROUND_BRICK_MUSHROOM,
  GROUND_BRICK_STAR,
  GROUND_BRICK_VINE,
  HIDDEN_1UP_METATILE,
  HIDDEN_COIN_METATILE,
  QUESTION_COIN_METATILE,
  QUESTION_MUSHROOM_METATILE,
  USED_BLOCK_METATILE,
  WATER_BLANK_METATILE,
} from './constants/metatiles'
import { MiscObjects } from './miscObjects'
import type { GlitchToggles } from './glitches'
import { DEFAULT_NMI_ESTIMATE_PARAMS, type NmiEstimateParams } from './nmiEstimate'
import { isCoinMetatile, resolveMetatileTilePair } from './metatileResolver'
import type { Nametable } from './nametableModel'
import { imposeGravity, moveObjectHorizontally } from './objectMotion'
import { PowerUpSlot, type RetainedSlotKoopa } from './powerUps'
import type { VramBuffer1Budget } from './vramBuffer1Budget'

export type BlockHitResult = 'bumped' | 'shattered'

export interface BlockTile {
  column: number
  row: number
  metatile: number
}

interface BlockReplacement extends BlockTile {
  pending: boolean
}

export interface BlockSprite {
  x: number
  y: number
  used: boolean
  oamOffset?: number
}

export interface BrickChunkSprite {
  screenX: number
  y: number
  flipH: boolean
  flipV: boolean
  endOfLevel: boolean
  oamOffset?: number
}

export interface BlockObjectsOptions {
  spawnVine?: (x: number, y: number) => void
  areaType?: number
  vramBuffer1?: VramBuffer1Budget
  claimPowerUpSlot?: () => RetainedSlotKoopa | undefined
  estimateParams?: NmiEstimateParams
  glitches?: Readonly<Pick<GlitchToggles, 'alternatingFrameCollisions'>>
}

interface BlockClassification {
  coinBrick: boolean
  coinBlock: boolean
  growthBlock: boolean
  starBlock: boolean
  vineBlock: boolean
  extraLifeBlock: boolean
  breakableBrick: boolean
}

function classifyBlockMetatile(metatile: number): BlockClassification {
  const coinBrick = metatile === GROUND_BRICK_COINS || metatile === ALT_BRICK_COINS
  const coinBlock = metatile === QUESTION_COIN_METATILE || metatile === HIDDEN_COIN_METATILE || coinBrick
  const growthBlock = metatile === QUESTION_MUSHROOM_METATILE
    || metatile === GROUND_BRICK_MUSHROOM
    || metatile === ALT_BRICK_MUSHROOM
  const starBlock = metatile === GROUND_BRICK_STAR || metatile === ALT_BRICK_STAR
  const vineBlock = metatile === GROUND_BRICK_VINE || metatile === ALT_BRICK_VINE
  const extraLifeBlock = metatile === HIDDEN_1UP_METATILE
    || metatile === GROUND_BRICK_1UP
    || metatile === ALT_BRICK_1UP
  const breakableBrick = metatile === BRICK_WITH_LINE_METATILE || metatile === BRICK_WITHOUT_LINE_METATILE
  return { coinBrick, coinBlock, growthBlock, starBlock, vineBlock, extraLifeBlock, breakableBrick }
}

function reflectedChunkX(origin: number, left: number): number {
  const difference = origin - left
  const sum = (difference & 0xff) + origin + Number(difference >= 0)
  return (sum + 6 + (sum >> 8)) & 0xff
}

class BrickChunkPair {
  xSpeed = -0x10
  xPositionFraction = 0
  yMoveForce = 0

  constructor(public x: number, public y: number, public ySpeed: number, public yPositionFraction: number) {}

  step(): void {
    imposeGravity(this, 0x50, 8)
    moveObjectHorizontally(this)
  }
}

class ShatteredBrick {
  readonly top: BrickChunkPair
  readonly bottom: BrickChunkPair

  constructor(readonly x: number, y: number, topFraction: number, bottomFraction: number) {
    this.top = new BrickChunkPair(x, y, -6, topFraction)
    this.bottom = new BrickChunkPair(x, y + 8, -4, bottomFraction)
  }
}

class BouncingBlock {
  readonly x: number
  y: number
  ySpeed = -2
  yMoveForce = 0
  settled = false

  constructor(readonly replacement: BlockReplacement, readonly slot: number, public yPositionFraction: number) {
    this.x = replacement.column * 16
    this.y = replacement.row * 16 + 32
  }
}

export class BlockObjects {
  readonly miscObjects: MiscObjects
  readonly powerUp: PowerUpSlot
  private readonly spawnVine?: (x: number, y: number) => void
  private readonly areaType: number
  private readonly vramBuffer1?: VramBuffer1Budget
  private active?: BouncingBlock
  private readonly pendingTiles: BlockTile[] = []
  private pendingRemoval?: BlockTile
  private nextSprite?: BlockSprite
  private visibleSprite?: BlockSprite
  private readonly replacements: [BlockReplacement?, BlockReplacement?] = []
  private readonly shatteredBricks: [ShatteredBrick | undefined, ShatteredBrick | undefined] = [undefined, undefined]
  // SprObject_YMF_Dummy: bounce/upper pairs at slot, lower pairs at slot + 2.
  private readonly yPositionFractions: [number, number, number, number] = [0, 0, 0, 0]
  // Block_PageLoc/Block_X_Position: bounce/upper pairs at slot, lower pairs at slot + 2.
  private readonly blockSlotX: [number, number, number, number] = [0, 0, 0, 0]
  private nextSlot = 0
  private nextChunks: BrickChunkSprite[] = []
  private visibleChunks: BrickChunkSprite[] = []
  private readonly stagedOamGroups: number[] = []
  private cooldown = 0
  private intervalControl = 0
  private brickCoinTimer = 0
  private brickCoinTimerStarted = false
  private _coins = 0
  private _score = 0
  private _wroteBlockTileThisStep = false
  private _hitThisStep: BlockHitResult | undefined
  private _shatteredWithCoinAbove = false
  private _collectedCoinsThisStep = 0
  private _steppedActiveBlock = false
  private _steppedShatteredCount = 0
  private squareTwoCue?: SquareTwoCue
  private noiseCue?: NoiseCue

  constructor(blocks: BlockBuffer, world: Nametable, options?: BlockObjectsOptions)
  constructor(
    blocks: BlockBuffer,
    world: Nametable,
    spawnVine?: (x: number, y: number) => void,
    areaType?: number,
    vramBuffer1?: VramBuffer1Budget,
    claimPowerUpSlot?: () => RetainedSlotKoopa | undefined,
    estimateParams?: NmiEstimateParams,
  )
  constructor(
    private readonly blocks: BlockBuffer,
    private readonly world: Nametable,
    spawnVineOrOptions?: ((x: number, y: number) => void) | BlockObjectsOptions,
    areaType: number = AreaType.Ground,
    vramBuffer1?: VramBuffer1Budget,
    claimPowerUpSlot?: () => RetainedSlotKoopa | undefined,
    estimateParams: NmiEstimateParams = DEFAULT_NMI_ESTIMATE_PARAMS,
  ) {
    if (typeof spawnVineOrOptions === 'object' && spawnVineOrOptions !== null) {
      this.spawnVine = spawnVineOrOptions.spawnVine
      this.areaType = spawnVineOrOptions.areaType ?? AreaType.Ground
      this.vramBuffer1 = spawnVineOrOptions.vramBuffer1
      this.miscObjects = new MiscObjects(
        spawnVineOrOptions.estimateParams ?? DEFAULT_NMI_ESTIMATE_PARAMS,
        this.blockSlotX,
        spawnVineOrOptions.glitches,
      )
      this.powerUp = new PowerUpSlot(
        blocks,
        this.areaType === AreaType.Water,
        spawnVineOrOptions.claimPowerUpSlot,
      )
    } else {
      this.spawnVine = spawnVineOrOptions
      this.areaType = areaType
      this.vramBuffer1 = vramBuffer1
      this.miscObjects = new MiscObjects(estimateParams, this.blockSlotX)
      this.powerUp = new PowerUpSlot(blocks, areaType === AreaType.Water, claimPowerUpSlot)
    }
  }

  get coins(): number {
    return this._coins
  }

  get score(): number {
    return this._score
  }

  get hasPendingRemoval(): boolean {
    return this.pendingRemoval !== undefined
  }

  get hasActiveBlock(): boolean {
    return this.active !== undefined
  }

  get wroteBlockTileThisStep(): boolean {
    return this._wroteBlockTileThisStep
  }

  get hitThisStep(): BlockHitResult | undefined {
    return this._hitThisStep
  }

  get shatteredWithCoinAbove(): boolean {
    return this._shatteredWithCoinAbove
  }

  get collectedCoinsThisStep(): number {
    return this._collectedCoinsThisStep
  }

  get steppedActiveBlock(): boolean {
    return this._steppedActiveBlock
  }

  get steppedShatteredCount(): number {
    return this._steppedShatteredCount
  }

  takeSquareTwoCue(): SquareTwoCue | undefined {
    const cue = this.squareTwoCue
    this.squareTwoCue = undefined
    return cue
  }

  queueSquareTwoCue(cue: SquareTwoCue): void {
    this.squareTwoCue = cue
  }

  takeNoiseCue(): NoiseCue | undefined {
    const cue = this.noiseCue
    this.noiseCue = undefined
    return cue
  }

  get sprite(): BlockSprite | undefined {
    return this.visibleSprite
  }

  get chunks(): readonly BrickChunkSprite[] {
    return this.visibleChunks
  }

  overwritesOamGroup(offset: number): boolean {
    return this.stagedOamGroups.includes(offset)
  }

  get alternateOamSlot(): number {
    return this.nextSlot
  }

  get brickCoinTimerFlag(): number {
    return Number(this.brickCoinTimerStarted)
  }

  resetBrickCoinTimerFlag(): void {
    this.brickCoinTimerStarted = false
  }

  tryHit(column: number, row: number, metatile: number, big = false, powered = big): BlockHitResult | undefined {
    if (this.cooldown !== 0 || this.active !== undefined) return
    const slot = this.nextSlot
    this.nextSlot ^= 1
    const {
      coinBrick,
      coinBlock,
      growthBlock,
      starBlock,
      vineBlock,
      extraLifeBlock,
      breakableBrick,
    } = classifyBlockMetatile(metatile)
    this.queueBlankMetatile(column, row)
    this._wroteBlockTileThisStep = true
    this.blocks.setMetatile(column, row, STRUCK_BLOCK_METATILE)
    this.cooldown = 0x10
    const x = column * 16
    const y = row * 16 + 32
    this.blockSlotX[slot] = x
    const collectedCoinAbove = row > 0 && this.blocks.getMetatile(column, row - 1) === COIN_METATILE && this.tryCollectCoin(column, row - 1)
    if (collectedCoinAbove) {
      this.miscObjects.spawnCoin(x, y)
    }

    if (coinBrick && !this.brickCoinTimerStarted) {
      this.brickCoinTimer = 0x0b
      this.brickCoinTimerStarted = true
    }
    const shattered = big && breakableBrick
    const used = growthBlock || starBlock || vineBlock || extraLifeBlock || (coinBlock && (!coinBrick || this.brickCoinTimer === 0))
    const replacement: BlockReplacement = {
      column,
      row,
      metatile: shattered ? 0 : used ? USED_BLOCK_METATILE : metatile,
      // A new hit overwrites the slot's destination, but a bump doesn't clear Block_RepFlag.
      pending: shattered || (this.replacements[slot]?.pending ?? false),
    }
    this.replacements[slot] = replacement
    if (shattered) {
      this.blockSlotX[slot + 2] = x
      this.shatteredBricks[slot] = new ShatteredBrick(x, y, this.yPositionFractions[slot], this.yPositionFractions[slot + 2])
      this.noiseCue = Sfx_BrickShatter
      this._score += 50
      this.vramBuffer1?.addScoreAndCoinWrite()
      if (collectedCoinAbove) {
        this._shatteredWithCoinAbove = true
        this._collectedCoinsThisStep--
      }
      return (this._hitThisStep = 'shattered')
    }

    this.shatteredBricks[slot] = undefined
    this.active = new BouncingBlock(replacement, slot, this.yPositionFractions[slot])
    if (coinBlock) {
      this.miscObjects.spawnCoin(x, y)
      this.awardCoin()
      this._collectedCoinsThisStep++
    } else if (vineBlock) {
      this.spawnVine?.(x, y)
      this.queueSquareTwoCue(Sfx_GrowVine)
    } else if (starBlock || growthBlock || extraLifeBlock) {
      this.powerUp.spawn(x, y, starBlock ? 'star' : extraLifeBlock ? 'extraLife' : powered ? 'flower' : 'mushroom')
      this.queueSquareTwoCue(Sfx_GrowPowerUp)
    }
    return (this._hitThisStep = 'bumped')
  }

  tryCollectCoin(column: number, row: number): boolean {
    if (!isCoinMetatile(this.blocks.getMetatile(column, row))) return false
    this.clearMetatile(column, row)
    this.awardCoin()
    this._collectedCoinsThisStep++
    return true
  }

  clearMetatile(column: number, row: number): void {
    this.blocks.setMetatile(column, row, 0)
    this.pendingRemoval = { column, row, metatile: this.areaType === AreaType.Water ? WATER_BLANK_METATILE : 0 }
  }

  queueBlankMetatile(column: number, row: number): void {
    this.queueBlockTile(column, row, 0)
  }

  private queueBlockTile(column: number, row: number, metatile: number): void {
    this.pendingTiles.push({ column, row, metatile })
    this.vramBuffer1?.addTilePairWrites()
  }

  private awardCoin(): void {
    this.queueSquareTwoCue(Sfx_CoinGrab)
    this._coins++
    this._score += 200
    this.vramBuffer1?.addScoreAndCoinWrite()
  }

  upload(buffer?: 1 | 2): void {
    if (buffer !== 1 && this.pendingRemoval) {
      this.uploadTile(this.pendingRemoval)
      this.pendingRemoval = undefined
    }
    if (buffer !== 2) {
      for (const tile of this.pendingTiles) this.uploadTile(tile)
      this.pendingTiles.length = 0
    }
    this.visibleSprite = this.nextSprite
    this.visibleChunks = this.nextChunks
  }

  private uploadTile({ column, row, metatile }: BlockTile): void {
    const pageBase = (column & 0x10) === 0 ? 0x2080 : 0x2480
    const address = pageBase + row * 0x40 + (column & 0x0f) * 2
    const [tl, bl] = resolveMetatileTilePair(metatile, 0)
    const [tr, br] = resolveMetatileTilePair(metatile, 2)
    this.world.applyVramUpdates(Uint8Array.of(
      address >> 8, address & 0xff, 2, tl, tr,
      (address + 0x20) >> 8, (address + 0x20) & 0xff, 2, bl, br,
      0,
    ))
  }

  tickTimers(frozen: boolean, sharedIntervalTick?: boolean): boolean {
    this._wroteBlockTileThisStep = false
    this._hitThisStep = undefined
    this._shatteredWithCoinAbove = false
    this._collectedCoinsThisStep = 0
    if (frozen) return false
    if (this.cooldown > 0) this.cooldown--
    if (sharedIntervalTick === undefined) {
      if (--this.intervalControl >= 0) return false
      this.intervalControl = INTERVAL_TIMER_RELOAD
    } else if (!sharedIntervalTick) return false
    if (this.brickCoinTimer > 0) this.brickCoinTimer--
    return true
  }

  step(frame: number, scrollX = 0, endOfLevel = false, spriteOffsets?: Uint8Array): void {
    this.restorePendingBlock()
    this.stagedOamGroups.length = 0
    this._steppedShatteredCount = Number(this.shatteredBricks[0] !== undefined) + Number(this.shatteredBricks[1] !== undefined)
    this.stepChunks(frame, scrollX, endOfLevel, spriteOffsets)
    this.nextSprite = undefined
    const block = this.active
    this._steppedActiveBlock = block !== undefined && !block.settled
    if (block === undefined) return
    if (block.settled) {
      this.active = undefined
      return
    }
    imposeGravity(block, 0x50, 8)
    this.yPositionFractions[block.slot] = block.yPositionFraction
    this.nextSprite = { x: block.x - scrollX, y: block.y, used: block.replacement.metatile === USED_BLOCK_METATILE }
    const offset = spriteOffsets?.[block.slot]
    if (offset !== undefined) {
      this.nextSprite.oamOffset = offset
      this.stagedOamGroups.push(offset)
    }
    if ((block.y & 0x0f) < 5) {
      block.settled = true
      block.replacement.pending = true
    }
  }

  private restorePendingBlock(): void {
    if (this.pendingTiles.length !== 0 || this.vramBuffer1?.offset) return
    // BlockObjMT_Updater checks slot 1 first; its write makes buffer 1 busy.
    const [first, second] = this.replacements
    const replacement = second?.pending ? second : first
    if (!replacement?.pending) return
    const { column, row, metatile } = replacement
    this.blocks.setMetatile(column, row, metatile)
    this.queueBlockTile(column, row, metatile)
    this._wroteBlockTileThisStep = true
    replacement.pending = false
  }

  private stepChunks(frame: number, scrollX: number, endOfLevel: boolean, spriteOffsets?: Uint8Array): void {
    this.nextChunks = []
    const flipH = (frame & 4) !== 0
    const flipV = (frame & 8) !== 0
    for (let slot = 0; slot < this.shatteredBricks.length; slot++) {
      const brick = this.shatteredBricks[slot]
      if (brick === undefined) continue
      const base = spriteOffsets?.[slot]
      if (base !== undefined) this.stagedOamGroups.push(base)
      brick.top.step()
      brick.bottom.step()
      this.blockSlotX[slot] = brick.top.x
      this.blockSlotX[slot + 2] = brick.bottom.x
      this.yPositionFractions[slot] = brick.top.yPositionFraction
      this.yPositionFractions[slot + 2] = brick.bottom.yPositionFraction
      const origin = (brick.x - scrollX) & 0xff
      const topX = brick.top.x - scrollX
      const topLeft = topX & 0xff
      const showLeft = topX > 0 && topX <= 255
      // ChnkOfs compares unsigned sprite X bytes and uses the top pair for both rows.
      const showRight = (origin & 0x80) === 0 || topLeft < reflectedChunkX(origin, topLeft)
      const showTop = brick.top.y > -8 && brick.top.y < 0xf8
      const pushChunk = (screenX: number, y: number, offset: number) => {
        const sprite: BrickChunkSprite = { screenX, y, flipH, flipV, endOfLevel }
        if (base !== undefined) sprite.oamOffset = base + offset
        this.nextChunks.push(sprite)
      }
      for (const [row, pair] of [brick.top, brick.bottom].entries()) {
        if (pair === brick.top && !showTop) continue
        const left = (pair.x - scrollX) & 0xff
        const y = pair.y & 0xff
        if (showLeft) pushChunk(left, y, row * 8)
        if (showRight) pushChunk(reflectedChunkX(origin, left), y, row * 8 + 4)
      }
      // On Y page 0, UpdSte keeps the debris state and skips the bottom checks.
      if (brick.top.y < 0) continue
      const bottomY = brick.bottom.y & 0xff
      if (bottomY > 0xf0) brick.bottom.y -= bottomY - 0xf0
      if ((brick.top.y & 0xff) >= 0xf0) this.shatteredBricks[slot] = undefined
    }
  }
}
