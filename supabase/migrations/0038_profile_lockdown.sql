-- 프로필 직접 쓰기 차단.
-- 로그인한 사용자가 자기 profile 행을 직접 써서
--   · 스스로 관리자(is_admin)가 되거나,
--   · register_profile 의 명단 대조 없이 직접 insert 로 가입하거나,
--   · 가입한 뒤 이름·팀을 다른 사람 것으로 바꾸던 구멍을 막는다.
-- (팀명을 '사무국'으로 가입하는 예외 경로(0020 register_profile)는 정해 둔 정책이라 그대로 남는다.)
--
-- 원인: 0003 의 profile_insert_own / profile_update_own 은 is_admin 칸(0007)이 생기기 전에
-- 만든 정책이라, 본인 행이면 모든 칸을 쓸 수 있었다.
--
-- 앱은 profile 을 직접 쓰지 않는다.
--   가입        → register_profile()  (security definer, 명단 대조)
--   관리자 지정 → set_admin()         (security definer, 관리자만)
-- 두 함수는 소유자 권한으로 돌아 아래 정책 삭제·권한 회수의 영향을 받지 않는다.
--
-- 적용 후 점검(읽기 전용). 이 구멍을 이미 쓴 계정이 있는지 보고, 있으면 바로잡으세요.
--   1) 관리자 목록이 예상과 같은지
--        select name, team from profile where is_admin order by name;
--   2) 명단 대조 없이 들어온 계정(사무국 팀 제외).
--      처음 관리자를 SQL로 직접 만든 계정이나, 명단에서 지운 연수생도 여기 나올 수 있다.
--        select p.name, p.team, p.created_at from profile p
--         where not exists (select 1 from roster r where r.claimed_by = p.user_id)
--           and regexp_replace(lower(p.team), '\s+', '', 'g') <> '사무국'
--         order by p.created_at;
--   3) 가입한 뒤 이름·팀을 바꾼 계정
--        select p.name, p.team, r.name as roster_name, r.team as roster_team
--          from profile p join roster r on r.claimed_by = p.user_id
--         where r.norm <> regexp_replace(lower(p.team), '\s+', '', 'g') || '|'
--                          || regexp_replace(lower(p.name), '\s+', '', 'g');

drop policy if exists profile_insert_own on profile;
drop policy if exists profile_update_own on profile;

-- 정책이 실수로 다시 생겨도 쓰기가 열리지 않도록 테이블 권한도 회수한다(읽기는 유지).
revoke insert, update, delete, truncate on profile from anon, authenticated;
revoke select on profile from anon;
