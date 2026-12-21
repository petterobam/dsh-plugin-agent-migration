import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { convertDshDesktopSession } from '../src/dsh-desktop/convert.ts'
import { readDshDesktopInventory } from '../src/dsh-desktop/inventory.ts'
import { hasModelVisibleContent, validateConvertedSession } from '../src/migration/session.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

interface NativeFixture {
  readonly sourceHome: string
  readonly projectDir: string
  readonly projectOnlyDir: string
}

async function nativeFixture(): Promise<NativeFixture> {
  const root = await mkdtemp(join(tmpdir(), 'agent-migration-dsh-desktop-'))
  roots.push(root)
  const sourceHome = join(root, 'dsh')
  const projectDir = join(root, 'native-project')
  const projectOnlyDir = join(root, 'native-project-empty')
  await mkdir(join(sourceHome, 'storages'), { recursive: true })
  await mkdir(projectDir, { recursive: true })
  await mkdir(projectOnlyDir, { recursive: true })
  await writeFile(join(sourceHome, 'storages', 'workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: {
      initialized: true,
      workspaceIds: ['ws-native', 'ws-empty'],
      archivedSessionIds: ['session-archived'],
      pinnedSessionIds: [],
    },
    tables: {
      workspaces: {
        'ws-native': {
          path: projectDir,
          title: 'Native Project',
          sessionIds: ['session-native-1'],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        'ws-empty': {
          path: projectOnlyDir,
          title: 'Native Empty Project',
          sessionIds: [],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      },
    },
  }, null, 2))

  const activeDir = join(sourceHome, 'sessions', '--native-project--', 'session-native-1')
  await mkdir(activeDir, { recursive: true })
  const events = [
    { type: 'session', version: 4, id: 'session-native-1', createdAt: 1_760_000_000_000, cwd: projectDir, isSeeded: false, delegationDepth: 0, agentPreset: 'standard' },
    { type: 'model/selection', seq: 0, time: 1_760_000_000_001, data: { provider: 'deepseek-official', model: 'deepseek-chat' } },
    { type: 'agent/inbox/spliced', seq: 1, time: 1_760_000_000_002, data: { target: 'next-turn', start: 0, inserted: [{ role: 'user', id: 'user-1', source: { kind: 'user' }, content: [{ type: 'text', text: '迁移原生 DSH 会话' }] }] } },
    { type: 'turn/start', seq: 2, time: 1_760_000_000_003, data: { turn: 1 } },
    { type: 'user/message', seq: 3, time: 1_760_000_000_004, data: { role: 'user', id: 'user-1', source: { kind: 'user' }, content: [{ type: 'text', text: '迁移原生 DSH 会话' }] } },
    { type: 'step/start', seq: 4, time: 1_760_000_000_005, data: { turn: 1, step: 1 } },
    { type: 'assistant/message', seq: 5, time: 1_760_000_000_006, data: { turn: 1, step: 1, message: { role: 'assistant', source: { kind: 'model', provider: 'deepseek-official', model: 'deepseek-chat' }, content: [{ type: 'reasoning', text: '先读取项目信息' }, { type: 'text', text: '正在迁移。' }, { type: 'tool-call', id: 'call-1', name: 'read', arguments: { path: 'README.md' } }] } } },
    { type: 'tool/call', seq: 6, time: 1_760_000_000_007, data: { turn: 1, step: 1, callId: 'call-1', name: 'read', arguments: { path: 'README.md' } } },
    { type: 'tool/result', seq: 7, time: 1_760_000_000_008, data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'call-1', content: [{ type: 'tool-result', toolCallId: 'call-1', content: [{ type: 'text', text: 'README 内容' }] }] } } },
    { type: 'step/end', seq: 8, time: 1_760_000_000_009, data: { turn: 1, step: 1 } },
    { type: 'turn/end', seq: 9, time: 1_760_000_000_010, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'session/title', seq: 10, time: 1_760_000_000_011, data: { title: '原生 DSH 迁移', messageSeqs: [3], source: { kind: 'provider' } } },
  ]
  const payload = `${events.map((event) => JSON.stringify(event)).join('\n')}\n`
  await writeFile(join(activeDir, 'session.jsonl.zstd'), zstdCompressSync(Buffer.from(payload)))
  await writeFile(join(activeDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from(payload)))

  const archivedDir = join(sourceHome, 'sessions', '--archived--', 'session-archived')
  await mkdir(archivedDir, { recursive: true })
  await writeFile(join(archivedDir, 'session.v4.jsonl.zstd'), zstdCompressSync(Buffer.from([
    JSON.stringify({ type: 'session', version: 4, id: 'session-archived', createdAt: 1_760_000_000_000, cwd: projectDir }),
    JSON.stringify({ type: 'session/title', seq: 0, time: 1_760_000_000_001, data: { title: 'Archived' } }),
  ].join('\n') + '\n')))
  return { sourceHome, projectDir, projectOnlyDir }
}

describe('native DSH Desktop inventory', () => {
  it('uses workspace.json to exclude archives and keeps project-only workspaces', async () => {
    const fixture = await nativeFixture()
    const inventory = readDshDesktopInventory(fixture.sourceHome)
    expect(inventory.availability).toBe('ready')
    expect(inventory.projects.map((project) => project.projectId)).toEqual(['ws-native', 'ws-empty'])
    expect(inventory.sessions).toHaveLength(1)
    expect(inventory.sessions[0]).toMatchObject({
      threadId: 'session-native-1',
      title: '原生 DSH 迁移',
      cwd: fixture.projectDir,
      projectId: 'ws-native',
      model: 'deepseek-chat',
      modelProvider: 'deepseek-official',
      contentAvailable: true,
      formatVersion: 4,
    })
    expect(inventory.unsupportedSessions).toEqual([])
  })

  it('refuses to scan without the archive index', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-migration-dsh-no-index-'))
    roots.push(root)
    await mkdir(join(root, 'sessions'), { recursive: true })
    const inventory = readDshDesktopInventory(root)
    expect(inventory.availability).toBe('no-data')
    expect(inventory.sessions).toEqual([])
    expect(inventory.statusMessage).toContain('workspace.json')
  })
})

describe('native DSH Desktop conversion', () => {
  it('deduplicates inbox/user events and preserves reasoning, text and tool output', async () => {
    const fixture = await nativeFixture()
    const session = readDshDesktopInventory(fixture.sourceHome).sessions[0]!
    const first = convertDshDesktopSession(session)
    const second = convertDshDesktopSession(session)
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
    expect(first.id).toBe('session-dsh-session-native-1')
    validateConvertedSession(first)
    expect(hasModelVisibleContent(first.events)).toBe(true)
    expect(first.events.filter((event) => event.type === 'user/message')).toHaveLength(1)
    const firstSurface = first.events.find((event) => event.surfaceOp !== undefined)
    expect(firstSurface).toMatchObject({
      type: 'system/message',
      surfaceOp: 'append',
      data: {
        turn: 1,
        step: 1,
        message: { role: 'system', content: [], source: { kind: 'system-prompt' } },
      },
    })
    expect(firstSurface!.seq).toBeLessThan(first.events.find((event) => event.type === 'user/message')!.seq)
    const serialized = JSON.stringify(first.events)
    expect(serialized).toContain('迁移原生 DSH 会话')
    expect(serialized).toContain('先读取项目信息')
    expect(serialized).toContain('正在迁移。')
    expect(serialized).toContain('README 内容')
    expect(first.events.find((event) => event.type === 'tool/call')?.data.name).toBe('read')
  })
})
