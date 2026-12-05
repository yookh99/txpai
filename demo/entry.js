'use strict';
// 브라우저 체험판: server/ 코드를 그대로 브라우저에서 돌리고, 화면(public/app.js)의 /api 요청을 가로채 넣는다.
// 데이터는 이 브라우저(localStorage)에만 저장된다. 빌드: node demo/build.js
const { Buffer } = require('buffer');
globalThis.Buffer = Buffer;
const initSqlJs = require('sql.js/dist/sql-asm.js');
const sqlite = require('./shims/sqlite');

const KEY = 'txpai-demo-db-v1';
const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } }, del: (k) => { try { localStorage.removeItem(k); } catch { /* 없음 */ } } };
const b64 = { enc: (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }, dec: (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) };

let app; let db; let sid = null; let fresh = false;
const realFetch = window.fetch.bind(window);

async function handle(method, url, { body, type, cookie } = {}) {
  const u = new URL(url, 'http://demo.local');
  const req = { method, path: u.pathname, query: Object.fromEntries(u.searchParams), headers: { cookie: cookie !== undefined ? cookie : (sid ? `sid=${sid}` : ''), 'content-type': type || '' }, raw: body };
  const r = await app.handle(req);
  const sc = r.headers['set-cookie'];
  if (sc && cookie === undefined) { const m = /sid=([^;]*)/.exec(sc); sid = m && m[1] ? m[1] : null; try { sid ? sessionStorage.setItem('sid', sid) : sessionStorage.removeItem('sid'); } catch { /* 없음 */ } }
  return r;
}
const save = () => { if (!ls.set(KEY, b64.enc(db.export()))) console.warn('체험판 저장 공간 부족: 이번 세션에만 유지됩니다.'); };

// 첫 실행 때 써 볼 만한 문서와 출퇴근 기록을 미리 만든다(가상 데이터).
async function seedDemo() {
  const as = async (user) => {
    const lr = await handle('POST', '/api/login', { body: new TextEncoder().encode(JSON.stringify({ username: user, password: 'pass1234' })), type: 'application/json', cookie: '' });
    const s = /sid=([^;]*)/.exec(lr.headers['set-cookie'])[1];
    const call = async (method, url, data) => {
      const r = await handle(method, url, { body: data === undefined ? undefined : new TextEncoder().encode(JSON.stringify(data)), type: 'application/json', cookie: `sid=${s}` });
      const out = JSON.parse(r.body); if (r.status >= 400) throw new Error(`${url}: ${out.error}`); return out;
    };
    call.cookie = `sid=${s}`;
    return call;
  };
  const ceo = await as('ceo'); const head = await as('head'); const fin = await as('fin'); const staff = await as('staff'); const sales = await as('sales');
  const meta = await fin('GET', '/api/meta'); const me = await fin('GET', '/api/me');
  const EMP = { ceo: 'E001', head: 'E002', fin: 'E003', lab: 'E004' };
  const id = (n) => meta.users.find((x) => x.emp_no === EMP[n]).id;
  const today = new Date(`${me.today}T00:00:00Z`);
  const day = (n) => { const d = new Date(today); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const nextWeekday = (n) => { let k = n; while ([0, 6].includes(new Date(`${day(k)}T00:00:00Z`).getUTCDay())) k++; return day(k); };

  // 1) 구매품의 → 대표 승인 → 지출결의 → 본부장·대표 승인 (지급 대기: fin이 지급 처리를 해 볼 수 있음)
  const pr = await head('POST', '/api/docs', { form_code: 'PURCHASE', title: '원료 A 구매 품의', site_id: 2, submit: true,
    data: { supplier: '예시상사', terms: 'FOB, T/T 30일', items: [{ name: '원료 A 25kg', qty: 40, currency: 'USD', unit_price: 120 }] },
    steps: [{ user_id: id('ceo') }], cc: [id('fin')] });
  await ceo('POST', `/api/docs/${pr.id}/act`, { action: 'approve', comment: '진행하세요.' });
  const ex = await fin('POST', '/api/docs', { form_code: 'EXPENSE', title: '원료 A 수입대금 및 통관비 지급', site_id: 2, related_doc_id: pr.id, body: '원품의 승인분 지급 요청드립니다.',
    data: { pay_due: nextWeekday(3), items: [
      { vendor: '예시상사', account: '원재료', desc: '원료 A 1,000kg 대금', currency: 'USD', amount: 4800, fx_rate: 1400 },
      { vendor: '예시관세사', account: '지급수수료', desc: '통관 수수료', currency: 'KRW', amount: 350000 }] },
    steps: [{ user_id: id('head') }, { user_id: id('ceo') }] });
  await fin('POST', `/api/docs/${ex.id}/submit`);
  await head('POST', `/api/docs/${ex.id}/act`, { action: 'approve', comment: '원품의와 금액 확인했습니다.' });
  await ceo('POST', `/api/docs/${ex.id}/act`, { action: 'approve' });

  // 2) 대표이사 결재 대기: 본부장이 올린 지출결의
  const ex2 = await fin('POST', '/api/docs', { form_code: 'EXPENSE', title: '12월 운송비 지급', site_id: 1, body: '정기 운송비입니다.',
    data: { pay_due: nextWeekday(5), items: [{ vendor: '예시물류', account: '운반비', desc: '본사·제2공장 간 운송', currency: 'KRW', amount: 1250000 }] },
    steps: [{ user_id: id('head') }, { user_id: id('ceo') }] });
  await fin('POST', `/api/docs/${ex2.id}/submit`);
  await head('POST', `/api/docs/${ex2.id}/act`, { action: 'approve' });

  // 3) 본부장 결재 대기: 영업 출장경비 (자금·회계 합의 후 본부장)
  await sales('POST', '/api/docs', { form_code: 'TRAVEL', title: '부산 고객사 방문 출장경비', site_id: 3, submit: true,
    data: { period: `${day(-9)} ~ ${day(-8)}`, place: '부산', items: [
      { desc: 'KTX 왕복', account: '여비교통비', currency: 'KRW', amount: 119600 },
      { desc: '숙박 1박', account: '숙박비', currency: 'KRW', amount: 95000 }] },
    steps: [{ user_id: id('fin'), kind: 'AGREEMENT' }, { user_id: id('head') }] });

  // 4) 팀장 결재 대기: 사원 연차 신청
  const lv = nextWeekday(7);
  await staff('POST', '/api/docs', { form_code: 'LEAVE', title: `연차 신청 (${lv.slice(5)})`, site_id: 1, submit: true,
    data: { leave_type: '연차', start_date: lv, end_date: lv, reason: '개인 사유' }, steps: [{ user_id: id('lab') }] });

  // 5) 지난 2주 출퇴근 기록(지문인식기 대신)
  const lines = []; let seed = 11; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const t = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  for (let k = -14; k < 0; k++) {
    const ds = day(k); const wd = new Date(`${ds}T00:00:00Z`).getUTCDay(); if (wd === 0 || wd === 6) continue;
    for (const u of meta.users) {
      if (u.emp_no === 'E999') continue;
      const site = meta.sites.find((s) => s.id === u.site_id); const [sh, sm] = site.work_start.split(':').map(Number); const [eh, em] = site.work_end.split(':').map(Number);
      if (rnd() < 0.03) continue;
      const inMin = sh * 60 + sm - 20 + Math.floor(rnd() * 28);
      const ot = u.job_type === 'production' && rnd() < 0.6 ? 60 + Math.floor(rnd() * 150) : Math.floor(rnd() * 30);
      lines.push(`${u.emp_no},${ds} ${t(inMin)},${site.code}-01`);
      if (rnd() > 0.04) lines.push(`${u.emp_no},${ds} ${t(eh * 60 + em + ot)},${site.code}-01`);
    }
  }
  const r = await handle('POST', '/api/attendance/punches', { body: new TextEncoder().encode(lines.join('\n')), type: 'text/csv', cookie: fin.cookie });
  if (r.status !== 200) throw new Error(r.body);
  db.exec('DELETE FROM sessions'); // 미리 만들 때 쓴 로그인은 지운다
}

const ready = (async () => {
  sqlite.setSQL(await initSqlJs());
  const saved = ls.get(KEY);
  sqlite.store.load = () => { if (!saved) return null; try { return b64.dec(saved); } catch { return null; } };
  fresh = !saved;
  const { createApp } = require('../server/app');
  app = createApp({ dbFile: 'demo' });
  db = app.locals.db;
  try { sid = sessionStorage.getItem('sid'); } catch { /* 없음 */ }
  if (fresh) { await seedDemo(); save(); }
})();

window.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  if (!/^\/api\//.test(url)) return realFetch(input, init);
  await ready;
  const method = (init.method || 'GET').toUpperCase();
  const h = init.headers || {};
  let body; let type = h['content-type'] || '';
  if (typeof init.body === 'string') body = new TextEncoder().encode(init.body);
  else if (init.body instanceof Blob) { body = new Uint8Array(await init.body.arrayBuffer()); type = type || init.body.type; }
  const r = await handle(method, url, { body, type });
  if (method !== 'GET') save();
  const out = typeof r.body === 'string' || r.body instanceof Uint8Array ? r.body : String(r.body ?? '');
  return new Response(out, { status: r.status, headers: { 'content-type': r.headers['content-type'] || 'text/plain' } });
};

// ---- 체험판 안내 띠, 초기화, 내려받기·인쇄 대체
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function dialog(title, html) {
  const d = document.getElementById('demo-dlg');
  d.innerHTML = `<div class="demo-box" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${esc(title)}</h2><button class="btn sm" data-x>닫기</button></div>${html}</div>`;
  d.hidden = false;
  d.querySelector('[data-x]').onclick = () => { d.hidden = true; };
  d.onclick = (e) => { if (e.target === d) d.hidden = true; };
}
function csvTable(text) {
  const rows = text.replace(/^﻿/, '').trim().split(/\r?\n/).map((l) => { const out = []; let cur = ''; let q = false; for (let i = 0; i < l.length; i++) { const c = l[i]; if (q) { if (c === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c; } out.push(cur); return out; });
  return `<div class="scroll" style="max-height:55vh"><table><thead><tr>${rows[0].map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.slice(1).map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${rows[0].length}" class="empty">자료가 없습니다.</td></tr>`}</tbody></table></div>`;
}
document.addEventListener('click', async (e) => {
  const a = e.target.closest && e.target.closest('a[href^="/api/"]');
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute('href');
  const r = await window.fetch(href);
  const text = await r.text();
  if (!r.ok) { let msg = text; try { msg = JSON.parse(text).error; } catch { /* 그대로 */ } dialog('열 수 없음', `<p class="bad">${esc(msg)}</p>`); return; }
  if (/\.csv/.test(href)) {
    dialog('내려받기 미리보기', `<p class="muted small">체험판에서는 파일 내려받기가 막혀 있어 내용을 표로 보여 드립니다. 운영 버전에서는 엑셀용 CSV 파일로 받아집니다.</p>${csvTable(text)}<div class="actions" style="margin-top:10px"><button class="btn" id="demo-copy">CSV 내용 복사</button></div>`);
    document.getElementById('demo-copy').onclick = async () => { try { await navigator.clipboard.writeText(text.replace(/^﻿/, '')); document.getElementById('demo-copy').textContent = '복사했습니다'; } catch { document.getElementById('demo-copy').textContent = '복사가 막혀 있습니다'; } };
  } else if (/^\/api\/attachments\//.test(href)) {
    dialog('첨부파일', `<p><b>${esc(a.textContent)}</b></p><p class="muted small">체험판에서는 파일 내려받기가 막혀 있습니다. 파일은 문서와 함께 저장되어 있고, 운영 버전에서는 눌러서 받을 수 있습니다.</p>`);
  } else {
    let pretty = text; try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch { /* 그대로 */ }
    dialog(href, `<pre style="max-height:60vh;overflow:auto;background:#f0f2f5;padding:10px;border-radius:6px;font-size:12px">${esc(pretty)}</pre>`);
  }
}, true);
window.print = () => dialog('인쇄·PDF', '<p>체험판 화면에서는 브라우저 인쇄가 막혀 있습니다. 운영 버전에서는 결재란이 포함된 문서가 A4로 인쇄되고, PDF로 저장할 수 있습니다.</p>');

document.addEventListener('DOMContentLoaded', () => {
  const bar = document.createElement('div');
  bar.className = 'demo-bar no-print';
  bar.innerHTML = '<span><b>체험판</b> · 서버 없이 이 브라우저 안에서만 돌아갑니다. 입력한 내용은 이 브라우저에만 저장되고, 직원은 모두 가상 인물입니다.</span><button class="btn sm" id="demo-reset">처음 상태로</button>';
  document.body.prepend(bar);
  const dlg = document.createElement('div'); dlg.id = 'demo-dlg'; dlg.hidden = true; document.body.append(dlg);
  document.getElementById('demo-reset').onclick = () => {
    dialog('처음 상태로', '<p>지금까지 체험판에서 만든 문서와 기록을 지우고 예시 데이터로 다시 시작합니다.</p><div class="actions"><button class="btn bad" id="demo-reset-ok">지우고 다시 시작</button></div>');
    document.getElementById('demo-reset-ok').onclick = () => { ls.del(KEY); try { sessionStorage.removeItem('sid'); } catch { /* 없음 */ } location.hash = '#/login'; location.reload(); };
  };
});
