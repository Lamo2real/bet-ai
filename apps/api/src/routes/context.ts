/** Everything a route needs, passed in by buildApp (tests inject their own). */
import type { AdapterRegistry } from '../adapters/index.js';
import type { AppConfig } from '../config.js';
import type { Db } from '../db/client.js';
import type { OddsSource } from '../services/oddsSource.js';

export interface RouteContext {
  config: AppConfig;
  db: Db;
  now: () => Date;
  oddsSource: OddsSource;
  adapters: AdapterRegistry;
  rateLimits: { global: number; accept: number };
}
