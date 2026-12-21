/** Shared DSH v4 session types and a deterministic builder for non-Codex sources. */

export interface DshSessionHeader {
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

export interface ConvertedAgentSession {
  readonly id: string
  readonly header: DshSessionHeader
  readonly events: readonly DshSessionEvent[]
}

export interface NormalizedUserMessage {
  readonly content: readonly { readonly type: 'text'; readonly text: string }[]
  readonly at: number
}

export interface NormalizedToolCall {
  readonly callId: string
  readonly name: string
  readonly arguments: string
  readonly output: string
  readonly isError: boolean
  readonly cwd?: string
  readonly at: number
}

export type NormalizedTurnItem =
  | { readonly kind: 'reasoning'; readonly texts: readonly string[]; readonly at: number }
  | { readonly kind: 'assistant'; readonly texts: readonly string[]; readonly at: number }
  | { readonly kind: 'tool-call'; readonly call: NormalizedToolCall; readonly at: number }

export interface NormalizedTurn {
  readonly userMessages: readonly NormalizedUserMessage[]
  readonly items: readonly NormalizedTurnItem[]
  readonly status?: string
  readonly startedAtMs?: number
  readonly completedAtMs?: number
}

export interface BuildNormalizedSessionInput {
  readonly id: string
  readonly sourceKey: string
  readonly title: string
  readonly cwd: string
  readonly createdAtMs: number
  readonly updatedAtMs: number
  readonly model?: string
  readonly modelProvider?: string
  readonly turns: readonly NormalizedTurn[]
}

export interface ProtectedSystemHeadInput {
  readonly sourceKey: string
  readonly turn: number
  readonly step: number
  readonly at?: number | undefined
}

const SURFACE_EVENT_TYPES = new Set([
  'system/message',
  'developer/message',
  'user/message',
  'assistant/message',
  'tool/result',
])

function positiveTime(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback
}

function isInterruptedStatus(status: string | undefined): boolean {
  if (status === undefined) return false
  const normalized = status.trim().toLowerCase()
  return normalized === 'inprogress' || normalized === 'in_progress'
    || normalized === 'active' || normalized === 'pending'
    || normalized === 'running' || normalized === 'working'
    || normalized === 'interrupted'
}

/**
 * Reserve surface node 0 with an empty, protected system message. Imported
 * sessions already contain user/assistant history; without this head, the
 * first live AgentLoop turn would append a system prompt behind that history,
 * which the live surface fold accepts but strict V4 replay rejects.
 */
export function appendProtectedSystemHead(
  push: (type: string, data: Record<string, unknown>, surfaceOp?: 'append' | 'replace', time?: number) => void,
  input: ProtectedSystemHeadInput,
): void {
  push('system/message', {
    turn: input.turn,
    step: input.step,
    message: {
      role: 'system',
      content: [],
      source: { kind: 'system-prompt' },
      id: `${input.sourceKey}-system-${input.turn}-${input.step}`,
    },
  }, 'append', input.at)
}

/** Build the same logical DSH v4 event vocabulary used by the Codex adapter. */
export function buildNormalizedSession(input: BuildNormalizedSessionInput): ConvertedAgentSession {
  const createdAt = positiveTime(input.createdAtMs, positiveTime(input.updatedAtMs, 1))
  const header: DshSessionHeader = {
    version: 4,
    id: input.id,
    createdAt,
    cwd: input.cwd,
    isSeeded: false,
    delegationDepth: 0,
    agentPreset: 'wind-buddy',
  }
  const events: DshSessionEvent[] = []
  let seq = 0
  let clock = createdAt
  const stamp = (source?: number): number => {
    const time = source !== undefined && Number.isFinite(source) && source > 0 ? Math.trunc(source) : clock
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

  push('permission/preset', { preset: 'workspace-write' }, undefined, createdAt)
  push('sandbox/mode', { mode: 'workspace-write' }, undefined, createdAt)
  push('approval/policy', { policy: 'ask' }, undefined, createdAt)

  const provider = input.modelProvider ?? 'third-party'
  const model = input.model ?? 'imported'
  const turns = input.turns.filter((turn) => turn.userMessages.length > 0 || turn.items.length > 0)
  let titleWritten = false
  let protectedSystemHeadWritten = false

  turns.forEach((turn, turnIndex) => {
    const turnNo = turnIndex + 1
    const firstUser = turn.userMessages[0]
    const firstItem = turn.items[0]
    const firstAt = turn.startedAtMs ?? firstUser?.at ?? firstItem?.at ?? createdAt
    const lastAt = turn.completedAtMs ?? turn.items.at(-1)?.at ?? turn.userMessages.at(-1)?.at ?? firstAt

    push('turn/start', { turn: turnNo }, undefined, firstAt)
    let step = 1
    push('step/start', { turn: turnNo, step }, undefined, firstAt)
    if (!protectedSystemHeadWritten) {
      appendProtectedSystemHead(push, { sourceKey: input.sourceKey, turn: turnNo, step, at: firstAt })
      protectedSystemHeadWritten = true
    }

    for (const message of turn.userMessages) {
      const messageSeq = seq
      push('user/message', {
        content: message.content,
        source: {
          kind: 'user',
          rpcId: `${input.sourceKey}-rpc-${messageSeq}`,
          clientTimeZone: 'Asia/Shanghai',
        },
        role: 'user',
        id: `${input.sourceKey}-user-${messageSeq}`,
      }, 'append', message.at)
      if (!titleWritten) {
        titleWritten = true
        push('session/title', {
          title: input.title,
          messageSeqs: [messageSeq],
          source: { kind: 'fallback' },
        }, undefined, message.at)
      }
    }

    let buffer: { reasoning: string[]; texts: string[]; calls: NormalizedToolCall[]; at?: number } = {
      reasoning: [],
      texts: [],
      calls: [],
    }
    const markAt = (at: number): void => {
      if (buffer.at === undefined || at < buffer.at) buffer.at = at
    }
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
            id: `${input.sourceKey}-assistant-${turnNo}-${step}`,
          },
          stream: [],
        }, 'append', buffer.at)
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
            id: `${input.sourceKey}-toolresult-${call.callId}`,
          },
          meta: call.cwd === undefined ? {} : { cwd: call.cwd },
        }, 'append', call.at)
      }
      buffer = { reasoning: [], texts: [], calls: [] }
    }
    const closeStep = (at: number): void => {
      flush()
      push('step/end', { turn: turnNo, step }, undefined, at)
    }

    for (const item of turn.items) {
      if (item.kind === 'reasoning') {
        if (buffer.reasoning.length + buffer.texts.length + buffer.calls.length > 0) {
          closeStep(item.at)
          step += 1
          push('step/start', { turn: turnNo, step }, undefined, item.at)
        }
        buffer.reasoning.push(...item.texts)
        markAt(item.at)
        continue
      }
      if (item.kind === 'assistant') {
        buffer.texts.push(...item.texts)
        markAt(item.at)
        continue
      }
      buffer.calls.push(item.call)
      markAt(item.at)
    }

    closeStep(lastAt)
    push('turn/end', {
      turn: turnNo,
      reason: isInterruptedStatus(turn.status) ? { kind: 'interrupted' } : { kind: 'completed' },
    }, undefined, lastAt)
  })

  if (!titleWritten) {
    push('session/title', {
      title: input.title,
      messageSeqs: [],
      source: { kind: 'user' },
    }, undefined, positiveTime(input.updatedAtMs, createdAt))
  }

  return { id: input.id, header, events }
}

/** True when the converted log contains user/assistant/tool material worth importing. */
export function hasModelVisibleContent(events: readonly DshSessionEvent[]): boolean {
  return events.some((event) => event.type === 'user/message' || event.type === 'assistant/message' || event.type === 'tool/call')
}

/** Validate the invariants the session persistence read path relies on most heavily. */
export function validateConvertedSession(converted: ConvertedAgentSession): void {
  if (converted.header.id !== converted.id || converted.header.version !== 4) {
    throw new Error('invalid session header')
  }
  let firstSurfaceEvent: DshSessionEvent | undefined
  for (let index = 0; index < converted.events.length; index++) {
    const event = converted.events[index]!
    if (event.seq !== index) throw new Error(`non-contiguous event sequence at ${index}: ${event.seq}`)
    if (!Number.isFinite(event.time) || event.time <= 0) throw new Error(`invalid event timestamp at ${index}`)
    if (event.data === null || typeof event.data !== 'object' || Array.isArray(event.data)) {
      throw new Error(`invalid event data at ${index}`)
    }
    if (SURFACE_EVENT_TYPES.has(event.type) && firstSurfaceEvent === undefined) {
      firstSurfaceEvent = event
      if (event.type !== 'system/message' || event.surfaceOp !== 'append') {
        throw new Error('migrated session surface must begin with a protected system/message head')
      }
    }
  }
  const serialized = JSON.stringify(converted.events)
  if (serialized === undefined) throw new Error('event log is not JSON serializable')
}
