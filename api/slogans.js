// api/slogans.js
// Student School Violence Prevention Slogan Submission API
// - Saves durably to Vercel Blob (futsal_slogans_sync.json)
// - Broadcasts instantly via ntfy.sh SSE so scoreboard.html animates within <1s
// - Auto-appends to Google Sheet (1nk9m37omtYcjyPSEvZTbBmx42s6M2vAdys4P0ZaNcTM) via Apps Script webhook when configured
const https = require('https');

const BLOB_API_BASE = 'https://blob.vercel-storage.com';
const NTFY_TOPIC = 'cdhs_futsal_live_sync_2026';
const SLOGAN_BLOB_PATH = 'futsal_slogans_sync.json';
const MAX_STORED_ITEMS = 500;

// Optional pinned Apps Script Web App URL (or set SLOGAN_SHEET_WEBHOOK_URL in Vercel Environment Variables)
const DEFAULT_SHEET_WEBHOOK_URL = 'https://script.google.com/macros/s/AKfycbz4xsSbYEIwZQVItM9E4cTvmIV1RlAmXC4QRlzLlXLGKazNajLo6QpiZn0Zyi9GKbYYaw/exec';

let cachedBlobUrl = null;
let memoryStore = { items: [], updatedAt: 0 };

function requestHttps(url, options = {}, postData = null, timeoutMs = 4500) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname,
      path: u.pathname + u.search,
      method: options.method || 'GET',
      headers: options.headers || {}
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Request timeout')));
    req.on('error', reject);
    if (postData) req.write(postData);
    req.end();
  });
}

async function readStore(token) {
  if (!token) return memoryStore;

  if (cachedBlobUrl) {
    try {
      const res = await requestHttps(`${cachedBlobUrl}?t=${Date.now()}`, {
        method: 'GET',
        headers: { 'Cache-Control': 'no-cache' }
      }, null, 3000);
      if (res.status === 200) {
        const parsed = JSON.parse(res.body);
        if (parsed && Array.isArray(parsed.items)) {
          memoryStore = parsed;
          return parsed;
        }
      }
      if (res.status === 404) cachedBlobUrl = null;
    } catch (_) {}
  }

  try {
    const listRes = await requestHttps(`${BLOB_API_BASE}?limit=10&prefix=${encodeURIComponent(SLOGAN_BLOB_PATH)}`, {
      method: 'GET',
      headers: { 'Authorization': `Bearer ${token}` }
    }, null, 3500);

    if (listRes.status === 200) {
      const listJson = JSON.parse(listRes.body);
      const item = (listJson.blobs || []).find(b => b.pathname === SLOGAN_BLOB_PATH) || (listJson.blobs || [])[0];
      if (item && item.url) {
        cachedBlobUrl = item.url;
        const contentRes = await requestHttps(`${item.url}?t=${Date.now()}`, {
          method: 'GET',
          headers: { 'Cache-Control': 'no-cache' }
        }, null, 3000);
        if (contentRes.status === 200) {
          const parsed = JSON.parse(contentRes.body);
          if (parsed && Array.isArray(parsed.items)) {
            memoryStore = parsed;
            return parsed;
          }
        }
      }
    }
  } catch (err) {
    console.warn('Slogan blob read warning:', err.message);
  }

  return memoryStore;
}

async function writeStore(store, token) {
  memoryStore = store;
  if (!token) return;

  try {
    const payloadStr = JSON.stringify(store);
    const putRes = await requestHttps(`${BLOB_API_BASE}/${SLOGAN_BLOB_PATH}`, {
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
        cachedBlobUrl = putJson.url;
      }
    }
  } catch (err) {
    console.warn('Slogan blob write warning:', err.message);
  }
}

async function broadcastNewSlogan(item, rev) {
  try {
    const envelope = JSON.stringify({
      event: 'futsal_update',
      type: 'slogan',
      rev,
      data: item
    });
    await requestHttps(`https://ntfy.sh/${NTFY_TOPIC}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': Buffer.byteLength(envelope, 'utf8')
      }
    }, envelope, 1800);
  } catch (_) {}
}

// POST JSON to Google Apps Script Web App (handles Google's 302 redirects cleanly)
async function appendToGoogleSheet(webhookUrl, item) {
  if (!webhookUrl) return { synced: false, reason: 'NO_WEBHOOK' };
  try {
    const payloadStr = JSON.stringify({
      studentId: item.studentId,
      name: item.name,
      text: item.text,
      createdAt: item.createdAt
    });
    let res = await requestHttps(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payloadStr, 'utf8')
      }
    }, payloadStr, 8000);

    let hops = 0;
    while (res.status >= 300 && res.status < 400 && res.headers.location && hops < 4) {
      res = await requestHttps(res.headers.location, { method: 'GET' }, null, 6000);
      hops++;
    }
    const ok = res.status >= 200 && res.status < 300 && !String(res.body || '').includes('ServiceLogin');
    return { synced: ok, status: res.status };
  } catch (err) {
    console.warn('Google Sheet webhook warning:', err.message);
    return { synced: false, reason: err.message };
  }
}

function escapeCsvCell(val) {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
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
  const webhookUrl = (process.env.SLOGAN_SHEET_WEBHOOK_URL || DEFAULT_SHEET_WEBHOOK_URL || '').trim();

  if (req.method === 'GET') {
    const store = await readStore(token);
    const items = Array.isArray(store.items) ? store.items : [];

    if (req.query && req.query.format === 'csv') {
      const header = ['학번', '이름', '학교폭력예방문구', '작성시각'].join(',');
      const lines = items.map(it =>
        [it.studentId, it.name, it.text, it.createdAt || ''].map(escapeCsvCell).join(',')
      );
      const csv = '\uFEFF' + [header, ...lines].join('\r\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="futsal_prevention_slogans.csv"');
      return res.status(200).send(csv);
    }

    return res.status(200).json({
      success: true,
      count: items.length,
      items,
      sheetWebhookConnected: Boolean(webhookUrl),
      updatedAt: store.updatedAt || 0
    });
  }

  if (req.method === 'POST') {
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch (_) { body = null; }
    }

    const studentId = String(body?.studentId || '').replace(/\s+/g, '').trim().slice(0, 15);
    const name = String(body?.name || '').replace(/\s+/g, ' ').trim().slice(0, 20);
    const text = String(body?.text || '').replace(/\s+/g, ' ').trim().slice(0, 80);

    if (!studentId) {
      return res.status(400).json({ success: false, error: '학번을 입력해 주세요.' });
    }
    if (!name) {
      return res.status(400).json({ success: false, error: '이름을 입력해 주세요.' });
    }
    if (!text) {
      return res.status(400).json({ success: false, error: '학교폭력 예방 한마디를 입력해 주세요.' });
    }

    const store = await readStore(token);
    const items = Array.isArray(store.items) ? [...store.items] : [];
    const nowMs = Date.now();

    // Prevent accidental rapid duplicate clicks (same student + slogan within 15s)
    const duplicate = items.find(
      it => it.studentId === studentId && it.name === name && it.text === text && (nowMs - (it.ts || 0)) < 15000
    );
    if (duplicate) {
      return res.status(200).json({
        success: true,
        duplicate: true,
        item: duplicate,
        total: items.length,
        syncedToSheet: Boolean(duplicate.syncedToSheet)
      });
    }

    const kstTime = new Date(nowMs + 9 * 60 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);
    const newItem = {
      id: `sl_${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
      studentId,
      name,
      text,
      ts: nowMs,
      createdAt: kstTime,
      syncedToSheet: false
    };

    // 먼저 전광판 SSE 즉시 발송 + 구글시트 저장을 병렬 수행
    const [, sheetResult] = await Promise.all([
      broadcastNewSlogan(newItem, nowMs),
      appendToGoogleSheet(webhookUrl, newItem)
    ]);

    newItem.syncedToSheet = Boolean(sheetResult && sheetResult.synced);

    const nextItems = [...items, newItem].slice(-MAX_STORED_ITEMS);
    const nextStore = { items: nextItems, updatedAt: nowMs };
    await writeStore(nextStore, token);

    return res.status(200).json({
      success: true,
      item: newItem,
      total: nextItems.length,
      syncedToSheet: newItem.syncedToSheet
    });
  }

  return res.status(405).json({ success: false, error: 'Method not allowed' });
};
