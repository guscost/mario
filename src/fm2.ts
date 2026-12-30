/**
 * FCEUX `.fm2` movie parser: decodes text and binary FM2 input logs, header
 * metadata, FourScore and Zapper port configurations, and P1/P2 joypad +
 * Power/Reset commands.
 */
import {
  A_Button, B_Button, Down_Dir, Left_Dir, Right_Dir, Select_Button, Start_Button, Up_Dir,
} from './constants/gameConstants'
import type { Bk2Frame, Bk2Movie } from './bk2'

export type Fm2Frame = Bk2Frame
export type Fm2Movie = Bk2Movie

const FM2_GAMEPAD_BITS = [
  Right_Dir, Left_Dir, Down_Dir, Up_Dir,
  Start_Button, Select_Button, B_Button, A_Button,
] as const

const SI_GAMEPAD = 1
const SI_ZAPPER = 2

function getHeaderValue(header: Record<string, string>, key: string): string | undefined {
  const target = key.toLowerCase()
  for (const [k, v] of Object.entries(header)) {
    if (k.toLowerCase() === target) return v
  }
  return undefined
}

function getHeaderInt(header: Record<string, string>, key: string): number | undefined {
  const value = getHeaderValue(header, key)
  if (value === undefined) return undefined
  const parsed = Number.parseInt(value, 10)
  return Number.isNaN(parsed) ? undefined : parsed
}

function parseFm2GamepadText(column: string): number {
  let buttons = 0
  const len = Math.min(column.length, FM2_GAMEPAD_BITS.length)
  for (let i = 0; i < len; i++) {
    const ch = column[i]
    if (ch !== '.' && ch !== ' ') buttons |= FM2_GAMEPAD_BITS[i]
  }
  return buttons
}

function decodeFm2BinaryGamepad(byte: number): number {
  let buttons = 0
  if (byte & 0x01) buttons |= A_Button
  if (byte & 0x02) buttons |= B_Button
  if (byte & 0x04) buttons |= Select_Button
  if (byte & 0x08) buttons |= Start_Button
  if (byte & 0x10) buttons |= Up_Dir
  if (byte & 0x20) buttons |= Down_Dir
  if (byte & 0x40) buttons |= Left_Dir
  if (byte & 0x80) buttons |= Right_Dir
  return buttons
}

function findInputLogOffset(bytes: Uint8Array): number {
  let offset = 0
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    offset = 3
  }
  while (offset < bytes.byteLength) {
    if (bytes[offset] === 0x7c) return offset
    const nl = bytes.indexOf(0x0a, offset)
    if (nl < 0) return -1
    offset = nl + 1
  }
  return -1
}

export function parseFm2Header(text: string): Record<string, string> {
  const header: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine.startsWith('|')) break
    const line = rawLine.trim()
    if (!line) continue
    const match = /^(\S+)(?:\s+(.*))?$/.exec(line)
    if (match) header[match[1]] = (match[2] ?? '').trim()
  }
  return header
}

function assertSupportedFm2Header(header: Record<string, string>): void {
  const savestate = getHeaderValue(header, 'savestate')
  const startsFromSavestate = getHeaderValue(header, 'startsFromSavestate')
  if ((savestate !== undefined && savestate.length > 0) || startsFromSavestate === '1') {
    throw new Error('FM2 movies that start from a savestate are not supported.')
  }
}

export function parseFm2Text(text: string): Fm2Movie {
  const header = parseFm2Header(text)
  assertSupportedFm2Header(header)

  const fourscore = getHeaderInt(header, 'fourscore') === 1
  const port0 = getHeaderInt(header, 'port0') ?? SI_GAMEPAD
  const port1 = getHeaderInt(header, 'port1') ?? SI_GAMEPAD
  const maxFrames = getHeaderInt(header, 'length')

  const p1Enabled = fourscore || port0 === SI_GAMEPAD
  const p2Enabled = fourscore || port1 === SI_GAMEPAD

  const frames: Fm2Frame[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    if (maxFrames !== undefined && maxFrames >= 0 && frames.length >= maxFrames) break
    const line = rawLine.replace(/\r$/, '')
    if (!line.startsWith('|')) continue

    const trimmedEnd = line.trimEnd()
    const inner = trimmedEnd.endsWith('|') ? trimmedEnd.slice(1, -1) : line.slice(1)
    const columns = inner.split('|')
    if (columns.length < 2) continue

    const command = Number.parseInt(columns[0].trim(), 10)
    if (Number.isNaN(command)) continue

    const reset = (command & 1) !== 0
    const power = (command & 2) !== 0
    const buttons = p1Enabled && columns[1] !== undefined ? parseFm2GamepadText(columns[1]) : 0
    const buttons2 = p2Enabled && columns[2] !== undefined ? parseFm2GamepadText(columns[2]) : 0

    frames.push({ buttons, buttons2, power, reset })
  }

  if (frames.length === 0) {
    throw new Error('FM2 file contains no input frames.')
  }
  return { frames, header }
}

function portBinarySize(portType: number): number {
  if (portType === SI_GAMEPAD) return 1
  if (portType === SI_ZAPPER) return 12
  return 0
}

function parseFm2Binary(bytes: Uint8Array, inputOffset: number, header: Record<string, string>): Fm2Movie {
  const fourscore = getHeaderInt(header, 'fourscore') === 1
  const port0 = getHeaderInt(header, 'port0') ?? SI_GAMEPAD
  const port1 = getHeaderInt(header, 'port1') ?? SI_GAMEPAD
  const maxFrames = getHeaderInt(header, 'length')

  const recordSize = fourscore
    ? 1 + 4
    : 1 + portBinarySize(port0) + portBinarySize(port1)

  const dataStart = inputOffset + 1
  const availableRecords = Math.floor(Math.max(0, bytes.byteLength - dataStart) / recordSize)
  const frameCount = maxFrames !== undefined && maxFrames >= 0
    ? Math.min(availableRecords, maxFrames)
    : availableRecords

  const frames: Fm2Frame[] = []
  let cursor = dataStart
  for (let i = 0; i < frameCount; i++) {
    const command = bytes[cursor++]
    const reset = (command & 1) !== 0
    const power = (command & 2) !== 0
    let buttons = 0
    let buttons2 = 0

    if (fourscore) {
      buttons = decodeFm2BinaryGamepad(bytes[cursor])
      buttons2 = decodeFm2BinaryGamepad(bytes[cursor + 1])
      cursor += 4
    } else {
      if (port0 === SI_GAMEPAD) buttons = decodeFm2BinaryGamepad(bytes[cursor])
      cursor += portBinarySize(port0)
      if (port1 === SI_GAMEPAD) buttons2 = decodeFm2BinaryGamepad(bytes[cursor])
      cursor += portBinarySize(port1)
    }

    frames.push({ buttons, buttons2, power, reset })
  }

  if (frames.length === 0) {
    throw new Error('FM2 file contains no input frames.')
  }
  return { frames, header }
}

const FM2_HEADER_KEYS = new Set([
  'version', 'emuversion', 'rerecordcount', 'palflag', 'romfilename',
  'romchecksum', 'guid', 'fourscore', 'port0', 'port1', 'port2',
])

export function isFm2Content(bytes: Uint8Array): boolean {
  const inputOffset = findInputLogOffset(bytes)
  if (inputOffset < 0) return false
  const decoder = new TextDecoder('utf-8')
  const headerText = decoder.decode(bytes.subarray(0, inputOffset))
  const header = parseFm2Header(headerText)
  for (const key of Object.keys(header)) {
    if (FM2_HEADER_KEYS.has(key.toLowerCase())) return true
  }
  const lineEnd = bytes.indexOf(0x0a, inputOffset)
  const firstFrameLine = decoder.decode(
    bytes.subarray(inputOffset, lineEnd < 0 ? Math.min(bytes.byteLength, inputOffset + 128) : lineEnd),
  )
  return /^\|\s*\d+\|/.test(firstFrameLine)
}

export function parseFm2File(bytes: Uint8Array): Fm2Movie {
  const inputOffset = findInputLogOffset(bytes)
  if (inputOffset < 0) {
    throw new Error('Invalid FM2 file: missing input log.')
  }
  const decoder = new TextDecoder('utf-8')
  const header = parseFm2Header(decoder.decode(bytes.subarray(0, inputOffset)))
  assertSupportedFm2Header(header)

  if (getHeaderInt(header, 'binary') === 1) {
    return parseFm2Binary(bytes, inputOffset, header)
  }
  return parseFm2Text(decoder.decode(bytes))
}
