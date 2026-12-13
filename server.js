// server.js
const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const { promptBuilder } = require('./prompt-builder');
const dbModule = require('./db');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3001;

// Initialize prompt builder at startup
(async () => {
    try {
        await promptBuilder.initialize();
        console.log('Prompt builder initialized');
    } catch (error) {
        console.error('Prompt builder failed to initialize — LLM scene generation will not work:', error.message);
    }
})();

app.use(cors({
    origin: (origin, callback) => {
        const allowed = !origin
            || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
            || origin === 'https://where.makesitgood.net';
        callback(allowed ? null : new Error('Not allowed by CORS'), allowed);
    },
    methods: ['GET', 'POST'],
    allowedHeaders: ['Content-Type']
}));

app.use(express.json());

// Health check
app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Search endpoint — proxies to Freesound OR uses LLM for scene descriptions
app.get('/api/search', async (req, res) => {
    const clientIp = req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress;
    const startTime = Date.now();

    try {
        const { query } = req.query;
        const apiKey = process.env.FREESOUND_API_KEY;

        if (!apiKey) {
            return res.status(500).json({ error: 'Server configuration error: FREESOUND_API_KEY not set' });
        }
        if (!query) {
            return res.status(400).json({ error: 'Query parameter required' });
        }

        // Detect scene description vs simple search
        const isSceneDescription = query.split(' ').length >= 4 ||
            /\b(in|at|on|with|during|while)\b/i.test(query);

        if (!isSceneDescription) {
            return simpleSearch(query, apiKey, res);
        }

        console.log(`\n🎬 Scene: "${query}"`);

        const rejectedQueries = dbModule.getRejectedLayerQueries(clientIp, query);
        if (rejectedQueries.length > 0) {
            console.log(`   ⚡ Steering away from ${rejectedQueries.length} rejected queries`);
        }

        const prompt = promptBuilder.buildMaximalPrompt(query, rejectedQueries);

        const ollamaResponse = await fetch('http://localhost:11434/api/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'mistral:7b',
                prompt,
                stream: false,
                options: { temperature: 0.7, num_ctx: 32768 }
            })
        });

        if (!ollamaResponse.ok) {
            console.log(`   ⚠️  Ollama error, falling back to simple search`);
            return simpleSearch(query, apiKey, res);
        }

        const data = await ollamaResponse.json();
        console.log(`   ✅ LLM responded in ${Math.round(data.total_duration / 1e9)}s`);

        let layers;
        try {
            let cleaned = data.response.trim().replace(/```json\n?|\n?```/g, '');
            const first = cleaned.indexOf('[');
            const last = cleaned.lastIndexOf(']');
            if (first !== -1 && last !== -1) cleaned = cleaned.substring(first, last + 1);
            layers = JSON.parse(cleaned);

            const hasbed   = layers.some(l => l.type === 'bed');
            const hasMid   = layers.some(l => l.type === 'mid');
            const hasEvent = layers.some(l => l.type === 'event');

            if (!hasbed || !hasMid || !hasEvent) {
                const missingTypes = [
                    ...(!hasbed   ? ['bed']   : []),
                    ...(!hasMid   ? ['mid']   : []),
                    ...(!hasEvent ? ['event'] : []),
                ];
                console.log(`   🔄 Requesting missing types: ${missingTypes.join(', ')}`);
                const extra = await requestMissingLayers(query, missingTypes);
                if (extra?.length > 0) layers = layers.concat(extra);
            }
        } catch {
            console.error('   ❌ Failed to parse LLM response, falling back to simple search');
            return simpleSearch(query, apiKey, res);
        }

        console.log(`   🔍 Searching Freesound for ${layers.length} layers in parallel...`);

        // Fetch all layers in parallel
        const layerSearchResults = await Promise.allSettled(
            layers.map(async layer => {
                const searchQuery = layer.query;
                const blacklist = dbModule.getBlacklistedSoundIds({
                    clientIp,
                    sceneQuery: query,
                    layerQuery: searchQuery,
                });

                const freesoundUrl = `https://freesound.org/apiv2/search/text/?query=${encodeURIComponent(searchQuery)}&filter=duration:[5 TO 300]&fields=id,name,previews,duration,username&page_size=5&token=${apiKey}`;
                const searchResponse = await fetch(freesoundUrl);
                if (!searchResponse.ok) return null;

                const searchData = await searchResponse.json();
                const cleanResults = (searchData.results || []).filter(s => !blacklist.has(s.id));

                if (cleanResults.length > 0) {
                    const sound = cleanResults[0];
                    sound._layer = { type: layer.type, query: layer.query, volume: layer.volume, interval: layer.interval };
                    sound._upvotes = dbModule.getSoundUpvoteInfo(clientIp, sound.id);
                    const filtered = blacklist.size > 0 ? ` (filtered ${blacklist.size} blacklisted)` : '';
                    console.log(`   ✓ "${searchQuery}": sound ${sound.id}${filtered}`);
                    return sound;
                }

                if (searchData.results?.length > 0) {
                    console.log(`   ⚠️  "${searchQuery}": all results blacklisted`);
                } else {
                    console.log(`   ⚠️  "${searchQuery}": 0 results`);
                }
                return null;
            })
        );

        const results = layerSearchResults
            .filter(r => r.status === 'fulfilled' && r.value !== null)
            .map(r => r.value);

        console.log(`   ✅ ${results.length}/${layers.length} sounds found in ${Date.now() - startTime}ms`);

        return res.json({ results, count: results.length, query, generated_by_llm: true });

    } catch (error) {
        console.error('Search error:', error.message);
        res.status(500).json({ error: 'Internal server error', message: error.message });
    }
});

// Helper: request specific missing layer types from the LLM
async function requestMissingLayers(sceneDescription, missingTypes) {
    const typeDescriptions = {
        bed:   'a constant background loop sound',
        mid:   'a semi-regular atmospheric sound',
        event: 'an occasional punctuation sound with random timing'
    };
    const typeExamples = {
        bed:   '{"type":"bed","query":"rain steady","tags":"rain weather","category":"Sound effects > Natural elements and explosions","volume":0.6}',
        mid:   '{"type":"mid","query":"birds chirping","tags":"birds nature","category":"Sound effects > Animals","volume":0.4}',
        event: '{"type":"event","query":"door slam","tags":"door slam","category":"Sound effects > Objects / House appliances","volume":0.3,"interval":[20000,60000]}'
    };

    const prompt = `For the scene "${sceneDescription}", generate ONLY the following missing layer types:
${missingTypes.map(t => `- ${t}: ${typeDescriptions[t]}`).join('\n')}

Return ONLY a JSON array with ${missingTypes.length} layer(s). Examples:
${missingTypes.map(t => typeExamples[t]).join('\n')}

OUTPUT (JSON array only):`;

    try {
        const ollamaResponse = await fetch('http://localhost:11434/api/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'mistral:7b',
                prompt,
                stream: false,
                options: { temperature: 0.7, num_ctx: 8192 }
            })
        });

        if (!ollamaResponse.ok) return null;

        const data = await ollamaResponse.json();
        const cleaned = data.response.trim().replace(/```json\n?|\n?```/g, '');
        const layers = JSON.parse(cleaned);
        return Array.isArray(layers) ? layers.filter(l => missingTypes.includes(l.type)) : null;
    } catch (error) {
        console.error('Error requesting missing layers:', error.message);
        return null;
    }
}

// Helper: direct Freesound search (no LLM)
async function simpleSearch(query, apiKey, res) {
    console.log(`\n🔍 Simple search: "${query}"`);
    const freesoundUrl = `https://freesound.org/apiv2/search/text/?query=${encodeURIComponent(query)}&filter=duration:[5 TO 300]&fields=id,name,previews,duration,username&page_size=15&token=${apiKey}`;
    const response = await fetch(freesoundUrl);

    if (!response.ok) {
        const errorText = await response.text();
        console.error('Freesound API error:', response.status, errorText);
        return res.status(response.status).json({ error: `Freesound API error: ${response.status}`, details: errorText });
    }

    const data = await response.json();
    console.log(`   Found ${data.results?.length || 0} results`);
    res.json({ results: data.results || [], count: data.count, query, generated_by_llm: false });
}

// Proxy endpoint for audio (handles CORS on Freesound preview URLs)
app.get('/api/proxy-sound', async (req, res) => {
    try {
        const { url } = req.query;
        if (!url || !url.startsWith('https://freesound.org/')) {
            return res.status(400).json({ error: 'Invalid sound URL' });
        }

        const response = await fetch(url);
        if (!response.ok) {
            return res.status(response.status).json({ error: 'Failed to fetch sound' });
        }

        res.set('Content-Type', response.headers.get('content-type'));
        res.set('Content-Length', response.headers.get('content-length'));
        response.body.pipe(res);
    } catch (error) {
        console.error('Proxy error:', error.message);
        res.status(500).json({ error: 'Failed to proxy sound', message: error.message });
    }
});

// Get sound details by ID
app.get('/api/sound/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const apiKey = process.env.FREESOUND_API_KEY;
        if (!apiKey) return res.status(500).json({ error: 'FREESOUND_API_KEY not set' });

        const response = await fetch(`https://freesound.org/apiv2/sounds/${id}/?token=${apiKey}`);
        if (!response.ok) return res.status(response.status).json({ error: 'Sound not found' });

        res.json(await response.json());
    } catch (error) {
        console.error('Error fetching sound:', error.message);
        res.status(500).json({ error: 'Failed to fetch sound details', message: error.message });
    }
});

// Local LLM endpoint — full tag database in context
app.post('/api/generate-scene-local', async (req, res) => {
    try {
        const { description } = req.body;
        if (!description) return res.status(400).json({ error: 'Description required' });

        const prompt = promptBuilder.buildMaximalPrompt(description);
        console.log(`\n🤖 Generating scene: "${description}"`);

        const ollamaResponse = await fetch('http://localhost:11434/api/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'mistral:7b',
                prompt,
                stream: false,
                options: { temperature: 0.7, num_ctx: 32768 }
            })
        });

        if (!ollamaResponse.ok) throw new Error(`Ollama error: ${ollamaResponse.status}`);

        const data = await ollamaResponse.json();
        console.log(`   ✅ Generated in ${Math.round(data.total_duration / 1e9)}s`);

        let layers;
        try {
            const cleaned = data.response.trim().replace(/```json\n?|\n?```/g, '');
            layers = JSON.parse(cleaned);
        } catch {
            console.error('Failed to parse LLM response');
            return res.status(500).json({ error: 'LLM returned invalid JSON', raw_response: data.response });
        }

        res.json({ layers });
    } catch (error) {
        console.error('Local LLM error:', error.message);
        if (error.message.includes('ECONNREFUSED')) {
            return res.status(503).json({ error: 'Ollama not running', hint: 'Start Ollama with: ollama serve' });
        }
        res.status(500).json({ error: 'Failed to generate scene', message: error.message });
    }
});

// Recycle endpoint — replacement sound for a single layer, avoiding seen/downvoted sounds
app.get('/api/recycle', async (req, res) => {
    const clientIp = req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress;

    try {
        const { query, scene_query, exclude_ids } = req.query;
        const apiKey = process.env.FREESOUND_API_KEY;

        if (!query) return res.status(400).json({ error: 'query required' });
        if (!apiKey) return res.status(500).json({ error: 'FREESOUND_API_KEY not set' });

        const sessionExcludeIds = new Set(
            (exclude_ids || '').split(',').filter(Boolean).map(Number)
        );
        const blacklist = dbModule.getBlacklistedSoundIds({ clientIp, sceneQuery: scene_query || '', layerQuery: query });
        const allExcluded = new Set([...sessionExcludeIds, ...blacklist]);

        console.log(`\n♻️  Recycle: "${query}" (excluding ${allExcluded.size})`);

        const freesoundUrl = `https://freesound.org/apiv2/search/text/?query=${encodeURIComponent(query)}&filter=duration:[5 TO 300]&fields=id,name,previews,duration,username&page_size=15&token=${apiKey}`;
        const searchResponse = await fetch(freesoundUrl);
        if (!searchResponse.ok) return res.status(searchResponse.status).json({ error: 'Freesound error' });

        const searchData = await searchResponse.json();
        const candidates = (searchData.results || []).filter(s => !allExcluded.has(s.id));

        if (candidates.length === 0) {
            return res.status(404).json({ error: 'No fresh sounds available for this layer' });
        }

        const sound = candidates[0];
        sound._upvotes = dbModule.getSoundUpvoteInfo(clientIp, sound.id);
        console.log(`   ✅ Sound ${sound.id}: "${sound.name}"`);
        res.json({ sound });
    } catch (error) {
        console.error('Recycle error:', error.message);
        res.status(500).json({ error: 'Failed to recycle layer', message: error.message });
    }
});

// Feedback endpoint — record user ratings
app.post('/api/feedback', async (req, res) => {
    const clientIp = req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress;

    try {
        const { rating, scene_query, layer, sound } = req.body;

        if (!rating || !['up', 'down'].includes(rating)) {
            return res.status(400).json({ error: 'Invalid rating' });
        }
        if (!scene_query || !layer || !sound) {
            return res.status(400).json({ error: 'Missing required fields' });
        }

        dbModule.recordFeedback({
            rating,
            scene_query,
            layer_query:    layer.query,
            sound_id:       sound.id,
            sound_name:     sound.name,
            layer_type:     layer.type,
            layer_volume:   layer.volume,
            layer_interval: layer.interval,
            client_ip:      clientIp
        });

        res.json({ success: true });
    } catch (error) {
        console.error('Feedback error:', error.message);
        res.status(500).json({ error: 'Failed to record feedback' });
    }
});

app.listen(PORT, () => {
    console.log(`
╔════════════════════════════════════════╗
║  Ambient Scene Mixer - Backend Server  ║
╚════════════════════════════════════════╝

Server:       http://localhost:${PORT}
Health check: http://localhost:${PORT}/health
    `);
});
