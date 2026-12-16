/** Migration orchestration over the live DSH workspace/session services. */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import type {
  AgentMigrationReport,
  AgentMigrationRequest,
  AgentMigrationScan,
  AgentMigrationSessionResult,
  AgentMigrationResultStatus,
  AgentMigrationProjectResult,
  AgentMigrationWorkspaceResult,
  AgentProjectView,
  AgentSessionView,
} from '../contracts.ts'
import {
  CODEX_SOURCE_CRITERION,
  readCodexInventory,
  readCodexThreadContent,
  resolveCodexHome,
  type CodexInventory,
  type CodexProjectRecord,
  type CodexThreadRecord,
} from '../codex/inventory.ts'
import {
  convertCodexThread,
  hasModelVisibleContent,
  validateConvertedThread,
  type ConvertedCodexThread,
} from './convert.ts'

interface PersistenceSnapshotLike {
  readonly location?: { readonly path?: string }
}

interface SessionHandleLike {
  append(events: readonly unknown[]): Promise<void>
  flush(): Promise<void>
  close(): Promise<void>
}

interface SessionPersistenceLike {
  stat(id: string): Promise<PersistenceSnapshotLike | undefined>
  create(header: unknown): Promise<SessionHandleLike>
}

interface WorkspaceLike {
  readonly path: string
  readonly title: string
  attachSession(sessionId: string): Promise<void>
}

interface WorkspaceRegistryLike {
  list(): readonly WorkspaceLike[]
  create(path: string, title?: string): Promise<WorkspaceLike>
}

interface LiveSessionsLike {
  get(id: string): unknown
}

export interface MigratorContext {
  readonly sessionPersistence: SessionPersistenceLike
  readonly workspaceRegistry: WorkspaceRegistryLike
  readonly sessions?: LiveSessionsLike
}

interface PersistedMigrationState {
  readonly version: 1
  readonly lastRunAt?: string
  readonly threads: Record<string, {
    readonly threadId: string
    readonly migrationSessionId: string
    readonly title: string
  }>
}

const EMPTY_STATE: PersistedMigrationState = { version: 1, threads: {} }

/** Application home comes from DSH_HOME; the `.windchat` fallback is development-only. */
export function resolveApplicationHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.DSH_HOME?.trim()
  return configured === undefined || configured === '' ? join(homedir(), '.windchat') : configured
}

export function agentMigrationStatePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(resolveApplicationHome(env), 'agent-migration', 'codex-state.json')
}

function projectOfThread(inventory: CodexInventory, thread: CodexThreadRecord): CodexProjectRecord | undefined {
  return thread.projectId === undefined
    ? undefined
    : inventory.projects.find((project) => project.projectId === thread.projectId)
}

async function canonicalPath(path: string): Promise<string | undefined> {
  try {
    const value = await realpath(path)
    return (await stat(value)).isDirectory() ? value : undefined
  } catch {
    return undefined
  }
}

async function workspaceTitle(inventory: CodexInventory, thread: CodexThreadRecord, canonical: string): Promise<string> {
  const project = projectOfThread(inventory, thread)
  if (project === undefined) return basename(canonical) || canonical
  const firstRoot = project.roots[0]
  const firstCanonical = firstRoot === undefined ? undefined : await canonicalPath(firstRoot)
  return firstCanonical === canonical ? project.name : `${project.name} · ${basename(canonical)}`
}

function eventBody(converted: ConvertedCodexThread, compressed: boolean): Buffer {
  const physicalHeader = { type: 'session', ...converted.header }
  const header = `${JSON.stringify(physicalHeader)}\n`
  const body = `${converted.events.map((event) => JSON.stringify(event)).join('\n')}\n`
  if (!compressed) return Buffer.from(header + body, 'utf8')
  return Buffer.concat([
    zstdCompressSync(Buffer.from(header, 'utf8')),
    zstdCompressSync(Buffer.from(body, 'utf8')),
  ])
}

function encodedForExisting(converted: ConvertedCodexThread, locationPath: string): Buffer {
  return eventBody(converted, locationPath.endsWith('.zstd'))
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

async function loadState(path: string): Promise<PersistedMigrationState> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return EMPTY_STATE
    const raw = parsed as Partial<PersistedMigrationState>
    return {
      version: 1,
      ...(typeof raw.lastRunAt === 'string' ? { lastRunAt: raw.lastRunAt } : {}),
      threads: raw.threads !== null && typeof raw.threads === 'object' ? raw.threads : {},
    }
  } catch {
    return EMPTY_STATE
  }
}

async function saveState(path: string, state: PersistedMigrationState): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temp = `${path}.${randomUUID()}.tmp`
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
  await rename(temp, path)
}

async function replaceExistingArtifact(path: string, payload: Buffer): Promise<void> {
  const temp = join(dirname(path), `.agent-migration-${randomUUID()}.tmp`)
  await writeFile(temp, payload, { mode: 0o600 })
  const backup = `${path}.bak-agent-migration`
  if (!existsSync(backup)) await copyFile(path, backup)
  await rename(temp, path)
}

function migrationResult(
  thread: CodexThreadRecord,
  status: AgentMigrationResultStatus,
  extra: Omit<AgentMigrationSessionResult, 'threadId' | 'migrationSessionId' | 'title' | 'status'> = {},
): AgentMigrationSessionResult {
  return {
    threadId: thread.threadId,
    migrationSessionId: `session-${thread.threadId}`,
    title: thread.title,
    status,
    ...extra,
  }
}


interface CanonicalProjectRoot {
  readonly raw: string
  readonly canonical?: string
}

interface CanonicalProject {
  readonly project: CodexProjectRecord
  readonly roots: readonly CanonicalProjectRoot[]
}

function workspaceResult(
  path: string,
  title: string,
  status: AgentMigrationWorkspaceResult['status'],
  error?: string,
): AgentMigrationWorkspaceResult {
  return {
    path,
    title,
    status,
    ...(error === undefined ? {} : { error }),
  }
}

function projectStatus(workspaces: readonly AgentMigrationWorkspaceResult[]): AgentMigrationProjectResult['status'] {
  if (workspaces.some((workspace) => workspace.status === 'failed')) return 'failed'
  const created = workspaces.some((workspace) => workspace.status === 'created')
  const wouldCreate = workspaces.some((workspace) => workspace.status === 'would-create')
  const existing = workspaces.some((workspace) => workspace.status === 'existing')
  if (created && existing) return 'mixed'
  if (created) return 'created'
  if (wouldCreate) return 'would-create'
  if (existing) return 'existing'
  return 'missing-cwd'
}

async function canonicalProjects(
  projects: readonly CodexProjectRecord[],
): Promise<readonly CanonicalProject[]> {
  return Promise.all(projects.map(async (project) => ({
    project,
    roots: await Promise.all(project.roots.map(async (raw) => {
      const canonical = await canonicalPath(raw)
      return canonical === undefined ? { raw } : { raw, canonical }
    })),
  })))
}

function projectRootTitle(
  project: CodexProjectRecord,
  canonical: CanonicalProject,
  canonicalPathValue: string,
  claimants: readonly string[],
): string {
  if (claimants.length > 1) return `${claimants.join('/')} · ${basename(canonicalPathValue)}`
  const firstCanonical = canonical.roots.find((root) => root.canonical !== undefined)?.canonical
  return firstCanonical === canonicalPathValue
    ? project.name
    : `${project.name} · ${basename(canonicalPathValue)}`
}

async function migrateProjectWorkspaces(
  ctx: MigratorContext,
  projects: readonly CodexProjectRecord[],
  dryRun: boolean,
): Promise<readonly AgentMigrationProjectResult[]> {
  const canonical = await canonicalProjects(projects)
  const claimants = new Map<string, string[]>()
  for (const entry of canonical) {
    for (const root of entry.roots) {
      if (root.canonical === undefined) continue
      const names = claimants.get(root.canonical) ?? []
      if (!names.includes(entry.project.name)) names.push(entry.project.name)
      claimants.set(root.canonical, names)
    }
  }
  const known = new Set(ctx.workspaceRegistry.list().map((workspace) => workspace.path))
  const results: AgentMigrationProjectResult[] = []
  for (const entry of canonical) {
    const workspaces: AgentMigrationWorkspaceResult[] = []
    for (const root of entry.roots) {
      if (root.canonical === undefined) {
        workspaces.push(workspaceResult(root.raw, entry.project.name, 'missing-cwd', `目录不存在：${root.raw}`))
        continue
      }
      const title = projectRootTitle(entry.project, entry, root.canonical, claimants.get(root.canonical) ?? [entry.project.name])
      if (known.has(root.canonical)) {
        workspaces.push(workspaceResult(root.canonical, title, 'existing'))
        continue
      }
      if (dryRun) {
        known.add(root.canonical)
        workspaces.push(workspaceResult(root.canonical, title, 'would-create'))
        continue
      }
      try {
        const workspace = await ctx.workspaceRegistry.create(root.canonical, title)
        known.add(workspace.path)
        workspaces.push(workspaceResult(workspace.path, workspace.title, 'created'))
      } catch (error) {
        workspaces.push(workspaceResult(root.canonical, title, 'failed', error instanceof Error ? error.message : String(error)))
      }
    }
    results.push({
      projectId: entry.project.projectId,
      title: entry.project.name,
      status: projectStatus(workspaces),
      workspaces,
    })
  }
  return results
}

async function ensureSessionWorkspace(
  ctx: MigratorContext,
  inventory: CodexInventory,
  thread: CodexThreadRecord,
  canonical: string,
  dryRun: boolean,
): Promise<WorkspaceLike | undefined> {
  const existing = ctx.workspaceRegistry.list().find((workspace) => workspace.path === canonical)
  if (existing !== undefined) return existing
  if (dryRun) return undefined
  return ctx.workspaceRegistry.create(canonical, await workspaceTitle(inventory, thread, canonical))
}

export class AgentMigrationService {
  constructor(
    private readonly ctx: MigratorContext,
    private readonly sourceHome: string = resolveCodexHome(),
    private readonly statePath: string = agentMigrationStatePath(),
  ) {}

  async scan(): Promise<AgentMigrationScan> {
    const inventory = readCodexInventory(this.sourceHome)
    const previous = await loadState(this.statePath)
    const sessions: AgentSessionView[] = []
    for (const thread of inventory.threads) {
      const migrationSessionId = `session-${thread.threadId}`
      let migrated: AgentSessionView['migrated'] = 'new'
      try {
        migrated = await this.ctx.sessionPersistence.stat(migrationSessionId) === undefined ? 'new' : 'existing'
      } catch {
        migrated = 'unavailable'
      }
      const project = projectOfThread(inventory, thread)
      sessions.push({
        threadId: thread.threadId,
        migrationSessionId,
        title: thread.title,
        cwd: thread.cwd,
        ...(thread.projectId === undefined ? {} : { projectId: thread.projectId }),
        projectName: project?.name ?? basename(thread.cwd) ?? thread.cwd,
        createdAtMs: thread.createdAtMs,
        updatedAtMs: thread.updatedAtMs,
        ...(thread.model === undefined ? {} : { model: thread.model }),
        ...(thread.modelProvider === undefined ? {} : { modelProvider: thread.modelProvider }),
        running: thread.runningTurns > 0,
        runningTurns: thread.runningTurns,
        migrated,
      })
    }
    const current = new Set(sessions.map((session) => session.threadId))
    const droppedSessions = Object.values(previous.threads)
      .filter((thread) => !current.has(thread.threadId))
      .map((thread) => ({
        threadId: thread.threadId,
        title: thread.title,
        migratedSessionId: thread.migrationSessionId,
      }))
    const registeredPaths = new Set(this.ctx.workspaceRegistry.list().map((workspace) => workspace.path))
    const projects: AgentProjectView[] = inventory.projects.map((project) => ({
      projectId: project.projectId,
      name: project.name,
      roots: project.roots,
      sessionCount: inventory.threads.filter((thread) => thread.projectId === project.projectId).length,
      existingWorkspaces: project.roots.filter((root) => registeredPaths.has(root)).length,
    }))
    return {
      provider: 'codex',
      providerLabel: 'Codex',
      generatedAt: new Date().toISOString(),
      sourceHome: inventory.sourceHome,
      appHomeVariable: 'DSH_HOME',
      criterion: CODEX_SOURCE_CRITERION,
      projects,
      sessions,
      counts: {
        projects: projects.length,
        unarchivedSessions: sessions.length,
        runningSessions: sessions.filter((session) => session.running).length,
        migratedSessions: sessions.filter((session) => session.migrated === 'existing').length,
        pendingSessions: sessions.filter((session) => session.migrated === 'new').length,
        droppedSessions: droppedSessions.length,
      },
      droppedSessions,
    }
  }

  async migrate(request: AgentMigrationRequest = {}): Promise<AgentMigrationReport> {
    const startedAt = new Date().toISOString()
    const dryRun = request.dryRun === true
    const inventory = readCodexInventory(this.sourceHome)
    const wantedProjects = request.projectIds === undefined ? undefined : new Set(request.projectIds)
    const selectedProjects = wantedProjects === undefined
      ? inventory.projects
      : inventory.projects.filter((project) => wantedProjects.has(project.projectId))
    const projectResults = await migrateProjectWorkspaces(this.ctx, selectedProjects, dryRun)
    const wanted = request.threadIds === undefined ? undefined : new Set(request.threadIds)
    const selected = wanted === undefined
      ? inventory.threads
      : inventory.threads.filter((thread) => wanted.has(thread.threadId))
    const results: AgentMigrationSessionResult[] = []

    for (const thread of selected) {
      const content = readCodexThreadContent(inventory, thread.threadId)
      if (content === undefined) {
        results.push(migrationResult(thread, 'failed', { error: '会话已不在固定口径内' }))
        continue
      }
      let converted: ConvertedCodexThread
      try {
        converted = convertCodexThread(thread, content.items, content.turns)
        validateConvertedThread(converted)
      } catch (error) {
        results.push(migrationResult(thread, 'invalid', { error: error instanceof Error ? error.message : String(error) }))
        continue
      }
      if (!hasModelVisibleContent(converted.events)) {
        results.push(migrationResult(thread, 'empty-source', { events: converted.events.length }))
        continue
      }
      const canonical = await canonicalPath(thread.cwd)
      if (canonical === undefined) {
        results.push(migrationResult(thread, 'missing-cwd', { error: `目录不存在：${thread.cwd}` }))
        continue
      }
      try {
        const existing = await this.ctx.sessionPersistence.stat(converted.id)
        if (existing === undefined) {
          if (dryRun) {
            results.push(migrationResult(thread, 'would-create', {
              events: converted.events.length,
              workspacePath: canonical,
            }))
            continue
          }
          const handle = await this.ctx.sessionPersistence.create(converted.header)
          try {
            await handle.append(converted.events)
            await handle.flush()
          } finally {
            await handle.close()
          }
          const workspace = await ensureSessionWorkspace(this.ctx, inventory, thread, canonical, false)
          if (workspace === undefined) throw new Error('无法登记会话工作区')
          await workspace.attachSession(converted.id)
          results.push(migrationResult(thread, 'created', {
            events: converted.events.length,
            workspacePath: canonical,
          }))
          continue
        }

        const workspace = await ensureSessionWorkspace(this.ctx, inventory, thread, canonical, false)
        if (workspace === undefined) throw new Error('无法登记会话工作区')
        await workspace.attachSession(converted.id)
        const locationPath = existing.location?.path
        if (locationPath === undefined) throw new Error('当前会话存储未提供可更新文件位置')
        const payload = encodedForExisting(converted, locationPath)
        const currentBytes = await readFile(locationPath)
        if (sha256(payload) === sha256(currentBytes)) {
          results.push(migrationResult(thread, 'unchanged', {
            events: converted.events.length,
            workspacePath: canonical,
          }))
          continue
        }
        if (dryRun) {
          results.push(migrationResult(thread, 'would-update', {
            events: converted.events.length,
            workspacePath: canonical,
          }))
          continue
        }
        if (this.ctx.sessions?.get(converted.id) !== undefined) {
          results.push(migrationResult(thread, 'live-session', {
            events: converted.events.length,
            workspacePath: canonical,
            error: '该会话正在 Buddy 中打开；关闭会话后再同步内容',
          }))
          continue
        }
        await replaceExistingArtifact(locationPath, payload)
        results.push(migrationResult(thread, 'updated', {
          events: converted.events.length,
          workspacePath: canonical,
        }))
      } catch (error) {
        results.push(migrationResult(thread, 'failed', {
          events: converted.events.length,
          error: error instanceof Error ? error.message : String(error),
        }))
      }
    }

    const previous = await loadState(this.statePath)
    if (!dryRun) {
      const threads: PersistedMigrationState['threads'] = Object.fromEntries(inventory.threads.map((thread) => [
        thread.threadId,
        {
          threadId: thread.threadId,
          migrationSessionId: `session-${thread.threadId}`,
          title: thread.title,
        },
      ]))
      await saveState(this.statePath, { version: 1, lastRunAt: new Date().toISOString(), threads })
    }
    const finishedAt = new Date().toISOString()
    const created = results.filter((result) => result.status === 'created' || result.status === 'would-create').length
    const updated = results.filter((result) => result.status === 'updated' || result.status === 'would-update').length
    const unchanged = results.filter((result) => result.status === 'unchanged').length
    const workspaceResults = projectResults.flatMap((project) => project.workspaces)
    const workspaceCreated = workspaceResults.filter((workspace) => workspace.status === 'created' || workspace.status === 'would-create').length
    const workspaceExisting = workspaceResults.filter((workspace) => workspace.status === 'existing').length
    const workspaceSkipped = workspaceResults.filter((workspace) => workspace.status === 'missing-cwd').length
    const workspaceFailed = workspaceResults.filter((workspace) => workspace.status === 'failed').length
    const skippedStatuses = new Set<AgentMigrationResultStatus>([
      'empty-source', 'missing-cwd', 'live-session',
    ])
    const skipped = results.filter((result) => skippedStatuses.has(result.status)).length
    const failed = results.filter((result) => result.status === 'invalid' || result.status === 'failed').length
    const stillRunning = inventory.threads
      .filter((thread) => thread.runningTurns > 0)
      .map((thread) => ({ threadId: thread.threadId, title: thread.title }))
    const current = new Set(inventory.threads.map((thread) => thread.threadId))
    const droppedSessions = Object.values(previous.threads)
      .filter((thread) => !current.has(thread.threadId))
      .map((thread) => ({
        threadId: thread.threadId,
        title: thread.title,
        migratedSessionId: thread.migrationSessionId,
      }))
    const newCount = created
    const updateCount = updated
    const summary = [
      `${dryRun ? '预览工作区' : '工作区'}：新增 ${workspaceCreated} / 已有 ${workspaceExisting} / 跳过 ${workspaceSkipped} / 失败 ${workspaceFailed}`,
      `${dryRun ? '预览会话' : '会话'}：新增 ${newCount} / 更新 ${updateCount} / 无变化 ${unchanged} / 跳过 ${skipped} / 失败 ${failed}`,
      stillRunning.length === 0
        ? '仍在 Codex 侧运行的会话 0 条'
        : `仍在 Codex 侧运行的会话 ${stillRunning.length} 条：${stillRunning.map((thread) => thread.title).join('、')}`,
      droppedSessions.length === 0
        ? '口径外会话 0 条'
        : `口径外会话 ${droppedSessions.length} 条（已迁移副本保留，不删除）`,
      ...(!dryRun && created > 0 ? ['已新增会话；完全退出并重新打开有风 Buddy 后可在侧边栏看到'] : []),
    ]
    return {
      provider: 'codex',
      dryRun,
      startedAt,
      finishedAt,
      counts: { created, updated, unchanged, skipped, failed },
      workspaceCounts: { created: workspaceCreated, existing: workspaceExisting, skipped: workspaceSkipped, failed: workspaceFailed },
      projectResults,
      results,
      stillRunning,
      droppedSessions,
      summary,
      restartRequired: !dryRun && created > 0,
    }
  }
}
