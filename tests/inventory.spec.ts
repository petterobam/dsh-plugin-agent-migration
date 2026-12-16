import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { readCodexInventory, readCodexThreadContent } from '../src/codex/inventory.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'agent-migration-inventory-'))
  roots.push(root)
  const state = new DatabaseSync(join(root, 'state_5.sqlite'))
  state.exec(`
    create table projects (id text primary key, name text not null, position integer not null);
    create table project_roots (project_id text not null, path text not null, position integer not null);
    create table threads (
      id text primary key, title text, preview text, name text, cwd text,
      created_at integer, updated_at integer, created_at_ms integer, updated_at_ms integer,
      source text, model text, model_provider text, project_id text, archived integer
    );
  `)
  state.prepare('insert into projects values (?, ?, ?)').run('p1', 'Wind Project', 0)
  state.prepare('insert into project_roots values (?, ?, ?)').run('p1', root, 0)
  state.prepare('insert into threads values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('thread-1', 'Title', 'Preview', 'Named title', root, 1, 2, 1000, 2000, 'vscode', 'gpt-5', 'openai', 'p1', 0)
  state.prepare('insert into threads values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('thread-2', 'Archived', '', '', root, 1, 2, 1000, 2000, 'vscode', null, null, 'p1', 1)
  state.prepare('insert into threads values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('thread-3', 'Exec', '', '', root, 1, 2, 1000, 2000, 'exec', null, null, 'p1', 0)
  state.close()

  const history = new DatabaseSync(join(root, 'thread_history_1.sqlite'))
  history.exec(`
    create table thread_items (
      thread_id text, turn_id text, item_id text, rollout_ordinal integer,
      created_at_ms integer, item_json text, item_type text,
      started_at_ms integer, completed_at_ms integer,
      primary key (thread_id, turn_id, item_id)
    );
    create table thread_turns (
      thread_id text, turn_id text, rollout_ordinal integer, status text,
      started_at integer, completed_at integer,
      primary key (thread_id, turn_id)
    );
  `)
  history.prepare('insert into thread_turns values (?, ?, ?, ?, ?, ?)').run('thread-1', 't1', 0, 'inProgress', 1200, null)
  history.prepare('insert into thread_items values (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'thread-1', 't1', 'i1', 0, 1200,
    JSON.stringify({ id: 'm1', content: [{ type: 'text', text: 'hello' }] }), 'userMessage', 1200, 1200,
  )
  history.close()
  return root
}

describe('Codex inventory', () => {
  it('uses the fixed archived/source criterion and reads project roots', async () => {
    const root = await fixture()
    const inventory = readCodexInventory(root)
    expect(inventory.threads).toHaveLength(1)
    expect(inventory.threads[0]).toMatchObject({
      threadId: 'thread-1', title: 'Named title', cwd: root, runningTurns: 1, projectName: 'Wind Project',
    })
    expect(inventory.projects).toEqual([{ projectId: 'p1', name: 'Wind Project', position: 0, roots: [root] }])
    const content = readCodexThreadContent(inventory, 'thread-1')
    expect(content?.items[0]?.itemType).toBe('userMessage')
    expect(content?.turns[0]?.status).toBe('inProgress')
  })
})
