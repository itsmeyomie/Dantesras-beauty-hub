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
language plpgsql security definer set search_path = public as $$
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
language sql stable security definer set search_path = public as $$
  select least(school_today(), school_finish_date(s.start_date, s.course_id), coalesce(s.ended_at - 1, date '9999-12-31'))
$$;

create or replace function school_att_days(p_student uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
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
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql stable security definer set search_path = public, extensions as $$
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
language plpgsql stable security definer set search_path = public, extensions as $$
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
