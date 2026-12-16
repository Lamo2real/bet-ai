/**
 * The smallest correct transport for the Cognito user pool API (cognito-idp), called straight from the
 * browser. Public operations only (InitiateAuth, RespondToAuthChallenge, ForgotPassword,
 * ConfirmForgotPassword, AssociateSoftwareToken, VerifySoftwareToken, RevokeToken): they need the
 * public app client id and no AWS credentials or signature. The app client has no secret.
 *
 * Nothing here logs. Bodies can hold passwords, so they never leave this function except in the request.
 */

export class CognitoError extends Error {
  /** Cognito's exception name (`NotAuthorizedException`), or `Network`, `Timeout`, `Server`, `Unknown`. */
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 0) {
    super(message);
    this.name = 'CognitoError';
    this.code = code;
    this.status = status;
  }
}

export type IdpOperation =
  | 'InitiateAuth'
  | 'RespondToAuthChallenge'
  | 'ForgotPassword'
  | 'ConfirmForgotPassword'
  | 'AssociateSoftwareToken'
  | 'VerifySoftwareToken'
  | 'RevokeToken';

export interface IdpDeps {
  fetch: typeof fetch;
  /** ms before a call counts as offline. */
  timeoutMs: number;
}

export function idpEndpoint(region: string): string {
  return `https://cognito-idp.${region}.amazonaws.com/`;
}

export async function callIdp<T>(
  region: string,
  op: IdpOperation,
  body: Record<string, unknown>,
  deps: IdpDeps,
  extra: { keepalive?: boolean } = {},
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs);
  let res: Response;
  try {
    res = await deps.fetch(idpEndpoint(region), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-amz-json-1.1',
        'X-Amz-Target': `AWSCognitoIdentityProviderService.${op}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      credentials: 'omit',
      cache: 'no-store',
      keepalive: extra.keepalive,
    });
  } catch (err) {
    const aborted = controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError');
    throw new CognitoError(aborted ? 'Timeout' : 'Network', aborted ? 'timed out' : 'network failure');
  } finally {
    clearTimeout(timer);
  }
  let json: Record<string, unknown> = {};
  try {
    const text = await res.text();
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = {};
  }
  if (!res.ok) {
    const rawType = typeof json.__type === 'string' ? json.__type : '';
    const code = rawType ? rawType.slice(rawType.lastIndexOf('#') + 1) : res.status >= 500 ? 'Server' : 'Unknown';
    const message = typeof json.message === 'string' ? json.message : typeof json.Message === 'string' ? json.Message : '';
    throw new CognitoError(code, message, res.status);
  }
  return json as T;
}
