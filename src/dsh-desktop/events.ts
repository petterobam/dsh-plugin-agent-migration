/** Read and inspect native DeepSeek Harness session logs without mutating them. */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'

export type JsonRecord = Record<string, unknown>

export interface NativeDshHeader {
  readonly version: number
  readonly id: string
  readonly createdAt: number
  readonly cwd: string
}

export interface NativeDshEvent {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: JsonRecord
}

export interface NativeDshLog {
  readonly header: NativeDshHeader
  readonly events: readonly NativeDshEvent[]
}

export interface NativeDshSummary {
  readonly title: string
  readonly firstUserText: string
  readonly model?: string
  readonly modelProvider?: string
  readonly createdAtMs: number
  readonly updatedAtMs: number
  readonly userMessages: number
  readonly assistantMessages: number
  readonly toolCalls: number
  readonly toolResults: number
  readonly runningTurns: number
  readonly visibleContent: boolean
}

export function recordOf(value: unknown): JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonRecord
    : {}
}

export function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function numberValue(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

export function capText(value: string, cap = 200_000): string {
  return value.length > cap ? `${value.slice(0, cap)}\n\n…（该条内容过长，导入时截断至 ${cap} 字符）` : value
}

export function textParts(value: unknown): readonly string[] {
  if (typeof value === 'string') return value.trim() === '' ? [] : [value]
  if (!Array.isArray(value)) return []
  const result: string[] = []
  for (const raw of value) {
    const part = recordOf(raw)
    if (stringValue(part.type) === 'text' && typeof part.text === 'string' && part.text.trim() !== '') {
      result.push(part.text)
    }
  }
  return result
}

function uniqueText(values: readonly string[]): readonly string[] {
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

export function cleanedUserText(value: unknown): string {
  const text = uniqueText(textParts(value)).join('\n').trim()
  if (text === '') return ''
  if (text.startsWith('【环境变更提示】本会话已从')) return ''
  const withoutRuntimeBlocks = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gu, '').trim()
  return withoutRuntimeBlocks
}

export function isUserPayload(value: unknown, requireUserSource = false): boolean {
  const payload = recordOf(value)
  const source = recordOf(payload.source)
  const sourceKind = stringValue(source.kind).toLowerCase()
  if (['runtime-context', 'time-context', 'tool', 'model', 'user-approval'].includes(sourceKind)) return false
  if (requireUserSource && sourceKind !== 'user') return false
  return cleanedUserText(payload.content) !== ''
}

export function toolResultText(value: unknown): string {
  const direct = typeof value === 'string' ? value : ''
  if (direct.trim() !== '') return capText(direct)
  const texts: string[] = []
  const visit = (current: unknown, depth: number): void => {
    if (depth > 8 || current === null || current === undefined) return
    if (typeof current === 'string') {
      if (current.trim() !== '') texts.push(current)
      return
    }
    if (Array.isArray(current)) {
      for (const entry of current) visit(entry, depth + 1)
      return
    }
    if (typeof current !== 'object') return
    const record = current as JsonRecord
    if (typeof record.text === 'string') {
      if (record.text.trim() !== '') texts.push(record.text)
      return
    }
    for (const key of ['content', 'output', 'message', 'result', 'parts'] as const) {
      if (key in record) visit(record[key], depth + 1)
    }
  }
  visit(value, 0)
  return capText(uniqueText(texts).join('\n') || '(无输出)')
}

function compressedPayload(path: string): Buffer {
  const raw = readFileSync(path)
  return path.endsWith('.zstd') ? zstdDecompressSync(raw) : raw
}

export function readNativeDshLog(path: string): NativeDshLog {
  if (!existsSync(path)) throw new Error(`会话正文不存在：${path}`)
  const lines = compressedPayload(path).toString('utf8').split(/\r?\n/u)
  const records: JsonRecord[] = []
  for (const line of lines) {
    if (line.trim() === '') continue
    try {
      const parsed: unknown = JSON.parse(line)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) records.push(parsed as JsonRecord)
    } catch {
      // A partially written final line is not a valid event; preserve every complete line before it.
    }
  }
  const physicalHeader = records.shift()
  if (physicalHeader === undefined || stringValue(physicalHeader.type) !== 'session') {
    throw new Error('原生会话缺少 session 头')
  }
  const id = stringValue(physicalHeader.id)
  if (id === '') throw new Error('原生会话头缺少 id')
  const events: NativeDshEvent[] = []
  for (const record of records) {
    const type = stringValue(record.type)
    if (type === '') continue
    events.push({
      type,
      seq: Math.max(0, Math.trunc(numberValue(record.seq))),
      time: Math.max(0, Math.trunc(numberValue(record.time))),
      data: recordOf(record.data),
    })
  }
  return {
    header: {
      version: Math.trunc(numberValue(physicalHeader.version)),
      id,
      createdAt: Math.max(0, Math.trunc(numberValue(physicalHeader.createdAt))),
      cwd: typeof physicalHeader.cwd === 'string' ? physicalHeader.cwd.trim() : '',
    },
    events,
  }
}

function modelFields(event: NativeDshEvent): { readonly model?: string; readonly provider?: string } {
  const data = event.data
  if (event.type === 'model/selection') {
    return {
      ...(stringValue(data.model) === '' ? {} : { model: stringValue(data.model) }),
      ...(stringValue(data.provider) === '' ? {} : { provider: stringValue(data.provider) }),
    }
  }
  if (event.type === 'request/context') {
    return {
      ...(stringValue(data.model) === '' ? {} : { model: stringValue(data.model) }),
      ...(stringValue(data.provider) === '' ? {} : { provider: stringValue(data.provider) }),
    }
  }
  if (event.type !== 'assistant/message') return {}
  const message = recordOf(data.message)
  const source = recordOf(message.source)
  return {
    ...(stringValue(source.model) === '' ? {} : { model: stringValue(source.model) }),
    ...(stringValue(source.provider) === '' ? {} : { provider: stringValue(source.provider) }),
  }
}

export function summarizeNativeDshLog(log: NativeDshLog, fileUpdatedAtMs = 0): NativeDshSummary {
  let title = ''
  let firstUserText = ''
  let model: string | undefined
  let modelProvider: string | undefined
  let userMessages = 0
  let assistantMessages = 0
  let toolCalls = 0
  let toolResults = 0
  let latestTime = log.header.createdAt
  const startedTurns = new Set<number>()
  const endedTurns = new Set<number>()
  const acceptUserText = (text: string, at: number): void => {
    if (text === '') return
    userMessages += 1
    if (firstUserText === '') firstUserText = text
    if (latestTime <= 0) latestTime = at
  }

  for (const event of log.events) {
    latestTime = Math.max(latestTime, event.time)
    const data = event.data
    const modelFieldsValue = modelFields(event)
    if (modelFieldsValue.model !== undefined) model = modelFieldsValue.model
    if (modelFieldsValue.provider !== undefined) modelProvider = modelFieldsValue.provider
    if (event.type === 'session/title') {
      const next = stringValue(data.title)
      if (next !== '') title = next
      continue
    }
    if (event.type === 'turn/start') {
      const turn = Math.trunc(numberValue(data.turn))
      if (turn > 0) startedTurns.add(turn)
      continue
    }
    if (event.type === 'turn/end') {
      const turn = Math.trunc(numberValue(data.turn))
      if (turn > 0) endedTurns.add(turn)
      continue
    }
    if (event.type === 'agent/inbox/spliced') {
      const inserted = Array.isArray(data.inserted) ? data.inserted : []
      for (const entry of inserted) {
        if (!isUserPayload(entry, true)) continue
        acceptUserText(cleanedUserText(recordOf(entry).content), event.time)
      }
      continue
    }
    if (event.type === 'user/message') {
      if (isUserPayload(data)) acceptUserText(cleanedUserText(data.content), event.time)
      const content = Array.isArray(data.content) ? data.content : []
      if (content.some((part) => ['tool-result', 'tool_result'].includes(stringValue(recordOf(part).type)))) toolResults += 1
      continue
    }
    if (event.type === 'assistant/message') {
      const message = recordOf(data.message)
      const content = Array.isArray(message.content) ? message.content : []
      if (content.some((part) => ['text', 'reasoning', 'tool-call', 'tool_call'].includes(stringValue(recordOf(part).type)))) {
        assistantMessages += 1
      }
      continue
    }
    if (event.type === 'tool/call') toolCalls += 1
    if (event.type === 'tool/result') toolResults += 1
  }

  const createdAtMs = log.header.createdAt > 0 ? log.header.createdAt : log.events.find((event) => event.time > 0)?.time ?? 0
  const runningTurns = [...startedTurns].filter((turn) => !endedTurns.has(turn)).length
  const updatedAtMs = Math.max(createdAtMs, latestTime, fileUpdatedAtMs)
  return {
    title,
    firstUserText,
    ...(model === undefined ? {} : { model }),
    ...(modelProvider === undefined ? {} : { modelProvider }),
    createdAtMs,
    updatedAtMs,
    userMessages,
    assistantMessages,
    toolCalls,
    toolResults,
    runningTurns,
    visibleContent: userMessages > 0 || assistantMessages > 0 || toolCalls > 0 || toolResults > 0,
  }
}

export function fileUpdatedAt(path: string): number {
  try {
    return statSync(path).mtimeMs
  } catch {
    return 0
  }
}
