import { promises as fs } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import {
  AiEditPlanSchema,
  EDIT_PLAN_SCHEMA_VERSION,
  type AiEditPlan,
  type AiEditPlanListEntry
} from '@shared/editPlan'
import { atomicWriteJson, normalizeAbsolutePath } from '../fileUtils'
import { logger } from '../logger'

const MAX_STORED_PLANS = 100

const EditPlansFileSchema = z
  .object({
    schemaVersion: z.literal(EDIT_PLAN_SCHEMA_VERSION),
    plans: z.array(AiEditPlanSchema)
  })
  .strict()

/**
 * Persistent versioned AI Edit Plan store (`userData/ai-edit-plans.json`).
 * Stored strictly separately from canonical `.reelx.json` project files (`schemaVersion: 1`).
 * Never silently overwrites prior plans; maintains history up to MAX_STORED_PLANS.
 */
export class AiEditPlanStore {
  private readonly storePath: string
  private initPromise: Promise<void> | null = null
  private opChain: Promise<void> = Promise.resolve()
  private plans: AiEditPlan[] = []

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
          const content = await fs.readFile(this.storePath, 'utf8')
          const raw: unknown = JSON.parse(content)
          const parsed = EditPlansFileSchema.safeParse(raw)
          if (!parsed.success) {
            logger.warn('ai-edit-plans', 'Persisted edit plans store failed validation; starting empty')
            this.plans = []
            return
          }
          this.plans = parsed.data.plans.slice(0, MAX_STORED_PLANS)
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
            logger.warn('ai-edit-plans', 'Unable to read persisted edit plans store')
          }
          this.plans = []
        }
      })()
    }
    return this.initPromise
  }

  private async persistSnapshot(plans: AiEditPlan[]): Promise<void> {
    await fs.mkdir(path.dirname(this.storePath), { recursive: true })
    await atomicWriteJson(this.storePath, {
      schemaVersion: EDIT_PLAN_SCHEMA_VERSION,
      plans: plans.slice(0, MAX_STORED_PLANS)
    })
  }

  async add(plan: AiEditPlan): Promise<AiEditPlan> {
    return this.runExclusive(async () => {
      await this.ensureLoaded()
      const validated = AiEditPlanSchema.parse(plan)
      const nextPlans = [
        validated,
        ...this.plans.filter((p) => p.planId !== validated.planId)
      ].slice(0, MAX_STORED_PLANS)
      await this.persistSnapshot(nextPlans)
      this.plans = nextPlans
      return validated
    })
  }

  async list(params: {
    projectId: string
    assetId?: string
    currentFingerprint?: string | null
  }): Promise<AiEditPlanListEntry[]> {
    await this.ensureLoaded()
    const filtered = this.plans.filter((p) => {
      if (p.projectId !== params.projectId) return false
      if (params.assetId && p.assetId !== params.assetId) return false
      return true
    })
    return filtered.map((plan) => {
      const isStale =
        Boolean(params.currentFingerprint) &&
        Boolean(params.assetId && plan.assetId === params.assetId) &&
        plan.analysisFingerprint !== params.currentFingerprint
      return {
        plan,
        stale: isStale,
        staleReason: isStale
          ? 'Source media or underlying Media Intelligence analysis changed since this plan was generated.'
          : null
      }
    })
  }

  async getById(planId: string): Promise<AiEditPlan | null> {
    await this.ensureLoaded()
    return this.plans.find((p) => p.planId === planId) ?? null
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
