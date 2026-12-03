/**
 * 학교폭력예방 한마디 학생 참여 웹앱 (slogan.js)
 * - 입력 즉시 전광판 스타일 미니 피치 미리보기 반영
 * - /api/slogans POST -> Vercel Blob 저장 + 전광판 실시간 SSE 송출 + 구글시트 자동 저장
 */
(function () {
  'use strict';

  const SHEET_ID = '1nk9m37omtYcjyPSEvZTbBmx42s6M2vAdys4P0ZaNcTM';
  const PROFILE_STORAGE_KEY = 'cdhs_futsal_student_profile_v1';
  const HEADER_PLACEHOLDERS = new Set([
    '학번', '이름', '성명', '학교폭력예방문구', '학교폭력 예방 문구', '예방문구', '문구'
  ]);

  const elForm = document.getElementById('sloganForm');
  const elStudentId = document.getElementById('inputStudentId');
  const elName = document.getElementById('inputName');
  const elSlogan = document.getElementById('inputSlogan');
  const elCounter = document.getElementById('charCounter');
  const elStatus = document.getElementById('statusBanner');
  const elSubmitBtn = document.getElementById('submitBtn');
  const elSubmitLabel = document.getElementById('submitBtnLabel');

  const elPreviewCard = document.getElementById('previewCard');
  const elPreviewAvatar = document.getElementById('previewAvatar');
  const elPreviewWho = document.getElementById('previewWho');
  const elPreviewText = document.getElementById('previewText');
  const elLiveCountPill = document.getElementById('liveCountPill');
  const elRecentTotal = document.getElementById('recentTotalText');
  const elRecentList = document.getElementById('recentList');

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showStatus(type, htmlMsg) {
    elStatus.className = `status-banner is-${type}`;
    elStatus.innerHTML = htmlMsg;
  }

  function hideStatus() {
    elStatus.className = 'status-banner hidden';
    elStatus.innerHTML = '';
  }

  function updatePreview() {
    const sid = elStudentId.value.trim();
    const name = elName.value.trim();
    const text = elSlogan.value.trim();

    const len = elSlogan.value.length;
    elCounter.textContent = `${len} / 50`;
    elCounter.classList.toggle('is-near', len >= 42);

    const initial = (name || '').charAt(0) || '청';
    elPreviewAvatar.textContent = initial;

    if (sid || name) {
      elPreviewWho.innerHTML = `${sid ? `<b>${escapeHtml(sid)}</b>` : ''}${escapeHtml(name || '청담고 학생')}`;
    } else {
      elPreviewWho.innerHTML = '<b>10216</b>청담고 학생';
    }

    if (text) {
      elPreviewText.textContent = text;
      elPreviewText.classList.remove('is-placeholder');
    } else {
      elPreviewText.textContent = '여기에 내가 쓴 예방 한마디가 뜹니다!';
      elPreviewText.classList.add('is-placeholder');
    }
  }

  function restoreProfile() {
    try {
      const saved = JSON.parse(localStorage.getItem(PROFILE_STORAGE_KEY) || 'null');
      if (saved) {
        if (saved.studentId) elStudentId.value = saved.studentId;
        if (saved.name) elName.value = saved.name;
      }
    } catch (_) {}
  }

  function saveProfile(studentId, name) {
    try {
      localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify({ studentId, name }));
    } catch (_) {}
  }

  function extractField(row, candidates) {
    const keys = Object.keys(row || {});
    for (const c of candidates) {
      const exact = keys.find(k => k.trim() === c);
      if (exact && String(row[exact] || '').trim()) return String(row[exact]).trim();
    }
    for (const c of candidates) {
      const normC = c.replace(/\s+/g, '');
      const partial = keys.find(k => {
        const normK = k.replace(/\s+/g, '');
        return normK.length <= 20 && normK.includes(normC);
      });
      if (partial && String(row[partial] || '').trim()) return String(row[partial]).trim();
    }
    return '';
  }

  function normalizeKey(item) {
    return `${String(item.studentId || '').trim()}|${String(item.name || '').trim()}|${String(item.text || '').trim()}`;
  }

  async function loadRecentSlogans() {
    try {
      const [apiRes, sheetRes] = await Promise.allSettled([
        fetch(`/api/slogans?t=${Date.now()}`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)),
        fetch(`/api/sheet?sheetId=${encodeURIComponent(SHEET_ID)}&t=${Date.now()}`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null))
      ]);

      const merged = [];
      const seen = new Set();

      const addItem = (studentId, name, text) => {
        const s = String(studentId || '').trim();
        const n = String(name || '').trim();
        const t = String(text || '').trim();
        if (!t) return;
        if (HEADER_PLACEHOLDERS.has(t) || HEADER_PLACEHOLDERS.has(s) || HEADER_PLACEHOLDERS.has(n)) return;
        const k = normalizeKey({ studentId: s, name: n, text: t });
        if (seen.has(k)) return;
        seen.add(k);
        merged.push({ studentId: s, name: n, text: t });
      };

      if (sheetRes.status === 'fulfilled' && sheetRes.value && Array.isArray(sheetRes.value.rows)) {
        sheetRes.value.rows.forEach(row => {
          addItem(
            extractField(row, ['학번', '반번호', '번호']),
            extractField(row, ['이름', '성명', '학생이름']),
            extractField(row, ['학교폭력예방문구', '학교폭력 예방 문구', '예방문구', '문구', '슬로건', '한마디'])
          );
        });
      }

      if (apiRes.status === 'fulfilled' && apiRes.value && Array.isArray(apiRes.value.items)) {
        const nowMs = Date.now();
        apiRes.value.items.forEach(it => {
          const isGrace = it.ts && (nowMs - it.ts < 20000);
          if (!it.syncedToSheet || isGrace) {
            addItem(it.studentId, it.name, it.text);
          }
        });
      }

      renderRecentList(merged);
    } catch (_) {}
  }

  function renderRecentList(items) {
    const total = items.length;
    elLiveCountPill.textContent = total > 0 ? `${total}명 참여 중` : '첫 한마디 대기 중';
    elRecentTotal.textContent = total > 0 ? `총 ${total}개` : '0개';

    if (total === 0) {
      elRecentList.innerHTML = '<p class="recent-empty">첫 번째 학교폭력예방 한마디의 주인공이 되어보세요!</p>';
      return;
    }

    const latest = items.slice(-10).reverse();
    elRecentList.innerHTML = latest.map(item => {
      const initial = (item.name || '').charAt(0) || '학';
      return `
        <div class="recent-item">
          <span class="recent-avatar">${escapeHtml(initial)}</span>
          <div class="recent-body">
            <p class="recent-who">${item.studentId ? `<b>${escapeHtml(item.studentId)}</b>` : ''}${escapeHtml(item.name || '청담고 학생')}</p>
            <p class="recent-text">${escapeHtml(item.text)}</p>
          </div>
        </div>
      `;
    }).join('');
  }

  async function handleSubmit(e) {
    e.preventDefault();
    hideStatus();

    const studentId = elStudentId.value.replace(/\s+/g, '').trim();
    const name = elName.value.replace(/\s+/g, ' ').trim();
    const text = elSlogan.value.replace(/\s+/g, ' ').trim();

    if (!studentId) {
      showStatus('error', '학번을 입력해 주세요. (예: 10216)');
      elStudentId.focus();
      return;
    }
    if (!name) {
      showStatus('error', '이름을 입력해 주세요.');
      elName.focus();
      return;
    }
    if (!text) {
      showStatus('error', '학교폭력예방 한마디를 입력해 주세요.');
      elSlogan.focus();
      return;
    }

    elSubmitBtn.disabled = true;
    elSubmitLabel.textContent = '전광판으로 전송 중...';

    try {
      const res = await fetch('/api/slogans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId, name, text })
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json || !json.success) {
        throw new Error((json && json.error) || '전송에 실패했습니다. 잠시 후 다시 시도해 주세요.');
      }

      saveProfile(studentId, name);

      // 미리보기 카드에 팡! 효과
      elPreviewCard.classList.remove('is-sent');
      void elPreviewCard.offsetWidth;
      elPreviewCard.classList.add('is-sent');

      showStatus(
        'success',
        `⚽ <strong>전광판으로 전송 완료!</strong> 잠시 후 체육관 대형 전광판 코트 위로 <strong>${escapeHtml(name)}</strong> 학생의 한마디가 날아갑니다!`
      );

      elSlogan.value = '';
      updatePreview();
      loadRecentSlogans();
    } catch (err) {
      showStatus('error', escapeHtml(err.message || '일시적인 오류가 발생했습니다. 다시 시도해 주세요.'));
    } finally {
      elSubmitBtn.disabled = false;
      elSubmitLabel.textContent = '전광판으로 한마디 보내기';
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    restoreProfile();
    updatePreview();
    loadRecentSlogans();

    elStudentId.addEventListener('input', updatePreview);
    elName.addEventListener('input', updatePreview);
    elSlogan.addEventListener('input', updatePreview);
    elForm.addEventListener('submit', handleSubmit);

    document.querySelectorAll('.inspire-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        elSlogan.value = btn.textContent.trim();
        updatePreview();
        elSlogan.focus();
      });
    });

    setInterval(() => {
      if (!document.hidden) loadRecentSlogans();
    }, 8000);
  });
})();
