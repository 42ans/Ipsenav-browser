/**
 * act 结果的两种失败形状：步骤失败在 steps[]，恢复守卫的 SESSION_LOST 在顶层。
 * 只读工具只能用前者来判因；后者只有 executed:0 时才能安全重发。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  actFailureMessage,
  sessionRecoveredBeforeStep,
} from '../plugins/dsh-plugin-ipsenav-browser/act-result.js'

test('act 结果：顶层 error 也保留真实原因', () => {
  assert.equal(
    actFailureMessage({ ok: false, steps: [], error: { code: 'SESSION_LOST', message: '浏览器在步骤执行前中断' } }, '兜底'),
    '浏览器在步骤执行前中断',
  )
  assert.equal(actFailureMessage({ ok: false, steps: [] }, '兜底'), '兜底')
})

test('act 结果：只有未执行任何步骤且 recovered:true 的中断才可安全重试', () => {
  const error = { code: 'SESSION_LOST', recovered: true, message: '步骤未执行' }
  assert.equal(sessionRecoveredBeforeStep({ ok: false, executed: 0, steps: [], error }), error)
  assert.equal(sessionRecoveredBeforeStep({ ok: false, executed: 1, steps: [], error }), null)
  assert.equal(sessionRecoveredBeforeStep({ ok: false, executed: 0, error }), null, '没有 steps 数组不是已观察的恢复形状')
  assert.equal(
    sessionRecoveredBeforeStep({ ok: false, executed: 0, steps: [{ ok: false }], error }),
    null,
    '有步骤记录时不能当“步骤未执行”',
  )
  assert.equal(sessionRecoveredBeforeStep({ ok: true, executed: 0, error }), null)
})
