import { ArrowLeft, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { poaMe, raisePoaRequest, type PoaMe } from '../../integrations/poaApi';
import { useActions } from '../../store/hooks';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Field, inputClass } from '../../ui/Controls';
import { cn } from '../../ui/cn';
import { PageHeader } from '../../ui/Layout';
import { refreshPoaWaiting } from './usePoaWaiting';

const MAX_DESCRIPTION = 24_000;

/** Write the request the way you would message a colleague; POA asks for anything missing. */
export function PoaNewRequestPage() {
  const navigate = useNavigate();
  const { toast } = useActions();
  const [me, setMe] = useState<PoaMe | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    void poaMe().then((r) => r.ok && setMe(r.data));
  }, []);

  const check = (): string => {
    if (title.trim().length < 3) return 'Give the request a short name (3+ characters).';
    if (description.trim().length < 20) return 'Describe what you need in a sentence or more.';
    return '';
  };

  const send = async () => {
    const why = check();
    if (why) return setProblem(why);
    setProblem('');
    setBusy(true);
    const r = await raisePoaRequest(title.trim(), description.trim());
    setBusy(false);
    if (!r.ok) return setProblem(r.message);
    toast({ tone: 'good', title: `Request ${r.data.request.requestId} is with FlightDeck`, body: 'FlightDeck is reading it. Its questions show on the request’s page.' });
    void refreshPoaWaiting();
    navigate(`/requests/${r.data.request.requestId}`);
  };

  const blocked = me !== null && (!me.connected || !me.can.raise);

  return (
    <div className="space-y-6">
      <Link to="/requests" className="inline-flex items-center gap-1 text-[13px] text-[var(--muted)] hover:text-[var(--fg)]"><ArrowLeft size={14} /> All requests</Link>
      <PageHeader eyebrow="Ask FlightDeck · new request" icon={<Send size={14} />} title="What do you need?" lede="Write it the way you would message a colleague: who uses it, what it must do, rules and limits. FlightDeck reads it, asks what is missing, and plans it with the team’s agents." />
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <Card>
          <div className="space-y-4">
            <Field label="A short name">
              <input className={inputClass} value={title} maxLength={200} disabled={busy || blocked} placeholder="e.g. Order Management System" onChange={(e) => setTitle(e.target.value)} />
            </Field>
            <Field label="What do you need?" hint={`${description.length.toLocaleString('en-IN')} / ${MAX_DESCRIPTION.toLocaleString('en-IN')} characters`}>
              <textarea
                className={cn(inputClass, 'min-h-[320px] font-[inherit]')}
                value={description}
                maxLength={MAX_DESCRIPTION}
                disabled={busy || blocked}
                placeholder="Paste the requirement or describe it in your words."
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
            {problem && <p className="text-[13px] text-[var(--bad,#dc2626)]" role="alert">{problem}</p>}
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="primary" icon={<Send size={15} />} disabled={busy || blocked} onClick={() => void send()}>
                {busy ? 'FlightDeck is reading it…' : 'Send'}
              </Button>
              {busy && <span className="text-[12.5px] text-[var(--muted)]">FlightDeck reads the request and takes its first steps. This can take a minute or two; keep this page open.</span>}
            </div>
          </div>
        </Card>
        <Card>
          <p className="text-[13px] font-semibold">What happens next</p>
          <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-[12.5px] text-[var(--muted)]">
            <li>FlightDeck reads it and asks what it must know: what to build now, which project.</li>
            <li>The memory agent checks what already exists.</li>
            <li>FlightDeck plans the work. A product owner or tech lead approves the plan.</li>
            <li>The team’s agents take it on: architecture, Jira, Git, coding, testing, hand-off.</li>
          </ol>
          {blocked && <p className="mt-3 text-[12.5px] text-[var(--bad,#dc2626)]">{!me?.connected ? 'Requests can’t be sent yet: FlightDeck’s server is not connected to its agents.' : 'Your seat cannot raise requests.'}</p>}
        </Card>
      </div>
    </div>
  );
}
