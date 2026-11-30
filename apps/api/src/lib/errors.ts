/** HTTP error carrying the ApiError code and a plain-language message. */
export class ApiHttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiHttpError';
  }
}

export const notFound = (what: string): ApiHttpError =>
  new ApiHttpError(404, 'NOT_FOUND', `We could not find that ${what}. It may have been removed. Please reload the page.`);

export const conflict = (code: string, message: string): ApiHttpError => new ApiHttpError(409, code, message);

export const badRequest = (message: string, details?: unknown): ApiHttpError =>
  new ApiHttpError(400, 'VALIDATION_ERROR', message, details);
