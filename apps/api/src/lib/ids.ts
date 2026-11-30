import { randomUUID } from 'node:crypto';

/** New text id (uuid string) for any row. */
export const newId = (): string => randomUUID();
