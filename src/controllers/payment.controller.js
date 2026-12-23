import { z } from 'zod';
import { Order, PaymentEvent } from '../models/index.js';
import { tx } from '../services/dispatch.js';
import { verifyWebhook } from '../utils/logic.js';
import { fail, oid } from '../utils/http.js';

export const webhook = async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !verifyWebhook(req.body.toString(), req.get('x-signature'), process.env.WEBHOOK_SECRET))
      throw fail(401, 'Bad or stale signature');
    const e = z.object({ id: z.string(), type: z.string(), data: z.object({ order_id: oid, amount: z.number() }) })
      .parse(JSON.parse(req.body));
    if (e.type !== 'payment.succeeded') return res.json({ ignored: true });
    const { order_id: orderId, amount } = e.data;
    try {
      await tx(async session => {
        await PaymentEvent.create([{ eventId: e.id, orderId, amount }], { session });
        const o = await Order.findById(orderId).session(session);
        if (!o || o.total !== amount) throw fail(422, 'Order or amount mismatch');
        o.paymentStatus = o.status === 'CANCELLED' ? 'REFUND_DUE' : 'PAID';
        await o.save({ session });
      });
    } catch (err) {
      if (err.code !== 11000) throw err;
      return res.json({ received: true, duplicate: true });
    }
    res.json({ received: true });
  };
