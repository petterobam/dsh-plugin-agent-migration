/** Convert a WorkBuddy project JSONL transcript into a deterministic DSH v4 session log. */

import { existsSync, readFileSync } from 'node:fs'
import { migrationSessionId } from '../providers/registry.ts'
import {
  buildNormalizedSession,
  type ConvertedAgentSession,
  type NormalizedToolCall,
  type NormalizedTurn,
  type NormalizedTurnItem,
  type NormalizedUserMessage,
} from '../migration/session.ts'
import type { WorkBuddySessionRecord } from './inventory.ts'

type JsonRecord = Record<string, unknown>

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
  readonly userMessages: NormalizedUserMessage[]
  readonly items: NormalizedTurnItem[]
  startedAtMs?: number
  completedAtMs?: number
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

function capText(value: string, cap = 200_000): string {
  return value.length > cap ? `${value.slice(0, cap)}\n\n…（该条内容过长，导入时截断至 ${cap} 字符）` : value
}

function collectText(value: unknown, output: string[], depth = 0): void {
  if (depth > 8 || value === null || value === undefined) return
  if (typeof value === 'string') {
    if (value.trim() !== '') output.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectText(entry, output, depth + 1)
    return
  }
  if (typeof value !== 'object') return
  const record = value as JsonRecord
  if (typeof record.text === 'string') {
    if (record.text.trim() !== '') output.push(record.text)
    return
  }
  for (const key of ['content', 'output', 'message', 'summary', 'rawContent', 'parts'] as const) {
    if (key in record) collectText(record[key], output, depth + 1)
  }
}

function uniqueTexts(values: readonly string[]): readonly string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    const text = capText(value)
    if (text.trim() === '' || seen.has(text)) continue
    seen.add(text)
    result.push(text)
  }
  return result
}

function timestampOf(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1_000_000_000_000 ? Math.round(value * 1000) : Math.trunc(value)
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const asNumber = Number(value)
    if (Number.isFinite(asNumber) && asNumber > 0) {
      return asNumber < 1_000_000_000_000 ? Math.round(asNumber * 1000) : Math.trunc(asNumber)
    }
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return fallback
}

/** WorkBuddy wraps real prompts in `<user_query>` and prepends large system reminders. */
export function extractWorkBuddyUserText(content: unknown): string {
  const chunks: string[] = []
  collectText(content, chunks)
  const joined = chunks.join('\n')
  const queries = [...joined.matchAll(/<user_query>([\s\S]*?)<\/user_query>/gu)]
    .map((match) => match[1]?.trim() ?? '')
    .filter((text) => text !== '')
  if (queries.length > 0) return capText([...new Set(queries)].join('\n\n'))
  return capText(joined.replace(/<system-reminder[\s\S]*?<\/system-reminder>/gu, '').trim())
}

function extractMessageText(event: JsonRecord): readonly string[] {
  const texts: string[] = []
  collectText(event.content, texts)
  if (texts.length === 0) collectText(event.message, texts)
  return uniqueTexts(texts)
}

function extractReasoningTexts(event: JsonRecord): readonly string[] {
  const texts: string[] = []
  collectText(event.content, texts)
  collectText(event.rawContent, texts)
  return uniqueTexts(texts)
}

function extractToolOutput(value: unknown): string {
  if (typeof value === 'string') return capText(value)
  const texts: string[] = []
  collectText(value, texts)
  if (texts.length > 0) return capText(texts.join('\n'))
  if (value === null || value === undefined) return '(无输出)'
  try {
    return capText(JSON.stringify(value, null, 1))
  } catch {
    return capText(String(value))
  }
}

function argumentText(value: unknown): string {
  if (typeof value === 'string') return capText(value.trim() === '' ? '{}' : value)
  if (value === null || value === undefined) return '{}'
  try {
    return capText(JSON.stringify(value))
  } catch {
    return capText(String(value))
  }
}

function isErrorStatus(value: unknown): boolean {
  return new Set(['failed', 'error', 'cancelled', 'canceled', 'timeout', 'timed_out'])
    .has(stringValue(value).toLowerCase())
}

function parseJsonLines(path: string): readonly JsonRecord[] {
  if (!existsSync(path)) return []
  const records: JsonRecord[] = []
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/u)) {
    if (line.trim() === '') continue
    try {
      const parsed: unknown = JSON.parse(line)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        records.push(parsed as JsonRecord)
      }
    } catch {
      // A partially-written trailing line should not abort the rest of the transcript.
    }
  }
  return records
}

function pushCallItem(current: DraftTurn, call: MutableToolCall): void {
  current.items.push({ kind: 'tool-call', call: call as NormalizedToolCall, at: call.at })
}

/** Convert one WorkBuddy session. Missing or malformed lines are skipped conservatively. */
export function convertWorkBuddySession(session: WorkBuddySessionRecord): ConvertedAgentSession {
  const path = session.bodyPath
  const records = path === undefined ? [] : parseJsonLines(path)
  const id = migrationSessionId('workbuddy', session.threadId)
  const baseTime = session.createdAtMs > 0 ? session.createdAtMs : session.updatedAtMs
  let fallbackTime = baseTime
  const nextTime = (value: unknown): number => {
    const time = timestampOf(value, fallbackTime)
    fallbackTime = Math.max(fallbackTime + 1, time)
    return time
  }

  const rawTurns: DraftTurn[] = []
  let current: DraftTurn | undefined
  const ensureTurn = (at: number): DraftTurn => {
    if (current === undefined) {
      current = { userMessages: [], items: [], startedAtMs: at, completedAtMs: at }
      rawTurns.push(current)
    }
    return current
  }
  const finishTurn = (at: number): void => {
    if (current !== undefined) {
      current.completedAtMs = Math.max(current.completedAtMs ?? at, at)
      if (current.userMessages.length === 0 && current.items.length === 0) rawTurns.pop()
      current = undefined
    }
  }

  const callById = new Map<string, MutableToolCall>()
  let titleFromTranscript = ''
  let eventIndex = 0
  for (const event of records) {
    const type = stringValue(event.type)
    const at = nextTime(event.timestamp)
    if (type === 'ai-title') {
      titleFromTranscript ||= stringValue(event.aiTitle)
      continue
    }
    if (type === 'message') {
      const role = stringValue(event.role).toLowerCase()
      if (role === 'user') {
        const text = extractWorkBuddyUserText(event.content)
        if (text === '') continue
        if (current !== undefined && current.items.length > 0) finishTurn(at)
        const turn = ensureTurn(at)
        turn.userMessages.push({ content: [{ type: 'text', text }], at })
        turn.startedAtMs = Math.min(turn.startedAtMs ?? at, at)
        turn.completedAtMs = Math.max(turn.completedAtMs ?? at, at)
        continue
      }
      if (role === 'assistant') {
        const texts = extractMessageText(event)
        if (texts.length === 0) continue
        const turn = ensureTurn(at)
        turn.items.push({ kind: 'assistant', texts, at })
        turn.completedAtMs = at
        continue
      }
      continue
    }
    if (type === 'reasoning') {
      const texts = extractReasoningTexts(event)
      if (texts.length === 0) continue
      const turn = ensureTurn(at)
      turn.items.push({ kind: 'reasoning', texts, at })
      turn.completedAtMs = at
      continue
    }
    if (type === 'function_call') {
      const callId = stringValue(event.callId) || stringValue(event.id) || `workbuddy-call-${eventIndex}`
      const existing = callById.get(callId)
      if (existing !== undefined) {
        existing.name = stringValue(event.name, existing.name)
        existing.arguments = argumentText(event.arguments)
        existing.at = at
        continue
      }
      const call: MutableToolCall = {
        callId,
        name: stringValue(event.name, 'tool'),
        arguments: argumentText(event.arguments),
        output: '(无输出)',
        isError: false,
        at,
      }
      if (typeof event.cwd === 'string' && event.cwd.trim() !== '') call.cwd = event.cwd
      callById.set(callId, call)
      const turn = ensureTurn(at)
      pushCallItem(turn, call)
      turn.completedAtMs = at
      eventIndex += 1
      continue
    }
    if (type === 'function_call_result') {
      const callId = stringValue(event.callId) || stringValue(event.id) || `workbuddy-result-${eventIndex}`
      let call = callById.get(callId)
      if (call === undefined) {
        call = {
          callId,
          name: stringValue(event.name, 'tool'),
          arguments: '{}',
          output: '(无输出)',
          isError: false,
          at,
        }
        callById.set(callId, call)
        const turn = ensureTurn(at)
        pushCallItem(turn, call)
      }
      if (call.name === 'tool' && stringValue(event.name) !== '') call.name = stringValue(event.name)
      call.output = extractToolOutput(event.output)
      call.isError = isErrorStatus(event.status) || event.isError === true
      call.at = at
      const turn = ensureTurn(at)
      turn.completedAtMs = at
      eventIndex += 1
    }
  }
  finishTurn(fallbackTime)

  const turns: readonly NormalizedTurn[] = rawTurns.map((turn, index) => ({
    userMessages: turn.userMessages,
    items: turn.items,
    status: index === rawTurns.length - 1 && session.running ? 'active' : 'completed',
    ...(turn.startedAtMs === undefined ? {} : { startedAtMs: turn.startedAtMs }),
    ...(turn.completedAtMs === undefined ? {} : { completedAtMs: turn.completedAtMs }),
  }))
  const title = session.title.startsWith('未命名会话') && titleFromTranscript !== ''
    ? titleFromTranscript
    : session.title
  return buildNormalizedSession({
    id,
    sourceKey: `workbuddy-${session.threadId}`,
    title,
    cwd: session.cwd,
    createdAtMs: session.createdAtMs,
    updatedAtMs: session.updatedAtMs,
    model: session.model ?? 'workbuddy-import',
    modelProvider: session.modelProvider ?? 'workbuddy',
    turns,
  })
}
