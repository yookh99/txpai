'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const att = require('../server/attendance');

const site = { work_start: '09:00', work_end: '18:00', break_min: 60 };

test('정상 출퇴근: 지각·조퇴 없음, 휴게 1시간 차감', () => {
  const r = att.computeDay({ inTime: '08:55', outTime: '18:00', site, weekend: false, leave: null });
  assert.equal(r.status, 'NORMAL');
  assert.equal(r.work_min, 545 - 60);
  assert.equal(r.ot_min, 0);
});

test('지각과 초과근무(OT) 계산', () => {
  const r = att.computeDay({ inTime: '09:12', outTime: '20:30', site, weekend: false, leave: null });
  assert.equal(r.status, 'LATE');
  assert.equal(r.late_min, 12);
  assert.equal(r.ot_min, 150);
});

test('조퇴, 결근, 기록 누락', () => {
  assert.equal(att.computeDay({ inTime: '09:00', outTime: '16:00', site, weekend: false }).early_min, 120);
  assert.equal(att.computeDay({ site, weekend: false }).status, 'ABSENT');
  assert.equal(att.computeDay({ site, weekend: true }).status, 'OFF');
  assert.equal(att.computeDay({ inTime: '09:00', site, weekend: false }).status, 'MISSING');
});

test('휴일근무는 전부 초과근무', () => {
  const r = att.computeDay({ inTime: '09:00', outTime: '13:00', site, weekend: true });
  assert.equal(r.status, 'HOLIDAY_WORK');
  assert.equal(r.ot_min, 240);
});

test('오전반차: 14:00 출근은 지각 아님 / 오후반차: 13:00 퇴근은 조퇴 아님', () => {
  assert.equal(att.computeDay({ inTime: '14:00', outTime: '18:00', site, weekend: false, leave: 'AM' }).status, 'HALF_AM');
  assert.equal(att.computeDay({ inTime: '09:00', outTime: '13:00', site, weekend: false, leave: 'PM' }).status, 'HALF_PM');
  assert.equal(att.computeDay({ site, weekend: false, leave: 'FULL' }).status, 'LEAVE');
});

test('연차 발생(근로기준법 60조, 입사일 기준)', () => {
  assert.equal(att.entitlement('2026-03-02', '2026-12-05').days, 9);   // 1년 미만: 개근 9개월
  assert.equal(att.entitlement('2025-11-03', '2026-12-05').days, 15);  // 1년차
  assert.equal(att.entitlement('2022-09-01', '2026-12-05').days, 16);  // 4년차: 15 + floor(3/2)
  assert.equal(att.entitlement('2000-01-01', '2026-12-05').days, 25);  // 상한
  assert.equal(att.entitlement('2026-03-02', '2026-12-05').periodEnd, '2027-03-01');
});

test('휴가 일수: 주말 제외, 반차 0.5일', () => {
  assert.equal(att.leaveDays('연차', '2026-12-04', '2026-12-08'), 3); // 금·(토·일)·월·화
  assert.equal(att.leaveDays('오전반차', '2026-12-04', '2026-12-04'), 0.5);
});
