import { describe, expect, it } from 'vitest'
import type { CodexItemRecord, CodexThreadRecord } from '../src/codex/inventory.ts'
import { convertCodexThread, hasModelVisibleContent, validateConvertedThread } from '../src/migration/convert.ts'

const thread: CodexThreadRecord = {
  threadId: 'thread-1',
  title: 'Migration test',
  cwd: '/tmp/project',
  createdAtMs: 1000,
  updatedAtMs: 3000,
  source: 'vscode',
  model: 'gpt-5',
  modelProvider: 'openai',
  runningTurns: 0,
  projectId: 'p1',
  projectName: 'Project',
}

const items: CodexItemRecord[] = [
  {
    itemType: 'userMessage', createdAtMs: 1200, startedAtMs: 1200, completedAtMs: 1200, ordinal: 0, turnId: 't1',
    item: { content: [{ type: 'text', text: 'Implement it' }] },
  },
  {
    itemType: 'reasoning', createdAtMs: 1300, startedAtMs: 1300, completedAtMs: 1300, ordinal: 1, turnId: 't1',
    item: { summary: ['plan'], content: [] },
  },
  {
    itemType: 'agentMessage', createdAtMs: 1400, startedAtMs: 1400, completedAtMs: 1400, ordinal: 2, turnId: 't1',
    item: { text: 'Done' },
  },
  {
    itemType: 'commandExecution', createdAtMs: 1500, startedAtMs: 1500, completedAtMs: 1500, ordinal: 3, turnId: 't1',
    item: { id: 'c1', command: ['pwd'], aggregatedOutput: '/tmp/project', status: 'completed', cwd: '/tmp/project' },
  },
]

describe('Codex conversion', () => {
  it('produces deterministic, contiguous, validated DSH v4 events', () => {
    const first = convertCodexThread(thread, items, [{ turnId: 't1', ordinal: 0, status: 'completed' }])
    const second = convertCodexThread(thread, items, [{ turnId: 't1', ordinal: 0, status: 'completed' }])
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
    expect(hasModelVisibleContent(first.events)).toBe(true)
    validateConvertedThread(first)
    const roundTrip = JSON.parse(JSON.stringify(first.events)) as unknown[]
    expect(roundTrip).toEqual(first.events)
    expect(first.events.map((event) => event.type)).toEqual(expect.arrayContaining([
      'user/message', 'assistant/message', 'tool/call', 'tool/result', 'turn/end',
    ]))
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
    const firstUser = first.events.find((event) => event.type === 'user/message')
    expect(firstSurface!.seq).toBeLessThan(firstUser!.seq)
  })

  it('rejects a converted surface that lacks the protected system head', () => {
    const converted = convertCodexThread(thread, items, [{ turnId: 't1', ordinal: 0, status: 'completed' }])
    const withoutHead = {
      ...converted,
      events: converted.events
        .filter((event) => event.type !== 'system/message')
        .map((event, seq) => ({ ...event, seq })),
    }
    expect(() => validateConvertedThread(withoutHead)).toThrow('protected system/message head')
  })
})
