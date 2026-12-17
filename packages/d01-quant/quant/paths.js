/**
 * Where the plugin keeps its mutable state.
 *
 * It used to be `quant/state/` next to the code, which is fine for a single local
 * checkout but wrong for anything installed: bundles live in the profile's
 * `node_modules`, and both `remove_bundle` and a panel update delete that directory
 * before installing the new version — so keys, the paper book, the round in flight
 * and the execution trace were wiped by every upgrade.
 *
 * Now the state lives under the user's home (`~/.dsh/d01-quant/state`, or
 * `D01_STATE_DIR` when set), which survives upgrades and is shared by the dev
 * checkout and the installed copy. The first time it is used we copy whatever the
 * old in-package folder still holds, so nothing is lost.
 */
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const LEGACY = join(here, 'state')

const ROOT = (process.env.D01_STATE_DIR ?? '').trim() || join(homedir(), '.dsh', 'd01-quant')
const DIR = join(ROOT, 'state')
const MARKER = join(DIR, '.migrated')

// State files worth carrying over, in the order they matter.
const CARRIED = ['config.json', 'trading.json', 'session.json', 'paper.json', 'execution.json', 'archive']

let ready = false

function migrate() {
  mkdirSync(DIR, { recursive: true })
  if (existsSync(MARKER)) return
  try {
    for (const name of CARRIED) {
      const from = join(LEGACY, name)
      const to = join(DIR, name)
      if (!existsSync(from) || existsSync(to)) continue
      cpSync(from, to, { recursive: true, force: false, errorOnExist: false })
    }
  } catch {
    // A failed copy must never stop the plugin; worst case the user re-enters keys.
  }
  try {
    writeFileSync(MARKER, `${new Date().toISOString()}\nfrom=${LEGACY}\n`)
  } catch {
    /* ignore */
  }
}

export function stateDir() {
  if (!ready) {
    ready = true
    migrate()
  }
  return DIR
}

export function legacyStateDir() {
  return LEGACY
}

/**
 * Cold history can live on another disk; it is deliberately outside the hot
 * state directory so it never counts toward the hot-data cap.
 */
export function stateRoot() {
  return ROOT
}

export function coldDir() {
  return (process.env.D01_COLD_DIR ?? '').trim() || join(ROOT, 'cold')
}
