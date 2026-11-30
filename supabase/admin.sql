-- 관리자 모드 (Supabase > SQL Editor 에 통째로 붙여 넣고 Run. 한 번만)
--
--   admins : 관리자 계정 목록. 사이트에서는 바꿀 수 없고, 여기(SQL)에서만 추가·삭제합니다.
--   관리자는 팀원의 ★ 표시와 전화번호 등록 기록을 지울 수 있고, 누가 등록했든 전화번호를 고치거나 지울 수 있습니다.
--   전화번호는 이제 '그 번호를 등록한 팀원'과 관리자만 고치거나 지울 수 있습니다. (빈 칸에 새로 넣는 것은 누구나)
--   메모는 관리자도 볼 수 없습니다.

create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now()
);
alter table public.admins enable row level security;
drop policy if exists "admins_read" on public.admins;
create policy "admins_read" on public.admins for select to authenticated using (true);
revoke all on public.admins from anon;

create or replace function public.is_admin() returns boolean
language sql stable security invoker set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;
revoke all on function public.is_admin() from anon, public;
grant execute on function public.is_admin() to authenticated;

-- ★ 표시: 관리자는 다른 팀원 것도 지울 수 있다
drop policy if exists "marks_admin_delete" on public.marks;
create policy "marks_admin_delete" on public.marks for delete to authenticated using (public.is_admin());

-- 등록 기록: 관리자는 다른 팀원 것도 지울 수 있다
drop policy if exists "phone_regs_admin_delete" on public.phone_regs;
create policy "phone_regs_admin_delete" on public.phone_regs for delete to authenticated using (public.is_admin());

-- 전화번호: 고치기·지우기는 등록한 팀원(마지막 저장자 포함)과 관리자만
drop policy if exists "phones_update" on public.phones;
drop policy if exists "phones_delete" on public.phones;
create policy "phones_update" on public.phones for update to authenticated
  using (public.is_admin() or updated_by = auth.uid()
         or exists (select 1 from public.phone_regs r where r.key = phones.key and r.user_id = auth.uid()))
  with check (updated_by = auth.uid());
create policy "phones_delete" on public.phones for delete to authenticated
  using (public.is_admin() or updated_by = auth.uid()
         or exists (select 1 from public.phone_regs r where r.key = phones.key and r.user_id = auth.uid()));

-- 관리자 지정 (이메일을 바꿔서 실행)
-- insert into public.admins (user_id) select id from auth.users where email = '관리자@이메일.com' on conflict do nothing;
