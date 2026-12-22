import { SimpleFold } from '../../components/SimpleFold';
import { useExpert } from '../../store/hooks';
import { Greeting } from './Greeting';
import { LiveFeed, LiveFloor } from './LiveFloor';
import { NextMission } from './NextMission';
import { RoleKpis } from './RoleKpis';
import { RolePanel } from './RolePanel';
import { SimpleHome } from './SimpleHome';
import { WaitingForYou } from './WaitingForYou';
import { WhileAway } from './WhileAway';
import { LiveHome } from './LiveHome';

/** Simple view: a calm Home (what needs you, your requests). Expert view: every panel, the live floor and the feed. */
export function HomePage() {
  return <LiveHome />;
}

/** The demo Home on made-up data (kept for the story, not routed). */
export function DemoHomePage() {
  const expert = useExpert();
  if (!expert) return <SimpleHome />;
  return (
    <div>
      <Greeting />
      <div className="grid gap-4 xl:grid-cols-12">
        <div className="space-y-4 xl:col-span-8">
          <WaitingForYou />
          <RolePanel />
        </div>
        <div className="space-y-4 xl:col-span-4">
          <NextMission />
          <WhileAway />
        </div>
      </div>
      <SimpleFold className="mt-6" title="See the agents at work" summary="Your numbers, the live floor of every request, and what just happened.">
        <div className="mt-6">
          <RoleKpis />
        </div>
        <div className="mt-6 grid gap-4 xl:grid-cols-12">
          <div className="xl:col-span-8">
            <LiveFloor />
          </div>
          <div className="xl:col-span-4">
            <LiveFeed />
          </div>
        </div>
      </SimpleFold>
    </div>
  );
}
