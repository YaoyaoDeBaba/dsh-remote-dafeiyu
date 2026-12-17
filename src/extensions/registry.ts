/**
 * extensions/registry — 可安装扩展的**白名单**（2026-11-16）。
 *
 * ## 为什么必须是白名单
 *
 * 设置页上那个「安装」按钮的真实动作是：往 profile 的 `package.json` 里写一条
 * `dependencies[包名] = git+URL#sha`，再跑 `pnpm install`。也就是说**点一下就执行一段
 * 远程代码**。所以路由只认这张表里的 `id`，永远不接受前端传来的 URL / 包名 / 分支：
 *
 * - 表里没有 → 直接拒（路由回 `不在白名单里：<id>`），**不看请求体里其余字段**；
 * - 每条都钉**固定 commit**（不是分支名）：分支会漂，一漂就等于"用户点安装、实际装到的
 *   是别人刚推上去的东西"，那是这个功能最不该有的性质；
 * - 加新扩展 = 在这里加一行 + 发版。白名单的改动走正常发版评审，不是运行期行为。
 *
 * ## 装机不构建
 *
 * 这些扩展包都把 `dist/bundle` 提交进了 git（见 `README.md` 构建段），所以「安装」只是
 * 写依赖 + 加 bundle + `pnpm install`，**不跑任何构建脚本**——这也是上面那条"钉 sha"
 * 能成立的前提：装到的东西就是仓库里那棵树。
 */

export interface ExtensionSpec {
  /** 稳定 id，前端与路由都用它（不是包名）。 */
  id: string
  /** npm 包名（写进 `dependencies` 与 `dsh.profile.bundles` 的那个键）。 */
  packageName: string
  /** 设置页上显示的名字。 */
  label: string
  /** 一句话说明（面板上名字下面那一行）。 */
  description: string
  /** git 仓库地址（`https://`，不带 `git+` 前缀；拼依赖时再加）。builtin 条目没有。 */
  gitUrl?: string
  /** 固定 sha。**不许写分支名 / tag**，理由见文件头。builtin 条目没有。 */
  commit?: string
  /**
   * 2026-12-17：内置扩展 —— 已经随大肥鱼插件本体装好（燃烧模式并入本体，旧「肥鱼自治」独立插件已撤）。
   * 面板上只展示「已启用（内置）」，没有安装/禁用/卸载按钮；动作路由对它一律回「已内置」。
   */
  builtin?: boolean
}

/**
 * 扩展条目：形象 + 燃烧模式（内置）+ 识图/小云雀 + 序列帧。
 *
 * 形象是房间协议（`src/client/rooms.ts`）的第一个住客，装上之后设置页多出「形象」那一栏。
 *
 * 2026-12-17：旧「肥鱼自治（Selfloop）」独立插件条目已撤 —— 闭环/自循环引擎早前并入大肥鱼插件本体
 * （`src/burn/`，0.9.0-dafeiyu.225 起叫「燃烧模式」）。这里换成**内置**的「燃烧模式」条目（builtin:true）：
 * 面板只展示「已启用（内置）」，不给安装/禁用/卸载；随本体一起发版，不单独装包。
 *
 * ⚠️ 可安装条目的 `commit` 必须是**该版本已发布的完整 40 位 sha**：从 UI 重装会按这条重新钉版本，
 * 写旧了就是"点安装把包降级"。
 */
export const EXTENSIONS: readonly ExtensionSpec[] = [
  {
    id: 'avatar',
    packageName: 'dsh-avatar-dafeiyu',
    label: '形象',
    description: '大肥鱼的形象包：设置页「形象」分栏（素材查看器）与桌面悬浮小鲸鱼。',
    gitUrl: 'https://github.com/YaoyaoDeBaba/dafeiyu-avatar',
    commit: '91def4e0df15a4c00c2ee09f8a5ad3a85c0b5308',
  },
  {
    // 2026-12-17：旧「肥鱼自治（Selfloop）」是旧骸（独立插件已并入大肥鱼本体，改叫「燃烧模式」）。
    // 换成内置条目：面板显示「燃烧模式 已启用（内置）」，没有安装按钮。
    id: 'burn',
    packageName: 'dsh-remote-dafeiyu',
    label: '燃烧模式',
    description: '大肥鱼插件内置的自循环引擎（原「肥鱼自治」selfloop）：在会话输入框下开启「燃烧模式」，发一条许愿就先跑 selfloop 流水线（准备 → 调查/双顾问 → 定稿 → 执行 → 自检 → 闭环 → 收尾）再交付；右下角有燃烧冲程悬浮窗。',
    builtin: true,
  },
  {
    id: 'vision',
    packageName: 'dsh-vision-dafeiyu',
    label: '肥鱼识图 / 小云雀',
    description: '识图（外挂视觉模型）与小云雀（生图/生视频 CLI）：两个设置分栏 + 悬浮快捷入口。',
    gitUrl: 'https://github.com/YaoyaoDeBaba/dafeiyu-vision',
    commit: '7f8d0fd7a755140feb9afb8b83d866c7e646637b',
  },
  {
    id: 'dev-kit',
    packageName: 'dsh-dev-kit-dafeiyu',
    label: '序列帧工具',
    description: '序列帧精灵图生成器：20 个 sprite_* 工具、工具页与配套 skill。',
    gitUrl: 'https://github.com/YaoyaoDeBaba/dafeiyu-dev-kit',
    commit: 'baf4e526ff4072bf52fc95111e50401ea726e966',
  },
]

/** 按 id 找白名单条目；找不到就是 undefined（调用方负责拒）。 */
export function findExtension(id: string | undefined | null): ExtensionSpec | undefined {
  const needle = typeof id === 'string' ? id.trim() : ''
  if (needle === '') return undefined
  return EXTENSIONS.find((spec) => spec.id === needle)
}

/**
 * 写进 `dependencies` 的那个值：`git+<url>#<sha>`。
 *
 * `git+` 前缀是 npm/pnpm 认 git 依赖的写法；profile 里现有的三条扩展依赖也都是这个形状
 * （见 `C:\Users\htsd\.dsh\profiles\desktop\package.json`）。
 */
export function dependencyOf(spec: ExtensionSpec): string {
  if (spec.builtin === true) throw new Error(spec.label + ' 已内置在大肥鱼插件里：没有可安装的依赖地址')
  if (!spec.gitUrl || !spec.commit) throw new Error('白名单条目 ' + spec.id + ' 缺 gitUrl/commit')
  return `git+${spec.gitUrl}#${spec.commit}`
}
