import 'dotenv/config';

const isTest = process.env.NODE_ENV === 'test';

function required(name, fallback) {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const config = {
  env: process.env.NODE_ENV || 'development',
  isProd: process.env.NODE_ENV === 'production',
  port: Number(process.env.PORT) || 4000,
  mongoUrl: required('MONGO_URL', isTest ? 'mongodb://127.0.0.1:27017/codesync_test' : 'mongodb://127.0.0.1:27017/codesync'),
  // Database name, so one Atlas cluster (one connection string) can serve several apps.
  mongoDbName: process.env.MONGO_DB_NAME || undefined,
  redisUrl: process.env.REDIS_URL || '',
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  jwt: {
    accessSecret: required('JWT_ACCESS_SECRET', isTest || process.env.NODE_ENV !== 'production' ? 'dev-access-secret' : undefined),
    refreshSecret: required('JWT_REFRESH_SECRET', isTest || process.env.NODE_ENV !== 'production' ? 'dev-refresh-secret' : undefined),
    accessTtl: '15m',
    refreshTtlDays: 7,
  },
  judge0: {
    url: process.env.JUDGE0_URL || 'https://ce.judge0.com',
    apiKey: process.env.JUDGE0_API_KEY || '',
    apiHost: process.env.JUDGE0_API_HOST || '',
  },
  execRateLimit: {
    max: Number(process.env.EXEC_RATE_LIMIT_MAX) || 10,
    windowSec: Number(process.env.EXEC_RATE_LIMIT_WINDOW_SEC) || 60,
  },
  docSaveDebounceMs: Number(process.env.DOC_SAVE_DEBOUNCE_MS) || 2000,
};
