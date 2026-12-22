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

// Default pinned confirmed 8-team bracket fallback so cold starts never wipe out the locked tournament
function buildDefaultLockedTournament() {
  const mkPlayers = (list) => list.map((raw, i) => {
    const m = String(raw).match(/^(\d{4,6})\s+(.+)$/);
    return { slotNumber: i + 1, number: i + 1, name: raw, studentNum: m ? m[1] : '-' };
  });
  const teams = [
    { teamId: 'M_TEAM_1', teamName: '이건 아니지~', seedNumber: 1, division: '남자부', gender: '남', rosterPlayers: mkPlayers(['10728 차예준', '10709 류준우', '10715 백승준', '10730 허재인', '10729 최준하', '10710 문지현']) },
    { teamId: 'M_TEAM_2', teamName: '학교폭력멈춰', seedNumber: 2, division: '남자부', gender: '남', rosterPlayers: mkPlayers(['10225 장현동', '10220 유시훈', '10211 남승윤', '10202 강승현', '10219 안성재', '10214 박서윤', '10211 민현기']) },
    { teamId: 'M_TEAM_3', teamName: '돈(豚)터치미FC', seedNumber: 3, division: '남자부', gender: '남', rosterPlayers: mkPlayers(['20106 오현민', '20101 고윤성', '20104 신정빈', '20209 이승민', '20110 임건', '20203 김준우', '20111 허원준']) },
    { teamId: 'M_TEAM_4', teamName: '학폭하지말라우', seedNumber: 4, division: '남자부', gender: '남', rosterPlayers: mkPlayers(['10820 이서준', '10810 박승원', '10914 오하성', '10306 김종하', '10426 조성우', '10901 고건', '10815 승현욱']) },
    { teamId: 'M_TEAM_5', teamName: '학교폭력예방 레인져스', seedNumber: 5, division: '남자부', gender: '남', rosterPlayers: mkPlayers(['이동규', '김용환', '지병욱', '이감찬', '이준건', '김건우', '김수환', '김대영']) },
    { teamId: 'M_TEAM_6', teamName: '학폭금지', seedNumber: 6, division: '남자부', gender: '남', rosterPlayers: mkPlayers(['10216 박주원', '10424 임진묵', '10717 신도윤', '10303 김라준', '10627 정현우', '10406 김상원', '10230 황승욱']) },
    { teamId: 'M_TEAM_7', teamName: '방관에 옐로카드 학폭에 레드카드', seedNumber: 7, division: '남자부', gender: '남', rosterPlayers: mkPlayers(['30313 임승환', '30307 서현호', '30309 윤시준', '30213 정현준', '30210 이은찬', '30211 이지후', '30206 송주원']) },
    { teamId: 'M_TEAM_8', teamName: '학폭나빠fc', seedNumber: 8, division: '남자부', gender: '남', rosterPlayers: mkPlayers(['10529 최효준', '10501 강동원', '10530 홍승찬', '10913 서형종', '10922 조현우', '10526 정우현', '10621 오지호']) }
  ];
  const tournamentId = 'TRN_2026_OFFICIAL_LOCKED_V2';
  const matches = [
    { matchId: 'M_M1', division: '남자부', tournamentId, roundNumber: 1, roundName: '남자부 8강', matchNumber: 1, matchLabel: '남자부 8강 제1경기', teamAId: 'M_TEAM_1', teamBId: 'M_TEAM_8', status: '진행', scoreA: 0, scoreB: 0, winnerTeamId: null, nextMatchId: 'M_M5', nextSlot: 'A' },
    { matchId: 'M_M2', division: '남자부', tournamentId, roundNumber: 1, roundName: '남자부 8강', matchNumber: 2, matchLabel: '남자부 8강 제2경기', teamAId: 'M_TEAM_2', teamBId: 'M_TEAM_7', status: '대기', scoreA: 0, scoreB: 0, winnerTeamId: null, nextMatchId: 'M_M5', nextSlot: 'B' },
    { matchId: 'M_M3', division: '남자부', tournamentId, roundNumber: 1, roundName: '남자부 8강', matchNumber: 3, matchLabel: '남자부 8강 제3경기', teamAId: 'M_TEAM_3', teamBId: 'M_TEAM_6', status: '대기', scoreA: 0, scoreB: 0, winnerTeamId: null, nextMatchId: 'M_M6', nextSlot: 'A' },
    { matchId: 'M_M4', division: '남자부', tournamentId, roundNumber: 1, roundName: '남자부 8강', matchNumber: 4, matchLabel: '남자부 8강 제4경기', teamAId: 'M_TEAM_4', teamBId: 'M_TEAM_5', status: '대기', scoreA: 0, scoreB: 0, winnerTeamId: null, nextMatchId: 'M_M6', nextSlot: 'B' },
    { matchId: 'M_M5', division: '남자부', tournamentId, roundNumber: 2, roundName: '남자부 4강', matchNumber: 5, matchLabel: '남자부 4강 제1경기', teamAId: null, teamBId: null, teamASourceLabel: '남자부 8강 1경기 승자', teamBSourceLabel: '남자부 8강 2경기 승자', status: '대기', scoreA: 0, scoreB: 0, winnerTeamId: null, nextMatchId: 'M_M7', nextSlot: 'A' },
    { matchId: 'M_M6', division: '남자부', tournamentId, roundNumber: 2, roundName: '남자부 4강', matchNumber: 6, matchLabel: '남자부 4강 제2경기', teamAId: null, teamBId: null, teamASourceLabel: '남자부 8강 3경기 승자', teamBSourceLabel: '남자부 8강 4경기 승자', status: '대기', scoreA: 0, scoreB: 0, winnerTeamId: null, nextMatchId: 'M_M7', nextSlot: 'B' },
    { matchId: 'M_M7', division: '남자부', tournamentId, roundNumber: 3, roundName: '남자부 결승', matchNumber: 7, matchLabel: '남자부 대망의 결승전', teamAId: null, teamBId: null, teamASourceLabel: '남자부 4강 1경기 승자', teamBSourceLabel: '남자부 4강 2경기 승자', status: '대기', scoreA: 0, scoreB: 0, winnerTeamId: null, nextMatchId: null, nextSlot: null }
  ];
  return {
    tournament: { tournamentId, name: '2026 청담고 학교폭력예방 풋살대회 (남자부 8강)', createdAt: '2026-12-15T02:00:00.000Z' },
    seed: 'OFFICIAL-2026-CONFIRMED-V2',
    isBracketLocked: true,
    bracketLockedAt: '2026-12-15T02:00:00.000Z',
    teams,
    maleTeams: teams,
    femaleTeams: [],
    matches,
    lastConfirmedSummary: null
  };
}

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

  if (!token) return { ok: false, mode: 'memory', status: 0 };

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
        'x-allow-overwrite': '1',
        'x-cache-control-max-age': '0'
      }
    }, payloadStr, 4500);

    if (putRes.status === 200) {
      const putJson = JSON.parse(putRes.body);
      if (putJson && putJson.url) {
        cachedBlobUrls[key] = putJson.url;
      }
      return { ok: true, mode: 'blob', status: 200 };
    }
    console.warn(`Blob write non-200 (${key}): status=${putRes.status} body=${String(putRes.body || '').slice(0, 200)}`);
    return { ok: false, mode: 'blob', status: putRes.status };
  } catch (err) {
    console.warn(`Blob write warning (${key}):`, err.message);
    return { ok: false, mode: 'blob', status: -1 };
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
    if (Buffer.byteLength(envelope, 'utf8') > 3950) {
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

    const rawSeedVal = rawTournament && (typeof rawTournament.seed === 'string' ? rawTournament.seed : (rawTournament.seed && rawTournament.seed.seedValue));
    const isValidStoredTournament = Boolean(
      rawTournament &&
      rawTournament.isBracketLocked &&
      rawSeedVal === 'OFFICIAL-2026-CONFIRMED-V2' &&
      Array.isArray(rawTournament.matches) &&
      rawTournament.matches.length > 0
    );

    const effectiveTournament = isValidStoredTournament
      ? rawTournament
      : { ...buildDefaultLockedTournament(), isDefaultFallback: true };

    return res.status(200).json({
      success: true,
      storageMode: token ? 'blob' : 'memory',
      serverNow: nowMs,
      match: projectLiveMatch(rawMatch, nowMs),
      possession: projectLivePossession(rawPoss, nowMs),
      tournament: effectiveTournament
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

    // Multi-tablet conflict-free merge for 'match':
    // - Always keep newest jersey numbers (jerseyMap + per-player numberUpdatedAt)
    // - When editing the same match without explicit reset, keep newer per-player stats
    if (type === 'match') {
      const forceReset = Boolean(payload._forceReset);
      delete payload._forceReset;
      const existing = await readBlobByKey('match', token);

      // 1) Merge persistent jerseyMap across all tablets (newest timestamp always wins)
      const mergedJerseyMap = { ...((existing && existing.jerseyMap) || {}) };
      const incomingJerseyMap = (payload && payload.jerseyMap) || {};
      Object.keys(incomingJerseyMap).forEach(k => {
        const inc = incomingJerseyMap[k];
        const prev = mergedJerseyMap[k];
        if (!inc || typeof inc.number !== 'number') return;
        if (!prev || (inc.updatedAt || 0) >= (prev.updatedAt || 0)) {
          mergedJerseyMap[k] = { number: inc.number, updatedAt: inc.updatedAt || nowMs };
        }
      });
      payload.jerseyMap = mergedJerseyMap;

      // 2) Merge per-player jersey numbers & stats if same match and not a full reset
      if (existing && !forceReset && existing.activeMatchId === payload.activeMatchId && Array.isArray(existing.players) && Array.isArray(payload.players)) {
        const findExistingPlayer = (p) =>
          existing.players.find(ep => ep.id === p.id) ||
          existing.players.find(ep => ep.team === p.team && ep.name === p.name);

        payload.players = payload.players.map(p => {
          const ep = findExistingPlayer(p);
          const merged = { ...p };
          const teamName = p.team === '1' ? payload.team1Name : payload.team2Name;
          const jKey = `${String(teamName || '').trim()}::${String(p.name || '').trim()}`;
          const jRec = mergedJerseyMap[jKey];

          // Preserve newest jersey number across tablets
          if (ep && (ep.numberUpdatedAt || 0) > (merged.numberUpdatedAt || 0)) {
            merged.number = ep.number;
            merged.numberUpdatedAt = ep.numberUpdatedAt;
          }
          if (jRec && (jRec.updatedAt || 0) >= (merged.numberUpdatedAt || 0)) {
            merged.number = jRec.number;
            merged.numberUpdatedAt = jRec.updatedAt;
          }

          // Preserve newer per-player stat edits when two tablets edit different players concurrently
          if (ep && (ep.statUpdatedAt || 0) > (merged.statUpdatedAt || 0)) {
            merged.goals = ep.goals;
            merged.assists = ep.assists;
            merged.fouls = ep.fouls;
            merged.redCards = ep.redCards;
            merged.isBanned = ep.isBanned;
            merged.statUpdatedAt = ep.statUpdatedAt;
          }
          return merged;
        });
      } else if (Array.isArray(payload.players)) {
        // Even on match switch or fresh load, re-apply known jersey numbers from jerseyMap
        payload.players = payload.players.map(p => {
          const teamName = p.team === '1' ? payload.team1Name : payload.team2Name;
          const jKey = `${String(teamName || '').trim()}::${String(p.name || '').trim()}`;
          const jRec = mergedJerseyMap[jKey];
          if (jRec && (jRec.updatedAt || 0) >= (p.numberUpdatedAt || 0)) {
            return { ...p, number: jRec.number, numberUpdatedAt: jRec.updatedAt };
          }
          return p;
        });
      }
    }

    // For tournament updates: protect against stale tabs unconfirming matches,
    // while allowing explicit unlocks (_unconfirmMatchIds) and re-confirmed score edits
    if (type === 'tournament' && Array.isArray(payload.matches)) {
      delete payload.isDefaultFallback;
      const unconfirmIds = new Set(Array.isArray(payload._unconfirmMatchIds) ? payload._unconfirmMatchIds : []);
      delete payload._unconfirmMatchIds;

      const existing = await readBlobByKey('tournament', token);
      const existingSeed = existing && (typeof existing.seed === 'string' ? existing.seed : (existing.seed && existing.seed.seedValue));
      const payloadSeed = typeof payload.seed === 'string' ? payload.seed : (payload.seed && payload.seed.seedValue);
      if (existing && existingSeed === payloadSeed && Array.isArray(existing.matches)) {
        const existingMap = new Map(existing.matches.map(m => [m.matchId, m]));
        payload.matches = payload.matches.map(m => {
          const prev = existingMap.get(m.matchId);
          if (prev && prev.status === '확정' && m.status !== '확정') {
            // Only allow unconfirming when explicitly requested by unlock action
            if (unconfirmIds.has(m.matchId)) {
              return m;
            }
            return prev;
          }
          if (prev && prev.status === '확정' && m.status === '확정') {
            // Keep whichever confirmation is newer (prevents stale tab overwriting a fresh edit)
            const prevTime = prev.confirmedAt ? Date.parse(prev.confirmedAt) : 0;
            const nextTime = m.confirmedAt ? Date.parse(m.confirmedAt) : Date.now();
            if (prevTime > nextTime) {
              return prev;
            }
          }
          return m;
        });
        // Re-apply next-round advancements for any confirmed matches
        payload.matches.forEach(m => {
          if (m.status === '확정' && m.winnerTeamId && m.nextMatchId && m.nextSlot) {
            const nextM = payload.matches.find(x => x.matchId === m.nextMatchId);
            if (nextM) {
              if (m.nextSlot === 'A') nextM.teamAId = m.winnerTeamId;
              else nextM.teamBId = m.winnerTeamId;
            }
          }
        });
      }
    }

    // Write durably to Vercel Blob & broadcast real-time SSE simultaneously
    const [blobResult] = await Promise.all([
      writeBlobByKey(type, payload, token),
      broadcastRealtime(type, payload, body.clientId, nowMs)
    ]);

    return res.status(200).json({
      success: true,
      type,
      rev: nowMs,
      serverNow: nowMs,
      storage: blobResult,
      data: payload
    });
  }

  return res.status(405).json({ error: 'Method not allowed' });
};
