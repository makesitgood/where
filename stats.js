#!/usr/bin/env node
// Usage numbers from the app's own privacy-friendly counters.
//   node stats.js         last 14 days
//   node stats.js 30      last 30 days
const { db } = require('./db');

const days = parseInt(process.argv[2], 10) || 14;
const since = new Date(Date.now() - (days - 1) * 864e5).toISOString().slice(0, 10);
const q = (sql, ...a) => db.prepare(sql).all(...a);

console.log(`\nWhere? — last ${days} days (since ${since}, UTC)\n`);

const perDay = q(`
    SELECT day,
        COUNT(DISTINCT CASE WHEN kind = 'visit' THEN visitor END) AS visitors,
        SUM(kind = 'visit') AS visits,
        SUM(kind = 'generate') AS generated,
        SUM(kind = 'share_created') AS shared,
        SUM(kind = 'share_opened') AS opened,
        SUM(kind = 'listen') AS listened
    FROM hits WHERE day >= ? GROUP BY day ORDER BY day DESC`, since);
if (perDay.length === 0) { console.log('No data yet.'); process.exit(0); }

const pad = (v, n) => String(v ?? 0).padStart(n);
console.log('day         visitors visits  scenes  shares-made  shares-opened  listened');
for (const r of perDay) {
    console.log(`${r.day}  ${pad(r.visitors, 8)} ${pad(r.visits, 6)} ${pad(r.generated, 7)} ${pad(r.shared, 12)} ${pad(r.opened, 14)} ${pad(r.listened, 9)}`);
}

const list = (title, sql) => {
    const rows = q(sql, since);
    console.log(`\n${title}`);
    rows.forEach(r => console.log(`  ${pad(r.n, 5)}  ${r.k}`));
};
list('Where visitors came from (visits)', `SELECT ref AS k, COUNT(*) AS n FROM hits WHERE kind='visit' AND day >= ? GROUP BY ref ORDER BY n DESC LIMIT 15`);
list('Countries (visits)', `SELECT COALESCE(country,'?') AS k, COUNT(*) AS n FROM hits WHERE kind='visit' AND day >= ? GROUP BY country ORDER BY n DESC LIMIT 15`);
list('Devices (visits)', `SELECT device || CASE WHEN standalone THEN ' (installed app)' ELSE '' END AS k, COUNT(*) AS n FROM hits WHERE kind='visit' AND day >= ? GROUP BY device, standalone ORDER BY n DESC`);
const ret = q(`SELECT SUM(is_return) AS r, COUNT(*) AS n FROM hits WHERE kind='visit' AND day >= ?`, since)[0];
if (ret.n) console.log(`\nReturning visitors: ${Math.round(100 * ret.r / ret.n)}% of visits`);
