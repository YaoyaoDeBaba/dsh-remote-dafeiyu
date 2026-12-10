/**
 * qoder/start —— Qoder 外部成员域的接线（独立启动入口；index 走 startCliAgents 合并启动）。
 */
import { startCliAgents, type CliAgentsHandle, type CliAgentsStartInput } from '../cliagent/start.js'
import { qoderAdapter } from './transport.js'

export type QoderHandle = CliAgentsHandle

export function startQoder(input: Omit<CliAgentsStartInput, 'adapters'>): QoderHandle {
  return startCliAgents({ ...input, adapters: [qoderAdapter] })
}
