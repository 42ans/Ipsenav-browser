/** 契约里的错误码。 */
export const Codes = {
  TARGET_GONE: 'TARGET_GONE',
  TIMEOUT: 'TIMEOUT',
  FOCUS_LOST: 'FOCUS_LOST',
  NAVIGATION_INTERRUPTED: 'NAVIGATION_INTERRUPTED',
  DIALOG_BLOCKING: 'DIALOG_BLOCKING',
  EVAL_ERROR: 'EVAL_ERROR',
  UNSUPPORTED: 'UNSUPPORTED',
  CONTAINER_ERROR: 'CONTAINER_ERROR',
  SESSION_LOST: 'SESSION_LOST',
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  TARGET_NOT_FOUND: 'TARGET_NOT_FOUND',
  TARGET_AMBIGUOUS: 'TARGET_AMBIGUOUS',
  ASSERTION_FAILED: 'ASSERTION_FAILED',
  LLM_ERROR: 'LLM_ERROR',
  PROFILE_BUSY: 'PROFILE_BUSY',
  STALE_REVISION: 'STALE_REVISION',
  SECRET_MISSING: 'SECRET_MISSING',
  CONFIG_INVALID: 'CONFIG_INVALID',
};

export class IpsenavError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'IpsenavError';
    this.code = code;
    this.extra = extra;
  }

  toJSON() {
    return { ok: false, code: this.code, message: this.message, ...this.extra };
  }
}

/** 把任意异常归一成契约错误对象。 */
export function normalizeError(error, step) {
  if (error instanceof IpsenavError) {
    return { ok: false, code: error.code, message: error.message, ...step !== undefined ? { step } : {}, ...error.extra };
  }
  return {
    ok: false,
    code: Codes.CONTAINER_ERROR,
    message: error?.message ?? String(error),
    ...(step !== undefined ? { step } : {}),
  };
}
