// generate-concept-mappings.js
// Analyzes freesound-tags.json and generates intelligent concept mappings

const fs = require('fs').promises;

// Thresholds for categorization
const FREQUENCY_THRESHOLDS = {
    VERY_COMMON: 100,  // 100+ occurrences
    COMMON: 30,        // 30-99 occurrences
    MODERATE: 10,      // 10-29 occurrences
    RARE: 5            // 5-9 occurrences
    // Below 5 = very rare, might want to skip
};

// Common concepts to map
const CONCEPT_SEEDS = {
    // Time
    'morning': ['morning', 'dawn', 'sunrise', 'early', 'am'],
    'afternoon': ['afternoon', 'midday', 'noon'],
    'evening': ['evening', 'dusk', 'sunset'],
    'night': ['night', 'nighttime', 'midnight', 'nocturnal'],
    
    // Weather
    'rain': ['rain', 'rainfall', 'rainy', 'raining', 'drizzle', 'downpour'],
    'storm': ['storm', 'thunder', 'thunderstorm', 'lightning'],
    'wind': ['wind', 'windy', 'breeze', 'gust', 'gale'],
    'snow': ['snow', 'snowing', 'blizzard', 'snowfall'],
    
    // Nature locations
    'forest': ['forest', 'woods', 'woodland', 'trees', 'jungle'],
    'beach': ['beach', 'shore', 'seaside', 'coast', 'coastal'],
    'ocean': ['ocean', 'sea', 'marine', 'waves', 'water'],
    'mountain': ['mountain', 'mountains', 'alpine', 'peak'],
    'river': ['river', 'stream', 'creek', 'brook', 'flowing'],
    'lake': ['lake', 'pond', 'lagoon'],
    
    // Urban
    'city': ['city', 'urban', 'downtown', 'metropolitan'],
    'street': ['street', 'road', 'avenue', 'boulevard'],
    'traffic': ['traffic', 'cars', 'vehicles', 'highway', 'freeway'],
    'subway': ['subway', 'metro', 'underground', 'tube'],
    'airport': ['airport', 'plane', 'aircraft', 'terminal', 'jet'],
    'train': ['train', 'railway', 'railroad', 'locomotive'],
    'market': ['market', 'marketplace', 'bazaar', 'vendor'],
    
    // Indoor
    'cafe': ['cafe', 'coffee', 'coffeehouse', 'coffee-shop'],
    'restaurant': ['restaurant', 'dining', 'diner', 'eatery'],
    'office': ['office', 'workplace', 'desk', 'cubicle'],
    'library': ['library', 'books', 'reading'],
    'bar': ['bar', 'pub', 'tavern', 'saloon'],
    'gym': ['gym', 'fitness', 'workout', 'exercise'],
    'hospital': ['hospital', 'medical', 'clinic', 'infirmary'],
    'school': ['school', 'classroom', 'university', 'college'],
    'home': ['home', 'house', 'residential', 'domestic'],
    'kitchen': ['kitchen', 'cooking', 'cook'],
    
    // Events
    'party': ['party', 'parties', 'partying'],
    'celebration': ['celebration', 'celebrate', 'celebrating'],
    'festival': ['festival', 'fair', 'carnival'],
    'concert': ['concert', 'gig', 'show', 'performance'],
    'fireworks': ['fireworks', 'firework', 'pyrotechnics'],
    'wedding': ['wedding', 'marriage', 'ceremony'],
    
    // Transportation
    'car': ['car', 'automobile', 'auto', 'vehicle'],
    'bus': ['bus', 'coach'],
    'truck': ['truck', 'lorry', 'semi'],
    'motorcycle': ['motorcycle', 'motorbike', 'bike'],
    'bicycle': ['bicycle', 'bike', 'cycling'],
    'boat': ['boat', 'ship', 'vessel', 'yacht'],
    
    // Animals
    'birds': ['bird', 'birds', 'avian'],
    'dogs': ['dog', 'dogs', 'canine', 'bark'],
    'cats': ['cat', 'cats', 'feline', 'meow'],
    'insects': ['insect', 'insects', 'bug', 'bugs'],
    'crickets': ['cricket', 'crickets'],
    'frogs': ['frog', 'frogs', 'toad'],
    'horse': ['horse', 'horses', 'equine'],
    
    // Actions
    'walking': ['walking', 'walk', 'footsteps', 'steps'],
    'running': ['running', 'run', 'jogging'],
    'eating': ['eating', 'eat', 'chewing', 'munching'],
    'drinking': ['drinking', 'drink', 'sip'],
    'typing': ['typing', 'type', 'keyboard'],
    'writing': ['writing', 'write', 'pen'],
    'cooking': ['cooking', 'cook', 'sizzle', 'frying'],
    
    // People
    'crowd': ['crowd', 'crowds', 'crowded', 'people'],
    'conversation': ['conversation', 'talking', 'chat', 'chatter'],
    'children': ['children', 'kids', 'child', 'kid'],
    'baby': ['baby', 'infant', 'crying'],
    'laughter': ['laugh', 'laughter', 'laughing', 'giggle'],
    'scream': ['scream', 'screaming', 'yell'],
    
    // Objects
    'door': ['door', 'doors'],
    'glass': ['glass', 'glasses'],
    'metal': ['metal', 'metallic', 'steel', 'iron'],
    'wood': ['wood', 'wooden', 'timber'],
    'water': ['water', 'liquid', 'fluid'],
    'fire': ['fire', 'flame', 'burning'],
    'clock': ['clock', 'ticking', 'tick-tock'],
    'phone': ['phone', 'telephone', 'cell', 'mobile'],
    'bell': ['bell', 'bells', 'chime'],
    
    // Ambience types
    'ambient': ['ambient', 'ambience', 'atmosphere', 'background'],
    'loop': ['loop', 'looping', 'seamless'],
    'noise': ['noise', 'noisy', 'static', 'hum']
};

function getFrequencyLevel(count) {
    if (count >= FREQUENCY_THRESHOLDS.VERY_COMMON) return 'very_common';
    if (count >= FREQUENCY_THRESHOLDS.COMMON) return 'common';
    if (count >= FREQUENCY_THRESHOLDS.MODERATE) return 'moderate';
    if (count >= FREQUENCY_THRESHOLDS.RARE) return 'rare';
    return 'very_rare';
}

function findTagsInDatabase(searchTerms, tagDatabase) {
    const found = [];
    const notFound = [];
    
    searchTerms.forEach(term => {
        const termLower = term.toLowerCase();
        if (tagDatabase.tags[termLower]) {
            found.push({
                tag: termLower,
                count: tagDatabase.tags[termLower].count,
                categories: tagDatabase.tags[termLower].categories,
                frequency: getFrequencyLevel(tagDatabase.tags[termLower].count)
            });
        } else {
            notFound.push(term);
        }
    });
    
    // Sort by frequency
    found.sort((a, b) => b.count - a.count);
    
    return { found, notFound };
}

function findRelatedTags(conceptName, primaryTags, tagDatabase) {
    // Strategy: Find tags that frequently co-occur with our primary tags
    // by looking for tags with similar frequency and overlapping categories
    
    const primaryTagNames = primaryTags.map(t => t.tag);
    const primaryCategories = new Set();
    
    primaryTags.forEach(tagData => {
        tagData.categories.forEach(cat => primaryCategories.add(cat));
    });
    
    // If we have no categories, we can't find related tags
    if (primaryCategories.size === 0) return [];
    
    const candidateScores = {};
    
    Object.entries(tagDatabase.tags).forEach(([tag, data]) => {
        // Skip if it's already a primary tag or seed term
        if (primaryTagNames.includes(tag)) return;
        
        // Skip very rare tags
        if (data.count < FREQUENCY_THRESHOLDS.RARE) return;
        
        // Skip if no category overlap
        const sharedCategories = data.categories.filter(cat => primaryCategories.has(cat));
        if (sharedCategories.length === 0) return;
        
        // Score based on:
        // 1. Number of shared categories (more = better)
        // 2. Frequency similarity (closer to primary = better)
        // 3. Penalty for being in too many categories (too generic)
        
        const categoryOverlap = sharedCategories.length / primaryCategories.size;
        const avgPrimaryCount = primaryTags.reduce((sum, t) => sum + t.count, 0) / primaryTags.length;
        const frequencyDiff = Math.abs(Math.log(data.count + 1) - Math.log(avgPrimaryCount + 1));
        const genericityPenalty = data.categories.length > 5 ? 0.5 : 1; // Penalize tags in many categories
        
        const score = (categoryOverlap * 10) - frequencyDiff - (1 / genericityPenalty);
        
        candidateScores[tag] = {
            score,
            count: data.count,
            sharedCats: sharedCategories.length
        };
    });
    
    // Sort by score and return top tags
    return Object.entries(candidateScores)
        .sort((a, b) => b[1].score - a[1].score)
        .slice(0, 8)
        .map(([tag]) => tag);
}

function getMostCommonCategories(tags) {
    const categoryCount = {};
    
    tags.forEach(tagData => {
        tagData.categories.forEach(cat => {
            categoryCount[cat] = (categoryCount[cat] || 0) + 1;
        });
    });
    
    return Object.entries(categoryCount)
        .sort((a, b) => b[1] - a[1])
        .map(([cat]) => cat)
        .slice(0, 3); // Top 3 categories
}

async function generateConceptMappings() {
    console.log('╔════════════════════════════════════════╗');
    console.log('║  Concept Mappings Generator            ║');
    console.log('╚════════════════════════════════════════╝');
    console.log('');
    
    // Load tag database
    let tagDatabase;
    try {
        const data = await fs.readFile('./freesound-tags.json', 'utf-8');
        tagDatabase = JSON.parse(data);
        console.log(`📖 Loaded tag database: ${Object.keys(tagDatabase.tags).length} tags`);
    } catch (error) {
        console.error('❌ Could not load freesound-tags.json');
        console.error('   Run tag-sampler.js first!');
        process.exit(1);
    }
    
    const conceptMappings = {
        generated_at: new Date().toISOString(),
        source: 'auto-generated from freesound-tags.json',
        total_concepts: 0,
        concepts: {}
    };
    
    console.log('');
    console.log('🔍 Analyzing concepts...\n');
    
    let foundCount = 0;
    let partialCount = 0;
    let notFoundCount = 0;
    
    for (const [conceptName, searchTerms] of Object.entries(CONCEPT_SEEDS)) {
        const { found, notFound } = findTagsInDatabase(searchTerms, tagDatabase);
        
        if (found.length === 0) {
            console.log(`  ⚠️  ${conceptName}: No tags found`);
            notFoundCount++;
            continue;
        }
        
        const primaryTag = found[0]; // Highest frequency
        const bestCategories = getMostCommonCategories(found);
        
        conceptMappings.concepts[conceptName] = {
            primary_tag: primaryTag.tag,
            primary_frequency: primaryTag.frequency,
            primary_count: primaryTag.count,
            alternative_tags: found.slice(1, 6).map(t => ({ tag: t.tag, count: t.count })), // Next 5 alternatives with counts
            all_found: found.map(t => t.tag), // All tags from seed that were found
            best_categories: bestCategories,
            not_found: notFound.length > 0 ? notFound : undefined
        };
        
        const status = notFound.length === 0 ? '✓' : '⚠';
        console.log(`  ${status} ${conceptName}: ${found.length} found, ${notFound.length} missing (primary: "${primaryTag.tag}" - ${primaryTag.count}x)`);
        
        if (notFound.length === 0) foundCount++;
        else partialCount++;
    }
    
    conceptMappings.total_concepts = Object.keys(conceptMappings.concepts).length;
    
    // Save to file
    const outputPath = './concept-mappings-generated.json';
    await fs.writeFile(
        outputPath,
        JSON.stringify(conceptMappings, null, 2)
    );
    
    console.log('');
    console.log('═══════════════════════════════════════');
    console.log('📊 GENERATION COMPLETE');
    console.log('═══════════════════════════════════════');
    console.log(`Total concepts analyzed: ${Object.keys(CONCEPT_SEEDS).length}`);
    console.log(`  ✓ Fully found: ${foundCount}`);
    console.log(`  ⚠ Partially found: ${partialCount}`);
    console.log(`  ✗ Not found: ${notFoundCount}`);
    console.log('');
    console.log(`💾 Saved to ${outputPath}`);
    console.log('');
    console.log('Next steps:');
    console.log('  1. Review the generated mappings');
    console.log('  2. Merge with your manual concept-mappings.json');
    console.log('  3. Update your LLM prompt to use these mappings');
}

if (require.main === module) {
    generateConceptMappings().catch(console.error);
}

module.exports = { generateConceptMappings };
