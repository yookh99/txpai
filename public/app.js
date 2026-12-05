'use strict';
/* 전자결재·근태 시제품 화면. 프레임워크 없이 hash 라우팅으로 동작. 서버에서 받은 값은 모두 esc()로 출력한다. */
(() => {
  const $app = document.getElementById('app');
  const S = { me: null, meta: null };
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const won = (n) => (n === null || n === undefined || n === '' ? '' : Number(n).toLocaleString('ko-KR'));
  const krw = (it) => (!it.currency || it.currency === 'KRW' ? Math.round(Number(it.amount) || 0) : Math.round((Number(it.amount) || 0) * (Number(it.fx_rate) || 0)));
  const has = (r) => S.me && (S.me.roles.includes(r) || S.me.roles.includes('admin'));
  const userName = (id) => { const u = S.meta.users.find((x) => x.id === Number(id)); return u ? `${u.name} ${u.position}` : ''; };

  function toast(msg, err) {
    const t = document.getElementById('toast');
    t.textContent = msg; t.className = `show${err ? ' err' : ''}`;
    clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = ''; }, 2600);
  }
  async function api(method, path, body, opts = {}) {
    const init = { method, headers: {} };
    if (body instanceof Blob || typeof body === 'string') { init.body = body; if (opts.type) init.headers['content-type'] = opts.type; }
    else if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }
    const r = await fetch(path, init);
    const data = (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text();
    if (r.status === 401 && path !== '/api/login') { S.me = null; location.hash = '#/login'; throw new Error('로그인이 필요합니다.'); }
    if (!r.ok) throw new Error((data && data.error) || `오류 (${r.status})`);
    return data;
  }
  const run = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

  // ---------- 레이아웃
  const BOXES = [['pending', '결재 대기'], ['drafts', '임시저장'], ['sent', '기안함'], ['done', '결재 완료'], ['processed', '내가 처리한 문서'], ['cc', '참조함']];
  function shell(active, inner) {
    const c = S.me.counts;
    const cnt = (n) => (n ? `<span class="cnt">${n}</span>` : '');
    const link = (h, label, n) => `<a href="#${h}" class="${active === h ? 'on' : ''}">${label}${cnt(n)}</a>`;
    return `<div class="shell"><nav class="side" id="side">
      <div class="brand">전자결재</div><div class="who">${esc(S.me.name)} ${esc(S.me.position)}</div>
      <a class="btn pri new" href="#/new">+ 새 기안</a>
      <h4>결재</h4>${BOXES.map(([k, l]) => link(`/box/${k}`, l, c[k])).join('')}
      ${has('finance') ? `<h4>자금·회계</h4>${link('/box/payments', '지급 관리', c.payments)}${link('/exports', '내보내기·데이터')}` : ''}
      ${has('admin') ? link('/box/all', '전체 문서') : ''}
      <h4>근태</h4>${link('/att/me', '내 근태·연차')}
      ${has('hr') ? `${link('/att/daily', '일별 근태 현황')}${link('/att/import', '출퇴근 기록 가져오기')}${link('/att/monthly', '월 마감·급여 자료')}` : ''}
      <h4>알림</h4>${link('/outbox', '알림함', c.outbox)}
      <button class="btn out" id="logout">로그아웃</button>
    </nav><main class="main">${inner}</main></div>`;
  }
  function bindShell() {
    const lo = document.getElementById('logout');
    if (lo) lo.onclick = run(async () => { await api('POST', '/api/logout'); S.me = null; location.hash = '#/login'; });
    document.querySelectorAll('.menu-btn').forEach((b) => { b.onclick = () => document.getElementById('side').classList.toggle('open'); });
  }
  const topbar = (title, right = '') => `<div class="top"><div class="row"><button class="btn menu-btn">☰</button><h1>${title}</h1></div><div class="actions">${right}</div></div>`;
  const badge = (status, label) => `<span class="badge b-${esc(status)}">${esc(label)}</span>`;

  // ---------- 로그인
  function viewLogin() {
    const demo = [['ceo', '대표이사'], ['head', '경영지원본부장 (자금·인사 권한)'], ['fin', '자금·회계 담당 (자금·인사 권한)'], ['lab', '연구소 팀장'], ['staff', '연구소 사원'], ['prod1', '제2공장 반장'], ['prod2', '제2공장 생산직'], ['sales', '제3지점 과장']];
    $app.innerHTML = `<div class="login"><div class="panel"><h1>전자결재</h1><p class="muted small">베터리얼 전자결재·근태 시제품</p>
      <form id="lf"><div class="field"><label for="u">아이디</label><input id="u" autocomplete="username" required></div>
      <div class="field"><label for="p">비밀번호</label><input id="p" type="password" autocomplete="current-password" required></div>
      <button class="btn pri" style="width:100%;justify-content:center">로그인</button></form>
      <div class="demo"><p class="muted">예시 계정 (비밀번호 모두 <b>pass1234</b>, 가상 인물)</p><table>${demo.map(([u, d]) => `<tr><td><a href="#" data-u="${u}">${u}</a></td><td class="muted">${d}</td></tr>`).join('')}</table></div>
    </div></div>`;
    document.querySelectorAll('[data-u]').forEach((a) => { a.onclick = (e) => { e.preventDefault(); document.getElementById('u').value = a.dataset.u; document.getElementById('p').value = 'pass1234'; }; });
    document.getElementById('lf').onsubmit = run(async (e) => {
      e.preventDefault();
      await api('POST', '/api/login', { username: document.getElementById('u').value, password: document.getElementById('p').value });
      await loadMe(); location.hash = '#/box/pending';
    });
  }

  // ---------- 문서함
  async function viewBox(box) {
    const label = { pending: '결재 대기', drafts: '임시저장', sent: '기안함', done: '결재 완료', processed: '내가 처리한 문서', cc: '참조함', payments: '지급 관리', all: '전체 문서' }[box] || box;
    const qs = new URLSearchParams(location.hash.split('?')[1] || '');
    const params = new URLSearchParams({ box, q: qs.get('q') || '', form: qs.get('form') || '' });
    const rows = await api('GET', `/api/docs?${params}`);
    const showPay = ['payments', 'sent', 'done', 'all'].includes(box);
    $app.innerHTML = shell(`/box/${box}`, `${topbar(label)}
      <form class="panel row no-print" id="sf"><input id="q" placeholder="제목·문서번호·기안자 검색" value="${esc(qs.get('q') || '')}" style="flex:1 1 220px">
        <select id="fm"><option value="">전체 양식</option>${S.meta.forms.map((f) => `<option value="${f.code}" ${qs.get('form') === f.code ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select>
        <button class="btn">검색</button></form>
      <div class="panel scroll" style="padding:0">${rows.length ? `<table><thead><tr><th>문서번호</th><th>양식</th><th>제목</th><th>기안자</th><th>사업장</th><th>상태</th>${showPay ? '<th>지급</th>' : ''}<th>기안일</th></tr></thead><tbody>
        ${rows.map((d) => `<tr class="click" data-id="${d.id}"><td class="nowrap">${esc(d.doc_no || '-')}</td><td class="nowrap">${esc(d.form_name)}</td><td>${esc(d.title)}</td>
          <td class="nowrap">${esc(d.drafter_name)}</td><td class="nowrap">${esc(d.site_name)}</td><td>${badge(d.status, d.status_label)}</td>
          ${showPay ? `<td>${d.pay_status ? `<span class="badge b-pay">${esc(d.pay_status)}</span>` : ''}</td>` : ''}
          <td class="nowrap small">${esc((d.submitted_at || d.created_at || '').slice(0, 16))}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">문서가 없습니다.</div>'}</div>`);
    bindShell();
    document.querySelectorAll('tr[data-id]').forEach((tr) => { tr.onclick = () => { location.hash = box === 'drafts' ? `#/edit/${tr.dataset.id}` : `#/doc/${tr.dataset.id}`; }; });
    document.getElementById('sf').onsubmit = (e) => { e.preventDefault(); location.hash = `#/box/${box}?q=${encodeURIComponent(document.getElementById('q').value)}&form=${document.getElementById('fm').value}`; };
  }

  // ---------- 기안 작성/수정
  const FAV_KEY = 'approval.favLines';
  const loadFav = () => { try { return JSON.parse(localStorage.getItem(FAV_KEY) || '[]'); } catch { return []; } };
  const saveFav = (v) => { try { localStorage.setItem(FAV_KEY, JSON.stringify(v)); } catch { /* 저장 불가 환경 */ } };

  async function viewCompose(id) {
    let doc = null;
    if (id) { doc = await api('GET', `/api/docs/${id}`); if (!doc.can.edit) { location.hash = `#/doc/${id}`; return; } }
    const qs = new URLSearchParams(location.hash.split('?')[1] || '');
    const st = {
      form_code: doc ? doc.form_code : (qs.get('form') || 'GENERAL'),
      title: doc ? doc.title : '', body: doc ? doc.body : '', data: doc ? doc.data : {},
      site_id: doc ? doc.site.id : S.me.site_id, related_doc_id: doc ? doc.related_doc_id : null,
      steps: doc ? doc.steps.map((s) => ({ user_id: s.user_id, kind: s.kind })) : [],
      cc: doc ? doc.cc.map((c) => c.id) : [], files: [], existing: doc ? doc.attachments.filter((a) => a.kind === 'DOC') : [],
    };
    const relCands = [...await api('GET', '/api/docs?box=done'), ...await api('GET', '/api/docs?box=cc')]
      .filter((d, i, a) => d.status === 'APPROVED' && a.findIndex((x) => x.id === d.id) === i);
    const others = S.meta.users.filter((u) => u.id !== S.me.id);
    const userOpts = others.map((u) => `<option value="${u.id}">${esc(u.name)} ${esc(u.position)} · ${esc(u.dept)}</option>`).join('');

    function fieldHtml(f) {
      const v = st.data[f.key] ?? '';
      const lab = `<label class="${f.required ? 'req' : ''}" for="f_${f.key}">${esc(f.label)}</label>`;
      if (f.type === 'items') return '';
      if (f.type === 'select') return `<div class="field">${lab}<select id="f_${f.key}" data-k="${f.key}"><option value="">선택</option>${f.options.map((o) => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></div>`;
      const type = f.type === 'date' ? 'date' : f.type === 'number' ? 'number' : 'text';
      return `<div class="field">${lab}<input id="f_${f.key}" data-k="${f.key}" type="${type}" value="${esc(v)}"></div>`;
    }
    function itemsHtml(f) {
      const rows = Array.isArray(st.data[f.key]) && st.data[f.key].length ? st.data[f.key] : [{}];
      st.data[f.key] = rows;
      const money = f.columns.some((c) => c.key === 'amount');
      return `<h2 class="${f.required ? 'req' : ''}">${esc(f.label)}</h2><div class="scroll"><table class="items" data-items="${f.key}"><thead><tr><th>#</th>
        ${f.columns.map((c) => `<th>${esc(c.label)}</th>`).join('')}${money ? '<th class="num">원화 환산</th>' : ''}<th></th></tr></thead><tbody>
        ${rows.map((r, i) => `<tr><td>${i + 1}</td>${f.columns.map((c) => `<td>${c.type === 'select'
          ? `<select data-r="${i}" data-c="${c.key}">${c.options.map((o) => `<option ${o === (r[c.key] || (c.key === 'currency' ? 'KRW' : '')) ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`
          : `<input data-r="${i}" data-c="${c.key}" type="${c.type === 'number' ? 'number' : 'text'}" step="any" value="${esc(r[c.key] ?? '')}" ${c.key === 'fx_rate' && (!r.currency || r.currency === 'KRW') ? 'disabled placeholder="원화"' : ''}>`}</td>`).join('')}
          ${money ? `<td class="num" data-krw="${i}">${won(krw(r))}</td>` : ''}<td><button type="button" class="btn sm bad" data-del="${i}" aria-label="${i + 1}행 삭제">✕</button></td></tr>`).join('')}
        </tbody>${money ? `<tfoot><tr><th colspan="${f.columns.length + 1}" class="right">합계</th><th class="num" data-total>${won(rows.reduce((s, r) => s + krw(r), 0))}원</th><th></th></tr></tfoot>` : ''}</table></div>
        <button type="button" class="btn sm" data-add="${f.key}" style="margin-top:6px">+ 행 추가</button>`;
    }
    function lineHtml() {
      return st.steps.length ? st.steps.map((s, i) => `<div class="line-row"><span class="n">${i + 1}</span><span class="who">${esc(userName(s.user_id))}</span>
        <select data-kind="${i}"><option value="APPROVAL" ${s.kind === 'APPROVAL' ? 'selected' : ''}>결재</option><option value="AGREEMENT" ${s.kind === 'AGREEMENT' ? 'selected' : ''}>합의</option></select>
        <button type="button" class="btn sm" data-up="${i}" ${i === 0 ? 'disabled' : ''} aria-label="위로">↑</button><button type="button" class="btn sm" data-down="${i}" ${i === st.steps.length - 1 ? 'disabled' : ''} aria-label="아래로">↓</button>
        <button type="button" class="btn sm bad" data-rm="${i}" aria-label="빼기">✕</button></div>`).join('') : '<p class="muted small">결재자를 추가하세요. 위에서부터 순서대로 결재합니다.</p>';
    }
    function render() {
      const form = S.meta.forms.find((f) => f.code === st.form_code);
      const favs = loadFav();
      $app.innerHTML = shell('/new', `${topbar(id ? '기안 수정' : '새 기안')}
        <form id="cf" class="no-enter">
        <div class="panel"><div class="grid2">
          <div class="field"><label for="form">양식</label><select id="form" ${id ? 'disabled' : ''}>${S.meta.forms.map((f) => `<option value="${f.code}" ${f.code === st.form_code ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></div>
          <div class="field"><label for="site">사업장</label><select id="site">${S.meta.sites.map((s) => `<option value="${s.id}" ${s.id === Number(st.site_id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
          <div class="field" style="grid-column:1/-1"><label class="req" for="title">제목</label><input id="title" value="${esc(st.title)}" maxlength="200"></div>
          ${form.fields.map(fieldHtml).join('')}
          <div class="field" style="grid-column:1/-1"><label for="rel">관련문서 (원품의 등)</label><select id="rel"><option value="">없음</option>${relCands.map((d) => `<option value="${d.id}" ${d.id === Number(st.related_doc_id) ? 'selected' : ''}>${esc(d.doc_no)} · ${esc(d.title)}</option>`).join('')}</select></div>
        </div>
        ${form.fields.filter((f) => f.type === 'items').map(itemsHtml).join('')}
        <div class="field" style="margin-top:14px"><label for="body">내용</label><textarea id="body" rows="6">${esc(st.body)}</textarea></div>
        <div class="field"><label for="file">첨부파일 (최대 10MB)</label><input id="file" type="file" multiple>
          <div>${st.existing.map((a) => `<span class="chip">${esc(a.filename)} <button type="button" data-delatt="${a.id}" aria-label="첨부 삭제">✕</button></span>`).join('')}
          ${st.files.map((f, i) => `<span class="chip">${esc(f.name)} (저장 시 업로드) <button type="button" data-delfile="${i}" aria-label="빼기">✕</button></span>`).join('')}</div></div>
        </div>
        <div class="panel"><h2 style="margin-top:0">결재선</h2>
          <div class="row"><select id="addUser"><option value="">결재자 선택</option>${userOpts}</select>
            <select id="addKind"><option value="APPROVAL">결재</option><option value="AGREEMENT">합의</option></select>
            <button type="button" class="btn" id="addStep">추가</button>
            <select id="fav"><option value="">즐겨찾는 결재선</option>${favs.map((f, i) => `<option value="${i}">${esc(f.name)}</option>`).join('')}</select>
            <button type="button" class="btn sm" id="saveFav">현재 결재선 저장</button></div>
          <div id="line">${lineHtml()}</div>
          <h2>참조</h2><div class="row"><select id="addCc"><option value="">참조자 선택</option>${userOpts}</select></div>
          <div>${st.cc.map((c) => `<span class="chip">${esc(userName(c))} <button type="button" data-rmcc="${c}" aria-label="빼기">✕</button></span>`).join('')}</div>
        </div>
        <div class="actions"><button type="button" class="btn pri" id="submit">상신</button><button type="button" class="btn" id="save">임시저장</button>
          ${id ? '<button type="button" class="btn bad" id="del">삭제</button>' : ''}<a class="btn" href="#/box/drafts">취소</a></div>
        </form>`);
      bindShell(); bind();
    }
    function collect() {
      st.title = document.getElementById('title').value;
      st.body = document.getElementById('body').value;
      st.site_id = Number(document.getElementById('site').value);
      st.related_doc_id = Number(document.getElementById('rel').value) || null;
      document.querySelectorAll('[data-k]').forEach((el) => { st.data[el.dataset.k] = el.value; });
      document.querySelectorAll('table[data-items]').forEach((t) => {
        const k = t.dataset.items;
        t.querySelectorAll('[data-r]').forEach((el) => { st.data[k][Number(el.dataset.r)][el.dataset.c] = el.type === 'number' ? (el.value === '' ? '' : Number(el.value)) : el.value; });
      });
    }
    function bind() {
      document.getElementById('form').onchange = (e) => { collect(); st.form_code = e.target.value; st.data = {}; render(); };
      // 표 입력 중에는 다시 그리지 않고(포커스 유지) 원화 환산·합계만 그 자리에서 갱신
      const refreshItems = (el) => {
        collect();
        const t = el.closest('table'); const rows = st.data[t.dataset.items];
        if (el.dataset.c === 'currency') {
          const fx = t.querySelector(`[data-r="${el.dataset.r}"][data-c="fx_rate"]`);
          if (fx) { fx.disabled = el.value === 'KRW'; fx.placeholder = el.value === 'KRW' ? '원화' : ''; if (fx.disabled) { fx.value = ''; rows[Number(el.dataset.r)].fx_rate = ''; } }
        }
        t.querySelectorAll('[data-krw]').forEach((td) => { td.textContent = won(krw(rows[Number(td.dataset.krw)])); });
        const tot = t.querySelector('[data-total]'); if (tot) tot.textContent = `${won(rows.reduce((s, r) => s + krw(r), 0))}원`;
      };
      document.querySelectorAll('table[data-items] select, table[data-items] input').forEach((el) => { el.oninput = () => refreshItems(el); el.onchange = () => refreshItems(el); });
      document.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => { collect(); st.data[b.dataset.add].push({}); render(); }; });
      document.querySelectorAll('[data-del]').forEach((b) => { b.onclick = () => { collect(); const k = b.closest('table').dataset.items; st.data[k].splice(Number(b.dataset.del), 1); render(); }; });
      document.getElementById('addStep').onclick = () => {
        collect(); const uid = Number(document.getElementById('addUser').value);
        if (!uid) return toast('결재자를 선택하세요.', true);
        if (st.steps.some((s) => s.user_id === uid)) return toast('이미 결재선에 있습니다.', true);
        st.steps.push({ user_id: uid, kind: document.getElementById('addKind').value }); render();
      };
      document.querySelectorAll('[data-kind]').forEach((el) => { el.onchange = () => { st.steps[Number(el.dataset.kind)].kind = el.value; }; });
      const move = (i, d) => { collect(); const s = st.steps; [s[i], s[i + d]] = [s[i + d], s[i]]; render(); };
      document.querySelectorAll('[data-up]').forEach((b) => { b.onclick = () => move(Number(b.dataset.up), -1); });
      document.querySelectorAll('[data-down]').forEach((b) => { b.onclick = () => move(Number(b.dataset.down), 1); });
      document.querySelectorAll('[data-rm]').forEach((b) => { b.onclick = () => { collect(); st.steps.splice(Number(b.dataset.rm), 1); render(); }; });
      document.getElementById('addCc').onchange = (e) => { collect(); const v = Number(e.target.value); if (v && !st.cc.includes(v)) st.cc.push(v); render(); };
      document.querySelectorAll('[data-rmcc]').forEach((b) => { b.onclick = () => { collect(); st.cc = st.cc.filter((c) => c !== Number(b.dataset.rmcc)); render(); }; });
      document.getElementById('fav').onchange = (e) => { if (e.target.value === '') return; collect(); const f = loadFav()[Number(e.target.value)]; st.steps = f.steps.filter((s) => s.user_id !== S.me.id); st.cc = f.cc || []; render(); };
      document.getElementById('saveFav').onclick = () => {
        if (!st.steps.length) return toast('저장할 결재선이 없습니다.', true);
        const name = st.steps.map((s) => userName(s.user_id).split(' ')[0]).join(' → ');
        saveFav([...loadFav().filter((f) => f.name !== name), { name, steps: st.steps, cc: st.cc }]); toast('결재선을 저장했습니다.'); collect(); render();
      };
      document.getElementById('file').onchange = (e) => { collect(); st.files.push(...e.target.files); render(); };
      document.querySelectorAll('[data-delfile]').forEach((b) => { b.onclick = () => { collect(); st.files.splice(Number(b.dataset.delfile), 1); render(); }; });
      document.querySelectorAll('[data-delatt]').forEach((b) => { b.onclick = run(async () => { collect(); await api('DELETE', `/api/attachments/${b.dataset.delatt}`); st.existing = st.existing.filter((a) => a.id !== Number(b.dataset.delatt)); render(); }); });
      document.getElementById('save').onclick = run(() => save(false));
      document.getElementById('submit').onclick = run(() => save(true));
      const del = document.getElementById('del');
      if (del) del.onclick = run(async () => { if (del.dataset.ok !== '1') { del.dataset.ok = '1'; del.textContent = '한 번 더 누르면 삭제'; return; } await api('DELETE', `/api/docs/${id}`); toast('삭제했습니다.'); location.hash = '#/box/drafts'; });
      document.getElementById('cf').onsubmit = (e) => e.preventDefault();
    }
    async function save(submit) {
      collect();
      const payload = { form_code: st.form_code, title: st.title, body: st.body, data: st.data, site_id: st.site_id, related_doc_id: st.related_doc_id, steps: st.steps, cc: st.cc };
      let docId = id;
      if (docId) await api('PUT', `/api/docs/${docId}`, payload); else docId = (await api('POST', '/api/docs', payload)).id;
      for (const f of st.files) {
        if (f.size > 10 * 1024 * 1024) throw new Error(`${f.name}: 10MB를 넘습니다.`);
        await api('POST', `/api/docs/${docId}/attachments?name=${encodeURIComponent(f.name)}`, f, { type: f.type || 'application/octet-stream' });
      }
      st.files = [];
      if (submit) { const r = await api('POST', `/api/docs/${docId}/submit`); toast(`상신했습니다. 문서번호 ${r.doc_no}`); location.hash = `#/doc/${docId}`; }
      else { toast('임시저장했습니다.'); if (!id) location.hash = `#/edit/${docId}`; else viewCompose(docId); }
      await loadMe(true);
    }
    render();
  }

  // ---------- 문서 보기
  const ACTION_LABEL = { CREATE: '작성', UPDATE: '수정', SUBMIT: '상신', APPROVE: '승인', AGREE: '합의', FINAL_APPROVE: '전결', REJECT: '반려', WITHDRAW: '회수', COPY: '재기안(복사)', ATTACH: '첨부', ATTACH_PAYMENT: '지급 증빙 첨부', PAYMENT_PAID: '지급 완료', PAYMENT_HOLD: '지급 보류', PAYMENT_PENDING: '지급 대기로 변경' };
  async function viewDoc(id) {
    const d = await api('GET', `/api/docs/${id}`);
    const form = S.meta.forms.find((f) => f.code === d.form_code);
    const stampLabel = (s) => (s.status === 'APPROVED' ? (s.final ? '전결' : s.kind === 'AGREEMENT' ? '합의' : '승인') : s.status === 'REJECTED' ? '반려' : s.status === 'PENDING' ? '대기' : s.status === 'SKIPPED' ? '생략' : '');
    const stamp = (pos, name, s, date, kind) => `<div class="stamp ${s}"><div class="pos">${esc(pos)}</div><div class="mark"><b>${esc(name)}</b><span class="s">${esc(kind)}</span></div><div class="date">${esc((date || '').slice(5, 16)) || '&nbsp;'}</div></div>`;
    const items = form.fields.filter((f) => f.type === 'items');
    const plain = form.fields.filter((f) => f.type !== 'items');
    const docAtt = d.attachments.filter((a) => a.kind === 'DOC'); const payAtt = d.attachments.filter((a) => a.kind === 'PAYMENT');
    const attList = (list) => (list.length ? list.map((a) => `<div><a href="/api/attachments/${a.id}">${esc(a.filename)}</a> <span class="muted small">${(a.size / 1024).toFixed(1)}KB</span></div>`).join('') : '<span class="muted">없음</span>');
    $app.innerHTML = shell('', `${topbar(esc(d.form_name), `
        ${d.can.edit ? `<a class="btn" href="#/edit/${d.id}">수정</a>` : ''}
        ${d.can.withdraw ? '<button class="btn" id="withdraw">회수</button>' : ''}
        ${d.can.copy ? '<button class="btn" id="copy">재기안(복사)</button>' : ''}
        <button class="btn" id="print">인쇄·PDF</button>`)}
      <div class="panel">
        <div class="doc-head"><div><div class="muted small">${esc(d.doc_no || '번호 미부여')} · ${esc(d.site.name)}</div>
          <div class="doc-title">${esc(d.title)}</div><div class="row">${badge(d.status, d.status_label)}${d.pay_status ? `<span class="badge b-pay">${esc(d.pay_status)}</span>` : ''}
          ${d.hash_ok === true ? '<span class="small ok">✓ 결재 후 변경 없음(무결성 확인)</span>' : d.hash_ok === false ? '<span class="small bad">⚠ 결재 후 내용이 바뀌었습니다</span>' : ''}</div></div>
          <div class="stamps">${stamp('기안', d.drafter.name, 'APPROVED', d.submitted_at, '기안')}
            ${d.steps.map((s) => stamp(s.user.position, s.user.name, s.status, s.acted_at, stampLabel(s))).join('')}</div></div>
        <div class="scroll" style="margin-top:12px"><table class="info"><tbody>
          <tr><td>기안자</td><td>${esc(d.drafter.name)} ${esc(d.drafter.position)} · ${esc(d.drafter.dept)}</td></tr>
          <tr><td>기안일</td><td>${esc(d.submitted_at || d.created_at)}</td></tr>
          ${d.completed_at ? `<tr><td>완료일</td><td>${esc(d.completed_at)}</td></tr>` : ''}
          <tr><td>결재선</td><td>${d.steps.map((s) => `${esc(s.user.name)}<span class="kind">(${s.kind === 'AGREEMENT' ? '합의' : '결재'})</span>`).join(' → ')}</td></tr>
          ${d.cc.length ? `<tr><td>참조</td><td>${d.cc.map((c) => `${esc(c.name)}${c.read_at ? ' <span class="muted small">읽음</span>' : ''}`).join(', ')}</td></tr>` : ''}
          ${d.related ? `<tr><td>관련문서</td><td><a href="#/doc/${d.related.id}">${esc(d.related.doc_no)} ${esc(d.related.title)}</a></td></tr>` : ''}
          ${plain.map((f) => `<tr><td>${esc(f.label)}</td><td>${esc(d.data[f.key] || '')}</td></tr>`).join('')}
        </tbody></table></div>
        ${items.map((f) => { const rows = d.data[f.key] || []; const money = f.columns.some((c) => c.key === 'amount'); return `<h2>${esc(f.label)}</h2><div class="scroll"><table><thead><tr><th>#</th>
          ${f.columns.map((c) => `<th class="${c.type === 'number' ? 'num' : ''}">${esc(c.label)}</th>`).join('')}${money ? '<th class="num">원화</th>' : ''}</tr></thead><tbody>
          ${rows.map((r, i) => `<tr><td>${i + 1}</td>${f.columns.map((c) => `<td class="${c.type === 'number' ? 'num' : ''}">${c.type === 'number' ? won(r[c.key]) : esc(r[c.key] || '')}</td>`).join('')}${money ? `<td class="num">${won(krw(r))}</td>` : ''}</tr>`).join('')}
          </tbody>${money ? `<tfoot><tr><th colspan="${f.columns.length + 1}" class="right">합계</th><th class="num">${won(d.total_krw)}원</th></tr></tfoot>` : ''}</table></div>`; }).join('')}
        ${d.body ? `<h2>내용</h2><div class="body-text">${esc(d.body)}</div>` : ''}
        <h2>첨부파일</h2>${attList(docAtt)}
      </div>
      ${d.can.act ? `<div class="panel no-print"><h2 style="margin-top:0">결재 처리</h2><textarea id="cmt" placeholder="의견 (반려 시 필수)"></textarea>
        <div class="actions" style="margin-top:8px"><button class="btn pri" data-act="approve">${d.steps.find((s) => s.status === 'PENDING').kind === 'AGREEMENT' ? '합의' : '승인'}</button>
        ${d.can.final ? '<button class="btn" data-act="final">전결 (이후 결재 생략)</button>' : ''}<button class="btn bad" data-act="reject">반려</button></div></div>` : ''}
      ${d.payments.length ? `<div class="panel"><h2 style="margin-top:0">지급 처리</h2><div class="scroll"><table><thead><tr><th>#</th><th>거래처·적요</th><th class="num">원화</th><th>상태</th><th>지급일</th><th class="num">지급액</th><th class="num">수수료</th><th>메모</th>${d.can.pay ? '<th></th>' : ''}</tr></thead><tbody>
        ${d.payments.map((p) => { const it = (d.data.items || [])[p.item_no - 1] || {}; const lab = { PENDING: '대기', PAID: '완료', HOLD: '보류' }[p.status];
          return d.can.pay && p.status !== 'PAID' ? `<tr data-pay="${p.item_no}"><td>${p.item_no}</td><td>${esc(it.vendor || '')} ${esc(it.desc || '')}</td><td class="num">${won(krw(it))}</td>
            <td><select data-f="status"><option value="PAID">완료</option><option value="HOLD" ${p.status === 'HOLD' ? 'selected' : ''}>보류</option><option value="PENDING">대기</option></select></td>
            <td><input type="date" data-f="pay_date" value="${esc(S.me.today)}"></td><td><input type="number" data-f="paid_krw" placeholder="${krw(it)}" style="width:110px"></td>
            <td><input type="number" data-f="fee_krw" placeholder="0" style="width:80px"></td><td><input data-f="memo" value="${esc(p.memo || '')}"></td><td><button class="btn sm pri" data-save="${p.item_no}">저장</button></td></tr>`
            : `<tr><td>${p.item_no}</td><td>${esc(it.vendor || '')} ${esc(it.desc || '')}</td><td class="num">${won(krw(it))}</td><td>${lab}</td><td>${esc(p.pay_date || '')}</td><td class="num">${won(p.paid_krw)}</td><td class="num">${won(p.fee_krw)}</td><td>${esc(p.memo || '')} <span class="muted small">${esc(p.recorded_by_name || '')}</span></td>${d.can.pay ? '<td></td>' : ''}</tr>`; }).join('')}
        </tbody></table></div><h2>지급 증빙 (이체·송금 확인증)</h2>${attList(payAtt)}
        ${d.can.attach_payment ? '<div class="row" style="margin-top:8px"><input type="file" id="payfile"><button class="btn sm" id="payup">증빙 올리기</button></div>' : ''}</div>` : ''}
      <div class="panel"><h2 style="margin-top:0">처리 이력</h2><div class="scroll"><table><tbody>${d.history.map((h) => `<tr><td class="nowrap small">${esc(h.created_at.slice(0, 16))}</td><td class="nowrap">${esc(h.name || '')}</td><td class="nowrap">${esc(ACTION_LABEL[h.action] || h.action)}</td><td class="small">${esc(h.detail || '')}</td></tr>`).join('')}</tbody></table></div>
        ${d.steps.filter((s) => s.comment).map((s) => `<p class="small"><b>${esc(s.user.name)}</b> 의견: ${esc(s.comment)}</p>`).join('')}</div>`);
    bindShell();
    document.getElementById('print').onclick = () => window.print();
    document.querySelectorAll('[data-act]').forEach((b) => { b.onclick = run(async () => {
      const r = await api('POST', `/api/docs/${id}/act`, { action: b.dataset.act, comment: document.getElementById('cmt').value });
      toast({ APPROVED: '최종 승인되었습니다.', IN_PROGRESS: '처리했습니다. 다음 결재자에게 넘어갔습니다.', REJECTED: '반려했습니다.' }[r.status]);
      await loadMe(true); viewDoc(id);
    }); });
    const w = document.getElementById('withdraw'); if (w) w.onclick = run(async () => { await api('POST', `/api/docs/${id}/withdraw`); toast('회수했습니다. 임시저장함에서 수정할 수 있습니다.'); await loadMe(true); location.hash = `#/edit/${id}`; });
    const c = document.getElementById('copy'); if (c) c.onclick = run(async () => { const r = await api('POST', `/api/docs/${id}/copy`); toast('복사본을 만들었습니다.'); await loadMe(true); location.hash = `#/edit/${r.id}`; });
    document.querySelectorAll('[data-save]').forEach((b) => { b.onclick = run(async () => {
      const tr = b.closest('tr'); const v = (k) => tr.querySelector(`[data-f="${k}"]`).value;
      await api('POST', `/api/docs/${id}/payments/${b.dataset.save}`, { status: v('status'), pay_date: v('pay_date'), paid_krw: v('paid_krw'), fee_krw: v('fee_krw'), memo: v('memo') });
      toast('지급 정보를 저장했습니다.'); await loadMe(true); viewDoc(id);
    }); });
    const pu = document.getElementById('payup'); if (pu) pu.onclick = run(async () => {
      const f = document.getElementById('payfile').files[0]; if (!f) throw new Error('파일을 선택하세요.');
      await api('POST', `/api/docs/${id}/attachments?kind=PAYMENT&name=${encodeURIComponent(f.name)}`, f, { type: f.type || 'application/octet-stream' });
      toast('증빙을 올렸습니다.'); viewDoc(id);
    });
  }

  // ---------- 근태
  const stCell = (r) => `<span class="st-${esc(String(r.status || '').replace(/^HALF_(AM|PM)_.*/, 'LATE'))}">${esc(r.status_label)}</span>`;
  const hm = (m) => (m ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` : '');
  async function viewAttMe() {
    const qs = new URLSearchParams(location.hash.split('?')[1] || '');
    const ym = qs.get('ym') || S.me.today.slice(0, 7);
    const r = await api('GET', `/api/attendance/me?ym=${ym}`);
    const sum = (k) => r.days.reduce((s, d) => s + (d[k] || 0), 0);
    $app.innerHTML = shell('/att/me', `${topbar('내 근태·연차', `<input type="month" id="ym" value="${esc(ym)}"><a class="btn pri" href="#/new?form=LEAVE">휴가 신청</a><a class="btn" href="#/new?form=ATT_FIX">근태 정정 신청</a>`)}
      <div class="cards"><div class="card"><strong>${r.leave.remaining}</strong><span>남은 연차 (발생 ${r.leave.days} · 사용 ${r.leave.used})</span></div>
        <div class="card"><strong>${r.days.filter((d) => d.late_min > 0).length}</strong><span>이번 달 지각</span></div>
        <div class="card"><strong>${hm(sum('ot_min')) || '0:00'}</strong><span>이번 달 초과근무</span></div>
        <div class="card"><strong>${r.days.filter((d) => d.status === 'MISSING' || d.status === 'ABSENT').length}</strong><span>누락·결근 (정정 필요 여부 확인)</span></div></div>
      <p class="muted small">연차 기간 ${esc(r.leave.periodStart)} ~ ${esc(r.leave.periodEnd)} (입사일 기준, 근로기준법 제60조)</p>
      <div class="panel scroll" style="padding:0">${r.days.length ? `<table><thead><tr><th>날짜</th><th>출근</th><th>퇴근</th><th>상태</th><th class="num">지각(분)</th><th class="num">조퇴(분)</th><th class="num">근무</th><th class="num">초과근무</th><th>비고</th></tr></thead><tbody>
        ${r.days.map((d) => `<tr><td class="nowrap">${esc(d.work_date)} ${'일월화수목금토'[new Date(`${d.work_date}T00:00:00Z`).getUTCDay()]}</td><td>${esc(d.first_in || '')}</td><td>${esc(d.last_out || '')}</td><td>${stCell(d)}</td>
          <td class="num">${d.late_min || ''}</td><td class="num">${d.early_min || ''}</td><td class="num">${hm(d.work_min)}</td><td class="num">${hm(d.ot_min)}</td><td class="small">${esc(d.note || '')}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">이 달의 근태 기록이 없습니다.</div>'}</div>
      ${r.leaves.length ? `<h2>휴가 사용 내역</h2><div class="panel scroll" style="padding:0"><table><thead><tr><th>종류</th><th>기간</th><th class="num">일수</th></tr></thead><tbody>${r.leaves.map((l) => `<tr><td>${esc(l.leave_type)}</td><td>${esc(l.start_date)} ~ ${esc(l.end_date)}</td><td class="num">${l.days}</td></tr>`).join('')}</tbody></table></div>` : ''}`);
    bindShell();
    document.getElementById('ym').onchange = (e) => { location.hash = `#/att/me?ym=${e.target.value}`; };
  }
  async function viewAttDaily() {
    const qs = new URLSearchParams(location.hash.split('?')[1] || '');
    const date = qs.get('date') || S.me.today; const site = qs.get('site') || '';
    const rows = await api('GET', `/api/attendance/daily?date=${date}&site_id=${site}`);
    const n = (f) => rows.filter(f).length;
    $app.innerHTML = shell('/att/daily', `${topbar('일별 근태 현황', `<input type="date" id="dt" value="${esc(date)}"><select id="st"><option value="">전 사업장</option>${S.meta.sites.map((s) => `<option value="${s.id}" ${String(s.id) === site ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>`)}
      <div class="cards"><div class="card"><strong>${n((r) => r.first_in)}</strong><span>출근</span></div><div class="card"><strong>${n((r) => r.late_min > 0)}</strong><span>지각</span></div>
        <div class="card"><strong>${n((r) => r.status === 'MISSING')}</strong><span>기록 누락</span></div><div class="card"><strong>${n((r) => r.status === 'ABSENT')}</strong><span>결근</span></div>
        <div class="card"><strong>${n((r) => String(r.status || '').startsWith('LEAVE') || String(r.status || '').startsWith('HALF'))}</strong><span>휴가·반차</span></div></div>
      ${date === S.me.today ? '<p class="muted small">오늘은 근무 중이라 결근 판정을 하지 않습니다.</p>' : ''}
      <div class="panel scroll" style="padding:0"><table><thead><tr><th>사번</th><th>이름</th><th>사업장·부서</th><th>직군</th><th>출근</th><th>퇴근</th><th>상태</th><th class="num">지각(분)</th><th class="num">초과근무</th><th>비고</th></tr></thead><tbody>
        ${rows.map((r) => `<tr><td>${esc(r.emp_no)}</td><td class="nowrap">${esc(r.name)}</td><td class="nowrap">${esc(r.site)} · ${esc(r.dept)}</td><td>${r.job_type === 'production' ? '생산직' : '사무직'}</td>
          <td>${esc(r.first_in || '')}</td><td>${esc(r.last_out || '')}</td><td>${stCell(r)}</td><td class="num">${r.late_min || ''}</td><td class="num">${hm(r.ot_min)}</td><td class="small">${esc(r.note || '')}</td></tr>`).join('')}</tbody></table></div>`);
    bindShell();
    const go = () => { location.hash = `#/att/daily?date=${document.getElementById('dt').value}&site=${document.getElementById('st').value}`; };
    document.getElementById('dt').onchange = go; document.getElementById('st').onchange = go;
  }
  function samplePunches() {
    // 이번 주 월요일부터 어제까지, 예시 직원 전원의 출퇴근을 그럴듯하게 생성(지문인식기 내보내기 파일 흉내)
    const today = new Date(`${S.me.today}T00:00:00Z`); const lines = ['사번,일시,단말'];
    const start = new Date(today); start.setUTCDate(start.getUTCDate() - ((today.getUTCDay() + 6) % 7) - 7);
    let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let d = new Date(start); d < today; d.setUTCDate(d.getUTCDate() + 1)) {
      const wd = d.getUTCDay(); if (wd === 0 || wd === 6) continue;
      const ds = d.toISOString().slice(0, 10);
      for (const u of S.meta.users) {
        const site = S.meta.sites.find((s) => s.id === u.site_id); const [sh, sm] = site.work_start.split(':').map(Number); const [eh, em] = site.work_end.split(':').map(Number);
        const x = rnd(); if (x < 0.04) continue; // 가끔 결근(기록 없음)
        const inMin = sh * 60 + sm - 20 + Math.floor(rnd() * 28); // 대체로 정시 전, 가끔 지각
        const ot = u.job_type === 'production' && rnd() < 0.6 ? 60 + Math.floor(rnd() * 150) : Math.floor(rnd() * 30);
        const outMin = eh * 60 + em + ot;
        const t = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
        const dev = `${site.code}-01`;
        lines.push(`${u.emp_no},${ds} ${t(inMin)},${dev}`);
        if (rnd() > 0.05) lines.push(`${u.emp_no},${ds} ${t(outMin)},${dev}`); // 가끔 퇴근 미인식
      }
    }
    return lines.join('\n');
  }
  function viewAttImport() {
    $app.innerHTML = shell('/att/import', `${topbar('출퇴근 기록 가져오기')}
      <div class="panel"><p>지문인식기에서 내보낸 출퇴근 기록을 가져옵니다. 형식: <code>사번,YYYY-MM-DD HH:MM,단말</code> (한 줄에 한 건). 같은 기록을 다시 올려도 중복 저장되지 않습니다.</p>
        <p class="muted small">지문 데이터(생체정보)는 받지 않고, 누가 몇 시에 찍었는지만 저장합니다. 실제 단말 기종이 확인되면 자동 수집으로 바꿉니다.</p>
        <div class="row" style="margin-bottom:8px"><input type="file" id="csvf" accept=".csv,.txt"><button class="btn" id="sample">예시 데이터 채우기 (지난주~어제)</button></div>
        <textarea id="csv" rows="12" placeholder="E006,2026-12-01 08:25,P2-01"></textarea>
        <div class="actions" style="margin-top:8px"><button class="btn pri" id="imp">가져오기</button></div><div id="res"></div></div>`);
    bindShell();
    document.getElementById('sample').onclick = () => { document.getElementById('csv').value = samplePunches(); };
    document.getElementById('csvf').onchange = async (e) => { const f = e.target.files[0]; if (f) document.getElementById('csv').value = await f.text(); };
    document.getElementById('imp').onclick = run(async () => {
      const r = await api('POST', '/api/attendance/punches', document.getElementById('csv').value, { type: 'text/csv' });
      document.getElementById('res').innerHTML = `<p class="ok">새 기록 ${r.inserted}건 저장, 중복 ${r.duplicates}건 건너뜀, 근태 ${r.affected}일 재계산.</p>${r.errors.length ? `<p class="bad">오류 ${r.errors.length}건:</p><ul>${r.errors.slice(0, 20).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`;
      toast('가져오기를 마쳤습니다.');
    });
  }
  async function viewAttMonthly() {
    const qs = new URLSearchParams(location.hash.split('?')[1] || '');
    const ym = qs.get('ym') || S.me.today.slice(0, 7); const site = qs.get('site') || String(S.meta.sites[0].id);
    const r = await api('GET', `/api/attendance/monthly?ym=${ym}&site_id=${site}`);
    $app.innerHTML = shell('/att/monthly', `${topbar('월 마감·급여 자료', `<input type="month" id="ym" value="${esc(ym)}"><select id="st">${S.meta.sites.map((s) => `<option value="${s.id}" ${String(s.id) === site ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
        <a class="btn" href="/api/export/payroll.csv?site_id=${esc(site)}&ym=${esc(ym)}">급여용 엑셀(CSV)</a>${r.closed ? '<span class="badge b-APPROVED">마감 완료</span>' : '<button class="btn pri" id="close">이 달 마감</button>'}`)}
      <div class="panel scroll" style="padding:0"><table><thead><tr><th>사번</th><th>이름</th><th>부서</th><th>직군</th><th class="num">출근일</th><th class="num">지각</th><th class="num">조퇴</th><th class="num">결근</th><th class="num">기록 누락</th><th class="num">휴가</th><th class="num">근무시간</th><th class="num">초과근무</th></tr></thead><tbody>
        ${r.rows.map((x) => `<tr><td>${esc(x.emp_no)}</td><td class="nowrap">${esc(x.name)}</td><td>${esc(x.dept)}</td><td>${x.job_type === 'production' ? '생산직' : '사무직'}</td><td class="num">${x.work_days}</td><td class="num">${x.late_count}</td><td class="num">${x.early_count}</td>
          <td class="num">${x.absent_days}</td><td class="num">${x.missing_days}</td><td class="num">${x.leave_days}</td><td class="num">${hm(x.work_min)}</td><td class="num"><b>${hm(x.ot_min)}</b></td></tr>`).join('')}</tbody></table></div>
      <h2>근태 정정 이력</h2><div class="panel scroll" style="padding:0">${r.changes.length ? `<table><thead><tr><th>일시</th><th>대상</th><th>근무일</th><th>사유</th><th>마감 후</th></tr></thead><tbody>${r.changes.map((c) => `<tr><td class="small">${esc(c.created_at)}</td><td>${esc(c.name)}</td><td>${esc(c.work_date)}</td><td>${esc(c.reason)}</td><td>${c.after_close ? '<span class="bad">마감 후 정정</span>' : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">정정 이력이 없습니다.</div>'}</div>`);
    bindShell();
    const go = () => { location.hash = `#/att/monthly?ym=${document.getElementById('ym').value}&site=${document.getElementById('st').value}`; };
    document.getElementById('ym').onchange = go; document.getElementById('st').onchange = go;
    const cl = document.getElementById('close');
    if (cl) cl.onclick = run(async () => { if (cl.dataset.ok !== '1') { cl.dataset.ok = '1'; cl.textContent = '한 번 더 누르면 마감'; return; } await api('POST', '/api/attendance/close', { site_id: Number(site), ym }); toast('마감했습니다.'); viewAttMonthly(); });
  }

  // ---------- 내보내기·알림
  function viewExports() {
    const ym = S.me.today.slice(0, 7);
    $app.innerHTML = shell('/exports', `${topbar('내보내기·데이터')}
      <div class="panel"><h2 style="margin-top:0">iCUBE 전표 업로드용 CSV</h2><p class="muted small">결재 완료된 지출결의·출장경비의 지급 항목을 한 줄씩 내보냅니다. 열 구성은 경영지원본부의 iCUBE 업로드 양식을 받은 뒤 맞춥니다.</p>
        <div class="row"><input type="month" id="ym" value="${ym}"><a class="btn pri" id="dl" href="/api/export/icube.csv?ym=${ym}">CSV 내려받기</a></div></div>
      <div class="panel"><h2 style="margin-top:0">지출결의 데이터 API (AI 자동화 연계)</h2><p class="small">자금일보·지출 증빙 대사·전표 초안 자동화가 읽는 구조화 데이터입니다. 키는 <code>문서번호#항목번호</code>입니다.</p>
        <p><a href="/api/expense-items" target="_blank" rel="noopener">/api/expense-items</a> <span class="muted small">(JSON, 자금·회계 권한 필요)</span></p></div>`);
    bindShell();
    document.getElementById('ym').onchange = (e) => { document.getElementById('dl').href = `/api/export/icube.csv?ym=${e.target.value}`; };
  }
  async function viewOutbox() {
    const rows = await api('GET', '/api/outbox');
    await loadMe(true);
    $app.innerHTML = shell('/outbox', `${topbar('알림함')}<p class="muted small">운영 시에는 같은 알림이 Outlook 메일과 Teams로 발송됩니다. 시제품에서는 여기에 모아 보여 줍니다.</p>
      <div class="panel scroll" style="padding:0">${rows.length ? `<table><tbody>${rows.map((o) => `<tr class="${o.doc_id ? 'click' : ''}" data-doc="${o.doc_id || ''}"><td class="nowrap small">${esc(o.created_at)}</td><td>${o.read_at ? '' : '<b>●</b> '}${esc(o.subject)}</td><td class="small muted">${esc(o.body)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">알림이 없습니다.</div>'}</div>`);
    bindShell();
    document.querySelectorAll('tr[data-doc]').forEach((tr) => { if (tr.dataset.doc) tr.onclick = () => { location.hash = `#/doc/${tr.dataset.doc}`; }; });
  }

  // ---------- 라우터
  async function loadMe(refresh) {
    S.me = await api('GET', '/api/me');
    if (!S.meta || !refresh) S.meta = await api('GET', '/api/meta');
  }
  async function route() {
    const h = location.hash.replace(/^#/, '') || '/box/pending';
    const path = h.split('?')[0];
    try {
      if (path === '/login') return viewLogin();
      if (!S.me) await loadMe();
      let m;
      if ((m = /^\/box\/(\w+)$/.exec(path))) return await viewBox(m[1]);
      if (path === '/new') return await viewCompose(null);
      if ((m = /^\/edit\/(\d+)$/.exec(path))) return await viewCompose(Number(m[1]));
      if ((m = /^\/doc\/(\d+)$/.exec(path))) return await viewDoc(Number(m[1]));
      if (path === '/att/me') return await viewAttMe();
      if (path === '/att/daily') return await viewAttDaily();
      if (path === '/att/import') return viewAttImport();
      if (path === '/att/monthly') return await viewAttMonthly();
      if (path === '/exports') return viewExports();
      if (path === '/outbox') return await viewOutbox();
      location.hash = '#/box/pending';
    } catch (e) {
      if (!S.me) return viewLogin();
      toast(e.message, true);
      if (!document.querySelector('.shell')) $app.innerHTML = shell('', `<div class="panel empty">${esc(e.message)}</div>`);
    }
  }
  window.addEventListener('hashchange', route);
  route();
})();
