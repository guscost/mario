/**
 * TAS movie playback (`MoviePlayer` and `parseMovieFile`): dispatches `.fm2`
 * and `.bk2` movies across `WorldOneGame`, modeling NES power-on boot frames
 * and dropped lag NMIs on `InitializeArea` RAM clears and gameplay CPU overruns.
 */
import type { GameAudio } from './gameAudio'
import { isZipArchive, parseBk2File, type Bk2Frame, type Bk2Movie } from './bk2'
import { isFm2Content, parseFm2File } from './fm2'
import type { WorldOneGame } from './worldOneGame'

export type MovieFrame = Bk2Frame
export type Movie = Bk2Movie

const POWER_ON_BOOT_FRAMES = 7

/**
 * Number of PPU frames before the first ScreenRoutines NMI after NES power-on.
 * Real NES / Mesen / BizHawk NesHawk / FCEUX NewPPU run 7 frames (VBlank1, VBlank2,
 * InitializeMemory, RNG seed, initial NMI + 2 InitializeGame/InitializeArea lag frames).
 * BizHawk QuickNES completes its power-on VBlank wait 1 frame earlier (6 frames), while
 * FCEUX Old PPU (FM2 NewPPU 0 or legacy FM2 without NewPPU) adds 1 extra boot frame (8).
 */
export function movieBootFrames(header: Record<string, string>): number {
  let core: string | undefined
  let newPpu: string | undefined
  let hasVersion = false
  let hasMovieVersion = false
  for (const [key, value] of Object.entries(header)) {
    const lower = key.toLowerCase()
    if (lower === 'core') core = value.trim().toLowerCase()
    else if (lower === 'newppu') newPpu = value.trim()
    else if (lower === 'version') hasVersion = true
    else if (lower === 'movieversion') hasMovieVersion = true
  }
  if (core === 'quicknes') {
    return POWER_ON_BOOT_FRAMES - 1
  }
  if (newPpu === '0' || (hasVersion && !hasMovieVersion && newPpu !== '1')) {
    return POWER_ON_BOOT_FRAMES + 1
  }
  return POWER_ON_BOOT_FRAMES
}

export interface MoviePlaybackOptions {
  /** Explicit power-on boot frame count; omit for header auto-detection (6 QuickNES, 7 NesHawk/NewPPU, 8 FCEUX Old PPU). */
  bootFrames?: number
  /** Dropped NMI lag frames after each InitializeArea RAM clear. Hardware default: 1. */
  areaInitLagFrames?: number
}

export interface MovieStepResult {
  frame: MovieFrame
  ranNmi: boolean
}

export class MoviePlayer {
  readonly movie: Movie
  frameIndex = 0
  private readonly bootFrames: number
  private readonly areaInitLagFrames: number
  private lagFramesRemaining: number

  constructor(movie: Movie, options: MoviePlaybackOptions = {}) {
    this.movie = movie
    this.bootFrames = options.bootFrames !== undefined
      ? Math.max(0, Math.floor(options.bootFrames))
      : movieBootFrames(movie.header)
    this.areaInitLagFrames = options.areaInitLagFrames !== undefined
      ? Math.max(0, Math.floor(options.areaInitLagFrames))
      : 1
    this.lagFramesRemaining = this.bootFrames
  }

  get resolvedBootFrames(): number {
    return this.bootFrames
  }

  get resolvedAreaInitLagFrames(): number {
    return this.areaInitLagFrames
  }

  get finished(): boolean {
    return this.frameIndex >= this.movie.frames.length
  }

  step(
    game: WorldOneGame,
    audio?: Pick<GameAudio, 'step' | 'eventMusicActive'>,
    callbacks?: { onPower?: () => WorldOneGame | void; onReset?: () => void },
  ): MovieStepResult | undefined {
    if (this.finished) return undefined
    const frame = this.movie.frames[this.frameIndex++]
    if (frame.power) {
      callbacks?.onPower?.()
      this.lagFramesRemaining = Math.max(0, this.bootFrames - 1)
      return { frame, ranNmi: false }
    }
    if (this.lagFramesRemaining > 0) {
      this.lagFramesRemaining--
      return { frame, ranNmi: false }
    }
    if (frame.reset) {
      game.reset()
      callbacks?.onReset?.()
    }
    if (audio) {
      game.stepWithAudio(frame.buttons, audio, frame.buttons2)
    } else {
      game.step(frame.buttons, false, frame.buttons2)
    }
    if ((game.initializedAreaOnLastStep || game.nmiOverranOnLastStep) && this.areaInitLagFrames > 0) {
      // InitializeArea's RAM clear or a gameplay NMI CPU cycle overrun drops the next NMI.
      this.lagFramesRemaining = this.areaInitLagFrames
    }
    return { frame, ranNmi: true }
  }
}

export async function parseMovieFile(bytes: Uint8Array, fileName?: string): Promise<Movie> {
  if (isZipArchive(bytes)) {
    return parseBk2File(bytes)
  }

  const lowerName = fileName?.toLowerCase() ?? ''
  if (lowerName.endsWith('.fm2')) {
    return parseFm2File(bytes)
  }
  if (lowerName.endsWith('.bk2')) {
    return parseBk2File(bytes)
  }

  const text = new TextDecoder('utf-8').decode(bytes)
  if (text.includes('LogKey:') || text.includes('[Input]')) {
    return parseBk2File(bytes)
  }
  if (isFm2Content(bytes)) {
    return parseFm2File(bytes)
  }

  throw new Error('Unsupported movie file: expected a .bk2, .fm2, or Input Log.txt file.')
}
