'use strict';
// 결재 양식 정의. 운영 전 다우오피스 현행 양식 조회 결과로 보완한다(docs/04 §5).
// field.type: text | textarea | number | date | select | items(행 추가 표)

const FORMS = {
  GENERAL: {
    name: '일반 기안서', fields: [],
  },
  PURCHASE: {
    name: '구매품의서',
    fields: [
      { key: 'supplier', label: '공급처', type: 'text', required: true },
      { key: 'delivery', label: '납기', type: 'date' },
      { key: 'terms', label: '결제·운임 조건', type: 'text' },
      { key: 'items', label: '품목', type: 'items', columns: [
        { key: 'name', label: '품목·규격', type: 'text' },
        { key: 'qty', label: '수량', type: 'number' },
        { key: 'currency', label: '통화', type: 'select', options: ['KRW', 'USD', 'EUR', 'JPY', 'CNY'] },
        { key: 'unit_price', label: '단가', type: 'number' },
      ] },
    ],
  },
  EXPENSE: {
    name: '지출결의서',
    fields: [
      { key: 'pay_due', label: '지급 예정일', type: 'date', required: true },
      { key: 'items', label: '지급 항목', type: 'items', required: true, columns: [
        { key: 'vendor', label: '거래처', type: 'text' },
        { key: 'account', label: '계정과목', type: 'select', options: ['원재료', '운반비', '지급수수료', '여비교통비', '복리후생비', '소모품비', '세금과공과', '급여', '기타'] },
        { key: 'desc', label: '적요', type: 'text' },
        { key: 'currency', label: '통화', type: 'select', options: ['KRW', 'USD', 'EUR', 'JPY', 'CNY'] },
        { key: 'amount', label: '금액', type: 'number' },
        { key: 'fx_rate', label: '환율', type: 'number' },
      ] },
    ],
  },
  TRAVEL: {
    name: '출장 개인경비 정산서',
    fields: [
      { key: 'period', label: '출장 기간', type: 'text', required: true },
      { key: 'place', label: '출장지', type: 'text' },
      { key: 'items', label: '경비 항목', type: 'items', required: true, columns: [
        { key: 'desc', label: '내용', type: 'text' },
        { key: 'account', label: '계정과목', type: 'select', options: ['여비교통비', '숙박비', '식대', '기타'] },
        { key: 'currency', label: '통화', type: 'select', options: ['KRW', 'USD', 'EUR', 'JPY', 'CNY'] },
        { key: 'amount', label: '금액', type: 'number' },
        { key: 'fx_rate', label: '환율', type: 'number' },
      ] },
    ],
  },
  LEAVE: {
    name: '휴가신청서',
    fields: [
      { key: 'leave_type', label: '휴가 종류', type: 'select', required: true, options: ['연차', '오전반차', '오후반차', '경조휴가', '병가'] },
      { key: 'start_date', label: '시작일', type: 'date', required: true },
      { key: 'end_date', label: '종료일', type: 'date', required: true },
      { key: 'reason', label: '사유', type: 'text' },
    ],
  },
  ATT_FIX: {
    name: '근태 정정 신청서',
    fields: [
      { key: 'work_date', label: '근무일', type: 'date', required: true },
      { key: 'in_time', label: '출근 시각(HH:MM)', type: 'text' },
      { key: 'out_time', label: '퇴근 시각(HH:MM)', type: 'text' },
      { key: 'reason', label: '사유', type: 'select', required: true, options: ['지문 미인식', '외근', '출장', '기타'] },
    ],
  },
};

// 지급 대상 양식: 결재 완료 시 지급 항목(payments)을 만든다.
const PAYABLE = new Set(['EXPENSE', 'TRAVEL']);

function krw(item) {
  const amt = Number(item.amount) || 0;
  if (!item.currency || item.currency === 'KRW') return Math.round(amt);
  return Math.round(amt * (Number(item.fx_rate) || 0));
}

function validate(formCode, data) {
  const form = FORMS[formCode];
  if (!form) return '알 수 없는 양식입니다.';
  for (const f of form.fields) {
    const v = data[f.key];
    if (f.type === 'items') {
      if (f.required && (!Array.isArray(v) || v.length === 0)) return `${f.label}을(를) 1행 이상 입력하세요.`;
      if (Array.isArray(v)) {
        for (const [i, row] of v.entries()) {
          const hasFx = f.columns.some((c) => c.key === 'fx_rate');
          if (hasFx && row.currency && row.currency !== 'KRW' && !(Number(row.fx_rate) > 0)) return `${f.label} ${i + 1}행: 외화는 환율이 필요합니다.`;
          if ('amount' in row && !(Number(row.amount) > 0)) return `${f.label} ${i + 1}행: 금액을 입력하세요.`;
        }
      }
    } else if (f.required && (v === undefined || v === null || String(v).trim() === '')) {
      return `${f.label}을(를) 입력하세요.`;
    }
    if (f.type === 'select' && v && !f.options.includes(v)) return `${f.label} 값이 올바르지 않습니다.`;
  }
  if (formCode === 'LEAVE' && data.start_date > data.end_date) return '종료일이 시작일보다 빠릅니다.';
  if (formCode === 'ATT_FIX') {
    const t = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!data.in_time && !data.out_time) return '출근 또는 퇴근 시각을 입력하세요.';
    if (data.in_time && !t.test(data.in_time)) return '출근 시각 형식은 HH:MM입니다.';
    if (data.out_time && !t.test(data.out_time)) return '퇴근 시각 형식은 HH:MM입니다.';
  }
  return null;
}

module.exports = { FORMS, PAYABLE, krw, validate };
