import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io as connect } from 'socket.io-client';
import { createAdapter } from '@socket.io/redis-adapter';
import * as Y from 'yjs';
import mongoose from 'mongoose';
import { attachRealtime } from '../src/realtime/socket.js';
import { DocManager } from '../src/realtime/docManager.js';
import { signAccessToken } from '../src/services/tokens.js';
import { memoryDocStore, redisClientOrNull } from './helpers.js';

// Two server instances behind (imaginary) load balancing, connected through Redis.
const rooms = {
  async getRoom(roomId) {
    return { roomId, language: 'javascript', canAccess: () => true };
  },
  async setLanguage() {
    return true;
  },
  async saveMessage() {
    return {};
  },
};

let redis;
const servers = [];
const clients = [];
const redisClients = [];

async function startInstance() {
  const pub = redis.duplicate();
  const sub = redis.duplicate();
  redisClients.push(pub, sub);
  const docs = new DocManager({ store: memoryDocStore() });
  const server = http.createServer();
  const io = attachRealtime(server, { docs, rooms, adapter: createAdapter(pub, sub) });
  await new Promise((r) => server.listen(0, r));
  servers.push({ server, io, docs });
  return { url: `http://127.0.0.1:${server.address().port}`, docs };
}

beforeAll(async () => {
  redis = await redisClientOrNull();
});

afterAll(async () => {
  clients.forEach((c) => c.disconnect());
  for (const { io, docs } of servers) {
    await docs.close();
    await new Promise((r) => io.close(r));
  }
  redisClients.forEach((c) => c.disconnect());
  redis?.disconnect();
});

describe('multi-instance sync over Redis', () => {
  it('delivers edits between clients connected to different server instances', async (ctx) => {
    if (!redis) return ctx.skip();
    const one = await startInstance();
    const two = await startInstance();
    const user = { _id: new mongoose.Types.ObjectId(), name: 'Alice' };
    const mk = (url) => {
      const c = connect(url, { auth: { token: signAccessToken(user) }, transports: ['websocket'], forceNew: true });
      clients.push(c);
      return c;
    };
    const a = mk(one.url);
    const b = mk(two.url);
    const roomId = `cluster-${Date.now()}`;
    await new Promise((r) => a.emit('room:join', roomId, r));
    await new Promise((r) => b.emit('room:join', roomId, r));
    await new Promise((r) => setTimeout(r, 100)); // let the Redis subscriptions settle

    const docB = new Y.Doc();
    const got = new Promise((resolve) =>
      b.on('yjs:update', ({ update }) => {
        Y.applyUpdate(docB, new Uint8Array(update));
        resolve();
      }),
    );
    const docA = new Y.Doc();
    docA.on('update', (update) => a.emit('yjs:update', { roomId, update }));
    docA.getText('code').insert(0, 'int main() {}');
    await got;

    expect(docB.getText('code').toString()).toBe('int main() {}');
    // Instance two's in-memory doc was updated by serverSideEmit, not only its client.
    await new Promise((r) => setTimeout(r, 100));
    expect(two.docs.getText(roomId)).toBe('int main() {}');
  });
});
