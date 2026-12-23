import dns from 'node:dns';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { startWorker } from './services/dispatch.js';

dns.setServers(['8.8.8.8', '1.1.1.1']); // some networks fail Atlas SRV lookups

for (const k of ['MONGO_URI', 'REDIS_URL', 'JWT_SECRET', 'WEBHOOK_SECRET'])
  if (!process.env[k]) throw new Error(`Missing ${k}`);

await mongoose.connect(process.env.MONGO_URI, { maxPoolSize: 50 });
await Promise.all(Object.values(mongoose.models).map(m => m.init())); // unique indexes before traffic
if (process.env.RUN_WORKER !== 'false') await startWorker(); // false = API-only instance
createApp().listen(process.env.PORT || 3000, () => console.log('Tomato API running'));
