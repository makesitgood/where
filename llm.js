// llm.js
// Single place that talks to Ollama. Every call uses the same model and options
// (we don't send num_ctx: changing it between calls makes Ollama reload the model)
// and a JSON schema so the reply is always valid JSON in the shape we expect.
//
// Env overrides:
//   OLLAMA_URL    default http://localhost:11434
//   OLLAMA_MODEL  default qwen4-3060:latest
//   OLLAMA_THINK  false (default) | low | medium | high   — thinking made this task ~5x slower
//   OLLAMA_NUM_CTX unset by default: the model's own Modelfile value is used (100k for qwen4-3060)
//   OLLAMA_KEEP_ALIVE default 24h, so the model and its cached prompt prefix stay loaded

const fetch = require('node-fetch');

const OLLAMA_URL = process.env.OLLAMA_URL || 'http://localhost:11434';
const MODEL = process.env.OLLAMA_MODEL || 'qwen4-3060:latest';
const NUM_CTX = process.env.OLLAMA_NUM_CTX ? parseInt(process.env.OLLAMA_NUM_CTX, 10) : null;
const KEEP_ALIVE = process.env.OLLAMA_KEEP_ALIVE || '24h';
const THINK = (process.env.OLLAMA_THINK || 'false') === 'false' ? false : process.env.OLLAMA_THINK;

// Schema for the layer array. `categories` limits the category field to known values.
function buildLayerSchema(categories, { minItems = 4, maxItems = 6 } = {}) {
    return {
        type: 'array',
        minItems,
        maxItems,
        items: {
            type: 'object',
            properties: {
                type: { enum: ['bed', 'mid', 'event'] },
                query: { type: 'string' },
                tags: { type: 'string' },
                category: { enum: categories },
                volume: { type: 'number' },
                interval: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 }
            },
            required: ['type', 'query', 'tags', 'category', 'volume']
        }
    };
}

// Sends a system + user message, returns { data, seconds } where data is the parsed JSON.
// Throws on HTTP errors or unparseable output.
async function chatJSON({ system, user, schema, temperature = 0.7 }) {
    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: user });

    const response = await fetch(`${OLLAMA_URL}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model: MODEL,
            messages,
            stream: false,
            think: THINK,
            format: schema,
            keep_alive: KEEP_ALIVE,
            options: { temperature, ...(NUM_CTX ? { num_ctx: NUM_CTX } : {}) }
        })
    });

    if (!response.ok) {
        const err = new Error(`Ollama error: ${response.status}`);
        err.status = response.status;
        throw err;
    }

    const body = await response.json();
    const raw = body.message?.content ?? '';
    let data;
    try {
        data = JSON.parse(raw);
    } catch {
        const err = new Error('LLM returned invalid JSON');
        err.raw = raw;
        throw err;
    }
    return { data, seconds: Math.round((body.total_duration || 0) / 1e9) };
}

// Loads the model and caches the system prompt prefix so the first real request is fast.
// Generates one token and throws the result away. Never throws.
async function warmUp(system) {
    const started = Date.now();
    try {
        await fetch(`${OLLAMA_URL}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: MODEL,
                messages: [{ role: 'system', content: system }, { role: 'user', content: 'Scene: warm-up' }],
                stream: false,
                think: false,
                keep_alive: KEEP_ALIVE,
                options: { num_predict: 1, ...(NUM_CTX ? { num_ctx: NUM_CTX } : {}) }
            })
        });
        return Math.round((Date.now() - started) / 1000);
    } catch (error) {
        console.error('   ⚠️  LLM warm-up failed:', error.message);
        return null;
    }
}

module.exports = { chatJSON, buildLayerSchema, warmUp, MODEL };
