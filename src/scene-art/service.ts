import { existsSync, statSync } from 'node:fs'
import path from 'node:path'
import type { SceneArtPort, SceneCaptureAction, SceneWorkflowAction } from './types.js'

const WORKFLOW_ACTIONS: readonly SceneWorkflowAction[] = ['plan', 'draft', 'attach', 'review', 'check']
const CAPTURE_ACTIONS: readonly SceneCaptureAction[] = ['before', 'control', 'after']

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function text(value: unknown, key: string): string {
  if (typeof value !== 'string' || value.trim() === '' || value.includes('\0')) {
    throw new Error(key + ' 需要非空字符串')
  }
  return value
}

function absPath(value: unknown, key: string, kind: 'dir' | 'file'): string {
  const raw = text(value, key)
  if (!path.isAbsolute(raw)) throw new Error(key + ' 需要本地绝对路径')
  const resolved = path.resolve(raw)
  if (!existsSync(resolved)) throw new Error(key + ' 不存在：' + resolved)
  const stat = statSync(resolved)
  if (kind === 'dir' && !stat.isDirectory()) throw new Error(key + ' 必须是目录')
  if (kind === 'file' && !stat.isFile()) throw new Error(key + ' 必须是文件')
  return resolved
}

function clip(value: string, max = 4000): string {
  return value.length > max ? value.slice(0, max) + '…（已截断）' : value
}

function failure(action: string, result: { exitCode: number | null; stdout: string; stderr: string; timedOut?: boolean }, fallback: string): Record<string, unknown> {
  const detail = (result.stderr || result.stdout || '').trim()
  return {
    ok: false,
    action,
    errorKind: result.timedOut ? 'timeout' : 'failed',
    exitCode: result.exitCode,
    message: detail ? clip(detail) : fallback,
  }
}

function parseStdout(action: string, stdout: string): Record<string, unknown> {
  const out = stdout.trim()
  if (!out) return { ok: true, action }
  try {
    return { ok: true, action, data: JSON.parse(out) }
  } catch {
    return { ok: true, action, output: clip(out) }
  }
}

export function createSceneArtService(port: SceneArtPort) {
  return {
    async runWorkflow(input: unknown): Promise<Record<string, unknown>> {
      const raw = asRecord(input)
      const action = raw.action
      if (typeof action !== 'string' || !WORKFLOW_ACTIONS.includes(action as SceneWorkflowAction)) {
        return { ok: false, action: action ?? null, errorKind: 'failed', message: 'action 可用值为 ' + WORKFLOW_ACTIONS.join(' / ') }
      }
      let args: string[]
      try {
        const dir = absPath(raw.dir, 'dir', 'dir')
        args = [action, dir]
        if (action === 'attach') {
          const job = text(raw.job, 'job')
          const ref = text(raw.ref, 'ref')
          if (!/^[A-Za-z0-9_-]{1,36}$/.test(ref)) throw new Error('ref 只允许 1–36 位字母、数字、下划线或连字符')
          const png = absPath(raw.png, 'png', 'file')
          args.push(job, ref, png)
          if (raw.settings !== undefined && raw.settings !== null && raw.settings !== '') args.push(text(raw.settings, 'settings'))
        } else if (action === 'review') {
          if (raw.name !== undefined && raw.name !== null && raw.name !== '') {
            const name = text(raw.name, 'name')
            if (!/^[A-Za-z0-9_-]+\.html$/.test(name)) throw new Error('name 只允许当前目录内的独立 HTML 文件名')
            args.push(name)
          }
        } else if (action === 'plan' || action === 'draft' || action === 'check') {
          // 这些动作不接受额外位置参数；多传的字段由工具层放进 ignored。
        }
      } catch (error) {
        return { ok: false, action, errorKind: 'failed', message: String((error as Error)?.message ?? error) }
      }
      const result = await port.runWorkflow(args)
      if (!result.ok) return failure(action, result, 'scene_art_workflow 执行失败')
      return parseStdout(action, result.stdout)
    },

    async runCapture(input: unknown): Promise<Record<string, unknown>> {
      const raw = asRecord(input)
      const action = raw.action
      if (typeof action !== 'string' || !CAPTURE_ACTIONS.includes(action as SceneCaptureAction)) {
        return { ok: false, action: action ?? null, errorKind: 'failed', message: 'action 可用值为 ' + CAPTURE_ACTIONS.join(' / ') }
      }
      let args: string[]
      try {
        const dir = absPath(raw.dir, 'dir', 'dir')
        const build = text(raw.build, 'build')
        if (/[\r\n]/.test(build)) throw new Error('build 不能包含换行')
        args = [action, dir, build.trim()]
        if (raw.snapshot !== undefined && raw.snapshot !== null && raw.snapshot !== '') {
          if (action === 'control') throw new Error('control 不接受 snapshot；M2 使用现成 base 入口')
          args.push(absPath(raw.snapshot, 'snapshot', 'dir'))
        }
      } catch (error) {
        return { ok: false, action, errorKind: 'failed', message: String((error as Error)?.message ?? error) }
      }
      const result = await port.runCapture(args)
      if (!result.ok) return failure(action, result, 'scene_art_capture 执行失败')
      return parseStdout(action, result.stdout)
    },
  }
}

export type SceneArtService = ReturnType<typeof createSceneArtService>
