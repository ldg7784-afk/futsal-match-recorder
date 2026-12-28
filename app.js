/**
 * 학교폭력예방 풋살대회 경기 기록 운영 시스템 (app.js)
 * - 남자부 8강~결승(총 7경기) 대진표 기반 경기 선택 및 자동 팀·선수 명단 연동
 * - 경기 시간 규칙:
 *   · 8강·4강: 전반 7분 30초 / 휴식 1분 / 후반 7분 30초
 *   · 결승전:  전반 15분 / 휴식 2분 30초 / 후반 15분 (총 30분)
 * - 파울 5개 누적 시 자동 퇴장(레드카드 1개) 및 '출전 불가' 전환
 * - 노트북 ⇄ 태블릿 ⇄ 스마트 전광판 크로스 디바이스 클라우드 실시간 동기화
 */

(function () {
  'use strict';

  const STORAGE_KEY = 'futsal_shared_match_state';
  const POSSESSION_STORAGE_KEY = 'futsal_possession_data';
  const TOURNAMENT_STORAGE_KEY = 'futsal_tournament_v3_sheet_sync';
  const MATCH_ARCHIVE_KEY = 'futsal_match_archive_v1';
  const JERSEY_REGISTRY_KEY = 'futsal_jersey_registry_v1';

  // 선수별 등번호 영구 고정 레지스트리 (팀명::선수명 -> { number, updatedAt })
  // 시트 자동 갱신 / 경기 전환 / 태블릿 3대 동시 접속 시에도 한 번 부여한 등번호가 절대 1~5로 초기화되지 않도록 고정
  const JerseyRegistry = {
    load() {
      try {
        const raw = localStorage.getItem(JERSEY_REGISTRY_KEY);
        return raw ? JSON.parse(raw) : {};
      } catch (_) {
        return {};
      }
    },
    save(map) {
      try {
        localStorage.setItem(JERSEY_REGISTRY_KEY, JSON.stringify(map || {}));
      } catch (_) { }
    },
    makeKey(teamName, playerName) {
      return `${String(teamName || '').trim()}::${String(playerName || '').trim()}`;
    },
    set(teamName, playerName, num) {
      if (!playerName) return;
      const map = this.load();
      map[this.makeKey(teamName, playerName)] = { number: num, updatedAt: Date.now() };
      this.save(map);
      return map;
    },
    get(teamName, playerName) {
      const map = this.load();
      const rec = map[this.makeKey(teamName, playerName)];
      return rec && typeof rec.number === 'number' ? rec : null;
    },
    mergeFromCloud(remoteMap) {
      if (!remoteMap || typeof remoteMap !== 'object') return this.load();
      const local = this.load();
      let changed = false;
      Object.keys(remoteMap).forEach(k => {
        const r = remoteMap[k];
        const l = local[k];
        if (!r || typeof r.number !== 'number') return;
        if (!l || (r.updatedAt || 0) >= (l.updatedAt || 0)) {
          local[k] = { number: r.number, updatedAt: r.updatedAt || Date.now() };
          changed = true;
        }
      });
      if (changed) this.save(local);
      return local;
    }
  };

  // 남자부 토너먼트 7경기 정의 (8강 4경기 · 4강 2경기 · 결승 1경기)
  const TOURNAMENT_MATCH_SLOTS = [
    { matchId: 'M_M1', shortLabel: '8강 1경기', matchLabel: '남자부 8강 제1경기', roundName: '남자부 8강', isFinal: false, fallbackA: '8강 1경기 A팀', fallbackB: '8강 1경기 B팀' },
    { matchId: 'M_M2', shortLabel: '8강 2경기', matchLabel: '남자부 8강 제2경기', roundName: '남자부 8강', isFinal: false, fallbackA: '8강 2경기 A팀', fallbackB: '8강 2경기 B팀' },
    { matchId: 'M_M3', shortLabel: '8강 3경기', matchLabel: '남자부 8강 제3경기', roundName: '남자부 8강', isFinal: false, fallbackA: '8강 3경기 A팀', fallbackB: '8강 3경기 B팀' },
    { matchId: 'M_M4', shortLabel: '8강 4경기', matchLabel: '남자부 8강 제4경기', roundName: '남자부 8강', isFinal: false, fallbackA: '8강 4경기 A팀', fallbackB: '8강 4경기 B팀' },
    { matchId: 'M_M5', shortLabel: '4강 1경기', matchLabel: '남자부 4강 제1경기', roundName: '남자부 4강', isFinal: false, fallbackA: '8강 1경기 승자', fallbackB: '8강 2경기 승자' },
    { matchId: 'M_M6', shortLabel: '4강 2경기', matchLabel: '남자부 4강 제2경기', roundName: '남자부 4강', isFinal: false, fallbackA: '8강 3경기 승자', fallbackB: '8강 4경기 승자' },
    { matchId: 'M_M7', shortLabel: '결승전', matchLabel: '남자부 결승전', roundName: '남자부 결승', isFinal: true, fallbackA: '4강 1경기 승자', fallbackB: '4강 2경기 승자' }
  ];

  // 8강·4강 vs 결승전 전후반 및 하프타임 휴식 규정(초 단위)
  function getPeriodRules(isFinal) {
    if (isFinal) {
      return {
        first_half: 15 * 60,   // 15분 00초
        halftime: 150,         // 2분 30초
        second_half: 15 * 60   // 15분 00초
      };
    }
    return {
      first_half: 450,         // 7분 30초
      halftime: 60,            // 1분 00초
      second_half: 450         // 7분 30초
    };
  }

  function formatMMSS(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function getPeriodLabelKo(period) {
    if (period === 'halftime') return '하프타임 휴식';
    if (period === 'second_half') return '후반전';
    return '전반전';
  }

  // 기본 5 vs 5 라인업 생성기 (대진표에 선수 명단이 없을 때 사용)
  function createDefaultPlayers(team1Name, team2Name) {
    return [
      { id: 'p1', name: '선수 1', studentNum: '-', number: 1, team: '1', goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false, isBench: false },
      { id: 'p2', name: '선수 2', studentNum: '-', number: 2, team: '1', goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false, isBench: false },
      { id: 'p3', name: '선수 3', studentNum: '-', number: 3, team: '1', goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false, isBench: false },
      { id: 'p4', name: '선수 4', studentNum: '-', number: 4, team: '1', goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false, isBench: false },
      { id: 'p5', name: '선수 5', studentNum: '-', number: 5, team: '1', goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false, isBench: false },
      { id: 'p6', name: '선수 1', studentNum: '-', number: 1, team: '2', goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false, isBench: false },
      { id: 'p7', name: '선수 2', studentNum: '-', number: 2, team: '2', goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false, isBench: false },
      { id: 'p8', name: '선수 3', studentNum: '-', number: 3, team: '2', goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false, isBench: false },
      { id: 'p9', name: '선수 4', studentNum: '-', number: 4, team: '2', goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false, isBench: false },
      { id: 'p10', name: '선수 5', studentNum: '-', number: 5, team: '2', goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false, isBench: false }
    ];
  }

  function buildPlayersFromTournamentTeams(teamA, teamB) {
    const buildForSide = (teamObj, side) => {
      const roster = teamObj && Array.isArray(teamObj.rosterPlayers) && teamObj.rosterPlayers.length > 0
        ? teamObj.rosterPlayers
        : (teamObj && Array.isArray(teamObj.players) ? teamObj.players : []);
      if (roster.length > 0) {
        const tName = teamObj ? teamObj.teamName : '';
        return roster.slice(0, 8).map((rp, idx) => {
          const pName = rp.name || `선수 ${idx + 1}`;
          const savedJersey = JerseyRegistry.get(tName, pName);
          return {
            id: `t${side}_p${idx + 1}_${Date.now()}_${idx}`,
            name: pName,
            studentNum: rp.studentNum || '-',
            number: savedJersey ? savedJersey.number : (rp.number || rp.slotNumber || (idx + 1)),
            numberUpdatedAt: savedJersey ? savedJersey.updatedAt : 0,
            team: side,
            goals: 0,
            assists: 0,
            fouls: 0,
            redCards: 0,
            isBanned: false,
            isBench: idx >= 5 // 상위 5명 출전 중, 나머지 후보 선수
          };
        });
      }
      return Array.from({ length: 5 }, (_, idx) => ({
        id: `t${side}_p${idx + 1}_${Date.now()}_${idx}`,
        name: `선수 ${idx + 1}`,
        studentNum: '-',
        number: idx + 1,
        team: side,
        goals: 0,
        assists: 0,
        fouls: 0,
        redCards: 0,
        isBanned: false,
        isBench: false
      }));
    };

    return [...buildForSide(teamA, '1'), ...buildForSide(teamB, '2')];
  }

  // 출전(정확히 5명 고정) / 후보(나머지) 플래그 보정 헬퍼
  function normalizeTeamBenchFlags(players) {
    ['1', '2'].forEach(team => {
      const teamList = players.filter(p => p.team === team);
      if (teamList.length === 0) return;
      const targetStarters = Math.min(5, teamList.length);
      const hasExplicitBench = teamList.some(p => typeof p.isBench === 'boolean');
      if (!hasExplicitBench) {
        teamList.forEach((p, idx) => {
          p.isBench = idx >= targetStarters;
        });
        return;
      }
      teamList.forEach(p => {
        p.isBench = Boolean(p.isBench);
      });
      // 출전 인원이 4명 또는 6명 등으로 틀어지지 않도록 항상 정확히 5명(전체 인원이 5명 미만이면 전원) 고정
      let starters = teamList.filter(p => !p.isBench);
      if (starters.length < targetStarters) {
        const bench = teamList.filter(p => p.isBench);
        for (let i = 0; i < bench.length && starters.length < targetStarters; i++) {
          bench[i].isBench = false;
          starters.push(bench[i]);
        }
      } else if (starters.length > targetStarters) {
        for (let i = starters.length - 1; i >= targetStarters; i--) {
          starters[i].isBench = true;
        }
      }
    });
  }

  // 초고속 실시간 브로드캐스트 채널 버스 (동일 기기 0ms 동기화)
  const SyncBus = {
    channel: typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('futsal_sync_bus') : null,
    post(type, data = {}) {
      if (this.channel) {
        try {
          this.channel.postMessage({ type, data, timestamp: Date.now() });
        } catch (e) {
          console.error(e);
        }
      }
    },
    listen(handler) {
      if (this.channel) {
        this.channel.onmessage = (event) => {
          if (event && event.data) handler(event.data);
        };
      }
    }
  };

  // =========================================================================
  // 대진표(tournament.html) 실시간 연동 브리지
  // =========================================================================
  const TournamentBridge = {
    data: null,

    load() {
      try {
        const raw = localStorage.getItem(TOURNAMENT_STORAGE_KEY);
        if (raw) {
          this.data = JSON.parse(raw);
        }
      } catch (_) { }
      return this.data;
    },

    isBracketLocked() {
      return Boolean(this.data && this.data.isBracketLocked);
    },

    getTeamById(teamId) {
      if (!teamId || !this.data) return null;
      const list = Array.isArray(this.data.teams) ? this.data.teams : [];
      return list.find(t => t.teamId === teamId) || null;
    },

    getBracketMatch(matchId) {
      if (!this.data || !Array.isArray(this.data.matches)) return null;
      return this.data.matches.find(m => m.matchId === matchId) || null;
    },

    getSlotMeta(matchId) {
      return TOURNAMENT_MATCH_SLOTS.find(s => s.matchId === matchId) || TOURNAMENT_MATCH_SLOTS[0];
    },

    getMatchInfo(matchId) {
      const slot = this.getSlotMeta(matchId);
      const bm = this.getBracketMatch(matchId);
      const teamA = bm && bm.teamAId ? this.getTeamById(bm.teamAId) : null;
      const teamB = bm && bm.teamBId ? this.getTeamById(bm.teamBId) : null;

      return {
        ...slot,
        bracketMatch: bm,
        teamA,
        teamB,
        teamAId: bm ? bm.teamAId : null,
        teamBId: bm ? bm.teamBId : null,
        teamAName: teamA ? teamA.teamName : ((bm && bm.teamASourceLabel) || slot.fallbackA),
        teamBName: teamB ? teamB.teamName : ((bm && bm.teamBSourceLabel) || slot.fallbackB),
        isAssigned: Boolean(teamA && teamB),
        status: bm ? bm.status : '대기',
        scoreA: bm ? (bm.scoreA || 0) : 0,
        scoreB: bm ? (bm.scoreB || 0) : 0,
        winnerTeamId: bm ? bm.winnerTeamId : null
      };
    },

    // 경기 종료 확정 시 대진표 결과에도 자동 반영 및 다음 라운드 진출 (수정 후 재확정도 정확히 덮어쓰기 반영)
    async confirmInBracket(matchId, scoreA, scoreB, tieWinnerTeamId = null) {
      this.load();
      if (!this.data || !Array.isArray(this.data.matches)) return { updated: false };
      const match = this.data.matches.find(m => m.matchId === matchId);
      if (!match || !match.teamAId || !match.teamBId) return { updated: false };

      let winnerTeamId = null;
      let loserTeamId = null;
      let winMethod = '정규점수';

      if (scoreA > scoreB) {
        winnerTeamId = match.teamAId;
        loserTeamId = match.teamBId;
      } else if (scoreB > scoreA) {
        winnerTeamId = match.teamBId;
        loserTeamId = match.teamAId;
      } else if (tieWinnerTeamId && (tieWinnerTeamId === match.teamAId || tieWinnerTeamId === match.teamBId)) {
        winnerTeamId = tieWinnerTeamId;
        loserTeamId = tieWinnerTeamId === match.teamAId ? match.teamBId : match.teamAId;
        winMethod = '승부차기/판정승';
      } else {
        return { updated: false, needTieBreaker: true };
      }

      match.scoreA = scoreA;
      match.scoreB = scoreB;
      match.winnerTeamId = winnerTeamId;
      match.loserTeamId = loserTeamId;
      match.winMethod = winMethod;
      match.status = '확정';
      match.confirmedAt = new Date().toISOString();

      let nextRoundMatch = null;
      if (match.nextMatchId && match.nextSlot) {
        nextRoundMatch = this.data.matches.find(m => m.matchId === match.nextMatchId);
        if (nextRoundMatch) {
          if (match.nextSlot === 'A') nextRoundMatch.teamAId = winnerTeamId;
          else nextRoundMatch.teamBId = winnerTeamId;
        }
      }

      const maleMatches = this.data.matches.filter(m => m.division === '남자부');
      const nextActive = maleMatches.find(m => m.status !== '확정' && m.teamAId && m.teamBId);
      maleMatches.forEach(m => {
        if (m.status !== '확정') {
          m.status = (nextActive && m.matchId === nextActive.matchId) ? '진행' : '대기';
        }
      });

      if (!this.data.tournament) {
        this.data.tournament = { tournamentId: 'TRN_' + Date.now(), status: '진행', currentMatchId: null };
      }
      this.data.tournament.currentMatchId = nextActive ? nextActive.matchId : null;
      this.data.tournament.status = nextActive ? '진행' : '종료';

      const teamAObj = this.getTeamById(match.teamAId);
      const teamBObj = this.getTeamById(match.teamBId);
      const winnerTeam = this.getTeamById(winnerTeamId);
      const loserTeam = this.getTeamById(loserTeamId);
      const winnerName = winnerTeam ? winnerTeam.teamName : '승리 팀';
      this.data.lastConfirmedSummary = {
        matchId: match.matchId,
        division: match.division || '남자부',
        matchLabel: match.matchLabel,
        roundName: match.roundName,
        teamAName: teamAObj ? teamAObj.teamName : 'A팀',
        teamBName: teamBObj ? teamBObj.teamName : 'B팀',
        scoreA,
        scoreB,
        winnerTeamId,
        winnerTeamName: winnerName,
        loserTeamName: loserTeam ? loserTeam.teamName : '패배 팀',
        winMethod,
        advancementText: nextRoundMatch
          ? `${winnerName} → ${nextRoundMatch.roundName} [${nextRoundMatch.matchLabel}] 진출!`
          : `🏆 남자부 최종 우승: ${winnerName}!`
      };
      this.data.updatedAt = Date.now();

      try {
        localStorage.setItem(TOURNAMENT_STORAGE_KEY, JSON.stringify(this.data));
        SyncBus.post('MATCH_CONFIRMED_EVENT', this.data);
        if (window.FutsalCloudSync && typeof window.FutsalCloudSync.pushNow === 'function') {
          await window.FutsalCloudSync.pushNow('tournament', this.data);
        } else {
          await fetch('/api/futsal-sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              type: 'tournament',
              clientId: 'match_confirm',
              data: this.data
            })
          });
        }
      } catch (_) { }

      return { updated: true, winnerName, data: this.data };
    },

    // 확정된 경기를 운영원에서 다시 수정할 수 있도록 확정 해제 (클라우드 동기화 포함)
    async unconfirmInBracket(matchId) {
      try {
        const syncRes = await fetch(`/api/futsal-sync?t=${Date.now()}`, { cache: 'no-store' });
        if (syncRes.ok) {
          const syncJson = await syncRes.json();
          if (syncJson && syncJson.tournament && Array.isArray(syncJson.tournament.matches)) {
            this.data = syncJson.tournament;
            localStorage.setItem(TOURNAMENT_STORAGE_KEY, JSON.stringify(syncJson.tournament));
          }
        }
      } catch (_) {
        this.load();
      }

      if (!this.data || !Array.isArray(this.data.matches)) return { unlocked: false };
      const match = this.data.matches.find(m => m.matchId === matchId);
      if (!match) return { unlocked: false };

      match.status = '진행';
      match.unconfirmedAt = new Date().toISOString();
      this.data.updatedAt = Date.now();

      const payloadToPush = { ...this.data, _unconfirmMatchIds: [matchId] };
      try {
        localStorage.setItem(TOURNAMENT_STORAGE_KEY, JSON.stringify(this.data));
        SyncBus.post('TOURNAMENT_UPDATE', this.data);
        if (window.FutsalCloudSync && typeof window.FutsalCloudSync.pushNow === 'function') {
          await window.FutsalCloudSync.pushNow('tournament', payloadToPush);
        } else {
          await fetch('/api/futsal-sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              type: 'tournament',
              clientId: 'match_unlock',
              data: payloadToPush
            })
          });
        }
      } catch (_) { }

      return { unlocked: true, data: this.data };
    }
  };

  function isCurrentMatchLocked() {
    if (State.isMatchEnded) return true;
    const info = TournamentBridge.getMatchInfo(State.activeMatchId);
    return Boolean(info && info.status === '확정');
  }

  // 경기별 로컬 아카이브 (다른 경기로 전환했다가 돌아와도 기록 유지)
  const MatchArchive = {
    loadAll() {
      try {
        const raw = localStorage.getItem(MATCH_ARCHIVE_KEY);
        return raw ? JSON.parse(raw) : {};
      } catch (_) {
        return {};
      }
    },
    saveMatch(matchId, snapshot) {
      if (!matchId || !snapshot) return;
      try {
        const all = this.loadAll();
        all[matchId] = snapshot;
        localStorage.setItem(MATCH_ARCHIVE_KEY, JSON.stringify(all));
      } catch (_) { }
    },
    getMatch(matchId) {
      const all = this.loadAll();
      return all[matchId] || null;
    },
    clearMatch(matchId) {
      try {
        const all = this.loadAll();
        delete all[matchId];
        localStorage.setItem(MATCH_ARCHIVE_KEY, JSON.stringify(all));
      } catch (_) { }
    }
  };

  // 전역 상태
  const State = {
    sessionId: 'match_' + Date.now(),
    activeMatchId: 'M_M1',
    matchLabel: '남자부 8강 제1경기',
    roundName: '남자부 8강',
    isFinalMatch: false,
    team1Id: null,
    team2Id: null,
    team1Name: '8강 1경기 A팀',
    team2Name: '8강 1경기 B팀',
    team1Shots: 0,
    team2Shots: 0,
    isMatchEnded: false,
    timer: {
      period: 'first_half', // 'first_half' | 'halftime' | 'second_half'
      durationSeconds: 450,
      remainingSeconds: 450,
      isRunning: false,
      startedAt: null
    },
    players: createDefaultPlayers('8강 1경기 A팀', '8강 1경기 B팀'),

    initSession(existing = null) {
      if (existing) {
        Object.assign(this, existing);
        if (!this.activeMatchId) this.activeMatchId = 'M_M1';
        const slot = TournamentBridge.getSlotMeta(this.activeMatchId);
        if (!this.matchLabel) this.matchLabel = slot.matchLabel;
        if (!this.roundName) this.roundName = slot.roundName;
        this.isFinalMatch = typeof existing.isFinalMatch === 'boolean' ? existing.isFinalMatch : slot.isFinal;

        if (!this.timer) {
          const rules = getPeriodRules(this.isFinalMatch);
          this.timer = { period: 'first_half', durationSeconds: rules.first_half, remainingSeconds: rules.first_half, isRunning: false, startedAt: null };
        }
        if (!this.timer.period) {
          this.timer.period = 'first_half';
        }

        if (!Array.isArray(this.players) || this.players.length === 0) {
          this.players = createDefaultPlayers(this.team1Name, this.team2Name);
        }
        if (existing.jerseyMap) {
          JerseyRegistry.mergeFromCloud(existing.jerseyMap);
        }
        this.players.forEach(p => {
          if (p.team === 'A') p.team = '1';
          if (p.team === 'B') p.team = '2';
          if (typeof p.redCards !== 'number') p.redCards = 0;
          if (typeof p.isBanned !== 'boolean') p.isBanned = false;
          if (!p.studentNum) p.studentNum = '-';
          const tName = p.team === '1' ? this.team1Name : this.team2Name;
          const savedJersey = JerseyRegistry.get(tName, p.name);
          if (savedJersey && savedJersey.updatedAt >= (p.numberUpdatedAt || 0)) {
            p.number = savedJersey.number;
            p.numberUpdatedAt = savedJersey.updatedAt;
          }
        });
        normalizeTeamBenchFlags(this.players);
        if (typeof this.team1Shots !== 'number') this.team1Shots = 0;
        if (typeof this.team2Shots !== 'number') this.team2Shots = 0;
        if (typeof this.isMatchEnded !== 'boolean') this.isMatchEnded = false;
      }
    }
  };

  function buildStateData(extra = {}) {
    return {
      sessionId: State.sessionId,
      activeMatchId: State.activeMatchId,
      matchLabel: State.matchLabel,
      roundName: State.roundName,
      isFinalMatch: State.isFinalMatch,
      team1Id: State.team1Id,
      team2Id: State.team2Id,
      team1Name: State.team1Name,
      team2Name: State.team2Name,
      team1Shots: State.team1Shots,
      team2Shots: State.team2Shots,
      isMatchEnded: State.isMatchEnded,
      timer: State.timer,
      players: State.players,
      jerseyMap: JerseyRegistry.load(),
      updatedAt: Date.now(),
      ...extra
    };
  }

  function saveState(syncCloud = true, immediate = true) {
    try {
      const data = buildStateData();
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      localStorage.setItem('futsal_session_' + State.sessionId, JSON.stringify(data));
      localStorage.setItem('futsal_current_session_id', State.sessionId);

      // 현재 경기 아카이브 갱신
      MatchArchive.saveMatch(State.activeMatchId, data);

      // 동일 기기 즉시 브로드캐스트
      SyncBus.post('MATCH_UPDATE', data);

      // 크로스 디바이스 클라우드 실시간 동기화
      if (syncCloud && window.FutsalCloudSync) {
        window.FutsalCloudSync.push('match', data, { immediate });
      }
    } catch (e) {
      console.error(e);
    }
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) {
      console.error(e);
    }
    return null;
  }

  // 특정 남자부 토너먼트 경기(M_M1 ~ M_M7)로 즉시 전환
  function selectTournamentMatch(matchId, forceFresh = false, syncCloud = true) {
    SubMode.cancel();
    // 1. 기존 진행 경기 타이머 일시정지 & 아카이브 보존
    if (State.timer && State.timer.isRunning) {
      TimerModule.pause(false);
    }
    MatchArchive.saveMatch(State.activeMatchId, buildStateData());

    TournamentBridge.load();
    const info = TournamentBridge.getMatchInfo(matchId);
    const rules = getPeriodRules(info.isFinal);

    // 2. 아카이브에 기존 기록이 있는지 확인 (팀 ID와 팀명이 모두 동일할 때만 기존 기록 복구)
    const archived = !forceFresh ? MatchArchive.getMatch(matchId) : null;
    const sameTeams = archived && (
      (!info.isAssigned) ||
      (
        archived.team1Id === info.teamAId &&
        archived.team2Id === info.teamBId &&
        archived.team1Name === info.teamAName &&
        archived.team2Name === info.teamBName
      )
    );

    if (archived && sameTeams) {
      State.initSession({
        ...archived,
        activeMatchId: info.matchId,
        matchLabel: info.matchLabel,
        roundName: info.roundName,
        isFinalMatch: info.isFinal,
        team1Id: info.teamAId,
        team2Id: info.teamBId,
        team1Name: info.isAssigned ? info.teamAName : (archived.team1Name || info.teamAName),
        team2Name: info.isAssigned ? info.teamBName : (archived.team2Name || info.teamBName)
      });
      // 아카이브에 임시 더미 명단('선수 1~5')이 저장되어 있었으면 실제 구글시트 선수 명단으로 자동 교체
      const isDummyArchived = (State.players || []).length === 0 || (State.players || []).every(p => /^선수\s*\d+$/.test(String(p.name || '').trim()));
      const hasRealRoster = Boolean(
        (info.teamA && ((info.teamA.rosterPlayers && info.teamA.rosterPlayers.length > 0) || (info.teamA.players && info.teamA.players.length > 0))) ||
        (info.teamB && ((info.teamB.rosterPlayers && info.teamB.rosterPlayers.length > 0) || (info.teamB.players && info.teamB.players.length > 0)))
      );
      if (isDummyArchived && hasRealRoster) {
        State.players = buildPlayersFromTournamentTeams(info.teamA, info.teamB);
        MatchArchive.saveMatch(info.matchId, buildStateData());
      }
    } else {
      State.sessionId = `match_${info.matchId}_${Date.now()}`;
      State.activeMatchId = info.matchId;
      State.matchLabel = info.matchLabel;
      State.roundName = info.roundName;
      State.isFinalMatch = info.isFinal;
      State.team1Id = info.teamAId;
      State.team2Id = info.teamBId;
      State.team1Name = info.teamAName;
      State.team2Name = info.teamBName;
      State.team1Shots = 0;
      State.team2Shots = 0;
      State.isMatchEnded = info.status === '확정';
      State.timer = {
        period: 'first_half',
        durationSeconds: rules.first_half,
        remainingSeconds: rules.first_half,
        isRunning: false,
        startedAt: null
      };
      State.players = buildPlayersFromTournamentTeams(info.teamA, info.teamB);
    }

    TimerModule.syncFromRemote();
    OperatorManager.render();
    renderMatchSelector();
    saveState(syncCloud, syncCloud);
  }

  // 대진표 기반 남자부 8강~결승 경기 선택 바 렌더러
  function renderMatchSelector() {
    const grid = document.getElementById('tournamentMatchButtonsGrid');
    const infoPill = document.getElementById('activeMatchInfoPill');
    if (!grid) return;

    TournamentBridge.load();

    const activeInfo = TournamentBridge.getMatchInfo(State.activeMatchId);
    const isLocked = TournamentBridge.isBracketLocked();

    const lockChip = document.getElementById('matchBracketLockedChip');
    if (lockChip) {
      lockChip.classList.toggle('hidden', !isLocked);
    }

    if (infoPill) {
      const ruleText = activeInfo.isFinal
        ? '전후반 15:00 (총 30분) · 휴식 2:30'
        : '전후반 7:30 (총 15분) · 휴식 1:00';
      infoPill.textContent = `${activeInfo.matchLabel} · ${ruleText}`;
      infoPill.classList.toggle('is-final', activeInfo.isFinal);
    }

    // 대진표 확정 고정 시 팀명 입력칸 자동 잠금
    const t1Input = document.getElementById('team1NameInput');
    const t2Input = document.getElementById('team2NameInput');
    if (t1Input && t2Input) {
      t1Input.readOnly = isLocked;
      t2Input.readOnly = isLocked;
      t1Input.classList.toggle('locked-team-input', isLocked);
      t2Input.classList.toggle('locked-team-input', isLocked);
      const tip = isLocked ? '대진표 확정으로 공식 팀명이 고정되었습니다' : '팀 이름을 변경할 수 있습니다';
      t1Input.title = tip;
      t2Input.title = tip;
    }

    grid.innerHTML = TOURNAMENT_MATCH_SLOTS.map(slot => {
      const info = TournamentBridge.getMatchInfo(slot.matchId);
      const isSelected = State.activeMatchId === slot.matchId;
      const isConfirmed = info.status === '확정';

      let tagText = '대기';
      if (isSelected) tagText = '운영 중';
      else if (isConfirmed) tagText = `확정 ${info.scoreA}:${info.scoreB}`;
      else if (info.isAssigned) tagText = '대진 완료';

      const teamsDisplay = info.isAssigned
        ? `${info.teamAName} vs ${info.teamBName}`
        : `${info.teamAName} vs ${info.teamBName}`;

      const timeChip = slot.isFinal ? '15:00×2 · 휴식2:30' : '7:30×2 · 휴식1:00';

      return `
        <button
          type="button"
          class="match-slot-btn ${isSelected ? 'active' : ''} ${slot.isFinal ? 'is-final' : ''} ${isConfirmed && !isSelected ? 'is-confirmed' : ''}"
          data-select-match-id="${slot.matchId}"
          title="${info.matchLabel}: ${teamsDisplay}"
        >
          <div class="match-slot-head">
            <span class="match-slot-stage">${slot.isFinal ? '🏆 ' : ''}${slot.shortLabel}</span>
            <span class="match-slot-tag">${tagText}</span>
          </div>
          <div class="match-slot-teams ${info.isAssigned ? '' : 'tbd'}">${teamsDisplay}</div>
          <div class="match-slot-meta">
            <span>${timeChip}</span>
          </div>
        </button>
      `;
    }).join('');
  }

  // =========================================================================
  // 전·후반 및 하프타임 정밀 타이머 모듈
  // =========================================================================
  const TimerModule = {
    intervalId: null,
    minutesElem: null,
    secondsElem: null,
    progressBar: null,
    startBtn: null,
    pauseBtn: null,
    resetBtn: null,
    colonElem: null,
    periodBadgeElem: null,

    init() {
      this.minutesElem = document.getElementById('timerMinutes');
      this.secondsElem = document.getElementById('timerSeconds');
      this.progressBar = document.getElementById('timerProgressBar');
      this.startBtn = document.getElementById('startTimerBtn');
      this.pauseBtn = document.getElementById('pauseTimerBtn');
      this.resetBtn = document.getElementById('resetTimerBtn');
      this.colonElem = document.querySelector('.time-colon');
      this.periodBadgeElem = document.getElementById('timerPeriodBadge');

      this.bindEvents();
      this.sync();
    },

    bindEvents() {
      this.startBtn.addEventListener('click', () => this.start());
      this.pauseBtn.addEventListener('click', () => this.pause(true));
      this.resetBtn.addEventListener('click', () => {
        const rules = getPeriodRules(State.isFinalMatch);
        const targetSec = rules[State.timer.period || 'first_half'] || rules.first_half;
        this.reset(targetSec);
      });

      // 전·후반 / 하프타임 휴식 전환 탭 클릭
      document.getElementById('periodSelectorGroup')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-period]');
        if (!btn) return;
        const period = btn.getAttribute('data-period');
        this.setPeriod(period, true);
      });

      document.getElementById('add30SecBtn')?.addEventListener('click', () => this.addTime(30));
      document.getElementById('add1MinBtn')?.addEventListener('click', () => this.addTime(60));

      document.getElementById('newMatchSessionBtn')?.addEventListener('click', async () => {
        if (confirm(`[${State.matchLabel}] 기록과 점유율을 0으로 초기화하고 전반전부터 다시 시작하시겠습니까?`)) {
          this.pause(false);
          MatchArchive.clearMatch(State.activeMatchId);
          selectTournamentMatch(State.activeMatchId, true);

          const resetPoss = {
            team1Name: State.team1Name,
            team2Name: State.team2Name,
            team1Ms: 0,
            team2Ms: 0,
            pct1: 50,
            pct2: 50,
            activeTeam: null,
            current1MinBucket: 1,
            updatedAt: new Date().toISOString()
          };
          localStorage.setItem(POSSESSION_STORAGE_KEY, JSON.stringify(resetPoss));
          SyncBus.post('POSSESSION_UPDATE', resetPoss);
          if (window.FutsalCloudSync) {
            await Promise.all([
              window.FutsalCloudSync.pushNow('match', buildStateData({ _forceReset: true })),
              window.FutsalCloudSync.pushNow('possession', resetPoss)
            ]);
          }
        }
      });
    },

    setPeriod(period, shouldSave = true) {
      const validPeriod = (period === 'halftime' || period === 'second_half') ? period : 'first_half';
      const rules = getPeriodRules(State.isFinalMatch);
      const sec = rules[validPeriod];

      this.pause(false);
      State.timer.period = validPeriod;
      State.timer.durationSeconds = sec;
      State.timer.remainingSeconds = sec;
      State.timer.startedAt = null;
      this.render();
      if (shouldSave) saveState(true, true);
    },

    sync() {
      const timer = State.timer;
      if (timer.isRunning && timer.startedAt) {
        const elapsed = Math.floor((Date.now() - timer.startedAt) / 1000);
        timer.remainingSeconds = Math.max(0, timer.durationSeconds - elapsed);
        if (timer.remainingSeconds > 0) this.start(true);
        else this.onEnd();
      }
      this.render();
    },

    syncFromRemote() {
      const timer = State.timer;
      clearInterval(this.intervalId);
      if (timer.isRunning && timer.remainingSeconds > 0) {
        timer.startedAt = Date.now() - (timer.durationSeconds - timer.remainingSeconds) * 1000;
        this.startBtn.disabled = true;
        this.pauseBtn.disabled = false;
        if (this.colonElem) this.colonElem.classList.remove('paused');
        this.intervalId = setInterval(() => {
          const elapsed = Math.floor((Date.now() - timer.startedAt) / 1000);
          timer.remainingSeconds = Math.max(0, timer.durationSeconds - elapsed);
          this.render();
          saveState(false);
          if (timer.remainingSeconds <= 0) {
            this.onEnd();
          }
        }, 500);
      } else {
        this.startBtn.disabled = false;
        this.pauseBtn.disabled = true;
        if (this.colonElem) this.colonElem.classList.add('paused');
      }
      this.render();
    },

    start(resume = false) {
      if (isCurrentMatchLocked()) return;
      const timer = State.timer;
      const rules = getPeriodRules(State.isFinalMatch);
      const defaultSec = rules[timer.period || 'first_half'] || rules.first_half;

      if (timer.remainingSeconds <= 0) {
        timer.remainingSeconds = defaultSec;
        timer.durationSeconds = defaultSec;
      }
      timer.isRunning = true;
      if (!resume) {
        timer.startedAt = Date.now() - (timer.durationSeconds - timer.remainingSeconds) * 1000;
      }

      this.startBtn.disabled = true;
      this.pauseBtn.disabled = false;
      if (this.colonElem) this.colonElem.classList.remove('paused');

      clearInterval(this.intervalId);
      this.intervalId = setInterval(() => {
        const elapsed = Math.floor((Date.now() - timer.startedAt) / 1000);
        timer.remainingSeconds = Math.max(0, timer.durationSeconds - elapsed);
        this.render();
        saveState(false);

        if (timer.remainingSeconds <= 0) {
          this.onEnd();
        }
      }, 500);

      saveState(true, true);
    },

    pause(shouldSave = true) {
      const timer = State.timer;
      timer.isRunning = false;
      clearInterval(this.intervalId);
      if (this.startBtn) this.startBtn.disabled = false;
      if (this.pauseBtn) this.pauseBtn.disabled = true;
      if (this.colonElem) this.colonElem.classList.add('paused');
      if (shouldSave) saveState(true, true);
    },

    reset(sec) {
      if (isCurrentMatchLocked()) return;
      const rules = getPeriodRules(State.isFinalMatch);
      const targetSec = typeof sec === 'number' ? sec : rules[State.timer.period || 'first_half'];
      this.pause(false);
      State.timer.durationSeconds = targetSec;
      State.timer.remainingSeconds = targetSec;
      State.timer.startedAt = null;
      this.render();
      saveState(true, true);
    },

    addTime(extra) {
      State.timer.durationSeconds += extra;
      State.timer.remainingSeconds += extra;
      if (State.timer.isRunning) {
        State.timer.startedAt += extra * 1000;
      }
      this.render();
      saveState(true, true);
    },

    onEnd() {
      this.pause(false);
      State.timer.remainingSeconds = 0;
      this.render();
      saveState(true, true);

      const curPeriod = State.timer.period || 'first_half';
      const rules = getPeriodRules(State.isFinalMatch);

      if (curPeriod === 'first_half') {
        const restStr = formatMMSS(rules.halftime);
        if (confirm(`전반전이 종료되었습니다!\n하프타임 휴식(${restStr})으로 바로 전환하고 시작할까요?`)) {
          this.setPeriod('halftime', false);
          this.start();
        } else {
          this.setPeriod('halftime', true);
        }
      } else if (curPeriod === 'halftime') {
        const halfStr = formatMMSS(rules.second_half);
        alert(`하프타임 휴식이 종료되었습니다!\n후반전(${halfStr})으로 자동 전환됩니다. 준비되면 [시작]을 눌러주세요.`);
        this.setPeriod('second_half', true);
      } else {
        alert(`[${State.matchLabel}] 후반전 정규 경기 시간이 종료되었습니다!\n우측 상단 [🏁 경기 종료 확정] 버튼으로 경기를 마무리해 주세요.`);
      }
    },

    render() {
      const sec = Math.max(0, State.timer.remainingSeconds);
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      if (this.minutesElem) this.minutesElem.textContent = String(m).padStart(2, '0');
      if (this.secondsElem) this.secondsElem.textContent = String(s).padStart(2, '0');

      const pct = State.timer.durationSeconds > 0 ? (sec / State.timer.durationSeconds) * 100 : 0;
      if (this.progressBar) this.progressBar.style.width = `${pct}%`;

      // 전후반/휴식 탭 시간 표기 및 활성 상태 업데이트
      const rules = getPeriodRules(State.isFinalMatch);
      const durFirst = document.getElementById('periodDurFirst');
      const durHalf = document.getElementById('periodDurHalf');
      const durSecond = document.getElementById('periodDurSecond');
      if (durFirst) durFirst.textContent = formatMMSS(rules.first_half);
      if (durHalf) durHalf.textContent = formatMMSS(rules.halftime);
      if (durSecond) durSecond.textContent = formatMMSS(rules.second_half);

      const curPeriod = State.timer.period || 'first_half';
      document.querySelectorAll('#periodSelectorGroup .period-tab-btn').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-period') === curPeriod);
      });

      if (this.periodBadgeElem) {
        const roundTag = State.isFinalMatch ? '결승전' : '8강·4강';
        const periodKo = getPeriodLabelKo(curPeriod);
        this.periodBadgeElem.textContent = `${periodKo} · ${formatMMSS(rules[curPeriod])} (${roundTag})`;
        this.periodBadgeElem.classList.toggle('is-rest', curPeriod === 'halftime');
      }
    }
  };

  // 교체(출전 5명 <-> 후보 2명) 및 등번호 선택 상태
  const SubMode = {
    active: false,
    team: null,
    sourcePlayerId: null,
    sourceIsBench: false,
    toastTimer: null,

    cancel() {
      this.active = false;
      this.team = null;
      this.sourcePlayerId = null;
      this.sourceIsBench = false;
    },

    showToast(msg) {
      const el = document.getElementById('subToastBanner');
      if (!el) return;
      el.textContent = msg;
      el.classList.remove('hidden');
      if (this.toastTimer) clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => {
        el.classList.add('hidden');
      }, 2800);
    }
  };

  const JerseyPicker = {
    targetPlayerId: null,

    open(playerId) {
      const player = State.players.find(p => p.id === playerId);
      if (!player) return;
      this.targetPlayerId = playerId;

      const nameEl = document.getElementById('jerseyTargetPlayerName');
      const gridEl = document.getElementById('jerseyQuickButtonsGrid');
      const customInput = document.getElementById('customJerseyInput');
      const modal = document.getElementById('jerseyPickerModal');

      if (nameEl) nameEl.textContent = player.name;
      if (customInput) customInput.value = player.number > 10 ? String(player.number) : '';

      if (gridEl) {
        gridEl.innerHTML = Array.from({ length: 10 }, (_, idx) => {
          const n = idx + 1;
          const isSelected = Number(player.number) === n;
          return `<button type="button" class="jersey-num-pick-btn ${isSelected ? 'selected' : ''}" data-pick-jersey="${n}">${n}번</button>`;
        }).join('');
      }

      if (modal) modal.classList.remove('hidden');
    },

    close() {
      this.targetPlayerId = null;
      document.getElementById('jerseyPickerModal')?.classList.add('hidden');
    },

    apply(num) {
      const parsed = parseInt(num, 10);
      if (isNaN(parsed) || parsed < 1 || parsed > 99) {
        alert('1 ~ 99 사이의 번호를 입력해 주세요.');
        return;
      }
      const player = State.players.find(p => p.id === this.targetPlayerId);
      if (!player) return;
      const teamName = player.team === '1' ? State.team1Name : State.team2Name;
      player.number = parsed;
      player.numberUpdatedAt = Date.now();
      JerseyRegistry.set(teamName, player.name, parsed);
      this.close();
      saveState(true, true);
      OperatorManager.render();
      SubMode.showToast(`👕 ${player.name} → ${parsed}번 영구 고정 완료`);
    },

    bindEvents() {
      document.getElementById('closeJerseyPickerBtn')?.addEventListener('click', () => this.close());
      document.getElementById('jerseyPickerModal')?.addEventListener('click', (e) => {
        if (e.target.id === 'jerseyPickerModal') this.close();
      });
      document.getElementById('jerseyQuickButtonsGrid')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-pick-jersey]');
        if (!btn) return;
        this.apply(btn.getAttribute('data-pick-jersey'));
      });
      document.getElementById('applyCustomJerseyBtn')?.addEventListener('click', () => {
        const val = document.getElementById('customJerseyInput')?.value;
        this.apply(val);
      });
      document.getElementById('customJerseyInput')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          this.apply(e.target.value);
        }
      });
    }
  };

  // =========================================================================
  // 경기 기록 운영원 매니저
  // =========================================================================
  const OperatorManager = {
    init() {
      this.bindInputs();
      this.bindEndMatch();
      this.bindShots();
      JerseyPicker.bindEvents();
      this.render();
    },

    bindInputs() {
      // 남자부 토너먼트 경기 선택 버튼 이벤트 위임
      document.getElementById('tournamentMatchButtonsGrid')?.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-select-match-id]');
        if (!btn) return;
        const targetId = btn.getAttribute('data-select-match-id');
        if (targetId && targetId !== State.activeMatchId) {
          selectTournamentMatch(targetId);
        }
      });

      // 1팀 / 2팀 이름 실시간 편집 (대진표 확정 고정 시 변경 불가)
      document.getElementById('team1NameInput').addEventListener('input', (e) => {
        if (TournamentBridge.isBracketLocked()) {
          e.target.value = State.team1Name;
          return;
        }
        State.team1Name = e.target.value.trim() || '1팀';
        document.getElementById('team1TitleDisplay').textContent = State.team1Name;
        saveState(true, false);
      });

      document.getElementById('team2NameInput').addEventListener('input', (e) => {
        if (TournamentBridge.isBracketLocked()) {
          e.target.value = State.team2Name;
          return;
        }
        State.team2Name = e.target.value.trim() || '2팀';
        document.getElementById('team2TitleDisplay').textContent = State.team2Name;
        saveState(true, false);
      });

      // 선수 추가 모달
      document.getElementById('addPlayer1Btn').addEventListener('click', () => {
        document.getElementById('newPlayerTeamSelect').value = '1';
        document.getElementById('addPlayerModalTitle').textContent = `${State.team1Name} 선수 추가`;
        document.getElementById('addPlayerModal').classList.remove('hidden');
      });

      document.getElementById('addPlayer2Btn').addEventListener('click', () => {
        document.getElementById('newPlayerTeamSelect').value = '2';
        document.getElementById('addPlayerModalTitle').textContent = `${State.team2Name} 선수 추가`;
        document.getElementById('addPlayerModal').classList.remove('hidden');
      });

      document.getElementById('closeAddPlayerModalBtn').addEventListener('click', () => {
        document.getElementById('addPlayerModal').classList.add('hidden');
      });
      document.getElementById('cancelAddPlayerBtn').addEventListener('click', () => {
        document.getElementById('addPlayerModal').classList.add('hidden');
      });

      document.getElementById('saveNewPlayerBtn').addEventListener('click', () => {
        this.addNewPlayer();
      });

      // 스탯 · 등번호 · 선수 교체 이벤트 위임
      const handleAction = (e) => {
        if (isCurrentMatchLocked()) return;
        const cancelSubBtn = e.target.closest('[data-cancel-sub]');
        if (cancelSubBtn) {
          SubMode.cancel();
          this.render();
          return;
        }

        const btn = e.target.closest('button');
        if (!btn) return;

        const pid = btn.getAttribute('data-pid');
        if (!pid) return;

        const player = State.players.find(p => p.id === pid);
        if (!player) return;

        const action = btn.getAttribute('data-act');

        // 1) 학생 이름 클릭 -> 등번호 선택 모달 (1~10번 원터치 + 11번 이상 직접 기입)
        if (action === 'editJersey') {
          JerseyPicker.open(pid);
          return;
        }

        // 2) 출전(5명) <-> 후보(2명) 2-터치 즉시 교체
        if (action === 'subTrigger') {
          // 이미 교체 모드에서 자기 자신을 다시 누르면 취소
          if (SubMode.active && SubMode.sourcePlayerId === pid) {
            SubMode.cancel();
            this.render();
            return;
          }

          // 교체 대상 선택 완료 (같은 팀 + 서로 다른 출전/후보 상태)
          if (SubMode.active && SubMode.team === player.team && SubMode.sourceIsBench !== Boolean(player.isBench)) {
            this.executeSubstitution(SubMode.sourcePlayerId, pid);
            return;
          }

          // 교체 불가 체크: 벤치에서 출전불가 선수를 바로 투입하려는 경우 방지
          const isBanned = player.isBanned || player.fouls >= 2 || player.redCards > 0;
          if (player.isBench && isBanned) {
            alert(`${player.name} 선수는 현재 [출전 불가] 상태입니다. 출전금지 해제 후 투입해 주세요.`);
            return;
          }

          SubMode.active = true;
          SubMode.team = player.team;
          SubMode.sourcePlayerId = pid;
          SubMode.sourceIsBench = Boolean(player.isBench);
          this.render();
          return;
        }

        const delta = parseInt(btn.getAttribute('data-delta') || 0, 10);

        if (action === 'goals') {
          player.goals = Math.max(0, (player.goals || 0) + delta);
        } else if (action === 'assists') {
          player.assists = Math.max(0, (player.assists || 0) + delta);
        } else if (action === 'fouls') {
          player.fouls = Math.max(0, (player.fouls || 0) + delta);
          // ★ 파울 2개 누적 시 자동으로 퇴장(레드카드 1개) 및 출전 불가 자동 전환
          if (player.fouls >= 2) {
            player.redCards = Math.max(1, player.redCards || 0);
            player.isBanned = true;
          } else if (delta < 0 && player.fouls < 2) {
            // 실수로 파울을 2회 눌러 퇴장된 경우 -1로 즉시 복구 가능
            player.redCards = 0;
            player.isBanned = false;
          }
        } else if (action === 'redCards') {
          player.redCards = Math.max(0, (player.redCards || 0) + delta);
          if (player.redCards > 0) player.isBanned = true;
        } else if (action === 'toggleBan') {
          player.isBanned = !player.isBanned;
        }
        player.statUpdatedAt = Date.now();

        saveState(true, true);
        this.render();
      };

      document.getElementById('team1PlayersList').addEventListener('click', handleAction);
      document.getElementById('team2PlayersList').addEventListener('click', handleAction);
    },

    executeSubstitution(sourceId, targetId) {
      const idxA = State.players.findIndex(p => p.id === sourceId);
      const idxB = State.players.findIndex(p => p.id === targetId);
      if (idxA === -1 || idxB === -1) {
        SubMode.cancel();
        this.render();
        return;
      }

      const pA = State.players[idxA];
      const pB = State.players[idxB];

      const incoming = pA.isBench ? pA : pB;
      const outgoing = pA.isBench ? pB : pA;

      // 투입 선수가 출전 불가 상태면 차단
      if (incoming.isBanned || incoming.fouls >= 2 || incoming.redCards > 0) {
        alert(`${incoming.name} 선수는 현재 [출전 불가] 상태입니다.`);
        SubMode.cancel();
        this.render();
        return;
      }

      // isBench 상태 교환 + 배열 위치 교환(전광판 5인 슬롯 자리에 그대로 투입됨)
      const tmpBench = pA.isBench;
      pA.isBench = pB.isBench;
      pB.isBench = tmpBench;

      State.players[idxA] = pB;
      State.players[idxB] = pA;

      SubMode.cancel();
      saveState(true, true);
      this.render();
      SubMode.showToast(`🔄 교체 완료: ${outgoing.name}(OUT) ⇄ ${incoming.name}(IN)`);
    },

    bindShots() {
      document.getElementById('team1ShotPlus')?.addEventListener('click', () => {
        State.team1Shots = (State.team1Shots || 0) + 1;
        saveState(true, true);
        this.render();
      });
      document.getElementById('team1ShotMinus')?.addEventListener('click', () => {
        State.team1Shots = Math.max(0, (State.team1Shots || 0) - 1);
        saveState(true, true);
        this.render();
      });

      document.getElementById('team2ShotPlus')?.addEventListener('click', () => {
        State.team2Shots = (State.team2Shots || 0) + 1;
        saveState(true, true);
        this.render();
      });
      document.getElementById('team2ShotMinus')?.addEventListener('click', () => {
        State.team2Shots = Math.max(0, (State.team2Shots || 0) - 1);
        saveState(true, true);
        this.render();
      });
    },

    bindEndMatch() {
      const endBtn = document.getElementById('endMatchBtn');

      endBtn.addEventListener('click', async () => {
        // 1) 이미 확정된 경기 → 확정 해제(수정 모드 전환)
        if (isCurrentMatchLocked()) {
          if (!confirm(
            `[${State.matchLabel}] 경기 종료 확정을 해제하고 결과를 수정하시겠습니까?\n\n` +
            `• 점수와 선수 기록을 수정한 뒤 다시 [🏁 경기 종료 확정]을 누르면 대진표에 새 결과가 정확히 반영됩니다.`
          )) {
            return;
          }
          await TournamentBridge.unconfirmInBracket(State.activeMatchId);
          State.isMatchEnded = false;
          MatchArchive.saveMatch(State.activeMatchId, buildStateData());
          saveState(true, true);
          this.render();
          renderMatchSelector();
          SubMode.showToast(`🔓 [${State.matchLabel}] 확정 해제됨 — 수정 후 다시 확정해 주세요`);
          return;
        }

        // 2) 진행 중 경기 → 최종 종료 확정 + 대진표 정확히 반영
        let score1 = 0, score2 = 0;
        State.players.forEach(p => {
          if (p.team === '1') score1 += (p.goals || 0);
          else score2 += (p.goals || 0);
        });

        if (!confirm(
          `[${State.matchLabel}] (${State.team1Name} ${score1} : ${score2} ${State.team2Name})\n` +
          `경기를 최종 종료 확정하시겠습니까?\n\n` +
          `• 확정 후에는 실수 방지를 위해 기록 버튼이 잠기며, 필요 시 [🔓 확정 해제]로 다시 수정할 수 있습니다.\n` +
          `• 대진표에 최종 점수와 다음 라운드 진출팀이 정확히 반영됩니다.`
        )) {
          return;
        }

        // 클라우드 최신 대진표를 먼저 동기화한 뒤 확정 반영 (이전 확정 결과가 덮어쓰이지 않도록 보호)
        try {
          const syncRes = await fetch(`/api/futsal-sync?t=${Date.now()}`, { cache: 'no-store' });
          if (syncRes.ok) {
            const syncJson = await syncRes.json();
            if (syncJson && syncJson.tournament && Array.isArray(syncJson.tournament.matches)) {
              TournamentBridge.data = syncJson.tournament;
              localStorage.setItem(TOURNAMENT_STORAGE_KEY, JSON.stringify(syncJson.tournament));
            }
          }
        } catch (_) {
          TournamentBridge.load();
        }

        let bracketMsg = '';
        const info = TournamentBridge.getMatchInfo(State.activeMatchId);
        if (info.isAssigned) {
          let tieWinnerId = null;
          if (score1 === score2) {
            const pickA = confirm(
              `현재 점수가 ${score1} : ${score2} 동점입니다.\n대진표 다음 라운드 진출팀(승부차기 승리)으로 [${State.team1Name}] 팀을 확정할까요?\n(취소를 누르면 [${State.team2Name}] 팀이 진출합니다.)`
            );
            tieWinnerId = pickA ? info.teamAId : info.teamBId;
          }
          const res = await TournamentBridge.confirmInBracket(State.activeMatchId, score1, score2, tieWinnerId);
          if (res && res.updated) {
            bracketMsg = `\n\n🏆 대진표 자동 반영 완료: ${State.team1Name} ${score1} : ${score2} ${State.team2Name} → [${res.winnerName}] 진출!`;
          }
        }

        State.isMatchEnded = true;
        TimerModule.pause(false);
        SubMode.cancel();
        MatchArchive.saveMatch(State.activeMatchId, buildStateData());
        saveState(true, true);
        this.render();
        renderMatchSelector();
        alert(`🔒 경기가 최종 종료 확정되었습니다.${bracketMsg}`);
      });
    },

    addNewPlayer() {
      if (isCurrentMatchLocked()) {
        alert('🔒 종료 확정된 경기에는 선수를 추가할 수 없습니다.');
        return;
      }
      const name = document.getElementById('newPlayerName').value.trim();
      const studentNum = document.getElementById('newPlayerStudentNum').value.trim() || '-';
      const num = parseInt(document.getElementById('newPlayerNumber').value, 10);
      const team = document.getElementById('newPlayerTeamSelect').value;

      if (!name || isNaN(num)) {
        alert('선수 이름과 등번호를 올바르게 입력해 주세요.');
        return;
      }

      const activeCount = State.players.filter(p => p.team === team && !p.isBench).length;
      State.players.push({
        id: 'p_' + Date.now(),
        name,
        studentNum,
        number: num,
        team,
        goals: 0,
        assists: 0,
        fouls: 0,
        redCards: 0,
        isBanned: false,
        isBench: activeCount >= 5
      });

      document.getElementById('addPlayerModal').classList.add('hidden');
      document.getElementById('newPlayerName').value = '';
      document.getElementById('newPlayerStudentNum').value = '';
      document.getElementById('newPlayerNumber').value = '';

      saveState(true, true);
      this.render();
    },

    createPlayerRowHtml(p, hasBenchPlayers) {
      const isBanned = p.isBanned || p.fouls >= 2 || p.redCards > 0;
      const statusBadge = isBanned
        ? `<span class="player-status-tag status-suspended">출전 불가</span>`
        : `<span class="player-status-tag status-active">출전 중</span>`;

      const isSubSource = SubMode.active && SubMode.sourcePlayerId === p.id;
      const isSubTarget = SubMode.active && SubMode.team === p.team && SubMode.sourceIsBench === true;

      let subBtnHtml = '';
      if (hasBenchPlayers) {
        if (isSubSource) {
          subBtnHtml = `<button type="button" class="btn-sub-action btn-sub-cancel-self" data-pid="${p.id}" data-act="subTrigger">교체 취소</button>`;
        } else if (isSubTarget) {
          subBtnHtml = `<button type="button" class="btn-sub-action btn-sub-confirm" data-pid="${p.id}" data-act="subTrigger">🔽 이 선수와 교체</button>`;
        } else {
          subBtnHtml = `<button type="button" class="btn-sub-action" data-pid="${p.id}" data-act="subTrigger" title="후보 선수와 교체">🔄 교체</button>`;
        }
      }

      const hasExtraStudentNum = p.studentNum && p.studentNum !== '-' && !String(p.name || '').includes(String(p.studentNum));

      return `
        <div class="player-card ${isBanned ? 'banned-card' : ''} ${isSubSource ? 'sub-source-selected' : ''} ${isSubTarget ? 'sub-target-highlight' : ''}">
          <div class="player-card-top-row">
            <div class="player-identity">
              <div class="player-name-wrap">
                <button type="button" class="player-name-btn" data-pid="${p.id}" data-act="editJersey" title="클릭하여 등번호(1~10번 / 직접입력) 변경">
                  <span class="player-name-text">${p.name}</span>
                  ${hasExtraStudentNum ? `<span class="player-snum-text">(${p.studentNum})</span>` : ''}
                  <span class="player-jersey-pill">${p.number}번</span>
                </button>
                ${statusBadge}
              </div>
            </div>
            <div class="card-top-right-btns">
              ${subBtnHtml}
              <button class="btn-toggle-ban ${p.isBanned ? 'banned-active' : ''}" data-pid="${p.id}" data-act="toggleBan" title="출전 가능 / 출전 불가 상태 전환">
                ${p.isBanned ? '출전금지 해제' : '출전불가'}
              </button>
            </div>
          </div>

          <div class="player-actions-row">
            <div class="stat-unit" title="득점 기록">
              <span class="stat-label-icon">⚽ 득점</span>
              <span class="stat-num-val pop">${p.goals}</span>
              <div class="stat-btns-pair">
                <button class="btn-ctrl" data-pid="${p.id}" data-act="goals" data-delta="-1" title="득점 -1">-</button>
                <button class="btn-ctrl plus" data-pid="${p.id}" data-act="goals" data-delta="1" title="득점 +1">+</button>
              </div>
            </div>

            <div class="stat-unit" title="도움(어시스트) 기록">
              <span class="stat-label-icon">👟 도움</span>
              <span class="stat-num-val">${p.assists}</span>
              <div class="stat-btns-pair">
                <button class="btn-ctrl" data-pid="${p.id}" data-act="assists" data-delta="-1" title="도움 -1">-</button>
                <button class="btn-ctrl plus" data-pid="${p.id}" data-act="assists" data-delta="1" title="도움 +1">+</button>
              </div>
            </div>

            <div class="stat-unit ${p.fouls >= 2 ? 'foul-warning' : ''}" title="파울 (2회 누적 시 자동 퇴장 및 출전불가)">
              <span class="stat-label-icon foul-label">🟨 파울</span>
              <span class="stat-num-val ${p.fouls >= 2 ? 'red-text' : ''}">${p.fouls}/2</span>
              <div class="stat-btns-pair">
                <button class="btn-ctrl" data-pid="${p.id}" data-act="fouls" data-delta="-1" title="파울 -1">-</button>
                <button class="btn-ctrl plus" data-pid="${p.id}" data-act="fouls" data-delta="1" title="파울 +1">+</button>
              </div>
            </div>

            <div class="stat-unit ${p.redCards > 0 ? 'red-warning' : ''}" title="퇴장 (레드카드)">
              <span class="stat-label-icon red-label">🟥 퇴장</span>
              <span class="stat-num-val red-text">${p.redCards}</span>
              <div class="stat-btns-pair">
                <button class="btn-ctrl" data-pid="${p.id}" data-act="redCards" data-delta="-1" title="퇴장 -1">-</button>
                <button class="btn-ctrl plus" data-pid="${p.id}" data-act="redCards" data-delta="1" title="퇴장 +1">+</button>
              </div>
            </div>
          </div>
        </div>
      `;
    },

    createBenchRowHtml(p) {
      const isBanned = p.isBanned || p.fouls >= 2 || p.redCards > 0;
      const isSubSource = SubMode.active && SubMode.sourcePlayerId === p.id;
      const isSubTarget = SubMode.active && SubMode.team === p.team && SubMode.sourceIsBench === false && !isBanned;
      const hasExtraStudentNum = p.studentNum && p.studentNum !== '-' && !String(p.name || '').includes(String(p.studentNum));

      const statTags = [];
      if (p.goals > 0) statTags.push(`⚽ ${p.goals}골`);
      if (p.assists > 0) statTags.push(`👟 ${p.assists}도움`);
      if (p.fouls > 0) statTags.push(`🟨 ${p.fouls}/2파울`);
      if (isBanned) statTags.push(`🟥 출전불가`);

      let subBtnHtml = '';
      if (isBanned) {
        subBtnHtml = `<button class="btn-toggle-ban banned-active" data-pid="${p.id}" data-act="toggleBan">출전금지 해제</button>`;
      } else if (isSubSource) {
        subBtnHtml = `<button type="button" class="btn-sub-action btn-sub-cancel-self" data-pid="${p.id}" data-act="subTrigger">선택 취소</button>`;
      } else if (isSubTarget) {
        subBtnHtml = `<button type="button" class="btn-sub-action btn-sub-confirm" data-pid="${p.id}" data-act="subTrigger">🔼 이 선수 투입</button>`;
      } else {
        subBtnHtml = `<button type="button" class="btn-sub-action btn-sub-in" data-pid="${p.id}" data-act="subTrigger" title="출전 선수와 교체 투입">🔼 투입 (교체)</button>`;
      }

      return `
        <div class="bench-player-card ${isSubSource ? 'sub-source-selected' : ''} ${isSubTarget ? 'sub-target-highlight' : ''}">
          <div style="min-width:0;">
            <button type="button" class="player-name-btn" data-pid="${p.id}" data-act="editJersey" title="클릭하여 등번호(1~10번 / 직접입력) 변경">
              <span class="player-name-text" style="font-size:13.5px;">${p.name}</span>
              ${hasExtraStudentNum ? `<span class="player-snum-text">(${p.studentNum})</span>` : ''}
              <span class="player-jersey-pill">${p.number}번</span>
            </button>
            ${statTags.length > 0 ? `<div class="bench-stats-mini">${statTags.map(t => `<span>${t}</span>`).join('')}</div>` : ''}
          </div>
          <div class="card-top-right-btns">
            ${subBtnHtml}
          </div>
        </div>
      `;
    },

    renderTeamColumnHtml(teamPlayers, teamSide) {
      const starters = teamPlayers.filter(p => !p.isBench);
      const bench = teamPlayers.filter(p => p.isBench);
      const hasBench = bench.length > 0;

      let subBannerHtml = '';
      if (SubMode.active && SubMode.team === teamSide) {
        const src = State.players.find(p => p.id === SubMode.sourcePlayerId);
        if (src) {
          const guide = SubMode.sourceIsBench
            ? `🔼 [IN] ${src.name}(${src.number}번) 투입 → 나갈 출전 선수의 [이 선수와 교체]를 누르세요`
            : `🔽 [OUT] ${src.name}(${src.number}번) 교체 → 들어올 후보 선수의 [이 선수 투입]을 누르세요`;
          subBannerHtml = `
            <div class="sub-active-banner">
              <span>${guide}</span>
              <button type="button" data-cancel-sub="1">취소</button>
            </div>
          `;
        }
      }

      const activeHtml = `
        <div class="lineup-zone-header active-zone">
          <span>🟢 출전 중 (필드 ${starters.length}명 · 전광판 표출)</span>
          <span style="font-size:10.5px; font-weight:600; opacity:0.85;">이름 클릭 → 등번호 설정</span>
        </div>
        ${starters.map(p => this.createPlayerRowHtml(p, hasBench)).join('')}
      `;

      const benchHtml = `
        <div class="lineup-zone-header bench-zone">
          <span>🪑 후보 선수 (벤치 ${bench.length}명)</span>
          <span style="font-size:10.5px; font-weight:600; opacity:0.85;">${hasBench ? '투입 버튼 → 2터치 즉시 교체' : '후보 없음'}</span>
        </div>
        <div class="bench-players-stack">
          ${hasBench
          ? bench.map(p => this.createBenchRowHtml(p)).join('')
          : '<div style="font-size:11.5px; color:#94a3b8; text-align:center; padding:0.4rem;">등록된 후보 선수가 없습니다. 우측 상단 [+ 선수 추가]로 추가할 수 있습니다.</div>'
        }
        </div>
      `;

      return subBannerHtml + activeHtml + benchHtml;
    },

    render() {
      const badge = document.getElementById('gameStatusBadge');
      const endBtn = document.getElementById('endMatchBtn');
      const locked = isCurrentMatchLocked();
      if (locked) {
        State.isMatchEnded = true;
        badge.textContent = `🔒 ${State.matchLabel} · 경기 종료 확정됨`;
        badge.classList.add('ended');
        endBtn.textContent = '🔓 확정 해제 (결과 수정)';
        endBtn.disabled = false;
        endBtn.style.opacity = '';
        endBtn.style.cursor = 'pointer';
        endBtn.style.background = '#d97706';
        endBtn.style.borderColor = '#b45309';
        endBtn.title = '클릭하여 경기 종료 확정을 해제하고 결과를 수정할 수 있습니다';
      } else {
        badge.textContent = `⚽ ${State.matchLabel} · ${getPeriodLabelKo(State.timer.period)}`;
        badge.classList.remove('ended');
        endBtn.textContent = '🏁 경기 종료 확정';
        endBtn.disabled = false;
        endBtn.style.opacity = '';
        endBtn.style.cursor = '';
        endBtn.style.background = '';
        endBtn.style.borderColor = '';
        endBtn.title = '경기 종료 시 대진표 및 학생 전광판에 최종 결과 반영';
      }

      // 경기 종료 확정 시 타이머·선수추가·초기화 버튼 잠금 (확정 해제 시 즉시 재활성화)
      ['startTimerBtn', 'pauseTimerBtn', 'resetTimerBtn', 'add30SecBtn', 'add1MinBtn', 'addPlayer1Btn', 'addPlayer2Btn', 'newMatchSessionBtn'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        if (locked) {
          el.disabled = true;
          el.style.opacity = '0.5';
          el.style.cursor = 'not-allowed';
        } else {
          if (id === 'startTimerBtn') el.disabled = Boolean(State.timer.isRunning);
          else if (id === 'pauseTimerBtn') el.disabled = !State.timer.isRunning;
          else el.disabled = false;
          el.style.opacity = '';
          el.style.cursor = '';
        }
      });
      document.querySelectorAll('.period-tab-btn').forEach(btn => {
        btn.disabled = locked;
        btn.style.opacity = locked ? '0.5' : '';
      });

      document.getElementById('team1NameInput').value = State.team1Name;
      document.getElementById('team2NameInput').value = State.team2Name;
      document.getElementById('team1TitleDisplay').textContent = State.team1Name;
      document.getElementById('team2TitleDisplay').textContent = State.team2Name;

      let score1 = 0, fouls1 = 0, red1 = 0;
      let score2 = 0, fouls2 = 0, red2 = 0;

      State.players.forEach(p => {
        if (p.team === '1') {
          score1 += (p.goals || 0);
          fouls1 += (p.fouls || 0);
          red1 += (p.redCards || 0);
        } else {
          score2 += (p.goals || 0);
          fouls2 += (p.fouls || 0);
          red2 += (p.redCards || 0);
        }
      });

      document.getElementById('team1Score').textContent = score1;
      document.getElementById('team2Score').textContent = score2;
      document.getElementById('team1TotalFouls').textContent = fouls1;
      document.getElementById('team2TotalFouls').textContent = fouls2;
      document.getElementById('team1TotalRed').textContent = red1;
      document.getElementById('team2TotalRed').textContent = red2;

      const s1Disp = document.getElementById('team1ShotsDisplay');
      const s2Disp = document.getElementById('team2ShotsDisplay');
      if (s1Disp) s1Disp.textContent = State.team1Shots || 0;
      if (s2Disp) s2Disp.textContent = State.team2Shots || 0;

      const team1Players = State.players.filter(p => p.team === '1');
      const team2Players = State.players.filter(p => p.team === '2');

      const t1Starters = team1Players.filter(p => !p.isBench).length;
      const t1Bench = team1Players.filter(p => p.isBench).length;
      const t2Starters = team2Players.filter(p => !p.isBench).length;
      const t2Bench = team2Players.filter(p => p.isBench).length;

      document.getElementById('team1CountBadge').textContent = `출전 ${t1Starters} · 후보 ${t1Bench}`;
      document.getElementById('team2CountBadge').textContent = `출전 ${t2Starters} · 후보 ${t2Bench}`;

      document.getElementById('team1PlayersList').innerHTML = this.renderTeamColumnHtml(team1Players, '1');
      document.getElementById('team2PlayersList').innerHTML = this.renderTeamColumnHtml(team2Players, '2');

      // 종료 확정된 경기는 모든 선수 기록 버튼 비활성화
      if (locked) {
        document.querySelectorAll('#team1PlayersList button, #team2PlayersList button').forEach(btn => {
          btn.disabled = true;
          btn.style.opacity = '0.55';
          btn.style.cursor = 'not-allowed';
        });
      }
    }
  };

  // 초기 로드
  document.addEventListener('DOMContentLoaded', () => {
    TournamentBridge.load();
    const existing = loadState();
    State.initSession(existing);

    TimerModule.init();
    OperatorManager.init();
    renderMatchSelector();

    // URL 파라미터 (?matchId=M_M1 등)가 지정된 경우 해당 경기로 바로 전환
    const urlParams = new URLSearchParams(window.location.search);
    const requestedMatchId = urlParams.get('matchId');
    if (requestedMatchId && TOURNAMENT_MATCH_SLOTS.some(s => s.matchId === requestedMatchId)) {
      selectTournamentMatch(requestedMatchId);
    } else if (!existing) {
      // 최초 접속 시 로컬 화면만 M_M1으로 초기화 (클라우드 덮어쓰기 절대 금지 → 타 태블릿과 충돌 방지)
      selectTournamentMatch('M_M1', false, false);
    }

    // 대진표가 확정 고정되면 현재 경기 팀명/로스터도 확정 대진으로 즉시 동기화
    // 초기 로드 및 원격 동기화 시에는 클라우드로 재푸시하지 않음 (태블릿 3대 동시 접속 충돌 방지)
    function syncActiveMatchWithLockedBracket(allowCloudPush = false) {
      TournamentBridge.load();
      renderMatchSelector();
      if (!TournamentBridge.isBracketLocked()) return;

      const info = TournamentBridge.getMatchInfo(State.activeMatchId);
      if (!info.isAssigned) return;

      const isDummyRoster = (State.players || []).length === 0 || (State.players || []).every(p => /^선수\s*\d+$/.test(String(p.name || '').trim()));
      const hasRealRosterAvailable = Boolean(
        (info.teamA && ((info.teamA.rosterPlayers && info.teamA.rosterPlayers.length > 0) || (info.teamA.players && info.teamA.players.length > 0))) ||
        (info.teamB && ((info.teamB.rosterPlayers && info.teamB.rosterPlayers.length > 0) || (info.teamB.players && info.teamB.players.length > 0)))
      );
      const teamMismatch = (State.team1Id !== info.teamAId || State.team2Id !== info.teamBId || State.team1Name !== info.teamAName || State.team2Name !== info.teamBName);

      if (teamMismatch || (isDummyRoster && hasRealRosterAvailable)) {
        const hasAnyStats = (State.players || []).some(p => (p.goals || 0) > 0 || (p.assists || 0) > 0 || (p.fouls || 0) > 0);
        const nameChanged = (State.team1Name !== info.teamAName || State.team2Name !== info.teamBName);
        State.team1Id = info.teamAId;
        State.team2Id = info.teamBId;
        State.team1Name = info.teamAName;
        State.team2Name = info.teamBName;
        // 대진 팀 자체가 바뀌었거나 아직 기록이 없으면 새 팀의 구글시트 선수 명단으로 즉시 교체 (등번호 영구 유지)
        if (nameChanged || !hasAnyStats) {
          State.players = buildPlayersFromTournamentTeams(info.teamA, info.teamB);
          MatchArchive.saveMatch(State.activeMatchId, buildStateData());
        }
        OperatorManager.render();
        saveState(allowCloudPush, false);
      }

      // 대진표 확정/확정해제 상태가 원격에서 변경되었으면 운영원 잠금 상태도 즉시 동기화
      const remoteEnded = info.status === '확정';
      if (State.isMatchEnded !== remoteEnded) {
        State.isMatchEnded = remoteEnded;
        MatchArchive.saveMatch(State.activeMatchId, buildStateData());
        OperatorManager.render();
      }
    }

    syncActiveMatchWithLockedBracket(false);

    // =========================================================================
    // 구글시트 선수 명단 실시간 자동 연동 (대진표는 고정 유지 · 학생 이름만 시트 수정 즉시 반영)
    // =========================================================================
    const SheetRosterLiveSync = {
      isFetching: false,
      normName(s) {
        return String(s || '').replace(/\s+/g, '').toLowerCase();
      },
      extractRosterFromRow(row) {
        const keys = Object.keys(row || {});
        const players = [];
        for (let slot = 1; slot <= 10; slot++) {
          const slotRegex = new RegExp(`^(?!.*대표).*선수\\s*0?${slot}(?:\\b|[^0-9]|$)`, 'i');
          const matchedKeys = keys.filter(k => slotRegex.test(k.trim()));
          if (matchedKeys.length === 0) continue;

          let playerName = '';
          let studentNum = '';
          for (const k of matchedKeys) {
            const val = String(row[k] ?? '').trim();
            if (!val) continue;
            if (/학번|번호|id/i.test(k) && !/이름|성명/i.test(k)) {
              studentNum = val;
            } else {
              const numMatch = val.match(/(\d{4,6})/);
              if (numMatch) {
                studentNum = studentNum || numMatch[1];
                const cleanedName = val
                  .replace(numMatch[1], '')
                  .replace(/[()[\]\-\/,:]/g, ' ')
                  .replace(/\s+/g, ' ')
                  .trim();
                playerName = cleanedName ? `${numMatch[1]} ${cleanedName}` : val;
              } else {
                playerName = val.replace(/\s+/g, ' ').trim();
              }
            }
          }
          if (playerName) {
            const cleanDisplay = playerName.replace(/<[^>]*>?/gm, '').trim();
            if (!players.some(p => p.name === cleanDisplay)) {
              players.push({
                slotNumber: players.length + 1,
                number: players.length + 1,
                name: cleanDisplay,
                studentNum: studentNum || '-'
              });
            }
          }
        }
        return players;
      },
      async syncNow() {
        if (this.isFetching) return;
        this.isFetching = true;
        try {
          const res = await fetch(`/api/sheet?t=${Date.now()}`, { cache: 'no-store' });
          if (!res.ok) return;
          const json = await res.json();
          if (!json || !json.success || !Array.isArray(json.rows) || json.rows.length === 0) return;

          const teamRosterMap = new Map();
          json.rows.forEach(row => {
            const keys = Object.keys(row || {});
            const teamKey = keys.find(k => k.replace(/\s+/g, '').includes('팀이름')) || keys.find(k => k.includes('팀'));
            const tName = teamKey ? String(row[teamKey] || '').trim() : '';
            if (!tName) return;
            const roster = this.extractRosterFromRow(row);
            if (roster.length > 0) {
              teamRosterMap.set(this.normName(tName), roster);
            }
          });
          if (teamRosterMap.size === 0) return;

          // 1) 로컬 토너먼트 캐시의 각 팀 rosterPlayers를 최신 시트 명단으로 갱신 (대진 매치업은 그대로 유지)
          TournamentBridge.load();
          if (TournamentBridge.data && Array.isArray(TournamentBridge.data.teams)) {
            let trnChanged = false;
            TournamentBridge.data.teams.forEach(t => {
              const fresh = teamRosterMap.get(this.normName(t.teamName));
              if (fresh && fresh.length > 0) {
                const prevSig = JSON.stringify((t.rosterPlayers || []).map(p => p.name));
                const nextSig = JSON.stringify(fresh.map(p => p.name));
                if (prevSig !== nextSig) {
                  t.rosterPlayers = fresh;
                  trnChanged = true;
                }
              }
            });
            if (trnChanged) {
              TournamentBridge.data.maleTeams = TournamentBridge.data.teams;
              try {
                localStorage.setItem(TOURNAMENT_STORAGE_KEY, JSON.stringify(TournamentBridge.data));
              } catch (_) { }
            }
          }

          // 2) 현재 화면에 열려 있는 경기(team1 / team2)의 선수 명단을 제자리(in-place)에서 동기화
          // - 교체된 출전(5명)/후보(2명) 위치·등번호·기록을 절대 흔들지 않고 바뀐 이름/학번만 정확히 수정
          let activeChanged = false;
          const syncSide = (teamSide, teamName) => {
            const freshRoster = teamRosterMap.get(this.normName(teamName));
            if (!freshRoster || freshRoster.length === 0) return;

            const freshList = freshRoster.slice(0, 8);
            const currentSidePlayers = (State.players || []).filter(p => p.team === teamSide);
            if (currentSidePlayers.length === 0) return;

            const usedFreshIdx = new Set();
            const matchedFreshForCurrent = new Array(currentSidePlayers.length).fill(null);

            // 1단계: 정확히 같은 이름 매칭
            currentSidePlayers.forEach((p, ci) => {
              const fi = freshList.findIndex((rp, idx) => !usedFreshIdx.has(idx) && rp.name === p.name);
              if (fi !== -1) {
                usedFreshIdx.add(fi);
                matchedFreshForCurrent[ci] = freshList[fi];
              }
            });

            // 2단계: 학번이 같은 선수 매칭 (예: '10110 김규민' -> '10110 박규민' 성/이름 수정)
            currentSidePlayers.forEach((p, ci) => {
              if (matchedFreshForCurrent[ci]) return;
              const pSnum = p.studentNum && p.studentNum !== '-' ? String(p.studentNum).trim() : '';
              if (!pSnum) return;
              const fi = freshList.findIndex((rp, idx) => !usedFreshIdx.has(idx) && rp.studentNum && String(rp.studentNum).trim() === pSnum);
              if (fi !== -1) {
                usedFreshIdx.add(fi);
                matchedFreshForCurrent[ci] = freshList[fi];
              }
            });

            // 3단계: 남은 미매칭 선수끼리 1:1 매칭 (학번까지 함께 수정된 경우 제자리 교체)
            currentSidePlayers.forEach((p, ci) => {
              if (matchedFreshForCurrent[ci]) return;
              const fi = freshList.findIndex((rp, idx) => !usedFreshIdx.has(idx));
              if (fi !== -1) {
                usedFreshIdx.add(fi);
                matchedFreshForCurrent[ci] = freshList[fi];
              }
            });

            // 매칭된 이름/학번을 제자리에서 갱신 (출전/후보 상태, 등번호, 기록 100% 보존!)
            currentSidePlayers.forEach((p, ci) => {
              const rp = matchedFreshForCurrent[ci];
              if (!rp) return;
              const nextName = rp.name;
              const nextSnum = rp.studentNum || '-';
              if (p.name !== nextName || (p.studentNum || '-') !== nextSnum) {
                const oldName = p.name;
                p.name = nextName;
                p.studentNum = nextSnum;
                // 기존 등번호 레지스트리도 새 이름으로 이관하여 등번호 유지
                if (typeof p.number === 'number' && p.number > 0) {
                  JerseyRegistry.set(teamName, nextName, p.number);
                  p.numberUpdatedAt = Date.now();
                } else {
                  const prevReg = JerseyRegistry.get(teamName, oldName);
                  if (prevReg) {
                    JerseyRegistry.set(teamName, nextName, prevReg.number);
                    p.number = prevReg.number;
                    p.numberUpdatedAt = Date.now();
                  }
                }
                activeChanged = true;
              }
            });

            // 시트에 새로 추가된 선수가 있으면 후보(벤치)로 추가
            freshList.forEach((rp, idx) => {
              if (usedFreshIdx.has(idx)) return;
              const savedJersey = JerseyRegistry.get(teamName, rp.name);
              const starterCount = State.players.filter(p => p.team === teamSide && !p.isBench).length;
              State.players.push({
                id: `t${teamSide}_p${State.players.length + 1}_${Date.now()}_${idx}`,
                name: rp.name,
                studentNum: rp.studentNum || '-',
                number: savedJersey ? savedJersey.number : (rp.number || rp.slotNumber || (idx + 1)),
                numberUpdatedAt: savedJersey ? savedJersey.updatedAt : 0,
                team: teamSide,
                goals: 0,
                assists: 0,
                fouls: 0,
                redCards: 0,
                isBanned: false,
                isBench: starterCount >= 5
              });
              activeChanged = true;
            });
          };

          syncSide('1', State.team1Name);
          syncSide('2', State.team2Name);

          if (activeChanged) {
            normalizeTeamBenchFlags(State.players);
            MatchArchive.saveMatch(State.activeMatchId, buildStateData());
            OperatorManager.render();
            // 이름/학번이 실제로 수정된 경우 클라우드에도 반영 (출전/후보·등번호·기록은 그대로 유지됨)
            saveState(true, true);
          }
        } catch (_) {
          // 일시적 네트워크 오류 무시 후 다음 15초 주기에 자동 재시도
        } finally {
          this.isFetching = false;
        }
      }
    };

    SheetRosterLiveSync.syncNow();
    setInterval(() => {
      if (!document.hidden) SheetRosterLiveSync.syncNow();
    }, 15000);

    // 1. 동일 기기 브로드캐스트 수신
    SyncBus.listen((msg) => {
      if (!msg) return;
      if (msg.type === 'TOURNAMENT_UPDATE' || msg.type === 'TOURNAMENT_LOCKED' || msg.type === 'MATCH_CONFIRMED_EVENT') {
        syncActiveMatchWithLockedBracket();
      }
    });

    // 2. 타 창 스토리지 변경 리스너
    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY) {
        const updated = loadState();
        if (updated) {
          State.initSession(updated);
          OperatorManager.render();
          TimerModule.syncFromRemote();
          renderMatchSelector();
        }
      } else if (e.key === TOURNAMENT_STORAGE_KEY) {
        syncActiveMatchWithLockedBracket();
      }
    });

    // 3. 크로스 디바이스 클라우드 실시간 동기화
    if (window.FutsalCloudSync) {
      window.FutsalCloudSync.init({
        role: 'match',
        theme: 'light',
        onMatchUpdate(remoteMatch) {
          State.initSession(remoteMatch);
          OperatorManager.render();
          TimerModule.syncFromRemote();
          renderMatchSelector();
        },
        onTournamentUpdate() {
          syncActiveMatchWithLockedBracket();
        }
      });
    }
  });
})();
