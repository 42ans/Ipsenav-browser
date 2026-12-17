/**
 * `Session.act` 的失败形状有两种：
 *
 * - 某一步失败：`steps[]` 里有 `ok:false` 的条目和该步的 error；
 * - 浏览器在步骤执行前断开并已自愈：`steps` 为空，顶层 error 是 SESSION_LOST，
 *   且 `executed:0` / `recovered:true`。这一步没有执行，调用方可以安全重发。
 *
 * 只读工具（webfetch / search）的导航是幂等读取，收到第二种结果后可以显式重试一次。
 *
 * License: GPL-3.0-or-later
 * Copyright (C) 2026 42ANS WORKSHOP
 */

/** 如果是「浏览器在步骤执行前中断后已恢复」，返回那个 error；否则返回 null。 */
export function sessionRecoveredBeforeStep(result) {
  if (!result || result.ok !== false || result.executed !== 0) return null
  if (!Array.isArray(result.steps) || result.steps.length !== 0) return null
  const error = result.error
  if (error?.code !== 'SESSION_LOST' || error?.recovered !== true) return null
  return error
}

/** 取 act 结果的真实失败原因。恢复守卫把 error 放在顶层，步骤失败才放在 steps[]。 */
export function actFailureMessage(result, fallback = '操作失败') {
  const failedStep = Array.isArray(result?.steps)
    ? result.steps.find((step) => step?.ok === false)
    : null
  return failedStep?.error?.message ?? result?.error?.message ?? fallback
}
