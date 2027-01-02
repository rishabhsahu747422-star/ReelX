import { promises as fs } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import {
  CREATIVE_EDIT_PLAN_SCHEMA_VERSION,
  CreativeEditPlanSchema,
  type CreativeEditPlan,
  type CreativeEditPlanListEntry
} from '@shared/creativeEditPlan'
import { atomicWriteJson, normalizeAbsolutePath } from '../fileUtils'
import { logger } from '../logger'

const MAX_STORED_CREATIVE_PLANS = 100

const CreativePlansFileSchema = z
  .object({
    schemaVersion: z.literal(CREATIVE_EDIT_PLAN_SCHEMA_VERSION),
    plans: z.array(CreativeEditPlanSchema)
  })
  .strict()

/**
 * Separate versioned sidecar store (`userData/creative-edit-plans.json`).
 * Never touches M15 `ai-edit-plans.json` or canonical `.reelx.json` (`schemaVersion: 1`).
 */
export class CreativePlanStore {
  private readonly storePath: string
  private initPromise: Promise<void> | null = null
  private opChain: Promise<void> = Promise.resolve()
  private plans: CreativeEditPlan[] = []

  constructor(storeFilePath: string) {
    this.storePath = normalizeAbsolutePath(storeFilePath)
  }

  private runExclusive<T>(task: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(task, task)
    this.opChain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private ensureLoaded(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = (async () => {
        try {
          const text = await fs.readFile(this.storePath, 'utf8')
          const raw: unknown = JSON.parse(text)
          const parsed = CreativePlansFileSchema.safeParse(raw)
          if (!parsed.success) {
            logger.warn('creative-plans', 'Persisted creative plans store invalid; recovering empty')
            this.plans = []
            return
          }
          this.plans = parsed.data.plans.slice(0, MAX_STORED_CREATIVE_PLANS)
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
            logger.warn('creative-plans', 'Unable to read persisted creative plans store')
          }
          this.plans = []
        }
      })()
    }
    return this.initPromise
  }

  private async persistSnapshot(plans: CreativeEditPlan[]): Promise<void> {
    await fs.mkdir(path.dirname(this.storePath), { recursive: true })
    await atomicWriteJson(this.storePath, {
      schemaVersion: CREATIVE_EDIT_PLAN_SCHEMA_VERSION,
      plans: plans.slice(0, MAX_STORED_CREATIVE_PLANS)
    })
  }

  async add(plan: CreativeEditPlan): Promise<CreativeEditPlan> {
    return this.runExclusive(async () => {
      await this.ensureLoaded()
      const validated = CreativeEditPlanSchema.parse(plan)
      const nextPlans = [
        validated,
        ...this.plans.filter((p) => p.planId !== validated.planId)
      ].slice(0, MAX_STORED_CREATIVE_PLANS)
      await this.persistSnapshot(nextPlans)
      this.plans = nextPlans
      return structuredClone(validated) as CreativeEditPlan
    })
  }

  async list(params: {
    projectId: string
    currentProjectFingerprint?: string | null
  }): Promise<CreativeEditPlanListEntry[]> {
    await this.ensureLoaded()
    return this.plans
      .filter((p) => p.projectId === params.projectId)
      .map((plan) => {
        const stale =
          Boolean(params.currentProjectFingerprint) &&
          plan.projectFingerprint !== params.currentProjectFingerprint
        return {
          plan: structuredClone(plan) as CreativeEditPlan,
          stale,
          staleReason: stale
            ? 'Project footage or underlying Media Intelligence analysis changed since this creative plan was generated.'
            : null
        }
      })
  }

  async getById(planId: string): Promise<CreativeEditPlan | null> {
    await this.ensureLoaded()
    const found = this.plans.find((p) => p.planId === planId)
    return found ? (structuredClone(found) as CreativeEditPlan) : null
  }

  async remove(planId: string): Promise<boolean> {
    return this.runExclusive(async () => {
      await this.ensureLoaded()
      const before = this.plans.length
      const nextPlans = this.plans.filter((p) => p.planId !== planId)
      if (nextPlans.length === before) return false
      await this.persistSnapshot(nextPlans)
      this.plans = nextPlans
      return true
    })
  }
}
