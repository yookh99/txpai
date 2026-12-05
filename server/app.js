'use strict';
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { openDb, verifyPassword } = require('./db');
const ap = require('./approval');
const att = require('./attendance');
const { FORMS, PAYABLE, krw } = require('./forms');

const SESSION_HOURS = 12;
const MAX_FILE = 10 * 1024 * 1024;

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; // 엑셀 수식 주입 방지
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
const toCsv = (header, rows) => '﻿' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

function createApp({ dbFile = ':memory:', now = () => ap.nowKST() } = {}) {
  const db = openDb(dbFile);
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'DENY');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });

  const cookie = (req) => Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]));
  function auth(req, res, next) {
    const token = cookie(req).sid;
    const s = token && db.prepare('SELECT * FROM sessions WHERE token=?').get(token);
    if (!s || s.expires_at < Date.now()) return res.status(401).json({ error: '로그인이 필요합니다.' });
    req.user = db.prepare('SELECT id,emp_no,username,name,dept_id,site_id,position,job_type,roles,hire_date FROM users WHERE id=? AND active=1').get(s.user_id);
    if (!req.user) return res.status(401).json({ error: '로그인이 필요합니다.' });
    next();
  }
  const need = (role) => (req, res, next) => (ap.hasRole(req.user, role) ? next() : res.status(403).json({ error: '권한이 없습니다.' }));
  const wrap = (fn) => (req, res, next) => { try { const r = fn(req, res); if (r !== undefined && !res.headersSent) res.json(r); } catch (e) { next(e); } };

  // ---- 인증 (운영 시 Microsoft 계정 SSO로 교체 예정)
  app.post('/api/login', wrap((req, res) => {
    const { username, password } = req.body || {};
    const u = db.prepare('SELECT * FROM users WHERE username=? AND active=1').get(String(username || ''));
    if (!u || !verifyPassword(String(password || ''), u.pw_hash)) { res.status(401); return { error: '아이디 또는 비밀번호가 올바르지 않습니다.' }; }
    const token = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO sessions(token,user_id,expires_at) VALUES (?,?,?)').run(token, u.id, Date.now() + SESSION_HOURS * 3600e3);
    res.set('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_HOURS * 3600}`);
    return { ok: true };
  }));
  app.post('/api/logout', wrap((req, res) => {
    const token = cookie(req).sid;
    if (token) db.prepare('DELETE FROM sessions WHERE token=?').run(token);
    res.set('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return { ok: true };
  }));

  app.use('/api', auth);

  // ---- 기본 정보
  app.get('/api/me', wrap((req) => ({ ...req.user, roles: req.user.roles.split(',').filter(Boolean), counts: ap.counts(db, req.user), today: now().slice(0, 10) })));
  app.get('/api/meta', wrap(() => ({
    forms: Object.entries(FORMS).map(([code, f]) => ({ code, ...f })),
    sites: db.prepare('SELECT id,code,name,work_start,work_end,break_min FROM sites ORDER BY id').all(),
    users: db.prepare('SELECT u.id,u.emp_no,u.name,u.position,u.site_id,u.job_type,d.name dept FROM users u JOIN departments d ON d.id=u.dept_id WHERE u.active=1 ORDER BY u.dept_id,u.id').all(),
  })));

  // ---- 전자결재
  app.get('/api/docs', wrap((req) => ap.listBox(db, req.user, String(req.query.box || 'pending'), req.query)));
  app.get('/api/counts', wrap((req) => ap.counts(db, req.user)));
  app.post('/api/docs', wrap((req, res) => {
    const id = ap.createDoc(db, req.user, req.body || {}, now());
    if (req.body && req.body.submit) ap.submit(db, req.user, id, now());
    res.status(201); return { id };
  }));
  app.get('/api/docs/:id', wrap((req) => ap.getDoc(db, req.user, Number(req.params.id))));
  app.put('/api/docs/:id', wrap((req) => {
    const id = Number(req.params.id);
    ap.updateDraft(db, req.user, id, req.body || {}, now());
    if (req.body && req.body.submit) ap.submit(db, req.user, id, now());
    return { id };
  }));
  app.delete('/api/docs/:id', wrap((req) => { ap.deleteDraft(db, req.user, Number(req.params.id)); return { ok: true }; }));
  app.post('/api/docs/:id/submit', wrap((req) => ({ doc_no: ap.submit(db, req.user, Number(req.params.id), now()) })));
  app.post('/api/docs/:id/act', wrap((req) => ({ status: ap.act(db, req.user, Number(req.params.id), req.body || {}, now()) })));
  app.post('/api/docs/:id/withdraw', wrap((req) => { ap.withdraw(db, req.user, Number(req.params.id), now()); return { ok: true }; }));
  app.post('/api/docs/:id/copy', wrap((req) => ({ id: ap.copyDoc(db, req.user, Number(req.params.id), now()) })));
  app.post('/api/docs/:id/payments/:item', wrap((req) => {
    ap.recordPayment(db, req.user, Number(req.params.id), Number(req.params.item), req.body || {}, now());
    return { ok: true };
  }));

  // 첨부: 본문은 파일 그대로(application/octet-stream), 파일명은 쿼리로 받는다.
  app.post('/api/docs/:id/attachments', express.raw({ type: () => true, limit: MAX_FILE }), wrap((req, res) => {
    const doc = db.prepare('SELECT * FROM documents WHERE id=?').get(Number(req.params.id));
    if (!doc) ap.fail(404, '문서를 찾을 수 없습니다.');
    const kind = req.query.kind === 'PAYMENT' ? 'PAYMENT' : 'DOC';
    const d = ap.getDoc(db, req.user, doc.id);
    if (kind === 'DOC' && !d.can.attach) ap.fail(403, '임시저장 상태의 본인 문서에만 첨부할 수 있습니다.');
    if (kind === 'PAYMENT' && !d.can.attach_payment) ap.fail(403, '지급 증빙 첨부 권한이 없습니다.');
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!buf.length) ap.fail(400, '빈 파일입니다.');
    const filename = String(req.query.name || 'file').replace(/[\\/\r\n"]/g, '_').slice(0, 200);
    const sha = crypto.createHash('sha256').update(buf).digest('hex');
    const info = db.prepare('INSERT INTO attachments(doc_id,kind,filename,mime,size,content,sha256,uploaded_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(doc.id, kind, filename, String(req.headers['content-type'] || 'application/octet-stream').slice(0, 100), buf.length, buf, sha, req.user.id, now());
    ap.audit(db, doc.id, req.user.id, kind === 'PAYMENT' ? 'ATTACH_PAYMENT' : 'ATTACH', filename, now());
    res.status(201); return { id: Number(info.lastInsertRowid) };
  }));
  app.get('/api/attachments/:id', (req, res, next) => {
    try {
      const a = db.prepare('SELECT * FROM attachments WHERE id=?').get(Number(req.params.id));
      if (!a) ap.fail(404, '첨부를 찾을 수 없습니다.');
      ap.getDoc(db, req.user, a.doc_id); // 권한 확인
      res.set('Content-Type', 'application/octet-stream');
      res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(a.filename)}`);
      res.send(Buffer.from(a.content));
    } catch (e) { next(e); }
  });
  app.delete('/api/attachments/:id', wrap((req) => {
    const a = db.prepare('SELECT * FROM attachments WHERE id=?').get(Number(req.params.id));
    if (!a) ap.fail(404, '첨부를 찾을 수 없습니다.');
    const d = ap.getDoc(db, req.user, a.doc_id);
    if (!(a.kind === 'DOC' && d.can.attach)) ap.fail(403, '삭제할 수 없습니다.');
    db.prepare('DELETE FROM attachments WHERE id=?').run(a.id);
    return { ok: true };
  }));

  // 지출결의 데이터 API(A50): AI 자동화·자금일보가 읽는 구조화 데이터
  app.get('/api/expense-items', need('finance'), wrap((req) => {
    const rows = db.prepare(`SELECT d.id,d.doc_no,d.form_code,d.title,d.completed_at,d.data_json,s.code site_code,s.name site_name,u.name drafter
      FROM documents d JOIN sites s ON s.id=d.site_id JOIN users u ON u.id=d.drafter_id
      WHERE d.status='APPROVED' AND d.form_code IN ('EXPENSE','TRAVEL') AND (? IS NULL OR substr(d.completed_at,1,10)>=?) ORDER BY d.id`)
      .all(req.query.from || null, req.query.from || null);
    const out = [];
    for (const d of rows) {
      const items = JSON.parse(d.data_json).items || [];
      items.forEach((it, i) => {
        const p = db.prepare('SELECT status,pay_date,paid_krw,fee_krw FROM payments WHERE doc_id=? AND item_no=?').get(d.id, i + 1) || {};
        out.push({ doc_id: d.id, doc_no: d.doc_no, item_no: i + 1, key: `${d.doc_no}#${i + 1}`, form: d.form_code, title: d.title,
          site: d.site_code, site_name: d.site_name, drafter: d.drafter, approved_at: d.completed_at, vendor: it.vendor || null,
          account: it.account || null, desc: it.desc || null, currency: it.currency || 'KRW', amount: Number(it.amount) || 0,
          fx_rate: it.fx_rate ? Number(it.fx_rate) : null, amount_krw: krw(it), payment_status: p.status || 'PENDING',
          pay_date: p.pay_date || null, paid_krw: p.paid_krw ?? null, fee_krw: p.fee_krw ?? null });
      });
    }
    return out;
  }));
  // iCUBE 업로드용 CSV(A47). 열 구성은 경영지원본부 업로드 양식 확인 후 맞춘다.
  app.get('/api/export/icube.csv', need('finance'), (req, res, next) => {
    try {
      const rows = db.prepare(`SELECT d.doc_no,d.completed_at,d.data_json,s.code FROM documents d JOIN sites s ON s.id=d.site_id
        WHERE d.status='APPROVED' AND d.form_code IN ('EXPENSE','TRAVEL') AND substr(d.completed_at,1,7)=? ORDER BY d.id`).all(String(req.query.ym || now().slice(0, 7)));
      const out = [];
      for (const d of rows) (JSON.parse(d.data_json).items || []).forEach((it, i) => out.push([d.doc_no, i + 1, d.completed_at.slice(0, 10), d.code,
        it.vendor || '', it.account || '', it.desc || '', it.currency || 'KRW', it.amount, it.fx_rate || '', krw(it)]));
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', `attachment; filename="icube_${req.query.ym || 'month'}.csv"`);
      res.send(toCsv(['결의번호', '항목', '승인일', '사업장', '거래처', '계정과목', '적요', '통화', '금액', '환율', '원화금액'], out));
    } catch (e) { next(e); }
  });

  // ---- 알림함
  app.get('/api/outbox', wrap((req) => {
    const rows = db.prepare("SELECT id,channel,subject,body,doc_id,created_at,read_at FROM outbox WHERE user_id=? AND channel='Teams' ORDER BY id DESC LIMIT 100").all(req.user.id);
    db.prepare('UPDATE outbox SET read_at=? WHERE user_id=? AND read_at IS NULL').run(now(), req.user.id);
    return rows;
  }));

  // ---- 근태
  app.get('/api/attendance/me', wrap((req) => {
    const ym = String(req.query.ym || now().slice(0, 7));
    const [from, to] = att.monthRange(ym);
    att.fillRange(db, from, to, now().slice(0, 10));
    const days = db.prepare('SELECT * FROM attendance WHERE user_id=? AND work_date BETWEEN ? AND ? ORDER BY work_date').all(req.user.id, from, to)
      .map((r) => ({ ...r, status_label: att.statusLabel(r.status) }));
    const leave = att.leaveBalance(db, req.user, now().slice(0, 10));
    const leaves = db.prepare('SELECT leave_type,start_date,end_date,days FROM leaves WHERE user_id=? ORDER BY start_date DESC LIMIT 20').all(req.user.id);
    return { ym, days, leave, leaves };
  }));
  app.get('/api/attendance/daily', need('hr'), wrap((req) => {
    const date = String(req.query.date || now().slice(0, 10));
    const siteId = Number(req.query.site_id) || null;
    att.fillRange(db, date, date, att.addDays(now().slice(0, 10), 1));
    return db.prepare(`SELECT u.emp_no,u.name,u.position,u.job_type,s.name site,d.name dept,a.* FROM users u
      JOIN sites s ON s.id=u.site_id JOIN departments d ON d.id=u.dept_id
      LEFT JOIN attendance a ON a.user_id=u.id AND a.work_date=? WHERE u.active=1 AND (? IS NULL OR u.site_id=?) ORDER BY u.site_id,u.emp_no`)
      .all(date, siteId, siteId).map((r) => ({ ...r, status_label: r.status ? att.statusLabel(r.status) : '기록 없음' }));
  }));
  app.post('/api/attendance/punches', need('hr'), express.text({ type: () => true, limit: '5mb' }), wrap((req) => att.importPunches(db, req.body, now())));
  app.get('/api/attendance/monthly', need('hr'), wrap((req) => {
    const ym = String(req.query.ym || now().slice(0, 7)); const siteId = Number(req.query.site_id) || 1;
    return { ym, site_id: siteId, closed: att.isClosed(db, siteId, `${ym}-01`), rows: att.monthlySummary(db, siteId, ym, now().slice(0, 10)),
      changes: db.prepare(`SELECT c.*,u.name FROM attendance_changes c JOIN users u ON u.id=c.user_id WHERE u.site_id=? AND substr(c.work_date,1,7)=? ORDER BY c.id`).all(siteId, ym) };
  }));
  app.post('/api/attendance/close', need('hr'), wrap((req) => {
    const { site_id, ym } = req.body || {};
    if (!/^\d{4}-\d{2}$/.test(ym || '')) ap.fail(400, '마감 월 형식은 YYYY-MM입니다.');
    if (att.isClosed(db, Number(site_id), `${ym}-01`)) ap.fail(409, '이미 마감된 월입니다.');
    att.monthlySummary(db, Number(site_id), ym, now().slice(0, 10));
    db.prepare('INSERT INTO month_close(site_id,ym,closed_by,closed_at) VALUES (?,?,?,?)').run(Number(site_id), ym, req.user.id, now());
    return { ok: true };
  }));
  app.get('/api/export/payroll.csv', need('hr'), (req, res, next) => {
    try {
      const ym = String(req.query.ym || now().slice(0, 7)); const siteId = Number(req.query.site_id) || 1;
      const rows = att.monthlySummary(db, siteId, ym, now().slice(0, 10));
      res.set('Content-Type', 'text/csv; charset=utf-8');
      res.set('Content-Disposition', `attachment; filename="payroll_${siteId}_${ym}.csv"`);
      res.send(toCsv(['사번', '이름', '부서', '직군', '출근일수', '지각', '조퇴', '결근', '기록누락', '휴가일수', '근무시간', '초과근무시간'],
        rows.map((r) => [r.emp_no, r.name, r.dept, r.job_type === 'production' ? '생산직' : '사무직', r.work_days, r.late_count, r.early_count,
          r.absent_days, r.missing_days, r.leave_days, (r.work_min / 60).toFixed(1), (r.ot_min / 60).toFixed(1)])));
    } catch (e) { next(e); }
  });

  app.use('/api', (req, res) => res.status(404).json({ error: '없는 주소입니다.' }));
  app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof ap.HttpError) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: '파일이 너무 큽니다(최대 10MB).' });
    console.error(err);
    res.status(500).json({ error: '서버 오류가 발생했습니다.' });
  });

  app.locals.db = db;
  app.locals.db = db; // 체험판(demo/)이 저장할 때 사용
  return app;
}

module.exports = { createApp, toCsv };
