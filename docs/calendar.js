/* 네트워크 일정표: 앱과 같은 로그인(Supabase)과 같은 명단(Supabase roster_files 의 members)을 쓴다.
   일정은 public.meetings 표(supabase/meetings.sql)에 저장된다.
   개인 모드는 내 일정만, 팀 모드는 팀원 일정까지 보여 준다. 고치고 지우는 건 쓴 사람만. */
(function () {
'use strict';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CFG = window.APP_CONFIG || {};
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* 저장 불가 환경 */ } };
const idOf = (code) => String(code || '').replace(/[^A-Za-z0-9]/g, '');
const ROLES = ['보좌관', '비서관', '비서'];
const ROLE_LABEL = { '비서관': '선임비서관', '비서': '비서관' };   // 앱과 같은 직책 표기
const rl = (r) => ROLE_LABEL[r] || r;
const PARTY = { '더불어민주당': ['pty-dp', 'var(--dp-bg)'], '국민의힘': ['pty-ppp', 'var(--ppp-bg)'], '조국혁신당': ['pty-rk', 'var(--rk-bg)'], '개혁신당': ['pty-rf', 'var(--rf-bg)'] };
const EXT = '_ext';   // 국회 외부 사람 묶음 (offices 안에 c:'_ext' 로 저장, 사람 키는 'x:이름|소속')
const xKey = (n, r) => 'x:' + n + (r ? '|' + r : '');
const pty = (p) => (p ? '<span class="pty ' + ((PARTY[p] || [''])[0]) + '">' + esc(p) + '</span>' : '');
const WD = '일월화수목금토';

/* ---------- 공휴일 ----------
   data/holidays.json(매일 새벽 한국천문연구원 특일 정보로 갱신)을 읽어 덮어쓴다. 아래는 파일을 못 읽을 때 쓰는 기본값. */
let HOL_LIST = [
  ['2026-12-25', '성탄절'],
  ['2027-01-01', '신정'], ['2027-02-06', '설날 연휴'], ['2027-02-07', '설날'], ['2027-02-08', '설날 연휴'], ['2027-02-09', '대체공휴일', '설날'],
  ['2027-03-01', '삼일절'], ['2027-05-01', '노동절'], ['2027-05-03', '대체공휴일', '노동절'], ['2027-05-05', '어린이날'], ['2027-05-13', '부처님오신날'],
  ['2027-06-06', '현충일'], ['2027-07-17', '제헌절'], ['2027-07-19', '대체공휴일', '제헌절'], ['2027-08-15', '광복절'], ['2027-08-16', '대체공휴일', '광복절'],
  ['2027-09-14', '추석 연휴'], ['2027-09-15', '추석'], ['2027-09-16', '추석 연휴'], ['2027-10-03', '개천절'], ['2027-10-04', '대체공휴일', '개천절'],
  ['2027-10-09', '한글날'], ['2027-10-11', '대체공휴일', '한글날'], ['2027-12-25', '성탄절'], ['2027-12-27', '대체공휴일', '성탄절'],
];
const holWait = (y) => (y > new Date().getFullYear() ? y + '년 공휴일은 아직 발표 전이에요. 정부가 발표하면(보통 전년도 6월 말) 매일 새벽 갱신 때 자동으로 들어와요.' : y + '년 공휴일 자료를 아직 받아 오지 못했어요. 매일 새벽 갱신 때 들어와요.');
const holName = (h) => (h[2] ? h[2] + ' 대체공휴일' : h[1]);
const holShort = (h) => (h[2] ? '대체(' + h[2] + ')' : h[1]);
let HOL = {}, HOLS = [], HOL_YEARS = new Set(['2027']), holUpdated = '';
let CH = [], chOk = true;   // 팀이 직접 추가한 휴일 (custom_holidays 표): 모든 팀원에게 빨간 날로 보인다
/* HOLS: 공식 + 직접 추가 목록(목록 화면용). HOL[날짜]: 그날 표시용 한 줄(여러 개면 이름을 합침). 직접 추가는 4번째 값에 원본 행 */
function indexHol() {
  HOLS = HOL_LIST.concat(CH.map((c) => [c.hol_date, c.name, '', c])).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : (a[3] ? 1 : 0) - (b[3] ? 1 : 0)));
  const g = {}; HOLS.forEach((h) => { (g[h[0]] = g[h[0]] || []).push(h); });
  HOL = {}; Object.keys(g).forEach((k) => { HOL[k] = g[k].length === 1 ? g[k][0] : [k, g[k].map(holName).join(' · ')]; });
}
indexHol();
function applyHolidays(j) {
  const ys = j && j.years ? Object.keys(j.years) : [];
  if (!ys.length) return;
  HOL_LIST = HOL_LIST.filter((h) => ys.indexOf(h[0].slice(0, 4)) < 0);
  ys.forEach((y) => { (j.years[y] || []).forEach((r) => { if (Array.isArray(r) && /^\d{4}-\d{2}-\d{2}$/.test(r[0])) HOL_LIST.push([String(r[0]), String(r[1] || ''), r[2] ? String(r[2]) : undefined].filter((x) => x !== undefined)); }); HOL_YEARS.add(y); });
  HOL_LIST.sort((a, b) => (a[0] < b[0] ? -1 : 1)); indexHol();
  holUpdated = j.updatedAt ? String(j.updatedAt).slice(0, 10).replace(/-/g, '.') : '';
}

/* ---------- 날짜 ---------- */
const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => y + '-' + pad(m) + '-' + pad(d);
const parts = (k) => k.split('-').map(Number);
const wk = (k) => { const [y, m, d] = parts(k); return new Date(y, m - 1, d).getDay(); };
const dim = (y, m) => new Date(y, m, 0).getDate();
const lbl = (k) => { const [, m, d] = parts(k); return m + '월 ' + d + '일 (' + WD[wk(k)] + ')'; };
const md = (k) => { const [, m, d] = parts(k); return m + '.' + d; };
const addDays = (k, n) => { const [y, m, d] = parts(k), t = new Date(y, m - 1, d + n); return ymd(t.getFullYear(), t.getMonth() + 1, t.getDate()); };
const todayK = () => { const t = new Date(); return ymd(t.getFullYear(), t.getMonth() + 1, t.getDate()); };

/* ---------- 상태 ---------- */
let sb = null, me = null, profiles = {}, EV = [], tableOk = true, busy = false;
let RM = {}, members = [];
let mode = lsGet('af-mode') === 'team' ? 'team' : 'personal';
const t0 = todayK(), [ty, tm] = parts(t0);
// 앱 의원실 화면의 날짜 링크(calendar.html?d=YYYY-MM-DD)로 들어오면 그날을 연다
const qd = (() => { try { const d = new URLSearchParams(location.search).get('d') || ''; return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : ''; } catch (e) { return ''; } })();
const VIEWS = ['month', 'week', 'year', 'holidays', 'people'];
const S = { form: false, printing: false, view: 'month', y: qd ? parts(qd)[0] : ty, m: qd ? parts(qd)[1] : tm, sel: qd || t0, draft: {}, edit: null, nq: '' };
let lastDel = null, toastTimer = 0;
const app = $('#app');

const modeEv = () => (mode === 'team' ? EV : EV.filter((e) => e.user_id === me.uid));
/* ---------- 정당 필터: 일정에 들어간 의원실의 정당(두 당 외는 기타정당)과 국회 외부. 일정이 있는 것만 보인다 ---------- */
const CSHORT = { dp: '민주당', ppp: '국힘', etc: '기타', ext: '외부' };   // 휴대폰 필터 단추용 짧은 이름
const CATS = [['dp', '더불어민주당', 'var(--dp-bg)', 'var(--dp-fg)'], ['ppp', '국민의힘', 'var(--ppp-bg)', 'var(--ppp-fg)'], ['etc', '기타정당', '#6B7280', '#fff'], ['ext', '국회 외부', 'var(--ink)', 'var(--bg)']];
const catOf = (o) => { if (o.c === EXT) return 'ext'; const p = partyOf(o.c) || o.p || ''; return p === '더불어민주당' ? 'dp' : p === '국민의힘' ? 'ppp' : 'etc'; };
const evCats = (e) => new Set((e.offices || []).map(catOf));
const PF = new Set((lsGet('cal-pf') || '').split(',').filter((c) => CATS.some((x) => x[0] === c)));
const savePF = () => { lsSet('cal-pf', [...PF].join(',')); lsSet('cal-af', [...AF].join(',')); };
/* 참석자 필터: 일정에 체크한 대표님·담당님. 정당 필터와 함께 고르면 둘 다 맞는 일정만 */
const ATT = [['ceo', '대표님', '#7A4B00'], ['head', '담당님', '#5B3E96']];
const AF = new Set((lsGet('cal-af') || '').split(',').filter((c) => ATT.some((x) => x[0] === c)));
// 휴대폰에는 참석자 필터가 없다: 저장돼 있던 선택이 안 보이는 채로 걸리지 않게 무시한다
const PHONE = window.matchMedia('(max-width:640px)');
// 달력과 일정 목록이 위아래로 쌓이는 폭: 입력 칸은 늘 펼쳐 두지 않고 '+ 추가'·✎ 를 누를 때만 창(sheet)으로 띄운다
const STACK = window.matchMedia('(max-width:959px)');
const useAF = () => AF.size > 0 && !PHONE.matches;
const attOf = (e) => e.attend || [];
const attTags = (e) => ATT.filter((a) => attOf(e).includes(a[0])).map((a) => '<span class="att att-' + a[0] + '">' + a[1] + '</span>').join('');
const anyF = () => PF.size > 0 || useAF();
const clearF = () => { PF.clear(); AF.clear(); savePF(); };
const passEv = (e) => (!PF.size || [...evCats(e)].some((c) => PF.has(c))) && (!useAF() || attOf(e).some((c) => AF.has(c)));
const passOff = (o) => !PF.size || PF.has(catOf(o));
const visible = () => modeEv().filter(passEv);
function catCounts(met) { const n = {}; modeEv().filter((e) => !met || metDone(e)).forEach((e) => [...evCats(e), ...attOf(e)].forEach((c) => { n[c] = (n[c] || 0) + 1; })); return n; }
/* 일정이 없어진 분류는 고른 필터에서도 뺀다. 달력을 그리기 전에 불러야 한다 */
function prunePF() { const n = catCounts(); let ch = false; [PF, AF].forEach((F) => [...F].forEach((c) => { if (!n[c]) { F.delete(c); ch = true; } })); if (ch) savePF(); }
function filterBar(off) {
  const n = catCounts(S.view === 'people'), shown = CATS.filter((c) => n[c[0]] || PF.has(c[0])), at = PHONE.matches ? [] : ATT.filter((c) => n[c[0]] || AF.has(c[0]));
  if (!shown.length && !at.length) return '';
  const dis = off ? ' disabled' : '';   // 공휴일 탭에서는 쓸 일이 없어 흐리게만 (없애면 휴대폰에서 탭 줄이 움직인다)
  return '<div class="pf" role="group" aria-label="일정 필터"><button type="button" data-pf=""' + dis + ' aria-pressed="' + !anyF() + '">전체</button>'
    + shown.map((c) => '<button type="button" data-pf="' + c[0] + '"' + dis + ' aria-pressed="' + PF.has(c[0]) + '" style="--k:' + c[2] + ';--kf:' + c[3] + '" aria-label="' + c[1] + ' ' + n[c[0]] + '건"><i></i><span class="fl">' + c[1] + '</span><span class="fs">' + CSHORT[c[0]] + '</span><small>' + (n[c[0]] || 0) + '</small></button>').join('')
    + (at.length ? '<span class="pfa">' + at.map((c) => '<button type="button" data-af="' + c[0] + '"' + dis + ' aria-pressed="' + AF.has(c[0]) + '" style="--k:' + c[2] + ';--kf:#fff" aria-label="' + c[1] + ' 참석 ' + n[c[0]] + '건">' + c[1] + '<small>' + (n[c[0]] || 0) + '</small></button>').join('') + '</span>' : '') + '</div>';
}
const pfLabel = () => [CATS.filter((c) => PF.has(c[0])).map((c) => c[1]).join('·'), useAF() ? ATT.filter((c) => AF.has(c[0])).map((c) => c[1]).join('·') + ' 참석' : ''].filter(Boolean).join(' · ') + ' 일정만';
const evOn = (k) => visible().filter((e) => e.meet_date === k).sort((a, b) => (a.meet_time || '99').localeCompare(b.meet_time || '99'));
const mine = (e) => !!me && e.user_id === me.uid;
const whoName = (uid) => (me && uid === me.uid ? '나' : profiles[uid] || '팀원');
const partyOf = (c) => (RM[c] ? RM[c].party : '');
// 달력 칸에 대표로 보일 의원실: 필터를 골랐으면 그 분류를 먼저
const offsBy = (e) => { const a = e.offices || []; return a.filter(passOff).concat(a.filter((o) => !passOff(o))); };
const dotC = (e) => { const o = offsBy(e)[0], p = o && PARTY[partyOf(o.c) || o.p]; return p ? p[1] : 'var(--ink)'; };
/* 달력 칸 글씨는 의원실은 의원 이름, 국회 외부는 회사·조직명을 붙인다(보좌진·외부 사람 이름은 제외): '강승규 면담', '삼성전자 조찬', 여럿이면 '강승규 외 1 면담'. 제목에 이미 이름이 있으면 그대로 */
function evLabel(e, all) {
  const ns = [...new Set(offsBy(e).flatMap((o) => (o.c === EXT ? (o.met || []).map((p) => (p.r || '').trim()).filter(Boolean) : [o.n])))], t = e.title || '';
  if (!ns.length || t.includes(ns[0])) return t;
  return (all ? ns.join(', ') : ns[0] + (ns.length > 1 ? ' 외 ' + (ns.length - 1) : '')) + ' ' + t;
}
function setStatus(t, err) { const s = $('#status'); s.textContent = t || ''; s.className = 'status' + (err ? ' err' : ''); }

/* ---------- 인쇄 (A4 가로 한 장) ---------- */
const PRINT_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M4 1.5h8v3.25H4zM2.75 5.75h10.5A1.75 1.75 0 0 1 15 7.5v4.25h-2.5V14.5h-9v-2.75H1V7.5a1.75 1.75 0 0 1 1.75-1.75zM5 10v3h6v-3zm7.25-2.75a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5z"/></svg>';
const pad2 = (t) => (t < 10 ? '0' : '') + t;
function printHead(title) {
  const t = new Date();
  return '<div class="ptitle"><b>' + esc(title) + '</b><span>' + (mode === 'team' ? '팀 전체 일정' : esc(profiles[me.uid] || '내') + ' 일정') + (anyF() ? ' · ' + esc(pfLabel()) : '') + ' · 출력 ' + t.getFullYear() + '.' + (t.getMonth() + 1) + '.' + t.getDate() + ' ' + pad2(t.getHours()) + ':' + pad2(t.getMinutes()) + '</span></div>';
}
function doPrint() { S.printing = true; render(); setTimeout(() => { try { window.print(); } catch (e) { /* 인쇄 불가 환경 */ } }, 60); }
window.addEventListener('beforeprint', () => { if (!S.printing && me && (S.view === 'month' || S.view === 'week')) { S.printing = true; render(); } });
window.addEventListener('afterprint', () => { if (S.printing) { S.printing = false; render(); } });

/* ---------- 월간 ---------- */
function month() {
  const { y, m } = S, f = new Date(y, m - 1, 1).getDay(), n = dim(y, m), tk = todayK();
  let cells = '';
  for (let i = 0; i < f; i++) cells += '<div class="c x"></div>';
  for (let d = 1; d <= n; d++) {
    const k = ymd(y, m, d), h = HOL[k], w = wk(k), es = evOn(k);
    const cls = ['c', w === 0 && 'sun', w === 6 && 'sat', h && 'hol', k === tk && 'today', S.sel === k && 'sel'].filter(Boolean).join(' ');
    const chips = S.printing
      ? es.map((e) => '<span class="ch pr" style="--k:' + dotC(e) + '"><i></i><b>' + (e.meet_time ? '<em>' + esc(e.meet_time) + '</em> ' : '') + esc(evLabel(e, true))
        + (mode === 'team' && !mine(e) ? ' <small>(' + esc(whoName(e.user_id)) + ')</small>' : '') + '</b></span>').join('')
      : es.slice(0, 2).map((e) => '<span class="ch' + (mine(e) ? '' : ' o') + '" style="--k:' + dotC(e) + '" title="' + esc(evLabel(e, true)) + '"><i></i><b>' + esc(evLabel(e)) + '</b></span>').join('')
        + (es.length > 2 ? '<span class="more">+' + (es.length - 2) + '</span>' : '');
    cells += '<button class="' + cls + '" data-d="' + k + '" aria-label="' + lbl(k) + (h ? ' ' + esc(h[1]) : '') + (es.length ? ' 일정 ' + es.length + '건' : '') + '"><span class="n">' + d + '</span>'
      + (h ? '<span class="hn">' + esc(holShort(h)) + '</span>' : '') + '<span class="ev">' + chips + '</span></button>';
  }
  for (let i = 0; i < (7 - (f + n) % 7) % 7; i++) cells += '<div class="c x"></div>';
  const mh = HOLS.filter((h) => h[0].slice(0, 7) === y + '-' + pad(m));
  return '<div class="mv"><section class="cal">' + printHead(y + '년 ' + m + '월 일정표')
    + '<div class="nav"><button class="ib" data-step="-1" aria-label="이전 달">‹</button><h2>' + m + '월<small>' + y + '</small></h2>'
    + (S.y === ty && S.m === tm ? '' : '<button class="tb" data-today="1">오늘</button>') + '<button class="ib" data-step="1" aria-label="다음 달">›</button></div>'
    + '<div class="wd">' + [...WD].map((w) => '<span>' + w + '</span>').join('') + '</div><div class="gr" style="--rows:' + Math.ceil((f + n) / 7) + '">' + cells + '</div></section>'
    + '<aside class="pn">' + day() + '<div class="box"><h4>' + m + '월 공휴일</h4>'
    + (mh.length ? '<ul class="hl">' + mh.map((h) => '<li><span class="d">' + md(h[0]) + ' ' + WD[wk(h[0])] + '</span>' + esc(holName(h)) + (h[3] ? ' <span class="tg cu">직접 추가</span>' : '') + '</li>').join('') + '</ul>' : '<p class="empty" style="margin:0">' + (HOL_YEARS.has(String(y)) ? '이번 달은 공휴일이 없어요.' : holWait(y)) + '</p>')
    + '</div></aside></div>';
}
function evItem(e) {
  const own = mine(e);
  const offs = (e.offices || []).map((o) => {
    const mm = RM[o.c];
    if (o.c === EXT) return '<div class="mo"><div class="mn"><b>국회 외부</b></div>' + ((o.met || []).length ? '<div class="met">' + o.met.map((p) => '<span>' + esc(p.n) + (p.r ? ' <i>' + esc(p.r) + '</i>' : '') + '</span>').join('') + '</div>' : '') + '</div>';
    return '<div class="mo"><div class="mn"><a href="./#m-' + esc(o.c) + '">' + esc(o.n) + ' 의원실</a>' + pty(partyOf(o.c)) + (mm ? '<small>' + esc(mm.district) + '</small>' : '') + '</div>'
      + (o.met && o.met.length ? '<div class="met">' + o.met.map((p) => '<span>' + esc(p.n) + ' <i>' + esc(p.r) + '</i></span>').join('') + '</div>' : '') + '</div>';
  }).join('');
  return '<li class="' + (S.edit === e.id ? 'on' : '') + '"><span class="t">' + esc(e.meet_time || '종일') + '</span><span class="dot" style="--k:' + dotC(e) + ';margin-top:8px"></span>'
    + '<div class="bd"><button type="button" class="b" ' + (own ? 'data-edit="' + e.id + '" aria-label="' + esc(e.title) + ' 고치기"' : 'disabled') + '><div>' + esc(e.title) + attTags(e) + (mode === 'team' ? '<span class="by">' + esc(whoName(e.user_id)) + '</span>' : '') + '</div>'
    + (e.place ? '<small>' + esc(e.place) + '</small>' : '') + '</button>' + offs + '</div>'
    + (own ? '<span class="acts"><button type="button" class="ab" data-edit="' + e.id + '" aria-label="고치기">✎</button><button type="button" class="ab" data-del="' + e.id + '" aria-label="지우기">×</button></span>' : '') + '</li>';
}
function day() {
  const k = S.sel, h = HOL[k], es = evOn(k);
  const list = es.map(evItem).join('');
  return '<div class="box"><div class="dh"><h3>' + lbl(k) + '</h3>' + (tableOk && STACK.matches ? '<button type="button" class="addb" data-add="' + k + '">+ 추가</button>' : '') + '</div>' + (h ? '<span class="badge">' + esc(holName(h)) + '</span>' : '')
    + (es.length ? '<ul class="el">' + list + '</ul>' : '<p class="empty">' + (anyF() && modeEv().some((e) => e.meet_date === k) ? '이날은 고른 필터에 맞는 일정이 없어요.' : mode === 'team' ? '이날 팀 일정이 없어요.' : '이날 내 일정이 없어요.') + '</p>')
    + (tableOk && !STACK.matches ? formHtml() : '')
    + '</div>';
}
function formHtml() {
  const k = S.sel, dr = S.draft || {}, ed = S.edit && EV.find((x) => x.id === S.edit);
  return '<form id="f">' + (ed && !STACK.matches ? '<p class="edh w">일정 고치는 중</p>' : '')
      + '<label class="w">일정<input id="f-title" required maxlength="200" placeholder="예: 오찬 미팅" value="' + esc(dr.title || '') + '"></label>'
      + (ed ? '<label>날짜<input id="f-date" type="date" value="' + esc(dr.date || k) + '"></label>' : '')
      + '<div class="' + (ed ? 'tm' : 'tm w') + '"><span>시간</span>' + timePick(dr.time || '') + '</div>'
      + '<div class="pk">의원실 · 사람<input id="f-q" autocomplete="off" placeholder="' + (members.length ? '의원·보좌진 이름, 지역, 정당으로 찾기' : '명단 불러오는 중…') + '"><ul class="res" id="res"></ul></div>'
      + (dr.offs || []).map(ofcBox).join('')
      + '<div class="w atf" role="group" aria-label="참석"><span>참석</span>' + ATT.map((a) => '<label><input type="checkbox" data-at="' + a[0] + '"' + ((dr.attend || []).includes(a[0]) ? ' checked' : '') + '>' + a[1] + '</label>').join('') + '</div>'
      + '<label class="w">장소 · 메모<input id="f-place" maxlength="200" placeholder="예: 여의도 ○○식당" value="' + esc(dr.place || '') + '"></label>'
      + (ed ? '<button class="go"' + (busy ? ' disabled' : '') + '>고친 내용 저장</button><button type="button" class="cx" data-cancel="1">취소</button>' + (STACK.matches ? '<button type="button" class="dx" data-del="' + ed.id + '">이 일정 지우기</button>' : '')
        : '<button class="go"' + (busy ? ' disabled' : '') + '>' + lbl(k).split(' (')[0] + '에 추가</button>')
      + '</form>';
}
/* 휴대폰용 입력 창 */
function sheet() {
  if (!S.form || !STACK.matches || !tableOk || S.printing) return '';
  const t = S.edit ? '일정 고치기' : lbl(S.sel) + ' 일정 추가';
  return '<div class="sheet" data-shade="1"><div class="shin" role="dialog" aria-modal="true" aria-label="' + t + '"><div class="shh"><h3>' + t + '</h3><button type="button" class="ab" data-cancel="1" aria-label="닫기">×</button></div><div class="shb">' + formHtml() + '</div></div></div>';
}
// 새 일정을 쓰다 닫으면 적던 내용은 남겨 두고(다시 열면 이어 쓰기), 고치던 것은 버린다
function closeForm() {
  if (S.edit || !STACK.matches) { S.edit = null; S.draft = {}; } else syncDraft();
  S.form = false; render();
}
function openForm() {
  $('#toast').hidden = true;
  S.form = true; render();
  if (!S.edit) { const f = $('#f-title'); if (f && !f.value) f.focus({ preventScroll: true }); }
}

/* 시간: 24시간제, 분은 10분 단위 (예전에 넣은 10분 단위가 아닌 값은 그대로 보여 줌) */
function timePick(t) {
  const [hh, mm] = /^\d{2}:\d{2}$/.test(t) ? t.split(':') : ['', '00'];
  const hs = ['<option value=""' + (hh ? '' : ' selected') + '>시간 없음</option>'].concat(Array.from({ length: 24 }, (_, i) => { const v = pad(i); return '<option value="' + v + '"' + (v === hh ? ' selected' : '') + '>' + v + '시</option>'; }));
  const ms = ['00', '10', '20', '30', '40', '50']; if (ms.indexOf(mm) < 0) ms.push(mm); ms.sort();
  return '<div class="tsel"><select id="f-hh" aria-label="시">' + hs.join('') + '</select><select id="f-mm" aria-label="분"' + (hh ? '' : ' disabled') + '>'
    + ms.map((v) => '<option value="' + v + '"' + (v === mm ? ' selected' : '') + '>' + v + '분</option>').join('') + '</select></div>';
}

/* 의원실 찾기 · 만난 사람 체크 */
function search(q) {
  q = q.trim(); if (!q) return '';
  if (!members.length) return '<li class="no">명단 불러오는 중…</li><li><button type="button" class="xadd" data-ext="' + esc(q) + '"><span>“' + esc(q) + '” 국회 외부 사람으로 추가</span></button></li>';
  const hits = [];
  for (const m of members) {
    let why = '';
    if (m.name.includes(q) || (m.district || '').includes(q) || (m.party || '').includes(q)) why = (m.district || '') + (m.office ? ' · ' + m.office : '');
    else for (const r of ROLES) { const f = m.staff[r].find((n) => n.includes(q)); if (f) { why = f + ' ' + rl(r) + ' · ' + (m.district || ''); break; } }
    if (why) hits.push('<li><button type="button" data-pick="' + esc(m.id) + '"><span>' + esc(m.name) + ' 의원실' + pty(m.party) + '</span><small>' + esc(why) + '</small></button></li>');
    if (hits.length >= 8) break;
  }
  return (hits.join('') || '<li class="no">국회 명단에서 찾는 이름이 없어요.</li>')
    + '<li><button type="button" class="xadd" data-ext="' + esc(q) + '"><span>“' + esc(q) + '” 국회 외부 사람으로 추가</span><small>기업·기관·언론 등 국회 밖에서 만난 사람</small></button></li>';
}
function ofcBox(o) {
  if (o.c === EXT) return '<div class="ofc"><h5><span>국회 외부<small>회사·조직명을 적으면 달력에 “삼성전자 면담”처럼 나와요</small></span></h5><div class="xl">'
    + o.met.map((p, i) => '<div class="xr"><b>' + esc(p.n) + '</b><input data-xorg="' + i + '" maxlength="40" placeholder="회사·조직명 (예: 삼성전자)" value="' + esc(p.r || '') + '" aria-label="' + esc(p.n) + ' 소속">'
      + '<button type="button" class="ab" data-xrm="' + i + '" aria-label="' + esc(p.n) + ' 빼기">×</button></div>').join('') + '</div></div>';
  const m = RM[o.c], has = (k) => o.met.some((x) => x.k === k);
  const pill = (k, n, r) => '<label><input type="checkbox" data-o="' + esc(o.c) + '" data-p="' + esc(k) + '" data-n="' + esc(n) + '" data-r="' + esc(r) + '"' + (has(k) ? ' checked' : '') + '>' + esc(n) + '</label>';
  const body = m ? '<div class="pp">' + pill('m:' + m.id, m.name, '의원')
    + ROLES.map((r) => (m.staff[r].length ? '<span class="g">' + rl(r) + '</span>' + m.staff[r].map((n) => pill('s:' + m.id + ':' + n, n, rl(r))).join('') : '')).join('') + '</div>'
    : '<p class="empty" style="margin:6px 0 0">지금 명단에 없는 의원실입니다. 체크했던 사람은 그대로 저장됩니다.</p>';
  return '<div class="ofc"><h5><span>' + esc(o.n) + ' 의원실' + (m ? pty(m.party) + '<small>' + esc(m.district) + ' · ' + esc(m.office) + '</small>' : '') + '</span>'
    + '<button type="button" class="ab" data-rmo="' + esc(o.c) + '" aria-label="이 의원실 빼기">×</button></h5>' + body + '</div>';
}
function syncDraft() {
  const g = (id) => { const x = document.getElementById(id); return x ? x.value : null; };
  const d = S.draft || (S.draft = {});
  ['title', 'place', 'date'].forEach((f) => { const v = g('f-' + f); if (v !== null) d[f] = v; });
  const at = [...document.querySelectorAll('#f [data-at]')]; if (at.length) d.attend = at.filter((x) => x.checked).map((x) => x.dataset.at);
  const hh = g('f-hh'); if (hh !== null) d.time = hh ? hh + ':' + (g('f-mm') || '00') : '';
}

/* ---------- 주간 ---------- */
function week() {
  const st = addDays(S.sel, -wk(S.sel)), days = Array.from({ length: 7 }, (_, i) => addDays(st, i)), tk = todayK(), en = days[6];
  const [, sm, sd] = parts(st), [, em, ed] = parts(en);
  const title = sm + '월 ' + sd + '일 – ' + (em !== sm ? em + '월 ' : '') + ed + '일';
  const cols = days.map((k) => {
    const h = HOL[k], w = wk(k), es = evOn(k), [, , d] = parts(k);
    const cards = es.map((e) => {
      const own = mine(e);
      return '<button type="button" class="we' + (own ? '' : ' o') + (S.edit === e.id ? ' on' : '') + '" style="--k:' + dotC(e) + '" ' + (own ? 'data-edit="' + e.id + '"' : 'data-d="' + k + '"') + '>'
        + '<span class="wt">' + esc(e.meet_time || '종일') + (mode === 'team' ? ' · ' + esc(whoName(e.user_id)) : '') + '</span><b>' + esc(e.title) + attTags(e) + '</b>'
        + (e.offices || []).map((o) => '<span class="wo">' + (o.c === EXT ? '국회 외부' : esc(o.n) + ' 의원실' + pty(partyOf(o.c))) + '</span>'
          + (o.met && o.met.length ? '<span class="wp">' + o.met.map((p) => esc(p.n)).join(', ') + '</span>' : '')).join('')
        + (e.place ? '<span class="wp">' + esc(e.place) + '</span>' : '') + '</button>';
    }).join('');
    const cls = ['wc', w === 0 && 'sun', w === 6 && 'sat', h && 'hol', k === tk && 'today', S.sel === k && 'sel'].filter(Boolean).join(' ');
    return '<div class="' + cls + '"><button type="button" class="wh" data-d="' + k + '" aria-label="' + lbl(k) + '"><span class="wd1">' + WD[w] + '</span><span class="n">' + d + '</span>'
      + (h ? '<span class="hn">' + esc(holShort(h)) + '</span>' : '') + '</button><div class="wl">' + (cards && !STACK.matches ? cards : cards + '<button type="button" class="wadd" data-d="' + k + '" aria-label="' + lbl(k) + ' 일정 추가">+</button>') + '</div></div>';
  }).join('');
  const isThis = days.indexOf(tk) >= 0;
  return '<div class="mv"><section class="cal">' + printHead(parts(st)[0] + '년 ' + title + ' 주간 일정표')
    + '<div class="nav"><button class="ib" data-wstep="-7" aria-label="이전 주">‹</button><h2><span class="tl">' + title + '</span><span class="ts">' + sm + '.' + sd + ' – ' + (em !== sm ? em + '.' : '') + ed + '</span><small>' + parts(st)[0] + '</small></h2>'
    + (isThis ? '' : '<button class="tb" data-today="1">이번 주</button>') + '<button class="ib" data-wstep="7" aria-label="다음 주">›</button></div>'
    + '<div class="wk">' + cols + '</div></section>' + (STACK.matches ? '' : '<aside class="pn">' + day() + '</aside>') + '</div>';
}

/* ---------- 연간 ---------- */
function year() {
  const y = S.y, ek = new Set(visible().map((e) => e.meet_date));
  return '<div class="yhd"><button class="ib" data-ystep="-1" aria-label="이전 해">‹</button><h2>' + y + '년</h2><button class="ib" data-ystep="1" aria-label="다음 해">›</button></div><div class="yv">'
    + Array.from({ length: 12 }, (_, i) => {
      const m = i + 1, f = new Date(y, i, 1).getDay(), hs = HOLS.filter((h) => h[0].slice(0, 7) === y + '-' + pad(m));
      let g = [...WD].map((w) => '<span class="wh">' + w + '</span>').join('') + '<span></span>'.repeat(f);
      for (let d = 1; d <= dim(y, m); d++) { const k = ymd(y, m, d), w = wk(k); g += '<span class="' + [HOL[k] ? 'h' : w === 0 ? 's' : w === 6 ? 't' : '', ek.has(k) ? 'e' : ''].join(' ').trim() + '">' + d + '</span>'; }
      const cnt = visible().filter((e) => e.meet_date.slice(0, 7) === y + '-' + pad(m)).length;
      const names = [...new Set(hs.map((h) => (h[2] ? '대체공휴일' : h[1].replace(' 연휴', ''))))];
      return '<button class="mm" data-go="' + m + '"><h3>' + m + '월<small>' + (cnt ? '일정 ' + cnt + '건' : '') + '</small></h3><div class="mg">' + g + '</div><p>' + (names.length ? esc(names.join(' · ')) : '공휴일 없음') + '</p></button>';
    }).join('') + '</div>';
}

/* ---------- 공휴일 ---------- */
function holidays() {
  const Y = S.y, list = HOLS.filter((h) => h[0].startsWith(Y + '-')), mineC = list.filter((h) => h[3]);
  const off = (k) => { const w = wk(k); return w === 0 || w === 6 || !!HOL[k]; };
  let offN = 0, runs = [], cur = null;
  for (let m = 1; m <= 12; m++) for (let d = 1; d <= dim(Y, m); d++) {
    const k = ymd(Y, m, d);
    if (off(k)) { offN++; (cur = cur || []).push(k); } else { if (cur && cur.length >= 3) runs.push(cur); cur = null; }
  }
  if (cur && cur.length >= 3) runs.push(cur);
  const tag = (h) => (h[3] ? '<span class="tg cu">직접 추가</span>' : h[2] ? '<span class="tg s">대체</span>' : h[1].indexOf('연휴') >= 0 ? '<span class="tg">연휴</span>' : '<span class="tg">공휴일</span>');
  const rows = list.map((h) => '<tr' + (h[3] ? ' class="cr"' : '') + '><td class="dd">' + md(h[0]) + '</td><td>' + WD[wk(h[0])] + '</td><td>' + esc(holName(h))
    + (h[3] ? '<small class="cby">' + (mine({ user_id: h[3].created_by }) ? '내가 추가' : esc(whoName(h[3].created_by)) + ' 추가') + '</small>' : '') + '</td><td>' + tag(h)
    + (h[3] && mine({ user_id: h[3].created_by }) ? '<button type="button" class="ab" data-hdel="' + h[3].id + '" aria-label="' + esc(h[1]) + ' 휴일 지우기">×</button>' : '') + '</td></tr>').join('');
  const lw = runs.map((r) => '<div class="lr"><span class="lb">' + md(r[0]) + ' – ' + md(r[r.length - 1]) + '<small>' + r.length + '일</small></span><div class="bar">'
    + r.map((k) => '<span class="' + (HOL[k] ? 'o' : 'w') + '">' + WD[wk(k)] + '</span>').join('') + '<span></span>'.repeat(Math.max(0, 4 - r.length)) + '</div></div>').join('');
  const head = '<div class="yhd"><button class="ib" data-ystep="-1" aria-label="이전 해">‹</button><h2>' + Y + '년 공휴일</h2><button class="ib" data-ystep="1" aria-label="다음 해">›</button></div>';
  const add = '<section class="box hadd"><h4>휴일 직접 추가</h4>'
    + (chOk ? '<form id="hf" class="hf"><label>날짜<input id="h-date" type="date" required min="' + Y + '-01-01" max="' + Y + '-12-31" value="' + esc(S.hdate || '') + '"></label>'
      + '<label>이름<input id="h-name" required maxlength="40" placeholder="예: 회사 창립기념일" value="' + esc(S.hname || '') + '"></label>'
      + '<button class="go"' + (busy ? ' disabled' : '') + '>휴일 추가</button></form>'
      + '<p class="empty" style="margin:8px 0 0">추가한 휴일은 팀원 모두의 달력에 빨간 날로 보여요. 지우기는 추가한 사람만 할 수 있어요.</p>'
      : '<p class="empty" style="margin:0">휴일 추가 표가 아직 없습니다. 관리자가 supabase/custom_holidays.sql 을 실행해야 합니다.</p>')
    + '</section>';
  const table = '<section class="box"><h4>' + Y + ' 공휴일' + (mineC.length ? ' <small class="cnt2">직접 추가 ' + mineC.length + '일 포함</small>' : '') + '</h4>'
    + (list.length ? '<div style="overflow-x:auto"><table><thead><tr><th>날짜</th><th>요일</th><th>이름</th><th>구분</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '')
    + (HOL_YEARS.has(String(Y)) ? '' : '<p class="empty" style="margin:' + (list.length ? '10px' : '0') + ' 0 0">' + holWait(Y) + '</p>') + '</section>';
  if (!HOL_YEARS.has(String(Y))) return head + '<div class="lv"><div class="pn">' + table + '</div><div class="pn">' + add + '</div></div>';
  return head + '<div class="stats"><div class="a"><b>' + list.length + '일</b><span>' + Y + ' 공휴일</span></div><div><b>' + list.filter((h) => h[2]).length + '일</b><span>대체공휴일</span></div>'
    + '<div><b>' + offN + '일</b><span>주5일 기준 쉬는 날</span></div><div><b>' + runs.length + '번</b><span>3일 이상 연휴</span></div></div>'
    + '<div class="lv"><div class="pn">' + table + '</div><div class="pn">' + add
    + '<section class="box"><h4>3일 이상 연휴</h4><div class="lw">' + lw + '</div><p class="empty">빨강은 휴일, 검정은 주말. 현충일은 대체공휴일 대상이 아니에요.' + (holUpdated ? ' 공휴일 자료 갱신 ' + holUpdated + '.' : '') + '</p></section></div></div>';
}
async function addHoliday() {
  const dt = ($('#h-date') || {}).value || '', name = (($('#h-name') || {}).value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dt) || !name || busy) return;
  busy = true;
  const r = await sb.from('custom_holidays').insert({ hol_date: dt, name }).select('id,hol_date,name,created_by').single();
  busy = false;
  if (r.error) { setStatus(r.error.code === '23505' ? '그날 같은 이름의 휴일이 이미 있어요.' : '휴일을 추가하지 못했습니다: ' + r.error.message, true); render(); return; }
  setStatus(''); CH.push(r.data); indexHol(); S.hdate = ''; S.hname = ''; render();
  toast(md(dt) + ' ' + name + ' 휴일을 추가했어요');
}
async function removeHoliday(id) {
  const c = CH.find((x) => x.id === id); if (!c || !mine({ user_id: c.created_by })) return;
  const r = await sb.from('custom_holidays').delete().eq('id', id);
  if (r.error) { setStatus('휴일을 지우지 못했습니다: ' + r.error.message, true); return; }
  CH = CH.filter((x) => x.id !== id); indexHol(); render();
}

/* ---------- 만난 사람 ---------- */
/* 만남으로 세는 일정: 이미 지난 것만(오늘 일정은 시작 시간이 지나면, 시간이 없으면 오늘부터), 올해와 작년 2개년.
   같은 규칙이 app.js 의 metDone 에도 있다 */
function metDone(e) {
  const n = new Date(), t = ymd(n.getFullYear(), n.getMonth() + 1, n.getDate());
  if (Number(e.meet_date.slice(0, 4)) < n.getFullYear() - 1 || e.meet_date > t) return false;
  return e.meet_date < t || !e.meet_time || e.meet_time <= pad(n.getHours()) + ':' + pad(n.getMinutes());
}
const metYears = () => { const y = new Date().getFullYear(); return (y - 1) + '~' + y + '년'; };
/* 날짜를 연도별로 묶어 최근 것부터: '2026년 12.21, 12.7' / '2025년 11.3' */
function byYear(dates, link) {
  const g = {}; dates.slice().sort().reverse().forEach((d) => { (g[d.slice(0, 4)] = g[d.slice(0, 4)] || []).push(link(d)); });
  return Object.keys(g).sort().reverse().map((y) => '<span class="yr"><em>' + y + '년</em> ' + g[y].join(', ') + '</span>').join('');
}
function netAgg() {
  const O = {};
  visible().filter(metDone).forEach((e) => (e.offices || []).filter(passOff).forEach((o) => {
    const x = O[o.c] || (O[o.c] = { c: o.c, n: o.n, dates: [], P: {} }); x.dates.push(e.meet_date);
    (o.met || []).forEach((p) => { const y = x.P[p.k] || (x.P[p.k] = { n: p.n, r: p.r, dates: [] }); y.dates.push(e.meet_date); });
  }));
  return Object.values(O).map((x) => {
    x.dates.sort(); Object.values(x.P).forEach((y) => y.dates.sort()); x.last = x.dates[x.dates.length - 1]; return x;
  }).sort((a, b) => (a.last < b.last ? 1 : -1));
}
function netCards() {
  const q = (S.nq || '').trim(), all = netAgg();
  if (!all.length) return '<p class="empty">' + metYears() + '에 지나간 만남이 아직 없어요. 일정에 의원실이나 국회 밖 사람을 넣어 두면, 그 일정이 지난 뒤 여기에 모여요.</p>';
  const list = all.filter((x) => !q || x.n.includes(q) || partyOf(x.c).includes(q) || Object.values(x.P).some((p) => p.n.includes(q) || (p.r || '').includes(q)));
  if (!list.length) return '<p class="empty">찾는 이름이 없어요.</p>';
  const dl = (d, t) => '<button type="button" class="lk" data-jump="' + d + '">' + (t || md(d)) + '</button>';
  return list.map((x) => {
    const m = RM[x.c], ps = Object.values(x.P).sort((a, b) => b.dates.length - a.dates.length);
    return '<article class="nc' + (x.c === EXT ? ' ext' : '') + '"><h3>' + (x.c === EXT ? '국회 외부 <small>기업·기관·언론 등</small>' : '<a href="./#m-' + esc(x.c) + '">' + esc(x.n) + ' 의원실</a>') + pty(partyOf(x.c)) + (m ? '<small>' + esc(m.district) + '</small>' : '') + '</h3>'
      + '<p class="cnt"><b>' + x.dates.length + '회</b> 만남 · 최근 ' + dl(x.last, x.last.slice(0, 4) + '.' + md(x.last)) + '</p>'
      + (ps.length ? '<ul class="nl">' + ps.map((p) => '<li>' + esc(p.n) + ' <small>' + esc(p.r) + '</small><span class="x">' + p.dates.length + '회 · ' + byYear(p.dates, (d) => dl(d)) + '</span></li>').join('') + '</ul>' : '<p class="empty" style="margin:0">체크한 사람이 없어요.</p>')
      + '</article>';
  }).join('');
}
function people() {
  const a = netAgg(), pc = a.reduce((s, x) => s + Object.keys(x.P).length, 0);
  return '<div class="nhd"><input id="nq" placeholder="의원실, 사람, 정당으로 찾기" value="' + esc(S.nq || '') + '"><p>' + (mode === 'team' ? '팀 전체' : '내 기록') + ' · 의원실 ' + a.filter((x) => x.c !== EXT).length + '곳 · 사람 ' + pc + '명<br><small>' + metYears() + '에 지나간 일정만 세요 (예정된 일정 제외)</small></p></div><div class="nv" id="nlist">' + netCards() + '</div>';
}

/* ---------- 그리기 ---------- */
function gate() {
  return '<div class="gate"><h2>로그인한 팀원만 볼 수 있어요</h2><p>국회 네트워크 관리에서 팀 계정으로 로그인한 뒤 다시 열어 주세요.</p><a class="btn" href="./">로그인하러 가기</a></div>';
}
function render() {
  const h = location.hash.slice(1); S.view = VIEWS.indexOf(h) > 0 ? h : 'month';
  $('#tabs').hidden = !me; $('#tools').hidden = !me;
  if (!me) { app.innerHTML = sb ? gate() : '<div class="gate"><h2>팀 기능이 설정되지 않았어요</h2><p>docs/config.js 의 Supabase 설정이 필요합니다.</p></div>'; return; }
  $('#who').textContent = profiles[me.uid] || me.email || '';
  $('#printBtn').hidden = !(S.view === 'month' || S.view === 'week');
  $('#mPersonal').setAttribute('aria-pressed', mode === 'personal'); $('#mTeam').setAttribute('aria-pressed', mode === 'team');
  document.querySelectorAll('#tabs button').forEach((b) => b.setAttribute('aria-selected', b.dataset.v === S.view));
  prunePF();
  const sh0 = $('.shb'), sy = sh0 ? sh0.scrollTop : 0;
  app.innerHTML = S.view === 'week' ? week() : S.view === 'year' ? year() : S.view === 'holidays' ? holidays() : S.view === 'people' ? people() : month();
  const sh = S.view === 'month' || S.view === 'week' ? sheet() : '';
  if (sh) { app.insertAdjacentHTML('beforeend', sh); $('.shb').scrollTop = sy; }
  document.documentElement.classList.toggle('noscroll', !!sh);
  // PC는 제목 줄 오른쪽, 휴대폰은 탭 위 (보이는 쪽은 calendar.css 가 정한다)
  const fb = filterBar(S.view === 'holidays'), old = $('#fbarMo .pf'), sx = old ? old.scrollLeft : 0;
  $('#fbarPc').innerHTML = fb; $('#fbarMo').innerHTML = fb;
  const nw = $('#fbarMo .pf'); if (nw) nw.scrollLeft = sx;   // 옆으로 밀어 둔 자리 유지
}
const go = (v) => { const h = v === 'month' ? '' : '#' + v; if (location.hash !== h) { if (h) location.hash = h; else history.pushState(null, '', location.pathname); } render(); };
function setYM(y, m) { if (m < 1) { y--; m = 12; } if (m > 12) { y++; m = 1; } S.y = y; S.m = m; if (S.sel.slice(0, 7) !== y + '-' + pad(m)) S.sel = ymd(y, m, 1); S.edit = null; S.draft = {}; render(); }

/* ---------- 저장 ---------- */
const missing = (e) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || /meetings/.test(e.message || ''));
async function loadAll() {
  const [ev, pr, ch] = await Promise.all([
    sb.from('meetings').select('id,user_id,meet_date,meet_time,title,place,offices,attend').order('meet_date'),
    sb.from('profiles').select('user_id,name'),
    sb.from('custom_holidays').select('id,hol_date,name,created_by').order('hol_date'),
  ]);
  chOk = !!ch && !ch.error; CH = chOk ? ch.data || [] : []; indexHol();
  if (pr && !pr.error) { profiles = {}; pr.data.forEach((p) => { profiles[p.user_id] = p.name; }); }
  if (ev.error) { tableOk = !missing(ev.error); setStatus(tableOk ? '일정을 불러오지 못했습니다: ' + ev.error.message : '일정표 표가 아직 없습니다. 관리자가 supabase/meetings.sql 을 실행해야 합니다.', true); return false; }
  tableOk = true; EV = ev.data || []; return true;
}
const clean = (offs) => (offs || []).filter((o) => o.c !== EXT || (o.met || []).length).map((o) => ({ c: o.c, n: o.n, ...(partyOf(o.c) || o.p ? { p: partyOf(o.c) || o.p } : {}), met: (o.met || []).map((p) => ({ k: o.c === EXT ? xKey(p.n, (p.r || '').trim()) : p.k, n: p.n, r: o.c === EXT ? (p.r || '').trim() : p.r })) }));
async function saveForm() {
  syncDraft();
  const d = S.draft, title = (d.title || '').trim();
  if (!title || busy) return;
  const row = { meet_date: S.edit ? (d.date || S.sel) : S.sel, meet_time: d.time || null, title, place: (d.place || '').trim(), offices: clean(d.offs), attend: d.attend || [] };
  busy = true; render();
  const r = S.edit ? await sb.from('meetings').update(row).eq('id', S.edit).select('id,user_id,meet_date,meet_time,title,place,offices,attend').single()
    : await sb.from('meetings').insert(row).select('id,user_id,meet_date,meet_time,title,place,offices,attend').single();
  busy = false;
  if (r.error) { setStatus('저장하지 못했습니다: ' + r.error.message, true); render(); if (S.form) toast('저장하지 못했습니다: ' + r.error.message); return; }
  setStatus('');
  EV = EV.filter((x) => x.id !== r.data.id).concat(r.data);
  if (!passEv(r.data)) { clearF(); toast('방금 저장한 일정이 보이도록 필터를 풀었어요'); } else if (S.form) toast('일정을 저장했어요');
  S.form = false;
  if (S.edit) { S.sel = r.data.meet_date; [S.y, S.m] = parts(r.data.meet_date); }
  S.edit = null; S.draft = {}; render();
}
async function removeEv(id) {
  const e = EV.find((x) => x.id === id); if (!e || !mine(e)) return;
  const r = await sb.from('meetings').delete().eq('id', id);
  if (r.error) { setStatus('지우지 못했습니다: ' + r.error.message, true); return; }
  EV = EV.filter((x) => x.id !== id); if (S.edit === id) { S.edit = null; S.draft = {}; S.form = false; }
  lastDel = e; render(); toast('일정을 지웠어요', true);
}
async function undoDel() {
  const e = lastDel; lastDel = null; $('#toast').hidden = true; if (!e) return;
  const r = await sb.from('meetings').insert({ meet_date: e.meet_date, meet_time: e.meet_time, title: e.title, place: e.place, offices: e.offices, attend: attOf(e) }).select('id,user_id,meet_date,meet_time,title,place,offices,attend').single();
  if (r.error) { setStatus('되돌리지 못했습니다: ' + r.error.message, true); return; }
  EV.push(r.data); render();
}
function toast(msg, undo) { $('#toastMsg').textContent = msg; $('#undo').hidden = !undo; $('#toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 6000); }

/* ---------- 이벤트 ---------- */
$('#tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) go(b.dataset.v); });
$('#mPersonal').addEventListener('click', () => { mode = 'personal'; lsSet('af-mode', mode); render(); });
$('#mTeam').addEventListener('click', () => { mode = 'team'; lsSet('af-mode', mode); render(); });
$('#undo').addEventListener('click', undoDel);
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-pf],[data-af]'); if (!b) return;
  const F = b.dataset.af ? AF : PF, c = b.dataset.af || b.dataset.pf;
  if (!c) clearF(); else if (F.has(c)) F.delete(c); else F.add(c);
  savePF(); render();
});
$('#printBtn').addEventListener('click', doPrint);
window.addEventListener('hashchange', () => { S.form = false; render(); });
STACK.addEventListener('change', () => { if (me && !S.printing) { syncDraft(); S.form = !!S.edit; render(); } });
PHONE.addEventListener('change', () => { if (me && !S.printing) { syncDraft(); render(); } });
window.addEventListener('popstate', render);
app.addEventListener('click', (e) => {
  const t = e.target.closest('[data-print],[data-hdel],[data-add],[data-d],[data-wstep],[data-step],[data-today],[data-ystep],[data-go],[data-del],[data-edit],[data-cancel],[data-pick],[data-ext],[data-xrm],[data-rmo],[data-jump]');
  if (!t) return;
  const ds = t.dataset;
  if (ds.print) { doPrint(); return; }
  if (ds.hdel) { removeHoliday(Number(ds.hdel)); return; }
  if (ds.d) { if (S.edit) { S.edit = null; S.draft = {}; } S.sel = ds.d; [S.y, S.m] = parts(ds.d); if (STACK.matches && (t.classList.contains('wh') || t.classList.contains('wadd'))) openForm(); else render(); }
  else if (ds.add) openForm();
  else if (ds.wstep) { S.sel = addDays(S.sel, Number(ds.wstep)); [S.y, S.m] = parts(S.sel); S.edit = null; S.draft = {}; render(); }
  else if (ds.step) setYM(S.y, S.m + Number(ds.step));
  else if (ds.today) { setYM(ty, tm); S.sel = todayK(); render(); }
  else if (ds.ystep) { S.y += Number(ds.ystep); render(); }
  else if (ds.go) { setYM(S.y, Number(ds.go)); go('month'); }
  else if (ds.del) removeEv(Number(ds.del));
  else if (ds.edit) {
    const x = EV.find((y) => y.id === Number(ds.edit)); if (!x || !mine(x)) return;
    S.sel = x.meet_date; [S.y, S.m] = parts(x.meet_date);
    S.edit = x.id; S.draft = { title: x.title, time: x.meet_time || '', place: x.place || '', date: x.meet_date, offs: clean(x.offices), attend: attOf(x).slice() };
    if (STACK.matches) { openForm(); return; }
    render(); const f = $('#f-title'); if (f) { f.focus(); f.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  }
  else if (ds.cancel) closeForm();
  else if (ds.ext) {
    syncDraft(); const n = ds.ext.trim().slice(0, 40); if (!n) return;
    const offs = S.draft.offs = S.draft.offs || []; let g = offs.find((o) => o.c === EXT);
    if (!g) { g = { c: EXT, n: '국회 외부', met: [] }; offs.push(g); }
    if (!g.met.some((p) => p.n === n && !p.r)) g.met.push({ k: xKey(n, ''), n, r: '' });
    render(); const inp = app.querySelectorAll('[data-xorg]'); if (inp.length) inp[inp.length - 1].focus();
  }
  else if (ds.xrm !== undefined) {
    syncDraft(); const g = (S.draft.offs || []).find((o) => o.c === EXT); if (!g) return;
    g.met.splice(Number(ds.xrm), 1); if (!g.met.length) S.draft.offs = S.draft.offs.filter((o) => o !== g); render();
  }
  else if (ds.pick) {
    syncDraft(); const m = RM[ds.pick]; S.draft.offs = S.draft.offs || [];
    if (m && !S.draft.offs.some((o) => o.c === m.id)) S.draft.offs.push({ c: m.id, n: m.name, met: [] });
    render(); const q = $('#f-q'); if (q) q.focus();
  }
  else if (ds.rmo) { syncDraft(); S.draft.offs = (S.draft.offs || []).filter((o) => o.c !== ds.rmo); render(); }
  else if (ds.jump) { S.sel = ds.jump; [S.y, S.m] = parts(ds.jump); S.edit = null; S.draft = {}; go('month'); }
});
// 창 바깥을 눌러 닫기: 고치는 중에는 실수로 날리지 않게 × 로만 닫는다
app.addEventListener('click', (e) => { if (e.target.dataset.shade && !S.edit) closeForm(); });
app.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'nq') { S.nq = t.value; const l = $('#nlist'); if (l) l.innerHTML = netCards(); return; }
  if (t.id === 'h-date') { S.hdate = t.value; return; }
  if (t.id === 'h-name') { S.hname = t.value; return; }
  if (t.dataset.xorg !== undefined) { const g = (S.draft.offs || []).find((o) => o.c === EXT); if (g && g.met[t.dataset.xorg]) g.met[t.dataset.xorg].r = t.value; return; }
  if (t.id === 'f-q') { $('#res').innerHTML = search(t.value); return; }
  if (t.closest('#f') && t.type !== 'checkbox') syncDraft();
});
app.addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'f-hh') { const mmSel = $('#f-mm'); if (mmSel) mmSel.disabled = !t.value; syncDraft(); return; }
  if (t.id === 'f-mm' || t.dataset.at) { syncDraft(); return; }
  if (!t.dataset.p) return;
  const o = (S.draft.offs || []).find((x) => x.c === t.dataset.o); if (!o) return;
  o.met = o.met.filter((x) => x.k !== t.dataset.p);
  if (t.checked) o.met.push({ k: t.dataset.p, n: t.dataset.n, r: t.dataset.r });
});
app.addEventListener('submit', (e) => { e.preventDefault(); if (e.target.id === 'hf') addHoliday(); else saveForm(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && S.form) { closeForm(); return; }
  if (S.form) return;
  if ((S.view !== 'month' && S.view !== 'week') || !me || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  if (S.view === 'week' && /Arrow(Left|Right)/.test(e.key)) { S.sel = addDays(S.sel, e.key === 'ArrowLeft' ? -7 : 7); [S.y, S.m] = parts(S.sel); render(); return; }
  if (e.key === 'ArrowLeft') setYM(S.y, S.m - 1);
  if (e.key === 'ArrowRight') setYM(S.y, S.m + 1);
});

/* ---------- 시작 ---------- */
// 의원·보좌진 명단: 공개 파일이 아니라 Supabase(roster_files)에서 로그인한 팀원만 받는다
async function loadMembers() {
  const r = await sb.from('roster_files').select('data').eq('name', 'members').maybeSingle();
  if (r.error || !r.data || !Array.isArray(r.data.data)) { setStatus('의원 명단을 불러오지 못했습니다.', true); return; }
  members = r.data.data.map((m) => { m.id = idOf(m.code); m.staff = m.staff || {}; ROLES.forEach((x) => { m.staff[x] = m.staff[x] || []; }); return m; });
  RM = {}; members.forEach((m) => { RM[m.id] = m; });
}
async function onSession(session) {
  const uid = session && session.user ? session.user.id : null;
  if (uid === (me ? me.uid : null) && EV.length) return;
  me = uid ? { uid, email: session.user.email || '' } : null;
  if (me) { app.innerHTML = '<p class="loading">일정을 불러오는 중…</p>'; await loadMembers(); await loadAll(); } else { EV = []; members = []; RM = {}; }
  render();
}
async function poll() {
  if (!sb || !me || busy || S.edit || S.form || document.visibilityState !== 'visible') return;
  const sig = () => JSON.stringify([EV.map((e) => [e.id, e.meet_date, e.title, e.meet_time, e.place, e.offices, e.attend]), CH.map((c) => [c.id, c.hol_date, c.name])]);
  const before = sig();
  if (!(await loadAll())) return;
  const a = document.activeElement;
  if (sig() !== before && !(a && a.closest && a.closest('#f'))) render();
}
(async function init() {
  fetch('data/holidays.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).then((j) => { applyHolidays(j); if (me) render(); }).catch(() => { /* 기본값 사용 */ });
  if (CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY && window.supabase && window.supabase.createClient) {
    try {
      const url = String(CFG.SUPABASE_URL).trim().replace(/\/(auth|rest)\/v1.*$/i, '').replace(/\/+$/, '');
      sb = window.supabase.createClient(url, String(CFG.SUPABASE_ANON_KEY).trim(), { auth: { flowType: 'pkce', persistSession: true, detectSessionInUrl: false } });
      const { data } = await sb.auth.getSession();
      await onSession(data && data.session);
      sb.auth.onAuthStateChange((_ev, session) => { setTimeout(() => onSession(session), 0); });
    } catch (e) { sb = null; setStatus('팀 기능에 연결하지 못했습니다: ' + e.message, true); render(); }
  } else render();
  setInterval(poll, 60000);
  document.addEventListener('visibilitychange', poll);
})();
})();
