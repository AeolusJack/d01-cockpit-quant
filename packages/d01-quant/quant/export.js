/**
 * Export — turn the archive into files the operator can carry away.
 *
 * The archive is already the source of truth on disk, but it is split by day and
 * kind (jsonl per day, one json per session), which is great for appending and
 * awkward for study. This module flattens a chosen window into a single folder:
 *
 *   sessions.jsonl / sessions.md   every run: goals, review, curve, trades
 *   trades.jsonl / trades.csv      every fill, flat, ordered by time
 *   equity.jsonl / equity.csv      every tick mark
 *   events.jsonl                   decisions, risk actions, venue switches
 *   notes.jsonl / notes.md         the operator's笔记
 *   manifest.json                  what was exported, from where, how many rows
 *
 * Why CSV as well as JSONL: a spreadsheet is still the fastest way for a human to
 * eyeball "which trades paid", while JSONL is what a model or a script eats. Both
 * are cheap to write, so both ship.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { archiveDir } from './archive.js'
import { listNotes, notesMarkdown } from './notes.js'

export const EXPORT_KINDS = ['sessions', 'trades', 'equity', 'events', 'notes']

function stamp(ts = Date.now()) {
  const date = new Date(ts)
  const pad = value => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function readDir(dir) {
  try {
    return readdirSync(dir).sort()
  } catch {
    return []
  }
}

function readJsonl(file) {
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const rows = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      rows.push(JSON.parse(line))
    } catch {
      /* skip a torn line rather than failing the whole export */
    }
  }
  return rows
}

function csvCell(value) {
  if (value === null || value === undefined) return ''
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** Union of keys across rows, so a late-added field still gets a column. */
function toCsv(rows) {
  if (!rows.length) return ''
  const keys = []
  for (const row of rows) for (const key of Object.keys(row)) if (!keys.includes(key)) keys.push(key)
  const lines = [keys.join(',')]
  for (const row of rows) lines.push(keys.map(key => csvCell(row[key])).join(','))
  return `${lines.join('\n')}\n`
}

function writeJsonl(file, rows) {
  writeFileSync(file, rows.map(row => `${JSON.stringify(row)}\n`).join(''))
  return { name: file.split(/[\\/]/).pop(), rows: rows.length, bytes: statSync(file).size }
}

function writeText(file, text) {
  writeFileSync(file, text)
  return { name: file.split(/[\\/]/).pop(), rows: text.split('\n').length, bytes: statSync(file).size }
}

function sessionsOf(base) {
  const dir = join(base, 'sessions')
  const rows = []
  for (const name of readDir(dir)) {
    if (!name.endsWith('.json')) continue
    try {
      rows.push(JSON.parse(readFileSync(join(dir, name), 'utf8')))
    } catch {
      /* ignore a half-written session file */
    }
  }
  return rows.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
}

function sessionsMarkdown(rows) {
  const lines = ['# D-01 量化历史会话', '', `导出时间：${new Date().toISOString()}`, `共 ${rows.length} 轮`, '']
  if (rows.length) {
    lines.push('| 开始 | 结束 | 停止原因 | 笔数 | 胜率 | 盈亏比 | 结束权益 | 复盘结论 |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const row of rows) {
      const started = row.startedAt ? new Date(row.startedAt).toISOString().slice(0, 16).replace('T', ' ') : '—'
      const stopped = row.stoppedAt ? new Date(row.stoppedAt).toISOString().slice(0, 16).replace('T', ' ') : '运行中'
      const review = row.review ?? {}
      const win = review.winRate
      const pf = review.profitFactor
      const note = review.reasonText ?? review.stopReason ?? ''
      const findings = (review.findings ?? []).join(' ').replace(/\|/g, '\\|')
      lines.push([
        `| ${started}`,
        stopped,
        row.stopReason ?? review.stopReason ?? '—',
        review.trades ?? row.trades ?? 0,
        win === undefined || win === null ? '—' : `${win}%`,
        pf ?? '—',
        Math.round(row.equity ?? review.equity ?? 0).toLocaleString('en-US'),
        `${note}${findings ? ` ${findings}` : ''}`.trim(),
      ].join(' | ') + ' |')
    }
  }
  return `${lines.join('\n')}\n`
}

/**
 * Export the archive (and the notes) into one folder.
 *
 * @param {object} options
 * @param {string[]} [options.kinds] subset of EXPORT_KINDS
 * @param {string} [options.dir]     absolute target folder; defaults under the archive
 */
export function exportBundle({ kinds = EXPORT_KINDS, dir = '' } = {}) {
  const wanted = new Set((Array.isArray(kinds) && kinds.length ? kinds : EXPORT_KINDS).filter(kind => EXPORT_KINDS.includes(kind)))
  const base = archiveDir()
  const target = dir && String(dir).trim() ? String(dir).trim() : join(base, 'exports', stamp())
  try {
    if (!existsSync(target)) mkdirSync(target, { recursive: true })
  } catch (error) {
    return { ok: false, error: `cannot create ${target}: ${String(error?.message ?? error)}` }
  }
  const files = []
  const counts = {}
  try {
    if (wanted.has('sessions')) {
      const rows = sessionsOf(base)
      counts.sessions = rows.length
      const flat = rows.map(row => ({
        startedAt: row.startedAt ?? null,
        stoppedAt: row.stoppedAt ?? null,
        stopReason: row.stopReason ?? null,
        goals: row.goals ?? null,
        baselineEquity: row.baselineEquity ?? null,
        equity: row.equity ?? null,
        trades: row.trades ?? null,
        review: row.review ?? null,
      }))
      files.push(writeJsonl(join(target, 'sessions.jsonl'), flat))
      files.push(writeText(join(target, 'sessions.md'), sessionsMarkdown(rows)))
    }
    for (const kind of ['trades', 'equity', 'events']) {
      if (!wanted.has(kind)) continue
      const dir2 = join(base, kind)
      const rows = []
      for (const name of readDir(dir2)) {
        if (!name.endsWith('.jsonl')) continue
        const day = name.replace(/\.jsonl$/, '')
        for (const row of readJsonl(join(dir2, name))) rows.push({ day, ...row })
      }
      counts[kind] = rows.length
      files.push(writeJsonl(join(target, `${kind}.jsonl`), rows))
      if (kind !== 'events') files.push(writeText(join(target, `${kind}.csv`), toCsv(rows)))
    }
    if (wanted.has('notes')) {
      const { notes } = listNotes({ limit: 100000 })
      counts.notes = notes.length
      files.push(writeJsonl(join(target, 'notes.jsonl'), notes))
      files.push(writeText(join(target, 'notes.md'), notesMarkdown(notes)))
    }
    const manifest = {
      exportedAt: new Date().toISOString(),
      archive: base,
      target,
      kinds: [...wanted],
      counts,
      files: files.map(file => file.name),
    }
    files.push(writeText(join(target, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`))
    return { ok: true, dir: target, files, counts }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error), dir: target, files, counts }
  }
}
