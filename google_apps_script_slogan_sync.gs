/**
 * 청담고등학교 학교폭력예방 풋살대회 — 구글시트 양방향 연동 Apps Script
 * - doPost: 웹앱(slogan.html)에서 작성한 [학번, 이름, 학교폭력예방문구]를 시트에 자동 추가
 * - doGet: 현재 구글시트에 남아있는 모든 문구를 반환 (시트에서 행을 삭제하면 전광판에서도 자동 삭제!)
 *
 * [업데이트 방법 — 20초]
 * 1. 구글시트 [확장 프로그램] → [Apps Script] 에 아래 코드를 전체 덮어쓰기 → 저장 (Ctrl+S)
 * 2. 우측 상단 [배포] → [배포 관리] → 연필(수정) 아이콘 클릭
 * 3. 버전: [새 버전] 선택 · 액세스 권한: [모든 사용자] 확인 → [배포] 클릭 (주소 그대로 유지!)
 */
function doPost(e) {
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
    var data = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var studentId = String(data.studentId || '').trim();
    var name = String(data.name || '').trim();
    var text = String(data.text || '').trim();

    if (!text) {
      return ContentService
        .createTextOutput(JSON.stringify({ ok: false, error: 'EMPTY_TEXT' }))
        .setMimeType(ContentService.MimeType.JSON);
    }

    sheet.appendRow([studentId, name, text]);

    return ContentService
      .createTextOutput(JSON.stringify({ ok: true }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ ok: false, error: String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function doGet() {
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
    var values = sheet.getDataRange().getDisplayValues();
    var HEADER_SKIP = { '학번': true, '이름': true, '성명': true, '학교폭력예방문구': true, '예방문구': true, '문구': true };

    var headerIdx = -1;
    for (var i = 0; i < Math.min(values.length, 10); i++) {
      var joined = values[i].join('');
      if (joined.indexOf('학번') !== -1 && (joined.indexOf('이름') !== -1 || joined.indexOf('문구') !== -1)) {
        headerIdx = i;
        break;
      }
    }

    var startRow = headerIdx >= 0 ? headerIdx + 1 : 0;
    var items = [];
    for (var r = startRow; r < values.length; r++) {
      var sid = String(values[r][0] || '').trim();
      var nm = String(values[r][1] || '').trim();
      var txt = String(values[r][2] || '').trim();
      if (!txt) continue;
      if (HEADER_SKIP[sid] || HEADER_SKIP[nm] || HEADER_SKIP[txt]) continue;
      items.push({ studentId: sid, name: nm, text: txt });
    }

    return ContentService
      .createTextOutput(JSON.stringify({ ok: true, service: 'cheongdam-futsal-slogan-sync', items: items }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ ok: false, error: String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}
