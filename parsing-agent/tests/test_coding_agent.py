"""Coding agent: end-to-end with a scripted model, a real git remote (bare repo) and the local sandbox."""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from coding_agent.agent import CodingAgent
from coding_agent.config import Settings
from coding_agent.llm import Budget, ToolCall, Reply
from coding_agent.poa_client import Messenger
from coding_agent.sandbox import LocalSandbox
from coding_agent.server import Inbox, create_app
from coding_agent.store import Store
from coding_agent.toolchains import detect, failure_count
from coding_agent.tools import ToolError, Workspace
from coding_agent.worker import Worker

PY = Path(sys.executable).as_posix()


# ---------------------------------------------------------------------- helpers
def git(cwd, *args):
    r = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return r.stdout


def make_remote(tmp: Path) -> Path:
    """A bare remote with main and the branch the Git agent created. calc.add has a bug."""
    remote = tmp / "remote.git"
    git(tmp, "init", "-q", "--bare", "-b", "main", str(remote))
    src = tmp / "src"
    src.mkdir()
    (src / "calc.py").write_text("def add(a, b):\n    return a - b\n\n\ndef mul(a, b):\n    return a * b\n")
    (src / "tests").mkdir()
    (src / "tests" / "test_mul.py").write_text("from calc import mul\n\n\ndef test_mul():\n    assert mul(2, 3) == 6\n")
    (src / "tests" / "conftest.py").write_text("import sys, pathlib\nsys.path.insert(0, str(pathlib.Path(__file__).parent.parent))\n")
    (src / "README.md").write_text("# calc\nTiny calculator.\n")
    (src / ".coding-agent.json").write_text(json.dumps({"toolchains": [{
        "name": "python", "build": f'"{PY}" -m compileall -q --invalidation-mode checked-hash calc.py',
        "test": f'"{PY}" -m pytest -q -p no:cacheprovider tests'}]}))
    git(src, "init", "-q", "-b", "main")
    git(src, "-c", "user.name=t", "-c", "user.email=t@t", "add", "-A")
    git(src, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init")
    git(src, "remote", "add", "origin", str(remote))
    git(src, "push", "-q", "origin", "main")
    git(src, "push", "-q", "origin", "main:refs/heads/feature/CALC-1-fix-add")
    return remote


class FakePOA:
    def __init__(self):
        self.sent: list[dict] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer poa-token"
        if request.method == "GET":
            if request.url.path.endswith("architecture.md"):
                return httpx.Response(200, text="# Architecture\nKeep calc.py pure functions. Tests in tests/.")
            return httpx.Response(404)
        self.sent.append(json.loads(request.content))
        return httpx.Response(200, json={"accepted": True, "duplicate": False})

    def of(self, type_, stage=None):
        return [m for m in self.sent if m["type"] == type_ and (stage is None or m["stage"] == stage)]


def call(name, **args):
    return ToolCall(id=f"c-{name}-{len(json.dumps(args))}", name=name, arguments=args, raw_arguments=json.dumps(args))


class FakeLLM:
    """Plays a script. Each entry: a Reply, or a function(messages) -> Reply. Charges cost_per_call."""

    def __init__(self, script, budget: Budget, cost_per_call=0.01, on_call=None):
        self.script, self.budget, self.cost, self.on_call = list(script), budget, cost_per_call, on_call
        self.seen: list[list[dict]] = []

    def chat(self, messages, *, tools=None, model="", json_mode=False, max_tokens=0):
        self.budget.check()
        self.seen.append([dict(m) for m in messages])
        if self.on_call:
            self.on_call(len(self.seen))
        if not self.script:
            tail = "\n---\n".join(str(m.get("content"))[:1500] for m in messages[-6:])
            raise AssertionError(f"script ran out; last messages:\n{tail}")
        step = self.script.pop(0)
        r = step(messages) if callable(step) else step
        self.budget.charge(self.cost)
        return r


PLAN = Reply(json.dumps({"understanding": "add subtracts", "kind": "bug", "steps": ["fix add", "regression test"],
                         "tests": ["tests/test_add.py"], "risks": [], "open_questions": []}))
APPROVE = Reply(json.dumps({"verdict": "approve", "criteria": [{"criterion": "add adds", "met": True}], "issues": []}))
FIX = Reply("", [call("read_file", path="calc.py"),
                 call("edit_file", path="calc.py", old_text="return a - b", new_text="return a + b"),
                 call("write_file", path="tests/test_add.py",
                      content="from calc import add\n\n\ndef test_add():\n    assert add(2, 3) == 5\n")])
VERIFY = Reply("", [call("verify")])
FINISH = Reply("", [call("finish", summary="Fix add: it subtracted.\nadd now returns a + b; regression test added.",
                         tests=["tests/test_add.py::test_add"])])


@pytest.fixture
def env(tmp_path):
    remote = make_remote(tmp_path)
    s = Settings(poa_url="http://poa", poa_token="poa-token", inbound_token="in-token",
                 database_url=f"sqlite:///{(tmp_path / 'ca.db').as_posix()}", work_dir=str(tmp_path / "work"),
                 repo_map={"calc": str(remote)}, sandbox="local", budget_usd=10.0, escalation_model="")
    store = Store(s.database_url)
    poa = FakePOA()
    m = Messenger(s, store, http=httpx.Client(transport=httpx.MockTransport(poa.handler)))
    return {"s": s, "store": store, "poa": poa, "m": m, "remote": remote, "tmp": tmp_path}


def branched(**over):
    msg = {"schema": "poa.msg/v1", "message_id": "MSG-git1", "request_id": "RUN-C0DE01", "tdrf_id": "TDRF-1",
           "task_key": "CALC-1", "from": "git", "to": "coding", "type": "handoff", "stage": "BRANCHED", "seq": 3,
           "idempotency_key": "git-CALC-1-branched",
           "payload": {"repo": "calc", "branch": "feature/CALC-1-fix-add", "base": "main",
                       "ticket": {"key": "CALC-1", "summary": "add() returns the wrong result",
                                  "type": "Bug", "acceptance_criteria": ["add(2, 3) == 5"]}}}
    msg.update(over)
    return msg


def worker_with(env, script, cost=0.01, on_call=None):
    holder = {}

    def llm_factory(s, budget):
        holder["llm"] = FakeLLM(script, budget, cost, on_call)
        return holder["llm"]

    def agent_factory(wid):
        return CodingAgent(env["s"], env["store"], env["m"], worker_id=wid, llm_factory=llm_factory,
                           sandbox_factory=lambda s, tree, image: LocalSandbox(tree, 300))

    return Worker(env["s"], env["store"], env["m"], agent_factory=agent_factory, name="w"), holder


def remote_file(env, branch, path):
    return git(env["remote"], "show", f"{branch}:{path}")


# ---------------------------------------------------------------------- toolchains
def test_toolchains_are_found_for_each_project_in_a_monorepo(tmp_path):
    (tmp_path / "pyproject.toml").write_text("[project]\nname='x'\n[tool.pytest.ini_options]\n")
    (tmp_path / "web").mkdir()
    (tmp_path / "web" / "package.json").write_text(json.dumps({"scripts": {"build": "vite build", "test": "vitest"}}))
    (tmp_path / "web" / "pnpm-lock.yaml").write_text("")
    (tmp_path / "svc").mkdir()
    (tmp_path / "svc" / "go.mod").write_text("module svc\n")
    (tmp_path / "jvm").mkdir()
    (tmp_path / "jvm" / "pom.xml").write_text("<project/>")
    (tmp_path / "node_modules" / "dep").mkdir(parents=True)
    (tmp_path / "node_modules" / "dep" / "package.json").write_text("{}")
    found = {(t.name, t.root): t for t in detect(tmp_path)}
    assert set(found) == {("python", "."), ("node", "web"), ("go", "svc"), ("maven", "jvm")}
    assert "pytest" in found[("python", ".")].test
    assert found[("node", "web")].test.endswith("pnpm test") and "pnpm install" in found[("node", "web")].setup
    assert found[("go", "svc")].test == "go test ./..."


def test_unknown_repositories_get_the_polyglot_fallback(tmp_path):
    (tmp_path / "main.zig").write_text("")
    [t] = detect(tmp_path)
    assert t.name == "unknown" and t.notes


def test_failed_tests_are_counted_across_frameworks():
    assert failure_count("all good", 0) == 0
    assert failure_count("===== 2 failed, 10 passed in 1s =====", 1) == 2
    assert failure_count("Tests:       3 failed, 40 passed, 43 total", 1) == 3
    assert failure_count("--- FAIL: TestA\n--- FAIL: TestB\nFAIL", 1) == 2
    assert failure_count("Tests run: 9, Failures: 1, Errors: 2, Skipped: 0", 1) == 3
    assert failure_count("error[E0425]: cannot find value", 101) is None


# ---------------------------------------------------------------------- inbound endpoint
def test_inbound_endpoint_checks_the_token_drops_repeats_and_queues_work(env):
    app = create_app(env["s"], env["store"], env["m"])
    c = TestClient(app)
    assert c.post("/messages", json=branched()).status_code == 401
    assert c.post("/messages", json=branched(), headers={"Authorization": "Bearer nope"}).status_code == 401
    h = {"Authorization": "Bearer in-token"}
    r = c.post("/messages", json=branched(), headers=h).json()
    assert r["accepted"] and r["job_id"].startswith("CJ-")
    assert c.post("/messages", json=branched(), headers=h).json()["duplicate"] is True
    assert c.post("/messages", json={"schema": "x"}, headers=h).status_code == 422
    [job] = env["store"].jobs_for("RUN-C0DE01")
    assert (job["status"], job["repo"], job["branch"], job["budget_usd"]) == ("queued", "calc", "feature/CALC-1-fix-add", 10.0)


# ---------------------------------------------------------------------- the whole job
def test_a_bug_is_fixed_proved_pushed_and_handed_to_testing(env):
    Inbox(env["s"], env["store"], env["m"]).handle(branched())
    w, h = worker_with(env, [PLAN, FIX, VERIFY, FINISH, APPROVE])
    assert w.run_once() == "done"

    assert "return a + b" in remote_file(env, "feature/CALC-1-fix-add", "calc.py")
    assert "test_add" in remote_file(env, "feature/CALC-1-fix-add", "tests/test_add.py")
    assert "return a - b" in remote_file(env, "main", "calc.py")          # main untouched

    first = h["llm"].seen[0][1]["content"]
    assert "Keep calc.py pure functions" in first                          # architecture from POA
    assert "add(2, 3) == 5" in first                                       # acceptance criteria
    assert "Baseline before your change" in first
    [coded] = env["poa"].of("handoff", "CODED")
    assert coded["to"] == "testing" and coded["from"] == "coding" and coded["request_id"] == "RUN-C0DE01"
    p = coded["payload"]
    assert p["branch"] == "feature/CALC-1-fix-add" and len(p["commit"]) == 40
    assert "tests/test_add.py" in p["files_changed"] and p["review"]["verdict"] == "approve"
    assert p["checks"]["python:."]["test"] == {"exit": 0, "failures": 0}
    assert 0 < p["cost_usd"] <= 10
    assert env["poa"].of("status")[0]["payload"]["state"] == "working"
    seqs = [m["seq"] for m in env["poa"].sent]
    assert seqs == sorted(seqs) and len(set(seqs)) == len(seqs)
    j = env["store"].jobs_for("RUN-C0DE01")[0]
    assert j["status"] == "done" and not (Path(env["s"].work_dir) / j["id"]).exists()


def test_finish_is_refused_until_the_tests_really_pass(env):
    Inbox(env["s"], env["store"], env["m"]).handle(branched())
    wrong = Reply("", [call("edit_file", path="calc.py", old_text="return a - b", new_text="return a * b"),
                       call("write_file", path="tests/test_add.py",
                            content="from calc import add\n\n\ndef test_add():\n    assert add(2, 3) == 5\n")])
    early = Reply("", [call("finish", summary="done")])

    def fix_after_refusal(messages):
        assert "finish was refused because verification failed" in messages[-1]["content"]
        assert "tests fail" in messages[-1]["content"]
        return Reply("", [call("edit_file", path="calc.py", old_text="def add(a, b):\n    return a * b",
                               new_text="def add(a, b):\n    return a + b")])

    w, _ = worker_with(env, [PLAN, wrong, early, fix_after_refusal, FINISH, APPROVE])
    assert w.run_once() == "done"
    assert "return a + b" in remote_file(env, "feature/CALC-1-fix-add", "calc.py")


def test_a_change_without_tests_gets_one_reminder(env):
    Inbox(env["s"], env["store"], env["m"]).handle(branched())
    only_code = Reply("", [call("edit_file", path="calc.py", old_text="return a - b", new_text="return a + b")])

    def add_test(messages):
        assert "No test was added or changed" in messages[-1]["content"]
        return FIX.__class__("", [FIX.tool_calls[2]])

    w, _ = worker_with(env, [PLAN, only_code, FINISH, add_test, FINISH, APPROVE])
    assert w.run_once() == "done"


def test_reviewer_findings_go_back_to_the_coder(env):
    Inbox(env["s"], env["store"], env["m"]).handle(branched())
    reject = Reply(json.dumps({"verdict": "changes_needed", "issues": [
        {"severity": "major", "file": "calc.py", "problem": "no docstring for public API", "fix": "add one"}]}))

    def respond(messages):
        assert "independent reviewer found problems" in messages[-1]["content"]
        return Reply("", [call("edit_file", path="calc.py", old_text="def add(a, b):\n",
                               new_text='def add(a, b):\n    """Sum of a and b."""\n')])

    w, _ = worker_with(env, [PLAN, FIX, FINISH, reject, respond, FINISH, APPROVE])
    assert w.run_once() == "done"
    assert "Sum of a and b" in remote_file(env, "feature/CALC-1-fix-add", "calc.py")


# ---------------------------------------------------------------------- stopping for people
def test_budget_pauses_the_job_pushes_progress_and_asks_a_person(env):
    inbox = Inbox(env["s"], env["store"], env["m"])
    inbox.handle(branched())
    w, _ = worker_with(env, [PLAN, FIX, VERIFY, FINISH], cost=6.0)     # $10 budget: the 3rd call is refused
    assert w.run_once() == "waiting"
    j = env["store"].jobs_for("RUN-C0DE01")[0]
    assert j["status"] == "waiting" and j["spent_usd"] == 12.0
    [q] = env["poa"].of("question")
    assert "budget" in q["payload"]["question"] and q["payload"]["options"][0].startswith("Add $10")
    assert "work in progress" in git(env["remote"], "log", "-1", "--format=%s", "feature/CALC-1-fix-add")

    inbox.handle({**branched(), "type": "answer", "stage": "", "message_id": "MSG-a1", "idempotency_key": "a1",
                  "from": "poa", "reply_to": q["message_id"], "payload": {"answer": "Add $10 and continue"}})
    j = env["store"].jobs_for("RUN-C0DE01")[0]
    assert j["status"] == "queued" and j["budget_usd"] == 22.0

    def resumed(messages):
        assert "You are resuming earlier work" in messages[1]["content"]
        assert "Add $10 and continue" in messages[1]["content"]
        return Reply("", [call("verify")])

    w2, _ = worker_with(env, [resumed, FINISH, APPROVE], cost=0.5)
    assert w2.run_once() == "done"
    assert env["poa"].of("handoff", "CODED")


def test_the_model_can_ask_a_person_and_stop_answers_end_the_job(env):
    inbox = Inbox(env["s"], env["store"], env["m"])
    inbox.handle(branched())
    ask = Reply("", [call("ask_person", question="Should add() accept strings?", options=["Yes", "No"])])
    w, _ = worker_with(env, [PLAN, ask])
    assert w.run_once() == "waiting"
    [q] = env["poa"].of("question")
    assert q["payload"] == {"question": "Should add() accept strings?", "options": ["Yes", "No"]}
    inbox.handle({**branched(), "type": "answer", "stage": "", "message_id": "MSG-a2", "idempotency_key": "a2",
                  "from": "poa", "reply_to": q["message_id"], "payload": {"answer": "Stop"}})
    assert env["store"].jobs_for("RUN-C0DE01")[0]["status"] == "cancelled"


def test_cancel_stops_a_running_job_without_handing_off(env):
    inbox = Inbox(env["s"], env["store"], env["m"])
    inbox.handle(branched())

    def cancel_on(n):
        if n == 2:
            inbox.handle({**branched(), "type": "command", "stage": "", "message_id": "MSG-c", "from": "poa",
                          "idempotency_key": "c1", "payload": {"action": "cancel", "reason": "request cancelled"}})

    w, _ = worker_with(env, [PLAN, FIX, VERIFY, FINISH, APPROVE], on_call=cancel_on)
    assert w.run_once() == "cancelled"
    assert not env["poa"].of("handoff", "CODED")
    assert "return a - b" in remote_file(env, "feature/CALC-1-fix-add", "calc.py")


def test_rework_from_testing_carries_the_findings(env):
    inbox = Inbox(env["s"], env["store"], env["m"])
    inbox.handle(branched())
    w, _ = worker_with(env, [PLAN, FIX, FINISH, APPROVE])
    assert w.run_once() == "done"
    inbox.handle({**branched(), "from": "testing", "stage": "REWORK", "message_id": "MSG-t1", "idempotency_key": "t1",
                  "payload": {"failures": ["add(-1, -1) should be -2"], "report": "edge case"}})
    jobs = env["store"].jobs_for("RUN-C0DE01")
    assert [j["kind"] for j in jobs] == ["implement", "rework"]

    def check(messages):
        assert "Sent back by testing" in messages[1]["content"] and "add(-1, -1)" in messages[1]["content"]
        return PLAN

    edge = Reply("", [call("write_file", path="tests/test_add_negative.py",
                           content="from calc import add\n\n\ndef test_neg():\n    assert add(-1, -1) == -2\n")])
    w2, _ = worker_with(env, [check, edge, FINISH, APPROVE])
    assert w2.run_once() == "done"
    assert env["poa"].of("handoff", "CODED")[-1]["payload"]["rework"] is True


# ---------------------------------------------------------------------- safety and scale
def test_file_tools_stay_inside_the_repository(tmp_path):
    tree = tmp_path / "tree"
    tree.mkdir()
    (tree / "a.py").write_text("x = 1\n")
    ws = Workspace(tree, LocalSandbox(tree), detect(tree), verify=lambda: {"report": ""}, diff=lambda: "")
    for bad in ("../outside.txt", "/etc/passwd", "C:/Windows/win.ini", ".git/config", "sub/../../x"):
        with pytest.raises(ToolError):
            ws.t_write_file(bad, "x")
    assert ws.t_read_file("/work/a.py").startswith("a.py")
    with pytest.raises(ToolError, match="appears 2 times"):
        (tree / "b.py").write_text("y\ny\n")
        ws.t_edit_file("b.py", "y", "z")


def test_one_job_per_branch_and_stale_leases_are_requeued(env):
    st = env["store"]
    a = st.enqueue(request_id="R1", tdrf_id="", task_key="T1", repo="calc", branch="b1", base="main", kind="implement",
                   payload={}, budget_usd=10)
    b = st.enqueue(request_id="R2", tdrf_id="", task_key="T2", repo="calc", branch="b1", base="main", kind="implement",
                   payload={}, budget_usd=10)
    c = st.enqueue(request_id="R3", tdrf_id="", task_key="T3", repo="calc", branch="b2", base="main", kind="implement",
                   payload={}, budget_usd=10)
    assert st.claim("w1", 600)["id"] == a
    assert st.claim("w2", 600)["id"] == c          # b waits: its branch is busy
    assert st.claim("w3", 600) is None
    st.set(a, lease_until=0.0)                     # w1 died
    assert st.requeue_expired(3) == [(a, "queued")]
    assert st.claim("w3", 600)["id"] == a          # older job first; b still waits behind it
    st.finish(a, "done")
    assert st.claim("w4", 600)["id"] == b


def test_unreachable_poa_messages_wait_in_the_outbox(env):
    down = Messenger(env["s"], env["store"], http=httpx.Client(transport=httpx.MockTransport(
        lambda r: httpx.Response(503))))
    down.status({"id": "", "request_id": "RUN-X", "task_key": ""}, "working", "hello")
    assert len(env["store"].outbox_due()) == 0          # backed off
    row = env["store"].engine.connect().exec_driver_sql("select status, attempts from coding_outbox").first()
    assert tuple(row) == ("pending", 1)


def test_a_model_the_key_cannot_use_is_replaced_and_access_errors_are_permission_problems():
    import openai
    from types import SimpleNamespace as NS
    from coding_agent.llm import LLMUnavailable, OpenAIChat

    def refuse(status, text):
        return openai.APIStatusError(text, response=httpx.Response(status, request=httpx.Request("POST", "http://x")),
                                     body=None)

    class Completions:
        def __init__(self):
            self.models = []

        def create(self, **kw):
            self.models.append(kw["model"])
            if kw["model"] == "gpt-4.1":
                raise refuse(403, "Project does not have access to model gpt-4.1")
            if kw["model"] == "gpt-5":
                raise refuse(404, "The model gpt-5 has been deprecated")
            u = NS(prompt_tokens=1_000_000, completion_tokens=0, prompt_tokens_details=NS(cached_tokens=500_000))
            return NS(choices=[NS(message=NS(content="ok", tool_calls=None), finish_reason="stop")], usage=u)

    comp = Completions()
    s = Settings(model="gpt-4.1", fallback_models=["gpt-5", "gpt-4.1-mini"])
    OpenAIChat.unavailable = {}
    llm = OpenAIChat(s, Budget(10), client=NS(chat=NS(completions=comp)))
    r = llm.chat([{"role": "user", "content": "hi"}])
    assert (r.model, comp.models) == ("gpt-4.1-mini", ["gpt-4.1", "gpt-5", "gpt-4.1-mini"])
    assert r.cost_usd == pytest.approx(0.5 * 0.40 + 0.5 * 0.10)       # cached half at the cached price
    llm.chat([{"role": "user", "content": "again"}])
    assert comp.models[-1] == "gpt-4.1-mini"                           # learnt: no second refusal

    class Refusing:
        def create(self, **kw):
            raise refuse(401, "Incorrect API key provided")
    with pytest.raises(LLMUnavailable) as e:
        OpenAIChat(s, Budget(10), client=NS(chat=NS(completions=Refusing()))).chat([{"role": "user", "content": "x"}])
    assert e.value.permission
    OpenAIChat.unavailable = {}
