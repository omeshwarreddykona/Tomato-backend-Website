import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import swagger from 'swagger-ui-express';
import { spec } from './config/docs.js';
import { router } from './routes/index.js';
import * as payment from './controllers/payment.controller.js';
import { errorHandler } from './middleware/error.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(helmet(), cors());
  app.get('/', (req, res) => res.redirect('/docs'));
  app.get('/health', (req, res) => res.json({ ok: true }));
  app.use('/docs', swagger.serve, swagger.setup(spec));
  // Raw body is needed for the signature, so this comes before the JSON parser
  app.post('/api/payments/webhook', express.raw({ type: '*/*' }), payment.webhook);
  app.use(express.json({ limit: '20kb' }));
  app.use('/api', router);
  app.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } }));
  app.use(errorHandler);
  return app;
}
