/**
 * World/level numbers, boot offsets, controller buttons, operating modes
 * Auto-extracted from SMBDIS_ASM.txt.
 */

export const World1 = 0
export const World2 = 1
export const World3 = 2
export const World4 = 3
export const World5 = 4
export const World6 = 5
export const World7 = 6
export const World8 = 7
export const MinusWorld = 0x23
export const WarpZoneDestinations = {
  4: [World4, World3, World2],
  5: [undefined, World5, undefined],
  6: [World8, World7, World6],
} as const
export type WarpZoneGroup = keyof typeof WarpZoneDestinations
export const Level1 = 0
export const Level2 = 1
export const Level3 = 2
export const Level4 = 3
export const Hidden1UpCoinAmts = new Uint8Array(8)
export const HalfwayPageNybbles = new Uint8Array(16)
let minusWorldHalfwayPageNybbles = 0

export function getHalfwayPage(world: number, level: number): number {
  const pages = world === MinusWorld ? minusWorldHalfwayPageNybbles : HalfwayPageNybbles[world * 2 + ((level & 2) >> 1)]
  return (pages >> ((level & 1) === 0 ? 4 : 0)) & 0x0f
}

export function loadGameConstantsData(prgRom: Uint8Array): void {
  Hidden1UpCoinAmts.set(prgRom.subarray(0x32c2, 0x32ca))
  const halfwayTableStart = 0x11bd
  HalfwayPageNybbles.set(prgRom.subarray(halfwayTableStart, halfwayTableStart + HalfwayPageNybbles.length))
  minusWorldHalfwayPageNybbles = prgRom[halfwayTableStart + MinusWorld * 2]
}
export const WarmBootOffset = (0x07D6 & 0xFF)
export const ColdBootOffset = (0x07FE & 0xFF)
export const A_Button = 0x80
export const B_Button = 0x40
export const Select_Button = 0x20
export const Start_Button = 0x10
export const Up_Dir = 0x08
export const Down_Dir = 0x04
export const Left_Dir = 0x02
export const Right_Dir = 0x01
export const OnePlayerGame = 0
export const TwoPlayerGame = 1
export type PlayerCount = typeof OnePlayerGame | typeof TwoPlayerGame
export type PlayerName = 'MARIO' | 'LUIGI'
export const TitleScreenModeValue = 0
export const GameModeValue = 1
export const VictoryModeValue = 2
export const GameOverModeValue = 3
