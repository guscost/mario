/**
 * Browser input and parameter-clamping utilities: maps keyboard and numpad
 * `KeyboardEvent.code` strings to P1/P2 NES joypad bitmasks and clamps UI
 * numeric inputs safely.
 */
import {
  A_Button,
  B_Button,
  Down_Dir,
  Left_Dir,
  Right_Dir,
  Select_Button,
  Start_Button,
  Up_Dir,
} from './constants/gameConstants'

export const PAL_FRAME_RATE = 50.007
export const DEFAULT_PRNG_SEED_HEX = 'a5000000000000'

export const KEY_BUTTONS: ReadonlyMap<string, number> = new Map([
  ['ArrowLeft', Left_Dir],
  ['ArrowRight', Right_Dir],
  ['ShiftLeft', B_Button],
  ['ShiftRight', B_Button],
  ['ArrowDown', Down_Dir],
  ['ArrowUp', Up_Dir],
  ['KeyX', B_Button],
  ['Space', A_Button],
  ['KeyZ', A_Button],
  ['Enter', Start_Button],
  ['KeyC', Select_Button],
])

export const NUMPAD_BUTTONS: ReadonlyMap<string, number> = new Map([
  ['Numpad4', Left_Dir],
  ['Numpad6', Right_Dir],
  ['Numpad8', Up_Dir],
  ['Numpad5', Down_Dir],
  ['Numpad1', B_Button],
  ['Numpad2', A_Button],
  ['Numpad0', Start_Button],
  ['NumpadDecimal', Select_Button],
])

export interface JoypadKeyMapping {
  player: 1 | 2
  button: number
}

export function mapKeyCodeToJoypad(code: string): JoypadKeyMapping | undefined {
  const p2Button = NUMPAD_BUTTONS.get(code)
  if (p2Button !== undefined) return { player: 2, button: p2Button }
  const p1Button = KEY_BUTTONS.get(code)
  if (p1Button !== undefined) return { player: 1, button: p1Button }
  return undefined
}

export function isFormControlTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  return (typeof HTMLInputElement !== 'undefined' && target instanceof HTMLInputElement)
    || (typeof HTMLSelectElement !== 'undefined' && target instanceof HTMLSelectElement)
    || (typeof HTMLTextAreaElement !== 'undefined' && target instanceof HTMLTextAreaElement)
}

export function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, parsed))
}

export function clampFloat(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback
  const parsed = Number.parseFloat(raw)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, parsed))
}
