import { Ellipsis, LoaderCircle } from 'lucide-react';
import '../auth/auth.css';

/**
 * First paint while the router loads the first page chunk (React Router's hydrate fallback). Without
 * it the screen stayed empty (background only) until the chunk arrived, which on a slow phone network
 * looked like a dead app. Plain markup, no glass, so it costs nothing.
 */
export function AppLoading() {
  return (
    <main className="auth-screen app-loading" aria-busy="true">
      <div className="auth-card">
        <span className="brand-mark auth-card__mark" aria-hidden="true" />
        <p className="auth-card__text auth-card__status" role="status">
          <LoaderCircle className="auth-card__spinner" aria-hidden="true" />
          <Ellipsis className="auth-card__dots" aria-hidden="true" />
          Loading bet-ai
        </p>
      </div>
    </main>
  );
}
