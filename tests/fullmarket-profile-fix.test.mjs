import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { liveRunArgs, resolveLiveScript } from '../scripts/yuanshi-macro-train.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const read = rel => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('FullMarketNet live: model uses checkpoint profile layout (4 rows), not due-profile subset len(ds.profiles)=2 → no emb_profile size mismatch', () => {
  const live = read('../apps/desktop/runtime/tools/yuanshi_macro/fullmarket/live.py')
  assert.match(live, /ckpt_profiles = list\(ckpt\.get\("profiles"\) or ds\.profiles\)/)
  assert.match(live, /n_prof_ckpt = max\(1, len\(ckpt_profiles\)\)/)
  assert.match(live, /_wp = _sd\.get\("emb_profile\.weight"\)/)
  assert.match(live, /n_prof_ckpt = max\(1, int\(_wp\.shape\[0\]\)\)/)
  assert.match(live, /prof_idx = ckpt_profiles\.index\(profile\)/)
  assert.match(live, /FMM\.build_model\(ds\.Fa, ds\.Fm, len\(keys\), n_kinds=n_kinds_ckpt, n_profiles=n_prof_ckpt\)/)
  assert.doesNotMatch(live, /n_profiles=len\(ds\.profiles\)/, 'must not size embedding by due subset')
  // The Project-YUANSHI copy actually used by the live loop must carry the same fix.
  const project = 'C:/deepseek-harness/repos/Project-YUANSHI/tools/yuanshi_macro/fullmarket/live.py'
  if (existsSync(project)) {
    const py = readFileSync(project, 'utf8')
    assert.match(py, /n_profiles=n_prof_ckpt/)
    assert.match(py, /ckpt_profiles\.index\(profile\)/)
  }
})

test('macro live launch: resolver prefers fullmarket/live.py; args are real fullmarket flags; python/refresh/stale-error restart fixed', () => {
  const script = read('../scripts/yuanshi-macro-train.mjs')
  // resolver order: fullmarket before legacy tools/yuanshi_macro/live.py ({run,status,smoke} CLI)
  assert.match(script, /candidates\.push\(join\(dirname\(trainer\), 'fullmarket', 'live\.py'\)\)\s*\n\s*candidates\.push\(join\(dirname\(trainer\), 'live\.py'\)\)/)
  const liveScript = resolveLiveScript({ env: {} })
  assert.ok(liveScript, 'live script resolved')
  assert.equal(basename(dirname(liveScript)), 'fullmarket', `must resolve fullmarket live script, got ${liveScript}`)
  assert.equal(basename(liveScript), 'live_v3.py', 'ONE model (FullMarketNetV3 ALL) → live_v3.py preferred')
  const args = liveRunArgs('C:/tmp/state', { days: 7, device: 'auto', ckpt: 'C:/ckpt.pt', dataDir: 'C:/data', threshold: 0.14, refreshCmd: '"py" refresh.py --once' })
  for (const flag of ['--loop', '--state-dir', '--ckpt', '--data-dir', '--threshold', '--refresh-cmd', '--days', '--interval', '--grace', '--device']) assert.ok(args.includes(flag), `liveRunArgs includes ${flag}`)
  assert.ok(!args.includes('--warmup-days'), 'legacy unsupported flags removed')
  // startLiveMacro builds real args from deploy, prefers torch python, treats alive-but-error as stale and respawns
  assert.match(script, /const ckpt = options\.ckpt \?\? deploy\.ckptPath \?\? deploy\.modelPath \?\? null/)
  assert.match(script, /const dataDir = options\.dataDir \?\? deploy\.dataDir/)
  assert.match(script, /const refreshCmd = String\(options\.refreshCmd \?\? deploy\.refreshCmd \?\? ''\)\.trim\(\) \|\| autoRefreshCmd/)
  assert.match(script, /function liveErrored\(rt\)/)
  assert.match(script, /if \(rt\.alive && !liveErrored\(rt\)\)/)
  assert.match(script, /if \(rt\.alive && liveErrored\(rt\)\)/)
  assert.match(script, /join\('C:\\\\deepseek-harness', '\.venv', 'Scripts', 'python\.exe'\)/)
  assert.match(script, /dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python'/)
})
