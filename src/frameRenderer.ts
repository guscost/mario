/**
 * Full-frame PPU + OAM compositor (`FrameRenderer`): renders `WorldOneGame`
 * across title, intermission, and gameplay screens into one reusable 256x240
 * framebuffer for a single canvas upload,
 * modeling Sprite-0 HUD split scrolling, BG palette 3 color rotation, 8-sprite
 * scanline evaluation, OAM priority layering, and background-priority occlusion.
 */
import type { AreaAttempt } from './areaAttempt'
import { AreaType } from './areaParser'
import type { ResolvedAreaData } from './areaPointer'
import { CANVAS_HEIGHT, CANVAS_WIDTH, occludeFramebufferSpritePixel, packBackgroundColors32, renderBackgroundInto } from './backgroundRenderer'
import { BG_TILE_BANK_OFFSET } from './chrDecoder'
import type { PlayerName } from './constants/gameConstants'
import { GroundPaletteData } from './constants/palettes'
import type { EnemySprite } from './enemies'
import { SPACE_TILE } from './gameText'
import { Nametable } from './nametableModel'
import { applyBackgroundPalette3Rotation, NES_PALETTE_RGBA32, resolveAreaPalettes, resolvePalettes, type PlayfieldPalettes, type ResolvedPalettes } from './paletteModel'
import { SMALL_PLAYER_SPRITE_Y_OFFSET } from './player'
import { appendNormalEnemyEntries, appendPlayerSpriteEntries, appendSpritePairEntries, evaluatePackedSpriteScanlines, SPRITE_ZERO_ENTRY } from './spriteEvaluation'
import {
  bowserDisguiseBankY, bowserFlameTileX, bowserHalfOffscreenY, composeCastleFlagTiles, composeFlagpoleTiles,
  composePlatformTiles, composePowerUpTiles, composeSpriteQuad, composeVineTiles, explosionTileY, GoombaPose,
  hammerTileYs, paintSpriteLayers, powerUpOverwritesOam, queueSpriteRows, renderAirBubble, renderBigMario,
  renderBlockBounce, renderBloober, renderBowserDisguise, renderBowserFlameTile, renderBowserHalf,
  renderBrickChunk, renderBulletBill, renderCastleFlagTile, renderCastleRescue, renderCheepCheep,
  renderDummyEnemy, renderEnemySprite, renderExplosionTile, renderFireball, renderFireballTile, renderFireFlower,
  renderFlagpoleTile, renderFlattenedGoomba, renderHammer, renderHammerBro, renderJumpingCoin, renderJumpspring,
  renderKoopa, renderLakitu, renderMarioKilled, renderMushroom, renderPiranhaPlant, renderPlatformTile,
  renderPodoboo, renderPowerUpStar, renderScorePopup, renderSmallMario, renderSpiny, renderSwimmingMario,
  renderVineTile, type BackgroundOccluder, type OamTile, type SpriteLayer, type SpritePalettes, type TileCanvas,
} from './spriteRenderer'
import type { FrameSink } from './frameSink'
import { renderLifeScreen, renderStatusBar, renderTitleScreen, type StatusBarValues } from './statusBarRenderer'
import type { GameScreen, WorldOneGame } from './worldOneGame'

export type FrameCanvasContext = Pick<CanvasRenderingContext2D, 'createImageData' | 'putImageData'>

interface Framebuffer {
  readonly framebuffer32: Uint32Array
  readonly backing: Uint8ClampedArray
  /** Lazily created for the 2D `putImageData` path; sinks read `framebuffer32` directly. */
  image: ImageData | undefined
}

interface ExplosionTile {
  x: number
  y: number
  frame: number
  index: number
  oamOffset: number
}

const NO_SPRITES = [] as const

export type PaletteCacheTarget = Pick<AreaAttempt, 'area' | 'backgroundColorCtrl' | 'bowserPaletteLoaded'>

export function paletteKeyFor(attempt: PaletteCacheTarget): string {
  return `${attempt.area.areaType}:${attempt.backgroundColorCtrl}:${attempt.area.header.areaStyle}:${attempt.bowserPaletteLoaded ? 1 : 0}`
}

function packedPaletteKeyFor({ area, backgroundColorCtrl, bowserPaletteLoaded }: PaletteCacheTarget): number {
  // Area type and style use two bits each; background color control uses three.
  return area.areaType | (backgroundColorCtrl << 2) | (area.header.areaStyle << 5) | (Number(bowserPaletteLoaded) << 7)
}

export function resolvePlayfieldPalettes(attempt: PaletteCacheTarget): PlayfieldPalettes {
  return resolveAreaPalettes(
    attempt.area.areaType,
    attempt.backgroundColorCtrl,
    attempt.area.header.areaStyle,
    attempt.bowserPaletteLoaded,
  )
}

function statusBarChanged(previous: StatusBarValues, next: StatusBarValues): boolean {
  return previous.score !== next.score
    || previous.coins !== next.coins
    || previous.time !== next.time
    || previous.levelNumber !== next.levelNumber
    || previous.worldNumber !== next.worldNumber
    || previous.playerName !== next.playerName
}

export class FrameRenderer {
  private readonly titleBackground = new Nametable()
  private readonly statusBar = new Nametable()
  private readonly lifeScreen = new Nametable()
  private readonly hud: { readonly nametable: Nametable; readonly tileRows: number }
  private readonly titlePalettes: ResolvedPalettes
  private readonly lifePalettes: ResolvedPalettes
  private readonly lifeLuigiPalettes: SpritePalettes
  private frame: Framebuffer | undefined
  private readonly backgroundColors32 = new Uint32Array(16)
  private readonly layers: SpriteLayer[] = []
  private readonly castleFlagTiles: OamTile[] = []
  private readonly explosionTiles: ExplosionTile[] = []
  private readonly enemyScoreOffsets: (number | undefined)[] = []
  private readonly laterEnemyWrites: number[] = []
  private readonly powerUpReplacedPairs: number[] = []
  private readonly powerUpScanlines = new Uint8Array(4)
  private readonly admittedScanlines = new Uint8Array(64)
  private scanlineOffsets = new Int16Array(64)
  private scanlineYs = new Int16Array(64)
  private scanlineEntryCount = 0

  private statusValues: StatusBarValues
  private displayedPaletteKey: number
  private playfieldPalettes: PlayfieldPalettes
  private displayedLives: number | undefined
  private displayedLevel: number | undefined
  private displayedWorld: number | undefined
  private displayedPlayers: number | undefined
  private displayedTopScore: number | undefined
  private displayedPlayerName: PlayerName | undefined
  private displayedScreen: GameScreen | undefined

  constructor(titleArea: ResolvedAreaData, initialGame: WorldOneGame) {
    for (let tileY = 0; tileY < this.titleBackground.heightTiles; tileY++) {
      for (let tileX = 0; tileX < this.titleBackground.widthTiles; tileX++) {
        this.titleBackground.setTile(tileX, tileY, initialGame.attempt.world.getTile(tileX, tileY))
      }
    }
    for (let tileY = 0; tileY < this.titleBackground.heightTiles; tileY += 2) {
      for (let tileX = 0; tileX < this.titleBackground.widthTiles; tileX += 2) {
        this.titleBackground.setPalette(tileX, tileY, initialGame.attempt.world.getPalette(tileX, tileY))
      }
    }

    for (let tileY = 0; tileY < 4; tileY++) {
      for (let tileX = 0; tileX < 32; tileX++) {
        this.statusBar.setTile(tileX, tileY, BG_TILE_BANK_OFFSET + SPACE_TILE)
      }
    }
    this.hud = { nametable: this.statusBar, tileRows: 4 }

    this.statusValues = initialGame.displayHud
    renderStatusBar(this.statusBar, this.statusValues)

    this.displayedPaletteKey = packedPaletteKeyFor(initialGame.playfieldAttempt)
    this.playfieldPalettes = resolvePlayfieldPalettes(initialGame.playfieldAttempt)
    this.titlePalettes = resolveAreaPalettes(
      titleArea.areaType,
      titleArea.header.backgroundColorCtrl,
      titleArea.header.areaStyle,
    ).palettes
    this.lifePalettes = resolvePalettes(GroundPaletteData, 0x0f)
    this.lifeLuigiPalettes = { sprite: [[0x0f, 0x30, 0x27, 0x19], ...this.lifePalettes.sprite.slice(1)] }
  }

  syncFromGame(game: WorldOneGame): void {
    this.statusValues = game.displayHud
    renderStatusBar(this.statusBar, this.statusValues)
    this.displayedPaletteKey = packedPaletteKeyFor(game.playfieldAttempt)
    this.playfieldPalettes = resolvePlayfieldPalettes(game.playfieldAttempt)
    this.displayedLives = undefined
    this.displayedLevel = undefined
    this.displayedWorld = undefined
    this.displayedPlayers = undefined
    this.displayedTopScore = undefined
    this.displayedPlayerName = undefined
    this.displayedScreen = undefined
  }

  render(ctx: FrameCanvasContext, game: WorldOneGame, maxSpritesPerScanline = 8): void {
    this.renderFrame(game, maxSpritesPerScanline)
    const frame = this.frame!
    if (frame.image === undefined) {
      frame.image = ctx.createImageData(CANVAS_WIDTH, CANVAS_HEIGHT)
    }
    frame.image.data.set(frame.backing)
    ctx.putImageData(frame.image, 0, 0)
  }

  /** Rasterizes one frame and uploads it through `sink` (WebGL or 2D). */
  renderToSink(sink: FrameSink, game: WorldOneGame, maxSpritesPerScanline = 8): void {
    this.renderFrame(game, maxSpritesPerScanline)
    sink.present(this.frame!.framebuffer32)
  }

  private renderFrame(game: WorldOneGame, maxSpritesPerScanline: number): void {
    if (this.frame === undefined) {
      // Sink-independent backing store: a plain Uint8ClampedArray (the same
      // element type ImageData uses) viewed as Uint32Array. The 2D path
      // materializes an ImageData from it lazily; sinks read the view directly.
      const backing = new Uint8ClampedArray(CANVAS_WIDTH * CANVAS_HEIGHT * 4)
      const framebuffer32 = new Uint32Array(backing.buffer, backing.byteOffset, CANVAS_WIDTH * CANVAS_HEIGHT)
      this.frame = { framebuffer32, backing, image: undefined }
    }
    const frame = this.frame
    const nextHud = game.displayHud
    if (statusBarChanged(this.statusValues, nextHud)) {
      this.statusValues = nextHud
      renderStatusBar(this.statusBar, this.statusValues)
    }

    const card = game.visibleIntermissionCard
    const playfield = game.visiblePlayfield
    if (playfield === undefined && game.screen !== 'title' && card === undefined) {
      frame.framebuffer32.fill(NES_PALETTE_RGBA32[0x0f])
    } else if (game.screen === 'title' && playfield === undefined) {
      if (
        this.displayedScreen !== 'title'
        || this.displayedPlayers !== game.numberOfPlayers
        || this.displayedTopScore !== game.topScore
      ) {
        renderTitleScreen(this.lifeScreen, game.numberOfPlayers, game.topScore, this.titleBackground)
        this.displayedScreen = 'title'
        this.displayedPlayers = game.numberOfPlayers
        this.displayedTopScore = game.topScore
      }
      this.titlePalettes.bg[3][1] = game.titlePalette3Color
      renderBackgroundInto(frame.framebuffer32, this.lifeScreen, this.titlePalettes, 0, this.hud)
      renderSmallMario(frame, 40, 176 + SMALL_PLAYER_SPRITE_Y_OFFSET, this.titlePalettes, 'standing')
    } else if (card !== undefined) {
      const twoPlayerName = game.intermissionPlayerName
      if (
        this.displayedLives !== game.lives
        || this.displayedScreen !== card
        || this.displayedLevel !== game.levelNumber
        || this.displayedWorld !== game.worldNumber
        || this.displayedPlayerName !== twoPlayerName
      ) {
        renderLifeScreen(this.lifeScreen, game.lives, card === 'timeUp', game.levelNumber, game.worldNumber, twoPlayerName)
        this.displayedLives = game.lives
        this.displayedScreen = card
        this.displayedLevel = game.levelNumber
        this.displayedWorld = game.worldNumber
        this.displayedPlayerName = twoPlayerName
      }
      renderBackgroundInto(frame.framebuffer32, this.lifeScreen, this.lifePalettes, 0, this.hud)
      if (game.visibleIntermissionPlayer) {
        renderSmallMario(frame, 0x60, 0x68, game.isLuigi ? this.lifeLuigiPalettes : this.lifePalettes, 'standing')
      }
    } else {
      this.renderPlayfield(frame, game, playfield, maxSpritesPerScanline)
    }
  }

  private readonly appendOam = (oamOffset: number | undefined, y: number): void => {
    if (oamOffset === undefined) return
    const index = this.scanlineEntryCount++
    if (index === this.scanlineOffsets.length) {
      // Overlapping writes can contribute more than one entry per OAM slot.
      const offsets = new Int16Array(index * 2)
      const ys = new Int16Array(index * 2)
      offsets.set(this.scanlineOffsets)
      ys.set(this.scanlineYs)
      this.scanlineOffsets = offsets
      this.scanlineYs = ys
    }
    this.scanlineOffsets[index] = oamOffset
    this.scanlineYs[index] = y
  }

  private renderPlayfield(
    ctx: Framebuffer,
    game: WorldOneGame,
    playfield: WorldOneGame['visiblePlayfield'],
    maxSpritesPerScanline: number,
  ): void {
    const attempt = game.playfieldAttempt
    const {
      area, world, backgroundScrollX: scrollX, enemySprites, fireballDraw, bubbleSprites, blockObjects, flagpoleSprite,
      uploadedCastleFlagSprites: castleFlagSprites, uploadedFireworkSprites: fireworkSprites,
      powerUpSprite, pickupScoreSprite, enemyScoreSprites, jumpingCoinSprites, hammerSprites, hammerOamWrites,
      backgroundPalette3Color, backgroundPalette3Rotated,
      spriteCastleEndTask: castleEndTask,
      axeSpriteUploadEmpty,
    } = attempt

    const nextPaletteKey = packedPaletteKeyFor(attempt)
    if (nextPaletteKey !== this.displayedPaletteKey) {
      this.displayedPaletteKey = nextPaletteKey
      this.playfieldPalettes = resolvePlayfieldPalettes(attempt)
    }
    const { palettes, fieryPalettes, luigiPalettes } = this.playfieldPalettes
    applyBackgroundPalette3Rotation(palettes, area.areaType, backgroundPalette3Color, backgroundPalette3Rotated)

    const pixels32 = ctx.framebuffer32
    const bgColors32 = packBackgroundColors32(palettes, this.backgroundColors32)
    renderBackgroundInto(pixels32, world, palettes, scrollX, this.hud, bgColors32)
    if (axeSpriteUploadEmpty || playfield !== 'full') return

    const {
      artwork: player, x: spriteX, y: playerDrawY,
      behindBackground: playerBehindBackground, palette: playerPalette,
    } = attempt.playerSprite
    const occludeWinningSprite = (x: number, y: number) =>
      occludeFramebufferSpritePixel(pixels32, this.statusBar, this.hud.tileRows, world, scrollX, bgColors32, x, y)
    const layers = this.layers
    layers.length = 0

    const enemyScoreOffsets = this.enemyScoreOffsets
    enemyScoreOffsets.length = 0
    const laterEnemyWrites = this.laterEnemyWrites
    laterEnemyWrites.length = 0
    const pickupScore = castleEndTask === undefined ? pickupScoreSprite : undefined
    if (castleEndTask === undefined) {
      for (const offset of hammerOamWrites) laterEnemyWrites.push(offset)
      for (const popup of enemyScoreSprites) {
        const offset = attempt.enemies.scorePopupOamOffset(popup)
        enemyScoreOffsets.push(offset)
        if (offset !== undefined) laterEnemyWrites.push(offset)
      }
      if (pickupScore?.oamOffset !== undefined) laterEnemyWrites.push(pickupScore.oamOffset)
    }

    const flagpole = castleEndTask === undefined ? flagpoleSprite : undefined
    const flagTiles = flagpole ? composeFlagpoleTiles(flagpole) : NO_SPRITES
    const flagWriteEnd = flagpole ? flagpole.oamOffset + 4 * (flagTiles.length || 6) : 0
    const flagOverwrites = (address: number) =>
      flagpole !== undefined && address >= flagpole.oamOffset && address < flagWriteEnd
    const enemyTileSurvives = (address: number) => !laterEnemyWrites.includes(address)
      && !laterEnemyWrites.includes(address - 4) && !flagOverwrites(address)

    const castleFlagTiles = this.castleFlagTiles
    castleFlagTiles.length = 0
    if (castleEndTask === undefined) {
      for (const flag of castleFlagSprites) {
        for (const tile of composeCastleFlagTiles(flag)) {
          if (enemyTileSurvives(tile.oamOffset)) castleFlagTiles.push(tile)
        }
      }
    }
    const fireballs = castleEndTask === undefined ? fireballDraw.sprites : NO_SPRITES
    const bubbles = castleEndTask === undefined ? bubbleSprites : NO_SPRITES
    const block = castleEndTask === undefined ? blockObjects.sprite : undefined
    const chunks = castleEndTask === undefined ? blockObjects.chunks : NO_SPRITES
    const powerUp = castleEndTask === undefined ? powerUpSprite : undefined
    let powerUpReplacedPairs = hammerOamWrites
    if (powerUp?.oamOffset !== undefined && pickupScore?.oamOffset === powerUp.oamOffset) {
      const pairs = this.powerUpReplacedPairs
      pairs.length = 0
      for (const offset of hammerOamWrites) pairs.push(offset)
      pairs.push(powerUp.oamOffset)
      powerUpReplacedPairs = pairs
    }
    const powerUpTiles = powerUp
      ? composePowerUpTiles(powerUp.x, powerUp.y, powerUp.oamOffset).filter(({ oamOffset, index }) =>
        oamOffset === undefined || (!powerUpReplacedPairs.includes(oamOffset - 4 * (index & 1)) && !flagOverwrites(oamOffset)))
      : NO_SPRITES

    const explosionTiles = this.explosionTiles
    explosionTiles.length = 0
    const appendExplosion = (x: number, y: number, frame: number, base: number) => {
      for (let index = 0; index < 4; index++) {
        const oamOffset = base + 4 * index
        if (enemyTileSurvives(oamOffset)) explosionTiles.push({ x, y, frame, index, oamOffset })
      }
    }
    if (castleEndTask === undefined) {
      for (const { x, y, frame, oamOffset } of fireworkSprites) appendExplosion(x, y, frame, oamOffset)
    }
    for (const sprite of fireballs) {
      if (sprite.kind === 'explosion' && sprite.oamOffset !== undefined) {
        appendExplosion(sprite.x - fireballDraw.scrollX, sprite.y, sprite.frame, sprite.oamOffset)
      }
    }

    const spriteBankY = (enemy: EnemySprite) => (enemy.bowserDisguise === undefined
      ? attempt.enemies.normalSpriteOamY(enemy) : bowserDisguiseBankY(enemy.y, enemy.bowserDisguise))
    const linkedTileSurvives = (enemy: EnemySprite, address: number) =>
      !attempt.linkedTileOwners.has(address) || attempt.linkedTileOwners.get(address) === enemy

    const firebarTileSurvives = (address: number): boolean =>
      enemyTileSurvives(address)
      && !attempt.specialBankWrites.some(base => address >= base && address < base + 24)
      && !(castleEndTask === undefined && castleFlagSprites.some(({ oamOffset }) => address >= oamOffset && address < oamOffset + 16))
      && (powerUp?.oamOffset === undefined || !powerUpOverwritesOam(powerUp.x, powerUp.y, powerUp.oamOffset, address))
    const forEachFirebarTile = (enemy: EnemySprite, visit: (oamOffset: number | undefined, y: number, x: number) => void) => {
      const { firebar } = enemy
      if (!firebar || castleEndTask === 'bridgeCollapse') return
      const survives = (offset: number | undefined) =>
        offset === undefined || (linkedTileSurvives(enemy, offset) && firebarTileSurvives(offset))
      if (survives(firebar.pivotOamOffset)) visit(firebar.pivotOamOffset, enemy.y, enemy.x)
      for (const { x, y, oamOffset } of firebar.segments) {
        if (survives(oamOffset)) visit(oamOffset, y, x)
      }
    }
    const forEachFlameTile = (
      enemy: EnemySprite, base: number | undefined, visit: (oamOffset: number | undefined, y: number, segment: number) => void,
    ) => {
      if (!enemy.bowserFlame || castleEndTask === 'bridgeCollapse') return
      for (let segment = 0; segment < 3; segment++) {
        const oamOffset = base === undefined ? undefined : base + 4 * segment
        if (bowserFlameTileX(enemy.x, segment) !== undefined && (oamOffset === undefined
          || (linkedTileSurvives(enemy, oamOffset) && enemyTileSurvives(oamOffset)))) {
          visit(oamOffset, enemy.y & 0xff, segment)
        }
      }
    }
    const platformTiles = (enemy: EnemySprite, base: number | undefined) =>
      (enemy.platformTiles === undefined || castleEndTask === 'bridgeCollapse' ? NO_SPRITES
        : composePlatformTiles(enemy.x, enemy.y, enemy.platformTiles, base)
          .filter(({ oamOffset }) => oamOffset === undefined || (enemyTileSurvives(oamOffset)
            && linkedTileSurvives(enemy, oamOffset))))
    const vineTiles = (enemy: EnemySprite, base: number | undefined) =>
      (enemy.vineHeight === undefined || castleEndTask === 'bridgeCollapse' ? NO_SPRITES
        : composeVineTiles(enemy.x, enemy.y, enemy.vineHeight, enemy.linkedVine === true, base, enemy.vineTailOamOffset, enemy.vineStartY)
          .filter(({ oamOffset }) => oamOffset === undefined || (enemyTileSurvives(oamOffset)
            && linkedTileSurvives(enemy, oamOffset))))

    const append = this.appendOam
    this.scanlineEntryCount = 0
    // Keep write order within equal OAM offsets for stable scanline evaluation.
    append(SPRITE_ZERO_ENTRY.oamOffset, SPRITE_ZERO_ENTRY.y)
    appendPlayerSpriteEntries(append, playerDrawY, player.isSpriteVisible)
    for (const enemy of enemySprites) {
      const base = attempt.enemies.spriteOamOffset(enemy)
      const y = spriteBankY(enemy)
      if (base === undefined || y === undefined || (castleEndTask === 'bridgeCollapse' && !enemy.bowserPose)) continue
      const offscreenY = enemy.bowserPose ? bowserHalfOffscreenY(y, enemy.bowserPose, enemy.flipV)
        : enemy.bowserDisguise === undefined ? y : enemy.y
      const appendOwned = (offset: number, origin: number) => {
        if (linkedTileSurvives(enemy, offset)) append(offset, origin)
      }
      appendNormalEnemyEntries(appendOwned, base, enemy.x, y, laterEnemyWrites, offscreenY, enemy.bowserPose !== undefined)
    }
    for (const { oamOffset, y } of flagTiles) append(oamOffset, y)
    for (const { oamOffset, y } of castleFlagTiles) append(oamOffset, y)
    for (const { oamOffset, y, index } of explosionTiles) append(oamOffset, explosionTileY(y, index))
    for (const { kind, oamOffset, y } of fireballs) {
      if (kind === 'fireball') append(oamOffset, y & 0xff)
    }
    for (const { oamOffset, y } of bubbles) append(oamOffset, y)
    if (block?.oamOffset !== undefined) {
      for (const { oamOffset, y } of composeSpriteQuad(block.x, block.y, block.oamOffset)) append(oamOffset, y)
    }
    for (const { oamOffset, y } of chunks) append(oamOffset, y)
    for (const { oamOffset, y } of powerUpTiles) append(oamOffset, y)
    for (const enemy of enemySprites) forEachFirebarTile(enemy, append)
    for (const enemy of enemySprites) {
      if (enemy.bowserFlame) forEachFlameTile(enemy, attempt.enemies.spriteOamOffset(enemy), append)
    }
    for (const enemy of enemySprites) {
      if (enemy.platformTiles === undefined) continue
      for (const { oamOffset, y } of platformTiles(enemy, attempt.enemies.spriteOamOffset(enemy))) append(oamOffset, y)
    }
    for (const enemy of enemySprites) {
      if (enemy.vineHeight === undefined) continue
      for (const { oamOffset, y } of vineTiles(enemy, attempt.enemies.spriteOamOffset(enemy))) append(oamOffset, y)
    }
    for (let i = 0; i < enemyScoreOffsets.length; i++) {
      appendSpritePairEntries(append, enemyScoreOffsets[i], enemyScoreSprites[i].y)
    }
    if (pickupScore) appendSpritePairEntries(append, pickupScore.oamOffset, pickupScore.y)
    if (castleEndTask === undefined) {
      for (const { oamOffset, y, spinFrame } of jumpingCoinSprites) {
        appendSpritePairEntries(append, oamOffset, y, y + (spinFrame === undefined ? 0 : 8))
      }
      const appendHammer = (offset: number, y: number) => {
        if (!flagOverwrites(offset)) append(offset, y)
      }
      for (const hammer of hammerSprites) {
        const [firstY, secondY] = hammerTileYs(hammer.y, hammer.pose)
        appendSpritePairEntries(appendHammer, hammer.oamOffset, firstY, secondY)
      }
    }
    const admitted = evaluatePackedSpriteScanlines(
      this.scanlineOffsets, this.scanlineYs, this.scanlineEntryCount, maxSpritesPerScanline, this.admittedScanlines,
    )

    const tileScanlines = (offset: number | undefined) => (offset === undefined ? undefined : admitted[offset >> 2])
    const pairScanlines = (offset: number | undefined) =>
      (offset === undefined ? undefined : [admitted[offset >> 2], admitted[(offset + 4) >> 2]] as const)

    if (castleEndTask === undefined) {
      for (const tile of flagTiles) layers.push({
        oamOffset: tile.oamOffset,
        paint: () => renderFlagpoleTile(ctx, tile, palettes, admitted[tile.oamOffset >> 2]),
      })
      for (const tile of castleFlagTiles) layers.push({
        oamOffset: tile.oamOffset,
        paint: () => renderCastleFlagTile(ctx, tile, palettes, occludeWinningSprite, admitted[tile.oamOffset >> 2]),
      })
      for (const { x, y, frame, index, oamOffset } of explosionTiles) layers.push({
        oamOffset,
        paint: () => renderExplosionTile(ctx, x, y, frame, palettes, index, admitted[oamOffset >> 2]),
      })
      for (const fireball of fireballs) {
        const { oamOffset } = fireball
        if (fireball.kind === 'explosion' && oamOffset !== undefined) continue
        layers.push({
          oamOffset,
          paint: () => renderFireball(ctx, fireball, fireballDraw.scrollX, palettes, tileScanlines(oamOffset)),
        })
      }
      for (const bubble of bubbles) layers.push({
        oamOffset: bubble.oamOffset,
        paint: () => renderAirBubble(ctx, bubble.x, bubble.y, palettes, tileScanlines(bubble.oamOffset)),
      })
      for (const hammer of hammerSprites) {
        const offset = hammer.oamOffset
        const tiles = offset === undefined ? 3 : Number(!flagOverwrites(offset)) | (Number(!flagOverwrites(offset + 4)) << 1)
        if (tiles !== 0) layers.push({
          oamOffset: offset === undefined || (tiles & 1) !== 0 ? offset : offset + 4,
          paint: () => renderHammer(ctx, hammer.x, hammer.y, palettes, hammer.pose, tiles, pairScanlines(offset)),
        })
      }
    }

    for (const enemy of enemySprites) {
      if (castleEndTask === 'bridgeCollapse' && !enemy.bowserPose) continue
      if (enemy.firebar) {
        const { alternate } = enemy.firebar
        forEachFirebarTile(enemy, (oamOffset, y, x) => layers.push({
          oamOffset,
          paint: () => renderFireballTile(ctx, x, y, palettes, alternate, enemy.flipH, tileScanlines(oamOffset)),
        }))
        continue
      }
      const offset = attempt.enemies.spriteOamOffset(enemy)
      if (enemy.bowserFlame) {
        forEachFlameTile(enemy, offset, (oamOffset, y, segment) => layers.push({
          oamOffset,
          paint: () => renderBowserFlameTile(ctx, enemy.x, y, palettes, segment, enemy.flipV, tileScanlines(oamOffset)),
        }))
      } else if (enemy.platformTiles !== undefined) {
        const cloud = enemy.platformTiles !== 3 && area.header.cloudTypeOverride !== 0
        for (const { x, y, oamOffset } of platformTiles(enemy, offset)) layers.push({
          oamOffset,
          paint: () => renderPlatformTile(ctx, x, y, palettes, cloud, tileScanlines(oamOffset)),
        })
      } else if (enemy.vineHeight !== undefined) {
        for (const { x, y, index, oamOffset } of vineTiles(enemy, offset)) layers.push({
          oamOffset,
          paint: () => renderVineTile(ctx, x, y, index, palettes, occludeWinningSprite, tileScanlines(oamOffset)),
        })
      } else if (offset === undefined) {
        layers.push({ paint: () => paintEnemySprite(ctx, enemy, palettes, occludeWinningSprite) })
      } else {
        const bankY = spriteBankY(enemy)
        const occluded = bankY === undefined ? undefined : (x: number, y: number) => {
          const relativeY = enemy.bowserPose ? (y - bankY) & 0xff : y - bankY
          const entry = (offset >> 2) + 2 * (relativeY >> 3) + Number(x >= enemy.x + 8)
          return y < 0 || (admitted[entry] & (1 << (relativeY & 7))) === 0
            || !linkedTileSurvives(enemy, entry * 4)
        }
        queueSpriteRows(layers, offset, laterEnemyWrites, rows =>
          paintEnemySprite(ctx, enemy, palettes, occludeWinningSprite, rows, occluded))
      }
    }

    if (castleEndTask === undefined) {
      for (let i = 0; i < enemyScoreOffsets.length; i++) {
        const popup = enemyScoreSprites[i]
        const oamOffset = enemyScoreOffsets[i]
        layers.push({ oamOffset, paint: () => renderScorePopup(ctx, popup, palettes, pairScanlines(oamOffset)) })
      }
      if (powerUp) {
        const { x, y, flowerPalette, starPalette, behindBackground, extraLife, oamOffset } = powerUp
        const occluded = behindBackground ? occludeWinningSprite : undefined
        const scanlines = oamOffset === undefined ? undefined : this.powerUpScanlines
        if (scanlines) {
          scanlines.fill(0)
          for (const tile of powerUpTiles) {
            if (tile.oamOffset !== undefined) scanlines[tile.index] = admitted[tile.oamOffset >> 2]
          }
        }
        const paint = (rows?: number) => {
          if (flowerPalette !== undefined) renderFireFlower(ctx, x, y, palettes, flowerPalette, occluded, rows, scanlines)
          else if (starPalette !== undefined) renderPowerUpStar(ctx, x, y, palettes, starPalette, occluded, rows, scanlines)
          else renderMushroom(ctx, x, y, palettes, extraLife === true, occluded, rows, scanlines)
        }
        if (oamOffset === undefined) layers.push({ paint })
        else queueSpriteRows(layers, oamOffset, powerUpReplacedPairs, paint, 2)
      }
      if (pickupScore) layers.push({
        oamOffset: pickupScore.oamOffset,
        paint: () => renderScorePopup(ctx, pickupScore, palettes, pairScanlines(pickupScore.oamOffset)),
      })
      if (block) {
        const base = block.oamOffset
        const rows = base === undefined ? undefined : admitted.subarray(base >> 2, (base >> 2) + 4)
        layers.push({
          oamOffset: base,
          paint: () => renderBlockBounce(ctx, block.x, block.y, palettes, block.used, area.areaType === AreaType.Ground, rows),
        })
      }
      for (const chunk of chunks) {
        layers.push({
          oamOffset: chunk.oamOffset,
          paint: () => renderBrickChunk(
            ctx, chunk.screenX, chunk.y, palettes, chunk.flipH, chunk.flipV, chunk.endOfLevel,
            tileScanlines(chunk.oamOffset),
          ),
        })
      }
      for (const coin of jumpingCoinSprites) {
        layers.push({
          oamOffset: coin.oamOffset,
          paint: () => renderJumpingCoin(ctx, coin.x, coin.y, palettes, coin.spinFrame, pairScanlines(coin.oamOffset)),
        })
      }
    }

    paintSpriteLayers(layers)
    layers.length = 0

    const spriteY = playerDrawY + SMALL_PLAYER_SPRITE_Y_OFFSET
    if (player.isSpriteVisible) {
      const size = player.sizePose
      const playerPalettes = player.usesFieryPalette ? fieryPalettes : game.isLuigi ? luigiPalettes : palettes
      const occluded = playerBehindBackground ? occludeWinningSprite : undefined
      if (player.isDying) {
        renderMarioKilled(ctx, spriteX, spriteY, playerPalettes, playerPalette, occluded)
      } else if (player.shrinkSwimPose !== undefined) {
        renderSwimmingMario(
          ctx, spriteX, playerDrawY, playerPalettes, player.shrinkSwimPose === 'big', 0,
          undefined, player.spriteFlipH, playerPalette, 0, occluded,
        )
      } else if (size === 'intermediate') {
        renderBigMario(ctx, spriteX, playerDrawY, playerPalettes, size, player.spriteFlipH, playerPalette, 0, occluded)
      } else if (player.swimFrame !== undefined) {
        renderSwimmingMario(
          ctx, spriteX, playerDrawY, playerPalettes, size === 'big',
          player.swimFrame, player.swimKickColumn, player.spriteFlipH, playerPalette, player.throwingRows, occluded,
        )
      } else if (size === 'big') {
        renderBigMario(
          ctx, spriteX, playerDrawY, playerPalettes,
          player.bigPose, player.spriteFlipH, playerPalette, player.throwingRows, occluded,
        )
      } else {
        renderSmallMario(ctx, spriteX, spriteY, playerPalettes, player.pose, player.spriteFlipH, playerPalette, occluded, player.throwingRows)
      }
    }
  }
}

function paintEnemySprite(
  ctx: TileCanvas,
  enemy: EnemySprite,
  palettes: SpritePalettes,
  occludeWinningSprite: BackgroundOccluder,
  oamRows = 7,
  occluded?: BackgroundOccluder,
): void {
  if (enemy.bowserPose) {
    renderBowserHalf(ctx, enemy.x, enemy.y, palettes, enemy.bowserPose, enemy.flipH, enemy.flipV, oamRows, occluded)
  } else if (enemy.bowserDisguise !== undefined) {
    renderBowserDisguise(ctx, enemy.x, enemy.y, palettes, enemy.bowserDisguise, enemy.flipH, oamRows, occluded)
  } else if (enemy.podoboo) {
    renderPodoboo(ctx, enemy.x, enemy.y, palettes, enemy.flipV, oamRows, occluded)
  } else if (enemy.bulletBill) {
    const behind = enemy.bulletBill.behindBackground
    renderBulletBill(
      ctx, enemy.x, enemy.y, palettes, enemy.flipH,
      behind ? (x, y) => occluded?.(x, y) === true || occludeWinningSprite(x, y) : occluded,
      oamRows,
    )
  } else if (enemy.fishFrame !== undefined) {
    renderCheepCheep(ctx, enemy.x, enemy.y, palettes, enemy.fishFrame, enemy.flipH, enemy.flipV, enemy.greyFish, oamRows, occluded)
  } else if (enemy.bloober) {
    renderBloober(ctx, enemy.x, enemy.y, palettes, enemy.bloober === 'extended', enemy.flipV, oamRows, occluded)
  } else if (enemy.lakitu) {
    renderLakitu(ctx, enemy.x, enemy.y, palettes, enemy.lakitu === 'ducked', enemy.flipH, enemy.flipV, oamRows, occluded)
  } else if (enemy.spiny) {
    renderSpiny(ctx, enemy.x, enemy.y, palettes, enemy.spiny.egg, enemy.spiny.alternate, enemy.flipH, enemy.flipV, oamRows, occluded)
  } else if (enemy.dummy) {
    renderDummyEnemy(
      ctx, enemy.x, enemy.y, palettes, enemy.dummy, enemy.flipH, enemy.flipV === true, oamRows,
      (x, y) => occluded?.(x, y) === true || occludeWinningSprite(x, y),
    )
  } else if (enemy.hammerBro) {
    renderHammerBro(ctx, enemy.x, enemy.y, palettes, enemy.hammerBro, enemy.flipH, oamRows, occluded)
  } else if (enemy.castleRescue) {
    renderCastleRescue(ctx, enemy.x, enemy.y, palettes, enemy.castleRescue, oamRows, occluded)
  } else if (enemy.jumpspringFrame !== undefined) {
    renderJumpspring(ctx, enemy.x, enemy.y, palettes, enemy.jumpspringFrame, oamRows, occluded)
  } else if (enemy.piranhaFrame !== undefined) {
    renderPiranhaPlant(
      ctx, enemy.x, enemy.y, palettes, enemy.piranhaFrame,
      (x, y) => occluded?.(x, y) === true || occludeWinningSprite(x, y),
      enemy.flipV, oamRows,
    )
  } else if (enemy.koopa) {
    renderKoopa(ctx, enemy.x, enemy.y, palettes, enemy.koopa, enemy.flipH, enemy.red, enemy.buzzy, oamRows, occluded)
  } else if (enemy.flattened) {
    renderFlattenedGoomba(ctx, enemy.x, enemy.y, palettes, oamRows, occluded)
  } else {
    renderEnemySprite(ctx, enemy.x, enemy.y, palettes, GoombaPose, 3, enemy.flipH, enemy.flipV, oamRows, occluded)
  }
}
