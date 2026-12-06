import { build } from 'esbuild'
import { cp, mkdir, rm, copyFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))
const repo = join(root, '..', '..')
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
console.log('built web shell + runtime')
