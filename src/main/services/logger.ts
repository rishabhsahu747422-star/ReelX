type LogLevel = 'info' | 'warn' | 'error'

interface LogEntry {
  timestamp: string
  level: LogLevel
  scope: string
  message: string
  meta?: Record<string, unknown>
}

/**
 * Lightweight structured logger for main-process diagnostics (NFR-012).
 * Never log raw media content or sensitive user files.
 */
function writeLog(
  level: LogLevel,
  scope: string,
  message: string,
  meta?: Record<string, unknown>
): void {
  const entry: LogEntry = {
    timestamp: new Date().toISOString(),
    level,
    scope,
    message,
    ...(meta ? { meta } : {})
  }

  const line = `[${entry.timestamp}] [${entry.level.toUpperCase()}] [${entry.scope}] ${entry.message}`
  if (level === 'error') {
    console.error(line, meta ?? '')
  } else if (level === 'warn') {
    console.warn(line, meta ?? '')
  } else {
    console.info(line, meta ?? '')
  }
}

export const logger = {
  info: (scope: string, message: string, meta?: Record<string, unknown>): void =>
    writeLog('info', scope, message, meta),
  warn: (scope: string, message: string, meta?: Record<string, unknown>): void =>
    writeLog('warn', scope, message, meta),
  error: (scope: string, message: string, meta?: Record<string, unknown>): void =>
    writeLog('error', scope, message, meta)
}
