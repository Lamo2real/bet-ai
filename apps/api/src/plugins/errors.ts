/**
 * One error shape for everything: ApiError { error: { code, message, details? } }.
 * Messages are written for a non-expert. Internal details are logged, never sent.
 */
import { ApiError } from '@bet-ai/core';
import type { FastifyError, FastifyInstance } from 'fastify';
import { ApiHttpError } from '../lib/errors.js';

interface ZodLikeIssue {
  path: PropertyKey[];
  message: string;
  code?: string;
}

function isZodError(err: unknown): err is { issues: ZodLikeIssue[] } {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'ZodError' && Array.isArray((err as { issues?: unknown }).issues);
}

const body = (code: string, message: string, details?: unknown) => ApiError.parse({ error: details === undefined ? { code, message } : { code, message, details } });

export function zodDetails(issues: ZodLikeIssue[]): { path: string; message: string }[] {
  return issues.map((i) => ({ path: i.path.map(String).join('.') || '(body)', message: i.message }));
}

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | Error, req, reply) => {
    if (err instanceof ApiHttpError) {
      if (err.statusCode >= 500) req.log.error({ err }, 'request failed');
      return reply.status(err.statusCode).send(body(err.code, err.message, err.details));
    }
    if (isZodError(err)) {
      return reply
        .status(400)
        .send(body('VALIDATION_ERROR', 'Some of the information sent is not valid, so nothing was changed. Check the details and try again.', zodDetails(err.issues)));
    }
    const status = (err as FastifyError).statusCode ?? 500;
    const fcode = (err as FastifyError).code ?? '';
    if (status === 413) return reply.status(413).send(body('PAYLOAD_TOO_LARGE', 'That request is too big.'));
    if (status === 415) return reply.status(415).send(body('UNSUPPORTED_MEDIA_TYPE', 'Please send the request as JSON.'));
    if (status === 429) return reply.status(429).send(body('RATE_LIMITED', 'Too many requests. Please wait a minute and try again.'));
    if (fcode.startsWith('FST_ERR_CTP') || (status === 400 && (err as SyntaxError).name === 'SyntaxError')) {
      return reply.status(400).send(body('VALIDATION_ERROR', 'The request body is not valid JSON.'));
    }
    if (status >= 400 && status < 500) {
      return reply.status(status).send(body('BAD_REQUEST', 'The request could not be understood.'));
    }
    if ((err as Error).name === 'IllegalTransitionError') {
      req.log.error({ err }, 'illegal bet state transition');
      return reply.status(409).send(body('ILLEGAL_STATE_CHANGE', 'This bet cannot change like that. Nothing was changed.'));
    }
    req.log.error({ err }, 'unexpected error');
    return reply.status(500).send(body('INTERNAL_ERROR', 'Something went wrong on our side. Please try again in a moment.'));
  });

  app.setNotFoundHandler((req, reply) => {
    reply.status(404).send(body('NOT_FOUND', 'There is nothing at this address.'));
  });
}
