# Freesound Tag Collection System

A system for building and maintaining a comprehensive database of Freesound tags with frequency and category information.

## Overview

This system helps translate natural language scene descriptions into effective Freesound queries by:
1. **Scraping** popular tags from Freesound
2. **Sampling** the API to get tag frequency and category associations
3. **Manual curation** of concept mappings
4. **Regular updates** to keep data fresh

## Files

- `tag-scraper.js` - Scrapes Freesound's tag browse page for popular tags
- `tag-sampler.js` - Samples sounds from API to build frequency data
- `update-tags.js` - Monthly update script (incremental sampling)
- `concept-mappings.json` - Manual curations for concept → tag translation
- `freesound-tags.json` - The generated tag database (output)

## Setup

```bash
# Install dependencies (already in your package.json)
npm install

# Make sure .env has your API key
FREESOUND_API_KEY=your_key_here
```

## Initial Build

Run these in order:

```bash
# Step 1: Scrape popular tags (fast - ~30 seconds)
node tag-scraper.js

# Step 2: Sample API for frequency data (slow - ~30 minutes)
node tag-sampler.js
```

This will create `freesound-tags.json` with:
- ~3,000+ unique tags
- Frequency counts from ~3,500 sampled sounds
- BST category associations
- Last updated timestamp

## Monthly Updates

```bash
# Run this monthly to keep data fresh
node update-tags.js
```

This will:
- Create a backup of current database
- Sample ~800 additional sounds from key categories
- Check for new popular tags
- Update frequencies and add new tags
- Save updated database

## Tag Database Schema

```json
{
  "last_updated": "2025-02-18T10:30:00Z",
  "source": "api_sample",
  "total_tags": 3247,
  "total_sounds_sampled": 3500,
  "tags": {
    "rain": {
      "count": 423,
      "categories": ["fx-n", "ss-n"],
      "source": "api_sample"
    },
    "ambience": {
      "count": 1534,
      "categories": ["ss-n", "ss-u", "ss-i"],
      "source": "api_sample"
    }
  }
}
```

## Concept Mappings

`concept-mappings.json` provides manual curations:

```json
{
  "concepts": {
    "morning": {
      "tags": ["birds", "dawn", "rooster", "quiet", "ambience"],
      "avoid": ["morning"],
      "note": "Describe the sounds, not the time"
    }
  }
}
```

Edit this file to add new mappings or mark concepts to avoid.

## Using the Data

### In Your Query Generator

```javascript
const tagDB = require('./freesound-tags.json');
const concepts = require('./concept-mappings.json');

// Check if a tag exists and is popular
function isGoodTag(tag) {
  const tagData = tagDB.tags[tag.toLowerCase()];
  return tagData && tagData.count > 10;
}

// Get tags for a concept
function getConceptTags(concept) {
  const mapping = concepts.concepts[concept];
  if (mapping && mapping.avoid) return null;
  return mapping ? mapping.tags : null;
}

// Get most popular tags for a BST category
function getPopularTagsForCategory(bstId, limit = 10) {
  return Object.entries(tagDB.tags)
    .filter(([tag, data]) => data.categories.includes(bstId))
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, limit)
    .map(([tag]) => tag);
}
```

### In Your LLM Prompt

Add this context to your prompt:

```
Available Freesound tags (top 500 by frequency):
${Object.keys(tagDB.tags).slice(0, 500).join(', ')}

Common tags by category:
- Nature soundscapes: ${getPopularTagsForCategory('ss-n', 20)}
- Urban soundscapes: ${getPopularTagsForCategory('ss-u', 20)}
...
```

## Data Quality

### Sources
- **Scrape**: Tags from Freesound's browse page (most popular publicly)
- **API Sample**: Frequency data from actual sound files
- **Manual**: Curated concept mappings

### Maintenance Schedule
- **Weekly**: Check for API changes
- **Monthly**: Run `update-tags.js` for fresh data
- **Quarterly**: Review and update `concept-mappings.json`

### Rate Limiting
The sampler is configured to be API-friendly:
- 100ms delay between requests
- Samples ~3,500 sounds initially (~30 min)
- Updates sample ~800 sounds (~8 min)

## Troubleshooting

**"No tags found" error:**
- Freesound's HTML structure may have changed
- Check their browse/tags page manually
- Update the regex in `tag-scraper.js`

**API errors:**
- Verify API key in `.env`
- Check API rate limits (shouldn't hit them with our delays)
- Freesound may be down - check status

**Low tag counts:**
- Normal for niche tags
- Consider filtering tags with count < 5 in your queries

## Future Enhancements

1. **Add tag relationships** (synonyms, related tags)
2. **Track trending tags** (month-over-month growth)
3. **Geographic tag data** (tags by region for location-specific queries)
4. **Audio descriptor mappings** (pitch, BPM, duration ranges)
5. **User feedback loop** (track which queries work best)

## Stats

Expected output from initial build:
- ~3,000-4,000 unique tags
- ~3,500 sounds sampled
- Coverage of all 23 BST subcategories
- Top tags: ambience (~1500+), loop (~1200+), nature (~800+)
