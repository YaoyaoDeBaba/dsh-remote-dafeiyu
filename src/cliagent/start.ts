/**
 * cliagent/start —— CLI 外部成员域的接线（2026-12-10，206）。
 *
 * 默认同时装 minimax + qoder + codebuddy（一个 service 持有三个 adapter，桶按 group|member 分键，互不干扰）；
 * minimax/start.ts、qoder/start.ts 是只装单个 adapter 的薄入口（测试/单独嵌入用）。
 */
import type { Groups } from '../groups/service.js'
import type { CliAdapter, CliRunner } from './types.js'
import { createCliRunner } from './runner.js'
import { CliAgentsService } from './service.js'
import { minimaxAdapter } from '../minimax/transport.js'
import { qoderAdapter } from '../qoder/transport.js'
import { codebuddyAdapter } from '../codebuddy/transport.js'
import { grokAdapter } from '../grok/transport.js'
import { kimiworkAdapter } from '../kimiwork/transport.js'

export interface CliAgentsHandle {
  stop(): void
  readonly probe: Record<string, string>
  readonly service: CliAgentsService
}

export interface CliAgentsStartInput {
  dshHome: string
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
  getGroups: () => Groups | undefined
  /** 缺省 = [minimaxAdapter, qoderAdapter, codebuddyAdapter, grokAdapter, kimiworkAdapter]。 */
  adapters?: ReadonlyArray<CliAdapter>
  /** 测试注入假运行器（零真实外部 turn）。 */
  runner?: CliRunner
  idleBatchMs?: number
  retryMax?: number
  retryBackoffMs?: number
  timeoutSec?: number
  maxSteps?: number
}

export function startCliAgents(input: CliAgentsStartInput): CliAgentsHandle {
  const adapters = input.adapters ?? [minimaxAdapter, qoderAdapter, codebuddyAdapter, grokAdapter, kimiworkAdapter]
  const runner = input.runner ?? createCliRunner()
  const service = new CliAgentsService({
    getGroups: input.getGroups,
    adapters,
    runner,
    ...(input.idleBatchMs === undefined ? {} : { idleBatchMs: input.idleBatchMs }),
    ...(input.retryMax === undefined ? {} : { retryMax: input.retryMax }),
    ...(input.retryBackoffMs === undefined ? {} : { retryBackoffMs: input.retryBackoffMs }),
    ...(input.timeoutSec === undefined ? {} : { timeoutSec: input.timeoutSec }),
    ...(input.maxSteps === undefined ? {} : { maxSteps: input.maxSteps }),
    log: input.log,
  })
  const probe: Record<string, string> = {
    agents: adapters.map((adapter) => adapter.id).join(','),
    runner: input.runner === undefined ? 'process' : 'injected',
  }
  input.log('CLI 外部成员接入已启动（' + probe.agents + '；超时/叫停共用进程树 kill）')
  let stopped = false
  return {
    probe,
    service,
    stop(): void {
      if (stopped) return
      stopped = true
      try {
        service.stop()
      } catch {
        /* 停机不许抛 */
      }
      try {
        runner.dispose?.()
      } catch {
        /* 停机不许抛 */
      }
    },
  }
}
