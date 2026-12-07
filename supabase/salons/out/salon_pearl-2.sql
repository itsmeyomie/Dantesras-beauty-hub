-- salon_pearl: part 2 of 3
-- Builds ONE customer section (schema "salon_pearl"). Safe to read; see supabase/salons/make-salon-sql.mjs.
create schema if not exists salon_pearl;
grant usage on schema salon_pearl to anon, authenticated, service_role;
alter default privileges in schema salon_pearl grant all on tables to anon, authenticated, service_role;
alter default privileges in schema salon_pearl grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema salon_pearl grant execute on functions to anon, authenticated, service_role;
set search_path = salon_pearl, extensions;

-- ##### 020_developer_panel.sql
-- =====================================================================
-- Developer panel (/dev): service switch, maintenance message, banner,
-- minimum app version, app health, users & sessions.
--
-- Developers are listed in the private table "developers" (by email). The
-- owner cannot see or change it, and nothing in the app can add to it.
--
-- PAUSE: while app_control.paused is on, every staff and client call is
-- refused with "SERVICE_PAUSED: <message>" – also from old app versions,
-- because the check is in the database. Nothing is deleted; Resume brings
-- everything back as it was. Developers keep access to fix or resume.
-- All switches start OFF: applying this file changes nothing for users.
-- =====================================================================

create table if not exists developers (email text primary key);
alter table developers enable row level security;
revoke all on developers from anon, authenticated;
insert into developers(email) values ('devyomie@gmail.com') on conflict do nothing;

create table if not exists app_control (
  id                  int primary key default 1 check (id = 1),
  paused              boolean not null default false,
  pause_message       text not null default 'This service is paused. Please contact your developer.',
  maintenance         boolean not null default false,
  maintenance_message text not null default 'We are updating the app. Please try again in a few minutes.',
  banner              text,
  min_version_code    int not null default 0,          -- Android versionCode; older apps must update
  updated_at          timestamptz not null default now(),
  updated_by          text
);
insert into app_control(id) values (1) on conflict do nothing;
alter table app_control enable row level security;
revoke all on app_control from anon, authenticated;

create table if not exists app_errors (
  id      bigserial primary key,
  at      timestamptz not null default now(),
  app     text,          -- staff / client / web
  who     text,          -- staff or client id (no names, no tokens)
  version text,
  url     text,
  message text not null,
  detail  text
);
create index if not exists app_errors_at_idx on app_errors (at desc);
alter table app_errors enable row level security;
revoke all on app_errors from anon, authenticated;

-- ---------- helpers ----------
create or replace function service_paused() returns boolean
language sql stable security definer set search_path = salon_pearl as $$
  select coalesce((select paused from app_control where id = 1), false)
$$;

create or replace function is_developer_email(p_email text) returns boolean
language sql stable security definer set search_path = salon_pearl as $$
  select exists (select 1 from developers where email = lower(trim(coalesce(p_email, ''))))
$$;
revoke execute on function is_developer_email(text) from public, anon, authenticated;

create or replace function service_gate(p_email text) returns void
language plpgsql stable security definer set search_path = salon_pearl as $$
begin
  if service_paused() and not is_developer_email(p_email) then
    raise exception 'SERVICE_PAUSED: %', (select pause_message from app_control where id = 1);
  end if;
end $$;
revoke execute on function service_gate(text) from public, anon, authenticated;

-- what every app asks on start (before sign-in): switches and messages
create or replace function app_status() returns jsonb
language sql stable security definer set search_path = salon_pearl as $$
  select jsonb_build_object('paused', paused, 'pause_message', pause_message, 'maintenance', maintenance,
    'maintenance_message', maintenance_message, 'banner', banner, 'min_version_code', min_version_code)
  from app_control where id = 1
$$;
grant execute on function app_status() to anon, authenticated;

-- phones report their errors (kept short; at most 300 an hour so it cannot flood)
create or replace function report_error(p jsonb) returns void
language plpgsql security definer set search_path = salon_pearl as $$
begin
  if (select count(*) from app_errors where at > now() - interval '1 hour') >= 300 then return; end if;
  insert into app_errors(app, who, version, url, message, detail)
  values (left(p->>'app', 20), left(p->>'who', 60), left(p->>'version', 30), left(p->>'url', 300),
          left(coalesce(nullif(p->>'message', ''), 'Unknown error'), 500), left(p->>'detail', 2000));
  delete from app_errors where at < now() - interval '30 days';
end $$;
grant execute on function report_error(jsonb) to anon, authenticated;

-- ---------- the gate in the existing sign-in checks (bodies unchanged otherwise) ----------
create or replace function current_staff() returns staff
language sql stable security definer set search_path = salon_pearl, extensions as $$
  select st.* from staff_sessions ss join staff st on st.id = ss.staff_id
   where request_staff_token() is not null
     and ss.token_hash = portal_hash(request_staff_token()) and ss.expires_at > now()
     and st.account_status = 'approved' and st.active
     and (not service_paused() or is_developer_email(st.email))
   limit 1
$$;

create or replace function staff_session(p_token text) returns staff
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare s staff;
begin
  select st.* into s from staff_sessions ss join staff st on st.id = ss.staff_id
   where ss.token_hash = portal_hash(coalesce(p_token, '')) and ss.expires_at > now();
  if s.id is null then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  if s.account_status <> 'approved' or not s.active then raise exception 'STAFF_SESSION: Your account is not active'; end if;
  perform service_gate(s.email);
  update staff_sessions set expires_at = greatest(expires_at, now() + interval '30 days') where token_hash = portal_hash(p_token);
  return s;
end $$;

create or replace function staff_new_session(p_staff uuid) returns text
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare v_token text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  perform service_gate((select email from staff where id = p_staff));
  insert into staff_sessions(token_hash, staff_id, expires_at) values (portal_hash(v_token), p_staff, now() + interval '30 days');
  update staff set last_login = now() where id = p_staff;
  return v_token;
end $$;

create or replace function portal_client(p_token text) returns uuid
language plpgsql security definer set search_path = salon_pearl as $$
declare v uuid;
begin
  perform service_gate(null);
  update portal_sessions set last_seen = now(), expires_at = greatest(expires_at, now() + interval '90 days')
   where token_hash = portal_hash(coalesce(p_token, '')) and expires_at > now()
  returning client_id into v;
  if v is null then raise exception 'SESSION_EXPIRED: Please sign in again'; end if;
  return v;
end $$;

create or replace function portal_session_for_email(p_email text, p_name text) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare v_email text := lower(trim(coalesce(p_email, ''))); v_client clients; v_token text; v_new boolean := false;
begin
  perform service_gate(null);
  if v_email !~* '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then raise exception 'Sign-in has no email address'; end if;
  select * into v_client from clients where lower(email) = v_email order by created_at limit 1;
  if v_client.id is null then
    insert into clients(name, email, source)
    values (coalesce(nullif(trim(p_name), ''), 'New client'), v_email, 'Online')
    returning * into v_client;
    v_new := true;
  end if;
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into portal_sessions(token_hash, client_id, expires_at) values (portal_hash(v_token), v_client.id, now() + interval '90 days');
  return jsonb_build_object('token', v_token, 'client_id', v_client.id,
    'is_new', v_new or v_client.name = 'New client' or v_client.phone is null);
end $$;
revoke execute on function portal_session_for_email(text, text) from public, anon, authenticated;

-- no reminders go out while the service is paused
create or replace function queue_reminders() returns int
language plpgsql security definer set search_path = salon_pearl as $$
declare n int := 0; b bookings;
begin
  if service_paused() then return 0; end if;
  for b in select * from bookings
            where status in ('pending', 'booked') and client_id is not null and reminded_at is null
              and salon_day(scheduled_at) = salon_day(now()) + 1 loop
    perform notify_client(b.client_id, 'Reminder: tomorrow',
      'Your appointment at Dantesras is ' || salon_time(b.scheduled_at) || '. See you!');
    update bookings set reminded_at = now() where id = b.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function queue_reminders() from public, anon, authenticated;

-- ---------- developer functions (each checks the caller is a developer) ----------
create or replace function dev_caller(p_token text) returns staff
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare s staff := staff_session(p_token);
begin
  if not is_developer_email(s.email) then raise exception 'Developers only'; end if;
  return s;
end $$;
revoke execute on function dev_caller(text) from public, anon, authenticated;

-- is the signed-in person a developer? (never raises; the app shows the menu item)
create or replace function dev_check(p_token text) returns boolean
language plpgsql security definer set search_path = salon_pearl, extensions as $$
begin
  perform dev_caller(p_token);
  return true;
exception when others then return false;
end $$;

create or replace function dev_overview(p_token text) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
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
        'sessions', (select count(*) from staff_sessions ss where ss.staff_id = s.id and ss.expires_at > now())) order by s.last_login desc nulls last, s.name)
        from staff s), '[]'::jsonb)
  );
end $$;

create or replace function dev_clients(p_token text, p_q text default null) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
begin
  perform dev_caller(p_token);
  return coalesce((select jsonb_agg(x order by x.last_seen desc nulls last) from (
    select c.id, c.name, c.email, c.phone, c.created_at,
           (select max(ps.last_seen) from portal_sessions ps where ps.client_id = c.id) as last_seen,
           (select count(*) from portal_sessions ps where ps.client_id = c.id and ps.expires_at > now()) as sessions
      from clients c
     where coalesce(trim(p_q), '') = '' or c.name ilike '%' || trim(p_q) || '%' or c.email ilike '%' || trim(p_q) || '%' or c.phone ilike '%' || trim(p_q) || '%'
     order by c.created_at desc limit 50) x), '[]'::jsonb);
end $$;

create or replace function dev_set_control(p_token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare s staff := dev_caller(p_token);
begin
  update app_control set
    paused              = coalesce((p->>'paused')::boolean, paused),
    pause_message       = coalesce(nullif(trim(p->>'pause_message'), ''), pause_message),
    maintenance         = coalesce((p->>'maintenance')::boolean, maintenance),
    maintenance_message = coalesce(nullif(trim(p->>'maintenance_message'), ''), maintenance_message),
    banner              = case when p ? 'banner' then nullif(trim(p->>'banner'), '') else banner end,
    min_version_code    = coalesce((p->>'min_version_code')::int, min_version_code),
    updated_at = now(), updated_by = s.email
  where id = 1;
  return app_status();
end $$;

create or replace function dev_staff_sign_out(p_token text, p_id uuid) returns int
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare n int;
begin
  perform dev_caller(p_token);
  delete from staff_sessions where staff_id = p_id and token_hash <> portal_hash(p_token);
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function dev_staff_active(p_token text, p_id uuid, p_active boolean) returns void
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare me staff := dev_caller(p_token);
begin
  if p_id = me.id and not p_active then raise exception 'You cannot switch off your own account'; end if;
  update staff set active = p_active where id = p_id;
  if not p_active then delete from staff_sessions where staff_id = p_id; end if;
end $$;

create or replace function dev_client_sign_out(p_token text, p_id uuid) returns int
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare n int;
begin
  perform dev_caller(p_token);
  delete from portal_sessions where client_id = p_id;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function dev_clear_errors(p_token text) returns void
language plpgsql security definer set search_path = salon_pearl, extensions as $$
begin
  perform dev_caller(p_token);
  delete from app_errors;
end $$;


-- ##### 021_fee_split_pay.sql
-- =====================================================================
-- 021 – Staff pay rule "salon fee + finisher fee, then split the rest"
--
-- Example: service 1,600 → salon fee 200, finisher 250, balance 1,150
-- split 50/50 → stylist 575, salon 200 + 575 = 775, finisher 250.
--
-- Safe for the live salon:
--   * off until the owner picks it in Settings (setting pay_rule = 'fee_split');
--     until then checkout pays exactly as before (commission %)
--   * only adds columns / functions; sales already recorded never change
-- =====================================================================

-- per-service amounts (blank = use the salon-wide default from Settings)
alter table services add column if not exists salon_fee   numeric(12,2) check (salon_fee is null or salon_fee >= 0);
alter table services add column if not exists finisher_fee numeric(12,2) check (finisher_fee is null or finisher_fee >= 0);
alter table services add column if not exists stylist_pct numeric(5,2) check (stylist_pct is null or stylist_pct between 0 and 100);

-- who was the finisher on a sale, and how the pay was split (kept for the record)
alter table sale_staff add column if not exists part text not null default 'main';
do $$ begin
  alter table sale_staff add constraint sale_staff_part_chk check (part in ('main','finisher'));
exception when duplicate_object then null; end $$;
alter table sales add column if not exists pay_split jsonb;

-- read a text setting
create or replace function setting_text(p_key text, p_default text)
returns text language sql stable as $$
  select coalesce((select value #>> '{}' from settings where key = p_key), p_default)
$$;

-- ---------------------------------------------------------------------
-- Re-work the commission of one sale with the fee-split rule.
--   p_staff: [{staff_id, share_pct, part?}]  (part 'finisher' marks the finisher)
--   p_pay:   null, or {salon_fee, finisher_fee, stylist_pct} chosen for this job
-- Products keep their own commission %. Discount comes off the balance.
-- ---------------------------------------------------------------------
create or replace function apply_fee_split(p_sale uuid, p_staff jsonb, p_pay jsonb)
returns jsonb language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare
  d_salon numeric := setting_num('salon_fee', 200);
  d_fin   numeric := setting_num('finisher_fee', 250);
  d_pct   numeric := setting_num('stylist_balance_pct', 50);
  v_factor numeric; v_has_fin boolean;
  v_net numeric := 0; v_salon numeric := 0; v_fin numeric := 0; v_sty numeric := 0;
  v_main_sum numeric; v_fin_sum numeric; v_pct numeric;
  r record; v_out jsonb;
begin
  select case when subtotal > 0 then (subtotal - discount) / subtotal else 0 end into v_factor
    from sales where id = p_sale;

  -- mark the finishers
  update sale_staff ss set part = 'finisher'
    from jsonb_array_elements(coalesce(p_staff, '[]')) s
   where ss.sale_id = p_sale and ss.staff_id = (s->>'staff_id')::uuid and s->>'part' = 'finisher';
  select coalesce(sum(share_pct) filter (where part = 'main'), 0), coalesce(sum(share_pct) filter (where part = 'finisher'), 0)
    into v_main_sum, v_fin_sum from sale_staff where sale_id = p_sale;
  if v_main_sum = 0 then -- only finishers chosen: they did the whole job
    update sale_staff set part = 'main' where sale_id = p_sale;
    v_main_sum := v_fin_sum; v_fin_sum := 0;
  end if;
  v_has_fin := v_fin_sum > 0;

  -- service lines, one by one (each service can have its own amounts)
  for r in
    select si.line_total * v_factor as net, si.qty,
           coalesce(sv.salon_fee, d_salon) as sf, coalesce(sv.finisher_fee, d_fin) as ff, coalesce(sv.stylist_pct, d_pct) as pct
      from sale_items si left join services sv on sv.id = si.service_id
     where si.sale_id = p_sale and si.kind = 'service'
  loop
    declare s numeric; f numeric; begin
      s := least(r.sf * r.qty, r.net);
      f := case when v_has_fin then least(r.ff * r.qty, r.net - s) else 0 end;
      v_net := v_net + r.net; v_salon := v_salon + s; v_fin := v_fin + f;
      v_sty := v_sty + (r.net - s - f) * r.pct / 100;
    end;
  end loop;

  -- amounts chosen for this job (owner / manager only – checked by the caller)
  if p_pay is not null and p_pay <> 'null'::jsonb then
    v_salon := coalesce(nullif(p_pay->>'salon_fee','')::numeric, v_salon);
    v_fin := case when v_has_fin then coalesce(nullif(p_pay->>'finisher_fee','')::numeric, v_fin) else 0 end;
    v_pct := coalesce(nullif(p_pay->>'stylist_pct','')::numeric, d_pct);
    if v_salon < 0 or v_fin < 0 then raise exception 'Fees cannot be negative'; end if;
    if v_salon + v_fin > v_net + 0.001 then
      raise exception 'Salon fee and finisher fee (%) are more than the services (%)', v_salon + v_fin, round(v_net, 2);
    end if;
    if v_pct < 0 or v_pct > 100 then raise exception 'Stylist share must be between 0 and 100%%'; end if;
    v_sty := (v_net - v_salon - v_fin) * v_pct / 100;
  end if;

  v_sty := round(v_sty, 2); v_fin := round(v_fin, 2); v_salon := round(v_salon, 2); v_net := round(v_net, 2);

  -- replace the commission rows of this sale
  delete from staff_earnings where sale_id = p_sale and kind = 'commission';
  insert into staff_earnings(sale_id, staff_id, kind, amount)
  select p_sale, staff_id, 'commission', round(sum(amt), 2) from (
    -- products: their own commission %, split by share (as before)
    select ss.staff_id, si.line_total * v_factor * coalesce(o.pct, si.commission_pct) / 100 * ss.share_pct / 100 as amt
      from sale_items si cross join sale_staff ss
      left join staff_commission_overrides o on o.staff_id = ss.staff_id and o.service_id = si.service_id
     where si.sale_id = p_sale and ss.sale_id = p_sale and si.kind = 'product'
    union all
    -- services: the stylist(s) share the stylist's part, the finisher(s) the finisher fee
    select ss.staff_id,
           case when ss.part = 'finisher' then v_fin * ss.share_pct / v_fin_sum
                else v_sty * ss.share_pct / v_main_sum end
      from sale_staff ss where ss.sale_id = p_sale
  ) x
  group by staff_id
  having round(sum(amt), 2) > 0;

  v_out := jsonb_build_object('rule', 'fee_split', 'services', v_net, 'salon_fee', v_salon, 'finisher_fee', v_fin,
    'stylist', v_sty, 'salon_keeps', round(v_net - v_fin - v_sty, 2), 'chosen', p_pay is not null and p_pay <> 'null'::jsonb);
  update sales set pay_split = v_out where id = p_sale;
  return v_out;
end $$;
revoke execute on function apply_fee_split(uuid, jsonb, jsonb) from public, anon, authenticated;

-- checkout: unchanged unless the owner switched the pay rule on
create or replace function checkout(p jsonb) returns uuid
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare v_sale uuid; v_pay jsonb := nullif(p->'pay', 'null'::jsonb);
begin
  perform require_staff(array['checkout']);
  if v_pay is not null and api_caller() and not staff_can(array['team']) then
    raise exception 'Only the owner or a manager can change the pay split';
  end if;
  v_sale := checkout_core(p || jsonb_build_object('entered_by', my_staff_id()));
  if setting_text('pay_rule', 'percent') = 'fee_split' then
    perform apply_fee_split(v_sale, p->'staff', v_pay);
  end if;
  return v_sale;
end $$;


-- ##### 022_hair_and_outside_buys.sql
-- =====================================================================
-- 022 – Home services: who brings the hair · stylist told when added to a
--       client already in the chair · things bought from outside shops
--
-- Safe for the live salon: only adds columns, a table and functions.
-- Sales already recorded never change.
-- =====================================================================

-- ---------- 1. home service: salon brings the hair, or the client has it ----------
-- hair_items: [{product_id, name, qty, price}] – goes on her bill at checkout and comes out of stock
alter table bookings add column if not exists hair_source text;
alter table bookings add column if not exists hair_items jsonb not null default '[]'::jsonb;
do $$ begin
  alter table bookings add constraint bookings_hair_source_chk check (hair_source is null or hair_source in ('salon','client'));
exception when duplicate_object then null; end $$;

-- ---------- 2. tell the stylist also when the client is already in the chair ----------
create or replace function booking_staff_notify() returns trigger
language plpgsql security definer set search_path = salon_pearl as $$
declare b bookings;
begin
  select * into b from bookings where id = new.booking_id;
  if b.status not in ('requested', 'pending', 'booked', 'waiting', 'in_progress') then return new; end if;
  perform notify_staff(new.staff_id,
    case when new.part = 'finisher' then 'You finish a client' else 'New client for you' end,
    booking_who(b) || ' · ' || case when b.status = 'in_progress' then 'in the chair now'
                                    else coalesce(salon_time(b.scheduled_at), 'walk-in, now') end
      || case when b.channel = 'home' then ' · home service' || coalesce(': ' || b.address, '') else '' end,
    '/my-day');
  return new;
end $$;

-- ---------- 3. bought from an outside shop (e.g. braids we don't have), shop paid in the evening ----------
create or replace function staff_area_list() returns text[] language sql immutable as $$
  select array['dashboard','desk','my-day','bookings','checkout','sales','clients','debts','services','products','team','school','reports','outside']
$$;
update staff_roles set areas = areas || array['outside']
 where key in ('owner', 'manager') and not ('outside' = any(areas));

create table if not exists outside_buys (
  id          uuid primary key default gen_random_uuid(),
  bought_at   timestamptz not null default now(),
  shop        text not null check (length(trim(shop)) > 0),
  item        text not null check (length(trim(item)) > 0),
  qty         numeric(12,2) not null default 1 check (qty > 0),
  cost        numeric(12,2) not null check (cost >= 0),          -- what we owe the shop (all of it)
  booking_id  uuid references bookings(id) on delete set null,   -- the client it was for
  on_bill     boolean not null default false,                    -- the client pays for it on her bill
  bill_price  numeric(12,2) check (bill_price is null or bill_price >= 0), -- charged to the client (all of it)
  sale_id     uuid references sales(id) on delete set null,      -- the bill it went on
  notes       text,
  recorded_by uuid references staff(id) on delete set null,
  paid_at     timestamptz,
  paid_method text check (paid_method is null or paid_method in ('cash','mpesa')),
  paid_ref    text,
  paid_by     uuid references staff(id) on delete set null,
  check (not on_bill or (booking_id is not null and bill_price is not null))
);
create index if not exists outside_buys_open_idx on outside_buys (bought_at) where paid_at is null;
create index if not exists outside_buys_booking_idx on outside_buys (booking_id);

-- who recorded it / who paid the shop (taken from the signed-in staff member)
create or replace function outside_buys_stamp() returns trigger
language plpgsql security definer set search_path = salon_pearl, extensions as $$
begin
  if tg_op = 'INSERT' then
    new.recorded_by := coalesce(my_staff_id(), new.recorded_by);
    new.sale_id := null; new.paid_at := null; new.paid_by := null; new.paid_method := null; new.paid_ref := null;
  else
    if old.sale_id is not null and (new.on_bill is distinct from old.on_bill or new.bill_price is distinct from old.bill_price
                                    or new.booking_id is distinct from old.booking_id) then
      raise exception 'Already on the client''s bill – it cannot be changed';
    end if;
    if coalesce(current_setting('dbh.outside_billing', true), '') <> 'on' then
      new.sale_id := old.sale_id;  -- only checkout links a bill
    end if;
    new.recorded_by := old.recorded_by;
  end if;
  if new.paid_at is not null and new.paid_method is null then raise exception 'Choose how the shop was paid'; end if;
  if new.paid_at is not null and (tg_op = 'INSERT' or old.paid_at is null) then new.paid_by := my_staff_id(); end if;
  if new.paid_at is null then new.paid_by := null; new.paid_method := null; new.paid_ref := null; end if;
  new.paid_ref := upper(nullif(trim(new.paid_ref), ''));
  if not new.on_bill then new.bill_price := null; end if;
  return new;
end $$;
drop trigger if exists outside_buys_stamp on outside_buys;
create trigger outside_buys_stamp before insert or update on outside_buys for each row execute function outside_buys_stamp();

alter table outside_buys enable row level security;
grant select, insert, update, delete on outside_buys to anon, authenticated;
drop policy if exists owner_manager on outside_buys;
create policy owner_manager on outside_buys for all to anon, authenticated
  using ((select staff_can(array['outside']))) with check ((select staff_can(array['outside'])));

-- checkout (any staff who can take payment) sees what goes on this client's bill
create or replace function booking_outside_lines(p_booking uuid) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
begin
  perform require_staff(array['checkout']);
  return coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'item', o.item, 'shop', o.shop, 'qty', o.qty,
           'bill_price', o.bill_price) order by o.bought_at)
    from outside_buys o where o.booking_id = p_booking and o.on_bill and o.sale_id is null), '[]'::jsonb);
end $$;
revoke execute on function booking_outside_lines(uuid) from public;
grant execute on function booking_outside_lines(uuid) to anon, authenticated;

-- checkout: as in 021, plus outside items on the bill are linked to the sale (so they are never charged twice)
create or replace function checkout(p jsonb) returns uuid
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare v_sale uuid; v_pay jsonb := nullif(p->'pay', 'null'::jsonb);
begin
  perform require_staff(array['checkout']);
  if v_pay is not null and api_caller() and not staff_can(array['team']) then
    raise exception 'Only the owner or a manager can change the pay split';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p->'items', '[]')) i
              join outside_buys o on o.id = nullif(i->>'outside_id', '')::uuid
             where o.sale_id is not null) then
    raise exception 'An outside item is already on another bill';
  end if;
  v_sale := checkout_core(p || jsonb_build_object('entered_by', my_staff_id()));
  if setting_text('pay_rule', 'percent') = 'fee_split' then
    perform apply_fee_split(v_sale, p->'staff', v_pay);
  end if;
  -- outside items: link to this bill; their cost is what the shop charged
  perform set_config('dbh.outside_billing', 'on', true);
  update outside_buys o set sale_id = v_sale
    from jsonb_array_elements(coalesce(p->'items', '[]')) i
   where o.id = nullif(i->>'outside_id', '')::uuid and o.sale_id is null;
  update sale_items si set unit_cost = round(o.cost / o.qty, 2)
    from outside_buys o
   where si.sale_id = v_sale and o.sale_id = v_sale and si.kind = 'product' and si.product_id is null and si.name = o.item;
  perform set_config('dbh.outside_billing', '', true);
  return v_sale;
end $$;


-- ##### 023_client_numbers_owner_only.sql
-- =====================================================================
-- 023 – Client phone numbers, WhatsApp and email: OWNER ONLY
--
-- Staff (managers, reception, stylists, finishers) see the client's name only.
-- The numbers stay in the database and keep working where they are needed
-- (client sign-in, M-Pesa prompts to the saved number) – they are just not
-- handed out to staff any more, not on screen and not through the database.
--
-- Safe for the live salon: no data changes. Older app versions read the
-- number directly and must be updated (Android 2.3 / reload the website).
-- =====================================================================

create or replace function is_owner() returns boolean
language sql stable security definer set search_path = salon_pearl, extensions as $$
  select coalesce('owner' = any((current_staff()).roles), false)
$$;

-- ---------- 1. the clients table: contact columns can't be read directly ----------
revoke select on clients from anon, authenticated;
do $$ declare cols text; begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols
    from information_schema.columns
   where table_schema = 'salon_pearl' and table_name = 'clients' and column_name not in ('phone', 'whatsapp', 'email');
  execute format('grant select (%s) on clients to anon, authenticated', cols);
end $$;

-- staff may give a NEW client's number, but only the owner changes a saved one
create or replace function clients_guard_contacts() returns trigger
language plpgsql security definer set search_path = salon_pearl, extensions as $$
begin
  if api_caller() and is_staff() and not is_owner() and (
       (old.phone is not null and new.phone is distinct from old.phone)
    or (old.whatsapp is not null and new.whatsapp is distinct from old.whatsapp)
    or (old.email is not null and new.email is distinct from old.email)) then
    raise exception 'Only the owner can change a client''s phone number or email';
  end if;
  return new;
end $$;
drop trigger if exists clients_guard_contacts on clients;
create trigger clients_guard_contacts before update on clients for each row execute function clients_guard_contacts();

-- ---------- 2. reading clients: names for staff, contacts for the owner ----------
create or replace function client_row(c clients, p_owner boolean) returns jsonb language sql stable as $$
  select case when p_owner then to_jsonb(c) else to_jsonb(c) - 'phone' - 'whatsapp' - 'email' end
$$;

-- search by name (anyone on staff); by number: the owner any part of it, others only the full number
create or replace function search_clients(p_term text default '', p_limit int default 50) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare t text := trim(coalesce(p_term, '')); d text := regexp_replace(trim(coalesce(p_term, '')), '\D', '', 'g');
        own boolean := is_owner(); v_full text := mpesa_phone(p_term);
begin
  if api_caller() and not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  return coalesce((select jsonb_agg(client_row(c, own) order by c.name) from (
    select * from clients c
     where t = '' or c.name ilike '%' || t || '%'
        or (own and length(d) >= 3 and regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') like '%' || d || '%')
        or (v_full is not null and (mpesa_phone(c.phone) = v_full or mpesa_phone(c.whatsapp) = v_full))
     order by c.name limit greatest(1, least(coalesce(p_limit, 50), 500))) c), '[]'::jsonb);
end $$;

create or replace function get_client(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
begin
  if api_caller() and not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  return (select client_row(c, is_owner()) from clients c where c.id = p_id);
end $$;

-- the owner's screens fetch the numbers of the clients they show ({} for everyone else)
create or replace function client_contacts(p_ids jsonb) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
begin
  if not is_owner() then return '{}'::jsonb; end if;
  return coalesce((select jsonb_object_agg(id::text, jsonb_build_object('phone', phone, 'whatsapp', whatsapp, 'email', email))
    from clients where id::text in (select jsonb_array_elements_text(coalesce(p_ids, '[]'::jsonb)))), '{}'::jsonb);
end $$;
revoke execute on function client_row(clients, boolean) from public, anon, authenticated;

-- ---------- 3. views: number only for the owner (views now run with their owner's rights, so they check the caller) ----------
create or replace view v_debts with (security_invoker = false) as
select s.id as sale_id, s.sold_at, s.total, s.paid, s.balance,
       c.id as client_id, c.name as client_name, case when is_owner() then c.phone end as client_phone,
       (current_date - (s.sold_at at time zone 'Africa/Nairobi')::date) as days_owed
from sales s join clients c on c.id = s.client_id
where s.status = 'completed' and s.balance > 0
  and (not api_caller() or (select staff_can(array['sales','reports','dashboard','desk','debts','clients'])));

create or replace view v_refunds_due with (security_invoker = false) as
select b.id as booking_id, b.status, b.scheduled_at, b.response_note, c.name as client_name,
       case when is_owner() then c.phone end as client_phone,
       sum(p.amount) as paid
from bookings b join payments p on p.booking_id = b.id and p.kind = 'deposit'
left join clients c on c.id = b.client_id
where b.status = 'declined' and (not api_caller() or (select is_staff()))
group by b.id, c.name, c.phone;

-- M-Pesa prompts keep the number they were sent to – not readable by staff either
revoke select on mpesa_stk_requests from anon, authenticated;
do $$ declare cols text; begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols
    from information_schema.columns
   where table_schema = 'salon_pearl' and table_name = 'mpesa_stk_requests' and column_name <> 'phone';
  execute format('grant select (%s) on mpesa_stk_requests to anon, authenticated', cols);
end $$;

-- ---------- 4. M-Pesa prompt to the client's SAVED number (staff don't need to see it) ----------
create or replace function stk_create(
  p_purpose text, p_phone text, p_amount numeric,
  p_booking_id uuid default null, p_sale_id uuid default null, p_student_id uuid default null,
  p_simulated boolean default false)
returns jsonb language plpgsql security definer set search_path = salon_pearl as $$
declare
  v_phone text := mpesa_phone(p_phone);
  v_amount numeric := round(coalesce(p_amount, 0));
  v_max numeric; v_ref text; v_desc text; v_status text; v_row mpesa_stk_requests;
begin
  if v_phone is null and coalesce(trim(p_phone), '') = '' then
    -- no number typed: use the one saved for this client (a child: her parent's) / student
    select coalesce(mpesa_phone(x.phone), mpesa_phone(x.whatsapp), mpesa_phone(x.parent_phone), mpesa_phone(x.parent_whatsapp)) into v_phone from (
      select c.phone, c.whatsapp, pc.phone as parent_phone, pc.whatsapp as parent_whatsapp
        from bookings b join clients c on c.id = b.client_id left join clients pc on pc.id = c.parent_id
       where p_purpose = 'deposit' and b.id = p_booking_id
      union all
      select c.phone, c.whatsapp, pc.phone, pc.whatsapp
        from sales s join clients c on c.id = s.client_id left join clients pc on pc.id = c.parent_id
       where p_purpose = 'debt' and s.id = p_sale_id
      union all
      select st.phone, null, null, null from students st where p_purpose = 'school_fee' and st.id = p_student_id) x
    limit 1;
    if v_phone is null then raise exception 'No M-Pesa number is saved for this client – type one in'; end if;
  end if;
  if v_phone is null then raise exception 'Enter a valid Safaricom number, e.g. 0712 345 678'; end if;
  if v_amount < 1 then raise exception 'Enter the amount to pay'; end if;
  if v_amount > 250000 then raise exception 'M-Pesa allows at most KSh 250,000 per payment'; end if;

  if p_purpose = 'deposit' then
    select status into v_status from bookings where id = p_booking_id;
    if not found then raise exception 'Booking not found'; end if;
    if v_status not in ('requested','pending','booked','waiting','in_progress') then
      raise exception 'This booking is %, it can no longer take payments', replace(v_status, '_', ' ');
    end if;
    v_max := booking_unpaid(p_booking_id);
    v_ref := 'BOOKING'; v_desc := 'Booking deposit';
  elsif p_purpose = 'debt' then
    select balance into v_max from sales where id = p_sale_id and status <> 'void';
    if not found then raise exception 'Sale not found'; end if;
    v_ref := 'BALANCE'; v_desc := 'Salon balance';
  elsif p_purpose = 'school_fee' then
    select balance into v_max from v_student_balances where id = p_student_id;
    if not found then raise exception 'Student not found'; end if;
    v_ref := 'SCHOOLFEE'; v_desc := 'School fees';
  else
    raise exception 'Unknown payment purpose %', p_purpose;
  end if;
  if v_max is not null and v_max > 0 and v_amount > ceil(v_max) then
    raise exception 'Amount (KSh %) is more than what is owed (KSh %)', v_amount, ceil(v_max);
  end if;
  if v_max is not null and v_max <= 0 then raise exception 'Nothing is owed'; end if;

  -- one open prompt per thing at a time (an older unanswered one is closed)
  update mpesa_stk_requests set status = 'timeout', result_desc = 'Replaced by a new request', completed_at = now()
   where status = 'pending'
     and coalesce(booking_id::text, sale_id::text, student_id::text) = coalesce(p_booking_id::text, p_sale_id::text, p_student_id::text);

  insert into mpesa_stk_requests(purpose, booking_id, sale_id, student_id, phone, amount, account_ref, description, simulated)
  values (p_purpose, p_booking_id, p_sale_id, p_student_id, v_phone, v_amount, v_ref, v_desc, p_simulated)
  returning * into v_row;
  return to_jsonb(v_row);
end $$;
revoke execute on function stk_create(text, text, numeric, uuid, uuid, uuid, boolean) from public, anon, authenticated;

-- the number goes back to the screen only for the owner, the client herself, or whoever typed it
create or replace function stk_test_start(p_purpose text, p_phone text, p_amount numeric,
  p_booking_id uuid default null, p_sale_id uuid default null, p_student_id uuid default null) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare r jsonb; v_checkout text := 'ws_CO_SIM_' || replace(gen_random_uuid()::text, '-', '');
begin
  if not test_mode_on() then raise exception 'M-Pesa prompts go through Safaricom now. Update the app.'; end if;
  r := stk_create(p_purpose, p_phone, p_amount, p_booking_id, p_sale_id, p_student_id, true);
  perform stk_accepted((r->>'id')::uuid, 'SIM', v_checkout);
  return jsonb_build_object('id', r->>'id', 'checkout_request_id', v_checkout,
    'phone', case when coalesce(trim(p_phone), '') <> '' or is_owner() or not is_staff() then r->>'phone' end,
    'amount', (r->>'amount')::numeric, 'simulated', true, 'customer_message', 'Test mode – no money moves');
end $$;

create or replace function stk_status(p_id uuid)
returns jsonb language plpgsql security definer set search_path = salon_pearl as $$
declare r mpesa_stk_requests;
begin
  update mpesa_stk_requests set status = 'timeout', result_desc = 'No answer from the phone', completed_at = now()
   where id = p_id and status = 'pending'
     and created_at < now() - make_interval(secs => setting_num('mpesa_stk_timeout_sec', 120));
  select * into r from mpesa_stk_requests where id = p_id;
  if not found then raise exception 'Payment request not found'; end if;
  return jsonb_build_object('id', r.id, 'status', r.status, 'amount', r.amount,
    'phone', case when is_staff() and not is_owner() then null else r.phone end,
    'receipt', r.mpesa_receipt, 'result_desc', r.result_desc, 'needs_attention', r.needs_attention,
    'simulated', r.simulated, 'checkout_request_id', r.checkout_request_id);
end $$;


-- ##### 024_staff_only_services_and_order.sql
-- =====================================================================
-- 024 – Staff-only service categories (Finishers) and the menu order
--
--   * a category can be "staff only": clients don't see its services in the
--     app (menu, booking) and can't book them online; staff still use them
--   * Finishers becomes staff only
--   * menu order: Washes, Undos, Treatments & Care, Nails, Kids Hair, Adult Hair
--     (Washes is new: the wash services move into it from Treatments & Care)
--
-- Safe for the live salon: sales and bookings keep their service names.
-- =====================================================================

alter table service_categories add column if not exists staff_only boolean not null default false;

-- may the caller see this category? (runs with full rights so the check itself isn't hidden)
create or replace function category_visible(p_category uuid) returns boolean
language sql stable security definer set search_path = salon_pearl, extensions as $$
  select (select is_staff()) or not coalesce((select staff_only from service_categories where id = p_category), false)
$$;

drop policy if exists read_all on service_categories;
create policy read_all on service_categories for select to anon, authenticated
  using (not staff_only or (select is_staff()));
drop policy if exists read_all on services;
create policy read_all on services for select to anon, authenticated
  using (category_visible(category_id));
drop policy if exists read_all on service_variants;
create policy read_all on service_variants for select to anon, authenticated
  using (category_visible((select s.category_id from services s where s.id = service_id)));

-- online (client) bookings can't include a staff-only service, even by going around the app
create or replace function booking_services_staff_only() returns trigger
language plpgsql security definer set search_path = salon_pearl, extensions as $$
begin
  if new.service_id is not null
     and exists (select 1 from bookings b where b.id = new.booking_id and b.online)
     and exists (select 1 from services s join service_categories c on c.id = s.category_id
                  where s.id = new.service_id and c.staff_only) then
    raise exception 'A chosen service is no longer offered';
  end if;
  return new;
end $$;
drop trigger if exists booking_services_staff_only on booking_services;
create trigger booking_services_staff_only before insert or update on booking_services
  for each row execute function booking_services_staff_only();

-- ---------- the salon's menu ----------
update service_categories set staff_only = true where name ilike 'finisher%';

insert into service_categories(name, client_type, sort) values ('Washes', 'any', 1) on conflict (name) do nothing;
update services set category_id = (select id from service_categories where name = 'Washes')
 where category_id = (select id from service_categories where name = 'Treatments & Care')
   and name ilike '%wash%';

update service_categories c set sort = o.sort
  from (values ('Washes', 1), ('Locs & Undo', 2), ('Treatments & Care', 3), ('Nails', 4), ('Kids Hair', 5), ('Adult Hair', 6)) o(name, sort)
 where c.name = o.name;
-- anything else (e.g. Finishers, categories added later) after these, in its old order
update service_categories c set sort = 100 + x.n
  from (select id, row_number() over (order by sort, name) as n from service_categories
         where name not in ('Washes', 'Locs & Undo', 'Treatments & Care', 'Nails', 'Kids Hair', 'Adult Hair')) x
 where c.id = x.id;

-- the client app's menu leaves out staff-only categories
create or replace function portal_catalog() returns jsonb
language sql stable security definer set search_path = salon_pearl as $$
  select jsonb_build_object(
    'categories', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'client_type', c.client_type,
        'services', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'price', s.price,
            'price_type', s.price_type, 'max_price', s.max_price,
            'variants', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'price', v.price) order by v.sort)
                                  from service_variants v where v.service_id = s.id), '[]'::jsonb)) order by s.sort, s.name)
          from services s where s.category_id = c.id and s.active), '[]'::jsonb)) order by c.sort)
      from service_categories c where not c.staff_only), '[]'::jsonb),
    'stylists', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'photo', photo, 'specialty', specialty) order by name)
      from staff where active and 'stylist' = any(roles)), '[]'::jsonb),
    'courses', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'fee', fee, 'fee_type', fee_type,
        'duration_value', duration_value, 'duration_unit', duration_unit) order by name) from courses where active), '[]'::jsonb),
    'settings', coalesce((select jsonb_object_agg(key, value) from settings where key in
      ('deposit_min','late_minutes','salon_hours','school_hours','kids_max_age','online_booking','online_lead_minutes','online_days_ahead',
       'online_duration_min','salon_phone','salon_location','business_name')), '{}'::jsonb)
  )
$$;


-- ##### 025_pay_amounts_owner_only.sql
-- =====================================================================
-- 025 – Staff pay in AMOUNTS (KSh), seen by the OWNER only;
--       the client is told who will serve her (no money)
--
-- Example: 1,800 → salon fee 200, finisher 200, main stylist 700, owner keeps 700.
--   * each service can have its own amounts (salon fee, finisher, main stylist);
--     a service without a stylist amount falls back to "stylist % of the rest"
--   * at checkout only the owner sees the split and can change it for that job
--   * nobody else can read the pay amounts – not staff, not clients
--     (each person still sees their own pay in My earnings)
--
-- Safe for the live salon: off until the owner picks the rule in Settings;
-- sales already recorded never change.
-- =====================================================================

alter table services add column if not exists stylist_fee numeric(12,2) check (stylist_fee is null or stylist_fee >= 0);

-- ---------- pay amounts: owner only ----------
revoke select on services from anon, authenticated;
do $$ declare cols text; begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols
    from information_schema.columns
   where table_schema = 'salon_pearl' and table_name = 'services'
     and column_name not in ('salon_fee', 'finisher_fee', 'stylist_pct', 'stylist_fee');
  execute format('grant select (%s) on services to anon, authenticated', cols);
end $$;

-- only the owner sets them (managers can still edit the menu and prices)
create or replace function services_guard_pay() returns trigger
language plpgsql security definer set search_path = salon_pearl, extensions as $$
begin
  if api_caller() and not is_owner() then
    if tg_op = 'INSERT' then
      new.salon_fee := null; new.finisher_fee := null; new.stylist_pct := null; new.stylist_fee := null;
    else
      new.salon_fee := old.salon_fee; new.finisher_fee := old.finisher_fee;
      new.stylist_pct := old.stylist_pct; new.stylist_fee := old.stylist_fee;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists services_guard_pay on services;
create trigger services_guard_pay before insert or update on services for each row execute function services_guard_pay();

-- the owner's screens read them here ({} for everyone else)
create or replace function service_pay() returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
begin
  if not is_owner() then return '{}'::jsonb; end if;
  return coalesce((select jsonb_object_agg(id::text, jsonb_build_object('salon_fee', salon_fee, 'finisher_fee', finisher_fee,
           'stylist_fee', stylist_fee, 'stylist_pct', stylist_pct)) from services), '{}'::jsonb);
end $$;

-- pay settings: owner only
drop policy if exists read_all on settings;
create policy read_all on settings for select to anon, authenticated
  using (key not in ('pay_rule', 'salon_fee', 'finisher_fee', 'stylist_balance_pct') or (select is_owner()));

-- the split kept on each sale: owner only
revoke select on sales from anon, authenticated;
do $$ declare cols text; begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols
    from information_schema.columns
   where table_schema = 'salon_pearl' and table_name = 'sales' and column_name <> 'pay_split';
  execute format('grant select (%s) on sales to anon, authenticated', cols);
end $$;

-- ---------- the split with amounts ----------
--   p_pay (owner, this job only): {salon_fee, finisher_fee, stylist_amount}  (old apps: stylist_pct)
create or replace function apply_fee_split(p_sale uuid, p_staff jsonb, p_pay jsonb)
returns jsonb language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare
  d_salon numeric := setting_num('salon_fee', 200);
  d_fin   numeric := setting_num('finisher_fee', 250);
  d_pct   numeric := setting_num('stylist_balance_pct', 50);
  v_factor numeric; v_has_fin boolean;
  v_net numeric := 0; v_salon numeric := 0; v_fin numeric := 0; v_sty numeric := 0;
  v_main_sum numeric; v_fin_sum numeric; v_pct numeric;
  r record; v_out jsonb;
begin
  select case when subtotal > 0 then (subtotal - discount) / subtotal else 0 end into v_factor
    from sales where id = p_sale;

  -- mark the finishers
  update sale_staff ss set part = 'finisher'
    from jsonb_array_elements(coalesce(p_staff, '[]')) s
   where ss.sale_id = p_sale and ss.staff_id = (s->>'staff_id')::uuid and s->>'part' = 'finisher';
  select coalesce(sum(share_pct) filter (where part = 'main'), 0), coalesce(sum(share_pct) filter (where part = 'finisher'), 0)
    into v_main_sum, v_fin_sum from sale_staff where sale_id = p_sale;
  if v_main_sum = 0 then -- only finishers chosen: they did the whole job
    update sale_staff set part = 'main' where sale_id = p_sale;
    v_main_sum := v_fin_sum; v_fin_sum := 0;
  end if;
  v_has_fin := v_fin_sum > 0;

  -- service lines, one by one (each service can have its own amounts)
  for r in
    select si.line_total * v_factor as net, si.qty,
           coalesce(sv.salon_fee, d_salon) as sf, coalesce(sv.finisher_fee, d_fin) as ff,
           sv.stylist_fee as stf, coalesce(sv.stylist_pct, d_pct) as pct
      from sale_items si left join services sv on sv.id = si.service_id
     where si.sale_id = p_sale and si.kind = 'service'
  loop
    declare s numeric; f numeric; t numeric; begin
      s := least(r.sf * r.qty, r.net);
      f := case when v_has_fin then least(r.ff * r.qty, r.net - s) else 0 end;
      t := case when r.stf is not null then least(r.stf * r.qty, r.net - s - f)   -- a set amount
                else (r.net - s - f) * r.pct / 100 end;                            -- or % of the rest
      v_net := v_net + r.net; v_salon := v_salon + s; v_fin := v_fin + f; v_sty := v_sty + t;
    end;
  end loop;

  -- amounts chosen for this job (owner only – checked by the caller)
  if p_pay is not null and p_pay <> 'null'::jsonb then
    v_salon := coalesce(nullif(p_pay->>'salon_fee','')::numeric, v_salon);
    v_fin := case when v_has_fin then coalesce(nullif(p_pay->>'finisher_fee','')::numeric, v_fin) else 0 end;
    if v_salon < 0 or v_fin < 0 then raise exception 'Amounts cannot be negative'; end if;
    if nullif(p_pay->>'stylist_amount','') is not null then
      v_sty := (p_pay->>'stylist_amount')::numeric;
      if v_sty < 0 then raise exception 'Amounts cannot be negative'; end if;
    elsif nullif(p_pay->>'stylist_pct','') is not null then
      v_pct := (p_pay->>'stylist_pct')::numeric;
      if v_pct < 0 or v_pct > 100 then raise exception 'Stylist share must be between 0 and 100%%'; end if;
      v_sty := (v_net - v_salon - v_fin) * v_pct / 100;
    end if;
    if v_salon + v_fin + v_sty > v_net + 0.001 then
      raise exception 'Salon fee, finisher and stylist (KSh %) are more than the services (KSh %)', round(v_salon + v_fin + v_sty, 2), round(v_net, 2);
    end if;
  end if;

  v_sty := round(v_sty, 2); v_fin := round(v_fin, 2); v_salon := round(v_salon, 2); v_net := round(v_net, 2);

  -- replace the commission rows of this sale
  delete from staff_earnings where sale_id = p_sale and kind = 'commission';
  insert into staff_earnings(sale_id, staff_id, kind, amount)
  select p_sale, staff_id, 'commission', round(sum(amt), 2) from (
    select ss.staff_id, si.line_total * v_factor * coalesce(o.pct, si.commission_pct) / 100 * ss.share_pct / 100 as amt
      from sale_items si cross join sale_staff ss
      left join staff_commission_overrides o on o.staff_id = ss.staff_id and o.service_id = si.service_id
     where si.sale_id = p_sale and ss.sale_id = p_sale and si.kind = 'product'
    union all
    select ss.staff_id,
           case when ss.part = 'finisher' then v_fin * ss.share_pct / v_fin_sum
                else v_sty * ss.share_pct / v_main_sum end
      from sale_staff ss where ss.sale_id = p_sale
  ) x
  group by staff_id
  having round(sum(amt), 2) > 0;

  v_out := jsonb_build_object('rule', 'fee_split', 'services', v_net, 'salon_fee', v_salon, 'finisher_fee', v_fin,
    'stylist', v_sty, 'owner_keeps', round(v_net - v_salon - v_fin - v_sty, 2),
    'salon_keeps', round(v_net - v_fin - v_sty, 2), 'chosen', p_pay is not null and p_pay <> 'null'::jsonb);
  update sales set pay_split = v_out where id = p_sale;
  return v_out;
end $$;
revoke execute on function apply_fee_split(uuid, jsonb, jsonb) from public, anon, authenticated;

-- checkout: as in 022, but only the OWNER may change the split for a job
create or replace function checkout(p jsonb) returns uuid
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare v_sale uuid; v_pay jsonb := nullif(p->'pay', 'null'::jsonb);
begin
  perform require_staff(array['checkout']);
  if v_pay is not null and api_caller() and not is_owner() then
    raise exception 'Only the owner can change the pay split';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p->'items', '[]')) i
              join outside_buys o on o.id = nullif(i->>'outside_id', '')::uuid
             where o.sale_id is not null) then
    raise exception 'An outside item is already on another bill';
  end if;
  v_sale := checkout_core(p || jsonb_build_object('entered_by', my_staff_id()));
  if setting_text('pay_rule', 'percent') = 'fee_split' then
    perform apply_fee_split(v_sale, p->'staff', v_pay);
  end if;
  perform set_config('dbh.outside_billing', 'on', true);
  update outside_buys o set sale_id = v_sale
    from jsonb_array_elements(coalesce(p->'items', '[]')) i
   where o.id = nullif(i->>'outside_id', '')::uuid and o.sale_id is null;
  update sale_items si set unit_cost = round(o.cost / o.qty, 2)
    from outside_buys o
   where si.sale_id = v_sale and o.sale_id = v_sale and si.kind = 'product' and si.product_id is null and si.name = o.item;
  perform set_config('dbh.outside_billing', '', true);
  return v_sale;
end $$;

-- ---------- the client is told who will serve her (no money) ----------
create or replace function booking_staff_notify() returns trigger
language plpgsql security definer set search_path = salon_pearl as $$
declare b bookings; v_name text;
begin
  select * into b from bookings where id = new.booking_id;
  if b.status not in ('requested', 'pending', 'booked', 'waiting', 'in_progress') then return new; end if;
  perform notify_staff(new.staff_id,
    case when new.part = 'finisher' then 'You finish a client' else 'New client for you' end,
    booking_who(b) || ' · ' || case when b.status = 'in_progress' then 'in the chair now'
                                    else coalesce(salon_time(b.scheduled_at), 'walk-in, now') end
      || case when b.channel = 'home' then ' · home service' || coalesce(': ' || b.address, '') else '' end,
    '/my-day');
  -- the client: who will do her hair (not when she picked this stylist herself in her request)
  if b.client_id is not null and not (b.status = 'requested' and b.preferred_staff_id is not distinct from new.staff_id) then
    select name into v_name from staff where id = new.staff_id;
    perform notify_client(b.client_id,
      case when new.part = 'finisher' then 'Your finisher' else 'Your stylist' end,
      v_name || case when new.part = 'finisher' then ' will finish your hair' else ' will be your stylist' end
        || case when b.status = 'in_progress' then '' else coalesce(' · ' || salon_time(b.scheduled_at), '') end);
  end if;
  return new;
end $$;


-- ##### 026_expenses.sql
-- =====================================================================
-- 026 – Expenses: salon expenses, staff reimbursements, audit trail
--
-- Two separate records, linked by the expense id:
--   * expenses                – money spent on the salon (counts once, when approved)
--   * staff_reimbursements    – what the salon owes a staff member who paid with
--                               their own money (created when that expense is approved)
--   * reimbursement_payments  – each instalment paid back (NEVER a new expense)
--
-- Owner = an owner account. Everyone else on staff (managers too) only submits and
-- sees their own. All reading and writing goes through the functions below; the
-- tables themselves are closed to the app.
--
-- "Bought outside" shops marked paid become approved salon expenses automatically.
-- Safe for the live salon: only adds tables / functions / one trigger.
-- =====================================================================

create table if not exists expense_categories (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique check (length(trim(name)) > 0),
  active     boolean not null default true,
  sort       int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
insert into expense_categories(name, sort) values
  ('Utilities', 1), ('Electricity', 2), ('Water', 3), ('Salon Products', 4), ('Stock Purchases', 5),
  ('Transport and Delivery', 6), ('Repairs and Maintenance', 7), ('Rent', 8), ('Salaries and Wages', 9),
  ('Cleaning Supplies', 10), ('Marketing', 11), ('Other Expenses', 12)
on conflict (name) do nothing;

create table if not exists expenses (
  id               uuid primary key default gen_random_uuid(),
  description      text not null check (length(trim(description)) > 0),
  amount           numeric(12,2) not null check (amount > 0),
  category_id      uuid not null references expense_categories(id),
  category_name    text not null,                      -- kept as it was when recorded
  expense_date     date not null,
  notes            text,
  paid_by_staff    uuid references staff(id) on delete set null,
  paid_by_name     text not null,
  payment_source   text not null check (payment_source in ('STAFF_PERSONAL', 'SALON_FUNDS')),
  salon_method     text,                               -- how salon funds paid: cash, mpesa, bank, card, other
  approval_status  text not null default 'PENDING' check (approval_status in ('PENDING', 'APPROVED', 'REJECTED')),
  created_at       timestamptz not null default now(),
  created_by       uuid references staff(id) on delete set null,
  approved_at      timestamptz,
  approved_by      uuid references staff(id) on delete set null,
  approved_by_name text,
  rejection_reason text,
  outside_buy_id   uuid unique references outside_buys(id) on delete set null  -- from "Bought outside"
);
create index if not exists expenses_date_idx on expenses (expense_date desc);
create index if not exists expenses_staff_idx on expenses (paid_by_staff, created_at desc);

create table if not exists staff_reimbursements (
  id           uuid primary key default gen_random_uuid(),
  expense_id   uuid not null unique references expenses(id) on delete restrict,
  staff_id     uuid references staff(id) on delete set null,
  staff_name   text not null,
  amount_owed  numeric(12,2) not null check (amount_owed > 0),
  amount_paid  numeric(12,2) not null default 0 check (amount_paid >= 0),
  status       text not null default 'PENDING' check (status in ('PENDING', 'PARTIALLY_REIMBURSED', 'FULLY_REIMBURSED')),
  last_paid_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check (amount_paid <= amount_owed)                     -- never overpaid, never negative
);

create table if not exists reimbursement_payments (
  id               uuid primary key default gen_random_uuid(),
  reimbursement_id uuid not null references staff_reimbursements(id) on delete restrict,
  expense_id       uuid not null references expenses(id) on delete restrict,
  staff_id         uuid references staff(id) on delete set null,
  amount           numeric(12,2) not null check (amount > 0),
  method           text not null check (method in ('cash', 'mpesa', 'bank', 'other')),
  reference        text,
  paid_on          date not null,
  notes            text,
  recorded_by      uuid references staff(id) on delete set null,
  recorded_by_name text,
  request_key      uuid unique,                          -- the same payment sent twice is refused
  created_at       timestamptz not null default now()
);

create table if not exists expense_audit (
  id               uuid primary key default gen_random_uuid(),
  expense_id       uuid references expenses(id) on delete set null,
  reimbursement_id uuid references staff_reimbursements(id) on delete set null,
  action           text not null,
  performed_by     uuid references staff(id) on delete set null,
  performed_by_name text,
  at               timestamptz not null default now(),
  previous_value   jsonb,
  new_value        jsonb,
  notes            text
);

-- closed to the app: only the functions below read and write
alter table expense_categories enable row level security;
alter table expenses enable row level security;
alter table staff_reimbursements enable row level security;
alter table reimbursement_payments enable row level security;
alter table expense_audit enable row level security;
revoke all on expense_categories, expenses, staff_reimbursements, reimbursement_payments, expense_audit from anon, authenticated;

-- payments and the audit trail are permanent
create or replace function expense_no_change() returns trigger language plpgsql as $$
begin raise exception 'Financial records cannot be changed or deleted'; end $$;
drop trigger if exists reimbursement_payments_permanent on reimbursement_payments;
create trigger reimbursement_payments_permanent before update or delete on reimbursement_payments
  for each row execute function expense_no_change();
drop trigger if exists expense_audit_permanent on expense_audit;
create trigger expense_audit_permanent before update or delete on expense_audit
  for each row execute function expense_no_change();
drop trigger if exists expenses_no_delete on expenses;
create trigger expenses_no_delete before delete on expenses for each row execute function expense_no_change();

-- ---------- helpers ----------
create or replace function exp_me() returns staff
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare s staff := current_staff();
begin
  if s.id is null then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  return s;
end $$;

create or replace function exp_owner() returns staff
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare s staff := exp_me();
begin
  if not ('owner' = any(s.roles)) then raise exception 'Only the owner can do this'; end if;
  return s;
end $$;

create or replace function exp_log(p_expense uuid, p_reimb uuid, p_action text, p_prev jsonb, p_new jsonb, p_notes text default null)
returns void language sql security definer set search_path = salon_pearl, extensions as $$
  insert into expense_audit(expense_id, reimbursement_id, action, performed_by, performed_by_name, previous_value, new_value, notes)
  values (p_expense, p_reimb, p_action, (current_staff()).id, (current_staff()).name, p_prev, p_new, p_notes)
$$;

create or replace function exp_notify_owners(p_title text, p_body text) returns void
language sql security definer set search_path = salon_pearl, extensions as $$
  select notify_staff(s.id, p_title, p_body, '/expenses') from staff s where s.active and 'owner' = any(s.roles)
$$;

-- an expense with its reimbursement and payments, as the screens show it
create or replace function exp_row(e expenses) returns jsonb
language sql stable security definer set search_path = salon_pearl, extensions as $$
  select to_jsonb(e) || jsonb_build_object(
    'reimbursement', (select to_jsonb(r) || jsonb_build_object('outstanding', r.amount_owed - r.amount_paid,
        'payments', coalesce((select jsonb_agg(to_jsonb(p) - 'request_key' order by p.created_at) from reimbursement_payments p
                               where p.reimbursement_id = r.id), '[]'::jsonb))
      from staff_reimbursements r where r.expense_id = e.id))
$$;

-- the reimbursement owed for an approved staff-paid expense
create or replace function exp_make_reimbursement(e expenses) returns uuid
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare v uuid;
begin
  if e.payment_source <> 'STAFF_PERSONAL' or e.approval_status <> 'APPROVED' then return null; end if;
  insert into staff_reimbursements(expense_id, staff_id, staff_name, amount_owed)
  values (e.id, e.paid_by_staff, e.paid_by_name, e.amount)
  on conflict (expense_id) do nothing
  returning id into v;
  return v;
end $$;

revoke execute on function exp_me(), exp_owner(), exp_log(uuid, uuid, text, jsonb, jsonb, text),
  exp_notify_owners(text, text), exp_row(expenses), exp_make_reimbursement(expenses) from public, anon, authenticated;

-- ---------- categories ----------
create or replace function exp_categories() returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare s staff := exp_me(); own boolean := 'owner' = any(s.roles);
begin
  return coalesce((select jsonb_agg(to_jsonb(c) order by c.sort, c.name) from expense_categories c where own or c.active), '[]'::jsonb);
end $$;

create or replace function exp_category_save(p jsonb) returns uuid
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare s staff := exp_owner(); v_id uuid := nullif(p->>'id', '')::uuid; v_name text := trim(coalesce(p->>'name', '')); old expense_categories;
begin
  if v_name = '' then raise exception 'Enter the category name'; end if;
  if v_id is null then
    insert into expense_categories(name, sort) values (v_name, (select coalesce(max(sort), 0) + 1 from expense_categories))
    returning id into v_id;
  else
    select * into old from expense_categories where id = v_id;
    if not found then raise exception 'Category not found'; end if;
    update expense_categories set name = v_name, active = coalesce((p->>'active')::boolean, active), updated_at = now() where id = v_id;
  end if;
  return v_id;
exception when unique_violation then raise exception 'There is already a category called %', v_name;
end $$;

-- ---------- staff: submit (paid with their own money) ----------
create or replace function exp_submit(p jsonb) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare s staff := exp_me(); c expense_categories; e expenses;
  v_amount numeric := round(coalesce(nullif(p->>'amount', '')::numeric, 0), 2);
  v_date date := nullif(p->>'expense_date', '')::date;
begin
  if trim(coalesce(p->>'description', '')) = '' then raise exception 'Enter what the money was spent on'; end if;
  if v_amount <= 0 then raise exception 'Enter an amount above 0'; end if;
  if v_amount > 10000000 then raise exception 'That amount is too large'; end if;
  if v_date is null then raise exception 'Enter the date of the expense'; end if;
  if v_date > (now() at time zone 'Africa/Nairobi')::date then raise exception 'The date cannot be in the future'; end if;
  select * into c from expense_categories where id = nullif(p->>'category_id', '')::uuid and active;
  if not found then raise exception 'Choose a category'; end if;

  insert into expenses(description, amount, category_id, category_name, expense_date, notes, paid_by_staff, paid_by_name,
                       payment_source, approval_status, created_by)
  values (trim(p->>'description'), v_amount, c.id, c.name, v_date, nullif(trim(p->>'notes'), ''), s.id, s.name,
          'STAFF_PERSONAL', 'PENDING', s.id)
  returning * into e;
  perform exp_log(e.id, null, 'EXPENSE_CREATED', null, to_jsonb(e));
  perform exp_notify_owners('Expense to approve', s.name || ' paid KSh ' || to_char(v_amount, 'FM999,999,990.##') || ' – ' || e.description);
  return exp_row(e);
end $$;

-- staff: their own expenses, what they are owed and what they have been paid
create or replace function exp_mine() returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare s staff := exp_me();
begin
  return jsonb_build_object(
    'expenses', coalesce((select jsonb_agg(exp_row(e) order by e.created_at desc) from expenses e where e.paid_by_staff = s.id), '[]'::jsonb),
    'summary', (select jsonb_build_object(
        'submitted', coalesce(sum(e.amount), 0),
        'pending', coalesce(sum(e.amount) filter (where e.approval_status = 'PENDING'), 0),
        'approved', coalesce(sum(e.amount) filter (where e.approval_status = 'APPROVED'), 0),
        'rejected', coalesce(sum(e.amount) filter (where e.approval_status = 'REJECTED'), 0),
        'owed', coalesce((select sum(r.amount_owed) from staff_reimbursements r where r.staff_id = s.id), 0),
        'reimbursed', coalesce((select sum(r.amount_paid) from staff_reimbursements r where r.staff_id = s.id), 0),
        'outstanding', coalesce((select sum(r.amount_owed - r.amount_paid) from staff_reimbursements r where r.staff_id = s.id), 0))
      from expenses e where e.paid_by_staff = s.id));
end $$;

-- ---------- owner ----------
-- add directly: paid from salon funds (approved) – or for a staff member who paid with their own money
create or replace function exp_add(p jsonb) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare s staff := exp_owner(); c expense_categories; e expenses; payer staff; v_reimb uuid;
  v_amount numeric := round(coalesce(nullif(p->>'amount', '')::numeric, 0), 2);
  v_date date := nullif(p->>'expense_date', '')::date;
  v_source text := coalesce(nullif(p->>'payment_source', ''), 'SALON_FUNDS');
begin
  if trim(coalesce(p->>'description', '')) = '' then raise exception 'Enter what the money was spent on'; end if;
  if v_amount <= 0 then raise exception 'Enter an amount above 0'; end if;
  if v_date is null then raise exception 'Enter the date of the expense'; end if;
  if v_source not in ('SALON_FUNDS', 'STAFF_PERSONAL') then raise exception 'Choose who paid'; end if;
  select * into c from expense_categories where id = nullif(p->>'category_id', '')::uuid;
  if not found then raise exception 'Choose a category'; end if;
  select * into payer from staff where id = coalesce(nullif(p->>'paid_by_staff', '')::uuid, s.id);
  if not found then raise exception 'Choose who paid'; end if;
  if v_source = 'STAFF_PERSONAL' and payer.id = s.id then raise exception 'Choose the staff member who paid with their own money'; end if;

  insert into expenses(description, amount, category_id, category_name, expense_date, notes, paid_by_staff, paid_by_name,
                       payment_source, salon_method, approval_status, created_by, approved_at, approved_by, approved_by_name)
  values (trim(p->>'description'), v_amount, c.id, c.name, v_date, nullif(trim(p->>'notes'), ''), payer.id, payer.name,
          v_source, case when v_source = 'SALON_FUNDS' then coalesce(nullif(p->>'salon_method', ''), 'cash') end,
          'APPROVED', s.id, now(), s.id, s.name)
  returning * into e;
  perform exp_log(e.id, null, 'EXPENSE_CREATED', null, to_jsonb(e), 'Recorded by the owner');
  v_reimb := exp_make_reimbursement(e);
  if v_reimb is not null then
    perform exp_log(e.id, v_reimb, 'REIMBURSEMENT_OWED', null, jsonb_build_object('amount_owed', e.amount));
    perform notify_staff(payer.id, 'Expense recorded', 'The salon owes you KSh ' || to_char(v_amount, 'FM999,999,990.##') || ' for ' || e.description, '/expenses');
  end if;
  return exp_row(e);
end $$;

-- everything, for the owner's dashboard, tables and reports
create or replace function exp_all() returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare s staff := exp_owner();
begin
  return jsonb_build_object(
    'expenses', coalesce((select jsonb_agg(exp_row(e) order by e.expense_date desc, e.created_at desc) from expenses e), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(to_jsonb(p) - 'request_key' order by p.created_at desc) from reimbursement_payments p), '[]'::jsonb));
end $$;

create or replace function exp_audit(p_expense uuid) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare s staff := exp_owner();
begin
  return coalesce((select jsonb_agg(to_jsonb(a) order by a.at) from expense_audit a where a.expense_id = p_expense), '[]'::jsonb);
end $$;

-- approve / reject a staff submission
create or replace function exp_decide(p_id uuid, p_approve boolean, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare s staff := exp_owner(); e expenses; old expenses; v_reimb uuid;
begin
  select * into e from expenses where id = p_id for update;
  if not found then raise exception 'Expense not found'; end if;
  if e.approval_status <> 'PENDING' then raise exception 'This expense was already %', lower(e.approval_status); end if;
  if e.paid_by_staff = s.id then raise exception 'You cannot approve your own expense'; end if;
  old := e;
  if p_approve then
    update expenses set approval_status = 'APPROVED', approved_at = now(), approved_by = s.id, approved_by_name = s.name
     where id = p_id returning * into e;
    perform exp_log(e.id, null, 'EXPENSE_APPROVED', jsonb_build_object('approval_status', old.approval_status), jsonb_build_object('approval_status', e.approval_status));
    v_reimb := exp_make_reimbursement(e);
    if v_reimb is not null then
      perform exp_log(e.id, v_reimb, 'REIMBURSEMENT_OWED', null, jsonb_build_object('amount_owed', e.amount));
    end if;
    perform notify_staff(e.paid_by_staff, 'Expense approved',
      e.description || ' · KSh ' || to_char(e.amount, 'FM999,999,990.##') || ' – the salon owes you this', '/expenses');
  else
    if trim(coalesce(p_reason, '')) = '' then raise exception 'Give a reason for rejecting'; end if;
    update expenses set approval_status = 'REJECTED', rejection_reason = trim(p_reason), approved_at = now(), approved_by = s.id, approved_by_name = s.name
     where id = p_id returning * into e;
    perform exp_log(e.id, null, 'EXPENSE_REJECTED', jsonb_build_object('approval_status', old.approval_status),
      jsonb_build_object('approval_status', e.approval_status, 'rejection_reason', e.rejection_reason));
    perform notify_staff(e.paid_by_staff, 'Expense rejected', e.description || ': ' || trim(p_reason), '/expenses');
  end if;
  return exp_row(e);
end $$;

-- edit details (amount only while nothing has been paid back)
create or replace function exp_edit(p jsonb) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare s staff := exp_owner(); e expenses; old expenses; c expense_categories; r staff_reimbursements;
  v_amount numeric := round(coalesce(nullif(p->>'amount', '')::numeric, 0), 2);
begin
  select * into e from expenses where id = nullif(p->>'id', '')::uuid for update;
  if not found then raise exception 'Expense not found'; end if;
  if e.outside_buy_id is not null then raise exception 'This comes from Bought outside – change it there'; end if;
  old := e;
  select * into c from expense_categories where id = coalesce(nullif(p->>'category_id', '')::uuid, e.category_id);
  if not found then raise exception 'Choose a category'; end if;
  if trim(coalesce(p->>'description', '')) = '' then raise exception 'Enter what the money was spent on'; end if;
  if v_amount <= 0 then raise exception 'Enter an amount above 0'; end if;
  select * into r from staff_reimbursements where expense_id = e.id for update;
  if v_amount <> e.amount and r.id is not null and r.amount_paid > 0 then
    raise exception 'Part of this was already paid back – the amount cannot change';
  end if;
  update expenses set description = trim(p->>'description'), amount = v_amount, category_id = c.id,
         category_name = case when c.id = e.category_id then e.category_name else c.name end,
         expense_date = coalesce(nullif(p->>'expense_date', '')::date, e.expense_date), notes = nullif(trim(p->>'notes'), '')
   where id = e.id returning * into e;
  if r.id is not null and v_amount <> old.amount then
    update staff_reimbursements set amount_owed = v_amount, updated_at = now() where id = r.id;
  end if;
  perform exp_log(e.id, r.id, 'EXPENSE_EDITED',
    jsonb_build_object('description', old.description, 'amount', old.amount, 'category', old.category_name, 'expense_date', old.expense_date, 'notes', old.notes),
    jsonb_build_object('description', e.description, 'amount', e.amount, 'category', e.category_name, 'expense_date', e.expense_date, 'notes', e.notes));
  return exp_row(e);
end $$;

-- pay a staff member back (all or part); one row per instalment, never a new expense
create or replace function exp_reimburse(p jsonb) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare s staff := exp_owner(); r staff_reimbursements; e expenses; pay reimbursement_payments;
  v_amount numeric := round(coalesce(nullif(p->>'amount', '')::numeric, 0), 2);
  v_out numeric; v_key uuid := nullif(p->>'request_key', '')::uuid; v_status text;
begin
  if v_key is not null and exists (select 1 from reimbursement_payments where request_key = v_key) then
    raise exception 'This payment was already recorded';
  end if;
  select * into r from staff_reimbursements where id = nullif(p->>'reimbursement_id', '')::uuid for update;  -- one payment at a time
  if not found then raise exception 'Reimbursement not found'; end if;
  v_out := r.amount_owed - r.amount_paid;
  if r.status = 'FULLY_REIMBURSED' or v_out <= 0 then raise exception 'This has already been paid back in full'; end if;
  if v_amount <= 0 then raise exception 'Enter an amount above 0'; end if;
  if v_amount > v_out then raise exception 'That is more than what is still owed (KSh %)', to_char(v_out, 'FM999,999,990.##'); end if;
  if coalesce(p->>'method', '') not in ('cash', 'mpesa', 'bank', 'other') then raise exception 'Choose how it was paid'; end if;

  insert into reimbursement_payments(reimbursement_id, expense_id, staff_id, amount, method, reference, paid_on, notes,
                                     recorded_by, recorded_by_name, request_key)
  values (r.id, r.expense_id, r.staff_id, v_amount, p->>'method', upper(nullif(trim(p->>'reference'), '')),
          coalesce(nullif(p->>'paid_on', '')::date, (now() at time zone 'Africa/Nairobi')::date), nullif(trim(p->>'notes'), ''),
          s.id, s.name, v_key)
  returning * into pay;
  v_status := case when r.amount_paid + v_amount >= r.amount_owed then 'FULLY_REIMBURSED' else 'PARTIALLY_REIMBURSED' end;
  update staff_reimbursements set amount_paid = amount_paid + v_amount, status = v_status, last_paid_at = now(), updated_at = now()
   where id = r.id;
  perform exp_log(r.expense_id, r.id, case when v_status = 'FULLY_REIMBURSED' then 'FULL_REIMBURSEMENT' else 'PARTIAL_REIMBURSEMENT' end,
    jsonb_build_object('amount_paid', r.amount_paid, 'status', r.status),
    jsonb_build_object('amount_paid', r.amount_paid + v_amount, 'status', v_status, 'payment', v_amount, 'payment_id', pay.id));
  select * into e from expenses where id = r.expense_id;
  perform notify_staff(r.staff_id,
    case when v_status = 'FULLY_REIMBURSED' then 'Paid back in full' else 'Part payment received' end,
    'KSh ' || to_char(v_amount, 'FM999,999,990.##') || ' for ' || e.description
      || case when v_status = 'FULLY_REIMBURSED' then '' else ' · still owed KSh ' || to_char(v_out - v_amount, 'FM999,999,990.##') end,
    '/expenses');
  return exp_row(e);
end $$;

grant execute on function exp_categories(), exp_category_save(jsonb), exp_submit(jsonb), exp_mine(), exp_add(jsonb), exp_all(),
  exp_audit(uuid), exp_decide(uuid, boolean, text), exp_edit(jsonb), exp_reimburse(jsonb) to anon, authenticated;

-- ---------- "Bought outside": a shop marked paid is a salon expense ----------
create or replace function outside_buy_expense() returns trigger
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare c expense_categories; e expenses; v_payer staff;
begin
  if new.paid_at is not null and new.cost > 0 and (tg_op = 'INSERT' or old.paid_at is null) then
    select * into c from expense_categories where name = 'Salon Products';
    if not found then select * into c from expense_categories order by sort limit 1; end if;
    select * into v_payer from staff where id = new.paid_by;
    insert into expenses(description, amount, category_id, category_name, expense_date, notes, paid_by_staff, paid_by_name,
                         payment_source, salon_method, approval_status, created_by, approved_at, approved_by, approved_by_name, outside_buy_id)
    values ('Bought outside: ' || new.item || case when new.qty <> 1 then ' × ' || new.qty::text else '' end || ' (' || new.shop || ')',
            new.cost, c.id, c.name, (new.paid_at at time zone 'Africa/Nairobi')::date, new.notes, v_payer.id, coalesce(v_payer.name, 'Salon'),
            'SALON_FUNDS', new.paid_method, 'APPROVED', new.paid_by, now(), new.paid_by, v_payer.name, new.id)
    on conflict (outside_buy_id) do update set approval_status = 'APPROVED', rejection_reason = null, amount = excluded.amount
    returning * into e;
    perform exp_log(e.id, null, 'EXPENSE_CREATED', null, to_jsonb(e), 'From Bought outside');
  elsif tg_op = 'UPDATE' and new.paid_at is null and old.paid_at is not null then
    update expenses set approval_status = 'REJECTED', rejection_reason = 'Shop payment undone in Bought outside'
     where outside_buy_id = new.id returning * into e;
    if e.id is not null then perform exp_log(e.id, null, 'EXPENSE_REJECTED', null, to_jsonb(e), 'Shop payment undone'); end if;
  end if;
  return new;
end $$;
drop trigger if exists outside_buy_expense on outside_buys;
create trigger outside_buy_expense after insert or update of paid_at on outside_buys
  for each row execute function outside_buy_expense();

-- shops already paid before this update
insert into expenses(description, amount, category_id, category_name, expense_date, notes, paid_by_staff, paid_by_name,
                     payment_source, salon_method, approval_status, created_by, approved_at, approved_by, approved_by_name, outside_buy_id)
select 'Bought outside: ' || o.item || case when o.qty <> 1 then ' × ' || o.qty::text else '' end || ' (' || o.shop || ')',
       o.cost, c.id, c.name, (o.paid_at at time zone 'Africa/Nairobi')::date, o.notes, o.paid_by, coalesce(st.name, 'Salon'),
       'SALON_FUNDS', o.paid_method, 'APPROVED', o.paid_by, o.paid_at, o.paid_by, st.name, o.id
  from outside_buys o
  cross join lateral (select * from expense_categories where name = 'Salon Products') c
  left join staff st on st.id = o.paid_by
 where o.paid_at is not null and o.cost > 0
on conflict (outside_buy_id) do nothing;

-- the Expenses screen is open to every staff member (each sees only their own unless owner)
create or replace function staff_area_list() returns text[] language sql immutable as $$
  select array['dashboard','desk','my-day','bookings','checkout','sales','clients','debts','services','products','team','school','reports','outside','expenses']
$$;


-- ##### 027_pay_amounts_only.sql
-- =====================================================================
-- 027 – Staff pay in SHILLINGS only (no percentages)
--
--   * every sale is paid with amounts: salon fee, finisher, main stylist (KSh);
--     the owner keeps the rest – the old "commission %" rule is gone
--   * today's percentages are turned into amounts ONCE so pay stays as it was:
--       service: main stylist = price × its commission %   (e.g. 10% of 1,600 → 160)
--       product: staff get    = price × its commission %   per item sold
--     the owner then changes any amount on the Service menu / Products
--   * a service without an amount uses the default in Settings (KSh)
--   * two stylists on one job share the stylist amount equally, or the owner types
--     each person's amount at checkout (no 50/50 percentages)
--
-- Sales already recorded never change.
-- =====================================================================

alter table products add column if not exists staff_fee numeric(12,2) check (staff_fee is null or staff_fee >= 0);

-- today's percentages → amounts (only where no amount was set yet)
update services set stylist_fee = round(price * commission_pct / 100) where stylist_fee is null;
update products set staff_fee = round(price * commission_pct / 100) where staff_fee is null;

-- amounts are always on; the default for a service without its own amount is in KSh
insert into settings(key, value) values ('pay_rule', '"fee_split"') on conflict (key) do update set value = '"fee_split"';
insert into settings(key, value) values ('stylist_fee', '0') on conflict (key) do nothing;
-- the finisher used to get a share of the commission (nothing on 0% services): start at 0 until the owner sets amounts
insert into settings(key, value) values ('finisher_fee', '0') on conflict (key) do nothing;
drop policy if exists read_all on settings;
create policy read_all on settings for select to anon, authenticated
  using (key not in ('pay_rule', 'salon_fee', 'finisher_fee', 'stylist_balance_pct', 'stylist_fee') or (select is_owner()));

-- ---------- the split, in amounts ----------
--   p_pay (owner, this job only): {salon_fee, people: {staff_id: amount}}   – each person's own amount
--                                 or {salon_fee, finisher_fee, stylist_amount}  – shared equally
create or replace function apply_fee_split(p_sale uuid, p_staff jsonb, p_pay jsonb)
returns jsonb language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare
  d_salon numeric := setting_num('salon_fee', 200);
  d_fin   numeric := setting_num('finisher_fee', 250);
  d_sty   numeric := setting_num('stylist_fee', 0);
  v_factor numeric; v_has_fin boolean; v_people jsonb;
  v_net numeric := 0; v_salon numeric := 0; v_fin numeric := 0; v_sty numeric := 0;
  v_mains int; v_fins int;
  r record; v_out jsonb;
begin
  select case when subtotal > 0 then (subtotal - discount) / subtotal else 0 end into v_factor
    from sales where id = p_sale;

  -- mark the finishers
  update sale_staff ss set part = 'finisher'
    from jsonb_array_elements(coalesce(p_staff, '[]')) s
   where ss.sale_id = p_sale and ss.staff_id = (s->>'staff_id')::uuid and s->>'part' = 'finisher';
  select count(*) filter (where part = 'main'), count(*) filter (where part = 'finisher')
    into v_mains, v_fins from sale_staff where sale_id = p_sale;
  if v_mains = 0 then -- only finishers chosen: they did the whole job
    update sale_staff set part = 'main' where sale_id = p_sale;
    v_mains := v_fins; v_fins := 0;
  end if;
  v_has_fin := v_fins > 0;

  -- service lines: each service's amounts (or the Settings defaults)
  for r in
    select si.line_total * v_factor as net, si.qty,
           coalesce(sv.salon_fee, d_salon) as sf, coalesce(sv.finisher_fee, d_fin) as ff, coalesce(sv.stylist_fee, d_sty) as stf
      from sale_items si left join services sv on sv.id = si.service_id
     where si.sale_id = p_sale and si.kind = 'service'
  loop
    declare s numeric; f numeric; t numeric; begin
      s := least(r.sf * r.qty, r.net);
      f := case when v_has_fin then least(r.ff * r.qty, r.net - s) else 0 end;
      t := least(r.stf * r.qty, r.net - s - f);
      v_net := v_net + r.net; v_salon := v_salon + s; v_fin := v_fin + f; v_sty := v_sty + t;
    end;
  end loop;

  -- amounts the owner typed for this job
  if p_pay is not null and p_pay <> 'null'::jsonb then
    v_salon := coalesce(nullif(p_pay->>'salon_fee', '')::numeric, v_salon);
    if v_salon < 0 then raise exception 'Amounts cannot be negative'; end if;
    v_people := nullif(p_pay->'people', 'null'::jsonb);
    if v_people is not null then
      if exists (select 1 from jsonb_each_text(v_people) x where x.value::numeric < 0) then raise exception 'Amounts cannot be negative'; end if;
      if exists (select 1 from jsonb_object_keys(v_people) k where not exists (select 1 from sale_staff where sale_id = p_sale and staff_id = k::uuid)) then
        raise exception 'An amount was given for someone not on this job';
      end if;
      select coalesce(sum((v_people->>ss.staff_id::text)::numeric) filter (where ss.part = 'main'), 0),
             coalesce(sum((v_people->>ss.staff_id::text)::numeric) filter (where ss.part = 'finisher'), 0)
        into v_sty, v_fin from sale_staff ss where ss.sale_id = p_sale;
    else
      v_fin := case when v_has_fin then coalesce(nullif(p_pay->>'finisher_fee', '')::numeric, v_fin) else 0 end;
      v_sty := coalesce(nullif(p_pay->>'stylist_amount', '')::numeric, v_sty);
      if v_fin < 0 or v_sty < 0 then raise exception 'Amounts cannot be negative'; end if;
    end if;
    if v_salon + v_fin + v_sty > v_net + 0.001 then
      raise exception 'Salon fee, finisher and stylist (KSh %) are more than the services (KSh %)', round(v_salon + v_fin + v_sty, 2), round(v_net, 2);
    end if;
  end if;

  v_sty := round(v_sty, 2); v_fin := round(v_fin, 2); v_salon := round(v_salon, 2); v_net := round(v_net, 2);

  -- replace the pay rows of this sale
  delete from staff_earnings where sale_id = p_sale and kind = 'commission';
  insert into staff_earnings(sale_id, staff_id, kind, amount)
  select p_sale, staff_id, 'commission', round(sum(amt), 2) from (
    -- products: a set amount per item, shared by everyone on the job
    select ss.staff_id, coalesce(pr.staff_fee, 0) * si.qty / greatest(v_mains + v_fins, 1) as amt
      from sale_items si join products pr on pr.id = si.product_id
      cross join sale_staff ss
     where si.sale_id = p_sale and ss.sale_id = p_sale and si.kind = 'product'
    union all
    -- services: each person's own amount (owner typed) or the amounts shared equally
    select ss.staff_id,
           case when v_people is not null then coalesce((v_people->>ss.staff_id::text)::numeric, 0)
                when ss.part = 'finisher' then v_fin / nullif(v_fins, 0)
                else v_sty / nullif(v_mains, 0) end
      from sale_staff ss where ss.sale_id = p_sale
  ) x
  group by staff_id
  having round(sum(amt), 2) > 0;

  v_out := jsonb_build_object('rule', 'amounts', 'services', v_net, 'salon_fee', v_salon, 'finisher_fee', v_fin,
    'stylist', v_sty, 'owner_keeps', round(v_net - v_salon - v_fin - v_sty, 2),
    'salon_keeps', round(v_net - v_fin - v_sty, 2), 'chosen', p_pay is not null and p_pay <> 'null'::jsonb,
    'people', v_people);
  update sales set pay_split = v_out where id = p_sale;
  return v_out;
end $$;
revoke execute on function apply_fee_split(uuid, jsonb, jsonb) from public, anon, authenticated;

-- checkout: the amounts always apply (owner-only changes, outside items as in 025)
create or replace function checkout(p jsonb) returns uuid
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare v_sale uuid; v_pay jsonb := nullif(p->'pay', 'null'::jsonb);
begin
  perform require_staff(array['checkout']);
  if v_pay is not null and api_caller() and not is_owner() then
    raise exception 'Only the owner can change the pay split';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p->'items', '[]')) i
              join outside_buys o on o.id = nullif(i->>'outside_id', '')::uuid
             where o.sale_id is not null) then
    raise exception 'An outside item is already on another bill';
  end if;
  v_sale := checkout_core(p || jsonb_build_object('entered_by', my_staff_id()));
  perform apply_fee_split(v_sale, p->'staff', v_pay);
  perform set_config('dbh.outside_billing', 'on', true);
  update outside_buys o set sale_id = v_sale
    from jsonb_array_elements(coalesce(p->'items', '[]')) i
   where o.id = nullif(i->>'outside_id', '')::uuid and o.sale_id is null;
  update sale_items si set unit_cost = round(o.cost / o.qty, 2)
    from outside_buys o
   where si.sale_id = v_sale and o.sale_id = v_sale and si.kind = 'product' and si.product_id is null and si.name = o.item;
  perform set_config('dbh.outside_billing', '', true);
  return v_sale;
end $$;


-- ##### 028_receipts_and_pay_breakdown.sql
-- =====================================================================
-- 028 – Receipts for every sale, and the staff pay breakdown
--
--   * every sale gets a receipt number (DBH-000123); old sales are numbered by date
--   * any staff member can open a receipt (no commission, no client phone on it)
--   * each person's commission is broken down job by job (client, service, role, amount)
--   * the owner can change what someone gets for a job, or add a bonus / deduction,
--     always with a reason – kept forever, the staff member is told
--   * paying staff (any amount) tells them; unpaid goes down straight away
--
-- Only adds things: no sale, payment or pay record already saved is changed.
-- =====================================================================

-- ---------- receipt numbers ----------
create sequence if not exists sales_receipt_seq;
alter table sales add column if not exists receipt_no bigint;
update sales s set receipt_no = x.n
  from (select id, row_number() over (order by sold_at, id) as n from sales) x
 where s.id = x.id and s.receipt_no is null;
select setval('sales_receipt_seq', greatest(coalesce((select max(receipt_no) from sales), 0), 1),
              (select max(receipt_no) from sales) is not null);
alter table sales alter column receipt_no set default nextval('sales_receipt_seq');
create unique index if not exists sales_receipt_no_idx on sales (receipt_no);
grant select (receipt_no) on sales to anon, authenticated;

create or replace function receipt_label(n bigint) returns text language sql immutable as $$
  select 'DBH-' || lpad(n::text, 6, '0')
$$;

-- one receipt: what was bought, what was paid, who served – never commission or the client's number
create or replace function sale_receipt(p_sale uuid) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare s sales; v_out jsonb;
begin
  if not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  select * into s from sales where id = p_sale;
  if s.id is null then raise exception 'Sale not found'; end if;
  select jsonb_build_object(
    'id', s.id, 'receipt_no', receipt_label(s.receipt_no), 'sold_at', s.sold_at, 'status', s.status,
    'void_reason', s.void_reason, 'channel', s.channel,
    'client', coalesce((select name from clients where id = s.client_id), s.guest_name, 'Walk-in client'),
    'client_phone', case when is_owner() then (select coalesce(nullif(whatsapp, ''), phone) from clients where id = s.client_id) end,
    'subtotal', s.subtotal, 'discount', s.discount, 'transport_fee', s.transport_fee,
    'total', s.total, 'paid', s.paid, 'balance', s.balance,
    'items', coalesce((select jsonb_agg(jsonb_build_object('name', si.name, 'kind', si.kind, 'qty', si.qty,
                 'unit_price', si.unit_price, 'line_total', si.line_total) order by si.kind desc, si.name)
               from sale_items si where si.sale_id = s.id), '[]'),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('kind', p.kind, 'method', p.method, 'amount', p.amount,
                 'mpesa_ref', p.mpesa_ref, 'paid_at', p.paid_at) order by p.paid_at)
               from payments p
              where p.sale_id = s.id or (s.booking_id is not null and p.booking_id = s.booking_id and p.kind = 'deposit' and p.sale_id is null)), '[]'),
    'served_by', coalesce((select jsonb_agg(jsonb_build_object('name', st.name, 'part', ss.part) order by ss.part desc, st.name)
               from sale_staff ss join staff st on st.id = ss.staff_id where ss.sale_id = s.id), '[]'),
    'entered_by', (select name from staff where id = s.entered_by)
  ) into v_out;
  return v_out;
end $$;

-- receipts list for any staff member: date range and / or a search (receipt number or client name)
create or replace function receipt_list(p_from date, p_to date, p_term text default null) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare v_term text := nullif(trim(coalesce(p_term, '')), ''); v_no bigint;
begin
  if not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  v_no := nullif(regexp_replace(coalesce(v_term, ''), '\D', '', 'g'), '')::bigint;
  return coalesce((select jsonb_agg(r order by r->>'sold_at' desc) from (
    select jsonb_build_object('id', s.id, 'receipt_no', receipt_label(s.receipt_no), 'sold_at', s.sold_at,
             'client', coalesce(c.name, s.guest_name, 'Walk-in client'), 'total', s.total, 'balance', s.balance, 'status', s.status) as r
      from sales s left join clients c on c.id = s.client_id
     where (v_term is null and s.sold_at >= (p_from::timestamp at time zone 'Africa/Nairobi')
                           and s.sold_at < ((p_to + 1)::timestamp at time zone 'Africa/Nairobi'))
        or (v_term is not null and (s.receipt_no = v_no or coalesce(c.name, s.guest_name, '') ilike '%' || v_term || '%'))
     order by s.sold_at desc
     limit 200) x), '[]');
end $$;

-- ---------- pay changes by the owner (kept forever) ----------
create table if not exists staff_pay_adjustments (
  id         uuid primary key default gen_random_uuid(),
  staff_id   uuid not null references staff(id) on delete restrict,
  sale_id    uuid references sales(id) on delete restrict,   -- the job it changes; empty = bonus / deduction
  amount     numeric(12,2) not null check (amount <> 0),     -- + added, − taken off
  old_amount numeric(12,2),                                  -- job: what it was before
  new_amount numeric(12,2),                                  -- job: what it is now
  reason     text not null check (length(trim(reason)) > 0),
  made_by    uuid references staff(id) on delete set null,
  made_at    timestamptz not null default now()
);
create index if not exists staff_pay_adjustments_staff_idx on staff_pay_adjustments (staff_id);
alter table staff_pay_adjustments enable row level security;
revoke all on staff_pay_adjustments from anon, authenticated;
grant select on staff_pay_adjustments to anon, authenticated;
drop policy if exists read_own_or_team on staff_pay_adjustments;
create policy read_own_or_team on staff_pay_adjustments for select to anon, authenticated
  using (staff_id = (select my_staff_id()) or (select staff_can(array['team', 'reports'])));
drop trigger if exists staff_pay_adjustments_permanent on staff_pay_adjustments;
create trigger staff_pay_adjustments_permanent before update or delete on staff_pay_adjustments
  for each row execute function expense_no_change();

-- a job's pay counts only while the sale stands (a voided sale pays nothing)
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
                      where a.staff_id = sf.id and (a.sale_id is null or s.status = 'completed')),0) as earned_total
from staff sf;

-- everything one person earned, job by job (no prices – only what they get)
create or replace function pay_breakdown(p_staff uuid) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
begin
  if not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  if p_staff is distinct from my_staff_id() and not staff_can(array['team', 'reports']) then
    raise exception 'You can only see your own pay';
  end if;
  return jsonb_build_object(
    'jobs', coalesce((select jsonb_agg(j order by j->>'sold_at') from (
      select jsonb_build_object(
        'sale_id', s.id, 'receipt_no', receipt_label(s.receipt_no), 'sold_at', s.sold_at,
        'client', coalesce(c.name, s.guest_name, 'Walk-in client'),
        'part', coalesce((select part from sale_staff where sale_id = s.id and staff_id = p_staff), 'main'),
        'items', coalesce((select jsonb_agg(case when si.qty <> 1 then si.name || ' ×' || trim(to_char(si.qty, 'FM999990.##')) else si.name end
                             order by si.kind desc, si.name) from sale_items si where si.sale_id = s.id), '[]'),
        'shared_with', coalesce((select jsonb_agg(st.name order by st.name) from sale_staff ss join staff st on st.id = ss.staff_id
                                  where ss.sale_id = s.id and ss.staff_id <> p_staff), '[]'),
        'commission', coalesce((select sum(amount) from staff_earnings where sale_id = s.id and staff_id = p_staff and kind = 'commission'), 0),
        'transport', coalesce((select sum(amount) from staff_earnings where sale_id = s.id and staff_id = p_staff and kind = 'transport'), 0),
        'adjusted', coalesce((select sum(amount) from staff_pay_adjustments where sale_id = s.id and staff_id = p_staff), 0),
        'changes', coalesce((select jsonb_agg(jsonb_build_object('old', a.old_amount, 'new', a.new_amount, 'reason', a.reason,
                       'at', a.made_at, 'by', (select name from staff where id = a.made_by)) order by a.made_at)
                     from staff_pay_adjustments a where a.sale_id = s.id and a.staff_id = p_staff), '[]')) as j
        from sales s left join clients c on c.id = s.client_id
       where s.status = 'completed'
         and (exists (select 1 from staff_earnings e where e.sale_id = s.id and e.staff_id = p_staff)
           or exists (select 1 from staff_pay_adjustments a where a.sale_id = s.id and a.staff_id = p_staff))) x), '[]'),
    'extras', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'amount', a.amount, 'reason', a.reason, 'at', a.made_at,
                 'by', (select name from staff where id = a.made_by)) order by a.made_at)
               from staff_pay_adjustments a where a.staff_id = p_staff and a.sale_id is null), '[]'),
    'payouts', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'kind', p.kind, 'amount', p.amount, 'method', p.method,
                 'paid_at', p.paid_at, 'note', p.note) order by p.paid_at)
               from staff_payouts p where p.staff_id = p_staff), '[]'));
end $$;

-- owner: change one job's pay (p.sale_id + p.new_amount) or add a bonus / deduction (p.amount, + or −)
create or replace function pay_adjust(p jsonb) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare
  me staff := exp_owner();
  v_staff uuid := nullif(p->>'staff_id', '')::uuid;
  v_sale uuid := nullif(p->>'sale_id', '')::uuid;
  v_reason text := trim(coalesce(p->>'reason', ''));
  v_old numeric; v_new numeric; v_amt numeric; v_client text; v_id uuid;
begin
  if v_staff is null or not exists (select 1 from staff where id = v_staff) then raise exception 'Choose a staff member'; end if;
  if v_reason = '' then raise exception 'Give a reason for the change'; end if;
  if v_sale is not null then
    if not exists (select 1 from sales where id = v_sale and status = 'completed') then raise exception 'That sale was voided or not found'; end if;
    if not exists (select 1 from sale_staff where sale_id = v_sale and staff_id = v_staff)
       and not exists (select 1 from staff_earnings where sale_id = v_sale and staff_id = v_staff) then
      raise exception 'This person was not on that job';
    end if;
    v_new := nullif(p->>'new_amount', '')::numeric;
    if v_new is null or v_new < 0 then raise exception 'Type the new amount (0 or more)'; end if;
    v_old := coalesce((select sum(amount) from staff_earnings where sale_id = v_sale and staff_id = v_staff), 0)
           + coalesce((select sum(amount) from staff_pay_adjustments where sale_id = v_sale and staff_id = v_staff), 0);
    v_amt := round(v_new - v_old, 2);
    if v_amt = 0 then raise exception 'That is already the amount'; end if;
    insert into staff_pay_adjustments(staff_id, sale_id, amount, old_amount, new_amount, reason, made_by)
    values (v_staff, v_sale, v_amt, v_old, v_new, v_reason, me.id) returning id into v_id;
    select coalesce(c.name, s.guest_name, 'a client') into v_client from sales s left join clients c on c.id = s.client_id where s.id = v_sale;
    perform notify_staff(v_staff, 'Your pay was changed',
      format('Job for %s: KSh %s → KSh %s. Reason: %s', v_client, to_char(v_old, 'FM999,999,990'), to_char(v_new, 'FM999,999,990'), v_reason), '/my-earnings');
  else
    v_amt := round(nullif(p->>'amount', '')::numeric, 2);
    if v_amt is null or v_amt = 0 then raise exception 'Type an amount (+ bonus or − deduction)'; end if;
    insert into staff_pay_adjustments(staff_id, amount, reason, made_by)
    values (v_staff, v_amt, v_reason, me.id) returning id into v_id;
    perform notify_staff(v_staff, case when v_amt > 0 then 'Bonus added' else 'Deduction' end,
      format('KSh %s %s your pay. Reason: %s', to_char(abs(v_amt), 'FM999,999,990'), case when v_amt > 0 then 'added to' else 'taken off' end, v_reason), '/my-earnings');
  end if;
  return jsonb_build_object('id', v_id, 'change', v_amt);
end $$;

-- ---------- tell staff when they earn and when they are paid ----------
create or replace function staff_earnings_notify() returns trigger
language plpgsql security definer set search_path = salon_pearl as $$
declare v_client text;
begin
  if new.amount <= 0 then return new; end if;
  select coalesce(c.name, s.guest_name, 'a client') into v_client from sales s left join clients c on c.id = s.client_id where s.id = new.sale_id;
  perform notify_staff(new.staff_id,
    case when new.kind = 'transport' then 'Transport earned' else 'New commission' end,
    format('KSh %s · %s', to_char(new.amount, 'FM999,999,990'), v_client), '/my-earnings');
  return new;
end $$;
drop trigger if exists staff_earnings_notify on staff_earnings;
create trigger staff_earnings_notify after insert on staff_earnings for each row execute function staff_earnings_notify();

create or replace function staff_payouts_notify() returns trigger
language plpgsql security definer set search_path = salon_pearl as $$
declare v_left numeric;
begin
  select unpaid into v_left from v_staff_balances where staff_id = new.staff_id;
  perform notify_staff(new.staff_id,
    case new.kind when 'advance' then 'Advance paid' when 'bonus' then 'Bonus paid' else 'You were paid' end,
    format('KSh %s (%s). Still unpaid: KSh %s', to_char(new.amount, 'FM999,999,990'),
      case new.method when 'cash' then 'cash' when 'card' then 'card' else 'M-Pesa' end,
      to_char(greatest(coalesce(v_left, 0), 0), 'FM999,999,990')), '/my-earnings');
  return new;
end $$;
drop trigger if exists staff_payouts_notify on staff_payouts;
create trigger staff_payouts_notify after insert on staff_payouts for each row execute function staff_payouts_notify();

-- ---------- receipts screen for everyone ----------
create or replace function staff_area_list() returns text[] language sql immutable as $$
  select array['dashboard','desk','my-day','bookings','checkout','sales','clients','debts','services','products','team','school','reports','outside','expenses','receipts']
$$;

revoke execute on function staff_earnings_notify(), staff_payouts_notify() from public, anon, authenticated;
grant execute on function sale_receipt(uuid), receipt_list(date, date, text), pay_breakdown(uuid), pay_adjust(jsonb) to anon, authenticated;


-- ##### 029_school_bookings.sql
-- =====================================================================
-- School bookings (client app): book one or more courses at once and pay one month's fee per
-- course to hold the places. The booking fee is non-refundable but never lost: money from a
-- declined / cancelled booking counts toward the next booking (they only top up).
-- The OWNER accepts (discount per course + a teacher from the stylists/tutors) or declines.
-- Teachers see their students. Each school fee payment notifies the student with the new balance.
-- Additive only: new tables/columns; stk_create / stk_complete / portal_school / portal_catalog /
-- v_student_balances / payments_notify are replaced with supersets.
-- =====================================================================

-- ---------- columns ----------
alter table courses  add column if not exists booking_fee numeric(12,2) check (booking_fee is null or booking_fee >= 0);
alter table students add column if not exists teacher_id uuid references staff(id) on delete set null;
alter table students add column if not exists discount numeric(12,2) not null default 0;
alter table students add column if not exists booking_credit numeric(12,2) not null default 0;  -- part of a booking fee counted as paid

create sequence if not exists school_booking_seq;
create table if not exists school_bookings (
  id              uuid primary key default gen_random_uuid(),
  booking_no      int not null unique default nextval('school_booking_seq'),
  client_id       uuid references clients(id) on delete set null,
  name            text not null,
  phone           text,
  email           text,
  guardian_name   text,
  guardian_phone  text,
  preferred_start date,
  notes           text,
  status          text not null default 'awaiting_fee'
                  check (status in ('awaiting_fee','held','accepted','declined','cancelled')),
  fee_total       numeric(12,2) not null,            -- one month per course
  credit_used     numeric(12,2) not null default 0,  -- kept money from an earlier booking
  response_note   text,
  answered_by     uuid references staff(id) on delete set null,
  created_at      timestamptz not null default now(),
  held_at         timestamptz,
  answered_at     timestamptz
);
create index if not exists school_bookings_status_idx on school_bookings (status, created_at);
create index if not exists school_bookings_client_idx on school_bookings (client_id);

create table if not exists school_booking_items (
  id           uuid primary key default gen_random_uuid(),
  booking_id   uuid not null references school_bookings(id) on delete cascade,
  course_id    uuid not null references courses(id) on delete restrict,
  booking_fee  numeric(12,2) not null,
  course_total numeric(12,2) not null,
  sort         int not null default 0,
  student_id   uuid references students(id) on delete set null
);
create index if not exists school_booking_items_booking_idx on school_booking_items (booking_id);

alter table students add column if not exists school_booking_id uuid references school_bookings(id) on delete set null;
alter table payments add column if not exists school_booking_id uuid references school_bookings(id) on delete set null;
alter table mpesa_stk_requests add column if not exists school_booking_id uuid references school_bookings(id) on delete set null;
alter table mpesa_stk_requests drop constraint if exists mpesa_stk_requests_purpose_check;
alter table mpesa_stk_requests add constraint mpesa_stk_requests_purpose_check
  check (purpose in ('deposit','debt','school_fee','school_booking'));

-- only the owner reads these directly; everything else goes through the functions below
alter table school_bookings enable row level security;
alter table school_booking_items enable row level security;
drop policy if exists owner_read on school_bookings;
create policy owner_read on school_bookings for select to anon, authenticated using ((select is_owner()));
drop policy if exists owner_read on school_booking_items;
create policy owner_read on school_booking_items for select to anon, authenticated using ((select is_owner()));

-- ---------- money helpers ----------
-- One month's fee: the monthly fee; a whole-course fee is split by months (4 weeks = 1 month,
-- rounded to the nearest 100). The owner can type a different amount on the course.
create or replace function course_booking_fee(p_course uuid) returns numeric
language sql stable security definer set search_path = salon_pearl as $$
  select least(coalesce(c.booking_fee,
           case when c.fee_type = 'monthly' then c.fee
                when c.duration_unit = 'months' then round(c.fee / greatest(c.duration_value, 1), -2)
                else round(c.fee / greatest(c.duration_value / 4.0, 1), -2) end),
         course_total(c.id))
    from courses c where c.id = p_course
$$;

create or replace function school_booking_label(n int) returns text language sql immutable as $$
  select 'SB-' || lpad(n::text, 4, '0')
$$;

create or replace function school_booking_paid(p_booking uuid) returns numeric
language sql stable security definer set search_path = salon_pearl as $$
  select coalesce(sum(amount), 0) from payments where school_booking_id = p_booking
$$;

-- still to pay before the places are held
create or replace function school_booking_due(p_booking uuid) returns numeric
language sql stable security definer set search_path = salon_pearl as $$
  select greatest(b.fee_total - b.credit_used - school_booking_paid(b.id), 0) from school_bookings b where b.id = p_booking
$$;

-- kept booking money a client can still use: all money paid − money held by open bookings
-- − money moved onto students of accepted bookings
create or replace function school_credit(p_client uuid) returns numeric
language sql stable security definer set search_path = salon_pearl as $$
  select greatest(coalesce(sum(
           school_booking_paid(b.id)
           - case when b.status in ('awaiting_fee','held') then school_booking_paid(b.id) + b.credit_used
                  when b.status = 'accepted' then coalesce((select sum(st.booking_credit) from students st where st.school_booking_id = b.id), 0)
                  else 0 end), 0), 0)
    from school_bookings b where b.client_id = p_client
$$;

create or replace function school_booking_json(b school_bookings, p_owner boolean default false) returns jsonb
language sql stable security definer set search_path = salon_pearl as $$
  select jsonb_build_object(
    'id', b.id, 'booking_no', school_booking_label(b.booking_no), 'status', b.status, 'name', b.name,
    'phone', case when p_owner then b.phone end, 'email', case when p_owner then b.email end,
    'guardian_name', b.guardian_name, 'guardian_phone', case when p_owner then b.guardian_phone end,
    'preferred_start', b.preferred_start, 'notes', b.notes, 'response_note', b.response_note,
    'fee_total', b.fee_total, 'credit_used', b.credit_used, 'paid', school_booking_paid(b.id), 'due', school_booking_due(b.id),
    'created_at', b.created_at, 'held_at', b.held_at, 'answered_at', b.answered_at,
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'course_id', i.course_id, 'course', c.name,
        'booking_fee', i.booking_fee, 'course_total', i.course_total, 'student_id', i.student_id,
        'discount', st.discount, 'total_fee', st.total_fee,
        'teacher', (select name from staff where id = st.teacher_id)) order by i.sort)
      from school_booking_items i join courses c on c.id = i.course_id left join students st on st.id = i.student_id
      where i.booking_id = b.id), '[]'::jsonb))
$$;

create or replace function school_notify_owner(p_title text, p_body text) returns void
language sql security definer set search_path = salon_pearl as $$
  select notify_staff(s.id, p_title, p_body, '/school?tab=bookings') from staff s
   where s.active and s.account_status = 'approved' and 'owner' = any(s.roles)
$$;

-- money in for a booking (M-Pesa prompt); when the fee is covered the places are held
create or replace function school_booking_pay(p_booking uuid, p_method text, p_amount numeric, p_ref text) returns uuid
language plpgsql security definer set search_path = salon_pearl as $$
declare b school_bookings; v_pay uuid;
begin
  select * into b from school_bookings where id = p_booking for update;
  if b.id is null then raise exception 'School booking not found'; end if;
  insert into payments(kind, client_id, school_booking_id, method, amount, mpesa_ref, mpesa_at, note)
  values ('school_fee', b.client_id, b.id, p_method, p_amount, p_ref, case when p_method like 'mpesa%' then now() end,
          'Booking fee ' || school_booking_label(b.booking_no))
  returning id into v_pay;
  if b.status = 'awaiting_fee' and school_booking_due(b.id) <= 0 then
    perform school_booking_held(b.id);
  end if;
  return v_pay;
end $$;

create or replace function school_booking_held(p_booking uuid) returns void
language plpgsql security definer set search_path = salon_pearl as $$
declare b school_bookings; v_courses text;
begin
  update school_bookings set status = 'held', held_at = now() where id = p_booking and status = 'awaiting_fee' returning * into b;
  if b.id is null then return; end if;
  select string_agg(c.name, ', ' order by i.sort) into v_courses
    from school_booking_items i join courses c on c.id = i.course_id where i.booking_id = b.id;
  perform notify_client(b.client_id, 'Booked successfully',
    school_booking_label(b.booking_no) || ': your place is held for ' || v_courses || '. The school will confirm your start.', '/portal/school');
  perform school_notify_owner('New school booking', b.name || ' – ' || v_courses || ' (' || school_booking_label(b.booking_no) || ')');
end $$;
revoke execute on function school_booking_pay(uuid, text, numeric, text) from public, anon, authenticated;
revoke execute on function school_booking_held(uuid) from public, anon, authenticated;
revoke execute on function school_notify_owner(text, text) from public, anon, authenticated;

-- ---------- students: booking money counts as paid; teacher name ----------
drop view if exists v_student_balances;
create view v_student_balances with (security_invoker = true) as
select st.*, co.name as course_name,
       st.booking_credit + coalesce((select sum(amount) from payments p where p.student_id = st.id and p.kind = 'school_fee'),0) as paid,
       st.total_fee - st.booking_credit - coalesce((select sum(amount) from payments p where p.student_id = st.id and p.kind = 'school_fee'),0) as balance,
       (select name from staff t where t.id = st.teacher_id) as teacher_name
from students st join courses co on co.id = st.course_id;
grant select on v_student_balances to anon, authenticated;

-- ---------- client app ----------
-- p = { course_ids: [...], name, phone, email?, guardian_name?, guardian_phone?, preferred_start?, notes?, agree: true }
create or replace function portal_school_book(p_token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = salon_pearl as $$
declare
  v uuid := portal_client(p_token); v_start date := nullif(p->>'preferred_start', '')::date;
  v_ids uuid[]; v_n int; v_total numeric := 0; v_credit numeric; v_b school_bookings; v_course courses; v_i int := 0; v_dup text;
begin
  select array_agg(distinct x::uuid) into v_ids from jsonb_array_elements_text(coalesce(p->'course_ids', '[]'::jsonb)) x;
  v_n := coalesce(array_length(v_ids, 1), 0);
  if v_n = 0 then raise exception 'Choose at least one course'; end if;
  if (select count(*) from courses where id = any(v_ids) and active) <> v_n then raise exception 'A course you chose is no longer open'; end if;
  if coalesce(trim(p->>'name'), '') = '' then raise exception 'Enter the student''s full name'; end if;
  if mpesa_phone(p->>'phone') is null then raise exception 'Enter a valid phone number for the student'; end if;
  if nullif(p->>'guardian_phone', '') is not null and mpesa_phone(p->>'guardian_phone') is null then
    raise exception 'Enter a valid phone number for the guardian / next of kin';
  end if;
  if v_start is not null and v_start < (now() at time zone 'Africa/Nairobi')::date then raise exception 'Choose a start date from today on'; end if;
  if coalesce((p->>'agree')::boolean, false) is not true then raise exception 'Please accept that the booking fee is non-refundable'; end if;
  select string_agg(distinct c.name, ', ') into v_dup
    from school_bookings b join school_booking_items i on i.booking_id = b.id join courses c on c.id = i.course_id
   where b.client_id = v and b.status in ('awaiting_fee','held') and i.course_id = any(v_ids)
     and lower(b.name) = lower(trim(p->>'name'));
  if v_dup is not null then raise exception 'You already booked %. Open it under My bookings.', v_dup; end if;

  select coalesce(sum(course_booking_fee(id)), 0) into v_total from courses where id = any(v_ids);
  v_credit := least(school_credit(v), v_total);
  insert into school_bookings(client_id, name, phone, email, guardian_name, guardian_phone, preferred_start, notes, fee_total, credit_used)
  values (v, trim(p->>'name'), '0' || substr(mpesa_phone(p->>'phone'), 4), lower(nullif(trim(p->>'email'), '')),
          nullif(trim(p->>'guardian_name'), ''),
          case when nullif(p->>'guardian_phone', '') is not null then '0' || substr(mpesa_phone(p->>'guardian_phone'), 4) end,
          v_start, nullif(trim(p->>'notes'), ''), v_total, v_credit)
  returning * into v_b;
  for v_course in select * from courses where id = any(v_ids) order by name loop
    insert into school_booking_items(booking_id, course_id, booking_fee, course_total, sort)
    values (v_b.id, v_course.id, course_booking_fee(v_course.id), course_total(v_course.id), v_i);
    v_i := v_i + 1;
  end loop;
  if school_booking_due(v_b.id) <= 0 then perform school_booking_held(v_b.id); end if;
  select * into v_b from school_bookings where id = v_b.id;
  return school_booking_json(v_b);
end $$;

create or replace function portal_school_cancel(p_token text, p_id uuid) returns void
language plpgsql security definer set search_path = salon_pearl as $$
declare v uuid := portal_client(p_token);
begin
  update school_bookings set status = 'cancelled', answered_at = now(), response_note = 'Cancelled by you'
   where id = p_id and client_id = v and status in ('awaiting_fee','held');
  if not found then raise exception 'This booking was already answered'; end if;
end $$;

create or replace function portal_school(p_token text) returns jsonb
language plpgsql security definer set search_path = salon_pearl as $$
declare v uuid := portal_client(p_token);
begin
  return jsonb_build_object(
    'credit', school_credit(v),
    'bookings', coalesce((select jsonb_agg(school_booking_json(b) order by b.created_at desc)
      from school_bookings b where b.client_id = v), '[]'::jsonb),
    'applications', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'course', c.name, 'name', a.name, 'status', a.status,
        'preferred_start', a.preferred_start, 'response_note', a.response_note, 'created_at', a.created_at,
        'total', course_total(c.id)) order by a.created_at desc)
      from course_applications a join courses c on c.id = a.course_id where a.client_id = v), '[]'::jsonb),
    'enrolments', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'course', s.course_name, 'start_date', s.start_date,
        'status', s.status, 'total_fee', s.total_fee, 'discount', s.discount, 'booking_credit', s.booking_credit,
        'paid', s.paid, 'balance', s.balance, 'phone', s.phone, 'teacher', s.teacher_name) order by s.start_date desc)
      from v_student_balances s where s.client_id = v), '[]'::jsonb));
end $$;

-- courses in the price list now carry their booking fee
create or replace function portal_catalog() returns jsonb
language sql stable security definer set search_path = salon_pearl as $$
  select jsonb_build_object(
    'categories', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'client_type', c.client_type,
        'services', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'price', s.price,
            'price_type', s.price_type, 'max_price', s.max_price,
            'variants', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'price', v.price) order by v.sort)
                                  from service_variants v where v.service_id = s.id), '[]'::jsonb)) order by s.sort, s.name)
          from services s where s.category_id = c.id and s.active), '[]'::jsonb)) order by c.sort)
      from service_categories c where not c.staff_only), '[]'::jsonb),
    'stylists', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'photo', photo, 'specialty', specialty) order by name)
      from staff where active and 'stylist' = any(roles)), '[]'::jsonb),
    'courses', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'fee', fee, 'fee_type', fee_type,
        'duration_value', duration_value, 'duration_unit', duration_unit, 'booking_fee', course_booking_fee(id)) order by name)
      from courses where active), '[]'::jsonb),
    'settings', coalesce((select jsonb_object_agg(key, value) from settings where key in
      ('deposit_min','late_minutes','salon_hours','school_hours','kids_max_age','online_booking','online_lead_minutes','online_days_ahead',
       'online_duration_min','salon_phone','salon_location','business_name')), '{}'::jsonb)
  )
$$;

-- ---------- owner ----------
create or replace function school_bookings_list(p_open boolean default true) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
begin
  perform exp_owner();
  return coalesce((select jsonb_agg(school_booking_json(b, true) order by b.status = 'awaiting_fee', b.created_at)
    from school_bookings b
   where (p_open and b.status in ('awaiting_fee','held'))
      or (not p_open and b.status not in ('awaiting_fee','held') and b.answered_at > now() - interval '120 days')), '[]'::jsonb);
end $$;

-- teachers: active staff who style or teach
create or replace function school_teachers() returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
begin
  perform require_staff(array['school']);
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name) from staff
    where active and account_status = 'approved' and roles && array['stylist','tutor']), '[]'::jsonb);
end $$;

-- p = { start_date?, note?, items: [{ id, discount, teacher_id }] }
create or replace function school_booking_accept(p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare
  me staff := exp_owner(); b school_bookings; i record; x jsonb; v_disc numeric; v_teacher uuid; v_total numeric;
  v_money numeric; v_apply numeric; v_student uuid; v_start date; v_courses text := '';
begin
  select * into b from school_bookings where id = p_id for update;
  if b.id is null then raise exception 'Booking not found'; end if;
  if b.status not in ('awaiting_fee','held') then raise exception 'This booking was already answered'; end if;
  v_start := coalesce(nullif(p->>'start_date', '')::date, b.preferred_start, (now() at time zone 'Africa/Nairobi')::date);
  v_money := school_booking_paid(b.id) + b.credit_used;

  for i in select bi.*, c.name as course_name from school_booking_items bi join courses c on c.id = bi.course_id
            where bi.booking_id = b.id order by bi.sort loop
    select e into x from jsonb_array_elements(coalesce(p->'items', '[]'::jsonb)) e where e->>'id' = i.id::text limit 1;
    v_disc := round(coalesce(nullif(x->>'discount', '')::numeric, 0));
    if v_disc < 0 then raise exception 'A discount cannot be below 0'; end if;
    if v_disc > i.course_total then raise exception 'The discount on % is more than the course fee (KSh %)', i.course_name, i.course_total; end if;
    v_teacher := nullif(x->>'teacher_id', '')::uuid;
    if v_teacher is not null and not exists (select 1 from staff where id = v_teacher and active and roles && array['stylist','tutor']) then
      raise exception 'Choose a teacher from the stylists';
    end if;
    v_total := i.course_total - v_disc;
    v_apply := least(v_money, i.booking_fee, v_total);
    insert into students(name, phone, email, guardian_name, guardian_phone, course_id, start_date, total_fee, client_id,
                         teacher_id, discount, booking_credit, school_booking_id, notes)
    values (b.name, b.phone, b.email, b.guardian_name, b.guardian_phone, i.course_id, v_start, v_total, b.client_id,
            v_teacher, v_disc, v_apply, b.id, 'Booked in the app ' || school_booking_label(b.booking_no) || coalesce(': ' || b.notes, ''))
    returning id into v_student;
    update school_booking_items set student_id = v_student where id = i.id;
    v_money := v_money - v_apply;
    v_courses := v_courses || case when v_courses = '' then '' else ', ' end || i.course_name;
    if v_teacher is not null then
      perform notify_staff(v_teacher, 'New student', b.name || ' – ' || i.course_name || ', starts ' || to_char(v_start, 'DD Mon'), '/my-students');
    end if;
  end loop;
  -- money left (e.g. a big discount): put it on courses that still owe; anything after that stays as credit
  if v_money > 0 then
    for i in select st.id, st.total_fee - st.booking_credit as room from students st where st.school_booking_id = b.id order by st.created_at loop
      v_apply := least(v_money, greatest(i.room, 0));
      if v_apply > 0 then
        update students set booking_credit = booking_credit + v_apply where id = i.id;
        v_money := v_money - v_apply;
      end if;
    end loop;
  end if;

  update school_bookings set status = 'accepted', answered_at = now(), answered_by = me.id,
         response_note = nullif(trim(p->>'note'), '') where id = b.id returning * into b;
  perform notify_client(b.client_id, 'School booking accepted',
    'Welcome! ' || v_courses || ' – start ' || to_char(v_start, 'DD Mon YYYY') || '. See your fee balance in the app.', '/portal/school');
  return school_booking_json(b, true);
end $$;

create or replace function school_booking_decline(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare me staff := exp_owner(); b school_bookings;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'Give the reason (the client sees it)'; end if;
  update school_bookings set status = 'declined', response_note = trim(p_reason), answered_at = now(), answered_by = me.id
   where id = p_id and status in ('awaiting_fee','held') returning * into b;
  if b.id is null then raise exception 'This booking was already answered'; end if;
  if school_booking_paid(b.id) + b.credit_used > 0 then
    perform notify_client(b.client_id, 'School booking not accepted',
      trim(p_reason) || ' – the booking fee is non-refundable but counts when you book again.', '/portal/school');
  else
    perform notify_client(b.client_id, 'School booking not accepted', trim(p_reason), '/portal/school');
  end if;
end $$;

-- ---------- teachers ----------
create or replace function my_students() returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare me uuid := my_staff_id();
begin
  if api_caller() and me is null then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'phone', s.phone, 'course', c.name,
      'start_date', s.start_date, 'status', s.status) order by s.status <> 'active', s.start_date desc, s.name)
    from students s join courses c on c.id = s.course_id where s.teacher_id = me), '[]'::jsonb);
end $$;

-- ---------- M-Pesa prompt: + 'school_booking' (the school booking id comes in p_booking_id) ----------
create or replace function stk_create(
  p_purpose text, p_phone text, p_amount numeric,
  p_booking_id uuid default null, p_sale_id uuid default null, p_student_id uuid default null,
  p_simulated boolean default false)
returns jsonb language plpgsql security definer set search_path = salon_pearl as $$
declare
  v_phone text := mpesa_phone(p_phone);
  v_amount numeric := round(coalesce(p_amount, 0));
  v_max numeric; v_ref text; v_desc text; v_status text; v_row mpesa_stk_requests;
  v_school uuid := case when p_purpose = 'school_booking' then p_booking_id end;
  v_booking uuid := case when p_purpose = 'school_booking' then null else p_booking_id end;
begin
  if v_phone is null and coalesce(trim(p_phone), '') = '' then
    select coalesce(mpesa_phone(x.phone), mpesa_phone(x.whatsapp), mpesa_phone(x.parent_phone), mpesa_phone(x.parent_whatsapp)) into v_phone from (
      select c.phone, c.whatsapp, pc.phone as parent_phone, pc.whatsapp as parent_whatsapp
        from bookings b join clients c on c.id = b.client_id left join clients pc on pc.id = c.parent_id
       where p_purpose = 'deposit' and b.id = v_booking
      union all
      select c.phone, c.whatsapp, pc.phone, pc.whatsapp
        from sales s join clients c on c.id = s.client_id left join clients pc on pc.id = c.parent_id
       where p_purpose = 'debt' and s.id = p_sale_id
      union all
      select st.phone, null, null, null from students st where p_purpose = 'school_fee' and st.id = p_student_id
      union all
      select sb.phone, null, null, null from school_bookings sb where p_purpose = 'school_booking' and sb.id = v_school) x
    limit 1;
    if v_phone is null then raise exception 'No M-Pesa number is saved for this client – type one in'; end if;
  end if;
  if v_phone is null then raise exception 'Enter a valid Safaricom number, e.g. 0712 345 678'; end if;
  if v_amount < 1 then raise exception 'Enter the amount to pay'; end if;
  if v_amount > 250000 then raise exception 'M-Pesa allows at most KSh 250,000 per payment'; end if;

  if p_purpose = 'deposit' then
    select status into v_status from bookings where id = v_booking;
    if not found then raise exception 'Booking not found'; end if;
    if v_status not in ('requested','pending','booked','waiting','in_progress') then
      raise exception 'This booking is %, it can no longer take payments', replace(v_status, '_', ' ');
    end if;
    v_max := booking_unpaid(v_booking);
    v_ref := 'BOOKING'; v_desc := 'Booking deposit';
  elsif p_purpose = 'debt' then
    select balance into v_max from sales where id = p_sale_id and status <> 'void';
    if not found then raise exception 'Sale not found'; end if;
    v_ref := 'BALANCE'; v_desc := 'Salon balance';
  elsif p_purpose = 'school_fee' then
    select balance into v_max from v_student_balances where id = p_student_id;
    if not found then raise exception 'Student not found'; end if;
    v_ref := 'SCHOOLFEE'; v_desc := 'School fees';
  elsif p_purpose = 'school_booking' then
    select status into v_status from school_bookings where id = v_school;
    if not found then raise exception 'School booking not found'; end if;
    if v_status <> 'awaiting_fee' then raise exception 'This booking needs no more payment'; end if;
    v_max := school_booking_due(v_school);
    v_ref := 'SCHOOLBOOK'; v_desc := 'School booking fee';
  else
    raise exception 'Unknown payment purpose %', p_purpose;
  end if;
  if v_max is not null and v_max > 0 and v_amount > ceil(v_max) then
    raise exception 'Amount (KSh %) is more than what is owed (KSh %)', v_amount, ceil(v_max);
  end if;
  if v_max is not null and v_max <= 0 then raise exception 'Nothing is owed'; end if;

  update mpesa_stk_requests set status = 'timeout', result_desc = 'Replaced by a new request', completed_at = now()
   where status = 'pending'
     and coalesce(booking_id::text, sale_id::text, student_id::text, school_booking_id::text)
       = coalesce(v_booking::text, p_sale_id::text, p_student_id::text, v_school::text);

  insert into mpesa_stk_requests(purpose, booking_id, sale_id, student_id, school_booking_id, phone, amount, account_ref, description, simulated)
  values (p_purpose, v_booking, p_sale_id, p_student_id, v_school, v_phone, v_amount, v_ref, v_desc, p_simulated)
  returning * into v_row;
  return to_jsonb(v_row);
end $$;
revoke execute on function stk_create(text, text, numeric, uuid, uuid, uuid, boolean) from public, anon, authenticated;

create or replace function stk_complete(
  p_checkout_request_id text, p_result_code int, p_result_desc text,
  p_receipt text default null, p_amount numeric default null, p_phone text default null)
returns jsonb language plpgsql security definer set search_path = salon_pearl as $$
declare
  r mpesa_stk_requests; v_method text; v_pay uuid; v_amount numeric;
begin
  select * into r from mpesa_stk_requests where checkout_request_id = p_checkout_request_id for update;
  if not found then raise exception 'Unknown CheckoutRequestID %', p_checkout_request_id; end if;
  if r.status <> 'pending' then return to_jsonb(r); end if;

  if p_result_code <> 0 then
    update mpesa_stk_requests set
      status = case p_result_code when 1032 then 'cancelled' when 1037 then 'timeout' else 'failed' end,
      result_code = p_result_code, result_desc = p_result_desc, completed_at = now()
     where id = r.id returning * into r;
    return to_jsonb(r);
  end if;

  v_method := coalesce((select value #>> '{}' from settings where key = 'mpesa_stk_method'), 'mpesa_paybill');
  v_amount := coalesce(p_amount, r.amount);
  update mpesa_stk_requests set status = 'success', result_code = 0, result_desc = p_result_desc,
         mpesa_receipt = upper(p_receipt), amount = v_amount, completed_at = now()
   where id = r.id;

  begin
    if r.purpose = 'deposit' then
      perform add_deposit(r.booking_id, v_method, v_amount, right(upper(p_receipt), 3), now());
      select id into v_pay from payments where booking_id = r.booking_id and kind = 'deposit' order by paid_at desc limit 1;
    elsif r.purpose = 'debt' then
      perform pay_debt(r.sale_id, v_method, v_amount, right(upper(p_receipt), 3), now());
      select id into v_pay from payments where sale_id = r.sale_id and kind = 'debt' order by paid_at desc limit 1;
    elsif r.purpose = 'school_booking' then
      v_pay := school_booking_pay(r.school_booking_id, v_method, v_amount, right(upper(p_receipt), 3));
    else
      insert into payments(kind, student_id, method, amount, mpesa_ref, mpesa_at)
      values ('school_fee', r.student_id, v_method, v_amount, right(upper(p_receipt), 3), now())
      returning id into v_pay;
    end if;
    update payments set mpesa_receipt = upper(p_receipt), stk_request_id = r.id, note = coalesce(note, 'M-Pesa prompt')
     where id = v_pay;
    update mpesa_stk_requests set payment_id = v_pay where id = r.id;
  exception when others then
    update mpesa_stk_requests set needs_attention = sqlerrm where id = r.id;
  end;

  select * into r from mpesa_stk_requests where id = r.id;
  return to_jsonb(r);
end $$;
revoke execute on function stk_complete(text, int, text, text, numeric, text) from public, anon, authenticated;

-- ---------- every school fee payment: the student sees the new balance ----------
create or replace function payments_notify() returns trigger
language plpgsql security definer set search_path = salon_pearl as $$
declare st record;
begin
  if new.kind in ('deposit', 'debt') and new.client_id is not null then
    perform notify_client(new.client_id, 'Payment received',
      'KSh ' || to_char(new.amount, 'FM999,999,990') || case when new.kind = 'deposit' then ' deposit – your slot is held.' else ' – thank you!' end);
  elsif new.kind = 'school_fee' and new.student_id is not null then
    select s.client_id, s.course_name, s.balance into st from v_student_balances s where s.id = new.student_id;
    if st.client_id is not null then
      perform notify_client(st.client_id, 'School fee received',
        'KSh ' || to_char(new.amount, 'FM999,999,990') || ' for ' || st.course_name || '. Balance now KSh '
        || to_char(greatest(st.balance, 0), 'FM999,999,990') || '.', '/portal/school');
    end if;
  end if;
  return new;
end $$;

grant execute on function portal_school_book(text, jsonb), portal_school_cancel(text, uuid), school_bookings_list(boolean),
  school_teachers(), school_booking_accept(uuid, jsonb), school_booking_decline(uuid, text), my_students() to anon, authenticated;


-- ##### 030_school_attendance.sql
-- =====================================================================
-- School progress + attendance.
--   • Each student's course has a phase worked out from the start date and the course length:
--     upcoming ("Expected to start …") → in_progress ("Expected to finish …") → finished.
--   • On a school day (Monday–Saturday) the student presses "I'm present today" in the client app,
--     any time before 19:00 Kenya time. The teacher and the owner get an alert.
--   • At 19:00 every active student who did not press it is marked absent; teacher + owner alerted.
--   • The teacher or the owner can correct a day (present / absent / excused) with a reason.
--   • Attendance counts from the start date, but never before the student was added
--     (and for students who already existed, from the day this migration runs).
-- Additive only: new table/columns/functions; portal_school, my_students and
-- v_student_balances are replaced with supersets.
-- =====================================================================

alter table students add column if not exists attendance_from date;
-- students who exist today: no absences for the days before attendance existed
-- (from today, or from tomorrow when this runs after 19:00)
update students set attendance_from = (now() at time zone 'Africa/Nairobi')::date
       + case when (now() at time zone 'Africa/Nairobi')::time >= time '19:00' then 1 else 0 end
 where attendance_from is null;

create table if not exists school_attendance (
  student_id uuid not null references students(id) on delete cascade,
  day        date not null,
  status     text not null check (status in ('present','absent','excused')),
  marked_at  timestamptz not null default now(),
  marked_by  uuid references staff(id) on delete set null,   -- null = the student pressed Present / the 19:00 job
  reason     text,
  primary key (student_id, day)
);
alter table school_attendance enable row level security;   -- read and written only through the functions below

-- A clock the tests can move (no row on the live database = the real time).
create table if not exists school_clock (id int primary key default 1 check (id = 1), shift interval not null default '0');
alter table school_clock enable row level security;

create or replace function school_now() returns timestamp
language sql stable security definer set search_path = salon_pearl as $$
  select (now() + coalesce((select shift from school_clock where id = 1), interval '0')) at time zone 'Africa/Nairobi'
$$;
create or replace function school_today() returns date language sql stable as $$ select school_now()::date $$;
-- Monday–Saturday
create or replace function school_day_ok(d date) returns boolean language sql immutable as $$ select extract(isodow from d) <> 7 $$;
-- last day whose attendance is closed: today after 19:00, otherwise yesterday
create or replace function school_closed_day() returns date language sql stable as $$
  select case when school_now()::time >= time '19:00' then school_now()::date else school_now()::date - 1 end
$$;

-- last day of the course: start + course length - 1 day
create or replace function school_finish_date(p_start date, p_course uuid) returns date
language sql stable security definer set search_path = salon_pearl as $$
  select case when c.duration_unit = 'months' then (p_start + (c.duration_value || ' months')::interval)::date - 1
              else p_start + c.duration_value * 7 - 1 end
    from courses c where c.id = p_course
$$;

create or replace function school_phase(s students) returns text
language sql stable security definer set search_path = salon_pearl as $$
  select case when s.status <> 'active' then s.status
              when school_today() < s.start_date then 'upcoming'
              when school_today() > school_finish_date(s.start_date, s.course_id) then 'finished'
              else 'in_progress' end
$$;

-- first day attendance counts for this student
create or replace function school_att_from(s students) returns date
language sql stable as $$
  select greatest(s.start_date, (s.created_at at time zone 'Africa/Nairobi')::date, coalesce(s.attendance_from, s.start_date))
$$;

-- every school day from the first counted day to today (or the course end), newest first
create or replace function school_att_days(p_student uuid) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl as $$
declare s students; v_from date; v_to date; v_closed date := school_closed_day();
begin
  select * into s from students where id = p_student;
  if s.id is null then return '[]'::jsonb; end if;
  v_from := school_att_from(s);
  v_to := least(school_today(), school_finish_date(s.start_date, s.course_id));
  if v_to < v_from then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'day', d.day,
      'status', coalesce(a.status, case when d.day <= v_closed then 'absent' else 'open' end),
      'reason', a.reason,
      'by', (select name from staff t where t.id = a.marked_by),
      'at', a.marked_at) order by d.day desc)
    from (select g::date as day from generate_series(v_from::timestamp, v_to::timestamp, interval '1 day') g) d
    left join school_attendance a on a.student_id = s.id and a.day = d.day
   where school_day_ok(d.day) or a.status is not null), '[]'::jsonb);
end $$;

-- counts + whether the student may press Present right now
create or replace function school_att_summary(p_student uuid) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl as $$
declare s students; v_days jsonb; v_present int; v_absent int; v_excused int; v_today text; v_phase text;
begin
  select * into s from students where id = p_student;
  if s.id is null then return null; end if;
  v_days := school_att_days(p_student);
  select count(*) filter (where e->>'status' = 'present'), count(*) filter (where e->>'status' = 'absent'),
         count(*) filter (where e->>'status' = 'excused')
    into v_present, v_absent, v_excused from jsonb_array_elements(v_days) e;
  v_today := (select status from school_attendance where student_id = s.id and day = school_today());
  v_phase := school_phase(s);
  return jsonb_build_object(
    'present', v_present, 'absent', v_absent, 'excused', v_excused,
    'rate', case when v_present + v_absent > 0 then round(100.0 * v_present / (v_present + v_absent)) end,
    'today', v_today,
    'school_day', school_day_ok(school_today()),
    'closed', school_now()::time >= time '19:00',
    'can_mark', v_phase = 'in_progress' and v_today is null and school_day_ok(school_today())
                and school_now()::time < time '19:00' and school_today() >= school_att_from(s));
end $$;

-- the student's teacher + every owner
create or replace function school_att_notify(s students, p_title text, p_body text) returns void
language sql security definer set search_path = salon_pearl as $$
  select notify_staff(t.id, p_title, p_body, case when t.id = s.teacher_id then '/my-students' else '/school' end)
    from staff t
   where t.active and t.account_status = 'approved' and (t.id = s.teacher_id or 'owner' = any(t.roles))
$$;

-- ---------- students list (owner / school screens) ----------
drop view if exists v_student_balances;
create view v_student_balances with (security_invoker = true) as
select st.*, co.name as course_name,
       st.booking_credit + coalesce((select sum(amount) from payments p where p.student_id = st.id and p.kind = 'school_fee'),0) as paid,
       st.total_fee - st.booking_credit - coalesce((select sum(amount) from payments p where p.student_id = st.id and p.kind = 'school_fee'),0) as balance,
       (select name from staff t where t.id = st.teacher_id) as teacher_name,
       school_finish_date(st.start_date, st.course_id) as finish_date,
       school_phase(st) as phase,
       school_att_summary(st.id) as attendance
from students st join courses co on co.id = st.course_id;
grant select on v_student_balances to anon, authenticated;

-- ---------- client app ----------
create or replace function portal_school(p_token text) returns jsonb
language plpgsql security definer set search_path = salon_pearl as $$
declare v uuid := portal_client(p_token);
begin
  return jsonb_build_object(
    'credit', school_credit(v),
    'today', school_today(),
    'bookings', coalesce((select jsonb_agg(school_booking_json(b) order by b.created_at desc)
      from school_bookings b where b.client_id = v), '[]'::jsonb),
    'applications', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'course', c.name, 'name', a.name, 'status', a.status,
        'preferred_start', a.preferred_start, 'response_note', a.response_note, 'created_at', a.created_at,
        'total', course_total(c.id)) order by a.created_at desc)
      from course_applications a join courses c on c.id = a.course_id where a.client_id = v), '[]'::jsonb),
    'enrolments', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'course', s.course_name, 'start_date', s.start_date,
        'status', s.status, 'total_fee', s.total_fee, 'discount', s.discount, 'booking_credit', s.booking_credit,
        'paid', s.paid, 'balance', s.balance, 'phone', s.phone, 'teacher', s.teacher_name,
        'finish_date', s.finish_date, 'phase', s.phase, 'attendance', s.attendance) order by s.start_date desc)
      from v_student_balances s where s.client_id = v), '[]'::jsonb));
end $$;

-- "I'm present today"
create or replace function portal_school_present(p_token text, p_student uuid) returns jsonb
language plpgsql security definer set search_path = salon_pearl as $$
declare v uuid := portal_client(p_token); s students; c text;
begin
  select * into s from students where id = p_student and client_id = v for update;
  if s.id is null then raise exception 'Student not found'; end if;
  if school_phase(s) = 'upcoming' then
    raise exception 'Your course starts on %', to_char(s.start_date, 'FMDD Mon YYYY'); end if;
  if school_phase(s) <> 'in_progress' then raise exception 'This course is not running'; end if;
  if not school_day_ok(school_today()) then raise exception 'No school on Sunday'; end if;
  if school_now()::time >= time '19:00' then raise exception 'Present closes at 7 pm – come back tomorrow'; end if;
  if school_today() < school_att_from(s) then raise exception 'Attendance starts tomorrow'; end if;
  if exists (select 1 from school_attendance where student_id = s.id and day = school_today()) then
    return school_att_summary(s.id); end if;
  insert into school_attendance(student_id, day, status) values (s.id, school_today(), 'present');
  select name into c from courses where id = s.course_id;
  perform school_att_notify(s, 'Present: ' || s.name, s.name || ' is present today – ' || c || ' (' || to_char(school_now(), 'HH24:MI') || ').');
  return school_att_summary(s.id);
end $$;

create or replace function portal_school_attendance(p_token text, p_student uuid) returns jsonb
language plpgsql security definer set search_path = salon_pearl as $$
declare v uuid := portal_client(p_token);
begin
  if not exists (select 1 from students where id = p_student and client_id = v) then raise exception 'Student not found'; end if;
  return jsonb_build_object('summary', school_att_summary(p_student), 'days', school_att_days(p_student));
end $$;

-- ---------- staff: owner / school area, or the student's teacher ----------
create or replace function school_att_access(p_student uuid) returns students
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare s students;
begin
  select * into s from students where id = p_student;
  if s.id is null then raise exception 'Student not found'; end if;
  if api_caller() then
    if not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
    if not (staff_can(array['school']) or s.teacher_id = my_staff_id()) then raise exception 'Your role cannot do this'; end if;
  end if;
  return s;
end $$;

create or replace function school_attendance(p_student uuid) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
begin
  perform school_att_access(p_student);
  return jsonb_build_object('summary', school_att_summary(p_student), 'days', school_att_days(p_student));
end $$;

-- correct one day: present / absent / excused, with a reason
create or replace function school_attendance_set(p_student uuid, p_day date, p_status text, p_reason text) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare s students := school_att_access(p_student);
begin
  if p_status not in ('present','absent','excused') then raise exception 'Choose present, absent or excused'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Please give a reason'; end if;
  if p_day is null or p_day > school_today() then raise exception 'You can only change today or an earlier day'; end if;
  if p_day < school_att_from(s) or p_day > school_finish_date(s.start_date, s.course_id) then
    raise exception 'That day is outside the course'; end if;
  insert into school_attendance(student_id, day, status, marked_by, reason, marked_at)
  values (s.id, p_day, p_status, my_staff_id(), trim(p_reason), now())
  on conflict (student_id, day) do update
    set status = excluded.status, marked_by = excluded.marked_by, reason = excluded.reason, marked_at = now();
  return jsonb_build_object('summary', school_att_summary(s.id), 'days', school_att_days(s.id));
end $$;

-- teachers: + course end, phase and attendance
create or replace function my_students() returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare me uuid := my_staff_id();
begin
  if api_caller() and me is null then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'phone', s.phone, 'course', c.name,
      'start_date', s.start_date, 'status', s.status, 'finish_date', school_finish_date(s.start_date, s.course_id),
      'phase', school_phase(s), 'attendance', school_att_summary(s.id))
      order by s.status <> 'active', s.start_date desc, s.name)
    from students s join courses c on c.id = s.course_id where s.teacher_id = me), '[]'::jsonb);
end $$;

-- ---------- 19:00 job: everyone who did not press Present today is absent ----------
create or replace function school_absent_job() returns int
language plpgsql security definer set search_path = salon_pearl as $$
declare s students; n int := 0; c text;
begin
  if not school_day_ok(school_today()) or school_now()::time < time '19:00' then return 0; end if;
  for s in select * from students st
            where st.status = 'active' and school_phase(st) = 'in_progress' and school_today() >= school_att_from(st)
              and not exists (select 1 from school_attendance a where a.student_id = st.id and a.day = school_today()) loop
    insert into school_attendance(student_id, day, status) values (s.id, school_today(), 'absent') on conflict do nothing;
    select name into c from courses where id = s.course_id;
    perform school_att_notify(s, 'Absent: ' || s.name, s.name || ' did not mark present today – ' || c || '.');
    n := n + 1;
  end loop;
  return n;
end $$;

revoke execute on function school_absent_job() from public, anon, authenticated;
revoke execute on function school_att_notify(students, text, text) from public, anon, authenticated;
grant execute on function portal_school_present(text, uuid), portal_school_attendance(text, uuid),
  school_attendance(uuid), school_attendance_set(uuid, date, text, text), my_students() to anon, authenticated;

-- live database: run the job at 19:00 Kenya (16:00 UTC), Monday–Saturday
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'school-absent-salon_pearl';
    perform cron.schedule('school-absent-salon_pearl', '1 16 * * 1-6', 'select salon_pearl.school_absent_job();');
  end if;
end $$;


-- ##### 031_attendance_module.sql
-- =====================================================================
-- School → Attendance tab.
--   • A student who leaves (dropped out / completed) gets an end date; dropped out needs a reason.
--     No Present button and no absent days from the end date on.
--   • school_attendance_day(day): everyone whose course runs that day – present / absent / excused / not yet.
--   • school_attendance_summary(from, to): per student present / absent / excused / rate and the current
--     run of absences in a row (red at below 75% or 3 in a row – worked out in the app).
-- Additive only: new columns + functions; school_att_days and v_student_balances replaced with supersets.
-- =====================================================================

alter table students add column if not exists ended_at date;      -- first day no longer at school
alter table students add column if not exists end_reason text;

-- students who already left before attendance existed: nothing counted
update students set ended_at = coalesce(attendance_from, start_date) where status <> 'active' and ended_at is null;

create or replace function students_end_guard() returns trigger
language plpgsql security definer set search_path = salon_pearl as $$
begin
  if new.status = 'active' then
    new.ended_at := null; new.end_reason := null;
  else
    if tg_op = 'INSERT' or old.status = 'active' or new.ended_at is null then
      new.ended_at := coalesce(new.ended_at, school_today());
    end if;
    if new.status = 'dropped' and (tg_op = 'INSERT' or old.status <> 'dropped') and coalesce(trim(new.end_reason), '') = '' then
      raise exception 'Please give the reason they dropped out';
    end if;
    if new.ended_at < new.start_date then raise exception 'The date they left is before the start date'; end if;
  end if;
  return new;
end $$;
drop trigger if exists students_end_guard on students;
create trigger students_end_guard before insert or update of status, ended_at, end_reason, start_date on students
  for each row execute function students_end_guard();

-- last counted day: today, the course end, or the day before they left
create or replace function school_att_to(s students) returns date
language sql stable security definer set search_path = salon_pearl as $$
  select least(school_today(), school_finish_date(s.start_date, s.course_id), coalesce(s.ended_at - 1, date '9999-12-31'))
$$;

create or replace function school_att_days(p_student uuid) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl as $$
declare s students; v_from date; v_to date; v_closed date := school_closed_day();
begin
  select * into s from students where id = p_student;
  if s.id is null then return '[]'::jsonb; end if;
  v_from := school_att_from(s);
  v_to := school_att_to(s);
  if v_to < v_from then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'day', d.day,
      'status', coalesce(a.status, case when d.day <= v_closed then 'absent' else 'open' end),
      'reason', a.reason,
      'by', (select name from staff t where t.id = a.marked_by),
      'at', a.marked_at) order by d.day desc)
    from (select g::date as day from generate_series(v_from::timestamp, v_to::timestamp, interval '1 day') g) d
    left join school_attendance a on a.student_id = s.id and a.day = d.day
   where school_day_ok(d.day) or a.status is not null), '[]'::jsonb);
end $$;

-- corrections: not after they left
create or replace function school_attendance_set(p_student uuid, p_day date, p_status text, p_reason text) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare s students := school_att_access(p_student);
begin
  if p_status not in ('present','absent','excused') then raise exception 'Choose present, absent or excused'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Please give a reason'; end if;
  if p_day is null or p_day > school_today() then raise exception 'You can only change today or an earlier day'; end if;
  if p_day < school_att_from(s) or p_day > school_finish_date(s.start_date, s.course_id)
     or (s.ended_at is not null and p_day >= s.ended_at) then
    raise exception 'That day is outside the course'; end if;
  insert into school_attendance(student_id, day, status, marked_by, reason, marked_at)
  values (s.id, p_day, p_status, my_staff_id(), trim(p_reason), now())
  on conflict (student_id, day) do update
    set status = excluded.status, marked_by = excluded.marked_by, reason = excluded.reason, marked_at = now();
  return jsonb_build_object('summary', school_att_summary(s.id), 'days', school_att_days(s.id));
end $$;

-- the view picks up the new columns (st.* is fixed when a view is made)
drop view if exists v_student_balances;
create view v_student_balances with (security_invoker = true) as
select st.*, co.name as course_name,
       st.booking_credit + coalesce((select sum(amount) from payments p where p.student_id = st.id and p.kind = 'school_fee'),0) as paid,
       st.total_fee - st.booking_credit - coalesce((select sum(amount) from payments p where p.student_id = st.id and p.kind = 'school_fee'),0) as balance,
       (select name from staff t where t.id = st.teacher_id) as teacher_name,
       school_finish_date(st.start_date, st.course_id) as finish_date,
       school_phase(st) as phase,
       school_att_summary(st.id) as attendance
from students st join courses co on co.id = st.course_id;
grant select on v_student_balances to anon, authenticated;

-- ---------- one day: everyone whose course runs that day ----------
create or replace function school_attendance_day(p_day date) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare v_day date := coalesce(p_day, school_today()); v_closed date := school_closed_day(); v_rows jsonb;
begin
  perform require_staff(array['school']);
  if v_day > school_today() then raise exception 'Choose today or an earlier day'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'name', s.name, 'phone', s.phone, 'course', c.name,
      'teacher', (select name from staff t where t.id = s.teacher_id), 'teacher_id', s.teacher_id,
      'status', coalesce(a.status, case when v_day <= v_closed then 'absent' else 'open' end),
      'at', a.marked_at, 'reason', a.reason, 'by', (select name from staff t where t.id = a.marked_by))
      order by c.name, s.name), '[]'::jsonb)
    into v_rows
    from students s join courses c on c.id = s.course_id
    left join school_attendance a on a.student_id = s.id and a.day = v_day
   where v_day >= school_att_from(s)
     and v_day <= school_finish_date(s.start_date, s.course_id)
     and (s.ended_at is null or v_day < s.ended_at)
     and (school_day_ok(v_day) or a.status is not null);
  return jsonb_build_object('day', v_day, 'school_day', school_day_ok(v_day), 'today', school_today(),
    'closed', v_day <= v_closed, 'students', v_rows);
end $$;

-- ---------- a period: one row per student who had school days in it ----------
create or replace function school_attendance_summary(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare v_from date := coalesce(p_from, date '2000-01-01'); v_to date := least(coalesce(p_to, school_today()), school_today());
begin
  perform require_staff(array['school']);
  return coalesce((select jsonb_agg(r order by r->>'course', r->>'name') from (
    select jsonb_build_object(
        'id', s.id, 'name', s.name, 'course', c.name, 'course_id', s.course_id,
        'teacher', (select name from staff t where t.id = s.teacher_id), 'teacher_id', s.teacher_id,
        'status', s.status, 'phase', school_phase(s), 'start_date', s.start_date,
        'finish_date', school_finish_date(s.start_date, s.course_id), 'ended_at', s.ended_at, 'end_reason', s.end_reason,
        'present', count(*) filter (where e->>'status' = 'present'),
        'absent', count(*) filter (where e->>'status' = 'absent'),
        'excused', count(*) filter (where e->>'status' = 'excused'),
        'rate', case when count(*) filter (where e->>'status' in ('present','absent')) > 0
                     then round(100.0 * count(*) filter (where e->>'status' = 'present')
                                / count(*) filter (where e->>'status' in ('present','absent'))) end,
        -- absences in a row up to the latest closed day (whole course, not only the period)
        'absent_run', (select count(*) from (
            select x->>'status' st, row_number() over (order by x->>'day' desc) rn
              from jsonb_array_elements(school_att_days(s.id)) x where x->>'status' <> 'open') q
           where q.rn < coalesce((select min(rn) from (
               select x->>'status' st, row_number() over (order by x->>'day' desc) rn
                 from jsonb_array_elements(school_att_days(s.id)) x where x->>'status' <> 'open') q2
              where q2.st <> 'absent'), 1000000))) as r
      from students s join courses c on c.id = s.course_id
      cross join lateral jsonb_array_elements(school_att_days(s.id)) e
     where (e->>'day')::date between v_from and v_to
     group by s.id, c.name) t), '[]'::jsonb);
end $$;

grant execute on function school_attendance_day(date), school_attendance_summary(date, date) to anon, authenticated;


-- ##### 032_one_account_per_person.sql
-- =====================================================================
-- One set of details = one account, for everyone (like Facebook / Instagram)
--
--  1. An email or phone number can belong to ONE person only – across clients,
--     staff and the owner together. Enforced in the database (triggers), so the
--     app, a script or a hand edit cannot skip it. Existing records are left as
--     they are; the rule applies when details are added or changed.
--  2. Someone trying to open a second account is told "there is already an
--     account with these details (first name)", and the owner gets an alert.
--  3. New staff accounts must confirm their email with a code (same free email
--     code as "Forgot password"). Clients already confirm by code / Google.
--     A client changes an email only with a code sent to the new one.
--  4. "Where you're signed in": every sign-in is labelled with the device; a
--     sign-in from a new device alerts the person; they can sign any device out.
--  5. The owner can list existing records that share details.
-- Safe to run again.
-- =====================================================================

-- ---------- 1. who already uses these details? ----------
-- → null, or {kind: 'client'|'staff', name, field: 'email'|'phone'}
create or replace function account_conflict(p_email text, p_phone text, p_client uuid default null, p_staff uuid default null)
returns jsonb language plpgsql stable security definer set search_path = salon_pearl as $$
declare v_email text := lower(nullif(trim(coalesce(p_email, '')), '')); v_phone text := mpesa_phone(p_phone); r record;
begin
  if v_email is null and v_phone is null then return null; end if;
  select 'staff' as kind, name, case when lower(email) = v_email then 'email' else 'phone' end as field into r
    from staff
   where id is distinct from p_staff
     and ((v_email is not null and lower(email) = v_email) or (v_phone is not null and mpesa_phone(phone) = v_phone))
   order by (lower(email) = v_email) desc nulls last limit 1;
  if found then return to_jsonb(r); end if;
  select 'client' as kind, name, case when lower(email) = v_email then 'email' else 'phone' end as field into r
    from clients
   where id is distinct from p_client
     and ((v_email is not null and lower(email) = v_email) or (v_phone is not null and mpesa_phone(phone) = v_phone))
   order by (lower(email) = v_email) desc nulls last limit 1;
  if found then return to_jsonb(r); end if;
  return null;
end $$;
revoke execute on function account_conflict(text, text, uuid, uuid) from public, anon, authenticated;

create or replace function account_conflict_msg(c jsonb) returns text language sql immutable as $$
  select 'There is already ' || case when c->>'kind' = 'staff' then 'a staff account' else 'a client account' end
         || ' with this ' || (c->>'field') || ' (' || split_part(coalesce(c->>'name', ''), ' ', 1) || '). Sign in instead, or use different details.'
$$;
revoke execute on function account_conflict_msg(jsonb) from public, anon, authenticated;

-- ---------- 2. the database refuses a second account ----------
create or replace function clients_unique_details() returns trigger language plpgsql security definer set search_path = salon_pearl as $$
declare c jsonb;
begin
  if tg_op = 'INSERT' or new.email is distinct from old.email or new.phone is distinct from old.phone then
    c := account_conflict(new.email, new.phone, new.id, null);
    if c is not null then raise exception '%', account_conflict_msg(c); end if;
  end if;
  return new;
end $$;
drop trigger if exists clients_unique_details on clients;
create trigger clients_unique_details before insert or update of email, phone on clients
  for each row execute function clients_unique_details();

create or replace function staff_unique_details() returns trigger language plpgsql security definer set search_path = salon_pearl as $$
declare c jsonb;
begin
  if tg_op = 'INSERT' or new.email is distinct from old.email or new.phone is distinct from old.phone then
    c := account_conflict(new.email, new.phone, null, new.id);
    if c is not null then raise exception '%', account_conflict_msg(c); end if;
  end if;
  return new;
end $$;
drop trigger if exists staff_unique_details on staff;
create trigger staff_unique_details before insert or update of email, phone on staff
  for each row execute function staff_unique_details();

-- ---------- 3. the owner is told ----------
-- (a refused sign-up is returned as {blocked: text}, not raised, so the alert is kept)
create or replace function account_guard(p_email text, p_phone text, p_client uuid, p_staff uuid, p_who text, p_what text)
returns text language plpgsql security definer set search_path = salon_pearl as $$
declare c jsonb := account_conflict(p_email, p_phone, p_client, p_staff); v_body text;
begin
  if c is null then return null; end if;
  v_body := coalesce(nullif(trim(p_who), ''), 'Someone') || ' tried to ' || p_what || ' with the ' || (c->>'field')
            || ' of an existing ' || (c->>'kind') || ' account (' || coalesce(c->>'name', '') || '). It was refused.';
  insert into notifications(staff_id, title, body, url)
  select s.id, 'Second account refused', v_body, '/more'
    from staff s
   where s.active and s.account_status = 'approved' and 'owner' = any(s.roles)
     and not exists (select 1 from notifications n where n.staff_id = s.id and n.title = 'Second account refused'
                        and n.body = v_body and n.created_at > now() - interval '1 day');
  return account_conflict_msg(c);
end $$;
revoke execute on function account_guard(text, text, uuid, uuid, text, text) from public, anon, authenticated;

-- ---------- 4. client sign-in: a staff member's email cannot open a client account ----------
create or replace function portal_session_for_email(p_email text, p_name text) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare v_email text := lower(trim(coalesce(p_email, ''))); v_client clients; v_token text; v_new boolean := false; v_msg text;
begin
  perform service_gate(null);
  if v_email !~* '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then raise exception 'Sign-in has no email address'; end if;
  select * into v_client from clients where lower(email) = v_email order by created_at limit 1;
  if v_client.id is null then
    v_msg := account_guard(v_email, null, null, null, coalesce(nullif(trim(p_name), ''), v_email), 'open a client account');
    if v_msg is not null then return jsonb_build_object('blocked', v_msg); end if;
    insert into clients(name, email, source)
    values (coalesce(nullif(trim(p_name), ''), 'New client'), v_email, 'Online')
    returning * into v_client;
    v_new := true;
  end if;
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into portal_sessions(token_hash, client_id, expires_at) values (portal_hash(v_token), v_client.id, now() + interval '90 days');
  return jsonb_build_object('token', v_token, 'client_id', v_client.id,
    'is_new', v_new or v_client.name = 'New client' or v_client.phone is null);
end $$;
revoke execute on function portal_session_for_email(text, text) from public, anon, authenticated;

-- client profile: name, phone, area, birthday. The email changes only with a code (below).
create or replace function portal_update_profile(p_token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = salon_pearl as $$
declare v uuid := portal_client(p_token); v_phone text := nullif(p->>'phone', ''); v_msg text; cur clients;
begin
  select * into cur from clients where id = v;
  if coalesce(trim(p->>'name'), '') = '' then raise exception 'Enter your name'; end if;
  if v_phone is not null and mpesa_phone(v_phone) is null then raise exception 'Enter a valid phone number'; end if;
  if v_phone is not null and mpesa_phone(v_phone) is distinct from mpesa_phone(cur.phone) then
    v_msg := account_guard(null, v_phone, v, null, cur.name, 'use a phone number');
    if v_msg is not null then return jsonb_build_object('blocked', v_msg); end if;
  end if;
  update clients set
    name = trim(p->>'name'),
    phone = coalesce(case when v_phone is not null then '0' || substr(mpesa_phone(v_phone), 4) end, phone),
    area = coalesce(nullif(trim(p->>'area'), ''), area),
    birth_date = coalesce(nullif(p->>'birth_date', '')::date, birth_date)
  where id = v;
  return portal_me(p_token);
end $$;

-- client changes (or adds) an email: the new email is confirmed with a code first
create or replace function portal_set_email(p_token text, p_email text) returns jsonb
language plpgsql security definer set search_path = salon_pearl as $$
declare v uuid := portal_client(p_token); v_email text := lower(trim(coalesce(p_email, ''))); cur clients; v_msg text;
begin
  if v_email !~* '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then raise exception 'Enter a valid email address'; end if;
  select * into cur from clients where id = v;
  if lower(coalesce(cur.email, '')) <> v_email then
    v_msg := account_guard(v_email, null, v, null, cur.name, 'use an email');
    if v_msg is not null then return jsonb_build_object('blocked', v_msg); end if;
    update clients set email = v_email where id = v;
  end if;
  return portal_me(p_token);
end $$;
revoke execute on function portal_set_email(text, text) from public, anon, authenticated;

-- real: the new email comes from the verified code (Supabase Auth), never from the caller
create or replace function portal_change_email(p_token text) returns jsonb
language plpgsql security definer set search_path = salon_pearl as $$
declare c jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
begin
  if c is null or c->>'role' <> 'authenticated' or coalesce(c->>'email', '') = '' then raise exception 'Enter the code from your email first'; end if;
  return portal_set_email(p_token, c->>'email');
end $$;

-- test mode only (test_codes on): the code is checked here
create or replace function portal_change_email_test(p_token text, p_email text, p_code text) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare v_addr text := portal_address('email', p_email); c portal_codes;
begin
  if not test_codes_on() then raise exception 'Test codes are off. Update the app.'; end if;
  perform portal_client(p_token);
  select * into c from portal_codes where address = v_addr and used_at is null and expires_at > now()
   order by created_at desc limit 1 for update;
  if not found then raise exception 'The code has expired. Ask for a new one.'; end if;
  if c.attempts >= 5 then raise exception 'Too many wrong tries. Ask for a new code.'; end if;
  if c.code_hash <> portal_hash(c.id::text || regexp_replace(coalesce(p_code, ''), '\D', '', 'g')) then
    update portal_codes set attempts = attempts + 1 where id = c.id;
    raise exception 'Wrong code. Check the message and try again.';
  end if;
  update portal_codes set used_at = now() where id = c.id;
  return portal_set_email(p_token, v_addr);
end $$;

-- ---------- 5. staff sign-up: confirm the email with a code ----------
-- p = { name, phone, password, role, specialty?, photo? } – the email is the confirmed one
create or replace function staff_signup_for(p jsonb, p_email text) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_role text := coalesce(p->>'role', 'stylist');
  v_phone text := nullif(trim(coalesce(p->>'phone', '')), '');
  s staff; v_msg text;
begin
  if coalesce(trim(p->>'name'), '') = '' then raise exception 'Enter your full name'; end if;
  if v_email !~* '^[^@\s]+@[^@\s]+\.[a-z]{2,}$' then raise exception 'Enter a valid email address'; end if;
  if v_phone is not null and mpesa_phone(v_phone) is null then raise exception 'Enter a valid phone number, e.g. 0712 345 678'; end if;
  perform staff_check_password(p->>'password');
  if v_role = 'owner' or not exists (select 1 from staff_roles where key = v_role) then raise exception 'Choose the job you do'; end if;
  if length(coalesce(p->>'photo', '')) > 450000 then raise exception 'The photo is too large'; end if;
  if exists (select 1 from staff where lower(email) = v_email) then
    raise exception 'An account with this email already exists. Sign in instead.';
  end if;
  -- someone the owner already added (same phone, no account yet) → that record gets the account
  if v_phone is not null then
    select * into s from staff where email is null and mpesa_phone(phone) = mpesa_phone(v_phone) and not ('owner' = any(roles)) limit 1;
  end if;
  v_msg := account_guard(v_email, v_phone, null, s.id, trim(p->>'name'), 'open a staff account');
  if v_msg is not null then return jsonb_build_object('blocked', v_msg); end if;
  if s.id is null then
    insert into staff(name, phone, roles, active) values (trim(p->>'name'), case when v_phone is not null then '0' || substr(mpesa_phone(v_phone), 4) end, array[v_role], false)
    returning * into s;
  end if;
  update staff set email = v_email, password_hash = crypt(p->>'password', gen_salt('bf')),
         name = trim(p->>'name'), specialty = nullif(trim(coalesce(p->>'specialty', '')), ''), photo = nullif(p->>'photo', ''),
         account_status = 'pending', wanted_role = v_role, requested_at = now(), decline_reason = null
   where id = s.id returning * into s;
  return staff_json(s);
end $$;
revoke execute on function staff_signup_for(jsonb, text) from public, anon, authenticated;

-- the old sign-up without a code works only in test mode (test_codes on); on the live app it is closed
create or replace function staff_signup(p jsonb) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
begin
  if not test_codes_on() then raise exception 'Confirm your email with the code first'; end if;
  return staff_signup_for(p, p->>'email');
end $$;
grant execute on function staff_signup(jsonb) to anon, authenticated;

-- real: the email comes from the verified code
create or replace function staff_signup_verified(p jsonb) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare c jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
begin
  if c is null or c->>'role' <> 'authenticated' or coalesce(c->>'email', '') = '' then raise exception 'Enter the code from your email first'; end if;
  return staff_signup_for(p, c->>'email');
end $$;

-- test mode only (test_codes on)
create or replace function staff_signup_test_code(p jsonb, p_code text) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare v_addr text := portal_address('email', p->>'email'); c portal_codes;
begin
  if not test_codes_on() then raise exception 'Test codes are off. Update the app.'; end if;
  select * into c from portal_codes where address = v_addr and used_at is null and expires_at > now()
   order by created_at desc limit 1 for update;
  if not found then raise exception 'The code has expired. Ask for a new one.'; end if;
  if c.attempts >= 5 then raise exception 'Too many wrong tries. Ask for a new code.'; end if;
  if c.code_hash <> portal_hash(c.id::text || regexp_replace(coalesce(p_code, ''), '\D', '', 'g')) then
    update portal_codes set attempts = attempts + 1 where id = c.id;
    raise exception 'Wrong code. Check the message and try again.';
  end if;
  update portal_codes set used_at = now() where id = c.id;
  return staff_signup_for(p, v_addr);
end $$;

-- ---------- 6. where you're signed in ----------
alter table staff_sessions  add column if not exists id uuid not null default gen_random_uuid();
alter table staff_sessions  add column if not exists device text;
alter table staff_sessions  add column if not exists last_seen timestamptz not null default now();
alter table portal_sessions add column if not exists id uuid not null default gen_random_uuid();
alter table portal_sessions add column if not exists device text;
create unique index if not exists staff_sessions_id_uidx on staff_sessions(id);
create unique index if not exists portal_sessions_id_uidx on portal_sessions(id);

-- label this sign-in with the device; a device the person has not used before → an alert to them
create or replace function session_label(p_kind text, p_token text, p_device text) returns void
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare v_dev text := left(coalesce(nullif(trim(p_device), ''), 'Unknown device'), 60); v_id uuid; v_new boolean;
begin
  if p_kind = 'staff' then
    update staff_sessions set device = v_dev where token_hash = portal_hash(coalesce(p_token, '')) and expires_at > now()
    returning staff_id into v_id;
    if v_id is null then return; end if;
    v_new := exists (select 1 from staff_sessions where staff_id = v_id and expires_at > now() and device is not null and device <> v_dev)
             and not exists (select 1 from staff_sessions where staff_id = v_id and device = v_dev and token_hash <> portal_hash(p_token));
    if v_new then
      insert into notifications(staff_id, title, body, url)
      values (v_id, 'New sign-in', 'Your account was opened on ' || v_dev || '. If this was not you, sign that device out under My profile → Where you''re signed in.', '/me');
    end if;
  else
    update portal_sessions set device = v_dev where token_hash = portal_hash(coalesce(p_token, '')) and expires_at > now()
    returning client_id into v_id;
    if v_id is null then return; end if;
    v_new := exists (select 1 from portal_sessions where client_id = v_id and expires_at > now() and device is not null and device <> v_dev)
             and not exists (select 1 from portal_sessions where client_id = v_id and device = v_dev and token_hash <> portal_hash(p_token));
    if v_new then
      insert into notifications(client_id, title, body, url)
      values (v_id, 'New sign-in', 'Your account was opened on ' || v_dev || '. If this was not you, sign that device out under Account → Where you''re signed in.', '/portal/account');
    end if;
  end if;
end $$;

create or replace function my_sessions(p_kind text, p_token text) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare v_id uuid; v_me text := portal_hash(coalesce(p_token, ''));
begin
  if p_kind = 'staff' then
    v_id := (staff_session(p_token)).id;
    return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'device', coalesce(device, 'Unknown device'), 'since', created_at,
                      'last_seen', last_seen, 'current', token_hash = v_me) order by (token_hash = v_me) desc, created_at desc)
                       from staff_sessions where staff_id = v_id and expires_at > now()), '[]');
  end if;
  v_id := portal_client(p_token);
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'device', coalesce(device, 'Unknown device'), 'since', created_at,
                    'last_seen', last_seen, 'current', token_hash = v_me) order by (token_hash = v_me) desc, created_at desc)
                     from portal_sessions where client_id = v_id and expires_at > now()), '[]');
end $$;

create or replace function sign_out_session(p_kind text, p_token text, p_id uuid) returns void
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare v_id uuid;
begin
  if p_kind = 'staff' then
    v_id := (staff_session(p_token)).id;
    delete from staff_sessions where id = p_id and staff_id = v_id;
  else
    v_id := portal_client(p_token);
    delete from portal_sessions where id = p_id and client_id = v_id;
  end if;
end $$;
grant execute on function session_label(text, text, text), my_sessions(text, text), sign_out_session(text, text, uuid),
  staff_signup_verified(jsonb), staff_signup_test_code(jsonb, text),
  portal_change_email(text), portal_change_email_test(text, text, text) to anon, authenticated;
grant execute on function portal_update_profile(text, jsonb) to anon, authenticated;

-- ---------- 7. owner: records that share details (left as they are) ----------
create or replace function account_overlaps() returns jsonb
language plpgsql stable security definer set search_path = salon_pearl as $$
begin
  if not is_owner() then raise exception 'Only the owner can see this'; end if;
  return coalesce((select jsonb_agg(x) from (
    select jsonb_build_object('field', 'email', 'a', 'staff: ' || s.name, 'b', 'client: ' || c.name, 'value', s.email) x
      from staff s join clients c on lower(c.email) = lower(s.email)
    union all
    select jsonb_build_object('field', 'phone', 'a', 'staff: ' || s.name, 'b', 'client: ' || c.name, 'value', s.phone)
      from staff s join clients c on mpesa_phone(c.phone) = mpesa_phone(s.phone) where mpesa_phone(s.phone) is not null
    union all
    select jsonb_build_object('field', 'phone', 'a', 'staff: ' || s1.name, 'b', 'staff: ' || s2.name, 'value', s1.phone)
      from staff s1 join staff s2 on mpesa_phone(s1.phone) = mpesa_phone(s2.phone) and s1.id < s2.id where mpesa_phone(s1.phone) is not null
  ) q), '[]');
end $$;
grant execute on function account_overlaps() to anon, authenticated;


-- ##### 033_manual_split_at_checkout.sql
-- =====================================================================
-- Checkout: whoever checks the client out types what each person gets
-- (My earnings, finisher, salon). The owner amount is the rest.
--   * not owner-only any more: stylists and reception send the amounts with the sale
--   * the amounts must be for people on the job and add up to no more than the services
--     (apply_fee_split already checks both)
--   * the owner is alerted with the amounts when someone else typed them;
--     the owner can still correct a job afterwards with a reason (pay_adjust)
--   * stylists still cannot READ the split afterwards (sales.pay_split stays owner-only)
-- Each job's amounts are written to staff_earnings, so they add up in My earnings.
-- Safe to run again.
-- =====================================================================
create or replace function checkout(p jsonb) returns uuid
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare v_sale uuid; v_pay jsonb := nullif(p->'pay', 'null'::jsonb); v_split jsonb; v_who text; v_client text;
begin
  perform require_staff(array['checkout']);
  if exists (select 1 from jsonb_array_elements(coalesce(p->'items', '[]')) i
              join outside_buys o on o.id = nullif(i->>'outside_id', '')::uuid
             where o.sale_id is not null) then
    raise exception 'An outside item is already on another bill';
  end if;
  v_sale := checkout_core(p || jsonb_build_object('entered_by', my_staff_id()));
  perform apply_fee_split(v_sale, p->'staff', v_pay);
  perform set_config('dbh.outside_billing', 'on', true);
  update outside_buys o set sale_id = v_sale
    from jsonb_array_elements(coalesce(p->'items', '[]')) i
   where o.id = nullif(i->>'outside_id', '')::uuid and o.sale_id is null;
  update sale_items si set unit_cost = round(o.cost / o.qty, 2)
    from outside_buys o
   where si.sale_id = v_sale and o.sale_id = v_sale and si.kind = 'product' and si.product_id is null and si.name = o.item;
  perform set_config('dbh.outside_billing', '', true);

  -- amounts typed by someone other than the owner: tell the owner what was recorded
  if v_pay is not null and not coalesce(is_owner(), false) then
    select pay_split into v_split from sales where id = v_sale;
    select name into v_who from staff where id = my_staff_id();
    select coalesce(c.name, s.guest_name, 'a client') into v_client from sales s left join clients c on c.id = s.client_id where s.id = v_sale;
    insert into notifications(staff_id, title, body, url)
    select o.id, 'Pay entered at checkout',
           coalesce(v_who, 'Staff') || ' recorded ' || v_client || ': stylist KSh ' || trim(to_char(coalesce((v_split->>'stylist')::numeric, 0), 'FM999,999,990'))
             || case when coalesce((v_split->>'finisher_fee')::numeric, 0) > 0 then ', finisher KSh ' || trim(to_char((v_split->>'finisher_fee')::numeric, 'FM999,999,990')) else '' end
             || ', salon KSh ' || trim(to_char(coalesce((v_split->>'salon_fee')::numeric, 0), 'FM999,999,990'))
             || ', you keep KSh ' || trim(to_char(coalesce((v_split->>'owner_keeps')::numeric, 0), 'FM999,999,990')) || '. Open Team to change it.',
           '/staff-list'
      from staff o
     where o.active and o.account_status = 'approved' and 'owner' = any(o.roles) and o.id is distinct from my_staff_id();
  end if;
  return v_sale;
end $$;
grant execute on function checkout(jsonb) to anon, authenticated;


-- ##### 034_staff_off.sql
-- =====================================================================
-- Stylists (and other staff) can be marked OFF for a day or a range of dates.
--   * a stylist marks herself off; the owner and manager can mark anyone
--   * the team board shows them as Off, the front desk cannot assign them a job on those days
--   * clients cannot pick them for the dates they are off (online booking)
--   * bookings they already have on those days are counted, and the owner / manager are alerted
--   * the owner / manager are alerted whenever someone is marked off
-- Safe to run again.
-- =====================================================================
create table if not exists staff_off (
  id         uuid primary key default gen_random_uuid(),
  staff_id   uuid not null references staff(id) on delete cascade,
  from_date  date not null,
  to_date    date not null,
  note       text,
  created_by uuid references staff(id) on delete set null,
  created_at timestamptz not null default now(),
  check (to_date >= from_date)
);
create index if not exists staff_off_staff_idx on staff_off (staff_id, from_date, to_date);
alter table staff_off enable row level security;   -- only through the functions below
revoke all on staff_off from anon, authenticated;

-- is this person off on this (Kenya) date?
create or replace function staff_is_off(p_staff uuid, p_day date) returns boolean
language sql stable security definer set search_path = salon_pearl as $$
  select exists (select 1 from staff_off where staff_id = p_staff and p_day between from_date and to_date)
$$;
revoke execute on function staff_is_off(uuid, date) from public, anon, authenticated;

-- ---------- clients can't book someone who is off ----------
create or replace function slot_free(p_start timestamptz, p_duration int, p_staff uuid default null, p_ignore uuid default null)
returns boolean language plpgsql stable security definer set search_path = salon_pearl as $$
declare v_capacity int; v_used int;
  v_day date := (p_start at time zone 'Africa/Nairobi')::date;
  v_end date := ((p_start + make_interval(mins => p_duration)) at time zone 'Africa/Nairobi')::date;
begin
  if p_staff is not null then
    if staff_is_off(p_staff, v_day) or staff_is_off(p_staff, v_end) then return false; end if;
    return not exists (
      select 1 from bookings b join booking_staff bs on bs.booking_id = b.id
       where bs.staff_id = p_staff and b.id is distinct from p_ignore
         and b.status in ('requested','pending','booked','in_progress')
         and b.scheduled_at < p_start + make_interval(mins => p_duration)
         and b.scheduled_at + make_interval(mins => coalesce(b.duration_min, 60)) > p_start);
  end if;
  select count(*) into v_capacity from staff s
   where s.active and 'stylist' = any(s.roles) and not staff_is_off(s.id, v_day);
  select coalesce(sum(greatest(b.stylists_needed, (select count(*) from booking_staff bs where bs.booking_id = b.id)::int, 1)), 0)
    into v_used from bookings b
   where b.id is distinct from p_ignore and b.status in ('requested','pending','booked','in_progress')
     and b.scheduled_at < p_start + make_interval(mins => p_duration)
     and b.scheduled_at + make_interval(mins => coalesce(b.duration_min, 60)) > p_start;
  return v_used < v_capacity;
end $$;

-- the client's stylist list for a date and time says who is off
create or replace function portal_stylists_at(p_date date, p_time text)
returns jsonb language plpgsql stable security definer set search_path = salon_pearl as $$
declare
  v_start timestamptz := (p_date + p_time::time) at time zone 'Africa/Nairobi';
  v_dur int := setting_num('online_duration_min', 120)::int;
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'photo', s.photo, 'specialty', s.specialty,
      'free', slot_free(v_start, v_dur, s.id), 'off', staff_is_off(s.id, p_date)) order by s.name)
    from staff s where s.active and 'stylist' = any(s.roles)), '[]'::jsonb);
end $$;

-- ---------- list, mark and remove ----------
-- everyone on the team can see who is off (current and coming)
create or replace function staff_off_list() returns jsonb
language plpgsql stable security definer set search_path = salon_pearl as $$
begin
  if not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'staff_id', o.staff_id, 'from_date', o.from_date,
            'to_date', o.to_date, 'note', o.note) order by o.from_date)
          from staff_off o where o.to_date >= (now() at time zone 'Africa/Nairobi')::date), '[]');
end $$;

-- mark someone off: p_staff is the person (self, or anyone for owner / manager)
-- → { id, bookings } where bookings = how many of their bookings fall in these dates
create or replace function staff_off_set(p_staff uuid, p_from date, p_to date, p_note text default null) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare me uuid := my_staff_id(); v_id uuid; v_n int; v_name text; v_today date := (now() at time zone 'Africa/Nairobi')::date; v_range text;
begin
  if me is null then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  if p_staff is distinct from me and not staff_can(array['team']) then raise exception 'You can only mark yourself off'; end if;
  if p_from is null or p_to is null then raise exception 'Choose the date you are off'; end if;
  if p_to < p_from then raise exception 'The last day cannot be before the first day'; end if;
  if p_from < v_today then raise exception 'Choose today or a later date'; end if;
  if p_to > v_today + 366 then raise exception 'Choose dates within the next year'; end if;
  select name into v_name from staff where id = p_staff and active;
  if v_name is null then raise exception 'That person was not found'; end if;
  if exists (select 1 from staff_off where staff_id = p_staff and p_from <= to_date and p_to >= from_date) then
    raise exception 'Already marked off on some of these dates';
  end if;
  insert into staff_off(staff_id, from_date, to_date, note, created_by)
  values (p_staff, p_from, p_to, nullif(trim(coalesce(p_note, '')), ''), me) returning id into v_id;

  select count(distinct b.id) into v_n
    from bookings b join booking_staff bs on bs.booking_id = b.id
   where bs.staff_id = p_staff and b.status in ('requested','pending','booked')
     and (b.scheduled_at at time zone 'Africa/Nairobi')::date between p_from and p_to;

  v_range := to_char(p_from, 'DD Mon') || case when p_to > p_from then ' – ' || to_char(p_to, 'DD Mon') else '' end;
  perform notify_area(array['team'], v_name || ' is off ' || v_range,
    coalesce(nullif(trim(p_note), ''), 'No reason given') || case when v_n > 0 then '. ' || v_n || ' booking' || case when v_n = 1 then '' else 's' end || ' to move.' else '.' end,
    '/bookings');
  return jsonb_build_object('id', v_id, 'bookings', v_n);
end $$;

create or replace function staff_off_remove(p_id uuid) returns void
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare me uuid := my_staff_id(); o staff_off;
begin
  if me is null then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  select * into o from staff_off where id = p_id;
  if o.id is null then return; end if;
  if o.staff_id is distinct from me and not staff_can(array['team']) then raise exception 'You can only change your own days off'; end if;
  delete from staff_off where id = p_id;
end $$;

grant execute on function staff_off_list(), staff_off_set(uuid, date, date, text), staff_off_remove(uuid),
  portal_stylists_at(date, text), slot_free(timestamptz, int, uuid, uuid) to anon, authenticated;


-- ##### 035_edit_sale_pay.sql
-- =====================================================================
-- Edit a completed sale's amounts to put a mistake right.
--   * who: the person who checked the sale out, and the owner (nobody else)
--   * when: any time, but a reason is always needed
--   * what: each person's amount for the job and the salon amount; the owner amount is the rest
--   * how: every change is kept as an adjustment (old amount → new amount, reason, who, when), so My earnings
--     and "unpaid" move by exactly the difference. If a person was already paid, the difference goes on their next pay.
--   * the person whose pay changed is told; the owner is alerted when someone else made the change
-- Safe to run again.
-- =====================================================================

-- what the edit screen starts from (nothing is returned to people who may not edit)
create or replace function sale_pay_get(p_sale uuid) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare s sales; v_can boolean;
begin
  if not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  select * into s from sales where id = p_sale;
  if s.id is null then raise exception 'Sale not found'; end if;
  v_can := coalesce(is_owner(), false) or (s.entered_by is not null and s.entered_by = my_staff_id());
  if not v_can then return jsonb_build_object('can_edit', false); end if;
  if s.status <> 'completed' then return jsonb_build_object('can_edit', false, 'reason', 'This sale was voided'); end if;
  return jsonb_build_object('can_edit', true,
    'services', coalesce((s.pay_split->>'services')::numeric, 0),
    'salon_fee', coalesce((s.pay_split->>'salon_fee')::numeric, 0),
    'client', coalesce((select name from clients where id = s.client_id), s.guest_name, 'Walk-in client'),
    'people', coalesce((select jsonb_agg(jsonb_build_object('id', ss.staff_id, 'name', st.name, 'part', ss.part,
        'amount', coalesce((select sum(amount) from staff_earnings e where e.sale_id = s.id and e.staff_id = ss.staff_id), 0)
                + coalesce((select sum(amount) from staff_pay_adjustments a where a.sale_id = s.id and a.staff_id = ss.staff_id), 0))
        order by ss.part, st.name)
      from sale_staff ss join staff st on st.id = ss.staff_id where ss.sale_id = s.id), '[]'),
    'history', coalesce((select jsonb_agg(jsonb_build_object('who', (select name from staff where id = a.staff_id), 'old', a.old_amount,
        'new', a.new_amount, 'reason', a.reason, 'at', a.made_at, 'by', (select name from staff where id = a.made_by)) order by a.made_at)
      from staff_pay_adjustments a where a.sale_id = s.id and a.old_amount is not null), '[]'));
end $$;

-- p = { salon_fee, people: { staff_id: amount }, reason }
create or replace function sale_pay_edit(p_sale uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare
  s sales; me uuid := my_staff_id(); v_reason text := trim(coalesce(p->>'reason', ''));
  v_people jsonb := coalesce(p->'people', '{}'::jsonb); v_salon numeric := nullif(p->>'salon_fee', '')::numeric;
  v_net numeric; v_prod numeric; v_sum numeric := 0; v_sty numeric := 0; v_fin numeric := 0; v_changed int := 0; v_client text;
  r record; v_old numeric; v_new numeric; v_who text; v_lines text := '';
begin
  if me is null then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  select * into s from sales where id = p_sale for update;
  if s.id is null then raise exception 'Sale not found'; end if;
  if not (coalesce(is_owner(), false) or (s.entered_by is not null and s.entered_by = me)) then
    raise exception 'Only the person who checked this out, or the owner, can change the amounts';
  end if;
  if s.status <> 'completed' then raise exception 'That sale was voided'; end if;
  if v_reason = '' then raise exception 'Give a reason for the change'; end if;
  if v_salon is null or v_salon < 0 then raise exception 'Amounts cannot be negative'; end if;
  if exists (select 1 from jsonb_each_text(v_people) x where nullif(x.value, '') is null or x.value::numeric < 0) then raise exception 'Amounts cannot be negative'; end if;
  if exists (select 1 from jsonb_object_keys(v_people) k where not exists (select 1 from sale_staff where sale_id = p_sale and staff_id = k::uuid)) then
    raise exception 'An amount was given for someone not on this job';
  end if;
  v_net := coalesce((s.pay_split->>'services')::numeric, 0);
  select coalesce(sum(pr.staff_fee * si.qty), 0) into v_prod
    from sale_items si join products pr on pr.id = si.product_id where si.sale_id = p_sale and si.kind = 'product';
  select coalesce(sum(value::numeric), 0) into v_sum from jsonb_each_text(v_people);
  if v_salon + v_sum > v_net + v_prod + 0.001 then
    raise exception 'The amounts (KSh %) are more than the services (KSh %)', round(v_salon + v_sum, 2), round(v_net + v_prod, 2);
  end if;

  for r in select ss.staff_id, ss.part, st.name from sale_staff ss join staff st on st.id = ss.staff_id
            where ss.sale_id = p_sale and v_people ? (ss.staff_id::text) loop
    v_new := round((v_people->>(r.staff_id::text))::numeric, 2);
    v_old := coalesce((select sum(amount) from staff_earnings where sale_id = p_sale and staff_id = r.staff_id), 0)
           + coalesce((select sum(amount) from staff_pay_adjustments where sale_id = p_sale and staff_id = r.staff_id), 0);
    if r.part = 'finisher' then v_fin := v_fin + v_new; else v_sty := v_sty + v_new; end if;
    if round(v_new - v_old, 2) <> 0 then
      insert into staff_pay_adjustments(staff_id, sale_id, amount, old_amount, new_amount, reason, made_by)
      values (r.staff_id, p_sale, round(v_new - v_old, 2), v_old, v_new, v_reason, me);
      v_changed := v_changed + 1;
      v_lines := v_lines || r.name || ' KSh ' || trim(to_char(v_old, 'FM999,999,990')) || ' → ' || trim(to_char(v_new, 'FM999,999,990')) || '; ';
      select coalesce(c.name, s.guest_name, 'a client') into v_client from sales x left join clients c on c.id = x.client_id where x.id = p_sale;
      perform notify_staff(r.staff_id, 'Your pay was changed',
        format('Job for %s: KSh %s → KSh %s. Reason: %s', v_client, to_char(v_old, 'FM999,999,990'), to_char(v_new, 'FM999,999,990'), v_reason), '/my-earnings');
    end if;
  end loop;
  -- people not mentioned keep what they have; the sale remembers the new split (the owner's amount is the rest)
  update sales set pay_split = coalesce(pay_split, '{}'::jsonb) || jsonb_build_object(
      'salon_fee', round(v_salon, 2), 'stylist', round(v_sty, 2), 'finisher_fee', round(v_fin, 2),
      'owner_keeps', round(v_net + v_prod - v_salon - v_sum, 2), 'edited', true)
   where id = p_sale;

  if v_changed > 0 and not coalesce(is_owner(), false) then
    select coalesce(c.name, x.guest_name, 'a client') into v_client from sales x left join clients c on c.id = x.client_id where x.id = p_sale;
    perform notify_area(array['team'], 'Pay changed on a sale',
      (select name from staff where id = me) || ' changed ' || v_client || ': ' || rtrim(v_lines, '; ') || '. Reason: ' || v_reason, '/staff-list');
  end if;
  return jsonb_build_object('changed', v_changed, 'owner_keeps', round(v_net + v_prod - v_salon - v_sum, 2));
end $$;

grant execute on function sale_pay_get(uuid), sale_pay_edit(uuid, jsonb) to anon, authenticated;


-- ##### 036_staff_away.sql
-- =====================================================================
-- Away for a few hours, emergencies, and Back to work.
--   * Away: a stylist (or the owner / manager for her) marks a time window ("away 1 pm – 3 pm");
--     Emergency = leaving now for the rest of the day
--   * during the window she shows as Away, the front desk cannot assign her, clients cannot book her
--   * bookings in the window are counted and the owner / manager are alerted; so is a client left in the chair
--   * Back to work ends an Away at once, or ends a day off from today (past days stay on record)
--   * cancelling or ending a day off / away alerts the owner / manager too
-- Safe to run again.
-- =====================================================================
create table if not exists staff_away (
  id         uuid primary key default gen_random_uuid(),
  staff_id   uuid not null references staff(id) on delete cascade,
  starts_at  timestamptz not null,
  ends_at    timestamptz not null,
  note       text,
  emergency  boolean not null default false,
  created_by uuid references staff(id) on delete set null,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);
create index if not exists staff_away_staff_idx on staff_away (staff_id, starts_at, ends_at);
alter table staff_away enable row level security;
revoke all on staff_away from anon, authenticated;

-- is she away at any moment of [p_from, p_to)?
create or replace function staff_is_away(p_staff uuid, p_from timestamptz, p_to timestamptz) returns boolean
language sql stable security definer set search_path = salon_pearl as $$
  select exists (select 1 from staff_away where staff_id = p_staff and starts_at < p_to and ends_at > p_from)
$$;
revoke execute on function staff_is_away(uuid, timestamptz, timestamptz) from public, anon, authenticated;

-- clients cannot book someone who is off OR away at that time
create or replace function slot_free(p_start timestamptz, p_duration int, p_staff uuid default null, p_ignore uuid default null)
returns boolean language plpgsql stable security definer set search_path = salon_pearl as $$
declare v_capacity int; v_used int;
  v_end_ts timestamptz := p_start + make_interval(mins => p_duration);
  v_day date := (p_start at time zone 'Africa/Nairobi')::date;
  v_end date := (v_end_ts at time zone 'Africa/Nairobi')::date;
begin
  if p_staff is not null then
    if staff_is_off(p_staff, v_day) or staff_is_off(p_staff, v_end) or staff_is_away(p_staff, p_start, v_end_ts) then return false; end if;
    return not exists (
      select 1 from bookings b join booking_staff bs on bs.booking_id = b.id
       where bs.staff_id = p_staff and b.id is distinct from p_ignore
         and b.status in ('requested','pending','booked','in_progress')
         and b.scheduled_at < v_end_ts
         and b.scheduled_at + make_interval(mins => coalesce(b.duration_min, 60)) > p_start);
  end if;
  select count(*) into v_capacity from staff s
   where s.active and 'stylist' = any(s.roles) and not staff_is_off(s.id, v_day) and not staff_is_away(s.id, p_start, v_end_ts);
  select coalesce(sum(greatest(b.stylists_needed, (select count(*) from booking_staff bs where bs.booking_id = b.id)::int, 1)), 0)
    into v_used from bookings b
   where b.id is distinct from p_ignore and b.status in ('requested','pending','booked','in_progress')
     and b.scheduled_at < v_end_ts
     and b.scheduled_at + make_interval(mins => coalesce(b.duration_min, 60)) > p_start;
  return v_used < v_capacity;
end $$;

create or replace function portal_stylists_at(p_date date, p_time text)
returns jsonb language plpgsql stable security definer set search_path = salon_pearl as $$
declare
  v_start timestamptz := (p_date + p_time::time) at time zone 'Africa/Nairobi';
  v_dur int := setting_num('online_duration_min', 120)::int;
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'photo', s.photo, 'specialty', s.specialty,
      'free', slot_free(v_start, v_dur, s.id), 'off', staff_is_off(s.id, p_date),
      'away', staff_is_away(s.id, v_start, v_start + make_interval(mins => v_dur))) order by s.name)
    from staff s where s.active and 'stylist' = any(s.roles)), '[]'::jsonb);
end $$;

-- ---------- list / check / mark / back ----------
create or replace function staff_away_list() returns jsonb
language plpgsql stable security definer set search_path = salon_pearl as $$
begin
  if not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'staff_id', a.staff_id, 'starts_at', a.starts_at,
            'ends_at', a.ends_at, 'note', a.note, 'emergency', a.emergency) order by a.starts_at)
          from staff_away a where a.ends_at > now()), '[]');
end $$;

-- who is in the chair with this person right now? (asked before going away)
create or replace function staff_away_check(p_staff uuid) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl as $$
begin
  if not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  return jsonb_build_object('in_chair', coalesce((select jsonb_agg(coalesce(c.name, b.guest_name, 'a client'))
    from bookings b join booking_staff bs on bs.booking_id = b.id left join clients c on c.id = b.client_id
   where bs.staff_id = p_staff and b.status = 'in_progress'), '[]'));
end $$;

-- p_from null = now; p_until null + emergency = the rest of today (Kenya)
create or replace function staff_away_set(p_staff uuid, p_from timestamptz, p_until timestamptz, p_note text default null, p_emergency boolean default false)
returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare
  me uuid := my_staff_id(); v_name text; v_from timestamptz := coalesce(p_from, now()); v_until timestamptz := p_until;
  v_id uuid; v_n int; v_chair int; v_when text; v_title text; v_body text;
begin
  if me is null then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  if p_staff is distinct from me and not staff_can(array['team']) then raise exception 'You can only mark yourself away'; end if;
  if p_emergency and v_until is null then
    v_until := (((now() at time zone 'Africa/Nairobi')::date + 1)::timestamp at time zone 'Africa/Nairobi');
  end if;
  if v_until is null then raise exception 'Choose the time you will be back'; end if;
  if v_until <= v_from then raise exception 'The time you are back must be after the time you leave'; end if;
  if v_from < now() - interval '5 minutes' then raise exception 'Choose now or a later time'; end if;
  if v_until > now() + interval '2 days' then raise exception 'Use Day off for longer than a day'; end if;
  select name into v_name from staff where id = p_staff and active;
  if v_name is null then raise exception 'That person was not found'; end if;
  if exists (select 1 from staff_away where staff_id = p_staff and starts_at < v_until and ends_at > v_from) then
    raise exception 'Already marked away in that time';
  end if;
  insert into staff_away(staff_id, starts_at, ends_at, note, emergency, created_by)
  values (p_staff, v_from, v_until, nullif(trim(coalesce(p_note, '')), ''), coalesce(p_emergency, false), me) returning id into v_id;

  select count(distinct b.id) into v_n
    from bookings b join booking_staff bs on bs.booking_id = b.id
   where bs.staff_id = p_staff and b.status in ('requested','pending','booked')
     and b.scheduled_at < v_until and b.scheduled_at + make_interval(mins => coalesce(b.duration_min, 60)) > v_from;
  select count(distinct b.id) into v_chair
    from bookings b join booking_staff bs on bs.booking_id = b.id where bs.staff_id = p_staff and b.status = 'in_progress';

  v_when := case when p_emergency and p_until is null then 'for the rest of today'
                 else 'until ' || to_char(v_until at time zone 'Africa/Nairobi', 'HH24:MI') end;
  v_title := case when p_emergency then v_name || ' left – emergency' else v_name || ' is away ' || v_when end;
  v_body := coalesce(nullif(trim(p_note), ''), 'No reason given')
         || case when v_n > 0 then '. ' || v_n || ' booking' || case when v_n = 1 then '' else 's' end || ' to move' else '' end
         || case when v_chair > 0 then '. A client is still in the chair: finish their checkout' else '' end || '.';
  perform notify_area(array['team'], v_title, v_body, '/desk');
  return jsonb_build_object('id', v_id, 'bookings', v_n, 'in_chair', v_chair);
end $$;

-- back to work: ends an Away now
create or replace function staff_away_back(p_id uuid) returns void
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare me uuid := my_staff_id(); a staff_away; v_name text;
begin
  if me is null then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  select * into a from staff_away where id = p_id;
  if a.id is null then return; end if;
  if a.staff_id is distinct from me and not staff_can(array['team']) then raise exception 'You can only change your own time away'; end if;
  select name into v_name from staff where id = a.staff_id;
  if a.starts_at > now() then delete from staff_away where id = p_id;
  else update staff_away set ends_at = now() where id = p_id; end if;
  perform notify_area(array['team'], v_name || ' is back to work', 'Back at ' || to_char(now() at time zone 'Africa/Nairobi', 'HH24:MI') || '.', '/desk');
end $$;

-- ---------- day off: back to work, change, and alerts on cancelling ----------
-- ends the day off today: days already passed stay on record; one starting later is removed
create or replace function staff_off_back(p_id uuid) returns void
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare me uuid := my_staff_id(); o staff_off; v_name text; v_today date := (now() at time zone 'Africa/Nairobi')::date;
begin
  if me is null then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  select * into o from staff_off where id = p_id;
  if o.id is null then return; end if;
  if o.staff_id is distinct from me and not staff_can(array['team']) then raise exception 'You can only change your own days off'; end if;
  select name into v_name from staff where id = o.staff_id;
  if o.from_date >= v_today then delete from staff_off where id = p_id;
  else update staff_off set to_date = v_today - 1 where id = p_id; end if;
  perform notify_area(array['team'], v_name || ' is back to work', 'Her day off was ended' || case when o.from_date < v_today then ' from today.' else '.' end, '/desk');
end $$;

-- change the last day (and note) of a day off
create or replace function staff_off_update(p_id uuid, p_to date, p_note text default null) returns void
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare me uuid := my_staff_id(); o staff_off; v_name text; v_today date := (now() at time zone 'Africa/Nairobi')::date;
begin
  if me is null then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  select * into o from staff_off where id = p_id;
  if o.id is null then raise exception 'Day off not found'; end if;
  if o.staff_id is distinct from me and not staff_can(array['team']) then raise exception 'You can only change your own days off'; end if;
  if p_to < greatest(o.from_date, v_today) then raise exception 'The last day cannot be before today or the first day'; end if;
  if p_to > v_today + 366 then raise exception 'Choose dates within the next year'; end if;
  if exists (select 1 from staff_off where staff_id = o.staff_id and id <> p_id and o.from_date <= to_date and p_to >= from_date) then
    raise exception 'Already marked off on some of these dates';
  end if;
  select name into v_name from staff where id = o.staff_id;
  update staff_off set to_date = p_to, note = coalesce(nullif(trim(coalesce(p_note, '')), ''), note) where id = p_id;
  perform notify_area(array['team'], v_name || '''s day off changed', 'Now until ' || to_char(p_to, 'DD Mon') || '.', '/desk');
end $$;

-- removing a day off now tells the owner / manager too
create or replace function staff_off_remove(p_id uuid) returns void
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare me uuid := my_staff_id(); o staff_off; v_name text;
begin
  if me is null then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  select * into o from staff_off where id = p_id;
  if o.id is null then return; end if;
  if o.staff_id is distinct from me and not staff_can(array['team']) then raise exception 'You can only change your own days off'; end if;
  select name into v_name from staff where id = o.staff_id;
  delete from staff_off where id = p_id;
  perform notify_area(array['team'], v_name || ' – day off cancelled', 'She is available again from ' || to_char(greatest(o.from_date, (now() at time zone 'Africa/Nairobi')::date), 'DD Mon') || '.', '/desk');
end $$;

grant execute on function staff_away_list(), staff_away_check(uuid), staff_away_set(uuid, timestamptz, timestamptz, text, boolean),
  staff_away_back(uuid), staff_off_back(uuid), staff_off_update(uuid, date, text), staff_off_remove(uuid),
  slot_free(timestamptz, int, uuid, uuid), portal_stylists_at(date, text) to anon, authenticated;


-- ##### 037_change_sale_date.sql
-- =====================================================================
-- Late entries: put a sale on the day it really happened (e.g. yesterday).
--   * who: the owner, and any staff member the owner allows (a switch per person, in the staff screen)
--   * where: from the sale's receipt
--   * what moves: the sale (so sales, takings and reports show it on that day), its receipt time, its payments
--     and each person's commission - all by the same amount of time. The time of day is kept.
--   * rules: a reason is always needed; only today or an earlier day (up to 31 days back); every change is kept
--     (old day -> new day, reason, who, when); when it is not the owner, the owner is told.
-- Safe to run again.
-- =====================================================================

alter table staff add column if not exists can_backdate boolean not null default false;

create table if not exists sale_date_changes (
  id       uuid primary key default gen_random_uuid(),
  sale_id  uuid not null references sales(id) on delete cascade,
  old_at   timestamptz not null,
  new_at   timestamptz not null,
  reason   text not null check (length(trim(reason)) > 0),
  made_by  uuid references staff(id) on delete set null,
  made_at  timestamptz not null default now()
);
create index if not exists sale_date_changes_sale_idx on sale_date_changes (sale_id);
alter table sale_date_changes enable row level security;
revoke all on sale_date_changes from anon, authenticated;
drop trigger if exists sale_date_changes_permanent on sale_date_changes;
create trigger sale_date_changes_permanent before update or delete on sale_date_changes
  for each row execute function expense_no_change();

-- may the signed-in person change sale dates?
create or replace function can_change_sale_date() returns boolean
language sql stable security definer set search_path = salon_pearl, extensions as $$
  select coalesce(is_owner(), false) or coalesce((select can_backdate and active from staff where id = my_staff_id()), false)
$$;

-- what the date screen starts from (nothing is returned to people who may not change dates)
create or replace function sale_date_get(p_sale uuid) returns jsonb
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
declare s sales;
begin
  if not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  if not can_change_sale_date() then return jsonb_build_object('can_change', false); end if;
  select * into s from sales where id = p_sale;
  if s.id is null then raise exception 'Sale not found'; end if;
  if s.status <> 'completed' then return jsonb_build_object('can_change', false, 'reason', 'This sale was voided'); end if;
  return jsonb_build_object('can_change', true, 'sold_at', s.sold_at,
    'today', (now() at time zone 'Africa/Nairobi')::date,
    'client', coalesce((select name from clients where id = s.client_id), s.guest_name, 'Walk-in client'),
    'history', coalesce((select jsonb_agg(jsonb_build_object('old', d.old_at, 'new', d.new_at, 'reason', d.reason,
        'by', (select name from staff where id = d.made_by), 'at', d.made_at) order by d.made_at)
      from sale_date_changes d where d.sale_id = s.id), '[]'));
end $$;

-- p_date = the day the sale really happened (Kenya date)
create or replace function sale_date_set(p_sale uuid, p_date date, p_reason text) returns jsonb
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare
  s sales; me uuid := my_staff_id(); v_reason text := trim(coalesce(p_reason, ''));
  v_today date := (now() at time zone 'Africa/Nairobi')::date;
  v_old timestamptz; v_new timestamptz; v_delta interval; v_client text; v_who text;
begin
  if me is null then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  if not can_change_sale_date() then raise exception 'Only the owner, or someone the owner allows, can change the date of a sale'; end if;
  select * into s from sales where id = p_sale for update;
  if s.id is null then raise exception 'Sale not found'; end if;
  if s.status <> 'completed' then raise exception 'That sale was voided'; end if;
  if v_reason = '' then raise exception 'Give a reason for the change'; end if;
  if p_date is null then raise exception 'Choose the day'; end if;
  if p_date > v_today then raise exception 'Choose today or an earlier day'; end if;
  if p_date < v_today - 31 then raise exception 'You can go back 31 days at most'; end if;
  v_old := s.sold_at;
  if (v_old at time zone 'Africa/Nairobi')::date = p_date then raise exception 'The sale is already on that day'; end if;
  -- same time of day on the chosen day (never in the future)
  v_new := least((p_date + (v_old at time zone 'Africa/Nairobi')::time) at time zone 'Africa/Nairobi', now());
  v_delta := v_new - v_old;

  update sales set sold_at = v_new where id = p_sale;
  update payments set paid_at = least(paid_at + v_delta, now()) where sale_id = p_sale and kind = 'sale';
  update staff_earnings set created_at = least(created_at + v_delta, now()) where sale_id = p_sale;
  insert into sale_date_changes(sale_id, old_at, new_at, reason, made_by) values (p_sale, v_old, v_new, v_reason, me);

  if not coalesce(is_owner(), false) then
    select coalesce(c.name, s.guest_name, 'a client') into v_client from sales x left join clients c on c.id = x.client_id where x.id = p_sale;
    select name into v_who from staff where id = me;
    perform notify_area(array['team'], 'Sale date changed',
      v_who || ' moved ' || v_client || '''s sale from ' || to_char(v_old at time zone 'Africa/Nairobi', 'DD Mon') ||
      ' to ' || to_char(v_new at time zone 'Africa/Nairobi', 'DD Mon') || '. Reason: ' || v_reason, '/sales');
  end if;
  return jsonb_build_object('sold_at', v_new);
end $$;

-- ---------- the owner chooses who may do it ----------
create or replace function backdate_list() returns uuid[]
language plpgsql stable security definer set search_path = salon_pearl, extensions as $$
begin
  if not coalesce(is_owner(), false) then raise exception 'Only the owner can see this'; end if;
  return coalesce(array(select id from staff where can_backdate), '{}');
end $$;

create or replace function backdate_set(p_staff uuid, p_allowed boolean) returns void
language plpgsql security definer set search_path = salon_pearl, extensions as $$
declare s staff;
begin
  if not coalesce(is_owner(), false) then raise exception 'Only the owner can allow this'; end if;
  update staff set can_backdate = coalesce(p_allowed, false) where id = p_staff returning * into s;
  if s.id is null then raise exception 'Staff member not found'; end if;
  perform notify_staff(p_staff,
    case when p_allowed then 'You can now change sale dates' else 'You can no longer change sale dates' end,
    case when p_allowed then 'Open a sale''s receipt and tap Change sale date to put a late entry on the day it happened. A reason is needed and the owner is told.'
         else 'The owner turned off changing the date of a sale for you.' end, '/me');
end $$;

grant execute on function can_change_sale_date(), sale_date_get(uuid), sale_date_set(uuid, date, text), backdate_list(), backdate_set(uuid, boolean) to anon, authenticated;

