import { migrateKnowledge, rollbackKnowledge } from '../packages/d01-quant/quant/memory/knowledge-snapshot.js'

const [action, generation] = process.argv.slice(2)
if (action === 'snapshot') console.log(JSON.stringify(migrateKnowledge()))
else if (action === 'rollback') console.log(JSON.stringify(rollbackKnowledge(Number(generation))))
else throw Error('用法：node scripts/knowledge-migrate.mjs snapshot | rollback <generation>')
