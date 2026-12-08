// Child of isolated-check.mjs. Refuse to mount the host unless this process
// received a disposable paper root with no configured credentials.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { resolve, join, dirname } from 'node:path'
import { tmpdir } from 'node:os'

const minutes = Number(process.argv[2])
assert(Number.isInteger(minutes) && minutes >= 1 && minutes <= 4320)
const home = resolve(process.env.HOME)
assert.equal(dirname(home), resolve(tmpdir()))
assert(home.split(/[\\/]/).at(-1).startsWith('d01-accept-'))
assert.equal(process.env.D01_STATE_DIR, join(home,'book'))
const { venueInfo } = await import('../apps/desktop/runtime/packages/d01-quant/quant/execution.js')
const venue = venueInfo()
assert(venue.mode === 'paper' && !venue.live && !venue.liveEnabled && !venue.configured && venue.simulated)
const { startServer } = await import('../apps/desktop/server/server.mjs')
const server = await startServer()
const call = async path => {
  const r = await fetch(server.url + '/d01/api/' + path, { headers: { 'x-d01-window': server.windowToken }, signal: AbortSignal.timeout(120000) })
  assert.equal(r.status, 200)
  return r.json()
}
const begin = Date.now()
try {
  assert.equal((await call('health')).config.universe, 2)
  assert.equal((await call('start?hours=72')).session.status, 'running')
  do {
    const mark = Date.now()
    const snap = await call('snapshot?tick=1')
    assert.equal(snap.venue.mode, 'paper')
    console.log(JSON.stringify({ at: new Date().toISOString(), tickMs: Date.now()-mark, mode: snap.venue.mode,
      session: snap.session.status, usable: snap.instruments.filter(row => row.dataQuality === 'live').length,
      failures: snap.failures.length, rssMiB: Math.round(process.memoryUsage().rss/1048576) }))
    await delay(Math.max(0, Math.min(mark + 60000, begin + minutes * 60000) - Date.now()))
  } while (Date.now() < begin + minutes * 60000)
} finally {
  try { assert.equal((await call('stop?reason=paper-soak')).session.status,'stopped') }
  finally { await server.close() }
}
console.log('paper soak finished', { seconds: Math.round((Date.now()-begin)/1000) })
