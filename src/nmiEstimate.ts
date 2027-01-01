/**
 * Parameterized NMI cycle-overrun estimation.
 *
 * On hardware, `GameEngine` (`docs/SMBDIS_ASM.txt`) runs inside the NMI
 * handler after the sprite-0 wait at scanline 31. If the engine does not
 * finish before the next frame's NMI, that NMI is dropped and the frame
 * becomes a lag frame. The NTSC frame is 29,780.5 CPU cycles; the
 * post-sprite-0 budget used here is ~23,820 cycles (29,780.5 minus ~5,960
 * cycles of VBlank + sprite-0 wait).
 *
 * Every constant below is an estimate of one subroutine's cost in one
 * situation, not a measured value. The defaults reproduce the hand-tuned
 * model previously inlined in `worldOneGame.ts`, `enemies.ts`,
 * `fireballs.ts`, and `miscObjects.ts`. `scripts/compare/evolve.ts`
 * searches these parameters against Mesen lag-frame ground truth.
 */
export interface NmiEstimateParams {
  /** Post-sprite-0 NMI budget in CPU cycles; overrun when total >= budget. */
  budget: number
  // PlayerControl (PlayerMovementSubs / ScrollHandler path): one base cost
  // selected by posture/scroll state, plus block-hit and coin-pickup add-ons.
  playerCrouchNoScroll: number
  playerNoScrollLockedOrStill: number
  playerGrounded: number
  playerAirborne: number
  hitShattered: number
  hitShatteredWithCoin: number
  hitBumped: number
  coinCollected: number
  // ProcFireball_Bubble: base is the fixed dispatch (button checks + two
  // FireballObjCore calls); per-iteration costs are charged per slot state.
  fireballNonFiery: number
  fireballBase: number
  fireballSpawn: number
  fireballExplosionActive: number
  fireballExplosionDone: number
  fireballActive: number
  fireballBounced: number
  fireballErased: number
  fireballSpawnedExtra: number
  fireballHitExtra: number
  fireballHitCheckFallback: number
  fireballHitCheckBase: number
  fireballHitCheckPlatform: number
  fireballHitCheckFlattened: number
  fireballHitCheckMasked: number
  fireballHitCheckLeft: number
  fireballHitCheckRight: number
  fireballHitCheckOverlap: number
  /** Per air-bubble slot in ProcAirBubbles (3 slots, water areas only). */
  airBubble: number
  // EnemiesAndLoopsCore: base is the fixed 6-slot loop dispatch; per-iteration
  // costs are charged per slot by class (see `EnemyEstimateCounts`).
  enemyBase: number
  enemyEmptySlot: number
  enemyEmptySlotSpecial: number
  enemyEmptySlotNoLoad: number
  enemyBowserDisguise: number
  enemyBowserEven: number
  enemyBowserOdd: number
  enemyBowserJump: number
  enemyBowserFlame: number
  enemyFirebarOffscreen: number
  enemyFirebarLong: number
  enemyFirebarShort: number
  enemyFirebarBall: number
  enemyPipePlant: number
  enemyPodobooHigh: number
  enemyPodobooLow: number
  enemyHammerBro: number
  enemyBulletBillCannon: number
  enemyBulletBill: number
  enemyLakitu: number
  enemySpiny: number
  enemyBlooberCheep: number
  enemyParatroopaOffscreen: number
  enemyParatroopa: number
  enemyBalanceLift: number
  enemySmallLiftOnscreen: number
  enemySmallLiftOffscreen: number
  enemyPlatformOnscreen: number
  enemyPlatformOffscreen: number
  enemyJumpspring: number
  enemyVineSpecial: number
  enemyVine: number
  enemyRetainer: number
  enemyNoRun: number
  enemyCastleFlag: number
  enemyOrdinaryPowerUp: number
  enemyNormalDefeatedOffscreen: number
  enemyNormalDefeated: number
  enemyNormalSliding: number
  enemyNormalStunned: number
  enemyNormalOffscreenFar: number
  enemyNormalOffscreen: number
  enemyNormalBase: number
  enemyNormalPairOdd: number
  enemyNormalPairEven: number
  enemyFallback: number
  enemyScorePopup: number
  enemySpawned: number
  enemySpawnedPipePlant: number
  enemyPipePlantErased: number
  enemyPipePlantDefeatedVisible: number
  enemyPipePlantDefeatedHidden: number
  enemyPipePlantVisibleOnscreen: number
  enemyPipePlantVisibleOffscreen: number
  enemyPipePlantHiddenOnscreen: number
  enemyPipePlantHiddenOffscreen: number
  enemyPipePlantEvenExtra: number
  enemyVineShort: number
  // ProcessCannons: base is the fixed 3-slot scan; per-iteration costs are
  // charged per cannon bill / spawn.
  cannonBase: number
  cannonWater: number
  cannonBillLaunched: number
  cannonBillUnlaunched: number
  cannonBillErased: number
  cannonSpawn: number
  // PlayerGfxHandler: base draw, plus a second RenderPlayerSub pass when
  // throwing (throwingRows is the row count of that pass).
  playerGfxThrowing: number
  playerGfxNormal: number
  // BlockObjMT_Updater + BlockObjectsCore: base is the fixed two-slot scan;
  // per-iteration costs are charged per active block / shattered brick.
  blockBase: number
  blockActive: number
  blockActiveHas: number
  blockShattered: number
  blockWroteTile: number
  // MiscObjectsCore: base is the fixed 9-slot scan; per-iteration costs are
  // charged per occupied slot by class.
  miscBase: number
  miscHammerUnpositioned: number
  miscHammerOffscreen: number
  miscHammerAirborneHit: number
  miscHammerAirborne: number
  miscHammerCharging: number
  miscCoinExpired: number
  miscCoin: number
  // RunGameTimer + ColorRotation: base is the fixed guard checks; per-write
  // costs are charged when the timer / color rotation actually writes.
  timerBase: number
  timerWrote: number
  colorWrote: number
  // AreaParserTaskHandler: one cost per task class in the 8-step cycle
  // (7/3 render, 6/2/5/1 parse+increment, 4 parse, 0 attribute tables).
  parserTask73: number
  parserTask6215: number
  parserTask4: number
  parserTask0: number
  parserPendingRemoval: number
  parserIdle: number
  // Slot-5 power-up (FloateyNumbersRoutine / PowerUpObjCore alias): base by
  // state class, plus a per-phase add-on on phase 0.
  slotFiveIdle: number
  slotFiveActiveBase: number
  slotFiveActivePhase: number
  slotFiveFlower: number
  slotFiveOther: number
}

export const DEFAULT_NMI_ESTIMATE_PARAMS: NmiEstimateParams = {
  budget: 23810,
  playerCrouchNoScroll: 2965,
  playerNoScrollLockedOrStill: 2971,
  playerGrounded: 3223,
  playerAirborne: 3117,
  hitShattered: 1583,
  hitShatteredWithCoin: 2955,
  hitBumped: 1034,
  coinCollected: 809,
  fireballNonFiery: 28,
  fireballBase: 99,
  fireballSpawn: 112,
  fireballExplosionActive: 160,
  fireballExplosionDone: 106,
  fireballActive: 1251,
  fireballBounced: 62,
  fireballErased: 1125,
  fireballSpawnedExtra: 59,
  fireballHitExtra: 282,
  fireballHitCheckFallback: 432,
  fireballHitCheckBase: 173,
  fireballHitCheckPlatform: 62,
  fireballHitCheckFlattened: 37,
  fireballHitCheckMasked: 54,
  fireballHitCheckLeft: 31,
  fireballHitCheckRight: 68,
  fireballHitCheckOverlap: 99,
  airBubble: 573,
  enemyBase: 259,
  enemyEmptySlot: 217,
  enemyEmptySlotSpecial: 107,
  enemyEmptySlotNoLoad: 10,
  enemyBowserDisguise: 2237,
  enemyBowserEven: 3339,
  enemyBowserOdd: 2882,
  enemyBowserJump: 296,
  enemyBowserFlame: 1723,
  enemyFirebarOffscreen: 531,
  enemyFirebarLong: 5845,
  enemyFirebarShort: 3250,
  enemyFirebarBall: 20,
  enemyPipePlant: 1960,
  enemyPodobooHigh: 2202,
  enemyPodobooLow: 2250,
  enemyHammerBro: 2676,
  enemyBulletBillCannon: 23,
  enemyBulletBill: 2286,
  enemyLakitu: 2687,
  enemySpiny: 2441,
  enemyBlooberCheep: 2054,
  enemyParatroopaOffscreen: 2366,
  enemyParatroopa: 2676,
  enemyBalanceLift: 2056,
  enemySmallLiftOnscreen: 1540,
  enemySmallLiftOffscreen: 1290,
  enemyPlatformOnscreen: 2008,
  enemyPlatformOffscreen: 1666,
  enemyJumpspring: 1398,
  enemyVineSpecial: 1789,
  enemyVine: 224,
  enemyRetainer: 1000,
  enemyNoRun: 10,
  enemyCastleFlag: 610,
  enemyOrdinaryPowerUp: 1500,
  enemyNormalDefeatedOffscreen: 2085,
  enemyNormalDefeated: 2229,
  enemyNormalSliding: 2763,
  enemyNormalStunned: 2428,
  enemyNormalOffscreenFar: 2497,
  enemyNormalOffscreen: 2432,
  enemyNormalBase: 2695,
  enemyNormalPairOdd: 85,
  enemyNormalPairEven: 10,
  enemyFallback: 187,
  enemyScorePopup: 96,
  enemySpawned: 398,
  enemySpawnedPipePlant: 215,
  enemyPipePlantErased: 1840,
  enemyPipePlantDefeatedVisible: 1996,
  enemyPipePlantDefeatedHidden: 1232,
  enemyPipePlantVisibleOnscreen: 1987,
  enemyPipePlantVisibleOffscreen: 1845,
  enemyPipePlantHiddenOnscreen: 1269,
  enemyPipePlantHiddenOffscreen: 1093,
  enemyPipePlantEvenExtra: 138,
  enemyVineShort: 10,
  cannonBase: 152,
  cannonWater: 251,
  cannonBillLaunched: 2148,
  cannonBillUnlaunched: 2151,
  cannonBillErased: 617,
  cannonSpawn: 49,
  playerGfxThrowing: 1791,
  playerGfxNormal: 1333,
  blockBase: 108,
  blockActive: 976,
  blockActiveHas: 115,
  blockShattered: 1368,
  blockWroteTile: 277,
  miscBase: 146,
  miscHammerUnpositioned: 167,
  miscHammerOffscreen: 1091,
  miscHammerAirborneHit: 1197,
  miscHammerAirborne: 1081,
  miscHammerCharging: 917,
  miscCoinExpired: 58,
  miscCoin: 796,
  timerBase: 107,
  timerWrote: 532,
  colorWrote: 265,
  parserTask73: 2522,
  parserTask6215: 2110,
  parserTask4: 145,
  parserTask0: 651,
  parserPendingRemoval: 15,
  parserIdle: 61,
  slotFiveIdle: 157,
  slotFiveActiveBase: 1343,
  slotFiveActivePhase: 59,
  slotFiveFlower: 1372,
  slotFiveOther: 1796,
}

export function resolveNmiEstimateParams(
  overrides?: Partial<NmiEstimateParams> | null,
): NmiEstimateParams {
  return overrides ? { ...DEFAULT_NMI_ESTIMATE_PARAMS, ...overrides } : { ...DEFAULT_NMI_ESTIMATE_PARAMS }
}

/**
 * Work counts reported by the subsystems for the last step. The engine
 * prices them in `computeNmiEstimateBreakdown` as `base + count × per-iteration`
 * (see `NmiEstimateParams`), so a subsystem reports *what ran*, not how
 * many cycles it cost. Counts are per-step and reset by each `step()`.
 */
export interface FireballEstimateCounts {
  /** Non-fiery Mario: ProcFireball_Bubble exits before the slot loop. */
  nonFiery: boolean
  /** Fireballs spawned this step (0 or 1). */
  spawned: number
  /** Slots that were exploding at step start, still exploding after. */
  explosionActive: number
  /** Slots that were exploding at step start and finished this step. */
  explosionDone: number
  /** Slots that were active (state 1) and survived this step. */
  active: number
  /** Active slots that bounced off solid terrain this step. */
  bounced: number
  /** Slots that were active (state 1) and were erased this step. */
  erased: number
  /** Active slots that were spawned this step. */
  spawnedActive: number
  /** Active slots that hit an enemy this step. */
  hit: number
  /** Fireball slots that ran an enemy hit check this step. */
  hitCheckRuns: number
  /** Enemy slots skipped by the hit check as platforms. */
  hitCheckPlatform: number
  /** Enemy slots skipped by the hit check as flattened. */
  hitCheckFlattened: number
  /** Enemy slots skipped by the hit check as masked. */
  hitCheckMasked: number
  /** Enemy slots whose box was left of the fireball. */
  hitCheckLeft: number
  /** Enemy slots whose box was right of the fireball. */
  hitCheckRight: number
  /** Enemy slots whose box overlapped the fireball. */
  hitCheckOverlap: number
  /** Hit checks that fell back to the uninstrumented `hitByFireball` path. */
  hitCheckFallback: number
}

export interface MiscEstimateCounts {
  /** Hammers not yet positioned (state > 2, no sprite). */
  hammerUnpositioned: number
  /** Hammers drawn offscreen (sprite === false). */
  hammerOffscreen: number
  /** Airborne hammers whose contact check ran (odd frame, onscreen bits clear). */
  hammerAirborneHit: number
  /** Airborne hammers whose contact check did not run. */
  hammerAirborne: number
  /** Hammers still charging (state > 1). */
  hammerCharging: number
  /** Jumping coins that expired this step. */
  coinExpired: number
  /** Jumping coins still alive this step. */
  coin: number
}

export interface CannonEstimateCounts {
  /** Water area: ProcessCannons exits immediately. */
  water: boolean
  /** Cannon bills still present after stepping. */
  billLaunched: number
  /** Cannon bills that launched this step. */
  billUnlaunched: number
  /** Cannon bills erased this step. */
  billErased: number
  /** Cannons that fired a bill this step. */
  spawned: number
}

export interface EnemyEstimateCounts {
  /** Slots visited by the EnemiesAndLoopsCore loop this step. */
  slots: number
  /** Empty slots that could load enemies. */
  empty: number
  /** Empty slot 5 (special slot). */
  emptySpecial: number
  /** Empty slots that could not load enemies. */
  emptyNoLoad: number
  /** Bowser / Bowser-rear slots in disguise. */
  bowserDisguise: number
  /** Bowser / Bowser-rear slots on an even contact frame. */
  bowserEven: number
  /** Bowser / Bowser-rear slots on an odd contact frame. */
  bowserOdd: number
  /** Bowser / Bowser-rear slots with frameTimer 0 (jump). */
  bowserJump: number
  /** Bowser flame projectiles. */
  bowserFlame: number
  /** Firebars offscreen. */
  firebarOffscreen: number
  /** Long firebars onscreen. */
  firebarLong: number
  /** Short firebars onscreen. */
  firebarShort: number
  /** Unclipped outer firebar segments onscreen (`|sprX - relX| < $59`). */
  firebarBalls: number
  /** Pipe plants (pre-step state). */
  pipePlant: number
  /** Podoboo with y >= 240. */
  podobooHigh: number
  /** Podoboo with y < 240. */
  podobooLow: number
  /** Hammer Bros. */
  hammerBro: number
  /** Cannon bullet bills. */
  bulletBillCannon: number
  /** Frenzy bullet bills. */
  bulletBill: number
  /** Lakitus. */
  lakitu: number
  /** Spinies. */
  spiny: number
  /** Bloobers and Cheep-Cheeps. */
  blooberCheep: number
  /** Paratroopas offscreen (x - screenLeftX > 255). */
  paratroopaOffscreen: number
  /** Paratroopas onscreen. */
  paratroopa: number
  /** Balance lifts. */
  balanceLift: number
  /** Small lifts (boundBoxControl 4) onscreen. */
  smallLiftOnscreen: number
  /** Small lifts (boundBoxControl 4) offscreen. */
  smallLiftOffscreen: number
  /** Large platforms onscreen. */
  platformOnscreen: number
  /** Large platforms offscreen. */
  platformOffscreen: number
  /** Jumpsprings. */
  jumpspring: number
  /** Vines in slot 5. */
  vineSpecial: number
  /** Vines in ordinary slots. */
  vine: number
  /** Retainers. */
  retainer: number
  /** No-run enemies and the warp-zone object. */
  noRun: number
  /** Castle flag and firework slots. */
  castleFlag: number
  /** Ordinary power-up slot. */
  ordinaryPowerUp: number
  /** Defeated normal enemies offscreen. */
  normalDefeatedOffscreen: number
  /** Defeated normal enemies onscreen. */
  normalDefeated: number
  /** Sliding normal enemies. */
  normalSliding: number
  /** Stunned normal enemies. */
  normalStunned: number
  /** Normal enemies offscreen, far (relX < -16). */
  normalOffscreenFar: number
  /** Normal enemies offscreen, near. */
  normalOffscreen: number
  /** Normal enemies onscreen. */
  normalBase: number
  /** Previous-slot pair checks on odd contact frames (per collidable slot). */
  normalPairOdd: number
  /** Pair check on even contact frames (one per onscreen normal enemy). */
  normalPairEven: number
  /** Slots matching no known class. */
  fallback: number
  /** Slots with a score popup after stepping. */
  scorePopup: number
  /** Slots spawned this step (pre-step empty, post-step occupied). */
  spawned: number
  /** Slots spawned this step as pipe plants. */
  spawnedPipePlant: number
  /** Pipe plants erased this step. */
  pipePlantErased: number
  /** Defeated pipe plants that were visible. */
  pipePlantDefeatedVisible: number
  /** Defeated pipe plants that were hidden. */
  pipePlantDefeatedHidden: number
  /** Visible pipe plants onscreen. */
  pipePlantVisibleOnscreen: number
  /** Visible pipe plants offscreen. */
  pipePlantVisibleOffscreen: number
  /** Hidden pipe plants onscreen. */
  pipePlantHiddenOnscreen: number
  /** Hidden pipe plants offscreen. */
  pipePlantHiddenOffscreen: number
  /** Visible pipe plants on even contact frames. */
  pipePlantEvenExtra: number
  /** Vines in slot 5 shorter than 8 pixels. */
  vineShort: number
}

export interface NmiEstimateInput {
  /** Non-gameplay states (castle end, pipe/cloud transitions, axe contact) never overrun. */
  suppressed: boolean
  isCrouching: boolean
  scrolledThisStep: boolean
  scrollLocked: boolean
  playerXSpeed: number
  /** `PlayerState` value; 0 is grounded. */
  playerState: number
  hitThisStep: 'bumped' | 'shattered' | undefined
  /** Brick shattered this step also collected a `0xc2` coin directly above it. */
  shatteredWithCoinAbove?: boolean
  /** Coin metatiles collected or coin blocks bumped this step (excluding `shatteredWithCoinAbove`). */
  collectedCoins?: number
  throwingRows: number
  fireball: FireballEstimateCounts
  /** Air-bubble slots stepped this step (0 when not in a water area). */
  airBubbleSlots: number
  enemy: EnemyEstimateCounts
  /** Slot-5 power-up state after stepping; `undefined` when not stepped. */
  slotFiveState: number | undefined
  /** Slot-5 power-up is a flower (only priced when `slotFiveState >= 0x80`). */
  slotFiveIsFlower: boolean
  /** Frame phase; the active slot-5 add-on applies when `phase & 3 === 0`. */
  slotFivePhase: number
  steppedActiveBlock: boolean
  hasActiveBlock: boolean
  steppedShatteredCount: number
  wroteBlockTileThisStep: boolean
  hasPendingRemoval: boolean
  misc: MiscEstimateCounts
  cannon: CannonEstimateCounts
  timerWroteThisStep: boolean
  colorWroteThisStep: boolean
  parserTask: number | undefined
}

export interface NmiEstimateBreakdown {
  overran: boolean
  total: number
  budget: number
  playerControl: number
  fireball: number
  enemy: number
  playerGfx: number
  block: number
  misc: number
  cannon: number
  timer: number
  parser: number
}

export function computeNmiEstimateBreakdown(
  input: NmiEstimateInput, params: NmiEstimateParams,
): NmiEstimateBreakdown {
  if (input.suppressed) {
    return {
      overran: false, total: 0, budget: params.budget,
      playerControl: 0, fireball: 0, enemy: 0, playerGfx: 0, block: 0, misc: 0, cannon: 0, timer: 0, parser: 0,
    }
  }
  const hitCost = input.hitThisStep === 'shattered'
    ? (input.shatteredWithCoinAbove ? params.hitShatteredWithCoin : params.hitShattered)
    : input.hitThisStep === 'bumped' ? params.hitBumped : 0
  const playerControl = (input.isCrouching && !input.scrolledThisStep ? params.playerCrouchNoScroll
    : !input.scrolledThisStep && (input.scrollLocked || input.playerXSpeed === 0) ? params.playerNoScrollLockedOrStill
    : input.playerState === 0 ? params.playerGrounded : params.playerAirborne)
    + hitCost + (input.collectedCoins ?? 0) * params.coinCollected
  const f = input.fireball
  const fireball = f.nonFiery ? params.fireballNonFiery
    : params.fireballBase + f.spawned * params.fireballSpawn
      + f.explosionActive * params.fireballExplosionActive + f.explosionDone * params.fireballExplosionDone
      + f.active * params.fireballActive + f.bounced * params.fireballBounced + f.erased * params.fireballErased
      + f.spawnedActive * params.fireballSpawnedExtra + f.hit * params.fireballHitExtra
      + f.hitCheckFallback * params.fireballHitCheckFallback
      + f.hitCheckRuns * params.fireballHitCheckBase
      + f.hitCheckPlatform * params.fireballHitCheckPlatform
      + f.hitCheckFlattened * params.fireballHitCheckFlattened
      + f.hitCheckMasked * params.fireballHitCheckMasked
      + f.hitCheckLeft * params.fireballHitCheckLeft + f.hitCheckRight * params.fireballHitCheckRight
      + f.hitCheckOverlap * params.fireballHitCheckOverlap
      + input.airBubbleSlots * params.airBubble
  const e = input.enemy
  const enemy = params.enemyBase
    + e.empty * params.enemyEmptySlot + e.emptySpecial * params.enemyEmptySlotSpecial
    + e.emptyNoLoad * params.enemyEmptySlotNoLoad
    + e.bowserDisguise * params.enemyBowserDisguise + e.bowserEven * params.enemyBowserEven
    + e.bowserOdd * params.enemyBowserOdd + e.bowserJump * params.enemyBowserJump
    + e.bowserFlame * params.enemyBowserFlame
    + e.firebarOffscreen * params.enemyFirebarOffscreen + e.firebarLong * params.enemyFirebarLong
    + e.firebarShort * params.enemyFirebarShort + e.firebarBalls * params.enemyFirebarBall + e.pipePlant * params.enemyPipePlant
    + e.podobooHigh * params.enemyPodobooHigh + e.podobooLow * params.enemyPodobooLow
    + e.hammerBro * params.enemyHammerBro + e.bulletBillCannon * params.enemyBulletBillCannon
    + e.bulletBill * params.enemyBulletBill + e.lakitu * params.enemyLakitu
    + e.spiny * params.enemySpiny + e.blooberCheep * params.enemyBlooberCheep
    + e.paratroopaOffscreen * params.enemyParatroopaOffscreen + e.paratroopa * params.enemyParatroopa
    + e.balanceLift * params.enemyBalanceLift + e.smallLiftOnscreen * params.enemySmallLiftOnscreen
    + e.smallLiftOffscreen * params.enemySmallLiftOffscreen
    + e.platformOnscreen * params.enemyPlatformOnscreen + e.platformOffscreen * params.enemyPlatformOffscreen
    + e.jumpspring * params.enemyJumpspring + e.vineSpecial * params.enemyVineSpecial
    + e.vine * params.enemyVine + e.retainer * params.enemyRetainer + e.noRun * params.enemyNoRun
    + e.castleFlag * params.enemyCastleFlag + e.ordinaryPowerUp * params.enemyOrdinaryPowerUp
    + e.normalDefeatedOffscreen * params.enemyNormalDefeatedOffscreen
    + e.normalDefeated * params.enemyNormalDefeated + e.normalSliding * params.enemyNormalSliding
    + e.normalStunned * params.enemyNormalStunned + e.normalOffscreenFar * params.enemyNormalOffscreenFar
    + e.normalOffscreen * params.enemyNormalOffscreen + e.normalBase * params.enemyNormalBase
    + e.normalPairOdd * params.enemyNormalPairOdd + e.normalPairEven * params.enemyNormalPairEven
    + e.fallback * params.enemyFallback + e.scorePopup * params.enemyScorePopup
    + e.spawned * params.enemySpawned + e.spawnedPipePlant * params.enemySpawnedPipePlant
    + e.pipePlantErased * params.enemyPipePlantErased
    + e.pipePlantDefeatedVisible * params.enemyPipePlantDefeatedVisible
    + e.pipePlantDefeatedHidden * params.enemyPipePlantDefeatedHidden
    + e.pipePlantVisibleOnscreen * params.enemyPipePlantVisibleOnscreen
    + e.pipePlantVisibleOffscreen * params.enemyPipePlantVisibleOffscreen
    + e.pipePlantHiddenOnscreen * params.enemyPipePlantHiddenOnscreen
    + e.pipePlantHiddenOffscreen * params.enemyPipePlantHiddenOffscreen
    + e.pipePlantEvenExtra * params.enemyPipePlantEvenExtra + e.vineShort * params.enemyVineShort
    + slotFivePowerUpCycles(input, params)
  const playerGfx = input.throwingRows !== 0 ? params.playerGfxThrowing : params.playerGfxNormal
  const block = params.blockBase
    + (input.steppedActiveBlock ? params.blockActive + (input.hasActiveBlock ? params.blockActiveHas : 0) : 0)
    + input.steppedShatteredCount * params.blockShattered
    + (input.wroteBlockTileThisStep && input.hitThisStep === undefined ? params.blockWroteTile : 0)
  const timer = params.timerBase
    + (input.timerWroteThisStep ? params.timerWrote : 0)
    + (input.colorWroteThisStep ? params.colorWrote : 0)
  const task = input.parserTask
  const parser = task === 7 || task === 3 ? params.parserTask73
    : task === 6 || task === 2 || task === 5 || task === 1 ? params.parserTask6215
    : task === 4 ? params.parserTask4
    : task === 0 ? params.parserTask0
    : input.hasPendingRemoval ? params.parserPendingRemoval : params.parserIdle
  const m = input.misc
  const misc = params.miscBase
    + m.hammerUnpositioned * params.miscHammerUnpositioned
    + m.hammerOffscreen * params.miscHammerOffscreen
    + m.hammerAirborneHit * params.miscHammerAirborneHit
    + m.hammerAirborne * params.miscHammerAirborne
    + m.hammerCharging * params.miscHammerCharging
    + m.coinExpired * params.miscCoinExpired
    + m.coin * params.miscCoin
  const c = input.cannon
  const cannon = c.water ? params.cannonWater
    : params.cannonBase + c.billLaunched * params.cannonBillLaunched
      + c.billUnlaunched * params.cannonBillUnlaunched + c.billErased * params.cannonBillErased
      + c.spawned * params.cannonSpawn
  const total = playerControl + fireball + enemy + playerGfx + block + misc
    + cannon + timer + parser
  return {
    overran: total >= params.budget, total, budget: params.budget,
    playerControl, fireball, enemy, playerGfx, block, misc,
    cannon, timer, parser,
  }
}

function slotFivePowerUpCycles(input: NmiEstimateInput, params: NmiEstimateParams): number {
  const state = input.slotFiveState
  if (state === undefined) return 0
  if (state < 6) return params.slotFiveIdle
  if (state < 0x80) {
    return params.slotFiveActiveBase + ((input.slotFivePhase & 3) === 0 ? params.slotFiveActivePhase : 0)
  }
  return input.slotFiveIsFlower ? params.slotFiveFlower : params.slotFiveOther
}

export function estimateNmiOverran(input: NmiEstimateInput, params: NmiEstimateParams): boolean {
  return computeNmiEstimateBreakdown(input, params).overran
}
