-- School offers (discounts for a time window). First one: January 2027 intake –
-- Nails 10% and Hairdressing 12.5% off the WHOLE course fee, when the booking is made AND the booking fee
-- is paid before 21 Dec 2026 00:00 Nairobi (= by the end of 20 December).
-- The offer is worked out and stored when the booking is made; the owner's accept screen pre-fills the discount.

create table if not exists school_offers (
  id          serial primary key,
  name        text not null,
  course_name text not null,                       -- matches courses.name (any case)
  pct         numeric(5,2) not null check (pct > 0 and pct <= 100),
  book_until  timestamptz not null,                -- book AND pay the booking fee before this moment
  start_from  date not null,                       -- the student must start between these dates
  start_to    date not null,
  active      boolean not null default true
);
alter table school_offers enable row level security;
drop policy if exists owner_read on school_offers;
create policy owner_read on school_offers for select to anon, authenticated using ((select is_owner()));

insert into school_offers (name, course_name, pct, book_until, start_from, start_to)
select 'January intake', v.course_name, v.pct, timestamptz '2026-12-21 00:00:00+03', date '2027-01-01', date '2027-01-31'
  from (values ('Hairdressing', 12.5), ('Nail technology', 10)) as v(course_name, pct)
 where not exists (select 1 from school_offers o where o.name = 'January intake' and o.course_name = v.course_name);

alter table school_booking_items add column if not exists offer_name text;
alter table school_booking_items add column if not exists offer_pct  numeric(5,2);

-- the best open offer for a course, a start date and a moment in time
create or replace function school_offer_for(p_course uuid, p_start date, p_at timestamptz default now()) returns school_offers
language sql stable security definer set search_path = public as $$
  select o.* from school_offers o join courses c on lower(c.name) = lower(o.course_name)
   where c.id = p_course and o.active and p_start is not null and p_at < o.book_until and p_start between o.start_from and o.start_to
   order by o.pct desc limit 1
$$;
revoke execute on function school_offer_for(uuid, date, timestamptz) from public, anon, authenticated;

-- open offers, for the banner and the booking sheet (visible to everybody)
create or replace function portal_offers() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', o.id, 'name', o.name, 'course_id', c.id, 'course', c.name, 'pct', o.pct,
      'book_until', o.book_until, 'start_from', o.start_from, 'start_to', o.start_to) order by o.pct desc), '[]'::jsonb)
    from school_offers o join courses c on lower(c.name) = lower(o.course_name)
   where o.active and now() < o.book_until and c.active
$$;
grant execute on function portal_offers() to anon, authenticated;

-- the booking fee must be PAID before the cut-off, not only the booking made: a late payment loses the offer
create or replace function school_offer_paid_check() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'held' and old.status is distinct from 'held' then
    update school_booking_items i set offer_name = null, offer_pct = null
     where i.booking_id = new.id and i.offer_pct is not null
       and exists (select 1 from school_offers o where o.name = i.offer_name and now() >= o.book_until);
  end if;
  return new;
end $$;
drop trigger if exists school_offer_paid_check on school_bookings;
create trigger school_offer_paid_check after update of status on school_bookings
  for each row execute function school_offer_paid_check();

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
        'offer_name', i.offer_name, 'offer_pct', i.offer_pct,
        'discount', st.discount, 'total_fee', st.total_fee,
        'teacher', (select name from staff where id = st.teacher_id)) order by i.sort)
      from school_booking_items i join courses c on c.id = i.course_id left join students st on st.id = i.student_id
      where i.booking_id = b.id), '[]'::jsonb))
$$;

create or replace function portal_school_book(p_token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v uuid := portal_client(p_token); v_start date := nullif(p->>'preferred_start', '')::date;
  v_ids uuid[]; v_n int; v_total numeric := 0; v_credit numeric; v_b school_bookings; v_course courses; v_i int := 0; v_dup text;
  v_off school_offers;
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
    v_off := school_offer_for(v_course.id, v_start, now());
    insert into school_booking_items(booking_id, course_id, booking_fee, course_total, sort, offer_name, offer_pct)
    values (v_b.id, v_course.id, course_booking_fee(v_course.id), course_total(v_course.id), v_i, v_off.name, v_off.pct);
    v_i := v_i + 1;
  end loop;
  if school_booking_due(v_b.id) <= 0 then perform school_booking_held(v_b.id); end if;
  select * into v_b from school_bookings where id = v_b.id;
  return school_booking_json(v_b);
end $$;
