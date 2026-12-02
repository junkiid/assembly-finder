-- Supabase 대시보드 > SQL Editor 에 통째로 붙여 넣고 Run 하세요. (한 번만)
--
-- 저장하는 것
--   profiles : 팀원이 정한 표시 이름 (모든 팀원이 볼 수 있음)
--   marks    : "내가 아는 사람" 표시 (모든 팀원이 볼 수 있음 → 팀 모드에서 합쳐 보임)
--   memos    : 메모 (본인만 볼 수 있음)
-- key 형식: 의원 'm:<의원코드>' / 보좌진 's:<의원코드>:<이름>'

create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 20),
  updated_at timestamptz not null default now()
);

create table if not exists public.marks (
  user_id uuid not null references auth.users(id) on delete cascade,
  key text not null check (char_length(key) <= 200),
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);

create table if not exists public.memos (
  user_id uuid not null references auth.users(id) on delete cascade,
  key text not null check (char_length(key) <= 200),
  memo text not null check (char_length(memo) <= 500),
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

alter table public.profiles enable row level security;
alter table public.marks    enable row level security;
alter table public.memos    enable row level security;

-- profiles: 로그인한 팀원은 모두 읽고, 자기 것만 쓴다
drop policy if exists "profiles_read"   on public.profiles;
drop policy if exists "profiles_insert" on public.profiles;
drop policy if exists "profiles_update" on public.profiles;
create policy "profiles_read"   on public.profiles for select to authenticated using (true);
create policy "profiles_insert" on public.profiles for insert to authenticated with check (user_id = auth.uid());
create policy "profiles_update" on public.profiles for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- marks: 로그인한 팀원은 모두 읽고, 자기 표시만 추가·삭제한다
drop policy if exists "marks_read"   on public.marks;
drop policy if exists "marks_insert" on public.marks;
drop policy if exists "marks_delete" on public.marks;
create policy "marks_read"   on public.marks for select to authenticated using (true);
create policy "marks_insert" on public.marks for insert to authenticated with check (user_id = auth.uid());
create policy "marks_delete" on public.marks for delete to authenticated using (user_id = auth.uid());

-- memos: 본인 것만 읽고 쓴다 (다른 팀원에게는 보이지 않음)
drop policy if exists "memos_own_select" on public.memos;
drop policy if exists "memos_own_insert" on public.memos;
drop policy if exists "memos_own_update" on public.memos;
drop policy if exists "memos_own_delete" on public.memos;
create policy "memos_own_select" on public.memos for select to authenticated using (user_id = auth.uid());
create policy "memos_own_insert" on public.memos for insert to authenticated with check (user_id = auth.uid());
create policy "memos_own_update" on public.memos for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "memos_own_delete" on public.memos for delete to authenticated using (user_id = auth.uid());

-- 로그인하지 않은 사람(anon)에게는 아무 권한도 주지 않는다
revoke all on public.profiles, public.marks, public.memos from anon;
grant select, insert, update, delete on public.profiles, public.marks, public.memos to authenticated;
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

-- 국회 Open API 갱신 시각 추적 (Supabase > SQL Editor 에 통째로 붙여 넣고 Run. 한 번만)
--
--   30분마다(매시 5분·35분) 국회의원 인적사항 API를 불러서, 명단의 '지문(요약값)'만 저장하고
--   지난번과 달라졌으면 "이 시각에 API가 갱신됨"으로 기록한다. 명단 자체는 저장하지 않는다.
--   인증키는 Supabase Vault 에 'assembly_api_key' 이름으로 넣어 둔다 (아래 맨 끝 참고).
--   기록(api_watch_log)은 관리자만 볼 수 있다.

create extension if not exists pg_net;
create extension if not exists pg_cron;
create extension if not exists pgcrypto with schema extensions;

create schema if not exists private;
revoke all on schema private from anon, authenticated, public;

-- 확인 기록: 한 번 확인할 때마다 한 줄
create table if not exists public.api_watch_log (
  id bigserial primary key,
  checked_at timestamptz not null,          -- API에 요청을 보낸 시각
  ok boolean not null,
  rows int,                                 -- 받은 의원 수
  fp text,                                  -- 명단 지문 (요약값)
  changed boolean not null default false,   -- 지난번과 달라졌는지
  changed_members int,                      -- 달라진 의원실 수
  note text
);
create index if not exists api_watch_log_checked_at on public.api_watch_log (checked_at desc);
alter table public.api_watch_log enable row level security;
drop policy if exists "api_watch_log_admin_read" on public.api_watch_log;
create policy "api_watch_log_admin_read" on public.api_watch_log for select to authenticated using (public.is_admin());
revoke all on public.api_watch_log from anon;

-- 의원실별 지문 (어느 의원실이 바뀌었는지 세기 위해) / 응답 기다리는 요청
create table if not exists private.api_watch_state (code text primary key, h text not null);
create table if not exists private.api_watch_pending (
  batch_id bigint not null, page int not null, request_id bigint not null, sent_at timestamptz not null default now(),
  primary key (batch_id, page)
);
create sequence if not exists private.api_watch_batch;

create or replace function private.api_watch_tick() returns void
language plpgsql security definer set search_path = public, private, extensions as $$
declare
  b record; rows_all jsonb; n_resp int; n_need int; bad text; fp_now text; fp_prev text; n_changed int;
  k text; new_batch bigint; p int;
begin
  -- 1) 지난번 보낸 요청의 응답 처리
  for b in select batch_id, min(sent_at) as sent_at, count(*) as pages from private.api_watch_pending group by batch_id order by batch_id loop
    select count(*), string_agg(case when r.status_code is distinct from 200 then coalesce(r.status_code::text, 'err') || ' ' || coalesce(left(r.error_msg, 80), '') end, '; ')
      into n_resp, bad
      from private.api_watch_pending q join net._http_response r on r.id = q.request_id
      where q.batch_id = b.batch_id;
    n_need := b.pages;
    if n_resp < n_need then
      if b.sent_at < now() - interval '25 minutes' then
        insert into public.api_watch_log (checked_at, ok, note) values (b.sent_at, false, '응답 없음 (' || n_resp || '/' || n_need || ')');
        delete from private.api_watch_pending where batch_id = b.batch_id;
      end if;
      continue;
    end if;
    if bad is not null then
      insert into public.api_watch_log (checked_at, ok, note) values (b.sent_at, false, 'HTTP 오류: ' || bad);
      delete from private.api_watch_pending where batch_id = b.batch_id;
      continue;
    end if;
    -- 모든 페이지의 row 모으기 (오류 응답이면 RESULT 메시지 기록)
    select coalesce(jsonb_agg(x.row_), '[]'::jsonb), string_agg(x.err, '; ')
      into rows_all, bad
      from (
        select rw.value as row_, null::text as err
          from private.api_watch_pending q join net._http_response r on r.id = q.request_id,
               lateral jsonb_array_elements(coalesce((r.content::jsonb -> 'nwvrqwxyaytdsfvhu' -> 1 -> 'row'), '[]'::jsonb)) rw
          where q.batch_id = b.batch_id
        union all
        select null, (r.content::jsonb -> 'RESULT' ->> 'CODE') || ' ' || (r.content::jsonb -> 'RESULT' ->> 'MESSAGE')
          from private.api_watch_pending q join net._http_response r on r.id = q.request_id
          where q.batch_id = b.batch_id and not (r.content::jsonb ? 'nwvrqwxyaytdsfvhu')
      ) x;
    delete from private.api_watch_pending where batch_id = b.batch_id;
    if bad is not null or jsonb_array_length(rows_all) = 0 then
      insert into public.api_watch_log (checked_at, ok, rows, note) values (b.sent_at, false, jsonb_array_length(rows_all), coalesce('API 오류: ' || bad, '빈 응답'));
      continue;
    end if;
    -- 의원실별 지문: 정당·직책·사무실·선거구·위원회·보좌진 3종
    create temp table if not exists _cur (code text primary key, h text) on commit drop;
    truncate _cur;
    insert into _cur (code, h)
      select e ->> 'MONA_CD', md5(concat_ws('|', e ->> 'HG_NM', e ->> 'POLY_NM', e ->> 'JOB_RES_NM', e ->> 'ASSEM_ADDR', e ->> 'ORIG_NM',
                                     coalesce(e ->> 'CMIT_NM', e ->> 'CMITS'), e ->> 'STAFF', e ->> 'SECRETARY', e ->> 'SECRETARY2'))
        from jsonb_array_elements(rows_all) e where e ->> 'MONA_CD' is not null
      on conflict (code) do nothing;
    select md5(string_agg(code || ':' || h, ',' order by code)) into fp_now from _cur;
    select fp into fp_prev from public.api_watch_log where ok and fp is not null order by checked_at desc, id desc limit 1;
    select count(*) into n_changed from (
      select code, h from _cur except select code, h from private.api_watch_state
      union
      select code, h from private.api_watch_state except select code, h from _cur) d;
    insert into public.api_watch_log (checked_at, ok, rows, fp, changed, changed_members, note)
      values (b.sent_at, true, (select count(*) from _cur), fp_now, fp_prev is not null and fp_now <> fp_prev,
              case when fp_prev is null then null else (select count(distinct code) from (
                select code from _cur c where not exists (select 1 from private.api_watch_state s where s.code = c.code and s.h = c.h)
                union select code from private.api_watch_state s where not exists (select 1 from _cur c where c.code = s.code)) z) end,
              case when fp_prev is null then '첫 기록' end);
    delete from private.api_watch_state;
    insert into private.api_watch_state select code, h from _cur;
  end loop;

  -- 2) 새 요청 보내기 (100명씩 3페이지 = 최대 300명, 국회의원 정수)
  select decrypted_secret into k from vault.decrypted_secrets where name = 'assembly_api_key' limit 1;
  if k is null then
    insert into public.api_watch_log (checked_at, ok, note) values (now(), false, '인증키 없음 (Vault에 assembly_api_key 를 넣어 주세요)');
    return;
  end if;
  new_batch := nextval('private.api_watch_batch');
  for p in 1..3 loop
    insert into private.api_watch_pending (batch_id, page, request_id)
      values (new_batch, p, net.http_get(
        url := 'https://open.assembly.go.kr/portal/openapi/nwvrqwxyaytdsfvhu',
        params := jsonb_build_object('KEY', k, 'Type', 'json', 'pIndex', p::text, 'pSize', '100'),
        headers := jsonb_build_object('User-Agent', 'Mozilla/5.0 (assembly-finder api-watch)'),
        timeout_milliseconds := 30000));
  end loop;
end $$;
revoke all on function private.api_watch_tick() from anon, authenticated, public;

-- 30분마다 실행 (매시 5분, 35분). 같은 이름으로 다시 실행하면 일정만 바뀐다.
select cron.schedule('api-watch', '5,35 * * * *', 'select private.api_watch_tick()');

-- 인증키 넣기 (관리자가 직접, 한 번만): 아래 줄의 따옴표 안을 국회 Open API 인증키로 바꿔서 실행
-- select vault.create_secret('여기에_인증키', 'assembly_api_key', '국회 Open API 인증키');
