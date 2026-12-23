import { z } from 'zod';
import { Order } from '../models/index.js';
import { answer } from '../services/support.js';
import { fail, oid, viewable, snapshot } from '../utils/http.js';

export const ask = async (req, res) => {
    const b = z.object({ question: z.string().min(2).max(500), order_id: oid.optional() }).parse(req.body);
    const orderId = b.order_id ?? (await Order.findOne({ customerId: req.user.id }).sort({ _id: -1 }))?.id;
    if (!orderId) throw fail(404, 'You have no orders');
    res.json(await answer(b.question, async () => {
      const order = await viewable(orderId, req.user);
      return { order, eta: (await snapshot(order)).etaMinutes };
    }));
  };
