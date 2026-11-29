/**
 * Bookmaker adapter contract. Only the execution service calls adapters.
 * Real providers are added in Stage 7, and only for officially supported APIs.
 */
import type { BetIntent, Capability, ExecutionMode } from '@bet-ai/core';

export type CapabilityStatus = 'SUPPORTED' | 'NOT_SUPPORTED' | 'PARTNER_ONLY' | 'UNVERIFIED' | 'PENDING_CREDENTIALS';

export type SubmitResult =
  | { status: 'ACCEPTED'; platformReference: string; acceptedOdds: string; acceptedStake: string; raw: Record<string, unknown> }
  | { status: 'REJECTED'; reason: string; raw: Record<string, unknown> }
  /** Timeout or unclear answer: the bet MAY exist. Never retry blindly; reconcile first. */
  | { status: 'UNKNOWN'; reason: string; raw: Record<string, unknown> };

export type StatusResult =
  | { status: 'ACCEPTED'; acceptedOdds: string }
  | { status: 'REJECTED'; reason: string }
  | { status: 'NOT_FOUND' }
  | { status: 'UNKNOWN' };

export interface BookmakerAdapter {
  readonly key: string;
  readonly mode: ExecutionMode;
  readonly capabilities: Readonly<Partial<Record<Capability, CapabilityStatus>>>;
  submit(intent: BetIntent): Promise<SubmitResult>;
  getStatus(platformReference: string): Promise<StatusResult>;
}
