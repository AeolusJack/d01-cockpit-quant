/**
 * Version and self-update support for the d01-suite bundle.
 *
 * The panel shows its own version and offers a one-click update. Nothing here
 * decides policy on its own: the Host half asks the running plugin manager to
 * reinstall the bundle from a pinned Git commit, so the same code path the
 * plugin manager UI uses also runs from inside the panel.
 *
 * Three upstream reads, all cached:
 *
 * - `api.github.com` for the newest commit on the default branch;
 * - jsDelivr for that commit's `package.json` (the published version);
 * - raw.githubusercontent.com as a second opinion when jsDelivr is blocked.
 *
 * A failed check never throws: it returns `error`, and the panel keeps showing
 * the installed version instead of an error page.
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { request } from './net.js'

/** Package name of the bundle this panel ships in. */
export const BUNDLE = 'd01-suite'
/** Public repository, linked from the panel. */
export const REPO = 'https://github.com/AeolusJack/d01-cockpit-quant'

const SLUG = 'AeolusJack/d01-cockpit-quant'
const BRANCH = 'private-evolution'
/** Root manifest of the bundle: `packages/market-radar/` is two levels down. */
const MANIFEST = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json')
const GITHUB_HEADERS = { Accept: 'application/vnd.github+json' }

/** Installed version, read from the manifest that shipped with this copy. */
export function installedVersion() {
  try {
    const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'))
    return typeof manifest.version === 'string' ? manifest.version : null
  } catch {
    return null
  }
}

/** Compare two `x.y.z` strings; returns 1, 0 or -1. Unparsable input ranks lowest. */
export function compareVersions(left, right) {
  const parse = value => String(value ?? '').split('.').map(part => Number.parseInt(part, 10) || 0)
  const a = parse(left)
  const b = parse(right)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
}

/** Newest commit on the default branch. */
function headCommit() {
  return fresh('update.commit', 300000, async () => {
    const text = await request(`https://api.github.com/repos/${SLUG}/commits/${BRANCH}`, {
      headers: GITHUB_HEADERS,
      timeout: 9000,
    })
    const body = JSON.parse(text)
    const sha = String(body?.sha ?? '')
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('github returned no commit sha')
    return {
      sha,
      date: body?.commit?.committer?.date ?? null,
      message: String(body?.commit?.message ?? '').split('\n')[0].slice(0, 120),
    }
  })
}

/** `package.json` at one ref, preferring jsDelivr (no rate limit, CDN-cached). */
async function manifestAt(ref) {
  const sources = [
    `https://cdn.jsdelivr.net/gh/${SLUG}@${ref}/package.json`,
    `https://raw.githubusercontent.com/${SLUG}/${ref}/package.json`,
  ]
  let lastError = null
  for (const url of sources) {
    try {
      const body = JSON.parse(await request(url, { timeout: 9000 }))
      if (typeof body?.version === 'string') return body
      lastError ??= new Error(`${url} carried no version`)
    } catch (error) {
      lastError = error
    }
  }
  throw lastError ?? new Error('no manifest source answered')
}

/** Published version of the newest commit. */
function headManifest(sha) {
  return fresh(`update.manifest.${sha}`, 300000, () => manifestAt(sha))
}

/**
 * Cache that never hides a failed refresh.
 *
 * `cached()` in net.js returns the stale value when the reload throws, which is
 * right for a price feed and wrong here: a GitHub hiccup would leave the badge
 * saying "already latest" forever. This keeps the last good answer *and* the
 * error, so the panel can say the check failed instead of lying.
 */
const memo = new Map()
function fresh(key, ttl, loader) {
  const hit = memo.get(key)
  if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.value)
  return loader()
    .then(value => {
      memo.set(key, { value, at: Date.now(), error: null })
      return value
    })
    .catch(error => {
      if (hit) {
        hit.error = String(error?.message ?? error).slice(0, 160)
        return hit.value
      }
      throw error
    })
}

/** Forget the cached commit, so the next check really asks GitHub. */
export function forgetUpdateCache() {
  memo.clear()
}

/** Version state for the panel; a failed check reports `error` instead of throwing. */
export async function versionState(options = {}) {
  const current = installedVersion()
  const checkedAt = Date.now()
  if (options.force) memo.clear()
  try {
    const head = await headCommit()
    const manifest = await headManifest(head.sha)
    const latest = String(manifest.version)
    const stale = [...memo.values()].find(entry => entry.error)
    return {
      bundle: BUNDLE,
      repo: REPO,
      current,
      latest,
      behind: current === null ? false : compareVersions(latest, current) > 0,
      commit: head.sha,
      commitShort: head.sha.slice(0, 7),
      date: head.date,
      message: head.message,
      notes: typeof manifest.d01Suite?.notes === 'string' ? manifest.d01Suite.notes : null,
      checkedAt,
      // Present only when the last refresh failed: the version above is then
      // whatever GitHub told us last time, and the panel says so.
      staleError: stale?.error ?? null,
    }
  } catch (error) {
    return {
      bundle: BUNDLE,
      repo: REPO,
      current,
      latest: null,
      behind: false,
      error: String(error?.message ?? error).slice(0, 200),
      checkedAt,
    }
  }
}
