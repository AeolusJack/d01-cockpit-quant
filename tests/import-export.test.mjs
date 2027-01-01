/**
 * Regression tests for the import/export safety surface (spec 26.3–26.5).
 *
 * - CSV export neutralises spreadsheet formula injection on the raw value.
 * - Import refuses symlinks (path escape) and over-limit bundles.
 * - Import only accepts files that are actually strategies (kebab-case name +
 *   `export default` + `score`), so arbitrary code can never reach the loader.
 *
 * Safety of the tests themselves: `D01_STATE_DIR` is isolated and the config is
 * reset, so the archive directory resolves under the temp dir — never the
 * operator's real `config.archive.dir`.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-io-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} })

// Reset the (migrated) config so `archive.dir` is null → resolves under the
// isolated temp state dir, not the operator's real archive.
const config = await import('../packages/d01-quant/quant/config.js')
config.resetConfig()

const exporter = await import('../packages/d01-quant/quant/export.js')
const importer = await import('../packages/d01-quant/quant/importer.js')
const { archiveDir } = await import('../packages/d01-quant/quant/archive.js')

const archive = archiveDir()
const manifest = { format: 'd01-suite-export', version: 1, exportedAt: new Date().toISOString(), archive, target: '', kinds: [], counts: {}, files: [] }

function makeBundle(files) {
  const dir = mkdtempSync(join(tmpdir(), 'd01-bundle-'))
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
  for (const [name, content] of Object.entries(files)) {
    const full = join(dir, name)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }
  return dir
}

test('CSV export neutralises a formula-injection cell', () => {
  // A malicious note would otherwise execute when the CSV is opened in a sheet.
  mkdirSync(join(archive, 'trades'), { recursive: true })
  writeFileSync(join(archive, 'trades', '2026-11-29.jsonl'), `${JSON.stringify({ symbol: 'BTCUSDT', note: '=1+1' })}\n`)
  const out = mkdtempSync(join(tmpdir(), 'd01-export-'))
  const result = exporter.exportBundle({ kinds: ['trades'], dir: out })
  assert.equal(result.ok, true)
  const csv = readFileSync(join(out, 'trades.csv'), 'utf8')
  assert.ok(csv.includes("'=1+1"), 'formula cell must be prefixed with a quote')
  assert.ok(!csv.includes(',=1+1'), 'bare formula cell must never appear after a comma')
  rmSync(out, { recursive: true, force: true })
})

test('inspectBundle rejects a bundle containing a symlink', (t) => {
  const dir = makeBundle({ 'trades.jsonl': `${JSON.stringify({ a: 1 })}\n` })
  try {
    symlinkSync(join(dir, 'trades.jsonl'), join(dir, 'link.jsonl'))
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    // Windows without Developer Mode / SeCreateSymbolicLinkPrivilege cannot
    // create file symlinks (EPERM). The importer still rejects any symlink the
    // OS can create; skip only the fixture on this constrained host.
    if (error?.code === 'EPERM' || error?.code === 'EACCES') { t.skip('host cannot create symlinks (Windows privilege)'); return }
    throw error
  }
  const probe = importer.inspectBundle(dir)
  assert.equal(probe.ok, false)
  assert.match(String(probe.error), /符号链接/)
  rmSync(dir, { recursive: true, force: true })
})

test('inspectBundle rejects a bundle whose jsonl exceeds the entry cap', () => {
  const rows = Array.from({ length: 10001 }, () => JSON.stringify({ n: 1 })).join('\n')
  const dir = makeBundle({ 'sessions.jsonl': rows })
  const probe = importer.inspectBundle(dir)
  assert.equal(probe.ok, false)
  assert.match(String(probe.error), /上限/)
  rmSync(dir, { recursive: true, force: true })
})

test('importBundle accepts only real strategies (static check, no execution)', () => {
  const good = 'export default { id: "ok", score(s) { return 0 } }\n'
  const badName = 'export default { id: "x", score(s) { return 0 } }\n' // file name is invalid
  const badCode = 'process.exit(1)\n' // name valid, body is not a strategy
  const dir = makeBundle({
    'strategies/ok.mjs': good,
    'strategies/Bad Name.mjs': badName,
    'strategies/evil.mjs': badCode,
  })
  const result = importer.importBundle(dir, { dryRun: true })
  assert.equal(result.ok, true)
  assert.equal(result.imported.strategies, 1)
  assert.equal(result.skipped.strategies, 2)
  assert.equal(result.errors.length, 2)
  assert.ok(result.errors.some(e => /文件名不合法/.test(e)))
  assert.ok(result.errors.some(e => /export default/.test(e)))
  rmSync(dir, { recursive: true, force: true })
})

test('a valid strategy file is imported byte-for-byte', () => {
  const code = 'export default { id: "carry", score(s) { return s.net ?? 0 } }\n'
  const dir = makeBundle({ 'strategies/carry.mjs': code })
  const result = importer.importBundle(dir, { kinds: ['strategies'] })
  assert.equal(result.ok, true)
  assert.equal(result.imported.strategies, 1)
  const written = readFileSync(join(archive, 'strategies', 'carry.mjs'), 'utf8')
  assert.equal(written, code)
  rmSync(dir, { recursive: true, force: true })
})
