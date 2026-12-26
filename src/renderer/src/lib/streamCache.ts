import { bridge } from './bridge'

interface CachedStream {
  token: string
  url: string
}

/**
 * Manages token-gated preview stream URLs for timeline playback.
 * Reuses tokens for the same source path to avoid unnecessary IPC churn when
 * scrubbing or transitioning between clips sharing an asset.
 */
export class PreviewStreamCache {
  private readonly cache = new Map<string, CachedStream>()
  private readonly pending = new Map<string, Promise<CachedStream | { error: string }>>()

  async acquire(filePath: string): Promise<CachedStream | { error: string }> {
    const existing = this.cache.get(filePath)
    if (existing) {
      return existing
    }

    const inFlight = this.pending.get(filePath)
    if (inFlight) {
      return inFlight
    }

    const task = bridge.media
      .createPreviewStream({ filePath })
      .then((res) => {
        if (!res.ok) {
          return { error: res.error.message }
        }
        const entry: CachedStream = { token: res.data.token, url: res.data.url }
        this.cache.set(filePath, entry)
        return entry
      })
      .catch((error) => ({
        error: error instanceof Error ? error.message : 'Unable to open media stream.'
      }))
      .finally(() => {
        this.pending.delete(filePath)
      })

    this.pending.set(filePath, task)
    return task
  }

  getCached(filePath: string): CachedStream | null {
    return this.cache.get(filePath) ?? null
  }

  releasePath(filePath: string): void {
    const entry = this.cache.get(filePath)
    if (!entry) return
    this.cache.delete(filePath)
    void bridge.media.releasePreviewStream({ token: entry.token }).catch(() => undefined)
  }

  releaseAll(): void {
    const tokens = Array.from(this.cache.values()).map((item) => item.token)
    this.cache.clear()
    for (const token of tokens) {
      void bridge.media.releasePreviewStream({ token }).catch(() => undefined)
    }
  }
}
