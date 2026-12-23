// End-to-end check of every requirement: node --env-file=.env scripts/verify.js
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import dns from 'node:dns';
dns.setServers(['8.8.8.8', '1.1.1.1']);
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const SECRET = 'whsec_aiopen_r2_test';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const uid = () => crypto.randomUUID();
const call = async (path, token, body, headers = {}) => {
  const r = await fetch(BASE + path, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }), ...headers } });
  return { s: r.status, d: await r.json().catch(() => null) };
};
let failed = 0;
const check = (name, ok) => { console.log(ok ? 'PASS' : 'FAIL', name); if (!ok) failed++; };

async function world(riders) {
  const near = { lat: 5 + Math.random() * 40, lng: 60 + Math.random() * 60 }; // isolated area per test
  const { d } = await call('/api/eval/actors', null, { riders, restaurants: 1, customers: 1, near, rider_capacity: 2 });
  const [c] = d.customers, [shop] = d.restaurants;
  const at = (km = 0) => ({ lat: near.lat + km / 111, lng: near.lng });
  const ping = (r, km) => call(`/api/riders/${r.id}/location`, r.token, at(km));
  const body = { restaurant_id: shop.id, items: [{ item_id: '1', qty: 1 }], dropoff: at(1) };
  const create = () => call('/api/orders', c.token, body, { 'idempotency-key': uid() });
  const status = (id, s, t = shop.token) => call(`/api/orders/${id}/status`, t, { status: s });
  const hook = (event, t = Math.floor(Date.now() / 1000), sig) => call('/api/payments/webhook', null, event,
    { 'x-signature': `t=${t},v1=${sig ?? crypto.createHmac('sha256', SECRET).update(`${t}.${JSON.stringify(event)}`).digest('hex')}` });
  const event = o => ({ id: uid(), type: 'payment.succeeded', data: { order_id: o.id, amount: o.total } });
  const ready = async () => {
    const { d: o } = await create();
    await hook(event(o)); await status(o.id, 'ACCEPTED'); await status(o.id, 'READY');
    return o;
  };
  const offers = async r => (await call(`/api/riders/${r.id}/offers`, r.token)).d.offers;
  const waitOffers = async (r, n = 1, secs = 25) => {
    let list = [];
    for (let i = 0; i < secs && list.length < n; i++) { await sleep(1000); list = await offers(r); }
    return list;
  };
  const accept = (r, o) => call(`/api/riders/${r.id}/offers/${o.offer_id}/accept`, r.token, {});
  return { c, shop, riders: d.riders, ping, body, create, status, hook, event, ready, offers, waitOffers, accept };
}

// Offline detection starts first, because it needs over 60 s of silence
const silent = await world(1);
await silent.ping(silent.riders[0]);
const silentSince = Date.now();

console.log('--- M1 auth, roles, errors, docs');
const w = await world(1), [rider] = w.riders;
const email = `${uid()}@t.com`, creds = { email, password: 'password123' };
check('register', (await call('/api/auth/register', null, { ...creds, role: 'customer' })).s === 201);
check('login', !!(await call('/api/auth/login', null, creds)).d.token);
check('admin cannot self-register', (await call('/api/auth/register', null, { ...creds, email: 'x' + email, role: 'admin' })).s === 400);
check('missing token 401', (await call('/api/orders', null, w.body)).s === 401);
check('wrong role 403', (await call('/api/orders', rider.token, w.body)).s === 403);
const bad = await call('/api/orders', w.c.token, { items: 5 }, { 'idempotency-key': uid() });
check('invalid input 400', bad.s === 400 && !!bad.d.error.code);
check('unknown route uses same error format', (await call('/api/nothing')).d?.error?.code === 'NOT_FOUND');
check('OpenAPI docs', (await fetch(`${BASE}/docs/`)).ok);

console.log('--- M2 state machine, M6 payments');
const key = { 'idempotency-key': uid() };
const one = (await call('/api/orders', w.c.token, w.body, key)).d;
check('order has id, status, total', !!one.id && one.status === 'PLACED' && one.total > 0);
check('same key returns same order', (await call('/api/orders', w.c.token, w.body, key)).d.id === one.id);
check('same key, different body 409', (await call('/api/orders', w.c.token, { ...w.body, items: [{ item_id: '2', qty: 1 }] }, key)).s === 409);
check('get order', (await call(`/api/orders/${one.id}`, w.c.token)).d.id === one.id);
check('no accept before payment', (await w.status(one.id, 'ACCEPTED')).s === 409);
const ev = w.event(one), now = Math.floor(Date.now() / 1000);
check('forged webhook rejected', (await w.hook(ev, now, '00')).s === 401);
check('old signed webhook rejected', (await w.hook(ev, now - 3600)).s === 401);
check('signed webhook accepted', (await w.hook(ev)).s === 200);
check('replayed event changes nothing', (await w.hook(ev)).d.duplicate === true);
check('skipping states rejected', (await w.status(one.id, 'DELIVERED')).s === 409);
check('customer can cancel a placed order', (await w.status(one.id, 'CANCELLED', w.c.token)).s === 200);
check('cancelled order is final', (await w.status(one.id, 'ACCEPTED')).s === 409);

console.log('--- M4 dispatch, M5 tracking, M7 support');
await w.ping(rider, 2);
const orders = [await w.ready(), await w.ready(), await w.ready()];
await w.waitOffers(rider, 2);
await sleep(5000); await w.ping(rider, 2);
let list = await w.offers(rider);
check('capacity 2 is never exceeded', list.length === 2);
for (const o of list) check('rider accepts', (await w.accept(rider, o)).s === 200);
const first = list[0].order_id;
const stream = await fetch(`${BASE}/api/orders/${first}/track`, { headers: { authorization: `Bearer ${w.c.token}` } });
const reader = stream.body.getReader(), decoder = new TextDecoder();
let text = '';
const readUntil = async pattern => {
  const timer = setTimeout(() => reader.cancel(), 10_000);
  while (!pattern.test(text)) { const { value, done } = await reader.read(); if (done) break; text += decoder.decode(value); }
  clearTimeout(timer);
  return pattern.test(text);
};
check('tracking snapshot', await readUntil(/event: snapshot/));
await w.ping(rider, 3); await w.ping(rider, 0.1);
await readUntil(/event: location[\s\S]*event: location/);
const etas = [...text.matchAll(/"location".*?"etaMinutes":(\d+)/g)].map(m => m[1]);
check('location events with a changing ETA', new Set(etas).size > 1);
for (const q of ['Where is my order?', 'Why is it late?']) {
  const a = (await call('/api/support/ask', w.c.token, { question: q, order_id: first })).d;
  check(`support "${q}" uses real status (source: ${a.source}, reason: ${a.reason})`, a.status === 'READY' && !!a.reason);
  if (q.startsWith('Where')) check('AI model answered (needs GROQ_API_KEY)', a.source === 'ai');
}
await w.status(first, 'PICKED_UP', rider.token);
check('status pushed live', await readUntil(/event: status\ndata: \{"status":"PICKED_UP"/));
await w.status(first, 'DELIVERED', rider.token);
await w.ping(rider, 0.1);
check('freed capacity gets the waiting order', (await w.waitOffers(rider)).some(o => orders.some(x => x.id === o.order_id)));
await reader.cancel().catch(() => {});

const n = await world(2), [a, b] = n.riders;
await n.ping(a, 0.2); await n.ping(b, 3);
await n.ready();
const got = await n.waitOffers(a);
check('nearest rider is offered first', got.length === 1 && !(await n.offers(b)).length);
console.log('--- Bonus');
if (got[0]) await n.accept(a, got[0]);
await n.ping(a, 1.5); await n.ping(b, 0);
await n.ready();
check('batching (needs BATCHING=true)', (await n.waitOffers(a)).length === 1);

const s = await world(1);
for (let i = 0; i < 22; i++) await s.ready();
await s.ping(s.riders[0], 6.5);
check('surge widens the search radius', (await s.waitOffers(s.riders[0], 1, 30)).length > 0);

console.log('--- M3 offline detection');
await sleep(Math.max(0, 66_000 - (Date.now() - silentSince)));
await silent.ready();
check('rider silent for 60 s gets no offer', (await silent.waitOffers(silent.riders[0], 1, 8)).length === 0);

if (process.env.MONGO_URI) {
  console.log('--- admin');
  await mongoose.connect(process.env.MONGO_URI);
  await mongoose.connection.collection('users').updateOne({ email }, { $set: { role: 'admin' } });
  await mongoose.disconnect();
  const admin = (await call('/api/auth/login', null, creds)).d.token;
  const delays = await call('/api/admin/delays', admin);
  check('admin sees delay reasons', delays.s === 200 && !!delays.d[0]?.reason);
  check('admin stats', (await call('/api/admin/stats', admin)).s === 200);
}

let limited = false;
for (let i = 0; i < 25 && !limited; i++) limited = (await call('/api/auth/login', null, { email: 'no@t.com', password: 'password123' })).s === 429;
check('rate limiting', limited);
console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
process.exit(failed ? 1 : 0);
