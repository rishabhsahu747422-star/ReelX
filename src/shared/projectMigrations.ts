import { PROJECT_SCHEMA_VERSION, ProjectSchema, type Project } from './project'

export type ProjectMigrationFn = (doc: Record<string, unknown>) => Record<string, unknown>

export type ProjectMigrationResult =
  | { ok: true; project: Project; migratedFromVersion: number | null }
  | {
      ok: false
      code: 'INVALID_PROJECT' | 'UNSUPPORTED_SCHEMA_VERSION'
      message: string
    }

/**
 * Registry of sequential schema migrations keyed by source `schemaVersion`.
 * When `PROJECT_SCHEMA_VERSION` advances from N to N+1, add entry `N: (doc) => ...`.
 */
export const DEFAULT_PROJECT_MIGRATIONS: Readonly<Record<number, ProjectMigrationFn>> = {}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validates and migrates a raw parsed project JSON value to `PROJECT_SCHEMA_VERSION`.
 * Unknown future versions are explicitly rejected rather than partially loaded (SRS §7.6).
 */
export function migrateAndValidateProject(
  raw: unknown,
  options?: {
    targetVersion?: number
    migrations?: Readonly<Record<number, ProjectMigrationFn>>
  }
): ProjectMigrationResult {
  const targetVersion = options?.targetVersion ?? PROJECT_SCHEMA_VERSION
  const migrations = options?.migrations ?? DEFAULT_PROJECT_MIGRATIONS

  if (!isPlainObject(raw)) {
    return {
      ok: false,
      code: 'INVALID_PROJECT',
      message: 'Project file must contain a JSON object.'
    }
  }

  const rawVersion = raw['schemaVersion']
  if (typeof rawVersion !== 'number' || !Number.isInteger(rawVersion) || rawVersion < 1) {
    return {
      ok: false,
      code: 'INVALID_PROJECT',
      message: 'Project file is missing a valid integer schemaVersion.'
    }
  }

  if (rawVersion > targetVersion) {
    return {
      ok: false,
      code: 'UNSUPPORTED_SCHEMA_VERSION',
      message: `Project schema version ${rawVersion} is newer than this version of ReelX supports (v${targetVersion}). Update ReelX before opening this project.`
    }
  }

  let currentDoc: Record<string, unknown> = { ...raw }
  let currentVersion = rawVersion
  const migratedFromVersion = rawVersion < targetVersion ? rawVersion : null

  while (currentVersion < targetVersion) {
    const migrate = migrations[currentVersion]
    if (!migrate) {
      return {
        ok: false,
        code: 'UNSUPPORTED_SCHEMA_VERSION',
        message: `No migration path is available from project schema version ${currentVersion} to version ${targetVersion}.`
      }
    }

    try {
      currentDoc = migrate(currentDoc)
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Unknown migration error.'
      return {
        ok: false,
        code: 'INVALID_PROJECT',
        message: `Failed to migrate project from schema version ${currentVersion}: ${detail}`
      }
    }

    const nextVersion = currentDoc['schemaVersion']
    if (typeof nextVersion !== 'number' || !Number.isInteger(nextVersion) || nextVersion <= currentVersion) {
      return {
        ok: false,
        code: 'INVALID_PROJECT',
        message: `Migration from schema version ${currentVersion} did not produce a valid newer schemaVersion.`
      }
    }
    currentVersion = nextVersion
  }

  const parsed = ProjectSchema.safeParse(currentDoc)
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]
    const issueLocation = firstIssue && firstIssue.path.length > 0 ? ` (${firstIssue.path.join('.')})` : ''
    const detail = firstIssue ? `${firstIssue.message}${issueLocation}` : 'Schema mismatch.'
    return {
      ok: false,
      code: 'INVALID_PROJECT',
      message: `Project document failed validation: ${detail}`
    }
  }

  return {
    ok: true,
    project: parsed.data,
    migratedFromVersion
  }
}
