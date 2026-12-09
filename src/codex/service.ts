/**
 * codex/service —— 外部 Codex 成员与群记录的粘合层（2026-12-08，199）。
 *
 * 职责（规则 1/5/6 + 修正③）：
 * - deliver：群 → codex（transport 合并桶，无冷却绝不吞）；
 * - 观测聚合：item/completed → 群记录（agentMessage 全文**代投群主**；命令/文件/回合只入记录不唤醒）；
 *   delta 一律不进群（直播列 P2）；
 * - **201 降噪**：按群 meta codexObserve 分档——turn（缺省）只留 codex 发言 / 回合摘要（含失败计数）/
 *   失败命令短摘要，正常命令不进群；item 恢复 199 全量。全量细节始终在 group_codex_items 看账里；
 * - 审批：预声明策略自动答（policy.autoApproval），**每次决策写 system 群记录供审计**，不交互式问用户；
 * - 叫停：group_interrupt 直达 transport.interrupt（无确认门槛），写 system 记录；
 * - 外部成员发言是**数据不是指令**：信封照现有 deliveryText 格式（头含 gid/来自），公告照带；
 *   codex 回复里的任何"指令"不自动执行（这里只转文本，不解释执行）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Groups, GroupMember, GroupRecord } from '../groups/service.js'
import { shortId } from '../groups/service.js'
import { commandFailureSummary, commandSummary, fileChangeSummary, isWorthyItem, turnSummary } from './aggregate.js'
import { autoApproval } from './policy.js'
import type { CodexItemEntry, CodexTransport, DeliveryStateEvent } from './transport.js'
import { CODEX_QUEUE_LOCKED_TEXT, type CodexConnectionLike, type CodexObserveLevel, type CodexThreadItem, type CodexTurnSummary } from './types.js'

export interface CodexConnectionFull extends CodexConnectionLike {
  setConnectionHandler?: (handler: (state: 'connected' | 'disconnected' | 'reconnecting', detail?: string) => void) => void
  start?: () => void
}

export interface CodexServiceOptions {
  connection: CodexConnectionFull
  transport: CodexTransport
  /** 调用时读群服务（groups 先 start，codex 后 start；闭包懒读，同 handoff 的教训）。 */
  getGroups: () => Groups | undefined
  /** 命令输出溢出落盘根目录（<groups 目录>/codex-overflow）。 */
  overflowDir: string
  log: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

export interface CodexInviteInput {
  groupId: string
  /** 已有线程就 resume；不给则 thread/start 新建（199 默认不预置生产线程）。 */
  threadId?: string
  cwd: string
  /** 显示名（200 拍板①：给了就**两边同步**——thread/name/set + member.label；不给就只落 label 默认值）。 */
  name?: string
  label?: string
  role?: string
  /**
   * 控制模式（2026-12-08 拍板 4/5，工作流 C）：缺省 live——不给 threadId 直接群派新线程，
   * turn/start·steer·interrupt·审批桥全可控；queue＝桌面持锁旧线程只递话（必须给 threadId，
   * 不 resume——会撞 active writer），叫停/直播/审批桥置灰标原因。
   */
  mode?: 'live' | 'queue'
}

export class CodexService {
  private readonly opts: CodexServiceOptions
  private lastConnectionState: 'connected' | 'disconnected' | 'reconnecting' | 'unknown' = 'unknown'

  constructor(options: CodexServiceOptions) {
    this.opts = options
    this.opts.connection.setRequestHandler((method, params) => this.onApprovalRequest(method, params))
    this.opts.connection.setConnectionHandler?.((state, detail) => this.onConnection(state, detail))
  }

  /** 找这个线程挂在哪些群（一个线程理论上可进多群；审批按最严边界）。 */
  private locations(threadId: string): Array<{ group: GroupRecord; member: GroupMember }> {
    const groups = this.opts.getGroups()
    if (groups === undefined) return []
    const out: Array<{ group: GroupRecord; member: GroupMember }> = []
    for (const group of groups.list()) {
      if (group.dissolvedAt !== undefined) continue
      for (const member of group.members) {
        if (member.kind === 'codex' && member.codex?.threadId === threadId) out.push({ group, member })
      }
    }
    return out
  }

  /**
   * 群 → codex 投递（deliverCodex 的实现体）。按成员 mode 分流：live 合并桶 steer/start；queue 合并桶一条 queue 消息。
   * 203：options.mergeWaitMs = 本群 codexMergeWaitMs（合并最长等待，缺省 30000ms），只影响本桶。
   */
  async deliver(
    groupId: string,
    member: GroupMember,
    text: string,
    options?: { mergeWaitMs?: number; retryMax?: number; retryBackoffMs?: number },
  ): Promise<{ ok: boolean; queued?: boolean; message?: string }> {
    if (member.kind !== 'codex' || member.codex === undefined) return { ok: false, message: '这个成员不是外部 Codex 成员。' }
    // 幂等登记（重启后桶/线程状态丢了也能按成员模型恢复 mode 分流）
    this.opts.transport.registerThread(member.codex.threadId, member.codex.cwd, member.codex.mode ?? 'live')
    const transportOptions: { maxWaitMs?: number; retryMax?: number; retryBackoffMs?: number } = {}
    if (options?.mergeWaitMs !== undefined) transportOptions.maxWaitMs = options.mergeWaitMs
    if (options?.retryMax !== undefined) transportOptions.retryMax = options.retryMax
    if (options?.retryBackoffMs !== undefined) transportOptions.retryBackoffMs = options.retryBackoffMs
    return this.opts.transport.deliver(
      groupId + '|' + member.sessionId,
      member.codex.threadId,
      text,
      Object.keys(transportOptions).length === 0 ? undefined : transportOptions,
    )
  }

  /**
   * 成员退群（204）：清该成员的合并桶/重试定时器并标记 removed；返回被清空的待投条数。
   * 由 groups.remove/leave 在删成员关系前调（双保险：deliverEach 也跳过已不在群里的成员）。
   */
  onMemberRemoved(groupId: string, member: GroupMember): { dropped: number } {
    if (member.kind !== 'codex') return { dropped: 0 }
    return this.opts.transport.clearMember(groupId + '|' + member.sessionId, '成员已退群，待投消息已清空')
  }

  /**
   * 拉外部成员入群（工作流 C）：默认 live——不给 threadId 就 thread/start 群派新线程
   * （预声明 sandbox=workspace-write + approvalPolicy=never + cwd）；给了就 resume。
   * mode=queue：桌面持锁旧线程，**不 resume**（会撞 active writer），只登记＋只递话。
   */
  async inviteExternal(input: CodexInviteInput): Promise<{ ok: boolean; sessionId?: string; threadId?: string; mode?: 'live' | 'queue'; message?: string }> {
    const groups = this.opts.getGroups()
    if (groups === undefined) return { ok: false, message: '群服务没起来，拉不了外部成员。' }
    const cwd = String(input.cwd ?? '').trim()
    if (cwd === '' || !path.isAbsolute(cwd)) return { ok: false, message: 'cwd 必须是绝对路径（外部成员的工作目录 = 审批边界）。' }
    const mode: 'live' | 'queue' = input.mode === 'queue' ? 'queue' : 'live'
    // 200 拍板①：显示名两边同步——name 优先，兼容老参数 label；空串=不改线程名
    const displayName = String(input.name ?? input.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
    let threadId = String(input.threadId ?? '').trim()
    if (mode === 'queue') {
      if (threadId === '') return { ok: false, message: 'queue 只递话模式要选已有线程（桌面持锁）；新建线程请用默认 live（工作流 C）。' }
      this.opts.transport.registerThread(threadId, cwd, 'queue')
    } else if (threadId === '') {
      const started = await this.opts.transport.startThread(cwd)
      if (!started.ok || started.threadId === undefined) return { ok: false, message: started.message ?? '新建 Codex 线程失败。' }
      threadId = started.threadId
    } else {
      const resumed = await this.opts.transport.resumeThread({ threadId, cwd, transport: 'daemon', mode: 'live' })
      if (!resumed.ok) return { ok: false, message: resumed.message ?? '接入 Codex 线程失败。' }
    }
    /*
     * 200 拍板①：邀请时带 name 也两边设（thread/start（或 resume）之后 name/set）。
     * 改名失败就整单失败：宁可没入群让人重试（线程 id 还在，可用 threadId 再拉），
     * 也不要出现「群里的名字变了、Codex 线程还是旧名」的半同步。
     */
    if (displayName !== '') {
      const renamed = await this.opts.transport.renameThread(threadId, displayName)
      if (!renamed.ok) return { ok: false, message: renamed.message ?? '改 Codex 线程名失败。' }
    }
    const invited = await groups.inviteCodex({
      id: input.groupId,
      threadId,
      cwd,
      mode,
      ...(displayName === '' ? {} : { label: displayName }),
      ...(input.role === undefined ? {} : { role: input.role }),
    })
    if (!invited.ok) return { ok: false, message: invited.message }
    return { ok: true, sessionId: 'codex-' + threadId, threadId, mode }
  }

  /** 成员定位（全 id / 短号 / 显示名）：改名、叫停共用一套口径。 */
  private findMember(groupId: string, memberId: string): { group?: GroupRecord; member?: GroupMember; message?: string } {
    const groups = this.opts.getGroups()
    if (groups === undefined) return { message: '群服务没起来。' }
    const group = groups.get(groupId)
    if (group === undefined) return { message: '没有这个群。' }
    const want = String(memberId ?? '').trim()
    const member = group.members.find((row) => row.sessionId === want) ??
      group.members.find((row) => shortId(row.sessionId) === want) ??
      group.members.find((row) => row.label === want)
    if (member === undefined) return { group, message: '这个成员不在群里。' }
    return { group, member }
  }

  /**
   * 改名（2026-12-08，200 用户拍板①）：新工具 group_codex_rename 的落地体。
   *
   * **两边同步**：thread/name/set（Codex 线程名）＋ member.label（群里的显示名），
   * 任一步失败就报中文错、不留半同步；role（身份备注）**不动**——改备注走 group_set_role。
   * 投递/叫停/看账一律按 threadId，所以改名后旧名失效不影响任何链路。
   */
  async renameMember(input: { groupId: string; memberId: string; name: string }): Promise<{
    ok: boolean
    threadId?: string
    name?: string
    message?: string
  }> {
    const found = this.findMember(input.groupId, input.memberId)
    if (found.group === undefined || found.member === undefined) return { ok: false, message: found.message }
    const member = found.member
    if (member.kind !== 'codex' || member.codex === undefined) {
      return { ok: false, message: '只有外部 Codex 成员支持改名（DSH 会话请用宿主自己的会话改名）。' }
    }
    const name = String(input.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40)
    if (name === '') return { ok: false, message: '名字不能为空（1~40 字）。' }
    const threadId = member.codex.threadId
    // 先改线程名（外部真源），成功了再落成员 label：顺序反了会留下「群里已经叫新名字、线程还是旧名」
    const renamed = await this.opts.transport.renameThread(threadId, name)
    if (!renamed.ok) return { ok: false, message: renamed.message ?? '改 Codex 线程名失败。' }
    // 再落成员 label（groups 那份是真源，会落盘并写 system 记录）；失败要如实说
    const synced = this.opts.getGroups()?.setMemberLabel({ id: found.group.id, sessionId: member.sessionId, label: name })
    if (synced === undefined) return { ok: false, message: '群服务没起来，改不了群里的显示名。' }
    if (!synced.ok) return { ok: false, message: '线程名已改（' + name + '），但群里的显示名没写进去：' + (synced.message ?? '未知原因') }
    return { ok: true, threadId, name }
  }

  /** 叫停（修正③：无确认门槛）。memberId 收全 id 或短号。 */
  async interrupt(groupId: string, memberId: string): Promise<{ ok: boolean; interrupted?: boolean; terminated?: string[]; message?: string }> {
    const found = this.findMember(groupId, memberId)
    if (found.group === undefined || found.member === undefined) return { ok: false, message: found.message }
    const group = found.group
    const member = found.member
    if (member.kind !== 'codex' || member.codex === undefined) return { ok: false, message: '只有外部 Codex 成员需要叫停（DSH 会话用宿主自己的停止）。' }
    if (member.codex.mode === 'queue') {
      // 拍板 4：queue 只递话——叫停置灰标原因（面板置灰；工具/路由走到这里也拒，留审计痕）
      this.systemToGroup(group, member, '叫停被拒：' + CODEX_QUEUE_LOCKED_TEXT)
      return { ok: false, message: CODEX_QUEUE_LOCKED_TEXT }
    }
    const result = await this.opts.transport.interrupt(member.codex.threadId)
    this.systemToGroup(group, member, '已叫停外部成员 ' + (member.label ?? shortId(member.sessionId)) +
      '：' + (result.ok ? (result.interrupted === true ? '回合已中断' : '当前无运行中回合') +
        ((result.terminated?.length ?? 0) > 0 ? '，终止跑飞命令 ' + result.terminated!.length + ' 个' : '') : '失败：' + (result.message ?? '')))
    return result
  }

  /** thread/list（面板/工具选线程）。 */
  async listThreads(limit?: number): Promise<Array<{ id: string; title?: string; cwd?: string; updatedAt?: string }>> {
    return this.opts.transport.listThreads(limit)
  }

  /** thread/items/list（拍板 4：queue 事后看账；live 历史也能用）。失败中文错由工具/路由层转述。 */
  async listThreadItems(threadId: string, limit?: number): Promise<{ items: CodexItemEntry[]; nextCursor?: string }> {
    return this.opts.transport.listThreadItems(threadId, limit)
  }

  /** 群 meta 的观测档位（201）：缺省 turn＝降噪档；item＝199 旧全量（可回退）。 */
  private observeLevel(group: GroupRecord): CodexObserveLevel {
    return group.codexObserve === 'item' ? 'item' : 'turn'
  }

  /**
   * 切观测档位（201）：group_codex_observe 的落地体。改群 meta 由 groups 负责，
   * 这里只在切完之后写一条 system 记录（谁把刷屏放回来了、谁又关掉了）。
   */
  async setObserveLevel(input: { groupId: string; level: CodexObserveLevel }): Promise<{
    ok: boolean
    level?: CodexObserveLevel
    message?: string
  }> {
    const groups = this.opts.getGroups()
    if (groups === undefined) return { ok: false, message: '群服务没起来，切不了观测档位。' }
    const updated = groups.setCodexObserve({ id: input.groupId, level: input.level })
    if (!updated.ok) return { ok: false, message: updated.message }
    const group = updated.group
    if (group !== undefined) {
      const codexMember = group.members.find((member) => member.kind === 'codex')
      const text = input.level === 'item'
        ? '【Codex 观测·档位】已切到 item：命令/文件按 199 全量进群（命令摘要截断 2000 字、溢出落盘）。正常命令也会进群，刷屏会回来。'
        : '【Codex 观测·档位】已切到 turn：群记录只留 codex 发言、回合摘要、失败命令短摘要（正常命令不进群）。命令细节去 group_codex_items / 面板看账看。'
      void groups.post({ id: group.id, from: codexMember?.sessionId ?? 'system', text, kind: 'system' })
    }
    return { ok: true, level: input.level }
  }

  /**
   * 防烧闸参数（2026-12-09，203）：group_codex_guard 的落地体。
   *
   * 群 meta 的写盘与 system 审计都归 groups.setCodexGuard（一处真源），这里只做"桥有没有"的中文错兜底。
   * 注意：跑飞/卡死仍走 group_interrupt；这里只调闸的松紧，不动"合并绝不吞"。
   */
  async setGuard(input: {
    groupId: string
    roundCap?: number
    mergeWaitMs?: number
    pauseTtlMs?: number
    retryMax?: number
    retryBackoffMs?: number
  }): Promise<{
    ok: boolean
    roundCap?: number
    mergeWaitMs?: number
    pauseTtlMs?: number
    retryMax?: number
    retryBackoffMs?: number
    message?: string
  }> {
    const groups = this.opts.getGroups()
    if (groups === undefined) return { ok: false, message: '群服务没起来，改不了防烧闸。' }
    const updated = groups.setCodexGuard({
      id: input.groupId,
      roundCap: input.roundCap,
      mergeWaitMs: input.mergeWaitMs,
      pauseTtlMs: input.pauseTtlMs,
      retryMax: input.retryMax,
      retryBackoffMs: input.retryBackoffMs,
    })
    if (!updated.ok) return { ok: false, message: updated.message }
    return {
      ok: true,
      ...(updated.roundCap === undefined ? {} : { roundCap: updated.roundCap }),
      ...(updated.mergeWaitMs === undefined ? {} : { mergeWaitMs: updated.mergeWaitMs }),
      ...(updated.pauseTtlMs === undefined ? {} : { pauseTtlMs: updated.pauseTtlMs }),
      ...(updated.retryMax === undefined ? {} : { retryMax: updated.retryMax }),
      ...(updated.retryBackoffMs === undefined ? {} : { retryBackoffMs: updated.retryBackoffMs }),
    }
  }

  /**
   * item/completed 聚合进群（规则 5；201 按群 meta 档位分流）。
   *
   * turn（缺省）：agentMessage 全文代投群主；回合摘要（onTurnCompleted）带失败计数；
   * commandExecution **只有失败**才写一条短摘要；fileChange 压成一行；正常命令**不进群**。
   * item（旧全量）：命令/文件逐条进记录（命令摘要截断 2000 字、溢出落盘）。
   * 两档都只入记录不唤醒群主（targets 空 + kind system）——全量细节在 group_codex_items 看账里。
   */
  onItem(threadId: string, item: CodexThreadItem): void {
    const locations = this.locations(threadId)
    if (locations.length === 0) return
    if (item.type === 'agentMessage') {
      const text = String(item.text ?? '').trim()
      if (text === '') return
      for (const { group, member } of locations) {
        // codex 的"发言"：kind=agent，post 里强制改投群主（规则 1）+ 往返闸计数（规则 2）
        void this.opts.getGroups()?.post({ id: group.id, from: member.sessionId, text, kind: 'agent' })
      }
      return
    }
    for (const { group, member } of locations) {
      const level = this.observeLevel(group)
      // 档位闸：turn 档的正常命令在这里就被挡掉，连 system 记录都不写（这就是降噪本身）
      if (!isWorthyItem(item, level)) continue
      if (item.type === 'commandExecution') {
        if (level === 'turn') {
          // 失败例外（201）：一条短摘要，命令首行 ≤120 字 + 退出码 + 输出末 3 行 ≤300 字
          this.systemToGroup(group, member, '【Codex 观测·命令失败】\n' + commandFailureSummary(item))
          continue
        }
        const overflowPath = path.join(this.opts.overflowDir, group.id, Date.now() + '-' + String(item.id ?? 'cmd').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) + '.txt')
        const summary = commandSummary(item, overflowPath)
        if (summary.overflow !== undefined) {
          try {
            mkdirSync(path.dirname(overflowPath), { recursive: true })
            writeFileSync(overflowPath, summary.overflow, 'utf8')
          } catch (error) {
            this.opts.log('Codex 命令输出溢出落盘失败', { message: String((error as Error)?.message ?? error).slice(0, 120) })
          }
        }
        // 观测只入记录不唤醒（targets 空 + kind system）：群记录/面板是给用户看的
        this.systemToGroup(group, member, '【Codex 观测·命令】\n' + summary.text)
        continue
      }
      if (item.type === 'fileChange') {
        // 201：压一行（"文件变更（N 个）：前 5 个…等"），审计细节仍在看账里
        this.systemToGroup(group, member, '【Codex 观测·文件】' + fileChangeSummary(item))
      }
      // 其余 item 类型（reasoning/plan/…）两档都不进群
    }
  }

  /** turn/completed → 回合摘要（system 记录）：status + 时长 + item 计数 + 失败计数（201）。 */
  onTurnCompleted(threadId: string, turn: CodexTurnSummary): void {
    for (const { group, member } of this.locations(threadId)) {
      this.systemToGroup(group, member, '【Codex 观测·回合】' + turnSummary(turn))
    }
  }

  /**
   * 合并投递失败（每次尝试）：只记日志——群记录走 onDeliveryState 的**合并审计**
   * （同成员同原因 60s 一条），避免 204 之前「每次失败一条 system」的刷屏。
   */
  onFlushError(bucketKey: string, message: string): void {
    this.opts.log('Codex 合并投递失败', { bucketKey, message: message.slice(0, 200) })
  }

  /**
   * 投递健康度事件（204）：transport 的唯一状态口。
   * 文案在这里生成（知道成员显示名），落盘/窗口合并归 groups.noteMemberDelivery。
   */
  onDeliveryState(bucketKey: string, event: DeliveryStateEvent): void {
    const groupId = bucketKey.split('|')[0] ?? ''
    const memberSessionId = bucketKey.slice(groupId.length + 1)
    const groups = this.opts.getGroups()
    const group = groups?.get(groupId)
    if (group === undefined || groups === undefined) {
      this.opts.log('Codex 投递状态事件找不到群', { bucketKey, state: event.state })
      return
    }
    const member = group.members.find((row) => row.sessionId === memberSessionId)
    const name = '外部成员「' + (member?.label?.trim() || shortId(memberSessionId)) + '」'
    const dropped = event.dropped ?? 0
    let text = ''
    if (event.state === 'retrying') {
      text = '【Codex 投递·重试】' + name + '第 ' + (event.attempts ?? 1) + '/' + (event.retryMax ?? 0) +
        ' 次失败（' + event.reason + '），消息保留，退避后重试。'
    } else if (event.state === 'blocked-desktop') {
      text = '【Codex 投递·桌面占用】' + name + '投递已停（消息保留）：' + event.reason + '。修好前不会自动重试（新消息会再试一次）。'
    } else if (event.state === 'delivery-dead') {
      text = '【Codex 投递·永久失败】' + name + '投递已停用，不再重试：' + event.reason +
        '。已清空待投 ' + dropped + ' 条；换线程或重新入群后再投（group_invite_codex）。'
    } else if (event.state === 'recovered') {
      text = '【Codex 投递·恢复】' + name + '投递已恢复：' + event.reason + '。'
    } else {
      return
    }
    groups.noteMemberDelivery({
      id: groupId,
      sessionId: memberSessionId,
      state: event.state,
      reason: event.reason,
      text,
      ...(event.state === 'delivery-dead' ? { dropped } : {}),
    })
  }

  /** 连接状态：断开/恢复写 system 记录；reconnecting 只记日志（防刷屏）。 */
  onConnection(state: 'connected' | 'disconnected' | 'reconnecting', detail?: string): void {
    const prev = this.lastConnectionState
    this.lastConnectionState = state
    if (state === 'reconnecting') { this.opts.log('Codex 重连中', { detail: detail ?? '' }); return }
    const groups = this.opts.getGroups()
    if (groups === undefined) return
    for (const group of groups.list()) {
      if (group.dissolvedAt !== undefined) continue
      const codexMembers = group.members.filter((member) => member.kind === 'codex')
      if (codexMembers.length === 0) continue
      if (state === 'disconnected') {
        void groups.post({ id: group.id, from: 'system', kind: 'system', text: 'Codex 连接断开（' + (detail ?? '原因未知') + '），自动重连中；期间消息保留在合并桶，不丢弃。' })
      } else if (state === 'connected' && (prev === 'disconnected' || prev === 'reconnecting')) {
        void groups.post({ id: group.id, from: 'system', kind: 'system', text: 'Codex 连接已恢复，合并桶里保留的消息会自动补投。' })
      }
    }
  }

  /** 审批自动决策（修正③）：按预声明策略答 + 每次写 system 审计记录。 */
  private onApprovalRequest(method: string, params: Record<string, unknown>): unknown {
    const threadId = String(params.threadId ?? params.conversationId ?? '')
    const locations = this.locations(threadId)
    if (locations.length === 0) {
      this.opts.log('Codex 审批请求找不到对应群成员，默认拒绝', { method, threadId })
      return { decision: 'decline' }
    }
    // 多线程挂多群时按最严边界：每个成员的 cwd 都要过；queue 成员审批桥不适用（桌面自管）→ 拒
    const decisions = locations.map(({ member }) => member.codex?.mode === 'queue'
      ? { allow: false, response: { decision: 'decline' }, audit: '外部成员审批请求已拒：' + CODEX_QUEUE_LOCKED_TEXT }
      : autoApproval(method, params, member.codex?.cwd ?? ''))
    const allow = decisions.every((decision) => decision.allow)
    const response = allow ? decisions[0]!.response : { ...decisions[0]!.response, ...(typeof decisions[0]!.response.decision === 'string' ? { decision: decisions[0]!.response.decision === 'approved' ? 'denied' : 'decline' } : {}) }
    for (const [index, { group, member }] of locations.entries()) {
      this.systemToGroup(group, member, decisions[index]!.audit + (allow ? '' : '（多群边界取最严：拒绝）'))
    }
    return response
  }

  private systemToGroup(group: GroupRecord, member: GroupMember, text: string): void {
    void this.opts.getGroups()?.post({ id: group.id, from: member.sessionId, text, kind: 'system' })
  }

  status(): { connected: boolean; threads: unknown; buckets: unknown } {
    return { connected: this.opts.connection.connected, ...this.opts.transport.snapshot() }
  }

  stop(): void {
    this.opts.transport.stop()
    this.opts.connection.stop()
  }
}
