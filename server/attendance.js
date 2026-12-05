'use strict';
// 근태 계산. 지문인식기는 아직 기종 미확인이라 CSV(사번,일시,단말) 가져오기로 대신한다.
// 지문(생체정보)은 받지 않고 "누가 언제 찍었는지"만 저장한다.

const toMin = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + m; };
const toHHMM = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const dow = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
const isWeekend = (date) => { const d = dow(date); return d === 0 || d === 6; };
const addDays = (date, n) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function eachDate(from, to) { const out = []; for (let d = from; d <= to; d = addDays(d, 1)) out.push(d); return out; }

/**
 * 하루 근태 판정 (순수 함수).
 * @param {object} p { inTime, outTime, site:{work_start,work_end,break_min}, weekend, leave: null|'FULL'|'AM'|'PM' }
 */
function computeDay({ inTime, outTime, site, weekend, leave }) {
  const r = { first_in: inTime || null, last_out: outTime || null, status: 'NORMAL', late_min: 0, early_min: 0, ot_min: 0, work_min: 0 };
  if (leave === 'FULL') { r.status = 'LEAVE'; return r; }
  if (!inTime && !outTime) { r.status = weekend ? 'OFF' : 'ABSENT'; return r; }
  if (!inTime || !outTime || inTime === outTime) { r.status = 'MISSING'; return r; }
  let start = toMin(site.work_start); let end = toMin(site.work_end);
  if (leave === 'AM') start += 4 * 60 + site.break_min;   // 오전반차: 오후 근무부터
  if (leave === 'PM') end = start + 4 * 60;              // 오후반차: 오전 근무까지
  const i = toMin(inTime); const o = toMin(outTime);
  const span = o - i;
  r.work_min = Math.max(0, span - (span > 6 * 60 ? site.break_min : 0));
  if (weekend) { r.status = 'HOLIDAY_WORK'; r.ot_min = r.work_min; return r; }
  r.late_min = Math.max(0, i - start);
  r.early_min = Math.max(0, end - o);
  r.ot_min = Math.max(0, o - Math.max(end, toMin(site.work_end)));
  r.status = r.late_min && r.early_min ? 'LATE_EARLY' : r.late_min ? 'LATE' : r.early_min ? 'EARLY' : 'NORMAL';
  if (leave) r.status = r.late_min || r.early_min ? `HALF_${leave}_${r.status}` : `HALF_${leave}`;
  return r;
}

const STATUS_LABEL = {
  NORMAL: '정상', LATE: '지각', EARLY: '조퇴', LATE_EARLY: '지각·조퇴', ABSENT: '결근', MISSING: '기록 누락',
  LEAVE: '휴가', OFF: '휴무', HOLIDAY_WORK: '휴일근무', HALF_AM: '오전반차', HALF_PM: '오후반차',
};
function statusLabel(s) {
  if (STATUS_LABEL[s]) return STATUS_LABEL[s];
  const m = /^HALF_(AM|PM)_(.+)$/.exec(s);
  return m ? `${STATUS_LABEL[`HALF_${m[1]}`]}·${STATUS_LABEL[m[2]]}` : s;
}

/** 근로기준법 제60조 기준 연차(입사일 기준). 1년 미만: 매월 개근 1일(최대 11일), 1년 이상: 15일 + 2년마다 1일(최대 25일). */
function entitlement(hireDate, asOf) {
  const [hy, hm, hd] = hireDate.split('-').map(Number);
  const [ay, am, ad] = asOf.split('-').map(Number);
  let years = ay - hy - ((am < hm || (am === hm && ad < hd)) ? 1 : 0);
  if (years < 1) {
    let months = (ay - hy) * 12 + (am - hm) - (ad < hd ? 1 : 0);
    months = Math.max(0, Math.min(11, months));
    return { years: 0, days: months, periodStart: hireDate, periodEnd: addDays(`${hy + 1}-${String(hm).padStart(2, '0')}-${String(hd).padStart(2, '0')}`, -1) };
  }
  const days = Math.min(25, 15 + Math.floor((years - 1) / 2));
  const ps = `${hy + years}-${String(hm).padStart(2, '0')}-${String(hd).padStart(2, '0')}`;
  const pe = addDays(`${hy + years + 1}-${String(hm).padStart(2, '0')}-${String(hd).padStart(2, '0')}`, -1);
  return { years, days, periodStart: ps, periodEnd: pe };
}

function leaveDays(type, start, end) {
  if (type === '오전반차' || type === '오후반차') return 0.5;
  return eachDate(start, end).filter((d) => !isWeekend(d)).length;
}

function leaveBalance(db, user, asOf) {
  const ent = entitlement(user.hire_date, asOf);
  const used = db.prepare(`SELECT COALESCE(SUM(days),0) s FROM leaves WHERE user_id=? AND leave_type IN ('연차','오전반차','오후반차')
    AND start_date BETWEEN ? AND ?`).get(user.id, ent.periodStart, ent.periodEnd).s;
  return { ...ent, used, remaining: ent.days - used };
}

function leaveOn(db, userId, date) {
  const l = db.prepare('SELECT leave_type FROM leaves WHERE user_id=? AND ? BETWEEN start_date AND end_date ORDER BY id DESC LIMIT 1').get(userId, date);
  if (!l) return null;
  if (l.leave_type === '오전반차') return 'AM';
  if (l.leave_type === '오후반차') return 'PM';
  return 'FULL';
}

function isClosed(db, siteId, date) {
  return !!db.prepare('SELECT 1 FROM month_close WHERE site_id=? AND ym=?').get(siteId, date.slice(0, 7));
}

/** 한 사람의 하루 근태를 다시 계산해 저장. 정정(corrected=1)된 날은 정정된 시각을 그대로 쓴다. */
function recompute(db, userId, date) {
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(userId);
  const site = db.prepare('SELECT * FROM sites WHERE id=?').get(user.site_id);
  const prev = db.prepare('SELECT * FROM attendance WHERE user_id=? AND work_date=?').get(userId, date);
  let inTime; let outTime;
  if (prev && prev.corrected) { inTime = prev.first_in; outTime = prev.last_out; } else {
    const p = db.prepare(`SELECT MIN(substr(punched_at,12,5)) i, MAX(substr(punched_at,12,5)) o, COUNT(*) c FROM punches
      WHERE emp_no=? AND substr(punched_at,1,10)=?`).get(user.emp_no, date);
    inTime = p.c ? p.i : null; outTime = p.c > 1 ? p.o : null;
  }
  const r = computeDay({ inTime, outTime, site, weekend: isWeekend(date), leave: leaveOn(db, userId, date) });
  db.prepare(`INSERT INTO attendance(user_id,work_date,first_in,last_out,status,late_min,early_min,ot_min,work_min,corrected,note)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,work_date) DO UPDATE SET first_in=excluded.first_in,last_out=excluded.last_out,
    status=excluded.status,late_min=excluded.late_min,early_min=excluded.early_min,ot_min=excluded.ot_min,work_min=excluded.work_min`)
    .run(userId, date, r.first_in, r.last_out, r.status, r.late_min, r.early_min, r.ot_min, r.work_min, prev ? prev.corrected : 0, prev ? prev.note : null);
  return r;
}

/** CSV 가져오기: "사번,YYYY-MM-DD HH:MM[:SS],단말" 한 줄에 한 건. 머리글 줄은 건너뜀. 같은 건은 중복 처리. */
function importPunches(db, csvText, nowStr) {
  const lines = String(csvText).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const res = { inserted: 0, duplicates: 0, errors: [], affected: 0 };
  const affected = new Map();
  const findUser = db.prepare('SELECT id FROM users WHERE emp_no=?');
  const ins = db.prepare('INSERT OR IGNORE INTO punches(emp_no,punched_at,device,imported_at) VALUES (?,?,?,?)');
  lines.forEach((line, idx) => {
    const [emp, dt, device] = line.split(',').map((s) => (s || '').trim());
    if (idx === 0 && !/^\d{4}-\d{2}-\d{2}/.test(dt || '')) return; // 머리글
    const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2})?$/.exec(dt || '');
    if (!m) { res.errors.push(`${idx + 1}행: 일시 형식 오류 (${dt || '없음'})`); return; }
    const u = findUser.get(emp);
    if (!u) { res.errors.push(`${idx + 1}행: 없는 사번 ${emp}`); return; }
    const info = ins.run(emp, `${m[1]} ${m[2]}:${(m[3] || ':00').slice(1)}`, device || null, nowStr);
    if (info.changes) { res.inserted++; affected.set(`${u.id}|${m[1]}`, [u.id, m[1]]); } else res.duplicates++;
  });
  for (const [uid, date] of affected.values()) recompute(db, uid, date);
  res.affected = affected.size;
  return res;
}

/** 정정 반영(근태 정정 결재 완료 시). 마감된 달이면 after_close=1로 남긴다. */
function applyCorrection(db, { userId, date, inTime, outTime, reason, docId, nowStr }) {
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(userId);
  let prev = db.prepare('SELECT * FROM attendance WHERE user_id=? AND work_date=?').get(userId, date);
  if (!prev) { recompute(db, userId, date); prev = db.prepare('SELECT * FROM attendance WHERE user_id=? AND work_date=?').get(userId, date); }
  const fi = inTime || prev.first_in; const lo = outTime || prev.last_out;
  db.prepare('UPDATE attendance SET first_in=?, last_out=?, corrected=1, note=? WHERE user_id=? AND work_date=?').run(fi, lo, `정정: ${reason}`, userId, date);
  const after = recompute(db, userId, date);
  db.prepare('INSERT INTO attendance_changes(user_id,work_date,before_json,after_json,reason,doc_id,after_close,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(userId, date, JSON.stringify(prev), JSON.stringify(after), reason, docId || null, isClosed(db, user.site_id, date) ? 1 : 0, nowStr);
  return after;
}

/** 기간 내 평일에 기록이 없는 직원은 결근으로 채운다(오늘은 진행 중이라 제외). */
function fillRange(db, from, to, today) {
  const last = to < today ? to : addDays(today, -1);
  if (last < from) return;
  const users = db.prepare('SELECT id FROM users WHERE active=1').all();
  const has = db.prepare('SELECT 1 FROM attendance WHERE user_id=? AND work_date=?');
  for (const d of eachDate(from, last)) {
    for (const u of users) if (!has.get(u.id, d)) recompute(db, u.id, d);
  }
}

function monthRange(ym) {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return [`${ym}-01`, `${ym}-${String(last).padStart(2, '0')}`];
}

/** 월 집계(급여용). */
function monthlySummary(db, siteId, ym, today) {
  const [from, to] = monthRange(ym);
  fillRange(db, from, to, today);
  return db.prepare(`SELECT u.emp_no, u.name, u.job_type, d.name dept,
      SUM(CASE WHEN a.status NOT IN ('ABSENT','OFF','LEAVE') THEN 1 ELSE 0 END) work_days,
      SUM(CASE WHEN a.late_min>0 THEN 1 ELSE 0 END) late_count,
      SUM(CASE WHEN a.early_min>0 THEN 1 ELSE 0 END) early_count,
      SUM(CASE WHEN a.status='ABSENT' THEN 1 ELSE 0 END) absent_days,
      SUM(CASE WHEN a.status='MISSING' THEN 1 ELSE 0 END) missing_days,
      SUM(a.ot_min) ot_min, SUM(a.work_min) work_min,
      (SELECT COALESCE(SUM(l.days),0) FROM leaves l WHERE l.user_id=u.id AND l.start_date BETWEEN ? AND ?) leave_days
    FROM users u JOIN departments d ON d.id=u.dept_id
    LEFT JOIN attendance a ON a.user_id=u.id AND a.work_date BETWEEN ? AND ?
    WHERE u.site_id=? AND u.active=1 GROUP BY u.id ORDER BY u.emp_no`).all(from, to, from, to, siteId);
}

module.exports = {
  toMin, toHHMM, isWeekend, addDays, eachDate, computeDay, statusLabel, entitlement, leaveDays, leaveBalance,
  recompute, importPunches, applyCorrection, fillRange, monthlySummary, monthRange, isClosed,
};
