/**
 * Top-level NMI frame orchestrator and operating-mode state machine (`NMI`,
 * `OperModeExecutionTree`, `ScreenRoutines`, `GameCoreRoutine`,
 * `VictoryModeSubroutines`, `GameOverMode` in `docs/SMBDIS_ASM.txt`).
 *
 * Coordinates title/demo/world-select screens, 1P/2P save blocks, area
 * preloading, pipe/vine/cloud/warp transitions, castle maze loops, flagpole
 * and Bowser victory sequences, OAM sprite-shuffle phases, VRAM buffer budgets,
 * and NMI cycle-overrun estimation across all 8 worlds.
 */
import { AirBubbles } from './airBubbles'
import { AreaType, createAreaColumnParser, type WhirlpoolBounds } from './areaParser'
import { AreaParserTaskHandler } from './areaParserTasks'
import { availableAreaData, findAreaPointer, getAreaDataAddrs, hasAreaData, type AreaDataSources, type ResolvedAreaData } from './areaPointer'
import { AreaColumnStream, getScrollAmount } from './areaScroll'
import { BlockObjects } from './blockObjects'
import {
  CastleMusic, CloudMusic, DeathMusic, EndOfCastleMusic, EndOfLevelMusic, GameOverMusic, GroundMusic, PipeIntroMusic, UndergroundMusic, WaterMusic,
  Sfx_Blast, Sfx_EnemySmack, Sfx_ExtraLife, Sfx_Flagpole, Sfx_GrowPowerUp, Sfx_GrowVine, Sfx_PipeDown_Injury,
  Sfx_PowerUpGrab, Sfx_TimerTick,
  Silence, StarPowerMusic, TimeRunningOutMusic, VictoryMusic, type AreaMusicTrack, type EventMusicTrack, type GameSoundCues,
} from './constants/bitmasks'
import { A_Button, B_Button, HalfwayPageNybbles, Hidden1UpCoinAmts, Level1, Level3, OnePlayerGame, Right_Dir, Select_Button, Start_Button, TwoPlayerGame, Up_Dir, WarpZoneDestinations, World1, World4, World5, World7, World8, type WarpZoneGroup } from './constants/gameConstants'
import { DemoEngine } from './demoScript'
import { createPlayerSave, transposePlayers, type PlayerSave } from './playerSave'
import { TopScoreStore } from './topScore'
import { GameTimerData, INTERVAL_TIMER_RELOAD } from './constants/gameTimers'
import { ColorRotatePalette } from './constants/palettes'
import {
  MarioThanksMessage, MushroomRetainerSaved, PrincessSaved1, PrincessSaved2, WorldSelectMessage1, WorldSelectMessage2,
} from './constants/victoryMessages'
import { EnemySystem, fireworkSpeeds, type FireworkState } from './enemies'
import { FireballSystem, type FireballSlotState } from './fireballs'
import { Flagpole, type FlagpoleSprite } from './flagpole'
import type { GameAudio } from './gameAudio'
import { writeWarpZone } from './gameText'
import { Nametable, NAMETABLE_WIDTH_TILES } from './nametableModel'
import { MarioPlayer, PlayerState, type PlayerForm, type SidePipeMotion } from './player'
import { computeNmiEstimateBreakdown, DEFAULT_NMI_ESTIMATE_PARAMS, type NmiEstimateBreakdown, type NmiEstimateParams } from './nmiEstimate'
import { advanceRandomRegister, createRandomRegister } from './randomRegister'
import type { ScorePopupSprite } from './scorePopup'
import { renderTitleScreen, type StatusBarValues } from './statusBarRenderer'
import { VramBuffer1Budget } from './vramBuffer1Budget'

const INTERMISSION_INTERVALS = 7
const INTERMEDIATE_SETUP_TICKS = 7
const TIME_UP_SETUP_TICKS = 6
const POST_PRELOAD_SCREEN_TASKS = 4
const PAUSE_DEBOUNCE_TICKS = 0x2b
const SPRITE_SHUFFLE_AMOUNTS = [0x58, 0x48, 0x38]
const WORLD_SELECT_DEBOUNCE_TICKS = 0x10
const DEMO_TIMER_RELOAD = 0x18
const TITLE_SETUP_TICKS = 24
const GAME_OVER_SCREEN_TICKS = 0x12
const INTERMEDIATE_SCREEN_TICKS = 0x07
const GAME_TIMER_TICKS = 0x18
const AREA_MUSIC_TRACKS: readonly AreaMusicTrack[] = [WaterMusic, GroundMusic, UndergroundMusic, CastleMusic]
const ENTRANCE_Y = new Uint8Array(8)

export function loadWorldTablesData(prgRom: Uint8Array): void {
  ENTRANCE_Y.set(prgRom.subarray(0x111c, 0x1124))
}
const ENTRY_CONTROL_Y = 0x30
const PIPE_EMERGENCE_Y = 0x90
const VINE_ENTRANCE_STEP_OFF_Y = 0x99
const VINE_ENTRANCE_READY_X = 0x48
const CLOUD_EXIT_Y = 0x300
const WORLD_FOUR_CASTLE_LOOPS = [
  { page: 5, y: 0x40, offset: 0x12 },
  { page: 9, y: 0xb0, offset: 0x36 },
] as const
const WORLD_SEVEN_CASTLE_LOOPS = [
  { page: 4, y: 0xb0, offset: 0x0e },
  { page: 5, y: 0x80, offset: 0x0e },
  { page: 6, y: 0x40, offset: 0x0e },
  { page: 8, y: 0x40, offset: 0x32 },
  { page: 9, y: 0x80, offset: 0x32 },
  { page: 10, y: 0x40, offset: 0x32 },
] as const
const WORLD_EIGHT_CASTLE_LOOPS = [
  { page: 6, y: 0xf0, offset: 0x0a },
  { page: 11, y: 0xf0, offset: 0x26 },
  { page: 16, y: 0xf0, offset: 0x40 },
] as const
const FOREGROUND_PRIORITY_Y = 0x40
const VERTICAL_PIPE_TICKS = 0x30
const FIREWORKS_FRAME_TICKS = 8
const VICTORY_MESSAGE_BEAT = 0x100 / 4
const RETAINER_MESSAGE_BEATS = [MarioThanksMessage, undefined, MushroomRetainerSaved]
const PRINCESS_MESSAGE_BEATS = [
  MarioThanksMessage, undefined, undefined, PrincessSaved1, PrincessSaved2, WorldSelectMessage1, WorldSelectMessage2,
]
const FIREWORKS_OFFSETS = [
  [0x00, 0x60], [0x30, 0x40], [0x60, 0x70], [0x60, 0x40], [0x00, 0x60], [0x20, 0x30],
] as const
type CastleFlagDraw = { x: number; y: number; oamOffset: number }

type AreaArrival = { mode: 'drop' | 'rise'; useAreaMusic: boolean } | { mode: 'vine' | 'cloudReturn' }

interface AttemptOptions {
  levelNumber?: number
  primaryHardMode?: boolean
  form?: PlayerForm
  arrival?: AreaArrival
  previousTime?: number
  timerReloadRequested?: boolean
  retry?: boolean
  runStandingEntrance?: boolean
  deferPreload?: boolean
  fireballSlotStates?: FireballSlotState[]
  estimateParams?: NmiEstimateParams
}

type PlayerArtwork = Pick<MarioPlayer,
  'isDying' | 'isSpriteVisible' | 'sizePose' | 'shrinkSwimPose' | 'spriteFlipH' | 'swimFrame'
  | 'swimKickColumn' | 'usesFieryPalette' | 'throwingRows' | 'bigPose' | 'pose'>

interface PlayerSprite {
  artwork: PlayerArtwork
  x: number
  y: number
  behindBackground: boolean
  palette: number
}

interface FireballDraw {
  sprites: FireballSystem['sprites']
  scrollX: number
}

function snapshotPlayerArtwork({
  isDying, isSpriteVisible, sizePose, shrinkSwimPose, spriteFlipH, swimFrame, swimKickColumn, usesFieryPalette,
  throwingRows, bigPose, pose,
}: PlayerArtwork): PlayerArtwork {
  return { isDying, isSpriteVisible, sizePose, shrinkSwimPose, spriteFlipH, swimFrame, swimKickColumn, usesFieryPalette,
    throwingRows, bigPose, pose }
}

class AreaAttempt {
  readonly world = new Nametable(2 * NAMETABLE_WIDTH_TILES)
  readonly player: MarioPlayer
  readonly enemies: EnemySystem
  readonly fireballs: FireballSystem
  readonly airBubbles?: AirBubbles
  readonly blockObjects: BlockObjects
  readonly musicTrack: AreaMusicTrack
  readonly timerReloadPending: boolean
  readonly primaryHardMode: boolean
  readonly secondaryHardMode: boolean
  private readonly arrival?: AreaArrival
  private vineEntranceActive: boolean
  flagpole?: Flagpole
  flagpoleSprite?: FlagpoleSprite
  private nextFlagpoleSprite?: FlagpoleSprite
  private flagpoleOwnsSlot = false
  castleFlagTask: 'waiting' | 'selectFireworks' | 'awardTime' | 'raiseFlag' | 'flagRaised' | 'areaEndDelay' | 'areaReady' = 'waiting'
  castleEndTask?: 'bridgeCollapse' | 'setupVictory' | 'victoryWalk' | 'victoryMessages' | 'endWorld'
  axeContactFrame = false
  axeSpriteUploadEmpty = false
  worldEndTimer = 0
  castleScore = 0
  fireworksRemaining = 0
  pipeIntroPhase?: 'approach' | 'entering' | 'complete'
  sideExitPhase?: 'entering' | 'complete'
  scrollX: number
  backgroundScrollX: number
  spriteX: number
  powerUpScore = 0
  powerUpLives = 0
  uploadedScore = 0
  uploadedCoins = 0
  private uploadedTime: number | undefined
  timedOut = false
  lifeLossReady = false
  private postDrawHitArtwork?: PlayerArtwork
  playerPalette = 0
  backgroundPalette3Color: number = ColorRotatePalette[0]
  backgroundPalette3Rotated = false
  warpDestinationWorld?: number
  private warpZoneControl = 0
  private warpZoneTextPending?: WarpZoneGroup
  private timeRemaining: number | undefined
  private neutralEntrance?: 'drop' | 'standing'
  private entranceDropMoved = false
  private entranceRise: boolean
  private entranceBehindBackground: boolean
  private readonly stagedCastleFlagDraws = new Map<number, CastleFlagDraw>()
  private nextCastleFlagSprites: CastleFlagDraw[] = []
  uploadedCastleFlagSprites: readonly CastleFlagDraw[] = []
  private nextFireworkSprites: { x: number; y: number; frame: number; oamOffset: number }[] = []
  uploadedFireworkSprites: Readonly<AreaAttempt['nextFireworkSprites']> = []
  private readonly fireworks = new Map<number, FireworkState>()
  private warnedFireworksPositionIndex?: number
  private castleExitCheckSlot?: number
  private lifeLossCheckPending = false
  private victoryDestinationPage = 0
  private victoryScrollFraction = 0
  private victoryMessageTicks = 0
  private pendingVictoryMessage?: Uint8Array
  private timerTicks = GAME_TIMER_TICKS
  private timerWroteThisStep = false
  private colorWroteThisStep = false
  private hudWroteThisStep = false
  private lastStepPhase = 0
  private scrolledThisStep = false
  private slotFiveState?: number
  private slotFiveIsFlower = false
  private pipeChangeTicks = 0
  private verticalPipeTicks?: number
  private savedScrollDisplacement = 0
  private platformDisplacement = 0
  private flagpoleSoundPending = false
  private deathMusicRequested = false
  private queuedStarPalette = 0
  powerUpSprite: BlockObjects['powerUp']['sprite']
  pickupScoreSprite: BlockObjects['powerUp']['scorePopup']
  enemyScoreSprites: EnemySystem['scorePopups'] = []
  jumpingCoinSprites: BlockObjects['miscObjects']['sprites'] = []
  hammerSprites: BlockObjects['miscObjects']['hammers'] = []
  hammerOamWrites: BlockObjects['miscObjects']['hammerOamWrites'] = []
  private colorRotationIndex = 0
  private pendingBackgroundColor?: number
  private readonly vramBuffer1 = new VramBuffer1Budget()
  private readonly parser: ReturnType<typeof createAreaColumnParser>
  private readonly tasks: AreaParserTaskHandler
  private readonly columnStream: AreaColumnStream
  private readonly whirlpools: WhirlpoolBounds[] = []
  private whirlpoolOffset = 0
  private preWhirlpoolY?: number
  private scrollLocked = false
  private multiLoopPasses = 0
  private multiLoopCorrect = 0
  private entranceSetupPending: boolean
  private castleExitDrawHeld = false
  private directPlayerDrawPending: boolean
  private entranceSpriteUploadPending?: 'setup' | 'player' | 'vine' | 'firstControl' | 'victory' | 'injury' | 'death' | 'growth' | 'throw'
  fireballDraw: FireballDraw = { sprites: [], scrollX: 0 }
  bubbleSprites: AirBubbles['sprites'] = []
  enemySprites: EnemySystem['sprites'] = []
  specialBankWrites: EnemySystem['specialBankWrites'] = []
  linkedTileOwners: EnemySystem['linkedTileOwners'] = new Map()
  estimateParams: NmiEstimateParams
  /** Breakdown of the most recent `estimatedNmiOverran` evaluation, for diagnostics. */
  lastEstimateBreakdown?: NmiEstimateBreakdown
  private readonly spriteGroupOffsets = Uint8Array.of(0x30, 0x48, 0x60, 0x78, 0x90, 0xa8, 0xc0, 0xd8, 0xe8, 0x24, 0xf8, 0xfc, 0x28, 0x2c)
  private readonly enemySpriteOffsets = this.spriteGroupOffsets.subarray(0, 6)
  private readonly miscSpriteBases = this.spriteGroupOffsets.subarray(4, 7)
  private readonly blockSpriteOffsets = this.spriteGroupOffsets.subarray(7, 9)
  private readonly bubbleSpriteOffsets = this.spriteGroupOffsets.subarray(9, 12)
  private readonly fireballSpriteOffsets = {
    fireball: this.spriteGroupOffsets.subarray(12),
    explosion: this.blockSpriteOffsets,
  }
  private spriteShufflePhase = 0
  private uploadedPlayerDraw?: {
    player: PlayerSprite
    victoryTask?: AreaAttempt['castleEndTask']
  }

  constructor(
    readonly area: ResolvedAreaData, startPage: number, hidden1UpAvailable: boolean,
    private readonly worldNumber: number, areaNumber: number, randomRegister: Uint8Array,
    { levelNumber = Level1, primaryHardMode = false, form = 'small', arrival, previousTime,
      timerReloadRequested = true, retry = false, runStandingEntrance = retry, deferPreload = false,
      fireballSlotStates, estimateParams = DEFAULT_NMI_ESTIMATE_PARAMS }: AttemptOptions = {},
  ) {
    this.estimateParams = estimateParams
    this.primaryHardMode = primaryHardMode
    this.secondaryHardMode = primaryHardMode || worldNumber > World5 || (worldNumber === World5 && levelNumber >= Level3)
    this.entranceSetupPending = deferPreload
    this.arrival = arrival
    this.vineEntranceActive = arrival?.mode === 'vine'
    const cloudReturn = arrival?.mode === 'cloudReturn'
    const timerSetting = area.header.gameTimerSetting
    const playerEntranceCtrl = retry && startPage !== 0 ? 2 : area.header.playerEntranceCtrl
    const headerEntryY = ENTRANCE_Y[playerEntranceCtrl]
    const useAreaMusic = this.vineEntranceActive || (arrival !== undefined && 'useAreaMusic' in arrival && arrival.useAreaMusic)
    this.musicTrack = !useAreaMusic && (playerEntranceCtrl === 6 || playerEntranceCtrl === 7)
      ? PipeIntroMusic : area.header.cloudTypeOverride ? CloudMusic : AREA_MUSIC_TRACKS[area.areaType]
    this.entranceRise = arrival?.mode === 'rise'
    const startsBelow = this.entranceRise || this.vineEntranceActive
    if (!startsBelow && playerEntranceCtrl >= 6) this.pipeIntroPhase = 'approach'
    const entryY = startsBelow ? 0xf0 : cloudReturn ? 0 : headerEntryY
    if (runStandingEntrance && !arrival && playerEntranceCtrl < 6 && headerEntryY >= ENTRY_CONTROL_Y) {
      this.neutralEntrance = 'standing'
    } else if (!startsBelow && (arrival !== undefined || entryY < ENTRY_CONTROL_Y)) {
      this.neutralEntrance = 'drop'
    }
    const reloadTimer = timerReloadRequested && timerSetting !== 0
    this.timerReloadPending = timerReloadRequested && !reloadTimer
    const carryTimer = !reloadTimer && previousTime !== undefined
    const startsInEntrance = this.entranceActive
    this.directPlayerDrawPending = !deferPreload && !startsInEntrance && area.areaType !== AreaType.Water
    this.timeRemaining = reloadTimer ? GameTimerData[timerSetting] * 100 + Number(startsInEntrance) : previousTime
    // PlayerRdy enables the first decrement; scripted intros hand off without one.
    if (startsInEntrance || carryTimer) this.timerTicks = 0
    else this.uploadedTime = this.timeRemaining
    this.entranceBehindBackground = startsBelow || (!cloudReturn && playerEntranceCtrl === 1)
    this.backgroundScrollX = this.scrollX = startPage * 0x100
    this.spriteX = startsBelow ? 0x38 : arrival && !cloudReturn ? 0x18 : 0x28
    this.player = new MarioPlayer(this.scrollX + this.spriteX, entryY, form, area.areaType === AreaType.Water,
      fiery => this.vramBuffer1.addPlayerPaletteWrite(fiery))
    this.parser = createAreaColumnParser(area.objectData, area.header, area.areaType, worldNumber, startPage, {
      areaNumber,
      hidden1UpAvailable,
      onCoinBrickParsed: () => this.blockObjects.resetBrickCoinTimerFlag(),
      onPiranhaPlantParsed: spawn => this.enemies.spawnPiranhaPlant(spawn),
      onCannonParsed: spawn => this.enemies.registerCannon(spawn),
      onJumpspringParsed: spawn => this.enemies.spawnJumpspring(spawn),
      onFlagpoleParsed: column => this.claimFlagpoleSlot(column),
      onCastleFlagParsed: () => {
        const column = this.parser.castleFlagColumn
        this.enemies.reserveCastleFlagSlot(column === undefined ? undefined : column * 16)
        if (this.castleFlagTask === 'flagRaised') this.castleFlagTask = 'raiseFlag'
      },
      onWhirlpoolParsed: bounds => {
        this.whirlpools[this.whirlpoolOffset] = bounds
        this.whirlpoolOffset = (this.whirlpoolOffset + 1) % 5
      },
      onFrenzyParsed: id => this.enemies.queueAreaFrenzy(id),
      onScrollLockParsed: warpZone => {
        if (warpZone) {
          const group = worldNumber === World1 ? 4 : area.areaType === AreaType.Ground ? 6 : 5
          this.warpZoneControl = group
          this.warpZoneTextPending = group
          this.enemies.clearPiranhaPlants()
        }
        this.scrollLocked = !this.scrollLocked
      },
    })
    this.blockObjects = new BlockObjects(
      this.parser.blockBuffer, this.world, (x, y) => this.enemies.spawnVine(x, y), area.areaType, this.vramBuffer1,
      () => {
        const koopa = this.displaceSlotFiveForSetup()
        this.flagpoleOwnsSlot = false
        return koopa
      },
      estimateParams,
    )
    this.tasks = new AreaParserTaskHandler(this.parser, startPage)
    this.columnStream = new AreaColumnStream(this.tasks, this.world)
    this.enemies = new EnemySystem(
      area.enemyData, this.parser.blockBuffer, worldNumber, cue => this.player.queueSquareOneCue(cue), area.areaType,
      () => this.releaseWarpZoneLock(), cue => this.blockObjects.queueSquareTwoCue(cue), this.secondaryHardMode,
      this.primaryHardMode, this.blockObjects.miscObjects,
      worldNumber === World4 || worldNumber === World7 || worldNumber === World8 ? () => this.checkCastleLoop() : undefined,
      this.vramBuffer1, randomRegister, () => this.blockObjects.powerUp.occupied || this.flagpoleOwnsSlot,
      (preservePowerUpMotion, retainedMotion) => {
        const powerUp = this.blockObjects.powerUp
        const takeover = preservePowerUpMotion ? undefined : powerUp.takeItemForBowserCopy()
        if (retainedMotion) powerUp.retainDisplacedMotion(retainedMotion)
        else powerUp.displace(preservePowerUpMotion)
        this.flagpoleOwnsSlot = false
        if (preservePowerUpMotion && powerUp.displacedMotion) {
          return { motion: powerUp.displacedMotion, frameTimer: powerUp.enemyFrameTimer }
        }
        return takeover
      },
      () => {
        const powerUp = this.blockObjects.powerUp
        const { worldX, worldY } = powerUp
        if (worldX !== undefined && worldY !== undefined) return { x: worldX, y: worldY }
        if (this.flagpoleOwnsSlot && this.flagpole) {
          return { x: this.flagpole.x - 8, y: this.flagpole.flagY, motion: powerUp.displacedMotion ?? {} }
        }
      },
      (x, y, big) => {
        this.blockObjects.powerUp.spawnFromStream(x, y, big)
        this.blockObjects.queueSquareTwoCue(Sfx_GrowPowerUp)
      },
      () => this.fireballs.secondSlotY,
      (big, position, koopa) => {
        const flag = this.flagpoleOwnsSlot ? this.flagpole : undefined
        const powerUp = this.blockObjects.powerUp
        powerUp.rearmFromOrdinarySlot(big, flag ? { x: flag.x - 8, y: flag.flagY } : position, koopa)
        if (this.enemies.castleFlagSlot === 5) this.fireworksPattern = powerUp.state ?? this.fireworksPattern
      },
      (phase, scrollX, oamOffset, contact, stompTimer, revivalTimer, playerControl, koopa) => {
        const powerUp = this.blockObjects.powerUp
        if (koopa) powerUp.resumeAliasedKoopa(koopa)
        if (this.flagpoleOwnsSlot) contact = 'flagpole'
        if (contact === 'castleFlag') powerUp.syncAliasedPosition({ x: this.enemies.castleFlagWorldX, y: this.castleFlagY ?? 0x90 })
        const wasOccupied = powerUp.occupied
        const burst = contact === 'firework' ? this.fireworks.get(5) : undefined
        const relativeX = powerUp.step(phase, scrollX, this.player.isFrozen, this.player.x, oamOffset, true, contact,
          this.enemies.lastEnemyRelativeX, burst, true)
        this.enemies.recordPowerUpRelativeX(relativeX)
        const result = contact && contact !== 'flagpole' && playerControl
          ? powerUp.contactAliasedEnemy(phase, scrollX, this.player, contact, stompTimer, revivalTimer, this.spriteX)
          : undefined
        if (burst) {
          const x = powerUp.worldX
          const y = powerUp.worldY
          if (x !== undefined && y !== undefined) {
            burst.x = x
            burst.y = y
            const speeds = result === 'smack' ? powerUp.motionSpeeds : undefined
            if (speeds) {
              burst.frame = speeds.xSpeed & 0xff
              burst.timer = speeds.ySpeed & 0xff
            }
          }
        }
        if (result === 'smack') this.player.queueSquareOneCue(Sfx_EnemySmack)
        powerUp.trimOffscreen(scrollX, contact, burst)
        if (wasOccupied && !powerUp.occupied) {
          this.flagpoleOwnsSlot = false
          this.enemies.clearFrenzyTimer()
          return { retiredFireworkMotion: burst ? powerUp.displacedMotion : undefined }
        }
        if (result === 'stomp') return result
        if (contact === 'firework' && result === 'smack') return result
        if (contact === 'castleFlag') {
          const y = powerUp.worldY
          if (y !== undefined) this.castleFlagY = y
          this.fireworksPattern = powerUp.state ?? this.fireworksPattern
          return { castleFlagX: powerUp.worldX, replacementPopup: result === 'smack' ? powerUp.takePendingScore() : undefined }
        }
        if (contact === 'spring' || contact === 'vine') {
          const { worldX: x, worldY: y } = powerUp
          if (x !== undefined && y !== undefined) {
            const replacementPopup = result === 'smack' ? powerUp.takePendingScore() : undefined
            if (contact === 'vine') return { vine: { x, y }, replacementPopup }
            const xSpeed = powerUp.motionSpeeds?.xSpeed
            if (xSpeed !== undefined) return { spring: { x, y, xSpeed }, replacementPopup }
          }
        }
      },
      () => this.flagpoleOwnsSlot ? undefined : this.blockObjects.powerUp.releaseKoopa(),
      motion => {
        const powerUp = this.blockObjects.powerUp
        if (this.flagpoleOwnsSlot) {
          this.flagpoleOwnsSlot = false
          powerUp.takePendingScore()
        }
        powerUp.retainAfterEnemyErasure(motion)
      },
      {
        flag: (slot, phase) => this.runCastleFlagTask(slot, phase),
        initializeFirework: slot => this.initializeFirework(slot),
        retainStreamFirework: (slot, position, counters) => this.retainStreamFirework(slot, position, counters),
        firework: (slot, screenLeftX) => this.runFirework(slot, screenLeftX),
        fireworkState: slot => this.fireworks.get(slot),
        replaceFireworkWithRear: slot => this.replaceFireworkWithRear(slot),
        rearmSlotFiveFirework: retired => {
          const burst = this.fireworks.get(5) ?? retired
          if (burst) this.fireworks.set(5, burst)
          return burst
        },
      },
      () => this.blockObjects.powerUp.takePendingScore(),
      estimateParams,
    )
    this.fireballs = new FireballSystem(this.parser.blockBuffer, this.enemies, fireballSlotStates, estimateParams)
    if (!deferPreload) {
      this.columnStream.preload()
      this.upload()
      if (this.flagpoleOwnsSlot) {
        this.flagpoleSprite = this.nextFlagpoleSprite = this.flagpole?.sprite(this.scrollX, this.enemySpriteOffsets[5])
      }
    }
    if (area.areaType === AreaType.Water) {
      this.airBubbles = new AirBubbles(index => randomRegister[index] & 1, this.player)
    }
  }

  get hidden1UpAvailable(): boolean {
    return this.parser.hidden1UpAvailable
  }

  get backgroundColorCtrl(): number {
    return this.parser.backgroundColorCtrl
  }

  get bowserPaletteLoaded(): boolean {
    return this.parser.bowserPaletteLoaded
  }

  /**
   * Estimates whether this gameplay step exceeded the ~23,820-cycle NTSC post-Sprite-0 NMI budget
   * (29,780.5 CPU cycles/frame minus ~5,960 cycles for VBlank + Sprite-0 wait at scanline 31).
   * The per-subsystem constants live in `nmiEstimate.ts` and are tunable via
   * `AttemptOptions.estimateParams`; the last breakdown is kept for diagnostics.
   */
  get estimatedNmiOverran(): boolean {
    const breakdown = computeNmiEstimateBreakdown({
      suppressed: this.castleEndTask !== undefined || this.pipeTransitionComplete || this.cloudExitComplete
        || this.axeContactFrame || this.castleExitDrawHeld,
      isCrouching: this.player.isCrouching,
      scrolledThisStep: this.scrolledThisStep,
      scrollLocked: this.scrollLocked,
      playerXSpeed: this.player.xSpeed,
      playerState: this.player.state,
      hitThisStep: this.blockObjects.hitThisStep,
      shatteredWithCoinAbove: this.blockObjects.shatteredWithCoinAbove,
      collectedCoins: this.blockObjects.collectedCoinsThisStep,
      throwingRows: this.player.throwingRows,
      fireball: this.fireballs.estimateCounts,
      airBubbleSlots: this.airBubbles ? 3 : 0,
      enemy: this.enemies.enemyCounts,
      slotFiveState: this.slotFiveState,
      slotFiveIsFlower: this.slotFiveIsFlower,
      slotFivePhase: this.lastStepPhase,
      steppedActiveBlock: this.blockObjects.steppedActiveBlock,
      hasActiveBlock: this.blockObjects.hasActiveBlock,
      steppedShatteredCount: this.blockObjects.steppedShatteredCount,
      wroteBlockTileThisStep: this.blockObjects.wroteBlockTileThisStep,
      hasPendingRemoval: this.blockObjects.hasPendingRemoval,
      misc: this.blockObjects.miscObjects.estimateCounts,
      cannon: this.enemies.cannonCounts,
      timerWroteThisStep: this.timerWroteThisStep,
      colorWroteThisStep: this.colorWroteThisStep,
      parserTask: this.columnStream.lastStepTask,
    }, this.estimateParams)
    this.lastEstimateBreakdown = breakdown
    return breakdown.overran
  }

  get awaitingEntranceSetup(): boolean {
    return this.entranceSetupPending
  }

  get playerDrawY(): number {
    return this.preWhirlpoolY ?? this.player.y
  }

  get playerArtwork(): PlayerArtwork {
    return this.postDrawHitArtwork ?? this.player
  }

  get playerSprite(): PlayerSprite {
    return this.uploadedPlayerDraw?.player ?? this.livePlayerSprite
  }

  get spriteCastleEndTask(): AreaAttempt['castleEndTask'] {
    return this.axeContactFrame ? undefined : this.uploadedPlayerDraw?.victoryTask ?? this.castleEndTask
  }

  private get livePlayerSprite(): PlayerSprite {
    return { artwork: this.playerArtwork, x: this.spriteX, y: this.playerDrawY,
      behindBackground: this.playerBehindBackground, palette: this.playerPalette }
  }

  private snapshotPlayerDraw(): { player: PlayerSprite } {
    const sprite = this.livePlayerSprite
    return {
      player: { ...sprite, artwork: { ...snapshotPlayerArtwork(sprite.artwork), usesFieryPalette: this.player.usesFieryPalette } },
    }
  }

  private stageTransitionContact(draw: { player: PlayerSprite } | undefined, upload: 'player' | 'injury' | 'death' | 'growth' | 'throw' = 'player'): void {
    this.uploadedPlayerDraw ??= draw
    this.entranceSpriteUploadPending = upload
  }

  get time(): number | undefined {
    return this.entranceActive && !this.vineEntranceActive && this.arrival?.mode !== 'cloudReturn' ? undefined : this.timeRemaining
  }

  get timerDigits(): number | undefined {
    return this.timeRemaining
  }

  get hudTime(): number | undefined {
    return this.time === undefined ? undefined : this.uploadedTime
  }

  get score(): number {
    return this.enemies.score + this.blockObjects.score + this.powerUpScore + (this.flagpole?.score ?? 0) + this.castleScore
  }

  get entranceActive(): boolean {
    return this.neutralEntrance !== undefined || this.entranceRise || this.pipeIntroPhase !== undefined || this.vineEntranceActive
  }

  get playerBehindBackground(): boolean {
    return this.entranceBehindBackground || this.castleEntered || this.verticalPipeTicks !== undefined || this.sideExitPhase !== undefined
      || this.pipeIntroPhase === 'entering' || this.pipeIntroPhase === 'complete'
  }

  get verticalPipeComplete(): boolean {
    return this.verticalPipeTicks === 0
  }

  get pipeTransitionComplete(): boolean {
    return this.verticalPipeComplete || this.sideExitPhase === 'complete' || this.pipeIntroPhase === 'complete'
  }

  get cloudExitComplete(): boolean {
    return this.area.header.cloudTypeOverride !== 0 && this.player.y >= CLOUD_EXIT_Y && !this.player.isDying
  }

  get castleEntered(): boolean {
    return this.castleFlagTask !== 'waiting'
  }

  get hasPendingCastleExitUpload(): boolean {
    return this.blockObjects.hasPendingRemoval || this.vramBuffer1.offset !== 0
  }

  isWorldEnding(buttons: number): boolean {
    return this.castleEndTask === 'endWorld' && this.worldEndTimer === 0
      && (this.worldNumber < World8 || (buttons & B_Button) !== 0)
  }

  get castleFlagSprite(): { x: number; y: number } | undefined {
    const x = this.enemies.castleFlagWorldX
    if (this.parser.castleFlagColumn !== undefined && x !== undefined && this.castleFlagY !== undefined) {
      return { x, y: this.castleFlagY }
    }
    return undefined
  }

  private get castleFlagY(): number | undefined {
    return this.enemies.castleFlag?.y
  }

  private set castleFlagY(y: number | undefined) {
    const flag = this.enemies.castleFlag
    if (flag) flag.y = y
    if (this.castleFlagTask === 'flagRaised' && ((y ?? 0x90) & 0xff) >= 0x72) this.castleFlagTask = 'raiseFlag'
  }

  private get nextCastleFlagSprite(): CastleFlagDraw | undefined {
    return this.nextCastleFlagSprites[this.nextCastleFlagSprites.length - 1]
  }

  get uploadedCastleFlagSprite(): CastleFlagDraw | undefined {
    return this.uploadedCastleFlagSprites[this.uploadedCastleFlagSprites.length - 1]
  }

  get fireworksPattern(): number {
    return this.enemies.castleFlag?.state ?? 0
  }

  set fireworksPattern(state: number) {
    const flag = this.enemies.castleFlag
    if (flag) flag.state = state
  }

  get fireworkSprites(): { x: number; y: number; frame: number }[] {
    return Array.from(this.fireworks.values()).filter(burst => burst.drawn && burst.frame <= 4).map(({ x, y, frame }) => ({ x, y, frame }))
  }

  private displaceSlotFiveForSetup(incrementsFlag = false) {
    const inactiveFireworkPopup = this.enemies.displaceInactiveSlotFiveFirework()
    const inactiveBillPopup = this.enemies.displaceInactiveSlotFiveBill()
    const { koopa, fireworkMotion, bowserMotion, slotPopup, flagpolePopup } = this.enemies.displaceSpecialSlotActor(incrementsFlag)
    const motion = bowserMotion ?? fireworkMotion
    const popup = (incrementsFlag ? flagpolePopup : slotPopup)
      ?? inactiveFireworkPopup ?? inactiveBillPopup ?? this.enemies.displaceStoppedSlotFive()
    if (motion || popup) this.blockObjects.powerUp.retainDisplacedMotion(motion ?? {}, popup)
    else if (incrementsFlag) this.blockObjects.powerUp.displace(true)
    return koopa
  }

  private claimFlagpoleSlot(column: number): void {
    this.displaceSlotFiveForSetup(true)
    this.flagpole ??= new Flagpole(column * 16)
    this.flagpoleOwnsSlot = true
  }

  stepPreload(): boolean {
    this.columnStream.upload()
    if (this.columnStream.queuePreloadSet()) return true
    this.upload()
    return false
  }

  private releaseWarpZoneLock(): boolean {
    const { y } = this.player
    const yPage = ((y >> 8) + 1) & 0xff
    if (!this.scrollLocked || ((y & 0xff) & yPage) !== 0) return false
    this.scrollLocked = false
    this.warpZoneControl = (this.warpZoneControl + 1) & 0xff
    return true
  }

  upload(): void {
    if (!this.castleExitDrawHeld) this.backgroundScrollX = this.scrollX
    this.axeSpriteUploadEmpty = this.axeContactFrame
    if (!this.pipeTransitionComplete && !this.castleExitDrawHeld) {
      // BlockObjectsCore writes the explosion's four alternate OAM entries later in the actor pass.
      const sprites = this.fireballs.sprites.filter(sprite => sprite.kind !== 'explosion' || sprite.oamOffset === undefined
        || !this.blockObjects.overwritesOamGroup(sprite.oamOffset))
      this.fireballDraw = { sprites, scrollX: this.fireballs.spriteScrollX }
    }
    this.bubbleSprites = this.airBubbles?.sprites.slice() ?? []
    this.enemySprites = this.enemies.sprites.slice()
    this.specialBankWrites = this.enemies.specialBankWrites.slice()
    this.linkedTileOwners = new Map(this.enemies.linkedTileOwners)
    this.flagpoleSprite = this.nextFlagpoleSprite
    this.uploadedCastleFlagSprites = this.nextCastleFlagSprites
    this.uploadedFireworkSprites = this.nextFireworkSprites
    const powerUp = this.blockObjects.powerUp.sprite
    this.powerUpSprite = powerUp && { ...powerUp, x: powerUp.x - this.scrollX }
    this.jumpingCoinSprites = this.blockObjects.miscObjects.sprites.map(coin => ({ ...coin, x: coin.x - this.scrollX }))
    this.hammerSprites = this.blockObjects.miscObjects.hammers.map(hammer => ({ ...hammer, x: hammer.x - this.scrollX }))
    this.hammerOamWrites = this.blockObjects.miscObjects.hammerOamWrites.slice()
    this.uploadScoreSprites()
    const useBuffer2 = this.blockObjects.hasPendingRemoval || this.columnStream.upload()
    if (useBuffer2) {
      this.blockObjects.upload(2)
    } else {
      this.enemies.uploadPlatformRopes(this.world)
      this.blockObjects.upload(1)
      if (this.vramBuffer1.hasScoreWrite) this.uploadedScore = this.score
      if (this.vramBuffer1.hasCoinWrite) this.uploadedCoins = this.blockObjects.coins
      if (this.vramBuffer1.hasTimerWrite) this.uploadedTime = this.timeRemaining
      const { pendingPlayerPalette } = this.vramBuffer1
      if (pendingPlayerPalette !== undefined) this.player.uploadPlayerPalette(pendingPlayerPalette)
      this.vramBuffer1.clear()
      if (this.pendingBackgroundColor !== undefined) {
        this.backgroundPalette3Color = this.pendingBackgroundColor
        this.backgroundPalette3Rotated = true
        this.pendingBackgroundColor = undefined
      }
    }
    if (this.pendingVictoryMessage !== undefined) {
      this.world.applyVramUpdates(this.pendingVictoryMessage)
      this.pendingVictoryMessage = undefined
    }
    if (this.warpZoneTextPending !== undefined) {
      writeWarpZone(this.world, this.warpZoneTextPending)
      this.warpZoneTextPending = undefined
    }
    const retainTerminalUpload = this.player.vineAscentComplete || this.isWorldEnding(0)
    const terminal = this.pipeTransitionComplete || this.cloudExitComplete || retainTerminalUpload || this.castleExitDrawHeld
    if (this.entranceSpriteUploadPending !== undefined || (!terminal && !this.directPlayerDrawPending)) {
      const victory = this.entranceSpriteUploadPending === 'victory'
      this.uploadedPlayerDraw = {
        ...this.snapshotPlayerDraw(),
        victoryTask: victory ? this.castleEndTask : undefined,
      }
      if (retainTerminalUpload) this.entranceSpriteUploadPending = undefined
    }
  }

  private uploadScoreSprites(): void {
    const popups = this.enemies.scorePopups
    const lastWrite = new Map<number, ScorePopupSprite>()
    for (const popup of popups) {
      const offset = this.enemies.scorePopupOamOffset(popup)
      if (offset !== undefined && this.enemies.scorePopupSurvivesLinkedWrites(popup)) lastWrite.set(offset, popup)
    }
    const pickup = this.blockObjects.powerUp.scorePopup
    if (pickup?.oamOffset !== undefined) lastWrite.set(pickup.oamOffset, pickup)
    const survives = (popup: ScorePopupSprite, offset: number | undefined) => offset === undefined
      || (lastWrite.get(offset) === popup && !this.blockObjects.overwritesOamGroup(offset) && !this.hammerOamWrites.includes(offset))
    this.enemyScoreSprites = popups.filter(popup => survives(popup, this.enemies.scorePopupOamOffset(popup)))
    this.pickupScoreSprite = pickup && survives(pickup, pickup.oamOffset) ? pickup : undefined
  }

  shuffleSpriteOffsets(): void {
    const amount = SPRITE_SHUFFLE_AMOUNTS[this.spriteShufflePhase]
    this.spriteShufflePhase = (this.spriteShufflePhase + 1) % SPRITE_SHUFFLE_AMOUNTS.length
    for (let slot = 0; slot < this.spriteGroupOffsets.length; slot++) {
      const base = this.spriteGroupOffsets[slot]
      if (base < 0x28) continue
      const offset = base + amount
      this.spriteGroupOffsets[slot] = offset > 0xff ? (offset & 0xff) + 0x28 : offset
    }
  }

  step(buttons: number, intervalPhase: number, phase: number):
    Pick<GameSoundCues, 'areaMusic' | 'eventMusic'> | undefined {
    const transitionContactDraw = this.uploadedPlayerDraw === undefined && !this.entranceActive
      && this.sideExitPhase === undefined && this.verticalPipeTicks === undefined && this.castleEndTask === undefined
      ? this.snapshotPlayerDraw() : undefined
    this.directPlayerDrawPending = false
    const wasThrowing = this.playerArtwork.throwingRows !== 0
    this.preWhirlpoolY = undefined
    this.postDrawHitArtwork = undefined
    this.timerWroteThisStep = false
    this.colorWroteThisStep = false
    this.hudWroteThisStep = false
    this.lastStepPhase = phase
    this.scrolledThisStep = false
    this.slotFiveState = undefined
    this.slotFiveIsFlower = false
    this.player.setArtworkFrame(phase)
    const entranceSetup = this.entranceSetupPending
    const previousUpload = this.entranceSpriteUploadPending
    const pipeIntro = this.pipeIntroPhase === 'complete' ? undefined : this.pipeIntroPhase
    const descendingPipe = this.verticalPipeTicks !== undefined
    const climbingOut = this.player.vineAutoClimbing
    const flagpole = this.flagpole
    const flagpoleSequence = flagpole !== undefined && flagpole.phase !== 'waiting'
    const stagedTransition = previousUpload !== undefined
      && (this.entranceRise || this.neutralEntrance !== undefined || this.vineEntranceActive || pipeIntro !== undefined
        || descendingPipe || this.sideExitPhase === 'entering' || climbingOut || flagpoleSequence)
    const mushroomGrowth = this.player.isGrowingFromMushroom
    const fireFlowerTransition = this.player.isChangingToFire
    const transforming = mushroomGrowth || fireFlowerTransition
    if (previousUpload !== 'death' && previousUpload !== 'injury' && !(previousUpload === 'growth' && transforming)) {
      this.entranceSpriteUploadPending = entranceSetup ? 'setup' : stagedTransition ? this.vineEntranceActive ? 'vine' : 'player'
        : previousUpload === 'player' || previousUpload === 'vine' || previousUpload === 'growth' ? 'firstControl' : undefined
    }
    const wasInjuryBlinking = this.player.isInjuryBlinking
    const injuryHoldsInput = this.player.injurySkipsNextInput
    const deathHoldsInput = this.player.isDying
    const timersRunning = this.player.timersRunOnNextTick
    const intervalTick = timersRunning && intervalPhase === INTERVAL_TIMER_RELOAD
    this.blockObjects.tickTimers(!timersRunning, intervalTick)
    const powerUp = this.blockObjects.powerUp
    if (timersRunning) {
      this.enemies.tickSlotFiveBowserFrameTimer()
      powerUp.tickFrameTimer()
    }
    if (intervalTick) {
      this.enemies.tickOrdinaryCastleFlagIntervals()
      // A player block hit can replace the physical Koopa before the enemy scan.
      this.enemies.tickSpecialKoopaInterval()
      if (powerUp.intervalTimer > 0) powerUp.intervalTimer--
    }
    if (intervalTick) this.player.tickIntervalTimers()
    if (previousUpload === 'injury' && !this.player.isInjuryBlinking) this.entranceSpriteUploadPending = undefined
    if (this.castleEndTask !== undefined) {
      if (intervalTick && this.worldEndTimer > 0) this.worldEndTimer--
      return this.stepCastleEnd(buttons, phase)
    }
    if (timersRunning && this.timerTicks > 0) this.timerTicks--
    const walkingToCastle = flagpole?.phase === 'finished'
    const skipFlagpoleSlide = flagpole?.phase === 'sliding' && !this.flagpoleOwnsSlot
    if (skipFlagpoleSlide) flagpole.phase = 'finished'
    if (this.flagpoleSoundPending) {
      this.flagpoleSoundPending = false
      if (flagpole?.phase === 'sliding' && this.flagpoleOwnsSlot) this.player.queueSquareOneCue(Sfx_Flagpole)
    }
    const pipeMotion: SidePipeMotion | undefined = this.sideExitPhase === 'entering' ? 'exiting' : pipeIntro
    const entranceMotion = entranceSetup || this.neutralEntrance !== undefined || this.entranceRise || this.vineEntranceActive
    const neutralEntranceReady = !entranceSetup && this.neutralEntrance !== undefined && this.player.y >= ENTRY_CONTROL_Y
    // Prior neutral drop ticks ran PlayerCtrlRoutine and built the collision box.
    let entranceReadyWithBox = neutralEntranceReady && this.entranceDropMoved
    const movingOnArrivalVine = this.vineEntranceActive && this.enemies.entranceVineReady
    const ascendingArrivalVine = movingOnArrivalVine && this.player.y >= VINE_ENTRANCE_STEP_OFF_Y
    const playerButtons = this.player.filterControllerButtons(
      movingOnArrivalVine ? ascendingArrivalVine ? Up_Dir : Right_Dir
        : entranceMotion || this.verticalPipeTicks !== undefined ? 0
        : flagpole?.phase === 'sliding' ? flagpole.slideButtons(this.player.y)
        : walkingToCastle || pipeMotion ? Right_Dir : buttons,
    )
    let eventMusic: EventMusicTrack | undefined
    let scrollAmount = 0
    const scrollView = (displacement?: number) => {
      scrollAmount = this.scrollFromPlayer(displacement)
      this.scrolledThisStep = scrollAmount !== 0
      return { minX: this.scrollX, maxX: this.scrollX + 0xef }
    }
    if (entranceSetup) {
      // Task 0 schedules PlayerEntrance but still runs the actor pass below.
      this.entranceSetupPending = false
      if (this.vineEntranceActive) {
        this.player.beginVineEntrance()
        this.enemies.spawnVine((this.player.x + 8) & ~0x0f, this.player.y)
        this.blockObjects.queueSquareTwoCue(Sfx_GrowVine)
      }
    } else if (this.entranceRise) {
      if (--this.player.y <= PIPE_EMERGENCE_Y) this.entranceRise = false
    } else if (this.verticalPipeTicks !== undefined) {
      this.player.tickFrameWithoutMovement()
      this.player.y = (this.player.y + 1) & 0xff
      this.verticalPipeTicks--
      scrollView()
    } else if (neutralEntranceReady) {
      this.neutralEntrance = undefined
    } else if (!skipFlagpoleSlide && (!this.vineEntranceActive || movingOnArrivalVine)) {
      if (ascendingArrivalVine) {
        // VineEntr fills the entry hole in block buffer 1, without a nametable write.
        this.parser.blockBuffer.setMetatile(4, 0x0b, 0x08)
      }
      this.player.step(this.parser.blockBuffer, playerButtons, scrollView, this.blockObjects, pipeMotion, ascendingArrivalVine, true)
      if (!climbingOut && this.player.vineAutoClimbing) this.stageTransitionContact(transitionContactDraw)
      if (this.neutralEntrance === 'drop') this.entranceDropMoved = true
      if (movingOnArrivalVine && (this.player.x & 0xff) >= VINE_ENTRANCE_READY_X) {
        this.vineEntranceActive = false
        this.player.finishVineEntrance()
        entranceReadyWithBox = true
      }
      if (this.tryHandleAxeContact()) {
        this.uploadedPlayerDraw ??= transitionContactDraw
        this.entranceSpriteUploadPending = undefined
        this.axeContactFrame = true
        this.player.finishWalkAnimation()
        this.columnStream.step(scrollAmount, false)
        this.spriteX = this.player.x - this.scrollX
        return
      }
      const warpGroup = this.warpZoneControl === 0 ? 0 : ((this.warpZoneControl & 3) + 4)
      if (!entranceMotion && !walkingToCastle && this.player.verticalPipeContact
        && (warpGroup === 0 || warpGroup === 4 || warpGroup === 5 || warpGroup === 6)) {
        const x = this.player.x & 0xff
        const world = warpGroup === 0 ? undefined : WarpZoneDestinations[warpGroup][x < 0x60 ? 0 : x < 0xa0 ? 1 : 2]
        if (warpGroup === 0 || world !== undefined) {
          this.warpDestinationWorld = world
          if (world !== undefined) eventMusic = Silence
          this.verticalPipeTicks = VERTICAL_PIPE_TICKS
          this.stageTransitionContact(transitionContactDraw)
          this.queuedStarPalette = 0
          this.player.queueSquareOneCue(Sfx_PipeDown_Injury)
        }
      }
      if (!entranceMotion && !walkingToCastle && this.player.sidePipeContact) {
        // PipeDwnS checks the sprite attributes before setting the pipe priority bit.
        if (!this.playerBehindBackground && this.queuedStarPalette === 0) this.player.queueSquareOneCue(Sfx_PipeDown_Injury)
        const countdown = (this.player.x & 0x0f) === 0 ? undefined : this.scrollX < 0x100 ? 0xa0 : 0x34
        // SetCATmr runs even if ChkGERtn leaves the already scheduled vertical task in place.
        if (this.verticalPipeTicks !== undefined) {
          if (countdown !== undefined) this.verticalPipeTicks = countdown
        } else {
          if (pipeIntro) this.pipeIntroPhase = 'entering'
          else {
            this.sideExitPhase = 'entering'
            this.stageTransitionContact(transitionContactDraw)
          }
          if (countdown !== undefined) this.pipeChangeTicks = countdown
        }
      }
    }
    if (!entranceMotion && this.player.y >= FOREGROUND_PRIORITY_Y
      && (!this.player.isDying || this.player.deathMovementActive)) this.entranceBehindBackground = false
    if (pipeMotion === 'entering' || pipeMotion === 'exiting') {
      this.pipeChangeTicks = (this.pipeChangeTicks - 1) & 0xff
      if (this.pipeChangeTicks === 0) {
        if (pipeMotion === 'exiting') this.sideExitPhase = 'complete'
        else this.pipeIntroPhase = 'complete'
      }
    }
    if (this.pipeTransitionComplete) {
      // ChgAreaMode leaves GameCoreRoutine before the actor pass.
      this.entranceSpriteUploadPending = undefined
      this.spriteX = this.player.x - this.scrollX
      this.fireballs.hideSprites()
      return this.pipeIntroPhase === 'complete' ? { eventMusic: Silence } : undefined
    }
    const contact = this.player.flagpoleContact
    if (!skipFlagpoleSlide && this.verticalPipeTicks === undefined && flagpole && contact !== undefined && contact * 16 === flagpole.x) {
      if (flagpole.phase === 'waiting') {
        this.scrollLocked = true
        this.enemies.clearCannonBills()
        flagpole.grab(this.player.y)
        this.stageTransitionContact(transitionContactDraw)
        eventMusic = Silence
        this.flagpoleSoundPending = true
        this.player.grabFlagpole(flagpole.x, this.scrollX)
      } else if (flagpole.phase === 'sliding' && this.player.state !== PlayerState.Climbing) {
        this.scrollLocked = true
        this.player.grabFlagpole(flagpole.x, this.scrollX)
      } else if (walkingToCastle) {
        this.player.grabFlagpole(flagpole.x, this.scrollX, true)
      }
    }
    if (walkingToCastle) {
      if (this.player.y >= 0xae && this.scrollLocked) {
        this.scrollLocked = false
        eventMusic = EndOfLevelMusic
      }
      if (this.player.rightBlocked) {
        if (!this.castleEntered) this.castleFlagTask = 'selectFireworks'
        this.queuedStarPalette = 0
      }
      if (this.castleFlagTask === 'areaReady') {
        this.uploadedPlayerDraw ??= transitionContactDraw
        this.entranceSpriteUploadPending = undefined
        this.castleExitDrawHeld = true
        this.spriteX = this.player.x - this.scrollX
        this.fireballs.hideSprites()
        this.columnStream.step(scrollAmount, false)
        return
      }
    }
    if (this.player.y >= 0x100 && (!deathHoldsInput || this.player.deathMovementActive)) {
      this.scrollLocked = true
      this.lifeLossCheckPending = this.player.hasLostLife && !this.cloudExitComplete
    }
    if (this.cloudExitComplete) {
      this.uploadedPlayerDraw ??= transitionContactDraw
      this.entranceSpriteUploadPending = undefined
      this.player.finishWalkAnimation()
      this.spriteX = this.player.x - this.scrollX
      return
    }
    const enteringPipe = this.verticalPipeTicks !== undefined || this.sideExitPhase !== undefined
    const actorButtons = enteringPipe || this.player.vineAutoClimbing ? 0 : playerButtons
    const pipeContact = enteringPipe && !descendingPipe && pipeMotion !== 'exiting'
    const throwButtons = pipeContact ? playerButtons : actorButtons
    // These tasks leave the A/B latch untouched when they skip player control.
    const holdsInput = entranceSetup || fireFlowerTransition || mushroomGrowth || descendingPipe || injuryHoldsInput
      || deathHoldsInput || skipFlagpoleSlide
    const fireballButtons = holdsInput ? undefined : throwButtons
    this.fireballs.step(phase, this.scrollX, fireballButtons, this.player, this.fireballSpriteOffsets)
    // ProcFireball_Bubble can seed the animation timer before AnimationControl checks it.
    this.player.finishWalkAnimation()
    this.airBubbles?.step(this.player, this.scrollX, timersRunning, this.bubbleSpriteOffsets)
    const scriptedMovement = walkingToCastle || skipFlagpoleSlide || pipeMotion !== undefined || (entranceMotion && !entranceReadyWithBox)
      || enteringPipe || this.player.vineAutoClimbing || (deathHoldsInput && timersRunning)
    const alternateOamOffset = this.blockSpriteOffsets[this.blockObjects.alternateOamSlot]
    this.stagedCastleFlagDraws.clear()
    this.nextFireworkSprites = []
    const platformDisplacement = this.enemies.step(
      this.scrollX, this.tasks.remainingTasks, this.player, scriptedMovement, timersRunning, this.spriteX, intervalTick, scrollAmount,
      phase, this.enemySpriteOffsets, alternateOamOffset, true,
    )
    // The stationary death task skips ScrollHandler, so its pending platform carry survives.
    if (!deathHoldsInput) this.platformDisplacement = platformDisplacement
    if (descendingPipe || fireFlowerTransition) this.player.updatePoseWithoutMovement()
    if (this.player.isSpriteVisible) this.spriteX = this.player.x - this.scrollX
    for (const slot of this.fireworks.keys()) {
      if (!this.enemies.hasFireworkSlot(slot)) this.fireworks.delete(slot)
    }
    this.nextCastleFlagSprites = []
    for (const [slot, draw] of this.stagedCastleFlagDraws) {
      if (this.enemies.castleFlagAt(slot)) this.nextCastleFlagSprites.push(draw)
    }
    if (!this.enemies.ordinaryPowerUpDispatched) {
      const prePowerUpState = powerUp.state ?? 0
      const position = this.enemies.slotFiveSpringOrVinePosition
      if (position) powerUp.syncAliasedPosition(position)
      else if (this.enemies.castleFlagSlot === 5) {
        powerUp.syncAliasedPosition({ x: this.enemies.castleFlagWorldX, y: this.castleFlagY ?? 0x90 })
      }
      this.enemies.recordPowerUpRelativeX(
        powerUp.step(phase, this.scrollX, this.player.isFrozen, this.player.x, this.enemySpriteOffsets[5],
          false, undefined, 0, undefined, true),
      )
      if (prePowerUpState !== 0) {
        this.slotFiveState = powerUp.state ?? 0
        this.slotFiveIsFlower = powerUp.isFlower
      }
    }
    const collected = scriptedMovement ? undefined : powerUp.collect(phase, this.scrollX, this.player)
    if (collected !== undefined) {
      // HandlePowerUpCollision calls EraseEnemyObject for slot 5, clearing EnemyFrameTimer+5 (FrenzyEnemyTimer).
      this.enemies.clearFrenzyTimer()
      this.blockObjects.queueSquareTwoCue(Sfx_PowerUpGrab)
    } else if (!this.enemies.ordinaryPowerUpDispatched) {
      const wasOccupied = powerUp.occupied
      powerUp.trimOffscreen(this.scrollX)
      if (wasOccupied && !powerUp.occupied) this.enemies.clearFrenzyTimer()
    }
    const pickupAward = powerUp.stepScorePopup(alternateOamOffset, this.enemySpriteOffsets[5])
    if (pickupAward !== undefined) {
      if (pickupAward === 'points') this.powerUpScore += 1000
      else if (typeof pickupAward === 'number') this.powerUpScore += pickupAward
      else this.powerUpLives++
      this.vramBuffer1.addScoreAndCoinWrite()
    }
    this.player.updateSwimAnimation(actorButtons)
    this.player.updateFireballThrow(throwButtons)
    const artworkBeforeLateHits = this.player.canTakeEnemyHit
      ? snapshotPlayerArtwork(this.player) : undefined
    this.blockObjects.step(phase, this.scrollX, walkingToCastle, this.blockSpriteOffsets)
    this.blockObjects.miscObjects.step(phase, scrollAmount, this.scrollX, this.player, this.miscSpriteBases)
    this.enemies.stepCannons(this.scrollX, this.player, timersRunning, !scriptedMovement, phase, this.enemySpriteOffsets)
    if (this.player.isDying || this.player.isInjuryBlinking) this.postDrawHitArtwork = artworkBeforeLateHits
    if (this.area.areaType === AreaType.Water) this.processWhirlpools(phase)
    if (flagpole && this.flagpoleOwnsSlot && this.player.state === PlayerState.Climbing) {
      const previousScore = flagpole.score
      powerUp.yPositionFraction = flagpole.step(this.player.y, powerUp.yPositionFraction)
      if (flagpole.score !== previousScore) this.vramBuffer1.addScoreAndCoinWrite()
    }
    this.nextFlagpoleSprite = this.flagpoleOwnsSlot ? flagpole?.sprite(this.scrollX, this.enemySpriteOffsets[5]) : undefined
    const fireFlowerEnding = fireFlowerTransition && !this.player.isChangingToFire
    this.playerPalette = this.player.paletteWithStar(fireFlowerEnding ? 0 : this.queuedStarPalette)
    const timerMusic = this.runGameTimer()
    if (!deathHoldsInput && this.player.isDying) this.stageTransitionContact(transitionContactDraw, 'death')
    else if (!wasInjuryBlinking && this.player.isInjuryBlinking) this.stageTransitionContact(transitionContactDraw, 'injury')
    else if (!transforming && (this.player.isGrowingFromMushroom || this.player.isChangingToFire)
      && this.entranceSpriteUploadPending !== 'injury') {
      this.stageTransitionContact(transitionContactDraw, 'growth')
    }
    if (this.entranceSpriteUploadPending === undefined && (wasThrowing || this.playerArtwork.throwingRows !== 0)) {
      this.stageTransitionContact(transitionContactDraw, 'throw')
    }
    this.hudWroteThisStep = this.vramBuffer1.hasScoreWrite || this.vramBuffer1.hasCoinWrite
    if ((phase & 7) === 0 && this.vramBuffer1.tryAddColorWrite()) {
      this.colorWroteThisStep = true
      this.pendingBackgroundColor = ColorRotatePalette[this.colorRotationIndex]
      this.colorRotationIndex = (this.colorRotationIndex + 1) % ColorRotatePalette.length
    }
    const areaMusic = collected === 'star' ? StarPowerMusic
      : this.player.y < 0x100 && this.player.starIntervalsRemaining === 4 && intervalPhase === 0
        ? this.musicTrack : undefined
    if (!this.deathMusicRequested && (this.player.isDying || (this.player.y >= 0x100 && !this.area.header.cloudTypeOverride))) {
      this.deathMusicRequested = true
      eventMusic = DeathMusic
    }
    // The star palette is written after the source engine has drawn Mario for this frame.
    this.queuedStarPalette = this.player.starPaletteForFrame(phase)
    this.columnStream.step(scrollAmount, !this.blockObjects.hasPendingRemoval)
    eventMusic ??= timerMusic
    return areaMusic === undefined && eventMusic === undefined ? undefined : { areaMusic, eventMusic }
  }

  private checkCastleLoop(): number | undefined {
    if (!this.parser.loopCommand || this.parser.currentColumnPos !== 0) return
    const multiLoop = this.worldNumber === World7
    const checkpoints = multiLoop ? WORLD_SEVEN_CASTLE_LOOPS
      : this.worldNumber === World8 ? WORLD_EIGHT_CASTLE_LOOPS : WORLD_FOUR_CASTLE_LOOPS
    const checkpoint = checkpoints.find(loop => loop.page === this.parser.currentPageLoc)
    if (!checkpoint) return
    this.parser.clearLoopCommand()
    const correct = (this.player.y & 0xff) === checkpoint.y && this.player.state === PlayerState.Grounded
    if (multiLoop) {
      if (correct) this.multiLoopCorrect++
      if (++this.multiLoopPasses < 3) return
      const allCorrect = this.multiLoopCorrect === 3
      this.multiLoopPasses = this.multiLoopCorrect = 0
      if (allCorrect) return
    } else if (correct) return

    this.parser.rewindLoop(checkpoint.offset)
    this.player.x -= 0x400
    this.scrollX -= 0x400
    return this.scrollX
  }

  private processWhirlpools(phase: number): void {
    const { x, y } = this.player
    let center: number | undefined
    for (let i = this.whirlpools.length - 1; i >= 0; i--) {
      const { left, length } = this.whirlpools[i]
      if (((left >> 8) & 0xff) !== 0 && x >= left && x <= left + length) {
        center = left + (length >> 1)
        break
      }
    }
    // The pull runs after the player sprite has been composed for this frame.
    if (this.player.applyWhirlpool(center, (phase & 1) !== 0)) this.preWhirlpoolY = y
  }

  private scrollFromPlayer(displacement = this.savedScrollDisplacement): number {
    const combinedDisplacement = displacement + this.platformDisplacement
    this.savedScrollDisplacement = combinedDisplacement
    this.platformDisplacement = 0
    if (this.scrollLocked) return 0
    const amount = getScrollAmount(this.spriteX & 0xff, combinedDisplacement, this.player.sideCollisionTimer)
    this.scrollX += amount
    return amount
  }

  private tryHandleAxeContact(): boolean {
    const contact = this.player.axeContact
    if (!contact) return false
    this.blockObjects.clearMetatile(contact.column, contact.row)
    this.castleEndTask = 'bridgeCollapse'
    this.fireballs.hideSprites()
    return true
  }

  private stepCastleEnd(buttons: number, nmiFrame: number): Pick<GameSoundCues, 'eventMusic'> | undefined {
    const walking = this.castleEndTask === 'victoryWalk'
    this.entranceSpriteUploadPending = 'victory'
    this.axeContactFrame = false
    if (!walking) this.player.tickFrameWithoutMovement()
    let eventMusic: EventMusicTrack | undefined
    if (this.castleEndTask === 'bridgeCollapse') {
      const result = this.enemies.stepBridgeCollapse(this.scrollX, this.player, nmiFrame, this.enemySpriteOffsets)
      if (result === 'finished') {
        this.castleEndTask = 'setupVictory'
        eventMusic = Silence
      } else if (result !== undefined) {
        // RemBridge patches the nametable only; the axe handler already cleared collision.
        this.blockObjects.queueBlankMetatile((result & 0x1f) >> 1, (result - 0x2080) >> 6)
      }
    } else if (this.castleEndTask === 'setupVictory') {
      this.victoryDestinationPage = ((this.scrollX + 0xff) >> 8) + 1
      this.castleEndTask = 'victoryWalk'
      eventMusic = EndOfCastleMusic
    } else if (walking) {
      this.stepVictoryWalk()
    } else if (this.castleEndTask === 'victoryMessages') {
      eventMusic = this.stepVictoryMessages()
    }
    if (this.isWorldEnding(buttons)) {
      this.enemies.hideSprites()
    } else if (this.castleEndTask !== 'bridgeCollapse') {
      this.enemies.stepVictory(this.scrollX, this.tasks.remainingTasks, this.player, this.spriteX, nmiFrame, this.enemySpriteOffsets)
    }
    this.player.updateVictoryArtwork(walking)
    if (this.player.isSpriteVisible) this.spriteX = this.player.x - this.scrollX
    this.playerPalette = this.queuedStarPalette
    return eventMusic === undefined ? undefined : { eventMusic }
  }

  private stepVictoryWalk(): void {
    const destination = this.victoryDestinationPage
    const walking = (this.player.x >> 8) !== destination || (this.player.x & 0xff) < 0x60
    const buttons = walking ? Right_Dir : 0
    let playerScroll = 0
    this.player.step(this.parser.blockBuffer, buttons, displacement => {
      playerScroll = this.scrollFromPlayer(displacement)
      return { minX: this.scrollX, maxX: this.scrollX + 0xef }
    }, this.blockObjects)
    const touchedAxe = this.tryHandleAxeContact()

    // PlayerVictoryWalk applies its fixed-point scroll after normal player control.
    let forcedScroll = 0
    if ((this.scrollX >> 8) !== destination) {
      const fraction = this.victoryScrollFraction + 0x80
      forcedScroll = 1 + (fraction >> 8)
      this.victoryScrollFraction = fraction & 0xff
      this.scrollX += forcedScroll
      this.player.clampToViewport(this.scrollX, this.scrollX + 0xef, buttons)
    } else if (!walking && !touchedAxe) {
      this.castleEndTask = 'victoryMessages'
    }
    this.columnStream.step(playerScroll + forcedScroll, forcedScroll !== 0 && !this.blockObjects.hasPendingRemoval)
  }

  private stepVictoryMessages(): typeof VictoryMusic | undefined {
    const finalWorld = this.worldNumber === World8
    const ticks = this.victoryMessageTicks
    const beat = Math.floor(ticks / VICTORY_MESSAGE_BEAT)
    let eventMusic: typeof VictoryMusic | undefined
    if (ticks % VICTORY_MESSAGE_BEAT === 0) {
      this.pendingVictoryMessage = (finalWorld ? PRINCESS_MESSAGE_BEATS : RETAINER_MESSAGE_BEATS)[beat]
      if (finalWorld && beat === 3) eventMusic = VictoryMusic
    }
    // The retainer checks beat four before incrementing; the princess exits on the carry into seven.
    if ((!finalWorld && beat === 4) || (++this.victoryMessageTicks === 7 * VICTORY_MESSAGE_BEAT)) {
      this.worldEndTimer = 6
      this.castleEndTask = 'endWorld'
    }
    return eventMusic
  }

  resolveMusicGates(eventMusicActive: boolean): void {
    if (!eventMusicActive) {
      const exitSlot = this.castleExitCheckSlot
      if (exitSlot !== undefined) {
        this.castleFlagTask = 'areaReady'
        // Later slots would see task 5 on this scan and skip DrawStarFlag.
        for (const [slot, draw] of this.stagedCastleFlagDraws) {
          if (slot > exitSlot) this.nextCastleFlagSprites = this.nextCastleFlagSprites.filter(sprite => sprite !== draw)
        }
      }
      if (this.lifeLossCheckPending) this.lifeLossReady = true
    }
    this.castleExitCheckSlot = undefined
    this.lifeLossCheckPending = false
  }

  private runCastleFlagTask(slot: number, phase: number): boolean {
    const flag = this.enemies.castleFlagAt(slot)
    if (this.parser.castleFlagColumn === undefined || !flag) return false
    if (this.castleFlagTask === 'selectFireworks') {
      const lastDigit = (this.timeRemaining ?? 0) % 10
      this.fireworksRemaining = lastDigit === 1 || lastDigit === 3 || lastDigit === 6 ? lastDigit : 0
      flag.state = lastDigit === 1 ? 5 : lastDigit === 3 ? 3 : 0
      this.castleFlagTask = 'awardTime'
      return false
    } else if (this.castleFlagTask === 'awardTime') {
      if (this.timeRemaining === undefined || this.timeRemaining === 0) {
        this.castleFlagTask = 'raiseFlag'
      } else {
        if ((phase & 4) !== 0) this.blockObjects.queueSquareTwoCue(Sfx_TimerTick)
        this.timeRemaining--
        this.castleScore += 50
        this.vramBuffer1.addScoreAndTimerWrite()
      }
      return false
    }

    let requestFirework = false
    if (this.castleFlagTask === 'raiseFlag' || this.castleFlagTask === 'flagRaised') {
      const y = flag.y ?? 0x90
      if ((y & 0xff) >= 0x72) {
        flag.y = y - 1
        this.castleFlagTask = 'raiseFlag'
      } else if (this.fireworksRemaining > 0 && this.fireworksRemaining < 0x80) {
        this.castleFlagTask = 'flagRaised'
        requestFirework = true
      } else {
        this.castleFlagTask = 'areaEndDelay'
        if (slot === 5) this.blockObjects.powerUp.intervalTimer = 6
        else flag.intervalTimer = 6
      }
    } else if (this.castleFlagTask === 'areaEndDelay') {
      const interval = slot === 5 ? this.blockObjects.powerUp.intervalTimer : flag.intervalTimer
      if (interval === 0) this.castleExitCheckSlot ??= slot
    } else return false

    if (flag.x !== undefined) {
      this.stagedCastleFlagDraws.set(slot, { x: flag.x - this.scrollX, y: flag.y ?? 0x90, oamOffset: this.enemySpriteOffsets[slot] })
    }
    return requestFirework
  }

  private initializeFirework(slot: number): FireworkState | undefined {
    const flagX = this.enemies.castleFlagWorldX
    if (this.parser.castleFlagColumn === undefined || flagX === undefined) {
      console.warn(`Cannot initialize firework in slot ${slot}: missing castle flag`)
      return
    }
    const remaining = (this.fireworksRemaining - 1) & 0xff
    const index = (remaining + this.fireworksPattern) & 0xff
    const position = FIREWORKS_OFFSETS[index]
    if (!position) {
      if (this.warnedFireworksPositionIndex !== index) {
        console.warn(`Cannot initialize firework in slot ${slot}: invalid position index ${index}`)
        this.warnedFireworksPositionIndex = index
      }
      return
    }
    this.warnedFireworksPositionIndex = undefined
    const [xOffset, y] = position
    this.fireworksRemaining = remaining
    const burst: FireworkState = { x: flagX - 0x30 + xOffset, y, frame: 0, timer: FIREWORKS_FRAME_TICKS }
    this.fireworks.set(slot, burst)
    return burst
  }

  private retainStreamFirework(
    slot: number, { x, y }: Pick<FireworkState, 'x' | 'y'>, counters: Pick<FireworkState, 'frame' | 'timer'>,
  ): void {
    this.fireworks.set(slot, { x, y, ...counters })
  }

  private replaceFireworkWithRear(slot: number): (ReturnType<typeof fireworkSpeeds> & { frameTimer?: number }) | undefined {
    const burst = this.fireworks.get(slot)
    if (!burst) return
    const base = this.enemySpriteOffsets[slot]
    this.nextFireworkSprites = this.nextFireworkSprites.filter(sprite => sprite.oamOffset !== base)
    const speeds = fireworkSpeeds(burst)
    return slot === 5 ? { ...speeds, frameTimer: this.blockObjects.powerUp.enemyFrameTimer } : speeds
  }

  private runFirework(slot: number, screenLeftX: number): void {
    const burst = this.fireworks.get(slot)
    if (!burst) return
    burst.timer = (burst.timer - 1) & 0xff
    if (burst.timer === 0) {
      burst.timer = FIREWORKS_FRAME_TICKS
      burst.frame = (burst.frame + 1) & 0xff
      if (burst.frame >= 3) {
        this.enemies.releaseFireworkSlot(slot, burst)
        if (slot === 5) this.blockObjects.powerUp.retainDisplacedMotion(fireworkSpeeds(burst))
        this.fireworks.delete(slot)
        this.blockObjects.queueSquareTwoCue(Sfx_Blast)
        this.castleScore += 500
        this.vramBuffer1.addScoreAndTimerWrite()
        return
      }
    }
    const x = burst.x - screenLeftX
    this.enemies.recordPowerUpRelativeX(x & 0xff)
    if (burst.frame > 4) {
      if (burst.warnedPose !== burst.frame) {
        console.warn(`Cannot draw inherited firework pose ${burst.frame} in slot ${slot}`)
        burst.warnedPose = burst.frame
      }
      return
    }
    burst.drawn = true
    this.nextFireworkSprites.push({ x, y: burst.y, frame: burst.frame, oamOffset: this.enemySpriteOffsets[slot] })
  }

  private runGameTimer(): typeof TimeRunningOutMusic | undefined {
    if (this.entranceActive || this.verticalPipeTicks !== undefined || this.sideExitPhase !== undefined || this.timeRemaining === undefined
      || this.timerTicks !== 0 || this.player.isDying || this.player.y >= 0x100 || this.player.vineAutoClimbing) return
    if (this.flagpole && this.flagpole.phase !== 'waiting') return

    if (this.timeRemaining === 0) {
      // The graphics pass already ran; the death state is for the next draw.
      this.postDrawHitArtwork = snapshotPlayerArtwork(this.player)
      this.player.dieFromTimeUp()
      this.timedOut = true
    } else {
      const warning = this.timeRemaining === 100 ? TimeRunningOutMusic : undefined
      this.timeRemaining--
      this.timerTicks = GAME_TIMER_TICKS
      this.timerWroteThisStep = true
      this.vramBuffer1.addTimerWrite()
      return warning
    }
  }
}

interface AreaHandoff {
  worldNumber: number
  levelNumber: number
  areaNumber: number
  areaPointer: number
  entrancePage?: number
  pipeExit?: true
  vineEntrance?: true
  cloudReturn?: true
}

type IntermissionCard = 'areaIntro' | 'timeUp' | 'retry' | 'gameOver'
type PlayfieldView = 'background' | 'full'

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
  screen: 'playing' | 'areaTransition' | 'title' | IntermissionCard = 'playing'
  attempt: AreaAttempt
  private scoreBeforeAttempt = 0
  private coinsBeforeAttempt = 0
  private intermissionIntervals = 0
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
  private _numberOfPlayers = OnePlayerGame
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
  private fireballSlotStates: FireballSlotState[] = [{ xPositionFraction: 0, yPositionFraction: 0, yMoveForce: 0 }, { xPositionFraction: 0, yPositionFraction: 0, yMoveForce: 0 }]

  constructor(
    private readonly initialArea: ResolvedAreaData,
    private readonly areaSources: AreaDataSources = availableAreaData,
  ) {
    this.checkpointArea = initialArea
    this.attempt = new AreaAttempt(initialArea, 0, true, this.worldNumber, this.areaNumber, this.randomRegister,
      { estimateParams: this.estimateParams })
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
    this._worldSelectUnlocked = false
    this._selectedWorld = World1
    this.worldSelectTimer = 0
    this.demoTimer = DEMO_TIMER_RELOAD
    this.demoEngine = undefined
    this.demoActive = false
    this.titleSetupTicks = 0
    this.gameOverScreenTimer = 0
    this.intermediateScreenTimer = 0
    this.continueWorld = World1
    this.swappedForRetry = false
    this.pendingArea = undefined
    this.areaPreload = undefined
    this.postPreloadScreenTicks = 0
    this.intermissionIntervals = 0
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
      { estimateParams: this.estimateParams })
    this.screen = 'title'
    this.uploadedPlayfield = undefined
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

  get numberOfPlayers(): number {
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
  get intermissionPlayerName(): 'MARIO' | 'LUIGI' | undefined {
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
    if (this.screen === 'playing' && !this._paused && !this.areaInitializedSinceStep) {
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
        else if (this.screen !== 'gameOver') this.intermissionIntervals = INTERMISSION_INTERVALS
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
      if (this.intermediateScreenTimer === 0 && this.intermissionIntervals === 0) this.stepAreaPreload()
    } else if (this.screen === 'areaTransition') {
      if (this.intermissionIntervals === 0) this.stepAreaPreload()
    } else if (this.screen === 'timeUp') {
      if (this.timeUpExitPending) {
        this.timeUpExitPending = false
        this.screen = this.lives > 0 ? 'retry' : 'gameOver'
        this.intermissionIntervals = this.screen === 'retry' ? INTERMISSION_INTERVALS : 0
        if (this.screen === 'retry') this.intermediateScreenTimer = INTERMEDIATE_SCREEN_TICKS
        else this.gameOverScreenTimer = GAME_OVER_SCREEN_TICKS
      } else if (this.intermissionIntervals === 0) {
        this.intermissionIntervals = INTERMISSION_INTERVALS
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
        const pages = HalfwayPageNybbles[this.worldNumber * 2 + ((this.levelNumber & 2) >> 1)]
        const halfwayPage = (pages >> ((this.levelNumber & 1) === 0 ? 4 : 0)) & 0x0f
        this.retryPage = this.attempt.scrollX >= halfwayPage * 0x100 ? halfwayPage : 0
        this.areaInitializationSilencePending = true
        this.syncSave(this.onscreenSave)
        const { swapped, currentPlayer } = transposePlayers(
          this._numberOfPlayers, this._currentPlayer, this.onscreenSave, this.offscreenSave)
        this._currentPlayer = currentPlayer
        if (swapped) {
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
      { estimateParams: this.estimateParams })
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
      this.swappedForRetry = true
      this.lives = this.onscreenSave.lives
      this.currentWorld = this.onscreenSave.worldNumber
      this.levelNumber = this.onscreenSave.levelNumber
      this.areaNumber = this.onscreenSave.areaNumber
      this.checkpointArea = this.resolveSavedArea(this.currentWorld, this.areaNumber)
      this.scoreBeforeAttempt = this.onscreenSave.score
      this.coinsBeforeAttempt = this.onscreenSave.coins
      this.retryPage = this.onscreenSave.halfwayPage
      this.pauseTimer = 0
      this.pauseStartGuard = false
      this.frameCounter = 0
      this.screen = 'retry'
      this.intermediateScreenTimer = INTERMEDIATE_SCREEN_TICKS
      this.intermissionSetupTicks = INTERMEDIATE_SETUP_TICKS
      this.intermissionIntervals = 0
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
        previousTime: newGame ? undefined : this.attempt.timerDigits,
        timerReloadRequested: !fromEntrance || this.attempt.timerReloadPending,
        runStandingEntrance: true,
        deferPreload: true,
        estimateParams: this.estimateParams,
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
    return true
  }

  private requestArea(areaNumber: number, levelNumber: number, worldNumber = this.worldNumber): AreaHandoff {
    return this.pendingArea ??= { worldNumber, levelNumber, areaNumber, areaPointer: findAreaPointer(worldNumber, areaNumber) }
  }

  private requestEntranceDestination(kind: 'pipe' | 'pipeExit' | 'vine' | 'cloudReturn'): AreaHandoff {
    if (this.pendingArea) return this.pendingArea
    const entrance = this.attempt.enemies.entrance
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

  private startAttempt(area: ResolvedAreaData, page: number, hidden1UpAvailable: boolean,
    options: Pick<AttemptOptions, 'retry' | 'previousTime' | 'deferPreload'> = {},
  ): void {
    // Preserve fireball slot fractional motion bytes across area transitions
    this.fireballSlotStates = this.attempt.fireballs.getSlotStates()
    this.attempt = new AreaAttempt(area, page, hidden1UpAvailable, this.worldNumber, this.areaNumber, this.randomRegister, {
      levelNumber: this.levelNumber,
      primaryHardMode: this.attempt.primaryHardMode,
      fireballSlotStates: this.fireballSlotStates,
      estimateParams: this.estimateParams,
      ...options,
    })
  }
}
