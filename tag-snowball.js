// tag-snowball.js
// Grows freesound-tags.json outward from tags it already knows.
//
// Freesound's API has no "list all tags" endpoint, so we discover tags by reading
// the tags on sounds. Instead of a hand-written list of search terms, each round:
//   1. picks the most frequent known tag we haven't expanded yet
//   2. fetches sounds carrying that tag (filter=tag:<tag>)
//   3. adds every tag found on those sounds to the database
// New frequent tags get expanded in later rounds, so the corpus follows the data.
//
// Usage:
//   node tag-snowball.js                  # 100 expansions
//   node tag-snowball.js --max 500        # more expansions
//   node tag-snowball.js --pages 3        # pages (15 sounds each) per tag, default 2
//   node tag-snowball.js --file path.json # use another database file
//   node tag-snowball.js --categories "Soundscapes,Sound effects,Speech"
//
// Relevance: only sounds in the allowed top-level Freesound categories are read, so
// tags that only exist on music/instrument/speech sounds never enter the corpus.
// Default allowed: Soundscapes, Sound effects. Use `npm run tags:prune` to clean up.
//
// Resumable: expanded tags and seen sound ids are saved in the database file.

const fs = require('fs').promises;
const { searchFreesound } = require('./tag-sampler');
const { scrapePopularTags } = require('./tag-scraper');
require('dotenv').config();

function arg(name, fallback) {
    const i = process.argv.indexOf(`--${name}`);
    return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const MAX_EXPANSIONS = parseInt(arg('max', '100'), 10);
const PAGES = parseInt(arg('pages', '2'), 10);
const FILE = arg('file', './freesound-tags.json');
const PAGE_SIZE = 15;
const ALLOWED_CATEGORIES = arg('categories', 'Soundscapes,Sound effects')
    .split(',').map(c => c.trim()).filter(Boolean);

// A tag is relevant if we know nothing about its categories yet, or any of them is allowed.
// Categories are stored as "Top level > Sub level".
function isRelevant(entry, allowed = ALLOWED_CATEGORIES) {
    if (!entry.categories || entry.categories.length === 0) return true;
    return entry.categories.some(c => allowed.includes(c.split(' > ')[0]));
}

function categoryFilter() {
    return `category:(${ALLOWED_CATEGORIES.map(c => `"${c}"`).join(' OR ')})`;
}

async function loadDatabase() {
    try {
        return JSON.parse(await fs.readFile(FILE, 'utf-8'));
    } catch {
        return {
            last_updated: null,
            source: 'api_sample',
            total_tags: 0,
            total_sounds_sampled: 0,
            tags: {}
        };
    }
}

async function save(db, tags) {
    // Sort by frequency (note: JS puts integer-like keys such as "1" first regardless)
    db.tags = Object.fromEntries(Object.entries(tags).sort((a, b) => b[1].count - a[1].count));
    db.total_tags = Object.keys(db.tags).length;
    db.last_updated = new Date().toISOString();
    await fs.writeFile(FILE, JSON.stringify(db, null, 2));
}

function addSound(tags, sound) {
    if (!ALLOWED_CATEGORIES.includes(sound.category)) return false;
    for (const raw of sound.tags || []) {
        const tag = raw.toLowerCase();
        if (!tags[tag]) tags[tag] = { count: 0, categories: [], source: 'snowball' };
        tags[tag].count++;
        if (sound.category && sound.subcategory) {
            const cat = `${sound.category} > ${sound.subcategory}`;
            if (!tags[tag].categories.includes(cat)) tags[tag].categories.push(cat);
        }
    }
    return true;
}

async function main() {
    if (!process.env.FREESOUND_API_KEY) {
        console.error('❌ FREESOUND_API_KEY not found in .env');
        process.exit(1);
    }

    const db = await loadDatabase();
    const tags = db.tags;
    const expanded = new Set(db.expanded_tags || []);
    const seenSounds = new Set(db.seen_sound_ids || []);
    console.log(`📖 ${Object.keys(tags).length} known tags, ${expanded.size} already expanded`);
    console.log(`🎯 Allowed categories: ${ALLOWED_CATEGORIES.join(', ')}`);

    // Seed with Freesound's popular-tags page (count 0 so they get expanded early)
    const popular = await scrapePopularTags();
    let seeded = 0;
    for (const tag of popular) {
        if (!tags[tag]) {
            tags[tag] = { count: 0, categories: [], source: 'scrape' };
            seeded++;
        }
    }
    console.log(`🌱 Seeded ${seeded} new tags from the browse page`);

    let newSounds = 0;
    for (let round = 1; round <= MAX_EXPANSIONS; round++) {
        // Next tag to expand: seeds first (count 0 = never sampled), then most frequent
        const candidates = Object.entries(tags).filter(([t, v]) => !expanded.has(t) && isRelevant(v));
        if (candidates.length === 0) {
            console.log('✅ Nothing left to expand');
            break;
        }
        const seedCandidates = candidates.filter(([, v]) => v.source === 'scrape' && v.count === 0);
        const pool = seedCandidates.length ? seedCandidates : candidates;
        const [tag] = pool.sort((a, b) => b[1].count - a[1].count)[0];

        const before = Object.keys(tags).length;
        let soundsThisTag = 0;
        for (let page = 1; page <= PAGES; page++) {
            const sounds = await searchFreesound('', PAGE_SIZE, page, 0, `&filter=${encodeURIComponent(`tag:"${tag}" ${categoryFilter()}`)}`);
            if (sounds.length === 0) break;
            for (const sound of sounds) {
                if (seenSounds.has(sound.id)) continue;
                seenSounds.add(sound.id);
                if (addSound(tags, sound)) soundsThisTag++;
            }
        }
        expanded.add(tag);
        newSounds += soundsThisTag;

        const gained = Object.keys(tags).length - before;
        console.log(`[${round}/${MAX_EXPANSIONS}] ${tag}: ${soundsThisTag} new sounds, +${gained} tags (total ${Object.keys(tags).length})`);

        db.expanded_tags = [...expanded];
        db.seen_sound_ids = [...seenSounds];
        db.total_sounds_sampled = (db.total_sounds_sampled || 0) + soundsThisTag;
        await save(db, tags);
    }

    console.log(`\n📊 Done: ${newSounds} new sounds, ${Object.keys(tags).length} tags total, ${expanded.size} expanded`);
    console.log('Next: npm run tags:prune (dry run first), then restart the server (it re-warms the LLM cache, ~2 min)');
}

if (require.main === module) {
    main().catch(err => { console.error(err); process.exit(1); });
}

module.exports = { isRelevant };
