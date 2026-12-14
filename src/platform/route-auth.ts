/**
 * 浏览器面路由的准入声明（DSH 0.3.0-rc.1 起）。
 *
 * 新版 `@deepseek-ai/dsh-host-webserver` 的 `register` 增加了
 * `auth: 'anonymous' | 'required' | 'deny'`，**缺省是 'required'**：
 * 没有准入 peer 的请求会被回 503/401。我们的设置页、群聊面板、状态栏 pill、
 * 静态图与 SSE 全是浏览器直接打的本机回环接口，必须显式声明 `auth: 'anonymous'`，
 * 否则升级后整页 401 / Failed to fetch。
 * （官方迁移指引：docs/upgrade-guide/v0.2.2-rc.2/connection-page-peer/guide.zh.md
 *   ——「此前公开的 handler、resource、回退与 upgrade 需要显式声明匿名」。）
 *
 * 匿名不等于裸奔：每条浏览器路由仍自带 Host 回环 + Origin（只认宿主自己或缺席）
 * + CORS 三道自检，写路由另要 `x-drc-pair`。这里只补准入那一笔，不改任何 handler。
 *
 * 本仓当前**没有**只给内部/可信进程用、且自带 peer 凭据的路由；本机 agent 用的
 * `/plugins/dafeiyu-groups/agent-*` 靠 curl 调用，拿不到 peer，归在浏览器面同一档
 * （仍是回环 + `x-drc-pair`，与升级前的姿态逐字一致）。
 */
export type WebAuthPolicy = 'anonymous' | 'required' | 'deny'

/**
 * 给一条浏览器路由补上 `auth: 'anonymous'`。
 *
 * 为什么用函数而不是到处手写常量：让「哪些路由是浏览器面」有一个可 grep 的单一
 * 标记，判据（`tests/route-auth-212.test.ts`）按真实注册记录逐条比对，漏一条就红。
 */
export function browserRoute<T extends { kind: 'exact'; path: string; handler: unknown }>(
  route: T,
): T & { auth: 'anonymous' } {
  return { ...route, auth: 'anonymous' as const }
}
