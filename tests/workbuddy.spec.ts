import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { convertWorkBuddySession, extractWorkBuddyUserText } from '../src/workbuddy/convert.ts'
import { readWorkBuddyInventory } from '../src/workbuddy/inventory.ts'
import { hasModelVisibleContent, validateConvertedSession } from '../src/migration/session.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture(): Promise<{ readonly sourceHome: string; readonly projectDir: string }> {
  const root = await mkdtemp(join(tmpdir(), 'agent-migration-workbuddy-unit-'))
  roots.push(root)
  const sourceHome = join(root, 'workbuddy')
  const projectDir = join(root, 'project')
  await mkdir(join(sourceHome, 'projects', 'tmp-project'), { recursive: true })
  await mkdir(projectDir, { recursive: true })
  const database = new DatabaseSync(join(sourceHome, 'workbuddy.db'))
  database.exec(`
    create table spaces (
      id text primary key, name text, primary_folder_path text, create_folder_path text,
      sort_order integer, status text, deleted_at integer
    );
    create table space_folders (space_id text, path text, sort_order integer);
    create table sessions (
      id text primary key, cwd text, title text, custom_title text, status text,
      created_at integer, updated_at integer, last_activity_at integer, deleted_at integer,
      model text, transport text, conversation_origin text, space_id text, project_id text
    );
  `)
  database.prepare('insert into spaces values (?, ?, ?, ?, ?, ?, ?)')
    .run('space-1', 'Demo Space', projectDir, '', 0, 'active', -1)
  database.prepare('insert into sessions values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('wb-1', projectDir, 'Local session', '', 'completed', 1700000000, 1700000100, 1700000100, -1, 'wb-model', 'local', null, 'space-1', null)
  database.prepare('insert into sessions values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('wb-cloud', '', 'Cloud session', '', 'active', 1700000000, 1700000100, 1700000100, -1, null, 'cloud', 'teams', null, null)
  database.close()

  await writeFile(join(sourceHome, 'projects', 'tmp-project', 'wb-1.jsonl'), [
    JSON.stringify({ type: 'ai-title', timestamp: 1700000001, aiTitle: 'Transcript title' }),
    JSON.stringify({ type: 'message', role: 'user', timestamp: 1700000002, content: [{ type: 'text', text: '<system-reminder>ignore</system-reminder><user_query>真正的提问</user_query>' }] }),
    JSON.stringify({ type: 'reasoning', timestamp: 1700000003, content: [], rawContent: [{ type: 'text', text: '先看一下' }] }),
    JSON.stringify({ type: 'function_call', timestamp: 1700000004, callId: 'call-1', name: 'Bash', arguments: { command: 'ls' } }),
    JSON.stringify({ type: 'function_call_result', timestamp: 1700000005, callId: 'call-1', name: 'Bash', status: 'completed', output: 'README.md' }),
    JSON.stringify({ type: 'message', role: 'assistant', timestamp: 1700000006, content: [{ type: 'text', text: '完成。' }] }),
  ].join('\n') + '\n', 'utf8')
  return { sourceHome, projectDir }
}

describe('WorkBuddy inventory', () => {
  it('keeps unarchived local sessions and separates cloud sessions', async () => {
    const { sourceHome } = await fixture()
    const inventory = readWorkBuddyInventory(sourceHome)
    expect(inventory.availability).toBe('ready')
    expect(inventory.projects.map((project) => project.projectId)).toEqual(['space-1'])
    expect(inventory.sessions.map((session) => session.threadId)).toEqual(['wb-1'])
    expect(inventory.sessions[0]).toMatchObject({ projectName: 'Demo Space', contentAvailable: true, running: false })
    expect(inventory.unsupportedSessions).toEqual([expect.objectContaining({ threadId: 'wb-cloud' })])
  })
})

describe('WorkBuddy conversion', () => {
  it('extracts the real prompt inside system-reminder wrappers', () => {
    const content = [{ type: 'text', text: '<system-reminder>hidden</system-reminder><user_query>真正的提问</user_query>' }]
    expect(extractWorkBuddyUserText(content)).toBe('真正的提问')
  })

  it('converts messages, reasoning and tool calls into deterministic DSH v4 events', async () => {
    const { sourceHome } = await fixture()
    const inventory = readWorkBuddyInventory(sourceHome)
    const session = inventory.sessions[0]!
    const first = convertWorkBuddySession(session)
    const second = convertWorkBuddySession(session)
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
    validateConvertedSession(first)
    expect(hasModelVisibleContent(first.events)).toBe(true)
    expect(first.id).toBe('session-workbuddy-wb-1')
    const types = first.events.map((event) => event.type)
    expect(types).toEqual(expect.arrayContaining(['user/message', 'assistant/message', 'tool/call', 'tool/result', 'turn/end']))
    const userEvent = first.events.find((event) => event.type === 'user/message')
    expect(JSON.stringify(userEvent?.data)).toContain('真正的提问')
    const toolCall = first.events.find((event) => event.type === 'tool/call')
    expect(toolCall?.data.name).toBe('Bash')
    const toolResult = first.events.find((event) => event.type === 'tool/result')
    expect(JSON.stringify(toolResult?.data)).toContain('README.md')
  })
})
