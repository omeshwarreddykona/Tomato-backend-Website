import { Order } from '../models/index.js';
import { delayReason } from '../utils/logic.js';

export const delays = async (req, res) => {
    const orders = await Order.find().sort({ _id: -1 }).limit(500).lean();
    res.json(orders.map(o => ({ order_id: o._id, status: o.status, reason: delayReason(o) })));
  };

export const stats = async (req, res) =>
    res.json(await Order.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]));
