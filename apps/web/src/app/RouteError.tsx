import { isRouteErrorResponse, useRouteError } from 'react-router-dom';
import { Compass } from 'lucide-react';
import { EmptyState, ErrorState } from '../components/ui/States';
import { LinkButton } from '../components/ui/LinkButton';

/** Shown when a page crashes or fails to load (for example after a new deploy). */
export function RouteError() {
  const error = useRouteError();
  if (import.meta.env.DEV) console.error(error);
  if (isRouteErrorResponse(error) && error.status === 404) {
    return (
      <div className="route-error">
        <EmptyState
          icon={<Compass />}
          title="This page doesn't exist."
          description="The link may be old or mistyped. Nothing was changed."
          action={<LinkButton to="/">Go to Home</LinkButton>}
        />
      </div>
    );
  }
  return (
    <div className="route-error">
      <ErrorState
        title="This page didn't load."
        message="Reloading usually fixes it. Your bets and settings are safe."
        retryLabel="Reload"
        onRetry={() => window.location.reload()}
      />
    </div>
  );
}
