-- 팀 메모 (Supabase > SQL Editor 에 통째로 붙여 넣고 Run. 한 번만)
--
--   의원실(의원 코드)마다 팀원 모두가 보는 메모를 '날짜 + 안건 (+ 내용)' 형식으로 남깁니다.
--   · 보기·쓰기: 로그인한 팀원 누구나 (로그인하지 않으면 볼 수 없음)
--   · 고치기·지우기: 쓴 사람과 관리자만
--   · 개인 메모(memos 표)는 그대로이며, 지금처럼 본인만 봅니다.
-- admin.sql(관리자 기능)을 먼저 실행해 두어야 합니다. (public.is_admin 사용)

create table if not exists public.team_memos (
  id          bigint generated always as identity primary key,
  member_code text not null check (char_length(member_code) between 1 and 20),
  memo_date   date not null,
  agenda      text not null check (char_length(agenda) between 1 and 200),
  body        text not null default '' check (char_length(body) <= 2000),
  created_by  uuid default auth.uid() references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_by  uuid default auth.uid() references auth.users(id) on delete set null,
  updated_at  timestamptz not null default now()
);
create index if not exists team_memos_member_idx on public.team_memos (member_code, memo_date desc);

alter table public.team_memos enable row level security;
revoke all on public.team_memos from anon;

drop policy if exists "team_memos_read" on public.team_memos;
drop policy if exists "team_memos_insert" on public.team_memos;
drop policy if exists "team_memos_update" on public.team_memos;
drop policy if exists "team_memos_delete" on public.team_memos;

create policy "team_memos_read" on public.team_memos for select to authenticated using (true);
create policy "team_memos_insert" on public.team_memos for insert to authenticated
  with check (created_by = auth.uid() and updated_by = auth.uid());
create policy "team_memos_update" on public.team_memos for update to authenticated
  using (created_by = auth.uid() or public.is_admin())
  with check (updated_by = auth.uid());
create policy "team_memos_delete" on public.team_memos for delete to authenticated
  using (created_by = auth.uid() or public.is_admin());

-- 쓴 사람·작성 시각은 고칠 수 없게 (수정할 때 바뀌지 않도록 고정)
create or replace function public.team_memos_keep_author() returns trigger
language plpgsql set search_path = public as $$
begin
  new.created_by := old.created_by;
  new.created_at := old.created_at;
  new.member_code := old.member_code;
  new.updated_at := now();
  return new;
end $$;
revoke all on function public.team_memos_keep_author() from public, anon, authenticated;
drop trigger if exists team_memos_keep_author on public.team_memos;
create trigger team_memos_keep_author before update on public.team_memos
  for each row execute function public.team_memos_keep_author();
