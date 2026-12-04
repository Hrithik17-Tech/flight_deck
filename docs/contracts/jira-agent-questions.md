# POA ↔ Jira agent: integration notes for Dhruv

POA now calls the Jira agent API as described in *JIRA-agent-API.md*, and is tested against a mock that follows the
document. A probe of the live service (4 Dec 2026) matched the document:
- `/api/health` returns `{"ok": true}`;
- `/api/info` names the Jira site and the Architecture Agent;
- `POST /api/sessions` without a key returns `401`.

## How POA uses the API

| Step | POA does |
|---|---|
| Start | Once the architecture is approved, `POST /api/sessions {architecture_session, project_key}`. You fetch the hand-off from the Architecture Agent yourself. `project_key` comes from POA's project register (for example `LP`). Without an architecture session, POA sends `message` (requirements and components). |
| Your questions | Each question ("Ticket 1 of N … create it? (yes/no)") becomes a question in POA for the project's product owner, or the requester if there is none. POA sends the person's own words: "yes", "no", or a change such as "yes, but priority High". |
| Never automatic | POA never answers by itself, and never resends an answer after an error. On a `502` the person is asked to check the ticket links and answer again, because a resent "yes" could confirm the next ticket. |
| Answers given in your UI | POA polls `GET /api/sessions/{id}` every 60 s. When the chat has moved on, POA closes its own copy of the question and shows the next one. |
| Finished | When your last reply asks nothing more, POA records `created` (with links to `/browse/<key>`) as the Jira stage and hands the tickets to the Git agent. |

## Questions POA needs answered

1. **Who answers?** POA shows your questions to the project's product owner. Is that right, or should it be someone else,
   such as the Jira project lead?
2. **A clear "finished" signal.** POA decides the chat is finished when your last reply no longer asks a yes/no
   question. Could the chat response include a machine-readable state instead, such as
   `"waiting_for": "confirmation" | "project" | null` and the proposed ticket (`summary`, `type`, `priority`)? POA would
   then show the ticket as a card, not as text.
3. **Project keys.** POA sends the Jira key from its project register. Which project keys should POA use for each of our
   projects (KAN, MOB, EXAM, NOTES …)?
4. **Notifications.** Could the agent call POA when it asks a new question or finishes, instead of POA polling?
   - POA can receive messages at `POST https://poa-control-room.vercel.app/api/flow/messages`.
   - Your agent would get its own POA token for this.
5. **Two messages at once.** POA sends at most one answer per chat at a time. If someone answers in your UI at the same
   moment, the two could collide. Does the agent reject the second message, or should POA lock on its side?
6. **Key for POA.** POA needs its own `JIRA_AGENT_API_KEY`.
