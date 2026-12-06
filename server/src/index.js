import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import Redis from 'ioredis';
import { createAdapter } from '@socket.io/redis-adapter';
import { config } from './config.js';
import { createApp } from './app.js';
import { DocManager } from './realtime/docManager.js';
import { attachRealtime } from './realtime/socket.js';
import { mongoDocStore, mongoRoomStore } from './realtime/stores.js';
import { createRateLimiter } from './services/rateLimiter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  await mongoose.connect(config.mongoUrl, { dbName: config.mongoDbName });
  console.log('MongoDB connected');

  let redis = null;
  let adapter;
  if (config.redisUrl) {
    redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 3 });
    const pub = redis.duplicate();
    const sub = redis.duplicate();
    // Own channel prefix so several apps can share one Redis without cross-talk.
    adapter = createAdapter(pub, sub, { key: 'codesync' });
    console.log('Redis connected — Socket.io Redis adapter enabled');
  } else {
    console.warn('REDIS_URL not set — running single-instance with in-memory rate limiting');
  }

  const docs = new DocManager({ store: mongoDocStore, saveDebounceMs: config.docSaveDebounceMs });
  const limiter = createRateLimiter({
    redis,
    max: config.execRateLimit.max,
    windowSec: config.execRateLimit.windowSec,
    prefix: 'codesync:rl:exec',
  });

  const app = createApp({ docs, limiter, clientDist: path.resolve(__dirname, '../../client/dist') });
  const server = http.createServer(app);
  attachRealtime(server, {
    docs,
    rooms: mongoRoomStore,
    adapter,
    corsOrigin: config.isProd ? undefined : config.clientOrigin,
  });

  server.listen(config.port, () => console.log(`CodeSync listening on :${config.port}`));

  // Save every open document before the process exits (deploys, restarts).
  const shutdown = async (signal) => {
    console.log(`${signal} received, saving open documents...`);
    server.close();
    await docs.close();
    await mongoose.disconnect();
    redis?.disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error('Failed to start server', err);
  process.exit(1);
});
