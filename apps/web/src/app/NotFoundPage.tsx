import { Compass } from 'lucide-react';
import { EmptyState } from '../components/ui/States';
import { LinkButton } from '../components/ui/LinkButton';

export default function NotFoundPage() {
  return (
    <EmptyState
      icon={<Compass />}
      title="This page doesn't exist."
      description="The link may be old or mistyped. Nothing was changed."
      action={<LinkButton to="/">Go to Home</LinkButton>}
    />
  );
}
