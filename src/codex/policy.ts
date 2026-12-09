/**
 * codex/policy —— 审批预声明策略（2026-12-08 用户修正③，纯函数）。
 *
 * 口径：加入外部成员时预声明 sandbox=workspace-write（限定 member.cwd）+ approval_policy=never；
 * 运行中残留的服务端审批请求**按策略自动答**：cwd 沙箱内 allow、越界 deny；
 * 每次自动决策由 service 写一条 system 群记录供事后审计。**不许交互式问用户**
 * （用户在手机远程指挥群主，够不到确认面）——所以这里没有 ask_user_question 这条路。
 *
 * 边界判定是纯函数（pathWithin），测试直接喂向量；win32 大小写不敏感 + 路径规范化，
 * 防 `C:\\work\\..\\etc` 这类穿越。
 */
import path from 'node:path'

/** target 是否在 base 目录内（含 base 自身）。空 target 视为 base（沙箱内）。 */
export function pathWithin(base: string, target: string | undefined | null): boolean {
  const norm = (p: string): string => {
    const resolved = path.resolve(p)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  const b = norm(base)
  if (target === undefined || target === null || String(target).trim() === '') return true
  const t = norm(String(target))
  if (t === b) return true
  const rel = path.relative(b, t)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

/** target 是否在任一 base 目录内（205：可写根与 cwd 同为审批边界）。 */
export function pathWithinAny(bases: ReadonlyArray<string>, target: string | undefined | null): boolean {
  const list = bases.filter((base) => String(base ?? '').trim() !== '')
  if (list.length === 0) return pathWithin('', target)
  return list.some((base) => pathWithin(base, target))
}

export interface ApprovalDecision {
  allow: boolean
  /** 回给服务端的 result 对象（各方法的 decision 枚举不同，见 schema 钉桩）。 */
  response: Record<string, unknown>
  /** 审计一行（service 原样写进 system 群记录）。 */
  audit: string
}

function brief(value: unknown, limit = 160): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '')
  return text.length > limit ? text.slice(0, limit) + '…' : text
}

/**
 * 对一条服务端审批请求按预声明策略自动决策。
 *
 * 方法族与决策枚举（schema 钉桩 tests/codex-schema.test.ts）：
 * - item/commandExecution/requestApproval → CommandExecutionApprovalDecision: accept / decline
 * - execCommandApproval（旧版）→ ReviewDecision: approved / denied
 * - item/fileChange/requestApproval → FileChangeApprovalDecision: accept / decline
 * - applyPatchApproval（旧版）→ ReviewDecision: approved / denied（fileChanges 的每个路径都要在界内）
 * - item/tool/requestUserInput → 没法问用户：回空 answers（isBlocking 时 codex 侧按未答处理），留痕
 * - 其余未知请求 → 一律 deny（不许默认放行）
 */
export function autoApproval(
  method: string,
  params: Record<string, unknown>,
  memberCwd: string,
  /** 205：额外可写根（与 cwd 一起构成审批边界）；不给＝只看 cwd（199 口径不变）。 */
  writableRoots?: ReadonlyArray<string>,
): ApprovalDecision {
  const bases = [memberCwd, ...(writableRoots ?? [])]
  const boundary = (target: unknown): boolean => pathWithinAny(bases, typeof target === 'string' ? target : undefined)
  switch (method) {
    case 'item/commandExecution/requestApproval': {
      const allow = boundary(params.cwd)
      return {
        allow,
        response: { decision: allow ? 'accept' : 'decline' },
        audit: '外部成员审批自动决策：' + (allow ? '允许' : '拒绝') + ' · 命令执行 · ' + brief(params.command) + ' · cwd=' + brief(params.cwd ?? memberCwd, 80),
      }
    }
    case 'execCommandApproval': {
      const allow = boundary(params.cwd)
      return {
        allow,
        response: { decision: allow ? 'approved' : 'denied' },
        audit: '外部成员审批自动决策：' + (allow ? '允许' : '拒绝') + ' · 命令执行(旧协议) · ' + brief(params.command) + ' · cwd=' + brief(params.cwd ?? memberCwd, 80),
      }
    }
    case 'item/fileChange/requestApproval': {
      const allow = boundary(params.grantRoot)
      return {
        allow,
        response: { decision: allow ? 'accept' : 'decline' },
        audit: '外部成员审批自动决策：' + (allow ? '允许' : '拒绝') + ' · 文件变更 · grantRoot=' + brief(params.grantRoot ?? memberCwd, 80),
      }
    }
    case 'applyPatchApproval': {
      const changes = params.fileChanges
      const paths = changes !== null && typeof changes === 'object' ? Object.keys(changes as Record<string, unknown>) : []
      const allow = paths.every((p) => pathWithinAny(bases, p))
      return {
        allow,
        response: { decision: allow ? 'approved' : 'denied' },
        audit: '外部成员审批自动决策：' + (allow ? '允许' : '拒绝') + ' · 补丁(旧协议) · ' + brief(paths.join(', ')),
      }
    }
    case 'item/tool/requestUserInput': {
      return {
        allow: false,
        response: { answers: {} },
        audit: '外部成员请求用户输入：已按预声明策略回空答案（不交互式问用户）· ' + brief(params.questions),
      }
    }
    default: {
      return {
        allow: false,
        response: { decision: 'decline' },
        audit: '外部成员未知审批请求：默认拒绝 · ' + method + ' · ' + brief(params),
      }
    }
  }
}
