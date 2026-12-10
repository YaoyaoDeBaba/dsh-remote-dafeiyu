/**
 * minimax/start —— MiniMax 外部成员域的接线（独立启动入口；index 走 startCliAgents 合并启动）。
 */
import { startCliAgents, type CliAgentsHandle, type CliAgentsStartInput } from '../cliagent/start.js'
import { minimaxAdapter } from './transport.js'

export type MinimaxHandle = CliAgentsHandle

export function startMinimax(input: Omit<CliAgentsStartInput, 'adapters'>): MinimaxHandle {
  return startCliAgents({ ...input, adapters: [minimaxAdapter] })
}
