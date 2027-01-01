/**
 * BizHawk `.bk2` movie archive / `Input Log.txt` parser: extracts `Header.txt`
 * and `Input Log.txt` from ZIP archives (or plain text logs) and maps custom
 * `LogKey` column layouts into per-frame P1/P2 joypad bitmasks and Power/Reset
 * flags.
 */
import {
  A_Button, B_Button, Down_Dir, Left_Dir, Right_Dir, Select_Button, Start_Button, Up_Dir,
} from './constants/gameConstants'

export interface Bk2Frame {
  buttons: number
  buttons2: number
  power: boolean
  reset: boolean
}

export interface Bk2Movie {
  frames: Bk2Frame[]
  header: Record<string, string>
}

type KeyAction =
  | { kind: 'power' }
  | { kind: 'reset' }
  | { kind: 'p1'; bit: number }
  | { kind: 'p2'; bit: number }
  | { kind: 'ignore' }

const BUTTON_BITS: Record<string, number> = {
  up: Up_Dir,
  down: Down_Dir,
  left: Left_Dir,
  right: Right_Dir,
  start: Start_Button,
  select: Select_Button,
  b: B_Button,
  a: A_Button,
}

const DEFAULT_LOG_GROUPS: KeyAction[][] = [
  [{ kind: 'power' }, { kind: 'reset' }],
  [
    { kind: 'p1', bit: Up_Dir }, { kind: 'p1', bit: Down_Dir },
    { kind: 'p1', bit: Left_Dir }, { kind: 'p1', bit: Right_Dir },
    { kind: 'p1', bit: Start_Button }, { kind: 'p1', bit: Select_Button },
    { kind: 'p1', bit: B_Button }, { kind: 'p1', bit: A_Button },
  ],
  [
    { kind: 'p2', bit: Up_Dir }, { kind: 'p2', bit: Down_Dir },
    { kind: 'p2', bit: Left_Dir }, { kind: 'p2', bit: Right_Dir },
    { kind: 'p2', bit: Start_Button }, { kind: 'p2', bit: Select_Button },
    { kind: 'p2', bit: B_Button }, { kind: 'p2', bit: A_Button },
  ],
]

function mapLogKey(rawKey: string): KeyAction {
  const key = rawKey.trim().toLowerCase()
  if (key === 'power') return { kind: 'power' }
  if (key === 'reset') return { kind: 'reset' }
  const playerMatch = /^p([12])\s+(.+)$/.exec(key)
  if (playerMatch) {
    const bit = BUTTON_BITS[playerMatch[2]]
    if (bit !== undefined) {
      return { kind: playerMatch[1] === '1' ? 'p1' : 'p2', bit }
    }
    return { kind: 'ignore' }
  }
  const bit = BUTTON_BITS[key]
  if (bit !== undefined) return { kind: 'p1', bit }
  return { kind: 'ignore' }
}

function parseLogKeyGroups(logKeyLine: string): KeyAction[][] {
  const spec = logKeyLine.slice(logKeyLine.indexOf(':') + 1).trim()
  const rawGroups = spec.split('#').filter(group => group.length > 0)
  return rawGroups.map(group =>
    group
      .split('|')
      .map(name => name.trim())
      .filter(name => name.length > 0)
      .map(mapLogKey),
  )
}

export function parseBk2Header(text: string): Record<string, string> {
  const header: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const match = /^(\S+)\s+(.*)$/.exec(line)
    if (match) header[match[1]] = match[2].trim()
  }
  return header
}

function isTruthyHeaderFlag(header: Record<string, string>, key: string): boolean {
  const target = key.toLowerCase()
  for (const [k, v] of Object.entries(header)) {
    if (k.toLowerCase() === target) {
      const normalized = v.trim().toLowerCase()
      return normalized === 'true' || normalized === '1'
    }
  }
  return false
}

function assertSupportedBk2Header(header: Record<string, string>): void {
  if (isTruthyHeaderFlag(header, 'StartsFromSavestate')) {
    throw new Error('BK2 movies that start from a savestate are not supported.')
  }
  if (isTruthyHeaderFlag(header, 'StartsFromSaveRam')) {
    throw new Error('BK2 movies that start from save RAM are not supported.')
  }
}

export function parseBk2InputLog(text: string): Bk2Frame[] {
  let groups: KeyAction[][] = DEFAULT_LOG_GROUPS
  const frames: Bk2Frame[] = []
  let inInputSection = false
  let sawInputMarker = false

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (line === '[Input]') {
      inInputSection = true
      sawInputMarker = true
      continue
    }
    if (line === '[/Input]') {
      if (sawInputMarker) break
      continue
    }
    if (line.startsWith('LogKey:')) {
      const parsed = parseLogKeyGroups(line)
      if (parsed.length > 0) groups = parsed
      continue
    }
    if (sawInputMarker && !inInputSection) continue
    if (!line.startsWith('|')) continue

    const inner = line.endsWith('|') ? line.slice(1, -1) : line.slice(1)
    const columns = inner.split('|')
    let buttons = 0
    let buttons2 = 0
    let power = false
    let reset = false

    const groupCount = Math.min(columns.length, groups.length)
    for (let g = 0; g < groupCount; g++) {
      const col = columns[g]
      const actions = groups[g]
      const len = Math.min(col.length, actions.length)
      for (let i = 0; i < len; i++) {
        const ch = col[i]
        if (ch === '.' || ch === ' ') continue
        const action = actions[i]
        if (action.kind === 'power') power = true
        else if (action.kind === 'reset') reset = true
        else if (action.kind === 'p1') buttons |= action.bit
        else if (action.kind === 'p2') buttons2 |= action.bit
      }
    }

    frames.push({ buttons, buttons2, power, reset })
  }

  if (frames.length === 0) {
    throw new Error('BK2 input log contains no input frames.')
  }
  return frames
}

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  const stream = new DecompressionStream('deflate-raw')
  const writer = stream.writable.getWriter()
  const copy = new Uint8Array(compressed.byteLength)
  copy.set(compressed)
  const writePromise = writer.write(copy).then(() => writer.close())
  const reader = stream.readable.getReader()
  const chunks: Uint8Array[] = []
  let totalLength = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      totalLength += value.byteLength
    }
    await writePromise
  } finally {
    reader.releaseLock()
  }
  const output = new Uint8Array(totalLength)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

export function isZipArchive(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4
    && bytes[0] === 0x50 && bytes[1] === 0x4b
    && ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
}

function findEndOfCentralDirectory(bytes: Uint8Array): number {
  const minOffset = Math.max(0, bytes.byteLength - 65557)
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset--) {
    if (
      bytes[offset] === 0x50 && bytes[offset + 1] === 0x4b
      && bytes[offset + 2] === 0x05 && bytes[offset + 3] === 0x06
    ) {
      return offset
    }
  }
  return -1
}

async function extractZipEntries(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const eocdOffset = findEndOfCentralDirectory(bytes)
  if (eocdOffset < 0) {
    throw new Error('Invalid BK2 archive: missing ZIP central directory.')
  }

  const entryCount = view.getUint16(eocdOffset + 10, true)
  const cdSize = view.getUint32(eocdOffset + 12, true)
  const cdOffset = view.getUint32(eocdOffset + 16, true)
  if (cdOffset + cdSize > bytes.byteLength) {
    throw new Error('Invalid BK2 archive: ZIP central directory is truncated.')
  }

  const decoder = new TextDecoder('utf-8')
  const entries = new Map<string, Uint8Array>()
  let cursor = cdOffset

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > bytes.byteLength || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('Invalid BK2 archive: corrupt ZIP central directory entry.')
    }
    const method = view.getUint16(cursor + 10, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const nameLen = view.getUint16(cursor + 28, true)
    const extraLen = view.getUint16(cursor + 30, true)
    const commentLen = view.getUint16(cursor + 32, true)
    const localHeaderOffset = view.getUint32(cursor + 42, true)
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen))
    cursor += 46 + nameLen + extraLen + commentLen

    const normalizedName = name.replace(/^\.\//, '').toLowerCase()
    if (normalizedName !== 'input log.txt' && normalizedName !== 'header.txt') continue

    if (localHeaderOffset + 30 > bytes.byteLength || view.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error(`Invalid BK2 archive: corrupt local file header for "${name}".`)
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true)
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > bytes.byteLength) {
      throw new Error(`Invalid BK2 archive: truncated file data for "${name}".`)
    }

    const payload = bytes.subarray(dataStart, dataEnd)
    if (method === 0) {
      entries.set(normalizedName, payload)
    } else if (method === 8) {
      entries.set(normalizedName, await inflateRaw(payload))
    } else {
      throw new Error(`Unsupported ZIP compression method (${method}) for "${name}".`)
    }
  }

  return entries
}

export async function parseBk2File(bytes: Uint8Array): Promise<Bk2Movie> {
  const decoder = new TextDecoder('utf-8')
  if (isZipArchive(bytes)) {
    const entries = await extractZipEntries(bytes)
    const inputLogBytes = entries.get('input log.txt')
    if (!inputLogBytes) {
      throw new Error('Invalid BK2 archive: missing "Input Log.txt".')
    }
    const headerBytes = entries.get('header.txt')
    const header = headerBytes ? parseBk2Header(decoder.decode(headerBytes)) : {}
    assertSupportedBk2Header(header)
    return {
      frames: parseBk2InputLog(decoder.decode(inputLogBytes)),
      header,
    }
  }

  const text = decoder.decode(bytes)
  if (!text.includes('LogKey:') && !text.includes('[Input]')) {
    throw new Error('Invalid BK2 file: expected a BizHawk .bk2 archive or Input Log.txt.')
  }
  return {
    frames: parseBk2InputLog(text),
    header: {},
  }
}
