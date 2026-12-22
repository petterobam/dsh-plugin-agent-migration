import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AgentMigrationServiceUnavailableError,
  resolveAgentMigrationApiUrl,
  scanAgentSources,
} from '../src/client/api.ts'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Agent migration client API', () => {
  it('resolves API routes against the renderer base URI', () => {
    vi.stubGlobal('document', { baseURI: 'http://127.0.0.1:43120/index.html' })
    expect(resolveAgentMigrationApiUrl('/api/wind-buddy/agent-migration/scan'))
      .toBe('http://127.0.0.1:43120/api/wind-buddy/agent-migration/scan')
  })

  it('turns a structured 503 into a retryable startup state', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      ok: false,
      error: { code: 'service-unavailable', message: '迁移服务尚未就绪，请稍后重试。' },
    }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    })))

    await expect(scanAgentSources()).rejects.toMatchObject({
      name: 'AgentMigrationServiceUnavailableError',
      status: 503,
      retryable: true,
      message: '迁移服务尚未就绪，请稍后重试。',
    } satisfies Partial<AgentMigrationServiceUnavailableError>)
  })
})
