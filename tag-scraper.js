// tag-scraper.js
// Scrapes Freesound's tag browse page to get popular tags

const fetch = require('node-fetch');
const fs = require('fs').promises;

const FREESOUND_TAGS_URL = 'https://freesound.org/browse/tags/';

async function scrapePopularTags() {
    console.log('📥 Fetching popular tags from Freesound...');
    
    try {
        const response = await fetch(FREESOUND_TAGS_URL);
        const html = await response.text();
        
        // Extract tags from the page
        // The tag cloud typically shows tags with different sizes based on popularity
        // Pattern: <a href="/browse/tags/TAG/">TAG</a>
        const tagRegex = /<a href="\/browse\/tags\/([^\/]+)\/"/g;
        const tags = new Set();
        
        let match;
        while ((match = tagRegex.exec(html)) !== null) {
            const tag = decodeURIComponent(match[1]);
            // Filter out obvious junk
            if (tag.length > 1 && tag.length < 50 && !tag.includes('<')) {
                tags.add(tag.toLowerCase());
            }
        }
        
        console.log(`✅ Found ${tags.size} unique tags from browse page`);
        return Array.from(tags);
        
    } catch (error) {
        console.error('❌ Error scraping tags:', error.message);
        return [];
    }
}

async function main() {
    console.log('╔════════════════════════════════════════╗');
    console.log('║  Freesound Tag Scraper - Initial Run  ║');
    console.log('╚════════════════════════════════════════╝');
    console.log('');
    
    const scrapedTags = await scrapePopularTags();
    
    if (scrapedTags.length === 0) {
        console.error('⚠️  No tags found. Check if Freesound structure changed.');
        process.exit(1);
    }
    
    // Initialize tag database
    const tagDatabase = {
        last_updated: new Date().toISOString(),
        source: 'scrape',
        total_tags: scrapedTags.length,
        tags: {}
    };
    
    // Add tags with initial metadata
    scrapedTags.forEach(tag => {
        tagDatabase.tags[tag] = {
            count: 0, // Will be populated by API sampler
            categories: [], // Will be populated by API sampler
            source: 'scrape'
        };
    });
    
    // Save to file
    const outputPath = './freesound-tags.json';
    await fs.writeFile(
        outputPath, 
        JSON.stringify(tagDatabase, null, 2)
    );
    
    console.log('');
    console.log(`💾 Saved tag database to ${outputPath}`);
    console.log(`📊 Total tags: ${scrapedTags.length}`);
    console.log('');
    console.log('Next step: Run tag-sampler.js to enrich with frequency data');
}

if (require.main === module) {
    main().catch(console.error);
}

module.exports = { scrapePopularTags };
