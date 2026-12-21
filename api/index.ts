import { createApiApp } from '../server/app.js';
import { sharedStoreFromEnv } from '../server/store.js';

// Vercel serverless entry for every /api/* request (see the rewrite in vercel.json).
// Vercel has no persistent disk, so a shared online database is required: Postgres
// (e.g. the Supabase integration's POSTGRES_URL) or Upstash Redis. Without one, every
// API call answers 503 with setup instructions.
const app = createApiApp(sharedStoreFromEnv());

export default app;
