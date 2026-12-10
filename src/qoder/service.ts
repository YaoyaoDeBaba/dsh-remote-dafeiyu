/**
 * qoder/service —— 只装 qoder adapter 的 CLI 服务（测试/嵌入用；index 用合并服务）。
 */
import { CliAgentsService, type CliAgentServiceOptions } from '../cliagent/service.js'
import { qoderAdapter } from './transport.js'

export function createQoderService(options: Omit<CliAgentServiceOptions, 'adapters'>): CliAgentsService {
  return new CliAgentsService({ ...options, adapters: [qoderAdapter] })
}
