/** Same-origin HTTP routes for the Agent 迁移管理 panel. */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { BlockList, isIP } from 'node:net'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import {
  AGENT_MIGRATION_ROUTES,
  type AgentMigrationApiError,
  type AgentMigrationRequest,
} from '../contracts.ts'
import type { AgentMigrationService } from '../migration/migrator.ts'
import { isAgentProviderId } from '../providers/registry.ts'

const MAX_BODY_BYTES = 1024 * 1024
const loopback = new BlockList()
loopback.addSubnet('127.0.0.0', 8, 'ipv4')
loopback.addAddress('::1', 'ipv6')

export interface AgentMigrationRequestContext {
  readonly remoteAddress: string | undefined
  readonly origin: string | undefined
  readonly host: string | undefined
  readonly secFetchSite?: string | undefined
  readonly expectedPort: number
}

export interface AgentMigrationRouteDependencies {
  readonly service: AgentMigrationService
  readonly expectedPort: () => number
}

function authorityFor(context: AgentMigrationRequestContext): URL | undefined {
  if (context.remoteAddress === undefined || context.host === undefined) return undefined
  const address = context.remoteAddress.replace(/^\[|\]$/gu, '').split('%', 1)[0] ?? ''
  const family = isIP(address)
  if (family === 0 || !loopback.check(address, family === 4 ? 'ipv4' : 'ipv6')) return undefined
  let authority: URL
  try {
    authority = new URL(`http://${context.host}`)
  } catch {
    return undefined
  }
  if (
    authority.protocol !== 'http:'
    || Number(authority.port || '80') !== context.expectedPort
    || authority.hostname !== '127.0.0.1'
    || context.secFetchSite === 'cross-site'
  ) return undefined
  return authority
}

export function agentMigrationRequestAllowed(context: AgentMigrationRequestContext): boolean {
  return authorityFor(context) !== undefined
}

export function agentMigrationMutationAllowed(context: AgentMigrationRequestContext): boolean {
  const authority = authorityFor(context)
  if (authority === undefined || context.origin === undefined) return false
  try {
    const origin = new URL(context.origin)
    return origin.protocol === 'http:' && origin.host === authority.host && origin.pathname === '/'
  } catch {
    return false
  }
}

export function agentMigrationRequestContext(
  req: IncomingMessage,
  expectedPort: number,
): AgentMigrationRequestContext {
  const secFetchSite = req.headers['sec-fetch-site']
  return {
    remoteAddress: req.socket.remoteAddress,
    origin: req.headers.origin,
    host: req.headers.host,
    ...(typeof secFetchSite === 'string' ? { secFetchSite } : {}),
    expectedPort,
  }
}

function finishJson(res: ServerResponse, status: number, value: unknown): void {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(value))
}

function finishError(res: ServerResponse, status: number, code: string, message: string): void {
  const error: AgentMigrationApiError = { code, message }
  finishJson(res, status, { ok: false, error })
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    throw Object.assign(new Error('请求需要 application/json'), { statusCode: 415, code: 'unsupported-media-type' })
  }
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY_BYTES) {
      throw Object.assign(new Error('请求体过大'), { statusCode: 413, code: 'body-too-large' })
    }
    chunks.push(buffer)
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object')
    return parsed as Record<string, unknown>
  } catch {
    throw Object.assign(new Error('请求体不是合法 JSON 对象'), { statusCode: 400, code: 'invalid-json' })
  }
}

export function parseMigrationRequest(body: Record<string, unknown>): AgentMigrationRequest {
  const provider = body.provider
  if (provider !== undefined && !isAgentProviderId(provider)) {
    throw Object.assign(new Error('provider 必须是 codex、workbuddy、doubao-work 或 dsh-desktop'), { statusCode: 400, code: 'invalid-provider' })
  }
  const dryRun = body.dryRun
  if (dryRun !== undefined && typeof dryRun !== 'boolean') {
    throw Object.assign(new Error('dryRun 必须是布尔值'), { statusCode: 400, code: 'invalid-request' })
  }
  const threadIds = body.threadIds
  if (threadIds !== undefined && (!Array.isArray(threadIds) || threadIds.some((value) => typeof value !== 'string' || value.trim() === ''))) {
    throw Object.assign(new Error('threadIds 必须是非空字符串数组'), { statusCode: 400, code: 'invalid-request' })
  }
  const projectIds = body.projectIds
  if (projectIds !== undefined && (!Array.isArray(projectIds) || projectIds.some((value) => typeof value !== 'string' || value.trim() === ''))) {
    throw Object.assign(new Error('projectIds 必须是非空字符串数组'), { statusCode: 400, code: 'invalid-request' })
  }
  return {
    ...(provider === undefined ? {} : { provider }),
    ...(dryRun === undefined ? {} : { dryRun }),
    ...(threadIds === undefined ? {} : { threadIds: [...new Set(threadIds.map((value) => String(value).trim()))] }),
    ...(projectIds === undefined ? {} : { projectIds: [...new Set(projectIds.map((value) => String(value).trim()))] }),
  }
}

function codedMessage(error: unknown): { readonly status: number; readonly code: string; readonly message: string } {
  if (error instanceof Error) {
    const coded = error as Error & { statusCode?: number; code?: string }
    return {
      status: Number.isInteger(coded.statusCode) ? coded.statusCode! : 500,
      code: typeof coded.code === 'string' ? coded.code : 'migration-failed',
      message: coded.message,
    }
  }
  return { status: 500, code: 'migration-failed', message: String(error) }
}

export function registerAgentMigrationRoutes(ctx: Context, dependencies: AgentMigrationRouteDependencies): () => void {
  const disposers: Array<() => void> = []
  const requestContext = (req: IncomingMessage): AgentMigrationRequestContext =>
    agentMigrationRequestContext(req, dependencies.expectedPort())

  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: AGENT_MIGRATION_ROUTES.health,
    handler: (req, res) => {
      if (req.method !== 'GET' || !agentMigrationRequestAllowed(requestContext(req))) {
        finishError(res, 403, 'forbidden', 'forbidden')
        return
      }
      // Always 200: readiness is data, not an error. The panel polls this
      // while Buddy finishes mounting its session and workspace services.
      finishJson(res, 200, { ok: true, data: dependencies.service.readiness() })
    },
  }))

  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: AGENT_MIGRATION_ROUTES.scan,
    handler: async (req, res) => {
      if (req.method !== 'GET' || !agentMigrationRequestAllowed(requestContext(req))) {
        finishError(res, 403, 'forbidden', 'forbidden')
        return
      }
      try {
        finishJson(res, 200, { ok: true, data: await dependencies.service.scan() })
      } catch (error) {
        const failure = codedMessage(error)
        finishError(res, failure.status, failure.code, failure.message)
      }
    },
  }))

  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: AGENT_MIGRATION_ROUTES.repairWorkspaces,
    handler: async (req, res) => {
      if (req.method !== 'POST' || !agentMigrationMutationAllowed(requestContext(req))) {
        finishError(res, 403, 'forbidden', 'forbidden')
        return
      }
      try {
        finishJson(res, 200, { ok: true, data: await dependencies.service.repairWorkspaceMemberships() })
      } catch (error) {
        const failure = codedMessage(error)
        finishError(res, failure.status, failure.code, failure.message)
      }
    },
  }))

  disposers.push(ctx.webServer.register({
    kind: 'exact',
    path: AGENT_MIGRATION_ROUTES.migrate,
    handler: async (req, res) => {
      if (req.method !== 'POST' || !agentMigrationMutationAllowed(requestContext(req))) {
        finishError(res, 403, 'forbidden', 'forbidden')
        return
      }
      try {
        const request = parseMigrationRequest(await readJsonBody(req))
        finishJson(res, 200, { ok: true, data: await dependencies.service.migrate(request) })
      } catch (error) {
        const failure = codedMessage(error)
        finishError(res, failure.status, failure.code, failure.message)
      }
    },
  }))

  return () => {
    for (const dispose of disposers.reverse()) dispose()
  }
}
