#!/usr/bin/env node
// Read feedback notes left through the app.
//   node notes.js              unread notes, newest first
//   node notes.js --all        everything
//   node notes.js --read       mark everything shown as read
//   node notes.js --delete 12  delete one note
const { db } = require('./db');

const args = process.argv.slice(2);
const delIdx = args.indexOf('--delete');
if (delIdx !== -1) {
    const id = parseInt(args[delIdx + 1], 10);
    console.log(db.prepare('DELETE FROM feedback_notes WHERE id = ?').run(id).changes ? `Deleted #${id}` : `No note #${id}`);
    process.exit(0);
}

const rows = db.prepare(`SELECT * FROM feedback_notes ${args.includes('--all') ? '' : 'WHERE read = 0'} ORDER BY id DESC LIMIT 200`).all();
if (rows.length === 0) console.log('No notes.');
for (const r of rows) {
    console.log(`\n#${r.id}  ${r.created_at} UTC${r.read ? '' : '  (new)'}${r.contact ? `  — ${r.contact}` : ''}`);
    console.log(r.message);
    if (r.context) console.log(`   ↳ ${r.context.replace(/\n/g, ' ')}`);
}
if (args.includes('--read') && rows.length) {
    db.prepare(`UPDATE feedback_notes SET read = 1 WHERE id IN (${rows.map(r => r.id).join(',')})`).run();
    console.log(`\nMarked ${rows.length} as read.`);
}
