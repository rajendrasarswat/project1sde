import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { User } from '../models/User.js';
import { HttpError, requireAuth, validateBody } from '../middleware/index.js';
import {
  REFRESH_COOKIE,
  refreshCookieOptions,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from '../services/tokens.js';

const registerSchema = z.object({
  name: z.string().trim().min(2).max(60),
  email: z.string().trim().email(),
  password: z.string().min(8).max(100),
});

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

function issueSession(res, user) {
  res.cookie(REFRESH_COOKIE, signRefreshToken(user), refreshCookieOptions());
  return { user: user.toPublic(), accessToken: signAccessToken(user) };
}

export function authRouter() {
  const router = Router();

  router.post('/register', validateBody(registerSchema), async (req, res) => {
    const { name, email, password } = req.body;
    const exists = await User.exists({ email: email.toLowerCase() });
    if (exists) throw new HttpError(409, 'An account with this email already exists');
    const user = await User.create({ name, email, passwordHash: await bcrypt.hash(password, 10) });
    res.status(201).json(issueSession(res, user));
  });

  router.post('/login', validateBody(loginSchema), async (req, res) => {
    const user = await User.findOne({ email: req.body.email.toLowerCase() });
    const ok = user && (await bcrypt.compare(req.body.password, user.passwordHash));
    if (!ok) throw new HttpError(401, 'Invalid email or password');
    res.json(issueSession(res, user));
  });

  // Rotates the refresh cookie and returns a fresh access token.
  router.post('/refresh', async (req, res) => {
    const token = req.cookies?.[REFRESH_COOKIE];
    if (!token) throw new HttpError(401, 'No session');
    let payload;
    try {
      payload = verifyRefreshToken(token);
    } catch {
      throw new HttpError(401, 'Session expired');
    }
    const user = await User.findById(payload.sub);
    if (!user || user.tokenVersion !== payload.v) throw new HttpError(401, 'Session revoked');
    res.json(issueSession(res, user));
  });

  router.post('/logout', requireAuth, async (req, res) => {
    await User.updateOne({ _id: req.user.id }, { $inc: { tokenVersion: 1 } });
    res.clearCookie(REFRESH_COOKIE, { ...refreshCookieOptions(), maxAge: undefined });
    res.status(204).end();
  });

  router.get('/me', requireAuth, async (req, res) => {
    const user = await User.findById(req.user.id);
    if (!user) throw new HttpError(404, 'User not found');
    res.json({ user: user.toPublic() });
  });

  return router;
}
