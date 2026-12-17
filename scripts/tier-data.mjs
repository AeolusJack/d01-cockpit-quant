#!/usr/bin/env node
/** CLI for hot/cold maintenance and training dataset export. */
import { maintain, storageStatus, exportTraining, trainingInfo } from '../packages/d01-quant/quant/data-lifecycle.js'

const args = new Set(process.argv.slice(2))
const value = (name, fallback) => {
  const index = process.argv.indexOf(name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}
if (args.has('--status')) {
  console.log(JSON.stringify(storageStatus(), null, 2))
} else if (args.has('--export-training')) {
  const result = await exportTraining({ limit: Number(value('--limit', 100000)) })
  console.log(JSON.stringify(result, null, 2))
} else if (args.has('--training-info')) {
  console.log(JSON.stringify(trainingInfo(), null, 2))
} else {
  const result = await maintain({
    hotCapGb: Number(value('--hot-cap-gb', 5)),
    retentionDays: Number(value('--retention-days', 14)),
    vacuum: !args.has('--no-vacuum'),
  })
  console.log(JSON.stringify(result, null, 2))
}
