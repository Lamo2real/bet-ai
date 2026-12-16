import type { ReactNode } from 'react';
import { Lock } from 'lucide-react';
import { useMe } from '../../api/hooks';
import { EmptyState } from '../../components/ui/States';
import { LoadingCards, QueryError } from '../../components/features/common/Page';

/**
 * Shows its children to the administrator only. Everyone else sees a plain explanation. This is
 * for clarity: the server refuses every admin call from anyone else as well.
 */
export function AdminGate({ children }: { children: ReactNode }) {
  const me = useMe();
  if (me.isPending) return <LoadingCards count={2} label="Checking who you are" />;
  if (me.isError) return <QueryError error={me.error} onRetry={() => me.refetch()} retrying={me.isFetching} />;
  if (me.data?.role !== 'ADMIN') {
    return (
      <EmptyState
        icon={<Lock />}
        title="Only the administrator can see this page"
        description="If you think you should have access, ask the administrator."
      />
    );
  }
  return <>{children}</>;
}
