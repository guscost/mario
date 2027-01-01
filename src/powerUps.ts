/**
 * Special slot 5 power-up handler (`PowerUpObjHandler`, `SetupPowerUp`,
 * `MovePowerUp`, `PowerUpToBGCollision`, `HandlePowerUpCollision` in
 * `docs/SMBDIS_ASM.txt`), including slot-5 RAM aliasing when ordinary enemy
 * slots or special objects share or reclaim enemy slot 5.
 */
import { STRUCK_BLOCK_METATILE, type BlockBuffer } from './blockBuffer'
import { DemotedRedKoopa, GreenKoopa, PowerUpObject } from './constants/enemyIds'
import { Left_Dir, Right_Dir } from './constants/gameConstants'
import { fireworkSpeeds, outsidePowerUpBounds, stunDemotionId, type FireworkState } from './enemies'
import { blocksEnemy } from './metatileResolver'
import { imposeGravity, moveObjectHorizontally } from './objectMotion'
import type { MarioPlayer } from './player'
import { ENEMY_POINTS, EXTRA_LIFE_CODE, FloatingScore, KICK_POINTS, type ScorePopupSprite } from './scorePopup'

export type PowerUpKind = 'mushroom' | 'flower' | 'star' | 'extraLife'
type KoopaSlotId = typeof GreenKoopa | typeof DemotedRedKoopa
type LocalSlotId = typeof PowerUpObject | KoopaSlotId
export type AliasedPowerUpContact = 'spring' | 'vine' | 'castleFlag' | 'flagpole' | 'firework' | 'koopa'
type FireworkCounters = Pick<FireworkState, 'frame' | 'timer'>

export interface RetainedSlotKoopa {
  id: KoopaSlotId
  x: number
  y: number
  xSpeed: number
  ySpeed: number
  movingDirection: number
  xPositionFraction: number
  yPositionFraction: number
  yMoveForce: number
  intervalTimer: number
  playerContact: boolean
  scorePopup?: FloatingScore
}

export type ActiveSlotKoopa = RetainedSlotKoopa & { state: number }

export interface PowerUpSprite {
  x: number
  y: number
  behindBackground: boolean
  extraLife?: true
  flowerPalette?: number
  starPalette?: number
  oamOffset?: number
}

class PowerUp {
  xSpeed = 0
  movingDirection = 0
  ySpeed = 0
  xPositionFraction = 0
  yPositionFraction = 0
  yMoveForce = 0
  intervalTimer = 0
  state = 1
  behindBackground = true
  private falling = false

  // A separate enemy actor in slot five takes precedence over the local ID.
  constructor(public x: number, public y: number, readonly kind: PowerUpKind, public localId: LocalSlotId) {}

  step(
    frame: number, blocks: BlockBuffer, frozen: boolean, playerX: number | undefined, underwater: boolean, aliasedKoopa: boolean,
    firework?: FireworkCounters,
  ): number | undefined {
    if (this.state < 0x80) {
      if ((frame & 3) === 0) {
        this.y = (this.y & ~0xff) | ((this.y - 1) & 0xff)
        if (this.state++ >= 0x11) {
          this.state = 0x80
          this.xSpeed = 0x10
          if (firework) firework.frame = this.xSpeed
          this.movingDirection = Right_Dir
          this.behindBackground = false
        }
      }
      return
    }
    if (frozen || this.kind === 'flower') return
    if (firework) Object.assign(this, fireworkSpeeds(firework))
    if (this.kind === 'star') {
      this.moveStar(blocks, firework !== undefined)
      if (firework) {
        firework.frame = this.xSpeed & 0xff
        firework.timer = this.ySpeed & 0xff
      }
      return
    }

    const usesEnemyState = aliasedKoopa || firework !== undefined
    const falling = usesEnemyState ? (this.state & 0x40) !== 0 : this.falling
    if (falling) {
      imposeGravity(this, 0x3d, 3)
      if (firework) firework.timer = this.ySpeed & 0xff
    }
    const slowdown = usesEnemyState && falling ? (this.xSpeed < 0 ? 0x18 : -0x18) : 0
    moveObjectHorizontally(this, this.xSpeed + slowdown)
    // The physical $16 ID exits EnemyToBGCollisionDet before terrain probes.
    if (firework) return
    if (aliasedKoopa && (this.state & 0x20) !== 0) return
    if (((this.y + 0x3e) & 0xff) < 0x44) return

    const probeX = this.x + 8
    const probeY = this.y + 0x18
    const under = blocks.readProbeByteAtPixel(probeX, probeY)
    if (under === STRUCK_BLOCK_METATILE) {
      const preStunY = this.y
      blocks.clearProbeByteAtPixel(probeX, probeY)
      this.state = (this.state & 0xf0) | 2
      this.y = aliasedKoopa ? (this.y & ~0xff) | ((this.y - 2) & 0xff) : this.y - 2
      this.ySpeed = underwater ? -1 : -3
      this.moveAwayFrom(playerX ?? this.x, 0x10)
      return aliasedKoopa ? preStunY : undefined
    }
    const penetration = ((this.y & 0x0f) - 8) & 0xff
    if (!blocksEnemy(under) || penetration >= 5) {
      if (aliasedKoopa) this.state |= 0x40
      else this.falling = true
    } else if (falling) {
      this.y = (this.y & 0xf0) | 8
      this.ySpeed = this.yMoveForce = 0
      if (aliasedKoopa) this.state &= ~0x40
      else this.falling = false
      return
    }
    this.reverseAtWall(blocks, aliasedKoopa)
  }

  private moveStar(blocks: BlockBuffer, useDirectionByte: boolean): void {
    imposeGravity(this, 0x1c, 3)
    moveObjectHorizontally(this)
    if (((this.y + 0x3e) & 0xff) >= 0x44 && ((this.ySpeed + 2) & 0xff) >= 3
      && blocksEnemy(blocks.readProbeByteAtPixel(this.x + 8, this.y + 0x18))) {
      this.y = (this.y & 0xf0) | 8
      this.ySpeed = -3
      this.yMoveForce = 0
    }
    this.reverseAtWall(blocks, useDirectionByte)
  }

  private reverseAtWall(blocks: BlockBuffer, useDirectionByte = false): void {
    if ((this.y & 0xff) < 0x20) return
    if (useDirectionByte && this.movingDirection !== Left_Dir && this.movingDirection !== Right_Dir) return
    const left = useDirectionByte ? this.movingDirection === Left_Dir : this.xSpeed < 0
    const sideX = this.x + (left ? 0 : 0x10)
    if (blocksEnemy(blocks.readProbeByteAtPixel(sideX, this.y + 0x14))) this.turnAround()
  }

  moveAwayFrom(playerX: number, speed: number): void {
    this.movingDirection = playerX <= this.x ? Right_Dir : Left_Dir
    this.xSpeed = this.movingDirection === Right_Dir ? speed : -speed
  }

  turnAround(): void {
    this.xSpeed = -this.xSpeed
    this.movingDirection ^= Left_Dir | Right_Dir
  }
}

export type PowerUpMotion = Pick<PowerUp, 'xSpeed' | 'movingDirection' | 'ySpeed' | 'xPositionFraction' | 'yPositionFraction' | 'yMoveForce'>
export type RetainedPowerUpMotion = Partial<PowerUpMotion> & { frameTimer?: number; intervalTimer?: number }
export type RearmedSlotPosition = { x: number; y: number; live?: true }

export interface PowerUpTakeover {
  motion: Readonly<Partial<PowerUpMotion>>
  frameTimer: number
  popup?: FloatingScore
}

function copyMotion({ xSpeed, movingDirection, ySpeed, xPositionFraction, yPositionFraction, yMoveForce }: PowerUpMotion): PowerUpMotion {
  return { xSpeed, movingDirection, ySpeed, xPositionFraction, yPositionFraction, yMoveForce }
}

/** SetupPowerUp uses the special enemy slot after the five ordinary slots. */
export class PowerUpSlot {
  private item?: PowerUp
  private lastKind: PowerUpKind = 'mushroom'
  private lastPosition?: { x: number; y: number }
  private retainedMotion?: Partial<PowerUpMotion>
  private retainedIntervalTimer = 0
  private frameTimer = 0
  private aliasPlayerContact = false
  private streamItemPending = false
  private popup?: FloatingScore
  private popupUsesOwnPair = false
  sprite?: PowerUpSprite
  scorePopup?: ScorePopupSprite & { oamOffset?: number }

  constructor(
    private readonly blocks: BlockBuffer, private readonly underwater = false,
    private readonly claimSlot?: () => RetainedSlotKoopa | undefined,
  ) {}

  get occupied(): boolean {
    return this.item !== undefined
  }

  get worldX(): number | undefined {
    return this.item?.x
  }

  get worldY(): number | undefined {
    return this.item?.y
  }

  get state(): number | undefined {
    return this.item?.state
  }

  get isFlower(): boolean {
    return this.item?.kind === 'flower'
  }

  get motionSpeeds(): Pick<PowerUpMotion, 'xSpeed' | 'ySpeed'> | undefined {
    const item = this.item
    return item && { xSpeed: item.xSpeed, ySpeed: item.ySpeed }
  }

  get displacedMotion(): Readonly<Partial<PowerUpMotion>> | undefined {
    return this.item === undefined ? this.retainedMotion : undefined
  }

  get yPositionFraction(): number {
    return this.item?.yPositionFraction ?? this.retainedMotion?.yPositionFraction ?? 0
  }

  set yPositionFraction(fraction: number) {
    if (this.item) this.item.yPositionFraction = fraction
    else (this.retainedMotion ??= {}).yPositionFraction = fraction
  }

  get intervalTimer(): number {
    return this.item?.intervalTimer ?? this.retainedIntervalTimer
  }

  set intervalTimer(ticks: number) {
    if (this.item) this.item.intervalTimer = ticks
    else this.retainedIntervalTimer = ticks
  }

  get enemyFrameTimer(): number {
    return this.frameTimer
  }

  tickFrameTimer(): void {
    if (this.frameTimer > 0) this.frameTimer--
  }

  spawn(blockX: number, blockY: number, kind: PowerUpKind = 'mushroom'): void {
    this.initializeItem(blockX, (blockY - 8) & 0xff, kind)
  }

  spawnFromStream(x: number, y: number, big: boolean): void {
    this.initializeItem(x, y, this.streamKind(big))
    this.streamItemPending = true
  }

  private initializeItem(x: number, y: number, kind: PowerUpKind): void {
    const koopa = this.claimSlot?.()
    const retained = koopa ?? this.item
    const item = new PowerUp(x, y, kind, PowerUpObject)
    Object.assign(item, retained ? copyMotion(retained) : this.retainedMotion)
    item.intervalTimer = retained?.intervalTimer ?? this.retainedIntervalTimer
    if (koopa) this.adoptSlotScore(koopa.scorePopup, true)
    this.item = item
    this.retainedMotion = undefined
    this.retainedIntervalTimer = 0
    this.lastKind = kind
    this.aliasPlayerContact = false
    this.streamItemPending = false
  }

  rearmFromOrdinarySlot(big: boolean, position?: RearmedSlotPosition, koopa?: RetainedSlotKoopa): void {
    this.restoreSlotItem(this.streamKind(big), position, koopa)
  }

  syncAliasedPosition({ x, y }: Readonly<{ x?: number; y: number }>): void {
    if (this.item && this.item.localId !== PowerUpObject) {
      if (x !== undefined) this.item.x = x
      this.item.y = y
    }
  }

  resumeAliasedKoopa(koopa: ActiveSlotKoopa): void {
    const item = this.restoreSlotItem(this.lastKind, koopa, koopa)
    item.state = koopa.state
    item.behindBackground = false
  }

  private restoreSlotItem(kind: PowerUpKind, position?: RearmedSlotPosition, koopa?: RetainedSlotKoopa): PowerUp {
    const current = this.item
    const { x, y } = position?.live ? position : current ?? koopa ?? position ?? this.lastPosition ?? { x: 0, y: -0x100 }
    const item = new PowerUp(x, y, kind, current?.localId ?? koopa?.id ?? GreenKoopa)
    const retained = current ?? koopa
    Object.assign(item, retained ? copyMotion(retained) : this.retainedMotion)
    item.intervalTimer = current?.intervalTimer ?? koopa?.intervalTimer ?? this.retainedIntervalTimer
    if (koopa) {
      this.aliasPlayerContact = koopa.playerContact
      this.adoptSlotScore(koopa.scorePopup, true)
    }
    this.item = item
    this.retainedMotion = undefined
    this.retainedIntervalTimer = 0
    this.lastKind = item.kind
    this.streamItemPending = false
    return item
  }

  private adoptSlotScore(popup: FloatingScore | undefined, usesOwnPair: boolean): void {
    this.popup = popup
    this.popup?.setAwardHandler()
    this.popupUsesOwnPair = usesOwnPair
  }

  takePendingScore(): FloatingScore | undefined {
    const popup = this.popup
    this.popup = undefined
    return popup
  }

  releaseKoopa(): ActiveSlotKoopa | undefined {
    const item = this.item
    if (!item || item.localId === PowerUpObject) return
    const retained = { ...item, id: item.localId, playerContact: this.aliasPlayerContact, scorePopup: this.popup }
    // Direct dispatch takes the item state, but still uses the same slot's frame timer.
    const frameTimer = this.frameTimer
    this.displace()
    this.frameTimer = frameTimer
    this.popup = undefined
    return retained
  }

  takeItemForBowserCopy(): PowerUpTakeover | undefined {
    const item = this.item
    if (item?.localId !== PowerUpObject) return
    const takeover = { motion: copyMotion(item), frameTimer: this.frameTimer, popup: this.popup }
    this.popup = undefined
    this.scorePopup = undefined
    return takeover
  }

  private streamKind(big: boolean): PowerUpKind {
    return this.lastKind === 'star' || this.lastKind === 'extraLife' ? this.lastKind : big ? 'flower' : 'mushroom'
  }

  displace(preserveMotion = false): void {
    // A later setup can replace the item after its sprites have already been written.
    if (this.item) this.lastPosition = { x: this.item.x, y: this.item.y }
    if (!preserveMotion) {
      this.retainedMotion = undefined
      this.retainedIntervalTimer = 0
      this.frameTimer = 0
    } else if (this.item) {
      this.retainedMotion = copyMotion(this.item)
      this.retainedIntervalTimer = this.item.intervalTimer
    }
    this.item = undefined
    this.aliasPlayerContact = false
    this.streamItemPending = false
  }

  retainAfterEnemyErasure(motion?: PowerUpMotion & { x: number; y: number }): void {
    this.intervalTimer = 0
    this.frameTimer = 0
    if (motion) {
      this.lastPosition = { x: motion.x, y: motion.y }
      this.retainedMotion = copyMotion(motion)
      this.popup = undefined
    }
  }

  retainDisplacedMotion({ frameTimer, intervalTimer, ...motion }: RetainedPowerUpMotion, popup?: FloatingScore): void {
    this.displace(true)
    Object.assign(this.retainedMotion ??= {}, motion)
    if (frameTimer !== undefined) this.frameTimer = frameTimer
    if (intervalTimer !== undefined) this.retainedIntervalTimer = intervalTimer
    if (popup) this.adoptSlotScore(popup, false)
  }

  private eraseItem(): void {
    this.displace(true)
    this.intervalTimer = 0
    this.frameTimer = 0
    this.popup = undefined
  }

  step(
    frame: number, scrollX: number, frozen: boolean, playerX?: number, oamOffset?: number,
    throughAlias = false, aliasContact?: AliasedPowerUpContact, previousEnemyRelativeX = 0,
    firework?: FireworkState, deferTrim = false,
  ): number | undefined {
    this.sprite = undefined
    if (this.streamItemPending) {
      this.streamItemPending = false
      return
    }
    const item = this.item
    if (item === undefined || item.state === 0 || (item.localId !== PowerUpObject && !throughAlias)) return

    const aliasedKoopa = item.localId !== PowerUpObject && aliasContact === 'koopa'
    const struckBlockY = item.step(frame, this.blocks, frozen, playerX, this.underwater, aliasedKoopa, firework)
    if (item.state < 6) return
    const relativeX = (item.x - scrollX) & 0xff
    if (struckBlockY !== undefined) {
      this.popup = new FloatingScore(previousEnemyRelativeX, struckBlockY, 1)
      this.popupUsesOwnPair = true
      // SetupFloateyNumber leaves the saved X in A for ChkToStunEnemies.
      item.localId = stunDemotionId(previousEnemyRelativeX) ?? item.localId
    }
    this.sprite = { x: item.x, y: item.y + 8, behindBackground: item.behindBackground }
    if (oamOffset !== undefined) this.sprite.oamOffset = oamOffset
    if (item.kind === 'extraLife') this.sprite.extraLife = true
    if (item.kind === 'flower') this.sprite.flowerPalette = ((frame >> 1) & 3) | 1
    if (item.kind === 'star') this.sprite.starPalette = (frame >> 1) & 3
    if (!deferTrim) this.trimOffscreen(scrollX, aliasContact, firework)
    return relativeX
  }

  trimOffscreen(scrollX: number, aliasContact?: AliasedPowerUpContact, firework?: FireworkState): void {
    const item = this.item
    if (item === undefined || this.sprite === undefined) return
    const aliasedKoopa = item.localId !== PowerUpObject && aliasContact === 'koopa'
    const retainRight = aliasContact === 'spring' || aliasContact === 'castleFlag' || aliasContact === 'flagpole'
    const outsideBounds = item.localId === PowerUpObject || aliasContact !== undefined
      ? outsidePowerUpBounds(item.x, scrollX, aliasedKoopa, item.localId !== PowerUpObject && retainRight)
      : item.x < scrollX - 0x48 || item.x >= scrollX + 0xff + 0x48
    if ((item.y >= 0x100 && item.y < 0x200) || outsideBounds) {
      if (firework) {
        firework.x = item.x
        firework.y = item.y
        Object.assign(item, fireworkSpeeds(firework))
      }
      this.eraseItem()
    }
  }

  collect(frame: number, scrollX: number, player: MarioPlayer): 'growth' | 'star' | 'extraLife' | undefined {
    const item = this.item
    if (item?.localId !== PowerUpObject || this.sprite === undefined || (frame & 1) !== 0 || player.isFrozen) return
    const relativeX = item.x - scrollX
    // GetMaskedOffScrBits permits a partially visible pickup on either side.
    if (relativeX < -7 || relativeX > 255 || !player.overlapsBox({
      left: Math.max(scrollX, item.x + 2), top: item.y + 9,
      right: Math.min(scrollX + 255, item.x + 14), bottom: item.y + 21,
    })) return

    // Keep this tick's already-composed sprite; the next slot update clears it.
    this.eraseItem()
    this.popup = new FloatingScore(relativeX & 0xff, item.y, item.kind === 'extraLife' ? EXTRA_LIFE_CODE : 0x06)
    this.popupUsesOwnPair = false
    if (item.kind === 'extraLife') return 'extraLife'
    if (item.kind === 'star') {
      player.startStarInvincibility()
      return 'star'
    }
    player.applyGrowthPowerUp()
    return 'growth'
  }

  contactAliasedEnemy(
    frame: number, scrollX: number, player: MarioPlayer, contact: AliasedPowerUpContact, stompTimer: number, revivalTimer: number,
    playerScreenX: number,
  ): 'smack' | 'stomp' | undefined {
    const item = this.item
    if (!item || item.localId === PowerUpObject || !this.sprite || (frame & 1) !== 0 || player.isFrozen || (item.state & 0x20) !== 0) return
    const relativeX = item.x - scrollX
    if (relativeX < -7 || relativeX > 255 || item.y < -15 || item.y >= 240) return
    // PwrUpJmp installs box 3 regardless of the ID left in the slot.
    if (!player.overlapsBox({
      left: Math.max(scrollX, item.x + 2), top: item.y + 9,
      right: Math.min(scrollX + 255, item.x + 14), bottom: item.y + 21,
    })) {
      this.aliasPlayerContact = false
      return
    }
    if (player.isStarInvincible) {
      item.state = (item.state & 0x10) | 0x22
      item.y = (item.y & ~0xff) | ((item.y - 2) & 0xff)
      item.ySpeed = this.underwater ? -1 : -3
      item.moveAwayFrom(player.x, 16)
      this.popup = new FloatingScore(relativeX, item.y, 2)
      this.popupUsesOwnPair = contact === 'koopa'
      return 'smack'
    }
    if (!this.aliasPlayerContact) {
      this.aliasPlayerContact = true
      if (contact === 'koopa' && !this.underwater) {
        if (item.state < 0x80 && (item.state & 7) >= 2) {
          item.state |= 0x80
          item.moveAwayFrom(player.x, 0x30)
          const code = item.intervalTimer < 3 ? KICK_POINTS[item.intervalTimer] : 3 + player.stompChain
          this.popup = new FloatingScore(relativeX, item.y, Math.min(code, EXTRA_LIFE_CODE))
          this.popupUsesOwnPair = true
          return 'smack'
        }
        if (player.ySpeed > 0 || stompTimer !== 0) {
          item.state = 4
          item.intervalTimer = revivalTimer
          this.popup = new FloatingScore(relativeX, item.y, Math.min(++player.stompChain + stompTimer, EXTRA_LIFE_CODE))
          this.popupUsesOwnPair = true
          player.bounceFromStomp()
          return 'stomp'
        }
        if (player.canTakeEnemyHit && ((playerScreenX & 0xff) < (relativeX & 0xff)) === (item.movingDirection === Right_Dir)) {
          item.turnAround()
        }
      }
      player.takeEnemyHit()
    }
  }

  stepScorePopup(oamOffset?: number, ownOamOffset?: number): 'points' | 'extraLife' | number | undefined {
    const award = this.popup?.awardCodeThisTick
    this.scorePopup = this.popup?.step()
    if (this.scorePopup === undefined) this.popup = undefined
    else {
      const item = this.item
      const ownPair = this.popupUsesOwnPair && (!item || (item.localId !== PowerUpObject && item.state >= 2))
      const offset = ownPair ? ownOamOffset : oamOffset
      if (offset !== undefined) this.scorePopup.oamOffset = offset
    }
    if (award !== undefined) {
      if (award === EXTRA_LIFE_CODE) return 'extraLife'
      return award === 6 && !this.popupUsesOwnPair ? 'points' : ENEMY_POINTS[award]
    }
  }
}
