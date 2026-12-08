"""The tools the model works with. File tools act on the work tree on the host (fast, contained to the tree);
`run` executes in the sandbox. Every path is checked to stay inside the repository and out of git metadata."""
from __future__ import annotations

import fnmatch
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Callable

from .sandbox import Sandbox, clip
from .toolchains import SKIP_DIRS, Toolchain

MAX_READ_LINES = 800
MAX_WRITE_BYTES = 1_000_000


class ToolError(Exception):
    pass


def _fn(name: str, description: str, properties: dict, required: list[str]) -> dict:
    return {"type": "function", "function": {"name": name, "description": description, "parameters": {
        "type": "object", "properties": properties, "required": required, "additionalProperties": False}}}


SCHEMAS = [
    _fn("list_files", "List files and folders under a path of the repository (build output and dependencies are "
        "skipped).", {"path": {"type": "string"}, "depth": {"type": "integer", "minimum": 1, "maximum": 6}}, ["path"]),
    _fn("read_file", f"Read a text file with line numbers. At most {MAX_READ_LINES} lines per call; use start_line "
        "and end_line for long files.", {"path": {"type": "string"}, "start_line": {"type": "integer"},
                                         "end_line": {"type": "integer"}}, ["path"]),
    _fn("search", "Search file contents with a regular expression (ripgrep syntax). Use it to find definitions, "
        "callers, routes, config keys and tests before changing code.",
        {"pattern": {"type": "string"}, "path": {"type": "string"},
         "glob": {"type": "string", "description": "only files matching this glob, e.g. *.py"}}, ["pattern"]),
    _fn("write_file", "Create a file or replace its whole content. Prefer edit_file for changes to existing files.",
        {"path": {"type": "string"}, "content": {"type": "string"}}, ["path", "content"]),
    _fn("edit_file", "Replace an exact piece of text in a file. old_text must appear exactly once unless "
        "replace_all is true; include enough surrounding lines to make it unique. Keep indentation exact.",
        {"path": {"type": "string"}, "old_text": {"type": "string"}, "new_text": {"type": "string"},
         "replace_all": {"type": "boolean"}}, ["path", "old_text", "new_text"]),
    _fn("delete_file", "Delete a file.", {"path": {"type": "string"}}, ["path"]),
    _fn("run", "Run a shell command in the sandbox (the repository is the working tree; there is no git metadata). "
        "Use it to run single tests, reproduce bugs, install a missing dev dependency or check a build.",
        {"command": {"type": "string"}, "cwd": {"type": "string", "description": "folder relative to the repo root"},
         "toolchain": {"type": "string", "description": "which toolchain's image to use (by name); default the first"},
         "timeout_seconds": {"type": "integer", "minimum": 10, "maximum": 3600}}, ["command"]),
    _fn("verify", "Run the full check (build, tests, lint for every toolchain) and compare it with the state "
        "before your changes. Call it before finish.", {}, []),
    _fn("show_diff", "Show your changes so far as a unified diff.", {}, []),
    _fn("ask_person", "Ask the requester a question when the requirement or architecture is genuinely ambiguous "
        "and a wrong guess would be costly. Work stops until they answer. Do not ask about things you can find out "
        "from the code.", {"question": {"type": "string"},
                          "options": {"type": "array", "items": {"type": "string"}}}, ["question"]),
    _fn("finish", "Finish the task once verify passes. Summarise what you changed and why, how it follows the "
        "architecture, which tests prove it, and anything the reviewer must know.",
        {"summary": {"type": "string"}, "tests": {"type": "array", "items": {"type": "string"},
                                                  "description": "tests added or changed"},
         "follow_ups": {"type": "array", "items": {"type": "string"}}}, ["summary"]),
]


class Stop(Exception):
    """Raised by ask_person / finish to leave the tool loop."""

    def __init__(self, kind: str, data: dict):
        super().__init__(kind)
        self.kind, self.data = kind, data


class Workspace:
    def __init__(self, tree: Path, sandbox: Sandbox, toolchains: list[Toolchain],
                 verify: Callable[[], dict], diff: Callable[[], str]):
        self.tree = Path(tree).resolve()
        self.sandbox = sandbox
        self.toolchains = toolchains
        self._verify = verify
        self._diff = diff
        self.files_written: set[str] = set()
        self.files_read: set[str] = set()

    # ------------------------------------------------------------------ paths
    def path(self, rel: str, must_exist: bool = False) -> Path:
        rel = (rel or ".").replace("\\", "/").strip()
        if rel == "/work" or rel.startswith("/work/"):
            rel = rel[5:].lstrip("/") or "."   # the model may use the sandbox path /work/...
        elif rel.startswith("/") or re.match(r"^[A-Za-z]:", rel):
            raise ToolError(f"{rel}: use paths relative to the repository root")
        p = (self.tree / rel).resolve()
        try:
            r = p.relative_to(self.tree)
        except ValueError:
            raise ToolError(f"{rel}: outside the repository") from None
        if r.parts and r.parts[0] == ".git":
            raise ToolError("git metadata is not editable")
        if must_exist and not p.exists():
            raise ToolError(f"{rel}: no such file or folder")
        return p

    def rel(self, p: Path) -> str:
        return p.relative_to(self.tree).as_posix() or "."

    def toolchain_for(self, cwd: str = ".", name: str | None = None) -> Toolchain:
        if name:
            for t in self.toolchains:
                if t.name == name or f"{t.name}:{t.root}" == name:
                    return t
        c = self.rel(self.path(cwd))
        fits = [t for t in self.toolchains if t.root == "." or c == t.root or c.startswith(t.root + "/")]
        return max(fits, key=lambda t: 0 if t.root == "." else len(t.root)) if fits else self.toolchains[0]

    # ------------------------------------------------------------------ dispatch
    def call(self, name: str, args: dict) -> str:
        fn = getattr(self, f"t_{name}", None)
        if fn is None:
            raise ToolError(f"unknown tool {name}")
        try:
            return fn(**args)
        except TypeError as e:
            raise ToolError(f"bad arguments for {name}: {e}") from None

    # ------------------------------------------------------------------ tools
    def t_list_files(self, path: str = ".", depth: int = 2) -> str:
        root = self.path(path, must_exist=True)
        if root.is_file():
            return self.rel(root)
        out: list[str] = []

        def walk(d: Path, level: int):
            try:
                items = sorted(d.iterdir(), key=lambda p: (p.is_file(), p.name.lower()))
            except OSError:
                return
            for p in items:
                if p.name in SKIP_DIRS or p.name == ".git":
                    continue
                if len(out) >= 500:
                    return
                if p.is_dir():
                    out.append("  " * level + p.name + "/")
                    if level + 1 < depth:
                        walk(p, level + 1)
                else:
                    out.append("  " * level + p.name)

        walk(root, 0)
        if len(out) >= 500:
            out.append("... (cut at 500 entries; list a sub-folder)")
        return "\n".join(out) or "(empty)"

    def t_read_file(self, path: str, start_line: int = 1, end_line: int | None = None) -> str:
        p = self.path(path, must_exist=True)
        if p.is_dir():
            return self.t_list_files(path, 1)
        raw = p.read_bytes()
        if b"\0" in raw[:8000]:
            return f"{path}: binary file ({len(raw)} bytes)"
        lines = raw.decode("utf-8", errors="replace").splitlines()
        start = max(1, int(start_line or 1))
        end = min(len(lines), int(end_line) if end_line else start + MAX_READ_LINES - 1, start + MAX_READ_LINES - 1)
        self.files_read.add(self.rel(p))
        body = "\n".join(f"{i:>5}  {lines[i - 1]}" for i in range(start, end + 1))
        more = f"\n... ({len(lines) - end} more lines; read from line {end + 1})" if end < len(lines) else ""
        return f"{self.rel(p)} ({len(lines)} lines)\n{body}{more}"

    def t_search(self, pattern: str, path: str = ".", glob: str | None = None) -> str:
        root = self.path(path, must_exist=True)
        rg = shutil.which("rg")
        if rg:
            argv = [rg, "-n", "--no-heading", "--color=never", "-M", "300", "--max-count", "50"]
            for d in SKIP_DIRS:
                argv += ["-g", f"!{d}/"]
            if glob:
                argv += ["-g", glob]
            argv += ["-e", pattern, str(root)]
            r = subprocess.run(argv, capture_output=True, text=True, errors="replace", timeout=120)
            if r.returncode == 2:
                raise ToolError(f"search failed: {r.stderr.strip()[:300]}")
            lines = [ln.replace(str(self.tree) + os.sep, "").replace("\\", "/") for ln in r.stdout.splitlines()]
        else:
            try:
                rx = re.compile(pattern)
            except re.error as e:
                raise ToolError(f"bad pattern: {e}") from None
            lines = []
            for dirpath, dirnames, filenames in os.walk(root):
                dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and d != ".git"]
                for f in filenames:
                    if glob and not fnmatch.fnmatch(f, glob):
                        continue
                    fp = Path(dirpath) / f
                    try:
                        for i, ln in enumerate(fp.read_text(encoding="utf-8", errors="ignore").splitlines(), 1):
                            if rx.search(ln):
                                lines.append(f"{self.rel(fp)}:{i}:{ln[:300]}")
                    except OSError:
                        continue
        if not lines:
            return "no matches"
        extra = f"\n... ({len(lines) - 200} more matches; narrow the search)" if len(lines) > 200 else ""
        return "\n".join(lines[:200]) + extra

    def t_write_file(self, path: str, content: str) -> str:
        if len(content.encode()) > MAX_WRITE_BYTES:
            raise ToolError("file too large for one write")
        p = self.path(path)
        p.parent.mkdir(parents=True, exist_ok=True)
        existed = p.exists()
        p.write_text(content, encoding="utf-8", newline="")
        self.files_written.add(self.rel(p))
        return f"{'replaced' if existed else 'created'} {self.rel(p)} ({content.count(chr(10)) + 1} lines)"

    def t_edit_file(self, path: str, old_text: str, new_text: str, replace_all: bool = False) -> str:
        p = self.path(path, must_exist=True)
        text = p.read_text(encoding="utf-8", errors="replace")
        n = text.count(old_text) if old_text else 0
        if n == 0:
            # tolerate a different line-ending style
            if "\r\n" in text and old_text.replace("\r\n", "\n").replace("\n", "\r\n") in text:
                old_text = old_text.replace("\r\n", "\n").replace("\n", "\r\n")
                new_text = new_text.replace("\r\n", "\n").replace("\n", "\r\n")
                n = text.count(old_text)
        if n == 0:
            raise ToolError(f"old_text not found in {path}. Read the file again and copy the text exactly.")
        if n > 1 and not replace_all:
            raise ToolError(f"old_text appears {n} times in {path}; add surrounding lines or set replace_all")
        p.write_text(text.replace(old_text, new_text) if replace_all else text.replace(old_text, new_text, 1),
                     encoding="utf-8", newline="")
        self.files_written.add(self.rel(p))
        return f"edited {self.rel(p)} ({n if replace_all else 1} replacement{'s' if replace_all and n > 1 else ''})"

    def t_delete_file(self, path: str) -> str:
        p = self.path(path, must_exist=True)
        if p.is_dir():
            raise ToolError("delete files one by one")
        p.unlink()
        self.files_written.add(self.rel(p))
        return f"deleted {self.rel(p)}"

    def t_run(self, command: str, cwd: str = ".", toolchain: str | None = None, timeout_seconds: int | None = None) -> str:
        self.path(cwd, must_exist=True)
        tc = self.toolchain_for(cwd, toolchain)
        setup = self.sandbox.setup_once(tc)
        r = self.sandbox.run(command, cwd=cwd, image=tc.image, timeout=timeout_seconds)
        pre = f"(dependency install: exit {setup.exit_code})\n" if setup and setup.exit_code else ""
        return f"{pre}exit code {r.exit_code} ({r.seconds:.0f}s){' TIMED OUT' if r.timed_out else ''}\n{clip(r.output, 10000)}"

    def t_verify(self) -> str:
        v = self._verify()
        return v["report"]

    def t_show_diff(self) -> str:
        return self._diff() or "(no changes yet)"

    def t_ask_person(self, question: str, options: list[str] | None = None) -> str:
        raise Stop("ask", {"question": question, "options": options or []})

    def t_finish(self, summary: str, tests: list[str] | None = None, follow_ups: list[str] | None = None) -> str:
        raise Stop("finish", {"summary": summary, "tests": tests or [], "follow_ups": follow_ups or []})
