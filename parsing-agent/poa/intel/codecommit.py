"""CodeCommit reader (delivery plan A4): a read-only snapshot of an AWS CodeCommit repository for gap analysis.

POA needs only read access (Track H's read-only role): codecommit:GetBranch, GetCommit, GetFolder, GetFile /
GetBlob. Nothing is cloned with credentials that could push. The files at one commit are packed into an in-memory
zip and handed to the same path as an uploaded project (poa.intel.archive): stored once by sha256, extracted
defensively into POA's scratch space, scanned read-only, and named `codecommit:<repo>@<commit>` in every handoff.

The Context Agent (Repo Relay, Track E) writes `repo-context.md` into the repository. When it is there, POA reads it
as project context for gap analysis (not as requirements): it is shown to the analyst labelled as the Context Agent's
summary, and the snapshot it describes is named.

Usage: `codecommit://<repo>[@<branch>]` wherever a project repository URL is accepted (API `project_repo`, CLI
`--project-repo`), region from POA_CODECOMMIT_REGION or AWS_REGION, credentials from the usual AWS chain (an
assumed read-only role on AWS; a profile locally).
"""
from __future__ import annotations

import io
import os
import re
import zipfile
from pathlib import PurePosixPath

from .archive import MAX_ARCHIVE_BYTES, ArchiveError, ProjectArchive

URL = re.compile(r"^codecommit://(?P<repo>[A-Za-z0-9._-]{1,100})(?:@(?P<ref>[A-Za-z0-9_./-]{1,200}))?/?$")
MAX_FILES = 5000
MAX_FILE_BYTES = 1_000_000
SKIP_DIRS = {".git", "node_modules", "bin", "obj", "dist", "build", ".venv", "venv", "__pycache__", "packages"}
SKIP_EXT = {".png", ".jpg", ".jpeg", ".gif", ".ico", ".pdf", ".zip", ".dll", ".exe", ".so", ".jar", ".woff", ".woff2",
            ".ttf", ".mp4", ".mp3", ".lock"}
CONTEXT_FILES = ("repo-context.md", ".pipeline/repo-context.md", "docs/repo-context.md")


def is_codecommit(url: str) -> bool:
    return bool(URL.match((url or "").strip()))


def _client(region: str | None = None):
    try:
        import boto3  # type: ignore
    except ImportError as e:
        raise ArchiveError("reading CodeCommit needs boto3 (pip install boto3) and AWS credentials") from e
    return boto3.client("codecommit", region_name=region or os.environ.get("POA_CODECOMMIT_REGION")
                        or os.environ.get("AWS_REGION") or "ap-south-1")


def from_codecommit(url: str, client=None) -> ProjectArchive:
    m = URL.match((url or "").strip())
    if not m:
        raise ArchiveError("give a CodeCommit repository as codecommit://<repo> or codecommit://<repo>@<branch>")
    repo, ref = m["repo"], m["ref"] or ""
    cc = client or _client()
    try:
        if not ref:
            ref = cc.get_repository(repositoryName=repo)["repositoryMetadata"].get("defaultBranch") or "main"
        commit = cc.get_branch(repositoryName=repo, branchName=ref)["branch"]["commitId"]
    except ArchiveError:
        raise
    except Exception as e:
        raise ArchiveError(f"CodeCommit {repo}@{ref or 'default'}: {type(e).__name__}: {str(e)[:200]}")
    buf = io.BytesIO()
    count, total = 0, 0
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        stack = ["/"]
        while stack:
            folder = stack.pop()
            listing = cc.get_folder(repositoryName=repo, commitSpecifier=commit, folderPath=folder)
            for sub in listing.get("subFolders", []):
                if PurePosixPath(sub["absolutePath"]).name not in SKIP_DIRS:
                    stack.append(sub["absolutePath"])
            for f in listing.get("files", []):
                path = f["absolutePath"].lstrip("/")
                if PurePosixPath(path).suffix.lower() in SKIP_EXT:
                    continue
                if count >= MAX_FILES:
                    raise ArchiveError(f"repository has more than {MAX_FILES} readable files; narrow it with a branch "
                                       "that holds the code POA should scan")
                blob = cc.get_blob(repositoryName=repo, blobId=f["blobId"])["content"]
                if len(blob) > MAX_FILE_BYTES:
                    continue
                total += len(blob)
                if total > MAX_ARCHIVE_BYTES * 5:
                    raise ArchiveError("repository snapshot is too large to scan")
                z.writestr(path, blob)
                count += 1
    data = buf.getvalue()
    if count == 0:
        raise ArchiveError(f"CodeCommit {repo}@{ref} has no readable files")
    return ProjectArchive(data=data, name=repo, source=f"codecommit:{repo}@{ref}", commit=commit)


def repo_context(project_root) -> tuple[str, str]:
    """The Context Agent's repo-context.md in a project folder: (relative path, text) or ("", "")."""
    if not project_root:
        return "", ""
    from pathlib import Path
    root = Path(project_root)
    for rel in CONTEXT_FILES:
        f = root / rel
        if f.is_file() and f.stat().st_size <= 200_000:
            try:
                return rel, f.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
    return "", ""
