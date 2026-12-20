/** Read-only native DSH Desktop inventory based on workspace.json and session.v4 logs. */

import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join, normalize, resolve } from 'node:path'
import type { AgentUnsupportedSessionView } from '../contracts.ts'
import type { AgentProviderProjectRecord, AgentProviderSessionRecord } from '../providers/types.ts'
import {
  fileUpdatedAt,
  readNativeDshLog,
  recordOf,
  stringValue,
  summarizeNativeDshLog,
} from './events.ts'

export const DSH_DESKTOP_SOURCE_CRITERION = 'workspace.json 归档索引之外的 DSH 原生本地项目与会话；兼容 session.v4 和旧版 session 日志'

export interface DshDesktopSessionRecord extends AgentProviderSessionRecord {
  readonly sessionPath: string
  readonly sessionDir: string
  readonly formatVersion: number
}

export interface DshDesktopInventory {
  readonly sourceHome: string
  readonly workspacePath: string
  readonly availability: 'ready' | 'no-data'
  readonly statusMessage: string
  readonly notice?: string
  readonly projects: readonly AgentProviderProjectRecord[]
  readonly sessions: readonly DshDesktopSessionRecord[]
  readonly unsupportedSessions: readonly AgentUnsupportedSessionView[]
}

interface RegisteredWorkspace {
  readonly id: string
  readonly path: string
  readonly title: string
  readonly sessionIds: readonly string[]
  readonly position: number
}

interface WorkspaceIndex {
  readonly archivedSessionIds: ReadonlySet<string>
  readonly workspaces: readonly RegisteredWorkspace[]
}

function stableId(prefix: string, value: string): string {
  return `${prefix}-${createHash('sha1').update(value).digest('hex').slice(0, 12)}`
}

function canonicalKey(path: string): string {
  return normalize(resolve(path))
}

function titleFromText(value: string, fallback: string): string {
  const text = value.replace(/\s+/gu, ' ').trim()
  if (text === '') return fallback
  return text.length > 64 ? `${text.slice(0, 64)}…` : text
}

function stringArray(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '').map((entry) => entry.trim())
    : []
}

function readWorkspaceIndex(path: string): WorkspaceIndex {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
  const root = recordOf(parsed)
  const global = recordOf(root.global)
  const tables = recordOf(root.tables)
  const workspaces = recordOf(tables.workspaces)
  const workspaceIds = stringArray(global.workspaceIds)
  const ids = [...workspaceIds, ...Object.keys(workspaces).filter((id) => !workspaceIds.includes(id))]
  const records: RegisteredWorkspace[] = []
  for (const [position, id] of ids.entries()) {
    const entry = recordOf(workspaces[id])
    const workspacePath = stringValue(entry.path)
    if (workspacePath === '') continue
    records.push({
      id,
      path: workspacePath,
      title: stringValue(entry.title) || basename(workspacePath) || workspacePath,
      sessionIds: stringArray(entry.sessionIds),
      position,
    })
  }
  return {
    archivedSessionIds: new Set(stringArray(global.archivedSessionIds)),
    workspaces: records,
  }
}

interface SessionArtifact {
  readonly path: string
  readonly version: number
  readonly updatedAtMs: number
}

function sessionArtifact(directory: string): SessionArtifact | undefined {
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return undefined
  }
  const candidates: SessionArtifact[] = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const match = /^session(?:\.v(\d+))?\.jsonl(?:\.zstd)?$/u.exec(entry.name)
    if (match === null) continue
    const path = join(directory, entry.name)
    candidates.push({
      path,
      version: match[1] === undefined ? 0 : Number(match[1]),
      updatedAtMs: fileUpdatedAt(path),
    })
  }
  return candidates.sort((left, right) => right.version - left.version || right.updatedAtMs - left.updatedAtMs)[0]
}

function childDirectories(directory: string): readonly string[] {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => join(directory, entry.name))
  } catch {
    return []
  }
}

function chooseProject(
  threadId: string,
  cwd: string,
  registered: readonly AgentProviderProjectRecord[],
  workspaceBySession: ReadonlyMap<string, AgentProviderProjectRecord>,
  workspaceByPath: ReadonlyMap<string, AgentProviderProjectRecord>,
): AgentProviderProjectRecord | undefined {
  return workspaceBySession.get(threadId)
    ?? (cwd === '' ? undefined : workspaceByPath.get(canonicalKey(cwd)))
    ?? (cwd === '' ? undefined : registered.find((project) => project.roots.some((root) => canonicalKey(root) === canonicalKey(cwd))))
}

/** Build the native DSH inventory while excluding every archivedSessionIds entry. */
export function readDshDesktopInventory(sourceHome: string): DshDesktopInventory {
  const workspacePath = join(sourceHome, 'storages', 'workspace.json')
  if (!existsSync(workspacePath)) {
    return {
      sourceHome,
      workspacePath,
      availability: 'no-data',
      statusMessage: '已找到 DSH Desktop 数据目录，但缺少 workspace.json；无法可靠区分归档会话，因此不执行扫描。',
      projects: [],
      sessions: [],
      unsupportedSessions: [],
    }
  }

  const index = readWorkspaceIndex(workspacePath)
  const projectsById = new Map<string, AgentProviderProjectRecord>()
  for (const workspace of index.workspaces) {
    projectsById.set(workspace.id, {
      projectId: workspace.id,
      name: workspace.title,
      roots: [workspace.path],
      position: workspace.position,
    })
  }
  const registered = [...projectsById.values()]
  const workspaceBySession = new Map<string, AgentProviderProjectRecord>()
  const workspaceByPath = new Map<string, AgentProviderProjectRecord>()
  for (const workspace of index.workspaces) {
    const project = projectsById.get(workspace.id)
    if (project === undefined) continue
    workspaceByPath.set(canonicalKey(workspace.path), project)
    for (const sessionId of workspace.sessionIds) workspaceBySession.set(sessionId, project)
  }

  const synthetic = new Map<string, AgentProviderProjectRecord>()
  const sessionsById = new Map<string, DshDesktopSessionRecord>()
  const unsupportedSessions: AgentUnsupportedSessionView[] = []
  let archivedMatched = 0

  for (const rootDirectory of childDirectories(join(sourceHome, 'sessions'))) {
    for (const sessionDir of childDirectories(rootDirectory)) {
      const directoryId = basename(sessionDir)
      if (index.archivedSessionIds.has(directoryId)) {
        archivedMatched += 1
        continue
      }
      const artifact = sessionArtifact(sessionDir)
      if (artifact === undefined) continue
      try {
        const log = readNativeDshLog(artifact.path)
        if (index.archivedSessionIds.has(log.header.id)) {
          archivedMatched += 1
          continue
        }
        if (log.header.version < 0 || log.header.version > 4) {
          unsupportedSessions.push({
            threadId: log.header.id,
            title: `不支持的会话格式 v${log.header.version}`,
            reason: `原生会话格式版本 ${log.header.version} 尚未验证，未迁移`,
            ...(log.header.cwd === '' ? {} : { cwd: log.header.cwd }),
          })
          continue
        }
        const summary = summarizeNativeDshLog(log, statSync(artifact.path).mtimeMs)
        const cwd = log.header.cwd
        let project = chooseProject(log.header.id, cwd, registered, workspaceBySession, workspaceByPath)
        if (project === undefined && cwd !== '') {
          const projectId = stableId('dsh-folder', canonicalKey(cwd))
          project = synthetic.get(projectId) ?? {
            projectId,
            name: basename(cwd) || cwd,
            roots: [cwd],
            position: registered.length + synthetic.size,
          }
          synthetic.set(projectId, project)
        }
        const skipReason = cwd === ''
          ? '未找到会话关联的项目目录'
          : !summary.visibleContent
            ? '会话中没有可迁移的用户、助手或工具内容'
            : undefined
        const record: DshDesktopSessionRecord = {
          threadId: log.header.id,
          title: titleFromText(summary.title || summary.firstUserText, `未命名会话 ${log.header.id.slice(-8)}`),
          cwd,
          ...(project === undefined ? { projectName: '未归属项目' } : { projectId: project.projectId, projectName: project.name }),
          createdAtMs: summary.createdAtMs,
          updatedAtMs: summary.updatedAtMs,
          ...(summary.model === undefined ? {} : { model: summary.model }),
          ...(summary.modelProvider === undefined ? {} : { modelProvider: summary.modelProvider }),
          running: summary.runningTurns > 0,
          runningTurns: summary.runningTurns,
          contentAvailable: summary.visibleContent,
          ...(skipReason === undefined ? {} : { skipReason }),
          sessionPath: artifact.path,
          sessionDir,
          formatVersion: log.header.version,
        }
        const previous = sessionsById.get(record.threadId)
        if (previous === undefined || record.formatVersion > previous.formatVersion || record.updatedAtMs > previous.updatedAtMs) {
          sessionsById.set(record.threadId, record)
        }
      } catch (error) {
        unsupportedSessions.push({
          threadId: directoryId,
          title: `无法读取会话 ${directoryId.slice(-8)}`,
          reason: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  const sessions = [...sessionsById.values()].sort((left, right) => right.updatedAtMs - left.updatedAtMs || left.threadId.localeCompare(right.threadId))
  const projects = [...registered, ...synthetic.values()].sort((left, right) => (left.position ?? 0) - (right.position ?? 0) || left.name.localeCompare(right.name, 'zh-CN'))
  const ready = projects.length > 0 || sessions.length > 0 || unsupportedSessions.length > 0
  return {
    sourceHome,
    workspacePath,
    availability: ready ? 'ready' : 'no-data',
    statusMessage: ready
      ? `已识别 ${projects.length} 个项目和 ${sessions.length} 条未归档原生会话${archivedMatched > 0 ? `；已排除 ${archivedMatched} 个归档会话` : ''}。`
      : 'DSH Desktop 中没有符合口径的未归档项目和会话。',
    ...(unsupportedSessions.length === 0
      ? {}
      : { notice: `${unsupportedSessions.length} 个未归档会话无法读取或格式尚未支持，已在页面单独标出。` }),
    projects,
    sessions,
    unsupportedSessions,
  }
}
