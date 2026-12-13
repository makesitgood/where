// update-tags.js
// Monthly update script to keep tag database fresh

const { scrapePopularTags } = require('./tag-scraper');
const { sampleSearchTerm } = require('./tag-sampler');
const fs = require('fs').promises;
require('dotenv').config();

// Additional search terms to add variety in monthly updates
const UPDATE_SEARCH_TERMS = [
    'door', 'explosion', 'scream', 'laugh', 'applause', 'wind', 'rain',
    'traffic', 'crowd', 'restaurant', 'cafe', 'office', 'nature'
];

async function incrementalUpdate() {
    console.log('╔════════════════════════════════════════╗');
    console.log('║  Freesound Tag Database - Update      ║');
    console.log('╚════════════════════════════════════════╝');
    console.log('');
    
    // Load existing database
    let tagDatabase;
    try {
        const data = await fs.readFile('./freesound-tags.json', 'utf-8');
        tagDatabase = JSON.parse(data);
        console.log(`📖 Loaded database: ${Object.keys(tagDatabase.tags).length} tags`);
        console.log(`   Last updated: ${tagDatabase.last_updated}`);
    } catch (error) {
        console.error('❌ No existing database found. Run tag-sampler.js first.');
        process.exit(1);
    }
    
    // Create backup
    const backupPath = `./backups/freesound-tags-${new Date().toISOString().split('T')[0]}.json`;
    await fs.mkdir('./backups', { recursive: true });
    await fs.writeFile(backupPath, JSON.stringify(tagDatabase, null, 2));
    console.log(`💾 Created backup at ${backupPath}`);
    console.log('');
    
    // Sample additional sounds from update terms (3 pages = ~45 sounds per term)
    console.log(`🔄 Sampling ${UPDATE_SEARCH_TERMS.length} search terms (3 pages each)...`);
    let totalSampled = 0;
    
    for (const searchTerm of UPDATE_SEARCH_TERMS) {
        const sampled = await sampleSearchTerm(searchTerm, tagDatabase.tags, 3);
        totalSampled += sampled;
    }
    
    // Scrape for any new popular tags
    console.log('\n🔍 Checking for new popular tags...');
    const newPopularTags = await scrapePopularTags();
    let newTagsAdded = 0;
    
    newPopularTags.forEach(tag => {
        if (!tagDatabase.tags[tag]) {
            tagDatabase.tags[tag] = {
                count: 0,
                categories: [],
                source: 'scrape_update'
            };
            newTagsAdded++;
        }
    });
    
    console.log(`✅ Added ${newTagsAdded} new tags from scraping`);
    
    // Update metadata
    tagDatabase.last_updated = new Date().toISOString();
    tagDatabase.total_sounds_sampled = (tagDatabase.total_sounds_sampled || 0) + totalSampled;
    tagDatabase.total_tags = Object.keys(tagDatabase.tags).length;
    
    // Sort tags by frequency
    const sortedTags = Object.entries(tagDatabase.tags)
        .sort((a, b) => b[1].count - a[1].count);
    
    tagDatabase.tags = Object.fromEntries(sortedTags);
    
    // Save updated database
    await fs.writeFile(
        './freesound-tags.json',
        JSON.stringify(tagDatabase, null, 2)
    );
    
    console.log('');
    console.log('═══════════════════════════════════════');
    console.log('📊 UPDATE COMPLETE');
    console.log('═══════════════════════════════════════');
    console.log(`New sounds sampled: ${totalSampled}`);
    console.log(`New tags added: ${newTagsAdded}`);
    console.log(`Total tags: ${tagDatabase.total_tags}`);
    console.log(`Total sounds sampled (lifetime): ${tagDatabase.total_sounds_sampled}`);
    console.log('');
    console.log(`💾 Updated freesound-tags.json`);
}

if (require.main === module) {
    incrementalUpdate().catch(console.error);
}

module.exports = { incrementalUpdate };
