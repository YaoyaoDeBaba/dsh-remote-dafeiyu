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

export function mountGroupsPanel(deps: GroupsPanelDeps): { open: () => void; close: () => void; destroy: () => void } {
  const doc = (globalThis as { document?: Document }).document
  const noop = { open: () => undefined, close: () => undefined, destroy: () => undefined }
  if (!doc?.body) return noop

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
  panel.style.cssText =
    'position:fixed;right:24px;bottom:80px;' +
    'width:' + (saved.w === undefined ? 'min(980px,96vw)' : saved.w + 'px') + ';' +
    'height:' + (saved.h === undefined ? 'min(700px,84vh)' : saved.h + 'px') + ';' +
    'min-width:520px;min-height:360px;resize:both;display:none;' +
    'flex-direction:column;background:#fff;color:#1d3f8f;border:1px solid #c7d9f7;border-radius:14px;' +
    'box-shadow:0 18px 50px rgba(20,50,120,.24);z-index:2147483003;font-size:13px;overflow:hidden;box-sizing:border-box;'

  const bar = doc.createElement('div')
  bar.style.cssText =
    'display:flex;align-items:center;justify-content:space-between;padding:9px 14px;background:#f2f7ff;' +
    'border-bottom:1px solid #dbe6fb;cursor:move;font-weight:600;flex:0 0 auto;'
  const barTitle = doc.createElement('span')
  barTitle.textContent = '肥鱼拉群'
  const barRight = doc.createElement('div')
  barRight.style.cssText = 'display:flex;gap:8px;align-items:center;'
  const dissolveBtn = doc.createElement('button')
  dissolveBtn.type = 'button'
  dissolveBtn.textContent = '解散本群'
  dissolveBtn.style.cssText = 'border:0;background:transparent;color:#b42318;cursor:pointer;font-size:12px;padding:3px 6px;border-radius:6px;'
  const closeBtn = doc.createElement('button')
  closeBtn.type = 'button'
  closeBtn.textContent = '关闭 ✕'
  // 加大点击热区（原来只有文字那么高，贴边容易点空）；no-drag 双保险
  closeBtn.style.cssText = 'border:0;background:transparent;color:#1d4ed8;cursor:pointer;font-size:12.5px;padding:3px 8px;border-radius:6px;-webkit-app-region:no-drag;'
  closeBtn.title = '关闭群面板（Esc）'
  barRight.append(dissolveBtn, closeBtn)
  bar.append(barTitle, barRight)

  const body = doc.createElement('div')
  body.style.cssText = 'flex:1 1 auto;display:flex;min-height:0;'

  /* 左栏 */
  const left = doc.createElement('div')
  left.style.cssText = 'flex:0 0 186px;width:186px;min-width:0;overflow:hidden;border-right:1px solid #dbe6fb;display:flex;flex-direction:column;background:#f8fbff;box-sizing:border-box;'
  const leftHead = doc.createElement('div')
  leftHead.style.cssText = 'padding:8px 10px;display:flex;gap:6px;'
  const newGroupBtn = doc.createElement('button')
  newGroupBtn.textContent = '+ 创建群'
  newGroupBtn.style.cssText =
    'flex:1;border:1px solid #dbe6fb;background:#fff;color:#1d4ed8;border-radius:8px;padding:5px 0;font-size:12.5px;cursor:pointer;'
  leftHead.append(newGroupBtn)
  const gList = doc.createElement('div')
  gList.style.cssText = 'overflow:auto;flex:1;'
  left.append(leftHead, gList)

  /* 中栏 */
  const mid = doc.createElement('div')
  mid.style.cssText = 'flex:1 1 0;display:flex;flex-direction:column;min-width:0;overflow:hidden;'
  const midHead = doc.createElement('div')
  midHead.style.cssText = 'padding:8px 14px;border-bottom:1px solid #dbe6fb;display:flex;justify-content:space-between;align-items:center;'
  const midName = doc.createElement('span')
  midName.style.fontWeight = '600'
  const midMeta = doc.createElement('span')
  midMeta.style.cssText = 'font-size:11.5px;color:#5b7bb5;'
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
  midHead.insertBefore(box, midName)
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
midHead.append(midName, renameBtn, annoBtn, midMeta)
/*
 * 群公告横幅（2026-11-26 用户口径：对标 QQ 会话的公告区）：
 * 中栏标题**下方**一条通栏横幅——浅色底、左侧 📢、单行截断、右侧「编辑」。
 * 空态也占位（「点击设置群公告」），否则用户找不到入口；点横幅或「编辑」就地展开编辑区。
 */
const ANNO_PLACEHOLDER = '点击设置群公告'
const annoBanner = doc.createElement('div')
annoBanner.setAttribute('data-role', 'group-announcement-banner')
annoBanner.style.cssText =
  'display:flex;align-items:center;gap:6px;height:30px;padding:0 12px;box-sizing:border-box;' +
  'border-bottom:1px solid #e4ecfb;background:#f3f7ff;font-size:12px;flex:0 0 auto;cursor:pointer;'
const annoIcon = doc.createElement('span')
annoIcon.textContent = '📢'
annoIcon.style.cssText = 'flex:0 0 auto;'
const annoText = doc.createElement('span')
annoText.setAttribute('data-role', 'group-announcement-text')
annoText.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#93a9cf;'
const annoEdit = doc.createElement('button')
annoEdit.textContent = '编辑'
annoEdit.title = '编辑群公告（只有群主能改）'
annoEdit.style.cssText = 'flex:0 0 auto;border:0;background:transparent;color:#1d4ed8;font-size:11.5px;cursor:pointer;padding:0 2px;'
annoBanner.append(annoIcon, annoText, annoEdit)
/* 编辑区：就地展开在横幅**下方**（不是弹窗），保存/取消后收起 */
const annoEditor = doc.createElement('div')
annoEditor.setAttribute('data-role', 'group-announcement-editor')
annoEditor.style.cssText =
  'display:none;padding:8px 12px;border-bottom:1px solid #e4ecfb;background:#fbfdff;flex:0 0 auto;'
const msgs = doc.createElement('div')
  msgs.style.cssText = 'flex:1 1 0;min-height:0;overflow:auto;padding:12px 14px;display:flex;flex-direction:column;gap:9px;background:#fbfdff;min-width:0;'
  const composer = doc.createElement('div')
  composer.style.cssText = 'position:relative;border-top:1px solid #dbe6fb;padding:8px 12px;background:#fff;flex:0 0 auto;'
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
  pickBtn.textContent = '图片'
  pickBtn.title = '发图（最多 3 张，单张 ≤5MB）'
  pickBtn.style.cssText =
    'border:1px solid #c7d9f7;background:#fff;color:#1d4ed8;border-radius:8px;padding:3px 10px;font-size:12px;cursor:pointer;margin-bottom:6px;'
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
  inputWrap.style.cssText = 'position:relative;'
  const input = doc.createElement('textarea')
  input.placeholder = '说点什么：输入 @ 选择要通知的会话（多选即分工）'
  input.style.cssText =
    'width:100%;box-sizing:border-box;min-height:96px;max-height:240px;resize:none;padding:10px 84px 10px 10px;' +
    'border:1px solid #c7d9f7;border-radius:10px;font:inherit;color:#1d3f8f;line-height:1.5;'
  const atMenu = doc.createElement('div')
  atMenu.style.cssText =
    'position:absolute;left:0;bottom:100%;margin-bottom:6px;width:240px;max-height:220px;overflow:auto;background:#fff;' +
    'border:1px solid #c7d9f7;border-radius:9px;box-shadow:0 10px 24px rgba(20,50,120,.2);display:none;z-index:6;'
  const sendRow = doc.createElement('div')
  sendRow.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-top:6px;'
  const hint = doc.createElement('span')
  hint.style.cssText = 'font-size:11px;color:#93a9cf;'
  const HINT = '只有被 @ 的会话会收到这条；其他成员只在记录里看到'
  hint.textContent = HINT
  const sendBtn = doc.createElement('button')
  sendBtn.textContent = '发送'
  sendBtn.style.cssText =
    'position:absolute;right:8px;bottom:8px;border:0;border-radius:8px;background:#1d4ed8;color:#fff;' +
    'padding:6px 16px;cursor:pointer;box-shadow:0 2px 6px rgba(29,78,216,.25);'
  inputWrap.append(input, sendBtn, atMenu)
  const toolsRow = doc.createElement('div')
  toolsRow.style.cssText = 'display:flex;gap:6px;align-items:center;'
  toolsRow.append(pickBtn, fileInput)
  sendRow.append(hint)
  composer.append(chips, imgChips, toolsRow, inputWrap, sendRow)
  mid.append(midHead, annoBanner, annoEditor, msgs, composer)

  /* 右栏 */
  const right = doc.createElement('div')
  right.style.cssText = 'flex:0 0 196px;width:196px;min-width:0;overflow:hidden;border-left:1px solid #dbe6fb;display:flex;flex-direction:column;background:#f8fbff;box-sizing:border-box;'
  const rightHead = doc.createElement('div')
  rightHead.style.cssText =
    'padding:9px 10px;border-bottom:1px solid #dbe6fb;font-weight:600;font-size:12.5px;display:flex;justify-content:space-between;align-items:center;'
  const rightTitle = doc.createElement('span')
  rightTitle.textContent = '群成员'
  const addMemberBtn = doc.createElement('button')
  addMemberBtn.textContent = '+ 加人'
  addMemberBtn.setAttribute('data-role', 'group-add-member')
  addMemberBtn.title = '把会话拉进这个群'
  addMemberBtn.style.cssText = 'border:1px solid #dbe6fb;background:#fff;color:#1d4ed8;border-radius:7px;padding:1px 8px;font-size:11.5px;cursor:pointer;'
  /*
   * 群主一键「请各位自己设头像」（2026-11-25 需求④）：手动按钮，不自动——它会唤醒全体、耗 token。
   */
  const askAvatarBtn = doc.createElement('button')
  askAvatarBtn.textContent = '设头像'
  askAvatarBtn.title = '请全体成员给自己设头像（用小云雀，经济档，每人 60 积分）'
  askAvatarBtn.style.cssText = 'border:1px solid #dbe6fb;background:#fff;color:#1d4ed8;border-radius:7px;padding:1px 8px;font-size:11.5px;cursor:pointer;'
  askAvatarBtn.addEventListener('click', () => {
    const group = current()
    if (group === undefined) return
    void (async () => {
      const answer = await call(POST_ROUTE, {
        groupId: group.id,
        text:
          '请各位给自己设一个群头像（用户要求）：用小云雀生成，**只走经济档**，生成前先 xyq_balance，余额不足就停手回报；' +
          '你的预算是 60 积分（插件侧记账，转生重置）；生成后调 group_set_avatar({ groupId, avatar, spentCredits })' +
          '（不填 sessionId 就是给自己设），图必须 ≤12KB（128×128）。设完回群里报：花了多少、剩余预算。',
        targets: group.members.map((member) => member.sessionId),
      })
      hint.textContent = answer.ok === true ? '已通知全体成员去设头像' : '通知失败：' + String(answer.message ?? '未知原因')
      await refresh()
    })()
  })
  rightHead.append(rightTitle, askAvatarBtn, addMemberBtn)
  const mList = doc.createElement('div')
  mList.style.cssText = 'overflow:auto;flex:1;padding:6px;'
  right.append(rightHead, mList)

  body.append(left, mid, right)

  /* 创建群 / 加人 二级视图 */
  const overlay = doc.createElement('div')
  overlay.style.cssText =
    'position:absolute;inset:0;background:rgba(240,246,255,.98);display:none;flex-direction:column;z-index:7;'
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
  ctxMenu.setAttribute('data-role', 'group-ctx-menu')
  ctxMenu.style.cssText =
    'position:fixed;background:#fff;border:1px solid #c7d9f7;border-radius:9px;box-shadow:0 10px 24px rgba(20,50,120,.2);' +
    'padding:4px;display:none;z-index:2147483005;min-width:150px;-webkit-app-region:no-drag;'

  panel.append(bar, body, overlay, roleBox, policyBox)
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

  const current = (): GroupView | undefined => groups.find((group) => group.id === currentId)
  const memberName = (group: GroupView | undefined, id: string): string => {
    const member = group?.members.find((row) => row.sessionId === id)
    const name = member?.name?.trim()
    return name !== undefined && name !== '' ? name : shortId(id)
  }
  /** 外部成员的颜色（200 拍板④）：玫红 #ff00ff；DSH 成员沿用原有颜色（空串＝不覆盖）。 */
  const nameColor = (member: MemberView | undefined): string =>
    member?.kind === 'codex' ? 'color:' + CODEX_NAME_COLOR + ';' : ''

  /* ── 渲染 ─────────────────────────────────────────────── */
  const el = (tag: string, css: string, text?: string): HTMLElement => {
    const node = doc.createElement(tag)
    node.style.cssText = css
    if (text !== undefined) node.textContent = text
    return node
  }

  const renderGroups = (): void => {
    gList.replaceChildren()
    if (groups.length === 0) {
      gList.appendChild(el('div', 'padding:10px;font-size:12px;color:#93a9cf;', '还没有群，点上面「+ 创建群」。'))
      return
    }
    for (const group of groups) {
      const item = el('div', 'padding:8px 10px;cursor:pointer;border-left:3px solid transparent;' +
        (group.id === currentId ? 'background:#e8f0ff;border-left-color:#1d4ed8;' : ''))
      const nameRow = el('div', 'font-size:13px;font-weight:600;display:flex;gap:6px;align-items:center;')
      nameRow.append(el('span', 'width:7px;height:7px;border-radius:50%;background:#3ecf8e;flex:0 0 auto;'))
      nameRow.append(el('span', '', group.name + (group.dissolved === true ? '（已解散）' : '')))
      const sub = el('div', 'font-size:11.5px;color:#5b7bb5;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
        group.members.length + ' 人 · 群主 ' + (group.ownerName ?? '未设'))
      item.append(nameRow, sub)
      item.addEventListener('click', () => {
        currentId = group.id
        targets = new Set()
        render()
      })
      gList.appendChild(item)
    }
  }

  const renderHead = (): void => {
    const group = current()
    midName.textContent = group?.name ?? '（未选群）'
    midMeta.textContent = group === undefined ? '' : group.members.length + ' 人 · 群主 ' + (group.ownerName ?? '未设')
    rightTitle.textContent = '群成员'
    barTitle.textContent = group === undefined ? '肥鱼拉群' : '肥鱼拉群 · ' + group.name
    dissolveBtn.disabled = group === undefined
    addMemberBtn.disabled = group === undefined
    annoBtn.disabled = group === undefined
    /*
     * 公告横幅（2026-11-26）：没有群时不显示；**空态也要占位**（否则用户找不到入口），
     * 有公告就把换行压成空格、单行截断（CSS ellipsis 兜底），整段挂在 title 上。
     */
    if (group === undefined) {
      annoBanner.style.display = 'none'
    } else {
      annoBanner.style.display = 'flex'
      const announcement = (group.announcement ?? '').replace(/\s+/g, ' ').trim()
      if (announcement === '') {
        annoText.textContent = ANNO_PLACEHOLDER
        annoText.style.color = '#93a9cf'
        annoBanner.title = '点击设置群公告'
      } else {
        annoText.textContent = announcement
        annoText.style.color = '#365a96'
        annoBanner.title = announcement
      }
    }
  }

  const roleTag = (group: GroupView, member: MemberView): HTMLElement | undefined => {
    if (group.owner === member.sessionId) return el('span', 'font-size:10.5px;color:#fff;background:#e2a33a;border-radius:999px;padding:0 6px;', '群主')
    if (typeof member.role === 'string' && member.role.trim() !== '') {
      return el('span', 'font-size:10.5px;color:#fff;background:#7aa2f7;border-radius:999px;padding:0 6px;', member.role.trim())
    }
    return undefined
  }

  const renderMsgs = (): void => {
    const group = current()
    msgs.replaceChildren()
    if (group === undefined) return
    const visible = group.dissolved === true ? '（群已解散）' : ''
    if (visible !== '') msgs.appendChild(el('div', 'color:#8a5a00;background:#fff8e6;padding:6px 10px;border-radius:8px;font-size:12px;', visible))
    const rows = (group as unknown as { entries?: EntryView[] }).entries ?? []
    if (rows.length === 0) {
      msgs.appendChild(el('div', 'color:#93a9cf;font-size:12px;', '还没有消息。'))
      return
    }
    for (const row of rows) {
      const isUser = row.kind === 'user'
      const isSystem = row.kind === 'system'
      const wrap = el('div', 'max-width:82%;min-width:0;' + (isUser ? 'margin-left:auto;' : ''))
      const who = el('div', 'font-size:11px;color:#5b7bb5;margin-bottom:2px;display:flex;gap:6px;align-items:center;' + (isUser ? 'justify-content:flex-end;' : ''))
      const whoName = isSystem ? '系统' : isUser ? '我' : memberName(group, row.from)
      const member = group.members.find((m) => m.sessionId === row.from)
      // 200 拍板④：外部成员的消息发送者标签也是玫红（其余人颜色不变）
      who.append(el('span', nameColor(member), whoName))
      const tag = member === undefined ? undefined : roleTag(group, member)
      if (tag !== undefined && !isUser && !isSystem) who.append(tag)
      for (const target of row.targets ?? []) {
        who.append(el('span', 'color:#93a9cf;', '→ @' + memberName(group, target)))
      }
      const bubble = el('div', 'padding:7px 10px;border-radius:10px;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;max-width:100%;box-sizing:border-box;' +
        (isUser ? 'background:#e8f0ff;' : isSystem ? 'background:#fff8e6;color:#8a5a00;font-size:12px;' : 'background:#f3f6fb;'))
      bubble.textContent = row.kind === 'agent' && typeof row.summary === 'string' && row.summary !== ''
        ? row.summary
        : row.text
      /*
       * 201 降噪（面板半）：群记录里**历史**的 Codex 命令/文件大字报默认折叠成首行。
       * 只折叠显示、不改记录：审计全文点「展开」原样看得到；新条目本来就只有一行。
       */
      const observed = isSystem && EXT_OBSERVE_HEAD.test(row.text ?? '')
      if (observed && (row.text ?? '').includes('\n')) {
        const firstLine = (row.text.split('\n', 1)[0] ?? '').trim()
        bubble.textContent = firstLine + ' …（已折叠）'
        const toggle = el('div', 'margin-top:4px;font-size:11.5px;color:#1d4ed8;cursor:pointer;', '展开历史观测')
        const full = el('div', 'display:none;margin-top:6px;padding-top:6px;border-top:1px dashed #f0dcb8;color:#8a5a00;font-size:12px;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;', row.text)
        toggle.addEventListener('click', () => {
          const open = full.style.display !== 'none'
          full.style.display = open ? 'none' : 'block'
          toggle.textContent = open ? '展开历史观测' : '收起'
        })
        bubble.append(toggle, full)
      }
      wrap.append(who, bubble)
      if (row.kind === 'agent' && typeof row.summary === 'string' && row.summary !== '' && row.text !== row.summary) {
        const toggle = el('div', 'margin-top:4px;font-size:11.5px;color:#1d4ed8;cursor:pointer;', '展开全文')
        const full = el('div', 'display:none;margin-top:6px;padding-top:6px;border-top:1px dashed #dbe6fb;color:#365a96;font-size:12.5px;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;', row.text)
        toggle.addEventListener('click', () => {
          const open = full.style.display !== 'none'
          full.style.display = open ? 'none' : 'block'
          toggle.textContent = open ? '展开全文' : '收起'
        })
        bubble.append(toggle, full)
      }
      wrap.append(bubble)
      msgs.appendChild(wrap)
    }
    msgs.scrollTop = msgs.scrollHeight
  }

  const renderMembers = (): void => {
    const group = current()
    mList.replaceChildren()
    if (group === undefined) return
    for (const member of group.members) {
      const row = el('div', 'display:flex;gap:8px;align-items:center;padding:6px 7px;border-radius:8px;cursor:pointer;')
      row.setAttribute('data-role', 'group-member-row')
      row.setAttribute('data-member', member.sessionId)
      row.title = '右键：改名 / 身份备注 / 移出本群'
      row.addEventListener('mouseenter', () => { row.style.background = '#eef4ff' })
      row.addEventListener('mouseleave', () => { row.style.background = 'transparent' })
      const name = member.name?.trim() || shortId(member.sessionId)
      /*
       * 头像（2026-11-25 需求④）：有 avatar（data URL）就画 <img>，没有就退回首字母圆形块。
       * 用 background-image 而不是 <img>：假 DOM（判据）不支持 img 加载，样式属性对两边都安全。
       */
      const initial = el('div', 'width:26px;height:26px;border-radius:50%;background:#cfe0ff;color:#1d4ed8;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;flex:0 0 auto;', name.slice(0, 1))
      const avatar =
        typeof member.avatar === 'string' && member.avatar.startsWith('data:image/')
          ? el('div', 'width:26px;height:26px;border-radius:50%;background:#cfe0ff;background-image:url(' + JSON.stringify(member.avatar) + ');background-size:cover;background-position:center;flex:0 0 auto;')
          : initial
      const info = el('div', 'min-width:0;flex:1;')
      // 200 拍板④：外部成员名字玫红（DSH 成员颜色不变）；头像入口对外部成员隐藏（右键菜单里不给）
      // 204：外部成员徽标追加投递健康度（⛔投递停用 / ⏳桌面占用 / ⏸防烧暂停）
      // 205/206：徽标统一 ⚡外部 · <模型短名> · <sandbox 短名>（三 agent 同格式，逻辑在 ext-agents.badgeOf）
      const codexBadge = member.kind === 'codex'
        ? badgeOf(member) +
          (member.codex?.effort !== undefined && member.codex.effort !== 'medium' ? ' · ' + member.codex.effort : '') +
          (member.deliverState === 'delivery-dead' ? ' ⛔投递停用' : member.deliverState === 'blocked-desktop' ? ' ⏳桌面占用' : '') +
          (member.paused === true ? ' ⏸防烧暂停' : '')
        : ''
      const nameRow = el('div', 'font-size:12.5px;' + nameColor(member) + 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;', (group.owner === member.sessionId ? '👑 ' : '') + name + codexBadge)
      if (member.deliverState !== undefined) {
        row.title = (member.deliverState === 'delivery-dead' ? '投递已停用：' : '桌面占用，投递已停：') +
          (member.deliverReason ?? '原因未知') + (member.deliverCount !== undefined && member.deliverCount > 1 ? '（窗口内 ' + member.deliverCount + ' 次）' : '')
      }
      const roleRow = el('div', 'font-size:11px;color:#5b7bb5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
        typeof member.role === 'string' && member.role.trim() !== '' ? member.role : '未设身份')
      info.append(nameRow, roleRow)
      row.append(avatar, info)
      row.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        openCtx(event.clientX, event.clientY, member.sessionId)
      })
      mList.appendChild(row)
    }
  }

  const renderChips = (): void => {
    chips.replaceChildren()
    const group = current()
    if (group === undefined || targets.size === 0) {
      chips.appendChild(el('span', 'font-size:11.5px;color:#93a9cf;', '输入 @ 选择要通知的会话'))
      return
    }
    for (const id of targets) {
      /*
       * 每个被 @ 的人一颗可撤销的胶囊（2026-11-25 用户：@ 错人现在取消不掉）。
       * 点 × 只从本轮 targets 里摘掉，不动群成员关系；摘空就回到提示态。
       */
      const chipMember = group.members.find((row) => row.sessionId === id)
      const chip = el('span', 'border:1px solid #1d4ed8;background:#e8f0ff;color:#1d4ed8;border-radius:999px;padding:1px 4px 1px 8px;font-size:11.5px;display:inline-flex;align-items:center;gap:4px;' + nameColor(chipMember), '@' + memberName(group, id))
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

  const render = (): void => {
    renderGroups()
    renderHead()
    renderMsgs()
    renderMembers()
    renderChips()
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

  /*
   * 群公告（2026-11-26 用户口径，对标 QQ）：横幅本身就是入口——点横幅 / 「编辑」/ 标题旁 📢
   * 都就地展开编辑区（不是弹窗）；回车**不提交**（多行公告要换行），Ctrl+Enter 或点「保存」才提交。
   * 保存失败时把后端原话显示在编辑区里，不静默。
   */
  const openAnnouncement = (): void => {
    const group = current()
    if (group === undefined) return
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
    const rows: Array<{ label: string; ids: string[]; color?: string }> = [
      { label: '全体（' + group.members.length + ' 人）', ids: group.members.map((member) => member.sessionId) },
      ...group.members.map((member) => ({
        label: (member.name?.trim() || shortId(member.sessionId)) + (member.role === undefined ? '' : '（' + member.role + '）'),
        ids: [member.sessionId],
        // 200 拍板④：@ 候选里外部成员的名字同样玫红（DSH 成员不动）
        ...(member.kind === 'codex' ? { color: 'color:' + CODEX_NAME_COLOR + ';' } : {}),
      })),
    ]
    for (const row of rows) {
      const item = el('button', 'display:block;width:100%;text-align:left;border:0;background:#fff;padding:6px 10px;cursor:pointer;font-size:12.5px;' + (row.color ?? 'color:#1d3f8f;'), row.label)
      item.addEventListener('mousedown', (event) => {
        event.preventDefault()
        for (const id of row.ids) targets.add(id)
        /*
         * ② 只删掉光标前那段「@query」，**光标后面的内容原样保留**（2026-11-25 用户报：选人会把已打的字吃掉）。
         * 以前是 `value.replace(/@[^@]*$/, '')`：正则锚在字符串末尾，等于把 @ 之后的整句都删了。
         */
        const caret = input.selectionStart ?? input.value.length
        const before = input.value.slice(0, caret)
        const after = input.value.slice(caret)
        const cleaned = before.replace(/@[^@]*$/, '')
        input.value = cleaned + after
        try {
          input.setSelectionRange(cleaned.length, cleaned.length)
        } catch {
          /* 假 DOM 没有 setSelectionRange 就算了 */
        }
        renderChips()
        hideAt()
        input.focus()
      })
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
    void (async () => {
      const answer = await call(DISSOLVE_ROUTE, { groupId: group.id })
      hint.textContent = answer.ok === true ? '群已解散，全体成员都收到通知' : '解散失败：' + String(answer.message ?? '未知原因')
      await refresh()
    })()
  })

  /** 统一的收起动作：隐藏面板 + 清掉轮询/去重定时器（原 closeBtn 漏清 strays，隐藏后定时器还在跑）。 */
  const hidePanel = (): void => {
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
      void refresh().finally(schedule)
    },
    close(): void {
      hidePanel()
    },
    destroy(): void {
      hidePanel()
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
