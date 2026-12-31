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
  // PlayerControl (PlayerMovementSubs / ScrollHandler path)
  playerCrouchNoScroll: number
  playerNoScrollLockedOrStill: number
  playerGrounded: number
  playerAirborne: number
  hitShattered: number
  hitBumped: number
  // ProcFireball_Bubble
  fireballNonFiery: number
  fireballBase: number
  fireballSpawn: number
  fireballExplosionActive: number
  fireballExplosionDone: number
  fireballActive: number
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
  airBubble: number
  // EnemiesAndLoopsCore (per-slot estimates)
  enemyBase: number
  enemyEmptySlot: number
  enemyEmptySlotSpecial: number
  enemyEmptySlotNoLoad: number
  enemyBowserDisguise: number
  enemyBowserEven: number
  enemyBowserOdd: number
  enemyBowserJump: number
  enemyFirebarOffscreen: number
  enemyFirebarLong: number
  enemyFirebarShort: number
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
  // ProcessCannons
  cannonBase: number
  cannonWater: number
  cannonBillLaunched: number
  cannonBillUnlaunched: number
  cannonBillErased: number
  cannonSpawn: number
  // PlayerGfxHandler
  playerGfxThrowing: number
  playerGfxNormal: number
  // BlockObjMT_Updater + BlockObjectsCore
  blockBase: number
  blockActive: number
  blockActiveHas: number
  blockShattered: number
  blockWroteTile: number
  // MiscObjectsCore
  miscBase: number
  miscHammerUnpositioned: number
  miscHammerOffscreen: number
  miscHammerAirborneHit: number
  miscHammerAirborne: number
  miscHammerCharging: number
  miscCoinExpired: number
  miscCoin: number
  // RunGameTimer + ColorRotation
  timerBase: number
  timerWrote: number
  colorWrote: number
  // AreaParserTaskHandler
  parserTask73: number
  parserTask6215: number
  parserTask4: number
  parserTask0: number
  parserPendingRemoval: number
  parserIdle: number
  // Slot-5 power-up (FloateyNumbersRoutine / PowerUpObjCore alias)
  slotFiveIdle: number
  slotFiveActiveBase: number
  slotFiveActivePhase: number
  slotFiveFlower: number
  slotFiveOther: number
}

export const DEFAULT_NMI_ESTIMATE_PARAMS: NmiEstimateParams = {
  budget: 23820,
  playerCrouchNoScroll: 2955,
  playerNoScrollLockedOrStill: 2950,
  playerGrounded: 3230,
  playerAirborne: 3175,
  hitShattered: 2900,
  hitBumped: 920,
  fireballNonFiery: 100,
  fireballBase: 310,
  fireballSpawn: 140,
  fireballExplosionActive: 120,
  fireballExplosionDone: 60,
  fireballActive: 1120,
  fireballErased: 550,
  fireballSpawnedExtra: 120,
  fireballHitExtra: 250,
  fireballHitCheckFallback: 480,
  fireballHitCheckBase: 200,
  fireballHitCheckPlatform: 12,
  fireballHitCheckFlattened: 18,
  fireballHitCheckMasked: 18,
  fireballHitCheckLeft: 70,
  fireballHitCheckRight: 90,
  fireballHitCheckOverlap: 150,
  airBubble: 450,
  enemyBase: 700,
  enemyEmptySlot: 210,
  enemyEmptySlotSpecial: 90,
  enemyEmptySlotNoLoad: 60,
  enemyBowserDisguise: 1800,
  enemyBowserEven: 3495,
  enemyBowserOdd: 3135,
  enemyBowserJump: 120,
  enemyFirebarOffscreen: 580,
  enemyFirebarLong: 5000,
  enemyFirebarShort: 2600,
  enemyPipePlant: 1960,
  enemyPodobooHigh: 2400,
  enemyPodobooLow: 2600,
  enemyHammerBro: 2850,
  enemyBulletBillCannon: 117,
  enemyBulletBill: 2100,
  enemyLakitu: 2300,
  enemySpiny: 2700,
  enemyBlooberCheep: 2300,
  enemyParatroopaOffscreen: 2300,
  enemyParatroopa: 2730,
  enemyBalanceLift: 1950,
  enemySmallLiftOnscreen: 1400,
  enemySmallLiftOffscreen: 1100,
  enemyPlatformOnscreen: 1850,
  enemyPlatformOffscreen: 1580,
  enemyJumpspring: 1400,
  enemyVineSpecial: 1300,
  enemyVine: 125,
  enemyRetainer: 1000,
  enemyNoRun: 120,
  enemyCastleFlag: 900,
  enemyOrdinaryPowerUp: 1500,
  enemyNormalDefeatedOffscreen: 2400,
  enemyNormalDefeated: 2200,
  enemyNormalSliding: 2800,
  enemyNormalStunned: 2200,
  enemyNormalOffscreenFar: 1500,
  enemyNormalOffscreen: 2400,
  enemyNormalBase: 2650,
  enemyNormalPairOdd: 140,
  enemyNormalPairEven: 100,
  enemyFallback: 200,
  enemyScorePopup: 120,
  enemySpawned: 280,
  enemySpawnedPipePlant: 227,
  enemyPipePlantErased: 1080,
  enemyPipePlantDefeatedVisible: 1700,
  enemyPipePlantDefeatedHidden: 1320,
  enemyPipePlantVisibleOnscreen: 1900,
  enemyPipePlantVisibleOffscreen: 1500,
  enemyPipePlantHiddenOnscreen: 1900,
  enemyPipePlantHiddenOffscreen: 1800,
  enemyPipePlantEvenExtra: 100,
  enemyVineShort: 160,
  cannonBase: 141,
  cannonWater: 15,
  cannonBillLaunched: 2050,
  cannonBillUnlaunched: 2100,
  cannonBillErased: 250,
  cannonSpawn: 120,
  playerGfxThrowing: 1800,
  playerGfxNormal: 1295,
  blockBase: 112,
  blockActive: 1050,
  blockActiveHas: 275,
  blockShattered: 1350,
  blockWroteTile: 290,
  miscBase: 148,
  miscHammerUnpositioned: 150,
  miscHammerOffscreen: 250,
  miscHammerAirborneHit: 950,
  miscHammerAirborne: 900,
  miscHammerCharging: 300,
  miscCoinExpired: 200,
  miscCoin: 450,
  timerBase: 111,
  timerWrote: 297,
  colorWrote: 200,
  parserTask73: 2600,
  parserTask6215: 2200,
  parserTask4: 145,
  parserTask0: 644,
  parserPendingRemoval: 15,
  parserIdle: 29,
  slotFiveIdle: 155,
  slotFiveActiveBase: 1360,
  slotFiveActivePhase: 180,
  slotFiveFlower: 1590,
  slotFiveOther: 1850,
}

export function resolveNmiEstimateParams(
  overrides?: Partial<NmiEstimateParams> | null,
): NmiEstimateParams {
  return overrides ? { ...DEFAULT_NMI_ESTIMATE_PARAMS, ...overrides } : { ...DEFAULT_NMI_ESTIMATE_PARAMS }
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
  throwingRows: number
  fireballCycles: number
  airBubblesPresent: boolean
  enemyCycles: number
  slotFivePowerUpCycles: number
  steppedActiveBlock: boolean
  hasActiveBlock: boolean
  steppedShatteredCount: number
  wroteBlockTileThisStep: boolean
  hasPendingRemoval: boolean
  miscCycles: number
  cannonCycles: number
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
  const playerControl = (input.isCrouching && !input.scrolledThisStep ? params.playerCrouchNoScroll
    : !input.scrolledThisStep && (input.scrollLocked || input.playerXSpeed === 0) ? params.playerNoScrollLockedOrStill
    : input.playerState === 0 ? params.playerGrounded : params.playerAirborne)
    + (input.hitThisStep === 'shattered' ? params.hitShattered : input.hitThisStep === 'bumped' ? params.hitBumped : 0)
  const fireball = input.fireballCycles + (input.airBubblesPresent ? params.airBubble : 0)
  const enemy = input.enemyCycles + input.slotFivePowerUpCycles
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
  const total = playerControl + fireball + enemy + playerGfx + block + input.miscCycles
    + input.cannonCycles + timer + parser
  return {
    overran: total >= params.budget, total, budget: params.budget,
    playerControl, fireball, enemy, playerGfx, block, misc: input.miscCycles,
    cannon: input.cannonCycles, timer, parser,
  }
}

export function estimateNmiOverran(input: NmiEstimateInput, params: NmiEstimateParams): boolean {
  return computeNmiEstimateBreakdown(input, params).overran
}
