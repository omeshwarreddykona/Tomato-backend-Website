import crypto from 'node:crypto';
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const SECRET = process.env.WEBHOOK_SECRET || 'whsec_aiopen_r2_test';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Cap requests in flight so one machine does not open hundreds of connections at once
const MAX = Number(process.env.SIM_CONNECTIONS || 60), waiting = [];
let inFlight = 0, retries = 0;
async function limited(fn) {
  if (inFlight < MAX) inFlight++;
  else await new Promise(resolve => waiting.push(resolve));
  try { return await fn(); }
  finally { const next = waiting.shift(); if (next) next(); else inFlight--; }
}

// Retries are safe here: orders keep one Idempotency-Key and payments keep one event id
async function api(path, token, body, headers = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const out = await limited(async () => {
        const res = await fetch(BASE + path, { method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(20_000),
          headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }), ...headers },
          body: typeof body === 'string' ? body : JSON.stringify(body) });
        return { ok: res.ok, status: res.status, data: await res.json().catch(() => null) };
      });
      if (![502, 503, 504].includes(out.status) || attempt === 4) return out;
    } catch (e) {
      if (attempt === 4) return { ok: false, status: 0, data: null };
    }
    retries++;
    await sleep(500 * attempt);
  }
}

export async function run({ orders = 200, riders = 100, timeout = 180_000 } = {}) {
  const near = { lat: 17.385, lng: 78.4867 };
  const { data: a } = await api('/api/eval/actors', null, { riders, restaurants: 10, customers: 20, near, rider_capacity: 2 });
  const winners = new Map(), violations = [], delivered = new Set(), mine = new Set();
  // Riders can also pick up orders left over from earlier runs, so count only this run's orders
  const count = () => [...mine].filter(id => delivered.has(id)).length;
  let done = false;

  const riderLoops = a.riders.map(async r => {
    const active = new Map(); // orderId -> ticks until delivery
    let lastPing = 0;
    while (!done) {
      if (Date.now() - lastPing >= 5000) {
        lastPing = Date.now();
        await api(`/api/riders/${r.id}/location`, r.token, { lat: near.lat + Math.random() / 500, lng: near.lng + Math.random() / 500 });
      }
      for (const [id, ticks] of active) {
        if (ticks > 0) { active.set(id, ticks - 1); continue; }
        await api(`/api/orders/${id}/status`, r.token, { status: 'PICKED_UP' });
        if ((await api(`/api/orders/${id}/status`, r.token, { status: 'DELIVERED' })).ok) { delivered.add(id); active.delete(id); }
      }
      const { data } = await api(`/api/riders/${r.id}/offers`, r.token);
      for (const o of data?.offers ?? []) {
        const res = await api(`/api/riders/${r.id}/offers/${o.offer_id}/accept`, r.token, {});
        if (!res.ok) continue;
        if (winners.has(o.order_id) && winners.get(o.order_id) !== r.id) violations.push(`double ${o.order_id}`);
        winners.set(o.order_id, r.id);
        active.set(o.order_id, 3);
        if (active.size > r.capacity) violations.push(`capacity ${r.id}`);
      }
      await sleep(1000);
    }
  });

  const started = Date.now();
  const progress = setInterval(() => console.log(`${Math.round((Date.now() - started) / 1000)}s: ${mine.size} created, ${count()} delivered, ${retries} retries`), 10_000);
  await Promise.all(Array.from({ length: orders }, async (_, i) => {
    const c = a.customers[i % a.customers.length], shop = a.restaurants[i % a.restaurants.length];
    const { data: o } = await api('/api/orders', c.token, { restaurant_id: shop.id, items: [{ item_id: '1', qty: 1 }], dropoff: near },
      { 'idempotency-key': crypto.randomUUID() });
    if (!o?.id) return; // creation failed after all retries; shows up as not delivered
    mine.add(o.id);
    const raw = JSON.stringify({ id: crypto.randomUUID(), type: 'payment.succeeded', data: { order_id: o.id, amount: o.total } });
    const t = Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
    await api('/api/payments/webhook', null, raw, { 'x-signature': `t=${t},v1=${v1}` });
    for (const status of ['ACCEPTED', 'READY']) await api(`/api/orders/${o.id}/status`, shop.token, { status });
  }));

  const end = Date.now() + timeout;
  while (count() < orders && Date.now() < end) await sleep(1000);
  done = true;
  clearInterval(progress);
  await Promise.all(riderLoops);
  return { orders, delivered: count(), leftovers: delivered.size - count(), violations, retries, seconds: Math.round((Date.now() - started) / 1000) };
}

if (process.argv[1]?.endsWith('simulate.js')) console.log(await run());