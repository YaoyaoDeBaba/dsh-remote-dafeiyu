/**
 * groups-guardrails.test —— 群工具瘦身（188）的防回归闸。
 *
 * 2026-12-01 用户定的口径：14 个 group_* 工具一个不少，只压声明字符；**三条历史事故红线的锚点
 * 必须留在工具描述里**，否则模型会重新犯：投错对象 / 把通知当指令 / 无限互聊。
 * 这个文件把这些锚点钉成断言：谁再删文案，测试先红。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildGroupTools } from '../src/groups/tools.js'

const tools = buildGroupTools({
  groups: {} as never,
  guideBody: () => 'GUIDE',
  log: () => {},
})

/** 工具描述里必须能找到的锚点（按历史事故归组）。 */
const ANCHORS: Record<string, string[]> = {
  // 投错对象
  group_post: ['只单独投给这几人', '不唤醒', '短号'],
  // 通知不是指令
  group_set_announcement: ['群主', '500', '一次性'],
  // 无限互聊
  group_set_role: ['20', '群主', '权限'],
  group_rename: ['群主'],
  // 成本与边界
  group_set_avatar: ['data URL', '12KB', '经济档', 'xyq_balance', '60', '28 日'],
  group_create: ['25'],
  group_invite: ['25'],
  group_read: ['20', '100'],
  group_remove: ['不再可用'],
  group_dissolve: ['不再可用'],
  groups_guide: ['skill'],
}

const POST_ANCHORS = [
  '不唤醒',
  '不是给你的指令',
  '纯确认',
  '4000',
  '请求',
  '结果',
  // 群主群发纪律（2026-12-21）：单条最多 4 人、分批；系统 @全员 不受限
  '最多向 4 人',
  '优先度',
  '分批',
  '系统@全员',
]

/** 参数形状快照：瘦身只许动描述，参数名/类型/必填一个字都不许变。 */
const SHAPE: Record<string, { required: string[]; props: Record<string, string> }> = {
  group_create: { required: ['name'], props: { name: 'string', sessionIds: 'array', includeMe: 'boolean' } },
  group_invite: { required: ['groupId', 'sessionIds'], props: { groupId: 'string', sessionIds: 'array' } },
  group_leave: { required: ['groupId'], props: { groupId: 'string' } },
  group_list: { required: [], props: {} },
  group_post: { required: ['groupId', 'text'], props: { groupId: 'string', text: 'string', to: 'array' } },
  group_set_owner: { required: ['groupId', 'sessionId'], props: { groupId: 'string', sessionId: 'string' } },
  group_rename: { required: ['groupId', 'name'], props: { groupId: 'string', name: 'string' } },
  group_set_announcement: { required: ['groupId', 'text'], props: { groupId: 'string', text: 'string' } },
  group_set_role: { required: ['groupId', 'sessionId'], props: { groupId: 'string', sessionId: 'string', role: 'string' } },
  group_set_avatar: {
    required: ['groupId', 'avatar'],
    props: { groupId: 'string', sessionId: 'string', avatar: 'string', spentCredits: 'number' },
  },
  group_remove: { required: ['groupId', 'sessionId'], props: { groupId: 'string', sessionId: 'string' } },
  group_dissolve: { required: ['groupId'], props: { groupId: 'string' } },
  group_read: { required: ['groupId'], props: { groupId: 'string', limit: 'integer' } },
  groups_guide: { required: [], props: {} },
}

function byName(): Map<string, Record<string, any>> {
  return new Map(tools.map((tool) => [String(tool.name), tool as Record<string, any>]))
}

test('14 个群工具一个不少（口径：EE 保留全部工具）', () => {
  assert.equal(tools.length, 14)
  assert.deepEqual([...byName().keys()].sort(), Object.keys(SHAPE).sort())
})

test('参数形状不许变（瘦身只动文案）', () => {
  const map = byName()
  for (const [name, want] of Object.entries(SHAPE)) {
    const tool = map.get(name)
    assert.ok(tool, `缺少工具 ${name}`)
    const params = tool.parameters as { properties?: Record<string, { type?: string }>; required?: string[] }
    const props = Object.fromEntries(
      Object.entries(params.properties ?? {}).map(([key, value]) => [key, String(value?.type)]),
    )
    assert.deepEqual(props, want.props, `${name} 的参数集合变了`)
    assert.deepEqual([...(params.required ?? [])].sort(), [...want.required].sort(), `${name} 的必填变了`)
  }
})

test('三条事故红线的锚点必须留在描述里', () => {
  const map = byName()
  for (const [name, words] of Object.entries(ANCHORS)) {
    const desc = String(map.get(name)?.description ?? '')
    for (const word of words) {
      assert.ok(desc.includes(word), `${name} 的描述缺少锚点「${word}」，删之前先看 groups-guardrails 的注释`)
    }
  }
  const post = String(map.get('group_post')?.description ?? '')
  for (const word of POST_ANCHORS) {
    assert.ok(post.includes(word), `group_post 缺少锚点「${word}」`)
  }
})

test('描述长度与总预算（防止文案回涨）', () => {
  let total = 0
  for (const tool of tools) {
    const desc = String(tool.description ?? '')
    assert.ok(desc.length <= 260, `${tool.name} 描述 ${desc.length} 字，超过单条上限 260`)
    total += JSON.stringify({
      name: tool.name,
      description: desc,
      parameters: tool.parameters,
      output: { schema: (tool.output as Record<string, any>)?.schema },
    }).length
  }
  // 187 基线是 5783；188 实测 4566。预算留 80 字余量，涨回去就红。
  assert.ok(total <= 4700, `群工具声明合计 ${total} 字，超过预算 4700（187 基线 5783）`)
})
