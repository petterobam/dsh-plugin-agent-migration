import { mkdtemp, readFile, realpath, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentMigrationService, type AgentMigrationServiceConfig, type MigratorContext } from '../src/migration/migrator.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

interface CodexFixture {
  readonly root: string
  readonly sourceHome: string
  readonly projectDir: string
  readonly projectOnlyDir: string
  readonly historyPath: string
  readonly statePath: string
}

async function codexFixture(root: string): Promise<CodexFixture> {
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
  insertCodexItem(history, 'i1', 0, 'userMessage', { content: [{ type: 'text', text: 'hello' }] })
  insertCodexItem(history, 'i2', 1, 'agentMessage', { text: 'world' })
  history.close()
  return { root, sourceHome, projectDir, projectOnlyDir, historyPath, statePath: join(root, 'buddy-home', 'agent-migration', 'codex-state.json') }
}

function insertCodexItem(history: DatabaseSync, id: string, ordinal: number, type: string, item: unknown): void {
  history.prepare('insert into thread_items values (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'thread-1', 't1', id, ordinal, 1200 + ordinal * 100, JSON.stringify(item), type, 1200 + ordinal * 100, 1200 + ordinal * 100,
  )
}

interface WorkBuddyFixture {
  readonly sourceHome: string
  readonly projectDir: string
}

async function workBuddyFixture(root: string): Promise<WorkBuddyFixture> {
  const sourceHome = join(root, 'workbuddy')
  const projectDir = join(root, 'workbuddy-project')
  await mkdir(join(sourceHome, 'projects', 'tmp-workbuddy-project'), { recursive: true })
  await mkdir(projectDir, { recursive: true })
  const database = new DatabaseSync(join(sourceHome, 'workbuddy.db'))
  database.exec(`
    create table spaces (
      id text primary key, name text, primary_folder_path text, create_folder_path text,
      sort_order integer, status text, deleted_at integer
    );
    create table space_folders (space_id text, path text, sort_order integer);
    create table sessions (
      id text primary key, cwd text, title text, custom_title text, status text,
      created_at integer, updated_at integer, last_activity_at integer, deleted_at integer,
      model text, transport text, conversation_origin text, space_id text, project_id text
    );
  `)
  database.prepare('insert into spaces values (?, ?, ?, ?, ?, ?, ?)')
    .run('space-1', 'WorkBuddy Project', projectDir, '', 0, 'active', -1)
  database.prepare('insert into space_folders values (?, ?, ?)').run('space-1', projectDir, 0)
  database.prepare('insert into sessions values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('wb-1', projectDir, 'WorkBuddy local', '', 'completed', 1700000000, 1700000100, 1700000100, -1, 'wb-model', 'local', null, 'space-1', null)
  database.prepare('insert into sessions values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('wb-archived', projectDir, 'Archived', '', 'archived', 1700000000, 1700000100, 1700000100, -1, null, 'local', null, 'space-1', null)
  database.prepare('insert into sessions values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('wb-deleted', projectDir, 'Deleted', '', 'completed', 1700000000, 1700000100, 1700000100, 123, null, 'local', null, 'space-1', null)
  database.prepare('insert into sessions values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('wb-cloud', '', 'Cloud session', '', 'active', 1700000000, 1700000100, 1700000100, -1, null, 'cloud', 'teams', null, null)
  database.close()

  await writeFile(join(sourceHome, 'projects', 'tmp-workbuddy-project', 'wb-1.jsonl'), [
    JSON.stringify({ type: 'ai-title', timestamp: 1700000001, aiTitle: 'WorkBuddy migrated title' }),
    JSON.stringify({ type: 'message', role: 'user', timestamp: 1700000002, content: [{ type: 'text', text: '<system-reminder>hidden</system-reminder><user_query>请迁移这条会话</user_query>' }] }),
    JSON.stringify({ type: 'reasoning', timestamp: 1700000003, content: [], rawContent: [{ type: 'text', text: '先看看目录' }] }),
    JSON.stringify({ type: 'function_call', timestamp: 1700000004, callId: 'call-1', name: 'Bash', arguments: { command: 'ls' } }),
    JSON.stringify({ type: 'function_call_result', timestamp: 1700000005, callId: 'call-1', name: 'Bash', status: 'completed', output: 'README.md' }),
    JSON.stringify({ type: 'message', role: 'assistant', timestamp: 1700000006, content: [{ type: 'text', text: '迁移完成。' }] }),
  ].join('\n') + '\n', 'utf8')
  return { sourceHome, projectDir }
}

interface DoubaoFixture {
  readonly sourceHome: string
  readonly projectDir: string
}

async function doubaoFixture(root: string): Promise<DoubaoFixture> {
  const sourceHome = join(root, 'doubaowork')
  const projectDir = join(root, 'doubao-project')
  await mkdir(projectDir, { recursive: true })
  const profileDir = join(sourceHome, 'Default')
  const agentDir = join(profileDir, '.doubaowork', 'agent_mode', 'workspace', '.sessions', 'conv-1', 'agents', 'agent-main', 'system')
  await mkdir(agentDir, { recursive: true })
  await mkdir(join(profileDir, 'saman_shell_db_storage'), { recursive: true })
  await writeFile(join(agentDir, 'assignment.md'), [
    '# Assignment',
    '- Agent ID: agent-main',
    '- Role: main',
    '- Created: 2026-12-18T10:40:13.066Z',
    '',
    '## [2026-12-18T10:40:13.066Z] 需求',
    '帮我梳理这个项目',
    '',
    '## [2026-12-18T10:45:00.000Z] 需求',
    '顺便给出下一步计划',
    '',
  ].join('\n'), 'utf8')
  await writeFile(join(agentDir, 'trajectory.jsonl'), [
    JSON.stringify({ role: 'assistant', tool_calls: [{ id: 'call-a', type: 'function', function: { name: 'Bash', arguments: { command: 'ls' } } }] }),
    JSON.stringify({ role: 'tool', tool_call_id: 'call-a', content: 'file-a' }),
    JSON.stringify({ role: 'assistant', content: '梳理完成。' }),
  ].join('\n') + '\n', 'utf8')
  await writeFile(join(profileDir, 'saman_shell_db_storage', '000003.log'), [
    'prefix-garbage',
    JSON.stringify({ entriesBySandboxId: { sandbox: { conversationId: 'conv-1', profile: { cwd: projectDir, createdAtMs: 1766000000000 } } } }),
    'suffix-garbage',
  ].join('\n'), 'utf8')
  return { sourceHome, projectDir }
}

function artifact(header: unknown, events: readonly unknown[]): Buffer {
  return Buffer.concat([
    zstdCompressSync(Buffer.from(`${JSON.stringify({ type: 'session', ...(header as object) })}\n`)),
    zstdCompressSync(Buffer.from(`${events.map((event) => JSON.stringify(event)).join('\n')}\n`)),
  ])
}

function fakeRuntime(sessionsRoot: string): {
  readonly ctx: MigratorContext
  readonly attached: string[]
  readonly detached: string[]
  readonly workspaces: Array<{
    path: string
    title: string
    sessionIds: string[]
    attachSession(id: string): Promise<void>
    detachSession(id: string): Promise<void>
  }>
  readonly projections: Array<{ readonly sessionId: string; readonly inheritedEventCount: unknown; readonly events: readonly unknown[] }>
  live: Set<string>
} {
  const records = new Map<string, {
    readonly header: { readonly id?: unknown; readonly cwd?: unknown }
    readonly location: { readonly path: string }
  }>()
  const logs = new Map<string, { readonly session: unknown; readonly inheritedEventCount: unknown; readonly events: readonly unknown[] }>()
  const attached: string[] = []
  const detached: string[] = []
  const workspaces: Array<{
    path: string
    title: string
    sessionIds: string[]
    attachSession(id: string): Promise<void>
    detachSession(id: string): Promise<void>
  }> = []
  const projections: Array<{ readonly sessionId: string; readonly inheritedEventCount: unknown; readonly events: readonly unknown[] }> = []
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
            const location = join(sessionsRoot, `${rawHeader.id}.jsonl.zstd`)
            await mkdir(dirname(location), { recursive: true })
            await writeFile(location, artifact(header, events))
            records.set(rawHeader.id, { header: header as { id?: unknown; cwd?: unknown }, location: { path: location } })
            logs.set(rawHeader.id, { session: header, inheritedEventCount: 0, events })
          },
          async close() {},
        }
      },
    },
    sessionQuery: {
      async readSession(id) {
        const snapshot = logs.get(id)
        if (snapshot === undefined) throw new Error(`missing session log: ${id}`)
        return snapshot
      },
    },
    sessionProjectionCache: {
      cachedSnapshot(meta) {
        const sessionId = (meta as { readonly id: string }).id
        return projections.find((projection) => projection.sessionId === sessionId)
      },
      coldSnapshot(meta, inheritedEventCount, events) {
        const sessionId = (meta as { readonly id: string }).id
        projections.push({ sessionId, inheritedEventCount, events })
        return { sessionId }
      },
    },
    workspaceRegistry: {
      list: () => workspaces,
      async create(path, title) {
        const existing = workspaces.find((workspace) => workspace.path === path)
        if (existing !== undefined) return existing
        const workspace = {
          path,
          title: title ?? path,
          sessionIds: [] as string[],
          async attachSession(id: string) {
            attached.push(id)
            if (!workspace.sessionIds.includes(id)) workspace.sessionIds.unshift(id)
          },
          async detachSession(id: string) {
            detached.push(id)
            workspace.sessionIds = workspace.sessionIds.filter((candidate) => candidate !== id)
          },
        }
        workspaces.push(workspace)
        return workspace
      },
    },
    sessions: { get: (id) => sessions.live.has(id) ? {} : undefined },
  }
  return { ctx, attached, detached, workspaces, projections, get live() { return sessions.live } }
}

function serviceConfig(root: string, sourceHomes: Partial<Record<'codex' | 'workbuddy' | 'doubao-work' | 'dsh-desktop', string>>, statePaths: Partial<Record<'codex' | 'workbuddy' | 'doubao-work' | 'dsh-desktop', string>> = {}): AgentMigrationServiceConfig {
  const home = join(root, 'buddy-home')
  return {
    sourceHomes,
    statePaths: {
      codex: join(home, 'agent-migration', 'codex-state.json'),
      workbuddy: join(home, 'agent-migration', 'workbuddy-state.json'),
      'doubao-work': join(home, 'agent-migration', 'doubao-work-state.json'),
      'dsh-desktop': join(home, 'agent-migration', 'dsh-desktop-state.json'),
      ...statePaths,
    },
    env: { DSH_HOME: home },
  }
}

describe('AgentMigrationService', () => {
  it('migrates Codex projects/sessions, is idempotent, and skips live-session updates', async () => {
    const root = await tempRoot('agent-migration-codex-')
    const f = await codexFixture(root)
    const runtime = fakeRuntime(join(root, 'sessions'))
    const service = new AgentMigrationService(runtime.ctx, serviceConfig(root, {
      codex: f.sourceHome,
      workbuddy: join(root, 'missing-workbuddy'),
      'doubao-work': join(root, 'missing-doubao'),
      'dsh-desktop': join(root, 'missing-dsh'),
    }))

    const scan = await service.scan()
    const codex = scan.providers.find((provider) => provider.provider === 'codex')
    expect(codex?.sessions[0]).toMatchObject({ migrated: 'new', projectName: 'Demo Project', running: false })
    expect(codex?.projects.find((project) => project.projectId === 'p2')).toMatchObject({ sessionCount: 0, existingWorkspaces: 0 })
    expect(scan.providers.map((provider) => provider.provider)).toEqual(['codex', 'workbuddy', 'doubao-work', 'dsh-desktop'])
    expect(scan.targetHome).toBe(join(root, 'buddy-home'))

    const first = await service.migrate({ projectIds: ['p1', 'p2'], threadIds: ['thread-1'] })
    expect(first.results[0]).toMatchObject({ status: 'created', workspacePath: await realpath(f.projectDir) })
    expect(first.workspaceCounts).toEqual({ created: 2, existing: 0, skipped: 0, failed: 0 })
    expect(first.projectResults.map((project) => project.status)).toEqual(['created', 'created'])
    expect(runtime.workspaces.map((workspace) => workspace.path).sort()).toEqual([
      await realpath(f.projectDir),
      await realpath(f.projectOnlyDir),
    ].sort())
    expect(first.restartRequired).toBe(false)
    expect(runtime.attached).toEqual(['session-thread-1'])
    expect(runtime.workspaces[0]?.title).toBe('Demo Project')
    expect(JSON.parse(await readFile(f.statePath, 'utf8')).threads['thread-1'].title).toBe('Migration test')

    const second = await service.migrate({ projectIds: ['p1', 'p2'], threadIds: ['thread-1'] })
    expect(second.results[0]?.status).toBe('unchanged')
    expect(second.workspaceCounts).toEqual({ created: 0, existing: 2, skipped: 0, failed: 0 })
    expect(second.restartRequired).toBe(false)

    const history = new DatabaseSync(f.historyPath)
    insertCodexItem(history, 'i3', 2, 'agentMessage', { text: 'later content' })
    history.close()
    runtime.live.add('session-thread-1')
    const third = await service.migrate({ projectIds: [], threadIds: ['thread-1'] })
    expect(third.results[0]?.status).toBe('live-session')
    expect(third.counts.skipped).toBe(1)
  })

  it('repairs a session that is accounted by two workspaces', async () => {
    const root = await tempRoot('agent-migration-repair-')
    const f = await codexFixture(root)
    const runtime = fakeRuntime(join(root, 'sessions'))
    const service = new AgentMigrationService(runtime.ctx, serviceConfig(root, {
      codex: f.sourceHome,
      workbuddy: join(root, 'missing-workbuddy'),
      'doubao-work': join(root, 'missing-doubao'),
      'dsh-desktop': join(root, 'missing-dsh'),
    }))

    await service.migrate({ projectIds: ['p1'], threadIds: ['thread-1'] })
    const target = runtime.workspaces[0]!
    const otherPath = join(root, 'other-workspace')
    await mkdir(otherPath, { recursive: true })
    const other = {
      path: otherPath,
      title: 'Other',
      sessionIds: ['session-thread-1'],
      async attachSession() {},
      async detachSession(id: string) {
        this.sessionIds = this.sessionIds.filter((candidate) => candidate !== id)
      },
    }
    runtime.workspaces.push(other)
    const statePath = join(root, 'buddy-home', 'storages', 'workspace.json')
    await mkdir(dirname(statePath), { recursive: true })
    await writeFile(statePath, `${JSON.stringify({
      tables: {
        workspaces: {
          target: { path: target.path, title: target.title, sessionIds: ['session-thread-1'] },
          other: { path: other.path, title: other.title, sessionIds: ['session-thread-1'] },
        },
      },
    }, null, 2)}\n`, 'utf8')

    const report = await service.repairWorkspaceMemberships()
    expect(report).toMatchObject({ scannedSessions: 1, duplicateSessions: 1, repairedSessions: 1, skippedSessions: 0 })
    expect(target.sessionIds).toContain('session-thread-1')
    expect(other.sessionIds).not.toContain('session-thread-1')
  })

  it('migrates WorkBuddy unarchived local sessions and isolates cloud sessions', async () => {
    const root = await tempRoot('agent-migration-workbuddy-')
    const f = await workBuddyFixture(root)
    const runtime = fakeRuntime(join(root, 'sessions'))
    const service = new AgentMigrationService(runtime.ctx, serviceConfig(root, {
      codex: join(root, 'missing-codex'),
      workbuddy: f.sourceHome,
      'doubao-work': join(root, 'missing-doubao'),
      'dsh-desktop': join(root, 'missing-dsh'),
    }))

    const scan = await service.scan()
    const workbuddy = scan.providers.find((provider) => provider.provider === 'workbuddy')
    expect(workbuddy?.availability).toBe('ready')
    expect(workbuddy?.sessions.map((session) => session.threadId)).toEqual(['wb-1'])
    expect(workbuddy?.sessions[0]).toMatchObject({ migratable: true, migrated: 'new', projectName: 'WorkBuddy Project' })
    expect(workbuddy?.unsupportedSessions.map((session) => session.threadId)).toEqual(['wb-cloud'])
    expect(workbuddy?.projects.map((project) => project.projectId)).toEqual(['space-1'])

    const report = await service.migrate({ provider: 'workbuddy' })
    expect(report.provider).toBe('workbuddy')
    expect(report.results[0]).toMatchObject({ status: 'created', migrationSessionId: 'session-workbuddy-wb-1' })
    expect(report.restartRequired).toBe(false)
    expect(runtime.attached).toEqual(['session-workbuddy-wb-1'])
    expect(await realpath(runtime.workspaces[0]!.path)).toBe(await realpath(f.projectDir))

    const stored = await readFile(join(root, 'sessions', 'session-workbuddy-wb-1.jsonl.zstd'))
    expect(stored.length).toBeGreaterThan(0)
    expect(runtime.projections.map((projection) => projection.sessionId)).toContain('session-workbuddy-wb-1')
    runtime.projections.splice(0)
    const dedupe = await service.scan()
    expect(dedupe.providers.find((provider) => provider.provider === 'workbuddy')?.sessions[0]).toMatchObject({ migrated: 'existing' })
    expect(runtime.projections.map((projection) => projection.sessionId)).toContain('session-workbuddy-wb-1')
  })

  it('migrates DoubaoWork local Agent-mode sessions with requirement and trajectory', async () => {
    const root = await tempRoot('agent-migration-doubao-')
    const f = await doubaoFixture(root)
    const runtime = fakeRuntime(join(root, 'sessions'))
    const service = new AgentMigrationService(runtime.ctx, serviceConfig(root, {
      codex: join(root, 'missing-codex'),
      workbuddy: join(root, 'missing-workbuddy'),
      'doubao-work': f.sourceHome,
      'dsh-desktop': join(root, 'missing-dsh'),
    }))

    const scan = await service.scan()
    const doubao = scan.providers.find((provider) => provider.provider === 'doubao-work')
    expect(doubao?.availability).toBe('ready')
    expect(doubao?.sessions).toHaveLength(1)
    expect(doubao?.sessions[0]).toMatchObject({
      threadId: 'conv-1',
      cwd: f.projectDir,
      migratable: true,
      migrated: 'new',
    })
    expect(doubao?.sessions[0]?.skipReason).toBeUndefined()
    expect(doubao?.sessions[0]?.title).toBe('帮我梳理这个项目')

    const report = await service.migrate({ provider: 'doubao-work' })
    expect(report.provider).toBe('doubao-work')
    expect(report.results[0]).toMatchObject({ status: 'created', migrationSessionId: 'session-doubao-conv-1' })
    expect(runtime.attached).toEqual(['session-doubao-conv-1'])
    expect(await realpath(runtime.workspaces[0]!.path)).toBe(await realpath(f.projectDir))
  })

  it('rejects an unknown provider on migrate', async () => {
    const root = await tempRoot('agent-migration-invalid-')
    const runtime = fakeRuntime(join(root, 'sessions'))
    const service = new AgentMigrationService(runtime.ctx, serviceConfig(root, {}))
    await expect(service.migrate({ provider: 'unknown' as never }))
      .rejects.toMatchObject({ statusCode: 400, code: 'invalid-provider' })
  })
})
