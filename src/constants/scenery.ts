/**
 * Background/foreground scenery tile-selection tables, populated at startup
 * from PRG-ROM ($92f7-$93d7: BSceneDataOffsets, BackSceneryData,
 * BackSceneryMetatiles, FSceneDataOffsets, ForeSceneryData).
 */

export const BSceneDataOffsets = new Uint8Array(3)
export const BackSceneryData = new Uint8Array(144)
export const BackSceneryMetatiles = new Uint8Array(36)
export const FSceneDataOffsets = new Uint8Array(3)
export const ForeSceneryData = new Uint8Array(39)

export function loadSceneryData(prgRom: Uint8Array): void {
  BSceneDataOffsets.set(prgRom.subarray(0x12f7, 0x12fa))
  BackSceneryData.set(prgRom.subarray(0x12fa, 0x138a))
  BackSceneryMetatiles.set(prgRom.subarray(0x138a, 0x13ae))
  FSceneDataOffsets.set(prgRom.subarray(0x13ae, 0x13b1))
  ForeSceneryData.set(prgRom.subarray(0x13b1, 0x13d8))
}
