import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { chrBytes, TitleScreenData, TITLE_SCREEN_DATA_OFFSET, loadChrBytes } from '../../src/constants/chrBytes'
import {
  clearCachedRom,
  loadCachedRom,
  loadRomData,
  loadRomDataWithPatch,
  parseInesRom,
  ROM_CACHE_STORAGE_KEY,
  saveCachedRom,
  type RomCacheStorage,
} from '../../src/romLoader'
import { applyIpsPatch, isIpsContent } from '../../src/ipsPatch'
import { findAreaPointer, getAreaDataAddrs, hasAreaData, resolveAreaData } from '../../src/areaPointer'
import { A_Button, B_Button, Down_Dir, Left_Dir, MinusWorld, Right_Dir, Select_Button, Start_Button, Up_Dir } from '../../src/constants/gameConstants'
import { Bowser } from '../../src/constants/enemyIds'
import { BG_TILE_BANK_OFFSET, decodeTile } from '../../src/chrDecoder'
import { evaluateSpriteScanlines } from '../../src/spriteEvaluation'
import { GameAudio } from '../../src/gameAudio'
import { areaMusicTracks, eventMusicTracks } from '../../src/constants/musicData'
import { formatRandomRegisterHex, parseRandomRegisterHex, WorldOneGame } from '../../src/worldOneGame'
import { isZipArchive, parseBk2File, parseBk2Header, parseBk2InputLog } from '../../src/bk2'
import { isFm2Content, parseFm2File, parseFm2Header, parseFm2Text } from '../../src/fm2'
import { MoviePlayer, movieBootFrames, parseMovieFile } from '../../src/movie'
import { InputHistory, loadQuicksaveSlot, parseQuicksaveData, QUICKSAVE_SLOT_COUNT, quicksaveStorageKey, replayQuicksave, saveQuicksaveSlot } from '../../src/quicksave'
import { BlockBuffer, STRUCK_BLOCK_METATILE } from '../../src/blockBuffer'
import { BlockObjects } from '../../src/blockObjects'
import {
  clampFloat,
  clampInt,
  isFormControlTarget,
  mapKeyCodeToJoypad,
  mapTouchButtonName,
  resolveActionClusterTouch,
  resolveDpadTouch,
} from '../../src/browserInput'
import { Sfx_GrowVine, Sfx_PipeDown_Injury } from '../../src/constants/bitmasks'
import { Goomba } from '../../src/constants/enemyIds'
import { EnemySystem } from '../../src/enemies'
import { FrameRenderer, paletteKeyFor, resolvePlayfieldPalettes } from '../../src/frameRenderer'
import { Flagpole } from '../../src/flagpole'
import { FireballSystem } from '../../src/fireballs'
import { DASH_TILE, SPACE_TILE } from '../../src/gameText'
import { createGlitchToggles } from '../../src/glitches'
import { MiscObjects } from '../../src/miscObjects'
import { Nametable } from '../../src/nametableModel'
import { NES_PALETTE_RGBA32 } from '../../src/paletteModel'
import { MarioPlayer, PlayerState, SMALL_PLAYER_SPRITE_Y_OFFSET } from '../../src/player'
import { renderLifeScreen, renderStatusBar } from '../../src/statusBarRenderer'
import { finishIntermission, TEST_ROM_BYTES } from './helpers'

test('all 34 extracted area and enemy streams resolve for every world area', () => {
  for (let world = 0; world < 8; world++) {
    for (let area = 0; area < (world === 2 || world === 7 ? 4 : 5); area++) {
      const pointer = findAreaPointer(world, area)
      assert.equal(hasAreaData(pointer), true, `World ${world + 1}-${area + 1} pointer $${pointer.toString(16)}`)
      const resolved = getAreaDataAddrs(pointer)
      assert.equal(resolved.areaData.at(-1), 0xfd, `World ${world + 1}-${area + 1} area terminator`)
      assert.equal(resolved.enemyData.at(-1), 0xff, `World ${world + 1}-${area + 1} enemy terminator`)
    }
  }
})

test('ROM loader consolidates TitleScreenData into chrBytes, handles trainers, and invalidates tile cache', () => {
  assert.equal(TitleScreenData.buffer, chrBytes.buffer)
  assert.equal(TitleScreenData.byteOffset, chrBytes.byteOffset + TITLE_SCREEN_DATA_OFFSET)

  // Verify a ROM with a 512-byte iNES trainer extracts identical PRG and CHR banks.
  const trainerRom = new Uint8Array(TEST_ROM_BYTES.length + 512)
  trainerRom.set(TEST_ROM_BYTES.subarray(0, 16), 0)
  trainerRom[6] |= 0x04
  trainerRom.set(TEST_ROM_BYTES.subarray(16), 16 + 512)
  const parsedPlain = parseInesRom(TEST_ROM_BYTES)
  const parsedTrainer = parseInesRom(trainerRom)
  assert.deepEqual(parsedTrainer.prgRom, parsedPlain.prgRom)
  assert.deepEqual(parsedTrainer.chrRom, parsedPlain.chrRom)

  // Reloading CHR invalidates decodeTile's cache.
  const originalTile0 = decodeTile(0).slice()
  const modifiedChr = parsedPlain.chrRom.slice()
  modifiedChr.fill(0xff, 0, 16)
  loadChrBytes(modifiedChr)
  try {
    assert.deepEqual(decodeTile(0), new Uint8Array(64).fill(3))
  } finally {
    loadChrBytes(parsedPlain.chrRom)
  }
  assert.deepEqual(decodeTile(0), originalTile0)
})

test('ROM loader rejects invalid or non-SMB1 ROM files without corrupting loaded data', () => {
  const snapshotChr = chrBytes.slice()

  assert.throws(() => loadRomData(new Uint8Array([0x00, 0x01, 0x02])), /missing iNES header/)

  const wrongBanks = TEST_ROM_BYTES.slice()
  wrongBanks[4] = 4
  assert.throws(() => loadRomData(wrongBanks), /Unsupported NES ROM/)

  const truncated = TEST_ROM_BYTES.slice(0, 20000)
  assert.throws(() => loadRomData(truncated), /Truncated NES ROM/)

  const badTitleChr = TEST_ROM_BYTES.slice()
  badTitleChr.fill(0xff, 16 + 0x8000 + TITLE_SCREEN_DATA_OFFSET, 16 + 0x8000 + 0x2000)
  assert.throws(() => loadRomData(badTitleChr), /title screen data/)

  const badMusicPrg = TEST_ROM_BYTES.slice()
  badMusicPrg[16 + 0x790d] = 0x00
  assert.throws(() => loadRomData(badMusicPrg), /music header offset/)

  // ROM localStorage cache round-trips valid ROMs, clears on uncheck, and purges corrupt entries.
  const store = new Map<string, string>()
  const storage: RomCacheStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => { store.set(key, value) },
    removeItem: key => { store.delete(key) },
  }
  assert.equal(loadCachedRom(storage), undefined)
  assert.throws(() => saveCachedRom(new Uint8Array([1, 2, 3]), storage), /missing iNES header/)
  assert.equal(store.has(ROM_CACHE_STORAGE_KEY), false)

  saveCachedRom(TEST_ROM_BYTES, storage)
  assert.equal(store.has(ROM_CACHE_STORAGE_KEY), true)
  assert.deepEqual(loadCachedRom(storage), TEST_ROM_BYTES)

  clearCachedRom(storage)
  assert.equal(store.has(ROM_CACHE_STORAGE_KEY), false)
  assert.equal(loadCachedRom(storage), undefined)

  store.set(ROM_CACHE_STORAGE_KEY, 'not-valid-rom-data')
  assert.equal(loadCachedRom(storage), undefined)
  assert.equal(store.has(ROM_CACHE_STORAGE_KEY), false)

  const badAreaPrg = TEST_ROM_BYTES.slice()
  badAreaPrg[16 + 0x1d4e] = 0x00
  assert.throws(() => loadRomData(badAreaPrg), /area stream address/)

  assert.deepEqual(chrBytes, snapshotChr)
})

const ipsBytes = (...parts: (string | number)[]): Uint8Array => {
  const bytes: number[] = []
  for (const part of parts) {
    if (typeof part === 'string') bytes.push(...[...part].map(char => char.charCodeAt(0)))
    else bytes.push(part)
  }
  return new Uint8Array(bytes)
}

test('applyIpsPatch applies literal and RLE records without mutating the base ROM', () => {
  const rom = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  const patch = ipsBytes(
    'PATCH',
    0x00, 0x00, 0x02, 0x00, 0x03, 0xaa, 0xbb, 0xcc, // literal: bytes 2..4
    0x00, 0x00, 0x06, 0x00, 0x00, 0x00, 0x02, 0xee, // RLE: bytes 6..7 = 0xee
    'EOF',
  )
  assert.equal(isIpsContent(patch), true)
  assert.equal(isIpsContent(rom), false)
  const patched = applyIpsPatch(rom, patch)
  assert.deepEqual(patched, new Uint8Array([0, 1, 0xaa, 0xbb, 0xcc, 5, 0xee, 0xee, 8, 9]))
  assert.deepEqual(rom, new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]))
})

test('applyIpsPatch rejects bad headers, truncated records, and out-of-range writes', () => {
  const rom = new Uint8Array(16)
  assert.throws(() => applyIpsPatch(rom, new Uint8Array([1, 2, 3])), /missing PATCH header/)
  assert.throws(() => applyIpsPatch(rom, ipsBytes('PATCH')), /Truncated IPS patch/)
  assert.throws(
    () => applyIpsPatch(rom, ipsBytes('PATCH', 0, 0, 0x0e, 0, 4, 1, 2, 3, 4, 'EOF')),
    /past the end of the 16-byte ROM/,
  )
  assert.throws(
    () => applyIpsPatch(rom, ipsBytes('PATCH', 0, 0, 0x0e, 0, 0, 0, 4, 0xee, 'EOF')),
    /past the end of the 16-byte ROM/,
  )
})

test('Super Kaizo Bros.ips loads on top of the base ROM and keeps fixed table offsets', () => {
  const patchPath = path.resolve(__dirname, '../Super Kaizo Bros.ips')
  if (!fs.existsSync(patchPath)) return
  const patchBytes = new Uint8Array(fs.readFileSync(patchPath))
  assert.equal(isIpsContent(patchBytes), true)

  const patched = applyIpsPatch(TEST_ROM_BYTES, patchBytes)
  assert.equal(patched.length, TEST_ROM_BYTES.length)
  // Pointer tables ($9cb4-$9d70) are untouched, so every fixed-offset loader
  // still reads the same tables; the CHR write lands on TitleScreenData.
  assert.deepEqual(
    patched.subarray(16 + 0x1cb4, 16 + 0x1d70),
    TEST_ROM_BYTES.subarray(16 + 0x1cb4, 16 + 0x1d70),
  )
  assert.notEqual(patched[16 + 0x8000 + TITLE_SCREEN_DATA_OFFSET], TEST_ROM_BYTES[16 + 0x8000 + TITLE_SCREEN_DATA_OFFSET])

  const snapshotChr = chrBytes.slice()
  try {
    loadRomDataWithPatch(TEST_ROM_BYTES, patchBytes)
    assert.notDeepEqual(chrBytes, snapshotChr)
    // All 34 streams still resolve through the unchanged pointer tables.
    for (let world = 0; world < 8; world++) {
      for (let area = 0; area < (world === 2 || world === 7 ? 4 : 5); area++) {
        assert.equal(hasAreaData(findAreaPointer(world, area)), true)
      }
    }
  } finally {
    loadRomData(TEST_ROM_BYTES)
  }
})

test('parseBk2File extracts and parses Super_Mario_Bros_crash_1105f.bk2 and runs on WorldOneGame', async () => {
  const bk2Path = path.resolve(__dirname, '../../movies/Super_Mario_Bros_crash_1105f.bk2')
  const bytes = new Uint8Array(fs.readFileSync(bk2Path))
  const movie = await parseBk2File(bytes)

  assert.equal(movie.frames.length, 1105)
  assert.equal(movie.header.GameName, 'Super Mario Bros')
  assert.equal(movie.header.Platform, 'NES')
  assert.deepEqual(movie.frames[0], { buttons: 0, buttons2: 0, power: false, reset: false })
  assert.equal(movie.frames[37].buttons, Start_Button)
  assert.equal(movie.frames[196].buttons, Left_Dir | Right_Dir)
  assert.equal(movie.frames[197].buttons, Right_Dir | A_Button)

  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.screen = 'title'
  const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  for (const frame of movie.frames) {
    game.stepWithAudio(frame.buttons, audio, frame.buttons2)
  }
  assert.equal(game.screen, 'playing')
  assert.ok(game.attempt.player.x > 40)
})

test('BK2 parser handles custom LogKey layouts, P2 inputs, Power/Reset, plain text, and invalid files', async () => {
  const log = [
    '[Input]',
    'LogKey:#Reset|Power|#P1 A|P1 B|P1 Start|P1 Right|#P2 Up|P2 Select|',
    '|..|....|..|',
    '|r.|A..R|Us|',
    '|.P|.BS.|..|',
    '[/Input]',
  ].join('\r\n')

  const frames = parseBk2InputLog(log)
  assert.deepEqual(frames, [
    { buttons: 0, buttons2: 0, power: false, reset: false },
    { buttons: A_Button | Right_Dir, buttons2: Up_Dir | Select_Button, power: false, reset: true },
    { buttons: B_Button | Start_Button, buttons2: 0, power: true, reset: false },
  ])

  const plainMovie = await parseBk2File(new TextEncoder().encode(log))
  assert.equal(plainMovie.frames.length, 3)

  const savestateBk2Path = path.resolve(__dirname, '../../movies/SMB_walljump_Bizhawk.bk2')
  const savestateBk2Bytes = new Uint8Array(fs.readFileSync(savestateBk2Path))
  await assert.rejects(() => parseMovieFile(savestateBk2Bytes, 'SMB_walljump_Bizhawk.bk2'), /savestate/)
  await assert.rejects(() => parseBk2File(new Uint8Array([1, 2, 3, 4])), /Invalid BK2 file/)
  assert.throws(() => parseBk2InputLog('[Input]\nLogKey:#Power|Reset|\n[/Input]'), /no input frames/)
})

test('FM2 parser decodes text, binary, fourscore, zapper ports, length caps, and rejects savestates/invalid input', async () => {
  const fm2Text = [
    'version 3',
    'emuVersion 22020',
    'romFilename Super Mario Bros. (W) [!]',
    'port0 1',
    'port1 1',
    'port2 0',
    '|0|........|........||',
    '|0|RLDUTSBA|..D.T..A||',
    '|1|R      A|        ||',
    '|2|....T...|..D.....||',
    '|3|........|||',
  ].join('\r\n')

  const parsed = parseFm2Text(fm2Text)
  assert.equal(parsed.header.version, '3')
  assert.equal(parsed.header.romFilename, 'Super Mario Bros. (W) [!]')
  assert.deepEqual(parsed.frames, [
    { buttons: 0, buttons2: 0, power: false, reset: false },
    {
      buttons: Right_Dir | Left_Dir | Down_Dir | Up_Dir | Start_Button | Select_Button | B_Button | A_Button,
      buttons2: Down_Dir | Start_Button | A_Button,
      power: false,
      reset: false,
    },
    { buttons: Right_Dir | A_Button, buttons2: 0, power: false, reset: true },
    { buttons: Start_Button, buttons2: Down_Dir, power: true, reset: false },
    { buttons: 0, buttons2: 0, power: true, reset: true },
  ])

  const zapperAndLength = parseFm2Text([
    'version 3',
    'port0 1',
    'port1 2',
    'length 1',
    '|0|R......A|120 080 1 0 0||',
    '|0|.L......|000 000 0 0 0||',
  ].join('\n'))
  assert.deepEqual(zapperAndLength.frames, [
    { buttons: Right_Dir | A_Button, buttons2: 0, power: false, reset: false },
  ])

  const fourscoreMovie = parseFm2Text([
    'version 3',
    'fourscore 1',
    'port0 0',
    'port1 0',
    '|0|R.......|.L......|..D.....|...U....||',
  ].join('\n'))
  assert.deepEqual(fourscoreMovie.frames, [
    { buttons: Right_Dir, buttons2: Left_Dir, power: false, reset: false },
  ])

  const binaryHeader = new TextEncoder().encode([
    'version 3',
    'port0 1',
    'port1 1',
    'binary 1',
    'length 2',
    '',
  ].join('\n') + '|')
  // Binary gamepad bit order: bit0=A, bit1=B, bit2=Select, bit3=Start, bit4=Up, bit5=Down, bit6=Left, bit7=Right
  const binaryRecords = Uint8Array.of(
    0x00, 0x80 | 0x01, 0x08 | 0x20, // frame 0: P1 Right+A, P2 Start+Down
    0x03, 0x02 | 0x40, 0x04 | 0x10, // frame 1: Reset+Power, P1 B+Left, P2 Select+Up
    0x00, 0xff, 0xff,               // frame 2: excluded by length 2
  )
  const binaryBytes = new Uint8Array(binaryHeader.byteLength + binaryRecords.byteLength)
  binaryBytes.set(binaryHeader, 0)
  binaryBytes.set(binaryRecords, binaryHeader.byteLength)

  const binaryMovie = parseFm2File(binaryBytes)
  assert.deepEqual(binaryMovie.frames, [
    { buttons: Right_Dir | A_Button, buttons2: Start_Button | Down_Dir, power: false, reset: false },
    { buttons: B_Button | Left_Dir, buttons2: Select_Button | Up_Dir, power: true, reset: true },
  ])

  assert.throws(() => parseFm2Text('version 3\nsavestate 0x1234\n|0|........|||'), /savestate/)
  assert.throws(() => parseFm2File(new TextEncoder().encode('version 3\n')), /missing input log/)
  assert.throws(() => parseFm2Text('version 3\n|bad|........|||'), /no input frames/)
})

test('parseMovieFile dispatches BK2 and FM2 files and FM2 replays identically to BK2 on WorldOneGame', async () => {
  const bk2Path = path.resolve(__dirname, '../../movies/Super_Mario_Bros_crash_1105f.bk2')
  const bk2Bytes = new Uint8Array(fs.readFileSync(bk2Path))
  const bk2Movie = await parseMovieFile(bk2Bytes, 'Super_Mario_Bros_crash_1105f.bk2')

  const fm2Lines = [
    'version 3',
    'emuVersion 22020',
    'port0 1',
    'port1 0',
    'port2 0',
  ]
  const buttonSpec: Array<[number, string]> = [
    [Right_Dir, 'R'], [Left_Dir, 'L'], [Down_Dir, 'D'], [Up_Dir, 'U'],
    [Start_Button, 'T'], [Select_Button, 'S'], [B_Button, 'B'], [A_Button, 'A'],
  ]
  for (const frame of bk2Movie.frames) {
    const cmd = (frame.reset ? 1 : 0) | (frame.power ? 2 : 0)
    const p1 = buttonSpec.map(([bit, ch]) => (frame.buttons & bit) ? ch : '.').join('')
    fm2Lines.push(`|${cmd}|${p1}|||`)
  }
  const fm2Bytes = new TextEncoder().encode(fm2Lines.join('\n'))

  const fm2ByExt = await parseMovieFile(fm2Bytes, 'run.fm2')
  const fm2ByContent = await parseMovieFile(fm2Bytes)
  assert.deepEqual(fm2ByExt.frames, bk2Movie.frames)
  assert.deepEqual(fm2ByContent.frames, bk2Movie.frames)

  const bk2Game = new WorldOneGame(resolveAreaData(0, 0))
  bk2Game.screen = 'title'
  const fm2Game = new WorldOneGame(resolveAreaData(0, 0))
  fm2Game.screen = 'title'
  for (let i = 0; i < bk2Movie.frames.length; i++) {
    bk2Game.step(bk2Movie.frames[i].buttons, bk2Movie.frames[i].buttons2)
    fm2Game.step(fm2ByExt.frames[i].buttons, fm2ByExt.frames[i].buttons2)
  }
  assert.equal(fm2Game.screen, bk2Game.screen)
  assert.equal(fm2Game.attempt.player.x, bk2Game.attempt.player.x)
  assert.equal(fm2Game.attempt.player.y, bk2Game.attempt.player.y)

  await assert.rejects(() => parseMovieFile(new Uint8Array([1, 2, 3, 4])), /Unsupported movie file/)
})

test('MoviePlayer replays SMB1-45403-updated.fm2 and QuickNES BK2 to Bowser axe and handles boot/area-init timing', async () => {
  assert.equal(movieBootFrames({ Core: 'QuickNes', MovieVersion: 'BizHawk v2.0.0' }), 6)
  assert.equal(movieBootFrames({ Core: 'NesHawk', MovieVersion: 'BizHawk v2.0.0' }), 7)
  assert.equal(movieBootFrames({ version: '3', NewPPU: '1' }), 7)
  assert.equal(movieBootFrames({ version: '3', NewPPU: '0' }), 8)
  assert.equal(movieBootFrames({ version: '3' }), 8)

  const fm2Path = path.resolve(__dirname, '../../movies/SMB1-45403-updated.fm2')
  const fm2Movie = await parseMovieFile(new Uint8Array(fs.readFileSync(fm2Path)), 'SMB1-45403-updated.fm2')
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.preparePowerOnTitle()
  const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  const player = new MoviePlayer(fm2Movie)
  let axeFrame = -1
  while (!player.finished) {
    player.step(game, audio)
    if (axeFrame < 0 && game.attempt.castleEndTask === 'bridgeCollapse') {
      axeFrame = player.frameIndex
    }
  }
  assert.equal(game.worldNumber, 7)
  assert.equal(game.levelNumber, 3)
  assert.equal(game.attempt.castleEndTask, 'bridgeCollapse')
  assert.equal(axeFrame, 17867)
  assert.deepEqual([game.attempt.player.x, game.attempt.player.y], [4804, 110])

  // QuickNES BK2 movie with early Start presses during the 24 title-setup NMIs.
  const bk2Path = path.resolve(__dirname, '../../movies/smb1 tas.bk2')
  const bk2Movie = await parseMovieFile(new Uint8Array(fs.readFileSync(bk2Path)), 'smb1 tas.bk2')
  const bk2Game = new WorldOneGame(resolveAreaData(0, 0))
  bk2Game.preparePowerOnTitle()
  const bk2Audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  const bk2Player = new MoviePlayer(bk2Movie)
  assert.equal(bk2Player.resolvedBootFrames, 6)
  let bk2AxeFrame = -1
  while (!bk2Player.finished) {
    bk2Player.step(bk2Game, bk2Audio)
    if (bk2AxeFrame < 0 && bk2Game.attempt.castleEndTask === 'bridgeCollapse') {
      bk2AxeFrame = bk2Player.frameIndex
    }
  }
  assert.equal(bk2Game.worldNumber, 7)
  assert.equal(bk2Game.levelNumber, 3)
  assert.equal(bk2Game.attempt.castleEndTask, 'bridgeCollapse')
  assert.equal(bk2AxeFrame, 18169)
  assert.deepEqual([bk2Game.attempt.player.x, bk2Game.attempt.player.y], [4804, 110])

  // Custom MoviePlayer timing overrides and power-on hardware state hooks.
  const customBoot = new WorldOneGame(resolveAreaData(0, 0))
  const customSeed = parseRandomRegisterHex('deadbeef010203')
  assert.ok(customSeed)
  assert.equal(parseRandomRegisterHex('bad'), undefined)
  customBoot.preparePowerOnTitle({
    intervalControl: 7,
    frameCounter: 42,
    prngSeed: customSeed,
    prngInitialShifts: 0,
    worldSelectUnlocked: true,
  })
  assert.equal(customBoot.intervalControlValue, 7)
  assert.equal(customBoot.frameCounterValue, 42)
  assert.equal(customBoot.randomRegisterHex, 'deadbeef010203')
  assert.equal(customBoot.worldSelectUnlocked, true)

  const customMovie = new MoviePlayer({
    header: { version: '3', NewPPU: '0' },
    frames: Array.from({ length: 6 }, () => ({ buttons: 0, buttons2: 0, power: false, reset: false })),
  }, { bootFrames: 2, areaInitLagFrames: 0 })
  assert.equal(customMovie.resolvedBootFrames, 2)
  assert.equal(customMovie.resolvedAreaInitLagFrames, 0)
  const ranFlags = []
  while (!customMovie.finished) {
    ranFlags.push(customMovie.step(customBoot)?.ranNmi)
  }
  assert.deepEqual(ranFlags, [false, false, true, true, true, true])

  // Unlimited scanline sprite evaluation bypasses the 8-sprite hardware cap.
  const tenSprites = Array.from({ length: 10 }, (_, i) => ({ oamOffset: i * 4, y: 40 }))
  const limited = evaluateSpriteScanlines(tenSprites)
  assert.equal(limited[8], 0)
  assert.equal(limited[9], 0)
  const unlimited = evaluateSpriteScanlines(tenSprites, 0)
  assert.equal(unlimited[8], 0xff)
  assert.equal(unlimited[9], 0xff)
})

test('quicksave supports 9 storage slots and replays deterministic game and audio state', () => {
  const store = new Map<string, string>()
  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value) },
  }

  const titleArea = resolveAreaData(0, 0)
  const game = new WorldOneGame(titleArea)
  game.screen = 'title'
  const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  const history = new InputHistory()

  const stepAndRecord = (buttons: number, frames = 1, buttons2 = 0) => {
    for (let i = 0; i < frames; i++) {
      game.stepWithAudio(buttons, audio, buttons2)
      history.recordFrame(buttons, buttons2)
    }
  }

  stepAndRecord(0, 10)
  stepAndRecord(Start_Button, 1)
  stepAndRecord(0, 175)
  stepAndRecord(Right_Dir | B_Button, 40)
  stepAndRecord(Right_Dir | B_Button | A_Button, 15)
  stepAndRecord(Right_Dir, 25)

  assert.equal(game.screen, 'playing')
  const savedSnapshot = {
    x: game.attempt.player.x,
    y: game.attempt.player.y,
    scrollX: game.attempt.scrollX,
    score: game.score,
    coins: game.coins,
    lives: game.lives,
    world: game.worldNumber,
    level: game.levelNumber,
    time: game.time,
    eventMusicActive: audio.eventMusicActive,
  }

  for (let slot = 1; slot <= QUICKSAVE_SLOT_COUNT; slot++) {
    saveQuicksaveSlot(slot, history, { world: game.worldNumber, level: game.levelNumber }, mockStorage)
  }
  assert.throws(() => saveQuicksaveSlot(0, history, { world: 0, level: 0 }, mockStorage), RangeError)
  assert.throws(() => saveQuicksaveSlot(10, history, { world: 0, level: 0 }, mockStorage), RangeError)

  // Continue playing and reset so live state diverges from slot 1.
  stepAndRecord(Left_Dir, 30)
  game.reset()
  history.recordReset()
  stepAndRecord(0, 5)
  assert.equal(game.screen, 'title')

  // Save the post-reset state in slot 9 and verify slot 1 still restores the mid-level state.
  saveQuicksaveSlot(9, history, { world: game.worldNumber, level: game.levelNumber }, mockStorage)

  const loaded1 = loadQuicksaveSlot(1, mockStorage)
  assert.ok(loaded1)
  assert.equal(loaded1.frames, 266)
  const restored1 = replayQuicksave(loaded1, titleArea, areaMusicTracks, eventMusicTracks)
  assert.deepEqual({
    x: restored1.game.attempt.player.x,
    y: restored1.game.attempt.player.y,
    scrollX: restored1.game.attempt.scrollX,
    score: restored1.game.score,
    coins: restored1.game.coins,
    lives: restored1.game.lives,
    world: restored1.game.worldNumber,
    level: restored1.game.levelNumber,
    time: restored1.game.time,
    eventMusicActive: restored1.audio.eventMusicActive,
  }, savedSnapshot)

  const loaded9 = loadQuicksaveSlot(9, mockStorage)
  assert.ok(loaded9)
  const restored9 = replayQuicksave(loaded9, titleArea, areaMusicTracks, eventMusicTracks)
  assert.equal(restored9.game.screen, 'title')

  const powerOnHistory = new InputHistory()
  const bootOpts = {
    intervalControl: 11,
    frameCounter: 5,
    prngSeed: parseRandomRegisterHex('a5123456789abc')!,
    prngInitialShifts: 2,
    worldSelectUnlocked: true,
  }
  powerOnHistory.clear(true, bootOpts)
  const powerOnGame = new WorldOneGame(titleArea)
  powerOnGame.preparePowerOnTitle(bootOpts)
  const powerOnAudio = new GameAudio(areaMusicTracks, eventMusicTracks)
  for (const [buttons, count] of [[0, 29], [Start_Button, 1], [0, 175]] as const) {
    for (let i = 0; i < count; i++) {
      powerOnGame.stepWithAudio(buttons, powerOnAudio)
      powerOnHistory.recordFrame(buttons)
    }
  }
  saveQuicksaveSlot(2, powerOnHistory, { world: powerOnGame.worldNumber, level: powerOnGame.levelNumber }, mockStorage)
  const loaded2 = loadQuicksaveSlot(2, mockStorage)
  assert.ok(loaded2?.powerOnBoot)
  assert.equal(loaded2?.bootOptions?.prngSeedHex, formatRandomRegisterHex(bootOpts.prngSeed))
  const restored2 = replayQuicksave(loaded2, titleArea, areaMusicTracks, eventMusicTracks)
  assert.equal(restored2.game.intervalControlValue, powerOnGame.intervalControlValue)
  assert.equal(restored2.game.frameCounterValue, powerOnGame.frameCounterValue)
  assert.equal(restored2.game.randomRegisterHex, powerOnGame.randomRegisterHex)
  assert.equal(restored2.game.worldSelectUnlocked, true)

  assert.throws(() => parseQuicksaveData('not json'), /Corrupt quicksave/)
  assert.throws(() => parseQuicksaveData(JSON.stringify({ version: 2, entries: [] })), /Unsupported quicksave/)
  assert.throws(() => parseQuicksaveData(JSON.stringify({ version: 1, entries: [[0, -1]] })), /Corrupt quicksave/)
})

test('BK2/FM2 header helpers, format detectors, and quicksaveStorageKey validate inputs', () => {
  assert.equal(isZipArchive(Uint8Array.of(0x50, 0x4b, 0x03, 0x04)), true)
  assert.equal(isZipArchive(Uint8Array.of(0x50, 0x4b, 0x01, 0x02)), false)
  assert.deepEqual(parseBk2Header('GameName Super Mario Bros\r\nPlatform NES\r\n\r\n'), {
    GameName: 'Super Mario Bros',
    Platform: 'NES',
  })

  const fm2Sample = 'version 3\r\nemuVersion 22020\r\n|0|........|||\r\n'
  assert.equal(isFm2Content(new TextEncoder().encode(fm2Sample)), true)
  assert.equal(isFm2Content(new TextEncoder().encode('not an fm2 file')), false)
  assert.deepEqual(parseFm2Header(fm2Sample), { version: '3', emuVersion: '22020' })

  assert.equal(quicksaveStorageKey(1), 'smb-quicksave-slot-1')
  assert.throws(() => quicksaveStorageKey(0), RangeError)
  assert.throws(() => quicksaveStorageKey(10), RangeError)
})

test('MoviePlayer replays lag-heavy smb1 playaround2.fm2 and 4-2 playaround.fm2 without desyncing', async () => {
  const playaroundPath = path.resolve(__dirname, '../../movies/smb1 playaround2.fm2')
  const playaroundMovie = await parseMovieFile(new Uint8Array(fs.readFileSync(playaroundPath)), 'smb1 playaround2.fm2')
  const playaroundGame = new WorldOneGame(resolveAreaData(0, 0))
  playaroundGame.preparePowerOnTitle()
  const playaroundAudio = new GameAudio(areaMusicTracks, eventMusicTracks)
  const playaroundPlayer = new MoviePlayer(playaroundMovie)
  const playaroundGameplayLags: number[] = []
  let axeFrame = -1
  while (!playaroundPlayer.finished) {
    const res = playaroundPlayer.step(playaroundGame, playaroundAudio)
    if (res?.ranNmi && playaroundGame.nmiOverranOnLastStep) {
      playaroundGameplayLags.push(playaroundPlayer.frameIndex + 1)
    }
    if (axeFrame < 0 && playaroundGame.worldNumber === 7 && playaroundGame.levelNumber === 3
      && playaroundGame.attempt.castleEndTask === 'bridgeCollapse') {
      axeFrame = playaroundPlayer.frameIndex
    }
  }
  assert.equal(playaroundGameplayLags.length, 68)
  assert.ok(playaroundGameplayLags.includes(35618))
  assert.equal(axeFrame, 84990)
  assert.equal(playaroundGame.worldNumber, 7)
  assert.equal(playaroundGame.levelNumber, 3)
  assert.equal(playaroundGame.attempt.castleEndTask, 'victoryWalk')
  assert.deepEqual(
    [playaroundGame.attempt.player.x, playaroundGame.attempt.player.y, playaroundGame.lives, playaroundGame.coins, playaroundGame.score],
    [4864, 3430, 6, 41, 569550],
  )

  const fourTwoPath = path.resolve(__dirname, '../../movies/4-2 playaround.fm2')
  const fourTwoMovie = await parseMovieFile(new Uint8Array(fs.readFileSync(fourTwoPath)), '4-2 playaround.fm2')
  const fourTwoGame = new WorldOneGame(resolveAreaData(0, 0))
  fourTwoGame.preparePowerOnTitle()
  const fourTwoAudio = new GameAudio(areaMusicTracks, eventMusicTracks)
  const fourTwoPlayer = new MoviePlayer(fourTwoMovie)
  const fourTwoGameplayLags: number[] = []
  while (!fourTwoPlayer.finished) {
    const res = fourTwoPlayer.step(fourTwoGame, fourTwoAudio)
    if (res?.ranNmi && fourTwoGame.nmiOverranOnLastStep) {
      fourTwoGameplayLags.push(fourTwoPlayer.frameIndex + 1)
    }
  }
  assert.deepEqual(fourTwoGameplayLags, [9910, 9915, 9921, 9923, 9927, 9929, 9931])
  assert.equal(fourTwoGame.worldNumber, 3)
  assert.equal(fourTwoGame.levelNumber, 1)
  assert.deepEqual(
    [fourTwoGame.attempt.player.x, fourTwoGame.attempt.player.y, fourTwoGame.lives, fourTwoGame.coins, fourTwoGame.score],
    [3175, 160, 3, 53, 58350],
  )
})

test('the 1-1 moonwalk movie keeps the camera scrolling after both directions are released', async () => {
  const file = 'Super Mario Bros. Moonwalk.fm2'
  const bytes = fs.readFileSync(path.resolve(__dirname, '../../movies', file))
  const movie = new MoviePlayer(await parseMovieFile(bytes, file))
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.preparePowerOnTitle()
  const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  while (movie.frameIndex < 400) movie.step(game, audio)
  const { attempt } = game
  const { x } = attempt.player
  const scroll = attempt.scrollX
  while (!movie.finished) {
    const result = movie.step(game, audio)
    assert.equal(result?.frame.buttons, 0)
    assert.ok(result?.ranNmi)
    const odd = (movie.frameIndex & 1) !== 0
    assert.deepEqual([attempt.player.x, attempt.player.xSpeed], [x - Number(odd), odd ? -1 : 1])
  }
  assert.ok(attempt.scrollX > scroll)
})

test('holding Left and Right into the first pipe matches wall contact and scroll in Mesen', async () => {
  const file = 'smb1 playaround2.fm2'
  const bytes = fs.readFileSync(path.resolve(__dirname, '../../movies', file))
  const { header, frames } = await parseMovieFile(bytes, file)
  const held = { buttons: Left_Dir | Right_Dir | B_Button, buttons2: 0, power: false, reset: false }
  const movie = new MoviePlayer({ header, frames: [...frames.slice(0, 391), ...Array.from({ length: 104 }, () => held)] })
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.preparePowerOnTitle()
  const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  while (movie.frameIndex < 400) movie.step(game, audio)
  const { attempt } = game
  assert.deepEqual([attempt.player.x, attempt.player.xSpeed, attempt.player.rightBlocked, attempt.scrollX],
    [434, 0, true, 323])
  while (!movie.finished) movie.step(game, audio)
  assert.deepEqual([attempt.player.x, attempt.player.xSpeed, attempt.player.xPositionFraction, attempt.scrollX],
    [434, 1, 160, 327])
})

test('the Small Fire Mario movie carries the castle hit through both pickups and fires from a small hitbox', async () => {
  const file = 'Super Mario Bros. Small Fire Mario.fm2'
  const bytes = fs.readFileSync(path.resolve(__dirname, '../../movies', file))
  const movie = new MoviePlayer(await parseMovieFile(bytes, file))
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.preparePowerOnTitle()
  const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  while (movie.frameIndex < 10379) movie.step(game, audio)
  const castle = game.attempt
  assert.deepEqual([castle.castleEndTask, castle.player.form], ['bridgeCollapse', 'fire'])
  assert.equal(movie.step(game, audio)?.ranNmi, true)
  assert.deepEqual([castle.player.form, castle.player.isBig, castle.player.isInjuryRecovering], ['small', true, true])

  while (!movie.finished && game.worldNumber === 0) movie.step(game, audio)
  assert.deepEqual([game.worldNumber, game.levelNumber], [1, 0])
  const { player, fireballs } = game.attempt
  assert.deepEqual([player.form, player.isBig, player.isInjuryRecovering], ['small', true, false])
  while (!movie.finished && (player.form === 'small' || player.isBig)) movie.step(game, audio)
  assert.deepEqual([player.form, player.isBig], ['big', false])
  while (!movie.finished) movie.step(game, audio)
  assert.equal(game.attempt.player, player)
  assert.deepEqual([player.form, player.isBig, player.usesFieryPalette], ['fire', false, true])
  assert.ok(fireballs.sprites.some(sprite => sprite.kind === 'fireball'))
  player.takeEnemyHit()
  assert.equal(player.takeSquareOneCue(), Sfx_PipeDown_Injury)
  const blocks = game.attempt['parser'].blockBuffer
  for (let i = 0; i < 55; i++) player.step(blocks)
  assert.deepEqual([player.form, player.isBig, player.isDying], ['small', true, false])
})

test('the early 1-2 warp pipe enters Minus World and its water exit loops without resetting the clock', async () => {
  const file = 'Super Mario Bros. Minus World.fm2'
  const bytes = fs.readFileSync(path.resolve(__dirname, '../../movies', file))
  const movie = new MoviePlayer(await parseMovieFile(bytes, file))
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.preparePowerOnTitle()
  const audio = new GameAudio(areaMusicTracks, eventMusicTracks)
  while (!movie.finished) movie.step(game, audio)
  const step = (buttons: number, count: number) => {
    for (let i = 0; i < count; i++) game.stepWithAudio(buttons, audio)
  }
  const water = game.attempt
  assert.deepEqual([game.worldNumber, game.levelNumber, water.area.areaPointer], [MinusWorld, 0, 0x01])
  assert.deepEqual(water.area, resolveAreaData(1, 2))
  assert.equal(game.screen, 'playing')
  assert.equal(water.entranceActive, false)
  const hud = new Nametable()
  renderLifeScreen(hud, game.lives, false, game.levelNumber, game.worldNumber)
  assert.deepEqual([17, 18, 19].map(x => hud.getTile(x, 10)), [0x100 + SPACE_TILE, 0x100 + DASH_TILE, 0x101])
  renderStatusBar(hud, game.displayHud)
  assert.deepEqual([19, 20, 21].map(x => hud.getTile(x, 3)), [0x100 + SPACE_TILE, 0x100 + DASH_TILE, 0x101])

  const parser = water['parser']
  const stream = water['columnStream']
  for (let i = 0; i < 128 && parser.currentPageLoc * 16 + parser.currentColumnPos < 194; i++) {
    stream.step(32)
    for (let tick = 0; tick < 7; tick++) stream.step(0)
    stream.upload()
  }
  water.scrollX = 2880
  Object.assign(water.player, { x: 3012, y: 112, state: PlayerState.Grounded, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0 })
  step(Right_Dir, 1)
  assert.equal(water.sideExitPhase, 'entering')
  assert.equal(water.enemies.entrance, undefined)
  for (let i = 0; i < 60 && game.attempt === water; i++) step(Right_Dir, 1)
  assert.notEqual(game.attempt, water)
  assert.deepEqual([game.worldNumber, game.levelNumber, game.attempt.area.areaPointer], [MinusWorld, 0, 0x01])
  assert.deepEqual([game.screen, game.attempt.player.y, game.attempt.timerDigits], ['areaTransition', 0xf0, water.timerDigits])

  finishIntermission(game)
  game.attempt.scrollX = 4 * 0x100
  game.attempt.lifeLossReady = true
  step(0, 1)
  assert.equal(game.screen, 'retry')
  assert.equal(game['onscreenSave'].halfwayPage, 4)
})

test('browserInput maps P1 keyboard and P2 numpad keys and clamps numeric parameters', () => {
  assert.deepEqual(mapKeyCodeToJoypad('ArrowLeft'), { player: 1, button: Left_Dir })
  assert.deepEqual(mapKeyCodeToJoypad('Space'), { player: 1, button: A_Button })
  assert.deepEqual(mapKeyCodeToJoypad('ShiftRight'), { player: 1, button: B_Button })
  assert.deepEqual(mapKeyCodeToJoypad('Enter'), { player: 1, button: Start_Button })
  assert.deepEqual(mapKeyCodeToJoypad('KeyC'), { player: 1, button: Select_Button })

  assert.deepEqual(mapKeyCodeToJoypad('Numpad4'), { player: 2, button: Left_Dir })
  assert.deepEqual(mapKeyCodeToJoypad('Numpad6'), { player: 2, button: Right_Dir })
  assert.deepEqual(mapKeyCodeToJoypad('Numpad8'), { player: 2, button: Up_Dir })
  assert.deepEqual(mapKeyCodeToJoypad('Numpad5'), { player: 2, button: Down_Dir })
  assert.deepEqual(mapKeyCodeToJoypad('Numpad1'), { player: 2, button: B_Button })
  assert.deepEqual(mapKeyCodeToJoypad('Numpad2'), { player: 2, button: A_Button })
  assert.deepEqual(mapKeyCodeToJoypad('Numpad0'), { player: 2, button: Start_Button })
  assert.deepEqual(mapKeyCodeToJoypad('NumpadDecimal'), { player: 2, button: Select_Button })
  assert.equal(mapKeyCodeToJoypad('KeyQ'), undefined)

  assert.equal(clampInt(undefined, 7, 0, 32), 7)
  assert.equal(clampInt('abc', 7, 0, 32), 7)
  assert.equal(clampInt('-5', 7, 0, 32), 0)
  assert.equal(clampInt('99', 7, 0, 32), 32)
  assert.equal(clampInt('12', 7, 0, 32), 12)

  assert.equal(clampFloat(undefined, 60.0988, 1, 240), 60.0988)
  assert.equal(clampFloat('not-a-number', 1, 0.1, 16), 1)
  assert.equal(clampFloat('0.01', 1, 0.1, 16), 0.1)
  assert.equal(clampFloat('50.007', 60, 1, 240), 50.007)
  assert.equal(clampFloat('500', 60, 1, 240), 240)

  assert.equal(isFormControlTarget(null), false)

  assert.equal(mapTouchButtonName('start'), Start_Button)
  assert.equal(mapTouchButtonName('select'), Select_Button)
  assert.equal(mapTouchButtonName('unknown'), undefined)

  // D-pad deadzone, pure cardinals (ignoring slight vertical drift), and deliberate diagonals
  assert.equal(resolveDpadTouch(3, -4, 10), 0)
  assert.equal(resolveDpadTouch(42, 10, 10), Right_Dir)
  assert.equal(resolveDpadTouch(-38, -8, 10), Left_Dir)
  assert.equal(resolveDpadTouch(6, 40, 10), Down_Dir)
  assert.equal(resolveDpadTouch(32, 32, 10), Right_Dir | Down_Dir)
  assert.equal(resolveDpadTouch(-30, -28, 10), Left_Dir | Up_Dir)

  // B/A cluster single button, thumb-roll seam bridge (B+A), and out-of-range drop
  const bCenter = { x: 100, y: 108 }
  const aCenter = { x: 172, y: 92 }
  assert.equal(resolveActionClusterTouch({ x: 96, y: 108 }, bCenter, aCenter), B_Button)
  assert.equal(resolveActionClusterTouch({ x: 176, y: 92 }, bCenter, aCenter), A_Button)
  assert.equal(resolveActionClusterTouch({ x: 136, y: 100 }, bCenter, aCenter), B_Button | A_Button)
  assert.equal(resolveActionClusterTouch({ x: 320, y: 320 }, bCenter, aCenter), 0)
})

test('paletteKeyFor and FrameRenderer reuse one framebuffer across title, intermission, transition, and playfield states', () => {
  const titleArea = resolveAreaData(0, 0)
  const castleArea = resolveAreaData(0, 3)
  assert.equal(
    paletteKeyFor({ area: titleArea, backgroundColorCtrl: 0, bowserPaletteLoaded: false }),
    `${titleArea.areaType}:0:${titleArea.header.areaStyle}:0`,
  )
  assert.notEqual(
    paletteKeyFor({ area: castleArea, backgroundColorCtrl: 0, bowserPaletteLoaded: false }),
    paletteKeyFor({ area: castleArea, backgroundColorCtrl: 0, bowserPaletteLoaded: true }),
  )

  const game = new WorldOneGame(titleArea)
  const renderer = new FrameRenderer(titleArea, game)
  game.screen = 'title'

  const pixels = new Uint32Array(256 * 240)
  let frame: ImageData | undefined
  let createImageCount = 0
  let putImageCount = 0
  const ctx = {
    createImageData(width: number, height: number): ImageData {
      createImageCount++
      return { width, height, colorSpace: 'srgb', data: new Uint8ClampedArray(width * height * 4) }
    },
    putImageData(image: ImageData, ...coords: number[]) {
      putImageCount++
      frame ??= image
      assert.equal(image, frame)
      assert.deepEqual(coords, [0, 0], 'expected one full-frame upload, not a dirty rectangle')
      pixels.set(new Uint32Array(image.data.buffer, image.data.byteOffset, pixels.length))
    },
  }
  const render = () => {
    const nextUpload = putImageCount + 1
    renderer.render(ctx, game)
    assert.equal(putImageCount, nextUpload)
    assert.equal(createImageCount, 1)
  }

  render()
  assert.equal(pixels[193 * 256 + 48], NES_PALETTE_RGBA32[0x16], 'standing Mario is part of the title upload')

  // Start a 1P game: enters areaIntro intermission (initially blanked during setup, then life card, then playing).
  game.step(Start_Button)
  render()
  assert.ok(pixels.every(pixel => pixel === NES_PALETTE_RGBA32[0x0f]), 'preparing intermission clears the entire frame to black')

  for (let i = 0; i < 10 && game.visibleIntermissionCard === undefined; i++) game.step()
  assert.equal(game.visibleIntermissionCard, 'areaIntro')
  render()
  assert.equal(pixels[105 * 256 + 104], NES_PALETTE_RGBA32[0x16], 'the intermission upload includes Mario')

  finishIntermission(game)
  game.step(Right_Dir)
  renderer.syncFromGame(game)
  render()
  assert.notEqual(pixels[81 * 256 + 200], NES_PALETTE_RGBA32[0x0f], 'playfield replaces the black intermission backdrop')
})

test('FrameRenderer restores scrolled background priority in the composited frame and refreshes changed palettes', t => {
  const area = resolveAreaData(0, 0)
  const game = new WorldOneGame(area)
  const renderer = new FrameRenderer(area, game)
  const { attempt, attempt: { world } } = game
  attempt.backgroundScrollX = 3
  world.tiles.fill(BG_TILE_BANK_OFFSET + SPACE_TILE)
  world.setTile(6, 10, BG_TILE_BANK_OFFSET + 0x3d)
  world.setPalette(6, 10, 2)
  attempt.jumpingCoinSprites = [{ x: 44, y: 80, spinFrame: 3, oamOffset: 0x40 }]
  const player = { ...attempt.playerSprite, x: 104, y: 80 - SMALL_PLAYER_SPRITE_Y_OFFSET, behindBackground: true }
  attempt['uploadedPlayerDraw'] = { player }

  const pixels = new Uint32Array(256 * 240)
  const ctx = {
    createImageData: (width: number, height: number): ImageData =>
      ({ width, height, colorSpace: 'srgb', data: new Uint8ClampedArray(pixels.buffer) }),
    putImageData: () => {},
  }
  const pixel = (x: number, y: number) => pixels[y * 256 + x]
  renderer.render(ctx, game)
  assert.equal(pixel(47, 81), NES_PALETTE_RGBA32[0x30], 'the jumping coin initially covers the opaque background')
  const originalBackdrop = pixel(200, 81)

  player.x = 40
  renderer.render(ctx, game)
  const { palettes } = resolvePlayfieldPalettes(attempt)
  assert.equal(pixel(47, 81), NES_PALETTE_RGBA32[palettes.bg[2][3]], 'the winning Mario sprite restores the scrolled background')
  assert.equal(pixel(48, 81), NES_PALETTE_RGBA32[0x16], 'the neighboring transparent background lets Mario through')

  t.mock.getter(attempt, 'backgroundColorCtrl', () => 6)
  renderer.render(ctx, game)
  assert.notEqual(pixel(200, 81), originalBackdrop)
  assert.equal(pixel(200, 81), NES_PALETTE_RGBA32[resolvePlayfieldPalettes(attempt).palettes.bg[0][0]])
})

test('BlockObjects and EnemySystem options constructors match positional constructors', () => {
  const spawnedVines: [number, number][] = []
  const blocksA = new BlockBuffer()
  const blocksB = new BlockBuffer()
  const worldA = new Nametable(64)
  const worldB = new Nametable(64)

  const byOptions = new BlockObjects(blocksA, worldA, {
    spawnVine: (x, y) => spawnedVines.push([x, y]),
    areaType: 1,
  })
  const byPositional = new BlockObjects(blocksB, worldB, undefined, 1)
  assert.equal(byOptions.tryHit(3, 5, 0x56), 'bumped')
  assert.equal(byPositional.tryHit(3, 5, 0x56), 'bumped')
  assert.deepEqual(spawnedVines, [[48, 112]])
  assert.equal(byOptions.takeSquareTwoCue(), Sfx_GrowVine)
  assert.equal(byPositional.takeSquareTwoCue(), Sfx_GrowVine)

  const stream = Uint8Array.of(0x6b, 0x80 | Goomba, 0xff)
  const enemiesOpt = new EnemySystem(stream, new BlockBuffer(), { primaryHardMode: true, worldNumber: 0 })
  const enemiesPos = new EnemySystem(stream, new BlockBuffer(), 0, undefined, 1, undefined, undefined, false, true)
  enemiesOpt.step(80, 0)
  enemiesPos.step(80, 0)
  enemiesOpt.step(120, 0)
  enemiesPos.step(120, 0)
  assert.equal(enemiesOpt.sprites.length, 1)
  assert.equal(enemiesOpt.sprites[0]?.buzzy, true)
  assert.deepEqual(enemiesOpt.sprites, enemiesPos.sprites)
})

test('glitch toggles default on and gate each glitch path when disabled', async () => {
  const defaults = createGlitchToggles()
  assert.deepEqual(defaults, {
    collisionProbeSpillover: true,
    vineTeleport: true,
    moonwalking: true,
    minusWorld: true,
    smallFireMario: true,
    wallJumps: true,
    flagpoleGlitch: true,
    alternatingFrameCollisions: true,
    frameRule21: true,
    vramBufferContention: true,
    nmiLagFrames: true,
  })

  // 1. Collision probe spillover: disabling blocks cross-bank and adjacent-RAM reads/clears while keeping normal probes.
  const spillGame = new WorldOneGame(resolveAreaData(0, 0), undefined, { collisionProbeSpillover: true })
  const spillBlocks = spillGame.attempt['parser'].blockBuffer
  spillBlocks.setMetatile(22, 2, STRUCK_BLOCK_METATILE)
  spillBlocks.setMetatile(3, 5, STRUCK_BLOCK_METATILE)
  spillGame.attempt['parser'].metatileBuffer[0] = STRUCK_BLOCK_METATILE
  assert.equal(spillBlocks.readProbeByteAtPixel(96 + 8, 6 + 0x18), STRUCK_BLOCK_METATILE)
  assert.equal(spillBlocks.readProbeByteAtPixel(272, 0xf0), STRUCK_BLOCK_METATILE)
  spillGame.setGlitches({ collisionProbeSpillover: false })
  assert.equal(spillBlocks.readProbeByteAtPixel(96 + 8, 6 + 0x18), undefined)
  assert.equal(spillBlocks.readProbeByteAtPixel(272, 0xf0), undefined)
  assert.equal(spillBlocks.readProbeByteAtPixel(496, 0), undefined)
  spillBlocks.clearProbeByteAtPixel(96 + 8, 6 + 0x18)
  spillBlocks.clearProbeByteAtPixel(272, 0xf0)
  assert.equal(spillBlocks.getMetatile(22, 2), STRUCK_BLOCK_METATILE)
  assert.equal(spillGame.attempt['parser'].metatileBuffer[0], STRUCK_BLOCK_METATILE)
  assert.equal(spillBlocks.readProbeByteAtPixel(3 * 16 + 4, 5 * 16 + 0x20), STRUCK_BLOCK_METATILE)

  // 2. Vine teleport: disabling uses exact 16-bit column snap instead of 8-bit wrap / even-bank page jump.
  for (const [column, x, scroll, facingLeft, expectedX] of [
    [16, 249, 64, true, 263],
    [16, 263, 64, false, 249],
    [32, 519, 513, false, 519],
  ] as const) {
    const blocks = new BlockBuffer()
    blocks.setMetatile(column, 5, 0x6d)
    const player = new MarioPlayer(x, 100, 'small', false, undefined, false, createGlitchToggles({ vineTeleport: false }))
    player['facingDirection'] = facingLeft ? Left_Dir : Right_Dir
    player.step(blocks, 0, () => ({ minX: scroll, maxX: scroll + 239 }))
    assert.deepEqual([player.x, player.state], [expectedX, PlayerState.Climbing])
  }

  // 3. Moonwalking: disabling filters Left+Right and stops post-release oscillation & scroll drift.
  const moonwalkFile = 'Super Mario Bros. Moonwalk.fm2'
  const moonwalkMovie = await parseMovieFile(fs.readFileSync(path.resolve(__dirname, '../../movies', moonwalkFile)), moonwalkFile)
  const noMoonwalkGame = new WorldOneGame(resolveAreaData(0, 0), undefined, { moonwalking: false })
  noMoonwalkGame.preparePowerOnTitle()
  const noMoonwalkPlayer = new MoviePlayer(moonwalkMovie)
  const noMoonwalkAudio = new GameAudio(areaMusicTracks, eventMusicTracks)
  while (noMoonwalkPlayer.frameIndex < 400) noMoonwalkPlayer.step(noMoonwalkGame, noMoonwalkAudio)
  const stoppedX = noMoonwalkGame.attempt.player.x
  const stoppedScroll = noMoonwalkGame.attempt.scrollX
  while (!noMoonwalkPlayer.finished) noMoonwalkPlayer.step(noMoonwalkGame, noMoonwalkAudio)
  assert.deepEqual([noMoonwalkGame.attempt.player.x, noMoonwalkGame.attempt.player.xSpeed, noMoonwalkGame.attempt.scrollX],
    [stoppedX, 0, stoppedScroll])

  // Live-toggling moonwalking off mid-oscillation also stops the drift.
  const liveMoonwalkGame = new WorldOneGame(resolveAreaData(0, 0))
  liveMoonwalkGame.preparePowerOnTitle()
  const liveMoonwalkPlayer = new MoviePlayer(moonwalkMovie)
  const liveMoonwalkAudio = new GameAudio(areaMusicTracks, eventMusicTracks)
  while (liveMoonwalkPlayer.frameIndex < 400) liveMoonwalkPlayer.step(liveMoonwalkGame, liveMoonwalkAudio)
  liveMoonwalkGame.setGlitches({ moonwalking: false })
  while (!liveMoonwalkPlayer.finished) liveMoonwalkPlayer.step(liveMoonwalkGame, liveMoonwalkAudio)
  assert.equal(liveMoonwalkGame.attempt.player.xSpeed, 0)

  // 4. Minus world: disabling prevents entering the early blank 1-2 warp pipe.
  const minusFile = 'Super Mario Bros. Minus World.fm2'
  const minusMovie = await parseMovieFile(fs.readFileSync(path.resolve(__dirname, '../../movies', minusFile)), minusFile)
  const noMinusGame = new WorldOneGame(resolveAreaData(0, 0), undefined, { minusWorld: false })
  noMinusGame.preparePowerOnTitle()
  const noMinusPlayer = new MoviePlayer(minusMovie)
  const noMinusAudio = new GameAudio(areaMusicTracks, eventMusicTracks)
  while (!noMinusPlayer.finished) noMinusPlayer.step(noMinusGame, noMinusAudio)
  assert.notEqual(noMinusGame.worldNumber, MinusWorld)
  assert.deepEqual([noMinusGame.worldNumber, noMinusGame.levelNumber], [0, 1])

  // 5. Small Fire Mario: disabling shrinks Mario during castle victory injury and avoids XOR size inversion.
  const smallFireFile = 'Super Mario Bros. Small Fire Mario.fm2'
  const smallFireMovie = await parseMovieFile(fs.readFileSync(path.resolve(__dirname, '../../movies', smallFireFile)), smallFireFile)
  const noSmallFireGame = new WorldOneGame(resolveAreaData(0, 0), undefined, { smallFireMario: false })
  noSmallFireGame.preparePowerOnTitle()
  const noSmallFirePlayer = new MoviePlayer(smallFireMovie)
  const noSmallFireAudio = new GameAudio(areaMusicTracks, eventMusicTracks)
  while (!noSmallFirePlayer.finished && noSmallFireGame.worldNumber === 0) {
    noSmallFirePlayer.step(noSmallFireGame, noSmallFireAudio)
  }
  assert.deepEqual([noSmallFireGame.worldNumber, noSmallFireGame.levelNumber], [1, 0])
  assert.deepEqual([noSmallFireGame.attempt.player.form, noSmallFireGame.attempt.player.isBig], ['small', false])

  // Direct negative-mushroom check: big player with small status grows to big (does not invert to small).
  const desynced = new MarioPlayer(40, 176, 'small', false, undefined, true, createGlitchToggles({ smallFireMario: false }))
  desynced.growFromMushroom()
  for (let i = 0; i < 60; i++) desynced.step(new BlockBuffer())
  assert.deepEqual([desynced.form, desynced.isBig], ['big', true])

  // 6. Wall jumps: disabling blocks landing on interior seams of vertical walls while keeping normal floor landings.
  const wallBlocks = new BlockBuffer()
  for (let col = 0; col < 16; col++) wallBlocks.setMetatile(col, 11, 0x54)
  for (let row = 7; row <= 10; row++) wallBlocks.setMetatile(5, row, 0x54)
  for (const [allowWallJumps, expectedState] of [[true, PlayerState.Grounded], [false, PlayerState.Falling]] as const) {
    const wallPlayer = new MarioPlayer(68, 144, 'small', false, undefined, false, createGlitchToggles({ wallJumps: allowWallJumps }))
    wallPlayer.state = PlayerState.Falling
    wallPlayer.xSpeed = 0x10
    wallPlayer.ySpeed = 1
    wallPlayer.step(wallBlocks, Right_Dir)
    assert.equal(wallPlayer.state, expectedState, `wallJumps=${allowWallJumps}`)
  }
  const floorPlayer = new MarioPlayer(60, 176, 'small', false, undefined, false, createGlitchToggles({ wallJumps: false }))
  floorPlayer.state = PlayerState.Falling
  floorPlayer.ySpeed = 1
  floorPlayer.step(wallBlocks)
  assert.equal(floorPlayer.state, PlayerState.Grounded)

  // 7. Flagpole glitch: disabling requires flag descent instead of finishing immediately at playerY >= 0xa2.
  const glitchPole = new Flagpole(3168)
  glitchPole.grab(0xa2)
  glitchPole.step(0xa2, 0, true)
  assert.equal(glitchPole.phase, 'finished')
  const strictPole = new Flagpole(3168)
  strictPole.grab(0xa2)
  strictPole.step(0xa2, 0, false)
  assert.equal(strictPole.phase, 'sliding')
  strictPole.flagY = 0xaa
  strictPole.step(0xa2, 0, false)
  assert.equal(strictPole.phase, 'finished')

  // 8. Alternating-frame hitboxes: disabling runs fireball, enemy, and hammer contact checks on every frame.
  for (const [alternating, hitsOnOdd] of [[true, false], [false, true]] as const) {
    let fireballHits = 0
    const shots = new FireballSystem(new BlockBuffer(), {
      hitByFireball: () => { fireballHits++; return true },
    }, undefined, undefined, createGlitchToggles({ alternatingFrameCollisions: alternating }))
    const firePlayer = new MarioPlayer(40, 100, 'fire')
    shots.step(1, 0, B_Button, firePlayer)
    assert.equal(fireballHits, hitsOnOdd ? 1 : 0, `fireball alternating=${alternating}`)

    const misc = new MiscObjects(undefined, undefined, createGlitchToggles({ alternatingFrameCollisions: alternating }))
    const hammerPlayer = new MarioPlayer(100, 100)
    misc.spawnHammer({ x: 100, y: 110, movingDirection: Right_Dir }, 1, () => false)
    for (let f = 1; f <= 16; f++) misc.step(f, 0)
    const hammer = misc.hammers[0]
    assert.ok(hammer)
    hammerPlayer.x = hammer.x
    hammerPlayer.y = hammer.y - 20
    misc.step(18, 0, 0, hammerPlayer)
    assert.equal(hammerPlayer.isDying, hitsOnOdd, `hammer alternating=${alternating}`)
  }

  // 9. 21-frame rule: disabling removes global IntervalTimerControl bus quantization on intermissions.
  const measureTitleToPlay = (frameRule21: boolean, intervalControl: number): number => {
    const g = new WorldOneGame(resolveAreaData(0, 0), undefined, { frameRule21 })
    g.preparePowerOnTitle({ intervalControl, titleSetupTicks: 0 })
    g.step(Start_Button)
    let frames = 1
    while (g.screen !== 'playing' && frames < 400) {
      g.step(0)
      frames++
    }
    assert.equal(g.screen, 'playing')
    return frames
  }
  assert.notEqual(measureTitleToPlay(true, 0), measureTitleToPlay(true, 15))
  assert.equal(measureTitleToPlay(false, 0), measureTitleToPlay(false, 15))

  // 10. VRAM buffer contention: disabling flushes Buffer 1 in the same VBlank as Buffer 2.
  for (const [contention, updatedImmediately] of [[true, false], [false, true]] as const) {
    const g = new WorldOneGame(resolveAreaData(0, 0), undefined, { vramBufferContention: contention })
    const { attempt } = g
    attempt['vramBuffer1'].addPlayerPaletteWrite(true)
    attempt.blockObjects['pendingRemoval'] = { column: 2, row: 5, metatile: 0 }
    attempt.upload()
    assert.equal(attempt.player.usesFieryPalette, updatedImmediately, `vramBufferContention=${contention}`)
  }

  // 11. NMI lag frames: disabling suppresses gameplay NMI overrun lag flags.
  const fourTwoFile = '4-2 playaround.fm2'
  const fourTwoMovie = await parseMovieFile(fs.readFileSync(path.resolve(__dirname, '../../movies', fourTwoFile)), fourTwoFile)
  const lagGame = new WorldOneGame(resolveAreaData(0, 0))
  lagGame.preparePowerOnTitle()
  const lagPlayer = new MoviePlayer(fourTwoMovie)
  const lagAudio = new GameAudio(areaMusicTracks, eventMusicTracks)
  while (lagPlayer.frameIndex < 9908) lagPlayer.step(lagGame, lagAudio)
  lagGame.setGlitches({ nmiLagFrames: false })
  let sawLag = false
  while (lagPlayer.frameIndex < 9915) {
    lagPlayer.step(lagGame, lagAudio)
    if (lagGame.nmiOverranOnLastStep) sawLag = true
  }
  assert.equal(sawLag, false)
})
