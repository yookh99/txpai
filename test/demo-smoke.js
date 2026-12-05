'use strict';
// 브라우저 체험판(dist-demo/) 작동 확인. 먼저 node demo/build.js 실행.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const dir = path.join(__dirname, '..', 'dist-demo');
const SHOT_DIR = process.env.SHOT_DIR || path.join(__dirname, '..', 'e2e-shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

(async () => {
  const server = http.createServer((req, res) => {
    const f = path.join(dir, req.url === '/' ? 'index.html' : path.basename(req.url.split('?')[0]));
    if (!fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
    res.setHeader('Content-Type', types[path.extname(f)] || 'application/octet-stream');
    res.end(fs.readFileSync(f));
  }).listen(0);
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const errors = [];
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 860 } })).newPage();
  page.on('pageerror', (e) => errors.push(e.stack));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const login = async (u) => {
    await page.evaluate(() => { location.hash = '#/login'; });
    await page.waitForSelector('#u');
    await page.fill('#u', u); await page.fill('#p', 'pass1234');
    await page.click('button:has-text("로그인")');
    await page.waitForSelector('.side');
  };
  const step = (m) => console.log(`✓ ${m}`);
  try {
    const t0 = Date.now();
    await page.goto(base);
    await page.waitForSelector('#u', { timeout: 30000 });
    await login('ceo');
    step(`첫 화면·로그인 (${Date.now() - t0}ms)`);
    assert.equal(await page.locator('.side a.on .cnt').innerText(), '1');
    await page.click('tr[data-id]');
    await page.waitForSelector('[data-act="approve"]');
    await page.click('[data-act="approve"]');
    await page.waitForSelector('.badge.b-APPROVED');
    step('대표이사: 결재 대기 1건 승인');

    await page.click('#logout');
    await login('fin');
    await page.evaluate(() => { location.hash = '#/box/payments'; });
    await page.waitForSelector('tr[data-id]');
    assert.equal(await page.locator('tr[data-id]').count(), 2);
    await page.locator('tr[data-id]', { hasText: '원료' }).click();
    await page.waitForSelector('[data-save="1"]');
    await page.click('[data-save="1"]');
    await page.waitForSelector('text=일부 지급');
    await page.setInputFiles('#payfile', { name: 'remittance.pdf', mimeType: 'application/pdf', buffer: Buffer.from('remit') });
    await page.click('#payup');
    await page.waitForSelector('a:has-text("remittance.pdf")');
    await page.click('a:has-text("remittance.pdf")');
    await page.waitForSelector('#demo-dlg:not([hidden])');
    await page.click('[data-x]');
    step('자금·회계: 지급 처리 + 증빙 첨부, 첨부 열기 안내');

    await page.evaluate(() => { location.hash = '#/exports'; });
    await page.click('#dl');
    await page.waitForSelector('#demo-dlg table');
    assert.match(await page.locator('#demo-dlg').innerText(), /예시상사/);
    await page.screenshot({ path: path.join(SHOT_DIR, 'demo-icube.png') });
    await page.click('[data-x]');
    step('iCUBE CSV 미리보기');

    const today = await page.evaluate(async () => (await (await fetch('/api/me')).json()).today);
    await page.evaluate(() => { location.hash = '#/att/monthly'; });
    await page.waitForSelector('table');
    const rows = await page.locator('tbody tr').count();
    assert.ok(rows >= 3, `월 집계 ${rows}행`);
    step(`근태 월 집계 (${today.slice(0, 7)}, ${rows}명)`);

    await page.reload();
    await page.waitForSelector('.side');
    step('새로고침 후에도 로그인·데이터 유지');

    await login('lab');
    assert.equal(await page.locator('.side a.on .cnt').innerText(), '1');
    await page.click('tr[data-id]');
    await page.click('[data-act="approve"]');
    await page.waitForSelector('.badge.b-APPROVED');
    step('팀장: 연차 신청 승인');
    await page.screenshot({ path: path.join(SHOT_DIR, 'demo-doc.png') });

    await page.click('#demo-reset');
    await page.click('#demo-reset-ok');
    await page.waitForSelector('#u', { timeout: 30000 });
    await login('ceo');
    assert.equal(await page.locator('.side a.on .cnt').innerText(), '1');
    step('처음 상태로 초기화');
    assert.deepEqual(errors, []);
    console.log('\n체험판 작동 확인 통과');
  } catch (e) { console.error('✗', e.message, errors); await page.screenshot({ path: path.join(SHOT_DIR, 'demo-fail.png') }); process.exitCode = 1; }
  finally { await browser.close(); server.close(); }
})();
