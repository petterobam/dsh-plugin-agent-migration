/** Read-only WorkBuddy inventory. The SQLite database and source JSONL are never modified. */

import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { AgentUnsupportedSessionView } from '../contracts.ts'
import type { AgentProviderProjectRecord, AgentProviderSessionRecord } from '../providers/types.ts'

export const WORKBUDDY_SOURCE_CRITERION = 'transport = local 且未归档、未删除的本地会话；云端会话仅提示，不迁移'

export interface WorkBuddySessionRecord extends AgentProviderSessionRecord {
  readonly bodyPath?: string
  readonly workBuddyStatus: string
  readonly transport: string
}

export interface WorkBuddyInventory {
  readonly sourceHome: string
  readonly databasePath: string
  readonly availability: 'ready' | 'no-data'
  readonly statusMessage: string
  readonly notice?: string
  readonly projects: readonly AgentProviderProjectRecord[]
  readonly sessions: readonly WorkBuddySessionRecord[]
  readonly unsupportedSessions: readonly AgentUnsupportedSessionView[]
}

interface QueryRow {
  readonly [key: string]: unknown
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

function optionalString(value: unknown): string | undefined {
  const text = stringValue(value)
  return text === '' ? undefined : text
}

function numberValue(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

function epochMs(value: unknown): number {
  const raw = numberValue(value)
  if (raw <= 0) return 0
  return raw < 1_000_000_000_000 ? Math.round(raw * 1000) : Math.round(raw)
}

function stableId(prefix: string, value: string): string {
  return `${prefix}-${createHash('sha1').update(value).digest('hex').slice(0, 12)}`
}

function isDeleted(value: unknown): boolean {
  return numberValue(value, 0) > 0
}

function isArchived(status: unknown): boolean {
  return stringValue(status).toLowerCase() === 'archived'
}

function isRunning(status: unknown): boolean {
  return new Set(['active', 'pending', 'running', 'in_progress', 'in-progress', 'working'])
    .has(stringValue(status).toLowerCase())
}

function tableExists(database: DatabaseSync, name: string): boolean {
  return database.prepare("select name from sqlite_master where type = 'table' and name = ?").get(name) !== undefined
}

function collectSessionFiles(directory: string, jsonl: Map<string, string>, meta: Map<string, string>): void {
  if (!existsSync(directory)) return
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const absolute = join(directory, entry.name)
    if (entry.isDirectory()) {
      collectSessionFiles(absolute, jsonl, meta)
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      const id = entry.name.slice(0, -'.jsonl'.length)
      if (!jsonl.has(id)) jsonl.set(id, absolute)
    } else if (entry.isFile() && entry.name.endsWith('.meta.json')) {
      const id = entry.name.slice(0, -'.meta.json'.length)
      if (!meta.has(id)) meta.set(id, absolute)
    }
  }
}

function metaCwd(path: string | undefined): string {
  if (path === undefined) return ''
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return ''
    return stringValue((parsed as QueryRow).cwd)
  } catch {
    return ''
  }
}

function fileHasBytes(path: string | undefined): boolean {
  if (path === undefined) return false
  try {
    return statSync(path).size > 0
  } catch {
    return false
  }
}

function spaceRoots(
  row: QueryRow,
  folders: ReadonlyMap<string, readonly string[]>,
): readonly string[] {
  const roots: string[] = []
  const push = (value: unknown): void => {
    const path = stringValue(value)
    if (path !== '' && !roots.includes(path)) roots.push(path)
  }
  for (const path of folders.get(stringValue(row.id)) ?? []) push(path)
  push(row.primary_folder_path)
  if (roots.length === 0) push(row.create_folder_path)
  return roots
}

function readSpaces(database: DatabaseSync): readonly AgentProviderProjectRecord[] {
  if (!tableExists(database, 'spaces')) return []
  const folderRows: readonly unknown[] = tableExists(database, 'space_folders')
    ? database.prepare('select * from space_folders order by space_id, sort_order, path').all()
    : []
  const folders = new Map<string, string[]>()
  for (const raw of folderRows) {
    const row = raw as QueryRow
    const spaceId = stringValue(row.space_id)
    const path = stringValue(row.path)
    if (spaceId === '' || path === '') continue
    const list = folders.get(spaceId) ?? []
    if (!list.includes(path)) list.push(path)
    folders.set(spaceId, list)
  }
  const rows = database.prepare('select * from spaces order by sort_order, name, id').all()
  return rows.flatMap((raw, position) => {
    const row = raw as QueryRow
    if (isDeleted(row.deleted_at) || isArchived(row.status)) return []
    const projectId = stringValue(row.id)
    if (projectId === '') return []
    return [{
      projectId,
      name: stringValue(row.name, projectId),
      roots: spaceRoots(row, folders),
      position,
    }]
  })
}

/** Open WorkBuddy's database read-only and classify local vs cloud sessions. */
export function readWorkBuddyInventory(sourceHome: string): WorkBuddyInventory {
  const databasePath = join(sourceHome, 'workbuddy.db')
  if (!existsSync(databasePath)) {
    return {
      sourceHome,
      databasePath,
      availability: 'no-data',
      statusMessage: '未找到 WorkBuddy 数据库。启动并使用 WorkBuddy 后重新扫描。',
      projects: [],
      sessions: [],
      unsupportedSessions: [],
    }
  }
  const database = new DatabaseSync(databasePath, { readOnly: true })
  try {
    if (!tableExists(database, 'sessions')) {
      throw new Error(`WorkBuddy 数据库缺少 sessions 表：${databasePath}`)
    }
    const projects = readSpaces(database)
    const projectById = new Map(projects.map((project) => [project.projectId, project]))
    const jsonl = new Map<string, string>()
    const meta = new Map<string, string>()
    collectSessionFiles(join(sourceHome, 'projects'), jsonl, meta)

    const sessionRows = database.prepare('select * from sessions').all()
    const sessions: WorkBuddySessionRecord[] = []
    const unsupportedSessions: AgentUnsupportedSessionView[] = []
    const synthesized = new Map<string, AgentProviderProjectRecord>()

    for (const raw of sessionRows) {
      const row = raw as QueryRow
      const threadId = stringValue(row.id)
      if (threadId === '' || isDeleted(row.deleted_at) || isArchived(row.status)) continue
      const transport = stringValue(row.transport, 'local').toLowerCase()
      const cwd = stringValue(row.cwd) || metaCwd(meta.get(threadId))
      const title = stringValue(row.custom_title) || stringValue(row.title) || `未命名会话 ${threadId.slice(0, 8)}`
      const createdAtMs = epochMs(row.created_at) || epochMs(row.updated_at)
      const updatedAtMs = epochMs(row.last_activity_at) || epochMs(row.updated_at) || epochMs(row.created_at) || createdAtMs
      const model = optionalString(row.model)
      if (transport !== 'local') {
        const origin = optionalString(row.conversation_origin)
        unsupportedSessions.push({
          threadId,
          title,
          reason: origin === undefined
            ? '云端会话的聊天正文不在本机，暂不能离线迁移'
            : `云端会话（${origin}）的聊天正文不在本机，暂不能离线迁移`,
          ...(cwd === '' ? {} : { cwd }),
          ...(updatedAtMs <= 0 ? {} : { updatedAtMs }),
        })
        continue
      }

      const spaceId = stringValue(row.space_id)
      let project = projectById.get(spaceId) ?? projectById.get(stringValue(row.project_id))
      if (project === undefined && cwd !== '') {
        const projectId = stableId('workbuddy-folder', cwd)
        project = synthesized.get(projectId) ?? {
          projectId,
          name: basename(cwd) || cwd,
          roots: [cwd],
          position: projects.length + synthesized.size,
        }
        synthesized.set(projectId, project)
      }
      const bodyPath = jsonl.get(threadId)
      const contentAvailable = fileHasBytes(bodyPath)
      const skipReason = cwd === ''
        ? '未找到会话关联的项目目录'
        : bodyPath === undefined
          ? '未找到本地会话正文文件'
          : contentAvailable ? undefined : '本地会话正文文件为空'
      const running = isRunning(row.status)
      const projectFields: { readonly projectId?: string; readonly projectName: string } = project === undefined
        ? { projectName: '未归属项目' }
        : { projectId: project.projectId, projectName: project.name }
      sessions.push({
        threadId,
        title,
        cwd,
        ...projectFields,
        createdAtMs,
        updatedAtMs,
        ...(model === undefined ? {} : { model, modelProvider: 'workbuddy' }),
        running,
        runningTurns: running ? 1 : 0,
        workBuddyStatus: stringValue(row.status, 'unknown'),
        transport,
        contentAvailable,
        ...(skipReason === undefined ? {} : { skipReason }),
        ...(bodyPath === undefined ? {} : { bodyPath }),
      })
    }

    sessions.sort((left, right) => right.updatedAtMs - left.updatedAtMs || left.threadId.localeCompare(right.threadId))
    const allProjects = [...projects, ...synthesized.values()]
    const ready = sessions.length > 0 || allProjects.length > 0
    const notice = unsupportedSessions.length > 0
      ? `发现 ${unsupportedSessions.length} 条云端会话：正文不在本机，会在页面中单独标出，不会迁移。`
      : undefined
    return {
      sourceHome,
      databasePath,
      availability: ready ? 'ready' : 'no-data',
      statusMessage: ready
        ? `已识别 ${allProjects.length} 个项目和 ${sessions.length} 条本地未归档会话。`
        : '已找到 WorkBuddy 数据库，但没有可迁移的本地未归档项目和会话。',
      ...(notice === undefined ? {} : { notice }),
      projects: allProjects,
      sessions,
      unsupportedSessions,
    }
  } finally {
    database.close()
  }
}
