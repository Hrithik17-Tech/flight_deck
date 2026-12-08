/* POA intake & sub-agents UI: multi-format upload with a parse preview, the Sub-agents page, the parse-verification
   gate (INTAKE_REVIEW), and run stepping on serverless hosts. Extends the globals of app.js (loaded first). */
"use strict";

(function () {
  const ENV = { mode: "worker", max_upload_bytes: 25e6, project_scan: true, formats: [] };
  const STAGE_RUNNING = ["INTAKE_DONE", "REQUIREMENTS_ACCEPTED", "GAP_ANALYSED", "PLAN_APPROVED"];
  const EXEC_RUNNING = ["CONTRACTS_ISSUED", "EXECUTING"];
  const fmtBytes = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;

  Object.assign(STATUS, {
    INTAKE_REVIEW: ["critical", "!", "Parsing needs review"], PASS: ["good", "✓", "Pass"], WARN: ["warning", "!", "Warnings"],
    FAIL: ["critical", "✕", "Fail"], SKIPPED: ["", "–", "Skipped"],
  });
  STAGE_INDEX.INTAKE_REVIEW = 0;

  async function loadEnv() {
    try { Object.assign(ENV, await fetch("/api/me").then((r) => r.json())); } catch { /* defaults */ }
    if (ENV.auth && !ENV.user) return;               // signed out: formats load after login (no 401 noise)
    try { const r = await fetch("/api/formats"); if (r.ok) ENV.formats = await r.json(); } catch { /* offline */ }
  }

  // ------------------------------------------------------------------ navigation
  const nav = $("nav");
  if (nav && !nav.querySelector('[data-nav="subagents"]')) {
    const a = document.createElement("a"); a.href = "#/subagents"; a.dataset.nav = "subagents"; a.textContent = "Sub-agents";
    nav.insertBefore(a, nav.querySelector('[data-nav="agents"]'));
  }
  if (nav && !nav.querySelector('[data-nav="inbox"]')) {
    const a = document.createElement("a"); a.href = "#/inbox"; a.dataset.nav = "inbox"; a.textContent = "Inbox";
    nav.insertBefore(a, nav.querySelector('[data-nav="subagents"]'));
  }
  Object.assign(STATUS, { held: ["warning", "◷", "Held for review"], done: ["good", "✓", "Processed"],
    ignored: ["", "–", "Ignored"], rejected: ["critical", "✕", "Sender not allowed"], processing: ["info", "▸", "Processing"] });
  const setRoute = (re, fn, navKey) => { const i = routes.findIndex(([r]) => String(r) === String(re));
    if (i >= 0) routes[i] = [re, fn, navKey]; else routes.unshift([re, fn, navKey]); };

  // ------------------------------------------------------------------ verification rendering
  const pct = (v) => v == null ? "—" : (v * 100).toFixed(v >= 0.995 && v < 1 ? 1 : 0) + "%";
  function verificationCard(v, extra = "") {
    const bad = v.checks.filter((c) => c.status !== "PASS");
    return `<div class="iv-doc ${v.verdict.toLowerCase()}">
      <div class="iv-head"><div><strong>${esc(v.filename)}</strong> <span class="muted small mono">${esc(v.document_id)}</span>
        <div class="muted small">read by <span class="tag">${esc(v.parser)}</span> ${extra}</div></div>
        <div class="iv-metrics"><span data-tip="Share of the source's words that reached a segment (nothing lost)">coverage <strong>${pct(v.coverage)}</strong></span>
        <span data-tip="Share of segment words that exist in the source (nothing invented)">fidelity <strong>${pct(v.fidelity)}</strong></span>
        <span>${v.segments} segments</span>${badge(v.verdict)}</div></div>
      ${bad.length ? `<ul class="tight small">${bad.map((c) => `<li>${badge(c.status)} <strong>${esc(c.name)}</strong> — ${esc(c.detail)}</li>`).join("")}</ul>` : ""}
      ${v.missed_samples?.length ? `<details class="small"><summary>Text that did not reach any segment (${v.missed_samples.length})</summary><ul class="tight">${v.missed_samples.map((m) => `<li class="mono">${esc(m)}</li>`).join("")}</ul></details>` : ""}
    </div>`;
  }

  // ------------------------------------------------------------------ run page: gate panel + parsing summary
  const baseDecision = decisionPanel;
  decisionPanel = function (d) {
    const iv = d.intake_verification, r = d.run;
    if (r.status === "INTAKE_REVIEW" && iv) {
      const failed = iv.documents.filter((x) => x.verdict === "FAIL");
      return `<section class="callout critical"><h2>Parsing could not be verified</h2>
        <p class="muted">The parse verifier re-read ${failed.length === 1 ? "this source" : "these sources"} independently and found text that was lost or changed. Nothing has been sent to a model yet.</p>
        ${failed.map((x) => verificationCard(x)).join("")}
        ${typeof field === "function" ? field("Why it is safe to continue", `<input id="intake-reason" required>`, { required: true }) :
          `<label class="field">Why it is safe to continue<input id="intake-reason" required></label>`}
        <div class="actions">
        <button class="primary" data-act="accept-intake">Continue with what was parsed</button>
        <button class="danger" data-act="cancel-run">Cancel and re-upload</button></div></section>`;
    }
    let html = baseDecision(d);
    if ([...EXEC_RUNNING, "NEEDS_ATTENTION"].includes(r.status) && d.tasks.some((t) => ["READY", "RETRYING"].includes(t.state)))
      html += `<section class="card" id="next-up" style="margin-bottom:14px"><h2>Next up</h2><p class="muted small">Loading the prioritiser's order…</p></section>`;
    if (d.requirements) html += `<section class="card" id="handoffs" style="margin-bottom:14px"><h2>Hand off to the other agents</h2><p class="muted small">Loading…</p></section>`;
    const pa = d.settings?.project_archive;
    if (pa) html = `<div class="muted small" style="margin-bottom:8px">Existing project: <span class="mono">${esc(pa.source)}</span>${pa.commit ? ` · commit <span class="mono">${esc(pa.commit)}</span>` : ""} · ${fmtBytes(pa.bytes)} archive, scanned read-only</div>` + html;
    if (iv) {
      const by = iv.documents.reduce((a, x) => ((a[x.verdict] = (a[x.verdict] || 0) + 1), a), {});
      const srcBy = Object.fromEntries((d.sources || []).map((s) => [s.id, s]));
      html = `<details class="card iv-summary"><summary><strong>Parsing</strong> ${badge(iv.verdict)}
        <span class="muted small">${iv.documents.length} source(s) · ${Object.entries(by).map(([k, n]) => `${n} ${k.toLowerCase()}`).join(" · ")} · checked by the parse verifier</span></summary>
        <div class="body">${iv.documents.map((x) => verificationCard(x, `${srcBy[x.document_id]?.routed ? "· " + esc(srcBy[x.document_id].routed) : ""}
          · <a href="/api/runs/${esc(r.id)}/sources/${esc(x.document_id)}/raw">original</a>`)).join("")}</div></details>` + html;
    }
    return html;
  };

  const baseClick = runClick;
  runClick = async function (e, rid, d) {
    if (e.target.closest("[data-act]")?.dataset.act === "accept-intake") {
      const reason = $("#intake-reason").value.trim();
      if (!reason) return toast("A reason is required.");
      try { await post(`/api/runs/${rid}/accept-intake`, { reason }); toast("Continuing — analysing requirements."); setTimeout(() => runPage(rid, undefined, true), 400); }
      catch (err) { toast(err.message); }
      return;
    }
    return baseClick(e, rid, d);
  };

  // ------------------------------------------------------------------ serverless: drive the run one stage per request
  const stepping = {}, lastExecStep = {};
  async function drive(rid) {
    if (ENV.mode !== "serverless" || stepping[rid]) return;
    stepping[rid] = true;
    try {
      for (let i = 0; i < 12; i++) {
        if (!location.hash.startsWith(`#/runs/${rid}`)) break;
        const r = await post(`/api/runs/${rid}/step`);
        if (r.busy) { await new Promise((ok) => setTimeout(ok, 4000)); continue; }
        await runPage(rid, undefined, true);
        if (!r.more) break;
      }
    } catch (err) { toast(err.message); } finally { stepping[rid] = false; }
  }
  const baseRunPage = runPage;
  runPage = async function (rid, tab, quiet) {
    await baseRunPage(rid, tab, quiet);
    if ($("#next-up")) {
      api(`/api/hub/prioritizer`, { method: "POST", body: JSON.stringify({ input: { run_id: rid }, priority: 70 }) }).then((r) => {
        const ready = r.tasks.filter((t) => ["READY", "RETRYING"].includes(t.state)).slice(0, 6);
        const box = $("#next-up"); if (!box) return;
        box.innerHTML = `<h2>Next up</h2><p class="muted small">When slots are scarce the prioritiser runs the most valuable work first: business priority, critical path, risk, human latency, waiting time and retries.</p>
          <ol class="tight">${ready.map((t) => `<li><strong class="mono">${esc(t.key)}</strong> ${esc(t.title)} <span class="tag">score ${t.score}</span><div class="muted small">${t.reasons.map(esc).join(" · ")}</div></li>`).join("")}</ol>`;
      }).catch(() => { const b = $("#next-up"); if (b) b.remove(); });
    }
    if ($("#handoffs")) {
      api(`/api/runs/${rid}/handoff`).then((h) => {
        const box = $("#handoffs"); if (!box) return;
        const a = h.artifacts, dp = h.dpdp || {};
        const link = (href, label, note) => href ? `<li><a href="${esc(href)}" target="_blank" rel="noopener">${esc(label)}</a> <span class="muted small">${esc(note)}</span></li>` : "";
        const packs = Object.entries(a.context_packs || {});
        box.innerHTML = `<div class="iv-head"><div><h2>Hand off to the other agents</h2><p class="muted small">Each agent in the pipeline gets its input in the format it expects, generated from POA's validated artifacts.</p></div>
          <div class="actions">${h.gates.map((g) => `<span class="tag" title="${esc(g.name)}">${esc(g.id)}: ${esc(g.status.toLowerCase().replace("_", " "))}</span>`).join("")}</div></div>
          <div class="grid two"><ul class="tight">
            ${link(a.readback, "Readback", "every decision and who made it: for people and Flight Control")}
            ${link(a.architecture_brief, "Architecture brief", "for the Architecture Agent: [stated]/[inferred] facts, catalogue hints, DPDP")}
            ${link(a.jira_tickets, "Jira ticket specs", "for the Jira / Build Agent: one per task, target repo and branch")}
            ${link(`/api/runs/${rid}/handoff`, "Flight Control envelope", "stage, gates, tasks in priority order (JSON)")}
            ${packs.length ? `<li>Context packs for the Coding agent: ${packs.map(([k, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener" class="mono small">${esc(k)}</a>`).join(" · ")}</li>` : ""}</ul>
          <div class="small"><div><strong>Personal data (DPDP):</strong> ${dp.personal_data ? `yes · ${esc(Object.keys(dp.subjects || {}).join(", ").replaceAll("_", " ") || "subjects unclear")}` : "none detected"}
            ${(dp.minors || []).length ? ` · ${badge("CRITICAL", "children")}` : ""}${(dp.rights_requests || []).length ? ` · ${badge("ESCALATED", "rights request: escalate")}` : ""}</div>
            <div style="margin-top:6px"><strong>Requirement quality:</strong> ${h.quality_average == null ? "—" : `${h.quality_average} / 100 average`}</div>
            <div style="margin-top:6px"><strong>Project snapshot:</strong> <span class="mono">${esc(h.snapshot)}</span></div></div></div>`;
      }).catch(() => { const b = $("#handoffs"); if (b) b.remove(); });
    }
    if (ENV.mode !== "serverless") return;
    const d = await api(`/api/runs/${rid}`).catch(() => null);
    if (!d || d.error) return;                       // an error waits for the Retry button: never loop on failures
    if (STAGE_RUNNING.includes(d.run.status) && !d.run.waiting_for) {
      $(".stepper")?.insertAdjacentHTML("afterend", `<div class="callout info small">Working on the next stage… keep this page open: on the hosted version it drives the analysis.</div>`);
      drive(rid);
    } else if (EXEC_RUNNING.includes(d.run.status) && Date.now() - (lastExecStep[rid] || 0) > 15000) {
      lastExecStep[rid] = Date.now(); drive(rid);
    }
  };
  routes.forEach((r, i) => { if (r[1] === baseRunPage) routes[i] = [r[0], runPage, r[2]]; });

  // ------------------------------------------------------------------ new run: multi-format upload with parse preview
  async function newRunPage2() {
    if (!ENV.formats.length) await loadEnv();
    const exts = [...new Set(ENV.formats.flatMap((f) => f.extensions))];
    const files = [];
    $("#app").innerHTML = `<div class="page-head"><div><h1>New run</h1><div class="muted">Upload requirements in any format. Each file goes to the parser sub-agent for its format, and the parse verifier checks that nothing was lost or invented before any model sees it.</div></div></div>
      <div class="grid two"><form class="card" id="new-run">
        <label class="field">Title<input name="title" required placeholder="e.g. Leave management enhancements"></label>
        <div class="field"><span>Requirement files</span>
          <div class="dropzone" id="drop" tabindex="0" role="button" aria-label="Add files: drop them here or press Enter to browse">
            <strong>Drop files here</strong> or <u>browse</u><div class="muted small">${ENV.formats.map((f) => esc(f.name.replace(" parser", ""))).join(" · ")}</div>
            <div class="muted small">up to ${fmtBytes(ENV.max_upload_bytes)} per run${ENV.mode === "serverless" ? " on this hosted version" : ""}</div></div>
          <input type="file" id="file-input" multiple hidden accept="${esc(exts.join(","))}">
          <ul class="file-list" id="file-list"></ul></div>
        <label class="field">Requirement text (optional: chat, notes, pasted BRD, or JSON)<textarea name="text" placeholder="Paste requirements here…"></textarea></label>
        <fieldset class="field project-src"><legend>Existing project <span class="muted small">(optional: leave empty for a new project)</span></legend>
          <div class="muted small">POA scans it read-only to find what already exists, what to extend and what would break.</div>
          ${ENV.project_scan ? `<label class="field">Folder on this machine<input name="project_path" placeholder="C:\\path\\to\\repo"></label>` : ""}
          <label class="field">${ENV.project_scan ? "…or a" : "A"} public GitHub repository<input name="project_repo" inputmode="url" placeholder="https://github.com/owner/repo  (or …/tree/branch)"></label>
          <label class="field">…or the project as a .zip<input type="file" name="project_zip" id="project-zip" accept=".zip,application/zip"></label>
        </fieldset>
        <div class="grid" style="grid-template-columns:1fr 1fr"><label class="field">Approval mode<select name="approval_mode"><option value="">Policy default</option><option>approve_all</option><option>approve_medium_up</option><option>approve_high_up</option><option>autonomous</option></select></label>
        ${ENV.project_scan ? `<label class="field">Test command (optional)<input name="test_command" placeholder="auto-detected"></label>` : "<div></div>"}</div>
        <div class="actions"><button type="button" id="preview">Check parsing</button><button class="primary" type="submit">Start analysis</button></div>
      </form>
      <section class="card" id="preview-out"><h2>Parsing preview</h2><p class="muted">Add files and choose <strong>Check parsing</strong> to see which sub-agent reads each file, what it extracted, and the verifier's verdict. Nothing is stored and no model is called.</p>
        <h3>Send requirements from other systems</h3><pre>POST /api/intake
{
  "source": "mochi",                 // mochi | granola | email | ticket | chat | api
  "title": "Leave portal backlog",
  "text": "optional free text…",
  "data": { "requirements": [ … ] }, // any JSON shape
  "files": [{ "filename": "backlog.xlsx",
              "content_base64": "UEsDB…" }]
}</pre>${ENV.mode === "serverless" ? `<p class="small muted">Hosted: the response contains a <span class="mono">step_url</span>; POST to it (or open the run here) to advance the analysis.</p>` : ""}</section></div>`;
    const input = $("#file-input"), drop = $("#drop");
    const total = () => files.reduce((n, f) => n + f.size, 0) + ($("#project-zip")?.files[0]?.size || 0);
    const list = () => { $("#file-list").innerHTML = files.map((f, i) => `<li><span>${esc(f.name)}</span><span class="muted small">${fmtBytes(f.size)}</span><button type="button" class="ghost small" data-rm="${i}" aria-label="Remove ${esc(f.name)}">Remove</button></li>`).join("")
      + (total() > ENV.max_upload_bytes ? `<li class="callout critical small">Total ${fmtBytes(total())} is above the ${fmtBytes(ENV.max_upload_bytes)} limit.</li>` : ""); };
    const add = (fl) => { for (const f of fl) if (!files.some((x) => x.name === f.name && x.size === f.size)) files.push(f); list(); };
    drop.onclick = () => input.click();
    drop.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } };
    input.onchange = () => { add(input.files); input.value = ""; };
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
    drop.ondragleave = () => drop.classList.remove("over");
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); add(e.dataTransfer.files); };
    $("#file-list").onclick = (e) => { const b = e.target.closest("[data-rm]"); if (b) { files.splice(+b.dataset.rm, 1); list(); } };
    const form = $("#new-run");
    const formData = (withMeta) => { const fd = new FormData(); const src = new FormData(form);
      if (withMeta) { for (const [k, v] of src) if (!(v instanceof File) || v.name) fd.append(k, v);
        const filled = ["project_path", "project_repo"].filter((k) => (src.get(k) || "").trim()).length + (src.get("project_zip")?.name ? 1 : 0);
        if (filled > 1) throw new Error("Give the existing project one way only: folder, GitHub URL or .zip."); }
      else fd.append("text", src.get("text") || "");
      files.forEach((f) => fd.append("files", f, f.name)); return fd; };
    $("#preview").onclick = async () => {
      if (!files.length && !(new FormData(form).get("text") || "").trim()) return toast("Add a file or some text first.");
      if (total() > ENV.max_upload_bytes) return toast("Remove some files: the upload is too large.");
      const out = $("#preview-out"); out.innerHTML = `<h2>Parsing preview</h2><p class="muted">Parsing and verifying…</p>`;
      try {
        const r = await post("/api/parse", formData(false));
        out.innerHTML = `<h2>Parsing preview</h2>${r.documents.map((d) => d.error ? `<div class="iv-doc fail"><strong>${esc(d.filename)}</strong> ${badge("FAIL", "Cannot read")}<div class="small">${esc(d.error)}</div></div>` :
          verificationCard(d.verification, `(${esc(d.parser_name)}) · ${esc(d.routed)} · ${fmtBytes(d.bytes)}`) +
          `<details class="small seg-sample"><summary>First ${d.sample.length} of ${d.segments} segments</summary><table><thead><tr><th>Segment</th><th>Anchor</th><th>Text</th></tr></thead><tbody>${d.sample.map((s) => `<tr><td class="mono">${esc(s.id)}</td><td class="small muted">${esc(s.anchor)}</td><td>${esc(s.text)}</td></tr>`).join("")}</tbody></table></details>`).join("")}`;
      } catch (err) { out.innerHTML = `<h2>Parsing preview</h2><div class="callout critical">${esc(err.message)}</div>`; }
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (!(new FormData(form).get("text") || "").trim() && !files.length) return toast("Add requirement text or at least one file.");
      if (total() > ENV.max_upload_bytes) return toast("Remove some files: the upload is too large.");
      const btn = $("button[type=submit]", form); btn.disabled = true; btn.textContent = "Starting…";
      try { const r = await post("/api/runs", formData(true)); store.set("poa-tab", "summary"); location.hash = `#/runs/${r.run_id}`; }
      catch (err) { toast(err.message); btn.disabled = false; btn.textContent = "Start analysis"; }
    };
  }
  setRoute(/^#\/new$/, newRunPage2, "new");

  // ------------------------------------------------------------------ sub-agents page
  async function subagentsPage(quiet) {
    const [s, hub] = await Promise.all([api("/api/subagents"), api("/api/hub").catch(() => [])]);
    const used = s.parsers.filter((p) => p.documents);
    const row = (cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;
    const stat = (n, label) => `<span class="small"><strong>${n ?? "—"}</strong> ${label}</span>`;
    const modelStats = (m) => `${stat(m.calls, "calls")} · ${stat(fmtUsd(m.cost_usd), "")} · ${stat(m.errors, "errors")}${m.avg_latency_s != null ? " · " + stat(m.avg_latency_s + "s", "avg") : ""}`;
    $("#app").innerHTML = `<div class="page-head"><div><h1>Sub-agents</h1><div class="muted">The specialists inside POA's parsing pipeline and the verifier that checks each one. Nothing a sub-agent produces is used until its verifier has passed it.</div></div></div>
      <div class="flow" aria-label="Pipeline">${[["Parser sub-agents", `${s.parsers.length} formats`], ["Parse verifier", "nothing lost or invented"], ["Requirement analyst", "model"], ["Requirement validator", "quotes · coverage · injection"], ["Gap analyst + Planner", "model"], ["Evidence & DAG validators", "deterministic"], ["Router → executors", "other teams' agents"], ["Task verifier", "L1–L4"]]
        .map(([t, d], i) => `<div class="flow-step ${i % 2 ? "check" : ""}"><strong>${t}</strong><span class="small muted">${d}</span></div>`).join('<span class="flow-arrow" aria-hidden="true">→</span>')}</div>
      <section class="card" style="margin-bottom:14px"><div class="iv-head"><div><h2>Shared sub-agent hub · live</h2>
        <p class="muted small">Every sub-agent below is a shared service: POA itself, the design agent, the requester liaison and other teams' agents call the same ones. Each has a fixed number of slots; extra requests queue by priority (with aging, so nothing starves) and get "busy" instead of hanging.</p></div></div>
        <div class="table-wrap"><table><thead><tr><th>Sub-agent</th><th>Kind</th><th class="num">Slots in use</th><th class="num">Queued</th><th class="num">Calls</th><th class="num">Errors / busy</th><th class="num">Avg time</th><th class="num">Avg wait</th><th>Called by</th></tr></thead><tbody>
        ${hub.map((h) => row([`<strong>${esc(h.name)}</strong><div class="mono small muted">${esc(h.id)}</div>`, `<span class="tag">${esc(h.kind)}</span>`,
          `<span class="num">${h.running} / ${h.max_concurrency}${h.peak_running ? `<div class="muted small">peak ${h.peak_running}</div>` : ""}</span>`,
          `<span class="num">${h.waiting}${h.peak_waiting ? `<div class="muted small">peak ${h.peak_waiting}</div>` : ""}</span>`,
          `<span class="num">${h.calls}${h.deduplicated ? `<div class="muted small">+${h.deduplicated} deduplicated</div>` : ""}</span>`,
          `<span class="num">${h.errors} / ${h.busy_rejections}</span>`, `<span class="num">${h.avg_ms == null ? "—" : h.avg_ms + " ms"}</span>`,
          `<span class="num">${h.avg_wait_ms == null ? "—" : h.avg_wait_ms + " ms"}</span>`,
          Object.entries(h.callers).map(([c, n]) => `<span class="tag">${esc(c)} ${n}</span>`).join("") || `<span class="muted small">—</span>`])).join("")}</tbody></table></div>
        <details class="small" style="margin-top:8px"><summary>How an agent calls a sub-agent</summary><pre>REST   POST /api/hub/{id}
       Authorization: Bearer $POA_AGENT_TOKEN     X-POA-Agent: my-agent
       {"input": {...}, "priority": 0-100, "idempotency_key": "optional"}

MCP    POST /mcp   (tools/list, tools/call; same token)
       {"jsonrpc":"2.0","id":1,"method":"tools/call",
        "params":{"name":"document-parser","arguments":{"filename":"brd.docx","content_base64":"..."}}}

In-process (Python)   pipeline.hub.invoke("redactor", {"text": "..."}, caller="agent:design")</pre></details></section>
      <section class="card"><h2>Layer 1 · Intake: parser sub-agents</h2><p class="muted small">Chosen per file by content first, extension second. ${used.length} of ${s.parsers.length} have parsed documents so far.</p>
        <div class="table-wrap"><table><thead><tr><th>Sub-agent</th><th>Formats</th><th>What it does</th><th class="num">Documents</th><th class="num">Pass / warn / fail</th><th class="num">Avg coverage</th></tr></thead><tbody>
        ${s.parsers.map((p) => row([`<strong>${esc(p.name)}</strong><div class="mono small muted">${esc(p.id)}</div>`, p.extensions.map((x) => `<span class="tag">${esc(x)}</span>`).join("") || `<span class="muted small">by content</span>`,
          `<span class="small">${esc(p.does)}</span>`, `<span class="num">${p.documents}</span>`, `<span class="num">${p.pass} / ${p.warn} / ${p.fail}</span>`, `<span class="num">${pct(p.avg_coverage)}</span>`])).join("")}</tbody></table></div></section>
      <div class="grid two" style="margin-top:14px">${s.verifiers.map((v) => `<section class="card"><h2>${esc(v.name)} ${badge("VERIFIED", "verifier")}</h2><p class="small">${esc(v.does)}</p><p class="muted small">Checks: ${esc(v.verifies)}</p>
        <div class="grid kpis">${(v.id === "parse-verifier" ? [["Documents", v.documents], ["Passed", v.pass], ["Warnings", v.warn], ["Failed", v.fail]] :
          [["Quote fixes", v.quote_corrections], ["Possibly missed", v.possibly_missed], ["Injection blocked", v.injection_blocked]])
          .map(([l, n]) => `<div class="card kpi"><div class="label">${l}</div><div class="value">${n}</div></div>`).join("")}</div></section>`).join("")}</div>
      <section class="card" style="margin-top:14px" id="bench"><div class="iv-head"><div><h2>Parsing benchmark</h2>
        <p class="muted small">${PARSING_BENCH_HELP}</p></div><button type="button" id="run-bench">Run benchmark</button></div><div id="bench-out"></div></section>
      <section class="card" style="margin-top:14px"><h2>Layer 2 · Analysis: model sub-agents</h2><div class="table-wrap"><table><thead><tr><th>Sub-agent</th><th>What it does</th><th>Checked by</th><th>Usage</th></tr></thead><tbody>
        ${s.models.map((m) => row([`<strong>${esc(m.name)}</strong><div class="mono small muted">${esc(m.id)}</div>`, `<span class="small">${esc(m.does)}</span>`, `<span class="small">${esc(m.checked_by)}</span>`, modelStats(m)])).join("")}</tbody></table></div></section>
      <section class="card" style="margin-top:14px"><h2>Layer 3 · Delivery</h2><div class="table-wrap"><table><thead><tr><th>Sub-agent</th><th>What it does</th><th>Checked by</th><th>Record</th></tr></thead><tbody>
        ${s.delivery.map((m) => row([`<strong>${esc(m.name)}</strong><div class="mono small muted">${esc(m.id)}</div>`, `<span class="small">${esc(m.does)}</span>`, `<span class="small">${esc(m.checked_by)}</span>`,
          m.verdicts ? Object.entries(m.verdicts).map(([k, n]) => `${badge(k)} ${n}`).join(" ") || `<span class="muted small">no results yet</span>` : `<span class="muted small">deterministic</span>`])).join("")}</tbody></table></div></section>
      ${(s.requester || []).length ? `<section class="card" style="margin-top:14px"><h2>Layer 4 · Requester liaison</h2><p class="muted small">Talks to other teams' users and agents through the requester API: questions out, answers and requests in.</p>
        <div class="table-wrap"><table><thead><tr><th>Sub-agent</th><th>What it does</th><th>Checked by</th><th>Record</th></tr></thead><tbody>
        ${s.requester.map((m) => row([`<strong>${esc(m.name || m.id)}</strong><div class="mono small muted">${esc(m.id)}</div>`, `<span class="small">${esc(m.does || "")}</span>`,
          `<span class="small">${esc(m.checked_by || "—")}</span>`, Object.entries(m).filter(([k, v]) => typeof v === "number").map(([k, v]) => stat(v, esc(k.replaceAll("_", " ")))).join(" · ") || `<span class="muted small">—</span>`])).join("")}</tbody></table></div></section>` : ""}`;
    const showBench = (b) => { $("#bench-out").innerHTML = `<p><strong>${b.passed} / ${b.cases}</strong> cases passed · ${b.checks_passed} / ${b.checks} checks · ${b.parsers_covered.length} parser sub-agents covered</p>
      <div class="table-wrap"><table><thead><tr><th>Case</th><th>File as uploaded</th><th>Damage</th><th>Parser</th><th>Verdict</th><th class="num">Coverage</th><th>Result</th></tr></thead><tbody>
      ${b.results.map((r) => `<tr><td class="mono small">${esc(r.id)}</td><td class="small">${esc(r.file)}</td><td class="small">${esc(r.transform && r.transform !== "none" ? r.transform : "—")}</td>
        <td><span class="tag">${esc(r.parser || "—")}</span></td><td>${r.verdict ? badge(r.verdict) : "—"}</td><td class="num">${pct(r.coverage)}</td>
        <td>${r.passed ? badge("PASS") : `${badge("FAIL")}<div class="small">${r.checks.filter((c) => !c.ok).map((c) => esc(c.check + ": " + c.detail)).join("<br>")}</div>`}</td></tr>`).join("")}</tbody></table></div>`; };
    if (subagentsPage.bench) showBench(subagentsPage.bench);
    $("#run-bench").onclick = async (e) => { e.target.disabled = true; e.target.textContent = "Running…";
      try { subagentsPage.bench = await api("/api/evals/parsing"); showBench(subagentsPage.bench); } catch (err) { toast(err.message); }
      finally { e.target.disabled = false; e.target.textContent = "Run benchmark"; } };
    if (!quiet) autoRefresh(subagentsPage, 10000);
  }
  const PARSING_BENCH_HELP = "Deterministic, no model: sample files in every format, plus damaged copies (UTF-16, Windows-1252, Windows line endings, byte-order mark, wrong or missing extension). Each must reach the right parser, pass the verifier, keep 98%+ of its words and keep key requirement sentences whole in one segment.";
  setRoute(/^#\/subagents$/, subagentsPage, "subagents");

  async function inboxPage(quiet) {
    const m = await api("/api/mail");
    const on = (b, label, how) => `<div class="card kpi"><div class="label">${label}</div><div class="value small">${b ? badge("ACTIVE", "on") : badge("", "off")}</div><div class="muted small">${how}</div></div>`;
    $("#app").innerHTML = `<div class="page-head"><div><h1>Inbox</h1><div class="muted">Requirements that arrive by e-mail. The e-mail triage sub-agent decides what each message is: a new request becomes a run (body and every attachment go through the parser sub-agents), a reply on a run's thread answers its questions or changes it, and noise is ignored. Every e-mail is processed exactly once.</div></div>
      <div class="actions"><button id="poll" ${m.imap ? "" : "disabled"}>Check mailbox now</button></div></div>
      <div class="grid kpis">${on(m.imap, "Mailbox polling (IMAP)", "POA_IMAP_HOST / USER / PASSWORD")}${on(m.webhook, "Inbound webhook", "POST /api/inbound/email · POA_INBOUND_EMAIL_TOKEN")}
        ${on(m.smtp_replies, "Replies in the thread", "POA_SMTP_HOST / FROM")}<div class="card kpi"><div class="label">Allowed senders</div><div class="value small">${esc(m.allowed_senders || "everyone")}</div><div class="muted small">POA_EMAIL_ALLOWED_SENDERS</div></div></div>
      <section class="card" style="margin-top:14px"><div class="table-wrap"><table><thead><tr><th>Received</th><th>From</th><th>Subject</th><th>Outcome</th><th>Triage</th><th>Run</th><th></th></tr></thead><tbody>
      ${m.messages.map((x) => `<tr><td class="small">${fmtTime(x.received_at)}</td><td class="small">${esc(x.sender)}</td><td>${esc(x.subject)}<div class="muted small">${esc(x.detail)}</div></td>
        <td>${badge(x.status)}</td><td><span class="tag">${esc((x.kind || "—").replaceAll("_", " "))}</span></td>
        <td>${x.run_id ? `<a href="#/runs/${esc(x.run_id)}" class="mono small">${esc(x.run_id)}</a>` : "—"}</td>
        <td>${x.status === "held" ? `<button class="small" data-release="${esc(x.message_id)}">Start run</button>` : ""}</td></tr>`).join("") ||
        `<tr><td colspan="7" class="empty">No e-mail yet. Forward requirements to the connected mailbox, or point your mail provider's inbound webhook at /api/inbound/email.</td></tr>`}</tbody></table></div></section>`;
    $("#poll").onclick = async (e) => { e.target.disabled = true; try { const r = await post("/api/inbound/email/poll"); toast(`${(r.processed || []).length} new message(s)`); inboxPage(true); } catch (err) { toast(err.message); } finally { e.target.disabled = false; } };
    $("#app").querySelectorAll("[data-release]").forEach((b) => (b.onclick = async () => {
      try { const r = await post("/api/mail/release", { message_id: b.dataset.release }); toast(`Run ${r.run_id} started`); location.hash = `#/runs/${r.run_id}`; } catch (err) { toast(err.message); } }));
    if (!quiet) autoRefresh(inboxPage, 15000);
  }
  setRoute(/^#\/inbox$/, inboxPage, "inbox");

  loadEnv().then(() => {             // re-render pages that need ENV, but never over the login screen
    if (!(ENV.auth && !ENV.user) && ["#/new", "#/subagents", "#/inbox"].includes(location.hash)) render();
  });
})();
