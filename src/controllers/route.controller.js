import { Order } from '../models/index.js';
import { redis } from '../services/dispatch.js';
import { km, etaMinutes } from '../utils/logic.js';

// Shortest stop order for a rider's orders; each pickup comes before its drop-off.
// Exact search up to 4 orders, nearest next stop above that.
export function planRoute(start, orders) {
  const stops = orders.flatMap(o => {
    const drop = { type: 'DROPOFF', orderId: String(o._id), location: o.dropoff };
    return o.status === 'PICKED_UP' ? [drop]
      : [{ type: 'PICKUP', orderId: String(o._id), location: o.pickup }, { ...drop, needsPickup: true }];
  });
  let best = [], bestKm = Infinity;
  const walk = (at, left, path, total) => {
    if (total >= bestKm) return;
    if (!left.length) { best = path; bestKm = total; return; }
    let next = left.filter(s => !s.needsPickup || path.some(p => p.orderId === s.orderId));
    if (at && orders.length > 4) next = [next.reduce((a, b) => km(at, a.location) <= km(at, b.location) ? a : b)];
    for (const s of next) walk(s.location, left.filter(x => x !== s), [...path, s], total + (at ? km(at, s.location) : 0));
  };
  walk(start, stops, [], 0);
  return best.map(({ needsPickup, ...s }) => s);
}

export const route = async (req, res) => {
  const [position] = await redis.geopos('riders:geo', req.user.id);
  const start = position ? position.map(Number) : null;
  const orders = await Order.find({ riderId: req.user.id, status: { $in: ['READY', 'PICKED_UP'] } }).lean();
  const stops = planRoute(start, orders);
  const points = [...(start ? [start] : []), ...stops.map(s => s.location)];
  res.json({ stops, etaMinutes: points.length > 1 ? etaMinutes(...points) : 0 });
};
