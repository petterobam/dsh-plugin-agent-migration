#!/usr/bin/env node
/** End-to-end smoke against the installed Buddy Host runtime, using an isolated temp home. */

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { zstdCompressSync } from 'node:zlib'
import { AgentMigrationService } from '../lib/index.js'

const appCandidates = [
  process.env.BUDDY_APP_PATH,
  '/Applications/有风 Buddy.app',
  '/Applications/有风 Buddy Beta 版.app',
].filter((value) => typeof value === 'string' && value !== '')
const appPath = appCandidates.find((candidate) => existsSync(join(candidate, 'Contents/Resources/app.asar.unpacked/node_modules/@deepseek-ai')))
if (appPath === undefined) {
  console.log('verify-agent-migration-live-services: skipped (installed Buddy app not found)')
  process.exit(0)
}

const modules = join(appPath, 'Contents/Resources/app.asar.unpacked/node_modules/@deepseek-ai')
const load = async (name) => import(pathToFileURL(join(modules, name, 'lib/index.js')).href)
const { Context } = await load('cordis')
const Storage = (await load('dsh-storage')).default
const StorageJson = await load('dsh-storage-json')
const StorageDomain = await load('dsh-storage-domain')
const SessionStore = (await load('dsh-session')).default
const JsonlSessionPersistence = await load('dsh-session-persistence-jsonl')
const SessionProjectionRegistry = (await load('dsh-session-projection')).default
const SessionProjectionCache = (await load('dsh-session-projection-cache')).default
const SqliteSessionQueryEngine = (await load('dsh-session-query-sqlite')).default
const WorkspaceRegistry = (await load('dsh-workspace')).default

const root = await mkdtemp(join(tmpdir(), 'agent-migration-live-services-'))

async function buildCodexFixture(sourceHome, projectDir, projectOnlyDir) {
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
  state.prepare('insert into projects values (?, ?, ?)').run('p1', 'Live Services Project', 0)
  state.prepare('insert into project_roots values (?, ?, ?)').run('p1', projectDir, 0)
  state.prepare('insert into projects values (?, ?, ?)').run('p2', 'Project Without Sessions', 1)
  state.prepare('insert into project_roots values (?, ?, ?)').run('p2', projectOnlyDir, 0)
  state.prepare('insert into threads values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('thread-live', 'Live migration', '', '', projectDir, 1, 2, 1000, 2000, 'vscode', 'gpt-5', 'openai', 'p1', 0)
  state.close()

  const history = new DatabaseSync(join(sourceHome, 'thread_history_1.sqlite'))
  history.exec(`
    create table thread_items (
      thread_id text, turn_id text, item_id text, rollout_ordinal integer,
      created_at_ms integer, item_json text, item_type text,
      started_at_ms integer, completed_at_ms integer
    );
    create table thread_turns (
      thread_id text, turn_id text, rollout_ordinal integer, status text,
      started_at integer, completed_at integer
    );
  `)
  history.prepare('insert into thread_turns values (?, ?, ?, ?, ?, ?)')
    .run('thread-live', 't1', 0, 'completed', 1200, 1800)
  history.prepare('insert into thread_items values (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('thread-live', 't1', 'i1', 0, 1200, JSON.stringify({ content: [{ type: 'text', text: 'hello' }] }), 'userMessage', 1200, 1200)
  history.prepare('insert into thread_items values (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('thread-live', 't1', 'i2', 1, 1300, JSON.stringify({ text: 'world' }), 'agentMessage', 1300, 1300)
  history.close()
}

async function buildWorkBuddyFixture(sourceHome, projectDir) {
  await mkdir(join(sourceHome, 'projects', 'tmp-project'), { recursive: true })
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
    .run('space-live', 'WorkBuddy Live Project', projectDir, '', 0, 'active', -1)
  database.prepare('insert into space_folders values (?, ?, ?)').run('space-live', projectDir, 0)
  database.prepare('insert into sessions values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('wb-live', projectDir, 'WorkBuddy live session', '', 'completed', 1700000000, 1700000100, 1700000100, -1, 'wb-model', 'local', null, 'space-live', null)
  database.prepare('insert into sessions values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('wb-cloud', '', 'WorkBuddy cloud session', '', 'active', 1700000000, 1700000100, 1700000100, -1, null, 'cloud', 'teams', null, null)
  database.close()
  await writeFile(join(sourceHome, 'projects', 'tmp-project', 'wb-live.jsonl'), [
    JSON.stringify({ type: 'message', role: 'user', timestamp: 1700000002, content: [{ type: 'text', text: '<system-reminder>hidden</system-reminder><user_query>请迁移 WorkBuddy 会话</user_query>' }] }),
    JSON.stringify({ type: 'reasoning', timestamp: 1700000003, content: [], rawContent: [{ type: 'text', text: '先看目录' }] }),
    JSON.stringify({ type: 'function_call', timestamp: 1700000004, callId: 'call-wb', name: 'Bash', arguments: { command: 'ls' } }),
    JSON.stringify({ type: 'function_call_result', timestamp: 1700000005, callId: 'call-wb', name: 'Bash', status: 'completed', output: 'README.md' }),
    JSON.stringify({ type: 'message', role: 'assistant', timestamp: 1700000006, content: [{ type: 'text', text: 'WorkBuddy 迁移完成。' }] }),
  ].join('\n') + '\n', 'utf8')
}

async function buildDoubaoFixture(sourceHome, projectDir) {
  await mkdir(projectDir, { recursive: true })
  const profileDir = join(sourceHome, 'Default')
  const agentDir = join(profileDir, '.doubaowork', 'agent_mode', 'workspace', '.sessions', 'conv-live', 'agents', 'agent-main', 'system')
  await mkdir(agentDir, { recursive: true })
  await mkdir(join(profileDir, 'saman_shell_db_storage'), { recursive: true })
  await writeFile(join(agentDir, 'assignment.md'), [
    '# Assignment',
    '- Agent ID: agent-main',
    '- Role: main',
    '- Created: 2026-12-18T10:40:13.066Z',
    '',
    '## [2026-12-18T10:40:13.066Z] 需求',
    '请迁移豆包工作 Agent 模式会话',
    '',
  ].join('\n'), 'utf8')
  await writeFile(join(agentDir, 'trajectory.jsonl'), [
    JSON.stringify({ role: 'assistant', tool_calls: [{ id: 'call-db', type: 'function', function: { name: 'Bash', arguments: { command: 'ls' } } }] }),
    JSON.stringify({ role: 'tool', tool_call_id: 'call-db', content: 'file-a' }),
    JSON.stringify({ role: 'assistant', content: '豆包工作迁移完成。' }),
  ].join('\n') + '\n', 'utf8')
  await writeFile(join(profileDir, 'saman_shell_db_storage', '000003.log'), [
    'noise',
    JSON.stringify({ entriesBySandboxId: { sandbox: { conversationId: 'conv-live', profile: { cwd: projectDir, createdAtMs: 1766000000000 } } } }),
    'noise',
  ].join('\n'), 'utf8')
}

async function buildDshDesktopFixture(sourceHome, projectDir) {
  await mkdir(join(sourceHome, 'storages'), { recursive: true })
  await mkdir(projectDir, { recursive: true })
  await writeFile(join(sourceHome, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: {
      initialized: true,
      workspaceIds: ['workspace-live'],
      archivedSessionIds: ['session-archived-live'],
      pinnedSessionIds: [],
    },
    tables: {
      workspaces: {
        'workspace-live': {
          path: projectDir,
          title: 'DSH Desktop Live Project',
          sessionIds: ['session-dsh-live'],
          createdAt: '2026-12-18T10:40:13.066Z',
          updatedAt: '2026-12-18T10:40:13.066Z',
        },
      },
    },
  }, null, 2), 'utf8')
  const sessionDir = join(sourceHome, 'sessions', '--dsh-live--', 'session-dsh-live')
  await mkdir(sessionDir, { recursive: true })
  const events = [
    { type: 'session', version: 4, id: 'session-dsh-live', createdAt: 1766000000000, cwd: projectDir, isSeeded: false, delegationDepth: 0, agentPreset: 'standard' },
    { type: 'model/selection', seq: 0, time: 1766000000001, data: { provider: 'deepseek-official', model: 'deepseek-chat' } },
    { type: 'agent/inbox/spliced', seq: 1, time: 1766000000002, data: { target: 'next-turn', start: 0, inserted: [{ role: 'user', id: 'dsh-user-live', source: { kind: 'user' }, content: [{ type: 'text', text: '请迁移原生 DSH Desktop 会话' }] }] } },
    { type: 'turn/start', seq: 2, time: 1766000000003, data: { turn: 1 } },
    { type: 'user/message', seq: 3, time: 1766000000004, data: { role: 'user', id: 'dsh-user-live', source: { kind: 'user' }, content: [{ type: 'text', text: '请迁移原生 DSH Desktop 会话' }] } },
    { type: 'step/start', seq: 4, time: 1766000000005, data: { turn: 1, step: 1 } },
    { type: 'assistant/message', seq: 5, time: 1766000000006, data: { turn: 1, step: 1, message: { role: 'assistant', source: { kind: 'model', provider: 'deepseek-official', model: 'deepseek-chat' }, content: [{ type: 'reasoning', text: '读取项目内容' }, { type: 'text', text: 'DSH Desktop 迁移完成。' }, { type: 'tool-call', id: 'call-dsh', name: 'read', arguments: { path: 'README.md' } }] } } },
    { type: 'tool/call', seq: 6, time: 1766000000007, data: { turn: 1, step: 1, callId: 'call-dsh', name: 'read', arguments: { path: 'README.md' } } },
    { type: 'tool/result', seq: 7, time: 1766000000008, data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'call-dsh', content: [{ type: 'tool-result', toolCallId: 'call-dsh', content: [{ type: 'text', text: 'DSH README' }] }] } } },
    { type: 'step/end', seq: 8, time: 1766000000009, data: { turn: 1, step: 1 } },
    { type: 'turn/end', seq: 9, time: 1766000000010, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'session/title', seq: 10, time: 1766000000011, data: { title: '原生 DSH Desktop 迁移', messageSeqs: [3], source: { kind: 'provider' } } },
  ]
  await writeFile(join(sessionDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(`${events.map((event) => JSON.stringify(event)).join('\n')}\n`)), 'utf8')
}

let ctx
try {
  const codexHome = join(root, 'codex')
  const workbuddyHome = join(root, 'workbuddy')
  const doubaoHome = join(root, 'doubaowork')
  const dshDesktopHome = join(root, 'dsh-desktop')
  const codexProject = join(root, 'workbuddy-demo', 'codex-project')
  const codexProjectOnly = join(root, 'codex-project-only')
  const workbuddyProject = join(root, 'workbuddy-project')
  const doubaoProject = join(root, 'doubao-project')
  const dshDesktopProject = join(root, 'dsh-desktop-project')
  await buildCodexFixture(codexHome, codexProject, codexProjectOnly)
  await buildWorkBuddyFixture(workbuddyHome, workbuddyProject)
  await buildDoubaoFixture(doubaoHome, doubaoProject)
  await buildDshDesktopFixture(dshDesktopHome, dshDesktopProject)

  ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(root, 'runtime', 'storage') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(SessionStore)
  await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'runtime', 'sessions'), compression: 'zstd' })
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SessionProjectionCache, { writeEveryEvents: 200, writeIntervalMs: 5000 })
  await ctx.plugin(SqliteSessionQueryEngine, { path: join(root, 'runtime', 'session-query.sqlite'), openAt: 'never' })
  await ctx.plugin(WorkspaceRegistry)

  const appHome = join(root, 'runtime', 'home')
  const stateDir = join(appHome, 'agent-migration')
  const service = new AgentMigrationService({
    sessionPersistence: ctx.sessionPersistence,
    workspaceRegistry: ctx.workspaceRegistry,
    sessions: ctx.sessions,
    sessionQuery: ctx.sessionQuery,
    sessionProjectionCache: ctx.sessionProjectionCache,
  }, {
    sourceHomes: { codex: codexHome, workbuddy: workbuddyHome, 'doubao-work': doubaoHome, 'dsh-desktop': dshDesktopHome },
    statePaths: {
      codex: join(stateDir, 'codex-state.json'),
      workbuddy: join(stateDir, 'workbuddy-state.json'),
      'doubao-work': join(stateDir, 'doubao-work-state.json'),
      'dsh-desktop': join(stateDir, 'dsh-desktop-state.json'),
    },
    env: { DSH_HOME: appHome },
  })

  const scan = await service.scan()
  if (scan.targetHome !== appHome) throw new Error(`scan targetHome mismatch: ${scan.targetHome}`)
  const expected = [
    { provider: 'codex', sessionId: 'session-thread-live', threadId: 'thread-live', minEvents: 10 },
    { provider: 'workbuddy', sessionId: 'session-workbuddy-wb-live', threadId: 'wb-live', minEvents: 10 },
    { provider: 'doubao-work', sessionId: 'session-doubao-conv-live', threadId: 'conv-live', minEvents: 10 },
    { provider: 'dsh-desktop', sessionId: 'session-dsh-session-dsh-live', threadId: 'session-dsh-live', minEvents: 10 },
  ]
  for (const provider of scan.providers) {
    if (provider.availability !== 'ready') {
      throw new Error(`provider ${provider.provider} not ready: ${provider.statusMessage}`)
    }
  }

  const verified = []
  for (const entry of expected) {
    const providerScan = scan.providers.find((candidate) => candidate.provider === entry.provider)
    if (!providerScan?.sessions.some((session) => session.threadId === entry.threadId && session.migratable)) {
      throw new Error(`scan did not expose migratable session ${entry.threadId} for ${entry.provider}`)
    }
    const preview = await service.migrate({ provider: entry.provider, dryRun: true })
    if (preview.results.find((result) => result.threadId === entry.threadId)?.status !== 'would-create') {
      throw new Error(`dry-run did not report would-create for ${entry.provider}: ${JSON.stringify(preview.results)}`)
    }
    const report = await service.migrate({ provider: entry.provider })
    const result = report.results.find((candidate) => candidate.threadId === entry.threadId)
    if (result?.status !== 'created' || result.migrationSessionId !== entry.sessionId) {
      throw new Error(`migration did not create ${entry.sessionId}: ${JSON.stringify(report.results)}`)
    }
    const snapshot = await ctx.sessionPersistence.stat(entry.sessionId)
    if (snapshot === undefined) throw new Error(`persisted session missing: ${entry.sessionId}`)
    const handle = await ctx.sessionPersistence.open(entry.sessionId, 'read')
    const read = await handle.read()
    await handle.close()
    if (read.events.length < entry.minEvents) {
      throw new Error(`${entry.provider} persisted too few events: ${read.events.length}`)
    }
    const workspace = ctx.workspaceRegistry.list().find((candidate) => candidate.sessionIds.includes(entry.sessionId))
    if (workspace === undefined) throw new Error(`${entry.provider} session did not attach to a workspace`)
    const listed = await ctx.sessionQuery.listSessions()
    if (!listed.some((candidate) => candidate.header.id === entry.sessionId)) {
      throw new Error(`${entry.provider} session did not appear in the live session query list`)
    }
    const again = await service.migrate({ provider: entry.provider })
    const rerun = again.results.find((candidate) => candidate.threadId === entry.threadId)
    if (rerun?.status !== 'unchanged') {
      throw new Error(`${entry.provider} second migrate was not idempotent: ${JSON.stringify(rerun)}`)
    }
    verified.push(`${entry.provider}:${entry.sessionId}:events=${read.events.length}:workspace=${workspace.path}`)
  }
  console.log(`verify-agent-migration-live-services: ${appPath}`)
  for (const line of verified) console.log(`  ${line}`)
} finally {
  await ctx?.fiber.dispose()
  await rm(root, { recursive: true, force: true })
}
