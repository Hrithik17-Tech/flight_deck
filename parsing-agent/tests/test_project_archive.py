"""Existing projects as a .zip or a public GitHub repository: safe extraction, gap analysis against the archive,
re-extraction after the scratch disk is wiped (serverless), and the API/UI entry points."""
from __future__ import annotations

import io
import shutil
import stat
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from conftest import DEMO, INPUTS
from poa.contracts import GapReport
from poa.intel import archive
from poa.intel.archive import ArchiveError, ProjectArchive, extract, from_github, from_upload


def zip_dir(root: Path, top: str = "") -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(root.rglob("*")):
            if f.is_file() and "__pycache__" not in f.parts:
                z.write(f, (f"{top}/" if top else "") + f.relative_to(root).as_posix())
    return buf.getvalue()


def zip_of(entries: dict[str, bytes], symlink: str = "") -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, data in entries.items():
            z.writestr(name, data)
        if symlink:
            info = zipfile.ZipInfo(symlink)
            info.external_attr = (stat.S_IFLNK | 0o777) << 16
            z.writestr(info, "/etc/passwd")
    return buf.getvalue()


def test_extraction_is_safe_and_strips_the_github_top_folder(tmp_path):
    n = extract(zip_dir(DEMO, top="acme-hr-portal-1a2b3c4"), tmp_path / "p")
    assert n > 3 and (tmp_path / "p" / "app").is_dir()                     # "acme-hr-portal-1a2b3c4/" stripped
    extract(zip_of({"a.py": b"x = 1\n"}, symlink="evil-link"), tmp_path / "q")
    assert (tmp_path / "q" / "a.py").exists() and not (tmp_path / "q" / "evil-link").exists()   # symlinks skipped
    for bad in ({"../escape.py": b"x"}, {"/abs.py": b"x"}, {"C:/win.py": b"x"}):
        with pytest.raises(ArchiveError, match="unsafe path"):
            extract(zip_of(bad), tmp_path / "r")
    assert not (tmp_path / "escape.py").exists()
    with pytest.raises(ArchiveError, match="not a .zip"):
        from_upload(b"not a zip", "x.zip")
    with pytest.raises(ArchiveError, match="no files"):
        from_upload(zip_of({}), "empty.zip")
    bomb = io.BytesIO()
    with zipfile.ZipFile(bomb, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("big.txt", b"0" * 5_000_000)                             # ~5 KB compressed, 1000x+
    with pytest.raises(ArchiveError, match="zip bomb"):
        from_upload(bomb.getvalue(), "bomb.zip")


def test_github_urls_are_validated_before_any_request(monkeypatch):
    monkeypatch.setattr("httpx.Client", lambda *a, **k: (_ for _ in ()).throw(AssertionError("no request expected")))
    for url in ("http://github.com/a/b", "https://gitlab.com/a/b", "https://github.com.evil.io/a/b",
                "https://github.com/a", "https://github.com/a/b/../../c", "file:///etc/passwd"):
        with pytest.raises(ArchiveError, match="public GitHub repository URL"):
            from_github(url)
    m = archive.GITHUB_URL.match("https://github.com/owner/my.repo/tree/release/2.0")
    assert (m["owner"], m["repo"], m["ref"]) == ("owner", "my.repo", "release/2.0")


def test_gap_analysis_runs_against_an_archived_project_even_after_the_disk_is_wiped(pipeline):
    p = pipeline
    arch = ProjectArchive(data=zip_dir(DEMO), name="hr-portal", source="upload:hr-portal.zip")
    rid = p.start("Leave enhancements", [INPUTS / "leave-enhancements-brd.md", INPUTS / "hr-sync-meeting.vtt"], [],
                  None, project_archive=arch)
    run = p.store.run(rid)
    assert run["project_id"] == "hr-portal" and Path(run["project_root"]).is_dir()
    assert p.settings(rid)["project_archive"]["sha256"] == arch.sha256
    assert p.store.get_blob(arch.sha256)[1] == arch.data
    shutil.rmtree(run["project_root"])                                    # serverless: next invocation, empty /tmp
    p.advance(rid)
    if p.store.run(rid)["status"] == "AWAITING_CLARIFICATION":
        p.accept_requirements(rid, "alice", "threshold confirmed separately")
        p.advance(rid)
    gap = p.store.get(rid, "gap", GapReport)
    assert gap is not None and gap.profile.file_count > 3 and gap.evidence      # the archive was scanned
    assert gap.profile.revision == f"zip:{arch.sha256[:12]}"                 # evidence names the snapshot
    assert Path(run["project_root"]).is_dir()                             # re-created from the stored archive
    with pytest.raises(Exception, match="either a project folder or a project archive"):
        p.start("x", [], ["The portal must show the balance."], DEMO, project_archive=arch)


def test_api_accepts_a_project_zip_on_the_hosted_version(tmp_path, monkeypatch):
    from test_execution import make
    from poa.server import create_app
    monkeypatch.setenv("POA_SERVERLESS", "1")
    p, _ = make(tmp_path)
    client = TestClient(create_app(p))
    assert client.get("/api/me").json()["project_archive"] is True
    r = client.post("/api/runs", data={"title": "with project", "text": "The portal must show the leave balance."},
                    files={"project_zip": ("hr-portal.zip", zip_dir(DEMO))})
    assert r.status_code == 200, r.text
    rid = r.json()["run_id"]
    assert p.store.run(rid)["project_id"] == "hr-portal"
    bad = client.post("/api/runs", data={"title": "bad", "text": "x"}, files={"project_zip": ("p.zip", b"nope")})
    assert bad.status_code == 422 and "not a .zip" in bad.json()["detail"]
    both = client.post("/api/runs", data={"title": "both", "text": "x", "project_repo": "https://github.com/a/b"},
                       files={"project_zip": ("hr.zip", zip_dir(DEMO))})
    assert both.status_code == 400
    monkeypatch.setattr("poa.intel.archive.from_github",
                        lambda url: ProjectArchive(data=zip_dir(DEMO, "o-hr-abc1234"), name="hr", source="github:o/hr@main",
                                                   commit="abc1234"))
    j = client.post("/api/intake", json={"title": "repo", "text": "The portal must show the balance.",
                                         "project_repo": "https://github.com/o/hr"},
                    headers={}).json()
    assert p.settings(j["run_id"])["project_archive"]["commit"] == "abc1234"
