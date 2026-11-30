// 人工确认收件箱：大模型/人工补数据、事件、政策等统一进入这里，
// 按类别列出提示词与待确认结果；确认后才写入对应数据层。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const FILE = join(process.env.D01_STATE_DIR ?? join(homedir(), '.dsh', 'd01-quant', 'state'), 'world-inbox.json')
export const CATEGORIES = [
  { id: 'quote', label: '行情缺口' },
  { id: 'industry', label: '行业板块' },
  { id: 'event', label: '事件/政策' },
  { id: 'scenario', label: '情景剧本' },
  { id: 'other', label: '其他' },
]

function load() {
  try {
    const data = JSON.parse(readFileSync(FILE, 'utf8'))
    return Array.isArray(data.items) ? data.items : []
  } catch { return [] }
}
function save(items) {
  mkdirSync(dirname(FILE), { recursive: true })
  writeFileSync(FILE, JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), items: items.slice(-200) }, null, 2))
}
function id() { return `in_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}` }

export function listInbox() { return load().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))) }
export function inboxSummary() {
  const items = load()
  const pending = items.filter(item => item.status === 'pending')
  const byCategory = {}
  for (const category of CATEGORIES) byCategory[category.id] = pending.filter(item => item.category === category.id).length
  return { total: pending.length, byCategory }
}
export function addInboxTask({ category = 'other', title, prompt, trigger = 'manual', payload = null }) {
  if (!CATEGORIES.some(item => item.id === category)) throw new Error('invalid category')
  if (!title || !prompt) throw new Error('title and prompt required')
  const items = load()
  const duplicate = items.find(item => item.status === 'pending' && item.title === title)
  if (duplicate) return duplicate
  const task = { id: id(), category, title, prompt, trigger, status: 'pending', payload, createdAt: new Date().toISOString() }
  items.push(task); save(items); return task
}
export function resolveInboxTask(taskId, { action = 'confirm', payload = null, note = '' } = {}) {
  const items = load()
  const task = items.find(item => item.id === taskId)
  if (!task) throw new Error('task not found')
  task.status = action === 'reject' ? 'rejected' : 'confirmed'
  task.result = payload ?? task.payload ?? null
  task.note = note
  task.resolvedAt = new Date().toISOString()
  save(items)
  return task
}
export function removeInboxTask(taskId) { save(load().filter(item => item.id !== taskId)) }

/** 为当前缺失的全球标的创建“大模型补数据”任务；已有的待办不重复创建。 */
export function pruneQuoteGaps(availableKeys = []) {
  const have = new Set(availableKeys)
  const resolved = []
  for (const task of listInbox()) {
    if (task.category !== 'quote' || task.status !== 'pending') continue
    const key = task.meta?.key ?? String(task.title).replace('行情缺口：', '')
    if (!have.has(key)) continue
    resolveInboxTask(task.id, { action: 'ignore', note: '备用行情源已补齐，任务自动关闭' })
    resolved.push(task.id)
  }
  return resolved
}

export function scanQuoteGaps(missing = []) {
  const created = []
  for (const key of missing) {
    if (!key) continue
    const title = `行情缺口：${key}`
    const prompt = `你是市场数据助手。请查询 ${key} 最新可获得的行情，只返回严格 JSON，不要解释：\n{"key":"${key}","price":数字,"pct":数字（当日涨跌幅，百分比）, "asOf":"ISO 时间","source":"来源网址"}\n要求：价格与涨跌幅必须来自可核查的公开来源；找不到就返回 {"key":"${key}","price":null,"pct":null,"source":""}，不要编造。`
    created.push(addInboxTask({ category: 'quote', title, prompt, trigger: 'missing-quote' }))
  }
  return created
}
