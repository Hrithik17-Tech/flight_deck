import { ArrowLeft, SearchX } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { SimpleFold } from '../../components/SimpleFold';
import { useRequest } from '../../store/hooks';
import { LiveArchitectBanner } from '../architecture/LiveArchitectBanner';
import { LinkButton } from '../../ui/Button';
import { EmptyState } from '../../ui/Layout';
import { ArtifactModal } from './detail/ArtifactModal';
import { CaseFile } from './detail/CaseFile';
import { DetailHeader } from './detail/DetailHeader';
import { RightNowPanel } from './detail/RightNowPanel';
import { ArtifactsPanel, CostPanel, TouchedBy } from './detail/SidePanels';
import { StepTimeline } from './detail/StepTimeline';
import { Traceability } from './detail/Traceability';

/** The case file of one request: journey, what to do now, every message and every artifact. */
export function RequestDetailPage() {
  const { id } = useParams<{ id: string }>();
  const request = useRequest(id);
  const [openId, setOpenId] = useState<string | null>(null);

  if (!request) {
    return (
      <>
        <LinkButton to="/requests" variant="ghost" size="sm" icon={<ArrowLeft size={14} />} className="mb-3 -ml-2">
          All requests
        </LinkButton>
        <EmptyState icon={<SearchX size={22} />} title="No request with that key" body="It may belong to another phase of the roadmap, or the demo was reset." action={<LinkButton to="/requests" variant="primary">Back to the board</LinkButton>} />
      </>
    );
  }

  const artifact = openId ? request.artifacts.find((a) => a.id === openId) : undefined;
  return (
    <>
      <LinkButton to="/requests" variant="ghost" size="sm" icon={<ArrowLeft size={14} />} className="mb-3 -ml-2">
        All requests
      </LinkButton>
      <DetailHeader request={request} />
      <StepTimeline request={request} />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(320px,1fr)]">
        <div className="min-w-0">
          <LiveArchitectBanner request={request} />
          <RightNowPanel request={request} onOpenArtifact={setOpenId} />
          <SimpleFold title="The full record" summary={`${request.messages.length} messages between people, agents and Flight Control, in order.`}>
            <CaseFile request={request} />
          </SimpleFold>
        </div>
        <div className="min-w-0">
          <SimpleFold className="mb-4" title="Documents and proof" summary={`${request.artifacts.length} documents: the write-up, the plan, tests and evidence.`}>
            <Traceability request={request} onOpen={setOpenId} />
            <ArtifactsPanel request={request} onOpen={setOpenId} />
          </SimpleFold>
          <CostPanel request={request} />
          <TouchedBy request={request} />
        </div>
      </div>
      <ArtifactModal artifact={artifact} onClose={() => setOpenId(null)} />
    </>
  );
}
