/**
 * client/groups-panel —— 肥鱼拉群的**三栏群面板**（2026-11-19 v3，参照 QQ 消息界面）。
 *
 * 左：群列表 +「创建群」；中：消息流 + 输入框（@ 候选）；右：成员列表（右键菜单 + 加人）。
 * 纯 DOM（挂在 body 上，不属于任何 react 槽位）。
 *
 * ⚠️ 面板必须是**全页单例**：本体 client 被装载多次时，每份实例都会挂一个自己的面板、
 * 也各自监听 dafeiyu:action——形象菜单派发一次就会同时打开 N 个。
 * 所以挂载走 `globalThis.__dafeiyuGroupsPanel ??=`，open() 也要幂等。
 */
import { makeDraggable } from './draggable.js'
import { effectiveColumnWidths, resizedColumn, type ColumnWidths } from './groups-columns.js'
import { resolveHostUrl } from './host-url.js'
import {
  AGENT_INTERRUPT_ROUTE,
  AGENT_INVITE_ROUTE,
  AGENT_POLICY_ROUTE,
  AGENTS_ROUTE,
  EXT_OBSERVE_HEAD,
  SANDBOX_LABELS,
  agentLabelOf,
  agentOfMember,
  badgeOf,
  interruptBodyOf,
  inviteBodyOf,
  inviteIssueOf,
  isQueueMember,
  policyBodyOf,
  readAgentsAnswer,
  tabsOf,
  type AgentTab,
  type ExtAgent,
} from './ext-agents.js'

export interface GroupsPanelDeps {
  /** 当前选中的会话 id（发消息时作为 me）。 */
  getCurrentSession: () => string | undefined
}

interface MemberView {
  sessionId: string
  name?: string
  role?: string
  /** 头像 data URL（2026-11-25 需求④）；没有就退回首字母。 */
  avatar?: string
  /**
   * 外部成员（2026-12-08，199）：kind='codex'（沿用「外部成员」语义）时画「外部」徽标 + 右键叫停；
   * mode=queue 只递话（叫停置灰，**只对 codex**）。
   */
  kind?: 'codex'
  codex?: {
    /** 是哪个外部 agent（2026-12-10，206 契约 1：kind 不变，agent 缺省 codex）。 */
    agent?: 'codex' | 'minimax' | 'qoder'
    threadId: string
    cwd: string
    transport: 'daemon'
    mode?: 'live' | 'queue'
    /** 策略（205）：model/effort/sandbox 由后端解析后落盘；老记录可能没有。 */
    model?: string
    effort?: string
    sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access'
    approvalPolicy?: 'untrusted' | 'on-request' | 'never'
    writableRoots?: string[]
  }
  /** 投递健康度（204）：delivery-dead＝永久停用；blocked-desktop＝桌面占用已停重试。 */
  deliverState?: 'delivery-dead' | 'blocked-desktop'
  deliverReason?: string
  deliverAt?: number
  deliverCount?: number
  /** 防烧闸暂停中（204，群 meta codexPausedMembers）。 */
  paused?: boolean
}

interface GroupView {
  id: string
  name: string
  dissolved?: boolean
  owner?: string
  ownerName?: string
  members: MemberView[]
  updatedAt?: number
  /** 群公告（2026-11-26）：中栏标题下的横幅里显示，点开就地编辑。没有就是 undefined。 */
  announcement?: string
  /** Codex 观测档位（2026-12-08，201 降噪）：'item' 才带（=旧全量）；缺省按 turn 显示。 */
  codexObserve?: 'turn' | 'item'
}

interface EntryView {
  at: number
  kind: 'user' | 'agent' | 'system'
  from: string
  targets?: string[]
  text: string
  summary?: string
}

interface SessionView {
  id: string
  title?: string
  /** 归档口径（200 拍板⑤）：宿主 summary.state='archived'，另有路径直接给 archived:true——两个都滤。 */
  state?: string
  archived?: boolean
}

const LIST_ROUTE = '/api/dsh-remote-dafeiyu/groups'
const MESSAGES_ROUTE = '/api/dsh-remote-dafeiyu/groups/messages'
const POST_ROUTE = '/api/dsh-remote-dafeiyu/groups/post'
const CREATE_ROUTE = '/api/dsh-remote-dafeiyu/groups/create'
const INVITE_ROUTE = '/api/dsh-remote-dafeiyu/groups/invite'
const REMOVE_ROUTE = '/api/dsh-remote-dafeiyu/groups/remove'
const DISSOLVE_ROUTE = '/api/dsh-remote-dafeiyu/groups/dissolve'
const OWNER_ROUTE = '/api/dsh-remote-dafeiyu/groups/owner'
const ROLE_ROUTE = '/api/dsh-remote-dafeiyu/groups/role'
const RENAME_ROUTE = '/api/dsh-remote-dafeiyu/groups/rename'
const AVATAR_ROUTE = '/api/dsh-remote-dafeiyu/groups/avatar'
/** 群公告（2026-11-26）：中栏标题旁 📢 的保存口子。 */
const ANNOUNCEMENT_ROUTE = '/api/dsh-remote-dafeiyu/groups/announcement'
const SESSIONS_ROUTE = '/api/dsh-remote-dafeiyu/groups/sessions'
/** 外部 Codex 成员（2026-12-08，199）：线程列表 / 拉外部成员 / 叫停。 */
const CODEX_THREADS_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/threads'
const CODEX_INVITE_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/invite'
const CODEX_INTERRUPT_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/interrupt'
/** queue 事后看账（2026-12-08 拍板 4）：thread/items/list。与 src/groups/routes.ts 同值（parity 判据钉）。 */
const CODEX_ITEMS_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/items'
/** 外部成员改名（2026-12-08，200 拍板①）：thread/name/set + 成员名两边同步。与 src/groups/routes.ts 同值。 */
const CODEX_RENAME_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/rename'
/** 观测档位（2026-12-08，201 降噪）：turn（缺省，正常命令不进群）/ item（旧全量）。与 routes.ts 同值。 */
const CODEX_OBSERVE_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/observe'
/** 可用模型（2026-12-09，205）：邀请表单 model 下拉（model/list）。与 routes.ts 同值。 */
const CODEX_MODELS_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/models'
/** 改策略（205）：model/effort/sandbox/approvalPolicy/writableRoots，下一 turn 生效。与 routes.ts 同值。 */
const CODEX_POLICY_ROUTE = '/api/dsh-remote-dafeiyu/groups/codex/policy'
/* 沙箱中文标签 / 模型短名 / 徽标 / 跳过态都在 client/ext-agents.ts（判据能直接测那份纯逻辑）。 */
/**
 * 外部 Codex 成员名字的玫红（200 拍板④）：成员列表、消息发送者标签、@ 候选、@ 胶囊
 * 统一用这一个常量，**DSH 成员颜色不变**（保留各自的 #1d3f8f/#5b7bb5 那一套）。
 */
const CODEX_NAME_COLOR = '#ff00ff'
/** queue 叫停/直播被拒口径：与 src/codex/types.ts、src/groups/service.ts 一字不差（tests/codex-panel.test.ts 钉 parity）。 */
const CODEX_QUEUE_LOCKED_TEXT = '桌面持有线程，外部不可控（queue 只递话模式）'
const POLL_MS = 3_000

function shortId(id: string): string {
  return String(id).replace(/^session-/, '').slice(0, 8)
}

/** 带 HTTP 状态码的请求（206 回落判据要认 404 与「连不上」；其他调用方照旧用 call）。 */
async function callRaw(route: string, body?: unknown): Promise<{ answer: Record<string, unknown>; status: number }> {
  try {
    const response = await fetch(
      resolveHostUrl(route),
      body === undefined
        ? { method: 'GET', headers: { 'x-drc-pair': '1' } }
        : { method: 'POST', headers: { 'content-type': 'application/json', 'x-drc-pair': '1' }, body: JSON.stringify(body) },
    )
    const status = typeof response.status === 'number' ? response.status : 200
    const answer = (await response.json()) as Record<string, unknown>
    return { answer, status }
  } catch {
    return { answer: { ok: false }, status: 0 }
  }
}

async function call(route: string, body?: unknown): Promise<Record<string, unknown>> {
  return (await callRaw(route, body)).answer
}


/**
 * 群面板新界面样式（2026-12-25 修正）：
 * 原来直接吃 DSH 的 --dsw-alias-* 主题 token，而宿主默认主题的 brand/bg 是黑白灰（单色），
 * 重启加载新版后整个群面板变成「黑白祭奠风」，和方案稿的蓝白配色完全对不上。
 * 这里改成面板自己的蓝白配色（取值对齐 feiyu-group-ui-mockup 方案稿），与宿主 token 解耦；
 * 同时用 light-dark() 跟随 DSH 当前的浅/深色主题（宿主在 :root 上设 color-scheme: light/dark）。
 */
const GROUPS_CSS = `
/* 蓝白主题：作用域只覆盖群面板与挂在 body 下的右键菜单，不污染宿主 */
#dafeiyu-groups-panel, .g-ctx {
  --g-bg-1: light-dark(#ffffff, #1a1e2b);
  --g-bg-2: light-dark(#f7f9fd, #202535);
  --g-bg-2s: light-dark(#eef2f8, #252b3c);
  --g-bg-3: light-dark(#e9eef8, #2b3142);
  --g-bg-row: light-dark(#f3f6fc, #222838);
  --g-line-1: light-dark(#e7ecf5, #252b3a);
  --g-line-2: light-dark(#dbe3f0, #30384b);
  --g-line-3: light-dark(#c5d0e2, #414c64);
  --g-text: light-dark(#1b2333, #e8edf8);
  --g-text-2: light-dark(#5b677b, #a9b4c9);
  --g-text-3: light-dark(#8c97aa, #76829a);
  --g-brand: light-dark(#4d6bfe, #7b93ff);
  --g-brand-soft: light-dark(rgba(77,107,254,.1), rgba(123,147,255,.15));
  --g-brand-contrast: light-dark(#ffffff, #10131c);
  --g-hover: light-dark(rgba(24,45,90,.055), rgba(255,255,255,.055));
  --g-success: light-dark(#12a66a, #39c98a);
  --g-warning: light-dark(#e0961a, #f0b44c);
  --g-danger: light-dark(#dc4c5a, #ff7582);
  --g-shadow: light-dark(0 28px 70px rgba(26,47,88,.2), 0 28px 80px rgba(0,0,0,.55));
  --g-avatar-a: light-dark(#dbe6ff, #2f4178);
  --g-avatar-b: light-dark(#e9ddff, #473574);
  --g-avatar-c: light-dark(#d9f3ea, #234e45);
  --g-avatar-d: light-dark(#ffe7cf, #5c4526);
  --g-avatar-e: light-dark(#ffdde6, #5b2d3d);
  --g-bubble-agent: light-dark(#f1f4fb, #232a3c);
  --g-bubble-ext: light-dark(#f6f0ff, #2b2342);
  --g-ext-ink: light-dark(#6a45c9, #c9b4ff);
  --g-ext-line: light-dark(rgba(106,69,201,.14), rgba(201,180,255,.18));
  --g-scroll: light-dark(rgba(90,110,145,.25), rgba(150,170,205,.28));
}
#dafeiyu-groups-panel { font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
#dafeiyu-groups-panel .g-glist, #dafeiyu-groups-panel .g-chat-scroll, #dafeiyu-groups-panel .g-member-list, #dafeiyu-groups-panel .g-page-pad { scrollbar-width: thin; scrollbar-color: var(--g-scroll, rgba(90,110,145,.25)) transparent; }
#dafeiyu-groups-panel .g-glist::-webkit-scrollbar, #dafeiyu-groups-panel .g-chat-scroll::-webkit-scrollbar, #dafeiyu-groups-panel .g-member-list::-webkit-scrollbar, #dafeiyu-groups-panel .g-page-pad::-webkit-scrollbar { width: 6px; height: 6px; }
#dafeiyu-groups-panel .g-glist::-webkit-scrollbar-thumb, #dafeiyu-groups-panel .g-chat-scroll::-webkit-scrollbar-thumb, #dafeiyu-groups-panel .g-member-list::-webkit-scrollbar-thumb, #dafeiyu-groups-panel .g-page-pad::-webkit-scrollbar-thumb { background: var(--g-scroll, rgba(90,110,145,.25)); border-radius: 6px; }
#dafeiyu-groups-panel *, #dafeiyu-groups-panel *::before, #dafeiyu-groups-panel *::after { box-sizing: border-box; }
#dafeiyu-groups-panel button { font: inherit; cursor: pointer; }
#dafeiyu-groups-panel button:disabled { opacity: .45; cursor: default; }
#dafeiyu-groups-panel input, #dafeiyu-groups-panel textarea, #dafeiyu-groups-panel select {
  font: inherit; color: var(--g-text, #1b2333) !important;
  background: var(--g-bg-1, #fff) !important;
  border-color: var(--g-line-2, #dbe3f0) !important;
}
#dafeiyu-groups-panel input::placeholder, #dafeiyu-groups-panel textarea::placeholder { color: var(--g-text-3, #8c97aa) !important; }
.g-panel { background: var(--g-bg-1, #fff) !important; color: var(--g-text, #1b2333) !important;
  border: 1px solid var(--g-line-2, #dbe3f0) !important; border-radius: 15px !important;
  box-shadow: var(--g-shadow, 0 28px 70px rgba(26,47,88,.2)) !important; -webkit-app-region: no-drag; }
.g-titlebar { flex: 0 0 42px; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 0 10px 0 16px;
  background: var(--g-bg-2, #f7f9fd) !important; border-bottom: 1px solid var(--g-line-1, #e7ecf5) !important;
  cursor: move; user-select: none; touch-action: none; font-weight: 600; font-size: 13px; color: var(--g-text, #1b2333) !important; }
.g-titlebar .g-brand { display: flex; align-items: center; gap: 6px; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.g-win { display: flex; align-items: center; gap: 4px; flex: 0 0 auto; }
.g-win button { width: 28px; height: 26px; border: 0 !important; border-radius: 7px; background: transparent !important; color: var(--g-text-2, #5b677b) !important; font-size: 16px; line-height: 1; padding: 0 !important; }
.g-win button:hover { background: var(--g-hover, rgba(24,45,90,.055)) !important; color: var(--g-text, #1b2333) !important; }
.g-close { color: var(--g-brand, #4d6bfe) !important; font-size: 12.5px !important; font-weight: 600; width: auto !important; padding: 3px 8px !important; border-radius: 6px; }
.g-body { position: relative !important; flex: 1 1 auto; min-height: 0; display: grid !important; grid-template-columns: var(--g-left-col, clamp(184px, 19vw, 224px)) minmax(0, 1fr) var(--g-right-col, clamp(206px, 21vw, 248px)) !important; background: var(--g-bg-1, #fff) !important; }
.g-body.no-rail { grid-template-columns: var(--g-left-col, clamp(184px, 19vw, 224px)) minmax(0, 1fr) !important; }
.g-col-resizer { position: absolute; top: 0; bottom: 0; width: 10px; margin-left: -5px; z-index: 6; cursor: col-resize; touch-action: none; background: transparent; -webkit-app-region: no-drag; outline: none; }
.g-col-resizer::before { content: ""; position: absolute; left: 50%; top: 0; bottom: 0; width: 1px; transform: translateX(-50%); background: var(--g-line-1, #e7ecf5); transition: background .15s, width .15s; }
.g-col-resizer::after { content: ""; position: absolute; left: 50%; top: 50%; width: 3px; height: 24px; transform: translate(-50%, -50%); border-radius: 4px; background: var(--g-brand, #4d6bfe); opacity: .35; box-shadow: 0 0 0 0 var(--g-brand-soft); transition: opacity .15s, height .15s, box-shadow .15s; }
.g-col-resizer:hover::before, .g-col-resizer:focus-visible::before, .g-col-resizer.dragging::before { width: 2px; background: var(--g-brand, #4d6bfe); }
.g-col-resizer:hover::after, .g-col-resizer:focus-visible::after, .g-col-resizer.dragging::after { opacity: 1; height: 40px; box-shadow: 0 0 0 3px var(--g-brand-soft); }
.g-col-resizer.dragging { z-index: 9; }
.g-body.no-rail .g-col-resizer-right { display: none !important; }
.g-panel.g-col-dragging, .g-panel.g-col-dragging * { cursor: col-resize !important; user-select: none !important; }
.g-left { min-width: 0; display: flex; flex-direction: column; background: var(--g-bg-2, #f7f9fd) !important; border-right: 1px solid var(--g-line-1, #e7ecf5) !important; }
.g-left-head { display: flex; gap: 7px; padding: 10px 10px 8px; flex: 0 0 auto; align-items: center; }
.g-search { flex: 1 1 auto; display: flex; align-items: center; gap: 5px; min-width: 0; height: 32px; padding: 0 8px; border-radius: 9px;
  background: var(--g-bg-1, #fff); border: 1px solid var(--g-line-2, #dbe3f0); color: var(--g-text-3, #8c97aa); }
.g-search input { flex: 1 1 auto; min-width: 0; height: 28px; border: 0 !important; background: transparent !important; padding: 0 !important; font-size: 12px; box-shadow: none !important; }
.g-newgroup { flex: 0 0 32px; width: 32px; height: 32px; border: 0; border-radius: 9px; background: var(--g-brand, #4d6bfe) !important; color: var(--g-brand-contrast, #fff) !important; font-size: 17px; line-height: 1; padding: 0 !important; box-shadow: 0 3px 9px rgba(77,107,254,.25); }
.g-newgroup:hover { filter: brightness(1.06); }
.g-glist { flex: 1 1 auto; overflow-y: auto; padding: 2px 7px 8px; min-height: 0; }
.g-gitem { display: flex; align-items: center; gap: 9px; width: 100%; text-align: left; padding: 9px 8px; border: 0; border-radius: 10px; margin-bottom: 2px; background: transparent !important; color: var(--g-text, #1b2333) !important; }
.g-gitem:hover { background: var(--g-hover, rgba(24,45,90,.055)) !important; }
.g-gitem.on { background: var(--g-brand-soft, rgba(77,107,254,.1)) !important; }
.g-avatar { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; font-weight: 700; color: var(--g-text, #1b2333); border-radius: 10px; }
.g-avatar.a0 { background: var(--g-avatar-a, #dbe6ff); }
.g-avatar.a1 { background: var(--g-avatar-b, #e9ddff); }
.g-avatar.a2 { background: var(--g-avatar-c, #d9f3ea); }
.g-avatar.a3 { background: var(--g-avatar-d, #ffe7cf); }
.g-avatar.a4 { background: var(--g-avatar-e, #ffdde6); }
.g-gitem .g-avatar { width: 36px; height: 36px; border-radius: 11px; font-size: 14px; }
.g-gmain { flex: 1 1 auto; min-width: 0; display: block; }
.g-gtop { display: flex; align-items: center; gap: 6px; }
.g-gname { flex: 1 1 auto; min-width: 0; font-weight: 600; font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.g-gtime { flex: 0 0 auto; font-size: 10.5px; color: var(--g-text-3, #8c97aa); }
.g-gprev { display: block; margin-top: 2px; font-size: 11px; color: var(--g-text-2, #5b677b); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.g-unread { flex: 0 0 auto; min-width: 17px; height: 17px; padding: 0 5px; border-radius: 999px; background: var(--g-danger, #dc4c5a); color: #fff; font-size: 10px; font-weight: 700; line-height: 17px; text-align: center; }
.g-left-foot { flex: 0 0 auto; display: flex; align-items: center; gap: 6px; padding: 9px 12px; border-top: 1px solid var(--g-line-1, #e7ecf5); color: var(--g-text-3, #8c97aa); font-size: 10.5px; }
.g-live-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--g-success, #12a66a); }
.g-main { min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--g-bg-1, #fff) !important; }
.g-header { flex: 0 0 auto; padding: 11px 16px 0; border-bottom: 1px solid var(--g-line-1, #e7ecf5); background: var(--g-bg-1, #fff); position: relative; }
.g-head-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.g-head-title { display: flex; align-items: center; gap: 9px; min-width: 0; }
.g-head-avatar { width: 32px; height: 32px; border-radius: 10px; font-size: 13px; }
.g-gname-row { display: flex; align-items: center; gap: 5px; font-weight: 650; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.g-icon-btn { width: 22px; height: 22px; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 6px; background: transparent !important; color: var(--g-text-3, #8c97aa) !important; font-size: 12px; font-weight: 400; flex: 0 0 auto; padding: 0; }
.g-icon-btn:hover { background: var(--g-hover, rgba(24,45,90,.055)) !important; color: var(--g-text, #1b2333) !important; }
.g-gmeta { margin-top: 1px; color: var(--g-text-3, #8c97aa) !important; font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.g-head-actions { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; position: relative; }
.g-btn { height: 29px; padding: 0 10px; border-radius: 8px; font-size: 11.5px; border: 1px solid transparent; white-space: nowrap; }
.g-btn.soft { background: var(--g-bg-2s, #eef2f8) !important; color: var(--g-text-2, #5b677b) !important; }
.g-btn.soft:hover { color: var(--g-text, #1b2333) !important; }
.g-btn.primary { background: var(--g-brand, #4d6bfe) !important; color: var(--g-brand-contrast, #fff) !important; font-weight: 600; }
.g-btn.ghost { border-color: var(--g-line-2, #dbe3f0) !important; background: transparent !important; color: var(--g-text-2, #5b677b) !important; }
.g-btn.danger { background: rgba(220,76,90,.1) !important; color: var(--g-danger, #dc4c5a) !important; border-color: rgba(220,76,90,.22) !important; }
.g-tabs { display: flex; gap: 4px; margin-top: 8px; }
.g-tab { position: relative; padding: 7px 12px 9px; border: 0 !important; background: transparent !important; font-size: 12.5px; color: var(--g-text-2, #5b677b) !important; border-radius: 7px 7px 0 0; }
.g-tab:hover { color: var(--g-text, #1b2333) !important; background: var(--g-hover, rgba(24,45,90,.055)) !important; }
.g-tab.on { color: var(--g-brand, #4d6bfe) !important; font-weight: 600; }
.g-tab.on::after { content: ""; position: absolute; left: 12px; right: 12px; bottom: -1px; height: 2px; border-radius: 2px 2px 0 0; background: var(--g-brand, #4d6bfe); }
.g-menu { position: absolute; right: 0; top: 34px; min-width: 150px; padding: 5px; border-radius: 10px; background: var(--g-bg-1, #fff); border: 1px solid var(--g-line-2, #dbe3f0); box-shadow: 0 12px 30px rgba(15,23,42,.18); z-index: 20; }
.g-menu button { display: block; width: 100%; text-align: left; padding: 7px 9px; border: 0; border-radius: 7px; background: transparent !important; font-size: 12px; color: var(--g-text-2, #5b677b) !important; }
.g-menu button:hover { background: var(--g-hover, rgba(24,45,90,.055)) !important; color: var(--g-text, #1b2333) !important; }
.g-menu button.danger { color: var(--g-danger, #dc4c5a) !important; }
.g-pane { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.g-chat-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 12px 18px 14px; background: var(--g-bg-1, #fff) !important; }
.g-sys { text-align: center; margin: 10px 0 12px; color: var(--g-text-3, #8c97aa); font-size: 11px; line-height: 1.5; }
.g-sys-time { margin-bottom: 4px; font-size: 10.5px; color: var(--g-text-3, #8c97aa); }
.g-sys-pill { display: inline-block; max-width: 86%; padding: 4px 11px; border-radius: 8px; background: var(--g-bg-2s, #eef2f8); color: var(--g-text-2, #5b677b); border: 1px solid var(--g-line-1, #e7ecf5); font-size: 11px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; text-align: left; }
.g-msg-row { display: flex; gap: 9px; align-items: flex-start; margin-bottom: 12px; }
.g-msg-row.me { flex-direction: row-reverse; }
.g-msg-row .g-avatar { width: 32px; height: 32px; border-radius: 10px; font-size: 13px; margin-top: 1px; }
.g-msg-main { flex: 1 1 auto; min-width: 0; max-width: 86%; }
.g-msg-row.me .g-msg-main { display: flex; flex-direction: column; align-items: flex-end; }
.g-msg-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-bottom: 4px; color: var(--g-text-3, #8c97aa); font-size: 10.5px; }
.g-msg-name { font-size: 11.5px; font-weight: 600; color: var(--g-text-2, #5b677b); }
.g-msg-row.me .g-msg-meta { justify-content: flex-end; }
.g-tag { display: inline-flex; align-items: center; height: 17px; padding: 0 6px; border-radius: 5px; font-size: 10px; line-height: 1; white-space: nowrap; }
.g-tag.owner { color: var(--g-warning, #e0961a); background: rgba(224,150,26,.12); }
.g-tag.dsh { color: light-dark(#3568c7, #a9bcff); background: var(--g-brand-soft, rgba(77,107,254,.1)); }
.g-tag.ext { color: var(--g-ext-ink, #6a45c9); background: light-dark(rgba(106,69,201,.12), rgba(201,180,255,.14)); }
.g-bubble { display: inline-block; max-width: 100%; padding: 8px 11px; border-radius: 4px 12px 12px 12px; background: var(--g-bubble-agent, #f1f4fb); color: var(--g-text, #1b2333); font-size: 12.5px; line-height: 1.58; white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; }
.g-msg-row.ext .g-bubble { background: var(--g-bubble-ext, #f6f0ff); border: 1px solid var(--g-ext-line, rgba(106,69,201,.14)); }
.g-msg-row.me .g-bubble { background: var(--g-brand, #4d6bfe); color: var(--g-brand-contrast, #fff); border-radius: 12px 4px 12px 12px; }
.g-unread-divider { display: flex; align-items: center; gap: 10px; margin: 14px 0 12px; color: var(--g-danger, #dc4c5a); font-size: 11px; font-weight: 600; }
.g-unread-divider::before, .g-unread-divider::after { content: ""; flex: 1 1 auto; height: 1px; background: linear-gradient(90deg, transparent, rgba(220,76,90,.45)); }
.g-unread-divider::after { background: linear-gradient(90deg, rgba(220,76,90,.45), transparent); }
.g-composer { position: relative; flex: 0 0 auto; padding: 8px 14px 11px; border-top: 1px solid var(--g-line-1, #e7ecf5); background: var(--g-bg-2, #f7f9fd) !important; }
.g-tools-row { display: flex; align-items: center; gap: 4px; margin-bottom: 7px; }
.g-ctool { width: 28px; height: 28px; padding: 0 !important; border: 0 !important; border-radius: 7px; background: transparent !important; color: var(--g-text-2, #5b677b) !important; display: inline-flex; align-items: center; justify-content: center; font-size: 15px; }
.g-ctool:hover { background: var(--g-hover, rgba(24,45,90,.055)) !important; color: var(--g-text, #1b2333) !important; }
.g-input-wrap { position: relative; }
.g-input { width: 100%; box-sizing: border-box; min-height: 58px; max-height: 170px; resize: none; padding: 9px 82px 9px 11px !important; border: 1px solid var(--g-line-2, #dbe3f0) !important; border-radius: 12px !important; background: var(--g-bg-1, #fff) !important; color: var(--g-text, #1b2333) !important; line-height: 1.5; box-shadow: none; }
.g-input:focus { border-color: var(--g-brand, #4d6bfe) !important; box-shadow: 0 0 0 2px var(--g-brand-soft, rgba(77,107,254,.1)); outline: none; }
.g-send { position: absolute; right: 7px; bottom: 7px; border: 0; border-radius: 8px; background: var(--g-brand, #4d6bfe) !important; color: var(--g-brand-contrast, #fff) !important; padding: 6px 14px !important; font-size: 12px; font-weight: 600; cursor: pointer; box-shadow: 0 2px 6px rgba(29,78,216,.25); }
.g-send:disabled { opacity: .45; }
.g-atmenu { position: absolute; left: 0; bottom: 100%; margin-bottom: 6px; width: 260px; max-height: 230px; overflow: auto; background: var(--g-bg-1, #fff) !important; border: 1px solid var(--g-line-2, #dbe3f0) !important; border-radius: 10px; box-shadow: 0 12px 30px rgba(15,23,42,.18); display: none; z-index: 8; padding: 5px; }
.g-atmenu button { display: block; width: 100%; text-align: left; border: 0; background: transparent !important; padding: 6px 8px !important; border-radius: 7px; cursor: pointer; font-size: 12px; color: var(--g-text, #1b2333); }
.g-atmenu button:hover { background: var(--g-hover, rgba(24,45,90,.055)) !important; }
.g-chip { border: 1px solid var(--g-brand, #4d6bfe) !important; background: var(--g-brand-soft, rgba(77,107,254,.1)) !important; color: var(--g-brand, #4d6bfe) !important; border-radius: 999px; padding: 1px 4px 1px 8px; font-size: 11.5px; display: inline-flex; align-items: center; gap: 4px; }
.g-right { min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--g-bg-2, #f7f9fd) !important; border-left: 1px solid var(--g-line-1, #e7ecf5) !important; }
.g-rail-card { flex: 0 0 auto; margin: 10px 10px 0; padding: 10px 11px; border-radius: 10px; background: var(--g-bg-1, #fff); border: 1px solid var(--g-line-1, #e7ecf5); }
.g-rail-card-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 5px; }
.g-rail-title { font-size: 11.5px; font-weight: 650; color: var(--g-text, #1b2333); }
.g-link-btn { border: 0; background: transparent; color: var(--g-brand, #4d6bfe) !important; font-size: 11px; padding: 2px 4px; border-radius: 5px; }
.g-link-btn:hover { background: var(--g-brand-soft, rgba(77,107,254,.1)); }
.g-notice-preview { color: var(--g-text-2, #5b677b); font-size: 11.5px; line-height: 1.58; max-height: 78px; overflow: hidden; white-space: pre-wrap; word-break: break-word; }
.g-notice-meta { margin-top: 5px; color: var(--g-text-3, #8c97aa); font-size: 10px; }
.g-right-head { flex: 0 0 auto; margin: 12px 10px 6px; display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.g-right-head-title { font-size: 11.5px; font-weight: 650; color: var(--g-text, #1b2333); }
.g-rail-search { flex: 0 0 auto; margin: 0 10px 6px; display: flex; align-items: center; gap: 5px; height: 28px; padding: 0 8px; border-radius: 8px; background: var(--g-bg-1, #fff); border: 1px solid var(--g-line-2, #dbe3f0); color: var(--g-text-3, #8c97aa); }
.g-rail-search input { flex: 1 1 auto; min-width: 0; border: 0 !important; background: transparent !important; height: 24px; padding: 0 !important; font-size: 11.5px; box-shadow: none !important; }
.g-member-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 2px 7px 10px; }
.g-section-title { margin: 8px 4px 5px; color: var(--g-text-3, #8c97aa); font-size: 10.5px; }
.g-member-row { display: flex; align-items: center; gap: 8px; padding: 6px 6px; border-radius: 8px; cursor: pointer; }
.g-member-row:hover { background: var(--g-hover, rgba(24,45,90,.055)) !important; }
.g-member-row .g-avatar { width: 28px; height: 28px; border-radius: 8px; font-size: 11.5px; }
.g-member-info { flex: 1 1 auto; min-width: 0; }
.g-member-name { display: flex; align-items: center; gap: 4px; font-size: 11.5px; font-weight: 550; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.g-member-role { margin-top: 1px; color: var(--g-text-3, #8c97aa); font-size: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.g-page-pad { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 16px 20px 22px; background: var(--g-bg-1, #fff) !important; }
.g-page-title-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.g-page-title { font-size: 14px; font-weight: 650; color: var(--g-text, #1b2333); }
.g-page-sub { margin-top: 2px; color: var(--g-text-3, #8c97aa); font-size: 11px; line-height: 1.5; }
.g-card { background: var(--g-bg-1, #fff); border: 1px solid var(--g-line-1, #e7ecf5); border-radius: 11px; padding: 14px; margin-bottom: 12px; }
.g-card-title { font-size: 12.5px; font-weight: 650; margin-bottom: 8px; color: var(--g-text, #1b2333); }
.g-anno-view { display: flex; align-items: flex-start; gap: 8px; padding: 10px 12px; border: 1px solid var(--g-line-1, #e7ecf5); border-radius: 10px; background: var(--g-bg-2, #f7f9fd); font-size: 12.5px; line-height: 1.7; cursor: pointer; }
.g-anno-view:hover { border-color: var(--g-line-2, #dbe3f0); }
.g-anno-editor { padding: 12px; border: 1px solid var(--g-line-1, #e7ecf5); border-radius: 10px; background: var(--g-bg-2, #f7f9fd); }
.g-settings-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 9px 0; border-bottom: 1px solid var(--g-line-1, #e7ecf5); }
.g-settings-row:last-child { border-bottom: 0; padding-bottom: 0; }
.g-settings-label { font-size: 12px; font-weight: 550; color: var(--g-text, #1b2333); }
.g-settings-desc { margin-top: 2px; color: var(--g-text-3, #8c97aa); font-size: 10.5px; line-height: 1.5; }
.g-field { width: 220px; max-width: 55%; height: 30px; padding: 0 9px !important; border-radius: 8px; font-size: 12px; }
.g-member-page-row { display: flex; align-items: center; gap: 10px; padding: 9px 10px; border: 1px solid var(--g-line-1, #e7ecf5); border-radius: 10px; margin-bottom: 6px; background: var(--g-bg-1, #fff); }
.g-member-page-row .g-avatar { width: 32px; height: 32px; border-radius: 9px; font-size: 13px; }
.g-mini-btn { height: 25px; padding: 0 8px; border: 0; border-radius: 7px; font-size: 11px; background: var(--g-bg-2s, #eef2f8) !important; color: var(--g-text-2, #5b677b) !important; }
.g-mini-btn:hover { color: var(--g-text, #1b2333) !important; }
.g-mini-btn.brand { color: var(--g-brand, #4d6bfe) !important; background: var(--g-brand-soft, rgba(77,107,254,.1)) !important; }
.g-mini-btn.danger { color: var(--g-danger, #dc4c5a) !important; background: rgba(220,76,90,.1) !important; }
.g-member-card { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); width: 370px; max-width: calc(100% - 32px); max-height: 82%; overflow-y: auto; background: var(--g-bg-1, #fff) !important; color: var(--g-text, #1b2333) !important; border: 1px solid var(--g-line-2, #dbe3f0); border-radius: 13px; box-shadow: 0 22px 60px rgba(0,0,0,.28); padding: 14px; display: none; z-index: 12; }
.g-member-card-head { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
.g-member-card-head .g-avatar { width: 40px; height: 40px; border-radius: 11px; font-size: 16px; }
.g-member-card-name { font-size: 13.5px; font-weight: 650; display: flex; align-items: center; flex-wrap: wrap; gap: 5px; }
.g-member-card-sub { margin-top: 2px; color: var(--g-text-3, #8c97aa); font-size: 10.5px; }
.g-member-card-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 8px 0; font-size: 11.5px; }
.g-member-card-label { color: var(--g-text-3, #8c97aa); min-width: 76px; }
.g-member-card-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.g-overlay { background: var(--g-bg-1, #fff) !important; color: var(--g-text, #1b2333); }
.g-overlay div, .g-overlay span, .g-overlay label { color: var(--g-text, #1b2333) !important; }
.g-overlay .g-title { font-weight: 650; }
.g-ctx { background: var(--g-bg-1, #fff) !important; border-color: var(--g-line-2, #dbe3f0) !important; box-shadow: 0 12px 30px rgba(15,23,42,.22) !important; }
.g-ctx button { background: transparent !important; color: var(--g-text, #1b2333) !important; }
.g-ctx button:hover { background: var(--g-hover, rgba(24,45,90,.055)) !important; }
.g-ctx button[style*="not-allowed"] { color: var(--g-text-3, #8c97aa) !important; }
.g-pop { background: var(--g-bg-1, #fff) !important; border-color: var(--g-line-2, #dbe3f0) !important; color: var(--g-text, #1b2333) !important; }
.g-pop div { color: var(--g-text, #1b2333) !important; }
`

export function mountGroupsPanel(deps: GroupsPanelDeps): { open: () => void; close: () => void; destroy: () => void } {
  const doc = (globalThis as { document?: Document }).document
  const noop = { open: () => undefined, close: () => undefined, destroy: () => undefined }
  if (!doc?.body) return noop
  try {
    const styleEl = doc.createElement('style')
    styleEl.id = 'dafeiyu-groups-style'
    styleEl.textContent = GROUPS_CSS
    ;(doc.head ?? doc.documentElement).appendChild(styleEl)
  } catch { /* 样式注入失败不影响功能 */ }

  /* ── 外壳 ─────────────────────────────────────────────── */
  const panel = doc.createElement('div')
  panel.id = 'dafeiyu-groups-panel'
  /*
   * 尺寸（2026-11-25 用户：对标 QQ，窗口更大、可拖边界缩放）：
   * - 默认放大到 980×700（视口小的时候按 96vw/84vh 收）；
   * - `resize:both` 让浏览器自己给出右下角缩放手柄（比手搓拖拽稳，也不和 makeDraggable 抢事件）；
   * - 尺寸持久化在 localStorage，下次打开还是上次的大小。
   */
  const SIZE_KEY = 'dafeiyu.groups.panelSize'
  const readSize = (): { w?: number; h?: number } => {
    try {
      const raw = (globalThis as { localStorage?: Storage }).localStorage?.getItem(SIZE_KEY)
      if (raw === null || raw === undefined) return {}
      const parsed = JSON.parse(raw) as { w?: unknown; h?: unknown }
      const w = typeof parsed.w === 'number' && parsed.w >= 520 ? Math.round(parsed.w) : undefined
      const h = typeof parsed.h === 'number' && parsed.h >= 360 ? Math.round(parsed.h) : undefined
      return { ...(w === undefined ? {} : { w }), ...(h === undefined ? {} : { h }) }
    } catch {
      return {}
    }
  }
  const saved = readSize()
  panel.className = 'g-panel'
  panel.style.cssText =
    'position:fixed;right:24px;bottom:80px;' +
    'width:' + (saved.w === undefined ? 'min(1180px,96vw)' : saved.w + 'px') + ';' +
    'height:' + (saved.h === undefined ? 'min(760px,84vh)' : saved.h + 'px') + ';' +
    'min-width:820px;min-height:520px;resize:both;display:none;' +
    'flex-direction:column;z-index:2147483003;overflow:hidden;box-sizing:border-box;'

  const bar = doc.createElement('div')
  bar.className = 'g-titlebar'
  const barBrand = doc.createElement('span')
  barBrand.className = 'g-brand'
  const barFish = doc.createElement('span')
  barFish.textContent = '🐟'
  const barTitle = doc.createElement('span')
  barTitle.textContent = '肥鱼拉群'
  barBrand.append(barFish, barTitle)
  const barRight = doc.createElement('div')
  barRight.className = 'g-win'
  const dissolveBtn = doc.createElement('button')
  dissolveBtn.type = 'button'
  dissolveBtn.textContent = '解散本群'
  dissolveBtn.style.cssText = 'border:0;background:transparent;color:var(--g-danger,#dc4c5a);cursor:pointer;font-size:12px;padding:3px 6px;border-radius:6px;'
  const closeBtn = doc.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'g-close'
  closeBtn.textContent = '关闭 ✕'
  closeBtn.title = '关闭群面板（Esc）'
  barRight.append(closeBtn)
  bar.append(barBrand, barRight)

  const body = doc.createElement('div')
  // 必须让 .g-body 的 display:grid 生效；这里若写 display:flex，会顶掉 CSS 的三栏列宽，
  // 三个子项按内容自动伸缩：聊天区被挤成窄栏，右侧成员栏反而变宽（2026-12-25 真机布局事故）。
  body.style.cssText = 'flex:1 1 auto;min-height:0;'

  /* 左栏 */
  const left = doc.createElement('div')
  left.className = 'g-left'
  const leftHead = doc.createElement('div')
  leftHead.className = 'g-left-head'
  const groupSearchWrap = doc.createElement('div')
  groupSearchWrap.className = 'g-search'
  const groupSearchIcon = doc.createElement('span')
  groupSearchIcon.textContent = '⌕'
  const groupSearchInput = doc.createElement('input')
  groupSearchInput.type = 'text'
  groupSearchInput.placeholder = '搜索群 / 消息'
  groupSearchInput.setAttribute('data-role', 'group-search')
  groupSearchInput.addEventListener('input', () => {
    groupQuery = String(groupSearchInput.value ?? '').trim().toLowerCase()
    renderGroups()
  })
  groupSearchWrap.append(groupSearchIcon, groupSearchInput)
  const newGroupBtn = doc.createElement('button')
  newGroupBtn.type = 'button'
  newGroupBtn.className = 'g-newgroup'
  newGroupBtn.textContent = '＋'
  newGroupBtn.title = '创建群'
  leftHead.append(groupSearchWrap, newGroupBtn)
  const gList = doc.createElement('div')
  gList.className = 'g-glist'
  const leftFoot = doc.createElement('div')
  leftFoot.className = 'g-left-foot'
  const leftFootDot = doc.createElement('span')
  leftFootDot.className = 'g-live-dot'
  const leftFootText = doc.createElement('span')
  leftFootText.textContent = '已连接本机 · 自动刷新 3s'
  leftFoot.append(leftFootDot, leftFootText)
  left.append(leftHead, gList, leftFoot)

  /* 中栏 */
  const mid = doc.createElement('div')
  mid.className = 'g-main'
  const midHead = doc.createElement('div')
  midHead.className = 'g-header'
  const headTop = doc.createElement('div')
  headTop.className = 'g-head-top'
  const headTitle = doc.createElement('div')
  headTitle.className = 'g-head-title'
  const headAvatar = doc.createElement('span')
  headAvatar.className = 'g-head-avatar g-avatar a0'
  headAvatar.textContent = '鱼'
  const headTitleWrap = doc.createElement('div')
  headTitleWrap.style.cssText = 'min-width:0;'
  const headNameRow = doc.createElement('div')
  headNameRow.className = 'g-gname-row'
  const midName = doc.createElement('span')
  midName.style.fontWeight = '600'
  const midMeta = doc.createElement('span')
  midMeta.className = 'g-gmeta'
  /*
 * ⑤ 改名入口（2026-11-25）：中栏标题旁一颗 ✎，点了就地变输入框，回车/失焦保存。
 * 不做弹窗：改群名是低频小动作，原地编辑比再开一层窗省事（对标 QQ 的「群名可点」）。
 */
const renameBtn = doc.createElement('button')
renameBtn.textContent = '✎'
renameBtn.title = '改群名'
renameBtn.style.cssText = 'border:0;background:transparent;color:#1d4ed8;cursor:pointer;font-size:12px;padding:0 2px;'
renameBtn.addEventListener('click', () => {
  const group = current()
  if (group === undefined) return
  const box = doc.createElement('input')
  box.type = 'text'
  box.value = group.name
  box.maxLength = 40
  box.style.cssText = 'font:inherit;padding:2px 6px;border:1px solid #c7d9f7;border-radius:6px;min-width:120px;color:#1d3f8f;'
  midName.style.display = 'none'
  const rowParent = midName.parentNode as (HTMLElement & { insertBefore?: (node: HTMLElement, ref: HTMLElement) => unknown }) | undefined
  if (rowParent && typeof rowParent.insertBefore === 'function') rowParent.insertBefore(box, midName)
  else if (midName.parentNode) midName.parentNode.appendChild(box)
  box.focus()
  box.select()
  let done = false
  const finish = async (commit: boolean): Promise<void> => {
    if (done) return
    done = true
    const next = box.value.trim()
    box.remove()
    midName.style.display = ''
    if (commit && next !== '' && next !== group.name) {
      await call(RENAME_ROUTE, { groupId: group.id, name: next })
      await refresh()
    }
  }
  box.addEventListener('keydown', (event) => {
    const key = (event as { key?: string }).key
    // 中文输入法选词时的回车不是「确认」（isComposing=true 或 keyCode 229），别把改名提前提交
    const composing = (event as { isComposing?: boolean }).isComposing === true || (event as { keyCode?: number }).keyCode === 229
    if (key === 'Enter' && !composing) void finish(true)
    if (key === 'Escape') void finish(false)
  })
  box.addEventListener('blur', () => void finish(true))
})
/*
 * 群公告入口（2026-11-26 用户需求）：中栏标题旁一颗 📢，点开一个不大的编辑框（≤500 字、显示字数）。
 * 公告带在每条群消息的尾巴里（成员表那行之后），新人入群通知里也带——规矩不用每轮重复讲。
 */
const annoBtn = doc.createElement('button')
annoBtn.textContent = '📢'
annoBtn.title = '群公告（≤500 字，带在每条群消息尾巴上）'
annoBtn.style.cssText = 'border:0;background:transparent;color:#1d4ed8;cursor:pointer;font-size:12px;padding:0 2px;'
renameBtn.className = 'g-icon-btn'
annoBtn.style.display = 'none'
headNameRow.append(midName, renameBtn)
headTitleWrap.append(headNameRow, midMeta)
headTitle.append(headAvatar, headTitleWrap)
const headActions = doc.createElement('div')
headActions.className = 'g-head-actions'
const moreBtn = doc.createElement('button')
moreBtn.type = 'button'
moreBtn.className = 'g-btn soft g-icon-btn'
moreBtn.setAttribute('data-role', 'group-more')
moreBtn.title = '更多操作'
moreBtn.textContent = '⋯'
const headMenu = doc.createElement('div')
headMenu.className = 'g-menu'
headMenu.style.display = 'none'
const addMenuItem = (label: string, run: () => void, danger = false): void => {
  const b = doc.createElement('button')
  b.type = 'button'
  if (danger) b.className = 'danger'
  b.textContent = label
  b.addEventListener('click', () => { headMenu.style.display = 'none'; run() })
  headMenu.appendChild(b)
}
addMenuItem('刷新群消息', () => { void refresh() })
addMenuItem('重命名本群', () => { renameBtn.click() })
addMenuItem('复制群 ID', () => {
  const g = current()
  if (!g) return
  try { void (globalThis as { navigator?: { clipboard?: { writeText?: (text: string) => unknown } } }).navigator?.clipboard?.writeText?.(g.id) } catch { /* ignore */ }
  hint.textContent = '已复制群 ID：' + g.id
})
addMenuItem('解散本群…', () => { dissolveBtn.click() }, true)
moreBtn.addEventListener('click', (event) => {
  try { (event as { stopPropagation?: () => void }).stopPropagation?.() } catch { /* ignore */ }
  headMenu.style.display = headMenu.style.display === 'none' ? 'block' : 'none'
})
headActions.append(moreBtn, headMenu)
const tabsBar = doc.createElement('div')
tabsBar.className = 'g-tabs'
const tabDefs: Array<{ id: GroupTab; label: string }> = [
  { id: 'chat', label: '聊天' },
  { id: 'announcement', label: '公告' },
  { id: 'members', label: '成员' },
  { id: 'settings', label: '设置' },
]
const tabButtons = new Map<GroupTab, HTMLElement>()
for (const def of tabDefs) {
  const b = doc.createElement('button')
  b.type = 'button'
  b.className = 'g-tab'
  b.setAttribute('data-role', 'group-tab-' + def.id)
  b.textContent = def.label
  b.addEventListener('click', () => {
    activeTab = def.id
    headMenu.style.display = 'none'
    atMenu.style.display = 'none'
    render()
  })
  tabButtons.set(def.id, b)
  tabsBar.appendChild(b)
}
midHead.append(headTop, tabsBar)
headTop.append(headTitle, headActions)
/*
 * 群公告横幅（2026-11-26 用户口径：对标 QQ 会话的公告区）：
 * 中栏标题**下方**一条通栏横幅——浅色底、左侧 📢、单行截断、右侧「编辑」。
 * 空态也占位（「点击设置群公告」），否则用户找不到入口；点横幅或「编辑」就地展开编辑区。
 */
const ANNO_PLACEHOLDER = '点击设置群公告'
const annoBanner = doc.createElement('div')
annoBanner.setAttribute('data-role', 'group-announcement-banner')
annoBanner.className = 'g-anno-view'
annoBanner.style.cssText =
  'display:flex;align-items:flex-start;gap:7px;padding:12px 14px;box-sizing:border-box;' +
  'border:1px solid var(--g-line-1,#e7ecf5);border-radius:10px;background:var(--g-bg-2,#f7f9fd);' +
  'font-size:12.5px;line-height:1.7;flex:0 0 auto;cursor:pointer;margin-bottom:10px;'
const annoIcon = doc.createElement('span')
annoIcon.textContent = '📢'
annoIcon.style.cssText = 'flex:0 0 auto;'
const annoText = doc.createElement('span')
annoText.setAttribute('data-role', 'group-announcement-text')
annoText.style.cssText = 'flex:1;min-width:0;overflow:hidden;overflow-wrap:anywhere;white-space:pre-wrap;word-break:break-word;color:#93a9cf;'
const annoEdit = doc.createElement('button')
annoEdit.type = 'button'
annoEdit.textContent = '编辑'
annoEdit.title = '编辑群公告（只有群主能改）'
annoEdit.style.cssText = 'flex:0 0 auto;border:0;background:transparent;color:#1d4ed8;font-size:11.5px;cursor:pointer;padding:0 2px;'
annoBanner.append(annoIcon, annoText, annoEdit)
/* 编辑区：就地展开在公告卡片下方（不是弹窗），保存/取消后收起 */
const annoEditor = doc.createElement('div')
annoEditor.setAttribute('data-role', 'group-announcement-editor')
annoEditor.className = 'g-anno-editor'
annoEditor.style.cssText =
  'display:none;padding:12px;border:1px solid var(--g-line-1,#e7ecf5);border-radius:10px;background:var(--g-bg-2,#f7f9fd);flex:0 0 auto;'
const announceHead = doc.createElement('div')
announceHead.className = 'g-page-title-row'
const announceHeadText = doc.createElement('div')
const announceTitle = doc.createElement('div')
announceTitle.className = 'g-page-title'
announceTitle.textContent = '群公告'
const announceSub = doc.createElement('div')
announceSub.className = 'g-page-sub'
announceSub.textContent = '公告会随每条群消息的尾巴一起投递给成员；显示层由各端自行隐藏尾巴。'
announceHeadText.append(announceTitle, announceSub)
announceHead.appendChild(announceHeadText)
const msgs = doc.createElement('div')
msgs.className = 'g-chat-scroll'
const composer = doc.createElement('div')
composer.className = 'g-composer'
const chips = doc.createElement('div')
chips.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;'
  /*
   * ③ 输入区（2026-11-25 对标 QQ）：输入框加大、发送按钮**内嵌**在输入框右下角。
   * 内嵌做法：外面套一个相对定位的壳，按钮绝对定位到右下，textarea 右侧留出按钮宽度
   * —— 不做成 flex 行，是因为 QQ 那种“按钮压在输入区里、随输入区一起长高”的观感只有绝对定位能保持。
   */
  /*
   * ⑥ 发图（2026-11-25）：隐藏 file input + 缩略图 chips。
   * 限制前端先拦一次（≤3 张、≤5MB），后端还会再校验一次——两边都留，别信单边。
   */
  const MAX_IMAGES = 3
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024
  const pendingImages: string[] = []
  const imgChips = doc.createElement('div')
  imgChips.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;'
  const fileInput = doc.createElement('input')
  fileInput.type = 'file'
  fileInput.accept = 'image/png,image/jpeg,image/webp'
  ;(fileInput as unknown as { multiple: boolean }).multiple = true
  fileInput.style.cssText = 'display:none;'
  const pickBtn = doc.createElement('button')
  pickBtn.type = 'button'
  pickBtn.className = 'g-ctool'
  pickBtn.textContent = '🖼'
  pickBtn.title = '发送图片（最多 3 张，单张 ≤5MB）'
  pickBtn.setAttribute('aria-label', '发送图片')
  const renderImages = (): void => {
    imgChips.replaceChildren()
    pendingImages.forEach((dataUrl, index) => {
      const wrap = doc.createElement('div')
      wrap.style.cssText = 'position:relative;width:54px;height:54px;border-radius:8px;overflow:hidden;border:1px solid #c7d9f7;'
      const thumb = doc.createElement('div')
      thumb.style.cssText =
        'width:100%;height:100%;background-image:url(' + JSON.stringify(dataUrl) + ');background-size:cover;background-position:center;'
      const del = doc.createElement('button')
      del.textContent = '×'
      del.style.cssText =
        'position:absolute;top:0;right:0;border:0;background:rgba(0,0,0,.55);color:#fff;width:16px;height:16px;font-size:11px;line-height:1;cursor:pointer;'
      del.addEventListener('click', () => {
        pendingImages.splice(index, 1)
        renderImages()
      })
      wrap.append(thumb, del)
      imgChips.appendChild(wrap)
    })
  }
  pickBtn.addEventListener('click', () => fileInput.click())
  fileInput.addEventListener('change', () => {
    const files = (fileInput as unknown as { files?: ArrayLike<{ size: number; type: string; name?: string }> }).files
    if (files === undefined || files === null) return
    const picked = Array.from(files as ArrayLike<{ size: number; type: string }>)
    for (const file of picked) {
      if (pendingImages.length >= MAX_IMAGES) {
        hint.textContent = '最多 3 张图'
        break
      }
      if (file.size > MAX_IMAGE_BYTES) {
        hint.textContent = '单张图不能超过 5MB'
        continue
      }
      const reader = new (globalThis as unknown as { FileReader: new () => FileReader }).FileReader()
      reader.onload = () => {
        const result = reader.result
        if (typeof result !== 'string') return
        pendingImages.push(result)
        renderImages()
      }
      reader.readAsDataURL(file as unknown as Blob)
    }
    ;(fileInput as unknown as { value: string }).value = ''
  })
  const inputWrap = doc.createElement('div')
  inputWrap.className = 'g-input-wrap'
  const input = doc.createElement('textarea')
  input.className = 'g-input'
  input.placeholder = '说点什么：输入 @ 选择要通知的会话（多选即分工）'
  const atMenu = doc.createElement('div')
  atMenu.className = 'g-atmenu'
  atMenu.style.display = 'none'
  const hint = doc.createElement('span')
  hint.setAttribute('data-role', 'group-hint')
  hint.style.cssText = 'display:none;font-size:11px;color:var(--g-danger,#dc4c5a);margin-top:5px;'
  const HINT = '只有被 @ 的会话会收到这条；其他成员只在记录里看到'
  hint.textContent = HINT
  const sendBtn = doc.createElement('button')
  sendBtn.type = 'button'
  sendBtn.className = 'g-send'
  sendBtn.textContent = '发送'
  inputWrap.append(input, sendBtn, atMenu)
  const toolsRow = doc.createElement('div')
  toolsRow.className = 'g-tools-row'
  toolsRow.append(pickBtn, fileInput)
  composer.append(toolsRow, chips, imgChips, inputWrap, hint)
  const chatPane = doc.createElement('div')
  chatPane.className = 'g-pane'
  chatPane.setAttribute('data-role', 'group-pane-chat')
  chatPane.append(msgs, composer)
  const announcePane = doc.createElement('div')
  announcePane.className = 'g-page-pad'
  announcePane.setAttribute('data-role', 'group-pane-announcement')
  announcePane.style.display = 'none'
  announcePane.append(announceHead, annoBanner, annoEditor)
  const membersPane = doc.createElement('div')
  membersPane.className = 'g-page-pad'
  membersPane.setAttribute('data-role', 'group-pane-members')
  membersPane.style.display = 'none'
  const settingsPane = doc.createElement('div')
  settingsPane.className = 'g-page-pad'
  settingsPane.setAttribute('data-role', 'group-pane-settings')
  settingsPane.style.display = 'none'
  mid.append(midHead, chatPane, announcePane, membersPane, settingsPane)

  /* 右栏 */
  const right = doc.createElement('div')
  right.className = 'g-right'
  right.setAttribute('data-role', 'group-right-rail')
  const railNotice = doc.createElement('div')
  railNotice.className = 'g-rail-card'
  const railNoticeHead = doc.createElement('div')
  railNoticeHead.className = 'g-rail-card-head'
  const railNoticeTitle = doc.createElement('span')
  railNoticeTitle.className = 'g-rail-title'
  railNoticeTitle.textContent = '群通知'
  const railNoticeEdit = doc.createElement('button')
  railNoticeEdit.type = 'button'
  railNoticeEdit.className = 'g-link-btn'
  railNoticeEdit.textContent = '编辑'
  railNoticeEdit.addEventListener('click', () => { openAnnouncement() })
  railNoticeHead.append(railNoticeTitle, railNoticeEdit)
  const railNoticeText = doc.createElement('div')
  railNoticeText.className = 'g-notice-preview'
  const railNoticeMeta = doc.createElement('div')
  railNoticeMeta.className = 'g-notice-meta'
  railNotice.append(railNoticeHead, railNoticeText, railNoticeMeta)
  const rightHead = doc.createElement('div')
  rightHead.className = 'g-right-head'
  const rightTitle = doc.createElement('span')
  rightTitle.className = 'g-right-head-title'
  rightTitle.textContent = '群成员'
  const addMemberBtn = doc.createElement('button')
  addMemberBtn.type = 'button'
  addMemberBtn.className = 'g-btn soft'
  addMemberBtn.textContent = '＋ 加人'
  addMemberBtn.setAttribute('data-role', 'group-add-member')
  addMemberBtn.title = '把会话拉进这个群'
  headActions.append(addMemberBtn)
  if (typeof (headActions as unknown as { insertBefore?: (node: HTMLElement, ref: HTMLElement) => unknown }).insertBefore === 'function') {
    ;(headActions as unknown as { insertBefore: (node: HTMLElement, ref: HTMLElement) => unknown }).insertBefore(addMemberBtn, moreBtn)
  }
  /*
   * 群主一键「请各位自己设头像」（2026-11-25 需求④）：手动按钮，不自动——它会唤醒全体、耗 token。
   */
  const askAvatarBtn = doc.createElement('button')
  askAvatarBtn.type = 'button'
  askAvatarBtn.className = 'g-btn soft'
  askAvatarBtn.setAttribute('data-role', 'group-ask-avatar')
  askAvatarBtn.textContent = '设头像'
  askAvatarBtn.title = '群主用即梦生成并下载候选头像，通知全员选择（允许重复）后设置；不消耗小云雀额度'
  askAvatarBtn.style.cssText = 'height:25px;padding:0 8px;font-size:11px;'
  askAvatarBtn.addEventListener('click', () => {
    const group = current()
    if (group === undefined) return
    void (async () => {
      const answer = await call(POST_ROUTE, {
        groupId: group.id,
        text:
          '【更换群头像 · 仅即梦】本次群头像只使用即梦生成：generate_image 必须传 channel:"jimeng"；不要用即梦以外的通道，不要调用小云雀，不消耗小云雀额度。\n' +
          '仅群主执行生成与下载：用即梦生成 3~6 张群头像候选（128×128、≤12KB），下载到本地，并把候选图片/编号和本地路径发到群里，通知全体成员挑选。\n' +
          '全体成员：收到群主通知后再选，不要自行生成；选择允许重复（多人可以选同一张）。选定后设置头像：群主/成员可把选中候选转为 data URL 后调用 group_set_avatar({ groupId, avatar, spentCredits: 0 })（不填 sessionId 给自己设，传 sessionId 可给指定成员设），或用群面板「设置头像…」选择本地候选文件。设完回群报「选了第几张、已设置」。',
        targets: group.members.map((member) => member.sessionId),
      })
      hint.textContent = answer.ok === true ? '已通知群主生成即梦候选，全体成员等待挑选' : '通知失败：' + String(answer.message ?? '未知原因')
      await refresh()
    })()
  })
  const railSearchWrap = doc.createElement('div')
  railSearchWrap.className = 'g-rail-search'
  const railSearchIcon = doc.createElement('span')
  railSearchIcon.textContent = '⌕'
  const railSearchInput = doc.createElement('input')
  railSearchInput.type = 'text'
  railSearchInput.placeholder = '搜索成员'
  railSearchInput.setAttribute('data-role', 'group-member-search')
  railSearchInput.addEventListener('input', () => {
    rightQuery = String(railSearchInput.value ?? '').trim().toLowerCase()
    renderMembers()
  })
  railSearchWrap.append(railSearchIcon, railSearchInput)
  const railHeadActions = doc.createElement('div')
  railHeadActions.style.cssText = 'display:flex;align-items:center;gap:5px;flex:0 0 auto;'
  const railAddMemberBtn = doc.createElement('button')
  railAddMemberBtn.type = 'button'
  railAddMemberBtn.className = 'g-btn soft'
  railAddMemberBtn.style.cssText = 'height:25px;padding:0 8px;font-size:11px;'
  railAddMemberBtn.textContent = '＋ 加人'
  railAddMemberBtn.title = '把会话拉进这个群'
  railAddMemberBtn.setAttribute('data-role', 'group-add-member-rail')
  railAddMemberBtn.addEventListener('click', () => { addMemberBtn.click() })
  railHeadActions.append(askAvatarBtn, railAddMemberBtn)
  rightHead.append(rightTitle, railHeadActions)
  const mList = doc.createElement('div')
  mList.className = 'g-member-list'
  right.append(railNotice, rightHead, railSearchWrap, mList)

  body.className = 'g-body'
  body.append(left, mid, right)

  /* ── 三栏列宽拉伸（2026-12-25 用户）：拖分隔线调整左侧栏 / 主区域宽度；双击恢复默认；宽度记 localStorage ── */
  const COLS_KEY = 'dafeiyu.groups.colWidths'
  const leftHandle = doc.createElement('div')
  leftHandle.className = 'g-col-resizer g-col-resizer-left'
  leftHandle.setAttribute('data-role', 'group-resize-left')
  leftHandle.setAttribute('role', 'separator')
  leftHandle.setAttribute('aria-orientation', 'vertical')
  leftHandle.setAttribute('aria-label', '调整左侧栏宽度')
  leftHandle.title = '拖动调整左侧栏宽度；双击恢复默认'
  const rightHandle = doc.createElement('div')
  rightHandle.className = 'g-col-resizer g-col-resizer-right'
  rightHandle.setAttribute('data-role', 'group-resize-right')
  rightHandle.setAttribute('role', 'separator')
  rightHandle.setAttribute('aria-orientation', 'vertical')
  rightHandle.setAttribute('aria-label', '调整右侧栏宽度')
  rightHandle.title = '拖动调整右侧栏宽度；双击恢复默认'
  body.append(leftHandle, rightHandle)

  const readCols = (): { left: number | null; right: number | null } => {
    try {
      const raw = (globalThis as { localStorage?: Storage }).localStorage?.getItem(COLS_KEY)
      if (raw === null || raw === undefined) return { left: null, right: null }
      const parsed = JSON.parse(raw) as { left?: unknown; right?: unknown }
      const num = (v: unknown): number | null =>
        typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null
      return { left: num(parsed.left), right: num(parsed.right) }
    } catch {
      return { left: null, right: null }
    }
  }
  const savedCols = readCols()
  let colLeft: number | null = savedCols.left
  let colRight: number | null = savedCols.right
  let draggingCol: 'left' | 'right' | null = null
  let dragStartX = 0
  let dragBodyW = 0
  let dragStartCols: ColumnWidths = { left: 0, right: 0 }

  const readViewportW = (): number => {
    const docEl = doc.documentElement as unknown as { clientWidth?: number } | null
    const w = Number((globalThis as { innerWidth?: number }).innerWidth) || Number(docEl?.clientWidth) || 1180
    return Number.isFinite(w) && w > 0 ? w : 1180
  }
  const readBodyW = (): number => {
    const bw = Number(body.clientWidth) || 0
    if (bw > 0) return bw
    const pw = Number(panel.clientWidth) || 0
    if (pw > 0) return pw
    try {
      const rect = panel.getBoundingClientRect?.()
      if (rect !== undefined && Number.isFinite(rect.width) && rect.width > 0) return rect.width
    } catch {
      /* 假 DOM 没有布局 */
    }
    return 0
  }
  const railVisible = (): boolean => !String(body.className || '').split(/\s+/).includes('no-rail')
  const currentCols = (): ColumnWidths =>
    effectiveColumnWidths({ left: colLeft, right: colRight }, readViewportW(), readBodyW(), railVisible())
  const setBodyVar = (name: string, value: string): void => {
    try {
      const style = body.style as unknown as { setProperty?: (n: string, v: string) => void; [key: string]: unknown }
      if (typeof style.setProperty === 'function') style.setProperty(name, value)
      else style[name] = value
    } catch {
      /* 样式写不进去不影响功能 */
    }
  }
  const applyCols = (): void => {
    const cols = currentCols()
    setBodyVar('--g-left-col', cols.left + 'px')
    setBodyVar('--g-right-col', cols.right + 'px')
    const bw = readBodyW()
    if (bw > 0) {
      leftHandle.style.left = cols.left + 'px'
      rightHandle.style.left = Math.max(0, bw - cols.right) + 'px'
    }
    leftHandle.title = '拖动调整左侧栏宽度（当前 ' + cols.left + 'px，双击恢复默认）'
    rightHandle.title = '拖动调整右侧栏宽度（当前 ' + cols.right + 'px，双击恢复默认）'
  }
  const saveCols = (): void => {
    try {
      const storage = (globalThis as { localStorage?: Storage }).localStorage
      if (!storage) return
      const payload: { left?: number; right?: number } = {}
      if (colLeft !== null) payload.left = Math.round(colLeft)
      if (colRight !== null) payload.right = Math.round(colRight)
      if (payload.left === undefined && payload.right === undefined) storage.removeItem(COLS_KEY)
      else storage.setItem(COLS_KEY, JSON.stringify(payload))
    } catch {
      /* 存不进去就用当前值 */
    }
  }
  const addClass = (node: HTMLElement, name: string): void => {
    const parts = String(node.className || '').split(/\s+/).filter(Boolean)
    if (!parts.includes(name)) parts.push(name)
    node.className = parts.join(' ')
  }
  const removeClass = (node: HTMLElement, name: string): void => {
    node.className = String(node.className || '').split(/\s+/).filter((part) => part !== '' && part !== name).join(' ')
  }
  const eventHost = globalThis as unknown as {
    addEventListener?: (type: string, listener: (event: Event) => void) => void
    removeEventListener?: (type: string, listener: (event: Event) => void) => void
  }
  const onColDragMove = (event: Event): void => {
    if (draggingCol === null) return
    const clientX = Number((event as unknown as { clientX?: unknown }).clientX)
    if (!Number.isFinite(clientX)) return
    const next = resizedColumn(draggingCol, dragStartCols, dragBodyW, clientX - dragStartX)
    if (draggingCol === 'left') colLeft = next
    else colRight = next
    applyCols()
  }
  const onColDragEnd = (): void => {
    if (draggingCol === null) return
    const handle = draggingCol === 'left' ? leftHandle : rightHandle
    draggingCol = null
    removeClass(handle, 'dragging')
    removeClass(panel, 'g-col-dragging')
    try {
      eventHost.removeEventListener?.('pointermove', onColDragMove)
      eventHost.removeEventListener?.('pointerup', onColDragEnd)
      eventHost.removeEventListener?.('pointercancel', onColDragEnd)
    } catch {
      /* ignore */
    }
    saveCols()
    applyCols()
  }
  const startColDrag = (which: 'left' | 'right', event: Event): void => {
    const pe = event as unknown as { button?: number; clientX?: number; pointerId?: number; preventDefault?: () => void }
    if (typeof pe.button === 'number' && pe.button !== 0) return
    const bw = readBodyW()
    if (bw <= 0) return
    const start = currentCols()
    draggingCol = which
    dragStartX = Number(pe.clientX) || 0
    dragBodyW = bw
    dragStartCols = { left: start.left, right: railVisible() ? start.right : 0 }
    const handle = which === 'left' ? leftHandle : rightHandle
    addClass(handle, 'dragging')
    addClass(panel, 'g-col-dragging')
    try {
      ;(handle as unknown as { setPointerCapture?: (id?: number) => void }).setPointerCapture?.(pe.pointerId)
    } catch {
      /* ignore */
    }
    try {
      pe.preventDefault?.()
    } catch {
      /* ignore */
    }
    try {
      eventHost.addEventListener?.('pointermove', onColDragMove)
      eventHost.addEventListener?.('pointerup', onColDragEnd)
      eventHost.addEventListener?.('pointercancel', onColDragEnd)
    } catch {
      /* fake DOM */
    }
  }
  leftHandle.addEventListener('pointerdown', (event) => startColDrag('left', event))
  rightHandle.addEventListener('pointerdown', (event) => startColDrag('right', event))
  leftHandle.addEventListener('dblclick', () => { colLeft = null; saveCols(); applyCols() })
  rightHandle.addEventListener('dblclick', () => { colRight = null; saveCols(); applyCols() })
  let panelResizeObserver: { observe: (el: unknown) => void; disconnect: () => void } | undefined
  try {
    const RO = (globalThis as unknown as {
      ResizeObserver?: new (callback: () => void) => { observe: (el: unknown) => void; disconnect: () => void }
    }).ResizeObserver
    if (typeof RO === 'function') {
      panelResizeObserver = new RO(() => { applyCols() })
      panelResizeObserver.observe(panel)
    }
  } catch {
    /* ResizeObserver 可选 */
  }

  /* 创建群 / 加人 二级视图 */
  const overlay = doc.createElement('div')
  overlay.className = 'g-overlay'
  overlay.style.cssText = 'position:absolute;inset:0;display:none;flex-direction:column;z-index:7;'
  const ovHead = doc.createElement('div')
  ovHead.style.cssText =
    'padding:10px 14px;border-bottom:1px solid #dbe6fb;display:flex;justify-content:space-between;align-items:center;font-weight:600;'
  const ovTitle = doc.createElement('span')
  const ovBack = doc.createElement('button')
  ovBack.textContent = '返回'
  ovBack.style.cssText = 'border:0;background:transparent;color:#1d4ed8;cursor:pointer;font-size:12.5px;'
  ovHead.append(ovTitle, ovBack)
  const ovBody = doc.createElement('div')
  ovBody.style.cssText = 'padding:14px;display:flex;gap:14px;flex:1;min-height:0;'
  const ovLeft = doc.createElement('div')
  ovLeft.style.cssText = 'display:flex;flex-direction:column;gap:8px;flex:0 0 240px;'
  const nameInput = doc.createElement('input')
  nameInput.type = 'text'
  nameInput.placeholder = '群名，例如：前后端联调'
  nameInput.style.cssText = 'padding:7px 10px;border:1px solid #c7d9f7;border-radius:8px;font:inherit;color:#1d3f8f;'
  const ovTip = doc.createElement('div')
  ovTip.style.cssText = 'font-size:12px;color:#5b7bb5;line-height:1.7;'
  /*
   * 加人分区（2026-12-08，200 拍板②）：+加入 弹层里分「DSH 会话 / 外部 Codex」两区。
   * 199 的 codex 邀请表单本来写好了，但入口被 codexToggle 的 display:none 藏起来（等于不存在）；
   * 现在解封成常驻分区：默认 DSH 会话，点「外部 Codex」切过去，**切换只切显示、不丢已填内容**。
   * 预声明策略（sandbox/approvalPolicy）后端定死，这里没有审批选项（修正③：不交互式问）。
   */
  const sectionBar = doc.createElement('div')
  sectionBar.setAttribute('data-role', 'group-add-sections')
  sectionBar.style.cssText = 'display:none;gap:6px;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:thin;'  // 208：四 tab 窄屏换行 ⇒ 改横向滚动不换行
  const dshSectionBtn = doc.createElement('button')
  dshSectionBtn.type = 'button'
  dshSectionBtn.setAttribute('data-role', 'group-add-section-dsh')
  dshSectionBtn.textContent = 'DSH 会话'
  /*
   * 回落用的旧单页分区（/groups/agents 不存在时）：codex-panel-200 的判据钉的就是它。
   * 新后端在时这一颗被三个 agent tab 取代（见 renderSectionBar）。
   */
  const legacySectionBtn = doc.createElement('button')
  legacySectionBtn.type = 'button'
  legacySectionBtn.setAttribute('data-role', 'group-add-section-codex')
  legacySectionBtn.textContent = '外部 Codex'
  /** 分区/接法二选一按钮的按下态（只改样式，不动已填内容）。 */
  const paintChoice = (btn: HTMLElement, on: boolean, accent: string, bg: string): void => {
    btn.style.cssText = 'border:1px solid ' + (on ? accent : '#dbe6fb') + ';background:' + (on ? bg : '#fff') + ';color:' + (on ? accent : '#5b7bb5') + ';border-radius:8px;padding:4px 9px;font-size:12px;cursor:pointer;'
  }
  /** 分区按钮的按下/置灰态（206：没检测到的 agent tab 置灰且不可选）。 */
  const paintSection = (btn: HTMLElement, on: boolean, disabled: boolean, accent: string): void => {
    const bg = accent === '#1d4ed8' ? '#e8f0ff' : '#fff0ff'
    // 208：分区条改横向滚动不换行 ⇒ 按钮不许被压缩、标签不许断行
    btn.style.cssText = 'flex:0 0 auto;white-space:nowrap;border:1px solid ' + (disabled ? '#e3ecfa' : on ? accent : '#dbe6fb') + ';background:' + (disabled ? '#f7f9fd' : on ? bg : '#fff') + ';color:' + (disabled ? '#9aa7bd' : on ? accent : '#5b7bb5') + ';border-radius:8px;padding:4px 9px;font-size:12px;cursor:' + (disabled ? 'not-allowed' : 'pointer') + ';'
  }
  const paintSections = (): void => {
    // tsconfig.client 没有 DOM.Iterable：NodeList 不能直接 for..of，先搬成数组
    for (const node of Array.from(sectionBar.childNodes) as HTMLElement[]) {
      const role = String(node.getAttribute('data-role') ?? '')
      if (!role.startsWith('group-add-section')) continue
      const on = role === 'group-add-section-dsh'
        ? ovSection === 'dsh'
        : ovSection !== 'dsh' && role === (agentsMode === 'agents' ? 'group-add-section-agent-' + ovSection : 'group-add-section-codex')
      const disabled = (node as { disabled?: boolean }).disabled === true
      paintSection(node, on && !disabled, disabled, role === 'group-add-section-dsh' ? '#1d4ed8' : CODEX_NAME_COLOR)
    }
  }
  /** 分区条（206；207 四 tab；216 五 tab）：DSH 会话 + Codex / MiniMax / Qoder / CodeBuddy / Grok；数据源缺位时退回旧单页 Codex。 */
  const renderSectionBar = (): void => {
    sectionBar.replaceChildren()
    sectionBar.appendChild(dshSectionBtn)
    if (agentsMode === 'agents') {
      for (const tab of agentTabs) {
        const btn = doc.createElement('button')
        btn.type = 'button'
        btn.setAttribute('data-role', 'group-add-section-agent-' + tab.agent)
        // 207：需登录仍可点（登录在 TUI 里做，探针有缓存）——tab 上先标出来，别让人以为接不了。
        btn.textContent = tab.label + (tab.selectable ? (tab.needsLogin ? '（需登录）' : '') : '（跳过）')
        btn.title = tab.skipText === '' ? (tab.loginText === '' ? tab.label : tab.loginText) : tab.skipText
        if (tab.selectable !== true) (btn as { disabled?: boolean }).disabled = true
        btn.addEventListener('click', () => showSection(tab.agent))
        sectionBar.appendChild(btn)
      }
    } else {
      sectionBar.appendChild(legacySectionBtn)
    }
    paintSections()
  }
  dshSectionBtn.addEventListener('click', () => showSection('dsh'))
  legacySectionBtn.addEventListener('click', () => showSection('codex'))
  /*
   * 外部 Codex 区：两种接法二选一——
   * 「＋ 新建线程」= 工作流 C（cwd + 显示名，后端 thread/start 预声明策略，可叫停/直播）；
   * 「接已有线程」= 选线程 + queue 勾选（queue 只递话只对已有线程开放）。
   */
  const codexModeBar = doc.createElement('div')
  codexModeBar.style.cssText = 'display:flex;gap:6px;'
  const codexNewBtn = doc.createElement('button')
  codexNewBtn.type = 'button'
  codexNewBtn.setAttribute('data-role', 'group-codex-mode-new')
  codexNewBtn.textContent = '＋ 新建线程'
  const codexExistingBtn = doc.createElement('button')
  codexExistingBtn.type = 'button'
  codexExistingBtn.setAttribute('data-role', 'group-codex-mode-existing')
  codexExistingBtn.textContent = '接已有线程'
  codexModeBar.append(codexNewBtn, codexExistingBtn)
  const paintCodexMode = (): void => {
    paintChoice(codexNewBtn, codexMode === 'new', CODEX_NAME_COLOR, '#fff0ff')
    paintChoice(codexExistingBtn, codexMode === 'existing', CODEX_NAME_COLOR, '#fff0ff')
  }
  const codexForm = doc.createElement('div')
  codexForm.style.cssText = 'display:none;flex-direction:column;gap:6px;'
  const codexThread = doc.createElement('select')
  codexThread.setAttribute('data-role', 'group-codex-thread')
  codexThread.style.cssText = 'padding:6px 8px;border:1px solid #c7d9f7;border-radius:8px;font:inherit;color:#1d3f8f;'
  /* queue 只递话勾选（拍板 4/5）：只对「已有线程」开放；新建线程一律 live（工作流 C）。 */
  const codexQueueToggle = doc.createElement('label')
  codexQueueToggle.setAttribute('data-role', 'group-codex-queue-toggle')
  codexQueueToggle.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px;color:#1d3f8f;cursor:pointer;opacity:0.55;'
  const codexQueueCheck = doc.createElement('input')
  codexQueueCheck.type = 'checkbox'
  codexQueueCheck.setAttribute('data-role', 'group-codex-queue')
  codexQueueCheck.disabled = true
  codexQueueToggle.append(codexQueueCheck, doc.createTextNode('queue 只递话（桌面持锁旧线程；叫停/直播不可用）'))
  const codexCwd = doc.createElement('input')
  codexCwd.type = 'text'
  codexCwd.setAttribute('data-role', 'group-codex-cwd')
  codexCwd.placeholder = '工作目录（绝对路径）= 审批边界'
  codexCwd.style.cssText = 'padding:7px 10px;border:1px solid #c7d9f7;border-radius:8px;font:inherit;color:#1d3f8f;'
  /*
   * 策略控件（2026-12-09，205）：模型（model/list 下拉）/ 推理档位 / 沙箱 / 额外可写根。
   * 缺省值（gpt-6.2-sol · medium · danger-full-access）是**用户 2026-12-09 拍板**——面板不预选，
   * 空值就走后端缺省（面板与后端只有一处真源）。
   */
  const selectCss = 'padding:6px 8px;border:1px solid #c7d9f7;border-radius:8px;font:inherit;color:#1d3f8f;'
  const optionOf = (value: string, label: string): HTMLElement => {
    const option = doc.createElement('option')
    option.value = value
    option.textContent = label
    return option
  }
  const codexModel = doc.createElement('select')
  codexModel.setAttribute('data-role', 'group-codex-model')
  codexModel.style.cssText = selectCss
  codexModel.appendChild(optionOf('', '模型：默认 gpt-6.2-sol（可换 astra）'))
  const codexEffort = doc.createElement('select')
  codexEffort.setAttribute('data-role', 'group-codex-effort')
  codexEffort.style.cssText = selectCss
  codexEffort.appendChild(optionOf('', '推理档位：默认 medium（中）'))
  for (const effort of ['low', 'medium', 'high']) codexEffort.appendChild(optionOf(effort, effort))
  const codexSandbox = doc.createElement('select')
  codexSandbox.setAttribute('data-role', 'group-codex-sandbox')
  codexSandbox.style.cssText = selectCss
  codexSandbox.appendChild(optionOf('', '沙箱：默认全开（用户 2026-12-09 授权）'))
  for (const sandbox of ['read-only', 'workspace-write', 'danger-full-access']) {
    codexSandbox.appendChild(optionOf(sandbox, SANDBOX_LABELS[sandbox] + '（' + sandbox + '）'))
  }
  const codexRoots = doc.createElement('input')
  codexRoots.type = 'text'
  codexRoots.setAttribute('data-role', 'group-codex-roots')
  codexRoots.placeholder = '额外可写根（绝对路径，逗号分隔；仅 workspace-write 需要）'
  codexRoots.style.cssText = 'padding:7px 10px;border:1px solid #c7d9f7;border-radius:8px;font:inherit;color:#1d3f8f;'
  const codexLabel = doc.createElement('input')
  codexLabel.type = 'text'
  codexLabel.setAttribute('data-role', 'group-codex-name')
  codexLabel.placeholder = '显示名（会同步 Codex 线程名）'
  codexLabel.style.cssText = 'padding:7px 10px;border:1px solid #c7d9f7;border-radius:8px;font:inherit;color:#1d3f8f;'
  const codexTip = doc.createElement('div')
  codexTip.style.cssText = 'font-size:11px;color:#5b7bb5;line-height:1.6;'
  codexTip.textContent = '推荐「＋ 新建线程」（工作流 C：可叫停/直播，审批桥按 cwd 边界自动答）。桌面正占用的旧线程勾 queue 只递话。缺省策略：模型 gpt-6.2-sol、推理档位 medium、沙箱全开（用户 2026-12-09 授权）——要收紧就在下面显式选限制档。A2 降级备案：桌面内嵌 app-server 是 stdio 子进程，外部接不进正在跑的线程（架构事实）——本接入自起 app-server 共享 ~/.codex，新线程全可控，桌面旧线程只能递话＋事后看账。出站只到群主。'
  codexForm.append(codexModeBar, codexThread, codexQueueToggle, codexCwd, codexModel, codexEffort, codexSandbox, codexRoots, codexLabel, codexTip)
  /*
   * 外部成员分页（2026-12-10，206）：Codex / MiniMax / Qoder 三个 tab，数据源 GET /groups/agents。
   * 三个 tab **共用这一套表单**：切 tab 只换 状态行 / 模型清单 / 推理档位，cwd 与显示名原样保留；
   * codex 额外多一块「接已有线程 + queue 只递话」（契约里 queue 只对 codex 成立）。
   * 没检测到的 agent：tab 置灰不可选，这里写「跳过 + 原因 + 安装地址」（用户要求：没检测到就跳过该选项）。
   */
  const agentForm = doc.createElement('div')
  agentForm.setAttribute('data-role', 'group-agent-form')
  agentForm.style.cssText = 'display:none;flex-direction:column;gap:6px;'
  agentForm.style.display = 'none'
  const agentStatus = doc.createElement('div')
  agentStatus.setAttribute('data-role', 'group-agent-status')
  agentStatus.style.cssText = 'font-size:11.5px;color:#5b7bb5;line-height:1.6;'
  const agentSkip = doc.createElement('div')
  agentSkip.setAttribute('data-role', 'group-agent-skip')
  agentSkip.style.cssText = 'display:none;font-size:11.5px;color:#8a5a00;background:#fff8e6;border-radius:8px;padding:6px 9px;line-height:1.6;'
  /* 207：需登录的提示条（可用但没登录）——与「跳过」分开：跳过的 tab 根本点不进来。 */
  const agentLogin = doc.createElement('div')
  agentLogin.setAttribute('data-role', 'group-agent-login')
  agentLogin.style.cssText = 'display:none;font-size:11.5px;color:#8a5a00;background:#fff8e6;border-radius:8px;padding:6px 9px;line-height:1.6;'
  const agentThread = doc.createElement('select')
  agentThread.setAttribute('data-role', 'group-agent-thread')
  agentThread.style.cssText = selectCss
  const agentQueueToggle = doc.createElement('label')
  agentQueueToggle.setAttribute('data-role', 'group-agent-queue-toggle')
  agentQueueToggle.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:12px;color:#1d3f8f;cursor:pointer;opacity:0.55;'
  const agentQueueCheck = doc.createElement('input')
  agentQueueCheck.type = 'checkbox'
  agentQueueCheck.setAttribute('data-role', 'group-agent-queue')
  agentQueueCheck.disabled = true
  agentQueueToggle.append(agentQueueCheck, doc.createTextNode('queue 只递话（Codex·桌面持锁旧线程；叫停/直播不可用）'))
  const agentCwd = doc.createElement('input')
  agentCwd.type = 'text'
  agentCwd.setAttribute('data-role', 'group-agent-cwd')
  agentCwd.placeholder = '工作目录（绝对路径）= 审批边界'
  agentCwd.style.cssText = 'padding:7px 10px;border:1px solid #c7d9f7;border-radius:8px;font:inherit;color:#1d3f8f;'
  const agentModel = doc.createElement('select')
  agentModel.setAttribute('data-role', 'group-agent-model')
  agentModel.style.cssText = selectCss
  const agentEffort = doc.createElement('select')
  agentEffort.setAttribute('data-role', 'group-agent-effort')
  agentEffort.style.cssText = selectCss
  const agentSandbox = doc.createElement('select')
  agentSandbox.setAttribute('data-role', 'group-agent-sandbox')
  agentSandbox.style.cssText = selectCss
  agentSandbox.appendChild(optionOf('', '沙箱：后端缺省（全开）'))
  for (const sandbox of ['read-only', 'workspace-write', 'danger-full-access']) {
    agentSandbox.appendChild(optionOf(sandbox, SANDBOX_LABELS[sandbox] + '（' + sandbox + '）'))
  }
  const agentRoots = doc.createElement('input')
  agentRoots.type = 'text'
  agentRoots.setAttribute('data-role', 'group-agent-roots')
  agentRoots.placeholder = '额外可写根（绝对路径，逗号分隔；仅 workspace-write 需要）'
  agentRoots.style.cssText = 'padding:7px 10px;border:1px solid #c7d9f7;border-radius:8px;font:inherit;color:#1d3f8f;'
  const agentName = doc.createElement('input')
  agentName.type = 'text'
  agentName.setAttribute('data-role', 'group-agent-name')
  agentName.placeholder = '显示名（可选）'
  agentName.style.cssText = 'padding:7px 10px;border:1px solid #c7d9f7;border-radius:8px;font:inherit;color:#1d3f8f;'
  const agentTip = doc.createElement('div')
  agentTip.setAttribute('data-role', 'group-agent-tip')
  agentTip.style.cssText = 'font-size:11px;color:#5b7bb5;line-height:1.6;'
  agentForm.append(agentStatus, agentSkip, agentLogin, agentThread, agentQueueToggle, agentCwd, agentModel, agentEffort, agentSandbox, agentRoots, agentName, agentTip)
  ovLeft.append(sectionBar, nameInput, ovTip, codexForm, agentForm)
  const syncCodexQueueState = (): void => {
    const existing = codexMode === 'existing' && codexThread.value !== ''
    codexQueueCheck.disabled = !existing
    if (!existing) codexQueueCheck.checked = false
    codexQueueToggle.style.opacity = existing ? '1' : '0.55'
  }
  const syncCodexForm = (): void => {
    const existing = codexMode === 'existing'
    codexThread.style.display = existing ? 'block' : 'none'
    codexQueueToggle.style.display = existing ? 'flex' : 'none'
    paintCodexMode()
    syncCodexQueueState()
  }
  codexThread.addEventListener('change', syncCodexQueueState)
  const ovRight = doc.createElement('div')
  ovRight.style.cssText = 'flex:1;display:flex;flex-direction:column;gap:6px;min-width:0;'
  const pickBox = doc.createElement('div')
  pickBox.style.cssText = 'flex:1;overflow:auto;border:1px solid #dbe6fb;border-radius:9px;background:#fff;padding:6px;'
  ovRight.append(pickBox)
  ovBody.append(ovLeft, ovRight)
  const ovFoot = doc.createElement('div')
  ovFoot.style.cssText = 'padding:10px 14px;border-top:1px solid #dbe6fb;display:flex;justify-content:space-between;align-items:center;'
  const ovCount = doc.createElement('span')
  ovCount.style.cssText = 'font-size:11.5px;color:#5b7bb5;'
  const ovOk = doc.createElement('button')
  ovOk.setAttribute('data-role', 'group-overlay-ok')
  ovOk.style.cssText = 'border:0;border-radius:8px;background:#1d4ed8;color:#fff;padding:6px 14px;cursor:pointer;'
  ovFoot.append(ovCount, ovOk)
  overlay.append(ovHead, ovBody, ovFoot)

  /*
   * 头像上传（2026-11-25 需求④）：右键成员 →「设置头像…」→ 选图 → canvas 压到 128×128
   * → 导出 data URL（≤12KB）→ POST /groups/avatar。
   * 为什么在前端压：后端硬限 12KB，直接传原图必被拒；压完再传，用户不用自己找工具缩图。
   */
  const avatarPick = doc.createElement('input')
  avatarPick.type = 'file'
  avatarPick.accept = 'image/png,image/jpeg,image/webp'
  avatarPick.style.cssText = 'display:none;'
  let avatarTarget = ''
  avatarPick.addEventListener('change', () => {
    const files = (avatarPick as unknown as { files?: ArrayLike<File> }).files
    if (files === undefined || files === null || files.length === 0) return
    const file = files[0]!
    const group = current()
    if (group === undefined || avatarTarget === '') return
    const reader = new (globalThis as unknown as { FileReader: new () => FileReader }).FileReader()
    reader.onload = () => {
      const result = reader.result
      if (typeof result !== 'string') return
      const image = new (globalThis as unknown as { Image: new () => HTMLImageElement }).Image()
      image.onload = () => {
        const canvas = doc.createElement('canvas') as HTMLCanvasElement
        canvas.width = 128
        canvas.height = 128
        const ctx2d = canvas.getContext('2d')
        if (ctx2d === null) return
        // 居中裁正方形再缩到 128，避免非方图被拉扁
        const side = Math.min(image.width, image.height)
        ctx2d.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 128, 128)
        let dataUrl = canvas.toDataURL('image/png')
        if (dataUrl.length > 12_000) dataUrl = canvas.toDataURL('image/jpeg', 0.8)
        void (async () => {
          const answer = await call(AVATAR_ROUTE, { groupId: group.id, sessionId: avatarTarget, avatar: dataUrl })
          hint.textContent = answer.ok === true ? '头像已更新' : '头像没设置上：' + String(answer.message ?? '未知原因')
          await refresh()
        })()
      }
      image.src = result
    }
    reader.readAsDataURL(file)
    ;(avatarPick as unknown as { value: string }).value = ''
  })

  /* 身份小窗 */
  const roleBox = doc.createElement('div')
  roleBox.className = 'g-pop'
  roleBox.style.cssText =
    'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:300px;background:#fff;' +
    'border:1px solid #c7d9f7;border-radius:12px;box-shadow:0 18px 50px rgba(20,50,120,.22);padding:14px;display:none;z-index:8;'
  const roleTitle = doc.createElement('div')
  roleTitle.style.cssText = 'font-weight:600;margin-bottom:8px;'
  const roleInput = doc.createElement('input')
  roleInput.type = 'text'
  roleInput.maxLength = 20
  roleInput.placeholder = '例如：前端主程 / 后端主程 / 总经理'
  roleInput.style.cssText = 'width:100%;padding:7px 9px;border:1px solid #c7d9f7;border-radius:8px;font:inherit;color:#1d3f8f;box-sizing:border-box;'
  const roleRow = doc.createElement('div')
  roleRow.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:10px;'
  const roleCancel = doc.createElement('button')
  roleCancel.textContent = '取消'
  roleCancel.style.cssText = 'border:1px solid #dbe6fb;background:#fff;color:#1d3f8f;border-radius:8px;padding:5px 12px;cursor:pointer;'
  const roleSave = doc.createElement('button')
  roleSave.textContent = '保存'
  roleSave.style.cssText = 'border:0;background:#1d4ed8;color:#fff;border-radius:8px;padding:5px 12px;cursor:pointer;'
  roleRow.append(roleCancel, roleSave)
  roleBox.append(roleTitle, roleInput, roleRow)

  /*
   * 策略小窗（2026-12-09，205）：模型 / 推理档位 / 沙箱 / 额外可写根。
   * 保存走 /groups/codex/policy —— **下一 turn 生效**、正在跑的 turn 不受影响，后端写一条审计。
   */
  const policyBox = doc.createElement('div')
  policyBox.setAttribute('data-role', 'group-codex-policy-box')
  policyBox.className = 'g-pop'
  policyBox.style.cssText =
    'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:330px;background:#fff;' +
    'border:1px solid #c7d9f7;border-radius:12px;box-shadow:0 18px 50px rgba(20,50,120,.22);padding:14px;display:none;z-index:9;'
  const policyTitle = doc.createElement('div')
  policyTitle.style.cssText = 'font-weight:600;margin-bottom:8px;'
  const policyStack = doc.createElement('div')
  policyStack.style.cssText = 'display:flex;flex-direction:column;gap:6px;'
  const policyModel = doc.createElement('select')
  policyModel.setAttribute('data-role', 'group-codex-policy-model')
  policyModel.style.cssText = selectCss
  const policyEffort = doc.createElement('select')
  policyEffort.setAttribute('data-role', 'group-codex-policy-effort')
  policyEffort.style.cssText = selectCss
  for (const effort of ['low', 'medium', 'high']) policyEffort.appendChild(optionOf(effort, '推理档位：' + effort))
  const policySandbox = doc.createElement('select')
  policySandbox.setAttribute('data-role', 'group-codex-policy-sandbox')
  policySandbox.style.cssText = selectCss
  for (const sandbox of ['read-only', 'workspace-write', 'danger-full-access']) {
    policySandbox.appendChild(optionOf(sandbox, '沙箱：' + SANDBOX_LABELS[sandbox] + '（' + sandbox + '）'))
  }
  const policyRoots = doc.createElement('input')
  policyRoots.type = 'text'
  policyRoots.setAttribute('data-role', 'group-codex-policy-roots')
  policyRoots.placeholder = '额外可写根（绝对路径，逗号分隔；仅 workspace-write 需要）'
  policyRoots.style.cssText = 'padding:7px 9px;border:1px solid #c7d9f7;border-radius:8px;font:inherit;color:#1d3f8f;box-sizing:border-box;width:100%;'
  const policyHint = doc.createElement('div')
  policyHint.style.cssText = 'font-size:11px;color:#5b7bb5;line-height:1.5;margin-top:8px;'
  policyStack.append(policyModel, policyEffort, policySandbox, policyRoots)
  const policyRow = doc.createElement('div')
  policyRow.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:10px;'
  const policyCancel = doc.createElement('button')
  policyCancel.textContent = '取消'
  policyCancel.style.cssText = 'border:1px solid #dbe6fb;background:#fff;color:#1d3f8f;border-radius:8px;padding:5px 12px;cursor:pointer;'
  const policySave = doc.createElement('button')
  policySave.textContent = '保存'
  policySave.style.cssText = 'border:0;background:#1d4ed8;color:#fff;border-radius:8px;padding:5px 12px;cursor:pointer;'
  policyRow.append(policyCancel, policySave)
  policyBox.append(policyTitle, policyStack, policyHint, policyRow)
  /** 下拉里确保有这一项（model/list 拉不到时也能把当前值显示出来）。 */
  const ensureOption = (select: HTMLElement, value: string): void => {
    if (value === '') return
    const node = select as unknown as { options?: ArrayLike<{ value?: string }> }
    const exists = node.options !== undefined && Array.from(node.options).some((row) => String(row.value ?? '') === value)
    if (!exists) select.appendChild(optionOf(value, value))
  }
  let policyTarget = ''
  /** 这个成员是哪个外部 agent（206）：决定「改策略」走哪条路由、模型/档位清单从哪来。 */
  let policyAgent: ExtAgent = 'codex'
  const openCodexPolicy = (member: MemberView): void => {
    policyTarget = member.sessionId
    policyAgent = agentOfMember(member)
    const cfg = member.codex
    policyTitle.textContent = '改策略 · ' + (member.name ?? shortId(member.sessionId))
    const tab = agentTabs.find((row) => row.agent === policyAgent)
    // 模型/档位清单：新后端给了就用它（三 agent 通用），否则退回 codex/models（老路）
    if (tab !== undefined && tab.models.length > 0) {
      policyModel.replaceChildren()
      policyModel.appendChild(optionOf('', '模型：后端缺省' + (tab.defaultModel === '' ? '' : ' ' + tab.defaultModel)))
      for (const row of tab.models) policyModel.appendChild(optionOf(row.id, row.label))
    }
    if (tab !== undefined && tab.efforts.length > 0) {
      policyEffort.replaceChildren()
      for (const one of tab.efforts) policyEffort.appendChild(optionOf(one, '推理档位：' + one))
    }
    if (tab === undefined || tab.models.length === 0) void loadCodexModels()
    const model = cfg?.model ?? (policyAgent === 'codex' ? 'gpt-6.2-sol' : tab?.defaultModel ?? '')
    const effort = cfg?.effort ?? (policyAgent === 'codex' ? 'medium' : tab?.defaultEffort ?? '')
    const sandbox = cfg?.sandbox ?? 'danger-full-access'
    ensureOption(policyModel, model)
    ensureOption(policyEffort, effort)
    policyModel.value = model
    policyEffort.value = effort
    policySandbox.value = sandbox
    policyRoots.value = (cfg?.writableRoots ?? []).join(', ')
    policyHint.textContent = '下一 turn 生效（正在跑的 turn 不受影响）；每次变更写一条审计。全开是用户 2026-12-09 standing 授权，要收紧就显式选限制档。'
    policyBox.style.display = 'block'
  }
  policyCancel.addEventListener('click', () => { policyBox.style.display = 'none' })
  policySave.addEventListener('click', () => {
    void (async () => {
      const group = current()
      if (group === undefined || policyTarget === '') return
      const roots = policyRoots.value.split(/[,;，；]/).map((one) => one.trim()).filter((one) => one !== '')
      policyHint.textContent = '保存中…'
      // 206：codex 走旧 codex/policy（back-compat），minimax/qoder 走新 agent/policy；两处 body 字段同形
      const answer = policyAgent === 'codex'
        ? await call(CODEX_POLICY_ROUTE, {
            groupId: group.id,
            memberId: policyTarget,
            model: policyModel.value,
            effort: policyEffort.value,
            sandbox: policySandbox.value,
            writableRoots: roots,
          })
        : await call(AGENT_POLICY_ROUTE, policyBodyOf({
            groupId: group.id,
            memberId: policyTarget,
            model: policyModel.value,
            effort: policyEffort.value,
            sandbox: policySandbox.value,
            writableRoots: roots,
          }))
      if (answer.ok !== true) {
        policyHint.textContent = '改策略失败：' + String(answer.message ?? '未知原因')
        return
      }
      policyBox.style.display = 'none'
      hint.textContent = String(answer.message ?? '策略已更新（下一 turn 生效）')
      await refresh()
    })()
  })

  /*
   * 改名复用这张小窗（2026-12-08，200 拍板①/③）：roleMode='rename' 时它收的是成员名，
   * 保存走 /groups/codex/rename（thread/name/set + member.label 两边同步）；失败留在窗里不静默。
   */
  let roleMode: 'role' | 'rename' = 'role'
  const openCodexRename = (member: MemberView): void => {
    roleMode = 'rename'
    roleTarget = member.sessionId
    roleTitle.textContent = '改名 · ' + (member.name ?? shortId(member.sessionId))
    roleInput.maxLength = 40
    roleInput.value = member.name ?? ''
    roleBox.style.display = 'block'
    roleInput.focus()
  }

  /* 群公告编辑区内容（2026-11-26）：textarea ≤500 字 + 字数 + 保存/取消；回车换行、Ctrl+Enter 提交 */
  const annoInput = doc.createElement('textarea')
  annoInput.setAttribute('data-role', 'group-announcement-input')
  annoInput.placeholder = '群里长期有效的规矩（≤500 字，留空 = 清除）。例如：只说结论；改动先报路径；不许替别人转生。'
  annoInput.maxLength = 500
  annoInput.style.cssText =
    'width:100%;min-height:88px;max-height:200px;box-sizing:border-box;padding:8px 9px;border:1px solid #c7d9f7;border-radius:8px;' +
    'font:inherit;color:#1d3f8f;line-height:1.5;resize:vertical;'
  const annoCount = doc.createElement('span')
  annoCount.style.cssText = 'font-size:11.5px;color:#93a9cf;'
  const annoFoot = doc.createElement('div')
  annoFoot.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-top:6px;'
  const annoBtns = doc.createElement('div')
  annoBtns.style.cssText = 'display:flex;gap:8px;'
  const annoCancel = doc.createElement('button')
  annoCancel.textContent = '取消'
  annoCancel.style.cssText = 'border:1px solid #dbe6fb;background:#fff;color:#1d3f8f;border-radius:8px;padding:4px 12px;cursor:pointer;font-size:12px;'
  const annoSave = doc.createElement('button')
  annoSave.textContent = '保存'
  annoSave.title = 'Ctrl+Enter 也能保存'
  annoSave.style.cssText = 'border:0;background:#1d4ed8;color:#fff;border-radius:8px;padding:4px 12px;cursor:pointer;font-size:12px;'
  annoBtns.append(annoCancel, annoSave)
  annoFoot.append(annoCount, annoBtns)
  annoEditor.append(annoInput, annoFoot)

  /* 右键菜单 */
  const ctxMenu = doc.createElement('div')
  ctxMenu.className = 'g-ctx'
  ctxMenu.setAttribute('data-role', 'group-ctx-menu')
  ctxMenu.style.cssText =
    'position:fixed;background:#fff;border:1px solid #c7d9f7;border-radius:9px;box-shadow:0 10px 24px rgba(20,50,120,.2);' +
    'padding:4px;display:none;z-index:2147483005;min-width:150px;-webkit-app-region:no-drag;'

  /* 成员卡片 / 解散确认（2026-12-24 新界面）：点成员打开卡片，集中放角色备注、@提及、外部 Agent 策略/看账/中断。 */
  const memberCard = doc.createElement('div')
  memberCard.className = 'g-member-card'
  memberCard.setAttribute('data-role', 'group-member-card')
  const dissolveConfirm = doc.createElement('div')
  dissolveConfirm.className = 'g-member-card'
  dissolveConfirm.setAttribute('data-role', 'group-dissolve-confirm')
  dissolveConfirm.style.cssText = 'display:none;width:330px;padding:14px;'
  let dissolveConfirmOk: (() => void) | undefined
  const dissolveConfirmTitle = doc.createElement('div')
  dissolveConfirmTitle.style.cssText = 'font-size:13px;font-weight:650;margin-bottom:6px;'
  dissolveConfirmTitle.textContent = '解散本群'
  const dissolveConfirmText = doc.createElement('div')
  dissolveConfirmText.style.cssText = 'font-size:12px;line-height:1.7;color:var(--g-text-2,#5b677b);margin-bottom:10px;'
  dissolveConfirmText.textContent = '确定要解散这个群吗？解散后全体成员都会收到通知，聊天记录与成员关系无法恢复。'
  const dissolveConfirmRow = doc.createElement('div')
  dissolveConfirmRow.style.cssText = 'display:flex;justify-content:flex-end;gap:7px;'
  const dissolveCancel = doc.createElement('button')
  dissolveCancel.type = 'button'
  dissolveCancel.className = 'g-btn ghost'
  dissolveCancel.textContent = '取消'
  dissolveCancel.addEventListener('click', () => { dissolveConfirm.style.display = 'none' })
  const dissolveOk = doc.createElement('button')
  dissolveOk.type = 'button'
  dissolveOk.className = 'g-btn danger'
  dissolveOk.textContent = '确认解散'
  dissolveOk.addEventListener('click', () => { dissolveConfirm.style.display = 'none'; dissolveConfirmOk?.() })
  dissolveConfirmRow.append(dissolveCancel, dissolveOk)
  dissolveConfirm.append(dissolveConfirmTitle, dissolveConfirmText, dissolveConfirmRow)

  panel.append(bar, body, overlay, roleBox, policyBox, memberCard, dissolveConfirm)
  doc.body.appendChild(panel)
  doc.body.appendChild(ctxMenu)

  /*
   * 去重（2026-11-19 真机）：打开时同时冒出「新版三栏」和「旧版窄条」两个面板。
   *
   * 成因是**同一个页面上存在两份群面板实现**（客户端被重载/多份实例，其中一份是旧代码，
   * 它不认 globalThis 单例）。旧实例会自己挂一个 #dafeiyu-groups-panel 并自己监听菜单动作，
   * 所以光靠单例挡不住它。
   *
   * 做法：把自己以外、同 id 的面板节点**直接摘掉**；再挂一个观察者，只要有人后挂进来也摘。
   * 旧实例的 open() 拿到的是已经脱离文档的节点，怎么改 display 都看不见。
   */
  const PANEL_ID = 'dafeiyu-groups-panel'
  panel.id = PANEL_ID
  const removeStrays = (): void => {
    try {
      for (const node of Array.from(doc.querySelectorAll('#' + PANEL_ID))) {
        if (node !== panel) node.remove()
      }
    } catch {
      /* 摘不掉也不影响自己的面板 */
    }
  }
  removeStrays()
  /*
   * ⚠️ 这里**不要**用 MutationObserver 盯 body（2026-11-20 真机事故）：
   * 聊天页在流式出字时每秒有上百次 DOM 变更，`subtree:true` 的回调里再跑一次
   * `querySelectorAll('#'+id)`，等于把主线程按死——表现是设置页每个分栏都卡在「加载中」。
   * 去重只需要在「面板要显示」和「面板打开期间偶尔」做一次，用定时器就够，别碰整页的变更流。
   */
  let strays: ReturnType<typeof setInterval> | undefined
  try {
    makeDraggable(panel, bar, 'groups')
  /* 缩放后记住尺寸：浏览器原生 resize 不会给回调，靠 mouseup/尺寸变化兜住即可。 */
  const saveSize = (): void => {
    try {
      const rect = panel.getBoundingClientRect()
      if (rect.width < 400 || rect.height < 300) return
      ;(globalThis as { localStorage?: Storage }).localStorage?.setItem(
        SIZE_KEY,
        JSON.stringify({ w: Math.round(rect.width), h: Math.round(rect.height) }),
      )
    } catch {
      /* 存不进去就算了，下次用默认尺寸 */
    }
  }
  try {
    doc.addEventListener('mouseup', saveSize)
  } catch {
    /* 假 DOM（判据）没有 addEventListener：跳过持久化，不影响功能 */
  }
  } catch {
    /* 拖动是增强项 */
  }

  /* ── 状态 ─────────────────────────────────────────────── */
  let groups: GroupView[] = []
  let sessions: SessionView[] = []
  let currentId = ''
  let targets = new Set<string>()
  let pollTimer: ReturnType<typeof setTimeout> | undefined
  let opened = false
  let overlayMode: 'create' | 'invite' = 'create'
  let pickOrder: string[] = []
  let roleTarget = ''
  /** 加人弹层的分区（200 拍板② / 206）：默认 DSH 会话；切到外部 agent 只换显示，不清已填内容。 */
  let ovSection: 'dsh' | ExtAgent = 'dsh'
  /** 外部 Codex 区的接法（200 拍板②）：new=工作流 C 新建线程；existing=接已有线程（queue 勾选只在这档可用）。 */
  let codexMode: 'new' | 'existing' = 'new'
  /**
   * 外部成员清单（206）：pending=还没问过后端；agents=新路由可用（三个 tab）；legacy=路由不在，回落旧单页。
   * 回落判据只看「答复里有没有 agents 数组」——旧后端回 ok:true 但不带清单，也算没有。
   */
  let agentsMode: 'pending' | 'agents' | 'legacy' = 'pending'
  let agentTabs: AgentTab[] = []
  type GroupTab = 'chat' | 'announcement' | 'members' | 'settings'
  interface GroupMetaView { preview?: string; at?: number; unread?: number }
  const SEEN_KEY = 'dafeiyu.groups.seenAt'
  const META_KEY = 'dafeiyu.groups.meta'
  let activeTab: GroupTab = 'chat'
  let groupQuery = ''
  let rightQuery = ''
  let memberPageQuery = ''

  const readStore = <T,>(key: string): Record<string, T> => {
    try {
      const raw = (globalThis as { localStorage?: Storage }).localStorage?.getItem(key)
      if (raw === null || raw === undefined || raw === '') return {}
      const parsed = JSON.parse(raw) as unknown
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, T>) : {}
    } catch { return {} }
  }
  const writeStore = (key: string, value: Record<string, unknown>): void => {
    try { (globalThis as { localStorage?: Storage }).localStorage?.setItem(key, JSON.stringify(value)) } catch { /* ignore */ }
  }
  const seenMap: Record<string, number> = readStore<number>(SEEN_KEY)
  const metaMap: Record<string, GroupMetaView> = readStore<GroupMetaView>(META_KEY)
  const entriesOf = (group: GroupView | undefined): EntryView[] =>
    group === undefined ? [] : ((group as unknown as { entries?: EntryView[] }).entries ?? [])
  const fmtFullTime = (at: number): string => {
    if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return ''
    const d = new Date(at)
    const p = (n: number): string => String(n).padStart(2, '0')
    return d.getFullYear() + '/' + p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
  }
  const fmtListTime = (at: number | undefined): string => {
    if (typeof at !== 'number' || !Number.isFinite(at) || at <= 0) return ''
    const d = new Date(at)
    const now = new Date()
    const p = (n: number): string => String(n).padStart(2, '0')
    if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) return p(d.getHours()) + ':' + p(d.getMinutes())
    return p(d.getMonth() + 1) + '/' + p(d.getDate())
  }
  const unreadEntriesOf = (group: GroupView | undefined): EntryView[] => {
    if (group === undefined) return []
    const seen = seenMap[group.id]
    if (seen === undefined) return []
    return entriesOf(group).filter((entry) => typeof entry.at === 'number' && entry.at > seen)
  }
  const markSeen = (groupId: string): void => {
    const group = groups.find((row) => row.id === groupId)
    if (group === undefined) return
    const entries = entriesOf(group)
    let max = 0
    for (const entry of entries) if (typeof entry.at === 'number' && entry.at > max) max = entry.at
    if (max > 0) { seenMap[groupId] = max; writeStore(SEEN_KEY, seenMap) }
  }

  const current = (): GroupView | undefined => groups.find((group) => group.id === currentId)
  const memberName = (group: GroupView | undefined, id: string): string => {
    const member = group?.members.find((row) => row.sessionId === id)
    const name = member?.name?.trim()
    return name !== undefined && name !== '' ? name : shortId(id)
  }
  /** 外部成员的颜色（200 拍板④）：玫红 #ff00ff；DSH 成员沿用原有颜色（空串＝不覆盖）。 */
  const nameColor = (member: MemberView | undefined): string =>
    member?.kind === 'codex' ? 'color:' + CODEX_NAME_COLOR + ';' : ''
  /** 头像底色按 id 稳定散列到方案稿的 5 个浅色块（a0..a4），和蓝白主色统一。 */
  const avatarTone = (key: string): string => 'a' + (Array.from(key).reduce((n, ch) => n + ch.charCodeAt(0), 0) % 5)

  /* ── 渲染 ─────────────────────────────────────────────── */
  const el = (tag: string, css: string, text?: string): HTMLElement => {
    const node = doc.createElement(tag)
    node.style.cssText = css
    if (text !== undefined) node.textContent = text
    return node
  }

  const renderGroups = (): void => {
    gList.replaceChildren()
    const currentGroup = current()
    if (currentGroup !== undefined) {
      const entries = entriesOf(currentGroup)
      const latest = entries[entries.length - 1]
      if (latest !== undefined) {
        const raw = latest.kind === 'agent' && typeof latest.summary === 'string' && latest.summary !== '' ? latest.summary : (latest.text ?? '')
        const prefix = latest.kind === 'user' ? '我：' : ''
        metaMap[currentGroup.id] = {
          preview: (prefix + raw.replace(/\s+/g, ' ').trim()).slice(0, 70) || '（空消息）',
          at: latest.at,
          unread: unreadEntriesOf(currentGroup).length,
        }
        writeStore(META_KEY, metaMap)
      }
    }
    const query = groupQuery
    const list = groups.filter((group) => {
      if (query === '') return true
      if (group.name.toLowerCase().indexOf(query) >= 0) return true
      return entriesOf(group).some((entry) => (entry.text ?? '').toLowerCase().indexOf(query) >= 0)
    })
    if (groups.length === 0) {
      gList.appendChild(el('div', 'padding:22px 10px;text-align:center;font-size:12px;color:var(--g-text-3,#8c97aa);line-height:1.7;', '还没有群，点上面「＋」创建一个。'))
      return
    }
    if (list.length === 0) {
      gList.appendChild(el('div', 'padding:22px 10px;text-align:center;font-size:12px;color:var(--g-text-3,#8c97aa);line-height:1.7;', '没有匹配的群或消息。'))
      return
    }
    for (const group of list) {
      const active = group.id === currentId
      const item = doc.createElement('button')
      item.type = 'button'
      item.className = 'g-gitem' + (active ? ' on' : '')
      item.setAttribute('data-role', 'group-item')
      item.setAttribute('data-group', group.id)
      const avatar = doc.createElement('span')
      avatar.className = 'g-avatar ' + avatarTone(group.id)
      avatar.textContent = (group.name.trim().slice(0, 1) || '群')
      const main = doc.createElement('span')
      main.className = 'g-gmain'
      const top = doc.createElement('span')
      top.className = 'g-gtop'
      const gname = doc.createElement('span')
      gname.className = 'g-gname'
      gname.textContent = group.name + (group.dissolved === true ? '（已解散）' : '')
      const meta = metaMap[group.id]
      const latestEntry = entriesOf(group)[entriesOf(group).length - 1]
      const timeAt = active && latestEntry !== undefined ? latestEntry.at : (meta?.at ?? group.updatedAt)
      const gtime = doc.createElement('span')
      gtime.className = 'g-gtime'
      gtime.textContent = fmtListTime(timeAt)
      top.append(gname, gtime)
      const preview = doc.createElement('span')
      preview.className = 'g-gprev'
      const fromEntries = active && latestEntry !== undefined
        ? (latestEntry.kind === 'user' ? '我：' : '') + (latestEntry.kind === 'agent' && typeof latestEntry.summary === 'string' && latestEntry.summary !== '' ? latestEntry.summary : (latestEntry.text ?? '')).replace(/\s+/g, ' ')
        : ''
      const previewText = fromEntries !== ''
        ? fromEntries
        : (meta?.preview !== undefined && meta.preview !== '' ? meta.preview : '点击查看群聊 · ' + group.members.length + ' 人')
      preview.textContent = previewText
      main.append(top, preview)
      const unreadCount = active ? unreadEntriesOf(group).length : (meta?.unread ?? 0)
      item.append(avatar, main)
      if (unreadCount > 0) {
        const badge = doc.createElement('span')
        badge.className = 'g-unread'
        badge.textContent = unreadCount > 99 ? '99+' : String(unreadCount)
        item.appendChild(badge)
      }
      item.addEventListener('click', () => {
        const changed = currentId !== group.id
        if (changed) {
          currentId = group.id
          targets = new Set()
          activeTab = 'chat'
          headMenu.style.display = 'none'
          atMenu.style.display = 'none'
        }
        markSeen(group.id)
        render()
        if (changed) void refresh().catch(() => undefined)
      })
      gList.appendChild(item)
    }
  }

  const renderHead = (): void => {
    const group = current()
    midName.textContent = group?.name ?? '（未选群）'
    midMeta.textContent = group === undefined ? '' : group.members.length + ' 人 · 群主 ' + (group.ownerName ?? '未设')
    rightTitle.textContent = group === undefined ? '群成员' : '群成员（' + group.members.length + '/25）'
    barTitle.textContent = group === undefined ? '肥鱼拉群' : '肥鱼拉群 / ' + group.name
    headAvatar.textContent = group === undefined ? '鱼' : (group.name.trim().slice(0, 1) || '群')
    dissolveBtn.disabled = group === undefined
    addMemberBtn.disabled = group === undefined
    annoBtn.disabled = group === undefined
    railNoticeEdit.disabled = group === undefined
    /*
     * 公告视图（2026-12-24 起在「公告」标签页显示全文；仍保留 annoBanner 的 data-role 供判据使用）。
     * 空态也占位（「点击设置群公告」），点横幅或「编辑」展开编辑区。
     */
    if (group === undefined) {
      annoBanner.style.display = 'none'
      railNoticeText.textContent = '选择或创建一个群'
      railNoticeMeta.textContent = ''
    } else {
      annoBanner.style.display = 'flex'
      const announcement = (group.announcement ?? '').replace(/\r\n/g, '\n').trim()
      if (announcement === '') {
        annoText.textContent = ANNO_PLACEHOLDER
        annoText.style.color = '#93a9cf'
        annoBanner.title = '点击设置群公告'
        railNoticeText.textContent = '点击设置群公告'
        railNoticeText.style.color = 'var(--g-text-3,#8c97aa)'
        railNoticeMeta.textContent = '尚未设置'
      } else {
        annoText.textContent = announcement
        annoText.style.color = '#365a96'
        annoBanner.title = announcement
        railNoticeText.textContent = announcement
        railNoticeText.style.color = ''
        railNoticeMeta.textContent = '群公告 · 点击查看 / 编辑'
      }
    }
    for (const [id, button] of tabButtons) {
      button.className = 'g-tab' + (id === activeTab ? ' on' : '')
      if (id === 'members') button.textContent = '成员' + (group === undefined ? '' : ' ' + group.members.length)
    }
    chatPane.style.display = activeTab === 'chat' ? 'flex' : 'none'
    announcePane.style.display = activeTab === 'announcement' ? 'block' : 'none'
    membersPane.style.display = activeTab === 'members' ? 'block' : 'none'
    settingsPane.style.display = activeTab === 'settings' ? 'block' : 'none'
    right.style.display = activeTab === 'chat' ? '' : 'none'
    body.className = activeTab === 'chat' ? 'g-body' : 'g-body no-rail'
    applyCols()
  }

  const roleTag = (group: GroupView, member: MemberView): HTMLElement | undefined => {
    if (group.owner === member.sessionId) {
      const node = el('span', '', '群主')
      node.className = 'g-tag owner'
      return node
    }
    if (typeof member.role === 'string' && member.role.trim() !== '') {
      const node = el('span', '', member.role.trim())
      node.className = member.kind === 'codex' ? 'g-tag ext' : 'g-tag dsh'
      return node
    }
    return undefined
  }

  const renderMsgs = (): void => {
    const group = current()
    msgs.replaceChildren()
    if (group === undefined) return
    const visible = group.dissolved === true ? '（群已解散）' : ''
    if (visible !== '') {
      const banner = el('div', 'margin:0 0 10px;padding:5px 10px;border-radius:8px;background:rgba(224,150,26,.12);color:var(--g-warning,#e0961a);font-size:11.5px;text-align:center;', visible)
      msgs.appendChild(banner)
    }
    const rows = entriesOf(group)
    if (rows.length === 0) {
      msgs.appendChild(el('div', 'padding:24px 0;text-align:center;color:var(--g-text-3,#8c97aa);font-size:12px;', '还没有消息。'))
      return
    }
    const seenAt = seenMap[group.id]
    const firstUnread = seenAt === undefined
      ? undefined
      : rows.find((row) => typeof row.at === 'number' && row.at > seenAt)
    const firstUnreadAt = firstUnread === undefined ? undefined : firstUnread.at
    let unreadShown = false
    for (const row of rows) {
      if (firstUnreadAt !== undefined && !unreadShown && typeof row.at === 'number' && row.at >= firstUnreadAt) {
        unreadShown = true
        const dividerEl = el('div', '', '首条未读消息')
        dividerEl.className = 'g-unread-divider'
        msgs.appendChild(dividerEl)
      }
      if (row.kind === 'system') {
        /* 系统消息（2026-12-24 用户口径，参考 QQ 截图）：居中、灰色、无头像无昵称；时间在上，灰色圆角底块正文在下。 */
        const sys = doc.createElement('div')
        sys.className = 'g-sys'
        sys.setAttribute('data-role', 'group-system-msg')
        const timeText = fmtFullTime(row.at)
        if (timeText !== '') {
          const timeEl = el('div', '', timeText)
          timeEl.className = 'g-sys-time'
          sys.appendChild(timeEl)
        }
        const pill = doc.createElement('span')
        pill.className = 'g-sys-pill'
        pill.setAttribute('data-role', 'group-system-text')
        pill.textContent = row.text ?? ''
        const observed = EXT_OBSERVE_HEAD.test(row.text ?? '')
        if (observed && (row.text ?? '').includes('\n')) {
          const firstLine = (row.text.split('\n', 1)[0] ?? '').trim()
          pill.textContent = firstLine + ' …（已折叠）'
          const toggle = el('div', 'margin-top:4px;font-size:11.5px;color:var(--g-brand,#4d6bfe);cursor:pointer;', '展开历史观测')
          const fullText = el('div', 'display:none;margin-top:6px;padding-top:6px;border-top:1px dashed var(--g-line-2,#dbe3f0);color:var(--g-text-2,#5b677b);font-size:11px;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;', row.text)
          toggle.addEventListener('click', () => {
            const open = fullText.style.display !== 'none'
            fullText.style.display = open ? 'none' : 'block'
            toggle.textContent = open ? '展开历史观测' : '收起'
          })
          pill.append(toggle, fullText)
        }
        sys.appendChild(pill)
        msgs.appendChild(sys)
        continue
      }
      const isUser = row.kind === 'user'
      const member = group.members.find((m) => m.sessionId === row.from)
      const whoName = isUser ? '我' : memberName(group, row.from)
      const rowEl = doc.createElement('div')
      rowEl.className = 'g-msg-row' + (isUser ? ' me' : '') + (member?.kind === 'codex' ? ' ext' : '')
      if (!isUser) {
        const name = member?.name?.trim() || shortId(row.from)
        const initial = el('div', 'width:32px;height:32px;border-radius:10px;background:var(--g-bg-2s,#eef2f8);color:var(--g-text,#1b2333);display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;flex:0 0 auto;margin-top:1px;', name.slice(0, 1))
        const avatar =
          typeof member?.avatar === 'string' && member.avatar.startsWith('data:image/')
            ? el('div', 'width:32px;height:32px;border-radius:10px;background:var(--g-bg-2s,#eef2f8);background-image:url(' + JSON.stringify(member.avatar) + ');background-size:cover;background-position:center;flex:0 0 auto;margin-top:1px;')
            : initial
        avatar.className = 'g-avatar ' + avatarTone(member?.sessionId ?? row.from ?? '')
        rowEl.appendChild(avatar)
      }
      const main = doc.createElement('div')
      main.className = 'g-msg-main'
      const who = doc.createElement('div')
      who.className = 'g-msg-meta'
      const sender = el('span', 'font-size:11.5px;font-weight:600;' + nameColor(member), whoName)
      sender.className = 'g-msg-name'
      who.appendChild(sender)
      const tag = member === undefined || isUser ? undefined : roleTag(group, member)
      if (tag !== undefined) who.appendChild(tag)
      if (!isUser && member?.kind === 'codex') {
        const extTag = el('span', '', badgeOf(member))
        extTag.className = 'g-tag ext'
        who.appendChild(extTag)
      }
      for (const target of row.targets ?? []) {
        who.append(el('span', 'font-size:10.5px;color:var(--g-text-3,#8c97aa);', '→ @' + memberName(group, target)))
      }
      const timeText = fmtListTime(row.at)
      if (timeText !== '') who.append(el('span', 'font-size:10.5px;color:var(--g-text-3,#8c97aa);', timeText))
      const bubble = el('div', 'padding:8px 11px;border-radius:4px 12px 12px 12px;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;max-width:100%;box-sizing:border-box;' +
        (isUser ? 'background:var(--g-brand,#4d6bfe);color:var(--g-brand-contrast,#fff);border-radius:12px 4px 12px 12px;' : member?.kind === 'codex' ? 'background:var(--g-bubble-ext,#f6f0ff);border:1px solid var(--g-ext-line,rgba(106,69,201,.14));color:var(--g-text,#1b2333);' : 'background:var(--g-bubble-agent,#f1f4fb);color:var(--g-text,#1b2333);'))
      bubble.className = 'g-bubble'
      bubble.textContent = row.kind === 'agent' && typeof row.summary === 'string' && row.summary !== ''
        ? row.summary
        : row.text
      /*
       * 201 降噪（面板半）：群记录里**历史**的 Codex 命令/文件大字报默认折叠成首行。
       * 只折叠显示、不改记录：审计全文点「展开」原样看得到；新条目本来就只有一行。
       */
      const observed = row.kind === 'agent' && EXT_OBSERVE_HEAD.test(row.text ?? '')
      if (observed && (row.text ?? '').includes('\n') && !(typeof row.summary === 'string' && row.summary !== '')) {
        const firstLine = (row.text.split('\n', 1)[0] ?? '').trim()
        bubble.textContent = firstLine + ' …（已折叠）'
        const toggle = el('div', 'margin-top:4px;font-size:11.5px;color:var(--g-brand,#4d6bfe);cursor:pointer;', '展开历史观测')
        const fullText = el('div', 'display:none;margin-top:6px;padding-top:6px;border-top:1px dashed var(--g-line-2,#dbe3f0);color:var(--g-text-2,#5b677b);font-size:11px;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;', row.text)
        toggle.addEventListener('click', () => {
          const open = fullText.style.display !== 'none'
          fullText.style.display = open ? 'none' : 'block'
          toggle.textContent = open ? '展开历史观测' : '收起'
        })
        bubble.append(toggle, fullText)
      }
      if (row.kind === 'agent' && typeof row.summary === 'string' && row.summary !== '' && row.text !== row.summary) {
        const toggle = el('div', 'margin-top:4px;font-size:11.5px;color:var(--g-brand,#4d6bfe);cursor:pointer;', '展开全文')
        const fullText = el('div', 'display:none;margin-top:6px;padding-top:6px;border-top:1px dashed var(--g-line-2,#dbe3f0);color:var(--g-text-2,#5b677b);font-size:11.5px;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;', row.text)
        toggle.addEventListener('click', () => {
          const open = fullText.style.display !== 'none'
          fullText.style.display = open ? 'none' : 'block'
          toggle.textContent = open ? '展开全文' : '收起'
        })
        bubble.append(toggle, fullText)
      }
      main.append(who, bubble)
      rowEl.appendChild(main)
      msgs.appendChild(rowEl)
    }
    msgs.scrollTop = msgs.scrollHeight
  }

  const memberAvatarNode = (member: MemberView, cls: string): HTMLElement => {
    const name = member.name?.trim() || shortId(member.sessionId)
    const initial = doc.createElement('div')
    initial.className = 'g-avatar ' + cls
    initial.textContent = name.slice(0, 1)
    if (typeof member.avatar === 'string' && member.avatar.startsWith('data:image/')) {
      initial.style.backgroundImage = 'url(' + JSON.stringify(member.avatar) + ')'
      initial.style.backgroundSize = 'cover'
      initial.style.backgroundPosition = 'center'
      initial.textContent = ''
    }
    return initial
  }

  const renderMembers = (): void => {
    const group = current()
    mList.replaceChildren()
    if (group === undefined) return
    const query = rightQuery
    const matchMember = (member: MemberView): boolean => {
      if (query === '') return true
      const label = (member.name ?? '') + ' ' + (member.role ?? '') + ' ' + shortId(member.sessionId)
      return label.toLowerCase().indexOf(query) >= 0
    }
    const filtered = group.members.filter(matchMember)
    const sections: Array<{ title: string; members: MemberView[] }> = [
      { title: 'DSH 会话', members: filtered.filter((member) => member.kind !== 'codex') },
      { title: '外部 Agent', members: filtered.filter((member) => member.kind === 'codex') },
    ]
    if (filtered.length === 0) {
      mList.appendChild(el('div', 'padding:18px 8px;text-align:center;font-size:11.5px;color:var(--g-text-3,#8c97aa);', '没有匹配的成员'))
      return
    }
    for (const section of sections) {
      if (section.members.length === 0) continue
      mList.appendChild(el('div', 'margin:8px 4px 5px;color:var(--g-text-3,#8c97aa);font-size:10.5px;', section.title))
      for (const member of section.members) {
        const row = doc.createElement('div')
        row.className = 'g-member-row'
        row.setAttribute('data-role', 'group-member-row')
        row.setAttribute('data-member', member.sessionId)
        row.title = '点击打开成员卡片；右键：改名 / 身份备注 / 移出本群'
        const name = member.name?.trim() || shortId(member.sessionId)
        const avatar = memberAvatarNode(member, avatarTone(member.sessionId))
        const info = doc.createElement('div')
        info.className = 'g-member-info'
        /*
         * 200 拍板④：外部成员名字玫红（DSH 成员颜色不变）；头像入口对外部成员隐藏（右键菜单里不给）
         * 204：徽标追加投递健康度；205/206：徽标统一 ⚡外部 · <模型短名> · <sandbox 短名>（badgeOf）。
         */
        const codexBadge = member.kind === 'codex'
          ? badgeOf(member) +
            (member.codex?.effort !== undefined && member.codex.effort !== 'medium' ? ' · ' + member.codex.effort : '') +
            (member.deliverState === 'delivery-dead' ? ' ⛔投递停用' : member.deliverState === 'blocked-desktop' ? ' ⏳桌面占用' : '') +
            (member.paused === true ? ' ⏸防烧暂停' : '')
          : ''
        const nameText = (group.owner === member.sessionId ? '👑 ' : '') + name + codexBadge
        const nameRow = el('div', 'font-size:11.5px;font-weight:550;' + nameColor(member) + 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', nameText)
        nameRow.className = 'g-member-name'
        if (member.deliverState !== undefined) {
          row.title = (member.deliverState === 'delivery-dead' ? '投递已停用：' : '桌面占用，投递已停：') +
            (member.deliverReason ?? '原因未知') + (member.deliverCount !== undefined && member.deliverCount > 1 ? '（窗口内 ' + member.deliverCount + ' 次）' : '')
        }
        const extLabel = member.kind === 'codex' ? '外部 · ' + agentLabelOf(agentOfMember(member)) : ''
        const roleText = typeof member.role === 'string' && member.role.trim() !== ''
          ? member.role.trim()
          : (extLabel !== '' ? extLabel : '未设身份')
        const roleRow = el('div', 'font-size:10px;color:var(--g-text-3,#8c97aa);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', roleText)
        roleRow.className = 'g-member-role'
        info.append(nameRow, roleRow)
        row.append(avatar, info)
        row.addEventListener('click', () => { openMemberCard(member.sessionId) })
        row.addEventListener('contextmenu', (event) => {
          event.preventDefault()
          openCtx((event as { clientX?: number }).clientX ?? 0, (event as { clientY?: number }).clientY ?? 0, member.sessionId)
        })
        mList.appendChild(row)
      }
    }
  }


  const renderChips = (): void => {
    chips.replaceChildren()
    const group = current()
    if (group === undefined || targets.size === 0) {
      chips.style.display = 'none'
      return
    }
    chips.style.display = 'flex'
    for (const id of targets) {
      /*
       * 每个被 @ 的人一颗可撤销的胶囊（2026-11-25 用户：@ 错人现在取消不掉）。
       * 点 × 只从本轮 targets 里摘掉，不动群成员关系；摘空就回到提示态。
       */
      const chipMember = group.members.find((row) => row.sessionId === id)
      const chip = el('span', 'border:1px solid var(--g-brand,#4d6bfe);background:var(--g-brand-soft,rgba(77,107,254,.1));color:var(--g-brand,#4d6bfe);border-radius:999px;padding:1px 4px 1px 8px;font-size:11.5px;display:inline-flex;align-items:center;gap:4px;' + nameColor(chipMember), '@' + memberName(group, id))
      chip.className = 'g-chip'
      const off = doc.createElement('button')
      off.textContent = '×'
      off.title = '取消 @ ' + memberName(group, id)
      off.style.cssText =
        'border:0;background:rgba(29,78,216,.12);color:#1d4ed8;width:16px;height:16px;border-radius:50%;line-height:1;font-size:11px;cursor:pointer;padding:0;'
      off.addEventListener('click', () => {
        targets.delete(id)
        renderChips()
      })
      chip.appendChild(off)
      chips.appendChild(chip)
    }
  }

  let memberCardOpenId = ''
  const closeMemberCard = (): void => {
    memberCardOpenId = ''
    memberCard.style.display = 'none'
  }
  const openRoleEditorFor = (member: MemberView, prefix: string): void => {
    roleMode = 'role'
    roleTarget = member.sessionId
    roleTitle.textContent = prefix + ' · ' + (member.name ?? shortId(member.sessionId))
    roleInput.maxLength = 20
    roleInput.value = member.role ?? ''
    roleBox.style.display = 'block'
    roleInput.focus()
  }
  const renderMemberCard = (sessionId: string): void => {
    const group = current()
    const member = group?.members.find((row) => row.sessionId === sessionId)
    if (group === undefined || member === undefined) { closeMemberCard(); return }
    memberCardOpenId = sessionId
    memberCard.replaceChildren()
    const displayName = member.name?.trim() || shortId(member.sessionId)
    const kindLabel = member.kind === 'codex' ? '外部 Agent · ' + agentLabelOf(agentOfMember(member)) : 'DSH 会话'
    const head = doc.createElement('div')
    head.className = 'g-member-card-head'
    head.appendChild(memberAvatarNode(member, avatarTone(member.sessionId)))
    const headText = doc.createElement('div')
    headText.style.cssText = 'flex:1 1 auto;min-width:0;'
    const nameLine = doc.createElement('div')
    nameLine.className = 'g-member-card-name'
    const nameSpan = el('span', nameColor(member), displayName)
    nameLine.appendChild(nameSpan)
    if (group.owner === member.sessionId) {
      const ownerTag = el('span', '', '群主'); ownerTag.className = 'g-tag owner'; nameLine.appendChild(ownerTag)
    }
    if (member.kind === 'codex') {
      const extTag = el('span', '', badgeOf(member)); extTag.className = 'g-tag ext'; nameLine.appendChild(extTag)
    }
    const sub = el('div', 'margin-top:2px;color:var(--g-text-3,#8c97aa);font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', kindLabel + ' · ' + shortId(member.sessionId))
    sub.className = 'g-member-card-sub'
    headText.append(nameLine, sub)
    const closeCard = doc.createElement('button')
    closeCard.type = 'button'
    closeCard.className = 'g-icon-btn'
    closeCard.textContent = '×'
    closeCard.title = '关闭成员卡片'
    closeCard.addEventListener('click', () => { closeMemberCard() })
    head.append(headText, closeCard)
    memberCard.appendChild(head)

    const roleRow = doc.createElement('div')
    roleRow.className = 'g-member-card-row'
    const roleLabel = el('span', 'color:var(--g-text-3,#8c97aa);font-size:11.5px;min-width:64px;', '身份备注')
    const roleEdit = doc.createElement('input')
    roleEdit.className = 'g-field'
    roleEdit.style.cssText = 'flex:1 1 auto;max-width:none;height:28px;min-width:0;'
    roleEdit.maxLength = 20
    roleEdit.placeholder = '例如：前端主程 / 视觉设计'
    roleEdit.value = member.role ?? ''
    const roleSaveBtn = doc.createElement('button')
    roleSaveBtn.type = 'button'
    roleSaveBtn.className = 'g-mini-btn brand'
    roleSaveBtn.textContent = '保存'
    roleSaveBtn.addEventListener('click', () => {
      const next = roleEdit.value.trim()
      if (next === (member.role ?? '').trim()) { closeMemberCard(); return }
      void (async () => {
        const answer = await call(ROLE_ROUTE, { groupId: group.id, sessionId, role: next })
        hint.textContent = answer.ok === true ? '已保存身份备注' : '保存身份备注失败：' + String(answer.message ?? '未知原因')
        closeMemberCard()
        await refresh()
      })()
    })
    roleRow.append(roleLabel, roleEdit, roleSaveBtn)
    memberCard.appendChild(roleRow)

    const infoRows: Array<[string, string]> = [
      ['成员类型', kindLabel],
      ['当前状态', member.codex?.mode === 'queue' ? 'queue · 只递话' : member.kind === 'codex' ? 'live · 直播' : (group.owner === member.sessionId ? '群主' : '成员')],
    ]
    if (member.kind === 'codex') {
      const cfg = member.codex
      infoRows.push(['模型 / 档位', (cfg?.model ?? (agentOfMember(member) === 'codex' ? 'gpt-6.2-sol' : '缺省')) + (cfg?.effort !== undefined ? ' / ' + cfg.effort : '')])
      infoRows.push(['沙箱 / 审批', (cfg?.sandbox ?? 'danger-full-access') + ' / ' + (cfg?.approvalPolicy ?? 'never')])
      if ((cfg?.writableRoots ?? []).length > 0) infoRows.push(['额外可写根', (cfg?.writableRoots ?? []).join(', ')])
    }
    if (member.deliverState === 'delivery-dead') infoRows.push(['投递健康', '⛔ 已停用' + (member.deliverReason !== undefined ? '：' + member.deliverReason : '')])
    else if (member.deliverState === 'blocked-desktop') infoRows.push(['投递健康', '⏳ 桌面占用，已停重试' + (member.deliverReason !== undefined ? '：' + member.deliverReason : '')])
    else if (member.paused === true) infoRows.push(['投递健康', '⏸ 防烧闸暂停'])
    for (const [label, value] of infoRows) {
      const row = doc.createElement('div')
      row.className = 'g-member-card-row'
      row.append(el('span', 'color:var(--g-text-3,#8c97aa);font-size:11px;min-width:64px;', label), el('span', 'font-size:11.5px;flex:1 1 auto;text-align:right;word-break:break-word;', value))
      memberCard.appendChild(row)
    }

    const actions = doc.createElement('div')
    actions.className = 'g-member-card-actions'
    const mkAction = (label: string, run: () => void, cls = 'soft'): void => {
      const b = doc.createElement('button')
      b.type = 'button'
      b.className = 'g-btn ' + cls
      b.textContent = label
      b.addEventListener('click', run)
      actions.appendChild(b)
    }
    mkAction('@ 提及', () => {
      targets.add(sessionId)
      renderChips()
      closeMemberCard()
      input.focus()
    })
    if (member.kind === 'codex') {
      mkAction('改策略…', () => { closeMemberCard(); openCodexPolicy(member) })
      if (agentOfMember(member) === 'codex') {
        mkAction('看账', () => {
          closeMemberCard()
          void openCodexItems(member.codex?.threadId ?? '', displayName)
        })
      }
      if (member.codex?.mode === 'queue' && agentOfMember(member) === 'codex') {
        mkAction('叫停当前回合（不可用）', () => { hint.textContent = CODEX_QUEUE_LOCKED_TEXT }, 'ghost')
      } else {
        mkAction('中断当前回合', () => {
          closeMemberCard()
          const extAgent = agentOfMember(member)
          const extLabel = agentLabelOf(extAgent)
          void (async () => {
            const body = interruptBodyOf(group.id, sessionId)
            const answer = extAgent === 'codex'
              ? await call(CODEX_INTERRUPT_ROUTE, body)
              : await call(AGENT_INTERRUPT_ROUTE, body)
            hint.textContent = answer.ok === true ? '已叫停外部 ' + extLabel + ' 成员' : '叫停失败：' + String(answer.message ?? '未知原因')
            await refresh()
          })()
        }, 'danger')
      }
    } else {
      if (group.owner !== member.sessionId) {
        mkAction('设为群主', () => {
          closeMemberCard()
          void (async () => { await call(OWNER_ROUTE, { groupId: group.id, sessionId }); await refresh() })()
        })
      }
      mkAction('设置身份…', () => { closeMemberCard(); openRoleEditorFor(member, '设置身份') })
      mkAction('设置头像…', () => { closeMemberCard(); avatarTarget = sessionId; avatarPick.click() })
    }
    mkAction('更多操作…', () => {
      closeMemberCard()
      const rect = typeof panel.getBoundingClientRect === 'function' ? panel.getBoundingClientRect() : { left: 120, top: 80 }
      openCtx(rect.left + 60, rect.top + 70, sessionId)
    }, 'ghost')
    memberCard.append(actions)
    memberCard.style.display = 'block'
  }
  const openMemberCard = (sessionId: string): void => {
    if (memberCardOpenId === sessionId && memberCard.style.display === 'block') { closeMemberCard(); return }
    renderMemberCard(sessionId)
  }

  let memberPageSearchEl: HTMLInputElement | undefined
  const renderMembersPane = (): void => {
    const group = current()
    membersPane.replaceChildren()
    memberPageSearchEl = undefined
    if (group === undefined) return
    const titleRow = doc.createElement('div')
    titleRow.className = 'g-page-title-row'
    const titleText = doc.createElement('div')
    const pageTitleEl = el('div', '', '群成员'); pageTitleEl.className = 'g-page-title'
    const pageSubEl = el('div', '', 'DSH 会话与外部 Agent 统一管理；点击成员打开成员卡片，可改身份、@ 提及、改策略与看账。'); pageSubEl.className = 'g-page-sub'
    titleText.append(pageTitleEl, pageSubEl)
    const inviteBtn = doc.createElement('button')
    inviteBtn.type = 'button'
    inviteBtn.className = 'g-btn primary'
    inviteBtn.textContent = '＋ 加人'
    inviteBtn.addEventListener('click', () => { addMemberBtn.click() })
    titleRow.append(titleText, inviteBtn)
    membersPane.appendChild(titleRow)
    const searchWrap = doc.createElement('div')
    searchWrap.className = 'g-search'
    searchWrap.style.cssText = 'margin-bottom:12px;max-width:280px;'
    const searchIcon = doc.createElement('span')
    searchIcon.textContent = '⌕'
    const searchInput = doc.createElement('input')
    searchInput.type = 'text'
    searchInput.placeholder = '搜索成员昵称 / 角色 / 模型'
    searchInput.value = memberPageQuery
    searchInput.addEventListener('input', () => {
      memberPageQuery = String(searchInput.value ?? '').trim().toLowerCase()
      const pos = typeof searchInput.selectionStart === 'number' ? searchInput.selectionStart : memberPageQuery.length
      renderMembersPane()
      if (memberPageSearchEl !== undefined) {
        memberPageSearchEl.focus()
        try { memberPageSearchEl.setSelectionRange(pos, pos) } catch { /* ignore */ }
      }
    })
    memberPageSearchEl = searchInput
    searchWrap.append(searchIcon, searchInput)
    membersPane.appendChild(searchWrap)
    const filtered = group.members.filter((member) => {
      if (memberPageQuery === '') return true
      return ((member.name ?? '') + ' ' + (member.role ?? '') + ' ' + shortId(member.sessionId) + ' ' + (member.kind === 'codex' ? agentLabelOf(agentOfMember(member)) : 'dsh')).toLowerCase().indexOf(memberPageQuery) >= 0
    })
    const sections: Array<{ title: string; members: MemberView[] }> = [
      { title: 'DSH 会话', members: filtered.filter((m) => m.kind !== 'codex') },
      { title: '外部 Agent', members: filtered.filter((m) => m.kind === 'codex') },
    ]
    if (filtered.length === 0) {
      membersPane.appendChild(el('div', 'padding:18px 0;text-align:center;font-size:12px;color:var(--g-text-3,#8c97aa);', '没有匹配的成员。'))
      return
    }
    for (const section of sections) {
      if (section.members.length === 0) continue
      const title = el('div', 'margin:12px 2px 7px;font-size:11.5px;font-weight:650;color:var(--g-text-2,#5b677b);', section.title + ' ' + section.members.length)
      membersPane.appendChild(title)
      for (const member of section.members) {
        const row = doc.createElement('div')
        row.className = 'g-member-page-row'
        row.appendChild(memberAvatarNode(member, avatarTone(member.sessionId)))
        const info = doc.createElement('div')
        info.style.cssText = 'flex:1 1 auto;min-width:0;'
        const name = member.name?.trim() || shortId(member.sessionId)
        const codexBadge = member.kind === 'codex' ? badgeOf(member) : ''
        const nameRow = el('div', 'font-size:12.5px;font-weight:600;' + nameColor(member) + 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;', (group.owner === member.sessionId ? '👑 ' : '') + name + codexBadge)
        const sub = el('div', 'margin-top:2px;font-size:11px;color:var(--g-text-3,#8c97aa);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;',
          (member.role?.trim() || (member.kind === 'codex' ? '外部 · ' + agentLabelOf(agentOfMember(member)) : '未设身份')) + (member.kind === 'codex' && member.codex?.model !== undefined ? ' · ' + member.codex.model + (member.codex.effort !== undefined ? ' / ' + member.codex.effort : '') : ''))
        info.append(nameRow, sub)
        row.appendChild(info)
        const acts = doc.createElement('div')
        acts.style.cssText = 'display:flex;gap:5px;flex:0 0 auto;'
        const mkMini = (label: string, run: () => void, cls = ''): void => {
          const b = doc.createElement('button')
          b.type = 'button'
          b.className = 'g-mini-btn' + (cls !== '' ? ' ' + cls : '')
          b.textContent = label
          b.addEventListener('click', run)
          acts.appendChild(b)
        }
        mkMini('查看', () => { renderMemberCard(member.sessionId) }, 'brand')
        if (member.kind === 'codex') {
          mkMini('策略', () => { openCodexPolicy(member) })
          if (agentOfMember(member) === 'codex') mkMini('看账', () => { void openCodexItems(member.codex?.threadId ?? '', name) })
        }
        row.appendChild(acts)
        membersPane.appendChild(row)
      }
    }
  }

  let settingsNameEl: HTMLInputElement | undefined
  const renderSettingsPane = (): void => {
    const group = current()
    settingsPane.replaceChildren()
    settingsNameEl = undefined
    if (group === undefined) return
    const titleRow = doc.createElement('div')
    titleRow.className = 'g-page-title-row'
    const titleText = doc.createElement('div')
    const title = el('div', '', '群设置'); title.className = 'g-page-title'
    const sub = el('div', 'margin-top:2px;color:var(--g-text-3,#8c97aa);font-size:11px;line-height:1.5;', '低频配置与危险操作集中在这里，避免在聊天主界面误触。')
    titleText.append(title, sub)
    titleRow.appendChild(titleText)
    settingsPane.appendChild(titleRow)

    const profileCard = doc.createElement('div')
    profileCard.className = 'g-card'
    profileCard.appendChild(el('div', '', '群资料'))
    profileCard.firstElementChild?.setAttribute?.('class', 'g-card-title')
    const nameRow = doc.createElement('div')
    nameRow.className = 'g-settings-row'
    const nameText = doc.createElement('div')
    const nameLabel = el('div', '', '群名称'); nameLabel.className = 'g-settings-label'
    const nameDesc = el('div', '', '显示在左侧会话列表、标题栏与群消息头部。'); nameDesc.className = 'g-settings-desc'
    nameText.append(nameLabel, nameDesc)
    const nameEditWrap = doc.createElement('div')
    nameEditWrap.style.cssText = 'display:flex;align-items:center;gap:6px;'
    const nameInput = doc.createElement('input')
    nameInput.className = 'g-field'
    nameInput.style.cssText = 'width:200px;max-width:46%;height:30px;'
    nameInput.maxLength = 40
    nameInput.value = group.name
    settingsNameEl = nameInput
    const saveNameBtn = doc.createElement('button')
    saveNameBtn.type = 'button'
    saveNameBtn.className = 'g-mini-btn brand'
    saveNameBtn.textContent = '保存'
    saveNameBtn.addEventListener('click', () => {
      const next = nameInput.value.trim()
      if (next === '' || next === group.name) { if (next === '') hint.textContent = '群名称不能为空'; return }
      void (async () => {
        const answer = await call(RENAME_ROUTE, { groupId: group.id, name: next })
        hint.textContent = answer.ok === true ? '群名称已更新' : '改名失败：' + String(answer.message ?? '未知原因')
        await refresh()
      })()
    })
    nameEditWrap.append(nameInput, saveNameBtn)
    nameRow.append(nameText, nameEditWrap)
    profileCard.appendChild(nameRow)

    const avatarRow = doc.createElement('div')
    avatarRow.className = 'g-settings-row'
    const avatarText = doc.createElement('div')
    const avatarLabel = el('div', '', '群头像与成员头像'); avatarLabel.className = 'g-settings-label'
    const avatarDesc = el('div', '', '群头像按群名首字生成；更换头像由群主用即梦生成候选并下载，全员选择（允许重复）后设置，不消耗小云雀额度。'); avatarDesc.className = 'g-settings-desc'
    avatarText.append(avatarLabel, avatarDesc)
    const avatarRight = doc.createElement('div')
    avatarRight.style.cssText = 'display:flex;align-items:center;gap:7px;'
    const groupAvatar = el('span', 'width:32px;height:32px;border-radius:9px;background:var(--g-brand-soft,rgba(77,107,254,.1));color:var(--g-brand,#4d6bfe);display:inline-flex;align-items:center;justify-content:center;font-weight:700;', group.name.trim().slice(0, 1) || '群')
    avatarRight.append(groupAvatar)
    avatarRow.append(avatarText, avatarRight)
    profileCard.appendChild(avatarRow)

    const ownerRow = doc.createElement('div')
    ownerRow.className = 'g-settings-row'
    const ownerLeft = doc.createElement('div')
    const ownerLabel = el('div', '', '群主'); ownerLabel.className = 'g-settings-label'
    const ownerDesc = el('div', '', '群主可以把其他成员设为新群主（转移后原群主变为普通成员）。'); ownerDesc.className = 'g-settings-desc'
    ownerLeft.append(ownerLabel, ownerDesc)
    ownerRow.append(ownerLeft, el('div', 'display:flex;align-items:center;gap:6px;font-size:12px;', (group.ownerName ?? '未设')))
    profileCard.appendChild(ownerRow)

    const idRow = doc.createElement('div')
    idRow.className = 'g-settings-row'
    const idLeft = doc.createElement('div')
    const idLabel = el('div', '', '群 ID'); idLabel.className = 'g-settings-label'
    const idDesc = el('div', '', '排查日志与外部成员配置时使用。'); idDesc.className = 'g-settings-desc'
    idLeft.append(idLabel, idDesc)
    idRow.append(idLeft, el('span', 'font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11px;color:var(--g-text-2,#5b677b);', group.id))
    profileCard.appendChild(idRow)
    settingsPane.appendChild(profileCard)

    const observeCard = doc.createElement('div')
    observeCard.className = 'g-card'
    const observeTitle = el('div', '', '外部 Agent 默认观测档位'); observeTitle.className = 'g-card-title'
    observeCard.appendChild(observeTitle)
    const observeRow = doc.createElement('div')
    observeRow.className = 'g-settings-row'
    const observeLeft = doc.createElement('div')
    const observeLabel = el('div', '', '群记录降噪'); observeLabel.className = 'g-settings-label'
    const observeDesc = el('div', '', 'turn：只留发言与回合摘要（推荐）；item：旧版全量命令逐条进群记录。'); observeDesc.className = 'g-settings-desc'
    observeLeft.append(observeLabel, observeDesc)
    const level = group.codexObserve === 'item' ? 'item' : 'turn'
    const observeBtns = doc.createElement('div')
    observeBtns.style.cssText = 'display:flex;gap:6px;'
    for (const choice of ['turn', 'item'] as const) {
      const b = doc.createElement('button')
      b.type = 'button'
      b.className = 'g-mini-btn' + (level === choice ? ' brand' : '')
      b.textContent = choice === 'turn' ? 'turn（降噪）' : 'item（全量）'
      b.addEventListener('click', () => {
        if (choice === level) return
        void (async () => {
          const answer = await call(CODEX_OBSERVE_ROUTE, { groupId: group.id, level: choice })
          hint.textContent = answer.ok === true
            ? '观测档位已切到 ' + choice + (choice === 'item' ? '（命令会逐条进群）' : '（正常命令不再进群）')
            : '切观测档位失败：' + String(answer.message ?? '未知原因')
          await refresh()
        })()
      })
      observeBtns.appendChild(b)
    }
    observeRow.append(observeLeft, observeBtns)
    observeCard.appendChild(observeRow)
    settingsPane.appendChild(observeCard)

    const dangerCard = doc.createElement('div')
    dangerCard.className = 'g-card'
    dangerCard.style.borderColor = 'rgba(220,76,90,.28)'
    dangerCard.style.background = 'rgba(220,76,90,.045)'
    const dangerTitle = el('div', '', '危险操作'); dangerTitle.className = 'g-card-title'; dangerTitle.style.color = 'var(--g-danger,#dc4c5a)'
    dangerCard.appendChild(dangerTitle)
    const dangerRow = doc.createElement('div')
    dangerRow.className = 'g-settings-row'
    dangerRow.style.borderBottom = '0'
    dangerRow.style.paddingBottom = '0'
    const dangerLeft = doc.createElement('div')
    const dangerLabel = el('div', '', '解散本群'); dangerLabel.className = 'g-settings-label'
    const dangerDesc = el('div', '', '解散后所有成员收到通知，聊天记录与成员关系无法恢复。'); dangerDesc.className = 'g-settings-desc'
    dangerLeft.append(dangerLabel, dangerDesc)
    dissolveBtn.className = 'g-btn danger'
    dangerRow.append(dangerLeft, dissolveBtn)
    dangerCard.appendChild(dangerRow)
    settingsPane.appendChild(dangerCard)
  }

  const render = (): void => {
    renderGroups()
    renderHead()
    renderMsgs()
    renderMembers()
    renderChips()
    renderMembersPane()
    renderSettingsPane()
    hint.style.display = hint.textContent === HINT || hint.textContent === '' ? 'none' : 'block'
    if (memberCardOpenId !== '' && memberCard.style.display === 'block') {
      const stillThere = current()?.members.some((row) => row.sessionId === memberCardOpenId) === true
      if (stillThere) renderMemberCard(memberCardOpenId)
      else closeMemberCard()
    }
  }

  /* ── 数据 ─────────────────────────────────────────────── */
  const loadMessages = async (): Promise<void> => {
    if (currentId === '') return
    const answer = await call(MESSAGES_ROUTE + '?groupId=' + encodeURIComponent(currentId) + '&limit=60')
    const group = current()
    if (group === undefined) return
    ;(group as unknown as { entries?: EntryView[] }).entries = Array.isArray(answer.messages)
      ? (answer.messages as EntryView[])
      : []
  }

  const refresh = async (): Promise<void> => {
    const listed = await call(LIST_ROUTE)
    groups = Array.isArray(listed.groups) ? (listed.groups as GroupView[]) : []
    if (currentId === '' && groups.length > 0) currentId = groups[0]!.id
    if (currentId !== '' && !groups.some((group) => group.id === currentId)) currentId = groups[0]?.id ?? ''
    await loadMessages()
    render()
  }

  const schedule = (): void => {
    if (!opened) return
    if (pollTimer !== undefined) clearTimeout(pollTimer)
    pollTimer = setTimeout(() => {
      pollTimer = undefined
      void refresh().finally(schedule)
    }, POLL_MS)
  }

  /*
   * queue 事后看账（2026-12-08 拍板 4/6）：thread/items/list 倒序最近 20 条，弹只读列表。
   * 桌面持锁线程没有直播/通知流，账目只能事后拉——这里是面板侧的看账口（工具侧 group_codex_items）。
   */
  const openCodexItems = async (threadId: string, who: string): Promise<void> => {
    if (threadId === '') { hint.textContent = '这个成员没有线程 id，看不了账'; return }
    hint.textContent = '拉取 Codex 账目…'
    const answer = await call(CODEX_ITEMS_ROUTE, { threadId, limit: 20 })
    if (answer.ok !== true) { hint.textContent = '看账失败：' + String(answer.message ?? '未知原因'); return }
    const items = Array.isArray(answer.items) ? (answer.items as Array<{ item?: Record<string, unknown>; turnId?: string }>) : []
    const box = el('div', 'position:fixed;inset:0;background:rgba(13,30,66,.35);display:flex;align-items:center;justify-content:center;z-index:10000;')
    const card = el('div', 'background:#fff;border-radius:12px;max-width:640px;width:92%;max-height:80vh;display:flex;flex-direction:column;padding:14px 16px;gap:8px;')
    const title = el('div', 'font-size:13px;font-weight:600;color:#1d3f8f;', 'Codex 账目 · ' + who + '（最近 ' + items.length + ' 条，倒序）')
    const list = el('div', 'overflow:auto;display:flex;flex-direction:column;gap:6px;font-size:12px;color:#223354;')
    for (const entry of items) {
      const item = entry.item ?? {}
      const type = String(item.type ?? 'unknown')
      const body = type === 'agentMessage' ? String(item.text ?? '')
        : type === 'commandExecution' ? String(item.command ?? '') + ' → ' + String(item.status ?? '') + '（退出码 ' + String(item.exitCode ?? '—') + '）'
        : type === 'fileChange' ? '文件变更 ' + JSON.stringify(item.changes ?? []).slice(0, 400)
        : JSON.stringify(item).slice(0, 300)
      list.appendChild(el('div', 'border:1px solid #e3ecfa;border-radius:8px;padding:6px 8px;white-space:pre-wrap;word-break:break-all;', '【' + type + '】' + body.slice(0, 2000)))
    }
    if (items.length === 0) list.appendChild(el('div', 'color:#9aa7bd;', '（没有 item 记录）'))
    const close = el('button', 'align-self:flex-end;border:0;background:#1d3f8f;color:#fff;border-radius:8px;padding:6px 14px;cursor:pointer;font:inherit;', '关闭')
    close.addEventListener('click', () => box.remove())
    box.addEventListener('click', (ev) => { if (ev.target === box) box.remove() })
    card.append(title, list, close)
    box.appendChild(card)
    doc.body.appendChild(box)
    hint.textContent = '账目已拉取（' + items.length + ' 条）'
  }

  /* ── 右键菜单 ─────────────────────────────────────────── */
  const hideCtx = (): void => {
    ctxMenu.style.display = 'none'
    ctxMenu.replaceChildren()
  }
  const openCtx = (x: number, y: number, sessionId: string): void => {
    const group = current()
    if (group === undefined) return
    hideCtx()
    const mk = (label: string, run: () => void, danger = false): void => {
      const button = el('button', 'display:block;width:100%;text-align:left;border:0;background:#fff;padding:6px 10px;cursor:pointer;font-size:12.5px;border-radius:6px;color:' + (danger ? '#b42318' : '#1d3f8f') + ';', label)
      button.addEventListener('click', () => {
        hideCtx()
        run()
      })
      ctxMenu.appendChild(button)
    }
    const memberView = group.members.find((row) => row.sessionId === sessionId)
    /** 身份备注小窗（200 拍板③：外部成员这一项叫「改身份备注」，只动 role 不动名字）。 */
    const openRole = (prefix: string): void => {
      roleMode = 'role'
      roleTarget = sessionId
      roleTitle.textContent = prefix + ' · ' + (memberView?.name ?? shortId(sessionId))
      roleInput.maxLength = 20
      roleInput.value = memberView?.role ?? ''
      roleBox.style.display = 'block'
      roleInput.focus()
    }
    const codexMemberView = memberView?.kind === 'codex' ? memberView : undefined
    const extAgent = codexMemberView === undefined ? undefined : agentOfMember(codexMemberView)
    if (codexMemberView !== undefined && extAgent !== undefined) {
      /*
       * 外部成员右键（2026-12-08，200 拍板③ / 2026-12-10 206）：三 agent 都有「改策略 + 叫停」；
       * 改名 / 看账 / 观测档位是 **Codex 专属**（那些走 thread/* 接口）。
       * **头像入口对外部成员隐藏**（设置/清除头像、任命群主都是 DSH 专属）。
       */
      if (extAgent === 'codex') mk('改名（同步 Codex 线程名）…', () => { openCodexRename(codexMemberView) })
      mk('改策略（模型/沙箱/可写根）…', () => { openCodexPolicy(codexMemberView) })
      mk('改身份备注…', () => openRole('改身份备注'))
    } else {
      mk('任命为群主', () => {
        void (async () => {
          await call(OWNER_ROUTE, { groupId: group.id, sessionId })
          await refresh()
        })()
      })
      mk('设置身份…', () => { openRole('设置身份') })
      mk('设置头像…', () => {
        avatarTarget = sessionId
        avatarPick.click()
      })
      mk('清除头像', () => {
        void (async () => {
          await call(AVATAR_ROUTE, { groupId: group.id, sessionId, avatar: '' })
          await refresh()
        })()
      })
    }
    // 外部成员：叫停当前回合（修正③：无二次确认，手机远程够得到）；queue 置灰只对 codex
    if (codexMemberView !== undefined && extAgent !== undefined) {
      if (extAgent === 'codex' && codexMemberView.codex?.mode === 'queue') {
        // queue 只递话（拍板 4）：叫停/直播置灰＋标原因——桌面持有线程，外部不可控
        const disabled = el('button', 'display:block;width:100%;text-align:left;border:0;background:#f3f6fc;padding:6px 10px;font-size:12.5px;border-radius:6px;color:#9aa7bd;cursor:not-allowed;', '叫停当前回合（Codex·不可用）')
        disabled.title = CODEX_QUEUE_LOCKED_TEXT
        disabled.addEventListener('click', () => { hint.textContent = CODEX_QUEUE_LOCKED_TEXT })
        ctxMenu.appendChild(disabled)
        ctxMenu.appendChild(el('div', 'padding:2px 10px 6px;font-size:11px;color:#9aa7bd;line-height:1.5;', CODEX_QUEUE_LOCKED_TEXT + '——直播/审批桥同样不可用'))
      } else {
        const extLabel = agentLabelOf(extAgent)
        mk(extAgent === 'codex' ? '叫停当前回合（Codex）' : '叫停当前回合（' + extLabel + '）', () => {
          void (async () => {
            const body = interruptBodyOf(group.id, sessionId)
            const answer = extAgent === 'codex'
              ? await call(CODEX_INTERRUPT_ROUTE, body)
              : await call(AGENT_INTERRUPT_ROUTE, body)
            hint.textContent = answer.ok === true ? '已叫停外部 ' + extLabel + ' 成员' : '叫停失败：' + String(answer.message ?? '未知原因')
            await refresh()
          })()
        }, true)
      }
      // 看账 / 观测档位走 thread/* 接口：只有 Codex 有（minimax/qoder 无 queue、无 items）
      if (extAgent === 'codex') {
        mk('看账（最近 items）', () => {
          void openCodexItems(codexMemberView.codex?.threadId ?? '', codexMemberView.name ?? shortId(sessionId))
        })
        /*
         * 观测档位（201 降噪）：面板也要能切回去——用户在手机上翻群记录，够不到 agent 工具。
         * 显示的是**当前**档位（缺省 turn）；点一下切到另一档，切完刷新。
         */
        const currentLevel = group.codexObserve === 'item' ? 'item' : 'turn'
        mk('命令进群：' + (currentLevel === 'turn' ? '关（turn·降噪）…' : '开（item·旧全量）…'), () => {
          void (async () => {
            const next = currentLevel === 'turn' ? 'item' : 'turn'
            const answer = await call(CODEX_OBSERVE_ROUTE, { groupId: group.id, level: next })
            hint.textContent = answer.ok === true
              ? '观测档位已切到 ' + next + (next === 'item' ? '（命令会逐条进群）' : '（正常命令不再进群）')
              : '切观测档位失败：' + String(answer.message ?? '未知原因')
            await refresh()
          })()
        })
      }
    }
    mk('移出本群', () => {
      void (async () => {
        /*
         * 200 拍板③：移出群＝**只删群成员关系**——codex 线程保留（不归档不删除）。
         * 后端 remove 对 kind=codex 成员跳过「本群不再可用」投递、写清「线程保留」的 system 记录。
         */
        await call(REMOVE_ROUTE, { groupId: group.id, sessionId })
        hint.textContent = codexMemberView === undefined
          ? '已移出本群'
          : extAgent === 'codex'
            ? '已移出本群（Codex 线程保留，未归档未删除）'
            : '已移出本群（' + agentLabelOf(extAgent ?? 'codex') + ' 会话保留，未归档未删除）'
        await refresh()
      })()
    }, true)
    ctxMenu.style.left = x + 'px'
    ctxMenu.style.top = y + 'px'
    ctxMenu.style.display = 'block'
  }
  doc.addEventListener('click', hideCtx)
  doc.addEventListener('click', (event) => {
    if (headMenu.style.display !== 'block') return
    const target = event.target as (HTMLElement & { closest?: (selector: string) => unknown }) | null
    if (target !== null && typeof target.closest === 'function' && (target.closest('[data-role="group-more"]') !== null || target.closest('.g-menu') !== null)) return
    headMenu.style.display = 'none'
  })

  /*
   * 群公告（2026-11-26 用户口径，对标 QQ）：横幅本身就是入口——点横幅 / 「编辑」/ 标题旁 📢
   * 都就地展开编辑区（不是弹窗）；回车**不提交**（多行公告要换行），Ctrl+Enter 或点「保存」才提交。
   * 保存失败时把后端原话显示在编辑区里，不静默。
   */
  const openAnnouncement = (): void => {
    const group = current()
    if (group === undefined) return
    activeTab = 'announcement'
    render()
    annoInput.value = group.announcement ?? ''
    annoCount.textContent = annoInput.value.length + ' / 500'
    annoEditor.style.display = 'block'
    annoInput.focus()
  }
  const closeAnnouncement = (): void => {
    annoEditor.style.display = 'none'
  }
  const submitAnnouncement = (): void => {
    const group = current()
    if (group === undefined) {
      closeAnnouncement()
      return
    }
    void (async () => {
      const answer = await call(ANNOUNCEMENT_ROUTE, { groupId: group.id, text: annoInput.value.trim() })
      if (answer.ok === true) {
        closeAnnouncement()
        hint.textContent =
          String(answer.announcement ?? '') === '' ? '公告已清除' : '公告已保存，之后每条群消息都会带上它'
        await refresh()
        return
      }
      // 失败（不是群主 / 群已解散 / 目录不可写…）：把后端原话留在编辑区，别让用户以为存上了
      annoCount.textContent = '保存失败：' + String(answer.message ?? '未知原因')
      hint.textContent = '公告没保存上：' + String(answer.message ?? '未知原因')
    })()
  }
  annoBanner.addEventListener('click', () => openAnnouncement())
  annoEdit.addEventListener('click', (event) => {
    ;(event as { stopPropagation?: () => void }).stopPropagation?.()
    openAnnouncement()
  })
  annoBtn.addEventListener('click', () => openAnnouncement())
  annoInput.addEventListener('input', () => {
    annoCount.textContent = annoInput.value.length + ' / 500'
  })
  annoInput.addEventListener('keydown', (event) => {
    const key = (event as { key?: string }).key
    const withModifier =
      (event as { ctrlKey?: boolean }).ctrlKey === true || (event as { metaKey?: boolean }).metaKey === true
    const composing = (event as { isComposing?: boolean }).isComposing === true || (event as { keyCode?: number }).keyCode === 229
    // 单独回车 = 换行（不提交）；Ctrl/⌘+Enter = 保存
    if (key === 'Enter' && withModifier && !composing) {
      ;(event as { preventDefault?: () => void }).preventDefault?.()
      submitAnnouncement()
    }
  })
  annoCancel.addEventListener('click', () => closeAnnouncement())
  annoSave.addEventListener('click', () => submitAnnouncement())

  roleCancel.addEventListener('click', () => { roleBox.style.display = 'none' })
  roleSave.addEventListener('click', () => {
    const group = current()
    const value = roleInput.value.trim()
    if (group === undefined || roleTarget === '') {
      roleBox.style.display = 'none'
      return
    }
    void (async () => {
      const answer = roleMode === 'rename'
        ? await call(CODEX_RENAME_ROUTE, { groupId: group.id, memberId: roleTarget, name: value })
        : await call(ROLE_ROUTE, { groupId: group.id, sessionId: roleTarget, role: value })
      if (answer.ok !== true) {
        hint.textContent = (roleMode === 'rename' ? '改名失败：' : '身份没设上：') + String(answer.message ?? '未知原因')
        return
      }
      roleBox.style.display = 'none'
      if (roleMode === 'rename') hint.textContent = '已改名（Codex 线程名与群里显示名同步）'
      await refresh()
    })()
  })

  /* ── @ 候选 ───────────────────────────────────────────── */
  const hideAt = (): void => {
    atMenu.style.display = 'none'
    atMenu.replaceChildren()
  }
  const showAt = (): void => {
    const group = current()
    if (group === undefined) return
    atMenu.replaceChildren()
    const caret = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length
    const before = input.value.slice(0, caret)
    const hit = /@([^@\s]*)$/.exec(before)
    const query = (hit === null || hit[1] === undefined ? '' : hit[1]).toLowerCase()
    const rows: Array<{ label: string; ids: string[]; color?: string }> = []
    if (query === '' || '全体'.indexOf(query) >= 0) {
      rows.push({ label: '全体（' + group.members.length + ' 人）', ids: group.members.map((member) => member.sessionId) })
    }
    for (const member of group.members) {
      const name = member.name?.trim() || shortId(member.sessionId)
      const label = name + (member.role === undefined || member.role === '' ? '' : '（' + member.role + '）')
      if (query !== '' && label.toLowerCase().indexOf(query) < 0 && name.toLowerCase().indexOf(query) < 0) continue
      rows.push({
        label,
        ids: [member.sessionId],
        // 200 拍板④：@ 候选里外部成员的名字同样玫红（DSH 成员不动）
        ...(member.kind === 'codex' ? { color: 'color:' + CODEX_NAME_COLOR + ';' } : {}),
      })
    }
    if (rows.length === 0) {
      atMenu.appendChild(el('div', 'padding:9px 10px;font-size:12px;color:var(--g-text-3,#8c97aa);', '没有匹配的成员'))
    }
    for (const row of rows) {
      const item = el('button', 'display:block;width:100%;text-align:left;border:0;background:transparent;padding:6px 10px;cursor:pointer;font-size:12.5px;' + (row.color ?? 'color:var(--g-text,#1b2333);'), row.label)
      ;(item as unknown as { type?: string }).type = 'button'
      item.setAttribute('data-role', 'group-at-candidate')
      let picked = false
      const pick = (): void => {
        if (picked) return
        picked = true
        for (const id of row.ids) targets.add(id)
        /*
         * ② 只删掉光标前那段「@query」，**光标后面的内容原样保留**（2026-11-25 用户报：选人会把已打的字吃掉）。
         */
        const pos = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length
        const head = input.value.slice(0, pos)
        const tail = input.value.slice(pos)
        const cleaned = head.replace(/@[^@]*$/, '')
        input.value = cleaned + tail
        try {
          input.setSelectionRange(cleaned.length, cleaned.length)
        } catch {
          /* 假 DOM 没有 setSelectionRange 就算了 */
        }
        renderChips()
        hideAt()
        input.focus()
      }
      item.addEventListener('mousedown', (event) => {
        ;(event as { preventDefault?: () => void }).preventDefault?.()
        pick()
      })
      item.addEventListener('click', () => pick())
      atMenu.appendChild(item)
    }
    atMenu.style.display = 'block'
  }

  input.addEventListener('input', () => {
    if (/@[^@]*$/.test(input.value)) showAt()
    else hideAt()
  })
  input.addEventListener('blur', () => setTimeout(hideAt, 150))

  sendBtn.addEventListener('click', () => {
    const group = current()
    const text = input.value.trim()
    // 2026-11-25：只发图（不写文字）也要能发——以前 text 为空直接 return，表现就是「点发送没反应」
    if (group === undefined || (text === '' && pendingImages.length === 0)) return
    sendBtn.disabled = true
    void (async () => {
      const images = [...pendingImages]
      const answer = await call(POST_ROUTE, {
        groupId: group.id,
        text,
        targets: [...targets],
        ...(images.length > 0 ? { images } : {}),
      })
      input.value = ''
      targets = new Set()
      if (images.length > 0) {
        pendingImages.length = 0
        renderImages()
      }
      hint.textContent = answer.ok === true ? HINT : '发送有问题：' + String(answer.message ?? '未知原因')
      hint.style.display = answer.ok === true ? 'none' : 'block'
      if (answer.ok === true) markSeen(group.id)
      await refresh()
      sendBtn.disabled = false
    })()
  })

  /* ── 二级视图：创建群 / 加人 ─────────────────────────── */
  const loadSessions = async (): Promise<void> => {
    const answer = await call(SESSIONS_ROUTE)
    if (Array.isArray(answer.sessions)) sessions = answer.sessions as SessionView[]
  }

  const sessionLabel = (session: SessionView): string => {
    const title = session.title?.trim()
    return title === undefined || title === '' ? '未命名会话（' + shortId(session.id) + '）' : title + '（' + shortId(session.id) + '）'
  }

  const renderPicks = (candidates: SessionView[]): void => {
    pickBox.replaceChildren()
    if (candidates.length === 0) {
      pickBox.appendChild(el('div', 'padding:8px;font-size:12px;color:#93a9cf;', '没有可选的会话。'))
    }
    for (const session of candidates) {
      const index = pickOrder.indexOf(session.id)
      const row = el('div', 'display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:7px;cursor:pointer;font-size:12.5px;' +
        (index >= 0 ? 'background:#eef4ff;' : ''))
      const box = el('span', 'width:13px;height:13px;border:1px solid #9bb6e6;border-radius:3px;display:inline-flex;align-items:center;justify-content:center;font-size:10px;color:#1d4ed8;',
        index >= 0 ? '✓' : '')
      row.append(box)
      if (overlayMode === 'create' && index >= 0) {
        row.append(el('span', 'font-size:11px;color:#93a9cf;width:26px;', '#' + (index + 1)))
      }
      row.append(el('span', 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', sessionLabel(session)))
      if (overlayMode === 'create' && index === 0) {
        row.append(el('span', 'font-size:11px;color:#e2a33a;', '（第一个勾选 → 群主）'))
      }
      row.addEventListener('click', (event) => {
        event.preventDefault()
        const at = pickOrder.indexOf(session.id)
        if (at >= 0) pickOrder.splice(at, 1)
        else pickOrder.push(session.id)
        renderPicks(candidates)
      })
      pickBox.appendChild(row)
    }
    ovCount.textContent = '已选 ' + pickOrder.length + ' 个'
  }

  const openOverlay = (mode: 'create' | 'invite'): void => {
    overlayMode = mode
    pickOrder = []
    nameInput.value = ''
    nameInput.style.display = mode === 'create' ? 'block' : 'none'
    // 加人分区（200 拍板②）：invite 时左栏常驻（两个分区按钮 + codex 表单），create 时只留群名
    ovLeft.style.display = 'flex'
    sectionBar.style.display = mode === 'invite' ? 'flex' : 'none'
    ovSection = 'dsh'
    codexMode = 'new'
    codexLabel.value = ''
    codexCwd.value = ''
    codexModel.value = ''
    codexEffort.value = ''
    codexSandbox.value = ''
    codexRoots.value = ''
    codexQueueCheck.checked = false
    codexForm.style.display = 'none'
    agentForm.style.display = 'none'
    agentCwd.value = ''
    agentName.value = ''
    agentRoots.value = ''
    agentSandbox.value = ''
    agentQueueCheck.checked = false
    agentThread.replaceChildren()
    // 清单还没回来之前按回落态画（旧单页 Codex）；答案到了 renderSectionBar 换四个 tab
    agentsMode = 'pending'
    pickBox.style.display = 'block'
    renderSectionBar()
    syncCodexForm()
    ovTitle.textContent = mode === 'create' ? '创建群' : '把会话拉进群'
    ovOk.textContent = mode === 'create' ? '创建群' : '加入本群'
    ovTip.textContent = mode === 'create'
      ? '默认把你算进群；第一个勾选的会话当群主（负责分工）。'
      : '左栏分页：DSH 会话（普通群成员）/ 外部成员五 tab（Codex · MiniMax · Qoder · CodeBuddy · Grok，没检测到的 tab 跳过、未登录的标「需登录」）。切换分页不丢已填内容；旧后端没有成员清单时自动回落单页 Codex。'
    overlay.style.display = 'flex'
    void (async () => {
      await loadAgents()
      renderSectionBar()
    })()
    void (async () => {
      await loadSessions()
      const group = current()
      /*
       * 200 拍板⑤：已归档会话不进选择器（服务端 /groups/sessions 已滤一遍，这里再滤一遍双保险）。
       * 归档口径见 routes.visibleSessions：真正真源是宿主 summary.state==='archived'。
       */
      const alive = sessions.filter((session) => session.archived !== true && session.state !== 'archived')
      const candidates = mode === 'invite'
        ? alive.filter((session) => group?.members.every((member) => member.sessionId !== session.id))
        : alive
      renderPicks(candidates)
    })()
  }

  /**
   * 「接已有线程」的下拉：只列**非归档**线程（200 拍板⑤）。
   * 服务端 thread/list 已按 archived:false 拉 + 按行滤了一遍；这里客户端再滤一次（双保险），
   * 因为面板可能是旧 client + 新后端的混搭。
   */
  const loadCodexThreads = async (): Promise<void> => {
    const result = await fillThreadSelect(codexThread, '选一个已有线程')
    if (result.ok !== true && result.count === 0) {
      codexTip.textContent = 'Codex 线程列表拉不到：' + result.message + '（仍可新建线程）'
    }
    syncCodexQueueState()
  }
  /**
   * 模型下拉（205）：model/list 只拉一次（成功才标记，失败下次切分区再试）。
   * 拉不到就只留「默认」项——邀请仍然能走（后端缺省 gpt-6.2-sol），不拿网络抖动挡人。
   */
  let codexModelsLoaded = false
  const loadCodexModels = async (): Promise<void> => {
    if (codexModelsLoaded) return
    const answer = await call(CODEX_MODELS_ROUTE)
    const rows = Array.isArray(answer.models) ? (answer.models as Array<{ id?: string; model?: string; displayName?: string }>) : []
    if (answer.ok !== true) return
    codexModelsLoaded = true
    for (const row of rows) {
      const id = String(row.id ?? row.model ?? '')
      if (id === '') continue
      const label = typeof row.displayName === 'string' && row.displayName.trim() !== '' && row.displayName !== id
        ? row.displayName + '（' + id + '）'
        : id
      codexModel.appendChild(optionOf(id, label))
      policyModel.appendChild(optionOf(id, label))
    }
  }

  /* ── 外部成员清单（206） ─────────────────────────────── */
  /** 拉一次 GET /groups/agents；missing（404/连不上/旧宿主）⇒ agentsMode='legacy'，面板回落旧单页。 */
  const loadAgents = async (): Promise<void> => {
    const { answer, status } = await callRaw(AGENTS_ROUTE)
    const read = readAgentsAnswer(answer, status)
    agentTabs = tabsOf(read.agents)
    agentsMode = read.missing ? 'legacy' : 'agents'
  }
  /** 线程下拉（归档滤掉）；旧单页与 206 的新表单共用这一份填法。 */
  const fillThreadSelect = async (
    select: HTMLElement,
    freshLabel: string,
  ): Promise<{ ok: boolean; count: number; message: string }> => {
    select.replaceChildren()
    select.appendChild(optionOf('', freshLabel))
    const answer = await call(CODEX_THREADS_ROUTE)
    const rows = Array.isArray(answer.threads) ? (answer.threads as Array<{ id: string; title?: string; cwd?: string; archived?: boolean }>) : []
    const threads = rows.filter((thread) => thread.archived !== true)
    for (const thread of threads) {
      select.appendChild(optionOf(thread.id, (thread.title?.trim() || thread.id.slice(0, 8)) + (thread.cwd ? ' · ' + thread.cwd : '')))
    }
    return { ok: answer.ok === true, count: threads.length, message: String(answer.message ?? '接入域可能没起来') }
  }
  const loadAgentThreads = async (): Promise<void> => {
    await fillThreadSelect(agentThread, '新建线程（不接已有）')
    syncAgentQueue()
  }
  /** queue 勾选只有「codex + 选了已有线程」才可点（minimax/qoder 根本没有 queue）。 */
  const syncAgentQueue = (): void => {
    const codexOn = ovSection === 'codex' && agentsMode === 'agents'
    const resumable = codexOn && agentThread.value !== ''
    agentQueueCheck.disabled = !resumable
    if (!resumable) agentQueueCheck.checked = false
    agentThread.style.display = codexOn ? 'block' : 'none'
    agentQueueToggle.style.display = codexOn ? 'flex' : 'none'
    agentQueueToggle.style.opacity = resumable ? '1' : '0.55'
  }
  agentThread.addEventListener('change', syncAgentQueue)
  /** 把当前 tab 的数据铺到共用表单上（不可用就整块置灰 + 跳过说明）。 */
  const fillAgentForm = (tab: AgentTab): void => {
    agentStatus.textContent = tab.available
      ? tab.label + ' · ' + (tab.needsLogin ? '需登录' : tab.version === '' ? '已检测到' : 'v' + tab.version) + (tab.transport === '' ? '' : ' · ' + tab.transport)
      : tab.skipText
    agentSkip.textContent = tab.skipText
    agentSkip.style.display = tab.available ? 'none' : 'block'
    agentLogin.textContent = tab.loginText
    agentLogin.style.display = tab.needsLogin ? 'block' : 'none'
    agentModel.replaceChildren()
    agentModel.appendChild(optionOf('', tab.defaultModel === '' ? '模型：后端缺省' : '模型：默认 ' + tab.defaultModel))
    for (const row of tab.models) agentModel.appendChild(optionOf(row.id, row.label))
    agentEffort.replaceChildren()
    agentEffort.appendChild(optionOf('', tab.defaultEffort === '' ? '推理档位：后端缺省' : '推理档位：默认 ' + tab.defaultEffort))
    for (const effort of tab.efforts) agentEffort.appendChild(optionOf(effort, effort))
    for (const node of [agentThread, agentQueueCheck, agentCwd, agentModel, agentEffort, agentSandbox, agentRoots, agentName]) {
      (node as { disabled?: boolean }).disabled = tab.available !== true
    }
    agentTip.textContent = tab.available
      ? '「加入本群」走 POST /groups/agent/invite（agent=' + tab.agent + '）；空值一律走后端缺省。' +
        (tab.agent === 'codex' ? 'Codex 接已有线程可勾 queue 只递话（走旧 codex/invite——新契约里没有 mode）。' : '这个 agent 没有 queue 语义，一律 live。') +
        (tab.needsLogin ? '（未登录也能先拉群：登录后重投那条消息即可。）' : '')
      : '没检测到就跳过它：' + (tab.installHint === '' ? '装好再回来（重开弹层会重新检测）' : '先装：' + tab.installHint)
    syncAgentQueue()
  }
  /**
   * 提交（206）：三 agent 共用 POST /groups/agent/invite；
   * codex 勾了 queue 时改走旧 codex/invite（新契约没有 mode 字段，queue 只递话语义只对 codex 成立）。
   * 失败把后端原话 + 安装地址一起显示（别让人对着「失败」两个字猜）。
   */
  const submitAgentInvite = async (agent: ExtAgent): Promise<boolean> => {
    const group = current()
    if (group === undefined) { ovCount.textContent = '先选一个群'; return false }
    const tab = agentTabs.find((row) => row.agent === agent)
    if (tab === undefined) { ovCount.textContent = '外部成员清单没拉到，先返回重开弹层'; return false }
    const roots = agentRoots.value.split(/[,;，；]/).map((one) => one.trim()).filter((one) => one !== '')
    const draft = {
      groupId: group.id,
      agent,
      cwd: agentCwd.value,
      name: agentName.value,
      model: agentModel.value,
      effort: agentEffort.value,
      sandbox: agentSandbox.value,
      writableRoots: roots,
      resumeKey: agent === 'codex' ? agentThread.value : '',
    }
    const issue = inviteIssueOf(draft, tab)
    if (issue !== undefined) { ovCount.textContent = issue; return false }
    const queue = agent === 'codex' && agentQueueCheck.checked && agentThread.value !== ''
    const body = inviteBodyOf({ ...draft, resumeKey: '' })
    const answer = queue
      ? await call(CODEX_INVITE_ROUTE, { ...body, threadId: agentThread.value, mode: 'queue' })
      : await call(AGENT_INVITE_ROUTE, contractInviteBody(body, draft.resumeKey))
    if (answer.ok !== true) {
      const suffix = tab.installHint === '' ? '' : '（安装：' + tab.installHint + '）'
      ovCount.textContent = '拉外部成员失败：' + String(answer.message ?? '未知原因') + suffix
      return false
    }
    return true
  }
  /** resumeKey 只在非空时带上（inviteBodyOf 的入参形状里它就是可选键）。 */
  const contractInviteBody = (body: Record<string, unknown>, resumeKey: string): Record<string, unknown> =>
    resumeKey === '' ? body : { ...body, resumeKey }
  /** 分区切换（200 拍板② / 206）：只换显示——cwd / 显示名 / 已勾选会话一律保留。 */
  const showSection = (section: 'dsh' | ExtAgent): void => {
    if (section !== 'dsh' && agentsMode === 'agents') {
      const tab = agentTabs.find((row) => row.agent === section)
      if (tab !== undefined && tab.selectable !== true) { ovCount.textContent = tab.skipText; return }
    }
    ovSection = section
    const agentOn = section !== 'dsh' && agentsMode === 'agents'
    const legacyOn = section === 'codex' && agentsMode !== 'agents'
    codexForm.style.display = legacyOn ? 'flex' : 'none'
    agentForm.style.display = agentOn ? 'flex' : 'none'
    pickBox.style.display = section === 'dsh' ? 'block' : 'none'
    ovCount.textContent = section === 'dsh'
      ? '已选 ' + pickOrder.length + ' 个'
      : agentOn ? '外部成员 · ' + agentLabelOf(section) : '外部 Codex 成员'
    if (agentOn) {
      const tab = agentTabs.find((row) => row.agent === section)
      if (tab !== undefined) fillAgentForm(tab)
      if (section === 'codex') void loadAgentThreads()
    }
    if (legacyOn) {
      void loadCodexThreads()
      void loadCodexModels()
    }
    renderSectionBar()
  }
  codexNewBtn.addEventListener('click', () => { codexMode = 'new'; syncCodexForm() })
  codexExistingBtn.addEventListener('click', () => {
    codexMode = 'existing'
    syncCodexForm()
    void loadCodexThreads()
  })

  newGroupBtn.addEventListener('click', () => openOverlay('create'))
  addMemberBtn.addEventListener('click', () => openOverlay('invite'))
  ovBack.addEventListener('click', () => { overlay.style.display = 'none' })

  ovOk.addEventListener('click', () => {
    void (async () => {
      if (overlayMode === 'create') {
        const name = nameInput.value.trim()
        if (name === '') {
          ovCount.textContent = '先给群起个名字'
          return
        }
        if (pickOrder.length === 0) {
          ovCount.textContent = '至少勾一个会话'
          return
        }
        const created = await call(CREATE_ROUTE, { name, sessionIds: pickOrder, owner: pickOrder[0] })
        if (created.ok !== true) {
          ovCount.textContent = '建群失败：' + String(created.message ?? '未知原因')
          return
        }
        const id = (created.group as { id?: string } | undefined)?.id
        if (typeof id === 'string') currentId = id
      } else if (agentsMode === 'agents' && ovSection !== 'dsh') {
        // 206：三 agent 分页走新路由；失败原因（含安装地址）由 submitAgentInvite 写进 ovCount
        if (!(await submitAgentInvite(ovSection))) return
      } else if (ovSection === 'codex') {
        const group = current()
        if (group === undefined) { ovCount.textContent = '先选一个群'; return }
        const cwd = codexCwd.value.trim()
        if (cwd === '') { ovCount.textContent = '填工作目录（绝对路径）'; return }
        // 新建线程（工作流 C）不选线程；接已有线程必须选一个（queue 只对已有线程开放）
        const threadId = codexMode === 'existing' ? codexThread.value : ''
        if (codexMode === 'existing' && threadId === '') { ovCount.textContent = '接已有线程要先选一个线程'; return }
        const roots = codexRoots.value.split(/[,;，；]/).map((one) => one.trim()).filter((one) => one !== '')
        const answer = await call(CODEX_INVITE_ROUTE, {
          groupId: group.id,
          cwd,
          ...(threadId === '' ? {} : { threadId }),
          ...(codexMode === 'existing' && codexQueueCheck.checked ? { mode: 'queue' } : {}),
          ...(codexLabel.value.trim() === '' ? {} : { name: codexLabel.value.trim() }),
          // 205：只传非空项（空＝后端缺省：gpt-6.2-sol / medium / danger-full-access）
          ...(codexModel.value === '' ? {} : { model: codexModel.value }),
          ...(codexEffort.value === '' ? {} : { effort: codexEffort.value }),
          ...(codexSandbox.value === '' ? {} : { sandbox: codexSandbox.value }),
          ...(roots.length === 0 ? {} : { writableRoots: roots }),
        })
        if (answer.ok !== true) {
          ovCount.textContent = '拉外部成员失败：' + String(answer.message ?? '未知原因')
          return
        }
      } else {
        const group = current()
        if (group === undefined || pickOrder.length === 0) {
          ovCount.textContent = '先勾要拉进来的人'
          return
        }
        const answer = await call(INVITE_ROUTE, { groupId: group.id, sessionIds: pickOrder })
        if (answer.ok !== true) {
          ovCount.textContent = '加人失败：' + String(answer.message ?? '未知原因')
          return
        }
      }
      overlay.style.display = 'none'
      await refresh()
    })()
  })

  dissolveBtn.addEventListener('click', () => {
    const group = current()
    if (group === undefined) return
    dissolveConfirmText.textContent = '确定要解散「' + group.name + '」吗？解散后全体成员都会收到通知，聊天记录与成员关系无法恢复。'
    dissolveConfirmOk = () => {
      void (async () => {
        const answer = await call(DISSOLVE_ROUTE, { groupId: group.id })
        hint.textContent = answer.ok === true ? '群已解散，全体成员都收到通知' : '解散失败：' + String(answer.message ?? '未知原因')
        await refresh()
      })()
    }
    dissolveConfirm.style.display = 'block'
  })

  /** 统一的收起动作：隐藏面板 + 清掉轮询/去重定时器（原 closeBtn 漏清 strays，隐藏后定时器还在跑）。 */
  const hidePanel = (): void => {
    markSeen(currentId)
    closeMemberCard()
    dissolveConfirm.style.display = 'none'
    roleBox.style.display = 'none'
    policyBox.style.display = 'none'
    headMenu.style.display = 'none'
    hideAt()
    opened = false
    panel.style.display = 'none'
    if (pollTimer !== undefined) {
      clearTimeout(pollTimer)
      pollTimer = undefined
    }
    if (strays !== undefined) {
      clearInterval(strays)
      strays = undefined
    }
  }
  // Esc 兜底：焦点不在输入框、且没有二级层/小窗打开时，按 Esc 收起面板
  const onPanelKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !opened) return
    if (memberCard.style.display === 'block') { closeMemberCard(); return }
    if (dissolveConfirm.style.display === 'block') { dissolveConfirm.style.display = 'none'; return }
    if (headMenu.style.display === 'block') { headMenu.style.display = 'none'; return }
    if (overlay.style.display === 'flex' || roleBox.style.display === 'block' || policyBox.style.display === 'block') return
    const target = event.target as HTMLElement | null
    const tag = target && typeof target.tagName === 'string' ? target.tagName.toUpperCase() : ''
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
    hidePanel()
  }
  try {
    doc.addEventListener('keydown', onPanelKeyDown as unknown as EventListener)
  } catch {
    /* 假 DOM 没有 keydown 能力：不影响点击关闭 */
  }
  closeBtn.addEventListener('click', hidePanel)

  return {
    open(): void {
      removeStrays()
      // 打开期间每 2 秒摘一次后挂进来的同 id 面板（旧实例可能这时候才 open）
      if (strays === undefined) strays = setInterval(removeStrays, 2_000)
      if (opened) return
      opened = true
      panel.style.display = 'flex'
      applyCols()
      void refresh().finally(schedule)
    },
    close(): void {
      hidePanel()
    },
    destroy(): void {
      hidePanel()
      try { onColDragEnd() } catch { /* ignore */ }
      try { panelResizeObserver?.disconnect() } catch { /* ignore */ }
      try {
        doc.removeEventListener('keydown', onPanelKeyDown as unknown as EventListener)
      } catch {
        /* 退订失败不影响销毁 */
      }
      panel.remove()
      ctxMenu.remove()
    },
  }
}
