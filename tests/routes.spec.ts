import { describe, expect, it } from 'vitest'
import {
  agentMigrationMutationAllowed,
  agentMigrationRequestAllowed,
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
