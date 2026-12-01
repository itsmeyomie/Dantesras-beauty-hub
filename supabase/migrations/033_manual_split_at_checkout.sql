-- =====================================================================
-- Checkout: whoever checks the client out types what each person gets
-- (My earnings, finisher, salon). The owner amount is the rest.
--   * not owner-only any more: stylists and reception send the amounts with the sale
--   * the amounts must be for people on the job and add up to no more than the services
--     (apply_fee_split already checks both)
--   * the owner is alerted with the amounts when someone else typed them;
--     the owner can still correct a job afterwards with a reason (pay_adjust)
--   * stylists still cannot READ the split afterwards (sales.pay_split stays owner-only)
-- Each job's amounts are written to staff_earnings, so they add up in My earnings.
-- Safe to run again.
-- =====================================================================
create or replace function checkout(p jsonb) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare v_sale uuid; v_pay jsonb := nullif(p->'pay', 'null'::jsonb); v_split jsonb; v_who text; v_client text;
begin
  perform require_staff(array['checkout']);
  if exists (select 1 from jsonb_array_elements(coalesce(p->'items', '[]')) i
              join outside_buys o on o.id = nullif(i->>'outside_id', '')::uuid
             where o.sale_id is not null) then
    raise exception 'An outside item is already on another bill';
  end if;
  v_sale := checkout_core(p || jsonb_build_object('entered_by', my_staff_id()));
  perform apply_fee_split(v_sale, p->'staff', v_pay);
  perform set_config('dbh.outside_billing', 'on', true);
  update outside_buys o set sale_id = v_sale
    from jsonb_array_elements(coalesce(p->'items', '[]')) i
   where o.id = nullif(i->>'outside_id', '')::uuid and o.sale_id is null;
  update sale_items si set unit_cost = round(o.cost / o.qty, 2)
    from outside_buys o
   where si.sale_id = v_sale and o.sale_id = v_sale and si.kind = 'product' and si.product_id is null and si.name = o.item;
  perform set_config('dbh.outside_billing', '', true);

  -- amounts typed by someone other than the owner: tell the owner what was recorded
  if v_pay is not null and not coalesce(is_owner(), false) then
    select pay_split into v_split from sales where id = v_sale;
    select name into v_who from staff where id = my_staff_id();
    select coalesce(c.name, s.guest_name, 'a client') into v_client from sales s left join clients c on c.id = s.client_id where s.id = v_sale;
    insert into notifications(staff_id, title, body, url)
    select o.id, 'Pay entered at checkout',
           coalesce(v_who, 'Staff') || ' recorded ' || v_client || ': stylist KSh ' || trim(to_char(coalesce((v_split->>'stylist')::numeric, 0), 'FM999,999,990'))
             || case when coalesce((v_split->>'finisher_fee')::numeric, 0) > 0 then ', finisher KSh ' || trim(to_char((v_split->>'finisher_fee')::numeric, 'FM999,999,990')) else '' end
             || ', salon KSh ' || trim(to_char(coalesce((v_split->>'salon_fee')::numeric, 0), 'FM999,999,990'))
             || ', you keep KSh ' || trim(to_char(coalesce((v_split->>'owner_keeps')::numeric, 0), 'FM999,999,990')) || '. Open Team to change it.',
           '/staff-list'
      from staff o
     where o.active and o.account_status = 'approved' and 'owner' = any(o.roles) and o.id is distinct from my_staff_id();
  end if;
  return v_sale;
end $$;
grant execute on function checkout(jsonb) to anon, authenticated;
