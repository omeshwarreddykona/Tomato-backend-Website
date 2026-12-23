import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { User, Rider } from '../models/index.js';
import { tx } from '../services/dispatch.js';
import { fail, token } from '../utils/http.js';

const creds = z.object({ email: z.string().email().toLowerCase(), password: z.string().min(8).max(72) });

export const register = async (req, res) => {
    const b = creds.extend({ role: z.enum(['customer', 'restaurant', 'rider']) }).parse(req.body);
    const password = await bcrypt.hash(b.password, 10);
    const user = await tx(async session => {
      const [u] = await User.create([{ ...b, password }], { session });
      if (b.role === 'rider') await Rider.create([{ _id: u._id }], { session });
      return u;
    });
    res.status(201).json({ id: user._id, token: token(user) });
  };

export const login = async (req, res) => {
    const b = creds.parse(req.body);
    const u = await User.findOne({ email: b.email });
    if (!u || !await bcrypt.compare(b.password, u.password)) throw fail(401, 'Invalid credentials');
    res.json({ id: u._id, token: token(u) });
  };
