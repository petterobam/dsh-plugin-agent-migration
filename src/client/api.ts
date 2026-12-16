/** Same-origin API helpers for the official tool panel. */

import {
  AGENT_MIGRATION_ROUTES,
  type AgentMigrationApiResponse,
  type AgentMigrationReport,
  type AgentMigrationRequest,
  type AgentMigrationScan,
} from '../contracts.ts'

function pageBaseHref(): string | undefined {
  if (typeof document === 'undefined') return undefined
  try {
    const url = new URL(document.baseURI)
    if (!url.pathname.endsWith('/')) url.pathname += '/'
    return url.href
  } catch {
    return undefined
  }
}

export function resolveAgentMigrationApiUrl(path: string): string {
  const base = pageBaseHref()
  if (base === undefined) return path
  try {
    return new URL(path.replace(/^\/+/u, ''), base).href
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
  let payload: AgentMigrationApiResponse<T>
  try {
    payload = await response.json() as AgentMigrationApiResponse<T>
  } catch {
    throw new Error(`服务端返回非 JSON 响应（HTTP ${response.status}）`)
  }
  if (!response.ok || !payload.ok) {
    throw new Error(payload.ok ? `请求失败（HTTP ${response.status}）` : payload.error.message)
  }
  return payload.data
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
