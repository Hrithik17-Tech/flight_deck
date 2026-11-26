/* POA Control Room — dependency-free SPA over the POA JSON API. All dynamic text goes through esc().
   Globals used by intake.js (keep names and signatures): routes, STATUS, STAGE_INDEX, decisionPanel, runClick, runPage,
   newRunPage, render, api, post, toast, badge, esc, $, store, autoRefresh, refreshTimer, identity, fmtUsd. */
"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtUsd = (v) => v == null ? "—" : "$" + (v < 0.01 && v > 0 ? v.toFixed(4) : v.toFixed(2));
const fmtPct = (v) => v == null ? "—" : Math.round(v * 100) + "%";
const fmtNum = (v) => v == null ? "—" : Number(v).toLocaleString();
const fmtTime = (ts) => ts ? new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
const store = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
                set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } } };

// ---------------------------------------------------------------- status vocabulary (icon + label, never colour alone)
const STATUS = {
  VERIFIED: ["good", "✓", "Verified"], VERIFIED_WITH_WARNINGS: ["good", "✓", "Verified (warnings)"],
  COMPLETED: ["good", "✓", "Completed"], COMPLETED_WITH_ISSUES: ["serious", "!", "Completed with issues"],
  FAILED: ["critical", "✕", "Failed"], FAILED_VERIFICATION: ["critical", "✕", "Failed verification"],
  PARTIALLY_VERIFIED: ["serious", "◐", "Partially verified"], NOT_VERIFIABLE: ["warning", "?", "Needs human check"],
  BLOCKED: ["serious", "!", "Blocked"], NEEDS_ATTENTION: ["serious", "!", "Needs attention"],
  AWAITING_CLARIFICATION: ["warning", "◷", "Awaiting clarification"], AWAITING_PLAN_APPROVAL: ["warning", "◷", "Awaiting plan approval"],
  AWAITING_APPROVAL: ["warning", "◷", "Awaiting approval"], PLAN_INVALID: ["critical", "✕", "Plan invalid"],
  VERIFICATION_PENDING: ["warning", "◷", "Verifying"], RETRYING: ["serious", "↻", "Retrying"],
  DISPATCHED: ["info", "▸", "With agent"], RUNNING: ["info", "▸", "Running"], EXECUTING: ["info", "▸", "Executing"],
  READY: ["info", "•", "Ready"], APPROVED: ["info", "•", "Approved"], PLANNED: ["", "•", "Planned"], CREATED: ["", "•", "Created"],
  CONTRACTS_ISSUED: ["info", "•", "Contracts issued"], PLAN_APPROVED: ["info", "•", "Plan approved"],
  INTAKE_DONE: ["info", "▸", "Analysing"], REQUIREMENTS_ACCEPTED: ["info", "▸", "Analysing project"],
  GAP_ANALYSED: ["info", "▸", "Planning"], CANCELLED: ["", "–", "Cancelled"], REJECTED: ["", "–", "Rejected"],
  SUPERSEDED: ["", "–", "Superseded"], CANCELLED_RUN: ["", "–", "Cancelled"], RESOLVED: ["good", "✓", "Resolved"], RECOVERING: ["serious", "↻", "Recovering"],
  ESCALATED: ["critical", "!", "Escalated"], CLOSED: ["", "–", "Closed"], MET: ["good", "✓", "Met"], NOT_MET: ["critical", "✕", "Not met"],
  PARTIAL: ["serious", "◐", "Partial"], NOT_TESTED: ["warning", "?", "Not tested"],
  CONFIRMED: ["good", "✓", "Confirmed"], IMPLIED: ["info", "≈", "Implied"], SPECULATIVE: ["warning", "?", "Speculative"],
  CONTRADICTED: ["critical", "≠", "Contradicted"], ACTIVE: ["good", "✓", "Active"], CONFLICT: ["critical", "≠", "Conflict"],
  HYPOTHESIS: ["warning", "?", "Hypothesis"], ok: ["good", "✓", "OK"], error: ["critical", "✕", "Error"],
  invalid: ["serious", "!", "Invalid"], pending: ["warning", "◷", "Pending"],
  INTAKE_REVIEW: ["critical", "!", "Parsing needs review"],
};
const badge = (s, label) => { const [cls, icon, text] = STATUS[s] || ["", "•", String(s ?? "—").replaceAll("_", " ").toLowerCase()];
  return `<span class="badge ${cls}" data-icon="${icon}">${esc(label || text)}</span>`; };
const STATUS_COLOR = { good: "var(--good)", warning: "var(--warning)", serious: "var(--serious)", critical: "var(--critical)", info: "var(--series-1)", "": "var(--neutral)" };
const statusColor = (s) => STATUS_COLOR[(STATUS[s] || [""])[0]];
const INACTIVE_TASK = new Set(["SUPERSEDED", "CANCELLED", "REJECTED"]);
const isDesignTask = (t) => t.contract?.type === "UI_DESIGN";
const TERMINAL_RUN = new Set(["COMPLETED", "COMPLETED_WITH_ISSUES", "CANCELLED"]);
/** Tasks that still count (superseded/cancelled history is reported separately, never as "not verified"). */
const activeTasks = (states, total) => total - Object.entries(states || {}).reduce((n, [s, c]) => n + (INACTIVE_TASK.has(s) ? c : 0), 0);

// ---------------------------------------------------------------- api
const actor = () => ($("#actor")?.value || "").trim() || "dashboard-user";
async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { "X-POA-Actor": actor(), ...(opts.body && !(opts.body instanceof FormData) ? { "Content-Type": "application/json" } : {}), ...(opts.headers || {}) } });
  if (res.status === 401 && path !== "/api/login") { showLogin(); throw new Error("Please sign in"); }
  if (!res.ok) { let d = res.statusText; try { d = (await res.json()).detail || d; } catch { /* not JSON */ } const err = new Error(d); err.status = res.status; throw err; }
  const type = res.headers.get("content-type") || "";
  return type.includes("json") ? res.json() : res.text();
}
const post = (path, body) => api(path, { method: "POST", body: body instanceof FormData ? body : JSON.stringify(body || {}) });
function toast(msg, kind) { const t = $("#toast"); t.textContent = msg; t.className = kind === "error" ? "error" : ""; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), kind === "error" ? 7000 : 4200); }

// ---------------------------------------------------------------- rendering helpers
/** Replace a container's HTML. With keep=true (background refresh, tab switch) the user's context survives:
    open/closed disclosures (by data-key, else by summary text), typed values, expanded text. */
function paint(html, keep = false, root = $("#app")) {
  const keyOf = (d) => d.dataset.key || "s:" + ($("summary", d)?.textContent || "").trim().slice(0, 80);
  let disclosure = null, values = null, clamps = null;
  if (keep) {
    disclosure = new Map($$("details", root).map((d) => [keyOf(d), d.open]));
    values = new Map($$("input[id], textarea[id], select[id]", root).filter((e) => e.type !== "file" && e.type !== "password").map((e) => [e.id, e.value]));
    clamps = new Set($$(".clamp.open[data-key]", root).map((e) => e.dataset.key));
  }
  // live iframes (design previews) survive a re-render when their src is unchanged, so an interaction is not reset
  const frames = keep ? new Map($$("iframe[data-key]", root).map((f) => [f.dataset.key + "|" + f.getAttribute("src"), f])) : null;
  root.innerHTML = html;
  if (frames?.size) $$("iframe[data-key]", root).forEach((f) => { const old = frames.get(f.dataset.key + "|" + f.getAttribute("src"));
    if (old) { old.style.cssText = f.style.cssText; old.className = f.className; f.replaceWith(old); } });
  if (keep) {
    $$("details", root).forEach((d) => { const k = keyOf(d); if (disclosure.has(k)) d.open = disclosure.get(k); });
    values.forEach((v, id) => { const e = document.getElementById(id); if (e && root.contains(e) && v) e.value = v; });
    clamps.forEach((k) => root.querySelector(`.clamp[data-key="${CSS.escape(k)}"]`)?.classList.add("open"));
  }
  $$("tr[data-href]", root).forEach((tr) => (tr.tabIndex = 0));
}
/** Skip a background re-render when the data has not changed (keeps selection, hover and scroll perfectly still). */
const lastData = {};
function unchanged(key, data, quiet) {
  const sig = JSON.stringify(data);
  const same = quiet && lastData[key] === sig;
  lastData[key] = sig;
  return same;
}
function stateView({ icon = "?", title, text = "", actions = "", kind = "" }) {
  return `<div class="state ${kind}"><div class="icon" aria-hidden="true">${icon}</div><h1>${esc(title)}</h1>${text ? `<p>${esc(text)}</p>` : ""}${actions ? `<div class="actions">${actions}</div>` : ""}</div>`;
}
const skeleton = () => `<div class="skeleton" aria-label="Loading"><div class="bar" style="width:30%;height:22px"></div><div class="bar" style="width:55%"></div>
  <div class="grid kpis four">${'<div class="block"></div>'.repeat(4)}</div><div class="block" style="height:220px"></div></div>`;
const kpiTile = (label, value, sub = "") => `<div class="card kpi"><div class="label">${esc(label)}</div><div class="value">${value}</div>${sub ? `<div class="sub">${esc(sub)}</div>` : ""}</div>`;
const field = (label, control, { help = "", required = false } = {}) =>
  `<label class="field"><span>${esc(label)}${required ? ' <span class="req" aria-hidden="true">*</span>' : ""}</span>${control}${help ? `<span class="help">${esc(help)}</span>` : ""}</label>`;
async function busy(btn, fn) {
  if (btn) { btn.setAttribute("aria-busy", "true"); btn.disabled = true; }
  try { return await fn(); } finally { if (btn && btn.isConnected) { btn.removeAttribute("aria-busy"); btn.disabled = false; } }
}

// ---------------------------------------------------------------- dialog (replaces window.prompt)
/** ask({title, lead, fields:[{name,label,type:'text'|'textarea'|'select',options:[{value,label}],required,help,placeholder}],
    confirm, danger}) → Promise<values | null> */
function ask({ title, lead = "", fields = [], confirm = "Confirm", danger = false }) {
  const dlg = $("#dialog");
  const control = (f) => f.type === "select"
    ? `<select name="${esc(f.name)}" ${f.required ? "required" : ""}>${f.options.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join("")}</select>`
    : f.type === "textarea" ? `<textarea class="short" name="${esc(f.name)}" ${f.required ? "required" : ""} placeholder="${esc(f.placeholder || "")}"></textarea>`
    : `<input name="${esc(f.name)}" ${f.required ? "required" : ""} placeholder="${esc(f.placeholder || "")}" autocomplete="off">`;
  dlg.innerHTML = `<form novalidate><h2 id="dialog-title">${esc(title)}</h2>${lead ? `<p class="lead">${esc(lead)}</p>` : ""}
    ${fields.map((f) => field(f.label, control(f), f)).join("")}<p class="small" id="dialog-error" role="alert" style="color:var(--critical-ink)" hidden></p>
    <div class="actions end"><button type="button" data-dlg-cancel>Cancel</button><button type="submit" class="${danger ? "danger solid" : "primary"}">${esc(confirm)}</button></div></form>`;
  return new Promise((resolve) => {
    const form = $("form", dlg);
    form.onsubmit = (e) => {
      e.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      const missing = fields.filter((f) => f.required && !String(values[f.name] || "").trim());
      if (missing.length) { const err = $("#dialog-error"); err.textContent = `${missing.map((f) => f.label).join(", ")}: required.`; err.hidden = false;
        form.elements[missing[0].name].focus(); return; }
      resolve(values); dlg.close();
    };
    $("[data-dlg-cancel]", dlg).onclick = () => dlg.close();
    dlg.onclose = () => resolve(null);                      // no-op when already resolved
    dlg.showModal();
    (form.querySelector("input, textarea, select") || form.querySelector("[type=submit]")).focus();
  });
}

// ---------------------------------------------------------------- tooltip
const tip = $("#tooltip");
document.addEventListener("pointermove", (e) => {
  const el = e.target.closest?.("[data-tip]");
  if (!el) { tip.hidden = true; return; }
  tip.innerHTML = el.getAttribute("data-tip"); tip.hidden = false;      // attribute holds HTML whose text parts are escaped
  const r = tip.getBoundingClientRect();
  tip.style.left = Math.min(e.clientX + 14, innerWidth - r.width - 8) + "px";
  tip.style.top = Math.min(e.clientY + 14, innerHeight - r.height - 8) + "px";
});
/** data-tip attribute value: text is escaped once for the tooltip HTML and once more for the attribute. */
const tipAttr = (title, ...lines) => esc(`<strong>${esc(title)}</strong>${lines.filter(Boolean).map((l) => "<br>" + esc(l)).join("")}`);

// ---------------------------------------------------------------- charts (thin marks, recessive grid, table view)
function chartCard(id, title, subtitle, svg, rows, cols) {
  const table = `<div class="table-wrap" hidden><table><thead><tr>${cols.map((c) => `<th class="${c.num ? "num" : ""}">${esc(c.label)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td class="${c.num ? "num" : ""}">${c.html ? c.get(r) : esc(c.get(r))}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  return `<section class="card chart" id="${id}"><div class="chart-head"><div><h2>${esc(title)}</h2>${subtitle ? `<div class="muted small">${esc(subtitle)}</div>` : ""}</div>
    ${rows.length ? `<button class="toggle ghost" data-toggle-table="${id}" type="button" aria-pressed="false">Table</button>` : ""}</div>
    <div class="plot">${rows.length ? svg : `<div class="empty">No data yet</div>`}</div>${table}</section>`;
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-toggle-table]"); if (!b) return;
  const card = document.getElementById(b.dataset.toggleTable);
  const tbl = $(".table-wrap", card), plot = $(".plot", card);
  const showTable = tbl.hidden; tbl.hidden = !showTable; plot.hidden = showTable; b.textContent = showTable ? "Chart" : "Table";
  b.setAttribute("aria-pressed", String(showTable));
});

/** Horizontal ranked bars. items: [{label, value, color?, icon?, tipExtra?}] */
function hbars(items, fmt, { color = "var(--series-1)" } = {}) {
  const max = Math.max(...items.map((d) => d.value), 0) || 1, rowH = 30, labelW = 170, w = 560, valW = 70;
  const plotW = w - labelW - valW;
  const rows = items.map((d, i) => {
    const y = i * rowH, bw = Math.max(d.value > 0 ? 2 : 0, (d.value / max) * plotW);
    const c = d.color || color;
    return `<g data-tip="${tipAttr(d.label, fmt(d.value), d.tipExtra)}">
      <rect class="hit" x="0" y="${y}" width="${w}" height="${rowH}"></rect>
      <text class="lbl" x="${labelW - 10}" y="${y + rowH / 2 + 4}" text-anchor="end">${d.icon ? esc(d.icon) + " " : ""}${esc(d.label.length > 26 ? d.label.slice(0, 25) + "…" : d.label)}</text>
      <rect x="${labelW}" y="${y + 8}" width="${bw}" height="${rowH - 16}" rx="4" fill="${c}"></rect>
      <text class="val" x="${labelW + bw + 8}" y="${y + rowH / 2 + 4}">${esc(fmt(d.value))}</text></g>`;
  }).join("");
  return `<svg viewBox="0 0 ${w} ${items.length * rowH}" role="img" aria-label="bar chart">${rows}</svg>`;
}

/** Vertical columns over time (single series, one axis). items: [{label, value}] */
function columns(items, fmt) {
  const w = 600, h = 200, padL = 52, padB = 26, padT = 10, max = Math.max(...items.map((d) => d.value), 0) || 1;
  const n = items.length, slot = (w - padL) / Math.max(n, 1), bw = Math.min(36, slot - 6);
  const ticks = [0, max / 2, max];
  const grid = ticks.map((t) => { const y = padT + (h - padT - padB) * (1 - t / max);
    return `<line x1="${padL}" x2="${w}" y1="${y}" y2="${y}"></line><text x="${padL - 6}" y="${y + 4}" text-anchor="end">${esc(fmt(t))}</text>`; }).join("");
  const bars = items.map((d, i) => {
    const bh = Math.max(d.value > 0 ? 2 : 0, (h - padT - padB) * d.value / max), x = padL + i * slot + (slot - bw) / 2, y = h - padB - bh;
    return `<g data-tip="${tipAttr(d.label, fmt(d.value))}"><rect class="hit" x="${padL + i * slot}" y="${padT}" width="${slot}" height="${h - padT - padB}"></rect>
      <path d="M${x},${h - padB} V${y + 4} q0,-4 4,-4 h${bw - 8} q4,0 4,4 V${h - padB} Z" fill="var(--series-1)"></path>
      ${n <= 14 || i % Math.ceil(n / 10) === 0 ? `<text class="lbl" x="${x + bw / 2}" y="${h - 8}" text-anchor="middle">${esc(d.label.slice(5))}</text>` : ""}</g>`;
  }).join("");
  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="column chart"><g class="grid axis">${grid}</g>${bars}</svg>`;
}

// ---------------------------------------------------------------- router
const routes = [
  [/^#?\/?$/, overviewPage, "overview"], [/^#\/runs$/, runsPage, "runs"], [/^#\/runs\/([\w-]+)(?:\/(\w+))?$/, runPage, "runs"],
  [/^#\/agents$/, agentsPage, "agents"], [/^#\/failures$/, failuresPage, "failures"], [/^#\/knowledge$/, knowledgePage, "knowledge"],
  [/^#\/usage$/, usagePage, "usage"], [/^#\/new$/, newRunPage, "new"],
];
let refreshTimer = null;
let lastRouteBase = null;
const loadbar = { start() { const b = $("#loadbar"); b.className = ""; void b.offsetWidth; b.className = "on"; },
                  done() { $("#loadbar").className = "done"; } };
async function render() {
  clearInterval(refreshTimer); refreshTimer = null;
  const hash = location.hash || "#/";
  const app = $("#app");
  for (const [re, fn, nav] of routes) {
    const m = hash.match(re);
    if (!m) continue;
    $$("nav a").forEach((a) => { const on = a.dataset.nav === nav; a.classList.toggle("active", on); on ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"); });
    const base = hash.split("/").slice(0, 3).join("/");             // a run's tabs are one page; other routes are separate pages
    const newPage = base !== lastRouteBase; lastRouteBase = base;
    loadbar.start(); app.setAttribute("aria-busy", "true");
    const sk = newPage ? setTimeout(() => { app.innerHTML = skeleton(); }, 200) : null;
    try { await fn(...m.slice(1)); }
    catch (e) { app.innerHTML = errorView(e); }
    finally { clearTimeout(sk); loadbar.done(); app.setAttribute("aria-busy", "false"); }
    if (newPage) { window.scrollTo(0, 0); app.focus({ preventScroll: true }); }
    return;
  }
  lastRouteBase = null;
  app.innerHTML = stateView({ icon: "?", title: "Page not found", text: "This address does not match any page of the control room.",
    actions: `<a class="button primary" href="#/">Go to overview</a><a class="button" href="#/runs">All runs</a>` });
}
function errorView(e) {
  if (e.status === 404 && /run/i.test(e.message)) return stateView({ icon: "?", title: "Run not found", text: "It may have been removed, or the link is wrong.",
    actions: `<a class="button primary" href="#/runs">All runs</a>` });
  return stateView({ icon: "!", kind: "error", title: "Could not load this page", text: e.message,
    actions: `<button class="primary" type="button" onclick="render()">Try again</button><a class="button" href="#/">Overview</a>` });
}
const autoRefresh = (fn, ms = 5000) => { clearInterval(refreshTimer);
  refreshTimer = setInterval(() => { if (!document.hidden && !$("dialog[open]") && !document.activeElement?.matches("input,textarea,select")) fn(true); }, ms); };
window.addEventListener("hashchange", render);
document.addEventListener("click", (e) => {                        // skip link: focus content without touching the router
  if (e.target.closest(".skip-link")) { e.preventDefault(); $("#app").focus(); }
});

// ---------------------------------------------------------------- overview
async function overviewPage(quiet) {
  const o = await api("/api/overview"), k = o.kpis;
  if (!quiet) autoRefresh(overviewPage);
  if (unchanged("overview", o, quiet)) return;
  const active = k.tasks_active ?? activeTasks(o.task_states, k.tasks);
  const tiles = [
    kpiTile("Runs", fmtNum(k.runs), `${fmtNum(k.requirements)} requirements analysed`),
    kpiTile("Tasks verified", `${fmtNum(k.tasks_verified)}<span class="of"> / ${fmtNum(active)}</span>`, `independently verified · ${fmtNum(k.tasks - active)} superseded or cancelled not counted`),
    kpiTile("First-pass rate", fmtPct(k.first_pass_rate), "verified on the first attempt"),
    kpiTile("False successes caught", fmtNum(k.false_success_caught), "agent said done, verification disagreed"),
    kpiTile("Open failures", fmtNum(k.failures_open), `${fmtNum(k.failures)} failures in total`),
    kpiTile("Model spend", fmtUsd(k.cost_usd), `${fmtNum(k.model_calls)} calls · ${fmtNum(k.tokens)} tokens`),
    kpiTile("Cost per verified task", fmtUsd(k.cost_per_verified_task), "total spend ÷ verified tasks"),
    kpiTile("Time to plan (median)", k.median_minutes_to_plan == null ? "—" : `${k.median_minutes_to_plan} min`, "intake → plan ready"),
  ];
  const states = Object.entries(o.task_states).map(([s, v]) => ({ label: (STATUS[s] || [, , s])[2], value: v, color: statusColor(s), icon: (STATUS[s] || [, "•"])[1] })).sort((a, b) => b.value - a.value);
  const verif = Object.entries(o.verification_outcomes).map(([s, v]) => ({ label: (STATUS[s] || [, , s])[2], value: v, color: statusColor(s), icon: (STATUS[s] || [, "•"])[1] })).sort((a, b) => b.value - a.value);
  const fails = Object.entries(o.failures_by_category).map(([s, v]) => ({ label: s.toLowerCase(), value: v, color: "var(--neutral)" })).sort((a, b) => b.value - a.value);
  const days = o.cost_by_day.map((d) => ({ label: d.day, value: d.cost_usd }));
  const roles = o.cost_by_role.map((d) => ({ label: d.role, value: d.cost_usd }));
  paint(`
    <div class="page-head"><div><h1>Overview</h1><div class="muted">How the parsing &amp; orchestration agent is performing across all runs</div></div>
      <a class="button primary" href="#/new">+ New run</a></div>
    ${o.pending.length ? `<section class="callout" aria-labelledby="pending-h"><h2 id="pending-h">Needs your decision (${o.pending.length})</h2>
      ${o.pending.map((p) => `<div class="queue-item"><div>${badge(p.status)} <strong>${esc(p.action)}</strong><div class="muted small">${esc(p.title)} · ${esc(p.run_id)}</div></div>
      <a class="button" href="#/runs/${esc(p.run_id)}">Open</a></div>`).join("")}</section>` : ""}
    <div class="grid kpis four">${tiles.join("")}</div>
    <div class="grid two">
      ${chartCard("c-states", "Task outcomes", "current state of every planned task", hbars(states, fmtNum), states, [{ label: "State", get: (r) => r.label }, { label: "Tasks", get: (r) => fmtNum(r.value), num: true }])}
      ${chartCard("c-verif", "Verification verdicts", "every verification attempt, by verdict", hbars(verif, fmtNum), verif, [{ label: "Verdict", get: (r) => r.label }, { label: "Attempts", get: (r) => fmtNum(r.value), num: true }])}
      ${chartCard("c-cost", "Model spend by day", "USD, all runs", columns(days, fmtUsd), days, [{ label: "Day", get: (r) => r.label }, { label: "Spend", get: (r) => fmtUsd(r.value), num: true }])}
      ${chartCard("c-role", "Model spend by role", "where the money goes", hbars(roles, fmtUsd), roles, [{ label: "Role", get: (r) => r.label }, { label: "Spend", get: (r) => fmtUsd(r.value), num: true }])}
      ${chartCard("c-fail", "Failures by category", "classified before recovery", hbars(fails, fmtNum, { color: "var(--neutral)" }), fails, [{ label: "Category", get: (r) => r.label }, { label: "Failures", get: (r) => fmtNum(r.value), num: true }])}
    </div>
    <section class="card section-gap"><h2>Recent runs</h2>${runsTable(o.recent_runs)}</section>`, quiet);
}

function runsTable(runs) {
  if (!runs.length) return `<div class="empty">No runs yet. <a href="#/new">Start one</a>.</div>`;
  return `<div class="table-wrap"><table><thead><tr><th>Run</th><th>Status</th><th class="num">Requirements</th><th>Tasks verified</th>
    <th class="num">Failures</th><th class="num">Model spend</th><th>Created</th></tr></thead><tbody>
    ${runs.map((r) => { const active = r.active_tasks ?? activeTasks(r.task_states, r.tasks);
      return `<tr data-href="#/runs/${esc(r.id)}"><td><a href="#/runs/${esc(r.id)}" tabindex="-1"><strong>${esc(r.title)}</strong></a><div class="muted small mono">${esc(r.id)} · ${esc(r.project_id)}</div></td>
      <td>${badge(r.status)}</td><td class="num">${fmtNum(r.requirements)}</td>
      <td><div class="actions"><div class="progress" role="img" aria-label="${r.verified} of ${active} active tasks verified"><span style="width:${active ? (100 * r.verified / active) : 0}%"></span></div><span class="small">${r.verified}/${active}</span></div></td>
      <td class="num">${r.open_failures ? `<span class="badge critical" data-icon="!">${r.open_failures} open</span>` : fmtNum(r.failures)}</td>
      <td class="num">${fmtUsd(r.cost_usd)}</td><td class="small">${fmtTime(r.created_at)}</td></tr>`; }).join("")}</tbody></table></div>`;
}
document.addEventListener("click", (e) => { const tr = e.target.closest("tr[data-href]"); if (tr && !e.target.closest("a,button,summary,details")) location.hash = tr.dataset.href; });
document.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches?.("tr[data-href]")) location.hash = e.target.dataset.href; });

async function runsPage(quiet) {
  const runs = await api("/api/runs");
  if (!quiet) autoRefresh(runsPage);
  if (unchanged("runs", runs, quiet)) return;
  paint(`<div class="page-head"><div><h1>Runs</h1><div class="muted">Every requirement intake and what happened to it</div></div><a class="button primary" href="#/new">+ New run</a></div>
    <section class="card">${runsTable(runs)}</section>`, quiet);
}

// ---------------------------------------------------------------- run detail
const STAGES = [["INTAKE_DONE", "Intake"], ["REQUIREMENTS_ACCEPTED", "Requirements"], ["GAP_ANALYSED", "Gap analysis"],
  ["AWAITING_PLAN_APPROVAL", "Plan"], ["CONTRACTS_ISSUED", "Contracts"], ["EXECUTING", "Execution"], ["COMPLETED", "Done"]];
const STAGE_INDEX = { CREATED: 0, INTAKE_DONE: 0, INTAKE_REVIEW: 0, AWAITING_CLARIFICATION: 1, REQUIREMENTS_ACCEPTED: 2, GAP_ANALYSED: 3,
  AWAITING_PLAN_APPROVAL: 3, PLAN_INVALID: 3, PLAN_APPROVED: 4, CONTRACTS_ISSUED: 5, EXECUTING: 5, NEEDS_ATTENTION: 5,
  COMPLETED: 7, COMPLETED_WITH_ISSUES: 7 };
const ATTENTION = new Set(["AWAITING_CLARIFICATION", "AWAITING_PLAN_APPROVAL", "PLAN_INVALID", "NEEDS_ATTENTION", "INTAKE_REVIEW"]);
const segCache = {};

function stepper(d) {
  const r = d.run, cancelled = r.status === "CANCELLED";
  // A cancelled run freezes at the last stage it reached (derived from what it produced).
  const idx = cancelled ? (d.tasks.length ? 5 : d.plan ? 3 : d.gap ? 2 : d.requirements ? 1 : 0) : (STAGE_INDEX[r.status] ?? 0);
  return `<ol class="stepper" aria-label="Run progress" style="list-style:none;padding:0">${STAGES.map(([, label], i) => {
    const cls = i < idx ? "done" : i === idx ? (cancelled ? "stopped" : ATTENTION.has(r.status) ? "current attention" : "current") : "";
    const dot = i < idx ? "✓" : i === idx && cancelled ? "✕" : i + 1;
    const sr = i < idx ? "done" : i === idx ? (cancelled ? "cancelled here" : "current") : "not reached";
    return `<li class="step ${cls}"><span class="dot" aria-hidden="true">${dot}</span>${label}${i === idx && cancelled ? " · cancelled" : ""}<span class="sr-only"> (${sr})</span>${i < STAGES.length - 1 ? '<span class="sep" aria-hidden="true"></span>' : ""}</li>`;
  }).join("")}</ol>`;
}

async function runPage(rid, tab, quiet) {
  if (typeof tab === "boolean") { quiet = tab; tab = undefined; }
  tab = tab || (location.hash.match(/^#\/runs\/[\w-]+\/(\w+)$/) || [])[1] || "summary";
  const d = await api(`/api/runs/${rid}`);
  const r = d.run;
  if (TERMINAL_RUN.has(r.status)) { clearInterval(refreshTimer); refreshTimer = null; }      // nothing will change: stop polling
  else if (!quiet || !refreshTimer) autoRefresh((q) => runPage(rid, undefined, q), 4000);
  if (tab !== "log" && unchanged(`run:${rid}:${tab}`, d, quiet)) return;
  if (!segCache[rid] || segCache[rid].n !== d.sources.length) segCache[rid] = { n: d.sources.length, map: await api(`/api/runs/${rid}/segments`) };
  const active = r.active_tasks ?? activeTasks(r.task_states, r.tasks);
  const tabs = [["summary", "Summary"], ["requirements", `Requirements (${r.requirements})`], ["gap", "Gap & impact"], ["plan", "Plan"],
    ["tasks", `Tasks (${active})`], ["failures", `Failures (${d.failures.length})`], ["log", "Activity log"], ["cost", `Cost (${fmtUsd(r.cost_usd)})`], ["report", "Report"]];
  const designTasks = d.tasks.filter(isDesignTask);
  if (designTasks.length && TAB.design) tabs.splice(4, 0, ["design", `Design (${designTasks.length})`]);   // design.js
  if (!TAB[tab] || (tab === "design" && !designTasks.length)) tab = "summary";
  const scrollY = window.scrollY;
  const tabHtml = await TAB[tab](d, rid);
  paint(`
    <div class="page-head"><div><div class="muted small mono">${esc(rid)} · ${esc(r.project_id)} · via ${esc(d.settings.channel || "cli")}${d.settings.requester ? " · " + esc(d.settings.requester) : ""}</div>
      <h1>${esc(r.title)}</h1><div class="actions">${badge(r.status)}<span class="muted small">updated ${fmtTime(r.updated_at)} · approval mode ${esc(r.approval_mode)}</span></div></div>
      <div class="actions"><a class="button" href="/api/runs/${esc(rid)}/report" target="_blank" rel="noopener">Open report</a>
        ${["INTAKE_DONE", "REQUIREMENTS_ACCEPTED", "GAP_ANALYSED", "PLAN_APPROVED", "CONTRACTS_ISSUED", "EXECUTING"].includes(r.status) ? `<button type="button" data-act="resume">Resume</button>` : ""}
        ${!TERMINAL_RUN.has(r.status) ? `<button type="button" class="danger" data-act="cancel-run">Cancel run</button>` : ""}</div></div>
    ${stepper(d)}
    ${d.error ? `<div class="callout critical" role="alert"><strong>The run stopped on an error.</strong> <span class="small">${esc(d.error)}</span><div class="actions" style="margin-top:8px"><button type="button" class="primary" data-act="resume">Retry</button></div></div>` : ""}
    ${r.waiting_for ? `<div class="callout info"><strong>Waiting for a model response</strong> (handoff mode): <span class="mono small">${esc(r.waiting_for)}</span></div>` : ""}
    ${decisionPanel(d)}
    <div class="tabs" role="tablist" aria-label="Run sections">${tabs.map(([k, l]) => `<button type="button" role="tab" id="tab-${k}" aria-controls="tab" aria-selected="${k === tab}" tabindex="${k === tab ? 0 : -1}" data-tab="${k}">${esc(l)}</button>`).join("")}</div>
    <div id="tab" role="tabpanel" aria-labelledby="tab-${tab}">${tabHtml}</div>`, quiet);
  if (quiet) window.scrollTo(0, scrollY);
  $("#app").onclick = (e) => runClick(e, rid, d);
  $("#app").onkeydown = (e) => {                                      // ARIA tabs: arrow keys move between tabs
    const t = e.target.closest?.("[role=tab]"); if (!t || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    const all = $$("[role=tab]"), i = all.indexOf(t);
    const next = e.key === "Home" ? all[0] : e.key === "End" ? all[all.length - 1] : all[(i + (e.key === "ArrowRight" ? 1 : -1) + all.length) % all.length];
    e.preventDefault(); next.focus(); next.click();
  };
}

function decisionPanel(d) {
  const r = d.run, req = d.requirements;
  if (r.status === "AWAITING_CLARIFICATION" && req) {
    return `<section class="callout" aria-labelledby="gate-a-h"><h2 id="gate-a-h">Clarification needed before planning (Gate A)</h2>
      <ul class="tight">${req.clarification_reasons.map((q) => `<li>${esc(q)}</li>`).join("")}</ul>
      <div class="decision-zones">
        <div class="zone"><h3>Answer the questions</h3>
          ${field("Your answers", `<textarea id="answers" placeholder="CON-1: …&#10;MISS-1: …"></textarea>`, { help: "Become a traceable clarification source; POA re-analyses with them." })}
          <div class="actions"><button type="button" class="primary" data-act="clarify">Submit answers</button></div></div>
        <div class="zone"><h3>Or proceed with assumptions</h3>
          ${field("Reason", `<textarea id="accept-reason" class="short" placeholder="e.g. Defaults are acceptable for the pilot"></textarea>`, { required: true, help: "The open questions are recorded as documented assumptions." })}
          <div class="actions"><button type="button" data-act="accept-req">Proceed anyway</button></div></div>
      </div></section>`;
  }
  if ((r.status === "AWAITING_PLAN_APPROVAL" || r.status === "PLAN_INVALID") && d.plan) {
    const ci = d.change_impact, invalid = r.status === "PLAN_INVALID";
    const impact = ci ? `<h3>Impact of the requirement change</h3><div class="small muted">added ${esc(ci.diff.added.join(", ") || "—")} · modified ${esc(ci.diff.modified.join(", ") || "—")} · removed ${esc(ci.diff.removed.join(", ") || "—")}</div>
      <div class="table-wrap"><table><thead><tr><th>Task</th><th>Current state</th><th>Effect</th><th>Why</th></tr></thead><tbody>${ci.tasks.map((t) => `<tr><td><span class="mono">${esc(t.key)}</span> ${esc(t.title)}</td><td>${badge(t.state)}</td>
      <td>${badge({ KEEP: "VERIFIED", REPLACE: "RETRYING", CANCEL: "CANCELLED", REWORK: "BLOCKED", REVERT_REVIEW: "FAILED" }[t.action], t.action.replace("_", " ").toLowerCase())}</td><td class="small">${esc(t.reason)}</td></tr>`).join("")}</tbody></table></div>` : "";
    const keys = [...(d.requirements?.analysis.requirements || []).map((x) => x.key), ...d.plan.draft.tasks.map((t) => t.key)];
    const reasons = d.plan.approval_reasons;
    return `<section class="callout ${invalid ? "critical" : ""}" aria-labelledby="gate-b-h"><h2 id="gate-b-h">${invalid ? "The plan failed validation" : ci ? "Approve the requirement change (Gate B)" : "Plan approval needed (Gate B)"}</h2>${impact}
      <ul class="tight">${reasons.slice(0, 8).map((q) => `<li>${esc(q)}</li>`).join("")}${reasons.length > 8 ? `<li class="muted">…and ${reasons.length - 8} more (Plan tab)</li>` : ""}</ul>
      <div class="decision-zones">
        <div class="zone"><h3>${invalid ? "Approve despite the issues" : "Approve"}</h3>
          ${field("Note", `<input id="approve-reason" placeholder="optional">`, { help: invalid ? "You accept the validation issues knowingly; they are recorded." : "Contracts are issued to the agents as soon as you approve." })}
          <div class="actions"><button type="button" class="primary" data-act="approve">${invalid ? "Approve despite issues" : "Approve plan"}</button></div></div>
        <div class="zone"><h3>Request changes</h3>
          ${field("What should change?", `<textarea id="reject-feedback" class="short" placeholder="e.g. Split T-03; tests must cover the March 31 expiry"></textarea>`, { required: true, help: "The planner replans with your feedback." })}
          <div class="actions"><button type="button" data-act="reject">Reject &amp; replan</button></div></div>
      </div>
      <details class="plain" data-key="tighten" style="margin-top:8px"><summary class="small">Require stricter approval for one requirement or task</summary><div class="actions" style="margin-top:6px">
        <label class="sr-only" for="ov-key">Requirement or task</label><select id="ov-key" style="max-width:160px">${keys.map((k) => `<option>${esc(k)}</option>`).join("")}</select>
        <label class="sr-only" for="ov-mode">Approval mode</label><select id="ov-mode" style="max-width:220px"><option>approve_all</option><option>approve_medium_up</option><option>approve_high_up</option></select>
        <button type="button" data-act="override">Apply</button></div></details></section>`;
  }
  if (r.status === "NEEDS_ATTENTION") {
    const blocked = d.tasks.filter((t) => t.state === "BLOCKED");
    return `<section class="callout critical" aria-labelledby="blocked-h"><h2 id="blocked-h">Blocked tasks need a decision</h2>${blocked.map((t) => `<div class="queue-item"><div><strong>${esc(t.key)}</strong> ${esc(t.contract?.title || "")}<div class="muted small">${esc(lastReason(d, t.key))}</div></div>
      <div class="actions"><button type="button" data-task="${esc(t.key)}" data-task-act="retry">Retry</button><button type="button" data-task="${esc(t.key)}" data-task-act="reassign">Reassign</button><button type="button" class="danger" data-task="${esc(t.key)}" data-task-act="cancel">Cancel task</button></div></div>`).join("")}</section>`;
  }
  const pending = d.tasks.filter((t) => t.state === "VERIFICATION_PENDING" && t.verification?.status === "NOT_VERIFIABLE");
  const reviews = pending.filter(isDesignTask), human = pending.filter((t) => !isDesignTask(t));
  if (reviews.length) return `<section class="callout" aria-labelledby="design-h"><h2 id="design-h">Design review needed</h2>
    <p class="muted small">Nothing is built until you approve a design version. Try the preview, ask for changes, or approve it.</p>
    ${reviews.map((t) => `<div class="queue-item"><div><strong>${esc(t.key)}</strong> ${esc(t.contract?.title || "")}<div class="muted small">${esc((t.verification.warnings || []).length)} note(s) from the preview checks</div></div>
    <a class="button primary" href="#/runs/${esc(r.id)}/design">Review design</a></div>`).join("")}</section>`;
  if (human.length) return `<section class="callout" aria-labelledby="manual-h"><h2 id="manual-h">Manual verification needed</h2>${human.map((t) => `<div class="queue-item"><div><strong>${esc(t.key)}</strong> ${esc(t.contract?.title || "")}</div>
    <button type="button" class="primary" data-task="${esc(t.key)}" data-task-act="accept">Mark verified…</button></div>`).join("")}</section>`;
  const changeForm = ["CONTRACTS_ISSUED", "EXECUTING", "NEEDS_ATTENTION", "COMPLETED", "COMPLETED_WITH_ISSUES"].includes(r.status)
    ? `<details data-key="change-form" style="margin-bottom:14px"><summary><strong>Request a requirement change</strong><span class="muted small">pauses execution, re-analyses, and proposes a delta plan for approval</span></summary>
      <div class="body">${field("What changed?", `<textarea id="change-text" placeholder="e.g. The CSV must also include the department; carry-forward is dropped."></textarea>`)}
      <div class="actions"><button type="button" class="primary" data-act="change">Submit change</button></div></div></details>` : "";
  if (r.status === "COMPLETED") return `<div class="callout good"><strong>Completed.</strong> Every active task was independently verified; superseded work was replaced by an approved change.</div>${changeForm}`;
  if (r.status === "CANCELLED") return `<div class="callout neutral"><strong>Cancelled.</strong> Unfinished tasks were cancelled; verified work and the full history are kept below.</div>`;
  return changeForm;
}
const lastReason = (d, key) => { const f = d.failures.filter((x) => x.task_key === key).pop(); if (!f) return "";
  const why = (f.detail || "").split(";")[0].slice(0, 160); return `${f.action}${why ? " — last error: " + why : ""}`; };

async function taskDialog(act, key, d) {
  const t = d.tasks.find((x) => x.key === key), title = t?.contract?.title || "";
  if (act === "reassign") {
    const agents = (await api("/api/agents")).filter((a) => a.available && a.id !== t?.agent_id &&
      (a.capabilities.includes("*") || !t?.contract || a.task_types.includes(t.contract.type)));
    if (!agents.length) { toast("No other available agent supports this task type.", "error"); return null; }
    return ask({ title: `Reassign ${key}`, lead: title, confirm: "Reassign", fields: [
      { name: "agent_id", label: "New agent", type: "select", required: true,
        options: agents.map((a) => ({ value: a.id, label: `${a.name} (${a.id})${a.test_only ? " · test only" : ""}` })) },
      { name: "reason", label: "Reason", type: "textarea", required: true, placeholder: "Why another agent?" }] });
  }
  const spec = { retry: ["Retry", false, "The task is dispatched again with the feedback from earlier attempts."],
    cancel: ["Cancel task", true, "Tasks that depend on it will not run."],
    accept: ["Mark verified", false, "Record that you checked the result yourself; POA could not verify it automatically."] }[act];
  return ask({ title: `${spec[0]}: ${key}`, lead: `${title}${title ? " — " : ""}${spec[2]}`, confirm: spec[0], danger: spec[1],
    fields: [{ name: "reason", label: "Reason", type: "textarea", required: true }] });
}

async function runClick(e, rid, d) {
  const tabBtn = e.target.closest("[data-tab]");
  if (tabBtn) {
    history.pushState(null, "", `#/runs/${rid}/${tabBtn.dataset.tab}`);
    await runPage(rid, tabBtn.dataset.tab, true);
    $(`#tab-${tabBtn.dataset.tab}`)?.focus();
    return;
  }
  const btn = e.target.closest("button");
  const act = e.target.closest("[data-act]")?.dataset.act, task = e.target.closest("[data-task]");
  const val = (id) => ($("#" + id)?.value || "").trim();
  const need = (id, msg) => { if (val(id)) return true; toast(msg, "error"); $("#" + id)?.focus(); return false; };
  try {
    let done = null;
    if (act === "clarify") { if (!need("answers", "Write the answers first.")) return; await busy(btn, () => post(`/api/runs/${rid}/clarify`, { answers: val("answers") })); done = "Answers recorded — re-analysing."; }
    else if (act === "accept-req") { if (!need("accept-reason", "A reason is required.")) return; await busy(btn, () => post(`/api/runs/${rid}/accept-requirements`, { reason: val("accept-reason") })); done = "Proceeding with documented assumptions."; }
    else if (act === "approve") { await busy(btn, () => post(`/api/runs/${rid}/approve`, { reason: val("approve-reason"), accept_issues: d.run.status === "PLAN_INVALID" })); done = "Plan approved — contracts issued."; }
    else if (act === "reject") { if (!need("reject-feedback", "Say what should change.")) return; await busy(btn, () => post(`/api/runs/${rid}/reject`, { feedback: val("reject-feedback") })); done = "Replanning with your feedback."; }
    else if (act === "resume") { await busy(btn, () => post(`/api/runs/${rid}/resume`)); done = "Resumed."; }
    else if (act === "cancel-run") {
      const v = await ask({ title: "Cancel this run?", lead: "Unfinished tasks are cancelled and their open failures closed. Verified work and the history are kept. This cannot be undone.",
        confirm: "Cancel run", danger: true, fields: [{ name: "reason", label: "Reason", type: "textarea", required: true }] });
      if (!v) return; await post(`/api/runs/${rid}/cancel`, { reason: v.reason }); done = "Run cancelled.";
    }
    else if (act === "change") { if (!need("change-text", "Describe the change first.")) return; await busy(btn, () => post(`/api/runs/${rid}/change`, { text: val("change-text") })); done = "Change recorded — re-analysing."; }
    else if (act === "override") { const key = val("ov-key"); await busy(btn, () => post(`/api/runs/${rid}/policy`, { scope: key.startsWith("R-") ? "requirements" : "tasks", key, mode: val("ov-mode") })); done = `${key}: stricter approval applied.`; }
    else if (task) {
      const a = task.dataset.taskAct, key = task.dataset.task;
      const v = await taskDialog(a, key, d); if (!v) return;
      await post(`/api/runs/${rid}/tasks/${key}/${a}`, { reason: v.reason, agent_id: v.agent_id }); done = `${key}: ${a} recorded.`;
    } else return;
    $$("#app input:not([type=file]), #app textarea").forEach((x) => (x.value = ""));   // the action consumed what was typed
    toast(done);
    setTimeout(() => runPage(rid, undefined, true), 600);
  } catch (err) { toast(err.message, "error"); }
}

const DECISION_VERB = { APPROVED: "approved", REJECTED: "rejected", CHANGES_REQUESTED: "requested changes to", ANSWERED: "answered",
  REASSIGNED: "reassigned", RETRIED: "retried", CANCELLED: "cancelled" };
/** Older records stored task actions as APPROVED/REJECTED; recover the real verb from the recorded reason. */
const decisionVerb = (x) => x.kind === "APPROVED" && /^reassigned /.test(x.reason) ? "reassigned"
  : x.kind === "APPROVED" && /^manual retry/.test(x.reason) ? "retried"
  : x.kind === "APPROVED" && /^human verification/.test(x.reason) ? "marked verified"
  : x.kind === "REJECTED" && /^(run )?cancelled/.test(x.reason) ? "cancelled" : DECISION_VERB[x.kind] || x.kind.toLowerCase();

const TAB = {
  async summary(d) {
    const req = d.requirements?.analysis, r = d.run, active = r.active_tasks ?? activeTasks(r.task_states, r.tasks);
    const history = r.tasks - active;
    const recent = d.decisions.slice(-5).reverse();
    return `<div class="grid kpis four">${kpiTile("Requirements", esc(r.requirements))}
        ${kpiTile("Tasks verified", `${esc(r.verified)}<span class="of"> / ${esc(active)}</span>`, history ? `${history} superseded or cancelled not counted` : "")}
        ${kpiTile("Open failures", esc(r.open_failures), `${r.failures} in total`)}${kpiTile("Model spend", fmtUsd(r.cost_usd), `${r.model_calls} calls`)}</div>
      <div class="grid two"><section class="card"><h2>Business understanding</h2>
        ${req ? `<p><strong>Problem.</strong> ${esc(req.business_problem)}</p>
        <p class="muted clamp" data-key="docsum">${esc(req.document_summary)}</p>${req.document_summary.length > 360 ? `<button type="button" class="linkish" data-clamp="docsum">Show full summary</button>` : ""}
        <h3>Objectives</h3><ul class="tight">${req.objectives.map((o) => `<li>${badge(o.confidence)} ${esc(o.statement)} <span class="muted">→ ${esc(o.expected_outcome)}</span></li>`).join("")}</ul>
        ${req.out_of_scope.length ? `<h3>Out of scope</h3><ul class="tight">${req.out_of_scope.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}` : `<div class="empty">Analysis in progress…</div>`}</section>
      <section class="card"><h2>Sources</h2><div class="table-wrap"><table><thead><tr><th>Doc</th><th>Kind</th><th>Title</th><th class="num">Segments</th></tr></thead><tbody>
        ${d.sources.map((s) => `<tr><td class="mono">${esc(s.id)}</td><td>${esc(s.kind.toLowerCase())}</td><td>${esc(s.title)}${s.warnings.length ? `<div class="small" style="color:var(--serious-ink)">${esc(s.warnings.join("; "))}</div>` : ""}</td><td class="num">${s.segments}</td></tr>`).join("")}</tbody></table></div>
        ${req?.risks.length ? `<h3>Risks</h3><ul class="tight">${req.risks.map((x) => `<li>${badge(x.level === "HIGH" || x.level === "CRITICAL" ? "BLOCKED" : "PLANNED", x.level)} ${esc(x.description)}</li>`).join("")}</ul>` : ""}
        <h3>Recent decisions</h3>${recent.length ? `<ul class="tight">${recent.map((x) => `<li><strong>${esc(decisionVerb(x))}</strong> ${esc(x.subject)} · ${esc(x.actor)} <span class="muted small">${fmtTime(x.created_at)} — ${esc(x.reason)}</span></li>`).join("")}</ul>
          ${d.decisions.length > 5 ? `<a class="small" href="#/runs/${esc(r.id)}/log">All ${d.decisions.length} decisions in the activity log</a>` : ""}` : `<div class="muted small">None yet</div>`}</section></div>`;
  },
  async requirements(d, rid) {
    const req = d.requirements; if (!req) return `<div class="empty">Not analysed yet</div>`;
    const a = req.analysis, cls = Object.fromEntries((d.gap?.analysis.findings || []).map((f) => [f.requirement_key, f.classification]));
    const seg = segCache[rid]?.map || {};
    const quote = (q) => `<blockquote>“${esc(q.quote)}”<div class="small muted mono" style="font-style:normal">${esc(q.segment_id)} · ${esc(seg[q.segment_id]?.anchor || "")}</div></blockquote>`;
    const list = (t, xs) => xs.length ? `<h3>${t}</h3><ul class="tight">${xs.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "";
    const issues = req.issues.length ? `<details data-key="req-issues"><summary><strong>Validation adjustments (${req.issues.length})</strong><span class="muted small">deterministic checks applied to the model's output</span></summary><div class="body table-wrap"><table><thead><tr><th>Severity</th><th>Code</th><th>Subject</th><th>Message</th><th>Action</th></tr></thead><tbody>
      ${req.issues.map((i) => `<tr><td>${badge(i.severity === "ERROR" ? "FAILED" : i.severity === "WARNING" ? "BLOCKED" : "PLANNED", i.severity.toLowerCase())}</td><td class="mono small">${esc(i.code)}</td><td>${esc(i.subject)}</td><td>${esc(i.message)}</td><td class="small">${esc(i.action_taken || "—")}</td></tr>`).join("")}</tbody></table></div></details>` : "";
    return `<div class="muted small" style="margin-bottom:10px">Version ${req.version}${req.based_on_version ? ` (revises v${req.based_on_version})` : ""} · every requirement is traced to a verbatim source quote</div>${issues}
      ${a.requirements.map((r) => `<details data-key="req:${esc(r.key)}"><summary><span class="mono">${esc(r.key)}</span><strong>${esc(r.title)}</strong>${badge(r.confidence)}<span class="tag">${esc(r.type.toLowerCase().replace("_", " "))}</span><span class="tag">${esc(r.priority)}</span>${cls[r.key] ? `<span class="tag">${esc(cls[r.key])}</span>` : ""}</summary><div class="body">
        <p>${esc(r.description)}</p><dl class="kv"><dt>Business objective</dt><dd>${esc(r.business_objective)}</dd><dt>Expected behaviour</dt><dd>${esc(r.expected_behavior)}</dd><dt>Roles</dt><dd>${esc(r.user_roles.join(", "))}</dd><dt>Risk / ambiguity</dt><dd>${esc(r.risk)} / ${esc(r.ambiguity)}</dd></dl>
        <h3>Acceptance criteria</h3><ul class="tight">${r.acceptance_criteria.map((c) => `<li><span class="mono">${esc(c.id)}</span> ${esc(c.statement)} ${badge(c.confidence)}</li>`).join("")}</ul>
        ${list("Business rules", r.business_rules)}${list("Edge cases", r.edge_cases)}${list("Error scenarios", r.error_scenarios)}${list("Assumptions", r.assumptions)}
        <h3>Sources</h3>${r.source_quotes.map(quote).join("") || `<div class="muted small">No verbatim source (inferred)</div>`}</div></details>`).join("")}
      <div class="grid two section-gap">
        <section class="card"><h2>Ambiguities &amp; contradictions</h2>${[...a.contradictions.map((x) => `<p>${badge("CONTRADICTED")} <strong>${esc(x.id)}</strong> ${esc(x.description)}<br><em>${esc(x.resolution_question)}</em></p>`),
          ...a.ambiguities.map((x) => `<p><span class="tag">${esc(x.impact)}</span> <strong>${esc(x.id)}</strong> ${esc(x.description)}<br><em>${esc(x.question)}</em></p>`),
          ...a.missing_information.map((x) => `<p><span class="tag">missing · ${esc(x.impact)}</span> <strong>${esc(x.id)}</strong> ${esc(x.description)}<br><em>${esc(x.question)}</em></p>`)].join("") || `<div class="muted">None open</div>`}</section>
        <section class="card"><h2>Assumptions</h2>${a.assumptions.map((x) => `<p><strong>${esc(x.id)}</strong> ${esc(x.statement)}<br><span class="muted small">basis: ${esc(x.basis)} · risk if wrong: ${esc(x.risk_if_wrong)}</span></p>`).join("") || `<div class="muted">None</div>`}</section></div>`;
  },
  async gap(d) {
    const g = d.gap; if (!g) return `<div class="empty">Gap analysis not done yet</div>`;
    const p = g.profile, ev = Object.fromEntries(g.evidence.map((e) => [e.id, e]));
    const counts = {}; g.analysis.findings.forEach((f) => (counts[f.classification] = (counts[f.classification] || 0) + 1));
    return `<div class="grid kpis">${Object.entries(counts).map(([k, v]) => kpiTile(k, v)).join("")}
      ${kpiTile("Project", `<span style="font-size:16px">${esc(p.mode)}</span>`, `${fmtNum(p.file_count)} files · ${fmtNum(p.symbol_count)} symbols · ${fmtNum(p.route_count)} routes · ${fmtNum(p.sql_object_count)} SQL objects`)}</div>
      <section class="card" style="margin-bottom:14px"><p>${esc(g.analysis.summary)}</p>${p.tech_stack.length ? `<div>${p.tech_stack.map((t) => `<span class="tag" title="${esc(t.evidence)}">${esc(t.name)}</span>`).join("")}</div>` : ""}</section>
      ${g.analysis.findings.map((f) => `<details data-key="gap:${esc(f.requirement_key)}"><summary><span class="mono">${esc(f.requirement_key)}</span><span class="tag">${esc(f.classification)}</span>${badge(f.confidence)}<span>${esc(f.rationale.slice(0, 140))}${f.rationale.length > 140 ? "…" : ""}</span></summary><div class="body">
        <p>${esc(f.rationale)}</p>${f.required_changes.length ? `<h3>Required changes</h3><ul class="tight">${f.required_changes.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
        ${f.evidence_ids.length ? `<h3>Code evidence</h3>${f.evidence_ids.map((id) => ev[id] ? `<div class="small"><span class="mono">${esc(id)} ${esc(ev[id].path)}:${ev[id].line}</span> — ${esc(ev[id].name)}<pre>${esc(ev[id].excerpt)}</pre></div>` : "").join("")}` : ""}
        ${f.impacts.length ? `<h3>Impact</h3><div class="table-wrap"><table><thead><tr><th>Area</th><th>Component</th><th>Severity</th><th>Regression risk</th><th>Validation</th></tr></thead><tbody>${f.impacts.map((i) => `<tr><td>${esc(i.area)}</td><td>${esc(i.component)}<div class="muted small">${esc(i.reason)}</div></td><td>${esc(i.severity)}</td><td>${esc(i.regression_risk)}</td><td class="small">${esc(i.validation_approach)}</td></tr>`).join("")}</tbody></table></div>` : ""}
        ${f.open_questions.length ? `<h3>Open questions</h3><ul class="tight">${f.open_questions.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}</div></details>`).join("")}
      ${g.analysis.cross_cutting_impacts.length ? `<section class="card section-gap"><h2>Cross-cutting impact</h2>${g.analysis.cross_cutting_impacts.map((i) => `<p><span class="tag">${esc(i.area)}</span> <strong>${esc(i.component)}</strong> — ${esc(i.reason)} <span class="muted small">(severity ${esc(i.severity)})</span></p>`).join("")}</section>` : ""}`;
  },
  async plan(d) {
    const p = d.plan; if (!p) return `<div class="empty">No plan yet</div>`;
    const state = Object.fromEntries(d.tasks.map((t) => [t.key, t.state])), assign = Object.fromEntries(p.assignments.map((a) => [a.task_key, a]));
    const owner = Object.fromEntries(d.tasks.map((t) => [t.key, t.agent_id]));
    return `<section class="card" style="margin-bottom:14px"><h2>Solution</h2><p>${esc(p.draft.solution.summary)}</p><p class="muted">${esc(p.draft.solution.approach_rationale)}</p>
        ${p.draft.solution.reuse.length ? `<h3>Reuse</h3><ul class="tight">${p.draft.solution.reuse.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
        ${p.draft.solution.alternatives.map((a) => `<p class="small"><strong>Alternative — ${esc(a.name)}:</strong> ${esc(a.description)} <span class="muted">Not chosen: ${esc(a.why_not_chosen)}</span></p>`).join("")}</section>
      <section class="card" style="margin-bottom:14px"><div class="chart-head"><h2>Task graph</h2><span class="muted small">columns run in parallel · ${p.waves.length} waves</span></div>${dag(p, state, assign)}</section>
      <section class="card"><div class="table-wrap"><table><thead><tr><th>Task</th><th>Type</th><th>Requirements</th><th>Depends on</th><th>Agent</th><th>Risk</th><th>State</th></tr></thead><tbody>
      ${p.draft.tasks.map((t) => { const agentId = owner[t.key] || assign[t.key].agent_id;
        return `<tr><td><span class="mono">${esc(t.key)}</span> ${esc(t.title)}</td><td class="small">${esc(t.type.toLowerCase().replaceAll("_", " "))}</td><td class="small">${esc(t.requirement_keys.join(", "))}</td><td class="small">${esc(t.depends_on.join(", ") || "—")}</td>
        <td class="small">${agentId ? `<span class="mono">${esc(agentId)}</span>` : `<span style="color:var(--critical-ink)">none — missing ${esc(assign[t.key].missing_capabilities.join(", "))}</span>`}</td><td>${esc(p.task_risk[t.key])}</td><td>${state[t.key] ? badge(state[t.key]) : `<span class="muted small">not issued</span>`}</td></tr>`; }).join("")}</tbody></table></div>
      ${p.issues.length ? `<h3>Validation</h3><ul class="tight">${p.issues.map((i) => `<li>${esc(i.severity)} <span class="mono small">${esc(i.code)}</span> ${esc(i.message)}</li>`).join("")}</ul>` : ""}</section>`;
  },
  async tasks(d) {
    if (!d.tasks.length) return `<div class="empty">No task contracts issued yet (the plan must be approved first)</div>`;
    const current = d.tasks.filter((t) => !INACTIVE_TASK.has(t.state)), history = d.tasks.filter((t) => INACTIVE_TASK.has(t.state));
    const card = (t, inHistory) => {
      const c = t.contract || {}, res = t.result, v = t.verification;
      const open = !inHistory && ["FAILED", "BLOCKED", "VERIFICATION_PENDING"].includes(t.state);
      return `<details data-key="task:${esc(t.key)}" ${open ? "open" : ""}><summary><span class="mono">${esc(t.key)}</span><strong>${esc(c.title || "")}</strong>${badge(t.state)}
        ${v && !inHistory && !(t.state === "VERIFIED" && v.status === "VERIFIED") ? badge(v.status) : ""}<span class="muted small">agent ${esc(t.agent_id || "none")} · attempt ${t.attempts} · contract v${t.contract_version}</span></summary><div class="body">
        <div class="actions" style="margin-bottom:8px">${t.state === "BLOCKED" ? `<button type="button" data-task="${esc(t.key)}" data-task-act="retry">Retry</button>` : ""}
          ${["PLANNED", "APPROVED", "READY", "BLOCKED", "DISPATCHED"].includes(t.state) ? `<button type="button" data-task="${esc(t.key)}" data-task-act="reassign">Reassign</button>` : ""}
          ${!["VERIFIED", "CANCELLED", "SUPERSEDED", "REJECTED"].includes(t.state) ? `<button type="button" class="danger" data-task="${esc(t.key)}" data-task-act="cancel">Cancel task</button>` : ""}
          ${t.state === "VERIFICATION_PENDING" && v?.status === "NOT_VERIFIABLE" ? (isDesignTask(t) ? `<a class="button primary" href="#/runs/${esc(d.run.id)}/design">Review design</a>`
            : `<button type="button" class="primary" data-task="${esc(t.key)}" data-task-act="accept">Mark verified…</button>`) : ""}</div>
        ${inHistory && v ? `<p class="small muted">Last verification before it was ${esc(t.state.toLowerCase())}: ${badge(v.status)}</p>` : ""}
        <dl class="kv"><dt>Objective</dt><dd>${esc(c.objective)}</dd><dt>Requirements</dt><dd>${esc((c.parent_requirement_keys || []).join(", "))}</dd>
          <dt>Risk / approval</dt><dd>${esc(c.risk)} / ${esc(c.approval_status)}</dd>
          ${c.design_handoff ? `<dt>Approved design</dt><dd><a href="#/runs/${esc(d.run.id)}/design">${esc(c.design_handoff.design_task)} v${esc(c.design_handoff.version)}</a> <span class="muted small">approved by ${esc(c.design_handoff.approved_by)} · source of truth</span></dd>` : ""}<dt>Workspace</dt><dd class="mono small">${esc(c.workspace || "not dispatched")}</dd></dl>
        <h3>Acceptance criteria</h3><ul class="tight">${(c.acceptance_criteria || []).map((a) => { const out = v?.criteria.find((x) => x.criterion_id === a.id);
          return `<li><span class="mono">${esc(a.id)}</span> ${esc(a.statement)} <span class="tag">${esc(a.verification_method)}</span> ${out ? badge(out.outcome) + `<div class="muted small">${esc(out.evidence)}</div>` : ""}</li>`; }).join("")}</ul>
        ${res ? `<h3>Agent report (claim)</h3><p>${badge(res.status)} ${esc(res.summary)}</p>${res.code_changes.length ? `<ul class="tight">${res.code_changes.map((x) => `<li class="mono small">${esc(x.change_type)} ${esc(x.path)} — ${esc(x.summary)}</li>`).join("")}</ul>` : ""}
          ${[...res.issues, ...res.errors, ...res.blockers].length ? `<ul class="tight">${[...res.issues, ...res.errors, ...res.blockers].map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}` : ""}
        ${v ? `<h3>Independent verification</h3>${v.checks.map((ch) => `<div class="check"><span class="ic" style="color:${ch.passed ? "var(--good-ink)" : "var(--critical-ink)"}" aria-label="${ch.passed ? "passed" : "failed"}">${ch.passed ? "✓" : "✕"}</span><span><strong>L${ch.level} ${esc(ch.name)}</strong> <span class="muted">${esc(ch.detail)}</span></span></div>`).join("")}
          ${v.missing_evidence.length ? `<p class="small"><strong>Missing evidence:</strong> ${esc(v.missing_evidence.join("; "))}</p>` : ""}${v.warnings.length ? `<ul class="tight small">${v.warnings.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}` : ""}
        ${(c.previous_attempts || []).length ? `<h3>Feedback carried into this attempt</h3><pre>${esc(c.previous_attempts.join("\n\n"))}</pre>` : ""}</div></details>`;
    };
    return `${current.length ? current.map((t) => card(t, false)).join("") : `<div class="empty">No active tasks: all work was superseded or cancelled.</div>`}
      ${history.length ? `<details data-key="task-history" class="section-gap"><summary><strong>History</strong><span class="muted small">${history.length} superseded or cancelled task(s), kept for traceability</span></summary>
        <div class="body">${history.map((t) => card(t, true)).join("")}</div></details>` : ""}`;
  },
  async failures(d) { return failuresTable(d.failures.map((f) => ({ ...f, open: d.run.status !== "CANCELLED" && !["RESOLVED", "CLOSED"].includes(f.status) })), false); },
  async log(d, rid) {
    const ev = await api(`/api/runs/${rid}/events`);
    if (!ev.length) return `<div class="empty">No activity yet</div>`;
    return `<section class="card"><div class="table-wrap"><table><thead><tr><th>Time</th><th>Subject</th><th>Transition</th><th>Actor</th><th>Reason</th></tr></thead><tbody>
      ${ev.slice().reverse().map((e) => `<tr><td class="small">${fmtTime(e.ts)}</td><td class="mono small">${esc(e.subject)}</td><td>${e.to_state ? `${e.from_state ? esc(e.from_state) + " → " : ""}${badge(e.to_state)}` : ""}</td><td class="small">${esc(e.actor)}</td><td class="small">${esc(e.reason)}</td></tr>`).join("")}</tbody></table></div></section>`;
  },
  async cost(d) {
    const u = d.usage, byPurpose = {};
    u.forEach((x) => { const k = x.purpose.replace(/ \(attempt \d+\)| RUN-\S+/g, "").replace(/:T-\d+@v\d+/, ""); byPurpose[k] = (byPurpose[k] || 0) + x.cost_usd; });
    const items = Object.entries(byPurpose).map(([k, v]) => ({ label: k, value: v })).sort((a, b) => b.value - a.value);
    return `<div class="stack">${chartCard("c-run-cost", "Spend by activity", `total ${fmtUsd(d.run.cost_usd)}`, hbars(items, fmtUsd), items, [{ label: "Activity", get: (r) => r.label }, { label: "Spend", get: (r) => fmtUsd(r.value), num: true }])}
      <section class="card"><h2>Calls (${u.length})</h2>${u.length ? `<div class="table-wrap"><table><thead><tr><th>Time</th><th>Purpose</th><th>Model</th><th>Status</th><th class="num">Tokens in/out</th><th class="num">Cost</th><th class="num">Latency</th></tr></thead><tbody>
      ${u.slice().reverse().map((x) => `<tr><td class="small">${fmtTime(x.ts)}</td><td class="small">${esc(x.purpose)}</td><td class="small mono">${esc(x.model)}</td><td>${badge(x.status)}</td><td class="num small">${fmtNum(x.input_tokens)} / ${fmtNum(x.output_tokens)}</td><td class="num">${fmtUsd(x.cost_usd)}</td><td class="num small">${x.latency_ms ? (x.latency_ms / 1000).toFixed(1) + "s" : "—"}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">No model calls yet</div>`}</section></div>`;
  },
  async report(d, rid) { const md = await api(`/api/runs/${rid}/report`); return `<section class="card"><div class="actions" style="margin-bottom:8px"><a class="button" href="/api/runs/${esc(rid)}/report" download="${esc(rid)}-report.md">Download markdown</a></div><pre>${esc(md)}</pre></section>`; },
};
document.addEventListener("click", (e) => {                       // "show more" for clamped text
  const b = e.target.closest("[data-clamp]"); if (!b) return;
  const el = document.querySelector(`.clamp[data-key="${CSS.escape(b.dataset.clamp)}"]`); if (!el) return;
  const open = el.classList.toggle("open"); b.textContent = open ? "Show less" : "Show full summary";
});

function dag(p, state, assign) {
  const colW = 210, nodeW = 180, nodeH = 52, gapY = 14, pad = 10;
  const pos = {}; let maxRows = 0;
  p.waves.forEach((wave, ci) => { wave.forEach((k, ri) => (pos[k] = { x: pad + ci * colW, y: pad + ri * (nodeH + gapY) })); maxRows = Math.max(maxRows, wave.length); });
  const w = pad * 2 + p.waves.length * colW - (colW - nodeW), h = pad * 2 + maxRows * (nodeH + gapY);
  const byKey = Object.fromEntries(p.draft.tasks.map((t) => [t.key, t]));
  const edges = p.draft.tasks.flatMap((t) => t.depends_on.filter((dep) => pos[dep] && pos[t.key]).map((dep) => {
    const a = pos[dep], b = pos[t.key], x1 = a.x + nodeW, y1 = a.y + nodeH / 2, x2 = b.x, y2 = b.y + nodeH / 2, mx = (x1 + x2) / 2;
    return `<path class="edge" d="M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2 - 3},${y2}"></path>`; })).join("");
  const nodes = Object.entries(pos).map(([k, { x, y }]) => { const t = byKey[k], s = state[k] || "PLANNED", [, icon, label] = STATUS[s] || ["", "•", s];
    return `<g class="node" data-tip="${tipAttr(`${k} ${t.title}`, `${label} · ${assign[k]?.agent_id || "no agent"}`, `risk ${p.task_risk[k]}`)}"><rect x="${x}" y="${y}" width="${nodeW}" height="${nodeH}" rx="8"></rect>
      <rect x="${x}" y="${y}" width="4" height="${nodeH}" rx="2" fill="${statusColor(s)}"></rect>
      <text x="${x + 12}" y="${y + 20}">${esc(k)} ${esc(t.title.length > 22 ? t.title.slice(0, 21) + "…" : t.title)}</text>
      <text class="sub" x="${x + 12}" y="${y + 38}">${esc(icon)} ${esc(label)}</text></g>`; }).join("");
  return `<div class="dag"><svg viewBox="0 0 ${w} ${h}" width="${w}" style="max-width:none" role="img" aria-label="Task dependency graph, ${p.draft.tasks.length} tasks in ${p.waves.length} waves; the table below lists them">${edges}${nodes}</svg></div>`;
}

function failuresTable(rows, showRun) {
  if (!rows.length) return `<div class="empty">No failures recorded</div>`;
  return `<section class="card"><div class="table-wrap"><table><thead><tr><th>When</th>${showRun ? "<th>Run</th>" : ""}<th>Task</th><th>Category</th><th>Root cause</th><th>Recovery action</th><th>Status</th></tr></thead><tbody>
    ${rows.map((f) => `<tr ${showRun ? `data-href="#/runs/${esc(f.run_id)}/failures"` : ""}><td class="small">${fmtTime(f.created_at)}</td>${showRun ? `<td class="small">${esc(f.run_title)}<div class="mono muted">${esc(f.run_id)}</div></td>` : ""}
      <td class="mono">${esc(f.task_key)} <span class="muted small">a${f.attempt}</span></td><td><span class="tag">${esc(f.category.toLowerCase())}</span></td>
      <td class="small">${esc(f.root_cause)}<details class="plain" data-key="fail:${esc(f.run_id)}:${esc(f.id)}"><summary class="small muted">details</summary><pre>${esc(f.detail)}</pre></details></td>
      <td class="small">${esc(f.action)}</td><td>${f.open === false && !["RESOLVED", "CLOSED"].includes(f.status) ? badge("CLOSED", "Closed (run cancelled)") : badge(f.status)}</td></tr>`).join("")}</tbody></table></div></section>`;
}

// ---------------------------------------------------------------- other pages
async function agentsPage(quiet) {
  const agents = await api("/api/agents");
  if (!quiet) autoRefresh(agentsPage, 8000);
  if (unchanged("agents", agents, quiet)) return;
  const items = agents.filter((a) => a.results).map((a) => ({ label: a.id, value: a.verification_pass_rate || 0, tipExtra: `${a.verified} verified of ${a.results} results` }));
  paint(`<div class="page-head"><div><h1>Agents</h1><div class="muted">Registered executors, how they perform, and what they cost. Other teams register agents with a manifest in <span class="mono">agents/</span>.</div></div></div>
    ${items.length ? chartCard("c-agents", "Verification pass rate by agent", "verified tasks ÷ results returned", hbars(items, fmtPct), items, [{ label: "Agent", get: (r) => r.label }, { label: "Pass rate", get: (r) => fmtPct(r.value), num: true }]) : ""}
    ${agents.filter((a) => a.design).map((a) => { const m = a.design;
      return `<section class="card section-gap" aria-labelledby="dm-${esc(a.id)}"><h2 id="dm-${esc(a.id)}">${esc(a.name)} — design quality</h2>
      <p class="muted small">Approval of a design is a human decision, so this agent is measured by how quickly people approve what it proposes.</p>
      <div class="grid kpis four" style="margin:0">${kpiTile("Designs", fmtNum(m.designs), `${fmtNum(m.versions)} versions in total`)}
        ${kpiTile("Approved", `${fmtNum(m.approved)}<span class="of"> / ${fmtNum(m.designs)}</span>`, "approved by a person")}
        ${kpiTile("Approved on first version", fmtPct(m.first_version_approval_rate), "no change request needed")}
        ${kpiTile("Versions to approval", m.avg_versions_to_approval == null ? "—" : esc(m.avg_versions_to_approval), "average reviewed versions")}
        ${kpiTile("Failed preview checks", fmtNum(m.checks_failed), `${fmtNum(m.auto_fixes)} automatic fixes`)}
        ${kpiTile("Design spend", fmtUsd(m.cost_usd), `${fmtUsd(m.cost_per_approved_design)} per approved design`)}</div></section>`; }).join("")}
    <section class="card section-gap"><div class="table-wrap"><table><thead><tr><th>Agent</th><th>Adapter</th><th>Capabilities</th><th class="num">Results</th><th class="num">Verified</th><th class="num">Failed verif.</th><th class="num">Agent failures</th><th class="num">Blocked</th><th class="num">Avg duration</th><th class="num">Model cost</th></tr></thead><tbody>
    ${agents.map((a) => `<tr><td style="min-width:220px"><strong>${esc(a.name)}</strong> ${a.test_only ? `<span class="badge warning" data-icon="⚑">test only</span>` : ""} ${a.available ? "" : `<span class="badge" data-icon="–">disabled</span>`}<div class="muted small mono">${esc(a.id)} v${esc(a.version)}</div><div class="muted small">${esc(a.description)}</div></td>
      <td>${esc(a.adapter)}</td><td>${a.capabilities.map((c) => `<span class="tag">${esc(c)}</span>`).join("")}</td><td class="num">${a.results}</td><td class="num">${a.verified}</td><td class="num">${a.failed_verification}</td><td class="num">${a.agent_failed}</td><td class="num">${a.blocked}</td>
      <td class="num">${a.avg_duration_s == null ? "—" : a.avg_duration_s + "s"}</td><td class="num">${fmtUsd(a.cost_usd)}</td></tr>`).join("")}</tbody></table></div></section>`, quiet);
}

async function failuresPage(quiet) {
  const rows = await api("/api/failures");
  if (!quiet) autoRefresh(failuresPage, 8000);
  if (unchanged("failures", rows, quiet)) return;
  const cats = {}; rows.forEach((f) => (cats[f.category] = (cats[f.category] || 0) + 1));
  const open = rows.filter((f) => f.open ?? !["RESOLVED", "CLOSED"].includes(f.status)).length;
  const resolved = rows.filter((f) => f.status === "RESOLVED").length;
  paint(`<div class="page-head"><div><h1>Failures</h1><div class="muted">Every failure is classified, then retried with feedback or escalated — none are hidden</div></div></div>
    <div class="grid kpis">${kpiTile("Total", rows.length)}${kpiTile("Open / escalated", open)}${kpiTile("Resolved by retry", resolved)}
    ${Object.entries(cats).map(([k, v]) => kpiTile(k.toLowerCase(), v)).join("")}</div>${failuresTable(rows, true)}`, quiet);
}

async function knowledgePage() {
  const rows = await api("/api/knowledge");
  const auth = new Set(["USER_CONFIRMED", "CODE_VERIFIED", "TEST_VERIFIED", "EXECUTION_VERIFIED"]);
  paint(`<div class="page-head"><div><h1>Project knowledge</h1><div class="muted">What POA has learned. Only verified or user-confirmed knowledge is reused as fact; inferences are kept as hypotheses.</div></div></div>
    <section class="card">${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Kind</th><th>Knowledge</th><th>Provenance</th><th>Status</th><th>Project</th><th>Source</th><th>When</th></tr></thead><tbody>
    ${rows.map((k) => `<tr><td><span class="tag">${esc(k.kind)}</span></td><td style="min-width:240px"><strong>${esc(k.key)}</strong><div class="small muted">${esc(k.statement)}</div></td>
      <td>${badge(auth.has(k.provenance) ? "VERIFIED" : "SPECULATIVE", k.provenance.toLowerCase().replace("_", " "))}</td><td>${badge(k.status)}</td><td class="small">${esc(k.project_id)}</td><td class="mono small">${esc(k.source)}</td><td class="small">${fmtTime(k.created_at)}</td></tr>`).join("")}</tbody></table></div>`
      : `<div class="empty">Nothing learned yet. Knowledge appears after clarifications are answered and work is verified.</div>`}</section>`);
}

async function usagePage() {
  const rows = await api("/api/llm-calls"), byModel = {};
  rows.forEach((r) => { const m = byModel[r.model || "—"] ||= { calls: 0, cost: 0, tin: 0, tout: 0 }; m.calls++; m.cost += r.cost_usd; m.tin += r.input_tokens; m.tout += r.output_tokens; });
  const items = Object.entries(byModel).map(([k, v]) => ({ label: k, value: v.cost, tipExtra: `${v.calls} calls` })).sort((a, b) => b.value - a.value);
  paint(`<div class="page-head"><div><h1>Model usage</h1><div class="muted">Every model call with its purpose, tokens, cost and latency</div></div></div>
    ${chartCard("c-models", "Spend by model", `${rows.length} calls`, hbars(items, fmtUsd), items, [{ label: "Model", get: (r) => r.label }, { label: "Spend", get: (r) => fmtUsd(r.value), num: true }])}
    <section class="card section-gap">${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Time</th><th>Run</th><th>Purpose</th><th>Backend</th><th>Model</th><th>Status</th><th class="num">Tokens in/out</th><th class="num">Cost</th><th class="num">Latency</th></tr></thead><tbody>
    ${rows.map((x) => `<tr data-href="#/runs/${esc(x.run_id)}/cost"><td class="small">${fmtTime(x.ts)}</td><td class="small">${esc(x.run_title)}</td><td class="small">${esc(x.purpose)}</td><td class="small">${esc(x.backend)}</td><td class="small mono">${esc(x.model)}</td><td>${badge(x.status)}</td>
      <td class="num small">${fmtNum(x.input_tokens)} / ${fmtNum(x.output_tokens)}</td><td class="num">${fmtUsd(x.cost_usd)}</td><td class="num small">${x.latency_ms ? (x.latency_ms / 1000).toFixed(1) + "s" : "—"}</td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">No model calls yet</div>`}</section>`);
}

async function newRunPage() {
  paint(`<div class="page-head"><div><h1>New run</h1><div class="muted">Give POA requirements; it analyses them, checks the project, plans the work and asks you where a decision is needed</div></div></div>
    <div class="grid two"><form class="card" id="new-run" novalidate>
      ${field("Title", `<input name="title" required placeholder="e.g. Leave management enhancements">`, { required: true })}
      ${field("Requirement text", `<textarea name="text" placeholder="Paste requirements here…"></textarea>`, { help: "Chat, notes or a pasted BRD. Text, documents, or both." })}
      ${field("Documents", `<input type="file" name="files" multiple>`, { help: "BRD, PDF, DOCX, transcript (.vtt/.txt), e-mail (.eml), ticket (.json)" })}
      ${field("Existing project folder", `<input name="project_path" placeholder="C:\\path\\to\\repo">`, { help: "Leave empty for a new project." })}
      <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr))">${field("Approval mode", `<select name="approval_mode"><option value="">Policy default</option><option>approve_all</option><option>approve_medium_up</option><option>approve_high_up</option><option>autonomous</option></select>`)}
      ${field("Test command", `<input name="test_command" placeholder="auto-detected">`, { help: "Optional." })}</div>
      <div class="actions"><button class="primary" type="submit">Start analysis</button></div></form>
      <section class="card"><h2>Connect Mochi, Granola and other sources</h2><p class="muted">Any client can send requirements to POA's intake endpoint. Mochi (desktop companion) or a Granola meeting can post what the user asked for; POA starts a run and the decisions appear here.</p>
      <pre>POST /api/intake
Content-Type: application/json
{
  "source": "mochi",            // mochi | granola | email | ticket | chat
  "title": "Export leave report",
  "text": "HR needs a monthly CSV of approved leaves…",
  "project_path": "C:\\\\repos\\\\hr-portal",
  "requester": "priya@company"
}</pre><p class="small muted">Set <span class="mono">POA_INTAKE_TOKEN</span> to require <span class="mono">Authorization: Bearer &lt;token&gt;</span>.</p></section></div>`);
  $("#new-run").onsubmit = async (e) => {
    e.preventDefault(); const fd = new FormData(e.target);
    if (!fd.get("title").trim()) { toast("Give the run a title.", "error"); return e.target.title.focus(); }
    if (!fd.get("text").trim() && ![...fd.getAll("files")].some((f) => f.name)) return toast("Add requirement text or at least one document.", "error");
    const btn = $("button[type=submit]", e.target);
    try { const r = await busy(btn, () => post("/api/runs", fd)); location.hash = `#/runs/${r.run_id}`; }
    catch (err) { toast(err.message, "error"); }
  };
}

function showLogin() {
  clearInterval(refreshTimer); refreshTimer = null;
  paint(`<div class="card" style="max-width:420px;margin:60px auto"><h1>Sign in</h1>
    <p class="muted">This POA dashboard requires an access token.</p><form id="login">${field("Access token", `<input type="password" name="token" autocomplete="current-password" required>`)}
    <button class="primary" type="submit">Sign in</button></form></div>`);
  $("#login").onsubmit = async (e) => { e.preventDefault();
    try { await post("/api/login", { token: new FormData(e.target).get("token") }); await identity(); render(); }
    catch (err) { toast("Invalid token", "error"); } };
}
async function identity() {
  const me = await fetch("/api/me").then((r) => r.json()).catch(() => ({ auth: false }));
  const box = $(".actor");
  if (me.auth && me.user) { box.innerHTML = `<span class="actor-label">Signed in as</span> <strong>${esc(me.user)}</strong><button class="ghost small" id="logout" type="button">Sign out</button>`;
    $("#logout").onclick = async () => { await post("/api/logout"); showLogin(); }; }
  return me;
}

// ---------------------------------------------------------------- boot
function applyTheme(next) {
  if (next) document.documentElement.dataset.theme = next;
  const cur = document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const b = $("#theme"); b.textContent = cur === "dark" ? "☾ Dark" : "☀ Light"; b.setAttribute("aria-pressed", String(cur === "dark"));
  b.setAttribute("aria-label", `Colour theme: ${cur}. Switch to ${cur === "dark" ? "light" : "dark"}`);
  return cur;
}
(function boot() {
  const a = $("#actor"); a.value = store.get("poa-actor", ""); a.placeholder = "your name"; a.onchange = () => store.set("poa-actor", a.value.trim());
  applyTheme(store.get("poa-theme", "") || undefined);
  $("#theme").onclick = () => { const next = applyTheme() === "dark" ? "light" : "dark"; applyTheme(next); store.set("poa-theme", next); };
  identity().then((me) => (me.auth && !me.user ? showLogin() : render()));
})();
