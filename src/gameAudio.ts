/**
 * Web Audio APU synthesizer and sound engine (`SoundEngine` in
 * `docs/SMBDIS_ASM.txt`): synthesizes pulse 1/2, triangle, and LFSR noise
 * channels for all SMB1 sound effects and music tracks with hardware-accurate
 * channel priority, envelopes, sweeps, and pause handling.
 */
import {
  Sfx_BigJump, Sfx_Blast, Sfx_BowserFall, Sfx_BowserFlame, Sfx_Bump, Sfx_CoinGrab, Sfx_EnemySmack, Sfx_EnemyStomp, Sfx_ExtraLife, Sfx_Fireball, Sfx_Flagpole,
  Sfx_GrowPowerUp, Sfx_GrowVine, Sfx_PipeDown_Injury, Sfx_PowerUpGrab, Sfx_SmallJump, Sfx_TimerTick,
  AltGameOverMusic, CastleMusic, DeathMusic, EndOfCastleMusic, GroundMusic, PipeIntroMusic, Silence, StarPowerMusic,
  TimeRunningOutMusic, UndergroundMusic, VictoryMusic, WaterMusic,
  type AreaMusicTrack, type EventMusicTrack, type GameSoundCues, type NoiseCue, type SquareOneCue, type SquareTwoCue,
} from './constants/bitmasks'
import { NTSC_FRAME_RATE } from './constants/gameTimers'
import { MusicSequencer, type MusicData, type MusicNote } from './musicSequencer'

const CPU_RATE = 1_789_773
const FRAME_SECONDS = 1 / NTSC_FRAME_RATE
const QUARTER_FRAME_RATE = CPU_RATE / 7457.5
const DUTY = [0.125, 0.25, 0.5, 0.75]
interface PulsePhase {
  frame: number
  control?: number
  sweep?: number
  divider?: number
  dividerLow?: number
}

interface PulseProgram {
  divider: number
  counter: number
  phases: readonly [PulsePhase & { control: number; sweep: number }, ...PulsePhase[]]
}

type PulseControlWrite = Required<Pick<PulsePhase, 'frame' | 'control' | 'sweep'>>
type PulsePlayback = { program: PulseProgram; start: number; controlWrites: PulseControlWrite[] }

const PAUSE_PROGRAM: PulseProgram = {
  divider: 0x54, counter: 0x2a,
  phases: [
    { frame: 0, control: 0x84, sweep: 0x7f },
    { frame: 6, divider: 0x6a }, { frame: 12, divider: 0x54 }, { frame: 18, divider: 0x6a },
  ],
}

const JUMP_PHASES = [
  { frame: 0, control: 0x82, sweep: 0xa7 },
  { frame: 3, control: 0x5f, sweep: 0xf6 },
  { frame: 8, control: 0x48, sweep: 0xbc },
] as const
const BUMP_PHASES = [
  { frame: 0, control: 0x9e, sweep: 0x93 },
  { frame: 4, sweep: 0xbb },
] as const
const STOMP_ENVELOPE = [0x93, 0x95, 0x97, 0x9a, 0x90, 0x90, 0x92, 0x94, 0x95, 0x96, 0x98, 0x9b]
// A zero low byte in the note lookup skips both timer writes, holding the last note.
const POWER_UP_REVEAL_DIVIDERS = [
  0x1ab, undefined, 0x11d, 0x10d, 0x193, undefined, 0x10d, 0xfe,
  0x17c, undefined, 0xfe, 0xef, 0x167, undefined, 0xef, 0xe2,
] as const
const VINE_GROW_DIVIDERS = [
  ...POWER_UP_REVEAL_DIVIDERS,
  0x140, undefined, 0xe2, 0xd5, 0x12e, undefined, 0xd5, 0xc9,
  0x11d, undefined, 0xc9, 0xbe, 0x10d, undefined, 0xbe, 0xb3,
] as const

function growItemProgram([divider, ...notes]: readonly [number, ...(number | undefined)[]]): PulseProgram {
  return {
    divider,
    counter: (notes.length + 1) * 2,
    phases: [
      { frame: 0, control: 0x9d, sweep: 0x7f },
      // The secondary counter starts at one, so only the first entry lasts one tick.
      ...notes.flatMap((divider, index) => divider === undefined
        ? []
        : [{ frame: index * 2 + 1, divider }, { frame: index * 2 + 2, divider }]),
    ],
  }
}
// PowerUpGrabFreqData in descending countdown order, resolved to timer values.
const POWER_UP_PICKUP_DIVIDERS = [
  0xd5, 0x11d, 0xd5, 0xa9, 0x8e, 0x6a, 0x8e, 0x10d, 0xd5,
  0xb3, 0x86, 0xb3, 0x86, 0x6a, 0x59, 0x43, 0x59, 0xef,
  0xbe, 0xa0, 0x77, 0xa0, 0x77, 0x5f, 0x50, 0x3b, 0x50,
] as const
const SQUARE_ONE_PROGRAMS: Record<SquareOneCue, PulseProgram> = {
  [Sfx_SmallJump]: { divider: 0xfe, counter: 0x28, phases: JUMP_PHASES },
  [Sfx_BigJump]: { divider: 0x17c, counter: 0x28, phases: JUMP_PHASES },
  [Sfx_Bump]: { divider: 0x23a, counter: 0x0a, phases: BUMP_PHASES },
  [Sfx_Fireball]: { divider: 0x23a, counter: 0x05, phases: [{ frame: 0, control: 0x9e, sweep: 0x99 }] },
  [Sfx_Flagpole]: { divider: 0x1fc, counter: 0x40, phases: [{ frame: 0, control: 0x99, sweep: 0xbc }] },
  [Sfx_PipeDown_Injury]: {
    divider: 0x54, counter: 0x2f,
    phases: [
      { frame: 0, control: 0x90, sweep: 0x7f },
      // Write the tone only when (counter & $0b) == $08.
      ...[3, 7, 19, 23, 35, 39].map(frame => ({ frame, control: 0x9a, sweep: 0x91, divider: 0x54 })),
    ],
  },
  [Sfx_EnemyStomp]: {
    divider: 0xfe, counter: 0x0e,
    phases: [
      { frame: 0, control: 0x92, sweep: 0x9c },
      ...STOMP_ENVELOPE.map((control, index) => ({
        frame: index + 1, control, dividerLow: index + 1 === 8 ? 0x9e : undefined,
      })),
    ],
  },
  [Sfx_EnemySmack]: {
    divider: 0xef, counter: 0x0e,
    phases: [
      { frame: 0, control: 0x9f, sweep: 0xcb },
      { frame: 1, control: 0x90 },
      { frame: 6, control: 0x9f, dividerLow: 0xa0 },
      { frame: 7, control: 0x90 },
    ],
  },
}
const SQUARE_TWO_PROGRAMS: Record<SquareTwoCue, PulseProgram> = {
  [Sfx_BowserFall]: {
    divider: 0x17c, counter: 0x38,
    phases: [{ frame: 0, control: 0x9f, sweep: 0xc4 }, { frame: 0x30, sweep: 0xa4, divider: 0x2f9 }],
  },
  [Sfx_CoinGrab]: {
    divider: 0x71, counter: 0x35,
    phases: [{ frame: 0, control: 0x8d, sweep: 0x7f }, { frame: 5, dividerLow: 0x54 }],
  },
  [Sfx_TimerTick]: {
    divider: 0x71, counter: 0x06, phases: [{ frame: 0, control: 0x98, sweep: 0x7f }],
  },
  [Sfx_Blast]: {
    divider: 0x2f9, counter: 0x20,
    phases: [{ frame: 0, control: 0x9f, sweep: 0x94 }, { frame: 8, sweep: 0x93, divider: 0x17c }],
  },
  [Sfx_GrowPowerUp]: growItemProgram(POWER_UP_REVEAL_DIVIDERS),
  [Sfx_GrowVine]: growItemProgram(VINE_GROW_DIVIDERS),
  [Sfx_PowerUpGrab]: {
    divider: POWER_UP_PICKUP_DIVIDERS[0],
    counter: POWER_UP_PICKUP_DIVIDERS.length * 2,
    phases: [
      { frame: 0, control: 0x5d, sweep: 0x7f },
      ...POWER_UP_PICKUP_DIVIDERS.slice(1).map((divider, index) => ({ frame: (index + 1) * 2, divider })),
    ],
  },
  [Sfx_ExtraLife]: {
    divider: 0x64, counter: 0x30,
    phases: [
      { frame: 0, control: 0x82, sweep: 0x7f },
      { frame: 8, divider: 0x50 }, { frame: 16, divider: 0x35 }, { frame: 24, divider: 0x3b },
      { frame: 32, divider: 0x2f }, { frame: 40, divider: 0x2a },
    ],
  },
}

export function synthesizeSquareOneCue(cue: SquareOneCue, sampleRate: number, pitchFactor = 1): Float32Array {
  return synthesizePulse(SQUARE_ONE_PROGRAMS[cue], sampleRate, 1, [], pitchFactor)
}

export function synthesizeSquareTwoCue(cue: SquareTwoCue, sampleRate: number, pitchFactor = 1): Float32Array {
  return synthesizePulse(SQUARE_TWO_PROGRAMS[cue], sampleRate, 2, [], pitchFactor)
}

function synthesizePulse(
  { divider, counter, phases }: PulseProgram,
  sampleRate: number, channel: 1 | 2, controlWrites: readonly PulseControlWrite[] = [], pitchFactor = 1,
): Float32Array {
  // The terminal count stops playback before that tick's audio.
  const samples = new Float32Array(Math.round((counter - 1) * sampleRate / NTSC_FRAME_RATE))
  let period = divider
  let phaseIndex = 0
  let controlWriteIndex = 0
  let { control, sweep } = phases[0]
  let pulsePhase = 0
  let envelope = 15
  let envelopeDivider = control & 0x0f
  let sweepDivider = 0
  let reloadSweep = true
  let quarterFrame = 1
  const fadeSamples = sampleRate * 0.002

  for (let i = 0; i < samples.length; i++) {
    const time = i / sampleRate
    const next = phases[phaseIndex + 1]
    if (next && time * NTSC_FRAME_RATE >= next.frame) {
      phaseIndex++
      if (next.control !== undefined) control = next.control
      if (next.sweep !== undefined) {
        sweep = next.sweep
        reloadSweep = true
      }
      if (next.divider !== undefined) {
        period = next.divider
        pulsePhase = 0
        envelope = 15
        envelopeDivider = control & 0x0f
      } else if (next.dividerLow !== undefined) {
        period = (period & 0x700) | next.dividerLow
      }
    }
    const write = controlWrites[controlWriteIndex]
    if (write && time * NTSC_FRAME_RATE >= write.frame) {
      controlWriteIndex++
      control = write.control
      sweep = write.sweep
      reloadSweep = true
    }

    while (time * QUARTER_FRAME_RATE >= quarterFrame) {
      if (envelopeDivider === 0) {
        envelopeDivider = control & 0x0f
        envelope = Math.max(0, envelope - 1)
      } else {
        envelopeDivider--
      }

      if ((quarterFrame & 1) === 0) {
        const change = period >> (sweep & 7)
        const swept = period + ((sweep & 8) === 0 ? change : -change - Number(channel === 1))
        if ((sweep & 0x80) !== 0 && (sweep & 7) !== 0 && sweepDivider === 0 && swept >= 8 && swept <= 0x7ff) period = swept
        if (sweepDivider === 0 || reloadSweep) {
          sweepDivider = (sweep >> 4) & 7
          reloadSweep = false
        } else {
          sweepDivider--
        }
      }
      quarterFrame++
    }

    const duty = DUTY[control >> 6]
    const volume = (control & 0x10) !== 0 ? control & 0x0f : envelope
    const fade = Math.min(1, (samples.length - i - 1) / fadeSamples)
    // An enabled upward sweep mutes when its next divider would overflow.
    const muted = (sweep & 0x88) === 0x80 && period + (period >> (sweep & 7)) > 0x7ff
    samples[i] = muted ? 0 : ((pulsePhase < duty ? 1 : 0) - duty) * (volume / 15) * 0.2 * fade
    // pitchFactor < 1 lowers the oscillator only; phase timing, sweeps, and
    // envelope clocks stay at 1x so the buffer keeps its frame duration.
    pulsePhase = (pulsePhase + pitchFactor * CPU_RATE / (16 * (period + 1) * sampleRate)) % 1
  }
  return samples
}

const NOISE_PERIODS = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068]
const SHATTER_PERIOD_INDEX = new Uint8Array(16)
const SHATTER_VOLUME = new Uint8Array(16)
const SHATTER_TICKS = 31
const BOWSER_FLAME_VOLUME = new Uint8Array(32)
const BOWSER_FLAME_TICKS = 63

function synthesizeNoise(
  sampleRate: number, seconds: number, firstSample: number, initialPeriod: number,
  periodAt: (sample: number) => number, volumeAt: (sample: number) => number, pitchFactor = 1,
): Float32Array {
  const samples = new Float32Array(Math.round(seconds * sampleRate))
  let shiftRegister = 1
  let cyclesUntilShift = initialPeriod
  for (let i = firstSample; i < samples.length; i++) {
    const fade = Math.min(1, (samples.length - i - 1) / (sampleRate * 0.002))
    samples[i] = ((shiftRegister & 1) === 0 ? 1 : -1) * volumeAt(i) / 15 * 0.1 * fade
    // pitchFactor < 1 stretches the LFSR period only; envelope timing stays at 1x.
    cyclesUntilShift -= pitchFactor * CPU_RATE / sampleRate
    const period = periodAt(i)
    while (cyclesUntilShift <= 0) {
      const feedback = (shiftRegister ^ (shiftRegister >> 1)) & 1
      shiftRegister = (shiftRegister >> 1) | (feedback << 14)
      cyclesUntilShift += period
    }
  }
  return samples
}

export function synthesizeBrickShatter(sampleRate: number, pitchFactor = 1): Float32Array {
  // The launch tick does not write the noise registers; subsequent odd counts do.
  const tableIndex = (sample: number) => (0x20 - Math.floor(sample * NTSC_FRAME_RATE / sampleRate)) >> 1
  return synthesizeNoise(sampleRate, SHATTER_TICKS * FRAME_SECONDS, Math.ceil(sampleRate / NTSC_FRAME_RATE),
    NOISE_PERIODS[SHATTER_PERIOD_INDEX[15]],
    sample => NOISE_PERIODS[SHATTER_PERIOD_INDEX[tableIndex(sample)]], sample => SHATTER_VOLUME[tableIndex(sample)], pitchFactor)
}

export function synthesizeBowserFlame(sampleRate: number, pitchFactor = 1): Float32Array {
  const period = NOISE_PERIODS[0x0f]
  return synthesizeNoise(sampleRate, BOWSER_FLAME_TICKS * FRAME_SECONDS, 0, period, () => period, sample => {
    // The tick that decrements the counter from 1 to 0 immediately silences noise.
    const counter = 0x40 - Math.floor(sample * NTSC_FRAME_RATE / sampleRate)
    return BOWSER_FLAME_VOLUME[(counter >> 1) - 1]
  }, pitchFactor)
}

interface AudioVoice<Cue> {
  buffers: Map<Cue, AudioBuffer>
  source?: AudioBufferSourceNode
}

interface MusicEffectVoice<Cue> extends AudioVoice<Cue | string> {
  playingMusic: boolean
  effectUntil: number
}

function stopVoice(voice: AudioVoice<unknown>, time: number): void {
  voice.source?.stop(time)
  voice.source = undefined
}

function stopMusic(voice: MusicEffectVoice<unknown>, time: number): void {
  if (!voice.playingMusic) return
  stopVoice(voice, time)
  voice.playingMusic = false
}

// The first lookup uses the old index, which reads the byte after each envelope.
const MUSIC_CONTROLS = {
  area: new Uint8Array(9),
  waterEvent: new Uint8Array(41),
  castleClear: new Uint8Array(5),
  hardware: Uint8Array.of(0x82),
}
type MusicEnvelope = keyof typeof MUSIC_CONTROLS

export function loadAudioTablesData(prgRom: Uint8Array): void {
  SHATTER_PERIOD_INDEX.set(prgRom.subarray(0x762b, 0x763b))
  const envBlock = prgRom.subarray(0x7f96, 0x7fea)
  MUSIC_CONTROLS.castleClear.set(envBlock.slice(0, 5).reverse())
  MUSIC_CONTROLS.area.set(envBlock.slice(4, 13).reverse())
  MUSIC_CONTROLS.waterEvent.set(envBlock.slice(12, 53).reverse())
  for (let i = 0; i < 32; i++) BOWSER_FLAME_VOLUME[i] = envBlock[52 + i] & 0x0f
  SHATTER_VOLUME.set(BOWSER_FLAME_VOLUME.subarray(0, 16))
}

function eventEnvelope(track: EventMusicTrack): MusicEnvelope {
  if (track === EndOfCastleMusic) return 'castleClear'
  if (track === DeathMusic || track === AltGameOverMusic) return 'hardware'
  return 'waterEvent'
}

function musicPulseProgram(divider: number, ticks: number, sweep: number, envelope: MusicEnvelope): PulseProgram {
  const controls = MUSIC_CONTROLS[envelope]
  return {
    divider, counter: ticks + 1,
    phases: [
      { frame: 0, control: controls[0], sweep },
      ...Array.from(controls.subarray(1, ticks), (control, index) => ({ frame: index + 1, control })),
    ],
  }
}

function synthesizeTriangleNote(divider: number, ticks: number, control: number, sampleRate: number, pitchFactor = 1): Float32Array {
  const seconds = ticks * FRAME_SECONDS
  const gate = (control & 0x80) !== 0 ? seconds : (control & 0x7f) / QUARTER_FRAME_RATE
  const samples = new Float32Array(Math.round(Math.min(seconds, gate) * sampleRate))
  // pitchFactor < 1 lowers the oscillator only; the gate stays at 1x duration.
  const phaseStep = pitchFactor * CPU_RATE / ((divider + 1) * sampleRate)
  for (let i = 0; i < samples.length; i++) {
    const step = Math.floor(i * phaseStep) & 31
    const level = step < 16 ? 15 - step : step - 16
    const fade = Math.min(1, (samples.length - i - 1) / (sampleRate * 0.002))
    samples[i] = (level / 7.5 - 1) * 0.1 * fade
  }
  return samples
}

interface MusicArea {
  readonly musicTrack: AreaMusicTrack
  readonly awaitingEntranceSetup?: boolean
}

type AudioContextConstructor = typeof AudioContext

function getAudioContextConstructor(): AudioContextConstructor | undefined {
  const g = globalThis as typeof globalThis & { webkitAudioContext?: AudioContextConstructor }
  return g.AudioContext ?? g.webkitAudioContext
}

function createInteractiveAudioContext(AudioContextCtor: AudioContextConstructor): AudioContext {
  try {
    return new AudioContextCtor({ latencyHint: 'interactive' })
  } catch {
    return new AudioContextCtor()
  }
}

export class GameAudio {
  private context?: AudioContext
  private musicArea?: MusicArea
  private areaMusic?: MusicSequencer
  private eventMusic?: MusicSequencer
  private areaEnvelope: MusicEnvelope = 'area'
  private eventEnvelope: MusicEnvelope = 'waterEvent'
  private musicLengthOffset = 0
  private paused = false
  private queuedPause = false
  private resumeTicks = 0
  private deferMusicWrites = false
  private queuedAreaMusic?: GameSoundCues['areaMusic']
  private queuedEventMusic?: EventMusicTrack
  private queuedEffects?: Pick<GameSoundCues, 'squareOne' | 'squareTwo' | 'noise'>
  private nextAudioTick = 0
  private playbackSpeed = 1
  // Buffers are synthesized at this pitch factor (1 / speed) so that
  // resampling them at playbackSpeed restores normal pitch instead of
  // squealing, while their wall-clock duration stays 1/speed of 1x.
  private get pitchFactor(): number { return 1 / this.playbackSpeed }
  private squareTwoLockedUntil = 0
  private squareOnePlayback?: PulsePlayback
  private readonly squareOne: MusicEffectVoice<SquareOneCue> = { buffers: new Map(), playingMusic: false, effectUntil: 0 }
  private readonly squareTwo: MusicEffectVoice<SquareTwoCue> = { buffers: new Map(), playingMusic: false, effectUntil: 0 }
  private readonly triangle: AudioVoice<string> = { buffers: new Map() }
  private readonly noise: MusicEffectVoice<NoiseCue> = { buffers: new Map(), playingMusic: false, effectUntil: 0 }

  constructor(
    private readonly musicTracks?: Readonly<Partial<Record<AreaMusicTrack, MusicData>>>,
    private readonly eventTracks?: Readonly<Partial<Record<Exclude<EventMusicTrack, typeof Silence>, MusicData>>>,
  ) {}

  get eventMusicActive(): boolean {
    return this.eventMusic !== undefined
  }

  get isRunning(): boolean {
    return (this.context?.state as string | undefined) === 'running'
  }

  setPlaybackSpeed(speed: number): void {
    if (!Number.isFinite(speed) || speed <= 0) return
    if (speed === this.playbackSpeed) return
    this.playbackSpeed = speed
    // Rebase only a stale schedule: a tick already in the past would be
    // replaced by now + one scaled frame in step(), so drop it here. A
    // future tick is kept, since scheduling before it would make
    // startVoice stop the previous source at a time in the past.
    if (this.nextAudioTick <= (this.context?.currentTime ?? 0)) this.nextAudioTick = 0
  }

  activate(): Promise<void> {
    const AudioContextCtor = getAudioContextConstructor()
    if (!AudioContextCtor) return Promise.resolve()
    const context = this.context ??= createInteractiveAudioContext(AudioContextCtor)
    if ((context.state as string) === 'running') return Promise.resolve()
    // Play a 1-sample silent buffer synchronously inside the user-gesture stack
    // so Mobile Safari wakes its hardware audio output pipeline immediately.
    try {
      const silent = context.createBuffer(1, 1, context.sampleRate || 22050)
      const source = context.createBufferSource()
      source.buffer = silent
      source.connect(context.destination)
      source.start(0)
    } catch {}
    if (typeof context.resume === 'function') {
      return context.resume().catch(() => {})
    }
    return Promise.resolve()
  }

  /**
   * Bounds `nextAudioTick` to `context.currentTime` once per animation frame so
   * CoreAudio startup stalls or clock skew on Mobile Safari cannot accumulate
   * multi-second scheduling latency.
   */
  syncRealtimeClock(): void {
    const context = this.context
    if (!context || (context.state as string) !== 'running') {
      this.nextAudioTick = 0
      return
    }
    const now = context.currentTime
    const frameSeconds = FRAME_SECONDS / this.playbackSpeed
    const maxLead = frameSeconds * 2.5
    if (this.nextAudioTick > now + maxLead) {
      const rebased = now + frameSeconds
      const shift = this.nextAudioTick - rebased
      this.nextAudioTick = rebased
      if (this.squareOne.effectUntil > now) this.squareOne.effectUntil = Math.max(now, this.squareOne.effectUntil - shift)
      if (this.squareTwo.effectUntil > now) this.squareTwo.effectUntil = Math.max(now, this.squareTwo.effectUntil - shift)
      if (this.squareTwoLockedUntil > now) this.squareTwoLockedUntil = Math.max(now, this.squareTwoLockedUntil - shift)
      if (this.noise.effectUntil > now) this.noise.effectUntil = Math.max(now, this.noise.effectUntil - shift)
      if (this.squareOnePlayback) this.squareOnePlayback.start -= shift
    }
  }

  transferAudioContextFrom(previous: GameAudio): void {
    const context = previous.context
    if (!context) return
    const now = context.currentTime
    stopVoice(previous.triangle, now)
    for (const voice of [previous.squareOne, previous.squareTwo, previous.noise]) {
      stopVoice(voice, now)
      voice.playingMusic = false
      voice.effectUntil = 0
    }
    previous.squareOnePlayback = undefined
    previous.squareTwoLockedUntil = 0
    previous.context = undefined
    this.context = context
    this.nextAudioTick = 0
    this.playbackSpeed = previous.playbackSpeed
    this.squareTwoLockedUntil = 0
    this.squareOnePlayback = undefined
  }

  step(cues?: GameSoundCues, musicArea?: MusicArea, gamePaused = false): void {
    const musicEnabled = this.musicTracks !== undefined || this.eventTracks !== undefined
    // The sound pass consumes the pause state queued by the previous input tick.
    const paused = this.queuedPause
    this.queuedPause = gamePaused
    const pauseChanged = this.paused !== paused
    const pauseAudio = paused || pauseChanged || this.resumeTicks > 0
    const context = (this.context?.state as string | undefined) === 'running' ? this.context : undefined
    if (!context) this.nextAudioTick = 0
    const now = context?.currentTime ?? 0
    // Catch-up gameplay ticks occupy separate audio frames, even when they queue no sound.
    // At playback speed > 1 each frame is proportionally shorter, so the
    // scheduled ticks stay in step with the accelerated gameplay instead of
    // queueing up at 1x spacing and overrunning the audio clock.
    const frameSeconds = FRAME_SECONDS / this.playbackSpeed
    const start = this.nextAudioTick > now ? this.nextAudioTick : now + frameSeconds
    if (context) this.nextAudioTick = start + frameSeconds

    const queueSound = cues?.queueForNextSoundPass === true
    const queueMusic = queueSound && (cues.areaMusic !== undefined || cues.eventMusic !== undefined)
    const deferEffects = queueSound || this.queuedEffects !== undefined
    const effects = deferEffects ? this.queuedEffects : cues
    const hasNewEffects = cues?.squareOne !== undefined || cues?.squareTwo !== undefined || cues?.noise !== undefined
    this.queuedEffects = deferEffects && hasNewEffects ? cues : undefined

    const areaChanged = musicEnabled && !queueMusic && !cues?.holdAreaMusic && musicArea !== this.musicArea
    const areaRevealed = this.musicTracks !== undefined && musicArea !== undefined && areaChanged
    if (pauseAudio) {
      this.queuedAreaMusic = cues?.areaMusic ?? (areaRevealed ? musicArea.musicTrack : this.queuedAreaMusic)
      this.queuedEventMusic = cues?.eventMusic ?? this.queuedEventMusic
      if (areaRevealed) this.musicArea = musicArea
      if (pauseChanged) {
        this.paused = paused
        this.resumeTicks = paused ? 0 : PAUSE_PROGRAM.counter - 1
        if (context) {
          stopVoice(this.triangle, start)
          for (const voice of [this.squareOne, this.squareTwo, this.noise]) {
            stopVoice(voice, start)
            voice.playingMusic = false
            voice.effectUntil = 0
          }
          this.playVoice(context, start, this.squareOne, 'pause', (_, rate) => synthesizePulse(PAUSE_PROGRAM, rate, 1, [], this.pitchFactor))
        }
        this.squareTwoLockedUntil = 0
        this.squareOnePlayback = undefined
      } else if (this.resumeTicks > 0) {
        if (--this.resumeTicks === 0) this.deferMusicWrites = true
      }
      return
    }

    const initializingArea = cues?.areaMusic === Silence
    const deferMusic = this.deferMusicWrites || initializingArea || queueMusic
    const queuedReveal = areaRevealed && (deferMusic || musicArea.awaitingEntranceSetup) ? musicArea.musicTrack : undefined
    const selectAreaNow = areaChanged && queuedReveal === undefined && !initializingArea
    // Drain the retained queues before writes from this gameplay tick can replace them.
    const requestedArea = deferMusic ? this.queuedAreaMusic : cues?.areaMusic
    const event = deferMusic ? this.queuedEventMusic : cues?.eventMusic
    this.queuedAreaMusic = deferMusic ? cues?.areaMusic ?? queuedReveal : queuedReveal
    this.queuedEventMusic = deferMusic ? cues?.eventMusic : undefined
    this.deferMusicWrites = this.queuedAreaMusic !== undefined || this.queuedEventMusic !== undefined

    const areaRequested = requestedArea === Silence ? musicEnabled
      : requestedArea !== undefined && this.musicTracks !== undefined
        && (requestedArea !== StarPowerMusic || this.musicTracks[requestedArea] !== undefined)
    const eventData = event === undefined || event === Silence ? undefined : this.eventTracks?.[event]
    const eventRequested = musicEnabled && (event === Silence || eventData !== undefined)
    // Don't acknowledge a new area before its sound pass, or on the pass that silences it.
    if (!queueMusic && (event !== Silence || musicArea === undefined || !selectAreaNow)) this.musicArea = musicArea

    let undergroundLoaded = false
    if (eventRequested) {
      if (event !== TimeRunningOutMusic || this.eventMusic || this.areaMusic?.finished) this.areaMusic = undefined
      this.musicLengthOffset = event === TimeRunningOutMusic ? 8 : 0
      if (event !== undefined) this.eventEnvelope = eventEnvelope(event)
      this.eventMusic = eventData
        ? new MusicSequencer(eventData, event === VictoryMusic ? 0 : null, this.musicLengthOffset,
          event === EndOfCastleMusic ? 'castle-clear' : event !== undefined && (event & 0x6e) !== 0 ? 'long-notes' : 'normal')
        : undefined
    } else if (selectAreaNow || areaRequested) {
      const track = areaRequested ? requestedArea : musicArea?.musicTrack
      const data = track === undefined || track === Silence ? undefined : this.musicTracks?.[track]
      undergroundLoaded = track === UndergroundMusic && data !== undefined
      this.eventMusic = undefined
      this.areaEnvelope = track === WaterMusic ? 'waterEvent' : 'area'
      this.areaMusic = data
        ? new MusicSequencer(data, track === PipeIntroMusic ? null : track === GroundMusic ? 1 : 0, this.musicLengthOffset,
          track === CastleMusic || track === WaterMusic ? 'long-notes' : track === UndergroundMusic ? 'shared' : 'normal',
          track !== undefined && (track & 0xf3) !== 0)
        : undefined
    }

    const sequence = this.eventMusic ?? this.areaMusic
    let notes = sequence?.step()
    if (this.eventMusic?.finished) {
      this.eventMusic = undefined
      this.areaMusic?.resumeAfterWarning(this.musicLengthOffset)
      notes = this.areaMusic?.step()
    }
    if (!context || (!effects && !musicEnabled)) return
    if (selectAreaNow || areaRequested || eventRequested || notes?.sectionStarted || sequence?.finished) {
      stopMusic(this.squareOne, start)
      stopMusic(this.squareTwo, start)
      stopVoice(this.triangle, start)
      stopMusic(this.noise, start)
    }
    const squareOneEffect = effects?.squareOne
    if (squareOneEffect !== undefined) {
      this.playSquareOneEffect(context, start, squareOneEffect)
    }
    const effect = effects?.squareTwo
    if (effect !== undefined && start >= this.squareTwoLockedUntil - 1e-9) {
      this.playVoice(context, start, this.squareTwo, effect, (_, rate) => synthesizeSquareTwoCue(effect, rate, this.pitchFactor))
      this.squareTwo.playingMusic = false
      this.squareTwo.effectUntil = start + (SQUARE_TWO_PROGRAMS[effect].counter - 1) * frameSeconds
      if (effect === Sfx_ExtraLife) {
        // The 1-UP handler ignores the queue even on the tick it stops the voice.
        this.squareTwoLockedUntil = this.squareTwo.effectUntil + frameSeconds
      }
    }
    const deathLoaded = event === DeathMusic && eventData !== undefined
    if (deathLoaded || undergroundLoaded) {
      stopVoice(this.squareOne, start)
      this.squareOne.effectUntil = 0
      this.squareOnePlayback = undefined
    }
    if (deathLoaded) {
      // The APU stops square 2, but its effect buffer still gates music writes.
      stopVoice(this.squareTwo, start)
    }
    const envelope = this.eventMusic ? this.eventEnvelope : this.areaEnvelope
    if (notes?.squareOne?.writesControl && start < this.squareOne.effectUntil - 1e-9) {
      this.writeSquareOneEffectControl(context, start, notes.squareOne.sweep)
    }
    this.playMusicNote(context, start, this.squareOne, notes?.squareOne, 1, notes?.squareOne?.sweep ?? 0x7f, envelope)
    this.playMusicNote(context, start, this.squareTwo, notes?.squareTwo, 2, 0x7f, envelope)
    if (notes?.triangle) {
      const { divider, ticks, linearControl } = notes.triangle
      if (divider === null || linearControl === 0) stopVoice(this.triangle, start)
      else this.playVoice(context, start, this.triangle, `${divider}:${ticks}:${linearControl}`, (_, rate) =>
        synthesizeTriangleNote(divider, ticks, linearControl, rate, this.pitchFactor))
    }
    if (effects?.noise !== undefined) {
      const flame = effects.noise === Sfx_BowserFlame
      this.playVoice(context, start, this.noise, effects.noise, (_, rate) => (flame ? synthesizeBowserFlame : synthesizeBrickShatter)(rate, this.pitchFactor))
      this.noise.playingMusic = false
      this.noise.effectUntil = start + (flame ? BOWSER_FLAME_TICKS : SHATTER_TICKS) * frameSeconds
    }
    if (notes?.noise && start >= this.noise.effectUntil - 1e-9) {
      const { beat, ticks } = notes.noise
      if (beat === 'rest') stopMusic(this.noise, start)
      else {
        const period = NOISE_PERIODS[beat === 'strong' ? 0x0c : 0x03]
        // Length register $18 or $58 selects 2 or 10 APU half-frame clocks.
        const seconds = Math.min(ticks * FRAME_SECONDS, (beat === 'long' ? 10 : 2) * 2 / QUARTER_FRAME_RATE)
        this.playVoice(context, start, this.noise, `${beat}:${ticks}`, (_, rate) =>
          synthesizeNoise(rate, seconds, 0, period, () => period, () => 12, this.pitchFactor))
        this.noise.playingMusic = true
      }
    }
  }

  private playSquareOneEffect(context: AudioContext, start: number, cue: SquareOneCue): void {
    const program = SQUARE_ONE_PROGRAMS[cue]
    const previous = this.squareOnePlayback
    // Elapsed is in buffer (1x) frames: wall time scaled back by the speed.
    const elapsed = previous ? (start - previous.start) * NTSC_FRAME_RATE * this.playbackSpeed : 0
    if (cue === Sfx_PipeDown_Injury && this.squareOne.source && previous && elapsed < previous.program.counter - 1 - 1e-9) {
      // The new handler owns the counter immediately but does not write a tone until tick 3.
      const [initial, ...phases] = previous.program.phases
      const continued: PulsePlayback = {
        start: previous.start,
        program: {
          divider: previous.program.divider,
          counter: elapsed + program.counter,
          phases: [initial, ...phases.filter(phase => phase.frame < elapsed - 1e-9),
            ...program.phases.slice(1).map(phase => ({ ...phase, frame: phase.frame + elapsed }))],
        },
        controlWrites: previous.controlWrites,
      }
      this.squareOnePlayback = continued
      this.renderSquareOneRemainder(context, start, continued)
    } else {
      this.playVoice(context, start, this.squareOne, cue, (_, rate) => synthesizeSquareOneCue(cue, rate, this.pitchFactor))
      this.squareOnePlayback = { program, start, controlWrites: [] }
    }
    this.squareOne.playingMusic = false
    this.squareOne.effectUntil = start + (program.counter - 1) * (FRAME_SECONDS / this.playbackSpeed)
  }

  private writeSquareOneEffectControl(context: AudioContext, start: number, sweep: number): void {
    const playback = this.squareOnePlayback
    if (!playback) return
    playback.controlWrites.push({ frame: (start - playback.start) * NTSC_FRAME_RATE * this.playbackSpeed, control: 0x83, sweep })
    this.renderSquareOneRemainder(context, start, playback)
  }

  private renderSquareOneRemainder(context: AudioContext, start: number, playback: PulsePlayback): void {
    const waveform = synthesizePulse(playback.program, context.sampleRate, 1, playback.controlWrites, this.pitchFactor)
    const buffer = context.createBuffer(1, Math.max(1, waveform.length), context.sampleRate)
    buffer.getChannelData(0).set(waveform)
    // The offset is in buffer seconds, so wall time must be scaled back by speed.
    const offset = Math.max(0, (start - playback.start) * this.playbackSpeed)
    if (offset >= buffer.duration) return
    this.startVoice(context, start, this.squareOne, buffer, offset)
  }

  private playMusicNote(
    context: AudioContext, start: number, voice: MusicEffectVoice<SquareOneCue | SquareTwoCue>,
    note: MusicNote | undefined, channel: 1 | 2, sweep: number,
    envelope: MusicEnvelope,
  ): void {
    if (!note || start < voice.effectUntil - 1e-9) return
    const { divider, ticks } = note
    if (divider === null) {
      stopMusic(voice, start)
      return
    }
    const program = musicPulseProgram(divider, ticks, sweep, envelope)
    this.playVoice(context, start, voice, `${divider}:${ticks}:${sweep}:${envelope}`, (_, rate) => synthesizePulse(program, rate, channel, [], this.pitchFactor))
    if (channel === 1) this.squareOnePlayback = { program, start, controlWrites: [] }
    voice.playingMusic = true
  }

  private playVoice<Cue>(
    context: AudioContext, start: number, voice: AudioVoice<Cue>, cue: Cue,
    synthesize: (cue: Cue, sampleRate: number) => Float32Array,
  ): void {
    // Buffers are synthesized at the current pitch factor, so cache per speed:
    // a 1x buffer resampled at 4x would squeal, and a 4x buffer at 1x would drone.
    const key = `${cue}@${this.playbackSpeed}` as Cue
    let buffer = voice.buffers.get(key)
    if (!buffer) {
      const waveform = synthesize(cue, context.sampleRate)
      buffer = context.createBuffer(1, Math.max(1, waveform.length), context.sampleRate)
      buffer.getChannelData(0).set(waveform)
      voice.buffers.set(key, buffer)
    }

    this.startVoice(context, start, voice, buffer)
  }

  private startVoice(
    context: AudioContext, start: number, voice: AudioVoice<unknown>, buffer: AudioBuffer, offset = 0,
  ): void {
    try { voice.source?.stop(start) } catch {}
    const source = context.createBufferSource()
    source.buffer = buffer
    // Buffers are synthesized at pitchFactor = 1/speed, so resampling them at
    // the playback speed restores normal pitch while each effect's wall-clock
    // duration stays proportional to its frame count.
    source.playbackRate.value = this.playbackSpeed
    source.connect(context.destination)
    source.onended = () => {
      source.disconnect()
      if (voice.source === source) voice.source = undefined
    }
    source.start(start, offset)
    voice.source = source
  }
}
