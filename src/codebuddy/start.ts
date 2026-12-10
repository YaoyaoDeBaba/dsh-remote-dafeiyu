/**
 * codebuddy/start —— CodeBuddy 外部成员域的接线（独立启动入口；index 走 startCliAgents 合并启动）。
 */
import { startCliAgents, type CliAgentsHandle, type CliAgentsStartInput } from '../cliagent/start.js'
import { codebuddyAdapter } from './transport.js'

export type CodebuddyHandle = CliAgentsHandle

export function startCodebuddy(input: Omit<CliAgentsStartInput, 'adapters'>): CodebuddyHandle {
  return startCliAgents({ ...input, adapters: [codebuddyAdapter] })
}
