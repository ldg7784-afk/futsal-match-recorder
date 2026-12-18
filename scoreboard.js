/**
 * 학교폭력예방 풋살대회 전광판 (scoreboard.js)
 * 중계 스타일 전광판 렌더링 엔진
 * 1. 1920x1080 뷰포트 자동 스케일러
 * 2. 실시간 동기화 (BroadcastChannel + localStorage + 클라우드 + 150ms 루프)
 * 3. 점수 · 타이머 · 경기 구간(전반/휴식/후반/종료) 표시
 * 4. 선발 5인 + 후보 명단, 골 · 도움 · 파울 · 퇴장
 * 5. 볼 점유율, 득점자별 골 넣은 분 표시
 * 6. 골: 코트 안 골 배너(등번호 · 이름 · 분) + 득점자 줄 강조
 * 7. 경기 종료: 코트 안에 최종 결과 · 통계 · MVP
 * 8. 학교폭력예방 한마디: QR에서 공이 날아가 카드가 코트 위에 뜸
 *
 * 미리보기: scoreboard.html?demo=goal | end | halftime | paused | notes
 * (데모는 화면에서만 동작하고 localStorage 경기 데이터를 건드리지 않습니다)
 */

(function () {
  'use strict';

  const MATCH_STORAGE_KEY = 'futsal_shared_match_state';
  const POSSESSION_STORAGE_KEY = 'futsal_possession_data';
  const GOAL_MARKS_KEY = 'futsal_scoreboard_goal_marks';
  const GOAL_SHOW_MS = 5200;

  const DEMO = new URLSearchParams(location.search).get('demo');

  const SyncBus = {
    channel: typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('futsal_sync_bus') : null,
    listen(handler) {
      if (this.channel) {
        this.channel.onmessage = (event) => {
          if (event && event.data) handler(event.data);
        };
      }
    }
  };

  const ScoreboardRuntime = {
    matchData: null,
    previousPlayers: {},
    previousScore1: 0,
    previousScore2: 0,
    hasInitializedBaseline: false,
    timerAnchor: null,
    possAnchor: null,
    isGoalAlertActive: false,
    goalTimeoutId: null,
    scorerHighlightId: null,
    lastTimelinePos: 0,
    dismissedEndedFor: null
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // =========================================================================
  // 1. 1920x1080 스케일러
  // =========================================================================
  function initViewportScaler() {
    const scaler = document.getElementById('viewportScaler');
    if (!scaler) return;
    function applyScale() {
      const scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
      scaler.style.transform = `translate(-50%, -50%) scale(${scale})`;
    }
    window.addEventListener('resize', applyScale);
    window.addEventListener('orientationchange', applyScale);
    applyScale();
  }

  // =========================================================================
  // 2. 현재 시각
  // =========================================================================
  function updateRibbonTime() {
    const el = document.getElementById('ribbonCurrentTime');
    if (!el) return;
    const now = new Date();
    el.textContent = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  }

  // =========================================================================
  // 3. 점유율
  // =========================================================================
  function getPossessionRatio(possData) {
    if (!possData) return { pct1: 50, pct2: 50 };
    let t1 = possData.team1Ms || 0;
    let t2 = possData.team2Ms || 0;

    const anchor = ScoreboardRuntime.possAnchor;
    if (possData.activeTeam && anchor && anchor.activeTeam === possData.activeTeam) {
      const elapsed = Math.min(20000, Math.max(0, Date.now() - anchor.receivedAt));
      if (possData.activeTeam === '1') t1 = anchor.team1Ms + elapsed;
      else if (possData.activeTeam === '2') t2 = anchor.team2Ms + elapsed;
    }

    const sum = t1 + t2;
    if (sum === 0) return { pct1: 50, pct2: 50 };
    const pct1 = Math.round((t1 / sum) * 100);
    return { pct1, pct2: 100 - pct1 };
  }

  // =========================================================================
  // 4. 시간축 위치 (전반 0~0.5, 휴식 0.5, 후반 0.5~1)
  // =========================================================================
  function getTimelinePos(match, rem) {
    if (match.isMatchEnded) return 1;
    const dur = match.timer?.durationSeconds || 450;
    const period = match.timer?.period || 'first_half';
    const ratio = Math.min(1, Math.max(0, (dur - rem) / dur));
    if (period === 'first_half') return ratio * 0.5;
    if (period === 'halftime') return 0.5;
    if (period === 'second_half') return 0.5 + ratio * 0.5;
    return 0;
  }

  function loadGoalMarks(matchId) {
    try {
      const all = JSON.parse(localStorage.getItem(GOAL_MARKS_KEY) || '{}');
      return Array.isArray(all[matchId]) ? all[matchId] : [];
    } catch (_) {
      return [];
    }
  }

  function saveGoalMark(matchId, mark) {
    if (DEMO) {
      demoGoalMarks.push(mark);
      return;
    }
    try {
      const all = JSON.parse(localStorage.getItem(GOAL_MARKS_KEY) || '{}');
      const list = Array.isArray(all[matchId]) ? all[matchId] : [];
      list.push(mark);
      all[matchId] = list.slice(-40);
      localStorage.setItem(GOAL_MARKS_KEY, JSON.stringify(all));
    } catch (_) { /* 저장 실패는 화면 표시에 영향 없음 */ }
  }

  // =========================================================================
  // 5. 골 감지 및 코트 안 골 배너
  // =========================================================================
  function checkForNewGoal(newMatch) {
    if (!newMatch || !newMatch.players) return;

    let totalScore1 = 0;
    let totalScore2 = 0;
    let scoredPlayer = null;
    let scoredTeam = null;

    newMatch.players.forEach(p => {
      const g = p.goals || 0;
      if (p.team === '1') totalScore1 += g;
      else totalScore2 += g;

      const prev = ScoreboardRuntime.previousPlayers[p.id];
      if (prev && g > prev.goals) {
        scoredPlayer = p;
        scoredTeam = p.team;
      }
      ScoreboardRuntime.previousPlayers[p.id] = { goals: g, assists: p.assists || 0 };
    });

    if (!ScoreboardRuntime.hasInitializedBaseline) {
      ScoreboardRuntime.previousScore1 = totalScore1;
      ScoreboardRuntime.previousScore2 = totalScore2;
      ScoreboardRuntime.hasInitializedBaseline = true;
      return;
    }

    const scoreIncreased = (totalScore1 > ScoreboardRuntime.previousScore1) || (totalScore2 > ScoreboardRuntime.previousScore2);

    if (scoreIncreased && scoredPlayer) {
      const matchId = newMatch.activeMatchId || 'default';
      saveGoalMark(matchId, {
        pos: ScoreboardRuntime.lastTimelinePos,
        team: scoredTeam,
        playerId: scoredPlayer.id,
        minute: ScoreboardRuntime.lastMinute,
        period: ScoreboardRuntime.lastPeriodLabel
      });

      if (!ScoreboardRuntime.isGoalAlertActive) {
        const sameTeamPlayers = newMatch.players.filter(p => p.team === scoredTeam && p.id !== scoredPlayer.id);
        const assistCandidate = sameTeamPlayers.find(p => (p.assists || 0) > 0);
        const teamName = scoredTeam === '1' ? (newMatch.team1Name || '1팀 (블루)') : (newMatch.team2Name || '2팀 (오렌지)');
        triggerGoalCelebration(scoredPlayer, assistCandidate, teamName, scoredTeam);
      }
    }

    ScoreboardRuntime.previousScore1 = totalScore1;
    ScoreboardRuntime.previousScore2 = totalScore2;
  }

  function triggerGoalCelebration(player, assistPlayer, teamName, teamNum) {
    const overlay = document.getElementById('goalAlertOverlay');
    const pitch = document.getElementById('pitch');
    if (!overlay) return;
    ScoreboardRuntime.isGoalAlertActive = true;

    document.getElementById('goalPlayerJersey').textContent = player.number ?? '';
    document.getElementById('goalPlayerName').textContent = player.name || '';
    document.getElementById('goalPlayerStudentNum').textContent =
      player.studentNum && player.studentNum !== '-' ? `${player.studentNum} ·` : '';
    document.getElementById('goalPlayerCountBadge').textContent = `대회 ${player.goals || 1}번째 골`;
    document.getElementById('goalTeamName').textContent = teamName;
    document.getElementById('goalTeamBadge').dataset.team = teamNum;
    document.getElementById('goalMinute').textContent = `${ScoreboardRuntime.lastMinute || 1}'`;
    document.getElementById('goalPeriod').textContent = ScoreboardRuntime.lastPeriodLabel || '';

    const assistBar = document.getElementById('goalAssistBar');
    if (assistPlayer) {
      assistBar.style.display = '';
      document.getElementById('goalAssistName').textContent = assistPlayer.name;
    } else {
      assistBar.style.display = 'none';
    }

    ScoreboardRuntime.scorerHighlightId = player.id;
    overlay.classList.remove('hidden');
    if (pitch) pitch.classList.add('is-goal');

    if (ScoreboardRuntime.goalTimeoutId) clearTimeout(ScoreboardRuntime.goalTimeoutId);
    ScoreboardRuntime.goalTimeoutId = setTimeout(() => {
      overlay.classList.add('hidden');
      if (pitch) pitch.classList.remove('is-goal');
      ScoreboardRuntime.isGoalAlertActive = false;
    }, GOAL_SHOW_MS);

    // 득점자 줄 강조는 조금 더 오래 남김
    setTimeout(() => {
      if (ScoreboardRuntime.scorerHighlightId === player.id) ScoreboardRuntime.scorerHighlightId = null;
    }, GOAL_SHOW_MS + 4000);
  }

  // =========================================================================
  // 6. 경기 MVP 계산
  // =========================================================================
  function calculateMatchMVP(players, t1Name, t2Name) {
    if (!players || players.length === 0) return null;
    let bestPlayer = null;
    let highestRating = -999;

    players.forEach(p => {
      const goals = p.goals || 0;
      const assists = p.assists || 0;
      const fouls = p.fouls || 0;
      const isEjected = (fouls >= 2) || (p.redCards > 0) || p.isBanned;
      // 기본 6.0 + 골×2.0 + 도움×1.2 − 파울×0.3, 퇴장 −3.0
      let rating = 6.0 + (goals * 2.0) + (assists * 1.2) - (fouls * 0.3);
      if (isEjected) rating -= 3.0;
      if (rating > highestRating) {
        highestRating = rating;
        bestPlayer = {
          ...p,
          rating: Math.min(10.0, Math.max(6.0, rating)).toFixed(1),
          teamName: p.team === '1' ? t1Name : t2Name
        };
      }
    });
    return bestPlayer;
  }

  const INITIAL_PLAYERS = [
    { id: "p1", name: "김민준", studentNum: "10101", number: 1, team: "1", goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false },
    { id: "p2", name: "이서준", studentNum: "10102", number: 7, team: "1", goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false },
    { id: "p3", name: "박도윤", studentNum: "10103", number: 9, team: "1", goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false },
    { id: "p4", name: "정예준", studentNum: "10104", number: 10, team: "1", goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false },
    { id: "p5", name: "최시우", studentNum: "10105", number: 11, team: "1", goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false },

    { id: "p6", name: "강하준", studentNum: "10201", number: 1, team: "2", goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false },
    { id: "p7", name: "조은우", studentNum: "10202", number: 7, team: "2", goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false },
    { id: "p8", name: "윤지호", studentNum: "10203", number: 8, team: "2", goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false },
    { id: "p9", name: "장유준", studentNum: "10204", number: 10, team: "2", goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false },
    { id: "p10", name: "임선우", studentNum: "10205", number: 18, team: "2", goals: 0, assists: 0, fouls: 0, redCards: 0, isBanned: false }
  ];

  const DEFAULT_MATCH = {
    activeMatchId: 'M_M1',
    matchLabel: '남자부 8강 제1경기',
    roundName: '남자부 8강',
    isFinalMatch: false,
    team1Name: "1팀 (블루)",
    team2Name: "2팀 (오렌지)",
    team1Shots: 0,
    team2Shots: 0,
    isMatchEnded: false,
    timer: { period: 'first_half', durationSeconds: 450, remainingSeconds: 450, isRunning: false },
    players: INITIAL_PLAYERS
  };

  // =========================================================================
  // 데모 (미리보기 전용, 저장소에 쓰지 않음)
  // =========================================================================
  let demoMatch = null;
  let demoPoss = null;
  const demoGoalMarks = [];

  function buildDemo() {
    const players = INITIAL_PLAYERS.map(p => ({ ...p }));
    const byId = id => players.find(p => p.id === id);
    byId('p2').goals = 2; byId('p3').assists = 1; byId('p8').goals = 1; byId('p9').fouls = 1;
    byId('p10').fouls = 2;
    players.push(
      { id: 'b1', name: '한도윤', studentNum: '10106', number: 12, team: '1', isBench: true },
      { id: 'b2', name: '서지안', studentNum: '10107', number: 13, team: '1', isBench: true },
      { id: 'b3', name: '백승우', studentNum: '10108', number: 14, team: '1', isBench: true },
      { id: 'b4', name: '문태오', studentNum: '10206', number: 12, team: '2', isBench: true },
      { id: 'b5', name: '남궁민', studentNum: '10207', number: 13, team: '2', isBench: true },
      { id: 'b6', name: '유건', studentNum: '10208', number: 15, team: '2', isBench: true }
    );
    demoMatch = {
      ...DEFAULT_MATCH,
      team1Name: '2학년 3반 번개',
      team2Name: '1학년 7반 불꽃',
      timer: { period: 'first_half', durationSeconds: 450, remainingSeconds: 312, isRunning: true },
      players
    };
    demoPoss = { team1Ms: 56000, team2Ms: 44000, activeTeam: null };
    demoGoalMarks.push(
      { pos: 0.07, team: '1', playerId: 'p2', minute: 2, period: '전반' },
      { pos: 0.19, team: '2', playerId: 'p8', minute: 3, period: '전반' },
      { pos: 0.27, team: '1', playerId: 'p2', minute: 4, period: '전반' }
    );

    if (DEMO === 'halftime') {
      demoMatch.timer = { period: 'halftime', durationSeconds: 450, remainingSeconds: 42, isRunning: true };
    } else if (DEMO === 'paused') {
      demoMatch.timer = { period: 'second_half', durationSeconds: 450, remainingSeconds: 205, isRunning: false };
    } else if (DEMO === 'end') {
      byId('p4').goals = 1;
      demoMatch.timer = { period: 'second_half', durationSeconds: 450, remainingSeconds: 0, isRunning: false };
      demoMatch.isMatchEnded = true;
    } else if (DEMO === 'goal') {
      setTimeout(() => {
        byId('p2').goals = 3;
        demoMatch.timer.remainingSeconds = 288;
        ScoreboardRuntime.timerAnchor = { remaining: 288, isRunning: true, receivedAt: Date.now() };
        renderScoreboard();
      }, 600);
    }
    ScoreboardRuntime.timerAnchor = {
      remaining: demoMatch.timer.remainingSeconds,
      isRunning: demoMatch.timer.isRunning,
      receivedAt: Date.now()
    };
  }

  function readMatch() {
    if (demoMatch) return demoMatch;
    try {
      const raw = localStorage.getItem(MATCH_STORAGE_KEY);
      return raw ? JSON.parse(raw) : DEFAULT_MATCH;
    } catch (_) {
      return DEFAULT_MATCH;
    }
  }

  function readPossession() {
    if (demoPoss) return demoPoss;
    try {
      const raw = localStorage.getItem(POSSESSION_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  // =========================================================================
  // 7. 메인 렌더러
  // =========================================================================
  function setText(id, value) {
    const el = document.getElementById(id);
    if (el && el.textContent !== String(value)) el.textContent = value;
  }

  function setHtml(id, html) {
    const el = document.getElementById(id);
    if (el && el.dataset.html !== html) {
      el.innerHTML = html;
      el.dataset.html = html;
    }
  }

  const PERIOD_LABEL = { first_half: '전반', halftime: '휴식', second_half: '후반' };

  // 팀 이름에서 배지 글자 하나: "2학년 3반 번개" → "번", "1팀 (블루)" → "1"
  // 팀 이름의 마지막 단어: "2학년 3반 번개" → "번개", "1팀 (블루)" → "1팀"
  function shortTeamName(name) {
    const clean = String(name || '').replace(/\(.*?\)/g, '').trim();
    const parts = clean.split(/\s+/).filter(Boolean);
    return parts[parts.length - 1] || clean || '?';
  }

  function crestLetter(name) {
    return shortTeamName(name).charAt(0) || '?';
  }

  function computeRemaining(match) {
    let rem = match.timer?.remainingSeconds ?? 450;
    const anchor = ScoreboardRuntime.timerAnchor;
    if (match.timer?.isRunning && anchor && anchor.isRunning) {
      const elapsedSec = Math.max(0, Math.floor((Date.now() - anchor.receivedAt) / 1000));
      rem = Math.max(0, anchor.remaining - elapsedSec);
    }
    return rem;
  }

  function setTeamTitle(id, name, midThreshold, longThreshold) {
    const el = document.getElementById(id);
    if (!el) return;
    const text = String(name || '').trim();
    if (el.textContent !== text) el.textContent = text;
    const len = text.length;
    el.classList.toggle('is-mid', len >= midThreshold && len < longThreshold);
    el.classList.toggle('is-long', len >= longThreshold);
  }

  function renderScoreboard() {
    const match = readMatch();
    const poss = readPossession();
    ScoreboardRuntime.matchData = match;

    // 골 시점(분·구간) 기록을 위해 시계를 먼저 계산
    const rem = computeRemaining(match);
    const dur = match.timer?.durationSeconds || 450;
    const period = match.timer?.period || 'first_half';
    ScoreboardRuntime.lastTimelinePos = getTimelinePos(match, rem);
    ScoreboardRuntime.lastMinute = Math.min(Math.ceil(dur / 60), Math.floor((dur - rem) / 60) + 1);
    ScoreboardRuntime.lastPeriodLabel = PERIOD_LABEL[period] || '';

    checkForNewGoal(match);

    const t1Name = match.team1Name || '1팀 (블루)';
    const t2Name = match.team2Name || '2팀 (오렌지)';
    setTeamTitle('sbTeam1Name', t1Name, 9, 13);
    setTeamTitle('sbTeam2Name', t2Name, 9, 13);
    setTeamTitle('panelT1Name', t1Name, 7, 12);
    setTeamTitle('panelT2Name', t2Name, 7, 12);

    let score1 = 0, score2 = 0, fouls1 = 0, fouls2 = 0;
    const scorers1 = [];
    const scorers2 = [];
    (match.players || []).forEach(p => {
      const g = p.goals || 0;
      const f = p.fouls || 0;
      const entry = { name: p.name, studentNum: p.studentNum || '-', goals: g };
      if (p.team === '1') {
        score1 += g; fouls1 += f;
        if (g > 0) scorers1.push(entry);
      } else {
        score2 += g; fouls2 += f;
        if (g > 0) scorers2.push(entry);
      }
    });

    setText('sbScore1', score1);
    setText('sbScore2', score2);
    setText('team1TotalGoalsBadge', `${score1}골`);
    setText('team2TotalGoalsBadge', `${score2}골`);
    setText('sbCrest1', crestLetter(t1Name));
    setText('sbCrest2', crestLetter(t2Name));

    // 득점자 줄: 이름 + 골 넣은 분 (기록이 없으면 골 수)
    const marks = DEMO ? demoGoalMarks : loadGoalMarks(match.activeMatchId || 'default');
    const scorerLine = team => (match.players || [])
      .filter(p => p.team === team && (p.goals || 0) > 0)
      .map(p => {
        const mins = marks
          .filter(m => m.playerId === p.id && m.minute)
          .sort((a, b) => a.pos - b.pos)
          .map(m => `${m.minute}'`);
        const detail = mins.length > 0 ? mins.join(' · ') : `${p.goals}골`;
        return `<b>${escapeHtml(p.name)}</b>${escapeHtml(detail)}`;
      })
      .join('<span class="gap"></span>');
    setHtml('sbTeam1QuickScorers', scorerLine('1'));
    setHtml('sbTeam2QuickScorers', scorerLine('2'));

    setText('sbMatchStageTag', match.matchLabel || '남자부 토너먼트');

    setText('sbClock', `${String(Math.floor(rem / 60)).padStart(2, '0')}:${String(rem % 60).padStart(2, '0')}`);
    renderClockState(match, rem);

    // 점유율
    const { pct1, pct2 } = getPossessionRatio(poss);
    setText('statPossVal1', `${pct1}%`);
    setText('statPossVal2', `${pct2}%`);
    document.getElementById('statPossBar1').style.width = `${pct1}%`;
    document.getElementById('statPossBar2').style.width = `${pct2}%`;

    renderPlayerCards(match.players || []);
    renderMatchEnded(match, t1Name, t2Name, score1, score2, pct1, pct2, fouls1, fouls2, scorers1, scorers2);
  }

  // 경기 구간 레일 + 타이머 판 상태
  function renderClockState(match, rem) {
    const core = document.getElementById('sbClockStatus');
    if (!core) return;
    const period = match.timer?.period || 'first_half';
    const running = !!match.timer?.isRunning;

    let state = running ? 'running' : 'paused';
    let label;
    if (match.isMatchEnded) {
      state = 'ended';
      label = '경기 종료';
    } else if (period === 'halftime') {
      state = running ? 'running' : 'paused';
      label = running ? '쉬는 시간' : '쉬는 시간 · 대기';
    } else if (period === 'second_half') {
      label = running ? '후반전 진행 중' : '후반전 · 일시정지';
    } else {
      label = running ? '전반전 진행 중' : '전반전 · 일시정지';
    }

    // 상태 점 색: 진행(초록) / 일시정지(회색) / 휴식(노랑) / 종료(빨강)
    const board = document.getElementById('board');
    const dotState = state === 'ended' ? 'ended' : period === 'halftime' ? 'halftime' : state;
    if (board && board.dataset.clockState !== dotState) board.dataset.clockState = dotState;

    if (core.dataset.state !== state) core.dataset.state = state;
    if (core.dataset.period !== period) core.dataset.period = period;
    core.classList.toggle('is-last-minute', !match.isMatchEnded && period !== 'halftime' && running && rem <= 60);
    setText('sbClockStatusText', label);

    const order = ['first_half', 'halftime', 'second_half'];
    const nowIdx = match.isMatchEnded ? order.length : Math.max(0, order.indexOf(period));
    core.querySelectorAll('[data-period-step]').forEach(li => {
      const idx = order.indexOf(li.dataset.periodStep);
      li.classList.toggle('is-now', idx === nowIdx);
      li.classList.toggle('is-done', idx < nowIdx);
    });
  }

  // =========================================================================
  // 8. 선수 명단 (선발 5인 + 후보)
  // =========================================================================
  function renderPlayerCards(players) {
    ['1', '2'].forEach(team => {
      const all = players.filter(p => p.team === team);
      const active = all.filter(p => !p.isBench);
      const starters = (active.length > 0 ? active : all).slice(0, 5);
      const starterIds = new Set(starters.map(p => p.id));
      const bench = all.filter(p => !starterIds.has(p.id));

      setHtml(`team${team}ProfileList`, starters.map(createPlayerRowHtml).join(''));
      setHtml(`team${team}BenchList`, bench.length > 0
        ? bench.map(p => `<li><b>${escapeHtml(p.number)}</b>${escapeHtml(p.name)}</li>`).join('')
        : '<li class="bench-empty">없음</li>');
    });
  }

  function createPlayerRowHtml(p) {
    const isEjected = (p.fouls >= 2) || (p.redCards > 0) || p.isBanned;
    const hasRealStudentNum = p.studentNum && p.studentNum !== '-' && !String(p.name || '').includes(String(p.studentNum));

    const sub = [];
    if (p.goals > 0) sub.push(`<span class="tag">골 ${p.goals}</span>`);
    if (p.assists > 0) sub.push(`<span class="tag">도움 ${p.assists}</span>`);
    if (hasRealStudentNum) sub.push(`<span>${escapeHtml(p.studentNum)}</span>`);
    if (p.fouls > 0 && !isEjected) sub.push(`<i class="card-icon is-yellow"></i><span>파울 ${p.fouls}</span>`);
    if (isEjected) sub.push(`<i class="card-icon is-red"></i><span>퇴장</span>`);

    const classes = ['player-row'];
    if (isEjected) classes.push('is-out');
    if (ScoreboardRuntime.scorerHighlightId && ScoreboardRuntime.scorerHighlightId === p.id) classes.push('is-scorer');

    const nameStr = String(p.name || '').trim();
    const isLongName = nameStr.length >= 11;
    return `<li class="${classes.join(' ')}"><span class="player-no">${escapeHtml(p.number)}</span><div class="player-text"><p class="player-name${isLongName ? ' is-long' : ''}">${escapeHtml(nameStr)}</p>${sub.length ? `<p class="player-sub">${sub.join('')}</p>` : ''}</div></li>`;
  }

  // =========================================================================
  // 9. 경기 종료 판서 (코트 안)
  // =========================================================================
  function renderMatchEnded(match, t1Name, t2Name, s1, s2, pct1, pct2, f1, f2, sc1, sc2) {
    const layer = document.getElementById('matchEndedModal');
    const matchId = match.activeMatchId || 'default';
    if (!match.isMatchEnded || ScoreboardRuntime.dismissedEndedFor === matchId) {
      layer.classList.add('hidden');
      if (!match.isMatchEnded) ScoreboardRuntime.dismissedEndedFor = null;
      return;
    }
    layer.classList.remove('hidden');

    setText('modalTournamentMatchTitle', `${match.matchLabel || '학교폭력예방 풋살대회'} · 경기 종료`);
    setText('modalTeam1Name', t1Name);
    setText('modalTeam2Name', t2Name);
    setText('modalTeam1Score', s1);
    setText('modalTeam2Score', s2);
    setText('tableT1Head', t1Name);
    setText('tableT2Head', t2Name);

    const scorerHtml = list => list.length > 0
      ? list.map(g => `<li><b>${escapeHtml(g.name)}</b>${g.goals}골</li>`).join('')
      : '<li class="no-record">득점 없음</li>';
    const ul1 = document.getElementById('modalTeam1Scorers');
    const ul2 = document.getElementById('modalTeam2Scorers');
    const h1 = scorerHtml(sc1);
    const h2 = scorerHtml(sc2);
    if (ul1.innerHTML !== h1) ul1.innerHTML = h1;
    if (ul2.innerHTML !== h2) ul2.innerHTML = h2;

    setText('finalPossession1', `${pct1}%`);
    setText('finalPossession2', `${pct2}%`);
    setText('finalFouls1', `${f1}회`);
    setText('finalFouls2', `${f2}회`);

    const mvp = calculateMatchMVP(match.players || [], t1Name, t2Name);
    if (mvp) {
      setText('mvpJerseyNum', mvp.number ?? '');
      setText('mvpPlayerName', mvp.name);
      setText('mvpStudentNum', mvp.studentNum && mvp.studentNum !== '-' ? mvp.studentNum : '');
      setText('mvpTeamName', mvp.teamName);
      setText('mvpGoalsText', `${mvp.goals || 0}골`);
      setText('mvpAssistsText', `${mvp.assists || 0}도움`);
      setText('mvpRatingText', `평점 ${mvp.rating}`);
    }
  }

  // =========================================================================
  // 초기화
  // =========================================================================
  document.addEventListener('DOMContentLoaded', () => {
    initViewportScaler();
    updateRibbonTime();
    setInterval(updateRibbonTime, 1000);

    if (DEMO) {
      if (new URLSearchParams(location.search).get('still') === '1') document.body.classList.add('is-still');
      buildDemo();
    }
    renderScoreboard();

    if (!DEMO) {
      SyncBus.listen((msg) => {
        if (msg && msg.type === 'MATCH_UPDATE' && msg.data && msg.data.timer) {
          ScoreboardRuntime.timerAnchor = {
            remaining: msg.data.timer.remainingSeconds ?? 900,
            isRunning: !!msg.data.timer.isRunning,
            receivedAt: Date.now()
          };
        } else if (msg && msg.type === 'POSSESSION_UPDATE' && msg.data) {
          ScoreboardRuntime.possAnchor = {
            team1Ms: msg.data.team1Ms || 0,
            team2Ms: msg.data.team2Ms || 0,
            activeTeam: msg.data.activeTeam || null,
            receivedAt: Date.now()
          };
        }
        renderScoreboard();
      });

      window.addEventListener('storage', () => renderScoreboard());

      if (window.FutsalCloudSync) {
        window.FutsalCloudSync.init({
          role: 'scoreboard',
          theme: 'dark',
          onMatchUpdate(remoteMatch, isInitial) {
            if (isInitial) ScoreboardRuntime.hasInitializedBaseline = false;
            if (remoteMatch && remoteMatch.timer) {
              ScoreboardRuntime.timerAnchor = {
                remaining: remoteMatch.timer.remainingSeconds ?? 900,
                isRunning: !!remoteMatch.timer.isRunning,
                receivedAt: Date.now()
              };
            }
            renderScoreboard();
          },
          onPossessionUpdate(remotePoss) {
            if (remotePoss) {
              ScoreboardRuntime.possAnchor = {
                team1Ms: remotePoss.team1Ms || 0,
                team2Ms: remotePoss.team2Ms || 0,
                activeTeam: remotePoss.activeTeam || null,
                receivedAt: Date.now()
              };
            }
            renderScoreboard();
          },
          onSloganUpdate(newSlogan) {
            if (newSlogan) {
              SloganBoard.receiveRealtime(newSlogan);
            }
          }
        });
      }
    }

    setInterval(renderScoreboard, 150);

    const closeBtn = document.getElementById('closeEndedModalBtn');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        const m = ScoreboardRuntime.matchData;
        ScoreboardRuntime.dismissedEndedFor = (m && m.activeMatchId) || 'default';
        document.getElementById('matchEndedModal').classList.add('hidden');
      });
    }

    SloganBoard.init();
  });

  // =========================================================================
  // 10. 학교폭력예방 한마디 카드 보드 (SloganBoard)
  //     - 축구장(1168x640)을 겹침 없이 최대 8장까지 꽉 채움 (오른쪽 위 QR 회피)
  //     - 8장이 꽉 차면 선입선출(FIFO): 가장 먼저 들어온 카드가 부드럽게 퇴장하고 새 카드가 착지
  //     - 새 한마디가 없을 때는 지난 한마디를 6초마다 선입선출 순환
  // =========================================================================
  const SloganBoard = {
    SHEET_ID: '1IPYqcjEFOInQ1SV8BQDtk9lTliQx5Nm7qGh-yigBX9g',
    POLL_MS: 1200,
    CYCLE_MS: 8000,
    HOLD_AFTER_NEW_MS: 10000,
    // 1168x640 축구장: 정중앙(센터 서클)에서 바깥 사이드로 퍼지는 10개 한줄 말풍선 슬롯
    // - 문구가 길어도 항상 1줄 유지 (우측 슬롯은 right 기준으로 배치해 화면 밖 잘림 방지, 상단은 QR 회피)
    SLOTS: [
      { x: 320, y: 246, maxW: 810, targetX: 480 },       // 0: 정중앙 센터 서클 (첫 문구 히어로)
      { right: 254, y: 126, maxW: 880, targetX: 640 },   // 1: 중앙 상단 (QR 좌측 정렬)
      { x: 310, y: 392, maxW: 820, targetX: 520 },       // 2: 중앙 하단
      { x: 24, y: 282, maxW: 760, targetX: 160 },        // 3: 좌측 중앙 사이드
      { right: 26, y: 332, maxW: 820, targetX: 900 },    // 4: 우측 중앙 사이드 (QR 아래)
      { x: 26, y: 28, maxW: 880, targetX: 180 },         // 5: 좌측 상단 사이드
      { right: 254, y: 26, maxW: 880, targetX: 660 },    // 6: 상단 중앙 (QR 좌측 정렬)
      { x: 26, y: 508, maxW: 820, targetX: 200 },        // 7: 좌측 하단 사이드
      { right: 26, y: 508, maxW: 840, targetX: 880 },    // 8: 우측 하단 사이드
      { x: 26, y: 142, maxW: 860, targetX: 180 }         // 9: 좌측 중상단 사이드
    ],
    QR_ORIGIN: { x: 1036, y: 160 },
    zCounter: 20,

    entries: [],
    seenKeys: new Set(),
    recentRealtimeKeys: new Map(), // SSE로 방금 받은 항목의 짧은 유예 시간 (시트 반영 지연 보호)
    hasLoadedOnce: false,
    slotKeys: [],
    fifoOrder: [],          // 현재 표시 중인 슬롯 번호를 들어온 순서대로 보관 (선입선출)
    rotationIndex: 0,
    lastNewArrivalAt: 0,
    freshKeys: new Set(),
    queue: [],
    isPlacing: false,
    isFetching: false,

    init() {
      this.slotKeys = new Array(this.SLOTS.length).fill(null);
      this.fifoOrder = [];
      if (DEMO) {
        this.loadDemo();
      } else {
        this.fetchLatest();
        setInterval(() => {
          if (!document.hidden) this.fetchLatest();
        }, this.POLL_MS);
      }
      setInterval(() => this.cycle(), this.CYCLE_MS);
      this.updateCount();
    },

    loadDemo() {
      const samples = [
        ['10203', '윤지호', '친구의 말에 귀 기울이기'],
        ['10512', '김하늘', '장난도 상대가 싫으면 폭력이야'],
        ['20108', '이수아', '혼자 있는 친구에게 먼저 인사하기'],
        ['10305', '정민', '방관도 가해야, 먼저 손 내밀기'],
        ['30211', '한서윤', '단톡방에서도 말 한마디 조심'],
        ['20417', '오지훈', '다름을 틀림으로 보지 않기'],
        ['10406', '김상원', '폭력엔 레드카드, 우정엔 골인!'],
        ['10216', '박주원', '존중과 배려로 완성하는 원팀 청담고'],
        ['20106', '오현민', '우리 모두 웃으며 뛰는 클린 풋살!'],
        ['10820', '이서준', '따뜻한 말 한마디가 친구를 지켜요'],
        ['30313', '임승환', '함께 웃고 함께 뛰는 평화로운 학교']
      ];
      const rows = samples.map(([학번, 이름, 문구]) => ({ 학번, 이름, 문구 }));
      this.ingest(rows.slice(0, 10));
      if (DEMO === 'notes') {
        setTimeout(() => this.ingest(rows), 1000);
      }
    },

    extractField(row, candidates) {
      const keys = Object.keys(row || {});
      for (const c of candidates) {
        const exact = keys.find(k => k.trim() === c);
        if (exact && String(row[exact] || '').trim()) return String(row[exact]).trim();
      }
      for (const c of candidates) {
        const normC = c.replace(/\s+/g, '');
        const partial = keys.find(k => {
          const normK = k.replace(/\s+/g, '');
          // 상단 안내 배너(긴 문장)를 헤더로 오인하지 않도록 20자 이하 컬럼만 부분 일치
          return normK.length <= 20 && normK.includes(normC);
        });
        if (partial && String(row[partial] || '').trim()) return String(row[partial]).trim();
      }
      return '';
    },

    async fetchLatest() {
      if (this.isFetching) return;
      this.isFetching = true;
      try {
        const res = await fetch(`/api/slogans?t=${Date.now()}`, {
          method: 'GET',
          cache: 'no-store'
        });
        if (!res.ok) return;
        const json = await res.json();
        if (!json || !json.success || !Array.isArray(json.items)) return;

        const rows = json.items.map(it => ({
          학번: it.studentId || '',
          이름: it.name || '',
          학교폭력예방문구: it.text || ''
        }));

        this.ingest(rows);
      } catch (_) {
        // 일시적 네트워크 오류는 다음 폴링에서 자동 복구
      } finally {
        this.isFetching = false;
      }
    },

    // 웹앱(slogan.html)에서 방금 제출된 한마디를 SSE로 <1초 즉시 수신해 코트에 날림
    receiveRealtime(rawItem) {
      if (!rawItem || !rawItem.text) return;
      const studentId = String(rawItem.studentId || '').trim();
      const name = String(rawItem.name || '').trim();
      const text = String(rawItem.text || '').trim();
      if (!text) return;
      const key = `${studentId}|${name}|${text}`;
      if (this.seenKeys.has(key)) return;

      const item = { key, studentId, name, text };
      this.seenKeys.add(key);
      this.recentRealtimeKeys.set(key, Date.now());
      this.entries.push(item);
      this.hasLoadedOnce = true;
      this.updateCount();
      this.lastNewArrivalAt = Date.now();
      this.freshKeys.add(key);
      this.queue.push(item);
      this.drainQueue();
    },

    ingest(rows) {
      const HEADER_PLACEHOLDERS = new Set(['학번', '이름', '성명', '학교폭력예방문구', '학교폭력 예방 문구', '예방문구', '문구']);
      const parsed = [];
      const localDedupe = new Set();
      rows.forEach((row) => {
        const studentId = this.extractField(row, ['학번', '반번호', '번호']);
        const name = this.extractField(row, ['이름', '성명', '학생이름']);
        const text = this.extractField(row, ['학교폭력예방문구', '학교폭력 예방 문구', '예방문구', '문구', '슬로건', '한마디']);
        if (!text) return;
        if (HEADER_PLACEHOLDERS.has(text) || HEADER_PLACEHOLDERS.has(studentId) || HEADER_PLACEHOLDERS.has(name)) return;
        const key = `${studentId}|${name}|${text}`;
        if (localDedupe.has(key)) return;
        localDedupe.add(key);
        parsed.push({ key, studentId, name, text });
      });

      // SSE로 방금 도착해 아직 시트 CSV에 쓰이는 중인 항목(3.5초 이내)만 짧게 보호 -> 시트 삭제 시 ~1초 내 즉시 퇴장
      const nowMs = Date.now();
      this.recentRealtimeKeys.forEach((ts, k) => {
        if (localDedupe.has(k)) {
          // 시트에 이미 올라왔으면 유예 즉시 종료 (이후 시트에서 삭제하면 곧바로 전광판에서도 사라짐)
          this.recentRealtimeKeys.delete(k);
        } else if (nowMs - ts > 3500) {
          this.recentRealtimeKeys.delete(k);
        } else {
          const existing = this.entries.find(e => e.key === k);
          if (existing) {
            localDedupe.add(k);
            parsed.push(existing);
          }
        }
      });

      const activeKeySet = new Set(parsed.map(item => item.key));

      // 시트에서 삭제된 항목은 전광판 카드·큐·기록에서도 즉시 제거
      for (let s = 0; s < this.slotKeys.length; s++) {
        const k = this.slotKeys[s];
        if (k && !activeKeySet.has(k)) {
          this.evictSlotAnimated(s);
          this.slotKeys[s] = null;
          this.fifoOrder = this.fifoOrder.filter(idx => idx !== s);
          this.freshKeys.delete(k);
        }
      }
      this.queue = this.queue.filter(q => activeKeySet.has(q.key));
      Array.from(this.seenKeys).forEach(k => {
        if (!activeKeySet.has(k)) this.seenKeys.delete(k);
      });

      const newOnes = parsed.filter(item => !this.seenKeys.has(item.key));
      newOnes.forEach(item => this.seenKeys.add(item.key));
      this.entries = parsed;
      this.updateCount();

      if (!this.hasLoadedOnce) {
        this.hasLoadedOnce = true;
        // 처음에는 최근 최대 8장으로 코트를 조용히 채움 (오래된 순 -> 최신 순 FIFO 등록)
        const initial = parsed.slice(-this.SLOTS.length);
        initial.forEach((item, i) => {
          this.placeNote(item, i, { animate: false });
          this.fifoOrder.push(i);
        });
        this.rotationIndex = 0;
        return;
      }

      if (newOnes.length > 0) {
        this.lastNewArrivalAt = Date.now();
        newOnes.forEach(item => {
          this.freshKeys.add(item.key);
          this.queue.push(item);
        });
        this.drainQueue();
      }
    },

    updateCount() {
      const el = document.getElementById('sloganCountPill');
      if (!el) return;
      const total = this.entries.length;
      if (total === 0) {
        el.textContent = 'QR 찍고 한마디!';
      } else if (total > this.SLOTS.length) {
        el.textContent = `총 ${total}명 · 자동 순환 중`;
      } else {
        el.textContent = `${total}명이 붙였어요`;
      }
    },

    // 다음 배치 슬롯 선택: 빈 자리가 있으면 빈 자리, 8장 꽉 찼으면 가장 먼저 들어온(FIFO) 자리 반환
    pickNextSlotFifo() {
      const emptyIdx = this.slotKeys.findIndex(k => k === null);
      if (emptyIdx !== -1) {
        this.fifoOrder.push(emptyIdx);
        return { slot: emptyIdx, evicted: false };
      }
      const oldestSlot = this.fifoOrder.length > 0 ? this.fifoOrder.shift() : 0;
      this.fifoOrder.push(oldestSlot);
      return { slot: oldestSlot, evicted: true };
    },

    // 기존 카드를 빠르게 퇴장시킴 (선입선출 & 시트 삭제 즉시 반영)
    evictSlotAnimated(slot) {
      const old = this.noteEl(slot);
      if (!old) return;
      old.classList.remove('is-landing');
      old.classList.add('is-leaving');
      setTimeout(() => {
        if (old.parentNode) old.remove();
      }, 240);
    },

    // 새 한마디를 하나씩 패스 → (꽉 차면 가장 오래된 카드 퇴장) → 붙이기
    drainQueue() {
      if (this.isPlacing || this.queue.length === 0) return;
      const item = this.queue.shift();
      const { slot, evicted } = this.pickNextSlotFifo();
      this.isPlacing = true;

      // 8장이 꽉 찬 상태면 공이 출발할 때 가장 먼저 들어온 카드가 먼저 퇴장
      if (evicted) {
        this.evictSlotAnimated(slot);
      }

      this.passBall(slot, () => {
        this.placeNote(item, slot, { animate: true });
        setTimeout(() => {
          this.freshKeys.delete(item.key);
          const el = this.noteEl(slot);
          if (el && el.dataset.key === item.key) {
            const tag = el.querySelector('.note-new');
            if (tag) tag.remove();
          }
        }, 9000);
        setTimeout(() => {
          this.isPlacing = false;
          this.drainQueue();
        }, 700);
      });
    },

    // 새 한마디가 없을 때 약 8초마다 딱 1장씩 선입선출(FIFO)로 부드럽게 순환 교체 (동시 교체 없음)
    cycle() {
      if (document.hidden || this.isPlacing || this.queue.length > 0) return;
      if (this.entries.length <= this.SLOTS.length) return;
      if (Date.now() - this.lastNewArrivalAt < this.HOLD_AFTER_NEW_MS) return;

      const visible = new Set(this.slotKeys);
      const total = this.entries.length;
      for (let n = 0; n < total; n++) {
        const item = this.entries[(this.rotationIndex + n) % total];
        if (!visible.has(item.key)) {
          this.rotationIndex = (this.rotationIndex + n + 1) % total;
          const { slot, evicted } = this.pickNextSlotFifo();
          this.isPlacing = true;
          if (evicted) {
            this.evictSlotAnimated(slot);
            setTimeout(() => {
              this.placeNote(item, slot, { animate: true });
              setTimeout(() => {
                this.isPlacing = false;
                this.drainQueue();
              }, 450);
            }, 260);
          } else {
            this.placeNote(item, slot, { animate: true });
            setTimeout(() => {
              this.isPlacing = false;
              this.drainQueue();
            }, 450);
          }
          return;
        }
      }
    },

    noteEl(slot) {
      return document.querySelector(`.msg-card[data-slot="${slot}"]:not(.is-leaving)`);
    },

    placeNote(item, slot, { animate }) {
      const layer = document.getElementById('pitchSloganFeed');
      if (!layer) return;
      const pos = this.SLOTS[slot];
      const old = this.noteEl(slot);
      if (old) old.remove();

      const initial = (item.name || '').trim().charAt(0) || '학';
      const whoHtml = (item.studentId || item.name)
        ? `${item.studentId ? `<b>${escapeHtml(item.studentId)}</b>` : ''}${escapeHtml(item.name)}`
        : '청담고 학생';
      const textLen = String(item.text || '').length;
      const textSizeClass = textLen >= 34 ? ' is-long' : (textLen >= 22 ? ' is-mid' : '');

      const note = document.createElement('div');
      note.className = `msg-card${animate ? ' is-landing' : ''}`;
      note.dataset.slot = String(slot);
      note.dataset.key = item.key;
      if (typeof pos.right === 'number') {
        note.style.right = `${pos.right}px`;
      } else {
        note.style.left = `${pos.x}px`;
      }
      note.style.top = `${pos.y}px`;
      note.style.maxWidth = `${pos.maxW}px`;
      note.style.zIndex = String(++this.zCounter);
      note.innerHTML = `
        ${this.freshKeys.has(item.key) ? '<span class="msg-new note-new">NEW</span>' : ''}
        <span class="msg-avatar">${escapeHtml(initial)}</span>
        <div class="msg-body">
          <p class="msg-who">${whoHtml}</p>
          <p class="msg-text${textSizeClass}">${escapeHtml(item.text)}</p>
        </div>`;
      layer.appendChild(note);
      this.slotKeys[slot] = item.key;
    },

    // 공이 QR에서 카드 자리까지 점선 궤적을 그리며 날아감
    passBall(slot, done) {
      const svg = document.getElementById('passLayer');
      const pitch = document.getElementById('pitch');
      if (!svg || !pitch || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        done();
        return;
      }
      const w = pitch.clientWidth || 1168;
      const h = pitch.clientHeight || 640;
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
      const slotPos = this.SLOTS[slot];
      const from = { x: this.QR_ORIGIN.x, y: this.QR_ORIGIN.y };
      const to = { x: slotPos.targetX || ((slotPos.x || 400) + 42), y: slotPos.y + 38 };
      const ctrl = { x: (from.x + to.x) / 2, y: Math.min(from.y, to.y) - h * 0.2 };

      const ns = 'http://www.w3.org/2000/svg';
      const trail = document.createElementNS(ns, 'path');
      trail.setAttribute('class', 'pass-trail');
      const ball = document.createElementNS(ns, 'circle');
      ball.setAttribute('class', 'pass-ball');
      ball.setAttribute('r', '13');
      svg.appendChild(trail);
      svg.appendChild(ball);

      const point = t => ({
        x: (1 - t) * (1 - t) * from.x + 2 * (1 - t) * t * ctrl.x + t * t * to.x,
        y: (1 - t) * (1 - t) * from.y + 2 * (1 - t) * t * ctrl.y + t * t * to.y
      });
      const DURATION = 950;
      const start = performance.now();
      const step = now => {
        const raw = Math.min(1, (now - start) / DURATION);
        const t = 1 - Math.pow(1 - raw, 3);
        let d = `M${from.x.toFixed(1)} ${from.y.toFixed(1)}`;
        for (let i = 1; i <= 24; i++) {
          const p = point((i / 24) * t);
          d += ` L${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
        }
        trail.setAttribute('d', d);
        const head = point(t);
        ball.setAttribute('cx', head.x.toFixed(1));
        ball.setAttribute('cy', head.y.toFixed(1));
        if (raw < 1) {
          requestAnimationFrame(step);
        } else {
          ball.remove();
          done();
          trail.animate([{ opacity: 0.9 }, { opacity: 0 }], { duration: 1200, delay: 600, fill: 'forwards' })
            .onfinish = () => trail.remove();
        }
      };
      requestAnimationFrame(step);
    }
  };
})();
