'use strict';
// SQLite 스키마와 예시 데이터. Node 22 내장 node:sqlite 사용(별도 설치 불필요).
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');

const SCHEMA = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS sites (id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  work_start TEXT NOT NULL DEFAULT '09:00', work_end TEXT NOT NULL DEFAULT '18:00', break_min INTEGER NOT NULL DEFAULT 60);
CREATE TABLE IF NOT EXISTS departments (id INTEGER PRIMARY KEY, name TEXT NOT NULL, site_id INTEGER REFERENCES sites(id));
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, emp_no TEXT UNIQUE NOT NULL, username TEXT UNIQUE NOT NULL, pw_hash TEXT NOT NULL,
  name TEXT NOT NULL, dept_id INTEGER REFERENCES departments(id), site_id INTEGER REFERENCES sites(id),
  position TEXT NOT NULL, job_type TEXT NOT NULL DEFAULT 'office', roles TEXT NOT NULL DEFAULT '',
  hire_date TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY, doc_no TEXT UNIQUE, form_code TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
  data_json TEXT NOT NULL DEFAULT '{}', site_id INTEGER NOT NULL REFERENCES sites(id), drafter_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'DRAFT', related_doc_id INTEGER REFERENCES documents(id),
  created_at TEXT NOT NULL, submitted_at TEXT, completed_at TEXT, content_hash TEXT);
CREATE TABLE IF NOT EXISTS approval_steps (
  id INTEGER PRIMARY KEY, doc_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id), kind TEXT NOT NULL DEFAULT 'APPROVAL', status TEXT NOT NULL DEFAULT 'WAITING',
  comment TEXT, acted_at TEXT, final INTEGER NOT NULL DEFAULT 0, UNIQUE(doc_id, seq));
CREATE TABLE IF NOT EXISTS doc_cc (doc_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id),
  read_at TEXT, PRIMARY KEY(doc_id, user_id));
CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY, doc_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT 'DOC',
  filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, content BLOB NOT NULL, sha256 TEXT NOT NULL,
  uploaded_by INTEGER NOT NULL REFERENCES users(id), created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, doc_id INTEGER NOT NULL REFERENCES documents(id), item_no INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING', pay_date TEXT, paid_krw INTEGER, fee_krw INTEGER, memo TEXT,
  recorded_by INTEGER REFERENCES users(id), recorded_at TEXT, UNIQUE(doc_id, item_no));
CREATE TABLE IF NOT EXISTS doc_seq (site_code TEXT NOT NULL, year INTEGER NOT NULL, last INTEGER NOT NULL, PRIMARY KEY(site_code, year));
CREATE TABLE IF NOT EXISTS audit_logs (id INTEGER PRIMARY KEY, doc_id INTEGER, user_id INTEGER, action TEXT NOT NULL, detail TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, channel TEXT NOT NULL, subject TEXT NOT NULL,
  body TEXT NOT NULL, doc_id INTEGER, created_at TEXT NOT NULL, read_at TEXT);
CREATE TABLE IF NOT EXISTS punches (id INTEGER PRIMARY KEY, emp_no TEXT NOT NULL, punched_at TEXT NOT NULL, device TEXT,
  imported_at TEXT NOT NULL, UNIQUE(emp_no, punched_at));
CREATE TABLE IF NOT EXISTS attendance (
  user_id INTEGER NOT NULL REFERENCES users(id), work_date TEXT NOT NULL, first_in TEXT, last_out TEXT,
  status TEXT NOT NULL, late_min INTEGER NOT NULL DEFAULT 0, early_min INTEGER NOT NULL DEFAULT 0,
  ot_min INTEGER NOT NULL DEFAULT 0, work_min INTEGER NOT NULL DEFAULT 0, corrected INTEGER NOT NULL DEFAULT 0, note TEXT,
  PRIMARY KEY(user_id, work_date));
CREATE TABLE IF NOT EXISTS attendance_changes (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, work_date TEXT NOT NULL,
  before_json TEXT, after_json TEXT NOT NULL, reason TEXT, doc_id INTEGER, after_close INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS leaves (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), doc_id INTEGER REFERENCES documents(id),
  leave_type TEXT NOT NULL, start_date TEXT NOT NULL, end_date TEXT NOT NULL, days REAL NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS month_close (site_id INTEGER NOT NULL, ym TEXT NOT NULL, closed_by INTEGER NOT NULL, closed_at TEXT NOT NULL,
  PRIMARY KEY(site_id, ym));
`;

function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  const h = crypto.scryptSync(pw, salt, 32).toString('hex');
  return `${salt}:${h}`;
}
function verifyPassword(pw, stored) {
  const [salt, h] = String(stored).split(':');
  if (!salt || !h) return false;
  const calc = crypto.scryptSync(pw, salt, 32);
  return crypto.timingSafeEqual(calc, Buffer.from(h, 'hex'));
}

// 예시 데이터: 실제 직원이 아닌 가상 인물. 운영 전 M365(Entra ID) 동기화로 대체 예정.
function seed(db) {
  const n = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (n > 0) return;
  const site = db.prepare('INSERT INTO sites(code,name,work_start,work_end,break_min) VALUES (?,?,?,?,?)');
  site.run('HQ', '본사', '09:00', '18:00', 60);
  site.run('P2', '제2공장', '08:30', '17:30', 60);
  site.run('B3', '제3지점', '09:00', '18:00', 60);
  const dept = db.prepare('INSERT INTO departments(name,site_id) VALUES (?,?)');
  dept.run('경영진', 1); dept.run('경영지원본부', 1); dept.run('연구소', 1); dept.run('생산팀', 2); dept.run('영업팀', 3);
  const pw = hashPassword('pass1234');
  const u = db.prepare('INSERT INTO users(emp_no,username,pw_hash,name,dept_id,site_id,position,job_type,roles,hire_date) VALUES (?,?,?,?,?,?,?,?,?,?)');
  u.run('E001', 'ceo', pw, '김대표', 1, 1, '대표이사', 'office', 'admin', '2018-03-02');
  u.run('E002', 'head', pw, '박본부', 2, 1, '상무(경영지원본부장)', 'office', 'finance,hr', '2019-07-01');
  u.run('E003', 'fin', pw, '이자금', 2, 1, '차장(자금·회계)', 'office', 'finance,hr', '2021-01-04');
  u.run('E004', 'lab', pw, '최연구', 3, 1, '팀장', 'office', '', '2020-05-11');
  u.run('E005', 'staff', pw, '정사원', 3, 1, '사원', 'office', '', '2026-03-02');
  u.run('E006', 'prod1', pw, '한생산', 4, 2, '반장', 'production', '', '2022-09-01');
  u.run('E007', 'prod2', pw, '오생산', 4, 2, '사원', 'production', '', '2025-11-03');
  u.run('E008', 'sales', pw, '윤영업', 5, 3, '과장', 'office', '', '2023-02-13');
  u.run('E999', 'admin', pw, '시스템관리자', 2, 1, '관리자', 'office', 'admin,finance,hr', '2018-03-02');
}

function openDb(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  seed(db);
  return db;
}

module.exports = { openDb, hashPassword, verifyPassword };
