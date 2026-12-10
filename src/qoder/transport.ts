/**
 * qoder/transport —— Qoder CLI 的 argv 与 JSON 解析（2026-12-10，206）。
 *
 * 冻结契约 206 的 argv：
 *   qoder -p --output-format json [--model <m>] [--max-turns 60] [--resume <key>]
 * stdin = 任务正文；结果取 stdout 末行 JSON 的 result / session 字段。
 * Qoder 不支持 effort（没有 --effort）：supportsEffort=false，策略里的 effort 只记录不传。
 */
import type { CliAdapter, CliInvocationInput, CliParseResult } from '../cliagent/types.js'
import { lastJsonObject } from '../cliagent/types.js'
import {
  QODER_AGENT,
  QODER_DEFAULT_EFFORT,
  QODER_DEFAULT_MODEL,
  QODER_EFFORTS,
  QODER_INSTALL_HINT,
  QODER_LABEL,
  QODER_MODELS,
} from './types.js'

export function qoderInvocation(input: CliInvocationInput): { argv: string[]; input: string } {
  const model = String(input.model ?? '').trim()
  return {
    argv: [
      '-p',
      '--output-format',
      'json',
      ...(model === '' ? [] : ['--model', model]),
      '--max-turns',
      String(input.maxSteps),
      ...(input.sessionKey === undefined || input.sessionKey.trim() === '' ? [] : ['--resume', input.sessionKey]),
    ],
    input: input.prompt,
  }
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  return JSON.stringify(value)
}

/** 解析 Qoder 的末行 JSON：result 正文 + session_id 续接键 + is_error/subtype 判失败。 */
export function parseQoderResult(stdout: string): CliParseResult | undefined {
  const json = lastJsonObject(stdout)
  if (json === undefined) return undefined
  const hasShape =
    json.result !== undefined || json.session_id !== undefined || json.sessionId !== undefined ||
    json.type === 'result' || json.subtype !== undefined || json.is_error !== undefined
  if (!hasShape) return undefined
  const failed = json.is_error === true || json.subtype === 'error' || json.status === 'error' || json.status === 'failed'
  const sessionRaw = json.session_id ?? json.sessionId ?? (json.session as Record<string, unknown> | undefined)?.id
  const output = textOf(json.result ?? json.answer ?? json.response ?? '')
  const errorRaw = json.error ?? json.error_message ?? json.message
  return {
    status: failed ? 'failed' : 'completed',
    output,
    ...(typeof sessionRaw === 'string' && sessionRaw !== '' ? { sessionId: sessionRaw } : {}),
    ...(errorRaw === undefined || errorRaw === null ? {} : { error: textOf(errorRaw).slice(0, 300) }),
    raw: json,
  }
}

export const qoderAdapter: CliAdapter = {
  id: QODER_AGENT,
  label: QODER_LABEL,
  exeNames: ['qoder', 'qoderclicn'],
  defaultModel: QODER_DEFAULT_MODEL,
  models: QODER_MODELS,
  defaultEffort: QODER_DEFAULT_EFFORT,
  efforts: QODER_EFFORTS,
  supportsEffort: false,
  installHint: QODER_INSTALL_HINT,
  transport: 'cli',
  capabilities: { policy: true, interrupt: true, observe: false },
  buildInvocation: qoderInvocation,
  parseResult: parseQoderResult,
}
