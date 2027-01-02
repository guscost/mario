/**
 * Player physics, state transitions, terrain collision, and animation
 * (`PlayerCtrlRoutine`, `PlayerMovementSubs`, `PlayerBGCollision`,
 * `PlayerGfxHandler` in `docs/SMBDIS_ASM.txt`).
 */
import { AXE_METATILE, isJumpspringMetatile, STRUCK_BLOCK_METATILE, VINE_METATILE, type BlockBuffer } from './blockBuffer'
import type { BlockObjects } from './blockObjects'
import { Sfx_BigJump, Sfx_Bump, Sfx_EnemyStomp, Sfx_Fireball, Sfx_PipeDown_Injury, Sfx_SmallJump, type SquareOneCue } from './constants/bitmasks'
import { A_Button, B_Button, Down_Dir, Left_Dir, Right_Dir, Up_Dir } from './constants/gameConstants'
import {
  FLAGPOLE_BALL_METATILE,
  FLAGPOLE_SHAFT_METATILE,
  HIDDEN_1UP_METATILE,
  HIDDEN_COIN_METATILE,
  SIDE_PIPE_BOTTOM_METATILE,
  SIDE_PIPE_TOP_METATILE,
  WARP_PIPE_TOP_LEFT,
  WARP_PIPE_TOP_RIGHT,
  WATER_PIPE_BOTTOM_METATILE,
  WATER_PIPE_TOP_METATILE,
} from './constants/metatiles'
import {
  Climb_Y_MForceData, Climb_Y_SpeedData,
  FallMForceData, FrictionData, InitMForceData, JumpMForceData, MaxLeftXSpdData, MaxRightXSpdData, PlayerYSpdData,
} from './constants/physics'
import { DEFAULT_GLITCH_TOGGLES, type GlitchToggles } from './glitches'
import { isCoinMetatile } from './metatileResolver'
import { imposeGravity, moveObjectHorizontally, moveObjectVertically, signedByte } from './objectMotion'

export const PlayerState = { Grounded: 0, Jumping: 1, Falling: 2, Climbing: 3 } as const
export type PlayerState = (typeof PlayerState)[keyof typeof PlayerState]

export const SMALL_PLAYER_SPRITE_Y_OFFSET = 16

const ENTRANCE_FALL_FORCE = 0x28
const MAX_Y_SPEED = 4
const DIFF_TO_HALT_JUMP = 1
const VINE_AUTO_CLIMB_Y = 0x20
const VINE_EXIT_Y = 0xe4 - 0x100
const HORIZONTAL_BUTTONS = Left_Dir | Right_Dir
// The ROM indexes these tables with facing minus one; 0 and 3 read neighboring bytes.
const climbSnapXAdders = [0x8a, -7, 7, -1]
const climbSnapPageAdders = [7, -1, 0, 0x18]
const SolidMTileUpperExt = new Uint8Array(4)
const ClimbMTileUpperExt = new Uint8Array(4)
const WALK_POSES = ['walk1', 'walk2', 'walk3'] as const
const jumpspringYOffsets = new Uint8Array(4)

export function loadPlayerTablesData(prgRom: Uint8Array): void {
  jumpspringYOffsets.set(prgRom.subarray(0x38b6, 0x38ba))
  SolidMTileUpperExt.set(prgRom.subarray(0x5f8b, 0x5f8f))
  ClimbMTileUpperExt.set(prgRom.subarray(0x5f96, 0x5f9a))
}
const jumpspringFrames = [1, 2, 1, 0] as const
export type PlayerPose = typeof WALK_POSES[number] | 'standing' | 'jump' | 'skid' | 'climb1' | 'climb2' | 'climbOverflow'
export type PlayerForm = 'small' | 'big' | 'fire'
export type SizePose = 'small' | 'intermediate' | 'big'
export type ShrinkSwimPose = 'small' | 'big'
export type SidePipeMotion = 'approach' | 'entering' | 'exiting'
const GROWTH_POSES = ['small', 'intermediate', 'small', 'intermediate', 'small', 'intermediate', 'big', 'small', 'intermediate', 'big'] as const

export type BlockInteractions = Pick<BlockObjects, 'tryHit' | 'tryCollectCoin'>

export interface CollisionBox {
  left: number
  top: number
  right: number
  bottom: number
}

export function boxesOverlap(first: CollisionBox, second: CollisionBox, byteY = false): boolean {
  if (first.left > second.right || first.right < second.left) return false
  if (!byteY) return first.top <= second.bottom && first.bottom >= second.top

  const firstTop = first.top & 0xff
  const firstBottom = first.bottom & 0xff
  const secondTop = second.top & 0xff
  const secondBottom = second.bottom & 0xff
  // SprObjectCollisionCore compares the first box (Y) against the second (X).
  if (firstTop === secondTop || firstTop === secondBottom) return true
  if (firstTop > secondTop) return firstTop < secondBottom || (firstBottom < firstTop && firstBottom >= secondTop)
  return firstBottom >= secondTop || (firstTop < secondBottom ? secondBottom < secondTop : firstBottom < firstTop)
}

export function playerInVerticalContactRange(y: number): boolean {
  // CheckPlayerVertical rejects Y >= $d0 on page 1 and Y <= -$20 on page 0.
  return y >= -31 && y < 0xd0
}

function blocksMovement(metatile: number): boolean {
  return metatile !== 0
    && !isClimbableMetatile(metatile)
    && metatile !== HIDDEN_COIN_METATILE && metatile !== HIDDEN_1UP_METATILE
    && !isCoinMetatile(metatile)
}

function isClimbableMetatile(metatile: number): boolean {
  return metatile >= ClimbMTileUpperExt[metatile >> 6]
}

export class MarioPlayer {
  state: PlayerState = PlayerState.Grounded
  pose: PlayerPose = 'standing'
  xSpeed = 0
  xPositionFraction = 0
  sideCollisionTimer = 0
  ySpeed = 0
  yMoveForce = 0
  yPositionFraction = 0
  stompChain = 0
  private facingDirection = Right_Dir
  private movingDirection = 0
  private collisionBits = HORIZONTAL_BUTTONS
  private xSpeedAbsolute = 0
  private xMoveForce = 0
  private runningTimer = 0
  private runningSpeed = false
  private poseDirections = 0
  private walkFrame = 0
  private walkTimer = 0
  private walkTimerSet = 7
  private walkAdvancePending = false
  private climbSideTimer = 0
  private vineClimb?: 'manual' | 'auto'
  private previousJumpHeld = false
  private jumpPressed = false
  private jumpspring?: { phase: 1 | 2 | 3 | 4; ticks: number; launchSpeed: number }
  private swimTimer = 0
  private whirlpoolActive = false
  private swimPoseFrame = 0
  private squareOneCue?: SquareOneCue
  private jumpOriginY = 0
  private verticalForce = ENTRANCE_FALL_FORCE
  private verticalForceDown = ENTRANCE_FALL_FORCE
  private deathTimer: number | undefined
  private uploadedFieryPalette: boolean
  private growthTimer = 0
  private growthFrame: number | undefined
  private growthResetDraw = false
  private fireTimer = 0
  private starTimer = 0
  private fireballThrowingTimer = 0
  private status: PlayerForm
  private frame = 0
  private nmiArtworkFrame?: number
  private injuryControl = 0
  private injuryTimer = 0
  private shrinkFrame: number | undefined
  private shrinkPose: 'small' | 'big' | undefined
  private big: boolean
  private crouching = false
  private controlCollisionBox?: CollisionBox
  private controlBoxScreenLeftX?: number
  private postStepX?: number
  private postStepY?: number
  throwingRows: 0 | 3 | 4 = 0
  flagpoleContact?: number
  axeContact?: { column: number; row: number }
  sidePipeContact = false
  verticalPipeContact = false

  constructor(
    public x: number, public y: number, form: PlayerForm = 'small', private readonly underwater = false,
    private readonly queuePlayerPalette?: (fiery: boolean) => void,
    big = form !== 'small',
    private readonly glitches: Readonly<Pick<GlitchToggles, 'vineTeleport' | 'moonwalking' | 'smallFireMario' | 'wallJumps'>> = DEFAULT_GLITCH_TOGGLES,
  ) {
    this.big = big
    this.status = form
    this.uploadedFieryPalette = this.isFiery
  }

  get form(): PlayerForm {
    return this.status
  }

  get facingLeft(): boolean {
    return (this.facingDirection & Right_Dir) === 0
  }

  get facingBits(): number {
    return this.facingDirection
  }

  get spriteFlipH(): boolean {
    return (this.facingDirection & Left_Dir) !== 0
  }

  get movingRight(): boolean {
    return this.movingDirection === Right_Dir
  }

  get movingDirectionBits(): number {
    return this.movingDirection
  }

  get rightBlocked(): boolean {
    return (this.collisionBits & Right_Dir) === 0
  }

  get isDying(): boolean {
    return this.deathTimer !== undefined
  }

  get deathMovementActive(): boolean {
    return this.deathTimer !== undefined && this.deathTimer < 0xf0
  }

  get isBig(): boolean {
    return this.big
  }

  get isFiery(): boolean {
    return this.status === 'fire'
  }

  get hasPowerUp(): boolean {
    return this.status !== 'small'
  }

  get usesFieryPalette(): boolean {
    return this.uploadedFieryPalette
  }

  uploadPlayerPalette(fiery: boolean): void {
    this.uploadedFieryPalette = fiery
  }

  private requestPlayerPalette(fiery: boolean): void {
    if (this.queuePlayerPalette) this.queuePlayerPalette(fiery)
    else this.uploadPlayerPalette(fiery)
  }

  get isCrouching(): boolean {
    return this.big && this.crouching
  }

  get bigPose(): PlayerPose | 'crouch' {
    return this.isCrouching && (this.state === PlayerState.Grounded || this.state === PlayerState.Jumping) ? 'crouch' : this.pose
  }

  get vineAutoClimbing(): boolean {
    return this.vineClimb === 'auto'
  }

  get vineAscentComplete(): boolean {
    return this.vineAutoClimbing && this.y < VINE_EXIT_Y
  }

  get swimFrame(): number | undefined {
    return this.underwater && this.state === PlayerState.Jumping && this.growthTimer === 0 ? this.swimPoseFrame : undefined
  }

  get swimKickColumn(): 0 | 1 | undefined {
    if ((this.artworkPhase & 4) !== 0) return undefined
    return (this.facingDirection & Right_Dir) !== 0 ? 0 : 1
  }

  applyWhirlpool(center: number | undefined, oddFrame: boolean): boolean {
    this.whirlpoolActive = center !== undefined && !this.isFrozen
    if (center === undefined || !this.whirlpoolActive) return false
    if (oddFrame) {
      if (this.x > center) this.x--
      else if (!this.rightBlocked) this.x++
    }
    imposeGravity(this, 0x10, 1)
    return true
  }

  get spritePalette(): number {
    return this.paletteWithStar()
  }

  paletteWithStar(starPalette = 0): number {
    return this.fireTimer !== 0 && this.fireTimer !== 0xff ? (this.artworkPhase >> 2) & 3 : starPalette
  }

  get isStarInvincible(): boolean {
    return this.starTimer !== 0
  }

  get starIntervalsRemaining(): number {
    return this.starTimer
  }

  startStarInvincibility(): void {
    this.starTimer = 0x23
  }

  tickIntervalTimers(): void {
    if (this.starTimer > 0) this.starTimer--
    if (this.injuryTimer > 0) this.injuryTimer--
  }

  tickFrameWithoutMovement(castleVictory = false): void {
    this.frame++
    if (castleVictory && this.injuryControl !== 0) {
      this.injuryControl--
      if (!this.glitches.smallFireMario && this.injuryControl === 0xf0) {
        this.big = this.hasPowerUp
        this.controlCollisionBox = undefined
      }
    }
    if (!this.isFrozen) this.tickWalkAndSideTimers()
  }

  updatePoseWithoutMovement(directions = 0): void {
    if (this.state === PlayerState.Climbing) this.updateClimbPose()
    else this.updatePose(directions)
  }

  updateVictoryArtwork(walking: boolean): void {
    if (!walking) this.updatePoseWithoutMovement(this.poseDirections)
    this.updateFireballThrow(this.poseDirections)
  }

  private tickWalkAndSideTimers(): void {
    if (this.sideCollisionTimer > 0) this.sideCollisionTimer--
    if (this.walkTimer > 0) this.walkTimer--
  }

  private tickFrameTimers(): void {
    if (this.runningTimer > 0) this.runningTimer--
    this.tickWalkAndSideTimers()
    if (this.climbSideTimer > 0) this.climbSideTimer--
    if (this.swimTimer > 0 && this.state !== PlayerState.Climbing) this.swimTimer--
  }

  starPaletteForFrame(frame: number): number {
    if (!this.isStarInvincible) return 0
    return (frame >> (this.starTimer >= 8 ? 1 : 3)) & 3
  }

  startFireballThrow(): void {
    this.squareOneCue = Sfx_Fireball
    this.fireballThrowingTimer = this.walkTimerSet
    this.walkTimer = this.walkTimerSet - 1
  }

  finishWalkAnimation(): void {
    if (!this.walkAdvancePending) return
    this.walkAdvancePending = false
    if (this.walkTimer !== 0) return
    this.walkTimer = this.walkTimerSet
    this.walkFrame = (this.walkFrame + 1) % WALK_POSES.length
  }

  updateFireballThrow(buttons: number): void {
    this.throwingRows = 0
    if (!this.isSpriteVisible) return
    const timer = this.fireballThrowingTimer
    this.fireballThrowingTimer = 0
    if (!this.isFiery || this.isFrozen || this.state === PlayerState.Climbing || timer === 0 || this.walkTimer >= timer) return

    this.fireballThrowingTimer = this.walkTimer
    this.throwingRows = this.xSpeed !== 0 || (buttons & HORIZONTAL_BUTTONS) !== 0 ? 3 : 4
  }

  updateSwimAnimation(buttons: number): void {
    if (this.swimFrame === undefined || this.shrinkPose !== undefined || this.isDying || !this.isSpriteVisible) return
    this.swimPoseFrame = this.walkFrame
    if (this.walkTimer === 0 && (this.swimTimer !== 0 || this.walkFrame !== 0 || (buttons & A_Button) !== 0)) {
      this.walkTimer = this.walkTimerSet
      this.walkFrame = (this.walkFrame + 1) % WALK_POSES.length
    }
  }

  get isFrozen(): boolean {
    if (this.deathTimer !== undefined) return this.deathTimer !== 0
    return this.growthTimer !== 0 || this.fireTimer !== 0 || this.injuryControl !== 0
  }

  get timersRunOnNextTick(): boolean {
    return this.deathTimer === 1 || this.injuryControl === 1 || !this.isFrozen
  }

  get deathHoldActive(): boolean {
    return this.deathTimer !== undefined && this.deathTimer > 1
  }

  tickDeathTimer(): number {
    if (this.deathTimer === undefined) return 0
    if (this.deathTimer > 0) this.deathTimer--
    return this.deathTimer
  }

  get isInjuryRecovering(): boolean {
    return this.injuryControl !== 0
  }

  get isInjuryBlinking(): boolean {
    return this.injuryTimer !== 0
  }

  get injurySkipsNextInput(): boolean {
    const nextTimer = this.injuryControl - 1
    return nextTimer >= 0xf0 || nextTimer === 0xc8
  }

  get shrinkSwimPose(): ShrinkSwimPose | undefined {
    return this.shrinkPose
  }

  get isChangingToFire(): boolean {
    return this.fireTimer !== 0
  }

  get isGrowingFromMushroom(): boolean {
    return this.growthTimer !== 0
  }

  filterControllerButtons(buttons: number): number {
    if (this.underwater && (this.y < 0 || this.y >= 0xd0)) return 0
    if (!this.glitches.moonwalking && (buttons & HORIZONTAL_BUTTONS) === HORIZONTAL_BUTTONS) {
      return buttons & ~HORIZONTAL_BUTTONS
    }
    return buttons
  }

  get sizePose(): SizePose {
    if (this.growthResetDraw) return GROWTH_POSES[0]
    return this.growthFrame === undefined ? (this.big ? 'big' : 'small') : GROWTH_POSES[this.growthFrame]
  }

  setArtworkFrame(frame: number): void {
    this.nmiArtworkFrame = frame
  }

  private get artworkPhase(): number {
    return this.nmiArtworkFrame ?? this.frame
  }

  get isSpriteVisible(): boolean {
    return !this.isInjuryBlinking || (this.artworkPhase & 1) === 0
  }

  get canTakeEnemyHit(): boolean {
    return !this.isDying && !this.isStarInvincible && !this.isFrozen && this.injuryTimer === 0
  }

  get hasLostLife(): boolean {
    return this.y >= (this.isDying ? 0x300 : 0x500)
  }

  bounceFromStomp(speed = -4): void {
    this.squareOneCue = Sfx_EnemyStomp
    this.ySpeed = speed
  }

  takeSquareOneCue(): SquareOneCue | undefined {
    const cue = this.squareOneCue
    this.squareOneCue = undefined
    return cue
  }

  queueSquareOneCue(cue: SquareOneCue): void {
    this.squareOneCue = cue
  }

  growFromMushroom(): void {
    if (this.hasPowerUp || this.isFrozen) return
    this.status = 'big'
    this.growthTimer = 0xff
    this.groundForPowerUp()
  }

  applyGrowthPowerUp(): void {
    if (this.isFrozen || this.isFiery) return
    if (!this.hasPowerUp) {
      this.growFromMushroom()
    } else {
      this.status = 'fire'
      this.requestPlayerPalette(true)
      this.fireTimer = 0xff
      this.groundForPowerUp()
    }
  }

  private groundForPowerUp(): void {
    if (this.state === PlayerState.Grounded) return
    this.state = PlayerState.Grounded
    this.updatePose(this.poseDirections)
  }

  get collisionBox(): CollisionBox {
    return {
      left: this.x + (this.big ? 2 : 3),
      right: this.x + (this.big ? 14 : 13),
      top: this.y + (this.big && !this.isCrouching ? 8 : 20),
      bottom: this.y + 32,
    }
  }

  collisionBoxForLateContact(screenLeftX: number): CollisionBox {
    const box = this.controlCollisionBox ?? this.collisionBox
    const scroll = screenLeftX - (this.controlBoxScreenLeftX ?? screenLeftX)
    return scroll === 0 ? box : { ...box, left: box.left + scroll, right: box.right + scroll }
  }

  overlapsBox(box: CollisionBox, byteY = false): boolean {
    if (this.state === PlayerState.Climbing || !playerInVerticalContactRange(this.y)) return false
    const playerBox = this.controlCollisionBox && this.x === this.postStepX && this.y === this.postStepY
      ? this.controlCollisionBox : this.collisionBox
    return boxesOverlap(box, playerBox, byteY || this.y < 0)
  }

  checkPlatformContact(box: CollisionBox): 'miss' | 'contact' | 'landing' {
    if (this.state === PlayerState.Climbing || !playerInVerticalContactRange(this.y)) return 'miss'
    const playerBox = this.controlCollisionBox && this.x === this.postStepX && this.y === this.postStepY
      ? this.controlCollisionBox : this.collisionBox
    if (!boxesOverlap(box, playerBox, true)) return 'miss'
    const { left, right, top, bottom } = playerBox
    const platformBottom = box.bottom & 0xff

    if (this.ySpeed < 0 && ((platformBottom - top) & 0xff) < 4) this.ySpeed = 1
    if (this.ySpeed >= 0 && ((bottom - box.top) & 0xff) < 6) return 'landing'

    if (((right - box.left) & 0xff) < 8) this.impedeMovement(Right_Dir)
    // PlatformSideCollisions clears carry before subtracting UL_XPos, borrowing 1.
    else if (((box.right - left - 1) & 0xff) < 9) this.impedeMovement(Left_Dir)
    return 'contact'
  }

  landOnPlatform(platformY: number): void {
    this.y = platformY - 0x20
    this.ySpeed = this.yMoveForce = 0
    if (this.state !== PlayerState.Grounded) {
      this.state = PlayerState.Grounded
      this.updatePose(this.poseDirections)
    }
  }

  stepJumpspring(y: number, fixedY: number, timersRunning: boolean): { y: number; frame: 0 | 1 | 2 } {
    const spring = this.jumpspring
    if (!spring) return { y, frame: 0 }

    const { phase } = spring
    if (timersRunning && !this.isFrozen) {
      this.y += phase < 3 ? 2 : -2
      y = (fixedY + jumpspringYOffsets[phase - 1]) & 0xff
      if (phase >= 2 && this.jumpPressed) spring.launchSpeed = -12
      if (phase === 4) {
        this.ySpeed = spring.launchSpeed
        this.jumpspring = undefined
      }
    }
    // The frame uses the old control value, even on the tick that advances it.
    if (spring.ticks === 0 && phase !== 4) {
      spring.ticks = 4
      spring.phase = phase === 1 ? 2 : phase === 2 ? 3 : 4
    }
    return { y, frame: jumpspringFrames[phase - 1] }
  }

  grabFlagpole(poleX: number, screenLeftX: number, keepFacing = false): void {
    this.vineClimb = undefined
    if (!keepFacing) this.facingDirection = Right_Dir
    this.snapToClimbable(poleX >> 4, screenLeftX)
    // PutPlayerOnVine zeroes Player_X_Speed and Player_X_MoveForce, leaving Player_XSpeedAbsolute intact.
    this.xSpeed = this.xMoveForce = 0
    this.state = PlayerState.Climbing
    this.updateClimbPose()
  }

  beginVineEntrance(): void {
    this.vineClimb = 'manual'
    this.state = PlayerState.Climbing
    this.pose = 'climb1'
  }

  finishVineEntrance(): void {
    this.facingDirection = Right_Dir
  }

  private updateClimbing(buttons: number, holdSizeMovement: boolean): void {
    const down = (buttons & Down_Dir) !== 0
    const onVine = this.vineClimb !== undefined
    const up = onVine && (buttons & Up_Dir) !== 0
    const index = up ? 1 : down ? 2 : 0
    this.ySpeed = signedByte(Climb_Y_SpeedData[index])
    this.yMoveForce = Climb_Y_MForceData[index]
    this.walkTimerSet = this.ySpeed < 0 ? 8 : 4
    if (holdSizeMovement) return
    moveObjectVertically(this)
    const requested = buttons & (onVine ? HORIZONTAL_BUTTONS : Right_Dir)
    const directions = requested & this.collisionBits
    if (directions === 0) {
      this.climbSideTimer = 0
    } else if (this.climbSideTimer === 0) {
      const right = (directions & Right_Dir) !== 0
      const facingRight = this.facingDirection === Right_Dir
      this.x += right ? (facingRight ? 14 : 4) : (facingRight ? -4 : -14)
      this.facingDirection = requested ^ HORIZONTAL_BUTTONS
      this.climbSideTimer = 0x18
    }
  }

  private grabClimbable(column: number, screenLeftX: number, metatile: number): void {
    this.vineClimb = metatile === VINE_METATILE && this.y < VINE_AUTO_CLIMB_Y ? 'auto' : 'manual'
    this.state = PlayerState.Climbing
    this.snapToClimbable(column, screenLeftX)
    this.xSpeed = this.xMoveForce = 0
  }

  private snapToClimbable(column: number, screenLeftX: number): void {
    if (((this.x - screenLeftX) & 0xff) < 0x10) this.facingDirection = Left_Dir
    if (!this.glitches.vineTeleport) {
      this.x = column * 16 + (this.facingDirection === Left_Dir ? 7 : -7)
      return
    }
    const lowX = (column * 16 + climbSnapXAdders[this.facingDirection]) & 0xff
    // Only the first column of the even block-buffer bank has a zero pointer low byte.
    const page = (column & 0x1f) === 0
      ? ((screenLeftX + 0xff) >> 8) + climbSnapPageAdders[this.facingDirection]
      : this.x >> 8
    this.x = page * 0x100 + lowX
  }

  private updateClimbPose(): void {
    if (!this.isSpriteVisible || this.shrinkPose !== undefined) return
    if (this.ySpeed === 0) {
      this.walkFrame = 0
      this.pose = 'climb1'
      return
    }
    this.pose = this.walkFrame === 2 ? 'climbOverflow' : this.walkFrame === 1 ? 'climb2' : 'climb1'
    if (this.walkTimer === 0) {
      this.walkTimer = this.walkTimerSet
      this.walkFrame = this.walkFrame === 0 ? 1 : 0
    }
  }

  takeEnemyHit(): void {
    if (!this.canTakeEnemyHit) return
    if (!this.hasPowerUp) {
      this.dieFromEnemy()
      return
    }
    this.status = 'small'
    this.requestPlayerPalette(false)
    this.state = PlayerState.Jumping
    this.injuryControl = 0xff
    this.injuryTimer = 8
    this.updatePose(0)
    this.queueSquareOneCue(Sfx_PipeDown_Injury)
  }

  dieFromEnemy(): void {
    this.startDeath()
  }

  dieFromTimeUp(): void {
    this.big = false
    this.status = 'small'
    this.growthFrame = undefined
    this.growthTimer = this.fireTimer = 0
    this.startDeath()
  }

  private startDeath(): void {
    this.shrinkFrame = this.shrinkPose = undefined
    this.xSpeed = 0
    this.ySpeed = -4
    this.state = PlayerState.Jumping
    this.deathTimer = 0xff
  }

  step(
    blocks: BlockBuffer,
    buttons = 0,
    scrollView?: (displacement: number | undefined) => { minX: number; maxX: number },
    blockObjects?: BlockInteractions,
    pipeMotion?: SidePipeMotion,
    disableBackgroundCollision = false,
    deferWalkAdvance = false,
    castleVictoryWalk = false,
  ): void {
    this.frame++
    this.growthResetDraw = false
    this.shrinkPose = undefined
    this.flagpoleContact = undefined
    this.axeContact = undefined
    this.sidePipeContact = false
    this.verticalPipeContact = false
    this.jumpPressed = false
    if (this.jumpspring) {
      if (this.isFrozen) this.previousJumpHeld = (buttons & A_Button) !== 0
      else if (this.jumpspring.ticks > 0) this.jumpspring.ticks--
    }
    if (this.deathTimer !== undefined) {
      if (this.tickDeathTimer() === 0) this.tickFrameTimers()
      if (this.deathMovementActive) {
        imposeGravity(this, 0x28, MAX_Y_SPEED)
        const bounds = scrollView?.(0)
        if (bounds) this.clampToViewport(bounds.minX, bounds.maxX, 0)
      }
      return
    }
    if (this.growthTimer !== 0) {
      this.stepGrowth()
      return
    }
    if (this.fireTimer !== 0) {
      if (--this.fireTimer === 0xc0) this.fireTimer = 0
      return
    }
    let holdSizeMovement = false
    if (castleVictoryWalk && this.injuryControl !== 0) {
      // Victory walks call PlayerCtrlRoutine directly, skipping the size-change task.
      this.injuryControl--
      if (!this.glitches.smallFireMario && this.injuryControl === 0xf0) {
        this.big = this.hasPowerUp
        this.controlCollisionBox = undefined
      }
      if (this.injuryControl === 0) this.tickFrameTimers()
    } else if (this.injuryControl !== 0) {
      this.injuryControl--
      if (this.injuryControl === 0xf0) {
        this.beginSizeChange()
      }
      // Movement checks the size-change flag before the graphics pass can clear it.
      holdSizeMovement = this.shrinkFrame !== undefined || this.growthFrame !== undefined
      if (this.big) this.stepGrowthArtwork()
      else this.stepShrinkArtwork()
      if (this.injuryControl >= 0xf0) {
        this.updatePose(0)
        return
      }
      if (this.injuryControl === 0xc8) {
        // DonePlayerTask releases the master freeze, but does not sample controls yet.
        this.injuryControl = 0
        this.updatePose(0)
        return
      }
    } else {
      this.tickFrameTimers()
    }

    buttons = this.filterControllerButtons(buttons)
    if (pipeMotion === 'entering' || pipeMotion === 'exiting') {
      const aligned = (this.x & 0x0f) === 0
      this.xSpeed = aligned ? 0 : 0x08
      if (aligned) buttons = 0
    }
    const autoClimb = this.vineAutoClimbing
    if (autoClimb) {
      buttons = Up_Dir
      this.state = PlayerState.Climbing
    }
    const sampledButtons = buttons
    if (this.state === PlayerState.Grounded && (buttons & Down_Dir) !== 0 && (buttons & HORIZONTAL_BUTTONS) !== 0) {
      buttons &= ~(Down_Dir | HORIZONTAL_BUTTONS)
    }
    if (!this.big || this.state === PlayerState.Grounded) this.crouching = this.big && (buttons & Down_Dir) !== 0
    const directions = buttons & HORIZONTAL_BUTTONS
    const previousX = this.x
    const climbing = this.state === PlayerState.Climbing
    const onVine = this.vineClimb !== undefined && climbing
    if (!onVine) this.vineClimb = undefined
    if (climbing) {
      this.updateClimbing(buttons, holdSizeMovement)
      if (onVine) this.previousJumpHeld = (buttons & A_Button) !== 0
      else if ((directions & Right_Dir) === 0) {
        this.controlCollisionBox = this.collisionBox
        this.controlBoxScreenLeftX = undefined
        this.updateClimbPose()
        return
      }
    } else {
      if (!holdSizeMovement) this.climbSideTimer = 0x18
      this.movePlayer(buttons, directions, pipeMotion === 'approach' || pipeMotion === 'entering', sampledButtons, holdSizeMovement)
    }
    // Climbing and the size-change hold skip the write to Player_X_Scroll, not ScrollHandler.
    // MovePlayerHorizontally returns JumpspringAnimCtrl in A when a jumpspring is animating.
    const bounds = scrollView?.(holdSizeMovement || climbing ? undefined : this.jumpspring ? this.jumpspring.phase : this.x - previousX)
    if (bounds) this.clampToViewport(bounds.minX, bounds.maxX, directions)
    // PlayerSubs stores the box before terrain or later platform corrections.
    this.controlCollisionBox = this.collisionBox
    this.controlBoxScreenLeftX = bounds?.minX
    // Engine tasks $01/$02 skip background collision; the intro pipe runs under task $07.
    if (!autoClimb && pipeMotion !== 'exiting' && !disableBackgroundCollision) {
      this.checkBackground(blocks, blockObjects, (buttons & Down_Dir) !== 0, bounds?.minX ?? 0)
    }
    this.postStepX = this.x
    this.postStepY = this.y
    if (this.state === PlayerState.Climbing && this.vineClimb !== undefined) this.updateClimbPose()
    else {
      this.vineClimb = undefined
      this.updatePose(directions, deferWalkAdvance)
    }
  }

  clampToViewport(minX: number, maxX: number, directions: number): void {
    if (this.x > minX && this.x <= maxX) return
    // Beyond ScreenRight (minX + $ff), GetXOffscreenBits returns $ff (d7 set), clamping to ScreenLeft.
    const leavingLeft = this.x <= minX || this.x > minX + 0xff
    this.x = leavingLeft ? minX : maxX
    if (directions !== (leavingLeft ? Right_Dir : Left_Dir)) this.xSpeed = 0
  }

  private movePlayer(buttons: number, directions: number, pipeIntro: boolean, sampledButtons: number, holdSizeMovement: boolean): void {
    const jumpHeld = (buttons & A_Button) !== 0
    const heldAcrossTicks = jumpHeld && this.previousJumpHeld
    this.jumpPressed = jumpHeld && !this.previousJumpHeld
    const canStroke = this.underwater && (this.swimTimer !== 0 || this.ySpeed >= 0)
    if (this.jumpPressed && !this.jumpspring && (this.state === PlayerState.Grounded || canStroke)) this.startJump()
    this.previousJumpHeld = jumpHeld
    this.moveHorizontally(buttons, directions, pipeIntro, sampledButtons, holdSizeMovement)
    if (holdSizeMovement) return
    const swimming = this.underwater && this.state === PlayerState.Jumping
    if (this.state !== PlayerState.Grounded && !this.jumpspring) {
      const risen = (this.jumpOriginY - this.y) & 0xff
      if (this.state === PlayerState.Falling || this.ySpeed >= 0 || (!heldAcrossTicks && risen >= DIFF_TO_HALT_JUMP)) {
        this.verticalForce = this.verticalForceDown
      }
      if (swimming && (this.y & 0xff) < 0x14) this.verticalForce = 0x18
      imposeGravity(this, this.verticalForce, MAX_Y_SPEED)
    }
  }

  private stepGrowth(): void {
    this.growthTimer--
    if (this.growthTimer === 0xf8) {
      this.beginSizeChange()
      this.pose = 'standing'
    }
    if (this.growthFrame === undefined && this.shrinkFrame === undefined) {
      this.updatePoseWithoutMovement()
    } else if (this.big) {
      this.stepGrowthArtwork()
    } else {
      this.stepShrinkArtwork()
    }
    if (this.growthTimer === 0xc4) this.growthTimer = 0
  }

  private beginSizeChange(): void {
    this.big = this.glitches.smallFireMario ? !this.big : this.hasPowerUp
    this.controlCollisionBox = undefined
    this.walkFrame = 0
    this.growthFrame = this.big ? 0 : undefined
    this.shrinkFrame = this.big ? undefined : 0
  }

  private stepGrowthArtwork(): void {
    if (this.growthFrame !== undefined && (this.artworkPhase & 3) === 0) {
      this.growthFrame++
      if (this.growthFrame === GROWTH_POSES.length) {
        this.growthFrame = undefined
        this.growthResetDraw = true
      }
    }
  }

  private stepShrinkArtwork(): void {
    if (this.shrinkFrame === undefined || !this.isSpriteVisible) return
    const frame = this.shrinkFrame + Number((this.artworkPhase & 3) === 0)
    this.shrinkFrame = frame === 10 ? undefined : frame
    this.shrinkPose = (frame & 1) === 0 ? 'small' : 'big'
  }


  private moveHorizontally(
    buttons: number, directions: number, pipeIntro: boolean, sampledButtons: number, holdSizeMovement: boolean,
  ): void {
    const onGround = this.state === PlayerState.Grounded
    const runHeld = (buttons & B_Button) !== 0
    let speedIndex = 1
    let frictionIndex = this.runningSpeed || this.xSpeedAbsolute >= 0x21 ? 2 : 1
    if (onGround && this.underwater) {
      speedIndex = 2
    } else if (onGround && directions === this.movingDirection && (runHeld || this.runningTimer > 0)) {
      if (runHeld) this.runningTimer = 0x0a
      speedIndex = frictionIndex = 0
    } else if (!onGround && this.xSpeedAbsolute >= 0x19) {
      speedIndex = frictionIndex = 0
    }

    // PlayerMovementSubs checks the size flag after X_Physics can reload RunningTimer.
    if (holdSizeMovement) return
    if (!this.glitches.moonwalking && (this.facingDirection === HORIZONTAL_BUTTONS || this.facingDirection === 0)) {
      this.facingDirection = this.movingDirection || Right_Dir
    }
    const friction = FrictionData[frictionIndex] * (this.facingDirection === this.movingDirection ? 1 : 2)
    if (onGround || (this.underwater && this.state === PlayerState.Jumping)) {
      // Skid reads the sampled controller even when the movement directions were masked.
      this.updateAnimationSpeed(sampledButtons & ~A_Button)
      if (directions !== 0) this.facingDirection = directions
    }
    if (onGround || directions !== 0) {
      const allowed = directions & this.collisionBits
      const sign = allowed !== 0 ? ((allowed & Right_Dir) !== 0 ? 1 : -1) : -Math.sign(this.xSpeed)
      const force = this.xMoveForce + sign * friction
      this.xMoveForce = force & 0xff
      this.xSpeed += force >> 8
      if (sign > 0) this.xSpeed = Math.min(this.xSpeed, MaxRightXSpdData[pipeIntro ? 3 : speedIndex])
      if (sign < 0) this.xSpeed = Math.max(this.xSpeed, signedByte(MaxLeftXSpdData[speedIndex]))
      this.xSpeedAbsolute = Math.abs(this.xSpeed)
    }

    if (!this.jumpspring) moveObjectHorizontally(this)
    if (this.xSpeed !== 0) this.movingDirection = this.xSpeed < 0 ? Left_Dir : Right_Dir
  }

  private updateAnimationSpeed(buttons: number): void {
    this.walkTimerSet = this.xSpeedAbsolute >= 0x1c ? 2 : this.xSpeedAbsolute >= 0x0e ? 4 : 7
    if (this.xSpeedAbsolute >= 0x1c) {
      this.runningSpeed = true
    } else if (buttons !== 0) {
      if ((buttons & HORIZONTAL_BUTTONS) === this.movingDirection) {
        this.runningSpeed = false
      } else if (this.xSpeedAbsolute < 0x0b) {
        this.movingDirection = this.facingDirection
        this.xSpeed = this.xMoveForce = 0
      }
    }
  }

  private checkBackground(
    blocks: BlockBuffer, blockObjects: BlockInteractions | undefined, down: boolean, screenLeftX: number,
  ): void {
    if (this.underwater) this.state = PlayerState.Jumping
    else if (this.state === PlayerState.Grounded || this.state === PlayerState.Climbing) this.state = PlayerState.Falling
    if (this.y < 0 || this.y >= 0x100) return
    this.collisionBits = HORIZONTAL_BUTTONS
    if (this.y >= 0xcf) return

    if (this.checkHead(blocks, blockObjects)) return

    // BlockBufferColli_Feet uses offsets $03/$0c and $20 for both feet.
    const footRow = this.y >> 4
    const leftColumn = (this.x + 0x03) >> 4
    const rightColumn = (this.x + 0x0c) >> 4
    const left = blocks.getMetatile(leftColumn, footRow)
    const footColumn = left !== 0 ? leftColumn : rightColumn
    const metatile = left || blocks.getMetatile(footColumn, footRow)
    if (isCoinMetatile(metatile) && blockObjects?.tryCollectCoin(footColumn, footRow)) return
    if (metatile === AXE_METATILE && this.ySpeed >= 0) {
      // The left foot can select the axe, but the last (right) probe supplies the erase address.
      this.axeContact = { column: rightColumn, row: footRow }
      this.xSpeed = 0x18
      return
    }
    if (blocksMovement(metatile) && this.ySpeed >= 0) {
      if (!this.jumpspring) {
        const isWallSeam = !this.glitches.wallJumps && footRow > 0 && blocksMovement(blocks.getMetatile(footColumn, footRow - 1))
        const canLandOnOtherFoot = isWallSeam && footColumn === leftColumn && rightColumn !== leftColumn
          && blocksMovement(blocks.getMetatile(rightColumn, footRow))
          && !blocksMovement(blocks.getMetatile(rightColumn, footRow - 1))
        if ((this.y & 0x0f) >= 5 || (isWallSeam && !canLandOnOtherFoot)) {
          this.impedeMovement(this.movingDirection)
          return
        }
        if (isJumpspringMetatile(metatile)) {
          this.verticalForce = 0x70
          this.jumpspring = { phase: 1, ticks: 3, launchSpeed: -7 }
        }
        this.y &= 0xf0
        this.ySpeed = this.yMoveForce = 0
        this.stompChain = 0
        this.verticalPipeContact = down && left === WARP_PIPE_TOP_LEFT && blocks.getMetatile(rightColumn, footRow) === WARP_PIPE_TOP_RIGHT
      }
      this.state = PlayerState.Grounded
    }

    if (this.y < 8) return
    const upperSide = this.big && !this.isCrouching && this.y >= 0x20
    if (upperSide && this.checkSide(blocks, 2, this.y + 8, Left_Dir, blockObjects, screenLeftX, true)) return
    const sideY = this.y + 0x18
    if (this.checkSide(blocks, 2, sideY, Left_Dir, blockObjects, screenLeftX)) return
    if (upperSide && this.checkSide(blocks, 13, this.y + 8, Right_Dir, blockObjects, screenLeftX, true)) return
    this.checkSide(blocks, 13, sideY, Right_Dir, blockObjects, screenLeftX)
  }

  private checkSide(
    blocks: BlockBuffer, xOffset: number, y: number, direction: number, blockObjects: BlockInteractions | undefined,
    screenLeftX: number, upper = false,
  ): boolean {
    const column = (this.x + xOffset) >> 4
    const row = (y - 0x20) >> 4
    const metatile = blocks.getMetatile(column, row)
    if (upper && (metatile === SIDE_PIPE_TOP_METATILE || metatile === WATER_PIPE_TOP_METATILE || isClimbableMetatile(metatile))) return false
    if (isClimbableMetatile(metatile)) {
      const offset = this.x & 0x0f
      if (offset >= 6 && offset < 10) {
        if (metatile === FLAGPOLE_BALL_METATILE || metatile === FLAGPOLE_SHAFT_METATILE) this.flagpoleContact = column
        else this.grabClimbable(column, screenLeftX, metatile)
      }
    } else if (isCoinMetatile(metatile)) {
      blockObjects?.tryCollectCoin(column, row)
    } else if (
      this.state === PlayerState.Grounded
      && this.facingDirection === Right_Dir
      && (metatile === SIDE_PIPE_BOTTOM_METATILE || metatile === WATER_PIPE_BOTTOM_METATILE)
    ) {
      this.sidePipeContact = true
    } else if (blocksMovement(metatile) && !(this.jumpspring && isJumpspringMetatile(metatile))) {
      this.impedeMovement(direction)
    }
    return metatile !== 0
  }

  private impedeMovement(direction: number): void {
    const right = direction === Right_Dir
    if (right ? this.xSpeed >= 0 : this.xSpeed <= 0) {
      this.x += right ? -1 : 1
      this.xSpeed = 0
      this.sideCollisionTimer = 0x10
    }
    this.collisionBits &= ~(right ? Right_Dir : Left_Dir)
  }

  private updatePose(directions: number, deferWalkAdvance = false): void {
    this.poseDirections = directions
    // PlayerGfxHandler skips pose selection, but the frame timer has already ticked.
    if (!this.isSpriteVisible || this.shrinkPose !== undefined) return
    if (this.underwater && this.state === PlayerState.Jumping) return
    if (this.state === PlayerState.Falling) {
      this.pose = WALK_POSES[this.walkFrame]
      return
    }
    if (this.bigPose === 'crouch') {
      this.pose = 'standing'
    } else if (this.state === PlayerState.Jumping) {
      this.pose = 'jump'
    } else if (this.xSpeed === 0 && directions === 0) {
      this.pose = 'standing'
    } else if (this.xSpeedAbsolute >= 9 && (this.movingDirection & this.facingDirection) === 0) {
      this.pose = 'skid'
    } else {
      this.pose = WALK_POSES[this.walkFrame]
      if (this.walkTimer === 0) {
        this.walkAdvancePending = true
        if (!deferWalkAdvance) this.finishWalkAnimation()
      }
      return
    }
    this.walkFrame = 0
  }

  private startJump(): void {
    this.squareOneCue = this.underwater ? Sfx_EnemyStomp : this.big ? Sfx_BigJump : Sfx_SmallJump
    let index = 0
    for (const threshold of [0x09, 0x10, 0x19, 0x1c]) {
      if (this.xSpeedAbsolute >= threshold) index++
    }
    if (this.underwater) {
      index = this.whirlpoolActive ? 6 : 5
    }
    this.swimTimer = 0x20
    this.state = PlayerState.Jumping
    this.jumpOriginY = this.y
    this.yPositionFraction = 0
    this.yMoveForce = InitMForceData[index]
    this.ySpeed = this.underwater && (this.y & 0xff) < 0x14 ? 0 : signedByte(PlayerYSpdData[index])
    this.verticalForce = JumpMForceData[index]
    this.verticalForceDown = FallMForceData[index]
  }

  private checkHead(blocks: BlockBuffer, blockObjects: BlockInteractions | undefined): boolean {
    const tall = this.big && !this.isCrouching
    if (this.y < (tall ? 0x20 : 0x10)) return false

    // Crouching uses the small-player probe without changing brick-breaking ability.
    const column = (this.x + 0x08) >> 4
    const row = (this.y + (tall ? (this.underwater ? 2 : 4) : 0x12) - 0x20) >> 4
    const metatile = blocks.getMetatile(column, row)
    if (isCoinMetatile(metatile)) return blockObjects?.tryCollectCoin(column, row) ?? false
    if (metatile === 0 || this.ySpeed >= 0 || (this.y & 0x0f) < 4) return false

    if (metatile === STRUCK_BLOCK_METATILE || metatile >= SolidMTileUpperExt[metatile >> 6]) {
      if (metatile !== VINE_METATILE) this.squareOneCue = Sfx_Bump
      this.ySpeed = 1
    } else if (this.underwater) {
      this.ySpeed = 1
    } else {
      const hit = blockObjects?.tryHit(column, row, metatile, this.big, this.hasPowerUp)
      if (hit === 'bumped') this.squareOneCue = Sfx_Bump
      this.ySpeed = hit === 'shattered' ? -2 : blockObjects !== undefined && hit === undefined ? 1 : 0
    }
    return false
  }

}
