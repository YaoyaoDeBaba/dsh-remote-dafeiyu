/**
 * client/request-tab —— 设置页「大肥鱼」里的「肥鱼写需求」那一栏（2026-12-01）。
 *
 * 这一栏只有一件事：**把「跑多深、花多少」定下来**，然后存到宿主那份配置里
 * （`src/request/store.ts`，独立 JSON，不和 user-config.json 抢写入方）。
 * 入口二（对话框里那颗「肥鱼写需求」）只读这份配置，自己不画表单——
 * 所以这里的默认值必须与服务端 `DEFAULT_REQUEST_CONFIG` 逐项一致。
 *
 * ## 三条与这一栏的形状绑定的取舍
 *
 * 1. **执行者用 radio，不用 select**：只有两档（会话 agent 亲自跑 / 派子代理跑），
 *    radio 把两个选项都摆在屏幕上；选 "agent" 时模型下拉**置灰但仍显示当前值**
 *    （置灰是"这一项此刻不生效"，把值藏起来会让人以为配置丢了）。
 * 2. **A 现实 / B 专业 钉成必选**（checkbox 禁用 + 归一化时强制 true）：
 *    服务端的段闸是按 A→B→C→D 连续前缀算深度的，A/B 缺一段就不是"少查一点"，
 *    而是整条流水线退化成两层。与其让人存下一套跑不动的配置，不如当场不给勾掉。
 * 3. **保存失败必须显示服务端原话**（不静默）：这条路由失败时回的是
 *    `{ ok:false, message }`，把它盖成一句"保存失败"等于把现场丢了。
 *
 * 数据走宿主两条回环路由（`src/request/routes.ts`），写请求带 `x-drc-pair`：
 * 桌面宿主转发时会删掉 `origin`，只靠 Origin 判据在真机上不成立（同 websearch-tab）。
 */
import { resolveHostUrl } from './host-url.js'
import { button, card, fieldGroupStyle, fieldStyle, hintStyle, labelStyle, rowStyle } from './panel-kit.js'
import type { CreateElement } from './pill.js'

type Hooks = {
  useState?: <S>(initial: S) => [S, (next: S) => void]
  useEffect?: (effect: () => void | (() => void), deps?: unknown[]) => void
}

/** 与服务端 `request/routes.ts` 的两个常量逐字一致（拼错 = 保存点了没反应而日志全绿）。 */
export const REQUEST_CONFIG_ROUTE = '/api/dsh-remote-dafeiyu/request/config'
export const REQUEST_LAUNCH_ROUTE = '/api/dsh-remote-dafeiyu/request/launch'

export type RequestExecutor = 'agent' | 'subagent'
export type RequestEffort = 'low' | 'high' | 'max'

export interface RequestStages {
  reality: boolean
  domain: boolean
  frontier: boolean
  env: boolean
}

/** 与服务端 `RequestConfig` 同一份字段名（契约，不许改名）。 */
export interface RequestConfig {
  executor: RequestExecutor
  model: string
  effort: RequestEffort
  stages: RequestStages
  draftAfter: boolean
}

export interface RequestModelOption {
  id: string
  label: string
}

/** 与服务端 `DEFAULT_REQUEST_CONFIG` 对齐：agent / 空模型 / high / 四段全开 / 不跑初版。 */
export const DEFAULT_REQUEST_CONFIG: RequestConfig = {
  executor: 'agent',
  model: '',
  effort: 'high',
  stages: { reality: true, domain: true, frontier: true, env: true },
  draftAfter: false,
}

/** 四段：键名即服务端 `stages` 的键；`locked` 的两段是必选（见文件头第 2 条）。 */
export const STAGE_FIELDS: ReadonlyArray<{ key: keyof RequestStages; label: string; locked: boolean }> = [
  { key: 'reality', label: 'A 现实', locked: true },
  { key: 'domain', label: 'B 专业', locked: true },
  { key: 'frontier', label: 'C 前沿', locked: false },
  { key: 'env', label: 'D 环境', locked: false },
]

function asBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * 归一化：缺字段 / 脏值一律退回默认，**绝不抛**（这一栏坏一行数据就不许整页打不开）。
 *
 * 为什么 A/B 硬写成 true、而不是照抄服务端"显式 false 也认"：
 * 界面这一侧不提供"取消 A/B"的操作（见文件头第 2 条），如果读回来是 false、
 * 界面又显示成勾上，那"屏幕上的配置"和"服务端读到的配置"就是两套。
 * 存盘时会把这两个键重新提交成 true，于是下一次服务端也回到同一套。
 */
export function normalizeRequestConfig(input: unknown): RequestConfig {
  const raw = input !== null && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const stagesRaw = raw.stages !== null && typeof raw.stages === 'object' ? (raw.stages as Record<string, unknown>) : {}
  const effort = raw.effort === 'low' || raw.effort === 'max' ? raw.effort : 'high'
  return {
    executor: raw.executor === 'subagent' ? 'subagent' : 'agent',
    model: typeof raw.model === 'string' ? raw.model.trim().slice(0, 120) : '',
    effort,
    stages: {
      reality: true,
      domain: true,
      frontier: asBoolean(stagesRaw.frontier, true),
      env: asBoolean(stagesRaw.env, true),
    },
    draftAfter: asBoolean(raw.draftAfter, false),
  }
}

/** 模型清单：宿主可能给空数组 / 脏数组，这里只留 {id,label}。 */
export function readRequestModels(value: unknown): RequestModelOption[] {
  if (!Array.isArray(value)) return []
  const out: RequestModelOption[] = []
  for (const item of value) {
    if (item === null || typeof item !== 'object') continue
    const id = typeof (item as { id?: unknown }).id === 'string' ? (item as { id: string }).id.trim().slice(0, 120) : ''
    if (id === '') continue
    const rawLabel = typeof (item as { label?: unknown }).label === 'string' ? (item as { label: string }).label.trim() : ''
    out.push({ id, label: rawLabel === '' ? id : rawLabel.slice(0, 80) })
    if (out.length >= 100) break
  }
  return out
}

/** 一次调用：GET 不带 body；写请求带 `x-drc-pair`（同 websearch-tab 的 call）。 */
export async function requestCall(route: string, body?: unknown): Promise<Record<string, unknown>> {
  try {
    const response = await fetch(
      resolveHostUrl(route),
      body === undefined
        ? { method: 'GET', headers: { 'x-drc-pair': '1' } }
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-drc-pair': '1' },
            body: JSON.stringify(body),
          },
    )
    return (await response.json()) as Record<string, unknown>
  } catch {
    // 拉不到就安静降级：这一栏用默认值照常可编辑，别让设置页弹一个未捕获的 Promise
    return { ok: false }
  }
}

interface ChangeEvent {
  target?: { value?: string; checked?: boolean }
}

export function buildRequestTab(options: {
  createElement: CreateElement
  hooks?: Hooks
}): ((props?: unknown) => unknown) | undefined {
  const { createElement: h, hooks } = options
  const useState = hooks?.useState
  const useEffect = hooks?.useEffect
  if (typeof useState !== 'function') return undefined

  return (): unknown => {
    const [config, setConfig] = useState<RequestConfig>(DEFAULT_REQUEST_CONFIG)
    const [models, setModels] = useState<RequestModelOption[]>([])
    const [note, setNote] = useState<string>('')
    const [busy, setBusy] = useState<boolean>(false)

    const reload = async (): Promise<void> => {
      const answer = await requestCall(REQUEST_CONFIG_ROUTE)
      // 只有拿到 ok 才覆盖：拉失败时留在"默认值 + 可编辑"，不把屏幕变成空白表单
      if (answer.ok === true) {
        setConfig(normalizeRequestConfig(answer.config))
        setModels(readRequestModels(answer.models))
      }
    }
    if (typeof useEffect === 'function') {
      useEffect(() => {
        void reload()
      }, [])
    }

    const patch = (next: Partial<RequestConfig>): void => {
      setConfig(normalizeRequestConfig({ ...config, ...next }))
    }
    const patchStage = (key: keyof RequestStages, value: boolean): void => {
      const field = STAGE_FIELDS.find((candidate) => candidate.key === key)
      // 必选段：界面上已经 disabled，这里再挡一次（键盘/脚本改出来的事件同样不该生效）
      if (field === undefined || field.locked) return
      setConfig(normalizeRequestConfig({ ...config, stages: { ...config.stages, [key]: value } }))
    }

    const save = async (): Promise<void> => {
      if (busy) return
      setBusy(true)
      setNote('正在保存…')
      const body = {
        executor: config.executor,
        model: config.model,
        effort: config.effort,
        stages: { ...config.stages },
        draftAfter: config.draftAfter,
      }
      const answer = await requestCall(REQUEST_CONFIG_ROUTE, body)
      setBusy(false)
      if (answer.ok === true) {
        setConfig(normalizeRequestConfig(answer.config))
        setNote('已保存')
        return
      }
      setNote('保存失败：' + String(answer.message ?? answer.error ?? '未知原因'))
    }

    const executorChoices: Array<{ value: RequestExecutor; label: string }> = [
      { value: 'agent', label: '会话 agent 亲自跑' },
      { value: 'subagent', label: '派子代理跑' },
    ]
    const executorRow = h('div', {
      style: { ...rowStyle, gap: '14px' },
      children: executorChoices.map((choice) =>
        h('label', {
          key: choice.value,
          style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', cursor: 'pointer' },
          children: [
            h('input', {
              type: 'radio',
              name: 'dafeiyu-request-executor',
              value: choice.value,
              checked: config.executor === choice.value,
              onChange: () => patch({ executor: choice.value }),
            }),
            choice.label,
          ],
        }),
      ),
    })

    // 当前值不在清单里（换过模型 / 清单晚到）时也要能显示出来，否则下拉会"跳到默认"。
    const modelChoices: RequestModelOption[] =
      config.model === '' || models.some((model) => model.id === config.model)
        ? models
        : [{ id: config.model, label: config.model }, ...models]
    const modelSelect = h('select', {
      style: fieldStyle,
      value: config.model,
      disabled: config.executor === 'agent',
      'data-field': 'model',
      onChange: (event: ChangeEvent) => patch({ model: String(event?.target?.value ?? '') }),
      children: [
        h('option', { value: '', children: '用默认模型' }),
        ...modelChoices.map((model) => h('option', { key: model.id, value: model.id, children: model.label })),
      ],
    })

    const effortChoices: Array<{ value: RequestEffort; label: string }> = [
      { value: 'low', label: 'low（快，少查两段）' },
      { value: 'high', label: 'high（默认）' },
      { value: 'max', label: 'max（最狠，多轮检索）' },
    ]
    const effortSelect = h('select', {
      style: fieldStyle,
      value: config.effort,
      'data-field': 'effort',
      onChange: (event: ChangeEvent) => {
        const value = String(event?.target?.value ?? '')
        if (value === 'low' || value === 'high' || value === 'max') patch({ effort: value })
      },
      children: effortChoices.map((choice) => h('option', { key: choice.value, value: choice.value, children: choice.label })),
    })

    const stageRow = h('div', {
      style: { ...rowStyle, gap: '14px' },
      children: STAGE_FIELDS.map((stage) =>
        h('label', {
          key: stage.key,
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            fontSize: '13px',
            cursor: stage.locked ? 'default' : 'pointer',
            opacity: stage.locked ? '0.85' : '1',
          },
          children: [
            h('input', {
              type: 'checkbox',
              'data-stage': stage.key,
              checked: config.stages[stage.key],
              disabled: stage.locked,
              onChange: (event: ChangeEvent) => patchStage(stage.key, event?.target?.checked === true),
            }),
            stage.label,
          ],
        }),
      ),
    })

    const draftRow = h('label', {
      style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', cursor: 'pointer' },
      children: [
        h('input', {
          type: 'checkbox',
          'data-field': 'draftAfter',
          checked: config.draftAfter,
          onChange: (event: ChangeEvent) => patch({ draftAfter: event?.target?.checked === true }),
        }),
        '转译后跑一次初版（draft）',
      ],
    })

    return h('div', {
      'data-panel': 'request',
      style: { display: 'flex', flexDirection: 'column', gap: '12px' },
      children: [
        card(h, '肥鱼写需求', [
          h('p', {
            style: hintStyle,
            children:
              '这里的四项决定「肥鱼写需求」跑多深、花多少。入口有两个：设置页这一栏，以及对话框下方的「肥鱼写需求」。' +
              '默认：会话 agent 亲自跑、努力 high、四段全查、不跑初版。',
          }),
          h('div', {
            style: fieldGroupStyle,
            children: [h('label', { style: labelStyle, children: '执行者' }), executorRow],
          }),
          h('div', {
            style: fieldGroupStyle,
            children: [
              h('label', { style: labelStyle, children: '子代理模型' }),
              modelSelect,
              h('div', {
                style: hintStyle,
                children:
                  config.executor === 'agent'
                    ? '执行者是会话 agent：这一项此刻不生效（换成「派子代理跑」才用得上）。'
                    : '只对派子代理生效；宿主没给模型清单时就是「用默认模型」。',
              }),
            ],
          }),
          h('div', {
            style: fieldGroupStyle,
            children: [h('label', { style: labelStyle, children: '努力程度' }), effortSelect],
          }),
          h('div', {
            style: fieldGroupStyle,
            children: [
              h('label', { style: labelStyle, children: '四段调查' }),
              stageRow,
              h('div', {
                style: hintStyle,
                children:
                  'A 现实 / B 专业 是必选（C 前沿要靠 B 挑出的难点，D 环境再收口）；C、D 可以关。' +
                  '关掉 C 或 D 等于少一轮检索，段闸会按剩下的段算深度。',
              }),
            ],
          }),
          draftRow,
          h('div', {
            style: rowStyle,
            children: [button(h, '保存', () => void save(), { kind: 'primary', disabled: busy })],
          }),
        ]),
        note === ''
          ? null
          : h('p', {
              style: {
                ...hintStyle,
                fontSize: '12.5px',
                color: note.startsWith('已保存')
                  ? 'var(--dsw-alias-state-success-primary, #52c41a)'
                  : note.startsWith('保存失败')
                    ? 'var(--dsw-alias-state-error-primary, #ff4d4f)'
                    : hintStyle.color,
              },
              children: note,
            }),
      ],
    })
  }
}
