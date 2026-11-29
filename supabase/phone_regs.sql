-- 전화번호 등록자 기록 (Supabase > SQL Editor 에 통째로 붙여 넣고 Run. 한 번만)
--
--   phone_regs : 누가 어떤 번호를 등록했는지. 같은 사람의 번호를 여러 팀원이 등록하면 모두 남습니다.
--                전화번호(phones)가 지워지면 함께 지워지고, 보좌진이 의원실을 옮겨 번호가 따라가면 함께 따라갑니다.
--                팀원은 모두 읽을 수 있고, 자기 기록만 쓰고 지울 수 있습니다. 로그인하지 않은 사람에게는 보이지 않습니다.

create table if not exists public.phone_regs (
  key text not null references public.phones(key) on update cascade on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  phone text not null check (char_length(phone) <= 20),
  at timestamptz not null default now(),
  primary key (key, user_id)
);

alter table public.phone_regs enable row level security;

drop policy if exists "phone_regs_read"   on public.phone_regs;
drop policy if exists "phone_regs_insert" on public.phone_regs;
drop policy if exists "phone_regs_update" on public.phone_regs;
drop policy if exists "phone_regs_delete" on public.phone_regs;
create policy "phone_regs_read"   on public.phone_regs for select to authenticated using (true);
create policy "phone_regs_insert" on public.phone_regs for insert to authenticated with check (user_id = auth.uid());
create policy "phone_regs_update" on public.phone_regs for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "phone_regs_delete" on public.phone_regs for delete to authenticated using (user_id = auth.uid());

revoke all on public.phone_regs from anon;

-- 지금까지 저장된 번호는 마지막으로 저장한 팀원을 등록자로 채워 둡니다
insert into public.phone_regs (key, user_id, phone, at)
select key, updated_by, phone, updated_at from public.phones where updated_by is not null
on conflict (key, user_id) do nothing;
