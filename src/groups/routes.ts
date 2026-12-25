/**
 * groups/routes —— 群面板用的回环路由（2026-11-19）。
 *
 * 守卫与其它面板路由同一套：Host 必须回环、Origin 只认宿主自己、写路由要 `x-drc-pair`、
 * `applyCors` + `preflight`（桌面页在 dsh-app:// 上，不回声 CORS 就会被浏览器挡掉）。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { applyCors, hostIsLoopback, originIsLoopbackOrAbsent, preflight } from '../pill/routes.js'
import type { Groups } from './service.js'
import type { AgentBridge, CodexBridge } from './tools.js'

export const GROUPS_LIST_ROUTE = '/api/dsh-remote-dafeiyu/groups'
export const GROUPS_CREATE_ROUTE = '/api/dsh-remote-dafeiyu/groups/create'
export const GROUPS_INVITE_ROUTE = '/api/dsh-remote-dafeiyu/groups/invite'
export const GROUPS_POST_ROUTE = '/api/dsh-remote-dafeiyu/groups/post'
export const GROUPS_MESSAGES_ROUTE = '/api/dsh-remote-dafeiyu/groups/messages'
export const GROUPS_LEAVE_ROUTE = '/api/dsh-remote-dafeiyu/groups/leave'
export const GROUPS_REMOVE_ROUTE = '/api/dsh-remote-dafeiyu/groups/remove'
export const GROUPS_OWNER_ROUTE = '/api/dsh-remote-dafeiyu/groups/owner'
export const GROUPS_ROLE_ROUTE = '/api/dsh-remote-dafeiyu/groups/role'
export const GROUPS_RENAME_ROUTE = '/api/dsh-remote-dafeiyu/groups/rename'
/** 群公告（2026-11-26）：/groups/announcement，写路由同一套回环 + x-drc-pair 守卫。 */
export const GROUPS_ANNOUNCEMENT_ROUTE = '/api/dsh-remote-dafeiyu/groups/announcement'
export const GROUPS_AVATAR_ROUTE = '/api/dsh-remote-dafeiyu/groups/avatar'
export const GROUPS_DISSOLVE_ROUTE = '/api/dsh-remote-dafeiyu/groups/dissolve'
export const GROUPS_SESSIONS_ROUTE = '/api/dsh-remote-dafeiyu/groups/sessions'
/**
 * agent 兜底入口（2026-11-20）：工具没注册上的会话（老会话、工具晚到）也能发/读群消息。
 *
 * 存在理由：真机上「会话开着时才注册群工具」意味着**已经在跑的会话拿不到工具**，
 * 它们能收到群消息却回不了话。给一条本机回环的 HTTP 口子，agent 用 curl 就能补上。
 * 守卫与面板写路由同一套（Host 回环 + x-drc-pair），不额外开权限。
 */
/*
 * ⚠️ 前缀必须是 /plugins/**：真机实测 /api/** 的 **POST** 会被宿主那一层直接回 `unauthorized`
 * （GET 不受影响，`/plugins/**` 的 POST 不受影响）。这里另起一个 /plugins/dafeiyu-groups/，
 * 不与配对面板那条 /plugins/dsh-remote-control/ 混在一起（那边的路由条数有判据钉着）。
 */
export const GROUPS_AGENT_POST_ROUTE = '/plugins/dafeiyu-groups/agent-post'
export const GROUPS_AGENT_READ_ROUTE = '/plugins/dafeiyu-groups/agent-read'
/** 外部 Codex 成员（2026-12-08，199）：线程列表 / 拉外部成员 / 叫停。同一套回环守卫。 */
export const GROUPS_CODEX_THREADS_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/threads'
export const GROUPS_CODEX_INVITE_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/invite'
export const GROUPS_CODEX_INTERRUPT_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/interrupt'
/** queue 事后看账（2026-12-08 拍板 4）：thread/items/list。 */
export const GROUPS_CODEX_ITEMS_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/items'
/** 外部成员改名（2026-12-08，200 拍板①）：thread/name/set + member.label 两边同步。 */
export const GROUPS_CODEX_RENAME_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/rename'
/** Codex 观测档位切换（2026-12-08，201 降噪）：群 meta codexObserve = turn | item。 */
export const GROUPS_CODEX_OBSERVE_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/observe'
/** 可用模型（2026-12-09，205）：面板邀请表单的 model 下拉（model/list）。 */
export const GROUPS_CODEX_MODELS_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/models'
/** 改外部成员策略（205）：model/effort/sandbox/approvalPolicy/writableRoots，下一 turn 生效。 */
export const GROUPS_CODEX_POLICY_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/policy'

/*
 * 三 agent 统一路由（2026-12-10，206 冻结契约 #2）；
 * 旧的 codex/* 路由全部保留（back-compat，面板未升级时照旧可用）。
 */
export const GROUPS_AGENTS_ROUTE = '/api/dsh-remote-dafeiyu/groups/agents'
export const GROUPS_AGENT_INVITE_ROUTE = '/api/dsh-remote-dafeiyu/groups/agent/invite'
export const GROUPS_AGENT_INTERRUPT_ROUTE = '/api/dsh-remote-dafeiyu/groups/agent/interrupt'
export const GROUPS_AGENT_POLICY_ROUTE = '/api/dsh-remote-dafeiyu/groups/agent/policy'

/**
 * 会话列表过滤（200 拍板⑤：加人选择器不许出现已归档会话）。
 *
 * 先核过形状：宿主 listSessions 的 summary 里归档口径是 **state:'archived'**
 * （platform/carrier-services.ts 的 sessionState：archivedSessionIds 命中 → state='archived'），
 * 另有少数路径直接给 archived:true——两个都滤，别只认一个。
 */
export function visibleSessions<T extends { archived?: boolean; state?: string }>(rows: ReadonlyArray<T>): T[] {
  return rows.filter((row) => row.archived !== true && row.state !== 'archived')
}

export interface GroupsRouteDeps {
  groups: Groups
  /** 候选会话（面板拉人时的选择框）。拿不到就回空数组。 */
  listSessions?: () => Promise<Array<{ id: string; title?: string; updatedAt?: string; state?: string; archived?: boolean }>>
  /** 外部 Codex 成员桥（可选）。 */
  codex?: CodexBridge
  /** 三 agent 统一桥（206；可选）。 */
  agents?: AgentBridge
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

function json(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) })
  response.end(payload)
}

function rejected(request: IncomingMessage): string | undefined {
  if (!hostIsLoopback(request.headers.host)) return 'host-not-loopback'
  if (!originIsLoopbackOrAbsent(request.headers.origin)) return 'origin-not-trusted'
  return undefined
}

/**
 * 请求体上限（2026-11-25 修「发图没反应」）：
 *
 * 原来是 64KB —— 只够文本。带图时 data URL 动辄几百 KB 到几 MB（3 张 ×5MB 上限，base64 约 20MB），
 * 一超就 `请求体太大` 并 `request.destroy()`，浏览器侧表现就是「点了发送没反应」。
 * 现在放到 32MB：**仍然只有回环 + x-drc-pair 守卫的路由才走这里**，不是对外开口子。
 */
const MAX_BODY_BYTES = 32 * 1024 * 1024

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.byteLength
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体太大'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

/** 读路由：只吃 GET/HEAD。 */
function readRoute(handler: (url: URL) => unknown) {
  return (request: IncomingMessage, response: ServerResponse): void => {
    applyCors(request, response)
    if (preflight(request, response)) return
    const denied = rejected(request)
    if (denied !== undefined) {
      json(response, 403, { ok: false, error: denied })
      return
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      json(response, 405, { ok: false, message: '这边只支持 GET' })
      return
    }
    try {
      json(response, 200, { ok: true, ...(handler(new URL(request.url ?? '/', 'http://localhost')) as object) })
    } catch (error) {
      json(response, 500, { ok: false, message: String((error as Error)?.message ?? error).slice(0, 200) })
    }
  }
}

/** 写路由：只吃 POST + x-drc-pair。 */
function writeRoute(handler: (body: Record<string, unknown>) => Promise<unknown> | unknown) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    applyCors(request, response)
    if (preflight(request, response)) return
    const denied = rejected(request)
    if (denied !== undefined) {
      json(response, 403, { ok: false, error: denied })
      return
    }
    if (request.method !== 'POST') {
      json(response, 405, { ok: false, message: '这边只支持 POST' })
      return
    }
    if (String(request.headers['x-drc-pair'] ?? '') === '') {
      json(response, 403, { ok: false, error: 'missing x-drc-pair' })
      return
    }
    let body: Record<string, unknown>
    try {
      const text = await readBody(request)
      const parsed: unknown = JSON.parse(text === '' ? '{}' : text)
      body = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
    } catch (error) {
      json(response, 400, { ok: false, message: '请求体不是合法 JSON：' + String((error as Error)?.message ?? error).slice(0, 120) })
      return
    }
    try {
      json(response, 200, { ok: true, ...(await handler(body) as object) })
    } catch (error) {
      depsLogFallback('群路由处理失败', error)
      json(response, 500, { ok: false, message: String((error as Error)?.message ?? error).slice(0, 200) })
    }
  }
}

let logHook: GroupsRouteDeps['log'] = () => undefined
function depsLogFallback(message: string, error: unknown): void {
  try {
    logHook(message, { message: String((error as Error)?.message ?? error).slice(0, 160) })
  } catch {
    /* 日志不许抛 */
  }
}

export function groupsHandlers(deps: GroupsRouteDeps): Array<{ path: string; handler: (request: IncomingMessage, response: ServerResponse) => unknown }> {
  logHook = deps.log
  return [
    {
      path: GROUPS_LIST_ROUTE,
      handler: async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
        applyCors(request, response)
        if (preflight(request, response)) return
        const denied = rejected(request)
        if (denied !== undefined) {
          json(response, 403, { ok: false, error: denied })
          return
        }
        const rows = (await (deps.listSessions?.() ?? Promise.resolve([])).catch(() => [])) as Array<{ id: string; title?: string }>
        const titles = new Map(rows.map((row) => [row.id, row.title]))
        const short = (id: string): string => String(id).replace(/^session-/, '').slice(0, 8)
        json(response, 200, {
          ok: true,
          groups: deps.groups.list().map((group) => ({
            id: group.id,
            name: group.name,
            dissolved: group.dissolvedAt !== undefined,
            owner: group.ownerSessionId,
            ownerName:
              group.ownerSessionId === undefined
                ? undefined
                : group.members.find((member) => member.sessionId === group.ownerSessionId)?.label?.trim() ||
                  titles.get(group.ownerSessionId)?.trim() ||
                  short(group.ownerSessionId),
            updatedAt: group.updatedAt,
            // 群公告（2026-11-26）：面板中栏顶部那行灰字要它；没有就不带这个字段
            ...(typeof group.announcement === 'string' && group.announcement.trim() !== ''
              ? { announcement: group.announcement }
              : {}),
            // 观测档位（201）：面板右键菜单拿它画"命令是否进群"的勾；缺省不带（= turn）
            ...(group.codexObserve === 'item' ? { codexObserve: 'item' as const } : {}),
            members: group.members.map((member) => ({
              sessionId: member.sessionId,
              role: member.role,
              // 外部 Codex 成员（199）：面板靠 kind 画「外部」徽标与叫停菜单
              // 204：投递健康度（delivery-dead / blocked-desktop）与防烧暂停态一并给面板画状态
              ...(member.kind === 'codex'
                ? {
                    kind: 'codex',
                    codex: member.codex,
                    ...(member.deliverState === undefined ? {} : { deliverState: member.deliverState }),
                    ...(member.deliverReason === undefined ? {} : { deliverReason: member.deliverReason }),
                    ...(member.deliverAt === undefined ? {} : { deliverAt: member.deliverAt }),
                    ...(member.deliverCount === undefined ? {} : { deliverCount: member.deliverCount }),
                    ...(group.codexPausedAt !== undefined &&
                    (group.codexPausedMembers === undefined || group.codexPausedMembers.includes(member.sessionId))
                      ? { paused: true }
                      : {}),
                  }
                : {}),
              // 头像（2026-11-25 需求④ 补漏）：列表投影里漏了 avatar，面板只能退回"远"字首字母
              ...(typeof member.avatar === 'string' && member.avatar !== '' ? { avatar: member.avatar } : {}),
              // 名字优先级：成员自带的 label → 会话标题 → 短号（对用户显示的是名字，不是 id）
              name: member.label?.trim() || titles.get(member.sessionId)?.trim() || short(member.sessionId),
            })),
          })),
        })
      },
    },
    {
      path: GROUPS_MESSAGES_ROUTE,
      handler: readRoute((url) =>
        deps.groups.read({
          id: url.searchParams.get('groupId') ?? '',
          limit: Number(url.searchParams.get('limit') ?? '') || undefined,
        }),
      ),
    },
    {
      path: GROUPS_SESSIONS_ROUTE,
      handler: async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
        applyCors(request, response)
        if (preflight(request, response)) return
        const denied = rejected(request)
        if (denied !== undefined) {
          json(response, 403, { ok: false, error: denied })
          return
        }
        const sessions = await (deps.listSessions?.() ?? Promise.resolve([])).catch(() => [])
        // 200 拍板⑤：已归档会话不进加人选择器（服务端先滤一遍，面板再滤一遍双保险）
        json(response, 200, { ok: true, sessions: visibleSessions(sessions) })
      },
    },
    {
      path: GROUPS_CREATE_ROUTE,
      handler: writeRoute(async (body) => {
        const created = deps.groups.create({
          name: String(body.name ?? ''),
          members: Array.isArray(body.sessionIds) ? body.sessionIds.map((id) => String(id)) : [],
          ...(typeof body.me === 'string' && body.me.trim() !== '' ? { me: body.me.trim() } : {}),
          // 面板传「第一个被勾选的会话」当群主
          ...(typeof body.owner === 'string' && body.owner.trim() !== '' ? { owner: body.owner.trim() } : {}),
        })
        // 建群后立刻推入群通知（唤醒成员）；发起方（me）不推
        if (created.ok && created.group !== undefined) {
          const except = typeof body.me === 'string' ? body.me.trim() : ''
          const announced = await deps.groups.announce({ id: created.group.id, ...(except === '' ? {} : { except }) })
          return { ...created, announced }
        }
        return created
      }),
    },
    {
      path: GROUPS_INVITE_ROUTE,
      handler: writeRoute((body) =>
        deps.groups.invite({
          id: String(body.groupId ?? ''),
          members: Array.isArray(body.sessionIds) ? body.sessionIds.map((id) => String(id)) : [],
        }),
      ),
    },
    {
      path: GROUPS_POST_ROUTE,
      handler: writeRoute((body) =>
        deps.groups.post({
          id: String(body.groupId ?? ''),
          from: 'user',
          kind: 'user',
          text: String(body.text ?? ''),
          targets: Array.isArray(body.targets) ? body.targets.map((id) => String(id)) : [],
          // 图（2026-11-25 需求⑥）：data URL 数组，服务端负责落盘 + 附加 attachment
          ...(Array.isArray(body.images) ? { images: body.images.map((one) => String(one)) } : {}),
        }),
      ),
    },
    {
      path: GROUPS_REMOVE_ROUTE,
      handler: writeRoute((body) =>
        deps.groups.remove({ id: String(body.groupId ?? ''), sessionId: String(body.sessionId ?? '') }),
      ),
    },
    {
      path: GROUPS_OWNER_ROUTE,
      handler: writeRoute((body) =>
        deps.groups.setOwner({ id: String(body.groupId ?? ''), sessionId: String(body.sessionId ?? '') }),
      ),
    },
    {
      path: GROUPS_AGENT_POST_ROUTE,
      handler: writeRoute(async (body) => {
        const groupId = String(body.groupId ?? '')
        const sessionId = String(body.sessionId ?? '')
        if (groupId === '' || sessionId === '') {
          return { ok: false, message: '需要 groupId 和 sessionId（你自己的会话 id）。' }
        }
        const group = deps.groups.get(groupId)
        if (group === undefined) return { ok: false, message: '没有这个群。' }
        if (group.members.every((member) => member.sessionId !== sessionId)) {
          return { ok: false, message: '你不在这个群里：先用 group_invite 或让群主把你拉进来。' }
        }
        const targets = Array.isArray(body.to) ? body.to.map((id) => String(id)) : []
        return deps.groups.post({
          id: groupId,
          from: sessionId,
          text: String(body.text ?? ''),
          targets,
          kind: 'agent',
        })
      }),
    },
    {
      path: GROUPS_AGENT_READ_ROUTE,
      handler: readRoute((url) => {
        const groupId = url.searchParams.get('groupId') ?? ''
        const sessionId = url.searchParams.get('sessionId') ?? ''
        const group = deps.groups.get(groupId)
        if (group === undefined) return { ok: false, message: '没有这个群。' }
        if (sessionId !== '' && group.members.every((member) => member.sessionId !== sessionId)) {
          return { ok: false, message: '你不在这个群里。' }
        }
        return deps.groups.read({ id: groupId, limit: Number(url.searchParams.get('limit') ?? '') || undefined })
      }),
    },
    {
      path: GROUPS_ROLE_ROUTE,
      handler: writeRoute((body) =>
        deps.groups.setMemberRole({
          id: String(body.groupId ?? ''),
          sessionId: String(body.sessionId ?? ''),
          role: String(body.role ?? ''),
        }),
      ),
    },
    {
      path: GROUPS_AVATAR_ROUTE,
      handler: writeRoute((body) =>
        deps.groups.setMemberAvatar({
          id: String(body.groupId ?? ''),
          sessionId: String(body.sessionId ?? ''),
          avatar: String(body.avatar ?? ''),
        }),
      ),
    },
    {
      path: GROUPS_RENAME_ROUTE,
      handler: writeRoute((body) =>
        deps.groups.renameGroup({
          id: String(body.groupId ?? ''),
          name: String(body.name ?? ''),
          ...(typeof body.sessionId === 'string' && body.sessionId !== '' ? { by: body.sessionId } : {}),
        }),
      ),
    },
    {
      path: GROUPS_ANNOUNCEMENT_ROUTE,
      handler: writeRoute((body) => {
        const result = deps.groups.setAnnouncement({
          id: String(body.groupId ?? ''),
          text: typeof body.text === 'string' ? body.text : '',
        })
        return {
          ok: result.ok,
          announcement: result.announcement,
          ...(result.message === undefined ? {} : { message: result.message }),
        }
      }),
    },
    {
      path: GROUPS_DISSOLVE_ROUTE,
      handler: writeRoute((body) => deps.groups.dissolve({ id: String(body.groupId ?? '') })),
    },
    {
      path: GROUPS_LEAVE_ROUTE,
      handler: writeRoute((body) =>
        deps.groups.leave({ id: String(body.groupId ?? ''), sessionId: String(body.sessionId ?? '') }),
      ),
    },
    {
      path: GROUPS_CODEX_THREADS_ROUTE,
      handler: async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
        applyCors(request, response)
        if (preflight(request, response)) return
        const denied = rejected(request)
        if (denied !== undefined) { json(response, 403, { ok: false, error: denied }); return }
        if (request.method !== 'GET' && request.method !== 'HEAD') { json(response, 405, { ok: false, message: '这边只支持 GET' }); return }
        if (deps.codex === undefined) { json(response, 200, { ok: false, message: 'Codex 接入域没起来。', threads: [] }); return }
        try {
          json(response, 200, { ok: true, threads: await deps.codex.listThreads(50) })
        } catch (error) {
          json(response, 200, { ok: false, message: String((error as Error)?.message ?? error).slice(0, 160), threads: [] })
        }
      },
    },
    {
      path: GROUPS_CODEX_INVITE_ROUTE,
      handler: writeRoute(async (body) => {
        if (deps.codex === undefined) return { ok: false, message: 'Codex 接入域没起来。' }
        return deps.codex.inviteExternal({
          groupId: String(body.groupId ?? ''),
          cwd: String(body.cwd ?? ''),
          ...(typeof body.threadId === 'string' && body.threadId.trim() !== '' ? { threadId: body.threadId.trim() } : {}),
          ...(typeof body.label === 'string' && body.label.trim() !== '' ? { label: body.label.trim() } : {}),
          ...(typeof body.role === 'string' && body.role.trim() !== '' ? { role: body.role.trim() } : {}),
          ...(body.mode === 'queue' || body.mode === 'live' ? { mode: body.mode } : {}),
          // 205：策略（model 收别名；sandbox/approval 枚举；可写根数组）——校验在 service 里做
          ...(typeof body.model === 'string' && body.model.trim() !== '' ? { model: body.model.trim() } : {}),
          ...(typeof body.effort === 'string' && body.effort.trim() !== '' ? { effort: body.effort.trim() } : {}),
          ...(body.sandbox === 'read-only' || body.sandbox === 'workspace-write' || body.sandbox === 'danger-full-access' ? { sandbox: body.sandbox } : {}),
          ...(body.approvalPolicy === 'untrusted' || body.approvalPolicy === 'on-request' || body.approvalPolicy === 'never' ? { approvalPolicy: body.approvalPolicy } : {}),
          ...(Array.isArray(body.writableRoots) ? { writableRoots: body.writableRoots.map((one) => String(one)) } : {}),
        })
      }),
    },
    {
      path: GROUPS_CODEX_RENAME_ROUTE,
      handler: writeRoute(async (body) => {
        if (deps.codex === undefined) return { ok: false, message: 'Codex 接入域没起来。' }
        if (deps.codex.renameMember === undefined) return { ok: false, message: '这个 Codex 桥没有改名口（旧版本）。' }
        return deps.codex.renameMember({
          groupId: String(body.groupId ?? ''),
          memberId: String(body.memberId ?? body.sessionId ?? ''),
          name: String(body.name ?? ''),
        })
      }),
    },
    {
      path: GROUPS_CODEX_ITEMS_ROUTE,
      handler: writeRoute(async (body) => {
        if (deps.codex === undefined) return { ok: false, message: 'Codex 接入域没起来。' }
        if (deps.codex.listThreadItems === undefined) return { ok: false, message: 'Codex 接入域没提供看账口。' }
        const threadId = String(body.threadId ?? '')
        if (threadId === '') return { ok: false, message: '要给 threadId。' }
        try {
          const result = await deps.codex.listThreadItems(threadId, typeof body.limit === 'number' ? body.limit : undefined)
          return { ok: true, ...result }
        } catch (error) {
          return { ok: false, message: String((error as Error)?.message ?? error).slice(0, 160) }
        }
      }),
    },
    {
      path: GROUPS_CODEX_OBSERVE_ROUTE,
      handler: writeRoute(async (body) => {
        if (deps.codex === undefined) return { ok: false, message: 'Codex 接入域没起来。' }
        if (deps.codex.setCodexObserve === undefined) return { ok: false, message: '这个 Codex 桥没有观测档位口（旧版本）。' }
        const level = String(body.level ?? '').trim().toLowerCase()
        if (level !== 'turn' && level !== 'item') return { ok: false, message: 'level 只认 turn（默认降噪档）/ item（199 旧全量档）。' }
        return deps.codex.setCodexObserve({ groupId: String(body.groupId ?? ''), level })
      }),
    },
    {
      path: GROUPS_CODEX_MODELS_ROUTE,
      handler: async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
        applyCors(request, response)
        if (preflight(request, response)) return
        const denied = rejected(request)
        if (denied !== undefined) { json(response, 403, { ok: false, error: denied }); return }
        if (request.method !== 'GET' && request.method !== 'HEAD') { json(response, 405, { ok: false, message: '这边只支持 GET' }); return }
        if (deps.codex?.listModels === undefined) { json(response, 200, { ok: false, message: 'Codex 接入域没起来（或旧版本没有 model/list 口）。', models: [] }); return }
        try {
          json(response, 200, { ok: true, models: await deps.codex.listModels() })
        } catch (error) {
          json(response, 200, { ok: false, message: String((error as Error)?.message ?? error).slice(0, 160), models: [] })
        }
      },
    },
    {
      path: GROUPS_CODEX_POLICY_ROUTE,
      handler: writeRoute(async (body) => {
        if (deps.codex === undefined) return { ok: false, message: 'Codex 接入域没起来。' }
        if (deps.codex.setPolicy === undefined) return { ok: false, message: '这个 Codex 桥没有策略口（旧版本）。' }
        return deps.codex.setPolicy({
          groupId: String(body.groupId ?? ''),
          memberId: String(body.memberId ?? body.sessionId ?? ''),
          ...(typeof body.model === 'string' && body.model.trim() !== '' ? { model: body.model.trim() } : {}),
          ...(typeof body.effort === 'string' && body.effort.trim() !== '' ? { effort: body.effort.trim() } : {}),
          ...(body.sandbox === 'read-only' || body.sandbox === 'workspace-write' || body.sandbox === 'danger-full-access' ? { sandbox: body.sandbox } : {}),
          ...(body.approvalPolicy === 'untrusted' || body.approvalPolicy === 'on-request' || body.approvalPolicy === 'never' ? { approvalPolicy: body.approvalPolicy } : {}),
          ...(Array.isArray(body.writableRoots) ? { writableRoots: body.writableRoots.map((one) => String(one)) } : {}),
        })
      }),
    },
    {
      path: GROUPS_CODEX_INTERRUPT_ROUTE,
      handler: writeRoute(async (body) => {
        if (deps.codex === undefined) return { ok: false, message: 'Codex 接入域没起来。' }
        return deps.codex.interrupt(String(body.groupId ?? ''), String(body.memberId ?? body.sessionId ?? ''))
      }),
    },
    {
      path: GROUPS_AGENTS_ROUTE,
      handler: async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
        applyCors(request, response)
        if (preflight(request, response)) return
        const denied = rejected(request)
        if (denied !== undefined) { json(response, 403, { ok: false, error: denied }); return }
        if (request.method !== 'GET' && request.method !== 'HEAD') { json(response, 405, { ok: false, message: '这边只支持 GET' }); return }
        if (deps.agents === undefined) { json(response, 200, { ok: false, message: '外部成员统一桥没起来（旧版本）。', agents: [] }); return }
        try {
          json(response, 200, { ok: true, agents: await deps.agents.listAgents() })
        } catch (error) {
          json(response, 200, { ok: false, message: String((error as Error)?.message ?? error).slice(0, 160), agents: [] })
        }
      },
    },
    {
      path: GROUPS_AGENT_INVITE_ROUTE,
      handler: writeRoute(async (body) => {
        if (deps.agents === undefined) return { ok: false, message: '外部成员统一桥没起来（旧版本）。' }
        const agent = String(body.agent ?? '').trim()
        if (agent !== 'codex' && agent !== 'minimax' && agent !== 'qoder' && agent !== 'codebuddy' && agent !== 'grok' && agent !== 'kimiwork') {
          return { ok: false, message: 'agent 只认 codex / minimax / qoder / codebuddy / grok / kimiwork。' }
        }
        return deps.agents.inviteAgent({
          groupId: String(body.groupId ?? ''),
          agent,
          cwd: String(body.cwd ?? ''),
          ...(typeof body.name === 'string' && body.name.trim() !== '' ? { name: body.name.trim() } : {}),
          ...(typeof body.model === 'string' && body.model.trim() !== '' ? { model: body.model.trim() } : {}),
          ...(typeof body.effort === 'string' && body.effort.trim() !== '' ? { effort: body.effort.trim() } : {}),
          ...(body.sandbox === 'read-only' || body.sandbox === 'workspace-write' || body.sandbox === 'danger-full-access' ? { sandbox: body.sandbox } : {}),
          ...(body.approvalPolicy === 'untrusted' || body.approvalPolicy === 'on-request' || body.approvalPolicy === 'never' ? { approvalPolicy: body.approvalPolicy } : {}),
          ...(Array.isArray(body.writableRoots) ? { writableRoots: body.writableRoots.map((one) => String(one)) } : {}),
          ...(typeof body.resumeKey === 'string' && body.resumeKey.trim() !== '' ? { resumeKey: body.resumeKey.trim() } : {}),
        })
      }),
    },
    {
      path: GROUPS_AGENT_INTERRUPT_ROUTE,
      handler: writeRoute(async (body) => {
        if (deps.agents === undefined) return { ok: false, message: '外部成员统一桥没起来（旧版本）。' }
        return deps.agents.interrupt(String(body.groupId ?? ''), String(body.memberId ?? body.sessionId ?? ''))
      }),
    },
    {
      path: GROUPS_AGENT_POLICY_ROUTE,
      handler: writeRoute(async (body) => {
        if (deps.agents === undefined) return { ok: false, message: '外部成员统一桥没起来（旧版本）。' }
        return deps.agents.setPolicy({
          groupId: String(body.groupId ?? ''),
          memberId: String(body.memberId ?? body.sessionId ?? ''),
          ...(typeof body.model === 'string' && body.model.trim() !== '' ? { model: body.model.trim() } : {}),
          ...(typeof body.effort === 'string' && body.effort.trim() !== '' ? { effort: body.effort.trim() } : {}),
          ...(body.sandbox === 'read-only' || body.sandbox === 'workspace-write' || body.sandbox === 'danger-full-access' ? { sandbox: body.sandbox } : {}),
          ...(body.approvalPolicy === 'untrusted' || body.approvalPolicy === 'on-request' || body.approvalPolicy === 'never' ? { approvalPolicy: body.approvalPolicy } : {}),
          ...(Array.isArray(body.writableRoots) ? { writableRoots: body.writableRoots.map((one) => String(one)) } : {}),
        })
      }),
    },
  ]
}

