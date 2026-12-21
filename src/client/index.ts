/** Client face of the official Agent 迁移管理 tool. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { AgentMigrationView } from './AgentMigrationView.tsx'
import { installAgentMigrationStyles } from './styles.ts'

export const inject = ['slots', 'sessions']

function safeSurface(surface: string, setup: () => void): void {
  try {
    setup()
  } catch (cause) {
    console.warn(`[agent-migration] ${surface} 注册失败：`, cause)
  }
}

export function apply(ctx: ClientContext): void {
  const sessions = (ctx as unknown as { sessions: { refresh(): Promise<void> } }).sessions
  ctx.effect(() => installAgentMigrationStyles(), 'agent-migration: styles')
  safeSurface('desktop panel', () => {
    const slots = (ctx as unknown as {
      slots: {
        inject(name: string, register: () => unknown): unknown
        register(options: { name: string; inject?: () => Record<string, unknown> }, component: unknown): unknown
      }
    }).slots
    slots.inject('desktop.agent-migration.view', () => slots.register({
      name: 'desktop.agent-migration.view',
      inject: () => ({ refreshSessions: () => sessions.refresh() }),
    }, AgentMigrationView))
  })
}

export { AgentMigrationView } from './AgentMigrationView.tsx'
export { installAgentMigrationStyles } from './styles.ts'
export { migrateAgentSessions, resolveAgentMigrationApiUrl, scanAgentSources } from './api.ts'
