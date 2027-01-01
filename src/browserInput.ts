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

export interface Point2D {
  x: number
  y: number
}

const TOUCH_BUTTONS: ReadonlyMap<string, number> = new Map([
  ['up', Up_Dir],
  ['down', Down_Dir],
  ['left', Left_Dir],
  ['right', Right_Dir],
  ['a', A_Button],
  ['b', B_Button],
  ['start', Start_Button],
  ['select', Select_Button],
])

export function mapKeyCodeToJoypad(code: string): JoypadKeyMapping | undefined {
  const p2Button = NUMPAD_BUTTONS.get(code)
  if (p2Button !== undefined) return { player: 2, button: p2Button }
  const p1Button = KEY_BUTTONS.get(code)
  if (p1Button !== undefined) return { player: 1, button: p1Button }
  return undefined
}

export function mapTouchButtonName(name: string | undefined): number | undefined {
  if (!name) return undefined
  return TOUCH_BUTTONS.get(name)
}

/**
 * Resolves a touch offset `(dx, dy)` relative to the D-pad center into NES
 * directional bits, using a center deadzone and 30-degree diagonal threshold
 * so horizontal movement doesn't trigger accidental crouches.
 */
export function resolveDpadTouch(dx: number, dy: number, deadzoneRadius = 10): number {
  const dist = Math.hypot(dx, dy)
  if (dist < deadzoneRadius) return 0
  const ax = Math.abs(dx)
  const ay = Math.abs(dy)
  const diagonalRatio = 0.58
  const diagonalMinDist = deadzoneRadius * 2
  let mask = 0
  if (ax >= ay) {
    mask |= dx < 0 ? Left_Dir : Right_Dir
    if (dist >= diagonalMinDist && ay > ax * diagonalRatio) {
      mask |= dy < 0 ? Up_Dir : Down_Dir
    }
  } else {
    mask |= dy < 0 ? Up_Dir : Down_Dir
    if (dist >= diagonalMinDist && ax > ay * diagonalRatio) {
      mask |= dx < 0 ? Left_Dir : Right_Dir
    }
  }
  return mask
}

/**
 * Resolves a touch point on the B/A cluster into `B_Button`, `A_Button`, or
 * `B_Button | A_Button` when bridging the seam between B and A with one thumb.
 */
export function resolveActionClusterTouch(point: Point2D, bCenter: Point2D, aCenter: Point2D): number {
  const centerDist = Math.hypot(aCenter.x - bCenter.x, aCenter.y - bCenter.y)
  if (centerDist <= 0) return 0
  const distB = Math.hypot(point.x - bCenter.x, point.y - bCenter.y)
  const distA = Math.hypot(point.x - aCenter.x, point.y - aCenter.y)
  if (Math.min(distB, distA) > centerDist * 1.25) return 0
  if (Math.abs(distB - distA) <= centerDist * 0.25 && Math.min(distB, distA) <= centerDist * 0.75) {
    return B_Button | A_Button
  }
  return distB <= distA ? B_Button : A_Button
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

export function isIosTouchDevice(): boolean {
  if (typeof navigator === 'undefined') return false
  return /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

/**
 * Mounts an invisible `<label><input type="checkbox" switch></label>` overlay
 * inside an interactive element so taps on iOS 17.4+ Safari forward a native
 * `isTrusted === true` activation to WebKit's switch control and fire the
 * iPhone Taptic Engine.
 */
export function attachIosSwitchHapticOverlay(element: HTMLElement | null | undefined): void {
  if (!element || typeof document === 'undefined' || !isIosTouchDevice()) return
  if (element.querySelector(':scope > [data-ios-haptic]')) return
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.setAttribute('switch', '')
  if (!('switch' in input)) return
  input.tabIndex = -1
  input.addEventListener('click', event => event.stopPropagation())

  const label = document.createElement('label')
  label.setAttribute('data-ios-haptic', '')
  label.setAttribute('aria-hidden', 'true')
  label.className = 'ios-haptic-overlay'
  label.appendChild(input)
  element.appendChild(label)
}
