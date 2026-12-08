"""Where the repository's code runs: never on the worker itself in production.

DockerSandbox: one container per (job, image), the work tree mounted at /work, CPU / memory / process limits,
no added privileges, no secrets in its environment. The git metadata is NOT mounted, so code in the sandbox cannot
plant git hooks or config that would run on the worker when it commits.

LocalSandbox: runs commands on this machine with secrets stripped from the environment. For development and tests
only; it gives no isolation.
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import time
import uuid
from dataclasses import dataclass
from pathlib import Path

SECRET_ENV = re.compile(r"(TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE|CREDENTIAL|DATABASE_URL|_KEY$)", re.I)

# Tool caches live in /tmp inside the container, so a non-root user can install dependencies.
CONTAINER_ENV = {
    "HOME": "/tmp", "CI": "true", "PIP_USER": "1", "PIP_DISABLE_PIP_VERSION_CHECK": "1",
    "PYTHONDONTWRITEBYTECODE": "1", "CARGO_HOME": "/tmp/cargo", "GRADLE_USER_HOME": "/tmp/gradle",
    "MAVEN_CONFIG": "/tmp/.m2", "DOTNET_CLI_HOME": "/tmp", "DOTNET_CLI_TELEMETRY_OPTOUT": "1",
    "NUGET_PACKAGES": "/tmp/nuget", "BUNDLE_PATH": "/tmp/bundle", "COMPOSER_HOME": "/tmp/composer",
    "MIX_HOME": "/tmp/mix", "HEX_HOME": "/tmp/hex", "npm_config_cache": "/tmp/.npm", "NO_COLOR": "1",
    "COREPACK_ENABLE_DOWNLOAD_PROMPT": "0",
}
PATH_PREFIX = 'export PATH="$HOME/.local/bin:$HOME/cargo/bin:$PATH"; '


@dataclass
class RunResult:
    exit_code: int
    output: str
    seconds: float
    timed_out: bool = False

    def brief(self, limit: int = 12000) -> str:
        return clip(self.output, limit)


def clip(text: str, limit: int = 12000) -> str:
    if len(text) <= limit:
        return text
    head = limit // 4
    return text[:head] + f"\n... [{len(text) - limit} characters cut] ...\n" + text[-(limit - head):]


class Sandbox:
    def __init__(self, workdir: Path, timeout: int = 900):
        self.workdir = Path(workdir)
        self.timeout = timeout
        self._setup_done: set[tuple[str, str]] = set()

    def run(self, cmd: str, cwd: str = ".", image: str | None = None, timeout: int | None = None) -> RunResult:
        raise NotImplementedError

    def setup_once(self, toolchain) -> RunResult | None:
        key = (toolchain.image, toolchain.root)
        if key in self._setup_done or not toolchain.setup:
            self._setup_done.add(key)
            return None
        self._setup_done.add(key)
        return self.run(toolchain.setup, cwd=toolchain.root, image=toolchain.image, timeout=max(self.timeout, 1800))

    def close(self) -> None:
        pass

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()


def _safe_rel(cwd: str) -> str:
    rel = Path(cwd or ".").as_posix().lstrip("/")
    if ".." in Path(rel).parts:
        raise ValueError("cwd must stay inside the repository")
    return rel or "."


class DockerSandbox(Sandbox):
    def __init__(self, workdir: Path, timeout: int = 900, *, network: str = "bridge", cpus: str = "2",
                 memory: str = "4g", docker: str = "docker", default_image: str = ""):
        super().__init__(workdir, timeout)
        self.network, self.cpus, self.memory, self.docker = network, cpus, memory, docker
        self.default_image = default_image
        self._containers: dict[str, str] = {}
        self.name_prefix = "coding-" + uuid.uuid4().hex[:8]

    def _container(self, image: str) -> str:
        if image in self._containers:
            return self._containers[image]
        name = f"{self.name_prefix}-{len(self._containers)}"
        args = [self.docker, "run", "-d", "--rm", "--name", name, "--label", "delulu.coding=1",
                "-v", f"{self.workdir.resolve()}:/work", "-w", "/work",
                "--cpus", self.cpus, "--memory", self.memory, "--pids-limit", "2048",
                "--network", self.network, "--security-opt", "no-new-privileges",
                "--cap-drop", "ALL", "--cap-add", "CHOWN", "--cap-add", "DAC_OVERRIDE", "--cap-add", "FOWNER",
                "--cap-add", "SETUID", "--cap-add", "SETGID"]
        if hasattr(os, "getuid"):
            args += ["--user", f"{os.getuid()}:{os.getgid()}"]
        for k, v in CONTAINER_ENV.items():
            args += ["-e", f"{k}={v}"]
        args += ["--entrypoint", "sh", image, "-c", "while :; do sleep 3600; done"]
        r = subprocess.run(args, capture_output=True, text=True, timeout=900)
        if r.returncode != 0:
            raise RuntimeError(f"could not start sandbox ({image}): {r.stderr.strip()[:500]}")
        self._containers[image] = name
        return name

    def run(self, cmd: str, cwd: str = ".", image: str | None = None, timeout: int | None = None) -> RunResult:
        t = timeout or self.timeout
        image = image or self.default_image
        name = self._container(image)
        rel = _safe_rel(cwd)
        inner = f"{PATH_PREFIX}cd /work/{rel} && {cmd}"
        args = [self.docker, "exec", name, "timeout", "-s", "KILL", str(t), "sh", "-c", inner]
        start = time.time()
        try:
            r = subprocess.run(args, capture_output=True, text=True, errors="replace", timeout=t + 60)
        except subprocess.TimeoutExpired as e:
            out = (e.stdout or "") + (e.stderr or "") if isinstance(e.stdout, str) else ""
            return RunResult(124, out + f"\n[timed out after {t}s]", time.time() - start, True)
        out = (r.stdout or "") + (("\n" + r.stderr) if r.stderr else "")
        timed_out = r.returncode in (124, 137) and time.time() - start >= t - 1
        if timed_out:
            out += f"\n[timed out after {t}s]"
        return RunResult(r.returncode, out, time.time() - start, timed_out)

    def close(self) -> None:
        for name in self._containers.values():
            subprocess.run([self.docker, "rm", "-f", name], capture_output=True, timeout=120)
        self._containers.clear()


class LocalSandbox(Sandbox):
    """No isolation. Development and tests only."""

    def __init__(self, workdir: Path, timeout: int = 900, run_setup: bool = False):
        super().__init__(workdir, timeout)
        self.run_setup = run_setup
        self.shell = shutil.which("bash")

    def setup_once(self, toolchain):
        return super().setup_once(toolchain) if self.run_setup else None

    def run(self, cmd: str, cwd: str = ".", image: str | None = None, timeout: int | None = None) -> RunResult:
        t = timeout or self.timeout
        where = (self.workdir / _safe_rel(cwd)).resolve()
        env = {k: v for k, v in os.environ.items() if not SECRET_ENV.search(k)}
        env.update({"CI": "true", "NO_COLOR": "1", "PYTHONDONTWRITEBYTECODE": "1"})
        argv = [self.shell, "-c", cmd] if self.shell else cmd
        start = time.time()
        try:
            r = subprocess.run(argv, shell=not self.shell, cwd=where, env=env, capture_output=True, text=True,
                               errors="replace", timeout=t)
        except subprocess.TimeoutExpired as e:
            out = e.stdout if isinstance(e.stdout, str) else ""
            return RunResult(124, (out or "") + f"\n[timed out after {t}s]", time.time() - start, True)
        out = (r.stdout or "") + (("\n" + r.stderr) if r.stderr else "")
        return RunResult(r.returncode, out, time.time() - start)


def make_sandbox(settings, workdir: Path, default_image: str = "") -> Sandbox:
    if settings.sandbox == "local":
        return LocalSandbox(workdir, settings.command_timeout)
    return DockerSandbox(workdir, settings.command_timeout, network=settings.sandbox_network,
                         cpus=settings.sandbox_cpus, memory=settings.sandbox_memory, default_image=default_image)
