import { describe, expect, it } from 'vitest'
import {
  agentMigrationMutationAllowed,
  agentMigrationRequestAllowed,
  parseMigrationRequest,
  type AgentMigrationRequestContext,
} from '../src/host/routes.ts'

const base: AgentMigrationRequestContext = {
  remoteAddress: '127.0.0.1',
  origin: 'http://127.0.0.1:12345',
  host: '127.0.0.1:12345',
  expectedPort: 12345,
}

describe('agent migration route security', () => {
  it('allows loopback reads and same-origin writes only', () => {
    expect(agentMigrationRequestAllowed(base)).toBe(true)
    expect(agentMigrationMutationAllowed(base)).toBe(true)
    expect(agentMigrationRequestAllowed({ ...base, remoteAddress: '10.0.0.8' })).toBe(false)
    expect(agentMigrationMutationAllowed({ ...base, origin: 'https://evil.example' })).toBe(false)
    expect(agentMigrationMutationAllowed({ ...base, origin: undefined })).toBe(false)
    expect(agentMigrationRequestAllowed({ ...base, host: 'localhost:12345' })).toBe(false)
    expect(agentMigrationRequestAllowed({ ...base, secFetchSite: 'cross-site' })).toBe(false)
  })
})

describe('parseMigrationRequest', () => {
  it('accepts all providers and defaults the provider when omitted', () => {
    expect(parseMigrationRequest({})).toEqual({})
    expect(parseMigrationRequest({ provider: 'codex', dryRun: true })).toEqual({ provider: 'codex', dryRun: true })
    expect(parseMigrationRequest({ provider: 'workbuddy', threadIds: ['a', 'a', 'b'] })).toEqual({
      provider: 'workbuddy',
      threadIds: ['a', 'b'],
    })
    expect(parseMigrationRequest({ provider: 'doubao-work', projectIds: ['p1'] })).toEqual({
      provider: 'doubao-work',
      projectIds: ['p1'],
    })
    expect(parseMigrationRequest({ provider: 'dsh-desktop', dryRun: false })).toEqual({
      provider: 'dsh-desktop',
      dryRun: false,
    })
  })

  it('rejects unknown providers and malformed payloads', () => {
    expect(() => parseMigrationRequest({ provider: 'claude' })).toThrowError(/provider/)
    expect(() => parseMigrationRequest({ provider: 'codex', dryRun: 'yes' })).toThrowError(/dryRun/)
    expect(() => parseMigrationRequest({ provider: 'codex', threadIds: [''] })).toThrowError(/threadIds/)
    expect(() => parseMigrationRequest({ provider: 'codex', projectIds: 'p1' })).toThrowError(/projectIds/)
  })
})
