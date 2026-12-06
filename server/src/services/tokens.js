import jwt from 'jsonwebtoken';
import { config } from '../config.js';

export const REFRESH_COOKIE = 'cs_refresh';

export function signAccessToken(user) {
  return jwt.sign({ sub: user._id.toString(), name: user.name }, config.jwt.accessSecret, {
    expiresIn: config.jwt.accessTtl,
  });
}

export function signRefreshToken(user) {
  return jwt.sign({ sub: user._id.toString(), v: user.tokenVersion }, config.jwt.refreshSecret, {
    expiresIn: `${config.jwt.refreshTtlDays}d`,
  });
}

export function verifyAccessToken(token) {
  return jwt.verify(token, config.jwt.accessSecret);
}

export function verifyRefreshToken(token) {
  return jwt.verify(token, config.jwt.refreshSecret);
}

export function refreshCookieOptions() {
  return {
    httpOnly: true,
    secure: config.isProd,
    sameSite: 'lax',
    path: '/api/auth',
    maxAge: config.jwt.refreshTtlDays * 24 * 60 * 60 * 1000,
  };
}
