import { mkdtemp, readFile, realpath, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentMigrationService, type MigratorContext } from '../src/migration/migrator.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

interface Fixture {
  readonly sourceHome: string
  readonly projectDir: string
  readonly projectOnlyDir: string
  readonly historyPath: string
  readonly statePath: string
}

async function fixture(): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'agent-migration-migrator-'))
  roots.push(root)
  const sourceHome = join(root, 'codex')
  const projectDir = join(root, 'project')
  const projectOnlyDir = join(root, 'project-only')
  await mkdir(sourceHome, { recursive: true })
  await mkdir(projectDir, { recursive: true })
  await mkdir(projectOnlyDir, { recursive: true })
  const state = new DatabaseSync(join(sourceHome, 'state_5.sqlite'))
  state.exec(`
    create table projects (id text primary key, name text not null, position integer not null);
    create table project_roots (project_id text not null, path text not null, position integer not null);
    create table threads (
      id text primary key, title text, preview text, name text, cwd text,
      created_at integer, updated_at integer, created_at_ms integer, updated_at_ms integer,
      source text, model text, model_provider text, project_id text, archived integer
    );
  `)
  state.prepare('insert into projects values (?, ?, ?)').run('p1', 'Demo Project', 0)
  state.prepare('insert into project_roots values (?, ?, ?)').run('p1', projectDir, 0)
  state.prepare('insert into projects values (?, ?, ?)').run('p2', 'Project Without Sessions', 1)
  state.prepare('insert into project_roots values (?, ?, ?)').run('p2', projectOnlyDir, 0)
  state.prepare('insert into threads values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('thread-1', 'Migration test', '', '', projectDir, 1, 2, 1000, 2000, 'vscode', 'gpt-5', 'openai', 'p1', 0)
  state.close()

  const historyPath = join(sourceHome, 'thread_history_1.sqlite')
  const history = new DatabaseSync(historyPath)
  history.exec(`
    create table thread_items (
      thread_id text, turn_id text, item_id text, rollout_ordinal integer,
      created_at_ms integer, item_json text, item_type text,
      started_at_ms integer, completed_at_ms integer,
      primary key (thread_id, turn_id, item_id)
    );
    create table thread_turns (
      thread_id text, turn_id text, rollout_ordinal integer, status text,
      started_at integer, completed_at integer,
      primary key (thread_id, turn_id)
    );
  `)
  history.prepare('insert into thread_turns values (?, ?, ?, ?, ?, ?)').run('thread-1', 't1', 0, 'completed', 1200, 1800)
  insertItem(history, 'i1', 0, 'userMessage', { content: [{ type: 'text', text: 'hello' }] })
  insertItem(history, 'i2', 1, 'agentMessage', { text: 'world' })
  history.close()
  return { sourceHome, projectDir, projectOnlyDir, historyPath, statePath: join(root, 'buddy-home', 'agent-migration', 'codex-state.json') }
}

function insertItem(history: DatabaseSync, id: string, ordinal: number, type: string, item: unknown): void {
  history.prepare('insert into thread_items values (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'thread-1', 't1', id, ordinal, 1200 + ordinal * 100, JSON.stringify(item), type, 1200 + ordinal * 100, 1200 + ordinal * 100,
  )
}

function artifact(header: unknown, events: readonly unknown[]): Buffer {
  return Buffer.concat([
    zstdCompressSync(Buffer.from(`${JSON.stringify({ type: 'session', ...(header as object) })}\n`)),
    zstdCompressSync(Buffer.from(`${events.map((event) => JSON.stringify(event)).join('\n')}\n`)),
  ])
}

function fakeRuntime(): {
  readonly ctx: MigratorContext
  readonly attached: string[]
  readonly workspaces: Array<{ path: string; title: string; attachSession(id: string): Promise<void> }>
  live: Set<string>
} {
  const records = new Map<string, { readonly location: { readonly path: string } }>()
  const attached: string[] = []
  const workspaces: Array<{ path: string; title: string; attachSession(id: string): Promise<void> }> = []
  const sessions = { live: new Set<string>() }
  const ctx: MigratorContext = {
    sessionPersistence: {
      async stat(id) { return records.get(id) },
      async create(header) {
        const rawHeader = header as { id: string }
        let events: readonly unknown[] = []
        return {
          async append(next) { events = next },
          async flush() {
            const location = join(roots[0]!, 'sessions', `${rawHeader.id}.jsonl.zstd`)
            await mkdir(dirname(location), { recursive: true })
            await writeFile(location, artifact(header, events))
            records.set(rawHeader.id, { location: { path: location } })
          },
          async close() {},
        }
      },
    },
    workspaceRegistry: {
      list: () => workspaces,
      async create(path, title) {
        const existing = workspaces.find((workspace) => workspace.path === path)
        if (existing !== undefined) return existing
        const workspace = { path, title: title ?? path, async attachSession(id: string) { attached.push(id) } }
        workspaces.push(workspace)
        return workspace
      },
    },
    sessions: { get: (id) => sessions.live.has(id) ? {} : undefined },
  }
  return { ctx, attached, workspaces, get live() { return sessions.live } }
}

describe('AgentMigrationService', () => {
  it('creates sessions/workspaces, is idempotent, and skips live-session updates', async () => {
    const f = await fixture()
    const runtime = fakeRuntime()
    const service = new AgentMigrationService(runtime.ctx, f.sourceHome, f.statePath)

    const scan = await service.scan()
    expect(scan.sessions[0]).toMatchObject({ migrated: 'new', projectName: 'Demo Project', running: false })
    expect(scan.projects.find((project) => project.projectId === 'p2')).toMatchObject({ sessionCount: 0, existingWorkspaces: 0 })

    const first = await service.migrate({ projectIds: ['p1', 'p2'], threadIds: ['thread-1'] })
    expect(first.results[0]).toMatchObject({ status: 'created', workspacePath: await realpath(f.projectDir) })
    expect(first.workspaceCounts).toEqual({ created: 2, existing: 0, skipped: 0, failed: 0 })
    expect(first.projectResults.map((project) => project.status)).toEqual(['created', 'created'])
    expect(runtime.workspaces.map((workspace) => workspace.path).sort()).toEqual([
      await realpath(f.projectDir),
      await realpath(f.projectOnlyDir),
    ].sort())
    expect(first.restartRequired).toBe(true)
    expect(runtime.attached).toEqual(['session-thread-1'])
    expect(runtime.workspaces[0]?.title).toBe('Demo Project')
    expect(JSON.parse(await readFile(f.statePath, 'utf8')).threads['thread-1'].title).toBe('Migration test')

    const second = await service.migrate({ projectIds: ['p1', 'p2'], threadIds: ['thread-1'] })
    expect(second.results[0]?.status).toBe('unchanged')
    expect(second.workspaceCounts).toEqual({ created: 0, existing: 2, skipped: 0, failed: 0 })
    expect(second.restartRequired).toBe(false)

    const history = new DatabaseSync(f.historyPath)
    insertItem(history, 'i3', 2, 'agentMessage', { text: 'later content' })
    history.close()
    runtime.live.add('session-thread-1')
    const third = await service.migrate({ projectIds: [], threadIds: ['thread-1'] })
    expect(third.results[0]?.status).toBe('live-session')
    expect(third.counts.skipped).toBe(1)
  })
})
