/**
 * 학교폭력예방 풋살대회 크로스 디바이스 실시간 클라우드 동기화 모듈 (futsal-sync.js)
 * - 노트북(운영원) ⇄ 태블릿(점유율 분석원) ⇄ 대형화면(학생 전광판) 어디서든 즉시 실시간 연동
 * - Vercel Serverless API (/api/futsal-sync) + SSE (ntfy.sh) + 자동 폴백 폴링
 * - 오른쪽 하단에 아주 작고 깔끔한 초록불("연동됨") 상태 표시기 자동 마운트
 */
(function () {
  'use strict';

  const ENDPOINT = '/api/futsal-sync';
  const NTFY_TOPIC = 'cdhs_futsal_live_sync_2026';
  const MATCH_STORAGE_KEY = 'futsal_shared_match_state';
  const POSSESSION_STORAGE_KEY = 'futsal_possession_data';
  const TOURNAMENT_STORAGE_KEY = 'futsal_tournament_v3_sheet_sync';

  const FutsalCloudSync = {
    clientId: 'fs_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now(),
    role: 'viewer',
    theme: 'light',
    onMatchUpdate: null,
    onPossessionUpdate: null,
    onTournamentUpdate: null,
    onSloganUpdate: null,

    sse: null,
    sseConnected: false,
    pollTimerId: null,
    isPulling: false,

    // Per-channel state tracking to prevent stale overrides
    lastAppliedRev: { match: 0, possession: 0, tournament: 0 },
    lastLocalWriteAt: { match: 0, possession: 0, tournament: 0 },
    inFlightPush: { match: 0, possession: 0, tournament: 0 },
    debounceTimers: { match: null, possession: null, tournament: null },
    lastThrottlePushAt: { match: 0, possession: 0, tournament: 0 },
    queuedPayload: { match: null, possession: null, tournament: null },

    badgeEl: null,
    dotEl: null,
    textEl: null,
    hasConnectedOnce: false,

    init(options = {}) {
      this.role = options.role || 'viewer';
      this.theme = options.theme || 'light';
      this.onMatchUpdate = typeof options.onMatchUpdate === 'function' ? options.onMatchUpdate : null;
      this.onPossessionUpdate = typeof options.onPossessionUpdate === 'function' ? options.onPossessionUpdate : null;
      this.onTournamentUpdate = typeof options.onTournamentUpdate === 'function' ? options.onTournamentUpdate : null;
      this.onSloganUpdate = typeof options.onSloganUpdate === 'function' ? options.onSloganUpdate : null;

      this.mountBadge();
      this.setBadgeState('connecting');

      // 1) Initial cloud pull
      this.pullAll(true);

      // 2) Instant SSE real-time stream
      this.connectSSE();

      // 3) Adaptive polling fallback (1.5s if SSE unavailable, 5s safety sync if SSE live)
      this.startPolling();

      // 4) Immediate sync when tab returns to foreground or comes back online
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
          this.pullAll(false);
        }
      });
      window.addEventListener('online', () => {
        this.connectSSE();
        this.pullAll(false);
      });
      window.addEventListener('offline', () => {
        this.setBadgeState('offline');
      });
    },

    // 오른쪽 하단에 아주 작고 심플한 초록불("연동됨") 배지 생성
    mountBadge() {
      if (this.badgeEl || !document.body) return;

      const styleId = 'futsal-cloud-sync-badge-style';
      if (!document.getElementById(styleId)) {
        const style = document.createElement('style');
        style.id = styleId;
        style.textContent = `
          .futsal-sync-pill {
            position: fixed;
            right: 12px;
            bottom: 10px;
            z-index: 99999;
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 3px 8px;
            border-radius: 999px;
            font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Malgun Gothic', sans-serif;
            font-size: 11px;
            font-weight: 600;
            line-height: 1.2;
            letter-spacing: -0.01em;
            pointer-events: none;
            user-select: none;
            backdrop-filter: blur(6px);
            -webkit-backdrop-filter: blur(6px);
            transition: opacity 0.2s ease, background-color 0.2s ease, border-color 0.2s ease;
          }
          .futsal-sync-pill.theme-light {
            background: rgba(255, 255, 255, 0.88);
            color: #166534;
            border: 1px solid rgba(34, 197, 94, 0.35);
            box-shadow: 0 1px 4px rgba(15, 23, 42, 0.08);
          }
          .futsal-sync-pill.theme-dark {
            background: rgba(15, 23, 42, 0.72);
            color: #dcfce7;
            border: 1px solid rgba(34, 197, 94, 0.38);
            box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
          }
          .futsal-sync-pill.state-connecting {
            color: #92400e;
            border-color: rgba(245, 158, 11, 0.4);
          }
          .futsal-sync-pill.theme-dark.state-connecting {
            color: #fef3c7;
          }
          .futsal-sync-pill.state-offline {
            color: #991b1b;
            border-color: rgba(239, 68, 68, 0.4);
          }
          .futsal-sync-pill.theme-dark.state-offline {
            color: #fecaca;
          }
          .futsal-sync-dot {
            width: 7px;
            height: 7px;
            border-radius: 50%;
            background: #22c55e;
            box-shadow: 0 0 6px rgba(34, 197, 94, 0.8);
            flex-shrink: 0;
          }
          .futsal-sync-pill.state-connecting .futsal-sync-dot {
            background: #f59e0b;
            box-shadow: 0 0 5px rgba(245, 158, 11, 0.75);
          }
          .futsal-sync-pill.state-offline .futsal-sync-dot {
            background: #ef4444;
            box-shadow: 0 0 5px rgba(239, 68, 68, 0.75);
          }
        `;
        document.head.appendChild(style);
      }

      const pill = document.createElement('div');
      pill.id = 'futsalCloudSyncBadge';
      pill.className = `futsal-sync-pill theme-${this.theme}`;
      pill.setAttribute('aria-live', 'polite');

      const dot = document.createElement('span');
      dot.className = 'futsal-sync-dot';

      const text = document.createElement('span');
      text.textContent = '연동됨';

      pill.appendChild(dot);
      pill.appendChild(text);
      document.body.appendChild(pill);

      this.badgeEl = pill;
      this.dotEl = dot;
      this.textEl = text;
    },

    setBadgeState(state) {
      if (!this.badgeEl || !this.textEl) return;
      this.badgeEl.classList.remove('state-connected', 'state-connecting', 'state-offline');
      if (state === 'connected') {
        this.hasConnectedOnce = true;
        this.badgeEl.classList.add('state-connected');
        this.textEl.textContent = '연동됨';
      } else if (state === 'connecting') {
        this.badgeEl.classList.add('state-connecting');
        this.textEl.textContent = '연결 중';
      } else if (state === 'offline') {
        this.badgeEl.classList.add('state-offline');
        this.textEl.textContent = '연결 끊김';
      }
    },

    // Check if local user is currently editing this channel so incoming polls don't cause rollback
    isLocallyProtected(type) {
      if (this.inFlightPush[type] > 0) return true;
      if (this.debounceTimers[type]) return true;
      if (Date.now() - this.lastLocalWriteAt[type] < 1600) return true;
      return false;
    },

    applyRemoteData(type, data, rev, force = false) {
      if (!data || typeof data !== 'object') return;
      const incomingRev = rev || data.serverUpdatedAt || 0;

      if (!force) {
        if (this.isLocallyProtected(type)) return;
        if (incomingRev && incomingRev < this.lastAppliedRev[type]) return;
      }

      if (incomingRev) {
        this.lastAppliedRev[type] = Math.max(this.lastAppliedRev[type], incomingRev);
      }

      if (type === 'match') {
        try {
          localStorage.setItem(MATCH_STORAGE_KEY, JSON.stringify(data));
        } catch (_) {}
        if (this.onMatchUpdate) {
          this.onMatchUpdate(data, force);
        }
      } else if (type === 'possession') {
        try {
          localStorage.setItem(POSSESSION_STORAGE_KEY, JSON.stringify(data));
        } catch (_) {}
        if (this.onPossessionUpdate) {
          this.onPossessionUpdate(data, force);
        }
      } else if (type === 'tournament') {
        // 서버가 빈 기본값(isDefaultFallback)을 내려줬는데 로컬에 확정된 경기 결과가 있다면
        // 절대 로컬을 0:0으로 덮어쓰지 않고, 오히려 로컬 확정 결과를 서버로 복구(재업로드)!
        if (data.isDefaultFallback) {
          try {
            const localRaw = localStorage.getItem(TOURNAMENT_STORAGE_KEY);
            if (localRaw) {
              const localParsed = JSON.parse(localRaw);
              const localHasConfirmed = Array.isArray(localParsed.matches) && localParsed.matches.some(m => m.status === '확정');
              if (localHasConfirmed) {
                this.push('tournament', localParsed, { immediate: true });
                return;
              }
            }
          } catch (_) {}
        }
        try {
          localStorage.setItem(TOURNAMENT_STORAGE_KEY, JSON.stringify(data));
        } catch (_) {}
        if (this.onTournamentUpdate) {
          this.onTournamentUpdate(data, force);
        }
      }
    },

    async pullAll(isInitial = false) {
      if (this.isPulling) return;
      this.isPulling = true;
      try {
        const res = await fetch(`${ENDPOINT}?t=${Date.now()}`, {
          method: 'GET',
          cache: 'no-store'
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (json && json.success) {
          if (json.tournament) {
            this.applyRemoteData('tournament', json.tournament, json.tournament.serverUpdatedAt, isInitial);
          }
          if (json.match) {
            this.applyRemoteData('match', json.match, json.match.serverUpdatedAt, isInitial);
          }
          if (json.possession) {
            this.applyRemoteData('possession', json.possession, json.possession.serverUpdatedAt, isInitial);
          }
          this.setBadgeState('connected');
        }
      } catch (_) {
        if (!this.sseConnected) {
          this.setBadgeState(this.hasConnectedOnce ? 'offline' : 'connecting');
        }
      } finally {
        this.isPulling = false;
      }
    },

    // Schedule or immediately send state update to cloud
    push(type, data, options = {}) {
      if (!data || (type !== 'match' && type !== 'possession' && type !== 'tournament')) return;

      this.lastLocalWriteAt[type] = Date.now();
      this.queuedPayload[type] = data;

      const immediate = options.immediate === true;
      const throttleMs = options.throttleMs || 0;
      const debounceMs = typeof options.debounceMs === 'number' ? options.debounceMs : 280;

      // Throttle mode (e.g. holding possession button continuously)
      if (throttleMs > 0) {
        const now = Date.now();
        if (now - this.lastThrottlePushAt[type] >= throttleMs) {
          this.lastThrottlePushAt[type] = now;
          if (this.debounceTimers[type]) {
            clearTimeout(this.debounceTimers[type]);
            this.debounceTimers[type] = null;
          }
          this._sendNow(type, data);
        }
        return;
      }

      if (this.debounceTimers[type]) {
        clearTimeout(this.debounceTimers[type]);
        this.debounceTimers[type] = null;
      }

      // Micro-coalesce 60ms on immediate taps so double-taps merge cleanly without race conditions
      const delay = immediate ? 60 : debounceMs;
      this.debounceTimers[type] = setTimeout(() => {
        this.debounceTimers[type] = null;
        const latest = this.queuedPayload[type];
        if (latest) {
          this._sendNow(type, latest);
        }
      }, delay);
    },

    // Awaitable immediate push (used before page reload on "새 경기 시작")
    async pushNow(type, data) {
      if (this.debounceTimers[type]) {
        clearTimeout(this.debounceTimers[type]);
        this.debounceTimers[type] = null;
      }
      this.lastLocalWriteAt[type] = Date.now();
      this.queuedPayload[type] = data;
      return this._sendNow(type, data);
    },

    async _sendNow(type, data) {
      this.inFlightPush[type]++;
      this.lastThrottlePushAt[type] = Date.now();
      try {
        const res = await fetch(ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type,
            clientId: this.clientId,
            data
          })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (json && json.rev) {
          this.lastAppliedRev[type] = Math.max(this.lastAppliedRev[type], json.rev);
        }
        this.setBadgeState('connected');
      } catch (_) {
        this.setBadgeState('offline');
      } finally {
        this.inFlightPush[type] = Math.max(0, this.inFlightPush[type] - 1);
      }
    },

    connectSSE() {
      if (typeof window === 'undefined' || !window.EventSource) return;
      try {
        if (this.sse) {
          this.sse.close();
          this.sse = null;
        }
        const es = new EventSource(`https://ntfy.sh/${NTFY_TOPIC}/sse`);
        this.sse = es;

        es.onopen = () => {
          this.sseConnected = true;
          this.setBadgeState('connected');
        };

        es.onmessage = (event) => {
          try {
            const outer = JSON.parse(event.data);
            if (outer.event !== 'message' || !outer.message) return;
            const msg = JSON.parse(outer.message);
            if (!msg || msg.event !== 'futsal_update') return;

            // Ignore our own broadcast echoes
            if (msg.clientId && msg.clientId === this.clientId) return;

            this.setBadgeState('connected');
            if (msg.data && msg.type === 'slogan') {
              if (this.onSloganUpdate) {
                this.onSloganUpdate(msg.data);
              }
            } else if (msg.data && (msg.type === 'match' || msg.type === 'possession' || msg.type === 'tournament')) {
              this.applyRemoteData(msg.type, msg.data, msg.rev, false);
            } else if (msg.fetch) {
              this.pullAll(false);
            }
          } catch (_) {}
        };

        es.onerror = () => {
          this.sseConnected = false;
        };
      } catch (_) {
        this.sseConnected = false;
      }
    },

    startPolling() {
      if (this.pollTimerId) clearInterval(this.pollTimerId);
      let tickCount = 0;
      // 전광판(scoreboard)은 골/점수 즉시 반영을 위해 SSE와 병행해 1초마다 초고속 동기화
      const intervalMs = this.role === 'scoreboard' ? 1000 : 1500;
      this.pollTimerId = setInterval(() => {
        if (document.hidden) return;
        tickCount++;
        if (this.role === 'scoreboard') {
          this.pullAll(false);
        } else if (!this.sseConnected || tickCount % 4 === 0) {
          this.pullAll(false);
        }
      }, intervalMs);
    }
  };

  window.FutsalCloudSync = FutsalCloudSync;
})();
