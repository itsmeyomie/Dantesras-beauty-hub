import { APIRequestContext, expect, test } from '@playwright/test';
import { STAFF, ownerApi } from './helpers';

// Several services on one job, several jobs for the same people, a shared job and a voided job:
// each person's pay is the sum of the service amounts, it adds up across jobs, the owner keeps the rest,
// and "unpaid" = earned − paid. API-level so the arithmetic is checked exactly.

const API = 'http://localhost:54329/rest/v1/rpc';
const REST = 'http://localhost:54329/rest/v1';
const H = { Prefer: 'return=representation' };

async function token(request: APIRequestContext, role: keyof typeof STAFF) {
  return (await (await request.post(`${API}/staff_login`, { data: { p_email: STAFF[role], p_password: 'test1234' } })).json()).token as string;
}
async function staffId(request: APIRequestContext, name: string) {
  const rows = await (await (await ownerApi(request)).get(`${REST}/staff?select=id&name=eq.${encodeURIComponent(name)}`)).json();
  return rows[0].id as string;
}
async function balance(request: APIRequestContext, id: string) {
  const r = (await (await (await ownerApi(request)).get(`${REST}/v_staff_balances?select=commission_total,paid_out,unpaid,earned_total&staff_id=eq.${id}`)).json())[0];
  return { commission: Number(r.commission_total), paid: Number(r.paid_out), unpaid: Number(r.unpaid), earned: Number(r.earned_total) };
}

test('services add up per job and across jobs; owner keeps the rest; unpaid = earned − paid; void takes it back', async ({ request }) => {
  const api = await ownerApi(request);
  const tok = await token(request, 'owner');
  const wanjiku = await staffId(request, 'Wanjiku Kamau');
  const faith = await staffId(request, 'Faith Wambui');
  const esther = await staffId(request, 'Esther Muthoni');
  const cat = (await (await api.get(`${REST}/service_categories?select=id&name=eq.Adult%20Hair`)).json())[0].id;
  const tag = Date.now().toString(36).slice(-4);

  // three services, each with its own amounts: [price, salon, finisher, stylist]
  const defs: Record<string, [number, number, number, number]> = {
    A: [1800, 200, 200, 700],
    B: [1000, 100, 150, 400],
    C: [500, 0, 0, 250],
  };
  const svc: Record<string, string> = {};
  for (const [k, [price, salon, fin, sty]] of Object.entries(defs)) {
    const [row] = await (await api.post(`${REST}/services?select=id`, { headers: H, data: { category_id: cat, name: `Cum ${k} ${tag}`, price, salon_fee: salon, finisher_fee: fin, stylist_fee: sty } })).json();
    svc[k] = row.id;
  }

  async function job(keys: string[], people: { id: string; part: 'main' | 'finisher' }[]) {
    const [b] = await (await api.post(`${REST}/bookings`, { headers: H, data: { channel: 'salon', duration_min: 60, status: 'in_progress', scheduled_at: new Date().toISOString(), guest_name: `Cum ${tag}` } })).json();
    for (const k of keys) await api.post(`${REST}/booking_services`, { data: { booking_id: b.id, service_id: svc[k], name: `Cum ${k} ${tag}`, price: defs[k][0] } });
    for (const p of people) await api.post(`${REST}/booking_staff`, { data: { booking_id: b.id, staff_id: p.id, part: p.part } });
    const total = keys.reduce((s, k) => s + defs[k][0], 0);
    const mains = people.filter((p) => p.part === 'main');
    const r = await request.post(`${API}/checkout`, {
      headers: { 'x-staff-token': tok },
      data: { p: { booking_id: b.id, guest_name: `Cum ${tag}`, channel: 'salon', discount: 0,
        items: keys.map((k) => ({ kind: 'service', service_id: svc[k], name: `Cum ${k} ${tag}`, qty: 1, unit_price: defs[k][0] })),
        staff: people.map((p) => ({ staff_id: p.id, share_pct: Math.round(10000 / people.length) / 100, part: p.part })),
        payments: [{ method: 'cash', amount: total }] } },
    });
    expect(r.ok(), await r.text()).toBeTruthy();
    const saleId = (await r.json()) as string;
    const rows = await (await api.get(`${REST}/staff_earnings?select=staff_id,amount&kind=eq.commission&sale_id=eq.${saleId}`)).json() as { staff_id: string; amount: number }[];
    return { saleId, by: Object.fromEntries(rows.map((x) => [x.staff_id, Number(x.amount)])) as Record<string, number> };
  }

  const w0 = await balance(request, wanjiku);
  const f0 = await balance(request, faith);
  const e0 = await balance(request, esther);

  // job 1: A + B, Wanjiku styles, Faith finishes → Wanjiku 700+400, Faith 200+150
  const j1 = await job(['A', 'B'], [{ id: wanjiku, part: 'main' }, { id: faith, part: 'finisher' }]);
  expect(j1.by[wanjiku]).toBe(1100);
  expect(j1.by[faith]).toBe(350);

  // job 2: B + C, same people → Wanjiku 400+250, Faith 150+0
  const j2 = await job(['B', 'C'], [{ id: wanjiku, part: 'main' }, { id: faith, part: 'finisher' }]);
  expect(j2.by[wanjiku]).toBe(650);
  expect(j2.by[faith]).toBe(150);

  // job 3: A + C with TWO stylists sharing equally, no finisher → 700+250 = 950 → 475 each
  const j3 = await job(['A', 'C'], [{ id: wanjiku, part: 'main' }, { id: esther, part: 'main' }]);
  expect(j3.by[wanjiku]).toBe(475);
  expect(j3.by[esther]).toBe(475);

  // cumulative: every job added once
  const w1 = await balance(request, wanjiku);
  const f1 = await balance(request, faith);
  const e1 = await balance(request, esther);
  expect(w1.commission - w0.commission).toBe(1100 + 650 + 475);
  expect(f1.commission - f0.commission).toBe(350 + 150);
  expect(e1.commission - e0.commission).toBe(475);
  expect(w1.unpaid - w0.unpaid).toBe(2225);

  // a part payment: unpaid = earned − paid
  await api.post(`${REST}/staff_payouts`, { data: { staff_id: wanjiku, kind: 'payout', amount: 1000, method: 'cash' } });
  const w2 = await balance(request, wanjiku);
  expect(w2.paid - w1.paid).toBe(1000);
  expect(w2.unpaid).toBe(w1.unpaid - 1000);
  expect(w2.earned).toBe(w1.earned);

  // void job 2: its pay is taken back from both people, the others stay
  const v = await request.post(`${API}/void_sale`, { headers: { 'x-staff-token': tok }, data: { p_sale_id: j2.saleId, p_reason: 'test' } });
  expect(v.ok(), await v.text()).toBeTruthy();
  {
    const w3 = await balance(request, wanjiku);
    const f3 = await balance(request, faith);
    expect(w2.commission - w3.commission).toBe(650);
    expect(f1.commission - f3.commission).toBe(150);
    expect(w3.unpaid).toBe(w2.unpaid - 650);
  }
});
