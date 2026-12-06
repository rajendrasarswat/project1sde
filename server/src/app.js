import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import { config } from './config.js';
import { authRouter } from './routes/auth.js';
import { roomsRouter } from './routes/rooms.js';
import { executeRouter } from './routes/execute.js';
import { errorHandler, notFound } from './middleware/index.js';

/**
 * Builds the Express app. Dependencies are passed in so tests can swap them.
 * In production the same server also serves the built React client (one deployable unit).
 */
export function createApp({ docs, limiter, run, clientDist } = {}) {
  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: { 'connect-src': ["'self'", 'ws:', 'wss:'] },
      },
    }),
  );
  if (!config.isProd) app.use(cors({ origin: config.clientOrigin, credentials: true }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', db: mongoose.connection.readyState === 1 ? 'up' : 'down', uptime: process.uptime() });
  });

  app.use('/api/auth', authRouter());
  app.use('/api/rooms', roomsRouter({ docs }));
  app.use('/api/execute', executeRouter({ limiter, run }));
  app.use('/api', notFound);

  if (clientDist && fs.existsSync(path.join(clientDist, 'index.html'))) {
    app.use(express.static(clientDist, { maxAge: '1h', index: false }));
    // SPA fallback: any non-API GET returns index.html so client-side routing works.
    app.get('/{*splat}', (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
  }

  app.use(errorHandler);
  return app;
}
