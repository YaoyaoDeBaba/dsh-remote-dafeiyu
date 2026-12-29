export const SCENE_WORKFLOW_ACTIONS = ['plan', 'draft', 'attach', 'review', 'check'] as const
export type SceneWorkflowAction = (typeof SCENE_WORKFLOW_ACTIONS)[number]

export const SCENE_CAPTURE_ACTIONS = ['before', 'control', 'after'] as const
export type SceneCaptureAction = (typeof SCENE_CAPTURE_ACTIONS)[number]

export const SCENE_GUIDE_TOPICS = ['overview', 'workflow', 'xyq', 'transfer'] as const
export type SceneGuideTopic = (typeof SCENE_GUIDE_TOPICS)[number]

export interface SceneArtProcessResult {
  ok: boolean
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut?: boolean
}

/** 平台端口：所有子进程只允许在适配器里创建；域核心不直接 import child_process。 */
export interface SceneArtPort {
  runWorkflow(args: string[], timeoutMs?: number): Promise<SceneArtProcessResult>
  runCapture(args: string[], timeoutMs?: number): Promise<SceneArtProcessResult>
}
