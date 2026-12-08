// Freeze each horizon's first daily call, then score it only when its outcome
// can be observed. Benchmark and neutral bands are part of the model version.
const DAY = 86400000
const horizons = { short: { days: 60, band: 0.02 }, long: { days: 270, band: 0.05 } }

export function scoreOutlook(db, outlook, benchmark, now = Date.now()) {
  db.exec(`CREATE TABLE IF NOT EXISTS outlook_spx_v1 (
    horizon TEXT NOT NULL, day INTEGER NOT NULL, started INTEGER NOT NULL, due INTEGER NOT NULL,
    direction TEXT NOT NULL, features TEXT NOT NULL, entry REAL NOT NULL, source TEXT NOT NULL,
    resolved INTEGER, exit REAL, hit INTEGER, PRIMARY KEY (horizon, day)
  )`)
  const day = Math.floor(now / DAY)
  const valid = benchmark?.price > 0 && ['eastmoney', 'tencent', 'sina', 'sina_b'].includes(benchmark?.source)
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const [key, { days, band }] of Object.entries(horizons)) {
      const call = outlook[key]
      if (valid) {
        const price = benchmark.price
        db.prepare(`UPDATE outlook_spx_v1 SET resolved=?, exit=?,
          hit=direction=CASE WHEN ? > entry*(1+?) THEN '偏多' WHEN ? < entry*(1-?) THEN '偏空' ELSE '震荡' END
          WHERE horizon=? AND resolved IS NULL AND due BETWEEN ? AND ?`).run(now, price, price, band, price, band, key, now - 7 * DAY, now)
        if (call.direction !== '未知') db.prepare('INSERT OR IGNORE INTO outlook_spx_v1(horizon,day,started,due,direction,features,entry,source) VALUES(?,?,?,?,?,?,?,?)')
          .run(key, day, now, now + days * DAY, call.direction, JSON.stringify(call.features), price, benchmark.source)
      }
      // Daily forecasts overlap. Use disjoint observation windows when
      // reporting historical accuracy and retain the complete audit history.
      let end = 0, sample = 0, hits = 0
      for (const row of db.prepare('SELECT started,resolved,hit FROM outlook_spx_v1 WHERE horizon=? AND resolved IS NOT NULL AND direction=? ORDER BY day').iterate(key, call.direction)) {
        if (row.started < end) continue
        end = row.resolved
        sample++
        hits += row.hit
      }
      call.validation = { benchmark: 'SPX', days, band, sample, accuracy: sample ? hits / sample : null }
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  return outlook
}
