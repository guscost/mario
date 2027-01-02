/**
 * Browser entrypoint: loads `smb.nes` (automatically or via file upload / drag-and-drop),
 * wires keyboard/numpad/touch joypads, quicksaves, `.fm2`/`.bk2` movie playback, and hardware
 * parameter controls, and drives the 256x240 canvas + Web Audio loop via `FrameRenderer`.
 */
import { resolveAreaData } from './areaPointer'
import {
  attachIosSwitchHapticOverlay,
  clampFloat,
  clampInt,
  DEFAULT_PRNG_SEED_HEX,
  isFormControlTarget,
  mapKeyCodeToJoypad,
  mapTouchButtonName,
  PAL_FRAME_RATE,
  resolveActionClusterTouch,
  resolveDpadTouch,
} from './browserInput'
import {
  A_Button,
  B_Button,
  Down_Dir,
  Left_Dir,
  MinusWorld,
  Right_Dir,
  Up_Dir,
} from './constants/gameConstants'
import { INTERVAL_TIMER_RELOAD, NTSC_FRAME_RATE } from './constants/gameTimers'
import { areaMusicTracks, eventMusicTracks } from './constants/musicData'
import { FrameRenderer } from './frameRenderer'
import { createFrameSink } from './frameSink'
import { GameAudio } from './gameAudio'
import { createGlitchToggles, type GlitchToggles } from './glitches'
import { MoviePlayer, parseMovieFile, type Movie, type MoviePlaybackOptions } from './movie'
import { InputHistory, loadQuicksaveSlot, replayQuicksave, saveQuicksaveSlot } from './quicksave'
import { clearCachedRom, loadCachedRom, loadRomData, loadRomDataWithPatch, saveCachedRom } from './romLoader'
import {
  formatRandomRegisterHex,
  parseRandomRegisterHex,
  WorldOneGame,
  type PowerOnBootOptions,
} from './worldOneGame'

const canvas = document.getElementById('game')! as HTMLCanvasElement
const frameSink = createFrameSink(canvas)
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
const paramCacheRom = document.getElementById('param-cache-rom') as HTMLInputElement | null
const paramGlitchCollisionProbeSpillover = document.getElementById('param-glitch-collision-probe-spillover') as HTMLInputElement | null
const paramGlitchVineTeleport = document.getElementById('param-glitch-vine-teleport') as HTMLInputElement | null
const paramGlitchMoonwalking = document.getElementById('param-glitch-moonwalking') as HTMLInputElement | null
const paramGlitchMinusWorld = document.getElementById('param-glitch-minus-world') as HTMLInputElement | null
const paramGlitchSmallFireMario = document.getElementById('param-glitch-small-fire-mario') as HTMLInputElement | null
const paramGlitchWallJumps = document.getElementById('param-glitch-wall-jumps') as HTMLInputElement | null
const paramGlitchFlagpoleGlitch = document.getElementById('param-glitch-flagpole-glitch') as HTMLInputElement | null
const paramGlitchAlternatingFrameCollisions = document.getElementById('param-glitch-alternating-frame-collisions') as HTMLInputElement | null
const paramGlitchFrameRule21 = document.getElementById('param-glitch-frame-rule-21') as HTMLInputElement | null
const paramGlitchVramBufferContention = document.getElementById('param-glitch-vram-buffer-contention') as HTMLInputElement | null
const paramGlitchNmiLagFrames = document.getElementById('param-glitch-nmi-lag-frames') as HTMLInputElement | null
const glitchToggleInputs = [
  paramGlitchCollisionProbeSpillover,
  paramGlitchVineTeleport,
  paramGlitchMoonwalking,
  paramGlitchMinusWorld,
  paramGlitchSmallFireMario,
  paramGlitchWallJumps,
  paramGlitchFlagpoleGlitch,
  paramGlitchAlternatingFrameCollisions,
  paramGlitchFrameRule21,
  paramGlitchVramBufferContention,
  paramGlitchNmiLagFrames,
]
const paramApplyBoot = document.getElementById('param-apply-boot') as HTMLButtonElement | null
const paramReplayMovie = document.getElementById('param-replay-movie') as HTMLButtonElement | null
const paramResetDefaults = document.getElementById('param-reset-defaults') as HTMLButtonElement | null
const patchUploadButton = document.getElementById('patch-upload-button') as HTMLButtonElement | null
const patchFileInput = document.getElementById('patch-file-input') as HTMLInputElement | null
const fullscreenToggleBtn = document.getElementById('fullscreen-toggle') as HTMLButtonElement | null
const fullscreenEnterIcon = fullscreenToggleBtn?.querySelector<SVGElement>('[data-fullscreen-icon="enter"]') ?? null
const fullscreenExitIcon = fullscreenToggleBtn?.querySelector<SVGElement>('[data-fullscreen-icon="exit"]') ?? null
const touchControlsEl = document.getElementById('touch-controls')
const touchDpadEl = document.getElementById('touch-dpad')
const touchAbEl = document.getElementById('touch-ab')
const touchBEl = document.getElementById('touch-b')
const touchAEl = document.getElementById('touch-a')
const hapticTriggerEl = document.getElementById('haptic-trigger') as HTMLLabelElement | null
const stageEl = document.querySelector<HTMLElement>('.stage')

// Mount trusted <label><input type="checkbox" switch></label> overlays on iOS 17.4+ Safari
// so direct finger taps forward an `isTrusted === true` toggle to the Taptic Engine.
for (const el of document.querySelectorAll<HTMLElement>(
  '.ab-btn, .meta-btn, .dpad-arm, .btn, #fullscreen-toggle',
)) {
  attachIosSwitchHapticOverlay(el)
}

type WebkitFullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null
  webkitExitFullscreen?: () => Promise<void> | void
}

type WebkitFullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void
}

let pseudoFullscreen = false

function getNativeFullscreenElement(): Element | null {
  return document.fullscreenElement ?? (document as WebkitFullscreenDocument).webkitFullscreenElement ?? null
}

function isFullscreenActive(): boolean {
  return getNativeFullscreenElement() !== null || pseudoFullscreen
}

const FULLSCREEN_EXIT_HIDE_DELAY_MS = 2500
let fullscreenExitHideTimeout: ReturnType<typeof window.setTimeout> | undefined

function clearFullscreenExitHideTimer(): void {
  if (fullscreenExitHideTimeout !== undefined) {
    window.clearTimeout(fullscreenExitHideTimeout)
    fullscreenExitHideTimeout = undefined
  }
}

function showFullscreenExitButton(): void {
  if (!fullscreenToggleBtn) return
  clearFullscreenExitHideTimer()
  fullscreenToggleBtn.classList.remove('is-hidden')
  if (!isFullscreenActive()) return
  fullscreenExitHideTimeout = window.setTimeout(() => {
    fullscreenExitHideTimeout = undefined
    fullscreenToggleBtn?.classList.add('is-hidden')
  }, FULLSCREEN_EXIT_HIDE_DELAY_MS)
}

function syncFullscreenUi(): void {
  const active = isFullscreenActive()
  document.body.classList.toggle('is-fullscreen', active)
  if (fullscreenToggleBtn) {
    const label = active ? 'Exit full screen' : 'Enter full screen'
    fullscreenToggleBtn.setAttribute('aria-label', label)
    fullscreenToggleBtn.setAttribute('title', `${label} (F)`)
    fullscreenToggleBtn.setAttribute('aria-pressed', String(active))
  }
  if (fullscreenEnterIcon) fullscreenEnterIcon.style.display = active ? 'none' : ''
  if (fullscreenExitIcon) fullscreenExitIcon.style.display = active ? '' : 'none'
  if (active) {
    showFullscreenExitButton()
  } else {
    clearFullscreenExitHideTimer()
    fullscreenToggleBtn?.classList.remove('is-hidden')
  }
}

async function exitFullscreen(): Promise<void> {
  const nativeEl = getNativeFullscreenElement()
  pseudoFullscreen = false
  if (nativeEl) {
    const doc = document as WebkitFullscreenDocument
    try {
      if (typeof document.exitFullscreen === 'function') {
        await document.exitFullscreen()
      } else if (typeof doc.webkitExitFullscreen === 'function') {
        await doc.webkitExitFullscreen()
      }
    } catch {}
  }
  syncFullscreenUi()
}

async function toggleFullscreen(): Promise<void> {
  if (isFullscreenActive()) {
    await exitFullscreen()
    return
  }
  const root = document.documentElement as WebkitFullscreenElement
  let enteredNative = false
  if (typeof root.requestFullscreen === 'function') {
    try {
      await root.requestFullscreen()
      enteredNative = getNativeFullscreenElement() !== null
    } catch {}
  } else if (typeof root.webkitRequestFullscreen === 'function') {
    try {
      await root.webkitRequestFullscreen()
      enteredNative = getNativeFullscreenElement() !== null
    } catch {}
  }
  if (!enteredNative) {
    // Fallback for browsers without Element Fullscreen API (such as iPhone Safari).
    pseudoFullscreen = true
    window.scrollTo(0, 0)
  }
  syncFullscreenUi()
}

fullscreenToggleBtn?.addEventListener('click', () => {
  void toggleFullscreen()
})
fullscreenToggleBtn?.addEventListener('mouseenter', () => {
  if (isFullscreenActive()) {
    clearFullscreenExitHideTimer()
    fullscreenToggleBtn.classList.remove('is-hidden')
  }
})
fullscreenToggleBtn?.addEventListener('mouseleave', () => {
  if (isFullscreenActive()) showFullscreenExitButton()
})
document.addEventListener('fullscreenchange', syncFullscreenUi)
document.addEventListener('webkitfullscreenchange', syncFullscreenUi)
for (const activityEvent of ['pointermove', 'pointerdown', 'touchstart', 'keydown', 'focusin'] as const) {
  window.addEventListener(activityEvent, () => {
    if (isFullscreenActive()) showFullscreenExitButton()
  }, { passive: true })
}
window.addEventListener('keydown', event => {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey) return
  if (isFormControlTarget(event.target)) return
  if (event.code === 'KeyF') {
    event.preventDefault()
    void toggleFullscreen()
    return
  }
  if (event.code === 'Escape' && pseudoFullscreen) {
    event.preventDefault()
    pseudoFullscreen = false
    syncFullscreenUi()
  }
})

const supportsVibration = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function'
let lastHapticTime = 0

function triggerVibration(durationMs = 12): void {
  if (!supportsVibration) return
  const now = performance.now()
  if (now - lastHapticTime < 24) return
  lastHapticTime = now
  try { navigator.vibrate(durationMs) } catch {}
}

function triggerIosSwitchHaptic(): void {
  if (supportsVibration || !hapticTriggerEl) return
  const now = performance.now()
  if (now - lastHapticTime < 32) return
  lastHapticTime = now
  hapticTriggerEl.click()
}

let activeAudio = new GameAudio()

function unlockAudioOnGesture(event: Event): void {
  if (!event.isTrusted) return
  if (!activeAudio.isRunning) {
    void activeAudio.activate().catch(() => {})
  }
}

for (const type of ['touchend', 'click', 'keydown', 'mousedown', 'touchstart'] as const) {
  window.addEventListener(type, unlockAudioOnGesture, { capture: true, passive: true })
}

document.addEventListener('click', event => {
  if (!event.isTrusted || !(event.target instanceof Element)) return
  // Direct taps on elements with `[data-ios-haptic]` already toggled their own
  // trusted `<label><input type="checkbox" switch></label>` overlay in Safari.
  if (event.target.closest('[data-ios-haptic]')) return
  if (touchControlsEl?.contains(event.target)) {
    triggerIosSwitchHaptic()
    return
  }
  const button = event.target.closest('button')
  if (button && !button.disabled) {
    if (supportsVibration) triggerVibration(10)
    else triggerIosSwitchHaptic()
  }
})

// Prevent selection, context menus, callouts, and pinch-zoom jank during play.
// Avoid calling preventDefault() on pointerdown/touchstart so Mobile Safari
// preserves UserGestureIndicator for Web Audio unlock and switch haptics.
for (const type of ['gesturestart', 'gesturechange', 'gestureend'] as const) {
  document.addEventListener(type, event => event.preventDefault(), { passive: false })
}
stageEl?.addEventListener('selectstart', event => event.preventDefault())
stageEl?.addEventListener('dragstart', event => event.preventDefault())
gameContainer?.addEventListener('contextmenu', event => event.preventDefault())
if (touchControlsEl) {
  touchControlsEl.addEventListener('contextmenu', event => event.preventDefault())
  let touchStartPoint: { x: number; y: number } | undefined
  let didDrag = false
  touchControlsEl.addEventListener('touchstart', event => {
    const t = event.changedTouches[0]
    if (t && event.touches.length === 1) {
      touchStartPoint = { x: t.clientX, y: t.clientY }
      didDrag = false
    }
  }, { passive: true })
  touchControlsEl.addEventListener('touchmove', event => {
    const t = event.touches[0]
    if (t && touchStartPoint && Math.hypot(t.clientX - touchStartPoint.x, t.clientY - touchStartPoint.y) > 8) {
      didDrag = true
      event.preventDefault()
    }
  }, { passive: false })
  touchControlsEl.addEventListener('touchend', event => {
    if (!event.isTrusted) return
    if (event.touches.length === 0) {
      if (didDrag) triggerIosSwitchHaptic()
      touchStartPoint = undefined
      didDrag = false
    }
  }, { passive: true })
}

const scriptSrc = (document.currentScript as HTMLScriptElement | null)?.src
const defaultRomUrl = new URL('smb.nes', scriptSrc || window.location.href).href

let started = false
let currentRomBytes: Uint8Array | undefined
let notifyStatus: ((text: string, options?: { error?: boolean; persist?: boolean }) => void) | undefined

function showGlobalStatus(text: string, options: { error?: boolean; persist?: boolean } = {}): void {
  if (notifyStatus) {
    notifyStatus(text, options)
    return
  }
  if (!statusMessage) return
  statusMessage.textContent = text
  statusMessage.classList.toggle('error', options.error === true)
}

paramCacheRom?.addEventListener('change', () => {
  if (paramCacheRom.checked) {
    if (!currentRomBytes) {
      showGlobalStatus('ROM will be cached in localStorage once loaded')
      return
    }
    try {
      saveCachedRom(currentRomBytes)
      showGlobalStatus('Cached ROM in localStorage')
    } catch (error) {
      paramCacheRom.checked = false
      showGlobalStatus(
        error instanceof Error ? `Could not cache ROM: ${error.message}` : 'Could not cache ROM in localStorage.',
        { error: true },
      )
    }
  } else {
    try {
      clearCachedRom()
      showGlobalStatus('Removed cached ROM from localStorage')
    } catch {}
  }
})

function startGame(activateAudio = false): void {
  if (started) return
  started = true
  if (romOverlay) romOverlay.hidden = true
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur()

  function readGlitchToggles(): GlitchToggles {
    return createGlitchToggles({
      collisionProbeSpillover: paramGlitchCollisionProbeSpillover?.checked ?? true,
      vineTeleport: paramGlitchVineTeleport?.checked ?? true,
      moonwalking: paramGlitchMoonwalking?.checked ?? true,
      minusWorld: paramGlitchMinusWorld?.checked ?? true,
      smallFireMario: paramGlitchSmallFireMario?.checked ?? true,
      wallJumps: paramGlitchWallJumps?.checked ?? true,
      flagpoleGlitch: paramGlitchFlagpoleGlitch?.checked ?? true,
      alternatingFrameCollisions: paramGlitchAlternatingFrameCollisions?.checked ?? true,
      frameRule21: paramGlitchFrameRule21?.checked ?? true,
      vramBufferContention: paramGlitchVramBufferContention?.checked ?? true,
      nmiLagFrames: paramGlitchNmiLagFrames?.checked ?? true,
    })
  }

  const titleArea = resolveAreaData(0, 0)
  let game = new WorldOneGame(titleArea, undefined, readGlitchToggles())
  const renderer = new FrameRenderer(titleArea, game)
  game.screen = 'title'
  let gameAudio = new GameAudio(areaMusicTracks, eventMusicTracks)
  gameAudio.transferAudioContextFrom(activeAudio)
  activeAudio = gameAudio
  if (activateAudio) void gameAudio.activate().catch(() => {})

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
    game.setGlitches(readGlitchToggles())
    if (paramBootFrames && paramBootMode) {
      paramBootFrames.disabled = paramBootMode.value !== 'manual'
    }
  }

  function updateRegisterReadout(): void {
    if (!liveRegistersEl) return
    const moviePart = activeMovie
      ? `Movie: ${activeMovie.player.frameIndex}/${activeMovie.player.movie.frames.length} (boot=${activeMovie.player.resolvedBootFrames}, lag=${activeMovie.player.resolvedAreaInitLagFrames})`
      : 'Movie: idle'
    const worldLabel = game.worldNumber === MinusWorld ? '' : game.worldNumber + 1
    const text = `World ${worldLabel}-${game.levelNumber + 1} · Screen: ${game.screen} · FC($09): ${game.frameCounterValue} · IC($077f): ${game.intervalControlValue} · PRNG: ${game.randomRegisterHex} · ${moviePart}`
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
  notifyStatus = showStatus

  function syncRendererState(): void {
    renderer.syncFromGame(game)
  }

  function coldBootGame(bootOptions: PowerOnBootOptions = readBootOptions()): void {
    const nextGame = new WorldOneGame(titleArea, undefined, readGlitchToggles())
    nextGame.preparePowerOnTitle(bootOptions)
    const nextAudio = new GameAudio(areaMusicTracks, eventMusicTracks)
    nextAudio.setPlaybackSpeed(playerConfig.playbackSpeed)
    nextAudio.transferAudioContextFrom(gameAudio)
    game = nextGame
    gameAudio = nextAudio
    activeAudio = gameAudio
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
      const replayed = replayQuicksave(saved, titleArea, areaMusicTracks, eventMusicTracks, readGlitchToggles())
      replayed.audio.setPlaybackSpeed(playerConfig.playbackSpeed)
      replayed.audio.transferAudioContextFrom(gameAudio)
      game = replayed.game
      gameAudio = replayed.audio
      activeAudio = gameAudio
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
  for (const toggle of glitchToggleInputs) {
    toggle?.addEventListener('change', syncLiveConfigFromInputs)
  }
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
    for (const toggle of glitchToggleInputs) {
      if (toggle) toggle.checked = true
    }
    syncLiveConfigFromInputs()
    showStatus('Restored NES hardware defaults')
  })

  const pressedKeys = new Map<string, number>()
  const pressedKeys2 = new Map<string, number>()
  const activeTouchPointers = new Map<number, { zone: 'dpad' | 'ab' | 'meta'; mask: number }>()
  let touchButtons = 0

  const dpadIndicators: ReadonlyArray<{ el: HTMLElement | null; bit: number }> = [
    { el: touchDpadEl?.querySelector<HTMLElement>('[data-dpad="up"]') ?? null, bit: Up_Dir },
    { el: touchDpadEl?.querySelector<HTMLElement>('[data-dpad="down"]') ?? null, bit: Down_Dir },
    { el: touchDpadEl?.querySelector<HTMLElement>('[data-dpad="left"]') ?? null, bit: Left_Dir },
    { el: touchDpadEl?.querySelector<HTMLElement>('[data-dpad="right"]') ?? null, bit: Right_Dir },
  ]
  const metaButtons = Array.from(
    touchControlsEl?.querySelectorAll<HTMLButtonElement>('.meta-btn[data-touch-button]') ?? [],
  )

  function elementCenter(el: Element): { x: number; y: number } {
    const rect = el.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  }

  function syncTouchState(): void {
    let nextMask = 0
    for (const entry of activeTouchPointers.values()) nextMask |= entry.mask
    const prevMask = touchButtons
    touchButtons = nextMask
    const newlyPressed = nextMask & ~prevMask
    if (newlyPressed !== 0) {
      triggerVibration(prevMask === 0 ? 12 : 8)
    }
    for (const { el, bit } of dpadIndicators) {
      el?.classList.toggle('active', (nextMask & bit) !== 0)
    }
    touchBEl?.classList.toggle('active', (nextMask & B_Button) !== 0)
    touchAEl?.classList.toggle('active', (nextMask & A_Button) !== 0)
    for (const btn of metaButtons) {
      const bit = mapTouchButtonName(btn.dataset.touchButton) ?? 0
      btn.classList.toggle('active', bit !== 0 && (nextMask & bit) !== 0)
    }
  }

  function releaseTouchPointer(pointerId: number): void {
    if (activeTouchPointers.delete(pointerId)) syncTouchState()
  }

  function activateAudioFromGesture(isTrusted: boolean): void {
    if (isTrusted && !gameAudio.isRunning) {
      void gameAudio.activate().catch(error => console.error('Could not activate game audio', error))
    }
  }

  const updateDpad = (event: PointerEvent): void => {
    if (!touchDpadEl) return
    const center = elementCenter(touchDpadEl)
    const mask = resolveDpadTouch(event.clientX - center.x, event.clientY - center.y)
    activeTouchPointers.set(event.pointerId, { zone: 'dpad', mask })
    syncTouchState()
  }

  const updateAb = (event: PointerEvent): void => {
    if (!touchBEl || !touchAEl) return
    const mask = resolveActionClusterTouch(
      { x: event.clientX, y: event.clientY },
      elementCenter(touchBEl),
      elementCenter(touchAEl),
    )
    activeTouchPointers.set(event.pointerId, { zone: 'ab', mask })
    syncTouchState()
  }

  // Track pointer movement/release on `window` rather than calling `setPointerCapture`
  // on parent containers so Mobile Safari does not retarget `pointerup` away from the
  // button's `<label><input type="checkbox" switch></label>` haptic overlay.
  touchDpadEl?.addEventListener('pointerdown', event => {
    updateDpad(event)
  })
  touchAbEl?.addEventListener('pointerdown', event => {
    updateAb(event)
  })
  for (const btn of metaButtons) {
    const bit = mapTouchButtonName(btn.dataset.touchButton)
    if (bit === undefined) continue
    btn.addEventListener('pointerdown', event => {
      activeTouchPointers.set(event.pointerId, { zone: 'meta', mask: bit })
      syncTouchState()
    })
  }
  window.addEventListener('pointermove', event => {
    const entry = activeTouchPointers.get(event.pointerId)
    if (!entry) return
    if (entry.zone === 'dpad') updateDpad(event)
    else if (entry.zone === 'ab') updateAb(event)
  })
  for (const type of ['pointerup', 'pointercancel'] as const) {
    window.addEventListener(type, event => releaseTouchPointer(event.pointerId))
  }

  window.addEventListener('keydown', event => {
    if (isFormControlTarget(event.target)) return
    const mapped = mapKeyCodeToJoypad(event.code)
    if (mapped === undefined || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    if (!event.repeat) {
      ;(mapped.player === 2 ? pressedKeys2 : pressedKeys).set(event.code, mapped.button)
      activateAudioFromGesture(event.isTrusted)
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

  function clearAllInputs(): void {
    pressedKeys.clear()
    pressedKeys2.clear()
    if (activeTouchPointers.size > 0) {
      activeTouchPointers.clear()
      syncTouchState()
    }
  }
  window.addEventListener('blur', clearAllInputs)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearAllInputs()
  })

  let previousFrameTime = performance.now()
  let elapsed = 0

  function loop(now: number): void {
    const effectiveFrameMs = 1000 / (playerConfig.frameRate * playerConfig.playbackSpeed)
    const maxCatchUpFrames = Math.max(5, Math.ceil(5 * playerConfig.playbackSpeed))
    elapsed += Math.min(now - previousFrameTime, maxCatchUpFrames * effectiveFrameMs)
    previousFrameTime = now
    gameAudio.syncRealtimeClock()
    let buttons = touchButtons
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
    renderer.renderToSink(frameSink, game, playerConfig.maxSpritesPerScanline)
    updateRegisterReadout()
    requestAnimationFrame(loop)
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
    currentRomBytes = bytes
    if (paramCacheRom?.checked) {
      try {
        saveCachedRom(bytes)
      } catch {
        paramCacheRom.checked = false
      }
    }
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
    // A patch served next to smb.nes (e.g. "Super Kaizo Bros.ips") is applied
    // on top of the base ROM; a missing or invalid patch falls back to the
    // unpatched ROM rather than blocking boot.
    const patch = await fetchPatchBesideRom()
    if (patch) {
      try {
        loadRomDataWithPatch(bytes, patch)
        currentRomBytes = bytes
        if (paramCacheRom?.checked) {
          try { saveCachedRom(bytes) } catch {}
        }
        return true
      } catch {
        // Fall through to the unpatched ROM.
      }
    }
    loadRomData(bytes)
    currentRomBytes = bytes
    if (paramCacheRom?.checked) {
      try { saveCachedRom(bytes) } catch {}
    }
    return true
  } catch {
    return false
  }
}

async function fetchPatchBesideRom(): Promise<Uint8Array | undefined> {
  try {
    const response = await fetch(new URL('Super Kaizo Bros.ips', scriptSrc || window.location.href).href)
    if (!response.ok) return undefined
    return new Uint8Array(await response.arrayBuffer())
  } catch {
    return undefined
  }
}

async function handlePatchFile(file: File): Promise<void> {
  if (!currentRomBytes) {
    showGlobalStatus('Load a ROM first, then apply a patch on top of it.', { error: true })
    return
  }
  try {
    const patchBytes = new Uint8Array(await file.arrayBuffer())
    loadRomDataWithPatch(currentRomBytes, patchBytes)
    startGame(true)
    showGlobalStatus(`Applied patch: ${file.name}`)
  } catch (error) {
    showGlobalStatus(error instanceof Error ? error.message : 'Failed to apply patch.', { error: true })
  }
}

function bindPatchUpload(): void {
  patchUploadButton?.addEventListener('click', () => patchFileInput?.click())
  patchFileInput?.addEventListener('change', () => {
    const file = patchFileInput.files?.[0]
    patchFileInput.value = ''
    if (file) void handlePatchFile(file)
  })
}

async function bootstrap(): Promise<void> {
  bindPatchUpload()
  const cachedRom = loadCachedRom()
  if (cachedRom) {
    try {
      loadRomData(cachedRom)
      currentRomBytes = cachedRom
      if (paramCacheRom) paramCacheRom.checked = true
      startGame()
      return
    } catch {
      try { clearCachedRom() } catch {}
    }
  }
  if (paramCacheRom) paramCacheRom.checked = false
  if (await tryLoadDefaultRom()) {
    startGame()
    return
  }
  bindManualRomUpload()
}

void bootstrap()
