import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../src/app.js';
import { createRateLimiter } from '../src/services/rateLimiter.js';
import { mongoAvailable } from './helpers.js';

// Needs a MongoDB at MONGO_URL (CI runs one as a service container). Skipped otherwise.
const hasMongo = await mongoAvailable();

describe.skipIf(!hasMongo)('REST API (MongoDB)', () => {
  let app;
  const fakeRun = async ({ code }) => ({ status: 'Accepted', stdout: `ran ${code.length} chars`, stderr: '' });

  beforeAll(async () => {
    app = createApp({ limiter: createRateLimiter({ max: 2, windowSec: 60 }), run: fakeRun });
  });
  beforeEach(async () => {
    await mongoose.connection.db.dropDatabase();
    await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
  });
  afterAll(async () => {
    await mongoose.connection.db?.dropDatabase();
    await mongoose.disconnect();
  });

  async function register(name = 'Alice', email = 'alice@test.dev') {
    const res = await request(app).post('/api/auth/register').send({ name, email, password: 'password123' });
    expect(res.status).toBe(201);
    return { token: res.body.accessToken, user: res.body.user, cookie: res.headers['set-cookie'] };
  }

  describe('auth', () => {
    it('registers, logs in and returns the current user', async () => {
      const { token } = await register();
      const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
      expect(me.body.user).toMatchObject({ name: 'Alice', email: 'alice@test.dev' });

      const login = await request(app).post('/api/auth/login').send({ email: 'ALICE@test.dev', password: 'password123' });
      expect(login.status).toBe(200);
      expect(login.body.accessToken).toBeTruthy();
    });

    it('rejects duplicate emails, bad passwords and invalid input', async () => {
      await register();
      expect((await request(app).post('/api/auth/register').send({ name: 'A2', email: 'alice@test.dev', password: 'password123' })).status).toBe(409);
      expect((await request(app).post('/api/auth/login').send({ email: 'alice@test.dev', password: 'wrong' })).status).toBe(401);
      const bad = await request(app).post('/api/auth/register').send({ name: 'x', email: 'nope', password: '1' });
      expect(bad.status).toBe(400);
      expect(bad.body.details.length).toBeGreaterThan(0);
    });

    it('rotates the refresh cookie and revokes it on logout', async () => {
      const { token, cookie } = await register();
      const refreshed = await request(app).post('/api/auth/refresh').set('Cookie', cookie);
      expect(refreshed.status).toBe(200);
      expect(refreshed.body.accessToken).toBeTruthy();

      await request(app).post('/api/auth/logout').set('Authorization', `Bearer ${token}`).expect(204);
      expect((await request(app).post('/api/auth/refresh').set('Cookie', cookie)).status).toBe(401);
    });
  });

  describe('rooms', () => {
    it('creates a room and lists it for the owner', async () => {
      const { token } = await register();
      const created = await request(app)
        .post('/api/rooms')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Interview prep', language: 'cpp' });
      expect(created.status).toBe(201);
      expect(created.body.room.roomId).toMatch(/^[a-z0-9]{10}$/);

      const list = await request(app).get('/api/rooms').set('Authorization', `Bearer ${token}`);
      expect(list.body.rooms.map((r) => r.name)).toEqual(['Interview prep']);
    });

    it('enforces private-room membership and owner-only settings', async () => {
      const alice = await register();
      const bob = await register('Bob', 'bob@test.dev');
      const { body } = await request(app)
        .post('/api/rooms')
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ name: 'Secret', visibility: 'private' });
      const id = body.room.roomId;

      expect((await request(app).get(`/api/rooms/${id}`).set('Authorization', `Bearer ${bob.token}`)).status).toBe(403);
      expect((await request(app).patch(`/api/rooms/${id}`).set('Authorization', `Bearer ${bob.token}`).send({ name: 'x' })).status).toBe(403);

      const added = await request(app)
        .post(`/api/rooms/${id}/members`)
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ email: 'bob@test.dev' });
      expect(added.body.room.members.map((m) => m.email)).toEqual(['bob@test.dev']);

      const view = await request(app).get(`/api/rooms/${id}`).set('Authorization', `Bearer ${bob.token}`);
      expect(view.status).toBe(200);
      expect(view.body.room.owner.name).toBe('Alice');
    });
  });

  describe('code execution', () => {
    it('runs code and rate-limits per user', async () => {
      const { token } = await register();
      const run = () => request(app).post('/api/execute').set('Authorization', `Bearer ${token}`).send({ language: 'python', code: 'print(1)' });
      expect((await run()).body.result.stdout).toBe('ran 8 chars');
      expect((await run()).status).toBe(200);
      const limited = await run();
      expect(limited.status).toBe(429);
      expect(limited.headers['retry-after']).toBeTruthy();
    });

    it('requires authentication', async () => {
      expect((await request(app).post('/api/execute').send({ language: 'python', code: '' })).status).toBe(401);
    });
  });
});
