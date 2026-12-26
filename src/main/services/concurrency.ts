/**
 * Runs an async worker over items with bounded concurrency, preserving output order.
 */
export async function mapWithConcurrency<TInput, TOutput>(
  items: readonly TInput[],
  concurrency: number,
  worker: (item: TInput, index: number) => Promise<TOutput>
): Promise<TOutput[]> {
  if (items.length === 0) return []
  const limit = Math.max(1, Math.min(Math.floor(concurrency), items.length))
  const results = new Array<TOutput>(items.length)
  let nextIndex = 0

  async function runLoop(): Promise<void> {
    while (true) {
      const current = nextIndex
      if (current >= items.length) return
      nextIndex += 1
      const item = items[current]
      if (item !== undefined) {
        results[current] = await worker(item, current)
      }
    }
  }

  const workers = Array.from({ length: limit }, () => runLoop())
  await Promise.all(workers)
  return results
}

/**
 * Simple FIFO async concurrency limiter for long-running background jobs (e.g., FFmpeg thumbnails).
 */
export function createConcurrencyLimiter(maxConcurrent: number) {
  const limit = Math.max(1, Math.floor(maxConcurrent))
  let active = 0
  const queue: Array<() => void> = []

  const release = (): void => {
    active -= 1
    const next = queue.shift()
    if (next) next()
  }

  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active >= limit) {
      await new Promise<void>((resolve) => {
        queue.push(resolve)
      })
    }
    active += 1
    try {
      return await task()
    } finally {
      release()
    }
  }
}
