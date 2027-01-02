/** Bounded, deterministic editorial budget shared by Auto and Guided planning.
 * It estimates capacity at normal playback speed; never stretches footage or
 * makes up timestamps merely to satisfy a requested duration. */
export const MAX_EDIT_SELECTIONS = 24
export const MAX_EDIT_CANDIDATES = 36

export interface BudgetCandidate {
  candidateId: string
  assetId: string
  durationUs: number
  score: number
  isExercise?: boolean
  walkAwayOrBlurRisk?: boolean
}

export interface EditorialBudget {
  requestedUs: number | null
  goalUs: number | null
  minUs: number | null
  maxUs: number | null
  capacityUs: number
  minShots: number
  maxShots: number
  exerciseAssetIds: string[]
  minExerciseAssets: number
}

export function buildEditorialBudget(params: {
  candidates: readonly BudgetCandidate[]
  requestedUs?: number | null
  formatId: string
  targetShotUs: number
  preferredAssetIds?: readonly string[]
}): EditorialBudget {
  const requestedUs = params.requestedUs && Number.isFinite(params.requestedUs) && params.requestedUs > 0
    ? Math.round(params.requestedUs)
    : null
  const clean = params.candidates.filter((c) => !c.walkAwayOrBlurRisk)
  const pool = clean.length ? clean : params.candidates
  const maxShots = Math.min(MAX_EDIT_SELECTIONS, pool.length)
  const rankedDurations = pool.map((c) => c.durationUs).sort((a, b) => b - a).slice(0, maxShots)
  const capacityUs = rankedDurations.reduce((sum, duration) => sum + duration, 0)

  // Auto uses a meaningful short edit when the footage supports it; a sparse
  // catalog remains eligible for a shorter edit instead of forcing repetition.
  const autoGoal = ['gym_vlog', 'fitness_educational', 'speech_story'].includes(params.formatId)
    ? 30_000_000 : 15_000_000
  const goalUs = requestedUs !== null
    ? Math.min(requestedUs, capacityUs)
    : clean.length >= 5 && capacityUs >= 8_000_000
      ? Math.min(autoGoal, capacityUs)
      : null
  const toleranceUs = goalUs === null ? 0 : Math.max(1_000_000, Math.round(goalUs * (requestedUs ? 0.12 : 0.20)))
  const minUs = goalUs === null ? null : Math.max(1, goalUs - toleranceUs)
  const maxUs = goalUs === null ? null : goalUs + toleranceUs
  // A short attainable target may support a single clean source moment only.
  // Do not force two shots when even the two shortest candidates exceed the ceiling.
  const shortest = pool.map(c => c.durationUs).sort((a,b) => a - b)
  const twoFit = maxUs === null || (shortest.length >= 2 && shortest[0]! + shortest[1]! <= maxUs)
  let minShots = Math.min(twoFit ? 2 : 1, maxShots)
  if (minUs !== null) {
    let total = 0
    let count = 0
    for (const duration of rankedDurations) {
      total += duration
      count += 1
      if (total >= minUs) break
    }
    minShots = Math.min(maxShots, Math.max(minShots, count))
  }
  const desiredShots = goalUs === null ? 8 : Math.ceil(goalUs / Math.max(1, params.targetShotUs)) + 3
  const boundedMax = Math.max(minShots, Math.min(maxShots, desiredShots))

  // Favor meaningful variety, not arbitrary asset inclusion. Only competitive
  // clean exercise candidates count, and respect narrow guided directions.
  const exercises = clean.filter((c) => c.isExercise)
  const bestScore = Math.max(0, ...exercises.map((c) => c.score))
  const competitive = exercises.filter((c) => c.score >= Math.max(0.35, bestScore - 0.25))
  const preferred = new Set(params.preferredAssetIds ?? [])
  const directionExercises = preferred.size ? competitive.filter((c) => preferred.has(c.assetId)) : competitive
  const exerciseAssetIds = Array.from(new Set(directionExercises.map((c) => c.assetId)))
  const minExerciseAssets =
    (params.formatId === 'gym_vlog' || params.formatId === 'workout_montage') &&
    goalUs !== null && goalUs >= 8_000_000 && exerciseAssetIds.length >= 3
      ? Math.min(3, boundedMax)
      : 0
  return { requestedUs, goalUs, minUs, maxUs, capacityUs, minShots, maxShots: boundedMax, exerciseAssetIds, minExerciseAssets }
}

export function describeEditorialBudget(budget: EditorialBudget): string {
  const seconds = (us: number) => (us / 1e6).toFixed(1)
  const duration = budget.goalUs === null ? 'Choose a useful natural length for the available footage.' :
    `Aim for ${seconds(budget.goalUs)}s finished duration (acceptable ${seconds(budget.minUs!)}–${seconds(budget.maxUs!)}s), AFTER playback rates and crossfade overlaps.`
  const capacity = budget.requestedUs !== null && budget.requestedUs > budget.capacityUs
    ? ' The requested duration exceeds the clean catalog at normal speed; aim for the attainable duration instead, without repeating or artificially slowing footage.' : ''
  const diversity = budget.minExerciseAssets > 0
    ? ` Include clean exercise shots from at least ${budget.minExerciseAssets} distinct assets among [${budget.exerciseAssetIds.join(', ')}].` : ''
  return `${duration}${capacity}${diversity} Select ${budget.minShots}–${budget.maxShots} distinct candidates.`
}

export function validateEditorialBudget(params: {
  budget: EditorialBudget
  actualDurationUs: number
  selectedCandidates: readonly BudgetCandidate[]
}): { errors: string[]; warnings: string[] } {
  const { budget, actualDurationUs, selectedCandidates } = params
  const errors: string[] = []
  const warnings: string[] = []
  const seconds = (us: number) => (us / 1e6).toFixed(1)
  if (selectedCandidates.length < budget.minShots || selectedCandidates.length > budget.maxShots) {
    errors.push(`Selected ${selectedCandidates.length} shots; choose ${budget.minShots}–${budget.maxShots} distinct candidates.`)
  }
  if (budget.minUs !== null && budget.maxUs !== null &&
      (actualDurationUs < budget.minUs || actualDurationUs > budget.maxUs)) {
    errors.push(`Finished duration ${seconds(actualDurationUs)}s is outside the attainable ${seconds(budget.minUs)}–${seconds(budget.maxUs)}s range. Adjust candidate selection and transitions; do not repeat footage.`)
  }
  if (budget.minExerciseAssets > 0) {
    const included = new Set(selectedCandidates.filter((c) => c.isExercise && !c.walkAwayOrBlurRisk &&
      budget.exerciseAssetIds.includes(c.assetId)).map((c) => c.assetId))
    if (included.size < budget.minExerciseAssets) {
      errors.push(`Edit uses only ${included.size} distinct competitive exercise assets; select at least ${budget.minExerciseAssets} of [${budget.exerciseAssetIds.join(', ')}].`)
    }
  }
  if (budget.requestedUs !== null && Math.abs(actualDurationUs - budget.requestedUs) > Math.max(1_000_000, budget.requestedUs * 0.12)) {
    warnings.push(`Requested ${seconds(budget.requestedUs)}s; generated ${seconds(actualDurationUs)}s. The current candidate catalog supports about ${seconds(budget.capacityUs)}s at normal speed. Add suitable footage or choose a shorter target.`)
  }
  return { errors, warnings }
}
