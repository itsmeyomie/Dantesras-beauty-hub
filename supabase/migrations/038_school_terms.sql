-- School terms and conditions: the one-month booking fee, no-shows, late arrivals and drop-outs.
-- Everybody who books or is enrolled must agree. We record WHEN and WHICH version, as proof.
-- Additive: new columns, and portal_school_book / school_booking_json re-created with the same shape plus the new fields.

alter table school_bookings add column if not exists terms_version text;
alter table school_bookings add column if not exists terms_accepted_at timestamptz;
alter table students add column if not exists terms_version text;
alter table students add column if not exists terms_accepted_at timestamptz;
alter table students add column if not exists terms_accepted_by text;   -- who ticked it at the desk

create or replace function school_booking_json(b school_bookings, p_owner boolean default false) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', b.id, 'booking_no', school_booking_label(b.booking_no), 'status', b.status, 'name', b.name,
    'phone', case when p_owner then b.phone end, 'email', case when p_owner then b.email end,
    'guardian_name', b.guardian_name, 'guardian_phone', case when p_owner then b.guardian_phone end,
    'preferred_start', b.preferred_start, 'notes', b.notes, 'response_note', b.response_note,
    'fee_total', b.fee_total, 'credit_used', b.credit_used, 'paid', school_booking_paid(b.id), 'due', school_booking_due(b.id),
    'created_at', b.created_at, 'held_at', b.held_at, 'answered_at', b.answered_at,
    'terms_version', b.terms_version, 'terms_accepted_at', b.terms_accepted_at,
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'course_id', i.course_id, 'course', c.name,
        'booking_fee', i.booking_fee, 'course_total', i.course_total, 'student_id', i.student_id,
        'discount', st.discount, 'total_fee', st.total_fee,
        'teacher', (select name from staff where id = st.teacher_id)) order by i.sort)
      from school_booking_items i join courses c on c.id = i.course_id left join students st on st.id = i.student_id
      where i.booking_id = b.id), '[]'::jsonb))
$$;

-- p = { course_ids, name, phone, ..., agree: true, terms_version: '2026-12-v1' }
create or replace function portal_school_book(p_token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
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
  if coalesce((p->>'agree')::boolean, false) is not true or coalesce(trim(p->>'terms_version'), '') = '' then
    raise exception 'Please read and accept the school terms and conditions';
  end if;
  select string_agg(distinct c.name, ', ') into v_dup
    from school_bookings b join school_booking_items i on i.booking_id = b.id join courses c on c.id = i.course_id
   where b.client_id = v and b.status in ('awaiting_fee','held') and i.course_id = any(v_ids)
     and lower(b.name) = lower(trim(p->>'name'));
  if v_dup is not null then raise exception 'You already booked %. Open it under My bookings.', v_dup; end if;

  select coalesce(sum(course_booking_fee(id)), 0) into v_total from courses where id = any(v_ids);
  v_credit := least(school_credit(v), v_total);
  insert into school_bookings(client_id, name, phone, email, guardian_name, guardian_phone, preferred_start, notes, fee_total, credit_used,
                              terms_version, terms_accepted_at)
  values (v, trim(p->>'name'), '0' || substr(mpesa_phone(p->>'phone'), 4), lower(nullif(trim(p->>'email'), '')),
          nullif(trim(p->>'guardian_name'), ''),
          case when nullif(p->>'guardian_phone', '') is not null then '0' || substr(mpesa_phone(p->>'guardian_phone'), 4) end,
          v_start, nullif(trim(p->>'notes'), ''), v_total, v_credit,
          left(trim(p->>'terms_version'), 40), now())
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

-- the students list picks up the new columns (st.* is fixed when a view is made)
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
