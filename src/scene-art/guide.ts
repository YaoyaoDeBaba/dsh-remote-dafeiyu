import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { SceneGuideTopic } from './types.js'

export const SCENE_GUIDE_FILES: Record<SceneGuideTopic, string> = {
  overview: 'SKILL.md',
  workflow: path.join('references', 'workflow.md'),
  xyq: path.join('references', 'xyq.md'),
  transfer: path.join('references', 'transfer.md'),
}

const FALLBACK = [
  '# scene-art-feedback（兜底说明）',
  '',
  '场景美术回改工作流：固定游戏机位原帧 → 小云雀同源氛围图选型 → 3D 场景回改 → 复拍验收。',
  '工具：scene_art_capture（R5/8986 专用采集 before/control/after）、scene_art_workflow（plan/attach/review/draft/check）、scene_art_guide。',
  '边界：plan 只列清单不提交任务；attach 只登记已下载原件；draft 只生成 pending 的 decision.json；check 只校验证据；不自动生图、不自动批准、不改主干、不发布。',
  '完整说明在插件 assets/skills/scene-art-feedback/（SKILL.md、references/、scripts/）。',
].join('\n')

export function readSceneArtGuide(assetsRoot: string, topic: SceneGuideTopic = 'overview'): string {
  try {
    const file = path.join(assetsRoot, SCENE_GUIDE_FILES[topic])
    if (existsSync(file)) {
      const text = readFileSync(file, 'utf8')
      if (text.trim() !== '') return text
    }
  } catch {
    /* 走兜底 */
  }
  return FALLBACK
}
