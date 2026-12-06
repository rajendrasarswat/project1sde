import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRateLimiter } from '../src/services/rateLimiter.js';
import { runCode, ExecutionError } from '../src/services/judge0.js';
import { redisClientOrNull } from './helpers.js';

describe('rate limiter (in-memory)', () => {
  it('allows `max` hits per window then blocks', async () => {
    const limiter = createRateLimiter({ max: 3, windowSec: 60 });
    const results = [];
    for (let i = 0; i < 5; i += 1) results.push((await limiter.consume('u1')).allowed);
    expect(results).toEqual([true, true, true, false, false]);
    expect((await limiter.consume('u2')).allowed).toBe(true);
  });
});

let redis;
beforeAll(async () => {
  redis = await redisClientOrNull();
});
afterAll(() => redis?.disconnect());

describe('rate limiter (Redis, shared across instances)', () => {
  it('counts hits from two limiter instances against one budget', async (ctx) => {
    if (!redis) return ctx.skip();
    const prefix = `test-rl-${Date.now()}`;
    const instanceA = createRateLimiter({ redis, max: 4, windowSec: 5, prefix });
    const instanceB = createRateLimiter({ redis, max: 4, windowSec: 5, prefix });
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => (i % 2 ? instanceA : instanceB).consume('user')),
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(4);
    expect(await redis.ttl(`${prefix}:user`)).toBeGreaterThan(0);
  });
});

describe('Judge0 runner', () => {
  const judge0 = { url: 'https://judge0.test', apiKey: 'k', apiHost: 'h' };
  const b64 = (s) => Buffer.from(s).toString('base64');

  it('sends base64 source with the right language id and decodes the result', async () => {
    let sent;
    const fetchImpl = async (url, init) => {
      sent = { url, init, body: JSON.parse(init.body) };
      return new Response(
        JSON.stringify({ status: { description: 'Accepted' }, stdout: b64('42\n'), stderr: null, time: '0.01', memory: 3000 }),
        { status: 200 },
      );
    };
    const result = await runCode({ language: 'python', code: 'print(42)' }, { fetchImpl, judge0 });
    expect(sent.url).toBe('https://judge0.test/submissions?base64_encoded=true&wait=true');
    expect(sent.body.language_id).toBe(71);
    expect(Buffer.from(sent.body.source_code, 'base64').toString()).toBe('print(42)');
    expect(sent.init.headers['X-RapidAPI-Key']).toBe('k');
    expect(result).toEqual({ status: 'Accepted', stdout: '42\n', stderr: '', compileOutput: '', time: 0.01, memoryKb: 3000 });
  });

  it('maps upstream rate limiting to a 429', async () => {
    const fetchImpl = async () => new Response('', { status: 429 });
    await expect(runCode({ language: 'cpp', code: '' }, { fetchImpl, judge0 })).rejects.toMatchObject({ status: 429 });
  });

  it('rejects unsupported languages', async () => {
    await expect(runCode({ language: 'cobol', code: '' }, { judge0 })).rejects.toBeInstanceOf(ExecutionError);
  });
});
