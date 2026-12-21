import { DraftingCompass } from 'lucide-react';
import { archNewFor, ARCHITECTURE_PATH, needsArchitect } from '../../domain/architecture';
import type { RequestItem } from '../../domain/types';
import { useCanOpen } from '../../store/hooks';
import { LinkButton } from '../../ui/Button';
import { Card } from '../../ui/Card';

/**
 * On a request the pilot fence stopped: the scripted interview below is the demo's story; this
 * starts a real one with the team's Architecture Agent, filled in from the request.
 */
export function LiveArchitectBanner({ request }: { request: RequestItem }) {
  const canOpen = useCanOpen();
  if (!needsArchitect(request) || !canOpen(ARCHITECTURE_PATH)) return null;
  return (
    <Card accent="var(--build)" className="mb-4 flex flex-wrap items-center gap-3" data-testid="arch-live-banner">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface-3 text-ink-2" aria-hidden="true">
        <DraftingCompass size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-display text-[15px] font-bold text-ink">Needs architect: the Architecture Agent is live</div>
        <p className="text-[13px] text-muted">Run the real agent on this request: it asks you about the decisions that matter, then writes the design for the tech lead.</p>
      </div>
      <LinkButton variant="primary" size="sm" to={archNewFor(request.id)} icon={<DraftingCompass size={14} />}>
        Design it with the live agent
      </LinkButton>
    </Card>
  );
}
