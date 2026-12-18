/** Read-only DoubaoWork local Agent-mode inventory and project-directory lookup. */

import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { AgentUnsupportedSessionView } from '../contracts.ts'
import type { AgentProviderProjectRecord, AgentProviderSessionRecord } from '../providers/types.ts'

export const DOUBAO_SOURCE_CRITERION = '本地 Agent 模式会话（.doubaowork/agent_mode 中的 assignment.md + trajectory.jsonl）'

export interface DoubaoRequirement {
  readonly text: string
  readonly at: number
}

export interface DoubaoAgentRecord {
  readonly agentId: string
  readonly agentDir: string
  readonly role: string
  readonly requirements: readonly DoubaoRequirement[]
  readonly assignmentPath?: string
  readonly trajectoryPath?: string
  readonly trajectoryBytes: number
}

export interface DoubaoSessionRecord extends AgentProviderSessionRecord {
  readonly sessionDir: string
  readonly profileDir: string
  readonly agents: readonly DoubaoAgentRecord[]
  readonly requirements: readonly DoubaoRequirement[]
}

export interface DoubaoInventory {
  readonly sourceHome: string
  readonly profileCount: number
  readonly availability: 'ready' | 'no-data'
  readonly statusMessage: string
  readonly notice?: string
  readonly projects: readonly AgentProviderProjectRecord[]
  readonly sessions: readonly DoubaoSessionRecord[]
  readonly unsupportedSessions: readonly AgentUnsupportedSessionView[]
}

type JsonRecord = Record<string, unknown>

interface ProfileRoot {
  readonly profileDir: string
  readonly sessionsRoot: string
}

interface CwdEntry {
  readonly cwd: string
  readonly createdAtMs: number
}

interface ParsedAssignment {
  readonly role: string
  readonly createdAtMs: number
  readonly requirements: readonly DoubaoRequirement[]
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

function positiveTime(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
}

function stableId(prefix: string, value: string): string {
  return `${prefix}-${createHash('sha1').update(value).digest('hex').slice(0, 12)}`
}

function parseTimestamp(value: string): number {
  const parsed = Date.parse(value.trim())
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

/** Parse the append-only assignment document emitted by DoubaoWork Agent mode. */
export function parseDoubaoAssignment(markdown: string): ParsedAssignment {
  const role = /^-\s*Role:\s*(.+)$/mu.exec(markdown)?.[1]?.trim().toLowerCase() ?? 'main'
  const createdRaw = /^-\s*Created:\s*(.+)$/mu.exec(markdown)?.[1]?.trim() ?? ''
  const createdAtMs = parseTimestamp(createdRaw)
  const all: Array<{ heading: string; text: string; at: number }> = []
  let current: { at: number; heading: string; lines: string[] } | undefined
  const commit = (): void => {
    if (current === undefined) return
    const text = current.lines.join('\n').trim()
    if (text !== '') all.push({
      heading: current.heading,
      text,
      at: current.at || createdAtMs,
    })
    current = undefined
  }
  for (const line of markdown.split(/\r?\n/u)) {
    const headingMatch = /^## \[([^\]]+)\]\s*(.*)$/u.exec(line)
    if (headingMatch !== null) {
      commit()
      current = {
        at: parseTimestamp(headingMatch[1] ?? ''),
        heading: (headingMatch[2] ?? '').trim(),
        lines: [],
      }
      continue
    }
    if (current !== undefined) current.lines.push(line)
  }
  commit()
  const requirementSections = all.filter((entry) => entry.heading.includes('需求'))
  const chosen = requirementSections.length > 0 ? requirementSections : all
  const requirements: DoubaoRequirement[] = []
  const seen = new Set<string>()
  for (const entry of chosen) {
    const key = `${entry.at}\u0000${entry.text}`
    if (seen.has(key)) continue
    seen.add(key)
    requirements.push({ text: entry.text, at: entry.at })
  }
  return { role, createdAtMs, requirements }
}

function extractBalancedObject(text: string, start: number): string | undefined {
  if (text[start] !== '{') return undefined
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const character = text[index]
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      continue
    }
    if (character === '"') inString = true
    else if (character === '{') depth += 1
    else if (character === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  return undefined
}

function applyProfileEntries(value: unknown, entries: Map<string, CwdEntry>): void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return
  const root = value as JsonRecord
  const bySandbox = root.entriesBySandboxId
  if (bySandbox === null || typeof bySandbox !== 'object' || Array.isArray(bySandbox)) return
  for (const raw of Object.values(bySandbox as JsonRecord)) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
    const entry = raw as JsonRecord
    const conversationId = stringValue(entry.conversationId)
    const profile = entry.profile !== null && typeof entry.profile === 'object' && !Array.isArray(entry.profile)
      ? entry.profile as JsonRecord
      : {}
    const cwd = stringValue(profile.cwd)
    if (conversationId === '' || cwd === '') continue
    entries.set(conversationId, {
      cwd,
      createdAtMs: positiveTime(typeof profile.createdAtMs === 'number' ? profile.createdAtMs : 0),
    })
  }
}

function readCwdMap(profileDir: string): ReadonlyMap<string, CwdEntry> {
  const result = new Map<string, CwdEntry>()
  const directory = join(profileDir, 'saman_shell_db_storage')
  if (!existsSync(directory)) return result
  let files: Array<{ path: string; mtimeMs: number }> = []
  try {
    files = readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(?:log|ldb|sst)$/iu.test(entry.name))
      .map((entry) => {
        const path = join(directory, entry.name)
        return { path, mtimeMs: statSync(path).mtimeMs }
      })
      .sort((left, right) => left.mtimeMs - right.mtimeMs || left.path.localeCompare(right.path))
  } catch {
    return result
  }
  for (const file of files) {
    let text: string
    try {
      text = readFileSync(file.path).toString('utf8')
    } catch {
      continue
    }
    let cursor = 0
    while (true) {
      const marker = text.indexOf('"entriesBySandboxId"', cursor)
      if (marker < 0) break
      const start = text.lastIndexOf('{', marker)
      if (start >= 0 && marker - start < 80) {
        const source = extractBalancedObject(text, start)
        if (source !== undefined) {
          try {
            applyProfileEntries(JSON.parse(source), result)
            cursor = start + source.length
            continue
          } catch {
            // Continue to the next marker if one embedded record is malformed.
          }
        }
      }
      cursor = marker + '"entriesBySandboxId"'.length
    }
    // Fallback for versions that store project_directory in the transport packet.
    const normalized = text.replaceAll('\\"', '"')
    for (const match of normalized.matchAll(/"conversation_id"\s*:\s*"([^"]+)"/gu)) {
      const conversationId = match[1] ?? ''
      if (conversationId === '') continue
      const window = normalized.slice(match.index ?? 0, (match.index ?? 0) + 3_000)
      const cwd = /"project_directory"\s*:\s*"([^"]+)"/u.exec(window)?.[1]?.trim() ?? ''
      if (cwd === '') continue
      const previous = result.get(conversationId)
      result.set(conversationId, { cwd, createdAtMs: previous?.createdAtMs ?? 0 })
    }
  }
  return result
}

function profileRoots(sourceHome: string): readonly ProfileRoot[] {
  const roots: ProfileRoot[] = []
  const seen = new Set<string>()
  const addProfileDir = (profileDir: string): void => {
    const sessionsRoot = join(profileDir, '.doubaowork', 'agent_mode', 'workspace', '.sessions')
    if (!existsSync(sessionsRoot) || seen.has(sessionsRoot)) return
    seen.add(sessionsRoot)
    roots.push({ profileDir, sessionsRoot })
  }
  addProfileDir(sourceHome)
  if (!existsSync(sourceHome)) return roots
  try {
    for (const entry of readdirSync(sourceHome, { withFileTypes: true })) {
      if (entry.isDirectory()) addProfileDir(join(sourceHome, entry.name))
    }
  } catch {
    return roots
  }
  return roots
}

function readAssignment(path: string): ParsedAssignment {
  try {
    return parseDoubaoAssignment(readFileSync(path, 'utf8'))
  } catch {
    return { role: 'main', createdAtMs: 0, requirements: [] }
  }
}

function fileSize(path: string): number {
  try {
    return statSync(path).size
  } catch {
    return 0
  }
}

function sessionFilesMtime(sessionDir: string): number {
  let latest = 0
  const visit = (directory: string, depth: number): void => {
    if (depth > 6) return
    try {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const absolute = join(directory, entry.name)
        if (entry.isDirectory()) visit(absolute, depth + 1)
        else if (entry.isFile()) latest = Math.max(latest, statSync(absolute).mtimeMs)
      }
    } catch {
      // Ignore inaccessible or concurrently removed files.
    }
  }
  visit(sessionDir, 0)
  return Math.round(latest)
}

function readAgents(sessionDir: string): readonly DoubaoAgentRecord[] {
  const agentsRoot = join(sessionDir, 'agents')
  if (!existsSync(agentsRoot)) return []
  let ids: string[]
  try {
    ids = readdirSync(agentsRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort()
  } catch {
    return []
  }
  const agents: DoubaoAgentRecord[] = []
  for (const agentId of ids) {
    const agentDir = join(agentsRoot, agentId)
    const assignmentPath = join(agentDir, 'system', 'assignment.md')
    const trajectoryPath = join(agentDir, 'system', 'trajectory.jsonl')
    const hasAssignment = existsSync(assignmentPath)
    const hasTrajectory = existsSync(trajectoryPath)
    if (!hasAssignment && !hasTrajectory) continue
    const parsed = hasAssignment
      ? readAssignment(assignmentPath)
      : { role: 'main', createdAtMs: 0, requirements: [] }
    agents.push({
      agentId,
      agentDir,
      role: parsed.role,
      requirements: parsed.requirements,
      ...(hasAssignment ? { assignmentPath } : {}),
      ...(hasTrajectory ? { trajectoryPath } : {}),
      trajectoryBytes: hasTrajectory ? fileSize(trajectoryPath) : 0,
    })
  }
  return agents
}

function titleFromRequirements(requirements: readonly DoubaoRequirement[], id: string): string {
  const first = requirements[0]?.text.replace(/\s+/gu, ' ').trim() ?? ''
  if (first === '') return `豆包工作会话 ${id.slice(-6)}`
  return first.length > 48 ? `${first.slice(0, 48)}…` : first
}

function uniqueRequirements(groups: readonly (readonly DoubaoRequirement[])[]): readonly DoubaoRequirement[] {
  const result: DoubaoRequirement[] = []
  const seen = new Set<string>()
  for (const group of groups) {
    for (const requirement of group) {
      const key = `${requirement.at}\u0000${requirement.text}`
      if (seen.has(key)) continue
      seen.add(key)
      result.push(requirement)
    }
  }
  return result
}

/** Inspect all DoubaoWork profiles without reading cloud-only IndexedDB bodies. */
export function readDoubaoInventory(sourceHome: string): DoubaoInventory {
  const roots = profileRoots(sourceHome)
  const projects = new Map<string, AgentProviderProjectRecord>()
  const sessions: DoubaoSessionRecord[] = []
  let hasBrowserIndex = false

  for (const root of roots) {
    if (existsSync(join(root.profileDir, 'IndexedDB'))) hasBrowserIndex = true
    const cwdMap = readCwdMap(root.profileDir)
    let conversationIds: string[]
    try {
      conversationIds = readdirSync(root.sessionsRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .map((entry) => entry.name)
        .sort()
    } catch {
      continue
    }
    for (const conversationId of conversationIds) {
      const sessionDir = join(root.sessionsRoot, conversationId)
      const agents = readAgents(sessionDir)
      const mainAgents = agents.filter((agent) => agent.role === 'main')
      const chosenAgents = mainAgents.length > 0 ? mainAgents : agents
      const requirements = uniqueRequirements(chosenAgents.map((agent) => agent.requirements))
      const hasTrajectory = chosenAgents.some((agent) => agent.trajectoryBytes > 0)
      const contentAvailable = requirements.length > 0 || hasTrajectory
      const cwdEntry = cwdMap.get(conversationId)
      const cwd = cwdEntry?.cwd ?? ''
      const requirementTimes = requirements.map((requirement) => requirement.at).filter((time) => time > 0)
      const createdAtMs = requirementTimes[0] ?? cwdEntry?.createdAtMs ?? 0
      const updatedAtMs = Math.max(sessionFilesMtime(sessionDir), ...requirementTimes, createdAtMs)
      let project: AgentProviderProjectRecord | undefined
      if (cwd !== '') {
        const projectId = stableId('doubao-folder', cwd)
        project = projects.get(projectId) ?? {
          projectId,
          name: basename(cwd) || cwd,
          roots: [cwd],
          position: projects.size,
        }
        projects.set(projectId, project)
      }
      const skipReason = cwd === '' && !contentAvailable
        ? '未找到项目目录与本地会话正文'
        : cwd === ''
          ? '未在豆包工作本地存储中找到项目目录'
          : !contentAvailable ? '未找到可迁移的本地 Agent 模式会话正文' : undefined
      sessions.push({
        threadId: conversationId,
        title: titleFromRequirements(requirements, conversationId),
        cwd,
        ...(project === undefined ? { projectName: '未归属项目' } : { projectId: project.projectId, projectName: project.name }),
        createdAtMs,
        updatedAtMs,
        modelProvider: 'doubao-work',
        running: false,
        runningTurns: 0,
        contentAvailable,
        sessionDir,
        profileDir: root.profileDir,
        agents: chosenAgents,
        requirements,
        ...(skipReason === undefined ? {} : { skipReason }),
      })
    }
  }

  sessions.sort((left, right) => right.updatedAtMs - left.updatedAtMs || left.threadId.localeCompare(right.threadId))
  const ready = sessions.length > 0
  const notice = hasBrowserIndex
    ? '检测到普通聊天缓存，但其中只有云端索引、没有消息正文。本工具只迁移本地 Agent 模式会话，云端聊天不会伪造导入。'
    : '本工具只迁移豆包工作本地 Agent 模式会话；普通云端聊天的正文不在本地，无法离线迁移。'
  return {
    sourceHome,
    profileCount: roots.length,
    availability: ready ? 'ready' : 'no-data',
    statusMessage: ready
      ? `已识别 ${projects.size} 个项目和 ${sessions.length} 条本地 Agent 模式会话。`
      : '已找到豆包工作数据目录，但没有可迁移的本地 Agent 模式会话。',
    notice,
    projects: [...projects.values()],
    sessions,
    unsupportedSessions: [],
  }
}
