import type { ResolvedAreaData } from './areaPointer'
import type { AreaMusicTrack, EventMusicTrack, Silence } from './constants/bitmasks'
import { GameAudio } from './gameAudio'
import type { MusicData } from './musicSequencer'
import { WorldOneGame } from './worldOneGame'

export const QUICKSAVE_SLOT_COUNT = 9
const STORAGE_KEY_PREFIX = 'smb-quicksave-slot-'

// Each entry is either [packedButtons, frameCount] (low byte = P1, high byte = P2) or 'R' for a warm reset.
export type HistoryEntry = [number, number] | 'R'

export interface QuicksaveData {
  version: 1
  frames: number
  savedAt: number
  world: number
  level: number
  powerOnBoot?: boolean
  entries: HistoryEntry[]
}

export type QuicksaveStorage = Pick<Storage, 'getItem' | 'setItem'>

export function quicksaveStorageKey(slot: number): string {
  if (!Number.isInteger(slot) || slot < 1 || slot > QUICKSAVE_SLOT_COUNT) {
    throw new RangeError(`Quicksave slot must be an integer between 1 and ${QUICKSAVE_SLOT_COUNT}.`)
  }
  return `${STORAGE_KEY_PREFIX}${slot}`
}

export class InputHistory {
  private entries: HistoryEntry[] = []
  private totalFrames = 0
  powerOnBoot = false

  get frameCount(): number {
    return this.totalFrames
  }

  recordFrame(buttons: number, buttons2 = 0): void {
    const mask = (buttons & 0xff) | ((buttons2 & 0xff) << 8)
    const last = this.entries[this.entries.length - 1]
    if (last !== undefined && last !== 'R' && last[0] === mask) {
      last[1]++
    } else {
      this.entries.push([mask, 1])
    }
    this.totalFrames++
  }

  recordReset(): void {
    if (this.entries[this.entries.length - 1] !== 'R') {
      this.entries.push('R')
    }
  }

  clear(powerOnBoot = false): void {
    this.entries = []
    this.totalFrames = 0
    this.powerOnBoot = powerOnBoot
  }

  cloneEntries(): HistoryEntry[] {
    return this.entries.map(entry => entry === 'R' ? 'R' : [entry[0], entry[1]])
  }

  restore(entries: readonly HistoryEntry[], powerOnBoot = false): void {
    this.entries = entries.map(entry => entry === 'R' ? 'R' : [entry[0], entry[1]])
    let frames = 0
    for (const entry of this.entries) {
      if (entry !== 'R') frames += entry[1]
    }
    this.totalFrames = frames
    this.powerOnBoot = powerOnBoot
  }
}

export function parseQuicksaveData(raw: string): QuicksaveData {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Corrupt quicksave data.')
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Corrupt quicksave data.')
  }
  const record = parsed as Record<string, unknown>
  if (record.version !== 1 || !Array.isArray(record.entries)) {
    throw new Error('Unsupported quicksave format.')
  }

  let totalFrames = 0
  const entries: HistoryEntry[] = []
  for (const item of record.entries) {
    if (item === 'R') {
      entries.push('R')
      continue
    }
    if (
      Array.isArray(item) && item.length === 2
      && Number.isInteger(item[0]) && item[0] >= 0 && item[0] <= 0xffff
      && Number.isInteger(item[1]) && item[1] > 0
    ) {
      entries.push([item[0], item[1]])
      totalFrames += item[1]
      continue
    }
    throw new Error('Corrupt quicksave input history.')
  }

  return {
    version: 1,
    frames: totalFrames,
    savedAt: typeof record.savedAt === 'number' ? record.savedAt : 0,
    world: typeof record.world === 'number' ? record.world : 0,
    level: typeof record.level === 'number' ? record.level : 0,
    ...(record.powerOnBoot === true ? { powerOnBoot: true } : {}),
    entries,
  }
}

export function saveQuicksaveSlot(
  slot: number,
  history: InputHistory,
  meta: { world: number; level: number },
  storage: QuicksaveStorage = window.localStorage,
): QuicksaveData {
  const data: QuicksaveData = {
    version: 1,
    frames: history.frameCount,
    savedAt: Date.now(),
    world: meta.world,
    level: meta.level,
    ...(history.powerOnBoot ? { powerOnBoot: true } : {}),
    entries: history.cloneEntries(),
  }
  storage.setItem(quicksaveStorageKey(slot), JSON.stringify(data))
  return data
}

export function loadQuicksaveSlot(
  slot: number,
  storage: QuicksaveStorage = window.localStorage,
): QuicksaveData | undefined {
  const raw = storage.getItem(quicksaveStorageKey(slot))
  if (raw === null) return undefined
  return parseQuicksaveData(raw)
}

export function replayQuicksave(
  data: QuicksaveData,
  titleArea: ResolvedAreaData,
  areaTracks?: Readonly<Partial<Record<AreaMusicTrack, MusicData>>>,
  eventTracks?: Readonly<Partial<Record<Exclude<EventMusicTrack, typeof Silence>, MusicData>>>,
): { game: WorldOneGame; audio: GameAudio } {
  const game = new WorldOneGame(titleArea)
  if (data.powerOnBoot) game.preparePowerOnTitle()
  else game.screen = 'title'
  const audio = new GameAudio(areaTracks, eventTracks)
  for (const entry of data.entries) {
    if (entry === 'R') {
      game.reset()
      continue
    }
    const [mask, count] = entry
    const buttons = mask & 0xff
    const buttons2 = (mask >> 8) & 0xff
    for (let i = 0; i < count; i++) {
      game.stepWithAudio(buttons, audio, buttons2)
    }
  }
  return { game, audio }
}
