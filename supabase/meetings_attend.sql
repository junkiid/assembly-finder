-- 일정표: 대표님·담당님 참석 표시 (Supabase > SQL Editor 에 붙여 넣고 Run. 한 번만)
--   meetings.sql 을 먼저 실행해 두어야 합니다. 기존 일정은 '참석 표시 없음'으로 남습니다.
--   값: 'ceo' = 대표님, 'head' = 담당님. 권한은 meetings 표의 기존 정책을 그대로 따릅니다.
alter table public.meetings
  add column if not exists attend text[] not null default '{}'
  constraint meetings_attend_check check (attend <@ array['ceo','head']::text[]);
