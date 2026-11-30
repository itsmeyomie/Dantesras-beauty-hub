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
language sql stable security definer set search_path = public as $$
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
language sql stable security definer set search_path = public as $$
  select case when c.duration_unit = 'months' then (p_start + (c.duration_value || ' months')::interval)::date - 1
              else p_start + c.duration_value * 7 - 1 end
    from courses c where c.id = p_course
$$;

create or replace function school_phase(s students) returns text
language sql stable security definer set search_path = public as $$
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
language plpgsql stable security definer set search_path = public as $$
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
language plpgsql stable security definer set search_path = public as $$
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
language sql security definer set search_path = public as $$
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
language plpgsql security definer set search_path = public as $$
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
language plpgsql security definer set search_path = public as $$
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
language plpgsql security definer set search_path = public as $$
declare v uuid := portal_client(p_token);
begin
  if not exists (select 1 from students where id = p_student and client_id = v) then raise exception 'Student not found'; end if;
  return jsonb_build_object('summary', school_att_summary(p_student), 'days', school_att_days(p_student));
end $$;

-- ---------- staff: owner / school area, or the student's teacher ----------
create or replace function school_att_access(p_student uuid) returns students
language plpgsql stable security definer set search_path = public, extensions as $$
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
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  perform school_att_access(p_student);
  return jsonb_build_object('summary', school_att_summary(p_student), 'days', school_att_days(p_student));
end $$;

-- correct one day: present / absent / excused, with a reason
create or replace function school_attendance_set(p_student uuid, p_day date, p_status text, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql stable security definer set search_path = public, extensions as $$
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
language plpgsql security definer set search_path = public as $$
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
    perform cron.unschedule(jobid) from cron.job where jobname = 'dantesras-school-absent';
    perform cron.schedule('dantesras-school-absent', '1 16 * * 1-6', 'select public.school_absent_job();');
  end if;
end $$;
