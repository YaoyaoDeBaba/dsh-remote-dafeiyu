/**
 * client/image-paste —— 桌面 GUI 里「贴图 → 识图 → 当文本发出去」。
 *
 * ## 为什么在客户端拦（2026-11-30，第二次尝试）
 *
 * 模型 input 不含 image 时，宿主会在 sessionController.commands.prompt 的能力闸上拒掉
 * 带图提示 —— 插件在服务端根本拿不到这次调用（185 试过去替换那个方法，把 PC 端发消息搞挂了）。
 * 唯一不碰内核的办法：在**贴图那一刻**就把它拦下来，图不交给宿主，而是送去识图，
 * 再把「【图片识别】…」当普通文本发。
 *
 * ## 边界
 *
 * - 只拦「粘贴/拖入的图片文件」；纯文本粘贴原样放行（preventDefault 只在有图时调）。
 * - 一张一张来（多张只发第一张并提示），与识图工具的口径一致。
 * - 失败一定要说出来：静默吞掉的效果等于「用户以为发出去了」。
 */

export interface ImagePasteDeps {
  /** 当前会话 id（拿不到就提示去选一条会话）。 */
  getCurrentSession: () => string | undefined
  /** POST 到插件自己的回环路由，返回 JSON。 */
  post: (path: string, body: unknown) => Promise<{ ok?: boolean; message?: string; error?: string }>
  log?: (message: string, fields?: Record<string, string | number | boolean | undefined>) => void
}

const ROUTE = '/api/dsh-remote-dafeiyu/image/paste'
const MAX_BYTES = 20 * 1024 * 1024

/** 从剪贴板/拖拽事件里取第一张图片文件；没有返回 undefined。 */
export function firstImageFile(files: ArrayLike<File> | undefined | null): File | undefined {
  if (!files) return undefined
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index]
    if (file && typeof file.type === 'string' && file.type.startsWith('image/')) return file
  }
  return undefined
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result ?? '')
      const at = result.indexOf(',')
      resolve(at >= 0 ? result.slice(at + 1) : result)
    }
    reader.onerror = () => reject(reader.error ?? new Error('读文件失败'))
    reader.readAsDataURL(file)
  })
}

/** 一个自带的轻提示（不依赖宿主 UI，也不会因为宿主改版而炸）。 */
function mountToast(doc: Document): (text: string, tone?: 'info' | 'error') => void {
  const host = doc.createElement('div')
  host.id = 'dafeiyu-image-paste-toast'
  host.style.cssText = [
    'position:fixed',
    'right:18px',
    'bottom:18px',
    'z-index:2147483000',
    'display:flex',
    'flex-direction:column',
    'gap:8px',
    'pointer-events:none',
  ].join(';')
  doc.body.appendChild(host)
  return (text: string, tone: 'info' | 'error' = 'info'): void => {
    const item = doc.createElement('div')
    item.textContent = text
    const color = tone === 'error' ? '#ff8a80' : '#8ee7a8'
    item.style.cssText = [
      'max-width:360px',
      'padding:8px 12px',
      'border-radius:8px',
      'font-size:13px',
      'line-height:1.4',
      'color:' + color,
      'background:rgba(20,26,36,.92)',
      'border:1px solid ' + (tone === 'error' ? '#7a2b2b' : '#2c5a3d'),
      'box-shadow:0 6px 20px rgba(0,0,0,.35)',
      'transition:opacity .25s ease',
    ].join(';')
    host.appendChild(item)
    setTimeout(() => {
      item.style.opacity = '0'
      setTimeout(() => item.remove(), 300)
    }, tone === 'error' ? 6000 : 3500)
  }
}

/** 装上监听；返回卸载函数。 */
export function installImagePaste(deps: ImagePasteDeps): () => void {
  /**
   * 真机以外（单测的假 DOM / 别的宿主页面）可能没有 document、没有 body、
   * 或者 body 不能 appendChild。这一层**一律安静退出**：贴图只是锦上添花，
   * 它抛一次会让客户端的 console.error 计数变红（那正是"降级 vs 故障"的判据）。
   */
  let doc: Document | undefined
  let toast: (text: string, tone?: 'info' | 'error') => void = () => undefined
  try {
    doc = (globalThis as { document?: Document }).document
    if (!doc || typeof doc.addEventListener !== 'function' || !doc.body || typeof doc.createElement !== 'function') {
      return () => undefined
    }
    toast = mountToast(doc)
  } catch {
    return () => undefined
  }
  const page = doc
  let busy = false

  const handle = async (file: File): Promise<void> => {
    if (busy) return
    const sessionId = deps.getCurrentSession()
    if (!sessionId) {
      toast('没认出当前会话：先选一条会话再贴图', 'error')
      return
    }
    if (file.size > MAX_BYTES) {
      toast('这张图超过 20MB，识图收不了', 'error')
      return
    }
    busy = true
    toast('图片已拦下，识别中…（大图要十几秒）')
    try {
      const imageBase64 = await fileToBase64(file)
      const answer = await deps.post(ROUTE, { sessionId, imageBase64, mime: file.type || 'image/png' })
      if (answer?.ok) {
        toast(answer.message ?? '已识别并发到当前会话')
        deps.log?.('client image paste sent', { sessionId, bytes: file.size })
      } else {
        toast('识图发送失败：' + String(answer?.error ?? answer?.message ?? '未知错误'), 'error')
      }
    } catch (error) {
      toast('识图发送失败：' + String((error as Error)?.message ?? error), 'error')
    } finally {
      busy = false
    }
  }

  const onPaste = (event: Event): void => {
    const clipboard = (event as ClipboardEvent).clipboardData
    if (!clipboard) return
    const file = firstImageFile(clipboard.files)
    if (!file) return
    // 有图才拦：纯文本粘贴必须原样交给宿主。
    event.preventDefault()
    event.stopPropagation()
    void handle(file)
  }

  const onDrop = (event: Event): void => {
    const data = (event as DragEvent).dataTransfer
    if (!data) return
    const file = firstImageFile(data.files)
    if (!file) return
    event.preventDefault()
    event.stopPropagation()
    void handle(file)
  }

  const onDragOver = (event: Event): void => {
    const data = (event as DragEvent).dataTransfer
    if (!data) return
    // 不带这一句，浏览器不会把 drop 交给我们（默认行为是「不允许放置」）。
    if (Array.from(data.types ?? []).includes('Files')) event.preventDefault()
  }

  page.addEventListener('paste', onPaste, true)
  page.addEventListener('drop', onDrop, true)
  page.addEventListener('dragover', onDragOver, true)

  return () => {
    page.removeEventListener('paste', onPaste, true)
    page.removeEventListener('drop', onDrop, true)
    page.removeEventListener('dragover', onDragOver, true)
    try {
      page.getElementById('dafeiyu-image-paste-toast')?.remove()
    } catch {
      /* 页面可能已经卸载 */
    }
  }
}
