import { Ellipsis, LoaderCircle } from 'lucide-react';
import { BrandLockup } from '../components/ui/Brand';
import '../auth/auth.css';

/**
 * First paint while the router loads the first page chunk (React Router's hydrate fallback). Without
 * it the screen stayed empty (background only) until the chunk arrived, which on a slow phone network
 * looked like a dead app. It wears the sign-in's brand look (near black, the lockup in the same place
 * as on the sign-in), so the next paint does not jump, but no headline or form: a signed-in owner sees
 * it too. Plain markup, no glass, no animation except the spinner.
 */
export function AppLoading() {
  return (
    <main className="app-loading" aria-busy="true">
      <p className="app-loading__lockup">
        <BrandLockup size={24} />
      </p>
      <p className="auth-card__text auth-card__status app-loading__status" role="status">
        <LoaderCircle className="auth-card__spinner" aria-hidden="true" />
        <Ellipsis className="auth-card__dots" aria-hidden="true" />
        Loading Edgeline
      </p>
    </main>
  );
}
