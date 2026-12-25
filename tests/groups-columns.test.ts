import test from 'node:test'
import assert from 'node:assert/strict'
import {
  COL_MIN_LEFT, COL_MAX_LEFT, COL_MIN_RIGHT, COL_MAX_RIGHT, COL_MIN_MAIN,
  defaultColumnWidths, effectiveColumnWidths, resizedColumn,
} from '../src/client/groups-columns.js'

test('默认列宽：跟 CSS clamp 同口径（左 19vw 184~224 / 右 21vw 206~248）', () => {
  assert.deepEqual(defaultColumnWidths(1006), { left: 191, right: 211 })
  assert.deepEqual(defaultColumnWidths(1440), { left: 224, right: 248 })
  assert.deepEqual(defaultColumnWidths(600), { left: 184, right: 206 })
  assert.deepEqual(defaultColumnWidths(Number.NaN), { left: 224, right: 248 })
})

test('有记住的列宽就按 px 用；非法值回落默认', () => {
  assert.deepEqual(effectiveColumnWidths({ left: 280, right: 330 }, 1006, 1006), { left: 280, right: 330 })
  assert.deepEqual(effectiveColumnWidths({ left: 5, right: 9999 }, 1006, 1006), { left: COL_MIN_LEFT, right: COL_MAX_RIGHT })
  assert.deepEqual(effectiveColumnWidths({ left: null, right: null }, 1006, 1006), { left: 191, right: 211 })
})

test('面板变窄：左右栏按余量收缩，中栏始终 >= COL_MIN_MAIN', () => {
  const out = effectiveColumnWidths({ left: 360, right: 420 }, 1006, 820)
  assert.equal(out.left + out.right + COL_MIN_MAIN, 820)
  assert.ok(out.left >= COL_MIN_LEFT && out.right >= COL_MIN_RIGHT)
  assert.ok(out.left < 360 && out.right < 420)
})

test('非聊天页右栏收起时，左栏不再被隐藏的右栏宽度拖累', () => {
  const withRail = effectiveColumnWidths({ left: 360, right: 420 }, 1006, 820, true)
  const noRail = effectiveColumnWidths({ left: 360, right: 420 }, 1006, 820, false)
  assert.ok(noRail.left > withRail.left)
  assert.equal(noRail.left, 360)
  assert.equal(noRail.right, 420, '右栏宽度偏好保留，切回聊天页仍按原偏好恢复')
})

test('拖左分隔线：向右左栏变宽，但不能把中栏挤到 360 以下，也不能超过左栏上限', () => {
  const start = { left: 200, right: 220 }
  assert.equal(resizedColumn('left', start, 1006, 40), 240)
  assert.equal(resizedColumn('left', start, 1006, -40), COL_MIN_LEFT)
  assert.equal(resizedColumn('left', start, 1006, 9999), COL_MAX_LEFT)
  assert.equal(resizedColumn('left', start, 760, 9999), 760 - 220 - COL_MIN_MAIN)
  assert.equal(resizedColumn('left', start, 700, 9999), COL_MIN_LEFT, '中栏下限和左栏下限冲突时，先保左栏自己的最小值')
})

test('拖右分隔线：向左向右栏变宽（right = start.right - dx），同样保中栏与上下限', () => {
  const start = { left: 200, right: 220 }
  assert.equal(resizedColumn('right', start, 1006, -50), 270)
  assert.equal(resizedColumn('right', start, 1006, 50), 190)
  assert.equal(resizedColumn('right', start, 1006, -9999), 420)
  assert.equal(resizedColumn('right', start, 760, -9999), 760 - 200 - COL_MIN_MAIN)
})
