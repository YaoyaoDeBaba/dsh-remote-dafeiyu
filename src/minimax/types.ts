/**
 * minimax/types —— MiniMax Code（mcode CLI）外部成员的常量（2026-12-10，206）。
 *
 * 冻结契约 206#1：成员仍是 kind:'codex' + codex.agent:'minimax'；
 * 默认模型 minimax/MiniMax-M4、推理档位 max（可经 group_agent_policy 覆盖）。
 */

export const MINIMAX_AGENT = 'minimax' as const
export const MINIMAX_LABEL = 'MiniMax'
export const MINIMAX_DEFAULT_MODEL = 'minimax/MiniMax-M4'
export const MINIMAX_DEFAULT_EFFORT = 'max'
/** mcode 的模型自报档位（chunk-7FS4PAHJ：low/medium/high/xhigh/max）。 */
export const MINIMAX_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
export const MINIMAX_MODELS = [
  { id: 'minimax/MiniMax-M4', label: 'MiniMax M4' },
  { id: 'minimax/MiniMax-M3', label: 'MiniMax M3' },
  { id: 'minimax/MiniMax-M2', label: 'MiniMax M2' },
]
export const MINIMAX_INSTALL_HINT = '安装：npm i -g @minimax-ai/code（命令 mcode）；登录：mcode login（未登录时投递报永久失败，不重试）'
