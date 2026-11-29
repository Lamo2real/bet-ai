import { defineConfig } from 'drizzle-kit';

// Generates SQL migrations from src/db/schema.ts. Run from apps/api:
//   npx drizzle-kit generate            (schema changes)
//   npx drizzle-kit generate --custom   (hand-written SQL, for example triggers)
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './src/db/migrations',
  strict: true,
  verbose: true,
});
