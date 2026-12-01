/**
 * request/store —— 「肥鱼写需求」的成本/执行预算配置（设置页那一栏的落点）。
 *
 * 为什么单独一个 JSON 而不是塞进 user-config.json：那份文件已经有两个写入方
 * （设置页「进阶」与搜索 token），每加一个写入方就多一次"谁覆盖谁"的机会；
 * 这份配置只有本域读写，独立文件最省事。路径固定在 dshHome 下。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export type RequestExecutor = 'agent' | 'subagent'
export type RequestEffort = 'low' | 'high' | 'max'

export interface RequestStages {
  reality: boolean
  domain: boolean
  frontier: boolean
  env: boolean
}

export interface RequestConfig {
  /** 谁来跑：当前会话的 agent 亲自跑，还是派子代理跑。 */
  executor: RequestExecutor
  /** executor=subagent 时用哪个模型（provider/model 字符串，空 = 用默认）。 */
  model: string
  effort: RequestEffort
  /** 四段调查勾选。A 现实 / B 专业 / C 前沿 / D 环境。 */
  stages: RequestStages
  /** 需求书写完后是否顺手跑一遍初版骨架。 */
  draftAfter: boolean
}

export const DEFAULT_REQUEST_CONFIG: RequestConfig = {
  executor: 'agent',
  model: '',
  effort: 'high',
  stages: { reality: true, domain: true, frontier: true, env: true },
  draftAfter: false,
}

/** 段闸顺序固定 A→B→C→D；勾选的段必须是**连续前缀**才跑得动（C 依赖 B 挑出的难点）。 */
export function depthFromStages(stages: RequestStages): number {
  if (!stages.reality || !stages.domain) return 2
  if (!stages.frontier) return 2
  if (!stages.env) return 3
  return 4
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/** 归一化：任何脏值都退回默认，绝不抛（设置页读盘时不许因为一行坏数据整栏打不开）。 */
export function normalizeRequestConfig(input: unknown): RequestConfig {
  const raw = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const stagesRaw = raw.stages !== null && typeof raw.stages === 'object' ? (raw.stages as Record<string, unknown>) : {}
  const executor: RequestExecutor = raw.executor === 'subagent' ? 'subagent' : 'agent'
  const effortRaw = String(raw.effort ?? '')
  const effort: RequestEffort = effortRaw === 'low' || effortRaw === 'max' ? (effortRaw as RequestEffort) : 'high'
  return {
    executor,
    model: typeof raw.model === 'string' ? raw.model.trim().slice(0, 120) : '',
    effort,
    stages: {
      reality: asBool(stagesRaw.reality, true),
      domain: asBool(stagesRaw.domain, true),
      frontier: asBool(stagesRaw.frontier, true),
      env: asBool(stagesRaw.env, true),
    },
    draftAfter: asBool(raw.draftAfter, false),
  }
}

export function requestConfigFile(dshHome: string): string {
  return path.join(dshHome, 'storages', 'dsh-remote-dafeiyu', 'request-config.json')
}

export function loadRequestConfig(file: string): RequestConfig {
  try {
    return normalizeRequestConfig(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return { ...DEFAULT_REQUEST_CONFIG, stages: { ...DEFAULT_REQUEST_CONFIG.stages } }
  }
}

export function saveRequestConfig(file: string, config: RequestConfig): void {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n', 'utf8')
}
