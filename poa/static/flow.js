/* Team pipeline UI (poa.flow): Questions, Incidents and Team pipeline pages; the team stepper and pipeline panel on a
   request; the overview strip; the "team pipeline" option on New run. Extends the globals of app.js and intake.js. */
"use strict";

(function () {
  const AGENT = { memory: "Memory agent", tdrf: "TDRF agent", architecture: "Architecture agent", jira: "Jira agent",
    git: "Git agent", coding: "Coding agent", testing: "Testing agent", handoff: "Handoff agent", poa: "POA" };
  const KIND = { scope: "What to build", project: "Which project", existing: "Already exists", agent_question: "An agent asks",
    arch_approval: "Approve the architecture", jira_confirm: "Confirm a Jira ticket" };
  const INCIDENT = { TIMEOUT: "No answer in time", DELIVERY_FAILED: "Could not reach an agent", NOT_CONNECTED: "Agent not connected yet",
    AGENT_REJECTED: "Agent refused a message", AGENT_ERROR: "Agent reported an error", STALLED: "Nothing happening",
    LOOP: "Too many rework loops", HUMAN_WAIT: "Waiting on a person", ASSIGNMENT: "Nobody to assign it to",
    DEADLOCK: "Agents waiting on each other", OUT_OF_ORDER: "Message out of order", SKIPPED: "Stage not reported",
    ARCH_CHANGES: "Changes asked for the architecture",
    WRONG_SENDER: "Unexpected sender" };
  Object.assign(STATUS, {
    AWAITING_REQUESTER: ["warning", "◷", "Waiting for the requester"], AWAITING_MEMORY: ["info", "◷", "Memory agent checking"],
    SCOPE_CONFIRMED: ["info", "▸", "Finding the project"], PROJECT_CONFIRMED: ["info", "▸", "Asking the memory agent"],
    MEMORY_CHECKED: ["info", "▸", "Analysing impact"], HANDED_OFF: ["info", "▸", "With the team agents"],
    open: ["serious", "!", "Open"], resolved: ["good", "✓", "Resolved"], acked: ["good", "✓", "Delivered"],
    sent: ["info", "▸", "Sent"], received: ["info", "↓", "Received"], failed: ["critical", "✕", "Failed"],
    "sev-error": ["critical", "!", "Needs a person"], "sev-warning": ["warning", "!", "Warning"], "sev-info": ["", "i", "Note"],
  });
  ATTENTION.add("AWAITING_REQUESTER");
  const web = (u) => (typeof u === "string" && /^https?:\/\//i.test(u) ? u : "");
  const ago = (sec) => { const s = Math.max(0, Date.now() / 1000 - sec); return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)} min ago`
    : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`; };
  const setRoute = (re, fn, navKey) => { const i = routes.findIndex(([r]) => String(r) === String(re));
    if (i >= 0) routes[i] = [re, fn, navKey]; else routes.unshift([re, fn, navKey]); };

  // ------------------------------------------------------------------ navigation with live counts
  const nav = $("nav");
  function addNav(key, label, before) {
    if (!nav || nav.querySelector(`[data-nav="${key}"]`)) return;
    const a = document.createElement("a"); a.href = `#/${key}`; a.dataset.nav = key;
    a.innerHTML = `${esc(label)} <span class="nav-count" hidden></span>`;
    nav.insertBefore(a, before ? nav.querySelector(`[data-nav="${before}"]`) : null);
  }
  addNav("pipeline", "Team pipeline", "agents");
  addNav("questions", "Questions", "agents");
  addNav("incidents", "Incidents", "agents");
  let SUMMARY = null;
  async function refreshCounts() {
    try { SUMMARY = await api("/api/flow/summary"); } catch { return; }
    const set = (k, n, crit) => { const c = nav?.querySelector(`[data-nav="${k}"] .nav-count`); if (!c) return;
      c.hidden = !n; c.textContent = n; c.classList.toggle("crit", !!crit); };
    set("questions", SUMMARY.open_questions); set("incidents", SUMMARY.open_incidents, SUMMARY.incidents_needing_a_person);
  }
  setInterval(() => { if (!document.hidden) refreshCounts(); }, 15000);

  // ------------------------------------------------------------------ question form (used on three pages)
  function askForm(a) {
    const multi = a.multi, opts = a.options || [];
    const input = (o, i) => `<label class="ask-opt"><input type="${multi ? "checkbox" : "radio"}" name="c-${esc(a.id)}" value="${esc(o.id)}" ${!multi && i === 0 && !a.allow_text ? "required" : ""}>
      <span><strong>${esc(o.label)}</strong>${o.id !== o.label && !/^\d+$/.test(o.id) ? ` <span class="mono small muted">${esc(o.id)}</span>` : ""}${o.detail ? `<span class="muted small d">${esc(o.detail)}</span>` : ""}</span></label>`;
    const help = a.kind === "jira_confirm" && a.meta?.waiting_for === "project" ? "Write the Jira project key the tickets should go to."
      : a.kind === "jira_confirm" && a.meta?.waiting_for === "clarification" ? "Answer the Jira agent's question in your own words."
      : a.kind === "jira_confirm" ? "Read the proposed ticket. Yes creates it in Jira, No skips it, or write a change such as \"yes, but priority High\". Only a person's answer creates a ticket."
      : a.kind === "scope" ? "Tick what to build now. Anything left out is kept as parked."
      : a.kind === "existing" ? "Tick only what should still be changed. The rest is kept exactly as it is."
      : a.kind === "project" ? "Pick the project, or describe it if it is not listed." : "";
    return `<form class="ask-form" data-ask="${esc(a.id)}" data-rid="${esc(a.run_id)}">
      <div class="ask-head"><span class="tag">${esc(KIND[a.kind] || a.kind)}</span><span class="muted small">${esc(a.id)} · asked ${ago(a.created_at)}${a.reminders ? ` · reminded ${a.reminders}×` : ""}</span></div>
      <p class="ask-q">${esc(a.question)}</p>${help ? `<p class="muted small">${esc(help)}</p>` : ""}
      ${a.kind === "jira_confirm" && a.meta?.ticket_preview ? `<div class="ticket-card"><span class="tag">${esc(a.meta.ticket_preview.issue_type || "Ticket")}</span> <strong>${esc(a.meta.ticket_preview.summary || "")}</strong>${a.meta.ticket_preview.project_key ? ` <span class="mono small muted">${esc(a.meta.ticket_preview.project_key)}</span>` : ""}</div>` : ""}
      ${a.kind === "arch_approval" ? `<p class="small">${web(a.meta?.document) ? `<a href="${esc(web(a.meta.document))}" target="_blank" rel="noopener">Read the architecture</a>` : ""}${web(a.meta?.ui) ? ` · <a href="${esc(web(a.meta.ui))}" target="_blank" rel="noopener">open it in the Architecture Agent</a>` : ""}</p>` : ""}
      ${opts.length ? `<div class="ask-opts">${opts.map(input).join("")}</div>` : ""}
      ${multi && opts.length > 2 ? `<div class="actions"><button type="button" class="small ghost" data-all>Select all</button><button type="button" class="small ghost" data-none>Clear</button></div>` : ""}
      ${a.allow_text ? `<label class="field"><span>${opts.length ? "Or write your answer" : "Your answer"}</span><textarea class="short" name="text" id="t-${esc(a.run_id)}-${esc(a.id)}"></textarea></label>` : ""}
      <div class="actions end"><span class="muted small ask-err" role="alert"></span><button type="submit" class="primary">${a.kind === "scope" ? "Confirm scope" : "Send answer"}</button></div></form>`;
  }
  function bindAskForms(root, after) {
    $$("form.ask-form", root).forEach((f) => {
      $("[data-all]", f)?.addEventListener("click", () => $$("input[type=checkbox]", f).forEach((c) => (c.checked = true)));
      $("[data-none]", f)?.addEventListener("click", () => $$("input[type=checkbox]", f).forEach((c) => (c.checked = false)));
      f.onsubmit = async (e) => {
        e.preventDefault();
        const choices = $$("input:checked", f).map((c) => c.value), text = (f.elements.text?.value || "").trim();
        const err = $(".ask-err", f);
        const multi = !!$("input[type=checkbox]", f);
        if (!choices.length && !text && !multi) { err.textContent = "Choose an option first."; return; }
        if (multi && !choices.length && !text) {
          const ok = await ask({ title: f.querySelector(".tag").textContent === "What to build" ? "Build nothing now?" : "Keep everything as it is?",
            lead: f.querySelector(".tag").textContent === "What to build" ? "With nothing ticked, the request is cancelled." : "Nothing listed here will be changed.",
            confirm: "Yes, continue", danger: true });
          if (!ok) return;
        }
        const btn = $("[type=submit]", f);
        await busy(btn, async () => {
          try { await post(`/api/runs/${f.dataset.rid}/asks/${f.dataset.ask}/answer`, { choices, text }); toast("Answer saved"); refreshCounts(); after?.(); }
          catch (ex) { err.textContent = ex.message; }
        });
      };
    });
  }

  // ------------------------------------------------------------------ Questions page
  async function questionsPage(quiet) {
    const show = store.get("poa-q-filter", "open");
    const list = await api(`/api/flow/asks?status=${show === "open" ? "open" : "all"}`);
    if (!quiet) autoRefresh(questionsPage, 10000);
    if (unchanged("questions:" + show, list, quiet)) return;
    if (quiet && $("#app").contains(document.activeElement) && document.activeElement.closest(".ask-form")) return;
    const open = list.filter((a) => !a.answered);
    paint(`<div class="page-head"><div><h1>Questions</h1><div class="muted">What POA and the team's agents need a requester to decide. POA never guesses: the request waits until someone answers here, by e-mail reply, or in Mochi.</div></div>
      <div class="tabs" role="tablist" aria-label="Filter"><button role="tab" data-f="open" aria-selected="${show === "open"}">Open (${open.length})</button><button role="tab" data-f="all" aria-selected="${show !== "open"}">All</button></div></div>
      ${list.length ? `<div class="stack">${list.map((a) => `<section class="card q-card ${a.answered ? "done" : ""}">
        <div class="q-meta"><a href="#/runs/${esc(a.run_id)}"><strong>${esc(a.title)}</strong></a>
          <span class="muted small mono">${esc(a.run_id)}</span>${a.project && a.project !== "new-project" ? `<span class="tag">${esc(a.project)}</span>` : ""}
          <span class="muted small">for ${esc(a.meta?.for || a.requester || "the requester")}${a.channel && !a.meta?.for ? ` · via ${esc(a.channel)}` : ""}</span>${a.blocking ? "" : `<span class="tag">does not stop the request</span>`}</div>
        ${a.answered ? `<div class="ask-head"><span class="tag">${esc(KIND[a.kind] || a.kind)}</span>${badge("resolved", "Answered")}</div><p class="ask-q">${esc(a.question)}</p>
          <p class="small"><strong>${esc(a.answered.by)}</strong>: ${esc(a.answered.choices.map((c) => (a.options.find((o) => o.id === c) || {}).label || c).join(", ") || a.answered.text || "nothing selected")} <span class="muted">· ${fmtTime(a.answered.at)}</span></p>`
          : askForm(a)}</section>`).join("")}</div>`
      : stateView({ icon: "✓", title: show === "open" ? "No open questions" : "No questions yet", text: "When a request needs a choice (what to build, which project, whether to change something that already exists) it appears here." })}`, quiet);
    $$("[data-f]").forEach((b) => (b.onclick = () => { store.set("poa-q-filter", b.dataset.f); questionsPage(); }));
    bindAskForms($("#app"), () => questionsPage(true));
  }

  // ------------------------------------------------------------------ Incidents page
  async function incidentsPage(quiet) {
    const show = store.get("poa-i-filter", "open");
    const list = (await api(`/api/flow/incidents${show === "open" ? "?status=open" : ""}`)).slice().reverse();
    if (!quiet) autoRefresh(incidentsPage, 8000);
    if (unchanged("incidents:" + show, list, quiet)) return;
    const open = list.filter((i) => i.status === "open");
    const person = open.filter((i) => i.severity === "error");
    paint(`<div class="page-head"><div><h1>Incidents</h1><div class="muted">What the flow monitor caught across the team pipeline, and what the resolver did about it. Incidents that need a person stay open until someone resolves them; resolving one resumes a paused task.</div></div>
      <div class="tabs" role="tablist" aria-label="Filter"><button role="tab" data-f="open" aria-selected="${show === "open"}">Open</button><button role="tab" data-f="all" aria-selected="${show !== "open"}">All</button></div></div>
      ${show === "open" ? `<div class="grid kpis four">${kpiTile("Open", fmtNum(open.length), "raised and not yet closed")}${kpiTile("Need a person", fmtNum(person.length), "paused work or escalations")}
        ${kpiTile("Warnings", fmtNum(open.filter((i) => i.severity === "warning").length), "noted; usually resolve themselves")}${kpiTile("Agents involved", fmtNum(new Set(open.map((i) => i.agent).filter(Boolean)).size), "")}</div>` : ""}
      ${list.length ? `<section class="card"><div class="table-wrap"><table><thead><tr><th>Raised</th><th>Severity</th><th>What happened</th><th>Request</th><th>Agent</th><th>What the resolver did</th><th></th></tr></thead><tbody>
        ${list.map((i) => `<tr><td class="small">${fmtTime(i.created_at)}<div class="muted mono">${esc(i.id)}</div></td><td>${badge("sev-" + i.severity)}</td>
          <td><strong>${esc(INCIDENT[i.kind] || i.kind)}</strong><div class="small">${esc(i.detail)}</div>${i.task_key ? `<span class="tag">${esc(i.task_key)}</span>` : ""}</td>
          <td><a href="#/runs/${esc(i.run_id)}" class="mono small">${esc(i.run_id)}</a></td><td class="small">${esc(AGENT[i.agent] || i.agent || "—")}</td>
          <td class="small">${esc(i.action || "—")}${i.status === "resolved" ? `<div class="muted">${fmtTime(i.resolved_at)}</div>` : ""}</td>
          <td>${i.status === "open" ? `<button class="small" data-resolve="${esc(i.id)}">Resolve</button>` : badge("resolved")}</td></tr>`).join("")}</tbody></table></div></section>`
      : stateView({ icon: "✓", title: show === "open" ? "Nothing needs attention" : "No incidents yet", text: "The monitor watches every message: order, timers, rework loops, deadlocks and delivery." })}`, quiet);
    $$("[data-f]").forEach((b) => (b.onclick = () => { store.set("poa-i-filter", b.dataset.f); incidentsPage(); }));
    bindResolve($("#app"), () => incidentsPage(true));
  }
  function bindResolve(root, after) {
    $$("[data-resolve]", root).forEach((b) => (b.onclick = async () => {
      const v = await ask({ title: `Resolve ${b.dataset.resolve}`, lead: "Say what was done. A task paused by this incident is resumed.",
        fields: [{ name: "note", label: "What was done", type: "textarea", placeholder: "e.g. access granted on leave-portal" }], confirm: "Resolve" });
      if (!v) return;
      try { await post(`/api/flow/incidents/${b.dataset.resolve}/resolve`, { note: v.note }); toast("Resolved"); refreshCounts(); after?.(); } catch (e) { toast(e.message, "error"); }
    }));
  }

  // ------------------------------------------------------------------ Team pipeline page
  const LANE = [["PLANNED", "Plan sent", "tdrf"], ["TDRF_CREATED", "In TDRF", "architecture"], ["ARCH_DRAFTED", "Architecture drafted", "architecture"],
    ["ARCH_APPROVED", "Architecture approved", "jira"], ["JIRA_CREATED", "Jira tasks", "git"], ["BRANCHED", "Branches", "coding"],
    ["CODED", "Coded", "testing"], ["TESTED", "Tested", "handoff"]];
  async function pipelinePage(quiet) {
    const s = await api("/api/flow/summary");
    SUMMARY = s;
    if (!quiet) autoRefresh(pipelinePage, 8000);
    if (unchanged("pipeline", s, quiet)) return;
    const st = s.by_status;
    const before = (st.AWAITING_CLARIFICATION || 0) + (st.AWAITING_REQUESTER || 0) + (st.INTAKE_DONE || 0) + (st.REQUIREMENTS_ACCEPTED || 0)
      + (st.SCOPE_CONFIRMED || 0) + (st.PROJECT_CONFIRMED || 0) + (st.AWAITING_MEMORY || 0) + (st.MEMORY_CHECKED || 0) + (st.GAP_ANALYSED || 0)
      + (st.AWAITING_PLAN_APPROVAL || 0) + (st.PLAN_INVALID || 0) + (st.PLAN_APPROVED || 0);
    paint(`<div class="page-head"><div><h1>Team pipeline</h1><div class="muted">Requests flow from POA to the memory, TDRF, architecture, Jira, Git, coding, testing and handoff agents. Every agent reports each stage back to POA.</div></div>
      <a class="button primary" href="#/new">+ New request</a></div>
      ${s.default_flow !== "team" ? `<div class="callout info small">New requests use POA's own flow unless "Team pipeline" is ticked on New run. Set <span class="mono">POA_FLOW=team</span> to make the team pipeline the default.</div>` : ""}
      <div class="grid kpis four">${kpiTile("Team requests", fmtNum(s.team_runs), `${fmtNum(st.COMPLETED || 0)} delivered`)}
        ${kpiTile("With POA", fmtNum(before), "understanding, asking, planning")}${kpiTile("Waiting for requesters", fmtNum(s.open_questions), "questions open")}
        ${kpiTile("Open incidents", fmtNum(s.open_incidents), `${fmtNum(s.incidents_needing_a_person)} need a person`)}</div>
      <section class="card"><h2>Where requests are with the agents</h2><div class="lane">${LANE.map(([k, label, next]) => `<div class="lane-step ${s.with_agents_by_stage[k] ? "on" : ""}">
        <div class="n">${fmtNum(s.with_agents_by_stage[k] || 0)}</div><div class="l">${esc(label)}</div><div class="muted small">next: ${esc(AGENT[next])}</div></div>`).join("")}</div></section>
      <section class="card section-gap"><h2>Agents</h2><div class="agents-grid">${s.agents.map((a) => `<div class="agent-card ${a.connected ? "on" : ""}">
        <div><strong>${esc(a.name)}</strong><div class="muted small">${esc(a.owner || "owner not set")}</div></div>
        ${a.connected ? badge("ok", "Connected") : badge("pending", "Not connected")}</div>`).join("")}</div>
        <p class="muted small">An agent that is not connected yet still receives its messages: they wait in POA's outbox and go out when its address is configured (config/team_agents.toml).</p></section>
      <section class="card section-gap"><h2>Team requests</h2>${s.runs.length ? `<div class="table-wrap"><table><thead><tr><th>Request</th><th>Status</th><th>Stage with the agents</th><th>TDRF</th><th>Requester</th><th>Updated</th></tr></thead><tbody>
        ${s.runs.map((r) => `<tr data-href="#/runs/${esc(r.id)}"><td><strong>${esc(r.title)}</strong><div class="muted small mono">${esc(r.id)} · ${esc(r.project)}</div></td>
          <td>${badge(r.status)}</td><td class="small">${esc((r.stage || "—").replaceAll("_", " ").toLowerCase())}</td><td class="mono small">${esc(r.tdrf_id || "—")}</td>
          <td class="small">${esc(r.requester || "—")}</td><td class="small">${fmtTime(r.updated_at)}</td></tr>`).join("")}</tbody></table></div>`
        : `<p class="empty">No request has used the team pipeline yet.</p>`}</section>`, quiet);
    $$("tr[data-href]").forEach((tr) => (tr.onclick = () => (location.hash = tr.dataset.href)));
  }

  // ------------------------------------------------------------------ the request page: team stepper + pipeline panel
  const TEAM_STEPS = [["Intake", ""], ["Requirements", ""], ["Scope", "requester"], ["Project", "requester"], ["Memory", "memory"],
    ["Plan", ""], ["TDRF", "tdrf"], ["Architecture", "architecture"], ["Jira", "jira"], ["Git", "git"], ["Coding", "coding"],
    ["Testing", "testing"], ["Delivered", "handoff"]];
  const STAGE_TO_STEP = { PLANNED: 6, TDRF_CREATED: 7, ARCH_DRAFTED: 7, ARCH_APPROVED: 8, JIRA_CREATED: 9, BRANCHED: 10, CODED: 11, TESTED: 12, DELIVERED: 13 };
  function teamIndex(d) {
    const r = d.run, s = d.settings || {};
    switch (r.status) {
      case "CREATED": case "INTAKE_DONE": case "INTAKE_REVIEW": return 0;
      case "AWAITING_CLARIFICATION": return 1;
      case "REQUIREMENTS_ACCEPTED": return 2;
      case "AWAITING_REQUESTER": return !s.project_confirmed && s.scope ? 3 : s.project_confirmed ? 4 : 2;
      case "SCOPE_CONFIRMED": return 3;
      case "PROJECT_CONFIRMED": case "AWAITING_MEMORY": return 4;
      case "MEMORY_CHECKED": case "GAP_ANALYSED": case "AWAITING_PLAN_APPROVAL": case "PLAN_INVALID": case "PLAN_APPROVED": return 5;
      case "HANDED_OFF": return STAGE_TO_STEP[s.pipeline_stage] ?? 6;
      case "COMPLETED": case "COMPLETED_WITH_ISSUES": return 13;
      default: return STAGE_TO_STEP[s.pipeline_stage] ?? (d.plan ? 5 : d.requirements ? 2 : 0);
    }
  }
  const baseStepper = stepper;
  stepper = function (d) {
    if ((d.settings || {}).flow !== "team") return baseStepper(d);
    const r = d.run, cancelled = r.status === "CANCELLED", idx = teamIndex(d);
    return `<ol class="stepper team" aria-label="Request progress through the team pipeline" style="list-style:none;padding:0">${TEAM_STEPS.map(([label, who], i) => {
      const cls = i < idx ? "done" : i === idx ? (cancelled ? "stopped" : ATTENTION.has(r.status) ? "current attention" : "current") : "";
      return `<li class="step ${cls}" title="${esc(who ? AGENT[who] || "the requester" : "POA")}"><span class="dot" aria-hidden="true">${i < idx ? "✓" : i === idx && cancelled ? "✕" : i + 1}</span>${label}
        <span class="sr-only"> (${i < idx ? "done" : i === idx ? "current" : "not reached"})</span>${i < TEAM_STEPS.length - 1 ? '<span class="sep" aria-hidden="true"></span>' : ""}</li>`;
    }).join("")}</ol>`;
  };

  const panelCache = {};
  function msgRow(m) {
    const out = m.direction === "out";
    return `<tr><td class="small">${fmtTime(m.created_at)}</td><td class="small"><strong>${esc(AGENT[m.sender] || m.sender)}</strong> <span class="arrow ${out ? "out" : "in"}">→</span> ${esc(AGENT[m.receiver] || m.receiver)}</td>
      <td><span class="tag">${esc(m.type)}</span>${m.stage ? ` <span class="small">${esc(m.stage.replaceAll("_", " ").toLowerCase())}</span>` : ""}${m.task_key ? ` <span class="mono small">${esc(m.task_key)}</span>` : ""}</td>
      <td>${badge(m.status)}${m.attempts > 1 ? ` <span class="muted small">${m.attempts} tries</span>` : ""}${m.last_error ? `<div class="muted small">${esc(m.last_error)}</div>` : ""}</td><td class="mono small muted">#${m.seq}</td></tr>`;
  }
  function teamPanel(t, status) {
    const asks = t.asks.filter((a) => !a.answered).map((a) => ({ ...a, run_id: t.request_id }));
    const open = t.incidents.filter((i) => i.status === "open");
    const sc = t.scope || {}, pr = t.project, mem = (t.memory || {}).report;
    const listKeys = (k) => (sc[k] || []).map((x) => `<span class="tag mono">${esc(x)}</span>`).join("") || `<span class="muted small">none</span>`;
    const agents = Object.entries(t.agent_status || {});
    return `<section class="card team-flow" id="team-flow" aria-labelledby="tf-h">
      <div class="tf-head"><div><h2 id="tf-h">Team pipeline</h2><p class="muted small" id="tf-status">${esc(status.answer)}</p></div>
        <div class="actions">${t.tdrf_id ? `<span class="tag mono">${esc(t.tdrf_id)}</span>` : ""}${open.length ? badge("open", `${open.length} incident${open.length > 1 ? "s" : ""}`) : ""}</div></div>
      ${asks.length ? `<div class="tf-asks">${asks.map(askForm).join("")}</div>` : ""}
      ${open.length ? `<div class="tf-incidents">${open.map((i) => `<div class="tf-inc sev-${esc(i.severity)}"><div><strong>${esc(INCIDENT[i.kind] || i.kind)}</strong> <span class="muted small mono">${esc(i.id)}</span>
        <div class="small">${esc(i.detail)}</div><div class="muted small">Resolver: ${esc(i.action || "working on it")}</div></div>${i.severity === "error" ? `<button class="small" data-resolve="${esc(i.id)}">Resolve</button>` : ""}</div>`).join("")}</div>` : ""}
      <div class="grid two tf-grid">
        <div><h3>Decisions so far</h3><dl class="kv">
          <dt>Build now</dt><dd>${listKeys("selected")}</dd><dt>Parked</dt><dd>${listKeys("parked")}</dd><dt>Kept as it is</dt><dd>${listKeys("dropped")}</dd>
          <dt>Project</dt><dd>${pr ? `<strong>${esc(pr.project)}</strong> <span class="muted small">${esc(pr.how)}</span>${pr.product_owner ? `<div class="muted small">product owner ${esc(pr.product_owner)}${pr.manager ? ` · manager ${esc(pr.manager)}` : ""}</div>` : ""}` : `<span class="muted small">not confirmed yet</span>`}</dd>
          <dt>Memory</dt><dd>${(t.memory || {}).degraded ? badge("warning", "Memory agent did not answer: POA's own scan") : (t.memory || {}).source === "poa-scan" ? `<span class="small">POA's own code scan (memory agent not connected)</span>` : mem ? `<span class="small">memory agent · ${esc(mem.revision || "")}</span>` : `<span class="muted small">not checked yet</span>`}</dd>
          ${(t.blocked_by || []).length ? `<dt>Waiting on</dt><dd>${t.blocked_by.map((b) => `<a class="tag mono" href="#/runs/${esc(b)}">${esc(b)}</a>`).join("")} <span class="muted small">shares code with this request; those tasks start when it is delivered or cancelled</span></dd>` : ""}
          ${t.locks.length ? `<dt>Code locked</dt><dd>${t.locks.map((l) => `<span class="tag mono">${esc(l)}</span>`).join("")}</dd>` : ""}
          ${t.architecture?.session_id ? `<dt>Architecture</dt><dd><span class="small">${esc(t.architecture.approved ? "approved" : (t.architecture.status || "started").replaceAll("_", " "))}</span>
            ${web(t.architecture.links?.ui) ? ` · <a href="${esc(web(t.architecture.links.ui))}" target="_blank" rel="noopener">interview</a>` : ""}
            ${web(t.architecture.links?.document) ? ` · <a href="${esc(web(t.architecture.links.document))}" target="_blank" rel="noopener">document</a>` : ""}</dd>` : ""}
          ${t.jira?.chat_id ? `<dt>Jira tickets</dt><dd>${(t.jira.created || []).map((c) => { const st = t.jira.status?.[c.key]; const lab = esc(c.key) + (st ? ` · ${esc(st.status)}` : ""); const tip = st ? ` title="${esc(st.status)}${st.assignee ? " · " + esc(st.assignee) : ""} (read from Jira)"` : ""; return web(c.url) ? `<a class="tag mono"${tip} href="${esc(web(c.url))}" target="_blank" rel="noopener">${lab}</a>` : `<span class="tag mono"${tip}>${lab}</span>`; }).join("") || `<span class="muted small">none yet</span>`}
            <span class="muted small">${t.jira.done ? "all confirmed" : `${(t.jira.created || []).length} of ${t.jira.tickets ?? "?"} · each needs a person's yes`}</span></dd>` : ""}</dl>
          ${mem?.features?.length ? `<details class="plain" data-key="tf-mem"><summary>What the memory agent found (${mem.features.length})</summary><div class="table-wrap"><table><thead><tr><th>Feature</th><th>Status</th><th>Where</th></tr></thead><tbody>
            ${mem.features.map((f) => `<tr><td class="mono small">${esc(f.key || f.feature)}</td><td>${badge(f.status === "exists" ? "ok" : f.status === "partial" ? "PARTIAL" : "pending", String(f.status))}</td><td class="mono small">${esc((f.where || []).join(", "))}</td></tr>`).join("")}</tbody></table></div></details>` : ""}</div>
        <div><h3>Agents</h3>${agents.length ? `<ul class="tight small">${agents.map(([a, st]) => { const ui = web(st.ui || st.links?.ui); return `<li><strong>${esc(AGENT[a] || a)}</strong>: ${esc(st.message || st.state || JSON.stringify(st).slice(0, 120))}${st.waiting_on ? ` · waiting on ${esc(typeof st.waiting_on === "string" ? st.waiting_on : st.waiting_on.agent)}` : ""}${ui ? ` · <a href="${esc(ui)}" target="_blank" rel="noopener">open</a>` : ""}</li>`; }).join("")}</ul>` : `<p class="muted small">No status messages from agents yet.</p>`}
          <form class="tf-cmd" id="tf-cmd"><label class="field"><span>Send a command</span><div class="row"><select name="to" id="tf-to">${Object.entries(AGENT).filter(([k]) => k !== "poa").map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select>
            <select name="action" id="tf-action"><option value="status">Ask for status</option><option value="pause">Pause</option><option value="resume">Resume</option><option value="retry">Retry</option><option value="cancel">Cancel</option></select>
            <input name="task_key" id="tf-task" placeholder="task (optional)" size="10"><button type="submit">Send</button></div></label></form></div></div>
      <details class="plain" data-key="tf-msgs"><summary>Messages (${t.messages.length})</summary><div class="table-wrap"><table><thead><tr><th>Time</th><th>From → to</th><th>What</th><th>Delivery</th><th>Seq</th></tr></thead><tbody>
        ${t.messages.slice().reverse().map(msgRow).join("") || `<tr><td colspan="5" class="empty">No messages yet.</td></tr>`}</tbody></table></div></details>
    </section>`;
  }
  async function injectTeam(rid) {
    let t, status;
    try { [t, status] = await Promise.all([api(`/api/runs/${rid}/flow`), api(`/api/runs/${rid}/flow/status`)]); } catch { return; }
    if (t.flow !== "team" || !location.hash.startsWith(`#/runs/${rid}`)) return;
    const html = teamPanel(t, status);
    const box = $("#team-flow");
    if (box && document.activeElement && box.contains(document.activeElement) && document.activeElement.matches("input,textarea,select")) return;
    if (box && panelCache[rid] === html) return;
    panelCache[rid] = html;
    const wrap = document.createElement("div"); wrap.innerHTML = html;
    const fresh = wrap.firstElementChild;
    if (box) { const open = new Map($$("details", box).map((x) => [x.dataset.key, x.open])); box.replaceWith(fresh); $$("details", fresh).forEach((x) => { if (open.has(x.dataset.key)) x.open = open.get(x.dataset.key); }); }
    else { const anchor = $(".tabs[role=tablist]", $("#app")); if (!anchor) return; anchor.before(fresh); }
    bindAskForms(fresh, () => runPage(rid, undefined, true));
    bindResolve(fresh, () => injectTeam(rid));
    $("#tf-cmd", fresh).onsubmit = async (e) => {
      e.preventDefault(); const f = e.target;
      try { await post(`/api/runs/${rid}/flow/command`, { to: f.to.value, action: f.action.value, task_key: f.task_key.value.trim(), reason: `from the dashboard by ${actor()}` });
        toast(`Sent "${f.action.selectedOptions[0].text.toLowerCase()}" to the ${f.to.selectedOptions[0].text}`); panelCache[rid] = ""; injectTeam(rid); }
      catch (ex) { toast(ex.message, "error"); }
    };
  }
  const prevRunPage = runPage;
  runPage = async function (rid, tab, quiet) {
    await prevRunPage(rid, tab, quiet);
    if (!quiet) panelCache[rid] = "";
    if (!$("#team-flow")) panelCache[rid] = "";
    await injectTeam(rid);
  };
  routes.forEach((r, i) => { if (r[1] === prevRunPage) routes[i] = [r[0], runPage, r[2]]; });

  // the existing decision panel: AWAITING_REQUESTER is answered in the team panel just below
  const prevDecision = decisionPanel;
  decisionPanel = function (d) {
    if (d.run.status === "AWAITING_REQUESTER") return `<section class="callout"><h2>The requester's choice is needed</h2><p class="muted small">Answer below in the team pipeline panel, on the Questions page, or by replying to POA's e-mail.</p></section>`;
    if (d.run.status === "AWAITING_MEMORY") return `<section class="callout info"><h2>The memory agent is checking what already exists</h2><p class="muted small">POA continues as soon as it answers. If it does not, POA asks again and then uses its own code scan.</p></section>`;
    if (d.run.status === "HANDED_OFF") return `<section class="callout info"><h2>With the team's agents</h2><p class="muted small">POA handed the plan to the TDRF agent and follows every stage below. Nothing is needed from you unless a question or an incident appears.</p></section>`;
    return prevDecision(d);
  };

  // ------------------------------------------------------------------ overview strip
  const prevOverview = overviewPage;
  overviewPage = async function (quiet) {
    await prevOverview(quiet);
    if (!SUMMARY) await refreshCounts();
    const s = SUMMARY; if (!s || $("#tf-strip") || (!s.team_runs && s.default_flow !== "team")) return;
    const head = $(".page-head", $("#app")); if (!head) return;
    head.insertAdjacentHTML("afterend", `<section class="tf-strip" id="tf-strip" aria-label="Team pipeline">
      <a href="#/pipeline"><strong>${fmtNum(s.team_runs)}</strong><span>team requests</span></a>
      <a href="#/questions" class="${s.open_questions ? "warn" : ""}"><strong>${fmtNum(s.open_questions)}</strong><span>questions for requesters</span></a>
      <a href="#/incidents" class="${s.incidents_needing_a_person ? "crit" : ""}"><strong>${fmtNum(s.open_incidents)}</strong><span>open incidents</span></a>
      <a href="#/pipeline"><strong>${fmtNum(Object.values(s.with_agents_by_stage).reduce((a, b) => a + b, 0))}</strong><span>with the team's agents</span></a>
      <a href="#/pipeline"><strong>${fmtNum(s.agents.filter((a) => a.connected).length)}<span class="of">/${s.agents.length}</span></strong><span>agents connected</span></a></section>`);
  };
  routes.forEach((r, i) => { if (r[1] === prevOverview) routes[i] = [r[0], overviewPage, r[2]]; });

  // ------------------------------------------------------------------ New run: "team pipeline" option
  const newRoute = routes.find(([re]) => re.test("#/new"));
  if (newRoute) {
    const prevNew = newRoute[1];
    newRoute[1] = async function () {
      await prevNew.apply(this, arguments);
      const form = $("#app form"); if (!form || $("#flow-opt", form)) return;
      if (!SUMMARY) await refreshCounts();
      const on = (SUMMARY?.default_flow || "internal") === "team";
      const box = document.createElement("fieldset"); box.className = "project-src flow-opt"; box.id = "flow-opt";
      box.innerHTML = `<legend>Team pipeline</legend><label class="ask-opt"><input type="checkbox" name="flow" value="team" ${on ? "checked" : ""}>
        <span><strong>Send through the team's agents</strong><span class="muted small d">POA asks the requester what to build and which project, checks the memory agent, then hands the plan to the TDRF agent. Unticked: POA plans and runs the work itself.</span></span></label>`;
      const submit = form.querySelector("[type=submit]");
      (submit?.closest(".actions") || submit || form.lastElementChild).before(box);
    };
  }

  setRoute(/^#\/questions$/, questionsPage, "questions");
  setRoute(/^#\/incidents$/, incidentsPage, "incidents");
  setRoute(/^#\/pipeline$/, pipelinePage, "pipeline");
  refreshCounts().then(() => { if (["#/questions", "#/incidents", "#/pipeline"].includes(location.hash)) render(); });
})();
