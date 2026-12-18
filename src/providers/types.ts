/** Internal adapter contracts shared by the three source providers. */

import type {
  AgentProviderAvailability,
  AgentProviderId,
  AgentUnsupportedSessionView,
} from '../contracts.ts'
import type { ConvertedAgentSession } from '../migration/session.ts'

export interface AgentProviderProjectRecord {
  readonly projectId: string
  readonly name: string
  readonly roots: readonly string[]
  readonly position?: number
}

export interface AgentProviderSessionRecord {
  readonly threadId: string
  readonly title: string
  readonly cwd: string
  readonly projectId?: string
  readonly projectName: string
  readonly createdAtMs: number
  readonly updatedAtMs: number
  readonly model?: string
  readonly modelProvider?: string
  readonly running: boolean
  readonly runningTurns: number
  readonly contentAvailable: boolean
  readonly skipReason?: string
}

export interface AgentProviderInventoryData {
  readonly sourceHome: string
  readonly provider: AgentProviderId
  readonly providerLabel: string
  readonly availability: AgentProviderAvailability
  readonly statusMessage: string
  readonly criterion: string
  readonly description: string
  readonly notice?: string
  readonly projects: readonly AgentProviderProjectRecord[]
  readonly sessions: readonly AgentProviderSessionRecord[]
  readonly unsupportedSessions: readonly AgentUnsupportedSessionView[]
}

export type AgentProviderSessionLoad =
  | { readonly kind: 'converted'; readonly converted: ConvertedAgentSession }
  | { readonly kind: 'empty'; readonly reason?: string }

export interface AgentProviderContext {
  readonly inventory: AgentProviderInventoryData
  loadSession(threadId: string): AgentProviderSessionLoad
}
