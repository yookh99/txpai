'use strict';
// API 통합 테스트: 실제 서버를 임시 포트로 띄우고 시나리오대로 호출한다.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server/app');

let clock = '2026-12-07 10:00:00'; // 월요일
let server; let base;

test.before(async () => {
  const app = createApp({ now: () => clock });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

async function login(username) {
  const r = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: 'pass1234' }) });
  assert.equal(r.status, 200, `${username} 로그인`);
  const sid = r.headers.get('set-cookie').split(';')[0];
  const call = async (method, path, body, headers = {}) => {
    const isJson = body !== undefined && typeof body === 'object' && !(body instanceof Buffer);
    const res = await fetch(base + path, { method, headers: { cookie: sid, ...(isJson ? { 'content-type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : isJson ? JSON.stringify(body) : body });
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data };
  };
  const me = (await call('GET', '/api/me')).data;
  return { call, me };
}

let U = {};
test('로그인 실패와 인증 필요', async () => {
  const bad = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'ceo', password: 'x' }) });
  assert.equal(bad.status, 401);
  assert.equal((await fetch(`${base}/api/me`)).status, 401);
  for (const n of ['ceo', 'head', 'fin', 'lab', 'staff', 'prod1', 'prod2', 'sales']) U[n] = await login(n);
});

test('지출결의: 기안 → 중간결재 → 대표이사 승인 → 지급 처리, 문서번호·중복 지급 방지', async () => {
  const { fin, head, ceo } = U;
  // 원품의(구매품의) 먼저: 본부장 기안 → 대표이사 승인
  const pr = await head.call('POST', '/api/docs', { form_code: 'PURCHASE', title: '원료 구매 품의', site_id: 2, submit: true,
    data: { supplier: '예시상사', items: [{ name: '원료 A 25kg', qty: 40, currency: 'USD', unit_price: 120 }] },
    steps: [{ user_id: ceo.me.id }], cc: [fin.me.id] });
  assert.equal(pr.status, 201, JSON.stringify(pr.data));
  assert.equal((await ceo.call('POST', `/api/docs/${pr.data.id}/act`, { action: 'approve' })).data.status, 'APPROVED');

  const body = { form_code: 'EXPENSE', title: '원료 수입대금 및 통관비', site_id: 2, related_doc_id: pr.data.id,
    data: { pay_due: '2026-12-10', items: [
      { vendor: '예시상사', account: '원재료', desc: '원료 A 대금', currency: 'USD', amount: 4800, fx_rate: 1400 },
      { vendor: '예시관세사', account: '지급수수료', desc: '통관 수수료', currency: 'KRW', amount: 350000 },
    ] }, steps: [{ user_id: head.me.id }, { user_id: ceo.me.id }] };
  const bad = await fin.call('POST', '/api/docs', { ...body, steps: [{ user_id: fin.me.id }] });
  assert.equal(bad.status, 400, '기안자 본인은 결재선 불가');
  const c = await fin.call('POST', '/api/docs', body);
  assert.equal(c.status, 201);
  const id = c.data.id;
  const att = await fin.call('POST', `/api/docs/${id}/attachments?name=invoice.pdf`, Buffer.from('%PDF-1.4 sample'), { 'content-type': 'application/pdf' });
  assert.equal(att.status, 201);
  const s = await fin.call('POST', `/api/docs/${id}/submit`);
  assert.equal(s.data.doc_no, 'P2-2026-0002');

  assert.equal((await ceo.call('POST', `/api/docs/${id}/act`, { action: 'approve' })).status, 403, '순서가 아니면 결재 불가');
  assert.equal((await fin.call('POST', `/api/docs/${id}/attachments?name=x.txt`, Buffer.from('x'))).status, 403, '상신 후 본문 첨부 불가');
  assert.equal((await head.call('POST', `/api/docs/${id}/act`, { action: 'approve', comment: '검토 완료' })).data.status, 'IN_PROGRESS');
  assert.equal((await fin.call('POST', `/api/docs/${id}/withdraw`)).status, 409, '결재 시작 후 회수 불가');
  assert.equal((await ceo.call('POST', `/api/docs/${id}/act`, { action: 'approve' })).data.status, 'APPROVED');

  const doc = (await fin.call('GET', `/api/docs/${id}`)).data;
  assert.equal(doc.total_krw, 4800 * 1400 + 350000);
  assert.equal(doc.hash_ok, true);
  assert.equal(doc.related.id, pr.data.id);
  assert.equal(doc.pay_status, '지급 대기');
  assert.ok(doc.can.pay);

  assert.equal((await U.lab.call('GET', `/api/docs/${id}`)).status, 403, '관계없는 사람은 열람 불가');
  assert.equal((await U.lab.call('POST', `/api/docs/${id}/payments/1`, { status: 'PAID', pay_date: '2026-12-10' })).status, 403);
  assert.equal((await fin.call('POST', `/api/docs/${id}/payments/1`, { status: 'PAID', pay_date: '2026-12-10', fee_krw: 15000 })).status, 200);
  assert.equal((await fin.call('POST', `/api/docs/${id}/payments/1`, { status: 'PAID', pay_date: '2026-12-10' })).status, 409, '중복 지급 방지');
  assert.equal((await fin.call('POST', `/api/docs/${id}/attachments?name=remit.pdf&kind=PAYMENT`, Buffer.from('remit'))).status, 201);
  assert.equal((await fin.call('GET', `/api/docs/${id}`)).data.pay_status, '일부 지급');

  const items = (await fin.call('GET', '/api/expense-items')).data;
  const it = items.find((x) => x.key === 'P2-2026-0002#1');
  assert.equal(it.amount_krw, 6720000);
  assert.equal(it.payment_status, 'PAID');
  assert.equal(it.fee_krw, 15000);
  const csv = (await fin.call('GET', '/api/export/icube.csv?ym=2026-12')).data;
  assert.match(csv, /P2-2026-0002,2,2026-12-07,P2,예시관세사,지급수수료/);
  assert.equal((await U.staff.call('GET', '/api/expense-items')).status, 403);

  const outbox = (await ceo.call('GET', '/api/outbox')).data;
  assert.ok(outbox.some((o) => o.subject.includes('[결재 요청] 원료 수입대금')));
});

test('합의·전결·반려·회수·재기안', async () => {
  const { staff, lab, head, ceo } = U;
  const mk = (title, steps) => staff.call('POST', '/api/docs', { form_code: 'GENERAL', title, body: '내용', steps, submit: true });
  const a = await mk('전결 테스트', [{ user_id: lab.me.id }, { user_id: head.me.id, kind: 'AGREEMENT' }, { user_id: ceo.me.id }]);
  assert.equal((await lab.call('POST', `/api/docs/${a.data.id}/act`, { action: 'final', comment: '팀장 전결' })).data.status, 'APPROVED');
  const ad = (await staff.call('GET', `/api/docs/${a.data.id}`)).data;
  assert.deepEqual(ad.steps.map((s) => s.status), ['APPROVED', 'SKIPPED', 'SKIPPED']);

  const b = await mk('합의 전결 불가', [{ user_id: head.me.id, kind: 'AGREEMENT' }, { user_id: ceo.me.id }]);
  assert.equal((await head.call('POST', `/api/docs/${b.data.id}/act`, { action: 'final' })).status, 400);
  assert.equal((await head.call('POST', `/api/docs/${b.data.id}/act`, { action: 'reject' })).status, 400, '반려 사유 필수');
  assert.equal((await head.call('POST', `/api/docs/${b.data.id}/act`, { action: 'reject', comment: '예산 초과' })).data.status, 'REJECTED');
  const copy = await staff.call('POST', `/api/docs/${b.data.id}/copy`);
  const cd = (await staff.call('GET', `/api/docs/${copy.data.id}`)).data;
  assert.equal(cd.status, 'DRAFT'); assert.equal(cd.steps.length, 2);

  const w = await mk('회수 테스트', [{ user_id: lab.me.id }]);
  assert.equal((await staff.call('POST', `/api/docs/${w.data.id}/withdraw`)).status, 200);
  const wd = (await staff.call('GET', `/api/docs/${w.data.id}`)).data;
  assert.equal(wd.status, 'DRAFT'); assert.ok(wd.doc_no, '회수해도 문서번호 유지');
  assert.equal((await lab.call('GET', '/api/docs?box=pending')).data.length, 0);
});

test('근태: 지문 기록 가져오기 → 지각·OT 판정 → 정정 결재 → 월 마감·급여 CSV', async () => {
  const { fin, prod1, prod2, head } = U;
  const csv = ['사번,일시,단말',
    'E006,2026-12-01 08:25,P2-01', 'E006,2026-12-01 20:30,P2-01',   // 제2공장 08:30~17:30 → OT 180분
    'E007,2026-12-01 08:41,P2-01', 'E007,2026-12-01 17:35,P2-01',   // 지각 11분
    'E007,2026-12-02 08:20,P2-01',                                  // 퇴근 누락
    'E006,2026-12-01 20:30,P2-01',                                  // 중복
    'E404,2026-12-01 09:00,P2-01', 'E006,2026/12/01 9시,P2-01'].join('\n');
  assert.equal((await prod1.call('POST', '/api/attendance/punches', csv, { 'content-type': 'text/csv' })).status, 403);
  const r = (await fin.call('POST', '/api/attendance/punches', csv, { 'content-type': 'text/csv' })).data;
  assert.equal(r.inserted, 5); assert.equal(r.duplicates, 1); assert.equal(r.errors.length, 2);

  const daily = (await fin.call('GET', '/api/attendance/daily?date=2026-12-01&site_id=2')).data;
  const p1 = daily.find((d) => d.emp_no === 'E006'); const p2 = daily.find((d) => d.emp_no === 'E007');
  assert.equal(p1.ot_min, 180); assert.equal(p1.status, 'NORMAL');
  assert.equal(p2.status, 'LATE'); assert.equal(p2.late_min, 11);

  const mine = (await prod2.call('GET', '/api/attendance/me?ym=2026-12')).data;
  assert.equal(mine.days.find((d) => d.work_date === '2026-12-02').status, 'MISSING');
  assert.equal(mine.days.find((d) => d.work_date === '2026-12-03').status, 'ABSENT');

  const fix = await prod2.call('POST', '/api/docs', { form_code: 'ATT_FIX', title: '12/2 퇴근 미인식 정정', submit: true,
    data: { work_date: '2026-12-02', out_time: '17:40', reason: '지문 미인식' }, steps: [{ user_id: prod1.me.id }] });
  assert.equal(fix.status, 201, JSON.stringify(fix.data));
  await prod1.call('POST', `/api/docs/${fix.data.id}/act`, { action: 'approve' });
  const after = (await prod2.call('GET', '/api/attendance/me?ym=2026-12')).data.days.find((d) => d.work_date === '2026-12-02');
  assert.equal(after.status, 'NORMAL'); assert.equal(after.corrected, 1); assert.equal(after.ot_min, 10);

  const m = (await fin.call('GET', '/api/attendance/monthly?site_id=2&ym=2026-12')).data;
  const row = m.rows.find((x) => x.emp_no === 'E006');
  assert.equal(row.ot_min, 180);
  assert.equal(m.changes.length, 1);
  assert.equal((await fin.call('POST', '/api/attendance/close', { site_id: 2, ym: '2026-11' })).status, 200);
  assert.equal((await fin.call('POST', '/api/attendance/close', { site_id: 2, ym: '2026-11' })).status, 409);
  const pay = (await fin.call('GET', '/api/export/payroll.csv?site_id=2&ym=2026-12')).data;
  assert.match(pay, /E006,한생산,생산팀,생산직/);
  assert.equal((await head.call('GET', '/api/attendance/daily')).status, 200);
});

test('휴가: 잔여 연차 확인 → 결재 완료 시 차감·근태 반영', async () => {
  const { staff, lab } = U;
  const before = (await staff.call('GET', '/api/attendance/me?ym=2026-12')).data.leave;
  assert.equal(before.days, 9); // 2026-03-02 입사, 12/7 기준 9개월
  const tooMany = await staff.call('POST', '/api/docs', { form_code: 'LEAVE', title: '장기 휴가', submit: true,
    data: { leave_type: '연차', start_date: '2026-12-14', end_date: '2026-12-31' }, steps: [{ user_id: lab.me.id }] });
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.data.error, /연차가 부족/);
  const ok = await staff.call('POST', '/api/docs', { form_code: 'LEAVE', title: '연차 신청', submit: true,
    data: { leave_type: '연차', start_date: '2026-12-10', end_date: '2026-12-11' }, steps: [{ user_id: lab.me.id }] });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  await lab.call('POST', `/api/docs/${ok.data.id}/act`, { action: 'approve' });
  const me = (await staff.call('GET', '/api/attendance/me?ym=2026-12')).data;
  assert.equal(me.leave.used, 2); assert.equal(me.leave.remaining, 7);
  clock = '2026-12-14 10:00:00';
  const me2 = (await staff.call('GET', '/api/attendance/me?ym=2026-12')).data;
  assert.equal(me2.days.find((d) => d.work_date === '2026-12-10').status, 'LEAVE');
});

test('검색과 문서함', async () => {
  const sent = (await U.fin.call('GET', '/api/docs?box=sent&q=통관')).data;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].pay_status, '일부 지급');
  const payBox = (await U.fin.call('GET', '/api/docs?box=payments')).data;
  assert.ok(payBox.length >= 1);
  assert.equal((await U.staff.call('GET', '/api/docs?box=payments')).data.length, 0);
});
