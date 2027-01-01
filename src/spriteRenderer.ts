/**
 * OAM sprite composition and tile rendering (`DrawSpriteObject`,
 * `RenderPlayerSub`, `EnemyGfxHandler`, `DrawPowerUp`, `DrawFireball`,
 * `DrawBrickChunks`, `FloateyNumbersRoutine` in `docs/SMBDIS_ASM.txt`).
 *
 * Sprites draw from CHR bank 0 (`$0000-$0fff`, flat tile indices 0-255),
 * honoring OAM byte ordering, horizontal/vertical tile-pair swapping,
 * per-scanline 8-sprite admission masks, and background-priority occlusion.
 */
import { ensureDecodedChrPixels, ensureDecodedTileBlankFlags } from './chrDecoder'
import { Bloober, BuzzyBeetle, Goomba, GreenKoopa, HammerBro, Lakitu, Spiny } from './constants/enemyIds'
import type { BowserDisguise, BowserPose, CastleRescuePose, HammerBroPose, KoopaPose } from './enemies'
import type { FireballSprite } from './fireballs'
import type { FlagpoleSprite } from './flagpole'
import { SMALL_PLAYER_SPRITE_Y_OFFSET, type PlayerPose } from './player'
import type { ScorePopupSprite } from './scorePopup'
import { NES_PALETTE_RGBA32, paletteColorToString } from './paletteModel'

export interface SpritePalettes {
  sprite: number[][]
}

export type BackgroundOccluder = (x: number, y: number) => boolean
export type TileCanvas = { readonly framebuffer32: Uint32Array }
  | Pick<CanvasRenderingContext2D, 'fillStyle' | 'fillRect'>

export interface SpriteLayer {
  paint: () => void
  oamOffset?: number
}

const scratchRankedLayers: SpriteLayer[] = []

export function paintSpriteLayers(layers: readonly SpriteLayer[]): void {
  const len = layers.length
  if (len === 0) return
  scratchRankedLayers.length = 0
  for (let i = 0; i < len; i++) {
    const layer = layers[i]
    if (layer.oamOffset !== undefined) scratchRankedLayers.push(layer)
  }
  // Stable insertion sort by descending oamOffset.
  for (let i = 1; i < scratchRankedLayers.length; i++) {
    const cur = scratchRankedLayers[i]
    const curOff = cur.oamOffset!
    let j = i - 1
    while (j >= 0 && scratchRankedLayers[j].oamOffset! < curOff) {
      scratchRankedLayers[j + 1] = scratchRankedLayers[j]
      j--
    }
    scratchRankedLayers[j + 1] = cur
  }
  // Keep the existing painter positions for groups without modeled OAM offsets.
  let index = 0
  for (let i = 0; i < len; i++) {
    const layer = layers[i]
    ;(layer.oamOffset === undefined ? layer : scratchRankedLayers[index++]).paint()
  }
  scratchRankedLayers.length = 0
}

export function queueSpriteRows(
  layers: SpriteLayer[], base: number, laterPairWrites: readonly number[], paint: (rowMask: number) => void, rowCount = 3,
): void {
  for (let row = 0; row < rowCount; row++) {
    const oamOffset = base + row * 8
    if (!laterPairWrites.includes(oamOffset)) layers.push({ oamOffset, paint: () => paint(1 << row) })
  }
}

/** [top-left, top-right, bottom-left, bottom-right] tile IDs for a 16x16 small-Mario pose. */
export type SmallPose = readonly [number, number, number, number] | Uint8Array

// Populated at startup from PRG-ROM:
// - PlayerGraphicsTable ($ee17-$eee6, 208 bytes)
// - EnemyGraphicsTable ($e73e-$e840, 259 bytes including first byte of EnemyGfxTableOffsets)
// - FloateyNumTileData ($84a1-$84b6, 22 bytes)
// - HammerTileData ($e4d0-$e4d7, 8 bytes)
const playerGraphicsTable = new Uint8Array(208)
const enemyGraphicsTable = new Uint8Array(259)
const scorePopupTable = new Uint8Array(22)
const hammerTileTable = new Uint8Array(8)

const smallKilledTiles = playerGraphicsTable.subarray(0xb4, 0xb8)
const bigCrouchTiles = playerGraphicsTable.subarray(0x50, 0x58)

// PlayerGraphicsTable small-player entries (bottom 2 rows only; top 2 rows are
// always $fc/hidden for small Mario). Byte order in the table is
// [row3-left, row3-right, row4-left, row4-right] = [TL, TR, BL, BR].
export const MarioPoses = {
  standing: playerGraphicsTable.subarray(0xbc, 0xc0),
  walk1: playerGraphicsTable.subarray(0x64, 0x68),
  walk2: playerGraphicsTable.subarray(0x6c, 0x70),
  walk3: playerGraphicsTable.subarray(0x74, 0x78),
  skid: playerGraphicsTable.subarray(0x7c, 0x80),
  jump: playerGraphicsTable.subarray(0x84, 0x88),
  climb1: playerGraphicsTable.subarray(0xa4, 0xa8),
  climb2: playerGraphicsTable.subarray(0xac, 0xb0),
  climbOverflow: smallKilledTiles,
}

const bigMarioPoses: Record<PlayerPose | 'crouch', Uint8Array> = {
  walk1: playerGraphicsTable.subarray(0x00, 0x08),
  walk2: playerGraphicsTable.subarray(0x08, 0x10),
  walk3: playerGraphicsTable.subarray(0x10, 0x18),
  skid: playerGraphicsTable.subarray(0x18, 0x20),
  jump: playerGraphicsTable.subarray(0x20, 0x28),
  standing: playerGraphicsTable.subarray(0xc8, 0xd0),
  climb1: playerGraphicsTable.subarray(0x40, 0x48),
  climb2: playerGraphicsTable.subarray(0x48, 0x50),
  climbOverflow: bigCrouchTiles,
  crouch: bigCrouchTiles,
}
const intermediateMario = playerGraphicsTable.subarray(0xc0, 0xc8)
const throwingMario = playerGraphicsTable.subarray(0x58, 0x60)
const smallSwimPoses = [
  playerGraphicsTable.subarray(0x88, 0x90),
  playerGraphicsTable.subarray(0x90, 0x98),
  playerGraphicsTable.subarray(0x98, 0xa0),
]
const bigSwimPoses = [
  playerGraphicsTable.subarray(0x28, 0x30),
  playerGraphicsTable.subarray(0x30, 0x38),
  playerGraphicsTable.subarray(0x38, 0x40),
]
const scorePopupTiles = Array.from({ length: 11 }, (_, i) => scorePopupTable.subarray(i * 2, i * 2 + 2))
const flagpoleScoreTiles = [
  scorePopupTiles[8], scorePopupTiles[6], scorePopupTiles[4], scorePopupTiles[2], scorePopupTiles[0],
] as const

// EnemyGraphicsTable's goomba entry (docs/SMBDIS_ASM.txt ~13887-13894): only the
// middle/bottom rows are used (top row is $fc/hidden), giving [TL, TR, BL, BR].
export const GoombaPose: SmallPose = enemyGraphicsTable.subarray(0x56, 0x5a)

const koopaTiles: Record<KoopaPose, Uint8Array> = {
  walk1: enemyGraphicsTable.subarray(0x0c, 0x12),
  walk2: enemyGraphicsTable.subarray(0x12, 0x18),
  wing1: enemyGraphicsTable.subarray(0x18, 0x1e),
  wing2: enemyGraphicsTable.subarray(0x1e, 0x24),
  shell: enemyGraphicsTable.subarray(0x68, 0x6c),
  wakingShell: enemyGraphicsTable.subarray(0x6e, 0x72),
  upsideDownShell: enemyGraphicsTable.subarray(0x5c, 0x60),
  wakingUpsideDownShell: enemyGraphicsTable.subarray(0x62, 0x66),
}

const buzzyShell = enemyGraphicsTable.subarray(0x74, 0x78)
const buzzyUpsideDownShell = enemyGraphicsTable.subarray(0x80, 0x84)
const buzzyTiles = {
  walk1: enemyGraphicsTable.subarray(0x02, 0x06),
  walk2: enemyGraphicsTable.subarray(0x08, 0x0c),
  shell: buzzyShell,
  wakingShell: buzzyShell,
  upsideDownShell: buzzyUpsideDownShell,
  wakingUpsideDownShell: buzzyUpsideDownShell,
  wing1: koopaTiles.wing1,
  wing2: koopaTiles.wing2,
} satisfies Record<KoopaPose, Uint8Array>

// The base frame starts at $ff; its second read crosses into the offset table before X wraps.
const dummyEnemyTiles = {
  base: new Uint8Array(6),
  alternate: new Uint8Array(6),
}

const hammerFirstTiles = hammerTileTable.subarray(0, 4)
const hammerSecondTiles = hammerTileTable.subarray(4, 8)

function drawTile(
  ctx: TileCanvas,
  tileIndex: number,
  screenX: number,
  screenY: number,
  palette: number[],
  flipH: boolean,
  flipV = false,
  occluded?: BackgroundOccluder,
  rows = 0xff,
): void {
  if (rows === 0) return
  const tileBlank = ensureDecodedTileBlankFlags()
  if (tileBlank[tileIndex] !== 0) return
  const chrPixels = ensureDecodedChrPixels()
  const tileBase = tileIndex << 6
  if ('framebuffer32' in ctx) {
    const fb32 = ctx.framebuffer32
    if (screenX <= -8 || screenX >= 256 || screenY <= -8 || screenY >= 240) return
    const c1 = NES_PALETTE_RGBA32[palette[1]]
    const c2 = NES_PALETTE_RGBA32[palette[2]]
    const c3 = NES_PALETTE_RGBA32[palette[3]]
    const pyStart = screenY < 0 ? -screenY : 0
    const pyEnd = screenY + 8 <= 240 ? 8 : 240 - screenY
    const pxStart = screenX < 0 ? -screenX : 0
    const pxEnd = screenX + 8 <= 256 ? 8 : 256 - screenX
    for (let py = pyStart; py < pyEnd; py++) {
      if ((rows & (1 << py)) === 0) continue
      const dstY = screenY + py
      const rowDst = dstY << 8
      const rowSrc = tileBase + ((flipV ? 7 - py : py) << 3)
      for (let px = pxStart; px < pxEnd; px++) {
        const colorIndex = chrPixels[rowSrc + (flipH ? 7 - px : px)]
        if (colorIndex === 0) continue
        const dstX = screenX + px
        if (occluded !== undefined && occluded(dstX, dstY)) continue
        fb32[rowDst | dstX] = colorIndex === 1 ? c1 : colorIndex === 2 ? c2 : c3
      }
    }
    return
  }

  for (let py = 0; py < 8; py++) {
    if ((rows & (1 << py)) === 0) continue
    const rowSrc = tileBase + ((flipV ? 7 - py : py) << 3)
    for (let px = 0; px < 8; px++) {
      const colorIndex = chrPixels[rowSrc + (flipH ? 7 - px : px)]
      if (colorIndex === 0) continue // transparent
      if (occluded?.(screenX + px, screenY + py)) continue
      ctx.fillStyle = paletteColorToString(palette[colorIndex])
      ctx.fillRect(screenX + px, screenY + py, 1, 1)
    }
  }
}

export interface OamTile {
  tile: number
  x: number
  y: number
  oamOffset: number
}

export function composeFlagpoleTiles({ x, y, score, oamOffset }: FlagpoleSprite): OamTile[] {
  if (x <= 0 || x >= 240) return []
  const scoreX = x + 20
  const tiles = [
    { tile: 0x7e, x, y },
    { tile: 0x7f, x: x + 8, y },
    // The score X addition leaves carry set for the third Y addition.
    { tile: 0x7e, x: x + 8, y: y + 8 + Number(scoreX > 0xff) },
  ]
  if (score) {
    const [left, right] = flagpoleScoreTiles[score.index]
    tiles.push({ tile: left, x: scoreX, y: score.y }, { tile: right, x: scoreX + 8, y: score.y })
  }
  return tiles.map(({ tile, x, y }, index) => ({ tile, x: x & 0xff, y: y & 0xff, oamOffset: oamOffset + 4 * index }))
}

export function renderFlagpoleTile(ctx: TileCanvas, { tile, x, y }: OamTile, palettes: SpritePalettes, rows?: number): void {
  drawAdmittedTile(ctx, tile, x, y, palettes.sprite[1], rows)
}

export function composeCastleFlagTiles({ x, y, oamOffset }: Pick<OamTile, 'x' | 'y' | 'oamOffset'>): OamTile[] {
  return Array.from({ length: 4 }, (_, index) => ({
    tile: 0x54 + index,
    x: (x + (index & 1) * 8) & 0xff,
    y: (y + (index >> 1) * 8) & 0xff,
    oamOffset: oamOffset + 4 * index,
  }))
}

export function renderCastleFlagTile(
  ctx: TileCanvas, { tile, x, y }: OamTile, palettes: SpritePalettes, occluded: BackgroundOccluder, rows?: number,
): void {
  drawAdmittedTile(ctx, tile, x, y, palettes.sprite[2], rows, false, false, occluded)
}

export function renderBrickChunk(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, flipH: boolean, flipV: boolean, endOfLevel: boolean,
  rows?: number,
): void {
  drawTile(ctx, endOfLevel ? 0x75 : 0x84, x, y, palettes.sprite[endOfLevel ? 2 : 3], flipH, flipV, undefined, rows)
}

export function renderFireball(
  ctx: TileCanvas, sprite: FireballSprite, scrollX: number, palettes: SpritePalettes, rows?: number,
): void {
  const { y } = sprite
  const x = sprite.x - scrollX
  if (sprite.kind === 'fireball') {
    renderFireballTile(ctx, x & 0xff, y & 0xff, palettes, sprite.alternate, sprite.flip, rows)
  } else {
    renderExplosion(ctx, x, y, sprite.frame, palettes)
  }
}

export function renderFireballTile(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, alternate: boolean, flip: boolean, rows?: number,
): void {
  drawTile(ctx, alternate ? 0x65 : 0x64, x, y, palettes.sprite[2], flip, flip, undefined, rows)
}

export function renderAirBubble(ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, rows?: number): void {
  drawTile(ctx, 0x74, x, y, palettes.sprite[2], false, false, undefined, rows)
}

const bowserTiles: Record<BowserPose, Uint8Array> = {
  front: enemyGraphicsTable.subarray(0xd2, 0xd8),
  rear: enemyGraphicsTable.subarray(0xd8, 0xde),
  frontOpen: enemyGraphicsTable.subarray(0xde, 0xe4),
  rearAlternate: enemyGraphicsTable.subarray(0xe4, 0xea),
}

export function bowserHalfOffscreenY(y: number, pose: BowserPose, flipV = false): number {
  return flipV && (pose === 'rear' || pose === 'rearAlternate') ? y + 16 : y
}

export function renderBowserHalf(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, pose: BowserPose, flipH: boolean, flipV = false, oamRows = 7,
  occluded?: BackgroundOccluder,
): void {
  const tiles = bowserTiles[pose]
  const offscreenY = bowserHalfOffscreenY(y, pose, flipV)
  if (offscreenY < -7) return
  for (let row = 0; row < 3; row++) {
    if ((oamRows & (1 << row)) === 0) continue
    const tileY = (y + row * 8) & 0xff
    if (tileY >= 240 || offscreenY + row * 8 >= 0xf8) continue
    for (let col = 0; col < 2; col++) {
      const tile = tiles[(flipV ? 2 - row : row) * 2 + (flipH ? 1 - col : col)]
      const tileX = x + col * 8
      if (tile !== 0xfc && enemyColumnVisible(tileX)) {
        drawTile(ctx, tile, tileX, tileY, palettes.sprite[1], flipH, flipV, occluded)
      }
    }
  }
}

const hammerBroDefeatedTiles = new Uint8Array(6)
const hammerBroTiles: Record<HammerBroPose, Uint8Array> = {
  walk1: enemyGraphicsTable.subarray(0xa8, 0xae),
  walk2: enemyGraphicsTable.subarray(0xae, 0xb4),
  throw1: enemyGraphicsTable.subarray(0xb4, 0xba),
  throw2: enemyGraphicsTable.subarray(0xba, 0xc0),
  defeated: hammerBroDefeatedTiles,
}

export function renderHammerBro(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, pose: HammerBroPose, flipH: boolean, oamRows = 7,
  occluded?: BackgroundOccluder,
): void {
  const tiles = hammerBroTiles[pose]
  for (let i = 0; i < tiles.length; i++) {
    const row = i >> 1
    if ((oamRows & (1 << row)) === 0) continue
    const tileX = x + (i & 1) * 8
    const tileY = y + row * 8
    if (enemyColumnVisible(tileX) && tileY < 240) {
      drawTile(ctx, tiles[i ^ Number(flipH)], tileX, tileY, palettes.sprite[1], flipH, pose === 'defeated', occluded)
    }
  }
}

const bulletBillTiles = enemyGraphicsTable.subarray(0xec, 0xf0)
const cheepCheepTiles = [
  enemyGraphicsTable.subarray(0x4a, 0x4e),
  enemyGraphicsTable.subarray(0x50, 0x54),
] as const
const blooberCompactTiles = new Uint8Array(2)
const blooberExtendedTiles = new Uint8Array(3)

function enemyColumnVisible(origin: number): boolean {
  // SprObjectOffscrChk masks a column whose origin is exactly zero, too.
  return origin > 0 && origin < 256
}

export function renderBloober(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, extended: boolean, flipV = false, oamRows = 7,
  occluded?: BackgroundOccluder,
): void {
  const tiles = extended ? blooberExtendedTiles : blooberCompactTiles
  for (let row = 0; row < tiles.length; row++) {
    const oamRow = row + (extended ? 0 : 1)
    if ((oamRows & (1 << oamRow)) === 0) continue
    const tile = tiles[flipV ? tiles.length - 1 - row : row]
    const tileY = y + oamRow * 8
    if (tileY < 0 || tileY >= 240) continue
    if (enemyColumnVisible(x)) drawTile(ctx, tile, x, tileY, palettes.sprite[3], false, flipV, occluded)
    if (enemyColumnVisible(x + 8)) drawTile(ctx, tile, x + 8, tileY, palettes.sprite[3], true, flipV, occluded)
  }
}

export function renderCheepCheep(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, frame: 0 | 1, flipH: boolean, flipV = false,
  grey = false, oamRows = 7, occluded?: BackgroundOccluder,
): void {
  renderTwoEnemyRows(ctx, x, y, palettes.sprite[grey ? 1 : 2], cheepCheepTiles[frame], flipH, flipV, occluded, oamRows >> 1)
}

export function renderBulletBill(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, flipH: boolean,
  occluded?: BackgroundOccluder, oamRows = 7,
): void {
  renderTwoEnemyRows(ctx, x, (y + 8) & 0xff, palettes.sprite[3], bulletBillTiles, flipH, false, occluded, oamRows >> 1)
}

function renderTwoEnemyRows(
  ctx: TileCanvas, x: number, y: number, palette: number[], tiles: ArrayLike<number>,
  flipH: boolean, flipV: boolean, occluded?: BackgroundOccluder, rows = 3,
): void {
  for (let i = 0; i < tiles.length; i++) {
    if ((rows & (1 << (i >> 1))) === 0) continue
    const tileX = x + (i & 1) * 8
    const tileY = (y + (i >> 1) * 8) & 0xff
    if (enemyColumnVisible(tileX) && tileY < 240) {
      const tile = tiles[i ^ Number(flipH) ^ (flipV ? 2 : 0)]
      drawTile(ctx, tile, tileX, tileY, palette, flipH, flipV, occluded)
    }
  }
}

const bowserDisguiseGoombaTiles = new Uint8Array(4)
const bowserDisguiseSpinyTiles = new Uint8Array(4)
const bowserDisguiseLakituTiles = new Uint8Array(6)
const bowserDisguiseBlooberTiles = new Uint8Array(4)

const bowserDisguisePoses: Record<BowserDisguise, {
  tiles: ArrayLike<number>; bankOffset: number; palette: number; flipV?: true; mirrorRows?: number
}> = {
  [Goomba]: { tiles: bowserDisguiseGoombaTiles, bankOffset: 2, palette: 3, flipV: true },
  [GreenKoopa]: { tiles: koopaTiles.upsideDownShell, bankOffset: 0, palette: 1, mirrorRows: 0b11 },
  [BuzzyBeetle]: { tiles: buzzyUpsideDownShell, bankOffset: 1, palette: 3, mirrorRows: 0b11 },
  [Spiny]: { tiles: bowserDisguiseSpinyTiles, bankOffset: 0, palette: 2, flipV: true },
  [Lakitu]: { tiles: bowserDisguiseLakituTiles, bankOffset: 0, palette: 1, flipV: true, mirrorRows: 0b001 },
  [Bloober]: { tiles: bowserDisguiseBlooberTiles, bankOffset: 3, palette: 3, flipV: true, mirrorRows: 0b11 },
  [HammerBro]: { tiles: hammerBroTiles.defeated, bankOffset: 0, palette: 1, flipV: true },
}

export function bowserDisguiseBankY(y: number, identity: BowserDisguise): number {
  return y + bowserDisguisePoses[identity].bankOffset
}

export function renderBowserDisguise(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, identity: BowserDisguise, flipH: boolean, oamRows = 7,
  occluded?: BackgroundOccluder,
): void {
  if (y < -7) return
  const { tiles, palette, flipV, mirrorRows = 0 } = bowserDisguisePoses[identity]
  const bankY = bowserDisguiseBankY(y, identity)
  const firstRow = 3 - tiles.length / 2
  for (let i = 0; i < tiles.length; i++) {
    const row = i >> 1
    if ((oamRows & (1 << (firstRow + row))) === 0) continue
    const col = i & 1
    const tileX = x + col * 8
    const tileY = bankY + (firstRow + row) * 8
    if (!enemyColumnVisible(tileX) || tileY < 0 || tileY >= 240) continue
    const rowFlip = (mirrorRows & (1 << row)) !== 0 ? col === 1 : flipH
    drawTile(ctx, tiles[i ^ Number(flipH)], tileX, tileY, palettes.sprite[palette], rowFlip, flipV, occluded)
  }
}

const raisedLakituTiles = enemyGraphicsTable.subarray(0x90, 0x96)
const duckedLakituTiles = enemyGraphicsTable.subarray(0x96, 0x9c)

export function renderLakitu(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, ducked: boolean, flipH: boolean, flipV = false, oamRows = 7,
  occluded?: BackgroundOccluder,
): void {
  const tiles = ducked ? duckedLakituTiles : raisedLakituTiles
  for (let i = ducked ? 2 : 0; i < tiles.length; i++) {
    const col = i & 1
    const tileX = x + col * 8
    if (!enemyColumnVisible(tileX)) continue
    const row = i >> 1
    if ((oamRows & (1 << row)) === 0) continue
    const mirror = row === (flipV ? 0 : 2) || ducked ? col === 1 : flipH
    const tile = tiles[(flipV ? 2 - row : row) * 2 + (col ^ Number(flipH))]
    drawTile(ctx, tile, tileX, y + row * 8, palettes.sprite[1], mirror, flipV, occluded)
  }
}

const spinyEggTiles = [new Uint8Array(4), new Uint8Array(4)] as const
const spinyWalkTiles = [
  enemyGraphicsTable.subarray(0x26, 0x2a),
  enemyGraphicsTable.subarray(0x2c, 0x30),
] as const

export function renderSpiny(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes,
  egg: boolean, alternate: boolean, flipH: boolean, flipV = false, oamRows = 7,
  occluded?: BackgroundOccluder,
): void {
  const tiles = (egg ? spinyEggTiles : spinyWalkTiles)[Number(alternate)]
  for (let i = 0; i < tiles.length; i++) {
    const row = i >> 1
    if ((oamRows & (2 << row)) === 0) continue
    const col = i & 1
    const tileX = x + col * 8
    const tileY = y + row * 8
    if (!enemyColumnVisible(tileX) || tileY < 0 || tileY >= 240) continue
    const mirror = col === 1
    const tile = tiles[i ^ Number(!egg && flipH) ^ (flipV ? 2 : 0)]
    drawTile(ctx, tile, tileX, tileY, palettes.sprite[2],
      egg ? mirror : flipH, flipV || (egg && mirror), occluded)
  }
}

export function renderPodoboo(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, flipV = false, oamRows = 7,
  occluded?: BackgroundOccluder,
): void {
  for (let row = 0; row < 2; row++) {
    const tileY = y + row * 8
    if ((oamRows & (2 << row)) === 0 || tileY >= 240) continue
    const tile = ((row === 0) !== flipV) ? 0xd0 : 0xd7
    if (enemyColumnVisible(x)) drawTile(ctx, tile, x, tileY, palettes.sprite[2], false, flipV, occluded)
    if (enemyColumnVisible(x + 8)) drawTile(ctx, tile, x + 8, tileY, palettes.sprite[2], true, flipV, occluded)
  }
}

export function hammerTileYs(y: number, pose: number): readonly [number, number] {
  return (pose & 1) !== 0 ? [y + 4, y + 4] : [y, y + 8]
}

export function renderHammer(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, pose: number, tiles = 3,
  scanlines?: readonly [number, number],
): void {
  const horizontal = (pose & 1) !== 0
  const flip = (pose & 2) !== 0
  const [firstY, secondY] = hammerTileYs(y, pose)
  const first = hammerFirstTiles[pose]
  const second = hammerSecondTiles[pose]
  if ((tiles & 1) !== 0) drawAdmittedTile(ctx, first, x + (horizontal ? 0 : 4), firstY, palettes.sprite[3], scanlines?.[0], flip, flip)
  if ((tiles & 2) !== 0) drawAdmittedTile(ctx, second, x + (horizontal ? 8 : 4), secondY, palettes.sprite[3], scanlines?.[1], flip, flip)
}

export function bowserFlameTileX(x: number, segment: number): number | undefined {
  const tileX = x + segment * 8
  // DrawFlameLoop masks each tile using the packed offscreen bits.
  return tileX > 0 && tileX <= 0xff ? tileX : undefined
}

export function renderBowserFlameTile(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, segment: number, flipV = false, rows?: number,
): void {
  const tileX = bowserFlameTileX(x, segment)
  if (tileX !== undefined) drawAdmittedTile(ctx, 0x51 + segment, tileX, y, palettes.sprite[2], rows, false, flipV)
}

const castleRescueTiles: Record<CastleRescuePose, Uint8Array> = {
  retainer: enemyGraphicsTable.subarray(0xa2, 0xa8),
  princess: enemyGraphicsTable.subarray(0x9c, 0xa2),
}

export function renderCastleRescue(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, pose: CastleRescuePose, oamRows = 7,
  occluded?: BackgroundOccluder,
): void {
  const tiles = castleRescueTiles[pose]
  for (let i = 0; i < tiles.length; i++) {
    const row = i >> 1
    if ((oamRows & (1 << row)) === 0) continue
    const right = (i & 1) !== 0
    const tileX = x + (right ? 8 : 0)
    if (!enemyColumnVisible(tileX)) continue
    drawTile(ctx, tiles[i], tileX, y + row * 8, palettes.sprite[2], right && (pose === 'retainer' || i === 5), false, occluded)
  }
}

const jumpspringTiles = [new Uint8Array(3), new Uint8Array(2), new Uint8Array(1)] as const

export function composeVineTiles(x: number, y: number, height: number, linked: boolean, tip?: number, tail?: number, startY = y + height) {
  const first = linked && tip !== undefined && tip === tail ? 6 : 0
  return Array.from({ length: (linked ? 12 : 6) - first }, (_, offset) => {
    const index = first + offset
    const base = index < 6 ? tip : tail
    return {
      x: (x + ((index & 1) !== 0 ? 6 : 0)) & 0xff, y: (y + index * 8) & 0xff, index,
      oamOffset: base === undefined ? undefined : base + 4 * (index % 6),
    }
  }).filter(tile => ((startY - tile.y) & 0xff) < 0x64)
}

export function renderVineTile(
  ctx: TileCanvas, x: number, y: number, index: number, palettes: SpritePalettes, occluded: BackgroundOccluder, rows?: number,
): void {
  drawAdmittedTile(ctx, index === 0 ? 0xe0 : 0xe1, x, y, palettes.sprite[1], rows, (index & 1) !== 0, false, occluded)
}

export function renderJumpspring(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, frame: 0 | 1 | 2, oamRows = 7,
  occluded?: BackgroundOccluder,
): void {
  const rows = jumpspringTiles[frame]
  for (let row = 0; row < rows.length; row++) {
    if ((oamRows & (1 << row)) === 0) continue
    const tileY = y + row * 8
    if (enemyColumnVisible(x)) drawTile(ctx, rows[row], x, tileY, palettes.sprite[2], false, row !== 0, occluded)
    if (enemyColumnVisible(x + 8)) drawTile(ctx, rows[row], x + 8, tileY, palettes.sprite[2], true, row !== 0, occluded)
  }
}

export function renderDummyEnemy(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, pose: keyof typeof dummyEnemyTiles,
  swapColumns: boolean, swapLowerRows: boolean, oamRows: number, occluded?: BackgroundOccluder,
): void {
  const tiles = dummyEnemyTiles[pose]
  for (let row = 0; row < 3; row++) {
    if ((oamRows & (1 << row)) === 0) continue
    const sourceRow = row !== 0 && swapLowerRows ? 3 - row : row
    for (let column = 0; column < 2; column++) {
      const tileX = x + column * 8
      if (enemyColumnVisible(tileX)) {
        drawTile(ctx, tiles[2 * sourceRow + (column ^ Number(swapColumns))], tileX, y + row * 8,
          palettes.sprite[3], true, true, occluded)
      }
    }
  }
}

export function explosionTileY(y: number, index: number): number {
  return (y + ((index & 1) !== 0 ? 4 : -4)) & 0xff
}

export function renderExplosionTile(
  ctx: TileCanvas, x: number, y: number, frame: number, palettes: SpritePalettes, index: number, rows?: number,
): void {
  const right = (index & 2) !== 0
  // Rearmed fireworks can read the opcode and low operand of the next instruction.
  const tile = frame === 3 ? 0xbc : frame === 4 ? 0xec : 0x68 - frame
  drawAdmittedTile(ctx, tile, x + (right ? 4 : -4), explosionTileY(y, index), palettes.sprite[2],
    rows, right, (index & 1) !== 0)
}

export function renderExplosion(ctx: TileCanvas, x: number, y: number, frame: number, palettes: SpritePalettes): void {
  for (let index = 0; index < 4; index++) renderExplosionTile(ctx, x, y, frame, palettes, index)
}

/** Draws a 16x16 small-Mario pose (2x2 8x8 sprites) at (x, y), optionally horizontally flipped (facing left). */
export function renderMarioSprite(
  ctx: TileCanvas,
  x: number,
  y: number,
  palettes: SpritePalettes,
  pose: SmallPose,
  flipH = false,
  paletteIndex = 0,
  flipV = false,
  occluded?: BackgroundOccluder,
  rows = 3,
): void {
  const palette = palettes.sprite[paletteIndex]
  const tl = flipV ? pose[2] : pose[0]
  const tr = flipV ? pose[3] : pose[1]
  const bl = flipV ? pose[0] : pose[2]
  const br = flipV ? pose[1] : pose[3]
  // Flipping swaps which tile occupies the left/right slot (per DrawSpriteObject),
  // in addition to flipping each tile's own pixels.
  const topLeftTile = flipH ? tr : tl
  const topRightTile = flipH ? tl : tr
  const botLeftTile = flipH ? br : bl
  const botRightTile = flipH ? bl : br
  if ((rows & 1) !== 0) {
    drawTile(ctx, topLeftTile, x, y, palette, flipH, flipV, occluded)
    drawTile(ctx, topRightTile, x + 8, y, palette, flipH, flipV, occluded)
  }
  if ((rows & 2) !== 0) {
    drawTile(ctx, botLeftTile, x, y + 8, palette, flipH, flipV, occluded)
    drawTile(ctx, botRightTile, x + 8, y + 8, palette, flipH, flipV, occluded)
  }
}

export function renderSmallMario(
  ctx: TileCanvas,
  x: number,
  y: number,
  palettes: SpritePalettes,
  pose: PlayerPose,
  flipH = false,
  paletteIndex = 0,
  occluded?: BackgroundOccluder,
  throwingRows: 0 | 3 | 4 = 0,
): void {
  if (throwingRows !== 0) {
    renderPlayerRows(ctx, x, y - SMALL_PLAYER_SPRITE_Y_OFFSET, palettes.sprite[paletteIndex],
      [0xfc, 0xfc, 0xfc, 0xfc, ...MarioPoses[pose]], flipH, throwingRows, pose === 'standing' ? 1 : 0, occluded)
    return
  }
  renderPlayerRows(ctx, x, y, palettes.sprite[paletteIndex], MarioPoses[pose], flipH, 0, pose === 'standing' ? 1 : 0, occluded)
}

export function renderBigMario(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes,
  pose: PlayerPose | 'crouch' | 'intermediate', flipH: boolean, paletteIndex = 0, throwingRows: 0 | 3 | 4 = 0,
  occluded?: BackgroundOccluder,
): void {
  const tiles = pose === 'intermediate' ? intermediateMario : bigMarioPoses[pose]
  // ChkForPlayerAttrib flips the right tile of the bottom row for crouch and
  // intermediate poses, and of the bottom two rows for big standing.
  const mirrorBottomRows = pose === 'standing' ? 2 : pose === 'intermediate' || tiles === bigCrouchTiles ? 1 : 0
  renderPlayerRows(ctx, x, y, palettes.sprite[paletteIndex], tiles, flipH, throwingRows, mirrorBottomRows, occluded)
}

export function renderSwimmingMario(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, big: boolean, frame: number,
  kickColumn: 0 | 1 | undefined, flipH: boolean, paletteIndex: number, throwingRows: 0 | 3 | 4,
  occluded?: BackgroundOccluder,
): void {
  const tiles = (big ? bigSwimPoses : smallSwimPoses)[frame]
  renderPlayerRows(ctx, x, y, palettes.sprite[paletteIndex], tiles, flipH, throwingRows, 0, occluded,
    kickColumn ?? -1, big ? 0x31 : 0x46)
}

function renderPlayerRows(
  ctx: TileCanvas, x: number, y: number, palette: number[], tiles: ArrayLike<number>,
  flipH: boolean, throwingRows: 0 | 3 | 4, mirrorBottomRows: number, occluded?: BackgroundOccluder,
  kickColumn: -1 | 0 | 1 = -1, kickTile = 0,
): void {
  const lastRow = tiles.length / 2 - 1
  for (let row = 0; row <= lastRow; row++) {
    const throwing = row < throwingRows
    const rowTiles = throwing ? throwingMario : tiles
    for (let col = 0; col < 2; col++) {
      const sourceColumn = flipH ? 1 - col : col
      const baseTile = rowTiles[row * 2 + sourceColumn]
      const tile = row === lastRow && kickColumn === col && baseTile !== 0x48 ? kickTile : baseTile
      const flip = !throwing && row > lastRow - mirrorBottomRows ? col === 1 : flipH
      if (tile !== 0xfc) drawPlayerTile(ctx, tile, x + col * 8, y + row * 8, palette, flip, occluded)
    }
  }
}

/** Draws a 16x16 enemy pose (e.g. `GoombaPose`) at (x, y). Same tile-composition as `renderMarioSprite`. */
export function renderEnemySprite(
  ctx: TileCanvas,
  x: number,
  y: number,
  palettes: SpritePalettes,
  pose: SmallPose,
  paletteIndex: number,
  flipH = false,
  flipV = false,
  oamRows = 7,
  occluded?: BackgroundOccluder,
): void {
  renderMarioSprite(ctx, x, y, palettes, pose, flipH, paletteIndex, flipV, occluded, oamRows >> 1)
}

export function renderFlattenedGoomba(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, oamRows = 7, occluded?: BackgroundOccluder,
): void {
  if ((oamRows & 4) === 0) return
  drawTile(ctx, 0xef, x, y, palettes.sprite[3], false, true, occluded)
  drawTile(ctx, 0xef, x + 8, y, palettes.sprite[3], true, true, occluded)
}

export function composePlatformTiles(x: number, y: number, count: number, base?: number) {
  // The NES left-edge mask hides whole sprites, including one starting at x=0.
  return Array.from({ length: count }, (_, index) => ({
    x: x + 8 * index, y, oamOffset: base === undefined ? undefined : base + 4 * index,
  })).filter(tile => tile.x > 0 && tile.x < 256)
}

export function renderPlatformTile(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, cloud: boolean, rows?: number,
): void {
  drawTile(ctx, cloud ? 0x75 : 0x5b, x, y, palettes.sprite[2], false, false, undefined, rows)
}

const piranhaTiles = [new Uint8Array(3), new Uint8Array(3)] as const

export function renderPiranhaPlant(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes,
  frame: 0 | 1, occluded: BackgroundOccluder, flipV = false, oamRows = 7,
): void {
  const tiles = piranhaTiles[frame]
  for (let row = 0; row < tiles.length; row++) {
    if ((oamRows & (1 << row)) === 0) continue
    const tile = tiles[flipV && row > 0 ? 3 - row : row]
    if (enemyColumnVisible(x)) drawTile(ctx, tile, x, y + row * 8, palettes.sprite[1], false, flipV, occluded)
    if (enemyColumnVisible(x + 8)) drawTile(ctx, tile, x + 8, y + row * 8, palettes.sprite[1], true, flipV, occluded)
  }
}

export function renderKoopa(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, pose: KoopaPose, flipH: boolean, red = false, buzzy = false,
  oamRows = 7, occluded?: BackgroundOccluder,
): void {
  const tiles = buzzy ? buzzyTiles[pose] : koopaTiles[pose]
  const winged = pose === 'wing1' || pose === 'wing2'
  if (winged && y < -7) return
  const uprightShell = pose === 'shell' || pose === 'wakingShell'
  const shell = uprightShell || pose === 'upsideDownShell' || pose === 'wakingUpsideDownShell'
  const rowCount = tiles.length / 2
  for (let row = 0; row < rowCount; row++) {
    if ((oamRows & (1 << (3 - rowCount + row))) === 0) continue
    const tileY = y + row * 8
    if (winged && (tileY < 0 || tileY >= 240)) continue
    for (let col = 0; col < 2; col++) {
      const tile = tiles[row * 2 + (flipH ? 1 - col : col)]
      if (tile !== 0xfc) {
        const tileX = x + col * 8
        if (winged && !enemyColumnVisible(tileX)) continue
        if (buzzy && (tileX < 0 || tileX > 255)) continue
        drawTile(ctx, tile, tileX, tileY, palettes.sprite[buzzy ? 3 : red ? 2 : 1], shell ? col === 1 : flipH, uprightShell, occluded)
      }
    }
  }
}

function drawPlayerTile(
  ctx: TileCanvas, tile: number, x: number, y: number, palette: number[], flipH: boolean, occluded?: BackgroundOccluder,
): void {
  // PlayerOffscreenChk hides whole rows; any unmasked negative origin wraps below the canvas.
  if (y >= 0 && y < 0xf8) drawTile(ctx, tile, x & 0xff, y, palette, flipH, false, occluded)
}

export function renderMarioKilled(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, paletteIndex = 0, occluded?: BackgroundOccluder,
): void {
  const [tl, tr, bl, br] = smallKilledTiles
  const palette = palettes.sprite[paletteIndex]
  drawPlayerTile(ctx, tl, x, y, palette, false, occluded)
  drawPlayerTile(ctx, tr, x + 8, y, palette, true, occluded)
  drawPlayerTile(ctx, bl, x, y + 8, palette, false, occluded)
  drawPlayerTile(ctx, br, x + 8, y + 8, palette, true, occluded)
}

export function composeSpriteQuad(x: number, y: number, base?: number) {
  return [0, 1, 2, 3].map(index => ({
    index,
    x: x + (index & 1) * 8,
    y: (y + (index >> 1) * 8) & 0xff,
    oamOffset: base === undefined ? undefined : base + 4 * index,
  })).filter(tile => enemyColumnVisible(tile.x))
}

const jumpingCoinPairTiles = Uint8Array.of(0xf7, 0xfb)
const mushroomTiles = Uint8Array.of(0x76, 0x77, 0x78, 0x79)
const fireFlowerTiles = Uint8Array.of(0xd6, 0xd6, 0xd9, 0xd9)
const powerUpStarTiles = Uint8Array.of(0x8d, 0x8d, 0xe4, 0xe4)

export function renderBlockBounce(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, used: boolean, ground: boolean, scanlines?: Uint8Array,
): void {
  const palette = palettes.sprite[used && !ground ? 1 : 3]
  for (let index = 0; index < 4; index++) {
    const tx = x + (index & 1) * 8
    if (!enemyColumnVisible(tx)) continue
    const ty = (y + (index >> 1) * 8) & 0xff
    const bottom = index >= 2
    drawAdmittedTile(ctx, used ? 0x87 : ground && !bottom ? 0x85 : 0x86, tx, ty,
      palette, scanlines?.[index], used && (index & 1) !== 0, used && bottom)
  }
}

export function renderJumpingCoin(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, spinFrame?: number,
  scanlines?: readonly [number, number],
): void {
  const palette = palettes.sprite[2]
  if (spinFrame === undefined) {
    drawScorePair(ctx, jumpingCoinPairTiles, x, y, palette, scanlines)
  } else {
    const tile = 0x60 + spinFrame
    drawAdmittedTile(ctx, tile, x, y, palette, scanlines?.[0])
    drawAdmittedTile(ctx, tile, x, y + 8, palette, scanlines?.[1], false, true)
  }
}

export function composePowerUpTiles(x: number, y: number, base?: number) {
  // SprObjectOffscrChk hides both rows at logical Y <= -8, before the draw's +8 offset.
  return y <= 0 || y >= 240 ? [] : composeSpriteQuad(x, y, base).filter(tile => tile.y < 240)
}

export function powerUpOverwritesOam(x: number, y: number, base: number, address: number): boolean {
  const offset = address - base
  if (offset < 0 || offset >= 24) return false
  // DrawPowerUp writes two pairs; SprObjectOffscrChk can hide entries in the third.
  return offset < 16 || y <= 0 || y >= 240 || !enemyColumnVisible(x + ((offset & 4) !== 0 ? 8 : 0))
}

function drawPowerUp(
  ctx: TileCanvas, x: number, y: number, tiles: SmallPose, topPalette: number[], bottomPalette: number[],
  flipRight: boolean, occluded?: BackgroundOccluder, oamRows = 3, scanlines?: Uint8Array,
): void {
  if (y <= 0 || y >= 240) return
  for (let index = 0; index < 4; index++) {
    const row = index >> 1
    if ((oamRows & (1 << row)) === 0) continue
    const tx = x + (index & 1) * 8
    const ty = (y + row * 8) & 0xff
    if (!enemyColumnVisible(tx) || ty >= 240) continue
    drawTile(ctx, tiles[index], tx, ty, row === 0 ? topPalette : bottomPalette,
      flipRight && (index & 1) !== 0, false, occluded, scanlines?.[index])
  }
}

export function renderMushroom(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes,
  extraLife: boolean,
  occluded?: BackgroundOccluder, oamRows?: number, scanlines?: Uint8Array,
): void {
  const palette = palettes.sprite[extraLife ? 1 : 2]
  drawPowerUp(ctx, x, y, mushroomTiles, palette, palette, false, occluded, oamRows, scanlines)
}

export function renderFireFlower(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, petalPalette: number,
  occluded?: BackgroundOccluder, oamRows?: number, scanlines?: Uint8Array,
): void {
  drawPowerUp(ctx, x, y, fireFlowerTiles, palettes.sprite[petalPalette], palettes.sprite[1], true, occluded, oamRows, scanlines)
}

export function renderPowerUpStar(
  ctx: TileCanvas, x: number, y: number, palettes: SpritePalettes, paletteIndex: number,
  occluded?: BackgroundOccluder, oamRows?: number, scanlines?: Uint8Array,
): void {
  const palette = palettes.sprite[paletteIndex]
  drawPowerUp(ctx, x, y, powerUpStarTiles, palette, palette, true, occluded, oamRows, scanlines)
}

function drawAdmittedTile(
  ctx: TileCanvas, tile: number, x: number, y: number, palette: number[], rows = 0xff, flipH = false, flipV = false,
  occluded?: BackgroundOccluder,
): void {
  const origin = y & 0xff
  if (origin >= 240) return
  drawTile(ctx, tile, x & 0xff, origin, palette, flipH, flipV, occluded, rows)
}

function drawScorePair(
  ctx: TileCanvas, tiles: ArrayLike<number>, x: number, y: number, palette: number[],
  scanlines?: readonly [number, number],
): void {
  drawAdmittedTile(ctx, tiles[0], x, y, palette, scanlines?.[0])
  drawAdmittedTile(ctx, tiles[1], x + 8, y, palette, scanlines?.[1])
}

export function renderScorePopup(
  ctx: TileCanvas, popup: ScorePopupSprite, palettes: SpritePalettes, scanlines?: readonly [number, number],
): void {
  drawScorePair(ctx, scorePopupTiles[popup.scoreCode - 1], popup.x, popup.y, palettes.sprite[2], scanlines)
}

export function loadSpriteRendererData(prgRom: Uint8Array): void {
  scorePopupTable.set(prgRom.subarray(0x04a1, 0x04b7))
  hammerTileTable.set(prgRom.subarray(0x64d0, 0x64d8))
  enemyGraphicsTable.set(prgRom.subarray(0x673e, 0x6841))
  playerGraphicsTable.set(prgRom.subarray(0x6e17, 0x6ee7))

  // Derived poses composed from EnemyGraphicsTable slices.
  for (let frame = 0; frame < 2; frame++) {
    const base = 0x32 + frame * 6
    spinyEggTiles[frame].set([
      enemyGraphicsTable[base + 1], enemyGraphicsTable[base],
      enemyGraphicsTable[base + 3], enemyGraphicsTable[base + 2],
    ])
  }
  blooberCompactTiles.set([enemyGraphicsTable[0x3e], enemyGraphicsTable[0x40]])
  blooberExtendedTiles.set([enemyGraphicsTable[0x42], enemyGraphicsTable[0x44], enemyGraphicsTable[0x46]])
  piranhaTiles[0].set([enemyGraphicsTable[0xc0], enemyGraphicsTable[0xc2], enemyGraphicsTable[0xc4]])
  piranhaTiles[1].set([enemyGraphicsTable[0xc6], enemyGraphicsTable[0xc8], enemyGraphicsTable[0xca]])
  jumpspringTiles[0].set([enemyGraphicsTable[0xf0], enemyGraphicsTable[0xf2], enemyGraphicsTable[0xf4]])
  jumpspringTiles[1].set([enemyGraphicsTable[0xf6], enemyGraphicsTable[0xf8]])
  jumpspringTiles[2].set([enemyGraphicsTable[0xfc]])

  const hb = hammerBroTiles.walk1
  hammerBroDefeatedTiles.set([hb[4], hb[5], hb[2], hb[3], hb[0], hb[1]])

  dummyEnemyTiles.base.set([
    enemyGraphicsTable[0xff], enemyGraphicsTable[0x102], enemyGraphicsTable[0x00],
    buzzyTiles.walk1[0], buzzyTiles.walk1[1], buzzyTiles.walk1[2],
  ])
  dummyEnemyTiles.alternate.set([
    buzzyTiles.walk1[3], enemyGraphicsTable[0x06], enemyGraphicsTable[0x07],
    buzzyTiles.walk2[0], buzzyTiles.walk2[1], buzzyTiles.walk2[2],
  ])

  bowserDisguiseGoombaTiles.set([GoombaPose[2], GoombaPose[3], GoombaPose[0], GoombaPose[1]])
  const sp = spinyWalkTiles[0]
  bowserDisguiseSpinyTiles.set([sp[2], sp[3], sp[0], sp[1]])
  bowserDisguiseLakituTiles.set([
    raisedLakituTiles[4], raisedLakituTiles[5], raisedLakituTiles[2],
    raisedLakituTiles[3], raisedLakituTiles[0], raisedLakituTiles[1],
  ])
  bowserDisguiseBlooberTiles.set([
    blooberCompactTiles[1], blooberCompactTiles[1], blooberCompactTiles[0], blooberCompactTiles[0],
  ])
}

