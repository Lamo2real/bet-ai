import { isRouteErrorResponse, useRouteError } from 'react-router-dom';
import { ErrorState } from '../components/ui/States';

/** Shown when a page crashes or fails to load (for example after a new deploy). */
export function RouteError() {
  const error = useRouteError();
  const message = isRouteErrorResponse(error)
    ? `The page answered with error ${error.status}. Try again.`
    : 'Part of the app failed to load. Reloading usually fixes it. Your bets and settings are safe.';
  if (import.meta.env.DEV) console.error(error);
  return (
    <div className="route-error">
      <ErrorState title="Something broke on this page" message={message} onRetry={() => window.location.reload()} />
    </div>
  );
}
