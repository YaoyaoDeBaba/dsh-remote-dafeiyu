/**
 * minimax/service —— 只装 minimax adapter 的 CLI 服务（测试/嵌入用；index 用合并服务）。
 */
import { CliAgentsService, type CliAgentServiceOptions } from '../cliagent/service.js'
import { minimaxAdapter } from './transport.js'

export function createMinimaxService(options: Omit<CliAgentServiceOptions, 'adapters'>): CliAgentsService {
  return new CliAgentsService({ ...options, adapters: [minimaxAdapter] })
}
