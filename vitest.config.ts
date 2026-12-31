import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@renderer': resolve('src/renderer/src')
    }
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Target hardware has 4 GB VRAM; run test files sequentially so live
    // Ollama, faster-whisper, and NVENC tests do not contend for GPU memory.
    fileParallelism: false
  }
})
