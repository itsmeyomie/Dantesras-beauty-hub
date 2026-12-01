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
returns jsonb language plpgsql stable security definer set search_path = public as $$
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
create or replace function clients_unique_details() returns trigger language plpgsql security definer set search_path = public as $$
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

create or replace function staff_unique_details() returns trigger language plpgsql security definer set search_path = public as $$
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
returns text language plpgsql security definer set search_path = public as $$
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
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql security definer set search_path = public as $$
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
language plpgsql security definer set search_path = public as $$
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
language plpgsql security definer set search_path = public as $$
declare c jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
begin
  if c is null or c->>'role' <> 'authenticated' or coalesce(c->>'email', '') = '' then raise exception 'Enter the code from your email first'; end if;
  return portal_set_email(p_token, c->>'email');
end $$;

-- test mode only (test_codes on): the code is checked here
create or replace function portal_change_email_test(p_token text, p_email text, p_code text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql security definer set search_path = public, extensions as $$
begin
  if not test_codes_on() then raise exception 'Confirm your email with the code first'; end if;
  return staff_signup_for(p, p->>'email');
end $$;
grant execute on function staff_signup(jsonb) to anon, authenticated;

-- real: the email comes from the verified code
create or replace function staff_signup_verified(p jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
begin
  if c is null or c->>'role' <> 'authenticated' or coalesce(c->>'email', '') = '' then raise exception 'Enter the code from your email first'; end if;
  return staff_signup_for(p, c->>'email');
end $$;

-- test mode only (test_codes on)
create or replace function staff_signup_test_code(p jsonb, p_code text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql stable security definer set search_path = public as $$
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
