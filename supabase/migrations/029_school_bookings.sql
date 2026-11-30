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
language sql stable security definer set search_path = public as $$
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
language sql stable security definer set search_path = public as $$
  select coalesce(sum(amount), 0) from payments where school_booking_id = p_booking
$$;

-- still to pay before the places are held
create or replace function school_booking_due(p_booking uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select greatest(b.fee_total - b.credit_used - school_booking_paid(b.id), 0) from school_bookings b where b.id = p_booking
$$;

-- kept booking money a client can still use: all money paid − money held by open bookings
-- − money moved onto students of accepted bookings
create or replace function school_credit(p_client uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select greatest(coalesce(sum(
           school_booking_paid(b.id)
           - case when b.status in ('awaiting_fee','held') then school_booking_paid(b.id) + b.credit_used
                  when b.status = 'accepted' then coalesce((select sum(st.booking_credit) from students st where st.school_booking_id = b.id), 0)
                  else 0 end), 0), 0)
    from school_bookings b where b.client_id = p_client
$$;

create or replace function school_booking_json(b school_bookings, p_owner boolean default false) returns jsonb
language sql stable security definer set search_path = public as $$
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
language sql security definer set search_path = public as $$
  select notify_staff(s.id, p_title, p_body, '/school?tab=bookings') from staff s
   where s.active and s.account_status = 'approved' and 'owner' = any(s.roles)
$$;

-- money in for a booking (M-Pesa prompt); when the fee is covered the places are held
create or replace function school_booking_pay(p_booking uuid, p_method text, p_amount numeric, p_ref text) returns uuid
language plpgsql security definer set search_path = public as $$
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
language plpgsql security definer set search_path = public as $$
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
language plpgsql security definer set search_path = public as $$
declare v uuid := portal_client(p_token);
begin
  update school_bookings set status = 'cancelled', answered_at = now(), response_note = 'Cancelled by you'
   where id = p_id and client_id = v and status in ('awaiting_fee','held');
  if not found then raise exception 'This booking was already answered'; end if;
end $$;

create or replace function portal_school(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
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
language sql stable security definer set search_path = public as $$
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
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  perform exp_owner();
  return coalesce((select jsonb_agg(school_booking_json(b, true) order by b.status = 'awaiting_fee', b.created_at)
    from school_bookings b
   where (p_open and b.status in ('awaiting_fee','held'))
      or (not p_open and b.status not in ('awaiting_fee','held') and b.answered_at > now() - interval '120 days')), '[]'::jsonb);
end $$;

-- teachers: active staff who style or teach
create or replace function school_teachers() returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  perform require_staff(array['school']);
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name) order by name) from staff
    where active and account_status = 'approved' and roles && array['stylist','tutor']), '[]'::jsonb);
end $$;

-- p = { start_date?, note?, items: [{ id, discount, teacher_id }] }
create or replace function school_booking_accept(p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql stable security definer set search_path = public, extensions as $$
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
returns jsonb language plpgsql security definer set search_path = public as $$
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
returns jsonb language plpgsql security definer set search_path = public as $$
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
language plpgsql security definer set search_path = public as $$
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
