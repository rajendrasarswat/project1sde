import mongoose from 'mongoose';
import Redis from 'ioredis';

/** True when a MongoDB is reachable at MONGO_URL (CI provides one as a service container). */
export async function mongoAvailable() {
  if (!process.env.MONGO_URL) return false;
  try {
    await mongoose.connect(process.env.MONGO_URL, { serverSelectionTimeoutMS: 2000 });
    return true;
  } catch {
    return false;
  }
}

export async function redisClientOrNull() {
  const url = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
  const client = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => null });
  client.on('error', () => {});
  try {
    await client.connect();
    await client.ping();
    return client;
  } catch {
    client.disconnect();
    return null;
  }
}

/** Store that keeps Yjs states in memory — lets the realtime layer be tested without MongoDB. */
export function memoryDocStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    saves: 0,
    async load(roomId) {
      return data.get(roomId) ?? null;
    },
    async save(roomId, state) {
      this.saves += 1;
      data.set(roomId, state);
    },
  };
}
