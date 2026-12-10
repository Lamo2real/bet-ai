/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_AUTH_MODE?: 'dev' | 'cognito';
  readonly VITE_COGNITO_REGION?: string;
  readonly VITE_COGNITO_USER_POOL_ID?: string;
  readonly VITE_COGNITO_CLIENT_ID?: string;
  readonly VITE_COGNITO_DOMAIN?: string;
  readonly VITE_COGNITO_REDIRECT_URI?: string;
  /** "on" turns the new-version check on in development (the Playwright suite does this). */
  readonly VITE_UPDATE_CHECK?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
