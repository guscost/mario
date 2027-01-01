/**
 * Enemy slot union type and per-step NMI work-count classifiers for
 * `EnemySystem` (priced by `computeNmiEstimateBreakdown` in `src/nmiEstimate.ts`).
 */
import { LongFirebar, WarpZoneObject } from '../constants/enemyIds'
import type { CannonEstimateCounts, EnemyEstimateCounts } from '../nmiEstimate'
import { BlooberEnemy, CheepCheepEnemy } from './aquatic'
import { BowserEnemy, BowserFlameEnemy, FirebarEnemy, OccupiedBowserRear } from './bowserAndFirebar'
import { NormalEnemy, ParatroopaEnemy } from './normalAndWinged'
import {
  BalanceLift,
  DroppingPlatform,
  HorizontalPlatform,
  Jumpspring,
  OscillatingPlatform,
  RightwardPlatform,
  VerticalLift,
  Vine,
} from './platformsAndVines'
import {
  BulletBillEnemy,
  HammerBroEnemy,
  LakituEnemy,
  NoRunEnemy,
  PipePlant,
  PodobooEnemy,
  RetainerEnemy,
  SpinyEnemy,
} from './rangedAndHazards'
import {
  CastleFlagSlot,
  FireworkSlot,
  ORDINARY_ENEMY_SLOTS,
  OrdinaryPowerUpSlot,
} from './tablesAndBoxes'

export type EnemySlotOccupant =
  | NormalEnemy
  | PipePlant
  | BalanceLift
  | DroppingPlatform
  | VerticalLift
  | OscillatingPlatform
  | HorizontalPlatform
  | RightwardPlatform
  | ParatroopaEnemy
  | FirebarEnemy
  | BowserEnemy
  | OccupiedBowserRear
  | BowserFlameEnemy
  | PodobooEnemy
  | HammerBroEnemy
  | BulletBillEnemy
  | CheepCheepEnemy
  | BlooberEnemy
  | LakituEnemy
  | SpinyEnemy
  | RetainerEnemy
  | NoRunEnemy
  | Jumpspring
  | Vine
  | typeof CastleFlagSlot
  | typeof FireworkSlot
  | typeof OrdinaryPowerUpSlot
  | typeof WarpZoneObject
  | undefined

export function emptyCannonCounts(): CannonEstimateCounts {
  return { water: false, billLaunched: 0, billUnlaunched: 0, billErased: 0, spawned: 0 }
}

export function emptyEnemyCounts(): EnemyEstimateCounts {
  return {
    slots: 0, empty: 0, emptySpecial: 0, emptyNoLoad: 0, bowserDisguise: 0, bowserEven: 0,
    bowserOdd: 0, bowserJump: 0, bowserFlame: 0, firebarOffscreen: 0, firebarLong: 0,
    firebarShort: 0, firebarBalls: 0, pipePlant: 0, podobooHigh: 0, podobooLow: 0, hammerBro: 0,
    bulletBillCannon: 0,
    bulletBill: 0, lakitu: 0, spiny: 0, blooberCheep: 0, paratroopaOffscreen: 0,
    paratroopa: 0, balanceLift: 0, smallLiftOnscreen: 0, smallLiftOffscreen: 0,
    platformOnscreen: 0, platformOffscreen: 0, jumpspring: 0, vineSpecial: 0, vine: 0,
    retainer: 0, noRun: 0, castleFlag: 0, ordinaryPowerUp: 0, normalDefeatedOffscreen: 0,
    normalDefeated: 0, normalSliding: 0, normalStunned: 0, normalOffscreenFar: 0,
    normalOffscreen: 0, normalBase: 0, normalPairOdd: 0, normalPairEven: 0, fallback: 0,
    scorePopup: 0, spawned: 0, spawnedPipePlant: 0, pipePlantErased: 0,
    pipePlantDefeatedVisible: 0, pipePlantDefeatedHidden: 0, pipePlantVisibleOnscreen: 0,
    pipePlantVisibleOffscreen: 0, pipePlantHiddenOnscreen: 0, pipePlantHiddenOffscreen: 0,
    pipePlantEvenExtra: 0, vineShort: 0,
  }
}

export function estimateEnemySlotCounts(
  slots: readonly EnemySlotOccupant[],
  slot: number,
  screenLeftX: number,
  evenContactFrame: boolean,
  canLoadEnemies: boolean,
  largePlatformBoxControl: 5 | 6,
  counts: EnemyEstimateCounts,
): keyof EnemyEstimateCounts | undefined {
  // Only pipe plants and slot-5 vines are retracted post-step; other
  // classes return undefined and are never decremented.
  const charge = (key: keyof EnemyEstimateCounts): keyof EnemyEstimateCounts | undefined => {
    counts[key]++
    return key === 'pipePlant' || key === 'vineSpecial' ? key : undefined
  }
  counts.slots++
  const enemy = slots[slot]
  if (enemy === undefined) {
    if (slot === ORDINARY_ENEMY_SLOTS) return charge('emptySpecial')
    return charge(canLoadEnemies ? 'empty' : 'emptyNoLoad')
  }
  if (enemy instanceof BowserEnemy) {
    if (slot !== enemy.frontSlot) return charge('emptyNoLoad')
    if (enemy.frameTimer === 0) counts.bowserJump++
    return charge(enemy.disguise !== undefined ? 'bowserDisguise' : evenContactFrame ? 'bowserEven' : 'bowserOdd')
  }
  if (enemy instanceof OccupiedBowserRear) {
    if (enemy.frameTimer === 0) counts.bowserJump++
    return charge(enemy.disguise !== undefined ? 'bowserDisguise' : evenContactFrame ? 'bowserEven' : 'bowserOdd')
  }
  if (enemy instanceof BowserFlameEnemy) return charge('bowserFlame')
  if (enemy instanceof FirebarEnemy) {
    if (slot === enemy.duplicateSlot) return charge('emptyNoLoad')
    const x = enemy.x - screenLeftX
    if (x < 1 || x > 255) return charge('firebarOffscreen')
    return charge(enemy.id === LongFirebar ? 'firebarLong' : 'firebarShort')
  }
  if (enemy instanceof PipePlant) return charge('pipePlant')
  if (enemy instanceof PodobooEnemy) return charge(enemy.y >= 240 ? 'podobooHigh' : 'podobooLow')
  if (enemy instanceof HammerBroEnemy) {
    const relX = enemy.x - screenLeftX
    if (enemy.defeated) return charge(relX < -7 || relX > 255 ? 'normalDefeatedOffscreen' : 'normalDefeated')
    if (!evenContactFrame && relX >= -7 && relX <= 255 && enemy.y >= 0 && enemy.y < 240) {
      counts.normalPairOdd += slots.slice(0, slot).filter(other => other !== undefined
        && !(other instanceof PipePlant) && !(other instanceof LakituEnemy)).length
    }
    return charge('hammerBro')
  }
  if (enemy instanceof BulletBillEnemy) return charge(enemy.fromCannon ? 'bulletBillCannon' : 'bulletBill')
  if (enemy instanceof LakituEnemy) return charge('lakitu')
  if (enemy instanceof SpinyEnemy) return charge('spiny')
  if (enemy instanceof BlooberEnemy || enemy instanceof CheepCheepEnemy) return charge('blooberCheep')
  if (enemy instanceof ParatroopaEnemy) {
    return charge(enemy.x - screenLeftX > 255 ? 'paratroopaOffscreen' : 'paratroopa')
  }
  if (enemy instanceof BalanceLift) {
    if (!enemy.partner || slots[enemy.partner.slot] !== enemy.partner) {
      const width = largePlatformBoxControl === 5 ? 32 : 48
      return charge(enemy.x < screenLeftX + 256 && enemy.x + width >= screenLeftX ? 'platformOnscreen' : 'platformOffscreen')
    }
    return charge('balanceLift')
  }
  if (enemy instanceof VerticalLift && enemy.boundBoxControl === 4) {
    const x = enemy.x - screenLeftX
    return charge(x >= -7 && x <= 239 ? 'smallLiftOnscreen' : 'smallLiftOffscreen')
  }
  if (enemy instanceof VerticalLift || enemy instanceof OscillatingPlatform
    || enemy instanceof HorizontalPlatform || enemy instanceof DroppingPlatform || enemy instanceof RightwardPlatform) {
    const width = enemy.boundBoxControl === 5 ? 32 : 48
    return charge(enemy.x < screenLeftX + 256 && enemy.x + width >= screenLeftX ? 'platformOnscreen' : 'platformOffscreen')
  }
  if (enemy instanceof Jumpspring) return charge('jumpspring')
  if (enemy instanceof Vine) return charge(slot === ORDINARY_ENEMY_SLOTS ? 'vineSpecial' : 'vine')
  if (enemy instanceof RetainerEnemy) return charge('retainer')
  if (enemy instanceof NoRunEnemy || enemy === WarpZoneObject) return charge('noRun')
  if (enemy === CastleFlagSlot || enemy === FireworkSlot) return charge('castleFlag')
  if (enemy === OrdinaryPowerUpSlot) return charge('ordinaryPowerUp')
  if (enemy instanceof NormalEnemy) {
    const relX = enemy.x - screenLeftX
    const offscreen = relX < -7 || relX > 255
    if (enemy.state === 'defeated') return charge(offscreen ? 'normalDefeatedOffscreen' : 'normalDefeated')
    if (enemy.state === 'sliding') return charge('normalSliding')
    if (enemy.state === 'stunned') return charge('normalStunned')
    if (offscreen) return charge(relX < -16 ? 'normalOffscreenFar' : 'normalOffscreen')
    // Odd frames run EnemiesCollision against each collidable previous slot
    // (plants and Lakitus exit early); even frames run PlayerEnemyCollision.
    counts.normalBase++
    if (!evenContactFrame) {
      counts.normalPairOdd += slots.slice(0, slot).filter(other => other !== undefined
        && !(other instanceof PipePlant) && !(other instanceof LakituEnemy)).length
    } else counts.normalPairEven++
    return
  }
  counts.fallback++
  return
}

export function accountPostStepSlotCounts(
  slot: number,
  preSlotEnemy: EnemySlotOccupant,
  preSlotClass: keyof EnemyEstimateCounts | undefined,
  prePlantVisible: boolean,
  post: EnemySlotOccupant,
  screenLeftX: number,
  evenContactFrame: boolean,
  counts: EnemyEstimateCounts,
): void {
  if (preSlotEnemy === undefined && post !== undefined && slot < ORDINARY_ENEMY_SLOTS) {
    if (post instanceof PipePlant) counts.spawnedPipePlant++
    else counts.spawned++
  } else if (preSlotEnemy instanceof PipePlant) {
    if (preSlotClass) counts[preSlotClass]--
    if (post === undefined) counts.pipePlantErased++
    else if (preSlotEnemy.defeated) {
      if (prePlantVisible) counts.pipePlantDefeatedVisible++
      else counts.pipePlantDefeatedHidden++
    } else if (prePlantVisible) {
      if (preSlotEnemy.x > screenLeftX - 16 && preSlotEnemy.x < screenLeftX + 256) counts.pipePlantVisibleOnscreen++
      else counts.pipePlantVisibleOffscreen++
      if (evenContactFrame) counts.pipePlantEvenExtra++
    } else {
      if (preSlotEnemy.x > screenLeftX - 16 && preSlotEnemy.x < screenLeftX + 256) counts.pipePlantHiddenOnscreen++
      else counts.pipePlantHiddenOffscreen++
    }
  } else if (preSlotEnemy instanceof Vine && slot === ORDINARY_ENEMY_SLOTS) {
    if (preSlotClass) counts[preSlotClass]--
    if (preSlotEnemy.height < 8) counts.vineShort++
    else counts.vineSpecial++
  }
  if (post && typeof post === 'object' && 'scorePopup' in post && post.scorePopup !== undefined
    && !(post instanceof PipePlant)) {
    counts.scorePopup++
  }
}
