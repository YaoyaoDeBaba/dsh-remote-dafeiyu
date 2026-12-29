import path from 'node:path'
import type { SceneArtPort, SceneGuideTopic } from './types.js'
import { readSceneArtGuide } from './guide.js'
import { createSceneArtService } from './service.js'
import { buildSceneArtTools } from './tools.js'

interface LooseContext {
  get?<T>(name: string, optional: true): T | undefined
}

interface ToolsHost {
  register?(definition: Record<string, unknown>): unknown
}

export interface SceneArtHandle {
  stop(): void
  readonly probe: Record<string, string>
}

export interface SceneArtStartInput {
  port: SceneArtPort
  /** 插件包根目录（读 assets/skills/scene-art-feedback）。 */
  packageRoot: string
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

export function startSceneArt(ctx: LooseContext, input: SceneArtStartInput): SceneArtHandle {
  const probe: Record<string, string> = {}
  const assetsRoot = path.join(input.packageRoot, 'assets', 'skills', 'scene-art-feedback')
  const service = createSceneArtService(input.port)
  const definitions = buildSceneArtTools({
    service,
    guideBody: (topic: SceneGuideTopic) => readSceneArtGuide(assetsRoot, topic),
  })
  probe.port = typeof input.port?.runWorkflow === 'function' && typeof input.port?.runCapture === 'function' ? 'ready' : 'no-run'
  probe.guide = 'assets/skills/scene-art-feedback/SKILL.md'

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
          input.log('场景美术回改工具没挂上：等了 30 秒没等到 tools（远控不受影响）')
        }
      }, 500)
      ;(toolTimer as unknown as { unref?: () => void }).unref?.()
    } catch (error) {
      probe.tools = 'poll threw: ' + String((error as Error)?.message ?? error).slice(0, 80)
    }
  }

  if (toolsRegistered) input.log('场景美术回改工具已注册', { tools: 'scene_art_workflow,scene_art_capture,scene_art_guide', port: probe.port })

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
