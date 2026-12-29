/**
 * index — cordis bundle 入口（host 侧）。
 *
 * 职责边界（取证 docs/legacy-spec/host-plugin-cordis.md §1）：这个文件只做三件事
 * —— 读配置并校验、探测内核载体、把内核端口/中继客户端/运行时/防休眠接起来并持续写状态快照。
 * 配对入口只有状态栏那颗 pill（`pill/start.ts` 挂的那七条路由：六条配对 + 一条配置读写）。业务逻辑都在 `core/`，
 * 平台知识都在 `platform/`。
 *
 * 三条不可违反的纪律：
 *
 * 1. **`apply()` 绝不向外抛异常**。宿主加载 bundle 时若这里抛出，整个 profile 起不来。
 *    所有失败路径都收敛成"写一次 status.json + 记一条日志"。
 * 2. **不写 `inject:` 闸门**（见同目录 cordis.patch.yml 注释）：本文件对每个内核面
 *    都软探测，写闸门只会让某一代宿主缺服务时整行不激活、插件静默不加载。
 * 3. **`provide()` 无条件执行**：外部（测试、其它插件）拿到的永远是同一个句柄，
 *    runtime 还没起来时 `createPairing()` 返回 null，而不是"这个插件不存在"。
 */
import path from 'node:path'
import { type CmdPayload, type EvPayload, type NotifyItem } from '@dsh-remote/protocol'
import { HostRuntime, type RuntimeTransport } from './core/runtime.js'
import { KeepAwake } from './core/sleep-policy.js'
import { PairingSlots } from './core/keys.js'
import { createPairApproval } from './shell/pair-approval.js'
import { createMpCodeFetcher } from './shell/mp-code.js'
import { PairingWindow, tokenHandle } from './core/pairing-window.js'
import { createPairIssuance } from './core/pair-issuance.js'
import { buildLogRecord } from './shell/log-line.js'
import { isoOrUndefined } from './shell/iso.js'
import { createPairFlow } from './core/pair-flow.js'
import { selectConversationsToVoid } from './core/void-policy.js'
import { createHousekeeping } from './core/housekeeping.js'
import { createCarrierProbe } from './core/carrier-probe.js'
import { SERVICE_NAMES, type HostContext as LooseContext } from './core/host-context.js'
import { RelayClient } from './transport/relay.js'
import { SystemSleepBackend } from './platform/sleep-posix.js'
import { createServicesKernel } from './platform/carrier-services.js'
import { createOneShotTimers, DEFAULT_SYSTEM_CLOCK } from './core/clock.js'
import { StatusFile, STATUS_REFRESH_MS } from './shell/status.js'
import { resolveHostId } from './shell/host-id.js'
import { PairStore } from './shell/pair-store.js'
import { describeSelfHosting } from './shell/self-hosting.js'
import {
  DEFAULT_CONFIG,
  readConfig,
  redact,
  resolvePairStoreFile,
  resolveUploadDir,
  validateConfig,
  type PluginConfig,
} from './shell/config.js'
import { startPill, type PillHandle } from './pill/start.js'
// 人设那一半（0.8.0 起与远控共用一个包、一行）。挂载点单列一个文件：
// 它的判据是「探不到 systemPrompt 就不挂」，那一条必须能单独测，也必须留下原因。
import { mountPersona } from './persona/mount.js'
// 识图 + 小云雀（2026-11-16 搬去独立包 `dsh-vision-dafeiyu`）：那个包自带
// `/api/dsh-remote-dafeiyu/{vision,xyq}/*` 三条/七条路由与两个设置页房间
// （`vision` order40、`xyq` order50）。本体这边**一行都不留**。
// 子代理监视器（2026-11-09）：一条只读路由给桌面端页面，手机走协议命令。
import { startSubagents, type SubagentsHandle } from './subagents/start.js'
// 一键转生 / 一键分身（0.9.0.53）：三条回环路由 + 一个作业管理器。
import { startHandoff, type HandoffHandle } from './handoff/start.js'
import { startGroups, type GroupsHandle } from './groups/start.js'
import { startCodex, type CodexHandle } from './codex/start.js'
// CLI 外部成员（2026-12-10，206）：minimax（mcode）/ qoder；与 codex 共用 kind:'codex' + codex.agent。
import { startCliAgents, type CliAgentsHandle } from './cliagent/start.js'
import { createExternalAgentBridge } from './cliagent/bridge.js'
import { externalAgentOf, MAX_MEMBERS } from './groups/service.js'
// 联网搜索（2026-11-20）：五个工具（web_search_fy / paper_search / paper_read / repo_search /
// websearch_guide），只软探测 tools 服务，没有路由也没有后台任务。
import { startWebsearch, type WebsearchHandle } from './websearch/start.js'
// 肥鱼写需求（release 189）：draft_requirement + request_guide，只软探测 tools，没有路由与后台任务。
import { startRequest, type RequestHandle } from './request/start.js'
// 燃烧模式（2026-12-16 并入，原独立插件 dsh-closed-loop）：按会话开关 + selfloop 指令注入 + 进度路由。
import { startBurn, type BurnHandle } from './burn/start.js'
// 工具面板（2026-12-24，240）：按会话工具组开关（restrict 遮罩 + 技能影子 + 提示词 + 使用计数）。
import { startToolbox, type ToolboxHandle } from './toolbox/start.js'
import { startRelay, type RelayHandle } from './relay/start.js'
// 微信开发者工具「运行时读写」（2026-12-08，release 202）：wechatide_probe + wechatide_probe_guide，
// 只软探测 tools；子进程只在 platform 适配器里起（本域 core 不认 node:child_process）。
import { startWechatIdeProbe, type WechatIdeProbeHandle } from './wechatide-probe/start.js'
import { createWechatIdePort } from './platform/wechatide-probe.js'
import { startSceneArt, type SceneArtHandle } from './scene-art/start.js'
import { createSceneArtPort } from './platform/scene-art.js'
import { startRelayHost, type RelayHostHandle } from './relayhost/start.js'
// 序列帧精灵图（0.9.0.55 → 2026-11-16 搬去独立包 `dsh-dev-kit-dafeiyu`）：20 个工具、
// 工具页 `/plugins/dafeiyu-sprite/`、skill 安装器全在那边；它自己领房间 `sprite`（order60）。
// 本体只保留"铺内置 skill"这一件事（见下面 `installPackagedSkills`）：那个批量安装器
// 原本躺在 `sprite/skill.ts` 里，但它装的是 `assets/skills/` 下的**全部** skill，包括
// 仍留在本包的 `dafeiyu-plugin-dev`——整块删掉会让那份 skill 静默停更。
import { installPackagedSkills, packageRoot } from './skills/install.js'
// 扩展列表（2026-11-16）：设置页「远程控制」里那半张表，装/启用/禁用/卸载**白名单**里的扩展。
import { startExtensions, type ExtensionsHandle } from './extensions/start.js'
import { resolveProfileDir } from './extensions/service.js'
// 虚拟形象的「浏览器面」（三条只读路由 + 悬浮小窗）2026-11-16 搬去独立包
// `dsh-avatar-dafeiyu`；本体只留素材契约（`platform/avatar-manifest.ts`）与手机协议那两条命令。
// 记忆库（0.9.0）：人设的「长期记忆」段 + 设置页记忆面板 + 三个工具。
import { startMemory, type MemoryHandle } from './memory/start.js'
import { resolveDshHome } from './memory/service.js'
// 会话备份（2026-10-28）：一个包两件事。备份**永远不许**影响远控主链路，
// 所以它下面每一处调用都自带 try/catch，起不来也只是少一张卡片。
import { BackupService } from './backup/service.js'
import { readCosStatus } from './backup/config.js'
import type { ConfigSource, EffectivePluginConfig } from './pill/config-routes.js'
import { claimHostToken, readStoredHostToken, resolveHostTokenFile, writeStoredHostToken } from './shell/claim-token.js'
import { readUserConfig, resolveUserConfigFile, saveUserOverrides as persistUserOverrides, type UserOverrides } from './shell/user-config.js'
import { guardedSubscribe } from './platform/guard.js'
import { type LivePairing, type PillStatus } from './pill/routes.js'
import { PLUGIN_VERSION } from './version.js'
import type { KernelPort, Clock } from './ports/index.js'

/** 我们只用到 ctx 的几个成员，所以不硬依赖 @deepseek-ai/cordis 的类型。 */
export interface RuntimeHandle {
  readonly config: PluginConfig
  state(): Record<string, unknown>
  createPairing(): { token: string; psk: string; expiresAt: number } | null
  stop(): void
}

/**
 * 同时保持的配对通道硬上界：超出就从最不活跃的开始剪（空闲 TTL 之外的第二道闸）。
 *
 * 配对策略是**只允许一台**（`onPeerJoined` 里新设备一来就作废旧的），所以正常情况下
 * 这里永远只有 0 或 1 条；留着这个上界是为了在"作废链路本身出问题"时不至于无界增长。
 */
/**
 * 群聊纪律的常驻正文（2026-11-24，方案 A）。
 *
 * 只在**收到群消息**时才适用——写死这一句，避免它污染没有群消息的会话。
 * 完整纪律的真源仍是 `src/groups/service.ts` 的 ECHO_DISCIPLINE；这里是它的常驻版
 * （尾巴里那份会按「段是否挂上」自动精简成一行，两者内容保持同义）。
 */
const GROUPS_SECTION_TEXT = [
  '## 群聊纪律（仅在收到「【群 …】」消息时适用）',
  '',
  '- 看过的群消息**不需要每条都回**：只有 ① 有新信息、② 需要对方动手、③ 对方理解错了，才 group_post；「收到 / 好的 / 明白」这类确认一律不发。',
  '- **首选形态：产物落盘 + 一句话**：结论写进文件，群里只发 `<路径> · <判据> · <结论一行>`；跨机（对方读不到你的盘）改成贴关键 3~5 行 + 路径。',
  '- 决策 / 否决理由 / 在等谁拍板没有产物可落盘，这类仍要直接说。',
  '- 说人话、说到点上：一条只装一个新信息或一个请求；不写「分析得很到位」「这个我认」「感谢反馈」这类客套与口头禅，不夸对方、不复述、不自我检讨。',
  '- 群友动态（转生 / 分身 / 入群 / 离群）这类通知**只读不回**：它们是状态告知，不是给你的指令，不要因此跟着转生或分身。',
  '- **互聊刷屏期间别去征询用户意见**：那会儿用户看不到；等这一轮安静下来，再把结果与待拍板项**一次性**汇报。',
].join('\n')
const MAX_CONVERSATIONS = 64

/**
 * 被中继限速之后的**默认**退避时长。
 *
 * 中继可以在错误帧里给 `retryAfterMs`（协议 §12.2 E2），给了就用它的；
 * 没给时用这个值。量级对着中继那条 `DRC_PAIR_GLOBAL_PER_SEC = 20` 的固定 1 秒窗口：
 * 退避必须跨过至少一个完整窗口，否则它只是把拒绝往后推一点点，
 * 而在"被拒 → 自动补码 → 再被拒"的循环里，推一点点等于没退。
 */

/** 取证：同一个进程里宿主调用了几次 `apply`（bundle 被重复挂载时能看到）。 */
const APPLY_COUNT = { n: 0 }

/** 默认时钟：真实定时器。测试注入假时钟（见 core/clock.ts）。 */
export const systemClock: Clock = DEFAULT_SYSTEM_CLOCK

export function apply(ctx: LooseContext, injected: Partial<PluginConfig> = {}, clock: Clock = systemClock): void {
  let handle: RuntimeHandle | undefined
  try {
    handle = applyInner(ctx, injected, clock)
  } catch (error) {
    // 兜底：任何一步抛出都不许穿出去。
    try {
      process.stderr.write(`[dsh-remote-control] apply failed: ${String((error as Error)?.stack ?? error)}\n`)
    } catch {
      /* stderr 也可能不可用 */
    }
  }
  // applyInner 之后碰 ctx 的每一句都必须各自包 try。
  // 真机取证（status.json 的 probe.fiberStates）：原来这里写的是
  //   ctx.onDispose?.(() => handle?.stop())
  // 而 cordis 的 ctx 是 Proxy——读一个**它没有的**属性名不是返回 undefined，是抛错
  // （reflect.ts 的 get trap：`cannot get property "onDispose" without inject`），
  // 可选链 `?.` 只挡 null/undefined、挡不住抛错。这一句抛出被 Fiber._reload 捕获，
  // 我们的 fiber 进 FAILED → _unload 把 applyInner 里登记的六个 ctx.inject 子 fiber
  // 一起 dispose（probe.injectChildren 全在 @DISPOSED/uid=null）→ 回调永远不触发 →
  // carrier=none，哪怕 `ctx.get('sessions', true)` 两秒后一直拿得到服务。
  // 卸载钩子只能用 cordis 真存在的 `ctx.effect`（reflect.ts:220 mixin 了它）。
  try {
    ctx.provide?.('dshRemoteControl', {
      get state(): Record<string, unknown> {
        return handle?.state() ?? { relay: 'offline', carrier: 'none', reason: 'not-started' }
      },
      createPairing: (): { token: string; psk: string; expiresAt: number } | null => handle?.createPairing() ?? null,
    })
  } catch {
    /* 这一代宿主可能不支持 provide */
  }
  /**
   * ── 记忆库（0.9.0）──────────────────────────────────────────────
   * 与远控/人设同一条纪律：起不来只是少一块界面。建在 `apply` 这一层是因为
   * **人设宿主在 apply 后面才挂**，要把它当参数递进去拼「长期记忆」段。
   */
  let memoryHandle: MemoryHandle | undefined
  try {
    memoryHandle = startMemory(ctx as never, {
      dshHome: resolveDshHome(process.env),
      log: (message, fields) => {
        try {
          process.stderr.write(`[dsh-remote-control memory] ${message}${fields ? ` ${JSON.stringify(fields)}` : ''}\n`)
        } catch {
          /* stderr 也可能不可用 */
        }
      },
    })
  } catch (error) {
    memoryHandle = undefined
    try {
      process.stderr.write(`[dsh-remote-control] 记忆库起不来（远控/人设不受影响）：${String((error as Error)?.message ?? error)}\n`)
    } catch {
      /* stderr 也可能不可用 */
    }
  }

  let disposeHooked = false
  try {
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => () => {
        void handle?.stop()
        try {
          memoryHandle?.stop()
        } catch {
          /* 停机动作不许拖住停机 */
        }
      })
      disposeHooked = true
    }
  } catch {
    /* 没有 effect 口的代际 */
  }
  // ③ 人设那一半。**它在远控之后挂、且自己一层 try**：远控起不来照样要能配对，
  // 人设挂不上照样要能远控。两条链路谁都不许把谁带走。
  //
  // 注意这里传的是 `injected`（profile 里那一行配置）而不是 `handle.config`：
  // 人设的配置口是 `persona: { enabled, ... }`，而远控的 `validateConfig` 只认自己的键，
  // 走校验后的 config 会把它丢掉。
  try {
    const persona = mountPersona(ctx, injected as { persona?: unknown }, memoryHandle ? { memory: memoryHandle.service } : undefined)
    if (!persona.mounted) {
      // 「没挂上」必须说得出为什么——否则表现就是"设置页里人设那栏没了"，且日志全绿。
      process.stderr.write(
        `[dsh-remote-control] persona 未挂载：${persona.reason}（宿主这一代没把 systemPrompt 当服务给出，远控不受影响）\n`,
      )
    }
  } catch (error) {
    try {
      process.stderr.write(
        `[dsh-remote-control] persona 挂载失败（已吞掉，远控不受影响）：${String((error as Error)?.stack ?? error)}\n`,
      )
    } catch {
      /* stderr 也可能不可用 */
    }
  }

  if (!disposeHooked && 'onDispose' in ctx) {
    // `'x' in ctx` 走的是 Proxy 的 has trap，不抛错——这是在这个宿主上"探测一个属性
    // 到底有没有"的唯一安全姿势；直接点属性就等着抛。测试替身/别的代际才提供 onDispose。
    try {
      ;(ctx as { onDispose?: (fn: () => void) => void }).onDispose?.(() => {
    void handle?.stop()
    try {
      memoryHandle?.stop()
    } catch {
      /* 停机动作不许拖住停机 */
    }
  })
    } catch {
      /* 同上 */
    }
  }
}

function applyInner(ctx: LooseContext, injected: Partial<PluginConfig>, clock: Clock): RuntimeHandle | undefined {
  const log = (message: string, fields: Record<string, string | number | boolean | undefined> = {}): void => {
    try {
      process.stdout.write(`${JSON.stringify(buildLogRecord(message, fields, new Date().toISOString()))}\n`)
    } catch {
      /* GUI 宿主里 stdout 可能不可用 */
    }
  }

  /**
   * **四级配置**：`默认值 < 设置页写下的自定义项 < patch 注入 < 环境变量`
   * （2026-10-11 加第三级；前两级与旧实现一致）。
   *
   * 为什么合成**两趟**：自定义项落在 `statusFile` 旁边（`user-config.json`），
   * 而 `statusFile` 本身是第一趟才读出来的。两趟都是纯函数调用（各读一次盘），
   * 代价可以忽略，换来的是"秘钥路径不靠猜"。
   *
   * ⚠️ 两趟之间**只有** `statusFile` 这一个用途；自定义项本身不含 `statusFile`
   * （设置页那一栏只有"自部署地址 / token"两项）。
   */
  const baseConfig = readConfig(injected, process.env)
  const userConfigFile = resolveUserConfigFile(baseConfig.statusFile)
  let userOverrides = readUserConfig(userConfigFile, log)
  const config = readConfig(injected, process.env, userOverrides)
  // 载具探测的复查（8s/25s/60s）与载具宽限都是"宿主还活着就顺手看一眼"的一次性动作。
  // 它们必须 unref 且在停机时撤掉，否则 60s 那一发会把事件循环钉住——`node e2e/run.mjs`
  // 1.2s 跑完却 60s 才退出、任何 headless/CLI 跑法白等一分钟，都出自这里（见 core/clock.ts）。
  const oneShot = createOneShotTimers(clock)
  const status = new StatusFile(config.statusFile, clock)
  /**
   * 这一台主机的身份。配置给了就用配置的，否则读/写 status.json 旁边那个 `host-id` 文件
   * ——**不能每次加载现造**，那会让中继顶不了旧号、往换过身份的对端推帧（取证 §3.4 与
   * `shell/host-id.ts`）。`statusFile` 被清空（关掉快照）时不猜目录，退回一次性身份。
   */
  const hostId = resolveHostId(config.statusFile ? path.dirname(config.statusFile) : '', config.hostId)

  /**
   * ── host token：谁给的 / 盘上认领来的 / 现在去认领（2026-10-11）──────────────
   *
   * 目标形态是「插件装完就能用」：装完**什么都不用配**。所以这里的顺序是
   * ① env / patch / 设置页（`readConfig` 已经合成进 `config.hostToken`）；
   * ② 盘上那枚**认领来的** token（`host-token.json`，只在 `serverUrl` 与当前一致时才算数）；
   * ③ 都没有 ⇒ 向中继认领一枚（异步，**不阻断启动**）。
   *
   * ⚠️ 认领来的那一枚**不写回 `config.hostToken`**：那个字段的语义是"配置层合成出来的值"
   * （`state()` 与设置页都靠它区分"用户配的"与"机器自己去要的"）。生效值走
   * {@link effectiveTokenState}，两处都从那里读。
   */
  const hostTokenFile = resolveHostTokenFile(config.statusFile)
  const envToken = (config.hostTokenEnv ? (process.env[config.hostTokenEnv] ?? '') : '').trim()
  const patchToken = typeof injected?.hostToken === 'string' ? injected.hostToken.trim() : ''
  const envUrl = (process.env.DRC_SERVER_URL ?? '').trim()
  const patchUrl = typeof injected?.serverUrl === 'string' ? injected.serverUrl.trim() : ''
  /** 盘上认领来的那一枚（空 = 没有）与**它是向哪台中继领的**。 */
  let claimedToken = ''
  let claimedForUrl = ''
  /** `pending` = 认领请求还没落地，此刻**不许**打开启动闸门（RelayClient 是在构造时读 token 的）。 */
  let claimState: 'not-needed' | 'pending' | 'ok' | 'failed' = 'not-needed'
  let claimReason = ''
  let claimStatus = 0

  const effectiveTokenState = (): { token: string; source: ConfigSource } => {
    if (config.hostToken) {
      // `readConfig` 的合成顺序就是 env > patch > 用户配置，所以按同一个顺序回答来源。
      return { token: config.hostToken, source: envToken ? 'env' : patchToken ? 'patch' : 'user' }
    }
    // ⚠️ **同时判 serverUrl**：认领来的那一枚属于某一台具体的中继，换地址之后拿它去连
    // 只有两种结果——被拒，或者把上一台中继的凭据送给一台陌生的服务器（`claim-token.ts` 文件头）。
    if (claimedToken && claimedForUrl === config.serverUrl) return { token: claimedToken, source: 'claimed' }
    return { token: '', source: 'none' }
  }

  if (!config.hostToken && config.enabled) {
    // hostId 也参与判定：盘上那枚是**绑在某个身份上的**，拿别的身份的令牌去连
    // 只会一直 `bad_token`（而它盘上有令牌就不会重新认领）—— 见 `claim-token.ts` 文件头。
    const stored = readStoredHostToken(hostTokenFile, config.serverUrl, hostId, log)
    if (stored) {
      claimedToken = stored
      claimedForUrl = config.serverUrl
      log('host token restored from disk', { file: path.basename(hostTokenFile), tokenLength: stored.length })
    } else {
      // 认领是**异步**的：这一刻还没有 token，但也不该因此拒绝启动
      // （`validateConfig` 会为缺 token 报 error —— 那一条在下面被显式豁免）。
      claimState = 'pending'
    }
  }
  /**
   * "token 会有"这件事：认领在路上，或者盘上已经有一枚。
   *
   * 它只影响**一个**判断：`validateConfig` 的 `hostToken: error` 在此时**不算阻断**
   * —— 否则全新安装的机器永远走不到认领那一步（那是这条功能最核心的路径）。
   */
  const tokenWillArrive = claimState === 'pending' || claimedToken !== ''

  /**
   * 配对通道的密钥簿落盘（免扫码重连，见 `shell/pair-store.ts`）。
   *
   * 在 `start()` 之前建好：主机重启后要在**第一帧 resync 之前**就把会话恢复进密钥簿，
   * 否则 resync 声明的是空列表，中继会把这些通道当成"主机已放弃"删掉，
   * 手机下次发帧就撞 `unknown_session` —— 症状与落盘没生效一模一样。
   */
  const pairStoreFile = resolvePairStoreFile(config, hostId)
  const pairStore = new PairStore({ file: pairStoreFile, hostId, log })
  const restoredAtBoot = pairStoreFile ? pairStore.load() : []
  const problems = validateConfig(config)
  /**
   * 缺 token 那一条 error 在"认领在路上 / 盘上有一枚"时**不是问题**：它下一句就会被
   * 认领结果取代。⚠️ 必须**从数组里摘掉**，不能只跳过一次日志 —— `state()` 会把
   * `problems` 原样写进 `status.json`，留着它就会出现"token 明明认领成功、
   * 快照却写着 error:hostToken"的假警报（与 2026-10-03 那条 `warn:pill` 并存事故同形）。
   */
  if (tokenWillArrive) {
    for (let index = problems.length - 1; index >= 0; index -= 1) {
      const problem = problems[index]
      if (problem && problem.level === 'error' && problem.field === 'hostToken') problems.splice(index, 1)
    }
  }
  for (const problem of problems) {
    log(`config ${problem.level}`, { field: problem.field, message: problem.message })
  }

  if (!config.enabled) {
    status.write({ carrier: 'none', relay: 'idle', reason: 'disabled' })
    return undefined
  }
  /** error 级问题 ⇒ 不启动（面包屑一定留下）。缺 token 那一条已经在上面被摘掉了。 */
  const blocking = problems.filter((problem) => problem.level === 'error')
  if (blocking.length > 0) {
    status.write({
      carrier: 'none',
      relay: 'idle',
      reason: 'invalid-config',
      serverUrl: config.serverUrl,
      hostToken: undefined,
      problems: blocking.map((problem) => `${problem.level}:${problem.field}:${problem.message}`),
    })
    return undefined
  }
  if (claimState === 'pending') {
    // 认领期间也留下面包屑：GUI 宿主里 stdout 没人看，而这段时间屏幕上什么都没有。
    status.write({
      carrier: 'none',
      relay: 'idle',
      reason: 'claiming-token',
      serverUrl: config.serverUrl,
      problems: problems.map((problem) => `${problem.level}:${problem.field}`),
    })
  }

  /**
   * 把认领结果落定：**无论成败都打开启动闸门**。
   *
   * "没认领到"的后果是"这台主机连不上中继"（relay 会拒掉空 token），
   * **不是**"插件起不来" —— 后者会把"手机上看不到这台机器"变成"连设置页都没有"，
   * 而设置页那一栏正是用户自己填 token 的地方（进阶项）。
   */
  const settleClaim = (): void => {
    if (claimState === 'pending') return
    if (pendingPort) start(pendingPort)
    else tryStart()
    startMockIfConfigured()
    if (!runtime) reportNoCarrier()
  }
  if (claimState === 'pending') {
    // ⚠️ 必须带 `hostId`：中继从 2026-10-11 晚起**没有**"未绑定槽位"了，
    // 不带身份一律 400 `host_id_required`（那枚令牌原来对谁都算数，是一把万能钥匙）。
    void claimHostToken({ serverUrl: config.serverUrl, hostId, log }).then((outcome) => {
      if (outcome.ok) {
        claimedToken = outcome.token
        claimedForUrl = config.serverUrl
        claimState = 'ok'
        // 落盘走 `platform/secure-file.ts`（0600 + 原子写），与 status.json / 密钥簿同一条路。
        writeStoredHostToken(
          hostTokenFile,
          { token: outcome.token, serverUrl: config.serverUrl, source: 'claimed', now: clock.now(), hostId },
          log,
        )
        log('host token claimed', { serverUrl: config.serverUrl, tokenLength: outcome.token.length })
      } else {
        claimState = 'failed'
        claimReason = outcome.reason
        claimStatus = outcome.status ?? 0
        // 一条 warn 进快照：否则"手机上看不到这台机器"在 status.json 里只剩下 relay offline。
        problems.push({
          level: 'warn',
          field: 'hostToken',
          message: `没能从中继认领到 host token（${outcome.reason}）：请把中继的 DRC_HOST_TOKEN 写进 ${config.hostTokenEnv || '(hostTokenEnv 为空)'}，或在设置页「进阶」那一栏自己填一枚`,
        })
        log('host token claim failed: this host cannot connect until a token is configured', {
          reason: outcome.reason,
          status: outcome.status ?? 0,
        })
      }
      settleClaim()
    })
  }

  /**
   * ── 自愈：中继说"你这枚令牌不认" ⇒ 带自己的 hostId 重新认领一枚并重连 ──────────
   *
   * ## 为什么非有不可
   *
   * 认领接口是**无认证**的，而且它对**指定的 hostId** 会覆盖槽位（"后面的顶掉前面的"）。
   * 所以任何知道某台机器 hostId 的人，都能领一枚覆盖掉那台的令牌 ——
   * 而那台机器"盘上有 token 就不再认领"，于是**永久连不上**。
   * 这次事故的形态（2026-10-11 一天被顶掉三次）改掉的是"谁都能顶所有人"，
   * 但"定点顶掉某一台"要靠这里自愈来兜。
   *
   * ## 触发面只有一处：中继的 `error{bad_token}`
   *
   * 中继**只在主机鉴权那一处**发这个码（`server.ts` 的 `sendError(peer, 'bad_token')`），
   * 所以它无歧义地等于"你这枚 host token 被拒了"。
   *
   * ## 三条边界
   *
   * ① **只自愈"机器自己领来的"那一枚**（`effectiveTokenState().source === 'claimed'/'none'`）。
   *    env / patch / 设置页写下的令牌是**用户明确写的**：静默换掉会把"配置写错了"
   *    变成"看起来好了、重启后又坏"，而且换来的那枚压根不会被下一次启动读到
   *    （有 `config.hostToken` 时 `readStoredHostToken` 根本不参与）。
   *    那种情况只留一条可查的痕。
   * ② **有额度、有冷却**：最多 `HEAL_MAX_ATTEMPTS` 次，两次之间至少隔 `HEAL_COOLDOWN_MS`，
   *    同一时刻只允许一次请求在路上 —— 否则"中继一直拒"就变成自造 DDoS
   *    （那条接口是**无认证**的，还带 4 秒/IP 的限频）。
   *    ⚠️ 额度数的是**这一轮连续失败**（`healAttempts`），不是一生累计：一次
   *    `hello-ok` 就把它清空（见 `onState` 的 online 分支）。被顶号是**会反复发生**的事
   *    （别人重建机器、令牌表裁剪、中继重部署），用累计额度会把一台反复被顶的机器
   *    在第五次之后**永久放弃**，而那期间并没有新故障。诊断要看的累计数另有一个
   *    `healTotal`（`diagnostics.hostToken.heals`）—— 两个数服务两个读者。
   * ③ **任何一条路径上都不许留下一条挂死的 socket**：中继拒绝时不关连接，而 `hello`
   *    只在 `open` 时发一次 ⇒ "这次不重试"也必须**排一次**重连（`reconnectIn`，
   *    排在冷却窗口结束时），否则那台主机会以"连接中"的样子永远挂着 ——
   *    那正是这次要修的形状。额度用尽则**停手**（不再重连、不再认领）并留一条
   *    problem：那时候"安静地告诉人"比"每秒重试一次"更有用。
   */
  const HEAL_MAX_ATTEMPTS = 5
  const HEAL_COOLDOWN_MS = 60_000
  let healInFlight = false
  /**
   * `healAttempts` = **这一轮连续失败**的次数，只用于额度（`HEAL_MAX_ATTEMPTS`）；
   * `healTotal` = 进程一生成功自愈过几次，只给诊断看。
   *
   * ⚠️ 为什么必须是两个数（2026-10-12 review 补）：额度按"连续失败"算才有意义
   * （一次 `hello-ok` 就说明令牌能用了，之前的失败记录作废，见 `onState` 里那段）；
   * 而诊断必须**只增不减** —— 拿一个会被归零的数当诊断，"这台机器自愈过吗"
   * 就永远查不到，而那正是运维最需要的一格。
   */
  let healAttempts = 0
  let healTotal = 0
  let healBlockedUntil = 0
  let healReason = ''
  let warnedConfiguredToken = false
  let warnedHealExhausted = false

  const healHostToken = (): void => {
    if (healInFlight) return
    const source = effectiveTokenState().source
    if (source !== 'claimed' && source !== 'none') {
      // 配置层写下的令牌：不换，但一定要留痕（否则用户只看到 relay offline）。
      if (!warnedConfiguredToken) {
        warnedConfiguredToken = true
        problems.push({
          level: 'warn',
          field: 'hostToken',
          message: `中继拒绝了当前这枚 host token（来自 ${source}）。它是你配置里写下的，插件**不会**替你换掉 —— 请核对 ${config.hostTokenEnv || 'hostToken'} 或设置页「进阶」那一栏`,
        })
        log('the relay rejected a configured host token; not self-healing by design', { source })
      }
      return
    }
    const now = clock.now()
    /**
     * ⚠️ 冷却窗口里**不打那条无认证的接口**，但必须**把重连排上**（`reconnectIn`）：
     * 中继拒绝 host token 时**不关连接**，而 `hello` 只在 `open` 时发一次 —— 什么都不做
     * 就等于让这条 socket 永远挂着，正是这次要修的形状（"连接中、没反应、也没日志"）。
     * `reconnectIn` 自己会去重，所以每个 `bad_token` 都排一发也不会把窗口作废。
     */
    if (now < healBlockedUntil) {
      relay?.reconnectIn(healBlockedUntil - now, 'waiting out the host-token self-heal cooldown')
      return
    }
    if (healAttempts >= HEAL_MAX_ATTEMPTS) {
      // 额度用尽 ⇒ **停手**（不再重连、不再认领）：继续每秒打一遍中继只会刷满它的日志，
      // 而"安静地告诉人"更有用 —— 快照里那条 problem 就是留给用户的结论。
      if (!warnedHealExhausted) {
        warnedHealExhausted = true
        log('host token self-heal gave up after the attempt budget', { attempts: healAttempts, reason: healReason })
        problems.push({
          level: 'warn',
          field: 'hostToken',
          message: `host token 被中继拒绝了，自愈用满 ${HEAL_MAX_ATTEMPTS} 次还没成功（最近一次：${healReason || '未知'}）⇒ 这台主机现在连不上。查网络与 /api/claim-token，或在设置页「进阶」那一栏自己填一枚，然后重启 Harness`,
        })
      }
      return
    }
    healInFlight = true
    healAttempts += 1
    void claimHostToken({ serverUrl: config.serverUrl, hostId, log }).then((outcome) => {
      healInFlight = false
      healBlockedUntil = clock.now() + HEAL_COOLDOWN_MS
      if (!outcome.ok) {
        healReason = outcome.reason
        log('host token self-heal failed; will retry after the cooldown', {
          reason: outcome.reason,
          attempts: healAttempts,
        })
        relay?.reconnectWithBackoff('host token rejected, self-heal failed')
        return
      }
      claimedToken = outcome.token
      claimedForUrl = config.serverUrl
      claimState = 'ok'
      // 累计自愈次数（诊断用，只增不减；额度那边是 `healAttempts`，由 `online` 归零）
      healTotal += 1
      writeStoredHostToken(
        hostTokenFile,
        { token: outcome.token, serverUrl: config.serverUrl, source: 'claimed', now: clock.now(), hostId },
        log,
      )
      // 之前那条"没认领到"的 warn 已经过时：留着会让快照一直挂着一条假警报
      // （与上面 `tokenWillArrive` 摘 error 那条同一个理由）。
      for (let index = problems.length - 1; index >= 0; index -= 1) {
        if (problems[index]?.field === 'hostToken') problems.splice(index, 1)
      }
      log('host token self-healed: the relay rejected the old one', {
        attempts: healAttempts,
        tokenLength: outcome.token.length,
      })
      // 换令牌 + 立刻重连：`hello` 只在 `open` 时发一次，而中继拒绝时**不关连接**。
      relay?.replaceToken(outcome.token)
    })
  }

  const slots = new PairingSlots(() => clock.now())
  /**
   * 小程序码路线的授权状态机（2026-10-21）。
   * `pskFor` 只从**这张码自己**取 psk（resolveFor 不许退化成"取最新一张"）。
   */
  const pairApproval = createPairApproval({
    pskFor: (token) => slots.resolveFor(token)?.psk ?? null,
    now: () => clock.now(),
  })
  /**
   * 小程序码的取码器（2026-10-21）。**懒建**：它在启动路径上不碰网络，
   * 只有真的要画一张码时才向中继开口。地址每次现读 `config.serverUrl`
   * ——设置页改过中继之后不该再向旧中继要图。
   */
  let mpCode: ReturnType<typeof createMpCodeFetcher> | undefined
  const mpCodeFetcher = (): ReturnType<typeof createMpCodeFetcher> => {
    if (!mpCode) {
      mpCode = createMpCodeFetcher({
        serverUrl: config.serverUrl,
        fetchImpl:
          typeof globalThis.fetch === 'function'
            ? (input, init) => globalThis.fetch(String(input), init as RequestInit | undefined)
            : undefined,
        log,
      })
    }
    return mpCode
  }
  const sleep = new KeepAwake(new SystemSleepBackend(), clock, {
    idleReleaseMs: config.keepAwake.idleReleaseSec * 1000,
    keepDisplay: config.keepAwake.keepDisplay,
  })
  if (config.keepAwake.enabled) sleep.setEnabled(true)

  let kernel: KernelPort | undefined
  let runtime: HostRuntime | undefined
  let relay: RelayClient | undefined
  let startedCarrier = ''
  /**
   * 状态栏那颗 pill 的六条路由（配对的唯一入口）。`undefined` = 还没起 / 起不动。
   * 它**不在主链路上**：没有 `webServer` 时它就是 undefined，配对、中继、命令一行都不受影响
   * ——这正是原来"拆成两个包"所提供的隔离，现在由 `startPill` 的软探测提供。
   */
  let pillRoutes: PillHandle | undefined
  /**
   * `start()` 内部登记的停机动作（现在只有"没有 status.json 时那只 housekeeping 节拍"）。
   *
   * 为什么不让 `start()` 自己管：它是个闭包，拿不到 `stop()`；而停机时漏清一个
   * 定时器 = 插件走了之后还在往一个已经不存在的会话簿上写盘。
   */
  const stopHooks: Array<() => void> = []
  // RelayClient 是唯一知道连接此刻怎么样的一方；状态快照读这两个值。
  let lastRelayState: 'online' | 'connecting' | 'offline' = 'connecting'
  let lastRelayProblem: string | undefined
  let lastRelayGeneration = 0
  /**
   * 限流退避到什么时候（与 `clock.now()` 同一时钟域）。
   *
   * 为什么要有它：见下面 `onPairFail` —— 自动补码撞上限速是一条会自我加速的循环，
   * 而"刚被限速"唯一的证据是 `error{code:'rate_limited'}` 那一帧
   * （配对路径上的 `reason` 已被中继折成 `invalid_or_expired`，认不出来）。
   * 连接重建时清零：配额按连接计，新 socket 是一份新配额。
   */

  const transport: RuntimeTransport = {
    reply(conversationId: string, payload: EvPayload): boolean {
      if (!relay) return false
      if (relay.hasClient(conversationId)) return relay.send(conversationId, payload)
      // 本端成员表可能暂时为空（手机刚重连、peer-joined 与首条命令有竞态；或 peer-left 后手机仍在发）。
      // 指令已经解出来了，回执不能因为本地 clientIds 为空就静默丢掉——手机那条 cmdId 还挂在 20 秒超时上。
      // 会话还在就照发一帧；中继按真实在线的 client 投递，没人收则丢，不改变任何安全边界。
      if (relay.conversationIds().includes(conversationId)) {
        return relay.send(conversationId, payload, { includeNoClient: true })
      }
      return false
    },
    broadcast(payload: EvPayload, opts?: { includeNoClient?: boolean }): number {
      return relay ? relay.broadcast(payload, opts) : 0
    },
    hasClient(conversationId: string): boolean {
      return relay?.hasClient(conversationId) ?? false
    },
    conversationIds(): string[] {
      return relay?.conversationIds() ?? []
    },
    pushSummary(digest: { at: number; running: boolean; steps?: number; pending?: number }): number {
      // 没有中继客户端就没人可登记（本地记账为 0）：摘要是幂等快照，下次推送还会带。
      return relay ? relay.pushSummary(digest) : 0
    },
    /** 中继声明了通知面吗（`notify.v1`，2026-10-27）。没有中继 ⇒ 没有。 */
    supportsNotify(): boolean {
      return relay ? relay.supportsNotify() : false
    },
    /** 发一帧 `notify-approval`（提醒：这条会话有卡在等）。 */
    notifyApproval(conversationId: string, items: NotifyItem[]): boolean {
      return relay ? relay.notifyApproval(conversationId, items) : false
    },
  }

  /**
   * 认领还在路上时暂存的载具端口（见 `start()` 的第一段）。
   * 认领一落地就把它交给 `start()`，与"晚到的服务"走同一条路。
   */
  let pendingPort: KernelPort | undefined

  const start = (port: KernelPort): void => {
    if (runtime) return
    if (claimState === 'pending') {
      /**
       * 认领还没落地：**把端口记下来，先不建中继客户端**。
       *
       * 为什么不能"先用空 token 连上、认领到了再换"：`RelayClient` 的 token 是
       * **构造时读一次**的（`hello` 帧就在连接那一刻发出去），换 token 得重建客户端；
       * 而"空 token 先连一次"会给中继留一条必然失败的鉴权记录，把真正的故障
       * （认领失败）埋在一堆 auth failed 里。
       */
      pendingPort = port
      return
    }
    kernel = port
    startedCarrier = port.carrier
    relay = new RelayClient({
      url: config.serverUrl,
      hostId,
      label: config.hostLabel,
      /**
       * 软件版本（2026-10-23 用户裁决「report version 要开起来、不用做开关」）：
       * **无条件随 hello 发送**，不再看 `DRC_REPORT_VERSION`。中继侧同日改成"有就记"。
       * 零知识边界不动：版本是端点自报的元数据，不是内容；老中继不认识这个可选
       * 字段会把它 strip 掉（加性字段零报错）。
       */
      softwareVersion: PLUGIN_VERSION,
      // 生效值可能来自**认领**（那一枚不在 `config.hostToken` 里，见 `effectiveTokenState`）。
      token: effectiveTokenState().token,
      clock,
      log,
      lookupPairingSlot: (token) => slots.resolveFor(token),
      /**
       * 手机拿着小程序码来认领（带一次性公钥）：算出 6 位数字挂起来。
       *
       * ## 这里**自动放行**（2026-10-21，用户裁决"只保留一边确认"）
       *
       * 原来是"不自动放行"：要人去主机上点一次「数字一致，允许」，
       * 主机才把 psk 加密送回。于是**两边都要点一次**（主机点允许、手机点数字一致），
       * 而手机上那一次**才是**真正的安全动作 —— 它比对的是"主机算出来的那串"
       * 与"手机自己算出来的那串"，**这是发现中继换公钥的唯一手段**。
       *
       * 主机那一次点击**不增加任何安全性**：它只是把"用户已经看过手机上的数字"
       * 这件事说了一遍。真正的比对必须在**持有手机**的那一端做。
       *
       * ⇒ 主机改成自动放行（把 psk 送过去），**确认只留在手机端**。
       *
       * ⚠️ **安全性质没有因此降低**：中继换掉公钥时，两端算出的数字不同 ⇒
       * 手机上的弹窗会显示一个与主机屏幕上的**不一样**的数字 ⇒ 用户点"不一致"即可中止。
       * 主机界面**仍然显示那 6 位数字**（供用户对照，也供排错取证）。
       *
       * ⚠️ 手机端那一次**不许省**：省了它，中继就能换公钥而不被发现。
       */
      onPairRequest: pairFlow.onPairRequest,
      onPairReady: pairFlow.onPairReady,
      onPeerJoined: pairFlow.onPeerJoined,
      onClientLeft: () => {
        void runtime?.pushSessions('client-left')
      },
      /**
       * **手机端解配 ⇒ 主机立刻补一张能再配一次的码**（2026-10-23 用户报：
       * "手机端退出配对，主机端不会自动刷码"，pill 停在「未连接」+ 刷新按钮）。
       *
       * 为什么解配那一刻主机没有码：屏幕那张在配对成功时就被中继 `claim` 烧掉了
       * （`markConsumed` 清了 `展示位`），而自动发码 `pairOnStartSec` 默认 0
       * ⇒ `pairingWindow.tick()` 在 `active === null` 时第一行就早退，谁都不会补。
       * 主机自己那颗「退出配对」（`unpairAll`）早就会补一张 —— 两端语义要对称：
       * **不管解配是从哪一端发起的，主机的屏幕都该回到"能再配一次"的样子。**
       *
       * 中继不在线时不硬发（`publishPairing` 对非 OPEN 的 socket 是静默丢弃，
       * 本地会留下一张中继根本没收到的死码），改成记一笔欠账，`online` 之后补上。
       */
      onClientUnpaired: pairFlow.onClientUnpaired,
      /**
       * **这台手机的密钥面已经可以用来推东西了** —— 两个触发点，同一件事：
       *
       * ① **重连**（2026-10-08 接线）：手机在 `_onHelloOk` 里把上一连接的那份结论清空
       *    （新连接 = 上一代状态作废），必须有人把当前这份重新告诉它，否则重连后手机
       *    手上的限额是空的 —— 附件闸门与页面判断全部落空，并且**两端都不报错**。
       * ② **刚配对完**（2026-10-21 补）：3.2 的 psk 要等用户比对 6 位数字才装进手机，
       *    所以 `peer-joined` 那一刻推过去的一切都被静默丢掉 —— 交付点只能是
       *    "第一帧解得开的东西到了"。`relay.ts` 的 `awaitingKeys` 就是为这个加的，
       *    手机配完对立刻发的 `cmd.list_sessions` 正好触发它。
       *
       * 两个触发点在传输层是同一个判断（"第一帧解得开的密文"），所以这里只有一处接线。
       *
       * ## 刻意不做的三件事
       *
       * - **不 `voidConversation` 别的通道**：那是"只允许一台"的策略，属于
       *   **新配对**。回到自己那条会话不该把别的会话踢掉（中继重启后从盘上恢复出
       *   多条会话时，这一脚会误伤另一台正在用的手机）。
       * - **不 `runtime.start()`**：重连不是启动点。恢复出来的会话在进程启动时就已经
       *   起过内核订阅（`restoreConversations` 那条路），这里再调一次是空操作。
       *   配对那条路在 `onPeerJoined` 里已经调过，且早于本回调。
       * - **不 `pushSessions`**：手机重连后**自己会发** `cmd.list_sessions`
       *   （`_onHelloOk` / `_onPaired`），列表本来就要回来一份。再推一次只是多一帧，
       *   而这一帧在判据里长得像"主机主动推了列表"，会掩盖"那条命令到底发没发出去"。
       *
       * `sendHostInfo` 自带 try/catch 且失败返回 false：这里只留痕，不让它抛进中继的
       * 帧处理循环（那会把这一帧后面所有逻辑一起带走）。
       */
      onClientRejoined: (conversationId) => {
        if (runtime && !runtime.sendHostInfo(conversationId)) {
          log('host info not sent (client rejoined)', { conversationId })
        }
        /**
         * **挂着的审批/提问也要推一遍**（2026-10-10 补，用户报「手机不在线时卡还是会漏」）。
         *
         * ## 这一行原来只存在于「配对」那条路上
         *
         * `replayPending()` 一直只在 `onPeerJoined` 里被调用（配对那一刻），
         * 而**重连不会走 `onPeerJoined`** —— 中继只在配对那一刻通知主机。
         * 于是"手机退后台 / 断网，卡在期间产生，手机回来"这条路上，
         * 主机**从来没主动推过**：它只能等手机自己发 `cmd.get_pending`。
         *
         * 而手机那条拉取只挂在 **chat 页**（`chat.js` 的 `status==='online'` 与 `onShow`）——
         * 停在列表页时**一个字都不拉**。⇒ 卡就漏了。
         *
         * ## 为什么挂在这里是对的
         *
         * 本回调回答的是"**这台手机现在解得开了**"，而那正是"推过去它真能看见"的
         * 唯一前提 —— 三件事（能力面、挂起卡、历史差量）用的是同一个前提。
         * 3.2 之前配对那一刻手机手里**已经有** psk（码里带着），所以 `onPeerJoined`
         * 推得动；3.2 之后没有那条路了，配对也归到这里。
         *
         * ## 顺序
         *
         * 排在 `sendHostInfo` **之后**：手机 `_onHelloOk` 里会把上一连接的那份结论清空，
         * 页面按它决定附件闸门与渲染，所以那一帧必须先到。
         *
         * `replayPending` 自带 `hasClient` 守卫、永不抛（见它的第三条纪律），
         * 所以这里不包第二层 try。
         */
        runtime?.replayPending(conversationId)
      },
      onConversationGone: (conversationId) => {
        log('conversation gone', { conversationId })
        /**
         * 这条会话没了 ⇒ 那串"最近放行过的确认码"也一起没了（2026-10-21 晚）。
         *
         * **解配有两条路，都要清**：
         *  · 主机端点「退出配对」→ `unpairAll()` → 那里也清了；
         *  · **手机端解配** → 中继发 `peer-left{unpaired:true}` → `voidConversation`
         *    → **这里**（原来漏了它 ⇒ 手机解配后主机屏幕上那串数字还挂着 90 秒）。
         *
         * 它不是凭据（真凭据在密文里），但"该消失的东西留着"本身就是一种不一致 ——
         * 界面上的每一样东西都该对应当前状态。
         */
        pairApproval.clear()
      },
      onCommand: (conversationId, cmd: CmdPayload) => void runtime?.handleCommand(cmd, conversationId).catch(() => {}),
      // 形状不对的载荷：**必须有人回一条**，否则手机那头是干等 12 秒的超时
      // 而真正的根因只在主机日志里（见 `runtime.handleInvalidCommand` 的头注）。
      onInvalidCommand: (conversationId, cmdId, payloadType) =>
        runtime?.handleInvalidCommand(conversationId, cmdId, payloadType),
      onState: (info) => {
        lastRelayState = info.relay
        lastRelayProblem = info.problem
        lastRelayGeneration = info.generation
        // 新连接 = 新配额：限流退避不该跨连接生效（旧窗口早就过去了，
        // 而留着它会让"重连之后配对码一直不自动补"看起来像另一个 bug）。
        if (info.relay !== 'online') return
        pairFlow.resetRateLimitAndRetryOwed()
        /**
         * **自愈额度也在这里归零**（2026-10-12 review 补）。
         *
         * ## 为什么必须归零
         *
         * 自愈是"中继回 `bad_token` ⇒ 带自己的 hostId 重新认领"的兜底，而它要应付的
         * 恰恰是**会反复发生**的事件（`drf-api` 那台机器重建一次、令牌表被裁剪一次、
         * 有人重新部署一次中继）。如果额度是"进程级只增不减"，那么一台机器跨天遇到
         * 两次 `bad_token`（间隔远超冷却）就会把 5 次用尽，然后被**永久放弃**：
         * 自愈不再尝试、`problems` 一直挂着"用满 5 次"、主机再也不会自己回来 ——
         * 而这一切距离上一次成功可能已经过去几天，期间没有任何新故障。
         *
         * ⇒ 语义改成"**连续失败**才计数"：一次 `online` 就把窗口清空
         * （`hello-ok` 就是"这枚令牌现在能用"的证明）。这也让
         * `diagnostics.hostToken.heals` 的含义变回"这一轮连续自愈了几次"，
         * 而不是"进程一生自愈过几次"——后者对一个只会变大的数没用。
         *
         * ⚠️ 与 `healBlockedUntil` 的区别：那个是**冷却**，作用在"两次尝试之间"，
         * 由认领结果设置；这里是**额度**，作用在"连续失败的次数"上。两者在
         * 冷却期内不会同时起作用（online 之后也不需要冷却）。
         */
        healAttempts = 0
        healBlockedUntil = 0
        warnedHealExhausted = false
        /**
         * **并且把那几条 hostToken 的 problem 摘掉**（2026-10-12 review 补）。
         *
         * 额度用尽时 push 的那条 warn 说的是"这台主机**现在连不上**"。而走到这里
         * 说明中继**刚刚接受了我们的令牌**（`hello-ok`）⇒ 那句话已经不成立了。
         * 不摘的话会出现这个形状：用户手工换了一枚（或网络恢复）之后一切正常，
         * 而 `status.json` 里永久挂着"连不上"——正是本文件反复处理过的"假警报并存"
         * （见上面 `tokenWillArrive` 那段与 2026-10-03 的 `warn:pill` 事故）。
         *
         * ⚠️ 与自愈成功分支（`healHostToken` 里 `problems.splice` 那处）同一口径：**认领成功**与
         * **握手成功**都是"令牌现在能用"的证明，两条路都该摘。
         */
        for (let index = problems.length - 1; index >= 0; index -= 1) {
          if (problems[index]?.field === 'hostToken') problems.splice(index, 1)
        }
        /**
         * **刚上线就 tick 一次**（2026-10-07 补）。
         *
         * 启动那处的 `pairingWindow.tick()` 注释写着「先 tick 一次，让
         * `pairOnStartSec>0` 的实例一起来就能看到 status.json 里有码」——
         * 而它是**恒为空操作**的：它紧跟在 `relay.connect()` 后面，那一刻
         * `emitState('connecting')` 刚把状态置成 connecting，于是 `tick()` 的
         * 第二行 `if (!this.deps.relayOnline()) return false` 必然早退。
         * 真正兜住的是 3 秒后的 housekeeping，所以症状是"配置了自动发码却要等
         * 3 秒才看到码"，而不是"没有码"。
         *
         * 为什么修在这里而不是删掉那句注释：`online` 只在 `hello-ok` 到达时出现，
         * 而那正是"发码闸门第一次打开"的时刻——那一刻不 tick，就要再等一个
         * 完整周期。（顺带：中继重启后主机重连也是同一个 `online`，
         * 那种情况下 pending-pair 表已空，同一次 tick 正好补上。）
         */
        pairingWindow.tick()
      },
      /**
       * 中继宣告"这张配对码没配上"。
       *
       * `reason` 只有四个取值（`invalid_or_expired` / `already_used` / `host_offline` /
       * `bad_token`），取自小程序那张中文映射表。处理：**清展示位 + 作废这张码 +
       * 立刻补一张**（同一时刻屏幕上必须有一张能用的）。
       *
       * ⚠️ 限速**不在 `reason` 里**：中继的配对限流是连接级配额，落到线上时被折成
       * `invalid_or_expired`（它自己的日志里仍记 `rate_limited`）。原来这里写的
       * `if (reason !== 'rate_limited')` 因此是一个**永远为真**的分支 —— 死代码，
       * 而它读起来像是"限速时我们会克制一下"。真正的信号来自 `onRelayError`：
       * 见到 `rate_limited` 就进入退避窗口，窗口内不自动补码。
       *
       * 为什么这件事要紧：自动补码撞上限速是一条会**自我加速**的循环
       *（被拒 → 补一张 → 再被拒 → 再补），而配对限流的全局配额是 20/s。
       * 于是"刚被限速"最可能的表现是主机自己把配额烧光，手机随后连普通帧都发不出去。
       */
      onPairFail: pairFlow.onPairFail,
      /**
       * 中继的错误帧：主机第一次真的按 `code` 分支。
       *
       * 两个码有反应：`rate_limited`（立刻重试只会更糟，进退避窗口）与
       * `bad_token`（**唯一一处**会发它的地方是主机鉴权守卫 ⇒ 无歧义地等于
       * "这枚 host token 被拒了"，走自愈：重新认领一枚并重连）。
       */
      onRelayError: (code, retryAfterMs) => {
        if (code === 'bad_token') {
          log('the relay rejected our host token; trying to self-heal')
          healHostToken()
          return
        }
        if (code !== 'rate_limited') return
        pairFlow.noteRateLimited(retryAfterMs)
      },
      // 配对通道长存（D3）之后必须自己剪枝：中继那边的空闲 TTL 是 7 天，
      // 不剪就是无界的 PSK 簿 + 每次广播对废弃通道逐个密封。
      // 两条 TTL 分开：新配对的按 24 小时剪，从盘上恢复的按 `restoredIdleTtlSec`
      // （默认 7 天，与中继对齐）—— 理由见 config.ts 与 keys.ts 的 `Conversation.restored`。
      prunePolicy: {
        idleTtlMs: config.conversationIdleTtlSec * 1000,
        restoredIdleTtlMs: config.restoredIdleTtlSec * 1000,
        maxConversations: MAX_CONVERSATIONS,
      },
      // 结构性变化（新配对 / 作废）立刻落盘。只改了 seqHost 与 lastActivityAt 的场合
      // 由 status 的 3 秒 tick 批量落（见下面 `pairStore.markDirty()` 那一段）——
      // 挂在这里等于每广播一次写一次盘。
      onStructuralChange: () => {
        if (!pairStoreFile || !relay) return
        // **先标脏再写**：`save()` 失败（目录只读、磁盘满）时若不复位/不保持脏标记，
        // 新配对的 PSK 就静默不落盘，而且 3 秒 tick 看到 hasPendingChanges=false
        // 再也不会重试 —— 下一次重启用户面对的是"明明配过还要重新扫码"。
        pairStore.markDirty()
        pairStore.save(relay.conversations.snapshot(), clock.now())
      },
      onBookActivity: () => {
        // 只标脏：真正的写盘在 status 的 3 秒 tick 上批量做。
        pairStore.markDirty()
      },
    })
    runtime = new HostRuntime(port, transport, sleep, clock, {
      listingRefreshMs: config.listingRefreshSec * 1000,
      unarchiveOnPrompt: config.unarchiveOnPrompt,
      uploadDir: resolveUploadDir(config),
      maxFileBytes: config.maxFileBytes,
      log: (message, fields) => log(message, fields),
    })
    /**
     * **恢复必须发生在 `connect()` 之前**：`hello-ok` 一到就发 `resync`，
     * 而 resync 声明的列表就是密钥簿当前的内容。晚一步恢复，中继已经按空列表把
     * 这些通道删掉了 —— 表现是"落盘明明有数据，手机还是被要求重新扫码"。
     */
    const restoredIds = relay.restoreConversations(restoredAtBoot)
    if (restoredIds.length > 0) {
      /**
       * 有恢复出来的会话就**立刻启动 runtime**，不等 `onPeerJoined`。
       *
       * 原来 `runtime.start()` 只写在 `onPeerJoined` 里（下面那段），那假设了
       * "每一次有会话可用的时刻都必然伴随一次新配对"。落盘把这个假设打破了：
       * 主机重启后手机是**恢复**而不是重配，它不会发 `pair-begin-client`，
       * 于是 `onPeerJoined` 永远不来 —— 主机不订阅内核事件、不挂交互 sink、
       * 不起刷新节拍，手机却已经连上并显示"在线"。那与配对丢失在用户眼里完全一样，
       * 而且更难查（status.json 里 conversations=1、carrier 也正常）。
       */
      runtime.start()
      log('runtime started from restored conversations', { conversations: restoredIds.length })
    }
    relay.connect()
    // 自动发码走 pairingWindow，而不是启动时发一张就完事：
    // 一张码是一次性的，用完/中继重启/剩余不足安全余量都得换一张（判据见 core/pairing-window.ts）。
    // tick 挂在 status 的 3 秒节拍上（旧实现就是挂在这里）。
    //
    // ⚠️ 这里的 `tick()` 在启动这一轮里**必然空转**，而它原来那句注释说
    // 「先 tick 一次，让 pairOnStartSec>0 的实例一起来就能看到 status.json 里有码」——
    // 那是**一句假话**：上一行 `relay.connect()` 刚 `emitState('connecting')`，
    // 于是 `tick()` 第二行 `if (!this.deps.relayOnline()) return false` 早退。
    // 真正让"一起来就有码"成立的是 `onState` 里 `online` 分支上的那一次 tick
    // （闸门第一次打开的时刻）。这一行保留是为了让首轮状态一致，**不承担**发码。
    pairingWindow.tick()

    /**
     * 周期性 housekeeping：**剪枝 + 补码 + 批量落盘**（v5 R2b 抽出 → `core/housekeeping.ts`）。
     * 三件事的"为什么"在那个模块的文件头；这里只做装配。
     */
    const housekeeping = createHousekeeping({
      clock,
      log,
      tickPairingWindow: () => pairingWindow.tick(),
      pruneConversations: () => relay?.pruneConversations(),
      pruneSlots: () => slots.prune(),
      saveIfDirty: () => {
        // `seqHost` 与 `lastActivityAt` 每次广播都变 ⇒ 只标脏、按节拍批量落；
        // 判据是 `hasPendingChanges`：**没脏就不写**。
        if (pairStoreFile && pairStore.hasPendingChanges && relay) {
          pairStore.save(relay.conversations.snapshot(), clock.now())
        }
      },
      refreshMs: STATUS_REFRESH_MS,
    })
    status.start(() => {
      housekeeping.tick()
      return state()
    })
    // 快照关掉时自己起一节拍；`stop()` 里与 `status.stop()` 一起收。
    housekeeping.startSelfTimer(Boolean(config.statusFile), (stop) => stopHooks.push(stop))
  }

  const state = (): Record<string, unknown> => {
    const snapshot = sleep.snapshot()
    return {
      carrier: startedCarrier || (config.mockBridge ? 'mock' : 'probing'),
      serverUrl: config.serverUrl,
      hostLabel: config.hostLabel,
      // 主机身份。中继日志里认的就是它，所以"手机连不上/丢帧涨"第一件事是看这个值
      // 在两次重启之间有没有变（变了就是身份没稳住，见 shell/host-id.ts）。
      hostId,
      relay: relay ? relayState() : 'idle',
      relayProblem: relayProblem(),
      conversations: relay?.conversationCount ?? 0,
      /**
       * 当前连着的手机台数（去重的 clientId）。
       *
       * 为什么必须与 `conversations` 分开报：「解除配对 → 重新配对」会开一条**新会话**，
       * 而手机还是那一台。所以拿会话数回答"几台手机连着"，用户解完配对看到数字反而变大 ——
       * 那个现象与"我的解配没生效"完全一致，最容易让人把解配按钮当坏的。
       * `pendingPairs` 是另一个东西：那是**还挂着、还没被用掉的配对码**。
       */
      pairedClients: relay?.clientCount ?? 0,
      pendingPairs: slots.size,
      /**
       * 挂着的配对授权（小程序码路线）。null = 没有人在等确认。
       * UI 只读这里：`sas` 是给人比对的 6 位数字，`remainSec` 到 0 就该收起。
       */
      pairApproval: pairApproval.current() ?? null,
      /**
       * **最近放行**的那 6 位数字（2026-10-21 晚：主机自动放行之后）。
       *
       * 放行是"取走即焚"⇒ `pairApproval` 立刻变 null ⇒ 主机界面就再也显示不出
       * 那串数字了。而它是**用户唯一能对照的东西**（手机上弹窗一串、主机屏幕上一串，
       * 两处一致才说明中间没人换公钥）⇒ 放行之后仍要留一会儿给用户对照。
       *
       * 它**不是凭据**（真正的凭据在密文里），所以过期就自动消失。
       */
      lastPairApproval: pairApproval.lastGranted() ?? null,
      /**
       * 密钥簿落盘的排障面。
       *
       * `restored` 是"本次启动从盘上恢复了几条会话"——它与 `conversations` 的差值
       * 就是"落盘没生效"的判据：`conversations > 0 && restored === 0 && pairStore.enabled`
       * 意味着这些会话是本次运行新配出来的（正常），反过来
       * `restored > 0` 而 `conversations === 0` 才是异常。
       *
       * **`lastSavedAt` 与路径都不含 PSK**：这份快照会被外部脚本读，
       * 文件路径本身也不是凭据（里面的内容才是）。
       */
      pairStore: {
        enabled: pairStoreFile !== '',
        file: pairStoreFile || undefined,
        restored: restoredAtBoot.length,
        lastSavedAt: pairStoreFile && pairStore.lastSavedAt > 0 ? isoOrUndefined(pairStore.lastSavedAt) : undefined,
      },
      pairing: issuance.describe(),
      keepAwake: snapshot,
      /**
       * **诊断三件套**（V3-PLAN §7 阶段 F4：自部署 / 传输 / 续传命中率）。
       *
       * 为什么单独一块而不是散进上面的字段：`relay`/`relayProblem`/`conversations`
       * 答的是"此刻是什么样"，这三组答的是"**一直**是这样吗"——而排错里最贵的问题
       * 恰恰是后一种（续传永远不生效但界面正常、链路每 3 秒重连一次但字段一直绿）。
       *
       * **每个字段都有谁读它**（F4 的判据）：`scripts/host-doctor.mjs`
       * （只读白名单 + 非 0 退出码，与 `packages/relay/scripts/relay-doctor.mjs` 同款），
       * 字段清单见 docs/HOST-SIDE.md §5。改了字段不接进 doctor 会被
       * `e2e/status-diagnostics.test.mjs` 判红。
       */
      diagnostics: {
        selfHosting: describeSelfHosting(config.serverUrl),
        transport: relay?.transport ?? null,
        resume: runtime?.resume ?? null,
        /**
         * 挂起卡（审批 / 提问）那条链的读数（2026-10-09）。
         *
         * **为什么必须出到快照**：`waiting`（张数 + 最久等了多久）早就算好了，
         * 但它只进了 pill 面板 —— 而面板恰恰是"用户在手机上根本看不到的那台机器"。
         * 症状是"手机上没有那张卡"，四种根因（手机没问 / 问了但已超时 / 主机没挂 / 手机没渲染）
         * 长得一模一样，这四个数一次分开，别再靠猜。读法见 `runtime.ts` 的 `pendingAsks`。
         */
        pendingAsks: runtime?.pendingAsks ?? null,
        imageFetch: runtime?.imageFetch ?? null,
        /**
         * 「本次会话内始终允许」命中过几次。
         *
         * 单独成一格而不是并进 `pendingAsks`：它回答的是**为什么这次没弹审批**，
         * 而那一格回答的是"此刻有几张卡在等"——两件事，时机不同、读者也不同。
         * 计数归 runtime（`approvalScopeOf` 查表就在那一层），见那里的注释。
         */
        alwaysAllowedHits: runtime?.alwaysAllowedHits ?? 0,
        /**
         * **发帧之前就被判掉**的次数，按理由分开。
         *
         * 这一格是"手机上没有那张卡"最直接的嫌疑：现场 `permission_request` 发不出去，
         * 而其它事件（`tool_event` / `message_delta`）发得出去 —— 差的就是这一格。
         * `noClient`（一台手机都没配过 ⇒ 交还桌面）是正确行为；
         * `offlineHold`（配过、但此刻不在线 ⇒ **挂账等它回来**）是 2026-10-10 补的那一支；
         * `aborted`（平台自己撤回了请求）多半也是正确行为。
         * 混在一起数就分不出该修哪一个。
         */
        interactionDeclines: runtime?.declined ?? null,
        /**
         * 附件限额（2026-10-10 补）。⚠️ 这一格存在的理由是**用户报过两次"发不了图"**：
         * 没有它，doctor 分不清"主机报的是 0（手机拦得对）"还是"报的是 4（那才是
         * 手机/链路的锅）"，只能回去读代码。
         */
        attachmentLimits: runtime?.attachmentLimitsForDiagnostics ?? null,
        /**
         * **host token 是从哪来的 / 认领成功没有**（2026-10-11 加）。
         *
         * 为什么必须出到快照：`state()` 那一格只有 `hostTokenShape`（脱敏形态），
         * 它回答不了"这枚 token 是用户配的、还是机器自己去认领的"；
         * 而认领失败时的症状是**中继侧的 auth failed**（`relay: offline`），
         * 在 GUI 宿主里没有任何地方说得清"原因其实是没认领到"。
         *
         * `claim` 的四个取值：`not-needed`（本来就有 token，没去认领）/ `pending`
         * （请求在路上）/ `ok` / `failed`（`reason` 说清是哪一档：unreachable / http / shape /
         * bad-url / no-fetch / no-host-id）。
         * `heals` 是**进程一生成功自愈过几次**（只增不减：归零会让"自愈发生过"
         * 这件事永远查不到，而它正是运维最需要的一格）；`healFailedInRow` 是
         * **这一轮连续失败**了几次 —— 它同时是额度（满 `HEAL_MAX_ATTEMPTS` 次停手）
         * 的读数，所以会在下一次 `hello-ok` 之后归零。
         * `healReason` 是最近一次自愈失败的原因（空 = 没失败过）。
         * **绝不含 token 本身**，也绝不含它的任何片段。
         */
        hostToken: {
          source: effectiveTokenState().source,
          claim: claimState,
          claimReason: claimState === 'failed' ? claimReason : '',
          claimStatus: claimState === 'failed' ? claimStatus : 0,
          file: hostTokenFile ? path.basename(hostTokenFile) : '',
          heals: healTotal,
          healFailedInRow: healAttempts,
          healReason,
        },
      },
      kernel: kernel?.describe() ?? null,
      // 出站计数：手机上"没收到 X"的第一现场对比点（插件没发 vs 发了但路上丢了）。
      outbound: runtime?.stats ?? null,
      probe,
      // 配对入口（那颗 pill 的六条路由）为什么没起，是"配不了对"唯一的排查入口：
      // 这里直接把软探测的结果带出来。
      pill: pillRoutes?.probe ?? { webServer: 'not-started' },
    // 转生/分身的软探测（2026-11-16）：	ool 是 agent 工具那条链的唯一取证点——
    // 面板能开（走 HTTP 路由）不代表工具注册上了（走 tools 服务）。
    handoff: softProbe.handoff ?? { started: 'no' },
    subagents: softProbe.subagents ?? { started: 'no' },
    groups: softProbe.groups ?? { started: 'no' },
    // 外部 Codex 成员域（2026-12-08，199）：连接起没起来在这一格。
    codex: softProbe.codex ?? { started: 'no' },
    // 联网搜索的软探测（2026-11-20）：tools 挂没挂上、本机有没有 fetch，都在这两格里。
    websearch: softProbe.websearch ?? { started: 'no' },
    // 微信读写（2026-12-08，202）：tools / port / guide 三格，一眼看出「工具没挂上」卡在哪一步。
    wechatide: softProbe.wechatide ?? { started: 'no' },
    // 本机中继（2026-11-24）：service / routes / autostart 三格，一眼看出「点不动」卡在哪一步。
    relayhost: softProbe.relayhost ?? { started: 'no' },
      // token 永远不出现真值；这条有测试锁住。
      hostToken: undefined,
      // ⚠️ 读**生效值**（可能是认领来的那一枚），不是 `config.hostToken` ——
      // 后者只是配置层合成出来的那一份。形状（长度）是排错时"是不是拿错了变量"的唯一线索。
      hostTokenShape: effectiveTokenState().token ? redact(effectiveTokenState().token) : undefined,
      mockBridgeForced: config.mockBridge,
      problems: [
        ...problems.map((problem) => `${problem.level}:${problem.field}`),
        // **每次快照现判，不在 apply 里 push 一次**。`webServer` 可能是 `ctx.inject` 的回调
        // 晚到才拿到的，apply 返回那一刻 `available` 还是 false——留在 apply 里就会写出
        // `routes:"registered"` 与 `problems:["warn:pill"]` 并存的假警报
        // （2026-10-03 真机重启后实测抓到）。为什么没挂上从同一个快照的 `pill` 探针读。
        ...(pillRoutes?.available ? [] : ['warn:pill']),
      ],
      ...(config.pairOnStartSec > 0 ? { pairOnStartWarn: 'status.json 里带着仍然有效的配对码与 PSK' } : {}),
    }
  }

  /**
   * pill 抬头那句"连接状态"与点开那三行（中继 / 状态 / 版本）：中继那一行取值口径与
   * `status.json` 完全一致（同一个 `relayState()`），免得两处说两种话。
   * 这里出去的四个字段都不是凭据——6 位码、PSK、配对 URI 一个都不带。
   *
   * ⚠️ `paired` 读的是 **clientCount（手机台数）而不是 conversationCount（会话数）**，
   * 这不是随手选的：会话按 D3 长存，手机解配也不删（手机回前台要用同一个 convId 回来），
   * 于是解配之后 `conversationCount` **恒为 1**，pill 会一直显示"已配对"——
   * 用户点了手机上的「解除配对」、主机这边毫无变化，正是这个字段顶错了。
   * 主机侧的 `peer-left` 已经把 clientId 从成员表摘掉（`relay.ts`），所以这里读
   * `clientCount` 才是"现在真有手机连着吗"。
   *
   * 为什么 `clientCount` 在配对瞬间不会是 0（那会误报"未配对"）：配对成功的
   * 那一刻成员表确实是空的，手机 clientId 要等它**下一帧**才带上来 ——
   * 所以它只能靠 `onEncrypted` 登记，不能只在 `open()` 记（见 relay.ts）。
   * 好在 mp 侧 `_onPaired` 里立刻发了一帧 `cmd.list_sessions`，
   * 那帧到达时成员表就补齐了，pill 最多差一个轮询周期（3 秒）不会一直空着。
   */
  /** 中继连接状态（与 status.json 同一口径——两处不许说两种话）。 */
  function relayState(): 'online' | 'connecting' | 'offline' {
    return lastRelayState
  }
  function relayProblem(): string | undefined {
    return lastRelayProblem
  }

  function pillStatus(): PillStatus {
    // runtime 还没起来（没有对端时它根本不 start）时按"没有事在等"说，
    // 而不是让那颗 pill 因为读不到字段而退回 `已配对`。
    const waiting = runtime?.waiting ?? { count: 0, oldestSec: 0 }
    return {
      relay: relay ? relayState() : 'idle',
      paired: relay?.clientCount ?? 0,
      // 配对簿里几条会话 = 配对还在不在。为什么必须与 paired 分开：pair-store 之后
      // 配对按 D3 长存、落盘，手机退后台只是 socket 断——只用 clientCount 回答 配没配上，
      // 用户把小程序放进后台的每一分钟，桌面那颗 pill 都会说 未配对，点开还会烧一张
      // 不需要的新码（2026-10-04 用户报的误解）。
      pairings: relay?.conversationCount ?? 0,
      serverUrl: config.serverUrl,
      version: PLUGIN_VERSION,
      waiting: waiting.count,
      waitingOldestSec: waiting.oldestSec,
      /**
       * 小程序码路线的授权（2026-10-21）：有值 = 有人在等你比对 6 位数字。
       * UI 只读这一处，`remainSec` 到 0 自动消失。
       */
      pairApproval: pairApproval.current() ?? null,
      /**
       * **最近放行**的那 6 位数字（2026-10-21 晚：主机自动放行之后）。
       *
       * 放行是"取走即焚"⇒ `pairApproval` 立刻变 null ⇒ 主机界面就再也显示不出
       * 那串数字了。而它是**用户唯一能对照的东西**（手机上弹窗一串、主机屏幕上一串，
       * 两处一致才说明中间没人换公钥）⇒ 放行之后仍要留一会儿给用户对照。
       *
       * 它**不是凭据**（真正的凭据在密文里），所以过期就自动消失。
       *
       * ⚠️ **这一格与 `status.json` 那份必须同时有**（2026-10-21 晚）：
       * UI 轮询走的是 `pillStatus()`（这里），而 `status.json` 是另一份快照 ——
       * 只给 `status.json` 加、忘了这里，那主机屏幕上**照样没有**那串数字
       * （e2e 装置读的是 status.json，所以它会全绿，而真机是坏的）。
       */
      /**
       * **码龄 / 剩余寿命**（2026-10-26）：`null` = 屏幕上现在没有能用的码。
       *
       * 只给 UX 用（"这张码已经 45 秒，还有 135 秒"），**不含 token/psk**
       * —— 与 `status.json` 那份 `pairing`（0600、带凭据）刻意分开：
       * 这里是每 2 秒被宿主 UI 轮询的只读面，白名单多一条就是一次外泄面。
       */
      pairing: issuance.info(),
      lastPairApproval: pairApproval.lastGranted() ?? null,
    }
  }

  /**
   * 退出配对（弹窗右上角那颗按钮走的就是这里）：作废当前所有配对通道，返回条数。
   *
   * 幂等——本来没配上时返回 0，面板把 0 当成功（轮询与点击之间状态可能已经变了，
   * 把这种正常竞态报成失败只会让面板显示一句看不懂的红字）。
   * 与每条通道走 `voidConversation`，中继那边才会收到 `session-leave`、
   * 手机端才会显示"主机已断开，请重新配对"。
   *
   * **作废的同时必须换一张码**（2026-10-05 用户实测：退出配对后屏幕上那张二维码扫了没用，
   * 要等它 TTL 走完才恢复）。原来只作废通道、不管码：`展示位` 还挂着刚走的那部手机
   * 花掉的那一张，而 `pairOnStartSec` 默认 0（自动发码关着）于是没有任何东西去换它 ——
   * 状态栏那张图、`/pairing/new` 发的那张，全都是 `already_used`。
   *
   * 两步都是必须的：把旧码记进花名账（这样即使补发失败也不会再把死码递出去），
   * 再立刻补一张（这样状态栏上不是空白，用户点开就有能扫的）。
   */
  function unpairAll(): number {
    const ids = relay?.conversationIds() ?? []
    for (const id of ids) relay?.voidConversation(id)
    if (issuance.shown()) issuance.spend(issuance.shown()!.token)
    issuance.clearShown()
    /**
     * 连同那条配对申请与"最近放行"的 6 位数字一起清掉（2026-10-21 晚）。
     *
     * 解配的语义是"这条路不要了" ⇒ 屏幕上不该还挂着一串"刚才放行过的确认码"
     * —— 它是过期信息，会让人以为"刚才是这一串"。
     *
     * ⚠️ **这条以前没接上**：`pairApproval.clear()` 一直只被"换码"那条路调用，
     * 而解配走的是这里 ⇒ 解配后那串数字还会挂 90 秒。
     * （"它不是凭据"是真的，但"该消失的东西留着"本身就是不一致。）
     */
    pairApproval.clear()
    issuance.publish()
    return ids.length
  }

  /**
   * "让屏幕上永远有一张能用的码"这条策略（四条 stale 判据 + online 闸门，
   * 逐条动机见 `core/pairing-window.ts` 文件头）。tick 挂在 status 的 3 秒节拍上。
   */
  const pairingWindow = new PairingWindow(
    {
      clock,
      relayOnline: () => lastRelayState === 'online' && relay !== undefined,
      generation: () => lastRelayGeneration,
      publish: (ttlMs) => {
        const created = issuance.publish(ttlMs)
        if (!created) return null
        return { token: created.token, createdAt: clock.now(), expiresAt: created.expiresAt }
      },
      log,
    },
    config.pairOnStartSec,
    // 未自动发码时那张"用户点出来的码"按配置的 pairTtlMs 老化（与发码时请求的 TTL 同源）。
    config.pairTtlMs,
  )

  /**
   * **码的签发/展示/补发/记账**（v5 R1 抽出 → `core/pair-issuance.ts`，行为零变化）。
   *
   * 状态与语义原样搬走：花名账（spentTokens）、展示位、发码、幂等取码、status 快照。
   * 本周三起真机事故（消费后没人补 / 解配后没人补 / 过期直接消失）都住在这个模块里——
   * 现在"谁负责补码"只有一个居所。
   */
  const issuance = createPairIssuance({
    clock,
    log,
    slots,
    pairingWindow,
    pairTtlMs: config.pairTtlMs,
    publishSlot: (slot) => {
      if (!relay) return 'no-relay'
      return relay.publishPairing(slot) ? 'ok' : 'not-open'
    },
  })
  /** 对外接口用的老名字（`createPlugin` 的 handle）：语义 = 发一张新码。 */
  const createPairing = (): ReturnType<typeof issuance.publish> => issuance.publish()

  /**
   * **配对的认领/放行/回滚三档**（v5 R2 抽出 → `core/pair-flow.ts`，行为零变化）：
   * 认领自动放行（确认只留手机端）、消费即补发、只作废真正失败的那张、
   * 限速退避、解配补码欠账。`relay`/`runtime` 由惰性闭包捕获 —— 它们在 `start()` 里才诞生。
   */
  const pairFlow = createPairFlow({
    clock,
    log,
    pairApproval,
    slots,
    pairingWindow,
    issuance,
    sendPairGrant: (granted) => relay?.sendPairGrant?.(granted),
    voidOtherConversations: (keepId, joiningClientId) => {
      /**
       * **只允许一台**，但**同一台手机重配不算换设备**（2026-10-27 线上取证）。
       *
       * 现场：一台主机配过 6 个不同 clientId，每来一台新手机就把上一台踢掉
       * （作废发生在配成后 +16.7s～+101.7s，`clients=1`）。被踢的手机手里还捏着
       * 那张**烧掉的码** ⇒ 重连再认领 ⇒ `already_used` ⇒ 用户被迫反复扫码。
       *
       * ⇒ 判据是**成员表**：旧通道的成员里有刚进来的这台手机 ⇒ **不作废**。
       * ⇒ 查不到成员（空表，进程刚起来）⇒ **照旧作废**（无法证明是同一台，
       *   不因为信息缺失就放宽「只允许一台」）。
       *
       * 决策本身在 `core/void-policy.ts`（纯函数）：判据跑**同一份代码**，
       * 不在这里另抄一遍 —— 抄一遍就会出现「判据绿、产品没修」的假绿（2026-10-27 真踩过）。
       */
      const toVoid = selectConversationsToVoid(
        relay?.conversationIds() ?? [],
        keepId,
        joiningClientId,
        (id) => relay?.clientIdsOf(id) ?? [],
      )
      for (const id of toVoid) relay?.voidConversation(id)
    },
    clientIdsOf: (id) => relay?.clientIdsOf(id) ?? [],
    startRuntime: () => runtime?.start(),
  })

  // ── 载体探测：services > (mock)（v5 R2c 抽出 → `core/carrier-probe.ts`）──
  /**
   * 转生/分身的软探测容器（2026-11-16）。
   *
   * ⚠️ 必须是**提前声明的可变对象**：state() 会被 carrier 探针的定时器调用，
   * 那时 handoffHandle / subagentsHandle 还没赋值——直接读它们会撞 TDZ
   * （Cannot access 'handoffHandle' before initialization，真机测试里表现为整个套件挂住）。
   */
  const softProbe: {
    handoff?: Record<string, string>
    subagents?: Record<string, string>
    groups?: Record<string, string>
    codex?: Record<string, string>
    /** CLI 外部成员（206）：minimax/qoder 的接入探测。 */
    cliAgents?: Record<string, string>
    websearch?: Record<string, string>
    /** 肥鱼写需求（request 域）：tools 探测结果与检索是否挂上。 */
    request?: Record<string, string>
    /** 燃烧模式（burn 域）：路由与提示词段挂没挂上。 */
    burn?: Record<string, string>
    /** 工具面板（toolbox 域）：路由、遮罩、技能影子、提示词与事件探针。 */
    toolbox?: Record<string, string>
    /** 中转工具（relay 域）：路由与启动探针。 */
    relay?: Record<string, string>
    /** 微信开发者工具运行时读写（wechatide 域）：tools 挂没挂上、端口是不是子进程适配器。 */
    wechatide?: Record<string, string>
    /** 关卡场景美术回改（scene-art 域）：tools 挂没挂上、端口与 guide 资产探针。 */
    sceneArt?: Record<string, string>
    relayhost?: Record<string, string>
  } = {}

  const carrier = createCarrierProbe({

    clock,
    log,
    config: { newSessionCwd: config.newSessionCwd, mockBridge: config.mockBridge },
    startKernel: (kernel) => start(kernel as never),
    createServicesKernel: createServicesKernel as never,
    getRuntime: () => runtime,
    applyCount: APPLY_COUNT,
    ctx,
    oneShot,
    writeStatus: (extra) => status.write({ ...state(), carrier: startedCarrier || 'none', probe, ...extra }),
    isClaimPending: () => claimState === 'pending',
    // 识图兜底：带图提示被内核能力闸拒掉时（模型 input 不含 image），换成「【图片识别】」文本。
    // 惰性取：vision 包可能晚加载；缺它只影响"发不出去的图能不能转文本"，不影响别的。
    getVision: () => {
      try {
        return ctx.get?.('dafeiyuVision', true) as Record<string, unknown> | undefined
      } catch {
        return undefined
      }
    },
  })
  const { accept, bindScopedEvents, tryStart, reportNoCarrier, startMockIfConfigured, probe } = carrier
  // 构造尾句（模块注释里那条 TDZ 纪律）：装配完成、`probe` 可读之后才动手。
  tryStart()
  /**
   * ⚠️ 认领还在路上时**这两步都要等**：此刻 `runtime` 必然 undefined，照旧执行的话
   * 会写出 `no-carrier` / `claiming-token` 两条**互相矛盾**的面包屑，而认领落地后
   * `settleClaim()` 会把它们各走一遍。
   */
  if (claimState !== 'pending') {
    startMockIfConfigured()
    if (!runtime) reportNoCarrier()
  }

  // ── 配对入口：状态栏那颗 pill 的七条路由 ────────────────────────────
  //
  // **配对入口就是这几条路由**（`/drc` 命令 2026-10-03 整个删掉了）；
  // `GET|POST /config`（2026-10-11 加）是设置页「进阶」那一栏的读写口。
  // 主链路先成立：这一半起不来时，上面接好的那些一行都不许被回滚。
  //
  // 整段再包一层 try 不是冗余：`startPill` 内部已经层层兜住，但"层层兜住"是设计不是证明。
  // 它一旦抛出，宿主会把我们这条 fiber 标 FAILED 并 dispose 掉那几个 inject 子 fiber——
  // 那就等于用一个界面功能砸了配对链路（真机取证见 `apply()` 里那条纪律）。
  //
  /**
   * 设置页「进阶」那一栏读回来的东西：**每次请求现算**（`status` 那条路由的同一条纪律：
   * 状态是"此刻"的，缓存一份在 apply 里就会写出过期读数）。
   */
  const describeEffectiveConfig = (): EffectivePluginConfig => {
    const token = effectiveTokenState()
    const urlSource: ConfigSource = envUrl ? 'env' : patchUrl ? 'patch' : userOverrides.serverUrl ? 'user' : 'default'
    return {
      serverUrl: config.serverUrl,
      defaultServerUrl: DEFAULT_CONFIG.serverUrl,
      serverUrlSource: urlSource,
      hostTokenSet: token.token !== '',
      hostTokenShape: token.token ? redact(token.token) : '',
      hostTokenSource: token.source,
      userConfigFile,
    }
  }
  /**
   * 落盘设置页那两项。**合并而不是整体替换**：表单只提交它改过的那一项，
   * 而"空串 = 删掉这一项"的语义由 `normalizeUserOverrides` 保证（key 在 = 用户动过它）。
   *
   * ⚠️ 合并由 `persistUserOverrides` **先重读盘上的文件**再做，这里不许拿 `userOverrides`
   * 这份内存快照去拼：同一份 `user-config.json` 现在还有第二个写入方
   * （联网搜索的 GitHub / OpenAlex token，走 `/api/dsh-remote-dafeiyu/websearch/config`）。
   * 用启动快照合并 = 用户保存"自部署地址"时把刚填的 token 悄悄改回旧值，是数据丢失。
   */
  const saveUserOverrides = (input: UserOverrides): { ok: true } | { ok: false; field: string; error: string } => {
    const saved = persistUserOverrides(userConfigFile, input, clock.now(), log)
    if (!saved.ok) {
      return { ok: false, field: 'file', error: saved.error }
    }
    userOverrides = saved.value
    /**
     * 立刻反映到生效值上，让用户保存完就看见新地址。
     *
     * ⚠️ **但连接不会跟着换**：中继地址与 token 是 `RelayClient` 构造时读一次的，
     * 所以路由的回答里带 `restartRequired: true`（不说这一句，用户会以为"保存没生效"）。
     * 重新合成一次而不是手写"回落到默认值"：优先级只有 `readConfig` 那一处说了算。
     */
    const fresh = readConfig(injected, process.env, userOverrides)
    config.serverUrl = fresh.serverUrl
    config.hostToken = fresh.hostToken
    return { ok: true }
  }
  /**
   * ── 会话备份（2026-10-28）────────────────────────────────────────────
   *
   * 与远控**同包但不同生命周期**：远控是主链路，备份是旁路。
   * 所以这里整段包 try——备份起不来（配置坏了 / git 不在 / 磁盘满）时，
   * 表现必须是"少一张卡片"，而不是"插件不加载"。
   *
   * `dshHome` 从 `statusFile` 反推（`~/.dsh/dsh-remote-control/status.json` 的上两级）：
   * 关掉状态快照时它可能是空串，那就退回 `os.homedir()`——不猜别的。
   */
  const dshHome =
    config.statusFile !== ''
      ? path.dirname(path.dirname(config.statusFile))
      : path.join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh')
  let backup: BackupService | undefined
  try {
    backup = new BackupService({ dshHome, log })
    backup.start()
  } catch (error) {
    backup = undefined
    log('备份服务起不来（远控不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }

  /**
   * ── 识图（0.9.0）──────────────────────────────────────────────
   * 与备份同一条纪律：整段 try，起不来只是"识图那张设置卡没数据"。
   * 路由/配置都落在 `storages/dsh-remote-dafeiyu/`，不碰人设存储。
   */
  let subagentsHandle: SubagentsHandle | undefined
  try {
    subagentsHandle = startSubagents(ctx as never, {
      log,
      dshHome: resolveDshHome(process.env),
      /**
       * 延后取 kernel：这条路由可能在 `start(port)` 之前就挂上（webServer 早到），
       * 而 kernel 是服务到位那一刻才有的。回调在**请求时**才读，所以不存在拿到旧值的问题。
       */
      list: async (sessionId, options) => {
        const port = kernel
        const list = port?.listSubagents
        if (!port || !list) throw new Error('主机这一代不支持子代理列表（没有 listSubagents）')
        return list.call(port, sessionId, options)
      },
      debug: () => {
        const port = kernel
        return { catalog: port?.lastCatalogDebug?.(), titles: port?.lastTitleDebug?.() }
      },
      archive: async (sessionId, archived) => {
        const port = kernel
        const archive = port?.archiveSession
        if (!port || !archive) return { ok: false, message: '主机这一代不支持归档' }
        return archive.call(port, sessionId, archived)
      },
    })
  } catch (error) {
    subagentsHandle = undefined
    log('子代理监视器起不来（远控/识图不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }
  softProbe.subagents = subagentsHandle?.probe

  /**
   * 群交接要调拉群服务，而 handoff 比 groups **先** start（本文件里就是下面那一块）。
   *
   * 所以声明提到这里、赋值留在原处：handoff 的 deps 里每个用到它的地方都在**调用时**
   * 才去读。要是建 deps 时就把 groupsHandle 收进闭包，转生时拿到的永远是那一刻的
   * undefined——功能看着接上了，实际一次也不会生效。
   */
  let groupsHandle: GroupsHandle | undefined
  let handoffHandle: HandoffHandle | undefined
  /** 外部 Codex 成员域（2026-12-08，199）：groups 的桥/投递口都在调用时懒读它（同 handoff 教训）。 */
  let codexHandle: CodexHandle | undefined
  /** CLI 外部成员域（2026-12-10，206）：minimax/qoder；与 codex 一样在调用时懒读。 */
  let cliAgentsHandle: CliAgentsHandle | undefined
  /**
   * 三 agent 统一桥（206）：groups 的投递/邀请/叫停/策略都经它按 externalAgentOf 分流。
   * getter 形式：codex/cli 域都在 groups 之后 start，这里必须懒读。
   */
  const externalAgents = createExternalAgentBridge({
    getGroups: () => groupsHandle?.service,
    getCodex: () => codexHandle?.service,
    getCli: () => cliAgentsHandle?.service,
  })
  try {
    handoffHandle = startHandoff(ctx as never, {
      dshHome: resolveDshHome(process.env),
      log,
      /**
       * 投递写作指令。两条路，差别很关键：
       * - 会话**正在跑**：走 `agent.inject`（只进下一步队列，不打断当前回合）；
       * - 会话**空闲/冷**：`inject` 只排队不唤醒，那条指令会一直躺到用户下次发言——
       *   转生就会白等到超时。所以空闲时直接用 `sendPrompt` 开一轮，等于"替用户按下发送"。
       *
       * inject 那条路必须带唯一 id：缺 id 会让 `inbox/spliced` 与 `user/message` 对不上，
       * 把会话历史写坏（2026-11-10 真机事故）。
       */
      inject: async (sessionId, text) => {
        let service: unknown
        try {
          service = ctx.get?.('agents', true)
        } catch {
          service = undefined
        }
        const list = service && typeof (service as { list?: unknown }).list === 'function'
          ? ((service as { list: () => unknown[] }).list() ?? [])
          : []
        const agent = (Array.isArray(list) ? list : []).find(
          (row) => !!row && typeof (row as { id?: unknown }).id === 'string' && (row as { id: string }).id === sessionId,
        ) as { inject?: (input: unknown) => unknown; status?: unknown } | undefined
        if (agent && typeof agent.inject === 'function' && agent.status === 'running') {
          try {
            agent.inject({
              id: (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.()
                ?? `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
              role: 'user',
              content: [{ type: 'text', text }],
              source: { kind: 'user' },
            })
            return { ok: true }
          } catch (error) {
            return { ok: false, message: String((error as Error)?.message ?? error).slice(0, 160) }
          }
        }
        const port = kernel
        const send = port?.sendPrompt
        if (!port || !send) return { ok: false, message: '主机这一代不支持发消息（没有 sendPrompt）' }
        try {
          const sent = await send.call(port, sessionId, text)
          return sent.ok ? { ok: true } : { ok: false, message: sent.message ?? '这个会话现在接不了指令' }
        } catch (error) {
          return { ok: false, message: String((error as Error)?.message ?? error).slice(0, 160) }
        }
      },
      // 三个都延后取 kernel：路由可能比服务先挂上。
      newSession: async (args) => {
        const port = kernel
        const create = port?.newSession
        if (!port || !create) return { ok: false, message: '主机这一代不支持新建会话（没有 newSession）' }
        return create.call(port, args)
      },
      sendPrompt: async (sessionId, text) => {
        const port = kernel
        const send = port?.sendPrompt
        if (!port || !send) return { ok: false, message: '主机这一代不支持发消息（没有 sendPrompt）' }
        return send.call(port, sessionId, text)
      },
      sessionCwd: async (sessionId) => {
        const port = kernel
        const list = port?.listSessions
        if (!port || !list) return undefined
        try {
          const rows = await list.call(port, 200)
          const hit = rows.find((row) => row.summary?.id === sessionId)
          return hit?.summary?.workspace
        } catch {
          return undefined
        }
      },
      /** 前世的名字（转世要叫「<前世名>转世<N>」，拿不到名字就跳过改名，不编一个）。 */
      sessionTitle: async (sessionId) => {
        const port = kernel
        const list = port?.listSessions
        if (!port || !list) return undefined
        try {
          const rows = await list.call(port, 200)
          const title = rows.find((row) => row.summary?.id === sessionId)?.summary?.title
          return typeof title === 'string' && title.trim() !== '' ? title.trim() : undefined
        } catch {
          return undefined
        }
      },
      renameSession: async (sessionId, title) => {
        const port = kernel
        const rename = port?.renameSession
        if (!port || !rename) return { ok: false, message: '主机这一代不支持改会话标题（没有 renameSession）' }
        try {
          const renamed = await rename.call(port, sessionId, title)
          return renamed.ok ? { ok: true } : { ok: false, message: renamed.message ?? '改标题被拒绝' }
        } catch (error) {
          return { ok: false, message: String((error as Error)?.message ?? error).slice(0, 160) }
        }
      },
      /*
       * 群交接（2026-11-20 方案 S1/S4/S5/S6/S7）。
       *
       * 每个方法都在**调用时**读 groupsHandle：建 deps 这会儿 groups 还没 start，
       * 捕获当时的值等于永远拿不到群（见上面那条声明处的注释）。
       */
      groupHandover: {
        locate: (sessionId) => {
          const service = groupsHandle?.service
          if (service === undefined) return undefined
          for (const group of service.list()) {
            // 已解散的群只剩一条记录给用户翻，对成员不可用，不能拿它当交接现场
            if (group.dissolvedAt !== undefined) continue
            const member = group.members.find((row) => row.sessionId === sessionId)
            if (member === undefined) continue
            const isOwner = group.ownerSessionId === sessionId
            const others = group.members.map((row) => row.sessionId).filter((id) => id !== sessionId)
            const role = typeof member.role === 'string' ? member.role.trim() : ''
            return {
              groupId: group.id,
              groupName: group.name,
              isOwner,
              /**
               * 群主发全员、普通成员只发群主：换人这事群里得看见，
               * 但没必要让每个群员都收两遍（S1 + S6）。
               */
              recipients: isOwner ? others : group.ownerSessionId === undefined ? [] : [group.ownerSessionId],
              ...(role === '' ? {} : { role }),
            }
          }
          return undefined
        },
        post: async (groupId, sessionId, text, to) => {
          const service = groupsHandle?.service
          if (service === undefined) return { ok: false, message: '拉群服务没起来' }
          try {
            const posted = await service.post({
              id: groupId,
              from: sessionId,
              text,
              ...(to === undefined ? {} : { targets: to }),
              kind: 'agent',
              // 预告/交接完成是已经写好的整段话，套普通投递头（名单、怎么回）就变味了
              raw: true,
            })
            return posted.ok ? { ok: true } : { ok: false, message: posted.message ?? '群消息没送出去' }
          } catch (error) {
            return { ok: false, message: String((error as Error)?.message ?? error).slice(0, 160) }
          }
        },
        invite: async (groupId, ids) => {
          const service = groupsHandle?.service
          if (service === undefined) return { ok: false, message: '拉群服务没起来' }
          try {
            const invited = await service.invite({ id: groupId, members: ids })
            if (!invited.ok) return { ok: false, message: invited.message ?? '邀请被拒绝' }
            /*
             * invite 在「群满 20 人」时也是 ok:true（只是没加进去），
             * 所以要回头核对成员表——不然 S6 会对着一个根本没进群的人说"由他接手"。
             */
            const members = invited.group?.members ?? []
            const missing = ids.filter((id) => !members.some((row) => row.sessionId === id))
            return missing.length === 0
              ? { ok: true }
              : { ok: false, message: '没进群（群满 ' + MAX_MEMBERS + ' 人或会话不可用）：' + missing.join('、') }
          } catch (error) {
            return { ok: false, message: String((error as Error)?.message ?? error).slice(0, 160) }
          }
        },
        setRole: (groupId, sessionId, role) => {
          const service = groupsHandle?.service
          if (service === undefined) return
          service.setMemberRole({ id: groupId, sessionId, role })
        },
        setOwner: (groupId, sessionId) => {
          const service = groupsHandle?.service
          if (service === undefined) return
          service.setOwner({ id: groupId, sessionId })
        },
        remove: (groupId, sessionId) => {
          const service = groupsHandle?.service
          if (service === undefined) return
          /*
           * 退群要通知剩下的人，是异步的——转生流程不等它，也不该被它判失败。
           * 但失败不能一句都不留：前世没退成 = 群里留着两个同一角色，日志是唯一的痕迹。
           */
          void Promise.resolve()
            .then(() => service.remove({ id: groupId, sessionId }))
            .then((result) => {
              if (result?.ok !== true) log('群交接：前世退群没成', { message: String(result?.message ?? '未知原因').slice(0, 160) })
            })
            .catch((error: unknown) => {
              log('群交接：前世退群抛错', { message: String((error as Error)?.message ?? error).slice(0, 160) })
            })
        },
      },
    })
  } catch (error) {
    handoffHandle = undefined
    log('转生/分身起不来（远控/识图/派活不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }
  softProbe.handoff = handoffHandle?.probe

  /**
   * 肥鱼拉群（2026-11-19）：把一个群里几个**顶层会话**用 sendPrompt 串起来。
   *
   * 内核没有顶层互发的 API，所以这条线只能走插件自己的投递口——和「前世↔来生收件箱」同一套。
   * 投递用 sendPrompt（空闲会话会被唤醒），失败原样回给发起方，不静默。
   */
  /**
   * 群聊纪律的常驻提示段（2026-11-24 方案 A）：挂上之后，群消息尾巴可以从「全文」降级成「一行」。
   *
   * 为什么还要保留尾巴（方案 C 的兜底）：段只在**会话装配**时渲染，老会话没重开就拿不到；
   * 所以我们用正面证据决定尾巴长短——段没挂上就走老路（全文），挂上了才精简。
   * 段正文里写明「仅在收到群消息时适用」，避免污染其它会话的提示词。
   */
  let groupsSectionReady = false
  try {
    const sp = ctx.get?.('systemPrompt', true) as
      | { section?: (definition: { name: string; order: number; text: string }) => unknown }
      | undefined
    if (sp && typeof sp.section === 'function') {
      sp.section({ name: 'dafeiyu:groups', order: 10095, text: GROUPS_SECTION_TEXT })
      groupsSectionReady = true
    }
  } catch (error) {
    log('群聊纪律段没挂上（消息尾巴会继续带全文，功能不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 160),
    })
  }
  try {
    /*
     * 会话标题缓存（2026-12-07，197）：群投递头部「来自 短号（会话名）」与成员名单
     * 靠 titleOf **同步**读这份缓存；缓存由 refreshGroupTitles 异步刷 listSessions 维护
     * （start 时一次 + 每次投递组装正文前一次，见 groups/service.deliverEach）。
     * 刷新失败/空结果保留旧缓存——宁可显示旧名字，也不退化成裸短号。
     */
    const groupTitleCache = new Map<string, string>()
    const fetchGroupSessions = async (): Promise<Array<{ id: string; title?: string; updatedAt?: string }>> => {
      const port = kernel
      const list = port?.listSessions
      if (!port || !list) return []
      try {
        const rows = await list.call(port, 50)
        return rows
          .map((row) => ({
            id: String(row?.summary?.id ?? ''),
            ...(typeof row?.summary?.title === 'string' ? { title: row.summary.title } : {}),
            ...(typeof row?.summary?.updatedAt === 'string' ? { updatedAt: row.summary.updatedAt } : {}),
            // 归档标记（200 拍板⑤）：宿主 summary 的归档口径是 state:'archived'（SessionSummary 无 archived 字段），加人选择器据此过滤
            ...(typeof row?.summary?.state === 'string' ? { state: row.summary.state } : {}),
          }))
          .filter((row) => row.id !== '')
      } catch {
        return []
      }
    }
    const refreshGroupTitles = async (): Promise<void> => {
      const rows = await fetchGroupSessions()
      if (rows.length === 0) return
      const next = new Map<string, string>()
      for (const row of rows) {
        if (typeof row.title === 'string' && row.title.trim() !== '') next.set(row.id, row.title)
      }
      groupTitleCache.clear()
      for (const [id, title] of next) groupTitleCache.set(id, title)
    }
    void refreshGroupTitles().catch(() => {})
    groupsHandle = startGroups(ctx as never, {
      dshHome: resolveDshHome(process.env),
      log,
      packageRoot: packageRoot(),
      sectionReady: () => groupsSectionReady,
      listSessions: fetchGroupSessions,
      titleOf: (id) => groupTitleCache.get(id),
      refreshTitles: refreshGroupTitles,
      /*
       * 外部 Codex 成员（199）：投递口与桥都**调用时**懒读 codexHandle——
       * codex 域在 groups 之后 start，建 deps 这会儿它还没赋值。
       */
      /*
       * 外部成员投递（206）：统一桥按 externalAgentOf 分流——codex 走 app-server 合并桶，
       * minimax/qoder/codebuddy 走 CLI 桶。203 的 mergeWaitMs 与 204 的 retryMax/backoff 原样透传。
       */
      deliverCodex: async (groupId, member, text, options) => externalAgents.deliver(groupId, member, text, options),
      // 204/206：外部成员退群/被移出 → 先清它的待投队列与进程（双保险之二在 deliverEach）
      codexMemberRemoved: (groupId, member) => externalAgents.onMemberRemoved(groupId, member),
      codex: {
        inviteExternal: async (input) => {
          const svc = codexHandle?.service
          if (svc === undefined) return { ok: false, message: 'Codex 接入域没起来，拉不了外部成员。' }
          return svc.inviteExternal(input)
        },
        interrupt: async (groupId, memberId) => {
          const svc = codexHandle?.service
          if (svc === undefined) return { ok: false, message: 'Codex 接入域没起来，叫停不了。' }
          return svc.interrupt(groupId, memberId)
        },
        // 改名（200 拍板① / 206）：codex 两边同步；CLI 成员只改群里的 label（没有外部线程名）
        renameMember: async (input) => {
          const agent = cliAgentsHandle?.service?.agentOfMember(input.groupId, input.memberId)
          if (agent !== undefined && agent !== 'codex') {
            const cli = cliAgentsHandle?.service
            if (cli === undefined) return { ok: false, message: 'CLI 外部成员接入域没起来，改不了外部成员名。' }
            return cli.renameMember(input)
          }
          const svc = codexHandle?.service
          if (svc === undefined) return { ok: false, message: 'Codex 接入域没起来，改不了外部成员名。' }
          return svc.renameMember(input)
        },
        listThreads: async (limit) => {
          const svc = codexHandle?.service
          if (svc === undefined) throw new Error('Codex 接入域没起来。')
          return svc.listThreads(limit)
        },
        listThreadItems: async (threadId, limit) => {
          const svc = codexHandle?.service
          if (svc === undefined) throw new Error('Codex 接入域没起来。')
          return svc.listThreadItems(threadId, limit)
        },
        // 观测档位（201 降噪）：群 meta codexObserve = turn（缺省）/ item（199 全量）
        setCodexObserve: async (input) => {
          const svc = codexHandle?.service
          if (svc === undefined) return { ok: false, message: 'Codex 接入域没起来，切不了观测档位。' }
          return svc.setObserveLevel(input)
        },
        // 防烧闸（203 放宽）：群 meta codexRoundCap（缺省 20）/ codexMergeWaitMs（缺省 30000）
        setCodexGuard: async (input) => {
          const svc = codexHandle?.service
          if (svc === undefined) return { ok: false, message: 'Codex 接入域没起来，改不了防烧闸。' }
          return svc.setGuard(input)
        },
        // 策略（205）：model/effort/sandbox/approvalPolicy/writableRoots，下一 turn 生效 + 审计
        setPolicy: async (input) => {
          const svc = codexHandle?.service
          if (svc === undefined) return { ok: false, message: 'Codex 接入域没起来，改不了策略。' }
          return svc.setPolicy(input)
        },
        // model/list（205）：面板邀请表单下拉 + 面板/工具校验
        listModels: async () => {
          const svc = codexHandle?.service
          if (svc === undefined) throw new Error('Codex 接入域没起来。')
          return svc.listModels()
        },
      },
      // 206：统一 agent 桥（group_agents / group_invite_agent / group_agent_interrupt / group_agent_policy）
      agents: externalAgents,
      /*
       * 投递要能**唤醒**空闲会话（2026-11-19 真机）：只 sendPrompt 时，空闲的 agent 不会开新一轮，
       * 入群通知就一直躺着——表现是"agent 不知道自己进群了，得用户喊一声"。
       * 与转生/收件箱同一套：正在跑 → agent.inject 排队；空闲/冷 → sendPrompt 等于替用户按下发送。
       */
      deliver: async (sessionId, text, images) => {
        /*
         * 先**确保会话能跑**（2026-11-20 真机）：
         * 成员空闲久了会被宿主卸载，这时 sendPrompt 直接失败——
         * 「会话没有活的 agent（agents.get(...) 为空，请先恢复会话）」。
         * 也就是说"唤醒"这一步得先 resume，否则群消息永远送不到离线成员手里。
         */
        const ensure = kernel?.ensureRunnable
        if (ensure) {
          try {
            const ready = await ensure.call(kernel, sessionId)
            if (ready?.ok !== true) return { ok: false, message: ready?.message ?? '会话无法恢复（可能已归档）' }
          } catch (error) {
            return { ok: false, message: String((error as Error)?.message ?? error).slice(0, 160) }
          }
        }
        let service: unknown
        try {
          service = ctx.get?.('agents', true)
        } catch {
          service = undefined
        }
        const list = service && typeof (service as { list?: unknown }).list === 'function'
          ? ((service as { list: () => unknown[] }).list() ?? [])
          : []
        const agent = (Array.isArray(list) ? list : []).find(
          (row) => !!row && typeof (row as { id?: unknown }).id === 'string' && (row as { id: string }).id === sessionId,
        ) as { inject?: (input: unknown) => unknown; status?: unknown } | undefined
        /* 带图时不走 inject（2026-11-25 需求⑥）：图片要走内核 attachment 准入，交给 sendPrompt。 */
const hasImages = Array.isArray(images) && images.length > 0
if (!hasImages && agent && typeof agent.inject === 'function' && agent.status === 'running') {
          try {
            agent.inject({
              id: (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.()
                ?? `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
              role: 'user',
              content: [{ type: 'text', text }],
              source: { kind: 'user' },
            })
            return { ok: true }
          } catch (error) {
            return { ok: false, message: String((error as Error)?.message ?? error).slice(0, 160) }
          }
        }
        const port = kernel
        const send = port?.sendPrompt
        if (!port || !send) return { ok: false, message: '主机这一代不支持发消息（没有 sendPrompt）' }
        try {
          const sent = hasImages
            ? await (
                send as unknown as (
                  this: unknown,
                  id: string,
                  body: string,
                  images: ReadonlyArray<{ data: string; mimeType: string }>,
                ) => Promise<{ ok: boolean; message?: string }>
              ).call(port, sessionId, text, images)
            : await send.call(port, sessionId, text)
          return sent.ok ? { ok: true } : { ok: false, message: sent.message ?? '这个会话现在接不了消息' }
        } catch (error) {
          return { ok: false, message: String((error as Error)?.message ?? error).slice(0, 160) }
        }
      },
    })
  } catch (error) {
    groupsHandle = undefined
    log('拉群起不来（远控/转生/识图不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }
  softProbe.groups = groupsHandle?.probe

  /**
   * 外部 Codex 成员域（2026-12-08，199）：A2 接桌面 app-server（control socket + proxy + WS）。
   * 起不来只影响外部成员工具，远控/群聊/转生一行不受影响（整段 try/catch，skill 模板）。
   */
  try {
    codexHandle = startCodex({
      dshHome: resolveDshHome(process.env),
      log,
      getGroups: () => groupsHandle?.service,
    })
  } catch (error) {
    codexHandle = undefined
    log('Codex 外部成员接入起不来（远控/群聊不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }
  softProbe.codex = codexHandle?.probe

  /**
   * CLI 外部成员域（2026-12-10，206；207 加 codebuddy；216 加 grok）：minimax（mcode）/ qoder（qoder|qoderclicn）/ codebuddy（codebuddy|cbc）/ grok（xAI 官方 @xai-official/grok）。
   *
   * 每回合一个 CLI 进程（stdin 写任务、stdout 末行 JSON 取结果），没有 app-server 互斥概念。
   * 起不来只影响 group_invite_agent 的 CLI 分支与 group_agents，codex/群聊/远控一行不受影响。
   */
  try {
    cliAgentsHandle = startCliAgents({
      dshHome: resolveDshHome(process.env),
      log,
      getGroups: () => groupsHandle?.service,
    })
  } catch (error) {
    cliAgentsHandle = undefined
    log('CLI 外部成员接入起不来（codex/群聊/远控不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }
  softProbe.cliAgents = cliAgentsHandle?.probe

  /**
   * 联网搜索（2026-11-20）：web_search_fy / paper_search / paper_read / repo_search / websearch_guide。
   *
   * 只有一块软探测（tools），起不来就是"模型手上没这几个工具"，远控/识图/拉群一行都不受影响。
   * 探测结果（fetch 有没有、tools 挂上几个）进 softProbe，状态快照里能直接看到。
   */
  let websearchHandle: WebsearchHandle | undefined
  try {
    websearchHandle = startWebsearch(ctx as never, {
      packageRoot: packageRoot(),
      log,
      // 设置页「搜索」栏与「进阶」栏写**同一份** user-config.json：路径只有一个真源，传进去。
      userConfigFile,
      // 网页豆包引擎（web_search_fy 的 engine=doubao）要复用识图插件那份登录 profile。
      dshHome,
    })
  } catch (error) {
    websearchHandle = undefined
    log('联网搜索起不来（远控/其它功能不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }
  softProbe.websearch = websearchHandle?.probe

  /**
   * 肥鱼写需求（2026-12-01，release 189）：draft_requirement / request_guide。
   *
   * 起不来只是"模型手上没这两个工具"，远控/搜索/群/转生一行都不受影响。
   * 检索复用 websearch 域的 web_search_fy（那边没挂上时本域自动降级为"只读核查"）。
   */
  let requestHandle: RequestHandle | undefined
  try {
    requestHandle = startRequest(ctx as never, {
      packageRoot: packageRoot(),
      log,
      cwd: () => process.cwd(),
      // 配置落 storages/dsh-remote-dafeiyu/request-config.json；没有它就只剩工具、没有设置页那栏。
      dshHome,
    })
  } catch (error) {
    requestHandle = undefined
    log('肥鱼写需求起不来（其它功能不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }
  softProbe.request = requestHandle?.probe

  /**
   * 燃烧模式（2026-12-16 并入）：设置页「燃烧吧肥鱼」栏 + 聊天框下方「燃烧模式」开关 + 进度悬浮窗的数据源。
   *
   * 起不来只是入口/注入缺失，远控/搜索/群一行都不受影响（整段 try/catch）。
   * 开关状态文件沿用旧 dsh-closed-loop 路径，已开的会话并包后不掉。
   */
  let burnHandle: BurnHandle | undefined
  try {
    burnHandle = startBurn(ctx as never, { dshHome, log })
  } catch (error) {
    burnHandle = undefined
    log('燃烧模式起不来（其它功能不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }
  softProbe.burn = burnHandle?.probe

  /**
   * 工具面板（2026-12-24）：聊天框下方「工具 · n/6」按钮 + 弹出面板。
   * 起不来只是入口/遮罩缺失，远控、搜索、群、燃烧模式一行都不受影响（整段 try/catch）。
   */
  let toolboxHandle: ToolboxHandle | undefined
  try {
    toolboxHandle = startToolbox(ctx as never, { dshHome, log })
  } catch (error) {
    toolboxHandle = undefined
    log('工具面板起不来（其它功能不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }
  softProbe.toolbox = toolboxHandle?.probe

  /**
   * 中转工具（2026-12-23）：设置页「中转工具」栏 + 悬浮形象菜单开关。
   * 仅当用户打开开关时才改系统 PAC / 启 SSH SOCKS；起不来只是这一栏不可用。
   */
  let relayHandle: RelayHandle | undefined
  try {
    relayHandle = startRelay(ctx as never, { dshHome, log })
  } catch (error) {
    relayHandle = undefined
    log('中转工具起不来（其它功能不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }
  softProbe.relay = relayHandle?.probe

  /**
   * 微信开发者工具运行时读写（2026-12-08，release 202）：wechatide_probe / wechatide_probe_guide。
   *
   * 起不来只是"模型手上没这两个工具"，远控/搜索/群/转生一行都不受影响（整段 try/catch）。
   * **spawn 只在 platform 适配器里**（`createWechatIdePort`）：本域 core 只认 ports 的
   * `WechatIdePort`，换机改走 MCP 通道时只换这一处。
   */
  let wechatIdeHandle: WechatIdeProbeHandle | undefined
  try {
    wechatIdeHandle = startWechatIdeProbe(ctx as never, {
      port: createWechatIdePort(),
      packageRoot: packageRoot(),
      log,
    })
  } catch (error) {
    wechatIdeHandle = undefined
    log('微信开发者工具实时读写起不来（其它功能不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }
  softProbe.wechatide = wechatIdeHandle?.probe

  /**
   * 关卡场景美术回改（T-0184 / scene-art-feedback）：scene_art_workflow /
   * scene_art_capture / scene_art_guide。只读写独立工作目录，默认不启用时不影响其它域；
   * 子进程只在 platform/scene-art.ts 适配器里创建（node workflow.mjs / capture-r5.mjs）。
   */
  let sceneArtHandle: SceneArtHandle | undefined
  try {
    sceneArtHandle = startSceneArt(ctx as never, {
      port: createSceneArtPort({
        scriptsDir: path.join(packageRoot(), 'assets', 'skills', 'scene-art-feedback', 'scripts'),
      }),
      packageRoot: packageRoot(),
      log,
    })
  } catch (error) {
    sceneArtHandle = undefined
    log('关卡场景美术回改工具起不来（其它功能不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }
  softProbe.sceneArt = sceneArtHandle?.probe

  /**
   * 本机中继（2026-11-24）：一键部署 + 随宿主自启。
   *
   * 与别的域同一套纪律：整段包 try，起不来只是少一个能力（手机连不上自建中继），
   * 远控/搜索/群/转生一行都不受影响。**下载与起进程都发生在按钮点击或自启那一刻**，
   * 插件加载本身不联网、不起子进程。
   */
  let relayHostHandle: RelayHostHandle | undefined
  try {
    relayHostHandle = startRelayHost(ctx as never, {
      dshHome,
      log,
      readConfig: () => ({
        ...(typeof config.serverUrl === 'string' && config.serverUrl !== '' ? { serverUrl: config.serverUrl } : {}),
        ...(typeof config.hostToken === 'string' && config.hostToken !== '' ? { hostToken: config.hostToken } : {}),
      }),
      // 写配置走同一个口子（先重读再合并），别拿内存快照去拼——那条注释在 saveUserOverrides 上面。
      writeConfig: (patch) => {
        saveUserOverrides(patch)
      },
    })
  } catch (error) {
    relayHostHandle = undefined
    log('本机中继起不来（远控/其它功能不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }
  softProbe.relayhost = relayHostHandle?.probe

  /**
   * 内置 skill 落成 DSH skill（2026-11-16 从 `startSprite` 里搬出来）。
   *
   * 装的是 `assets/skills/` 下的**全部** skill（现在只剩 `dafeiyu-plugin-dev`）：
   * 序列帧那份指南随 `dsh-dev-kit-dafeiyu` 走了，由那个包自己的安装器负责，本包不再铺它。
   * 版本没变就空操作（判据是内容指纹，改文档不必发版）；失败只留一行日志，不影响任何功能。
   */
  try {
    const skillsInstalled = installPackagedSkills({ dshHome, log })
    if (!skillsInstalled.ok && skillsInstalled.reason !== undefined) {
      log('内置 skill 没铺成（不影响功能）', { reason: skillsInstalled.reason.slice(0, 160) })
    }
  } catch (error) {
    log('内置 skill 铺开抛错（已吞掉）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }

  /**
   * 扩展列表（2026-11-16）：设置页「远程控制」里那半张表。
   *
   * 改的是 **profile 的 package.json**（`dependencies` + `dsh.profile.bundles`），所以它是
   * 整个插件里唯一会写用户 profile 的地方——因此：白名单在 `extensions/registry.ts` 里钉死、
   * 落盘走"备份 + 原子写 + 写后校验 + 失败回滚"、`pnpm install` 只由用户点按钮触发。
   * 起不来就只是"少那张表"，远控/识图/记忆一行都不受影响。
   */
  let extensionsHandle: ExtensionsHandle | undefined
  try {
    extensionsHandle = startExtensions(ctx as never, {
      profileDir: resolveProfileDir(process.env, resolveDshHome(process.env)),
      log,
    })
  } catch (error) {
    extensionsHandle = undefined
    log('扩展列表起不来（远控/其它功能不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }

  // 识图 + 小云雀的软挂载（`startVision` / `startXyq`）2026-11-16 随包走了：
  // 那两条路由与那两个设置页房间现在由 `dsh-vision-dafeiyu` 注册，本体不再探。

  try {
    pillRoutes = startPill(ctx, {
      enabled: config.pill.enabled,
      // 路由要的那几件事：幂等发码、只读看当前码、读连接状态、退出配对、那张静态小程序码。
      ensureFresh: () => issuance.ensureFresh(),
      current: () => issuance.current(),
      status: () => pillStatus(),
      /**
       * 手动放行（`POST /pair/approve`）。
       *
       * ⚠️ 3.2 起主机**自动放行**（见 `onPairRequest` 的注释）：确认只在手机端做。
       * 这条路由**留着**，因为它仍有两处用：
       * ① 自动放行没赶上（socket 不在 OPEN 状态）时，用户可以手动补一次；
       * ② 排错时它是一条"立刻放行"的开关。
       * 没有可放行的申请时返回 false（路由回 409，UI 显示"请重新扫码"）。
       */
      approvePair: (): boolean => pairFlow.grant(),
      unpair: () => unpairAll(),
      /**
       * 向中继要这一枚配对码的**小程序码**（2026-10-21，新码优先）。
       *
       * ⚠️ 地址读的是**此刻生效的** `config.serverUrl`：用户在设置页改过中继之后
       * （虽然要重启才连得上）不该再向旧中继要图。取码器自己带缓存与负缓存，
       * 所以"中继没配小程序"这种常态不会变成每开一次弹窗打一次外网。
       */
      mpCodeFor: async (token: string): Promise<Buffer | null> => {
        const issuer = mpCodeFetcher()
        return issuer ? issuer.codeFor(token) : null
      },
      // 设置页「进阶」那一栏：路由那一层**不碰文件系统**，读写都收在这里。
      config: () => describeEffectiveConfig(),
      saveConfig: (overrides) => saveUserOverrides(overrides),
      // 备份那张卡片的接线（handler 在 `backup/routes.ts`，逻辑在 `backup/service.ts`）。
      // 这里只做转发，**一行都不能少**（`startPill` 那边是逐个字段重建对象的）。
      backup: backup
        ? {
            status: () => backup!.snapshot(),
            config: () => backup!.currentConfig(),
            saveConfig: (patch) => backup!.saveConfig(patch),
            setToken: (token) => backup!.setToken(token),
            runNow: (reason) => backup!.runOnce(reason),
            restore: () => backup!.restore(),
            // 2026-12-15：COS 备份只读展示。真正干活的是计划任务 `dafeiyu-cos-backup`
            // （每天 03:30 跑 `~/.dsh/cos-backup/backup.ps1`）；这里只读它写出的 status.json，
            // 供设置页那张卡做日常巡检，不发起任何备份动作。
            cosStatus: () => readCosStatus(dshHome),
            log,
          }
        : undefined,
      log,
    })
  } catch (error) {
    pillRoutes = undefined
    log('pill start threw（配对链路不受影响）', {
      message: String((error as Error)?.message ?? error).slice(0, 200),
    })
  }
  // **配对入口没了必须说得出为什么**：`/drc` 命令与终端文本码都在 2026-10-03 删掉了，
  // "这台主机配不了对"如果没有一条可查的记录，表现就是静默失败。那条 `warn:pill` 由
  // `state()` 每次快照现判（理由见那里），原因本身落在同一个快照的 `pill` 探针里——
  // 通常就在软探测那一步（宿主没 `webServer`，或者路由名被占）。

  return {
    config,
    state,
    createPairing,
    stop(): void {
      // 复查定时器要先撤：停机之后它们再去写 status.json，写的是已经过期的取证。
      oneShot.cancelAll()
      // pill 那七条路由也要一起收：它是不在主链路上的旁路，所以单独一句。
      pillRoutes?.stop()
      // 识图那三条路由同理。
      try {
        subagentsHandle?.stop()
      } catch {
        /* 停机动作不许拖住停机 */
      }
      try {
        handoffHandle?.stop()
      } catch {
        /* 停机动作不许拖住停机 */
      }
      try {
        groupsHandle?.stop()
      } catch {
        /* 停机动作不许拖住停机 */
      }
      try {
        codexHandle?.stop()
      } catch {
        /* 停机动作不许拖住停机 */
      }
      try {
        cliAgentsHandle?.stop()
      } catch {
        /* 停机动作不许拖住停机 */
      }
      // 联网搜索只剩一个轮询定时器，同样要停（不然它能活过停机继续找 tools）。
      try {
        websearchHandle?.stop()
      } catch {
        /* 停机动作不许拖住停机 */
      }
      try {
        requestHandle?.stop()
      } catch {
        /* 停机动作不许拖住停机 */
      }
      try {
        burnHandle?.stop()
      } catch {
        /* 停机动作不许拖住停机 */
      }
      try {
        toolboxHandle?.stop()
      } catch {
        /* 停机动作不许拖住停机 */
      }
      try {
        relayHandle?.stop()
      } catch {
        /* 停机动作不许拖住停机 */
      }
      // 微信读写只有一个等 tools 的轮询定时器，同样要停（不然它能活过停机继续找 tools）。
      try {
        wechatIdeHandle?.stop()
      } catch {
        /* 停机动作不许拖住停机 */
      }
      try {
        sceneArtHandle?.stop()
      } catch {
        /* 停机动作不许拖住停机 */
      }
      try {
  relayHostHandle?.stop()
      } catch {
        /* 停机动作不许拖住停机 */
      }
      // 序列帧（会起无头 Edge）与小云雀（会起 CLI 子进程）的 stop 2026-11-16 随包走了：
      // 那两个包的句柄由它们自己的 `stop()` 收，本体的停机链路不再碰它们。
      // 扩展列表只是两条路由（没有定时器/子进程），但它注册了路由，同样要注销。
      try {
        extensionsHandle?.stop()
      } catch {
        /* 停机动作不许拖住停机 */
      }
      // 备份的定时器同理：停机之后它再去推仓库，推的是"半个现场"。
      try {
        backup?.stop()
      } catch {
        /* 停机动作不许拖住停机 */
      }
      status.stop()
      for (const hook of stopHooks) {
        try {
          hook()
        } catch {
          /* 停机动作不许拖住停机 */
        }
      }
      // **停机时补一次落盘**：正常关机是唯一能保证"3 秒 tick 之前那几秒的改动也写下去"的时机。
      // 只在有脏数据时写（`save` 内部也会因空文件路径直接返回）。
      if (pairStoreFile && relay && pairStore.hasPendingChanges) {
        pairStore.save(relay.conversations.snapshot(), clock.now())
      }
      runtime?.stop()
      relay?.stop()
      sleep.stop()
    },
  }
}

export { mountPersona, hasSystemPrompt, probeSystemPrompt } from './persona/mount.js'
export {
  PERSONA_SECTION,
  PERSONA_SUFFIX_SECTION,
  BRIDGE_STATUS_PATH as PERSONA_STATUS_PATH,
  BRIDGE_MUTATE_PATH as PERSONA_MUTATE_PATH,
  BRIDGE_PERSONA_PATH,
  BRIDGE_PREVIEW_PATH as PERSONA_PREVIEW_PATH,
} from './persona/host.js'
export { DEFAULT_CONFIG }
export { readConfig, validateConfig } from './shell/config.js'
export type { KernelPort, Clock } from './ports/index.js'
