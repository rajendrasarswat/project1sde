import { Router } from 'express';
import { z } from 'zod';
import { HttpError, requireAuth, validateBody } from '../middleware/index.js';
import { JUDGE0_LANGUAGE_IDS, runCode } from '../services/judge0.js';

const executeSchema = z.object({
  language: z.enum(Object.keys(JUDGE0_LANGUAGE_IDS)),
  code: z.string().max(50_000),
  stdin: z.string().max(10_000).optional().default(''),
});

export function executeRouter({ limiter, run = runCode }) {
  const router = Router();

  router.post('/', requireAuth, validateBody(executeSchema), async (req, res) => {
    const rate = await limiter.consume(req.user.id);
    res.set('X-RateLimit-Remaining', String(rate.remaining));
    if (!rate.allowed) {
      res.set('Retry-After', String(rate.resetInSec));
      throw new HttpError(429, `Too many runs. Try again in ${rate.resetInSec}s`);
    }
    const result = await run(req.body);
    res.json({ result });
  });

  return router;
}
