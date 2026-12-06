/**
 * Fixed-window rate limiter.
 * Uses Redis (INCR + EXPIRE in one MULTI) when a client is given, so the limit is shared
 * by every server instance; falls back to an in-process Map for local development.
 */
export function createRateLimiter({ redis, max, windowSec, prefix = 'rl' }) {
  const memory = new Map();

  async function hitRedis(key) {
    const results = await redis.multi().incr(key).expire(key, windowSec, 'NX').ttl(key).exec();
    const count = results[0][1];
    const ttl = results[2][1];
    return { count, resetInSec: ttl > 0 ? ttl : windowSec };
  }

  function hitMemory(key) {
    const now = Date.now();
    const entry = memory.get(key);
    if (!entry || entry.resetAt <= now) {
      memory.set(key, { count: 1, resetAt: now + windowSec * 1000 });
      return { count: 1, resetInSec: windowSec };
    }
    entry.count += 1;
    return { count: entry.count, resetInSec: Math.ceil((entry.resetAt - now) / 1000) };
  }

  return {
    async consume(id) {
      const key = `${prefix}:${id}`;
      const { count, resetInSec } = redis ? await hitRedis(key) : hitMemory(key);
      return {
        allowed: count <= max,
        remaining: Math.max(0, max - count),
        resetInSec,
      };
    },
  };
}
