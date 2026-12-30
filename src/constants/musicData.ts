/**
 * Music header, stream, frequency-register, and note-length tables extracted
 * at startup from PRG-ROM (`$f90d-$feff` / `$ff00-$ff95` in `docs/SMBDIS_ASM.txt`).
 */
import {
  AltGameOverMusic, CastleMusic, CloudMusic, DeathMusic, EndOfCastleMusic, EndOfLevelMusic, GameOverMusic, GroundMusic,
  PipeIntroMusic, StarPowerMusic, TimeRunningOutMusic, UndergroundMusic, VictoryMusic, WaterMusic, type AreaMusicTrack,
  type EventMusicTrack,
} from './bitmasks'
import type { MusicData } from '../musicSequencer'

// PRG-ROM layout for SMB1 music tables (32KB PRG-ROM mapped at CPU $8000-$FFFF).
const PRG_ROM_SIZE = 0x8000
const PRG_CPU_BASE = 0x8000
const MUSIC_HEADER_DATA_OFFSET = 0x790d
const MUSIC_DATA_OFFSET = 0x79b8
const MUSIC_DATA_CPU_BASE = PRG_CPU_BASE + MUSIC_DATA_OFFSET
const MUSIC_DATA_LENGTH = 0x548 // $f9b8-$feff
const FREQUENCY_REGISTERS_OFFSET = 0x7f00
const FREQUENCY_REGISTERS_LENGTH = 102
const NOTE_LENGTHS_OFFSET = 0x7f66
const NOTE_LENGTHS_LENGTH = 48
const GROUND_MUSIC_ORDER_OFFSET = 16
const GROUND_MUSIC_ORDER_LENGTH = 33
const FIRST_HEADER_OFFSET = 0x31

const EVENT_TRACK_ORDER: readonly Exclude<EventMusicTrack, 0x80>[] = [
  DeathMusic, GameOverMusic, VictoryMusic, EndOfCastleMusic, AltGameOverMusic, EndOfLevelMusic, TimeRunningOutMusic,
]

const SINGLE_HEADER_AREA_TRACKS: readonly (readonly [AreaMusicTrack, number, boolean])[] = [
  [WaterMusic, 9, true],
  [UndergroundMusic, 10, false],
  [CastleMusic, 11, false],
  [CloudMusic, 12, true],
  [PipeIntroMusic, 13, true],
  [StarPowerMusic, 14, true],
]

export const areaMusicTracks = {} as Record<AreaMusicTrack, MusicData>
export const eventMusicTracks = {} as Record<Exclude<EventMusicTrack, 0x80>, MusicData>

let musicLoaded = false

export function isMusicLoaded(): boolean {
  return musicLoaded
}

/**
 * Extracts MusicHeaderData, music streams, frequency lookup table, and note
 * length table from SMB1's 32KB PRG-ROM into areaMusicTracks/eventMusicTracks.
 */
export function loadMusicData(prgRom: Uint8Array): void {
  if (prgRom.length !== PRG_ROM_SIZE) {
    throw new RangeError(`Expected ${PRG_ROM_SIZE} bytes of PRG-ROM, got ${prgRom.length}`)
  }

  const rawHeaderData = prgRom.subarray(MUSIC_HEADER_DATA_OFFSET, MUSIC_DATA_OFFSET)
  const headers = rawHeaderData.slice()
  const data = prgRom.slice(MUSIC_DATA_OFFSET, MUSIC_DATA_OFFSET + MUSIC_DATA_LENGTH)
  const frequencyRegisters = prgRom.slice(
    FREQUENCY_REGISTERS_OFFSET,
    FREQUENCY_REGISTERS_OFFSET + FREQUENCY_REGISTERS_LENGTH,
  )
  const noteLengths = prgRom.slice(NOTE_LENGTHS_OFFSET, NOTE_LENGTHS_OFFSET + NOTE_LENGTHS_LENGTH)

  const groundOrder = rawHeaderData.slice(
    GROUND_MUSIC_ORDER_OFFSET,
    GROUND_MUSIC_ORDER_OFFSET + GROUND_MUSIC_ORDER_LENGTH,
  )

  // Validate and rebase each referenced header's 16-bit CPU address to be relative to MUSIC_DATA_CPU_BASE.
  const requiredHeaderSizes = new Map<number, number>()
  const requireHeader = (offset: number, size: number) => {
    const existing = requiredHeaderSizes.get(offset) ?? 0
    if (size > existing) requiredHeaderSizes.set(offset, size)
  }

  for (let i = 0; i < EVENT_TRACK_ORDER.length; i++) {
    requireHeader(rawHeaderData[i], i === 0 ? 6 : 5)
  }
  for (const [, index, hasNoise] of SINGLE_HEADER_AREA_TRACKS) {
    requireHeader(rawHeaderData[index], hasNoise ? 6 : 5)
  }
  for (const offset of groundOrder) {
    requireHeader(offset, 6)
  }

  for (const [offset, size] of requiredHeaderSizes) {
    if (offset < FIRST_HEADER_OFFSET || offset + size > headers.length) {
      throw new Error('Unsupported NES ROM: invalid Super Mario Bros. music header offset.')
    }
    const cpuAddr = rawHeaderData[offset + 1] | (rawHeaderData[offset + 2] << 8)
    const relAddr = cpuAddr - MUSIC_DATA_CPU_BASE
    if (relAddr < 0 || relAddr >= MUSIC_DATA_LENGTH) {
      throw new Error('Unsupported NES ROM: invalid Super Mario Bros. music stream address.')
    }
    headers[offset + 1] = relAddr & 0xff
    headers[offset + 2] = (relAddr >> 8) & 0xff
  }

  const track = (headerOrder: Uint8Array): MusicData => ({
    headerOrder,
    headers,
    data,
    noteLengths,
    frequencyRegisters,
  })

  areaMusicTracks[GroundMusic] = track(groundOrder)
  for (const [bit, index] of SINGLE_HEADER_AREA_TRACKS) {
    areaMusicTracks[bit] = track(Uint8Array.of(rawHeaderData[index]))
  }
  for (let i = 0; i < EVENT_TRACK_ORDER.length; i++) {
    eventMusicTracks[EVENT_TRACK_ORDER[i]] = track(Uint8Array.of(rawHeaderData[i]))
  }

  musicLoaded = true
}
