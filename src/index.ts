/** Host face of the Agent 迁移管理 official tool plugin. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { registerAgentMigrationRoutes } from './host/routes.ts'
import { AgentMigrationService, type MigratorContext } from './migration/migrator.ts'

export const name = 'agent-migration'

/** The tool mutates only live Harness services, never workspace.json directly. */
export const inject = ['webServer', 'sessionPersistence', 'workspaceRegistry', 'sessionQuery', 'sessionProjectionCache']

export function apply(ctx: Context): void {
  const liveSessions = ctx.get('sessions')
  const sessionQuery = ctx.get('sessionQuery')
  const sessionProjectionCache = ctx.get('sessionProjectionCache')
  const service = new AgentMigrationService({
    sessionPersistence: ctx.get('sessionPersistence') as MigratorContext['sessionPersistence'],
    workspaceRegistry: ctx.get('workspaceRegistry') as MigratorContext['workspaceRegistry'],
    ...(liveSessions === undefined
      ? {}
      : { sessions: liveSessions as NonNullable<MigratorContext['sessions']> }),
    ...(sessionQuery === undefined
      ? {}
      : { sessionQuery: sessionQuery as NonNullable<MigratorContext['sessionQuery']> }),
    ...(sessionProjectionCache === undefined
      ? {}
      : { sessionProjectionCache: sessionProjectionCache as NonNullable<MigratorContext['sessionProjectionCache']> }),
  })
  ctx.effect(
    () => registerAgentMigrationRoutes(ctx, {
      service,
      expectedPort: () => ctx.webServer.port,
    }),
    'agent-migration: same-origin routes',
  )
}

export { AgentMigrationService, agentMigrationStatePath, resolveApplicationHome } from './migration/migrator.ts'
export { readCodexInventory, readCodexThreadContent, resolveCodexHome } from './codex/inventory.ts'
export { convertCodexThread, validateConvertedThread } from './migration/convert.ts'
export {
  buildNormalizedSession,
  hasModelVisibleContent,
  validateConvertedSession,
  type ConvertedAgentSession,
  type DshSessionEvent,
  type DshSessionHeader,
} from './migration/session.ts'
export {
  DOUBAO_SOURCE_CRITERION,
  parseDoubaoAssignment,
  readDoubaoInventory,
  type DoubaoAgentRecord,
  type DoubaoInventory,
  type DoubaoSessionRecord,
} from './doubao/inventory.ts'
export { convertDoubaoSession } from './doubao/convert.ts'
export {
  WORKBUDDY_SOURCE_CRITERION,
  readWorkBuddyInventory,
  type WorkBuddyInventory,
  type WorkBuddySessionRecord,
} from './workbuddy/inventory.ts'
export { convertWorkBuddySession, extractWorkBuddyUserText } from './workbuddy/convert.ts'
export { createAgentProviderContext } from './providers/contexts.ts'
export {
  isAgentProviderId,
  migrationSessionId,
  providerLabel,
  providerStateFileName,
  resolveCodexSourceHome,
  resolveDoubaoWorkSourceHome,
  resolveProviderSourceHome,
  resolveWorkBuddySourceHome,
} from './providers/registry.ts'
export type {
  AgentProviderContext,
  AgentProviderInventoryData,
  AgentProviderProjectRecord,
  AgentProviderSessionLoad,
  AgentProviderSessionRecord,
} from './providers/types.ts'
export * from './contracts.ts'
