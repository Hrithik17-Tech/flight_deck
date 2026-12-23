import { HashRouter, Navigate, Route, Routes, useParams } from 'react-router-dom';
import { ApprovalsPage } from './features/approvals/ApprovalsPage';
import { ArchitecturePage } from './features/architecture/ArchitecturePage';
import { ArchRunPage } from './features/architecture/ArchRunPage';
import { NewDesignPage } from './features/architecture/NewDesignPage';
import { AuditPage } from './features/audit/AuditPage';
import { AutomationsPage } from './features/automations/AutomationsPage';
import { BudgetsPage } from './features/budgets/BudgetsPage';
import { ControlsPage } from './features/controls/ControlsPage';
import { AgentDetailPage } from './features/crew/AgentDetailPage';
import { CrewPage } from './features/crew/CrewPage';
import { SubagentsPage } from './features/crew/SubagentsPage';
import { TeamPage } from './features/team/TeamPage';
import { HangarPage } from './features/hangar/HangarPage';
import { ImportCardPage } from './features/hangar/ImportCardPage';
import { HomePage } from './features/home/HomePage';
import { MemoryPage } from './features/memory/MemoryPage';
import { PoaNewRequestPage } from './features/poa/PoaNewRequestPage';
import { PoaRequestPage } from './features/poa/PoaRequestPage';
import { PoaRequestsPage } from './features/poa/PoaRequestsPage';
import { NotFoundPage } from './features/PageStub';
import { AccessPage } from './features/access/AccessPage';
import { PeoplePage } from './features/people/PeoplePage';
import { LiveRadarPage } from './features/radar/live/LiveRadarPage';
import { RadarUnderstandPage } from './features/radar/RadarUnderstandPage';
import { RoadmapPage } from './features/roadmap/RoadmapPage';
import { RulesPage } from './features/rules/RulesPage';
import { ScoreboardPage } from './features/scoreboard/ScoreboardPage';
import { WelcomePage } from './features/welcome/WelcomePage';
import { OPPORTUNITY_RADAR_CONTEXT_PATH, OPPORTUNITY_RADAR_PATH, OPPORTUNITY_RADAR_UNDERSTAND_PATH, PEOPLE_PATH, USERS_ACCESS_PATH } from './domain/screens';
import { ContextPage } from './features/radar/context/ContextPage';
import { AuthGate } from './auth/AuthGate';
import { AppShell } from './layout/AppShell';

/** Links from before Requests and Ask POA were one screen. */
function OldPoaLink() {
  const { id = '' } = useParams();
  return <Navigate to={`/requests/${encodeURIComponent(id)}`} replace />;
}

/** Hash routing, so the single-file build works from any static host (Render static site) or folder. Sign-in first. */
export function App() {
  return (
    <HashRouter>
      <AuthGate>
        <AppShell>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/welcome" element={<WelcomePage />} />
            <Route path="/requests" element={<PoaRequestsPage />} />
            <Route path="/requests/new" element={<PoaNewRequestPage />} />
            <Route path="/requests/:id" element={<PoaRequestPage />} />
            <Route path="/poa" element={<Navigate to="/requests" replace />} />
            <Route path="/poa/new" element={<Navigate to="/requests/new" replace />} />
            <Route path="/poa/:id" element={<OldPoaLink />} />
            <Route path="/approvals" element={<ApprovalsPage />} />
            {/* Live: the team's Architecture Agent through FlightDeck's API. */}
            <Route path="/architecture" element={<ArchitecturePage />} />
            <Route path="/architecture/new" element={<NewDesignPage />} />
            <Route path="/architecture/:id" element={<ArchRunPage />} />
            <Route path="/crew" element={<CrewPage />} />
            <Route path="/crew/agents/:id" element={<AgentDetailPage />} />
            <Route path="/crew/subagents" element={<SubagentsPage />} />
            <Route path="/team" element={<TeamPage />} />
            <Route path="/hangar" element={<HangarPage />} />
            <Route path="/hangar/import" element={<ImportCardPage />} />
            <Route path="/rules" element={<RulesPage />} />
            <Route path="/memory" element={<MemoryPage />} />
            <Route path="/budgets" element={<BudgetsPage />} />
            <Route path="/controls" element={<ControlsPage />} />
            <Route path="/automations" element={<AutomationsPage />} />
            <Route path="/audit" element={<AuditPage />} />
            <Route path="/scoreboard" element={<ScoreboardPage />} />
            <Route path="/roadmap" element={<RoadmapPage />} />
            {/* Super admin only: ScreenGate closes it to every other account, and the API refuses its calls. */}
            <Route path={OPPORTUNITY_RADAR_PATH} element={<LiveRadarPage />} />
            <Route path={OPPORTUNITY_RADAR_UNDERSTAND_PATH} element={<RadarUnderstandPage />} />
            <Route path={OPPORTUNITY_RADAR_CONTEXT_PATH} element={<ContextPage />} />
            <Route path={PEOPLE_PATH} element={<PeoplePage />} />
            <Route path={USERS_ACCESS_PATH} element={<AccessPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </AppShell>
      </AuthGate>
    </HashRouter>
  );
}
