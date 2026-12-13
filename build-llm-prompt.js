// build-llm-prompt.js
// Builds a complete LLM prompt incorporating real Freesound tag data

const fs = require('fs').promises;

async function buildPrompt() {
    console.log('Building LLM prompt from tag data...\n');
    
    // Load tag database
    const tagData = JSON.parse(await fs.readFile('./freesound-tags.json', 'utf-8'));
    const conceptData = JSON.parse(await fs.readFile('./concept-mappings-generated.json', 'utf-8'));
    
    // Get top tags overall
    const topTags = Object.entries(tagData.tags)
        .sort((a, b) => b[1].count - a[1].count)
        .slice(0, 200)
        .map(([tag]) => tag);
    
    // Get tags by category
    const tagsByCategory = {};
    Object.entries(tagData.tags).forEach(([tag, data]) => {
        data.categories.forEach(cat => {
            if (!tagsByCategory[cat]) tagsByCategory[cat] = [];
            tagsByCategory[cat].push({ tag, count: data.count });
        });
    });
    
    // Sort each category by frequency and take top 15
    Object.keys(tagsByCategory).forEach(cat => {
        tagsByCategory[cat] = tagsByCategory[cat]
            .sort((a, b) => b.count - a.count)
            .slice(0, 15)
            .map(t => t.tag);
    });
    
    // Build the prompt
    let prompt = `# Freesound Query Generator - Production Version

You are an expert at translating natural language scene descriptions into effective Freesound.org search queries.

## Your Task

Given a scene description, generate a JSON array of sound layer configurations optimized for Freesound's actual tag database.

**Output Format:**
\`\`\`json
[
  {
    "type": "bed|mid|event",
    "query": "2-4 word search query",
    "tags": "space-separated tags",
    "category": "BST category name",
    "volume": 0.0-1.0,
    "interval": [min, max] // only for events
  }
]
\`\`\`

## Freesound Tag Database

**Total tags available:** ${tagData.total_tags}
**Sounds sampled:** ${tagData.total_sounds_sampled}
**Last updated:** ${tagData.last_updated}

### Top 200 Most Common Tags
These tags have the highest frequency and will return the most results:

${topTags.join(', ')}

### Tags by BST Category

`;

    // Add category sections
    const majorCategories = [
        'Soundscapes > Nature',
        'Soundscapes > Urban', 
        'Soundscapes > Indoors',
        'Sound effects > Natural elements and explosions',
        'Sound effects > Vehicles',
        'Sound effects > Animals',
        'Sound effects > Human sounds and actions',
        'Sound effects > Objects / House appliances',
        'Speech > Conversation / Crowd',
        'Music > Multiple instruments'
    ];
    
    majorCategories.forEach(cat => {
        if (tagsByCategory[cat]) {
            prompt += `**${cat}:**\n${tagsByCategory[cat].join(', ')}\n\n`;
        }
    });
    
    prompt += `## Concept Mappings

When users describe scenes with high-level concepts, use these verified tag mappings:

`;

    // Add concept examples (just the most useful ones)
    const usefulConcepts = [
        'rain', 'wind', 'forest', 'beach', 'ocean', 'city', 'traffic', 'cafe', 
        'restaurant', 'crowd', 'celebration', 'fireworks', 'birds', 'door', 
        'walking', 'car', 'train', 'night', 'ambient'
    ];
    
    usefulConcepts.forEach(concept => {
        const mapping = conceptData.concepts[concept];
        if (mapping) {
            const alts = mapping.alternative_tags.map(t => t.tag).slice(0, 3).join(', ');
            prompt += `**${concept}:** primary="${mapping.primary_tag}" (${mapping.primary_count}x)`;
            if (alts) prompt += `, alternatives: ${alts}`;
            prompt += `\n`;
        }
    });
    
    prompt += `

## Query Construction Rules

1. **Use verified tags**: Only use tags from the lists above
2. **Primary + alternatives**: Start with primary tag, add 2-3 alternatives in query
3. **Tag field**: Put 4-6 space-separated tags (no commas)
4. **Query field**: 2-4 words, human-readable search terms
5. **Categories**: Use full category names (e.g., "Soundscapes > Urban")

### Good Examples

\`\`\`json
{
  "type": "bed",
  "query": "rain steady",
  "tags": "rain rainfall weather water ambient",
  "category": "Sound effects > Natural elements and explosions",
  "volume": 0.6
}
\`\`\`

\`\`\`json
{
  "type": "mid", 
  "query": "city traffic",
  "tags": "traffic urban cars street road",
  "category": "Soundscapes > Urban",
  "volume": 0.5
}
\`\`\`

\`\`\`json
{
  "type": "event",
  "query": "door open",
  "tags": "door open close wood creak",
  "category": "Sound effects > Objects / House appliances",
  "volume": 0.3,
  "interval": [15000, 40000]
}
\`\`\`

### Bad Examples (Don't do this)

❌ Using tags not in database: \`"tags": "mystical ethereal dreamlike"\`
❌ Single word queries: \`"query": "rain"\` → Use \`"rain steady"\` or \`"rainfall ambient"\`
❌ Too specific: \`"query": "Brooklyn coffee shop Tuesday morning"\` → Use \`"cafe ambience"\`
❌ Category IDs: \`"category": "ss-u"\` → Use \`"category": "Soundscapes > Urban"\`

## Layer Strategy

**Bed layers (1-2 per scene):**
- Foundation sounds that loop constantly
- Use: ambience, atmosphere, loop, background tags
- Categories: Soundscapes (Nature/Urban/Indoors)
- Volume: 0.4-0.7

**Mid layers (2-3 per scene):**
- Semi-regular texture sounds
- Categories: Sound effects, Speech
- Volume: 0.3-0.5

**Event layers (1-3 per scene):**
- Occasional punctuation sounds
- Intervals: 15-90 seconds between events
- Volume: 0.2-0.4

## Full Example

**Input:** "Busy downtown intersection during lunch hour with food trucks"

**Output:**
\`\`\`json
[
  {
    "type": "bed",
    "query": "city traffic",
    "tags": "traffic urban cars street busy",
    "category": "Soundscapes > Urban",
    "volume": 0.6
  },
  {
    "type": "mid",
    "query": "crowd street",
    "tags": "crowd people urban street walking",
    "category": "Speech > Conversation / Crowd",
    "volume": 0.45
  },
  {
    "type": "mid",
    "query": "cars passing",
    "tags": "car vehicle traffic pass road",
    "category": "Sound effects > Vehicles",
    "volume": 0.4
  },
  {
    "type": "event",
    "query": "car horn",
    "tags": "horn car vehicle urban beep",
    "category": "Sound effects > Vehicles",
    "volume": 0.35,
    "interval": [20000, 50000]
  },
  {
    "type": "event",
    "query": "siren distant",
    "tags": "siren emergency ambulance police urban",
    "category": "Sound effects > Vehicles",
    "volume": 0.3,
    "interval": [60000, 180000]
  }
]
\`\`\`

---

Now, given a scene description, output ONLY the JSON array. No explanation, no markdown code blocks around it, just valid JSON.
`;

    return prompt;
}

async function main() {
    try {
        const prompt = await buildPrompt();
        
        // Save as markdown
        await fs.writeFile('./freesound-query-prompt-production.md', prompt);
        console.log('✅ Saved to freesound-query-prompt-production.md');
        
        // Also save as plain text for easy copy/paste
        await fs.writeFile('./freesound-query-prompt-production.txt', prompt);
        console.log('✅ Saved to freesound-query-prompt-production.txt');
        
        console.log('\n📊 Prompt Statistics:');
        console.log(`   Length: ${prompt.length} characters`);
        console.log(`   Tokens (approx): ~${Math.round(prompt.length / 4)}`);
        
    } catch (error) {
        console.error('❌ Error:', error.message);
        process.exit(1);
    }
}

if (require.main === module) {
    main();
}

module.exports = { buildPrompt };
