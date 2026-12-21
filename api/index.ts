import { createApiApp } from '../server/app.js';
import { RedisStore, redisEnv } from '../server/store.js';

// Vercel serverless entry for every /api/* request (see the rewrite in vercel.json).
// Vercel has no persistent disk, so the shared Upstash Redis database is required;
// without it every API call answers 503 with setup instructions.
const redis = redisEnv();
const app = createApiApp(redis ? new RedisStore(redis.url, redis.token) : null);

export default app;
