import { describe, expect, it } from 'vitest'
import {
  ELECTRON_SECURITY_PREFERENCES,
  buildContentSecurityPolicy,
  isTrustedRendererUrl
} from '../src/main/services/security'

describe('Electron security posture', () => {
  it('enforces SRS §8.1 webPreferences defaults', () => {
    expect(ELECTRON_SECURITY_PREFERENCES.contextIsolation).toBe(true)
    expect(ELECTRON_SECURITY_PREFERENCES.nodeIntegration).toBe(false)
    expect(ELECTRON_SECURITY_PREFERENCES.sandbox).toBe(true)
    expect(ELECTRON_SECURITY_PREFERENCES.webSecurity).toBe(true)
    expect(ELECTRON_SECURITY_PREFERENCES.allowRunningInsecureContent).toBe(false)
  })

  it('produces strict production CSP without unsafe-inline scripts or remote origins', () => {
    const csp = buildContentSecurityPolicy({ isDev: false })
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("script-src 'self'")
    expect(csp).toContain("img-src 'self' data: reelx-media:")
    expect(csp).toContain("media-src 'self' reelx-media:")
    expect(csp).not.toContain('http://')
    expect(csp).not.toContain('https://')
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("frame-ancestors 'none'")
  })

  it('allows only the configured dev server origin in development CSP', () => {
    const csp = buildContentSecurityPolicy({
      isDev: true,
      devServerUrl: 'http://localhost:5173'
    })
    expect(csp).toContain('http://localhost:5173')
    expect(csp).toContain('ws://localhost:5173')
    expect(csp).toContain("object-src 'none'")
  })

  it('validates trusted renderer sender URLs', () => {
    expect(
      isTrustedRendererUrl('file:///C:/ReelX/out/renderer/index.html', { isDev: false })
    ).toBe(true)
    expect(isTrustedRendererUrl('https://evil.example.com', { isDev: false })).toBe(false)
    expect(
      isTrustedRendererUrl('http://localhost:5173/index.html', {
        isDev: true,
        devServerUrl: 'http://localhost:5173'
      })
    ).toBe(true)
    expect(
      isTrustedRendererUrl('http://localhost:9999/index.html', {
        isDev: true,
        devServerUrl: 'http://localhost:5173'
      })
    ).toBe(false)
    expect(isTrustedRendererUrl('', { isDev: false })).toBe(false)
  })
})
