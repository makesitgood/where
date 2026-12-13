// db.js
// SQLite database for feedback and sound tracking

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const logger = require('./logger');

// Ensure data directory exists
const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir);
}

const dbPath = path.join(dataDir, 'ambient-mixer.db');
const db = new Database(dbPath);

// Enable WAL mode for better concurrency
db.pragma('journal_mode = WAL');

// Create tables
db.exec(`
    CREATE TABLE IF NOT EXISTS feedback (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        rating TEXT NOT NULL CHECK(rating IN ('up', 'down')),
        scene_query TEXT NOT NULL,
        layer_query TEXT NOT NULL,
        sound_id INTEGER NOT NULL,
        sound_name TEXT,
        layer_type TEXT NOT NULL,
        layer_volume REAL,
        layer_interval TEXT,
        client_ip TEXT,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_feedback_sound ON feedback(sound_id);
    CREATE INDEX IF NOT EXISTS idx_feedback_rating ON feedback(rating);
    CREATE INDEX IF NOT EXISTS idx_feedback_scene ON feedback(scene_query);
    CREATE INDEX IF NOT EXISTS idx_feedback_timestamp ON feedback(timestamp);
    CREATE INDEX IF NOT EXISTS idx_feedback_ip ON feedback(client_ip);
    CREATE INDEX IF NOT EXISTS idx_feedback_layer_query ON feedback(layer_query);

    CREATE TABLE IF NOT EXISTS sound_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sound_id INTEGER NOT NULL,
        sound_name TEXT,
        layer_query TEXT NOT NULL,
        scene_query TEXT NOT NULL,
        client_ip TEXT,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_usage_sound ON sound_usage(sound_id);
    CREATE INDEX IF NOT EXISTS idx_usage_timestamp ON sound_usage(timestamp);

    CREATE TABLE IF NOT EXISTS hits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        day TEXT NOT NULL,
        kind TEXT NOT NULL,
        ref TEXT,
        country TEXT,
        device TEXT,
        standalone INTEGER DEFAULT 0,
        is_return INTEGER DEFAULT 0,
        visitor TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_hits_day ON hits (day, kind);

    CREATE TABLE IF NOT EXISTS feedback_notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message TEXT NOT NULL,
        contact TEXT,
        context TEXT,
        user_agent TEXT,
        client_ip TEXT,
        read INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS shared_scenes (
        id TEXT PRIMARY KEY,
        data TEXT NOT NULL,
        client_ip TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_shared_ip_time ON shared_scenes(client_ip, created_at);
`);

logger.info('Database initialized', { path: dbPath });

// Prepared statements
const statements = {
    insertFeedback: db.prepare(`
        INSERT INTO feedback (
            rating, scene_query, layer_query, sound_id, sound_name,
            layer_type, layer_volume, layer_interval, client_ip
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    
    insertUsage: db.prepare(`
        INSERT INTO sound_usage (
            sound_id, sound_name, layer_query, scene_query, client_ip
        ) VALUES (?, ?, ?, ?, ?)
    `),
    
    getSoundRating: db.prepare(`
        SELECT 
            sound_id,
            COUNT(*) as total_ratings,
            SUM(CASE WHEN rating = 'up' THEN 1 ELSE 0 END) as upvotes,
            SUM(CASE WHEN rating = 'down' THEN 1 ELSE 0 END) as downvotes,
            (SUM(CASE WHEN rating = 'up' THEN 1 ELSE 0 END) * 1.0 / COUNT(*)) as rating_score
        FROM feedback
        WHERE sound_id = ?
        GROUP BY sound_id
    `),
    
    getSoundsByQuery: db.prepare(`
        SELECT 
            f.sound_id,
            f.sound_name,
            COUNT(*) as usage_count,
            SUM(CASE WHEN rating = 'up' THEN 1 ELSE 0 END) as upvotes,
            SUM(CASE WHEN rating = 'down' THEN 1 ELSE 0 END) as downvotes
        FROM sound_usage u
        LEFT JOIN feedback f ON u.sound_id = f.sound_id
        WHERE u.layer_query = ?
        GROUP BY u.sound_id
        ORDER BY upvotes DESC, usage_count DESC
        LIMIT 20
    `),

    // Sound IDs this user has downvoted on this specific scene.
    // Used as a hard per-user-per-scene filter — never show these again.
    getPersonalDownvotes: db.prepare(`
        SELECT DISTINCT sound_id
        FROM feedback
        WHERE client_ip = ?
          AND scene_query = ?
          AND rating = 'down'
    `),

    // Sound IDs downvoted N+ times on a specific layer_query across all users.
    // Indicates a bad fit between this search term and the sound.
    getQueryBlacklist: db.prepare(`
        SELECT sound_id
        FROM feedback
        WHERE layer_query = ?
          AND rating = 'down'
        GROUP BY sound_id
        HAVING COUNT(*) >= ?
    `),

    // Sound IDs downvoted N+ times regardless of scene or query.
    // Indicates the sound itself is low quality or mislabeled.
    getGlobalBlacklist: db.prepare(`
        SELECT sound_id
        FROM feedback
        WHERE rating = 'down'
        GROUP BY sound_id
        HAVING COUNT(*) >= ?
    `),

    // layer_query strings that this user has downvoted on this scene.
    // Fed back to the LLM so it tries different search angles on regeneration.
    getRejectedLayerQueries: db.prepare(`
        SELECT DISTINCT layer_query
        FROM feedback
        WHERE client_ip = ?
          AND scene_query = ?
          AND rating = 'down'
    `),

    // Check if this user has ever upvoted a specific sound (any scene/query).
    // Used to badge sounds the user has personally liked before.
    getPersonalUpvote: db.prepare(`
        SELECT COUNT(*) as count
        FROM feedback
        WHERE client_ip = ?
          AND sound_id = ?
          AND rating = 'up'
    `),

    // Check if a sound has been upvoted N+ times globally.
    // Used to badge community favourites.
    insertHit: db.prepare(`INSERT INTO hits (day, kind, ref, country, device, standalone, is_return, visitor) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
    countHitsByVisitorToday: db.prepare(`SELECT COUNT(*) as count FROM hits WHERE visitor = ? AND day = ?`),
    insertNote: db.prepare(`INSERT INTO feedback_notes (message, contact, context, user_agent, client_ip) VALUES (?, ?, ?, ?, ?)`),
    countNotesByIp: db.prepare(`SELECT COUNT(*) as count FROM feedback_notes WHERE client_ip = ? AND created_at > datetime('now', ?)`),
    countNotesToday: db.prepare(`SELECT COUNT(*) as count FROM feedback_notes WHERE created_at > datetime('now', '-1 day')`),
    hasNote: db.prepare(`SELECT 1 FROM feedback_notes WHERE client_ip = ? AND message = ? LIMIT 1`),
    getSharedScene: db.prepare(`SELECT data FROM shared_scenes WHERE id = ?`),
    insertSharedScene: db.prepare(`INSERT INTO shared_scenes (id, data, client_ip) VALUES (?, ?, ?)`),
    countRecentShares: db.prepare(`
        SELECT COUNT(*) as count FROM shared_scenes
        WHERE client_ip = ? AND created_at > datetime('now', '-1 hour')
    `),

    getGlobalUpvoteCount: db.prepare(`
        SELECT COUNT(*) as count
        FROM feedback
        WHERE sound_id = ?
          AND rating = 'up'
    `),
};

module.exports = {
    db,
    statements,

    // Store a scene under a short content-derived id. Identical scenes get the same id,
    // so re-sharing is idempotent. Returns { id } or { rateLimited: true }.
    saveSharedScene(scene, clientIp, hourlyLimit = 30) {
        const json = JSON.stringify(scene);
        const hash = require('crypto').createHash('sha256').update(json).digest('base64url');
        for (let len = 8; len <= hash.length; len += 2) {
            const id = hash.slice(0, len);
            const existing = statements.getSharedScene.get(id);
            if (!existing) {
                if (statements.countRecentShares.get(clientIp).count >= hourlyLimit) return { rateLimited: true };
                statements.insertSharedScene.run(id, json, clientIp);
                return { id };
            }
            if (existing.data === json) return { id };   // same scene already stored
            // otherwise a prefix collision: try a longer id
        }
        throw new Error('Could not allocate scene id');
    },

    // Store a feedback note, or say why not. Limits: 3/hour and 10/day per IP, 100/day overall,
    // and an identical repeat from the same IP is treated as already received.
    saveNote({ message, contact, context, userAgent }, clientIp) {
        if (statements.hasNote.get(clientIp, message)) return { duplicate: true };
        if (statements.countNotesByIp.get(clientIp, '-1 hour').count >= 3) return { rateLimited: true };
        if (statements.countNotesByIp.get(clientIp, '-1 day').count >= 10) return { rateLimited: true };
        if (statements.countNotesToday.get().count >= 100) return { rateLimited: true };
        statements.insertNote.run(message, contact || null, context || null, userAgent || null, clientIp);
        return { ok: true };
    },

    getSharedScene(id) {
        const row = statements.getSharedScene.get(id);
        return row ? JSON.parse(row.data) : null;
    },
    
    // Record feedback
    recordFeedback(data) {
        try {
            statements.insertFeedback.run(
                data.rating,
                data.scene_query,
                data.layer_query,
                data.sound_id,
                data.sound_name,
                data.layer_type,
                data.layer_volume,
                JSON.stringify(data.layer_interval),
                data.client_ip
            );
            logger.info('Feedback recorded', { 
                sound_id: data.sound_id, 
                rating: data.rating,
                layer_query: data.layer_query
            });
            return { success: true };
        } catch (error) {
            logger.error('Failed to record feedback', { error: error.message });
            throw error;
        }
    },
    
    // Record sound usage
    recordUsage(data) {
        try {
            statements.insertUsage.run(
                data.sound_id,
                data.sound_name,
                data.layer_query,
                data.scene_query,
                data.client_ip
            );
        } catch (error) {
            logger.error('Failed to record usage', { error: error.message });
        }
    },
    
    // Get sound rating score
    getSoundRating(soundId) {
        return statements.getSoundRating.get(soundId);
    },
    
    // Get top sounds for a query
    getTopSounds(layerQuery) {
        return statements.getSoundsByQuery.all(layerQuery);
    },

    // Returns a Set of sound IDs to exclude for a given user + scene combination.
    // Merges all three blacklist levels: personal, query-level, and global.
    getBlacklistedSoundIds({ clientIp, sceneQuery, layerQuery, queryThreshold = 3, globalThreshold = 5 }) {
        const ids = new Set();

        // Level 1: this user downvoted this sound on this scene
        statements.getPersonalDownvotes.all(clientIp, sceneQuery)
            .forEach(r => ids.add(r.sound_id));

        // Level 2: sound downvoted 3+ times on this specific search query
        if (layerQuery) {
            statements.getQueryBlacklist.all(layerQuery, queryThreshold)
                .forEach(r => ids.add(r.sound_id));
        }

        // Level 3: sound downvoted 5+ times globally — probably just a bad file
        statements.getGlobalBlacklist.all(globalThreshold)
            .forEach(r => ids.add(r.sound_id));

        return ids;
    },

    // Returns layer_query strings this user rejected on this scene.
    // Used to steer the LLM away from the same search angles.
    getRejectedLayerQueries(clientIp, sceneQuery) {
        return statements.getRejectedLayerQueries.all(clientIp, sceneQuery)
            .map(r => r.layer_query);
    },

    // Returns upvote annotation for a sound: { personal: bool, communityCount: number }
    // personal = this user has upvoted this sound before
    // communityCount = total upvotes across all users
    getSoundUpvoteInfo(clientIp, soundId) {
        const personal = statements.getPersonalUpvote.get(clientIp, soundId);
        const global = statements.getGlobalUpvoteCount.get(soundId);
        return {
            personal: personal.count > 0,
            communityCount: global.count,
        };
    },
};
