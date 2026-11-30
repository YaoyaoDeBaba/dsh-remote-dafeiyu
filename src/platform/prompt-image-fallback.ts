/**
 * prompt-image-fallback —— 让**桌面 GUI 的贴图**也走"图→文本"。
 *
 * ## 为什么需要这一层（2026-11-30 用户实测）
 *
 * 手机/远控那条路在 `carrier-services.sendPrompt` 里兜底（184 起）：内核拒绝带图提示时，
 * 用识图转成「【图片识别】」文本再投。但**桌面 GUI 的输入框不经过插件**——它由宿主前端
 * 直接调 `sessionController.commands.prompt(request)`。模型 `input` 不含 image 时，
 * 这道调用在内核的能力闸上就被拒了，用户看到的就是「图片根本发不出去」。
 *
 * 插件跑在宿主进程里、拿得到同一个 `sessionController` 服务，所以唯一不碰宿主代码的
 * 办法是**包一层**：先按原样交给内核；只有在「带图 + 类似能力闸的报错」时才用识图把
 * 图换成文本，换一个新的 `requestId` 重投一次。
 *
 * ## 纪律
 *
 * 1. **只包一次**（`__dafeiyuImageFallback` 标记）：插件热重载时会重新 apply，重复包会让
 *    每一次贴图多转一次、多花一次钱。
 * 2. **只处理带图 + 能力闸报错**：别的异常原样抛，绝不吞——否则桌面端的真错误会被
 *    "识图兜底也没成"盖住。
 * 3. **换 requestId 重投**：内核按 requestId 去重（`hasPromptRequest`），复用旧 id 会被
 *    当成重投静默接受——用户以为图发出去了，其实这一条被丢。
 * 4. **兜底失败要说两句**：内核原话 + 识图那条原因，用户才知道下一步该点哪里。
 */
import { messageOf } from '../shell/log-line.js'

interface LooseObject {
  [key: string]: unknown
}

interface PromptPart {
  type?: string
  text?: string
  mediaType?: string
  mimeType?: string
  data?: string
}

export interface PromptImageFallbackDeps {
  /** 惰性取识图服务（`dafeiyuVision`）：vision 包可能比我们晚加载。 */
  getVision: () => LooseObject | undefined
  log?: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
  /** 兜底识图的超时（网页版那路 10~25 秒，与工具层同口径 120 秒）。 */
  timeoutMs?: number
}

const MARK = '__dafeiyuImageFallback'
const DEFAULT_TIMEOUT_MS = 120_000
/**
 * 判定"这是模型不吃图"的报错。内核不同代际的措辞不统一（`inputModalities` /
 * UNSUPPORTED_CONTENT / 中文「不支持图片」都见过），所以按词根收窄，宁可漏一次也别误吞别的错。
 */
const CAPABILITY_HINT = /image|图片|modalit|multimodal|visual|UNSUPPORTED_CONTENT/i

/** 规范 base64：去掉 data-URI 前缀与所有空白。 */
function cleanBase64(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const flat = raw.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '')
  if (flat === '' || !/^[A-Za-z0-9+/]+={0,2}$/.test(flat)) return undefined
  return flat
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`超时 ${ms}ms`)), ms)
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer)
  }) as Promise<T>
}

/**
 * 把内核入口形状的一批图片块换成一段文本。失败时返回原因（调用方负责把它带给用户）。
 *
 * 多张图的标签与手机那条路一致（`【图片识别·第N张】`），agent 侧规则只认前缀。
 */
export async function recognizeImageParts(
  parts: ReadonlyArray<PromptPart>,
  deps: PromptImageFallbackDeps,
): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
  let vision: LooseObject | undefined
  try {
    vision = deps.getVision()
  } catch {
    vision = undefined
  }
  if (!vision) return { ok: false, message: '识图插件没挂上（dafeiyuVision 服务不在）' }
  const recognize = vision.recognize
  if (typeof recognize !== 'function') return { ok: false, message: '识图服务没有 recognize()' }
  try {
    if ((vision as { enabled?: unknown }).enabled === false) {
      return { ok: false, message: '识图是关着的（设置 → 肥鱼识图）' }
    }
  } catch {
    /* getter 抛就当没关，交给 recognize 自己报 */
  }
  const chunks: string[] = []
  for (const [index, part] of parts.entries()) {
    const base64 = cleanBase64(part?.data)
    if (!base64) return { ok: false, message: `第 ${index + 1} 张图片的数据不是合法的 base64` }
    const mime = String(part?.mediaType ?? part?.mimeType ?? 'image/png')
    let text = ''
    try {
      text = String(
        await withTimeout(
          Promise.resolve(recognize.call(vision, { base64, mime })),
          deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        ),
      )
    } catch (error) {
      return { ok: false, message: `第 ${index + 1} 张识图失败：${messageOf(error)}` }
    }
    if (text.trim() === '') return { ok: false, message: `第 ${index + 1} 张识图返回了空文本` }
    chunks.push(parts.length > 1 ? `【图片识别·第${index + 1}张】\n${text.trim()}` : `【图片识别】\n${text.trim()}`)
  }
  return { ok: true, text: chunks.join('\n\n') }
}

/**
 * 给 `sessionController.commands.prompt` 包一层"被拒就转文本重投"。
 *
 * @returns 装上返回 true；服务形状不对/已经装过返回 false（**永不抛**：这段挂在 apply 里，
 *          抛一次会让整个插件的 apply 失败）。
 */
export function installPromptImageFallback(
  controller: unknown,
  deps: PromptImageFallbackDeps,
): boolean {
  try {
    const commands = (controller as { commands?: LooseObject } | undefined)?.commands
    const original = commands?.prompt
    if (!commands || typeof original !== 'function') return false
    if ((original as unknown as Record<string, unknown>)[MARK] === true) return false

    const patched = async function patchedPrompt(request: LooseObject): Promise<unknown> {
      try {
        return await (original as (...args: unknown[]) => unknown).call(commands, request)
      } catch (error) {
        const content = Array.isArray(request?.content) ? (request.content as PromptPart[]) : []
        const images = content.filter((part) => part && part.type === 'image')
        if (images.length === 0 || !CAPABILITY_HINT.test(messageOf(error))) throw error
        const converted = await recognizeImageParts(images, deps)
        if (!converted.ok) {
          // 两条原因都带上：只说内核那句，用户不知道该去开识图；只说识图，用户不知道图本身被拒。
          const wrapped = new Error(`${messageOf(error)}；识图兜底也没成：${converted.message}`)
          ;(wrapped as Error & { cause?: unknown }).cause = error
          throw wrapped
        }
        const rebuilt: LooseObject[] = [{ type: 'text', text: converted.text }]
        for (const part of content) {
          if (part && part.type === 'image') continue
          rebuilt.push(part as LooseObject)
        }
        const retry: LooseObject = { ...request, content: rebuilt }
        // 换 id：内核按 requestId 去重，复用旧 id 会被当成重投静默接受（等于把这条丢了）。
        if (typeof request.requestId === 'string' && request.requestId !== '') {
          retry.requestId = `${request.requestId}-img2txt`
        }
        deps.log?.('desktop prompt with images converted to text', {
          images: images.length,
          reason: messageOf(error).slice(0, 120),
        })
        return await (original as (...args: unknown[]) => unknown).call(commands, retry)
      }
    }
    ;(patched as unknown as Record<string, unknown>)[MARK] = true
    commands.prompt = patched
    return true
  } catch {
    return false
  }
}
