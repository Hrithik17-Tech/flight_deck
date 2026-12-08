"""Existing projects as archives (MP §5): a .zip upload or a public GitHub repository, for hosts that cannot read
the user's disk (the Vercel deployment) and for anyone who does not want to point POA at a working copy.

The archive is stored once in the database by sha256 and extracted read-only into POA's own scratch space, so the
project scanner and read-only agents work exactly as they do on a local folder. Extraction is defensive: no absolute
paths, no `..`, no symlinks, bounded file count and size (zip bombs), and a single top-level folder (GitHub's
`owner-repo-sha/`) is stripped.
"""
from __future__ import annotations

import hashlib
import io
import re
import shutil
import stat
import zipfile
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

MAX_ARCHIVE_BYTES = 20_000_000          # compressed
MAX_EXTRACTED_BYTES = 200_000_000       # uncompressed, all files
MAX_ENTRIES = 30_000
MAX_RATIO = 200                         # uncompressed / compressed per entry (zip bomb)
GITHUB_URL = re.compile(r"^https://github\.com/(?P<owner>[A-Za-z0-9-]{1,39})/(?P<repo>[A-Za-z0-9_.-]{1,100}?)(?:\.git)?"
                        r"(?:/tree/(?P<ref>[A-Za-z0-9_./-]{1,200}))?/?$")


class ArchiveError(Exception):
    pass


@dataclass
class ProjectArchive:
    data: bytes
    name: str                 # project id suggestion
    source: str               # "upload:<file>" | "github:<owner>/<repo>@<ref>"
    commit: str = ""          # GitHub commit sha when known

    @property
    def sha256(self) -> str:
        return hashlib.sha256(self.data).hexdigest()

    def describe(self) -> dict:
        return {"sha256": self.sha256, "name": self.name, "source": self.source, "commit": self.commit,
                "bytes": len(self.data)}


def _members(z: zipfile.ZipFile) -> list[tuple[zipfile.ZipInfo, PurePosixPath]]:
    infos = z.infolist()
    if len(infos) > MAX_ENTRIES:
        raise ArchiveError(f"archive has {len(infos)} entries; the limit is {MAX_ENTRIES}")
    total = 0
    out = []
    for info in infos:
        if info.is_dir():
            continue
        mode = info.external_attr >> 16
        if stat.S_ISLNK(mode):
            continue                                   # symlinks could point outside the project
        name = info.filename.replace("\\", "/")
        p = PurePosixPath(name)
        if p.is_absolute() or ".." in p.parts or re.match(r"^[A-Za-z]:", name):
            raise ArchiveError(f"unsafe path in archive: {name}")
        if info.compress_size and info.file_size / max(info.compress_size, 1) > MAX_RATIO and info.file_size > 1_000_000:
            raise ArchiveError(f"{name} expands {info.file_size // max(info.compress_size, 1)}x; refusing (zip bomb?)")
        total += info.file_size
        if total > MAX_EXTRACTED_BYTES:
            raise ArchiveError(f"archive expands beyond {MAX_EXTRACTED_BYTES // 1_000_000} MB")
        out.append((info, p))
    if not out:
        raise ArchiveError("archive contains no files")
    tops = {p.parts[0] for _, p in out}
    if len(tops) == 1 and all(len(p.parts) > 1 for _, p in out):   # strip GitHub's "owner-repo-sha/" folder
        out = [(i, PurePosixPath(*p.parts[1:])) for i, p in out]
    return out


def open_zip(data: bytes) -> zipfile.ZipFile:
    if len(data) > MAX_ARCHIVE_BYTES:
        raise ArchiveError(f"archive is {len(data) // 1_000_000} MB; the limit is {MAX_ARCHIVE_BYTES // 1_000_000} MB")
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise ArchiveError("not a .zip archive")
    _members(z)                                       # validate early, before anything is stored
    return z


def from_upload(data: bytes, filename: str) -> ProjectArchive:
    open_zip(data)
    stem = re.sub(r"[^A-Za-z0-9_.-]+", "-", Path(filename).stem).strip("-") or "uploaded-project"
    return ProjectArchive(data=data, name=stem, source=f"upload:{Path(filename).name}")


def extract(data: bytes, dest: Path) -> int:
    """Extract into `dest` (created fresh). Returns the number of files written."""
    z = open_zip(data)
    tmp = dest.with_name(dest.name + ".partial")
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)
    n = 0
    for info, rel in _members(z):
        target = tmp.joinpath(*rel.parts)
        if not str(target.resolve()).startswith(str(tmp.resolve())):
            raise ArchiveError(f"unsafe path in archive: {info.filename}")
        target.parent.mkdir(parents=True, exist_ok=True)
        with z.open(info) as src, open(target, "wb") as out:
            shutil.copyfileobj(src, out, 1 << 16)
        n += 1
    shutil.rmtree(dest, ignore_errors=True)
    tmp.rename(dest)
    return n


def from_github(url: str, timeout: float = 60.0) -> ProjectArchive:
    """Download a public GitHub repository (default branch, or the ref in a /tree/<ref> URL). Only github.com and
    GitHub's own download host are contacted, so the URL cannot be used to reach other servers."""
    import httpx
    m = GITHUB_URL.match(url.strip())
    if not m:
        raise ArchiveError("give a public GitHub repository URL like https://github.com/owner/repo "
                           "(optionally .../tree/branch)")
    owner, repo, ref = m["owner"], m["repo"], m["ref"] or ""
    api = f"https://api.github.com/repos/{owner}/{repo}/zipball/{ref}".rstrip("/")
    allowed = {"api.github.com", "codeload.github.com"}
    data = b""
    with httpx.Client(timeout=timeout, follow_redirects=False, headers={"User-Agent": "poa-project-scan",
                                                                        "Accept": "application/vnd.github+json"}) as c:
        target = api
        for _ in range(3):                             # follow redirects only within GitHub
            with c.stream("GET", target) as r:
                if r.status_code in (301, 302, 303, 307, 308):
                    target = r.headers.get("location", "")
                    if httpx.URL(target).host not in allowed:
                        raise ArchiveError("GitHub redirected to an unexpected host; refusing")
                    continue
                if r.status_code == 404:
                    raise ArchiveError(f"repository {owner}/{repo}{'@' + ref if ref else ''} not found or not public")
                if r.status_code != 200:
                    raise ArchiveError(f"GitHub answered {r.status_code} for {owner}/{repo}")
                chunks, size = [], 0
                for chunk in r.iter_bytes():
                    size += len(chunk)
                    if size > MAX_ARCHIVE_BYTES:
                        raise ArchiveError(f"repository archive is larger than {MAX_ARCHIVE_BYTES // 1_000_000} MB")
                    chunks.append(chunk)
                data = b"".join(chunks)
                break
        else:
            raise ArchiveError("too many redirects from GitHub")
    z = open_zip(data)
    top = z.namelist()[0].split("/")[0] if z.namelist() else ""
    commit = top.rsplit("-", 1)[-1] if "-" in top else ""
    return ProjectArchive(data=data, name=repo, source=f"github:{owner}/{repo}@{ref or 'default-branch'}", commit=commit)
