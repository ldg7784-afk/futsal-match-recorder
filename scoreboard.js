/**
 * 학교폭력예방 풋살대회 공식 중계 전광판 (scoreboard.js)
 * Premier League & EA SPORTS FC 방송 그래픽 엔진
 * 1. 1920x1080 뷰포트 자동 스케일러 (16:9 비율 유지)
 * 2. 실시간 동기화 (BroadcastChannel + Storage + High-speed Loop)
 * 3. 메인 스코어버그 & 5인 라인업 활약상 (골, 어시스트, 파울, 퇴장)
 * 4. 풋살 5파울 누적 인디케이터
 * 5. 가로형 듀얼 볼 점유율 및 경기 통계 (슈팅, 유효슈팅, 파울)
 * 6. 득점 발생 시 EA FC 스타일 'GOAL!' 세리머니 애니메이션 (득점자+어시스트)
 * 7. 경기 종료 시 FULL TIME 쇼케이스 & 경기 MVP (Player of the Match) 선정
 */

(function () {
  'use strict';

  const MATCH_STORAGE_KEY = 'futsal_shared_match_state';
  const POSSESSION_STORAGE_KEY = 'futsal_possession_data';

  // 초고속 실시간 브로드캐스트 채널 버스 (0ms 딜레이 동기화)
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

  // 전광판 내부 런타임 상태
  const ScoreboardRuntime = {
    matchData: null,
    possessionData: null,
    previousPlayers: {}, // { [id]: { goals, assists } }
    previousScore1: 0,
    previousScore2: 0,
    hasInitializedBaseline: false,
    timerAnchor: null, // { remaining, isRunning, receivedAt, stamp }
    possAnchor: null,  // { team1Ms, team2Ms, activeTeam, receivedAt, stamp }
    isGoalAlertActive: false,
    goalTimeoutId: null
  };

  // =========================================================================
  // 1. 1920x1080 반응형 뷰포트 자동 스케일러
  // =========================================================================
  function initViewportScaler() {
    const scaler = document.getElementById('viewportScaler');
    if (!scaler) return;

    function applyScale() {
      const targetW = 1920;
      const targetH = 1080;
      const windowW = window.innerWidth;
      const windowH = window.innerHeight;

      // 16:9 비율 유지 스케일 팩터 계산
      const scaleX = windowW / targetW;
      const scaleY = windowH / targetH;
      const scale = Math.min(scaleX, scaleY);

      scaler.style.transform = `translate(-50%, -50%) scale(${scale})`;
    }

    window.addEventListener('resize', applyScale);
    window.addEventListener('orientationchange', applyScale);
    applyScale();
  }

  // =========================================================================
  // 2. 현재 시각 실시간 업데이트 (HH:MM:SS)
  // =========================================================================
  function updateRibbonTime() {
    const el = document.getElementById('ribbonCurrentTime');
    if (!el) return;
    const now = new Date();
    const h = String(now.getHours()).padStart(2, '0');
    const m = String(now.getMinutes()).padStart(2, '0');
    const s = String(now.getSeconds()).padStart(2, '0');
    el.textContent = `${h}:${m}:${s}`;
  }

  // =========================================================================
  // 3. 점유율 계산 (밀리초 기반 실시간 비율 + 크로스 디바이스 보간)
  // =========================================================================
  function getPossessionRatio(possData) {
    if (!possData) return { pct1: 50, pct2: 50 };
    let t1 = possData.team1Ms || 0;
    let t2 = possData.team2Ms || 0;

    // 분석원이 태블릿에서 버튼을 꾹 누르고 있는 동안 전광판 바도 부드럽게 실시간 갱신
    if (possData.activeTeam && ScoreboardRuntime.possAnchor && ScoreboardRuntime.possAnchor.activeTeam === possData.activeTeam) {
      const elapsed = Math.min(20000, Math.max(0, Date.now() - ScoreboardRuntime.possAnchor.receivedAt));
      if (possData.activeTeam === '1') t1 = ScoreboardRuntime.possAnchor.team1Ms + elapsed;
      else if (possData.activeTeam === '2') t2 = ScoreboardRuntime.possAnchor.team2Ms + elapsed;
    }

    const sum = t1 + t2;
    if (sum === 0) return { pct1: 50, pct2: 50 };

    const pct1 = Math.round((t1 / sum) * 100);
    const pct2 = 100 - pct1;
    return { pct1, pct2 };
  }

  // =========================================================================
  // 4. 골 득점 이벤트 감지 및 애니메이션 트리거 (핵심 요구사항 7)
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
      // 플레이어 상태 업데이트
      ScoreboardRuntime.previousPlayers[p.id] = {
        goals: g,
        assists: p.assists || 0
      };
    });

    // 최초 로드 시에는 애니메이션 건너뛰고 기준선만 저장
    if (!ScoreboardRuntime.hasInitializedBaseline) {
      ScoreboardRuntime.previousScore1 = totalScore1;
      ScoreboardRuntime.previousScore2 = totalScore2;
      ScoreboardRuntime.hasInitializedBaseline = true;
      return;
    }

    // 스코어가 실제로 증가한 경우
    const scoreIncreased = (totalScore1 > ScoreboardRuntime.previousScore1) || (totalScore2 > ScoreboardRuntime.previousScore2);

    if (scoreIncreased && scoredPlayer && !ScoreboardRuntime.isGoalAlertActive) {
      // 어시스트 선수 찾기 (최근 어시스트가 있는 같은 팀 선수 탐색)
      const sameTeamPlayers = newMatch.players.filter(p => p.team === scoredTeam && p.id !== scoredPlayer.id);
      const assistCandidate = sameTeamPlayers.find(p => (p.assists || 0) > 0);

      const teamName = scoredTeam === '1' ? (newMatch.team1Name || '1팀 (블루)') : (newMatch.team2Name || '2팀 (오렌지)');
      triggerGoalCelebration(scoredPlayer, assistCandidate, teamName, scoredTeam);
    }

    ScoreboardRuntime.previousScore1 = totalScore1;
    ScoreboardRuntime.previousScore2 = totalScore2;
  }

  function triggerGoalCelebration(player, assistPlayer, teamName, teamNum) {
    ScoreboardRuntime.isGoalAlertActive = true;
    const overlay = document.getElementById('goalAlertOverlay');
    if (!overlay) return;

    // 데이터 바인딩
    document.getElementById('goalPlayerJersey').textContent = `#${player.number}`;
    document.getElementById('goalPlayerStudentNum').textContent = `학번 ${player.studentNum || '-'}`;
    document.getElementById('goalPlayerName').textContent = player.name;
    document.getElementById('goalPlayerCountBadge').textContent = `TOURNAMENT GOAL ⚽ ${player.goals}골`;
    document.getElementById('goalTeamName').textContent = teamName;

    const assistBar = document.getElementById('goalAssistBar');
    if (assistPlayer) {
      assistBar.style.display = 'flex';
      document.getElementById('goalAssistName').textContent = `${assistPlayer.name} (${assistPlayer.studentNum || '-'})`;
    } else {
      assistBar.style.display = 'none';
    }

    // 팀 색상 글로우 스타일 조정
    const badge = document.getElementById('goalTeamBadge');
    if (teamNum === '1') {
      badge.style.borderColor = 'var(--team-1-cyan)';
      badge.style.color = 'var(--team-1-cyan)';
    } else {
      badge.style.borderColor = 'var(--team-2-orange)';
      badge.style.color = 'var(--team-2-orange)';
    }

    // 오버레이 표시
    overlay.classList.remove('hidden');

    // 4.5초 후 자동으로 닫기
    if (ScoreboardRuntime.goalTimeoutId) clearTimeout(ScoreboardRuntime.goalTimeoutId);
    ScoreboardRuntime.goalTimeoutId = setTimeout(() => {
      overlay.classList.add('hidden');
      ScoreboardRuntime.isGoalAlertActive = false;
    }, 4500);
  }

  // =========================================================================
  // 5. 경기 MVP 자동 계산 (핵심 요구사항 8)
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

      // 방송용 공식 MVP 산출 공식:
      // 기본 평점 6.0 + (골 × 2.0) + (도움 × 1.2) - (파울 × 0.3)
      let rating = 6.0 + (goals * 2.0) + (assists * 1.2) - (fouls * 0.3);
      if (isEjected) rating -= 3.0; // 퇴장 시 큰 감점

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
  // 6. 메인 전광판 렌더러
  // =========================================================================
  function renderScoreboard() {
    const rawMatch = localStorage.getItem(MATCH_STORAGE_KEY);
    const rawPoss = localStorage.getItem(POSSESSION_STORAGE_KEY);

    const match = rawMatch ? JSON.parse(rawMatch) : DEFAULT_MATCH;
    const poss = rawPoss ? JSON.parse(rawPoss) : null;

    ScoreboardRuntime.matchData = match;
    ScoreboardRuntime.possessionData = poss;

    // 1. 신규 골 득점 여부 검사
    checkForNewGoal(match);

    // 2. 팀 명단 및 헤더
    const t1Name = match.team1Name || '1팀 (블루)';
    const t2Name = match.team2Name || '2팀 (오렌지)';

    document.getElementById('sbTeam1Name').textContent = t1Name;
    document.getElementById('sbTeam2Name').textContent = t2Name;
    document.getElementById('panelT1Name').textContent = `${t1Name} 선수 명단`;
    document.getElementById('panelT2Name').textContent = `${t2Name} 선수 명단`;
    const hudT1 = document.getElementById('hudTeam1');
    const hudT2 = document.getElementById('hudTeam2');
    if (hudT1) hudT1.textContent = t1Name;
    if (hudT2) hudT2.textContent = t2Name;

    // 3. 점수, 파울, 득점자 집계
    let score1 = 0, score2 = 0;
    let fouls1 = 0, fouls2 = 0;
    const scorers1 = [];
    const scorers2 = [];

    (match.players || []).forEach(p => {
      const isT1 = (p.team === '1');
      const g = p.goals || 0;
      const f = p.fouls || 0;

      if (isT1) {
        score1 += g;
        fouls1 += f;
        if (g > 0) scorers1.push({ name: p.name, studentNum: p.studentNum || '-', goals: g });
      } else {
        score2 += g;
        fouls2 += f;
        if (g > 0) scorers2.push({ name: p.name, studentNum: p.studentNum || '-', goals: g });
      }
    });

    document.getElementById('sbScore1').textContent = score1;
    document.getElementById('sbScore2').textContent = score2;
    document.getElementById('team1TotalGoalsBadge').textContent = `⚽ ${score1}`;
    document.getElementById('team2TotalGoalsBadge').textContent = `⚽ ${score2}`;

    // 상단 빠른 득점자 요약
    const t1Quick = scorers1.map(s => `⚽ ${s.name}(${s.goals})`).join('  ');
    const t2Quick = scorers2.map(s => `⚽ ${s.name}(${s.goals})`).join('  ');
    document.getElementById('sbTeam1QuickScorers').textContent = t1Quick;
    document.getElementById('sbTeam2QuickScorers').textContent = t2Quick;

    // 4. 타이머 및 경기 상태 (전반 / 하프타임 휴식 / 후반 + 크로스 디바이스 실시간 카운트다운)
    const stageEl = document.getElementById('sbMatchStageTag');
    if (stageEl) {
      const mLabel = match.matchLabel || '남자부 토너먼트';
      const formatTag = match.isFinalMatch ? '결승 전·후반 15:00 (휴식 2:30)' : '전·후반 07:30 (휴식 1:00)';
      stageEl.textContent = `🏆 ${mLabel} | ${formatTag}`;
    }

    let rem = match.timer?.remainingSeconds ?? 450;
    if (match.timer?.isRunning && ScoreboardRuntime.timerAnchor && ScoreboardRuntime.timerAnchor.isRunning) {
      const elapsedSec = Math.max(0, Math.floor((Date.now() - ScoreboardRuntime.timerAnchor.receivedAt) / 1000));
      rem = Math.max(0, ScoreboardRuntime.timerAnchor.remaining - elapsedSec);
    }
    const m = Math.floor(rem / 60);
    const s = rem % 60;
    document.getElementById('sbClock').textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;

    const statusBadge = document.getElementById('sbClockStatus');
    const statusText = document.getElementById('sbClockStatusText');
    const period = match.timer?.period || 'first_half';

    if (match.isMatchEnded) {
      statusText.textContent = "경기 종료";
      statusBadge.style.color = "var(--danger-red)";
      statusBadge.style.borderColor = "var(--danger-red)";
    } else if (period === 'halftime') {
      statusText.textContent = match.timer?.isRunning ? "하프타임 휴식" : "하프타임 (대기)";
      statusBadge.style.color = "var(--warning-yellow)";
      statusBadge.style.borderColor = "var(--warning-yellow)";
    } else if (period === 'second_half') {
      if (match.timer?.isRunning) {
        statusText.textContent = "후반전";
        statusBadge.style.color = "var(--live-green)";
        statusBadge.style.borderColor = "var(--live-green)";
      } else {
        statusText.textContent = "후반전 (일시정지)";
        statusBadge.style.color = "var(--warning-yellow)";
        statusBadge.style.borderColor = "var(--warning-yellow)";
      }
    } else {
      if (match.timer?.isRunning) {
        statusText.textContent = "전반전";
        statusBadge.style.color = "var(--live-green)";
        statusBadge.style.borderColor = "var(--live-green)";
      } else {
        statusText.textContent = "전반전 (일시정지)";
        statusBadge.style.color = "var(--warning-yellow)";
        statusBadge.style.borderColor = "var(--warning-yellow)";
      }
    }

    // 5. 볼 점유율 듀얼 가로형 그래픽 렌더링
    const { pct1, pct2 } = getPossessionRatio(poss);
    const mini1 = document.getElementById('miniPoss1');
    const mini2 = document.getElementById('miniPoss2');
    const miniFill = document.getElementById('miniPossFill1');
    if (mini1) mini1.textContent = `${pct1}%`;
    if (mini2) mini2.textContent = `${pct2}%`;
    if (miniFill) miniFill.style.width = `${pct1}%`;

    document.getElementById('statPossVal1').textContent = `${pct1}%`;
    document.getElementById('statPossVal2').textContent = `${pct2}%`;
    document.getElementById('statPossBar1').style.width = `${pct1}%`;
    document.getElementById('statPossBar2').style.width = `${pct2}%`;

    const inner1 = document.getElementById('statPossInnerText1');
    const inner2 = document.getElementById('statPossInnerText2');
    if (inner1) inner1.textContent = pct1 >= 14 ? `${pct1}%` : '';
    if (inner2) inner2.textContent = pct2 >= 14 ? `${pct2}%` : '';

    // 6. 총 슈팅 통계 (볼 점유율 단독 표출 - 슈팅 바 제거됨, 안전 가드 유지)
    const shots1 = match.team1Shots || 0;
    const shots2 = match.team2Shots || 0;
    const target1 = 0;
    const target2 = 0;

    // 7. 풋살 5파울 누적 인디케이터 (풋살 핵심 룰)
    renderFoulDots('team1FoulDots', 'team1FoulsCount', fouls1);
    renderFoulDots('team2FoulDots', 'team2FoulsCount', fouls2);

    // 8. 양 팀 5인 라인업 프로필 카드 렌더링 (핵심 요구사항 4)
    renderPlayerCards(match.players || []);

    // 9. 하단 득점자 & 어시스트 티커 피드
    renderBottomTicker(match.players || [], t1Name, t2Name);

    // 10. 경기 종료 모달 및 MVP (핵심 요구사항 8)
    renderMatchEndedModal(match, t1Name, t2Name, score1, score2, pct1, pct2, shots1, shots2, target1, target2, fouls1, fouls2, scorers1, scorers2);
  }

  // =========================================================================
  // 7. 5파울 도트 인디케이터 렌더러
  // =========================================================================
  function renderFoulDots(containerId, countId, fouls) {
    const container = document.getElementById(containerId);
    const countEl = document.getElementById(countId);
    if (!container || !countEl) return;

    countEl.textContent = `${fouls} / 5`;
    const dots = container.querySelectorAll('.foul-dot');
    dots.forEach((dot, index) => {
      if (index < fouls) {
        dot.classList.add('active');
      } else {
        dot.classList.remove('active');
      }
    });
  }

  // =========================================================================
  // 8. 출전 5인 라인업 카드 렌더러 (후보 교체 실시간 반영 + N번 등번호 표출)
  // =========================================================================
  function renderPlayerCards(players) {
    const list1 = document.getElementById('team1ProfileList');
    const list2 = document.getElementById('team2ProfileList');

    const t1All = players.filter(p => p.team === '1');
    const t2All = players.filter(p => p.team === '2');

    // 출전 중(isBench !== true) 5명 우선 표출 (교체 시 즉시 전광판 라인업 전환)
    const t1Active = t1All.filter(p => !p.isBench);
    const t2Active = t2All.filter(p => !p.isBench);

    const t1 = (t1Active.length > 0 ? t1Active : t1All).slice(0, 5);
    const t2 = (t2Active.length > 0 ? t2Active : t2All).slice(0, 5);

    list1.innerHTML = t1.map(p => createPlayerCardHtml(p)).join('');
    list2.innerHTML = t2.map(p => createPlayerCardHtml(p)).join('');
  }

  function createPlayerCardHtml(p) {
    const isEjected = (p.fouls >= 2) || (p.redCards > 0) || p.isBanned;

    // 스탯 배지
    const chips = [];
    if (p.goals > 0) {
      chips.push(`<span class="stat-chip chip-goal" title="득점 ${p.goals}골">⚽ ${p.goals}골</span>`);
    }
    if (p.assists > 0) {
      chips.push(`<span class="stat-chip chip-assist" title="도움 ${p.assists}개">👟 ${p.assists}도움</span>`);
    }
    if (p.fouls > 0 && !isEjected) {
      chips.push(`<span class="stat-chip chip-foul" title="파울 ${p.fouls}회">🟨 ${p.fouls}파울</span>`);
    }
    if (isEjected) {
      chips.push(`<span class="stat-chip chip-ejected" title="퇴장 (파울 2회 누적 또는 레드카드)">🟥 퇴장</span>`);
    }

    const hasRealStudentNum = p.studentNum && p.studentNum !== '-' && !String(p.name || '').includes(String(p.studentNum));

    return `
      <div class="broadcast-player-card ${isEjected ? 'is-ejected' : ''}">
        <div class="player-card-head">
          <div class="player-jersey-box">
            <span class="jersey-num">${p.number}번</span>
          </div>
          <div class="player-name-row">
            <span class="p-name">${p.name}</span>
            ${hasRealStudentNum ? `<span class="p-student-id">(${p.studentNum})</span>` : ''}
          </div>
        </div>
        <div class="player-achievements-row">
          ${chips.length > 0 ? chips.join('') : ''}
        </div>
      </div>
    `;
  }

  // =========================================================================
  // 9. 하단 득점 & 어시스트 티커 피드
  // =========================================================================
  function renderBottomTicker(players, t1Name, t2Name) {
    const el = document.getElementById('sbScorersList');
    if (!el) return;

    const events = [];
    players.forEach(p => {
      const team = p.team === '1' ? t1Name : t2Name;
      if (p.goals > 0) {
        events.push(`⚽ [${team}] #${p.number} ${p.name} (${p.studentNum}) ${p.goals}골`);
      }
      if (p.assists > 0) {
        events.push(`👟 [${team}] #${p.number} ${p.name} (${p.studentNum}) ${p.assists}도움`);
      }
    });

    if (events.length === 0) {
      el.textContent = "현재 공식 경기 진행 중입니다. 양 팀 득점 및 도움 기록이 실시간으로 표출됩니다.";
    } else {
      el.textContent = events.join('   ✦   ');
    }
  }

  // =========================================================================
  // 10. 경기 종료 모달 및 MVP (핵심 요구사항 8)
  // =========================================================================
  function renderMatchEndedModal(match, t1Name, t2Name, s1, s2, pct1, pct2, shots1, shots2, targets1, targets2, f1, f2, sc1, sc2) {
    const modal = document.getElementById('matchEndedModal');
    if (!match.isMatchEnded) {
      modal.classList.add('hidden');
      return;
    }

    modal.classList.remove('hidden');

    // 1. 스코어 및 팀명
    const modalTitleEl = document.getElementById('modalTournamentMatchTitle');
    if (modalTitleEl) {
      modalTitleEl.textContent = `${match.matchLabel || '학교폭력예방 풋살대회'} 최종 결과`;
    }
    document.getElementById('modalTeam1Name').textContent = t1Name;
    document.getElementById('modalTeam2Name').textContent = t2Name;
    document.getElementById('modalTeam1Score').textContent = s1;
    document.getElementById('modalTeam2Score').textContent = s2;
    document.getElementById('tableT1Head').textContent = t1Name;
    document.getElementById('tableT2Head').textContent = t2Name;

    // 2. 득점자 명단 (학번 + 이름 + 골 수)
    const ul1 = document.getElementById('modalTeam1Scorers');
    const ul2 = document.getElementById('modalTeam2Scorers');

    ul1.innerHTML = sc1.length > 0
      ? sc1.map(g => `<li>⚽ <strong>${g.name}</strong> (${g.studentNum}) - ${g.goals}골</li>`).join('')
      : '<li class="no-record">득점 없음</li>';

    ul2.innerHTML = sc2.length > 0
      ? sc2.map(g => `<li>⚽ <strong>${g.name}</strong> (${g.studentNum}) - ${g.goals}골</li>`).join('')
      : '<li class="no-record">득점 없음</li>';

    // 3. 통계 요약 (볼 점유율, 팀 파울)
    const fp1 = document.getElementById('finalPossession1');
    const fp2 = document.getElementById('finalPossession2');
    const fs1 = document.getElementById('finalShots1');
    const fs2 = document.getElementById('finalShots2');
    const ft1 = document.getElementById('finalTargets1');
    const ft2 = document.getElementById('finalTargets2');
    const ff1 = document.getElementById('finalFouls1');
    const ff2 = document.getElementById('finalFouls2');
    if (fp1) fp1.textContent = `${pct1}%`;
    if (fp2) fp2.textContent = `${pct2}%`;
    if (fs1) fs1.textContent = `${shots1}회`;
    if (fs2) fs2.textContent = `${shots2}회`;
    if (ft1) ft1.textContent = `${targets1}회`;
    if (ft2) ft2.textContent = `${targets2}회`;
    if (ff1) ff1.textContent = `${f1}회`;
    if (ff2) ff2.textContent = `${f2}회`;

    // 4. 🌟 경기 MVP (Player of the Match) 계산 및 렌더링
    const mvp = calculateMatchMVP(match.players || [], t1Name, t2Name);
    if (mvp) {
      document.getElementById('mvpJerseyNum').textContent = `#${mvp.number}`;
      document.getElementById('mvpPlayerName').textContent = mvp.name;
      document.getElementById('mvpStudentNum').textContent = `학번: ${mvp.studentNum || '-'}`;
      document.getElementById('mvpTeamName').textContent = mvp.teamName;
      document.getElementById('mvpGoalsText').textContent = `${mvp.goals || 0} 득점`;
      document.getElementById('mvpAssistsText').textContent = `${mvp.assists || 0} 도움`;
      document.getElementById('mvpRatingText').textContent = `MVP RATING ${mvp.rating}`;
    }
  }

  // =========================================================================
  // 초기화 및 이벤트 리스너 바인딩
  // =========================================================================
  document.addEventListener('DOMContentLoaded', () => {
    // 1. 1920x1080 뷰포트 스케일러 초기화
    initViewportScaler();

    // 2. 현재 시계 루프
    updateRibbonTime();
    setInterval(updateRibbonTime, 1000);

    // 3. 최초 렌더링
    renderScoreboard();

    // 4. 브로드캐스트 채널 리스너 (동일 기기 0ms 무지연 수신)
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

    // 5. 로컬스토리지 변경 감지
    window.addEventListener('storage', () => {
      renderScoreboard();
    });

    // 6. 크로스 디바이스 클라우드 실시간 동기화 (노트북 ⇄ 태블릿 ⇄ 전광판)
    if (window.FutsalCloudSync) {
      window.FutsalCloudSync.init({
        role: 'scoreboard',
        theme: 'dark',
        onMatchUpdate(remoteMatch, isInitial) {
          if (isInitial) {
            ScoreboardRuntime.hasInitializedBaseline = false;
          }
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
        }
      });
    }

    // 7. 150ms 정밀 루프 (타이머 및 점유율 가로형 바 부드러운 전환)
    setInterval(renderScoreboard, 150);

    // 8. 모달 닫기 버튼 이벤트
    const closeBtn = document.getElementById('closeEndedModalBtn');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        document.getElementById('matchEndedModal').classList.add('hidden');
      });
    }

    // 9. 학교폭력예방 문구 실시간 라이브 피드 (구글시트 연동 -> 축구장 위 착착 올라오는 스택)
    SloganWallModule.init();
  });

  // =========================================================================
  // 11. 학교폭력예방 문구 실시간 라이브 보드 모듈 (SloganWallModule)
  //     시트: https://docs.google.com/spreadsheets/d/1nk9m37omtYcjyPSEvZTbBmx42s6M2vAdys4P0ZaNcTM/edit?usp=sharing
  // =========================================================================
  const SloganWallModule = {
    SHEET_ID: '1nk9m37omtYcjyPSEvZTbBmx42s6M2vAdys4P0ZaNcTM',
    VISIBLE_MAX: 5,
    POLL_MS: 4000,
    CYCLE_MS: 3800,

    entries: [],
    seenKeys: new Set(),
    hasLoadedOnce: false,
    windowEndIndex: 0,      // 현재 화면 맨 아래에 표시할 인덱스 (1-based slice end)
    lastNewArrivalAt: 0,    // 새 문구 도착 시 최신 항목을 잠시 고정 노출
    freshKeys: new Set(),   // 방금 도착해 NEW 강조할 키들
    isFetching: false,

    init() {
      this.render();
      this.fetchLatest();
      setInterval(() => {
        if (!document.hidden) this.fetchLatest();
      }, this.POLL_MS);

      // 문구가 5개를 초과하면 3.8초마다 1칸씩 아래에서 위로 착착 순환
      setInterval(() => {
        if (document.hidden) return;
        if (this.entries.length <= this.VISIBLE_MAX) return;
        // 새 문구가 막 들어온 직후 10초 동안은 최신 문구를 유지
        if (Date.now() - this.lastNewArrivalAt < 10000) return;

        this.windowEndIndex++;
        if (this.windowEndIndex > this.entries.length) {
          this.windowEndIndex = this.VISIBLE_MAX;
        }
        this.render(true);
      }, this.CYCLE_MS);
    },

    escapeHtml(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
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
          // 상단 안내 배너(긴 문장)를 일반 헤더로 오인하지 않도록 20자 이하 컬럼만 부분 일치 허용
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
        const res = await fetch(`/api/sheet?sheetId=${encodeURIComponent(this.SHEET_ID)}&t=${Date.now()}`, {
          method: 'GET',
          cache: 'no-store'
        });
        if (!res.ok) return;
        const json = await res.json();
        if (!json || !json.success || !Array.isArray(json.rows)) return;

        const HEADER_PLACEHOLDERS = new Set([
          '학번', '이름', '성명', '학교폭력예방문구', '학교폭력 예방 문구', '예방문구', '문구'
        ]);
        const parsed = [];
        json.rows.forEach((row, idx) => {
          const studentId = this.extractField(row, ['학번', '반번호', '번호']);
          const name = this.extractField(row, ['이름', '성명', '학생이름']);
          const text = this.extractField(row, ['학교폭력예방문구', '학교폭력 예방 문구', '예방문구', '문구', '슬로건', '한마디']);

          // 문구가 비어 있거나 헤더 행 텍스트 자체가 섞인 경우 표시하지 않음
          if (!text) return;
          if (HEADER_PLACEHOLDERS.has(text) || HEADER_PLACEHOLDERS.has(studentId) || HEADER_PLACEHOLDERS.has(name)) return;

          const key = `${idx}_${studentId}_${name}_${text}`;
          parsed.push({
            key,
            index: idx,
            studentId,
            name,
            text,
            tone: idx % 4
          });
        });

        let hasNew = false;
        const newlyAddedKeys = [];

        parsed.forEach(item => {
          if (!this.seenKeys.has(item.key)) {
            this.seenKeys.add(item.key);
            if (this.hasLoadedOnce) {
              hasNew = true;
              newlyAddedKeys.push(item.key);
            }
          }
        });

        const countChanged = parsed.length !== this.entries.length;
        const contentChanged = countChanged || parsed.some((item, i) => !this.entries[i] || this.entries[i].key !== item.key);

        this.entries = parsed;

        if (!this.hasLoadedOnce) {
          this.hasLoadedOnce = true;
          this.windowEndIndex = this.entries.length;
          this.render(false);
        } else if (hasNew) {
          this.lastNewArrivalAt = Date.now();
          this.windowEndIndex = this.entries.length;
          newlyAddedKeys.forEach(k => this.freshKeys.add(k));
          this.render(true);
          // 8초 뒤 NEW 강조 자동 해제
          setTimeout(() => {
            newlyAddedKeys.forEach(k => this.freshKeys.delete(k));
            this.render(false);
          }, 8000);
        } else if (contentChanged) {
          this.windowEndIndex = Math.min(this.entries.length, Math.max(this.windowEndIndex, this.VISIBLE_MAX));
          this.render(false);
        }
      } catch (_) {
        // 일시적 네트워크 오류 무시 후 다음 4초 폴링에서 자동 복구
      } finally {
        this.isFetching = false;
      }
    },

    render(animateBottom = false) {
      const feedEl = document.getElementById('pitchSloganFeed');
      const countEl = document.getElementById('sloganCountPill');
      if (!feedEl) return;

      const total = this.entries.length;
      if (countEl) {
        countEl.textContent = total > 0 ? `✨ ${total}명 참여 중` : 'QR 스캔 참여 대기 중';
      }

      if (total === 0) {
        feedEl.innerHTML = '';
        return;
      }

      const end = Math.min(total, Math.max(this.windowEndIndex || total, Math.min(total, this.VISIBLE_MAX)));
      const start = Math.max(0, end - this.VISIBLE_MAX);
      const visibleItems = this.entries.slice(start, end);

      feedEl.innerHTML = visibleItems.map((item, idx) => {
        const isLast = idx === visibleItems.length - 1;
        const isFresh = this.freshKeys.has(item.key);
        const authorLabel = [item.studentId, item.name].filter(Boolean).join(' ') || '청담고 학생';
        const enteringClass = (animateBottom && isLast) || isFresh ? 'is-entering' : '';

        return `
          <div class="slogan-feed-card tone-${item.tone} ${isFresh ? 'is-new' : ''} ${enteringClass}">
            <span class="slogan-author-badge">${this.escapeHtml(authorLabel)}</span>
            <span class="slogan-message-text">“${this.escapeHtml(item.text)}”</span>
            ${isFresh ? '<span class="slogan-new-tag">NEW</span>' : ''}
          </div>
        `;
      }).join('');
    }
  };
})();
