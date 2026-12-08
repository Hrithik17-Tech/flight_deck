"""Isolated workspaces for task execution (MP §18 execution boundaries, §12 evidence).

* Per run: a private base repository at <home>/workspaces/<run>/base. For a git project it is a local
  clone of the committed state; otherwise a copy of the files with a baseline commit. The user's own
  project directory is never modified.
* Per task attempt: a git worktree on its own branch, cut from the current base HEAD (so it already
  contains every verified upstream change).
* After verification the attempt branch is merged into the base; a merge conflict is an execution
  failure, never silently resolved.
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

from ..intel.scanner import EXCLUDE_DIRS

GIT = ["git", "-c", "user.name=POA", "-c", "user.email=poa@localhost", "-c", "core.autocrlf=false",
       "-c", "init.defaultBranch=main"]
IGNORE = "__pycache__/\n*.pyc\n.pytest_cache/\nnode_modules/\nbin/\nobj/\n.venv/\n"


class WorkspaceError(Exception):
    pass


def _git(cwd: Path, *args: str, check: bool = True, timeout: int = 120) -> subprocess.CompletedProcess:
    p = subprocess.run([*GIT, *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace",
                       timeout=timeout)
    if check and p.returncode != 0:
        raise WorkspaceError(f"git {' '.join(args)} failed: {p.stderr.strip()[:500]}")
    return p


@dataclass
class Diff:
    files: list[tuple[str, str]]       # (status A/M/D/R, path)
    patch: str

    @property
    def paths(self) -> set[str]:
        return {p for _, p in self.files}


class Workspaces:
    def __init__(self, home: Path):
        self.root = home / "workspaces"

    def base(self, rid: str) -> Path:
        return self.root / rid / "base"

    def ensure_base(self, rid: str, project_root: str) -> Path:
        base = self.base(rid)
        if (base / ".git").exists():
            return base
        base.parent.mkdir(parents=True, exist_ok=True)
        src = Path(project_root) if project_root else None
        is_repo = bool(src) and _git(src, "rev-parse", "--show-toplevel", check=False).stdout.strip() \
            and Path(_git(src, "rev-parse", "--show-toplevel").stdout.strip()).resolve() == src.resolve()
        if src and is_repo:
            _git(self.root, "clone", "--quiet", "--no-hardlinks", str(src.resolve()), str(base.resolve()))
        else:
            base.mkdir(parents=True, exist_ok=True)
            if src:
                for item in src.iterdir():
                    if item.name in EXCLUDE_DIRS:
                        continue
                    dst = base / item.name
                    if item.is_dir():
                        shutil.copytree(item, dst, ignore=shutil.ignore_patterns(*EXCLUDE_DIRS))
                    else:
                        shutil.copy2(item, dst)
            _git(base, "init", "--quiet")
        gi = base / ".gitignore"
        if not gi.exists() or "__pycache__" not in gi.read_text(encoding="utf-8", errors="replace"):
            with gi.open("a", encoding="utf-8") as f:
                f.write("\n" + IGNORE)
        _git(base, "add", "-A")
        _git(base, "commit", "--quiet", "--allow-empty", "-m", f"POA baseline for {rid}")
        return base

    def head(self, rid: str) -> str:
        return _git(self.base(rid), "rev-parse", "HEAD").stdout.strip()

    def create_attempt(self, rid: str, key: str, attempt: int) -> tuple[Path, str]:
        base = self.base(rid)
        path = self.root / rid / "tasks" / f"{key}-a{attempt}"
        branch = f"poa/{key}-a{attempt}"
        if path.exists():
            return path, _git(path, "merge-base", "HEAD", "main", check=False).stdout.strip() or self.head(rid)
        ref = self.head(rid)
        _git(base, "worktree", "add", "--quiet", "-b", branch, str(path.resolve()), ref)
        return path, ref

    def diff(self, path: Path, base_ref: str) -> Diff:
        _git(path, "add", "-A")
        names = _git(path, "diff", "--cached", "--name-status", "--no-renames", base_ref).stdout
        files = [(ln.split("\t")[0], ln.split("\t")[1]) for ln in names.splitlines() if "\t" in ln]
        patch = _git(path, "diff", "--cached", base_ref).stdout
        return Diff(files=files, patch=patch)

    def apply_patch(self, path: Path, patch: str) -> None:
        p = subprocess.run([*GIT, "apply", "--whitespace=nowarn", "-"], cwd=path, input=patch, text=True,
                           capture_output=True, encoding="utf-8")
        if p.returncode != 0:
            raise WorkspaceError(f"patch does not apply: {p.stderr.strip()[:400]}")

    def commit_attempt(self, path: Path, message: str) -> str:
        _git(path, "add", "-A")
        _git(path, "commit", "--quiet", "--allow-empty", "-m", message)
        return _git(path, "rev-parse", "HEAD").stdout.strip()

    def merge(self, rid: str, key: str, attempt: int, message: str) -> str:
        base = self.base(rid)
        p = _git(base, "merge", "--no-ff", "-m", message, f"poa/{key}-a{attempt}", check=False)
        if p.returncode != 0:
            _git(base, "merge", "--abort", check=False)
            raise WorkspaceError(f"merge conflict integrating {key} attempt {attempt}: {p.stdout.strip()[:300]}")
        return self.head(rid)

    def read_file(self, path: Path, rel: str, limit: int = 60_000) -> str | None:
        target = (path / rel).resolve()
        if not str(target).startswith(str(path.resolve())) or not target.is_file():
            return None
        return target.read_text(encoding="utf-8", errors="replace")[:limit]

    def list_files(self, path: Path, limit: int = 400) -> list[str]:
        out = _git(path, "ls-files", check=False).stdout.splitlines()
        return out[:limit]


def detect_test_command(project_root: str) -> str:
    """Best-effort default; a run can override it. `{python}` is replaced by POA's interpreter."""
    if not project_root:
        return ""
    root = Path(project_root)
    if any(root.glob("**/test_*.py")) or any(root.glob("**/*_test.py")):
        return "{python} -m pytest -q -p no:cacheprovider"
    if any(root.glob("*.sln")) or any(root.glob("**/*Tests.csproj")):
        return "dotnet test --nologo"
    pkg = root / "package.json"
    if pkg.exists() and '"test"' in pkg.read_text(encoding="utf-8", errors="replace"):
        return "npm test --silent"
    return ""


def run_command(cwd: Path, command: str, timeout: int = 600) -> tuple[int, str]:
    if not command:
        return 0, ""
    cmd = command.replace("{python}", f'"{sys.executable}"')
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
    try:
        p = subprocess.run(cmd, cwd=cwd, shell=True, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=timeout, env=env)
    except subprocess.TimeoutExpired:
        return 124, f"command timed out after {timeout}s: {command}"
    out = (p.stdout + "\n" + p.stderr).strip()
    return p.returncode, out[-6000:]
