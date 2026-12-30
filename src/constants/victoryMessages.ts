/**
 * Victory message VRAM buffers, populated at startup from PRG-ROM (`$8d54-$8e03`).
 */

export const MarioThanksMessage = new Uint8Array(20)
export const MushroomRetainerSaved = new Uint8Array(44)
export const PrincessSaved1 = new Uint8Array(23)
export const PrincessSaved2 = new Uint8Array(31)
export const WorldSelectMessage1 = new Uint8Array(17)
export const WorldSelectMessage2 = new Uint8Array(21)

export function loadVictoryMessages(prgRom: Uint8Array): void {
  MarioThanksMessage.set(prgRom.subarray(0x0d54, 0x0d68))
  MushroomRetainerSaved.set(prgRom.subarray(0x0d7c, 0x0da8))
  PrincessSaved1.set(prgRom.subarray(0x0da8, 0x0dbf))
  PrincessSaved2.set(prgRom.subarray(0x0dbf, 0x0dde))
  WorldSelectMessage1.set(prgRom.subarray(0x0dde, 0x0def))
  WorldSelectMessage2.set(prgRom.subarray(0x0def, 0x0e04))
}
