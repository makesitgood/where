// tag-prune.js
// Removes low-value tags from freesound-tags.json so the LLM prompt menu stays useful.
//
// Drops a tag if any of these is true:
//   - seen fewer than --min times (default 2; one-off tags are mostly typos/noise)
//   - junk: purely numeric, too long, or contains characters other than letters/digits/-/_
//   - irrelevant: it has category data and none of it is in the allowed categories
//     (default Soundscapes, Sound effects; override with --categories)
//
// Usage:
//   node tag-prune.js            # dry run: prints what would go, writes nothing
//   node tag-prune.js --apply    # writes a backup to ./backups/, then prunes
//   node tag-prune.js --min 3 --categories "Soundscapes,Sound effects,Speech"
//   node tag-prune.js --file path.json

const fs = require('fs').promises;
const { isRelevant } = require('./tag-snowball');

function arg(name, fallback) {
    const i = process.argv.indexOf(`--${name}`);
    return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const APPLY = process.argv.includes('--apply');
const MIN_COUNT = parseInt(arg('min', '2'), 10);
const FILE = arg('file', './freesound-tags.json');
const ALLOWED = arg('categories', 'Soundscapes,Sound effects').split(',').map(c => c.trim());

function isJunk(tag) {
    return /^\d+$/.test(tag) || tag.length > 40 || !/^[\p{L}\p{N}_-]+$/u.test(tag);
}

function reason(tag, entry) {
    if (isJunk(tag)) return 'junk';
    if (entry.count < MIN_COUNT) return 'rare';
    if (!isRelevant(entry, ALLOWED)) return 'irrelevant';
    return null;
}

async function main() {
    const db = JSON.parse(await fs.readFile(FILE, 'utf-8'));
    const entries = Object.entries(db.tags);

    const dropped = { junk: [], rare: [], irrelevant: [] };
    const kept = [];
    for (const [tag, entry] of entries) {
        const why = reason(tag, entry);
        if (why) dropped[why].push(tag);
        else kept.push([tag, entry]);
    }

    console.log(`Tags: ${entries.length} -> ${kept.length} (min count ${MIN_COUNT}, allowed: ${ALLOWED.join(', ')})`);
    for (const [why, list] of Object.entries(dropped)) {
        console.log(`  ${why.padEnd(10)} ${String(list.length).padStart(5)}   e.g. ${list.slice(0, 8).join(', ')}`);
    }

    if (!APPLY) {
        console.log('\nDry run. Re-run with --apply to write changes.');
        return;
    }

    const backup = `./backups/freesound-tags-prune-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    await fs.mkdir('./backups', { recursive: true });
    await fs.copyFile(FILE, backup);
    console.log(`\n💾 Backup: ${backup}`);

    db.tags = Object.fromEntries(kept);
    db.total_tags = kept.length;
    db.last_updated = new Date().toISOString();
    // Drop expanded markers for removed tags so they aren't skipped if rediscovered
    if (db.expanded_tags) db.expanded_tags = db.expanded_tags.filter(t => db.tags[t]);
    await fs.writeFile(FILE, JSON.stringify(db, null, 2));
    console.log(`✅ Wrote ${FILE}`);
}

main().catch(err => { console.error(err); process.exit(1); });
