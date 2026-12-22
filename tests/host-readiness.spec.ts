import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentMigrationService, type MigratorContext } from '../src/migration/migrator.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function emptyContext(): MigratorContext {
  return {
    sessionPersistence: undefined,
    workspaceRegistry: undefined,
    sessions: undefined,
    sessionQuery: undefined,
    sessionProjectionCache: undefined,
  }
}

async function emptyHome(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'agent-migration-readiness-'))
  roots.push(root)
  return root
}

describe('Host readiness while Buddy mounts its services', () => {
  it('reports every missing write service', () => {
    const service = new AgentMigrationService(emptyContext())
    expect(service.readiness()).toEqual({
      ready: false,
      missing: ['sessionPersistence', 'workspaceRegistry'],
    })
  })

  it('scans read-only sources even when session services are absent', async () => {
    const home = await emptyHome()
    const service = new AgentMigrationService(emptyContext(), { env: { DSH_HOME: home } })
    const scan = await service.scan()
    expect(scan.providers.map((provider) => provider.provider)).toEqual([
      'codex',
      'workbuddy',
      'doubao-work',
      'dsh-desktop',
    ])
    for (const provider of scan.providers) {
      for (const session of provider.sessions) expect(session.migrated).toBe('unavailable')
    }
  })

  it('fails a write with a retryable 503 instead of an opaque 404', async () => {
    const home = await emptyHome()
    const service = new AgentMigrationService(emptyContext(), { env: { DSH_HOME: home } })
    await expect(service.migrate({ dryRun: true })).rejects.toMatchObject({
      statusCode: 503,
      code: 'service-unavailable',
    })
  })
})
