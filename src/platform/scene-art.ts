import { execFile } from 'node:child_process'
import path from 'node:path'
import type { SceneArtPort, SceneArtProcessResult } from '../scene-art/types.js'

export interface SceneArtPortOptions {
  /** scene-art-feedback/scripts 目录（由调用方按包根拼出）。 */
  scriptsDir: string
  /** 测试可注入；默认当前 Node 可执行文件。 */
  nodePath?: string
}

const MAX_OUTPUT = 4 * 1024 * 1024

export function createSceneArtPort(options: SceneArtPortOptions): SceneArtPort {
  const node = options.nodePath ?? process.execPath
  const scriptsDir = path.resolve(options.scriptsDir)
  const run = (script: string, args: string[], timeoutMs: number): Promise<SceneArtProcessResult> =>
    new Promise((resolve) => {
      execFile(
        node,
        [path.join(scriptsDir, script), ...args],
        {
          cwd: scriptsDir,
          windowsHide: true,
          timeout: timeoutMs,
          maxBuffer: MAX_OUTPUT,
          encoding: 'utf8',
        },
        (error, stdout, stderr) => {
          const err = error as (NodeJS.ErrnoException & { code?: string | number; killed?: boolean }) | null
          const timedOut = Boolean(err && (err.code === 'ETIMEDOUT' || err.killed === true))
          const exitCode = err ? (typeof err.code === 'number' ? err.code : 1) : 0
          resolve({
            ok: !err,
            exitCode,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            ...(timedOut ? { timedOut: true } : {}),
          })
        },
      )
    })
  return {
    runWorkflow: (args, timeoutMs = 60_000) => run('workflow.mjs', args, timeoutMs),
    runCapture: (args, timeoutMs = 240_000) => run('capture-r5.mjs', args, timeoutMs),
  }
}
