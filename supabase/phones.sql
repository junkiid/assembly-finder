-- 전화번호 기능용 (Supabase > SQL Editor 에 통째로 붙여 넣고 Run. 한 번만)
--
--   phones : 의원·보좌진 전화번호. 로그인한 팀원 모두가 읽고 쓸 수 있습니다. (팀 공유)
--            로그인하지 않은 사람(anon)에게는 아무 권한도 주지 않아 사이트 방문자에게는 보이지 않습니다.
-- key 형식은 marks와 같습니다: 의원 'm:<의원코드>' / 보좌진 's:<의원코드>:<이름>'

create table if not exists public.phones (
  key text primary key check (char_length(key) <= 200),
  phone text not null check (char_length(phone) <= 20),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.phones enable row level security;

drop policy if exists "phones_read"   on public.phones;
drop policy if exists "phones_insert" on public.phones;
drop policy if exists "phones_update" on public.phones;
drop policy if exists "phones_delete" on public.phones;
create policy "phones_read"   on public.phones for select to authenticated using (true);
create policy "phones_insert" on public.phones for insert to authenticated with check (updated_by = auth.uid());
create policy "phones_update" on public.phones for update to authenticated using (true) with check (updated_by = auth.uid());
create policy "phones_delete" on public.phones for delete to authenticated using (true);

revoke all on public.phones from anon;
