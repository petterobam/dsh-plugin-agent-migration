/** Same-origin API helpers for the official tool panel. */

import {
  AGENT_MIGRATION_ROUTES,
  type AgentMigrationApiResponse,
  type AgentMigrationHealth,
  type AgentMigrationReport,
  type AgentMigrationRequest,
  type AgentMigrationScan,
  type AgentWorkspaceRepairReport,
} from '../contracts.ts'

/**
 * Raised while Buddy is still mounting the Host services the migrator needs.
 *
 * This is a retryable startup state, not a user error: the panel keeps polling
 * instead of showing a raw `HTTP 404` from an unregistered route.
 */
export class AgentMigrationServiceUnavailableError extends Error {
  readonly retryable = true

  constructor(readonly status: number, message = '迁移服务正在启动，请稍候…') {
    super(message)
    this.name = 'AgentMigrationServiceUnavailableError'
  }
}

export function resolveAgentMigrationApiUrl(path: string): string {
  const baseUri = (globalThis as { document?: { baseURI?: string } }).document?.baseURI
  if (baseUri === undefined) return path
  try {
    return new URL(path, baseUri).href
  } catch {
    return path
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(resolveAgentMigrationApiUrl(path), {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
  })
  const raw = await response.text()
  let payload: AgentMigrationApiResponse<T> | undefined
  try {
    payload = raw === '' ? undefined : JSON.parse(raw) as AgentMigrationApiResponse<T>
  } catch {
    payload = undefined
  }
  if (payload === undefined) {
    // A route that is not registered yet answers with the web server's HTML
    // 404; a Host that is still mounting answers 503 from the migrator.
    if (response.status === 404 || response.status === 503) {
      throw new AgentMigrationServiceUnavailableError(response.status)
    }
    throw new Error(`服务端返回非 JSON 响应（HTTP ${response.status}）`)
  }
  if (!response.ok || !payload.ok) {
    if (response.status === 503 || (!payload.ok && payload.error.code === 'service-unavailable')) {
      throw new AgentMigrationServiceUnavailableError(
        response.status,
        payload.ok ? undefined : payload.error.message,
      )
    }
    throw new Error(payload.ok ? `请求失败（HTTP ${response.status}）` : payload.error.message)
  }
  return payload.data
}

export function fetchAgentMigrationHealth(): Promise<AgentMigrationHealth> {
  return request<AgentMigrationHealth>(AGENT_MIGRATION_ROUTES.health)
}

export function scanAgentSources(): Promise<AgentMigrationScan> {
  return request<AgentMigrationScan>(AGENT_MIGRATION_ROUTES.scan)
}

export function migrateAgentSessions(input: AgentMigrationRequest): Promise<AgentMigrationReport> {
  return request<AgentMigrationReport>(AGENT_MIGRATION_ROUTES.migrate, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export function repairWorkspaceMemberships(): Promise<AgentWorkspaceRepairReport> {
  return request<AgentWorkspaceRepairReport>(AGENT_MIGRATION_ROUTES.repairWorkspaces, { method: 'POST' })
}
