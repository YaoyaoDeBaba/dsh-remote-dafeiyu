/**
 * platform/wechatide-probe —— `WechatIdePort` 的**子进程适配器**（本仓唯一 `child_process` 落点）。
 *
 * ## 为什么适配器在 platform、逻辑在 wechatide-probe
 *
 * probe.mjs 是 2-3本地服工作区里的一个 Node 脚本（`_work/tools/probe.mjs`，7 个动作）。
 * 换一台机器（或者以后改成走 MCP 通道调同一套 automation）时，要换的只有"怎么把动作送出去"，
 * 动作枚举 / 入参归一 / 错误分类 / 回包整形一行都不该动。所以：
 *
 * - `src/wechatide-probe/` = 纯逻辑（**不 import `node:child_process`**，判据里有静态断言）；
 * - 这个文件 = `spawn`，只负责把 argv 交给子进程并把 stdout/stderr/退出码原样搬回去。
 *
 * ## 三个必须自己兜住的失败形态（否则 core 会被拖死）
 *
 * 1. `spawn` 同步抛（EPERM / 路径不对）：翻成 `failure`，**不是** reject —— core 那条链
 *    在 `execute` 里，抛出去模型只能看到一句栈；
 * 2. 子进程超时（`shot` 最坏给到 180s）：kill 掉并标 `failure`，别让工具挂到宿主超时；
 * 3. 子进程 exit 非 0 但 stdout 里有 JSON：**原样搬回去**，分类是 core 的事
 *    （probe.mjs 失败时仍会 emit 一份 `{ok:false,error}` 到 stdout）。
 */
import { spawn } from 'node:child_process'
import type { WechatIdePort, WechatIdeRequest, WechatIdeRunResult } from '../ports/index.js'
import { buildProbeArgs } from '../wechatide-probe/classify.js'

/** probe.mjs 的默认位置（2-3本地服工作区；换机时由调用方传 `script`）。 */
export const WECHATIDE_PROBE_SCRIPT = 'E:\\2-3本地服\\_work\\tools\\probe.mjs'

/** 默认上限：open 自己最多等 60s+40s，shot/pixels 单次 180s，再留余量。 */
export const WECHATIDE_PROBE_TIMEOUT_MS = 240_000

export interface WechatIdePortOptions {
  /** probe.mjs 的绝对路径；缺省用 `WECHATIDE_PROBE_SCRIPT`。 */
  script?: string
  /** 用哪个 node 起它；缺省 `process.execPath`（宿主自带的那个）。 */
  nodePath?: string
  /** 单次动作超时（毫秒）。 */
  timeoutMs?: number
  /** 追加/覆盖的环境变量（例如换机时要的代理）。 */
  env?: Record<string, string>
}

export function createWechatIdePort(options: WechatIdePortOptions = {}): WechatIdePort {
  const script = options.script ?? WECHATIDE_PROBE_SCRIPT
  const nodePath = options.nodePath ?? process.execPath
  const timeoutMs = options.timeoutMs ?? WECHATIDE_PROBE_TIMEOUT_MS

  return {
    run(request: WechatIdeRequest): Promise<WechatIdeRunResult> {
      const started = Date.now()
      const argv = [script, ...buildProbeArgs(request)]
      return new Promise<WechatIdeRunResult>((resolve) => {
        let stdout = ''
        let stderr = ''
        let settled = false
        let timer: ReturnType<typeof setTimeout> | undefined
        const finish = (result: WechatIdeRunResult): void => {
          if (settled) return
          settled = true
          if (timer !== undefined) clearTimeout(timer)
          resolve(result)
        }
        let child: ReturnType<typeof spawn>
        try {
          child = spawn(nodePath, argv, {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, ...(options.env ?? {}) },
          })
        } catch (error) {
          resolve({
            code: null,
            stdout: '',
            stderr: '',
            durationMs: Date.now() - started,
            failure: String((error as Error)?.message ?? error).slice(0, 200),
          })
          return
        }
        timer = setTimeout(() => {
          try {
            child.kill()
          } catch {
            /* 已经退出 */
          }
          finish({
            code: null,
            stdout,
            stderr,
            durationMs: Date.now() - started,
            failure: `超过 ${timeoutMs}ms 没返回，已杀掉子进程`,
          })
        }, timeoutMs)
        child.stdout?.on('data', (chunk: unknown) => {
          stdout += String(chunk)
        })
        child.stderr?.on('data', (chunk: unknown) => {
          stderr += String(chunk)
        })
        child.on('error', (error: Error) => {
          finish({
            code: null,
            stdout,
            stderr,
            durationMs: Date.now() - started,
            failure: String(error?.message ?? error).slice(0, 200),
          })
        })
        child.on('close', (code: number | null) => {
          finish({ code, stdout, stderr, durationMs: Date.now() - started })
        })
      })
    },
  }
}
