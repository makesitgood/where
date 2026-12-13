// tag-sampler.js
// Samples sounds from Freesound API to build tag frequency and category data

const fetch = require('node-fetch');
const fs = require('fs').promises;
require('dotenv').config();

const API_KEY = process.env.FREESOUND_API_KEY;
const FREESOUND_API_BASE = 'https://freesound.org/apiv2';

// Rate limiting configuration
const RATE_LIMIT = {
    REQUESTS_PER_MINUTE: 60,
    DELAY_BETWEEN_REQUESTS: 1100, // 1.1 seconds = ~55 requests/min (safe buffer)
    MAX_RETRIES: 5,
    INITIAL_BACKOFF: 2000 // Start with 2 second backoff
};

let requestCount = 0;
let windowStart = Date.now();

async function rateLimit() {
    const now = Date.now();
    const elapsed = now - windowStart;
    
    // Reset counter every minute
    if (elapsed >= 60000) {
        requestCount = 0;
        windowStart = now;
    }
    
    // If we're approaching the limit, wait
    if (requestCount >= RATE_LIMIT.REQUESTS_PER_MINUTE - 5) {
        const waitTime = 60000 - elapsed + 1000; // Wait until next window + 1s buffer
        console.log(`  ⏸️  Rate limit approaching, waiting ${Math.round(waitTime/1000)}s...`);
        await new Promise(resolve => setTimeout(resolve, waitTime));
        requestCount = 0;
        windowStart = Date.now();
    }
    
    requestCount++;
    
    // Standard delay between requests
    await new Promise(resolve => setTimeout(resolve, RATE_LIMIT.DELAY_BETWEEN_REQUESTS));
}

// Common search terms to sample diverse sounds
const SEARCH_TERMS = [
    // Nature
    'rain', 'wind', 'thunder', 'water', 'ocean', 'river', 'forest', 'birds', 'crickets',
    'fire', 'weather', 'storm', 'waves', 'stream', 'nature', 'outdoor',
    
    // Urban
    'city', 'traffic', 'car', 'street', 'urban', 'crowd', 'people', 'vehicle',
    'train', 'airplane', 'subway', 'bus', 'horn', 'siren',
    
    // Indoor
    'room', 'door', 'footsteps', 'office', 'cafe', 'restaurant', 'kitchen',
    'house', 'indoor', 'building', 'corridor', 'hallway',
    
    // Objects
    'glass', 'metal', 'wood', 'paper', 'plastic', 'tool', 'machine',
    'clock', 'phone', 'computer', 'keyboard', 'dishes',
    
    // Animals
    'dog', 'cat', 'bird', 'animal', 'insect', 'pet', 'horse', 'cow',
    
    // Human
    'voice', 'speech', 'talking', 'conversation', 'singing', 'breathing',
    'walking', 'running', 'clapping', 'footstep',
    
    // Music
    'music', 'drum', 'guitar', 'piano', 'bass', 'percussion', 'instrument',
    
    // Ambient/General
    'ambience', 'atmosphere', 'background', 'loop', 'noise', 'sound',
    'field-recording', 'soundscape'
];

async function searchFreesound(query, pageSize = 15, page = 1, retryCount = 0, extraParams = '') {
    await rateLimit();
    
    const url = `${FREESOUND_API_BASE}/search/text/?query=${encodeURIComponent(query)}&fields=id,name,tags,category,subcategory&page_size=${pageSize}&page=${page}${extraParams}&token=${API_KEY}`;
    
    try {
        const response = await fetch(url);
        
        // Handle rate limiting with exponential backoff
        if (response.status === 429) {
            if (retryCount >= RATE_LIMIT.MAX_RETRIES) {
                console.error(`  ❌ Max retries (${RATE_LIMIT.MAX_RETRIES}) exceeded for "${query}"`);
                return [];
            }
            
            const backoffTime = RATE_LIMIT.INITIAL_BACKOFF * Math.pow(2, retryCount);
            console.log(`  ⚠️  Rate limited (429). Retry ${retryCount + 1}/${RATE_LIMIT.MAX_RETRIES} after ${backoffTime/1000}s...`);
            
            await new Promise(resolve => setTimeout(resolve, backoffTime));
            return searchFreesound(query, pageSize, page, retryCount + 1, extraParams);
        }
        
        if (!response.ok) {
            throw new Error(`API error: ${response.status}`);
        }
        
        const data = await response.json();
        return data.results || [];
        
    } catch (error) {
        console.error(`  ❌ Error searching "${query}":`, error.message);
        
        // Retry on network errors (but not API errors)
        if (retryCount < RATE_LIMIT.MAX_RETRIES && error.message.includes('fetch')) {
            const backoffTime = RATE_LIMIT.INITIAL_BACKOFF * Math.pow(2, retryCount);
            console.log(`  🔄 Network error. Retrying after ${backoffTime/1000}s...`);
            await new Promise(resolve => setTimeout(resolve, backoffTime));
            return searchFreesound(query, pageSize, page, retryCount + 1, extraParams);
        }
        
        return [];
    }
}

async function sampleSearchTerm(searchTerm, tagFrequency, maxPages = 5) {
    console.log(`\n🔍 Searching: "${searchTerm}"`);
    
    let soundsProcessed = 0;
    let page = 1;
    const pageSize = 15;
    
    while (page <= maxPages) {
        const sounds = await searchFreesound(searchTerm, pageSize, page);
        
        if (sounds.length === 0) break;
        
        sounds.forEach(sound => {
            if (sound.tags && Array.isArray(sound.tags)) {
                sound.tags.forEach(tag => {
                    const tagLower = tag.toLowerCase();
                    
                    if (!tagFrequency[tagLower]) {
                        tagFrequency[tagLower] = {
                            count: 0,
                            categories: [],
                            source: 'api_sample'
                        };
                    }
                    
                    tagFrequency[tagLower].count++;
                    
                    // Add category/subcategory if present
                    if (sound.category && sound.subcategory) {
                        const categoryInfo = `${sound.category} > ${sound.subcategory}`;
                        if (!tagFrequency[tagLower].categories.includes(categoryInfo)) {
                            tagFrequency[tagLower].categories.push(categoryInfo);
                        }
                    }
                });
            }
            soundsProcessed++;
        });
        
        console.log(`  ✓ Page ${page}/${maxPages}: ${soundsProcessed} sounds processed`);
        page++;
    }
    
    return soundsProcessed;
}

async function main() {
    console.log('╔════════════════════════════════════════╗');
    console.log('║   Freesound Tag Sampler - API Mode    ║');
    console.log('╚════════════════════════════════════════╝');
    console.log('');
    console.log(`⚙️  Rate limit: ${RATE_LIMIT.REQUESTS_PER_MINUTE} req/min (${RATE_LIMIT.DELAY_BETWEEN_REQUESTS}ms delay)`);
    console.log(`⚙️  Max retries: ${RATE_LIMIT.MAX_RETRIES} with exponential backoff`);
    console.log(`💾 Auto-save: After each search term`);
    console.log('');
    
    if (!API_KEY) {
        console.error('❌ FREESOUND_API_KEY not found in .env file');
        process.exit(1);
    }
    
    // Load existing tag database if it exists
    let tagDatabase;
    let completedTerms = [];
    
    try {
        const data = await fs.readFile('./freesound-tags.json', 'utf-8');
        tagDatabase = JSON.parse(data);
        completedTerms = tagDatabase.completed_search_terms || [];
        console.log(`📖 Loaded existing database with ${Object.keys(tagDatabase.tags).length} tags`);
        console.log(`   Already completed: ${completedTerms.length}/${SEARCH_TERMS.length} search terms`);
    } catch (error) {
        console.log('📝 Creating new tag database...');
        tagDatabase = {
            last_updated: new Date().toISOString(),
            source: 'api_sample',
            total_tags: 0,
            total_sounds_sampled: 0,
            search_terms_used: SEARCH_TERMS,
            completed_search_terms: [],
            tags: {}
        };
        completedTerms = [];
    }
    
    const tagFrequency = tagDatabase.tags;
    let totalSoundsSampled = tagDatabase.total_sounds_sampled || 0;
    
    // Filter out already completed terms
    const remainingTerms = SEARCH_TERMS.filter(term => !completedTerms.includes(term));
    
    if (remainingTerms.length === 0) {
        console.log('✅ All search terms already completed!');
        console.log('   Delete freesound-tags.json to start fresh, or run update-tags.js');
        return;
    }
    
    console.log(`\n📊 Sampling ${remainingTerms.length} remaining search terms (5 pages each = ~75 sounds per term)`);
    console.log(`   Progress: ${completedTerms.length}/${SEARCH_TERMS.length} complete`);
    console.log(`   Estimated time: ~${Math.round(remainingTerms.length * 1.5)} minutes\n`);
    
    // Sample each search term and save progress after each one
    for (let i = 0; i < remainingTerms.length; i++) {
        const searchTerm = remainingTerms[i];
        const overallProgress = completedTerms.length + i + 1;
        
        console.log(`\n[${overallProgress}/${SEARCH_TERMS.length}] Processing: "${searchTerm}"`);
        
        const sampled = await sampleSearchTerm(searchTerm, tagFrequency, 5);
        totalSoundsSampled += sampled;
        
        // Mark as completed
        completedTerms.push(searchTerm);
        
        // Save checkpoint after each term
        tagDatabase.last_updated = new Date().toISOString();
        tagDatabase.total_sounds_sampled = totalSoundsSampled;
        tagDatabase.completed_search_terms = completedTerms;
        
        // Sort tags by frequency for the checkpoint
        const sortedTags = Object.entries(tagFrequency)
            .sort((a, b) => b[1].count - a[1].count);
        tagDatabase.total_tags = sortedTags.length;
        tagDatabase.tags = Object.fromEntries(sortedTags);
        
        await fs.writeFile(
            './freesound-tags.json',
            JSON.stringify(tagDatabase, null, 2)
        );
        
        console.log(`  💾 Checkpoint saved (${completedTerms.length}/${SEARCH_TERMS.length} complete)`);
        
        // Estimate time remaining
        const remainingCount = SEARCH_TERMS.length - completedTerms.length;
        if (remainingCount > 0) {
            console.log(`  ⏱️  Estimated ${Math.round(remainingCount * 1.5)} minutes remaining`);
        }
    }
    
    // Final save with full sorting
    const sortedTags = Object.entries(tagFrequency)
        .sort((a, b) => b[1].count - a[1].count);
    
    tagDatabase.last_updated = new Date().toISOString();
    tagDatabase.total_tags = sortedTags.length;
    tagDatabase.total_sounds_sampled = totalSoundsSampled;
    tagDatabase.tags = Object.fromEntries(sortedTags);
    
    await fs.writeFile(
        './freesound-tags.json',
        JSON.stringify(tagDatabase, null, 2)
    );
    
    // Generate summary report
    console.log('');
    console.log('═══════════════════════════════════════');
    console.log('📊 SAMPLING COMPLETE');
    console.log('═══════════════════════════════════════');
    console.log(`Total tags discovered: ${sortedTags.length}`);
    console.log(`Total sounds sampled: ${totalSoundsSampled}`);
    console.log(`Search terms completed: ${completedTerms.length}/${SEARCH_TERMS.length}`);
    console.log('');
    console.log('Top 30 most common tags:');
    sortedTags.slice(0, 30).forEach(([tag, data], i) => {
        const categories = data.categories.length > 0 ? ` [${data.categories.join(', ')}]` : '';
        console.log(`  ${(i + 1).toString().padStart(2)}. ${tag.padEnd(20)} (${data.count.toString().padStart(4)} occurrences)${categories}`);
    });
    console.log('');
    console.log(`💾 Saved to freesound-tags.json`);
}

if (require.main === module) {
    main().catch(console.error);
}

module.exports = { sampleSearchTerm, searchFreesound };
