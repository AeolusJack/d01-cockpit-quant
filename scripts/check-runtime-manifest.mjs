#!/usr/bin/env node
/**
 * Verify an installed/built runtime against runtime-manifest.json.
 * Usage: node scripts/check-runtime-manifest.mjs --runtime <apps/desktop/runtime>
 * Exit 0 only when every required script exists and its sha256 matches.
 */
import { checkRuntimeManifest } from './consistency-check.mjs'

const args = process.argv.slice(2)
let runtime = null
for (let i = 0; i < args.length; i++) if (args[i] === '--runtime') runtime = args[i + 1]
if (!runtime) {
  runtime = new URL('../apps/desktop/runtime', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
}
const result = checkRuntimeManifest(runtime)
console.log(JSON.stringify({ runtime, ok: result.ok, skipped: Boolean(result.skipped), note: result.note ?? null, manifest: result.manifest ?? null, issues: result.issues ?? [] }, null, 2))
process.exit(result.ok ? 0 : 1)
