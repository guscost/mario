/**
 * Full-frame PPU + OAM compositor (`FrameRenderer`): renders `WorldOneGame`
 * across title, intermission, and gameplay screens into a 256x240 2D canvas,
 * modeling Sprite-0 HUD split scrolling, BG palette 3 color rotation, 8-sprite
 * scanline evaluation, OAM priority layering, and background-priority occlusion.
 */
import type { AreaAttempt } from './areaAttempt'
import { AreaType } from './areaParser'
import type { ResolvedAreaData } from './areaPointer'
import { CANVAS_HEIGHT, CANVAS_WIDTH, isBackgroundPixelOpaque, renderBackground, restoreOccludedBackground } from './backgroundRenderer'
import { BG_TILE_BANK_OFFSET } from './chrDecoder'
import type { PlayerName } from './constants/gameConstants'
import { GroundPaletteData } from './constants/palettes'
import type { EnemySprite } from './enemies'
import { SPACE_TILE } from './gameText'
import { Nametable } from './nametableModel'
import { applyBackgroundPalette3Rotation, resolveAreaPalettes, resolvePalettes, type PlayfieldPalettes, type ResolvedPalettes } from './paletteModel'
import { SMALL_PLAYER_SPRITE_Y_OFFSET } from './player'
import { evaluateSpriteScanlines, normalEnemyEntries, playerSpriteEntries, spritePairEntries, SPRITE_ZERO_ENTRY } from './spriteEvaluation'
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
  renderVineTile, type BackgroundOccluder, type SpriteLayer, type SpritePalettes,
} from './spriteRenderer'
import { renderLifeScreen, renderStatusBar, renderTitleScreen, type StatusBarValues } from './statusBarRenderer'
import type { GameScreen, WorldOneGame } from './worldOneGame'

export type FrameCanvasContext = Pick<
  CanvasRenderingContext2D,
  'createImageData' | 'putImageData' | 'fillStyle' | 'fillRect'
>

export type PaletteCacheTarget = Pick<AreaAttempt, 'area' | 'backgroundColorCtrl' | 'bowserPaletteLoaded'>

export function paletteKeyFor(attempt: PaletteCacheTarget): string {
  return `${attempt.area.areaType}:${attempt.backgroundColorCtrl}:${attempt.area.header.areaStyle}:${attempt.bowserPaletteLoaded ? 1 : 0}`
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

  private statusValues: StatusBarValues
  private displayedPaletteKey: string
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

    this.displayedPaletteKey = paletteKeyFor(initialGame.playfieldAttempt)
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
    this.displayedPaletteKey = paletteKeyFor(game.playfieldAttempt)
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
    const nextHud = game.displayHud
    if (statusBarChanged(this.statusValues, nextHud)) {
      this.statusValues = nextHud
      renderStatusBar(this.statusBar, this.statusValues)
    }

    const card = game.visibleIntermissionCard
    const playfield = game.visiblePlayfield
    if (playfield === undefined && game.screen !== 'title' && card === undefined) {
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT)
      return
    }
    if (game.screen === 'title' && playfield === undefined) {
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
      renderBackground(ctx, this.lifeScreen, this.titlePalettes, 0, this.hud)
      renderSmallMario(ctx, 40, 176 + SMALL_PLAYER_SPRITE_Y_OFFSET, this.titlePalettes, 'standing')
      return
    }
    if (card !== undefined) {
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
      renderBackground(ctx, this.lifeScreen, this.lifePalettes, 0, this.hud)
      if (game.visibleIntermissionPlayer) {
        renderSmallMario(ctx, 0x60, 0x68, game.isLuigi ? this.lifeLuigiPalettes : this.lifePalettes, 'standing')
      }
      return
    }

    this.renderPlayfield(ctx, game, playfield, maxSpritesPerScanline)
  }

  private renderPlayfield(
    ctx: FrameCanvasContext,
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

    const nextPaletteKey = paletteKeyFor(attempt)
    if (nextPaletteKey !== this.displayedPaletteKey) {
      this.displayedPaletteKey = nextPaletteKey
      this.playfieldPalettes = resolvePlayfieldPalettes(attempt)
    }
    const { palettes, fieryPalettes, luigiPalettes } = this.playfieldPalettes
    applyBackgroundPalette3Rotation(palettes, area.areaType, backgroundPalette3Color, backgroundPalette3Rotated)

    const backgroundOccludes = (x: number, y: number) => (y < this.hud.tileRows * 8
      ? isBackgroundPixelOpaque(this.statusBar, x, y)
      : isBackgroundPixelOpaque(world, x + scrollX, y))
    const background = renderBackground(ctx, world, palettes, scrollX, this.hud)
    if (axeSpriteUploadEmpty || playfield !== 'full') return

    const {
      artwork: player, x: spriteX, y: playerDrawY,
      behindBackground: playerBehindBackground, palette: playerPalette,
    } = attempt.playerSprite
    const occludeWinningSprite = restoreOccludedBackground(ctx, background, backgroundOccludes)
    const layers: SpriteLayer[] = []

    const enemyScores = castleEndTask === undefined ? enemyScoreSprites.map(popup => ({
      popup, oamOffset: attempt.enemies.scorePopupOamOffset(popup),
    })) : []
    const pickupScore = castleEndTask === undefined ? pickupScoreSprite : undefined
    const scoreWrites = enemyScores.flatMap(({ oamOffset }) => (oamOffset === undefined ? [] : [oamOffset]))
    if (pickupScore?.oamOffset !== undefined) scoreWrites.push(pickupScore.oamOffset)
    const laterEnemyWrites = castleEndTask === undefined ? [...hammerOamWrites, ...scoreWrites] : []

    const flagpole = castleEndTask === undefined ? flagpoleSprite : undefined
    const flagTiles = flagpole ? composeFlagpoleTiles(flagpole) : []
    const flagWriteEnd = flagpole ? flagpole.oamOffset + 4 * (flagTiles.length || 6) : 0
    const flagOverwrites = (address: number) =>
      flagpole !== undefined && address >= flagpole.oamOffset && address < flagWriteEnd
    const enemyTileReplaced = (address: number | undefined) =>
      laterEnemyWrites.some(base => address === base || address === base + 4)
    const enemyTileSurvives = (address: number) => !enemyTileReplaced(address) && !flagOverwrites(address)

    const castleFlagTiles = castleEndTask === undefined
      ? castleFlagSprites.flatMap(composeCastleFlagTiles).filter(({ oamOffset }) => enemyTileSurvives(oamOffset))
      : []
    const fireballs = castleEndTask === undefined ? fireballDraw.sprites : []
    const bubbles = castleEndTask === undefined ? bubbleSprites : []
    const block = castleEndTask === undefined ? blockObjects.sprite : undefined
    const chunks = castleEndTask === undefined ? blockObjects.chunks : []
    const powerUp = castleEndTask === undefined ? powerUpSprite : undefined
    const powerUpReplacedPairs = pickupScore?.oamOffset === powerUp?.oamOffset && powerUp?.oamOffset !== undefined
      ? [...hammerOamWrites, powerUp.oamOffset] : hammerOamWrites
    const powerUpTiles = powerUp
      ? composePowerUpTiles(powerUp.x, powerUp.y, powerUp.oamOffset).filter(({ oamOffset, index }) =>
        oamOffset === undefined || (!powerUpReplacedPairs.includes(oamOffset - 4 * (index & 1)) && !flagOverwrites(oamOffset)))
      : []

    const bursts = fireballs.flatMap(sprite =>
      sprite.kind === 'explosion' && sprite.oamOffset !== undefined
        ? [{ x: sprite.x - fireballDraw.scrollX, y: sprite.y, frame: sprite.frame, oamOffset: sprite.oamOffset }]
        : [])
    if (castleEndTask === undefined) bursts.unshift(...fireworkSprites)
    const explosionTiles = bursts.flatMap(burst => Array.from({ length: 4 }, (_, index) => ({
      burst, index, oamOffset: burst.oamOffset + 4 * index, y: explosionTileY(burst.y, index),
    }))).filter(({ oamOffset }) => enemyTileSurvives(oamOffset))

    const spriteBankY = (enemy: EnemySprite) => (enemy.bowserDisguise === undefined
      ? attempt.enemies.normalSpriteOamY(enemy) : bowserDisguiseBankY(enemy.y, enemy.bowserDisguise))
    const linkedTileSurvives = (enemy: EnemySprite, address: number) =>
      !attempt.linkedTileOwners.has(address) || attempt.linkedTileOwners.get(address) === enemy

    const normalEntries = enemySprites.flatMap(enemy => {
      const base = attempt.enemies.spriteOamOffset(enemy)
      const y = spriteBankY(enemy)
      if (base === undefined || y === undefined || (castleEndTask === 'bridgeCollapse' && !enemy.bowserPose)) return []
      const offscreenY = enemy.bowserPose ? bowserHalfOffscreenY(y, enemy.bowserPose, enemy.flipV)
        : enemy.bowserDisguise === undefined ? y : enemy.y
      return normalEnemyEntries(base, enemy.x, y, laterEnemyWrites, offscreenY, enemy.bowserPose !== undefined)
        .filter(({ oamOffset }) => linkedTileSurvives(enemy, oamOffset))
    })

    const firebarTileSurvives = (address: number): boolean =>
      enemyTileSurvives(address)
      && !attempt.specialBankWrites.some(base => address >= base && address < base + 24)
      && !(castleEndTask === undefined && castleFlagSprites.some(({ oamOffset }) => address >= oamOffset && address < oamOffset + 16))
      && (powerUp?.oamOffset === undefined || !powerUpOverwritesOam(powerUp.x, powerUp.y, powerUp.oamOffset, address))
    const firebarParts = (enemy: EnemySprite) => {
      const { x, y, firebar } = enemy
      if (!firebar || castleEndTask === 'bridgeCollapse') return []
      return [{ x, y, oamOffset: firebar.pivotOamOffset }, ...firebar.segments]
    }
    const firebarTiles = (enemy: EnemySprite) => firebarParts(enemy)
      .filter(({ oamOffset }) => oamOffset === undefined
        || (linkedTileSurvives(enemy, oamOffset) && firebarTileSurvives(oamOffset)))
    const flameTiles = (enemy: EnemySprite, base: number | undefined) =>
      (!enemy.bowserFlame || castleEndTask === 'bridgeCollapse' ? [] : [0, 1, 2].flatMap(segment => {
        const oamOffset = base === undefined ? undefined : base + 4 * segment
        return bowserFlameTileX(enemy.x, segment) !== undefined && (oamOffset === undefined
          || (linkedTileSurvives(enemy, oamOffset) && enemyTileSurvives(oamOffset)))
          ? [{ segment, oamOffset, y: enemy.y & 0xff }] : []
      }))
    const platformTiles = (enemy: EnemySprite, base: number | undefined) =>
      (enemy.platformTiles === undefined || castleEndTask === 'bridgeCollapse' ? []
        : composePlatformTiles(enemy.x, enemy.y, enemy.platformTiles, base)
          .filter(({ oamOffset }) => oamOffset === undefined || (enemyTileSurvives(oamOffset)
            && linkedTileSurvives(enemy, oamOffset))))
    const vineTiles = (enemy: EnemySprite, base: number | undefined) =>
      (enemy.vineHeight === undefined || castleEndTask === 'bridgeCollapse' ? []
        : composeVineTiles(enemy.x, enemy.y, enemy.vineHeight, enemy.linkedVine === true, base, enemy.vineTailOamOffset, enemy.vineStartY)
          .filter(({ oamOffset }) => oamOffset === undefined || (enemyTileSurvives(oamOffset)
            && linkedTileSurvives(enemy, oamOffset))))

    const admitted = evaluateSpriteScanlines([
      SPRITE_ZERO_ENTRY,
      ...playerSpriteEntries(playerDrawY, player.isSpriteVisible),
      ...normalEntries,
      ...flagTiles,
      ...castleFlagTiles,
      ...explosionTiles,
      ...fireballs.flatMap(({ kind, oamOffset, y }) =>
        (kind === 'fireball' && oamOffset !== undefined ? [{ oamOffset, y: y & 0xff }] : [])),
      ...bubbles.flatMap(({ oamOffset, y }) => (oamOffset === undefined ? [] : [{ oamOffset, y }])),
      ...(block ? composeSpriteQuad(block.x, block.y, block.oamOffset).flatMap(({ oamOffset, y }) =>
        (oamOffset === undefined ? [] : [{ oamOffset, y }])) : []),
      ...chunks.flatMap(({ oamOffset, y }) => (oamOffset === undefined ? [] : [{ oamOffset, y }])),
      ...powerUpTiles.flatMap(({ oamOffset, y }) => (oamOffset === undefined ? [] : [{ oamOffset, y }])),
      ...enemySprites.flatMap(enemy => firebarTiles(enemy).flatMap(({ oamOffset, y }) =>
        (oamOffset === undefined ? [] : [{ oamOffset, y }]))),
      ...enemySprites.flatMap(enemy => flameTiles(enemy, attempt.enemies.spriteOamOffset(enemy)).flatMap(({ oamOffset, y }) =>
        (oamOffset === undefined ? [] : [{ oamOffset, y }]))),
      ...enemySprites.flatMap(enemy => platformTiles(enemy, attempt.enemies.spriteOamOffset(enemy)).flatMap(({ oamOffset, y }) =>
        (oamOffset === undefined ? [] : [{ oamOffset, y }]))),
      ...enemySprites.flatMap(enemy => vineTiles(enemy, attempt.enemies.spriteOamOffset(enemy)).flatMap(({ oamOffset, y }) =>
        (oamOffset === undefined ? [] : [{ oamOffset, y }]))),
      ...enemyScores.flatMap(({ popup, oamOffset }) => spritePairEntries(oamOffset, popup.y)),
      ...(pickupScore ? spritePairEntries(pickupScore.oamOffset, pickupScore.y) : []),
      ...(castleEndTask === undefined ? jumpingCoinSprites.flatMap(coin =>
        spritePairEntries(coin.oamOffset, coin.y, coin.y + (coin.spinFrame === undefined ? 0 : 8))) : []),
      ...(castleEndTask === undefined ? hammerSprites.flatMap(hammer =>
        spritePairEntries(hammer.oamOffset, ...hammerTileYs(hammer.y, hammer.pose))
          .filter(({ oamOffset }) => !flagOverwrites(oamOffset))) : []),
    ], maxSpritesPerScanline)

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
      for (const { burst, index, oamOffset } of explosionTiles) layers.push({
        oamOffset,
        paint: () => renderExplosionTile(ctx, burst.x, burst.y, burst.frame, palettes, index, admitted[oamOffset >> 2]),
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
        for (const { x, y, oamOffset } of firebarTiles(enemy)) layers.push({
          oamOffset,
          paint: () => renderFireballTile(ctx, x, y, palettes, alternate, enemy.flipH, tileScanlines(oamOffset)),
        })
        continue
      }
      const offset = attempt.enemies.spriteOamOffset(enemy)
      if (enemy.bowserFlame) {
        for (const { segment, oamOffset, y } of flameTiles(enemy, offset)) layers.push({
          oamOffset,
          paint: () => renderBowserFlameTile(ctx, enemy.x, y, palettes, segment, enemy.flipV, tileScanlines(oamOffset)),
        })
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
      for (const { popup, oamOffset } of enemyScores) layers.push({
        oamOffset,
        paint: () => renderScorePopup(ctx, popup, palettes, pairScanlines(oamOffset)),
      })
      if (powerUp) {
        const { x, y, flowerPalette, starPalette, behindBackground, extraLife, oamOffset } = powerUp
        const occluded = behindBackground ? occludeWinningSprite : undefined
        const scanlines = oamOffset === undefined ? undefined : new Uint8Array(4)
        if (scanlines) {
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
        renderSmallMario(ctx, spriteX, spriteY, playerPalettes, player.pose, player.spriteFlipH, playerPalette, occluded)
      }
    }
  }
}

function paintEnemySprite(
  ctx: FrameCanvasContext,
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
