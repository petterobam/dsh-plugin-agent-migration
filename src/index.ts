/** Host face of the 三方 Agent 管理 official tool plugin. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { registerAgentMigrationRoutes } from './host/routes.ts'
import { AgentMigrationService, type MigratorContext } from './migration/migrator.ts'

export const name = 'agent-migration'

/** The tool mutates only live Harness services, never workspace.json directly. */
export const inject = ['webServer', 'sessionPersistence', 'workspaceRegistry']

export function apply(ctx: Context): void {
  const liveSessions = ctx.get('sessions')
  const service = new AgentMigrationService({
    sessionPersistence: ctx.get('sessionPersistence') as MigratorContext['sessionPersistence'],
    workspaceRegistry: ctx.get('workspaceRegistry') as MigratorContext['workspaceRegistry'],
    ...(liveSessions === undefined
      ? {}
      : { sessions: liveSessions as NonNullable<MigratorContext['sessions']> }),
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
export { convertCodexThread, hasModelVisibleContent, validateConvertedThread } from './migration/convert.ts'
export * from './contracts.ts'
