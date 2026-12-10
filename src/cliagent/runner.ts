/**
 * cliagent/runner —— CLI 外部成员的进程执行器（2026-12-10，206）。
 *
 * 一条纪律：**超时与人工叫停复用同一条树杀**——win32 `taskkill /PID <pid> /T /F`，
 * posix 杀进程组（spawn detached ⇒ pid 即组号）。杀完把「信号 + 墙钟」留在 outcome.kill 里，
 * service 原样写进观测行——没有留痕的超时等于没杀。
 *
 * 输出只取 stdout **末行 JSON**：两个 CLI 都会先打日志/进度，末行才是结果；
 * 找不到 JSON 不算成功（bad-json ⇒ 暂时失败，有界重试）。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { CliAdapter, CliKillTrace, CliProbeResult, CliRunInput, CliRunOutcome, CliRunner } from './types.js'

/** stdout/stderr 收集上限：超了留尾部（CLI 的 JSON 在最后）。 */
const OUTPUT_CAP = 4_000_000
const OUTPUT_TAIL = 2_000_000

interface Listener {
  on(event: string, listener: (...args: unknown[]) => void): unknown
}

/** spawn 返回的最小形状（测试可注入假件）。 */
export interface SpawnChildLike extends Listener {
  pid?: number
  stdout?: Listener | null
  stderr?: Listener | null
  stdin?: { write(chunk: string): unknown; end(): void } | null
  kill?(signal?: string): boolean
}

export type SpawnLike = (
  command: string,
  args: string[],
  options: {
    cwd?: string
    windowsHide?: boolean
    shell?: boolean
    detached?: boolean
    stdio?: unknown
    env?: NodeJS.ProcessEnv
  },
) => SpawnChildLike

export interface CliRunnerOptions {
  spawnFn?: SpawnLike
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  /** 注入树杀（判据可断言「超时确实杀了这棵树」）。 */
  killTree?: (pid: number) => Promise<CliKillTrace>
  versionTimeoutMs?: number
}

function noop(): void {
  /* 忽略 */
}

/** POSIX/win32 共用的「等 kill 命令退出」，最多 5s，绝不挂住服务。 */
function waitChild(child: SpawnChildLike, timeoutMs = 5_000): Promise<void> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, timeoutMs)
    try {
      ;(timer as { unref?: () => void }).unref?.()
    } catch {
      /* 环境没有 unref 就算了 */
    }
    child.on('exit', finish)
    child.on('error', finish)
  })
}

function quoteWin(value: string): string {
  return '"' + value.replace(/"/g, '""') + '"'
}

/** PATH 探测（npm 全局装的 CLI 是 .cmd/.ps1 shim；win32 优先 .exe）。 */
export function resolveExecutable(
  names: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const dirs = String(env.PATH ?? env.Path ?? '')
    .split(path.delimiter)
    .map((one) => one.trim().replace(/^"|"$/g, ''))
    .filter((one) => one !== '')
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', '.ps1', ''] : ['']
  for (const name of names) {
    const hasExt = path.extname(name) !== ''
    for (const dir of dirs) {
      for (const ext of hasExt ? [''] : exts) {
        const candidate = path.join(dir, name + ext)
        if (existsSync(candidate)) return candidate
      }
    }
  }
  return undefined
}

/** 永久失败口径：CLI 不存在 / 未登录 / 鉴权失败——重试没有意义，别烧额度。 */
const PERMANENT_RE =
  /not\s+(?:logged|signed)\s+in|please\s+(?:log|sign)\s*in|run\s+[\x60"']?[\w.@/-]+\s+login|unauthori[sz]ed|invalid\s+api\s*key|api\s*key[^\n]{0,24}(?:missing|required|invalid)|authentication\s+(?:failed|required)|(?:command|executable)\s+not\s+found|not\s+recognized\s+as\s+an?\s+(?:internal|external)/i

function snippet(text: string, limit = 200): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > limit ? flat.slice(0, limit) + '…' : flat
}

function tail(text: string, limit = 1_500): string {
  return text.length > limit ? text.slice(-limit) : text
}

export function classifyCliFailure(text: string, exitCode: number | null): { kind: 'permanent' | 'transient'; code: string; reason: string } {
  if (PERMANENT_RE.test(text)) {
    if (/not\s+(?:logged|signed)\s+in|please\s+(?:log|sign)\s*in|login|unauthori[sz]ed|api\s*key|authentication/i.test(text)) {
      return { kind: 'permanent', code: 'not-logged-in', reason: 'CLI 未登录或鉴权失败（先登录再投递；重试没有意义）' }
    }
    return { kind: 'permanent', code: 'cli-missing', reason: 'CLI 不存在或命令不可用（检查安装与 PATH）' }
  }
  return { kind: 'transient', code: 'run-failed', reason: 'CLI 执行失败（exit ' + String(exitCode) + '）：' + snippet(text, 160) }
}

export class ProcessCliRunner implements CliRunner {
  private readonly spawnFn: SpawnLike
  private readonly platform: NodeJS.Platform
  private readonly env: NodeJS.ProcessEnv
  private readonly killImpl: (pid: number) => Promise<CliKillTrace>
  private readonly versionTimeoutMs: number

  constructor(options: CliRunnerOptions = {}) {
    this.spawnFn =
      options.spawnFn ??
      ((command, args, spawnOptions) => spawn(command, args, spawnOptions as never) as unknown as SpawnChildLike)
    this.platform = options.platform ?? process.platform
    this.env = options.env ?? process.env
    this.killImpl = options.killTree ?? ((pid) => this.defaultKillTree(pid))
    this.versionTimeoutMs = options.versionTimeoutMs ?? 10_000
  }

  resolve(adapter: CliAdapter): string | undefined {
    return resolveExecutable(adapter.exeNames, this.env, this.platform)
  }

  async probe(adapter: CliAdapter): Promise<CliProbeResult> {
    const exe = this.resolve(adapter)
    if (exe === undefined) return { available: false, version: '', exe: '' }
    const outcome = await this.exec(exe, ['--version'], { timeoutMs: this.versionTimeoutMs })
    const version = outcome.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line !== '') ?? ''
    return { available: outcome.code === 0 && version !== '', version, exe }
  }

  async run(adapter: CliAdapter, input: CliRunInput): Promise<CliRunOutcome> {
    const startedAt = Date.now()
    const exe = this.resolve(adapter)
    if (exe === undefined) {
      return {
        status: 'failed',
        ok: false,
        output: '',
        durationMs: Date.now() - startedAt,
        failure: { kind: 'permanent', code: 'cli-missing', reason: '找不到 CLI 可执行文件（' + adapter.exeNames.join(' / ') + '）：' + adapter.installHint },
      }
    }
    const invocation = adapter.buildInvocation(input)
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let settled = false
    let kill: CliKillTrace | undefined
    let child: SpawnChildLike | undefined

    const finish = (result: Omit<CliRunOutcome, 'durationMs'>): CliRunOutcome => {
      settled = true
      return { ...result, durationMs: Date.now() - startedAt }
    }

    return await new Promise<CliRunOutcome>((resolve) => {
      const append = (target: 'out' | 'err', chunk: unknown): void => {
        const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
        if (target === 'out') stdout = (stdout + text).slice(-OUTPUT_CAP)
        else stderr = (stderr + text).slice(-OUTPUT_CAP)
      }

      const timer = setTimeout(() => {
        timedOut = true
        const pid = child?.pid
        const wallMs = Date.now() - startedAt
        const done = (trace: CliKillTrace): void => {
          kill = { ...trace, wallMs }
          if (!settled) {
            resolve(
              finish({
                status: 'timeout',
                ok: false,
                output: '',
                exitCode: null,
                error: 'CLI 回合超时（' + Math.round(wallMs / 1000) + 's），已杀进程树：' + trace.action,
                failure: { kind: 'blocked', code: 'timeout', reason: '回合超时（墙钟 ' + (wallMs / 1000).toFixed(1) + 's），已杀进程树' },
                kill,
              }),
            )
          }
        }
        if (typeof pid !== 'number') {
          done({ signal: 'SIGKILL', action: '无 pid（进程没起来），无可杀', wallMs })
          return
        }
        void this.killImpl(pid)
          .then(done)
          .catch((error: unknown) => done({ signal: 'SIGKILL', action: '杀进程树失败：' + snippet(String((error as Error)?.message ?? error), 80), wallMs }))
      }, Math.max(1_000, input.timeoutMs))
      try {
        ;(timer as { unref?: () => void }).unref?.()
      } catch {
        /* 环境没有 unref 就算了 */
      }

      try {
        child = this.platform === 'win32'
          ? this.spawnFn([exe, ...invocation.argv].map(quoteWin).join(' '), [], {
              cwd: input.cwd,
              windowsHide: true,
              shell: true,
              stdio: ['pipe', 'pipe', 'pipe'],
              env: this.env,
            })
          : this.spawnFn(exe, invocation.argv, {
              cwd: input.cwd,
              windowsHide: true,
              detached: true,
              stdio: ['pipe', 'pipe', 'pipe'],
              env: this.env,
            })
      } catch (error) {
        clearTimeout(timer)
        resolve(
          finish({
            status: 'failed',
            ok: false,
            output: '',
            error: 'CLI 起不来：' + snippet(String((error as Error)?.message ?? error)),
            failure: { kind: 'permanent', code: 'cli-missing', reason: 'CLI 起不来（spawn 抛错）：' + snippet(String((error as Error)?.message ?? error), 120) },
          }),
        )
        return
      }

      const proc = child
      if (typeof proc.pid === 'number') input.onSpawn?.(proc.pid)
      proc.stdout?.on('data', (chunk: unknown) => append('out', chunk))
      proc.stderr?.on('data', (chunk: unknown) => append('err', chunk))
      proc.on('error', (error: unknown) => {
        clearTimeout(timer)
        if (settled) return
        resolve(
          finish({
            status: 'failed',
            ok: false,
            output: '',
            error: 'CLI 起不来：' + snippet(String((error as Error)?.message ?? error)),
            failure: { kind: 'permanent', code: 'cli-missing', reason: 'CLI 进程错误：' + snippet(String((error as Error)?.message ?? error), 120) },
          }),
        )
      })
      proc.on('exit', (code: unknown) => {
        clearTimeout(timer)
        if (settled || timedOut) return
        const exitCode = typeof code === 'number' ? code : null
        const parsed = adapter.parseResult(stdout)
        const diagnostic = tail((stderr || '') + '\n' + tail(stdout))
        if (exitCode !== 0) {
          const failure = classifyCliFailure(diagnostic, exitCode)
          resolve(
            finish({
              status: 'failed',
              ok: false,
              output: parsed?.output ?? '',
              ...(parsed?.sessionId === undefined ? {} : { sessionId: parsed.sessionId }),
              ...(parsed?.servedModel === undefined ? {} : { servedModel: parsed.servedModel }),
              exitCode,
              error: failure.reason,
              failure,
              ...(parsed === undefined ? {} : { raw: parsed.raw }),
            }),
          )
          return
        }
        if (parsed === undefined) {
          resolve(
            finish({
              status: 'failed',
              ok: false,
              output: '',
              exitCode,
              error: 'CLI 输出不是合法 JSON（末行解析失败）：' + snippet(diagnostic),
              failure: { kind: 'transient', code: 'bad-json', reason: 'CLI 输出不是合法 JSON（末行解析失败）' },
            }),
          )
          return
        }
        if (parsed.status === 'completed') {
          resolve(
            finish({
              status: 'completed',
              ok: true,
              output: parsed.output,
              ...(parsed.sessionId === undefined ? {} : { sessionId: parsed.sessionId }),
              ...(parsed.servedModel === undefined ? {} : { servedModel: parsed.servedModel }),
              exitCode,
              ...(parsed.error === undefined ? {} : { error: parsed.error }),
              raw: parsed.raw,
            }),
          )
          return
        }
        const failure =
          parsed.status === 'blocked'
            ? { kind: 'blocked' as const, code: 'blocked', reason: parsed.error ?? 'CLI 回合停在等待用户输入（blocked）' }
            : { kind: 'transient' as const, code: 'run-failed', reason: parsed.error ?? 'CLI 回合失败（status=failed）' }
        resolve(
          finish({
            status: parsed.status,
            ok: false,
            output: parsed.output,
            ...(parsed.sessionId === undefined ? {} : { sessionId: parsed.sessionId }),
            ...(parsed.servedModel === undefined ? {} : { servedModel: parsed.servedModel }),
            exitCode,
            error: failure.reason,
            failure,
            raw: parsed.raw,
          }),
        )
      })

      try {
        proc.stdin?.write(invocation.input)
        proc.stdin?.end()
      } catch (error) {
        /* 写 stdin 失败会以 exit/error 收场，这里只记一句 */
        stderr += '\nstdin 写入失败：' + snippet(String((error as Error)?.message ?? error), 120)
      }
    })
  }

  async killTree(pid: number): Promise<CliKillTrace> {
    return this.killImpl(pid)
  }

  private async defaultKillTree(pid: number): Promise<CliKillTrace> {
    const startedAt = Date.now()
    if (this.platform === 'win32') {
      const action = 'taskkill /PID ' + pid + ' /T /F'
      try {
        const child = this.spawnFn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        await waitChild(child)
      } catch {
        /* 进程已退出等：仍然记下动作，交给 service 判断 */
      }
      return { signal: 'SIGKILL', action, wallMs: Date.now() - startedAt }
    }
    const action = 'kill -KILL -' + pid + '（进程组）'
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        /* 已退出 */
      }
    }
    return { signal: 'SIGKILL', action, wallMs: Date.now() - startedAt }
  }

  /** --version 用的最小执行（与 run 共用 spawn 形态，但不解析 JSON）。 */
  private async exec(
    exe: string,
    argv: string[],
    options: { timeoutMs: number },
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return await new Promise((resolve) => {
      let stdout = ''
      let stderr = ''
      let child: SpawnChildLike
      try {
        child = this.platform === 'win32'
          ? this.spawnFn([exe, ...argv].map(quoteWin).join(' '), [], {
              windowsHide: true,
              shell: true,
              stdio: ['ignore', 'pipe', 'pipe'],
              env: this.env,
            })
          : this.spawnFn(exe, argv, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: this.env })
      } catch {
        resolve({ code: null, stdout: '', stderr: '' })
        return
      }
      const timer = setTimeout(() => {
        if (typeof child.pid === 'number') void this.killImpl(child.pid)
        resolve({ code: null, stdout, stderr })
      }, options.timeoutMs)
      try {
        ;(timer as { unref?: () => void }).unref?.()
      } catch {
        /* 同上 */
      }
      child.stdout?.on('data', (chunk: unknown) => {
        stdout = (stdout + String(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk)).slice(-20_000)
      })
      child.stderr?.on('data', (chunk: unknown) => {
        stderr = (stderr + String(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk)).slice(-20_000)
      })
      child.on('error', () => {
        clearTimeout(timer)
        resolve({ code: null, stdout, stderr })
      })
      child.on('exit', (code: unknown) => {
        clearTimeout(timer)
        resolve({ code: typeof code === 'number' ? code : null, stdout, stderr })
      })
    })
  }
}

/** 默认运行器（index 不注入时用这个）。 */
export function createCliRunner(options?: CliRunnerOptions): CliRunner {
  return new ProcessCliRunner(options)
}

/** 只给测试/日志用：不做 IO。 */
export const __noop = noop
