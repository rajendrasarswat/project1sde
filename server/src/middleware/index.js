import { ZodError } from 'zod';
import { verifyAccessToken } from '../services/tokens.js';

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

/** Requires a valid `Authorization: Bearer <access token>` header; sets req.user = { id, name }. */
export function requireAuth(req, _res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(new HttpError(401, 'Not authenticated'));
  try {
    const payload = verifyAccessToken(token);
    req.user = { id: payload.sub, name: payload.name };
    return next();
  } catch {
    return next(new HttpError(401, 'Session expired'));
  }
}

/** Parses req.body with a zod schema and replaces it with the parsed value. */
export const validateBody = (schema) => (req, _res, next) => {
  req.body = schema.parse(req.body ?? {});
  next();
};

export function notFound(_req, _res, next) {
  next(new HttpError(404, 'Route not found'));
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, _req, res, _next) {
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: 'Validation failed',
      details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  if (err?.code === 11000) {
    return res.status(409).json({ error: 'Already exists' });
  }
  if (err?.name === 'CastError') {
    return res.status(400).json({ error: 'Invalid id' });
  }
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  return res.status(status).json({
    error: status >= 500 && !err.expose ? 'Internal server error' : err.message,
    ...(err.details ? { details: err.details } : {}),
  });
}
