// server.js
const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const winston = require('winston');
const morgan = require('morgan');
const fs = require('fs');
const path = require('path');
const { promptBuilder } = require('./prompt-builder');
const dbModule = require('./db');
require('dotenv').config();

// Create logs directory if it doesn't exist
const logsDir = path.join(__dirname, 'logs');
if (!fs.existsSync(logsDir)) {
    fs.mkdirSync(logsDir);
}

// Winston logger configuration
const logger = winston.createLogger({
    level: 'info',
    format: winston.format.combine(
        winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
        winston.format.errors({ stack: true }),
        winston.format.json()
    ),
    transports: [
        // Write all logs to combined.log
        new winston.transports.File({ 
            filename: path.join(logsDir, 'combined.log'),
            maxsize: 10485760, // 10MB
            maxFiles: 5
        }),
        // Write errors to error.log
        new winston.transports.File({ 
            filename: path.join(logsDir, 'error.log'),
            level: 'error',
            maxsize: 10485760,
            maxFiles: 5
        }),
        // Also log to console
        new winston.transports.Console({
            format: winston.format.combine(
                winston.format.colorize(),
                winston.format.simple()
            )
        })
    ]
});

const app = express();
const PORT = process.env.PORT || 3001;

// Custom morgan token for request body (for POST requests)
morgan.token('body', (req) => {
    if (req.method === 'POST' && req.body) {
        return JSON.stringify(req.body);
    }
    return '-';
});

// HTTP request logging with morgan -> winston
const morganMiddleware = morgan(
    ':remote-addr :method :url :status :response-time ms - :body',
    {
        stream: {
            write: (message) => logger.info(message.trim())
        }
    }
);

app.use(morganMiddleware);

// Initialize prompt builder at startup
(async () => {
    try {
        await promptBuilder.initialize();
        logger.info('Prompt builder initialized successfully');
    } catch (error) {
        logger.error('Prompt builder failed to initialize - local LLM endpoint will not work', { error: error.message });
    }
})();

// Enable CORS for your frontend
app.use(cors({
    origin: '*', // In production, replace with your S3 bucket URL
    methods: ['GET', 'POST'],
    allowedHeaders: ['Content-Type']
}));

app.use(express.json());

// Health check endpoint
app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Search endpoint - proxies requests to Freesound OR uses LLM for scene descriptions
app.get('/api/search', async (req, res) => {
    const clientIp = req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress;
    const startTime = Date.now();
    
    try {
        const { query } = req.query;
        const apiKey = process.env.FREESOUND_API_KEY;

        if (!apiKey) {
            logger.error('API key not configured');
            return res.status(500).json({ 
                error: 'Server configuration error: FREESOUND_API_KEY not set' 
            });
        }

        if (!query) {
            return res.status(400).json({ error: 'Query parameter required' });
        }

        // Detect if this is a scene description vs a simple search
        const isSceneDescription = query.split(' ').length >= 4 || 
                                     /\b(in|at|on|with|during|while)\b/i.test(query);

        if (isSceneDescription) {
            logger.info('Scene generation request', { ip: clientIp, query, type: 'llm' });
            console.log(`\n🎬 Scene description detected: "${query}"`);
            console.log(`   Routing to LLM generator...`);
            
            // Generate layers with LLM
            const prompt = promptBuilder.buildMaximalPrompt(query);
            
            const ollamaResponse = await fetch('http://localhost:11434/api/generate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: 'llama3.1:8b',
                    prompt: prompt,
                    stream: false,
                    options: {
                        temperature: 0.7,
                        num_ctx: 32768
                    }
                })
            });
            
            if (!ollamaResponse.ok) {
                console.log(`   ⚠️  Ollama error, falling back to simple search`);
                return simpleSearch(query, apiKey, res);
            }
            
            const data = await ollamaResponse.json();
            console.log(`   ✅ LLM responded in ${Math.round(data.total_duration / 1e9)}s`);
            
            // Parse layers
            let layers;
            try {
                const responseText = data.response.trim();
                console.log('   📋 Raw LLM response:', responseText.substring(0, 500));
                
                // Remove markdown code blocks
                let cleaned = responseText.replace(/```json\n?|\n?```/g, '');
                
                // Extract just the JSON array - find first [ and last ]
                const firstBracket = cleaned.indexOf('[');
                const lastBracket = cleaned.lastIndexOf(']');
                
                if (firstBracket !== -1 && lastBracket !== -1) {
                    cleaned = cleaned.substring(firstBracket, lastBracket + 1);
                }
                
                layers = JSON.parse(cleaned);
                console.log('   📋 Parsed layers:', JSON.stringify(layers, null, 2));
                
                // Validate we have all layer types
                const hasbed = layers.some(l => l.type === 'bed');
                const hasMid = layers.some(l => l.type === 'mid');
                const hasEvent = layers.some(l => l.type === 'event');
                
                if (!hasbed || !hasMid || !hasEvent) {
                    console.log(`   ⚠️  Missing layer types (bed:${hasbed}, mid:${hasMid}, event:${hasEvent})`);
                    
                    // Try a focused retry for missing types
                    const missingTypes = [];
                    if (!hasbed) missingTypes.push('bed');
                    if (!hasMid) missingTypes.push('mid');
                    if (!hasEvent) missingTypes.push('event');
                    
                    console.log(`   🔄 Requesting missing types: ${missingTypes.join(', ')}`);
                    const additionalLayers = await requestMissingLayers(query, missingTypes);
                    
                    if (additionalLayers && additionalLayers.length > 0) {
                        layers = layers.concat(additionalLayers);
                        console.log(`   ✅ Added ${additionalLayers.length} missing layers`);
                    } else {
                        console.log(`   ⚠️  Could not generate missing layers, continuing anyway`);
                    }
                }
                
            } catch (parseError) {
                console.error('   ❌ Failed to parse LLM response, falling back to simple search');
                return simpleSearch(query, apiKey, res);
            }
            
            // Search Freesound for each layer
            console.log(`   🔍 Searching Freesound for ${layers.length} layers...`);
            
            const results = [];
            for (const layer of layers) {
                try {
                    const searchQuery = layer.query;
                    const freesoundUrl = `https://freesound.org/apiv2/search/text/?query=${encodeURIComponent(searchQuery)}&filter=duration:[5 TO 300]&fields=id,name,previews,duration,username&page_size=1&token=${apiKey}`;
                    
                    const searchResponse = await fetch(freesoundUrl);
                    if (searchResponse.ok) {
                        const searchData = await searchResponse.json();
                        if (searchData.results && searchData.results.length > 0) {
                            // Add layer metadata to each sound
                            searchData.results.forEach(sound => {
                                sound._layer = {
                                    type: layer.type,
                                    query: layer.query,
                                    volume: layer.volume,
                                    interval: layer.interval
                                };
                            });
                            results.push(...searchData.results);
                            console.log(`   ✓ "${searchQuery}": ${searchData.results.length} sounds`);
                        } else {
                            console.log(`   ⚠️  "${searchQuery}": 0 results`);
                        }
                    }
                } catch (error) {
                    console.error(`   ❌ Error searching "${layer.query}":`, error.message);
                }
            }
            
            console.log(`   ✅ Total: ${results.length} sounds from ${layers.length} layers`);
            
            const duration = Date.now() - startTime;
            logger.info('Scene generation complete', {
                ip: clientIp,
                query,
                duration_ms: duration,
                layers: layers.length,
                sounds: results.length,
                type: 'llm'
            });
            
            return res.json({
                results: results,
                count: results.length,
                query: query,
                generated_by_llm: true
            });
            
        } else {
            // Simple search - pass directly to Freesound
            logger.info('Simple search request', { ip: clientIp, query, type: 'direct' });
            return simpleSearch(query, apiKey, res);
        }

    } catch (error) {
        const duration = Date.now() - startTime;
        logger.error('Search error', {
            ip: clientIp,
            error: error.message,
            stack: error.stack,
            duration_ms: duration
        });
        console.error('Search error:', error);
        res.status(500).json({ 
            error: 'Internal server error', 
            message: error.message 
        });
    }
});

// Helper to request specific missing layer types
async function requestMissingLayers(sceneDescription, missingTypes) {
    const typeDescriptions = {
        bed: 'a constant background loop sound',
        mid: 'a semi-regular atmospheric sound',
        event: 'an occasional punctuation sound with random timing'
    };
    
    const typeExamples = {
        bed: '{"type":"bed","query":"rain steady","tags":"rain weather","category":"Sound effects > Natural elements and explosions","volume":0.6}',
        mid: '{"type":"mid","query":"birds chirping","tags":"birds nature","category":"Sound effects > Animals","volume":0.4}',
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
                model: 'llama3.1:8b',
                prompt: prompt,
                stream: false,
                options: {
                    temperature: 0.7,
                    num_ctx: 8192  // Smaller context for this focused request
                }
            })
        });
        
        if (!ollamaResponse.ok) return null;
        
        const data = await ollamaResponse.json();
        const responseText = data.response.trim();
        const cleaned = responseText.replace(/```json\n?|\n?```/g, '');
        const layers = JSON.parse(cleaned);
        
        // Validate we got the right types
        return Array.isArray(layers) ? layers.filter(l => missingTypes.includes(l.type)) : null;
        
    } catch (error) {
        console.error('   ❌ Error requesting missing layers:', error.message);
        return null;
    }
}

// Helper function for simple direct searches
async function simpleSearch(query, apiKey, res) {
    console.log(`\n🔍 Simple search: "${query}"`);
    
    const freesoundUrl = `https://freesound.org/apiv2/search/text/?query=${encodeURIComponent(query)}&filter=duration:[5 TO 300]&fields=id,name,previews,duration,username&page_size=15&token=${apiKey}`;
    
    const response = await fetch(freesoundUrl);
    
    if (!response.ok) {
        const errorText = await response.text();
        console.error('Freesound API error:', response.status, errorText);
        return res.status(response.status).json({ 
            error: `Freesound API error: ${response.status}`,
            details: errorText
        });
    }

    const data = await response.json();
    console.log(`   Found ${data.results?.length || 0} results`);

    res.json({
        results: data.results || [],
        count: data.count,
        query: query,
        generated_by_llm: false
    });
}

// Proxy endpoint for downloading sounds (handles CORS)
app.get('/api/proxy-sound', async (req, res) => {
    try {
        const { url } = req.query;

        if (!url || !url.startsWith('https://freesound.org/')) {
            return res.status(400).json({ error: 'Invalid sound URL' });
        }

        console.log(`Proxying sound: ${url}`);

        const response = await fetch(url);
        
        if (!response.ok) {
            return res.status(response.status).json({ 
                error: 'Failed to fetch sound' 
            });
        }

        // Forward the response headers
        res.set('Content-Type', response.headers.get('content-type'));
        res.set('Content-Length', response.headers.get('content-length'));
        
        // Pipe the audio stream to the client
        response.body.pipe(res);

    } catch (error) {
        console.error('Proxy error:', error);
        res.status(500).json({ 
            error: 'Failed to proxy sound', 
            message: error.message 
        });
    }
});

// Get sound details by ID
app.get('/api/sound/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const apiKey = process.env.FREESOUND_API_KEY;

        if (!apiKey) {
            return res.status(500).json({ 
                error: 'Server configuration error: FREESOUND_API_KEY not set' 
            });
        }

        const freesoundUrl = `https://freesound.org/apiv2/sounds/${id}/?token=${apiKey}`;
        const response = await fetch(freesoundUrl);

        if (!response.ok) {
            return res.status(response.status).json({ 
                error: 'Sound not found' 
            });
        }

        const data = await response.json();
        res.json(data);

    } catch (error) {
        console.error('Error fetching sound:', error);
        res.status(500).json({ 
            error: 'Failed to fetch sound details', 
            message: error.message 
        });
    }
});

// Local LLM endpoint - uses Ollama with full tag database in context
app.post('/api/generate-scene-local', async (req, res) => {
    try {
        const { description } = req.body;
        
        if (!description) {
            return res.status(400).json({ error: 'Description required' });
        }
        
        // Build maximal prompt with all tag data
        const prompt = promptBuilder.buildMaximalPrompt(description);
        const stats = promptBuilder.getStats(prompt);
        
        console.log(`\n🤖 Generating scene with local LLM`);
        console.log(`   Description: "${description}"`);
        console.log(`   Prompt size: ${stats.characters} chars (~${stats.tokens} tokens)`);
        
        // Call Ollama
        const ollamaResponse = await fetch('http://localhost:11434/api/generate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'llama3.1:8b',
                prompt: prompt,
                stream: false,
                options: {
                    temperature: 0.7,
                    num_ctx: 32768  // 32K context window
                }
            })
        });
        
        if (!ollamaResponse.ok) {
            throw new Error(`Ollama error: ${ollamaResponse.status}`);
        }
        
        const data = await ollamaResponse.json();
        console.log(`   ✅ Generated in ${Math.round(data.total_duration / 1e9)}s`);
        
        // Parse the JSON response
        let layers;
        try {
            // Ollama returns JSON in the response field
            const responseText = data.response.trim();
            // Remove markdown code blocks if present
            const cleaned = responseText.replace(/```json\n?|\n?```/g, '');
            layers = JSON.parse(cleaned);
        } catch (parseError) {
            console.error('   ❌ Failed to parse LLM response:', data.response);
            return res.status(500).json({ 
                error: 'LLM returned invalid JSON',
                raw_response: data.response 
            });
        }
        
        res.json({ layers });
        
    } catch (error) {
        console.error('❌ Local LLM error:', error.message);
        
        if (error.message.includes('ECONNREFUSED')) {
            return res.status(503).json({ 
                error: 'Ollama not running',
                hint: 'Start Ollama with: ollama serve'
            });
        }
        
        res.status(500).json({ 
            error: 'Failed to generate scene',
            message: error.message 
        });
    }
});

// Feedback endpoint - record user ratings for sounds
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
        
        const feedbackData = {
            rating,
            scene_query,
            layer_query: layer.query,
            sound_id: sound.id,
            sound_name: sound.name,
            layer_type: layer.type,
            layer_volume: layer.volume,
            layer_interval: layer.interval,
            client_ip: clientIp
        };
        
        dbModule.recordFeedback(feedbackData);
        
        res.json({ success: true });
        
    } catch (error) {
        logger.error('Feedback error', {
            ip: clientIp,
            error: error.message
        });
        res.status(500).json({ error: 'Failed to record feedback' });
    }
});

app.listen(PORT, () => {
    console.log(`
╔════════════════════════════════════════╗
║  Ambient Scene Mixer - Backend Server  ║
╚════════════════════════════════════════╝

Server running on: http://localhost:${PORT}
Health check: http://localhost:${PORT}/health

Endpoints:
  GET  /api/search?query=rain&tags=ambient
  GET  /api/sound/:id
  GET  /api/proxy-sound?url=<freesound_url>

Make sure FREESOUND_API_KEY is set in .env file
    `);
});
