import { useEffect, useState, type FormEvent } from 'react';
import { Mail, UserPlus } from 'lucide-react';
import { errorMessage } from '../../api/client';
import { useInvite } from '../../api/admin';
import { BottomSheet } from '../../components/ui/BottomSheet';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { useToast } from '../../components/ui/Toast';
import { emailProblem, nameProblem } from './peopleUi';

/**
 * "Add person": a name and an email. Each field is checked as it is typed (after the first visit), the
 * server's reason is shown under the email when the address is taken, and nothing is sent twice.
 */
export function AddPersonSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [touched, setTouched] = useState({ name: false, email: false });
  const [serverError, setServerError] = useState<string | null>(null);
  const invite = useInvite();
  const { toast } = useToast();

  const nameErr = touched.name ? nameProblem(name) : null;
  const emailErr = touched.email ? emailProblem(email) : null;

  // Every time the sheet opens it starts empty. (Resetting on open, not on close, so it never flashes empty while leaving.)
  useEffect(() => {
    if (!open) return;
    setName('');
    setEmail('');
    setTouched({ name: false, email: false });
    setServerError(null);
  }, [open]);

  const close = () => {
    if (!invite.isPending) onClose();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (invite.isPending) return;
    setTouched({ name: true, email: true });
    if (nameProblem(name) || emailProblem(email)) return;
    setServerError(null);
    const body = { name: name.trim().replace(/\s+/g, ' '), email: email.trim().toLowerCase() };
    invite.mutate(body, {
      onSuccess: () => {
        toast({
          title: `Welcome email sent to ${body.name}`,
          description: `${body.email} has a temporary password and a button that opens bet-ai.`,
          tone: 'positive',
          statusLabel: 'Sent',
        });
        close();
      },
      onError: (err) => setServerError(errorMessage(err)),
    });
  };

  return (
    <BottomSheet
      open={open}
      onClose={close}
      title="Add a person"
      description="They get an email with a button and a temporary password. They choose their own password the first time."
      tintFloor="default"
    >
      <form className="adm-add" onSubmit={submit} noValidate aria-label="Add a person">
        <Field label="Name" error={nameErr} hint="How they appear to you in the list.">
          {(p) => (
            <input
              {...p}
              className="adm-input"
              name="name"
              autoComplete="off"
              autoCapitalize="words"
              placeholder="For example Nina Example"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => setTouched((t) => ({ ...t, name: true }))}
            />
          )}
        </Field>
        <Field label="Email address" error={emailErr ?? serverError} liveError>
          {(p) => (
            <input
              {...p}
              className="adm-input"
              type="email"
              name="email"
              inputMode="email"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="name@example.com"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                setServerError(null);
              }}
              onBlur={() => setTouched((t) => ({ ...t, email: true }))}
            />
          )}
        </Field>
        <p className="adm-add__note">
          <Mail aria-hidden="true" /> Nobody can sign themselves up. A person exists only when you add them here.
        </p>
        <div className="adm-add__actions">
          <Button variant="secondary" onClick={close} disabled={invite.isPending}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" icon={<UserPlus aria-hidden="true" />} loading={invite.isPending} loadingLabel="Sending">
            Send welcome email
          </Button>
        </div>
      </form>
    </BottomSheet>
  );
}
