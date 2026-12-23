import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { Restaurant, Order } from '../models/index.js';
import { redis } from '../services/dispatch.js';
import { etaMinutes } from '../utils/logic.js';

export const fail = (status, message) => Object.assign(new Error(message), { status });
export const oid = z.string().regex(/^[a-f\d]{24}$/i);
export const lng = z.number().min(-180).max(180), lat = z.number().min(-85).max(85);
export const point = z.union([z.tuple([lng, lat]), z.object({ lat, lng }).transform(p => [p.lng, p.lat])]);

export const token = u => jwt.sign({ id: String(u._id), role: u.role }, process.env.JWT_SECRET, { expiresIn: '1d' });

export async function viewable(orderId, user) {
  const o = await Order.findById(oid.parse(orderId)).lean();
  if (!o) throw fail(404, 'Order not found');
  const ok = user.role === 'admin' || String(o.customerId) === user.id || String(o.riderId) === user.id ||
    (user.role === 'restaurant' && await Restaurant.exists({ _id: o.restaurantId, ownerId: user.id }));
  if (!ok) throw fail(403, 'Forbidden');
  return o;
}

export const snapshot = async o => {
    const [pos] = o.riderId ? await redis.geopos('riders:geo', String(o.riderId)) : [null];
    const at = pos?.map(Number);
    const eta = at && ['READY', 'PICKED_UP'].includes(o.status)
      ? etaMinutes(...(o.status === 'READY' ? [at, o.pickup, o.dropoff] : [at, o.dropoff])) : null;
    return { status: o.status, location: at ? { lat: at[1], lng: at[0] } : null, etaMinutes: eta };
  };
