/**
 * codex/queue —— queue 只递话模式（2026-12-08 用户拍板 C）。
 *
 * 桌面持锁的旧线程外部 resume 会撞 active writer，改走 `codex queue --thread <id> --message <text>`
 * 把消息排进该线程的队列（桌面 app-server 自己拾取）。合并桶照旧：攒成一条 queue 消息再递。
 * 观测靠 thread/items/list 事后看账；叫停/直播/审批桥都不适用（桌面自己管）。
 *
 * spawn 可注入，判据用假件钉「合并成一条 + 解析 queueId + 失败中文错」。
 */
import { spawn as nodeSpawn } from 'node:child_process'
import type { SpawnFn } from './connection.js'

export interface QueueResult {
  ok: boolean
  queueId?: string
  message?: string
}

/** 递一条 queue 消息（已是合并后的整段）。失败报中文错，不静默。 */
export function sendQueueMessage(
  exe: string,
  threadId: string,
  text: string,
  spawnFn: SpawnFn = nodeSpawn,
  timeoutMs = 20_000,
): Promise<QueueResult> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (r: QueueResult): void => { if (!settled) { settled = true; clearTimeout(timer); resolve(r) } }
    const child = spawnFn(exe, ['queue', '--thread', threadId, '--message', text], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const timer = setTimeout(() => { try { child.kill() } catch { /* 忽略 */ } finish({ ok: false, message: 'codex queue 超时（' + timeoutMs + 'ms）' }) }, timeoutMs)
    child.stdout?.on('data', (c: Buffer) => { stdout += c.toString() })
    child.stderr?.on('data', (c: Buffer) => { stderr += c.toString() })
    child.on('error', (e) => finish({ ok: false, message: 'codex queue 起不来：' + String(e.message).slice(0, 120) }))
    child.on('exit', (code) => {
      const queueId = /Queued message ([a-f0-9-]+)/i.exec(stdout)?.[1]
      if (code === 0) finish({ ok: true, ...(queueId ? { queueId } : {}) })
      else finish({ ok: false, message: 'codex queue 失败（exit ' + String(code) + '）：' + (stderr || stdout).slice(0, 160) })
    })
  })
}
