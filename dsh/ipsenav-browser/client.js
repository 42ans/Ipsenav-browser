/**
 * DSH 内嵌登录面板（Client 半边，v0.2）。
 *
 * 职责很小：轮询本机 viewer（viewer.js）的 /active；一旦有待登录窗口，就在 DSH 页面里
 * 浮一个 iframe。帧、输入、导入都在 viewer 页面里完成，这里不碰 cookie，也不接入模型的会话。
 *
 * 为什么不直接复用 @deepseek-ai/dsh-client-ui-sidebar-browser 的 iframe 浏览器：
 * 那是把 URL 交给**用户自己的浏览器**加载，cookie 只会落在用户的浏览器里；我们需要的是
 * "我们的 Chrome 的帧"，所以必须走 viewer 的自有 HTTP 服务（D31）。
 */

window.__ModuleLoader__.load({
  id: '@local/ipsenav-browser',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** viewer 端口与 host 侧默认值一致；改端口时两边一起改（IPSENAV_VIEWER_PORT）。 */
    const VIEWER = 'http://127.0.0.1:18321'
    const POLL_MS = 1200

    function LoginPanel() {
      const [state, setState] = React.useState({ active: false, url: null, profile: null })
      const [hidden, setHidden] = React.useState(false)

      React.useEffect(() => {
        let stopped = false
        const tick = async () => {
          try {
            const res = await fetch(VIEWER + '/active', { cache: 'no-store' })
            const body = await res.json()
            if (stopped) return
            setState({
              active: body.active === true,
              url: typeof body.url === 'string' ? body.url : null,
              profile: body.profile ?? null,
            })
          } catch {
            if (!stopped) setState({ active: false, url: null, profile: null })
          }
        }
        tick()
        const timer = setInterval(tick, POLL_MS)
        return () => {
          stopped = true
          clearInterval(timer)
        }
      }, [])

      // 新的一次登录重新展开（用户收起上一次的窗口不该影响下一次）。
      React.useEffect(() => {
        if (!state.active) setHidden(false)
      }, [state.active])

      if (!state.active || !state.url || hidden) return null

      const panel = {
        position: 'fixed',
        right: 16,
        bottom: 16,
        width: 'min(540px, 92vw)',
        height: 'min(700px, 82vh)',
        display: 'flex',
        flexDirection: 'column',
        zIndex: 2147483000,
        borderRadius: 12,
        overflow: 'hidden',
        background: 'var(--dsw-alias-bg-elevated, #16171b)',
        color: 'var(--dsw-alias-text, #e8e9ec)',
        border: '1px solid var(--dsw-alias-border, #2c2f36)',
        boxShadow: '0 18px 48px rgba(0, 0, 0, 0.45)',
        fontFamily: 'system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif',
      }
      const header = {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        padding: '8px 10px',
        fontSize: 12,
        borderBottom: '1px solid var(--dsw-alias-border, #2c2f36)',
      }
      const action = {
        background: 'transparent',
        color: 'inherit',
        border: '1px solid var(--dsw-alias-border, #2c2f36)',
        borderRadius: 6,
        padding: '3px 8px',
        font: 'inherit',
        cursor: 'pointer',
      }

      return h(
        'div',
        { style: panel, role: 'dialog', 'aria-label': 'Ipsenav 登录窗口' },
        h(
          'div',
          { style: header },
          h('span', null, `Ipsenav 登录 · 无痕${state.profile ? ` · profile ${state.profile}` : ''}`),
          h('button', { style: action, type: 'button', onClick: () => setHidden(true) }, '收起'),
        ),
        h('iframe', {
          // viewer 页面自带 token；跨域但只加载本机 127.0.0.1。
          src: state.url,
          title: 'Ipsenav 登录窗口',
          style: { flex: 1, width: '100%', border: 0, background: '#0e0f12' },
          allow: 'clipboard-read; clipboard-write',
        }),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register({ name: 'shell.overlay', id: 'ipsenav-login-panel', order: 20 }, LoginPanel),
        )
      },
    }
  },
})
