import { ArrowLeft, FileSearch, FileText, FolderGit2, Radio, Send, Upload, X } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { poa, PoaError } from '../../live/client';
import { JOURNEY } from '../../live/mapping';
import type { PoaParsePreview } from '../../live/types';
import { useLive, useLivePolling } from '../../live/useLive';
import { useExpert } from '../../store/hooks';
import { useStore } from '../../store/useStore';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card, CardHeader } from '../../ui/Card';
import { cn } from '../../ui/cn';
import { inputClass, Segmented, Toggle } from '../../ui/Controls';
import { PageHeader } from '../../ui/Layout';
import { LiveGate, LiveStrip } from './LiveParts';

const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const pct = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v * 100)}%`);

type ProjectWay = 'none' | 'repo' | 'zip' | 'folder';

/**
 * A real request to POA, in FlightDeck's words: say what you need, add files if you have them, point at the existing
 * app if there is one. POA's parser sub-agents read each file, a second reader checks nothing was lost or invented,
 * and the request starts its journey. "Check what POA reads" shows that check first, without storing anything.
 */
export function LiveNewRequestPage() {
  useLivePolling();
  return (
    <>
      <Link to="/live" className="mb-3 inline-flex items-center gap-1.5 text-[13px] font-semibold text-muted hover:text-ink">
        <ArrowLeft size={14} /> All live requests
      </Link>
      <PageHeader
        eyebrow="Live · new request"
        icon={<Radio size={14} />}
        title="Ask POA for something real"
        lede="Write it the way you would message a colleague, add documents if you have them (a BRD, meeting notes, an e-mail, a spreadsheet), and say which app it is about. POA reads it, asks you what it needs, and takes it through the team’s agents."
      />
      <LiveGate>
        <LiveStrip />
        <Form />
      </LiveGate>
    </>
  );
}

function Form() {
  const navigate = useNavigate();
  const expert = useExpert();
  const toast = useStore((s) => s.actions.toast);
  const me = useLive((s) => s.me);
  const limit = me?.max_upload_bytes ?? 25_000_000;
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [way, setWay] = useState<ProjectWay>('none');
  const [repo, setRepo] = useState('');
  const [zip, setZip] = useState<File | null>(null);
  const [folder, setFolder] = useState('');
  // FlightDeck is the front end of the team pipeline: new requests go through the team's agents unless switched off
  const [team, setTeam] = useState(true);
  const [approval, setApproval] = useState('');
  const [testCmd, setTestCmd] = useState('');
  const [formats, setFormats] = useState<{ name: string; extensions: string[] }[]>([]);
  const [preview, setPreview] = useState<PoaParsePreview | null>(null);
  const [checking, setChecking] = useState(false);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState('');
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    poa.formats().then(setFormats).catch(() => setFormats([]));
  }, []);

  const total = files.reduce((n, f) => n + f.size, 0) + (way === 'zip' && zip ? zip.size : 0);
  const tooBig = total > limit;
  const exts = [...new Set(formats.flatMap((f) => f.extensions))];
  const add = (list: FileList | null) => {
    if (!list) return;
    const next = [...files];
    for (const f of Array.from(list)) if (!next.some((x) => x.name === f.name && x.size === f.size)) next.push(f);
    setFiles(next);
    setPreview(null);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    add(e.dataTransfer.files);
  };

  const formData = (full: boolean): FormData => {
    const fd = new FormData();
    fd.append('text', text);
    files.forEach((f) => fd.append('files', f, f.name));
    if (!full) return fd;
    fd.append('title', title.trim());
    if (way === 'repo' && repo.trim()) fd.append('project_repo', repo.trim());
    if (way === 'zip' && zip) fd.append('project_zip', zip, zip.name);
    if (way === 'folder' && folder.trim()) fd.append('project_path', folder.trim());
    if (team) fd.append('flow', 'team');
    if (approval) fd.append('approval_mode', approval);
    if (testCmd.trim()) fd.append('test_command', testCmd.trim());
    return fd;
  };

  const check = async () => {
    setErr('');
    if (!files.length && !text.trim()) return setErr('Add a file or some text first.');
    if (tooBig) return setErr('Remove some files: the upload is too large.');
    setChecking(true);
    try {
      setPreview(await poa.parse(formData(false)));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(false);
    }
  };

  const send = async () => {
    setErr('');
    if (!title.trim()) return setErr('Give the request a short name.');
    if (!text.trim() && !files.length) return setErr('Write what you need, or add at least one file.');
    if (tooBig) return setErr('Remove some files: the upload is too large.');
    if (way === 'repo' && !/^https:\/\/github\.com\/[^/]+\/[^/]+/i.test(repo.trim())) return setErr('Give the GitHub address as https://github.com/owner/repo.');
    if (way === 'zip' && !zip) return setErr('Choose the project’s .zip file, or pick “No existing app”.');
    setSending(true);
    try {
      const r = await poa.create(formData(true));
      toast({ tone: 'good', title: `Request ${r.run_id} started`, body: 'POA is reading it. Stay on its page: it asks you as soon as it needs something.' });
      await useLive.getState().refresh();
      navigate(`/live/${r.run_id}`);
    } catch (e) {
      setErr(e instanceof PoaError && e.status === 413 ? 'The upload is too large for this POA.' : e instanceof Error ? e.message : String(e));
      setSending(false);
    }
  };

  const ways: { value: ProjectWay; label: string }[] = [
    { value: 'none', label: 'No existing app' },
    { value: 'repo', label: 'GitHub' },
    { value: 'zip', label: '.zip' },
    ...(me?.project_scan ? [{ value: 'folder' as ProjectWay, label: 'Folder' }] : []),
  ];

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
      <Card>
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <label className="block">
            <span className="mb-2 block text-[13px] font-bold text-ink-2">A short name</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Leave management enhancements" className={inputClass} />
          </label>

          <label className="block">
            <span className="mb-2 block text-[13px] font-bold text-ink-2">What do you need?</span>
            <textarea
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setPreview(null);
              }}
              rows={7}
              placeholder="Write it the way you’d message a colleague. Several asks in one message are fine: POA splits them and asks you which to build now."
              className="w-full resize-y rounded-2xl border border-line-2 bg-surface p-4 text-[15px] leading-relaxed text-ink placeholder:text-faint focus:border-accent focus:outline-none"
            />
          </label>

          <div>
            <div className="mb-2 text-[13px] font-bold text-ink-2">Documents (optional)</div>
            <div
              role="button"
              tabIndex={0}
              aria-label="Add files: drop them here or press Enter to choose"
              onClick={() => input.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  input.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={onDrop}
              className={cn(
                'flex cursor-pointer flex-col items-center gap-1 rounded-2xl border-2 border-dashed px-4 py-6 text-center transition-colors',
                over ? 'border-accent bg-accent-soft' : 'border-line-2 bg-surface-2 hover:border-accent',
              )}
            >
              <Upload size={20} className="text-muted" aria-hidden="true" />
              <span className="text-[14px] font-semibold text-ink">Drop files here or <u>choose</u></span>
              <span className="text-[12px] text-muted">
                {formats.length ? formats.map((f) => f.name.replace(' parser', '')).join(' · ') : 'BRD, PDF, Word, Excel, meeting notes, e-mail, tickets'}
              </span>
              <span className="text-[12px] text-muted">up to {fmtBytes(limit)} in all{me?.mode === 'serverless' ? ' on the hosted POA' : ''}</span>
            </div>
            <input ref={input} type="file" multiple hidden accept={exts.join(',') || undefined} onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
            {files.length > 0 && (
              <ul className="mt-2 space-y-1.5">
                {files.map((f, i) => (
                  <li key={`${f.name}-${f.size}`} className="flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-1.5 text-[13px]">
                    <FileText size={14} className="shrink-0 text-muted" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-ink">{f.name}</span>
                    <span className="text-muted">{fmtBytes(f.size)}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${f.name}`}
                      onClick={() => {
                        setFiles(files.filter((_, j) => j !== i));
                        setPreview(null);
                      }}
                      className="rounded-md p-1 text-muted hover:bg-surface-3 hover:text-ink"
                    >
                      <X size={14} />
                    </button>
                  </li>
                ))}
                {tooBig && <li className="text-[13px] font-semibold text-bad-ink">Total {fmtBytes(total)} is above the {fmtBytes(limit)} limit.</li>}
              </ul>
            )}
          </div>

          <div>
            <div className="mb-2 flex items-center gap-2 text-[13px] font-bold text-ink-2"><FolderGit2 size={14} aria-hidden="true" /> Which app is it about?</div>
            <Segmented<ProjectWay> label="Existing app" size="sm" value={way} onChange={setWay} options={ways} />
            <p className="mt-1.5 text-[12px] text-muted">POA reads the app’s code (never changes it) to find what already exists, what to extend and what could break.</p>
            {way === 'repo' && <input className={cn(inputClass, 'mt-2')} inputMode="url" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="https://github.com/owner/repo  (or …/tree/branch)" />}
            {way === 'zip' && (
              <input className={cn(inputClass, 'mt-2')} type="file" accept=".zip,application/zip" onChange={(e) => setZip(e.target.files?.[0] ?? null)} />
            )}
            {way === 'folder' && <input className={cn(inputClass, 'mt-2')} value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="C:\path\to\repo (on POA’s machine)" />}
          </div>

          <div className="rounded-2xl border border-line bg-surface-2 p-4">
            <Toggle
              checked={team}
              onChange={setTeam}
              label="Send it through the team’s agents"
              showLabel
            />
            <p className="mt-1 text-[12.5px] text-muted">
              {team
                ? 'POA asks what to build now and which app, checks the Memory agent, then hands the approved plan to the Architecture, Jira, Git, Coding, Testing and Handoff agents.'
                : 'POA plans the work and runs it with its own registered agents.'}
            </p>
          </div>

          {expert && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-[13px] font-semibold text-ink-2">When a person must approve</span>
                <select value={approval} onChange={(e) => setApproval(e.target.value)} className={inputClass}>
                  <option value="">POA’s policy</option>
                  <option value="approve_all">Every plan</option>
                  <option value="approve_medium_up">Medium risk and above</option>
                  <option value="approve_high_up">High risk and above</option>
                  <option value="autonomous">Never (autonomous)</option>
                </select>
              </label>
              {me?.project_scan && (
                <label className="block">
                  <span className="mb-1 block text-[13px] font-semibold text-ink-2">Test command</span>
                  <input value={testCmd} onChange={(e) => setTestCmd(e.target.value)} placeholder="found automatically" className={inputClass} />
                </label>
              )}
            </div>
          )}

          {err && <p className="text-[13px] font-semibold text-bad-ink" role="alert">{err}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button icon={<FileSearch size={15} />} onClick={() => void check()} disabled={checking || sending}>
              {checking ? 'Reading…' : 'Check what POA reads'}
            </Button>
            <Button type="submit" variant="primary" icon={<Send size={15} />} disabled={sending || !title.trim() || (!text.trim() && !files.length)}>
              {sending ? 'Sending…' : 'Send to POA'}
            </Button>
          </div>
        </form>
      </Card>

      <div className="min-w-0 space-y-4">
        {preview ? <ParsePreview preview={preview} /> : <WhatHappens team={team} />}
      </div>
    </div>
  );
}

function ParsePreview({ preview }: { preview: PoaParsePreview }) {
  return (
    <Card>
      <CardHeader icon={<FileSearch size={17} />} eyebrow="Nothing stored yet" title="What POA reads" subtitle="Each file goes to the reader for its format, and a second reader checks nothing was lost or invented." />
      <ul className="space-y-2">
        {preview.documents.map((d) => {
          const v = d.verification;
          const tone = d.error || v?.verdict === 'FAIL' ? 'bad' : v?.verdict === 'WARN' ? 'warn' : 'good';
          return (
            <li key={d.filename} className="rounded-xl border border-line bg-surface-2 px-3 py-2 text-[13px]">
              <div className="flex flex-wrap items-center gap-2">
                <b className="min-w-0 truncate text-ink">{d.filename}</b>
                <Badge tone={tone}>{d.error ? 'Cannot read' : v?.verdict === 'PASS' ? 'Read correctly' : v?.verdict === 'WARN' ? 'Read, with warnings' : 'Not confirmed'}</Badge>
              </div>
              {d.error ? (
                <p className="text-bad-ink">{d.error}</p>
              ) : (
                <>
                  <p className="text-muted">
                    {d.parser_name}{d.bytes ? ` · ${fmtBytes(d.bytes)}` : ''} · {d.segments} pieces · kept {pct(v?.coverage)} of the words · nothing invented: {pct(v?.fidelity)}
                  </p>
                  {(v?.checks ?? []).filter((c) => c.status !== 'PASS').map((c) => (
                    <p key={c.name} className="text-ink-2"><b>{c.name}</b>: {c.detail}</p>
                  ))}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function WhatHappens({ team }: { team: boolean }) {
  return (
    <Card>
      <CardHeader eyebrow="After you send it" title="What happens next" subtitle={team ? 'The request travels through these stages. You decide at each question; nothing is built without a yes.' : 'POA plans the work and asks you to approve the plan.'} />
      <ol className="space-y-2">
        {(team ? JOURNEY : JOURNEY.filter((j) => j.who === 'POA')).map((j, i) => (
          <li key={j.label} className="flex items-start gap-3">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 border-line-2 text-[12px] font-bold text-ink-2">{i + 1}</span>
            <span>
              <span className="block text-[14px] font-semibold text-ink">{j.label}</span>
              <span className="block text-[12.5px] text-muted">{j.who}</span>
            </span>
          </li>
        ))}
      </ol>
    </Card>
  );
}
