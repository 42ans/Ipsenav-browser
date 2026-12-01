/**
 * 项目身份的唯一来源。
 *
 * 名字收口在这里：包名、命令、环境变量前缀、状态目录、锁文件、隔离世界名、桌面名前缀。
 * 其它模块一律引用常量，不再写字面量——下次改名只动这一个文件和 package.json。
 *
 * 0.17.0 起只认新名：旧环境变量前缀、旧状态目录、旧锁文件、旧类名别名都已移除（见
 * docs/04-decisions.md D23）。旧名残留只出现在历史文档里，不再参与任何运行时判断。
 */

export const NAME = 'ipsenav';
export const TITLE = 'Ipsenav';

export const ENV_PREFIX = 'IPSENAV';

export const STATE_DIR_NAME = '.ipsenav';

export const LOCK_FILE = '.ipsenav.lock';

/** 隔离世界的名字（页面主世界看不到，但同一会话内必须唯一且稳定）。 */
export const WORLD_NAME = 'ipsenav';
/** 隔离桌面名前缀（带 pid + 随机后缀，避免在枚举里显眼、也避免撞名）。 */
export const DESKTOP_PREFIX = 'ipsenav';
/** 桌面宿主读取的启动配置文件名（写在一次性 profile 目录里）。 */
export const LAUNCH_FILE = 'ipsenav-launch.json';

/**
 * 读一个本项目环境变量。空字符串按"没设置"处理。
 *
 * @param {string} suffix 不含前缀的名字，如 `HOME`、`LLM_API_KEY`
 * @param {Record<string, string|undefined>} [source] 默认 process.env（测试可注入）
 * @returns {string|undefined}
 */
export function env(suffix, source = process.env) {
  const value = source[`${ENV_PREFIX}_${suffix}`];
  return value !== undefined && value !== '' ? value : undefined;
}

/** 报错/帮助里展示的变量名。 */
export function envLabel(suffix) {
  return `${ENV_PREFIX}_${suffix}`;
}
