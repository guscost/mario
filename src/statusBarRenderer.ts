/**
 * Status bar (top HUD) rendering: ports the static text layout from `GameText`'s
 * `TopStatusBarLine` / `WriteBottomStatusLine` / `PrintStatusBarNumbers` (see
 * docs/SMBDIS_ASM.txt ~line 1678-1740, ~2585-2635), using nametable tile
 * coordinates computed from the original's PPU addresses ($2000 + offset ->
 * tileX = offset & 31, tileY = offset >> 5).
 *
 * Scope/simplifications for this slice:
 * - Draws the fixed HUD with live score, coins, and time; blanks the timer on intermission screens.
 * - The attribute-table writes that clear the status bar to palette 2 (and the
 *   one-tile override for the coin icon's quadrant) are approximated by simply
 *   forcing palette 2 across nametable tile rows 0-3 for all columns, rather
 *   than replaying the exact VRAM-buffer attribute byte writes (see
 *   memory/IMPLEMENT.md Risks). The coin icon's palette 3 quadrant is then
 *   restored with the equivalent attribute-quadrant write.
 * - `colOffset` repositions the whole HUD by that many tile columns. This is how
 *   the status bar stays screen-fixed while the world nametable scrolls
 *   underneath it (see index.ts): the caller passes the current camera's
 *   scroll-tile position each frame so the HUD is always redrawn at the
 *   currently-visible screen columns, approximating the real hardware's
 *   split-scroll trick (status bar rows aren't affected by the PPU's main
 *   horizontal scroll register) without actually implementing split-scroll.
 */
import { Nametable } from './nametableModel'
import { BG_TILE_BANK_OFFSET } from './chrDecoder'
import { DASH_TILE, gameTextTile, SPACE_TILE } from './gameText'
import { TitleScreenData } from './constants/chrBytes'

const COIN_ICON_TILE = 0x2e
const COIN_X_TILE = 0x29
const STATUS_BAR_PALETTE = 2

function offsetToTileXY(offset: number, colOffset: number): { tileX: number; tileY: number } {
  return { tileX: (offset & 31) + colOffset, tileY: offset >> 5 }
}

function writeText(nametable: Nametable, offset: number, text: string, colOffset: number): void {
  const { tileX, tileY } = offsetToTileXY(offset, colOffset)
  for (let i = 0; i < text.length; i++) {
    nametable.setTile(tileX + i, tileY, BG_TILE_BANK_OFFSET + gameTextTile(text[i]))
  }
}

function writeTile(nametable: Nametable, offset: number, tile: number, colOffset: number): void {
  const { tileX, tileY } = offsetToTileXY(offset, colOffset)
  nametable.setTile(tileX, tileY, BG_TILE_BANK_OFFSET + tile)
}

function writeDigits(
  nametable: Nametable, offset: number, value: number, digitCount: number, colOffset: number, suppressLeadingZero = false,
): void {
  const digits = value.toString().padStart(digitCount, '0').slice(-digitCount)
  writeText(nametable, offset, suppressLeadingZero ? digits.replace(/^0/, ' ') : digits, colOffset)
}

export interface StatusBarValues {
  worldNumber: number // 0-based
  levelNumber: number // 0-based
  score: number
  coins: number
  time: number | undefined
  playerName?: 'MARIO' | 'LUIGI'
}

export function renderStatusBar(nametable: Nametable, values: StatusBarValues, colOffset = 0): void {
  // Force palette 2 across the status bar's tile rows (see simplification note above).
  for (let tileY = 0; tileY < 4; tileY++) {
    for (let tileX = 0; tileX < 32; tileX++) {
      nametable.setPalette(tileX + colOffset, tileY, STATUS_BAR_PALETTE)
    }
  }

  writeText(nametable, 0x43, values.playerName ?? 'MARIO', colOffset)
  writeText(nametable, 0x52, 'WORLD  TIME', colOffset)

  // The six stored digits count tens of points; TopStatusBarLine supplies the ones digit.
  writeDigits(nametable, 0x62, Math.floor(values.score / 10), 6, colOffset, true)
  writeTile(nametable, 0x68, 0, colOffset)
  writeTile(nametable, 0x6b, COIN_ICON_TILE, colOffset)
  writeTile(nametable, 0x6c, COIN_X_TILE, colOffset)
  writeDigits(nametable, 0x6d, values.coins, 2, colOffset)

  // TopStatusBarLine's $23c2=$ea record selects palette 3 only for the
  // bottom-right quadrant (tile columns 10-11, rows 2-3). That colors the coin
  // icon at $206b gold while the following cross and digits remain white.
  {
    const { tileX, tileY } = offsetToTileXY(0x6b, colOffset)
    nametable.setPalette(tileX, tileY, 3)
  }

  writeDigits(nametable, 0x73, values.worldNumber + 1, 1, colOffset)
  writeTile(nametable, 0x74, DASH_TILE, colOffset)
  writeDigits(nametable, 0x75, values.levelNumber + 1, 1, colOffset)

  if (values.time === undefined) {
    writeText(nametable, 0x7a, '   ', colOffset)
  } else {
    writeDigits(nametable, 0x7a, values.time, 3, colOffset)
  }
}

export function renderLifeScreen(
  nametable: Nametable, lives: number, timeUp = false, levelNumber = 0, worldNumber = 0,
  twoPlayerName?: 'MARIO' | 'LUIGI',
): void {
  nametable.tiles.fill(BG_TILE_BANK_OFFSET + SPACE_TILE)
  nametable.attribute.fill(0xaa)
  if (timeUp) {
    if (twoPlayerName) writeText(nametable, 0x1cd, twoPlayerName, 0)
    writeText(nametable, 0x20c, 'TIME UP', 0)
  } else if (lives === 0) {
    if (twoPlayerName) writeText(nametable, 0x1cd, twoPlayerName, 0)
    writeText(nametable, 0x20b, 'GAME OVER', 0)
    writeText(nametable, 0x249, 'PRESS ENTER', 0)
  } else {
    writeText(nametable, 0x14b, 'WORLD', 0)
    writeDigits(nametable, 0x151, worldNumber + 1, 1, 0)
    writeTile(nametable, 0x152, DASH_TILE, 0)
    writeDigits(nametable, 0x153, levelNumber + 1, 1, 0)
    writeTile(nametable, 0x1cf, COIN_X_TILE, 0)
    if (lives >= 10 && lives < 20) {
      writeTile(nametable, 0x1d1, 0x9f, 0)
      writeDigits(nametable, 0x1d2, lives - 10, 1, 0)
    } else {
      writeDigits(nametable, lives < 10 ? 0x1d2 : 0x1d1, lives, lives < 10 ? 1 : 2, 0)
    }
  }
}

const MUSHROOM_ICON_TILE = 0xce

/**
 * Title screen (docs/SMBDIS_ASM.txt `DrawTitleScreen` / `ClearBuffersDrawIcon`
 * / `WriteTopScore`): overlays the baked-in `TitleScreenData` VRAM buffer
 * (logo, "1/2 PLAYER GAME", "TOP -", and attribute overrides) onto World 1-1's
 * starting nametable (or a cleared nametable when none is supplied); writes
 * the mushroom icon at $2249 (1-player) or $2289 (2-player) with $2269 blank,
 * per `MushroomIconData`; and writes the top score at $22f0 with its leading
 * zero suppressed.
 */
export function renderTitleScreen(
  nametable: Nametable, numberOfPlayers: number, topScore: number, background?: Nametable,
): void {
  if (background && background !== nametable) {
    for (let tileY = 0; tileY < nametable.heightTiles; tileY++) {
      for (let tileX = 0; tileX < nametable.widthTiles; tileX++) {
        nametable.setTile(tileX, tileY, background.getTile(tileX, tileY))
      }
    }
    for (let tileY = 0; tileY < nametable.heightTiles; tileY += 2) {
      for (let tileX = 0; tileX < nametable.widthTiles; tileX += 2) {
        nametable.setPalette(tileX, tileY, background.getPalette(tileX, tileY))
      }
    }
  } else if (!background) {
    nametable.tiles.fill(BG_TILE_BANK_OFFSET + SPACE_TILE)
    nametable.attribute.fill(0xaa)
  }
  nametable.applyVramUpdates(TitleScreenData)
  writeTile(nametable, 0x249, numberOfPlayers === 0 ? MUSHROOM_ICON_TILE : SPACE_TILE, 0)
  writeTile(nametable, 0x269, SPACE_TILE, 0)
  writeTile(nametable, 0x289, numberOfPlayers === 0 ? SPACE_TILE : MUSHROOM_ICON_TILE, 0)
  writeDigits(nametable, 0x2f0, Math.floor(topScore / 10), 6, 0, true)
}

export function renderWorldSelect(nametable: Nametable, worldNumber: number): void {
  nametable.tiles.fill(BG_TILE_BANK_OFFSET + SPACE_TILE)
  nametable.attribute.fill(0xaa)
  writeText(nametable, 0x148, 'WORLD SELECTION', 0)
  writeText(nametable, 0x1ad, `WORLD ${worldNumber + 1}`, 0)
  writeText(nametable, 0x227, 'X TO CHANGE WORLD', 0)
  writeText(nametable, 0x268, 'ENTER TO START', 0)
}
