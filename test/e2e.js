'use strict';
// 브라우저 작동 테스트: 실제 화면을 열어 기안 → 결재 → 지급, 근태 가져오기·휴가 신청을 사람이 하듯 진행한다.
// 실행: npm run e2e   (Playwright 필요. 스크린샷은 SHOT_DIR, 기본 ./e2e-shots)
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const { createApp } = require('../server/app');

const SHOT_DIR = process.env.SHOT_DIR || path.join(__dirname, '..', 'e2e-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

(async () => {
  const app = createApp({ now: () => '2026-12-07 10:00:00' });
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  const errors = [];
  const ctxFor = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    return { ctx, page };
  };
  const login = async (page, user) => {
    await page.goto(`${base}/#/login`);
    await page.fill('#u', user); await page.fill('#p', 'pass1234');
    await page.click('button:has-text("로그인")');
    await page.waitForSelector('.side');
  };
  const shot = (page, name) => page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`), fullPage: true });
  const step = (msg) => console.log(`✓ ${msg}`);

  try {
    // 1) 자금·회계 담당: 지출결의 작성(외화 항목 포함) → 결재선 지정 → 첨부 → 상신
    const fin = await ctxFor();
    await login(fin.page, 'fin');
    await fin.page.goto(`${base}/#/new?form=EXPENSE`);
    await fin.page.waitForSelector('#title');
    await fin.page.selectOption('#site', { label: '제2공장' });
    await fin.page.fill('#title', '원료 수입대금 및 통관비 지급');
    await fin.page.fill('#f_pay_due', '2026-12-10');
    const row = (i) => fin.page.locator('table[data-items] tbody tr').nth(i);
    await row(0).locator('[data-c="vendor"]').fill('예시상사');
    await row(0).locator('[data-c="account"]').selectOption('원재료');
    await row(0).locator('[data-c="desc"]').fill('원료 A 1,000kg');
    await row(0).locator('[data-c="currency"]').selectOption('USD');
    await row(0).locator('[data-c="amount"]').fill('4800');
    await row(0).locator('[data-c="amount"]').dispatchEvent('change');
    await row(0).locator('[data-c="fx_rate"]').fill('1400');
    await row(0).locator('[data-c="fx_rate"]').dispatchEvent('change');
    await fin.page.click('[data-add="items"]');
    await row(1).locator('[data-c="vendor"]').fill('예시관세사');
    await row(1).locator('[data-c="account"]').selectOption('지급수수료');
    await row(1).locator('[data-c="desc"]').fill('통관 수수료');
    await row(1).locator('[data-c="amount"]').fill('350000');
    await row(1).locator('[data-c="amount"]').dispatchEvent('change');
    assert.match(await fin.page.locator('tfoot').innerText(), /7,070,000원/);
    await fin.page.fill('#body', '12월 10일 지급 예정. 인보이스 첨부.');
    await fin.page.selectOption('#addUser', { label: '박본부 상무(경영지원본부장) · 경영지원본부' });
    await fin.page.click('#addStep');
    await fin.page.selectOption('#addUser', { label: '김대표 대표이사 · 경영진' });
    await fin.page.click('#addStep');
    await fin.page.setInputFiles('#file', { name: 'invoice.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 sample invoice') });
    await shot(fin.page, '01-지출결의-작성');
    await fin.page.click('#submit');
    await fin.page.waitForSelector('.doc-title');
    const docNo = (await fin.page.locator('.doc-head .muted').first().innerText()).split(' · ')[0];
    assert.equal(docNo, 'P2-2026-0001');
    step(`지출결의 상신 (${docNo}, 합계 7,070,000원, 첨부 1건)`);

    // 2) 본부장: 결재 대기함에서 열고 승인
    const head = await ctxFor();
    await login(head.page, 'head');
    await head.page.click('tr[data-id]');
    await head.page.waitForSelector('#cmt');
    await head.page.fill('#cmt', '원품의와 금액 확인했습니다.');
    await head.page.click('[data-act="approve"]');
    await head.page.waitForSelector('.stamp.APPROVED >> nth=1');
    step('본부장 중간결재(승인)');

    // 3) 대표이사: 최종 승인
    const ceo = await ctxFor();
    await login(ceo.page, 'ceo');
    assert.equal(await ceo.page.locator('.side a.on .cnt').innerText(), '1');
    await ceo.page.click('tr[data-id]');
    await ceo.page.click('[data-act="approve"]');
    await ceo.page.waitForSelector('.badge.b-APPROVED');
    await shot(ceo.page, '02-결재-완료');
    step('대표이사 최종 승인, 결재란·무결성 표시');

    // 4) 자금·회계: 지급 관리에서 지급 완료 처리 + 송금 증빙
    await fin.page.goto(`${base}/#/box/payments`);
    await fin.page.click('tr[data-id]');
    await fin.page.waitForSelector('[data-save="1"]');
    await fin.page.locator('tr[data-pay="1"] [data-f="fee_krw"]').fill('15000');
    await fin.page.click('[data-save="1"]');
    await fin.page.waitForSelector('text=일부 지급');
    await fin.page.setInputFiles('#payfile', { name: 'remittance.pdf', mimeType: 'application/pdf', buffer: Buffer.from('remit') });
    await fin.page.click('#payup');
    await fin.page.waitForSelector('a:has-text("remittance.pdf")');
    await fin.page.click('[data-save="2"]');
    await fin.page.waitForSelector('.badge.b-pay:has-text("지급 완료")');
    await shot(fin.page, '03-지급-처리');
    step('지급 처리 2건 완료 + 송금 증빙 첨부 → 지급 완료');

    // 5) 근태: 예시 지문 기록 가져오기 → 일별 현황 → 월 집계
    await fin.page.goto(`${base}/#/att/import`);
    await fin.page.click('#sample');
    await fin.page.click('#imp');
    await fin.page.waitForSelector('#res .ok');
    const res = await fin.page.locator('#res').innerText();
    step(`출퇴근 기록 가져오기: ${res.split('\n')[0]}`);
    await fin.page.goto(`${base}/#/att/daily?date=2026-12-04&site=2`);
    await fin.page.waitForSelector('.cards');
    await shot(fin.page, '04-일별-근태');
    await fin.page.goto(`${base}/#/att/monthly?ym=2026-12&site=2`);
    await fin.page.waitForSelector('table');
    await shot(fin.page, '05-월-집계');
    step('일별 근태 현황, 월 집계(생산직 초과근무) 화면');

    // 6) 사원: 연차 신청 → 팀장 승인 → 잔여 연차 감소
    const staff = await ctxFor();
    await login(staff.page, 'staff');
    await staff.page.goto(`${base}/#/att/me`);
    const before = await staff.page.locator('.card strong').first().innerText();
    await staff.page.goto(`${base}/#/new?form=LEAVE`);
    await staff.page.waitForSelector('#f_leave_type');
    await staff.page.fill('#title', '연차 신청 (12/10~12/11)');
    await staff.page.selectOption('#f_leave_type', '연차');
    await staff.page.fill('#f_start_date', '2026-12-10');
    await staff.page.fill('#f_end_date', '2026-12-11');
    await staff.page.selectOption('#addUser', { label: '최연구 팀장 · 연구소' });
    await staff.page.click('#addStep');
    await staff.page.click('#submit');
    await staff.page.waitForSelector('.doc-title');
    const lab = await ctxFor();
    await login(lab.page, 'lab');
    await lab.page.click('tr[data-id]');
    await lab.page.click('[data-act="approve"]');
    await lab.page.waitForSelector('.badge.b-APPROVED');
    await staff.page.goto(`${base}/#/att/me`);
    await staff.page.waitForSelector('.card');
    const after = await staff.page.locator('.card strong').first().innerText();
    assert.equal(Number(before) - Number(after), 2);
    await shot(staff.page, '06-내-근태-연차');
    step(`휴가 결재 → 연차 ${before}일 → ${after}일 차감`);

    // 7) 모바일 화면 확인
    const mob = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
    const mp = await mob.newPage();
    mp.on('pageerror', (e) => errors.push(e.message));
    await login(mp, 'ceo');
    await mp.goto(`${base}/#/box/done`);
    await mp.click('tr[data-id]');
    await mp.waitForSelector('.doc-title');
    const sw = await mp.evaluate(() => document.documentElement.scrollWidth);
    await shot(mp, '07-모바일-문서');
    assert.ok(sw <= 400, `모바일 가로 넘침 ${sw}px`);
    step('모바일(390px)에서 문서 열람');

    assert.deepEqual(errors, [], `화면 스크립트 오류: ${errors.join(' / ')}`);
    console.log(`\n브라우저 작동 테스트 통과. 스크린샷: ${SHOT_DIR}`);
  } catch (e) {
    console.error('✗ 실패:', e.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
    server.close();
  }
})();
