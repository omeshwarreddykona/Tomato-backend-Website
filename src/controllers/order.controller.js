import { Order, Offer } from '../models/index.js';
import { redis, tx, release } from '../services/dispatch.js';
import { etaMinutes } from '../utils/logic.js';
import { fail, oid, point } from '../utils/http.js';
import { publish as emit } from '../services/events.js';

export const location = async (req, res) => {
    const location = point.parse(req.body?.location ?? req.body);
    await redis.pipeline().geoadd('riders:geo', ...location, req.user.id)
      .zadd('riders:seen', Date.now(), req.user.id).exec();
    const active = await Order.find({ riderId: req.user.id, status: { $in: ['READY', 'PICKED_UP'] } }).lean();
    for (const o of active) {
      const path = o.status === 'READY' ? [location, o.pickup, o.dropoff] : [location, o.dropoff];
      emit(o._id, 'location', { location: { lat: location[1], lng: location[0] }, etaMinutes: etaMinutes(...path) });
    }
    res.sendStatus(204);
  };

export const offers = async (req, res) => {
    const list = await Offer.find({ riderId: req.user.id, status: 'PENDING', expiresAt: { $gt: new Date() } }).lean();
    res.json({ offers: list.map(o => ({ offer_id: o._id, order_id: o.orderId })) });
  };

export const respond = async (req, res) => {
    const _id = oid.parse(req.params.offerId), mine = { _id, riderId: req.user.id };
    if (req.params.action === 'reject') {
      if (!await release(mine, 'REJECTED')) throw fail(409, 'Offer no longer open');
      return res.json({ rejected: true });
    }
    if (req.params.action !== 'accept') throw fail(404, 'Unknown action');
    const done = await Offer.findOne({ ...mine, status: 'ACCEPTED' });
    if (done) return res.json(done); // safe retry

    const offer = await tx(async session => {
      const o = await Offer.findOneAndUpdate({ ...mine, status: 'PENDING', live: true, expiresAt: { $gt: new Date() } },
        { status: 'ACCEPTED' }, { session, returnDocument: 'after' });
      if (!o) throw fail(409, 'Offer expired or taken');
      const r = await Order.updateOne({ _id: o.orderId, status: 'READY', riderId: null },
        { riderId: req.user.id, assignedAt: new Date() }, { session });
      if (!r.modifiedCount) throw fail(409, 'Order unavailable');
      return o;
    });
    emit(offer.orderId, 'assigned', { riderId: req.user.id });
    res.json(offer);
  };