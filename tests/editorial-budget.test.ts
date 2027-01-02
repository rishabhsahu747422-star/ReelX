import { describe, expect, it } from 'vitest'
import {
  buildEditorialBudget, describeEditorialBudget, validateEditorialBudget,
  MAX_EDIT_SELECTIONS, type BudgetCandidate
} from '@shared/editorialBudget'

const candidates = (count: number, durationUs = 2_000_000): BudgetCandidate[] =>
  Array.from({ length: count }, (_, i) => ({
    candidateId: `C${i + 1}`, assetId: `exercise-${i % 5}`,
    durationUs, score: 0.92, isExercise: true
  }))

describe('Actual editorial duration and diversity budgets', () => {
  it('does not allow a 2-second plan to pass as a feasible 15-second edit', () => {
    const pool = candidates(10)
    const budget = buildEditorialBudget({ candidates: pool, requestedUs: 15_000_000, formatId: 'workout_montage', targetShotUs: 1_400_000 })
    expect(budget.goalUs).toBe(15_000_000)
    expect(budget.maxShots).toBeGreaterThan(5)
    expect(validateEditorialBudget({ budget, actualDurationUs: 2_000_000, selectedCandidates: pool.slice(0, 1) }).errors).not.toHaveLength(0)
    expect(validateEditorialBudget({ budget, actualDurationUs: 15_000_000, selectedCandidates: pool.slice(0, 8) }).errors).toEqual([])
  })

  it('targets a longer Auto edit when enough clean footage exists', () => {
    const pool = candidates(10)
    const budget = buildEditorialBudget({ candidates: pool, formatId: 'workout_montage', targetShotUs: 1_400_000 })
    expect(budget.goalUs).toBe(15_000_000)
    expect(budget.minShots).toBeGreaterThan(5)
    expect(describeEditorialBudget(budget)).toContain('crossfade overlaps')
  })

  it('reports an unattainable requested length rather than fabricating footage', () => {
    const pool = candidates(3)
    const budget = buildEditorialBudget({ candidates: pool, requestedUs: 30_000_000, formatId: 'gym_vlog', targetShotUs: 4_500_000 })
    expect(budget.capacityUs).toBe(6_000_000)
    const validation = validateEditorialBudget({ budget, actualDurationUs: 6_000_000, selectedCandidates: pool })
    expect(validation.errors).toEqual([])
    expect(validation.warnings.join(' ')).toContain('Requested 30.0s; generated 6.0s')
  })

  it('allows 60-second requests to choose more than 12 shots without unbounded model output', () => {
    const pool = candidates(36, 3_000_000)
    const budget = buildEditorialBudget({ candidates: pool, requestedUs: 60_000_000, formatId: 'workout_montage', targetShotUs: 1_400_000 })
    expect(budget.maxShots).toBe(MAX_EDIT_SELECTIONS)
    expect(budget.minShots).toBeGreaterThan(12)
    expect(validateEditorialBudget({ budget, actualDurationUs: 60_000_000, selectedCandidates: pool.slice(0, 20) }).errors).toEqual([])
  })

  it('requires diversity only among competitive clean exercise assets', () => {
    const pool = candidates(15)
    const budget = buildEditorialBudget({ candidates: pool, requestedUs: 15_000_000, formatId: 'workout_montage', targetShotUs: 1_400_000 })
    const repeated = pool.map(c => ({ ...c, assetId: 'exercise-0' })).slice(0, 8)
    expect(validateEditorialBudget({ budget, actualDurationUs: 15_000_000, selectedCandidates: repeated }).errors.join(' ')).toContain('distinct competitive exercise assets')
    const narrow = buildEditorialBudget({ candidates: pool, requestedUs: 15_000_000, formatId: 'workout_montage', targetShotUs: 1_400_000, preferredAssetIds: ['exercise-0'] })
    expect(narrow.minExerciseAssets).toBe(0)
  })

  it('does not require a risky second endpoint when only one clean candidate exists', () => {
    const pool = candidates(3).map((c,i)=>({...c,walkAwayOrBlurRisk:i!==0}))
    const budget = buildEditorialBudget({ candidates:pool, requestedUs:15_000_000, formatId:'custom', targetShotUs:3_000_000 })
    expect(budget.minShots).toBe(1)
    expect(budget.maxShots).toBe(1)
    expect(validateEditorialBudget({budget, actualDurationUs:pool[0]!.durationUs, selectedCandidates:pool.slice(0,1)}).errors).toEqual([])
  })

  it('allows one shot when adding even the shortest second shot exceeds the duration ceiling', () => {
    const pool = candidates(6, 13_000_000)
    const budget = buildEditorialBudget({ candidates:pool, formatId:'custom', targetShotUs:3_000_000 })
    expect(budget.minShots).toBe(1)
    expect(validateEditorialBudget({budget,actualDurationUs:13_000_000,selectedCandidates:pool.slice(0,1)}).errors).toEqual([])
  })

  it('handles an isolated candidate without asking the model for nonexistent shots', () => {
    const pool = candidates(1)
    const budget = buildEditorialBudget({ candidates: pool, formatId: 'custom', targetShotUs: 3_000_000 })
    expect(budget.minShots).toBe(1)
    expect(budget.maxShots).toBe(1)
    expect(validateEditorialBudget({ budget, actualDurationUs: 2_000_000, selectedCandidates: pool }).errors).toEqual([])
  })
})
