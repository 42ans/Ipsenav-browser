/**
 * Ipsenav 浏览器插件的设置页（DSH Web Client 半）。
 *
 * 注册在 Plugins 页的 `plugins.row.config` 槽：行页面负责标题、图标和面包屑，
 * 这里只画表单。字段都是 volatile：保存后立即生效，Host 不重挂插件；浏览器会话
 * 会按新设置重建（关闭旧的、下次调用时用新配置打开）。表单只在点「保存设置」时
 * 写入，离开页面即丢弃草稿。
 *
 * License: GPL-3.0-or-later
 * Copyright (C) 2026 42ANS WORKSHOP
 */

window.__ModuleLoader__.load({
  id: 'dsh-plugin-ipsenav-browser',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'ipsenav.browser'

    const ZH = {
      summary: '配置 Ipsenav 浏览器的核心路径、Profile 与默认行为。',
      intro: '设置保存在当前 Profile 的插件配置里。保存后立即生效，不需要重启插件；正在使用的浏览器会话会按新设置重建。',
      connection: '连接',
      connectionHint: '插件用哪个核心目录启动浏览器，以及会话默认使用哪个持久 Profile。',
      repoLabel: '核心目录（可选）',
      repoHint: '本机核心包（ipsenav-browser-core）所在目录的绝对路径。留空时自动使用随插件安装的 core，找不到再读 IPSENAV_DSH_REPO。',
      profileLabel: '默认 Profile',
      profileHint: '登录态、Cookie 与扩展数据保存在这个 Profile 里。留空时使用 IPSENAV_DSH_PROFILE，未设置时用 work。',
      mediaDirLabel: '截图与录屏目录',
      mediaDirHint: '绝对路径。留空时使用 IPSENAV_DSH_MEDIA_DIR，未设置时保存到系统临时目录下的 ipsenav-dsh。',
      behavior: '默认行为',
      behaviorHint: '单次 ipsenav_act 的超时，以及插件加载后是否先打开浏览器。',
      actTimeoutLabel: '动作超时',
      actTimeoutHint: '单次 ipsenav_act 的最长执行时间，10 到 600 秒，默认 180 秒。',
      seconds: '秒',
      openOnStartLabel: '加载插件时打开浏览器',
      openOnStartHint: '开启后，保存设置或加载插件时立即打开浏览器会话；关闭时等第一次工具调用。',
      save: '保存设置',
      saving: '保存中…',
      reset: '撤销修改',
      noChanges: '没有需要保存的修改。',
      saved: '已保存。新设置已生效，浏览器会话会按新设置重建。',
      saveFailed: '保存失败：DSH 拒绝了这些设置。请重试。',
      saveError: '保存失败：{message}',
      errorSummary: '有 {count} 项设置需要修正。',
      errorRepo: '请填写绝对路径，例如 D:\\tools\\ipsenav-browser-core。',
      errorMedia: '请填写绝对路径，例如 D:\\ipsenav-media。',
      errorTimeout: '请填写 10 到 600 之间的整数。',
      loading: '正在读取设置…',
      unavailable: '当前页面读不到这组设置。请回到插件行重新打开设置页。',
      readOnly: '当前配置不可写，这些控件只能查看。',
      licenseName: 'GPL-3.0-or-later',
      licenseNote: 'Ipsenav 以 GNU GPL v3 或更高版本发布；分支可以按 GPLv3 或任何更高版本再分发。',
      brand: '42ANS WORKSHOP',
    }

    const EN = {
      summary: 'Configure the Ipsenav Browser core path, profile, and default behavior.',
      intro: 'These settings are stored in the current profile\'s plugin configuration. Saving applies them immediately without restarting the plugin. The plugin rebuilds the running browser session to match: it reopens immediately when open-on-start is on, and on the next tool call otherwise.',
      connection: 'Connection',
      connectionHint: 'Which core directory the plugin uses to launch the browser, and which persistent profile the browser session uses by default.',
      repoLabel: 'Core directory (optional)',
      repoHint: 'Absolute path to the ipsenav-browser-core directory. Leave blank to use the core installed with this plugin, then IPSENAV_DSH_REPO.',
      profileLabel: 'Default profile',
      profileHint: 'Logins, cookies, and extension data persist in this profile. Leave blank to use IPSENAV_DSH_PROFILE or the work profile.',
      mediaDirLabel: 'Screenshot and recording folder',
      mediaDirHint: 'Absolute path. Leave blank to use IPSENAV_DSH_MEDIA_DIR or the system temporary directory.',
      behavior: 'Default behavior',
      behaviorHint: 'The timeout for ipsenav_act calls, and whether the plugin opens the browser when it loads.',
      actTimeoutLabel: 'Action timeout',
      actTimeoutHint: 'Maximum run time for one ipsenav_act call, 10 to 600 seconds, default 180.',
      seconds: 's',
      openOnStartLabel: 'Open the browser when the plugin loads',
      openOnStartHint: 'When on, saving settings or loading the plugin opens the browser session immediately. When off, the first tool call opens it.',
      save: 'Save settings',
      saving: 'Saving…',
      reset: 'Discard changes',
      noChanges: 'No changes to save.',
      saved: 'Saved. The new settings are active; the browser session will rebuild to match.',
      saveFailed: 'Couldn\'t save: the plugin host rejected these settings. Try again.',
      saveError: 'Couldn\'t save: {message}',
      errorSummary: 'Fix {count} of these settings.',
      errorRepo: 'Enter an absolute path, for example D:\\tools\\ipsenav-browser-core.',
      errorMedia: 'Enter an absolute path, for example D:\\ipsenav-media.',
      errorTimeout: 'Enter a whole number from 10 to 600.',
      loading: 'Reading settings…',
      unavailable: 'This page cannot read these settings. Reopen the settings page from the plugin row.',
      readOnly: 'This configuration is read-only, so these controls cannot change it.',
      licenseName: 'GPL-3.0-or-later',
      licenseNote: 'Ipsenav is released under the GNU GPL v3 or later; forks may be redistributed under GPLv3 or any later version.',
      brand: '42ANS WORKSHOP',
    }

    // 42ANS WORKSHOP 单行版，路径取自品牌资源 logo-horizontal.svg。
    const BRAND_MARK = "M200,60 L299,299 L60,200 L299,101 L200,340 L101,101 L340,200 L101,299 Z"
    const BRAND_WORD = "M219.05 21 L219.05 65.47 L228.95 65.47 L228.95 76.09 L219.05 76.09 L219.05 91 L205.76 91 L205.76 76.09 L174.49 76.09 L174.49 65.38 Q184.21 54.53 192.7 42.42 Q201.2 30.31 205.54 21 Z M187.42 65.47 L205.76 65.47 L205.76 39.8 Q203.59 43.87 199.55 49.65 Q195.5 55.44 187.42 65.47 Z M250.27 78.84 L279.96 78.84 L279.96 91 L233.41 91 L233.41 85.8 Q233.41 80.34 235.42 75.82 Q237.43 71.3 240.96 67.39 Q244.48 63.48 251.89 58.24 Q258.67 53.18 261.38 49.27 Q264.1 45.36 264.1 40.97 Q264.1 31.53 253.79 31.53 Q244.75 31.53 236.53 38.76 L236.53 25.74 Q245.7 19.83 257.14 19.83 Q267.62 19.83 273.72 25.18 Q279.82 30.54 279.82 39.93 Q279.82 45.18 278.06 49.4 Q276.3 53.63 272.95 57.33 Q269.61 61.04 262.24 66.24 Q255.15 71.3 252.71 74.05 Q250.27 76.81 250.27 78.84 Z M352.98 91 L336.71 91 L331.47 74.96 L306.02 74.96 L300.87 91 L284.69 91 L310.32 21 L327.85 21 Z M327.94 63.43 L319.99 39.17 Q319.22 36.86 318.9 33.07 L318.5 33.07 Q318.22 36.14 317.28 38.99 L309.28 63.43 Z M422.56 91 L407.29 91 L377.64 45.72 Q375.34 42.19 374.3 40.03 L374.07 40.03 Q374.48 43.64 374.48 51.19 L374.48 91 L360.33 91 L360.33 21 L376.6 21 L405.16 65.02 Q408.01 69.4 408.64 70.57 L408.87 70.57 Q408.42 68.04 408.42 60.9 L408.42 21 L422.56 21 Z M434.12 73.38 Q442.57 80.38 453.33 80.38 Q459.43 80.38 462.5 78.28 Q465.57 76.18 465.57 72.88 Q465.57 70.03 463.13 67.5 Q460.69 64.97 450.25 60.63 Q433.85 53.67 433.85 40.39 Q433.85 30.63 441.28 25.23 Q448.72 19.83 460.96 19.83 Q471.22 19.83 478.18 22.49 L478.18 36.5 Q471.13 31.71 461.69 31.71 Q456.17 31.71 452.87 33.72 Q449.58 35.73 449.58 39.12 Q449.58 41.83 451.84 44.11 Q454.09 46.4 463 50.28 Q473.44 54.76 477.35 59.73 Q481.25 64.7 481.25 71.57 Q481.25 81.65 474.11 86.93 Q466.97 92.22 453.82 92.22 Q441.8 92.22 434.12 88.33 Z"
    const BRAND_SUB = "M556.54 63.8 L549.87 87.6 L546.29 87.6 L541.49 70.45 Q541.17 69.29 541.11 67.99 L541.05 67.99 Q540.96 69.27 540.62 70.42 L535.78 87.6 L532.23 87.6 L525.33 63.8 L528.73 63.8 L533.58 81.78 Q533.9 82.99 533.96 84.22 L534.06 84.22 Q534.13 83.3 534.56 81.78 L539.71 63.8 L542.74 63.8 L547.65 81.92 Q547.9 82.81 548.05 84.19 L548.12 84.19 Q548.19 83.19 548.56 81.85 L553.23 63.8 Z M570.03 75.98 Q570.03 70.22 573.15 66.81 Q576.27 63.4 581.6 63.4 Q586.56 63.4 589.59 66.73 Q592.62 70.07 592.62 75.42 Q592.62 81.21 589.51 84.6 Q586.41 88 581.22 88 Q576.15 88 573.09 84.67 Q570.03 81.33 570.03 75.98 Z M573.26 75.74 Q573.26 80.06 575.46 82.66 Q577.67 85.26 581.22 85.26 Q585.03 85.26 587.2 82.77 Q589.38 80.27 589.38 75.78 Q589.38 71.18 587.25 68.67 Q585.12 66.17 581.42 66.17 Q577.78 66.17 575.52 68.81 Q573.26 71.45 573.26 75.74 Z M626.15 87.6 L622.52 87.6 L618.57 80.99 Q617.39 79.01 616.41 78.3 Q615.42 77.58 614.06 77.58 L611.84 77.58 L611.84 87.6 L608.77 87.6 L608.77 63.8 L616.02 63.8 Q619.5 63.8 621.46 65.47 Q623.43 67.15 623.43 70.16 Q623.43 75.11 618.14 76.58 L618.14 76.66 Q619.13 77.08 619.84 77.84 Q620.56 78.61 621.69 80.47 Z M611.84 66.49 L611.84 74.89 L615.47 74.89 Q617.58 74.89 618.89 73.66 Q620.2 72.43 620.2 70.44 Q620.2 68.58 619 67.53 Q617.81 66.49 615.52 66.49 Z M657.81 87.6 L653.6 87.6 L644.65 76.78 Q644.19 76.21 644.02 75.89 L643.95 75.89 L643.95 87.6 L640.87 87.6 L640.87 63.8 L643.95 63.8 L643.95 75 L644.02 75 Q644.29 74.59 644.65 74.13 L653.29 63.8 L657.08 63.8 L647.1 75.22 Z M671.3 83.13 Q672.39 84.08 674.22 84.7 Q676.05 85.31 677.69 85.31 Q682.7 85.31 682.7 81.75 Q682.7 80.75 682.17 79.95 Q681.63 79.15 680.69 78.53 Q679.75 77.92 677.17 76.64 Q673.59 74.86 672.45 73.33 Q671.32 71.81 671.32 69.84 Q671.32 66.87 673.7 65.14 Q676.08 63.4 679.71 63.4 Q683.26 63.4 684.92 64.26 L684.92 67.61 Q682.76 66.12 679.48 66.12 Q677.29 66.12 675.92 67.03 Q674.54 67.95 674.54 69.58 Q674.54 71.02 675.5 71.93 Q676.45 72.83 679.63 74.4 Q683.13 76.08 684.53 77.75 Q685.93 79.43 685.93 81.52 Q685.93 84.65 683.66 86.32 Q681.38 88 677.34 88 Q675.93 88 674.04 87.61 Q672.16 87.22 671.3 86.63 Z M720.32 87.6 L717.25 87.6 L717.25 76.88 L705.2 76.88 L705.2 87.6 L702.13 87.6 L702.13 63.8 L705.2 63.8 L705.2 74.14 L717.25 74.14 L717.25 63.8 L720.32 63.8 Z M736.49 75.98 Q736.49 70.22 739.61 66.81 Q742.73 63.4 748.06 63.4 Q753.02 63.4 756.05 66.73 Q759.08 70.07 759.08 75.42 Q759.08 81.21 755.97 84.6 Q752.87 88 747.68 88 Q742.61 88 739.55 84.67 Q736.49 81.33 736.49 75.98 Z M739.72 75.74 Q739.72 80.06 741.92 82.66 Q744.13 85.26 747.68 85.26 Q751.49 85.26 753.66 82.77 Q755.84 80.27 755.84 75.78 Q755.84 71.18 753.71 68.67 Q751.58 66.17 747.88 66.17 Q744.23 66.17 741.98 68.81 Q739.72 71.45 739.72 75.74 Z M778.3 78.7 L778.3 87.6 L775.23 87.6 L775.23 63.8 L781.99 63.8 Q785.85 63.8 787.98 65.66 Q790.1 67.52 790.1 70.98 Q790.1 74.48 787.62 76.65 Q785.13 78.83 781.39 78.7 Z M778.3 66.5 L778.3 76 L781.15 76 Q783.96 76 785.42 74.73 Q786.88 73.46 786.88 71.1 Q786.88 66.5 781.44 66.5 Z"

    // frontend-atlas: RU-SP-03 FDP-02 FDP-03 FDP-06 IDP-16 WCAG-09
    const CSS = `
.ipsenav-settings { box-sizing: border-box; max-width: 720px; color: var(--dsw-alias-label-primary); font-size: 15px; line-height: 1.6; }
.ipsenav-settings *, .ipsenav-settings *::before, .ipsenav-settings *::after { box-sizing: border-box; }
.ipsenav-intro { margin: 0 0 20px; color: var(--dsw-alias-label-secondary); font-size: 15px; }
.ipsenav-alert { margin: 0 0 16px; padding: 10px 12px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent); border-radius: 8px; background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent); color: var(--dsw-alias-state-error-primary); font-size: 12px; }
.ipsenav-panel { margin: 0 0 16px; padding: 4px 18px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
.ipsenav-panel-head { padding: 14px 0 6px; }
.ipsenav-panel-title { margin: 0; font-size: 15px; font-weight: 600; }
.ipsenav-panel-hint { margin: 2px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.ipsenav-field { padding: 12px 0 16px; }
.ipsenav-field + .ipsenav-field { border-top: 1px solid var(--dsw-alias-border-l1); }
.ipsenav-label { display: block; margin: 0 0 2px; font-size: 15px; font-weight: 600; }
.ipsenav-hint { margin: 0 0 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
.ipsenav-error { margin: 0 0 8px; color: var(--dsw-alias-state-error-primary); font-size: 12px; font-weight: 500; }
.ipsenav-input { display: block; width: 100%; height: 36px; padding: 0 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-specific-input-major); color: inherit; font: inherit; font-size: 15px; }
.ipsenav-input:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; border-color: var(--dsw-alias-brand-primary); }
.ipsenav-input:disabled { opacity: .6; cursor: not-allowed; }
.ipsenav-number { max-width: 160px; }
.ipsenav-switch { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; }
.ipsenav-switch-text { min-width: 0; }
.ipsenav-checkbox { flex: none; width: 18px; height: 18px; margin: 3px 0 0; accent-color: var(--dsw-alias-brand-primary); }
.ipsenav-actions { display: flex; align-items: center; justify-content: flex-end; gap: 10px; margin: 4px 0 0; }
.ipsenav-button { height: 34px; padding: 0 14px; border: 1px solid transparent; border-radius: 8px; font: inherit; font-size: 15px; font-weight: 500; cursor: pointer; }
.ipsenav-button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.ipsenav-button:disabled { opacity: .55; cursor: not-allowed; }
.ipsenav-button-secondary { border-color: var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-secondary); }
.ipsenav-button-secondary:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.ipsenav-button-primary { background: var(--dsw-alias-brand-primary); color: var(--dsw-alias-label-primary-inverted); }
.ipsenav-button-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
.ipsenav-notice { margin: 12px 0 10px; padding: 10px 12px; border-radius: 8px; font-size: 12px; }
.ipsenav-notice-info { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.ipsenav-notice-success { background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); color: var(--dsw-alias-state-success-primary); }
.ipsenav-notice-error { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent); color: var(--dsw-alias-state-error-primary); }
.ipsenav-footer { display: flex; align-items: center; justify-content: space-between; gap: 20px; flex-wrap: wrap; margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--dsw-alias-border-l1); }
.ipsenav-brand { flex: none; width: auto; height: 24px; color: var(--dsw-alias-label-secondary); }
.ipsenav-legal { min-width: 0; }
.ipsenav-legal p { margin: 0; }
.ipsenav-license { color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 600; }
.ipsenav-legal p + p { margin-top: 2px; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.ipsenav-state { margin: 0; padding: 16px 0; color: var(--dsw-alias-label-secondary); font-size: 15px; }
@media (max-width: 520px) {
  .ipsenav-footer { flex-direction: column; align-items: flex-start; gap: 12px; }
  .ipsenav-actions { justify-content: stretch; }
  .ipsenav-actions .ipsenav-button { flex: 1; }
}
`

    const FIELDS = ['repo', 'profile', 'mediaDir', 'actTimeoutSeconds', 'openOnStart']

    function toDraft(value) {
      const source = value && typeof value === 'object' ? value : {}
      return {
        repo: typeof source.repo === 'string' ? source.repo : '',
        profile: typeof source.profile === 'string' ? source.profile : 'work',
        mediaDir: typeof source.mediaDir === 'string' ? source.mediaDir : '',
        actTimeoutSeconds: String(source.actTimeoutSeconds ?? 180),
        openOnStart: source.openOnStart === true,
      }
    }

    function toConfig(draft) {
      return {
        repo: draft.repo.trim(),
        profile: draft.profile.trim(),
        mediaDir: draft.mediaDir.trim(),
        actTimeoutSeconds: Number(draft.actTimeoutSeconds),
        openOnStart: draft.openOnStart === true,
      }
    }

    function isAbsolute(value) {
      return /^[a-zA-Z]:[\\/]/.test(value) || /^\\\\/.test(value) || value.startsWith('/')
    }

    function validate(draft, t) {
      const errors = {}
      if (draft.repo.trim() && !isAbsolute(draft.repo.trim())) errors.repo = t('errorRepo')
      if (draft.mediaDir.trim() && !isAbsolute(draft.mediaDir.trim())) errors.mediaDir = t('errorMedia')
      const seconds = Number(draft.actTimeoutSeconds)
      if (!Number.isInteger(seconds) || seconds < 10 || seconds > 600) errors.actTimeoutSeconds = t('errorTimeout')
      return errors
    }

    function Brand() {
      return h('svg', {
        className: 'ipsenav-brand',
        viewBox: '0 0 787.68 95.16',
        role: 'img',
        'aria-label': '42ANS Workshop',
      },
        h('g', { transform: 'translate(-8.42 -8.42)' },
          h('g', { transform: 'translate(0 0) scale(0.28)' },
            h('path', {
              d: BRAND_MARK,
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 6.5,
              strokeLinejoin: 'miter',
              strokeMiterlimit: 4,
            }),
          ),
          h('rect', { x: 142, y: 21, width: 1.82, height: 70, fill: 'currentColor', opacity: 0.45 }),
          h('path', { d: BRAND_WORD, fill: 'currentColor' }),
          h('path', { d: BRAND_SUB, fill: 'currentColor' }),
        ),
      )
    }

    function Field({ id, label, hint, error, children }) {
      const hintId = `${id}-hint`
      const errorId = `${id}-error`
      const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ')
      const control = React.cloneElement(children, {
        'aria-describedby': describedBy || undefined,
        'aria-invalid': error ? true : undefined,
      })
      return h('div', { className: 'ipsenav-field' },
        h('label', { className: 'ipsenav-label', htmlFor: id }, label),
        hint ? h('p', { className: 'ipsenav-hint', id: hintId }, hint) : null,
        error ? h('p', { className: 'ipsenav-error', id: errorId }, error) : null,
        h('div', { className: 'ipsenav-control' }, control),
      )
    }

    function SwitchRow({ id, label, hint, checked, disabled, onChange }) {
      const hintId = `${id}-hint`
      return h('div', { className: 'ipsenav-field ipsenav-switch' },
        h('div', { className: 'ipsenav-switch-text' },
          h('label', { className: 'ipsenav-label', htmlFor: id }, label),
          hint ? h('p', { className: 'ipsenav-hint', id: hintId }, hint) : null,
        ),
        h('input', {
          id,
          className: 'ipsenav-checkbox',
          type: 'checkbox',
          checked,
          disabled,
          onChange,
          'aria-describedby': hint ? hintId : undefined,
        }),
      )
    }

    function SettingsPage({ t, view, form }) {
      const tr = typeof t === 'function' ? t : (key) => key
      const uid = React.useId().replace(/[^a-zA-Z0-9_-]/g, '') || 'ipsenav'
      const state = form && form.state
      const [draft, setDraft] = React.useState(() => toDraft(state && state.value))
      const [errors, setErrors] = React.useState({})
      const [saving, setSaving] = React.useState(false)
      const [notice, setNotice] = React.useState(null)
      const focusFirst = React.useRef(false)
      const revision = state && state.revision
      const status = state && state.status

      React.useEffect(() => {
        if (status !== 'ready') return
        setDraft(toDraft(state && state.value))
        setErrors({})
        setNotice(null)
      }, [revision, status])

      React.useEffect(() => {
        if (!focusFirst.current) return
        focusFirst.current = false
        const first = ['repo', 'mediaDir', 'actTimeoutSeconds'].find((key) => errors[key])
        if (first && typeof document !== 'undefined') document.getElementById(`${uid}-${first}`)?.focus()
      }, [errors])

      if (view !== 'page') return h('span', null, tr('summary'))

      if (!state || status === 'loading') {
        return h('div', { className: 'ipsenav-settings' },
          h('style', null, CSS),
          h('p', { className: 'ipsenav-state', role: 'status' }, tr('loading')),
        )
      }

      // form 缺失说明 Host 没有把这组 Config 暴露成 volatile 表单；别让它永远停在“正在读取”。
      if (!form || status === 'unavailable' || !state.value) {
        return h('div', { className: 'ipsenav-settings' },
          h('style', null, CSS),
          h('p', { className: 'ipsenav-state' }, tr('unavailable')),
        )
      }

      const writable = state.writable !== false
      const errorCount = Object.keys(errors).length
      const update = (key) => (event) => {
        const value = event.target.type === 'checkbox' ? event.target.checked : event.target.value
        setDraft((current) => ({ ...current, [key]: value }))
        if (errors[key]) {
          setErrors((current) => {
            const next = { ...current }
            delete next[key]
            return next
          })
        }
        if (notice) setNotice(null)
      }

      const reset = () => {
        setDraft(toDraft(state.value))
        setErrors({})
        setNotice(null)
      }

      const save = async () => {
        if (saving || !writable) return
        const nextErrors = validate(draft, tr)
        if (Object.keys(nextErrors).length > 0) {
          setErrors(nextErrors)
          setNotice(null)
          focusFirst.current = true
          return
        }
        const next = toConfig(draft)
        const base = toConfig(toDraft(state.value))
        const ops = []
        for (const key of FIELDS) {
          if (next[key] !== base[key]) ops.push({ op: 'set', path: [key], value: next[key] })
        }
        if (ops.length === 0) {
          setNotice({ kind: 'info', text: tr('noChanges') })
          return
        }
        setSaving(true)
        setNotice(null)
        try {
          const accepted = await form.mutate(ops, state.revision)
          setNotice(accepted
            ? { kind: 'success', text: tr('saved') }
            : { kind: 'error', text: tr('saveFailed') })
        } catch (error) {
          setNotice({ kind: 'error', text: tr('saveError', { message: error && error.message ? error.message : String(error) }) })
        } finally {
          setSaving(false)
        }
      }

      const repoId = `${uid}-repo`
      const profileId = `${uid}-profile`
      const mediaId = `${uid}-mediaDir`
      const timeoutId = `${uid}-actTimeoutSeconds`
      const openId = `${uid}-openOnStart`

      return h('div', { className: 'ipsenav-settings' },
        h('style', null, CSS),
        h('p', { className: 'ipsenav-intro' }, tr('intro')),
        !writable ? h('p', { className: 'ipsenav-hint' }, tr('readOnly')) : null,
        errorCount > 0
          ? h('div', { className: 'ipsenav-alert', role: 'alert' }, tr('errorSummary', { count: errorCount }))
          : null,

        h('section', { className: 'ipsenav-panel', 'aria-labelledby': `${uid}-connection` },
          h('div', { className: 'ipsenav-panel-head' },
            h('h3', { className: 'ipsenav-panel-title', id: `${uid}-connection` }, tr('connection')),
            h('p', { className: 'ipsenav-panel-hint' }, tr('connectionHint')),
          ),
          h(Field, { id: repoId, label: tr('repoLabel'), hint: tr('repoHint'), error: errors.repo },
            h('input', {
              id: repoId,
              className: 'ipsenav-input',
              type: 'text',
              value: draft.repo,
              onChange: update('repo'),
              disabled: !writable,
              spellCheck: false,
              autoComplete: 'off',
            }),
          ),
          h(Field, { id: profileId, label: tr('profileLabel'), hint: tr('profileHint'), error: errors.profile },
            h('input', {
              id: profileId,
              className: 'ipsenav-input',
              type: 'text',
              value: draft.profile,
              onChange: update('profile'),
              disabled: !writable,
              spellCheck: false,
              autoComplete: 'off',
            }),
          ),
          h(Field, { id: mediaId, label: tr('mediaDirLabel'), hint: tr('mediaDirHint'), error: errors.mediaDir },
            h('input', {
              id: mediaId,
              className: 'ipsenav-input',
              type: 'text',
              value: draft.mediaDir,
              onChange: update('mediaDir'),
              disabled: !writable,
              spellCheck: false,
              autoComplete: 'off',
            }),
          ),
        ),

        h('section', { className: 'ipsenav-panel', 'aria-labelledby': `${uid}-behavior` },
          h('div', { className: 'ipsenav-panel-head' },
            h('h3', { className: 'ipsenav-panel-title', id: `${uid}-behavior` }, tr('behavior')),
            h('p', { className: 'ipsenav-panel-hint' }, tr('behaviorHint')),
          ),
          h(Field, { id: timeoutId, label: tr('actTimeoutLabel'), hint: tr('actTimeoutHint'), error: errors.actTimeoutSeconds },
            h('input', {
              id: timeoutId,
              className: 'ipsenav-input ipsenav-number',
              type: 'number',
              min: 10,
              max: 600,
              step: 1,
              inputMode: 'numeric',
              value: draft.actTimeoutSeconds,
              onChange: update('actTimeoutSeconds'),
              disabled: !writable,
            }),
          ),
          h(SwitchRow, {
            id: openId,
            label: tr('openOnStartLabel'),
            hint: tr('openOnStartHint'),
            checked: draft.openOnStart,
            disabled: !writable,
            onChange: update('openOnStart'),
          }),
        ),

        notice
          ? h('p', {
            className: `ipsenav-notice ipsenav-notice-${notice.kind}`,
            role: notice.kind === 'error' ? 'alert' : 'status',
          }, notice.text)
          : null,

        h('div', { className: 'ipsenav-actions' },
          h('button', {
            className: 'ipsenav-button ipsenav-button-secondary',
            type: 'button',
            onClick: reset,
            disabled: saving,
          }, tr('reset')),
          h('button', {
            className: 'ipsenav-button ipsenav-button-primary',
            type: 'button',
            onClick: save,
            disabled: saving || !writable,
          }, saving ? tr('saving') : tr('save')),
        ),

        h('footer', { className: 'ipsenav-footer' },
          h(Brand),
          h('div', { className: 'ipsenav-legal' },
            h('p', { className: 'ipsenav-license' }, tr('licenseName')),
            h('p', null, tr('licenseNote')),
          ),
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'ipsenav-browser: dictionaries')
        ctx.effect(() => ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: 'dsh-plugin-ipsenav-browser#ipsenav-browser',
          locale: NS,
        }, SettingsPage)), 'ipsenav-browser: settings page')
      },
    }
  },
})
