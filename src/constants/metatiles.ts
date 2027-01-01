/**
 * Named metatile byte IDs from `docs/SMBDIS_ASM.txt` (`Palette0_MTiles`..`Palette3_MTiles`).
 *
 * Bits 7-6 encode the background palette group (0..3) and bits 5-0 encode the
 * metatile index within that group's table.
 */

// Palette 0 ($00-$3f)
export const VINE_ENTRY_FILL_METATILE = 0x08
export const WATER_BLANK_METATILE = 0x0a
export const WARP_PIPE_TOP_LEFT = 0x10
export const WARP_PIPE_TOP_RIGHT = 0x11
export const SIDE_PIPE_TOP_METATILE = 0x1c
export const SIDE_PIPE_BOTTOM_METATILE = 0x1f
export const STRUCK_BLOCK_METATILE = 0x23
export const FLAGPOLE_BALL_METATILE = 0x24
export const FLAGPOLE_SHAFT_METATILE = 0x25
export const VINE_METATILE = 0x26

// Palette 1 ($40-$7f)
export const BRICK_WITH_LINE_METATILE = 0x51
export const BRICK_WITHOUT_LINE_METATILE = 0x52
export const GROUND_BRICK_MUSHROOM = 0x55
export const GROUND_BRICK_VINE = 0x56
export const GROUND_BRICK_STAR = 0x57
export const GROUND_BRICK_COINS = 0x58
export const GROUND_BRICK_1UP = 0x59
export const ALT_BRICK_MUSHROOM = 0x5a
export const ALT_BRICK_VINE = 0x5b
export const ALT_BRICK_STAR = 0x5c
export const ALT_BRICK_COINS = 0x5d
export const ALT_BRICK_1UP = 0x5e
export const HIDDEN_COIN_METATILE = 0x5f
export const HIDDEN_1UP_METATILE = 0x60
export const JUMPSPRING_TOP = 0x67
export const JUMPSPRING_BOTTOM = 0x68
export const WATER_PIPE_TOP_METATILE = 0x6b
export const WATER_PIPE_BOTTOM_METATILE = 0x6c

// Palette 3 ($c0-$ff)
export const QUESTION_COIN_METATILE = 0xc0
export const QUESTION_MUSHROOM_METATILE = 0xc1
export const COIN_METATILE = 0xc2
export const UNDERGROUND_COIN_METATILE = 0xc3
export const USED_BLOCK_METATILE = 0xc4
export const AXE_METATILE = 0xc5
