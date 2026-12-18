-- 테스트베드실 예약.
-- 연수생이 날짜와 시간(1시간 단위, 매일 08–20시)을 골라 신청하면 관리자가 승인·반려한다.
-- 같은 시간의 대기 신청은 여럿 받을 수 있고, 하나를 승인하면 겹치는 나머지 대기 신청은
-- 자동으로 반려된다. 승인된 예약끼리는 DB 제약으로 겹칠 수 없다.
-- 관리자는 승인한 예약을 끝나기 전까지 취소할 수 있다(잘못 승인했거나 방을 쓸 수 없게 됐을 때).
--
-- 공개 스위치: policy.testbed_open() 이 false(기본)인 동안에는 관리자만 신청·조회할 수 있다.
--   연수생에게 열 때는(화면의 관리자 전용 조건도 함께 풀면서) 아래 한 줄을 실행한다.
--     create or replace function policy.testbed_open() returns boolean language sql stable as $$ select true $$;
--   이 파일을 다시 실행해도 스위치는 되돌아가지 않는다(함수가 없을 때만 만든다).
--
-- 보안 원칙:
--   · 표에 직접 쓰기(insert/update/delete) 정책을 두지 않는다 → 아래 함수로만 쓴다.
--   · 함수는 security definer + search_path='' + 스키마 정규화, auth.uid() 가 없으면 거부한다.
--   · 실행 권한은 authenticated 에만 준다(PUBLIC·anon 회수).
--   · 기간은 유한하고 비어 있지 않아야 한다(열린 구간·무한대로 방을 잠그는 문제 방지).
--
-- 다시 실행해도 안전하다(if not exists / create or replace / drop policy if exists).

-- 신청 가능 범위(앱 src/lib/testbed.ts 와 짝). 운영 시간은 좌석과 같은
-- policy.open_time() / policy.close_time() 을 그대로 쓴다.
create or replace function policy.testbed_book_ahead() returns interval
language sql immutable as $$ select interval '30 days' $$;

do $$ begin
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'policy' and p.proname = 'testbed_open'
  ) then
    create function policy.testbed_open() returns boolean
    language sql stable as $f$ select false $f$;
  end if;
end $$;

create table if not exists testbed_booking (
  id            uuid        primary key default gen_random_uuid(),
  user_id       uuid        not null references auth.users(id) on delete cascade,
  period        tstzrange   not null,
  purpose       text        not null default '' check (char_length(purpose) <= 200),
  status        text        not null default 'pending'
                check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  reject_reason text        check (reject_reason is null or char_length(reject_reason) <= 200),
  decided_by    uuid        references auth.users(id) on delete set null,
  decided_at    timestamptz,
  cancelled_by  uuid        references auth.users(id) on delete set null,
  cancel_reason text        check (cancel_reason is null or char_length(cancel_reason) <= 200),
  cancelled_at  timestamptz,
  created_at    timestamptz not null default now(),

  constraint testbed_period_finite check (
    not isempty(period) and not lower_inf(period) and not upper_inf(period)
    and isfinite(lower(period)) and isfinite(upper(period))
    and lower_inc(period) and not upper_inc(period)
  ),
  -- 승인된 예약끼리는 시간이 겹칠 수 없다(동시 승인도 여기서 막힌다).
  constraint testbed_no_overlap exclude using gist (period with &&) where (status = 'approved')
);

create index if not exists testbed_booking_user_idx
  on testbed_booking (user_id, created_at desc);
create index if not exists testbed_booking_active_period_idx
  on testbed_booking using gist (period) where status in ('pending', 'approved');

-------------------------------------------------------------------- 권한
alter table testbed_booking enable row level security;

-- 본인 신청만 보고, 관리자는 전부 본다. 쓰기 정책은 없다(함수로만 쓴다).
drop policy if exists testbed_read_own on testbed_booking;
create policy testbed_read_own on testbed_booking
  for select to authenticated using (user_id = auth.uid());

drop policy if exists testbed_read_admin on testbed_booking;
create policy testbed_read_admin on testbed_booking
  for select to authenticated using (public.is_admin());

revoke all on testbed_booking from anon;
revoke insert, update, delete, truncate, references, trigger on testbed_booking from authenticated;
grant select on testbed_booking to authenticated;

-------------------------------------------------------------------- 신청
create or replace function request_testbed(p_start timestamptz, p_end timestamptz, p_purpose text default '')
returns public.testbed_booking
language plpgsql security definer set search_path = '' as $$
declare
  uid     uuid := auth.uid();
  ltz     text := 'Asia/Seoul';
  s_local timestamp;
  e_local timestamp;
  r       public.testbed_booking;
begin
  if uid is null then
    raise exception '로그인이 필요합니다';
  end if;
  if not (policy.testbed_open() or public.is_admin()) then
    raise exception '테스트베드실 예약은 아직 준비 중입니다';
  end if;
  if not exists (select 1 from public.profile where user_id = uid) then
    raise exception '프로필을 등록한 뒤 신청할 수 있습니다';
  end if;
  if p_start is null or p_end is null or p_end <= p_start then
    raise exception '시작·종료 시각이 올바르지 않습니다';
  end if;

  s_local := p_start at time zone ltz;
  e_local := p_end at time zone ltz;
  if date_trunc('hour', s_local) <> s_local or date_trunc('hour', e_local) <> e_local then
    raise exception '테스트베드실은 1시간 단위로만 신청할 수 있습니다';
  end if;
  if s_local::time < policy.open_time()
     or e_local::time > policy.close_time()
     or s_local::date <> e_local::date then
    raise exception '테스트베드실은 %부터 %까지만 신청할 수 있습니다',
      to_char(policy.open_time()::interval, 'HH24:MI'),
      to_char(policy.close_time()::interval, 'HH24:MI');
  end if;
  if p_start <= now() then
    raise exception '지난 시간은 신청할 수 없습니다';
  end if;
  if p_start > now() + policy.testbed_book_ahead() then
    raise exception '테스트베드실은 %일 앞까지만 신청할 수 있습니다',
      extract(day from policy.testbed_book_ahead())::int;
  end if;
  if char_length(coalesce(p_purpose, '')) > 200 then
    raise exception '사용 목적은 200자 이내로 적어 주세요';
  end if;

  -- 신청·승인·취소를 한 줄로 세워 겹침 판정을 일관되게 한다(신청량이 적어 전역 잠금으로 충분).
  perform pg_advisory_xact_lock(hashtext('testbed_booking'));

  -- 본인의 다른 신청과 겹치면 안 된다. 승인 없이 시작 시간이 지난 대기 신청은 더 이상
  -- 승인될 수 없으므로 막지 않는다.
  if exists (
    select 1 from public.testbed_booking b
     where b.user_id = uid
       and (b.status = 'approved' or (b.status = 'pending' and lower(b.period) > now()))
       and b.period && tstzrange(p_start, p_end, '[)')
  ) then
    raise exception '이미 신청한 시간과 겹칩니다';
  end if;

  if exists (
    select 1 from public.testbed_booking b
     where b.status = 'approved'
       and b.period && tstzrange(p_start, p_end, '[)')
  ) then
    raise exception '이미 예약이 확정된 시간입니다. 다른 시간을 골라 주세요';
  end if;

  insert into public.testbed_booking (user_id, period, purpose)
  values (uid, tstzrange(p_start, p_end, '[)'), btrim(coalesce(p_purpose, '')))
  returning * into r;
  return r;
end;
$$;

-------------------------------------------------------------------- 취소(본인)
-- 대기 중이면 언제든, 승인된 예약은 시작 전까지 취소할 수 있다.
create or replace function cancel_testbed(p_id uuid)
returns public.testbed_booking
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  r   public.testbed_booking;
begin
  if uid is null then
    raise exception '로그인이 필요합니다';
  end if;

  perform pg_advisory_xact_lock(hashtext('testbed_booking'));

  select * into r from public.testbed_booking where id = p_id for update;
  if not found or r.user_id is distinct from uid then
    raise exception '본인 신청만 취소할 수 있습니다';
  end if;
  if r.status not in ('pending', 'approved') then
    raise exception '이미 처리가 끝난 신청입니다';
  end if;
  if r.status = 'approved' and lower(r.period) <= now() then
    raise exception '이미 시작된 예약은 취소할 수 없습니다';
  end if;

  update public.testbed_booking
     set status = 'cancelled', cancelled_by = uid, cancelled_at = now()
   where id = p_id
  returning * into r;
  return r;
end;
$$;

-------------------------------------------------------------------- 승인·반려(관리자)
-- 승인하면 같은 시간에 겹치는 다른 대기 신청은 자동 반려된다.
create or replace function admin_decide_testbed(p_id uuid, p_approve boolean, p_reason text default null)
returns public.testbed_booking
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  r   public.testbed_booking;
begin
  if uid is null or not public.is_admin() then
    raise exception '관리자만 처리할 수 있습니다';
  end if;
  if p_approve is null then
    raise exception '승인 여부가 필요합니다';
  end if;
  if char_length(coalesce(p_reason, '')) > 200 then
    raise exception '반려 사유는 200자 이내로 적어 주세요';
  end if;

  perform pg_advisory_xact_lock(hashtext('testbed_booking'));

  select * into r from public.testbed_booking where id = p_id for update;
  if not found then
    raise exception '신청을 찾을 수 없습니다';
  end if;
  if r.status <> 'pending' then
    raise exception '이미 처리된 신청입니다';
  end if;

  if p_approve then
    if lower(r.period) <= now() then
      raise exception '시작 시간이 지난 신청은 승인할 수 없습니다';
    end if;
    begin
      update public.testbed_booking
         set status = 'approved', decided_by = uid, decided_at = now(), reject_reason = null
       where id = p_id
      returning * into r;
    exception when exclusion_violation then
      raise exception '같은 시간에 이미 승인된 예약이 있습니다';
    end;

    update public.testbed_booking b
       set status = 'rejected', decided_by = uid, decided_at = now(),
           reject_reason = '같은 시간에 다른 신청이 승인되었습니다'
     where b.status = 'pending'
       and b.id <> r.id
       and b.period && r.period;
  else
    update public.testbed_booking
       set status = 'rejected', decided_by = uid, decided_at = now(),
           reject_reason = nullif(btrim(coalesce(p_reason, '')), '')
     where id = p_id
    returning * into r;
  end if;

  return r;
end;
$$;

-------------------------------------------------------------------- 승인 취소(관리자)
-- 승인된 예약을 끝나기 전까지 취소한다(잘못 승인, 방 사용 불가 등). 자동 반려된 신청은 되살리지 않는다.
create or replace function admin_cancel_testbed(p_id uuid, p_reason text default null)
returns public.testbed_booking
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  r   public.testbed_booking;
begin
  if uid is null or not public.is_admin() then
    raise exception '관리자만 처리할 수 있습니다';
  end if;
  if char_length(coalesce(p_reason, '')) > 200 then
    raise exception '취소 사유는 200자 이내로 적어 주세요';
  end if;

  perform pg_advisory_xact_lock(hashtext('testbed_booking'));

  select * into r from public.testbed_booking where id = p_id for update;
  if not found then
    raise exception '신청을 찾을 수 없습니다';
  end if;
  if r.status <> 'approved' then
    raise exception '승인된 예약만 취소할 수 있습니다';
  end if;
  if upper(r.period) <= now() then
    raise exception '이미 끝난 예약입니다';
  end if;

  update public.testbed_booking
     set status = 'cancelled', cancelled_by = uid, cancelled_at = now(),
         cancel_reason = nullif(btrim(coalesce(p_reason, '')), '')
   where id = p_id
  returning * into r;
  return r;
end;
$$;

-------------------------------------------------------------------- 조회
-- 달력용: 승인된(확정) 시간만 돌려준다. 누가 예약했는지는 주지 않는다.
create or replace function testbed_busy(p_from timestamptz, p_to timestamptz)
returns table (period tstzrange)
language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception '로그인이 필요합니다';
  end if;
  if not (policy.testbed_open() or public.is_admin()) then
    raise exception '테스트베드실 예약은 아직 준비 중입니다';
  end if;
  if not exists (select 1 from public.profile where user_id = auth.uid()) then
    raise exception '프로필을 등록한 뒤 이용할 수 있습니다';
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '62 days' then
    raise exception '조회 기간이 올바르지 않습니다';
  end if;
  return query
    select b.period
      from public.testbed_booking b
     where b.status = 'approved'
       and b.period && tstzrange(p_from, p_to, '[)')
     order by lower(b.period);
end;
$$;

-- 관리자 접수 목록: 최근 30일 이후에 끝나는 신청 전부(신청자 이름·팀 포함).
create or replace function admin_list_testbed()
returns table (
  id            uuid,
  user_id       uuid,
  name          text,
  team          text,
  period        tstzrange,
  purpose       text,
  status        text,
  reject_reason text,
  decided_at    timestamptz,
  cancelled_by  uuid,
  cancel_reason text,
  created_at    timestamptz
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception '관리자만 볼 수 있습니다';
  end if;
  return query
    select b.id, b.user_id, p.name, p.team, b.period, b.purpose, b.status,
           b.reject_reason, b.decided_at, b.cancelled_by, b.cancel_reason, b.created_at
      from public.testbed_booking b
      left join public.profile p on p.user_id = b.user_id
     where upper(b.period) > now() - interval '30 days'
     order by lower(b.period), b.created_at;
end;
$$;

revoke all on function request_testbed(timestamptz, timestamptz, text) from public, anon;
revoke all on function cancel_testbed(uuid) from public, anon;
revoke all on function admin_decide_testbed(uuid, boolean, text) from public, anon;
revoke all on function admin_cancel_testbed(uuid, text) from public, anon;
revoke all on function testbed_busy(timestamptz, timestamptz) from public, anon;
revoke all on function admin_list_testbed() from public, anon;
grant execute on function request_testbed(timestamptz, timestamptz, text) to authenticated;
grant execute on function cancel_testbed(uuid) to authenticated;
grant execute on function admin_decide_testbed(uuid, boolean, text) to authenticated;
grant execute on function admin_cancel_testbed(uuid, text) to authenticated;
grant execute on function testbed_busy(timestamptz, timestamptz) to authenticated;
grant execute on function admin_list_testbed() to authenticated;

-- 실시간 반영(승인되면 연수생 화면이 스스로 갱신). Supabase 환경에서만 적용된다.
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'testbed_booking'
     ) then
    alter publication supabase_realtime add table testbed_booking;
  end if;
end $$;
