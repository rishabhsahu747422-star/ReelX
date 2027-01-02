import { z } from 'zod'

/**
 * UTF-8 safe Text & Typography Overlay contracts + ASS subtitle compiler (M19.5).
 *
 * Security invariants:
 * - Arbitrary user/AI text is NEVER interpolated into FFmpeg filter strings or shell args.
 * - Export writes a sanitized UTF-8 `.ass` subtitle document to a temp file and passes ONLY
 *   the temp file path to libass (`ass=<escaped>`).
 * - All ASS override braces `{`, `}`, backslashes, and control characters are neutralized.
 */

export const TEXT_OVERLAY_KINDS = ['quote', 'caption', 'title', 'callout'] as const
export type TextOverlayKind = (typeof TEXT_OVERLAY_KINDS)[number]
export const TextOverlayKindSchema = z.enum(TEXT_OVERLAY_KINDS)

export const TEXT_OVERLAY_ALIGNMENTS = ['left', 'center', 'right'] as const
export type TextOverlayAlignment = (typeof TEXT_OVERLAY_ALIGNMENTS)[number]
export const TextOverlayAlignmentSchema = z.enum(TEXT_OVERLAY_ALIGNMENTS)

const SafeFontSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9 _-]+$/, 'Font family may contain only letters, digits, spaces, underscores, and hyphens.')

const HexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a 6-digit hex string (e.g. #FFFFFF).')

export const TextOverlaySchema = z
  .object({
    id: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
    clipId: z.string().trim().min(1).max(128).nullable().optional(),
    startUs: z.number().int().nonnegative(),
    endUs: z.number().int().positive(),
    kind: TextOverlayKindSchema.default('caption'),
    text: z.string().min(1).max(500),
    fontFamily: SafeFontSchema.default('Arial'),
    fontSize: z.number().int().min(12).max(160).default(48),
    colorHex: HexColorSchema.default('#FFFFFF'),
    backgroundHex: HexColorSchema.nullable().default('#000000'),
    backgroundOpacity: z.number().finite().min(0).max(1).default(0.45),
    positionX: z.number().finite().min(0).max(1).default(0.5),
    positionY: z.number().finite().min(0).max(1).default(0.82),
    alignment: TextOverlayAlignmentSchema.default('center'),
    fadeInUs: z.number().int().min(0).max(3_000_000).default(200_000),
    fadeOutUs: z.number().int().min(0).max(3_000_000).default(200_000),
    enabled: z.boolean().default(true)
  })
  .strict()
  .refine((o) => o.endUs > o.startUs, {
    message: 'Text overlay endUs must be greater than startUs.',
    path: ['endUs']
  })

export type TextOverlay = z.infer<typeof TextOverlaySchema>

/**
 * Escapes arbitrary UTF-8 text so it always renders literally in libass (ASS format),
 * preventing override-tag injection or control-character corruption.
 */
export function sanitizeAssText(raw: string): string {
  return raw
    .replace(/\u0000/g, '')
    .replace(/\\/g, '＼') // fullwidth solidus prevents ASS escape injection while rendering visibly
    .replace(/\{/g, '（') // avoid ASS override blocks like {\pos(...)} or {\b1}
    .replace(/\}/g, '）')
    .replace(/\r\n|\r|\n/g, '\\N')
    .trim()
}

function hexToAssColor(hex: string, alpha = 0): string {
  // ASS uses &HAABBGGRR& where AA=00 opaque, AA=FF fully transparent.
  const clean = hex.replace('#', '')
  const r = clean.slice(0, 2).toUpperCase()
  const g = clean.slice(2, 4).toUpperCase()
  const b = clean.slice(4, 6).toUpperCase()
  const aByte = Math.max(0, Math.min(255, Math.round(alpha * 255)))
    .toString(16)
    .toUpperCase()
    .padStart(2, '0')
  return `&H${aByte}${b}${g}${r}`
}

function formatAssTimestamp(timeUs: number): string {
  const safe = Math.max(0, Math.round(timeUs))
  const totalCs = Math.floor(safe / 10_000)
  const cs = totalCs % 100
  const totalSec = Math.floor(totalCs / 100)
  const sec = totalSec % 60
  const totalMin = Math.floor(totalSec / 60)
  const min = totalMin % 60
  const hrs = Math.floor(totalMin / 60)
  return `${hrs}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

function alignmentToAssNum(align: TextOverlayAlignment): number {
  // Row-centered ASS numpad alignment (4=left, 5=center, 6=right) so \pos(x,y) anchors accurately.
  if (align === 'left') return 4
  if (align === 'right') return 6
  return 5
}

/**
 * Compiles validated UTF-8 text overlays into a complete ASS subtitle document matching
 * the exact target export canvas resolution.
 */
export function generateAssSubtitleDocument(
  overlays: readonly TextOverlay[],
  options: { width: number; height: number }
): string {
  const w = Math.max(16, Math.round(options.width))
  const h = Math.max(16, Math.round(options.height))
  const active = overlays.filter((o) => o.enabled && o.endUs > o.startUs && o.text.trim().length > 0)

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${w}`,
    `PlayResY: ${h}`,
    'ScaledBorderAndShadow: yes',
    'WrapStyle: 0',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: ReelXDefault,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,1,0,0,0,100,100,0,0,3,6,0,5,32,32,24,1',
    'Style: ReelXOutline,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,1,0,0,0,100,100,0,0,1,3,1,5,32,32,24,1',
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ]

  const lines: string[] = [...header]
  for (const ov of active) {
    const start = formatAssTimestamp(ov.startUs)
    const end = formatAssTimestamp(ov.endUs)
    const x = Math.round(Math.max(0.02, Math.min(0.98, ov.positionX)) * w)
    const y = Math.round(Math.max(0.04, Math.min(0.96, ov.positionY)) * h)
    const an = alignmentToAssNum(ov.alignment)
    const primary = hexToAssColor(ov.colorHex, 0)
    const bgAlpha = ov.backgroundHex ? 1 - Math.max(0, Math.min(1, ov.backgroundOpacity)) : 1
    const backColor = hexToAssColor(ov.backgroundHex ?? '#000000', bgAlpha)
    const fadeInMs = Math.max(0, Math.min(3000, Math.round(ov.fadeInUs / 1000)))
    const fadeOutMs = Math.max(0, Math.min(3000, Math.round(ov.fadeOutUs / 1000)))
    const fadeTag = fadeInMs > 0 || fadeOutMs > 0 ? `\\fad(${fadeInMs},${fadeOutMs})` : ''
    const borderTag = ov.backgroundHex && ov.backgroundOpacity > 0.02 ? `\\bord6\\3c${backColor}\\4c${backColor}` : '\\bord2\\3c&H00000000'
    const safeFont = resolveSubtitleFont(ov.text, ov.fontFamily)
    const tags = `{\\an${an}\\pos(${x},${y})\\fn${safeFont}\\fs${ov.fontSize}\\c${primary}${borderTag}${fadeTag}}`
    const literalText = sanitizeAssText(ov.text)
    const style = ov.backgroundHex && ov.backgroundOpacity > 0.02 ? 'ReelXDefault' : 'ReelXOutline'
    lines.push(`Dialogue: 0,${start},${end},${style},,0,0,0,,${tags}${literalText}`)
  }

  return lines.join('\n') + '\n'
}

const DEVANAGARI_RE = /[\u0900-\u097F]/

/**
 * Selects a safe font family that renders Devanagari (Hindi) and Latin/Hinglish reliably
 * on Windows without missing glyphs.
 */
export function resolveSubtitleFont(text: string, preferredFont: string): string {
  const safePreferred = preferredFont.replace(/[^a-zA-Z0-9 _-]/g, '').trim() || 'Arial'
  if (DEVANAGARI_RE.test(text)) {
    const devanagariCapable = /^(Nirmala UI|Noto Sans Devanagari|Mangal|Aparajita|Kokila|Utsaah)$/i
    return devanagariCapable.test(safePreferred) ? safePreferred : 'Nirmala UI'
  }
  return safePreferred
}

/**
 * Escapes an absolute local file path strictly for FFmpeg's `ass='<path>'` filter argument.
 */
export function escapeAssFilterPath(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
}

/**
 * Computes active preview overlay opacity `[0, 1]` at a given timeline playhead time.
 */
export function evaluateTextOverlayPreviewOpacity(overlay: TextOverlay, playheadUs: number): number {
  if (!overlay.enabled || playheadUs < overlay.startUs || playheadUs >= overlay.endUs) return 0
  const local = playheadUs - overlay.startUs
  const dur = overlay.endUs - overlay.startUs
  let op = 1
  if (overlay.fadeInUs > 0 && local < overlay.fadeInUs) {
    op = Math.min(op, local / overlay.fadeInUs)
  }
  if (overlay.fadeOutUs > 0 && local > dur - overlay.fadeOutUs) {
    op = Math.min(op, Math.max(0, dur - local) / overlay.fadeOutUs)
  }
  return Math.max(0, Math.min(1, op))
}
