// 统一消息中心：平仓、人物/政策剧本、行情补数据、审核待办。
// 未读计数给桌面悬浮入口；消息可带一个动作，确认后回到对应数据层。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const FILE = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'messages.json')
export const CATEGORIES = [
  { id: 'position', label: '平仓' },
  { id: 'actor', label: '人物剧本' },
  { id: 'policy', label: '政策剧本' },
  { id: 'data', label: '数据审核' },
  { id: 'review', label: '待审核' },
  { id: 'system', label: '系统' },
]

function load() {
  try {
    const data = JSON.parse(readFileSync(FILE, 'utf8'))
    return Array.isArray(data.items) ? data.items : []
  } catch { return [] }
}
function save(items) {
  mkdirSync(dirname(FILE), { recursive: true })
  writeFileSync(FILE, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), items: items.slice(-500) }, null, 2))
}
function id() { return `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}` }

export function listMessages(limit = 100, offset = 0, { category = null, unread = false } = {}) {
  let rows = load().filter(item => !item.archived)
  if (category) rows = rows.filter(item => item.category === category)
  if (unread) rows = rows.filter(item => !item.read)
  return rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(Math.max(0, offset), Math.max(0, offset) + Math.max(1, limit))
}
export function messagesSummary() {
  const items = load().filter(item => !item.archived)
  const unread = items.filter(item => !item.read)
  const byCategory = {}
  const byCategoryTotal = {}
  for (const category of CATEGORIES) {
    byCategory[category.id] = unread.filter(item => item.category === category.id).length
    byCategoryTotal[category.id] = items.filter(item => item.category === category.id).length
  }
  return { unread: unread.length, total: items.length, byCategory, byCategoryTotal }
}
export function pushMessage({ category = 'system', title, body = '', meta = null, action = null, dedupeKey = null } = {}) {
  if (!CATEGORIES.some(item => item.id === category)) category = 'system'
  if (!title) throw new Error('title required')
  const items = load()
  if (dedupeKey && items.some(item => item.dedupeKey === dedupeKey && !item.read)) return null
  const message = { id: id(), category, title, body, meta, action, dedupeKey, read: false, createdAt: new Date().toISOString() }
  items.push(message); save(items); return message
}
export function markRead(messageId = null) {
  const items = load()
  for (const item of items) if (!messageId || item.id === messageId) item.read = true
  save(items); return messagesSummary()
}
export function markAllRead() { return markRead(null) }
/** 处理完成的消息移出列表（保留在 JSON 里，便于审计）。 */
export function archiveMessage(messageId) {
  const items = load()
  const item = items.find(entry => entry.id === messageId)
  if (item) { item.archived = true; item.read = true; item.archivedAt = new Date().toISOString(); save(items) }
  return { ok: Boolean(item), summary: messagesSummary() }
}
export function removeMessage(messageId) { save(load().filter(item => item.id !== messageId)) }
