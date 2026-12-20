/** Provider identities, source-home resolution, and stable DSH session IDs. */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { AGENT_PROVIDER_IDS, type AgentProviderId } from '../contracts.ts'

export function isAgentProviderId(value: unknown): value is AgentProviderId {
  return typeof value === 'string' && (AGENT_PROVIDER_IDS as readonly string[]).includes(value)
}

export function providerLabel(provider: AgentProviderId): string {
  switch (provider) {
    case 'codex':
      return 'Codex'
    case 'workbuddy':
      return 'WorkBuddy'
    case 'doubao-work':
      return '豆包工作'
    case 'dsh-desktop':
      return 'DSH Desktop'
  }
}

export function resolveCodexSourceHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.CODEX_HOME?.trim()
  return configured === undefined || configured === '' ? join(homedir(), '.codex') : configured
}

export function resolveWorkBuddySourceHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.WORKBUDDY_HOME?.trim()
  return configured === undefined || configured === '' ? join(homedir(), '.workbuddy') : configured
}

export function resolveDoubaoWorkSourceHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.DOUBAOWORK_HOME?.trim()
  if (configured !== undefined && configured !== '') return configured
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'DoubaoWork')
  }
  if (process.platform === 'win32') {
    const appData = env.APPDATA?.trim()
    return join(appData === undefined || appData === '' ? join(homedir(), 'AppData', 'Roaming') : appData, 'DoubaoWork')
  }
  const configHome = env.XDG_CONFIG_HOME?.trim()
  return join(configHome === undefined || configHome === '' ? join(homedir(), '.config') : configHome, 'DoubaoWork')
}

/** Native DeepSeek Harness home. `DSH_HOME` belongs to the Buddy target and must not be reused here. */
export function resolveDshDesktopSourceHome(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.DSH_DESKTOP_HOME?.trim()
  return configured === undefined || configured === '' ? join(homedir(), '.dsh') : configured
}

export function resolveProviderSourceHome(provider: AgentProviderId, env: NodeJS.ProcessEnv = process.env): string {
  switch (provider) {
    case 'codex':
      return resolveCodexSourceHome(env)
    case 'workbuddy':
      return resolveWorkBuddySourceHome(env)
    case 'doubao-work':
      return resolveDoubaoWorkSourceHome(env)
    case 'dsh-desktop':
      return resolveDshDesktopSourceHome(env)
  }
}

export function providerStateFileName(provider: AgentProviderId): string {
  switch (provider) {
    case 'codex':
      return 'codex-state.json'
    case 'workbuddy':
      return 'workbuddy-state.json'
    case 'doubao-work':
      return 'doubao-work-state.json'
    case 'dsh-desktop':
      return 'dsh-desktop-state.json'
  }
}

function safeSessionPart(value: string): string {
  return value.trim().replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'session'
}

/** Codex keeps its 0.1.x ID for compatibility; new providers get a namespace. */
export function migrationSessionId(provider: AgentProviderId, threadId: string): string {
  if (provider === 'codex') return `session-${threadId}`
  if (provider === 'workbuddy') return `session-workbuddy-${safeSessionPart(threadId)}`
  if (provider === 'doubao-work') return `session-doubao-${safeSessionPart(threadId)}`
  return `session-dsh-${safeSessionPart(threadId)}`
}
