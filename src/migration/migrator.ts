/** Multi-provider migration orchestration over live DSH workspace/session services. */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import {
  AGENT_PROVIDER_IDS,
  type AgentMigrationProjectResult,
  type AgentMigrationReport,
  type AgentMigrationRequest,
  type AgentMigrationResultStatus,
  type AgentMigrationScan,
  type AgentMigrationSessionResult,
  type AgentMigrationWorkspaceResult,
  type AgentProjectView,
  type AgentProviderId,
  type AgentProviderScan,
  type AgentSessionView,
} from '../contracts.ts'
import { createAgentProviderContext } from '../providers/contexts.ts'
import {
  isAgentProviderId,
  migrationSessionId as sessionIdFor,
  providerLabel,
  providerStateFileName,
  resolveProviderSourceHome,
} from '../providers/registry.ts'
import type {
  AgentProviderInventoryData,
  AgentProviderProjectRecord,
  AgentProviderSessionRecord,
} from '../providers/types.ts'
import {
  hasModelVisibleContent,
  validateConvertedSession,
  type ConvertedAgentSession,
} from './session.ts'

interface PersistenceSnapshotLike {
  readonly location?: { readonly path?: string }
}

interface SessionHandleLike {
  append(events: readonly unknown[]): Promise<void>
  flush(): Promise<void>
  close(): Promise<void>
}

interface SessionReadHandleLike {
  read(): Promise<{ readonly events: readonly unknown[] }>
  close(): Promise<void>
}

interface SessionPersistenceLike {
  stat(id: string): Promise<PersistenceSnapshotLike | undefined>
  create(header: unknown): Promise<SessionHandleLike>
  open?(id: string, access: 'read'): Promise<SessionReadHandleLike>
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

interface SessionLogSnapshotLike {
  readonly session: unknown
  readonly inheritedEventCount: unknown
  readonly events: readonly unknown[]
}

interface SessionQueryLike {
  readSession(id: string): Promise<SessionLogSnapshotLike>
}

interface SessionProjectionCacheLike {
  cachedSnapshot(meta: unknown): unknown
  coldSnapshot(meta: unknown, inheritedEventCount: unknown, events: readonly unknown[]): unknown
}

export interface MigratorContext {
  readonly sessionPersistence: SessionPersistenceLike
  readonly workspaceRegistry: WorkspaceRegistryLike
  readonly sessions?: LiveSessionsLike
  readonly sessionQuery?: SessionQueryLike
  readonly sessionProjectionCache?: SessionProjectionCacheLike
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

export function agentMigrationStatePath(
  env: NodeJS.ProcessEnv = process.env,
  provider: AgentProviderId = 'codex',
): string {
  return join(resolveApplicationHome(env), 'agent-migration', providerStateFileName(provider))
}

async function canonicalPath(path: string): Promise<string | undefined> {
  try {
    const value = await realpath(path)
    return (await stat(value)).isDirectory() ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * Create the listing projection used by the sidebar without opening the
 * migrated Session as a live Agent. This is deliberately best-effort: the
 * durable Session log is the source of truth, while the projection cache only
 * supplies the title and list metadata immediately after migration.
 */
async function ensureSessionProjection(ctx: MigratorContext, header: unknown): Promise<void> {
  const cache = ctx.sessionProjectionCache
  if (cache === undefined) return
  try {
    if (cache.cachedSnapshot(header) !== undefined) return
    const query = ctx.sessionQuery
    if (query === undefined) return
    const id = (header as { readonly id?: unknown }).id
    if (typeof id !== 'string' || id === '') return
    const snapshot = await query.readSession(id)
    await cache.coldSnapshot(snapshot.session, snapshot.inheritedEventCount, snapshot.events)
  } catch (error) {
    console.warn(`[agent-migration] 会话列表投影生成失败：${String(error)}`)
  }
}

function eventBody(converted: ConvertedAgentSession, compressed: boolean): Buffer {
  const physicalHeader = { type: 'session', ...converted.header }
  const header = `${JSON.stringify(physicalHeader)}\n`
  const body = `${converted.events.map((event) => JSON.stringify(event)).join('\n')}\n`
  if (!compressed) return Buffer.from(header + body, 'utf8')
  return Buffer.concat([
    zstdCompressSync(Buffer.from(header, 'utf8')),
    zstdCompressSync(Buffer.from(body, 'utf8')),
  ])
}

function encodedForExisting(converted: ConvertedAgentSession, locationPath: string): Buffer {
  return eventBody(converted, locationPath.endsWith('.zstd'))
}

/**
 * Compare the stored logical event log instead of raw compressed bytes: the
 * persistence backend writes zstd frames with its own framing options, so byte
 * equality would report false updates for sessions this plugin just created.
 */
async function storedSessionMatches(
  persistence: SessionPersistenceLike,
  converted: ConvertedAgentSession,
  locationPath: string,
): Promise<boolean> {
  if (typeof persistence.open === 'function') {
    try {
      const handle = await persistence.open(converted.id, 'read')
      try {
        const stored = await handle.read()
        return JSON.stringify(stored.events) === JSON.stringify(converted.events)
      } finally {
        await handle.close()
      }
    } catch {
      // Fall back to raw byte comparison when a read handle cannot be opened.
    }
  }
  const payload = encodedForExisting(converted, locationPath)
  return sha256(payload) === sha256(await readFile(locationPath))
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
  provider: AgentProviderId,
  session: AgentProviderSessionRecord,
  status: AgentMigrationResultStatus,
  extra: Omit<AgentMigrationSessionResult, 'threadId' | 'migrationSessionId' | 'title' | 'status'> = {},
): AgentMigrationSessionResult {
  return {
    threadId: session.threadId,
    migrationSessionId: sessionIdFor(provider, session.threadId),
    title: session.title,
    status,
    ...extra,
  }
}

interface CanonicalProjectRoot {
  readonly raw: string
  readonly canonical?: string
}

interface CanonicalProject {
  readonly project: AgentProviderProjectRecord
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
  projects: readonly AgentProviderProjectRecord[],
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
  project: AgentProviderProjectRecord,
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

async function registeredCanonicalPaths(ctx: MigratorContext): Promise<ReadonlySet<string>> {
  const paths = new Set<string>()
  for (const workspace of ctx.workspaceRegistry.list()) {
    paths.add(await canonicalPath(workspace.path) ?? workspace.path)
  }
  return paths
}

async function findWorkspace(ctx: MigratorContext, canonical: string): Promise<WorkspaceLike | undefined> {
  for (const workspace of ctx.workspaceRegistry.list()) {
    if (workspace.path === canonical) return workspace
    if (await canonicalPath(workspace.path) === canonical) return workspace
  }
  return undefined
}

async function migrateProjectWorkspaces(
  ctx: MigratorContext,
  projects: readonly AgentProviderProjectRecord[],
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
  const known = new Set(await registeredCanonicalPaths(ctx))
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
        known.add(await canonicalPath(workspace.path) ?? workspace.path)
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

async function sessionWorkspaceTitle(
  project: AgentProviderProjectRecord | undefined,
  canonical: string,
): Promise<string> {
  if (project === undefined) return basename(canonical) || canonical
  const firstRoot = project.roots[0]
  const firstCanonical = firstRoot === undefined ? undefined : await canonicalPath(firstRoot)
  return firstCanonical === canonical ? project.name : `${project.name} · ${basename(canonical)}`
}

async function ensureSessionWorkspace(
  ctx: MigratorContext,
  inventory: AgentProviderInventoryData,
  session: AgentProviderSessionRecord,
  canonical: string,
  dryRun: boolean,
): Promise<WorkspaceLike | undefined> {
  const existing = await findWorkspace(ctx, canonical)
  if (existing !== undefined) return existing
  if (dryRun) return undefined
  const project = session.projectId === undefined
    ? undefined
    : inventory.projects.find((candidate) => candidate.projectId === session.projectId)
  return ctx.workspaceRegistry.create(canonical, await sessionWorkspaceTitle(project, canonical))
}

function effectiveSkipReason(session: AgentProviderSessionRecord): string | undefined {
  if (session.skipReason !== undefined) return session.skipReason
  if (!session.contentAvailable) return '未找到可迁移的本地会话正文'
  if (session.cwd === '') return '未找到会话关联的项目目录'
  return undefined
}

async function scanProvider(
  ctx: MigratorContext,
  context: ReturnType<typeof createAgentProviderContext>,
  statePath: string,
): Promise<AgentProviderScan> {
  const inventory = context.inventory
  const previous = await loadState(statePath)
  const registered = await registeredCanonicalPaths(ctx)

  const projects: AgentProjectView[] = await Promise.all(inventory.projects.map(async (project) => {
    const canonicalRoots = await Promise.all(project.roots.map(async (root) => await canonicalPath(root) ?? root))
    return {
      projectId: project.projectId,
      name: project.name,
      roots: project.roots,
      sessionCount: inventory.sessions.filter((session) => session.projectId === project.projectId).length,
      existingWorkspaces: canonicalRoots.filter((root) => registered.has(root)).length,
    }
  }))

  const sessions: AgentSessionView[] = []
  for (const session of inventory.sessions) {
    const migrationSessionId = sessionIdFor(inventory.provider, session.threadId)
    let migrated: AgentSessionView['migrated'] = 'new'
    try {
      migrated = await ctx.sessionPersistence.stat(migrationSessionId) === undefined ? 'new' : 'existing'
    } catch {
      migrated = 'unavailable'
    }
    const skipReason = effectiveSkipReason(session)
    const migratable = session.contentAvailable && session.cwd !== '' && skipReason === undefined
    sessions.push({
      threadId: session.threadId,
      migrationSessionId,
      title: session.title,
      cwd: session.cwd,
      ...(session.projectId === undefined ? {} : { projectId: session.projectId }),
      projectName: session.projectName,
      createdAtMs: session.createdAtMs,
      updatedAtMs: session.updatedAtMs,
      ...(session.model === undefined ? {} : { model: session.model }),
      ...(session.modelProvider === undefined ? {} : { modelProvider: session.modelProvider }),
      running: session.running,
      runningTurns: session.runningTurns,
      migrated,
      migratable,
      ...(skipReason === undefined ? {} : { skipReason }),
    })
  }

  const current = new Set(inventory.sessions.map((session) => session.threadId))
  const droppedSessions = Object.values(previous.threads)
    .filter((thread) => !current.has(thread.threadId))
    .map((thread) => ({
      threadId: thread.threadId,
      title: thread.title,
      migratedSessionId: thread.migrationSessionId,
    }))

  return {
    provider: inventory.provider,
    providerLabel: inventory.providerLabel,
    availability: inventory.availability,
    statusMessage: inventory.statusMessage,
    sourceHome: inventory.sourceHome,
    criterion: inventory.criterion,
    description: inventory.description,
    ...(inventory.notice === undefined ? {} : { notice: inventory.notice }),
    projects,
    sessions,
    unsupportedSessions: inventory.unsupportedSessions,
    counts: {
      projects: projects.length,
      unarchivedSessions: sessions.length,
      migratableSessions: sessions.filter((session) => session.migratable).length,
      runningSessions: sessions.filter((session) => session.running).length,
      migratedSessions: sessions.filter((session) => session.migrated === 'existing').length,
      pendingSessions: sessions.filter((session) => session.migrated === 'new' && session.migratable).length,
      skippedSessions: sessions.filter((session) => !session.migratable).length,
      droppedSessions: droppedSessions.length,
    },
    droppedSessions,
  }
}

export interface AgentMigrationServiceConfig {
  readonly defaultProvider?: AgentProviderId
  readonly sourceHomes?: Partial<Record<AgentProviderId, string>>
  readonly statePaths?: Partial<Record<AgentProviderId, string>>
  readonly env?: NodeJS.ProcessEnv
}

export class AgentMigrationService {
  private readonly ctx: MigratorContext
  private readonly defaultProvider: AgentProviderId
  private readonly sourceHomes: Partial<Record<AgentProviderId, string>>
  private readonly statePaths: Partial<Record<AgentProviderId, string>>
  private readonly env: NodeJS.ProcessEnv

  constructor(ctx: MigratorContext, config?: AgentMigrationServiceConfig)
  constructor(ctx: MigratorContext, sourceHome?: string, statePath?: string, defaultProvider?: AgentProviderId)
  constructor(
    ctx: MigratorContext,
    configOrSourceHome?: AgentMigrationServiceConfig | string,
    legacyStatePath?: string,
    legacyProvider: AgentProviderId = 'codex',
  ) {
    this.ctx = ctx
    if (typeof configOrSourceHome === 'object' && configOrSourceHome !== null) {
      this.defaultProvider = configOrSourceHome.defaultProvider ?? 'codex'
      this.sourceHomes = { ...(configOrSourceHome.sourceHomes ?? {}) }
      this.statePaths = { ...(configOrSourceHome.statePaths ?? {}) }
      this.env = configOrSourceHome.env ?? process.env
    } else {
      this.defaultProvider = legacyProvider
      this.sourceHomes = configOrSourceHome === undefined ? {} : { [legacyProvider]: configOrSourceHome }
      this.statePaths = legacyStatePath === undefined ? {} : { [legacyProvider]: legacyStatePath }
      this.env = process.env
    }
  }

  private sourceHomeFor(provider: AgentProviderId): string {
    const override = this.sourceHomes[provider]
    if (override !== undefined) return override
    return resolveProviderSourceHome(provider, this.env)
  }

  private statePathFor(provider: AgentProviderId): string {
    const override = this.statePaths[provider]
    if (override !== undefined) return override
    return agentMigrationStatePath(this.env, provider)
  }

  async scan(): Promise<AgentMigrationScan> {
    const providers: AgentProviderScan[] = []
    for (const provider of AGENT_PROVIDER_IDS) {
      const sourceHome = this.sourceHomeFor(provider)
      const context = createAgentProviderContext(provider, sourceHome)
      providers.push(await scanProvider(this.ctx, context, this.statePathFor(provider)))
    }
    return {
      generatedAt: new Date().toISOString(),
      targetHome: resolveApplicationHome(this.env),
      appHomeVariable: 'DSH_HOME',
      providers,
    }
  }

  async migrate(request: AgentMigrationRequest = {}): Promise<AgentMigrationReport> {
    const requestedProvider: unknown = request.provider ?? this.defaultProvider
    if (!isAgentProviderId(requestedProvider)) {
      throw Object.assign(new Error('未知的迁移来源'), { statusCode: 400, code: 'invalid-provider' })
    }
    const provider = requestedProvider
    const label = providerLabel(provider)
    const startedAt = new Date().toISOString()
    const dryRun = request.dryRun === true
    const sourceHome = this.sourceHomeFor(provider)
    const statePath = this.statePathFor(provider)
    const context = createAgentProviderContext(provider, sourceHome)
    const inventory = context.inventory
    const wantedProjects = request.projectIds === undefined ? undefined : new Set(request.projectIds)
    const selectedProjects = wantedProjects === undefined
      ? inventory.projects
      : inventory.projects.filter((project) => wantedProjects.has(project.projectId))
    const projectResults = await migrateProjectWorkspaces(this.ctx, selectedProjects, dryRun)
    const wanted = request.threadIds === undefined ? undefined : new Set(request.threadIds)
    const selected = wanted === undefined
      ? inventory.sessions
      : inventory.sessions.filter((session) => wanted.has(session.threadId))
    const results: AgentMigrationSessionResult[] = []

    for (const session of selected) {
      const migrationId = sessionIdFor(provider, session.threadId)
      if (!session.contentAvailable) {
        results.push(migrationResult(provider, session, 'empty-source', {
          error: session.skipReason ?? '未找到可迁移的本地会话正文',
        }))
        continue
      }
      const canonical = session.cwd === '' ? undefined : await canonicalPath(session.cwd)
      if (canonical === undefined) {
        results.push(migrationResult(provider, session, 'missing-cwd', {
          error: session.skipReason ?? (session.cwd === '' ? '未找到会话关联的项目目录' : `目录不存在：${session.cwd}`),
        }))
        continue
      }
      const loaded = context.loadSession(session.threadId)
      if (loaded.kind === 'empty') {
        results.push(migrationResult(provider, session, 'empty-source', {
          error: loaded.reason ?? '会话没有可迁移内容',
        }))
        continue
      }
      let converted: ConvertedAgentSession
      try {
        converted = loaded.converted
        if (converted.id !== migrationId) throw new Error('会话标识与来源不匹配')
        validateConvertedSession(converted)
      } catch (error) {
        results.push(migrationResult(provider, session, 'invalid', {
          error: error instanceof Error ? error.message : String(error),
        }))
        continue
      }
      if (!hasModelVisibleContent(converted.events)) {
        results.push(migrationResult(provider, session, 'empty-source', { events: converted.events.length }))
        continue
      }

      try {
        const existing = await this.ctx.sessionPersistence.stat(converted.id)
        if (existing === undefined) {
          if (dryRun) {
            results.push(migrationResult(provider, session, 'would-create', {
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
          const workspace = await ensureSessionWorkspace(this.ctx, inventory, session, canonical, false)
          if (workspace === undefined) throw new Error('无法登记会话工作区')
          await workspace.attachSession(converted.id)
          await ensureSessionProjection(this.ctx, converted.header)
          results.push(migrationResult(provider, session, 'created', {
            events: converted.events.length,
            workspacePath: canonical,
          }))
          continue
        }

        const workspace = await ensureSessionWorkspace(this.ctx, inventory, session, canonical, false)
        if (workspace === undefined) throw new Error('无法登记会话工作区')
        await workspace.attachSession(converted.id)
        const locationPath = existing.location?.path
        if (locationPath === undefined) throw new Error('当前会话存储未提供可更新文件位置')
        if (await storedSessionMatches(this.ctx.sessionPersistence, converted, locationPath)) {
          await ensureSessionProjection(this.ctx, converted.header)
          results.push(migrationResult(provider, session, 'unchanged', {
            events: converted.events.length,
            workspacePath: canonical,
          }))
          continue
        }
        if (dryRun) {
          results.push(migrationResult(provider, session, 'would-update', {
            events: converted.events.length,
            workspacePath: canonical,
          }))
          continue
        }
        if (this.ctx.sessions?.get(converted.id) !== undefined) {
          results.push(migrationResult(provider, session, 'live-session', {
            events: converted.events.length,
            workspacePath: canonical,
            error: '该会话正在 Buddy 中打开；关闭会话后再同步内容',
          }))
          continue
        }
        await replaceExistingArtifact(locationPath, encodedForExisting(converted, locationPath))
        await ensureSessionProjection(this.ctx, converted.header)
        results.push(migrationResult(provider, session, 'updated', {
          events: converted.events.length,
          workspacePath: canonical,
        }))
      } catch (error) {
        results.push(migrationResult(provider, session, 'failed', {
          events: converted.events.length,
          error: error instanceof Error ? error.message : String(error),
        }))
      }
    }

    const previous = await loadState(statePath)
    if (!dryRun) {
      const threads: PersistedMigrationState['threads'] = Object.fromEntries(inventory.sessions.map((session) => [
        session.threadId,
        {
          threadId: session.threadId,
          migrationSessionId: sessionIdFor(provider, session.threadId),
          title: session.title,
        },
      ]))
      await saveState(statePath, { version: 1, lastRunAt: new Date().toISOString(), threads })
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
    const skippedStatuses = new Set<AgentMigrationResultStatus>(['empty-source', 'missing-cwd', 'live-session'])
    const skipped = results.filter((result) => skippedStatuses.has(result.status)).length
    const failed = results.filter((result) => result.status === 'invalid' || result.status === 'failed').length
    const emptySource = results.filter((result) => result.status === 'empty-source').length
    const missingCwd = results.filter((result) => result.status === 'missing-cwd').length
    const liveSessions = results.filter((result) => result.status === 'live-session').length
    const stillRunning = inventory.sessions
      .filter((session) => session.running)
      .map((session) => ({ threadId: session.threadId, title: session.title }))
    const current = new Set(inventory.sessions.map((session) => session.threadId))
    const droppedSessions = Object.values(previous.threads)
      .filter((thread) => !current.has(thread.threadId))
      .map((thread) => ({
        threadId: thread.threadId,
        title: thread.title,
        migratedSessionId: thread.migrationSessionId,
      }))
    const summary = [
      `${dryRun ? '预览工作区' : '工作区'}：新增 ${workspaceCreated} / 已有 ${workspaceExisting} / 跳过 ${workspaceSkipped} / 失败 ${workspaceFailed}`,
      `${dryRun ? '预览会话' : '会话'}：新增 ${created} / 更新 ${updated} / 无变化 ${unchanged} / 跳过 ${skipped} / 失败 ${failed}`,
      ...(skipped > 0
        ? [`跳过原因：无有效内容 ${emptySource} / 目录缺失 ${missingCwd} / Buddy 中正在打开 ${liveSessions}`]
        : []),
      stillRunning.length === 0
        ? `仍在 ${label} 侧运行的会话 0 条`
        : `仍在 ${label} 侧运行的会话 ${stillRunning.length} 条：${stillRunning.map((session) => session.title).join('、')}`,
      droppedSessions.length === 0
        ? '口径外会话 0 条'
        : `口径外会话 ${droppedSessions.length} 条（已迁移副本保留，不删除）`,
      ...(!dryRun && results.length > 0 ? ['会话列表已刷新；无需重启 Buddy'] : []),
    ]
    return {
      provider,
      providerLabel: label,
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
      restartRequired: false,
    }
  }
}
