import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAreaColumnParser } from '../../src/areaParser'
import { registerAreaData, resolveAreaData } from '../../src/areaPointer'
import { BlockBuffer, STRUCK_BLOCK_METATILE } from '../../src/blockBuffer'
import { Sfx_Blast, Sfx_BrickShatter, Sfx_CoinGrab, Sfx_EnemySmack, Sfx_Flagpole, Sfx_TimerTick } from '../../src/constants/bitmasks'
import { EndOfLevelMusic, GroundMusic, Silence } from '../../src/constants/bitmasks'
import { A_Button, B_Button, Left_Dir, Right_Dir, Start_Button } from '../../src/constants/gameConstants'
import { FlyCheepCheepFrenzy, Goomba } from '../../src/constants/enemyIds'
import { NTSC_FRAME_RATE } from '../../src/constants/gameTimers'
import { EnemySystem } from '../../src/enemies'
import { Flagpole } from '../../src/flagpole'
import { resolveMetatileByte } from '../../src/metatileResolver'
import { MarioPlayer, PlayerState } from '../../src/player'
import { composeFlagpoleTiles } from '../../src/spriteRenderer'
import { GameAudio } from '../../src/gameAudio'
import { WorldOneGame } from '../../src/worldOneGame'
import { stagedStandingRetry, recordAudioSources, setupWorldOneFlagpole, streamedCastleFlagFixture, primeRaisedCastleFlag } from './helpers'

test('World 1-1 publishes the pole column when its actual area object is parsed', () => {
  const area = resolveAreaData(0, 0)
  const parser = createAreaColumnParser(area.objectData, area.header, area.areaType, 0)
  for (let column = 0; column < 198; column++) {
    parser.parseColumn()
    parser.incrementColumn()
  }
  assert.equal(parser.flagpoleColumn, undefined)
  parser.parseColumn()
  assert.equal(parser.flagpoleColumn, 198)
  assert.deepEqual([...parser.metatileBuffer.slice(0, 11)], [
    0x24, 0x25, 0x25, 0x25, 0x25, 0x25, 0x25, 0x25, 0x25, 0x25, 0x61,
  ])
})

test('either side probe can grab the pole only within the four-pixel contact window', () => {
  const blocks = new BlockBuffer()
  const column = new Uint8Array(13)
  for (const tile of [0x24, 0x25, 0x26]) {
    column[6] = tile
    blocks.writeColumn(4, column)
    for (const start of [48, 64]) {
      for (const offset of [5, 6, 9, 10]) {
        const player = new MarioPlayer(start + offset, 0x70)
        player.step(blocks)
        assert.equal(player.flagpoleContact, tile !== 0x26 && offset >= 6 && offset <= 9 ? 4 : undefined)
      }
    }
  }
})

test('flagpole scoring uses the logical contact height, including exact band boundaries', () => {
  for (const [height, points] of [
    [0x17, 5000], [0x21, 5000], [0x22, 2000], [0x4f, 2000], [0x50, 800],
    [0x67, 800], [0x68, 400], [0x8f, 400], [0x90, 100],
  ]) {
    const pole = new Flagpole(3168)
    pole.grab(height)
    pole.step(height)
    assert.equal(pole.score, 0)
    pole.step(0xa2)
    assert.equal(pole.phase, 'finished')
    assert.equal(pole.score, points)
  }
})

test('the flagpole stages three flag entries and adds its score pair after contact', () => {
  const game = setupWorldOneFlagpole()
  const { attempt } = game
  const { flagpole } = attempt
  assert.ok(flagpole)
  const waiting = attempt['nextFlagpoleSprite']
  assert.ok(waiting)
  assert.equal(composeFlagpoleTiles(waiting).length, 3)
  assert.equal(composeFlagpoleTiles({ ...waiting, x: 0 }).length, 0)
  assert.equal(composeFlagpoleTiles({ ...waiting, x: 239 }).length, 3)
  assert.equal(composeFlagpoleTiles({ ...waiting, x: 240 }).length, 0)

  assert.equal(game.step()?.eventMusic, Silence)
  assert.equal(attempt.flagpoleSprite, waiting)
  assert.equal(game.step()?.squareOne, Sfx_Flagpole)
  const sliding = attempt.flagpoleSprite
  assert.ok(sliding)
  const nextBank = new Map([[0x28, 0x70], [0x70, 0xa8], [0xa8, 0x28]])
  assert.deepEqual([sliding.oamOffset, sliding.y, sliding.score?.y, composeFlagpoleTiles(sliding).length],
    [nextBank.get(waiting.oamOffset), 49, 174, 5])
})

test('losing the flag during a slide skips one player pass and continues without a flag award', () => {
  const game = setupWorldOneFlagpole()
  const { attempt } = game
  const { flagpole, player, blockObjects } = attempt
  assert.ok(flagpole)
  assert.equal(game.step()?.eventMusic, Silence)
  assert.equal(flagpole.phase, 'sliding')
  const lastFlag = attempt['nextFlagpoleSprite']
  assert.ok(lastFlag)
  assert.equal(blockObjects.tryHit(195, 5, 0xc1), 'bumped')
  assert.ok(blockObjects.powerUp['item'])
  blockObjects.powerUp['item'].state = 6
  const position = [player.x, player.y]
  const playerFrame = player['frame']
  const score = game.score
  assert.notEqual(game.step()?.squareOne, Sfx_Flagpole)
  assert.equal(attempt.flagpoleSprite, lastFlag)
  assert.deepEqual([player.x, player.y], position)
  assert.equal(player['frame'], playerFrame)
  assert.equal(flagpole.phase, 'finished')
  assert.equal(flagpole.score, 0)

  game.step()
  assert.equal(attempt.flagpoleSprite, undefined)
  assert.ok(attempt.powerUpSprite)
  assert.equal(player['frame'], playerFrame + 1)
  assert.equal(game.score, score)
})

test('grabbing the streamed pole silences music before the slide cue and preserves the flag award', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio({
    [GroundMusic]: {
      headerOrder: Uint8Array.of(0, 0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
      data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(24),
      frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
    },
  })
  await audio.activate()
  const game = setupWorldOneFlagpole()
  const { attempt } = game
  const { player, flagpole: pole } = attempt
  assert.ok(pole)
  assert.deepEqual([pole.x, pole.flagY, pole.phase], [3168, 48, 'waiting'])
  const stepWithAudio = (buttons = 0) => {
    const cue = game.step(buttons, audio.eventMusicActive)
    audio.step(cue, game.attempt, game.paused)
    return cue
  }
  audio.step(undefined, game.attempt)

  const preContactX = attempt.spriteX
  const contact = stepWithAudio()
  assert.equal(contact?.eventMusic, Silence)
  assert.equal(contact?.squareOne, undefined)
  assert.equal(sounds.length, 1)
  assert.equal(sounds[0].stoppedAt, undefined)
  const camera = game.attempt.scrollX
  assert.deepEqual([player.x, player.y, player.state, player.facingLeft], [3161, 104, PlayerState.Climbing, false])
  assert.deepEqual([pole.phase, pole.flagY, pole.scoreY, game.score], ['sliding', 49, 174, 0])
  assert.deepEqual([attempt.flagpoleSprite?.x, attempt.flagpoleSprite?.y, attempt.flagpoleSprite?.score],
    [3160 - camera, 48, undefined])
  assert.equal(attempt.playerSprite.x, preContactX)

  const slide = stepWithAudio(Left_Dir | A_Button | B_Button)
  assert.equal(slide?.squareOne, Sfx_Flagpole)
  assert.equal(slide?.eventMusic, undefined)
  assert.deepEqual([player.y, pole.flagY, pole.scoreY], [105, 51, 172])
  assert.deepEqual([attempt.flagpoleSprite?.x, attempt.flagpoleSprite?.y, attempt.flagpoleSprite?.score],
    [3160 - camera, 49, { index: 3, y: 174 }])
  assert.deepEqual([attempt.playerSprite.x, attempt.playerSprite.y, attempt.playerSprite.artwork.pose],
    [3161 - camera, 104, 'climb1'])
  assert.equal(Math.round(sounds[0].stoppedAt! * NTSC_FRAME_RATE), 3)
  assert.equal(sounds.length, 1)
  assert.equal(stepWithAudio(Right_Dir), undefined)
  assert.equal(attempt.playerSprite.y, 105)
  assert.deepEqual(sounds.map(sound => Math.round(sound.startedAt! * NTSC_FRAME_RATE)), [1, 4])
  for (let tick = 3; tick <= 5; tick++) assert.equal(game.step(Right_Dir)?.squareOne, undefined)
  assert.deepEqual([player.y, player.pose], [113, 'climb2'])
  for (let tick = 6; tick <= 61; tick++) assert.equal(game.step(Right_Dir | A_Button)?.squareOne, undefined)
  assert.deepEqual([player.x, player.y, player.pose, game.attempt.scrollX], [3161, 159, 'climb1', camera])
  assert.deepEqual([pole.phase, pole.flagY, pole.scoreY, game.score], ['sliding', 171, 52, 0])

  assert.equal(game.step()?.squareOne, undefined)
  assert.equal(pole.phase, 'finished')
  assert.deepEqual([game.score, game.hudScore, attempt.flagpoleSprite?.score?.y], [400, 0, 52])
  const lastSlide = [attempt.spriteX, player.y, player.pose]
  assert.equal(game.step(Right_Dir)?.squareOne, undefined)
  assert.equal(game.hudScore, 400)
  assert.deepEqual([attempt.playerSprite.x, attempt.playerSprite.y, attempt.playerSprite.artwork.pose], lastSlide)
  for (let tick = 1; tick < 40; tick++) assert.equal(game.step(Right_Dir)?.squareOne, undefined)
})

test('a detached flagpole slide pauses the flag and score until Mario reattaches', () => {
  const game = setupWorldOneFlagpole()
  const { player, flagpole } = game.attempt
  assert.ok(flagpole)
  game.step()
  assert.equal(game.step()?.squareOne, Sfx_Flagpole)
  const { flagY, scoreY } = flagpole

  Object.assign(player, { x: 3120, state: PlayerState.Falling, ySpeed: 0, yMoveForce: 0 })
  assert.equal(game.step(), undefined)
  assert.deepEqual([flagpole.phase, flagpole.flagY, flagpole.scoreY, game.score], ['sliding', flagY, scoreY, 0])

  flagpole.flagY = 0xaa
  assert.equal(game.step(), undefined)
  assert.deepEqual([flagpole.phase, flagpole.flagY, flagpole.scoreY, game.score], ['sliding', 0xaa, scoreY, 0])

  Object.assign(player, { x: 3158, y: 104, ySpeed: 0, yMoveForce: 0, yPositionFraction: 0 })
  assert.equal(game.step(), undefined)
  assert.deepEqual([player.x, player.state, flagpole.phase, flagpole.flagY, flagpole.scoreY, game.score],
    [3161, PlayerState.Climbing, 'finished', 0xaa, scoreY, 400])
})

test('a settled block claims empty buffer 1 before the flagpole score is queued', () => {
  const game = setupWorldOneFlagpole()
  const { attempt } = game
  const { flagpole, blockObjects, world } = attempt
  assert.ok(flagpole)
  game.step()
  for (let tick = 0; tick < 8; tick++) game.step()

  const column = 193
  const row = 7
  const blocks = attempt['parser'].blockBuffer
  blocks.setMetatile(column, row, 0x51)
  assert.equal(blockObjects.tryHit(column, row, 0x51), 'bumped')
  for (let tick = 0; tick < 20 && !blockObjects['active']?.settled; tick++) game.step()
  assert.equal(blockObjects['active']?.settled, true)
  assert.equal(blocks.getMetatile(column, row), STRUCK_BLOCK_METATILE)

  flagpole.flagY = 0xaa
  game.step()
  const tile = () => world.getTile((column * 2) & 63, (row + 2) * 2)
  assert.deepEqual([flagpole.phase, game.score, game.hudScore, blocks.getMetatile(column, row), tile()],
    ['finished', 400, 0, 0x51, 0x124])

  game.step()
  assert.deepEqual([game.hudScore, tile()], [400, resolveMetatileByte(0x51).tiles[0]])
})

test('brick debris changes artwork on the first castle-walk pass, not on slide completion', () => {
  const game = setupWorldOneFlagpole()
  const { flagpole, blockObjects } = game.attempt
  assert.ok(flagpole)
  game.step()
  for (let tick = 0; tick < 64 && flagpole.flagY < 0xaa; tick++) game.step()
  assert.equal(flagpole.phase, 'sliding')
  assert.ok(flagpole.flagY >= 0xaa)
  assert.equal(blockObjects.tryHit(193, 7, 0x51, true), 'shattered')

  game.step()
  assert.equal(flagpole.phase, 'finished')
  assert.deepEqual(blockObjects.chunks, [])
  game.step()
  assert.deepEqual(blockObjects.chunks.map(chunk => chunk.endOfLevel), [false, false, false, false])
  assert.deepEqual(blockObjects.chunks.map(chunk => chunk.y), [138, 138, 148, 148])
  game.step()
  assert.deepEqual(blockObjects.chunks.map(chunk => chunk.endOfLevel), [true, true, true, true])
  assert.deepEqual(blockObjects.chunks.map(chunk => chunk.y), [132, 132, 144, 144])
})

test('the real castle draws its doorway and puts a collision brick immediately to its right', () => {
  const area = resolveAreaData(0, 0)
  const parser = createAreaColumnParser(area.objectData, area.header, area.areaType, 0)
  for (let column = 0; column <= 206; column++) {
    parser.parseColumn()
    if (column === 203) assert.equal(parser.castleFlagColumn, undefined)
    if (column === 204) {
      assert.equal(parser.castleFlagColumn, 204)
      assert.deepEqual([...parser.metatileBuffer.slice(6, 11)], [0x45, 0x47, 0x49, 0x4a, 0x4b])
    }
    parser.incrementColumn()
  }
  assert.deepEqual([204, 205, 206].map(column => parser.blockBuffer.getMetatile(column, 10)), [0, 0x52, 0])
})

test('the castle walk starts level-clear music on the first tick after releasing the camera', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio(undefined, {
    [EndOfLevelMusic]: {
      headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
      data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(128),
      frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
    },
  })
  await audio.activate()
  const game = setupWorldOneFlagpole()
  const timeAtPole = game.time
  const attempt = game.attempt
  const { player } = attempt
  let audioTick = 0
  const step = () => {
    const cue = game.step(Left_Dir | A_Button | B_Button, audio.eventMusicActive)
    audio.step(cue, attempt, game.paused)
    audioTick++
    return cue
  }
  const advance = (ticks: number, eventMusic?: typeof EndOfLevelMusic) => {
    // These keys must not override the end-level routine's forced Right input.
    for (let i = 0; i < ticks; i++) {
      assert.equal(step()?.eventMusic, i === ticks - 1 ? eventMusic : undefined)
    }
  }
  assert.equal(step()?.eventMusic, Silence)
  advance(62)
  const camera = attempt.scrollX
  advance(1)
  assert.deepEqual([player.x, player.y, player.facingLeft, player.state], [3175, 159, true, PlayerState.Climbing])
  advance(23)
  assert.deepEqual([player.x, player.state, attempt.scrollX], [3175, PlayerState.Climbing, camera])
  advance(1)
  assert.deepEqual([player.x, player.state, attempt.scrollX], [3179, PlayerState.Falling, camera])

  advance(23, EndOfLevelMusic)
  assert.deepEqual([player.y, attempt.scrollX], [0xae, camera])
  assert.equal(audio.eventMusicActive, false)
  const releaseTick = audioTick
  const notesAtRelease = sounds.length
  advance(1)
  assert.equal(attempt.scrollX, camera + 1)
  assert.equal(audio.eventMusicActive, true)
  assert.deepEqual(sounds.slice(notesAtRelease).map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), [releaseTick + 1])

  advance(52)
  assert.equal(attempt.castleEntered, false)
  advance(1)
  assert.deepEqual([player.x, player.rightBlocked, attempt.castleEntered, game.score], [3267, true, true, 400])
  assert.equal(game.time, timeAtPole)
  assert.equal(audio.eventMusicActive, true)
  const castleCamera = attempt.scrollX
  advance(30)
  assert.deepEqual([player.x, player.y, attempt.scrollX], [3266, 176, castleCamera])
})

test('the castle doorway clears the Star palette only on blocked walk ticks', () => {
  const game = new WorldOneGame(resolveAreaData(0, 0))
  for (let tick = 0; tick < 3; tick++) game.step()
  setupWorldOneFlagpole(0, game)
  const { attempt } = game
  const { player } = attempt
  player.startStarInvincibility()
  for (let tick = 0; tick < 164; tick++) game.step()
  assert.deepEqual([player.x, attempt.castleEntered, attempt.playerPalette, attempt['queuedStarPalette']],
    [3266, false, 1, 1])

  game.step()
  assert.deepEqual([player.x, attempt.castleEntered, attempt.playerBehindBackground, attempt.playerPalette],
    [3267, true, true, 0])
  assert.equal(player.isStarInvincible, true)
  assert.equal(attempt['queuedStarPalette'], 2)

  const time = game.time
  assert.ok(time !== undefined)
  game.step(Left_Dir | A_Button | B_Button)
  assert.deepEqual([player.x, player.rightBlocked, player.sideCollisionTimer, attempt.playerPalette, game.time],
    [3266, true, 0x10, 0, time - 1])
  game.step(Left_Dir | A_Button | B_Button)
  assert.deepEqual([player.x, player.rightBlocked, player.sideCollisionTimer, attempt.playerPalette, game.time],
    [3266, false, 0x0f, 2, time - 2])
  assert.equal(attempt.playerBehindBackground, true)
  assert.equal(player.isStarInvincible, true)
})

test('the real castle awards 50 points per time unit and plays timer ticks with their HUD uploads', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const game = setupWorldOneFlagpole(8)
  const { attempt } = game
  for (let tick = 0; tick < 164; tick++) assert.equal(game.step()?.squareTwo, undefined)
  assert.deepEqual([game.time, game.score, attempt.castleFlagTask], [306, 400, 'waiting'])
  assert.equal(game.step()?.squareTwo, undefined)
  assert.deepEqual([game.time, game.score, attempt.castleFlagTask, attempt.fireworksRemaining, attempt.fireworksPattern],
    [306, 400, 'awardTime', 6, 0])
  const cadence = [false, false, true, true, true, true, false, false]
  const playbackTicks = []
  for (let tick = 0; tick < 306; tick++) {
    const cues = game.step()
    audio.step(cues)
    const queuesSound = cadence[tick % cadence.length]
    assert.equal(cues?.squareTwo, queuesSound ? Sfx_TimerTick : undefined)
    if (queuesSound) playbackTicks.push(tick + 2)
    if (tick > 0 && cadence[(tick - 1) % cadence.length]) {
      assert.deepEqual([game.hudTime, game.hudScore], [306 - tick, 400 + 50 * tick])
    }
    assert.equal(cues?.eventMusic, undefined)
    assert.deepEqual([game.time, game.score], [305 - tick, 450 + 50 * tick])
  }
  assert.deepEqual([game.time, game.score, attempt.castleFlagTask], [0, 15700, 'awardTime'])
  const next = game.step()
  audio.step(next)
  assert.equal(next?.squareTwo, undefined)
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), playbackTicks)
  assert.equal(attempt.castleFlagTask, 'raiseFlag')
  for (let tick = 0; tick < 30; tick++) assert.equal(game.step()?.squareTwo, undefined)
  assert.deepEqual([game.time, game.score, attempt.castleFlagTask, attempt.fireworksRemaining, game.lives],
    [0, 15700, 'raiseFlag', 6, 3])
})

test('staged castle timer ticks use the initialized phase without changing awards or uploads', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const game = setupWorldOneFlagpole(0, stagedStandingRetry())
  const { attempt } = game
  for (let tick = 0; tick < 165; tick++) game.step()
  assert.deepEqual([game['frameCounter'], game.time, game.score, attempt.castleFlagTask], [115, 314, 400, 'awardTime'])

  const playbackTicks = []
  for (let tick = 1; tick <= 314; tick++) {
    if (tick === 2) attempt.blockObjects.clearMetatile(196, 0)
    const cues = game.step()
    audio.step(cues)
    const hasCue = (tick - 1) % 8 < 4
    assert.equal(cues?.squareTwo, hasCue ? Sfx_TimerTick : undefined, `conversion tick ${tick}`)
    if (hasCue) playbackTicks.push(tick + 1)
    assert.deepEqual([game.time, game.score], [314 - tick, 400 + 50 * tick])
    const uploaded = tick === 2 ? 0 : tick - 1
    assert.deepEqual([game.hudTime, game.hudScore], [314 - uploaded, 400 + 50 * uploaded])
  }
  const final = game.step()
  audio.step(final)
  assert.equal(final?.squareTwo, undefined)
  assert.deepEqual([game.hudTime, game.hudScore, attempt.castleFlagTask], [0, 16100, 'raiseFlag'])
  assert.deepEqual(sounds.map(note => Math.round(note.startedAt! * NTSC_FRAME_RATE)), playbackTicks)
})

test('fireworks selection uses the original ones digit, and a zero-time entrance awards nothing', () => {
  for (const [wait, time, fireworks, pattern] of [
    [3, 311, 1, 5], [1, 313, 3, 3], [0, 314, 0, 0], [314, 0, 0, 0],
  ]) {
    const game = setupWorldOneFlagpole(wait)
    for (let tick = 0; tick < 165; tick++) game.step()
    const { attempt } = game
    assert.deepEqual([game.time, attempt.castleFlagTask, attempt.fireworksRemaining, attempt.fireworksPattern],
      [time, 'awardTime', fireworks, pattern])
    if (time === 0) {
      game.step()
      assert.deepEqual([game.time, game.score, attempt.castleFlagTask, attempt.player.isDying],
        [0, 400, 'raiseFlag', false])
    }
  }
})

test('castle flag parsing reserves the first free enemy bank before loading an enemy', () => {
  for (const occupied of [0, 2, 5]) {
    const area = resolveAreaData(0, 0)
    const blocks = new BlockBuffer()
    const enemies = new EnemySystem(Uint8Array.of(0x6b, 0x80 | Goomba, 0xff), blocks)
    for (let slot = 0; slot < occupied; slot++) {
      assert.equal(enemies.spawnPiranhaPlant({ x: 200 + slot * 16, y: 160 }), true)
    }
    const reserved: number[] = []
    const parser = createAreaColumnParser(area.objectData, area.header, area.areaType, 0, 0, {
      onCastleFlagParsed: () => reserved.push(enemies.reserveCastleFlagSlot()),
    })
    for (let column = 0; column <= 204; column++) {
      parser.parseColumn()
      parser.incrementColumn()
    }
    assert.deepEqual(reserved, [occupied])
    enemies.step(97, 0)
    if (occupied < 5) {
      const goomba = enemies['slots'][occupied + 1]
      assert.ok(goomba && 'id' in goomba && goomba.id === Goomba)
    }
  }
})

test('a parsed castle flag catches a shot only at its old unmasked box', () => {
  for (const masked of [false, true]) {
    const game = streamedCastleFlagFixture(false, Uint8Array.of(0x08, 0x80 | Goomba, 0xff))
    const { attempt, attempt: { enemies, player } } = game
    enemies.step(1, 0)
    enemies.step(66, 0)
    const box = enemies['savedFireballBoxes'][0]
    assert.ok(box && box.left > 0 && box.left < 248)
    enemies['eraseSlot'](0)
    if (masked) {
      enemies['areaFrenzy'] = FlyCheepCheepFrenzy
      enemies['frenzyTimer'] = 1
      enemies['spawnFrenzyFallback'](0, 66 + 255)
      enemies['areaFrenzy'] = undefined
    }
    attempt['columnStream'].step(32, false)
    game.step()
    game.step()
    const flag = attempt.castleFlagSprite
    assert.ok(flag && enemies.castleFlagSlot === 0)
    const camera = attempt.scrollX
    enemies.recordPowerUpRelativeX(0x66)
    assert.equal(enemies.hitByFireball(flag.x, flag.y, camera, player.x), false)
    assert.equal(enemies.hitByFireball(camera + box.left, box.top, camera, player.x), !masked)
    assert.equal(enemies.lastEnemyRelativeX, masked ? 0x66 : (flag.x - camera) & 0xff)
    assert.equal(enemies.castleFlagSlot, 0)
    assert.deepEqual(attempt.castleFlagSprite, flag)
    assert.notEqual(game.step()?.squareOne, Sfx_EnemySmack)
    assert.equal(attempt.castleFlagTask, 'raiseFlag')
    assert.equal(attempt.castleFlagSprite?.y, flag.y - 1)
    assert.deepEqual(enemies.scorePopups, [])
    assert.equal(game.score, 0)
  }
})

test('a displaced castle flag stops new fireworks but an active burst still pays out', () => {
  const game = streamedCastleFlagFixture(true)
  const { attempt } = game
  const { enemies, blockObjects } = attempt
  attempt['columnStream'].step(32, false)
  game.step()
  game.step()
  const outgoing = attempt['nextCastleFlagSprite']
  assert.ok(outgoing)
  assert.equal(enemies.castleFlagSlot, 5)
  assert.equal(blockObjects.tryHit(20, 5, 0xc1), 'bumped')
  assert.ok(blockObjects.powerUp['item'])
  blockObjects.powerUp['item'].state = 6
  assert.equal(enemies.castleFlagSlot, undefined)

  game.step()
  assert.equal(attempt.uploadedCastleFlagSprite, outgoing)
  assert.equal(attempt.castleFlagSprite, undefined)
  game.step()
  assert.equal(attempt.uploadedCastleFlagSprite, undefined)
  assert.ok(attempt.powerUpSprite)

  enemies.clearPiranhaPlants()
  const slot = enemies.reserveFireworkSlot()
  assert.ok(slot !== undefined)
  attempt.castleFlagTask = 'flagRaised'
  attempt.fireworksRemaining = 1
  attempt['fireworks'].set(slot, { x: 384, y: 100, frame: 2, timer: 1 })
  const score = game.score
  assert.equal(game.step()?.squareTwo, Sfx_Blast)
  game.step()
  assert.equal(game.score, score + 500)
  assert.deepEqual(attempt.fireworkSprites, [])
  assert.equal(attempt.fireworksRemaining, 1)
  assert.equal(attempt.castleFlagTask, 'flagRaised')
})

test('the castle flag rises one pixel per tick only after the bonus and stops below the threshold', () => {
  const game = setupWorldOneFlagpole(308)
  const { attempt } = game
  for (let tick = 0; tick < 171; tick++) game.step()
  assert.deepEqual([game.time, game.score, attempt.castleFlagTask, attempt.castleFlagSprite],
    [0, 700, 'awardTime', undefined])

  game.step()
  assert.equal(attempt.castleFlagSprite, undefined)
  game.step()
  assert.deepEqual(attempt.castleFlagSprite, { x: 3264, y: 0x8f })
  assert.equal(attempt.uploadedCastleFlagSprite, undefined)
  for (let tick = 0; tick < 29; tick++) game.step()
  assert.deepEqual(attempt.castleFlagSprite, { x: 3264, y: 0x72 })
  assert.deepEqual(attempt.uploadedCastleFlagSprite, { x: 3264 - attempt.backgroundScrollX, y: 0x73, oamOffset: 0xd0 })
  game.step()
  assert.deepEqual([attempt.castleFlagTask, attempt.castleFlagSprite?.y], ['raiseFlag', 0x71])
  assert.equal(attempt.uploadedCastleFlagSprite?.y, 0x72)
  game.step()
  assert.equal(attempt.castleFlagTask, 'flagRaised')
  assert.deepEqual([attempt.uploadedCastleFlagSprite?.y, attempt.fireworksRemaining], [0x71, 5])
  for (let tick = 0; tick < 23; tick++) game.step()
  assert.deepEqual([attempt.castleFlagSprite?.y, attempt.fireworksRemaining, game.score], [0x71, 5, 700])
})

test('fireworks wait when all six enemy banks are occupied and release their bank on award before DMA', () => {
  const game = setupWorldOneFlagpole(308)
  const { attempt } = game
  const { enemies } = attempt
  for (let tick = 0; tick < 203; tick++) game.step()
  for (let slot = 1; slot < 5; slot++) assert.equal(enemies.spawnPiranhaPlant({ x: 3300 + slot * 16, y: 160 }), true)
  const { powerUp } = attempt.blockObjects
  powerUp.spawn(attempt.scrollX + 40, 160, 'flower')

  game.step()
  assert.equal(powerUp.occupied, true)
  assert.deepEqual([attempt.fireworksRemaining, attempt.fireworkSprites], [6, []])
  powerUp.displace()
  enemies.clearPiranhaPlants()
  game.step()
  assert.deepEqual([...attempt['fireworks'].keys()], [1])
  assert.deepEqual([attempt.fireworksRemaining, attempt.uploadedFireworkSprites], [5, []])
  game.step()
  assert.deepEqual(attempt.uploadedFireworkSprites, [])
  const [staged] = attempt['nextFireworkSprites']
  assert.ok(staged)
  const basePairs = new Map([[0x30, 0x48], [0x88, 0xa0], [0xd0, 0xe8]])
  assert.equal(staged.oamOffset, basePairs.get(attempt['nextCastleFlagSprite']!.oamOffset))
  game.step()
  assert.equal(attempt.uploadedFireworkSprites[0], staged)

  for (let age = 3; age <= 23; age++) game.step()
  assert.equal(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual([attempt.fireworkSprites, attempt.uploadedFireworkSprites[0]?.frame, game.score, game.hudScore],
    [[], 2, 1200, 700])
  assert.equal(enemies['slots'][1], undefined)
  game.step()
  assert.deepEqual(attempt.uploadedFireworkSprites, [])
  assert.equal(game.hudScore, 1200)
})

test('the stream terminator lets a firework initialize in slot five without admitting ordinary records there', () => {
  for (const scenario of ['terminator', 'ordinaryRecord', 'overwrite'] as const) {
    const blocked = scenario === 'ordinaryRecord'
    const game = streamedCastleFlagFixture(false, blocked ? Uint8Array.of(0xf6, 0x86, 0xff) : Uint8Array.of(0xff))
    const { attempt, attempt: { enemies, player, blockObjects } } = game
    const { powerUp } = blockObjects
    attempt['columnStream'].step(32, false)
    game.step()
    game.step()
    assert.equal(enemies.castleFlagSlot, 0)
    for (let slot = 1; slot < 5; slot++) assert.ok(enemies.spawnPiranhaPlant({ x: 640 + slot * 16, y: 160 }))
    primeRaisedCastleFlag(attempt)
    attempt.fireworksRemaining = 1
    game.step()

    if (blocked) {
      assert.equal(attempt.fireworksRemaining, 1)
      assert.equal(enemies.hasFireworkSlot(5), false)
      enemies['eraseSlot'](1)
      attempt.scrollX = 241
      player.x = 281
      game.step()
      const walker = enemies['slots'][1]
      assert.ok(walker && typeof walker === 'object' && 'id' in walker && walker.id === Goomba)
    }
    assert.equal(attempt.fireworksRemaining, 0)
    assert.equal(enemies.hasFireworkSlot(5), true)
    assert.equal(enemies['frenzyTimer'], 0x20)
    assert.equal(attempt['fireworks'].get(5)?.timer, 8)
    assert.deepEqual(attempt['nextFireworkSprites'], [])
    game.step()
    assert.deepEqual(attempt.uploadedFireworkSprites, [])
    const [staged] = attempt['nextFireworkSprites']
    assert.deepEqual(staged, { x: 336 - attempt.scrollX, y: 96, frame: 0, oamOffset: attempt['enemySpriteOffsets'][5] })
    game.step()
    assert.deepEqual(attempt.uploadedFireworkSprites, [staged])

    if (scenario === 'overwrite') {
      const lastDraw = attempt['nextFireworkSprites'][0]
      assert.equal(blockObjects.tryHit(16, 8, 0x57), 'bumped')
      assert.equal(enemies.hasFireworkSlot(5), false)
      game.step()
      assert.deepEqual(attempt.uploadedFireworkSprites, [lastDraw])
      for (let tick = 0; tick < 24; tick++) assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
      assert.deepEqual(attempt.uploadedFireworkSprites, [])
      assert.equal(game.score, 0)
      continue
    }

    for (let age = 3; age <= 23; age++) game.step()
    powerUp.intervalTimer = 8
    game['intervalControl'] = 0
    const finalDraw = attempt['nextFireworkSprites'][0]
    assert.equal(game.step()?.squareTwo, Sfx_Blast)
    assert.equal(enemies.hasFireworkSlot(5), false)
    assert.equal(attempt['fireworks'].size, 0)
    assert.deepEqual(attempt.uploadedFireworkSprites, [finalDraw])
    assert.equal(powerUp.intervalTimer, 7)
    assert.equal(game.score, 500)
    game.step()
    assert.deepEqual(attempt.uploadedFireworkSprites, [])
    assert.equal(game.hudScore, 500)
  }
})

test('six castle fireworks follow the offset table and play blasts on the award uploads', async t => {
  const sounds = recordAudioSources(t)
  const audio = new GameAudio()
  await audio.activate()
  const game = setupWorldOneFlagpole(308)
  const { attempt } = game
  for (let tick = 0; tick < 203; tick++) assert.notEqual(game.step()?.squareTwo, Sfx_Blast)
  assert.deepEqual([attempt.fireworksRemaining, attempt.fireworkSprites, game.score], [6, [], 700])
  let audioTick = 0
  const step = () => {
    const cues = game.step()
    audio.step(cues)
    audioTick++
    return cues
  }
  const advance = (ticks: number) => {
    for (let tick = 0; tick < ticks; tick++) assert.notEqual(step()?.squareTwo, Sfx_Blast)
  }

  const positions = [[3248, 48], [3216, 96], [3312, 64], [3312, 112], [3264, 64], [3216, 96]]
  for (const [index, [x, y]] of positions.entries()) {
    const previousScore = 700 + index * 500
    assert.equal(step()?.squareTwo, undefined)
    assert.deepEqual([attempt.fireworksRemaining, attempt.fireworkSprites, game.score],
      [5 - index, [], previousScore])
    assert.equal(step()?.squareTwo, undefined)
    assert.deepEqual(attempt.fireworkSprites, [{ x, y, frame: 0 }])
    assert.deepEqual(attempt.uploadedFireworkSprites, [])
    advance(6)
    assert.equal(attempt.fireworkSprites[0]?.frame, 0)
    assert.equal(step()?.squareTwo, undefined)
    assert.equal(attempt.fireworkSprites[0]?.frame, 1)
    assert.deepEqual([attempt.uploadedFireworkSprites[0]?.x, attempt.uploadedFireworkSprites[0]?.y, attempt.uploadedFireworkSprites[0]?.frame],
      [x - attempt.backgroundScrollX, y, 0])
    advance(8)
    assert.equal(attempt.fireworkSprites[0]?.frame, 2)
    assert.equal(attempt.uploadedFireworkSprites[0]?.frame, 1)
    advance(7)
    assert.deepEqual([attempt.fireworkSprites[0]?.frame, game.score], [2, previousScore])
    assert.equal(step()?.squareTwo, Sfx_Blast)
    assert.deepEqual([attempt.fireworkSprites, game.score, game.hudScore, sounds.length],
      [[], previousScore + 500, previousScore, index])
    assert.deepEqual([attempt.uploadedFireworkSprites[0]?.x, attempt.uploadedFireworkSprites[0]?.y, attempt.uploadedFireworkSprites[0]?.frame],
      [x - attempt.backgroundScrollX, y, 2])
    advance(1)
    assert.deepEqual(attempt.uploadedFireworkSprites, [])
    assert.equal(game.hudScore, previousScore + 500)
    assert.equal(sounds.length, index + 1)
    assert.equal(Math.round(sounds[index].startedAt! * NTSC_FRAME_RATE), audioTick)
    advance(6)
  }
  assert.equal(attempt.castleFlagTask, 'areaEndDelay')
  advance(64)
  assert.equal(sounds.length, 6)
  assert.deepEqual([attempt.fireworkSprites, game.score, game.time], [[], 3700, 0])
})

test('one firework uses the final offset and a nonqualifying timer skips bursts', () => {
  for (const [wait, time, fireworks] of [[313, 1, 1], [310, 4, 0]]) {
    const game = setupWorldOneFlagpole(wait)
    for (let tick = 0; tick < 199 + time; tick++) game.step()
    const { attempt } = game
    assert.equal(attempt.castleFlagTask, 'areaEndDelay')
    assert.deepEqual(attempt.fireworkSprites, fireworks ? [{ x: 3248, y: 48, frame: 0 }] : [])
    const cues = []
    for (let tick = 0; tick < 40; tick++) {
      const cue = game.step()?.squareTwo
      if (cue !== undefined) cues.push(cue)
    }
    assert.deepEqual(cues, fireworks ? [Sfx_Blast] : [])
    assert.deepEqual([attempt.fireworkSprites, game.score], [[], 400 + time * 50 + fireworks * 500])
  }
})

test('the castle waits six shared interval ticks before requesting World 1-2 and silence once', () => {
  for (const [wait, delayStart, readyTick, score, hasFinalBurst] of [
    [8, 665, 791, 18700, true], [310, 202, 326, 600, false],
  ] as const) {
    const game = setupWorldOneFlagpole(wait, new WorldOneGame(resolveAreaData(0, 0), { areaData: [], enemyData: [] }))
    const { attempt } = game
    const advance = (ticks: number) => {
      for (let tick = 0; tick < ticks; tick++) game.step()
    }

    advance(delayStart)
    assert.deepEqual([attempt.castleFlagTask, attempt.fireworkSprites.length !== 0, game.nextArea],
      ['areaEndDelay', hasFinalBurst, undefined])
    advance(readyTick - delayStart - 1)
    assert.deepEqual([attempt.castleFlagTask, game.nextArea], ['areaEndDelay', undefined])
    assert.equal(game.step()?.eventMusic, undefined)
    assert.deepEqual([attempt.castleFlagTask, game.nextArea], ['areaReady', undefined])
    assert.equal(game.step()?.eventMusic, Silence)
    const request = game.nextArea
    assert.deepEqual(request, { worldNumber: 0, levelNumber: 1, areaNumber: 1, areaPointer: 0x29 })
    for (let tick = 0; tick < 60; tick++) assert.equal(game.step()?.eventMusic, undefined)
    assert.equal(game.nextArea, request)
    assert.equal(game.attempt, attempt)
    assert.deepEqual([game.score, game.lives, game.time], [score, 3, 0])
  }
})

test('the castle runs one final forced walk without advancing actors before requesting the next area', () => {
  const game = setupWorldOneFlagpole(310, new WorldOneGame(resolveAreaData(0, 0), { areaData: [], enemyData: [] }))
  const { attempt } = game
  for (let tick = 0; tick < 326; tick++) game.step()
  assert.deepEqual([attempt.castleFlagTask, game.nextArea], ['areaReady', undefined])

  const { player, fireballs } = attempt
  const [shot] = fireballs['slots']
  Object.assign(player, {
    x: 3260, y: 176, xSpeed: 0x10, xSpeedAbsolute: 0x10, xPositionFraction: 0, xMoveForce: 0,
    movingDirection: Right_Dir, collisionBits: Right_Dir | Left_Dir, state: PlayerState.Grounded, big: true, status: 'fire',
  })
  Object.assign(shot, { state: 1, x: 3200, y: 96, xSpeed: 0x40 })
  fireballs.step(game['frameCounter'], attempt.scrollX, undefined, player)
  const stagedShot = fireballs.sprites.slice()
  assert.equal(stagedShot.length, 1)
  const stagedX = attempt.spriteX
  const shotX = shot.x

  const ignored = Left_Dir | A_Button | B_Button
  assert.equal(game.step(ignored)?.eventMusic, Silence)
  const request = game.nextArea
  assert.equal(request?.areaPointer, 0x29)
  assert.deepEqual([player.x, player.y, shot.x, shot.state, fireballs.sprites], [3261, 176, shotX, 1, []])
  assert.deepEqual([attempt.playerSprite.x, attempt.fireballDraw.sprites], [stagedX, stagedShot])
  for (let tick = 0; tick < 2; tick++) assert.equal(game.step(ignored), undefined)
  assert.equal(game.nextArea, request)
  assert.deepEqual([game.attempt, player.x, shot.x], [attempt, 3261, shotX])
  assert.deepEqual([attempt.playerSprite.x, attempt.fireballDraw.sprites], [stagedX, stagedShot])
})

test('a castle exit without a final upload queues area silence on its first setup tick', () => {
  for (const waitTicks of [0, 5]) {
    const sources = { areaData: [], enemyData: [] }
    const registerDestination = () =>
      registerAreaData(sources, 0x29, Uint8Array.of(0x38, 1, 0xfd), Uint8Array.of(0xff))
    if (waitTicks === 0) registerDestination()
    const game = setupWorldOneFlagpole(310, new WorldOneGame(resolveAreaData(0, 0), sources))
    const outgoing = game.attempt
    for (let tick = 0; tick < 326; tick++) game.step()
    const terminal = game.step()
    assert.equal(terminal?.eventMusic, Silence)
    assert.equal(terminal?.areaMusic, undefined)

    if (waitTicks > 0) {
      for (let tick = 1; tick <= waitTicks; tick++) {
        assert.equal(game.step(), undefined)
        assert.equal(game.attempt, outgoing)
      }
      registerDestination()
      assert.equal(game.step(), undefined)
    }
    assert.equal(game.screen, 'areaIntro')
    assert.notEqual(game.attempt, outgoing)
    assert.equal(game.visiblePlayfield, waitTicks === 0 ? 'full' : undefined)
    if (waitTicks === 0) assert.equal(game.playfieldAttempt, outgoing)
    assert.deepEqual(game.step(), { areaMusic: Silence })
    assert.equal(game.visiblePlayfield, undefined)
    for (let tick = 2; tick <= 7; tick++) {
      assert.equal(game.preparingIntermission, true)
      assert.equal(game.step(), undefined)
    }
    assert.equal(game.preparingIntermission, false)
  }
})

test('a registered castle destination loads after the final coin erasure but before the old HUD upload', () => {
  const sources = { areaData: [], enemyData: [] }
  registerAreaData(sources, 0x29, Uint8Array.of(0x38, 1, 0xfd), Uint8Array.of(0xff))
  const game = setupWorldOneFlagpole(310, new WorldOneGame(resolveAreaData(0, 0), sources))
  const source = game.attempt
  for (let tick = 0; tick < 326; tick++) game.step()
  assert.equal(source.castleFlagTask, 'areaReady')

  const column = 204
  const row = 11
  const coin = resolveMetatileByte(0xc2)
  source['parser'].blockBuffer.setMetatile(column, row, 0xc2)
  source.world.setMetatile(column & 31, row + 2, coin.tiles, coin.paletteIndex)
  Object.assign(source.player, {
    x: 3260, y: 176, xSpeed: 0x10, xSpeedAbsolute: 0x10, xPositionFraction: 0, xMoveForce: 0,
    movingDirection: Right_Dir, collisionBits: Right_Dir | Left_Dir, state: PlayerState.Grounded,
  })
  const tile = () => source.world.getTile((column * 2) & 63, (row + 2) * 2)
  const score = game.score
  const staged = [source.spriteX, source.scrollX, source.playerArtwork.pose]
  game['intervalControl'] = 8
  const cues = game.step()
  assert.deepEqual([cues?.squareTwo, cues?.eventMusic, game.nextArea?.areaPointer], [Sfx_CoinGrab, Silence, 0x29])
  assert.equal(cues?.queueForNextSoundPass, true)
  assert.equal(game.attempt, source)
  assert.deepEqual([game.coins, game.hudCoins, tile()], [1, 0, coin.tiles[0]])
  assert.deepEqual([source.playerSprite.x, source.backgroundScrollX, source.playerSprite.artwork.pose], staged)

  assert.deepEqual(game.step(Start_Button), { areaMusic: Silence })
  assert.equal(game.paused, false)
  assert.notEqual(game.attempt, source)
  assert.deepEqual([game.screen, game.attempt.area.areaPointer, game.nextArea], ['areaIntro', 0x29, undefined])
  assert.equal(game.visiblePlayfield, undefined)
  assert.deepEqual([tile(), source.uploadedCoins, game.coins, game.hudCoins, game.hudScore],
    [0x124, 0, 1, 1, score + 200])
  for (let tick = 2; tick <= 6; tick++) {
    assert.equal(game.step(), undefined)
    assert.equal(game.preparingIntermission, true)
  }
  game.step()
  assert.deepEqual([game.screen, game.preparingIntermission, game['intervalControl'], game['intermissionIntervals']],
    ['areaIntro', false, 0, 7])
})

test('a registered castle destination loads after the final brick and score upload', () => {
  const sources = { areaData: [], enemyData: [] }
  registerAreaData(sources, 0x29, Uint8Array.of(0x38, 1, 0xfd), Uint8Array.of(0xff))
  const game = setupWorldOneFlagpole(310, new WorldOneGame(resolveAreaData(0, 0), sources))
  const source = game.attempt
  for (let tick = 0; tick < 326; tick++) game.step()
  assert.equal(source.castleFlagTask, 'areaReady')

  const column = 204
  const row = 8
  const brick = resolveMetatileByte(0x51)
  const blocks = source['parser'].blockBuffer
  blocks.setMetatile(column, row, 0x51)
  source.world.setMetatile(column & 31, row + 2, brick.tiles, brick.paletteIndex)
  Object.assign(source.player, {
    x: 3260, y: 166, xSpeed: 0x10, xSpeedAbsolute: 0x10, xPositionFraction: 0, xMoveForce: 0,
    movingDirection: Right_Dir, collisionBits: Right_Dir | Left_Dir, state: PlayerState.Jumping, big: true, status: 'big',
    ySpeed: -1, yMoveForce: 0, yPositionFraction: 0,
  })
  const tile = () => source.world.getTile((column * 2) & 63, (row + 2) * 2)
  const score = game.score
  const cues = game.step()
  assert.deepEqual([cues?.noise, cues?.eventMusic, game.nextArea?.areaPointer], [Sfx_BrickShatter, Silence, 0x29])
  assert.equal(cues?.queueForNextSoundPass, true)
  assert.equal(game.attempt, source)
  assert.deepEqual([blocks.getMetatile(column, row), tile(), game.score, game.hudScore],
    [STRUCK_BLOCK_METATILE, brick.tiles[0], score + 50, score])

  assert.deepEqual(game.step(), { areaMusic: Silence })
  assert.notEqual(game.attempt, source)
  assert.deepEqual([game.screen, game.attempt.area.areaPointer, game.nextArea], ['areaIntro', 0x29, undefined])
  assert.deepEqual([tile(), source.uploadedScore, game.hudScore], [0x124, score + 50, score + 50])
})

test('the castle arms on the later of the last interval edge and the current music terminator', () => {
  for (const [noteTicks, requestTick] of [[30, 327], [214, 327], [250, 363]]) {
    const game = setupWorldOneFlagpole(310)
    const attempt = game.attempt
    const audio = new GameAudio(undefined, {
      [EndOfLevelMusic]: {
        headerOrder: Uint8Array.of(0), headers: Uint8Array.of(0, 0, 0, 0, 0, 0),
        data: Uint8Array.of(0x80, 2, 0), noteLengths: Uint8Array.of(noteTicks),
        frequencyRegisters: Uint8Array.of(0, 0, 0, 0x88),
      },
    })
    for (let tick = 1; tick <= requestTick + 1; tick++) {
      const actorFrame = attempt.enemies['frame']
      const cues = game.stepWithAudio(0, audio)
      assert.equal(audio.eventMusicActive, tick >= 112 && tick < 112 + noteTicks)
      if (tick === 326) assert.equal(attempt.enemies.castleFlag?.intervalTimer, 0)
      if (tick >= 326 && tick < requestTick - 1) assert.equal(attempt.castleFlagTask, 'areaEndDelay')
      if (tick === requestTick - 1) {
        assert.equal(attempt.castleFlagTask, 'areaReady')
        assert.equal(attempt.enemies['frame'], actorFrame + 1)
      }
      if (tick === requestTick) assert.equal(attempt.enemies['frame'], actorFrame)
      if (tick < requestTick) assert.equal(game.nextArea, undefined)
      else assert.equal(game.attempt.area.areaPointer, 0x29)
      if (tick > 111) assert.equal(cues?.eventMusic, tick === requestTick ? Silence : undefined)
    }
    assert.equal(game.score, 600)
  }
})
