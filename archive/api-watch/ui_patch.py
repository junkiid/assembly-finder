import sys
p=sys.argv[1]; s=open(p).read()
def rep(a,b):
    global s
    assert s.count(a)==1, (p, a[:80], s.count(a)); s=s.replace(a,b)
rep("""    + '<section class="sec"><h4>정당별 연결된 의원실""", """    + apiWatchHtml()
    + '<section class="sec"><h4>정당별 연결된 의원실""")
rep("function renderStats(keep) {", r"""/* ---------- 국회 API 갱신 기록 (관리자 통계 화면) ----------
   Supabase가 30분마다 국회 API를 확인해서 남긴 기록(api_watch_log)을 보여 준다.
   '갱신됨'은 바로 앞 성공 확인과 명단 지문이 달라진 경우 → 그 사이 어느 때 API가 바뀐 것. */
let apiLog = null, apiLogAt = 0, apiLogBusy = false;
async function loadApiLog() {
  if (!sb || !adminMode() || apiLogBusy || (apiLog && Date.now() - apiLogAt < 5 * 60e3)) return;
  apiLogBusy = true;
  const r = await sb.from('api_watch_log').select('checked_at,ok,rows,changed,changed_members,note').order('checked_at', { ascending: false }).limit(2000);
  apiLogBusy = false; apiLogAt = Date.now();
  apiLog = r.error ? { error: r.error.message } : r.data;
  if (location.hash === '#admin') render(true);
}
function apiWatchHtml() {
  const head = '<section class="sec apiw"><h4>국회 API 갱신 기록 <span class="count">30분마다 국회 API를 확인해, 명단이 바뀐 시각을 기록합니다</span></h4>';
  if (!apiLog) { loadApiLog(); return head + '<p class="hint">불러오는 중…</p></section>'; }
  if (apiLog.error) return head + '<p class="hint">기록을 불러오지 못했습니다. (' + esc(apiLog.error) + ')</p></section>';
  const all = apiLog.slice().sort((a, b) => (a.checked_at < b.checked_at ? -1 : 1));
  if (!all.length) return head + '<p class="empty">아직 기록이 없습니다.</p></section>';
  const t = (iso) => { const d = new Date(iso); return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const hm = (iso) => { const d = new Date(iso); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const oks = all.filter((x) => x.ok), fails = all.filter((x) => !x.ok);
  const firstOk = oks[0], last = all[all.length - 1];
  // 갱신 사건: 바로 앞 성공 확인 ~ 이번 확인 사이
  const ev = []; let prev = null;
  all.forEach((x) => { if (!x.ok) return; if (x.changed && prev) ev.push({ from: prev.checked_at, to: x.checked_at, n: x.changed_members }); prev = x; });
  const days = firstOk ? Math.max(1, Math.round((Date.parse(last.checked_at) - Date.parse(firstOk.checked_at)) / 864e5)) : 0;
  const tiles = [['추적 시작', firstOk ? t(firstOk.checked_at) : '-', days ? days + '일째' : ''], ['확인 횟수', all.length + '회', '성공 ' + oks.length + ' · 실패 ' + fails.length],
    ['API 갱신 감지', ev.length + '번', ev.length ? '마지막 ' + t(ev[ev.length - 1].to) : '아직 없음'], ['마지막 확인', t(last.checked_at), last.ok ? '정상' : '실패']];
  let h = head + '<div class="tiles">' + tiles.map((x) => '<div class="tile"><div class="tl">' + x[0] + '</div><div class="tv">' + x[1] + '</div>' + (x[2] ? '<div class="ts">' + x[2] + '</div>' : '') + '</div>').join('') + '</div>';
  // 시간대별: 갱신이 감지된 시각(구간 끝)을 1시간 단위로 센다
  const hours = Array(24).fill(0); ev.forEach((e) => { hours[new Date(e.to).getHours()]++; });
  const hmax = Math.max(1, ...hours);
  h += '<div class="hourwrap"><div class="hl">갱신이 감지된 시간대 (한국 시간)</div><div class="hours">' + hours.map((n, i) => '<div class="hb" title="' + i + '시: ' + n + '번"><span style="height:' + Math.round(n / hmax * 100) + '%"' + (n ? '' : ' class="z"') + '></span><i>' + (i % 3 === 0 ? i : '') + '</i></div>').join('') + '</div>'
    + (ev.length < 5 ? '<p class="hint" style="margin:4px 0 0">아직 기록이 적어 패턴을 판단하기 이릅니다. 2주쯤 쌓이면 갱신이 몰리는 시간대가 보입니다.</p>' : '') + '</div>';
  // 최근 갱신 목록
  const evRow = (e) => '<div class="evr"><b>' + t(e.to) + '</b><span>' + hm(e.from) + '~' + hm(e.to) + ' 사이 갱신</span><span class="evn">의원실 ' + (e.n == null ? '?' : e.n) + '곳 바뀜</span></div>';
  const rev = ev.slice().reverse();
  h += '<div class="evlist">' + (ev.length ? rev.slice(0, 7).map(evRow).join('') + (rev.length > 7 ? '<details class="evmore"><summary>이전 기록 ' + (rev.length - 7) + '건 더 보기</summary>' + rev.slice(7, 200).map(evRow).join('') + '</details>' : '')
    : '<p class="empty">아직 API 갱신이 감지되지 않았습니다. 첫 확인 이후 명단이 바뀌면 여기에 시각이 쌓입니다.</p>') + '</div>';
  const lf = fails.slice(-3).reverse();
  if (lf.length) h += '<details class="apifail"><summary>최근 실패 ' + fails.length + '건</summary>' + lf.map((x) => '<div>' + t(x.checked_at) + ' · ' + esc((x.note || '').slice(0, 70)) + '</div>').join('') + '</details>';
  return h + '</section>';
}
function renderStats(keep) {""")
open(p,'w').write(s); print('ok',p)
