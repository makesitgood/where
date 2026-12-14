// prompt-builder.js
// Builds the prompt for the local LLM, split in two messages:
//   system: everything static (rules, the whole tag vocabulary, examples)  -> Ollama can cache this prefix
//   user:   the scene description + any rejected queries   -> changes every request
// Keeping the per-request text out of the system message is what makes caching work.

const fs = require('fs');
const { buildLayerSchema } = require('./llm');

// Top-level categories that make sense for an ambient mixer
const ALLOWED_TOP_LEVEL = ['Soundscapes', 'Sound effects', 'Speech'];

class PromptBuilder {
    constructor() {
        this.tagData = null;
        this.systemPrompt = null;
        this.layerSchema = null;
    }

    // Load data files at startup
    async initialize() {
        try {
            this.tagData = JSON.parse(fs.readFileSync('./freesound-tags.json', 'utf-8'));
            console.log('✅ Prompt builder initialized');
            console.log(`   - ${Object.keys(this.tagData.tags).length} tags loaded`);
        } catch (error) {
            console.error('❌ Failed to load prompt data:', error.message);
            throw error;
        }

        this.systemPrompt = this.buildSystemPrompt();
        this.layerSchema = buildLayerSchema(this.getCategories());
    }

    // Category strings the LLM may use, taken from the tag data so they stay valid
    getCategories() {
        const cats = new Set(['Speech > Conversation / Crowd']);
        for (const entry of Object.values(this.tagData.tags)) {
            for (const cat of entry.categories || []) {
                if (ALLOWED_TOP_LEVEL.includes(cat.split(' > ')[0])) cats.add(cat);
            }
        }
        return [...cats].sort();
    }

    // The whole tag vocabulary, grouped by (first-listed) category so related sounds sit together.
    // The model must only pick tags from here, so it knows what Freesound can actually deliver.
    buildTagMenu() {
        const groups = {};
        for (const [tag, entry] of Object.entries(this.tagData.tags)) {
            const group = (entry.categories && entry.categories[0]) || 'Uncategorized';
            (groups[group] = groups[group] || []).push(tag);
        }
        return Object.entries(groups)
            .sort((a, b) => b[1].length - a[1].length)
            .map(([group, tags]) => `## ${group}\n${tags.sort().join(', ')}`)
            .join('\n\n');
    }

    // Keeps only the tags that exist in our corpus (lowercased, deduplicated, order preserved)
    validTags(tagString) {
        const seen = new Set();
        return String(tagString || '')
            .toLowerCase()
            .split(/[\s,]+/)
            .filter(t => t && this.tagData.tags[t] && !seen.has(t) && seen.add(t));
    }

    // Static part: identical for every request until the tag data changes.
    // ~16k tokens; Ollama caches it, so only the first request after a restart is slow.
    buildSystemPrompt() {
        return `You are a sound designer creating layered ambient scenes for Freesound.org.

# YOUR TASK
Given a scene description, generate 4-8 sound layers that create the scene.

# LAYER TYPES (you MUST use all three types)
- **bed** (1-3 layers): Constant background loops (rain, traffic, ocean, wind)
- **mid** (1-4 layers): Semi-regular atmospheric sounds (birds, people talking, distant activity)
- **event** (1-3 layers): Occasional punctuation (door slam, car horn, footsteps passing)

# READING THE SCENE
Split the description into three kinds of information and weight them in this order:
1. NAMED SOUNDS: sounds the user lists outright ("chimes and beeps", "crowd chatter", "rain outside"). These are
   requirements. Give each one its own layer, in the type that fits it, and build the query from the user's own
   words ("chimes", "crowd chatter"). Never drop one, and never merge two into a single layer.
2. PLACE AND SETTING: ("busy Tokyo arcade"). Carry the place into the search. Put the place word in the query of the
   layer that best carries the location ("tokyo arcade", "japan street") whenever a matching tag such as tokyo,
   japan or japanese exists; keep the tags for the kind of sound. Adjectives like "busy" or "quiet" set volume
   and density, not extra layers.
3. YOUR OWN ADDITIONS: only fill slots the named sounds leave open, with the one or two details a sound designer
   would add (a distant shutter, a footstep). If the user named few sounds, be more inventive here; if they named
   many, add little or nothing.
Each named sound or setting element gets ONE layer. Do not spend two layers on the same idea (for example both
"arcade beeps" and "game beeps"), and do not let your additions outnumber the user's named sounds.
Where the user says "outside", "distant" or "muffled", keep that sound quieter (volume 0.2-0.35).
Louder or more important sounds get higher volumes: the sound the user named first is usually the main one.

# RULES
1. Generate MINIMUM 4 layers, MAXIMUM 8 layers. A short description needs only 4-5; a description that names many sounds needs one layer each, so use up to 8
2. MUST include at least ONE of each type (bed, mid, event)
3. Each query must be 2-3 words maximum, and should use the user's own words and place names where they have them
4. The "tags" field holds 2-4 tags copied EXACTLY from the tag list below, most specific first.
   The list is everything Freesound can deliver, so only plan sounds you can describe with it.
5. Write the query from those tags. Pick the tags that best fit the scene, not just the most common.
6. One sound per query. Do not combine different sounds (bad: "cafe rain chatter", good: "rain steady" + "cafe ambience").
   A place name may prefix the sound it describes ("tokyo arcade", "paris cafe").
7. Events should have intervals between 10-90 seconds

# AVAILABLE TAGS (grouped by category)
${this.buildTagMenu()}

${EXAMPLES}`;
    }

    // Per-request part. rejectedQueries: layer queries the user already downvoted for this scene.
    buildUserMessage(userDescription, rejectedQueries = []) {
        const rejection = rejectedQueries.length > 0 ? `

# PREVIOUS ATTEMPTS — DO NOT REPEAT
These search queries were already tried for this scene and rejected by the user.
Use completely different search angles for any layer that would naturally use these terms:

${rejectedQueries.map(q => `- "${q}"`).join('\n')}

For example, if "rain steady" was rejected, try "rainfall ambient" or "precipitation loop",
or rethink whether that layer is the right fit for this scene.` : '';

        return `Scene: ${userDescription}${rejection}`;
    }

    // Request for just the layer types the first answer left out. Same system prompt as
    // buildRequest so the cached prefix is reused.
    buildMissingRequest(userDescription, missingTypes) {
        return {
            system: this.systemPrompt,
            user: `Scene: ${userDescription}\n\nThe layers so far are missing these types: ${missingTypes.join(', ')}.\nGenerate exactly ${missingTypes.length} layer(s), one of each missing type.`,
            schema: buildLayerSchema(this.getCategories(), { minItems: missingTypes.length, maxItems: missingTypes.length })
        };
    }

    // Request to replace layers whose search returned no Freesound sounds.
    buildReplacementRequest(userDescription, failedLayers) {
        const list = failedLayers.map(l => `- ${l.type}: "${l.query}" (tags: ${l.tags})`).join('\n');
        return {
            system: this.systemPrompt,
            user: `Scene: ${userDescription}\n\nThese layers found no usable sounds on Freesound:\n${list}\n\nReplace each with a different layer of the same type, using different tags from the list. Generate exactly ${failedLayers.length} layer(s).`,
            schema: buildLayerSchema(this.getCategories(), { minItems: failedLayers.length, maxItems: failedLayers.length })
        };
    }

    // Request to adjust a scene that is already playing. Reuses the same system prompt (so the
    // cached prefix is hit) and overrides the "generate 4-6 layers" task in the user message.
    // Layers are referred to as L1, L2... so the model can't invent ids.
    buildAdjustRequest(description, layers, instruction) {
        const list = layers.map((l, i) => {
            const every = l.interval ? `, every ${Math.round(l.interval[0] / 1000)}-${Math.round(l.interval[1] / 1000)}s` : '';
            return `L${i + 1} [${l.type}] "${l.query}" volume ${l.volume.toFixed(2)}${every}${l.locked ? ' (locked)' : ''}`;
        }).join('\n');
        const user = `ADJUSTMENT REQUEST. This is NOT a new scene: ignore the "4-8 layers" and "one of each type" rules for this request.

Scene: ${description || '(no description)'}

Layers currently playing:
${list}

The listener says: "${instruction}"

Reply with a short "summary" (one sentence starting with a past-tense verb, e.g. "Raised the birds and added distant thunder.") and a list of "ops" that make the change. Each op is one of:
- {"op":"retune","layer":"L2","volume":0.6}  (volume 0.05-1.0; for event layers you may also set "interval":[min_ms,max_ms], 5000-120000)
- {"op":"remove","layer":"L3"}
- {"op":"add","type":"mid","query":"owl hoot","tags":"owl night","category":"<from the tag list>","volume":0.4}  (events also need "interval")
- {"op":"replace","layer":"L1","query":"...","tags":"...","category":"...","volume":0.5}  (same type as the layer it replaces)

Guidelines:
- Change only what was asked. Leave other layers alone.
- "more X" / "louder X": raise a matching layer's volume by about 0.15-0.25, or add X if no layer matches. "less X" / "quieter X": lower it by about 0.15-0.25. "no X" / "without X" / "remove X": remove it.
- "busier" / "more frequent": shorten event intervals and/or raise event volumes. "calmer" / "sparser": lengthen intervals and/or lower volumes.
- Whole-scene requests ("quieter", "more tropical") may touch several layers, but use at most 6 ops.
- New layers follow the usual rules: 2-3 word query, 2-4 tags copied exactly from the tag list.
- Keep between 2 and 8 layers in total. Never touch layers marked (locked) except to retune their volume.
- If the request is unclear or unrelated to sound, return an empty ops list and say so in the summary.`;
        return { system: this.systemPrompt, user, schema: this.buildAdjustSchema(), temperature: 0.4 };
    }

    buildAdjustSchema() {
        return {
            type: 'object',
            properties: {
                summary: { type: 'string' },
                ops: {
                    type: 'array',
                    maxItems: 6,
                    items: {
                        type: 'object',
                        properties: {
                            op: { enum: ['retune', 'remove', 'add', 'replace'] },
                            layer: { type: 'string' },
                            type: { enum: ['bed', 'mid', 'event'] },
                            query: { type: 'string' },
                            tags: { type: 'string' },
                            category: { enum: this.getCategories() },
                            volume: { type: 'number' },
                            interval: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 }
                        },
                        required: ['op']
                    }
                }
            },
            required: ['summary', 'ops']
        };
    }

    // Returns what llm.chatJSON needs
    buildRequest(userDescription, rejectedQueries = []) {
        return {
            system: this.systemPrompt,
            user: this.buildUserMessage(userDescription, rejectedQueries),
            schema: this.layerSchema
        };
    }
}

const EXAMPLES = `# EXAMPLES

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
(No sounds named, so the place carries the scene and the designer adds the details.)
OUTPUT:
[
  {
    "type": "bed",
    "query": "tokyo street",
    "tags": "traffic urban city",
    "category": "Soundscapes > Urban",
    "volume": 0.7
  },
  {
    "type": "mid",
    "query": "japanese crowd",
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
    "query": "train crossing",
    "tags": "train bell crossing",
    "category": "Sound effects > Vehicles",
    "volume": 0.4,
    "interval": [20000, 60000]
  }
]

Scene: "A snowed-in Norwegian cabin, crackling fire, wind howling, creaking wood"
(Three named sounds become three layers using the user's words; the place flavours one of them; one small addition.)
OUTPUT:
[
  {
    "type": "bed",
    "query": "wind howling",
    "tags": "wind storm winter",
    "category": "Sound effects > Natural elements and explosions",
    "volume": 0.5
  },
  {
    "type": "bed",
    "query": "fire crackling",
    "tags": "fire fireplace crackle",
    "category": "Sound effects > Natural elements and explosions",
    "volume": 0.6
  },
  {
    "type": "mid",
    "query": "norway cabin",
    "tags": "indoor room ambience",
    "category": "Soundscapes > Indoors",
    "volume": 0.25
  },
  {
    "type": "event",
    "query": "wood creak",
    "tags": "wood creak wooden",
    "category": "Sound effects > Objects / House appliances",
    "volume": 0.35,
    "interval": [15000, 45000]
  },
  {
    "type": "event",
    "query": "snow thump",
    "tags": "snow winter thud",
    "category": "Sound effects > Natural elements and explosions",
    "volume": 0.25,
    "interval": [40000, 90000]
  }
]
`;

// Singleton instance
const promptBuilder = new PromptBuilder();

module.exports = { promptBuilder };
