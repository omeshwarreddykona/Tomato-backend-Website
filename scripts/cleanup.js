// Cancels unfinished orders left behind by eval test runs. Dry run unless --apply is given.
// Run only when no test is in progress.
import dns from 'node:dns';
import mongoose from 'mongoose';
import { Restaurant, Rider, Order, Offer } from '../src/models/index.js';

dns.setServers(['8.8.8.8', '1.1.1.1']); // same Atlas lookup workaround as server.js
await mongoose.connect(process.env.MONGO_URI);
const shops = await Restaurant.find({ name: 'Eval' }).distinct('_id');
const open = { restaurantId: { $in: shops }, status: { $nin: ['DELIVERED', 'CANCELLED'] } };
const ids = await Order.find(open).distinct('_id');
console.log(`${ids.length} unfinished eval orders`);

if (process.argv.includes('--apply')) {
  const offers = await Offer.find({ orderId: { $in: ids }, live: true }).lean();
  for (const o of offers) {
    await Offer.updateOne({ _id: o._id }, { live: false, status: 'CANCELLED' });
    await Rider.updateOne({ _id: o.riderId, load: { $gt: 0 } }, { $inc: { load: -1 } });
  }
  const r = await Order.updateMany({ _id: { $in: ids } }, { status: 'CANCELLED' });
  console.log(`cancelled ${r.modifiedCount} orders, closed ${offers.length} offers`);
} else console.log('Nothing changed. Add --apply to cancel them.');
await mongoose.disconnect();