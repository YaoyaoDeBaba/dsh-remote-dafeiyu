/**
 * client/relay-tab —— 设置页「大肥鱼」→「中转工具」分栏。
 *
 * 配置与运行状态走宿主三条回环路由（src/relay/routes.ts）：
 *   GET  /relay/status
 *   POST /relay/config   { enabled?, apps?, domains? }
 *   POST /relay/toggle   { enabled? }
 * 写请求带 x-drc-pair；页面只负责展示/编辑，不直接操作系统代理。
 */
import { resolveHostUrl } from './host-url.js'
import { card, columnStyle, fieldStyle, hintStyle, labelStyle, notesStyle, rowStyle, tag } from './panel-kit.js'
import type { CreateElement } from './pill.js'

export const RELAY_STATUS_ROUTE = '/api/dsh-remote-dafeiyu/relay/status'
export const RELAY_CONFIG_ROUTE = '/api/dsh-remote-dafeiyu/relay/config'

type Hooks = {
  useState?: <S>(initial: S) => [S, (next: S) => void]
  useEffect?: (effect: () => void | (() => void), deps?: unknown[]) => void
}

async function relayCall(route: string, body?: unknown): Promise<Record<string, unknown>> {
  try {
    const response = await fetch(
      resolveHostUrl(route),
      body === undefined
        ? { method: 'GET', headers: { 'x-drc-pair': '1' } }
        : { method: 'POST', headers: { 'content-type': 'application/json', 'x-drc-pair': '1' }, body: JSON.stringify(body) },
    )
    const data = (await response.json()) as unknown
    return data !== null && typeof data === 'object' ? (data as Record<string, unknown>) : { ok: false, error: '宿主返回了非对象 JSON' }
  } catch (error) {
    return { ok: false, error: String(error instanceof Error ? error.message : error) }
  }
}

function linesOf(value: unknown): string {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string').join('\n') : ''
}

export function buildRelayTab(options: { createElement: CreateElement; hooks?: Hooks }): ((props?: unknown) => unknown) | undefined {
  const { createElement: h, hooks } = options
  const useState = hooks?.useState
  const useEffect = hooks?.useEffect
  if (typeof useState !== 'function') return undefined
  const useS: <S>(initial: S) => [S, (next: S) => void] = useState

  return (): unknown => {
    const [status, setStatus] = useS<Record<string, unknown>>({})
    const [appsText, setAppsText] = useS<string>('')
    const [domainsText, setDomainsText] = useS<string>('')
    const [note, setNote] = useS<string>('正在读取中转状态…')
    const [busy, setBusy] = useS<boolean>(false)

    const applyStatus = (next: Record<string, unknown>, syncText: boolean): void => {
      setStatus(next)
      if (syncText) {
        setAppsText(linesOf(next.apps))
        setDomainsText(linesOf(next.domains))
      }
    }

    const load = async (syncText: boolean): Promise<void> => {
      const res = await relayCall(RELAY_STATUS_ROUTE)
      if (res.ok === true) {
        applyStatus(res, syncText)
        setNote(res.note ? String(res.note) : '')
      } else {
        setNote('读取失败：' + String(res.error ?? '宿主没有返回状态'))
      }
    }

    useEffect?.(() => {
      let alive = true
      void (async () => {
        const res = await relayCall(RELAY_STATUS_ROUTE)
        if (!alive) return
        if (res.ok === true) {
          applyStatus(res, true)
          setNote(res.note ? String(res.note) : '')
        } else {
          setNote('读取失败：' + String(res.error ?? '宿主没有返回状态'))
        }
      })()
      const timer = setInterval(() => {
        void (async () => {
          const res = await relayCall(RELAY_STATUS_ROUTE)
          if (alive && res.ok === true) applyStatus(res, false)
        })()
      }, 4000)
      return () => {
        alive = false
        clearInterval(timer)
      }
    }, [])

    const toggle = async (): Promise<void> => {
      setBusy(true)
      const next = !(status.enabled === true)
      const res = await relayCall(RELAY_CONFIG_ROUTE, { enabled: next })
      if (res.ok === true) {
        applyStatus(res, false)
        setNote(next ? '中转工具已开启。' : '中转工具已关闭，系统代理已恢复直连。')
      } else {
        setNote('开关失败：' + String(res.error ?? '未知错误'))
      }
      setBusy(false)
    }

    const saveWhitelist = async (): Promise<void> => {
      setBusy(true)
      const res = await relayCall(RELAY_CONFIG_ROUTE, { apps: appsText, domains: domainsText })
      if (res.ok === true) {
        applyStatus(res, true)
        setNote('白名单已保存。')
      } else {
        setNote('保存失败：' + String(res.error ?? '未知错误'))
      }
      setBusy(false)
    }

    const enabled = status.enabled === true
    const running = status.running === true
    const upstream = (status.upstream ?? {}) as Record<string, unknown>
    const systemProxy = (status.systemProxy ?? {}) as Record<string, unknown>
    const proxyUrl = typeof status.proxyUrl === 'string' ? status.proxyUrl : 'http://127.0.0.1:17891'
    const pacUrl = typeof status.pacUrl === 'string' ? status.pacUrl : proxyUrl + '/proxy.pac'
    const upstreamText =
      upstream.ready === true
        ? '已就绪（127.0.0.1:' + String(upstream.port ?? '') + '）'
        : '未就绪' + (typeof upstream.error === 'string' && upstream.error !== '' ? '：' + upstream.error : '')
    const sysText =
      systemProxy.applied === true
        ? '已应用（Google 等白名单域名按 PAC 走本机代理）'
        : systemProxy.supported === true
          ? '未应用'
          : '当前系统不自动改系统代理'
    const sysError = typeof systemProxy.error === 'string' && systemProxy.error !== '' ? '（' + systemProxy.error + '）' : ''

    const textareaStyle = {
      ...fieldStyle,
      minHeight: '92px',
      resize: 'vertical',
      fontFamily: 'ui-monospace, Menlo, monospace',
      lineHeight: '20px',
    }

    return h('div', {
      'data-panel': 'relay',
      style: columnStyle,
      children: [
        card(h, '中转工具', [
          h('div', {
            style: { ...rowStyle, justifyContent: 'space-between' },
            children: [
              h('span', { style: { fontSize: '13px', fontWeight: 600 }, children: enabled ? '已开启' : '已关闭' }),
              tag(h, enabled ? '中转中' : '直连', enabled ? 'ok' : 'off'),
            ],
          }),
          h('p', {
            style: notesStyle,
            children:
              '开启后，只有「应用白名单」里的程序访问「域名白名单」里的域名时，才经首尔服务器中转；其他应用和域名保持直连。' +
              '浏览器等遵循系统 PAC 的应用会自动生效；命令行 agent 如不读系统代理，可把代理地址填成下面的本机代理。',
          }),
          h('div', {
            style: rowStyle,
            children: [
              h('button', {
                    type: 'button',
                    disabled: busy,
                    style: {
                      appearance: 'none',
                      font: 'inherit',
                      padding: '5px 12px',
                      borderRadius: '8px',
                      border: '1px solid transparent',
                      background: enabled ? 'var(--dsw-alias-state-error-primary, #ff4d4f)' : 'var(--dsw-alias-button-primary-fill, #247bbf)',
                      color: 'var(--dsw-alias-label-primary-foreground, #fff)',
                      fontSize: '13px',
                      lineHeight: '18px',
                      cursor: busy ? 'default' : 'pointer',
                      fontWeight: 600,
                    },
                    onClick: () => {
                      void toggle()
                    },
                    children: busy ? '处理中…' : enabled ? '关闭中转' : '开启中转',
                  }),
              h('span', { style: hintStyle, children: '悬浮鲸鱼菜单里也有「中转工具」快速开关' }),
            ],
          }),
          h('p', {
            style: { ...hintStyle, fontFamily: 'ui-monospace, Menlo, monospace' },
            children: '本机代理：' + proxyUrl + '　PAC：' + pacUrl,
          }),
          h('p', {
            style: { ...hintStyle, fontFamily: 'ui-monospace, Menlo, monospace' },
            children: '命令行 agent 可设：HTTP_PROXY=' + proxyUrl + '　HTTPS_PROXY=' + proxyUrl + '　NO_PROXY=localhost,127.0.0.1',
          }),
          h('div', {
            style: { ...rowStyle, fontSize: '12px', color: 'var(--dsw-alias-label-secondary, #6b7280)' },
            children: [
              h('span', { children: '本机代理：' + (running ? '运行中' : '未运行') }),
              h('span', { children: '上游 SSH：' + upstreamText }),
              h('span', { children: '系统代理：' + sysText + sysError }),
            ],
          }),
          note !== ''
            ? h('p', { style: { ...hintStyle, color: 'var(--dsw-alias-label-secondary, #6b7280)' }, children: note })
            : null,
        ]),
        card(h, '应用白名单', [
          h('p', {
            style: notesStyle,
            children:
              '每行一个进程名，不区分大小写，可写 codex.exe / node.exe / python.exe / msedge.exe / Antigravity.exe；* 表示所有应用。' +
              '空着 = 没有应用会走中转。',
          }),
          h('label', { style: labelStyle, children: '应用进程名（每行一个）' }),
          h('textarea', {
            rows: 4,
            value: appsText,
            placeholder: 'codex.exe\nnode.exe\nAntigravity.exe',
            style: textareaStyle,
            onInput: (event: Event) => {
              const target = event.target as HTMLTextAreaElement | null
              if (target) setAppsText(target.value)
            },
            onChange: (event: Event) => {
              const target = event.target as HTMLTextAreaElement | null
              if (target) setAppsText(target.value)
            },
          }),
        ]),
        card(h, '域名白名单', [
          h('p', {
            style: notesStyle,
            children:
              '每行一个域名：google.com 同时匹配自身及所有子域；*.google.com 匹配其子域；* 表示所有域名。' +
              '只有域名命中时系统 PAC 才会把它送到本机代理，随后再按应用白名单判断是否走中转。',
          }),
          h('label', { style: labelStyle, children: '域名 / 后缀（每行一个）' }),
          h('textarea', {
            rows: 5,
            value: domainsText,
            placeholder: '*.google.com\napi.openai.com\napi.x.ai',
            style: textareaStyle,
            onInput: (event: Event) => {
              const target = event.target as HTMLTextAreaElement | null
              if (target) setDomainsText(target.value)
            },
            onChange: (event: Event) => {
              const target = event.target as HTMLTextAreaElement | null
              if (target) setDomainsText(target.value)
            },
          }),
          h('div', {
            style: rowStyle,
            children: [
              h('button', {
                type: 'button',
                disabled: busy,
                style: {
                  appearance: 'none',
                  font: 'inherit',
                  padding: '5px 12px',
                  borderRadius: '8px',
                  border: '1px solid transparent',
                  background: 'var(--dsw-alias-button-primary-fill, #247bbf)',
                  color: 'var(--dsw-alias-label-primary-foreground, #fff)',
                  fontSize: '13px',
                  lineHeight: '18px',
                  cursor: busy ? 'default' : 'pointer',
                  fontWeight: 600,
                },
                onClick: () => {
                  void saveWhitelist()
                },
                children: busy ? '保存中…' : '保存白名单',
              }),
              h('span', { style: hintStyle, children: '修改白名单会立即重建 PAC；已打开的浏览器连接可能需要刷新或重开标签页' }),
            ],
          }),
        ]),
      ],
    })
  }
}
