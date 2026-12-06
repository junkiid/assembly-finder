# 국회 API 갱신 시각 추적 (보관용, 현재 꺼짐)

2026-12-02 ~ 12-07 동안 30분마다 국회 Open API를 확인해 명단이 바뀐 시각을 기록했던 기능입니다.
결과: 국회 API는 **매일 새벽 0시 35분 ~ 1시 35분 사이**에 갱신됨 → 자동 갱신을 새벽 2시대로 옮기고 이 기능은 껐습니다.

## 지금 상태
- Supabase 예약 실행(pg_cron `api-watch`)은 **멈춤** (`cron.unschedule('api-watch')`).
- 기록 표 `public.api_watch_log`, 함수 `private.api_watch_tick()`, Vault의 인증키 `assembly_api_key`는 **그대로 남아 있음**.
- 사이트의 관리자 통계 화면에서 'API 갱신 기록' 부분은 뺐음.

## 다시 켜려면
1. Supabase SQL Editor에서 실행:
   ```sql
   select cron.schedule('api-watch', '5,35 * * * *', 'select private.api_watch_tick()');
   ```
   (처음부터 새로 설치할 때는 `api_watch.sql` 전체를 실행하고 인증키를 Vault에 넣는다)
2. 화면을 되살리려면 `python3 archive/api-watch/ui_patch.py docs/app.js` 를 실행하고
   `ui.css` 내용을 `docs/style.css` 끝에 붙인다.

## 완전히 지우려면
```sql
select cron.unschedule('api-watch');   -- 이미 멈췄으면 생략
drop function if exists private.api_watch_tick();
drop table if exists public.api_watch_log, private.api_watch_state, private.api_watch_pending;
drop sequence if exists private.api_watch_batch;
-- 인증키는 Supabase 화면의 Vault에서 assembly_api_key 를 삭제
```
