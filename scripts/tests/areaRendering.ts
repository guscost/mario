import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TitleScreenData } from '../../src/constants/chrBytes'
import { AreaType, createAreaColumnParser, decodeAreaHeader, parseArea } from '../../src/areaParser'
import { AreaParserTaskHandler } from '../../src/areaParserTasks'
import { getAreaDataAddrs, registerAreaData, resolveAreaData } from '../../src/areaPointer'
import { AreaColumnStream, getScrollAmount } from '../../src/areaScroll'
import { Sfx_CoinGrab, Sfx_Fireball, Sfx_PowerUpGrab, Sfx_SmallJump } from '../../src/constants/bitmasks'
import { A_Button, B_Button, Right_Dir, Select_Button, Start_Button } from '../../src/constants/gameConstants'
import { Bowser, Goomba } from '../../src/constants/enemyIds'
import { NTSC_FRAME_RATE } from '../../src/constants/gameTimers'
import { Palette3_MTiles } from '../../src/constants/metatileGraphics'
import { blocksEnemy, isCoinMetatile, isSolidMetatileByte, resolveMetatileByte, toBlockBufferMetatile } from '../../src/metatileResolver'
import { Nametable } from '../../src/nametableModel'
import { decodeTile } from '../../src/chrDecoder'
import { isBackgroundPixelOpaque, renderBackground, renderMetatileSprite, restoreOccludedBackground } from '../../src/backgroundRenderer'
import { CastlePaletteData, GroundPaletteData } from '../../src/constants/palettes'
import { applyBackgroundPalette3Rotation, paletteColorToRGB, resolveAreaPalettes, resolvePalettes } from '../../src/paletteModel'
import { renderLifeScreen, renderStatusBar, renderTitleScreen, renderWorldSelect } from '../../src/statusBarRenderer'
import { evaluateSpriteScanlines, normalEnemyEntries, playerSpriteEntries, spritePairEntries, SPRITE_ZERO_ENTRY } from '../../src/spriteEvaluation'
import { composeCastleFlagTiles, composeFlagpoleTiles, explosionTileY, hammerTileYs, MarioPoses, paintSpriteLayers, renderBigMario, renderCastleFlagTile, renderExplosionTile, renderFlagpoleTile, renderFlattenedGoomba, renderHammer, renderJumpingCoin, renderMarioKilled, renderMarioSprite, renderScorePopup, renderSmallMario } from '../../src/spriteRenderer'
import { GameAudio } from '../../src/gameAudio'
import { WorldOneGame } from '../../src/worldOneGame'
import { finishIntermission, recordAudioSources } from './helpers'

test('area tasks upload left and right passes before writing packed attributes', () => {
  let column = 0
  const metatileBuffer = new Uint8Array(13)
  const tasks = new AreaParserTaskHandler({
    get currentColumnPos() { return column },
    metatileBuffer,
    parseColumn() {
      metatileBuffer.set(column === 0 ? [0x03, 0x81] : [0x42, 0xc0])
      metatileBuffer[12] = 0x54
    },
    incrementColumn() { column++ },
  })
  const table = new Nametable()
  table.setPalette(0, 2, 2)

  const tick = (remaining: number): number[] => {
    assert.equal(tasks.step(), remaining)
    const updates = tasks.takeVramUpdates()
    table.applyVramUpdates(updates)
    return [...updates]
  }

  assert.deepEqual(tick(7), [0])
  const left = tick(6)
  assert.equal(left.length, 30)
  assert.deepEqual(left.slice(0, 5), [0x20, 0x80, 0x9a, 0x36, 0x25])
  assert.equal(table.getTile(0, 5), 0x125)
  assert.equal(table.getTile(1, 4), 0)
  assert.deepEqual(tick(5).slice(0, 5), [0x20, 0x81, 0x9a, 0x37, 0x25])
  assert.deepEqual(tick(4), [0])
  assert.deepEqual(tick(3), [0])
  assert.deepEqual(tick(2).slice(0, 5), [0x20, 0x82, 0x9a, 0x24, 0xa2])
  assert.deepEqual(tick(1).slice(0, 5), [0x20, 0x83, 0x9a, 0x3e, 0x3f])
  assert.equal(table.getPalette(2, 6), 0)

  const attributes = tick(0)
  assert.equal(column, 2)
  assert.equal(attributes.length, 29)
  assert.deepEqual(attributes.slice(0, 4), [0x23, 0xc8, 1, 0xe4])
  assert.deepEqual(attributes.slice(-5), [0x23, 0xf8, 1, 0x05, 0])
  assert.deepEqual([table.getPalette(0, 4), table.getPalette(2, 4), table.getPalette(0, 6), table.getPalette(2, 6)], [0, 1, 2, 3])
  assert.equal(table.getPalette(2, 29), 1)
  assert.equal(table.getPalette(0, 2), 2)
})

test('VRAM repeat records consume only one byte before the next record', () => {
  const table = new Nametable()
  table.applyVramUpdates(Uint8Array.of(0x20, 0x80, 0x43, 0x24, 0x23, 0xc8, 1, 0xff, 0))
  assert.deepEqual([...table.tiles.slice(128, 132)], [0x124, 0x124, 0x124, 0])
  assert.equal(table.getPalette(2, 6), 3)
  assert.throws(() => table.applyVramUpdates(Uint8Array.of(0x20, 0x80, 0x82, 0x24)), /Truncated VRAM update payload/)
})

test('World 1-1 startup crosses into an independent second nametable', () => {
  const area = resolveAreaData(0, 0)
  const parser = createAreaColumnParser(area.objectData, area.header, area.areaType, 0, 0, {
    onPiranhaPlantParsed: () => assert.fail('World 1-1 should not spawn pipe plants'),
  })
  const tasks = new AreaParserTaskHandler(parser)
  const world = new Nametable(64)
  const attributeOffset = 4 * (3 + 26)
  const recordStart = (buffer: Uint8Array, offset: number) => [...buffer.slice(offset, offset + 3)]

  for (let set = 0; set < 12; set++) {
    for (let task = 0; task < 8; task++) tasks.step()
    const buffer = tasks.takeVramUpdates()
    if (set === 7) {
      assert.deepEqual(recordStart(buffer, 0), [0x20, 0x9c, 0x9a])
      assert.deepEqual(recordStart(buffer, attributeOffset), [0x23, 0xcf, 1])
    }
    if (set === 8) {
      assert.deepEqual(recordStart(buffer, 0), [0x24, 0x80, 0x9a])
      assert.deepEqual(recordStart(buffer, attributeOffset), [0x27, 0xc8, 1])
    }
    world.applyVramUpdates(buffer)
  }

  assert.equal(parser.currentColumnPos, 8)
  assert.equal(world.getTile(30, 25), 0x138)
  assert.equal(world.getTile(32, 18), 0x100 + Palette3_MTiles[0])
  assert.equal(world.getPalette(32, 18), 3)
  assert.equal(world.getPalette(0, 18), 0)
  assert.equal(world.getPalette(46, 29), 1)
  assert.equal(world.getTile(47, 29), 0x1b7)
  assert.equal(world.getTile(48, 29), 0)

  assert.equal(parser.blockBuffer.getMetatile(15, 10), 0) // hill is visual only
  assert.equal(parser.blockBuffer.getMetatile(15, 12), 0x54)
  assert.equal(parser.blockBuffer.getMetatile(16, 7), 0xc0) // first question block
  assert.equal(parser.blockBuffer.getMetatile(19, 0), 0) // cloud is visual only
  assert.equal(parser.blockBuffer.getMetatile(20, 7), 0x51) // brick
  assert.equal(parser.blockBuffer.getMetatile(23, 12), 0x54)
  assert.equal(parser.blockBuffer.getMetatile(24, 12), 0) // not parsed at startup
})

test('area scroll locks dispatch once per command in column order without replaying on entrance', () => {
  const { header, areaType } = resolveAreaData(0, 0)
  const locks: boolean[] = []
  const parser = createAreaColumnParser(Uint8Array.of(0x0d, 0x45, 0x1d, 0xc6, 0x1d, 0x47, 0x2d, 0x45, 0xfd),
    header, areaType, 0, 1, { onScrollLockParsed: warp => locks.push(warp) })
  assert.deepEqual(locks, [])
  parser.parseColumn()
  assert.deepEqual(locks, [])
  parser.incrementColumn()
  parser.parseColumn()
  assert.deepEqual(locks, [false, false])
  parser.parseColumn()
  assert.deepEqual(locks, [false, false])
  parser.incrementColumn()
  parser.parseColumn()
  assert.deepEqual(locks, [false, false, true])
})

test('style-zero tree ledges keep their canopy and trunks across the nametable seam', () => {
  const { header, areaType } = resolveAreaData(0, 0)
  const bare = { ...header, terrainControl: 0, backgroundScenery: 0 }
  const objects = Uint8Array.of(0x05, 0x12, 0x34, 0x10, 0xe6, 0x13, 0x08, 0x91, 0xfd)
  const { columns } = parseArea(objects, bare, areaType, 0, 19)
  assert.deepEqual(columns.slice(0, 3).map(c => [c[5], c[6], c[12]]), [
    [0x17, 0x4c, 0x4c], [0x17, 0x4c, 0x4c], [0x18, 0, 0],
  ])
  assert.deepEqual([columns[3][4], columns[3][5], columns[4][4]], [0x16, 0, 0])
  assert.deepEqual(columns.slice(14, 19).map(c => [c[6], c[7], c[8], c[12]]), [
    [0x16, 0, 0, 0], [0x17, 0x4c, 0x4c, 0x4c], [0x17, 0x4c, 0x16, 0x4c],
    [0x18, 0, 0x18, 0], [0, 0, 0, 0],
  ])
})

test('style-one mushroom ledges span the page seam and use the remaining half-length for the stem', () => {
  const { header, areaType } = resolveAreaData(0, 0)
  const { columns } = parseArea(Uint8Array.of(0x05, 0x10, 0x34, 0x11, 0xe6, 0x15, 0xfd),
    { ...header, terrainControl: 0, backgroundScenery: 0, areaStyle: 1 }, areaType, 0, 21)
  assert.deepEqual([columns[0][5], columns[0][6], columns[3][4], columns[4][4], columns[4][5]],
    [0x19, 0, 0x19, 0x1b, 0])
  assert.deepEqual(columns.slice(14, 21).map(c => [c[6], c[7], c[8], c[12]]), [
    [0x19, 0, 0, 0], [0x1a, 0, 0, 0], [0x1a, 0, 0, 0], [0x1a, 0x4f, 0x50, 0x50],
    [0x1a, 0, 0, 0], [0x1b, 0, 0, 0], [0, 0, 0, 0],
  ])
})

test('style-two cannon columns render their head, collar, and base and register one muzzle across the page seam', () => {
  const { header, areaType } = resolveAreaData(0, 0)
  const bare = { ...header, terrainControl: 0, backgroundScenery: 0, areaStyle: 2 }
  const spawns: { x: number; y: number }[] = []
  const parser = createAreaColumnParser(Uint8Array.of(0x05, 0x10, 0xf6, 0x11, 0x06, 0x93, 0xfd),
    bare, areaType, 0, 0, { onCannonParsed: spawn => spawns.push(spawn) })
  const columns = []
  for (let i = 0; i <= 17; i++) {
    parser.parseColumn()
    columns.push([...parser.metatileBuffer])
    parser.incrementColumn()
  }
  assert.deepEqual(columns[0].slice(5, 9), [0x64, 0, 0, 0])
  assert.deepEqual(columns[15].slice(6, 10), [0x64, 0x65, 0, 0])
  assert.deepEqual(columns[16].slice(6, 11), [0x64, 0x65, 0x66, 0x66, 0])
  assert.deepEqual(columns[17].slice(6, 10), [0, 0, 0, 0])
  assert.deepEqual(spawns, [{ x: 0, y: 112 }, { x: 240, y: 128 }, { x: 256, y: 128 }])
})

test('a balance rope fills exactly its encoded run and blanks the column below it', () => {
  const { header, areaType } = resolveAreaData(0, 0)
  const { columns } = parseArea(Uint8Array.of(0x5f, 0x15, 0xfd),
    { ...header, terrainControl: 0, backgroundScenery: 0 }, areaType, 0, 8)
  assert.deepEqual([...columns[5]], [0, ...Array(6).fill(0x40), ...Array(6).fill(0x44)])
  assert.equal(columns[6].every(tile => tile === 0), true)
})

test('player sprite rows with negative or $f8+ origins are not drawn', () => {
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const [origin, expectedRows] of [
    [-32, []], [-25, []], [-24, [3]], [-17, [3]], [-16, [2, 3]], [-8, [1, 2, 3]],
    [-1, [1, 2, 3]], [0, [0, 1, 2, 3]],
    [223, [0, 1, 2, 3]], [224, [0, 1, 2]], [232, [0, 1]], [240, [0]], [248, []],
  ] as const) {
    const rows = new Set<number>()
    const canvas = {
      fillStyle: '',
      fillRect(_x: number, y: number) { rows.add(Math.floor((y - origin) / 8)) },
    }
    renderBigMario(canvas, 64, origin, palettes, 'walk1', false)
    assert.deepEqual([...rows], expectedRows, `logical Y=${origin}`)
  }
})

test('big standing mirrors the right tile of its bottom two rows', () => {
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  const actual = new Map<string, string>()
  const canvas = {
    fillStyle: '',
    fillRect(px: number, py: number) {
      actual.set(`${px},${py}`, this.fillStyle)
    },
  }
  renderBigMario(canvas, 64, 0, palettes, 'standing', false)
  const expected = new Map<string, string>()
  const rows: Array<[number, number, boolean, boolean]> = [
    [0x00, 0x01, false, false],
    [0x4c, 0x4d, false, false],
    [0x4a, 0x4a, false, true],
    [0x4b, 0x4b, false, true],
  ]
  for (let row = 0; row < rows.length; row++) {
    const [leftTile, rightTile, leftFlip, rightFlip] = rows[row]
    for (const [tile, flip, col] of [[leftTile, leftFlip, 0], [rightTile, rightFlip, 1]] as const) {
      const pixels = decodeTile(tile)
      for (let py = 0; py < 8; py++) {
        for (let px = 0; px < 8; px++) {
          const ink = pixels[py * 8 + (flip ? 7 - px : px)]
          if (ink === 0) continue
          const rgb = paletteColorToRGB(palettes.sprite[0][ink])
          expected.set(`${64 + col * 8 + px},${row * 8 + py}`, `rgb(${rgb.join(',')})`)
        }
      }
    }
  }
  assert.deepEqual(actual, expected)
})

test('player sprite columns wrap their origins independently, not their clipped pixels', () => {
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const [x, left, right] of [[-1, 255, 7], [239, 239, 247], [247, 247, 255], [248, 248, 0], [255, 255, 7]]) {
    const actual = new Map<number, string>()
    const canvas = {
      fillStyle: '',
      fillRect(px: number, y: number) {
        if (px >= 0 && px < 256) actual.set(y * 256 + px, this.fillStyle)
      },
    }
    renderSmallMario(canvas, x, 0, palettes, 'skid', true)
    const expected = new Map<number, string>()
    for (const [tileIndex, origin, row] of [[0x3e, left, 0], [0x3d, right, 0], [0x40, left, 8], [0x3f, right, 8]]) {
      const tile = decodeTile(tileIndex)
      for (let y = 0; y < 8; y++) {
        for (let px = 0; px < 8 && origin + px < 256; px++) {
          const ink = tile[y * 8 + 7 - px]
          if (ink === 0) continue
          const rgb = paletteColorToRGB(palettes.sprite[0][ink])
          expected.set((row + y) * 256 + origin + px, `rgb(${rgb.join(',')})`)
        }
      }
    }
    assert.deepEqual(actual, expected, `relative X=${x}`)
  }
})

test('Small Fire Mario draws the full throwing pose at rest and keeps his small feet while moving', () => {
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  const capture = (draw: (canvas: { fillStyle: string; fillRect: (x: number, y: number) => void }) => void) => {
    const pixels = new Map<number, string>()
    const canvas = { fillStyle: '', fillRect(x: number, y: number) { pixels.set(y * 256 + x, this.fillStyle) } }
    draw(canvas)
    return pixels
  }
  const fullThrow = capture(canvas => renderBigMario(canvas, 40, 80, palettes, 'standing', false, 0, 4))
  assert.deepEqual(capture(canvas => renderSmallMario(canvas, 40, 96, palettes, 'standing', false, 0, undefined, 4)), fullThrow)
  const movingThrow = capture(canvas => renderSmallMario(canvas, 40, 96, palettes, 'walk1', false, 0, undefined, 3))
  const smallWalk = capture(canvas => renderSmallMario(canvas, 40, 96, palettes, 'walk1'))
  const feetStart = 104 * 256
  assert.deepEqual([...movingThrow].filter(([index]) => index >= feetStart), [...smallWalk].filter(([index]) => index >= feetStart))
  assert.deepEqual([...movingThrow].filter(([index]) => index < feetStart), [...fullThrow].filter(([index]) => index < feetStart))
})

test('the death pose uses the selected palette and clips against opaque background pixels', () => {
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  const actual = new Map<number, string>()
  const canvas = {
    fillStyle: '',
    fillRect(x: number, y: number) { actual.set(y * 256 + x, this.fillStyle) },
  }
  renderMarioKilled(canvas, 40, 96, palettes, 2, x => x < 48)
  const expected = new Map<number, string>()
  for (const [index, rowY] of [[0x9e, 96], [0x9f, 104]]) {
    const tile = decodeTile(index)
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const ink = tile[y * 8 + 7 - x]
        if (ink !== 0) expected.set((rowY + y) * 256 + 48 + x, `rgb(${paletteColorToRGB(palettes.sprite[2][ink]).join(',')})`)
      }
    }
  }
  assert.deepEqual(actual, expected)
})

test('camera only follows positive displacement using the prior screen X and side timer', () => {
  assert.equal(getScrollAmount(0x4f, 3, 0), 0)
  assert.equal(getScrollAmount(0x50, 1, 0), 1)
  assert.equal(getScrollAmount(0x6f, 3, 0), 2)
  assert.equal(getScrollAmount(0x70, 3, 0), 3)
  assert.equal(getScrollAmount(0x70, -2, 0), 0)
  assert.equal(getScrollAmount(0x70, 3, 1), 0)
})

test('dry-land scroll uploads with the staged sprites while live scroll drives the column stream', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
  const { attempt } = game
  const { enemies, player, world } = attempt
  Object.assign(attempt, { scrollX: 255, spriteX: 112 })
  player.x = 367
  enemies.spawnJumpspring({ x: 320, y: 160 })
  game.step()
  attempt['columnStream'].step(31, false)
  Object.assign(player, { xSpeed: 0x10, xSpeedAbsolute: 0x10, movingDirection: Right_Dir })

  const view = () => [attempt.scrollX, attempt.backgroundScrollX, attempt.enemySprites[0]?.x,
    enemies.sprites[0]?.x, attempt['tasks'].remainingTasks, world.getTile(48, 4)]
  game.step(Right_Dir)
  assert.deepEqual(view(), [256, 255, 65, 64, 7, 0])
  game.step(Right_Dir)
  assert.deepEqual(view(), [257, 256, 64, 63, 6, 0])
  game.step(Start_Button)
  assert.equal(game.paused, true)
  assert.deepEqual(view(), [257, 257, 63, 63, 6, 0x124])
  game.step()
  assert.deepEqual(view(), [257, 257, 63, 63, 6, 0x124])
})

test('dry-land walking and jumping upload with the preceding camera and relative position', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0xff) })
  const { attempt } = game
  const { player } = attempt
  game.step()
  Object.assign(attempt, { scrollX: 255, spriteX: 100 })
  Object.assign(player, { x: 355, xSpeed: 0x18, xSpeedAbsolute: 0x18, xPositionFraction: 0x80,
    movingDirection: Right_Dir, walkTimer: 1 })
  const view = () => [attempt.backgroundScrollX, attempt.playerSprite.x, attempt.playerSprite.y, attempt.playerSprite.artwork.pose]
  const staged = () => [attempt.scrollX, attempt.spriteX, player.y, attempt.playerArtwork.pose]

  game.step(Right_Dir)
  assert.deepEqual(view(), [255, 100, 176, 'standing'])
  assert.deepEqual(staged(), [256, 101, 176, 'walk1'])
  assert.equal(game.step(Right_Dir | A_Button)?.squareOne, Sfx_SmallJump)
  assert.deepEqual(view(), [256, 101, 176, 'walk1'])
  const firstJump = staged()
  assert.deepEqual(firstJump.slice(2), [172, 'jump'])
  game.step(Right_Dir | A_Button)
  assert.deepEqual(view(), firstJump)
  assert.ok(player.y < 172)
})

test('startup queues twelve two-column sets, each invisible until uploaded', () => {
  const area = resolveAreaData(0, 0)
  const { columns } = parseArea(area.objectData, area.header, area.areaType, 0, 104)
  for (const page of [0, 5]) {
    const parser = createAreaColumnParser(area.objectData, area.header, area.areaType, 0, page)
    const world = new Nametable(64)
    const stream = new AreaColumnStream(new AreaParserTaskHandler(parser, page), world)
    assert.equal(stream.upload(), false)
    for (let set = 0; set < 12; set++) {
      const column = page * 16 + set * 2
      const tileX = (column * 2) & 63
      assert.equal(stream.queuePreloadSet(), true)
      assert.equal(parser.currentPageLoc * 16 + parser.currentColumnPos, column + 2)
      assert.equal(world.getTile(tileX, 4), 0)
      assert.equal(world.getTile(tileX + 3, 28), 0)
      if (set === 0) assert.throws(() => stream.queuePreloadSet(), /upload/i)
      assert.equal(stream.upload(), true)
      for (let offset = 0; offset < 2; offset++) {
        for (const [row, metatile] of columns[column + offset].entries()) {
          const { tiles, paletteIndex } = resolveMetatileByte(metatile)
          const x = tileX + offset * 2
          const y = 4 + row * 2
          assert.deepEqual([world.getTile(x, y), world.getTile(x, y + 1), world.getTile(x + 1, y), world.getTile(x + 1, y + 1)], tiles)
          assert.equal(world.getPalette(x, y), paletteIndex)
        }
      }
    }
    assert.equal(stream.queuePreloadSet(), false)
    assert.equal(stream.upload(), false)
  }
})

test('the column stream starts at 32px and uploads each tile pass and its attributes on the next tick', () => {
  const area = resolveAreaData(0, 0)
  const parser = createAreaColumnParser(area.objectData, area.header, area.areaType, 0)
  const world = new Nametable(64)
  const stream = new AreaColumnStream(new AreaParserTaskHandler(parser), world)
  stream.preload()
  const frame = (distance = 0, runParser = true) => {
    stream.upload()
    stream.step(distance, runParser)
  }

  frame(31)
  assert.equal(parser.blockBuffer.getMetatile(24, 7), 0)
  frame(1, false)
  assert.equal(parser.blockBuffer.getMetatile(24, 7), 0)
  frame()
  assert.equal(parser.blockBuffer.getMetatile(24, 7), 0x51)
  frame()
  assert.equal(world.getTile(48, 4), 0)
  frame()
  assert.equal(world.getTile(48, 4), 0x124)
  assert.equal(world.getTile(49, 4), 0)
  frame()
  assert.equal(world.getTile(49, 4), 0x124)
  for (let i = 0; i < 4; i++) frame()
  assert.equal(world.getPalette(48, 18), 0)
  frame()
  assert.equal(world.getPalette(48, 18), 1)
  assert.equal(parser.currentColumnPos, 10)
})

test('rolling VRAM matches the visible area across both nametable boundaries at running speed', () => {
  const area = resolveAreaData(0, 0)
  const parser = createAreaColumnParser(area.objectData, area.header, area.areaType, 0)
  const world = new Nametable(64)
  const stream = new AreaColumnStream(new AreaParserTaskHandler(parser), world)
  const { columns } = parseArea(area.objectData, area.header, area.areaType, 0, 54)
  stream.preload()

  for (let scroll = 3; scroll <= 546; scroll += 3) {
    stream.upload()
    stream.step(3)
    if (![255, 258, 510, 513, 546].includes(scroll)) continue
    for (let worldTile = scroll >> 3; worldTile <= ((scroll + 255) >> 3); worldTile++) {
      const residentTile = worldTile & 63
      const metatiles = columns[worldTile >> 1]
      const pair = (worldTile & 1) * 2
      for (let row = 0; row < metatiles.length; row++) {
        const { tiles, paletteIndex } = resolveMetatileByte(metatiles[row])
        const tileY = 4 + row * 2
        assert.equal(world.getTile(residentTile, tileY), tiles[pair])
        assert.equal(world.getTile(residentTile, tileY + 1), tiles[pair + 1])
        assert.equal(world.getPalette(residentTile, tileY), paletteIndex)
      }
    }
  }
})

test('background rendering wraps negative castle scroll at aligned and fine positions', () => {
  const world = new Nametable(64)
  world.setTile(50, 4, 0x154)
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  const frame = (scrollX: number) => {
    const image: ImageData = { width: 256, height: 240, colorSpace: 'srgb', data: new Uint8ClampedArray(256 * 240 * 4) }
    renderBackground({ createImageData: () => image, putImageData: () => {} }, world, palettes, scrollX)
    return image.data
  }
  const aligned = frame(400)
  assert.notDeepEqual(aligned, frame(0))
  assert.deepEqual(frame(-112), aligned)
  assert.deepEqual(frame(-109), frame(403))
})

test('Mario behind opaque background still hides a lower-priority jumping coin', () => {
  const background: ImageData = { width: 256, height: 240, colorSpace: 'srgb', data: new Uint8ClampedArray(256 * 240 * 4) }
  const pixels = new Map<number, string>()
  const canvas = {
    fillStyle: '',
    fillRect(x: number, y: number) { pixels.set(y * 256 + x, this.fillStyle) },
    putImageData(image: ImageData, x: number, y: number, sx = 0, sy = 0, width = image.width, height = image.height) {
      for (let row = sy; row < sy + height; row++) {
        for (let col = sx; col < sx + width; col++) pixels.set((y + row) * 256 + x + col, 'background')
      }
    },
  }
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  const pixel = (x: number, y: number) => pixels.get(y * 256 + x)
  renderJumpingCoin(canvas, 44, 80, palettes, 3)
  assert.equal(pixel(47, 81), 'rgb(252,252,252)')
  const occluded = restoreOccludedBackground(canvas, background, x => x === 47)
  renderSmallMario(canvas, 40, 80, palettes, 'standing', false, 0, occluded)

  assert.equal(pixel(47, 81), 'background')
  assert.equal(pixel(48, 81), 'rgb(248,56,0)')
  assert.equal(pixel(47, 93), 'rgb(252,252,252)')
})

test('scanline evaluation counts blank rows and a clipped column before admitting a later pair', () => {
  const entries = [
    ...normalEnemyEntries(0x90, 160, 86, []),
    ...normalEnemyEntries(0x78, 120, 90, []),
    ...normalEnemyEntries(0x60, 80, 90, []),
    ...normalEnemyEntries(0x48, 40, 90, []),
    ...normalEnemyEntries(0x30, 255, 74, []),
  ]
  const admitted = evaluateSpriteScanlines(entries)
  const scanlines = (offset: number) => admitted[offset >> 2]
  // The clipped entry at X=255 consumes a slot through Y=97, as do blank first pairs.
  assert.equal(scanlines(0x40), 0xff)
  assert.equal(scanlines(0x44), 0)
  assert.equal(scanlines(0x98), 0xff)
  assert.equal(scanlines(0x9c), 0xf0)

  const replaced = evaluateSpriteScanlines([
    ...entries.filter(entry => entry.oamOffset !== 0x48 && entry.oamOffset !== 0x4c),
  ])
  assert.equal(replaced[0x9c >> 2], 0xff)
})

test('Mario’s blank rows consume two entries per scanline, but a skipped draw consumes none', () => {
  const enemies = [0x30, 0x48, 0x60, 0x78].flatMap((base, i) =>
    normalEnemyEntries(base, 64 + i * 32, 92, []))
  const lastPair = [0x80 >> 2, 0x84 >> 2]
  // Small Mario's visible art starts at 110, but his blank rows cover 94–109.
  const drawn = evaluateSpriteScanlines([...enemies, ...playerSpriteEntries(94, true)])
  const skipped = evaluateSpriteScanlines([...enemies, ...playerSpriteEntries(94, false)])
  assert.deepEqual(lastPair.map(entry => drawn[entry]), [0, 0])
  assert.deepEqual(lastPair.map(entry => skipped[entry]), [0xff, 0xff])
  assert.equal(drawn[0x68 >> 2], 0xff)

  const clipped = playerSpriteEntries(-8, true)
  assert.deepEqual(clipped.map(({ oamOffset, y }) => [oamOffset, y]), [
    [0x0c, 0], [0x10, 0], [0x14, 8], [0x18, 8], [0x1c, 16], [0x20, 16],
  ])
})

test('the fixed sprite-zero marker displaces one enemy entry only on its HUD scanlines', () => {
  const enemies = [0x30, 0x48, 0x60, 0x78].flatMap((base, i) =>
    normalEnemyEntries(base, 64 + i * 32, 14, []))
  const lastRight = 0x84 >> 2
  assert.equal(evaluateSpriteScanlines(enemies)[lastRight], 0xff)
  const admitted = evaluateSpriteScanlines([...enemies, SPRITE_ZERO_ENTRY])
  assert.equal(admitted[0x80 >> 2], 0xff)
  assert.equal(admitted[lastRight], 0x03)
  assert.equal(admitted[0x8c >> 2], 0xfc)
})

test('a clipped score tile still takes the eighth entry ahead of the wrapped tile', () => {
  const enemies = [0x30, 0x48, 0x60].flatMap((offset, i) =>
    normalEnemyEntries(offset, 64 + i * 32, 100, []))
  enemies.push(...normalEnemyEntries(0x78, 255, 80, []))
  const admitted = evaluateSpriteScanlines([...enemies, ...spritePairEntries(0x90, 100)])
  const masks = [admitted[0x90 >> 2], admitted[0x94 >> 2]] as const
  assert.deepEqual(masks, [0xff, 0xf0])

  const pixels = new Set<number>()
  const canvas = {
    fillStyle: '',
    fillRect(x: number, y: number) {
      if (x >= 0 && x < 256) pixels.add(y * 256 + x)
    },
  }
  renderScorePopup(canvas, { x: 253, y: 100, scoreCode: 2 }, resolvePalettes(GroundPaletteData, 0x22), masks)
  const expected = [[0xf7, 253, 0], [0xfb, 5, 4]].flatMap(([tile, x, startRow]) => {
    const pattern = decodeTile(tile)
    return Array.from(pattern).flatMap((color, i) => {
      const row = i >> 3
      const left = x + (i & 7)
      return color && row >= startRow && left < 256 ? [(100 + row) * 256 + left] : []
    })
  })
  assert.deepEqual(pixels, new Set(expected))
  assert.deepEqual(spritePairEntries(0x90, -1), [])
})

test('a spinning coin wraps only its lower sprite to the top and admits part of its flipped tile', () => {
  const enemies = [0x30, 0x48, 0x60, 0x78].flatMap((offset, i) =>
    normalEnemyEntries(offset, 64 + i * 32, i === 3 ? 8 : 0, []))
  const admitted = evaluateSpriteScanlines([...enemies, ...spritePairEntries(0xd0, -4, 4)])
  const masks = [admitted[0xd0 >> 2], admitted[0xd4 >> 2]] as const
  assert.deepEqual(masks, [0, 0x0f])

  const pixels = new Set<number>()
  const canvas = { fillStyle: '', fillRect(x: number, y: number) { pixels.add(y * 256 + x) } }
  renderJumpingCoin(canvas, 260, -4, resolvePalettes(GroundPaletteData, 0x22), 0, masks)
  const pattern = decodeTile(0x60)
  const expected = Array.from({ length: 32 }, (_, i) => i).flatMap(i => {
    const row = i >> 3
    const col = i & 7
    return pattern[(7 - row) * 8 + col] ? [(4 + row) * 256 + 4 + col] : []
  })
  assert.ok(expected.length > 0)
  assert.deepEqual(pixels, new Set(expected))
})

test('a horizontal hammer can lose rows of its second sprite while a vertical hammer keeps both sprites', () => {
  const enemies = [0x30, 0x48, 0x60].flatMap((offset, i) =>
    normalEnemyEntries(offset, 64 + i * 32, 100, []))
  enemies.push(...normalEnemyEntries(0x78, 255, 80, []))
  const palettes = resolvePalettes(GroundPaletteData, 0x22)

  for (const [pose, tiles] of [
    [0, [[0x80, 204, 96, 0], [0x81, 204, 104, 0]]],
    [3, [[0x83, 200, 100, 0], [0x82, 208, 100, 4]]],
  ] as const) {
    const admitted = evaluateSpriteScanlines([...enemies, ...spritePairEntries(0xa8, ...hammerTileYs(96, pose))])
    const masks = [admitted[0xa8 >> 2], admitted[0xac >> 2]] as const
    assert.deepEqual(masks, [0xff, pose === 3 ? 0xf0 : 0xff])
    const pixels = new Set<number>()
    const canvas = { fillStyle: '', fillRect(x: number, y: number) { pixels.add(y * 256 + x) } }
    renderHammer(canvas, 200, 96, palettes, pose, 3, masks)
    const expected = tiles.flatMap(([tile, x, y, startRow]) =>
      Array.from(decodeTile(tile)).flatMap((color, i) => {
        const point = pose === 3 ? 63 - i : i
        const row = point >> 3
        return color && row >= startRow ? [(y + row) * 256 + x + (point & 7)] : []
      }))
    assert.deepEqual(pixels, new Set(expected))
  }
})

test('the flagpole’s third tile takes the eighth slot ahead of its wrapped score tiles', () => {
  const enemies = [0x30, 0x48, 0x60].flatMap((offset, i) =>
    normalEnemyEntries(offset, 64 + i * 32, 100, []))
  enemies.push(...normalEnemyEntries(0x78, 255, 80, []))
  const flag = { x: 236, y: 91, oamOffset: 0xa8, score: { index: 2, y: 100 } }
  const tiles = composeFlagpoleTiles(flag)
  assert.equal(composeFlagpoleTiles({ ...flag, x: 235 })[2].y, 99)
  assert.equal(tiles[2].y, 100)

  const admitted = evaluateSpriteScanlines([...enemies, ...tiles])
  assert.deepEqual(tiles.map(tile => admitted[tile.oamOffset >> 2]), [0xff, 0xff, 0xff, 0xf0, 0])
  const pixels = new Set<number>()
  const canvas = { fillStyle: '', fillRect(x: number, y: number) { pixels.add(y * 256 + x) } }
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  for (const tile of tiles.slice(3)) renderFlagpoleTile(canvas, tile, palettes, admitted[tile.oamOffset >> 2])
  const expected = Array.from(decodeTile(0xfa)).flatMap((color, i) =>
    color && i >= 32 ? [(100 + (i >> 3)) * 256 + (i & 7)] : [])
  assert.ok(expected.length > 0)
  assert.deepEqual(pixels, new Set(expected))
})

test('only admitted castle flag pixels can restore opaque background over another sprite', () => {
  const enemies = [0x30, 0x48, 0x60].flatMap((offset, i) =>
    normalEnemyEntries(offset, 64 + i * 32, 100, []))
  enemies.push(...normalEnemyEntries(0x78, 255, 80, []))
  const tiles = composeCastleFlagTiles({ x: 248, y: 100, oamOffset: 0x90 })
  const admitted = evaluateSpriteScanlines([...enemies, ...tiles])
  assert.deepEqual(tiles.map(tile => admitted[tile.oamOffset >> 2]), [0xff, 0xf0, 0xff, 0xff])
  const painted = new Set<number>()
  const restored = new Set<number>()
  const canvas = { fillStyle: '', fillRect(x: number, y: number) { painted.add(y * 256 + x) } }
  renderCastleFlagTile(canvas, tiles[1], resolvePalettes(GroundPaletteData, 0x22), (x, y) => {
    if ((x & 1) !== 0) return false
    restored.add(y * 256 + x)
    return true
  }, admitted[0x94 >> 2])

  const expected = Array.from(decodeTile(0x55)).flatMap((color, i) =>
    color && i >= 32 ? [(100 + (i >> 3)) * 256 + (i & 7)] : [])
  assert.deepEqual(restored, new Set(expected.filter(pixel => pixel % 2 === 0)))
  assert.deepEqual(painted, new Set(expected.filter(pixel => pixel % 2 === 1)))
  assert.ok(restored.size && painted.size)
})

test('a crowded firework loses rows only in its wrapped upper-right tile', () => {
  const enemies = [0x30, 0x48, 0x60].flatMap((offset, i) =>
    normalEnemyEntries(offset, 64 + i * 32, 100, []))
  enemies.push(...normalEnemyEntries(0x78, 255, 80, []))
  const entries = [0, 1, 2, 3].map(index => ({ oamOffset: 0x90 + 4 * index, y: explosionTileY(104, index) }))
  const admitted = evaluateSpriteScanlines([...enemies, ...entries])
  const masks = entries.map(({ oamOffset }) => admitted[oamOffset >> 2])
  assert.deepEqual(masks, [0xff, 0xff, 0xf0, 0xff])
  const pixels = new Set<number>()
  const canvas = { fillStyle: '', fillRect(x: number, y: number) { pixels.add(y * 256 + x) } }
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  masks.forEach((rows, index) => renderExplosionTile(canvas, 252, 104, 2, palettes, index, rows))

  const pattern = decodeTile(0x66)
  const expected = [
    [248, 100, false, false, 0], [248, 108, false, true, 0],
    [0, 100, true, false, 4], [0, 108, true, true, 0],
  ] as const
  assert.deepEqual(pixels, new Set(expected.flatMap(([x, y, flipH, flipV, firstRow]) =>
    Array.from(pattern).flatMap((color, i) => {
      const row = flipV ? 7 - (i >> 3) : i >> 3
      const col = flipH ? 7 - (i & 7) : i & 7
      return color && row >= firstRow ? [(y + row) * 256 + x + col] : []
    }))))
})

test('ordinary enemy priority uploads the composed shuffle order and holds it through pause', () => {
  const base = resolveAreaData(0, 0)
  const game = new WorldOneGame({
    ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x6b, 0x86, 0x7b, 0x06, 0x8b, 0x03, 0xff),
  })
  const { attempt } = game
  const { enemies, player } = attempt
  attempt.scrollX = 97
  player.x = 137
  game.step()
  const [goomba, , redKoopa] = enemies['slots']
  assert.ok(goomba && redKoopa)
  enemies['slots'][1] = undefined
  Object.assign(goomba, { x: 263, y: 116 })
  Object.assign(redKoopa, { x: 267, y: 120 })
  player.growFromMushroom()
  game['frameCounter'] = 0xff
  const order = (sprites: typeof attempt.enemySprites) => {
    const xs: number[] = []
    paintSpriteLayers(sprites.map(sprite => ({ oamOffset: enemies.spriteOamOffset(sprite), paint: () => xs.push(sprite.x) })))
    return xs
  }

  game.step()
  assert.equal(game['frameCounter'], 0)
  assert.deepEqual(enemies.sprites.map(sprite => sprite.x), [166, 170])
  assert.deepEqual(order(attempt.enemySprites), [])
  game.step()
  assert.deepEqual(order(attempt.enemySprites), [166, 170])
  assert.deepEqual(enemies.sprites.map(sprite => sprite.x), [166, 170])
  game.step(Start_Button)
  assert.equal(game.paused, true)
  assert.deepEqual(order(attempt.enemySprites), [170, 166])
  for (let tick = 0; tick < 44; tick++) game.step()
  assert.deepEqual(order(attempt.enemySprites), [170, 166])
  game.step(Start_Button)
  assert.equal(game.paused, false)
  game.step()
  assert.deepEqual(order(attempt.enemySprites), [170, 166])
  game.step()
  assert.deepEqual(order(attempt.enemySprites), [166, 170])
})

test('block and coin draws use the shuffled offsets of their own staged slots', () => {
  const base = resolveAreaData(0, 0)
  for (const shatter of [false, true]) {
    const game = new WorldOneGame({ ...base, objectData: Uint8Array.of(0xfd), enemyData: Uint8Array.of(0x6b, 0x86, 0xff) })
    const { attempt } = game
    const { enemies, player, blockObjects } = attempt
    attempt.scrollX = 97
    player.x = 137
    game.step()
    const [goomba] = enemies['slots']
    assert.ok(goomba)
    Object.assign(goomba, { x: 258, y: 119 })
    player.growFromMushroom()
    assert.equal(blockObjects.tryHit(16, 6, 0x51, shatter), shatter ? 'shattered' : 'bumped')
    for (const x of [256, 258, 260]) blockObjects.miscObjects.spawnCoin(x, 147)

    const paintOrder = () => {
      const layers: number[] = []
      const [enemy] = attempt.enemySprites
      const blocks = blockObjects.sprite === undefined ? blockObjects.chunks : [blockObjects.sprite]
      const offsets = [enemies.spriteOamOffset(enemy), ...blocks.map(block => block.oamOffset),
        ...attempt.jumpingCoinSprites.map(coin => coin.oamOffset)]
      paintSpriteLayers(offsets.map((oamOffset, index) => ({ oamOffset, paint: () => layers.push(index) })))
      return { offsets, layers }
    }
    game.step()
    game.step()
    assert.deepEqual(paintOrder(), shatter
      ? { offsets: [0xd0, 0xa0, 0xa4, 0xa8, 0xac, 0x98, 0x90, 0x88], layers: [0, 4, 3, 2, 1, 5, 6, 7] }
      : { offsets: [0xd0, 0xa0, 0x98, 0x90, 0x88], layers: [0, 1, 2, 3, 4] })
    game.step()
    assert.deepEqual(paintOrder(), shatter
      ? { offsets: [0x30, 0xd8, 0xdc, 0xe0, 0xe4, 0xd0, 0xc8, 0xc0], layers: [4, 3, 2, 1, 5, 6, 7, 0] }
      : { offsets: [0x30, 0xd8, 0xd0, 0xc8, 0xc0], layers: [1, 2, 3, 4, 0] })
  }
})

test('the HUD blanks the highest zero, keeps the fixed ones digit, and displays million-point scores', () => {
  const hud = new Nametable()
  for (const [score, tiles] of [
    [0, [0x124, 0x100, 0x100, 0x100, 0x100, 0x100, 0x100]],
    [200, [0x124, 0x100, 0x100, 0x100, 0x102, 0x100, 0x100]],
    [100000, [0x124, 0x101, 0x100, 0x100, 0x100, 0x100, 0x100]],
    [1000200, [0x101, 0x100, 0x100, 0x100, 0x102, 0x100, 0x100]],
    [10000200, [0x124, 0x100, 0x100, 0x100, 0x102, 0x100, 0x100]],
  ] as const) {
    renderStatusBar(hud, { score, coins: 1, time: 9, worldNumber: 0, levelNumber: 0 })
    assert.deepEqual(Array.from({ length: 7 }, (_, digit) => hud.getTile(2 + digit, 3)), tiles)
    assert.deepEqual([hud.getTile(13, 3), hud.getTile(14, 3)], [0x100, 0x101])
    assert.deepEqual([hud.getTile(26, 3), hud.getTile(27, 3), hud.getTile(28, 3)], [0x100, 0x100, 0x109])
  }
})

test('the title screen draws the logo, player-count icon, and top score', () => {
  const title = new Nametable()
  renderTitleScreen(title, 0, 0)
  // Logo tiles from TitleScreenData ($20a6/$20c6/$20e6/$2106 rows).
  assert.deepEqual([title.getTile(6, 4), title.getTile(6, 5), title.getTile(6, 6), title.getTile(6, 7)],
    [0x148, 0x1d0, 0x1d2, 0x1d4])
  // "1 PLAYER GAME" / "2 PLAYER GAME" text rows remain intact ($224b and $228b).
  assert.deepEqual([title.getTile(11, 18), title.getTile(13, 18), title.getTile(14, 18), title.getTile(11, 20)],
    [0x101, 0x119, 0x115, 0x102])
  // Mushroom icon at $2249 (1-player slot) with palette 1; $2269/$2289 blank.
  assert.deepEqual([title.getTile(9, 18), title.getTile(9, 19), title.getTile(9, 20)], [0x1ce, 0x124, 0x124])
  assert.deepEqual([title.getPalette(9, 18), title.getPalette(11, 18), title.getPalette(9, 20)], [1, 2, 1])
  // "TOP -" label and a zero-suppressed top score.
  assert.deepEqual([title.getTile(12, 23), title.getTile(15, 23)], [0x11d, 0x128])
  assert.deepEqual(Array.from({ length: 6 }, (_, digit) => title.getTile(16 + digit, 23)),
    [0x124, 0x100, 0x100, 0x100, 0x100, 0x100])

  const world = new WorldOneGame(resolveAreaData(0, 0)).attempt.world
  renderTitleScreen(title, 1, 1000200, world)
  // Mushroom icon moves to $2289 (2-player slot), leaving "1 PLAYER GAME" intact.
  assert.deepEqual([title.getTile(9, 18), title.getTile(9, 19), title.getTile(9, 20)], [0x124, 0x124, 0x1ce])
  assert.deepEqual([title.getTile(11, 18), title.getTile(13, 18)], [0x101, 0x119])
  assert.deepEqual(Array.from({ length: 6 }, (_, digit) => title.getTile(16 + digit, 23)),
    [0x101, 0x100, 0x100, 0x100, 0x102, 0x100])
  // World 1-1 scenery (hill, bush, ground bricks) and palettes survive behind the overlay.
  assert.equal(title.getTile(4, 21), world.getTile(4, 21))
  assert.equal(title.getTile(0, 26), world.getTile(0, 26))
  assert.deepEqual([title.getPalette(4, 21), title.getPalette(0, 26)], [0, 1])
})

test('the title screen toggles player count with Select and starts a 1-player game with Start', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  game.screen = 'title'
  assert.deepEqual([game.numberOfPlayers, game.topScore, game.selectedWorld], [0, 0, 0])
  game.step(Select_Button)
  assert.equal(game.numberOfPlayers, 1)
  game.step(Select_Button)
  assert.equal(game.numberOfPlayers, 1)
  for (let tick = 0; tick < 16; tick++) game.step()
  game.step(Select_Button)
  assert.equal(game.numberOfPlayers, 0)
  game.step(B_Button)
  assert.equal(game.selectedWorld, 0)
  game.step(Start_Button)
  assert.equal(game.screen, 'areaIntro')
  assert.deepEqual([game.worldNumber, game.levelNumber, game.lives, game.score, game.coins], [0, 0, 3, 0, 0])
})

test('the rotating background color uploads on the tick after each eighth-frame request', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  assert.equal(game.attempt.backgroundPalette3Color, 0x27)
  // The first three queued colors are identical; the fourth is queued on frame 32.
  let frame = 0
  for (const [end, color] of [
    [32, 0x27], [40, 0x17], [48, 0x07], [56, 0x17], [80, 0x27],
    [88, 0x17], [96, 0x07], [104, 0x17], [105, 0x27],
  ]) {
    while (frame < end) {
      game.step()
      assert.equal(game.attempt.backgroundPalette3Color, color, `frame ${++frame}`)
    }
  }
})

test('background rotation uploads when pausing, then resumes even during a growth freeze', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  const { attempt } = game
  for (let frame = 1; frame <= 32; frame++) game.step()
  assert.equal(attempt.backgroundPalette3Color, 0x27)
  game.step(Start_Button)
  assert.equal(game.paused, true)
  assert.equal(attempt.backgroundPalette3Color, 0x17)
  for (let tick = 0; tick < 44; tick++) game.step()
  assert.equal(attempt.backgroundPalette3Color, 0x17)

  attempt.player.growFromMushroom()
  game.step(Start_Button)
  assert.equal(game.paused, false)
  for (let frame = 34; frame <= 41; frame++) game.step()
  assert.equal(attempt.backgroundPalette3Color, 0x07)
  assert.equal(attempt.player.isFrozen, true)
})

test('palette rotation accepts 48 buffer-1 bytes but skips 49 without advancing the color phase', () => {
  for (const fireworks of [false, true]) {
    const sources = { areaData: [], enemyData: [] }
    registerAreaData(sources, 0x25, Uint8Array.of(0x50, 1, 0x2f, 0xa0, 0xfd),
      Uint8Array.of(0x6b, 0x80 | Goomba, 0x7b, Goomba, 0x8b, Goomba, 0xff))
    const game = new WorldOneGame(getAreaDataAddrs(0x25, sources), sources)
    const { attempt } = game
    attempt.scrollX = 96
    attempt.player.x = 130
    for (let frame = 1; frame <= 26; frame++) game.step()
    assert.equal(attempt['parser'].castleFlagColumn, 20)
    const targets = attempt.enemies['slots'].filter(enemy => typeof enemy === 'object' && 'shellChain' in enemy)
    assert.equal(targets.length, 3)
    // Three score/coin records plus the timer = 48; two plus a fireworks score/timer record = 49.
    for (const [index, target] of targets.slice(0, fireworks ? 2 : 3).entries()) {
      const column = 15 + index * 2
      attempt['parser'].blockBuffer.setMetatile(column, 11, 0x54)
      Object.assign(target, { x: column * 16, y: 184, ySpeed: 0, yMoveForce: 0, xSpeed: 0 })
      attempt.enemies['queuePoints'](target, 1)
    }
    for (let frame = 27; frame <= 31; frame++) game.step()
    assert.equal(game.score, 0)
    attempt['timerTicks'] = 1
    if (fireworks) {
      const slot = attempt.enemies.reserveFireworkSlot()
      assert.ok(slot !== undefined)
      attempt['fireworks'].set(slot, { x: 320, y: 96, frame: 2, timer: 1 })
    }
    game.step()
    assert.equal(game.score, fireworks ? 700 : 300)
    assert.equal(game.time, 398)
    assert.equal(attempt['vramBuffer1'].offset, fireworks ? 49 : 55)
    assert.equal(attempt.backgroundPalette3Color, 0x27)
    game.step()
    assert.equal(attempt.backgroundPalette3Color, fireworks ? 0x27 : 0x17)
    for (let frame = 34; frame <= 41; frame++) game.step()
    assert.equal(attempt.backgroundPalette3Color, fireworks ? 0x17 : 0x07)
  }
})

test('staged background and player palettes follow the initialized phase without changing upload order', () => {
  const game = new WorldOneGame({ ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0xff) })
  for (let tick = 1; tick <= 16; tick++) game.step()
  game.attempt.player.y = 0x500
  game.step()
  game.step()
  finishIntermission(game)

  const { attempt } = game
  const { player, blockObjects } = attempt
  assert.equal(attempt['vramBuffer1'].offset, 7)
  player.startStarInvincibility()
  const starPalettes = []
  for (let phase = 169; phase <= 173; phase++) {
    game.step()
    starPalettes.push(attempt.playerPalette)
  }
  assert.deepEqual(starPalettes, [0, 0, 1, 1, 2])

  for (let phase = 174; phase <= 192; phase++) game.step()
  assert.equal(attempt.backgroundPalette3Color, 0x27)
  blockObjects.clearMetatile(8, 8)
  game.step()
  assert.equal(attempt.backgroundPalette3Color, 0x27)
  game.step()
  assert.equal(attempt.backgroundPalette3Color, 0x17)

  for (let phase = 195; phase <= 199; phase++) game.step()
  Object.assign(player, { x: 64, big: true, status: 'big' })
  blockObjects.powerUp.spawn(64, 192, 'flower')
  blockObjects.powerUp['item']!.state = 0x80
  assert.equal(game.step()?.squareTwo, Sfx_PowerUpGrab)
  game.step()
  assert.equal(attempt.playerPalette, 2)
  for (let phase = 202; phase <= 262; phase++) game.step()
  assert.deepEqual([player.isChangingToFire, attempt.playerPalette], [true, 1])

  assert.equal(game.step(B_Button)?.squareOne, undefined)
  assert.deepEqual([player.isChangingToFire, attempt.playerPalette], [false, 0])
  assert.equal(game.step(B_Button)?.squareOne, Sfx_Fireball)
  assert.equal(attempt.playerPalette, 3)
})

test('successive column uploads defer the block patch and palette change but not the staged bounce', () => {
  const game = new WorldOneGame({ ...resolveAreaData(0, 0), enemyData: Uint8Array.of(0xff) })
  const { attempt } = game
  const { blockObjects, world } = attempt
  for (let frame = 1; frame <= 31; frame++) game.step()
  const originalTile = world.getTile(32, 18)
  assert.notEqual(originalTile, 0x124)
  attempt['columnStream'].step(32)
  game.step()
  assert.equal(blockObjects.tryHit(16, 7, 0xc0), 'bumped')
  assert.deepEqual([game.score, game.coins, game.hudScore, game.hudCoins], [200, 1, 0, 0])
  assert.equal(attempt['vramBuffer1'].offset, 31) // Palette, blank block, and coin HUD.
  for (const tileColumn of [48, 49]) {
    game.step()
    assert.equal(world.getTile(tileColumn, 4), 0x124)
    assert.equal(world.getTile(32, 18), originalTile)
    assert.deepEqual(blockObjects.sprite, tileColumn === 48 ? undefined : { x: 256, y: 142, used: true, oamOffset: 0xd8 })
    assert.equal(attempt.backgroundPalette3Color, 0x27)
    assert.equal(attempt['vramBuffer1'].offset, 31)
    assert.deepEqual([game.hudScore, game.hudCoins], [0, 0])
  }
  game.step()
  assert.equal(world.getTile(32, 18), 0x124)
  assert.deepEqual(blockObjects.sprite, { x: 256, y: 140, used: true, oamOffset: 0x58 })
  assert.equal(attempt.backgroundPalette3Color, 0x17)
  assert.equal(attempt['vramBuffer1'].offset, 0)
  assert.deepEqual([game.hudScore, game.hudCoins], [200, 1])
})

test('a loose coin plays on the buffer-2 erasure pass without waiting for the HUD', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const sources = { areaData: [], enemyData: [] }
  registerAreaData(sources, 0, Uint8Array.of(0x50, 1, 0x2a, 0x40, 0xfd), Uint8Array.of(0xff))
  const game = new WorldOneGame(getAreaDataAddrs(0, sources), sources)
  const { attempt } = game
  const { world, player } = attempt
  player.x = 10
  for (let frame = 1; frame <= 31; frame++) game.step()
  attempt['columnStream'].step(32)
  assert.equal(attempt['tasks'].remainingTasks, 7)
  const coinTile = world.getTile(4, 24)
  player.x = 33
  const pickup = game.step()
  assert.equal(pickup?.squareTwo, Sfx_CoinGrab)
  audio.step(pickup)
  assert.equal(sounds.length, 0)
  assert.deepEqual([game.score, game.coins, game.hudScore, game.hudCoins], [200, 1, 0, 0])
  assert.equal(attempt['tasks'].remainingTasks, 7)
  assert.equal(attempt['vramBuffer1'].offset, 21)
  assert.equal(world.getTile(4, 24), coinTile)
  player.x = 10

  audio.step(game.step())
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [2])
  assert.equal(world.getTile(4, 24), 0x126)
  assert.equal(attempt['tasks'].remainingTasks, 6)
  assert.equal(world.getTile(48, 4), 0)
  for (const tileColumn of [48, 49]) {
    audio.step(game.step())
    assert.equal(world.getTile(tileColumn, 4), 0x124)
    assert.equal(attempt.backgroundPalette3Color, 0x27)
    assert.equal(attempt['vramBuffer1'].offset, 21)
    assert.deepEqual([game.hudScore, game.hudCoins], [0, 0])
  }
  audio.step(game.step())
  assert.equal(sounds.length, 1)
  assert.equal(attempt.backgroundPalette3Color, 0x17)
  assert.equal(attempt['vramBuffer1'].offset, 0)
  assert.deepEqual([game.hudScore, game.hudCoins], [200, 1])
})

test('the timer HUD waits for buffer 1, including when an upload happens during pause', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  assert.deepEqual([game.time, game.hudTime], [400, 400])
  for (let frame = 1; frame <= 23; frame++) game.step()
  game.attempt['columnStream'].step(32)
  game.step()
  assert.deepEqual([game.time, game.hudTime], [399, 400])

  game.step(Start_Button)
  assert.equal(game.paused, true)
  assert.deepEqual([game.time, game.hudTime], [399, 400])
  game.step()
  assert.deepEqual([game.time, game.hudTime], [399, 399])
  game.step()
  assert.deepEqual([game.time, game.hudTime], [399, 399])
})

test('pending HUD digits upload while a completed area waits for its destination streams', () => {
  const area = resolveAreaData(0, 0)
  const sources = { areaData: [], enemyData: [] }
  const game = new WorldOneGame(area, sources)
  const { attempt } = game
  attempt['parser'].blockBuffer.setMetatile(3, 10, 0xc2)
  assert.equal(attempt.blockObjects.tryCollectCoin(3, 10), true)
  attempt.castleFlagTask = 'areaReady'

  game.step()
  assert.ok(game.nextArea)
  assert.equal(game.attempt, attempt)
  assert.deepEqual([game.score, game.coins, game.hudScore, game.hudCoins], [200, 1, 0, 0])
  game.step()
  assert.equal(game.attempt, attempt)
  assert.deepEqual([game.hudScore, game.hudCoins], [200, 1])

  registerAreaData(sources, 0x29, Uint8Array.of(0x38, 1, 0xfd), Uint8Array.of(0xff))
  game.step()
  for (let tick = 1; tick <= 6; tick++) {
    game.step()
    assert.equal(game.preparingIntermission, true)
  }
  game.step()
  assert.deepEqual([game.screen, game.preparingIntermission, game['intermissionIntervals']], ['areaIntro', false, 7])
})

test('AlterAreaAttributes clears foreground castle walls and sets BackgroundColorCtrl for 6-1, 3-1, and 7-1', () => {
  // World 6-1 starts with header foreground wall (2) and clears it via $6e,$44 at column 6 (bgc=4).
  const area61 = resolveAreaData(5, 0)
  const parsed61 = parseArea(area61.objectData, area61.header, area61.areaType, 5, 24)
  assert.equal(parsed61.columns[5][5], 0x45)
  assert.equal(parsed61.columns[6][5], 0x45)
  for (let col = 7; col < 24; col++) {
    assert.notEqual(parsed61.columns[col][5], 0x45, `column ${col} should not have castle wall top`)
    assert.notEqual(parsed61.columns[col][6], 0x47, `column ${col} should not have castle wall brick`)
  }
  assert.deepEqual([parsed61.columns[8][1], parsed61.columns[9][1], parsed61.columns[10][1]], [0x80, 0x81, 0x82])
  assert.deepEqual(
    [parsed61.columns[11][10], parsed61.columns[12][10], parsed61.columns[15][10]],
    [0x02, 0x03, 0x04],
  )

  const parser61 = createAreaColumnParser(area61.objectData, area61.header, area61.areaType, 5)
  assert.equal(parser61.backgroundColorCtrl, 0)
  for (let col = 0; col <= 6; col++) {
    parser61.parseColumn()
    parser61.incrementColumn()
  }
  assert.equal(parser61.backgroundColorCtrl, 4)

  // Backloading to a halfway page preserves the cleared foreground wall and BackgroundColorCtrl.
  const halfway61 = createAreaColumnParser(area61.objectData, area61.header, area61.areaType, 5, 6)
  assert.equal(halfway61.backgroundColorCtrl, 4)
  halfway61.parseColumn()
  assert.notEqual(halfway61.metatileBuffer[5], 0x45)
  assert.notEqual(halfway61.metatileBuffer[6], 0x47)

  // World 3-1 ($6e,$66 -> bgc=6) and World 7-1 ($6e,$45 -> bgc=5) also clear foreground walls.
  for (const [world, expectedBgc] of [[2, 6], [6, 5]] as const) {
    const area = resolveAreaData(world, 0)
    const game = new WorldOneGame(area)
    assert.equal(game.attempt.backgroundColorCtrl, expectedBgc)
    const parsed = parseArea(area.objectData, area.header, area.areaType, world, 16)
    assert.equal(parsed.columns[6][5], 0x45)
    assert.equal(parsed.columns[7][5], 0x00)
    assert.equal(parsed.columns[7][6], 0x00)
  }
})

test('resolveAreaPalettes handles BackgroundColorCtrl 4-7, Mushroom style, and Bowser Axe palette', () => {
  // 6-1: bgc=4 gives black sky ($0f) with Ground palette.
  const p61 = resolveAreaPalettes(AreaType.Ground, 4, 0)
  assert.deepEqual(p61.palettes.bg[0], [0x0f, 0x29, 0x1a, 0x0f])
  assert.deepEqual(p61.palettes.bg[1], [0x0f, 0x36, 0x17, 0x0f])

  // 5-1 / 7-1: bgc=5 gives blue sky ($22) with DaySnow BG0.
  const pSnowDay = resolveAreaPalettes(AreaType.Ground, 5, 2)
  assert.deepEqual(pSnowDay.palettes.bg[0], [0x22, 0x30, 0x00, 0x10])
  assert.deepEqual(pSnowDay.palettes.bg[1], [0x22, 0x36, 0x17, 0x0f])

  // 3-1 / 3-2: bgc=6 gives black sky ($0f) with NightSnow BG0.
  const pSnowNight = resolveAreaPalettes(AreaType.Ground, 6, 0)
  assert.deepEqual(pSnowNight.palettes.bg[0], [0x0f, 0x30, 0x00, 0x10])
  assert.deepEqual(pSnowNight.palettes.bg[1], [0x0f, 0x36, 0x17, 0x0f])

  // 6-3: bgc=7 replaces the entire palette with CastlePaletteData ($0f backdrop + monochrome BG).
  const p63 = resolveAreaPalettes(AreaType.Ground, 7, 0)
  assert.deepEqual(p63.palettes.bg[0], [0x0f, 0x30, 0x10, 0x00])
  assert.deepEqual(p63.palettes.bg[1], [0x0f, 0x30, 0x10, 0x00])
  assert.deepEqual(p63.palettes.bg[2], [0x0f, 0x30, 0x16, 0x00])
  assert.deepEqual(p63.palettes.bg[3], [0x0f, 0x27, 0x17, 0x00])
  assert.deepEqual(p63.palettes.sprite[3], [0x0f, 0x00, 0x30, 0x10])
  // ColorRotation writes Palette3Data[AreaType.Ground] ($0f outline) into BG3 on its first tick.
  applyBackgroundPalette3Rotation(p63.palettes, AreaType.Ground, 0x17, true)
  assert.deepEqual(p63.palettes.bg[3], [0x0f, 0x17, 0x17, 0x0f])

  // 4-3: Mushroom style overrides BG0.
  const pMushroom = resolveAreaPalettes(AreaType.Ground, 0, 1)
  assert.deepEqual(pMushroom.palettes.bg[0], [0x22, 0x27, 0x16, 0x0f])

  // Castles: parsing AxeObj sets bowserPaletteLoaded and loads BowserPaletteData into sprite[1].
  const castle14 = resolveAreaData(0, 4)
  const castleParser = createAreaColumnParser(castle14.objectData, castle14.header, castle14.areaType, 0)
  assert.equal(castleParser.bowserPaletteLoaded, false)
  const beforeAxe = resolveAreaPalettes(AreaType.Castle, 0, 0, false)
  assert.deepEqual(beforeAxe.palettes.sprite[1], [0x0f, 0x1c, 0x36, 0x17])
  for (let col = 0; col < 16 * 10 && !castleParser.bowserPaletteLoaded; col++) {
    castleParser.parseColumn()
    castleParser.incrementColumn()
  }
  assert.equal(castleParser.bowserPaletteLoaded, true)
  const afterAxe = resolveAreaPalettes(AreaType.Castle, 0, 0, true)
  assert.deepEqual(afterAxe.palettes.sprite[1], [0x0f, 0x1a, 0x30, 0x27])
  assert.deepEqual(afterAxe.fieryPalettes.sprite[1], [0x0f, 0x1a, 0x30, 0x27])
  assert.deepEqual(afterAxe.luigiPalettes.sprite[1], [0x0f, 0x1a, 0x30, 0x27])
})

test('decodeAreaHeader decodes foreground, background color control, timer, terrain, scenery, and cloud override', () => {
  assert.deepEqual(decodeAreaHeader(0x52, 0x21), {
    foregroundScenery: 2,
    backgroundColorCtrl: 0,
    playerEntranceCtrl: 2,
    gameTimerSetting: 1,
    terrainControl: 1,
    backgroundScenery: 2,
    areaStyle: 0,
    cloudTypeOverride: 0,
  })
  assert.deepEqual(decodeAreaHeader(0x97, 0xd5), {
    foregroundScenery: 0,
    backgroundColorCtrl: 7,
    playerEntranceCtrl: 2,
    gameTimerSetting: 2,
    terrainControl: 5,
    backgroundScenery: 1,
    areaStyle: 0,
    cloudTypeOverride: 1,
  })
})

test('renderSceneryTerrain covers scenery sets, cloud terrain masking, World 8 water override, underground floor, and isolated staircases', () => {
  // Background scenery repeats every 3 pages (48 columns).
  const hills = parseArea(Uint8Array.of(0xfd), decodeAreaHeader(0x50, 0x21), AreaType.Ground, 0, 57)
  assert.deepEqual(hills.columns[8], hills.columns[56])
  assert.equal(hills.columns[11][10], 0x02) // bush left
  const trees = parseArea(Uint8Array.of(0xfd), decodeAreaHeader(0x50, 0x31), AreaType.Ground, 0, 16)
  assert.equal(trees.columns[14][10], 0x4d) // fence

  // Foreground scenery sets: 1 = underwater, 2 = wall, 3 = over-water/lava.
  const waterFg = parseArea(Uint8Array.of(0xfd), decodeAreaHeader(0x41, 0x00), AreaType.Water, 0, 1)
  assert.equal(waterFg.columns[0][0], 0x86)
  assert.equal(waterFg.columns[0][1], 0x87)
  assert.equal(waterFg.columns[0][11], 0x69)
  const overWaterFg = parseArea(Uint8Array.of(0xfd), decodeAreaHeader(0x53, 0x00), AreaType.Castle, 0, 1)
  assert.equal(overWaterFg.columns[0][11], 0x86)
  assert.equal(overWaterFg.columns[0][12], 0x87)

  // World 8 water overrides coral terrain ($69) with castle stone ($62).
  const w8Water = parseArea(Uint8Array.of(0xfd), decodeAreaHeader(0x41, 0x01), AreaType.Water, 7, 1)
  assert.equal(w8Water.columns[0][11], 0x62)
  assert.equal(w8Water.columns[0][12], 0x62)

  // Underground terrain uses $52 ceiling/walls and overrides rows 11-12 to $54 ground.
  const ug = parseArea(Uint8Array.of(0xfd), decodeAreaHeader(0x48, 0x02), AreaType.Underground, 0, 1)
  assert.equal(ug.columns[0][0], 0x52)
  assert.equal(ug.columns[0][11], 0x54)
  assert.equal(ug.columns[0][12], 0x54)

  // Cloud override masks floor bits to d3 (row 11 only) with cloud terrain $88 and cloud bricks $88.
  const cloud = parseArea(Uint8Array.of(0x05, 0x20, 0xfd), decodeAreaHeader(0x00, 0xc1), AreaType.Ground, 0, 1)
  assert.equal(cloud.columns[0][5], 0x88)
  assert.equal(cloud.columns[0][11], 0x88)
  assert.equal(cloud.columns[0][12], 0x00)

  // Two interleaved parsers keep independent staircaseControl state.
  const stairStream = Uint8Array.of(0x0f, 0x33, 0xfd)
  const pA = createAreaColumnParser(stairStream, decodeAreaHeader(0x50, 0x01), AreaType.Ground, 0)
  const pB = createAreaColumnParser(stairStream, decodeAreaHeader(0x50, 0x01), AreaType.Ground, 0)
  pA.parseColumn(); pA.incrementColumn()
  assert.equal(pA.metatileBuffer[10], 0x61)
  assert.equal(pA.metatileBuffer[9], 0x00)
  pB.parseColumn(); pB.incrementColumn()
  assert.equal(pB.metatileBuffer[10], 0x61)
  assert.equal(pB.metatileBuffer[9], 0x00)
  pA.parseColumn(); pA.incrementColumn()
  assert.equal(pA.metatileBuffer[9], 0x61)
})

test('metatileResolver classifies block-buffer bounds, climbable non-solids, coins, and enemy blockers', () => {
  assert.equal(toBlockBufferMetatile(0x0f), 0x00)
  assert.equal(toBlockBufferMetatile(0x10), 0x10)
  assert.equal(toBlockBufferMetatile(0x47), 0x00) // castle wall brick is decorative
  assert.equal(toBlockBufferMetatile(0x51), 0x51)
  assert.equal(toBlockBufferMetatile(0x87), 0x00)
  assert.equal(toBlockBufferMetatile(0x88), 0x88)
  assert.equal(toBlockBufferMetatile(0xc0), 0xc0)

  assert.equal(isSolidMetatileByte(0x24), false)
  assert.equal(isSolidMetatileByte(0x25), false)
  assert.equal(isSolidMetatileByte(0x26), false)
  assert.equal(isSolidMetatileByte(0x54), true)

  assert.equal(isCoinMetatile(0xc2), true)
  assert.equal(isCoinMetatile(0xc3), true)
  assert.equal(isCoinMetatile(0xc0), false)

  assert.equal(blocksEnemy(undefined), false)
  assert.equal(blocksEnemy(0x00), false)
  assert.equal(blocksEnemy(0x26), false)
  assert.equal(blocksEnemy(0xc2), false)
  assert.equal(blocksEnemy(0x5f), false)
  assert.equal(blocksEnemy(0x60), false)
  assert.equal(blocksEnemy(0x54), true)
})

test('backgroundRenderer checks opaque pixels with X wrapping and renders non-transparent metatile overlays', () => {
  const nt = new Nametable(32, 30)
  nt.setTile(0, 0, 0x124) // blank space tile
  nt.setTile(31, 1, 0x153) // solid question block tile
  assert.equal(isBackgroundPixelOpaque(nt, 0, 0), false)
  assert.equal(isBackgroundPixelOpaque(nt, 0, -1), false)
  assert.equal(isBackgroundPixelOpaque(nt, 0, 240), false)
  assert.equal(isBackgroundPixelOpaque(nt, -8, 8), isBackgroundPixelOpaque(nt, 31 * 8, 8))

  const drawn: Array<{ x: number; y: number; fillStyle: string }> = []
  const ctx = {
    fillStyle: '',
    fillRect(x: number, y: number) { drawn.push({ x, y, fillStyle: this.fillStyle }) },
  } as unknown as CanvasRenderingContext2D
  const { tiles, paletteIndex } = resolveMetatileByte(0xc0)
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  renderMetatileSprite(ctx, 16, 32, tiles, palettes, paletteIndex)
  assert.ok(drawn.length > 0 && drawn.length <= 256)
  assert.ok(drawn.every(p => p.x >= 16 && p.x < 32 && p.y >= 32 && p.y < 48))
})

test('statusBarRenderer formats life cards (including >=10 lives, TIME UP, GAME OVER, 2P) and world select', () => {
  const nt = new Nametable()
  renderLifeScreen(nt, 3, false, 1, 5)
  assert.equal(nt.getTile(17, 10) & 0xff, 6) // world 6
  assert.equal(nt.getTile(19, 10) & 0xff, 2) // level 2
  assert.equal(nt.getTile(18, 14) & 0xff, 3) // 3 lives

  renderLifeScreen(nt, 14, false, 0, 0)
  assert.equal(nt.getTile(17, 14) & 0xff, 0x9f) // crown icon for 10-19 lives
  assert.equal(nt.getTile(18, 14) & 0xff, 4)

  renderLifeScreen(nt, 2, true, 0, 0, 'LUIGI')
  assert.equal(nt.getTile(13, 14) & 0xff, 0x15) // 'L' of LUIGI
  assert.equal(nt.getTile(12, 16) & 0xff, 0x1d) // 'T' of TIME UP

  renderLifeScreen(nt, 0, false, 0, 0)
  assert.equal(nt.getTile(11, 16) & 0xff, 0x10) // 'G' of GAME OVER
  assert.equal(nt.getTile(9, 18) & 0xff, 0x19) // 'P' of PRESS ENTER

  renderWorldSelect(nt, 6)
  assert.equal(nt.getTile(19, 13) & 0xff, 7) // WORLD 7
})

test('resolveAreaPalettes covers Water, Underground, and Mushroom + BackgroundColorCtrl combinations', () => {
  const water = resolveAreaPalettes(AreaType.Water, 0, 0)
  assert.deepEqual(water.palettes.bg[0], [0x22, 0x15, 0x12, 0x25])
  const ug = resolveAreaPalettes(AreaType.Underground, 0, 0)
  assert.deepEqual(ug.palettes.bg[0], [0x0f, 0x29, 0x1a, 0x09])
  // Mushroom style (Task 11) overrides BG0 after GetBackgroundColor (Task 10), keeping backdrop from BackgroundColors.
  const nightMushroom = resolveAreaPalettes(AreaType.Ground, 4, 1)
  assert.deepEqual(nightMushroom.palettes.bg[0], [0x0f, 0x27, 0x16, 0x0f])
})

test('areaParser handles bridges, water holes, question block rows, pulley/endless ropes, water/exit pipes, and flag balls', () => {
  const bare = decodeAreaHeader(0x50, 0x00)
  // Row-12 objects: pulley rope (id=1, len=2 -> 3 cols), bridge high/mid/low (ids 2/3/4), holeWater (id=5), QBlock rows (ids 6/7).
  const row12 = parseArea(
    Uint8Array.of(0x0c, 0x12, 0x3c, 0x20, 0x4c, 0x30, 0x5c, 0x40, 0x6c, 0x50, 0x7c, 0x60, 0x8c, 0x70, 0xfd),
    bare, AreaType.Ground, 0, 10,
  )
  assert.deepEqual([row12.columns[0][0], row12.columns[1][0], row12.columns[2][0]], [0x42, 0x41, 0x43])
  assert.deepEqual([row12.columns[3][6], row12.columns[3][7]], [0x0b, 0x63])
  assert.deepEqual([row12.columns[4][7], row12.columns[4][8]], [0x0b, 0x63])
  assert.deepEqual([row12.columns[5][9], row12.columns[5][10]], [0x0b, 0x63])
  assert.deepEqual([row12.columns[6][10], row12.columns[6][11], row12.columns[6][12]], [0x86, 0x87, 0x87])
  assert.equal(row12.columns[7][3], 0xc0)
  assert.equal(row12.columns[8][7], 0xc0)

  // Row-15 & small objects: endlessRope (0x0f,0x00), exitPipe (0x2f,0x46 -> 4 cols), flagBallsResidual (0x7f,0x52), waterPipe (0x94,0x09).
  const specials = parseArea(
    Uint8Array.of(0x0f, 0x00, 0x2f, 0x46, 0x75, 0x09, 0x9f, 0x52, 0xfd),
    bare, AreaType.Ground, 0, 11,
  )
  assert.equal(specials.columns[0][0], 0x40)
  assert.equal(specials.columns[0][12], 0x40)
  assert.equal(specials.columns[2][5], 0x1c) // exitPipe mouth top
  assert.equal(specials.columns[2][6], 0x1f) // exitPipe mouth bottom
  assert.equal(specials.columns[4][0], 0x14) // exitPipe vertical shaft
  assert.deepEqual([specials.columns[7][5], specials.columns[7][6]], [0x6b, 0x6c]) // waterPipe
  assert.equal(specials.columns[9][2], 0x6d) // flagBallsResidual
  assert.equal(specials.columns[9][4], 0x6d)
})

test('renderFlattenedGoomba and renderMarioSprite honor OAM row masks, flipping, and background occlusion', () => {
  const palettes = resolvePalettes(GroundPaletteData, 0x22)
  const drawn: Array<{ x: number; y: number }> = []
  const canvas = {
    fillStyle: '',
    fillRect(x: number, y: number) { drawn.push({ x, y }) },
  }

  // Flattened Goomba only draws when bit 2 (row 2) of oamRows is admitted.
  renderFlattenedGoomba(canvas, 40, 100, palettes, 0b011)
  assert.equal(drawn.length, 0)
  renderFlattenedGoomba(canvas, 40, 100, palettes, 0b100)
  assert.ok(drawn.length > 0)
  assert.ok(drawn.every(p => p.x >= 40 && p.x < 56 && p.y >= 100 && p.y < 108))

  // renderMarioSprite respects rows bitmask and occlusion predicate.
  drawn.length = 0
  renderMarioSprite(canvas, 20, 60, palettes, MarioPoses.standing, true, 0, false, (x) => x < 28, 1)
  assert.ok(drawn.length > 0)
  assert.ok(drawn.every(p => p.x >= 28 && p.x < 36 && p.y >= 60 && p.y < 68))
})
