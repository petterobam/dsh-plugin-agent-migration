#!/usr/bin/env node
/** End-to-end smoke against the installed Buddy Host runtime, using an isolated temp home. */

import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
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
const WorkspaceRegistry = (await load('dsh-workspace')).default

const sourceRoot = await mkdtemp(join(tmpdir(), 'agent-migration-live-services-'))
let ctx
try {
  const sourceHome = join(sourceRoot, 'codex')
  const projectDir = join(sourceRoot, 'project')
  const projectOnlyDir = join(sourceRoot, 'project-only')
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

  ctx = new Context()
  await ctx.plugin(Storage)
  await ctx.plugin(StorageJson, { root: join(sourceRoot, 'storage') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(SessionStore)
  await ctx.plugin(JsonlSessionPersistence, { root: join(sourceRoot, 'sessions'), compression: 'zstd' })
  await ctx.plugin(WorkspaceRegistry)

  const service = new AgentMigrationService({
    sessionPersistence: ctx.sessionPersistence,
    workspaceRegistry: ctx.workspaceRegistry,
    sessions: ctx.sessions,
  }, sourceHome, join(sourceRoot, 'home', 'agent-migration', 'state.json'))
  const report = await service.migrate({ projectIds: ['p1', 'p2'], threadIds: ['thread-live'] })
  const id = 'session-thread-live'
  const snapshot = await ctx.sessionPersistence.stat(id)
  if (report.results[0]?.status !== 'created' || snapshot === undefined) {
    throw new Error(`migration did not create a persisted session: ${JSON.stringify(report.results[0])}`)
  }
  const handle = await ctx.sessionPersistence.open(id, 'read')
  const read = await handle.read()
  await handle.close()
  const workspaces = ctx.workspaceRegistry.list()
  const workspace = workspaces.find((candidate) => candidate.sessionIds.includes(id))
  if (read.events.length < 10 || workspace === undefined || workspaces.length !== 2) {
    throw new Error(`live services verification failed: events=${read.events.length}, workspaces=${workspaces.length}, sessionWorkspace=${String(workspace !== undefined)}`)
  }
  console.log(`verify-agent-migration-live-services: ${appPath}, events=${read.events.length}, workspaces=${workspaces.length}, sessionWorkspace=${workspace.path}`)
} finally {
  await ctx?.fiber.dispose()
  await rm(sourceRoot, { recursive: true, force: true })
}
