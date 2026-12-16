/** Shared Host/Client contract for the 三方 Agent 管理 official tool. */

export const AGENT_MIGRATION_API_PREFIX = '/api/wind-buddy/agent-migration'

export const AGENT_MIGRATION_ROUTES = {
  scan: `${AGENT_MIGRATION_API_PREFIX}/scan`,
  migrate: `${AGENT_MIGRATION_API_PREFIX}/migrate`,
} as const

export type AgentProviderId = 'codex'

export type MigratedSessionState = 'new' | 'existing' | 'empty-source' | 'unavailable'

export interface AgentProjectView {
  readonly projectId: string
  readonly name: string
  readonly roots: readonly string[]
}

export interface AgentSessionView {
  readonly threadId: string
  readonly migrationSessionId: string
  readonly title: string
  readonly cwd: string
  readonly projectId?: string
  readonly projectName: string
  readonly createdAtMs: number
  readonly updatedAtMs: number
  readonly model?: string
  readonly modelProvider?: string
  readonly running: boolean
  readonly runningTurns: number
  readonly migrated: MigratedSessionState
}

export interface AgentMigrationScan {
  readonly provider: AgentProviderId
  readonly providerLabel: string
  readonly generatedAt: string
  readonly sourceHome: string
  readonly appHomeVariable: 'DSH_HOME'
  readonly criterion: string
  readonly projects: readonly AgentProjectView[]
  readonly sessions: readonly AgentSessionView[]
  readonly counts: {
    readonly projects: number
    readonly unarchivedSessions: number
    readonly runningSessions: number
    readonly migratedSessions: number
    readonly pendingSessions: number
    readonly droppedSessions: number
  }
  readonly droppedSessions: readonly {
    readonly threadId: string
    readonly title: string
    readonly migratedSessionId: string
  }[]
}

export interface AgentMigrationRequest {
  readonly dryRun?: boolean
  readonly threadIds?: readonly string[]
}

export type AgentMigrationResultStatus =
  | 'created'
  | 'updated'
  | 'unchanged'
  | 'would-create'
  | 'would-update'
  | 'empty-source'
  | 'missing-cwd'
  | 'live-session'
  | 'invalid'
  | 'failed'

export interface AgentMigrationSessionResult {
  readonly threadId: string
  readonly migrationSessionId: string
  readonly title: string
  readonly status: AgentMigrationResultStatus
  readonly events?: number
  readonly workspacePath?: string
  readonly error?: string
}

export interface AgentMigrationReport {
  readonly provider: AgentProviderId
  readonly dryRun: boolean
  readonly startedAt: string
  readonly finishedAt: string
  readonly counts: {
    readonly created: number
    readonly updated: number
    readonly unchanged: number
    readonly skipped: number
    readonly failed: number
  }
  readonly results: readonly AgentMigrationSessionResult[]
  readonly stillRunning: readonly {
    readonly threadId: string
    readonly title: string
  }[]
  readonly droppedSessions: readonly {
    readonly threadId: string
    readonly title: string
    readonly migratedSessionId: string
  }[]
  readonly summary: readonly string[]
  readonly restartRequired: boolean
}

export interface AgentMigrationApiError {
  readonly code: string
  readonly message: string
}

export type AgentMigrationApiResponse<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: AgentMigrationApiError }
