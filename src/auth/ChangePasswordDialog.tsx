import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useActions } from '../store/hooks';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { inputClass } from '../ui/Controls';
import { Modal } from '../ui/Modal';
import { changePassword } from './authApi';
import { MIN_PASSWORD_LENGTH, newPasswordProblem } from './passwordRules';
import { useAuth, useAuthUser } from './useAuth';

interface ChangePasswordDialogProps {
  open: boolean;
  onClose: () => void;
  /** Signed in with a one-time password: the dialog cannot be closed, only answered (or signed out of). */
  required?: boolean;
}

interface Fields {
  current: string;
  next: string;
  confirm: string;
}

const EMPTY: Fields = { current: '', next: '', confirm: '' };

/** The first thing wrong with the form, checked here before anything is sent; the server checks again. */
export function formProblem(username: string, f: Fields): string | null {
  if (!f.current) return 'Type your current password.';
  const rule = newPasswordProblem(username, f.current, f.next);
  if (rule) return rule;
  if (f.next !== f.confirm) return 'The two new passwords don’t match.';
  return null;
}

function PasswordField({ label, value, onChange, autoComplete, show }: { label: string; value: string; onChange: (v: string) => void; autoComplete: string; show: boolean }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[13px] font-semibold text-ink-2">{label}</span>
      <input className={inputClass} type={show ? 'text' : 'password'} autoComplete={autoComplete} value={value} maxLength={256} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** Lets the signed-in person pick their own password. Their other devices are signed out; this one stays. */
export function ChangePasswordDialog({ open, onClose, required = false }: ChangePasswordDialogProps) {
  const user = useAuthUser();
  const passwordChanged = useAuth((s) => s.actions.passwordChanged);
  const signOut = useAuth((s) => s.actions.signOut);
  const { toast } = useActions();
  const [f, setF] = useState<Fields>(EMPTY);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!open) {
      setF(EMPTY);
      setError(null);
      setTouched(false);
      setShow(false);
    }
  }, [open]);

  if (!user) return null;
  const problem = formProblem(user.username, f);
  const set = (k: keyof Fields) => (v: string) => setF((prev) => ({ ...prev, [k]: v }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (problem || busy) return;
    setBusy(true);
    setError(null);
    void changePassword(f.current, f.next).then((r) => {
      setBusy(false);
      if (!r.ok) {
        setError(r.message);
        return;
      }
      const others = r.data.otherSessionsSignedOut;
      toast({ tone: 'good', title: 'Password changed', body: others > 0 ? `Your other ${others === 1 ? 'device was' : `${others} devices were`} signed out.` : 'Use it the next time you sign in.' });
      passwordChanged();
      onClose();
    });
  };

  return (
    <Modal
      open={open}
      onClose={required ? () => undefined : onClose}
      size="sm"
      icon={<KeyRound size={18} className="text-accent" />}
      title={required ? 'Choose your own password' : 'Change your password'}
      subtitle={required ? `Welcome, ${user.displayName}. You signed in as ${user.username} with a one-time password from the super admin: choose your own to go on. Current password = the one-time password.` : `Signed in as ${user.username}. Your other devices will be signed out.`}
    >
      <form id="change-password" className="space-y-3.5" onSubmit={submit} noValidate>
        <PasswordField label="Current password" value={f.current} onChange={set('current')} autoComplete="current-password" show={show} />
        <PasswordField label="New password" value={f.next} onChange={set('next')} autoComplete="new-password" show={show} />
        <PasswordField label="New password again" value={f.confirm} onChange={set('confirm')} autoComplete="new-password" show={show} />
        <button type="button" onClick={() => setShow((v) => !v)} className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-accent hover:underline">
          {show ? <EyeOff size={14} /> : <Eye size={14} />}
          {show ? 'Hide passwords' : 'Show passwords'}
        </button>
        <p className="text-[12.5px] text-muted">At least {MIN_PASSWORD_LENGTH} characters, not your username, not an easy guess. Three or four random words work well.</p>
        {(error || (touched && problem)) && (
          <p role="alert" className={cn('rounded-xl border px-3 py-2 text-[13px] font-semibold text-bad-ink', 'border-[color-mix(in_srgb,var(--bad)_35%,transparent)] bg-[color-mix(in_srgb,var(--bad)_8%,var(--surface))]')}>
            {error ?? problem}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={required ? () => void signOut() : onClose}>
            {required ? 'Sign out' : 'Cancel'}
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? 'Saving…' : 'Change password'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
