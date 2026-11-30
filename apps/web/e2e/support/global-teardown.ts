import { stopAndWipeDb } from './stop-db.mjs';

/** Stops the throwaway PostgreSQL (it keeps running after the API exits) and deletes its data. */
export default function globalTeardown() {
  // E2E_REUSE means a developer started the stack by hand and will stop it themselves.
  if (process.env.E2E_REUSE) return;
  stopAndWipeDb();
}
