import { build } from 'esbuild'
import { cp, mkdir, rm, copyFile, stat, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, dirname, basename, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const repo = join(root, '..', '..')
const yuanxiRepo = join(repo, '..', 'Project-YUANSHI')
await rm(join(root, 'shell', 'dist'), { recursive: true, force: true })
await mkdir(join(root, 'shell', 'dist'), { recursive: true })
await build({
  entryPoints: [join(root, 'shell', 'main.jsx')],
  bundle: true,
  minify: true,
  target: ['chrome120'],
  outfile: join(root, 'shell', 'dist', 'bundle.js'),
  loader: { '.css': 'css' },
  define: { 'process.env.NODE_ENV': '"production"' },
})
// esbuild emits CSS next to JS; the shell links it explicitly.
try { await copyFile(join(root, 'shell', 'dist', 'bundle.css'), join(root, 'shell', 'dist', 'bundle.css')) } catch {}
// Runtime copy: the standalone host imports the same DSH host half.
await rm(join(root, 'runtime'), { recursive: true, force: true })
await mkdir(join(root, 'runtime', 'packages'), { recursive: true })
await cp(join(repo, 'packages', 'd01-quant'), join(root, 'runtime', 'packages', 'd01-quant'), { recursive: true })
await cp(join(repo, 'packages', 'market-radar'), join(root, 'runtime', 'packages', 'market-radar'), { recursive: true })
await cp(join(repo, 'package.json'), join(root, 'runtime', 'package.json'))
await copyFile(join(repo, 'client.js'), join(root, 'runtime', 'client.js'))
// Macro training room control script. Its default trainer lookup also looks in
// runtime/tools/yuanshi_macro so an installed app can run the research trainer
// without a checkout (bundled below); DSH/repo runs keep using the sibling repo.
try {
  await mkdir(join(root, 'runtime', 'scripts'), { recursive: true })
  await copyFile(join(repo, 'scripts', 'yuanshi-macro-train.mjs'), join(root, 'runtime', 'scripts', 'yuanshi-macro-train.mjs'))
  // YUANSHI-ONE single-model continuous evolution: worker + control library + core.
const runtimeScripts = ['one-core.mjs', 'one-evolve.mjs', 'one-gate.mjs', 'yuanshi-one.mjs', 'self-evolve.mjs', 'rollback-monitor.mjs', 'rollback-rules.mjs', 'consistency-check.mjs', 'audit-classic-robustness.mjs']
  for (const name of runtimeScripts) {
    await copyFile(join(repo, 'scripts', name), join(root, 'runtime', 'scripts', name))
  }
  // Runtime script manifest: the installed app must never start with a
  // half-copied runtime again (1.0.89 shipped without one-*.mjs and failed to
  // start). Every required script is hashed and verified here; the app reads
  // this manifest for its health/consistency report and the release pipeline
  // runs scripts/check-runtime-manifest.mjs against the installed runtime.
  const manifest = { schema: 'd01.runtime-manifest.v1', builtAt: new Date().toISOString(), required: runtimeScripts, scripts: [] }
  for (const name of runtimeScripts) {
    const file = join(root, 'runtime', 'scripts', name)
    if (!existsSync(file)) throw new Error(`runtime script missing after copy: ${name}`)
    const buf = readFileSync(file)
    manifest.scripts.push({ name, bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex') })
  }
  await writeFile(join(root, 'runtime', 'runtime-manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  console.log(`runtime manifest: ${manifest.scripts.length} required scripts verified`)
} catch (error) {
  // Missing runtime scripts used to be only a warning; an installed app then
  // failed at startup. Make it a hard build failure.
  throw new Error(`runtime script copy/manifest failed: ${error?.message ?? error}`)
}

// YUANSHI model service runtime: the desktop app can start the external model
// service without a checkout. The service imports `perps.*`, `quant.models`
// (which in turn imports `core.control` and `quant.data`), and bootstraps from
// `artifacts/perps/model-{41,42,43}.pt`. Keep Python/torch out of the bundle:
// the interpreter is discovered on the machine at launch (see electron/yuanxi-service.cjs).
const yuanxiRuntime = join(root, 'runtime', 'yuanxi')
const yuanxiSources = [
  ['yuanxi_service', join(yuanxiRepo, 'yuanxi_service')],
  ['perps', join(yuanxiRepo, 'perps')],
  ['quant', join(yuanxiRepo, 'quant')],
  ['core', join(yuanxiRepo, 'core')],
  ['artifacts/perps', join(yuanxiRepo, 'artifacts', 'perps')],
]
function keepRuntimeFile(src) {
  const parts = src.split(sep)
  const base = basename(src)
  if (base === '__pycache__' || base === '.git' || base.endsWith('.pyc')) return false
  // Service unit tests are not needed at runtime; `tests` directories elsewhere
  // (if any) are excluded for the same reason.
  if (parts.includes('tests')) return false
  return true
}
// The sibling YUANSHI checkout is present in the release workspace but not in
// D-01-only CI or a standalone checkout. In that case the shell still builds;
// the app falls back to a sibling/environment service location at launch.
const hasYuanxiRuntime = existsSync(join(yuanxiRepo, 'yuanxi_service')) && existsSync(join(yuanxiRepo, 'artifacts', 'perps'))
if (hasYuanxiRuntime) {
  for (const [relative, source] of yuanxiSources) {
    const target = join(yuanxiRuntime, ...relative.split('/'))
    await mkdir(dirname(target), { recursive: true })
    await cp(source, target, { recursive: true, filter: keepRuntimeFile })
  }
  for (const name of ['requirements-gpu.txt', 'requirements-service.txt']) {
    try { await copyFile(join(yuanxiRepo, name), join(yuanxiRuntime, name)) } catch { /* optional reference file */ }
  }
  // Research trainer for the 元始 training room (Python/torch stay external).
  const macroTrainerSrc = join(yuanxiRepo, 'tools', 'yuanshi_macro')
  if (existsSync(macroTrainerSrc)) {
    const macroTrainerTarget = join(root, 'runtime', 'tools', 'yuanshi_macro')
    await mkdir(macroTrainerTarget, { recursive: true })
    await cp(macroTrainerSrc, macroTrainerTarget, { recursive: true, filter: keepRuntimeFile })
  } else {
    console.warn('Project-YUANSHI/tools/yuanshi_macro not found; training room trainer not bundled')
  }
} else {
  console.warn('Project-YUANSHI sibling not found; skipped runtime/yuanxi bundle (D-01-only build)')
}

async function dirSize(dir) {
  let total = 0
  let files = 0
  async function walk(current) {
    let entries = []
    try { entries = await (await import('node:fs/promises')).readdir(current, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) await walk(full)
      else if (entry.isFile()) { total += (await stat(full)).size; files += 1 }
    }
  }
  await walk(dir)
  return { bytes: total, files }
}
const runtimeSize = await dirSize(join(root, 'runtime'))
console.log(`built web shell + runtime (${(runtimeSize.bytes / 1048576).toFixed(1)} MB, ${runtimeSize.files} files; yuanxi service runtime ${hasYuanxiRuntime ? 'included' : 'not bundled'})`)
