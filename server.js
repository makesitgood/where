// server.js
const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const { promptBuilder } = require('./prompt-builder');
const { chatJSON, chatJSONStream, warmUp, MODEL } = require('./llm');
const dbModule = require('./db');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3001;

// Initialize prompt builder at startup
(async () => {
    try {
        await promptBuilder.initialize();
        console.log('Prompt builder initialized');
        // Load the model and cache the big system prompt now, so no user waits ~100s for it
        console.log('🔥 Warming up LLM (first run after a tag change can take a couple of minutes)...');
        warmUp(promptBuilder.systemPrompt).then(sec => {
            if (sec !== null) console.log(`🔥 LLM warm in ${sec}s`);
        });
    } catch (error) {
        console.error('Prompt builder failed to initialize — LLM scene generation will not work:', error.message);
    }
})();

// Origins allowed to call the API: localhost always, plus any in ALLOWED_ORIGINS
// (comma-separated, e.g. https://where.example.com)
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
    .split(',').map(o => o.trim().replace(/\/$/, '')).filter(Boolean);

app.use(cors({
    origin: (origin, callback) => {
        const allowed = !origin
            || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
            || ALLOWED_ORIGINS.includes(origin);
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

    // ?stream=1 → newline-delimited JSON: {t:'layer',...} per planned layer as the LLM writes it,
    // then one {t:'done', ...the usual response body}. Errors become {t:'error'}.
    const streaming = req.query.stream === '1';
    let out = res;
    if (streaming) {
        res.set({ 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
        res.flushHeaders?.();
        const write = o => { if (!res.writableEnded) res.write(JSON.stringify(o) + '\n'); };
        out = {
            json: body => { write({ t: 'done', ...body }); res.end(); },
            status: code => ({ json: body => { write({ t: 'error', status: code, ...body }); res.end(); } })
        };
        out.write = write;
    }

    try {
        const { query } = req.query;
        const apiKey = process.env.FREESOUND_API_KEY;

        if (!apiKey) {
            return out.status(500).json({ error: 'Server configuration error: FREESOUND_API_KEY not set' });
        }
        if (!query) {
            return out.status(400).json({ error: 'Query parameter required' });
        }

        // Every query is treated as a scene, even a single word ("tokyo" becomes a Tokyo soundscape).
        // simpleSearch is only the fallback below, if the LLM fails.

        console.log(`\n🎬 Scene: "${query}"`);

        const rejectedQueries = dbModule.getRejectedLayerQueries(clientIp, query);
        if (rejectedQueries.length > 0) {
            console.log(`   ⚡ Steering away from ${rejectedQueries.length} rejected queries`);
        }

        let layers;
        let prefetchedSearches = [];
        try {
            // Each layer's Freesound search starts the moment the LLM finishes writing it
            const prefetched = [];  // in LLM order, so index i matches layers[i]
            const request = promptBuilder.buildRequest(query, rejectedQueries);
            const { data, seconds } = streaming
                ? await chatJSONStream({
                    ...request,
                    onItem: layer => {
                        if (!layer?.query) return;
                        out.write({ t: 'layer', type: layer.type, query: layer.query });
                        prefetched.push(searchLayer(layer, apiKey, clientIp, query).catch(() => null));
                    }
                })
                : await chatJSON(request);
            console.log(`   ✅ LLM (${MODEL}) responded in ${seconds}s`);
            layers = data;
            prefetchedSearches = prefetched;

            const missingTypes = ['bed', 'mid', 'event'].filter(t => !layers.some(l => l.type === t));
            if (missingTypes.length > 0) {
                console.log(`   🔄 Requesting missing types: ${missingTypes.join(', ')}`);
                const extra = await requestMissingLayers(query, missingTypes);
                if (extra?.length > 0) layers = layers.concat(extra);
            }
        } catch (error) {
            console.error(`   ❌ LLM failed (${error.message}), falling back to simple search`);
            return simpleSearch(query, apiKey, out);
        }

        console.log(`   🔍 Searching Freesound for ${layers.length} layers in parallel...`);

        const searchAll = async layerList => {
            const settled = await Promise.allSettled(layerList.map(layer => {
                const early = prefetchedSearches[layers.indexOf(layer)];
                return early || searchLayer(layer, apiKey, clientIp, query);
            }));
            return settled.map(r => (r.status === 'fulfilled' ? r.value : null));
        };

        const firstPass = await searchAll(layers);
        let results = firstPass.filter(Boolean);

        // Layers that found nothing get one chance to be replaced by the LLM
        const failedLayers = layers.filter((_, i) => !firstPass[i]);
        if (failedLayers.length > 0) {
            console.log(`   🔄 ${failedLayers.length} layer(s) found no sounds, asking LLM for replacements`);
            try {
                const { data } = await chatJSON(promptBuilder.buildReplacementRequest(query, failedLayers));
                const replacements = (Array.isArray(data) ? data : []).filter(l => failedLayers.some(f => f.type === l.type));
                results = results.concat((await searchAll(replacements)).filter(Boolean));
            } catch (error) {
                console.error(`   ⚠️  Replacement request failed: ${error.message}`);
            }
        }

        console.log(`   ✅ ${results.length}/${layers.length} layers have sounds (${Date.now() - startTime}ms)`);

        return out.json({ results, count: results.length, query, generated_by_llm: true });

    } catch (error) {
        console.error('Search error:', error.message);
        out.status(500).json({ error: 'Internal server error', message: error.message });
    }
});

// Helper: request specific missing layer types from the LLM (same cached system prompt)
async function requestMissingLayers(sceneDescription, missingTypes) {
    try {
        const { data } = await chatJSON(promptBuilder.buildMissingRequest(sceneDescription, missingTypes));
        return Array.isArray(data) ? data.filter(l => missingTypes.includes(l.type)) : null;
    } catch (error) {
        console.error('Error requesting missing layers:', error.message);
        return null;
    }
}

// A ladder of increasingly broad Freesound searches for one layer. Tag filters are ANDed,
// so more tags = fewer sounds (4 tags often returned 0). Tags the LLM invented are ignored.
const MIN_RESULTS_FOR_TAG_FILTER = 5;

// Freesound ranks the same query identically every time, so always taking result #1 gave the
// same sounds for the same layer. Pick randomly among the top few, favouring the best ranked.
function pickVaried(sounds) {
    const pool = sounds.slice(0, 8);
    return pool[Math.floor(Math.pow(Math.random(), 1.5) * pool.length)];
}

async function searchLayer(layer, apiKey, clientIp, sceneQuery) {
    const blacklist = dbModule.getBlacklistedSoundIds({ clientIp, sceneQuery, layerQuery: layer.query });
    const tags = promptBuilder.validTags(layer.tags);

    const rungs = [];
    if (tags.length >= 2) rungs.push({ name: 'query+2 tags', tags: tags.slice(0, 2) });
    if (tags.length >= 1) rungs.push({ name: 'query+1 tag', tags: tags.slice(0, 1) });
    rungs.push({ name: 'query only', tags: [] });

    let narrowFallback = null; // a narrow-rung result, kept in case broader rungs find nothing
    for (const [i, rung] of rungs.entries()) {
        const duration = layer.type === 'event' ? '[1 TO 15]' : '[5 TO 300]';   // events are one-shot sounds, not 25s of clinking
        const filter = [`duration:${duration}`, ...rung.tags.map(t => `tag:"${t}"`)].join(' ');
        const url = `https://freesound.org/apiv2/search/text/?query=${encodeURIComponent(layer.query)}&filter=${encodeURIComponent(filter)}&fields=id,name,previews,duration,username,license&page_size=15&token=${apiKey}`;
        const response = await fetch(url);
        if (!response.ok) continue;

        const data = await response.json();
        const clean = (data.results || []).filter(s => !blacklist.has(s.id));
        if (clean.length === 0) continue;

        const isLast = i === rungs.length - 1;
        if (data.count >= MIN_RESULTS_FOR_TAG_FILTER || isLast) {
            return finishLayerSound(pickVaried(clean), layer, rung.name, blacklist, clientIp);
        }
        if (!narrowFallback) narrowFallback = { sound: pickVaried(clean), rung: rung.name };
    }

    if (narrowFallback) return finishLayerSound(narrowFallback.sound, layer, narrowFallback.rung, blacklist, clientIp);
    console.log(`   ⚠️  "${layer.query}": no usable results`);
    return null;
}

function finishLayerSound(sound, layer, rungName, blacklist, clientIp) {
    sound._layer = { type: layer.type, query: layer.query, volume: layer.volume, interval: layer.interval };
    sound._upvotes = dbModule.getSoundUpvoteInfo(clientIp, sound.id);
    const filtered = blacklist.size > 0 ? ` (filtered ${blacklist.size} blacklisted)` : '';
    console.log(`   ✓ "${layer.query}": sound ${sound.id} via ${rungName}${filtered}`);
    return sound;
}

// Helper: direct Freesound search (no LLM)
async function simpleSearch(query, apiKey, res) {
    console.log(`\n🔍 Simple search: "${query}"`);
    const freesoundUrl = `https://freesound.org/apiv2/search/text/?query=${encodeURIComponent(query)}&filter=duration:[5 TO 300]&fields=id,name,previews,duration,username,license&page_size=15&token=${apiKey}`;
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

        console.log(`\n🤖 Generating scene: "${description}"`);

        const { data: layers, seconds } = await chatJSON(promptBuilder.buildRequest(description));
        console.log(`   ✅ Generated in ${seconds}s`);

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

        const freesoundUrl = `https://freesound.org/apiv2/search/text/?query=${encodeURIComponent(query)}&filter=duration:[5 TO 300]&fields=id,name,previews,duration,username,license&page_size=15&token=${apiKey}`;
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

// ── Natural-language adjustment ──────────────────────────────
// Client sends the playing layers + an instruction. We ask the LLM for a diff, validate it,
// find Freesound sounds for any additions, and return changes the client applies live.
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

app.post('/api/adjust-scene', async (req, res) => {
    const clientIp = req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress;
    try {
        const apiKey = process.env.FREESOUND_API_KEY;
        if (!apiKey) return res.status(500).json({ error: 'FREESOUND_API_KEY not set' });

        const instruction = String(req.body.instruction || '').trim().slice(0, 300);
        const description = String(req.body.description || '').slice(0, 1000);
        const layers = (Array.isArray(req.body.layers) ? req.body.layers : []).slice(0, 12).map(l => ({
            id: String(l.id).slice(0, 64),
            type: ['bed', 'mid', 'event'].includes(l.type) ? l.type : 'mid',
            query: String(l.query || '').slice(0, 120),
            volume: Number.isFinite(Number(l.volume)) ? clamp(Number(l.volume), 0, 1) : 0.5,
            interval: Array.isArray(l.interval) && l.interval.length === 2 && l.interval.every(Number.isFinite) ? l.interval : null,
            locked: !!l.locked
        }));
        if (!instruction) return res.status(400).json({ error: 'Say what to change' });
        if (layers.length === 0) return res.status(400).json({ error: 'No layers to adjust' });

        console.log(`\n🎚️  Adjust: "${instruction}" (${layers.length} layers)`);
        const { data, seconds } = await chatJSON(promptBuilder.buildAdjustRequest(description, layers, instruction));
        console.log(`   ✅ LLM responded in ${seconds}s with ${data.ops?.length || 0} ops`);

        const byRef = ref => layers[parseInt(String(ref || '').replace(/^L/i, ''), 10) - 1];
        const out = { summary: String(data.summary || '').slice(0, 300), remove: [], retune: [], add: [], replace: [], skipped: [] };
        const searches = [];   // { kind, replaceId?, layer }

        for (const op of (Array.isArray(data.ops) ? data.ops : []).slice(0, 6)) {
            const target = byRef(op.layer);
            const volume = Number.isFinite(op.volume) ? clamp(op.volume, 0.05, 1) : null;
            const interval = Array.isArray(op.interval) && op.interval.length === 2 && op.interval.every(Number.isFinite)
                ? op.interval.map(n => clamp(Math.round(n), 5000, 120000)).sort((a, b) => a - b) : null;

            if (op.op === 'retune' && target) {
                if (volume === null && !interval) continue;
                out.retune.push({ id: target.id, volume, interval: target.type === 'event' ? interval : null });
            } else if (op.op === 'remove' && target) {
                if (target.locked) { out.skipped.push(`Kept locked layer "${target.query}"`); continue; }
                out.remove.push(target.id);
            } else if ((op.op === 'add' || (op.op === 'replace' && target)) && op.query) {
                if (op.op === 'replace' && target.locked) { out.skipped.push(`Kept locked layer "${target.query}"`); continue; }
                const type = op.op === 'replace' ? target.type : (['bed', 'mid', 'event'].includes(op.type) ? op.type : 'mid');
                searches.push({
                    kind: op.op, replaceId: target?.id,
                    layer: {
                        type, query: String(op.query).slice(0, 120), tags: op.tags || '',
                        volume: volume ?? target?.volume ?? 0.5,
                        interval: type === 'event' ? (interval || target?.interval || [20000, 60000]) : undefined
                    }
                });
            }
        }

        const found = await Promise.allSettled(searches.map(s => searchLayer(s.layer, apiKey, clientIp, description)));
        found.forEach((r, i) => {
            const s = searches[i];
            const sound = r.status === 'fulfilled' ? r.value : null;
            if (!sound) { out.skipped.push(`Couldn't find a sound for "${s.layer.query}"`); return; }
            if (s.kind === 'replace') out.replace.push({ id: s.replaceId, sound });
            else out.add.push(sound);
        });

        res.json(out);
    } catch (error) {
        console.error('Adjust error:', error.message);
        if (error.message.includes('ECONNREFUSED')) return res.status(503).json({ error: 'The LLM is not running' });
        res.status(500).json({ error: 'Could not adjust the scene', message: error.message });
    }
});

// ── Shared scenes ────────────────────────────────────────────
// Clients POST a scene snapshot and get back a short id; the link is #s=<id>.
// Everything is re-validated here because the data is served back to other people.
function sanitizeScene(body) {
    if (!body || !Array.isArray(body.layers)) return null;
    const str = (x, n) => String(x ?? '').slice(0, n);
    const layers = body.layers.slice(0, 16).map(l => {
        const u = str(l && l.previewUrl, 300);
        if (!/^https:\/\/(cdn\.)?freesound\.org\//.test(u)) return null;
        const vol = Number(l.volume);
        const iv = Array.isArray(l.interval) && l.interval.length === 2 && l.interval.every(Number.isFinite)
            ? l.interval.map(n => Math.min(600000, Math.max(1000, Math.round(n)))) : null;
        const si = l.soundInfo;
        return {
            query: str(l.query, 120),
            type: ['bed', 'mid', 'event'].includes(l.type) ? l.type : 'mid',
            volume: Number.isFinite(vol) ? Math.round(Math.min(1, Math.max(0, vol)) * 100) / 100 : 0.5,
            interval: iv,
            previewUrl: u,
            duration: Math.max(0, Math.round(Number(l.duration) || 0)),
            soundInfo: si && si.id ? { id: str(si.id, 20), name: str(si.name, 120), username: str(si.username, 60), license: str(si.license, 200) } : null
        };
    }).filter(Boolean);
    if (layers.length === 0) return null;
    return { description: str(body.description, 1000), layers };
}

// Privacy-friendly usage counts: no cookies, no IPs stored. A visitor is a hash of ip+browser+day+a
// secret that changes on every server start, so it counts unique visitors per day but can't be
// reversed or followed across days. Country comes from Cloudflare's header on the tunnel.
// Read the numbers with: node stats.js
const HIT_KINDS = new Set(['visit', 'generate', 'share_created', 'share_opened', 'listen']);
const hitSecret = require('crypto').randomBytes(16).toString('hex');
app.post('/api/hit', (req, res) => {
    res.status(204).end();   // never make the page wait on analytics
    try {
        const b = req.body || {};
        if (!HIT_KINDS.has(b.kind)) return;
        const ip = req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress || '';
        const day = new Date().toISOString().slice(0, 10);
        const visitor = require('crypto').createHash('sha256')
            .update(`${ip}|${req.headers['user-agent'] || ''}|${day}|${hitSecret}`).digest('hex').slice(0, 16);
        if (dbModule.statements.countHitsByVisitorToday.get(visitor, day).count >= 300) return;   // keep one noisy client from skewing things
        const clean = (v, n) => (typeof v === 'string' ? v.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, n) : '') || null;
        const country = clean(req.headers['cf-ipcountry'], 2);
        dbModule.statements.insertHit.run(
            day, b.kind, clean(b.ref, 40) || 'direct', country,
            b.device === 'mobile' ? 'mobile' : 'desktop', b.standalone ? 1 : 0, b.returning ? 1 : 0, visitor
        );
    } catch (error) {
        console.error('Hit error:', error.message);
    }
});

// Feedback / questions from the app. Read them with: node notes.js
// Spam defences: a hidden honeypot field, a minimum time-to-write, length caps, and per-IP / global
// daily limits in the DB. Bots that trip the honeypot or timer get a normal-looking OK and nothing is stored.
app.post('/api/notes', (req, res) => {
    const clientIp = req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress;
    try {
        const b = req.body || {};
        const message = typeof b.message === 'string' ? b.message.trim() : '';
        if (message.length < 5) return res.status(400).json({ error: 'Please write a little more' });
        if (message.length > 2000) return res.status(400).json({ error: 'That is a bit long (2000 characters max)' });

        if (b.website || !(Number(b.elapsed) >= 3000)) return res.json({ ok: true });   // honeypot / too fast

        const contact = typeof b.contact === 'string' ? b.contact.trim().slice(0, 200) : '';
        const context = typeof b.context === 'string' ? b.context.slice(0, 2000) : '';
        const userAgent = (req.headers['user-agent'] || '').slice(0, 200);
        const result = dbModule.saveNote({ message, contact, context, userAgent }, clientIp);
        if (result.rateLimited) return res.status(429).json({ error: 'Too many messages just now, please try again later' });
        if (result.ok) console.log(`\n💬 New feedback note (${message.length} chars)`);
        res.json({ ok: true });
    } catch (error) {
        console.error('Note error:', error.message);
        res.status(500).json({ error: 'Could not save your message' });
    }
});

app.post('/api/scenes', (req, res) => {
    const clientIp = req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress;
    try {
        const scene = sanitizeScene(req.body);
        if (!scene) return res.status(400).json({ error: 'Invalid scene' });
        const result = dbModule.saveSharedScene(scene, clientIp);
        if (result.rateLimited) return res.status(429).json({ error: 'Too many shares, try again later' });
        res.json({ id: result.id });
    } catch (error) {
        console.error('Share error:', error.message);
        res.status(500).json({ error: 'Failed to save scene' });
    }
});

app.get('/api/scenes/:id', (req, res) => {
    if (!/^[A-Za-z0-9_-]{6,48}$/.test(req.params.id)) return res.status(400).json({ error: 'Bad id' });
    try {
        const scene = dbModule.getSharedScene(req.params.id);
        if (!scene) return res.status(404).json({ error: 'Scene not found' });
        res.json(scene);
    } catch (error) {
        res.status(500).json({ error: 'Failed to load scene' });
    }
});

app.listen(PORT, () => {
    console.log(`
╔════════════════════════════════════════╗
║         Where? - Backend Server        ║
╚════════════════════════════════════════╝

Server:       http://localhost:${PORT}
Health check: http://localhost:${PORT}/health
    `);
});
