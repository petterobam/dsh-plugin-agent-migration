/** Build read-only inventories and lazy session converters for each provider. */

import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import type { AgentProviderId } from '../contracts.ts'
import { CODEX_SOURCE_CRITERION, readCodexInventory, readCodexThreadContent, resolveCodexDatabases, type CodexInventory } from '../codex/inventory.ts'
import { convertCodexThread } from '../migration/convert.ts'
import { DOUBAO_SOURCE_CRITERION, readDoubaoInventory } from '../doubao/inventory.ts'
import { convertDoubaoSession } from '../doubao/convert.ts'
import { convertDshDesktopSession } from '../dsh-desktop/convert.ts'
import { DSH_DESKTOP_SOURCE_CRITERION, readDshDesktopInventory } from '../dsh-desktop/inventory.ts'
import { WORKBUDDY_SOURCE_CRITERION, readWorkBuddyInventory } from '../workbuddy/inventory.ts'
import { convertWorkBuddySession } from '../workbuddy/convert.ts'
import { providerLabel } from './registry.ts'
import type { AgentProviderContext, AgentProviderInventoryData } from './types.ts'

function providerDescription(provider: AgentProviderId): string {
  switch (provider) {
    case 'codex':
      return '读取本机 Codex 状态库和历史库，迁移未归档的项目与交互会话。'
    case 'workbuddy':
      return '读取本机 WorkBuddy 数据库与会话 JSONL，迁移未归档空间和本地会话。'
    case 'doubao-work':
      return '读取本机豆包工作 Agent 模式会话与轨迹，迁移本地项目会话。'
    case 'dsh-desktop':
      return '读取原生 DSH Desktop 的归档索引与会话日志，迁移未归档项目和本地会话。'
  }
}

function providerCriterion(provider: AgentProviderId): string {
  switch (provider) {
    case 'codex':
      return CODEX_SOURCE_CRITERION
    case 'workbuddy':
      return WORKBUDDY_SOURCE_CRITERION
    case 'doubao-work':
      return DOUBAO_SOURCE_CRITERION
    case 'dsh-desktop':
      return DSH_DESKTOP_SOURCE_CRITERION
  }
}

function unavailableInventory(provider: AgentProviderId, sourceHome: string, message: string): AgentProviderInventoryData {
  return {
    sourceHome,
    provider,
    providerLabel: providerLabel(provider),
    availability: 'unavailable',
    statusMessage: `读取 ${providerLabel(provider)} 数据失败：${message}`,
    criterion: providerCriterion(provider),
    description: providerDescription(provider),
    ...(provider === 'doubao-work'
      ? { notice: '豆包工作只迁移本地 Agent 模式会话；普通云端聊天的正文不在本机，无法离线迁移。' }
      : {}),
    projects: [],
    sessions: [],
    unsupportedSessions: [],
  }
}

function notInstalledInventory(provider: AgentProviderId, sourceHome: string): AgentProviderInventoryData {
  const label = providerLabel(provider)
  return {
    sourceHome,
    provider,
    providerLabel: label,
    availability: 'not-installed',
    statusMessage: `未检测到 ${label} 数据目录。安装并使用过 ${label} 后再重新扫描。`,
    criterion: providerCriterion(provider),
    description: providerDescription(provider),
    ...(provider === 'doubao-work'
      ? { notice: '豆包工作只迁移本地 Agent 模式会话；普通云端聊天的正文不在本机，无法离线迁移。' }
      : {}),
    projects: [],
    sessions: [],
    unsupportedSessions: [],
  }
}

function openCodex(sourceHome: string): AgentProviderContext {
  if (!existsSync(sourceHome)) {
    const inventory = notInstalledInventory('codex', sourceHome)
    return { inventory, loadSession: () => ({ kind: 'empty', reason: inventory.statusMessage }) }
  }
  const { stateDatabase, historyDatabase } = resolveCodexDatabases(sourceHome)
  if (!existsSync(stateDatabase) || !existsSync(historyDatabase)) {
    const inventory: AgentProviderInventoryData = {
      sourceHome,
      provider: 'codex',
      providerLabel: 'Codex',
      availability: 'no-data',
      statusMessage: '已找到 Codex 数据目录，但尚未找到状态库或历史库。打开 Codex 并产生会话后重新扫描。',
      criterion: providerCriterion('codex'),
      description: providerDescription('codex'),
      projects: [],
      sessions: [],
      unsupportedSessions: [],
    }
    return { inventory, loadSession: () => ({ kind: 'empty', reason: inventory.statusMessage }) }
  }
  const codex: CodexInventory = readCodexInventory(sourceHome)
  const projects = codex.projects.map((project) => ({
    projectId: project.projectId,
    name: project.name,
    roots: project.roots,
    position: project.position,
  }))
  const projectById = new Map(codex.projects.map((project) => [project.projectId, project]))
  const sessions = codex.threads.map((thread) => {
    const project = thread.projectId === undefined ? undefined : projectById.get(thread.projectId)
    const projectName = project?.name ?? (thread.cwd === '' ? '未归属项目' : basename(thread.cwd) || thread.cwd)
    return {
      threadId: thread.threadId,
      title: thread.title,
      cwd: thread.cwd,
      ...(project === undefined ? {} : { projectId: project.projectId }),
      projectName,
      createdAtMs: thread.createdAtMs,
      updatedAtMs: thread.updatedAtMs,
      ...(thread.model === undefined ? {} : { model: thread.model }),
      ...(thread.modelProvider === undefined ? {} : { modelProvider: thread.modelProvider }),
      running: thread.runningTurns > 0,
      runningTurns: thread.runningTurns,
      contentAvailable: true,
    }
  })
  const ready = projects.length > 0 || sessions.length > 0
  const inventory: AgentProviderInventoryData = {
    sourceHome,
    provider: 'codex',
    providerLabel: 'Codex',
    availability: ready ? 'ready' : 'no-data',
    statusMessage: ready
      ? `已识别 ${projects.length} 个项目和 ${sessions.length} 条未归档会话。`
      : 'Codex 数据目录中没有符合口径的未归档项目和会话。',
    criterion: providerCriterion('codex'),
    description: providerDescription('codex'),
    projects,
    sessions,
    unsupportedSessions: [],
  }
  return {
    inventory,
    loadSession(threadId) {
      const thread = codex.threads.find((candidate) => candidate.threadId === threadId)
      if (thread === undefined) return { kind: 'empty', reason: '会话已不在当前扫描口径内' }
      const content = readCodexThreadContent(codex, threadId)
      if (content === undefined) return { kind: 'empty', reason: '无法读取该 Codex 会话内容' }
      return { kind: 'converted', converted: convertCodexThread(thread, content.items, content.turns) }
    },
  }
}

function openWorkBuddy(sourceHome: string): AgentProviderContext {
  if (!existsSync(sourceHome)) {
    const inventory = notInstalledInventory('workbuddy', sourceHome)
    return { inventory, loadSession: () => ({ kind: 'empty', reason: inventory.statusMessage }) }
  }
  const workbuddy = readWorkBuddyInventory(sourceHome)
  const inventory: AgentProviderInventoryData = {
    sourceHome,
    provider: 'workbuddy',
    providerLabel: 'WorkBuddy',
    availability: workbuddy.availability,
    statusMessage: workbuddy.statusMessage,
    criterion: providerCriterion('workbuddy'),
    description: providerDescription('workbuddy'),
    ...(workbuddy.notice === undefined ? {} : { notice: workbuddy.notice }),
    projects: workbuddy.projects,
    sessions: workbuddy.sessions,
    unsupportedSessions: workbuddy.unsupportedSessions,
  }
  return {
    inventory,
    loadSession(threadId) {
      const session = workbuddy.sessions.find((candidate) => candidate.threadId === threadId)
      if (session === undefined) return { kind: 'empty', reason: '会话已不在当前扫描口径内' }
      if (!session.contentAvailable || session.bodyPath === undefined) {
        return { kind: 'empty', reason: session.skipReason ?? '未找到本地会话正文文件' }
      }
      return { kind: 'converted', converted: convertWorkBuddySession(session) }
    },
  }
}

function openDoubaoWork(sourceHome: string): AgentProviderContext {
  if (!existsSync(sourceHome)) {
    const inventory = notInstalledInventory('doubao-work', sourceHome)
    return { inventory, loadSession: () => ({ kind: 'empty', reason: inventory.statusMessage }) }
  }
  const doubao = readDoubaoInventory(sourceHome)
  const inventory: AgentProviderInventoryData = {
    sourceHome,
    provider: 'doubao-work',
    providerLabel: '豆包工作',
    availability: doubao.availability,
    statusMessage: doubao.statusMessage,
    criterion: providerCriterion('doubao-work'),
    description: providerDescription('doubao-work'),
    ...(doubao.notice === undefined ? {} : { notice: doubao.notice }),
    projects: doubao.projects,
    sessions: doubao.sessions,
    unsupportedSessions: doubao.unsupportedSessions,
  }
  return {
    inventory,
    loadSession(threadId) {
      const session = doubao.sessions.find((candidate) => candidate.threadId === threadId)
      if (session === undefined) return { kind: 'empty', reason: '会话已不在当前扫描口径内' }
      if (!session.contentAvailable) {
        return { kind: 'empty', reason: session.skipReason ?? '未找到本地 Agent 模式会话正文' }
      }
      return { kind: 'converted', converted: convertDoubaoSession(session) }
    },
  }
}

function openDshDesktop(sourceHome: string): AgentProviderContext {
  if (!existsSync(sourceHome)) {
    const inventory = notInstalledInventory('dsh-desktop', sourceHome)
    return { inventory, loadSession: () => ({ kind: 'empty', reason: inventory.statusMessage }) }
  }
  const dsh = readDshDesktopInventory(sourceHome)
  const inventory: AgentProviderInventoryData = {
    sourceHome,
    provider: 'dsh-desktop',
    providerLabel: 'DSH Desktop',
    availability: dsh.availability,
    statusMessage: dsh.statusMessage,
    criterion: providerCriterion('dsh-desktop'),
    description: providerDescription('dsh-desktop'),
    ...(dsh.notice === undefined ? {} : { notice: dsh.notice }),
    projects: dsh.projects,
    sessions: dsh.sessions,
    unsupportedSessions: dsh.unsupportedSessions,
  }
  return {
    inventory,
    loadSession(threadId) {
      const session = dsh.sessions.find((candidate) => candidate.threadId === threadId)
      if (session === undefined) return { kind: 'empty', reason: '会话已不在当前扫描口径内' }
      if (!session.contentAvailable) {
        return { kind: 'empty', reason: session.skipReason ?? '原生会话没有可迁移内容' }
      }
      return { kind: 'converted', converted: convertDshDesktopSession(session) }
    },
  }
}

export function createAgentProviderContext(provider: AgentProviderId, sourceHome: string): AgentProviderContext {
  try {
    switch (provider) {
      case 'codex':
        return openCodex(sourceHome)
      case 'workbuddy':
        return openWorkBuddy(sourceHome)
      case 'doubao-work':
        return openDoubaoWork(sourceHome)
      case 'dsh-desktop':
        return openDshDesktop(sourceHome)
    }
  } catch (error) {
    const inventory = unavailableInventory(
      provider,
      sourceHome,
      error instanceof Error ? error.message : String(error),
    )
    return { inventory, loadSession: () => ({ kind: 'empty', reason: inventory.statusMessage }) }
  }
}
