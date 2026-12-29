/**
 * Attract-mode demo script (docs/SMBDIS_ASM.txt `DemoActionData` /
 * `DemoTimingData` / `DemoEngine`): a fixed sequence of controller bytes,
 * each held for a fixed number of frames, fed into the game engine while
 * the title screen's demo timer has expired.
 */

export const DemoActionData = new Uint8Array(21)
export const DemoTimingData = new Uint8Array(22)

export function loadDemoScriptData(prgRom: Uint8Array): void {
  DemoActionData.set(prgRom.subarray(0x0340, 0x0355))
  DemoTimingData.set(prgRom.subarray(0x0355, 0x036b))
}

export class DemoEngine {
  private action = 0
  private actionTimer = 0

  /** DemoEngine: advance one frame; returns the controller byte, or undefined when the demo is over. */
  step(): number | undefined {
    if (this.actionTimer !== 0) {
      this.actionTimer--
      return DemoActionData[this.action - 1]
    }
    this.action++
    this.actionTimer = DemoTimingData[this.action - 1]
    if (this.actionTimer === 0) return undefined
    this.actionTimer--
    return DemoActionData[this.action - 1]
  }

  get finished(): boolean {
    return this.action >= DemoActionData.length
  }
}
