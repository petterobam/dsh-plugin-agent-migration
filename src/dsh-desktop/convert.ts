/** Convert a native DSH Desktop session log into the deterministic DSH v4 import vocabulary. */

import { migrationSessionId } from '../providers/registry.ts'
import {
  buildNormalizedSession,
  type ConvertedAgentSession,
  type NormalizedToolCall,
  type NormalizedTurn,
  type NormalizedTurnItem,
  type NormalizedUserMessage,
} from '../migration/session.ts'
import type { DshDesktopSessionRecord } from './inventory.ts'
import {
  cleanedUserText,
  isUserPayload,
  numberValue,
  readNativeDshLog,
  recordOf,
  stringValue,
  toolResultText,
  type NativeDshEvent,
  type NativeDshLog,
} from './events.ts'

interface MutableToolCall {
  callId: string
  name: string
  arguments: string
  output: string
  isError: boolean
  cwd?: string
  at: number
}

interface DraftTurn {
  readonly number: number
  readonly userMessages: NormalizedUserMessage[]
  readonly items: NormalizedTurnItem[]
  readonly toolCalls: Map<string, MutableToolCall>
  readonly userIds: Set<string>
  startedAtMs: number
  completedAtMs: number
}

function positiveTurn(value: unknown): number {
  const turn = Math.trunc(numberValue(value))
  return turn > 0 ? turn : 0
}

function argumentText(value: unknown): string {
  if (typeof value === 'string') return value.trim() === '' ? '{}' : value
  if (value === null || value === undefined) return '{}'
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function isErrorValue(value: unknown): boolean {
  return value === true || new Set(['failed', 'error', 'cancelled', 'canceled', 'timeout', 'timed_out'])
    .has(stringValue(value).toLowerCase())
}

function normalizeEvents(log: NativeDshLog, session: DshDesktopSessionRecord): readonly NormalizedTurn[] {
  const baseTime = session.createdAtMs > 0 ? session.createdAtMs : session.updatedAtMs > 0 ? session.updatedAtMs : 1
  const drafts = new Map<number, DraftTurn>()
  const pendingUserMessages: Array<{ readonly message: NormalizedUserMessage; readonly id: string }> = []
  let current: DraftTurn | undefined
  let generatedTurn = 0

  const ensureDraft = (turn: number, at: number): DraftTurn => {
    const number = turn > 0 ? turn : current?.number ?? ++generatedTurn
    let draft = drafts.get(number)
    if (draft === undefined) {
      draft = {
        number,
        userMessages: [],
        items: [],
        toolCalls: new Map(),
        userIds: new Set(),
        startedAtMs: at,
        completedAtMs: at,
      }
      drafts.set(number, draft)
    }
    draft.startedAtMs = Math.min(draft.startedAtMs, at)
    draft.completedAtMs = Math.max(draft.completedAtMs, at)
    return draft
  }

  const addUserMessage = (draft: DraftTurn, content: unknown, at: number, id = ''): void => {
    const text = cleanedUserText(content)
    if (text === '') return
    if (id !== '' && draft.userIds.has(id)) return
    if (id !== '') draft.userIds.add(id)
    draft.userMessages.push({ content: [{ type: 'text', text }], at })
    draft.startedAtMs = Math.min(draft.startedAtMs, at)
    draft.completedAtMs = Math.max(draft.completedAtMs, at)
  }

  const ensureToolCall = (
    draft: DraftTurn,
    rawId: string,
    name: string,
    rawArguments: unknown,
    at: number,
  ): MutableToolCall => {
    const callId = rawId || `dsh-call-${draft.number}-${draft.toolCalls.size + 1}`
    const existing = draft.toolCalls.get(callId)
    if (existing !== undefined) {
      if (name !== '') existing.name = name
      if (rawArguments !== undefined) existing.arguments = argumentText(rawArguments)
      existing.at = Math.max(existing.at, at)
      return existing
    }
    const call: MutableToolCall = {
      callId,
      name: name || 'tool',
      arguments: argumentText(rawArguments),
      output: '(无输出)',
      isError: false,
      at,
    }
    draft.toolCalls.set(callId, call)
    draft.items.push({ kind: 'tool-call', call: call as NormalizedToolCall, at })
    return call
  }

  const addToolResult = (draft: DraftTurn, rawId: string, name: string, output: unknown, isError: unknown, at: number): void => {
    const call = ensureToolCall(draft, rawId, name, '{}', at)
    call.output = toolResultText(output)
    call.isError = isErrorValue(isError)
    call.at = Math.max(call.at, at)
    draft.completedAtMs = Math.max(draft.completedAtMs, at)
  }

  const handleToolContent = (draft: DraftTurn, content: unknown, at: number): void => {
    if (!Array.isArray(content)) return
    for (const raw of content) {
      const part = recordOf(raw)
      const type = stringValue(part.type)
      if (!['tool-result', 'tool_result'].includes(type)) continue
      addToolResult(
        draft,
        stringValue(part.toolCallId) || stringValue(part.callId),
        stringValue(part.name),
        part.content ?? part.output ?? part.result,
        part.isError ?? part.is_error,
        at,
      )
    }
  }

  const handleAssistantMessage = (draft: DraftTurn, event: NativeDshEvent): void => {
    const message = recordOf(event.data.message)
    const content = Array.isArray(message.content) ? message.content : []
    for (const raw of content) {
      const part = recordOf(raw)
      const type = stringValue(part.type)
      if (type === 'text' && typeof part.text === 'string' && part.text.trim() !== '') {
        draft.items.push({ kind: 'assistant', texts: [part.text], at: event.time })
        continue
      }
      if (type === 'reasoning' && typeof part.text === 'string' && part.text.trim() !== '') {
        draft.items.push({ kind: 'reasoning', texts: [part.text], at: event.time })
        continue
      }
      if (['tool-call', 'tool_call'].includes(type)) {
        ensureToolCall(
          draft,
          stringValue(part.id) || stringValue(part.callId),
          stringValue(part.name),
          part.arguments ?? part.input,
          event.time,
        )
      }
    }
    draft.completedAtMs = Math.max(draft.completedAtMs, event.time)
  }

  for (const event of log.events) {
    const at = event.time > 0 ? event.time : current?.completedAtMs ?? baseTime
    const data = event.data
    if (event.type === 'turn/start') {
      current = ensureDraft(positiveTurn(data.turn), at)
      for (const pending of pendingUserMessages.splice(0)) addUserMessage(current, pending.message.content, pending.message.at, pending.id)
      current.startedAtMs = Math.min(current.startedAtMs, at)
      continue
    }
    if (event.type === 'turn/end') {
      const draft = ensureDraft(positiveTurn(data.turn), at)
      draft.completedAtMs = Math.max(draft.completedAtMs, at)
      if (current?.number === draft.number) current = undefined
      continue
    }
    if (event.type === 'agent/inbox/spliced') {
      const inserted = Array.isArray(data.inserted) ? data.inserted : []
      for (const raw of inserted) {
        if (!isUserPayload(raw, true)) continue
        const entry = recordOf(raw)
        const text = cleanedUserText(entry.content)
        if (text === '') continue
        const message: NormalizedUserMessage = { content: [{ type: 'text', text }], at }
        const id = stringValue(entry.id)
        if (current === undefined) pendingUserMessages.push({ message, id })
        else addUserMessage(current, entry.content, at, id)
      }
      continue
    }
    if (event.type === 'user/message') {
      const draft = ensureDraft(positiveTurn(data.turn), at)
      current ??= draft
      if (isUserPayload(data)) addUserMessage(draft, data.content, at, stringValue(data.id))
      handleToolContent(draft, data.content, at)
      continue
    }
    if (event.type === 'assistant/message') {
      const draft = ensureDraft(positiveTurn(data.turn), at)
      current ??= draft
      handleAssistantMessage(draft, event)
      continue
    }
    if (event.type === 'tool/call') {
      const draft = ensureDraft(positiveTurn(data.turn), at)
      const call = ensureToolCall(
        draft,
        stringValue(data.callId) || stringValue(data.id),
        stringValue(data.name),
        data.arguments ?? data.input,
        at,
      )
      const cwd = stringValue(data.cwd)
      if (cwd !== '') call.cwd = cwd
      continue
    }
    if (event.type === 'tool/result') {
      const draft = ensureDraft(positiveTurn(data.turn), at)
      const message = recordOf(data.message)
      const rawContent = Array.isArray(message.content) ? message.content : []
      const resultPart = recordOf(rawContent.find((part) => ['tool-result', 'tool_result'].includes(stringValue(recordOf(part).type))))
      addToolResult(
        draft,
        stringValue(data.callId) || stringValue(message.toolCallId) || stringValue(resultPart.toolCallId),
        stringValue(data.name),
        resultPart.content ?? message.content ?? data.output,
        message.isError ?? resultPart.isError,
        at,
      )
    }
  }

  if (pendingUserMessages.length > 0) {
    const draft = ensureDraft(++generatedTurn, baseTime)
    for (const pending of pendingUserMessages) addUserMessage(draft, pending.message.content, pending.message.at, pending.id)
  }

  return [...drafts.values()]
    .sort((left, right) => left.number - right.number)
    .filter((draft) => draft.userMessages.length > 0 || draft.items.length > 0)
    .map((draft, index, all) => ({
      userMessages: draft.userMessages,
      items: draft.items,
      status: session.running && index === all.length - 1 ? 'active' : 'completed',
      startedAtMs: draft.startedAtMs,
      completedAtMs: draft.completedAtMs,
    }))
}

/** Convert one native DSH session without modifying its source files. */
export function convertDshDesktopSession(session: DshDesktopSessionRecord): ConvertedAgentSession {
  const log = readNativeDshLog(session.sessionPath)
  const id = migrationSessionId('dsh-desktop', session.threadId)
  return buildNormalizedSession({
    id,
    sourceKey: `dsh-${session.threadId}`,
    title: session.title,
    cwd: session.cwd,
    createdAtMs: session.createdAtMs,
    updatedAtMs: session.updatedAtMs,
    model: session.model ?? 'dsh-desktop',
    modelProvider: session.modelProvider ?? 'dsh-desktop',
    turns: normalizeEvents(log, session),
  })
}
