/**
 * codebuddy/service —— 只装 codebuddy adapter 的 CLI 服务（测试/嵌入用；index 用合并服务）。
 */
import { CliAgentsService, type CliAgentServiceOptions } from '../cliagent/service.js'
import { codebuddyAdapter } from './transport.js'

export function createCodebuddyService(options: Omit<CliAgentServiceOptions, 'adapters'>): CliAgentsService {
  return new CliAgentsService({ ...options, adapters: [codebuddyAdapter] })
}
