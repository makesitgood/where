# Where?

Describe a place, get an ambient soundscape. "A rainy city evening with distant thunder" becomes a handful of layered sounds (steady beds, mid-level textures, occasional one-shot events) pulled from [Freesound](https://freesound.org) and mixed live in your browser. A local LLM plans the layers; you can then lock, swap, rate and mix them.

## How it fits together

Three pieces, which you can host wherever you like:

| Piece | What it is | Needs |
|-------|-----------|-------|
| **Static page** | `index.html` (+ your `config.js`). Plain HTML/JS, Web Audio, no build step. | Any static host |
| **Server** | `server.js`, a small Node/Express API. Plans scenes with the LLM, searches Freesound, stores feedback in SQLite. | Node, a [Freesound API key](https://freesound.org/apiv2/apply) |
| **LLM** | [Ollama](https://ollama.com), called by the server. | A model with a large context window (see below) |

## Run it

**Server**

```bash
pnpm install        # or npm install
cp .env.example .env   # add FREESOUND_API_KEY, see the other options inside
pnpm start
```

**Page**: serve `index.html` from anywhere (`python3 -m http.server` is fine for trying it). To point it at a server that isn't `localhost:3001`, copy `config.example.js` to `config.js`, set `apiBaseUrl`, and host it next to `index.html`.

**Hosting it for real**: put the static files on any static host, run the server anywhere that can reach Ollama, and set `ALLOWED_ORIGINS` in the server's `.env` to the page's origin. If the page is HTTPS, the server has to be too (a reverse proxy or tunnel works).

**Ollama**: point `OLLAMA_URL` at your instance and set `OLLAMA_MODEL`. The tag vocabulary goes into the system prompt (~16k tokens), so use a model that handles long context and JSON-schema output, and keep `OLLAMA_NUM_CTX` at 32768 or more. The default is `qwen4:35b-a3b`; smaller models may work but aren't tested. The first request after a restart is slow while the prompt is cached.

## Tags

`freesound-tags.json` and `concept-mappings.json` are the vocabulary the LLM picks from, built from Freesound's tags. They're included and ready to use. To rebuild or extend them, see [TAG-COLLECTION-README.md](TAG-COLLECTION-README.md) (`pnpm run tags:*`).

## Using it

Pick a preset or write a scene and hit Generate. Each layer has volume (and frequency, for events), 👍 to lock a sound so it survives regenerating, 👎 to blacklist it for that scene, and ♻️ to try another. Scenes can be saved in the browser. Layers drift and breathe over time (toggle **Evolve**), **Space** sets the reverb, and Space bar / `M` pause and mute.

## Sounds and credits

Every sound comes from Freesound and keeps its uploader's license (many are CC BY, some are non-commercial). The app credits each sound by name, uploader and license next to its layer and in a list under the layers. If you build on this, keep the credits, and check the licenses before using a mix commercially.

## License

[MIT](LICENSE)
