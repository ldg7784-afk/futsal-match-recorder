// api/sheet.js
// Automatic Google Sheet CSV Fetcher & RFC-4180 Parser for Futsal Tournament Bracket
// Pinned Sheet: https://docs.google.com/spreadsheets/d/1c-_A-UnDxHvvDTFOLTwIyyV0trYpZ18j62o_BWRAue0/edit?gid=541552316#gid=541552316
const https = require('https');

const DEFAULT_SHEET_ID = '1c-_A-UnDxHvvDTFOLTwIyyV0trYpZ18j62o_BWRAue0';
const DEFAULT_GID = '541552316';

function fetchFollowRedirects(url, maxHops = 5, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const attempt = (targetUrl, hops) => {
      if (hops > maxHops) {
        return reject(new Error('TOO_MANY_REDIRECTS'));
      }
      const req = https.get(targetUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; CheongdamFutsalBot/1.0)',
          'Accept': 'text/csv,text/plain,*/*'
        }
      }, res => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const nextUrl = res.headers.location.startsWith('http')
            ? res.headers.location
            : new URL(res.headers.location, targetUrl).toString();
          return attempt(nextUrl, hops + 1);
        }
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            contentType: res.headers['content-type'] || '',
            body: Buffer.concat(chunks).toString('utf8')
          });
        });
      });
      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error('TIMEOUT'));
      });
      req.on('error', reject);
    };
    attempt(url, 0);
  });
}

// Proper RFC-4180 CSV parser (handles quoted commas, escaped quotes, and multiline headers/cells)
function parseRfc4180Csv(csvText) {
  const cleanText = String(csvText || '').replace(/^\uFEFF/, '');
  const matrix = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i++) {
    const ch = cleanText[i];
    const next = cleanText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field.trim());
        field = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(field.trim());
        matrix.push(row);
        row = [];
        field = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        row.push(field.trim());
        matrix.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    matrix.push(row);
  }

  // Filter completely empty rows
  const nonEmpty = matrix.filter(r => r.some(cell => cell !== ''));
  if (nonEmpty.length === 0) return { headers: [], rows: [], headerRowIndex: 0 };

  // Detect real header row (handles sheets with merged title/notice banner rows above headers)
  const KNOWN_HEADER_TOKENS = [
    '학번', '이름', '성명', '학교폭력예방문구', '예방문구', '문구',
    '팀 이름', '팀이름', '타임스탬프', '대표자'
  ];
  let headerRowIndex = 0;
  const scanLimit = Math.min(nonEmpty.length, 10);

  for (let i = 0; i < scanLimit; i++) {
    const cells = nonEmpty[i].map(c => String(c || '').replace(/\s+/g, '').trim()).filter(Boolean);
    if (cells.length < 2) continue;
    const matchCount = cells.filter(cell =>
      KNOWN_HEADER_TOKENS.some(tok => {
        const normTok = tok.replace(/\s+/g, '');
        return cell === normTok || (cell.length <= 16 && cell.includes(normTok));
      })
    ).length;
    if (matchCount >= 2) {
      headerRowIndex = i;
      break;
    }
  }

  // Fallback: if row 0 is a single-cell title banner and row 1 has multiple columns, use row 1 as headers
  if (headerRowIndex === 0 && nonEmpty.length >= 2) {
    const row0NonEmpty = nonEmpty[0].filter(c => String(c || '').trim() !== '').length;
    const row1NonEmpty = nonEmpty[1].filter(c => String(c || '').trim() !== '').length;
    if (row0NonEmpty === 1 && row1NonEmpty >= 2) {
      headerRowIndex = 1;
    }
  }

  const headers = nonEmpty[headerRowIndex].map((h, idx) => h || `COL_${idx}`);
  const rows = [];
  for (let i = headerRowIndex + 1; i < nonEmpty.length; i++) {
    const r = nonEmpty[i];
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = r[idx] !== undefined ? r[idx] : '';
    });
    rows.push(obj);
  }
  return { headers, rows, headerRowIndex };
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const customSheetId = (req.query && req.query.sheetId) ? String(req.query.sheetId).replace(/[^a-zA-Z0-9-_]/g, '') : '';
  const customGid = (req.query && req.query.gid !== undefined && req.query.gid !== '') ? String(req.query.gid).replace(/[^0-9]/g, '') : '';

  const sheetId = customSheetId || DEFAULT_SHEET_ID;
  const gid = customSheetId ? customGid : (customGid || DEFAULT_GID);
  const cacheBust = Date.now();
  const csvUrl = gid
    ? `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid}&_=${cacheBust}`
    : `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&_=${cacheBust}`;

  try {
    const result = await fetchFollowRedirects(csvUrl);

    const isLoginOrHtml =
      result.status === 401 ||
      result.status === 403 ||
      result.contentType.includes('text/html') ||
      result.body.includes('<!DOCTYPE html>') ||
      result.body.includes('show-login-page');

    if (isLoginOrHtml) {
      return res.status(200).json({
        success: false,
        sheetPublic: false,
        error: 'SHEET_PRIVATE',
        message: '구글시트가 비공개 상태입니다. 시트 우측 상단 [공유] → [링크가 있는 모든 사용자 (뷰어)]로 변경하면 자동으로 신청 팀을 가져옵니다.'
      });
    }

    if (result.status !== 200) {
      return res.status(200).json({
        success: false,
        sheetPublic: false,
        error: `HTTP_${result.status}`,
        message: `구글시트 응답 오류 (HTTP ${result.status})`
      });
    }

    const { headers, rows, headerRowIndex } = parseRfc4180Csv(result.body);
    return res.status(200).json({
      success: true,
      sheetPublic: true,
      headerRowIndex,
      headers,
      rows,
      fetchedAt: new Date().toISOString()
    });
  } catch (err) {
    return res.status(200).json({
      success: false,
      sheetPublic: false,
      error: err.message || 'FETCH_FAILED',
      message: '구글시트 연결 중 일시적인 오류가 발생했습니다. 잠시 후 자동으로 다시 시도합니다.'
    });
  }
};
