import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AreaType } from '../../src/areaParser'
import { registerAreaData, resolveAreaData } from '../../src/areaPointer'
import { Sfx_BigJump, Sfx_Blast, Sfx_BowserFall, Sfx_BowserFlame, Sfx_BrickShatter, Sfx_Bump, Sfx_CoinGrab, Sfx_EnemySmack, Sfx_EnemyStomp, Sfx_ExtraLife, Sfx_Fireball, Sfx_Flagpole, Sfx_GrowPowerUp, Sfx_PipeDown_Injury, Sfx_PowerUpGrab, Sfx_SmallJump, Sfx_TimerTick } from '../../src/constants/bitmasks'
import { AltGameOverMusic, CastleMusic, CloudMusic, DeathMusic, EndOfCastleMusic, EndOfLevelMusic, GameOverMusic, GroundMusic, PipeIntroMusic, Silence, StarPowerMusic, TimeRunningOutMusic, UndergroundMusic, VictoryMusic, WaterMusic } from '../../src/constants/bitmasks'
import { Sfx_GrowVine } from '../../src/constants/bitmasks'
import { A_Button, Down_Dir, Start_Button } from '../../src/constants/gameConstants'
import { Bowser } from '../../src/constants/enemyIds'
import { NTSC_FRAME_RATE } from '../../src/constants/gameTimers'
import { PlayerState } from '../../src/player'
import { GameAudio, synthesizeBowserFlame, synthesizeBrickShatter, synthesizeSquareOneCue, synthesizeSquareTwoCue } from '../../src/gameAudio'
import { MusicSequencer } from '../../src/musicSequencer'
import { areaMusicTracks, eventMusicTracks } from '../../src/constants/musicData'
import { WorldOneGame } from '../../src/worldOneGame'
import { recordAudioSources } from './helpers'

function pulsePitch(samples: Float32Array, sampleRate: number, start: number, end: number): number {
  const edges: number[] = []
  for (let i = Math.round(start * sampleRate); i < Math.round(end * sampleRate); i++) {
    if (samples[i - 1] <= 0 && samples[i] > 0) edges.push(i)
  }
  assert.ok(edges.length > 2)
  return (edges.length - 1) * sampleRate / (edges[edges.length - 1] - edges[0])
}

const percussionTrack = {
  headerOrder: Uint8Array.of(0, 0), headers: Uint8Array.of(0, 0, 0, 0, 0, 3),
  data: Uint8Array.of(0x82, 2, 0, 0x10, 0x20, 0x30, 0x01, 0),
  noteLengths: Uint8Array.of(4, 0, 64, 0, 4),
  frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
}

test('accepted jumps play one size-specific cue on the next pass without repeating on held A', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const game = new WorldOneGame(resolveAreaData(0, 0))
  let audioTick = 0
  const step = (buttons = 0) => {
    const cue = game.step(buttons)
    audio.step(cue)
    audioTick++
    return cue
  }
  assert.equal(step(), undefined)
  assert.equal(step(A_Button)?.squareOne, Sfx_SmallJump)
  assert.equal(sounds.length, 0)
  assert.equal(step(), undefined)
  for (let frame = 0; frame < 60; frame++) assert.equal(step(A_Button), undefined)

  step()
  game.attempt.player.growFromMushroom()
  for (let frame = 0; frame < 59; frame++) assert.equal(step(frame === 0 ? A_Button : 0), undefined)
  assert.equal(step(A_Button)?.squareOne, Sfx_BigJump)
  const bigJump = audioTick
  assert.equal(sounds.length, 1)
  assert.equal(step(A_Button), undefined)
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [3, bigJump + 1])
  assert.notEqual(sounds[0].buffer, sounds[1].buffer)
})

test('an accepted swim stroke moves immediately and uses the stomp sound on the next pass', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), areaType: AreaType.Water,
    objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
  })
  const { player } = game.attempt
  Object.assign(player, { x: 64, y: 112, state: PlayerState.Jumping, ySpeed: 0 })
  const stroke = game.step(A_Button)
  audio.step(stroke)
  assert.deepEqual([stroke?.squareOne, player.y, sounds.length], [Sfx_EnemyStomp, 110, 0])
  const held = game.step(A_Button)
  audio.step(held)
  assert.equal(held?.squareOne, undefined)
  assert.equal(player.y, 109)
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [2])
})

test('the first World 1-1 coin block plays the bump and coin on the pass after its paying hit', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const game = new WorldOneGame(resolveAreaData(0, 0))
  const { player } = game.attempt
  game.attempt.scrollX = 127
  player.x = 248
  game.attempt.spriteX = 121
  const cues = []
  for (let frame = 1; frame <= 49; frame++) {
    const sound = game.step(frame <= 10 || frame >= 39 ? A_Button : 0)
    audio.step(sound)
    if (sound !== undefined) cues.push([frame, sound.squareOne, sound.squareTwo])
  }
  assert.deepEqual(cues, [
    [1, Sfx_SmallJump, undefined], [10, Sfx_Bump, Sfx_CoinGrab],
    [39, Sfx_SmallJump, undefined], [48, Sfx_Bump, undefined],
  ])
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [2, 11, 11, 40, 49])
  assert.deepEqual([game.coins, game.score], [1, 200])
})

test('head bumps replace the jump on the next pass; a shatter preserves it and a vine stays silent', async t => {
  const sounds = recordAudioSources(t)
  for (const [metatile, big, pulse, score, starts] of [
    [0xc4, false, Sfx_Bump, 0, [2]],
    [0x51, false, Sfx_Bump, 0, [2]],
    [0x26, false, Sfx_SmallJump, 0, [2]],
    [0x51, true, Sfx_BigJump, 50, [2, 2]],
  ] as const) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff),
    })
    Object.assign(game.attempt.player, { x: 32, big })
    game.attempt['parser'].blockBuffer.setMetatile(2, 9, metatile)
    const audio = new GameAudio()
    await audio.activate()
    const firstSound = sounds.length
    const hit = game.step(A_Button)
    assert.deepEqual([hit?.squareOne, hit?.noise, game.score, game.hudScore],
      [pulse, big ? Sfx_BrickShatter : undefined, score, 0])
    audio.step(hit)
    audio.step(game.step())
    assert.equal(game.hudScore, score)
    assert.deepEqual(sounds.slice(firstSound).map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), starts)
  }
})

test('square-1 jump, bump, and fireball waveforms sweep at their own pitches and durations', () => {
  const sampleRate = 48000
  const pitch = (samples: Float32Array, start: number, end: number) => pulsePitch(samples, sampleRate, start, end)
  for (const [cue, low, high] of [[Sfx_SmallJump, 430, 445], [Sfx_BigJump, 285, 300]] as const) {
    const samples = synthesizeSquareOneCue(cue, sampleRate)
    const onset = pitch(samples, 0.008, 0.04)
    assert.ok(onset > low && onset < high)
    assert.ok(pitch(samples, 0.46, 0.54) > onset * 1.8)
    assert.ok(Math.abs(samples.length / sampleRate - 0.649) < 0.001)
    assert.equal(Math.abs(samples[samples.length - 1]), 0)
  }
  const bump = synthesizeSquareOneCue(Sfx_Bump, sampleRate)
  const onset = pitch(bump, 0.001, 0.025)
  const falling = pitch(bump, 0.04, 0.065)
  assert.ok(onset > 175 && onset < 195 && falling < onset)
  assert.ok(pitch(bump, 0.09, 0.14) > falling)
  assert.ok(Math.abs(bump.length / sampleRate - 0.15) < 0.001)
  assert.equal(Math.abs(bump[bump.length - 1]), 0)

  const fireball = synthesizeSquareOneCue(Sfx_Fireball, sampleRate)
  const earlyThrow = pitch(fireball, 0.012, 0.027)
  assert.ok(earlyThrow > 400 && earlyThrow < 455)
  assert.ok(pitch(fireball, 0.049, 0.061) > earlyThrow * 4)
  assert.ok(Math.abs(fireball.length / sampleRate - 0.0666) < 0.001)
  assert.equal(Math.abs(fireball[fireball.length - 1]), 0)
})

test('the flagpole slide sweeps from a low tone to a high tone over 63 ticks', () => {
  const sampleRate = 48000
  const samples = synthesizeSquareOneCue(Sfx_Flagpole, sampleRate)
  const opening = pulsePitch(samples, sampleRate, 0.001, 0.027)
  const middle = pulsePitch(samples, sampleRate, 0.45, 0.51)
  const ending = pulsePitch(samples, sampleRate, 0.93, 1.02)
  assert.ok(opening > 210 && opening < 250)
  assert.ok(middle > opening * 2 && ending > middle * 2)
  assert.ok(Math.abs(samples.length / sampleRate - 63 / NTSC_FRAME_RATE) < 1 / sampleRate)
})

test('the pipe and injury cue has a silent lead-in and six falling pitch sweeps', () => {
  const sampleRate = 48000
  const samples = synthesizeSquareOneCue(Sfx_PipeDown_Injury, sampleRate)
  const tick = 1 / NTSC_FRAME_RATE
  const silence = (start: number, end: number) =>
    samples.subarray(Math.ceil(start * tick * sampleRate), Math.ceil(end * tick * sampleRate))
      .every(sample => sample === 0)
  for (const [start, end] of [[0, 3], [18, 19], [34, 35]]) assert.ok(silence(start, end))
  for (const frame of [3, 7, 19, 23, 35, 39]) {
    const start = frame * tick
    assert.ok(pulsePitch(samples, sampleRate, start + 0.001, start + 0.014) > 800)
    const later = (frame + 3) * tick
    assert.ok(pulsePitch(samples, sampleRate, later + 0.001, later + 0.015) < 450)
  }
  assert.ok(Math.abs(samples.length / sampleRate - 46 * tick) < 1 / sampleRate)
})

test('the square-2 coin cue changes pitch after five ticks without sweeping or restarting its envelope', () => {
  const sampleRate = 48000
  const samples = synthesizeSquareTwoCue(Sfx_CoinGrab, sampleRate)
  for (const [start, end, hz] of [[0.008, 0.03, 981], [0.072, 0.082, 981], [0.086, 0.101, 1316], [0.65, 0.72, 1316]]) {
    assert.ok(Math.abs(pulsePitch(samples, sampleRate, start, end) - hz) < 4)
  }
  const peak = (start: number, end: number) => Math.max(...samples.subarray(start * sampleRate, end * sampleRate))
  assert.equal(peak(0.072, 0.082), peak(0.086, 0.098))
  assert.ok(peak(0.65, 0.72) < peak(0.086, 0.098))
  assert.ok(Math.abs(samples.length / sampleRate - 0.865) < 0.001)
})

test('the castle timer cue keeps a single pitch for five ticks', () => {
  const sampleRate = 48000
  const samples = synthesizeSquareTwoCue(Sfx_TimerTick, sampleRate)
  assert.ok(Math.abs(samples.length / sampleRate - 5 / NTSC_FRAME_RATE) < 1 / sampleRate)
  for (const [start, end] of [[0.003, 0.02], [0.063, 0.08]]) {
    assert.ok(Math.abs(pulsePitch(samples, sampleRate, start, end) - 981) < 4)
  }
})

test('the firework blast sweeps downward twice before its timer overflow mutes it', () => {
  const sampleRate = 48000
  const samples = synthesizeSquareTwoCue(Sfx_Blast, sampleRate)
  const first = pulsePitch(samples, sampleRate, 0.002, 0.026)
  const beforeSwitch = pulsePitch(samples, sampleRate, 0.095, 0.131)
  const afterSwitch = pulsePitch(samples, sampleRate, 0.135, 0.156)
  const second = pulsePitch(samples, sampleRate, 0.175, 0.205)
  assert.ok(first > 130 && first < 150 && beforeSwitch < first * 0.8)
  assert.ok(afterSwitch > 275 && afterSwitch < 300 && second < afterSwitch * 0.8)
  assert.ok(samples.subarray(0.30 * sampleRate, 0.34 * sampleRate).some(sample => sample !== 0))
  assert.ok(samples.subarray(0.40 * sampleRate).every(sample => sample === 0))
  assert.ok(Math.abs(samples.length / sampleRate - 31 / NTSC_FRAME_RATE) < 1 / sampleRate)
})

test('the Bowser fall cue restarts at a lower pitch for its final seven audible ticks', () => {
  const sampleRate = 48000
  const samples = synthesizeSquareTwoCue(Sfx_BowserFall, sampleRate)
  const restart = 48 / NTSC_FRAME_RATE
  const onset = pulsePitch(samples, sampleRate, 0.002, 0.027)
  const tail = pulsePitch(samples, sampleRate, restart + 0.002, restart + 0.038)
  assert.ok(onset > 270 && onset < 310)
  assert.ok(tail > 130 && tail < 155)
  assert.ok(Math.abs(samples.length / sampleRate - 55 / NTSC_FRAME_RATE) < 1 / sampleRate)
})

test('brick shatter has a silent launch tick followed by changing noise rates and a falling volume', () => {
  const sampleRate = 48000
  const samples = synthesizeBrickShatter(sampleRate)
  const tick = sampleRate / NTSC_FRAME_RATE
  const frame = (index: number) => samples.subarray(Math.ceil(index * tick), Math.ceil((index + 0.8) * tick))
  const peak = (index: number) => Math.max(...frame(index).map(Math.abs))
  const transitions = (index: number) => frame(index).filter((sample, i, pcm) => i > 0 && sample * pcm[i - 1] < 0).length
  assert.equal(peak(0), 0)
  assert.ok(peak(1) > 0.09)
  assert.equal(peak(2), peak(1))
  assert.ok(peak(3) < peak(2))
  assert.ok(transitions(3) > 5 * transitions(1) && transitions(1) > 0)
  assert.ok(peak(29) > 0 && peak(29) < peak(1) / 2)
  assert.ok(Math.abs(samples.length - 31 * tick) < 1)
})

test('Bowser flame noise writes on launch and reads the envelope backward at a fixed period', () => {
  const sampleRate = 48000
  const samples = synthesizeBowserFlame(sampleRate)
  const tick = sampleRate / NTSC_FRAME_RATE
  const peak = (frame: number) => Math.max(...samples.slice(Math.ceil(tick * frame), Math.ceil(tick * (frame + 0.8))).map(Math.abs))
  assert.ok(Math.abs(samples.length - 63 * tick) < 1)
  assert.equal(samples.findIndex(sample => sample > 0), 110)
  for (const [frame, volume] of [[0, 4], [1, 6], [2, 6], [3, 8], [7, 12], [61, 5], [62, 5]]) {
    assert.ok(Math.abs(peak(frame) - volume / 150) < 1e-7, `frame ${frame}`)
  }
  assert.equal(Math.abs(samples.at(-1)!), 0)
})

test('a flame spawn plays noise on the next pass unless same-tick brick shatter wins', async t => {
  const sounds = recordAudioSources(t)
  for (const shatter of [false, true]) {
    const game = new WorldOneGame({
      ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0x48, 0x95, 0x78, 0x15, 0xff),
    })
    const a = game.attempt
    a.scrollX = 50
    a.player.x = 100
    if (shatter) {
      Object.assign(a.player, { big: true })
      a['parser'].blockBuffer.setMetatile(6, 9, 0x51)
    }
    const audio = new GameAudio()
    await audio.activate()
    const firstSound = sounds.length
    const step = (buttons = 0) => {
      const cue = game.step(buttons)
      audio.step(cue)
      return cue
    }
    assert.equal(step(shatter ? A_Button : 0)?.noise, shatter ? Sfx_BrickShatter : Sfx_BowserFlame)
    assert.equal(sounds.length, firstSound)
    assert.equal(game.score, shatter ? 50 : 0)
    assert.equal(a.enemies.bowserFlames.length, 1)
    a.scrollX = 80
    assert.equal(step()?.noise, undefined)
    assert.equal(a.enemies.bowserFlames.length, 2, 'the second record stays active without queuing noise')
    assert.equal(step()?.noise, undefined)
    assert.deepEqual(sounds.slice(firstSound).map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), shatter ? [2, 2] : [2])
    assert.equal(Math.round(sounds.at(-1)!.buffer!.duration * NTSC_FRAME_RATE), shatter ? 31 : 63)
  }
})

test('the power-up reveal holds earlier notes on skipped writes and stops after 31 ticks', () => {
  const sampleRate = 48000
  const samples = synthesizeSquareTwoCue(Sfx_GrowPowerUp, sampleRate)
  let frame = 0
  for (const [hz, ticks] of [
    [261, 3], [391, 2], [414, 2], [277, 4], [414, 2], [439, 2], [294, 4],
    [439, 2], [466, 2], [311, 4], [466, 2], [493, 2],
  ]) {
    for (let tick = 0; tick < ticks; tick++, frame++) {
      const start = frame / NTSC_FRAME_RATE
      const actual = pulsePitch(samples, sampleRate, start + 0.001, start + 0.014)
      assert.ok(Math.abs(actual - hz) < 4, `frame ${frame}: ${actual} Hz, expected ${hz} Hz`)
    }
  }
  assert.ok(Math.abs(samples.length / sampleRate - 31 / NTSC_FRAME_RATE) < 1 / sampleRate)
})

test('the vine cue continues the reveal arpeggio through its second phrase', () => {
  const sampleRate = 48000
  const duration = (frames: number) => Math.round(frames * sampleRate / NTSC_FRAME_RATE)
  const samples = synthesizeSquareTwoCue(Sfx_GrowVine, sampleRate)
  const reveal = synthesizeSquareTwoCue(Sfx_GrowPowerUp, sampleRate)
  assert.deepEqual(samples.slice(0, duration(30)), reveal.slice(0, duration(30)))
  for (const [frame, hz] of [[31, 348], [34, 348], [35, 493], [37, 523], [62, 621]]) {
    const start = frame / NTSC_FRAME_RATE
    assert.ok(Math.abs(pulsePitch(samples, sampleRate, start + 0.001, start + 0.014) - hz) < 4, `frame ${frame}`)
  }
  assert.equal(samples.length, duration(63))
})

test('the power-up pickup changes pitch on even ticks and ends on the last countdown note', () => {
  const sampleRate = 48000
  const samples = synthesizeSquareTwoCue(Sfx_PowerUpGrab, sampleRate)
  for (const [frame, hz] of [
    [0, 523], [1, 523], [2, 391], [3, 391], [10, 1045], [26, 1045],
    [30, 1645], [34, 466], [50, 1864], [51, 1864], [52, 1381],
  ]) {
    const start = frame / NTSC_FRAME_RATE
    const actual = pulsePitch(samples, sampleRate, start + 0.001, start + 0.014)
    assert.ok(Math.abs(actual - hz) < hz * 0.006, `frame ${frame}: ${actual} Hz, expected ${hz} Hz`)
  }
  assert.ok(Math.abs(samples.length / sampleRate - 53 / NTSC_FRAME_RATE) < 1 / sampleRate)
})

test('the 1-UP cue holds each of its six pitches for eight ticks until the terminal tick', () => {
  const sampleRate = 48000
  const samples = synthesizeSquareTwoCue(Sfx_ExtraLife, sampleRate)
  for (const [index, hz] of [1108, 1381, 2071, 1864, 2330, 2601].entries()) {
    for (const frame of [index * 8, Math.min(index * 8 + 7, 46)]) {
      const start = frame / NTSC_FRAME_RATE
      const actual = pulsePitch(samples, sampleRate, start + 0.001, start + 0.014)
      assert.ok(Math.abs(actual - hz) < hz * 0.006, `frame ${frame}: ${actual} Hz, expected ${hz} Hz`)
    }
  }
  assert.ok(Math.abs(samples.length / sampleRate - 47 / NTSC_FRAME_RATE) < 1 / sampleRate)
})

test('ground music square 2 inherits lengths, decodes rests, and loops without replaying the intro', () => {
  const data = new Uint8Array(0x120)
  data.set([0x98, 2, 4, 0x81, 6, 0], 0x102)
  data.set([0x80, 6, 0], 0x110)
  data.set([0x81, 2, 0], 0x118)
  const sequencer = new MusicSequencer({
    headerOrder: Uint8Array.of(6, 0, 12),
    headers: Uint8Array.of(0, 0x10, 1, 0, 0, 0, 8, 2, 1, 0, 0, 0, 0, 0x18, 1, 0, 0, 0),
    data,
    noteLengths: Uint8Array.of(1, 4, 0, 0, 0, 0, 0, 0, 2, 3),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88, 0, 0, 1, 0x32),
  }, 1)
  const notes = []
  for (let frame = 0; frame < 14; frame++) {
    const note = sequencer.step()?.squareTwo
    if (note) notes.push([frame, note.divider, note.ticks])
  }
  assert.deepEqual(notes, [[0, 0x88, 2], [2, null, 2], [4, 0x132, 3], [7, 0x132, 1],
    [8, 0x88, 4], [12, 0x132, 1], [13, 0x88, 4]])
})

test('ground music rejects a truncated length and note pair instead of hanging or sounding a fallback', () => {
  const sequencer = new MusicSequencer({
    headerOrder: Uint8Array.of(0, 0), headers: Uint8Array.of(0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80), noteLengths: Uint8Array.of(3),
    frequencyRegisters: new Uint8Array(),
  }, 1)
  assert.throws(() => sequencer.step(), /stream offset 1 is out of bounds/)
})

test('square 1 decodes packed lengths, rests, and sweep changes on the square-2 section clock', () => {
  const sequencer = new MusicSequencer({
    headerOrder: Uint8Array.of(0, 5),
    headers: Uint8Array.of(0, 0, 0, 0, 5, 0, 9, 0, 0, 4),
    data: Uint8Array.of(0x80, 2, 2, 2, 0, 0, 0xc3, 0x44, 0x86, 0x80, 6, 6, 0, 0x42, 0x06),
    noteLengths: Uint8Array.of(3, 3, 7, 0, 0, 0, 0, 2),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88, 0, 0, 1, 0x32),
  }, 1)
  const lead = []
  const second = []
  for (let tick = 0; tick <= 15; tick++) {
    const notes = sequencer.step()
    if (notes?.squareOne) {
      const { divider, ticks, sweep } = notes.squareOne
      lead.push([tick, divider, ticks, sweep])
    }
    if (notes?.squareTwo) second.push([tick, notes.squareTwo.divider])
  }
  assert.deepEqual(lead, [
    [0, 0x88, 2, 0x94], [2, null, 3, 0x94], [5, 0x132, 7, 0x94],
    [9, 0x88, 3, 0x7f], [12, 0x132, 3, 0x7f], [15, 0x88, 3, 0x7f],
  ])
  assert.deepEqual(second, [[0, 0x88], [3, 0x88], [6, 0x88], [9, 0x132], [12, 0x132], [15, 0x132]])
})

test('batched effect-only ticks keep their spacing and rebase after an audio clock gap', async t => {
  const clock = { currentTime: 0 }
  const sources = recordAudioSources(t, clock)
  const audio = new GameAudio()
  audio.step()
  await audio.activate()
  audio.step({ squareOne: Sfx_SmallJump })
  audio.step()
  audio.step({ squareOne: Sfx_Bump, squareTwo: Sfx_CoinGrab })
  audio.step({ noise: Sfx_BrickShatter })
  assert.deepEqual(sources.map(source => Math.round(source.startedAt! * NTSC_FRAME_RATE)), [1, 3, 3, 4])
  assert.equal(sources[0].stoppedAt, sources[1].startedAt)
  assert.equal(sources[1].startedAt, sources[2].startedAt)

  clock.currentTime = 1
  audio.step()
  audio.step({ squareOne: Sfx_SmallJump })
  assert.ok(Math.abs((sources[4].startedAt! - clock.currentTime) * NTSC_FRAME_RATE - 2) < 1e-9)
})

test('playback speed scales audio frames and resamples effects proportionally', async t => {
  const sources = recordAudioSources(t)
  const track = {
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(4),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  }
  const audio = new GameAudio({ [CloudMusic]: track })
  await audio.activate()
  audio.setPlaybackSpeed(4)
  audio.step(undefined, { musicTrack: CloudMusic })
  audio.step({ squareOne: Sfx_SmallJump })
  audio.step()
  audio.step({ squareTwo: Sfx_CoinGrab })
  // Four gameplay ticks at 4x occupy one 1x frame, not four.
  assert.deepEqual(sources.map(source => Math.round(source.startedAt! * NTSC_FRAME_RATE * 4)), [1, 2, 4])
  assert.ok(sources.every(source => source.playbackRate.value === 4))
  // The 4x buffer is synthesized two octaves down, so resampling at 4x
  // restores the 1x pitch instead of squealing.
  const jump = sources[1].buffer!.getChannelData(0)
  assert.ok(Math.abs(jump.length / 48000 - 39 / NTSC_FRAME_RATE) < 1 / 48000)
  assert.ok(pulsePitch(jump, 48000, 0.008, 0.04) > 105 && pulsePitch(jump, 48000, 0.008, 0.04) < 115)
  // 2x and 8x synthesize one and three octaves down respectively.
  for (const [speed, low, high] of [[2, 210, 230], [8, 52, 58]] as const) {
    const scaled = new GameAudio()
    await scaled.activate()
    scaled.setPlaybackSpeed(speed)
    scaled.step({ squareOne: Sfx_SmallJump })
    const buffer = sources.at(-1)!.buffer!.getChannelData(0)
    const pitch = pulsePitch(buffer, 48000, 0.008, 0.12)
    assert.ok(pitch > low && pitch < high, `speed ${speed}: pitch ${pitch}`)
    assert.equal(sources.at(-1)!.playbackRate.value, speed)
  }
  // The square-2 effect gate expires after its 34 ticks at the scaled rate.
  audio.setPlaybackSpeed(1)
  for (let frame = 0; frame < 34; frame++) audio.step()
  assert.equal(sources.length, 5)
  // A speed change must not move an already-scheduled future tick earlier:
  // the second effect still starts on the 4x schedule, not one 1x frame out.
  const rebase = new GameAudio()
  await rebase.activate()
  rebase.setPlaybackSpeed(4)
  rebase.step({ squareOne: Sfx_SmallJump })
  rebase.setPlaybackSpeed(1)
  rebase.step({ squareOne: Sfx_Bump })
  assert.ok(Math.abs(sources.at(-1)!.startedAt! * NTSC_FRAME_RATE * 4 - 2) < 1e-9)
  audio.step({ squareTwo: Sfx_CoinGrab })
  assert.equal(sources.length, 8)
  assert.equal(sources.at(-1)!.playbackRate.value, 1)
  // The 1x buffer is a distinct, full-pitch synthesis, not the 4x buffer.
  assert.notEqual(sources.at(-1)!.buffer, sources[2].buffer)
  assert.ok(pulsePitch(sources.at(-1)!.buffer!.getChannelData(0), 48000, 0.008, 0.04) > 430)
})

test('pause chimes cut active effects and keep the music counter frozen through the resume chime', async t => {
  const sources = recordAudioSources(t)
  const track = {
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 2, 0), noteLengths: Uint8Array.of(4),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  }
  const audio = new GameAudio(undefined, { [EndOfLevelMusic]: track })
  await audio.activate()
  audio.step({ eventMusic: EndOfLevelMusic })
  audio.step({ squareOne: Sfx_Bump, squareTwo: Sfx_ExtraLife, noise: Sfx_BrickShatter })
  audio.step(undefined, undefined, true)
  assert.equal(sources.length, 4)
  for (let frame = 4; frame <= 50; frame++) audio.step(undefined, undefined, true)
  assert.equal(audio.eventMusicActive, true)
  audio.step({ squareOne: Sfx_SmallJump })
  assert.equal(sources.length, 5)
  for (let frame = 52; frame <= 91; frame++) audio.step({ squareTwo: Sfx_CoinGrab })
  assert.equal(sources.length, 6)
  for (const effect of sources.slice(1, 4)) assert.equal(effect.stoppedAt, sources[4].startedAt)
  assert.equal(sources[4].buffer, sources[5].buffer)
  const chime = sources[4].buffer!.getChannelData(0)
  for (const [frame, pitch] of [[0, 1316], [6, 1045], [12, 1316], [18, 1045]]) {
    assert.ok(Math.abs(pulsePitch(chime, 48000, (frame + 0.5) / NTSC_FRAME_RATE, (frame + 3) / NTSC_FRAME_RATE) - pitch) < 3)
  }
  assert.equal(Math.round(sources[4].buffer!.duration * NTSC_FRAME_RATE), 41)
  for (let frame = 92; frame <= 94; frame++) audio.step()
  assert.equal(sources.length, 6)
  audio.step()
  assert.deepEqual(sources.map(source => Math.round(source.startedAt! * NTSC_FRAME_RATE)), [1, 2, 2, 2, 4, 52, 95])
  assert.equal(sources[6].buffer, sources[0].buffer)
  for (let frame = 0; frame < 4; frame++) audio.step()
  assert.equal(audio.eventMusicActive, false)
})

test('retained music plays before fresh writes on the first regular tick after resume', async t => {
  const sources = recordAudioSources(t)
  const track = {
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(4),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  }
  const audio = new GameAudio({ [CloudMusic]: track }, { [EndOfLevelMusic]: track })
  await audio.activate()
  audio.step(undefined, undefined, true)
  for (let frame = 0; frame < 44; frame++) audio.step(undefined, undefined, true)
  audio.step({ areaMusic: CloudMusic, eventMusic: EndOfLevelMusic })
  for (let frame = 0; frame < 42; frame++) audio.step()
  assert.equal(audio.eventMusicActive, false)
  audio.step({ eventMusic: Silence })
  assert.equal(audio.eventMusicActive, true)
  assert.deepEqual(sources.map(source => Math.round(source.startedAt! * NTSC_FRAME_RATE)), [2, 47, 89])
  audio.step({ areaMusic: CloudMusic })
  assert.equal(audio.eventMusicActive, false)
  assert.equal(sources.length, 3)
  assert.equal(Math.round(sources[2].stoppedAt! * NTSC_FRAME_RATE), 90)
  audio.step()
  assert.deepEqual(sources.map(source => Math.round(source.startedAt! * NTSC_FRAME_RATE)), [2, 47, 89, 91])
  audio.step({ eventMusic: Silence })
  assert.equal(Math.round(sources[3].stoppedAt! * NTSC_FRAME_RATE), 92)
})

test('a destination reveal queues its track on either side of the resume boundary', async t => {
  const sources = recordAudioSources(t)
  const areaTrack = {
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(4),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  }
  const eventTrack = { ...areaTrack, noteLengths: Uint8Array.of(8) }
  for (const [revealFrame, retainedEvent] of [
    [89, EndOfLevelMusic], [89, Silence], [89, undefined],
    [88, undefined], [88, EndOfLevelMusic],
  ] as const) {
    const firstSource = sources.length
    const audio = new GameAudio({ [CloudMusic]: areaTrack }, { [EndOfLevelMusic]: eventTrack })
    const destination = { musicTrack: CloudMusic }
    const startedFrames = () => sources.slice(firstSource).map(source => Math.round(source.startedAt! * NTSC_FRAME_RATE))
    await audio.activate()
    for (let frame = 1; frame <= 45; frame++) audio.step(undefined, undefined, true)
    audio.step(retainedEvent === undefined ? undefined : { eventMusic: retainedEvent })
    for (let frame = 47; frame <= 88; frame++) audio.step(undefined, frame >= revealFrame ? destination : undefined)

    const playedEvent = retainedEvent === EndOfLevelMusic
    const firstPass = playedEvent || revealFrame === 88 ? [2, 47, 89] : [2, 47]
    audio.step(undefined, destination)
    assert.equal(audio.eventMusicActive, playedEvent)
    assert.deepEqual(startedFrames(), firstPass)
    audio.step(undefined, destination)
    assert.equal(audio.eventMusicActive, revealFrame === 88 && playedEvent)
    assert.deepEqual(startedFrames(), revealFrame === 88 ? firstPass : [...firstPass, 90])
    if (revealFrame === 89 && playedEvent) assert.equal(Math.round(sources[firstSource + 2].stoppedAt! * NTSC_FRAME_RATE), 90)
  }
})

test('direct-start area music is not delayed by first-tick gameplay effects', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio({
    [GroundMusic]: {
      headerOrder: Uint8Array.of(0, 0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
      data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(64),
      frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
    },
  })
  await audio.activate()
  const game = new WorldOneGame(resolveAreaData(0, 0))
  assert.equal(game.stepWithAudio(A_Button, audio)?.squareOne, Sfx_SmallJump)
  assert.equal(game.attempt.player.y, 172)
  assert.equal(sounds.length, 1)

  game.attempt['parser'].blockBuffer.setMetatile(3, 9, 0xc4)
  assert.equal(game.stepWithAudio(A_Button, audio)?.squareOne, Sfx_Bump)
  assert.equal(game.stepWithAudio(0, audio), undefined)
  assert.deepEqual(sounds.map(note => [note.startedAt, note.buffer!.duration]
    .map(value => Math.round(value! * NTSC_FRAME_RATE))), [[1, 64], [2, 39], [3, 9]])
  assert.equal(sounds[0].stoppedAt, undefined)
})

test('ordinary staged area music starts on the first actor setup tick, not on reveal', async t => {
  const sounds = recordAudioSources(t)
  const track = {
    headerOrder: Uint8Array.of(0, 0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(80),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  }
  const audio = new GameAudio({ [GroundMusic]: track, [UndergroundMusic]: { ...track, headerOrder: Uint8Array.of(0) } })
  await audio.activate()
  const sources = { areaData: [], enemyData: [] }
  registerAreaData(sources, 0xc2, Uint8Array.of(0x48, 1, 0xfd), Uint8Array.of(0xff))
  const game = new WorldOneGame({
    ...resolveAreaData(0, 0), objectData: Uint8Array.of(0x49, 0x79, 0xfd),
    enemyData: Uint8Array.of(0x0e, 0xc2, 0, 0xff),
  }, sources)
  let frame = 0
  const step = (buttons = 0) => {
    frame++
    const cues = game.step(buttons, audio.eventMusicActive)
    audio.step(cues, game.screen === 'playing' ? game.attempt : undefined, game.paused)
  }
  step()
  assert.equal(Math.round(sounds[0].startedAt! * NTSC_FRAME_RATE), 1)
  Object.assign(game.attempt.player, { x: 72, y: 144 })
  step(Down_Dir)
  assert.equal(sounds.length, 1)
  step()
  assert.equal(Math.round(sounds[1].startedAt! * NTSC_FRAME_RATE), 3)
  for (let tick = 1; tick < 49; tick++) step()
  assert.equal(game.screen, 'areaTransition')
  assert.equal(sounds[0].stoppedAt, undefined)
  step()
  assert.equal(Math.round(sounds[0].stoppedAt! * NTSC_FRAME_RATE), frame)
  for (let tick = 0; tick < 21; tick++) step()
  const beforeReveal = sounds.length
  step()
  assert.equal(game.attempt.awaitingEntranceSetup, true)
  assert.equal(sounds.length, beforeReveal)
  step()
  assert.equal(game.attempt.awaitingEntranceSetup, false)
  assert.ok(sounds.length > beforeReveal)
  assert.ok(sounds.slice(beforeReveal).every(sound => Math.round(sound.startedAt! * NTSC_FRAME_RATE) === frame))
})

test('a queued event beats an area-silence request on the pass after initialization', async t => {
  const sounds = recordAudioSources(t)
  const track = {
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(8),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  }
  const audio = new GameAudio(undefined, { [EndOfLevelMusic]: track })
  await audio.activate()
  audio.step({ areaMusic: Silence, eventMusic: EndOfLevelMusic })
  assert.equal(sounds.length, 0)
  audio.step()
  assert.equal(audio.eventMusicActive, true)
  assert.equal(Math.round(sounds[0].startedAt! * NTSC_FRAME_RATE), 2)
  audio.step()
  assert.equal(audio.eventMusicActive, true)
  assert.equal(sounds[0].stoppedAt, undefined)
})

test('a vine transition holds outgoing music through commit and initialization', async t => {
  const sounds = recordAudioSources(t)
  const track = {
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(8),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  }
  const audio = new GameAudio({ [CloudMusic]: track })
  await audio.activate()
  audio.step(undefined, { musicTrack: CloudMusic })
  audio.step({ holdAreaMusic: true })
  audio.step({ areaMusic: Silence })
  assert.equal(sounds.length, 1)
  assert.equal(sounds[0].stoppedAt, undefined)
  audio.step()
  assert.equal(Math.round(sounds[0].stoppedAt! * NTSC_FRAME_RATE), 4)
})

test('terminal transition cues cut music and start effects on the next sound pass', async t => {
  const sounds = recordAudioSources(t)
  const track = {
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(8),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  }
  const audio = new GameAudio({ [CloudMusic]: track })
  await audio.activate()
  audio.step(undefined, { musicTrack: CloudMusic })
  audio.step({ eventMusic: Silence, squareTwo: Sfx_CoinGrab, noise: Sfx_BrickShatter, queueForNextSoundPass: true })
  assert.equal(sounds.length, 1)
  assert.equal(sounds[0].stoppedAt, undefined)

  audio.step()
  assert.deepEqual(sounds.map(sound => Math.round(sound.startedAt! * NTSC_FRAME_RATE)), [1, 3, 3])
  assert.equal(Math.round(sounds[0].stoppedAt! * NTSC_FRAME_RATE), 3)
  audio.step()
  assert.equal(sounds.length, 3)

  const effectsOnly = new GameAudio()
  await effectsOnly.activate()
  effectsOnly.step({ noise: Sfx_BrickShatter, eventMusic: Silence, queueForNextSoundPass: true })
  assert.equal(sounds.length, 3)
  effectsOnly.step()
  assert.equal(Math.round(sounds[3].startedAt! * NTSC_FRAME_RATE), 2)
})

test('last-life silence and Game Over music each wait for the following sound pass', async t => {
  const sounds = recordAudioSources(t)
  const track = {
    headerOrder: Uint8Array.of(0, 0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(8),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  }
  for (const timedOut of [false, true]) {
    const first = sounds.length
    const game = new WorldOneGame(resolveAreaData(0, 0))
    const audio = new GameAudio({ [GroundMusic]: track }, { [GameOverMusic]: track })
    await audio.activate()
    const step = () => game.stepWithAudio(0, audio)
    step()
    game.lives = 1
    Object.assign(game.attempt, { lifeLossReady: true, timedOut })
    step()
    assert.deepEqual([game.screen, game.lives, game.preparingIntermission],
      [timedOut ? 'timeUp' : 'gameOver', 0, true])
    assert.equal(sounds[first].stoppedAt, undefined)

    assert.deepEqual(step(), { eventMusic: GameOverMusic, queueForNextSoundPass: true })
    assert.equal(Math.round(sounds[first].stoppedAt! * NTSC_FRAME_RATE), 3)
    assert.equal(audio.eventMusicActive, false)
    assert.equal(sounds.length, first + 1)
    step()
    assert.equal(audio.eventMusicActive, true)
    assert.equal(game.preparingIntermission, true)
    assert.equal(Math.round(sounds[first + 1].startedAt! * NTSC_FRAME_RATE), 4)
  }
})

test('triangle inherits lengths, stops on zero, and restarts at a square-2 section boundary', () => {
  const track = {
    headerOrder: Uint8Array.of(0, 5), headers: Uint8Array.of(0, 0, 0, 4, 0, 0, 9, 0, 3, 0),
    data: Uint8Array.of(0x81, 2, 2, 0, 0x80, 2, 4, 0, 6, 0x81, 6, 0, 0x81, 6, 0),
    noteLengths: Uint8Array.of(2, 3),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88, 0, 0, 1, 0x32),
  }
  const sequencer = new MusicSequencer(track, null)
  const notes = []
  for (let frame = 0; frame < 9; frame++) {
    const note = sequencer.step()?.triangle
    if (note) notes.push([frame, note.divider, note.ticks, note.linearControl])
  }
  assert.deepEqual(notes, [[0, 0x88, 2, 0x1f], [2, 0x88, 2, 0x1f], [4, null, 256, 0], [6, 0x132, 3, 0x1f]])
  assert.equal(sequencer.step(), undefined)
  assert.equal(sequencer.finished, true)

  const shared = new MusicSequencer({ ...track, headers: Uint8Array.of(0, 0, 0, 0, 0) }, null, 0, 'shared')
  const frame = shared.step()
  assert.deepEqual(frame?.triangle, { ...frame?.squareTwo, linearControl: 0x1f })
})

test('triangle holds long castle notes, gates short ones, and ignores pulse effects', async t => {
  const sources = recordAudioSources(t)
  const track = {
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 3, 0),
    data: Uint8Array.of(0x80, 2, 0, 0x81, 6),
    noteLengths: Uint8Array.of(12, 24), frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88, 0, 0, 1, 0x32),
  }
  const area = { musicTrack: CastleMusic }
  const audio = new GameAudio({ [CastleMusic]: track })
  await audio.activate()
  audio.step(undefined, area)
  audio.step({ squareOne: Sfx_Fireball, squareTwo: Sfx_TimerTick }, area)
  assert.equal(sources.length, 4)
  assert.equal(sources[1].stoppedAt, undefined)
  const pcm = sources[1].buffer!.getChannelData(0)
  assert.ok(Math.abs(pulsePitch(pcm, 48000, 0.01, 0.04) - 182.2) < 2)
  assert.equal(new Set(pcm.subarray(0, 1500)).size, 16)
  assert.equal(Math.round(sources[1].buffer!.duration * NTSC_FRAME_RATE), 24)
  for (let frame = 0; frame < 11; frame++) audio.step(undefined, area)
  assert.equal(sources[1].stoppedAt, sources.at(-1)?.startedAt)
  assert.equal(Math.round(sources[1].stoppedAt! * NTSC_FRAME_RATE), 13)

  const ending = new GameAudio(undefined, { [EndOfCastleMusic]: { ...track, noteLengths: Uint8Array.of(12, 10) } })
  await ending.activate()
  ending.step({ eventMusic: EndOfCastleMusic })
  assert.ok(Math.abs(sources.at(-1)!.buffer!.duration - 0.0625) < 0.001)
})

test('noise loops within a section without ending the other music streams', () => {
  const sequence = new MusicSequencer(percussionTrack, 1, 0, 'normal', true)
  const beats = []
  for (let frame = 0; frame <= 16; frame++) {
    const notes = sequence.step()
    if (frame > 0) assert.equal(notes?.squareTwo, undefined)
    if (notes?.noise) beats.push([frame, notes.noise.beat, notes.noise.ticks])
  }
  assert.deepEqual(beats, [[0, 'short', 4], [4, 'strong', 4], [8, 'long', 4], [12, 'rest', 4], [16, 'short', 4]])
})

test('brick shatter preempts noise music while beats keep their original timing', async t => {
  const sources = recordAudioSources(t)
  const audio = new GameAudio({ [GroundMusic]: percussionTrack, [CastleMusic]: percussionTrack })
  const area = { musicTrack: GroundMusic }
  await audio.activate()
  for (let frame = 1; frame <= 45; frame++) {
    audio.step(frame === 10 ? { noise: Sfx_BrickShatter } : undefined, area)
  }
  assert.deepEqual(sources.map(source => Math.round(source.startedAt! * NTSC_FRAME_RATE)), [1, 1, 5, 9, 10, 41])
  assert.equal(sources[0].stoppedAt, undefined)
  assert.equal(sources[3].stoppedAt, sources[4].startedAt)
  assert.equal(sources[5].buffer, sources[3].buffer)
  const transitions = (index: number) => sources[index].buffer!.getChannelData(0).subarray(0, 600)
    .filter((sample, i, pcm) => i > 0 && sample * pcm[i - 1] < 0).length
  assert.ok(transitions(1) > 5 * transitions(2) && transitions(2) > 0)
  assert.ok(Math.abs(sources[1].buffer!.duration - 0.0167) < 0.001)
  assert.ok(Math.abs(sources[3].buffer!.duration - 4 / NTSC_FRAME_RATE) < 1 / 48000)

  audio.step(undefined, { musicTrack: CastleMusic })
  assert.equal(sources.length, 7)
  assert.equal(sources[6].buffer, sources[0].buffer)
})

test('square-2 music keeps timing through effects, silences on intermission, and restarts for a new area', async t => {
  const frameSeconds = 1 / NTSC_FRAME_RATE
  const sources = recordAudioSources(t)
  const ground = {
    headerOrder: Uint8Array.of(0, 6), headers: Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 2, 2, 2, 0, 0x80, 6, 0),
    noteLengths: Uint8Array.of(4),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88, 0, 0, 1, 0x32),
  }
  const intro = {
    ...ground,
    headerOrder: Uint8Array.of(0),
    data: Uint8Array.of(0x80, 6, 0),
  }
  const audio = new GameAudio({ [GroundMusic]: ground, [PipeIntroMusic]: intro })
  const firstArea = { musicTrack: GroundMusic }
  await audio.activate()
  for (let frame = 0; frame <= 16; frame++) {
    audio.step(frame === 2 || frame === 8 ? { squareTwo: Sfx_TimerTick } : undefined, firstArea)
  }
  audio.step()
  const retry = { musicTrack: GroundMusic }
  audio.step(undefined, retry)
  const pipeEntrance = { musicTrack: PipeIntroMusic }
  for (let frame = 0; frame < 9; frame++) audio.step(undefined, pipeEntrance)

  assert.deepEqual(sources.map(source => Math.round(source.startedAt! / frameSeconds)), [1, 3, 9, 17, 19, 20])
  assert.deepEqual(sources.map(source => Math.round(source.buffer!.duration / frameSeconds)), [4, 5, 5, 4, 4, 4])
  assert.equal(sources[0].stoppedAt, sources[1].startedAt)
  assert.equal(Math.round(sources[3].stoppedAt! / frameSeconds), 18)
  assert.equal(sources[4].buffer, sources[0].buffer)
  assert.equal(sources[4].stoppedAt, sources[5].startedAt)
  assert.notEqual(sources[5].buffer, sources[4].buffer)
})

test('pulse effects suppress only their own music and a section without square 1 cuts its previous note', async t => {
  const sources = recordAudioSources(t)
  const track = {
    headerOrder: Uint8Array.of(0, 6, 12),
    headers: Uint8Array.of(0, 0, 0, 0, 5, 0, 0, 8, 0, 0, 4, 0, 0, 13, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 2, 2, 0, 2, 2, 0x82, 0x80, 6, 6, 0, 0x86, 0x80, 2, 0),
    noteLengths: Uint8Array.of(3, 0, 12),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88, 0, 0, 1, 0x32),
  }
  const audio = new GameAudio({ [GroundMusic]: track })
  const area = { musicTrack: GroundMusic }
  await audio.activate()
  for (let frame = 1; frame <= 16; frame++) {
    audio.step(frame === 2 ? { squareOne: Sfx_Fireball } : frame === 7 ? { squareTwo: Sfx_TimerTick } : undefined, area)
  }
  assert.deepEqual(sources.map(source => [
    Math.round(source.startedAt! * NTSC_FRAME_RATE), Math.round(source.buffer!.duration * NTSC_FRAME_RATE),
  ]), [[1, 3], [1, 3], [2, 4], [4, 3], [7, 5], [7, 12], [10, 12], [13, 3], [16, 3]])
  assert.equal(sources[0].stoppedAt, sources[2].startedAt)
  assert.equal(sources[1].stoppedAt, sources[3].startedAt)
  assert.equal(sources[5].stoppedAt, sources[6].startedAt)
  assert.equal(sources[6].stoppedAt, sources[8].startedAt)
})

test('square-1 control commands change an active effect without restarting or extending it', async t => {
  const sources = recordAudioSources(t)
  const track = {
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 3, 0),
    data: Uint8Array.of(0x81, 2, 0, 2, 0, 2, 2, 0, 0x42),
    noteLengths: Uint8Array.of(4, 48),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  }
  const audio = new GameAudio({ [CastleMusic]: track })
  const area = { musicTrack: CastleMusic }
  await audio.activate()
  for (let frame = 1; frame <= 17; frame++) audio.step(frame === 2 ? { squareOne: Sfx_SmallJump } : undefined, area)
  assert.deepEqual(sources.map(source => Math.round(source.startedAt! * NTSC_FRAME_RATE)), [1, 1, 2, 5, 13])
  assert.equal(sources[2].stoppedAt, sources[3].startedAt)
  assert.equal(sources[3].stoppedAt, sources[4].startedAt)
  assert.equal(sources[1].stoppedAt, undefined)
  assert.ok(Math.abs(sources[3].offset * NTSC_FRAME_RATE - 3) < 1e-9)
  assert.ok(Math.abs(sources[4].offset * NTSC_FRAME_RATE - 11) < 1e-9)
  assert.equal(sources[2].buffer!.duration, sources[4].buffer!.duration)
  const base = sources[2].buffer!.getChannelData(0)
  const modified = sources[3].buffer!.getChannelData(0)
  const before = Math.floor(2.9 * 48000 / NTSC_FRAME_RATE)
  assert.deepEqual(modified.subarray(0, before), base.subarray(0, before))
  assert.notDeepEqual(modified.subarray(before + 100, before + 600), base.subarray(before + 100, before + 600))
})

test('pipe entry holds the prior pulse registers until its first tone and cancels the old effect countdown', async t => {
  const sources = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  audio.step({ squareOne: Sfx_Bump })
  audio.step({ squareOne: Sfx_PipeDown_Injury })
  const held = sources[1]
  assert.equal(sources[0].stoppedAt, held.startedAt)
  assert.ok(Math.abs(held.offset * NTSC_FRAME_RATE - 1) < 1e-9)
  const rate = 48000
  const pcm = held.buffer!.getChannelData(0)
  const dt = 1 / NTSC_FRAME_RATE
  assert.ok(Math.abs(held.buffer!.duration - held.offset - 46 * dt) < 1 / rate)
  const band = pcm.subarray(Math.ceil(1.1 * dt * rate), Math.floor(3.9 * dt * rate))
  assert.ok(band.every(sample => Math.abs(sample) > 0.09))
  assert.ok(pulsePitch(pcm, rate, 4.1 * dt, 4.8 * dt) > 800)

  const short = new GameAudio()
  await short.activate()
  short.step({ squareOne: Sfx_Fireball })
  // The prior effect would expire during the lead-in, but its handler has been replaced.
  short.step()
  short.step({ squareOne: Sfx_PipeDown_Injury })
  const extended = sources[3].buffer!.getChannelData(0)
  assert.ok(extended.subarray(Math.ceil(4.1 * dt * rate), Math.floor(4.9 * dt * rate))
    .every(sample => Math.abs(sample) > 0.09))

  const idle = new GameAudio()
  await idle.activate()
  idle.step({ squareOne: Sfx_PipeDown_Injury })
  assert.equal(sources[4].offset, 0)
  assert.ok(sources[4].buffer!.getChannelData(0).subarray(0, Math.ceil(3 * dt * rate)).every(sample => sample === 0))
})

test('the bump sweep change leaves an intervening music control write in effect', async t => {
  const sources = recordAudioSources(t)
  const audio = new GameAudio({ [CastleMusic]: {
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 3, 0),
    data: Uint8Array.of(0x81, 2, 0, 2, 0, 0x42),
    noteLengths: Uint8Array.of(3, 20), frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  } })
  const area = { musicTrack: CastleMusic }
  await audio.activate()
  audio.step({ squareOne: Sfx_Bump }, area)
  for (let frame = 1; frame < 9; frame++) audio.step(undefined, area)

  assert.equal(sources.length, 3)
  const continued = sources[2]
  assert.ok(Math.abs(continued.offset * NTSC_FRAME_RATE - 3) < 1e-9)
  const pcm = continued.buffer!.getChannelData(0)
  const tick = 48000 / NTSC_FRAME_RATE
  const peaks = [3, 4, 7].map(frame => {
    const band = pcm.subarray(Math.ceil((frame + 0.1) * tick), Math.floor((frame + 0.9) * tick))
    return Math.max(...band.map(Math.abs))
  })
  assert.ok(peaks[0] >= peaks[1] && peaks[1] > peaks[2] && peaks[2] > 0, `peaks: ${peaks}`)
  assert.equal(pcm.length, synthesizeSquareOneCue(Sfx_Bump, 48000).length)
})

test('a one-shot track terminator stops square 1 even when its note would outlast square 2', async t => {
  const sources = recordAudioSources(t)
  const audio = new GameAudio(undefined, {
    [EndOfLevelMusic]: {
      headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 3),
      data: Uint8Array.of(0x80, 2, 0, 0x82), noteLengths: Uint8Array.of(3, 0, 12),
      frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
    },
  })
  await audio.activate()
  audio.step({ eventMusic: EndOfLevelMusic })
  for (let frame = 0; frame < 14; frame++) audio.step()
  assert.equal(sources.length, 2)
  assert.equal(Math.round(sources[0].buffer!.duration * NTSC_FRAME_RATE), 12)
  assert.equal(Math.round(sources[0].stoppedAt! * NTSC_FRAME_RATE), 4)
})

test('event music takes priority, warning advances ground at the faster tempo, and one-shot endings stay silent', async t => {
  const sources = recordAudioSources(t)
  const fixture = {
    headerOrder: Uint8Array.of(0, 6), headers: Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0, 0x80, 6, 0),
    noteLengths: Uint8Array.of(6, 0, 0, 0, 0, 0, 0, 0, 2),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88, 0, 0, 1, 0x32),
  }
  const eventTrack = { ...fixture, headerOrder: Uint8Array.of(6) }
  const audio = new GameAudio({ [GroundMusic]: fixture }, {
    [TimeRunningOutMusic]: eventTrack, [EndOfLevelMusic]: eventTrack, [VictoryMusic]: eventTrack,
  })
  const area = { musicTrack: GroundMusic }
  await audio.activate()
  audio.step(undefined, area)
  audio.step({ eventMusic: TimeRunningOutMusic }, area)
  audio.step(undefined, area)
  audio.step(undefined, area)
  assert.equal(sources.length, 3)
  assert.equal(sources[0].stoppedAt, sources[1].startedAt)
  assert.notEqual(sources[2].buffer, sources[1].buffer)
  assert.equal(Math.round(sources[2].buffer!.duration * NTSC_FRAME_RATE), 2)

  const nextArea = { musicTrack: GroundMusic }
  audio.step({ eventMusic: EndOfLevelMusic }, nextArea)
  for (let i = 0; i < 12; i++) audio.step(undefined, nextArea)
  assert.equal(sources.length, 4)
  const retry = { musicTrack: GroundMusic }
  audio.step(undefined, retry)
  assert.deepEqual(sources.map(source => Math.round(source.startedAt! * NTSC_FRAME_RATE)), [1, 2, 4, 5, 18])
  assert.deepEqual(sources.map(source => Math.round(source.buffer!.duration * NTSC_FRAME_RATE)), [6, 2, 2, 6, 6])
  assert.equal(sources[4].buffer, sources[0].buffer)

  audio.step({ eventMusic: VictoryMusic }, retry)
  for (let i = 0; i < 6; i++) audio.step(undefined, retry)
  assert.equal(sources.length, 7)
  audio.step({ eventMusic: Silence }, retry)
  assert.equal(Math.round(sources[6].stoppedAt! * NTSC_FRAME_RATE), 26)
  for (let i = 0; i < 7; i++) audio.step(undefined, retry)
  assert.equal(sources.length, 7)
})

test('loading supplied underground music clears only square 1, after handling same-tick effects', async t => {
  const sources = recordAudioSources(t)
  const track = {
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 3, 0),
    data: Uint8Array.of(0x80, 2, 0, 2), noteLengths: Uint8Array.of(12),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  }
  const audio = new GameAudio({ [UndergroundMusic]: track, [CastleMusic]: track })
  await audio.activate()
  audio.step({ squareOne: Sfx_PipeDown_Injury, squareTwo: Sfx_CoinGrab, noise: Sfx_BrickShatter })
  audio.step({ squareOne: Sfx_Bump }, { musicTrack: UndergroundMusic })
  assert.equal(sources.length, 6)
  assert.equal(sources[0].stoppedAt, sources[3].startedAt)
  assert.equal(sources[3].stoppedAt, sources[3].startedAt)
  assert.equal(sources[1].stoppedAt, undefined)
  assert.equal(sources[2].stoppedAt, undefined)
  assert.equal(sources[4].startedAt, sources[3].startedAt)
  assert.equal(sources[5].startedAt, sources[3].startedAt)
  assert.equal(Math.round(sources[4].buffer!.duration * NTSC_FRAME_RATE), 12)

  const anotherAudio = new GameAudio({ [CastleMusic]: track })
  await anotherAudio.activate()
  anotherAudio.step({ squareOne: Sfx_PipeDown_Injury })
  anotherAudio.step(undefined, { musicTrack: UndergroundMusic })
  anotherAudio.step(undefined, { musicTrack: CastleMusic })
  assert.equal(sources[6].stoppedAt, undefined)
})

test('death music cuts both pulse effects but waits for the square-2 effect counter', async t => {
  const sources = recordAudioSources(t)
  const death = {
    headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 2, 2, 0),
    noteLengths: Uint8Array.of(3),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  }
  const audio = new GameAudio(undefined, { [DeathMusic]: death })
  await audio.activate()
  audio.step({ squareOne: Sfx_SmallJump, squareTwo: Sfx_TimerTick, noise: Sfx_BrickShatter })
  audio.step({ eventMusic: DeathMusic })
  for (let frame = 0; frame < 12; frame++) audio.step()
  assert.deepEqual(sources.map(source => Math.round(source.startedAt! * NTSC_FRAME_RATE)), [1, 1, 1, 8])
  assert.equal(Math.round(sources[0].stoppedAt! * NTSC_FRAME_RATE), 2)
  assert.equal(sources[1].stoppedAt, sources[0].stoppedAt)
  assert.equal(sources[2].stoppedAt, undefined)
})

test('leaving Game Over changes screens immediately and cuts its note on the next sound pass', async t => {
  const ground = {
    headerOrder: Uint8Array.of(0, 0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(24),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88, 0, 0, 1, 0x32),
  }
  const ending = { ...ground, headerOrder: Uint8Array.of(0), data: Uint8Array.of(0x80, 6, 0) }
  for (const showSelector of [false, true]) {
    await t.test(showSelector ? 'world selector' : 'fresh restart', async t => {
      const sources = recordAudioSources(t)
      const audio = new GameAudio({ [GroundMusic]: ground }, { [GameOverMusic]: ending })
      const game = new WorldOneGame(resolveAreaData(0, 0))
      game['_worldSelectUnlocked'] = showSelector
      const outgoing = game.attempt
      game.lives = 1
      outgoing.player.y = 0x500
      game.step()
      await audio.activate()
      const step = (buttons = 0) => {
        const cues = game.step(buttons, audio.eventMusicActive)
        audio.step(cues, game.screen === 'playing' ? game.attempt : undefined, game.paused)
      }
      for (let tick = 1; tick <= 8; tick++) step()
      assert.equal(game.screen, 'gameOver')
      assert.equal(audio.eventMusicActive, true)
      assert.deepEqual(sources.map(source => Math.round(source.startedAt! * NTSC_FRAME_RATE)), [3])

      step(Start_Button)
      assert.deepEqual([game.screen, game.lives, game.attempt === outgoing],
        showSelector ? ['title', 0, true] : ['playing', 3, false])
      assert.equal(game['frameCounter'], showSelector ? 10 : 0)
      if (!showSelector) assert.equal(game.hudTime, 400)
      assert.equal(audio.eventMusicActive, true)
      assert.equal(sources[0].stoppedAt, undefined)

      step(Start_Button)
      assert.equal(game['frameCounter'], showSelector ? 11 : 1)
      assert.equal(audio.eventMusicActive, false)
      assert.equal(Math.round(sources[0].stoppedAt! * NTSC_FRAME_RATE), 10)
      assert.equal(sources.length, 1)

      step(Start_Button)
      assert.equal(game.paused, false)
      assert.deepEqual(sources.map(source => Math.round(source.startedAt! * NTSC_FRAME_RATE)), showSelector ? [3] : [3, 11])
      if (!showSelector) assert.notEqual(sources[0].buffer, sources[1].buffer)
    })
  }
})

test('pulse envelopes follow the active track, restore after events, and do not change note length', async t => {
  const sources = recordAudioSources(t)
  const track = {
    headerOrder: Uint8Array.of(0, 0), headers: Uint8Array.of(0, 0, 0, 0, 3, 0),
    data: Uint8Array.of(0x80, 2, 0, 2),
    noteLengths: Uint8Array.of(48),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
  }
  const audio = new GameAudio({ [GroundMusic]: track, [WaterMusic]: track }, {
    [EndOfLevelMusic]: track, [EndOfCastleMusic]: track, [DeathMusic]: track, [AltGameOverMusic]: track,
  })
  const ground = { musicTrack: GroundMusic }
  await audio.activate()
  audio.step(undefined, ground)
  audio.step(undefined, { musicTrack: WaterMusic })
  for (const eventMusic of [EndOfLevelMusic, EndOfCastleMusic, DeathMusic, AltGameOverMusic]) {
    audio.step({ eventMusic }, ground)
  }
  audio.step({ areaMusic: GroundMusic }, ground)
  assert.equal(sources.length, 14)
  for (let i = 0; i < sources.length; i += 2) {
    assert.equal(sources[i].startedAt, sources[i + 1].startedAt)
    assert.equal(Math.round(sources[i].buffer!.duration * NTSC_FRAME_RATE), 48)
    assert.deepEqual(sources[i].buffer!.getChannelData(0), sources[i + 1].buffer!.getChannelData(0))
  }
  const peak = (index: number, frame: number) => {
    const pcm = sources[index].buffer!.getChannelData(0)
    const tick = 48000 / NTSC_FRAME_RATE
    return Math.max(...pcm.subarray(Math.ceil((frame + 0.15) * tick), Math.floor((frame + 0.85) * tick)))
  }
  assert.equal(peak(0, 0), 0)
  assert.ok(peak(0, 1) > peak(0, 6))
  assert.equal(peak(0, 8), 0)
  assert.ok(peak(2, 0) > peak(2, 1))
  assert.ok(peak(2, 20) > 0)
  assert.equal(peak(2, 40), 0)
  assert.equal(sources[4].buffer, sources[2].buffer)
  assert.equal(peak(6, 0), 0)
  assert.ok(peak(6, 1) > peak(6, 4))
  assert.equal(peak(6, 4), peak(6, 20))
  assert.ok(peak(8, 1) > peak(8, 8) && peak(8, 8) > 0)
  assert.equal(sources[10].buffer, sources[8].buffer)
  assert.equal(sources[12].buffer, sources[0].buffer)
})

test('explicit star and area requests change tracks without replacing the playing attempt', async t => {
  const sources = recordAudioSources(t)
  const ground = {
    headerOrder: Uint8Array.of(0, 6), headers: Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0),
    data: Uint8Array.of(0x80, 2, 0, 0x80, 6, 0),
    noteLengths: Uint8Array.of(4),
    frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88, 0, 0, 1, 0x32),
  }
  const star = { ...ground, headerOrder: Uint8Array.of(6) }
  const audio = new GameAudio({ [GroundMusic]: ground, [StarPowerMusic]: star })
  const area = { musicTrack: GroundMusic }
  await audio.activate()
  audio.step(undefined, area)
  audio.step({ areaMusic: StarPowerMusic }, area)
  for (let frame = 0; frame < 4; frame++) audio.step(undefined, area)
  audio.step({ areaMusic: GroundMusic }, area)
  assert.deepEqual(sources.map(source => Math.round(source.startedAt! * NTSC_FRAME_RATE)), [1, 2, 6, 7])
  assert.equal(sources[0].stoppedAt, sources[1].startedAt)
  assert.notEqual(sources[1].buffer, sources[0].buffer)
  assert.equal(sources[2].buffer, sources[1].buffer)
  assert.equal(sources[2].stoppedAt, sources[3].startedAt)
  assert.equal(sources[3].buffer, sources[0].buffer)

  const starOnlyAudio = new GameAudio({ [StarPowerMusic]: star })
  await starOnlyAudio.activate()
  starOnlyAudio.step({ areaMusic: StarPowerMusic }, area)
  starOnlyAudio.step({ areaMusic: GroundMusic }, area)
  for (let frame = 0; frame < 8; frame++) starOnlyAudio.step(undefined, area)
  assert.equal(sources.length, 5)
  assert.equal(Math.round(sources[4].stoppedAt! * NTSC_FRAME_RATE), 2)
})

test('area music selects the area type unless cloud or pipe-intro takes precedence', () => {
  const area = resolveAreaData(0, 0)
  for (const [areaType, cloudTypeOverride, playerEntranceCtrl, track] of [
    [0, 0, 2, WaterMusic], [1, 0, 2, GroundMusic], [2, 0, 2, UndergroundMusic], [3, 0, 2, CastleMusic],
    [1, 1, 2, CloudMusic], [1, 1, 6, PipeIntroMusic], [1, 0, 7, PipeIntroMusic],
  ] as const) {
    const game = new WorldOneGame({ ...area, areaType, header: { ...area.header, cloudTypeOverride, playerEntranceCtrl } })
    assert.equal(game.attempt.musicTrack, track)
  }
})

test('Mobile Safari unlock sets playback audioSession, plays silent unlock buffer, and avoids suspended tick drift', async t => {
  let state: 'suspended' | 'interrupted' | 'running' = 'suspended'
  let resumeCalls = 0
  const startedSources: { startedAt: number; length: number }[] = []
  const audioSession = { type: 'ambient' }
  const origContext = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext')
  const origWebkit = Object.getOwnPropertyDescriptor(globalThis, 'webkitAudioContext')
  const origNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')

  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: undefined })
  Object.defineProperty(globalThis, 'webkitAudioContext', {
    configurable: true,
    value: class {
      readonly sampleRate = 48000
      readonly destination = {}
      get currentTime(): number { return 0 }
      get state(): string { return state }
      createBuffer(_channels: number, samples: number, rate: number) {
        const pcm = new Float32Array(samples)
        return { length: samples, duration: samples / rate, getChannelData: () => pcm }
      }
      createBufferSource() {
        let buf: { length: number } | undefined
        return {
          set buffer(value: { length: number } | undefined) { buf = value },
          get buffer() { return buf },
          playbackRate: { value: 1 },
          connect(): void {},
          disconnect(): void {},
          start(when: number): void {
            startedSources.push({ startedAt: when, length: buf?.length ?? 0 })
          },
          stop(): void {},
        }
      }
      async resume(): Promise<void> {
        resumeCalls++
      }
    },
  })
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { audioSession },
  })
  t.after(() => {
    if (origContext) Object.defineProperty(globalThis, 'AudioContext', origContext)
    else Reflect.deleteProperty(globalThis, 'AudioContext')
    if (origWebkit) Object.defineProperty(globalThis, 'webkitAudioContext', origWebkit)
    else Reflect.deleteProperty(globalThis, 'webkitAudioContext')
    if (origNavigator) Object.defineProperty(globalThis, 'navigator', origNavigator)
    else Reflect.deleteProperty(globalThis, 'navigator')
  })

  const audio = new GameAudio()
  await audio.activate()
  assert.equal(audioSession.type, 'playback')
  assert.equal(resumeCalls, 1)
  // Exactly one 1-sample silent unlock buffer started synchronously at t=0.
  assert.deepEqual(startedSources, [{ startedAt: 0, length: 1 }])
  assert.equal(audio.isRunning, false)

  // Stepping 120 frames while suspended/interrupted must not advance nextAudioTick or queue sources.
  for (let i = 0; i < 60; i++) audio.step({ squareOne: Sfx_SmallJump })
  state = 'interrupted'
  for (let i = 0; i < 60; i++) audio.step({ squareOne: Sfx_SmallJump })
  assert.equal(startedSources.length, 1)

  // Re-activating transitions to running; the very next effect schedules at 1 frame, not 121 frames out.
  state = 'running'
  await audio.activate()
  assert.equal(audio.isRunning, true)
  audio.step({ squareOne: Sfx_SmallJump })
  assert.equal(startedSources.length, 2)
  assert.equal(Math.round(startedSources[1].startedAt * NTSC_FRAME_RATE), 1)
})

test('the stomp cue has two audible parts separated by its silent envelope gap', () => {
  const sampleRate = 48000
  const samples = synthesizeSquareOneCue(Sfx_EnemyStomp, sampleRate)
  const onlySilence = (start: number, end: number) => samples
    .subarray(Math.round(start * sampleRate), Math.round(end * sampleRate)).every(sample => sample === 0)
  assert.ok(Math.abs(samples.length / sampleRate - 0.2163) < 0.001)
  assert.equal(onlySilence(0.06, 0.08), false)
  assert.equal(onlySilence(0.09, 0.11), true)
  assert.equal(onlySilence(0.14, 0.18), false)
})

test('the smack cue has two short pulses with silence between them and before expiry', () => {
  const rate = 48000
  const samples = synthesizeSquareOneCue(Sfx_EnemySmack, rate)
  const onlySilence = (start: number, end: number) => samples
    .subarray(Math.round(start * rate), Math.round(end * rate)).every(sample => sample === 0)
  assert.ok(Math.abs(samples.length / rate - 0.2163) < 0.001)
  assert.equal(onlySilence(0.002, 0.014), false)
  assert.equal(onlySilence(0.02, 0.09), true)
  assert.equal(onlySilence(0.102, 0.113), false)
  assert.equal(onlySilence(0.119, 0.21), true)
})

test('extracted music data plays every area and event track through the sequencer', () => {
  const play = (data: Parameters<typeof MusicSequencer>[0], loop: number | null, mode: Parameters<typeof MusicSequencer>[3] = 'normal', noise = false) => {
    const sequencer = new MusicSequencer(data, loop, 0, mode, noise)
    let sections = 0
    for (let tick = 0; tick < 20000 && !sequencer.finished; tick++) {
      if (sequencer.step()?.sectionStarted) sections++
    }
    return { finished: sequencer.finished, sections }
  }
  // Ground loops from Part 1, skipping the lead-in; other area tracks loop their single header.
  assert.deepEqual(play(areaMusicTracks[GroundMusic], 1, 'normal', true), { finished: false, sections: 123 })
  assert.deepEqual(play(areaMusicTracks[WaterMusic], 0, 'long-notes', true), { finished: false, sections: 14 })
  assert.deepEqual(play(areaMusicTracks[UndergroundMusic], 0, 'shared'), { finished: false, sections: 27 })
  assert.deepEqual(play(areaMusicTracks[CastleMusic], 0, 'long-notes'), { finished: false, sections: 42 })
  assert.deepEqual(play(areaMusicTracks[CloudMusic], 0, 'normal', true), { finished: false, sections: 105 })
  assert.deepEqual(play(areaMusicTracks[StarPowerMusic], 0, 'normal', true), { finished: false, sections: 105 })
  assert.deepEqual(play(areaMusicTracks[PipeIntroMusic], null, 'normal', true), { finished: true, sections: 1 })
  assert.deepEqual(play(eventMusicTracks[DeathMusic], null), { finished: true, sections: 1 })
  assert.deepEqual(play(eventMusicTracks[GameOverMusic], null), { finished: true, sections: 1 })
  assert.deepEqual(play(eventMusicTracks[AltGameOverMusic], null), { finished: true, sections: 1 })
  assert.deepEqual(play(eventMusicTracks[VictoryMusic], 0), { finished: false, sections: 53 })
  assert.deepEqual(play(eventMusicTracks[EndOfCastleMusic], null, 'castle-clear'), { finished: true, sections: 1 })
  assert.deepEqual(play(eventMusicTracks[EndOfLevelMusic], null, 'long-notes'), { finished: true, sections: 1 })
  assert.deepEqual(play(eventMusicTracks[TimeRunningOutMusic], null, 'long-notes'), { finished: true, sections: 1 })
})
