import { useEffect, useState } from 'react'
import { bridge } from './bridge'

const MAX_CACHE_ENTRIES = 180

const dataUrlCache = new Map<string, string | null>()
const inFlight = new Map<string, Promise<string | null>>()

function makeKey(filePath: string, timestampUs: number, maxWidth: number): string {
  const bucketMs = Math.max(0, Math.round(timestampUs / 1000))
  return `${filePath}|${bucketMs}|${maxWidth}`
}

function setBounded(key: string, value: string | null): void {
  if (dataUrlCache.has(key)) {
    dataUrlCache.delete(key)
  } else if (dataUrlCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = dataUrlCache.keys().next().value
    if (oldest !== undefined) dataUrlCache.delete(oldest)
  }
  dataUrlCache.set(key, value)
}

export async function requestFrameThumbnail(params: {
  assetId: string
  filePath: string
  timestampUs: number
  maxWidth?: number
}): Promise<string | null> {
  const maxWidth = params.maxWidth ?? 240
  const key = makeKey(params.filePath, params.timestampUs, maxWidth)

  if (dataUrlCache.has(key)) {
    return dataUrlCache.get(key) ?? null
  }

  const pending = inFlight.get(key)
  if (pending) return pending

  const promise = bridge.media
    .getFrameThumbnail({
      assetId: params.assetId,
      filePath: params.filePath,
      timestampUs: Math.max(0, Math.round(params.timestampUs)),
      maxWidth
    })
    .then((res) => {
      const url = res.ok && res.data.status === 'ready' ? res.data.dataUrl : null
      setBounded(key, url)
      return url
    })
    .catch(() => {
      setBounded(key, null)
      return null
    })
    .finally(() => {
      inFlight.delete(key)
    })

  inFlight.set(key, promise)
  return promise
}

/**
 * React hook returning a real cached FFmpeg-extracted JPEG data URL for a video frame.
 * Never fabricates fake/placeholder imagery — returns `null` until/unless extraction succeeds.
 */
export function useVideoFrameThumbnail(params: {
  assetId: string | undefined
  filePath: string | undefined
  timestampUs: number
  maxWidth?: number
  enabled?: boolean
}): string | null {
  const enabled = params.enabled ?? true
  const maxWidth = params.maxWidth ?? 240
  const key =
    enabled && params.filePath ? makeKey(params.filePath, params.timestampUs, maxWidth) : null

  const [url, setUrl] = useState<string | null>(() =>
    key && dataUrlCache.has(key) ? (dataUrlCache.get(key) ?? null) : null
  )

  useEffect(() => {
    if (!enabled || !params.assetId || !params.filePath || !key) {
      setUrl(null)
      return
    }
    if (dataUrlCache.has(key)) {
      setUrl(dataUrlCache.get(key) ?? null)
      return
    }
    let cancelled = false
    void requestFrameThumbnail({
      assetId: params.assetId,
      filePath: params.filePath,
      timestampUs: params.timestampUs,
      maxWidth
    }).then((result) => {
      if (!cancelled) setUrl(result)
    })
    return () => {
      cancelled = true
    }
  }, [enabled, params.assetId, params.filePath, params.timestampUs, maxWidth, key])

  return url
}
