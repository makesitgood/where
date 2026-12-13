# Ambient Scene Mixer

A web-based ambient sound generator that creates layered soundscapes from natural language descriptions. Uses Freesound.org's vast library to build immersive audio environments.

# TODO

- [x] Better tuning mechanism (change frequency, play sounds individually out of loop)
- [x] Better feedback mechanism (this sound is good or bad for this prompt)
- [ ] Save your own presets from prompt
    - [ ] Save existing sounds or regenerate each time?
- [x] Try harder
- [ ] Use tuning feedback
- [ ] replace better-sqlite with sqlite3 for ease of ... everything

## Architecture

- **Frontend**: Static HTML/CSS/JS (hosted on S3)
- **Backend**: Node.js/Express server (runs locally, proxies Freesound API)

## Setup

### 1. Get a Freesound API Key

1. Go to https://freesound.org/apiv2/apply
2. Create an account (free)
3. Request API credentials
4. You'll receive an API key (looks like a long string of characters)

### 2. Backend Setup

```bash
# Install dependencies
npm install

# Create .env file from template
cp .env.example .env

# Edit .env and add your Freesound API key
# FREESOUND_API_KEY=your_actual_key_here

# Start the server
npm start

# Or use nodemon for development (auto-restart on changes)
npm run dev
```

The backend will run on `http://localhost:3001`

### 3. Frontend Setup

Simply open `ambient-mixer.html` in your browser. It will connect to your local backend.

**For local testing:**
- Just open the HTML file directly in your browser
- Or use any static file server: `python3 -m http.server 8000`

## Deployment

### Deploy Frontend to S3

**Initial Setup:**

1. Create S3 bucket (e.g., `where.makesitgood.net`)
2. Enable static website hosting in bucket Properties
3. Set index document to `ambient-mixer.html`
4. Make bucket public and add this bucket policy:

```json
{
    "Version": "2012-10-17",
    "Statement": [
        {
            "Sid": "PublicReadGetObject",
            "Effect": "Allow",
            "Principal": "*",
            "Action": "s3:GetObject",
            "Resource": "arn:aws:s3:::where.makesitgood.net/*"
        }
    ]
}
```

5. Update DNS (CNAME record):
   - Name: `where`
   - Value: `where.makesitgood.net.s3-website-us-east-1.amazonaws.com`

**Deploy Updates:**

Edit the deploy script first to set your bucket name, then:

```bash
# Make script executable (first time only)
chmod +x deploy.sh

# Deploy
./deploy.sh
```

The deploy script:
- Uploads with `no-cache` headers to force browser refresh
- Adds version metadata for tracking

**Note:** Users may still need to hard refresh (Ctrl+Shift+R / Cmd+Shift+R) to see updates immediately.

### Update API URL for Production

If you deploy the backend to a cloud server:

1. Edit `ambient-mixer.html` and change:
   ```javascript
   const API_BASE_URL = 'http://localhost:3001/api';
   ```
   to:
   ```javascript
   const API_BASE_URL = 'https://your-backend-domain.com/api';
   ```

2. Deploy backend to:
   - Railway.app (easiest)
   - Render.com
   - Heroku
   - DigitalOcean App Platform
   - AWS EC2/Lambda

### Add CloudFront (Later)

For better performance and HTTPS, add CloudFront distribution pointing to your S3 bucket and update the deploy script to include cache invalidation.

## Usage

1. Start the backend server (`npm start`)
2. Open `ambient-mixer.html` in your browser (or visit your S3 URL)
3. Click a preset or write your own scene description
4. Click "Generate Scene"
5. Adjust individual layer volumes as desired

### Example Scenes

- "A cozy coffee shop on a rainy afternoon with jazz music"
- "Summer night in the South with crickets and distant voices"
- "Busy downtown intersection with traffic and sirens"
- "Peaceful forest path with birds and a stream"
- "Ocean beach with waves and seagulls"

## How It Works

The app creates three types of audio layers:

1. **Bed layers** - Constant ambient loops (rain, traffic hum, crickets)
2. **Mid layers** - Semi-regular sounds (conversation, wind, waves)
3. **Event layers** - Occasional one-shots (door opening, car horn, thunder)

Each layer is independently controllable and uses real sounds from Freesound.org.

## Troubleshooting

**"Search error: Failed to fetch"**
- Make sure backend server is running (`npm start`)
- Check that `.env` file exists with valid API key
- Backend should be at `http://localhost:3001`

**No sounds playing**
- Check browser console for errors
- Some browsers block audio until user interaction - click a button first
- Try refreshing the page

**Updates not showing on S3**
- Use the deploy script which sets no-cache headers
- Users may need to hard refresh (Ctrl+Shift+R)

## License

MIT - Free to use and modify
