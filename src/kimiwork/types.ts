/**
 * kimiwork/types —— Kimi Work（Moonshot）外部成员的常量（2026-12-25）。
 *
 * 成员契约沿用 CLI 外部成员：kind:'codex' + codex.agent:'kimiwork' + transport:'cli'。
 * 引擎走本机 Kimi Work 自带的 Daimon CLI（D:/KimiData/daimon-bundle/bin/kimi-daimon.cmd）的
 * 非交互 prompt 模式；凭据从 Kimi Work 桌面端生成的 daimon config.json 动态派生到隔离 share 目录，
 * 不复用桌面端 main agent 的锁与状态目录（否则会和桌面端 runner.lock / state-root.lock 冲突）。
 */

export const KIMIWORK_AGENT = 'kimiwork' as const
export const KIMIWORK_LABEL = 'KimiWork'
export const KIMIWORK_DEFAULT_MODEL = 'k3d2-flash'
export const KIMIWORK_DEFAULT_EFFORT = 'high'
export const KIMIWORK_EFFORTS: string[] = ['low', 'high', 'max']
export const KIMIWORK_MODELS: Array<{ id: string; label?: string }> = [
  { id: 'k3d2-flash', label: 'K3.2 Flash（默认）' },
  { id: 'k3d1-agent', label: 'K3.1 Pro' },
  { id: 'k3-agent', label: 'K3 Agent' },
  { id: 'k2d8-preview', label: 'K2.8 Preview' },
]
export const KIMIWORK_INSTALL_HINT =
  '需要本机安装并登录 Kimi Work（D:/kimiwork/Kimi.exe；CLI 位于 D:/KimiData/daimon-bundle/bin/kimi-daimon.cmd，凭据位于 D:/KimiData/daimon-share/daimon/config.json）。路径不同可设 KIMIWORK_DAIMON_BIN / KIMIWORK_NODE_BIN / KIMIWORK_BASE_CONFIG / KIMIWORK_SHARE_DIR'
export const KIMIWORK_LOGIN_HINT =
  '打开 Kimi Work 桌面端确认已登录（会更新 daimon-share/daimon/config.json 的凭据与 API key）；若日志显示 daemon lock conflict 或 401，请确认未把 KIMIWORK_SHARE_DIR 指到桌面端正在使用的 daimon-share 目录'
