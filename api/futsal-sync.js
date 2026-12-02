// api/futsal-sync.js
// Real-time Cross-Device Cloud Sync for Futsal Tournament (Match Operator <-> Possession Analyst <-> Scoreboard)
// Powered by Vercel Blob (independent match/possession blobs) + ntfy.sh instant SSE broadcast
const https = require('https');

const BLOB_API_BASE = 'https://blob.vercel-storage.com';
const NTFY_TOPIC = 'cdhs_futsal_live_sync_2026';

const BLOB_PATHS = {
  match: 'futsal_match_sync.json',
  possession: 'futsal_possession_sync.json',
  tournament: 'futsal_tournament_sync.json'
};

// Warm-instance cache of discovered blob URLs (fixed pathnames never change URL)
const cachedBlobUrls = {
  match: null,
  possession: null,
  tournament: null
};

// Local fallback cache when BLOB_READ_WRITE_TOKEN is absent (e.g. local dev)
const memoryFallback = {
  match: null,
  possession: null,
  tournament: null
};

function requestHttps(url, options = {}, postData = null, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname,
      path: u.pathname + u.search,
      method: options.method || 'GET',
      headers: options.headers || {}
    }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body, headers: res.headers }));
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('Request timeout'));
    });
    req.on('error', reject);
    if (postData) req.write(postData);
    req.end();
  });
}

async function readBlobByKey(key, token) {
  const pathname = BLOB_PATHS[key];
  if (!token) {
    return memoryFallback[key];
  }

  // 1) Fast path: direct fetch from cached blob URL with cache-busting
  if (cachedBlobUrls[key]) {
    try {
      const res = await requestHttps(`${cachedBlobUrls[key]}?t=${Date.now()}`, {
        method: 'GET',
        headers: { 'Cache-Control': 'no-cache' }
      }, null, 3000);
      if (res.status === 200) {
        const parsed = JSON.parse(res.body);
        memoryFallback[key] = parsed;
        return parsed;
      }
      if (res.status === 404) {
        cachedBlobUrls[key] = null;
      }
    } catch (_) {
      // Fall through to list discovery
    }
  }

  // 2) Discover blob URL via Vercel Blob list API
  try {
    const listRes = await requestHttps(`${BLOB_API_BASE}?limit=10&prefix=${encodeURIComponent(pathname)}`, {
      method: 'GET',
      headers: { 'Authorization': `Bearer ${token}` }
    }, null, 3500);

    if (listRes.status === 200) {
      const listJson = JSON.parse(listRes.body);
      const item = (listJson.blobs || []).find(b => b.pathname === pathname) || (listJson.blobs || [])[0];
      if (item && item.url) {
        cachedBlobUrls[key] = item.url;
        const contentRes = await requestHttps(`${item.url}?t=${Date.now()}`, {
          method: 'GET',
          headers: { 'Cache-Control': 'no-cache' }
        }, null, 3000);
        if (contentRes.status === 200) {
          const parsed = JSON.parse(contentRes.body);
          memoryFallback[key] = parsed;
          return parsed;
        }
      }
    }
  } catch (err) {
    console.warn(`Blob read warning (${key}):`, err.message);
  }

  return memoryFallback[key];
}

async function writeBlobByKey(key, data, token) {
  const pathname = BLOB_PATHS[key];
  memoryFallback[key] = data;

  if (!token) return;

  try {
    const payloadStr = JSON.stringify(data);
    const putRes = await requestHttps(`${BLOB_API_BASE}/${pathname}`, {
      method: 'PUT',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payloadStr, 'utf8'),
        'x-api-version': '7',
        'x-add-random-suffix': '0',
        'x-cache-control-max-age': '0'
      }
    }, payloadStr, 4000);

    if (putRes.status === 200) {
      const putJson = JSON.parse(putRes.body);
      if (putJson && putJson.url) {
        cachedBlobUrls[key] = putJson.url;
      }
    }
  } catch (err) {
    console.warn(`Blob write warning (${key}):`, err.message);
  }
}

async function broadcastRealtime(type, data, clientId, rev) {
  try {
    let envelope = JSON.stringify({
      event: 'futsal_update',
      type,
      clientId: clientId || null,
      rev,
      data
    });

    // ntfy message limit safety (~4KB): fall back to fetch signal if payload is huge
    if (Buffer.byteLength(envelope, 'utf8') > 3600) {
      envelope = JSON.stringify({
        event: 'futsal_update',
        type,
        clientId: clientId || null,
        rev,
        fetch: true
      });
    }

    await requestHttps(`https://ntfy.sh/${NTFY_TOPIC}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': Buffer.byteLength(envelope, 'utf8')
      }
    }, envelope, 1800);
  } catch (_) {
    // Non-fatal: polling fallback will still sync clients
  }
}

// Project live match timer using server-anchored time so devices never suffer clock skew
function projectLiveMatch(match, nowMs) {
  if (!match) return null;
  const copy = { ...match };
  if (copy.timer) {
    copy.timer = { ...copy.timer };
    if (copy.timer.isRunning && typeof copy.timer._anchorServerTime === 'number' && typeof copy.timer._anchorRemaining === 'number') {
      const elapsedSec = Math.max(0, Math.floor((nowMs - copy.timer._anchorServerTime) / 1000));
      copy.timer.remainingSeconds = Math.max(0, copy.timer._anchorRemaining - elapsedSec);
    }
  }
  return copy;
}

// Project live possession ms using server-anchored time while analyst is holding a button
function projectLivePossession(poss, nowMs) {
  if (!poss) return null;
  const copy = { ...poss };
  if (copy.activeTeam && typeof copy._anchorServerTime === 'number') {
    const elapsedMs = Math.min(60000, Math.max(0, nowMs - copy._anchorServerTime));
    if (copy.activeTeam === '1' && typeof copy._anchorTeam1Ms === 'number') {
      copy.team1Ms = copy._anchorTeam1Ms + elapsedMs;
    } else if (copy.activeTeam === '2' && typeof copy._anchorTeam2Ms === 'number') {
      copy.team2Ms = copy._anchorTeam2Ms + elapsedMs;
    }
  }
  return copy;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const token = process.env.BLOB_READ_WRITE_TOKEN;

  // GET: Fetch latest match + possession + tournament state
  if (req.method === 'GET') {
    const nowMs = Date.now();
    const [rawMatch, rawPoss, rawTournament] = await Promise.all([
      readBlobByKey('match', token),
      readBlobByKey('possession', token),
      readBlobByKey('tournament', token)
    ]);

    return res.status(200).json({
      success: true,
      serverNow: nowMs,
      match: projectLiveMatch(rawMatch, nowMs),
      possession: projectLivePossession(rawPoss, nowMs),
      tournament: rawTournament || null
    });
  }

  // POST: Update either 'match' or 'possession' independently
  if (req.method === 'POST') {
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch (_) { body = null; }
    }

    if (!body || !body.type || !BLOB_PATHS[body.type] || !body.data || typeof body.data !== 'object') {
      return res.status(400).json({ error: 'Invalid payload: expected { type: "match"|"possession", data: {...} }' });
    }

    const type = body.type;
    const nowMs = Date.now();
    const payload = { ...body.data, serverUpdatedAt: nowMs };

    if (type === 'match' && payload.timer) {
      payload.timer = { ...payload.timer };
      if (payload.timer.isRunning) {
        payload.timer._anchorRemaining = typeof payload.timer.remainingSeconds === 'number'
          ? payload.timer.remainingSeconds
          : 900;
        payload.timer._anchorServerTime = nowMs;
      } else {
        delete payload.timer._anchorRemaining;
        delete payload.timer._anchorServerTime;
      }
    }

    if (type === 'possession') {
      if (payload.activeTeam === '1' || payload.activeTeam === '2') {
        payload._anchorTeam1Ms = payload.team1Ms || 0;
        payload._anchorTeam2Ms = payload.team2Ms || 0;
        payload._anchorServerTime = nowMs;
      } else {
        delete payload._anchorTeam1Ms;
        delete payload._anchorTeam2Ms;
        delete payload._anchorServerTime;
      }
    }

    // Write durably to Vercel Blob & broadcast real-time SSE simultaneously
    await Promise.all([
      writeBlobByKey(type, payload, token),
      broadcastRealtime(type, payload, body.clientId, nowMs)
    ]);

    return res.status(200).json({
      success: true,
      type,
      rev: nowMs,
      serverNow: nowMs
    });
  }

  return res.status(405).json({ error: 'Method not allowed' });
};
