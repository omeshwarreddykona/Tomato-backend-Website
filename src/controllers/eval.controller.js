import crypto from 'node:crypto';
import { z } from 'zod';
import { User, Restaurant, Rider } from '../models/index.js';
import { lng, lat, token } from '../utils/http.js';

export const actors = async (req, res) => {
    const n = z.number().int().min(0).max(500);
    const b = z.object({ riders: n, restaurants: n, customers: n, near: z.object({ lat, lng }), rider_capacity: z.number().int().min(1).max(10).default(2) }).parse(req.body);
    const make = async (role, count) => (await User.insertMany(Array.from({ length: count }, () =>
      ({ email: `${crypto.randomUUID()}@eval.test`, password: '!', role })))).map(u => ({ id: String(u._id), token: token(u) }));
    const riders = await make('rider', b.riders), restaurants = await make('restaurant', b.restaurants), customers = await make('customer', b.customers);
    await Rider.insertMany(riders.map(r => ({ _id: r.id, capacity: b.rider_capacity })));
    await Restaurant.insertMany(restaurants.map(r => ({ _id: r.id, ownerId: r.id, name: 'Eval', location: [b.near.lng, b.near.lat], openMenu: true })));
    res.json({ riders: riders.map(r => ({ ...r, capacity: b.rider_capacity })), restaurants, customers });
  };
