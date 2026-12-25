/**
 * 群面板三栏列宽计算（2026-12-25 用户：支持侧栏、主区域宽度拉伸）。
 *
 * 这里只放纯函数，方便单测；DOM 拖拽接线在 groups-panel.ts。
 * 默认宽度与 CSS clamp 对齐：左 184~224（19vw），右 206~248（21vw），中间 minmax(0,1fr)。
 * 用户拖过之后按 px 记住左右两栏宽度；中栏拿剩余，且至少保留 COL_MIN_MAIN（360px）。
 */
export const COL_MIN_LEFT = 168
export const COL_MAX_LEFT = 360
export const COL_MIN_RIGHT = 190
export const COL_MAX_RIGHT = 420
export const COL_MIN_MAIN = 360

export interface ColumnPrefs {
  left?: number | null
  right?: number | null
}

export interface ColumnWidths {
  left: number
  right: number
}

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value))

const finiteOr = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback

/** 未拖动过的默认宽度（对齐 CSS clamp(184px,19vw,224px) 与 clamp(206px,21vw,248px)）。 */
export function defaultColumnWidths(viewportW: number): ColumnWidths {
  const vw = Number.isFinite(viewportW) && viewportW > 0 ? viewportW : 1180
  return {
    left: Math.round(clamp(vw * 0.19, 184, 224)),
    right: Math.round(clamp(vw * 0.21, 206, 248)),
  }
}

/**
 * 把偏好宽度换算成当前面板可用的有效宽度：
 * - 各自的硬上下限（防止拖成 0 或把聊天挤没）；
 * - 面板变窄时左右两栏按各自可让出的余量比例收缩，保证中栏 >= COL_MIN_MAIN。
 */
export function effectiveColumnWidths(
  prefs: ColumnPrefs,
  viewportW: number,
  bodyW: number,
  railVisible = true,
): ColumnWidths {
  const def = defaultColumnWidths(viewportW)
  let left = clamp(finiteOr(prefs.left, def.left), COL_MIN_LEFT, COL_MAX_LEFT)
  let right = clamp(finiteOr(prefs.right, def.right), COL_MIN_RIGHT, COL_MAX_RIGHT)
  const bw = Number.isFinite(bodyW) && bodyW > 0 ? bodyW : 0
  if (bw > 0 && !railVisible) {
    // 公告/成员/设置页右栏收起：左栏只和中栏抢宽度，不被已隐藏的右栏宽度拖累。
    const maxLeft = Math.max(COL_MIN_LEFT, Math.min(COL_MAX_LEFT, bw - COL_MIN_MAIN))
    left = clamp(left, COL_MIN_LEFT, maxLeft)
    return { left, right }
  }
  if (bw > 0 && left + right + COL_MIN_MAIN > bw) {
    const room = Math.max(0, bw - COL_MIN_MAIN - COL_MIN_LEFT - COL_MIN_RIGHT)
    const leftExtra = left - COL_MIN_LEFT
    const rightExtra = right - COL_MIN_RIGHT
    const totalExtra = leftExtra + rightExtra
    if (totalExtra > 0) {
      const keep = Math.min(totalExtra, room)
      const leftKeep = Math.round(keep * (leftExtra / totalExtra))
      const rightKeep = keep - leftKeep
      left = COL_MIN_LEFT + Math.min(leftExtra, leftKeep)
      right = COL_MIN_RIGHT + Math.min(rightExtra, rightKeep)
    }
  }
  return { left, right }
}

/**
 * 拖动某条分隔线后该侧栏的新宽度。
 * deltaX 是相对按下位置的屏幕水平位移（向右为正）：
 * - 拖左分隔线：向右 => 左栏变宽；
 * - 拖右分隔线：向左 => 右栏变宽（right = start.right - deltaX）。
 * 同时保证中栏 >= COL_MIN_MAIN。
 */
export function resizedColumn(
  which: 'left' | 'right',
  start: ColumnWidths,
  bodyW: number,
  deltaX: number,
): number {
  const bw = Number.isFinite(bodyW) && bodyW > 0 ? bodyW : 0
  const dx = Number.isFinite(deltaX) ? deltaX : 0
  if (which === 'left') {
    const maxByMain = bw > 0 ? bw - start.right - COL_MIN_MAIN : COL_MAX_LEFT
    const max = Math.max(COL_MIN_LEFT, Math.min(COL_MAX_LEFT, maxByMain))
    return Math.round(clamp(start.left + dx, COL_MIN_LEFT, max))
  }
  const maxByMain = bw > 0 ? bw - start.left - COL_MIN_MAIN : COL_MAX_RIGHT
  const max = Math.max(COL_MIN_RIGHT, Math.min(COL_MAX_RIGHT, maxByMain))
  return Math.round(clamp(start.right - dx, COL_MIN_RIGHT, max))
}
