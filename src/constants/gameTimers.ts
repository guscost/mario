/**
 * Game timer initialization data and flagpole scoring tables, populated at
 * startup from PRG-ROM ($912d, $b84b-$b854).
 */

export const NTSC_FRAME_RATE = 60.0988
export const INTERVAL_TIMER_RELOAD = 0x14

export const GameTimerData = new Uint8Array(4)
export const FlagpoleScoreMods = new Uint8Array(5)
export const FlagpoleScoreDigits = new Uint8Array(5)

export function loadGameTimerData(prgRom: Uint8Array): void {
  GameTimerData.set(prgRom.subarray(0x112d, 0x1131))
  FlagpoleScoreMods.set(prgRom.subarray(0x384b, 0x3850))
  FlagpoleScoreDigits.set(prgRom.subarray(0x3850, 0x3855))
}

