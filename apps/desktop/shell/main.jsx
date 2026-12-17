import React from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'

const NS = 'd01-suite-quant'

// Compact in-app update control. Lives in the title bar (top right, left of
// the native Windows overlay buttons) so it never covers the cockpit UI.
function UpdatePill() {
  const api = (typeof window !== 'undefined' && window.d01Desktop && window.d01Desktop.update) || null
  const [state, setState] = React.useState(null)
  const [busy, setBusy] = React.useState(false)

  React.useEffect(() => {
    if (!api) return undefined
    let alive = true
    api.getState().then(next => { if (alive) setState(next) }).catch(() => {})
    let off = null
    try { off = api.onState(next => setState(next)) } catch { /* ignore */ }
    return () => { alive = false; try { off?.() } catch { /* ignore */ } }
  }, [api])

  if (!api || !state) return null
  const status = state.status || 'idle'
  if (status === 'unsupported') return null
  const current = state.currentVersion || ''
  const latest = state.latestVersion || ''
  const progressValue = Math.max(0, Math.min(100, Math.round(Number(state.progress) || 0)))

  let label = `v${current} · 检查更新`
  let tip = '检查 D-01 Cockpit 更新（GitHub Releases）'
  let action = 'check'
  let disabled = busy
  if (status === 'checking') { label = `v${current} · 检查中…`; disabled = true }
  else if (status === 'up-to-date') { label = `v${current} · 已是最新`; tip = '已是最新版本；点击可再次检查' }
  else if (status === 'available') { label = `发现新版本 v${latest} · 点击更新`; tip = '点击后下载并在完成后自动重启安装，状态与模型会保留'; action = 'download' }
  else if (status === 'downloading') { label = `正在下载 v${latest} · ${progressValue}%`; disabled = true }
  else if (status === 'downloaded') { label = `v${latest} 已下载 · 重启安装`; action = 'install' }
  else if (status === 'installing') { label = '正在重启并安装更新…'; disabled = true }
  else if (status === 'error') { label = `更新检查失败 · 重试`; tip = state.message || '检查更新失败'; action = 'check' }
  else if (status === 'idle') { label = `v${current} · 检查更新` }

  const onClick = async () => {
    if (busy || disabled) return
    setBusy(true)
    try {
      if (action === 'download') await api.download()
      else if (action === 'install') await api.install()
      else await api.check()
    } catch { /* state flows through events */ } finally { setBusy(false) }
  }

  return (
    <button
      className={`update-pill status-${status}`}
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={tip}
      aria-label={tip}
    >
      {label}
    </button>
  )
}

function Shell() {
  const [ready, setReady] = React.useState(false)
  const [error, setError] = React.useState(null)
  const [Main, setMain] = React.useState(null)
  const [mainProps, setMainProps] = React.useState(null)
  const [readonly, setReadonly] = React.useState(false)
  const [theme, setTheme] = React.useState(() => { try { return localStorage.getItem('d01-theme') === 'dark' ? 'dark' : 'light' } catch { return 'light' } })
  const [handoffNote, setHandoffNote] = React.useState('')
  const [forceReady, setForceReady] = React.useState(false)
  const handoffBusy = React.useRef(false)

  const takeover = React.useCallback(async (force = false) => {
    if (handoffBusy.current) return
    handoffBusy.current = true
    try {
      const res = await fetch(`/d01/api/runtime/takeover${force ? '?force=1' : ''}`, { method: 'POST' })
      const payload = await res.json().catch(() => ({}))
      if (res.ok && payload.held) { window.location.reload(); return }
      setForceReady(true)
      setHandoffNote(payload.error ?? 'DSH 仍在运行，请先停止量化')
    } catch {
      setForceReady(true)
      setHandoffNote('接管失败，请检查 DSH 是否仍在运行')
    } finally {
      handoffBusy.current = false
    }
  }, [])

  React.useEffect(() => {
    document.documentElement.dataset.theme = theme
    try { localStorage.setItem('d01-theme', theme) } catch { /* ignore */ }
    try { window.d01Desktop?.setTheme?.(theme) } catch { /* browser preview */ }
  }, [theme])

  React.useEffect(() => {
    // Windows uses Electron's native Window Controls Overlay on the right; the
    // CSS drops the 86px macOS traffic-light gutter and reserves ~148px there.
    const platform = window.d01Desktop?.platform ?? ''
    const isWindows = platform === 'win32' || /Windows/i.test(navigator.userAgent)
    document.documentElement.classList.toggle('platform-win', isWindows)
  }, [])

  React.useEffect(() => {
    let alive = true
    const tick = async () => {
      try {
        const res = await fetch('/d01/api/health')
        const payload = await res.json()
        if (!alive) return
        const blocked = !payload?.lock?.held
        setReadonly(blocked)
        if (blocked && payload.session !== 'running' && !forceReady) void takeover(false)
      } catch { /* keep last state */ }
    }
    void tick()
    const timer = setInterval(tick, 5000)
    return () => { alive = false; clearInterval(timer) }
  }, [takeover, forceReady])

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
          {readonly ? <button className="handoff-button" type="button" onClick={() => takeover(forceReady)} title={handoffNote || '请求 DSH 内的 D-01 释放写锁'} >{forceReady ? '强制接管' : '接管写入'}</button> : null}
          <UpdatePill />
          <button className="theme-button" type="button" title={theme === 'dark' ? '切换到日间模式' : '切换到夜间模式'} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? '☀' : '☾'}</button>
          <span className={`local-pill${readonly ? ' readonly' : ''}`} title={readonly ? (handoffNote || 'DSH 内的 D-01 正在占用状态库；本应用只读。先在 DSH 停止量化，再点接管写入。') : '所有数据保存在本机'}>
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
