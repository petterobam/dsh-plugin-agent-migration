import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { convertDoubaoSession } from '../src/doubao/convert.ts'
import { parseDoubaoAssignment, readDoubaoInventory } from '../src/doubao/inventory.ts'
import { hasModelVisibleContent, validateConvertedSession } from '../src/migration/session.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture(): Promise<{ readonly sourceHome: string; readonly projectDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'agent-migration-doubao-unit-'))
  roots.push(root)
  const sourceHome = join(root, 'doubaowork')
  const projectDir = join(root, 'project')
  await mkdir(projectDir, { recursive: true })
  const profileDir = join(sourceHome, 'Default')
  const agentDir = join(profileDir, '.doubaowork', 'agent_mode', 'workspace', '.sessions', 'conv-1', 'agents', 'agent-main', 'system')
  await mkdir(agentDir, { recursive: true })
  await mkdir(join(profileDir, 'saman_shell_db_storage'), { recursive: true })
  await writeFile(join(agentDir, 'assignment.md'), [
    '# Assignment',
    '- Agent ID: agent-main',
    '- Role: main',
    '- Created: 2026-12-18T10:40:13.066Z',
    '',
    '## [2026-12-18T10:40:13.066Z] 需求',
    '第一条需求',
    '',
    '## [2026-12-18T10:45:00.000Z] 需求',
    '第二条需求',
    '',
  ].join('\n'), 'utf8')
  await writeFile(join(agentDir, 'trajectory.jsonl'), [
    JSON.stringify({ role: 'assistant', tool_calls: [{ id: 'call-a', type: 'function', function: { name: 'Bash', arguments: { command: 'ls' } } }] }),
    JSON.stringify({ role: 'tool', tool_call_id: 'call-a', content: 'file-a' }),
    JSON.stringify({ role: 'assistant', content: '梳理完成。' }),
  ].join('\n') + '\n', 'utf8')
  await writeFile(join(profileDir, 'saman_shell_db_storage', '000003.log'), [
    'noise',
    JSON.stringify({ entriesBySandboxId: { sandbox: { conversationId: 'conv-1', profile: { cwd: projectDir, createdAtMs: 1766000000000 } } } }),
    'noise',
  ].join('\n'), 'utf8')
  return { sourceHome, projectDir }
}

describe('DoubaoWork assignment parsing', () => {
  it('keeps every requirement section instead of merging or swallowing later ones', () => {
    const parsed = parseDoubaoAssignment([
      '# Assignment',
      '- Role: main',
      '- Created: 2026-12-18T10:40:13.066Z',
      '',
      '## [2026-12-18T10:40:13.066Z] 需求',
      '第一条需求',
      '',
      '## [2026-12-18T10:45:00.000Z] 需求',
      '第二条需求',
      '',
    ].join('\n'))
    expect(parsed.role).toBe('main')
    expect(parsed.requirements.map((requirement) => requirement.text)).toEqual(['第一条需求', '第二条需求'])
    expect(parsed.requirements.map((requirement) => requirement.at)).toEqual([
      Date.parse('2026-12-18T10:40:13.066Z'),
      Date.parse('2026-12-18T10:45:00.000Z'),
    ])
  })
})

describe('DoubaoWork inventory', () => {
  it('finds local Agent-mode sessions and their project directory from shell storage', async () => {
    const { sourceHome, projectDir } = await fixture()
    const inventory = readDoubaoInventory(sourceHome)
    expect(inventory.availability).toBe('ready')
    expect(inventory.profileCount).toBe(1)
    expect(inventory.projects.map((project) => project.roots)).toEqual([[projectDir]])
    expect(inventory.sessions).toHaveLength(1)
    expect(inventory.sessions[0]).toMatchObject({
      threadId: 'conv-1',
      cwd: projectDir,
      contentAvailable: true,
      projectName: 'project',
    })
    expect(inventory.sessions[0]?.title).toBe('第一条需求')
  })
})

describe('DoubaoWork conversion', () => {
  it('builds a deterministic DSH v4 session from assignments and trajectory tool calls', async () => {
    const { sourceHome } = await fixture()
    const inventory = readDoubaoInventory(sourceHome)
    const session = inventory.sessions[0]!
    const first = convertDoubaoSession(session)
    const second = convertDoubaoSession(session)
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
    validateConvertedSession(first)
    expect(hasModelVisibleContent(first.events)).toBe(true)
    expect(first.id).toBe('session-doubao-conv-1')
    const userTexts = first.events.filter((event) => event.type === 'user/message')
    expect(userTexts).toHaveLength(2)
    expect(JSON.stringify(userTexts)).toContain('第一条需求')
    expect(JSON.stringify(userTexts)).toContain('第二条需求')
    const toolCall = first.events.find((event) => event.type === 'tool/call')
    expect(toolCall?.data.name).toBe('Bash')
    const toolResult = first.events.find((event) => event.type === 'tool/result')
    expect(JSON.stringify(toolResult?.data)).toContain('file-a')
    expect(JSON.stringify(first.events)).toContain('梳理完成。')
  })
})
