import { z } from 'zod';

export const errorHandler = (err, req, res, next) => {
    const status = err instanceof z.ZodError ? 400 : err.code === 11000 ? 409 : err.status ?? 500;
    if (status === 500) console.error(err);
    const code = { 400: 'BAD_REQUEST', 401: 'UNAUTHORIZED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT', 422: 'UNPROCESSABLE' }[status] ?? 'ERROR';
    const message = status === 500 ? 'Internal error' : err instanceof z.ZodError
      ? err.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') : err.message;
    res.status(status).json({ error: { code, message } });
  };
