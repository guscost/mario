import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import {
  computeNmiEstimateBreakdown, DEFAULT_NMI_ESTIMATE_PARAMS, resolveNmiEstimateParams,
  type CannonEstimateCounts, type EnemyEstimateCounts, type FireballEstimateCounts,
  type MiscEstimateCounts, type NmiEstimateInput, type NmiEstimateParams,
} from '../../src/nmiEstimate'

function emptyFireball(): FireballEstimateCounts {
  return {
    nonFiery: false, spawned: 0, explosionActive: 0, explosionDone: 0, active: 0, bounced: 0, erased: 0,
    spawnedActive: 0, hit: 0, hitCheckRuns: 0, hitCheckPlatform: 0, hitCheckFlattened: 0,
    hitCheckMasked: 0, hitCheckLeft: 0, hitCheckRight: 0, hitCheckOverlap: 0, hitCheckFallback: 0,
  }
}

function emptyMisc(): MiscEstimateCounts {
  return {
    hammerUnpositioned: 0, hammerOffscreen: 0, hammerAirborneHit: 0, hammerAirborne: 0,
    hammerCharging: 0, coinExpired: 0, coin: 0,
  }
}

function emptyCannon(): CannonEstimateCounts {
  return { water: false, billLaunched: 0, billUnlaunched: 0, billErased: 0, spawned: 0 }
}

function emptyEnemy(): EnemyEstimateCounts {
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

function baseInput(overrides: Partial<NmiEstimateInput> = {}): NmiEstimateInput {
  return {
    suppressed: false, isCrouching: false, scrolledThisStep: true, scrollLocked: false,
    playerXSpeed: 1, playerState: 0, hitThisStep: undefined, throwingRows: 0,
    fireball: emptyFireball(), airBubbleSlots: 0, enemy: emptyEnemy(),
    slotFiveState: undefined, slotFiveIsFlower: false, slotFivePhase: 0,
    steppedActiveBlock: false, hasActiveBlock: false, steppedShatteredCount: 0,
    wroteBlockTileThisStep: false, hasPendingRemoval: false,
    misc: emptyMisc(), cannon: emptyCannon(),
    timerWroteThisStep: false, colorWroteThisStep: false, parserTask: undefined,
    ...overrides,
  }
}

const params = DEFAULT_NMI_ESTIMATE_PARAMS

describe('computeNmiEstimateBreakdown', () => {
  test('suppressed input zeroes every subsystem', () => {
    const breakdown = computeNmiEstimateBreakdown(baseInput({ suppressed: true }), params)
    assert.equal(breakdown.total, 0)
    assert.equal(breakdown.overran, false)
    assert.equal(breakdown.fireball, 0)
    assert.equal(breakdown.enemy, 0)
  })

  test('fireball: non-fiery short-circuits to the flat cost', () => {
    const fireball = { ...emptyFireball(), nonFiery: true, active: 2, spawned: 1 }
    assert.equal(computeNmiEstimateBreakdown(baseInput({ fireball }), params).fireball, params.fireballNonFiery)
  })

  test('fireball: base + per-iteration counts, hit check priced once per run', () => {
    const fireball: FireballEstimateCounts = {
      ...emptyFireball(), spawned: 1, explosionActive: 1, explosionDone: 1, active: 1, bounced: 1, erased: 1,
      spawnedActive: 1, hit: 1, hitCheckRuns: 1, hitCheckPlatform: 1, hitCheckFlattened: 1,
      hitCheckMasked: 1, hitCheckLeft: 1, hitCheckRight: 1, hitCheckOverlap: 1, hitCheckFallback: 1,
    }
    const expected = params.fireballBase + params.fireballSpawn + params.fireballExplosionActive
      + params.fireballExplosionDone + params.fireballActive + params.fireballBounced + params.fireballErased
      + params.fireballSpawnedExtra + params.fireballHitExtra + params.fireballHitCheckFallback
      + params.fireballHitCheckBase + params.fireballHitCheckPlatform + params.fireballHitCheckFlattened
      + params.fireballHitCheckMasked + params.fireballHitCheckLeft + params.fireballHitCheckRight
      + params.fireballHitCheckOverlap
    assert.equal(computeNmiEstimateBreakdown(baseInput({ fireball }), params).fireball, expected)
  })

  test('fireball: air bubbles are per-slot', () => {
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({ airBubbleSlots: 3 }), params).fireball,
      params.fireballBase + 3 * params.airBubble,
    )
  })

  test('misc: base + per-iteration counts', () => {
    const misc: MiscEstimateCounts = {
      hammerUnpositioned: 1, hammerOffscreen: 1, hammerAirborneHit: 1, hammerAirborne: 1,
      hammerCharging: 1, coinExpired: 1, coin: 2,
    }
    const expected = params.miscBase + params.miscHammerUnpositioned + params.miscHammerOffscreen
      + params.miscHammerAirborneHit + params.miscHammerAirborne + params.miscHammerCharging
      + params.miscCoinExpired + 2 * params.miscCoin
    assert.equal(computeNmiEstimateBreakdown(baseInput({ misc }), params).misc, expected)
  })

  test('cannon: water short-circuits; otherwise base + per-bill counts', () => {
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({ cannon: { ...emptyCannon(), water: true, billLaunched: 3 } }), params).cannon,
      params.cannonWater,
    )
    const cannon: CannonEstimateCounts = { water: false, billLaunched: 1, billUnlaunched: 1, billErased: 1, spawned: 1 }
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({ cannon }), params).cannon,
      params.cannonBase + params.cannonBillLaunched + params.cannonBillUnlaunched
        + params.cannonBillErased + params.cannonSpawn,
    )
  })

  test('enemy: base + per-slot classes, pair counts, and slot-five state classes', () => {
    const enemy = { ...emptyEnemy(), slots: 6, empty: 4, emptySpecial: 1, normalBase: 1, normalPairOdd: 3, scorePopup: 1 }
    const breakdown = computeNmiEstimateBreakdown(baseInput({ enemy, slotFiveState: 10, slotFivePhase: 0 }), params)
    assert.equal(breakdown.enemy, params.enemyBase + 4 * params.enemyEmptySlot + params.enemyEmptySlotSpecial
      + params.enemyNormalBase + 3 * params.enemyNormalPairOdd + params.enemyScorePopup
      + params.slotFiveActiveBase + params.slotFiveActivePhase)
    // Phase add-on only on phase 0.
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({ enemy, slotFiveState: 10, slotFivePhase: 1 }), params).enemy,
      breakdown.enemy - params.slotFiveActivePhase,
    )
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({ slotFiveState: 3 }), params).enemy,
      params.enemyBase + params.slotFiveIdle,
    )
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({ slotFiveState: 0x90, slotFiveIsFlower: true }), params).enemy,
      params.enemyBase + params.slotFiveFlower,
    )
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({ slotFiveState: 0x90 }), params).enemy,
      params.enemyBase + params.slotFiveOther,
    )
  })

  test('enemy: hidden pipe plants are priced at half the visible cost', () => {
    const hidden = computeNmiEstimateBreakdown(
      baseInput({ enemy: { ...emptyEnemy(), pipePlantHiddenOnscreen: 1 } }), params,
    ).enemy
    const visible = computeNmiEstimateBreakdown(
      baseInput({ enemy: { ...emptyEnemy(), pipePlantVisibleOnscreen: 1 } }), params,
    ).enemy
    assert.equal(hidden, params.enemyBase + params.enemyPipePlantHiddenOnscreen)
    assert.equal(visible, params.enemyBase + params.enemyPipePlantVisibleOnscreen)
  })

  test('playerControl: posture base plus per-hit add-on', () => {
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({ isCrouching: true, scrolledThisStep: false, hitThisStep: 'shattered' }), params).playerControl,
      params.playerCrouchNoScroll + params.hitShattered,
    )
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({ scrolledThisStep: false, playerXSpeed: 0, hitThisStep: 'bumped' }), params).playerControl,
      params.playerNoScrollLockedOrStill + params.hitBumped,
    )
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({ playerState: 1 }), params).playerControl,
      params.playerAirborne,
    )
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({ hitThisStep: 'shattered', shatteredWithCoinAbove: true }), params).playerControl,
      params.playerGrounded + params.hitShatteredWithCoin,
    )
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({ hitThisStep: 'shattered', shatteredWithCoinAbove: true, collectedCoins: 2 }), params).playerControl,
      params.playerGrounded + params.hitShatteredWithCoin + 2 * params.coinCollected,
    )
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({ collectedCoins: 1 }), params).playerControl,
      params.playerGrounded + params.coinCollected,
    )
  })

  test('playerGfx, block, timer, parser: base + per-iteration counts', () => {
    const breakdown = computeNmiEstimateBreakdown(baseInput({
      throwingRows: 3, steppedActiveBlock: true, hasActiveBlock: true, steppedShatteredCount: 2,
      wroteBlockTileThisStep: true, timerWroteThisStep: true, colorWroteThisStep: true, parserTask: 7,
    }), params)
    assert.equal(breakdown.playerGfx, params.playerGfxThrowing)
    assert.equal(breakdown.block, params.blockBase + params.blockActive + params.blockActiveHas
      + 2 * params.blockShattered + params.blockWroteTile)
    assert.equal(breakdown.timer, params.timerBase + params.timerWrote + params.colorWrote)
    assert.equal(breakdown.parser, params.parserTask73)
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({ parserTask: 0 }), params).parser, params.parserTask0,
    )
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({ hasPendingRemoval: true }), params).parser,
      params.parserPendingRemoval,
    )
    assert.equal(
      computeNmiEstimateBreakdown(baseInput({}), params).parser, params.parserIdle,
    )
  })

  test('overrun is total >= budget', () => {
    const over = resolveNmiEstimateParams({ budget: 100 })
    assert.equal(computeNmiEstimateBreakdown(baseInput(), over).overran, true)
    const under = resolveNmiEstimateParams({ budget: 99999 })
    assert.equal(computeNmiEstimateBreakdown(baseInput(), under).overran, false)
  })

  test('resolveNmiEstimateParams merges partial overrides over defaults', () => {
    const resolved = resolveNmiEstimateParams({ budget: 20000, enemyBowserJump: 42 })
    assert.equal(resolved.budget, 20000)
    assert.equal(resolved.enemyBowserJump, 42)
    assert.equal(resolved.enemyBase, params.enemyBase)
    assert.equal(resolveNmiEstimateParams().budget, params.budget)
  })

  test('every default param is reachable through the pricing', () => {
    // Guard against a knob being added to the interface but never priced:
    // perturbing each one must move some breakdown field.
    const keys = Object.keys(params) as (keyof NmiEstimateParams)[]
    const probe = baseInput({
      isCrouching: true, scrolledThisStep: false, hitThisStep: 'shattered', throwingRows: 3,
      fireball: {
        ...emptyFireball(), spawned: 1, explosionActive: 1, explosionDone: 1, active: 1, bounced: 1, erased: 1,
        spawnedActive: 1, hit: 1, hitCheckRuns: 1, hitCheckPlatform: 1, hitCheckFlattened: 1,
        hitCheckMasked: 1, hitCheckLeft: 1, hitCheckRight: 1, hitCheckOverlap: 1, hitCheckFallback: 1,
      },
      airBubbleSlots: 3,
      enemy: {
        ...emptyEnemy(), empty: 1, emptySpecial: 1, emptyNoLoad: 1, bowserDisguise: 1, bowserEven: 1,
        bowserOdd: 1, bowserJump: 1, bowserFlame: 1, firebarOffscreen: 1, firebarLong: 1, firebarShort: 1,
        firebarBalls: 1, pipePlant: 1,
        podobooHigh: 1, podobooLow: 1, hammerBro: 1, bulletBillCannon: 1, bulletBill: 1, lakitu: 1,
        spiny: 1, blooberCheep: 1, paratroopaOffscreen: 1, paratroopa: 1, balanceLift: 1,
        smallLiftOnscreen: 1, smallLiftOffscreen: 1, platformOnscreen: 1, platformOffscreen: 1,
        jumpspring: 1, vineSpecial: 1, vine: 1, retainer: 1, noRun: 1, castleFlag: 1,
        ordinaryPowerUp: 1, normalDefeatedOffscreen: 1, normalDefeated: 1, normalSliding: 1,
        normalStunned: 1, normalOffscreenFar: 1, normalOffscreen: 1, normalBase: 1, normalPairOdd: 1,
        normalPairEven: 1, fallback: 1, scorePopup: 1, spawned: 1, spawnedPipePlant: 1,
        pipePlantErased: 1, pipePlantDefeatedVisible: 1, pipePlantDefeatedHidden: 1,
        pipePlantVisibleOnscreen: 1, pipePlantVisibleOffscreen: 1, pipePlantHiddenOnscreen: 1,
        pipePlantHiddenOffscreen: 1, pipePlantEvenExtra: 1, vineShort: 1,
      },
      slotFiveState: 10, slotFivePhase: 0,
      steppedActiveBlock: true, hasActiveBlock: true, steppedShatteredCount: 1,
      wroteBlockTileThisStep: true, hasPendingRemoval: true,
      misc: {
        hammerUnpositioned: 1, hammerOffscreen: 1, hammerAirborneHit: 1, hammerAirborne: 1,
        hammerCharging: 1, coinExpired: 1, coin: 1,
      },
      cannon: { water: false, billLaunched: 1, billUnlaunched: 1, billErased: 1, spawned: 1 },
      timerWroteThisStep: true, colorWroteThisStep: true, parserTask: 7,
    })
    // Posture selects one playerControl base at a time, so probe each.
    const probes = [
      probe,
      { ...probe, isCrouching: false, playerXSpeed: 0 },
      { ...probe, isCrouching: false, scrolledThisStep: true, playerState: 0 },
      { ...probe, isCrouching: false, scrolledThisStep: true, playerState: 1 },
      { ...probe, hitThisStep: 'bumped' },
      { ...probe, shatteredWithCoinAbove: true },
      { ...probe, collectedCoins: 1 },
      { ...probe, throwingRows: 0 },
      { ...probe, hitThisStep: undefined },
      { ...probe, slotFiveState: 3 },
      { ...probe, slotFiveState: 0x90, slotFiveIsFlower: true },
      { ...probe, slotFiveState: 0x90 },
      { ...probe, parserTask: 6 },
      { ...probe, parserTask: 4 },
      { ...probe, parserTask: 0 },
      { ...probe, parserTask: undefined, hasPendingRemoval: false },
      { ...probe, parserTask: undefined, hasPendingRemoval: true },
      { ...probe, fireball: { ...probe.fireball, nonFiery: true } },
      { ...probe, cannon: { ...probe.cannon, water: true } },
    ]
    for (const key of keys) {
      if (key === 'budget') continue
      const moved = probes.some(p => {
        const baseline = computeNmiEstimateBreakdown(p, params)
        const perturbed = computeNmiEstimateBreakdown(p, resolveNmiEstimateParams({ [key]: params[key] + 7 }))
        return perturbed.total !== baseline.total
      })
      assert.ok(moved, `${key} is not priced`)
    }
  })
})
