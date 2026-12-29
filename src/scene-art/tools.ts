import type { SceneArtService } from './service.js'
import type { SceneCaptureAction, SceneGuideTopic, SceneWorkflowAction } from './types.js'

export interface SceneArtToolDeps {
  service: SceneArtService
  guideBody: (topic: SceneGuideTopic) => string
}

const OUT = {
  schema: { type: 'string' },
  render: (_args: unknown, value: unknown): unknown[] => [{ type: 'text', text: String(value) }],
}

const WORKFLOW_KEYS = ['action', 'dir', 'job', 'ref', 'png', 'settings', 'name']
const CAPTURE_KEYS = ['action', 'dir', 'build', 'snapshot']
const GUIDE_KEYS = ['topic']

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function ignoredOf(raw: Record<string, unknown>, allowed: string[]): string[] {
  return Object.keys(raw).filter((key) => !allowed.includes(key))
}

const WORKFLOW_DESCRIPTION = [
  '关卡场景美术回改的离线工作流（scene-art-feedback / T-0184）。只操作本机工作目录，不联网、不提交生图、不改主干、不发布。',
  'action 必填：',
  '· plan：读取工作目录 brief.json 与 before/ 原帧，列出同源氛围图任务清单（dryRun，submissions 恒为 0，不做任何线上提交）。',
  '· attach：把已按授权下载的 PNG 原件登记为 refs/<ref>/original.png + meta.json；需 job（plan 输出的任务摘要）和 ref（1–36 位编号）；可选 settings。禁止拿源帧当生成图，编号/图片重复会被拒绝。',
  '· review：生成离线对照页（默认 review.html；可给 name 指定当前目录内的文件名），不覆盖已有文件。',
  '· draft：按当前 refs 生成 pending 的 decision.json，只起草不批准；选图与批准由人判断。',
  '· check：核对决策、前后帧与 evidence.json 的几何/遮挡/性能证据，返回状态摘要；不会自动视为通过验收。',
  'dir 必填：本次独立工作目录的绝对路径（含 brief.json；由使用者先按技能说明创建）。job/ref/png 只在 attach 生效，name 只在 review 生效。',
  '成功返回 {ok:true, action, data|output}；失败返回 {ok:false, action, errorKind, exitCode, message}，先读 message 修正。',
].join('\n')

const CAPTURE_DESCRIPTION = [
  '关卡场景 R5 专用原帧采集器（capture-r5.mjs，T-0184 示例适配）。仅连接本机已启动的 http://127.0.0.1:8986/，用无头页面截取固定机位的 canvas 原幅，不修改游戏、不写回原目录。',
  'action 必填：before（基线原帧）/ control（base 对照，可选）/ after（回改后候选，需已完成选图并获准）。',
  'dir 必填：独立工作目录绝对路径（含 brief.json）；build 必填：这轮版本标识（before 必须等于 brief.baseline，after 不能等于基线）；snapshot 可选：只对 before/after，传受信任的 view 快照目录绝对路径（不传为在线候选）。',
  '需要 Node 侧可用的 Playwright 与 Chromium/Edge；可用环境变量 SCENE_PLAYWRIGHT / SCENE_BROWSER 指定。默认超时 240 秒。其他项目请按技能说明写宿主自己的同格式适配器，不要改正式客户端。',
  '成功返回 {ok:true, action, data}（含 role/build/frames/errors）；失败返回 {ok:false, action, errorKind, exitCode, message}。',
].join('\n')

export function buildSceneArtTools(deps: SceneArtToolDeps): Array<Record<string, unknown>> {
  return [
    {
      name: 'scene_art_workflow',
      description: WORKFLOW_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['plan', 'draft', 'attach', 'review', 'check'] satisfies SceneWorkflowAction[] },
          dir: { type: 'string', description: '本次独立工作目录的绝对路径（含 brief.json 与 before/ 等）' },
          job: { type: 'string', description: '仅 attach：plan 输出的任务摘要（job）' },
          ref: { type: 'string', description: '仅 attach：参考编号（1–36 位字母、数字、下划线、连字符）' },
          png: { type: 'string', description: '仅 attach：已下载 PNG 原件的绝对路径' },
          settings: { type: 'string', description: '仅 attach：任务参数记录；确实使用默认值时可省略' },
          name: { type: 'string', description: '仅 review：生成的 HTML 文件名（如 review.html），不覆盖已有文件' },
        },
        required: ['action', 'dir'],
      },
      output: OUT,
      timeoutMs: 90_000,
      async execute(args: Record<string, unknown> | undefined): Promise<string> {
        const raw = asRecord(args)
        const response = await deps.service.runWorkflow(raw)
        const ignored = ignoredOf(raw, WORKFLOW_KEYS)
        if (ignored.length > 0) response.ignored = ignored
        return JSON.stringify(response)
      },
    },
    {
      name: 'scene_art_capture',
      description: CAPTURE_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['before', 'control', 'after'] satisfies SceneCaptureAction[] },
          dir: { type: 'string', description: '独立工作目录绝对路径（含 brief.json）' },
          build: { type: 'string', description: '版本标识；before 必须等于 brief.baseline，after 不能等于基线' },
          snapshot: { type: 'string', description: '可选：受信任 view 快照目录绝对路径（仅 before/after，勿用于 control）' },
        },
        required: ['action', 'dir', 'build'],
      },
      output: OUT,
      timeoutMs: 300_000,
      async execute(args: Record<string, unknown> | undefined): Promise<string> {
        const raw = asRecord(args)
        const response = await deps.service.runCapture(raw)
        const ignored = ignoredOf(raw, CAPTURE_KEYS)
        if (ignored.length > 0) response.ignored = ignored
        return JSON.stringify(response)
      },
    },
    {
      name: 'scene_art_guide',
      description:
        'scene-art-feedback 场景美术回改的完整操作说明：topic=overview（默认，SKILL.md）/ workflow（本地工作流与文件契约）/ xyq（小云雀调用与回执边界）/ transfer（3D 回改做法与模块接口）。' +
        '做关卡场景美术回改、或不确定 scene_art_workflow / scene_art_capture 怎么用时先读；正文来自插件 assets/skills/scene-art-feedback。',
      parameters: {
        type: 'object',
        properties: {
          topic: { type: 'string', enum: ['overview', 'workflow', 'xyq', 'transfer'] satisfies SceneGuideTopic[] },
        },
      },
      output: OUT,
      timeoutMs: 15_000,
      async execute(args: Record<string, unknown> | undefined): Promise<string> {
        const raw = asRecord(args)
        const topic = raw.topic === undefined ? 'overview' : raw.topic
        if (typeof topic !== 'string' || !['overview', 'workflow', 'xyq', 'transfer'].includes(topic)) {
          return JSON.stringify({ ok: false, action: 'guide', errorKind: 'failed', message: 'topic 可用值为 overview / workflow / xyq / transfer' })
        }
        return deps.guideBody(topic as SceneGuideTopic)
      },
    },
  ]
}
