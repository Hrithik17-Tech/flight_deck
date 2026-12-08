"""Find out how to build and test any repository.

Detection reads manifest files (pyproject.toml, package.json, go.mod, pom.xml, Cargo.toml, *.csproj, ...) at the
root and in sub-folders, so monorepos with several languages get one toolchain per project. A repository can
override everything with a `.coding-agent.json` file at its root:

    {"toolchains": [{"name": "api", "root": "services/api", "image": "python:3.12",
                     "setup": "pip install -e .[dev]", "build": "", "test": "pytest -q", "lint": "ruff check ."}]}

Images can be overridden per toolchain with CODING_IMAGES='{"python": "my-registry/python:3.12"}'.
Unknown languages fall back to the polyglot image; the agent then reads the README and CI files to find commands.
"""
from __future__ import annotations

import json
import os
import re
from dataclasses import asdict, dataclass, field
from pathlib import Path

POLYGLOT = os.environ.get("CODING_POLYGLOT_IMAGE", "delulu/coding-sandbox:latest")

IMAGES = {
    "python": "python:3.12",
    "node": "node:20",
    "go": "golang:1.23",
    "rust": "rust:1",
    "maven": "maven:3.9-eclipse-temurin-21",
    "gradle": "gradle:8-jdk21",
    "dotnet": "mcr.microsoft.com/dotnet/sdk:8.0",
    "ruby": "ruby:3.3",
    "php": "composer:2",
    "elixir": "elixir:1.17",
    "swift": "swift:5.10",
    "dart": "dart:stable",
    "flutter": "ghcr.io/cirruslabs/flutter:stable",
    "haskell": "haskell:9",
    "cmake": POLYGLOT,
    "make": POLYGLOT,
    "sbt": POLYGLOT,
    "unknown": POLYGLOT,
}
try:
    IMAGES.update(json.loads(os.environ.get("CODING_IMAGES", "") or "{}"))
except json.JSONDecodeError:
    pass

SKIP_DIRS = {".git", "node_modules", "vendor", "dist", "build", "target", ".venv", "venv", "__pycache__", ".next",
             "bin", "obj", ".gradle", ".idea", ".tox", "_build", "deps", ".dart_tool", "Pods", "coverage"}


@dataclass
class Toolchain:
    name: str
    root: str = "."                # relative to the repository root
    image: str = POLYGLOT
    setup: str = ""                # dependency install; runs once per sandbox
    build: str = ""                # compile / type-check / syntax check
    test: str = ""
    lint: str = ""
    notes: list[str] = field(default_factory=list)

    def as_dict(self) -> dict:
        return asdict(self)


def _read(p: Path, limit: int = 200_000) -> str:
    try:
        return p.read_text(encoding="utf-8", errors="ignore")[:limit]
    except OSError:
        return ""


def _any(d: Path, *globs: str) -> bool:
    return any(next(d.glob(g), None) is not None for g in globs)


def _python(d: Path) -> Toolchain | None:
    if not _any(d, "pyproject.toml", "setup.py", "setup.cfg", "requirements*.txt", "Pipfile"):
        return None
    meta = " ".join(_read(d / f) for f in ("pyproject.toml", "setup.cfg", "requirements.txt",
                                            "requirements-dev.txt", "Pipfile", "tox.ini"))
    setup = []
    for req in ("requirements.txt", "requirements-dev.txt", "requirements_dev.txt"):
        if (d / req).exists():
            setup.append(f"pip install -q -r {req}")
    if _any(d, "pyproject.toml", "setup.py"):
        setup.append("(pip install -q -e '.[dev,test]' || pip install -q -e . || true)")
    uses_pytest = "pytest" in meta or _any(d, "conftest.py", "tests/conftest.py", "pytest.ini")
    if uses_pytest or (d / "tests").is_dir():
        setup.append("pip install -q pytest")
        test = "python -m pytest -q -p no:cacheprovider"
    else:
        test = "python -m unittest discover -q"
    lint = "ruff check ." if "ruff" in meta else ""
    if lint:
        setup.append("pip install -q ruff")
    return Toolchain("python", image=IMAGES["python"], setup=" && ".join(setup),
                     build="python -m compileall -q --invalidation-mode checked-hash -x '(^|/)(\\.venv|venv|node_modules|\\.git)/' .",
                     test=test, lint=lint)


def _node(d: Path) -> Toolchain | None:
    if not (d / "package.json").exists():
        return None
    try:
        pkg = json.loads(_read(d / "package.json"))
    except json.JSONDecodeError:
        pkg = {}
    scripts = pkg.get("scripts") or {}
    if (d / "pnpm-lock.yaml").exists():
        pm, install = "pnpm", "corepack enable --install-directory \"$HOME/.local/bin\" >/dev/null 2>&1; pnpm install --frozen-lockfile || pnpm install"
    elif (d / "yarn.lock").exists():
        pm, install = "yarn", "corepack enable --install-directory \"$HOME/.local/bin\" >/dev/null 2>&1; yarn install --immutable || yarn install --frozen-lockfile || yarn install"
    elif (d / "bun.lockb").exists() or (d / "bun.lock").exists():
        pm, install = "bun", "npm i --prefix \"$HOME/.local\" -g bun >/dev/null 2>&1; bun install"
    else:
        pm, install = "npm", "npm ci || npm install"
    build = f"{pm} run build" if "build" in scripts else ("npx --no-install tsc --noEmit" if (d / "tsconfig.json").exists() else "")
    t = scripts.get("test", "")
    test = f"CI=true {pm} test" if t and "no test specified" not in t else ""
    lint = f"{pm} run lint" if "lint" in scripts else ""
    return Toolchain("node", image=IMAGES["node"], setup=install, build=build, test=test, lint=lint)


def _go(d: Path) -> Toolchain | None:
    if not (d / "go.mod").exists():
        return None
    return Toolchain("go", image=IMAGES["go"], setup="go mod download", build="go build ./...",
                     test="go test ./...", lint="go vet ./...")


def _rust(d: Path) -> Toolchain | None:
    if not (d / "Cargo.toml").exists():
        return None
    return Toolchain("rust", image=IMAGES["rust"], setup="cargo fetch", build="cargo build --all-targets",
                     test="cargo test")


def _jvm(d: Path) -> Toolchain | None:
    if (d / "pom.xml").exists():
        mvn = "./mvnw" if (d / "mvnw").exists() else "mvn"
        return Toolchain("maven", image=IMAGES["maven"], setup=f"{mvn} -q -B dependency:go-offline || true",
                         build=f"{mvn} -q -B -DskipTests compile test-compile", test=f"{mvn} -q -B test")
    if _any(d, "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"):
        g = "./gradlew" if (d / "gradlew").exists() else "gradle"
        return Toolchain("gradle", image=IMAGES["gradle"], setup="",
                         build=f"{g} --no-daemon -q assemble testClasses", test=f"{g} --no-daemon -q test")
    if (d / "build.sbt").exists():
        return Toolchain("sbt", image=IMAGES["sbt"], build="sbt -batch compile", test="sbt -batch test")
    return None


def _dotnet(d: Path) -> Toolchain | None:
    if not _any(d, "*.sln", "*.csproj", "*.fsproj", "*.vbproj"):
        return None
    return Toolchain("dotnet", image=IMAGES["dotnet"], setup="dotnet restore", build="dotnet build --no-restore",
                     test="dotnet test --no-build")


def _ruby(d: Path) -> Toolchain | None:
    if not (d / "Gemfile").exists():
        return None
    test = "bundle exec rspec" if (d / "spec").is_dir() else "bundle exec rake test"
    return Toolchain("ruby", image=IMAGES["ruby"], setup="bundle install", build="", test=test,
                     lint="bundle exec rubocop" if (d / ".rubocop.yml").exists() else "")


def _php(d: Path) -> Toolchain | None:
    if not (d / "composer.json").exists():
        return None
    test = "vendor/bin/phpunit" if _any(d, "phpunit.xml", "phpunit.xml.dist") else ""
    return Toolchain("php", image=IMAGES["php"], setup="composer install --no-interaction --no-progress",
                     build="find . -name '*.php' -not -path './vendor/*' -print0 | xargs -0 -r -n1 php -l >/dev/null",
                     test=test)


def _elixir(d: Path) -> Toolchain | None:
    if not (d / "mix.exs").exists():
        return None
    return Toolchain("elixir", image=IMAGES["elixir"], setup="mix local.hex --force && mix deps.get",
                     build="mix compile --warnings-as-errors || mix compile", test="mix test")


def _swift(d: Path) -> Toolchain | None:
    if not (d / "Package.swift").exists():
        return None
    return Toolchain("swift", image=IMAGES["swift"], build="swift build", test="swift test")


def _dart(d: Path) -> Toolchain | None:
    if not (d / "pubspec.yaml").exists():
        return None
    if "flutter:" in _read(d / "pubspec.yaml"):
        return Toolchain("flutter", image=IMAGES["flutter"], setup="flutter pub get", build="flutter analyze",
                         test="flutter test")
    return Toolchain("dart", image=IMAGES["dart"], setup="dart pub get", build="dart analyze", test="dart test")


def _haskell(d: Path) -> Toolchain | None:
    if (d / "stack.yaml").exists():
        return Toolchain("haskell", image=IMAGES["haskell"], build="stack build --test --no-run-tests",
                         test="stack test")
    if _any(d, "*.cabal", "cabal.project"):
        return Toolchain("haskell", image=IMAGES["haskell"], setup="cabal update", build="cabal build all",
                         test="cabal test all")
    return None


def _native(d: Path) -> Toolchain | None:
    if (d / "CMakeLists.txt").exists():
        return Toolchain("cmake", image=IMAGES["cmake"],
                         build="cmake -S . -B /tmp/cmake-build -DCMAKE_BUILD_TYPE=Debug && cmake --build /tmp/cmake-build -j",
                         test="ctest --test-dir /tmp/cmake-build --output-on-failure")
    mk = d / "Makefile"
    if mk.exists():
        text = _read(mk)
        return Toolchain("make", image=IMAGES["make"], build="make",
                         test="make test" if re.search(r"^test\s*:", text, re.M) else
                         ("make check" if re.search(r"^check\s*:", text, re.M) else ""))
    return None


DETECTORS = [_python, _node, _go, _rust, _jvm, _dotnet, _ruby, _php, _elixir, _swift, _dart, _haskell]


def _detect_dir(d: Path) -> list[Toolchain]:
    found = [t for t in (f(d) for f in DETECTORS) if t]
    if not found:
        n = _native(d)
        if n:
            found.append(n)
    return found


def detect(repo: Path, max_depth: int = 3) -> list[Toolchain]:
    """Every toolchain in the repository, root first. Never empty: unknown repos get the polyglot fallback."""
    override = repo / ".coding-agent.json"
    if override.exists():
        try:
            spec = json.loads(_read(override))
            out = [Toolchain(**{k: v for k, v in t.items() if k in Toolchain.__dataclass_fields__})
                   for t in spec.get("toolchains", [])]
            for t in out:
                t.image = t.image or IMAGES.get(t.name, POLYGLOT)
            if out:
                return out
        except (json.JSONDecodeError, TypeError):
            pass
    found: list[Toolchain] = []
    roots: list[Path] = []

    def walk(d: Path, depth: int):
        here = _detect_dir(d)
        if here:
            rel = d.relative_to(repo).as_posix() or "."
            for t in here:
                t.root = rel
            found.extend(here)
            roots.append(d)
        if depth >= max_depth:
            return
        try:
            subs = sorted(p for p in d.iterdir() if p.is_dir() and p.name not in SKIP_DIRS and not p.name.startswith("."))
        except OSError:
            return
        for p in subs:
            walk(p, depth + 1)

    walk(repo, 0)
    # a JS workspace's packages are tested by the root; drop nested node projects under a node root
    node_roots = [t.root for t in found if t.name == "node"]
    found = [t for t in found if not (t.name == "node" and t.root != "." and "." in node_roots
                                      and (repo / "package.json").exists()
                                      and '"workspaces"' in _read(repo / "package.json"))]
    if not found:
        found = [Toolchain("unknown", image=IMAGES["unknown"],
                           notes=["No known build files. Read README, Makefile, Dockerfile and .github/workflows "
                                  "to find the build and test commands."])]
    return found


# ---------------------------------------------------------------------- reading test output
_COUNTS = [
    r"(\d+) failed",                                    # pytest, vitest, jest ("Tests: 2 failed"), cargo
    r"(\d+) errors?\b(?! during)",                      # pytest errors
    r"Failures: (\d+), Errors: (\d+)",                  # maven surefire
    r"Failed:\s+(\d+)",                                 # dotnet
    r"\d+ examples?, (\d+) failures?",                  # rspec
    r"(\d+) failures?, (\d+) errors?",                  # minitest, phpunit
    r"(\d+) tests? failed out of",                      # ctest
    r"FAILED \((?:failures=(\d+))?(?:, )?(?:errors=(\d+))?",  # unittest
    r"(\d+) tests completed, (\d+) failed",             # gradle (second group is failures)
]


def failure_count(output: str, exit_code: int) -> int | None:
    """Failed tests in this output. 0 when it passed; None when it failed but the number is unknown
    (for example it did not compile)."""
    if exit_code == 0:
        return 0
    best = 0
    tail = output[-20000:]
    for pat in _COUNTS:
        ms = list(re.finditer(pat, tail))
        if not ms:
            continue
        g = [int(x) for x in ms[-1].groups() if x]
        n = g[-1] if pat.startswith(r"(\d+) tests completed") else sum(g)
        best = max(best, n)
    best = max(best, len(re.findall(r"^--- FAIL", tail, re.M)))   # go
    return best or None
