/**
 * grok/start —— Grok 外部成员域的接线（独立启动入口；index 走 startCliAgents 合并启动）。
 */
import { startCliAgents, type CliAgentsHandle, type CliAgentsStartInput } from '../cliagent/start.js'
import { grokAdapter } from './transport.js'

export type GrokHandle = CliAgentsHandle

export function startGrok(input: Omit<CliAgentsStartInput, 'adapters'>): GrokHandle {
  return startCliAgents({ ...input, adapters: [grokAdapter] })
}