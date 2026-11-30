/**
 * Operator notes — the碎片 knowledge that never fits a chart.
 *
 * Why this exists: the archive records what the *machine* did. This file records
 * what the *operator* thought — a hunch, a mistake, a rule the machine should
 * learn next. Those fragments are the only raw material for turning a losing run
 * into a better strategy, so they live next to the archive (same directory, same
 * setting) and are written in a shape a later model can read: one JSON object per
 * line, append-only, with stable ids.
 *
 *   <archive dir>/notes/<yyyy-mm>.jsonl   one line per note (append-only)
 *   <archive dir>/exports/…               optional exports, see export.js
 *
 * Writing is best-effort and never blocks trading; reading is a full scan of the
 * month files, which stays cheap for years of notes at human writing speed.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import { archiveDir } from './archive.js'

export const KINDS = ['insight', 'plan', 'review', 'mistake', 'watch']
const MAX_TEXT = 4000
const MAX_TAGS = 8

export function notesDir() {
  const dir = join(archiveDir(), 'notes')
  if (!existsSync(dir)) {
    try {
      mkdirSync(dir, { recursive: true })
    } catch {
      /* best effort */
    }
  }
  return dir
}

function monthStamp(ts = Date.now()) {
  const date = new Date(ts)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

function shapeTags(input) {
  const raw = Array.isArray(input) ? input : String(input ?? '').split(/[,，\s]+/)
  const seen = new Set()
  const tags = []
  for (const item of raw) {
    const tag = String(item ?? '').trim().replace(/^#/, '').slice(0, 24)
    if (!tag || seen.has(tag)) continue
    seen.add(tag)
    tags.push(tag)
    if (tags.length >= MAX_TAGS) break
  }
  return tags
}

function extractActors(text) {
  const found = String(text ?? '').match(/@[\p{L}\p{N}_-]{1,24}/gu) ?? []
  return shapeTags(found.map(item => item.slice(1)))
}

function shapeNote(input, previous = null) {
  const text = String(input?.text ?? previous?.text ?? '').trim().slice(0, MAX_TEXT)
  const kind = KINDS.includes(input?.kind) ? input.kind : previous?.kind ?? 'insight'
  const symbol = String(input?.symbol ?? previous?.symbol ?? '').trim().toUpperCase().slice(0, 20) || null
  const mood = ['calm', 'greedy', 'fearful', 'tilted'].includes(input?.mood) ? input.mood : previous?.mood ?? null
  return {
    id: previous?.id ?? randomUUID(),
    ts: previous?.ts ?? Date.now(),
    updatedAt: Date.now(),
    kind,
    text,
    tags: input?.tags !== undefined ? shapeTags(input.tags) : previous?.tags ?? [],
    actors: input?.actors !== undefined ? shapeTags(input.actors) : previous?.actors ?? extractActors(text),
    assets: input?.assets !== undefined ? shapeTags(input.assets) : previous?.assets ?? (symbol ? [symbol] : []),
    symbol,
    mood,
    sessionStartedAt: previous?.sessionStartedAt ?? input?.sessionStartedAt ?? null,
  }
}

function noteFiles() {
  const dir = notesDir()
  try {
    return readdirSync(dir)
      .filter(name => /^\d{4}-\d{2}\.jsonl$/.test(name))
      .sort()
      .map(name => join(dir, name))
  } catch {
    return []
  }
}

function readFileNotes(file) {
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const list = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const parsed = JSON.parse(line)
      if (parsed && parsed.id && parsed.text) list.push(parsed)
    } catch {
      /* a torn line (crash mid-write) must not hide the rest */
    }
  }
  return list
}

function allNotes() {
  const list = []
  for (const file of noteFiles()) {
    for (const note of readFileNotes(file)) {
      if (!list.some(item => item.id === note.id)) list.push(note)
    }
  }
  return list.sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0))
}

/** Notes, newest first, with the tag cloud and a few counters for the panel. */
export function listNotes({ q = '', tag = '', kind = '', symbol = '', actor = '', asset = '', limit = 200 } = {}) {
  const needle = String(q).trim().toLowerCase()
  const wantTag = String(tag).trim().replace(/^#/, '')
  const wantKind = KINDS.includes(kind) ? kind : ''
  const wantSymbol = String(symbol).trim().toUpperCase()
  const wantActor = String(actor).trim()
  const wantAsset = String(asset).trim().toUpperCase()
  const every = allNotes()
  const filtered = every.filter(note => {
    if (wantKind && note.kind !== wantKind) return false
    if (wantSymbol && note.symbol !== wantSymbol) return false
    if (wantActor && !(note.actors ?? []).includes(wantActor)) return false
    if (wantAsset && !(note.assets ?? []).includes(wantAsset)) return false
    if (wantTag && !(note.tags ?? []).includes(wantTag)) return false
    if (!needle) return true
    const haystack = [note.text, note.symbol ?? '', (note.tags ?? []).join(' '), (note.actors ?? []).join(' '), (note.assets ?? []).join(' ')].join(' ').toLowerCase()
    return haystack.includes(needle)
  })
  const tagCount = new Map()
  for (const note of every) for (const tag of note.tags ?? []) tagCount.set(tag, (tagCount.get(tag) ?? 0) + 1)
  const monthCount = new Map()
  for (const note of every) {
    const key = monthStamp(note.ts)
    monthCount.set(key, (monthCount.get(key) ?? 0) + 1)
  }
  return {
    dir: notesDir(),
    total: every.length,
    shown: Math.min(filtered.length, Math.max(1, Number(limit) || 200)),
    notes: filtered.slice(0, Math.max(1, Number(limit) || 200)),
    tags: [...tagCount.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count),
    months: [...monthCount.entries()].map(([month, count]) => ({ month, count })).sort((a, b) => b.month.localeCompare(a.month)),
  }
}

/** Append one note. Returns the stored record (or an error object). */
export function addNote(input = {}) {
  const note = shapeNote(input)
  if (!note.text) return { ok: false, error: 'text is required' }
  try {
    const file = join(notesDir(), `${monthStamp(note.ts)}.jsonl`)
    appendFileSync(file, `${JSON.stringify(note)}\n`)
    return { ok: true, note }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
}

/**
 * Edit a note in place. The month file is rewritten with the same order, which is
 * safe for human-sized files and keeps the "one line per note" guarantee.
 */
export function updateNote(id, patch = {}) {
  const every = allNotes()
  const previous = every.find(note => note.id === id)
  if (!previous) return { ok: false, error: 'note not found' }
  const next = shapeNote({ ...patch, text: patch.text ?? previous.text }, previous)
  if (!next.text) return { ok: false, error: 'text is required' }
  const file = join(notesDir(), `${monthStamp(previous.ts)}.jsonl`)
  try {
    const rows = readFileNotes(file).map(item => (item.id === id ? next : item))
    writeFileSync(file, rows.map(row => `${JSON.stringify(row)}\n`).join(''))
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
  return { ok: true, note: next }
}

/** Delete one note. */
export function removeNote(id) {
  const every = allNotes()
  const target = every.find(note => note.id === id)
  if (!target) return { ok: false, error: 'note not found' }
  const file = join(notesDir(), `${monthStamp(target.ts)}.jsonl`)
  try {
    const rows = readFileNotes(file).filter(item => item.id !== id)
    if (rows.length) writeFileSync(file, rows.map(row => `${JSON.stringify(row)}\n`).join(''))
    else if (existsSync(file)) unlinkSync(file)
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
  return { ok: true, removed: id }
}

/** Markdown rendering used by exports and by the panel's copy button. */
export function notesMarkdown(notes = allNotes()) {
  const byMonth = new Map()
  for (const note of notes) {
    const key = monthStamp(note.ts)
    if (!byMonth.has(key)) byMonth.set(key, [])
    byMonth.get(key).push(note)
  }
  const out = ['# D-01 交易笔记', '', `导出时间：${new Date().toISOString()}`, `共 ${notes.length} 条`, '']
  for (const [month, list] of [...byMonth.entries()].sort((a, b) => b[0].localeCompare(a[0]))) {
    out.push(`## ${month}`, '')
    for (const note of list) {
      const when = new Date(note.ts).toISOString().replace('T', ' ').slice(0, 16)
      const tags = (note.tags ?? []).map(tag => `#${tag}`).join(' ')
      const head = [`- ${when}`, `[${note.kind}]`, note.symbol ? `$${note.symbol}` : '', tags].filter(Boolean).join(' ')
      out.push(head)
      for (const line of String(note.text).split('\n')) out.push(`  ${line}`)
      out.push('')
    }
  }
  return out.join('\n')
}

export function notesSummary() {
  const every = allNotes()
  return { dir: notesDir(), total: every.length }
}
