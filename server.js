// server.js
const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3001;

// Enable CORS for your frontend
app.use(cors({
    origin: 'https://where.makesitgood.net', // In production, replace with your S3 bucket URL
    methods: ['GET', 'POST'],
    allowedHeaders: ['Content-Type']
}));

app.use(express.json());

// Health check endpoint
app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Search endpoint - proxies requests to Freesound
app.get('/api/search', async (req, res) => {
    try {
        const { query, tags } = req.query;
        const apiKey = process.env.FREESOUND_API_KEY;

        if (!apiKey) {
            return res.status(500).json({ 
                error: 'Server configuration error: FREESOUND_API_KEY not set' 
            });
        }

        if (!query) {
            return res.status(400).json({ error: 'Query parameter required' });
        }

        const searchQuery = tags ? `${query} ${tags}` : query;
        const freesoundUrl = `https://freesound.org/apiv2/search/text/?query=${encodeURIComponent(searchQuery)}&filter=duration:[5 TO 300]&fields=id,name,previews,duration,username&page_size=15&token=${apiKey}`;

        console.log(`Searching Freesound for: "${searchQuery}"`);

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
        console.log(`Found ${data.results?.length || 0} results`);

        res.json({
            results: data.results || [],
            count: data.count,
            query: searchQuery
        });

    } catch (error) {
        console.error('Search error:', error);
        res.status(500).json({ 
            error: 'Internal server error', 
            message: error.message 
        });
    }
});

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
