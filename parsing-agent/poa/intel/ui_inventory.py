"""Existing-UI inventory (UX §4–§5). Deterministic, read-only, never runs project code.

Finds what a designer must respect before proposing anything: frameworks and UI libraries, design tokens (CSS custom
properties, SCSS variables), the de-facto palette / type / spacing / radius scales and breakpoints (frequency counts
expose inconsistency), components (CSS component classes, React/Vue/Svelte components, pages), recurring UI patterns
and routes. Every item carries path:line so a design decision can cite it and a validator can check the citation."""
from __future__ import annotations

import json
import re
from collections import Counter
from pathlib import Path

from ..contracts import UIComponent, UIInventory, UIPattern, UIRoute, UIToken, UIValue
from .scanner import EXCLUDE_DIRS, MAX_FILE_BYTES

STYLE_EXT = {".css", ".scss", ".sass", ".less"}
MARKUP_EXT = {".html", ".htm", ".cshtml", ".razor", ".vue", ".svelte", ".hbs", ".ejs", ".twig", ".jinja", ".j2"}
SCRIPT_EXT = {".js", ".jsx", ".ts", ".tsx", ".mjs"}
MAX_UI_FILES = 4000

_TOKEN = re.compile(r"(--[\w-]+)\s*:\s*([^;}{]+)")
_SCSS_VAR = re.compile(r"^\s*(\$[\w-]+)\s*:\s*([^;]+);", re.M)
_COLOR = re.compile(r"#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b|\b(?:rgba?|hsla?|oklch|color-mix)\([^)]*\)")
_FONT = re.compile(r"font-family\s*:\s*([^;}{]+)")
_FSIZE = re.compile(r"font-size\s*:\s*([^;}{]+)")
_SPACE = re.compile(r"\b(?:padding|margin|gap|row-gap|column-gap)(?:-(?:top|right|bottom|left))?\s*:\s*([^;}{]+)")
_RADIUS = re.compile(r"border-radius\s*:\s*([^;}{]+)")
_MEDIA = re.compile(r"@media[^{]*?\((?:max|min)-width\s*:\s*(\d+(?:\.\d+)?(?:px|em|rem))\)")
_CLASS_SEL = re.compile(r"(?:^|[\s,>+~(])\.([a-zA-Z][\w-]*)")
_REACT_COMP = re.compile(r"^\s*export\s+(?:default\s+)?(?:function|const|class)\s+([A-Z]\w*)", re.M)
_CLASS_USE = re.compile(r"class(?:Name)?\s*=\s*[\"'`{]([^\"'`}]+)")
_ROUTE_PATTERNS = [
    re.compile(r"<Route[^>]*\bpath\s*=\s*[\"']([^\"']+)"),                          # react-router JSX
    re.compile(r"\bpath\s*:\s*[\"'](/[^\"']*)[\"']"),                              # vue-router / route objects
    re.compile(r"[\"'`](#/[\w/:-]*)[\"'`]"),                                       # hash routes
    re.compile(r"\^#\\?/?(?:\\/)?([\w\\/-]+)"),                                     # regex route tables (^#\/runs)
    re.compile(r"@page\s+\"([^\"]+)\""),                                            # Razor / Blazor
]
PATTERNS = {
    "modal": r"modal|dialog|drawer|lightbox", "table": r"table|datagrid|data-grid|\bgrid\b", "tabs": r"\btabs?\b|tablist",
    "form": r"\bform\b|field|input|textarea|select", "toast": r"toast|snackbar|notif|alert", "chart": r"chart|graph|plot|spark",
    "filter": r"filter|facet|search", "navigation": r"\bnav\b|sidebar|navbar|menu|breadcrumb", "card": r"\bcard\b|tile|kpi",
    "badge": r"badge|chip|tag|pill", "pagination": r"paginat|pager", "loading": r"skeleton|spinner|loader|loading|progress",
    "empty_state": r"empty", "dropdown": r"dropdown|popover|combobox", "stepper": r"stepper|wizard|step\b",
    "tooltip": r"tooltip", "datepicker": r"date-?picker|calendar",
}
_PATTERN_RE = {k: re.compile(v, re.I) for k, v in PATTERNS.items()}


def _excluded(parts: tuple[str, ...]) -> bool:
    return any(p in EXCLUDE_DIRS for p in parts)


def _ui_files(root: Path) -> list[Path]:
    out = []
    for p in root.rglob("*"):
        if len(out) >= MAX_UI_FILES:
            break
        rel = p.relative_to(root)
        if _excluded(rel.parts) or not p.is_file():
            continue
        ext = p.suffix.lower()
        if ext in STYLE_EXT | MARKUP_EXT or (ext in SCRIPT_EXT and not p.name.endswith((".min.js", ".d.ts"))):
            try:
                if p.stat().st_size <= MAX_FILE_BYTES:
                    out.append(p)
            except OSError:
                continue
    return sorted(out)


def _line_of(text: str, pos: int) -> int:
    return text.count("\n", 0, pos) + 1


def _scope_of(text: str, pos: int) -> str:
    """Selector of the rule block that contains pos (nearest unmatched '{' before it)."""
    depth, i = 0, pos
    while i > 0:
        i -= 1
        c = text[i]
        if c == "}":
            depth += 1
        elif c == "{":
            if depth == 0:
                cut = [text.rfind("}", 0, i) + 1, text.rfind(";", 0, i) + 1, text.rfind("{", 0, i) + 1]
                c_end = text.rfind("*/", 0, i)
                start = max(*cut, c_end + 2 if c_end >= 0 else 0)
                return " ".join(text[start:i].split())[:120]
            depth -= 1
    return "(file)"


def _norm(v: str) -> str:
    return " ".join(v.strip().split()).rstrip(" !important")


def _top(counter: Counter, n: int) -> list[UIValue]:
    return [UIValue(value=v, count=c) for v, c in counter.most_common(n)]


def _is_ui_script(text: str) -> bool:
    return bool(re.search(r"document\.|innerHTML|React|createElement|<\w+[^>]*className=|addEventListener|querySelector", text))


def scan_ui(root: Path | None, tech_names: list[str] | None = None) -> UIInventory:
    from ..design_resources import PACKAGES
    empty = UIInventory(root=str(root or ""), frameworks=[], ui_libraries=[], dependencies=[], ui_files=[], tokens=[],
                        palette=[], fonts=[], font_sizes=[], spacing=[], radii=[], breakpoints=[], components=[],
                        patterns=[], routes=[], themes=[], warnings=[])
    if root is None or not root.is_dir():
        empty.warnings.append("no project folder: new project, nothing to inventory")
        return empty
    root = root.resolve()
    deps: list[str] = []
    for pj in root.rglob("package.json"):
        if _excluded(pj.relative_to(root).parts):
            continue
        try:
            d = json.loads(pj.read_text(encoding="utf-8", errors="replace") or "{}")
            deps += [*d.get("dependencies", {}), *d.get("devDependencies", {})]
        except (OSError, ValueError):
            empty.warnings.append(f"{pj.relative_to(root).as_posix()}: unreadable package.json")
    deps = sorted(set(deps))
    files = _ui_files(root)
    tokens: list[UIToken] = []
    palette, fonts, sizes, spacing, radii, bps = Counter(), Counter(), Counter(), Counter(), Counter(), Counter()
    css_classes: dict[str, UIComponent] = {}
    comps: list[UIComponent] = []
    routes: list[UIRoute] = []
    pattern_ev: dict[str, list[str]] = {}
    class_uses: Counter = Counter()
    ui_files: list[str] = []
    for f in files:
        rel = f.relative_to(root).as_posix()
        ext = f.suffix.lower()
        try:
            text = f.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        if ext in SCRIPT_EXT and not _is_ui_script(text):
            continue                                            # server-side / tooling JS is not UI
        ui_files.append(rel)
        # style segments: whole file for stylesheets, <style> blocks (with their offset) for markup
        if ext in STYLE_EXT:
            segments = [(text, 0)]
        elif ext in MARKUP_EXT:
            segments = [(m.group(1), m.start(1)) for m in re.finditer(r"<style[^>]*>(.*?)</style>", text, re.S | re.I)]
        else:
            segments = []
        for body, off in segments:
            for m in _TOKEN.finditer(body):
                tokens.append(UIToken(name=m.group(1), value=_norm(m.group(2))[:80], scope=_scope_of(body, m.start()),
                                      path=rel, line=_line_of(text, off + m.start())))
            for m in _SCSS_VAR.finditer(body):
                tokens.append(UIToken(name=m.group(1), value=_norm(m.group(2))[:80], scope="(scss)", path=rel,
                                      line=_line_of(text, off + m.start())))
            palette.update(c.lower() for c in _COLOR.findall(re.sub(r"--[\w-]+\s*:[^;]+;", "", body))
                           if not c.lower().startswith("color-mix"))
            fonts.update(_norm(v) for v in _FONT.findall(body) if "var(" not in v and v.strip() != "inherit")
            sizes.update(_norm(v) for v in _FSIZE.findall(body))
            spacing.update(_norm(v) for v in _SPACE.findall(body) if "var(" not in v)     # token use is consistent by definition
            radii.update(_norm(v) for v in _RADIUS.findall(body))
            bps.update(_MEDIA.findall(body))
        if ext in STYLE_EXT:                                     # component classes: first rule that defines them
            for m in re.finditer(r"([^{}]+)\{", text):
                sel = m.group(1)
                if sel.strip().startswith("@"):
                    continue
                for cm in _CLASS_SEL.finditer(sel):
                    name = cm.group(1)
                    if name not in css_classes:
                        css_classes[name] = UIComponent(name=name, kind="css_class", path=rel,
                                                        line=_line_of(text, m.start() + cm.start(1)))
        if ext in MARKUP_EXT or ext in SCRIPT_EXT:
            for m in _CLASS_USE.finditer(text):
                class_uses.update(w for w in re.split(r"[\s${}]+", m.group(1)) if re.fullmatch(r"[a-zA-Z][\w-]*", w))
        if ext in {".jsx", ".tsx"}:
            for m in _REACT_COMP.finditer(text):
                comps.append(UIComponent(name=m.group(1), kind="component", path=rel, line=_line_of(text, m.start())))
        if ext in {".vue", ".svelte"}:
            comps.append(UIComponent(name=f.stem, kind="component", path=rel, line=1))
        if ext in {".html", ".htm", ".cshtml", ".razor"}:
            title = re.search(r"<title>([^<]+)</title>", text, re.I)
            comps.append(UIComponent(name=title.group(1).strip() if title else f.stem, kind="page", path=rel, line=1))
        if ext in SCRIPT_EXT | MARKUP_EXT:
            for rx in _ROUTE_PATTERNS:
                for m in rx.finditer(text):
                    r = m.group(1).replace("\\/", "/").replace("\\", "")
                    if len(r) <= 80 and (r.startswith(("/", "#")) or rx is _ROUTE_PATTERNS[3]):
                        routes.append(UIRoute(route=r if r.startswith(("/", "#")) else "#/" + r.lstrip("/"),
                                              path=rel, line=_line_of(text, m.start())))
    for c in css_classes.values():
        c.uses = class_uses.get(c.name, 0)
    # recurring patterns: from component names, CSS classes and markup class usage
    for item in [*comps, *css_classes.values()]:
        for pname, rx in _PATTERN_RE.items():
            if rx.search(item.name) and len(pattern_ev.setdefault(pname, [])) < 6:
                pattern_ev[pname].append(f"{item.path}:{item.line} {item.name}")
    for f in ui_files:
        if f.endswith((".html", ".js", ".jsx", ".tsx", ".vue", ".svelte")):
            text = (root / f).read_text(encoding="utf-8", errors="replace")
            for tag, pname in (("<dialog", "modal"), ("<table", "table"), ('role="tab', "tabs"), ("<form", "form"),
                               ("<nav", "navigation"), ("<svg", "chart"), ("<select", "dropdown")):
                i = text.find(tag)
                if i >= 0 and len(pattern_ev.setdefault(pname, [])) < 6:
                    pattern_ev[pname].append(f"{f}:{_line_of(text, i)} {tag}>")
    frameworks = sorted({*(t for t in (tech_names or []) if t in ("React", "Vue", "Angular", "Next.js", "Svelte")),
                         *(["Razor"] if any(x.endswith((".cshtml", ".razor")) for x in ui_files) else []),
                         *(["Svelte"] if "svelte" in deps else []), *(["React"] if "react" in deps else []),
                         *(["Vue"] if "vue" in deps else []), *(["Angular"] if "@angular/core" in deps else [])})
    if not frameworks and ui_files:
        frameworks = ["plain HTML/CSS/JS"]
    libs = sorted(rid for rid, pkgs in PACKAGES.items()
                  if any(d == p or (p.endswith("/") and d.startswith(p)) for p in pkgs for d in deps))
    themes = sorted({t.scope for t in tokens if re.search(r"dark|theme|prefers-color-scheme", t.scope, re.I)})
    seen_routes: set[str] = set()
    uniq_routes = [r for r in routes if not (r.route in seen_routes or seen_routes.add(r.route))]
    warnings = []
    if len(palette) > 24:
        warnings.append(f"{len(palette)} distinct colour literals: the palette is not consolidated into tokens")
    if len(spacing) > 16:
        warnings.append(f"{len(spacing)} distinct spacing values: no consistent spacing scale")
    if not tokens and ui_files:
        warnings.append("no design tokens (CSS custom properties / SCSS variables) found")
    components = sorted([*comps, *(c for c in css_classes.values())], key=lambda c: (c.kind != "page", -c.uses, c.name))
    return UIInventory(root=str(root), frameworks=frameworks, ui_libraries=libs, dependencies=deps, ui_files=ui_files,
                       tokens=tokens[:400], palette=_top(palette, 40), fonts=_top(fonts, 10), font_sizes=_top(sizes, 20),
                       spacing=_top(spacing, 30), radii=_top(radii, 12), breakpoints=_top(bps, 10),
                       components=components[:300], patterns=[UIPattern(name=k, evidence=v) for k, v in sorted(pattern_ev.items()) if v],
                       routes=uniq_routes[:80], themes=themes, warnings=warnings)


def inventory_brief(inv: UIInventory, css_excerpt_chars: int = 9000) -> str:
    """Compact text for the designer prompt: what exists, with citations, plus the main stylesheet's tokens."""
    if inv.is_empty():
        return "No existing UI was found (new project or backend-only). Propose a clean, minimal design system."
    def vals(xs):
        return ", ".join(f"{x.value}×{x.count}" for x in xs) or "—"
    lines = [f"Frameworks: {', '.join(inv.frameworks)}", f"UI libraries already used: {', '.join(inv.ui_libraries) or 'none'}",
             f"UI files: {len(inv.ui_files)} ({', '.join(inv.ui_files[:12])}{'…' if len(inv.ui_files) > 12 else ''})",
             f"Themes: {', '.join(inv.themes) or 'single theme'}", "Design tokens (name = value @scope path:line):"]
    lines += [f"  {t.name} = {t.value} @{t.scope} {t.path}:{t.line}" for t in inv.tokens[:120]]
    lines += [f"Palette literals: {vals(inv.palette[:16])}", f"Fonts: {vals(inv.fonts)}", f"Font sizes: {vals(inv.font_sizes[:12])}",
              f"Spacing: {vals(inv.spacing[:14])}", f"Radii: {vals(inv.radii)}", f"Breakpoints: {vals(inv.breakpoints)}",
              "Components (kind name path:line uses):"]
    lines += [f"  {c.kind} {c.name} {c.path}:{c.line} uses={c.uses}" for c in inv.components[:90]]
    lines += ["Patterns:"] + [f"  {p.name}: {'; '.join(p.evidence[:3])}" for p in inv.patterns]
    lines += ["Routes/pages: " + ", ".join(r.route for r in inv.routes[:30])]
    lines += [f"Warnings: {'; '.join(inv.warnings)}"] if inv.warnings else []
    main_css = next((f for f in inv.ui_files if f.endswith(".css")), None)
    if main_css:
        css = (Path(inv.root) / main_css).read_text(encoding="utf-8", errors="replace")[:css_excerpt_chars]
        lines += [f"<existing_stylesheet path=\"{main_css}\">", css, "</existing_stylesheet>"]
    return "\n".join(lines)


def resolves(inv: UIInventory, ref: str) -> bool:
    """Does "path:line" (or a bare component name) point at something the inventory knows?"""
    ref = ref.strip()
    if not ref:
        return False
    if ":" in ref and ref.rsplit(":", 1)[1].isdigit():
        path, line = ref.rsplit(":", 1)
        p = Path(inv.root) / path
        try:
            return p.is_file() and 1 <= int(line) <= len(p.read_text(encoding="utf-8", errors="replace").splitlines())
        except OSError:
            return False
    return any(c.name == ref for c in inv.components)
