-- 네트워크 일정표 (Supabase > SQL Editor 에 통째로 붙여 넣고 Run. 한 번만)
--
--   일정표(calendar.html)에 넣는 만남 일정입니다. 날짜·시간·제목·장소와
--   만난 의원실과 사람(offices: [{c: 의원 코드, n: 의원 이름, met: [{k: 표시 키, n: 이름, r: 직책}]}])을 저장합니다.
--   사람 키(k)는 ★ 표시(marks)와 같은 형식입니다: 의원 'm:코드', 보좌진 's:코드:이름'.
--   · 보기: 로그인한 팀원 누구나 (화면에서 개인 모드는 내 일정만, 팀 모드는 팀원 일정까지 보여 줌)
--   · 쓰기·고치기·지우기: 쓴 사람만
--   · 로그인하지 않으면 볼 수 없음

create table if not exists public.meetings (
  id         bigint generated always as identity primary key,
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  meet_date  date not null,
  meet_time  text check (meet_time is null or meet_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  title      text not null check (char_length(title) between 1 and 200),
  place      text not null default '' check (char_length(place) <= 200),
  offices    jsonb not null default '[]'::jsonb
             check (jsonb_typeof(offices) = 'array' and pg_column_size(offices) <= 20000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists meetings_date_idx on public.meetings (meet_date);
create index if not exists meetings_user_date_idx on public.meetings (user_id, meet_date);

alter table public.meetings enable row level security;
revoke all on public.meetings from anon;
grant select, insert, update, delete on public.meetings to authenticated;

drop policy if exists "meetings_read" on public.meetings;
drop policy if exists "meetings_insert" on public.meetings;
drop policy if exists "meetings_update" on public.meetings;
drop policy if exists "meetings_delete" on public.meetings;

create policy "meetings_read" on public.meetings for select to authenticated using (true);
create policy "meetings_insert" on public.meetings for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy "meetings_update" on public.meetings for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "meetings_delete" on public.meetings for delete to authenticated
  using (user_id = (select auth.uid()));

-- 쓴 사람·작성 시각은 바뀌지 않게, 고친 시각은 자동으로
create or replace function public.meetings_keep_author() returns trigger
language plpgsql set search_path = public as $$
begin
  new.user_id := old.user_id;
  new.created_at := old.created_at;
  new.updated_at := now();
  return new;
end $$;
revoke all on function public.meetings_keep_author() from public, anon, authenticated;
drop trigger if exists meetings_keep_author on public.meetings;
create trigger meetings_keep_author before update on public.meetings
  for each row execute function public.meetings_keep_author();
