/**
 * codex/start —— 外部 Codex 成员域的接线（2026-12-08，199）。
 *
 * 软挂载纪律照 skill：整段 try/catch 在 index.ts；这里 stop() 幂等、失败只留中文日志。
 * 不注册工具（group_invite_codex / group_interrupt 挂在 groups 域的工具表里，经桥接口调这里）。
 *
 * 接入链路（探明细节见 connection.ts 文件头）：
 * 标准 control socket（~/.codex/app-server-control/app-server-control.sock）活着就用它（真 A2）；
 * 不活则自起 app-server --listen unix://<私有目录 sock>（与桌面共享 ~/.codex），经 proxy+WS 接入。
 */
import os from 'node:os'
import path from 'node:path'
import type { Groups } from '../groups/service.js'
import { CodexConnection, resolveCodexExe, type SpawnFn, type TimerHandle, type WsLike } from './connection.js'
import { sendQueueMessage } from './queue.js'
import { CodexService } from './service.js'
import { CodexTransport } from './transport.js'
import type { Duplex } from 'node:stream'

export interface CodexHandle {
  stop(): void
  readonly probe: Record<string, string>
  readonly service: CodexService
}

export interface CodexStartInput {
  dshHome: string
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
  /** 调用时读群服务（groups 先 start）。 */
  getGroups: () => Groups | undefined
  /** 测试注入。 */
  spawn?: SpawnFn
  createWebSocket?: (duplex: Duplex) => WsLike
  schedule?: (fn: () => void, ms: number) => TimerHandle
  cancel?: (handle: TimerHandle) => void
  exePath?: string
  maxWaitMs?: number
  idleBatchMs?: number
  backoffMs?: number[]
  /** 不自起 app-server（只认标准 socket）时置 true。 */
  noOwnServer?: boolean
}

export function startCodex(input: CodexStartInput): CodexHandle {
  const probe: Record<string, string> = {}
  const base = path.join(input.dshHome, 'storages', 'dsh-remote-dafeiyu', 'codex')
  const ownDir = path.join(base, 'server')
  const standardSocket = path.join(os.homedir(), '.codex', 'app-server-control', 'app-server-control.sock')
  const connection = new CodexConnection({
    exePath: input.exePath ?? (() => resolveCodexExe(input.spawn)),
    socketPath: standardSocket,
    ...(input.noOwnServer === true ? {} : { ownServer: { dir: ownDir, socketPath: path.join(ownDir, 'app-server.sock') } }),
    ...(input.spawn === undefined ? {} : { spawn: input.spawn }),
    ...(input.createWebSocket === undefined ? {} : { createWebSocket: input.createWebSocket }),
    ...(input.schedule === undefined ? {} : { schedule: input.schedule }),
    ...(input.cancel === undefined ? {} : { cancel: input.cancel }),
    ...(input.backoffMs === undefined ? {} : { backoffMs: input.backoffMs }),
    log: input.log,
  })
  let service: CodexService
  /*
   * queue 只递话通道（拍板 4）：codex queue --thread <id> --message <合并后整段>。
   * exe 懒解析（Get-AppxPackage 取最新，别硬编码版本号）＋缓存；spawn 可注入供判据。
   */
  let queueExePromise: Promise<string> | undefined
  const queueExe = (): Promise<string> =>
    queueExePromise ??= input.exePath !== undefined ? Promise.resolve(input.exePath) : resolveCodexExe(input.spawn)
  const transport = new CodexTransport({
    connection,
    sendQueue: (threadId, text) => queueExe().then((exe) => sendQueueMessage(exe, threadId, text, input.spawn)),
    ...(input.maxWaitMs === undefined ? {} : { maxWaitMs: input.maxWaitMs }),
    ...(input.idleBatchMs === undefined ? {} : { idleBatchMs: input.idleBatchMs }),
    ...(input.schedule === undefined ? {} : { schedule: input.schedule }),
    ...(input.cancel === undefined ? {} : { cancel: input.cancel }),
    log: input.log,
    onError: (bucketKey, message) => service.onFlushError(bucketKey, message),
    // 204：投递健康度（重试/桌面占用/永久停用/恢复）→ 合并审计 + 成员状态
    onDeliveryState: (bucketKey, event) => service.onDeliveryState(bucketKey, event),
    onItem: (threadId, item) => service.onItem(threadId, item),
    onTurnCompleted: (threadId, turn) => service.onTurnCompleted(threadId, turn),
  })
  service = new CodexService({
    connection,
    transport,
    getGroups: input.getGroups,
    overflowDir: path.join(input.dshHome, 'storages', 'dsh-remote-dafeiyu', 'groups', 'codex-overflow'),
    log: input.log,
  })
  connection.start()
  probe.connection = 'started'
  input.log('Codex 外部成员接入已启动（标准 socket 不活时自起 app-server，经 proxy+WS）')
  let stopped = false
  return {
    probe,
    service,
    stop(): void {
      if (stopped) return
      stopped = true
      try { service.stop() } catch { /* 停机不许抛 */ }
    },
  }
}
