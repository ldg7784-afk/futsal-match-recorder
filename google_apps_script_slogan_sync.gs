/**
 * 청담고등학교 학교폭력예방 풋살대회 — 구글시트 자동 저장 Apps Script
 * 대상 시트: https://docs.google.com/spreadsheets/d/1nk9m37omtYcjyPSEvZTbBmx42s6M2vAdys4P0ZaNcTM/edit
 *
 * [설치 방법 — 30초 완료]
 * 1. 위 구글시트 상단 메뉴 [확장 프로그램] → [Apps Script] 클릭
 * 2. 기존 코드를 모두 지우고 아래 코드를 그대로 붙여넣기 → 저장 (Ctrl+S)
 * 3. 우측 상단 [배포] → [새 배포] → 유형: [웹 앱]
 *    - 다음 사용자 권한으로 실행: 나
 *    - 액세스 권한이 있는 사용자: 모든 사용자
 * 4. [배포] 후 생성된 웹 앱 URL(https://script.google.com/macros/s/.../exec)을 복사해
 *    Vercel 환경변수 SLOGAN_SHEET_WEBHOOK_URL 에 등록하면 끝!
 */
function doPost(e) {
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
    var data = JSON.parse(e.postData.contents || '{}');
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
  return ContentService
    .createTextOutput(JSON.stringify({ ok: true, service: 'cheongdam-futsal-slogan-sync' }))
    .setMimeType(ContentService.MimeType.JSON);
}
