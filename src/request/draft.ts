/**
 * request/draft —— 「顺手落地初版」的骨架模板。
 *
 * 只给骨架，不给成品：目录树 + 关键函数签名占位 + TODO 清单。
 * 明确不含效果打磨/性能/边界（规格 §6）；验收版（跑闭环）本期不做，
 * 因为 selfloop 已经被证伪，拿它冒充验收就是骗人。
 */
import type { SectionMap } from './types.js'

const FENCE = '```'

export function skeletonTemplate(requirement: string, sections: SectionMap): string {
  const title = requirement.trim().replace(/\s+/g, ' ').slice(0, 40) || '未命名需求'
  const lines: string[] = []
  lines.push('# 初版骨架 · ' + title)
  lines.push('')
  lines.push('> 判据：能启动、看得到最粗的结果、需求书每一节都能落到具体文件/函数。')
  lines.push('> 不含：效果打磨、性能优化、边界处理、验收级质量。')
  lines.push('')
  lines.push('## 一、目录与文件')
  lines.push('')
  lines.push(FENCE + 'text')
  lines.push('（谁建这个骨架谁填：主入口 + 数据 + 渲染/逻辑 三段就够）')
  lines.push(FENCE)
  lines.push('')
  lines.push('## 二、关键函数签名')
  lines.push('')
  lines.push(FENCE + 'text')
  lines.push('（每个签名后面标 TODO 或 已实现；签名先定死，实现可以空）')
  lines.push(FENCE)
  lines.push('')
  lines.push('## 三、占位实现清单')
  lines.push('')
  lines.push('- [ ] 主路径能跑通（哪怕所有参数写死）')
  lines.push('- [ ] 能看到最粗的结果（日志/画面/接口返回任一种）')
  lines.push('- [ ] 需求书第 3 节「范围」里每个文件都存在')
  lines.push('')
  lines.push('## 四、TODO')
  lines.push('')
  const scope = String(sections.s3 ?? '').trim()
  if (scope !== '') {
    for (const line of scope.split(/\r?\n/).slice(0, 10)) {
      const trimmed = line.trim()
      if (trimmed === '' || /^[-*]\s*$/.test(trimmed)) continue
      lines.push('- [ ] ' + trimmed.replace(/^[-*]\s+/, ''))
    }
  } else {
    lines.push('- [ ] （需求书第 3 节为空，先补范围）')
  }
  lines.push('')
  return lines.join('\n')
}
