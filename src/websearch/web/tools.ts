/**
 * websearch/web/tools —— 「网页版（免 key）：白嫖豆包 / Gemini」的三个工具（2026-12-17 从识图插件迁来）。
 *
 * - `web_ai_status`：查豆包 / Gemini 网页版登录态；
 * - `web_ai_login`：弹有头窗口让用户登录（需要人在电脑前）；
 * - `web_image_gen`：用网页版豆包生成图片。
 *
 * 登录态落在本机 profile `<dshHome>/storages/dsh-remote-dafeiyu/webvision/<site>`（与搜索的 engine=doubao 共用）。
 */
import type { WebSiteId } from './sites.js'

const OUT = {
  schema: { type: 'string' },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: String(value) }],
}

function asRecord(args: unknown): Record<string, unknown> {
  return args !== null && typeof args === 'object' ? (args as Record<string, unknown>) : {}
}

function ignoredKeys(args: Record<string, unknown>, known: string[]): string[] {
  return Object.keys(args ?? {}).filter((key) => !known.includes(key))
}

export interface WebToolsDeps {
  webStatus(site: WebSiteId): Promise<Record<string, unknown>>
  webLogin(site: WebSiteId, waitMs?: number): Promise<{ loggedIn: boolean; waitedMs: number }>
  generateImage(prompt: string, count?: number): Promise<{ files: string[]; elapsedMs: number; via: string }>
}

export function buildWebAiTools(deps: WebToolsDeps): Array<Record<string, unknown>> {
  return [
    {
      name: 'web_ai_status',
      description:
        '查「网页版（免 key）」的登录态：豆包 / Gemini 是否已登录。' +
        '豆包登录态用于 `web_search_fy(engine="doubao")` 与网页版纯文本问答；Gemini 用于网页版纯文本问答。' +
        'web_search_fy 的 doubao 档报「没有登录」或想确认开箱状态时先调它；' +
        'site 不给默认查两个；会起一次无头浏览器（3~8 秒）。',
      parameters: {
        type: 'object',
        properties: {
          site: { type: 'string', enum: ['doubao', 'gemini', 'both'], description: '要查哪个站点，默认 both' },
        },
      },
      output: OUT,
      timeoutMs: 90_000,
      async execute(args: unknown): Promise<string> {
        const input = asRecord(args)
        const raw = typeof input.site === 'string' ? input.site : 'both'
        const sites: WebSiteId[] = raw === 'both' ? ['doubao', 'gemini'] : raw === 'doubao' || raw === 'gemini' ? [raw] : []
        if (sites.length === 0) throw new Error('site 只能是 doubao / gemini / both')
        const rows: Array<Record<string, unknown>> = []
        for (const site of sites) {
          try {
            rows.push(await deps.webStatus(site))
          } catch (error) {
            rows.push({ site, label: site === 'gemini' ? 'Gemini' : '豆包', loggedIn: false, error: String((error as Error)?.message ?? error) })
          }
        }
        const ignored = ignoredKeys(input, ['site'])
        const summary = rows
          .map((row) => `${row.label ?? row.site}：${row.loggedIn === true ? '已登录' : `未登录${row.error ? `（${String(row.error)}）` : ''}`}`)
          .join('；')
        return ignored.length === 0
          ? `${summary}\n${JSON.stringify(rows)}`
          : `${summary}\n${JSON.stringify(rows)}\n（忽略未知参数：${ignored.join(', ')}）`
      },
    },
    {
      name: 'web_ai_login',
      description:
        '在用户机器上**弹出一个有头浏览器窗口**，让用户登录网页版豆包 / Gemini。' +
        '只在确认未登录、且用户人就在电脑前时调用（窗口会抢焦点）；最多等 150 秒。' +
        '登录态存在本机 profile 里，之后长期有效。别连着重试——用户没登完重试也是白等。' +
        '也可以让用户自己去设置页「肥鱼搜索」→「网页版（免 key）」里点登录。',
      parameters: {
        type: 'object',
        properties: {
          site: { type: 'string', enum: ['doubao', 'gemini'], description: '要登录哪个站点' },
        },
        required: ['site'],
      },
      output: OUT,
      timeoutMs: 240_000,
      async execute(args: unknown): Promise<string> {
        const input = asRecord(args)
        const site = input.site === 'doubao' || input.site === 'gemini' ? (input.site as WebSiteId) : undefined
        if (!site) throw new Error('site 只能是 doubao / gemini')
        const result = await deps.webLogin(site, 150_000)
        const ignored = ignoredKeys(input, ['site'])
        const label = site === 'gemini' ? 'Gemini' : '豆包'
        const body = result.loggedIn
          ? `已登录 ${label}（登录态已留在本机，以后不用再登）`
          : `没在 ${Math.round(result.waitedMs / 1000)} 秒内等到 ${label} 的登录态；可以在弹出的窗口里再登一次，或稍后调用 web_ai_status 复查`
        return ignored.length === 0 ? body : `${body}\n（忽略未知参数：${ignored.join(', ')}）`
      },
    },
    {
      name: 'web_image_gen',
      description:
        '用**本机浏览器里已登录的网页版豆包**生成图片（白嫖，不花 API key）：切到「图像生成」→ 发提示词 → 把出的图下载到本地。' +
        'prompt 是画面描述（中文/英文都行，越具体越好：主体、风格、构图、背景、是否要文字）；' +
        'count 想要几张（默认 1，上限 4）；返回本地文件绝对路径，用 ![描述](路径) 或 [描述](路径) 展示给用户。' +
        '单次 20~90 秒；没登录会报「没有登录」，先用 web_ai_status / web_ai_login 处理。' +
        '注意：这是**生图**，不是识图。',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '画面描述（主体 + 风格 + 背景，越具体越准）' },
          count: { type: 'number', description: '想要几张，默认 1，最多 4' },
        },
        required: ['prompt'],
      },
      output: OUT,
      timeoutMs: 240_000,
      async execute(args: unknown): Promise<string> {
        const input = asRecord(args)
        const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
        if (prompt === '') throw new Error('生图需要提示词（prompt）')
        const count = typeof input.count === 'number' && Number.isFinite(input.count) ? Math.round(input.count) : 1
        const result = await deps.generateImage(prompt, count)
        const ignored = ignoredKeys(input, ['prompt', 'count'])
        const list = result.files.map((file, index) => `${index + 1}. ${file}`)
        const body = [`已生成 ${result.files.length} 张（耗时 ${(result.elapsedMs / 1000).toFixed(1)} 秒，入口：${result.via}）：`, ...list].join('\n')
        return ignored.length === 0 ? body : `${body}\n（忽略未知参数：${ignored.join(', ')}）`
      },
    },
  ]
}
