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
language sql stable security definer set search_path = public as $$
  select exists (select 1 from staff_away where staff_id = p_staff and starts_at < p_to and ends_at > p_from)
$$;
revoke execute on function staff_is_away(uuid, timestamptz, timestamptz) from public, anon, authenticated;

-- clients cannot book someone who is off OR away at that time
create or replace function slot_free(p_start timestamptz, p_duration int, p_staff uuid default null, p_ignore uuid default null)
returns boolean language plpgsql stable security definer set search_path = public as $$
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
returns jsonb language plpgsql stable security definer set search_path = public as $$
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
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'staff_id', a.staff_id, 'starts_at', a.starts_at,
            'ends_at', a.ends_at, 'note', a.note, 'emergency', a.emergency) order by a.starts_at)
          from staff_away a where a.ends_at > now()), '[]');
end $$;

-- who is in the chair with this person right now? (asked before going away)
create or replace function staff_away_check(p_staff uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  return jsonb_build_object('in_chair', coalesce((select jsonb_agg(coalesce(c.name, b.guest_name, 'a client'))
    from bookings b join booking_staff bs on bs.booking_id = b.id left join clients c on c.id = b.client_id
   where bs.staff_id = p_staff and b.status = 'in_progress'), '[]'));
end $$;

-- p_from null = now; p_until null + emergency = the rest of today (Kenya)
create or replace function staff_away_set(p_staff uuid, p_from timestamptz, p_until timestamptz, p_note text default null, p_emergency boolean default false)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql security definer set search_path = public, extensions as $$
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
