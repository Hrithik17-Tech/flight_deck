"""Command-line interface.

  poa run --title T --source brd.md [--source notes.vtt] [--text "..."] [--project PATH] [--approval-mode M]
  poa status RUN | poa resume RUN | poa report RUN [--out FILE] | poa list
  poa clarify RUN --answers FILE | poa accept RUN --reason R
  poa approve RUN [--reason R] [--accept-issues] | poa reject RUN --feedback F
  poa dispatch RUN | poa collect RUN | poa show RUN KIND [--version N] | poa pending RUN

Environment: POA_HOME (default ./.poa), POA_DB (default sqlite under POA_HOME), POA_LLM_BACKEND
(anthropic | handoff; default anthropic when ANTHROPIC_API_KEY is set, else handoff), POA_CONFIG_DIR, POA_AGENTS_DIR,
POA_ACTOR (who is approving; default the OS user)."""
from __future__ import annotations

import argparse
import getpass
import json
import os
import sys
from pathlib import Path

from .llm.service import AnthropicBackend, HandoffBackend, LLMService, OpenAIBackend, load_model_config
from .pipeline import Pipeline, WorkflowError
from .planning.registry import load_registry
from .policy.engine import MODES, load_policy
from .report import build_report
from .store.db import Store, dumps

ROOT = Path(__file__).resolve().parent.parent


def load_env(path: Path = ROOT / ".env") -> None:
    """Minimal .env loader (KEY=VALUE lines). Existing environment variables win."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def backend_name() -> str:
    return os.environ.get("POA_LLM_BACKEND") or ("anthropic" if os.environ.get("ANTHROPIC_API_KEY") else
                                                 "openai" if os.environ.get("OPENAI_API_KEY") else "handoff")


def build(home: Path | None = None) -> Pipeline:
    load_env()
    serverless = os.environ.get("POA_SERVERLESS") == "1"
    home = home or Path(os.environ.get("POA_HOME", "/tmp/poa" if serverless else ".poa")).resolve()
    home.mkdir(parents=True, exist_ok=True)
    config = Path(os.environ.get("POA_CONFIG_DIR", ROOT / "config"))
    agents_dir = Path(os.environ.get("POA_AGENTS_DIR", ROOT / "agents"))
    store = Store(os.environ.get("POA_DB") or os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL")
                  or f"sqlite:///{(home / 'poa.db').as_posix()}")
    name = backend_name()
    models = load_model_config(config / "models.toml", name)
    backend = {"anthropic": lambda: AnthropicBackend(models.pricing), "openai": lambda: OpenAIBackend(models.pricing),
               "handoff": lambda: HandoffBackend(home / "handoff")}[name]()
    from .notify import Notifier
    store.on_status = Notifier.from_env(store)
    agents = load_registry(agents_dir)
    if serverless:      # no local disk, git or interactive handoff on a serverless host: only remote executors
        agents = [a.model_copy(update={"available": False}) if a.adapter.type in ("llm", "handoff") else a for a in agents]
    pipeline = Pipeline(store=store, llm=LLMService(backend, models, store), policy=load_policy(config / "policy.toml"),
                        agents=agents, home=home)
    from .mail import EmailReplier
    replier = EmailReplier.from_env(pipeline)          # answers e-mail requesters in their thread (optional)
    if replier is not None:
        previous = store.on_status

        def on_status(rid, old, new, reason):
            if previous:
                previous(rid, old, new, reason)
            replier(rid, old, new, reason)
        store.on_status = on_status
    return pipeline


def _actor() -> str:
    return os.environ.get("POA_ACTOR") or getpass.getuser()


def _status_line(p: Pipeline, rid: str) -> str:
    run = p.store.run(rid)
    msg = f"{rid}: {run['status']}"
    if run["waiting_for"]:
        msg += f"\n  waiting for model response -> {run['waiting_for']}"
    hints = {"INTAKE_REVIEW": f"a source failed parse verification: poa show {rid} intake_verification; re-run with a "
                              f"better copy, or poa accept-intake {rid} --reason ...",
             "AWAITING_CLARIFICATION": f"answer the Gate A questions: poa report {rid}; then poa clarify {rid} --answers FILE "
                                       f"(or poa accept {rid} --reason ...)",
             "AWAITING_PLAN_APPROVAL": f"review the plan: poa report {rid}; then poa approve {rid} or poa reject {rid} --feedback ...",
             "PLAN_INVALID": f"plan failed validation: poa reject {rid} --feedback ... (or approve --accept-issues)",
             "CONTRACTS_ISSUED": f"execute: poa execute {rid}",
             "EXECUTING": f"continue: poa execute {rid}",
             "NEEDS_ATTENTION": f"blocked tasks need a decision: poa status {rid}; poa retry|cancel {rid} T-xx"}
    if run["status"] in hints and not run["waiting_for"]:
        msg += f"\n  next: {hints[run['status']]}"
    return msg


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="poa", description="Parsing & Orchestration Agent")
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="start a run from requirement sources")
    r.add_argument("--title", required=True)
    r.add_argument("--source", action="append", default=[], type=Path)
    r.add_argument("--text", action="append", default=[])
    r.add_argument("--project", type=Path, help="existing project root (omit for a new project)")
    r.add_argument("--project-zip", type=Path, help="existing project as a .zip archive")
    r.add_argument("--project-repo", default="", help="existing project as a public GitHub URL")
    r.add_argument("--project-id", default="")
    r.add_argument("--approval-mode", choices=MODES)
    r.add_argument("--test-command", default=None, help="command POA runs in each task workspace ({python} = POA's python)")
    r.add_argument("--execute", action="store_true", help="after approval, orchestrate until idle")
    r.add_argument("--db-url-env", default="", help="NAME of an env var holding a read-only SQLAlchemy URL to introspect")
    for name in ("status", "resume", "dispatch", "collect", "pending", "tick", "execute"):
        sub.add_parser(name).add_argument("run_id")
    for name in ("retry", "cancel", "accept-task"):
        t = sub.add_parser(name)
        t.add_argument("run_id")
        t.add_argument("task_key")
        t.add_argument("--reason", required=True)
    ra = sub.add_parser("reassign", help="route a task (or --all open tasks) to another agent")
    ra.add_argument("run_id")
    ra.add_argument("task_key", nargs="?")
    ra.add_argument("--agent", required=True)
    ra.add_argument("--all", action="store_true")
    ra.add_argument("--reason", required=True)
    po = sub.add_parser("policy", help="tighten approval for one requirement or task")
    po.add_argument("run_id")
    po.add_argument("--requirement")
    po.add_argument("--task")
    po.add_argument("--mode", required=True, choices=MODES)
    ch = sub.add_parser("change", help="change requirements after contracts were issued")
    ch.add_argument("run_id")
    ch.add_argument("--text", default="")
    ch.add_argument("--source", action="append", default=[], type=Path)
    cr = sub.add_parser("cancel-run", help="stop a run; unfinished tasks are cancelled")
    cr.add_argument("run_id")
    cr.add_argument("--reason", required=True)
    k = sub.add_parser("knowledge")
    k.add_argument("--project", default=None)
    sv = sub.add_parser("serve", help="start the POA dashboard and API")
    sv.add_argument("--host", default="127.0.0.1")
    sv.add_argument("--port", type=int, default=8765)
    ev = sub.add_parser("eval", help="run the evaluation set against the configured model backend")
    ev.add_argument("--cases", type=Path, default=ROOT / "evals" / "cases")
    ev.add_argument("--only", default=None)
    ev.add_argument("--parsing", action="store_true", help="run the deterministic parsing benchmark (no model)")
    ml = sub.add_parser("mail", help="e-mail intake: poll the IMAP mailbox, or import .eml files")
    ml.add_argument("action", choices=["poll", "import"])
    ml.add_argument("files", nargs="*", type=Path)
    at = sub.add_parser("agent-token", help="a token per agent with scopes (replaces the shared POA_AGENT_TOKEN)")
    at.add_argument("action", choices=["issue", "list", "revoke"])
    at.add_argument("name", nargs="?", default="")
    at.add_argument("--scopes", default="", help="comma-separated: hub, handoff:read, result:write, scm:events, "
                                                 "jira:events, gates, or *")
    at.add_argument("--note", default="")
    ig = sub.add_parser("integrations", help="Jira / Flight Control sync for a run")
    ig.add_argument("action", choices=["sync", "status"])
    ig.add_argument("run_id")
    ig.add_argument("--pull", action="store_true", help="also read Jira statuses back")
    sub.add_parser("list")
    rep = sub.add_parser("report")
    rep.add_argument("run_id")
    rep.add_argument("--out", type=Path)
    c = sub.add_parser("clarify")
    c.add_argument("run_id")
    c.add_argument("--answers", type=Path, required=True)
    ai = sub.add_parser("accept-intake", help="continue although parse verification failed")
    ai.add_argument("run_id")
    ai.add_argument("--reason", required=True)
    a = sub.add_parser("accept")
    a.add_argument("run_id")
    a.add_argument("--reason", required=True)
    ap_ = sub.add_parser("approve")
    ap_.add_argument("run_id")
    ap_.add_argument("--reason", default="")
    ap_.add_argument("--accept-issues", action="store_true")
    rj = sub.add_parser("reject")
    rj.add_argument("run_id")
    rj.add_argument("--feedback", required=True)
    sh = sub.add_parser("show")
    sh.add_argument("run_id")
    sh.add_argument("kind", help="sources | requirements | gap | plan | decision | contract:T-01 | result:T-01 | events | tasks")
    sh.add_argument("--version", type=int)
    args = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):           # Windows consoles default to cp1252
        try:
            stream.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass

    if args.cmd == "serve":
        import uvicorn
        from .server import create_app
        load_env()
        print(f"POA dashboard on http://{args.host}:{args.port}  (model backend: {backend_name()})")
        worker = os.environ.get("POA_WORKER", "1") != "0"      # POA_WORKER=0: view only, no background orchestration
        uvicorn.run(create_app(build(), start_worker=worker), host=args.host, port=args.port, log_level="warning")
        return 0
    p = build()
    try:
        if args.cmd == "run":
            from .intel.archive import ArchiveError, from_github, from_upload
            from .intel.codecommit import from_codecommit, is_codecommit
            try:
                archive = (from_upload(args.project_zip.read_bytes(), args.project_zip.name) if args.project_zip else
                           (from_codecommit if is_codecommit(args.project_repo or "") else from_github)(args.project_repo)
                           if args.project_repo else None)
            except ArchiveError as e:
                raise WorkflowError(f"project: {e}")
            rid = p.start(args.title, args.source, args.text, args.project, args.project_id, args.approval_mode,
                          args.test_command, db_url_env=args.db_url_env, project_archive=archive)
            p.advance(rid)
            if args.execute and p.store.run(rid)["status"] in ("CONTRACTS_ISSUED", "EXECUTING"):
                p.run_until_idle(rid)
            print(_status_line(p, rid))
        elif args.cmd == "resume":
            p.advance(args.run_id)
            print(_status_line(p, args.run_id))
        elif args.cmd == "status":
            print(_status_line(p, args.run_id))
            for t in p.store.tasks(args.run_id):
                print(f"  {t['key']:6} {t['state']:22} agent={t['agent_id']} contract=v{t['contract_version']}")
        elif args.cmd == "list":
            for run in p.store.runs():
                print(f"{run['id']}  {run['status']:24} {run['created_at']}  {run['title']}")
        elif args.cmd == "report":
            text = build_report(p.store, args.run_id)
            if args.out:
                args.out.write_text(text, encoding="utf-8")
                print(f"report written to {args.out}")
            else:
                sys.stdout.reconfigure(encoding="utf-8")
                print(text)
        elif args.cmd == "clarify":
            p.clarify(args.run_id, args.answers.read_text(encoding="utf-8"), _actor())
            p.advance(args.run_id)
            print(_status_line(p, args.run_id))
        elif args.cmd == "accept-intake":
            p.accept_intake(args.run_id, _actor(), args.reason)
            p.advance(args.run_id)
            print(_status_line(p, args.run_id))
        elif args.cmd == "accept":
            p.accept_requirements(args.run_id, _actor(), args.reason)
            p.advance(args.run_id)
            print(_status_line(p, args.run_id))
        elif args.cmd == "approve":
            p.approve_plan(args.run_id, _actor(), args.reason, args.accept_issues)
            p.run_until_idle(args.run_id)
            print(_status_line(p, args.run_id))
        elif args.cmd == "reject":
            p.reject_plan(args.run_id, _actor(), args.feedback)
            print(_status_line(p, args.run_id))
        elif args.cmd == "tick":
            print(json.dumps(p.tick(args.run_id), indent=1, default=str))
            print(_status_line(p, args.run_id))
        elif args.cmd == "execute":
            p.run_until_idle(args.run_id)
            print(_status_line(p, args.run_id))
            for t in p.store.tasks(args.run_id):
                print(f"  {t['key']:6} {t['state']:22} attempts={t['attempts']} contract=v{t['contract_version']}")
        elif args.cmd in ("retry", "cancel", "accept-task"):
            fn = {"retry": p.retry_task, "cancel": p.cancel_task, "accept-task": p.accept_task}[args.cmd]
            fn(args.run_id, args.task_key, _actor(), args.reason)
            if args.cmd != "cancel":
                p.run_until_idle(args.run_id)
            print(_status_line(p, args.run_id))
        elif args.cmd == "reassign":
            keys = [t["key"] for t in p.store.tasks(args.run_id)
                    if t["state"] in ("PLANNED", "APPROVED", "READY", "BLOCKED", "DISPATCHED")] if args.all else [args.task_key]
            for key in keys:
                p.reassign_task(args.run_id, key, args.agent, _actor(), args.reason)
                print(f"{key} -> {args.agent}")
            print(_status_line(p, args.run_id))
        elif args.cmd == "policy":
            if bool(args.requirement) == bool(args.task):
                raise WorkflowError("give exactly one of --requirement or --task")
            scope, key = ("requirements", args.requirement) if args.requirement else ("tasks", args.task)
            p.set_override(args.run_id, scope, key, args.mode, _actor())
            print(f"{scope[:-1]} {key}: approval mode {args.mode}")
            print(_status_line(p, args.run_id))
        elif args.cmd == "change":
            p.change_requirements(args.run_id, args.text, _actor(), args.source)
            p.advance(args.run_id)
            print(_status_line(p, args.run_id))
            imp = p._latest_dict(args.run_id, "change_impact")
            if imp and p.settings(args.run_id).get("change"):
                for t in imp["tasks"]:
                    print(f"  {t['key']:6} {t['state']:22} -> {t['action']:14} {t['reason']}")
        elif args.cmd == "cancel-run":
            p.cancel_run(args.run_id, _actor(), args.reason)
            print(_status_line(p, args.run_id))
        elif args.cmd == "knowledge":
            for k in p.knowledge.list(args.project):
                print(f"{k['status']:10} {k['provenance']:18} {k['kind']:9} {k['key'][:60]:60} <- {k['source']}")
        elif args.cmd == "agent-token":
            if args.action == "issue":
                token = p.agent_auth.issue(args.name, [s.strip() for s in args.scopes.split(",") if s.strip()], args.note,
                                           os.environ.get("POA_ACTOR", "cli"))
                print(f"{args.name}: {token}\n(shown once: put it in the agent's secret store)")
            elif args.action == "revoke":
                print("revoked" if p.agent_auth.revoke(args.name) else f"no live token named {args.name}")
            else:
                print(json.dumps(p.agent_auth.describe(), indent=1))
        elif args.cmd == "integrations":
            if args.action == "sync":
                print(json.dumps(p.integrations.sync(args.run_id, force=True, pull=args.pull), indent=1))
            else:
                print(json.dumps(p.integrations.configured(), indent=1))
        elif args.cmd == "mail":
            from .mail import poll_imap, process_raw
            if args.action == "poll":
                print(json.dumps(poll_imap(p), indent=1))
            else:
                for f in args.files:
                    rec = process_raw(p, f.read_bytes(), "upload")
                    print(f"{f.name}: {rec.get('status')} {rec.get('kind')} {rec.get('run_id') or ''} {rec.get('detail') or ''}")
                    if rec.get("run_id") and p.store.run(rec["run_id"])["status"] in ("INTAKE_DONE",):
                        p.advance(rec["run_id"])
        elif args.cmd == "eval" and args.parsing:
            from .evals_parsing import run_parsing_eval
            r = run_parsing_eval()
            for x in r["results"]:
                bad = [c for c in x["checks"] if not c["ok"]]
                print(f"{'PASS' if x['passed'] else 'FAIL'}  {x['id']:28} {x.get('parser') or '-':18} cov={x.get('coverage')}"
                      + (f"  failed: {bad}" if bad else ""))
            print(f"{r['passed']}/{r['cases']} cases, {r['checks_passed']}/{r['checks']} checks")
            return 0 if r["passed"] == r["cases"] else 1
        elif args.cmd == "eval":
            from .evals import run_eval
            print(run_eval(p, args.cases, args.only))
        elif args.cmd == "dispatch":
            for path in p.dispatch(args.run_id):
                print(f"dispatched {path}")
            print(_status_line(p, args.run_id))
        elif args.cmd == "collect":
            print("collected:", ", ".join(p.collect(args.run_id)) or "nothing new")
            print(_status_line(p, args.run_id))
        elif args.cmd == "pending":
            d = p.home / "handoff" / args.run_id / "llm"
            for q in sorted(d.glob("*.request.md")) if d.exists() else []:
                done = q.with_name(q.name.replace(".request.md", ".response.json")).exists()
                print(f"{'answered' if done else 'PENDING '}  {q}")
        elif args.cmd == "show":
            sys.stdout.reconfigure(encoding="utf-8")
            if args.kind == "events":
                print(dumps(p.store.events(args.run_id)))
            elif args.kind == "tasks":
                print(dumps(p.store.tasks(args.run_id)))
            else:
                from sqlalchemy import select
                from .store.db import artifacts
                q = select(artifacts.c.version, artifacts.c.data).where(artifacts.c.run_id == args.run_id,
                                                                        artifacts.c.kind == args.kind)
                q = q.where(artifacts.c.version == args.version) if args.version else q.order_by(artifacts.c.version.desc())
                with p.store.engine.connect() as conn:
                    row = conn.execute(q.limit(1)).first()
                print(json.dumps(row[1], indent=1, ensure_ascii=False) if row else f"no {args.kind} artifact")
    except WorkflowError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
