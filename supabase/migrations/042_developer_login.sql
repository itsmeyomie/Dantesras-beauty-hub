-- =====================================================================
-- 042 – The developer's own login (not a staff account), former staff, and a support-fee note
--
--   * developers sign in with their own email + password, kept only in the private "developers"
--     table. The owner cannot see, deactivate or touch this account – it is not in "staff" at all.
--   * when the owner switches a staff member off, the "when" (and an optional reason) is kept;
--     the Team screen can now list them separately as "Former staff" instead of showing everyone
--     who ever left, so 10 people leaving does not clutter the active list. Nothing about their
--     past sales, commission or attendance changes.
--   * a small note only the developer can read or change: is this month's support fee marked paid.
--     It is just a note – it never blocks the owner out of anything.
--
-- Only adds things: no staff row, sale or payment already saved is changed.
-- =====================================================================

-- ---------- developers: their own credentials and sessions ----------
alter table developers add column if not exists name text;
alter table developers add column if not exists password_hash text;
alter table developers add column if not exists fails int not null default 0;
alter table developers add column if not exists lock_until timestamptz;

create table if not exists developer_sessions (
  token_hash text primary key,
  email      text not null references developers(email) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
alter table developer_sessions enable row level security;  -- no policy: only reachable through the functions below
revoke all on developer_sessions, developers from anon, authenticated;

-- Returns {ok:false, error} rather than raising on a wrong password: a raised exception would
-- undo the "fails" count in the same breath it is written (one statement = one transaction),
-- so the lockout could never add up. Only "too many tries" still raises – nothing new needs
-- saving there, the lock itself was already saved by an earlier, successful call.
create or replace function developer_login(p_email text, p_password text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare d developers; v_email text := lower(trim(coalesce(p_email, ''))); v_token text;
begin
  select * into d from developers where email = v_email;
  if d.email is not null and d.lock_until is not null and d.lock_until > now() then
    raise exception 'Too many wrong tries. Wait a minute.';
  end if;
  if d.email is null or d.password_hash is null or d.password_hash <> crypt(coalesce(p_password, ''), d.password_hash) then
    if d.email is not null then
      update developers set
             lock_until = case when fails + 1 >= 5 then now() + interval '60 seconds' else lock_until end,
             fails = case when fails + 1 >= 5 then 0 else fails + 1 end
       where email = v_email;
    end if;
    return jsonb_build_object('ok', false, 'error', 'Wrong email or password');
  end if;
  update developers set fails = 0, lock_until = null where email = v_email;
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into developer_sessions(token_hash, email, expires_at) values (portal_hash(v_token), v_email, now() + interval '30 days');
  return jsonb_build_object('ok', true, 'token', v_token, 'email', d.email, 'name', d.name);
end $$;
grant execute on function developer_login(text, text) to anon, authenticated;

-- token → the signed-in developer (never raises; null means "not signed in")
create or replace function developer_session(p_token text) returns developers
language plpgsql stable security definer set search_path = public, extensions as $$
declare d developers;
begin
  select dv.* into d from developer_sessions ds join developers dv on dv.email = ds.email
   where ds.token_hash = portal_hash(coalesce(p_token, '')) and ds.expires_at > now();
  return d;
end $$;
revoke execute on function developer_session(text) from public, anon, authenticated;

create or replace function developer_logout(p_token text) returns void
language sql security definer set search_path = public as $$
  delete from developer_sessions where token_hash = portal_hash(coalesce(p_token, ''))
$$;
grant execute on function developer_logout(text) to anon, authenticated;

create or replace function developer_set_password(p_token text, p_new text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare d developers := developer_session(p_token);
begin
  if d.email is null then raise exception 'DEV_SESSION: Please sign in again'; end if;
  if length(coalesce(p_new, '')) < 8 then raise exception 'Use a password of at least 8 characters'; end if;
  update developers set password_hash = crypt(p_new, gen_salt('bf')) where email = d.email;
  delete from developer_sessions where email = d.email and token_hash <> portal_hash(p_token);
end $$;
grant execute on function developer_set_password(text, text) to anon, authenticated;

-- every existing dev_… function below goes through this instead of a staff session
-- (its return type changes from "staff" to "developers", so the old one must be dropped first)
drop function if exists dev_caller(text);
create or replace function dev_caller(p_token text) returns developers
language plpgsql security definer set search_path = public, extensions as $$
declare d developers := developer_session(p_token);
begin
  if d.email is null then raise exception 'DEV_SESSION: Please sign in again'; end if;
  return d;
end $$;
revoke execute on function dev_caller(text) from public, anon, authenticated;

-- unchanged except the staff list also carries when/why someone left
create or replace function dev_overview(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c app_control;
begin
  perform dev_caller(p_token);
  select * into c from app_control where id = 1;
  return jsonb_build_object(
    'control', to_jsonb(c),
    'counts', jsonb_build_object(
      'staff', (select count(*) from staff where account_status = 'approved' and active),
      'staff_pending', (select count(*) from staff where account_status = 'pending'),
      'clients', (select count(*) from clients),
      'bookings_today', (select count(*) from bookings where salon_day(coalesce(scheduled_at, created_at)) = salon_day(now())),
      'bookings_7d', (select count(*) from bookings where created_at > now() - interval '7 days'),
      'sales_7d', (select count(*) from sales where sold_at > now() - interval '7 days'),
      'staff_sessions', (select count(*) from staff_sessions where expires_at > now()),
      'client_sessions', (select count(*) from portal_sessions where expires_at > now()),
      'phones', (select count(*) from push_devices),
      'errors_24h', (select count(*) from app_errors where at > now() - interval '24 hours'),
      'push_failed_7d', (select count(*) from notifications where push_error is not null and created_at > now() - interval '7 days'),
      'push_waiting', (select count(*) from notifications where pushed_at is null and created_at < now() - interval '10 minutes'),
      'mpesa_failed_7d', (select count(*) from mpesa_stk_requests where status in ('failed', 'timeout') and created_at > now() - interval '7 days'),
      'db_size', pg_size_pretty(pg_database_size(current_database()))),
    'errors', coalesce((select jsonb_agg(to_jsonb(e) order by e.at desc) from (select * from app_errors order by at desc limit 50) e), '[]'::jsonb),
    'push_failures', coalesce((select jsonb_agg(jsonb_build_object('at', n.created_at, 'title', n.title, 'error', n.push_error) order by n.created_at desc)
        from (select * from notifications where push_error is not null order by created_at desc limit 20) n), '[]'::jsonb),
    'mpesa_failures', coalesce((select jsonb_agg(jsonb_build_object('at', m.created_at, 'purpose', m.purpose, 'amount', m.amount, 'status', m.status, 'reason', m.result_desc) order by m.created_at desc)
        from (select * from mpesa_stk_requests where status in ('failed', 'timeout') order by created_at desc limit 20) m), '[]'::jsonb),
    'staff', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'email', s.email, 'roles', s.roles,
        'account_status', s.account_status, 'active', s.active, 'last_login', s.last_login, 'developer', is_developer_email(s.email),
        'left_at', s.left_at, 'left_reason', s.left_reason,
        'sessions', (select count(*) from staff_sessions ss where ss.staff_id = s.id and ss.expires_at > now())) order by s.last_login desc nulls last, s.name)
        from staff s), '[]'::jsonb)
  );
end $$;

-- unchanged except the type of what dev_caller() now returns
create or replace function dev_set_control(p_token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare d developers := dev_caller(p_token);
begin
  update app_control set
    paused              = coalesce((p->>'paused')::boolean, paused),
    pause_message       = coalesce(nullif(trim(p->>'pause_message'), ''), pause_message),
    maintenance         = coalesce((p->>'maintenance')::boolean, maintenance),
    maintenance_message = coalesce(nullif(trim(p->>'maintenance_message'), ''), maintenance_message),
    banner              = case when p ? 'banner' then nullif(trim(p->>'banner'), '') else banner end,
    min_version_code    = coalesce((p->>'min_version_code')::int, min_version_code),
    updated_at = now(), updated_by = d.email
  where id = 1;
  return app_status();
end $$;

-- is the signed-in token a developer? (never raises; used only to decide what the app shows)
create or replace function dev_check(p_token text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
begin
  return (developer_session(p_token)).email is not null;
end $$;
grant execute on function dev_check(text) to anon, authenticated;

-- a developer account no longer needs a staff row to switch off the pause during a pause
create or replace function service_gate(p_email text) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if service_paused() and not is_developer_email(p_email) then
    raise exception 'SERVICE_PAUSED: %', (select pause_message from app_control where id = 1);
  end if;
end $$;

-- dev_staff_active no longer needs to protect "yourself" (a developer is not a staff row any more)
create or replace function dev_staff_active(p_token text, p_id uuid, p_active boolean) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform dev_caller(p_token);
  update staff set active = p_active where id = p_id;
  if not p_active then delete from staff_sessions where staff_id = p_id; end if;
end $$;

-- a client is looked up by name / phone / email only when asked – never listed by default
create or replace function dev_client_lookup(p_token text, p_q text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_q text := trim(coalesce(p_q, ''));
begin
  perform dev_caller(p_token);
  if v_q = '' then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(x order by x.last_seen desc nulls last) from (
    select c.id, c.name, c.email, c.phone, c.created_at,
           (select max(ps.last_seen) from portal_sessions ps where ps.client_id = c.id) as last_seen,
           (select count(*) from portal_sessions ps where ps.client_id = c.id and ps.expires_at > now()) as sessions
      from clients c
     where c.name ilike '%' || v_q || '%' or c.email ilike '%' || v_q || '%' or c.phone ilike '%' || v_q || '%'
     order by c.created_at desc limit 20) x), '[]'::jsonb);
end $$;
revoke execute on function dev_clients(text, text) from public, anon, authenticated;

-- ---------- former staff ----------
alter table staff add column if not exists left_at timestamptz;
alter table staff add column if not exists left_reason text;
grant select (left_at, left_reason) on staff to anon, authenticated;

create or replace function staff_track_leaving() returns trigger
language plpgsql as $$
begin
  if new.active and not old.active then new.left_at := null; new.left_reason := null;
  elsif not new.active and old.active and new.left_at is null then new.left_at := now();
  end if;
  return new;
end $$;
drop trigger if exists staff_track_leaving on staff;
create trigger staff_track_leaving before update of active on staff
  for each row execute function staff_track_leaving();

-- owner only: set / clear why someone left (the "active" toggle already sets when)
-- unchanged except the two new columns, so the Team screen can show former staff
create or replace view v_staff_balances with (security_invoker = true) as
select sf.id as staff_id, sf.name, sf.active, sf.payout_schedule, sf.basic_salary,
       coalesce((select sum(amount) from staff_earnings e where e.staff_id = sf.id and e.kind = 'commission'),0) as commission_total,
       coalesce((select sum(amount) from staff_earnings e where e.staff_id = sf.id and e.kind = 'transport'),0) as transport_total,
       coalesce((select sum(amount) from staff_payouts p where p.staff_id = sf.id and p.kind in ('payout','advance')),0) as paid_out,
       coalesce((select sum(amount) from staff_earnings e where e.staff_id = sf.id),0)
         + coalesce((select sum(a.amount) from staff_pay_adjustments a left join sales s on s.id = a.sale_id
                      where a.staff_id = sf.id and (a.sale_id is null or s.status = 'completed')),0)
         - coalesce((select sum(amount) from staff_payouts p where p.staff_id = sf.id and p.kind in ('payout','advance')),0) as unpaid,
       coalesce((select sum(a.amount) from staff_pay_adjustments a left join sales s on s.id = a.sale_id
                  where a.staff_id = sf.id and (a.sale_id is null or s.status = 'completed')),0) as adjustments_total,
       coalesce((select sum(amount) from staff_earnings e where e.staff_id = sf.id),0)
         + coalesce((select sum(a.amount) from staff_pay_adjustments a left join sales s on s.id = a.sale_id
                      where a.staff_id = sf.id and (a.sale_id is null or s.status = 'completed')),0) as earned_total,
       sf.left_at, sf.left_reason
from staff sf;

create or replace function staff_set_left_reason(p_token text, p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare me staff := staff_session(p_token);
begin
  if not ('owner' = any(me.roles) or staff_areas(me.roles) && array['team']) then raise exception 'Your role cannot do this'; end if;
  update staff set left_reason = nullif(trim(p_reason), '') where id = p_id;
end $$;
grant execute on function staff_set_left_reason(text, uuid, text) to anon, authenticated;

-- ---------- a note only the developer can see: this month's support fee ----------
create table if not exists developer_support_log (
  id         int generated always as identity primary key,
  month      date not null unique,   -- always the 1st of the month
  paid       boolean not null default false,
  amount_kes numeric(12,2),
  note       text,
  updated_at timestamptz not null default now()
);
alter table developer_support_log enable row level security;
revoke all on developer_support_log from anon, authenticated;

create or replace function dev_support_get(p_token text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform dev_caller(p_token);
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.month desc) from (select * from developer_support_log order by month desc limit 24) x), '[]'::jsonb);
end $$;
grant execute on function dev_support_get(text) to anon, authenticated;

-- p = { month: '2026-12-01', paid: true, amount_kes?: 1000, note?: '' }
create or replace function dev_support_set(p_token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v_month date := date_trunc('month', (p->>'month')::date)::date;
begin
  perform dev_caller(p_token);
  if v_month is null then raise exception 'Give a month'; end if;
  insert into developer_support_log(month, paid, amount_kes, note, updated_at)
  values (v_month, coalesce((p->>'paid')::boolean, false), nullif(p->>'amount_kes', '')::numeric, nullif(trim(p->>'note'), ''), now())
  on conflict (month) do update set paid = excluded.paid, amount_kes = coalesce(excluded.amount_kes, developer_support_log.amount_kes),
    note = excluded.note, updated_at = now();
  return (select to_jsonb(x) from developer_support_log x where month = v_month);
end $$;
grant execute on function dev_support_set(text, jsonb) to anon, authenticated;
