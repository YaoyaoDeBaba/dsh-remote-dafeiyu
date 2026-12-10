/**
 * minimax/transport —— mcode 的 argv 与 JSON 解析（2026-12-10，206）。
 *
 * 冻结契约 206 的 argv（顺序不能改，判据钉着）：
 *   mcode exec --cwd <cwd> --permission full --timeout <N>s --max-steps 60
 *         --model <model> --effort <effort> --output-format json [--session <key>] --input -
 * stdin = 任务正文；结果取 stdout 末行 exec.result JSON。
 */
import type { CliAdapter, CliInvocationInput, CliParseResult } from '../cliagent/types.js'
import { lastJsonObject, modelNameOf } from '../cliagent/types.js'
import {
  MINIMAX_AGENT,
  MINIMAX_DEFAULT_EFFORT,
  MINIMAX_DEFAULT_MODEL,
  MINIMAX_EFFORTS,
  MINIMAX_INSTALL_HINT,
  MINIMAX_LABEL,
  MINIMAX_MODELS,
} from './types.js'

export function minimaxInvocation(input: CliInvocationInput): { argv: string[]; input: string } {
  return {
    argv: [
      'exec',
      '--cwd',
      input.cwd,
      '--permission',
      'full',
      '--timeout',
      input.timeoutSec + 's',
      '--max-steps',
      String(input.maxSteps),
      '--model',
      input.model,
      '--effort',
      input.effort,
      '--output-format',
      'json',
      ...(input.sessionKey === undefined || input.sessionKey.trim() === '' ? [] : ['--session', input.sessionKey]),
      '--input',
      '-',
    ],
    input: input.prompt,
  }
}

function errorOf(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim() !== '') return value.trim()
  if (value === null || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const message = record.message ?? record.code ?? record.detail
  return typeof message === 'string' && message.trim() !== '' ? message.trim() : JSON.stringify(record).slice(0, 300)
}

/** 解析 mcode 的末行 exec.result（status: completed / blocked / failed）。 */
export function parseMinimaxResult(stdout: string): CliParseResult | undefined {
  const json = lastJsonObject(stdout)
  if (json === undefined) return undefined
  const rawStatus = String(json.status ?? '')
  if (json.type !== 'exec.result' && json.answer === undefined && rawStatus === '' && json.sessionId === undefined) {
    return undefined
  }
  // 2026-12-10 真机实测（208 联调抓到）：mcode exec 的成功状态是 **succeeded**（不是 completed），
  // 正文在 **output**（不是 answer）。原实现把成功回合判成 failed、正文取空 —— 群投递一直报
  // 「CLI 回合失败（status=failed）」。三个成功别名都认，answer 保留兜底。
  const okStatus = rawStatus === 'succeeded' || rawStatus === 'completed' || rawStatus === 'success'
  const status: CliParseResult['status'] =
    okStatus ? 'completed' : rawStatus === 'blocked' || rawStatus === 'awaiting-user-continuation' ? 'blocked' : 'failed'
  const answer = json.output ?? json.answer
  const output =
    typeof answer === 'string'
      ? answer
      : answer === null || answer === undefined
        ? ''
        : JSON.stringify(answer)
  return {
    status,
    output,
    ...(typeof json.sessionId === 'string' && json.sessionId !== '' ? { sessionId: json.sessionId } : {}),
    ...(modelNameOf(json.model) === undefined ? {} : { servedModel: modelNameOf(json.model) }),
    ...(errorOf(json.error) === undefined ? {} : { error: errorOf(json.error) }),
    raw: json,
  }
}

export const minimaxAdapter: CliAdapter = {
  id: MINIMAX_AGENT,
  label: MINIMAX_LABEL,
  exeNames: ['mcode'],
  defaultModel: MINIMAX_DEFAULT_MODEL,
  models: MINIMAX_MODELS,
  defaultEffort: MINIMAX_DEFAULT_EFFORT,
  efforts: MINIMAX_EFFORTS,
  supportsEffort: true,
  installHint: MINIMAX_INSTALL_HINT,
  transport: 'cli',
  capabilities: { policy: true, interrupt: true, observe: false },
  buildInvocation: minimaxInvocation,
  parseResult: parseMinimaxResult,
}
