/** Convert Codex projected thread items into a deterministic DSH v4 session log. */

import type { CodexItemRecord, CodexThreadRecord, CodexTurnRecord } from '../codex/inventory.ts'

export interface DshSessionHeader {
  readonly type: 'session'
  readonly version: 4
  readonly id: string
  readonly createdAt: number
  readonly cwd: string
  readonly isSeeded: false
  readonly delegationDepth: 0
  readonly agentPreset: 'wind-buddy'
}

export interface DshSessionEvent {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: Record<string, unknown>
  readonly surfaceOp?: 'append' | 'replace'
}

export interface ConvertedCodexThread {
  readonly id: string
  readonly header: DshSessionHeader
  readonly events: readonly DshSessionEvent[]
}

type JsonRecord = Record<string, unknown>

interface ToolCall {
  readonly callId: string
  readonly name: string
  readonly arguments: string
  readonly output: string
  readonly isError: boolean
  readonly cwd?: string
  readonly at: number
}

type MappedItem =
  | { readonly kind: 'user'; readonly content: readonly { readonly type: 'text'; readonly text: string }[] }
  | { readonly kind: 'reasoning'; readonly texts: readonly string[] }
  | { readonly kind: 'text'; readonly texts: readonly string[] }
  | { readonly kind: 'call'; readonly call: Omit<ToolCall, 'at'> }

function recordOf(value: unknown): JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonRecord
    : {}
}

function stringsOf(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0) : []
}

function textOf(value: unknown, cap = 200_000): string {
  if (typeof value === 'string') {
    return value.length > cap ? `${value.slice(0, cap)}\n\n…（该条输出过长，导入时截断至 ${cap} 字符）` : value
  }
  if (value === null || value === undefined) return ''
  const text = JSON.stringify(value, null, 1)
  return text.length > cap ? `${text.slice(0, cap)}\n…（导入时截断）` : text
}

/** Codex item types that carry model-visible content. */
export function mapCodexItem(entry: CodexItemRecord): MappedItem | null {
  const item = entry.item
  switch (entry.itemType) {
    case 'userMessage': {
      const blocks = Array.isArray(item.content) ? item.content : []
      const content = blocks.flatMap((block) => {
        const value = recordOf(block)
        return value.type === 'text' && typeof value.text === 'string'
          ? [{ type: 'text' as const, text: value.text }]
          : []
      })
      return content.length === 0 ? null : { kind: 'user', content }
    }
    case 'reasoning': {
      const content = Array.isArray(item.content)
        ? item.content.map((part) => typeof part === 'string' ? part : recordOf(part).text)
        : []
      const texts = [...stringsOf(item.summary), ...stringsOf(content)]
      return texts.length === 0 ? null : { kind: 'reasoning', texts }
    }
    case 'agentMessage': {
      const text = typeof item.text === 'string' ? item.text : ''
      return text === '' ? null : { kind: 'text', texts: [text] }
    }
    case 'commandExecution': {
      const command = Array.isArray(item.command) ? item.command.join(' ') : String(item.command ?? '')
      const output = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : textOf(item.aggregatedOutput)
      const cwd = typeof item.cwd === 'string' ? item.cwd : undefined
      return {
        kind: 'call',
        call: {
          callId: String(item.id ?? `item-${entry.ordinal}`),
          name: 'bash',
          arguments: JSON.stringify({ command, workdir: cwd ?? undefined }),
          output: output || '(无输出)',
          isError: String(item.status ?? '') === 'failed',
          ...(cwd === undefined ? {} : { cwd }),
        },
      }
    }
    case 'mcpToolCall': {
      const error = item.error === undefined ? '' : textOf(item.error)
      const output = item.error === undefined ? textOf(item.result) : `错误：${error}\n${textOf(item.result)}`
      const server = typeof item.server === 'string' ? item.server : ''
      const cwd = typeof item.cwd === 'string' ? item.cwd : undefined
      return {
        kind: 'call',
        call: {
          callId: String(item.id ?? `item-${entry.ordinal}`),
          name: server === '' ? String(item.tool ?? 'mcp') : `${server}.${String(item.tool ?? 'mcp')}`,
          arguments: JSON.stringify(item.arguments ?? {}),
          output: output || '(无输出)',
          isError: item.error !== undefined,
          ...(cwd === undefined ? {} : { cwd }),
        },
      }
    }
    case 'fileChange': {
      const changes = Array.isArray(item.changes) ? item.changes.map(recordOf) : []
      const diffText = changes.map((change) => `${String(change.path ?? '?')}\n${textOf(change.diff ?? change)}`).join('\n\n')
      const cwd = typeof item.cwd === 'string' ? item.cwd : undefined
      return {
        kind: 'call',
        call: {
          callId: String(item.id ?? `item-${entry.ordinal}`),
          name: 'apply_patch',
          arguments: JSON.stringify({ paths: changes.map((change) => change.path) }, null, 1),
          output: diffText || '(无差异)',
          isError: false,
          ...(cwd === undefined ? {} : { cwd }),
        },
      }
    }
    default:
      return null
  }
}

function turnsOf(items: readonly CodexItemRecord[]): readonly { readonly key: string; readonly items: readonly CodexItemRecord[] }[] {
  const turns: Array<{ key: string; items: CodexItemRecord[] }> = []
  for (const entry of items) {
    const key = entry.turnId ?? '__noneturn__'
    const last = turns.at(-1)
    if (last === undefined || last.key !== key) turns.push({ key, items: [] })
    turns.at(-1)!.items.push(entry)
  }
  return turns
}

/** Build one valid v4 log. Conversion is deterministic for unchanged Codex input. */
export function convertCodexThread(
  thread: CodexThreadRecord,
  items: readonly CodexItemRecord[],
  turns: readonly CodexTurnRecord[] = [],
): ConvertedCodexThread {
  const id = `session-${thread.threadId}`
  const header: DshSessionHeader = {
    type: 'session',
    version: 4,
    id,
    createdAt: thread.createdAtMs,
    cwd: thread.cwd,
    isSeeded: false,
    delegationDepth: 0,
    agentPreset: 'wind-buddy',
  }
  const events: DshSessionEvent[] = []
  let seq = 0
  let clock = thread.createdAtMs
  const stamp = (source?: number): number => {
    const time = source !== undefined && Number.isFinite(source) && source > 0 ? source : clock
    clock = Math.max(clock, time) + (time <= clock ? 1 : 0)
    return clock
  }
  const push = (type: string, data: Record<string, unknown>, surfaceOp?: 'append' | 'replace', time?: number): void => {
    events.push({
      type,
      seq: seq++,
      time: stamp(time),
      data,
      ...(surfaceOp === undefined ? {} : { surfaceOp }),
    })
  }

  push('permission/preset', { preset: 'workspace-write' }, undefined, thread.createdAtMs)
  push('sandbox/mode', { mode: 'workspace-write' }, undefined, thread.createdAtMs)
  push('approval/policy', { policy: 'ask' }, undefined, thread.createdAtMs)

  const provider = thread.modelProvider ?? 'codex'
  const model = thread.model ?? 'codex-import'
  const turnStatuses = new Map(turns.map((turn) => [turn.turnId, turn.status]))
  let titleWritten = false

  turnsOf(items).forEach((turn, turnIndex) => {
    const turnNo = turnIndex + 1
    const userEntries = turn.items.filter((entry) => entry.itemType === 'userMessage')
    const body = turn.items.filter((entry) => entry.itemType !== 'userMessage')
    if (userEntries.length === 0 && body.length === 0) return
    const first = turn.items[0]
    const last = turn.items.at(-1)
    push('turn/start', { turn: turnNo }, undefined, first?.startedAtMs)
    let step = 1
    push('step/start', { turn: turnNo, step }, undefined, first?.startedAtMs)

    for (const entry of userEntries) {
      const mapped = mapCodexItem(entry)
      if (mapped?.kind !== 'user') continue
      const messageSeq = seq
      push('user/message', {
        content: mapped.content,
        source: {
          kind: 'user',
          rpcId: `codex-${thread.threadId}-rpc-${messageSeq}`,
          clientTimeZone: 'Asia/Shanghai',
        },
        role: 'user',
        id: `codex-${thread.threadId}-user-${messageSeq}`,
      }, 'append', entry.startedAtMs)
      if (!titleWritten) {
        titleWritten = true
        push('session/title', {
          title: thread.title,
          messageSeqs: [messageSeq],
          source: { kind: 'fallback' },
        }, undefined, entry.startedAtMs)
      }
    }

    let buffer: { reasoning: string[]; texts: string[]; calls: ToolCall[] } = { reasoning: [], texts: [], calls: [] }
    const flush = (): void => {
      const content = [
        ...buffer.reasoning.map((text) => ({ type: 'reasoning', text })),
        ...buffer.texts.map((text) => ({ type: 'text', text })),
        ...buffer.calls.map((call) => ({
          type: 'tool-call',
          id: call.callId,
          name: call.name,
          arguments: call.arguments,
        })),
      ]
      if (content.length > 0) {
        push('assistant/message', {
          turn: turnNo,
          step,
          message: {
            role: 'assistant',
            content,
            source: { kind: 'model', provider, model },
            id: `codex-${thread.threadId}-assistant-${turnNo}-${step}`,
          },
          stream: [],
        }, 'append', buffer.calls[0]?.at)
      }
      for (const call of buffer.calls) {
        push('tool/call', {
          turn: turnNo,
          step,
          callId: call.callId,
          name: call.name,
          arguments: call.arguments,
        }, undefined, call.at)
        push('tool/result', {
          turn: turnNo,
          step,
          message: {
            role: 'tool',
            source: { kind: 'tool', callId: call.callId },
            toolCallId: call.callId,
            content: [{ type: 'text', text: call.output }],
            isError: call.isError,
            id: `codex-${thread.threadId}-toolresult-${call.callId}`,
          },
          meta: call.cwd === undefined ? {} : { cwd: call.cwd },
        }, 'append', call.at)
      }
      buffer = { reasoning: [], texts: [], calls: [] }
    }
    const closeStep = (): void => {
      flush()
      push('step/end', { turn: turnNo, step }, undefined, last?.completedAtMs)
    }

    for (const entry of body) {
      const mapped = mapCodexItem(entry)
      if (mapped === null) continue
      if (mapped.kind === 'reasoning') {
        if (buffer.reasoning.length + buffer.texts.length + buffer.calls.length > 0) {
          closeStep()
          step += 1
          push('step/start', { turn: turnNo, step }, undefined, entry.startedAtMs)
        }
        buffer.reasoning.push(...mapped.texts)
        continue
      }
      if (mapped.kind === 'text') {
        buffer.texts.push(...mapped.texts)
        continue
      }
      if (mapped.kind === 'call') buffer.calls.push({ ...mapped.call, at: entry.startedAtMs ?? entry.createdAtMs })
    }
    closeStep()
    const reason = turnStatuses.get(turn.key) === 'completed' ? { kind: 'completed' } : { kind: 'interrupted' }
    push('turn/end', { turn: turnNo, reason }, undefined, last?.completedAtMs)
  })

  if (!titleWritten) {
    push('session/title', {
      title: thread.title,
      messageSeqs: [],
      source: { kind: 'user' },
    }, undefined, thread.updatedAtMs)
  }
  return { id, header, events }
}

/** True when the converted log contains user/assistant/tool material worth importing. */
export function hasModelVisibleContent(events: readonly DshSessionEvent[]): boolean {
  return events.some((event) => event.type === 'user/message' || event.type === 'assistant/message' || event.type === 'tool/call')
}

/** Validate the invariants the session persistence read path relies on most heavily. */
export function validateConvertedThread(converted: ConvertedCodexThread): void {
  if (converted.header.id !== converted.id || converted.header.version !== 4 || converted.header.type !== 'session') {
    throw new Error('invalid session header')
  }
  for (let index = 0; index < converted.events.length; index++) {
    const event = converted.events[index]!
    if (event.seq !== index) throw new Error(`non-contiguous event sequence at ${index}: ${event.seq}`)
    if (!Number.isFinite(event.time) || event.time <= 0) throw new Error(`invalid event timestamp at ${index}`)
    if (event.data === null || typeof event.data !== 'object' || Array.isArray(event.data)) {
      throw new Error(`invalid event data at ${index}`)
    }
  }
  const serialized = JSON.stringify(converted.events)
  if (serialized === undefined) throw new Error('event log is not JSON serializable')
}
