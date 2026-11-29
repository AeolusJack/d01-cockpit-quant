/**
 * Export — turn the archive into files the operator can carry away.
 *
 * The archive is already the source of truth on disk, but it is split by day and
 * kind (jsonl per day, one json per session), which is great for appending and
 * awkward for study. This module flattens a chosen window into a single folder:
 *
 *   sessions.jsonl / sessions.md      every run: goals, review, curve, trades
 *   trades.jsonl / trades.csv         every fill, flat, ordered by time
 *   equity.jsonl / equity.csv         every tick mark
 *   events.jsonl                      decisions, risk actions, venue switches
 *   notes.jsonl / notes.md            the operator's notes
 *   brain.jsonl / brain.md            every tape-brain verdict (optional)
 *   strategies/*.mjs + .jsonl/.md     the strategy library, byte for byte
 *   manifest.json                     what was exported, from where, how many rows
 *
 * Why CSV as well as JSONL: a spreadsheet is still the fastest way for a human to
 * eyeball "which trades paid", while JSONL is what a model or a script eats. Both
 * are cheap to write, so both ship.
 *
 * The layout is also the import format — `importer.js` reads exactly these names,
 * including `manifest.json`'s `format` marker, so an export can always be loaded
 * back on another machine.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { archiveDir, listSizingPlans } from './archive.js'
import { listNotes, notesMarkdown } from './notes.js'
import { brainAudits, brainAuditDir } from './llm.js'
import { userStrategyDir } from './user.js'

export const EXPORT_KINDS = ['sessions', 'trades', 'equity', 'events', 'notes', 'brain', 'strategies', 'plans']

export function stampOf(ts = Date.now()) {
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
  const raw = typeof value === 'object' ? JSON.stringify(value) : String(value)
  // Neutralise spreadsheet formula injection on the *value* before CSV quoting:
  // Excel strips the field quotes and then evaluates a leading = + - @ (or a
  // control character) as a formula/command. Prefix with a single quote — the
  // spreadsheet-safe escape — so exported data can never execute on open.
  const text = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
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

function cell(value) {
  return String(value ?? '—').replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

function brainMarkdown(rows, dir) {
  const lines = ['# D-01 盘面大脑判断记录', '', `导出时间：${new Date().toISOString()}`, `共 ${rows.length} 条 · 目录 ${dir}`, '']
  if (rows.length) {
    lines.push('| 时间 | 立场 | 把握 | 门槛 | 止损 | 风险姿态 | 盘面性质 | 反证 |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const row of rows) {
      const at = row.at ? new Date(row.at).toISOString().slice(0, 16).replace('T', ' ') : '—'
      const gate = row.gateTweak == null ? '—' : `${row.gateTweak > 0 ? '+' : ''}${Math.round(row.gateTweak * 100)}%`
      const conviction = row.conviction == null ? '—' : `${Math.round(row.conviction * 100)}%`
      lines.push(`| ${at} | ${cell(row.stance)} | ${conviction} | ${gate} | ${cell(row.trailBias)} | ${cell(row.riskPosture)} | ${cell(row.tape)} | ${cell(row.ifWrong)} |`)
    }
  }
  return `${lines.join('\n')}\n`
}

function strategyMeta(code) {
  const pick = pattern => {
    const hit = code.match(pattern)
    return hit ? hit[1] : null
  }
  return {
    id: pick(/id:\s*['"`]([a-zA-Z0-9._-]+)['"`]/),
    name: pick(/zh:\s*['"`]([^'"`]+)['"`]/),
    family: pick(/family:\s*['"`]([^'"`]+)['"`]/),
    weight: pick(/weight:\s*([0-9.]+)/),
  }
}

function strategiesMarkdown(rows, dir) {
  const lines = ['# D-01 自定义策略（策略库）', '', `导出时间：${new Date().toISOString()}`, `共 ${rows.length} 条 · 来源目录 ${dir}`, '']
  lines.push('`strategies/` 子目录里是 `<归档目录>/strategies/*.mjs` 的原文件，逐字节一致；导入时会原样写回。', '')
  if (rows.length) {
    lines.push('| 文件 | id | 名称 | 家族 | 权重 | 字节 |')
    lines.push('| --- | --- | --- | --- | --- | --- |')
    for (const row of rows) lines.push(`| ${row.file} | ${row.id ?? '—'} | ${row.name ?? '—'} | ${row.family ?? '—'} | ${row.weight ?? '—'} | ${row.bytes} |`)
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
  const target = dir && String(dir).trim() ? String(dir).trim() : join(base, 'exports', stampOf())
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
    if (wanted.has('brain')) {
      const rows = brainAudits({ limit: 1000 })
      counts.brain = rows.length
      files.push(writeJsonl(join(target, 'brain.jsonl'), rows))
      files.push(writeText(join(target, 'brain.md'), brainMarkdown(rows, brainAuditDir())))
    }
    if (wanted.has('plans')) {
      const rows = listSizingPlans(100000)
      counts.plans = rows.length
      files.push(writeJsonl(join(target, 'plans.jsonl'), rows))
    }
    if (wanted.has('strategies')) {
      const dir2 = userStrategyDir()
      mkdirSync(join(target, 'strategies'), { recursive: true })
      const rows = []
      for (const name of readDir(dir2)) {
        if (!name.endsWith('.mjs') || name.startsWith('_')) continue
        const code = readFileSync(join(dir2, name), 'utf8')
        writeFileSync(join(target, 'strategies', name), code)
        const meta = strategyMeta(code)
        rows.push({ file: name, id: meta.id, name: meta.name, family: meta.family, weight: meta.weight, bytes: Buffer.byteLength(code) })
        files.push({ name: `strategies/${name}`, rows: code.split('\n').length, bytes: Buffer.byteLength(code) })
      }
      counts.strategies = rows.length
      files.push(writeJsonl(join(target, 'strategies.jsonl'), rows))
      files.push(writeText(join(target, 'strategies.md'), strategiesMarkdown(rows, dir2)))
    }
    const manifest = {
      format: 'd01-suite-export',
      version: 1,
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
