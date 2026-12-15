/**
 * 重启后连不上（2026-12-15 用户缺陷）。
 *
 * 现场：DSH 重启后投递到 codex 成员，消息进了线程但 turn/start 长时间不返回，
 * 用户侧看起来就是「连不上」。实测那次等了 7 分 54 秒才完成。
 *
 * 修法：turn/start 用 20s 短超时，超时（没应答）就补 resume 再试一次；
 * 明确报错（thread not found）仍然交给外层 F2，不在这里重复 resume。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../../src/codex/transport.ts', import.meta.url))

test('重启自愈：turn/start 用 20s 短超时（不是干等 60s）', () => {
  const body = readFileSync(SRC, 'utf8')
  assert.match(body, /const turnTimeoutMs = 20_000/)
})

test('重启自愈：只对超时重试，明确报错不重复 resume（避免顶掉 F2）', () => {
  const body = readFileSync(SRC, 'utf8')
  assert.match(body, /looksStale = \/timeout\|timed out\|ETIMEDOUT\|超时\|no response\|未响应\/i/)
  // thread-not-found 不该出现在重试条件里
  const line = body.split('\n').find((one) => one.includes('looksStale =')) ?? ''
  assert.ok(!/not\.\*found/.test(line), 'thread not found 不该进重试条件：' + line)
})

test('重启自愈：等待期间向群记录发进度（别让用户干等）', () => {
  const body = readFileSync(SRC, 'utf8')
  assert.match(body, /onDeliveryState\?\.\(bucketKey, \{/)
  assert.match(body, /正在重新接入（自动恢复中）/)
})
