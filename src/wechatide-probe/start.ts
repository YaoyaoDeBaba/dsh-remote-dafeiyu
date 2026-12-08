/**
 * wechatide-probe/start —— 这个域的接线：只软探测 `tools` 一面，没有路由、没有后台任务。
 *
 * 与 websearch/request 同一套纪律：
 * - `ctx.get?.('tools', true)` 第二参必须是 `true`（否则宿主没登记这一面时**会抛**，
 *   异常冒到 index 的 try 里，表现是"工具一个都没挂上"）；
 * - tools 是**晚到服务**：先 get 一次，再 500ms × 60 拍等；
 * - 失败只写 `probe` + 一行中文日志，绝不把远控主链路带下去；`stop` 幂等。
 *
 * 端口由**调用方注入**（index.ts 用 `createWechatIdePort()` 建）：这个文件不认
 * `node:child_process`，换机改走 MCP 通道时只换适配器。
 */
import type { WechatIdePort } from '../ports/index.js'
import { readWechatIdeGuideBody } from './guide.js'
import { createWechatIdeService } from './service.js'
import { buildWechatIdeProbeTools } from './tools.js'

interface LooseContext {
  get?<T>(name: string, optional: true): T | undefined
}

interface ToolsHost {
  register?(definition: Record<string, unknown>): unknown
}

export interface WechatIdeProbeHandle {
  stop(): void
  readonly probe: Record<string, string>
}

export interface WechatIdeProbeStartInput {
  /** 子进程适配器（platform 层给的；本域只认端口形状）。 */
  port: WechatIdePort
  /** 包根目录（读 assets/wechatide-probe/用法.md）。 */
  packageRoot: string
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

export function startWechatIdeProbe(ctx: LooseContext, input: WechatIdeProbeStartInput): WechatIdeProbeHandle {
  const probe: Record<string, string> = {}
  const service = createWechatIdeService({ port: input.port, log: input.log })
  const definitions = buildWechatIdeProbeTools({
    service,
    guideBody: () => readWechatIdeGuideBody(input.packageRoot),
  })

  probe.port = typeof input.port?.run === 'function' ? 'ready' : 'no-run'
  probe.guide = 'assets/wechatide-probe/用法.md'

  let toolsRegistered = false
  let stopped = false
  let toolTimer: ReturnType<typeof setInterval> | undefined

  const acceptTools = (value: unknown, via: string): boolean => {
    if (toolsRegistered) return true
    if (!value || typeof value !== 'object') return false
    const host = value as ToolsHost
    if (typeof host.register !== 'function') {
      probe.tools = 'object without register()'
      return false
    }
    try {
      for (const definition of definitions) host.register(definition)
      toolsRegistered = true
      probe.tools = via + ':' + definitions.length
      return true
    } catch (error) {
      probe.tools = 'register threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
      return false
    }
  }

  const tryToolsOnce = (via: string): boolean => {
    let value: unknown
    try {
      value = ctx.get?.('tools', true)
    } catch (error) {
      probe.tools = 'get threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
      return false
    }
    return acceptTools(value, via)
  }

  tryToolsOnce('via get')
  if (!toolsRegistered) {
    let attempts = 0
    try {
      toolTimer = setInterval(() => {
        attempts += 1
        if (stopped || toolsRegistered) {
          if (toolTimer !== undefined) clearInterval(toolTimer)
          return
        }
        if (tryToolsOnce('via poll')) {
          if (toolTimer !== undefined) clearInterval(toolTimer)
          return
        }
        if (attempts >= 60) {
          if (toolTimer !== undefined) clearInterval(toolTimer)
          probe.tools = (probe.tools ?? 'none') + ' (poll gave up after ' + attempts + ')'
          input.log('微信读写工具没挂上：等了 30 秒没等到 tools（远控不受影响）')
        }
      }, 500)
    } catch (error) {
      probe.tools = 'poll threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
    }
  }

  if (toolsRegistered) {
    input.log('微信读写工具已注册', { tools: 'wechatide_probe,wechatide_probe_guide', port: probe.port })
  }

  return {
    probe,
    stop(): void {
      stopped = true
      if (toolTimer !== undefined) {
        try {
          clearInterval(toolTimer)
        } catch {
          /* 停机动作不许拖住停机 */
        }
        toolTimer = undefined
      }
    },
  }
}
