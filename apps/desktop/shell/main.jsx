import React from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'

const NS = 'd01-suite-quant'

function Shell() {
  const [ready, setReady] = React.useState(false)
  const [error, setError] = React.useState(null)
  const [Main, setMain] = React.useState(null)
  const [mainProps, setMainProps] = React.useState(null)
  const [readonly, setReadonly] = React.useState(false)

  React.useEffect(() => {
    try {
      const pref = JSON.parse(localStorage.getItem('d01-cockpit') ?? '{}')
      if (!pref.view) localStorage.setItem('d01-cockpit', JSON.stringify({ ...pref, view: 'quant' }))
    } catch { /* ignore */ }
    const dictionaries = new Map()
    const registrations = []
    const fakeCtx = {
      locale: {
        register(namespace, value) { dictionaries.set(namespace, value?.zh ?? {}) },
        bind(namespace) { return key => dictionaries.get(namespace)?.[key] ?? key },
      },
      slots: {
        inject(name, fn) {
          try { fn() } catch (error) { console.warn(`[d01-shell] slot ${name} failed`, error) }
        },
        register(spec, component) {
          registrations.push({ spec, component })
          return { dispose() {} }
        },
      },
      inject(_deps, fn) { try { fn(fakeCtx) } catch { /* optional host services */ } },
      effect() {},
      get() { return undefined },
      logger: console,
    }
    const script = document.createElement('script')
    script.src = '/d01-client.js'
    script.onload = () => {
      try {
        const definition = window.__D01_DEF__
        if (!definition?.factory) throw new Error('D-01 client did not register')
        const plugin = definition.factory(id => id === 'react' ? React : undefined)
        plugin.apply(fakeCtx)
        const mainReg = registrations.find(item => item.spec?.name === 'main' && item.spec?.key === 'd01-cockpit')
          ?? registrations.find(item => item.spec?.name === 'main')
        if (!mainReg) throw new Error('D-01 main panel was not registered')
        const props = typeof mainReg.spec.inject === 'function' ? mainReg.spec.inject() : {}
        setMain(() => mainReg.component)
        setMainProps(props)
        setReady(true)
        fetch('/d01/api/health').then(r => r.json()).then(payload => {
          if (payload?.lock?.holder && !payload.lock.held) setReadonly(true)
        }).catch(() => {})
        setTimeout(() => {
          try { window.dispatchEvent(new CustomEvent('d01:view', { detail: { view: 'desk' } })) } catch {}
          document.querySelectorAll('*').forEach(node => { if (node.scrollTop > 0) node.scrollTop = 0 })
        }, 1200)
      } catch (cause) {
        setError(String(cause?.stack ?? cause))
      }
    }
    script.onerror = () => setError('加载 D-01 前端失败')
    document.body.appendChild(script)
    return () => { script.remove() }
  }, [])

  return (
    <div className="app">
      <div className="titlebar">
        <div className="brand">
          <div className="brand-mark">D1</div>
          <div>
            <div className="brand-title">D-01 Cockpit</div>
            <div className="brand-sub">量化 · 私有增强版</div>
          </div>
        </div>
        <div className="titlebar-right">
          <span className={`local-pill${readonly ? ' readonly' : ''}`} title={readonly ? 'DSH 内的 D-01 正在占用状态库；本应用只读。退出 DSH 内的 D-01 后重启本应用即可交易。' : '所有数据保存在本机'}>
            <i className="local-dot" /> {readonly ? '只读 · 另一实例运行中' : '本地运行 · 数据不出机'}
          </span>
        </div>
      </div>
      <div className="workspace">
        <div className="panel-frame" id="d01-root">
          {ready && Main && mainProps ? <Main {...mainProps} /> : null}
          {!ready && !error ? <div className="boot-tip">正在启动 D-01 引擎…</div> : null}
          {error ? <div className="boot-error">{error}</div> : null}
        </div>
      </div>
    </div>
  )
}

window.__ModuleLoader__ = {
  load(definition) {
    window.__D01_DEF__ = definition
  },
}

createRoot(document.getElementById('app')).render(<Shell />)
