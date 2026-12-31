/**
 * Browser entrypoint: loads `smb.nes` (automatically or via file upload / drag-and-drop),
 * wires keyboard/numpad joypads, quicksaves, `.fm2`/`.bk2` movie playback, and hardware
 * parameter controls, and drives the 256x240 canvas + Web Audio loop.
 */
import { AreaType } from './areaParser'
import { resolveAreaData } from './areaPointer'
import { isBackgroundPixelOpaque, renderBackground, restoreOccludedBackground } from './backgroundRenderer'
import { MoviePlayer, parseMovieFile, type Movie, type MoviePlaybackOptions } from './movie'
import { BG_TILE_BANK_OFFSET } from './chrDecoder'
import { A_Button, B_Button, Down_Dir, Left_Dir, Right_Dir, Select_Button, Start_Button, Up_Dir } from './constants/gameConstants'
import { INTERVAL_TIMER_RELOAD, NTSC_FRAME_RATE } from './constants/gameTimers'
import { GroundPaletteData } from './constants/palettes'
import { Nametable } from './nametableModel'
import { applyBackgroundPalette3Rotation, resolveAreaPalettes, resolvePalettes } from './paletteModel'
import { SMALL_PLAYER_SPRITE_Y_OFFSET } from './player'
import { GameAudio } from './gameAudio'
import { areaMusicTracks, eventMusicTracks } from './constants/musicData'
import { InputHistory, loadQuicksaveSlot, replayQuicksave, saveQuicksaveSlot } from './quicksave'
import { loadRomData } from './romLoader'
import {
  bowserDisguiseBankY, bowserFlameTileX, bowserHalfOffscreenY, composeCastleFlagTiles, composeFlagpoleTiles, composePlatformTiles, composePowerUpTiles, composeSpriteQuad, composeVineTiles, GoombaPose, hammerTileYs, renderAirBubble, renderBigMario, renderBlockBounce, renderBloober, renderBowserDisguise, renderBowserFlameTile, renderBowserHalf, renderBrickChunk,
  renderBulletBill, renderCastleFlagTile, renderCastleRescue, renderCheepCheep, renderDummyEnemy, renderEnemySprite, renderFlattenedGoomba,
  renderJumpspring, renderKoopa, renderJumpingCoin, renderLakitu, renderPlatformTile, renderPiranhaPlant, renderPodoboo,
  explosionTileY, renderExplosionTile, renderFireball, renderFireballTile, renderFireFlower, renderFlagpoleTile, renderHammer, renderHammerBro, renderMarioKilled,
  paintSpriteLayers, powerUpOverwritesOam, queueSpriteRows, renderMushroom, renderPowerUpStar, renderScorePopup, renderSmallMario, renderSpiny, renderSwimmingMario,
  renderVineTile, type SpriteLayer,
} from './spriteRenderer'
import { renderLifeScreen, renderStatusBar, renderTitleScreen } from './statusBarRenderer'
import { evaluateSpriteScanlines, normalEnemyEntries, playerSpriteEntries, spritePairEntries, SPRITE_ZERO_ENTRY } from './spriteEvaluation'
import {
  formatRandomRegisterHex,
  parseRandomRegisterHex,
  WorldOneGame,
  type PowerOnBootOptions,
} from './worldOneGame'

const PAL_FRAME_RATE = 50.007
const DEFAULT_PRNG_SEED_HEX = 'a5000000000000'

const canvas = document.getElementById('game')! as HTMLCanvasElement
const ctx = canvas.getContext('2d')!
const gameContainer = document.getElementById('game-container')
const romOverlay = document.getElementById('rom-overlay')
const romUploadButton = document.getElementById('rom-upload-button') as HTMLButtonElement | null
const romFileInput = document.getElementById('rom-file-input') as HTMLInputElement | null
const romError = document.getElementById('rom-error')
const movieFileInput = document.getElementById('movie-file-input') as HTMLInputElement | null
const statusMessage = document.getElementById('status-message')
const liveRegistersEl = document.getElementById('live-registers')
const paramFrameRate = document.getElementById('param-frame-rate') as HTMLInputElement | null
const paramFpsNtsc = document.getElementById('param-fps-ntsc') as HTMLButtonElement | null
const paramFpsPal = document.getElementById('param-fps-pal') as HTMLButtonElement | null
const paramSpeed = document.getElementById('param-speed') as HTMLSelectElement | null
const paramSpriteLimit = document.getElementById('param-sprite-limit') as HTMLSelectElement | null
const paramBootMode = document.getElementById('param-boot-mode') as HTMLSelectElement | null
const paramBootFrames = document.getElementById('param-boot-frames') as HTMLInputElement | null
const paramAreaInitLag = document.getElementById('param-area-init-lag') as HTMLInputElement | null
const paramIntervalControl = document.getElementById('param-interval-control') as HTMLInputElement | null
const paramFrameCounter = document.getElementById('param-frame-counter') as HTMLInputElement | null
const paramPrngSeed = document.getElementById('param-prng-seed') as HTMLInputElement | null
const paramPrngRandom = document.getElementById('param-prng-random') as HTMLButtonElement | null
const paramPrngShifts = document.getElementById('param-prng-shifts') as HTMLInputElement | null
const paramWorldSelect = document.getElementById('param-world-select') as HTMLInputElement | null
const paramApplyBoot = document.getElementById('param-apply-boot') as HTMLButtonElement | null
const paramReplayMovie = document.getElementById('param-replay-movie') as HTMLButtonElement | null
const paramResetDefaults = document.getElementById('param-reset-defaults') as HTMLButtonElement | null

function isFormControlTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement
    || target instanceof HTMLSelectElement
    || target instanceof HTMLTextAreaElement
}

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, parsed))
}

function clampFloat(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback
  const parsed = Number.parseFloat(raw)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(min, Math.min(max, parsed))
}

const scriptSrc = (document.currentScript as HTMLScriptElement | null)?.src
const defaultRomUrl = new URL('smb.nes', scriptSrc || window.location.href).href

function paletteKeyFor(attempt: WorldOneGame['playfieldAttempt']): string {
  return `${attempt.area.areaType}:${attempt.backgroundColorCtrl}:${attempt.area.header.areaStyle}:${attempt.bowserPaletteLoaded ? 1 : 0}`
}

function resolvePlayfieldPalettes(attempt: WorldOneGame['playfieldAttempt']) {
  return resolveAreaPalettes(
    attempt.area.areaType,
    attempt.backgroundColorCtrl,
    attempt.area.header.areaStyle,
    attempt.bowserPaletteLoaded,
  )
}

const keyButtons = new Map([
  ['ArrowLeft', Left_Dir], ['ArrowRight', Right_Dir], ['ShiftLeft', B_Button], ['ShiftRight', B_Button],
  ['ArrowDown', Down_Dir], ['ArrowUp', Up_Dir],
  ['KeyX', B_Button], ['Space', A_Button], ['KeyZ', A_Button], ['Enter', Start_Button],
  ['KeyC', Select_Button],
])
const numpadButtons = new Map([
  ['Numpad4', Left_Dir], ['Numpad6', Right_Dir], ['Numpad8', Up_Dir], ['Numpad5', Down_Dir],
  ['Numpad1', B_Button], ['Numpad2', A_Button], ['Numpad0', Start_Button], ['NumpadDecimal', Select_Button],
])

let started = false

function startGame(activateAudio = false): void {
  if (started) return
  started = true
  if (romOverlay) romOverlay.hidden = true
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()

  const titleArea = resolveAreaData(0, 0)
  let game = new WorldOneGame(titleArea)
  const titleBackground = new Nametable()
  for (let tileY = 0; tileY < titleBackground.heightTiles; tileY++) {
    for (let tileX = 0; tileX < titleBackground.widthTiles; tileX++) {
      titleBackground.setTile(tileX, tileY, game.attempt.world.getTile(tileX, tileY))
    }
  }
  for (let tileY = 0; tileY < titleBackground.heightTiles; tileY += 2) {
    for (let tileX = 0; tileX < titleBackground.widthTiles; tileX += 2) {
      titleBackground.setPalette(tileX, tileY, game.attempt.world.getPalette(tileX, tileY))
    }
  }
  game.screen = 'title'
  let gameAudio = new GameAudio(areaMusicTracks, eventMusicTracks)
  if (activateAudio) void gameAudio.activate().catch(() => {})

  const statusBar = new Nametable()
  for (let tileY = 0; tileY < 4; tileY++) {
    for (let tileX = 0; tileX < 32; tileX++) {
      statusBar.setTile(tileX, tileY, BG_TILE_BANK_OFFSET + 0x24)
    }
  }
  let statusValues = game.displayHud
  renderStatusBar(statusBar, statusValues)

  let displayedPaletteKey = paletteKeyFor(game.playfieldAttempt)
  let playfieldPalettes = resolvePlayfieldPalettes(game.playfieldAttempt)
  const titlePalettes = resolveAreaPalettes(titleArea.areaType, titleArea.header.backgroundColorCtrl, titleArea.header.areaStyle).palettes
  const lifePalettes = resolvePalettes(GroundPaletteData, 0x0f)
  const lifeLuigiPalettes = { sprite: [[0x0f, 0x30, 0x27, 0x19], ...lifePalettes.sprite.slice(1)] }
  const lifeScreen = new Nametable()
  let displayedLives: number | undefined
  let displayedLevel: number | undefined
  let displayedWorld: number | undefined
  let displayedPlayers: number | undefined
  let displayedTopScore: number | undefined
  let displayedPlayerName: 'MARIO' | 'LUIGI' | undefined
  let displayedScreen: WorldOneGame['screen'] | undefined
  const hud = { nametable: statusBar, tileRows: 4 }

  const inputHistory = new InputHistory()
  let activeMovie: { name: string; player: MoviePlayer } | undefined
  let lastLoadedMovie: { name: string; movie: Movie } | undefined
  let statusTimeout: number | undefined
  let lastStatusText = ''
  let lastRegisterText = ''

  const playerConfig = {
    frameRate: NTSC_FRAME_RATE,
    playbackSpeed: 1,
    maxSpritesPerScanline: 8,
  }

  function readBootOptions(): PowerOnBootOptions {
    const parsedSeed = paramPrngSeed ? parseRandomRegisterHex(paramPrngSeed.value) : undefined
    paramPrngSeed?.classList.toggle('invalid', paramPrngSeed.value.trim().length > 0 && parsedSeed === undefined)
    return {
      intervalControl: clampInt(paramIntervalControl?.value, INTERVAL_TIMER_RELOAD, 0, INTERVAL_TIMER_RELOAD),
      frameCounter: clampInt(paramFrameCounter?.value, 0, 0, 255),
      prngSeed: parsedSeed,
      prngInitialShifts: clampInt(paramPrngShifts?.value, 1, 0, 32),
      worldSelectUnlocked: paramWorldSelect?.checked === true,
    }
  }

  function readMovieOptions(): MoviePlaybackOptions {
    const manualBoot = paramBootMode?.value === 'manual'
    return {
      bootFrames: manualBoot ? clampInt(paramBootFrames?.value, 7, 0, 32) : undefined,
      areaInitLagFrames: clampInt(paramAreaInitLag?.value, 1, 0, 4),
    }
  }

  function syncLiveConfigFromInputs(): void {
    playerConfig.frameRate = clampFloat(paramFrameRate?.value, NTSC_FRAME_RATE, 1, 240)
    playerConfig.playbackSpeed = clampFloat(paramSpeed?.value, 1, 0.1, 16)
    gameAudio.setPlaybackSpeed(playerConfig.playbackSpeed)
    playerConfig.maxSpritesPerScanline = clampInt(paramSpriteLimit?.value, 8, 0, 64)
    if (paramBootFrames && paramBootMode) {
      paramBootFrames.disabled = paramBootMode.value !== 'manual'
    }
  }

  function updateRegisterReadout(): void {
    if (!liveRegistersEl) return
    const moviePart = activeMovie
      ? `Movie: ${activeMovie.player.frameIndex}/${activeMovie.player.movie.frames.length} (boot=${activeMovie.player.resolvedBootFrames}, lag=${activeMovie.player.resolvedAreaInitLagFrames})`
      : 'Movie: idle'
    const text = `World ${game.worldNumber + 1}-${game.levelNumber + 1} · Screen: ${game.screen} · FC($09): ${game.frameCounterValue} · IC($077f): ${game.intervalControlValue} · PRNG: ${game.randomRegisterHex} · ${moviePart}`
    if (text !== lastRegisterText) {
      liveRegistersEl.textContent = text
      lastRegisterText = text
    }
  }

  syncLiveConfigFromInputs()

  function updatePlaybackStatus(): void {
    if (!statusMessage || !activeMovie || statusTimeout !== undefined) return
    const text = `Playing ${activeMovie.name} (${activeMovie.player.frameIndex} / ${activeMovie.player.movie.frames.length}) · Esc to stop`
    if (text !== lastStatusText) {
      statusMessage.textContent = text
      lastStatusText = text
    }
    statusMessage.classList.remove('error')
  }

  function showStatus(text: string, options: { error?: boolean; persist?: boolean } = {}): void {
    if (!statusMessage) return
    if (statusTimeout !== undefined) {
      window.clearTimeout(statusTimeout)
      statusTimeout = undefined
    }
    if (text !== lastStatusText) {
      statusMessage.textContent = text
      lastStatusText = text
    }
    statusMessage.classList.toggle('error', options.error === true)
    if (!options.persist && text.length > 0) {
      statusTimeout = window.setTimeout(() => {
        statusTimeout = undefined
        if (activeMovie) {
          updatePlaybackStatus()
        } else if (statusMessage) {
          statusMessage.textContent = ''
          statusMessage.classList.remove('error')
          lastStatusText = ''
        }
      }, 3000)
    }
  }

  function syncRendererState(): void {
    statusValues = game.displayHud
    renderStatusBar(statusBar, statusValues)
    displayedPaletteKey = paletteKeyFor(game.playfieldAttempt)
    playfieldPalettes = resolvePlayfieldPalettes(game.playfieldAttempt)
    displayedLives = undefined
    displayedLevel = undefined
    displayedWorld = undefined
    displayedPlayers = undefined
    displayedTopScore = undefined
    displayedPlayerName = undefined
    displayedScreen = undefined
  }

  function coldBootGame(bootOptions: PowerOnBootOptions = readBootOptions()): void {
    const nextGame = new WorldOneGame(titleArea)
    nextGame.preparePowerOnTitle(bootOptions)
    const nextAudio = new GameAudio(areaMusicTracks, eventMusicTracks)
    nextAudio.setPlaybackSpeed(playerConfig.playbackSpeed)
    nextAudio.transferAudioContextFrom(gameAudio)
    game = nextGame
    gameAudio = nextAudio
    inputHistory.clear(true, bootOptions)
    syncRendererState()
  }

  function stopMovie(message?: string): void {
    if (!activeMovie) return
    activeMovie = undefined
    showStatus(message ?? '')
  }

  function startMoviePlayback(name: string, movie: Movie): void {
    const bootOptions = readBootOptions()
    const movieOptions = readMovieOptions()
    coldBootGame(bootOptions)
    const player = new MoviePlayer(movie, movieOptions)
    activeMovie = { name, player }
    lastLoadedMovie = { name, movie }
    if (paramReplayMovie) paramReplayMovie.disabled = false
    elapsed = 0
    previousFrameTime = performance.now()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    showStatus(`Playing ${name} (0 / ${movie.frames.length}) · Esc to stop`, { persist: true })
  }

  async function handleMovieFile(file: File): Promise<void> {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const movie = await parseMovieFile(bytes, file.name)
      startMoviePlayback(file.name, movie)
    } catch (error) {
      showStatus(error instanceof Error ? error.message : 'Failed to load movie file.', { error: true })
    }
  }

  function handleQuickSave(slot: number): void {
    try {
      const saved = saveQuicksaveSlot(slot, inputHistory, {
        world: game.worldNumber,
        level: game.levelNumber,
      })
      showStatus(`Saved slot ${slot} (World ${saved.world + 1}-${saved.level + 1}, ${saved.frames}f)`)
    } catch (error) {
      showStatus(error instanceof Error ? `Failed to save slot ${slot}: ${error.message}` : `Failed to save slot ${slot}.`, { error: true })
    }
  }

  function handleQuickLoad(slot: number): void {
    try {
      const saved = loadQuicksaveSlot(slot)
      if (!saved) {
        showStatus(`Slot ${slot} is empty`)
        return
      }
      stopMovie()
      const replayed = replayQuicksave(saved, titleArea, areaMusicTracks, eventMusicTracks)
      replayed.audio.setPlaybackSpeed(playerConfig.playbackSpeed)
      replayed.audio.transferAudioContextFrom(gameAudio)
      game = replayed.game
      gameAudio = replayed.audio
      inputHistory.restore(saved.entries, saved.powerOnBoot === true, saved.bootOptions)
      syncRendererState()
      elapsed = 0
      previousFrameTime = performance.now()
      showStatus(`Loaded slot ${slot} (World ${saved.world + 1}-${saved.level + 1}, ${saved.frames}f)`)
    } catch (error) {
      showStatus(error instanceof Error ? `Failed to load slot ${slot}: ${error.message}` : `Failed to load slot ${slot}.`, { error: true })
    }
  }

  movieFileInput?.addEventListener('change', () => {
    const file = movieFileInput.files?.[0]
    movieFileInput.value = ''
    if (file) void handleMovieFile(file)
  })
  gameContainer?.addEventListener('dragover', event => {
    event.preventDefault()
    gameContainer.classList.add('drag-over')
  })
  gameContainer?.addEventListener('dragleave', () => {
    gameContainer.classList.remove('drag-over')
  })
  gameContainer?.addEventListener('drop', event => {
    event.preventDefault()
    gameContainer.classList.remove('drag-over')
    const file = event.dataTransfer?.files?.[0]
    if (file) void handleMovieFile(file)
  })

  paramFrameRate?.addEventListener('change', syncLiveConfigFromInputs)
  paramFpsNtsc?.addEventListener('click', () => {
    if (paramFrameRate) paramFrameRate.value = NTSC_FRAME_RATE.toFixed(4)
    syncLiveConfigFromInputs()
  })
  paramFpsPal?.addEventListener('click', () => {
    if (paramFrameRate) paramFrameRate.value = PAL_FRAME_RATE.toFixed(4)
    syncLiveConfigFromInputs()
  })
  paramSpeed?.addEventListener('change', syncLiveConfigFromInputs)
  paramSpriteLimit?.addEventListener('change', syncLiveConfigFromInputs)
  paramBootMode?.addEventListener('change', syncLiveConfigFromInputs)
  paramPrngSeed?.addEventListener('input', () => {
    const valid = parseRandomRegisterHex(paramPrngSeed.value) !== undefined
    paramPrngSeed.classList.toggle('invalid', !valid)
  })
  paramPrngRandom?.addEventListener('click', () => {
    const bytes = new Uint8Array(7)
    crypto.getRandomValues(bytes)
    if (paramPrngSeed) {
      paramPrngSeed.value = formatRandomRegisterHex(bytes)
      paramPrngSeed.classList.remove('invalid')
    }
  })
  paramApplyBoot?.addEventListener('click', () => {
    if (paramPrngSeed && parseRandomRegisterHex(paramPrngSeed.value) === undefined) {
      paramPrngSeed.classList.add('invalid')
      showStatus('Invalid PRNG seed: enter 14 hex digits (7 bytes).', { error: true })
      return
    }
    stopMovie()
    coldBootGame(readBootOptions())
    elapsed = 0
    previousFrameTime = performance.now()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    showStatus('Cold booted with updated hardware parameters')
  })
  paramReplayMovie?.addEventListener('click', () => {
    if (!lastLoadedMovie) return
    if (paramPrngSeed && parseRandomRegisterHex(paramPrngSeed.value) === undefined) {
      paramPrngSeed.classList.add('invalid')
      showStatus('Invalid PRNG seed: enter 14 hex digits (7 bytes).', { error: true })
      return
    }
    startMoviePlayback(lastLoadedMovie.name, lastLoadedMovie.movie)
  })
  paramResetDefaults?.addEventListener('click', () => {
    if (paramFrameRate) paramFrameRate.value = NTSC_FRAME_RATE.toFixed(4)
    if (paramSpeed) paramSpeed.value = '1'
    if (paramSpriteLimit) paramSpriteLimit.value = '8'
    if (paramBootMode) paramBootMode.value = 'auto'
    if (paramBootFrames) paramBootFrames.value = '7'
    if (paramAreaInitLag) paramAreaInitLag.value = '1'
    if (paramIntervalControl) paramIntervalControl.value = String(INTERVAL_TIMER_RELOAD)
    if (paramFrameCounter) paramFrameCounter.value = '0'
    if (paramPrngSeed) {
      paramPrngSeed.value = DEFAULT_PRNG_SEED_HEX
      paramPrngSeed.classList.remove('invalid')
    }
    if (paramPrngShifts) paramPrngShifts.value = '1'
    if (paramWorldSelect) paramWorldSelect.checked = false
    syncLiveConfigFromInputs()
    showStatus('Restored NES hardware defaults')
  })

  const pressedKeys = new Map<string, number>()
  const pressedKeys2 = new Map<string, number>()
  window.addEventListener('keydown', event => {
    if (isFormControlTarget(event.target)) return
    const button = keyButtons.get(event.code) ?? numpadButtons.get(event.code)
    if (button === undefined || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    if (!event.repeat) {
      ;(numpadButtons.has(event.code) ? pressedKeys2 : pressedKeys).set(event.code, button)
      if (event.isTrusted) void gameAudio.activate().catch(error => console.error('Could not activate game audio', error))
    }
  })
  window.addEventListener('keyup', event => {
    pressedKeys.delete(event.code)
    pressedKeys2.delete(event.code)
  })
  window.addEventListener('keydown', event => {
    if (event.repeat || event.altKey || event.metaKey) return
    if (isFormControlTarget(event.target)) {
      if (event.code === 'Escape' && event.target instanceof HTMLElement) event.target.blur()
      return
    }
    if (event.code === 'KeyR' && !event.ctrlKey) {
      event.preventDefault()
      stopMovie()
      game.reset()
      inputHistory.recordReset()
      return
    }
    if (event.code === 'KeyM' && !event.ctrlKey) {
      event.preventDefault()
      if (event.isTrusted) void gameAudio.activate().catch(() => {})
      movieFileInput?.click()
      return
    }
    if (event.code === 'Escape' && !event.ctrlKey && activeMovie) {
      event.preventDefault()
      stopMovie(`Stopped ${activeMovie.name} at frame ${activeMovie.player.frameIndex}`)
      return
    }
    const slotMatch = /^Digit([1-9])$/.exec(event.code)
    if (slotMatch) {
      const slot = Number(slotMatch[1])
      event.preventDefault()
      if (event.ctrlKey) {
        handleQuickSave(slot)
      } else {
        if (event.isTrusted) void gameAudio.activate().catch(() => {})
        handleQuickLoad(slot)
      }
    }
  })
  window.addEventListener('blur', () => { pressedKeys.clear(); pressedKeys2.clear() })

  let previousFrameTime = performance.now()
  let elapsed = 0

  function loop(now: number): void {
  const effectiveFrameMs = 1000 / (playerConfig.frameRate * playerConfig.playbackSpeed)
  const maxCatchUpFrames = Math.max(5, Math.ceil(5 * playerConfig.playbackSpeed))
  elapsed += Math.min(now - previousFrameTime, maxCatchUpFrames * effectiveFrameMs)
  previousFrameTime = now
  let buttons = 0
  let buttons2 = 0
  for (const button of pressedKeys.values()) buttons |= button
  for (const button of pressedKeys2.values()) buttons2 |= button
  while (elapsed >= effectiveFrameMs) {
    if (activeMovie) {
      const result = activeMovie.player.step(game, gameAudio, {
        onPower: () => coldBootGame(readBootOptions()),
        onReset: () => inputHistory.recordReset(),
      })
      if (result?.ranNmi) {
        inputHistory.recordFrame(result.frame.buttons, result.frame.buttons2)
      }
      if (activeMovie.player.finished) {
        const { name, player } = activeMovie
        activeMovie = undefined
        showStatus(`Movie finished: ${name} (${player.movie.frames.length} frames)`)
      } else {
        updatePlaybackStatus()
      }
    } else {
      game.stepWithAudio(buttons, gameAudio, buttons2)
      inputHistory.recordFrame(buttons, buttons2)
    }
    elapsed -= effectiveFrameMs
  }
  const nextHud = game.displayHud
  if (statusValues.score !== nextHud.score || statusValues.coins !== nextHud.coins
    || statusValues.time !== nextHud.time || statusValues.levelNumber !== nextHud.levelNumber
    || statusValues.worldNumber !== nextHud.worldNumber || statusValues.playerName !== nextHud.playerName) {
    statusValues = nextHud
    renderStatusBar(statusBar, statusValues)
  }
  renderGame()
  updateRegisterReadout()
  requestAnimationFrame(loop)
}

function renderGame(): void {
  const card = game.visibleIntermissionCard
  const playfield = game.visiblePlayfield
  if (playfield === undefined && game.screen !== 'title' && card === undefined) {
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    return
  }
  if (game.screen === 'title' && playfield === undefined) {
    if (displayedScreen !== 'title' || displayedPlayers !== game.numberOfPlayers
      || displayedTopScore !== game.topScore) {
      renderTitleScreen(lifeScreen, game.numberOfPlayers, game.topScore, titleBackground)
      displayedScreen = 'title'
      displayedPlayers = game.numberOfPlayers
      displayedTopScore = game.topScore
    }
    titlePalettes.bg[3][1] = game.titlePalette3Color
    renderBackground(ctx, lifeScreen, titlePalettes, 0, hud)
    renderSmallMario(ctx, 40, 176 + SMALL_PLAYER_SPRITE_Y_OFFSET, titlePalettes, 'standing')
    return
  }
  if (card !== undefined) {
    const twoPlayerName = game.intermissionPlayerName
    if (displayedLives !== game.lives || displayedScreen !== card || displayedLevel !== game.levelNumber
      || displayedWorld !== game.worldNumber || displayedPlayerName !== twoPlayerName) {
      renderLifeScreen(lifeScreen, game.lives, card === 'timeUp', game.levelNumber, game.worldNumber, twoPlayerName)
      displayedLives = game.lives
      displayedScreen = card
      displayedLevel = game.levelNumber
      displayedWorld = game.worldNumber
      displayedPlayerName = twoPlayerName
    }
    renderBackground(ctx, lifeScreen, lifePalettes, 0, hud)
    if (game.visibleIntermissionPlayer) {
      renderSmallMario(ctx, 0x60, 0x68, game.isLuigi ? lifeLuigiPalettes : lifePalettes, 'standing')
    }
    return
  }

  const attempt = game.playfieldAttempt
  const { area, world, backgroundScrollX: scrollX, enemySprites, fireballDraw, bubbleSprites, blockObjects, flagpoleSprite,
    uploadedCastleFlagSprites: castleFlagSprites, uploadedFireworkSprites: fireworkSprites,
    powerUpSprite, pickupScoreSprite, enemyScoreSprites, jumpingCoinSprites, hammerSprites, hammerOamWrites,
    backgroundPalette3Color, backgroundPalette3Rotated,
    spriteCastleEndTask: castleEndTask,
    axeSpriteUploadEmpty } = attempt
  const nextPaletteKey = paletteKeyFor(attempt)
  if (nextPaletteKey !== displayedPaletteKey) {
    displayedPaletteKey = nextPaletteKey
    playfieldPalettes = resolvePlayfieldPalettes(attempt)
  }
  const { palettes, fieryPalettes, luigiPalettes } = playfieldPalettes
  applyBackgroundPalette3Rotation(palettes, area.areaType, backgroundPalette3Color, backgroundPalette3Rotated)
  const backgroundOccludes = (x: number, y: number) => y < hud.tileRows * 8
    ? isBackgroundPixelOpaque(statusBar, x, y)
    : isBackgroundPixelOpaque(world, x + scrollX, y)
  const background = renderBackground(ctx, world, palettes, scrollX, hud)
  if (axeSpriteUploadEmpty || playfield !== 'full') return
  const { artwork: player, x: spriteX, y: playerDrawY, behindBackground: playerBehindBackground,
    palette: playerPalette } = attempt.playerSprite
  const occludeWinningSprite = restoreOccludedBackground(ctx, background, backgroundOccludes)
  const layers: SpriteLayer[] = []
  const enemyScores = castleEndTask === undefined ? enemyScoreSprites.map(popup => ({
    popup, oamOffset: attempt.enemies.scorePopupOamOffset(popup),
  })) : []
  const pickupScore = castleEndTask === undefined ? pickupScoreSprite : undefined
  const scoreWrites = enemyScores.flatMap(({ oamOffset }) => oamOffset === undefined ? [] : [oamOffset])
  if (pickupScore?.oamOffset !== undefined) scoreWrites.push(pickupScore.oamOffset)
  const laterEnemyWrites = castleEndTask === undefined ? [...hammerOamWrites, ...scoreWrites] : []
  const flagpole = castleEndTask === undefined ? flagpoleSprite : undefined
  const flagTiles = flagpole ? composeFlagpoleTiles(flagpole) : []
  const flagWriteEnd = flagpole ? flagpole.oamOffset + 4 * (flagTiles.length || 6) : 0
  const flagOverwrites = (address: number) =>
    flagpole !== undefined && address >= flagpole.oamOffset && address < flagWriteEnd
  const enemyTileReplaced = (address: number | undefined) =>
    laterEnemyWrites.some(base => address === base || address === base + 4)
  const enemyTileSurvives = (address: number) => !enemyTileReplaced(address) && !flagOverwrites(address)
  const castleFlagTiles = castleEndTask === undefined
    ? castleFlagSprites.flatMap(composeCastleFlagTiles).filter(({ oamOffset }) => enemyTileSurvives(oamOffset))
    : []
  const fireballs = castleEndTask === undefined ? fireballDraw.sprites : []
  const bubbles = castleEndTask === undefined ? bubbleSprites : []
  const block = castleEndTask === undefined ? blockObjects.sprite : undefined
  const chunks = castleEndTask === undefined ? blockObjects.chunks : []
  const powerUp = castleEndTask === undefined ? powerUpSprite : undefined
  const powerUpReplacedPairs = pickupScore?.oamOffset === powerUp?.oamOffset && powerUp?.oamOffset !== undefined
    ? [...hammerOamWrites, powerUp.oamOffset] : hammerOamWrites
  const powerUpTiles = powerUp ? composePowerUpTiles(powerUp.x, powerUp.y, powerUp.oamOffset).filter(({ oamOffset, index }) =>
    oamOffset === undefined || (!powerUpReplacedPairs.includes(oamOffset - 4 * (index & 1)) && !flagOverwrites(oamOffset))) : []
  const bursts = fireballs.flatMap(sprite =>
    sprite.kind === 'explosion' && sprite.oamOffset !== undefined
      ? [{ x: sprite.x - fireballDraw.scrollX, y: sprite.y, frame: sprite.frame, oamOffset: sprite.oamOffset }]
      : [])
  if (castleEndTask === undefined) bursts.unshift(...fireworkSprites)
  const explosionTiles = bursts.flatMap(burst => Array.from({ length: 4 }, (_, index) => ({
    burst, index, oamOffset: burst.oamOffset + 4 * index, y: explosionTileY(burst.y, index),
  }))).filter(({ oamOffset }) => enemyTileSurvives(oamOffset))
  const spriteBankY = (enemy: typeof enemySprites[number]) => enemy.bowserDisguise === undefined
    ? attempt.enemies.normalSpriteOamY(enemy) : bowserDisguiseBankY(enemy.y, enemy.bowserDisguise)
  const linkedTileSurvives = (enemy: typeof enemySprites[number], address: number) =>
    !attempt.linkedTileOwners.has(address) || attempt.linkedTileOwners.get(address) === enemy
  const normalEntries = enemySprites.flatMap(enemy => {
    const base = attempt.enemies.spriteOamOffset(enemy)
    const y = spriteBankY(enemy)
    if (base === undefined || y === undefined || (castleEndTask === 'bridgeCollapse' && !enemy.bowserPose)) return []
    const offscreenY = enemy.bowserPose ? bowserHalfOffscreenY(y, enemy.bowserPose, enemy.flipV)
      : enemy.bowserDisguise === undefined ? y : enemy.y
    return normalEnemyEntries(base, enemy.x, y, laterEnemyWrites, offscreenY, enemy.bowserPose !== undefined)
      .filter(({ oamOffset }) => linkedTileSurvives(enemy, oamOffset))
  })
  const firebarTileSurvives = (address: number): boolean =>
    enemyTileSurvives(address)
    && !attempt.specialBankWrites.some(base => address >= base && address < base + 24)
    && !(castleEndTask === undefined && castleFlagSprites.some(({ oamOffset }) => address >= oamOffset && address < oamOffset + 16))
    && (powerUp?.oamOffset === undefined || !powerUpOverwritesOam(powerUp.x, powerUp.y, powerUp.oamOffset, address))
  const firebarParts = (enemy: typeof enemySprites[number]) => {
    const { x, y, firebar } = enemy
    if (!firebar || castleEndTask === 'bridgeCollapse') return []
    return [{ x, y, oamOffset: firebar.pivotOamOffset }, ...firebar.segments]
  }
  const firebarTiles = (enemy: typeof enemySprites[number]) => firebarParts(enemy)
    .filter(({ oamOffset }) => oamOffset === undefined
      || (linkedTileSurvives(enemy, oamOffset) && firebarTileSurvives(oamOffset)))
  const flameTiles = (enemy: typeof enemySprites[number], base: number | undefined) =>
    !enemy.bowserFlame || castleEndTask === 'bridgeCollapse' ? [] : [0, 1, 2].flatMap(segment => {
      const oamOffset = base === undefined ? undefined : base + 4 * segment
      return bowserFlameTileX(enemy.x, segment) !== undefined && (oamOffset === undefined
        || (linkedTileSurvives(enemy, oamOffset) && enemyTileSurvives(oamOffset)))
        ? [{ segment, oamOffset, y: enemy.y & 0xff }] : []
    })
  const platformTiles = (enemy: typeof enemySprites[number], base: number | undefined) =>
    enemy.platformTiles === undefined || castleEndTask === 'bridgeCollapse' ? []
      : composePlatformTiles(enemy.x, enemy.y, enemy.platformTiles, base)
        .filter(({ oamOffset }) => oamOffset === undefined || (enemyTileSurvives(oamOffset)
          && linkedTileSurvives(enemy, oamOffset)))
  const vineTiles = (enemy: typeof enemySprites[number], base: number | undefined) =>
    enemy.vineHeight === undefined || castleEndTask === 'bridgeCollapse' ? []
      : composeVineTiles(enemy.x, enemy.y, enemy.vineHeight, enemy.linkedVine === true, base, enemy.vineTailOamOffset, enemy.vineStartY)
        .filter(({ oamOffset }) => oamOffset === undefined || (enemyTileSurvives(oamOffset)
          && linkedTileSurvives(enemy, oamOffset)))
  const admitted = evaluateSpriteScanlines([
    SPRITE_ZERO_ENTRY, ...playerSpriteEntries(playerDrawY, player.isSpriteVisible), ...normalEntries, ...flagTiles, ...castleFlagTiles, ...explosionTiles,
    ...fireballs.flatMap(({ kind, oamOffset, y }) =>
      kind === 'fireball' && oamOffset !== undefined ? [{ oamOffset, y: y & 0xff }] : []),
    ...bubbles.flatMap(({ oamOffset, y }) => oamOffset === undefined ? [] : [{ oamOffset, y }]),
    ...(block ? composeSpriteQuad(block.x, block.y, block.oamOffset).flatMap(({ oamOffset, y }) =>
      oamOffset === undefined ? [] : [{ oamOffset, y }]) : []),
    ...chunks.flatMap(({ oamOffset, y }) => oamOffset === undefined ? [] : [{ oamOffset, y }]),
    ...powerUpTiles.flatMap(({ oamOffset, y }) => oamOffset === undefined ? [] : [{ oamOffset, y }]),
    ...enemySprites.flatMap(enemy => firebarTiles(enemy).flatMap(({ oamOffset, y }) =>
      oamOffset === undefined ? [] : [{ oamOffset, y }])),
    ...enemySprites.flatMap(enemy => flameTiles(enemy, attempt.enemies.spriteOamOffset(enemy)).flatMap(({ oamOffset, y }) =>
      oamOffset === undefined ? [] : [{ oamOffset, y }])),
    ...enemySprites.flatMap(enemy => platformTiles(enemy, attempt.enemies.spriteOamOffset(enemy)).flatMap(({ oamOffset, y }) =>
      oamOffset === undefined ? [] : [{ oamOffset, y }])),
    ...enemySprites.flatMap(enemy => vineTiles(enemy, attempt.enemies.spriteOamOffset(enemy)).flatMap(({ oamOffset, y }) =>
      oamOffset === undefined ? [] : [{ oamOffset, y }])),
    ...enemyScores.flatMap(({ popup, oamOffset }) => spritePairEntries(oamOffset, popup.y)),
    ...(pickupScore ? spritePairEntries(pickupScore.oamOffset, pickupScore.y) : []),
    ...(castleEndTask === undefined ? jumpingCoinSprites.flatMap(coin =>
      spritePairEntries(coin.oamOffset, coin.y, coin.y + (coin.spinFrame === undefined ? 0 : 8))) : []),
    ...(castleEndTask === undefined ? hammerSprites.flatMap(hammer =>
      spritePairEntries(hammer.oamOffset, ...hammerTileYs(hammer.y, hammer.pose))
        .filter(({ oamOffset }) => !flagOverwrites(oamOffset))) : []),
  ], playerConfig.maxSpritesPerScanline)
  const tileScanlines = (offset: number | undefined) => offset === undefined ? undefined : admitted[offset >> 2]
  const pairScanlines = (offset: number | undefined) =>
    offset === undefined ? undefined : [admitted[offset >> 2], admitted[(offset + 4) >> 2]] as const
  if (castleEndTask === undefined) {
    for (const tile of flagTiles) layers.push({
      oamOffset: tile.oamOffset,
      paint: () => renderFlagpoleTile(ctx, tile, palettes, admitted[tile.oamOffset >> 2]),
    })
    for (const tile of castleFlagTiles) layers.push({
      oamOffset: tile.oamOffset,
      paint: () => renderCastleFlagTile(ctx, tile, palettes, occludeWinningSprite, admitted[tile.oamOffset >> 2]),
    })
    for (const { burst, index, oamOffset } of explosionTiles) layers.push({
      oamOffset,
      paint: () => renderExplosionTile(ctx, burst.x, burst.y, burst.frame, palettes, index, admitted[oamOffset >> 2]),
    })
    for (const fireball of fireballs) {
      const { oamOffset } = fireball
      if (fireball.kind === 'explosion' && oamOffset !== undefined) continue
      layers.push({
        oamOffset,
        paint: () => renderFireball(ctx, fireball, fireballDraw.scrollX, palettes, tileScanlines(oamOffset)),
      })
    }
    for (const bubble of bubbles) layers.push({
      oamOffset: bubble.oamOffset,
      paint: () => renderAirBubble(ctx, bubble.x, bubble.y, palettes, tileScanlines(bubble.oamOffset)),
    })
    for (const hammer of hammerSprites) {
      const offset = hammer.oamOffset
      const tiles = offset === undefined ? 3 : Number(!flagOverwrites(offset)) | (Number(!flagOverwrites(offset + 4)) << 1)
      if (tiles !== 0) layers.push({
        oamOffset: offset === undefined || (tiles & 1) !== 0 ? offset : offset + 4,
        paint: () => renderHammer(ctx, hammer.x, hammer.y, palettes, hammer.pose, tiles, pairScanlines(offset)),
      })
    }
  }
  const paintEnemy = (enemy: typeof enemySprites[number], oamRows = 7, occluded?: (x: number, y: number) => boolean) => {
    if (enemy.bowserPose) {
      renderBowserHalf(ctx, enemy.x, enemy.y, palettes, enemy.bowserPose, enemy.flipH, enemy.flipV, oamRows, occluded)
    } else if (enemy.bowserDisguise !== undefined) {
      renderBowserDisguise(ctx, enemy.x, enemy.y, palettes, enemy.bowserDisguise, enemy.flipH, oamRows, occluded)
    } else if (enemy.podoboo) {
      renderPodoboo(ctx, enemy.x, enemy.y, palettes, enemy.flipV, oamRows, occluded)
    } else if (enemy.bulletBill) {
      const behind = enemy.bulletBill.behindBackground
      renderBulletBill(ctx, enemy.x, enemy.y, palettes, enemy.flipH, behind
        ? (x, y) => occluded?.(x, y) === true || occludeWinningSprite(x, y)
        : occluded, oamRows)
    } else if (enemy.fishFrame !== undefined) {
      renderCheepCheep(ctx, enemy.x, enemy.y, palettes, enemy.fishFrame, enemy.flipH, enemy.flipV, enemy.greyFish, oamRows, occluded)
    } else if (enemy.bloober) {
      renderBloober(ctx, enemy.x, enemy.y, palettes, enemy.bloober === 'extended', enemy.flipV, oamRows, occluded)
    } else if (enemy.lakitu) {
      renderLakitu(ctx, enemy.x, enemy.y, palettes, enemy.lakitu === 'ducked', enemy.flipH, enemy.flipV, oamRows, occluded)
    } else if (enemy.spiny) {
      renderSpiny(ctx, enemy.x, enemy.y, palettes, enemy.spiny.egg, enemy.spiny.alternate, enemy.flipH, enemy.flipV, oamRows, occluded)
    } else if (enemy.dummy) {
      renderDummyEnemy(ctx, enemy.x, enemy.y, palettes, enemy.dummy, enemy.flipH, enemy.flipV === true, oamRows,
        (x, y) => occluded?.(x, y) === true || occludeWinningSprite(x, y))
    } else if (enemy.hammerBro) {
      renderHammerBro(ctx, enemy.x, enemy.y, palettes, enemy.hammerBro, enemy.flipH, oamRows, occluded)
    } else if (enemy.castleRescue) {
      renderCastleRescue(ctx, enemy.x, enemy.y, palettes, enemy.castleRescue, oamRows, occluded)
    } else if (enemy.jumpspringFrame !== undefined) {
      renderJumpspring(ctx, enemy.x, enemy.y, palettes, enemy.jumpspringFrame, oamRows, occluded)
    } else if (enemy.piranhaFrame !== undefined) {
      renderPiranhaPlant(ctx, enemy.x, enemy.y, palettes, enemy.piranhaFrame,
        (x, y) => occluded?.(x, y) === true || occludeWinningSprite(x, y), enemy.flipV, oamRows)
    } else if (enemy.koopa) {
      renderKoopa(ctx, enemy.x, enemy.y, palettes, enemy.koopa, enemy.flipH, enemy.red, enemy.buzzy, oamRows, occluded)
    } else if (enemy.flattened) {
      renderFlattenedGoomba(ctx, enemy.x, enemy.y, palettes, oamRows, occluded)
    } else {
      renderEnemySprite(ctx, enemy.x, enemy.y, palettes, GoombaPose, 3, enemy.flipH, enemy.flipV, oamRows, occluded)
    }
  }
  for (const enemy of enemySprites) {
    if (castleEndTask === 'bridgeCollapse' && !enemy.bowserPose) continue
    if (enemy.firebar) {
      const { alternate } = enemy.firebar
      for (const { x, y, oamOffset } of firebarTiles(enemy)) layers.push({
        oamOffset,
        paint: () => renderFireballTile(ctx, x, y, palettes, alternate, enemy.flipH, tileScanlines(oamOffset)),
      })
      continue
    }
    const offset = attempt.enemies.spriteOamOffset(enemy)
    if (enemy.bowserFlame) {
      for (const { segment, oamOffset, y } of flameTiles(enemy, offset)) layers.push({
        oamOffset,
        paint: () => renderBowserFlameTile(ctx, enemy.x, y, palettes, segment, enemy.flipV, tileScanlines(oamOffset)),
      })
    } else if (enemy.platformTiles !== undefined) {
      const cloud = enemy.platformTiles !== 3 && area.header.cloudTypeOverride !== 0
      for (const { x, y, oamOffset } of platformTiles(enemy, offset)) layers.push({
        oamOffset,
        paint: () => renderPlatformTile(ctx, x, y, palettes, cloud, tileScanlines(oamOffset)),
      })
    } else if (enemy.vineHeight !== undefined) {
      for (const { x, y, index, oamOffset } of vineTiles(enemy, offset)) layers.push({
        oamOffset,
        paint: () => renderVineTile(ctx, x, y, index, palettes, occludeWinningSprite, tileScanlines(oamOffset)),
      })
    } else if (offset === undefined) layers.push({ paint: () => paintEnemy(enemy) })
    else {
      const bankY = spriteBankY(enemy)
      const occluded = bankY === undefined ? undefined : (x: number, y: number) => {
        const relativeY = enemy.bowserPose ? (y - bankY) & 0xff : y - bankY
        const entry = (offset >> 2) + 2 * (relativeY >> 3) + Number(x >= enemy.x + 8)
        return y < 0 || (admitted[entry] & (1 << (relativeY & 7))) === 0
          || !linkedTileSurvives(enemy, entry * 4)
      }
      queueSpriteRows(layers, offset, laterEnemyWrites, rows => paintEnemy(enemy, rows, occluded))
    }
  }
  if (castleEndTask === undefined) {
    for (const { popup, oamOffset } of enemyScores) layers.push({
      oamOffset,
      paint: () => renderScorePopup(ctx, popup, palettes, pairScanlines(oamOffset)),
    })
    if (powerUp) {
      const { x, y, flowerPalette, starPalette, behindBackground, extraLife, oamOffset } = powerUp
      const occluded = behindBackground ? occludeWinningSprite : undefined
      const scanlines = oamOffset === undefined ? undefined : new Uint8Array(4)
      if (scanlines) for (const tile of powerUpTiles) {
        if (tile.oamOffset !== undefined) scanlines[tile.index] = admitted[tile.oamOffset >> 2]
      }
      const paint = (rows?: number) => {
        if (flowerPalette !== undefined) renderFireFlower(ctx, x, y, palettes, flowerPalette, occluded, rows, scanlines)
        else if (starPalette !== undefined) renderPowerUpStar(ctx, x, y, palettes, starPalette, occluded, rows, scanlines)
        else renderMushroom(ctx, x, y, palettes, extraLife === true, occluded, rows, scanlines)
      }
      if (oamOffset === undefined) layers.push({ paint })
      else queueSpriteRows(layers, oamOffset, powerUpReplacedPairs, paint, 2)
    }
    if (pickupScore) layers.push({
      oamOffset: pickupScore.oamOffset,
      paint: () => renderScorePopup(ctx, pickupScore, palettes, pairScanlines(pickupScore.oamOffset)),
    })
    if (block) {
      const base = block.oamOffset
      const rows = base === undefined ? undefined : admitted.subarray(base >> 2, (base >> 2) + 4)
      layers.push({
        oamOffset: base,
        paint: () => renderBlockBounce(ctx, block.x, block.y, palettes, block.used, area.areaType === AreaType.Ground, rows),
      })
    }
    for (const chunk of chunks) {
      layers.push({
        oamOffset: chunk.oamOffset,
        paint: () => renderBrickChunk(ctx, chunk.screenX, chunk.y, palettes, chunk.flipH, chunk.flipV, chunk.endOfLevel,
          tileScanlines(chunk.oamOffset)),
      })
    }
    for (const coin of jumpingCoinSprites) {
      layers.push({
        oamOffset: coin.oamOffset,
        paint: () => renderJumpingCoin(ctx, coin.x, coin.y, palettes, coin.spinFrame, pairScanlines(coin.oamOffset)),
      })
    }
  }
  paintSpriteLayers(layers)
  const spriteY = playerDrawY + SMALL_PLAYER_SPRITE_Y_OFFSET
  if (player.isSpriteVisible) {
    const size = player.sizePose
    const playerPalettes = player.usesFieryPalette ? fieryPalettes : game.isLuigi ? luigiPalettes : palettes
    const occluded = playerBehindBackground ? occludeWinningSprite : undefined
    if (player.isDying) {
      renderMarioKilled(ctx, spriteX, spriteY, playerPalettes, playerPalette, occluded)
    } else if (player.shrinkSwimPose !== undefined) {
      renderSwimmingMario(ctx, spriteX, playerDrawY, playerPalettes, player.shrinkSwimPose === 'big', 0,
        undefined, player.spriteFlipH, playerPalette, 0, occluded)
    } else if (size === 'intermediate') {
      renderBigMario(ctx, spriteX, playerDrawY, playerPalettes, size, player.spriteFlipH, playerPalette, 0, occluded)
    } else if (player.swimFrame !== undefined) {
      renderSwimmingMario(ctx, spriteX, playerDrawY, playerPalettes, size === 'big',
        player.swimFrame, player.swimKickColumn, player.spriteFlipH, playerPalette, player.throwingRows, occluded)
    } else if (size === 'big') {
      renderBigMario(ctx, spriteX, playerDrawY, playerPalettes,
        player.bigPose, player.spriteFlipH, playerPalette, player.throwingRows, occluded)
    } else {
      renderSmallMario(ctx, spriteX, spriteY, playerPalettes, player.pose, player.spriteFlipH, playerPalette, occluded)
    }
  }
}

  loop(previousFrameTime)
}

function showRomError(message: string): void {
  if (!romError) return
  romError.textContent = message
  romError.hidden = false
}

function clearRomError(): void {
  if (!romError) return
  romError.textContent = ''
  romError.hidden = true
}

async function handleRomFile(file: File): Promise<void> {
  clearRomError()
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    loadRomData(bytes)
    startGame(true)
  } catch (error) {
    showRomError(error instanceof Error ? error.message : 'Failed to load ROM file.')
  }
}

function bindManualRomUpload(): void {
  if (romOverlay) romOverlay.hidden = false
  romUploadButton?.addEventListener('click', () => romFileInput?.click())
  romFileInput?.addEventListener('change', () => {
    const file = romFileInput.files?.[0]
    romFileInput.value = ''
    if (file) void handleRomFile(file)
  })
  gameContainer?.addEventListener('dragover', event => {
    if (started) return
    event.preventDefault()
    gameContainer.classList.add('drag-over')
  })
  gameContainer?.addEventListener('dragleave', () => {
    gameContainer.classList.remove('drag-over')
  })
  gameContainer?.addEventListener('drop', event => {
    if (started) return
    event.preventDefault()
    gameContainer.classList.remove('drag-over')
    const file = event.dataTransfer?.files?.[0]
    if (file) void handleRomFile(file)
  })
}

async function tryLoadDefaultRom(): Promise<boolean> {
  try {
    const response = await fetch(defaultRomUrl)
    if (!response.ok) return false
    const bytes = new Uint8Array(await response.arrayBuffer())
    loadRomData(bytes)
    return true
  } catch {
    return false
  }
}

async function bootstrap(): Promise<void> {
  if (await tryLoadDefaultRom()) {
    startGame()
    return
  }
  bindManualRomUpload()
}

void bootstrap()
