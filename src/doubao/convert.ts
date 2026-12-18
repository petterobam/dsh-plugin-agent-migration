/** Convert a DoubaoWork local Agent-mode session into a deterministic DSH v4 log. */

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
import type { DoubaoAgentRecord, DoubaoSessionRecord } from './inventory.ts'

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

function recordOf(value: unknown): JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {}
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
  for (const key of ['content', 'output', 'message', 'summary', 'parts'] as const) {
    if (key in record) collectText(record[key], output, depth + 1)
  }
}

function uniqueTexts(values: readonly string[], cap: boolean): readonly string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    const text = cap ? capText(value) : value
    if (text.trim() === '' || seen.has(text)) continue
    seen.add(text)
    result.push(text)
  }
  return result
}

function extractTexts(value: unknown, cap = true): readonly string[] {
  const texts: string[] = []
  collectText(value, texts)
  return uniqueTexts(texts, cap)
}

function extractOutput(value: unknown): string {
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

function parseJsonLines(path: string | undefined): readonly JsonRecord[] {
  if (path === undefined || !existsSync(path)) return []
  const records: JsonRecord[] = []
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/u)) {
    if (line.trim() === '') continue
    try {
      const parsed: unknown = JSON.parse(line)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        records.push(parsed as JsonRecord)
      }
    } catch {
      // Ignore a partially-written trailing line.
    }
  }
  return records
}

interface AgentConversion {
  readonly items: readonly NormalizedTurnItem[]
  readonly fallbackUserTexts: readonly { readonly text: string; readonly at: number }[]
  readonly lastTime: number
}

function convertAgent(agent: DoubaoAgentRecord, baseTime: number): AgentConversion {
  const records = parseJsonLines(agent.trajectoryPath)
  const items: NormalizedTurnItem[] = []
  const calls = new Map<string, MutableToolCall>()
  const userTexts: Array<{ text: string; at: number }> = []
  let clock = baseTime
  let index = 0
  const nextTime = (): number => {
    clock = Math.max(clock + 1, baseTime)
    return clock
  }
  const addCall = (rawCall: JsonRecord, at: number): void => {
    const rawId = stringValue(rawCall.id) || `doubao-call-${agent.agentId}-${index}`
    const existing = calls.get(rawId)
    if (existing !== undefined) return
    const fn = recordOf(rawCall.function)
    const call: MutableToolCall = {
      callId: rawId,
      name: stringValue(fn.name) || stringValue(rawCall.name, 'tool'),
      arguments: argumentText(fn.arguments ?? rawCall.arguments ?? rawCall.input ?? {}),
      output: '(无输出)',
      isError: false,
      at,
    }
    calls.set(rawId, call)
    items.push({ kind: 'tool-call', call: call as NormalizedToolCall, at })
    index += 1
  }

  for (const record of records) {
    const at = nextTime()
    const role = stringValue(record.role).toLowerCase()
    if (role === 'user') {
      const text = extractTexts(record.content).join('\n')
      if (text !== '') userTexts.push({ text, at })
      continue
    }
    if (role === 'assistant') {
      const texts = extractTexts(record.content)
      if (texts.length > 0) items.push({ kind: 'assistant', texts, at })
      const rawCalls = Array.isArray(record.tool_calls)
        ? record.tool_calls
        : typeof record.tool_calls === 'string'
          ? (() => {
              try {
                const parsed: unknown = JSON.parse(record.tool_calls)
                return Array.isArray(parsed) ? parsed : []
              } catch {
                return []
              }
            })()
          : []
      for (const rawCall of rawCalls) addCall(recordOf(rawCall), at)
      continue
    }
    if (role === 'tool') {
      const rawId = stringValue(record.tool_call_id) || stringValue(record.callId)
      let call = calls.get(rawId)
      if (call === undefined) {
        call = {
          callId: rawId || `doubao-result-${agent.agentId}-${index}`,
          name: stringValue(record.name, 'tool'),
          arguments: '{}',
          output: '(无输出)',
          isError: false,
          at,
        }
        calls.set(rawId, call)
        items.push({ kind: 'tool-call', call: call as NormalizedToolCall, at })
      }
      call.output = extractOutput(record.content ?? record.output)
      call.isError = record.is_error === true || record.isError === true
      call.at = at
      index += 1
    }
  }
  return { items, fallbackUserTexts: userTexts, lastTime: clock }
}

/** Convert assignment requirements plus every selected local main-agent trajectory. */
export function convertDoubaoSession(session: DoubaoSessionRecord): ConvertedAgentSession {
  const id = migrationSessionId('doubao-work', session.threadId)
  const baseTime = session.createdAtMs > 0 ? session.createdAtMs : session.updatedAtMs > 0 ? session.updatedAtMs : 1
  const conversions = session.agents.map((agent, index) => convertAgent(agent, baseTime + index))
  const items = conversions.flatMap((conversion) => conversion.items)
  const requirements: NormalizedUserMessage[] = session.requirements.map((requirement) => ({
    content: [{ type: 'text' as const, text: capText(requirement.text) }],
    at: requirement.at > 0 ? requirement.at : baseTime,
  }))
  if (requirements.length === 0) {
    for (const conversion of conversions) {
      for (const entry of conversion.fallbackUserTexts) {
        requirements.push({ content: [{ type: 'text', text: capText(entry.text) }], at: entry.at })
      }
    }
  }
  const allTimes = [
    ...requirements.map((message) => message.at),
    ...items.map((item) => item.at),
  ].filter((time) => Number.isFinite(time) && time > 0)
  const startedAtMs = allTimes.length > 0 ? Math.min(...allTimes) : baseTime
  const completedAtMs = Math.max(session.updatedAtMs, ...allTimes, startedAtMs)
  const turns: readonly NormalizedTurn[] = [{
    userMessages: requirements,
    items,
    status: session.running ? 'active' : 'completed',
    startedAtMs,
    completedAtMs,
  }]
  return buildNormalizedSession({
    id,
    sourceKey: `doubao-${session.threadId}`,
    title: session.title,
    cwd: session.cwd,
    createdAtMs: session.createdAtMs,
    updatedAtMs: session.updatedAtMs,
    model: 'doubao-work',
    modelProvider: session.modelProvider ?? 'doubao-work',
    turns,
  })
}
