import {
  materializePlanFromCandidates,
  type MaterializePlanResult,
  type PlanningCandidate
} from './candidatePlanning'
import { validateEditorialBudget, type EditorialBudget } from './editorialBudget'
import { getEditingToolDescriptor } from './editingTools'
import type { CanonicalStoryRole } from './creativeEditPlan'

type MaterializeParams = Parameters<typeof materializePlanFromCandidates>[0]
type Selection = MaterializeParams['selection']
type Picked = Selection['selections'][number]
type Option = { candidate: PlanningCandidate; original?: Picked; rate: number; durationUs: number }
type State = { options: Option[]; durationUs: number; exerciseUs: number; exerciseAssets: string[]; score: number }

// A bounded, deterministic subset search over the *existing* non-overlapping editorial
// catalog. Duration buckets are only for search pruning; final validation uses exact
// microseconds, the authoritative materializer and the unchanged semantic validator.
const BUCKET_US = 100_000
const MAX_STATES = 5_000
const MAX_VALIDATION_ATTEMPTS = 12

function overlaps(a: PlanningCandidate, b: PlanningCandidate): boolean {
  return a.assetId === b.assetId && a.sourceStartUs < b.sourceEndUs && b.sourceStartUs < a.sourceEndUs
}

function objective(state: State, goalUs: number): number {
  return state.score - Math.abs(state.durationUs - goalUs) / 1e6 * 0.6
}

function rankSubsets(options: Option[], budget: EditorialBudget, exerciseMajority: boolean,
  naturalGoalUs: number): State[] {
  const goalUs = budget.goalUs ?? naturalGoalUs
  const allowedAssets = new Set(budget.exerciseAssetIds)
  const key = (s: State) => {
    const duration = Math.floor(s.durationUs / BUCKET_US)
    const exercise = exerciseMajority ? Math.floor(s.exerciseUs / BUCKET_US) : 0
    // Once a diversity minimum is met, the particular IDs no longer affect eligibility.
    const diversity = budget.minExerciseAssets === 0 || s.exerciseAssets.length >= budget.minExerciseAssets
      ? 'met' : JSON.stringify(s.exerciseAssets)
    return `${s.options.length}|${duration}|${exercise}|${diversity}`
  }
  const empty: State = { options: [], durationUs: 0, exerciseUs: 0, exerciseAssets: [], score: 0 }
  let states = new Map([[key(empty), empty]])
  for (const opt of options) {
    const next = new Map(states)
    for (const state of states.values()) {
      if (state.options.length >= budget.maxShots ||
          state.options.some(s => overlaps(s.candidate, opt.candidate))) continue
      const durationUs = state.durationUs + opt.durationUs
      if (budget.maxUs !== null && durationUs > budget.maxUs) continue
      const exercise = Boolean(opt.candidate.isExercise)
      const exerciseAssets = exercise && !opt.candidate.walkAwayOrBlurRisk && allowedAssets.has(opt.candidate.assetId)
        ? [...new Set([...state.exerciseAssets, opt.candidate.assetId])].sort() : state.exerciseAssets
      const newState: State = {
        options: [...state.options, opt],
        durationUs,
        exerciseUs: state.exerciseUs + (exercise ? opt.durationUs : 0),
        exerciseAssets,
        score: state.score + (opt.original ? 2 : -1) + opt.candidate.score * 0.5
          - (opt.candidate.walkAwayOrBlurRisk ? 3 : 0)
      }
      const id = key(newState)
      const prior = next.get(id)
      if (!prior || objective(newState, goalUs) > objective(prior, goalUs)) next.set(id, newState)
    }
    if (next.size <= MAX_STATES) states = next
    else {
      // Keep a bounded set at every shot count, so longer partial selections cannot
      // crowd out shorter ones before the rest of the catalog has been considered.
      const byCount = new Map<number, State[]>()
      for (const state of next.values()) {
        const group = byCount.get(state.options.length) ?? []
        group.push(state)
        byCount.set(state.options.length, group)
      }
      const perCount = Math.max(1, Math.floor(MAX_STATES / byCount.size))
      states = new Map([...byCount.values()].flatMap(group =>
        group.sort((a,b) => objective(b, goalUs) - objective(a, goalUs))
          .slice(0, perCount).map(s => [key(s), s] as const)
      ))
    }
  }
  return [...states.values()].filter(s => s.options.length > 0 &&
    (!exerciseMajority || s.exerciseUs * 2 > s.durationUs) &&
    validateEditorialBudget({
      budget, actualDurationUs: s.durationUs, selectedCandidates: s.options.map(o => o.candidate)
    }).errors.length === 0
  ).sort((a,b) => objective(b, goalUs) - objective(a, goalUs))
}

function orderOptions(options: Option[], selection: Selection, speechFirst: boolean, project: MaterializeParams['project']): Option[] {
  const originalOrder = new Map(selection.selections.map((s,i) => [s.candidateId, i]))
  const assetOrder = new Map(project.assets.map((a,i) => [a.id, i]))
  // Speech and single-source stories retain temporal continuity. Otherwise preserve
  // the AI's relative order and insert supplemental shots before its ending.
  if (speechFirst || new Set(options.map(o => o.candidate.assetId)).size === 1) {
    return [...options].sort((a,b) => (assetOrder.get(a.candidate.assetId) ?? 0) - (assetOrder.get(b.candidate.assetId) ?? 0) ||
      a.candidate.sourceStartUs - b.candidate.sourceStartUs)
  }
  const ordered = options.filter(o => o.original).sort((a,b) =>
    originalOrder.get(a.candidate.candidateId)! - originalOrder.get(b.candidate.candidateId)!)
  const supplemental = options.filter(o => !o.original).sort((a,b) => b.candidate.score - a.candidate.score)
  ordered.splice(Math.max(0, ordered.length - 1), 0, ...supplemental)
  return ordered
}

function rebuildSelection(state: State, params: MaterializeParams, retainAdjacentCrossfades: boolean): Selection {
  const original = params.selection
  const ordered = orderOptions(state.options, original, params.catalog.formatProfile.audioStrategy === 'speech_first', params.project)
  const indices = new Map(ordered.map((o,i) => [o.candidate.candidateId, i]))
  const originalIndices = new Map(original.selections.map((o,i) => [o.candidateId, i]))
  const selections = ordered.map((opt,i): Picked => {
    const role: CanonicalStoryRole = i === 0 ? 'hook' : i === ordered.length - 1 ? 'ending' : 'main'
    const oldIndex = originalIndices.get(opt.candidate.candidateId)
    const previous = ordered[i - 1]
    const sameAdjacency = retainAdjacentCrossfades && previous?.original && opt.original && oldIndex !== undefined &&
      oldIndex > 0 && original.selections[oldIndex - 1]?.candidateId === previous.candidate.candidateId &&
      previous.rate === previous.original.playbackRate && opt.rate === opt.original.playbackRate
    return {
      candidateId: opt.candidate.candidateId, role, playbackRate: opt.rate,
      rationale: opt.original ? 'Retained an AI-selected moment in the validated sequence.' : 'Selected a suitable analyzed moment to complete the validated sequence.',
      // Preserve crossfades only if the original neighboring shots and rates survive.
      // The final materializer checks actual transition duration and adjacency.
      recommendedEffects: opt.original?.recommendedEffects.filter(fx => fx.toolId !== 'transition.fade' || fx.params.kind !== 0 || sameAdjacency) ?? [],
      ...(opt.original?.requestedCapabilities ? { requestedCapabilities: opt.original.requestedCapabilities } : {})
    }
  })
  return {
    ...original, selections,
    openingHook: 'Open with the first retained, analyzed shot.',
    pacingStrategy: 'Sequence follows the validated editorial budget and existing source ranges.',
    rationale: 'AI editorial choices were adjusted to satisfy the validated shot selection and duration.',
    textSuggestions: (original.textSuggestions ?? []).flatMap(text => {
      const id = original.selections[text.selectionIndex]?.candidateId
      const selectionIndex = id ? indices.get(id) : undefined
      return selectionIndex === undefined ? [] : [{ ...text, selectionIndex }]
    })
  }
}

/** Only auto-repair an otherwise schema-valid editorial choice. Invalid effects,
 * unknown IDs, duplicate IDs, missing assets and provenance errors remain hard
 * validation/retry failures. No new ranges or effects are invented. */
export function repairEditorialPlan(params: MaterializeParams & { budget: EditorialBudget }): {
  selection: Selection; materialized: MaterializePlanResult
} | null {
  const { selection, catalog, budget } = params
  if (budget.maxShots < 1 || new Set(selection.selections.map(s => s.candidateId)).size !== selection.selections.length) return null
  const original = new Map(selection.selections.map(s => [s.candidateId, s]))
  for (const sel of selection.selections) {
    const candidate = catalog.byId.get(sel.candidateId)
    const asset = params.project.assets.find(a => a.id === candidate?.assetId)
    if (!candidate || !asset || sel.recommendedEffects.some(fx => {
      const tool = getEditingToolDescriptor(fx.toolId)
      return !tool || !tool.supportedMediaTypes.includes(asset.mediaType) || !tool.paramsSchema.safeParse(fx.params).success
    })) return null
  }
  const clean = catalog.candidates.filter(c => !c.walkAwayOrBlurRisk)
  const pool = clean.length ? clean : catalog.candidates
  const pacing = catalog.formatProfile.preferredPacing
  const exerciseMajority = ['gym_vlog', 'workout_montage'].includes(catalog.formatProfile.id) &&
    catalog.candidates.some(c => c.isExercise)
  let checks = 0
  // Preserve the requested playback rates first. Only fall back to natural speed
  // if needed; never slow footage down artificially to fill the duration.
  for (const normalSpeed of [false, true]) {
    const options = pool.flatMap(candidate => {
      const source = original.get(candidate.candidateId)
      const speech = catalog.formatProfile.audioStrategy === 'speech_first' &&
        (candidate.speechText || candidate.momentKind === 'speech_utterance')
      const rate = normalSpeed || speech ? 1 : source?.playbackRate ?? 1
      const durationUs = Math.round(candidate.durationUs / rate)
      if (durationUs < pacing.minShotUs || durationUs > Math.round(pacing.maxShotUs * 1.35)) return []
      return [{ candidate, original: source, rate, durationUs }]
    })
    const naturalGoalUs = options.filter(o => o.original).reduce((sum,o) => sum + o.durationUs, 0) || pacing.targetShotUs
    const ranked = rankSubsets(options, budget, exerciseMajority, naturalGoalUs)
    for (const state of ranked.slice(0, MAX_VALIDATION_ATTEMPTS / 4)) {
      for (const retainAdjacentCrossfades of [true, false]) {
        if (++checks > MAX_VALIDATION_ATTEMPTS) return null
        const adjusted = rebuildSelection(state, params, retainAdjacentCrossfades)
        const materialized = materializePlanFromCandidates({ ...params, selection: adjusted })
        if (!materialized.ok) continue
        const quality = validateEditorialBudget({
          budget, actualDurationUs: materialized.estimatedOutputDurationUs,
          selectedCandidates: adjusted.selections.map(s => catalog.byId.get(s.candidateId)!)
        })
        if (quality.errors.length) continue
        const crossfadeCount = (p: Selection) => p.selections.reduce((n,s) =>
          n + s.recommendedEffects.filter(fx => fx.toolId === 'transition.fade' && fx.params.kind === 0).length, 0)
        const removedCrossfades = crossfadeCount(selection) - crossfadeCount(adjusted)
        const warning = `Adjusted AI shot selection to meet quality and duration checks (${(materialized.estimatedOutputDurationUs / 1e6).toFixed(1)}s, ${adjusted.selections.length} shots). Original source ranges were preserved.` +
          (removedCrossfades > 0 ? ' Crossfades attached to removed or incompatible shots were omitted.' : '')
        return { selection: adjusted, materialized: { ...materialized, warnings: [...materialized.warnings, warning] } }
      }
    }
  }
  return null
}

/** Keep the AI result unchanged when valid. Only attempt repair for the reported
 * edge-quality or budget failure; other semantic errors still use the model's
 * bounded correction loop. */
export function materializeWithEditorialRepair(params: MaterializeParams & { budget: EditorialBudget }) {
  const initial = materializePlanFromCandidates(params)
  const canRepair = initial.ok
    ? validateEditorialBudget({ budget: params.budget, actualDurationUs: initial.estimatedOutputDurationUs,
        selectedCandidates: params.selection.selections.map(s => params.catalog.byId.get(s.candidateId)!) }).errors.length > 0
    : initial.errors.some(error => /has blur\/walk-away risk/.test(error)) &&
      initial.errors.every(error => /has blur\/walk-away risk|No valid candidate selections remained/.test(error))
  if (canRepair) {
    const repaired = repairEditorialPlan(params)
    if (repaired) return { ...repaired, repaired: true as const }
  }
  return { selection: params.selection, materialized: initial, repaired: false as const }
}
