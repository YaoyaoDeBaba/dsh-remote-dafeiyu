/**
 * toolbox/catalog —— 「本对话可用工具」面板的分组目录（单一真源）。
 *
 * 这些工具由兄弟插件注册（dev-kit：jyc-motion / openbone / sprite；vision：识图；
 * 本体：websearch / 网页版 AI），本体不 import 它们，只按工具名做按会话遮罩。
 * 新增/改名工具时改这里即可；分组顺序就是面板卡片顺序。
 */
export type ToolboxGate = 'tools' | 'skill' | 'cli-soft'

export interface ToolboxGroup {
  id: string
  label: string
  description: string
  icon: string
  /** tools=已注册工具可硬隐藏；skill=技能同名影子+提示词；cli-soft=仅提示词软开关 */
  gate: ToolboxGate
  tools: readonly string[]
  skills: readonly string[]
  /** 卡片右上角小徽标（例如 CLI·软） */
  badge?: string
}

export const TOOLBOX_GROUPS: readonly ToolboxGroup[] = Object.freeze([
  {
    id: 'skeletal',
    label: '骨骼动画制作',
    description: 'jyc-motion 骨骼动画流水线 + OpenBone 绑定/导出/渲染',
    icon: '🦴',
    gate: 'tools',
    tools: [
      'jyc_motion_guide',
      'jyc_motion_run',
      'openbone_autorig',
      'openbone_export',
      'openbone_import',
      'openbone_render',
      'openbone_summary',
      'openbone_validate',
    ],
    skills: [],
  },
  {
    id: 'sprite',
    label: '序列帧制作',
    description: 'sprite_* 精灵图流水线（含 sprite_t0143 自动序列帧）',
    icon: '🎞️',
    gate: 'tools',
    tools: [
      'sprite_prepare',
      'sprite_loop_scan',
      'sprite_probe_color',
      'sprite_key_preview',
      'sprite_key_apply',
      'sprite_measure',
      'sprite_scale_to',
      'sprite_get_anchor',
      'sprite_set_anchor',
      'sprite_cleanup',
      'sprite_export',
      'sprite_autotune',
      'sprite_batch',
      'sprite_auto',
      'sprite_match',
      'sprite_feature_fit',
      'sprite_silhouette_fit',
      'sprite_verify',
      'sprite_baseline',
      'sprite_guide',
      'sprite_t0143_doctor',
      'sprite_t0143_guide',
      'sprite_t0143_run',
      'sprite_t0143_verify',
    ],
    skills: ['dafeiyu-sprite'],
  },
  {
    id: 'blender-bob',
    label: '3D建模（Blender/Bob）',
    description: 'Blender 5.3 与 Bob（WSL CLI）建模/渲染；未注册为 DSH 工具，仅提示词软开关',
    icon: '🧊',
    gate: 'cli-soft',
    tools: [],
    skills: [],
    badge: 'CLI·软',
  },
  {
    id: 'scene',
    label: '游戏关卡场景制作',
    description: 'scene-art-feedback 美术回改（scene_art_* 工具）与 mainline-scene-design 关卡场景技能',
    icon: '🗺️',
    gate: 'tools',
    tools: ['scene_art_workflow', 'scene_art_capture', 'scene_art_guide'],
    skills: ['mainline-scene-design', 'scene-art-feedback'],
  },
  {
    id: 'vision',
    label: '识图',
    description: 'recognize_image / vision_guide：本地图片交给外挂视觉模型',
    icon: '👁️',
    gate: 'tools',
    tools: ['recognize_image', 'vision_guide'],
    skills: ['dafeiyu-vision'],
  },
  {
    id: 'research',
    label: '搜索/资料（含网页版 AI）',
    description: '联网搜索、论文/仓库检索 + 网页版豆包/Gemini 与网页生图',
    icon: '🔎',
    gate: 'tools',
    tools: [
      'web_search_fy',
      'paper_search',
      'paper_read',
      'repo_search',
      'websearch_guide',
      'web_ai_status',
      'web_ai_login',
      'web_image_gen',
    ],
    skills: ['dafeiyu-websearch'],
  },
])

const BY_ID = new Map(TOOLBOX_GROUPS.map((group) => [group.id, group]))

export function toolboxGroup(id: string): ToolboxGroup | undefined {
  return BY_ID.get(id)
}

export function toolboxGroupIds(): string[] {
  return TOOLBOX_GROUPS.map((group) => group.id)
}

/** 把任意输入收敛成「已知组 id、去重、按目录顺序」的关闭清单。 */
export function normalizeDisabled(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  const wanted = new Set(input.filter((item): item is string => typeof item === 'string'))
  return TOOLBOX_GROUPS.filter((group) => wanted.has(group.id)).map((group) => group.id)
}

/** 已关闭组里需要 deny 的工具名（含软组时为空；未知组忽略）。 */
export function toolsForDisabledGroups(disabled: readonly string[]): string[] {
  const off = new Set(disabled)
  const names: string[] = []
  for (const group of TOOLBOX_GROUPS) {
    if (off.has(group.id) && group.gate === 'tools') names.push(...group.tools)
  }
  return [...new Set(names)]
}

/** 已关闭组里需要做同名影子的技能名（只挑已有技能的组）。 */
export function skillsForDisabledGroups(disabled: readonly string[]): string[] {
  const off = new Set(disabled)
  const names: string[] = []
  for (const group of TOOLBOX_GROUPS) {
    if (off.has(group.id)) names.push(...group.skills)
  }
  return [...new Set(names)]
}

export function groupForTool(name: string): ToolboxGroup | undefined {
  return TOOLBOX_GROUPS.find((group) => group.tools.includes(name))
}

export function groupForSkill(name: string): ToolboxGroup | undefined {
  return TOOLBOX_GROUPS.find((group) => group.skills.includes(name))
}
