import { ArrowLeft, BookMarked, CheckCircle2, Circle, Loader2, NotebookPen, Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { OPPORTUNITY_RADAR_PATH } from '../../../domain/screens';
import type { ContextTopic, ContextView } from '../../../integrations/contextApi';
import { Button, LinkButton } from '../../../ui/Button';
import { Card } from '../../../ui/Card';
import { EmptyState, PageHeader, Section } from '../../../ui/Layout';
import { cn } from '../../../ui/cn';
import { missingTopics, TOPIC_INFO, type TopicInfo } from './contextTopics';
import { NoteModal, type NoteStart } from './NoteModal';
import { PreviewBox } from './PreviewBox';
import { SourceList } from './SourceList';
import { UploadBox } from './UploadBox';
import { useBusinessContext } from './useBusinessContext';

/** One topic of the agents' picture of the business: how much it has, and a question to start it. */
function TopicTile({ t, count, onAdd }: { t: TopicInfo; count: number; onAdd: (start: NoteStart) => void }) {
  const first = t.questions[0];
  return (
    <Card className="flex flex-col" data-testid="context-topic" data-topic={t.id} data-count={count}>
      <div className="flex items-center gap-2">
        {count ? <CheckCircle2 size={16} className="text-good-ink" aria-hidden="true" /> : <Circle size={16} className="text-faint" aria-hidden="true" />}
        <h3 className="font-display text-[15px] font-bold text-ink">{t.label}</h3>
        <span className={cn('ml-auto text-[12px] font-semibold', count ? 'text-good-ink' : 'text-muted')}>{count ? `${count} added` : 'Nothing yet'}</span>
      </div>
      <p className="mt-1 text-[12.5px] text-ink-2">{t.plain}</p>
      {first && <p className="mt-1.5 text-[12.5px] italic text-muted">“{first}”</p>}
      <div className="mt-auto pt-3">
        <Button size="sm" variant={count ? 'ghost' : 'secondary'} icon={<Plus size={14} />} onClick={() => onAdd({ topic: t.id, ...(first ? { title: first } : {}) })}>
          {count ? 'Add more' : 'Answer this'}
        </Button>
      </div>
    </Card>
  );
}

function Summary({ view }: { view: ContextView }) {
  const missing = missingTopics(view.totals.byTopic);
  const pinned = view.sources.filter((s) => s.pinned).length;
  return (
    <p className="mt-4 text-[13.5px] text-ink-2" data-testid="context-summary">
      {view.totals.sources === 0
        ? 'The agents know nothing about the business yet. Every card they size, draft or build is a guess until you fill this in.'
        : `${view.totals.sources} ${view.totals.sources === 1 ? 'source' : 'sources'}, ${pinned} given to every job. ${missing.length ? `Still empty: ${missing.map((m) => m.label).join(', ')}.` : 'Every topic has something.'}`}
    </p>
  );
}

/**
 * Business context: a sub-module of the Opportunity Radar where subject experts teach the agents how
 * TLE works (the agents' ontology). Notes and files of many kinds go in; only their text is kept;
 * each agent job gets the pinned basics and the parts that match its card.
 */
export function ContextPage() {
  const ctx = useBusinessContext();
  const [note, setNote] = useState<NoteStart | null>(null);
  const header = (
    <PageHeader
      eyebrow="Opportunity Radar · business context"
      icon={<BookMarked size={14} />}
      title="Teach the agents how TLE works"
      lede="What the business is, how it runs, and what we want to improve. Write a note or drop in the documents you already have. Every agent job gets the basics you pin, plus the parts that match its card."
      actions={
        <>
          <LinkButton to={OPPORTUNITY_RADAR_PATH} icon={<ArrowLeft size={15} />} data-testid="context-back">Back to the live Radar</LinkButton>
          <Button variant="primary" icon={<NotebookPen size={15} />} onClick={() => setNote({ topic: 'business' })}>Write a note</Button>
        </>
      }
    >
      {ctx.load.status === 'ready' && <Summary view={ctx.load.view} />}
    </PageHeader>
  );

  if (ctx.load.status !== 'ready') {
    return (
      <div>
        {header}
        {ctx.load.status === 'loading' ? (
          <p className="flex items-center gap-2 text-[14px] text-muted" role="status"><Loader2 size={16} className="animate-spin" /> Loading the business context…</p>
        ) : (
          <EmptyState title="The business context could not load" body={<span data-testid="context-load-failed">{ctx.load.reason}</span>} action={<Button variant="primary" icon={<RefreshCw size={15} />} onClick={ctx.reload}>Try again</Button>} />
        )}
        <NoteModal start={note} onClose={() => setNote(null)} onSave={ctx.addNote} />
      </div>
    );
  }

  const { view } = ctx.load;
  const count = (id: ContextTopic) => view.totals.byTopic[id] ?? 0;
  return (
    <div>
      {header}

      <Section title="Drop in what you already have" subtitle="Decks, playbooks, process notes, rate cards, FAQs, policy documents. The more real material, the better the agents judge.">
        <UploadBox limits={view.limits} uploading={ctx.uploading} upload={ctx.upload} />
      </Section>

      <Section title="What the agents should understand" subtitle="Eight topics make up the agents’ picture of the business. Answer a question in a few lines, or add more to a topic.">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {TOPIC_INFO.filter((t) => t.id !== 'other').map((t) => <TopicTile key={t.id} t={t} count={count(t.id)} onAdd={setNote} />)}
        </div>
      </Section>

      <Section title="Check what an agent would be told" subtitle="Type a card’s title or an idea: this is the business context Flight Control would hand the agent with that job.">
        <PreviewBox />
      </Section>

      <Section title="Everything added" subtitle="Pin the basics so every job gets them. Change a topic, view the text agents read, or delete what is out of date.">
        <SourceList sources={view.sources} busy={ctx.busy} setPinned={ctx.setPinned} setTopic={ctx.setTopic} remove={ctx.remove} />
      </Section>

      <NoteModal start={note} onClose={() => setNote(null)} onSave={ctx.addNote} />
    </div>
  );
}
