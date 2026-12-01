-- =====================================================================
-- Edit a completed sale's amounts to put a mistake right.
--   * who: the person who checked the sale out, and the owner (nobody else)
--   * when: any time, but a reason is always needed
--   * what: each person's amount for the job and the salon amount; the owner amount is the rest
--   * how: every change is kept as an adjustment (old amount → new amount, reason, who, when), so My earnings
--     and "unpaid" move by exactly the difference. If a person was already paid, the difference goes on their next pay.
--   * the person whose pay changed is told; the owner is alerted when someone else made the change
-- Safe to run again.
-- =====================================================================

-- what the edit screen starts from (nothing is returned to people who may not edit)
create or replace function sale_pay_get(p_sale uuid) returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare s sales; v_can boolean;
begin
  if not is_staff() then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  select * into s from sales where id = p_sale;
  if s.id is null then raise exception 'Sale not found'; end if;
  v_can := coalesce(is_owner(), false) or (s.entered_by is not null and s.entered_by = my_staff_id());
  if not v_can then return jsonb_build_object('can_edit', false); end if;
  if s.status <> 'completed' then return jsonb_build_object('can_edit', false, 'reason', 'This sale was voided'); end if;
  return jsonb_build_object('can_edit', true,
    'services', coalesce((s.pay_split->>'services')::numeric, 0),
    'salon_fee', coalesce((s.pay_split->>'salon_fee')::numeric, 0),
    'client', coalesce((select name from clients where id = s.client_id), s.guest_name, 'Walk-in client'),
    'people', coalesce((select jsonb_agg(jsonb_build_object('id', ss.staff_id, 'name', st.name, 'part', ss.part,
        'amount', coalesce((select sum(amount) from staff_earnings e where e.sale_id = s.id and e.staff_id = ss.staff_id), 0)
                + coalesce((select sum(amount) from staff_pay_adjustments a where a.sale_id = s.id and a.staff_id = ss.staff_id), 0))
        order by ss.part, st.name)
      from sale_staff ss join staff st on st.id = ss.staff_id where ss.sale_id = s.id), '[]'),
    'history', coalesce((select jsonb_agg(jsonb_build_object('who', (select name from staff where id = a.staff_id), 'old', a.old_amount,
        'new', a.new_amount, 'reason', a.reason, 'at', a.made_at, 'by', (select name from staff where id = a.made_by)) order by a.made_at)
      from staff_pay_adjustments a where a.sale_id = s.id and a.old_amount is not null), '[]'));
end $$;

-- p = { salon_fee, people: { staff_id: amount }, reason }
create or replace function sale_pay_edit(p_sale uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  s sales; me uuid := my_staff_id(); v_reason text := trim(coalesce(p->>'reason', ''));
  v_people jsonb := coalesce(p->'people', '{}'::jsonb); v_salon numeric := nullif(p->>'salon_fee', '')::numeric;
  v_net numeric; v_prod numeric; v_sum numeric := 0; v_sty numeric := 0; v_fin numeric := 0; v_changed int := 0; v_client text;
  r record; v_old numeric; v_new numeric; v_who text; v_lines text := '';
begin
  if me is null then raise exception 'STAFF_SESSION: Please sign in again'; end if;
  select * into s from sales where id = p_sale for update;
  if s.id is null then raise exception 'Sale not found'; end if;
  if not (coalesce(is_owner(), false) or (s.entered_by is not null and s.entered_by = me)) then
    raise exception 'Only the person who checked this out, or the owner, can change the amounts';
  end if;
  if s.status <> 'completed' then raise exception 'That sale was voided'; end if;
  if v_reason = '' then raise exception 'Give a reason for the change'; end if;
  if v_salon is null or v_salon < 0 then raise exception 'Amounts cannot be negative'; end if;
  if exists (select 1 from jsonb_each_text(v_people) x where nullif(x.value, '') is null or x.value::numeric < 0) then raise exception 'Amounts cannot be negative'; end if;
  if exists (select 1 from jsonb_object_keys(v_people) k where not exists (select 1 from sale_staff where sale_id = p_sale and staff_id = k::uuid)) then
    raise exception 'An amount was given for someone not on this job';
  end if;
  v_net := coalesce((s.pay_split->>'services')::numeric, 0);
  select coalesce(sum(pr.staff_fee * si.qty), 0) into v_prod
    from sale_items si join products pr on pr.id = si.product_id where si.sale_id = p_sale and si.kind = 'product';
  select coalesce(sum(value::numeric), 0) into v_sum from jsonb_each_text(v_people);
  if v_salon + v_sum > v_net + v_prod + 0.001 then
    raise exception 'The amounts (KSh %) are more than the services (KSh %)', round(v_salon + v_sum, 2), round(v_net + v_prod, 2);
  end if;

  for r in select ss.staff_id, ss.part, st.name from sale_staff ss join staff st on st.id = ss.staff_id
            where ss.sale_id = p_sale and v_people ? (ss.staff_id::text) loop
    v_new := round((v_people->>(r.staff_id::text))::numeric, 2);
    v_old := coalesce((select sum(amount) from staff_earnings where sale_id = p_sale and staff_id = r.staff_id), 0)
           + coalesce((select sum(amount) from staff_pay_adjustments where sale_id = p_sale and staff_id = r.staff_id), 0);
    if r.part = 'finisher' then v_fin := v_fin + v_new; else v_sty := v_sty + v_new; end if;
    if round(v_new - v_old, 2) <> 0 then
      insert into staff_pay_adjustments(staff_id, sale_id, amount, old_amount, new_amount, reason, made_by)
      values (r.staff_id, p_sale, round(v_new - v_old, 2), v_old, v_new, v_reason, me);
      v_changed := v_changed + 1;
      v_lines := v_lines || r.name || ' KSh ' || trim(to_char(v_old, 'FM999,999,990')) || ' → ' || trim(to_char(v_new, 'FM999,999,990')) || '; ';
      select coalesce(c.name, s.guest_name, 'a client') into v_client from sales x left join clients c on c.id = x.client_id where x.id = p_sale;
      perform notify_staff(r.staff_id, 'Your pay was changed',
        format('Job for %s: KSh %s → KSh %s. Reason: %s', v_client, to_char(v_old, 'FM999,999,990'), to_char(v_new, 'FM999,999,990'), v_reason), '/my-earnings');
    end if;
  end loop;
  -- people not mentioned keep what they have; the sale remembers the new split (the owner's amount is the rest)
  update sales set pay_split = coalesce(pay_split, '{}'::jsonb) || jsonb_build_object(
      'salon_fee', round(v_salon, 2), 'stylist', round(v_sty, 2), 'finisher_fee', round(v_fin, 2),
      'owner_keeps', round(v_net + v_prod - v_salon - v_sum, 2), 'edited', true)
   where id = p_sale;

  if v_changed > 0 and not coalesce(is_owner(), false) then
    select coalesce(c.name, x.guest_name, 'a client') into v_client from sales x left join clients c on c.id = x.client_id where x.id = p_sale;
    perform notify_area(array['team'], 'Pay changed on a sale',
      (select name from staff where id = me) || ' changed ' || v_client || ': ' || rtrim(v_lines, '; ') || '. Reason: ' || v_reason, '/staff-list');
  end if;
  return jsonb_build_object('changed', v_changed, 'owner_keeps', round(v_net + v_prod - v_salon - v_sum, 2));
end $$;

grant execute on function sale_pay_get(uuid), sale_pay_edit(uuid, jsonb) to anon, authenticated;
