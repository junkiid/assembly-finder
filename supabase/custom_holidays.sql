-- 직접 추가하는 휴일 (Supabase > SQL Editor 에 통째로 붙여 넣고 Run. 한 번만)
--
--   일정표 공휴일 탭에서 팀이 직접 넣는 휴일(회사 창립기념일 등)입니다.
--   · 보기: 로그인한 팀원 누구나 (모두의 달력에 빨간 날로 보임)
--   · 추가: 로그인한 팀원 누구나
--   · 지우기: 추가한 사람과 관리자 (고치기는 지우고 다시 추가)
-- admin.sql(관리자 기능)을 먼저 실행해 두어야 합니다. (public.is_admin 사용)

create table if not exists public.custom_holidays (
  id         bigint generated always as identity primary key,
  hol_date   date not null,
  name       text not null check (char_length(name) between 1 and 40),
  created_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (hol_date, name)
);
create index if not exists custom_holidays_date_idx on public.custom_holidays (hol_date);

alter table public.custom_holidays enable row level security;
revoke all on public.custom_holidays from anon;
grant select, insert, delete on public.custom_holidays to authenticated;

drop policy if exists "custom_holidays_read" on public.custom_holidays;
drop policy if exists "custom_holidays_insert" on public.custom_holidays;
drop policy if exists "custom_holidays_delete" on public.custom_holidays;

create policy "custom_holidays_read" on public.custom_holidays for select to authenticated using (true);
create policy "custom_holidays_insert" on public.custom_holidays for insert to authenticated
  with check (created_by = (select auth.uid()));
create policy "custom_holidays_delete" on public.custom_holidays for delete to authenticated
  using (created_by = (select auth.uid()) or public.is_admin());
