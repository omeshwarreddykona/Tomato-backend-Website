import { z } from 'zod';
import { Restaurant } from '../models/index.js';
import { point } from '../utils/http.js';

export const create = async (req, res) => {
    const b = z.object({ name: z.string().min(1), location: point,
      menu: z.array(z.object({ itemId: z.string(), name: z.string(), price: z.number().int().positive() })).min(1).max(200)
    }).parse(req.body);
    res.status(201).json(await Restaurant.create({ ...b, ownerId: req.user.id }));
  };

export const list = async (req, res) => res.json(await Restaurant.find().limit(50).lean());
