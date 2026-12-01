/**
 * 金十数据快讯 — 只做“事实流”展示，不把新闻当交易信号。
 * 公共接口偶发限流/变更时返回空数组，页面明确显示“暂无快讯”，不伪造内容。
 */
const TTL = 5 * 60_000
const state = { at: 0, value: [], pending: null }

const APP_ID = 'bVBF4FyRTn5NJF5n'
const APP_VERSION = '1.0.0'

function clean(html) {
  return String(html ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&amp;|&quot;|&#39;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function loadJin10News({ force = false } = {}) {
  if (!force && state.at && Date.now() - state.at < TTL) return Promise.resolve(state.value)
  if (state.pending) return state.pending
  state.pending = (async () => {
    try {
      const response = await fetch('https://flash-api.jin10.com/get_flash_list?channel=-8200&vip=1', {
        headers: { 'x-app-id': APP_ID, 'x-version': APP_VERSION, accept: 'application/json' },
        signal: AbortSignal.timeout(4000),
      })
      if (!response.ok) return state.value
      const data = await response.json()
      const rows = (data?.data ?? [])
        .map(item => {
          const body = item?.data ?? {}
          const content = clean(body.content || body.title || '')
          if (!content) return null
          return {
            id: String(item.id ?? body.id ?? ''),
            at: item.time ?? body.time ?? null,
            title: clean(body.title || ''),
            content: content.slice(0, 220),
            important: Boolean(item.important ?? body.important),
            link: body.link ?? null,
          }
        })
        .filter(Boolean)
        .slice(0, 24)
      if (rows.length) { state.value = rows; state.at = Date.now() }
      return rows
    } catch {
      return state.value
    } finally { state.pending = null }
  })()
  return state.pending
}
