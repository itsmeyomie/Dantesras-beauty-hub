-- =====================================================================
-- 041 – Receipts for school fees
--
--   * every school-fee payment gets a receipt number (SCH-0042); old payments are numbered by date
--   * a receipt shows the student, every course on the booking (fee, offer, paid so far, balance)
--     and the total balance – worked out as it stood at that payment, so an old receipt never changes
--   * staff (school area) open any receipt; a client opens only her own
--
-- Only adds things: no payment already saved is changed.
-- =====================================================================

create sequence if not exists school_receipt_seq;
alter table payments add column if not exists school_receipt_no bigint;
update payments p set school_receipt_no = x.n
  from (select id, row_number() over (order by paid_at, id) as n from payments where kind = 'school_fee') x
 where p.id = x.id and p.school_receipt_no is null;
select setval('school_receipt_seq', greatest(coalesce((select max(school_receipt_no) from payments), 0), 1),
              (select max(school_receipt_no) from payments) is not null);
create unique index if not exists payments_school_receipt_no_idx on payments (school_receipt_no);

create or replace function payments_school_receipt_no() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.kind = 'school_fee' and new.school_receipt_no is null then new.school_receipt_no := nextval('school_receipt_seq'); end if;
  return new;
end $$;
drop trigger if exists payments_school_receipt_no on payments;
create trigger payments_school_receipt_no before insert on payments
  for each row execute function payments_school_receipt_no();

create or replace function school_receipt_label(n bigint) returns text language sql immutable as $$
  select 'SCH-' || lpad(n::text, 4, '0')
$$;

-- the receipt itself (internal: the functions below decide who may call it)
create or replace function school_receipt_json(p_payment uuid) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  p payments; st students; b school_bookings; v_name text; v_phone text; v_courses jsonb; v_money numeric;
begin
  select * into p from payments where id = p_payment and kind = 'school_fee';
  if p.id is null then raise exception 'Receipt not found'; end if;

  if p.student_id is not null then
    select * into st from students where id = p.student_id;
    v_name := st.name; v_phone := st.phone;
    select coalesce(jsonb_agg(jsonb_build_object(
             'course', q.course, 'course_fee', q.fee + q.disc, 'offer_name', q.offer_name, 'offer_pct', q.offer_pct,
             'discount', q.disc, 'fee', q.fee, 'paid', q.paid, 'balance', greatest(q.fee - q.paid, 0),
             'this_payment', case when q.sid = p.student_id then p.amount else 0 end) order by q.ord), '[]'::jsonb)
      into v_courses
      from (select s2.id as sid, s2.created_at as ord, co.name as course, s2.total_fee as fee, s2.discount as disc,
                   bi.offer_name, bi.offer_pct,
                   s2.booking_credit + coalesce((select sum(x.amount) from payments x
                      where x.student_id = s2.id and x.kind = 'school_fee' and (x.paid_at, x.id) <= (p.paid_at, p.id)), 0) as paid
              from students s2 join courses co on co.id = s2.course_id
              left join school_booking_items bi on bi.student_id = s2.id
             where s2.id = p.student_id
                or (st.school_booking_id is not null and s2.school_booking_id = st.school_booking_id)) q;
  else
    select * into b from school_bookings where id = p.school_booking_id;
    if b.id is null then raise exception 'Receipt not found'; end if;
    v_name := b.name; v_phone := b.phone;
    v_money := b.credit_used + coalesce((select sum(x.amount) from payments x
                 where x.school_booking_id = b.id and x.kind = 'school_fee' and (x.paid_at, x.id) <= (p.paid_at, p.id)), 0);
    select coalesce(jsonb_agg(jsonb_build_object(
             'course', q.course, 'course_fee', q.course_total, 'offer_name', q.offer_name, 'offer_pct', q.offer_pct,
             'discount', q.course_total - q.fee, 'fee', q.fee,
             'paid', q.paid, 'balance', greatest(q.fee - q.paid, 0), 'this_payment', null) order by q.sort), '[]'::jsonb)
      into v_courses
      from (select z.*, least(greatest(v_money - z.prev, 0), z.booking_fee, z.fee) as paid
              from (select bi.sort, bi.course_total, bi.booking_fee, bi.offer_name, bi.offer_pct, co.name as course,
                           coalesce(st2.total_fee, bi.course_total - round(bi.course_total * coalesce(bi.offer_pct, 0) / 100.0)) as fee,
                           coalesce(sum(bi.booking_fee) over (order by bi.sort rows between unbounded preceding and 1 preceding), 0) as prev
                      from school_booking_items bi join courses co on co.id = bi.course_id
                      left join students st2 on st2.id = bi.student_id
                     where bi.booking_id = b.id) z) q;
  end if;

  return jsonb_build_object(
    'id', p.id, 'receipt_no', school_receipt_label(p.school_receipt_no), 'paid_at', p.paid_at,
    'kind', case when p.student_id is not null then 'student' else 'booking' end,
    'booking_no', case when b.id is not null then school_booking_label(b.booking_no) end,
    'name', v_name, 'phone', v_phone,
    'method', p.method, 'mpesa_ref', p.mpesa_ref, 'amount', p.amount,
    'courses', v_courses,
    'total_fee', (select coalesce(sum((c->>'fee')::numeric), 0) from jsonb_array_elements(v_courses) c),
    'total_paid', (select coalesce(sum((c->>'paid')::numeric), 0) from jsonb_array_elements(v_courses) c),
    'total_balance', (select coalesce(sum((c->>'balance')::numeric), 0) from jsonb_array_elements(v_courses) c));
end $$;
revoke execute on function school_receipt_json(uuid) from public, anon, authenticated;

-- staff: one receipt (the client's number only for the owner)
create or replace function school_receipt(p_payment uuid) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare j jsonb;
begin
  perform require_staff(array['school']);
  j := school_receipt_json(p_payment);
  if not is_owner() then j := j - 'phone'; end if;
  return j;
end $$;

-- staff: the receipts of a student (own payments + the booking fee) or of a booking
create or replace function school_receipt_list(p_student uuid default null, p_booking uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare v_booking uuid := p_booking;
begin
  perform require_staff(array['school']);
  if p_student is not null and v_booking is null then select school_booking_id into v_booking from students where id = p_student; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'receipt_no', school_receipt_label(p.school_receipt_no),
            'paid_at', p.paid_at, 'amount', p.amount, 'method', p.method, 'mpesa_ref', p.mpesa_ref,
            'label', case when p.student_id is null then 'Booking fee' else 'Course fee' end) order by p.paid_at desc, p.id)
    from payments p
   where p.kind = 'school_fee' and ((p_student is not null and p.student_id = p_student) or (v_booking is not null and p.school_booking_id = v_booking))), '[]'::jsonb);
end $$;

-- the client app: only the client's own receipts
create or replace function school_payment_is_mine(p_client uuid, p_payment uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_client is not null and exists (
    select 1 from payments p
     where p.id = p_payment and p.kind = 'school_fee'
       and (p.client_id = p_client
            or p.student_id in (select id from students where client_id = p_client)
            or p.school_booking_id in (select id from school_bookings where client_id = p_client)))
$$;
revoke execute on function school_payment_is_mine(uuid, uuid) from public, anon, authenticated;

create or replace function portal_school_receipts(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v uuid := portal_client(p_token);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'receipt_no', school_receipt_label(p.school_receipt_no),
            'paid_at', p.paid_at, 'amount', p.amount, 'method', p.method, 'mpesa_ref', p.mpesa_ref,
            'label', case when p.student_id is null then 'Booking fee' else 'Course fee' end) order by p.paid_at desc, p.id)
    from payments p where school_payment_is_mine(v, p.id)), '[]'::jsonb);
end $$;

create or replace function portal_school_receipt(p_token text, p_payment uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v uuid := portal_client(p_token);
begin
  if not school_payment_is_mine(v, p_payment) then raise exception 'Receipt not found'; end if;
  return school_receipt_json(p_payment) - 'phone';
end $$;

grant execute on function school_receipt(uuid), school_receipt_list(uuid, uuid),
  portal_school_receipts(text), portal_school_receipt(text, uuid) to anon, authenticated;
