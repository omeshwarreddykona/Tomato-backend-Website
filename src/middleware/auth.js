import jwt from 'jsonwebtoken';
import { fail } from '../utils/http.js';

export const auth = (...roles) => (req, res, next) => {
  try { req.user = jwt.verify(req.headers.authorization?.split(' ')[1] ?? req.query.token, process.env.JWT_SECRET); }
  catch { throw fail(401, 'Login required'); }
  if (roles.length && !roles.includes(req.user.role)) throw fail(403, 'Forbidden');
  next();
};
export const self = (req, res, next) => {
  if (req.params.id !== req.user.id) throw fail(403, 'Forbidden');
  next();
};
