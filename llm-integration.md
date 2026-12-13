# How to Use the Freesound Query Prompt with LLMs

## Step 1: Build the Prompt

```bash
npm run prompt:build
```

This creates two files:
- `freesound-query-prompt-production.md` (formatted)
- `freesound-query-prompt-production.txt` (plain text)

Both contain the same prompt with your actual tag data embedded.

## Step 2: Choose Your LLM Integration Method

### Option A: Direct Copy/Paste (Simplest)

**For one-off queries:**

1. Open `freesound-query-prompt-production.txt`
2. Copy the entire content
3. Paste into ChatGPT/Claude/etc.
4. Follow with your query: "Generate layers for: rainy café in Paris"

**Pros:** Dead simple, no code
**Cons:** Manual, can't automate

---

### Option B: API Call with System Prompt (Recommended)

**For your backend to generate queries on-demand:**

```javascript
// In your Node backend
const fs = require('fs');
const fetch = require('node-fetch');

// Load the prompt once at startup
const FREESOUND_PROMPT = fs.readFileSync('./freesound-query-prompt-production.txt', 'utf-8');

async function generateSceneQuery(userDescription) {
    // Using OpenAI API
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`
        },
        body: JSON.stringify({
            model: 'gpt-4',
            messages: [
                {
                    role: 'system',
                    content: FREESOUND_PROMPT
                },
                {
                    role: 'user',
                    content: userDescription
                }
            ],
            temperature: 0.7,
            response_format: { type: "json_object" } // Force JSON output
        })
    });
    
    const data = await response.json();
    const layers = JSON.parse(data.choices[0].message.content);
    
    return layers;
}

// Usage
const layers = await generateSceneQuery("Busy Tokyo street at night with neon signs");
console.log(layers);
```

**Pros:** Automated, consistent, can be part of your app
**Cons:** Costs per API call, need API key

---

### Option C: Using Anthropic Claude API

```javascript
const Anthropic = require('@anthropic-ai/sdk');
const fs = require('fs');

const anthropic = new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY
});

const FREESOUND_PROMPT = fs.readFileSync('./freesound-query-prompt-production.txt', 'utf-8');

async function generateSceneQuery(userDescription) {
    const message = await anthropic.messages.create({
        model: 'claude-3-5-sonnet-20241022',
        max_tokens: 2000,
        system: FREESOUND_PROMPT,
        messages: [
            {
                role: 'user',
                content: userDescription
            }
        ]
    });
    
    // Claude returns JSON in text blocks
    const jsonText = message.content[0].text;
    const layers = JSON.parse(jsonText);
    
    return layers;
}
```

**Pros:** Very good at following complex instructions, handles JSON well
**Cons:** Costs per API call

---

### Option D: Local LLM (Ollama)

**For completely offline/free:**

```bash
# Install Ollama
curl -fsSL https://ollama.com/install.sh | sh

# Pull a model
ollama pull llama3.1:70b

# Run from command line
cat freesound-query-prompt-production.txt > /tmp/prompt.txt
echo "Generate layers for: rainy café in Paris" >> /tmp/prompt.txt
ollama run llama3.1:70b < /tmp/prompt.txt
```

Or via API:

```javascript
async function generateSceneQuery(userDescription) {
    const response = await fetch('http://localhost:11434/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model: 'llama3.1:70b',
            prompt: FREESOUND_PROMPT + '\n\n' + userDescription,
            stream: false
        })
    });
    
    const data = await response.json();
    const layers = JSON.parse(data.response);
    return layers;
}
```

**Pros:** Free, private, no rate limits
**Cons:** Need powerful hardware, slower

---

## Step 3: Add to Your Backend

Create a new endpoint in `server.js`:

```javascript
// Add this to server.js
const FREESOUND_PROMPT = fs.readFileSync('./freesound-query-prompt-production.txt', 'utf-8');

app.post('/api/generate-scene', async (req, res) => {
    try {
        const { description } = req.body;
        
        if (!description) {
            return res.status(400).json({ error: 'Description required' });
        }
        
        // Call your chosen LLM (OpenAI example)
        const openaiResponse = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`
            },
            body: JSON.stringify({
                model: 'gpt-4',
                messages: [
                    { role: 'system', content: FREESOUND_PROMPT },
                    { role: 'user', content: description }
                ],
                temperature: 0.7
            })
        });
        
        const data = await openaiResponse.json();
        const layers = JSON.parse(data.choices[0].message.content);
        
        res.json({ layers });
        
    } catch (error) {
        console.error('Scene generation error:', error);
        res.status(500).json({ error: 'Failed to generate scene' });
    }
});
```

---

## Step 4: Update Your Frontend

Modify `ambient-mixer.html` to call your new endpoint:

```javascript
async function generateScene() {
    const description = document.getElementById('sceneDescription').value.trim();
    
    if (!description) {
        showStatus('Please describe a scene', 'error');
        return;
    }
    
    showStatus('Generating scene with AI...', 'info');
    
    // Call your backend's LLM endpoint
    const response = await fetch(`${API_BASE_URL}/generate-scene`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description })
    });
    
    const { layers } = await response.json();
    
    // Now use those layers to search Freesound
    for (const layer of layers) {
        const results = await searchFreesound(layer.query, layer.tags);
        // ... rest of your existing code
    }
}
```

---

## Cost Estimates

**OpenAI GPT-4:**
- ~$0.03 per query (prompt is ~2K tokens + response ~500 tokens)
- 100 queries = ~$3

**Anthropic Claude:**
- ~$0.024 per query (similar token counts)
- 100 queries = ~$2.40

**Local Ollama:**
- Free
- Requires beefy GPU (70B model needs 40GB+ VRAM)

---

## Recommended Setup

**For development/testing:**
- Use Option A (copy/paste) to test queries manually
- Or Option D (Ollama) if you have the hardware

**For production:**
- Use Option B or C (OpenAI/Claude API)
- Add caching for common queries
- Rate limit users to control costs

---

## Pro Tips

1. **Cache Results**: Store generated layers for common descriptions
   ```javascript
   const cache = new Map();
   if (cache.has(description)) return cache.get(description);
   ```

2. **Validate Output**: Always parse and validate the JSON before using
   ```javascript
   if (!Array.isArray(layers) || layers.length === 0) {
       throw new Error('Invalid layers');
   }
   ```

3. **Fallback to Presets**: If LLM fails, use your existing presets
   ```javascript
   try {
       layers = await generateWithLLM(description);
   } catch (error) {
       layers = presets['downtown']; // Fallback
   }
   ```

4. **User Feedback Loop**: Let users rate generated scenes to improve prompts

---

## Next Steps

1. Run `npm run prompt:build` to generate your prompt
2. Choose an LLM option (B or C recommended for production)
3. Add the endpoint to your backend
4. Update frontend to call it
5. Test with various scene descriptions
6. Monitor costs and quality
