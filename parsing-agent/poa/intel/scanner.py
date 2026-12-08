"""Project intelligence (MP §3.4) — deterministic, read-only, never executes project code.

Produces a ProjectProfile and an in-memory index of files, symbols, routes and SQL objects.
Every search hit is returned as Evidence with path, line, a real excerpt and the file revision,
so a model can cite it and a validator can check the citation exists."""
from __future__ import annotations

import ast
import hashlib
import json
import re
import subprocess
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path

from ..contracts import Evidence, EvidenceKind, ProjectProfile, TechStack

EXCLUDE_DIRS = {".git", ".hg", ".svn", "node_modules", "bin", "obj", "dist", "build", "out", "target", ".venv",
                "venv", "env", "__pycache__", ".idea", ".vs", ".vscode", "packages", "coverage", ".pytest_cache",
                ".mypy_cache", ".next", ".angular", ".poa", "wwwroot/lib", "vendor", ".terraform"}
MAX_FILE_BYTES = 1_000_000
MAX_FILES = 20_000
LANG = {".py": "Python", ".cs": "C#", ".ts": "TypeScript", ".tsx": "TypeScript", ".js": "JavaScript",
        ".jsx": "JavaScript", ".java": "Java", ".kt": "Kotlin", ".go": "Go", ".rb": "Ruby", ".php": "PHP",
        ".sql": "SQL", ".cshtml": "Razor", ".razor": "Razor", ".html": "HTML", ".css": "CSS", ".scss": "SCSS",
        ".vue": "Vue", ".svelte": "Svelte", ".md": "Markdown", ".json": "JSON", ".yml": "YAML", ".yaml": "YAML",
        ".xml": "XML", ".config": "XML", ".csproj": "MSBuild", ".toml": "TOML", ".ps1": "PowerShell", ".sh": "Shell"}
SOURCE_LANGS = {"Python", "C#", "TypeScript", "JavaScript", "Java", "Kotlin", "Go", "Ruby", "PHP", "SQL", "Razor",
                "Vue", "Svelte"}
ENTRY_NAMES = {"program.cs", "startup.cs", "main.py", "app.py", "manage.py", "wsgi.py", "asgi.py", "index.ts",
               "index.js", "server.js", "server.ts", "main.ts", "main.go", "application.java"}

_SYM = {
    "C#": re.compile(r"^\s*(?:\[[^\]]*\]\s*)*(?:(?:public|private|protected|internal|static|sealed|abstract|partial|"
                     r"async|override|virtual|readonly)\s+)*(?:(class|interface|record|enum|struct)\s+(\w+)|"
                     r"(?:[\w<>\[\],.?]+\s+)(\w+)\s*\([^;]*$)"),
    "TypeScript": re.compile(r"^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:(class|interface|function|enum|type)\s+(\w+)|"
                             r"(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?\(?)"),
    "Java": re.compile(r"^\s*(?:(?:public|private|protected|static|final|abstract)\s+)*(?:(class|interface|enum|record)\s+(\w+)|"
                       r"[\w<>\[\],.?]+\s+(\w+)\s*\([^;]*$)"),
    "Go": re.compile(r"^\s*(?:(type)\s+(\w+)|func\s+(?:\([^)]*\)\s*)?(\w+))"),
}
_SYM["JavaScript"] = _SYM["TypeScript"]
_SYM["Kotlin"] = _SYM["Java"]
_CS_NOT_METHOD = {"if", "for", "foreach", "while", "switch", "catch", "using", "return", "new", "lock", "nameof", "base", "this"}
_ROUTES = [
    re.compile(r"\[(?:Http(Get|Post|Put|Delete|Patch)|Route)\s*\(\s*\"([^\"]*)\""),                      # ASP.NET
    re.compile(r"@(?:app|router|bp|api)\.(get|post|put|delete|patch|route)\(\s*[\"']([^\"']+)"),          # FastAPI/Flask
    re.compile(r"\b(?:app|router)\.(get|post|put|delete|patch|use)\(\s*[\"'`]([^\"'`]+)"),                # Express
    re.compile(r"@(Get|Post|Put|Delete|Patch|Request)Mapping\(\s*(?:value\s*=\s*)?\"([^\"]*)"),           # Spring
]
_SQL = re.compile(r"\bCREATE\s+(?:OR\s+ALTER\s+|OR\s+REPLACE\s+)?(PROCEDURE|PROC|TABLE|VIEW|FUNCTION|TRIGGER|TYPE)\s+"
                  r"((?:\[?\w+\]?\.)?\[?\w+\]?)", re.IGNORECASE)


@dataclass
class Item:
    kind: EvidenceKind
    name: str
    path: str
    line: int
    tokens: set[str]


@dataclass
class ProjectIndex:
    root: Path
    files: dict[str, str] = field(default_factory=dict)        # rel path -> short revision
    items: list[Item] = field(default_factory=list)
    _text: dict[str, list[str]] = field(default_factory=dict)

    def lines(self, rel: str) -> list[str]:
        if rel not in self._text and rel.startswith("db/"):
            return []
        if rel not in self._text:
            self._text[rel] = (self.root / rel).read_text(encoding="utf-8", errors="replace").splitlines()
        return self._text[rel]

    def excerpt(self, rel: str, line: int, radius: int = 2) -> str:
        ls = self.lines(rel)
        if not ls:
            return ""
        i = max(line - 1, 0)
        lo, hi = max(i - radius, 0), min(i + radius + 1, len(ls))
        return "\n".join(f"{n + 1}: {ls[n][:200]}" for n in range(lo, hi))

    def resolves(self, ev: Evidence) -> bool:
        """True if the evidence still points at real content (used by the evidence validator). Database objects
        (`db/...`) resolve against the definitions read in this scan."""
        if ev.path not in self.files or self.files[ev.path] != ev.revision:
            return False
        return ev.line == 0 or 1 <= ev.line <= len(self.lines(ev.path))


def split_tokens(name: str) -> set[str]:
    parts = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", name)
    parts = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1 \2", parts)
    return {t for t in re.split(r"[^A-Za-z0-9]+", parts.lower()) if len(t) > 1}


def _short_hash(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:12]


def _excluded(rel_parts: tuple[str, ...]) -> bool:
    return any(p in EXCLUDE_DIRS or p.lower() in EXCLUDE_DIRS for p in rel_parts[:-1])


def _python_symbols(rel: str, text: str, items: list[Item]) -> None:
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            items.append(Item(EvidenceKind.SYMBOL, node.name, rel, node.lineno, split_tokens(node.name)))


def _symbols(lang: str, rel: str, text: str, items: list[Item]) -> None:
    if lang == "Python":
        _python_symbols(rel, text, items)          # routes are still picked up by the line loop below
    pat = _SYM.get(lang)
    for no, line in enumerate(text.splitlines(), 1):
        for r in _ROUTES:
            m = r.search(line)
            if m:
                items.append(Item(EvidenceKind.ROUTE, f"{m.group(1).upper()} {m.group(2)}", rel, no,
                                  split_tokens(m.group(2))))
                break                                  # one route per line (patterns overlap, e.g. app.get)
        if lang == "SQL" or rel.endswith(".sql"):
            m = _SQL.search(line)
            if m:
                name = m.group(2).replace("[", "").replace("]", "")
                items.append(Item(EvidenceKind.SQL_OBJECT, f"{m.group(1).upper()} {name}", rel, no, split_tokens(name)))
            continue
        if pat:
            m = pat.match(line)
            if m:
                name = next((g for g in m.groups()[1:] if g), None)
                if name and name not in _CS_NOT_METHOD and not name[0].isdigit():
                    items.append(Item(EvidenceKind.SYMBOL, name, rel, no, split_tokens(name)))


def _detect_tech(root: Path, rels: list[str]) -> list[TechStack]:
    found: dict[str, str] = {}

    def add(name: str, ev: str):
        found.setdefault(name, ev)

    for rel in rels:
        p = root / rel
        low = rel.lower()
        try:
            if low.endswith(".csproj"):
                t = p.read_text(encoding="utf-8", errors="replace")
                m = re.search(r'Sdk="([^"]+)"', t)
                if m:
                    add({"Microsoft.NET.Sdk.Web": "ASP.NET Core"}.get(m.group(1), ".NET"), f"{rel}: Sdk={m.group(1)}")
                m = re.search(r"<TargetFramework[s]?>([^<]+)<", t)
                if m:
                    add(f".NET target {m.group(1)}", rel)
                for pkg in re.findall(r'PackageReference\s+Include="([^"]+)"', t):
                    for key, name in (("EntityFrameworkCore", "Entity Framework Core"), ("Dapper", "Dapper"),
                                      ("SqlClient", "SQL Server client"), ("xunit", "xUnit"), ("NUnit", "NUnit"),
                                      ("MSTest", "MSTest"), ("Swashbuckle", "Swagger/OpenAPI")):
                        if key.lower() in pkg.lower():
                            add(name, f"{rel}: PackageReference {pkg}")
            elif low.endswith("package.json") and "/node_modules/" not in low:
                d = json.loads(p.read_text(encoding="utf-8", errors="replace") or "{}")
                deps = {**d.get("dependencies", {}), **d.get("devDependencies", {})}
                for key, name in (("react", "React"), ("@angular/core", "Angular"), ("vue", "Vue"), ("next", "Next.js"),
                                  ("express", "Express"), ("vite", "Vite"), ("typescript", "TypeScript"),
                                  ("jest", "Jest"), ("vitest", "Vitest")):
                    if key in deps:
                        add(name, f"{rel}: dependency {key}@{deps[key]}")
            elif low.endswith(("requirements.txt", "pyproject.toml")):
                t = p.read_text(encoding="utf-8", errors="replace").lower()
                for key, name in (("fastapi", "FastAPI"), ("django", "Django"), ("flask", "Flask"),
                                  ("sqlalchemy", "SQLAlchemy"), ("pytest", "pytest"), ("anthropic", "Anthropic SDK")):
                    if re.search(rf"\b{key}\b", t):
                        add(name, f"{rel}: mentions {key}")
            elif low.endswith(".sql"):
                t = p.read_text(encoding="utf-8", errors="replace")
                if re.search(r"^\s*GO\s*$", t, re.MULTILINE) or "nvarchar" in t.lower():
                    add("SQL Server (T-SQL)", f"{rel}: T-SQL syntax")
            elif low.endswith("pom.xml"):
                add("Java / Maven", rel)
            elif low.endswith("go.mod"):
                add("Go modules", rel)
            elif low.endswith("dockerfile") or low.endswith("docker-compose.yml"):
                add("Docker", rel)
        except (OSError, ValueError):
            continue
    return [TechStack(name=k, evidence=v) for k, v in found.items()]


def _revision(root: Path, file_hashes: dict[str, str]) -> str:
    try:
        out = subprocess.run(["git", "-C", str(root), "rev-parse", "--show-toplevel", "HEAD"], capture_output=True,
                             text=True, timeout=10)
        lines = out.stdout.split()
        if out.returncode == 0 and len(lines) == 2 and Path(lines[0]).resolve() == root.resolve():
            return "git:" + lines[1][:12]
    except (OSError, subprocess.SubprocessError):
        pass
    h = hashlib.sha256("".join(f"{k}:{v}" for k, v in sorted(file_hashes.items())).encode()).hexdigest()
    return "content:" + h[:12]


def scan_project(root: Path | None) -> tuple[ProjectProfile, ProjectIndex | None]:
    if root is None:
        return ProjectProfile(mode="new", root="", revision="", file_count=0, languages={}, tech_stack=[],
                              entry_points=[], modules=[], test_locations=[], symbol_count=0, route_count=0,
                              sql_object_count=0, warnings=["new project: no existing implementation to analyse"]), None
    root = root.resolve()
    if not root.is_dir():
        raise FileNotFoundError(f"project root not found: {root}")
    index = ProjectIndex(root=root)
    langs: Counter[str] = Counter()
    entry, tests, modules = [], set(), set()
    warnings: list[str] = []
    rels: list[str] = []
    for p in sorted(root.rglob("*")):
        if not p.is_file():
            continue
        relp = p.relative_to(root)
        if _excluded(relp.parts):
            continue
        rel = relp.as_posix()
        lang = LANG.get(p.suffix.lower())
        if lang is None and p.name.lower() not in ("dockerfile",):
            continue
        if len(rels) >= MAX_FILES:
            warnings.append(f"file limit {MAX_FILES} reached; index is partial")
            break
        try:
            size = p.stat().st_size
            if size > MAX_FILE_BYTES:
                warnings.append(f"skipped large file {rel} ({size} bytes)")
                continue
            data = p.read_bytes()
        except OSError as e:
            warnings.append(f"unreadable {rel}: {e}")
            continue
        if b"\x00" in data[:4096]:
            continue
        rels.append(rel)
        index.files[rel] = _short_hash(data)
        lang = lang or "Docker"
        langs[lang] += 1
        text = data.decode("utf-8", errors="replace")
        index._text[rel] = text.splitlines()
        index.items.append(Item(EvidenceKind.FILE, p.name, rel, 0, split_tokens(relp.with_suffix("").as_posix())))
        if lang in SOURCE_LANGS:
            _symbols(lang, rel, text, index.items)
            if len(relp.parts) > 1:
                modules.add(relp.parts[0])
        if p.name.lower() in ENTRY_NAMES:
            entry.append(rel)
        if re.search(r"(^|[/._-])tests?([/._-]|$)|spec\.", rel.lower()):
            tests.add(str(relp.parent.as_posix()) or ".")
        if p.suffix.lower() == ".csproj":
            modules.add(relp.parent.as_posix() or p.stem)

    counts = Counter(i.kind for i in index.items)
    profile = ProjectProfile(
        mode="existing", root=str(root), revision=_revision(root, index.files), file_count=len(rels),
        languages=dict(langs.most_common()), tech_stack=_detect_tech(root, rels), entry_points=sorted(entry),
        modules=sorted(modules)[:50], test_locations=sorted(tests)[:50], symbol_count=counts[EvidenceKind.SYMBOL],
        route_count=counts[EvidenceKind.ROUTE], sql_object_count=counts[EvidenceKind.SQL_OBJECT], warnings=warnings)
    if not rels:
        profile.warnings.append("no source files found under the project root")
    return profile, index


def scan_database(index: ProjectIndex, profile: ProjectProfile, url: str) -> None:
    """Read-only schema introspection of a live database (MP §3.4: database schema, stored procedures).
    Reads metadata only (no data rows). Each object becomes a pseudo-file `db/<schema>.<name>` in the index so it can
    be cited and re-checked like code evidence. Dialects: any SQLAlchemy database for tables/views/columns; SQL Server
    and PostgreSQL also for procedures and functions."""
    from sqlalchemy import create_engine, inspect, text
    engine = create_engine(url, future=True)
    try:
        with engine.connect() as conn:
            insp = inspect(conn)
            dialect = engine.dialect.name
            objects: list[tuple[str, str, str]] = []           # (kind, qualified name, definition text)
            schemas = [s for s in insp.get_schema_names() if s not in ("information_schema", "pg_catalog", "sys", "INFORMATION_SCHEMA")] \
                if dialect in ("mssql", "postgresql") else [None]
            for sch in schemas:
                for t in insp.get_table_names(schema=sch):
                    cols = ", ".join(f"{c['name']} {c['type']}{'' if c.get('nullable', True) else ' NOT NULL'}"
                                     for c in insp.get_columns(t, schema=sch))
                    objects.append(("TABLE", f"{sch + '.' if sch else ''}{t}", f"TABLE {t} ({cols})"))
                for v in insp.get_view_names(schema=sch):
                    try:
                        body = insp.get_view_definition(v, schema=sch) or ""
                    except Exception:
                        body = ""
                    objects.append(("VIEW", f"{sch + '.' if sch else ''}{v}", body or f"VIEW {v}"))
            if dialect == "mssql":
                rows = conn.execute(text("SELECT s.name, o.name, o.type_desc, OBJECT_DEFINITION(o.object_id) FROM sys.objects o "
                                         "JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE o.type IN ('P','FN','IF','TF','TR')"))
                objects += [("PROCEDURE" if "PROCEDURE" in r[2] else "FUNCTION", f"{r[0]}.{r[1]}", r[3] or "") for r in rows]
            elif dialect == "postgresql":
                rows = conn.execute(text("SELECT n.nspname, p.proname, CASE p.prokind WHEN 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END, "
                                         "pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace "
                                         "WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND p.prokind IN ('f','p')"))
                objects += [(r[2], f"{r[0]}.{r[1]}", r[3] or "") for r in rows]
    finally:
        engine.dispose()
    for kind, name, body in objects:
        rel = f"db/{name}"
        lines = body.splitlines() or [body]
        index.files[rel] = _short_hash(body.encode("utf-8"))
        index._text[rel] = lines
        short = name.split(".")[-1]
        index.items.append(Item(EvidenceKind.SQL_OBJECT, f"{kind} {name}", rel, 1, split_tokens(short)))
        for no, line in enumerate(lines, 1):                      # columns become searchable too
            if kind == "TABLE":
                for col in re.findall(r"(\w+) [A-Z]", line):
                    index.items.append(Item(EvidenceKind.SQL_OBJECT, f"COLUMN {name}.{col}", rel, no, split_tokens(col) | split_tokens(short)))
    profile.sql_object_count += len(objects)
    profile.tech_stack.append(TechStack(name=f"Live database ({engine.dialect.name})",
                                        evidence=f"{len(objects)} objects introspected read-only"))


_WEIGHT = {EvidenceKind.ROUTE: 4.0, EvidenceKind.SQL_OBJECT: 4.0, EvidenceKind.SYMBOL: 3.0, EvidenceKind.FILE: 2.0}


def search(index: ProjectIndex, terms: list[str], limit: int = 8) -> list[tuple[float, Item, list[str]]]:
    """Rank index items and content lines for the given terms. Returns (score, item, matched_terms)."""
    term_tokens = [(t, split_tokens(t)) for t in terms if split_tokens(t)]
    scored: dict[tuple[str, int], tuple[float, Item, set[str]]] = {}

    def bump(item: Item, s: float, term: str):
        key = (item.path, item.line)
        old = scored.get(key)
        if old:
            scored[key] = (old[0] + s, old[1], old[2] | {term})
        else:
            scored[key] = (s, item, {term})

    for item in index.items:
        for term, toks in term_tokens:
            if toks and toks <= item.tokens:
                bump(item, _WEIGHT.get(item.kind, 1.0) * len(toks), term)
            elif len(toks) > 2 and len(toks & item.tokens) >= len(toks) - 1:   # near-miss only for 3+ word terms
                bump(item, _WEIGHT.get(item.kind, 1.0) * 0.4, term)
    # content lines: phrase or joined-identifier matches (catches usages, comments, SQL columns)
    for term, toks in term_tokens:
        phrase = re.escape(" ".join(sorted(toks, key=term.lower().find)))
        joined = "".join(sorted(toks, key=term.lower().find))
        pat = re.compile(rf"{phrase}|{re.escape(joined)}|{re.escape(term)}", re.IGNORECASE)
        hits = 0
        for rel in index.files:
            for no, line in enumerate(index.lines(rel), 1):
                if pat.search(line):
                    bump(Item(EvidenceKind.FILE if not rel.lower().endswith(".sql") else EvidenceKind.SQL_OBJECT,
                              Path(rel).name, rel, no, set()), 0.5, term)
                    hits += 1
                    if hits > 200:
                        break
            if hits > 200:
                break
    ranked = sorted(scored.values(), key=lambda x: (-x[0], x[1].path, x[1].line))[:limit]
    return [(s, it, sorted(m)) for s, it, m in ranked]


def to_evidence(index: ProjectIndex, item: Item, eid: str, matched: list[str]) -> Evidence:
    kind = item.kind
    if any(seg in item.path.lower() for seg in ("test", "spec.")):
        kind = EvidenceKind.TEST if kind in (EvidenceKind.FILE, EvidenceKind.SYMBOL) else kind
    return Evidence(id=eid, kind=kind, path=item.path, line=item.line, name=item.name,
                    excerpt=index.excerpt(item.path, item.line or 1), revision=index.files[item.path],
                    matched_terms=matched)
