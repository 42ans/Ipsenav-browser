/**
 * 状态目录里的 config.json：用户可编辑的持久配置。
 *
 * 首次使用时会写入默认值；已有配置只补缺失的 profileHome，不覆盖用户设置。
 * 运行时的 Chrome 登记字段（mode / chromePath 等）也保存在这里，写入时合并。
 */

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { STATE_DIR_NAME } from './identity.js';
import { Codes, IpsenavError } from './errors.js';
import { BROWSER_MODES, isValidBrowserMode } from './browser-mode.js';

export const CONFIG_FILE_NAME = 'config.json';

/** 默认 profile 根：当前主目录下的 .ipsenav/profiles。 */
export function defaultProfileHome(homeDir) {
  return path.join(homeDir, STATE_DIR_NAME, 'profiles');
}

export function configFileIn(stateDir) {
  return path.join(stateDir, CONFIG_FILE_NAME);
}

function invalidConfig(file, detail) {
  return new IpsenavError(
    Codes.CONFIG_INVALID,
    `配置文件无法使用: ${file}（${detail}）。修正该文件或删除后重试。`,
  );
}

function parseConfig(text, file) {
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw invalidConfig(file, `不是合法 JSON：${error.message}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalidConfig(file, '顶层必须是 JSON 对象');
  }
  return value;
}

function writeConfig(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/**
 * 读取配置；文件不存在时以默认值创建。缺少 profileHome 的旧配置会补上默认值。
 * @returns {{file: string, value: Record<string, any>, created: boolean}}
 */
export function ensureConfig({ stateDir, homeDir }) {
  const file = configFileIn(stateDir);
  let text = null;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw invalidConfig(file, error.message);
  }

  if (text === null) {
    const value = { profileHome: defaultProfileHome(homeDir) };
    try {
      writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
      return { file, value, created: true };
    } catch (error) {
      if (error.code !== 'EEXIST') throw invalidConfig(file, `无法创建：${error.message}`);
      text = readFileSync(file, 'utf8');
    }
  }

  const value = parseConfig(text, file);
  let changed = false;
  if (value.browser_mode !== undefined && value.browser_mode !== '' && !isValidBrowserMode(value.browser_mode)) {
    throw invalidConfig(file, `browser_mode 只能是 ${BROWSER_MODES.join(' / ')}`);
  }
  const profileHome = value.profileHome;
  if (profileHome === undefined || profileHome === '') {
    value.profileHome = defaultProfileHome(homeDir);
    changed = true;
  } else if (typeof profileHome !== 'string' || !profileHome.trim()) {
    throw invalidConfig(file, 'profileHome 必须是非空字符串');
  }
  if (changed) writeConfig(file, value);
  return { file, value, created: false };
}

/** 合并写入配置字段，保留已有的 profileHome 与其它未知字段。 */
export function updateConfig({ stateDir, homeDir }, patch) {
  const { file, value } = ensureConfig({ stateDir, homeDir });
  const next = { ...value, ...patch };
  writeConfig(file, next);
  return next;
}
