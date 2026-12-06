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
