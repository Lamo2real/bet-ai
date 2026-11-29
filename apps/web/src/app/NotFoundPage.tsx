import { Link } from 'react-router-dom';
import { Compass } from 'lucide-react';
import { EmptyState } from '../components/ui/States';

export default function NotFoundPage() {
  return (
    <EmptyState
      icon={<Compass />}
      title="We can't find that page"
      description="The link may be old or mistyped. Nothing was changed."
      action={
        <Link to="/" className="btn btn--primary btn--md">
          <span className="btn__label">Go to Home</span>
        </Link>
      }
    />
  );
}
