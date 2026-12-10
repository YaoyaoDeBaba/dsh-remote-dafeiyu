/**
 * qoder/types —— Qoder CLI（qoder / qoderclicn）外部成员的常量（2026-12-10，206）。
 *
 * Qoder 的模型目录要登录后才能列（--list-models），所以这里不硬编码；
 * 默认模型留空 = 用 CLI 自己的默认，面板/工具可显式传 --model。
 */

export const QODER_AGENT = 'qoder' as const
export const QODER_LABEL = 'Qoder'
export const QODER_DEFAULT_MODEL = ''
export const QODER_DEFAULT_EFFORT = ''
/** Qoder 没有 --effort（只有 --reasoning-effort，口径未定）：不传、不枚举。 */
export const QODER_EFFORTS: string[] = []
export const QODER_MODELS: Array<{ id: string; label?: string }> = []
export const QODER_INSTALL_HINT = '安装：npm i -g @qoder-ai/qodercli（命令 qoder / qoderclicn）；登录：qoder login（未登录时投递报永久失败，不重试）'
