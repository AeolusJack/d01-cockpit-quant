import { readFileSync } from 'node:fs'
import { memoryDb } from '../packages/d01-quant/quant/memory/store.js'
import { importResearch, searchResearch } from '../packages/d01-quant/quant/memory/research-library.js'

const [command, value, source, version] = process.argv.slice(2)
if (command === 'import' && value && source && version) {
  console.log(JSON.stringify(importResearch(memoryDb(), { markdown: readFileSync(value, 'utf8'), source, version })))
} else if (command === 'search' && value) {
  console.log(JSON.stringify(searchResearch(memoryDb(), value), null, 2))
} else {
  throw new Error('usage: research-library.mjs import FILE SOURCE VERSION | search QUERY')
}
