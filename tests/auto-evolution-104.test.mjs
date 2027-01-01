/**
 * 1.0.104: fully automatic evolution/experience (no human approval), token
 * windows/budget, and pruning experiences not useful to evolution.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ROOT = mkdtempSync(join(tmpdir(), 'd01-auto-evo-'))
process.env.D01_STATE_DIR = ROOT
process.on('exit', () => { try { rmSync(ROOT, { recursive: true, force: true }) } catch {} })

const store = await import('../packages/d01-quant/quant/memory/store.js')
const exps = await import('../packages/d01-quant/quant/memory/experiences.js')
const llm = await import('../packages/d01-quant/quant/llm.js')

test('experience auto outcome: pass→validated, reverse→falsified, noise→expired, insufficient→retry', () => {
  assert.equal(exps.experienceAutoOutcome({ enough: true, verdict: { label: '方向一致' } }), 'validated')
  assert.equal(exps.experienceAutoOutcome({ enough: true, verdict: { label: '反向更强' } }), 'falsified')
  assert.equal(exps.experienceAutoOutcome({ enough: true, verdict: { label: '无差异' } }), 'expired')
  assert.equal(exps.experienceAutoOutcome({ enough: false, verdict: { label: '样本不足' } }), 'insufficient')
})

test('auto experience retention: validated rules stay; stale candidates with verdicts are pruned; fresh candidates kept', async () => {
  const db = store.memoryDb()
  const mk = (title, status, ageHours, verdict) => {
    const r = exps.proposeExperience({ title, hypothesis: `${title} 可证伪假设`, scope: { key: 'BTCUSDT' }, testSpec: { key: 'BTCUSDT', transformMode: 'normal' }, source: 'meta' }, { db, source: 'meta' })
    const id = r.experience.id
    const ts = Date.now() - ageHours * 3600000
    db.prepare('UPDATE memory_experiences SET status = ?, metrics = ?, updated_at = ?, created_at = ?, approved_by = ? WHERE id = ?').run(
      status, JSON.stringify(verdict ? { verdict: { label: verdict }, sample: verdict === '样本不足' ? 2 : 12 } : {}), ts, ts, status === 'validated' ? 'auto-evolve' : null, id)
    return id
  }
  const oldValidated = mk('已验证规则', 'validated', 72)
  const oldStale = mk('旧候选', 'candidate', 48, '样本不足')
  const fresh = mk('新候选', 'candidate', 1, '样本不足')
  const r = await exps.autoEvolveExperiences({ db, maxValidate: 0 })
  assert.equal(r.pruned.includes(oldStale), true, 'stale candidate with verdict must be pruned')
  assert.equal(r.pruned.includes(oldValidated), false, 'validated rule must stay')
  assert.equal(r.pruned.includes(fresh), false, 'fresh candidate must stay for retry')
  const remain = db.prepare('SELECT id, status FROM memory_experiences').all()
  assert.ok(remain.some(x => x.id === oldValidated && x.status === 'validated'))
  assert.ok(remain.some(x => x.id === fresh && x.status === 'candidate'))
  assert.ok(!remain.some(x => x.id === oldStale))
  // no human approval gate: auto transition to validated only needs an approver string
  assert.equal(exps.canTransition('candidate', 'validating'), true)
  const auto = exps.transitionExperience(fresh, 'validated', { approvedBy: 'auto-evolve', db })
  assert.equal(auto.ok, false, 'candidate→validated is not a valid transition')
})

test('LLM usage ledger + daily budget guard (token window)', async () => {
  const file = llm.llmUsageFile()
  assert.equal(existsSync(file), false)
  llm.recordLlmUsage({ task: 'brain', model: 'deepseek-flash', usage: { prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 30 } })
  llm.recordLlmUsage({ task: 'actors', model: 'deepseek-flash', usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 } })
  const st = llm.llmUsageStatus({ llm: { dailyTokenBudget: 1000, intervalMin: 60, actorScanMinutes: 60, metaEveryHours: 6 } })
  assert.equal(st.ok, true)
  assert.equal(st.today.calls, 2)
  assert.equal(st.today.totalTokens, 180)
  assert.equal(st.remaining, 820)
  assert.equal(st.callsLastHour, 2)
  assert.equal(st.windowMinutes.actors, 60)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).recent.length, 2)
  // over budget: requestJson must refuse BEFORE any network call
  llm.recordLlmUsage({ task: 'brain', usage: { prompt_tokens: 2000, completion_tokens: 500 } })
  await assert.rejects(
    () => llm.requestJson({ task: 'test', config: { llm: { enabled: true, apiKey: 'x', baseUrl: 'http://127.0.0.1:1', dailyTokenBudget: 1000, maxTokens: 8000 } }, system: 'x', user: 'y' }),
    /日 token 预算已用尽/,
  )
})

test('1.0.104 wiring: headless auto experience scheduler, batched hourly actors, no manual confirmation UI, backupKeep=1', () => {
  const read = p => readFileSync(new URL(p, import.meta.url), 'utf8')
  const idx = read('../packages/d01-quant/index.js')
  const actors = read('../packages/d01-quant/quant/world/actors.js')
  const exp = read('../packages/d01-quant/quant/memory/experiences.js')
  const client = read('../packages/d01-quant/client.js')
  const retention = read('../packages/d01-quant/quant/retention.js')
  assert.match(idx, /autoEvolveExperiences\(\{ db, maxValidate: 4/)
  assert.match(idx, /autoMetaPropose\(\{ db, config: cfg, metrics/)
  assert.match(idx, /15 \* 60 \* 1000/)
  assert.match(idx, /autoEvolveExperiences\(\{ db: mem\(\), maxValidate: Number\(body\.maxValidate \?\? 20\)/)
  assert.match(idx, /'llm\/usage'/)
  assert.match(actors, /only send headlines we have never sent before/)
  assert.match(actors, /task: 'actors'/)
  assert.match(actors, /maxTokens: 4500/)
  assert.match(actors, /no-new-headlines/)
  assert.match(actors, /actorScanMinutes/)
  assert.doesNotMatch(exp, /晋级为已验证需要人工确认/)
  assert.match(exp, /autoEvolveExperiences/)
  assert.match(exp, /autoMetaPropose/)
  assert.match(exp, /approvedBy: outcome === 'validated' \? 'auto-evolve'/)
  assert.doesNotMatch(client, /人工确认晋级/)
  assert.match(client, /正\/反机械检验通过即自动晋级/)
  assert.match(retention, /backupKeep: 1/)
})
