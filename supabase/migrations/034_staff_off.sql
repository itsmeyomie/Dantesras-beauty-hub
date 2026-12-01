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
language sql stable security definer set search_path = public as $$
  select exists (select 1 from staff_off where staff_id = p_staff and p_day between from_date and to_date)
$$;
revoke execute on function staff_is_off(uuid, date) from public, anon, authenticated;

-- ---------- clients can't book someone who is off ----------
create or replace function slot_free(p_start timestamptz, p_duration int, p_staff uuid default null, p_ignore uuid default null)
returns boolean language plpgsql stable security definer set search_path = public as $$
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
returns jsonb language plpgsql stable security definer set search_path = public as $$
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
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'staff_id', o.staff_id, 'from_date', o.from_date,
            'to_date', o.to_date, 'note', o.note) order by o.from_date)
          from staff_off o where o.to_date >= (now() at time zone 'Africa/Nairobi')::date), '[]');
end $$;

-- mark someone off: p_staff is the person (self, or anyone for owner / manager)
-- → { id, bookings } where bookings = how many of their bookings fall in these dates
create or replace function staff_off_set(p_staff uuid, p_from date, p_to date, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql security definer set search_path = public, extensions as $$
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
