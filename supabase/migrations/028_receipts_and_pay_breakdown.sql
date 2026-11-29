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
language plpgsql stable security definer set search_path = public, extensions as $$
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
language plpgsql stable security definer set search_path = public, extensions as $$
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
language plpgsql stable security definer set search_path = public, extensions as $$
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
language plpgsql security definer set search_path = public, extensions as $$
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
language plpgsql security definer set search_path = public as $$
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
language plpgsql security definer set search_path = public as $$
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
