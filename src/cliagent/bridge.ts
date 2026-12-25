/**
 * cliagent/bridge —— 三 agent 的统一分诊口（2026-12-10，206）。
 *
 * groups 只认 AgentBridge（routes/tools/投递都经它）；这里按 externalAgentOf(member) 分流：
 * codex → CodexService（app-server，行为一字不变）；minimax/qoder → CliAgentsService。
 *
 * 依赖全部是 getter：codex/cli 域都在 groups 之后 start，建桥时它们还没赋值
 * （同 handoff/groups 的懒读教训）。
 */
import {
  externalAgentOf,
  shortId,
  type AgentInfo,
  type GroupMember,
  type GroupRecord,
  type Groups,
} from '../groups/service.js'
import type { AgentBridge } from '../groups/tools.js'
import type { CliAgentsService } from './service.js'

export interface CodexAgentSource {
  agentInfo(): AgentInfo
  deliver(
    groupId: string,
    member: GroupMember,
    text: string,
    options?: { mergeWaitMs?: number; retryMax?: number; retryBackoffMs?: number },
  ): Promise<{ ok: boolean; queued?: boolean; message?: string }>
  onMemberRemoved(groupId: string, member: GroupMember): { dropped?: number } | void
  inviteExternal(input: {
    groupId: string
    threadId?: string
    cwd: string
    name?: string
    label?: string
    role?: string
    mode?: 'live' | 'queue'
    model?: string
    effort?: string
    sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access'
    approvalPolicy?: 'untrusted' | 'on-request' | 'never'
    writableRoots?: string[]
  }): Promise<{
    ok: boolean
    sessionId?: string
    threadId?: string
    mode?: 'live' | 'queue'
    policy?: { model: string; effort: string; sandbox: string; approvalPolicy: string; writableRoots: string[] }
    message?: string
  }>
  interrupt(groupId: string, memberId: string): Promise<{ ok: boolean; interrupted?: boolean; terminated?: string[]; message?: string }>
  setPolicy(input: {
    groupId: string
    memberId: string
    model?: string
    effort?: string
    sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access'
    approvalPolicy?: 'untrusted' | 'on-request' | 'never'
    writableRoots?: string[]
  }): Promise<{ ok: boolean; threadId?: string; policy?: { model: string; effort: string; sandbox: string; approvalPolicy: string; writableRoots: string[] }; message?: string }>
}

export interface ExternalAgentBridge extends AgentBridge {
  /** 外部成员投递（codex/s CLI 统一入口；groups 的 deliverCodex 钩子指向它）。 */
  deliver(
    groupId: string,
    member: GroupMember,
    text: string,
    options?: { mergeWaitMs?: number; retryMax?: number; retryBackoffMs?: number },
  ): Promise<{ ok: boolean; queued?: boolean; message?: string }>
  /** 成员退群/被移出：清该成员的待投队列。 */
  onMemberRemoved(groupId: string, member: GroupMember): { dropped: number }
}

export interface ExternalAgentBridgeInput {
  getGroups: () => Groups | undefined
  getCodex: () => CodexAgentSource | undefined
  getCli: () => CliAgentsService | undefined
}

function locate(groups: Groups | undefined, groupId: string, memberId: string): { group: GroupRecord; member: GroupMember } | undefined {
  const group = groups?.get(groupId)
  if (group === undefined) return undefined
  const want = String(memberId ?? '').trim()
  const member =
    group.members.find((row) => row.sessionId === want) ??
    group.members.find((row) => shortId(row.sessionId) === want) ??
    group.members.find((row) => row.label === want)
  return member === undefined ? undefined : { group, member }
}

export function createExternalAgentBridge(input: ExternalAgentBridgeInput): ExternalAgentBridge {
  const cli = (): CliAgentsService | undefined => input.getCli()
  const codex = (): CodexAgentSource | undefined => input.getCodex()

  const agentOf = (groupId: string, memberId: string): 'codex' | 'minimax' | 'qoder' | 'codebuddy' | 'grok' | 'kimiwork' | undefined => {
    const found = locate(input.getGroups(), groupId, memberId)
    return found === undefined ? undefined : externalAgentOf(found.member)
  }

  return {
    async listAgents(): Promise<AgentInfo[]> {
      const agents: AgentInfo[] = []
      const codexService = codex()
      if (codexService !== undefined) agents.push(codexService.agentInfo())
      const cliService = cli()
      if (cliService !== undefined) agents.push(...(await cliService.listAgents()))
      return agents
    },

    async inviteAgent(input) {
      if (input.agent === 'codex') {
        const service = codex()
        if (service === undefined) return { ok: false, message: 'Codex 接入域没起来，拉不了外部成员。' }
        const invited = await service.inviteExternal({
          groupId: input.groupId,
          cwd: input.cwd,
          ...(input.resumeKey === undefined || input.resumeKey.trim() === '' ? {} : { threadId: input.resumeKey.trim() }),
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.model === undefined ? {} : { model: input.model }),
          ...(input.effort === undefined ? {} : { effort: input.effort }),
          ...(input.sandbox === undefined ? {} : { sandbox: input.sandbox }),
          ...(input.approvalPolicy === undefined ? {} : { approvalPolicy: input.approvalPolicy }),
          ...(input.writableRoots === undefined ? {} : { writableRoots: input.writableRoots }),
        })
        return { ...invited, agent: 'codex' }
      }
      const service = cli()
      if (service === undefined) return { ok: false, message: 'CLI 外部成员接入域没起来，拉不了外部成员。' }
      return await service.inviteAgent({
        groupId: input.groupId,
        agent: input.agent,
        cwd: input.cwd,
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(input.effort === undefined ? {} : { effort: input.effort }),
        ...(input.sandbox === undefined ? {} : { sandbox: input.sandbox }),
        ...(input.approvalPolicy === undefined ? {} : { approvalPolicy: input.approvalPolicy }),
        ...(input.writableRoots === undefined ? {} : { writableRoots: input.writableRoots }),
        ...(input.resumeKey === undefined ? {} : { resumeKey: input.resumeKey }),
      })
    },

    async interrupt(groupId: string, memberId: string) {
      const agent = agentOf(groupId, memberId)
      if (agent !== undefined && agent !== 'codex') {
        const service = cli()
        if (service === undefined) return { ok: false, message: 'CLI 外部成员接入域没起来，叫停不了。' }
        return await service.interrupt(groupId, memberId)
      }
      const service = codex()
      if (service === undefined) return { ok: false, message: 'Codex 接入域没起来，叫停不了。' }
      return await service.interrupt(groupId, memberId)
    },

    async setPolicy(policyInput) {
      const agent = agentOf(policyInput.groupId, policyInput.memberId)
      if (agent !== undefined && agent !== 'codex') {
        const service = cli()
        if (service === undefined) return { ok: false, message: 'CLI 外部成员接入域没起来，改不了策略。' }
        return await service.setPolicy(policyInput)
      }
      const service = codex()
      if (service === undefined) return { ok: false, message: 'Codex 接入域没起来，改不了策略。' }
      return await service.setPolicy(policyInput)
    },

    async deliver(groupId, member, text, options) {
      if (externalAgentOf(member) === 'codex') {
        const service = codex()
        if (service === undefined) return { ok: false, message: 'Codex 接入域没起来，外部成员投递不了。' }
        return await service.deliver(groupId, member, text, options)
      }
      const service = cli()
      if (service === undefined) return { ok: false, message: 'CLI 外部成员接入域没起来，外部成员投递不了。' }
      return service.deliver(groupId, member, text, options)
    },

    onMemberRemoved(groupId, member) {
      if (externalAgentOf(member) === 'codex') {
        const service = codex()
        if (service === undefined) return { dropped: 0 }
        const result = service.onMemberRemoved(groupId, member)
        return { dropped: Number((result as { dropped?: unknown } | undefined)?.dropped ?? 0) || 0 }
      }
      const service = cli()
      if (service === undefined) return { dropped: 0 }
      return service.onMemberRemoved(groupId, member)
    },
  }
}
