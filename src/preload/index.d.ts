import type { ReelXPreloadApi } from '../shared/ipc'

declare global {
  interface Window {
    readonly reelx: ReelXPreloadApi
  }
}

export {}
