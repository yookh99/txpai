'use strict';
// 전자결재 도메인 로직: 상태 전이, 문서번호, 결재 완료 후 처리(휴가·근태 정정·지급 항목).
const crypto = require('node:crypto');
const { FORMS, PAYABLE, krw, validate } = require('./forms');
const att = require('./attendance');

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };

function nowKST(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

const STATUS_LABEL = { DRAFT: '임시저장', IN_PROGRESS: '진행 중', APPROVED: '결재 완료', REJECTED: '반려' };
const hasRole = (user, r) => String(user.roles).split(',').includes(r) || String(user.roles).split(',').includes('admin');

function audit(db, docId, userId, action, detail, ts) {
  db.prepare('INSERT INTO audit_logs(doc_id,user_id,action,detail,created_at) VALUES (?,?,?,?,?)').run(docId, userId, action, detail || null, ts);
}
// 실제 운영에서는 Outlook 메일·Teams로 발송. 시제품은 알림함(outbox)에 기록한다.
function notify(db, userId, subject, body, docId, ts) {
  const ins = db.prepare('INSERT INTO outbox(user_id,channel,subject,body,doc_id,created_at) VALUES (?,?,?,?,?,?)');
  ins.run(userId, 'Outlook', subject, body, docId, ts);
  ins.run(userId, 'Teams', subject, body, docId, ts);
}

function loadDoc(db, id) {
  const doc = db.prepare('SELECT * FROM documents WHERE id=?').get(id);
  if (!doc) fail(404, '문서를 찾을 수 없습니다.');
  return doc;
}
function stepsOf(db, id) { return db.prepare('SELECT * FROM approval_steps WHERE doc_id=? ORDER BY seq').all(id); }

function canView(db, user, doc) {
  if (doc.drafter_id === user.id || hasRole(user, 'admin')) return true;
  if (db.prepare("SELECT 1 FROM approval_steps WHERE doc_id=? AND user_id=? AND status<>'WAITING'").get(doc.id, user.id)) return true;
  if (doc.status !== 'DRAFT' && db.prepare('SELECT 1 FROM approval_steps WHERE doc_id=? AND user_id=?').get(doc.id, user.id)) return true;
  if (doc.status !== 'DRAFT' && db.prepare('SELECT 1 FROM doc_cc WHERE doc_id=? AND user_id=?').get(doc.id, user.id)) return true;
  if (doc.status === 'APPROVED' && PAYABLE.has(doc.form_code) && hasRole(user, 'finance')) return true;
  return false;
}

function checkLine(db, user, steps, cc) {
  if (!Array.isArray(steps)) fail(400, '결재선이 올바르지 않습니다.');
  const seen = new Set();
  for (const s of steps) {
    const uid = Number(s.user_id);
    if (!db.prepare('SELECT 1 FROM users WHERE id=? AND active=1').get(uid)) fail(400, '결재선에 없는 사용자가 있습니다.');
    if (uid === user.id) fail(400, '기안자 본인은 결재선에 넣을 수 없습니다.');
    if (seen.has(uid)) fail(400, '같은 사람이 결재선에 두 번 들어갔습니다.');
    if (!['APPROVAL', 'AGREEMENT'].includes(s.kind || 'APPROVAL')) fail(400, '결재 유형이 올바르지 않습니다.');
    seen.add(uid);
  }
  for (const c of cc || []) if (!db.prepare('SELECT 1 FROM users WHERE id=?').get(Number(c))) fail(400, '참조자에 없는 사용자가 있습니다.');
}

function writeLine(db, docId, steps, cc) {
  db.prepare('DELETE FROM approval_steps WHERE doc_id=?').run(docId);
  db.prepare('DELETE FROM doc_cc WHERE doc_id=?').run(docId);
  steps.forEach((s, i) => db.prepare('INSERT INTO approval_steps(doc_id,seq,user_id,kind) VALUES (?,?,?,?)').run(docId, i + 1, Number(s.user_id), s.kind || 'APPROVAL'));
  [...new Set((cc || []).map(Number))].forEach((c) => db.prepare('INSERT INTO doc_cc(doc_id,user_id) VALUES (?,?)').run(docId, c));
}

function checkRelated(db, user, relatedId) {
  if (!relatedId) return null;
  const rel = db.prepare('SELECT * FROM documents WHERE id=?').get(Number(relatedId));
  if (!rel || !canView(db, user, rel)) fail(400, '관련문서를 볼 권한이 없거나 문서가 없습니다.');
  return rel.id;
}

function createDoc(db, user, p, ts) {
  if (!FORMS[p.form_code]) fail(400, '알 수 없는 양식입니다.');
  if (!String(p.title || '').trim()) fail(400, '제목을 입력하세요.');
  const siteId = Number(p.site_id) || user.site_id;
  if (!db.prepare('SELECT 1 FROM sites WHERE id=?').get(siteId)) fail(400, '사업장이 올바르지 않습니다.');
  checkLine(db, user, p.steps || [], p.cc);
  const rel = checkRelated(db, user, p.related_doc_id);
  const info = db.prepare(`INSERT INTO documents(form_code,title,body,data_json,site_id,drafter_id,status,related_doc_id,created_at)
    VALUES (?,?,?,?,?,?,'DRAFT',?,?)`).run(p.form_code, String(p.title).trim(), p.body || '', JSON.stringify(p.data || {}), siteId, user.id, rel, ts);
  const id = Number(info.lastInsertRowid);
  writeLine(db, id, p.steps || [], p.cc);
  audit(db, id, user.id, 'CREATE', null, ts);
  return id;
}

function updateDraft(db, user, id, p, ts) {
  const doc = loadDoc(db, id);
  if (doc.drafter_id !== user.id) fail(403, '본인이 작성한 문서만 수정할 수 있습니다.');
  if (doc.status !== 'DRAFT') fail(409, '임시저장 상태에서만 수정할 수 있습니다.');
  if (!String(p.title || '').trim()) fail(400, '제목을 입력하세요.');
  checkLine(db, user, p.steps || [], p.cc);
  const rel = checkRelated(db, user, p.related_doc_id);
  db.prepare('UPDATE documents SET title=?, body=?, data_json=?, site_id=?, related_doc_id=? WHERE id=?')
    .run(String(p.title).trim(), p.body || '', JSON.stringify(p.data || {}), Number(p.site_id) || doc.site_id, rel, id);
  writeLine(db, id, p.steps || [], p.cc);
  audit(db, id, user.id, 'UPDATE', null, ts);
}

function deleteDraft(db, user, id) {
  const doc = loadDoc(db, id);
  if (doc.drafter_id !== user.id || doc.status !== 'DRAFT' || doc.doc_no) fail(409, '번호가 부여되지 않은 본인 임시저장 문서만 삭제할 수 있습니다.');
  db.prepare('DELETE FROM documents WHERE id=?').run(id);
}

function nextDocNo(db, siteId, ts) {
  const site = db.prepare('SELECT code FROM sites WHERE id=?').get(siteId);
  const year = Number(ts.slice(0, 4));
  db.prepare('INSERT INTO doc_seq(site_code,year,last) VALUES (?,?,1) ON CONFLICT(site_code,year) DO UPDATE SET last=last+1').run(site.code, year);
  const { last } = db.prepare('SELECT last FROM doc_seq WHERE site_code=? AND year=?').get(site.code, year);
  return `${site.code}-${year}-${String(last).padStart(4, '0')}`;
}

function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function submit(db, user, id, ts) {
  return tx(db, () => {
    const doc = loadDoc(db, id);
    if (doc.drafter_id !== user.id) fail(403, '본인이 작성한 문서만 상신할 수 있습니다.');
    if (doc.status !== 'DRAFT') fail(409, '이미 상신된 문서입니다.');
    const data = JSON.parse(doc.data_json);
    const err = validate(doc.form_code, data);
    if (err) fail(400, err);
    const steps = stepsOf(db, id);
    if (!steps.length) fail(400, '결재선을 1명 이상 지정하세요.');
    if (doc.form_code === 'LEAVE' && ['연차', '오전반차', '오후반차'].includes(data.leave_type)) {
      const need = att.leaveDays(data.leave_type, data.start_date, data.end_date);
      const bal = att.leaveBalance(db, user, data.start_date);
      const pending = db.prepare(`SELECT data_json FROM documents WHERE drafter_id=? AND form_code='LEAVE' AND status='IN_PROGRESS'`).all(user.id)
        .map((r) => JSON.parse(r.data_json)).filter((d) => ['연차', '오전반차', '오후반차'].includes(d.leave_type))
        .reduce((s, d) => s + att.leaveDays(d.leave_type, d.start_date, d.end_date), 0);
      if (need > bal.remaining - pending) fail(400, `연차가 부족합니다. 남은 연차 ${bal.remaining - pending}일, 신청 ${need}일`);
    }
    const docNo = doc.doc_no || nextDocNo(db, doc.site_id, ts);
    db.prepare("UPDATE documents SET status='IN_PROGRESS', doc_no=?, submitted_at=? WHERE id=?").run(docNo, ts, id);
    db.prepare("UPDATE approval_steps SET status='WAITING', comment=NULL, acted_at=NULL, final=0 WHERE doc_id=?").run(id);
    db.prepare("UPDATE approval_steps SET status='PENDING' WHERE doc_id=? AND seq=1").run(id);
    audit(db, id, user.id, 'SUBMIT', docNo, ts);
    notify(db, steps[0].user_id, `[결재 요청] ${doc.title}`, `${user.name}님이 결재를 요청했습니다. (${docNo})`, id, ts);
    return docNo;
  });
}

function contentHash(db, docId) {
  const doc = db.prepare('SELECT doc_no,form_code,title,body,data_json,site_id,drafter_id,related_doc_id,submitted_at FROM documents WHERE id=?').get(docId);
  const steps = db.prepare('SELECT seq,user_id,kind,status,comment,acted_at,final FROM approval_steps WHERE doc_id=? ORDER BY seq').all(docId);
  const files = db.prepare("SELECT sha256 FROM attachments WHERE doc_id=? AND kind='DOC' ORDER BY id").all(docId);
  return crypto.createHash('sha256').update(JSON.stringify({ doc, steps, files })).digest('hex');
}

function onApproved(db, doc, ts) {
  const data = JSON.parse(doc.data_json);
  if (doc.form_code === 'LEAVE') {
    const days = att.leaveDays(data.leave_type, data.start_date, data.end_date);
    db.prepare('INSERT INTO leaves(user_id,doc_id,leave_type,start_date,end_date,days,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(doc.drafter_id, doc.id, data.leave_type, data.start_date, data.end_date, days, ts);
    for (const d of att.eachDate(data.start_date, data.end_date)) att.recompute(db, doc.drafter_id, d);
  }
  if (doc.form_code === 'ATT_FIX') {
    att.applyCorrection(db, { userId: doc.drafter_id, date: data.work_date, inTime: data.in_time, outTime: data.out_time,
      reason: data.reason, docId: doc.id, nowStr: ts });
  }
  if (PAYABLE.has(doc.form_code)) {
    (data.items || []).forEach((_, i) => db.prepare('INSERT OR IGNORE INTO payments(doc_id,item_no) VALUES (?,?)').run(doc.id, i + 1));
    for (const f of db.prepare("SELECT id FROM users WHERE active=1 AND (','||roles||',') LIKE '%,finance,%'").all()) {
      notify(db, f.id, `[지급 대기] ${doc.title}`, `결재가 끝난 지출 문서가 지급을 기다립니다. (${doc.doc_no})`, doc.id, ts);
    }
  }
}

function act(db, user, id, { action, comment }, ts) {
  return tx(db, () => {
    const doc = loadDoc(db, id);
    if (doc.status !== 'IN_PROGRESS') fail(409, '진행 중인 문서가 아닙니다.');
    const step = db.prepare("SELECT * FROM approval_steps WHERE doc_id=? AND status='PENDING'").get(id);
    if (!step || step.user_id !== user.id) fail(403, '지금 결재할 차례가 아닙니다.');
    if (!['approve', 'reject', 'final'].includes(action)) fail(400, '알 수 없는 처리입니다.');
    if (action === 'final' && step.kind !== 'APPROVAL') fail(400, '합의 단계에서는 전결할 수 없습니다.');
    if (action === 'reject' && !String(comment || '').trim()) fail(400, '반려 사유를 입력하세요.');
    const drafter = db.prepare('SELECT * FROM users WHERE id=?').get(doc.drafter_id);
    if (action === 'reject') {
      db.prepare("UPDATE approval_steps SET status='REJECTED', comment=?, acted_at=? WHERE id=?").run(comment, ts, step.id);
      db.prepare("UPDATE approval_steps SET status='SKIPPED' WHERE doc_id=? AND status='WAITING'").run(id);
      db.prepare("UPDATE documents SET status='REJECTED', completed_at=? WHERE id=?").run(ts, id);
      audit(db, id, user.id, 'REJECT', comment, ts);
      notify(db, drafter.id, `[반려] ${doc.title}`, `${user.name}님이 반려했습니다: ${comment}`, id, ts);
      return 'REJECTED';
    }
    db.prepare("UPDATE approval_steps SET status='APPROVED', comment=?, acted_at=?, final=? WHERE id=?")
      .run(comment || null, ts, action === 'final' ? 1 : 0, step.id);
    audit(db, id, user.id, action === 'final' ? 'FINAL_APPROVE' : (step.kind === 'AGREEMENT' ? 'AGREE' : 'APPROVE'), comment, ts);
    const next = action === 'final' ? null : db.prepare("SELECT * FROM approval_steps WHERE doc_id=? AND status='WAITING' ORDER BY seq LIMIT 1").get(id);
    if (next) {
      db.prepare("UPDATE approval_steps SET status='PENDING' WHERE id=?").run(next.id);
      notify(db, next.user_id, `[결재 요청] ${doc.title}`, `${drafter.name}님의 문서가 결재를 기다립니다. (${doc.doc_no})`, id, ts);
      return 'IN_PROGRESS';
    }
    db.prepare("UPDATE approval_steps SET status='SKIPPED' WHERE doc_id=? AND status='WAITING'").run(id);
    db.prepare("UPDATE documents SET status='APPROVED', completed_at=? WHERE id=?").run(ts, id);
    db.prepare('UPDATE documents SET content_hash=? WHERE id=?').run(contentHash(db, id), id);
    onApproved(db, loadDoc(db, id), ts);
    notify(db, drafter.id, `[결재 완료] ${doc.title}`, `문서가 최종 승인되었습니다. (${doc.doc_no})`, id, ts);
    for (const c of db.prepare('SELECT user_id FROM doc_cc WHERE doc_id=?').all(id)) notify(db, c.user_id, `[참조] ${doc.title}`, `결재가 끝난 문서가 공유되었습니다. (${doc.doc_no})`, id, ts);
    return 'APPROVED';
  });
}

function withdraw(db, user, id, ts) {
  return tx(db, () => {
    const doc = loadDoc(db, id);
    if (doc.drafter_id !== user.id) fail(403, '본인 문서만 회수할 수 있습니다.');
    if (doc.status !== 'IN_PROGRESS') fail(409, '진행 중인 문서만 회수할 수 있습니다.');
    if (db.prepare("SELECT 1 FROM approval_steps WHERE doc_id=? AND status='APPROVED'").get(id)) fail(409, '이미 결재가 시작되어 회수할 수 없습니다.');
    db.prepare("UPDATE documents SET status='DRAFT' WHERE id=?").run(id);
    db.prepare("UPDATE approval_steps SET status='WAITING' WHERE doc_id=?").run(id);
    audit(db, id, user.id, 'WITHDRAW', null, ts);
  });
}

function copyDoc(db, user, id, ts) {
  const doc = loadDoc(db, id);
  if (doc.drafter_id !== user.id) fail(403, '본인 문서만 재기안할 수 있습니다.');
  const steps = stepsOf(db, id).map((s) => ({ user_id: s.user_id, kind: s.kind }));
  const cc = db.prepare('SELECT user_id FROM doc_cc WHERE doc_id=?').all(id).map((r) => r.user_id);
  const newId = createDoc(db, user, { form_code: doc.form_code, title: doc.title, body: doc.body, data: JSON.parse(doc.data_json),
    site_id: doc.site_id, related_doc_id: doc.related_doc_id, steps, cc }, ts);
  audit(db, newId, user.id, 'COPY', `원문서 ${doc.doc_no || doc.id}`, ts);
  return newId;
}

function recordPayment(db, user, id, itemNo, p, ts) {
  if (!hasRole(user, 'finance')) fail(403, '지급 처리 권한이 없습니다.');
  const doc = loadDoc(db, id);
  if (doc.status !== 'APPROVED' || !PAYABLE.has(doc.form_code)) fail(409, '결재 완료된 지출 문서만 지급 처리할 수 있습니다.');
  const pay = db.prepare('SELECT * FROM payments WHERE doc_id=? AND item_no=?').get(id, itemNo);
  if (!pay) fail(404, '지급 항목이 없습니다.');
  if (!['PENDING', 'PAID', 'HOLD'].includes(p.status)) fail(400, '지급 상태가 올바르지 않습니다.');
  if (pay.status === 'PAID' && p.status === 'PAID') fail(409, '이미 지급 완료된 항목입니다. (중복 지급 방지)');
  if (p.status === 'PAID' && !/^\d{4}-\d{2}-\d{2}$/.test(p.pay_date || '')) fail(400, '지급일을 입력하세요.');
  const item = JSON.parse(doc.data_json).items[itemNo - 1];
  const paid = p.status === 'PAID' ? (p.paid_krw !== undefined && p.paid_krw !== '' ? Number(p.paid_krw) : krw(item)) : null;
  db.prepare('UPDATE payments SET status=?, pay_date=?, paid_krw=?, fee_krw=?, memo=?, recorded_by=?, recorded_at=? WHERE id=?')
    .run(p.status, p.status === 'PAID' ? p.pay_date : null, paid, Number(p.fee_krw) || 0, p.memo || null, user.id, ts, pay.id);
  audit(db, id, user.id, `PAYMENT_${p.status}`, `항목 ${itemNo} ${paid ?? ''}`, ts);
}

function payStatus(db, docId) {
  const rows = db.prepare('SELECT status FROM payments WHERE doc_id=?').all(docId);
  if (!rows.length) return null;
  if (rows.every((r) => r.status === 'PAID')) return '지급 완료';
  if (rows.some((r) => r.status === 'HOLD')) return '지급 보류';
  if (rows.some((r) => r.status === 'PAID')) return '일부 지급';
  return '지급 대기';
}

function getDoc(db, user, id) {
  const doc = loadDoc(db, id);
  if (!canView(db, user, doc)) fail(403, '이 문서를 볼 권한이 없습니다.');
  db.prepare('UPDATE doc_cc SET read_at=COALESCE(read_at,?) WHERE doc_id=? AND user_id=?').run(nowKST(), id, user.id);
  const name = (uid) => db.prepare('SELECT u.id,u.name,u.position,d.name dept FROM users u JOIN departments d ON d.id=u.dept_id WHERE u.id=?').get(uid);
  const steps = stepsOf(db, id).map((s) => ({ ...s, user: name(s.user_id) }));
  const pending = steps.find((s) => s.status === 'PENDING');
  const data = JSON.parse(doc.data_json);
  const isFinance = hasRole(user, 'finance');
  const rel = doc.related_doc_id ? db.prepare('SELECT id,doc_no,title,status FROM documents WHERE id=?').get(doc.related_doc_id) : null;
  return {
    ...doc, data, data_json: undefined, form_name: FORMS[doc.form_code].name, status_label: STATUS_LABEL[doc.status],
    site: db.prepare('SELECT id,code,name FROM sites WHERE id=?').get(doc.site_id),
    drafter: name(doc.drafter_id), steps,
    cc: db.prepare('SELECT u.id,u.name,u.position,c.read_at FROM doc_cc c JOIN users u ON u.id=c.user_id WHERE c.doc_id=?').all(id),
    attachments: db.prepare('SELECT id,kind,filename,mime,size,sha256,created_at FROM attachments WHERE doc_id=? ORDER BY id').all(id),
    payments: db.prepare('SELECT p.*, u.name recorded_by_name FROM payments p LEFT JOIN users u ON u.id=p.recorded_by WHERE doc_id=? ORDER BY item_no').all(id),
    pay_status: payStatus(db, id),
    related: rel && canView(db, user, loadDoc(db, rel.id)) ? rel : null,
    history: db.prepare('SELECT a.action,a.detail,a.created_at,u.name FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id WHERE a.doc_id=? ORDER BY a.id').all(id),
    total_krw: Array.isArray(data.items) ? data.items.reduce((s, it) => s + krw(it), 0) : null,
    hash_ok: doc.content_hash ? doc.content_hash === contentHash(db, id) : null,
    can: {
      edit: doc.status === 'DRAFT' && doc.drafter_id === user.id,
      act: !!pending && pending.user_id === user.id,
      final: !!pending && pending.user_id === user.id && pending.kind === 'APPROVAL',
      withdraw: doc.status === 'IN_PROGRESS' && doc.drafter_id === user.id && !steps.some((s) => s.status === 'APPROVED'),
      copy: doc.drafter_id === user.id && doc.status !== 'DRAFT',
      pay: isFinance && doc.status === 'APPROVED' && PAYABLE.has(doc.form_code),
      attach: (doc.status === 'DRAFT' && doc.drafter_id === user.id),
      attach_payment: isFinance && doc.status === 'APPROVED' && PAYABLE.has(doc.form_code),
    },
  };
}

const BOX_SQL = {
  pending: `SELECT d.* FROM documents d JOIN approval_steps s ON s.doc_id=d.id WHERE s.user_id=:u AND s.status='PENDING'`,
  drafts: `SELECT d.* FROM documents d WHERE d.drafter_id=:u AND d.status='DRAFT'`,
  sent: `SELECT d.* FROM documents d WHERE d.drafter_id=:u AND d.status<>'DRAFT'`,
  done: `SELECT DISTINCT d.* FROM documents d LEFT JOIN approval_steps s ON s.doc_id=d.id
         WHERE d.status IN ('APPROVED','REJECTED') AND (d.drafter_id=:u OR (s.user_id=:u AND s.status IN ('APPROVED','REJECTED')))`,
  processed: `SELECT DISTINCT d.* FROM documents d JOIN approval_steps s ON s.doc_id=d.id WHERE s.user_id=:u AND s.status IN ('APPROVED','REJECTED')`,
  cc: `SELECT d.* FROM documents d JOIN doc_cc c ON c.doc_id=d.id WHERE c.user_id=:u AND d.status<>'DRAFT'`,
  payments: `SELECT d.* FROM documents d WHERE d.status='APPROVED' AND d.form_code IN ('EXPENSE','TRAVEL') AND :fin=1`,
  all: `SELECT d.* FROM documents d WHERE d.status<>'DRAFT' AND :admin=1`,
};

function listBox(db, user, box, { q, form, from, to } = {}) {
  const base = BOX_SQL[box];
  if (!base) fail(400, '알 수 없는 문서함입니다.');
  let sql = `SELECT x.*, u.name drafter_name, s.name site_name FROM (${base}) x JOIN users u ON u.id=x.drafter_id JOIN sites s ON s.id=x.site_id WHERE 1=1`;
  const params = { u: user.id, fin: hasRole(user, 'finance') ? 1 : 0, admin: hasRole(user, 'admin') ? 1 : 0 };
  if (q) { sql += ' AND (x.title LIKE :q OR x.doc_no LIKE :q OR u.name LIKE :q OR x.body LIKE :q)'; params.q = `%${q}%`; }
  if (form) { sql += ' AND x.form_code=:form'; params.form = form; }
  if (from) { sql += ' AND substr(COALESCE(x.submitted_at,x.created_at),1,10)>=:from'; params.from = from; }
  if (to) { sql += ' AND substr(COALESCE(x.submitted_at,x.created_at),1,10)<=:to'; params.to = to; }
  sql += ' ORDER BY COALESCE(x.submitted_at,x.created_at) DESC, x.id DESC LIMIT 200';
  const used = Object.fromEntries(Object.entries(params).filter(([k]) => new RegExp(`:${k}\\b`).test(sql)));
  return db.prepare(sql).all(used).map((d) => ({
    id: d.id, doc_no: d.doc_no, form_code: d.form_code, form_name: FORMS[d.form_code].name, title: d.title, status: d.status,
    status_label: STATUS_LABEL[d.status], drafter_name: d.drafter_name, site_name: d.site_name,
    submitted_at: d.submitted_at, created_at: d.created_at, completed_at: d.completed_at, pay_status: payStatus(db, d.id),
  }));
}

function counts(db, user) {
  const c = (sql, ...a) => db.prepare(sql).get(...a).c;
  return {
    pending: c("SELECT COUNT(*) c FROM approval_steps WHERE user_id=? AND status='PENDING'", user.id),
    drafts: c("SELECT COUNT(*) c FROM documents WHERE drafter_id=? AND status='DRAFT'", user.id),
    cc: c("SELECT COUNT(*) c FROM doc_cc c JOIN documents d ON d.id=c.doc_id WHERE c.user_id=? AND c.read_at IS NULL AND d.status<>'DRAFT'", user.id),
    payments: hasRole(user, 'finance') ? c("SELECT COUNT(DISTINCT doc_id) c FROM payments WHERE status<>'PAID'") : 0,
    outbox: c('SELECT COUNT(*) c FROM outbox WHERE user_id=? AND read_at IS NULL AND channel=\'Teams\'', user.id),
  };
}

module.exports = {
  HttpError, fail, nowKST, hasRole, canView, createDoc, updateDraft, deleteDraft, submit, act, withdraw, copyDoc,
  recordPayment, getDoc, listBox, counts, contentHash, audit, STATUS_LABEL, tx,
};
