import { bus } from '../services/events.js';
import crypto from 'node:crypto';
import { z } from 'zod';
import { Restaurant, Rider, Order, Offer } from '../models/index.js';
import { queue, tx } from '../services/dispatch.js';
import { canMove, FLOW } from '../utils/logic.js';
import { fail, oid, point, viewable, snapshot } from '../utils/http.js';
import { publish as emit } from '../services/events.js';

export const create = async (req, res) => {
    const key = z.string().min(8).max(100).parse(req.get('idempotency-key'));
    const raw = req.body ?? {};
    const b = z.object({ restaurantId: oid, dropoff: point.optional(),
      items: z.array(z.object({ itemId: z.string(), qty: z.number().int().min(1).max(50) })).min(1).max(50)
    }).parse({
      restaurantId: raw.restaurantId ?? raw.restaurant_id,
      dropoff: raw.dropoff ?? raw.delivery_location,
      items: Array.isArray(raw.items) ? raw.items.map(i => {
        const id = i?.itemId ?? i?.item_id ?? i?.id ?? i?.name;
        return { itemId: id == null ? id : String(id), qty: i?.qty ?? i?.quantity ?? 1 };
      }) : raw.items
    });
    const bodyHash = crypto.createHash('sha256').update(JSON.stringify(b)).digest('hex');
    const same = { customerId: req.user.id, idemKey: key };
    const replay = o => {
      if (o.bodyHash !== bodyHash) throw fail(409, 'Key reused with a different request');
      res.status(200).json(o);
    };
    const old = await Order.findOne(same);
    if (old) return replay(old);

    const r = await Restaurant.findById(b.restaurantId).lean();
    if (!r) throw fail(404, 'Restaurant not found');
    const menu = new Map(r.menu.map(m => [m.itemId, m]));
    const items = b.items.map(({ itemId, qty }) => {
      const m = menu.get(itemId) ?? (r.openMenu && { name: itemId, price: 10000 });
      if (!m) throw fail(422, `Unknown item ${itemId}`);
      return { itemId, qty, name: m.name, price: m.price };
    });
    const total = items.reduce((s, i) => s + i.price * i.qty, 0);
    try {
      res.status(201).json(await Order.create({ ...same, bodyHash, items, total,
        restaurantId: r._id, pickup: r.location, dropoff: b.dropoff ?? r.location }));
    } catch (e) {
      if (e.code !== 11000) throw e;
      replay(await Order.findOne(same));
    }
  };

export const updateStatus = async (req, res) => {
    const { status } = z.object({ status: z.enum(['ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED']) }).parse(req.body);
    const o = await viewable(req.params.id, req.user);
    if (!canMove(o.status, status, req.user.role)) throw fail(FLOW[o.status]?.[status] ? 403 : 409, `Cannot move ${o.status} to ${status}`);
    if (status === 'ACCEPTED' && o.paymentStatus !== 'PAID') throw fail(409, 'Payment pending');

    const updated = await tx(async session => {
      const patch = { status, dispatchAt: new Date() };
      const stamp = { ACCEPTED: 'acceptedAt', READY: 'readyAt', PICKED_UP: 'pickedAt', DELIVERED: 'deliveredAt' }[status];
      if (stamp) patch[stamp] = new Date();
      if (status === 'CANCELLED' && o.paymentStatus === 'PAID') patch.paymentStatus = 'REFUND_DUE';
      const next = await Order.findOneAndUpdate(
        { _id: o._id, status: o.status, paymentStatus: o.paymentStatus, riderId: o.riderId },
        patch, { session, returnDocument: 'after' });
      if (!next) throw fail(409, 'Order changed, retry');
      if (status === 'DELIVERED' || status === 'CANCELLED') {
        const offer = await Offer.findOneAndUpdate({ orderId: o._id, live: true },
          { live: false, status: status === 'DELIVERED' ? 'COMPLETED' : 'CANCELLED' }, { session });
        if (offer) await Rider.updateOne({ _id: offer.riderId }, { $inc: { load: -1 } }, { session });
      }
      return next;
    });
    // The sweeper re-queues if this add is lost
    if (status === 'READY') await queue.add('dispatch', { orderId: String(o._id) });
    if (status === 'DELIVERED' || status === 'CANCELLED') queue.add('sweep', {}).catch(() => {});
    emit(o._id, 'status', { status });
    res.json(updated);
  };

export const get = async (req, res) => {
    const o = await viewable(req.params.id, req.user);
    res.json({ id: o._id, ...o });
  };

export const track = async (req, res) => {
    const id = String((await viewable(req.params.id, req.user))._id);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
    const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const listener = e => send(e.event, e.data);
    bus.on(id, listener);
    const beat = setInterval(() => res.write(': ping\n\n'), 15_000);
    req.on('close', () => { clearInterval(beat); bus.off(id, listener); });
    send('snapshot', await snapshot(await Order.findById(id).lean()));
  };