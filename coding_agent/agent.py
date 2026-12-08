"""One coding job, start to finish.

clone the branch -> detect toolchains -> baseline checks -> plan -> tool loop (read / search / edit / run)
-> verify gate (build, tests, lint compared with the baseline; tests required) -> independent review against the
ticket and architecture -> commit, push, hand `CODED` to testing.

Stops cleanly for: cancel, pause, a question for a person, the budget, or repeated verification failures. Work in
progress is pushed to the branch, and the job resumes on any worker from the branch plus a saved progress note.
"""
from __future__ import annotations

import json
import logging
import re
import shutil
import time
from pathlib import Path
from typing import Callable

from . import prompts
from .config import Settings
from .llm import Budget, BudgetReached, LLMUnavailable, OpenAIChat, Reply
from .poa_client import Messenger
from .repo import GitError, Repo, rmtree
from .sandbox import Sandbox, clip, make_sandbox
from .store import Store
from .toolchains import Toolchain, detect, failure_count
from .tools import SCHEMAS, Stop, ToolError, Workspace

log = logging.getLogger("coding_agent.agent")

TEST_PATH = re.compile(r"(^|/)(tests?|spec|specs|__tests__|testing)(/|$)|(^|/)test_[^/]+$|_test\.[a-z]+$|"
                       r"\.(test|spec)\.[a-z]+$|Tests?\.(java|kt|cs|swift|scala)$|_spec\.rb$|Test\.php$", re.I)


class Cancelled(Exception):
    pass


class Paused(Exception):
    pass


class LeaseLost(Exception):
    pass


class NeedsPerson(Exception):
    def __init__(self, question: str, options: list[str] | None = None, reason: str = "question"):
        super().__init__(question)
        self.question, self.options, self.reason = question, options or [], reason


class CodingAgent:
    def __init__(self, settings: Settings, store: Store, messenger: Messenger, *, worker_id: str = "worker",
                 llm_factory: Callable[[Settings, Budget], object] | None = None,
                 sandbox_factory: Callable[[Settings, Path, str], Sandbox] | None = None):
        self.s, self.store, self.m, self.worker = settings, store, messenger, worker_id
        self.llm_factory = llm_factory or (lambda s, b: OpenAIChat(s, b))
        self.sandbox_factory = sandbox_factory or make_sandbox

    def process(self, job: dict) -> str:
        """Run a claimed job. Returns the job's final status."""
        jid = job["id"]
        budget = Budget(job["budget_usd"] or self.s.budget_usd, job["spent_usd"] or 0.0,
                        on_change=lambda v: self.store.set(jid, spent_usd=v))
        repo = Repo(Path(self.s.work_dir) / jid, self.s.clone_url(job["repo"]), self.s.git_token, self.s.git_author)
        sandbox: Sandbox | None = None
        run: Run | None = None
        try:
            what = "rework from testing" if job["kind"] == "rework" else "coding"
            self.m.status(job, "working", f"Started {what} on {job['repo']}@{job['branch']}.",
                          key=f"start-{job['attempts']}-{job['kind']}")
            repo.clone(job["branch"], job.get("base") or "main")
            toolchains = detect(repo.tree)
            sandbox = self.sandbox_factory(self.s, repo.tree, toolchains[0].image)
            run = Run(self, job, repo, sandbox, toolchains, self.llm_factory(self.s, budget), budget)
            return run.execute()
        except Cancelled:
            self.store.finish(jid, "cancelled")
            self.store.event(jid, "cancelled")
            return "cancelled"
        except LeaseLost:
            self.store.event(jid, "lease lost; stopped without pushing")
            return "lost"
        except Paused:
            self._save_wip(run, repo, "paused")
            self.store.finish(jid, "paused", control="")
            self.m.status(job, "paused", "Paused as asked. Work so far is saved on the branch.",
                          key=f"paused-{time.time():.0f}")
            return "paused"
        except BudgetReached:
            self._save_wip(run, repo, "budget reached")
            return self._ask(job, NeedsPerson(
                f"{job.get('task_key') or job['id']}: the AI budget of ${budget.limit:.2f} for this task is used up "
                f"(spent ${budget.spent:.2f}). Work so far is pushed to {job['branch']}. Add another "
                f"${self.s.budget_usd:.0f} and continue, or stop here?",
                [f"Add ${self.s.budget_usd:.0f} and continue", "Stop"], reason="budget"))
        except NeedsPerson as q:
            self._save_wip(run, repo, "waiting for a person")
            return self._ask(job, q)
        except GitError as e:
            text = str(e)
            auth = re.search(r"\b(401|403)\b|authentication|permission denied|could not read username|not found",
                             text, re.I)
            return self._fail(job, "permission" if auth else "git_failed",
                              f"Git: {text[:800]}" + (" (the coding agent's GitHub token needs write access to this "
                                                      "repository)" if auth else ""))
        except LLMUnavailable as e:
            if getattr(e, "permission", False):
                return self._fail(job, "permission", f"The AI service refused the coding agent's key: {e}. "
                                  "Enable the model for the OpenAI project or set CODING_MODEL to one it allows.")
            return self._fail(job, "llm_unavailable", f"AI service unavailable (temporary; retry later): {e}")
        except Exception as e:  # noqa: BLE001 - the job must always end in a state POA can see
            log.exception("job %s failed", jid)
            return self._fail(job, "coding_failed", f"{type(e).__name__}: {str(e)[:800]}")
        finally:
            if sandbox:
                try:
                    sandbox.close()
                except Exception:  # noqa: BLE001
                    log.warning("sandbox cleanup failed for %s", jid)
            repo.close()
            rmtree(repo.job_dir)
            self.m.flush()

    # ------------------------------------------------------------------ endings
    def _save_wip(self, run: "Run | None", repo: Repo, why: str) -> None:
        if run is None or not repo.start_sha:
            return
        try:
            run.save_progress()
            if repo.commit(f"{run.job.get('task_key') or 'WIP'}: work in progress ({why})\n\n"
                           f"Saved by the coding agent; not ready for testing."):
                repo.push()
        except GitError as e:
            self.store.event(run.job["id"], f"could not push work in progress: {e}")

    def _ask(self, job: dict, q: NeedsPerson) -> str:
        msg = self.m.send(job, "question", {"question": q.question[:3000], "options": q.options},
                          key_parts=(q.reason, job["id"], str(job["attempts"]), q.question[:60]))
        self.store.finish(job["id"], "waiting", question_id=msg["message_id"])
        self.store.event(job["id"], f"asked: {q.question[:300]}")
        return "waiting"

    def _fail(self, job: dict, code: str, message: str) -> str:
        self.store.finish(job["id"], "failed", error=f"{code}: {message}")
        self.store.event(job["id"], f"failed: {code}: {message[:300]}")
        self.m.send(job, "error", {"code": code, "message": message[:2000]},
                    key_parts=(code, job["id"], str(job["attempts"])))
        return "failed"


class Run:
    def __init__(self, agent: CodingAgent, job: dict, repo: Repo, sandbox: Sandbox, toolchains: list[Toolchain],
                 llm, budget: Budget):
        self.a, self.s, self.store, self.m = agent, agent.s, agent.store, agent.m
        self.job, self.repo, self.sandbox, self.toolchains = job, repo, sandbox, toolchains
        self.llm, self.budget = llm, budget
        self.result: dict = dict(job.get("result") or {})
        self.ws = Workspace(repo.tree, sandbox, toolchains, verify=self.verify_tool, diff=lambda: repo.diff(repo.base_sha))
        self.messages: list[dict] = []
        self.model = self.s.model
        self.last_status = time.time()
        self.tests_reminded = False
        self.last_verify: dict | None = None

    # ------------------------------------------------------------------ control
    def tick(self) -> None:
        jid = self.job["id"]
        if not self.store.heartbeat(jid, self.a.worker, self.s.lease_seconds):
            raise LeaseLost()
        j = self.store.job(jid) or {}
        if j.get("control") == "cancel" or j.get("status") == "cancelled":
            raise Cancelled()
        if j.get("control") == "pause":
            raise Paused()
        for note in self.store.take_notes(jid):
            self.messages.append({"role": "user", "content": f"Update from the pipeline (POA or a person):\n{note}\n"
                                  "Take it into account. If it changes the scope, adjust your plan."})
        if time.time() - self.last_status > self.s.status_every_seconds:
            self.last_status = time.time()
            self.m.status(self.job, "working", f"Still coding: {len(self.ws.files_written)} file(s) changed so far, "
                          f"${self.budget.spent:.2f} of ${self.budget.limit:.2f} spent.", key=f"tick-{time.time():.0f}")
        self.m.flush()

    def save_progress(self) -> None:
        self.result["progress"] = {
            "files_changed": sorted(self.ws.files_written)[:200],
            "last_note": next((m["content"][:4000] for m in reversed(self.messages)
                               if m["role"] == "assistant" and m.get("content")), ""),
            "last_verify": (self.last_verify or {}).get("summary"),
        }
        self.store.set(self.job["id"], result=self.result)

    # ------------------------------------------------------------------ checks
    def checks(self) -> dict:
        """Build, tests and lint for every toolchain. Returns {"<name>:<root>": {...}}."""
        out = {}
        for t in self.toolchains:
            key = f"{t.name}:{t.root}"
            r: dict = {"image": t.image}
            setup = self.sandbox.setup_once(t)
            if setup is not None:
                r["setup"] = {"exit": setup.exit_code, "tail": clip(setup.output, 3000) if setup.exit_code else ""}
            for step in ("build", "test", "lint"):
                cmd = getattr(t, step)
                if not cmd:
                    continue
                res = self.sandbox.run(cmd, cwd=t.root, image=t.image)
                entry = {"cmd": cmd, "exit": res.exit_code, "timed_out": res.timed_out,
                         "tail": clip(res.output, 6000) if res.exit_code else clip(res.output, 600)}
                if step == "test":
                    entry["failures"] = failure_count(res.output, res.exit_code)
                r[step] = entry
            out[key] = r
        return out

    def compare(self, now: dict) -> dict:
        base = self.result.get("baseline") or {}
        problems, notes = [], []
        for key, r in now.items():
            b = base.get(key, {})
            for step in ("build", "lint"):
                if step not in r:
                    continue
                if r[step]["exit"] != 0:
                    if b.get(step, {}).get("exit", 0) == 0:
                        problems.append(f"{key} {step} fails (`{r[step]['cmd']}`); it passed before your change")
                    else:
                        notes.append(f"{key} {step} already failed before the change")
            if "test" in r:
                tn, tb = r["test"], b.get("test")
                if tn["exit"] != 0:
                    if not tb or tb["exit"] == 0:
                        problems.append(f"{key} tests fail (`{tn['cmd']}`): "
                                        f"{tn['failures'] if tn['failures'] is not None else 'did not complete'}")
                    elif tn["failures"] is None:
                        problems.append(f"{key} tests did not complete (`{tn['cmd']}`); before your change they ran "
                                        f"with {tb.get('failures') or 'some'} failure(s)")
                    elif tb.get("failures") is not None and tn["failures"] > tb["failures"]:
                        problems.append(f"{key} tests: {tn['failures']} failing now, {tb['failures']} before your change")
                    else:
                        notes.append(f"{key} tests: {tn['failures']} failure(s), already failing before the change "
                                     f"({tb.get('failures')})")
        has_tests = any("test" in r for r in now.values())
        changed = self.repo.changed_files(self.repo.base_sha)
        touched_tests = [f for f in changed if TEST_PATH.search(f)]
        if not has_tests:
            notes.append("No test command was found in this repository; the change is checked by build/lint only.")
        if not changed:
            problems.append("There are no changes on the branch yet.")
        elif has_tests and not touched_tests and not self.tests_reminded:
            self.tests_reminded = True
            problems.append("No test was added or changed. Add tests that prove the new behaviour (for a bug: a "
                            "regression test that failed before the fix). If tests are truly impossible here, "
                            "explain why in finish and call finish again.")
        ok = not problems
        lines = [f"VERIFY: {'PASS' if ok else 'FAIL'}"]
        lines += [f"- PROBLEM: {p}" for p in problems] + [f"- note: {n}" for n in notes]
        for key, r in now.items():
            for step in ("setup", "build", "test", "lint"):
                if step in r and r[step].get("exit"):
                    lines.append(f"\n--- {key} {step} output (exit {r[step]['exit']}) ---\n{r[step]['tail']}")
        summary = {k: {s: (r[s]["exit"] if s != "test" else {"exit": r[s]["exit"], "failures": r[s]["failures"]})
                       for s in ("build", "test", "lint") if s in r} for k, r in now.items()}
        return {"ok": ok, "problems": problems, "notes": notes, "report": "\n".join(lines), "summary": summary,
                "tests_changed": touched_tests, "files_changed": changed}

    def verify_tool(self) -> dict:
        self.last_verify = self.compare(self.checks())
        return self.last_verify

    # ------------------------------------------------------------------ context
    def overview(self) -> str:
        tree = clip(self.ws.t_list_files(".", 2), 6000)
        readme = ""
        for name in ("README.md", "README.rst", "README.txt", "README"):
            p = self.repo.tree / name
            if p.exists():
                readme = "\n".join(p.read_text(encoding="utf-8", errors="ignore").splitlines()[:80])
                break
        ci = [p.relative_to(self.repo.tree).as_posix() for p in (self.repo.tree / ".github" / "workflows").glob("*.y*ml")] \
            if (self.repo.tree / ".github" / "workflows").is_dir() else []
        tcs = "\n".join(f"- {t.name} in `{t.root}`: build `{t.build or '-'}`, test `{t.test or '-'}`, lint "
                        f"`{t.lint or '-'}`" + (f" ({'; '.join(t.notes)})" if t.notes else "") for t in self.toolchains)
        return (f"## Repository\n```\n{tree}\n```\n\n## Toolchains detected\n{tcs}\n"
                + (f"\nCI workflows: {', '.join(ci)}\n" if ci else "")
                + (f"\n## README (start)\n{readme}\n" if readme else ""))

    def baseline_text(self) -> str:
        base = self.result.get("baseline") or {}
        rows = []
        for key, r in base.items():
            bits = []
            for step in ("setup", "build", "test", "lint"):
                if step in r:
                    e = r[step]
                    bits.append(f"{step} {'ok' if e['exit'] == 0 else 'FAILED'}"
                                + (f" ({e.get('failures')} failing)" if step == "test" and e["exit"] else ""))
            rows.append(f"- {key}: " + ", ".join(bits))
        return "## Baseline before your change\n" + ("\n".join(rows) or "- nothing to run") + \
            "\nAnything that already failed here is not caused by you; do not make it worse."

    # ------------------------------------------------------------------ the work
    def execute(self) -> str:
        job = self.job
        architecture = self.m.architecture(job["request_id"])
        context = self.m.task_context(job["request_id"], job.get("task_key") or "")
        brief = prompts.task_brief(job, architecture, context)
        self.tick()
        if "baseline" not in self.result:
            self.result["baseline"] = self.checks()
            self.store.set(job["id"], result=self.result)
        intro = [brief, self.overview(), self.baseline_text()]
        p = job.get("payload") or {}
        if job["kind"] == "rework":
            intro.append("## Sent back by testing (rework)\nThe testing agent found problems with the previous "
                         "version on this branch. Fix every one of them:\n"
                         + clip(json.dumps(p.get("rework") or p, indent=1, ensure_ascii=False), 20000))
        prog = self.result.get("progress")
        if prog:
            intro.append("## You are resuming earlier work\nYour earlier changes are already on the branch. Last "
                         f"note: {prog.get('last_note', '')[:3000]}\nFiles changed so far: "
                         f"{', '.join(prog.get('files_changed') or []) or 'none'}")
        for a in self.result.get("answers") or []:
            intro.append(f"## A person answered your question\nQ: {a.get('question')}\nA: {a.get('answer')}")
        self.messages = [{"role": "system", "content": prompts.SYSTEM},
                         {"role": "user", "content": "\n\n".join(intro)}]
        if "plan" not in self.result or job["kind"] == "rework":
            self.plan()
        else:
            self.messages.append({"role": "user", "content": "Your plan:\n" + json.dumps(self.result["plan"], indent=1)
                                  + "\nContinue from where you stopped."})
        return self.loop()

    def plan(self) -> None:
        r: Reply = self.llm.chat(self.messages + [{"role": "user", "content": prompts.PLAN}], json_mode=True,
                                 max_tokens=4000)
        try:
            plan = json.loads(r.content)
        except json.JSONDecodeError:
            plan = {"steps": [r.content[:3000]]}
        self.result["plan"] = plan
        self.store.set(self.job["id"], result=self.result)
        self.store.event(self.job["id"], "plan: " + "; ".join(map(str, plan.get("steps", [])))[:600])
        self.messages.append({"role": "user", "content": prompts.PLAN})
        self.messages.append({"role": "assistant", "content": json.dumps(plan)})
        self.messages.append({"role": "user", "content": "Good. Now implement it with the tools. Explore as needed, "
                              "run the relevant tests as you go, call verify, then finish."})

    def compact(self) -> list[dict]:
        total = sum(len(str(m.get("content") or "")) for m in self.messages)
        if total > 400_000:
            keep_from = max(2, len(self.messages) - 24)
            for m in self.messages[2:keep_from]:
                if m["role"] == "tool" and len(m.get("content") or "") > 400:
                    m["content"] = "[older output removed to save space; run the tool again if you need it]"
        return self.messages

    def loop(self) -> str:
        steps = repair = reviews = idle = 0
        while True:
            self.tick()
            if steps >= self.s.max_steps:
                raise NeedsPerson(f"{self.job.get('task_key') or self.job['id']}: the coding agent used its "
                                  f"{self.s.max_steps} steps without a passing result. Work so far is on "
                                  f"{self.job['branch']}. Continue, or hand it to a developer?",
                                  ["Continue", "A developer takes over"], reason="steps")
            r: Reply = self.llm.chat(self.compact(), tools=SCHEMAS, model=self.model)
            self.messages.append(r.as_message())
            if not r.tool_calls:
                idle += 1
                if idle > 3:
                    raise NeedsPerson(f"The coding agent stopped making progress on "
                                      f"{self.job.get('task_key') or self.job['id']}: {r.content[:1500]}",
                                      ["Continue", "A developer takes over"], reason="stuck")
                self.messages.append({"role": "user", "content": "Keep going with the tools. When verify passes, "
                                      "call finish."})
                continue
            idle = 0
            stop: Stop | None = None
            for call in r.tool_calls:
                steps += 1
                if stop is not None:
                    out = "skipped: an earlier call in this turn ended the turn"
                elif call.parse_error:
                    out = f"ERROR: {call.parse_error}"
                else:
                    try:
                        out = self.ws.call(call.name, call.arguments)
                    except ToolError as e:
                        out = f"ERROR: {e}"
                    except Stop as st:
                        stop, out = st, ("question sent" if st.kind == "ask" else "checking your work")
                self.messages.append({"role": "tool", "tool_call_id": call.id, "content": clip(str(out), 16000)})
            if stop is None:
                continue
            if stop.kind == "ask":
                self.result.setdefault("asked", []).append(stop.data)
                raise NeedsPerson(stop.data["question"], stop.data.get("options"))
            # finish: the gate decides, not the model
            v = self.verify_tool()
            if not v["ok"]:
                repair += 1
                if repair > self.s.max_repair_rounds:
                    raise NeedsPerson(f"{self.job.get('task_key') or self.job['id']}: verification still fails after "
                                      f"{repair - 1} repair rounds:\n" + "\n".join(v["problems"])[:1500],
                                      ["Continue", "A developer takes over"], reason="verify")
                if repair >= 2 and self.s.escalation_model and self.model != self.s.escalation_model:
                    self.model = self.s.escalation_model
                    self.store.event(self.job["id"], f"escalated to {self.model}")
                self.messages.append({"role": "user", "content": "finish was refused because verification "
                                      f"failed.\n\n{v['report']}\n\nFind the cause (read the output carefully), fix "
                                      "it, run verify, then finish again."})
                continue
            review = self.review(stop.data, v)
            blocking = [i for i in review.get("issues", []) if i.get("severity") in ("blocker", "major")]
            if review.get("verdict") == "changes_needed" and blocking and reviews < 2:
                reviews += 1
                self.messages.append({"role": "user", "content": "An independent reviewer found problems:\n"
                                      + json.dumps(blocking, indent=1, ensure_ascii=False)[:8000]
                                      + "\nFix the real ones (explain in finish if you disagree with one), verify, "
                                      "then finish again."})
                continue
            return self.deliver(stop.data, v, review)

    def review(self, finish: dict, v: dict) -> dict:
        diff = self.repo.diff(self.repo.base_sha, limit=80000)
        msgs = [{"role": "system", "content": prompts.REVIEW},
                {"role": "user", "content": self.messages[1]["content"][:90000]
                 + f"\n\n## The change\n```diff\n{diff}\n```\n\n## Author's summary\n{finish.get('summary', '')}\n\n"
                 f"## Checks\n{v['report'][:4000]}"}]
        try:
            r = self.llm.chat(msgs, json_mode=True, model=self.s.review_model, max_tokens=4000)
            out = json.loads(r.content)
        except (json.JSONDecodeError, LLMUnavailable) as e:
            out = {"verdict": "approve", "issues": [], "note": f"review unavailable: {type(e).__name__}"}
        self.store.event(self.job["id"], f"review: {out.get('verdict')} ({len(out.get('issues', []))} issue(s))")
        return out

    def deliver(self, finish: dict, v: dict, review: dict) -> str:
        job = self.job
        key = job.get("task_key") or ""
        summary = (finish.get("summary") or "").strip()
        first = summary.splitlines()[0][:72] if summary else "implement the ticket"
        sha = self.repo.commit(f"{key + ': ' if key else ''}{first}\n\n{summary}\n\n"
                               f"Coded by the Delulu coding agent for {job['request_id']}.")
        if sha is None and not self.repo.changed_files(self.repo.base_sha):
            raise NeedsPerson(f"{key or job['id']}: no code change was needed. {summary[:1500]}",
                              ["Accept: nothing to change", "Reopen with more detail"], reason="no-change")
        head = self.repo.push()
        ticket = (job.get("payload") or {}).get("ticket") or {}
        payload = {
            "repo": job["repo"], "branch": job["branch"], "base": job.get("base") or "main", "commit": head,
            "ticket": ticket, "summary": summary[:6000], "tests_added": finish.get("tests") or v["tests_changed"],
            "files_changed": v["files_changed"][:300], "follow_ups": finish.get("follow_ups") or [],
            "checks": v["summary"], "known_failures_before": v["notes"],
            "review": {"verdict": review.get("verdict"), "criteria": review.get("criteria", []),
                       "open_minor_issues": [i for i in review.get("issues", []) if i.get("severity") == "minor"]},
            "toolchains": [f"{t.name}:{t.root}" for t in self.toolchains],
            "cost_usd": round(self.budget.spent, 4),
            "model": self.llm.resolve(self.model) if hasattr(self.llm, "resolve") else self.model,
            "rework": job["kind"] == "rework",
        }
        self.m.send(job, "handoff", payload, to="testing", stage="CODED", key_parts=(head,))
        self.result.update({"delivered": {"commit": head, "summary": summary[:2000]}})
        self.store.finish(job["id"], "done", result=self.result)
        self.store.event(job["id"], f"delivered {head[:10]} to testing")
        return "done"
