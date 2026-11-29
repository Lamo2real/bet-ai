/** Errors the API returns on purpose. Messages are written for a non-expert. */
export class ApiHttpError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details: unknown;
  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiHttpError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export const notFound = (what: string): ApiHttpError => new ApiHttpError(404, 'NOT_FOUND', `We could not find that ${what}.`);
export const conflict = (code: string, message: string): ApiHttpError => new ApiHttpError(409, code, message);
export const badRequest = (message: string, details?: unknown): ApiHttpError =>
  new ApiHttpError(400, 'VALIDATION_ERROR', message, details);
