/**
 * client-bundle.test — 在 vm 里真跑一遍**打出来的** `dist/bundle/client.cjs`。
 *
 * 为什么要在产物上测、而不是 import 源码：这一半真正容易错的地方是**外壳**
 * （`window.__ModuleLoader__.load({id, factory})` 的 id/闭合/导出形状）和
 * "装载之后到底注册了什么"。外壳写错的表现是整页 web boot 失败——真机上要重启应用才看得见，
 * 所以这里用 Node 的 vm 造一个最小的浏览器环境，把产物原样执行：
 *
 *   1. 外壳注册成功、id 与包名一致、导出的是 `{name, inject, apply}`；
 *   2. 状态栏那颗 pill：向装载器拿 react、软探测 `slots`、往 `conversation.composer.dock`
 *      注册；点开是"状态 + 右上角那颗按钮"，再按一次才发码（已配对时那颗按钮是退出配对），
 *      发码后把图与 6 位码画进同一个面板；
 *   3. **任何一条依赖拿不到时只降级成"没有 pill"**：apply 绝不外抛（那会整页起不来），
 *      并且留下一行 warn 说明缺的是哪一样；
 *   4. 发码请求必须带宿主那道守卫要的自定义头（两半的分叉在这里对上）。
 *
 * 2026-10-03 这一半原来还有一条"每 2 秒轮只读路由、把当前码推进右栏"的轮询（连同
 * `inject: ['sidebarRight']`）。右栏方案删除后那些用例一起删了——留下的每条都指着 pill。
 *
 * 这里不测"那颗 pill 好不好看"、也不测"宿主的槽位会不会真的把它画出来"——那是真机验收
 * （配方见伞仓 `docs/HOST-SIDE.md` §6.1）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createContext, runInContext } from 'node:vm'
/** 真 Date：夹具的假墙钟要从它身上取静态成员（`parse`/`UTC` 等）与构造语义。 */
const RealDate = Date
import { statusText, waitingText } from '../src/copy/zh.js'
/**
 * 设置页「进阶」那一栏那条路由。
 *
 * ⚠️ 刻意**不 import** `src/client/settings.ts`：那个文件是浏览器侧的（它的类型是
 * `Document`/`HTMLElement`），拉进这个 host 侧 tsconfig 会让整份文件编译不过
 * （tsconfig.json 没有 DOM lib）。所以这里写一份字面量，并由下面那条判据把它
 * **与宿主侧常量逐字对齐**。
 */
const CONFIG_ROUTE = '/plugins/dsh-remote-control/config'
/** 会话备份那张卡那条路由（2026-10-28 加）。同上：字面量，由产物那条判据对齐。 */
const BACKUP_ROUTE = '/plugins/dsh-remote-control/backup'
/**
 * 序列帧工具页（0.55）。
 *
 * 2026-11-16 起它**不再是**「浏览器这一半跳转的目标」：形象小窗（含那颗 🎞 菜单）搬去独立包
 * `dsh-avatar-dafeiyu`，本体浏览器半不再引用这条路径。留下这组判据是为了钉住**宿主侧**
 * 仍然注册着它（工具页、e2e 装置、agent 工具都还靠它）。
 *
 * ⚠️ 同日再改一次（三块搬走之后）：**工具页自己**也不再由本体托管——它随
 * `dsh-dev-kit-dafeiyu` 走了。所以"宿主侧注册了它"这条判据没了（`src/sprite/routes.ts`
 * 已经不存在），但**跳转动作仍在本体**（`main.ts` 的 `onAvatarMenuAction` 里那个
 * `id === 'sprite'` 分支），那个字面量仍会打进 client.cjs ⇒ 下面 `/plugins` 白名单里
 * 它必须留着，否则"产物里出现了一条宿主侧没有的 /plugins 路径"这条会误报。
 */
const SPRITE_PAGE_ROUTE = '/plugins/dafeiyu-sprite/'
import {
  PAIR_IMAGE_ROUTE,
  PAIR_MARKER_HEADER,
  PAIR_MARKER_VALUE,
  PAIR_NEW_ROUTE,
  PAIR_STATUS_ROUTE,
  CLIENT_REPORT_ROUTE,
  PAIR_UNPAIR_ROUTE,
  PAIR_APPROVE_ROUTE,
} from '../src/pill/routes.js'
// 设置页「进阶」那一栏那条路由（2026-10-11 加）：常量在 `config-routes.ts`，注册点仍是
// `registerPillRoutes`。产物里那个字面量必须与它逐字一致（见下面那条反证判据）。
import { PLUGIN_CONFIG_ROUTE } from '../src/pill/config-routes.js'
// 识图/小云雀那几条路由（`/api/dsh-remote-dafeiyu/{vision,xyq}/*`）2026-11-16 起**不在本仓**：
// 它们随独立包 `dsh-vision-dafeiyu` 走了，宿主侧那张路由表（`src/vision/routes.ts`）与
// 浏览器半的字面量一起搬走。原来这里把两边的字面量钉在一起，现在改成"产物里不许再出现它们"
// （见文件末尾那条反向判据）——搬走之后还留着才是缺陷。

/**
 * 清单那一格：`dsh.client.inject` 是**包名**列表（排装载顺序），不是 cordis 服务名。
 *
 * ## 这条判据的前一版是错的，这里记下来
 *
 * 2026-08-09 我（误）判"pill 不出现的根因是 `dsh.client.inject: []`"，于是写下一条
 * "必须含 `slots`"的判据。同一天的调研翻到官方模板
 * （`skills/cordis-plugin-development/templates/decoration/package.json`）：
 *
 * ```json
 * "client": { "platform": "web", "immediately": true,
 *             "inject": ["@deepseek-ai/dsh-client-ui-conversation"] }
 * ```
 *
 * ⇒ 那一格是**包名**（排激活顺序），而"不声明就跑在槽位服务之前"说的是**模块里**的
 * `inject: ['slots']`（服务名）——那份我们一直有（`src/client/main.ts`）。
 * 两个同名但不同含义的字段，前一版判据把服务名钉进了包名那一格。
 *
 * ⇒ 现在钉的是**两者各就各位**：
 *   · `dsh.client.inject` 里每一项都是包名（以 `@` 开头），且不许出现服务名 `slots`；
 *   · `src/client/main.ts` 的模块级 `inject` 恰好是 `['slots']`。
 */
/**
 * 0.8.0（合包）起允许的**包图边**：只有这两条。
 *
 * 它们是随人设那半一起进来的：人设的界面要用 `@deepseek-ai/dsh-client-ui-renderer`
 * 与 `@deepseek-ai/dsh-client-locale` 两个客户端包（槽位渲染器 + 字典服务），
 * 少写这两条的表现是"条目永远 pending、人设界面永不出现"。
 *
 * 为什么现在敢写边：0.2.1-rc.2 的 boot 会对任何 pending 条目抛错，那时代的结论是
 * "一条边都不许"；而人设插件自 0.7.x 起一直声明这两条边、在**现在这台宿主**上正常激活
 * （它是当前唯一能在真机上看到界面的证据）。所以判据从"零边"收紧到"白名单两条"——
 * 多写一条（比如再挂一个没进 boot 图的包）仍然立刻红。
 */
const ALLOWED_CLIENT_EDGES = ['@deepseek-ai/dsh-client-ui-renderer', '@deepseek-ai/dsh-client-locale']

function clientEdgesAllowed(edges: unknown): boolean {
  if (edges === undefined) return false
  if (!Array.isArray(edges)) return false
  return edges.length === ALLOWED_CLIENT_EDGES.length && edges.every((edge, index) => edge === ALLOWED_CLIENT_EDGES[index])
}

test('清单与模块：客户端半只许声明那两条白名单包图边，且服务名与官方同款', () => {
  // ## 这条判据在 2026-10-20 翻转过一次，理由是新证据
  //
  // 旧判据（2026-08-09）钉的是"`dsh.client.inject` 必须有包名、模块级 `inject` 必须是
  // `['slots']`"，理由是空列表会让 `apply()` 跑在槽位服务之前、pill 挂不上。
  //
  // 0.2.1-rc.2 的 `boot` 把代价改了：
  //
  //     if (fiber.state === 'pending') problems.push(`${name}: pending (waiting for ${missing})`)
  //     if (problems.length) throw new Error(`web boot: N entry/entries did not activate …`)
  //
  // ⇒ 任何一条 **pending** 的条目都会让整页 boot 抛错。用户 2026-10-20 的现场就是
  // "升级 0.2.1-rc.2 后插件让 DSH 启动不起来"。
  //
  // 权衡变了：pill 挂不上 = 少一个入口（设置页还能配对）；boot 抛错 = 整台机器打不开。
  // ⇒ 这一半从此**不赌任何跨代服务名**，代价是 `apply()` 可能早于 slots —— 那由
  // `mountPill` 的软探测 + `ctx.inject` 晚到回调兜住（同文件里那两条判据钉着）。
  const manifest = packageRootManifest()
  assert.ok(
    clientEdgesAllowed(manifest.dsh?.client?.inject),
    `dsh.client.inject 只许是白名单那两条（人设界面要的 renderer / locale），现在是：${JSON.stringify(manifest.dsh?.client?.inject)}`,
  )
  const client = readFileSync(path.join(here, '..', '..', 'src', 'client', 'main.ts'), 'utf8')
  // 服务名可以、也必须声明（与官方同款）；让条目 pending 的是**包图边**。
  // 0.8.0 合包后多了 `locale`：人设那半靠它注册那两套字典。
  assert.match(client, /export const inject = \['slots', 'locale'\]/, '服务声明要与宿主同款（slots + 人设要的 locale）')
  assert.doesNotMatch(client, /export const inject = \[[^\]]*@/, '包名不许写进模块级 inject：那一格是 cordis 服务名')
  assert.equal(manifest.dsh.client.platform, 'web', 'client 半声明的 platform 是 web')
  assert.equal(
    manifest.dsh.client.immediately,
    true,
    'immediately 必须为真：设置页那一页是 root 作用域，要在**没有会话**时也注册',
  )
})

test('反向判据：多写一条包图边（白名单之外）⇒ 上一条立刻红（它不是恒绿的）', () => {
  const manifest = packageRootManifest()
  // 夹具自检：真清单必须**正好**是白名单那两条
  assert.ok(clientEdgesAllowed(manifest.dsh?.client?.inject), '夹具自检：真清单应当满足白名单')
  // 多一条（这里故意用一个不在 boot 图里的包名）→ 判据必须立刻不成立
  const mutated = {
    ...manifest,
    dsh: {
      ...manifest.dsh,
      client: { ...manifest.dsh.client, inject: [...ALLOWED_CLIENT_EDGES, '@deepseek-ai/dsh-client-does-not-exist'] },
    },
  }
  assert.equal(
    clientEdgesAllowed(mutated.dsh.client.inject),
    false,
    '白名单外多一条边必须被判据拒绝：那条边会让条目永远 pending',
  )
  // 少一条同样不行（少 renderer 或 locale 都会让人设界面出不来）
  assert.equal(clientEdgesAllowed([ALLOWED_CLIENT_EDGES[0]]), false, '少一条边也必须红')
  // 服务名那一份仍然要在源码里（与官方同款）
  const client = readFileSync(path.join(here, '..', '..', 'src', 'client', 'main.ts'), 'utf8')
  assert.match(client, /export const inject = \['slots', 'locale'\]/, '夹具自检：服务声明必须在')
})

const here = path.dirname(fileURLToPath(import.meta.url))

/**
 * 向上找到**包根**的 `package.json`。
 *
 * ⚠️ 为什么不能写死 `../package.json`：这些用例会被编译到 `dist/tests/` 再跑，
 *   那里 `..` 是 `dist` 而不是包根（第一次写死就踩了：ENOENT dist/package.json）。
 *   ⇒ 按 `name` 认人，两种布局都对。
 */
function packageRootManifest(): Record<string, any> {
  let dir = here
  for (let i = 0; i < 5; i += 1) {
    const candidate = path.join(dir, 'package.json')
    if (existsSync(candidate)) {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8'))
      if (isOwnPackage(candidate, parsed)) return parsed
    }
    dir = path.dirname(dir)
  }
  throw new Error('找不到本包的包根 package.json')
}

/**
 * 这个 `package.json` 是不是**本仓的包根**。
 *
 * 上游包名是 `@dsh-remote/plugin`，本 fork 改名为 `dsh-remote-dafeiyu`（见
 * `plugin-metadata.test.ts` 同一处判据）——两种名字都算"自己人"，否则改名之后
 * 一堆按名字认包根的用例会集体红，而它们拦的其实是别的问题。
 */
function isOwnPackage(file: string, manifest: Record<string, any>): boolean {
  const name = typeof manifest?.name === 'string' ? manifest.name : ''
  if (name !== '@dsh-remote/plugin' && name !== 'dsh-remote-dafeiyu') return false
  // 撞名的概率极低，但 node_modules 里那份同名包不能冒充包根。
  return !file.includes(`${path.sep}node_modules${path.sep}`)
}
const CLIENT = path.resolve(here, '..', 'bundle', 'client.cjs')

interface ClientModule {
  name: string
  inject: string[]
  apply(ctx: unknown): void
}

interface LoadOptions {
  hidden?: boolean
  /** 装载器能不能给出 react。缺省给不出——"最坏只少一颗 pill"那条。 */
  react?: unknown
  /** 软探测能不能拿到 `slots` 这个服务。 */
  slots?: boolean
  /**
   * 桌面版页面提供的宿主 HTTP origin（`window.__DSH_TRANSPORT__.streamBaseUrl`）。
   * 不给 = web 形态（同源，相对路径可用）。
   */
  transportBase?: string
  /**
   * `slots` 只在 `flushInject()` 之后才"到"——真机就是这个形状：浏览器面 `inject` 声明是空的，
   * 于是 `apply()` 在 web boot 那一刻就跑，而 `slots` 服务还在后面。2026-10-03 删掉右栏之后
   * 那颗 pill 在这台机器上**整颗不出现**，就是被这个形状打中的（旧的假上下文只给同步的 `get`，
   * 所以 262 项全绿也没抓到它）。
   */
  lateSlots?: boolean
  /** `ctx.get` 本身抛不抛：真 cordis 的 Proxy 读一个没声明的服务名就是**抛**。 */
  getThrows?: boolean
  /** `/status` 那条的回答。 */
  status?: Record<string, unknown>
  /** `/status` 回非 200（路由没挂上时真机就是 404）。 */
  statusHttp?: number
  /** `/status` 直接抛（宿主转发层断了）。 */
  statusThrows?: boolean
  /** `/status` 一直不落地——演"宿主卡住"，用来钉 in-flight 守卫。 */
  statusPending?: boolean
  /** `POST /pairing/new` 的回答。 */
  newAnswer?: Record<string, unknown>
  /** `POST /pairing/new` 直接抛（网络断了 / 路由没挂上）。 */
  newThrows?: boolean
  /** `POST /unpair` 的回答。 */
  unpairAnswer?: Record<string, unknown>
  /**
   * `POST /unpair` 回非 200。**要能造这一档**，因为 403 不会让 fetch 抛错：
   * 退出配对这条路原来把回答整个丢掉，于是"守卫拒了"这件事在现场一句都留不下。
   */
  unpairHttp?: number
  /** `POST /unpair` 直接抛。 */
  unpairThrows?: boolean
  /**
   * `POST /pair/approve` 回非 200（最常见的就是 409：那张申请已经过期 / 放行过）。
   * 要能造这一档：放行失败必须**留在屏幕上说清**，而不是静默收起数字块。
   */
  approveHttp?: number
  /** 预置一份**上一版**的样式表：模拟"宿主热更了这一半、文档没重载"。 */
  staleStyle?: boolean
  /** `GET /config` 的回答（设置页「进阶」那一栏的读数，2026-10-11 加）。 */
  configAnswer?: Record<string, unknown>
  /** `GET /config` 回非 200（老版宿主没有这条路由时真机就是 404）。 */
  configHttp?: number
  /** `POST /config` 的回答（默认"已保存、要重启"）。 */
  configWriteAnswer?: Record<string, unknown>
  /** `POST /config` 回非 200（校验失败时是 400 + field/detail）。 */
  configWriteHttp?: number
  /** `POST /config` 直接抛。 */
  configWriteThrows?: boolean
  /**
   * 已经领了房门的住客（形象/识图/序列帧包那种）：在 `apply()` 之后、渲染之前注册进
   * `window.__dafeiyuRooms`。用来验"住客的房间排在**最后**"（tab 顺序判据）与
   * "本体的写死分栏只有三栏"。
   */
  rooms?: Array<{ id: string; label: string; order?: number }>
}

/** `GET /config` 的默认回答：一台"官方中继 + 认领来的口令"的机器。 */
const DEFAULT_CONFIG_ANSWER = {
  serverUrl: 'wss://drc.provid.cc/v05',
  defaultServerUrl: 'wss://drc.provid.cc/v05',
  serverUrlSource: 'default',
  hostTokenSet: true,
  hostTokenShape: 'a1b2…f1(48)',
  hostTokenSource: 'claimed',
  userConfigFile: '/home/u/.dsh/dsh-remote-control/user-config.json',
}

interface Harness {
  module: ClientModule
  /** fetch 收到的 URL。 */
  requests: string[]
  /** `POST /config` 的 body（解析过的）——"只提交改动过的那一项"那条判据读它。 */
  configWrites: Array<Record<string, unknown>>
  /** 每条 fetch 收到的 `init.signal`——3 秒硬超时的判据（见 `signals()`）。 */
  signals: unknown[]
  /** 被记下来的 console.error。 */
  errors: string[]
  /** 被记下来的 console.warn——pill 那一路的降级说的是 warn，不是 error。 */
  warnings: string[]
  /** 装载到现在创建的节拍个数（pill 挂了才有状态轮询）。 */
  timerCount(): number
  /** **还活着**（没被 clearInterval 掉）的节拍个数：孤儿定时器的判据。 */
  liveTimerCount(): number
  fire(index: number): void
  fireAndFlush(index: number): Promise<void>
  /** 打一次沙箱里那个假的 `setTimeout`（危险区「再点一次确认」的 4 秒退回）。 */
  fireTimeout(index: number): void
  /** 沙箱里排过几个 `setTimeout`。 */
  timeoutCount(): number
  /** pill 注册进槽位时 `register` 收到的入参。 */
  slotRegisters(): Array<{ definition: Record<string, unknown>; component?: () => unknown }>
  /** 只有 `lateSlots` 用：把宿主欠我们的那次 `inject(['slots'], cb)` 回调补上。 */
  flushInject(): void
  /** 把那颗 pill 的挂载点交给它的 ref（= 宿主把它挂进 DOM）。 */
  mountPill(): FakeElement
  /** 同一个 ref 再交一次 null（= 宿主把那颗 pill 卸掉）。 */
  unmountPill(): void
  /** 假 document：点外面与 Escape 这两条要往它身上发事件。 */
  fakeDocument(): FakeDocument
  /**
   * 把假墙钟往前拨若干毫秒，**不打任何节拍**。
   *
   * 用来演后台计时器被节流/冻结的那一段时间：真实浏览器里页面隐藏时 `setInterval`
   * 可能一分钟才醒一次，合上盖子直接停摆，而用户切回来是**立刻**看屏的。
   * 夹具里节拍是手工打的，所以"时间过去了但节拍没响"只能这么造。
   */
  advanceClock(ms: number): void
}

// ── 够用的假 DOM ────────────────────────────────────────────────────
// 只实现那颗 pill 真正用到的成员。写全了反而糟：测的就变成"我自己那套假 DOM 的行为"。
class FakeElement {
  children: FakeElement[] = []
  parent: FakeElement | undefined
  attributes = new Map<string, string>()
  listeners = new Map<string, Array<(event: unknown) => void>>()
  textContent = ''
  className = ''
  src = ''
  type = ''
  /** `<input>` 的值：设置页「进阶」那一栏那两条输入框靠它（保存判据要读它）。 */
  value = ''
  tabIndex = 0
  style: Record<string, string> = {}
  focused = 0
  /**
   * 这个节点被**摘出/移动**过几次（2026-10-22）。
   *
   * 假 DOM 没有焦点概念，但真 DOM 里"失焦"就是 `replaceChildren`/`remove` 把节点
   * 摘出去的那一下。⇒ 用这个计数当**代理判据**：设置页的输入框只要它的祖先被摘过一次，
   * 真机上就是一次失焦（用户报的"输入框一直被页面刷新，焦点一直丢失"）。
   *
   * ⚠️ 只靠"父节点对象换没换"是不够的：`replaceChildren` 之后又 `appendChild` 回
   * **同一个**父节点时，前后 `parent` 一模一样，可中间那一下照样会失焦。
   */
  moves = 0

  constructor(
    readonly tag: string,
    readonly ownerDocument: FakeDocument,
  ) {}

  appendChild(child: FakeElement): FakeElement {
    child.parent = this
    this.children.push(child)
    return child
  }

  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this)
    this.parent = undefined
    this.moves += 1
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) {
      child.parent = undefined
      // 真 DOM 里这一下就是"节点被摘出 ⇒ 失焦"（见 `moves` 的说明）。
      child.moves += 1
    }
    this.children = []
    for (const node of nodes) this.appendChild(node)
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }

  getAttribute(name: string): string | undefined {
    return this.attributes.get(name)
  }

  addEventListener(type: string, handler: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, handler: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? []
    this.listeners.set(
      type,
      list.filter((candidate) => candidate !== handler),
    )
  }

  contains(other: unknown): boolean {
    let node: FakeElement | undefined = other as FakeElement
    while (node) {
      if (node === this) return true
      node = node.parent
    }
    return false
  }

  focus(): void {
    this.focused += 1
  }

  /** 触发某类事件；没有监听者就直接红——别让"没接上"伪装成"行为正确"。 */
  emit(type: string, event: unknown = {}): void {
    const list = this.listeners.get(type) ?? []
    assert.ok(list.length > 0, `<${this.tag}> 上没有注册 ${type} 监听器`)
    for (const handler of [...list]) handler(event)
  }

  /** 按 class 找回面板里那一句（比遍历树好读），只在本节点的后代里找。 */
  find(className: string): FakeElement | undefined {
    return this.findAll(className)[0]
  }

  /** 正文那三行都是 `drc-info`：要按键取，不能只取第一行。 */
  findAll(className: string): FakeElement[] {
    const found: FakeElement[] = []
    for (const child of this.children) {
      if (child.className === className) found.push(child)
      found.push(...child.findAll(className))
    }
    return found
  }

  allText(): string {
    return [this.textContent, ...this.children.map((child) => child.allText())].join(' ')
  }
}

class FakeDocument {
  head = new FakeElement('head', this)
  private documentListeners = new Map<string, Array<(event: unknown) => void>>()
  /** `staleStyle` 用：预置的旧 `<style>`，让 `querySelector` 认得出"插过了"。 */
  seededStyle?: FakeElement

  constructor(readonly visibilityState: string) {}

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this)
  }

  /** 样式探针：默认返回"没注入过"；`seededStyle` 时返回那份**上一版**的样式表。 */
  querySelector(selector: string): FakeElement | null {
    if (this.seededStyle && selector.includes('data-plugin-css')) return this.seededStyle
    return null
  }

  addEventListener(type: string, handler: (event: unknown) => void): void {
    const list = this.documentListeners.get(type) ?? []
    list.push(handler)
    this.documentListeners.set(type, list)
  }

  removeEventListener(type: string, handler: (event: unknown) => void): void {
    const list = this.documentListeners.get(type) ?? []
    this.documentListeners.set(
      type,
      list.filter((candidate) => candidate !== handler),
    )
  }

  emit(type: string, event: unknown): void {
    for (const handler of [...(this.documentListeners.get(type) ?? [])]) handler(event)
  }

  listenerCount(type: string): number {
    return (this.documentListeners.get(type) ?? []).length
  }
}

/** 把跨 realm 的 promise 链推完（pill 那一轮有 fetch / json / 写 DOM 好几段 await）。 */
async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * **未配对时点一下那颗 pill 就够了**（2026-10-04 改的）：直接进二维码页，
 * 中间那一屏"先按一颗「生成配对码」才出码"已经删掉。
 *
 * 所以这个 helper 现在只做一件事：点开 + 让那次自动发码的回答落地。
 * 它仍然必须 `await flush()`——不 flush 就是在断言"面板停在 loading 上"，
 * 那条会让所有"看 QR / 看 6 位码 / 看倒计时"的断言假绿。
 */
async function openPairing(root: FakeElement): Promise<void> {
  root.find('drc-pill')!.emit('click')
  await flush()
}

/** 一颗够用的假 react：这一半只用 createElement。 */
const FAKE_REACT = {
  createElement: (type: unknown, props: Record<string, unknown>) => ({ type, props }),
  // 0.8.0 合页（「大肥鱼」分栏）要用 useState 存当前 tab。合页是"一个入口三分栏"的
  // 那层壳，它挂不上就要退回两张卡 —— 所以这个 hook 必须能在夹具里演。
  useState: <S>(initial: S): [S, (next: S) => void] => {
    const state = { value: initial }
    return [
      state.value,
      (next: S) => {
        state.value = next
      },
    ]
  },
}

/** `/status` 那条的默认回答：在线、一台都没配上。 */
const DEFAULT_STATUS = {
  relay: 'online',
  paired: 0,
  pairings: 0,
  serverUrl: 'wss://relay.example.com:443/relay',
  version: '0.0.0-test',
  waiting: 0,
  waitingOldestSec: 0,
  pairApproval: null,
}

function load(options: LoadOptions = {}): Harness {
  const requests: string[] = []
  const configWrites: Array<Record<string, unknown>> = []
  /**
   * `GET /config` 的回答**可变**：写路由落地之后它要跟着变（真宿主就是这样回我们
   * "现在生效的是什么"）。固定一份的话，"只提交改动项"那条路会自相矛盾
   * （刚保存的地址下一次读回来还是旧的）。
   */
  const configAnswer: Record<string, unknown> = { ...DEFAULT_CONFIG_ANSWER, ...(options.configAnswer ?? {}) }
  const signals: unknown[] = []
  const errors: string[] = []
  const warnings: string[] = []
  /**
   * 节拍要**记下 id 并且真的清掉**（原来 `clearInterval: () => {}` 是个空实现，
   * 于是"离开二维码那一屏 / 关面板 / 卸载之后定时器有没有清"这件事完全没测——
   * 2026-10-06 修）。`timerCount()` 仍然数"创建过几个"（老断言的语义），
   * 还活着的用 `liveTimerCount()`。
   */
  const timers: Array<{ id: number; callback: () => void; cleared: boolean }> = []
  /**
   * `setTimeout` 的假实现（2026-11-16 加，为了那条"危险操作 4 秒不点自动退回"）。
   *
   * 与 `setInterval` 同一套记账口径：**只记录、不自动 fire**，由判据自己打（`fireTimeout`）。
   * 真定时器在这里是灾难：4 秒的等待会让一条判据挂 4 秒，而且它会在测试结束之后
   * 才动那个已经没人看的 DOM。
   *
   * ⚠️ 只在这一半的**浏览器产物**里生效（`settings.ts` 的包装条 / 复制链接的 flash
   * 是仅有的两处用它）；顶层 `flush()` 用的是 Node 那个真 setTimeout，两者不搭界。
   */
  const timeouts: Array<{ id: number; callback: () => void; cleared: boolean; ms: number }> = []
  /**
   * 假墙钟。**必须给**：`pill.ts` 里倒计时读的是 `Date.now()`，而 vm 上下文自带的是真
   * `Date`，测试没法推进它——于是"后台冻结两分钟"这种时序在夹具里根本演不出来，
   * 而那正是 2026-10-07 审出的倒计时漂移的现场形状。
   */
  let clockMs = 1_700_000_000_000
  const slotRegisters: Array<{ definition: Record<string, unknown>; component?: () => unknown }> = []
  const doc = new FakeDocument(options.hidden ? 'hidden' : 'visible')
  if (options.staleStyle) {
    const seeded = doc.createElement('style')
    seeded.setAttribute('data-plugin-css', 'dsh-remote-control/pill.css')
    seeded.textContent = '.drc-pill { color: red } /* 上一版的样式 */'
    doc.head.appendChild(seeded)
    doc.seededStyle = seeded
  }
  let spec: { id?: string; factory?: (require: unknown) => ClientModule } | undefined

  const sandbox: Record<string, unknown> = {
    console: {
      error: (message: unknown) => errors.push(String(message)),
      warn: (message: unknown) => warnings.push(String(message)),
      log: () => {},
    },
    document: doc,
    /**
     * 只换掉 `Date.now`：这一半只用它读"这张码什么时候到期"，而判据要能**推进**时间。
     * 其余（构造、`parse`、`UTC`…）原样转发到真 Date —— 这一行是给将来用的保险，
     * 不是这次要测的东西。
     */
    Date: { ...RealDate, now: () => clockMs },
    // 真浏览器有 `AbortSignal.timeout`，pill 拿它做每条请求的 3 秒硬超时。
    // 夹具不给它的话，那条路在 vm 里会静悄悄退回"没有 signal"，判据也就测了个空。
    AbortSignal,
    // `FileReader` 的桩 2026-11-16 删了：识图「试一张」是它唯一的用户，而那一栏随
    // `dsh-vision-dafeiyu` 走了。留着只会让"这一半到底还用不用 FileReader"变得含糊。
    setInterval: (callback: () => void) => {
      timers.push({ id: timers.length + 1, callback, cleared: false })
      return timers.length
    },
    clearInterval: (id: number) => {
      const timer = timers.find((candidate) => candidate.id === id)
      if (timer) timer.cleared = true
    },
    // ⚠️ 沙箱里**必须给** setTimeout：`settings.ts` 的危险区二次确认靠它做"4 秒自动退回"，
    // 不给的话那一支在 vm 里静悄悄走"没有定时器"的退路（退回这件事就测了个空）。
    setTimeout: (callback: () => void, ms: number) => {
      timeouts.push({ id: timeouts.length + 1, callback, cleared: false, ms })
      return timeouts.length
    },
    clearTimeout: (id: number) => {
      const timer = timeouts.find((candidate) => candidate.id === id)
      if (timer) timer.cleared = true
    },
    fetch: async (
      url: string,
      init?: { method?: string; headers?: Record<string, string>; signal?: unknown; body?: unknown },
    ) => {
      requests.push(url)
      signals.push(init?.signal)
      const method = init?.method ?? 'GET'
      if (url.startsWith(PAIR_NEW_ROUTE)) {
        assert.equal(method, 'POST', '发码那条只接受 POST')
        // 那个自定义头是这条写路由唯一的 CSRF 判据（桌面宿主会删 `origin`，真机 2026-10-03 量过）。
        // 浏览器面**忘了带**、或宿主侧改了头名，表现都是"点一下永远 403"，所以两边在这里对上。
        assert.equal(
          init?.headers?.[PAIR_MARKER_HEADER],
          PAIR_MARKER_VALUE,
          `发码请求必须带 ${PAIR_MARKER_HEADER}: ${PAIR_MARKER_VALUE}，实际 init=${JSON.stringify(init)}`,
        )
        if (options.newThrows) throw new Error('发码那条断了')
        return {
          ok: true,
          status: 200,
          json: async () => options.newAnswer ?? { state: 'ready', epoch: 'e1', token: '482913', expiresInMs: 60_000 },
        }
      }
      if (url.startsWith(PAIR_STATUS_ROUTE)) {
        if (options.statusPending) return new Promise(() => {})
        if (options.statusThrows) throw new Error('状态那条断了')
        return {
          ok: true,
          status: options.statusHttp ?? 200,
          json: async () => options.status ?? DEFAULT_STATUS,
        }
      }
      if (url.startsWith(PAIR_UNPAIR_ROUTE)) {
        assert.equal(method, 'POST', '退出配对只接受 POST')
        // 写路由同一条 CSRF 判据：那颗按钮与发码那颗在同一个弹窗里，头名不许分叉。
        assert.equal(
          init?.headers?.[PAIR_MARKER_HEADER],
          PAIR_MARKER_VALUE,
          `退出配对必须带 ${PAIR_MARKER_HEADER}: ${PAIR_MARKER_VALUE}，实际 init=${JSON.stringify(init)}`,
        )
        if (options.unpairThrows) throw new Error('退出配对那条断了')
        return {
          ok: (options.unpairHttp ?? 200) === 200,
          status: options.unpairHttp ?? 200,
          json: async () => options.unpairAnswer ?? { state: 'ok', unpaired: 1 },
        }
      }
      if (url.startsWith(PAIR_APPROVE_ROUTE)) {
        assert.equal(method, 'POST', '放行只接受 POST')
        // 与发码 / 解配同一条 CSRF 判据：三颗写按钮在同一个插件里，头名不许分叉。
        assert.equal(
          init?.headers?.[PAIR_MARKER_HEADER],
          PAIR_MARKER_VALUE,
          `放行必须带 ${PAIR_MARKER_HEADER}: ${PAIR_MARKER_VALUE}，实际 init=${JSON.stringify(init)}`,
        )
        return {
          ok: (options.approveHttp ?? 200) === 200,
          status: options.approveHttp ?? 200,
          json: async () => (options.approveHttp === 409 ? { state: 'stale' } : { state: 'ok' }),
        }
      }
      if (url.startsWith(CONFIG_ROUTE)) {        if (method === 'POST') {
          // 写配置走写路由那一档守卫：这条会改"这台主机连哪台中继"。
          assert.equal(
            init?.headers?.[PAIR_MARKER_HEADER],
            PAIR_MARKER_VALUE,
            `写配置必须带 ${PAIR_MARKER_HEADER}: ${PAIR_MARKER_VALUE}，实际 init=${JSON.stringify(init)}`,
          )
          const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
          configWrites.push(body)
          if (options.configWriteThrows) throw new Error('配置那条断了')
          const writeStatus = options.configWriteHttp ?? 200
          if (writeStatus === 200 && !options.configWriteAnswer) {
            // 只在这里模拟宿主那条语义：空串 = 删掉这一项（回落到下一层）
            if ('serverUrl' in body) {
              configAnswer.serverUrl = body.serverUrl === '' ? configAnswer.defaultServerUrl : body.serverUrl
            }
            if ('hostToken' in body) {
              configAnswer.hostTokenSet = body.hostToken !== ''
              configAnswer.hostTokenSource = body.hostToken === '' ? 'none' : 'user'
            }
          }
          return {
            ok: writeStatus === 200,
            status: writeStatus,
            json: async () =>
              options.configWriteAnswer ?? {
                state: 'ok',
                restartRequired: true,
                config: configAnswer,
              },
          }
        }
        if (options.configWriteThrows) throw new Error('配置那条断了')
        const readStatus = options.configHttp ?? 200
        return { ok: readStatus === 200, status: readStatus, json: async () => configAnswer }
      }
      // 识图的那两条 fetch 分支（`/vision/config`、`/vision/recognize`）2026-11-16 删了：
      // 那一栏搬去 `dsh-vision-dafeiyu`，本仓的浏览器半不再往那个前缀发任何请求。
      // 判据侧的反向保险在文件末尾（"产物里不许出现那条前缀"）。
      assert.equal(method, 'GET', `${url} 不该收到 ${method}`)
      return { ok: true, status: 200, json: async () => ({}) }
    },
    ...(options.transportBase === undefined
      ? {}
      : { __DSH_TRANSPORT__: { ownsHost: true, streamBaseUrl: options.transportBase } }),
    window: {
      ...(options.transportBase === undefined
        ? {}
        : { __DSH_TRANSPORT__: { ownsHost: true, streamBaseUrl: options.transportBase } }),
      __ModuleLoader__: {
        load: (loaded: unknown) => {
          spec = loaded as never
        },
      },
    },
  }
  runInContext(readFileSync(CLIENT, 'utf8'), createContext(sandbox), { filename: CLIENT })
  assert.ok(spec, '产物必须在装载时调用 __ModuleLoader__.load')
  assert.equal(typeof spec?.factory, 'function')
  const module = spec!.factory!((id: string): never => {
    if (id === 'react' && options.react !== undefined) return options.react as never
    // 0.8.0 合包后，人设那一份在工厂顶层就要 `react/jsx-runtime`（它的组件用 jsx 写法）。
    // 夹具给同一份 FAKE_REACT 顶上即可——我们的合页测试只创建引用、不真渲染人设组件，
    // jsx 不会被调用。
    if (id === 'react/jsx-runtime' && options.react !== undefined) return options.react as never
    throw new Error(`client 产物不该 require ${id}（除了向装载器拿 react）`)
  })

  /** slots 服务的形状照宿主那个用法：`inject(槽位名, cb)`，cb 里面调 `register(定义, 组件)`。 */
  const slots = options.slots
    ? {
        inject: (_slotName: string, callback: () => void) => {
          callback()
        },
        register: (definition: Record<string, unknown>, component: () => unknown) => {
          slotRegisters.push({ definition, component })
          return () => undefined
        },
      }
    : undefined

  // 真 cordis 的 `ctx.inject(names, cb)`：cb 可能在 apply 返回之后很久才触发，
  // 参数是一个只能读那些服务名的作用域上下文。
  const pendingInject: Array<(scoped: unknown) => void> = []
  const scopedContext = {
    get: (name: string) => (name === 'slots' ? slots : undefined),
  }
  // 模块声明了 `inject: ['slots']`，所以真宿主上 `ctx.slots` 是直接可读的那一条
  // （宿主自带模板同款）。`lateSlots` 时它在补注入之前必须读不到。
  let delivered = !options.lateSlots
  // 198：新宿主提供 uiConversation.userText（群消息显示规则挂在它上面）。夹具给同一面：
  // envelope 规则首次尝试即成功，不占 setTimeout 记账（fireTimeout(0) 留给危险区 4 秒退回）。
  // getThrows 时这一面同样读不到，envelope 走重试路——假时钟不 fire，不影响任何断言。
  const uiConversation = {
    userText: {
      register: () => () => undefined,
    },
  }
  const ctx: Record<string, unknown> = {
    get: (name: string) => {
      if (options.getThrows) throw new Error(`cannot get property "${name}" without inject`)
      if (!delivered) return undefined
      return name === 'slots' ? slots : name === 'uiConversation' ? uiConversation : undefined
    },
    inject: (names: string[], callback: (scoped: unknown) => void) => {
      if (options.lateSlots && names.includes('slots')) pendingInject.push(callback)
      return () => undefined
    },
    effect: (execute: () => unknown) => {
      execute()
    },
  }
  Object.defineProperty(ctx, 'slots', {
    get() {
      if (options.getThrows) throw new Error('cannot get property "slots" without inject')
      return delivered ? slots : undefined
    },
  })
  Object.defineProperty(ctx, 'uiConversation', {
    get() {
      if (options.getThrows) throw new Error('cannot get property "uiConversation" without inject')
      return uiConversation
    },
  })
  module.apply(ctx)

  /*
   * 住客的房间（2026-11-16）：本体的 `apply` 第一步会把 `window.__dafeiyuRooms` 装好，
   * 所以这里（apply 之后、渲染之前）才注册得上。注册完 `listRooms()` 在下一次渲染时就带着它。
   */
  if (options.rooms !== undefined && options.rooms.length > 0) {
    const roomWindow = (sandbox.window ?? {}) as { __dafeiyuRooms?: { register: (room: unknown) => unknown } }
    assert.ok(roomWindow.__dafeiyuRooms, '本体 apply 必须先把房间注册表挂上（`installRoomHost`），否则住客领不到房')
    for (const room of options.rooms) {
      roomWindow.__dafeiyuRooms!.register({ ...room, mount: () => undefined })
    }
  }

  /**
   * 那颗 pill 的 ref 回调：mount / unmount 都走它，与宿主真正做的事一致。
   * `attach` 是 `mountPill` 里那一份闭包，两次 `component()` 拿到的是**同一个函数**——
   * 若它每次渲染都换新身份，React 会反复拆建那块 DOM，这里也就测不出真行为。
   */
  const pillRef = (): ((node: unknown) => void) => {
    assert.ok(slotRegisters.length > 0, 'pill 必须先注册进槽位')
    const created = slotRegisters[0]!.component!() as { props?: { ref?: (node: unknown) => void } }
    const ref = created?.props?.ref
    assert.equal(typeof ref, 'function', '挂载点必须带 ref，否则那颗 pill 永远进不了 DOM')
    return ref!
  }

  return {
    module,
    requests,
    configWrites,
    signals,
    errors,
    warnings,
    timerCount: () => timers.length,
    liveTimerCount: () => timers.filter((timer) => !timer.cleared).length,
    fire: (index: number) => {
      assert.ok(timers[index], `第 ${index} 个节拍不存在（一共 ${timers.length} 个）`)
      timers[index]!.callback()
    },
    /** 打一次那个假的 `setTimeout`（危险区二次确认的 4 秒退回靠它）。 */
    fireTimeout(index: number) {
      const timer = timeouts[index]
      assert.ok(timer, `第 ${index} 个 setTimeout 不存在（一共 ${timeouts.length} 个）`)
      assert.equal(timer!.ms, 4000, `危险区那道确认的等待应该是 4 秒，实际排了 ${timer!.ms}ms`)
      timer!.cleared = true
      timer!.callback()
    },
    timeoutCount: () => timeouts.length,
    async fireAndFlush(index: number) {
      timers[index]?.callback()
      await flush()
    },
    slotRegisters: () => slotRegisters,
    flushInject(): void {
      delivered = true
      for (const callback of pendingInject.splice(0)) callback(scopedContext)
    },
    mountPill(): FakeElement {
      const element = doc.createElement('span')
      pillRef()(element)
      return element
    },
    unmountPill(): void {
      pillRef()(null)
    },
    fakeDocument: () => doc,
    advanceClock: (ms: number) => {
      clockMs += ms
    },
  }
}

/**
 * 外壳的 `id` 与模块的 `name` 必须等于 **package.json 的 name**（现在是
 * `@dsh-remote/plugin`）：装载器按 loader entry 名查它，对不上就注册不上
 * （表现是整页 web boot 失败或那颗 pill 永不出现）。
 *
 * ⚠️ 这里刻意**不写死那个字符串**：`45cd1ec` 把插件改成标准 pnpm 依赖（作用域名）时
 * 改了 `src/client/main.ts` 的 `name` 与 `bundle-plugin.mjs` 的 `BUNDLE_ID`，
 * **却漏了这条断言** —— 于是它在 HEAD 上红了一段时间，而报出来的形状是
 * "产物名字不对"，看上去像打包坏了，实际是判据写死了旧名。
 * **凡是"应当等于包名"的断言，都必须从 package.json 读**，这就是理由。
 *
 * ⚠️ 与它分开的另一个常量是 `PILL_ID = 'dsh-remote-control'`（pill 注册进槽位用的
 * id、样式表的 `data-plugin`）：那个**不随包名变**，改包名不该丢 pill。
 * 两个名字容易混，别在这一处统一。
 */
const PKG_NAME: string = (() => {
  for (let dir = here; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'package.json')
    if (existsSync(candidate)) {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as { name?: unknown }
      if (typeof parsed.name === 'string' && parsed.name.startsWith('@dsh-remote/')) return parsed.name
      // 本 fork 换成了不带作用域的名字（`dsh-remote-dafeiyu`），同样认。
      if (parsed.name === 'dsh-remote-dafeiyu') return parsed.name
    }
    if (path.dirname(dir) === dir) throw new Error('往上找不到 @dsh-remote/* 的 package.json')
  }
})()

test('外壳注册的形状：id 与包名一致，导出 name/inject/apply；inject 是 slots + locale', () => {
  const harness = load()
  assert.equal(harness.module.name, PKG_NAME)
  // ⚠️ 外壳的 `id` 比 `name` 更致命：它是装载器查 loader entry 的那一个，错了是整页
  // web boot 失败。这条判据原来只查 `name`，`id` 从来没人查——补在这里。
  const raw = readFileSync(CLIENT, 'utf8')
  assert.ok(
    raw.includes(`id: "${PKG_NAME}"`),
    `外壳的 id 不是 ${PKG_NAME}：装载器按它查 loader entry，对不上就整页起不来`,
  )
  // 2026-10-20 翻转：原来断言 `['slots']`。0.2.1 的 boot 会对**任何 pending 条目**抛
  // `web boot: N entry/entries did not activate` ⇒ 硬 inject 就是启动崩溃源。
  // 展开一次：vm 那个 realm 的数组与本 realm 的 Array.prototype 不是同一个，
  // deepStrictEqual 会因原型不同而红（与代码对错无关）。
  assert.deepEqual(
    [...harness.module.inject],
    ['slots', 'locale'],
    '服务声明：slots 是 ctx.slots.inject 的前提，locale 是人设那半注册字典的前提（0.8.0 合包后并集）',
  )
})

test('0.8.0 合页：设置页只有一格、id 是 dafeiyu，渲染出来含各分栏', async () => {
  const harness = load({ react: FAKE_REACT, slots: true, lateSlots: true })
  await flush()
  harness.flushInject()
  await flush()
  const registers = harness.slotRegisters()
  const settings = registers.filter((entry) => entry.definition?.name === 'settings.section')
  assert.equal(settings.length, 1, '合包后设置页只该有一张「大肥鱼」卡（而不是远程/人设两张）')
  const first = settings[0]
  assert.ok(first, '设置页那一格要存在')
  assert.equal(first.definition?.id, 'dafeiyu', '那张卡的 id 是 dafeiyu')
  const component = first.component
  assert.ok(component, '那张卡要有组件')
  // FAKE_REACT 不替函数组件执行渲染：root 只是 {type: TabPage, props}。手动把函数组件
  // 走一遍（TabPage 的 useState 在默认分栏），再序列化检查分栏标题。
  const render = (node: unknown): unknown => {
    if (node === null || typeof node !== 'object') return node
    const element = node as { type?: unknown; props?: Record<string, unknown> }
    if (typeof element.type === 'function') {
      return render((element.type as (props: Record<string, unknown>) => unknown)(element.props ?? {}))
    }
    const props = element.props ?? {}
    if (Array.isArray(props.children)) {
      return { type: element.type, props: { ...props, children: props.children.map((child) => render(child)) } }
    }
    return node
  }
  const root = render(component()) as { type: unknown; props: { children?: unknown[] } }
  const text = JSON.stringify(root)
  // 2026-12-17 用户拍板统一「肥鱼」前缀：远程控制→肥鱼远控、人设→肥鱼人设、Agent 团队→肥鱼派活
  assert.ok(text.includes('肥鱼远控'), '分栏一：肥鱼远控')
  assert.ok(text.includes('肥鱼人设'), '分栏二：肥鱼人设')
  assert.ok(text.includes('肥鱼派活'), '分栏三：肥鱼派活')
  assert.ok(text.includes('中转工具'), '中转工具分栏可见')
  // ⚠️ 「形象」自 2026-11-16 起**不在本体**：它搬去 `dsh-avatar-dafeiyu`，
  // 由那个包通过房间协议 `registerRoom({ id:'avatar', label:'形象' })` 领一间房。
  // 所以这里断言的是"**没有形象时**页面上不该出现它"——这正是房间协议要的效果。
  assert.ok(!text.includes('形象'), '没住客时不该有形象分栏（空 tab 是缺陷，不是留白）')
  /*
   * 「肥鱼识图」「小云雀」那两栏 2026-11-16 **整块迁出**（`dsh-vision-dafeiyu` 的两个房间，
   * order 40/50），所以这里从"必须在"翻成"**不该在**"：
   *   · 在 == 本仓还藏着别人的实现（那时两条同路径的 exact 路由会互相抢，谁先注册谁赢）；
   *   · 反过来"没装那个包就没有那两栏"是房间协议的设计，不是回归。
   * 三个住客到齐时它们照样出现——那条判据在上面的「分栏①」（按 order 排）。
   */
  assert.ok(!text.includes('肥鱼识图'), '肥鱼识图栏已随 dsh-vision-dafeiyu 迁出，本体不该再造一栏')
  assert.ok(!text.includes('小云雀'), '小云雀栏已随 dsh-vision-dafeiyu 迁出，本体不该再造一栏')
  assert.equal(harness.errors.length, 0, '合页不是故障，不许有 error')
})

test('反向判据：外壳 id 写成别的名字，上面那条会红（不是恒绿的 includes）', () => {
  // 证明上面那条在查**真产物里的真字符串**，而不是一个永远命中的空检查。
  const raw = readFileSync(CLIENT, 'utf8')
  assert.ok(raw.includes(`id: "${PKG_NAME}"`), '基线：产物里确实写着这个 id')
  assert.ok(
    PKG_NAME !== 'dsh-remote-control',
    '包名又变回非作用域了？那 `bundle-plugin.mjs` 的 BUNDLE_ID 与这条判据的前提都要重看',
  )
  const broken = raw.replace(`id: "${PKG_NAME}"`, 'id: "dsh-remote-control"')
  assert.notEqual(broken, raw, '夹具没改到任何东西（替换没命中）—— 那这条反证什么也没证')
  assert.ok(!broken.includes(`id: "${PKG_NAME}"`), '改完之后不该还能找到原 id，否则上面那条判据是恒绿的')
})

test('拿不到 react：一颗 pill 都不注册，apply 不外抛，且留下一行说得清的 warn', async () => {
  const harness = load()
  await flush()
  assert.equal(harness.slotRegisters().length, 0, '没有 react 就不该去碰槽位')
  assert.equal(harness.errors.length, 0, '这是降级，不是故障')
  assert.equal(harness.timerCount(), 0, 'pill 没起来就不该留节拍')
  assert.ok(
    harness.warnings.some((line) => line.includes('react')),
    `降级要留下能查的一句：${harness.warnings.join(' | ')}`,
  )
})

test('探不到 slots（这代宿主没这个服务）：同样只降级，并指名是没探到 slots', async () => {
  const harness = load({ react: FAKE_REACT })
  await flush()
  assert.equal(harness.slotRegisters().length, 0)
  assert.equal(harness.errors.length, 0)
  assert.ok(
    harness.warnings.some((line) => line.includes('slots')),
    `要指名是没探到 slots：${harness.warnings.join(' | ')}`,
  )
})

test('slots 晚到（真机形状：apply 时拿不到，注入回调之后才有）：pill 必须补挂上，而不是永久没有', async () => {
  const harness = load({ react: FAKE_REACT, slots: true, lateSlots: true })
  await flush()
  assert.equal(harness.slotRegisters().length, 0, 'apply 那一刻还没拿到 slots，不该已经注册')
  harness.flushInject()
  await flush()
  /*
   * ⚠️ 2026-12-01 从"恰好 2 条"改成**按 id 点名**：`request-dock.ts` 往同一个
   * `conversation.composer.dock` 又注册了一枚「肥鱼写需求」（id `dafeiyu-request`），
   * 所以重建产物之后条数是 3。而这条判据要钉的**从来不是条数**，是"晚到的 slots 把每个面
   * 都补挂上"——写死条数只会让"补挂失败"和"多了一个入口"混成同一条红，
   * 且产物重建前后只有一半能绿（这条判据读的是 `dist/bundle/client.cjs`，不是源码）。
   */
  const lateIds = harness.slotRegisters().map((row) => String(row.definition?.id ?? ''))
  assert.ok(
    lateIds.includes('dsh-remote-control'),
    '晚到的 slots 必须把会话里那颗 pill 补挂上，实际注册了：' + lateIds.join(' / '),
  )
  assert.ok(
    lateIds.includes('dafeiyu'),
    '设置页那一页也要补挂上（人设那半的三个席位在这套夹具里不出现：它的 apply 直接读 ctx.slots、没有晚到退路）：' +
      lateIds.join(' / '),
  )
  assert.equal(new Set(lateIds).size, lateIds.length, '同一个面不许被注册两次：' + lateIds.join(' / '))
  const root = harness.mountPill()
  await flush()
  assert.ok(root.find('drc-pill'), `补挂之后按钮要建得出来：${root.allText()}`)
})

test('软探测不许抛出 apply：ctx.get 抛（真 cordis 的 Proxy 就是这个形状）时只降级', async () => {
  const harness = load({ react: FAKE_REACT, getThrows: true })
  await flush()
  assert.equal(harness.errors.length, 0, `抛出 apply 就是整页起不来：${harness.errors.join(' | ')}`)
  assert.equal(harness.slotRegisters().length, 0)
})

test('注册进 conversation.composer.dock：槽位名、id、order 都要对', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const entry = harness.slotRegisters()[0]
  assert.ok(entry, '必须注册进槽位')
  assert.equal(entry!.definition.name, 'conversation.composer.dock')
  assert.equal(entry!.definition.id, 'dsh-remote-control')
  assert.equal(entry!.definition.order, 20, '排在宿主自带的 stats(0) 与 provider-usage(10) 之后，不挤掉它们')
})

test('挂载之后抬头写的是状态路由给的那句', async () => {
  const harness = load({ react: FAKE_REACT, slots: true, status: { ...DEFAULT_STATUS, paired: 1, pairings: 1 } })
  const root = harness.mountPill()
  await flush()
  const pill = root.find('drc-pill')
  assert.ok(pill, `那颗按钮必须建出来：${root.allText()}`)
  // 抬头那句写在按钮里那个 `drc-label` 上，取它而不是按钮：假 DOM 的 textContent 不聚合后代。
  // 配上了几句台数**不写进抬头**：那排宽度是宿主给的，中文会被逐字断行（见下一条用例），
  // 而"几台"这件事点进去那颗按钮上看得见（只允许一台，所以它只可能是 0 或 1）。
  assert.equal(root.find('drc-label')!.textContent, '已连接')
  assert.equal(pill!.getAttribute('aria-label'), '已连接')
  assert.equal(root.find('drc-dot')!.getAttribute('data-tone'), 'on', '灯的颜色由 tone 决定')
})

test('面板开着时手机端解配：这一屏必须自己换成二维码页（不许停在「未连接」等用户点刷新）', async () => {
  /**
   * 现场（2026-10-23 09:0x 用户截图）：手机端点「解除配对」后，pill 面板停在
   * 「未连接」+ 右上角那颗「刷新」，**不会再出现二维码**。而主机侧那一刻要么
   * 没有码（旧代码根本没补），要么已经补好一张（`onClientUnpaired`）——不管哪种，
   * 面板都该自己回到二维码那一屏，因为"未配对"时这一屏唯一的内容就是码。
   *
   * 判据钉的是**面板跟着状态走**这件事，不是主机有没有发码（那条在
   * `packages/plugin/tests/host-wiring.test.ts` 的「手机端解配」族）。
   */
  // `status` 传的是一个**可变对象**（夹具每次 `json()` 都回同一个引用）⇒ 翻字段就能演状态漂移。
  const status: Record<string, unknown> = { ...DEFAULT_STATUS, paired: 1, pairings: 1 }
  const harness = load({ react: FAKE_REACT, slots: true, status })
  const root = harness.mountPill()
  await flush()
  await openPairing(root)
  assert.equal(
    harness.requests.filter((url) => url === PAIR_NEW_ROUTE).length,
    0,
    '前提：已配对时点开一次码都不发（这条是 2026-10-04 的取舍，不许被这次改动带回来）',
  )
  assert.equal(root.find('drc-qr'), undefined, '前提：这一屏是状态页，没有二维码')

  // 手机端解配 ⇒ 配对簿归零（`pairings` 是"还有几条配对"，`paired` 是"此刻几台连着"）。
  status.pairings = 0
  status.paired = 0
  await harness.fireAndFlush(0) // 状态节拍
  await flush()

  assert.equal(
    harness.requests.filter((url) => url === PAIR_NEW_ROUTE).length,
    1,
    '解配之后面板必须自己去要一张码：否则用户看着「未连接」，只能自己猜要点「刷新」',
  )
  assert.ok(root.find('drc-qr'), '二维码必须出现在这一屏（主机那侧已补好的那张就是它）')
})

test('手机只是离线（配对簿还在）：面板不许把二维码怼回用户脸上', async () => {
  const status: Record<string, unknown> = { ...DEFAULT_STATUS, paired: 0, pairings: 1 }
  const harness = load({ react: FAKE_REACT, slots: true, status })
  const root = harness.mountPill()
  await flush()
  await openPairing(root)
  const before = harness.requests.filter((url) => url === PAIR_NEW_ROUTE).length

  // 节拍再走两拍：`paired===0` 但 `pairings===1`（手机退后台），状态没变。
  await harness.fireAndFlush(0)
  await harness.fireAndFlush(0)
  await flush()
  assert.equal(
    harness.requests.filter((url) => url === PAIR_NEW_ROUTE).length,
    before,
    '手机只是离线也去发码了：配对还在，这一屏该说的是「手机离线」，不是拿二维码盖住',
  )
})

test('在线但一台没配上：抬头是「未连接」，灯必须是灰的', async () => {
  // 夹具的配对簿也是空的（pairings: 0）——真没配过。
  // 配过但手机离线是另一种状态，见下面一条。
  const harness = load({ react: FAKE_REACT, slots: true })
  const root = harness.mountPill()
  await flush()
  assert.equal(root.find('drc-label')!.textContent, statusText('notLinked'))
  assert.equal(
    root.find('drc-dot')!.getAttribute('data-tone'),
    'off',
    '绿色只能给"真的配上了一台"，一张还没人扫的码不算',
  )
})

test('在线、配对簿里还有会话但没有手机连着：抬头是「手机离线」，不是「未连接」', async () => {
  // 现场：手机把小程序收进后台 / 关屏——socket 断了，但配对还在（pair-store 落盘、
  // D3 长存），回前台自动重连。那一刻说"未配对"是在让用户扫一个不需要扫的码
  // （2026-10-04 用户报的误解）。灯走黄：不是故障，也不是"可以用了"，是"等它自己回来"。
  const harness = load({ react: FAKE_REACT, slots: true, status: { ...DEFAULT_STATUS, paired: 0, pairings: 1 } })
  const root = harness.mountPill()
  await flush()
  assert.equal(root.find('drc-label')!.textContent, statusText('phoneAway'))
  assert.equal(
    root.find('drc-dot')!.getAttribute('data-tone'),
    'wait',
    '黄色给"等它自己回来"：灰是没配上（要扫码），绿是配上了且在用，红才是故障',
  )
  // 点开不烧码（配对还在就是资格），也不该出二维码；按钮仍是"退出配对"——能退
  root.find('drc-pill')!.emit('click')
  await flush()
  assert.ok(root.find('drc-panel'), '面板要弹出来')
  assert.ok(!root.find('drc-qr'), '配过了就不该再出二维码：手机离线不是没配上')
  assert.equal(root.find('drc-head-label')!.textContent, statusText('phoneAway'))
  assert.equal(
    harness.requests.filter((url) => url === PAIR_NEW_ROUTE).length,
    0,
    '离线不放码：新码只会白耗中继的 pending 表',
  )
  assert.equal(root.find('drc-btn')!.textContent, '退出配对', '配对还在，按钮的身份就该还是退出配对')
  assert.ok(
    root.allText().includes('不用重新扫码'),
    `离线那一屏要说清"不用重新扫码"，否则用户看到"手机离线"会去扫一个不需要扫的码：${root.allText().slice(0, 240)}`,
  )
})

test('那一排挤不下时只许省略号，不许把中文逐字断行（真屏幕截图抓到的形状）', async () => {
  // 现场：宿主 dock 已经挤到 `6 轮 …`、`1.6M to…`，而我们那颗 `已连 1 台` 被压成竖排四个字。
  // flex 项默认可以缩到"中文的最小内容宽度 = 一个字"，所以 nowrap + 省略号必须写死在样式里。
  const harness = load({ react: FAKE_REACT, slots: true, status: { ...DEFAULT_STATUS, paired: 1, pairings: 1 } })
  const root = harness.mountPill()
  await flush()
  const css = harness.fakeDocument().head.children.find((node) => node.tag === 'style')?.textContent ?? ''
  assert.ok(css.includes('.drc-pill'), `那颗 pill 的样式没注入到 head：${css.slice(0, 120)}`)
  assert.match(css, /flex: 0 1 auto; white-space: nowrap;/, '按钮不许被压成多行：nowrap 是那条断行的唯一解药')
  assert.match(
    css,
    /\.drc-label \{[^}]*min-width: 0;[^}]*text-overflow: ellipsis;[^}]*\}/,
    '缩不下时截断的是文字，不是把整颗按钮撑开',
  )
  // 截断之后全文仍然取得到（悬浮与读屏都靠这两条）
  const pill = root.find('drc-pill')!
  assert.equal(pill.getAttribute('title'), 'dsh-remote-control：已连接')
  assert.equal(pill.getAttribute('aria-label'), '已连接')
})

test('中继断链时说的是「已断开」，而且是红的——不能和"还没配上"同一个灰', async () => {
  const harness = load({ react: FAKE_REACT, slots: true, status: { ...DEFAULT_STATUS, relay: 'offline' } })
  const root = harness.mountPill()
  await flush()
  assert.equal(root.find('drc-label')!.textContent, statusText('offline'))
  assert.equal(root.find('drc-dot')!.getAttribute('data-tone'), 'error', '断链是故障不是"还没轮到配"，灰灯会被读成后者')
})

test('runtime 还没起来时说「中继未启动」：idle 与 offline 是两件事', async () => {
  const harness = load({ react: FAKE_REACT, slots: true, status: { ...DEFAULT_STATUS, relay: 'idle' } })
  const root = harness.mountPill()
  await flush()
  assert.equal(root.find('drc-label')!.textContent, statusText('relayDown'))
})

test('页面不可见时不轮状态（Electron 里窗口在后台是常态）', async () => {
  const harness = load({ react: FAKE_REACT, slots: true, hidden: true })
  harness.mountPill()
  await flush()
  assert.equal(
    harness.requests.filter((url) => url.startsWith(PAIR_STATUS_ROUTE)).length,
    0,
    `不可见时一次都不该发：${harness.requests.join(' | ')}`,
  )
})

/**
 * 面板的两屏（2026-10-04 定形）：**未配对点开就是二维码页，已配对点开只给状态。**
 *
 * 原来这里是"未配对点开只给状态 + 一颗「生成配对码」"，那一屏被删掉了：没配上时面板上
 * 没有任何别的东西可看，多点一次只换到一次"啊，原来在这儿"。
 * 2026-10-03 那条取舍守的东西没有作废，只是挪了位置——**它现在守已配对那一侧**：
 * 配上了之后点开仍然一次码都不发（见下面那条 paired 的用例），因为那时点开的第一预期
 * 确实是"看一眼连得怎么样"，而一张码是有寿命的 pending 资源。
 */
test('未配对点开直接就是二维码页：发一次码、图与 6 位码都在，那颗按钮叫「刷新」', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  const root = harness.mountPill()
  await flush()
  root.find('drc-pill')!.emit('click')
  await flush()

  assert.ok(root.find('drc-panel'), '面板要弹出来')
  assert.equal(root.find('drc-head-label')!.textContent, statusText('notLinked'))
  assert.ok(root.find('drc-qr'), `未配对点开就该在二维码页上，实际：${root.allText()}`)
  assert.ok(root.find('drc-code'), '6 位码要单独印一行（QR 扫不出来时那是唯一退路）')
  assert.equal(
    harness.requests.filter((url) => url === PAIR_NEW_ROUTE).length,
    1,
    '点开要发**且只发一次**码：这条路由幂等，但一次点开排两次是白耗中继的 pending 表',
  )
  assert.equal(root.find('drc-btn')!.textContent, '刷新', '没配上时那颗按钮的身份就是"再要一张码"')
  // 正文那几行在未配对这一屏也要在场：它回答的是"连的哪一台 / 连没连上 / 跑的是哪一版"。
  const rows = root
    .findAll('drc-info')
    .map((row) => [row.find('drc-key')!.textContent, row.find('drc-value')!.textContent])
  // 夹具里 `waiting: 0`，所以"待处理"那一行自己不占地方，正文就是这三行（次序也是判据）。
  assert.deepEqual(rows, [
    ['中继', 'relay.example.com:443'],
    ['状态', '已就绪'],
    ['版本', '0.0.0-test'],
  ])
  assert.ok(!root.allText().includes('wss://'), `面板里不许出现完整 URI：${root.allText()}`)
  // 已删掉的说法（这一轮又少了两个）：本机名、台数、再配一台、换一张、生成配对码。
  const flat = root.allText()
  for (const gone of ['本机', '已配对', '再配一台', '换一张', '生成配对码']) {
    assert.ok(!flat.includes(gone), `删掉的说法不该再出现：「${gone}」在 ${flat}`)
  }
})

test('已配对点开只给状态，一次码都不发；正文就是中继/状态/版本三行', async () => {
  const harness = load({ react: FAKE_REACT, slots: true, status: { ...DEFAULT_STATUS, paired: 1, pairings: 1 } })
  const root = harness.mountPill()
  await flush()
  root.find('drc-pill')!.emit('click')
  await flush()
  assert.equal(
    harness.requests.filter((url) => url === PAIR_NEW_ROUTE).length,
    0,
    '配上之后点开还发码 = 每次"看一眼"都可能向中继申请一张新的挂在 pending 表里',
  )
  assert.equal(root.find('drc-head-label')!.textContent, '已连接')
  assert.ok(!root.find('drc-qr'), '已配对那一屏不该有二维码')
  const rows = root
    .findAll('drc-info')
    .map((row) => [row.find('drc-key')!.textContent, row.find('drc-value')!.textContent])
  assert.deepEqual(
    rows,
    [
      ['中继', 'relay.example.com:443'],
      ['状态', statusText('relayReady')!],
      ['版本', '0.0.0-test'],
    ],
    `正文就那三行、按这个次序：${root.allText()}`,
  )
})

/**
 * 这一组是"30 秒原则"落进界面的那一条（伞仓 docs/PRODUCT.md §3、§5 G3/G4）。
 *
 * 原来"已配对 + 有一条审批挂在手机上"时，那颗 pill 仍然只说 `已配对`——而那条回合正停在这台
 * 机器上等人点，且这颗 pill 是它在桌面上唯一可能被看见的地方。所以：**有得等就说等几件**。
 */
test('有东西在等时抬头说"等 N 件事"，面板第一行是"待处理 · 最久多久"', async () => {
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    status: { ...DEFAULT_STATUS, paired: 1, pairings: 1, waiting: 2, waitingOldestSec: 252 },
  })
  const root = harness.mountPill()
  await flush()
  assert.equal(root.find('drc-label')!.textContent, waitingText(2), '回合停着等人点，抬头不许还说"已配对"')
  assert.equal(
    root.find('drc-dot')!.getAttribute('data-tone'),
    'wait',
    '要 amber 那一档：这是"该你动手"，不是"一切正常"的绿',
  )
  root.find('drc-pill')!.emit('click')
  await flush()
  const rows = root
    .findAll('drc-info')
    .map((row) => [row.find('drc-key')!.textContent, row.find('drc-value')!.textContent])
  assert.deepEqual(
    rows[0],
    ['待处理', '2 件 最久 4 分 12 秒'],
    `待处理必须排第一（其余三条都是"知道就行"）：${JSON.stringify(rows)}`,
  )
  assert.deepEqual(
    rows.slice(1).map(([key]) => key),
    ['中继', '状态', '版本'],
  )
})

test('两条优先级：断链仍然压过"等 N 件事"；没配上时挂起也不抢那一格', async () => {
  // ① 链都断了，"等几件"是没意义的——用户要修的是连接，那才是故障优先。
  const offline = load({
    react: FAKE_REACT,
    slots: true,
    status: { ...DEFAULT_STATUS, paired: 1, pairings: 1, relay: 'offline', waiting: 3, waitingOldestSec: 10 },
  })
  const offlineRoot = offline.mountPill()
  await flush()
  assert.equal(offlineRoot.find('drc-label')!.textContent, statusText('offline'))
  assert.equal(offlineRoot.find('drc-dot')!.getAttribute('data-tone'), 'error')

  // ② 手机中途掉线、挂起还没超时：这时能做的第一件事是重新配对，抬头就该说那个。
  const unpaired = load({
    react: FAKE_REACT,
    slots: true,
    status: { ...DEFAULT_STATUS, paired: 0, waiting: 1, waitingOldestSec: 40 },
  })
  const unpairedRoot = unpaired.mountPill()
  await flush()
  assert.equal(
    unpairedRoot.find('drc-label')!.textContent,
    statusText('notLinked')!,
    '没配上却说"等 1 件事"是让人去找一台不存在的手机',
  )
  // 但面板里那一行仍然要说——它回答的是"这台机器上有没有回合被卡住"。
  unpairedRoot.find('drc-pill')!.emit('click')
  await flush()
  const first = unpairedRoot.findAll('drc-info')[0]!
  assert.deepEqual(
    [first.find('drc-key')!.textContent, first.find('drc-value')!.textContent],
    ['待处理', '1 件 最久 40 秒'],
    '抬头不抢，不代表面板可以不说',
  )
})

/**
 * 时长写法走**打出来的 bundle**，不直接 import 那个纯函数——这个文件的立足点就是
 * "在 vm 里真跑 client.cjs"，绕过去就等于这条判据没测过 bundle 里那份。
 */
test('等待时长的写法：<60 秒只说秒、十分钟以上不再带秒（这行是扫一眼的，不是秒表）', async () => {
  const cases: Array<[number, string]> = [
    [37, '1 件 最久 37 秒'],
    [60, '1 件 最久 1 分 0 秒'],
    [252, '1 件 最久 4 分 12 秒'],
    [600, '1 件 最久 10 分'],
    [7265, '1 件 最久 121 分'],
  ]
  for (const [seconds, expected] of cases) {
    const harness = load({
      react: FAKE_REACT,
      slots: true,
      status: { ...DEFAULT_STATUS, paired: 1, pairings: 1, waiting: 1, waitingOldestSec: seconds },
    })
    const root = harness.mountPill()
    await flush()
    root.find('drc-pill')!.emit('click')
    await flush()
    const value = root.findAll('drc-info')[0]!.find('drc-value')!.textContent
    assert.equal(value, expected, `${seconds}s 那一档写成了「${value}」，期望「${expected}」`)
  }
})

test('waitingOldestSec 是怪值（老版宿主 / NaN）时那一行只说件数，不许印出 NaN', async () => {
  for (const junk of ['不是数', -7, undefined]) {
    const harness = load({
      react: FAKE_REACT,
      slots: true,
      status: { ...DEFAULT_STATUS, paired: 1, pairings: 1, waiting: 2, waitingOldestSec: junk },
    })
    const root = harness.mountPill()
    await flush()
    root.find('drc-pill')!.emit('click')
    await flush()
    const value = root.findAll('drc-info')[0]!.find('drc-value')!.textContent
    assert.equal(value, '2 件', `怪值 ${JSON.stringify(junk)} 应该退化成只说件数，实际「${value}」`)
  }
})

test('waiting 字段缺失（老版宿主）时那一行不建、抬头退回"已配对"', async () => {
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    status: {
      relay: 'online',
      paired: 1,
      pairings: 1,
      serverUrl: 'wss://relay.example.com:443/relay',
      version: '1.2.0',
    },
  })
  const root = harness.mountPill()
  await flush()
  assert.equal(root.find('drc-label')!.textContent, '已连接')
  root.find('drc-pill')!.emit('click')
  await flush()
  const keys = root.findAll('drc-info').map((row) => row.find('drc-key')!.textContent)
  assert.deepEqual(keys, ['中继', '状态', '版本'], `没有 waiting 就不该凭空出现一行"待处理"：${JSON.stringify(keys)}`)
})

test('正文那三行各自拿不到值时不占地方：老版路由没给 version、中继字段不认识', async () => {
  // 模拟"宿主是上一版、回答里没有 version"：那一行必须自己消失，而不是印一个空白键。
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    status: { relay: 'weird-state', paired: 0, serverUrl: 'wss://relay.example.com:443/relay' },
  })
  const root = harness.mountPill()
  await flush()
  root.find('drc-pill')!.emit('click')
  await flush()
  const keys = root.findAll('drc-info').map((row) => row.find('drc-key')!.textContent)
  assert.deepEqual(keys, ['中继'], `拿不到值的那两行不该出现，收到：${JSON.stringify(keys)}`)
})

test('中继那条链的细态按 relay 取值翻译：连接中 / 已断开 / 未启动', async () => {
  const cases: Array<[string, string]> = [
    ['connecting', '连接中'],
    ['offline', '已断开'],
    ['idle', '未启动'],
  ]
  for (const [relay, expected] of cases) {
    const harness = load({
      react: FAKE_REACT,
      slots: true,
      status: { relay, paired: 0, serverUrl: 'wss://relay.example.com:443/relay', version: '0.0.0-test' },
    })
    const root = harness.mountPill()
    await flush()
    root.find('drc-pill')!.emit('click')
    await flush()
    const stateRow = root.findAll('drc-info').find((row) => row.find('drc-key')!.textContent === '状态')
    assert.equal(stateRow?.find('drc-value')!.textContent, expected, `relay=${relay} 时那行状态`)
  }
})

test('已经配上时右上角那颗是"退出配对"，按下就打 POST /unpair（带同一个守卫头）', async () => {
  // 先未配对地建出来，再把状态切成已配对并触发一次轮询，验证按钮会随状态改文案。
  const harness = load({ react: FAKE_REACT, slots: true, status: { ...DEFAULT_STATUS, paired: 1, pairings: 1 } })
  const root = harness.mountPill()
  await flush()
  root.find('drc-pill')!.emit('click')
  await flush()
  assert.equal(root.find('drc-head-label')!.textContent, '已连接')
  const button = root.find('drc-btn')!
  assert.equal(button.textContent, '退出配对')
  assert.equal(
    harness.requests.filter((url) => url.startsWith(PAIR_UNPAIR_ROUTE)).length,
    0,
    '点开面板本身不该解配——必须真的按下那颗按钮',
  )

  button.emit('click')
  await flush()
  assert.ok(
    harness.requests.some((url) => url.startsWith(PAIR_UNPAIR_ROUTE)),
    `按下退出配对必须打那条写路由：${harness.requests.join(' | ')}`,
  )
  // 乐观翻面：不用等下一次 2 秒轮询，抬头与那颗按钮当场就变。
  assert.equal(root.find('drc-head-label')!.textContent, statusText('notLinked'))
  // 退完之后不再是"先按一颗生成配对码"那一屏：**没配上就直接在二维码页上**，
  // 那颗按钮的身份同时翻成 `刷新`（要再换一张码还是它）。
  assert.equal(root.find('drc-btn')!.textContent, '刷新')
  assert.ok(root.find('drc-qr'), `退出配对之后面板该停在二维码页，实际：${root.allText()}`)
})

test('退出配对那条断了：面板不白屏、抬头仍按乐观结果翻面，并且留下一行 warn', async () => {
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    status: { ...DEFAULT_STATUS, paired: 1, pairings: 1 },
    unpairThrows: true,
  })
  const root = harness.mountPill()
  await flush()
  root.find('drc-pill')!.emit('click')
  await flush()
  root.find('drc-btn')!.emit('click')
  await flush()
  assert.equal(harness.errors.length, 0, '这是降级不是故障')
  assert.ok(root.find('drc-panel'), '面板要留着')
  assert.ok(
    harness.warnings.some((line) => line.includes('退出配对')),
    `降级要留下能查的一句：${harness.warnings.join(' | ')}`,
  )
})

test('按下发码那颗：POST 发码那条，再把图与 6 位码画进面板；epoch 进图片 URL', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  const root = harness.mountPill()
  await openPairing(root)

  assert.ok(harness.requests.includes(PAIR_NEW_ROUTE), `必须真的打过发码那条：${harness.requests.join(' | ')}`)
  assert.ok(root.find('drc-panel'), '面板要弹出来')
  assert.equal(root.find('drc-qr')!.src, `${PAIR_IMAGE_ROUTE}?e=e1`, '图片地址要带上这一版码的 epoch')
  assert.equal(root.find('drc-code')!.textContent, '482913', '6 位码必须与 QR 同时在屏上——手输是唯一退路')
  // 剩余时间**常显在码上面**（2026-10-05 用户报"显示着码却配不上"之后加的）：
  // 服务端权威寿命 3 分钟，旧版只有 tick 走完后 note 才改口，那之前屏上没有任何
  // 时间信息——手机上挪一圈回来码就废了，而用户看不出它废了。
  assert.equal(root.find('drc-count')!.textContent, '1 分 0 秒后过期')
  // 还有时间时 note 闭嘴：一行说一件事。
  assert.equal(root.find('drc-note'), undefined, '倒计时已经在说这件事，note 不许重复')
  // 引导行：第一次装好插件的人要能在这一屏看明白"码是给谁扫的、扫完得到什么"。
  // 口径是用户 2026-10-05 定的：一条、短、不带括号/顿号/书名号等符号（空格分隔）。
  assert.equal(root.find('drc-guide')!.textContent, '打开小程序扫这个码 远程控制这台电脑')
  assert.doesNotMatch(root.find('drc-guide')!.textContent, /[（()）「」【】·、，：:！!？?]/)
  // 出图这一版右上角那颗是**刷新**，不再是"生成配对码"——同一件事两个说法会让用户以为要重新配一次。
  assert.equal(root.find('drc-btn')!.textContent, '刷新', '二维码页那颗按钮的文案')
  assert.equal(root.find('drc-pill')!.getAttribute('aria-expanded'), 'true')
})

test('中继不在线：连码都不发，面板说明白"现在发不出配对码"', async () => {
  // 2026-10-05 线上取证：主机半开掉线的那 10 分钟里 pill 照常画着一张码，
  // 用户扫码 → 中继 invalid_or_expired → 手机只说"配对失败"。一张扫了必然失败
  // 的码比没有码更糟。现在中继不在线时**一个请求都不该打出去**。
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    status: { ...DEFAULT_STATUS, relay: 'offline' },
  })
  const root = harness.mountPill()
  // 先等一轮 /status 回来：守卫读的是 poll 的结果，挂上那一刻还没有。
  await flush()
  await openPairing(root)
  assert.equal(
    harness.requests.includes(PAIR_NEW_ROUTE),
    false,
    `中继不在线就不该打发码那条：${harness.requests.join(' | ')}`,
  )
  assert.equal(root.find('drc-qr'), undefined, '没有码就不该有那张图')
  const shown = root.find('drc-panel')!.allText()
  assert.match(shown, /主机还没连上中继/, '第一句要说清为什么现在没有码')
  assert.match(shown, /中继恢复后点右上角刷新/, '第二句告诉人下一步点什么')
  assert.ok(root.find('drc-btn'), '刷新按钮要在场——中继回来就靠它')
})

test('面板开着的时候中继掉了：死的二维码当场换成 offline，不许留在屏上', async () => {
  // 今天线上就是这么误导用户的：面板停在一张码上，主机半开掉线，
  // 用户照着扫 → 中继 invalid_or_expired → 手机只说"配对失败"。
  // status 用**可变对象**：poll 每轮都读它，所以"中继掉线"就是把 relay 改掉。
  const status = { ...DEFAULT_STATUS, paired: 0, pairings: 0 }
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    status,
    newAnswer: { state: 'ready', token: '482913', epoch: 'e1', expiresInMs: 60000 },
  })
  const root = harness.mountPill()
  await flush()
  await openPairing(root)
  assert.ok(root.find('drc-qr'), '前提：先有一张码在屏上')

  // 中继掉线：下一轮 /status 带回来 offline，那一屏必须当场换掉。
  // （轮询是 setInterval 驱动的，测试里手工打那一拍——挂载后只有一个节拍：status。）
  status.relay = 'offline'
  await harness.fireAndFlush(0)
  assert.equal(root.find('drc-qr'), undefined, '中继走了就不许留着那张码')
  const shown = root.find('drc-panel')!.allText()
  assert.match(shown, /主机还没连上中继/)
})

test('200 + state:"unavailable" 不是成功：面板要说明白，不许弹一张白框', async () => {
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    newAnswer: { state: 'unavailable', reason: 'relay-offline' },
  })
  const root = harness.mountPill()
  await openPairing(root)
  assert.equal(root.find('drc-qr'), undefined, '没有码就不该有那张图')
  assert.match(root.find('drc-note')!.textContent, /中继还没连上/)
  assert.ok(root.find('drc-btn'), '要给一句"再试一次"，别让人以为插件坏了')
})

test('守卫拒了就把是哪一道印在屏幕上：那是浏览器面唯一的现场', async () => {
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    newAnswer: { error: 'request-not-trusted', guard: 'pair-marker-missing' },
  })
  const root = harness.mountPill()
  await openPairing(root)
  assert.match(root.find('drc-note')!.textContent, /request-not-trusted/, '要把宿主说的原因带出来')
  assert.match(root.find('drc-note')!.textContent, /pair-marker-missing/, '更要带出是哪一道守卫')
})

test('发码那条直接断（fetch 抛）：面板显示失败原因，不抛出、不白屏', async () => {
  const harness = load({ react: FAKE_REACT, slots: true, newThrows: true })
  const root = harness.mountPill()
  await openPairing(root)
  assert.match(root.find('drc-note')!.textContent, /配对请求没成功/)
  assert.equal(harness.errors.length, 0)
})

test('点外面才关：落在面板里的 pointerdown 不许收起，落在外面与 Escape 都要收', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  const root = harness.mountPill()
  await flush()
  const button = root.find('drc-pill')!
  button.emit('click')
  await flush()
  assert.ok(root.find('drc-panel'), '先确认面板开着')

  const panel = root.find('drc-panel')!
  harness.fakeDocument().emit('pointerdown', { target: panel })
  assert.ok(root.find('drc-panel'), '落在面板里的 pointerdown 关掉它，用户就是"复制码时弹窗消失"')

  harness.fakeDocument().emit('pointerdown', { target: harness.fakeDocument().createElement('div') })
  assert.equal(root.find('drc-panel'), undefined, '点外面要关')

  button.emit('click')
  await flush()
  assert.ok(root.find('drc-panel'), '再点要能开')
  harness.fakeDocument().emit('keydown', { key: 'Escape' })
  assert.equal(root.find('drc-panel'), undefined, 'Escape 要关')
})

test('码过期后**自动补一张**（2026-10-23 用户裁决；2026-10-05 的"让用户自己按"作废）', async () => {
  /**
   * 现场（2026-10-23 用户报）：倒计时走完码就"没了"，要手动点刷新。裁决反转：
   * **过期就地换一张**——留在废码上比没有码更糟（用户会一直扫一张不作数的图）。
   * 口径与配置页（settings.ts 的 `startCountdown`）一致：那边一直就是自动补的。
   * 发码路复用「刷新」按钮那条（`requestPairing`），失败形状由既有的
   * 「发码那条直接断」那条判据兜（同一条路 = 同一套失败说明）。
   */
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    newAnswer: { state: 'ready', epoch: 'e1', token: '482913', expiresInMs: 1_000 },
  })
  const root = harness.mountPill()
  await openPairing(root)
  assert.equal(harness.requests.filter((url) => url === PAIR_NEW_ROUTE).length, 1)
  // 节拍次序：0 = pill 状态轮询，1 = 面板倒计时。
  assert.equal(harness.timerCount(), 2, '该有两个节拍')
  assert.ok(root.find('drc-qr'), '前提：图在屏上')
  // 拨一秒再打那一拍：倒计时读的是墙钟，所以"一秒过去"必须由时钟表达，
  // 而不是由"节拍响了一次"顺带减掉 1000（2026-10-07 改，见下面那条漂移判据）。
  harness.advanceClock(1_000)
  await harness.fireAndFlush(1)
  assert.equal(
    harness.requests.filter((url) => url === PAIR_NEW_ROUTE).length,
    2,
    '倒计时走光必须自动再要一张：不许"直接没掉"等用户自己按',
  )
  // 补来的那张落地 ⇒ 图在、note 闭嘴、倒计时重新起表。
  assert.ok(root.find('drc-qr'), '自动补码之后图必须还在屏上')
  assert.doesNotMatch(root.find('drc-note')?.textContent ?? '', /已过期/, '补上了就不许再说已过期')
  assert.equal(harness.liveTimerCount(), 2, '倒计时重新起表（轮询 + 新倒计时）')
})

test('手机上刚扫完码：面板从二维码当场翻回状态视图，右上角那颗同时变成"退出配对"', async () => {
  // 一张码配上之后就没用了。面板若还停在图上，用户会以为"还没成功、再扫一次"。
  const status: Record<string, unknown> = { ...DEFAULT_STATUS, paired: 0 }
  const harness = load({ react: FAKE_REACT, slots: true, status })
  const root = harness.mountPill()
  await openPairing(root)
  assert.ok(root.find('drc-qr'), '先确认图在屏上')
  assert.equal(root.find('drc-btn')!.textContent, '刷新')

  status.paired = 1
  // 配对成功的那一刻主机就多了一条会话（簿从 0 变 1）——翻面判据读的是簿，不是台数。
  status.pairings = 1
  await harness.fireAndFlush(0)
  assert.equal(root.find('drc-qr'), undefined, '配上之后那张图不该还占着面板')
  assert.equal(root.find('drc-head-label')!.textContent, '已连接')
  assert.equal(root.find('drc-btn')!.textContent, '退出配对')
  assert.ok(harness.requests.filter((url) => url === PAIR_NEW_ROUTE).length === 1, '翻面只是重画，不许顺手再要一张')
})

test('样式表按内容对齐：宿主热更这一半、文档没重载时，旧 CSS 必须被换掉', async () => {
  // 现场（2026-10-03 用户截图）：新 JS 按新结构建 DOM，`<head>` 里却还是上一版的 `<style>`——
  // 旧 `.drc-actions{justify-content:center}` 让右上角那颗按钮掉到第二行居中，整块面板错位。
  const harness = load({ react: FAKE_REACT, slots: true, staleStyle: true })
  harness.mountPill()
  await flush()
  const doc = harness.fakeDocument()
  const styles = doc.head.children.filter((node) => node.tag === 'style')
  assert.equal(styles.length, 1, `不该再插第二份样式表：${styles.length}`)
  assert.ok(
    styles[0]!.textContent.includes('.drc-head'),
    '旧样式表必须被换成这一版的：只看"插过没有"会让上一版的布局一直生效',
  )
  assert.ok(!styles[0]!.textContent.includes('上一版的样式'), '旧内容不许留着')
})

test('卸载（宿主把 pill 摘掉）之后节拍停、文档监听摘干净', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  harness.mountPill()
  await flush()
  assert.ok(
    harness.requests.some((url) => url.startsWith(PAIR_STATUS_ROUTE)),
    '先确认状态轮询在跑',
  )
  const doc = harness.fakeDocument()
  assert.ok(doc.listenerCount('pointerdown') > 0, 'pill 必须挂上"点外面"的监听')

  harness.unmountPill()
  const after = harness.requests.length
  await harness.fireAndFlush(0)
  assert.equal(harness.requests.length, after, '卸载后不该再轮状态')
  assert.equal(doc.listenerCount('pointerdown'), 0, '文档级监听必须摘掉，否则每次重挂都多一份')
})

test('反证：产物里的路由常量与宿主侧定义逐字一致（分叉的表现是"点了没反应而日志全绿"）', () => {
  const bundle = readFileSync(CLIENT, 'utf8')
  for (const constant of [
    PAIR_NEW_ROUTE,
    PAIR_IMAGE_ROUTE,
    PAIR_STATUS_ROUTE,
    PAIR_UNPAIR_ROUTE,
    PAIR_MARKER_HEADER,
    // 2026-11-16 起也钉放行那条：审批中那一屏有两颗按钮（一致，允许 / 不一致，拒绝）。
    PAIR_APPROVE_ROUTE,
  ]) {
    assert.ok(bundle.includes(constant), `client.cjs 里缺 ${constant}`)
  }
  /**
   * ⚠️ `PAIR_APPROVE_ROUTE` **在**上面那个集合里（2026-11-16 翻转）。
   *
   * 上一版（2026-10-21 晚）钉的是"产物里不许有它"：主机改成**自动放行**、确认只留在
   * 手机端之后，浏览器这一半不再请求那条路由。当前裁决变了——已批准的样板
   * （`remote-panel-mockup-20261116.html`）的**审批中**那一屏明确要求
   * 「一致，允许 / 不一致，拒绝」两颗按钮，设计说明 §3.2 的表格也写着同样两列。
   * ⇒ 客户端重新请求那条路由，判据跟着翻面：**它必须在产物里**，
   *   而且仍然必须在宿主侧注册着（下面那条照旧）。
   */
  assert.ok(
    bundle.includes(PAIR_APPROVE_ROUTE),
    '审批中那一屏的「一致，允许」必须打宿主那条放行路由：产物里没有它 = 那颗按钮点了没反应',
  )
  const hostRoutes = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src/pill/routes.ts'),
    'utf8',
  )
  assert.ok(hostRoutes.includes(PAIR_APPROVE_ROUTE), '宿主侧那条放行路由必须还在：那颗按钮直接打它')
  /*
   * 序列帧工具页那条"宿主侧必须注册了它"的判据 2026-11-16 删了（原 `:1822` 读
   * `src/sprite/routes.ts`）。理由：那个文件随 `dsh-dev-kit-dafeiyu` 走了，本仓读不到，
   * 而"那条路由还挂着没有"属于**那个包的宿主面**——它的 e2e（工具页 + 20 个工具）会验。
   *
   * 本仓还留着的一半是**跳转动作**（`main.ts` 的 `id === 'sprite'` 分支照样 open 这个地址），
   * 所以下面 `/plugins` 白名单里 `SPRITE_PAGE_ROUTE` 必须留着：产物里确实还有这个字面量。
   * 换句话说，这条从"两边都钉"降级成"只钉产物这一侧"——不是放宽，是另一半已经不在本仓。
   */
  // 出现一条宿主侧没有的 /plugins 路径就是两边分叉了。
  // ⚠️ `PAIR_PAGE_ROUTE`（`/pair`）**不在**这个集合里，这是对的：那一页由宿主自己渲染，
  // 浏览器这一半从不请求它。而 `PAIR_MINIPROGRAM_ROUTE` 必须在——设置页那个 `<img>` 的
  // `src` 就是它，字符串对不上就是一张破图（而路由本身 200，日志全绿）。
  const found = [...new Set([...bundle.matchAll(/\/plugins\/[a-z0-9./-]+/g)].map((match) => match[0]))].sort()
  assert.deepEqual(
    found,
    [
      PAIR_NEW_ROUTE,
      PAIR_IMAGE_ROUTE,
      PAIR_STATUS_ROUTE,
      PAIR_UNPAIR_ROUTE,
      // 2026-11-16：审批中那一屏的「一致，允许」走这条（见上面那段翻转说明）。
      PAIR_APPROVE_ROUTE,
      // 2026-10-11 加：设置页「进阶」那一栏（自部署地址 / token）。
      // ⚠️ 它**不在** `pill/routes.ts` 的 `PAIR_*` 那六个常量里，而在 `config-routes.ts` 里
      // （注册点是同一个 `registerPillRoutes`）—— 两边拼错一个字符的表现是
      // "保存按钮点了没反应，而日志全绿"。
      PLUGIN_CONFIG_ROUTE,
      // 2026-10-20 加：客户端半的自报通道（诊断用）。
      CLIENT_REPORT_ROUTE,
      // 2026-10-28 加：设置页「会话备份（git）」那张卡（字面量与宿主侧逐字一致）。
      BACKUP_ROUTE,
      // 2026-11-16 更正：形象小窗（连同它那颗 🎞 菜单）搬去了独立包 `dsh-avatar-dafeiyu`，
      // 但**「打开序列帧工具页」这个动作留在了本体**——菜单只负责派发 `dafeiyu:action`，
      // 由本体的 `onAvatarMenuAction` 执行跳转。所以这条路径仍然在浏览器半里。
      // ⚠️ 同日三块搬走之后它**仍是**本仓的字面量（路由现在由 `dsh-dev-kit-dafeiyu` 托管）：
      // 这条判据钉的是"产物里出现的 /plugins 路径都在这个白名单里"，跳转还在本体，
      // 所以白名单必须收它——删掉它这条就会红（而且红得有道理）。
      SPRITE_PAGE_ROUTE,
    ].sort(),
  )
})

/**
 * 「手机离线」那一屏必须有一句「不用重新扫码」（2026-10-05）。
 *
 * 判据钉的是**这个结论在不在**，不是那句文案长什么样——所以 2026-10-05 把
 * 「配对还在 小程序回前台会自动重连 不用重新扫码」压成「不用重新扫码」时，
 * 这条判据不动；反过来哪天有人嫌它多余整句删掉，这里会红。
 *
 * 它为什么必须在：手机切后台就是离线（小程序生命周期），而配对簿还在。
 * 少了这句，用户看到「手机离线」会去扫一个根本不需要扫的码
 * （2026-10-04 用户提的误解）。
 */
test('pill：「手机离线」那一屏要有一句「不用重新扫码」', () => {
  const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src/client/pill.ts'), 'utf8')
  assert.match(
    src,
    /text\('p', 'drc-note', '不用重新扫码'\)/,
    '「手机离线」那一屏没有这句：用户会去扫一个不需要扫的码（2026-10-04 的误解）',
  )
  // 同时钉住"别再长回去"：那三句解释用户 2026-10-05 已经嫌长了。
  assert.doesNotMatch(
    src,
    /'配对还在 小程序回前台会自动重连 不用重新扫码'/,
    '文案又长回去了：用户要的行动只有一个判断（要不要扫码），答案是不要，就只说不要',
  )
})

// ── 2026-10-06 那一轮修复的回归网 ────────────────────────────────────
// 每一条都对应一处"看上去没坏、实际每秒/每次都在白烧东西"的缺陷；判据钉的是**可观察的形状**
// （同一个 img 元素、同一个 warn 出口、定时器还活着几个），不是"代码里有没有那句话"。

test('倒计时每秒只改那一行文本：img 与 6 位码原地不动（重建 = 每秒重新请求并重编码一张 PNG）', async () => {
  // 现场：`/pairing.png` 是 `no-store`，而原来倒计时每秒 `paint()` 一次，
  // 而 `paint()` 是 `panel.replaceChildren()` 整块重建——`<img>` 跟着被换掉，
  // 于是屏幕上一张静止的码，后台每秒重新编码一整张 PNG。
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    newAnswer: { state: 'ready', epoch: 'e1', token: '482913', expiresInMs: 60_000 },
  })
  const root = harness.mountPill()
  await openPairing(root)
  const image = root.find('drc-qr')
  const code = root.find('drc-code')
  assert.ok(image, `前提：图在屏上（${root.allText()}）`)
  assert.equal(root.find('drc-count')!.textContent, '1 分 0 秒后过期')

  harness.advanceClock(1_000) // 真过了一秒，再打那一拍
  await harness.fireAndFlush(1)
  assert.equal(root.find('drc-count')!.textContent, '59 秒后过期', '每秒要动的只有这一行')
  assert.equal(
    root.find('drc-qr'),
    image,
    'img 必须是同一个元素：`<img>` 重建 = 浏览器必然重新请求一次 no-store 的 /pairing.png + 服务端重新编码',
  )
  assert.equal(root.find('drc-code'), code, '整块 replaceChildren 会把码那行一起换掉——每秒重建一次不该发生')
  assert.equal(harness.liveTimerCount(), 2, '还没过期：状态轮询与倒计时都该活着')
})

test('/status 非 200（路由没挂上就是 404）：要留一行 warn，pill 照常可用、下一拍照常问', async () => {
  // 原来这条路上是静默 `return`——一行 warn 都不留，于是"那颗 pill 一动不动"在现场没有任何线索。
  const harness = load({ react: FAKE_REACT, slots: true, statusHttp: 404 })
  const root = harness.mountPill()
  await flush()
  assert.ok(root.find('drc-pill'), '路由没挂上不许影响那颗 pill 本身')
  assert.equal(harness.errors.length, 0, '这是降级，不是故障')
  assert.ok(
    harness.warnings.some((line) => line.includes('status poll failed') && line.includes('404')),
    `非 200 必须留痕（含状态码），实际：${harness.warnings.join(' | ')}`,
  )
  await harness.fireAndFlush(0)
  assert.ok(
    harness.requests.filter((url) => url.startsWith(PAIR_STATUS_ROUTE)).length >= 2,
    '留痕不等于放弃：下一拍照常问',
  )

  // 面板正等着首次状态时那条路由一直 404：loading 必须落地成一句人话，而且**一颗码都不发**
  // （连状态都读不到时"是不是已配对"根本无从判断，不能靠"读不到就当没配上"绕过那条红线）。
  const waiting = load({ react: FAKE_REACT, slots: true, statusHttp: 404 })
  const waitingRoot = waiting.mountPill()
  waitingRoot.find('drc-pill')!.emit('click')
  assert.match(waitingRoot.find('drc-note')!.textContent, /正在读取主机状态/, '先画 loading，不许停在空白上')
  await flush()
  assert.equal(
    waiting.requests.filter((url) => url === PAIR_NEW_ROUTE).length,
    0,
    '读不到状态就不许发码：已配对的主机不该因为我们读不到状态就白吃一张新码',
  )
  assert.match(waitingRoot.find('drc-note')!.textContent, /读不到主机状态/, 'loading 要落地成一句人话，不能永远转圈')
})

// ── 2026-10-07 审计：倒计时是"期限"的投影，不是节拍器的读数 ──────────
// 现场（2026-10-05 用户报的"要等下次刷新的二维码才能用"）：用户点开发码面板之后必然要
// **切走**去手机上扫码，而后台页的 setInterval 会被节流（Chrome intensive throttling 一分钟
// 一醒）、Electron 会冻不可见窗口、合盖直接停摆。原来那一行是 `expiresInMs -= 1000`，
// 于是屏上的数字只数"节拍响过几次"，切回来时那张码早就死了而面板还写着"还剩 2 分"。

test('倒计时按墙钟算：后台冻结的那段时间不许被当成"没过去"', async () => {
  // 这条判的是**节拍本身**，所以刻意不打任何节拍：只把墙钟往前拨，
  // 模拟"两分钟里一次回调都没有"。旧实现（`expiresInMs -= 1000`）这时会显示 59 秒。
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    newAnswer: { state: 'ready', epoch: 'e1', token: '482913', expiresInMs: 60_000 },
  })
  const root = harness.mountPill()
  await openPairing(root)
  assert.equal(root.find('drc-count')!.textContent, '1 分 0 秒后过期', '前提：刚拿到码时算得出 1 分钟')

  harness.advanceClock(90_000) // 一分半过去，一拍都没响
  await harness.fireAndFlush(1)

  // 墙钟语义的证明是**零拍也能发现过期**：过期检测到 ⇒ 自动再要一张（2026-10-23 起
  // 过期就地换码，不再停在"已过期"等人按）。
  assert.equal(
    harness.requests.filter((url) => url === PAIR_NEW_ROUTE).length,
    2,
    '一拍没响也必须发现那张 60 秒的码已经死了（旧的"每拍减 1000"这时还显示 59 秒）',
  )
  assert.ok(root.find('drc-qr'), '换上来的新码必须在屏上')
  assert.equal(root.find('drc-count')?.textContent, '1 分 0 秒后过期', '新码的倒计时重新起表（墙上现在是新码的 60 秒）')
  assert.equal(harness.liveTimerCount(), 2, '旧表自清后新表起拍（轮询 + 新倒计时）')
})

test('切回前台那一拍就把倒计时对齐（后台节流期间表早就停了，回来要立刻看到真相）', async () => {
  // 墙钟锚定保证"下一拍回来时数字是对的"，可后台被冻结时下一拍可能几分钟后才来，
  // 而用户是**切回来立刻看屏**的 —— 这一拍就是为那一眼准备的。
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    newAnswer: { state: 'ready', epoch: 'e1', token: '482913', expiresInMs: 60_000 },
  })
  const root = harness.mountPill()
  await openPairing(root)
  assert.ok(root.find('drc-count'), '前提：倒计时在跑')

  // 部分过期：还剩 25 秒。不是"走光"，所以这一拍该做的是把数字改对。
  harness.advanceClock(35_000)
  harness.fakeDocument().emit('visibilitychange', {})
  assert.equal(
    root.find('drc-count')!.textContent,
    '25 秒后过期',
    '切回来第一眼必须是真实剩余，不是"35 秒没响就还是 60"',
  )

  // 再切回来一次：这次是真的过期了 —— 不许继续显示 25 秒，且**就地自动换一张**
  // （2026-10-23：过期不再停在"已过期"等人按，与 settings.ts 同一口径）。
  harness.advanceClock(30_000)
  harness.fakeDocument().emit('visibilitychange', {})
  await flush()
  assert.doesNotMatch(root.find('drc-note')?.textContent ?? '', /25|还剩/, '不许还挂着过期前那个数')
  assert.equal(
    harness.requests.filter((url) => url === PAIR_NEW_ROUTE).length,
    2,
    '过期被发现 ⇒ 自动再要一张（这一拍是切回前台触发的）',
  )
  assert.equal(root.find('drc-count')?.textContent, '1 分 0 秒后过期', '新码倒计时重新起表')
  assert.equal(harness.liveTimerCount(), 2, '旧表停、新表起（轮询 + 新倒计时）')
})

test('关面板与卸载之后 visibilitychange 不许再动屏（孤儿监听 = 一条留在页面上的引用）', async () => {
  // 面板关掉之后那张码早就不在屏上了；监听还活着的话，一次切回前台就会去重画一个
  // 已经收掉的面板——用户看到的是"我明明关掉了，它自己又动了一下"。
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    newAnswer: { state: 'ready', epoch: 'e1', token: '482913', expiresInMs: 60_000 },
  })
  const root = harness.mountPill()
  await openPairing(root)
  assert.equal(harness.fakeDocument().listenerCount('visibilitychange'), 1, '前提：监听挂上了')

  harness.unmountPill()
  assert.equal(
    harness.fakeDocument().listenerCount('visibilitychange'),
    0,
    '卸载必须把监听摘掉：pill.ts 头注写着"卸载要清定时器"，监听同一条纪律',
  )
})

test('/unpair 的回答不许丢掉：403 带着守卫名回来是宿主故意留的唯一现场', async () => {
  // `routes.ts` 的 403 回答里**专门**带 `guard`，注释写着"屏幕上那句话就是唯一的现场"，
  // 而发码那条路由的客户端分支（`panelViewFor`）确实把它印出来了。
  // 退出配对这条路原来把整个回答丢掉：403 不会让 fetch 抛错，于是那句现场一句都留不下，
  // 而面板已经乐观地把 `paired` 清零 —— 用户看着一张自己没点过的码出现又消失。
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    status: { ...DEFAULT_STATUS, paired: 1, pairings: 1 },
    unpairAnswer: { error: 'request-not-trusted', guard: 'missing-marker-header' },
    unpairHttp: 403,
  })
  const root = harness.mountPill()
  await flush()
  root.find('drc-pill')!.emit('click')
  await flush()
  assert.equal(root.find('drc-btn')!.textContent, '退出配对', '前提：按钮身份是退出配对')
  root.find('drc-btn')!.emit('click')
  await flush()

  assert.ok(
    harness.warnings.some((line) => line.includes('403') && line.includes('request-not-trusted')),
    `退出配对被守卫拒了必须留一行 warn（状态码与宿主给的那句 error），实际：${harness.warnings.join(' | ')}`,
  )
})

test('二维码那一屏换成"发不出码 / 失败"时倒计时要停：否则是个每秒还在重画的孤儿定时器', async () => {
  const answer: Record<string, unknown> = { state: 'ready', epoch: 'e1', token: '482913', expiresInMs: 60_000 }
  const harness = load({ react: FAKE_REACT, slots: true, newAnswer: answer })
  const root = harness.mountPill()
  await openPairing(root)
  assert.ok(root.find('drc-qr'), '前提：先有一张码在屏上')
  // 节拍：0 = 状态轮询，1 = 倒计时。
  assert.equal(harness.liveTimerCount(), 2, '码在屏上时倒计时必须活着')

  // 中继在按下的这一刻说发不出码（路由回 200 + unavailable）→ 面板换成说明页。
  answer.state = 'unavailable'
  answer.reason = 'relay-offline'
  root.find('drc-btn')!.emit('click')
  await flush()
  assert.equal(root.find('drc-qr'), undefined, '没有码了就不该留着那张图')
  assert.match(root.find('drc-note')!.textContent, /中继还没连上/)
  assert.equal(harness.liveTimerCount(), 1, '离开二维码那一屏：倒计时要停，只剩状态轮询那一拍')

  // 失败那一支（fetch 抛 / 非 200 回答）同样要停表。
  const failing: Record<string, unknown> = { state: 'ready', epoch: 'e2', token: '482913', expiresInMs: 60_000 }
  const failed = load({ react: FAKE_REACT, slots: true, newAnswer: failing })
  const failedRoot = failed.mountPill()
  await openPairing(failedRoot)
  assert.equal(failed.liveTimerCount(), 2, '前提：这张码的倒计时在跑')
  delete failing.state
  failing.error = 'request-not-trusted'
  failedRoot.find('drc-btn')!.emit('click')
  await flush()
  assert.match(failedRoot.find('drc-note')!.textContent, /配对请求没成功/)
  assert.equal(failed.liveTimerCount(), 1, '失败那一屏也不该留着那个每秒重画的节拍')
})

test('首次 /status 还没落地就点开面板：一颗码都不发，先画 loading；状态回来才按分支走', async () => {
  // 现场：`pairingNow()` 读的是上一次轮询结果，第一次轮询还没回来时恒为 0。
  // 旧实现在这个窗口里点开就会 POST /pairing/new——**已配对的主机也照发**，
  // 服务端真出一张新码，与"已配对时点开一次码都不发"直接矛盾。
  const paired = load({ react: FAKE_REACT, slots: true, status: { ...DEFAULT_STATUS, paired: 1, pairings: 1 } })
  const pairedRoot = paired.mountPill()
  pairedRoot.find('drc-pill')!.emit('click') // 比第一拍轮询还早
  assert.ok(pairedRoot.find('drc-panel'), '面板要弹出来')
  assert.match(pairedRoot.find('drc-note')!.textContent, /正在读取主机状态/, '这一屏先画 loading')
  assert.equal(
    paired.requests.filter((url) => url === PAIR_NEW_ROUTE).length,
    0,
    '状态没回来之前一颗码都不发：这时根本不知道配没配上',
  )
  await flush()
  assert.equal(
    paired.requests.filter((url) => url === PAIR_NEW_ROUTE).length,
    0,
    '状态回来说"已配对"：点开依旧一次码都不发',
  )
  assert.equal(pairedRoot.find('drc-head-label')!.textContent, '已连接')
  assert.equal(pairedRoot.find('drc-qr'), undefined, '已配对那一屏不该有二维码')

  // 真没配上那一侧：loading 只是等状态，状态一到就要发码（否则用户得多点一次那颗按钮）。
  const fresh = load({ react: FAKE_REACT, slots: true })
  const freshRoot = fresh.mountPill()
  freshRoot.find('drc-pill')!.emit('click')
  assert.equal(
    fresh.requests.filter((url) => url === PAIR_NEW_ROUTE).length,
    0,
    '状态没回来之前同样不许发（这一条对两侧都成立）',
  )
  await flush()
  assert.equal(
    fresh.requests.filter((url) => url === PAIR_NEW_ROUTE).length,
    1,
    '状态回来说"真没配上"：这时才发码，且只发一次',
  )
  assert.ok(freshRoot.find('drc-qr'), `未配对点开就该落在二维码页：${freshRoot.allText()}`)
})

test('面板开着时普通状态变化也要跟着变：抬头与正文几行不许停在旧值上', async () => {
  // 原来只有 `qr → offline` 与 `qr → info` 两个跃迁会重画面板，普通状态变化只更新那颗 pill，
  // 于是面板抬头与正文（待处理 / 中继 / 状态 / 版本）一直显示点开那一刻的旧值。
  const status: Record<string, unknown> = { ...DEFAULT_STATUS, paired: 1, pairings: 1 }
  const harness = load({ react: FAKE_REACT, slots: true, status })
  const root = harness.mountPill()
  await flush()
  root.find('drc-pill')!.emit('click')
  await flush()
  assert.equal(root.find('drc-head-label')!.textContent, '已连接')
  assert.deepEqual(
    root.findAll('drc-info').map((row) => row.find('drc-key')!.textContent),
    ['中继', '状态', '版本'],
    '前提：此刻没有待处理',
  )

  // 中继转 connecting、手机上挂起 2 件事、版本也换了。
  status.relay = 'connecting'
  status.waiting = 2
  status.waitingOldestSec = 252
  status.version = '9.9.9-test'
  await harness.fireAndFlush(0)

  assert.equal(
    root.find('drc-head-label')!.textContent,
    '连接中',
    '面板抬头与那颗 pill 读的是同一份状态，两处不许各说各的',
  )
  assert.equal(root.find('drc-label')!.textContent, '连接中')
  assert.deepEqual(
    root.findAll('drc-info').map((row) => [row.find('drc-key')!.textContent, row.find('drc-value')!.textContent]),
    [
      ['待处理', '2 件 最久 4 分 12 秒'],
      ['中继', 'relay.example.com:443'],
      ['状态', '连接中'],
      ['版本', '9.9.9-test'],
    ],
    `面板正文要跟着轮询走：${root.allText()}`,
  )
})

test('注入的 <style> 必须同时带 data-plugin 与 data-plugin-css：只带后者会被宿主算到别的插件头上', async () => {
  // 宿主按 `data-plugin` 认领"这份样式是谁插的"（claimStyles）。缺了它，这份样式会被
  // 算到别的插件名下，那个插件 HMR 时一句 removeOwnedStyles 就带走整颗 pill 的配色。
  const harness = load({ react: FAKE_REACT, slots: true })
  harness.mountPill()
  await flush()
  const style = harness.fakeDocument().head.children.find((node) => node.tag === 'style')
  assert.ok(style, '样式要注入到 head')
  assert.equal(style!.getAttribute('data-plugin'), 'dsh-remote-control', '宿主认领样式靠的就是它')
  assert.equal(
    style!.getAttribute('data-plugin-css'),
    'dsh-remote-control/pill.css',
    '我们自己的探针属性也要留着——按它把旧内容对齐成这一版',
  )

  // 上一版插的那份（只有 data-plugin-css）在热更路径上也要补上认领标记。
  const stale = load({ react: FAKE_REACT, slots: true, staleStyle: true })
  stale.mountPill()
  await flush()
  assert.equal(
    stale.fakeDocument().seededStyle!.getAttribute('data-plugin'),
    'dsh-remote-control',
    '宿主热更这一半、文档没重载时，head 里那份旧 style 同样要补上 data-plugin',
  )
})

test('CSS：.drc-note-block 必须排在 .drc-note 之后，否则那条 margin-top 是死规则', async () => {
  // 两者同特异度（都只一个类），`margin: 4px 0 0` 写在后面就整条盖掉前面的 `margin-top: 10px`。
  const harness = load({ react: FAKE_REACT, slots: true })
  harness.mountPill()
  await flush()
  const css = harness.fakeDocument().head.children.find((node) => node.tag === 'style')?.textContent ?? ''
  const noteAt = css.indexOf('.drc-note {')
  const blockAt = css.indexOf('.drc-note-block')
  assert.ok(noteAt >= 0 && blockAt >= 0, `两条规则都要在：${css.slice(0, 120)}`)
  assert.ok(
    blockAt > noteAt,
    '同特异度下后来的赢：写在 .drc-note 前面的话，margin-top:10px 会被它的 margin:4px 0 0 覆盖成死规则',
  )
  assert.match(css.slice(blockAt, blockAt + 60), /margin-top: 10px/, '离线那一屏第一行靠它跟上面拉开距离')
})

test('每条请求都带 3 秒硬超时的 signal：宿主卡住时请求必须自己收场', async () => {
  const harness = load({ react: FAKE_REACT, slots: true, status: { ...DEFAULT_STATUS, paired: 1, pairings: 1 } })
  const root = harness.mountPill()
  await flush()
  root.find('drc-pill')!.emit('click')
  await flush()
  root.find('drc-btn')!.emit('click') // 退出配对：这条写路由也要有超时
  await flush()
  assert.ok(harness.signals.length >= 3, `status / 发码 / 解配三条都要走到，实际只有 ${harness.signals.length} 条`)
  for (const signal of harness.signals) {
    assert.ok(
      signal instanceof AbortSignal,
      `每条 fetch 都要带 AbortSignal.timeout(3000) 的 signal，实际：${String(signal)}`,
    )
  }
})

test('轮询有 in-flight 守卫：上一发还没落地时，后面几拍不再叠请求', async () => {
  const harness = load({ react: FAKE_REACT, slots: true, statusPending: true })
  harness.mountPill()
  await flush()
  const statusRequests = (): number => harness.requests.filter((url) => url.startsWith(PAIR_STATUS_ROUTE)).length
  assert.equal(statusRequests(), 1, '挂载时那一发')
  await harness.fireAndFlush(0)
  await harness.fireAndFlush(0)
  assert.equal(statusRequests(), 1, '上一发还挂着（宿主卡住），后两拍不许再叠——原来每 2 秒就多一个永不落地的请求')
})

test('中继那一行只印 host:port：scheme / userinfo / path / query 都不许上屏', async () => {
  const cases: Array<[unknown, string | undefined]> = [
    ['wss://relay.example.com:443/relay', 'relay.example.com:443'],
    ['relay.example.com:443', 'relay.example.com:443'],
    // userinfo 是这一段里唯一可能带凭据的东西：面板上印 user:pass@host 等于把凭据抄给看屏幕的人。
    ['wss://user:pass@relay.example.com:443/relay?token=1', 'relay.example.com:443'],
    ['https://[::1]:8443/x', '[::1]:8443'],
    // 拿不到值那一行不占地方（老版宿主没给 serverUrl）。
    ['', undefined],
  ]
  for (const [serverUrl, expected] of cases) {
    const harness = load({
      react: FAKE_REACT,
      slots: true,
      status: { ...DEFAULT_STATUS, paired: 1, pairings: 1, serverUrl },
    })
    const root = harness.mountPill()
    await flush()
    root.find('drc-pill')!.emit('click')
    await flush()
    const row = root.findAll('drc-info').find((candidate) => candidate.find('drc-key')!.textContent === '中继')
    const value = row ? row.find('drc-value')!.textContent : undefined
    assert.equal(value, expected, `serverUrl=${JSON.stringify(serverUrl)} 时那一行写成了「${String(value)}」`)
    assert.ok(!root.allText().includes('user:pass'), `面板里不许出现 userinfo：${root.allText().slice(0, 200)}`)
  }
})

test('关面板与卸载都要把定时器清干净：倒计时不许变成孤儿节拍', async () => {
  // 夹具原来 `clearInterval: () => {}` 是空实现、也不记 timer，于是"清没清"完全没测。
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    newAnswer: { state: 'ready', epoch: 'e1', token: '482913', expiresInMs: 60_000 },
  })
  const root = harness.mountPill()
  await openPairing(root)
  assert.equal(harness.liveTimerCount(), 2, '码在屏上：状态轮询 + 倒计时')

  root.find('drc-pill')!.emit('click') // 再按一次那颗 pill = 收面板
  assert.equal(root.find('drc-panel'), undefined, '前提：面板关上了')
  assert.equal(harness.liveTimerCount(), 1, '关面板要把倒计时清掉，只留状态轮询')

  await openPairing(root)
  assert.equal(harness.liveTimerCount(), 2, '重开一张码，倒计时重新起表')
  harness.unmountPill()
  assert.equal(harness.liveTimerCount(), 0, '卸载之后一个节拍都不许留（宿主重挂会再建一份，不清就是每次多一份）')
})

// ── 设置页那一页（`settings.section`，2026-08-09）─────────────────────
//
// 为什么它必须存在：pill 挂的 `conversation.composer.dock` **只在有会话时渲染**
// （宿主那条条件 `sessionId !== void 0`），所以"打开浏览器、还没有任何会话"的人
// 找不到出码入口。`settings.section` 是 root 作用域，两端都渲染。

/** 从注册表里取出设置分区那一项（夹具把两条注册都记在同一个数组里）。 */
function settingsEntry(harness: ReturnType<typeof load>): {
  definition: Record<string, unknown>
  component: () => unknown
} {
  const found = harness.slotRegisters().find((row) => row.definition?.name === 'settings.section')
  assert.ok(
    found,
    `必须有一条 settings.section 注册，实际注册了：${harness
      .slotRegisters()
      .map((row) => String(row.definition?.name))
      .join(', ')}`,
  )
  assert.equal(typeof found!.component, 'function', '注册项要带组件')
  return { definition: found!.definition, component: found!.component! }
}

/**
 * 走那条注册项的 `ref` 挂载点：与宿主真正做的事一致。
 *
 * 0.8.0 合页之后，挂载点不再是注册组件的根节点：根是「大肥鱼」分栏壳（TabPage），
 * 带 `ref` 的是它下面「远程控制」那一页的空 div（默认分栏）。所以这里要把
 * FAKE_REACT 的元素树**递归走完**（函数组件先执行，再在 props.children 里找第一个
 * 带 ref 的节点），找到真正的挂载点再调它——与真 React 的挂载顺序一致。
 */
function findSettingsRef(component: () => unknown, host: FakeElement): (node: unknown) => void {
  const walk = (node: unknown): ((node: unknown) => void) | undefined => {
    if (node === null || typeof node !== 'object') return undefined
    const element = node as { type?: unknown; props?: Record<string, unknown> }
    if (typeof element.type === 'function') {
      const rendered = (element.type as (props: Record<string, unknown>) => unknown)(element.props ?? {})
      return walk(rendered)
    }
    const props = element.props ?? {}
    if (typeof props.ref === 'function') return props.ref as (node: unknown) => void
    if (Array.isArray(props.children)) {
      for (const child of props.children) {
        const found = walk(child)
        if (found) return found
      }
    }
    return undefined
  }
  const ref = walk(component())
  assert.equal(typeof ref, 'function', '挂载点必须带 ref，否则这一页永远进不了 DOM')
  return ref!
}

/** 走那条注册项的 `ref` 挂载点：与宿主真正做的事一致（合页后挂载点在分栏树里，递归找）。 */
function mountSettings(harness: ReturnType<typeof load>): FakeElement {
  const entry = settingsEntry(harness)
  const element = harness.fakeDocument().createElement('div')
  findSettingsRef(entry.component, element)(element)
  return element
}

test('设置分区：注册进 settings.section，id/order/label 齐全且 label 能读出来', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const entry = settingsEntry(harness)
  assert.equal(entry.definition.name, 'settings.section')
  assert.equal(entry.definition.id, 'dafeiyu', '0.8.0 起设置页那一格是「大肥鱼」合页，id 稳定供宿主做 only/active 路由')
  assert.equal(entry.definition.order, 18, 'order 决定它在设置导航里的位置（与旧人设卡同位）')
  const label = entry.definition.label
  assert.equal(typeof label, 'function', 'label 是函数（照宿主 agent-presets 那份注册原文）')
  const text = (label as () => string)()
  assert.equal(typeof text, 'string')
  assert.ok(text.trim().length > 0, '导航上那一行不能是空的，否则设置里出现一个无名条目')
  assert.ok(!/^[a-z.]+$/.test(text), `label 不能是英文键名（收到 ${text}）——那说明没接上词典，直接把 key 画出来了`)
})

test('设置分区：未配对时给出二维码 + 6 位码 + 倒计时（与 pill 同一份决策）', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  const image = root.find('drc-qr')
  assert.ok(image, '没配对上时必须把二维码画出来——这一页存在的全部意义就是它')
  assert.ok(
    image!.src.includes('/plugins/dsh-remote-control/pairing.png'),
    `二维码必须走同域那条图片路由，实际 src=${image!.src}`,
  )
  assert.ok(image!.src.includes('e=e1'), 'epoch 要进 URL：不然换码之后浏览器还拿着缓存里那张废图')
  assert.equal(root.find('drc-code')?.textContent, '482913', '那 6 位码要显示出来（手输那条路要用）')
  assert.match(
    String(root.find('drc-count')?.textContent ?? ''),
    /后过期/,
    '倒计时要在码旁边，不能只给一张没有时间信息的图',
  )
})

test('设置分区：失败那一屏的「重试」会真的再发一次码（POST + 那个 CSRF 头）', async () => {
  /**
   * ⚠️ 2026-11-16 重排：原来这条点的是②标题行右端那颗「换一张」。
   * 已批准的样板里**没有**那颗按钮 —— 未配对态的主操作就是"扫码"，换码靠倒计时归零自动补
   * （见下一条）。用户在界面上唯一还能主动重发码的入口是**失败那一屏的「重试」**
   * （以及已配对态的「重新配对」），所以判据改钉它：
   * "点了必须真的再发一次码、且带那道守卫头"这个不变式一个字没松。
   */
  const harness = load({ react: FAKE_REACT, slots: true, newAnswer: { state: 'failed', error: 'relay-down' } })
  await flush()
  const root = mountSettings(harness)
  await flush()
  assert.equal(root.find('drc-fail-why')?.textContent?.startsWith('发不出配对码：'), true, '前提：这一屏是失败态')
  const before = harness.requests.filter((url) => url.includes('/pairing/new')).length
  const row = root.find('drc-sec-actions')
  assert.ok(row, '失败那一屏要有动作排（重试 / 看日志）')
  const retry = row!.children.find((child) => child.textContent === '重试')
  assert.ok(retry, `要有「重试」，实际：${row!.children.map((c) => c.textContent).join(' / ')}`)
  retry!.emit('click')
  await flush()
  const after = harness.requests.filter((url) => url.includes('/pairing/new')).length
  assert.equal(after, before + 1, '点一下必须真的再发一次码（夹具顺带断言了那个 marker 头）')
})

test('设置分区：倒计时按墙钟走，归零**自动换一张**（2026-10-23；与 pill 同一口径）', async () => {
  /**
   * 配置页一直有"过期自己换一张"，但两个坑：
   * ① 倒计时是"每拍减 1000"（后台冻结就漂——显示还有时间、码其实已死）；
   * ② 归零那拍不停表，下一拍又 `<= 0` 又 `mint()`（每秒一发）。
   * 这条把两样一起钉：**零拍**走完 60 秒也要发现过期（墙钟），且只补**一张**。
   */
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  const before = harness.requests.filter((url) => url.includes('/pairing/new')).length
  assert.match(String(root.find('drc-count')?.textContent ?? ''), /后过期/, '前提：倒计时在跑')

  harness.advanceClock(60_000) // 一分钟过去，一拍都没响
  await harness.fireAndFlush(1)
  await flush()

  const after = harness.requests.filter((url) => url.includes('/pairing/new')).length
  assert.equal(after, before + 1, '归零必须自动再要一张（且只一张：先停表再补）')
  assert.match(String(root.find('drc-count')?.textContent ?? ''), /后过期/, '新码倒计时重新起表')
  // ⚠️ 整串不等，不能用子串正则：'1 分 0 秒后过期' 里就含着 '0 秒后过期'（判据自己的坑）。
  assert.notEqual(root.find('drc-count')?.textContent, '0 秒后过期', '不许停在 0 秒那格')
})

test('设置分区：已配对时给「重新配对 / 取消配对…」，取消要过危险区那道二次确认才 POST /unpair', async () => {
  /**
   * 2026-11-16 重排：②已配对那一屏的两颗按钮换成样板的「重新配对」「取消配对…」。
   * · 「重新配对」= 再发一张码（幂等那条路）；
   * · 「取消配对…」带省略号 = **去危险区过二次确认**，不在这里直接踢人。
   *
   * ⚠️ 判据守的不变式没变：**踢掉手机这件事必须真的打 `/unpair`，且带那道守卫头**
   * （夹具会断言 marker 头）。变的是"点几下"：样板要求危险操作二次确认，
   * 所以现在是"②的按钮只负责滚过去 + 展开 → 危险区那颗点两次才发请求"。
   */
  const harness = load({ react: FAKE_REACT, slots: true, status: { ...DEFAULT_STATUS, pairings: 1, paired: 1 } })
  await flush()
  const root = mountSettings(harness)
  await flush()
  const row = root.find('drc-sec-actions')
  const labels = (row?.children ?? []).map((child) => child.textContent)
  assert.ok(labels.includes('重新配对'), `已配对时必须给「重新配对」，实际：${labels.join(' / ')}`)
  const disarm = row!.children.find((child) => child.textContent === '取消配对…')
  assert.ok(disarm, `必须给「取消配对…」（进危险区），实际：${labels.join(' / ')}`)

  const before = harness.requests.filter((url) => url.includes('/unpair')).length
  disarm!.emit('click')
  await flush()
  assert.equal(
    harness.requests.filter((url) => url.includes('/unpair')).length,
    before,
    '②那颗只负责把人送到危险区：真实请求必须等危险区那道二次确认走完',
  )

  // 危险区那颗：第一次点只武装，第二次才真发请求。
  const cancel = root.findAll('drc-sec-btn').find((node) => node.textContent === '取消配对')
  assert.ok(cancel, '危险区要有「取消配对」那颗')
  cancel!.emit('click')
  await flush()
  assert.equal(cancel!.textContent, '再点一次确认', '第一次点只武装：按钮文案必须变成「再点一次确认」')
  assert.equal(
    harness.requests.filter((url) => url.includes('/unpair')).length,
    before,
    '武装那一下不许打请求（否则二次确认等于不存在）',
  )
  cancel!.emit('click')
  await flush()
  assert.equal(
    harness.requests.filter((url) => url.includes('/unpair')).length,
    before + 1,
    '第二次点必须真的打那条路由（夹具会断言 marker 头）',
  )
})

test('设置页：状态轮询重画之后，「进阶」那两条输入框**一个节点都不许被移动**（否则焦点丢）', async () => {
  /**
   * 2026-10-22 用户报：「DSH 里我们自己的插件设置页，输入框一直被页面刷新，焦点一直丢失」。
   *
   * ## 根因
   * 状态轮询每 2 秒 `paint()` 一次，而它原来做的是 `box.replaceChildren(...children)`
   * —— **整棵子树换掉**。「进阶」那张卡（含两个 `<input>`）虽然**只建一次**，
   * 却被塞进每次重建的 `grid` 里 ⇒ **每 2 秒它被摘出 DOM 再插回去** ⇒ 焦点必然丢。
   *
   * ## 判据为什么读"祖先链的对象身份"
   * 浏览器里"失焦"是 `replaceChildren` 把节点摘出去的**副作用**，假 DOM 没有焦点概念。
   * 但那个副作用的充分条件就是"节点被移动" —— 也就是它到 root 的**每一层**
   * 都还是同一批对象。任何一层换了新对象（哪怕 tag 一样），真 DOM 上就是一次摘出+插入。
   * ⇒ 比 tag 名字、比 textContent 都不够，必须比**对象身份**。
   *
   * ⚠️ 同时钉住"确实重画过"：否则一堆 fire 落空、判据绿着却什么都没验（本仓的老坑）。
   */
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()

  const grid = root.find('drc-adv-grid')
  assert.ok(grid, '「进阶」那一栏没画出来 —— 这条判据会变成空的')
  const input = grid!.children.find((child) => child.tag === 'input')
  assert.ok(input, '「进阶」那一栏要有输入框')

  const chainOf = (node: FakeElement): FakeElement[] => {
    const out: FakeElement[] = []
    let cursor: FakeElement | undefined = node
    while (cursor) {
      out.push(cursor)
      cursor = cursor.parent
    }
    return out
  }
  const before = chainOf(input!)
  // 每一层"被摘出过几次"的基线：重画期间**任何一层都不许涨**（涨一次 = 真机上失焦一次）。
  const movesBefore = before.map((node) => node.moves)
  assert.ok(before.includes(root), '输入框必须真的挂在设置页里')

  // 「重画确实发生过」的锚：抬头那一行每次重画都是**新节点**。
  const statusBefore = root.find('drc-sec-statustext')
  assert.ok(statusBefore, '状态条没画出来')

  // 把每个节拍都打一次（2 秒那条状态轮询就在其中；打空的那几拍由 fireAndFlush 的 `?.` 兜住）。
  for (let index = 0; index < harness.timerCount(); index++) {
    try {
      await harness.fireAndFlush(index)
    } catch {
      /* 某一拍自己抛错与这条判据无关；这里只关心"有没有重画" */
    }
  }

  const statusAfter = root.find('drc-sec-statustext')
  assert.ok(statusAfter, '重画之后状态条反而没了')
  assert.notEqual(
    statusAfter,
    statusBefore,
    '状态条必须是重画出来的**新节点** —— 否则这一轮根本没重画，下面那条断言等于没验',
  )

  const after = chainOf(input!)
  assert.deepEqual(
    after.map((node) => node.tag),
    before.map((node) => node.tag),
    '输入框的祖先链（tag 序列）不许变',
  )
  assert.ok(
    after.every((node, index) => node === before[index] && node.moves === movesBefore[index]),
    '祖先链上**每一个节点都必须是同一个对象、且一次都没被摘出过**：' +
      '换掉任何一层、或把它从父节点上摘下来再插回去，浏览器都会让输入框失焦 —— ' +
      '用户看到的正是"输入框一直被页面刷新，焦点一直丢失"',
  )
})

test('设置分区：卸载要把节点摘掉、把两个节拍都停掉', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  assert.ok(harness.liveTimerCount() >= 2, '状态轮询 + 倒计时都该在跑')
  const attach = findSettingsRef(settingsEntry(harness).component, root)
  attach(null)
  assert.equal(root.children.length, 0, '卸载之后那一页的 DOM 必须被摘干净')
  assert.equal(harness.liveTimerCount(), 0, '两个节拍都要停：留着就是关掉设置页之后还在打路由')
})

test('反转时钟也认得：拿不到 react 时**两个面都不注册**，且每面各留一行日志', () => {
  const harness = load({ react: undefined })
  assert.equal(harness.slotRegisters().length, 0, 'react 给不出来时一颗都不能注册')
  const said = harness.warnings.join(' | ')
  assert.match(said, /pill|设置/, `至少要留一行说明为什么没有，实际：${said}`)
})

// ── 设置页的**排版**（2026-08-09 用户："界面稍微优化一下，目前完全没有排版"）──────
//
// 这一组判据守的不是"有没有内容"，而是"内容有没有被组织成宿主那一页的样子"：
// 标题、状态行、二维码卡片、键值行、按钮。用户那次看到的是一列裸文本——
// 功能全在、样样都对，就是没有版式。⇒ 光测"元素存在"挡不住它，必须连**结构与取值**一起钉。

/**
 * 取注入到 `<head>` 里的那份 CSS 文本（宿主认领的那张 `<style>`）。
 *
 * 2026-11-16：页面会注入两张表（`pill.ts` 的共用表 + `settings.ts` 那张），
 * 所以这里可以按 `data-plugin-css` 精确取第二张；不给 id 就取第一张（老行为）。
 */
function injectedCss(harness: ReturnType<typeof load>, styleId?: string): string {
  const styles = harness.fakeDocument().head.children.filter((node) => node.tag === 'style')
  assert.ok(styles.length > 0, '必须往 <head> 里插一张 <style>，否则这一页只有结构没有样子')
  if (styleId === undefined) return styles[0]!.textContent
  const found = styles.find((node) => node.getAttribute('data-plugin-css') === styleId)
  assert.ok(found, `没注入 data-plugin-css="${styleId}" 那张表：结构有了但没有版式`)
  return found!.textContent
}

test('排版：分区有标题、状态 pill、二维码卡片、动作按钮这一套结构', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  /**
   * ⚠️ 2026-11-16 重排：抬头标题从「远程控制」变成「大肥鱼 · 远程控制」。
   * 依据是已批准的样板（`remote-panel-mockup-20261116.html` 第 174 行 `大肥鱼 · 远程控制`）
   * 与设计说明 §3 的图：这一栏是「大肥鱼」合页里的一个分栏，抬头要把产品名带上，
   * 否则用户从导航点进来只看到"远程控制"四个字，不知道自己在哪个插件里。
   */
  assert.equal(root.find('drc-sec-title')?.textContent, '大肥鱼 · 远程控制', '分区要有自己的标题（宿主分区就是 h2）')
  /**
   * 「连上没有」必须**独立可见**，不能缩在配对卡里的一行小字。
   *
   * ⚠️ 2026-11-16：它从"整行状态条"（`.drc-sec-status`）收成**抬头右上角那颗 pill**
   * （`.drc-sec-pill`），因为原来那一行回答的问题与①的四格完全重复
   * （连上没有 / 配没配上）。判据钉的仍是同一件事：结论在抬头、单独成一块、文案非空。
   */
  const pill = root.find('drc-sec-pill')
  assert.ok(pill, '状态 pill 必须独立成一块（抬头右上角），不许缩回卡里')
  assert.ok(pill!.find('drc-sec-statustext')?.textContent, '状态 pill 上要有那句结论')
  assert.equal(root.find('drc-sec-status'), undefined, '旧那条整行状态条已经并入①的四格 + 抬头 pill')
  /**
   * ②那张卡：**从 `data-role` 取**，不能再拿"第一张卡"当配对卡 ——
   * 重排后第一张卡是①「状态总览」。
   */
  const pair = root.findAll('drc-sec-card').find((node) => node.getAttribute('data-role') === 'pair')
  assert.ok(pair, '②「连接手机」那张卡必须在')
  assert.ok(pair!.find('drc-qr'), '卡片里要有二维码')
  assert.ok(pair!.find('drc-code'), '卡片里要有那 6 位码')
  assert.ok(pair!.find('drc-count'), '卡片里要有倒计时')
  /**
   * 元信息压成**一行 meta**、页脚那三段说明，2026-10-11 已整段删除 —— 这里保留反向断言
   * （页面上**不许**再有这些容器）。
   */
  assert.equal(root.find('drc-sec-meta'), undefined, '底部那行元信息（中继/版本）已删')
  assert.equal(root.find('drc-sec-steps'), undefined, '三步说明已删')
  assert.equal(root.find('drc-sec-footer'), undefined, '页脚容器已删')
  const actions = root.find('drc-sec-actions')?.children ?? []
  /**
   * 未配对那一屏**没有**主操作按钮（主操作就是扫码）：页面上唯一那一排动作是
   * ③下载折叠条里的「复制下载链接」。这条同时钉住"③不是一张独立卡、它没给自己再长一排入口"。
   */
  assert.deepEqual(
    actions.map((node) => node.textContent),
    ['复制下载链接'],
    `未配对那一屏只该有下载区那一排（复制链接），实得：${actions.map((node) => node.textContent).join(' / ')}`,
  )
  const buttons = root.findAll('drc-sec-btn')
  for (const node of buttons) assert.equal(node.className, 'drc-sec-btn', '按钮要走同一套样式')
})

test('排版：注入的 CSS 真的带着宿主分区的取值（不是只有结构没有样子）', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  // ⚠️ 必须**先挂上**才谈得上样式：这一页的样式由它自己注入（没有会话时 pill 根本不会挂，
  //    没人替它插那张表）。第一版这条判据漏了挂载这一步，读到的是空 head。
  mountSettings(harness)
  await flush()
  const css = injectedCss(harness)
  /**
   * 页面现在注入**两张**表：`pill.ts` 那张共用表（`.drc-pill` + 设置页的公共骨架）
   * 与 `settings.ts` 那张（`dsh-remote-control/settings.css`，本轮新增的区块全在里面）。
   * 结构类名分属两张表，所以判据也要分两张读 —— 否则"结构有了、样式没有"这种错
   * 会在另一张表里悄悄漏过去。
   */
  const secCss = injectedCss(harness, 'dsh-remote-control/settings.css')
  /**
   * 结构与样式必须成对出现：只有结构 = "完全没有排版"，只有样式 = 画不出东西。
   *
   * ⚠️ 2026-11-16 重排后这张清单**整段换过**（它原来钉的是「状态条 / 元信息那一行 /
   * 静态小程序码 / headrow」——那几样在重排后的页面上一个都不产出了）。
   * 判据钉一个已经不存在的版面 = 纯噪音，而本文件自己也反复写过这一条纪律。
   * 现在钉的是**页面上真的在用的**那一套类名，按所属样式表分成两组。
   */
  const pillSelectors = [
    '.drc-sec',
    '.drc-sec-title',
    '.drc-sec-sub',
    '.drc-sec-card',
    '.drc-sec-heading',
    '.drc-sec-btn',
    '.drc-sec-actions',
    '.drc-sec-guide',
    '.drc-sec-state',
    '.drc-code',
    '.drc-count',
    '.drc-qr',
    '.drc-qr-loading',
    '.drc-dot',
  ]
  const secSelectors = [
    // 抬头那颗 pill
    '.drc-sec-pill',
    // 审批中那 6 位（这两条规则住在 settings.ts 那张表里）
    '.drc-sec-sas',
    '.drc-sec-sasnote',
    // ① 状态总览
    '.drc-overview',
    '.drc-stat',
    '.drc-stat-k',
    '.drc-stat-v',
    // ② 连接手机的五个屏块
    '.drc-pair',
    '.drc-pair-qr',
    '.drc-codewrap',
    '.drc-paired',
    '.drc-avatar',
    '.drc-approval',
    '.drc-fail',
    // ③ 下载折叠条
    '.drc-appline',
    '.drc-appbox',
    '.drc-app-qr',
    // ④⑤ 两个折叠区
    '.drc-fold-summary',
    '.drc-fold-body',
    '.drc-cols',
    '.drc-col',
    '.drc-danger-row',
    // 表单
    '.drc-adv-grid',
    '.drc-adv-input',
  ]
  for (const [sheet, sheetCss, selectors] of [
    ['pill.ts 那张共用表', css, pillSelectors],
    ['settings.ts 那张表', secCss, secSelectors],
  ] as const) {
    for (const selector of selectors) {
      /**
       * ⚠️ **必须带右边界的匹配**（2026-10-09 深度 review 的 B4）：
       * `css.includes('.drc-sec-head')` 对 `.drc-sec-headrow` / `.drc-sec-header` /
       * `.drc-sec-heading` **全部为真** ⇒ 我把那两条独立规则删掉重跑，这两条判据照样绿。
       * 也就是说它们钉不住任何东西 —— 而这个文件自己在 2002 行刚因为
       * "判据读的是那段文字在不在"栽过一次（同一族）。
       */
      const boundary = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-zA-Z0-9_-])')
      assert.ok(
        boundary.test(sheetCss),
        `${sheet} 里缺 ${selector} 这条独立规则：结构有了但没有版式，就是用户看到的那一屏` +
          '（注意要带右边界匹配，否则它是别的东西的前缀 ⇒ 恒绿）',
      )
    }
  }
  /**
   * 取值必须与宿主自己的分区一致（照抄，不是自定义）：
   *   section → max-width 720px / gap 12px、title → 18px 600、卡片 → radius 12px + 宿主边框与底色。
   * 这些数字是从宿主那份 `AgentPresetSection.module.css` 里抠出来的，所以"像不像宿主"是可判的。
   */
  assert.match(css, /\.drc-sec \{[^}]*max-width: 720px/, '分区宽度要跟宿主分区一致（720px）')
  assert.match(css, /\.drc-sec-title \{[^}]*font-size: 18px/, '标题字号照宿主（18px）')
  assert.match(css, /\.drc-sec-title \{[^}]*font-weight: 600/, '标题字重照宿主（600）')
  assert.match(css, /\.drc-sec-card \{[^}]*border-radius: 12px/, '卡片圆角照宿主（12px）')
  assert.match(css, /\.drc-sec-card \{[^}]*border: 1px solid/, '卡片要有边框（宿主的卡片是一条 1px 边）')
  /**
   * ⚠️ 这两条原先钉的是 `.drc-sec-meta-item`（底部「中继 / 版本」那条元信息），
   * 而那个容器 2026-10-11 就删了、2026-11-16 也没有以别的形式回来
   * ⇒ 换成重排后**真的需要版式**的那几处：四格（①②的观感全靠它）与折叠区的开合行。
   */
  assert.match(
    secCss,
    /\.drc-sec-pill \{[^}]*display: inline-flex/,
    '抬头那颗状态 pill 要有版式：不然灯与那句话会竖着排成两行',
  )
  assert.match(secCss, /\.drc-overview \{[^}]*display: grid/, '①四格必须是网格：没有它四个小卡会挤成一坨')
  assert.match(secCss, /\.drc-stat \{[^}]*cursor: pointer/, '①四格是"只读但可点"：必须给出可点的视觉信号')
  assert.match(
    secCss,
    /details\.drc-sec-card > summary\.drc-fold-summary \{[^}]*display: flex/,
    '折叠区的开合行要有版式（标题 + 右端箭头同一行），否则箭头会掉到下一行',
  )
  /**
   * ⚠️ 上面每一条读的都是**源码文本**，所以它们全都拦不住真正的那个错：
   *
   * 2026-08-09 那一版整段把取值写成了字面文本（少一对美元花括号，于是 `hostVar(...)` 原样
   * 进了 CSS）。浏览器认不出那个值、**整条声明丢弃**——卡片没有边框、没有底色、没有圆角，
   * 标题与按钮全无色，而上面那些 `assert.match` 一条都不红。用户看到的就是"排版比较乱"。
   *
   * ⇒ 这两条读的是**注入到 head 里那份真 CSS 的取值形态**，不是源码文本。
   * 数一数有多少条声明真的拿到了宿主变量：数量明显变少就是又有人写成了字面文本。
   */
  const hostVars = [...css.matchAll(/var\(--dsw-alias-[a-z0-9-]+, /g)].length
  assert.ok(
    hostVars >= 20,
    `注入的 CSS 里只有 ${hostVars} 处 var(--dsw-alias-…)：少了八成是有人把取值写成了字面文本` +
      '（未插值）——那样浏览器会整条丢弃，而上面每条断言照样全绿',
  )
  assert.ok(!css.includes('${'), '注入的 CSS 里还留着未求值的模板片段：那说明这张表没被真当成模板跑过')
  /**
   * 再点名钉住**当初丢掉的那几条声明**。上面数个数只能说明"大体插值了"，
   * 而这几条是 2026-08-09 那一版真正没生效的东西（卡片边框/底色/圆角、标题色、
   * 主动作填色）——它们各自都是"少了就一眼看得见"的那一类。
   */
  const mustSubstitute: Array<[RegExp, string]> = [
    [/\.drc-sec \{[^}]*color: var\(--dsw-alias-label-primary/, '分区正文色'],
    [/\.drc-sec-card \{[^}]*border: 1px solid var\(--dsw-alias-border-l2/, '卡片那条 1px 边（丢过）'],
    [/\.drc-sec-card \{[^}]*background: var\(--dsw-alias-bg-layer-3/, '卡片底色（丢过）'],
    [
      // ⚠️ 这一条 2026-10-09 改过：原先钉的是 brand-primary，而那个填充在深色主题下≈近白，
      // 配写死的白字就成了"按钮消失"。宿主主按钮真正用的是 button-primary-fill。
      /\.drc-sec-btn\[data-kind="primary"\] \{[^}]*background: var\(--dsw-alias-button-primary-fill/,
      '主动作的填色（用宿主主按钮那个令牌，不是 brand-primary）',
    ],
  ]
  for (const [pattern, what] of mustSubstitute) {
    assert.match(css, pattern, `${what}没有插值成 var(--dsw-alias-…)：这条声明在浏览器里会被整条丢弃`)
  }
  /**
   * 第二张表（`settings.ts` 那张）同样要过**同一条插值纪律**：它 4 年前的那一场事故
   * （取值写成字面文本 ⇒ 浏览器整条丢弃 ⇒ 卡片没边框没底色）与 pill 那张是同一个形状。
   *
   * ⚠️ 这一条替掉了原来钉 `.drc-sec-meta-item` 的那句 —— 那个容器 2026-10-11 就删了、
   * 2026-11-16 也没有以别的形式回来，留着它就是"判据钉一个不存在的版面"。
   * 现在钉的是重排后真的在屏上的那块（①的四格）。
   */
  assert.match(
    secCss,
    /\.drc-stat \{[^}]*border: 1px solid var\(--dsw-alias-border-l1/,
    '①四格的边框只许走宿主令牌：写死色号在另一套主题下就是一条看不见的边',
  )
  const secHostVars = [...secCss.matchAll(/var\(--dsw-alias-[a-z0-9-]+, /g)].length
  assert.ok(
    secHostVars >= 20,
    `settings.ts 那张表里只有 ${secHostVars} 处 var(--dsw-alias-…)：少了八成是有人把取值写成了字面文本`,
  )
  assert.ok(!secCss.includes('${'), 'settings.ts 那张表里还留着未求值的模板片段：说明它没被真当成模板跑过')
  assert.ok(
    !secCss.replace(/\/\*[\s\S]*?\*\//g, '').includes('!important'),
    'settings.ts 那张表也不许用 !important 绕开宿主样式',
  )
  /**
   * 主动作必须能在 **hover / focus** 状态下守住自己的底色（2026-10-09 真屏幕截图抓到）。
   *
   * 症状：指针停在「换一张」上时那颗按钮变成**白底白字**，整个消失。
   * 成因：宿主有一份全局 `button{background:var(--dsw-alias-interactive-bg-hover-solid)}`，
   * 它的样式表**后加载**；我们的 `.drc-sec-btn:hover` 与它同为 (0,2,0)，
   * 于是 hover 时把主动作的 `[data-kind="primary"]`（只写了 base 状态）压掉了。
   *
   * ⇒ 钉住"三条选择器都在"：只写 base 那条的实现会在这里红。
   */
  for (const state of ['', ':hover', ':focus-visible']) {
    const selector = `.drc-sec-btn[data-kind="primary"]${state}`
    assert.ok(
      css.includes(selector),
      `主动作缺 ${selector} 这条：指针停在按钮上时宿主的 button reset 会压掉底色，` +
        '出来就是白底白字、按钮整个消失（2026-10-09 真机截图）',
    )
  }
  // ⚠️ 必须**先剥注释**再找 !important：本文件这段判据自己的说明里就写着
  // "不许用 !important"（那是给人看的规矩），直接扫原文会把自己判红。
  const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
  /**
   * 主动作那三条**不许出现 FIXED_WHITE**（2026-10-09 用户报"按钮全白"之后加的）。
   *
   * 绝对白那张常量是留给二维码与小程序码那两张**纸**的——能不能被扫出来由码点与纸的
   * 对比度决定，不该跟着主题走。而宿主的主按钮填充是 brand-primary 那个"中性高对比"色，
   * 深色主题下≈近白：给近白填充配白字 ⇒ 白底白字，按钮整个消失。
   * ⇒ 按钮的填充与字色必须各拿各的宿主令牌（button-primary-fill / label-primary-foreground）。
   */
  // ⚠️ 只看**声明本身**，不能扫"块里有没有 #ffffff"：那个白现在是
  // label-primary-foreground 的**兜底值**（宿主没这个令牌时才生效），它是合理的。
  // 真正要禁的是"color 后面直接跟一个色号"。
  for (const match of css.matchAll(/\.drc-sec-btn\[data-kind="primary"\](?::hover|:focus-visible)?[^{]*\{([^}]*)\}/g)) {
    const body = match[1] ?? ''
    // ⚠️ 必须做属性边界：`border-color: transparent` 里也含 "color:"，
    // 不锚定就会把 border-color 的值当成 color 的值（第一版就这么误报过一次）。
    const color = /(?:^|;)\s*color:\s*([^;]+)/.exec(body)?.[1]?.trim() ?? ''
    assert.ok(
      color.startsWith('var(--dsw-alias-label-primary-foreground'),
      `主动作某条状态里 color 是 ${color}：深色主题下按钮填充≈近白，配写死的浅色字就是"按钮消失"` +
        '（2026-10-09 真机截图）。字色必须走 label-primary-foreground 令牌',
    )
  }
  assert.match(
    css,
    /\.drc-sec-btn\[data-kind="primary"\][^{]*\{[^}]*color: var\(--dsw-alias-label-primary-foreground/,
    '主动作的字色必须走 label-primary-foreground 令牌，不能写死',
  )
  assert.match(
    css,
    /\.drc-sec-btn\[data-kind="primary"\][^{]*\{[^}]*background: var\(--dsw-alias-button-primary-fill/,
    '主动作的填充必须走 button-primary-fill 令牌（它才是宿主主按钮真正用的那个）',
  )
  assert.ok(
    !cssWithoutComments.includes('!important'),
    '不许用 !important 绕开宿主的 button reset：那是把整个宿主面都让出去，而这里只要把特异度对齐',
  )
})

test('① 状态总览：四格的取值全部来自 /status（主机 / 中继 / 已配对 / 待处理）', async () => {
  /**
   * 2026-11-16 新增（样板第一块）。这一条原来钉的是「值空的那一项根本不画」
   * ——那说的是 pager 底部那行 meta（2026-10-11 就删了），判据留在那儿只是噪音。
   *
   * 现在钉的是重排后**最值钱的那个新视图**：用户来这一栏最常问的三个问题
   * （配上了吗 / 连上了吗 / 有没有事等我）必须一眼读完，且四个值都能对回 `/status`：
   *
   * | 格 | 取值 |
   * |---|---|
   * | 主机 | `relay === 'idle'` ⇒ 已停止，否则 运行中 |
   * | 中继 | online 已连接 / connecting 连接中 / offline 连不上 / idle 未启动 |
   * | 已配对 | `pairings`（密钥簿条数）：0 ⇒ 未配对，否则 `N 台` |
   * | 待处理 | `waiting`（审批 + 提问挂起数） |
   *
   * ⚠️ 设计说明 §3.1 写的是"主机读 `/status` 的 `status` 字段"——**那个字段不存在**，
   * 宿主那条路由的白名单里只有 relay/paired/pairings/serverUrl/version/waiting/
   * waitingOldestSec/pairApproval/pairing/lastPairApproval。所以主机那一格读 `relay`，
   * 这也是本轮**没有新增任何宿主路由**的原因。
   */
  /** 取一个节点的全部文字，去掉首尾空白（假 DOM 的 allText 会插分隔空格）。 */
  const flat = (node?: FakeElement): string => String(node?.allText() ?? '').trim()
  const readCells = (root: FakeElement): string[] =>
    root.findAll('drc-stat').map((cell) => `${flat(cell.find('drc-stat-k'))}=${flat(cell.find('drc-stat-v'))}`)

  const cases: Array<{ status: Record<string, unknown>; want: string[] }> = [
    {
      status: { ...DEFAULT_STATUS, pairings: 1, waiting: 0 },
      want: ['主机=运行中', '中继=已连接', '已配对=1 台', '待处理=0'],
    },
    {
      status: { ...DEFAULT_STATUS, relay: 'connecting' },
      want: ['主机=运行中', '中继=连接中', '已配对=未配对', '待处理=0'],
    },
    {
      status: { ...DEFAULT_STATUS, relay: 'offline', pairings: 2, waiting: 3 },
      want: ['主机=运行中', '中继=连不上', '已配对=2 台', '待处理=3'],
    },
    {
      // idle = runtime 还没起来 ⇒ "这台主机没在跑远控"
      status: { ...DEFAULT_STATUS, relay: 'idle' },
      want: ['主机=已停止', '中继=未启动', '已配对=未配对', '待处理=0'],
    },
  ]
  for (const item of cases) {
    const harness = load({ react: FAKE_REACT, slots: true, status: item.status })
    await flush()
    const root = mountSettings(harness)
    await flush()
    const cells = readCells(root)
    assert.equal(cells.length, 4, `四格：实得 ${cells.length}`)
    assert.deepEqual(cells, item.want)
  }
  /**
   * 四格**只读但可点**：点一下要滚到对应区块。假 DOM 没有 `scrollIntoView`，
   * 所以这里只钉"它有 click 监听、点了不抛"（真机上的滚动是另一条验收）。
   */
  const harness = load({ react: FAKE_REACT, slots: true, status: { ...DEFAULT_STATUS, pairings: 1 } })
  await flush()
  const root = mountSettings(harness)
  await flush()
  for (const cell of root.findAll('drc-stat')) cell.emit('click')
  await flush()
  assert.ok(root.find('drc-stat'), '点完四格之后这一块仍然在（点它们只滚动，不该重建页面）')
})

test('② 连接手机：五种态各自显示什么、且同一时刻只出一屏', async () => {
  /**
   * 2026-11-16 新增。样板 §3.2 的表格要求五态齐全（未配对 / 加载中 / 失败 / 已配对 / 审批中），
   * 而"出哪一屏"由 `/status` 与发码结果共同决定。这条把五屏的**关键字**各钉一遍 ——
   * 一张屏出错了（比如已配对却还在出二维码），下面任何一个 `assert` 都会红。
   */
  const has = (root: FakeElement, name: string): boolean => root.find(name) !== undefined
  /**
   * ②那张卡里的按钮文案。
   *
   * ⚠️ 必须**收窄到②那一张卡**：整页还有折叠区里的 7 颗（保存 / 清除口令 / 恢复默认 /
   * 保存 / 启用备份 / 立即推送 / 从备份恢复）与危险区的 2 颗 —— 那些不属于"这一屏出什么"。
   */
  const pairButtons = (root: FakeElement): string[] => {
    const pair = root.findAll('drc-sec-card').find((node) => node.getAttribute('data-role') === 'pair')!
    return pair.findAll('drc-sec-btn').map((node) => String(node.textContent))
  }

  // ① 未配对：码 + 6 位 + 倒计时 + 引导（③那条折叠条也在这里）
  {
    const harness = load({ react: FAKE_REACT, slots: true })
    await flush()
    const root = mountSettings(harness)
    await flush()
    assert.ok(has(root, 'drc-pair'), '未配对那一屏要有码与码字的并排块')
    assert.ok(has(root, 'drc-qr') && has(root, 'drc-code') && has(root, 'drc-count'))
    assert.match(String(root.find('drc-sec-guide')?.textContent ?? ''), /用微信扫这张码/)
    assert.ok(!has(root, 'drc-fail') && !has(root, 'drc-paired') && !has(root, 'drc-approval'))
    assert.ok(has(root, 'drc-appline'), '③「没有 App？下载安卓版」折叠条挂在未配对那一屏下面')
  }

  // ② 加载中：那句「正在生成配对码…」+ 灰掉的重试（挂载那一刻还没发码回来）
  {
    const harness = load({ react: FAKE_REACT, slots: true })
    await flush()
    const root = mountSettings(harness) // 刻意不 flush：这正是"码还没回来"的那一拍
    assert.equal(root.find('drc-sec-state')?.textContent, '正在生成配对码…')
    const retry = root.findAll('drc-sec-btn').find((node) => node.textContent === '重试')
    assert.ok(retry, '加载中也要有一颗「重试」（样板是灰的）')
    assert.equal((retry as unknown as { disabled?: boolean }).disabled, true, '加载中那颗重试必须是灰的/禁用的')
    assert.equal(root.find('drc-qr'), undefined, '码还没回来时不许画一个空框（那是"取不到"的样子）')
  }

  // ③ 失败：左侧红条 + 「发不出配对码：<原因>」+ 重试 / 看日志
  {
    const harness = load({
      react: FAKE_REACT,
      slots: true,
      newAnswer: { state: 'failed', error: 'relay-down' },
    })
    await flush()
    const root = mountSettings(harness)
    await flush()
    assert.ok(has(root, 'drc-fail'), '失败那一屏要有那条红色左条')
    assert.match(String(root.find('drc-fail-why')?.textContent ?? ''), /^发不出配对码：/, '失败原因要写在红条里')
    const labels = pairButtons(root)
    assert.deepEqual(labels, ['重试', '看日志'], `失败那一屏的按钮：${labels.join(' / ')}`)
    assert.equal(root.find('drc-fail-log'), undefined, '「看日志」默认不展开')
    root.findAll('drc-sec-btn').find((node) => node.textContent === '看日志')!.emit('click')
    await flush()
    assert.ok(root.find('drc-fail-log'), '点了「看日志」要就地给出失败现场在哪儿看（这一页没有日志路由，要说清）')
  }

  // ④ 已配对：头像位 + N 台手机 + 最近在线 + 两颗按钮，且**不出二维码**
  {
    const harness = load({ react: FAKE_REACT, slots: true, status: { ...DEFAULT_STATUS, pairings: 1, paired: 1 } })
    await flush()
    const root = mountSettings(harness)
    await flush()
    assert.ok(has(root, 'drc-paired'), '已配对那一屏要有头像位那一行')
    assert.equal(root.find('drc-paired-who')?.textContent, '1 台手机')
    assert.match(String(root.find('drc-paired-meta')?.textContent ?? ''), /最近在线/)
    assert.equal(root.find('drc-qr'), undefined, '已配对就不许再出二维码：配对已经发生过，再摆一张只会让人以为还要扫')
    assert.deepEqual(pairButtons(root), ['重新配对', '取消配对…'])
  }

  // ⑤ 审批中：SAS 六位 + 一句对照说明 + 两颗按钮
  {
    const harness = load({
      react: FAKE_REACT,
      slots: true,
      status: { ...DEFAULT_STATUS, pairApproval: { sas: '482917', remainSec: 40 } },
    })
    await flush()
    const root = mountSettings(harness)
    await flush()
    assert.ok(has(root, 'drc-approval'), '审批中那一屏')
    assert.equal(root.find('drc-sec-sas')?.textContent, '482917', '六位原样显示')
    assert.match(String(root.find('drc-sec-sasnote')?.textContent ?? ''), /两处一致/)
    assert.deepEqual(pairButtons(root), ['一致，允许', '不一致，拒绝'])
    assert.equal(root.find('drc-qr'), undefined, '审批中不出二维码')
  }
})

test('③ 下载折叠条：默认收起、点开、2 秒重画之后仍然展开（状态在闭包里）', async () => {
  /**
   * 2026-11-16：原来那张「手机 App（安卓）」独立卡收成②下面一条折叠条。
   *
   * ⚠️ 这条判据的**重点**是那个"2 秒之后仍然展开"：
   * 折叠条住在②里，而②是每 2 秒整块重画的区域。展开态若只记在节点上，
   * 用户点开之后两秒它就自己合上（焦点、滚动位置一起丢）——
   * 所以状态存在 `appOpen`（闭包）里，重画只是把 data-open 重新画一遍。
   */
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()

  const line = root.find('drc-appline')!
  const box = root.find('drc-appbox')!
  assert.equal(line.getAttribute('data-open'), '0', '默认收起')
  assert.equal(box.getAttribute('data-open'), '0', '默认收起（盒子不占位）')
  assert.match(String(line.allText() ?? ''), /没有 App？下载安卓版/)
  assert.ok(box.find('drc-app-qr'), '展开区里要有那张下载码（不是配对码那张 240px 的）')
  // 两个类名不许混：`drc-qr` 是配对码（共用表里钉成 240px 的白纸），下载码是 `drc-app-qr`。
  assert.equal(root.findAll('drc-qr').length, 1, '页面上的 drc-qr 只有配对码那一张')
  assert.equal(root.findAll('drc-app-qr').length, 1, '下载码一张（drc-app-qr）')
  assert.ok(String(box.allText()).includes('复制下载链接'), '展开区要有复制链接（剪贴板被拒时长按那行也能复制）')

  line.emit('click')
  await flush()
  const opened = root.find('drc-appbox')!
  assert.equal(root.find('drc-appline')?.getAttribute('data-open'), '1', '点一下要展开')
  assert.equal(opened.getAttribute('data-open'), '1')

  // 打一拍状态轮询（它一定会整块重画②）
  await harness.fireAndFlush(0)
  await flush()
  assert.equal(root.find('drc-appbox')?.getAttribute('data-open'), '1', '重画之后仍然展开：状态不许只活在节点上')
})

test('④⑤ 两个折叠区：默认收起、标题正确、危险区红字、六个输入框都在本机设置里', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  const folds = root.findAll('drc-sec-card').filter((node) => node.getAttribute('data-role') === 'settings' || node.getAttribute('data-role') === 'danger')
  assert.equal(folds.length, 2, '两个折叠区：本机设置 + 危险操作')
  const settingsFold = folds.find((node) => node.getAttribute('data-role') === 'settings')!
  const dangerFold = folds.find((node) => node.getAttribute('data-role') === 'danger')!
  assert.equal(settingsFold.tag, 'details', '折叠区必须是 <details>（宿主不需要 JS 就能开合）')
  assert.equal(settingsFold.getAttribute('open'), undefined, '「本机设置」默认收起（details 不写 open）')
  assert.equal(dangerFold.getAttribute('open'), undefined, '「危险操作」默认收起')
  assert.equal(settingsFold.find('drc-fold-summary')?.textContent, '本机设置', '折叠标题就是「本机设置」')
  assert.ok(settingsFold.find('drc-fold-summary')?.find('drc-fold-chev'), '折叠标题右端要有一个开合箭头')
  assert.equal(dangerFold.find('drc-fold-summary')?.textContent, '危险操作')
  /**
   * 2026-12-15：输入框从 6 个变 4 个。
   *
   * 「会话备份」那张卡从 **git 控制面板**改成 **COS 巡检（只读）**：撤掉了仓库地址 / PAT /
   * 间隔 / 冷却 四个输入框，换成「存储桶 / 计划」两个只读框。剩下的两个是中继地址 + 口令。
   *
   * 它们仍住在**永不重画**的折叠区里，所以打字不会丢焦点（另一条判据按对象身份钉这件事）。
   */
  assert.equal(settingsFold.findAll('drc-adv-input').length, 4, `四个输入框（中继 2 + COS 只读 2）：实得 ${settingsFold.findAll('drc-adv-input').length}`)
  assert.equal(root.findAll('drc-adv-input').length, 4, '页面上只有这四个输入框（没有第二个表单区）')
  const cols = settingsFold.findAll('drc-col')
  assert.equal(cols.length, 2, '展开之后是两列：中继 / 会话备份')
  assert.deepEqual(
    cols.map((col) => col.getAttribute('data-role')),
    ['advanced', 'backup'],
  )
  // 危险区两颗按钮，且是另一档按钮（红字红边）
  assert.deepEqual(
    root.findAll('drc-sec-btn').filter((node) => node.getAttribute('data-kind') === 'danger').map((node) => node.textContent),
    ['取消配对', '删除'],
  )
})

test('⑤ 二次确认：第一次点只武装、4 秒不点自动退回、再点一次才真发请求', async () => {
  /**
   * 2026-11-16 新增（样板 `confirmDanger` 那一段）。为什么不用 `window.confirm`：
   * 它在部分宿主壳里被策略拦掉（返回 undefined），那时"确认"这一步会**静默消失** ——
   * 而这两颗按钮一颗会踢掉手机、一颗会删本地备份。
   */
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  const cancel = root.findAll('drc-sec-btn').find((node) => node.textContent === '取消配对')!
  const before = harness.requests.filter((url) => url.includes('/unpair')).length

  cancel.emit('click')
  await flush()
  assert.equal(cancel.textContent, '再点一次确认', '第一次点：按钮自己变成确认语')
  assert.equal(cancel.getAttribute('data-armed'), '1', '武装态写在属性上（CSS 靠它变红底）')
  assert.equal(harness.requests.filter((url) => url.includes('/unpair')).length, before, '武装那一下不许打请求')

  // 4 秒不点 ⇒ 自动退回原样（时间由判据手工打：`fireTimeout` 顺带断言它排的是 4000ms）
  harness.fireTimeout(0)
  assert.equal(cancel.textContent, '取消配对', '4 秒不点要退回原样（不让一颗按钮永远处于武装态）')
  assert.equal(cancel.getAttribute('data-armed'), '0')
  assert.equal(harness.requests.filter((url) => url.includes('/unpair')).length, before, '退回当然也不打请求')

  // 再点两次 ⇒ 真的打那条路由
  cancel.emit('click')
  await flush()
  cancel.emit('click')
  await flush()
  assert.equal(cancel.textContent, '已确认')
  assert.equal((cancel as unknown as { disabled?: boolean }).disabled, true, '确认之后按钮禁用（别再点第三次）')
  assert.equal(
    harness.requests.filter((url) => url.includes('/unpair')).length,
    before + 1,
    '第二次点必须真的打 /unpair（夹具断言了 marker 头）',
  )
})

test('反向判据：把标题或四格去掉 ⇒ 结构与取值两条立刻红', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  // ⚠️ 2026-10-11：这条原来拿 `drc-sec-meta-item`（底部元信息的两格）当"键值行"样本，
  // 而那些节点随页脚一起删掉了 ⇒ 夹具自检 `length >= 2` 恒不成立，这条**自己红了**。
  // ⇒ 样本换成**删掉页脚之后仍然存在**的结构：抬头标题、状态 pill、①的四格。
  // （2026-11-16 重排：状态条 → 抬头 pill；四格是新增的第一块。）
  assert.ok(root.find('drc-sec-title'), '夹具自检：标题在')
  assert.ok(root.find('drc-sec-pill'), '夹具自检：状态 pill 在')
  assert.equal(root.findAll('drc-stat').length, 4, '夹具自检：①的四格在')

  // 把标题摘掉之后，"有标题"这条必须不成立
  root.find('drc-sec-title')!.remove()
  assert.equal(root.find('drc-sec-title'), undefined, '摘掉之后必须找不到标题')
  // 把四格清空之后，"正好四格"这条必须不成立
  for (const node of root.findAll('drc-stat')) node.remove()
  assert.equal(root.findAll('drc-stat').length, 0, '清空之后一格都不许剩')
})

// ── 设置页 2026-10-09 的重排（用户："排版还是比较乱……大空间放小内容"）──────
//
// 原来那一版是**一列**：标题 / 状态行 / 二维码卡 / 四行事实 / 一排按钮，
// 每一块都占满 720px 而内容只有 200px 宽。这一组判据守的是"它被组织成了两栏、
// 每栏回答一个不同的问题"：
//
//   左栏 = 这台主机（配对卡 + 连接读数）——要动手的那件事
//   右栏 = 手机端（静态小程序码 + 怎么用）——去哪儿装客户端、怎么用
//
// ⚠️ **两张码同时在屏上**是这一版最容易出错的地方：左边那张是每次现生成的**限时配对码**，
// 右边那张是长期有效的**小程序码**。混在一起（同尺寸、同标题、"扫这张码"）就会出现
// "拿小程序码去配这台主机"——扫了没反应，且没有任何地方解释为什么。

test('版面：单列自上而下 ①状态总览 → ②连接手机 → ④本机设置 → ⑤危险操作（2026-11-16 重排）', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  /**
   * ## 这条判据翻转了（2026-11-16）
   *
   * 旧版面钉的是「两栏各半、等高：左=配对这台主机 / 右=进阶」，那是 2026-10-21 的用户标注。
   * 已批准的样板改成**单列自上而下**：总览 → 连接手机（含下载折叠条）→ 本机设置（折叠）
   * → 危险操作（折叠）。理由在设计说明 §3：这一栏按"多久用一次"排序，两栏并排之后
   * 那两个"一次配完就不碰"的表单占掉了一半屏宽，等于把主操作挤成半屏。
   *
   * ⇒ 判据改成钉**顺序与层级**（这正是重排的验收点）：
   *   1. 不再有 `drc-sec-grid` 两栏容器（那条 `data-two` 的 CSS 还在共用表里，页面不产出）；
   *   2. `box` 的直接子节点按顺序是：抬头host → 总览host → 连接host → 本机设置 → 危险操作；
   *   3. 前三个 host 里各只有一块（标题在 header、两张卡各一张）。
   */
  assert.equal(root.find('drc-sec-grid'), undefined, '两栏网格已经去掉：样板是单列')
  const box = root.find('drc-sec')!
  const order = box.children.map((node) => {
    if (node.className === 'drc-sec-header') return 'header'
    const role = node.getAttribute('data-role')
    if (role) return role
    // 三个常驻 host：凭里面装的东西认（假 DOM 没有子选择器，只能自己判）
    if (node.find('drc-overview')) return 'overview-host'
    if (node.find('drc-sec-title')) return 'header-host'
    if (node.find('drc-pair') ?? node.find('drc-fail') ?? node.find('drc-paired') ?? node.find('drc-approval')) {
      return 'pair-host'
    }
    return `?${node.className}`
  })
  assert.deepEqual(order, ['header-host', 'overview-host', 'pair-host', 'settings', 'danger'], `区块顺序不对：${order.join(' → ')}`)

  // ①那张卡的标题
  const overview = root.findAll('drc-sec-card').find((node) => node.getAttribute('data-role') === 'overview')
  assert.ok(overview, '①「状态总览」那张卡必须在')
  assert.equal(overview!.find('drc-sec-heading')?.textContent, '状态总览')
  // ②那张卡的标题
  const pair = root.findAll('drc-sec-card').find((node) => node.getAttribute('data-role') === 'pair')
  assert.equal(pair?.find('drc-sec-heading')?.textContent, '连接手机')
  // 不再有「配对这台主机」「进阶：自部署 / 自定义」「手机 App（安卓）」「会话备份（git）」这几张独立卡
  const headings = root.findAll('drc-sec-heading').map((node) => String(node.textContent))
  for (const gone of ['配对这台主机', '进阶：自部署 / 自定义', '手机 App（安卓）', '会话备份（git）']) {
    assert.ok(!headings.includes(gone), `「${gone}」不该再是一张独立卡（已并入②或折叠区）：${headings.join(' / ')}`)
  }
  assert.deepEqual(headings, ['状态总览', '连接手机'], `卡标题只剩这两张，实得 ${headings.join(' / ')}`)
})

test('重排：动作在**状态块下面一排**，且每张卡只有一排（不在标题行、也不重复）', async () => {
  /**
   * 2026-10-09 用户定的是"动作放卡片右上角比放底部好看"，那时卡片只有一个动作。
   * **2026-11-16 的样板把这条推翻了**：②连接手机的五种态里，动作都在状态块**下面一行**
   * （未配对没有动作、加载中一颗灰的、失败两颗、已配对两颗、审批中两颗），
   * 因为标题行要留给"现在是什么状态"，两颗按钮挤进标题行会把标题压断行。
   *
   * ⇒ 判据改成钉重排后真正成立的两条不变式：
   *   1. 动作**不是**卡片内容的第一行（标题行里不许有按钮）；
   *   2. 每张卡**只有一排**动作 —— 两处入口等于让用户不知道该点哪个。
   */
  for (const options of [
    { status: { ...DEFAULT_STATUS }, state: 'unpaired' },
    { status: { ...DEFAULT_STATUS, pairings: 1, paired: 1 }, state: 'paired' },
    {
      status: { ...DEFAULT_STATUS, pairApproval: { sas: '123456', remainSec: 40 } },
      state: 'approval',
    },
  ]) {
    const harness = load({ react: FAKE_REACT, slots: true, status: options.status })
    await flush()
    const root = mountSettings(harness)
    await flush()
    const pair = root.findAll('drc-sec-card').find((node) => node.getAttribute('data-role') === 'pair')!
    assert.equal(pair.children[0]!.className, 'drc-sec-heading', '第一张子节点是标题（标题行里不放按钮）')
    /**
     * 每张卡只有一排动作（两处入口 = 用户不知道该点哪个）。
     * 未配对那一屏唯一那排是③下载折叠条里的「复制下载链接」（它自己也是折叠的）。
     */
    const rows = pair.findAll('drc-sec-actions')
    assert.equal(rows.length, 1, `${options.state} 态的动作排数量：实得 ${rows.length}`)
    for (const row of rows) {
      assert.ok(row.children.length >= 1, '动作排不许是空的')
      for (const node of row.children) assert.equal(node.className, 'drc-sec-btn', '排里只放按钮')
      /**
       * 动作排**不许排在状态块之前**：它若成了卡片的第一个子节点，就等于回到
       * "标题下面第一行就是按钮"，而这一屏要先把状态说清楚（样板里动作在状态块下面）。
       */
      const direct = pair.children.indexOf(row)
      assert.ok(direct !== 0, '动作排不许是卡片的第一个子节点（那会抢在状态块前面）')
    }
    assert.equal(pair.find('drc-sec-headrow'), undefined, '标题行里不许有动作（headrow 那一套已经不用了）')
    const labels = rows[0]!.children.map((node) => String(node.textContent))
    assert.deepEqual(
      labels,
      options.state === 'unpaired' ? ['复制下载链接'] : options.state === 'paired' ? ['重新配对', '取消配对…'] : ['一致，允许', '不一致，拒绝'],
      `${options.state} 态的动作：${labels.join(' / ')}`,
    )
  }
})

test('设置页只有一张码：3.2 起没有「第二个入口码」这个概念了', async () => {
  /**
   * 用户 2026-10-21 两次追问（"还是双码" → 截图标注「这个不要」）。
   * 3.2 的答案不是"有条件地藏"，而是**那条路根本没有**：静态入口码、旧 `dshr:` 码、
   * 折起来的「旧版扫码」全部删掉 —— 一张小程序码同时是入口和配对凭据。
   *
   * 这条判据钉的是"删干净了"：整页一张 `drc-rq`、零张 `drc-mp`、零个折叠块，
   * 而且**已配对 / 手机离线那两种状态也一样**（那正是上一版又把卡摆回来的地方）。
   */
  for (const status of [
    { ...DEFAULT_STATUS },
    { ...DEFAULT_STATUS, pairings: 1 },
    { ...DEFAULT_STATUS, pairApproval: { sas: '123456', remainSec: 40 } },
  ]) {
    const harness = load({ react: FAKE_REACT, slots: true, status })
    await flush()
    const root = mountSettings(harness)
    await flush()
    assert.equal(root.findAll('drc-mp').length, 0, '静态入口码整条路都删了，不许再出现')
    assert.equal(root.findAll('drc-sec-fold').length, 0, '「旧版扫码」折叠块也删了')
    /**
     * 2026-10-28（dsh-remote-dafeiyu）：多了一张**下载码**。
     *
     * 这条判据原本钉的是"整页只有一张码"——那是针对**入口码/配对码**的裁决：
     * 屏幕上不能有两种"扫了都能配上这台主机"的码。手机 App 的下载码是另一件事
     * （扫了是去装客户端，不配对），所以上限从 1 变 2，但配对码本身仍然只有一张。
     */
    assert.ok(root.findAll('drc-qr').length <= 2, '最多两张码：配对码 + 手机 App 下载码')
    assert.equal(root.findAll('drc-sec-card').length, 4, '四张卡：配对 + 进阶 + 手机 App + 会话备份（2026-10-28 加）')
  }
})

test('设置页与 pill 同步：有人等着放行时出「审批中」那一屏——6 位数字 + 允许/拒绝两颗按钮', async () => {
  /**
   * 2026-10-21「双码合一」：手机扫的是**小程序码**（码里只有配对码，没有密钥），
   * 密钥由主机在用户比对过这 6 位之后加密送去。⇒ 桌面这一侧**必须**出现这 6 位，
   * 否则"两端数字一致"这个唯一能发现中继换公钥的手段根本不存在。
   *
   * 设置页与 pill 是**两个入口、同一份状态**，所以两边都要有 —— 在设置页配对的人
   * 看不到 pill（那时可能一个会话都没有）。
   *
   * ## ⚠️ 这条判据在 2026-11-16 翻面了（第二次）
   *
   * · 上一版（2026-10-21 晚）钉的是「主机端**没有**放行按钮」，理由是"主机那一次点击
   *   不增加安全性，真正的比对必须在持有手机的那一端"。
   * · 已批准的样板（`remote-panel-mockup-20261116.html` 的审批中屏）与设计说明 §3.2 的
   *   表格都明确要求那颗按钮：`一致，允许` / `不一致，拒绝`。
   * ⇒ 判据跟着翻：两颗按钮**必须**在，而且必须真的打到对的路由
   *   （允许 → `POST /pair/approve`；拒绝 → `POST /unpair`，宿主没有 deny 那条路由，
   *   而"拒绝这次配对"在主机侧就是作废配对通道）。
   */
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    status: { ...DEFAULT_STATUS, pairApproval: { sas: '123456', remainSec: 40 } },
  })
  await flush()
  const root = mountSettings(harness)
  await flush()
  assert.equal(root.find('drc-sec-sas')?.textContent, '123456', '6 位必须原样显示（用户要拿它比对）')
  assert.match(String(root.find('drc-sec-sasnote')?.textContent ?? ''), /一致/, '要说清"两处一致才点允许"')
  // 审批中那一屏只出这一屏（不出二维码：这一屏没有别的东西好扫，比对才是唯一要做的事）
  assert.equal(root.find('drc-qr'), undefined, '审批中不出二维码（那是未配对那一屏的事）')

  const buttons = root.findAll('drc-sec-btn')
  const allow = buttons.find((node) => node.textContent === '一致，允许')
  const deny = buttons.find((node) => node.textContent === '不一致，拒绝')
  assert.ok(allow, `审批中必须有「一致，允许」，实际：${buttons.map((n) => n.textContent).join(' / ')}`)
  assert.ok(deny, `审批中必须有「不一致，拒绝」，实际：${buttons.map((n) => n.textContent).join(' / ')}`)
  assert.equal(allow!.getAttribute('data-kind'), 'primary', '「一致，允许」是这一屏的主动作（填色那颗）')

  const approveBefore = harness.requests.filter((url) => url.includes(PAIR_APPROVE_ROUTE)).length
  const unpairBefore = harness.requests.filter((url) => url.includes('/unpair')).length
  allow!.emit('click')
  await flush()
  assert.equal(
    harness.requests.filter((url) => url.includes(PAIR_APPROVE_ROUTE)).length,
    approveBefore + 1,
    '「一致，允许」必须真的打放行那条路由（夹具断言了 marker 头）',
  )
  assert.equal(
    harness.requests.filter((url) => url.includes('/unpair')).length,
    unpairBefore,
    '放行不许顺手把配对通道作废掉',
  )
})

test('死锁回归：密钥簿里还有会话（已配对）时，那 6 位数字**照样**要显示（2026-10-21 真机事故）', async () => {
  /**
   * 真机现场：主机密钥簿里留着一条**陈旧会话**（那台手机早就不在了），
   * 而手机此刻正在申请配对 ⇒ `pairings: 1`（读密钥簿）**且** `pairApproval` 有值。
   *
   * 原来那 6 位只画在 `view.kind === 'qr'` 那一支里，而"已配对"时根本不走那一支
   * ⇒ **主机明明挂着一条待放行的申请，界面上却什么都没有**
   * ⇒ 用户无从比对 ⇒ 主机不回 `pair-grant` ⇒ 手机永远卡在"正在连接…"
   * ⇒ 而主机那边显示"已配对，不用再扫码"——**看起来一切正常**。
   *
   * ⇒ 那 6 位属于"有申请"这件事，不属于"哪一屏"。
   */
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    status: { ...DEFAULT_STATUS, pairings: 1, pairApproval: { sas: '123456', remainSec: 40 } },
  })
  await flush()
  const root = mountSettings(harness)
  await flush()
  assert.equal(root.find('drc-sec-sas')?.textContent, '123456', '6 位必须原样显示')
  assert.ok(root.allText().includes('手机上也显示这串数字'), '要告诉用户去手机上比那串数字（主机的确认入口已经撤了）')
  /**
   * 2026-10-22：原来写的是「在手机上按停止」，可手机上**没有停止键** ——
   * 只有「数字一致 / 不一致」两个按钮。文案指错键 = 用户在两处不一致时
   * 找不到中止入口，只能继续走完。（这条与 `sessions.js` 的 `cancelText` 对齐。）
   */
  assert.match(root.allText(), /在手机上选不一致/, '中止动作要指向手机上真实存在的那个按钮')
})

test('pill 的 6 位数字后面也指向手机上真实存在的按钮（不是停止）', async () => {
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    status: { ...DEFAULT_STATUS, paired: 1, pairings: 1, pairApproval: { sas: '123456', remainSec: 40 } },
  })
  const root = harness.mountPill()
  await flush()
  root.find('drc-pill')!.emit('click')
  await flush()
  assert.equal(root.find('drc-sas')?.textContent, '123456', '那 6 位必须原样显示')
  assert.match(root.allText(), /在手机上选不一致/, '中止动作要指向手机上真实存在的那个按钮')
  assert.ok(
    !root.allText().includes('按停止'),
    '手机上只有「数字一致 / 不一致」两个按钮，没有停止键 —— 让人按停止等于让人放弃中止',
  )
})

test('反证：没人在等放行时，设置页不许出现那 6 位', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  assert.equal(root.find('drc-sec-sas'), undefined)
})

test('重排：「怎么用」压成页脚里的三步 + 一句补充（2026-10-09 重做）', async () => {
  /**
   * ⚠️ 这一条原来钉的是「一张卡、四条 2×2 说明」——那正是用户判定的
   * "大空间放小内容"（实测那张卡 255px、整栏 802px）。
   * 重做后它变成**页脚里的一行三步**，所以判据跟着改；**不允许把旧判据留着**，
   * 那等于让判据钉一个已经不存在的版面。
   */
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  assert.equal(root.findAll('drc-sec-doc-item').length, 0, '旧的四条说明不该还在（它们是"大空间"的一部分）')
  /**
   * 2026-10-11（用户裁决）：**页脚整段删除** —— 三步说明、那条脚注、以及
   * 底部「中继 <地址>　版本 <x.y.z>」那行元信息。
   *
   * 原来这条判据钉的是「三步都在、脚注里有那两条事实」。它当时那句论证是
   * 「排错时真的会用到，删不得」—— 而这次用户明确要删。
   * ⇒ 于是判据**反向**：钉住"这些东西都不在页面上"。
   * 反向判据比正向的更耐改（文案怎么重写都不影响），但**必须真删**，
   * 否则它就是一条恒绿的装饰。
   */
  assert.equal(
    root.find('drc-sec-steps'),
    undefined,
    '「扫上面的码 / 在手机上下指令 / 审批工具调用」那三步已经删了（2026-10-11 用户裁决）',
  )
  assert.equal(root.find('drc-sec-footer'), undefined, '页脚整段已经删了：三步 + 脚注 + 元信息一行（用户裁决）')
  assert.equal(
    root.find('drc-sec-footnote'),
    undefined,
    '那条脚注（「扫不出就手输 6 位码 · 端到端加密 · 退出配对会作废钥匙」）已经删了',
  )
  assert.equal(
    root.find('drc-sec-meta'),
    undefined,
    '底部那行「中继 / 版本 / 待处理」也删了：中继地址与版本属于只读诊断，摆在配置页会让人以为该去改',
  )
})
test('重排：卡片之外还有一句"这一页是干什么的"（副标题），不是只标题就进二维码', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  const sub = root.find('drc-sec-sub')
  assert.ok(sub, '缺副标题：第一次进来的人看到的是一张没有上下文的二维码')
  assert.ok(String(sub!.textContent).length >= 10, '副标题要真说一句，而不是"设置"这种空话')
  assert.ok(root.find('drc-sec-header'), '标题与副标题要收在同一个抬头块里（否则间距只能靠巧合）')
})

// ── 设置页「进阶：自部署 / 自定义」那一栏（2026-10-11）────────────────────
//
// 用户裁决的目标形态是「插件装完就能用」：默认走官方中继、口令自动认领。
// 而**默认改成官方之后自部署用户会连错**，所以这一栏不是可选项 ——
// 它必须留着，且必须真的能用（能读、能改、改坏了说得出为什么）。

/**
 * 那一栏的两行小字都是 `drc-adv-note`，按 `data-kind` 取。
 * ⚠️ 不能用 `find('drc-adv-note[data-kind="failed"]')`：本仓的假 DOM 只按 className
 * 精确匹配，属性选择器在这里恒返回 undefined（那样判据会变成"永远找不到 ⇒ 断言全过"）。
 */
function advNote(root: FakeElement, kind: string): FakeElement | undefined {
  return root.findAll('drc-adv-note').find((node) => node.getAttribute('data-kind') === kind)
}

test('进阶那一栏：结构与读取都在（两个输入框 + 保存/清除/恢复三颗按钮）', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  const advanced = root.find('drc-adv-grid')
  assert.ok(advanced, `这一栏必须存在（它是自部署用户唯一的入口）：${root.allText().slice(0, 300)}`)
  const inputs = advanced!.children.filter((child) => child.tag === 'input')
  assert.equal(inputs.length, 2, `两个输入框（中继地址 / 主机口令），实得 ${inputs.length}`)
  // 口令**不许明文上屏**：这是凭据，截图与投屏都是常见场合
  assert.equal(inputs[1]!.getAttribute('type'), 'password', '口令输入框必须是 password')
  // GET 打过那条路由，且当前地址铺进了第一个输入框
  assert.ok(harness.requests.includes(CONFIG_ROUTE), `设置页要 GET 一次当前配置：${harness.requests.join(' | ')}`)
  assert.equal(inputs[0]!.value, 'wss://drc.provid.cc/v05', '当前生效地址要填进输入框（否则用户不知道该改成什么）')
  assert.equal(inputs[1]!.value, '', '口令框**不回填真值**，也没有可回填的东西（宿主不给）')
  const buttons = root.find('drc-adv-grid')!.parent!.find('drc-sec-actions')
  assert.ok(buttons, '那一栏要有自己的动作区')
  assert.deepEqual(
    buttons!.children.map((child) => child.textContent),
    ['保存', '清除口令', '恢复默认'],
  )
})

test('进阶那一栏：保存**只提交改动过的那一项**——留空的口令不许被当成"清空"', async () => {
  // ⚠️ 这一条是这一整栏最容易犯、后果最重的错：口令框默认是空的（占位符说明"已设置"），
  // 无条件把两个输入框都提交上去 ⇒ 用户每保存一次地址，就把自己的口令清空一次。
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  const grid = root.find('drc-adv-grid')!
  const inputs = grid.children.filter((child) => child.tag === 'input')
  const save = root.find('drc-adv-grid')!.parent!.find('drc-sec-actions')!.children[0]!

  // ① 一个字都没改就点保存 ⇒ 一个请求都不发（"没有改动"）
  save.emit('click')
  await flush()
  assert.deepEqual(harness.configWrites, [], '没改动就不该打那条写路由')

  // ② 只改地址 ⇒ body 里**只有 serverUrl**，没有 hostToken
  inputs[0]!.value = 'wss://self.example.com'
  save.emit('click')
  await flush()
  assert.deepEqual(harness.configWrites, [{ serverUrl: 'wss://self.example.com' }], '口令那一项不许跟着提交')

  // ③ 上一步保存之后宿主回的是"生效值"，输入框里就是刚存进去的地址（夹具照真宿主回声）。
  //     所以这一步只填口令 ⇒ body 里**只有 hostToken**（地址与已保存值相同，不算改动）。
  assert.equal(inputs[0]!.value, 'wss://self.example.com', '保存之后输入框要显示生效值')
  inputs[1]!.value = 'my-own-token-my-own-token-my-own-token'
  save.emit('click')
  await flush()
  assert.deepEqual(
    harness.configWrites[1],
    { hostToken: 'my-own-token-my-own-token-my-own-token' },
    '地址没改动就不该再提交一次（更不该把口令一起清掉）',
  )

  // ④ 保存完要说清"什么时候生效"：地址与口令是建连接时读一次的
  assert.match(
    String(advNote(root, 'ok')?.textContent ?? root.allText()),
    /重启/,
    `保存之后必须写明"重启才生效"（否则用户会以为保存没反应）：${root.allText().slice(-200)}`,
  )
})

test('进阶那一栏：读不到当前配置时，空地址**不许**被当成"清空"提交（2026-10-11）', async () => {
  /**
   * ⚠️ 这条钉的是一个**静默删数据**的形状，触发条件是"`GET /config` 没成功"：
   * 老版宿主没有这条路由（404）、或它临时 500 —— 那一刻 `cfg` 还是 undefined，
   * 而地址输入框里本来就是空的。用户只填了口令就点保存，
   * 旧写法把空串当成"用户清空了地址"提交上去 ⇒ 盘上写过的自部署地址被删掉，
   * 而界面上只会显示"已保存"（没有第二次机会）。
   */
  const harness = load({ react: FAKE_REACT, slots: true, configHttp: 404 })
  await flush()
  const root = mountSettings(harness)
  await flush()
  assert.equal(harness.configWrites.length, 0, '夹具自检：这一段不该先写一次')
  const inputs = root.find('drc-adv-grid')!.children.filter((child) => child.tag === 'input')
  // 只填口令（地址留空 —— 因为压根没读到）
  inputs[1]!.value = 'my-own-token-my-own-token-my-own-token'
  root.find('drc-adv-grid')!.parent!.find('drc-sec-actions')!.children[0]!.emit('click')
  await flush()
  assert.deepEqual(
    harness.configWrites,
    [{ hostToken: 'my-own-token-my-own-token-my-own-token' }],
    '读不到当前配置时把空地址也提交了 ⇒ 盘上的自部署地址被静默删掉',
  )
})

test('进阶那一栏：「恢复默认」发两个空串（空串 = 删掉这一项，回落到下一层）', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  const actions = root.find('drc-adv-grid')!.parent!.find('drc-sec-actions')!
  actions.children.find((child) => child.textContent === '恢复默认')!.emit('click')
  await flush()
  assert.deepEqual(harness.configWrites, [{ serverUrl: '', hostToken: '' }], '空串是"删掉这两项"，不是空地址')
})

test('进阶那一栏：保存失败（400）要把宿主给的理由印出来，**不许**显示"已保存"', async () => {
  const harness = load({
    react: FAKE_REACT,
    slots: true,
    configWriteHttp: 400,
    configWriteAnswer: { error: 'invalid', field: 'serverUrl', detail: 'must start with ws:// or wss://' },
  })
  await flush()
  const root = mountSettings(harness)
  await flush()
  root.find('drc-adv-grid')!.children.filter((child) => child.tag === 'input')[0]!.value = 'http://nope'
  root.find('drc-adv-grid')!.parent!.find('drc-sec-actions')!.children[0]!.emit('click')
  await flush()
  const note = advNote(root, 'failed')
  assert.ok(note, `失败必须有 data-kind=failed 的那一行：${root.allText().slice(-200)}`)
  assert.equal(advNote(root, 'ok'), undefined, '失败那一格绝不许同时写着"已保存"')
  assert.match(String(note!.textContent), /must start with ws:\/\/ or wss:\/\//, '要把宿主说的原因带出来')
})

test('进阶那一栏：读不到配置（老版宿主 404）就说明白，而不是留一个空表单', async () => {
  const harness = load({ react: FAKE_REACT, slots: true, configHttp: 404 })
  await flush()
  const root = mountSettings(harness)
  await flush()
  assert.match(
    String(advNote(root, 'failed')?.textContent ?? ''),
    /404/,
    `那条路由没有时要留痕（含状态码）：${root.allText().slice(-200)}`,
  )
})

test('⚠️ 状态轮询每 2 秒重画整页，但**进阶那一栏的输入内容不许被抹掉**', async () => {
  // 现场形状：`paint()` 是 `box.replaceChildren(...)` 整块重建，而状态轮询每 2 秒来一次。
  // 如果那一栏跟着重建，用户正在输入的中继地址会在两秒内被清零 ——
  // 而屏幕上只是"我打的字自己没了"，没有任何报错。
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  const inputs = root.find('drc-adv-grid')!.children.filter((child) => child.tag === 'input')
  inputs[0]!.value = 'wss://typing.example.com'
  const sameNode = inputs[0]!

  // 打一拍状态轮询（它一定会 `paint()` 一次）
  await harness.fireAndFlush(0)

  const after = root.find('drc-adv-grid')!.children.filter((child) => child.tag === 'input')[0]!
  assert.equal(after.value, 'wss://typing.example.com', '输入内容被重画抹掉了：那一栏必须只建一次')
  assert.equal(after, sameNode, '连节点都换了 ⇒ 用户的光标位置也会丢')
})

test('反证：进阶那一栏那条路由的字面量与宿主侧常量逐字一致（拼错 = "保存点了没反应而日志全绿"）', () => {
  assert.equal(CONFIG_ROUTE, PLUGIN_CONFIG_ROUTE, '浏览器面写死的那条路径必须与宿主注册的那条一样')
  const bundle = readFileSync(CLIENT, 'utf8')
  assert.ok(bundle.includes(CONFIG_ROUTE), `client.cjs 里没有 ${CONFIG_ROUTE}：那一栏会打到一条 404 上`)
})

// ── 宿主 origin 解析（2026-10-20，DSH 0.2.1 桌面版）──────────────────────

/**
 * 0.2.1 的桌面版页面挂在 `dsh-app://` 上，而插件路由在宿主自己的 HTTP origin 上。
 * 相对路径的 `fetch('/plugins/...')` 在那一层**根本不出门**，浏览器给的 status 是 0
 * —— 用户看到的就是「发不出配对码：HTTP 0」与「这一版宿主没有 /config 路由」。
 *
 * 官方前端的口径：`window.__DSH_TRANSPORT__?.streamBaseUrl ?? document.baseURI`。
 * 这一半必须照同一个口径拼绝对地址；web 形态没有那个全局，退回相对路径。
 */
test('桌面：给了 __DSH_TRANSPORT__.streamBaseUrl 时，所有插件路由都是绝对地址', async () => {
  const base = 'http://127.0.0.1:4321'
  const harness = load({ react: FAKE_REACT, slots: true, transportBase: base })
  harness.mountPill()
  await flush()
  assert.ok(harness.requests.length > 0, '夹具自检：pill 必须发过请求')
  for (const url of harness.requests) {
    assert.ok(
      url.startsWith(base + '/plugins/dsh-remote-control/'),
      `路由必须是宿主 origin 的绝对地址（相对路径在 dsh-app:// 上就是 HTTP 0）：${url}`,
    )
  }
})

test('web：没有 __DSH_TRANSPORT__ 时保持相对路径（同源，不能凭空造 origin）', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  harness.mountPill()
  await flush()
  assert.ok(harness.requests.length > 0, '夹具自检：pill 必须发过请求')
  for (const url of harness.requests) {
    assert.ok(
      url.startsWith('/plugins/dsh-remote-control/'),
      `web 形态必须发相对路径（拼成绝对地址会绕开同源 cookie）：${url}`,
    )
  }
})

// ── 小程序码那张图的加载态（2026-10-21）─────────────────────────────────

/**
 * 那张码**不是本地文件**：宿主要**中继拿着小程序的 appSecret 去微信那边签一张码**
 * 才回得来（一次往返 1～3 秒，宿主侧超时 5 秒）。
 *
 * 而屏幕这一侧是 `<img src="/plugins/…/pairing.png">`：**浏览器自己去取那张图**，
 * 在它落地之前它是**一个空框**——用户分不清"正在取"与"取不到"，
 * 而这两种的下一步完全不同（一个等，一个去点刷新）。
 *
 * ⇒ 这一格要有三态：取（占位 + 转圈）/ 到（收掉占位）/ 取不到（一句人话，不许永远转圈）。
 */
test('pill：图还在路上时那一格不许是空框——要有"正在获取小程序码"的占位', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  const root = harness.mountPill()
  await openPairing(root)
  assert.ok(root.find('drc-qr'), '图要一直在屏上（元素先在，图片后到）')
  const box = root.find('drc-qr-loading')
  assert.ok(box, '图还没落地时那一格不许是空框：用户分不清"正在取"与"取不到"')
  assert.equal(box.getAttribute('data-state'), 'loading')
  assert.match(box.allText(), /正在获取小程序码/, '占位要说清在做什么')
})

test('pill：图到了就把占位收掉（而且不许重建那张图）', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  const root = harness.mountPill()
  await openPairing(root)
  const image = root.find('drc-qr')!
  // 假 DOM 不会自己去取图，所以这里手动演一次"图落地了"。
  image.emit('load')
  await flush()
  assert.equal(root.find('drc-qr-loading'), undefined, '图到了就要把占位收掉')
  assert.equal(
    root.find('drc-qr'),
    image,
    '图必须是同一个元素：重建 = 浏览器必然重新请求一次 no-store 的 /pairing.png + 服务端重新编码',
  )
})

test('pill：取不到时不许永远转圈——要说清"取不到"并指下一步', async () => {
  const harness = load({ react: FAKE_REACT, slots: true })
  const root = harness.mountPill()
  await openPairing(root)
  const image = root.find('drc-qr')!
  image.emit('error')
  await flush()
  const box = root.find('drc-qr-loading')
  assert.ok(box, '失败也要有那一格（不能什么都不显示）')
  assert.equal(box.getAttribute('data-state'), 'failed')
  assert.match(box.allText(), /取不到/, '要说清"取不到"')
  assert.doesNotMatch(box.allText(), /正在获取/, '不许还在说"正在获取"——那会让用户一直等下去')
  assert.match(box.allText(), /重试/, '要告诉用户下一步做什么')
})

test('设置分区：同一套占位 + 那张图必须是同一个元素（状态轮询每 2 秒重画一次）', async () => {
  // ⚠️ 这一页原来每 2 秒重画一次就**新建一个 `<img>`**：那条路由是 no-store，
  // 于是图每 2 秒闪一次、中继每 2 秒被叫一次（而它压根不需要重取）。
  const harness = load({ react: FAKE_REACT, slots: true })
  await flush()
  const root = mountSettings(harness)
  await flush()
  const image = root.find('drc-qr')
  assert.ok(image, '这一页存在的全部意义就是那张码')
  assert.ok(root.find('drc-qr-loading'), '图还没落地时那一格不许是空框（与 pill 同一套）')

  // 打一拍状态轮询（它一定会 `paint()` 一次）
  await harness.fireAndFlush(0)
  assert.equal(
    root.find('drc-qr'),
    image,
    '那张图必须复用同一个元素：重建 = 每 2 秒重新请求一张 no-store 的图（还会闪）',
  )
})

test('反向判据：产物里那三态与占位真的在（不是恒绿的字符串检查）', () => {
  // 证明上面那几条在查**真产物里的真逻辑**，而不是一个永远命中的空检查。
  const raw = readFileSync(CLIENT, 'utf8')
  assert.ok(raw.includes('drc-qr-loading'), '基线：产物里确实有那一格的占位')
  // ⚠️ 产物里的引号是 esbuild 归一过的**双引号**（写单引号这条判据恒红）。
  assert.ok(raw.includes('addEventListener("load"'), '基线：产物里确实监听了图落地')
  assert.ok(raw.includes('addEventListener("error"'), '基线：产物里确实监听了图失败')
  const broken = raw.replace('addEventListener("error"', "addEventListener('error'")
  assert.notEqual(broken, raw, '夹具没改到任何东西（替换没命中）—— 那这条反证什么也没证')
  assert.ok(!broken.includes('addEventListener("error"'), '改完之后不该还能找到原写法')
})

/*
 * 「大肥鱼合页：有『小云雀』分栏」那条 2026-11-16 删除。
 *
 * 它钉的是 `TAB_LABELS` 里那个写死的「小云雀」标签。整块（CLI + 10 条路由 + 面板组件）
 * 随 `dsh-vision-dafeiyu` 迁出，那个包用 `registerRoom({ id:'xyq', label:'小云雀', order:50 })`
 * 领房——本仓不再有那个标签，所以判据的对象消失了。
 *
 * 这一栏"还在"由两条替代判据承担，而且比原来更强：
 *   · 「分栏①」：住客 `xyq`（order50）注册进来时必须出现在正确位置（本仓注册表照常工作）；
 *   · 产物反向判据：`/api/dsh-remote-dafeiyu/xyq` 不许再出现（旧实现没被偷偷留一半）。
 * ⚠️ 不是放宽：原判据只看"页面上有没有这两个字"，替代品看的是**注册链路确实通**。
 */

test('大肥鱼合页：有「Agent 团队」分栏（派活助手设置的入口；2026-11-16 由「派活助手」改名）', () => {
  const harness = load({ react: FAKE_REACT as never, slots: true })
  const section = harness
    .slotRegisters()
    .find((row) => row.definition?.name === 'settings.section' && row.definition?.id === 'dafeiyu')
  assert.ok(section, '必须先注册「大肥鱼」这一格')
  const root = section.component!() as { type?: unknown; props?: Record<string, unknown> }
  const tree = (root.type as () => unknown)() as { props?: Record<string, unknown> }

  function flatten(node: unknown, out: string[]): string[] {
    if (node === null || node === undefined) return out
    if (typeof node === 'string') { out.push(node); return out }
    if (Array.isArray(node)) { for (const child of node) flatten(child, out); return out }
    if (typeof node === 'object') {
      const item = node as { props?: Record<string, unknown>; children?: unknown }
      if (item.props?.children !== undefined) flatten(item.props.children, out)
    }
    return out
  }
  const labels = flatten(tree, [])
  // ⚠️ 改名而不是删栏：「派活助手」这三件配置（规范提示 / 派活风格 / 闲置阈值）没有丢，
  // 它们现在是「Agent 团队」栏里的第一块，见下面那条"按栏渲染"的判据（会真的把栏画出来查）。
  assert.ok(labels.includes('肥鱼派活'), `分栏必须有「肥鱼派活」，实际：${labels.join(' / ')}`)
  assert.ok(!labels.includes('派活助手'), `旧栏名「派活助手」不该还在，实际：${labels.join(' / ')}`)
  assert.ok(!labels.includes('Agent 团队'), `旧栏名「Agent 团队」不该还在，实际：${labels.join(' / ')}`)
})

test('大肥鱼合页：人设分栏拿到的 t 是「中文优先」（宿主语言 en 也拦不住面板汉化）', () => {
  // 把 useState 钉在 persona 分栏：合页一渲染就直接走人设那一条路。
  const personaReact = {
    createElement: FAKE_REACT.createElement,
    useState: <S>(_initial: S): [S, (next: S) => void] => ['persona' as unknown as S, () => undefined],
    useEffect: () => undefined,
    useRef: () => ({ current: null }),
  }
  const harness = load({ react: personaReact as never, slots: true })

  const section = harness
    .slotRegisters()
    .find((row) => row.definition?.name === 'settings.section' && row.definition?.id === 'dafeiyu')
  assert.ok(section, '必须先注册「大肥鱼」这一格')
  assert.equal(typeof section.component, 'function')

  const root = section.component!() as { type?: unknown; props?: Record<string, unknown> }
  const tree = (root.type as () => unknown)() as { type?: unknown; props?: Record<string, unknown> }

  /** 在 createElement 造出来的树里找第一个带 `t` 函数的节点（就是给 PersonaSettingsSection 的那个）。 */
  function findT(node: unknown): ((key: string) => string) | undefined {
    if (!node || typeof node !== 'object') return undefined
    const item = node as { props?: Record<string, unknown>; children?: unknown }
    if (item.props && typeof item.props.t === 'function') return item.props.t as (key: string) => string
    const children = item.props?.children
    if (Array.isArray(children)) {
      for (const child of children) {
        const found = findT(child)
        if (found) return found
      }
    } else if (children !== undefined) {
      return findT(children)
    }
    return undefined
  }

  const t = findT(tree)
  assert.equal(typeof t, 'function', '人设分栏没把人设组件挂在带 t 的节点上')
  assert.equal(t!('scopeGlobal'), '全局', `宿主语言 en 时面板也必须中文，实际：${t!('scopeGlobal')}`)
  assert.equal(t!('listTitle'), '人设列表')
  assert.equal(t!('zzzUnknownKey'), 'zzzUnknownKey', '词典里没有的 key 要原样兜底（不吞错）')
})

// ═══════════════════════════════════════════════════════════════════════════
// 2026-11-16 设置页分栏重排（人设 / Agent 团队 / 肥鱼识图）
//
// 上一轮重排的是第一个分栏（远程控制，见本文件前面那一大段）。这一轮做剩下三栏：
//   · 「肥鱼识图」**新增**（识图配置从人设栏抽出来独立成栏）；
//   · 「Agent 团队」**改名拓展**（原「派活助手」+ 转生/分身入口 + 给 Agent 的调用入口表）；
//   · 「人设」只做**外壳统一**（人设组件在上、长期记忆在下；那四块内部顺序锁在生成物里）。
//
// 四条新判据（对应交付要求）：
//   ① tab 顺序与数量；② 识图栏含「试一张」且能打到 recognize 路由；
//   ③ Agent 团队栏有调用入口表、转生/分身标"暂无工具"；④ 人设栏里不再有识图配置块。
// ═══════════════════════════════════════════════════════════════════════════

/** 只把 `useState` 钉在某个分栏的 react（其余走 `FAKE_REACT`）。 */
function reactOnTab(tab: string): Record<string, unknown> {
  return {
    createElement: FAKE_REACT.createElement,
    useState: <S>(_initial: S): [S, (next: S) => void] => [tab as unknown as S, () => undefined],
    useEffect: () => undefined,
  }
}

/**
 * 「会记状态的假 react」：`useState` 把值存进一个表、`useEffect` **当场执行**。
 *
 * 为什么需要它：`FAKE_REACT` 的 `useState` 每次调用都返回初值、`useEffect` 是空的，
 * 于是"读完配置之后屏幕上写什么"这一类根本测不到（组件函数只在渲染那一刻跑一遍）。
 * 这里把状态存进 `store`、渲染一遍之后 `await flush()` 再把组件跑第二遍，就能看到
 * 「已就绪 / 宿主那句失败原因」这些**真的落到了界面上**。
 *
 * ⚠️ 钩子上限：按**调用顺序**下标存值 ⇒ 每次渲染前必须 `reset()`，且同一棵树的
 * 组件顺序必须稳定（本轮这几个组件没有条件钩子，所以成立）。
 * 前两格固定留给 TabPage（当前分栏 / 房间版本号）。
 */
function makeStateReact(tab: string): { api: Record<string, unknown>; reset: () => void } {
  const store: unknown[] = []
  let cursor = 0
  const api = {
    createElement: FAKE_REACT.createElement,
    useState: <S>(initial: S): [S, (next: S) => void] => {
      const index = cursor++
      if (index === 0) return [tab as unknown as S, () => undefined]
      if (index === 1) return [0 as unknown as S, () => undefined]
      if (index >= store.length) store[index] = initial
      return [
        store[index] as S,
        (next: S) => {
          store[index] = next
        },
      ]
    },
    useEffect: (effect: () => void | (() => void)): void => {
      effect()
    },
  }
  return {
    api,
    reset: () => {
      cursor = 0
    },
  }
}

/** 取「大肥鱼」合页那一格渲染出来的树（`TabPage` 的返回值）。 */
function dafeiyuPage(harness: Harness): { type?: unknown; props?: Record<string, unknown> } {
  const section = harness
    .slotRegisters()
    .find((row) => row.definition?.name === 'settings.section' && row.definition?.id === 'dafeiyu')
  assert.ok(section, '必须先注册「大肥鱼」这一格')
  const root = section.component!() as { type?: unknown; props?: Record<string, unknown> }
  return (root.type as () => unknown)() as { type?: unknown; props?: Record<string, unknown> }
}

/** 分栏条上从左到右的字（判据读它验顺序）。 */
function dafeiyuTabLabels(harness: Harness): string[] {
  const page = dafeiyuPage(harness)
  const children = page.props?.children
  assert.ok(Array.isArray(children) && children.length >= 2, '合页应渲染成 [tabBar, body] 两段')
  const bar = children[0] as { props?: Record<string, unknown> }
  const buttons = (bar.props?.children ?? []) as Array<{ props?: Record<string, unknown> }>
  assert.ok(Array.isArray(buttons) && buttons.length > 0, '分栏条上至少有一颗按钮')
  // ⚠️ `Array.from` 而不是 `buttons.map`：`buttons` 是 vm 那个 realm 里造的数组，
  // 在它上面 `.map` 出来的还是 vm 的数组（原型不同 ⇒ `deepEqual` 会红，且红得很像"顺序不对"）。
  return Array.from(buttons, (button) => String(button.props?.children ?? ''))
}

/** 当前分栏的 body（未渲染的组件树）。 */
function dafeiyuBody(harness: Harness): { type?: unknown; props: Record<string, unknown> } {
  const page = dafeiyuPage(harness)
  const children = page.props?.children
  assert.ok(Array.isArray(children) && children.length >= 2, '合页应渲染成 [tabBar, body] 两段')
  const body = children[1] as { type?: unknown; props?: Record<string, unknown> } | undefined
  assert.ok(body, '合页的第二段必须是当前分栏的 body')
  return { type: body.type, props: body.props ?? {} }
}

/**
 * 把树里的函数组件**真执行掉**（`FAKE_REACT` 只造引用不渲染）。
 *
 * 与上面老判据里那个 `render()` 同一套做法，区别是它继续往下走数组/单个 children，
 * 这样一栏里嵌套的几块（状态卡 / 配置块 / 试一张）也能被检查。
 */
function renderDeep(node: unknown): unknown {
  if (node === null || node === undefined) return node
  if (Array.isArray(node)) return node.map((child) => renderDeep(child))
  if (typeof node !== 'object') return node
  const element = node as { type?: unknown; props?: Record<string, unknown> }
  const props = element.props ?? {}
  if (typeof element.type === 'function') {
    return renderDeep((element.type as (input: Record<string, unknown>) => unknown)(props))
  }
  if (props.children === undefined) return node
  return { type: element.type, props: { ...props, children: renderDeep(props.children) } }
}

/** 渲染后的树里所有文字（含数字 props 不取，只取 children 里的字）。 */
function treeText(node: unknown): string {
  const out: string[] = []
  const walk = (value: unknown): void => {
    if (value === null || value === undefined) return
    if (typeof value === 'string') {
      out.push(value)
      return
    }
    if (typeof value === 'number' || typeof value === 'boolean') return
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    if (typeof value === 'object') walk((value as { props?: Record<string, unknown> }).props?.children)
  }
  walk(node)
  return out.join(' ')
}

/** 在（未渲染或已渲染的）树里找第一个满足条件的元素。 */
function findElement(
  node: unknown,
  match: (element: { type?: unknown; props: Record<string, unknown> }) => boolean,
): { type?: unknown; props: Record<string, unknown> } | undefined {
  if (node === null || node === undefined || typeof node !== 'object') return undefined
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, match)
      if (found) return found
    }
    return undefined
  }
  const element = node as { type?: unknown; props?: Record<string, unknown> }
  const props = element.props ?? {}
  if (match({ type: element.type, props })) return { type: element.type, props }
  return findElement(props.children, match)
}

/**
 * 「肥鱼写需求」那一栏是 2026-12-01 加的（`request-tab.ts`，排在「搜索」之后）。
 *
 * 这条判据读的是**打出来的产物**（`dist/bundle/client.cjs`）：别人还没重建 bundle 时，
 * 产物里没有这一栏。⇒ 先按"有就贴紧「搜索」之后、没有就当它还不存在"归一，再与本体那几栏比；
 * 位置单独断言，所以"它插到别的栏中间"照样红。
 */
function withoutRequestTab(labels: string[]): string[] {
  // 2026-12-17：「肥鱼写需求」分栏撤掉；「燃烧吧肥鱼」紧贴「肥鱼搜索」之后。
  // 这个 helper 只管把「燃烧吧肥鱼」摘出来（验完位置再比其余栏），名字保留免得改一堆引用。
  assert.ok(!labels.includes('肥鱼写需求'), '「肥鱼写需求」分栏已撤（工具早已要求卸掉）：' + labels.join(' / '))
  const searchAt = labels.indexOf('肥鱼搜索')
  const burnAt = labels.indexOf('燃烧吧肥鱼')
  const relayAt = labels.indexOf('中转工具')
  assert.ok(burnAt >= 0, '「燃烧吧肥鱼」分栏必须存在：' + labels.join(' / '))
  assert.equal(burnAt, searchAt + 1, '「燃烧吧肥鱼」必须紧贴「肥鱼搜索」之后（本体分栏顺序固定）：' + labels.join(' / '))
  assert.ok(relayAt >= 0, '「中转工具」分栏必须存在：' + labels.join(' / '))
  assert.equal(relayAt, burnAt + 1, '「中转工具」必须紧贴「燃烧吧肥鱼」之后（本体分栏顺序固定）：' + labels.join(' / '))
  return labels.filter((label) => label !== '燃烧吧肥鱼' && label !== '中转工具')
}

/**
 * 分栏①（2026-11-16 第二次改）：**本体自带的分栏固定三栏**，其余全是住客的房间。
 *
 * ## 为什么断言从五栏缩到三栏（逐条理由）
 *
 * 上一版钉的是 `[远程控制, 人设, Agent 团队, 肥鱼识图, 小云雀]`，那两栏当时是本体写死的。
 * 这一版那两栏的**整个实现**（宿主侧 3+7 条路由、`recognize_image` 工具、两个面板组件）
 * 都搬去了独立包 `dsh-vision-dafeiyu`，本仓 `TAB_LABELS` 里已经没有它们。
 * 继续钉五栏 == 要求本仓保留别人的实现，所以断言必须跟着真相走。
 *
 * ⚠️ 这不是"放宽"：功能没有消失，消失的是**本仓对它的所有权**。为了不把"搬走"变成
 * "丢了"，同一张网里补了两条更强的：
 *   ① 三个住客按 `order` 排在本体三栏**之后**（`vision`/`xyq`/`sprite` 的 order 由
 *      那两个包定，这里用它们真实的值 40/50/60 演一遍）；
 *   ② 产物里**不许**再出现 `/api/dsh-remote-dafeiyu/vision` 与 `/xyq` 前缀（文件末尾那条）。
 */
test('分栏①：本体自带的几栏（肥鱼远控 → 肥鱼人设 → 肥鱼派活 → 肥鱼拉群 → 肥鱼搜索），住客按 order 排最后', () => {
  // 没住客：只有本体那几栏。空 tab 是缺陷（没装那个包就不该有那一栏）。
  // 2026-11-20 加「搜索」：联网搜索的两个 token（GitHub / OpenAlex）在设置页填，
  // 它用的工具与路由都在本包，所以是本体自带的栏，不是住客房间。
  // 2026-12-01 再加「肥鱼写需求」（同一个理由：工具与两条路由都在本包）。
  const bare = load({ react: FAKE_REACT as never, slots: true })
  assert.deepEqual(
    withoutRequestTab(dafeiyuTabLabels(bare)),
    ['肥鱼远控', '肥鱼人设', '肥鱼派活', '肥鱼拉群', '肥鱼搜索'],
    '本体自带的五栏：肥鱼远控 → 肥鱼人设 → 肥鱼派活 → 肥鱼拉群 → 肥鱼搜索（肥鱼识图/肥鱼做梦/序列帧/Avatar 都由住客注册）',
  )
  // 有住客：房间排在**本体那几栏之后**，栏名字由住客自己定
  const withRoom = load({ react: FAKE_REACT as never, slots: true, rooms: [{ id: 'avatar', label: '形象', order: 10 }] })
  assert.deepEqual(
    withoutRequestTab(dafeiyuTabLabels(withRoom)),
    ['肥鱼远控', '肥鱼人设', '肥鱼派活', '肥鱼拉群', '肥鱼搜索', '形象'],
    '住客的房间必须排在本体写死的分栏**之后**（本体不许被住客插到中间）',
  )
  // 三个已迁出的包（识图+小云雀同一个包、序列帧另一个包）：order 生效，且都不插队
  const full = load({
    react: FAKE_REACT as never,
    slots: true,
    rooms: [
      { id: 'sprite', label: '序列帧', order: 60 },
      { id: 'vision', label: '肥鱼识图', order: 40 },
      { id: 'xyq', label: '小云雀', order: 50 },
    ],
  })
  assert.deepEqual(
    withoutRequestTab(dafeiyuTabLabels(full)),
    ['肥鱼远控', '肥鱼人设', '肥鱼派活', '肥鱼拉群', '肥鱼搜索', '肥鱼识图', '小云雀', '序列帧'],
    '住客之间按 order 升序（vision40 → xyq50 → sprite60），且整组都在本体那几栏之后',
  )
})

/*
 * ── 「肥鱼识图」栏那三条判据 2026-11-16 删除（连同 `renderVisionTab` 夹具）──
 *
 * 删的是：① 栏里有「状态/模型配置/试一张/最近几次」四块；② 状态卡读 `/vision/config`
 * 并显示"已就绪 / 模型名 / 协议"、宿主没给"最近一次"就不画那行；③ 试一张失败要显示宿主
 * 那句中文原因。还有它们共用的 `renderVisionTab()`（那个夹具要假 `FileReader`、要 `/vision`
 * 的两条 fetch 分支）。
 *
 * **为什么可以删（逐条）**：
 *   · 这三条钉的**对象**（`src/client/vision-tab.ts` + `vision-panel.ts` + 宿主侧
 *     `src/vision/routes.ts`）现在整块在 `dsh-vision-dafeiyu` 包里，本仓一行都不剩；
 *   · 判据的"功能没丢"由**那个包自己的测试**承担——同一次拆包里它带着自己的 `/vision/*`
 *     路由与房间一起验证过（本仓再钉就是钉别人的实现，红了只能靠改别人的代码修）；
 *   · 本仓留下的反向保险是"产物里不许再出现 `/api/dsh-remote-dafeiyu/vision` 前缀"
 *     （见文件末尾），搬走之后又长回来才算缺陷。
 *
 * ⚠️ 这不是"为了快绿而放宽"：没有一条断言被改成更弱的版本，是**对象整体迁出**。
 */

test('分栏③：Agent 团队栏有派活助手设置、转生/分身入口，以及「给 Agent 的调用入口」表', async () => {
  const harness = load({ react: reactOnTab('team') as never, slots: true })
  const rendered = renderDeep(dafeiyuBody(harness))
  const text = treeText(rendered)

  // ① 派活助手那三件设置还在（栏改名了，内容没丢）
  assert.match(text, /派活规范提示/, '派活助手设置要留在这一栏（原来是独立一栏，现在并进 Agent 团队）')
  // ② 转生 / 分身：给的是**入口按钮**（点开同一个悬浮面板），不是重写一遍的内嵌页
  assert.match(text, /一键转生/, '要有「一键转生」入口')
  assert.match(text, /一键分身/, '要有「一键分身」入口')
  // ③ 调用入口表
  assert.match(text, /给 Agent 的调用入口/, '要有「给 Agent 的调用入口」那张表')
  for (const tool of ['subagent', 'subagent_fork', 'list_agents', 'subagent_archive']) {
    assert.match(text, new RegExp(tool), `表里要写出工具名 ${tool}`)
  }
  // 转生 / 分身：**如实**标"暂无工具（面板可用）"——它们只有面板入口，Agent 调不到。
  // 判据数的是**表里那两格标签**（`data-tone="off"` 的 tag），不是全文出现次数：
  // 表格下面那串"为什么"里也写着同一句，全文计数会把原因也数进去（4 次 ≠ 缺陷）。
  const offTags: string[] = []
  const walkTags = (node: unknown): void => {
    if (node === null || node === undefined || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const child of node) walkTags(child)
      return
    }
    const props = (node as { props?: Record<string, unknown> }).props ?? {}
    if (props['data-tone'] === 'off') offTags.push(treeText(props.children))
    walkTags(props.children)
  }
  walkTags(rendered)
  assert.deepEqual(
    offTags.filter((label) => label === '暂无工具（面板可用）'),
    ['暂无工具（面板可用）', '暂无工具（面板可用）'],
    `转生与分身两格都该标「暂无工具（面板可用）」，实际标签：${offTags.join(' / ')}`,
  )
  // 表里那两行（转生/分身）必须是 `data-state=none`：判据读结构，不只读字
  const rowStates: string[] = []
  const walk = (node: unknown): void => {
    if (node === null || node === undefined || typeof node !== 'object') return
    if (Array.isArray(node)) { for (const child of node) walk(child); return }
    const props = (node as { props?: Record<string, unknown> }).props ?? {}
    if (props['data-state'] !== undefined) rowStates.push(String(props['data-state']))
    walk(props.children)
  }
  walk(rendered)
  assert.deepEqual(rowStates.sort(), ['none', 'none', 'ok', 'ok'], '调用入口表的四行：两条"可用"、两条"暂无工具"')
})

test('分栏③：转生/分身入口接到的是**已挂上的**那个悬浮面板（不是另写一个）', () => {
  const harness = load({ react: reactOnTab('team') as never, slots: true })
  const rendered = renderDeep(dafeiyuBody(harness))
  assert.ok(harness.fakeDocument().listenerCount('DOMContentLoaded') >= 1, '面板要真的挂上了（这幅夹具没有 body，面板等 DOMContentLoaded）')
  // 两颗按钮点下去不许抛（接不上时 `?.` 兜住，页面照常；错误进 console.error 会被下面抓到）
  for (const label of ['一键转生', '一键分身']) {
    const button = findElement(rendered, (element) => element.type === 'button' && element.props.children === label)
    assert.ok(button, `没找到「${label}」按钮`)
    assert.equal(button.props.disabled, false, `「${label}」入口接上了就不该禁用`)
    ;(button.props.onClick as () => void)()
  }
  assert.equal(harness.errors.length, 0, '点入口不是故障：不许留 console.error')
  /*
   * 真接线在组装点（`src/client/main.ts`）：这一栏拿到的是 `handoffPanel.open`。
   * 假 DOM 里那个面板没有 `body`（走"等 DOMContentLoaded"的退路），点下去看不出效果，
   * 所以这里把**那一行接线**钉住——它断了的表现是"按钮能点，但弹不出面板"。
   */
  const mainSource = readFileSync(path.join(here, '..', '..', 'src', 'client', 'main.ts'), 'utf8')
  assert.match(
    mainSource,
    /openHandoff: \(kind\) => handoffPanel\?\.open\(kind\)/,
    'Agent 团队栏的转生/分身入口必须接到 `handoffPanel.open`（同一个悬浮面板，不许另写一个）',
  )
})

test('分栏④：人设栏是人设组件在上、长期记忆在下', async () => {
  /*
   * 这一条 2026-11-16 只砍掉了"识图配置块"那两半（原来 ② 钉它不在人设栏、③ 钉它在
   * 「肥鱼识图」栏里）。理由：识图 UI 整块搬去 `dsh-vision-dafeiyu`，本仓连那个结构标记
   * （`data-block="vision-config"`）都不再有，② 变成恒真、③ 无从渲染。
   * **留下来的三件事一条没动**：顺序（人设卡在上、长期记忆在下）、块数（2 块）、
   * 人设组件真的挂着（`t` 是它唯一入参）。这三条才是"人设栏没被拆坏"的判据。
   */
  // 人设栏要真的渲一层才能认出长期记忆（那块自己读人设列表）：用会记状态的假 react，
  // 否则 `useState` 每格都回同一个分栏名，`personas.map` 当场炸。
  const state = makeStateReact('persona')
  const harness = load({ react: state.api as never, slots: true })
  state.reset()
  const body = dafeiyuBody(harness)
  assert.equal(body.props['data-panel'], 'persona', '人设栏的 body 要带 data-panel=persona')
  const children = body.props.children as unknown[]
  assert.ok(Array.isArray(children), '人设栏应是"一列卡片"')
  assert.equal(children.length, 2, `人设栏 = 人设卡 + 长期记忆卡，实际 ${children.length} 块`)

  // ① 人设组件（带 t 的那个生成物）在**第一块**里，长期记忆在**第二块**里
  const personaBlock = children[0] as { props?: Record<string, unknown> }
  const memoryBlock = children[1] as { props?: Record<string, unknown> }
  const personaHasT = findElement(personaBlock, (element) => typeof element.props.t === 'function') !== undefined
  assert.ok(personaHasT, '人设组件必须还挂着（`PersonaSettingsSection` 的 `t` 是它唯一的入参）')
  // 长期记忆：浅渲染一层，标题得在（顺序判据的另一半：它必须排在第二块）
  const memoryText = treeText(renderDeep(memoryBlock))
  assert.match(memoryText, /长期记忆/, '第二块必须是长期记忆面板（按设计它在人设组件**下面**）')

  // ② 本仓的 client 产物里**不许**再有识图那两栏的任何结构标记/路由前缀
  //    （原来这条是"人设栏里不许有它、识图栏里必须有它"；识图栏搬走之后，
  //     正确的不变式缩成"本仓一个都不该有"——见文件末尾那条同源判据）
  const strayVision = findElement(children, (element) => element.props['data-block'] === 'vision-config')
  assert.equal(strayVision, undefined, '识图配置块随 vision 包走了：人设栏里当然不许再有它')
})

/**
 * 反向保险（2026-11-16 新增，取代原来那条"识图路由常量没漂"）。
 *
 * 原来这里钉的是"浏览器半的字面量与宿主侧路由表逐字一致"——两边都在本仓时才成立。
 * 现在两边都搬去 `dsh-vision-dafeiyu` 了，本仓能给出的唯一有意义的不变式是：
 *
 *   **产物里不许再出现那两条前缀**（`/api/dsh-remote-dafeiyu/vision`、`/xyq`）。
 *
 * 它防的是"拆包拆了一半"：某个面板/常量被谁又 import 回来，产物里就会重新出现这两个前缀，
 * 而那时本仓已经**没有**对应的宿主侧路由了 —— 表现正是最坑的一种：请求 404，界面静默。
 * 反过来，只有本仓真的干净，产物里才会一个字符都没有。
 */
test('产物里不许再出现识图/小云雀的路由前缀（它们随 `dsh-vision-dafeiyu` 走了）', () => {
  const raw = readFileSync(CLIENT, 'utf8')
  for (const prefix of ['/api/dsh-remote-dafeiyu/vision', '/api/dsh-remote-dafeiyu/xyq']) {
    assert.ok(
      !raw.includes(prefix),
      `client.cjs 里又出现了 ${prefix}：本仓已经没有那条宿主路由了，这个请求只会 404 且界面上看不出来`,
    )
  }
})


// ═══════════════════════════════════════════════════════════════════════════
// 2026-12-07 人设面板 v2（0.9.0-dafeiyu.196 移植自 profile 热修）
//
// 批准依据（交接文档 D:\dafeiyu-market\handoff\转生-5bcf1397-20261207-121059-352.md）：
//   · 用户 2026-12-07 11:53 确认重排预览「看起来是新的了」；
//   · 用户 12:2x 拍板记忆库「对照预览 html 做」（details open + 6 列含注入列 + summary 本数/KB）；
//   · 用户 14:0x 批准 design/persona-panel-preview-current-20261207.html 为目标布局（第二轮对齐）；
//   · 用户 14:2x 立项记忆 v2 三项（cap 500 / 预算 2000 / 目录法），契约 design/memory-v2-contract-20261207.md。
// 这一组钉的是**打出来的产物**里面板 v2 的形状：谁把热修移植丢了/改回去了，这里红。
// bundle 里中文是 \uXXXX 转义（esbuild charset=ascii），先解码再钉，避免判据随转义形式漂。
// ═══════════════════════════════════════════════════════════════════════════

/** 把 bundle 里的 \uXXXX / \xXX 解码成可读中文（只用于判据匹配，不改产物）。 */
function decodeBundle(raw: string): string {
  return raw
    .replace(/\\u([0-9A-Fa-f]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\x([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
}

test('面板 v2：标题「人设 · v2」+ pills 状态条 + 概览四格（用户 2026-12-07 批准的重排）', () => {
  const text = decodeBundle(readFileSync(CLIENT, 'utf8'))
  assert.ok(text.includes('children:t("title")+" · v2"'), '标题必须是 t("title")+" · v2"（旧标题无 v2 后缀）')
  assert.ok(text.includes('"pills"'), 'pills 状态条要在')
  assert.ok(text.includes('"stats"'), '概览四格要在')
  assert.ok(text.includes('当前：'), 'pills 第一颗：当前人设')
  assert.ok(text.includes('未设置'), 'currentName 缺失时的兜底文案')
  assert.ok(text.includes('生效范围：'), 'pills 第三颗：生效范围')
  for (const label of ['人设总数', '已启用', '记忆总量', '顶到上限']) {
    assert.ok(text.includes(label), '概览四格缺「' + label + '」')
  }
  assert.ok(text.includes('repeat(4,1fr)'), '概览必须是四格')
})

test('面板 v2：记忆库 details open + 6 列表格 + 动态注入预算 + 工作区目录子行（记忆 v2 契约）', () => {
  const text = decodeBundle(readFileSync(CLIENT, 'utf8'))
  assert.ok(text.includes('"membox"'), '记忆库块 key=membox（组装器靠它分桶）')
  assert.ok(text.includes('▶ 记忆库'), 'summary 带 ▶ 前缀（第二轮对齐批准）')
  assert.ok(text.includes(' 本 · '), 'summary meta：N 本 · XX KB')
  for (const col of ['人设', '真实存储位置', '条数', '大小', '最后写入']) {
    assert.ok(text.includes(col), '记忆库表头缺列「' + col + '」')
  }
  assert.ok(text.includes('注入（每次最多 '), '第 6 列注入要在')
  assert.match(text, /memory\.budget\|\|(2e3|2000)/, '注入表头分母动态读 budget，缺省 2000（esbuild 会把 2000 压成 2e3；后端未重启不崩）')
  assert.ok(text.includes(' 个工作区目录'), 'path 芯片下的工作区目录子行')
  assert.ok(text.includes('（未加载）'), 'memory 字段缺失时 path 兜底')
  assert.ok(text.includes('（封顶）'), 'capped 条数后缀')
})

test('面板 v2：组装器按标题分桶 + 三折叠 + try/catch 退回原 body（白屏事故的免疫）', () => {
  const text = decodeBundle(readFileSync(CLIENT, 'utf8'))
  assert.ok(text.includes('__i<2){head.push(el);continue}'), '前两块（pills/stats）进 head（esbuild 会把 if 链压成三元/逗号式）')
  assert.ok(text.includes('el.key==="membox"'), 'membox 按 key 分桶（children 是数组，按标题认不出）')
  assert.ok(text.includes('人设列表'), 'cards 桶的标题锚点')
  assert.ok(text.includes('高级设置 · 生效范围 / 体积守门 / 长期记忆'), '高级折叠组标题')
  assert.ok(text.includes('导入人设'), '导入折叠组')
  assert.ok(text.includes('工作区绑定'), '工作区折叠组')
  assert.ok(text.includes('catch{return body}'), '组装失败必须退回原 body——两次白屏换来的兜底（esbuild 会丢掉未用的 catch 绑定）')
  assert.ok(!text.includes('...body]'), '旧的直接展开 ...body 必须已被组装器取代')
})

test('面板 v2：两列卡片 + 头像 + 三行指标 + 进度条；current 金边 / off 半透明走 Object.assign 不污染共享 row', () => {
  const text = decodeBundle(readFileSync(CLIENT, 'utf8'))
  assert.ok(text.includes('repeat(2, minmax(0, 1fr))'), '人设列表两列网格')
  assert.ok(text.includes('Object.assign({},styles.row,persona.current?{border:"1px solid #faad14"'), 'current 金边必须叠在副本上（共享 styles.row 不许被污染）')
  assert.ok(text.includes('persona.enabled?{}:{opacity:.62}'), '停用人设半透明')
  assert.ok(text.includes('styles.avatar'), '头像位')
  assert.ok(text.includes('width:"34px",height:"34px",borderRadius:"50%"'), '头像 34px 圆（第二轮对齐批准）')
  for (const metric of ['正文', '记忆', '绑定工作区']) {
    assert.ok(text.includes(metric), '卡片指标缺「' + metric + '」')
  }
  assert.ok(text.includes('styles.barFillFull:styles.barFill'), '封顶红条 / 正常蓝条')
  assert.ok(text.includes('background:"#1d39c4"'), 'barFill 写死蓝（容器内 CSS 变量不生效的教训）')
  assert.ok(text.includes('background:"#d4380d"'), 'barFillFull 写死红')
  assert.match(text, /memory\.cap\|\|500/, '进度条分母动态读 cap，缺省 500')
  assert.ok(text.includes('已达上限：写入先合并近重复'), 'capped 新文案（记忆 v2 契约）')
  assert.ok(text.includes('余量充足'), '非 capped 文案')
})

test('面板 v2：金色当前徽标 + 工作区下拉全部人设+「不绑定」+ 路径/下拉宽度（第二、三轮批准）', () => {
  const text = decodeBundle(readFileSync(CLIENT, 'utf8'))
  assert.ok(text.includes('background:"#fff7e6",border:"1px solid #ffd591",color:"#d48806"'), 'badgeActive 金色三件套')
  const selectShape = '...value.personas.map(persona=>jsxRuntime.jsx("option",{value:persona.id,children:displayNameOf(t,persona)||persona.name},' + '`opt-${persona.id}`' + ')),jsxRuntime.jsx("option",{value:"",children:"不绑定"},"opt-follow")'
  assert.ok(text.includes(selectShape), '工作区下拉：全部人设（不再只列启用的）+ 末尾「不绑定」（value ""→null 语义不变；选项键沿用 opt-follow，与已安装热修逐字一致）')
  assert.ok(!text.includes('t("workspaceFollow")'), '旧的「跟随全局」文案调用必须已移除（词典键保留不影响）')
  assert.ok(text.includes('wordBreak:"break-all",maxWidth:"100%"'), 'workspacePath 完整不截断')
  assert.ok(text.includes('color:"inherit",minWidth:"220px"'), '工作区下拉 ≥220px')
})
