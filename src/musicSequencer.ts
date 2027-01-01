/**
 * Four-channel SMB1 music sequencer (`ProcessMusicQueue` / `HandleSquare2Music` /
 * `HandleSquare1Music` / `HandleTriangleMusic` / `HandleNoiseMusic` in
 * `docs/SMBDIS_ASM.txt`).
 */
export interface MusicData {
  // Ordered offsets into six-byte headers; pad absent channel offsets with zero.
  headerOrder: Uint8Array
  headers: Uint8Array
  data: Uint8Array
  noteLengths: Uint8Array
  frequencyRegisters: Uint8Array
}

export interface MusicNote {
  divider: number | null
  ticks: number
}

export interface MusicFrame {
  sectionStarted: boolean
  squareOne?: MusicNote & { sweep: number; writesControl: boolean }
  squareTwo?: MusicNote
  triangle?: MusicNote & { linearControl: number }
  noise?: { beat: 'short' | 'strong' | 'long' | 'rest'; ticks: number }
}

export type TriangleMode = 'normal' | 'shared' | 'long-notes' | 'castle-clear'

function packedLengthIndex(value: number): number {
  return ((value & 1) << 2) | (value >> 6)
}

function readByte(bytes: Uint8Array, offset: number, table: string): number {
  const value = bytes[offset]
  if (value === undefined) throw new RangeError(`Music: ${table} offset ${offset} is out of bounds`)
  return value
}

export class MusicSequencer {
  private section = 0
  private lengthBase = 0
  private address = 0
  private offset = 0
  private noteLength = 0
  private remaining = 1
  private sectionStarted = false
  private squareOneOffset = 0
  private squareOneRemaining = 1
  private squareOneSweep = 0x7f
  private triangleOffset = 0
  private triangleEnabled = false
  private triangleRemaining = 1
  private triangleLength = 0
  private triangleControl = 0
  private triangleDivider: number | null = null
  private noiseStart = 0
  private noiseOffset = 0
  private noiseRemaining = 1

  constructor(
    private readonly music: MusicData, private readonly loopFrom: number | null,
    private lengthOffset = 0,
    private readonly triangleMode: TriangleMode = 'normal',
    private readonly noiseEnabled = false,
  ) {
    if (music.headerOrder.length === 0 || (loopFrom !== null && (!Number.isInteger(loopFrom)
      || loopFrom < 0 || loopFrom >= music.headerOrder.length))) {
      throw new RangeError('Music has no header at the requested loop position')
    }
    this.loadHeader()
  }

  get finished(): boolean {
    return this.section === this.music.headerOrder.length
  }

  resumeAfterWarning(lengthOffset: number): void {
    // Ground music advances to the next header; other area tracks reload their first.
    this.section = this.loopFrom === 1 && this.section + 1 < this.music.headerOrder.length ? this.section + 1 : this.loopFrom ?? 0
    this.lengthOffset = lengthOffset
    this.remaining = 1
    this.loadHeader()
  }

  step(): MusicFrame | undefined {
    if (this.finished) return undefined
    const squareTwo = this.stepSquareTwo()
    if (this.finished) return undefined
    const squareOne = this.stepSquareOne()
    const triangle = this.stepTriangle()
    const noise = this.stepNoise()
    const sectionStarted = this.sectionStarted
    this.sectionStarted = false
    if (sectionStarted || squareOne || squareTwo || triangle || noise) return { sectionStarted, squareOne, squareTwo, triangle, noise }
  }

  private stepSquareTwo(): MusicNote | undefined {
    if (--this.remaining !== 0) return undefined
    let note = this.readStream()
    if (note === 0) {
      if (++this.section === this.music.headerOrder.length) {
        if (this.loopFrom === null) return undefined
        this.section = this.loopFrom
      }
      this.loadHeader()
      note = this.readStream()
      if (note === 0) throw new RangeError('Square-2 music section cannot be empty')
    }
    if ((note & 0x80) !== 0) {
      this.noteLength = this.readLength(note & 7)
      note = this.readStream()
      if (note === 0 || (note & 0x80) !== 0) throw new RangeError('Square-2 music length must be followed by a note or rest')
    }
    if (this.noteLength === 0) throw new RangeError('Square-2 music note has no positive length')
    this.remaining = this.noteLength
    return { divider: this.readDivider(note), ticks: this.noteLength }
  }

  private stepSquareOne(): MusicFrame['squareOne'] {
    if (this.squareOneOffset === 0 || --this.squareOneRemaining !== 0) return undefined
    let writesControl = false
    for (let read = 0; read < 256; read++) {
      const packed = this.readStreamAt(this.squareOneOffset)
      this.squareOneOffset = (this.squareOneOffset + 1) & 0xff
      if (packed === 0) {
        this.squareOneSweep = 0x94
        writesControl = true
        continue
      }
      const ticks = this.readLength(packedLengthIndex(packed))
      this.squareOneRemaining = ticks
      return { divider: this.readDivider(packed & 0x3e), ticks, sweep: this.squareOneSweep, writesControl }
    }
    throw new RangeError('Square-1 music stream has no note after its control bytes')
  }

  private stepNoise(): MusicFrame['noise'] {
    if (this.noiseStart === 0 || --this.noiseRemaining !== 0) return undefined
    let packed = this.readStreamAt(this.noiseOffset)
    if (packed === 0) {
      this.noiseOffset = this.noiseStart
      packed = this.readStreamAt(this.noiseOffset)
      if (packed === 0) throw new RangeError('Noise music section cannot have an empty beat loop')
    }
    this.noiseOffset = (this.noiseOffset + 1) & 0xff
    const ticks = this.readLength(packedLengthIndex(packed))
    this.noiseRemaining = ticks
    const kind = packed & 0x3e
    return { ticks, beat: kind === 0x30 ? 'long' : kind === 0x20 ? 'strong' : (kind & 0x10) !== 0 ? 'short' : 'rest' }
  }

  private stepTriangle(): MusicFrame['triangle'] {
    if (!this.triangleEnabled || --this.triangleRemaining !== 0) return undefined
    let note = this.readTriangleByte()
    if ((note & 0x80) !== 0) {
      this.triangleLength = this.readLength(note & 7)
      this.triangleControl = 0x1f
      note = this.readTriangleByte()
      if ((note & 0x80) !== 0) throw new RangeError('Triangle music length must be followed by a note or stop')
    }
    if (note === 0) {
      // Loading control zero leaves the note counter at zero, so it wraps on the next tick.
      this.triangleRemaining = 256
      this.triangleControl = 0
      return { divider: null, ticks: 256, linearControl: 0 }
    }
    if (this.triangleLength === 0) throw new RangeError('Triangle music note has no positive length')
    this.triangleRemaining = this.triangleLength
    if (this.triangleMode === 'long-notes' || this.triangleMode === 'castle-clear') {
      this.triangleControl = this.triangleLength >= 0x12 ? 0xff : this.triangleMode === 'castle-clear' ? 0x0f : 0x1f
    }
    // A zero frequency low byte skips the timer write, unlike a literal stream zero.
    this.triangleDivider = this.readDivider(note) ?? this.triangleDivider
    return { divider: this.triangleDivider, ticks: this.triangleLength, linearControl: this.triangleControl }
  }

  private readLength(index: number): number {
    const ticks = readByte(this.music.noteLengths, (this.lengthBase + index + this.lengthOffset) & 0xff, 'note length')
    if (ticks === 0) throw new RangeError('Music note has no positive length')
    return ticks
  }

  private readDivider(note: number): number | null {
    const registers = this.music.frequencyRegisters
    const low = readByte(registers, note + 1, 'frequency')
    return low === 0 ? null : ((readByte(registers, note, 'frequency') & 7) << 8) | low
  }

  private loadHeader(): void {
    const { headers, headerOrder } = this.music
    const offset = headerOrder[this.section]
    this.lengthBase = readByte(headers, offset, 'header')
    this.address = readByte(headers, offset + 1, 'header') | (readByte(headers, offset + 2, 'header') << 8)
    this.offset = 0
    this.sectionStarted = true
    this.squareOneOffset = readByte(headers, offset + 4, 'square-1 header')
    this.squareOneRemaining = 1
    this.squareOneSweep = 0x7f
    this.triangleOffset = readByte(headers, offset + 3, 'triangle header')
    // The underground header shares the square-2 bytes with triangle. Other zero offsets omit it.
    this.triangleEnabled = this.triangleOffset !== 0 || this.triangleMode === 'shared'
    this.triangleRemaining = 1
    this.triangleControl = 0
    this.triangleDivider = null
    this.noiseStart = this.noiseEnabled ? readByte(headers, offset + 5, 'noise header') : 0
    this.noiseOffset = this.noiseStart
    this.noiseRemaining = 1
  }

  private readStream(): number {
    const value = this.readStreamAt(this.offset)
    this.offset = (this.offset + 1) & 0xff
    return value
  }

  private readStreamAt(offset: number): number {
    return readByte(this.music.data, (this.address + offset) & 0xffff, 'stream')
  }

  private readTriangleByte(): number {
    const value = this.readStreamAt(this.triangleOffset)
    this.triangleOffset = (this.triangleOffset + 1) & 0xff
    return value
  }
}
