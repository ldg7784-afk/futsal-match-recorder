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

// Pinned Google Sheet (reading source of truth) & Apps Script Web App URL (writing webhook)
const DEFAULT_SLOGAN_SHEET_ID = '1IPYqcjEFOInQ1SV8BQDtk9lTliQx5Nm7qGh-yigBX9g';
const DEFAULT_SLOGAN_SHEET_GID = '0';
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

function parseCsvMatrix(csvText) {
  const cleanText = String(csvText || '').replace(/^\uFEFF/, '');
  const matrix = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    const next = cleanText[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') { field += '"'; i++; }
      else if (ch === '"') { inQuotes = false; }
      else { field += ch; }
    } else {
      if (ch === '"') { inQuotes = true; }
      else if (ch === ',') { row.push(field.trim()); field = ''; }
      else if (ch === '\r' && next === '\n') { row.push(field.trim()); matrix.push(row); row = []; field = ''; i++; }
      else if (ch === '\n' || ch === '\r') { row.push(field.trim()); matrix.push(row); row = []; field = ''; }
      else { field += ch; }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    matrix.push(row);
  }
  return matrix.filter(r => r.some(cell => cell !== ''));
}

// Fast direct CSV read from public Google Sheet (returns null if sheet is private)
async function fetchRowsFromPublicSheetCsv(sheetId, gid) {
  if (!sheetId) return null;
  try {
    const url = gid !== '' && gid !== undefined
      ? `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid}&_=${Date.now()}`
      : `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&_=${Date.now()}`;

    let res = await requestHttps(url, {
      method: 'GET',
      headers: { 'Accept': 'text/csv,text/plain,*/*' }
    }, null, 4500);

    let hops = 0;
    while (res.status >= 300 && res.status < 400 && res.headers.location && hops < 5) {
      const nextUrl = res.headers.location.startsWith('http')
        ? res.headers.location
        : new URL(res.headers.location, url).toString();
      res = await requestHttps(nextUrl, { method: 'GET' }, null, 4500);
      hops++;
    }

    const ct = String(res.headers['content-type'] || '');
    if (res.status !== 200 || ct.includes('text/html') || String(res.body || '').includes('<!DOCTYPE html>') || String(res.body || '').includes('ServiceLogin')) {
      return null;
    }

    const nonEmpty = parseCsvMatrix(res.body);
    if (nonEmpty.length === 0) return [];

    const HEADER_SKIP = new Set(['학번', '이름', '성명', '학교폭력예방문구', '학교폭력 예방 문구', '예방문구', '문구']);
    let headerIdx = -1;
    for (let i = 0; i < Math.min(nonEmpty.length, 10); i++) {
      const joined = nonEmpty[i].join('');
      if (joined.includes('학번') && (joined.includes('이름') || joined.includes('문구'))) {
        headerIdx = i;
        break;
      }
    }

    let sidCol = 0, nameCol = 1, textCol = 2;
    if (headerIdx >= 0) {
      const hdrs = nonEmpty[headerIdx].map(h => String(h || '').replace(/\s+/g, ''));
      const sIdx = hdrs.findIndex(h => h === '학번' || (h.length <= 16 && h.includes('학번')));
      const nIdx = hdrs.findIndex(h => h === '이름' || h === '성명' || (h.length <= 16 && h.includes('이름')));
      const tIdx = hdrs.findIndex(h => h.length <= 20 && (h.includes('예방문구') || h.includes('문구') || h.includes('한마디') || h.includes('슬로건')));
      if (sIdx >= 0) sidCol = sIdx;
      if (nIdx >= 0) nameCol = nIdx;
      if (tIdx >= 0) textCol = tIdx;
    }

    const startRow = headerIdx >= 0 ? headerIdx + 1 : 0;
    const items = [];
    for (let r = startRow; r < nonEmpty.length; r++) {
      const row = nonEmpty[r];
      const studentId = String(row[sidCol] || '').trim();
      const name = String(row[nameCol] || '').trim();
      const text = String(row[textCol] || '').trim();
      if (!text) continue;
      if (HEADER_SKIP.has(studentId) || HEADER_SKIP.has(name) || HEADER_SKIP.has(text)) continue;
      items.push({ studentId, name, text });
    }
    return items;
  } catch (_) {
    return null;
  }
}

// GET live rows from Google Apps Script Web App (supports bidirectional sheet deletion sync even if sheet is private)
async function fetchRowsFromGoogleSheetWebhook(webhookUrl) {
  if (!webhookUrl) return null;
  try {
    let res = await requestHttps(`${webhookUrl}?t=${Date.now()}`, { method: 'GET' }, null, 4500);
    let hops = 0;
    while (res.status >= 300 && res.status < 400 && res.headers.location && hops < 4) {
      res = await requestHttps(res.headers.location, { method: 'GET' }, null, 4500);
      hops++;
    }
    if (res.status < 200 || res.status >= 300) return null;
    const json = JSON.parse(res.body);
    if (json && json.ok && Array.isArray(json.items)) {
      return json.items;
    }
    return null;
  } catch (_) {
    return null;
  }
}

function escapeCsvCell(val) {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const webhookUrl = (process.env.SLOGAN_SHEET_WEBHOOK_URL || DEFAULT_SHEET_WEBHOOK_URL || '').trim();

  if (req.method === 'GET') {
    const [store, csvItems, webhookItems] = await Promise.all([
      readStore(token),
      fetchRowsFromPublicSheetCsv(DEFAULT_SLOGAN_SHEET_ID, DEFAULT_SLOGAN_SHEET_GID),
      fetchRowsFromGoogleSheetWebhook(webhookUrl)
    ]);
    const blobItems = Array.isArray(store.items) ? store.items : [];
    const nowMs = Date.now();

    const sheetItems = Array.isArray(csvItems) ? csvItems : (Array.isArray(webhookItems) ? webhookItems : null);
    let items = blobItems;
    let source = 'blob';

    // 구글시트(공개 CSV 또는 Apps Script doGet)를 읽을 수 있으면 시트를 단일 원본으로 사용 (시트 삭제 -> 전광판 즉시 삭제)
    if (Array.isArray(sheetItems)) {
      source = Array.isArray(csvItems) ? 'google_sheet_csv' : 'google_sheet_webhook';
      const seen = new Set();
      const merged = [];
      const add = (it) => {
        const s = String(it.studentId || '').trim();
        const n = String(it.name || '').trim();
        const t = String(it.text || '').trim();
        if (!t) return;
        const k = `${s}|${n}|${t}`;
        if (seen.has(k)) return;
        seen.add(k);
        merged.push({ studentId: s, name: n, text: t, createdAt: it.createdAt || '', ts: it.ts || 0 });
      };
      sheetItems.forEach(add);
      // 방금 제출되어 시트 반영 중인 항목(15초 이내)만 임시 보존
      blobItems.forEach(it => {
        if (it.ts && (nowMs - it.ts < 15000)) add(it);
      });
      items = merged;
    }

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
      source,
      sheetPublic: Array.isArray(csvItems),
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

  if (req.method === 'DELETE') {
    const id = String((req.query && req.query.id) || '').trim();
    const clearAll = req.query && (req.query.clear === '1' || req.query.clear === 'true');
    const store = await readStore(token);
    const items = Array.isArray(store.items) ? store.items : [];
    const nextItems = clearAll ? [] : (id ? items.filter(it => it.id !== id) : items);
    const nowMs = Date.now();
    await writeStore({ items: nextItems, updatedAt: nowMs }, token);
    return res.status(200).json({ success: true, count: nextItems.length, cleared: clearAll || Boolean(id) });
  }

  return res.status(405).json({ success: false, error: 'Method not allowed' });
};
