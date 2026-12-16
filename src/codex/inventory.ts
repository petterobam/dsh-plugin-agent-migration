/** Read-only Codex inventory access. Codex databases are never opened for writing. */

import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const CODEX_SOURCE_CRITERION = "archived = 0 AND source = 'vscode'"

export interface CodexProjectRecord {
  readonly projectId: string
  readonly name: string
  readonly position: number
  readonly roots: readonly string[]
}

export interface CodexThreadRecord {
  readonly threadId: string
  readonly title: string
  readonly cwd: string
  readonly createdAtMs: number
  readonly updatedAtMs: number
  readonly source: string
  readonly model?: string
  readonly modelProvider?: string
  readonly runningTurns: number
  readonly projectId?: string
  readonly projectName?: string
}

export interface CodexTurnRecord {
  readonly turnId: string
  readonly ordinal: number
  readonly status: string
  readonly startedAtMs?: number
  readonly completedAtMs?: number
}

export interface CodexItemRecord {
  readonly itemType: string
  readonly item: Record<string, unknown>
  readonly createdAtMs: number
  readonly startedAtMs?: number
  readonly completedAtMs?: number
  readonly ordinal: number
  readonly turnId?: string
}

export interface CodexThreadContent {
  readonly items: readonly CodexItemRecord[]
  readonly turns: readonly CodexTurnRecord[]
}

export interface CodexInventory {
  readonly sourceHome: string
  readonly stateDatabase: string
  readonly historyDatabase: string
  readonly projects: readonly CodexProjectRecord[]
  readonly threads: readonly CodexThreadRecord[]
}

interface QueryRow {
  readonly [key: string]: unknown
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

function numberValue(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function optionalString(value: unknown): string | undefined {
  const text = stringValue(value)
  return text === '' ? undefined : text
}

function newestDatabase(directory: string, pattern: RegExp, fallback: string): string {
  const fallbackPath = join(directory, fallback)
  if (!existsSync(directory)) return fallbackPath
  const matches = readdirSync(directory)
    .map((name) => ({ name, match: pattern.exec(name) }))
    .filter((entry) => entry.match !== null)
    .sort((left, right) => Number(right.match?.[1] ?? -1) - Number(left.match?.[1] ?? -1))
  return join(directory, matches[0]?.name ?? fallback)
}

/** Resolve Codex home without mutating the source installation. */
export function resolveCodexHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.CODEX_HOME?.trim()
  return configured === undefined || configured === '' ? join(homedir(), '.codex') : configured
}

/** Locate the latest state/history databases used by the Codex desktop application. */
export function resolveCodexDatabases(sourceHome: string): { readonly stateDatabase: string; readonly historyDatabase: string } {
  return {
    stateDatabase: newestDatabase(sourceHome, /^state_(\d+)\.sqlite$/u, 'state_5.sqlite'),
    historyDatabase: newestDatabase(sourceHome, /^thread_history_(\d+)\.sqlite$/u, 'thread_history_1.sqlite'),
  }
}

function projectRoots(state: DatabaseSync, projectId: string): readonly string[] {
  try {
    return state.prepare('select path from project_roots where project_id = ? order by position')
      .all(projectId)
      .map((row) => stringValue((row as QueryRow).path))
      .filter((path) => path !== '')
  } catch {
    return []
  }
}

function readProjects(state: DatabaseSync): readonly CodexProjectRecord[] {
  return state.prepare('select id, name, position from projects order by position, id')
    .all()
    .map((raw) => {
      const row = raw as QueryRow
      const projectId = stringValue(row.id)
      return {
        projectId,
        name: stringValue(row.name, projectId),
        position: numberValue(row.position),
        roots: projectRoots(state, projectId),
      }
    })
    .filter((project) => project.projectId !== '')
}

function runningTurnCounts(history: DatabaseSync, threadIds: readonly string[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()
  if (threadIds.length === 0) return counts
  try {
    const rows = history.prepare(
      "select thread_id, count(*) as n from thread_turns where status = 'inProgress' group by thread_id",
    ).all()
    const wanted = new Set(threadIds)
    for (const raw of rows) {
      const row = raw as QueryRow
      const threadId = stringValue(row.thread_id)
      if (wanted.has(threadId)) counts.set(threadId, numberValue(row.n))
    }
  } catch {
    // Older Codex builds may not have thread_turns yet; inventory still works.
  }
  return counts
}

function readThreads(
  state: DatabaseSync,
  history: DatabaseSync,
  projects: readonly CodexProjectRecord[],
): readonly CodexThreadRecord[] {
  const rows = state.prepare(`
    select id, title, preview, name, cwd,
           coalesce(created_at_ms, created_at * 1000) as created_at_ms,
           coalesce(updated_at_ms, updated_at * 1000) as updated_at_ms,
           source, model, model_provider, project_id
    from threads
    where archived = 0 and source = 'vscode'
    order by updated_at_ms desc, id desc
  `).all() as readonly unknown[]
  const base = rows.map((raw) => {
    const row = raw as QueryRow
    const threadId = stringValue(row.id)
    const title = stringValue(row.name) || stringValue(row.title) || stringValue(row.preview)
      || `(未命名会话 ${threadId.slice(0, 12)})`
    return {
      threadId,
      title,
      cwd: stringValue(row.cwd),
      createdAtMs: numberValue(row.created_at_ms),
      updatedAtMs: numberValue(row.updated_at_ms),
      source: stringValue(row.source),
      ...(optionalString(row.model) === undefined ? {} : { model: optionalString(row.model)! }),
      ...(optionalString(row.model_provider) === undefined ? {} : { modelProvider: optionalString(row.model_provider)! }),
      ...(optionalString(row.project_id) === undefined ? {} : { projectId: optionalString(row.project_id)! }),
    }
  }).filter((thread) => thread.threadId !== '' && thread.cwd !== '')
  const running = runningTurnCounts(history, base.map((thread) => thread.threadId))
  const projectByRoot = new Map<string, CodexProjectRecord>()
  const projectById = new Map(projects.map((project) => [project.projectId, project]))
  for (const project of projects) {
    for (const root of project.roots) {
      if (!projectByRoot.has(root)) projectByRoot.set(root, project)
    }
  }
  return base.map((thread) => {
    const project = (thread.projectId === undefined ? undefined : projectById.get(thread.projectId))
      ?? projectByRoot.get(thread.cwd)
    return {
      ...thread,
      runningTurns: running.get(thread.threadId) ?? 0,
      ...(project === undefined ? {} : { projectId: project.projectId, projectName: project.name }),
    }
  })
}

/** Open Codex databases read-only and return the fixed unarchived interactive inventory. */
export function readCodexInventory(sourceHome: string = resolveCodexHome()): CodexInventory {
  const { stateDatabase, historyDatabase } = resolveCodexDatabases(sourceHome)
  if (!existsSync(stateDatabase)) throw new Error(`未找到 Codex 状态库：${stateDatabase}`)
  if (!existsSync(historyDatabase)) throw new Error(`未找到 Codex 历史库：${historyDatabase}`)
  const state = new DatabaseSync(stateDatabase, { readOnly: true })
  const history = new DatabaseSync(historyDatabase, { readOnly: true })
  try {
    const projects = readProjects(state)
    return {
      sourceHome,
      stateDatabase,
      historyDatabase,
      projects,
      threads: readThreads(state, history, projects),
    }
  } finally {
    state.close()
    history.close()
  }
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string' || value === '') return {}
  try {
    const parsed: unknown = JSON.parse(value)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

/** Read one thread's projected history only when it still belongs to the fixed source criterion. */
export function readCodexThreadContent(inventory: CodexInventory, threadId: string): CodexThreadContent | undefined {
  if (!inventory.threads.some((thread) => thread.threadId === threadId)) return undefined
  const history = new DatabaseSync(inventory.historyDatabase, { readOnly: true })
  try {
    const items = history.prepare(`
      select item_type, item_json, created_at_ms, rollout_ordinal, turn_id,
             coalesce(started_at_ms, created_at_ms) as started_at_ms,
             coalesce(completed_at_ms, created_at_ms) as completed_at_ms
      from thread_items
      where thread_id = ?
      order by rollout_ordinal
    `).all(threadId).map((raw): CodexItemRecord => {
      const row = raw as QueryRow
      return {
        itemType: stringValue(row.item_type),
        item: parseJsonObject(row.item_json),
        createdAtMs: numberValue(row.created_at_ms),
        startedAtMs: numberValue(row.started_at_ms),
        completedAtMs: numberValue(row.completed_at_ms),
        ordinal: numberValue(row.rollout_ordinal),
        ...(optionalString(row.turn_id) === undefined ? {} : { turnId: optionalString(row.turn_id)! }),
      }
    })
    const turns = history.prepare(`
      select turn_id, rollout_ordinal, status, started_at, completed_at
      from thread_turns
      where thread_id = ?
      order by rollout_ordinal
    `).all(threadId).map((raw): CodexTurnRecord => {
      const row = raw as QueryRow
      return {
        turnId: stringValue(row.turn_id),
        ordinal: numberValue(row.rollout_ordinal),
        status: stringValue(row.status),
        ...(typeof row.started_at === 'number' ? { startedAtMs: row.started_at } : {}),
        ...(typeof row.completed_at === 'number' ? { completedAtMs: row.completed_at } : {}),
      }
    })
    return { items, turns }
  } finally {
    history.close()
  }
}
