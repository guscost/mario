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
 * FCEUX Old PPU (FM2 NewPPU 0 or legacy FM2 without NewPPU) adds 1 extra boot frame.
 */
export function movieBootFrames(header: Record<string, string>): number {
  let newPpu: string | undefined
  let hasVersion = false
  let hasMovieVersion = false
  for (const [key, value] of Object.entries(header)) {
    const lower = key.toLowerCase()
    if (lower === 'newppu') newPpu = value.trim()
    else if (lower === 'version') hasVersion = true
    else if (lower === 'movieversion') hasMovieVersion = true
  }
  if (newPpu === '0' || (hasVersion && !hasMovieVersion && newPpu !== '1')) {
    return POWER_ON_BOOT_FRAMES + 1
  }
  return POWER_ON_BOOT_FRAMES
}

export interface MovieStepResult {
  frame: MovieFrame
  ranNmi: boolean
}

export class MoviePlayer {
  readonly movie: Movie
  frameIndex = 0
  private readonly bootFrames: number
  private lagFramesRemaining: number

  constructor(movie: Movie) {
    this.movie = movie
    this.bootFrames = movieBootFrames(movie.header)
    this.lagFramesRemaining = this.bootFrames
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
    if (game.initializedAreaOnLastStep) {
      // InitializeArea's RAM clear overruns one NTSC frame after sprite-0 wait, dropping the next NMI.
      this.lagFramesRemaining = 1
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
