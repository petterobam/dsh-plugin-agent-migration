/** Shared Host/Client contract for the Agent 迁移管理 official tool. */

export const AGENT_MIGRATION_API_PREFIX = '/api/wind-buddy/agent-migration'

export const AGENT_MIGRATION_ROUTES = {
  health: `${AGENT_MIGRATION_API_PREFIX}/health`,
  scan: `${AGENT_MIGRATION_API_PREFIX}/scan`,
  migrate: `${AGENT_MIGRATION_API_PREFIX}/migrate`,
  repairWorkspaces: `${AGENT_MIGRATION_API_PREFIX}/repair-workspaces`,
} as const

/**
 * Readiness of the Host services the panel depends on.
 *
 * `ready: false` is a normal startup state (Buddy is still mounting its
 * session and workspace services), so the panel polls instead of surfacing a
 * hard failure.
 */
export interface AgentMigrationHealth {
  readonly ready: boolean
  readonly missing: readonly string[]
}

/** Result of the explicit workspace-membership repair action. */
export interface AgentWorkspaceRepairReport {
  readonly workspaceStatePath: string
  readonly scannedSessions: number
  readonly duplicateSessions: number
  readonly repairedSessions: number
  readonly skippedSessions: number
  readonly errors: readonly string[]
  readonly summary: readonly string[]
}

export const AGENT_PROVIDER_IDS = ['codex', 'workbuddy', 'doubao-work', 'dsh-desktop'] as const

export type AgentProviderId = typeof AGENT_PROVIDER_IDS[number]

export type AgentProviderAvailability = 'ready' | 'no-data' | 'not-installed' | 'unavailable'

export type MigratedSessionState = 'new' | 'existing' | 'unavailable'

export interface AgentProjectView {
  readonly projectId: string
  readonly name: string
  readonly roots: readonly string[]
  readonly sessionCount: number
  readonly existingWorkspaces: number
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
  readonly migratable: boolean
  readonly skipReason?: string
}

export interface AgentUnsupportedSessionView {
  readonly threadId: string
  readonly title: string
  readonly reason: string
  readonly cwd?: string
  readonly updatedAtMs?: number
}

export interface AgentProviderScan {
  readonly provider: AgentProviderId
  readonly providerLabel: string
  readonly availability: AgentProviderAvailability
  readonly statusMessage: string
  readonly sourceHome: string
  readonly criterion: string
  readonly description: string
  readonly notice?: string
  readonly projects: readonly AgentProjectView[]
  readonly sessions: readonly AgentSessionView[]
  readonly unsupportedSessions: readonly AgentUnsupportedSessionView[]
  readonly counts: {
    readonly projects: number
    readonly unarchivedSessions: number
    readonly migratableSessions: number
    readonly runningSessions: number
    readonly migratedSessions: number
    readonly pendingSessions: number
    readonly skippedSessions: number
    readonly droppedSessions: number
  }
  readonly droppedSessions: readonly {
    readonly threadId: string
    readonly title: string
    readonly migratedSessionId: string
  }[]
}

export interface AgentMigrationScan {
  readonly generatedAt: string
  readonly targetHome: string
  readonly appHomeVariable: 'DSH_HOME'
  readonly providers: readonly AgentProviderScan[]
}

export interface AgentMigrationRequest {
  readonly provider?: AgentProviderId
  readonly dryRun?: boolean
  readonly threadIds?: readonly string[]
  readonly projectIds?: readonly string[]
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

export type AgentMigrationWorkspaceStatus = 'created' | 'existing' | 'would-create' | 'missing-cwd' | 'failed'

export interface AgentMigrationWorkspaceResult {
  readonly path: string
  readonly title: string
  readonly status: AgentMigrationWorkspaceStatus
  readonly error?: string
}

export type AgentMigrationProjectStatus = 'created' | 'existing' | 'mixed' | 'would-create' | 'missing-cwd' | 'failed'

export interface AgentMigrationProjectResult {
  readonly projectId: string
  readonly title: string
  readonly status: AgentMigrationProjectStatus
  readonly workspaces: readonly AgentMigrationWorkspaceResult[]
  readonly error?: string
}

export interface AgentMigrationReport {
  readonly provider: AgentProviderId
  readonly providerLabel: string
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
  readonly workspaceCounts: {
    readonly created: number
    readonly existing: number
    readonly skipped: number
    readonly failed: number
  }
  readonly projectResults: readonly AgentMigrationProjectResult[]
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
