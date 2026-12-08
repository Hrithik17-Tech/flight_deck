"""Git on the worker host. The token never enters the sandbox, argv or .git/config.

The work tree and the git directory are kept apart (`--separate-git-dir`) and the `.git` pointer file is removed
from the tree, so only the plain files are mounted into the sandbox.
"""
from __future__ import annotations

import base64
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

MAX_FILE_BYTES = 2_000_000
ARTIFACTS = ["__pycache__/", "*.pyc", ".pytest_cache/", ".mypy_cache/", ".ruff_cache/", ".tox/", ".venv/",
             "node_modules/", ".next/", ".turbo/", ".gradle/", ".dart_tool/", ".coverage", "*.class", "*.o", "*.obj"]


def rmtree(path: Path) -> None:
    """Delete a folder, including git's read-only object files (Windows refuses those otherwise)."""
    def onerror(func, p, _exc):
        try:
            os.chmod(p, 0o700)
            func(p)
        except OSError:
            pass
    if Path(path).exists():
        shutil.rmtree(path, onerror=onerror)


class GitError(RuntimeError):
    pass


def _redact(text: str, token: str) -> str:
    if token:
        text = text.replace(token, "***")
    return re.sub(r"(https?://)[^/@\s]+@", r"\1***@", text)


class Repo:
    def __init__(self, job_dir: Path, url: str, token: str = "", author: str = "Coding Agent <coding@localhost>"):
        self.job_dir = Path(job_dir)
        self.tree = self.job_dir / "tree"
        self.gitdir = self.job_dir / "git"
        self.url, self.token = url, token
        m = re.match(r"\s*(.*?)\s*<([^>]+)>", author)
        self.author_name, self.author_email = (m.group(1), m.group(2)) if m else (author, "coding@localhost")
        self.start_sha = ""
        self._nohooks = Path(tempfile.mkdtemp(prefix="nohooks-"))

    # ------------------------------------------------------------------ plumbing
    def _env(self) -> dict:
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_CONFIG_")}
        env["GIT_TERMINAL_PROMPT"] = "0"
        if self.token and self.url.startswith("https://"):
            basic = base64.b64encode(f"x-access-token:{self.token}".encode()).decode()
            env.update({"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "http.extraheader",
                        "GIT_CONFIG_VALUE_0": f"Authorization: Basic {basic}"})
        return env

    def git(self, *args: str, check: bool = True, tree: bool = True, timeout: int = 900) -> str:
        argv = ["git", "-c", f"core.hooksPath={self._nohooks}", "-c", "core.fsmonitor=false",
                "-c", "protocol.file.allow=always"]
        if tree:
            argv += [f"--git-dir={self.gitdir}", f"--work-tree={self.tree}"]
        argv += list(args)
        r = subprocess.run(argv, capture_output=True, text=True, errors="replace", env=self._env(),
                           cwd=self.tree if tree and self.tree.exists() else self.job_dir, timeout=timeout)
        if check and r.returncode != 0:
            raise GitError(_redact(f"git {args[0]} failed: {r.stderr.strip() or r.stdout.strip()}", self.token)[:2000])
        return r.stdout

    # ------------------------------------------------------------------ lifecycle
    def clone(self, branch: str, base: str = "main") -> None:
        if self.job_dir.exists():
            rmtree(self.job_dir)
        self.job_dir.mkdir(parents=True)
        extra = ["--filter=blob:none"] if self.url.startswith("http") else []
        self.git("clone", "--no-checkout", f"--separate-git-dir={self.gitdir}", *extra, self.url, str(self.tree),
                 tree=False)
        dot_git = self.tree / ".git"
        if dot_git.is_file():
            dot_git.unlink()
        # build output and caches never go into a commit, even when the repo has no .gitignore for them
        (self.gitdir / "info").mkdir(exist_ok=True)
        with open(self.gitdir / "info" / "exclude", "a", encoding="utf-8") as f:
            f.write("\n" + "\n".join(ARTIFACTS) + "\n")
        remote_branches = self.git("ls-remote", "--heads", "origin")
        if f"refs/heads/{branch}" in remote_branches:
            self.git("checkout", "-B", branch, f"origin/{branch}")
        else:
            # the Git agent normally creates the branch; if it is missing, start it from base
            start = f"origin/{base}" if f"refs/heads/{base}" in remote_branches else "HEAD"
            self.git("checkout", "-B", branch, start)
        self.branch = branch
        self.base = base
        self.start_sha = self.git("rev-parse", "HEAD").strip()
        try:
            self.base_sha = self.git("merge-base", "HEAD", f"origin/{base}").strip()
        except GitError:
            self.base_sha = self.start_sha

    def close(self) -> None:
        shutil.rmtree(self._nohooks, ignore_errors=True)

    # ------------------------------------------------------------------ changes
    def stage(self) -> list[str]:
        """Stage every change; refuse files that are too big to be source. Returns warnings."""
        warnings = []
        self.git("add", "-A")
        for line in self.git("diff", "--cached", "--name-only", "--diff-filter=AM", "-z").split("\0"):
            if not line:
                continue
            p = self.tree / line
            if p.is_file() and p.stat().st_size > MAX_FILE_BYTES:
                self.git("reset", "-q", "--", line)
                warnings.append(f"left out {line}: larger than {MAX_FILE_BYTES // 1_000_000} MB")
        return warnings

    def changed_files(self, since: str = "") -> list[str]:
        self.git("add", "-A")
        out = self.git("diff", "--cached", "--name-status", since or self.start_sha)
        return [ln.split("\t", 1)[1] if "\t" in ln else ln for ln in out.splitlines() if ln.strip()]

    def diff(self, since: str = "", limit: int = 60000) -> str:
        self.git("add", "-A")
        d = self.git("diff", "--cached", "--stat", "-p", since or self.start_sha)
        return d if len(d) <= limit else d[:limit] + f"\n... [diff cut, {len(d) - limit} more characters]"

    def commit(self, message: str) -> str | None:
        warnings = self.stage()
        if not self.git("diff", "--cached", "--name-only").strip():
            return None
        self.git("-c", f"user.name={self.author_name}", "-c", f"user.email={self.author_email}",
                 "commit", "-q", "-m", message + ("\n\n" + "\n".join(warnings) if warnings else ""))
        return self.git("rev-parse", "HEAD").strip()

    def push(self) -> str:
        try:
            self.git("push", "origin", f"HEAD:refs/heads/{self.branch}")
        except GitError:
            # someone else pushed to the branch: replay our commits on top, then push again
            self.git("fetch", "origin", self.branch)
            try:
                self.git("rebase", f"origin/{self.branch}")
            except GitError as e:
                self.git("rebase", "--abort", check=False)
                raise GitError(f"the branch changed on the remote and our commits conflict with it: {e}") from None
            self.git("push", "origin", f"HEAD:refs/heads/{self.branch}")
        return self.git("rev-parse", "HEAD").strip()

    def head(self) -> str:
        return self.git("rev-parse", "HEAD").strip()
