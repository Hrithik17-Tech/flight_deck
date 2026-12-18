import { useCallback, useEffect, useRef, useState } from 'react';
import { withMemory } from '../../domain/radarAgentPrompt';
import type { GrowthAutomation } from '../../domain/radarAutomations';
import type { MemoryAnswer, MemoryIdea } from '../../integrations/memoryRules';
import { agentForCrew, askAgent, checkAgents, shortAgentName, type AgentCheck } from '../../integrations/openWebUI';
import { askProjectMemory, type MemoryReply } from '../../integrations/projectMemory';

/** Whether the team's project memory was checked before the agent got its job. */
export type MemoryNote = ({ used: true } & Omit<MemoryAnswer, 'text'>) | { used: false; reason: string };

/** What a Radar agent in Open WebUI said about one run. */
export type AgentNote =
  | { status: 'asking'; agent: string; memory: boolean }
  | { status: 'replied'; agent: string; text: string; memory?: MemoryNote }
  | { status: 'failed'; agent: string; reason: string; memory?: MemoryNote };

export type AgentConnection = { status: 'checking' } | ({ status: 'checked' } & AgentCheck);
type Checked = Extract<AgentConnection, { status: 'checked' }>;

export interface RadarAgents {
  connection: AgentConnection;
  /** Agents' notes by run id. */
  notes: Readonly<Record<string, AgentNote>>;
  /**
   * Hand one run's job to the automation's agent, if it has one and Open WebUI has it ready. For an
   * agent that uses project memory, the cards the job works on are looked up there first.
   */
  consult: (automation: GrowthAutomation, runId: string, prompt: string, ideas: readonly MemoryIdea[]) => void;
}

const memoryNote = (r: MemoryReply): MemoryNote => {
  if (!r.ok) return { used: false, reason: r.reason };
  const { text: _text, ...meta } = r.answer;
  return { used: true, ...meta };
};

/**
 * The Radar's link to its agents in Open WebUI, through FlightDeck's API (super admin only). Flight
 * Control's own steps use no AI, so they are never sent. When the agents are not connected, nothing
 * is sent and runs keep their sample text. A job asked
 * before the first check finishes waits for it; leaving the page cancels any question still out. If
 * project memory does not answer, the agent still gets its job, from the cards alone.
 */
export function useRadarAgents(): RadarAgents {
  const [connection, setConnection] = useState<AgentConnection>({ status: 'checking' });
  const [notes, setNotes] = useState<Readonly<Record<string, AgentNote>>>({});
  const checked = useRef<Promise<Checked> | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    abort.current = controller;
    const check = checkAgents().then((c): Checked => ({ status: 'checked', ...c }));
    checked.current = check;
    void check.then((c) => {
      if (!controller.signal.aborted) setConnection(c);
    });
    return () => controller.abort();
  }, []);

  const consult = useCallback((automation: GrowthAutomation, runId: string, prompt: string, ideas: readonly MemoryIdea[]) => {
    const agent = agentForCrew(automation.who);
    const controller = abort.current;
    if (!agent || !checked.current || !controller) return;
    const name = shortAgentName(agent);
    const useMemory = agent.memory && ideas.length > 0;
    const setNote = (note: AgentNote) => setNotes((n) => ({ ...n, [runId]: note }));
    void checked.current.then(async (c) => {
      if (controller.signal.aborted || !c.ok || !c.ready.includes(agent.id)) return;
      setNote({ status: 'asking', agent: name, memory: useMemory });
      try {
        const looked = useMemory ? await askProjectMemory(agent.id, ideas, { signal: controller.signal }) : undefined;
        if (controller.signal.aborted) return;
        const job = looked?.ok ? withMemory(prompt, looked.answer.text) : prompt;
        const memory = looked ? { memory: memoryNote(looked) } : {};
        const reply = await askAgent(agent.id, job, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setNote(reply.ok ? { status: 'replied', agent: name, text: reply.text, ...memory } : { status: 'failed', agent: name, reason: reply.reason, ...memory });
      } catch {
        if (!controller.signal.aborted) setNote({ status: 'failed', agent: name, reason: 'Something went wrong handing it the job.' });
      }
    });
  }, []);

  return { connection, notes, consult };
}
