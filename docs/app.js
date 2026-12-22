/* 의원·보좌진 찾기
 * 데이터: data/members.json, data/changes.json, data/meta.json, data/departed.json(퇴직자 명단, 무기한) (매일 자동 갱신), data/districts.json(제22대 선거구역표, 고정), data/assembly_links.json(국회 홈페이지 주소, 확인된 것)
 * 개인 모드: 내가 표시한 '아는 사람'과 내 메모
 * 팀 모드  : 팀원들이 표시한 '아는 사람'을 합쳐서 보여줌 (메모는 본인만 보임)
 */
(function () {
'use strict';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CFG = window.APP_CONFIG || {};
const ROLES = ['보좌관', '비서관', '비서'];
// 화면에 보여 줄 때만 직급 이름을 바꾼다. 국회 API 원본 데이터(데이터 파일)는 그대로 둔다.
const ROLE_LABEL = { '비서관': '선임비서관', '비서': '비서관' };
const rl = (r) => ROLE_LABEL[r] || r;
const ROLE_CLS = { '보좌관': 'r-aide', '비서관': 'r-sec', '비서': 'r-asst' };
const PARTY_CLS = { '더불어민주당': 'pty-dp', '국민의힘': 'pty-ppp', '조국혁신당': 'pty-rk', '개혁신당': 'pty-rf' };
const pty = (p) => (p ? '<span class="pty ' + (PARTY_CLS[p] || '') + '">' + esc(p) + '</span>' : '');
const idOf = (code) => String(code || '').replace(/[^A-Za-z0-9]/g, '');
const LS_MODE = 'af-mode', LS_SEEN = 'af-seen-date';
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* 저장 불가 환경 */ } };

/* ---------- 상태 ---------- */
let members = [], staffIdx = [], memberById = {}, validKeys = {}, meta = {}, changes = [], departed = [], districtAreas = {}, assemblyLinks = {};
let mode = lsGet(LS_MODE) === 'team' ? 'team' : 'personal';
let query = '', party = '', committee = '', lastQuery = '', chgOnly = false, showChanges = false;
let sbFailed = false;   // 로그인 서버 연결 실패 (로그인 전 화면을 '불러오는 중'에서 안내로)
let sb = null, me = null, authOpen = false, authMsg = '', inited = false, lastEmail = '';
let myMarks = new Set(), myMemos = {}, othersMarks = [], profiles = {}, kmap = {};
// 관리자: Supabase의 admins 표에 등록된 계정. 관리자 모드를 켰을 때만 남의 ★·등록자 기록을 지우는 버튼이 보인다.
let admins = new Set(), adminOn = false, markAt = {}, statSort = 'people', statUser = '', statTab = 'solo';
const isAdmin = () => !!(me && admins.has(me.uid));
const adminMode = () => isAdmin() && adminOn;
let phones = {}, regs = {}, phonesOk = true, editPhoneKey = '', importState = null;
// 팀 메모: 의원실(의원 코드)별로 팀원 모두가 보는 메모. 로그인했을 때만 불러오고 이 브라우저에 저장하지 않는다
let meetings = [], mtOk = false;   // 일정표(calendar.html)의 만남 기록: 의원실 화면 맨 아래 '만난 기록'
let teamMemos = {}, tmOk = false, tmEdit = null, tmOpen = new Set();   // tmEdit: { code, id(수정할 메모, 새 메모는 0) }   // 전화번호는 로그인했을 때만 불러오고, 이 브라우저에 저장하지 않는다
let pending = 0, queue = Promise.resolve();
const memoTimers = {};

/* ---------- 표시 저장 (이 브라우저 / 로그인 시 서버) ---------- */
const cacheKey = () => 'af-marks-v2-' + (me ? me.uid : 'local');
function cacheRead(which) {
  try {
    const o = JSON.parse(lsGet('af-marks-v2-' + which) || '{}');
    return { marks: Array.isArray(o.marks) ? o.marks : [], memos: o.memos && typeof o.memos === 'object' ? o.memos : {} };
  } catch (e) { return { marks: [], memos: {} }; }
}
function cacheWrite() { lsSet(cacheKey(), JSON.stringify({ marks: [...myMarks], memos: myMemos })); }
function useLocalCache() { const c = cacheRead('local'); myMarks = new Set(c.marks); myMemos = c.memos; }

function rebuildKmap() {
  kmap = {};
  myMarks.forEach((k) => { (kmap[k] = kmap[k] || []).push('me'); });
  othersMarks.forEach((r) => { (kmap[r.key] = kmap[r.key] || []).push(r.user_id); });
}
const isKnown = (key) => (mode === 'team' ? !!(kmap[key] && kmap[key].length) : myMarks.has(key));
// 관리자 모드: 아는 팀원 이름 옆에 × (남이 잘못 단 ★ 지우기). 의원 상세 화면에서만 쓴다.
function knowerHtml(key) {
  return (kmap[key] || []).slice().sort((a, b) => (a === 'me' ? -1 : b === 'me' ? 1 : 0)).map((id) => {
    const n = esc(id === 'me' ? '나' : profiles[id] || '팀원');
    return id !== 'me' && adminMode() ? n + '<button type="button" class="xdel" data-mark-del="' + esc(key) + '|' + esc(id) + '" title="이 팀원의 ★ 표시 지우기" aria-label="' + n + '의 ★ 표시 지우기">×</button>' : n;
  }).join(', ');
}
function knowerNames(key) {
  return (kmap[key] || []).slice().sort((a, b) => (a === 'me' ? -1 : b === 'me' ? 1 : 0))
    .map((id) => (id === 'me' ? '나' : profiles[id] || '팀원'));
}

function remote(fn) {
  if (!sb || !me) return;
  pending++;
  queue = queue.then(fn)
    .catch((e) => setStatus('서버에 저장하지 못했습니다. 잠시 후 다시 시도하세요. (' + ((e && e.message) || e) + ')', true))
    .then(() => { pending--; });
}
function toggleMine(key) {
  if (myMarks.has(key)) {
    myMarks.delete(key);
    const hadMemo = key in myMemos; delete myMemos[key];
    remote(async () => {
      let r = await sb.from('marks').delete().eq('user_id', me.uid).eq('key', key); if (r.error) throw r.error;
      if (hadMemo) { r = await sb.from('memos').delete().eq('user_id', me.uid).eq('key', key); if (r.error) throw r.error; }
    });
  } else {
    myMarks.add(key);
    remote(async () => { const r = await sb.from('marks').insert({ user_id: me.uid, key }); if (r.error && r.error.code !== '23505') throw r.error; });
  }
  rebuildKmap(); cacheWrite(); updateMeta();
}
function setMemo(key, v) {
  if (!myMarks.has(key)) return;
  myMemos[key] = v; cacheWrite();
  clearTimeout(memoTimers[key]);
  memoTimers[key] = setTimeout(() => remote(async () => {
    if (!myMarks.has(key)) return;
    const r = v
      ? await sb.from('memos').upsert({ user_id: me.uid, key, memo: v, updated_at: new Date().toISOString() })
      : await sb.from('memos').delete().eq('user_id', me.uid).eq('key', key);
    if (r.error) throw r.error;
  }), 600);
}
/* ---------- 이동한 보좌진의 '아는 사람' 표시 따라가기 ---------- */
// 변동 기록에 '의원실 A → 의원실 B 이동'이 있고, 내가 A의 그 사람을 표시해 두었으며,
// 지금 A에는 없고 B에 있으면 표시(와 메모)를 B로 옮긴다. (이름만 같은 다른 사람일 가능성은 낮다고 보고 따라감)
function planMoves(marks) {
  const ops = [], taken = new Set();
  if (!members.length || !changes.length) return ops;
  const evs = [];
  changes.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).forEach((d) => d.events.forEach((e) => { if (e.type === 'staff_moved' && e.from && e.to) evs.push(e); }));
  const cur = new Set(marks);
  evs.forEach((e) => {
    const from = 's:' + idOf(e.from.code) + ':' + e.person, to = 's:' + idOf(e.to.code) + ':' + e.person;
    if (!cur.has(from) || validKeys[from] || !validKeys[to]) return;
    cur.delete(from); cur.add(to);
    const prev = ops.find((o) => o.to === from);   // A→B 뒤 B→C 로 또 옮긴 경우 한 번에 처리
    if (prev) prev.to = to; else ops.push({ from, to });
  });
  return ops.filter((o) => o.from !== o.to);
}
function applyMoves(ops, marks, memos) {
  ops.forEach((o) => {
    marks.delete(o.from); marks.add(o.to);
    if (memos[o.from] && !memos[o.to]) memos[o.to] = memos[o.from];
    delete memos[o.from];
  });
}
async function persistMoves(ops, memos) {
  const ins = ops.map((o) => ({ user_id: me.uid, key: o.to }));
  let r = await sb.from('marks').insert(ins); if (r.error && r.error.code !== '23505') throw r.error;
  const memoRows = ops.filter((o) => memos[o.from]).map((o) => ({ user_id: me.uid, key: o.to, memo: memos[o.from], updated_at: new Date().toISOString() }));
  if (memoRows.length) { r = await sb.from('memos').upsert(memoRows); if (r.error) throw r.error; }
  const olds = ops.map((o) => o.from);
  r = await sb.from('marks').delete().eq('user_id', me.uid).in('key', olds); if (r.error) throw r.error;
  r = await sb.from('memos').delete().eq('user_id', me.uid).in('key', olds); if (r.error) throw r.error;
}
// 전화번호도 같은 규칙으로 따라간다. 번호는 팀 공유라서 누가 접속하든 한 번 옮기면 모두에게 반영된다.
// 새 의원실 쪽에 이미 번호가 있으면 덮어쓰지 않는다. 등록자 기록(phone_regs)은 DB에서 함께 옮겨진다.
function planPhoneMoves() {
  const ops = [];
  if (!members.length || !changes.length) return ops;
  const cur = {}; Object.keys(phones).forEach((k) => { cur[k] = 1; });
  changes.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).forEach((d) => d.events.forEach((e) => {
    if (e.type !== 'staff_moved' || !e.from || !e.to) return;
    const from = 's:' + idOf(e.from.code) + ':' + e.person, to = 's:' + idOf(e.to.code) + ':' + e.person;
    if (!cur[from] || validKeys[from] || !validKeys[to] || cur[to]) return;
    delete cur[from]; cur[to] = 1;
    const prev = ops.find((o) => o.to === from);
    if (prev) prev.to = to; else ops.push({ from, to });
  }));
  return ops.filter((o) => o.from !== o.to);
}
async function movePhones() {
  const ops = planPhoneMoves().filter((o) => canEditPhone(o.from)); let n = 0;   // 등록자·관리자가 접속하면 옮겨진다
  for (const o of ops) {
    const r = await sb.from('phones').update({ key: o.to, updated_by: me.uid, updated_at: new Date().toISOString() }).eq('key', o.from);
    if (r.error) continue;   // 다른 팀원이 먼저 옮겼거나 저장 실패: 다음 갱신 때 다시 확인
    phones[o.to] = phones[o.from]; delete phones[o.from];
    if (regs[o.from]) { regs[o.to] = regs[o.from]; delete regs[o.from]; }
    n++;
  }
  return n;
}
/* ---------- 전화번호 (팀 공유, 로그인한 팀원에게만 보임) ---------- */
const digitsOf = (v) => String(v || '').replace(/\D/g, '');
function fmtPhone(v) {
  let d = digitsOf(v);
  if (d.indexOf('82') === 0 && d.length >= 11) d = '0' + d.slice(2);
  if (d.length < 9 || d.length > 11 || d[0] !== '0') return '';
  if (d.indexOf('02') === 0) return d.length === 9 ? d.replace(/^(02)(\d{3})(\d{4})$/, '$1-$2-$3') : d.replace(/^(02)(\d{4})(\d{4})$/, '$1-$2-$3');
  return d.length === 10 ? d.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3') : d.replace(/^(\d{3})(\d{4})(\d{4})$/, '$1-$2-$3');
}
const phoneOf = (key) => (me && phones[key] ? phones[key].phone : '');
// 전화 걸기는 휴대폰·태블릿(터치 기기)에서만 링크로 만든다. PC에서는 복사할 수 있는 일반 글자로 보여 준다.
const canDial = () => !!(window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches);
const ICON_MOBILE = '<svg class="ico-mobile" viewBox="0 0 16 16" width="12" height="14" aria-hidden="true"><path fill="currentColor" d="M5 .8h6a1.7 1.7 0 0 1 1.7 1.7v11A1.7 1.7 0 0 1 11 15.2H5a1.7 1.7 0 0 1-1.7-1.7v-11A1.7 1.7 0 0 1 5 .8zm0 1.5a.2.2 0 0 0-.2.2V12h6.4V2.5a.2.2 0 0 0-.2-.2H5zm3 10.7a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6z"/></svg>';
const telLink = (p) => canDial() ? '<a class="tel" href="tel:' + esc(digitsOf(p)) + '" title="눌러서 전화 걸기">' + ICON_MOBILE + esc(p) + '</a>'
  : '<span class="tel plain">' + ICON_MOBILE + esc(p) + '</span>';
// 이 번호를 등록한 팀원 (여러 명이 같은 번호를 등록했으면 모두). 다른 번호를 등록한 팀원이 있으면 따로 알려 준다.
const whoName = (uid) => (me && uid === me.uid ? '나' : profiles[uid] || '팀원');
function regLine(key) {
  const p = phoneOf(key); if (!p) return '';
  const list = (regs[key] || []).slice().sort((a, b) => (a.at < b.at ? -1 : 1));
  const same = list.filter((r) => r.phone === p), diff = list.filter((r) => r.phone !== p);
  const adm = adminMode();
  const nm = (r) => esc(whoName(r.uid)) + (adm ? '<button type="button" class="xdel" data-reg-del="' + esc(key) + '|' + esc(r.uid) + '" title="이 등록 기록 지우기" aria-label="' + esc(whoName(r.uid)) + ' 등록 기록 지우기">×</button>' : '');
  let names = same.map(nm);
  if (!names.length && phones[key].by) names = [esc(whoName(phones[key].by))];
  let h = names.length ? '<div class="regline">등록: ' + names.join(', ') + '</div>' : '';
  const groups = {}; diff.forEach((r) => { (groups[r.phone] = groups[r.phone] || []).push(nm(r)); });
  Object.keys(groups).forEach((ph) => { h += '<div class="regline other">다른 번호 ' + esc(ph) + ' (' + groups[ph].join(', ') + ')</div>'; });
  return h;
}
// 이미 있는 번호는 그 번호를 등록한 팀원과 관리자만 고치거나 지울 수 있다 (빈 칸에 새로 넣는 것은 누구나)
function canEditPhone(key) {
  if (!me) return false; const ph = phones[key]; if (!ph) return true;
  return isAdmin() || ph.by === me.uid || (regs[key] || []).some((r) => r.uid === me.uid);
}
function phoneLine(key, name) {
  if (!me || !phonesOk) return '';
  const p = phoneOf(key);
  if (editPhoneKey === key) {
    return '<form class="phoneedit" data-phone-form="' + esc(key) + '"><input type="tel" inputmode="tel" maxlength="20" placeholder="010-0000-0000" value="' + esc(p) + '" aria-label="' + esc(name) + ' 전화번호">'
      + '<button class="btn primary" type="submit">저장</button>' + (p ? '<button class="btn danger" type="button" data-phone-del="' + esc(key) + '">삭제</button>' : '')
      + '<button class="btn" type="button" data-phone-cancel="1">취소</button></form>';
  }
  return p ? '<div class="phoneline">' + telLink(p) + (canEditPhone(key) ? '<button type="button" class="pedit" data-phone-edit="' + esc(key) + '">수정</button>'
      : '<span class="plock" title="번호를 등록한 팀원과 관리자만 고칠 수 있습니다">🔒</span>') + '</div>' + regLine(key)
    : '<div class="phoneline"><button type="button" class="pedit add" data-phone-edit="' + esc(key) + '">＋ 전화번호</button></div>';
}
async function savePhone(key, raw) {
  const v = String(raw || '').trim();
  const p = v ? fmtPhone(v) : '';
  if (v && !p) { setStatus('전화번호 형식을 확인해 주세요. 예: 010-1234-5678', true); return; }
  editPhoneKey = '';
  const at = new Date().toISOString();
  if (p) {
    phones[key] = { phone: p, by: me.uid, at };
    regs[key] = (regs[key] || []).filter((r) => r.uid !== me.uid).concat([{ uid: me.uid, phone: p, at }]);
  } else { delete phones[key]; delete regs[key]; }
  render(true);
  remote(async () => {
    let r = p ? await sb.from('phones').upsert({ key, phone: p, updated_by: me.uid, updated_at: at })
      : await sb.from('phones').delete().eq('key', key);   // 번호를 지우면 등록자 기록도 함께 지워진다
    if (r.error) throw r.error;
    if (p) { r = await sb.from('phone_regs').upsert({ key, user_id: me.uid, phone: p, at }); if (r.error && !regsMissing(r.error)) throw r.error; }
  });
}

// 등록자 표(phone_regs)가 아직 없으면 등록자 기록만 건너뛴다
const regsMissing = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || /phone_regs/.test(e.message || ''));
function adminHtml() {
  if (!isAdmin()) return '';
  return '<div class="import adminbox"><div class="imptitle">관리자</div>'
    + '<label class="chk"><input type="checkbox" id="adminOn"' + (adminOn ? ' checked' : '') + '> 관리자 모드 켜기</label>'
    + (adminOn ? '<a class="btn" href="#admin" id="statsLink" data-closeauth="1">📊 팀원별 통계 보기</a>'
      + '<button type="button" class="btn" id="exportCsv">⬇ 팀 전체 데이터 CSV 내려받기</button>'
      + '<p class="hint" style="margin:0">의원실·이름·직급·전화번호·등록자·등록일·아는 팀원(★ 표시일)을 한 사람당 한 줄로 내려받습니다. 팀원 개인 메모는 들어가지 않습니다. 전화번호가 들어 있으니 파일 보관에 주의하세요.</p>'
      + (tmOk ? '<button type="button" class="btn" id="exportTm">⬇ 팀 메모 CSV 내려받기</button>'
        + '<p class="hint" style="margin:0">모든 의원실의 팀 메모를 날짜·의원실·안건·내용·작성자 순으로 내려받습니다. (최근 날짜가 위)</p>' : '') : '')
    + '<p class="hint" style="margin:0">켜면 의원 상세 화면에서 팀원이 잘못 단 ★ 표시와 전화번호 등록 기록 옆에 × 버튼이 보입니다. 전화번호는 누가 등록했든 고치거나 지울 수 있고, 팀 메모도 누가 썼든 고치거나 지울 수 있습니다. 팀원의 개인 메모는 관리자도 볼 수 없습니다.</p></div>';
}
// 팀 전체 데이터 CSV: ★ 표시되었거나 전화번호가 있는 사람마다 한 줄 (엑셀에서 한글이 깨지지 않게 BOM을 붙인다)
function teamCsv() {
  const info = {}; staffIdx.forEach((e) => { info[e.key] = e; });
  const nameOf = (uid) => profiles[uid] || (me && uid === me.uid ? '나' : '팀원');
  const day = (iso) => { if (!iso) return ''; const d = new Date(iso); if (isNaN(d)) return ''; return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const marks = [...myMarks].map((k) => ({ user_id: me.uid, key: k })).concat(othersMarks);
  const byKey = {};
  const K = (k) => byKey[k] || (byKey[k] = { marks: [] });
  marks.forEach((r) => K(r.key).marks.push(r));
  Object.keys(phones).forEach((k) => K(k));
  const rows = Object.keys(byKey).map((k) => {
    const isM = k.indexOf('m:') === 0, mid = isM ? k.slice(2) : k.split(':')[1], m = memberById[mid];
    const nm = isM ? (m ? m.name : '') : k.split(':').slice(2).join(':');
    const e = info[k], ph = phones[k], g = (regs[k] || []).slice().sort((a, b) => (a.at < b.at ? -1 : 1));
    const same = ph ? g.filter((r) => r.phone === ph.phone) : [], other = ph ? g.filter((r) => r.phone !== ph.phone) : [];
    const kn = byKey[k].marks.slice().sort((a, b) => ((markAt[a.user_id + '|' + a.key] || '') < (markAt[b.user_id + '|' + b.key] || '') ? -1 : 1));
    return [m ? m.name + ' 의원실' : '(명단에 없는 의원실)', m ? m.party || '' : '', m ? m.district || '' : '', m ? m.office || '' : '',
      isM ? '의원' : '보좌진', nm, isM ? (m && m.role ? m.role : '의원') : (e ? rl(e.role) : ''), validKeys[k] ? '현재 명단' : '명단에 없음',
      ph ? ph.phone : '', same.length ? same.map((r) => nameOf(r.uid)).join(', ') : (ph && ph.by ? nameOf(ph.by) : ''),
      same.length ? day(same[0].at) : (ph ? day(ph.at) : ''), ph ? day(ph.at) : '',
      other.map((r) => r.phone + ' (' + nameOf(r.uid) + ', ' + day(r.at) + ')').join('; '),
      kn.length, kn.map((r) => nameOf(r.user_id) + (markAt[r.user_id + '|' + r.key] ? ' (' + day(markAt[r.user_id + '|' + r.key]) + ')' : '')).join(', ')];
  });
  rows.sort((a, b) => a[0].localeCompare(b[0]) || (a[4] === '의원' ? -1 : b[4] === '의원' ? 1 : 0) || a[5].localeCompare(b[5]));
  const head = ['의원실', '정당', '선거구', '사무실', '구분', '이름', '직급', '명단 상태', '전화번호', '번호 등록자', '첫 등록일', '번호 최종 수정일', '다른 번호 (등록자, 날짜)', '아는 팀원 수', '아는 팀원 (★ 표시일)'];
  const cell = (v) => { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n;]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };   // 엑셀 수식으로 읽히지 않게
  return { text: '﻿' + [head].concat(rows).map((r) => r.map(cell).join(',')).join('\r\n'), n: rows.length };
}
async function exportCsv() {
  if (!adminMode()) return;
  setStatus('최신 데이터를 불러오는 중…');
  try { await loadRemote(); } catch (e) { /* 이미 불러온 데이터로 내보낸다 */ }
  const { text, n } = teamCsv();
  const d = new Date(), stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  a.download = 'assembly-network_team_' + stamp + '.csv';   // 영문 파일명: 일부 브라우저가 한글 파일명을 'download'로 바꿔 버린다
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  setStatus('팀 전체 데이터 ' + n + '명을 CSV로 내려받았습니다.');
}
async function adminDelete(table, key, uid, label) {
  if (!adminMode()) return;
  if (!window.confirm(label + ' 지울까요? 되돌릴 수 없습니다.')) return;
  const r = await sb.from(table).delete().eq('key', key).eq('user_id', uid);
  if (r.error) { setStatus('지우지 못했습니다. (' + r.error.message + ')', true); return; }
  if (table === 'marks') othersMarks = othersMarks.filter((x) => !(x.key === key && x.user_id === uid));
  else regs[key] = (regs[key] || []).filter((x) => x.uid !== uid);
  rebuildKmap(); setStatus(label + ' 지웠습니다.'); render(true);
}
/* ---------- 팀 메모 (의원실별, 팀원 모두가 봄) ---------- */
const todayStr = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const dotDate = (s) => String(s || '').slice(0, 10).replace(/-/g, '.');
const tmSorted = (code) => (teamMemos[code] || []).slice().sort((a, b) => (a.memo_date < b.memo_date ? 1 : a.memo_date > b.memo_date ? -1 : (a.created_at < b.created_at ? 1 : -1)));
const tmCanEdit = (r) => !!me && (r.created_by === me.uid || adminMode());
function tmForm(code, r) {
  return '<div class="tmform" data-tmform="' + esc(code) + '">'
    + '<div class="tmrow"><input type="date" id="tmDate" value="' + esc(r ? r.memo_date : todayStr()) + '" aria-label="날짜" required>'
    + '<input type="text" id="tmAgenda" maxlength="200" placeholder="안건 (예: ○○법 개정안 협조 요청)" value="' + esc(r ? r.agenda : '') + '" aria-label="안건"></div>'
    + '<textarea id="tmBody" maxlength="2000" rows="3" placeholder="내용 (선택) · 논의 내용, 결과, 다음 할 일 등" aria-label="내용">' + esc(r ? r.body : '') + '</textarea>'
    + '<div class="tmbtns"><button type="button" class="btn primary" data-tm-save="' + (r ? r.id : 0) + '">저장</button><button type="button" class="btn" data-tm-cancel="1">취소</button>'
    + '<span class="tmmsg" id="tmMsg" role="status"></span></div></div>';
}
// 목록의 팀 메모 개수 배지: 오른쪽 위, 별(☆) 왼쪽 (다른 값: 'name' 이름 옆 / 'badges' 아는 의원 칩 줄)
const TM_BADGE_POS = 'right';
const tmCount = (m) => (me && tmOk && teamMemos[m.code] ? teamMemos[m.code].length : 0);
const tmBadge = (m) => { const n = tmCount(m); return n ? '<span class="tmcount" title="팀 메모 ' + n + '건">📝 ' + n + '</span>' : ''; };
// 팀 메모 검색: 안건·내용 (두 글자부터, 띄어쓰기 무시)
function tmHits(m, text) {
  if (!me || !tmOk) return null;
  const qq = squash(text); if (qq.length < 2) return null;
  const hits = tmSorted(m.code).filter((r) => squash(r.agenda + ' ' + (r.body || '')).indexOf(qq) >= 0);
  return hits.length ? hits : null;
}
function tmTag(hits, text) {
  const r = hits[0], inAgenda = squash(r.agenda).indexOf(squash(text)) >= 0;
  let snip = esc(r.agenda);
  if (inAgenda) snip = hl(r.agenda, text);
  else { const b = String(r.body || '').replace(/\s+/g, ' '), i = b.toLowerCase().indexOf(text.toLowerCase());
    snip = esc(r.agenda) + ' <span class="units">— ' + (i >= 0 ? (i > 12 ? '…' : '') + hl(b.slice(Math.max(0, i - 12), i + text.length + 24), text) + (i + text.length + 24 < b.length ? '…' : '') : esc(b.slice(0, 30)) + '…') + '</span>'; }
  return '<div class="sub tline"><span class="units">팀 메모</span> ' + esc(dotDate(r.memo_date)) + ' ' + snip + (hits.length > 1 ? ' <span class="units">외 ' + (hits.length - 1) + '건</span>' : '') + '</div>';
}
/* ---------- 만난 기록 (일정표에서 이 의원실을 고르고 체크한 사람) ---------- */
const mdShort = (d) => { const p = String(d || '').split('-'); return p.length === 3 ? Number(p[1]) + '.' + Number(p[2]) : ''; };
/* 만남으로 세는 일정: 이미 지난 것만(오늘은 시작 시간이 지나면), 올해와 작년 2개년. calendar.js 의 metDone 과 같은 규칙 */
function metDone(e) {
  const n = new Date(), p2 = (x) => String(x).padStart(2, '0'), t = n.getFullYear() + '-' + p2(n.getMonth() + 1) + '-' + p2(n.getDate());
  if (Number(e.meet_date.slice(0, 4)) < n.getFullYear() - 1 || e.meet_date > t) return false;
  return e.meet_date < t || !e.meet_time || e.meet_time <= p2(n.getHours()) + ':' + p2(n.getMinutes());
}
function metByYear(dates, link) {
  const g = {}; dates.slice().sort().reverse().forEach((d) => { (g[d.slice(0, 4)] = g[d.slice(0, 4)] || []).push(link(d)); });
  return Object.keys(g).sort().reverse().map((y) => '<span class="yr"><em>' + y + '년</em> ' + g[y].join(', ') + '</span>').join('');
}
function meetSection(m) {
  if (!sb || !me || !mtOk) return '';
  const mine = mode !== 'team';
  const yNow = new Date().getFullYear(), years = (yNow - 1) + '~' + yNow + '년';
  const list = meetings.filter((e) => metDone(e) && (!mine || e.user_id === me.uid) && (e.offices || []).some((o) => o.c === m.id));
  const calLink = (d, t) => '<a class="mrd" href="calendar.html?d=' + esc(d) + '">' + esc(t || mdShort(d)) + '</a>';
  const head = '<h4>만난 기록 <span class="count">' + (mine ? '내 기록' : '팀 전체') + '</span></h4>';
  if (!list.length) return '<section class="sec mrec">' + head + '<p class="empty">' + years + '에 지나간 만남이 없습니다. <a href="calendar.html">일정표</a>에서 이 의원실을 고르고 만난 사람을 체크해 두면, 그 일정이 지난 뒤 여기에 모입니다.</p></section>';
  const dates = list.map((e) => e.meet_date).sort(), last = dates[dates.length - 1];
  const P = {};
  list.forEach((e) => (e.offices || []).filter((o) => o.c === m.id).forEach((o) => (o.met || []).forEach((p) => {
    const x = P[p.k] || (P[p.k] = { k: p.k, n: p.n, r: p.r, dates: [] }); x.dates.push(e.meet_date);
  })));
  const ppl = Object.values(P).map((x) => { x.dates.sort(); return x; }).sort((a, b) => b.dates.length - a.dates.length || (a.dates[a.dates.length - 1] < b.dates[b.dates.length - 1] ? 1 : -1));
  const rows = ppl.map((x) => '<li><span class="mrn">' + esc(x.n) + '</span><small>' + esc(x.r) + '</small><span class="mrx">' + x.dates.length + '회 · ' + metByYear(x.dates, (d) => calLink(d)) + '</span></li>').join('');
  return '<section class="sec mrec">' + head
    + '<p class="mrsum"><b>' + list.length + '회</b> 만남 · 최근 ' + calLink(last, last.slice(0, 4) + '.' + mdShort(last)) + '</p>'
    + (rows ? '<ul class="mrl">' + rows + '</ul>' : '<p class="empty">만남은 있지만 체크한 사람이 없습니다.</p>')
    + '<p class="hint" style="margin:8px 0 0">' + (mine ? '개인 모드라 내 기록만 보입니다. 팀 모드로 바꾸면 팀원 기록도 함께 보입니다. ' : '') + years + '에 지나간 일정만 셉니다. 날짜를 누르면 일정표의 그날로 갑니다.</p></section>';
}
function teamMemoSection(m) {
  if (!sb) return '';
  if (!me) return '<section class="sec tmemo"><h4><span class="tmtoggle off">팀 메모</span></h4><p class="empty">로그인하면 이 의원실의 팀 메모를 보고 쓸 수 있습니다.</p></section>';
  if (!tmOk) return '';
  const list = tmSorted(m.code), ed = tmEdit && tmEdit.code === m.code ? tmEdit : null;
  const lq = (lastQuery || '').trim();
  if (lq && tmHits(m, lq) && !tmOpen.has('closed:' + m.code)) tmOpen.add(m.code);
  const open = !!ed || tmOpen.has(m.code);
  const toggle = '<button type="button" class="tmtoggle" data-tm-toggle="' + esc(m.code) + '" aria-expanded="' + (open ? 'true' : 'false') + '">팀 메모 <span class="count">' + list.length + '건</span>'
    + (list.length ? ' <span class="tmlast">최근 ' + esc(dotDate(list[0].memo_date)) + '</span>' : '') + ' <span class="caret" aria-hidden="true">▾</span></button>';
  if (!open) return '<section class="sec tmemo"><h4>' + toggle + '</h4></section>';
  const items = list.map((r) => {
    if (ed && ed.id === r.id) return tmForm(m.code, r);
    const edited = r.updated_at && r.created_at && r.updated_at.slice(0, 16) !== r.created_at.slice(0, 16);
    return '<div class="tmi"><div class="tmh"><span class="tmd">' + esc(dotDate(r.memo_date)) + '</span><b>' + esc(r.agenda) + '</b></div>'
      + (r.body ? '<div class="tmb">' + esc(r.body) + '</div>' : '')
      + '<div class="tmm">' + esc(whoName(r.created_by)) + ' 작성'
      + (edited ? ' · ' + esc(whoName(r.updated_by || r.created_by)) + ' 수정 ' + esc(dotDate(r.updated_at)) : '')
      + (tmCanEdit(r) ? ' <button type="button" class="tmlink" data-tm-edit="' + r.id + '">수정</button><button type="button" class="tmlink danger" data-tm-del="' + r.id + '">삭제</button>' : '')
      + '</div></div>';
  }).join('');
  return '<section class="sec tmemo"><h4>' + toggle
    + (ed && !ed.id ? '' : '<button type="button" class="btn small" data-tm-new="' + esc(m.code) + '">＋ 메모 추가</button>') + '</h4>'
    + (ed && !ed.id ? tmForm(m.code, null) : '')
    + (items || (ed && !ed.id ? '' : '<p class="empty">아직 팀 메모가 없습니다. 만남·통화·요청 사항을 날짜와 안건으로 남겨 두세요.</p>'))
    + '<p class="hint" style="margin:8px 0 0">팀 메모는 로그인한 팀원 모두가 봅니다. 고치기·지우기는 쓴 사람과 관리자만 할 수 있습니다. (☆ 옆 개인 메모는 지금처럼 나에게만 보입니다)</p></section>';
}
async function tmSave(id) {
  const code = tmEdit && tmEdit.code; if (!code || !me) return;
  const date = $('#tmDate').value, agenda = $('#tmAgenda').value.trim(), body = $('#tmBody').value.trim();
  const msg = (t) => { const el = $('#tmMsg'); if (el) el.textContent = t; };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { msg('날짜를 입력하세요.'); return; }
  if (!agenda) { msg('안건을 입력하세요.'); $('#tmAgenda').focus(); return; }
  msg('저장하는 중…');
  const now = new Date().toISOString();
  const r = id
    ? await sb.from('team_memos').update({ memo_date: date, agenda, body, updated_by: me.uid, updated_at: now }).eq('id', id)
    : await sb.from('team_memos').insert({ member_code: code, memo_date: date, agenda, body, created_by: me.uid, updated_by: me.uid });
  if (r.error) { msg('저장하지 못했습니다. (' + r.error.message + ')'); return; }
  tmEdit = null;
  await loadRemote();
  setStatus('팀 메모를 저장했습니다.'); render(true);
}
async function tmDelete(id) {
  const all = [].concat(...Object.values(teamMemos)), r0 = all.find((x) => x.id === id);
  if (!r0 || !window.confirm('이 팀 메모를 지울까요? (' + dotDate(r0.memo_date) + ' ' + r0.agenda + ')\n되돌릴 수 없습니다.')) return;
  const r = await sb.from('team_memos').delete().eq('id', id);
  if (r.error) { setStatus('지우지 못했습니다. (' + r.error.message + ')', true); return; }
  await loadRemote(); setStatus('팀 메모를 지웠습니다.'); render(true);
}
// 관리자: 팀 메모 전체 CSV (날짜·의원실·안건·내용·작성자)
async function exportTeamMemos() {
  if (!adminMode()) return;
  setStatus('최신 팀 메모를 불러오는 중…');
  try { await loadRemote(); } catch (e) { /* 이미 불러온 데이터로 내보낸다 */ }
  const byCode = {}; members.forEach((m) => { byCode[m.code] = m; });
  const stamp = (iso) => { if (!iso) return ''; const d = new Date(iso); if (isNaN(d)) return ''; return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const nameOf = (uid) => profiles[uid] || (me && uid === me.uid ? '나' : '팀원');
  const rows = [].concat(...Object.values(teamMemos)).map((r) => {
    const m = byCode[r.member_code];
    return [r.memo_date, m ? m.name + ' 의원실' : '(명단에 없는 의원실 ' + r.member_code + ')', m ? m.party || '' : '', m ? m.district || '' : '', m ? m.office || '' : '',
      r.agenda, r.body || '', nameOf(r.created_by), stamp(r.created_at), r.updated_at && r.updated_at.slice(0, 16) !== (r.created_at || '').slice(0, 16) ? nameOf(r.updated_by) + ' ' + stamp(r.updated_at) : ''];
  });
  rows.sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : a[1].localeCompare(b[1])));
  const head = ['날짜', '의원실', '정당', '선거구', '사무실', '안건', '내용', '작성자', '작성 일시', '마지막 수정'];
  const cell = (v) => { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n;\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const text = '﻿' + [head].concat(rows).map((r) => r.map(cell).join(',')).join('\r\n');
  const d = new Date(), st = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  a.download = 'assembly-network_team-memos_' + st + '.csv';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  setStatus('팀 메모 ' + rows.length + '건을 CSV로 내려받았습니다.');
}
/* ---------- 연락처 CSV 가져오기 (리멤버 내보내기 양식) ---------- */
function parseCsv(t) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x).trim()));
}
function decodeCsv(buf) {
  let txt;
  try { txt = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch (e) { try { txt = new TextDecoder('euc-kr').decode(buf); } catch (e2) { txt = new TextDecoder('utf-8').decode(buf); } }
  return txt.replace(/^﻿/, '');
}
function buildImport(text) {
  const table = parseCsv(text);
  if (table.length < 2) return { error: '읽을 수 있는 행이 없습니다. CSV 파일이 맞는지 확인해 주세요.' };
  const head = table[0].map((h) => h.trim());
  const col = (names) => head.findIndex((h) => names.some((n) => h.replace(/\s/g, '').toLowerCase() === n));
  const iName = col(['이름', '성명', 'name']);
  const iCo = col(['회사', '소속', '의원실', 'company']);
  const iAddr = col(['근무지주소번지', '근무처주소', '근무지주소', '주소', 'address']);
  const iTel = col(['휴대폰', '휴대전화', '핸드폰', '모바일', 'mobile', '전화번호']);
  if (iName < 0 || iTel < 0) return { error: '"이름"과 "휴대폰" 열을 찾지 못했습니다. 첫 줄(열 이름)이 이렇게 보입니다: ' + head.slice(0, 8).join(', ') };
  const byRoom = {};
  members.forEach((m) => { const r = String(m.office || '').match(/(\d+)\s*호/); if (r) (byRoom[r[1]] = byRoom[r[1]] || []).push(m); });
  const rows = [];
  table.slice(1).forEach((r) => {
    const name = (r[iName] || '').trim(); if (!name) return;
    const phone = fmtPhone(r[iTel]);
    const co = iCo >= 0 ? (r[iCo] || '') : '', addr = iAddr >= 0 ? (r[iAddr] || '') : '';
    const row = { name, co: co.trim(), phone, status: 'none', note: '', sel: false };
    rows.push(row);
    if (!phone) { row.note = '휴대폰 번호 없음'; return; }
    let cands = members.filter((m) => m.name.length >= 2 && co.indexOf(m.name) >= 0);
    if (!cands.length) {
      const hall = addr.match(/의원회관\s*(\d+)\s*호/) || addr.match(/(\d+)\s*호(?!.*\d+\s*호)/);
      if (hall && byRoom[hall[1]]) cands = byRoom[hall[1]];
    }
    const inRoom = cands.filter((m) => ROLES.some((k) => m.staff[k].indexOf(name) >= 0));
    if (inRoom.length === 1) { Object.assign(row, { status: 'ok', m: inRoom[0], key: 's:' + inRoom[0].id + ':' + name, sel: true }); }
    else if (inRoom.length > 1) { row.note = '같은 이름이 여러 의원실에 있음'; }
    else {
      const others = staffIdx.filter((e) => e.name === name);
      if (others.length === 1) Object.assign(row, { status: 'cand', m: others[0].m, key: others[0].key, note: '파일의 의원실에는 없고 다른 의원실에서 발견됨' });
      else if (others.length > 1) row.note = '명단에 같은 이름이 ' + others.length + '곳 (구분 불가)';
      else row.note = cands.length ? '그 의원실 명단에 없음 (퇴직·이동 가능)' : '국회 명단에 없음';
    }
    if (row.key) {
      const ex = phones[row.key];
      if (ex) { row.existing = ex.phone === phone ? 'same' : 'diff'; row.oldPhone = ex.phone; row.upd = false; }
      row.already = myMarks.has(row.key);
    }
  });
  return { rows, total: rows.length };
}
const impCount = (st) => st.rows.filter((r) => r.sel).length;
function importHtml() {
  if (!me) return '';
  if (!phonesOk) return '<form id="importForm"><label>연락처 파일(CSV) 가져오기</label><p class="hint" style="margin:0">전화번호 저장소가 아직 만들어지지 않았습니다. 관리자가 supabase/phones.sql 을 한 번 실행하면 사용할 수 있습니다.</p></form>';
  let h = '<div class="import"><div class="imptitle">연락처 파일(CSV)로 아는 사람·전화번호 가져오기</div>'
    + '<div class="impfile"><input type="file" id="csvFile" accept=".csv,text/csv" aria-label="연락처 CSV 파일"></div>'
    + '<p class="hint" style="margin:0">리멤버에서 내보낸 CSV를 고르세요. 파일은 이 브라우저 안에서만 읽습니다. 이름·의원실이 국회 명단과 맞으면 ★ 아는 사람으로 표시하고 휴대폰 번호를 전화번호 칸에 넣습니다. 번호는 팀원에게 공유됩니다. 이미 저장된 번호와 다르면 기본은 그대로 두고, 바꿀 사람만 "새 번호로 바꾸기"를 체크하면 됩니다.</p>';
  const st = importState;
  if (st && st.error) h += '<p class="authmsg">' + esc(st.error) + '</p>';
  if (st && st.rows) {
    const g = (k) => st.rows.map((r, i) => ({ r, i })).filter((x) => x.r.status === k);
    const ok = g('ok'), cand = g('cand'), none = g('none');
    const line = (x) => {
      const r = x.r, can = r.status !== 'none';
      const ex = r.existing === 'same' ? '<span class="imp-tag">이미 입력됨</span>' : '';
      const mk = r.already ? '<span class="imp-tag">이미 ★</span>' : '';
      // 이미 다른 번호가 있으면: 기존 번호와 새 번호를 나란히 보여 주고, 바꿀지는 사람마다 직접 고른다 (기본은 기존 번호 유지)
      const upd = r.existing === 'diff' && can && !canEditPhone(r.key) ? '<span class="imp-upd"><span class="imp-old">지금 저장된 번호 <b>' + esc(r.oldPhone) + '</b> · 등록한 팀원이나 관리자만 바꿀 수 있어요</span></span>'
        : r.existing === 'diff' && can ? '<span class="imp-upd"><span class="imp-old">지금 저장된 번호 <b>' + esc(r.oldPhone) + '</b></span>'
        + '<label class="imp-updchk"><input type="checkbox" data-upd="' + x.i + '"' + (r.upd ? ' checked' : '') + (r.sel ? '' : ' disabled') + '> 새 번호로 바꾸기</label></span>' : '';
      return '<div class="imp-row st-' + r.status + (can ? '' : ' off') + (upd ? ' has-upd' : '') + '"><label class="imp-main">'
        + (can ? '<input type="checkbox" data-imp="' + x.i + '"' + (r.sel ? ' checked' : '') + '>' : '<span class="imp-x">–</span>')
        + '<span class="imp-nm">' + esc(r.name) + '</span>'
        + '<span class="imp-to">' + (r.m ? esc(r.m.name) + ' 의원실' : esc(r.co || '-')) + '</span>'
        + '<span class="imp-ph">' + esc(r.phone || '-') + '</span>'
        + '<span class="imp-note">' + esc(r.note) + ex + mk + '</span></label>' + upd + '</div>';
    };
    const block = (title, cls, list) => list.length ? '<div class="imp-grp ' + cls + '"><h5>' + title + ' <span class="count">' + list.length + '건</span></h5>' + list.map(line).join('') + '</div>' : '';
    const nDiff = st.rows.filter((r) => r.existing === 'diff' && r.status !== 'none').length;
    h += '<div class="imp-sum">파일 ' + st.total + '건 · 자동 매칭 ' + ok.length + ' · 확인 필요 ' + cand.length + ' · 명단에 없음 ' + none.length
      + (nDiff ? ' · <b>번호가 다른 사람 ' + nDiff + '명</b> (바꿀 사람만 "새 번호로 바꾸기"를 체크)' : '') + '</div>'
      + '<div class="imp-list">' + block('자동 매칭 (체크됨)', 'g-ok', ok) + block('확인이 필요한 후보 (직접 체크)', 'g-cand', cand) + block('가져오지 않음', 'g-none', none) + '</div>'
      + '<div class="imp-act"><label class="chk"><input type="checkbox" id="impMark"' + (st.mark ? ' checked' : '') + '> ★ 아는 사람으로도 표시</label>'
      + '<button type="button" class="btn primary" id="impGo"' + (impCount(st) ? '' : ' disabled') + '>가져오기 (' + impCount(st) + '건)</button>'
      + '<button type="button" class="btn" id="impCancel">취소</button></div>';
  }
  return h + '</div>';
}
async function runImport() {
  const st = importState; if (!st || !st.rows) return;
  const picks = st.rows.filter((r) => r.sel && r.key);
  if (!picks.length) return;
  const newMarks = st.mark ? [...new Set(picks.map((r) => r.key))].filter((k) => !myMarks.has(k)) : [];
  const at = new Date().toISOString();
  const newPhones = [], updPhones = [], regRows = []; const seen = {};
  picks.forEach((r) => {
    if (!r.phone || seen[r.key]) return; seen[r.key] = 1;
    const row = { key: r.key, phone: r.phone, updated_by: me.uid, updated_at: at };
    if (!phones[r.key]) newPhones.push(row);
    else if (phones[r.key].phone !== r.phone && r.upd && canEditPhone(r.key)) updPhones.push(row);
    regRows.push({ key: r.key, user_id: me.uid, phone: r.phone, at });   // 같은 번호든 다른 번호든 '내가 등록한 번호'로 기록
  });
  importState = { busy: true }; authMsg = '가져오는 중입니다…'; renderAuth();
  let regFail = false;
  try {
    if (newMarks.length) { const r = await sb.from('marks').insert(newMarks.map((k) => ({ user_id: me.uid, key: k }))); if (r.error && r.error.code !== '23505') throw r.error; }
    if (newPhones.length) { const r = await sb.from('phones').upsert(newPhones, { onConflict: 'key', ignoreDuplicates: true }); if (r.error) throw r.error; }
    if (updPhones.length) { const r = await sb.from('phones').upsert(updPhones, { onConflict: 'key' }); if (r.error) throw r.error; }
    if (regRows.length) { const r = await sb.from('phone_regs').upsert(regRows, { onConflict: 'key,user_id' }); if (r.error) { if (regsMissing(r.error)) regFail = true; else throw r.error; } }
  } catch (e) { importState = null; authMsg = '가져오지 못했습니다. (' + (e && e.message) + ')'; renderAuth(); return; }
  newMarks.forEach((k) => myMarks.add(k));
  newPhones.concat(updPhones).forEach((p) => { phones[p.key] = { phone: p.phone, by: me.uid, at }; });
  if (!regFail) regRows.forEach((g) => { regs[g.key] = (regs[g.key] || []).filter((x) => x.uid !== me.uid).concat([{ uid: me.uid, phone: g.phone, at }]); });
  cacheWrite(); rebuildKmap();
  importState = null; authMsg = '★ 표시 ' + newMarks.length + '명, 새 전화번호 ' + newPhones.length + '건' + (updPhones.length ? ', 바꾼 번호 ' + updPhones.length + '건' : '') + '을 가져왔습니다.';
  renderAuth(); render(true);
}
const sig = () => JSON.stringify([[...myMarks].sort(), othersMarks.map((r) => r.user_id + '|' + r.key).sort(), profiles, Object.keys(phones).map((k) => k + '|' + phones[k].phone).sort(), Object.keys(regs).map((k) => k + '|' + regs[k].map((r) => r.uid + r.phone).sort().join(',')).sort(),
  Object.keys(teamMemos).map((k) => k + '|' + teamMemos[k].map((r) => r.id + '@' + r.updated_at).sort().join(',')).sort(),
  meetings.map((e) => e.id + '@' + e.meet_date + (e.meet_time || '') + JSON.stringify(e.offices)).sort()]);

async function loadRemote() {
  const [pr, mk, mm, ph, rg, ad, tm, mt] = await Promise.all([
    sb.from('profiles').select('user_id,name'),
    sb.from('marks').select('user_id,key,created_at'),
    sb.from('memos').select('key,memo').eq('user_id', me.uid),
    sb.from('phones').select('key,phone,updated_by,updated_at'),
    sb.from('phone_regs').select('key,user_id,phone,at'),
    sb.from('admins').select('user_id'),
    sb.from('team_memos').select('id,member_code,memo_date,agenda,body,created_by,created_at,updated_by,updated_at'),
    sb.from('meetings').select('id,user_id,meet_date,meet_time,title,offices'),
  ]);
  const err = pr.error || mk.error || mm.error;
  if (err) { setStatus('팀 데이터를 불러오지 못했습니다: ' + err.message, true); return false; }
  profiles = {}; pr.data.forEach((p) => { profiles[p.user_id] = p.name; });
  // 전화번호 표가 아직 없으면(SQL 미실행) 번호 기능만 끄고 나머지는 그대로 동작한다
  phonesOk = !ph.error; phones = {};
  if (!ph.error) ph.data.forEach((r) => { phones[r.key] = { phone: r.phone, by: r.updated_by, at: r.updated_at }; });
  admins = new Set(ad && !ad.error ? ad.data.map((r) => r.user_id) : []);
  // 팀 메모 표가 아직 없으면(SQL 미실행) 팀 메모 기능만 숨긴다
  // 일정표 표가 아직 없으면 만난 기록만 숨긴다
  mtOk = !!mt && !mt.error; meetings = mtOk ? mt.data || [] : [];
  tmOk = !!tm && !tm.error; teamMemos = {};
  if (tmOk) tm.data.forEach((r) => { (teamMemos[r.member_code] = teamMemos[r.member_code] || []).push(r); });
  markAt = {}; mk.data.forEach((r) => { if (r.created_at) markAt[r.user_id + '|' + r.key] = r.created_at; });
  if (isAdmin()) adminOn = lsGet('af-admin-on-' + me.uid) === '1'; else adminOn = false;
  regs = {}; if (!rg.error) rg.data.forEach((r) => { (regs[r.key] = regs[r.key] || []).push({ uid: r.user_id, phone: r.phone, at: r.at }); });
  let movedPh = 0; if (phonesOk) { try { movedPh = await movePhones(); } catch (e) { /* 다음 갱신 때 다시 */ } }
  const mine = new Set(); const others = [];
  mk.data.forEach((r) => { if (r.user_id === me.uid) mine.add(r.key); else others.push(r); });
  const memos = {}; mm.data.forEach((r) => { memos[r.key] = r.memo; });

  // 처음 로그인할 때 한 번만, 이 브라우저에 있던 표시를 내 계정으로 옮긴다
  const flag = 'af-migrated-' + me.uid;
  if (!lsGet(flag)) {
    const anon = cacheRead('local');
    let allOk = true;
    const addKeys = anon.marks.filter((k) => !mine.has(k));
    if (addKeys.length) {
      const r = await sb.from('marks').insert(addKeys.map((k) => ({ user_id: me.uid, key: k })));
      if (r.error) allOk = false; else addKeys.forEach((k) => mine.add(k));
    }
    const memoKeys = Object.keys(anon.memos).filter((k) => anon.memos[k] && !(k in memos) && mine.has(k));
    if (memoKeys.length) {
      const r = await sb.from('memos').upsert(memoKeys.map((k) => ({ user_id: me.uid, key: k, memo: anon.memos[k] })));
      if (r.error) allOk = false; else memoKeys.forEach((k) => { memos[k] = anon.memos[k]; });
    }
    if (allOk) {
      lsSet(flag, '1');
      // 옮겨 간 임시 표시는 지운다. 같은 브라우저로 다른 팀원이 로그인해도 이어받지 않도록.
      lsSet('af-marks-v2-local', JSON.stringify({ marks: [], memos: {} }));
    }
  }
  const ops = planMoves(mine);
  if (ops.length) {
    try { await persistMoves(ops, memos); applyMoves(ops, mine, memos); movedPh = -movedPh; setStatus('이동한 보좌진 ' + ops.length + '명의 표시' + (movedPh ? '·전화번호' : '') + '를 새 의원실로 옮겼습니다.'); }
    catch (e) { /* 저장 실패 시 옮기지 않고 다음 갱신 때 다시 시도 */ }
  }
  if (movedPh > 0) setStatus('이동한 보좌진의 전화번호 ' + movedPh + '건을 새 의원실로 옮겼습니다.');
  myMarks = mine; myMemos = memos; othersMarks = others;
  rebuildKmap(); cacheWrite();
  return true;
}
async function pollTeam() {
  if (!sb || !me || pending > 0 || document.visibilityState !== 'visible') return;
  const before = sig();
  if (!(await loadRemote())) return;
  if (sig() !== before) {
    const a = document.activeElement;
    if (!(a && a.classList && a.classList.contains('memo')) && !tmEdit) render(true);   // 메모를 쓰는 중에는 화면을 다시 그리지 않는다
    updateMeta();
  }
}

/* ---------- 로그인 ---------- */
async function initAuth() {
  const { data } = await sb.auth.getSession();
  await onSession(data && data.session);
  sb.auth.onAuthStateChange((_ev, session) => { setTimeout(() => onSession(session), 0); });
}
async function onSession(session) {
  const uid = session && session.user ? session.user.id : null;
  if (inited && uid === (me ? me.uid : null)) return;
  inited = true;
  if (!uid) {
    const wasIn = !!me;
    me = null; meetings = []; mtOk = false; othersMarks = []; profiles = {}; phones = {}; regs = {}; teamMemos = {}; tmOk = false; tmEdit = null; tmOpen = new Set(); admins = new Set(); adminOn = false; editPhoneKey = ''; importState = null;
    if (wasIn) useLocalCache();
    await loadRoster();   // 로그아웃: 명단을 화면에서 지운다
    rebuildKmap();
    if (mode === 'team') mode = 'personal';
  } else {
    me = { uid, email: (session.user && session.user.email) || '' };
    await loadRoster();
    { const ops = planMoves(myMarks); if (ops.length) { applyMoves(ops, myMarks, myMemos); cacheWrite(); }
    }
    await loadRemote();
    if (!profiles[uid]) { authOpen = true; authMsg = '팀원에게 보일 이름을 정해 주세요.'; }
    else { authOpen = false; authMsg = ''; }
  }
  applyModeUi(); renderAuth(); updateMeta(); render(true);
}
function renderAuth() {
  const btn = $('#authBtn'), panel = $('#authpanel');
  $('#calBtn').hidden = !(sb && me);   // 일정표는 로그인한 팀원만
  if (!sb) { btn.hidden = true; panel.hidden = true; $('#mTeam').title = '팀 기능이 아직 설정되지 않았습니다 (docs/config.js)'; return; }
  btn.hidden = false;
  btn.innerHTML = me ? (esc(profiles[me.uid] || me.email || '내 계정') + (adminMode() ? '<span class="admtag"> · 관리자</span>' : '') + ' ▾') : '로그인';   // 휴대폰에서는 '· 관리자'를 숨겨 이름이 잘리지 않게
  panel.hidden = !authOpen;
  if (!authOpen) return;
  const msg = authMsg ? '<p class="authmsg" id="authmsg">' + esc(authMsg) + '</p>' : '';
  if (!me) {
    panel.innerHTML = '<form id="loginForm"><label for="email">팀 계정으로 로그인</label>'
      + '<input id="email" type="email" required placeholder="이메일 주소" autocomplete="username" value="' + esc(lastEmail) + '">'
      + '<input id="password" type="password" required placeholder="비밀번호" autocomplete="current-password">'
      + '<button class="btn primary" type="submit">로그인</button></form>'
      + '<p class="hint" style="margin:0">팀 관리자에게 받은 이메일과 비밀번호를 입력하세요. 등록된 계정만 사용할 수 있습니다.</p>'
      + '<p style="margin:0"><button class="btn" type="button" id="sendLink">비밀번호를 잊었다면: 메일 링크로 로그인 (예비)</button></p>' + msg;
  } else {
    panel.innerHTML = '<form id="nameForm"><label for="nameIn">팀원에게 보일 이름</label>'
      + '<input id="nameIn" type="text" maxlength="20" required value="' + esc(profiles[me.uid] || '') + '" placeholder="예: 홍길동">'
      + '<button class="btn primary" type="submit">저장</button>'
      + '<button class="btn" type="button" id="logout">로그아웃</button></form>'
      + '<form id="pwForm"><label for="newPw">비밀번호 바꾸기</label>'
      + '<input id="newPw" type="password" minlength="8" required autocomplete="new-password" placeholder="새 비밀번호 (8자 이상)">'
      + '<button class="btn" type="submit">변경</button></form>' + adminHtml() + importHtml() + msg;
  }
}
async function signInPassword(email, password) {
  lastEmail = email;
  authMsg = '로그인하는 중입니다…'; renderAuth();
  let res;
  try { res = await sb.auth.signInWithPassword({ email, password }); }
  catch (e) { res = { error: { message: (e && e.message) || 'Failed to fetch' } }; }
  const error = res.error;
  if (error) {
    const net = error.name === 'AuthRetryableFetchError' || /fetch|network|load failed/i.test(error.message || '');
    authMsg = net ? 'Supabase에 연결하지 못했습니다. 이메일·비밀번호 문제가 아니라 접속 문제입니다. docs/config.js의 SUPABASE_URL이 https://프로젝트이름.supabase.co 형태인지, Supabase 프로젝트가 일시 중지되지 않았는지 확인하세요. (' + error.message + ')'
      : /invalid login|invalid credentials/i.test(error.message || '') ? '이메일 또는 비밀번호가 맞지 않습니다. 팀 관리자에게 등록된 이메일과 비밀번호를 확인하세요.'
      : '로그인하지 못했습니다. (' + error.message + ')';
    renderAuth(); return;
  }
  authMsg = ''; await onSession(res.data && res.data.session);
}
async function changePassword(pw) {
  const { error } = await sb.auth.updateUser({ password: pw });
  authMsg = error ? '비밀번호를 바꾸지 못했습니다. (' + error.message + ')' : '비밀번호를 바꿨습니다. 다음 로그인부터 새 비밀번호를 사용하세요.';
  renderAuth();
}
async function signIn(email) {
  lastEmail = email;
  authMsg = '링크를 보내는 중입니다…'; renderAuth();
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname } });
  const net = error && (error.name === 'AuthRetryableFetchError' || /fetch|network|load failed/i.test(error.message || ''));
  const notReg = error && /signups? not allowed|user not found/i.test(error.message || '');
  authMsg = net ? 'Supabase에 연결하지 못했습니다. 이메일 문제가 아니라 접속 문제입니다. docs/config.js의 SUPABASE_URL이 https://프로젝트이름.supabase.co 형태인지, Supabase 프로젝트가 일시 중지되지 않았는지 확인하세요. (' + error.message + ')'
    : notReg ? '로그인 링크를 보내지 못했습니다. 등록되지 않은 이메일입니다. 팀 관리자에게 Supabase의 Users에 추가해 달라고 요청하세요.'
    : error ? '로그인 링크를 보내지 못했습니다. (' + error.message + ')'
    : '메일을 보냈습니다. 메일의 링크를 누르면 이 화면으로 돌아와 로그인됩니다. (로그인 후 이 메시지는 사라집니다)';
  renderAuth();
}
async function saveName(name) {
  const r = await sb.from('profiles').upsert({ user_id: me.uid, name, updated_at: new Date().toISOString() });
  if (r.error) { authMsg = '이름을 저장하지 못했습니다: ' + r.error.message; renderAuth(); return; }
  profiles[me.uid] = name; authOpen = false; authMsg = '';
  renderAuth(); render(true);
}

/* ---------- 모드 ---------- */
function applyModeUi() {
  $('#mPersonal').setAttribute('aria-pressed', mode === 'personal' ? 'true' : 'false');
  $('#mTeam').setAttribute('aria-pressed', mode === 'team' ? 'true' : 'false');
  $('#onlyKnownLbl').textContent = mode === 'team' ? '팀이 아는 사람만' : '내가 아는 사람만';
  $('#netnote').textContent = !sb ? '아는 사람 표시와 메모는 이 브라우저에만 저장됩니다.'
    : me ? '표시는 팀원에게 보이고, 메모는 나에게만 보입니다.'
    : '로그인하면 팀원과 표시를 합쳐 볼 수 있습니다. 지금은 이 브라우저에만 저장됩니다.';
}
function setMode(m) {
  if (m === 'team' && !me) {
    authOpen = true; authMsg = sb ? '팀 모드는 로그인이 필요합니다.' : ''; renderAuth();
    if (!sb) setStatus('팀 기능이 아직 설정되지 않았습니다. 설치 안내의 Supabase 설정을 먼저 해 주세요.', true);
    return;
  }
  mode = m; lsSet(LS_MODE, m); applyModeUi(); updateMeta(); render(true);
}

/* ---------- 데이터 ---------- */
function setMembers(list) {
  members = list.map((m, i) => {
    m.staff = m.staff || {}; ROLES.forEach((r) => { m.staff[r] = m.staff[r] || []; });
    // 보좌진 정보 비공개 의원실: 국회 명단은 비어 있지만, 마지막으로 공개된 명단을 '비공개 전 명단'으로 보여 준다
    m.hiddenSince = '';
    if (m.hidden && m.hidden.staff && ROLES.every((r) => !m.staff[r].length)) {
      m.hiddenSince = m.hidden.since || '';
      ROLES.forEach((r) => { m.staff[r] = (m.hidden.staff[r] || []).slice(); });
    }
    m.committees = m.committees || [];
    m.id = idOf(m.code) || ('x' + i);
    return m;
  });
  memberById = {}; members.forEach((m) => { memberById[m.id] = m; });
  staffIdx = [];
  members.forEach((m) => ROLES.forEach((r) => m.staff[r].forEach((n) => staffIdx.push({ name: n, role: r, m, key: 's:' + m.id + ':' + n, hidden: !!m.hiddenSince }))));
  const parties = {}; members.forEach((m) => { if (m.party) parties[m.party] = 1; });
  const sel = $('#party'), cur = party;
  sel.innerHTML = '<option value="">전체 정당</option>' + Object.keys(parties).sort((a, b) => a.localeCompare(b, 'ko')).map((p) => '<option>' + esc(p) + '</option>').join('');
  sel.value = parties[cur] ? cur : ''; party = sel.value;
  const cms = {}; members.forEach((m) => m.committees.forEach((c) => { if (c) cms[c] = 1; }));
  const csel = $('#committee'), ccur = committee;
  csel.innerHTML = '<option value="">전체 위원회</option>' + Object.keys(cms).sort((a, b) => a.localeCompare(b, 'ko')).map((c) => '<option>' + esc(c) + '</option>').join('');
  csel.value = cms[ccur] ? ccur : ''; committee = csel.value;
  validKeys = {}; members.forEach((m) => { validKeys['m:' + m.id] = 1; }); staffIdx.forEach((e) => { validKeys[e.key] = 1; });
  updateMeta();
}
// 공개 자료: 갱신 시각·선거구역표·국회 홈페이지 주소 (보좌진 정보 없음)
async function loadData() {
  try {
    const bust = '?v=' + Date.now();
    const get = (u) => fetch(u + bust, { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error(u + ' (' + r.status + ')'); return r.json(); });
    const t = await get('data/meta.json');
    // 선거구역표(선거구별 행정동·읍면): 선거구 획정이 바뀔 때만 다시 만드는 고정 자료
    try { const da = await get('data/districts.json'); districtAreas = (da && da.districts) || {}; } catch (err) { districtAreas = {}; }
    try { const al = await get('data/assembly_links.json'); assemblyLinks = (al && al.links) || {}; } catch (err) { assemblyLinks = {}; }
    meta = t || {};
  } catch (e) {
    setStatus('데이터를 불러오지 못했습니다: ' + e.message, true);
  }
}
// 팀 전용 자료: 의원·보좌진 명단, 변동 내역, 퇴직 보관 — Supabase(roster_files)에서 로그인한 팀원만 받는다
let rosterOk = false;
async function loadRoster() {
  if (!sb || !me) { rosterOk = false; changes = []; departed = []; setMembers([]); return false; }
  const r = await sb.from('roster_files').select('name,data');
  if (r.error || !r.data) { rosterOk = false; setStatus('명단을 불러오지 못했습니다: ' + ((r.error && r.error.message) || '알 수 없는 오류'), true); return false; }
  const got = {}; r.data.forEach((x) => { got[x.name] = x.data; });
  changes = (got.changes && got.changes.entries) || [];
  departed = (got.departed && got.departed.entries) || [];
  setMembers(Array.isArray(got.members) ? got.members : []);
  rosterOk = members.length > 0;
  if (!rosterOk) setStatus('명단이 아직 준비되지 않았습니다. 잠시 후 다시 열어 주세요.', true);
  return rosterOk;
}
const fmtTime = (iso) => (iso ? String(iso).replace('T', ' ').slice(0, 16) : '');
function unseenCount() {
  const seen = lsGet(LS_SEEN) || '';
  return changes.filter((e) => e.date > seen).reduce((n, e) => n + e.events.length, 0);
}
function updateMeta() {
  let base;
  if (!members.length) base = '명단 데이터가 아직 없습니다';
  else {
    const uniq = {}; staffIdx.forEach((e) => { uniq[e.name] = 1; });
    base = '<span class="nw">의원 ' + members.length + '명</span> · <span class="nw">보좌진 ' + staffIdx.length + '건 (이름 기준 ' + Object.keys(uniq).length + '명)</span>';
  }
  let n = 0;
  if (mode === 'team') Object.keys(kmap).forEach((k) => { if (validKeys[k] && kmap[k].length) n++; });
  else myMarks.forEach((k) => { if (validKeys[k]) n++; });
  // 줄이 바뀔 때 '내가 아는 사람 50명'처럼 한 덩어리가 중간에서 끊기지 않게 묶는다 (값은 모두 숫자·고정 문구)
  if (!me) { $('#meta').innerHTML = ''; }
  else $('#meta').innerHTML = base + (n ? ' · <span class="nw">' + (mode === 'team' ? '팀이' : '내가') + ' 아는 사람 ' + n + '명</span>' : '');
  $('#updated').innerHTML = meta.updatedAt ? '<span class="nw">마지막 갱신 ' + esc(fmtTime(meta.updatedAt)) + '</span> <span class="nw">(매일 새벽 2시~3시 자동 갱신)</span>' : '';
  const u = unseenCount(), b = $('#chgBadge');
  b.hidden = !u; b.textContent = u;
}
function setStatus(t, err) { const s = $('#status'); s.textContent = t || ''; s.className = 'status' + (err ? ' err' : ''); }

/* ---------- 화면 ---------- */
function hl(text, q) {
  const t = String(text), s = (q || '').trim(); if (!s) return esc(t);
  const i = t.toLowerCase().indexOf(s.toLowerCase()); if (i < 0) return esc(t);
  return esc(t.slice(0, i)) + '<mark>' + esc(t.slice(i, i + s.length)) + '</mark>' + esc(t.slice(i + s.length));
}
const knownBadge = (key) => (!isKnown(key) ? '' : mode === 'team'
  ? '<span class="chip known">★ 팀 ' + (kmap[key] || []).length + '명</span>'
  : '<span class="chip known">★ ' + (key.indexOf('m:') === 0 ? '아는 의원' : '아는 사람') + '</span>');
const knownStaffCount = (m) => { let n = 0; ROLES.forEach((r) => m.staff[r].forEach((nm) => { if (isKnown('s:' + m.id + ':' + nm)) n++; })); return n; };
const knowersLine = (key) => (mode === 'team' && isKnown(key) ? '<div class="sub">' + (key.indexOf('m:') === 0 ? '이 의원을 아는 팀원: ' : '아는 사람: ') + esc(knowerNames(key).join(', ')) + '</div>' : '');
const memoLine = (key) => (myMarks.has(key) && myMemos[key] ? '<div class="sub memo-line">' + esc(myMemos[key]) + '</div>' : '');

// 목록에서 바로 아는 사람 표시(☆/★)를 누르는 버튼. 내 표시 기준이며 팀 모드에서도 내 표시만 바뀐다.
const rowStar = (key) => {
  const my = myMarks.has(key), what = key.indexOf('m:') === 0 ? '아는 의원' : '아는 사람';
  return '<button type="button" class="rowstar' + (my ? ' on' : '') + '" data-known="' + esc(key) + '" aria-pressed="' + (my ? 'true' : 'false') + '" aria-label="' + what + ' 표시" title="' + what + ' 표시">' + (my ? '★' : '☆') + '</button>';
};
// 위원장·간사 뱃지 (국회 API의 '직책' 값이 위원장/간사일 때만 표시)
const ICON_CHAIR = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M2 5.2l3.1 2.6L8 3.2l2.9 4.6L14 5.2l-1.2 7H3.2L2 5.2zM3.6 13.4h8.8v1.2H3.6z"/></svg>';
const ICON_SEC = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M4 1.8h8a1 1 0 0 1 1 1V14.5L8 11.3 3 14.5V2.8a1 1 0 0 1 1-1z"/></svg>';
const dutyBadge = (m) => m.role === '위원장' ? '<span class="rbadge chair" title="위원장">' + ICON_CHAIR + '위원장</span>'
  : m.role === '간사' ? '<span class="rbadge secy" title="간사">' + ICON_SEC + '간사</span>' : '';
function memberRow(m, q, tq) {
  const key = 'm:' + m.id, ks = knownStaffCount(m);
  const badges = knownBadge(key) + (ks ? '<span class="chip known">아는 보좌진 ' + ks + '명</span>' : '');
  return '<div class="rowwrap">' + rowStar(key) + '<a class="row" href="#m-' + esc(m.id) + '">' + (TM_BADGE_POS === 'right' ? tmBadge(m).replace('class="tmcount"', 'class="tmcount tmright"') : '') + '<div class="nm">' + hl(m.name, q) + dutyBadge(m) + (TM_BADGE_POS === 'name' ? tmBadge(m) : '') + '</div><div class="sub">'
    + pty(m.party) + (m.district ? ' ' + hl(m.district, q) : '') + (roomOf(m.office) ? (m.district ? ' · ' : ' ') + (roomHit(m, tq) ? hl(roomOf(m.office), roomHit(m, tq)) : /\d/.test(q) ? hl(roomOf(m.office), q.replace(/[^\d호]/g, '')) : esc(roomOf(m.office))) : '') + '</div>' + (tq ? termsTag(m, tq) : '') + (q && !matchMember(m, q) ? ((h) => h ? areaTag(h, q) : '')(areaHits(m, q)) : '')
    + (q && !matchMember(m, q) && !areaHits(m, q) ? ((h) => h ? tmTag(h, q) : '')(tmHits(m, q)) : '')
    + ((badges || (TM_BADGE_POS === 'badges' && tmCount(m))) ? '<div class="badges">' + badges + (TM_BADGE_POS === 'badges' ? tmBadge(m).replace('class="tmcount"', 'class="chip tmchip"').replace('📝 ', '📝 팀 메모 ') : '') + '</div>' : '') + knowersLine(key) + memoLine(key) + '</a></div>';
}
function staffRow(e, q) {
  return '<div class="rowwrap">' + rowStar(e.key) + '<a class="row" href="#m-' + esc(e.m.id) + '"><div class="staffrow"><span class="nm">' + hl(e.name, q) + '</span><span class="chip role ' + (ROLE_CLS[e.role] || '') + '">' + esc(rl(e.role)) + '</span>'
    + knownBadge(e.key) + '</div><div class="sub">' + esc(e.m.name) + ' 의원실' + (e.hidden ? ' <span class="hidtag">🔒 비공개 전 명단</span>' : '') + (e.m.party ? ' · ' + pty(e.m.party) : '') + (phoneOf(e.key) ? ' · <span class="telplain">' + esc(phoneOf(e.key)) + '</span>' : '') + '</div>'
    + knowersLine(e.key) + memoLine(e.key) + '</a></div>';
}
const byParty = (m) => (!party || m.party === party) && (!committee || m.committees.indexOf(committee) >= 0);
// '의원회관 341호' → '341호' (호수를 못 찾으면 사무실 정보를 그대로)
const roomOf = (office) => { const m = String(office || '').match(/\d+\s*호/); return m ? m[0].replace(/\s+/g, '') : String(office || '').trim(); };
const squash = (s) => String(s || '').toLowerCase().replace(/\s+/g, '');
// 의원 이름 또는 선거구에 검색어가 들어 있으면 일치 (선거구는 띄어쓰기 무시: '강남갑'으로도 '서울 강남구갑'을 찾음)
// 의원 검색: 이름 · 선거구 · 사무실 호실('901', '901호', '의원회관 901')
const matchMember = (m, q) => m.name.toLowerCase().indexOf(q.toLowerCase()) >= 0 || squash(m.district).indexOf(squash(q)) >= 0
  || (/\d|회관|본관/.test(q) && squash(m.office).indexOf(squash(q)) >= 0);
// 선수·대수 검색: '초선', '재선', '3선' / 대수는 앞부분만 쳐도 된다: '2' → 20대·21대·22대, '21' → 21대, '21대'·'제21대' → 21대
// 나머지 낱말은 이름·선거구·선거구역(행정동·읍면·시군구)에서 찾는다: '초선 성동구', '21 왕십리'
function parseQuery(q) {
  const pq = { terms: [], unitPre: [], unitExact: [], nums: [], text: '', has: false };
  const rest = [];
  String(q || '').trim().split(/[\s,·]+/).filter(Boolean).forEach((t) => {
    let x;
    if ((x = t.match(/^제?(\d{1,2})대$/))) pq.unitExact.push(String(+x[1]));
    else if ((x = t.match(/^제(\d{1,2})$/))) pq.unitPre.push(x[1]);
    // 숫자만 친 경우: 호실 번호 앞부분('9' → 9xx호, '90' → 90x호), 두 자리까지는 대수 앞부분('2' → 2x대)도 함께 찾는다
    else if (/^\d+$/.test(t)) pq.nums.push(t);
    else if (/^(초선|재선|\d{1,2}선)$/.test(t)) pq.terms.push(t);
    else rest.push(t);
  });
  pq.text = rest.join(' ');
  pq.has = !!(pq.terms.length || pq.unitPre.length || pq.unitExact.length || pq.nums.length);
  return pq;
}
const unitsOf = (m) => String(m.units || '').split(',').map((x) => x.trim().replace(/^제/, '').replace(/대$/, '')).filter(Boolean);
const roomNo = (m) => (String(m.office || '').match(/(\d+)\s*호/) || [])[1] || '';
const numUnit = (n, u) => n.length <= 2 && u.indexOf(n) === 0;
const unitHit = (u, pq) => pq.unitExact.indexOf(u) >= 0 || pq.unitPre.some((p) => u.indexOf(p) === 0) || pq.nums.some((n) => numUnit(n, u));
const matchTerm = (m, pq) => pq.terms.every((t) => m.terms === t)
  && pq.unitExact.every((u) => unitsOf(m).indexOf(u) >= 0)
  && pq.unitPre.every((p) => unitsOf(m).some((u) => u.indexOf(p) === 0))
  && pq.nums.every((n) => roomNo(m).indexOf(n) === 0 || unitsOf(m).some((u) => numUnit(n, u)));
// 숫자 검색에서 호실이 맞은 경우 강조할 숫자
const roomHit = (m, pq) => (pq && pq.nums.find((n) => roomNo(m).indexOf(n) === 0)) || '';
// 선수 검색 결과 줄에 보이는 선수·대수 (찾은 부분은 강조)
function termsTag(m, pq) {
  if (!m.terms && !unitsOf(m).length) return '';
  // 숫자만 쳤고 대수는 안 맞은 경우(호실로만 찾은 경우)는 선수 줄을 생략
  if (!pq.terms.length && !pq.unitExact.length && !pq.unitPre.length && !unitsOf(m).some((u) => unitHit(u, pq))) return '';
  const t = m.terms ? (pq.terms.indexOf(m.terms) >= 0 ? '<mark>' + esc(m.terms) + '</mark>' : esc(m.terms)) : '';
  const us = unitsOf(m).map((u) => unitHit(u, pq) ? '<mark>' + esc(u) + '대</mark>' : esc(u) + '대');
  return '<div class="sub tline">' + t + (us.length ? ' <span class="units">(' + us.map((u) => '<span class="nw">' + u + '</span>').join(', ') + ')</span>' : '') + '</div>';
}
// 선거구역 검색: 행정동·읍면 이름이나 시·군·구 이름 일부 (띄어쓰기 무시, 두 글자부터)
function areaHits(m, text) {
  const qq = squash(text);
  if (qq.length < 2) return null;
  const area = districtArea(m);
  if (!area || squash(area).indexOf(qq) < 0) return null;
  const hits = [];
  areaGroups(area).forEach((g) => {
    if (g.area && squash(g.area).indexOf(qq) >= 0) hits.push({ label: g.area, all: g.all, n: g.items.length });
    else g.items.forEach((x) => { if (squash(x).indexOf(qq) >= 0) hits.push({ label: x }); });
  });
  if (!hits.length) hits.push({ label: '' });   // 여러 낱말에 걸쳐 일치한 경우
  return hits;
}
function areaTag(hits, text) {
  const shown = hits.filter((h) => h.label).slice(0, 4).map((h) => '<span class="nw">' + hl(h.label, text)
    + (h.all ? ' 전체' : h.n ? ' <span class="units">(' + h.n + '곳)</span>' : '') + '</span>');
  const more = hits.filter((h) => h.label).length - shown.length;
  return '<div class="sub tline"><span class="units">선거구역</span> ' + (shown.length ? shown.join(', ') : '일치') + (more > 0 ? ' <span class="units">외 ' + more + '곳</span>' : '') + '</div>';
}

/* ---------- 보좌진 경력 (쌓인 기록으로 이름별 근무 이력) ----------
   기록: 변동 기록(무기한) + 퇴직자 보관(무기한) + 지금 명단. 이름이 같은 다른 사람일 수 있다. */
let carFor = null, carIdx = null, carStart = '';
function careerIndex() {
  if (carFor === changes && carIdx) return carIdx;
  carFor = changes; carIdx = new Map();
  const dates = changes.map((d) => d.date).concat(departed.map((d) => d.date)).filter(Boolean).sort();
  carStart = dates[0] || '';
  const get = (p) => { if (!carIdx.has(p)) carIdx.set(p, []); return carIdx.get(p); };
  const open = (p, code, name, role, date) => { const st = { code, name, role, start: date, end: null, notes: [] }; get(p).push(st); return st; };
  const find = (p, code) => { const l = get(p); for (let i = l.length - 1; i >= 0; i--) if (l[i].code === code && !l[i].end) return l[i]; return null; };
  const close = (p, code, name, role, date) => { const st = find(p, code) || open(p, code, name, role, null); st.end = date; st.role = st.role || role; };
  // 하루 안에서는 빠짐 → 들어옴 순서로 처리
  const days = changes.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const rmSeen = {};
  days.forEach((d) => {
    d.events.forEach((e) => {
      if (e.type === 'staff_removed') { close(e.person, e.code, e.name, e.role, d.date); rmSeen[e.person + '|' + e.code + '|' + d.date] = 1; }
      else if (e.type === 'staff_moved') close(e.person, e.from.code, e.from.name, e.from.role, d.date);
    });
    d.events.forEach((e) => {
      if (e.type === 'staff_added') open(e.person, e.code, e.name, e.role, d.date);
      else if (e.type === 'staff_moved') open(e.person, e.to.code, e.to.name, e.to.role, d.date).notes.push(d.date + ' ' + e.from.name + ' 의원실에서 옮겨 옴');
      else if (e.type === 'staff_role_changed') { const st = find(e.person, e.code) || open(e.person, e.code, e.name, e.from_role, null); st.notes.push(d.date + ' ' + rl(e.from_role) + ' → ' + rl(e.to_role)); st.role = e.to_role; }
    });
  });
  // 변동 기록에 없는 퇴직 기록 (예전에 1년 보관하던 시절에 지워진 것 등)
  departed.forEach((r) => { if (!rmSeen[r.person + '|' + r.code + '|' + r.date]) close(r.person, r.code, r.name, r.role, r.date); });
  // 지금 명단: 열린 기록이 없으면 '기록 시작 전부터'
  staffIdx.forEach((e) => { const st = find(e.name, e.m.code) || open(e.name, e.m.code, e.m.name, e.role, null); st.role = e.role; st.current = true; if (e.hidden) st.notes.push(e.m.hiddenSince + ' 의원실 정보 비공개 전환 (그 뒤로는 확인 불가)'); });
  carIdx.forEach((l) => l.forEach((st) => { if (!st.end && !st.current) st.end = st.end || null; }));
  return carIdx;
}
// 이름 하나의 근무 기록을 사람별로 나눈다: 같은 때에 두 곳에서 일한 기록은 같은 사람일 수 없다
// (기록 시작 전부터 있던 기록은 시작일에 이미 근무 중이었던 것으로 본다)
function careerPersons(person) {
  const all = (careerIndex().get(person) || []).slice();
  const t0 = (st) => st.start || '0000-00-00', t1 = (st) => (st.current || !st.end ? '9999-99-99' : st.end);
  const overlap = (a, b) => t0(a) < t1(b) && t0(b) < t1(a);
  all.sort((a, b) => (t0(a) < t0(b) ? -1 : t0(a) > t0(b) ? 1 : (t1(a) < t1(b) ? -1 : 1)));
  const people = [];
  all.forEach((st) => {
    const p = people.find((l) => l.every((x) => !overlap(x, st)));
    if (p) p.push(st); else people.push([st]);
  });
  // 지금 재직 중인 사람 먼저, 그다음 최근 기록 순
  const last = (l) => l.reduce((m, x) => (t1(x) > m ? t1(x) : m), '');
  return people.sort((a, b) => (b.some((x) => x.current) - a.some((x) => x.current)) || (last(b) > last(a) ? 1 : -1));
}
function careerCard(person, q, list0, idx, total) {
  const list = (list0 || careerIndex().get(person) || []).slice().sort((a, b) => (!!b.current - !!a.current) || ((b.end || b.start || '') > (a.end || a.start || '') ? 1 : -1));
  const cur = list.filter((x) => x.current), past = list.filter((x) => !x.current);
  const when = (st) => {
    const a = st.start ? dotDate(st.start) : dotDate(carStart) + ' 이전';
    return st.current ? a + ' ~ 현재' : a + ' ~ ' + dotDate(st.end);
  };
  const line = (st) => {
    const m = memberById[idOf(st.code)];
    const nm = m ? '<a href="#m-' + esc(m.id) + '">' + esc(st.name) + ' 의원실</a>' : esc(st.name) + ' 의원실' + (m ? '' : ' <span class="units">(현직 아님)</span>');
    return '<li class="' + (st.current ? 'now' : 'past') + '"><span class="cw">' + esc(when(st)) + '</span><span class="co">' + nm + (st.role ? ' · ' + esc(rl(st.role)) : '') + (st.current ? ' <span class="cnow">재직 중</span>' : '') + '</span>'
      + (st.notes.length ? '<small>' + st.notes.map((n) => esc(n.replace(/^(\d{4})-(\d{2})-(\d{2})/, '$1.$2.$3'))).join(' · ') + '</small>' : '') + '</li>';
  };
  const multi = total > 1 ? '<small class="cwarn">⚠ 같은 이름의 기록이 ' + total + '명으로 나뉘었어요 (같은 기간에 다른 의원실에서 근무). 이 카드는 그중 ' + idx + '번째입니다.</small>' : '';
  return '<div class="career"><div class="ch"><b>' + hl(person, q) + (total > 1 ? ' <span class="cdup">동명이인 ' + idx + '</span>' : '') + '</b> <span class="units">' + (cur.length ? '재직 ' + cur.length + '곳' : '현재 재직 기록 없음') + (past.length ? ' · 지난 기록 ' + past.length + '건' : '') + '</span></div>'
    + '<ol>' + cur.concat(past).map(line).join('') + '</ol>' + multi + '</div>';
}
function careerSection(q) {
  const qq = String(q || '').trim();
  if (qq.length < 2) return '';
  const idx = careerIndex(), names = [];
  idx.forEach((l, p) => {
    if (p.indexOf(qq) < 0) return;
    const hasPast = l.some((st) => !st.current || st.start || st.notes.length);
    if (p === qq || hasPast) names.push(p);
  });
  if (!names.length) return '';
  names.sort((a, b) => (a === qq ? -1 : b === qq ? 1 : a.localeCompare(b, 'ko')));
  const cap = 20;
  const nPeople = names.slice(0, cap).reduce((a, p) => a + careerPersons(p).length, 0);
  return '<h2 style="margin-top:20px">보좌진 경력 <span class="count">' + nPeople + '</span>명</h2>'
    + '<div class="careers">' + names.slice(0, cap).map((p) => { const ps = careerPersons(p); return ps.map((l, i) => careerCard(p, qq, l, i + 1, ps.length)).join(''); }).join('') + '</div>'
    + (names.length > cap ? '<p class="hint">' + cap + '명까지만 표시했습니다. 이름을 더 정확히 입력해 보세요.</p>' : '')
    + '<p class="hint">' + esc(dotDate(carStart)) + '부터 매일 쌓인 명단 기준입니다. 그 전 기록은 국회에서 공개하지 않아 \'' + esc(dotDate(carStart)) + ' 이전\'으로 표시합니다. 이름만으로 묶어서, 같은 이름의 다른 사람이 섞일 수 있습니다.</p>';
}
function renderHome() {
  const q = query.trim(), only = $('#onlyKnown').checked, pq = parseQuery(q), tq = pq.has ? pq : null, tx = pq.text, low = tx.toLowerCase();
  let html = '';
  if (!members.length) {
    html = '<div class="empty-state">아직 명단 데이터가 없습니다. 저장소의 <b>Actions</b> 탭에서 "명단 갱신 및 배포"를 한 번 실행하면 채워집니다.</div>';
  } else {
    const ms = members.filter((m) => byParty(m) && (!only || isKnown('m:' + m.id) || knownStaffCount(m) > 0) && (!q || ((!tq || matchTerm(m, tq)) && (!tx || matchMember(m, tx) || !!areaHits(m, tx) || !!tmHits(m, tx)))))
      .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    const st = tq ? [] : (q || only) ? staffIdx.filter((e) => byParty(e.m) && (!only || isKnown(e.key)) && (!tx || e.name.toLowerCase().indexOf(low) >= 0)) : [];
    const cap = 100, shown = st.slice(0, cap);
    const car = !tq && tx ? careerSection(tx) : '';
    if (!ms.length && !st.length && !car) {
      html = '<p class="empty">' + (q ? '"' + esc(q) + '"와 일치하는 ' : '') + (only ? '아는 ' : '') + '의원이나 보좌진이 없습니다.'
        + (only && !q ? ' 의원 상세 페이지에서 ☆를 눌러 표시하세요.' : '') + '</p>';
    } else {
      if (ms.length) html += '<h2>의원 <span class="count">' + ms.length + '</span>명</h2><div class="grid">' + ms.map((m) => memberRow(m, tx, tq)).join('') + '</div>';
      if (st.length) {
        html += '<h2 style="margin-top:20px">보좌진 <span class="count">' + st.length + '</span>건</h2><div class="grid">' + shown.map((e) => staffRow(e, q)).join('') + '</div>';
        if (st.length > cap) html += '<p class="hint">상위 ' + cap + '건만 표시했습니다. 이름을 더 길게 입력해 좁혀 보세요.</p>';
      }
      html += car;
    }
  }
  $('#view').innerHTML = (q ? '' : alertHtml()) + html + (showChanges ? changesHtml() : '');
  watchChanges();
}

function renderMember(m, keep) {
  const q = lastQuery, mk = 'm:' + m.id, mine = myMarks.has(mk);
  const hiddenNote = m.hiddenSince ? '<p class="hidnote">🔒 이 의원실은 <b>' + esc(dotDate(m.hiddenSince)) + '</b>부터 국회에 보좌진 정보를 공개하지 않습니다. 아래는 <b>비공개 전 마지막으로 공개된 명단</b>이에요. 퇴직으로 처리하지 않았고, 다시 공개되면 그때 명단과 비교해 바뀐 점을 알려 드려요.</p>' : '';
  const noStaff = !m.hiddenSince && ROLES.every((r) => !m.staff[r].length);
  const closedNote = noStaff ? '<p class="hidnote">🔒 이 의원실은 국회에 보좌진 정보를 공개하지 않고 있어요. 공개되면 그날부터 명단과 변동을 기록해요.</p>' : '';
  const sections = hiddenNote + closedNote + ROLES.map((r) => {
    const list = m.staff[r];
    const body = list.length ? '<div class="people">' + list.map((n) => {
      const key = 's:' + m.id + ':' + n, kn = isKnown(key), my = myMarks.has(key);
      const others = staffIdx.filter((e) => e.name === n && e.m !== m).length;
      const on = q && q.trim() && n.toLowerCase().indexOf(q.trim().toLowerCase()) >= 0;
      const teamTxt = mode === 'team' && kn ? '<small>아는 사람: ' + knowerHtml(key) + '</small>' : '';
      return '<div class="person' + (kn ? ' is-known' : '') + '"><div class="pline">'
        + '<button type="button" class="pname" data-search="' + esc(n) + '" title="이 이름으로 전체 의원실 검색">' + (on ? '<mark>' + esc(n) + '</mark>' : esc(n)) + '</button>'
        + '<button type="button" class="star" data-known="' + esc(key) + '" aria-pressed="' + (my ? 'true' : 'false') + '" aria-label="' + esc(n) + ' 내가 아는 사람 표시" title="내가 아는 사람 표시">' + (my ? '★' : '☆') + '</button></div>'
        + phoneLine(key, n) + teamTxt + (others ? '<small>다른 의원실 ' + others + '곳에 같은 이름</small>' : '')
        + (my ? '<input class="memo" data-memo="' + esc(key) + '" maxlength="200" placeholder="내 메모 (나에게만 보임)" value="' + esc(myMemos[key] || '') + '" aria-label="' + esc(n) + ' 메모">' : '')
        + '</div>';
    }).join('') + '</div>' : '<p class="empty">등록된 인원이 없습니다.</p>';
    return '<section class="sec"><h4><span class="chip role ' + ROLE_CLS[r] + '">' + rl(r) + '</span> <span class="count">' + list.length + '명</span></h4>' + body + '</section>';
  }).join('');
  const cm = m.committees.length ? '<div class="chips">' + m.committees.map((c) => '<span class="chip">' + esc(c) + '</span>').join('') + '</div>' : '<p class="empty">등록된 위원회가 없습니다.</p>';
  const teamKnow = mode === 'team' && isKnown(mk) ? '<p class="hint" style="margin:6px 0 0">이 의원을 아는 팀원: ' + knowerHtml(mk) + '</p>' : '';
  $('#view').innerHTML = '<a class="back" href="#">← 목록으로</a><article class="card"><div class="mhead"><div class="mhead-main"><h3>' + esc(m.name) + dutyBadge(m) + pty(m.party) + '</h3>'
    + '<div class="kbar"><button type="button" class="kbtn" data-known="' + esc(mk) + '" aria-pressed="' + (mine ? 'true' : 'false') + '">' + (mine ? '★ 아는 의원' : '☆ 아는 의원으로 표시') + '</button>'
    + (mine ? '<input class="memo" data-memo="' + esc(mk) + '" maxlength="200" placeholder="내 메모 (어디서 알게 됐는지, 연락 이력 등 · 나에게만 보임)" value="' + esc(myMemos[mk] || '') + '" aria-label="의원 메모">' : '') + '</div>'
    + teamKnow + '</div>' + memberPhoto(m)
    + '<dl class="facts"><div><dt>정당</dt><dd>' + (m.party ? pty(m.party) : '-') + '</dd></div>'
    + districtFact(m) + termsFact(m) + fact('사무실', m.office) + fact('직책', m.role) + assemblyLink(m) + '</dl></div>' + districtPanel(m) + teamMemoSection(m)
    + '<section class="sec"><h4>소속 위원회 <span class="count">' + m.committees.length + '곳</span></h4>' + cm + '</section>'
    + sections + meetSection(m)
    + '<p class="hint">☆는 내가 아는 의원·보좌진 표시입니다. 이름을 누르면 그 이름으로 전체 의원실을 검색합니다. 이름만으로는 같은 사람인지 구분할 수 없습니다.</p></article>';
  if (!keep) window.scrollTo(0, 0);
}
const fact = (k, v) => '<div><dt>' + k + '</dt><dd>' + (v ? esc(v) : '-') + '</dd></div>';
// 선수 + 당선 대수: "재선 (21대, 22대)". 대수 정보가 아직 없으면 선수만 보인다
function termsFact(m) {
  const units = String(m.units || '').split(',').map(x => x.trim().replace(/^제/, '')).filter(Boolean);
  if (!m.terms && !units.length) return fact('선수', '');
  return '<div><dt>선수</dt><dd>' + esc(m.terms || '') + (units.length ? ' <span class="units">(' + units.map((u) => '<span class="nw">' + esc(u) + '</span>').join(', ') + ')</span>' : '') + '</dd></div>';
}
// 국회 홈페이지 의원 페이지: data/assembly_links.json 에 접속을 확인한 주소(members/22nd/<주소>)가 있다.
// 목록에 없는 의원(새로 들어온 의원 등)은 이름 규칙과 상관없는 의원 코드 주소로 연결한다 (같은 의원 페이지가 열림)
function assemblyUrl(m) {
  const slug = assemblyLinks[m.code];
  if (slug) return 'https://www.assembly.go.kr/members/22nd/' + encodeURIComponent(slug);
  return m.code ? 'https://www.assembly.go.kr/portal/assm/assmMemb/member.do?monaCd=' + encodeURIComponent(m.code) + '&st=22&viewType=CONTBODY' : '';
}
// 나무위키 문서 제목: 기본은 의원 이름. 동명이인 때문에 제목이 다른 의원만 여기서 지정한다 (의원 코드 기준)
// 2026-12-09 나무위키에서 299명 전원 확인 (제22대 국회의원 문서인지, 동명이인 목록이 아닌지)
// 2026-12-14 다시 확인: 나무위키 '제22대 국회의원' 명단의 링크 + 문서 분류(제22대 국회의원)·정당·선거구로 299명 전원 검증
const NAMU_TITLE = {
  '0R68099X': '이수진(1969년 5월)',   // 이수진
  '0VU8517U': '황희(정치인)',   // 황희
  '1A82234K': '박은정(1972)',   // 박은정
  '1SR94244': '김소희(1973)',   // 김소희
  '1Y73132H': '김상훈(1963)',   // 김상훈
  '3UI95829': '김우영(1969)',   // 김우영
  '5762459L': '이정헌(1971)',   // 이정헌
  '5765663F': '김영진(1967)',   // 김영진
  '5K93695T': '김승수(1965)',   // 김승수
  '5N65159P': '김윤(정치인)',   // 김윤
  '6VC83722': '김현정(1969)',   // 김현정
  '6U243644': '박형수(정치인)',   // 박형수
  '6K79158C': '이용우(1974)',   // 이용우
  '7BM2933Y': '김영호(1967)',   // 김영호
  '7GW5372Y': '김선민(1964)',   // 김선민
  '7YL9580G': '김현(1965)',   // 김현
  '7ZS19508': '김태규(1967)',   // 김태규
  '88O1334C': '김성회(1972)',   // 김성회
  '8A05621B': '김준형(1963)',   // 김준형
  '8O34202I': '김영환(1971)',   // 김영환
  '8XE7026P': '정연욱(1965)',   // 정연욱
  '9901388T': '강명구(정치인)',   // 강명구
  '9D939735': '김성원(정치인)',   // 김성원
  '9HE7226N': '정진욱(정치인)',   // 정진욱
  '9JF4562W': '이용선(정치인)',   // 이용선
  '9LD2641Q': '김정호(1960)',   // 김정호
  'AEJ19639': '박정훈(1971)',   // 박정훈
  'AEO5706C': '이강일(1967)',   // 이강일
  'CNZ51556': '김예지(정치인)',   // 김예지
  'D6U6678O': '김주영(1961)',   // 김주영
  'DMP1439I': '김재원(1975)',   // 김재원
  'DOZ1588B': '김성범(정치인)',   // 김성범
  'EBH1101V': '이연희(정치인)',   // 이연희
  'EMH4976E': '박지혜(1978)',   // 박지혜
  'FU53642G': '허영(1970)',   // 허영
  'G6W8250J': '박준태(정치인)',   // 박준태
  'GJK57930': '주진우(1975)',   // 주진우
  'HE08888N': '김기웅(1961)',   // 김기웅
  'HRG9655C': '김희정(정치인)',   // 김희정
  'HVV5250J': '박정현(1964년 11월)',   // 박정현
  'HXT76735': '박상혁(1973)',   // 박상혁
  'IC499858': '정준호(1980)',   // 정준호
  'IL74008M': '박성준(정치인)',   // 박성준
  'JZY9937U': '김윤덕(1966)',   // 김윤덕
  'LT72093S': '정일영(1957)',   // 정일영
  'M4O5221T': '박민규(정치인)',   // 박민규
  'M2Q9024I': '김종민(1964)',   // 김종민
  'N2P9317N': '이성윤(1962)',   // 이성윤
  'NB64509Z': '김용만(1986)',   // 김용만
  'NLS46526': '이종욱(1965)',   // 이종욱
  'NX534083': '박성훈(1971)',   // 박성훈
  'OFE45081': '김용민(1976)',   // 김용민
  'O0I2045I': '이정문(1973)',   // 이정문
  'NXB3178C': '김남희(정치인)',   // 김남희
  'OSV9142K': '이만희(정치인)',   // 이만희
  'P0F1530P': '김태호(1962)',   // 김태호
  '86R9476S': '김문수(1968)',   // 김문수 ('김문수'는 경기도지사 출신 동명이인 문서, 2026-12-13 수정)
  'P7U7800Z': '서지영(정치인)',   // 서지영
  'OWD1018N': '신동욱(1965)',   // 신동욱
  'RBM5454A': '이주희(정치인)',   // 이주희
  'RKS3658I': '이재관(정치인)',   // 이재관
  'SKP6181Y': '김남준(정치인)',   // 김남준
  'TJW93720': '전용기(정치인)',   // 전용기
  'TQP7167T': '김건(1966)',   // 김건
  'UF53617M': '최은석(정치인)',   // 최은석
  'UHB5553T': '정태호(정치인)',   // 정태호
  'UQ282145': '이재정(1974)',   // 이재정
  'V429892C': '정성호(정치인)',   // 정성호
  'W0154979': '윤용근(1969)',   // 윤용근
  'W8W95421': '이상식(1966)',   // 이상식
  'WI719547': '이주영(1982)',   // 이주영
  'WJG74792': '최수진(정치인)',   // 최수진
  'WMT66995': '김준환(1962)',   // 김준환
  'WTR5885Y': '이소영(1985)',   // 이소영
  'XSP20229': '김성환(1965)',   // 김성환
  'Y0X4618N': '박수민(1967)',   // 박수민
  'YM42715P': '김준혁(1969)',   // 김준혁
  '8BF5855P': '박지원(1942)',   // 박지원 (해남·완도·진도)
  'H7X3372O': '박지원(1987)',   // 박지원 (부안 등)
};
function assemblyLink(m) {
  const url = assemblyUrl(m);
  const links = [];
  if (url) links.push('<a class="extlink" href="' + esc(url) + '" target="_blank" rel="noopener">의원 페이지 ↗</a>');
  const namu = NAMU_TITLE[m.code] || m.name;
  if (namu) links.push('<a class="extlink" href="https://namu.wiki/w/' + encodeURIComponent(namu) + '" target="_blank" rel="noopener">나무위키 ↗</a>');
  if (!links.length) return '';
  return '<div><dt>관련페이지</dt><dd class="rellinks">' + links.join('') + '</dd></div>';
}

/* ---------- 선거구역 (제22대 총선 선거구역표) ----------
   명단의 선거구 이름(예: '서울 광진구갑')으로 찾는다. 광주·전남 통합 뒤 이름('전남광주통합특별시 북구갑')과 세종('세종특별자치시갑')도 찾는다. */
const AREA_ALIAS = { '전남광주통합특별시': ['광주', '전남'] };
function districtArea(m) {
  const d = String(m.district || '').trim();
  if (!d || d === '비례대표') return null;
  if (districtAreas[d]) return districtAreas[d];
  const sp = d.indexOf(' ');
  if (sp < 0) { const k = d.indexOf('세종특별자치시') === 0 ? '세종 ' + d : ''; return (k && districtAreas[k]) || null; }
  const region = d.slice(0, sp), name = d.slice(sp + 1);
  for (const r of (AREA_ALIAS[region] || [])) if (districtAreas[r + ' ' + name]) return districtAreas[r + ' ' + name];
  return null;
}
// '성동구 왕십리제2동, 마장동, 중구 일원' → [{area:'성동구', items:['왕십리제2동','마장동']}, {area:'중구', all:true}]
function areaGroups(text) {
  const groups = [];
  let cur = null;
  String(text || '').split(/\s*,\s*/).filter(Boolean).forEach((tok) => {
    let pre = '', rest = tok, mm;
    while ((mm = rest.match(/^(\S+[시군구])\s+(.+)$/))) { pre += (pre ? ' ' : '') + mm[1]; rest = mm[2]; }
    if (pre || !cur) { cur = { area: pre, items: [], all: false }; groups.push(cur); }
    if (rest === '일원') cur.all = true; else cur.items.push(rest);
  });
  return groups;
}
// 의원 사진 (국회 공개 사진을 줄여 저장한 파일). 사진이 없거나 못 불러오면 자리를 비운다
function memberPhoto(m) {
  if (!m.photo) return '';
  return '<img class="mphoto" src="' + esc(m.photo) + '" alt="' + esc(m.name) + ' 의원 사진" width="240" height="306" loading="lazy" decoding="async" onerror="this.remove()">';
}
function districtFact(m) {
  const area = districtArea(m);
  if (!area) return fact('선거구', m.district);
  return '<div><dt>선거구</dt><dd><button type="button" class="distbtn" data-dist aria-expanded="false" aria-controls="distpanel">'
    + esc(m.district) + ' <span class="caret" aria-hidden="true">▾</span></button></dd></div>';
}
function districtPanel(m) {
  const area = districtArea(m);
  if (!area) return '';
  const gs = areaGroups(area), n = gs.reduce((a, g) => a + g.items.length, 0);
  const rows = gs.map((g) => '<div class="dpg">' + (g.area ? '<b>' + esc(g.area) + '</b>' : '')
    + (g.all ? '<span class="dpall">전체</span>' : '<span class="dpitems">' + g.items.map((x) => '<span class="nw">' + esc(x) + '</span>').join(', ') + '</span>') + '</div>').join('');
  return '<div class="distpanel" id="distpanel" hidden><div class="dphead"><span>선거구역</span><small>' + (n && !gs.some((g) => g.all) ? '행정동·읍면 ' + n + '곳 · ' : '') + '제22대 총선 선거구역표 기준</small></div>' + rows + '</div>';
}

/* ---------- 팀원별 통계 (관리자 모드에서만) ----------
   이미 불러온 ★ 표시·전화번호·등록 기록으로 계산한다 (메모는 관리자도 읽지 않는다).
   지금 명단에 있는 사람만 센다. 명단에서 빠진 사람에게 남은 표시는 '명단 밖'으로 따로 센다. */
function teamStats() {
  const now = Date.now(), wk = 7 * 864e5, users = {};
  const U = (id) => users[id] || (users[id] = { id, mem: 0, stf: 0, rooms: new Set(), solo: 0, ph: 0, phOther: 0, out: 0, recent: 0, last: '', keys: [], soloKeys: [] });
  Object.keys(profiles).forEach((id) => U(id));
  if (me) U(me.uid);
  const rows = [...myMarks].map((k) => ({ user_id: me ? me.uid : 'me', key: k })).concat(othersMarks);
  const owners = {}; rows.forEach((r) => { if (validKeys[r.key]) (owners[r.key] = owners[r.key] || new Set()).add(r.user_id); });
  const seen = (u, t) => { if (t && t > u.last) u.last = t; if (t && now - Date.parse(t) < wk) u.recent++; };
  rows.forEach((r) => {
    const u = U(r.user_id);
    if (!validKeys[r.key]) { u.out++; return; }
    if (r.key.indexOf('m:') === 0) { u.mem++; u.rooms.add(r.key.slice(2)); } else { u.stf++; u.rooms.add(r.key.split(':')[1]); }
    u.keys.push(r.key);
    if (owners[r.key].size === 1) { u.solo++; u.soloKeys.push(r.key); }
    seen(u, markAt[r.user_id + '|' + r.key]);
  });
  Object.keys(regs).forEach((k) => regs[k].forEach((g) => {
    const u = U(g.uid); if (!phones[k]) return;
    if (g.phone === phones[k].phone) u.ph++; else u.phOther++;
    seen(u, g.at);
  }));
  const list = Object.values(users).map((u) => Object.assign(u, { people: u.mem + u.stf, room: u.rooms.size, name: me && u.id === me.uid ? (profiles[u.id] || '나') + ' (나)' : whoName(u.id) }));
  const teamKeys = Object.keys(owners), teamRooms = new Set();
  teamKeys.forEach((k) => teamRooms.add(k.indexOf('m:') === 0 ? k.slice(2) : k.split(':')[1]));
  const byParty = {};
  members.forEach((m) => { const pt = m.party || '무소속'; const b = byParty[pt] || (byParty[pt] = { all: 0, on: 0 }); b.all++; if (teamRooms.has(m.id)) b.on++; });
  return { list, team: { people: teamKeys.length, solo: teamKeys.filter((k) => owners[k].size === 1).length, rooms: teamRooms.size,
    phones: Object.keys(phones).filter((k) => validKeys[k]).length, members: members.length }, byParty };
}
// 팀원 한 명의 아는 사람 목록: 의원실별로 묶어서 보여 준다 (혼자 아는 사람 / 전체)
function statDetail(u) {
  if (!u) return '';
  const info = {}; staffIdx.forEach((e) => { info[e.key] = e; });
  const keys = statTab === 'solo' ? u.soloKeys : u.keys;
  const rooms = {};
  keys.forEach((k) => {
    const mid = k.indexOf('m:') === 0 ? k.slice(2) : k.split(':')[1], m = memberById[mid]; if (!m) return;
    const g = rooms[mid] || (rooms[mid] = { m, self: false, staff: [] });
    if (k.indexOf('m:') === 0) g.self = true; else if (info[k]) g.staff.push(info[k]);
  });
  const order = Object.values(rooms).sort((a, b) => (b.self - a.self) || (b.staff.length - a.staff.length) || a.m.name.localeCompare(b.m.name));
  const soloSet = new Set(u.soloKeys);
  const person = (k, nm, role) => '<span class="sp' + (soloSet.has(k) && statTab === 'all' ? ' solo' : '') + '">' + esc(nm) + (role ? '<small>' + esc(role) + '</small>' : '')
    + (phoneOf(k) ? '<span class="sph">' + telLink(phoneOf(k)) + '</span>' : '') + '</span>';
  const tab = (t, n, c) => '<button type="button" class="seg-b' + (statTab === t ? ' on' : '') + '" data-stat-tab="' + t + '">' + n + ' <b>' + c + '</b></button>';
  return '<section class="sec statdet"><h4>' + esc(u.name) + ' <span class="count">' + (statTab === 'solo' ? '팀에서 이 팀원만 아는 사람 — 이 팀원이 떠나면 끊기는 연결' : '이 팀원이 아는 사람 전체 (◆ 혼자 아는 사람)') + '</span></h4>'
    + '<div class="segrow">' + tab('solo', '혼자 아는 사람', u.soloKeys.length) + tab('all', '아는 사람 전체', u.keys.length) + '<button type="button" class="seg-b x" data-stat-user="">닫기</button></div>'
    + (order.length ? '<div class="sroomlist">' + order.map((g) => '<div class="sroom"><a class="srname" href="#m-' + esc(g.m.id) + '">' + esc(g.m.name) + ' 의원실</a>' + pty(g.m.party)
      + '<div class="sppl">' + (g.self ? person('m:' + g.m.id, g.m.name, '의원') : '') + g.staff.map((e) => person(e.key, e.name, rl(e.role))).join('') + '</div></div>').join('') + '</div>'
      : '<p class="empty">' + (statTab === 'solo' ? '혼자만 아는 사람이 없습니다. 이 팀원이 아는 사람은 모두 다른 팀원도 알고 있어요.' : '아직 ★ 표시한 사람이 없습니다.') + '</p>')
    + '</section>';
}
const STAT_COLS = [['people', '아는 사람'], ['mem', '의원'], ['stf', '보좌진'], ['room', '연결 의원실'], ['solo', '혼자 아는 사람'], ['ph', '등록 번호'], ['recent', '최근 7일'], ['last', '최근 활동'], ['out', '명단 밖']];
function renderStats(keep) {
  const st = teamStats(), t = st.team;
  const list = st.list.slice().sort((a, b) => statSort === 'name' ? a.name.localeCompare(b.name) : statSort === 'last' ? (b.last > a.last ? 1 : b.last < a.last ? -1 : 0) : (b[statSort] - a[statSort]) || a.name.localeCompare(b.name));
  const pct = (a, b) => (b ? Math.round(a / b * 100) : 0) + '%';
  const tiles = [['팀이 아는 사람', t.people + '명', '혼자만 아는 사람 ' + t.solo + '명 (' + pct(t.solo, t.people) + ')'],
    ['연결된 의원실', t.rooms + ' / ' + t.members, '전체의 ' + pct(t.rooms, t.members)], ['저장된 전화번호', t.phones + '건', ''], ['팀원', st.list.length + '명', '']];
  const fmtD = (iso) => { if (!iso) return '-'; const d = new Date(iso); return (d.getMonth() + 1) + '.' + d.getDate(); };
  const max = Math.max(1, ...list.map((u) => u.people));
  const th = (k, n) => '<th' + (k === statSort ? ' class="on"' : '') + '><button type="button" data-sort="' + k + '">' + n + (k === statSort ? ' ▾' : '') + '</button></th>';
  const body = list.map((u) => '<tr class="strow' + (me && u.id === me.uid ? ' mine' : '') + (u.id === statUser ? ' sel' : '') + '" data-stat-user="' + esc(u.id) + '"><th scope="row"><button type="button" class="stname" aria-expanded="' + (u.id === statUser ? 'true' : 'false') + '">' + esc(u.name) + ' <span class="sarr">' + (u.id === statUser ? '▴' : '▾') + '</span></button></th>'
    + '<td><div class="sbar"><span style="width:' + Math.round(u.people / max * 100) + '%"></span><b>' + u.people + '</b></div></td>'
    + '<td>' + u.mem + '</td><td>' + u.stf + '</td><td>' + u.room + '</td><td>' + u.solo + '</td>'
    + '<td>' + u.ph + (u.phOther ? '<small class="sother">+' + u.phOther + '</small>' : '') + '</td><td>' + u.recent + '</td><td>' + fmtD(u.last) + '</td><td class="' + (u.out ? 'warnc' : '') + '">' + u.out + '</td></tr>').join('');
  const parties = Object.keys(st.byParty).sort((a, b) => st.byParty[b].all - st.byParty[a].all).map((pt) => {
    const b = st.byParty[pt]; return '<div class="prow"><span class="pnm">' + pty(pt === '무소속' ? '' : pt) + (pt === '무소속' ? '무소속' : '') + '</span><span class="pbar"><span style="width:' + pct(b.on, b.all) + '"></span></span><span class="pnum">' + b.on + ' / ' + b.all + '</span></div>';
  }).join('');
  $('#view').innerHTML = '<a class="back" href="#">← 목록으로</a><article class="card stats"><h3>팀원별 통계 <span class="rbadge chair">관리자</span></h3>'
    + '<div class="tiles">' + tiles.map((x) => '<div class="tile"><div class="tl">' + x[0] + '</div><div class="tv">' + x[1] + '</div>' + (x[2] ? '<div class="ts">' + x[2] + '</div>' : '') + '</div>').join('') + '</div>'
    + '<section class="sec"><h4>팀원별 <span class="count">제목을 누르면 정렬 · 이름을 누르면 아는 사람 목록</span></h4><div class="stwrap"><table class="sttab"><thead><tr>' + th('name', '팀원') + STAT_COLS.map((c) => th(c[0], c[1])).join('') + '</tr></thead><tbody>' + body + '</tbody></table></div></section>'
    + statDetail(list.find((u) => u.id === statUser))
    + '<section class="sec"><h4>정당별 연결된 의원실 <span class="count">팀원 누구라도 의원·보좌진을 아는 곳</span></h4>' + parties + '</section>'
    + '<p class="hint">아는 사람 = ★ 표시한 의원+보좌진 · 연결 의원실 = 그 팀원이 의원이나 보좌진을 아는 의원실 수 · 혼자 아는 사람 = 팀에서 그 팀원만 ★ 표시한 사람 (그 팀원이 떠나면 끊기는 연결) · 등록 번호 = 그 팀원이 등록한 현재 번호 (+는 다른 번호로 등록) · 최근 7일 = 최근 7일 동안 ★·번호 등록 수 · 명단 밖 = 명단에서 빠진 사람에게 남은 ★. 메모는 통계에 쓰지 않습니다.</p></article>';
  if (!keep) window.scrollTo(0, 0);
}
/* ---------- 변동 안내 (메인 페이지 맨 아래) ---------- */
// 변동 안내의 의원 이름: 상세 화면 링크 + 정당 뱃지 (명단에서 빠진 의원은 이름만)
const memberLink = (code, name) => {
  const m = memberById[idOf(code)], t = esc(name);
  return m ? '<span class="mwb"><a href="#m-' + esc(m.id) + '">' + t + '</a>' + (m.party ? ' ' + pty(m.party).replace('class="pty', 'class="pty evp') : '') + '</span>' : t;   // 이름과 뱃지가 줄바꿈으로 떨어지지 않게
};
function evKeys(e) {
  switch (e.type) {
    case 'staff_added': case 'staff_removed': case 'staff_role_changed': return ['s:' + idOf(e.code) + ':' + e.person];
    case 'office_hidden': case 'office_visible': { const m = memberById[idOf(e.code)]; return ['m:' + idOf(e.code)].concat(m ? [].concat(...ROLES.map((r) => m.staff[r].map((n) => 's:' + m.id + ':' + n))) : []); }
    case 'staff_moved': return ['s:' + idOf(e.from.code) + ':' + e.person, 's:' + idOf(e.to.code) + ':' + e.person];
    default: return ['m:' + idOf(e.code)];
  }
}
/* ---------- 재등장 후보: 빠졌던 보좌진이 나중에 다른 의원실에 같은 이름으로 들어온 경우 ----------
   같은 날 빠지고 들어오면 이미 '이동'으로 연결된다. 며칠~몇 달 뒤 들어오면 따로 기록되므로,
   최근 1년 안에 같은 이름이 빠진 기록을 찾아 '같은 사람일 수 있음'으로만 알려 준다 (동명이인이 많아 자동으로 합치지 않음).
   예전 자리에 남은 ★·메모·전화번호는 확인 후 '같은 사람으로 연결' 버튼으로 옮긴다. */
let retIdx = null, retFor = null, retDep = null;
const ROLE_RANK = { '보좌관': 3, '비서관': 2, '비서': 1 };
function returnIndex() {
  if (retFor === changes && retDep === departed && retIdx) return retIdx;
  retFor = changes; retDep = departed; retIdx = new Map();
  // 빠진 기록: 변동 기록(1년) + 퇴직자 명단(무기한)을 합친다 (같은 사람·의원실·날짜는 한 번만)
  const removed = {}, seenRm = {};
  const addRm = (r) => { const k = r.person + '|' + r.code + '|' + r.date; if (seenRm[k]) return; seenRm[k] = 1; (removed[r.person] = removed[r.person] || []).push(r); };
  departed.forEach((d) => addRm({ person: d.person, date: d.date, code: d.code, name: d.name, role: d.role }));
  Object.keys(removed).forEach((k) => removed[k].sort((a, b) => (a.date < b.date ? -1 : 1)));
  changes.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).forEach((d) => {
    d.events.forEach((e) => {
      if (e.type !== 'staff_added') return;
      const list = (removed[e.person] || []).filter((r) => r.date < d.date && r.code !== e.code);
      if (list.length) retIdx.set(e, { date: d.date, cands: list.slice().reverse() });
    });
    d.events.forEach((e) => { if (e.type === 'staff_removed') addRm({ person: e.person, date: d.date, code: e.code, name: e.name, role: e.role }); });
  });
  return retIdx;
}
function returnHint(e) {
  const hit = returnIndex().get(e); if (!hit) return '';
  const r = hit.cands[0], oldK = 's:' + idOf(r.code) + ':' + e.person, newK = 's:' + idOf(e.code) + ':' + e.person;
  const ma = memberById[idOf(r.code)], mb = memberById[idOf(e.code)];
  const gap = Math.round((Date.parse(hit.date) - Date.parse(r.date)) / 864e5);
  const ra = ROLE_RANK[r.role] || 0, rb = ROLE_RANK[e.role] || 0;
  const sig = [];
  sig.push(ra && rb ? (ra === rb ? '같은 직급(' + rl(e.role) + ')' : rb > ra ? '직급 올라감(' + rl(r.role) + '→' + rl(e.role) + ')' : '직급 내려감(' + rl(r.role) + '→' + rl(e.role) + ')') : '');
  if (ma && mb && ma.party && mb.party) sig.push(ma.party === mb.party ? '같은 정당' : '다른 정당');
  sig.push(gap < 60 ? gap + '일 만에' : gap < 365 ? Math.round(gap / 30) + '개월 만에' : (Math.floor(gap / 365) + '년' + (Math.round((gap % 365) / 30) ? ' ' + Math.round((gap % 365) / 30) + '개월' : '') + ' 만에'));
  const same = staffIdx.filter((x) => x.name === e.person).length;
  if (same > 1) sig.push('⚠ 지금 명단에 같은 이름 ' + same + '명');
  const mine = myMarks.has(oldK), team = (kmap[oldK] || []).filter((id) => id !== 'me').length, ph = phones[oldK], memo = !!myMemos[oldK];
  const data = [];
  if (mine) data.push('내 ★' + (memo ? '·메모' : '')); if (team) data.push('팀원 ★ ' + team + '명'); if (ph) data.push('전화번호');
  const canPh = ph && canEditPhone(oldK) && !phones[newK];
  const can = !validKeys[oldK] && validKeys[newK] && (mine || canPh);
  const fromTxt = memberLink(r.code, r.name) + ' 의원실';
  // 평소에는 작은 버튼만 보이고, 눌렀을 때만 자세한 내용이 펼쳐진다 (변동 안내가 복잡해지지 않게)
  return '<details class="rethint"><summary><span class="rq">🔎 같은 사람일 수 있음</span><span class="rarr" aria-hidden="true"></span></summary><div class="rbody"><b>' + esc((r.date.slice(0, 4) === hit.date.slice(0, 4) ? r.date.slice(5) : r.date).replace(/-/g, '.')) + '</b> ' + fromTxt + '에서 빠진 ' + esc(e.person) + '(' + esc(rl(r.role)) + ')'
    + (hit.cands.length > 1 ? ' 외 ' + (hit.cands.length - 1) + '건' : '')
    + '<div class="rsig">' + sig.filter(Boolean).map(esc).join(' · ') + '</div>'
    + (data.length ? '<div class="rdata">예전 자리에 남은 것: ' + esc(data.join(', ')) + '</div>' : '')
    + (can ? '<button type="button" class="btn small" data-link-ret="' + esc(oldK) + '|' + esc(newK) + '">같은 사람으로 연결</button>'
      + (team && !mine ? '<span class="rnote"> (팀원의 ★는 각자 연결)</span>' : '') : '')
    + '</div></details>';
}
async function linkReturn(oldK, newK) {
  const nm = newK.split(':').slice(2).join(':');
  if (!window.confirm(nm + ' 님을 같은 사람으로 보고, 예전 의원실 자리에 남은 내 ★·메모' + (phones[oldK] && canEditPhone(oldK) ? '와 전화번호' : '') + '를 새 의원실로 옮길까요?')) return;
  const ops = [{ from: oldK, to: newK }];
  try {
    if (myMarks.has(oldK)) {
      if (me && sb) await persistMoves(ops, myMemos);
      applyMoves(ops, myMarks, myMemos);
    }
    if (me && sb && phones[oldK] && canEditPhone(oldK) && !phones[newK]) {
      const r = await sb.from('phones').update({ key: newK, updated_by: me.uid, updated_at: new Date().toISOString() }).eq('key', oldK);
      if (r.error) throw r.error;
      phones[newK] = phones[oldK]; delete phones[oldK];
      if (regs[oldK]) { regs[newK] = regs[oldK]; delete regs[oldK]; }
    }
  } catch (err) { setStatus('연결하지 못했습니다. (' + ((err && err.message) || err) + ')', true); return; }
  cacheWrite(); rebuildKmap(); setStatus(nm + ' 님을 새 의원실로 연결했습니다.'); render(true);
}
function evView(e) {
  const room = (code, name) => memberLink(code, name) + ' 의원실';
  switch (e.type) {
    case 'member_added': return ['＋ 추가', memberLink(e.code, e.name) + ' 의원이 명단에 추가됨 ' + pty(e.party)];
    case 'member_removed': return ['－ 제외', esc(e.name) + ' 의원이 명단에서 제외됨 ' + pty(e.party)];
    case 'field_changed': {
      const f = (v) => (e.field === '정당' ? (v ? pty(v) : '없음') : esc(v || '없음'));
      // 직책은 대표 위원회의 직책: 기록에 위원회가 없으면(이전 기록) 지금 명단의 대표 위원회를 쓴다
      if (e.field === '직책') {
        const m = memberById[idOf(e.code)], cm = e.committee || (m && m.committees && m.committees[0]) || '';
        return ['↻ 직책', memberLink(e.code, e.name) + ' 의원 ' + (cm ? '<b>' + esc(cm) + '</b> ' : '') + '직책: ' + f(e.from) + ' → <b>' + f(e.to) + '</b>'];
      }
      return ['↻ 변경', memberLink(e.code, e.name) + ' 의원 ' + esc(e.field) + ': ' + f(e.from) + ' → ' + f(e.to)];
    }
    case 'committee_added': return ['＋ 위원회', memberLink(e.code, e.name) + ' 의원 <b>' + esc(e.committee) + '</b> 배정'];
    case 'committee_removed': return ['－ 위원회', memberLink(e.code, e.name) + ' 의원 <b>' + esc(e.committee) + '</b>에서 빠짐'];
    case 'committee_moved': return ['⇄ 위원회', memberLink(e.code, e.name) + ' 의원 위원회 이동: ' + e.from.map(esc).join(', ') + ' → <b>' + e.to.map(esc).join(', ') + '</b>'];
    case 'staff_added': return ['＋ 추가', '<b>' + esc(e.person) + '</b> (' + esc(rl(e.role)) + ') — ' + room(e.code, e.name) + '에 추가' + returnHint(e)];
    case 'staff_removed': return ['－ 제외', '<b>' + esc(e.person) + '</b> (' + esc(rl(e.role)) + ') — ' + room(e.code, e.name) + '에서 제외' + (e.while_hidden ? ' <span class="units">(정보 비공개 기간 중, 정확한 날짜 모름)</span>' : '')];
    case 'office_hidden': return ['🔒 비공개', room(e.code, e.name) + ' <b>보좌진 정보 비공개 처리</b> — 공개돼 있던 ' + (e.count || 0) + '명은 퇴직이 아니라 확인할 수 없는 상태로 두고, 마지막 공개 명단을 그대로 보여 드려요.'];
    case 'office_visible': return ['🔓 공개', room(e.code, e.name) + ' <b>보좌진 정보 다시 공개</b>' + (e.since ? ' (' + esc(dotDate(e.since)) + '부터 비공개였음)' : '') + ' — 지금 ' + (e.count || 0) + '명. 비공개 전 명단과 비교한 결과는 아래에 함께 적었어요.'];
    case 'staff_moved': return ['→ 이동', '<b>' + esc(e.person) + '</b>: ' + room(e.from.code, e.from.name) + ' (' + esc(rl(e.from.role)) + ') → ' + room(e.to.code, e.to.name) + ' (' + esc(rl(e.to.role)) + ')'];
    case 'staff_role_changed': return ['↻ 변경', '<b>' + esc(e.person) + '</b> — ' + room(e.code, e.name) + ' ' + esc(rl(e.from_role)) + ' → ' + esc(rl(e.to_role))];
    default: return ['변경', esc(JSON.stringify(e))];
  }
}
// 같은 날 한 의원이 어떤 위원회에서 빠지고 다른 위원회에 들어갔으면 '위원회 이동' 한 줄로 합친다
function groupCommittees(events) {
  const by = {}; events.forEach((e) => { if (e.type === 'committee_added' || e.type === 'committee_removed') (by[e.code] = by[e.code] || []).push(e); });
  const out = [], done = {};
  events.forEach((e) => {
    if (e.type !== 'committee_added' && e.type !== 'committee_removed') { out.push(e); return; }
    const g = by[e.code], from = g.filter((x) => x.type === 'committee_removed').map((x) => x.committee), to = g.filter((x) => x.type === 'committee_added').map((x) => x.committee);
    if (!from.length || !to.length) { out.push(e); return; }
    if (done[e.code]) return; done[e.code] = 1;
    out.push({ type: 'committee_moved', code: e.code, name: e.name, from, to });
  });
  return out;
}
function daySummary(events) {
  const c = { add: 0, rem: 0, mov: 0, chg: 0, cmt: 0, mem: 0, hid: 0, vis: 0 };
  events.forEach((e) => {
    if (e.type === 'staff_added') c.add++; else if (e.type === 'staff_removed') c.rem++; else if (e.type === 'staff_moved') c.mov++;
    else if (e.type === 'staff_role_changed') c.chg++; else if (/^committee_/.test(e.type)) c.cmt++;
    else if (e.type === 'office_hidden') c.hid++; else if (e.type === 'office_visible') c.vis++; else c.mem++;
  });
  const parts = [];
  if (c.add) parts.push('보좌진 추가 ' + c.add); if (c.rem) parts.push('제외 ' + c.rem); if (c.mov) parts.push('이동 ' + c.mov);
  if (c.chg) parts.push('직급 변경 ' + c.chg); if (c.cmt) parts.push('위원회 변동 ' + c.cmt); if (c.mem) parts.push('의원 정보 변경 ' + c.mem);
  if (c.hid) parts.push('정보 비공개 ' + c.hid); if (c.vis) parts.push('정보 다시 공개 ' + c.vis);
  return parts.join(' · ');
}
function changesHtml() {
  const seen = lsGet(LS_SEEN) || '';
  const label = mode === 'team' ? '팀이 아는 사람 관련만' : '내가 아는 사람 관련만';
  let html = '<section class="changes" id="changes"><div class="chghead"><h2>인력 변동 안내</h2>'
    + '<label class="chk"><input type="checkbox" id="chgKnown"' + (chgOnly ? ' checked' : '') + '> ' + label + '</label></div>'
    + '<p class="hint" style="margin:0 0 12px">' + (meta.updatedAt ? '마지막 갱신 ' + esc(fmtTime(meta.updatedAt)) + '. ' : '')
    + '매일 새벽 2시~3시 사이 전날과 비교해 달라진 점을 기록합니다.' + (meta.compareTo ? ' (기준 데이터 ' + esc(meta.compareTo.slice(0, 16).replace('T', ' ')) + ')' : '') + '</p>';
  let shownDays = 0;
  // 변동 기록은 무기한 보관하지만, 안내 화면은 최근 1년만 보여 준다 (오래된 기록은 경력 조회에서 씀)
  const d0 = new Date(); d0.setFullYear(d0.getFullYear() - 1);
  const since = d0.getFullYear() + '-' + String(d0.getMonth() + 1).padStart(2, '0') + '-' + String(d0.getDate()).padStart(2, '0');
  changes.forEach((day, i) => {
    if (day.date < since) return;
    const evs = groupCommittees(day.events).filter((e) => !chgOnly || evKeys(e).some(isKnown));
    if (!evs.length) return;
    shownDays++;
    const isNew = day.date > seen;
    html += '<details class="day"' + (shownDays === 1 || isNew ? ' open' : '') + '><summary><span class="date">' + esc(day.date) + '</span>'
      + '<span class="sum">' + esc(daySummary(evs)) + '</span>' + (isNew ? '<span class="chip known">새 변동</span>' : '') + '</summary><ul class="evlist">'
      + evs.map((e) => {
        const [tag, tx] = evView(e), k = evKeys(e).some(isKnown);
        return '<li class="ev' + (k ? ' known' : '') + '"><span class="tag">' + tag + '</span><span class="tx">' + (k ? '★ ' : '') + tx + '</span></li>';
      }).join('') + '</ul></details>';
  });
  if (!shownDays) {
    html += '<div class="empty-state">' + (chgOnly ? '아는 사람과 관련된 변동이 없습니다.'
      : meta.updatedAt ? '아직 기록된 변동이 없습니다. 내일부터 어제와 달라진 점이 여기에 표시됩니다.' : '첫 갱신 후 변동 내역이 여기에 표시됩니다.') + '</div>';
  }
  return html + '</section>';
}
/* ---------- 내가 아는 사람 변동 알림 (첫 화면 맨 위) ---------- */
// 내가 ★ 표시한 의원·보좌진이 이동·제외·직급 변경 등으로 달라지면, '확인'을 누를 때까지 첫 화면 위에 알려 준다.
// 확인한 날짜는 계정(로그인 안 했으면 이 브라우저)별로 이 브라우저에 기억한다. 처음에는 최근 14일 치를 보여 준다.
const kseenKey = () => 'af-kseen-' + (me ? me.uid : 'local');
function knownAlerts() {
  if (!myMarks.size || !changes.length) return [];
  let since = lsGet(kseenKey());
  if (!since) { const d = new Date(Date.now() - 14 * 864e5); since = d.toISOString().slice(0, 10); }
  const out = [];
  changes.forEach((day) => { if (day.date > since) groupCommittees(day.events).forEach((e) => { if (evKeys(e).some((k) => myMarks.has(k))) out.push({ date: day.date, e }); }); });
  return out;
}
const ICON_BELL = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M8 1.2a1 1 0 0 1 1 1v.5a4.3 4.3 0 0 1 3.3 4.2v2.7l1.2 1.7a.6.6 0 0 1-.5 1H3a.6.6 0 0 1-.5-1l1.2-1.7V6.9A4.3 4.3 0 0 1 7 2.7v-.5a1 1 0 0 1 1-1zM6.3 13.4h3.4a1.7 1.7 0 0 1-3.4 0z"/></svg>';
function alertHtml() {
  const list = knownAlerts(); if (!list.length) return '';
  const cap = 5;
  return '<section class="kalert" aria-live="polite"><div class="kahead"><span class="kaicon">' + ICON_BELL + '</span><b>내가 아는 사람 변동 ' + list.length + '건</b>'
    + '<button type="button" class="btn small" data-kseen="1">확인</button></div><ul class="kalist">'
    + list.slice(0, cap).map((x) => { const [tag, tx] = evView(x.e); return '<li><span class="kadate">' + esc(x.date.slice(5).replace('-', '.')) + '</span><span class="tag">' + tag + '</span><span class="tx">' + tx + '</span></li>'; }).join('')
    + '</ul>' + (list.length > cap ? '<button type="button" class="kamore" data-openchg="1">외 ' + (list.length - cap) + '건 더 · 변동 안내에서 보기</button>' : '') + '</section>';
}
/* 변동 안내로 이동: 명단 맨 아래(휴대폰은 2만px 넘게)라 부드럽게 길게 내려가면 도중에 멈출 수 있어 바로 이동한다 */
function goChanges() { const el = document.getElementById('changes'); if (el) el.scrollIntoView({ block: 'start' }); }
let observer = null;
function watchChanges() {
  if (observer) { observer.disconnect(); observer = null; }
  const el = document.getElementById('changes');
  if (!el || !changes.length || !('IntersectionObserver' in window)) return;
  observer = new IntersectionObserver((entries) => {
    if (entries.some((x) => x.isIntersecting && x.intersectionRatio >= 0.3)) { lsSet(LS_SEEN, changes[0].date); observer.disconnect(); }
  }, { threshold: [0.3] });
  observer.observe(el);
}

/* ---------- 라우팅·이벤트 ---------- */
function render(keep) {
  document.body.classList.toggle('guest', !me);
  if (!me) {
    $('#chgLink').hidden = true;
    if (CFG.SUPABASE_URL && !inited && !sbFailed) { $('#view').innerHTML = '<p class="hint" style="text-align:center;margin:48px 0">불러오는 중…</p>'; return; }
    $('#view').innerHTML = '<section class="gate"><img src="apple-touch-icon.png" alt="" width="64" height="64"><h2>팀원 전용 서비스입니다</h2>'
      + '<p>국회의원·보좌진 명단과 팀 기록은 로그인한 팀원만 볼 수 있어요.</p>'
      + (sb ? '<button type="button" class="btn primary" id="gateLogin">로그인</button><p class="hint">계정이 없으면 관리자에게 초대를 요청하세요.</p>'
            : '<p class="hint">로그인 기능에 연결하지 못했습니다. 잠시 후 다시 열어 주세요.</p>') + '</section>';
    return;
  }
  const h = location.hash.slice(1);
  let m = null;
  if (h.indexOf('m-') === 0) { const id = h.slice(2); m = memberById[id] || null; }
  $('#chgLink').hidden = !!m; // 변동 안내는 첫 페이지에서만
  if (h === 'admin' && adminMode()) renderStats(keep === true); else if (m) renderMember(m, keep === true); else renderHome();
  syncChgBtn();
}
function syncChgBtn() {
  $('#chgLink').setAttribute('aria-expanded', showChanges ? 'true' : 'false');
  $('#chgArrow').textContent = showChanges ? '▴' : '▾';
}
function toList() { if (location.hash) location.hash = ''; else render(); }

// '변동 안내' 버튼: 누르면 인력 변동 안내가 나타나고, 다시 누르면 숨겨진다 (보고 싶을 때만 보기)
$('#chgLink').addEventListener('click', () => {
  showChanges = !showChanges; render(true);
  if (showChanges) { goChanges(); }
});
// 제목을 누르면 어디서든 메인 화면으로 (검색어·필터도 처음 상태로)
$('#homeLink').addEventListener('click', (e) => {
  e.preventDefault();
  query = ''; lastQuery = ''; party = ''; committee = ''; showChanges = false;
  $('#q').value = ''; $('#party').value = ''; $('#committee').value = ''; $('#onlyKnown').checked = false;
  if (location.hash) location.hash = ''; else render();
  window.scrollTo(0, 0);
});
$('#q').addEventListener('input', (e) => { query = e.target.value; lastQuery = query; toList(); });
$('#party').addEventListener('change', (e) => { party = e.target.value; toList(); });
$('#committee').addEventListener('change', (e) => { committee = e.target.value; toList(); });
$('#onlyKnown').addEventListener('change', () => toList());
$('#mPersonal').addEventListener('click', () => setMode('personal'));
$('#mTeam').addEventListener('click', () => setMode('team'));
$('#authBtn').addEventListener('click', () => { authOpen = !authOpen; if (!authOpen) authMsg = ''; renderAuth(); });
$('#authpanel').addEventListener('submit', (e) => {
  e.preventDefault();
  if (e.target.id === 'loginForm') signInPassword($('#email').value.trim(), $('#password').value);
  else if (e.target.id === 'nameForm') saveName($('#nameIn').value.trim());
  else if (e.target.id === 'pwForm') changePassword($('#newPw').value);
});
$('#authpanel').addEventListener('change', async (e) => {
  const t = e.target;
  if (t.id === 'adminOn' && isAdmin()) { adminOn = t.checked; if (!adminOn && location.hash === '#admin') location.hash = ''; lsSet('af-admin-on-' + me.uid, adminOn ? '1' : '0'); setStatus(adminOn ? '관리자 모드를 켰습니다.' : '관리자 모드를 껐습니다.'); render(true); renderAuth(); return; }
  if (t.id === 'csvFile' && t.files && t.files[0]) {
    try {
      importState = buildImport(decodeCsv(await t.files[0].arrayBuffer()));
      if (importState.rows) importState.mark = true;
    } catch (err) { importState = { error: '파일을 읽지 못했습니다. (' + (err && err.message) + ')' }; }
    authMsg = ''; renderAuth(); return;
  }
  if (t.getAttribute && t.getAttribute('data-imp') != null && importState && importState.rows) { const r = importState.rows[+t.getAttribute('data-imp')]; r.sel = t.checked; if (!r.sel) r.upd = false; renderAuth(); return; }
  if (t.getAttribute && t.getAttribute('data-upd') != null && importState && importState.rows) { importState.rows[+t.getAttribute('data-upd')].upd = t.checked; return; }
  if (t.id === 'impMark' && importState) { importState.mark = t.checked; }
});
$('#authpanel').addEventListener('click', async (e) => {
  if (e.target.closest('[data-closeauth]')) { authOpen = false; renderAuth(); return; }
  if (e.target.id === 'exportCsv') { exportCsv(); return; }
  if (e.target.id === 'exportTm') { exportTeamMemos(); return; }   // 링크 이동은 그대로, 패널만 닫는다
  if (e.target.id === 'impGo') { runImport(); return; }
  if (e.target.id === 'impCancel') { importState = null; renderAuth(); return; }
  if (e.target.id === 'sendLink') {
    const email = $('#email').value.trim();
    if (!email) { authMsg = '위의 이메일 칸에 이메일을 먼저 입력하세요.'; renderAuth(); return; }
    signIn(email); return;
  }
  if (e.target.id !== 'logout') return;
  await sb.auth.signOut(); authOpen = false; authMsg = ''; await onSession(null);
});
$('#view').addEventListener('input', (e) => {
  const t = e.target;
  if (t.classList && t.classList.contains('memo')) setMemo(t.getAttribute('data-memo'), t.value);
  if (t.id === 'chgKnown') { chgOnly = t.checked; render(true); }
});
$('#view').addEventListener('change', (e) => { if (e.target.id === 'chgKnown') { chgOnly = e.target.checked; render(true); } });
$('#view').addEventListener('submit', (e) => {
  const f = e.target.closest('[data-phone-form]'); if (!f) return;
  e.preventDefault(); savePhone(f.getAttribute('data-phone-form'), f.querySelector('input').value);
});
$('#view').addEventListener('click', (e) => {
  if (e.target.id === 'gateLogin') { authOpen = true; authMsg = ''; renderAuth(); window.scrollTo(0, 0); const f = document.querySelector('#authpanel input'); if (f) f.focus(); return; }
  const tmt = e.target.closest('[data-tm-toggle]');
  if (tmt) { const c = tmt.getAttribute('data-tm-toggle'); if (tmOpen.has(c)) { tmOpen.delete(c); tmOpen.add('closed:' + c); if (tmEdit && tmEdit.code === c) tmEdit = null; } else { tmOpen.add(c); tmOpen.delete('closed:' + c); } render(true); return; }
  const tmn = e.target.closest('[data-tm-new]');
  if (tmn) { tmEdit = { code: tmn.getAttribute('data-tm-new'), id: 0 }; render(true); const a = $('#tmAgenda'); if (a) a.focus(); return; }
  const tme = e.target.closest('[data-tm-edit]');
  if (tme) { const id = +tme.getAttribute('data-tm-edit'); const r = [].concat(...Object.values(teamMemos)).find((x) => x.id === id); if (r) { tmEdit = { code: r.member_code, id }; render(true); } return; }
  if (e.target.closest('[data-tm-cancel]')) { tmEdit = null; render(true); return; }
  const tms = e.target.closest('[data-tm-save]');
  if (tms) { tmSave(+tms.getAttribute('data-tm-save')); return; }
  const tmd = e.target.closest('[data-tm-del]');
  if (tmd) { tmDelete(+tmd.getAttribute('data-tm-del')); return; }
  const db = e.target.closest('[data-dist]');
  if (db) { const p = document.getElementById('distpanel'); if (p) { const open = p.hidden; p.hidden = !open; db.setAttribute('aria-expanded', open ? 'true' : 'false'); } return; }
  if (e.target.closest('[data-kseen]')) { if (changes.length) lsSet(kseenKey(), changes[0].date); render(true); return; }
  if (e.target.closest('[data-openchg]')) {
    if (changes.length) lsSet(kseenKey(), changes[0].date);
    showChanges = true; chgOnly = true; render(true);
    goChanges(); return;
  }
  const pe = e.target.closest('[data-phone-edit]');
  if (pe) { editPhoneKey = pe.getAttribute('data-phone-edit'); render(true); const i = document.querySelector('.phoneedit input'); if (i) { i.focus({ preventScroll: true }); i.select(); } return; }
  if (e.target.closest('[data-phone-cancel]')) { editPhoneKey = ''; render(true); return; }
  const su = e.target.closest('[data-stat-user]');
  if (su && !e.target.closest('a')) { const id = su.getAttribute('data-stat-user'); statUser = statUser === id ? '' : id; statTab = 'solo'; render(true);
    const d = document.querySelector('.statdet'); if (d && statUser) d.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
  const stb = e.target.closest('[data-stat-tab]');
  if (stb) { statTab = stb.getAttribute('data-stat-tab'); render(true); return; }
  const lr = e.target.closest('[data-link-ret]');
  if (lr) { e.preventDefault(); const [a, b] = lr.getAttribute('data-link-ret').split('|'); linkReturn(a, b); return; }
  const so = e.target.closest('[data-sort]');
  if (so) { statSort = so.getAttribute('data-sort'); render(true); return; }
  const pd = e.target.closest('[data-phone-del]');
  if (pd) { const k = pd.getAttribute('data-phone-del'); if (window.confirm('이 전화번호를 지울까요? 등록 기록도 함께 지워집니다.')) savePhone(k, ''); return; }
  const md = e.target.closest('[data-mark-del]');
  if (md) { e.preventDefault(); const [k, uid] = md.getAttribute('data-mark-del').split('|'); adminDelete('marks', k, uid, (profiles[uid] || '팀원') + ' 님의 ★ 표시를'); return; }
  const rd = e.target.closest('[data-reg-del]');
  if (rd) { e.preventDefault(); const [k, uid] = rd.getAttribute('data-reg-del').split('|'); adminDelete('phone_regs', k, uid, (profiles[uid] || '팀원') + ' 님의 번호 등록 기록을'); return; }
  const kb = e.target.closest('[data-known]');
  if (kb) {
    e.preventDefault(); const key = kb.getAttribute('data-known'); toggleMine(key); render(true);
    if (myMarks.has(key)) {
      const inp = document.querySelector('.memo[data-memo="' + (window.CSS && CSS.escape ? CSS.escape(key) : key) + '"]');
      if (inp) inp.focus({ preventScroll: true });
    }
    return;
  }
  const b = e.target.closest('[data-search]'); if (!b) return;
  query = b.getAttribute('data-search'); lastQuery = query; $('#q').value = query;
  if (location.hash) location.hash = ''; else render();
  window.scrollTo(0, 0);
});
window.addEventListener('hashchange', () => render());

/* ---------- 시작 ---------- */
(async function init() {
  useLocalCache(); rebuildKmap(); applyModeUi(); renderAuth();
  await loadData();
  { const ops = planMoves(myMarks); if (ops.length) { applyMoves(ops, myMarks, myMemos); cacheWrite(); rebuildKmap(); } }
  if (mode === 'team') mode = 'personal'; // 로그인 확인 전에는 개인 모드로 시작
  applyModeUi(); render();
  if (CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY && window.supabase && window.supabase.createClient) {
    try {
      const url = String(CFG.SUPABASE_URL).trim().replace(/\/(auth|rest)\/v1.*$/i, '').replace(/\/+$/, '');
      if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|com)$/i.test(url)) {
        setStatus('config.js의 SUPABASE_URL 형식이 이상합니다. https://프로젝트이름.supabase.co 형태여야 합니다. (현재 값: ' + url + ')', true);
      }
      sb = window.supabase.createClient(url, String(CFG.SUPABASE_ANON_KEY).trim(), { auth: { flowType: 'pkce', persistSession: true, detectSessionInUrl: true } });
      await initAuth();
      if (lsGet(LS_MODE) === 'team' && me) setMode('team');
    } catch (e) { sb = null; sbFailed = true; setStatus('팀 기능에 연결하지 못했습니다: ' + e.message, true); render(); }
  }
  renderAuth();
  setInterval(pollTeam, 60000);
  document.addEventListener('visibilitychange', pollTeam);
})();
})();

/* ---------- 새 버전 알림 ----------
   홈 화면에 추가한 앱은 새로고침 버튼이 없고 예전 화면을 오래 들고 있다.
   화면으로 돌아올 때와 10분마다 index.html 의 app.js?v= 값을 확인해서, 지금 돌고 있는 버전과 다르면 안내 띠를 띄운다. */
(function () {
  const cur = (() => { try { return new URL(document.currentScript.src).searchParams.get('v') || ''; } catch (e) { return ''; } })();
  if (!cur) return;
  // 새로고침용으로 붙인 ?r= 는 주소창에서 지운다
  if (/[?&]r=\d+/.test(location.search)) { try { history.replaceState(null, '', location.pathname + location.hash); } catch (e) { /* 무시 */ } }
  let shown = false, last = 0;
  async function check() {
    if (shown || document.visibilityState !== 'visible' || Date.now() - last < 60000) return;
    last = Date.now();
    try {
      const r = await fetch('index.html?_=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) return;
      const m = (await r.text()).match(/app\.js\?v=([\w.-]+)/);
      if (m && m[1] !== cur) show();
    } catch (e) { /* 오프라인 등: 다음에 다시 */ }
  }
  function show() {
    shown = true;
    const bar = document.createElement('div');
    bar.className = 'updbar'; bar.setAttribute('role', 'status');
    bar.innerHTML = '<span>새 버전이 나왔어요</span><button type="button" class="btn primary" id="updGo">새로고침</button><button type="button" class="updx" id="updX" aria-label="닫기">×</button>';
    document.body.appendChild(bar);
    bar.querySelector('#updGo').addEventListener('click', () => { location.replace(location.pathname + '?r=' + Date.now() + location.hash); });
    bar.querySelector('#updX').addEventListener('click', () => { bar.remove(); });
  }
  document.addEventListener('visibilitychange', check);
  setInterval(check, 600000);
  setTimeout(check, 5000);
})();
