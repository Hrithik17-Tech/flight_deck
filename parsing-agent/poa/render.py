"""Rendered UI checks with Playwright (optional extra `pip install -e ".[ui]"`), driving the installed Chrome or Edge
(no browser download). Used for design previews (P5) and, later, implemented UIs (P8).

Every request leaves nothing: network access is aborted, so a preview cannot reach POA's API or the internet even
while being checked. Without Playwright or a browser every check is NOT_TESTED — never reported as passed."""
from __future__ import annotations

import os
from dataclasses import dataclass, field

from .contracts import PreviewCheck

WIDTHS = (1440, 768, 390)
_PROBE = """() => {
  const vw = document.documentElement.clientWidth, sw = document.documentElement.scrollWidth;
  const unlabeled = [...document.querySelectorAll('input:not([type=hidden]),select,textarea')]
    .filter(e => !e.labels?.length && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !e.closest('label'))
    .map(e => e.name || e.id || e.type).slice(0, 8);
  const focusRule = [...document.styleSheets].some(s => { try { return [...s.cssRules].some(r => /focus/.test(r.cssText || '')); } catch { return false; } });
  const wide = [...document.querySelectorAll('body *')].filter(e => {
      const r = e.getBoundingClientRect(); if (r.right <= vw + 1) return false;
      for (let p = e.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') return false; }
      return true; })
    .map(e => e.tagName.toLowerCase() + (typeof e.className === 'string' && e.className ? '.' + e.className.split(' ')[0] : '')).slice(0, 5);
  return { vw, sw, unlabeled, focusRule, wide,
    h1: document.querySelectorAll('h1').length, main: !!document.querySelector('main,[role=main]'),
    states: [...new Set([...document.querySelectorAll('[data-preview-state]')].map(e => e.getAttribute('data-preview-state')))],
    smallTargets: [...document.querySelectorAll('button,a[href],[role=button]')].filter(e => { const r = e.getBoundingClientRect();
      return r.width > 0 && (r.width < 24 || r.height < 24); }).length };
}"""


@dataclass
class RenderResult:
    checks: list[PreviewCheck]
    screenshots: dict[int, bytes] = field(default_factory=dict)
    rendered: bool = False


def _not_tested(why: str) -> RenderResult:
    return RenderResult(checks=[PreviewCheck(name=n, status="NOT_TESTED", detail=why, blocking=False)
                                for n in ("renders_without_errors", "no_horizontal_overflow", "accessibility_basics",
                                          "states_present")])


def _launch(pw):
    preferred = os.environ.get("POA_BROWSER_CHANNEL")
    errors = []
    for channel in ([preferred] if preferred else []) + ["chrome", "msedge", None]:
        try:
            return pw.chromium.launch(channel=channel, headless=True) if channel else pw.chromium.launch(headless=True)
        except Exception as e:  # try the next installed browser
            errors.append(f"{channel or 'bundled chromium'}: {str(e).splitlines()[0][:120]}")
    raise RuntimeError("; ".join(errors))


def render_html(html: str, expected_states: list[str] | None = None, widths=WIDTHS,
                screenshots: bool = True, timeout_ms: int = 15000) -> RenderResult:
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        return _not_tested('Playwright is not installed (pip install -e ".[ui]")')
    try:
        with sync_playwright() as pw:
            browser = _launch(pw)
            try:
                return _check(browser, html, expected_states or [], widths, screenshots, timeout_ms)
            finally:
                browser.close()
    except Exception as e:
        return _not_tested(f"rendered check could not run (no browser, or the page failed to load): {str(e)[:300]}")


def _check(browser, html, expected_states, widths, screenshots, timeout_ms) -> RenderResult:
    ctx = browser.new_context(java_script_enabled=True, service_workers="block", offline=True)
    page = ctx.new_page()
    page.set_default_timeout(timeout_ms)
    errors: list[str] = []
    blocked: list[str] = []
    page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text[:200]}") if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(f"exception: {str(e)[:200]}"))

    def block(route):
        if not route.request.url.startswith(("data:", "about:")):
            blocked.append(route.request.url[:120])
        route.abort()
    page.route("**/*", block)
    shots: dict[int, bytes] = {}
    overflow, unlabeled, small = [], set(), 0
    probe = {}
    for w in widths:
        page.set_viewport_size({"width": w, "height": 900})
        page.set_content(html, wait_until="load")
        page.wait_for_timeout(150)
        probe = page.evaluate(_PROBE)
        if probe["sw"] > probe["vw"] + 1:
            overflow.append(f"{w}px: page {probe['sw']}px wide ({', '.join(probe['wide']) or 'unknown element'})")
        unlabeled |= set(probe["unlabeled"])
        small = max(small, probe["smallTargets"])
        if screenshots:
            shots[w] = page.screenshot(full_page=True)
    ctx.close()
    present = set(probe.get("states", []))
    missing = [s for s in expected_states if s not in present]
    a11y = [*([f"unlabelled inputs: {sorted(unlabeled)}"] if unlabeled else []),
            *([] if probe.get("focusRule") else ["no :focus / :focus-visible styles"]),
            *([] if probe.get("h1") else ["no <h1>"]), *([] if probe.get("main") else ["no <main> landmark"])]
    checks = [
        PreviewCheck(name="renders_without_errors", status="FAIL" if errors else "PASS",
                     detail="; ".join(errors[:5]) or f"no console errors or exceptions at {', '.join(map(str, widths))} px"),
        PreviewCheck(name="no_network_access", status="FAIL" if blocked else "PASS",
                     detail=f"tried to load {blocked[:3]}" if blocked else "no external requests (all blocked)"),
        PreviewCheck(name="no_horizontal_overflow", status="FAIL" if overflow else "PASS",
                     detail="; ".join(overflow) or f"fits at {', '.join(map(str, widths))} px"),
        PreviewCheck(name="accessibility_basics", status="FAIL" if a11y else "PASS",
                     detail="; ".join(a11y) or "inputs labelled, focus styles, h1 and main landmark present"),
        PreviewCheck(name="touch_targets", status="WARN" if small else "PASS", blocking=False,
                     detail=f"{small} control(s) smaller than 24x24 px at {min(widths)} px" if small else "controls ≥ 24x24 px"),
        PreviewCheck(name="states_present", status="FAIL" if missing else "PASS",
                     detail=f"missing data-preview-state for {missing}" if missing else
                     f"states reachable: {sorted(present) or 'none declared'}"),
    ]
    return RenderResult(checks=checks, screenshots=shots, rendered=True)


def render_file(root, rel: str, widths=WIDTHS, timeout_ms: int = 15000) -> RenderResult:
    """Render a static page of an implementation from its workspace. Only files inside `root` may load; every other
    request (network, other paths) is blocked. Pages that need a running server are out of scope here."""
    from pathlib import Path
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        return _not_tested('Playwright is not installed (pip install -e ".[ui]")')
    root = Path(root).resolve()
    target = (root / rel).resolve()
    if root not in target.parents or not target.is_file():
        return _not_tested(f"{rel} is not a file inside the workspace")
    try:
        with sync_playwright() as pw:
            browser = _launch(pw)
            try:
                ctx = browser.new_context(service_workers="block")
                page = ctx.new_page()
                page.set_default_timeout(timeout_ms)
                errors, blocked = [], []
                page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text[:200]}") if m.type == "error" else None)
                page.on("pageerror", lambda e: errors.append(f"exception: {str(e)[:200]}"))

                def gate(route):
                    url = route.request.url
                    if url.startswith("file:"):
                        from urllib.parse import urlparse
                        from urllib.request import url2pathname
                        p = Path(url2pathname(urlparse(url).path))
                        try:
                            ok = p.resolve() == root or root in p.resolve().parents
                        except OSError:
                            ok = False
                        return route.continue_() if ok else route.abort()
                    if not url.startswith(("data:", "about:")):
                        blocked.append(url[:120])
                    return route.abort()
                page.route("**/*", gate)
                overflow, a11y, probe = [], set(), {}
                for w in widths:
                    page.set_viewport_size({"width": w, "height": 900})
                    page.goto(target.as_uri(), wait_until="load")
                    page.wait_for_timeout(150)
                    probe = page.evaluate(_PROBE)
                    if probe["sw"] > probe["vw"] + 1:
                        overflow.append(f"{w}px: page {probe['sw']}px wide ({', '.join(probe['wide']) or 'unknown element'})")
                    if probe["unlabeled"]:
                        a11y.add(f"unlabelled inputs: {sorted(probe['unlabeled'])}")
                # file:// stylesheets are opaque to the page (cssRules throws): read the linked workspace CSS ourselves
                sheets = page.evaluate("() => [[...document.querySelectorAll('link[rel=stylesheet]')].map(l => l.href),"
                                       " [...document.querySelectorAll('style')].map(s => s.textContent).join(' ')]")
                css_text = sheets[1]
                for href in sheets[0]:
                    if href.startswith("file:"):
                        from urllib.parse import urlparse
                        from urllib.request import url2pathname
                        f = Path(url2pathname(urlparse(href).path))
                        if f.is_file() and (root in f.resolve().parents):
                            css_text += f.read_text(encoding="utf-8", errors="replace")
                probe["focusRule"] = probe.get("focusRule") or ":focus" in css_text
                ctx.close()
            finally:
                browser.close()
    except Exception as e:
        return _not_tested(f"rendered check could not run (no browser, or the page failed to load): {str(e)[:300]}")
    if not probe.get("focusRule"):
        a11y.add("no :focus / :focus-visible styles")
    checks = [
        PreviewCheck(name="renders_without_errors", status="FAIL" if errors else "PASS", detail="; ".join(errors[:5]) or "no console errors"),
        PreviewCheck(name="no_horizontal_overflow", status="FAIL" if overflow else "PASS", detail="; ".join(overflow) or "fits at every width"),
        PreviewCheck(name="accessibility_basics", status="FAIL" if a11y else "PASS", detail="; ".join(sorted(a11y)) or "basics present"),
        PreviewCheck(name="external_requests", status="WARN" if blocked else "PASS", blocking=False,
                     detail=f"blocked during the check: {blocked[:3]}" if blocked else "none"),
    ]
    return RenderResult(checks=checks, rendered=True)
