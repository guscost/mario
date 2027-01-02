/**
 * Top-level NMI frame orchestrator and operating-mode state machine (`NMI`,
 * `OperModeExecutionTree`, `ScreenRoutines`, `GameCoreRoutine`,
 * `VictoryModeSubroutines`, `GameOverMode` in `docs/SMBDIS_ASM.txt`).
 *
 * Coordinates title/demo/world-select screens, 1P/2P save blocks, area
 * preloading, intermission cards, warm/cold resets, PRNG & shared interval
 * clocks, and NMI cycle-overrun estimation across all 8 worlds, delegating
 * active area gameplay to `AreaAttempt` (`src/areaAttempt.ts`).
 */
import {
  AreaAttempt,
  loadWorldTablesData,
  type AreaAttemptOptions,
  type CastleEndTask,
  type CastleFlagDraw,
  type CastleFlagTask,
  type FireballDraw,
  type FireworkBurstDraw,
  type PlayerArtwork,
  type PlayerSprite,
} from './areaAttempt'
import { AreaType } from './areaParser'
import { availableAreaData, findAreaPointer, getAreaDataAddrs, hasAreaData, type AreaDataSources, type ResolvedAreaData } from './areaPointer'
import { GameOverMusic, Sfx_ExtraLife, Silence, type GameSoundCues } from './constants/bitmasks'
import {
  A_Button, B_Button, getHalfwayPage, Hidden1UpCoinAmts, Level1, Level3, MinusWorld,
  OnePlayerGame, Select_Button, Start_Button, TwoPlayerGame, World1, World8,
  type PlayerCount, type PlayerName,
} from './constants/gameConstants'
import { INTERVAL_TIMER_RELOAD } from './constants/gameTimers'
import { ColorRotatePalette } from './constants/palettes'
import { DemoEngine } from './demoScript'
import type { FireballSlotState } from './fireballs'
import type { GameAudio } from './gameAudio'
import { createGlitchToggles, DEFAULT_GLITCH_TOGGLES, type GlitchToggles } from './glitches'
import { DEFAULT_NMI_ESTIMATE_PARAMS, type NmiEstimateParams } from './nmiEstimate'
import { createPlayerSave, transposePlayers, type PlayerSave } from './playerSave'
import { advanceRandomRegister, createRandomRegister } from './randomRegister'
import { renderTitleScreen, type StatusBarValues } from './statusBarRenderer'
import { TopScoreStore } from './topScore'

export {
  AreaAttempt,
  createGlitchToggles,
  DEFAULT_GLITCH_TOGGLES,
  loadWorldTablesData,
  type AreaAttemptOptions,
  type CastleEndTask,
  type CastleFlagDraw,
  type CastleFlagTask,
  type FireballDraw,
  type FireworkBurstDraw,
  type GlitchToggles,
  type PlayerArtwork,
  type PlayerSprite,
}

const INTERMISSION_INTERVALS = 7
const INTERMEDIATE_SETUP_TICKS = 7
const TIME_UP_SETUP_TICKS = 6
const POST_PRELOAD_SCREEN_TASKS = 4
const PAUSE_DEBOUNCE_TICKS = 0x2b
const WORLD_SELECT_DEBOUNCE_TICKS = 0x10
const DEMO_TIMER_RELOAD = 0x18
const TITLE_SETUP_TICKS = 24
const GAME_OVER_SCREEN_TICKS = 0x12
const INTERMEDIATE_SCREEN_TICKS = 0x07

export interface AreaHandoff {
  worldNumber: number
  levelNumber: number
  areaNumber: number
  areaPointer: number
  entrancePage?: number
  pipeExit?: true
  vineEntrance?: true
  cloudReturn?: true
}

export type IntermissionCard = 'areaIntro' | 'timeUp' | 'retry' | 'gameOver'
export type PlayfieldView = 'background' | 'full'
export type GameScreen = 'playing' | 'areaTransition' | 'title' | IntermissionCard

export interface PowerOnBootOptions {
  /** Initial IntervalTimerControl ($077f, 0..20). Hardware default after InitializeGame NMI: 20. */
  intervalControl?: number
  /** Initial FrameCounter ($09, 0..255). Hardware default: 0. */
  frameCounter?: number
  /** Initial 7-byte PseudoRandomBitReg ($07a7-$07ad) before boot NMI shifts. Hardware default: [0xa5,0,0,0,0,0,0]. */
  prngSeed?: Uint8Array
  /** Number of LFSR advances run during boot before the first ScreenRoutines NMI. Hardware default: 1. */
  prngInitialShifts?: number
  /** TitleScreenMode ScreenRoutines + PrimaryGameSetup NMIs before GameMenuRoutine accepts input. Hardware default: 24. */
  titleSetupTicks?: number
  /** Whether World Select (Hard Mode / B-button world select) starts unlocked. Default: false. */
  worldSelectUnlocked?: boolean
}

export function formatRandomRegisterHex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

export function parseRandomRegisterHex(hex: string): Uint8Array | undefined {
  const cleaned = hex.trim().replace(/^0x/i, '').replace(/[\s_-]+/g, '')
  if (!/^[0-9a-f]{14}$/i.test(cleaned)) return undefined
  const bytes = new Uint8Array(7)
  for (let i = 0; i < 7; i++) {
    bytes[i] = Number.parseInt(cleaned.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

export class WorldOneGame {
  lives = 3
  levelNumber = Level1
  screen: GameScreen = 'playing'
  readonly glitches: GlitchToggles
  attempt: AreaAttempt
  private scoreBeforeAttempt = 0
  private coinsBeforeAttempt = 0
  private intermissionIntervals = 0
  private intermissionFrameDelay = 0
  private intervalControl = 0
  private frameCounter = 0
  private readonly randomRegister = createRandomRegister()
  private estimateParams: NmiEstimateParams = { ...DEFAULT_NMI_ESTIMATE_PARAMS }
  private retryPage = 0
  private intermissionSetupTicks = 0
  private uploadedIntermissionCard?: IntermissionCard
  private uploadedPlayfield: PlayfieldView | undefined = 'full'
  private outgoingPlayfieldDisplay?: { attempt: AreaAttempt; hud: StatusBarValues; uploadPending: boolean }
  private areaInitializationSilencePending = false
  private areaInitializedSinceStep = false
  private nmiOverranSinceStep = false
  private areaPreload?: 'pending' | 'loading'
  private postPreloadScreenTicks = 0
  private timeUpExitPending = false
  private gameOverSetupPending = false
  private joypadMenuMask = 0
  private pauseTimer = 0
  private pauseStartGuard = false
  private _paused = false
  private pendingArea?: AreaHandoff
  private castleExitUploadPending = false
  private _worldSelectUnlocked = false
  private _selectedWorld = World1
  private _numberOfPlayers: PlayerCount = OnePlayerGame
  private worldSelectTimer = 0
  private currentWorld = World1
  private areaNumber = 0
  private checkpointArea: ResolvedAreaData
  private _currentPlayer = 0
  private onscreenSave: PlayerSave = createPlayerSave(World1, 0)
  private offscreenSave: PlayerSave = createPlayerSave(World1, 0)
  private readonly topScoreStore = new TopScoreStore()
  private demoTimer = DEMO_TIMER_RELOAD
  private demoEngine?: DemoEngine
  private demoActive = false
  private titleSetupTicks = 0
  private gameOverScreenTimer = 0
  private intermediateScreenTimer = 0
  private continueWorld = World1
  private swappedForRetry = false
  private titleColorRotationIndex = 0
  private _titlePalette3Color: number = ColorRotatePalette[0]
  private fireballSlotStates: FireballSlotState[] = [
    { xPositionFraction: 0, yPositionFraction: 0, yMoveForce: 0 },
    { xPositionFraction: 0, yPositionFraction: 0, yMoveForce: 0 },
  ]

  constructor(
    private readonly initialArea: ResolvedAreaData,
    private readonly areaSources: AreaDataSources = availableAreaData,
    glitches?: Partial<GlitchToggles>,
  ) {
    this.glitches = createGlitchToggles(glitches)
    this.checkpointArea = initialArea
    this.attempt = new AreaAttempt(
      initialArea, 0, true, this.worldNumber, this.areaNumber, this.randomRegister,
      { estimateParams: this.estimateParams, glitches: this.glitches },
    )
  }

  setGlitches(patch: Partial<GlitchToggles>): void {
    Object.assign(this.glitches, patch)
  }

  /**
   * Replaces the NMI cycle-estimate parameters. The live attempt picks them
   * up immediately: subsystems report work counts and the attempt prices
   * them at evaluation time, so no subsystem state needs rebuilding.
   */
  setEstimateParams(params: NmiEstimateParams): void {
    this.estimateParams = params
    this.attempt.estimateParams = params
  }

  /** Reset: warm boot preserves the top score; everything else restarts at the title screen. */
  reset(): void {
    this.topScoreStore.reset()
    this._worldSelectUnlocked = false
    this._selectedWorld = World1
    this.worldSelectTimer = 0
    this.gameOverScreenTimer = 0
    this.intermediateScreenTimer = 0
    this.continueWorld = World1
    this.resetTitle()
  }

  get worldNumber(): number {
    return this.currentWorld
  }

  get currentAreaNumber(): number {
    return this.areaNumber
  }

  get worldSelectUnlocked(): boolean {
    return this._worldSelectUnlocked
  }

  get selectedWorld(): number {
    return this._selectedWorld
  }

  get numberOfPlayers(): PlayerCount {
    return this._numberOfPlayers
  }

  /** Top score shown on the title screen (UpdateTopScore, run every NMI). */
  get topScore(): number {
    return this.topScoreStore.value
  }

  get currentPlayer(): number {
    return this._currentPlayer
  }

  get isLuigi(): boolean {
    return this._currentPlayer === 1
  }

  get demoTimerRemaining(): number {
    return this.demoTimer
  }

  get inDemo(): boolean {
    return this.demoActive
  }

  get continueWorldNumber(): number {
    return this.continueWorld
  }

  get onscreenPlayerSave(): Readonly<PlayerSave> {
    return this.onscreenSave
  }

  get offscreenPlayerSave(): Readonly<PlayerSave> {
    return this.offscreenSave
  }

  get score(): number {
    return this.swappedForRetry ? this.scoreBeforeAttempt : this.scoreBeforeAttempt + this.attempt.score
  }

  get coins(): number {
    return this.swappedForRetry ? this.coinsBeforeAttempt % 100
      : (this.coinsBeforeAttempt + this.attempt.blockObjects.coins) % 100
  }

  get time(): number | undefined {
    return this.screen === 'playing' ? this.attempt.time : undefined
  }

  get hudScore(): number {
    if (this.demoActive) return 0
    if (this.swappedForRetry) return this.scoreBeforeAttempt
    if (this.visibleIntermissionCard !== undefined) return this.score
    return this.scoreBeforeAttempt + this.attempt.uploadedScore
  }

  get hudCoins(): number {
    if (this.demoActive) return 0
    if (this.swappedForRetry) return this.coinsBeforeAttempt % 100
    if (this.visibleIntermissionCard !== undefined) return this.coins
    return (this.coinsBeforeAttempt + this.attempt.uploadedCoins) % 100
  }

  /** Player name for 2-player TIME UP / GAME OVER cards (`CheckPlayerName`). */
  get intermissionPlayerName(): PlayerName | undefined {
    if (this._numberOfPlayers === OnePlayerGame) return undefined
    const isTimeUpSwap = this.visibleIntermissionCard === 'timeUp' && this.swappedForRetry
    const player = isTimeUpSwap ? this._currentPlayer ^ 1 : this._currentPlayer
    return player === 1 ? 'LUIGI' : 'MARIO'
  }

  get hudTime(): number | undefined {
    return this.screen === 'playing' ? this.attempt.hudTime : undefined
  }

  get displayHud(): StatusBarValues {
    return this.outgoingPlayfieldDisplay?.hud ?? {
      score: this.hudScore, coins: this.hudCoins, time: this.hudTime,
      worldNumber: this.screen === 'title' ? this._selectedWorld : this.worldNumber,
      levelNumber: this.screen === 'title' ? Level1 : this.levelNumber,
      playerName: this.isLuigi ? 'LUIGI' : 'MARIO',
    }
  }

  isDisplayHudEqual(values: StatusBarValues): boolean {
    const outgoing = this.outgoingPlayfieldDisplay?.hud
    if (outgoing !== undefined) {
      return values.score === outgoing.score
        && values.coins === outgoing.coins
        && values.time === outgoing.time
        && values.worldNumber === outgoing.worldNumber
        && values.levelNumber === outgoing.levelNumber
        && values.playerName === outgoing.playerName
    }
    const worldNumber = this.screen === 'title' ? this._selectedWorld : this.worldNumber
    const levelNumber = this.screen === 'title' ? Level1 : this.levelNumber
    const playerName = this.isLuigi ? 'LUIGI' : 'MARIO'
    return values.score === this.hudScore
      && values.coins === this.hudCoins
      && values.time === this.hudTime
      && values.worldNumber === worldNumber
      && values.levelNumber === levelNumber
      && values.playerName === playerName
  }

  get titlePalette3Color(): number {
    return this._titlePalette3Color
  }

  get nextArea(): Readonly<AreaHandoff> | undefined {
    return this.pendingArea
  }

  get paused(): boolean {
    return this._paused
  }

  get preparingIntermission(): boolean {
    return this.intermissionSetupTicks > 0
  }

  get preloadingArea(): boolean {
    return this.areaPreload === 'loading'
  }

  get visibleIntermissionCard(): IntermissionCard | undefined {
    return this.readyIntermissionCard === undefined ? undefined : this.uploadedIntermissionCard
  }

  get visibleIntermissionPlayer(): boolean {
    const card = this.visibleIntermissionCard
    return !this.preloadingArea && (card === 'retry' || card === 'areaIntro')
  }

  get visiblePlayfield(): PlayfieldView | undefined {
    if (this.outgoingPlayfieldDisplay) return 'full'
    if (this.screen === 'title' && this.demoActive) return 'full'
    return this.screen === 'playing' ? this.uploadedPlayfield : undefined
  }

  get playfieldAttempt(): AreaAttempt {
    return this.outgoingPlayfieldDisplay?.attempt ?? this.attempt
  }

  private get readyIntermissionCard(): IntermissionCard | undefined {
    const { screen } = this
    if (this.preparingIntermission || screen === 'playing' || screen === 'title' || screen === 'areaTransition') return
    return screen
  }

  step(buttons = 0, eventMusicActive = false, buttons2 = 0): GameSoundCues | undefined {
    const cues = this.advance(buttons, buttons2)
    this.attempt.resolveMusicGates(eventMusicActive)
    return cues
  }

  stepWithAudio(buttons: number, audio: Pick<GameAudio, 'step' | 'eventMusicActive'>, buttons2 = 0): GameSoundCues | undefined {
    const cues = this.advance(buttons, buttons2)
    audio.step(cues, this.screen === 'playing' ? this.attempt : undefined, this.paused)
    // Resolve against this sound pass without dispatching the newly ready tasks until next tick.
    this.attempt.resolveMusicGates(audio.eventMusicActive)
    return cues
  }

  get initializedAreaOnLastStep(): boolean {
    return this.areaInitializedSinceStep
  }

  get nmiOverranOnLastStep(): boolean {
    return this.nmiOverranSinceStep
  }

  get frameCounterValue(): number {
    return this.frameCounter
  }

  get intervalControlValue(): number {
    return this.intervalControl
  }

  get randomRegisterHex(): string {
    return formatRandomRegisterHex(this.randomRegister)
  }

  /** Sets post-InitializeGame title state right before the first ScreenRoutines NMI on hardware power-on. */
  preparePowerOnTitle(options: PowerOnBootOptions = {}): void {
    this.screen = 'title'
    const ic = options.intervalControl ?? INTERVAL_TIMER_RELOAD
    this.intervalControl = Math.max(0, Math.min(INTERVAL_TIMER_RELOAD, Math.floor(ic)))
    this.frameCounter = (options.frameCounter ?? 0) & 0xff
    const seed = createRandomRegister()
    if (options.prngSeed) {
      seed.set(options.prngSeed.subarray(0, seed.length))
    }
    this.randomRegister.set(seed)
    const shifts = Math.max(0, Math.floor(options.prngInitialShifts ?? 1))
    for (let i = 0; i < shifts; i++) {
      advanceRandomRegister(this.randomRegister)
    }
    this.titleSetupTicks = Math.max(0, Math.floor(options.titleSetupTicks ?? TITLE_SETUP_TICKS))
    this.joypadMenuMask = 0
    this.demoTimer = DEMO_TIMER_RELOAD
    this.demoEngine = undefined
    this.demoActive = false
    this.worldSelectTimer = 0
    this.titleColorRotationIndex = 0
    this._titlePalette3Color = ColorRotatePalette[0]
    this._worldSelectUnlocked = options.worldSelectUnlocked === true
    this.areaInitializedSinceStep = false
    this.nmiOverranSinceStep = false
  }

  private advance(buttons: number, buttons2 = 0): GameSoundCues | undefined {
    this.areaInitializedSinceStep = false
    this.nmiOverranSinceStep = false
    const cues = this.advanceGameplay(buttons, buttons2)
    if (this.screen === 'playing' && !this._paused && !this.areaInitializedSinceStep && this.glitches.nmiLagFrames) {
      this.nmiOverranSinceStep = this.attempt.estimatedNmiOverran
    }
    if (!cues) return
    // A hold is not a queue write, and GameAudio already stages standalone area silence.
    if (cues.squareOne !== undefined || cues.squareTwo !== undefined || cues.noise !== undefined
      || cues.eventMusic !== undefined || (cues.areaMusic !== undefined && cues.areaMusic !== Silence)) {
      return { ...cues, queueForNextSoundPass: true }
    }
    return cues
  }

  private advanceGameplay(buttons: number, buttons2 = 0): Omit<GameSoundCues, 'queueForNextSoundPass'> | undefined {
    // PauseRoutine and RunGameOver read SavedJoypad1Bits; the title menu ORs both pads;
    // gameplay actors read SavedJoypadBits[CurrentPlayer].
    let pad1OrTitle = this.screen === 'title' ? buttons | buttons2 : buttons
    if (this.outgoingPlayfieldDisplay) {
      // The following NMI uploads the last ending draw before initialization disables rendering.
      if (this.outgoingPlayfieldDisplay.uploadPending) {
        this.outgoingPlayfieldDisplay.attempt.upload()
        this.outgoingPlayfieldDisplay.uploadPending = false
      } else {
        this.outgoingPlayfieldDisplay = undefined
      }
    }
    // The first preload dispatch blanks rendering on the following upload.
    this.uploadedIntermissionCard = this.preloadingArea ? undefined : this.readyIntermissionCard
    // Entrance setup stages the first gameplay sprites after this tick's DMA.
    this.uploadedPlayfield = this.screen !== 'playing' ? undefined
      : this.attempt.awaitingEntranceSetup ? 'background' : 'full'
    const menuButtons = pad1OrTitle & (Start_Button | Select_Button)
    // ReadPortBits suppresses both bits and leaves the old latch on any overlap.
    if ((menuButtons & this.joypadMenuMask) !== 0) pad1OrTitle &= ~menuButtons
    else this.joypadMenuMask = menuButtons
    const pressedStart = (pad1OrTitle & Start_Button) !== 0
    buttons = this.screen === 'title' ? pad1OrTitle : this._currentPlayer === 1 ? buttons2 : pad1OrTitle
    // UpdateTopScore runs every NMI, before the pause check (skip during attract-mode demo).
    if (!this.demoActive) {
      const marioScore = this._currentPlayer === 0 ? this.score : this.offscreenSave.score
      const luigiScore = this._currentPlayer === 1 ? this.score : this.offscreenSave.score
      this.topScoreStore.update(marioScore, luigiScore)
    }
    if (this.screen === 'playing') {
      this.attempt.upload()
      // A terminal handoff can retain its rendered scene after the live task has stopped.
      if (!this.pendingArea && !this.attempt.pipeTransitionComplete && !this.attempt.cloudExitComplete) {
        if (this.pauseTimer > 0) this.pauseTimer--
        else if (!pressedStart) this.pauseStartGuard = false
        else if (!this.pauseStartGuard) {
          this._paused = !this._paused
          this.pauseTimer = PAUSE_DEBOUNCE_TICKS
          this.pauseStartGuard = true
        }
      }
    }
    // The NMI advances the shared phase before dispatch, including on screen-only ticks.
    const paused = this.screen === 'playing' && this._paused
    const finalLifeScreen = this.lives === 0 && (this.screen === 'timeUp' || this.screen === 'gameOver')
    const timersRunning = this.screen === 'playing' ? this.attempt.player.timersRunOnNextTick
      : !finalLifeScreen || this.attempt.player.tickDeathTimer() === 0
    const intervalEdge = !paused && timersRunning && --this.intervalControl < 0
    if (!paused && timersRunning && this.intermissionFrameDelay > 0) this.intermissionFrameDelay--
    if (intervalEdge) {
      this.intervalControl = INTERVAL_TIMER_RELOAD
      if (this.intermissionIntervals > 0) this.intermissionIntervals--
      if (this.demoTimer > 0) this.demoTimer--
      if (this.gameOverScreenTimer > 0) this.gameOverScreenTimer--
      if (this.intermediateScreenTimer > 0) this.intermediateScreenTimer--
    } else if (!paused && !pressedStart && this.screen === 'gameOver' && this.gameOverScreenTimer > 0 && !this.preparingIntermission
      && this.attempt.player.deathHoldActive) {
      // ScreenTimer counts on interval edges even while the death hold freezes the phase.
      if (--this.intervalControl < 0) {
        this.intervalControl = INTERVAL_TIMER_RELOAD
        this.gameOverScreenTimer--
      }
    }
    if (this.screen === 'gameOver' && this.gameOverScreenTimer === 0 && !this.preparingIntermission
      && !this.gameOverSetupPending) {
      this.terminateGame(false)
      return { eventMusic: Silence }
    }
    if (!paused) this.frameCounter = (this.frameCounter + 1) & 0xff
    advanceRandomRegister(this.randomRegister)
    if (paused) return undefined
    if (this.screen === 'playing') this.attempt.shuffleSpriteOffsets()
    const setupGameOver = this.gameOverSetupPending
    this.gameOverSetupPending = false
    if (this.preparingIntermission) {
      if (--this.intermissionSetupTicks === 0) {
        if (this.screen === 'areaTransition') this.areaPreload = 'pending'
        else if (this.screen !== 'gameOver') this.startIntermissionDelay()
        else this.gameOverScreenTimer = GAME_OVER_SCREEN_TICKS
      }
      if (this.areaInitializationSilencePending) {
        this.areaInitializationSilencePending = false
        return this.initializeAreaTiming()
      }
    } else if (this.screen === 'title') {
      if (this.worldSelectTimer > 0) this.worldSelectTimer--
      if (this.titleSetupTicks > 0) {
        // ScreenRoutines (23 NMIs) and PrimaryGameSetup (1 NMI) precede GameMenuRoutine on boot.
        this.titleSetupTicks--
        return undefined
      }
      if ((this.frameCounter & 7) === 0) {
        this._titlePalette3Color = ColorRotatePalette[this.titleColorRotationIndex]
        this.titleColorRotationIndex = (this.titleColorRotationIndex + 1) % ColorRotatePalette.length
      }
      if (this.demoActive) {
        if ((buttons & (Start_Button | Select_Button | B_Button)) !== 0) {
          this.resetTitle()
        } else {
          const demoButtons = this.demoEngine?.step()
          if (demoButtons === undefined) this.resetTitle()
          else this.stepDemo(demoButtons)
        }
      } else if (this.pendingArea) {
        this.loadRequestedArea(this.pendingArea, true)
      } else if (pressedStart && (buttons === Start_Button || buttons === (A_Button | Start_Button))) {
        if (this.demoTimer === 0) this.resetTitle()
        else this.startFromTitle(buttons === (A_Button | Start_Button))
      } else if (this.demoTimer === 0) {
        this.demoEngine = new DemoEngine()
        this.demoActive = true
        renderTitleScreen(this.attempt.world, this._numberOfPlayers, this.topScore, this.attempt.world)
        const demoButtons = this.demoEngine.step()
        if (demoButtons === undefined) this.resetTitle()
        else this.stepDemo(demoButtons)
      } else if (this.worldSelectUnlocked && buttons === B_Button && this.worldSelectTimer === 0) {
        this._selectedWorld = (this._selectedWorld + 1) & World8
        this.worldSelectTimer = WORLD_SELECT_DEBOUNCE_TICKS
      } else if (buttons === Select_Button && this.worldSelectTimer === 0) {
        this.demoTimer = DEMO_TIMER_RELOAD
        this._numberOfPlayers = this._numberOfPlayers === OnePlayerGame ? TwoPlayerGame : OnePlayerGame
        this.worldSelectTimer = WORLD_SELECT_DEBOUNCE_TICKS
      }
    } else if (this.screen === 'gameOver') {
      if (pressedStart && !this.preparingIntermission) {
        this.terminateGame(true)
        return { eventMusic: Silence }
      } else if (this.gameOverScreenTimer === 0) {
        this.terminateGame(false)
        return { eventMusic: Silence }
      }
    } else if (this.screen === 'retry' || this.screen === 'areaIntro') {
      if (this.intermediateScreenTimer === 0 && this.intermissionIntervals === 0 && this.intermissionFrameDelay === 0) this.stepAreaPreload()
    } else if (this.screen === 'areaTransition') {
      if (this.intermissionIntervals === 0 && this.intermissionFrameDelay === 0) this.stepAreaPreload()
    } else if (this.screen === 'timeUp') {
      if (this.timeUpExitPending) {
        this.timeUpExitPending = false
        this.screen = this.lives > 0 ? 'retry' : 'gameOver'
        if (this.screen === 'retry') {
          this.startIntermissionDelay(true)
        } else {
          this.intermissionIntervals = 0
          this.intermissionFrameDelay = 0
          this.gameOverScreenTimer = GAME_OVER_SCREEN_TICKS
        }
      } else if (this.intermissionIntervals === 0 && this.intermissionFrameDelay === 0) {
        this.startIntermissionDelay()
        this.timeUpExitPending = true
      }
    } else if (this.attempt.castleFlagTask === 'areaReady') {
      const firstRequest = this.pendingArea === undefined
      const finalWalk = firstRequest && this.attempt.flagpole?.phase === 'finished'
      const cues = finalWalk ? this.stepAttempt(buttons) : undefined
      const outgoing = finalWalk ? { attempt: this.attempt, hud: this.displayHud, uploadPending: false } : undefined
      const armHidden1Up = this.levelNumber === Level3
        && (this.attempt.blockObjects.coins & 0xff) >= Hidden1UpCoinAmts[this.worldNumber]
      const request = this.requestArea(this.areaNumber + 1, this.levelNumber + 1)
      // Upload the selected buffer once before InitializeArea discards the outgoing attempt.
      const uploadedOnThisTick = this.castleExitUploadPending
      this.castleExitUploadPending = firstRequest && this.attempt.hasPendingCastleExitUpload
      if (!this.castleExitUploadPending && this.loadRequestedArea(request, true, armHidden1Up)) {
        this.outgoingPlayfieldDisplay = outgoing
        if (uploadedOnThisTick) {
          this.intermissionSetupTicks--
          return this.initializeAreaTiming()
        }
        this.areaInitializationSilencePending = true
      }
      if (firstRequest) return { ...cues, eventMusic: Silence }
    } else if (this.attempt.pipeTransitionComplete) {
      const firstRequest = this.pendingArea === undefined
      const introComplete = this.attempt.pipeIntroPhase === 'complete'
      const warpWorld = !introComplete && this.attempt.verticalPipeComplete ? this.attempt.warpDestinationWorld : undefined
      const warp = warpWorld !== undefined
      const request = warp
        ? this.requestArea(0, Level1, warpWorld)
        : introComplete ? this.requestArea(this.areaNumber + 1, this.levelNumber)
          : this.requestEntranceDestination(this.attempt.sideExitPhase === 'complete' ? 'pipeExit' : 'pipe')
      if (this.loadRequestedArea(request, warp, warp)) {
        if (firstRequest) {
          // This dispatch already ran InitializeArea on the tick after ChgAreaMode.
          this.intermissionSetupTicks--
        }
        return this.initializeAreaTiming()
      }
    } else if (this.attempt.player.vineAscentComplete || this.attempt.cloudExitComplete) {
      const firstRequest = this.pendingArea === undefined
      const cloudReturn = this.attempt.cloudExitComplete
      const request = this.requestEntranceDestination(cloudReturn ? 'cloudReturn' : 'vine')
      if (this.loadRequestedArea(request, false)) {
        if (cloudReturn) {
          if (firstRequest) this.intermissionSetupTicks--
          return this.initializeAreaTiming()
        }
        // SetEntr precedes InitializeArea by one tick.
        this.areaInitializationSilencePending = true
        return { holdAreaMusic: true }
      }
    } else if (this.attempt.lifeLossReady) {
      if (this.demoActive) {
        this.resetTitle()
        return undefined
      }
      this.outgoingPlayfieldDisplay = { attempt: this.attempt, hud: this.displayHud, uploadPending: false }
      this.lives--
      if (this.lives > 0) {
        const halfwayPage = getHalfwayPage(this.worldNumber, this.levelNumber)
        this.retryPage = this.attempt.scrollX >= halfwayPage * 0x100 ? halfwayPage : 0
        this.areaInitializationSilencePending = true
        this.syncSave(this.onscreenSave)
        const { swapped, currentPlayer } = transposePlayers(
          this._numberOfPlayers, this._currentPlayer, this.onscreenSave, this.offscreenSave)
        this._currentPlayer = currentPlayer
        if (swapped) {
          this.restoreOnscreenSave()
        }
      } else {
        // Deduction skips the actor pass, but NMI has already counted down the death hold.
        this.attempt.player.tickDeathTimer()
      }
      this.gameOverSetupPending = this.lives === 0
      this.screen = this.attempt.timedOut ? 'timeUp' : this.lives > 0 ? 'retry' : 'gameOver'
      if (this.screen === 'retry') this.intermediateScreenTimer = INTERMEDIATE_SCREEN_TICKS
      if (!this.preparingIntermission) {
        this.intermissionSetupTicks = this.screen === 'timeUp' ? TIME_UP_SETUP_TICKS : INTERMEDIATE_SETUP_TICKS
        this.intermissionIntervals = 0
        this.intermissionFrameDelay = 0
      }
      return { eventMusic: Silence }
    } else {
      const waitingForNextWorld = this.pendingArea !== undefined && this.attempt.isWorldEnding(buttons)
      let cues = waitingForNextWorld ? undefined : this.stepAttempt(buttons)
      if (this.attempt.isWorldEnding(buttons)) {
        const outgoing = { attempt: this.attempt, hud: this.displayHud, uploadPending: true }
        if (this.worldNumber < World8) {
          if (this.loadRequestedArea(this.requestArea(0, Level1, this.worldNumber + 1), true)) {
            this.outgoingPlayfieldDisplay = outgoing
            this.areaInitializationSilencePending = true
            cues = { ...cues, holdAreaMusic: true }
          }
        } else {
          this.outgoingPlayfieldDisplay = outgoing
          this._worldSelectUnlocked = true
          this.lives = 0
          this.showWorldSelect()
          this.worldSelectTimer = WORLD_SELECT_DEBOUNCE_TICKS
          cues = { ...cues, eventMusic: Silence }
        }
      }
      return cues
    }
    return setupGameOver ? { eventMusic: GameOverMusic } : undefined
  }

  private initializeAreaTiming(): Pick<GameSoundCues, 'areaMusic'> {
    this.frameCounter = 0
    this.joypadMenuMask = 0
    this.areaInitializedSinceStep = true
    return { areaMusic: Silence }
  }

  private stepAreaPreload(): void {
    if (this.areaPreload === undefined) {
      this.areaPreload = 'pending'
      return
    }
    if (this.areaPreload === 'pending') {
      if (this.screen === 'retry') {
        const swapped = this.swappedForRetry
        this.swappedForRetry = false
        if (!swapped) {
          this.scoreBeforeAttempt = this.score
          this.coinsBeforeAttempt = this.coins
          this.syncSave(this.onscreenSave)
        }
        const hidden1Up = swapped ? this.onscreenSave.hidden1UpAvailable : this.attempt.hidden1UpAvailable
        this.startAttempt(this.checkpointArea, this.retryPage, hidden1Up, {
          retry: true,
          previousTime: this.attempt.timerDigits,
          deferPreload: true,
        })
      }
      this.areaPreload = 'loading'
    }
    if (this.postPreloadScreenTicks > 0) {
      if (--this.postPreloadScreenTicks !== 0) return
      this.areaPreload = undefined
      this.screen = 'playing'
    } else if (!this.attempt.stepPreload()) {
      // The last upload shares a tick with the first palette task.
      this.postPreloadScreenTicks = POST_PRELOAD_SCREEN_TASKS
    }
  }

  private stepAttempt(buttons: number): Omit<GameSoundCues, 'queueForNextSoundPass'> | undefined {
    const previousExtraLives = this.attempt.enemies.extraLives + this.attempt.powerUpLives
    const previousCoins = this.coins
    const music = this.attempt.step(buttons, this.intervalControl, this.frameCounter)
    const awardedLives = this.attempt.enemies.extraLives + this.attempt.powerUpLives - previousExtraLives
      + Number(this.coins < previousCoins)
    this.lives += awardedLives
    this.onscreenSave.lives = this.lives
    if (awardedLives > 0) this.attempt.blockObjects.queueSquareTwoCue(Sfx_ExtraLife)
    const squareOne = this.attempt.player.takeSquareOneCue()
    const squareTwo = this.attempt.blockObjects.takeSquareTwoCue()
    const brickNoise = this.attempt.blockObjects.takeNoiseCue()
    const enemyNoise = this.attempt.enemies.takeNoiseCue()
    const noise = brickNoise ?? enemyNoise
    return squareOne === undefined && squareTwo === undefined && noise === undefined && music === undefined
      ? undefined : { squareOne, squareTwo, noise, ...music }
  }

  private showWorldSelect(): void {
    this._selectedWorld = World1
    this._numberOfPlayers = OnePlayerGame
    this.demoTimer = DEMO_TIMER_RELOAD
    this.worldSelectTimer = 0
    this.pendingArea = undefined
    this.screen = 'title'
  }

  /** ResetTitle: rebuild the title screen after the demo ends or a start arrives too late. */
  private resetTitle(): void {
    this.demoTimer = DEMO_TIMER_RELOAD
    this.demoEngine = undefined
    this.demoActive = false
    this.titleSetupTicks = 0
    this.swappedForRetry = false
    this._numberOfPlayers = OnePlayerGame
    this._currentPlayer = 0
    this.onscreenSave = createPlayerSave(World1, 0)
    this.offscreenSave = createPlayerSave(World1, 0)
    this.lives = 3
    this.levelNumber = Level1
    this.currentWorld = World1
    this.areaNumber = 0
    this.checkpointArea = this.initialArea
    this.scoreBeforeAttempt = 0
    this.coinsBeforeAttempt = 0
    this.pendingArea = undefined
    this.areaPreload = undefined
    this.postPreloadScreenTicks = 0
    this.intermissionIntervals = 0
    this.intermissionFrameDelay = 0
    this.intermissionSetupTicks = 0
    this.uploadedIntermissionCard = undefined
    this.outgoingPlayfieldDisplay = undefined
    this.areaInitializationSilencePending = false
    this.timeUpExitPending = false
    this.gameOverSetupPending = false
    this.joypadMenuMask = 0
    this.pauseTimer = 0
    this.pauseStartGuard = false
    this._paused = false
    this.frameCounter = 0
    this.intervalControl = 0
    this.attempt = new AreaAttempt(this.initialArea, 0, true, this.worldNumber, this.areaNumber, this.randomRegister,
      { estimateParams: this.estimateParams, glitches: this.glitches })
    this.screen = 'title'
    this.uploadedPlayfield = undefined
  }

  /** ChkContinue / GoContinue: Start begins World 1; A+Start continues at ContinueWorld. */
  private startFromTitle(continueShortcut: boolean): void {
    const world = continueShortcut ? this.continueWorld : this.selectedWorld
    this._currentPlayer = 0
    this.onscreenSave = createPlayerSave(world, 0)
    this.offscreenSave = createPlayerSave(world, 0)
    this.demoTimer = 0
    this.demoEngine = undefined
    this.demoActive = false
    this.loadRequestedArea(this.requestArea(0, Level1, world), true)
  }

  /** DemoGameCoreRoutine: run the playing dispatch with scripted input. */
  private stepDemo(buttons: number): void {
    this.attempt.upload()
    this.attempt.shuffleSpriteOffsets()
    if (this.attempt.lifeLossReady) {
      this.resetTitle()
      return
    }
    this.stepAttempt(buttons)
    if (this.attempt.lifeLossReady) this.resetTitle()
  }

  /** TerminateGame: swap to the other player, or save ContinueWorld and return to the title. */
  private terminateGame(fromStart: boolean): void {
    const deadWorld = this.currentWorld
    this.syncSave(this.onscreenSave)
    this.onscreenSave.lives = 0xff
    const { swapped, currentPlayer } = transposePlayers(
      this._numberOfPlayers, this._currentPlayer, this.onscreenSave, this.offscreenSave)
    this._currentPlayer = currentPlayer
    if (swapped) {
      this.restoreOnscreenSave()
      this.pauseTimer = 0
      this.pauseStartGuard = false
      this.frameCounter = 0
      this.screen = 'retry'
      this.intermediateScreenTimer = INTERMEDIATE_SCREEN_TICKS
      this.intermissionSetupTicks = INTERMEDIATE_SETUP_TICKS
      this.intermissionIntervals = 0
      this.intermissionFrameDelay = 0
      this.areaInitializationSilencePending = true
      return
    }
    this.continueWorld = deadWorld
    if (this.worldSelectUnlocked) {
      this.showWorldSelect()
      return
    }
    if (fromStart && this._numberOfPlayers === OnePlayerGame) {
      this.currentWorld = World1
      this.levelNumber = Level1
      this.areaNumber = 0
      this.lives = 3
      this.scoreBeforeAttempt = 0
      this.coinsBeforeAttempt = 0
      this.startAttempt(this.initialArea, 0, true)
      this.frameCounter = 0
      this.screen = 'playing'
      this.uploadedPlayfield = 'full'
      return
    }
    this.resetTitle()
  }

  private restoreOnscreenSave(): void {
    this.swappedForRetry = true
    this.lives = this.onscreenSave.lives
    this.currentWorld = this.onscreenSave.worldNumber
    this.levelNumber = this.onscreenSave.levelNumber
    this.areaNumber = this.onscreenSave.areaNumber
    this.checkpointArea = this.resolveSavedArea(this.currentWorld, this.areaNumber)
    this.scoreBeforeAttempt = this.onscreenSave.score
    this.coinsBeforeAttempt = this.onscreenSave.coins
    this.retryPage = this.onscreenSave.halfwayPage
  }

  private resolveSavedArea(worldNumber: number, areaNumber: number): ResolvedAreaData {
    const pointer = findAreaPointer(worldNumber, areaNumber)
    return hasAreaData(pointer, this.areaSources) ? getAreaDataAddrs(pointer, this.areaSources) : this.initialArea
  }

  private syncSave(save: PlayerSave): void {
    save.lives = this.lives
    save.halfwayPage = this.retryPage
    save.levelNumber = this.levelNumber
    save.worldNumber = this.currentWorld
    save.areaNumber = this.areaNumber
    save.coins = this.coins
    save.score = this.score
    save.hidden1UpAvailable = this.attempt.hidden1UpAvailable
  }

  private loadRequestedArea(request: AreaHandoff, showLivesCard: boolean, armHidden1Up = false): boolean {
    if (!hasAreaData(request.areaPointer, this.areaSources)) return false

    const nextArea = getAreaDataAddrs(request.areaPointer, this.areaSources)
    const newGame = this.screen === 'title'
    const fromEntrance = request.entrancePage !== undefined
    const displayLivesCard = !fromEntrance && (showLivesCard || nextArea.areaType === AreaType.Castle)
    const riseFromPipe = request.pipeExit === true || this.attempt.area.areaType === AreaType.Castle
    const attempt = new AreaAttempt(
      nextArea, request.entrancePage ?? 0,
      newGame || armHidden1Up || this.attempt.hidden1UpAvailable,
      request.worldNumber, request.areaNumber, this.randomRegister, {
        levelNumber: request.levelNumber,
        primaryHardMode: newGame ? this.worldSelectUnlocked : this.attempt.primaryHardMode,
        form: newGame ? 'small' : this.attempt.player.form,
        big: newGame ? false : (this.glitches.smallFireMario ? this.attempt.player.isBig : this.attempt.player.form !== 'small'),
        previousTime: newGame ? undefined : this.attempt.timerDigits,
        timerReloadRequested: !fromEntrance || this.attempt.timerReloadPending,
        runStandingEntrance: true,
        deferPreload: true,
        estimateParams: this.estimateParams,
        glitches: this.glitches,
        arrival: request.vineEntrance ? { mode: 'vine' } : request.cloudReturn ? { mode: 'cloudReturn' }
          : fromEntrance ? {
          mode: riseFromPipe ? 'rise' : 'drop',
          useAreaMusic: riseFromPipe,
        } : undefined,
      },
    )
    this.scoreBeforeAttempt = newGame ? 0 : this.score
    this.coinsBeforeAttempt = newGame ? 0 : this.coins
    if (newGame) {
      this.lives = 3
      this.pauseTimer = 0
      this.pauseStartGuard = false
      this.areaInitializationSilencePending = true
      this.onscreenSave = createPlayerSave(request.worldNumber, request.areaNumber)
      this.offscreenSave = createPlayerSave(request.worldNumber, request.areaNumber)
      this._currentPlayer = 0
      this.demoTimer = 0
      this.demoEngine = undefined
      this.demoActive = false
    }
    this.currentWorld = request.worldNumber
    this.levelNumber = request.levelNumber
    this.areaNumber = request.areaNumber
    if (!fromEntrance) this.checkpointArea = nextArea
    this.attempt = attempt
    this.pendingArea = undefined
    this.screen = displayLivesCard ? 'areaIntro' : 'areaTransition'
    this.intermissionSetupTicks = INTERMEDIATE_SETUP_TICKS
    this.intermissionIntervals = 0
    this.intermissionFrameDelay = 0
    return true
  }

  private startIntermissionDelay(withIntermediateScreen = false): void {
    if (this.glitches.frameRule21) {
      this.intermissionIntervals = INTERMISSION_INTERVALS
      this.intermissionFrameDelay = 0
      if (withIntermediateScreen) this.intermediateScreenTimer = INTERMEDIATE_SCREEN_TICKS
    } else {
      this.intermissionIntervals = 0
      this.intermediateScreenTimer = 0
      this.intermissionFrameDelay = INTERMISSION_INTERVALS * (INTERVAL_TIMER_RELOAD + 1)
    }
  }

  private requestArea(areaNumber: number, levelNumber: number, worldNumber = this.worldNumber): AreaHandoff {
    return this.pendingArea ??= { worldNumber, levelNumber, areaNumber, areaPointer: findAreaPointer(worldNumber, areaNumber) }
  }

  private requestEntranceDestination(kind: 'pipe' | 'pipeExit' | 'vine' | 'cloudReturn'): AreaHandoff {
    if (this.pendingArea) return this.pendingArea
    // None of the water area's entrance records match world $23, so the NES retains AreaPointer.
    const entrance = this.attempt.enemies.entrance ?? (kind === 'pipeExit' && this.worldNumber === MinusWorld
      ? { world: MinusWorld, areaPointer: this.attempt.area.areaPointer, page: 0 }
      : undefined)
    if (!entrance) {
      const transition = kind === 'vine' ? 'Vine' : kind === 'cloudReturn' ? 'Cloud return' : 'Pipe'
      throw new RangeError(`${transition} transition has no active destination in the enemy stream`)
    }
    const request: AreaHandoff = {
      worldNumber: entrance.world, levelNumber: this.levelNumber, areaNumber: this.areaNumber,
      areaPointer: entrance.areaPointer, entrancePage: entrance.page,
    }
    if (kind === 'pipeExit') request.pipeExit = true
    else if (kind === 'vine') request.vineEntrance = true
    else if (kind === 'cloudReturn') request.cloudReturn = true
    return this.pendingArea = request
  }

  private startAttempt(
    area: ResolvedAreaData,
    page: number,
    hidden1UpAvailable: boolean,
    options: Pick<AreaAttemptOptions, 'retry' | 'previousTime' | 'deferPreload'> = {},
  ): void {
    // Preserve fireball slot fractional motion bytes across area transitions
    this.fireballSlotStates = this.attempt.fireballs.getSlotStates()
    this.attempt = new AreaAttempt(area, page, hidden1UpAvailable, this.worldNumber, this.areaNumber, this.randomRegister, {
      levelNumber: this.levelNumber,
      primaryHardMode: this.attempt.primaryHardMode,
      fireballSlotStates: this.fireballSlotStates,
      estimateParams: this.estimateParams,
      glitches: this.glitches,
      ...options,
    })
  }
}
