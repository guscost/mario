/**
 * Text tile encoding and Warp Zone banner VRAM updates (`WriteWarpZone` in
 * `docs/SMBDIS_ASM.txt`).
 */
import { WarpZoneDestinations, type WarpZoneGroup } from './constants/gameConstants'
import type { Nametable } from './nametableModel'

export const SPACE_TILE = 0x24
export const DASH_TILE = 0x28

export function gameTextTile(ch: string): number {
  if (ch === '-') return DASH_TILE
  if (ch === '!') return 0x2b
  if (ch >= '0' && ch <= '9') return ch.charCodeAt(0) - '0'.charCodeAt(0)
  if (ch >= 'A' && ch <= 'Z') return 0x0a + (ch.charCodeAt(0) - 'A'.charCodeAt(0))
  return SPACE_TILE
}

const welcome = 'WELCOME TO WARP ZONE!'
export function writeWarpZone(nametable: Nametable, group: WarpZoneGroup): void {
  nametable.applyVramUpdates(Uint8Array.of(
    0x25, 0x84, welcome.length, ...Array.from(welcome, gameTextTile),
    ...WarpZoneDestinations[group].flatMap((world, pipe) => [0x26, 0x25 + pipe * 8, 1, world === undefined ? SPACE_TILE : world + 1]),
    0x27, 0xd9, 0x46, 0xaa,
    0x27, 0xe1, 0x45, 0xaa,
    0,
  ))
}
