-- =====================================================================
-- Late entries: put a sale on the day it really happened (e.g. yesterday).
--   * who: the owner, and any staff member the owner allows (a switch per person, in the staff screen)
--   * where: from the sale's receipt
--   * what moves: the sale (so sales, takings and reports show it on that day), its receipt time, its payments
--     and each person's commission - all by the same amount of time. The time of day is kept.
--   * rules: a reason is always needed; only today or an earlier day (up to 31 days back); every change is kept
--     (old day -> new day, reason, who, when); when it is not the owner, the owner is told.
-- Safe to run again.
-- =====================================================================

alter table staff add column if not exists can_backdate boolean not null default false;

create table if not exists sale_date_changes (
  id       uuid primary key default gen_random_uuid(),
  sale_id  uuid not null references sales(id) on delete cascade,
  old_at   timestamptz not null,
  new_at   timestamptz not null,
  reason   text not null check (length(trim(reason)) > 0),
  made_by  uuid references staff(id) on delete set null,
  made_at  timestamptz not null default now()
);
create index if not exists sale_date_changes_sale_idx on sale_date_changes (sale_id);
alter table sale_date_changes enable row level security;
revoke all on sale_date_changes from anon, authenticated;
drop trigger if exists sale_date_changes_permanent on sale_date_changes;
create trigger sale_date_changes_permanent before update or delete on sale_date_changes
  for each row execute function expense_no_change();

-- may the signed-in person change sale dates?
create or replace function can_change_sale_date() returns boolean
language sql stable security definer set search_path = public, extensions as $$
  select coalesce(is_owner(), false) or coalesce((select can_backdate and active from staff where id = my_staff_id()), false)
$$;

-- what the date screen starts from (nothing is returned to people who may not change dates)
create or replace function sale_date_get(p_sale uuid) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare s sales;
begin
  if not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  if not can_change_sale_date() then return jsonb_build_object('can_change', false); end if;
  select * into s from sales where id = p_sale;
  if s.id is null then raise exception 'Sale not found'; end if;
  if s.status <> 'completed' then return jsonb_build_object('can_change', false, 'reason', 'This sale was voided'); end if;
  return jsonb_build_object('can_change', true, 'sold_at', s.sold_at,
    'today', (now() at time zone 'Africa/Nairobi')::date,
    'client', coalesce((select name from clients where id = s.client_id), s.guest_name, 'Walk-in client'),
    'history', coalesce((select jsonb_agg(jsonb_build_object('old', d.old_at, 'new', d.new_at, 'reason', d.reason,
        'by', (select name from staff where id = d.made_by), 'at', d.made_at) order by d.made_at)
      from sale_date_changes d where d.sale_id = s.id), '[]'));
end $$;

-- p_date = the day the sale really happened (Kenya date)
create or replace function sale_date_set(p_sale uuid, p_date date, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  s sales; me uuid := my_staff_id(); v_reason text := trim(coalesce(p_reason, ''));
  v_today date := (now() at time zone 'Africa/Nairobi')::date;
  v_old timestamptz; v_new timestamptz; v_delta interval; v_client text; v_who text;
begin
  if me is null then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  if not can_change_sale_date() then raise exception 'Only the owner, or someone the owner allows, can change the date of a sale'; end if;
  select * into s from sales where id = p_sale for update;
  if s.id is null then raise exception 'Sale not found'; end if;
  if s.status <> 'completed' then raise exception 'That sale was voided'; end if;
  if v_reason = '' then raise exception 'Give a reason for the change'; end if;
  if p_date is null then raise exception 'Choose the day'; end if;
  if p_date > v_today then raise exception 'Choose today or an earlier day'; end if;
  if p_date < v_today - 31 then raise exception 'You can go back 31 days at most'; end if;
  v_old := s.sold_at;
  if (v_old at time zone 'Africa/Nairobi')::date = p_date then raise exception 'The sale is already on that day'; end if;
  -- same time of day on the chosen day (never in the future)
  v_new := least((p_date + (v_old at time zone 'Africa/Nairobi')::time) at time zone 'Africa/Nairobi', now());
  v_delta := v_new - v_old;

  update sales set sold_at = v_new where id = p_sale;
  update payments set paid_at = least(paid_at + v_delta, now()) where sale_id = p_sale and kind = 'sale';
  update staff_earnings set created_at = least(created_at + v_delta, now()) where sale_id = p_sale;
  insert into sale_date_changes(sale_id, old_at, new_at, reason, made_by) values (p_sale, v_old, v_new, v_reason, me);

  if not coalesce(is_owner(), false) then
    select coalesce(c.name, s.guest_name, 'a client') into v_client from sales x left join clients c on c.id = x.client_id where x.id = p_sale;
    select name into v_who from staff where id = me;
    perform notify_area(array['team'], 'Sale date changed',
      v_who || ' moved ' || v_client || '''s sale from ' || to_char(v_old at time zone 'Africa/Nairobi', 'DD Mon') ||
      ' to ' || to_char(v_new at time zone 'Africa/Nairobi', 'DD Mon') || '. Reason: ' || v_reason, '/sales');
  end if;
  return jsonb_build_object('sold_at', v_new);
end $$;

-- ---------- the owner chooses who may do it ----------
create or replace function backdate_list() returns uuid[]
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  if not coalesce(is_owner(), false) then raise exception 'Only the owner can see this'; end if;
  return coalesce(array(select id from staff where can_backdate), '{}');
end $$;

create or replace function backdate_set(p_staff uuid, p_allowed boolean) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare s staff;
begin
  if not coalesce(is_owner(), false) then raise exception 'Only the owner can allow this'; end if;
  update staff set can_backdate = coalesce(p_allowed, false) where id = p_staff returning * into s;
  if s.id is null then raise exception 'Staff member not found'; end if;
  perform notify_staff(p_staff,
    case when p_allowed then 'You can now change sale dates' else 'You can no longer change sale dates' end,
    case when p_allowed then 'Open a sale''s receipt and tap Change sale date to put a late entry on the day it happened. A reason is needed and the owner is told.'
         else 'The owner turned off changing the date of a sale for you.' end, '/me');
end $$;

grant execute on function can_change_sale_date(), sale_date_get(uuid), sale_date_set(uuid, date, text), backdate_list(), backdate_set(uuid, boolean) to anon, authenticated;
