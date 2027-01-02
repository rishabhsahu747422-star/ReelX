import type { BrowserWindowConstructorOptions } from 'electron'

/**
 * Single source of truth for Electron security posture (SRS §8.1, NFR-005).
 */
export const ELECTRON_SECURITY_PREFERENCES = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  spellcheck: false
} as const satisfies Pick<
  BrowserWindowConstructorOptions['webPreferences'] & object,
  | 'contextIsolation'
  | 'nodeIntegration'
  | 'sandbox'
  | 'webSecurity'
  | 'allowRunningInsecureContent'
  | 'spellcheck'
>

/**
 * Builds a restrictive Content Security Policy.
 * Production forbids inline scripts and remote origins.
 * Development additionally permits only the configured Vite dev server origin for HMR.
 */
export function buildContentSecurityPolicy(options: {
  isDev: boolean
  devServerUrl?: string
}): string {
  if (options.isDev && options.devServerUrl) {
    let origin = ''
    let wsOrigin = ''
    try {
      const parsed = new URL(options.devServerUrl)
      origin = parsed.origin
      wsOrigin = `${parsed.protocol === 'https:' ? 'wss:' : 'ws:'}//${parsed.host}`
    } catch {
      origin = ''
      wsOrigin = ''
    }

    if (origin) {
      return [
        `default-src 'self' ${origin}`,
        `script-src 'self' 'unsafe-inline' ${origin}`,
        `style-src 'self' 'unsafe-inline' ${origin}`,
        `img-src 'self' data: reelx-media: ${origin}`,
        `media-src 'self' reelx-media:`,
        `font-src 'self' ${origin}`,
        `connect-src 'self' ${origin} ${wsOrigin}`,
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'none'",
        "frame-ancestors 'none'"
      ].join('; ')
    }
  }

  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: reelx-media:",
    "media-src 'self' reelx-media:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'"
  ].join('; ')
}

/**
 * Checks whether a frame URL is allowed to invoke privileged IPC handlers.
 */
export function isTrustedRendererUrl(
  url: string,
  options: { isDev: boolean; devServerUrl?: string; prodEntryUrl?: string }
): boolean {
  if (!url) return false

  if (options.isDev && options.devServerUrl) {
    try {
      const candidate = new URL(url)
      const allowed = new URL(options.devServerUrl)
      if (candidate.origin === allowed.origin) {
        return true
      }
    } catch {
      return false
    }
  }

  if (options.prodEntryUrl) {
    try {
      const candidate = new URL(url)
      const expected = new URL(options.prodEntryUrl)
      return (
        candidate.protocol === 'file:' &&
        expected.protocol === 'file:' &&
        candidate.pathname.toLowerCase() === expected.pathname.toLowerCase()
      )
    } catch {
      return false
    }
  }

  return url.startsWith('file://')
}
