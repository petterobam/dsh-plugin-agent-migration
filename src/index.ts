/** Host face of the Agent 迁移管理 official tool plugin. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { registerAgentMigrationRoutes } from './host/routes.ts'
import { AgentMigrationService, type MigratorContext } from './migration/migrator.ts'

export const name = 'agent-migration'

/**
 * The HTTP server is the only hard dependency.
 *
 * Session, workspace, and projection services are resolved per request through
 * {@link lazyMigratorContext}. Requiring them here made the whole plugin
 * pending until every one of them had mounted, so a slow (or reloading)
 * service left the panel with no routes at all — the renderer then surfaced an
 * opaque `HTTP 404` and only a full application restart recovered it.
 */
export const inject = ['webServer']

/**
 * Resolve the live Harness services on every access.
 *
 * Cordis disposes and re-applies a plugin whenever one of its dependencies is
 * replaced. Reading through getters keeps route registration independent of
 * that lifecycle: the routes exist as soon as the web server does, and each
 * request observes whichever service instance is current at that moment.
 */
function lazyMigratorContext(ctx: Context): MigratorContext {
  return {
    get sessionPersistence() {
      return ctx.get('sessionPersistence') as MigratorContext['sessionPersistence']
    },
    get workspaceRegistry() {
      return ctx.get('workspaceRegistry') as MigratorContext['workspaceRegistry']
    },
    get sessions() {
      return ctx.get('sessions') as MigratorContext['sessions']
    },
    get sessionQuery() {
      return ctx.get('sessionQuery') as MigratorContext['sessionQuery']
    },
    get sessionProjectionCache() {
      return ctx.get('sessionProjectionCache') as MigratorContext['sessionProjectionCache']
    },
  }
}

export function apply(ctx: Context): void {
  const service = new AgentMigrationService(lazyMigratorContext(ctx))
  ctx.effect(
    () => registerAgentMigrationRoutes(ctx, {
      service,
      expectedPort: () => ctx.webServer.port,
    }),
    'agent-migration: same-origin routes',
  )
  // Startup evidence: the panel's 404s were invisible without a Host-side
  // breadcrumb, and this line is what the startup-safety smoke greps for.
  ctx.logger.info('[agent-migration] Host routes registered; session services resolve per request')
}

export { AgentMigrationService, agentMigrationStatePath, resolveApplicationHome, workspaceStatePath } from './migration/migrator.ts'
export type { MigratorContext } from './migration/migrator.ts'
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
