// prompt-builder.js
// Builds maximal context prompts for local LLM with all tag data

const fs = require('fs');

class PromptBuilder {
    constructor() {
        this.tagData = null;
        this.conceptData = null;
        this.basePrompt = null;
    }
    
    // Load all data files at startup
    async initialize() {
        try {
            this.tagData = JSON.parse(fs.readFileSync('./freesound-tags.json', 'utf-8'));
            this.conceptData = JSON.parse(fs.readFileSync('./concept-mappings-generated.json', 'utf-8'));
            this.basePrompt = fs.readFileSync('./freesound-query-prompt-production.txt', 'utf-8');
            
            console.log('✅ Prompt builder initialized');
            console.log(`   - ${this.tagData.total_tags} tags loaded`);
            console.log(`   - ${Object.keys(this.conceptData.concepts).length} concepts loaded`);
        } catch (error) {
            console.error('❌ Failed to load prompt data:', error.message);
            throw error;
        }
    }
    
    // Build minimal prompt (just the basics)
    buildMinimalPrompt(userDescription) {
        return `${this.basePrompt}

User query: ${userDescription}

Output JSON only:`;
    }
    
    // Build maximal prompt (everything!)
    // rejectedQueries: optional array of layer_query strings the user has downvoted
    // on this scene — the LLM will be told to avoid these search angles.
    buildMaximalPrompt(userDescription, rejectedQueries = []) {
        // Get top 500 tags - more focused list
        const topTags = Object.entries(this.tagData.tags)
            .sort((a, b) => b[1].count - a[1].count)
            .slice(0, 500)
            .map(([tag]) => tag)
            .join(', ');

        // Build the rejection section only when we have data to work with.
        // Keeping this out of the prompt entirely when empty avoids confusing the LLM.
        const rejectionSection = rejectedQueries.length > 0 ? `
# PREVIOUS ATTEMPTS — DO NOT REPEAT
The following search queries were already tried for this scene and rejected by the user.
You MUST use completely different search angles for any layer that would naturally use these terms:

${rejectedQueries.map(q => `- "${q}"`).join('\n')}

Find alternative approaches. For example, if "rain steady" was rejected, try "rainfall ambient"
or "precipitation loop" or rethink whether that layer is even the right fit for this scene.
` : '';
        
        return `You are a sound designer creating layered ambient scenes for Freesound.org.

# YOUR TASK
Generate 4-6 sound layers that create the scene: "${userDescription}"

# LAYER TYPES (you MUST use all three types)
- **bed** (1-2 layers): Constant background loops (rain, traffic, ocean, wind)
- **mid** (2-3 layers): Semi-regular atmospheric sounds (birds, people talking, distant activity)  
- **event** (1-2 layers): Occasional punctuation (door slam, car horn, footsteps passing)

# RULES
1. Generate MINIMUM 4 layers, MAXIMUM 6 layers
2. MUST include at least ONE of each type (bed, mid, event)
3. Each query must be 2-3 words maximum
4. Use ONLY tags from the list below
5. DO NOT combine multiple concepts in one query (bad: "paris cafe rain", good: "rain steady" + "cafe ambience")
6. Events should have intervals between 10-90 seconds
${rejectionSection}
# AVAILABLE TAGS
${topTags}

# EXAMPLES

Scene: "Rainy cafe in Paris"
OUTPUT:
[
  {
    "type": "bed",
    "query": "rain steady",
    "tags": "rain weather water",
    "category": "Sound effects > Natural elements and explosions",
    "volume": 0.6
  },
  {
    "type": "bed",
    "query": "cafe ambience",
    "tags": "cafe restaurant indoor",
    "category": "Soundscapes > Indoors",
    "volume": 0.5
  },
  {
    "type": "mid",
    "query": "people talking",
    "tags": "people crowd conversation",
    "category": "Speech > Conversation / Crowd",
    "volume": 0.4
  },
  {
    "type": "event",
    "query": "cup clink",
    "tags": "cup ceramic glass",
    "category": "Sound effects > Objects / House appliances",
    "volume": 0.3,
    "interval": [15000, 40000]
  },
  {
    "type": "event",
    "query": "door open",
    "tags": "door open close",
    "category": "Sound effects > Objects / House appliances",
    "volume": 0.25,
    "interval": [30000, 90000]
  }
]

Scene: "Busy Tokyo street at night"
OUTPUT:
[
  {
    "type": "bed",
    "query": "city traffic",
    "tags": "traffic urban cars",
    "category": "Soundscapes > Urban",
    "volume": 0.7
  },
  {
    "type": "mid",
    "query": "crowd street",
    "tags": "crowd people urban",
    "category": "Speech > Conversation / Crowd",
    "volume": 0.5
  },
  {
    "type": "mid",
    "query": "neon hum",
    "tags": "electric hum buzz",
    "category": "Sound effects > Other mechanisms, engines, machines",
    "volume": 0.3
  },
  {
    "type": "event",
    "query": "car horn",
    "tags": "horn car vehicle",
    "category": "Sound effects > Vehicles",
    "volume": 0.4,
    "interval": [20000, 60000]
  }
]

# YOUR SCENE
Scene: ${userDescription}

CRITICAL: Return ONLY the JSON array. Do NOT include ANY explanatory text before or after.
OUTPUT (valid JSON array starting with [ and ending with ]):`;
    }
    
    getTagsByCategory() {
        const categoryMap = {};
        
        Object.entries(this.tagData.tags).forEach(([tag, data]) => {
            data.categories.forEach(cat => {
                if (!categoryMap[cat]) categoryMap[cat] = [];
                categoryMap[cat].push({ tag, count: data.count });
            });
        });
        
        // Format for prompt - top 20 per category
        let output = '';
        Object.entries(categoryMap)
            .sort((a, b) => b[1].length - a[1].length) // Most populated first
            .slice(0, 15) // Top 15 categories
            .forEach(([category, tags]) => {
                const topTags = tags
                    .sort((a, b) => b.count - a.count)
                    .slice(0, 20)
                    .map(t => t.tag)
                    .join(', ');
                output += `**${category}:**\n${topTags}\n\n`;
            });
        
        return output;
    }
    
    formatConceptMappings() {
        let output = '';
        
        // Just show the most useful concepts
        const usefulConcepts = Object.entries(this.conceptData.concepts)
            .filter(([_, data]) => data.primary_count >= 5) // Only common ones
            .slice(0, 50); // Top 50
        
        usefulConcepts.forEach(([concept, data]) => {
            const alts = data.alternative_tags
                .map(t => t.tag)
                .slice(0, 3)
                .join(', ');
            output += `- **${concept}**: ${data.primary_tag} (${data.primary_count}x)`;
            if (alts) output += ` | alt: ${alts}`;
            output += '\n';
        });
        
        return output;
    }
    
    // Get prompt stats
    getStats(prompt) {
        return {
            characters: prompt.length,
            tokens: Math.round(prompt.length / 4), // Rough estimate
            lines: prompt.split('\n').length
        };
    }
}

// Singleton instance
const promptBuilder = new PromptBuilder();

module.exports = { promptBuilder };
