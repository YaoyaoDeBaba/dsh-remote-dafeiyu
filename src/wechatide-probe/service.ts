/**
 * wechatide-probe/service —— 跑一个动作，把结果翻成**回包**（成功 JSON / 失败带 errorKind）。
 *
 * 这一层只有三个职责，别加更多：
 * 1. **端口缺了就明说**：这台机器没挂适配器时回一句"没挂 wechatide 端口"，
 *    而不是让工具抛 TypeError（模型看不懂，用户也看不懂）；
 * 2. **适配器抛错也翻成人话**：`spawn` 在异常路径上会抛（EPERM 之类），那是另一类故障，
 *    与"动作失败"分开说；
 * 3. 失败留一行中文日志（`probe` 快照之外的第二现场：模型只看到回包，运维看日志）。
 *
 * 分类本身不在这里做——`classify.ts` 是纯函数，判据能直接喂向量。
 */
import type { WechatIdePort, WechatIdeRequest } from '../ports/index.js'
import { classifyRun } from './classify.js'
import type { WechatIdeResponse } from './types.js'

export interface WechatIdeServiceDeps {
  port: WechatIdePort
  log?: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

export interface WechatIdeService {
  run(request: WechatIdeRequest): Promise<WechatIdeResponse>
}

export function createWechatIdeService(deps: WechatIdeServiceDeps): WechatIdeService {
  return {
    async run(request: WechatIdeRequest): Promise<WechatIdeResponse> {
      const run = deps.port?.run
      if (typeof run !== 'function') {
        return {
          ok: false,
          action: request.action,
          errorKind: 'failed',
          message: '这一代主机没有挂 wechatide 端口（适配器没起，或这台机器不该起子进程）',
          hint: '接线在 src/index.ts 的 startWechatIdeProbe：它应当用 createWechatIdePort() 建端口；换机走 MCP 通道时也只换这一处',
        }
      }
      let raw
      try {
        raw = await run.call(deps.port, request)
      } catch (error) {
        const reason = String((error as Error)?.message ?? error).slice(0, 200)
        deps.log?.('微信读写调用抛错', { action: request.action, message: reason })
        return {
          ok: false,
          action: request.action,
          errorKind: 'failed',
          message: '拉 probe.mjs 时抛错：' + reason,
          hint: '看插件日志那一行「微信读写调用抛错」；子进程起不来与动作失败是两种故障',
        }
      }
      const response = classifyRun(request, raw)
      if (!response.ok) {
        deps.log?.('微信读写失败', {
          action: request.action,
          kind: String(response.errorKind ?? 'failed'),
          message: String(response.message ?? '').slice(0, 200),
        })
      }
      return response
    },
  }
}
