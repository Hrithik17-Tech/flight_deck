/* POA design review workspace (UI/UX Design Agent): preview canvas, design summary, version history and comparison,
   change requests, approval of one exact version. Extends app.js globals (loaded after app.js and intake.js).
   Previews run in <iframe sandbox="allow-scripts"> (no allow-same-origin) and are served with a no-network CSP. */
"use strict";

(function () {
  const VIEWPORTS = { desktop: [1280, "Desktop"], tablet: [768, "Tablet"], mobile: [390, "Mobile"] };
  const SCOPES = [["auto", "Let the designer decide"], ["POLISH", "Polish only (spacing, type, colour)"], ["COMPONENT", "Change a component"],
    ["WORKFLOW", "Change the workflow"], ["REDESIGN", "Redesign this feature"]];
  const VSTATUS = { IN_REVIEW: ["warning", "◷", "In review"], APPROVED: ["good", "✓", "Approved"], CHANGES_REQUESTED: ["", "↻", "Changes requested"],
    SUPERSEDED: ["", "–", "Superseded"], CHECKS_FAILED: ["critical", "✕", "Checks failed"], REJECTED: ["critical", "✕", "Rejected"] };
  const APPROACH = { REUSE: "good", EXTEND: "info", NEW: "warning", REDESIGN: "serious" };
  const ui = { sel: {}, vp: {}, compare: {}, state: {} };   // per design task: version, viewport, compared pair, preview state
  let cache = { rid: null, data: [] };
  const vbadge = (s) => { const [c, i, l] = VSTATUS[s] || ["", "•", s]; return `<span class="badge ${c}" data-icon="${i}">${esc(l)}</span>`; };
  const list = (title, xs, cls = "tight") => xs?.length ? `<h3>${esc(title)}</h3><ul class="${cls}">${xs.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : "";

  function frame(task, v, vpKey, label) {
    const [w] = VIEWPORTS[vpKey];
    return `<div class="dz-frame" data-width="${w}" data-task="${esc(task.task_key)}"><iframe data-key="pv-${esc(task.task_key)}-${v.version}-${label || "main"}" sandbox="allow-scripts" referrerpolicy="no-referrer"
      loading="lazy" title="Design preview ${esc(task.task_key)} v${v.version} (${esc(VIEWPORTS[vpKey][1])}, simulated data)" src="${esc(v.preview_url)}" style="width:${w}px;height:820px"></iframe></div>`;
  }
  const ZOOM = typeof CSS !== "undefined" && CSS.supports("zoom", "0.5");
  function sendState(f, key) {                               // the preview's own bridge shows one data-preview-state
    try { f.contentWindow?.postMessage({ type: "poa:state", state: ui.state[key] || "default" }, "*"); } catch { /* not loaded */ }
  }
  function fit() {                                       // scale each preview to its column without changing its layout width
    $$(".dz-frame").forEach((box) => {
      const w = +box.dataset.width, f = $("iframe", box); if (!f) return;
      const s = Math.min(1, box.clientWidth / w);
      // zoom (not transform): native popups such as <select> lists then open where the control is
      if (ZOOM) { f.style.zoom = s; f.style.transform = ""; } else { f.style.transform = `scale(${s})`; f.style.transformOrigin = "0 0"; }
      box.style.height = `${820 * s}px`;
      if (!f.dataset.bridged) { f.dataset.bridged = "1"; f.addEventListener("load", () => sendState(f, box.dataset.task)); }
    });
  }
  window.addEventListener("resize", () => requestAnimationFrame(fit));

  function checksHtml(v) {
    const icon = { PASS: ["✓", "var(--good-ink)"], FAIL: ["✕", "var(--critical-ink)"], WARN: ["!", "var(--warning-ink)"], NOT_TESTED: ["?", "var(--muted)"] };
    return `<details class="plain" data-key="dz-checks-${v.version}"><summary class="small"><strong>Preview checks</strong> ·
      ${v.checks.filter((c) => c.status === "PASS").length} passed${v.checks.some((c) => c.status === "WARN") ? ` · ${v.checks.filter((c) => c.status === "WARN").length} warning(s)` : ""}${v.checks.some((c) => c.status === "NOT_TESTED") ? " · some not tested" : ""}${v.regenerations ? ` · fixed automatically ${v.regenerations}×` : ""}</summary>
      ${v.checks.map((c) => `<div class="check"><span class="ic" style="color:${icon[c.status][1]}" aria-label="${c.status}">${icon[c.status][0]}</span><span><strong>${esc(c.name.replaceAll("_", " "))}</strong> <span class="muted">${esc(c.detail)}</span></span></div>`).join("")}
      ${v.issues.length ? `<ul class="tight small">${v.issues.map((i) => `<li>${badge(i.severity === "ERROR" ? "FAILED" : i.severity === "WARNING" ? "BLOCKED" : "PLANNED", i.code.toLowerCase().replaceAll("_", " "))} ${esc(i.message)}</li>`).join("")}</ul>` : ""}</details>`;
  }

  function specHtml(v) {
    const s = v.spec, sum = s.summary;
    const locked = new Set(s.locked_decisions);
    const deps = s.dependencies.length ? `<h3>New dependencies</h3><ul class="tight">${s.dependencies.map((x) => `<li><span class="badge warning" data-icon="+">${esc(x.id)}</span> ${esc(x.justification)}</li>`).join("")}</ul>` : "";
    return `<p><strong>${esc(sum.objective)}</strong></p>
      ${v.feedback ? `<blockquote class="small">${esc(v.feedback)}</blockquote>` : ""}
      ${s.changes_from_previous.length ? `<h3>Changes since v${esc(v.parent_version)} · ${esc(s.change_level.toLowerCase())}</h3><ul class="tight">${s.changes_from_previous.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
      ${list("Major changes", sum.major_changes)}
      <h3>Key decisions</h3><ul class="tight">${[...new Set([...sum.key_decisions, ...s.locked_decisions])].map((x) => `<li>${locked.has(x) ? '<span title="locked: kept in every later version" aria-label="locked">🔒</span> ' : ""}${esc(x)}</li>`).join("")}</ul>
      ${list("User workflow", sum.user_workflow, "tight ol")}
      <h3>Components</h3><div class="table-wrap"><table><thead><tr><th>Approach</th><th>Component</th><th>Existing code</th></tr></thead><tbody>
        ${s.components.map((c) => `<tr><td><span class="badge ${APPROACH[c.approach] || ""}" data-icon="•">${esc(c.approach.toLowerCase())}</span></td><td><strong>${esc(c.name)}</strong><div class="muted small">${esc(c.proposed_behavior)}</div></td><td class="mono small">${esc(c.existing_ref || "—")}</td></tr>`).join("")}</tbody></table></div>
      <h3>States</h3><div>${s.states.map((x) => `<span class="tag" title="${esc(x.description)}">${esc(x.name)}</span>`).join("")}</div>
      ${list("Responsive behaviour", s.responsive_behavior)}${deps}${list("Accessibility", s.accessibility)}
      ${s.inspiration.length ? list("Patterns referenced (not copied)", s.inspiration) : ""}
      ${list("What the preview cannot show", s.limitations)}`;
  }

  function diffHtml(a, b) {
    const comp = (v) => Object.fromEntries(v.spec.components.map((c) => [c.name, c]));
    const ca = comp(a), cb = comp(b), rows = [];
    for (const n of new Set([...Object.keys(ca), ...Object.keys(cb)])) {
      if (!ca[n]) rows.push(`<li><span class="badge good" data-icon="+">added</span> ${esc(n)} (${esc(cb[n].approach.toLowerCase())})</li>`);
      else if (!cb[n]) rows.push(`<li><span class="badge critical" data-icon="−">removed</span> ${esc(n)}</li>`);
      else if (JSON.stringify(ca[n]) !== JSON.stringify(cb[n])) rows.push(`<li><span class="badge info" data-icon="~">changed</span> ${esc(n)}: ${esc(cb[n].proposed_behavior)}</li>`);
    }
    const dec = (v) => new Set([...v.spec.summary.key_decisions, ...v.spec.locked_decisions]);
    const da = dec(a), db = dec(b);
    const decRows = [...[...db].filter((x) => !da.has(x)).map((x) => `<li><span class="badge good" data-icon="+">new</span> ${esc(x)}</li>`),
      ...[...da].filter((x) => !db.has(x)).map((x) => `<li><span class="badge critical" data-icon="−">dropped</span> ${esc(x)}${a.spec.locked_decisions.includes(x) ? " <strong>(was locked)</strong>" : ""}</li>`)];
    return `<h3>Components v${a.version} → v${b.version}</h3>${rows.length ? `<ul class="tight">${rows.join("")}</ul>` : `<p class="muted small">No component changes</p>`}
      <h3>Decisions</h3>${decRows.length ? `<ul class="tight">${decRows.join("")}</ul>` : `<p class="muted small">Same decisions</p>`}
      ${b.spec.changes_from_previous.length ? list(`What v${b.version} says it changed`, b.spec.changes_from_previous) : ""}`;
  }

  function taskHtml(task, rid) {
    const vs = task.versions;
    if (!vs.length) return `<section class="card dz-task"><h2>${esc(task.task_key)} ${esc(task.title)}</h2>
      <div class="empty">${task.generating ? "The design agent is preparing the first version…"
        : task.state === "BLOCKED" || task.state === "CANCELLED" ? `This design task is ${esc(task.state.toLowerCase())} — see the Tasks tab.`
        : task.waiting_for?.length ? `Waiting for ${task.waiting_for.map((w) => `${esc(w.key)} (${esc(w.state.toLowerCase())})`).join(", ")} before the design can start.`
        : "Queued: the design agent picks it up on the next step."}</div></section>`;
    const latest = vs[vs.length - 1];
    const n = ui.sel[task.task_key] && vs.some((v) => v.version === ui.sel[task.task_key]) ? ui.sel[task.task_key] : latest.version;
    const v = vs.find((x) => x.version === n), vp = ui.vp[task.task_key] || (innerWidth < 700 ? "mobile" : "desktop");
    const cmp = ui.compare[task.task_key];
    const reviewable = task.awaiting_review && v.version === latest.version;
    const chips = `<div class="dz-versions" role="group" aria-label="Design versions">${vs.map((x) => `<button type="button" class="dz-chip ${x.version === n ? "on" : ""}" aria-pressed="${x.version === n}"
      data-design-act="version" data-key="${esc(task.task_key)}" data-v="${x.version}">v${x.version} ${vbadge(x.status)}</button>`).join("")}
      ${vs.length > 1 ? `<button type="button" class="ghost small" data-design-act="compare" data-key="${esc(task.task_key)}">${cmp ? "Close comparison" : "Compare versions"}</button>` : ""}</div>`;
    const stateSel = v.spec.states.length > 1 ? `<label class="dz-state small"><span>State</span><select data-design-act="state" data-key="${esc(task.task_key)}">${v.spec.states.map((st) =>
      `<option value="${esc(st.name)}" ${st.name === (ui.state[task.task_key] || "default") ? "selected" : ""} title="${esc(st.description)}">${esc(st.name)}</option>`).join("")}</select></label>` : "";
    const vpBar = `<div class="actions dz-vp" role="group" aria-label="Viewport">${stateSel}${Object.entries(VIEWPORTS).map(([k, [w, l]]) => `<button type="button" class="small ${k === vp ? "primary" : ""}" aria-pressed="${k === vp}" data-design-act="viewport" data-key="${esc(task.task_key)}" data-vp="${k}">${l} <span class="muted">${w}</span></button>`).join("")}
      <a class="button small ghost" href="${esc(v.preview_url)}" target="_blank" rel="noopener">Open full size</a></div>`;
    let canvas;
    if (cmp) {
      const [a, b] = cmp.map((k) => vs.find((x) => x.version === k));
      canvas = `<div class="dz-compare"><div><div class="small muted">v${a.version} ${vbadge(a.status)}</div>${frame(task, a, vp, "a")}</div>
        <div><div class="small muted">v${b.version} ${vbadge(b.status)}</div>${frame(task, b, vp, "b")}</div></div>
        <div class="actions small">Compare <select data-design-act="cmp-a" data-key="${esc(task.task_key)}" aria-label="Left version">${vs.map((x) => `<option ${x.version === a.version ? "selected" : ""}>${x.version}</option>`).join("")}</select>
        with <select data-design-act="cmp-b" data-key="${esc(task.task_key)}" aria-label="Right version">${vs.map((x) => `<option ${x.version === b.version ? "selected" : ""}>${x.version}</option>`).join("")}</select></div>
        <div class="card section-gap">${diffHtml(a, b)}</div>`;
    } else {
      canvas = `${frame(task, v, vp)}${checksHtml(v)}`;
    }
    const fbId = `dz-fb-${task.task_key}`;
    const actions = reviewable ? `<div class="zone dz-act"><h3>Request changes to v${v.version}</h3>
        ${field("What should change?", `<textarea id="${fbId}" class="short" maxlength="8000" placeholder="e.g. Move the filters above the table and make the table more compact"></textarea>`, { required: true })}
        <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px">
          ${field("Scope", `<select id="${fbId}-scope">${SCOPES.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join("")}</select>`)}
          ${field("Only change (optional)", `<input id="${fbId}-regions" placeholder="e.g. filter bar, table">`, { help: "Everything else stays as it is." })}</div>
        <div class="actions"><button type="button" data-design-act="feedback" data-key="${esc(task.task_key)}">Request changes</button>
          <span class="muted small">${vs.length} of ${task.max_iterations} versions used</span></div></div>
      <div class="zone dz-act"><h3>Decide</h3><p class="small muted">Approval applies to v${v.version} exactly (preview ${esc(v.preview_sha256.slice(0, 12))}…). Any later change needs a new approval.</p>
        <div class="actions"><button type="button" class="primary" data-design-act="approve" data-key="${esc(task.task_key)}" data-v="${v.version}">Approve v${v.version}</button>
        <button type="button" class="danger" data-design-act="reject" data-key="${esc(task.task_key)}">Reject design…</button></div></div>`
      : task.approved ? `<div class="callout good small"><strong>v${task.approved.version} approved</strong> by ${esc(task.approved.by)} · ${fmtTime(task.approved.at)}. It is the source of truth for the implementation tasks.</div>`
      : task.generating ? `<div class="callout info small" role="status"><strong>Generating v${latest.version + 1}…</strong> The design agent is working on your feedback; the current version stays visible.</div>`
      : !reviewable && task.awaiting_review ? `<p class="small muted">Select the latest version (v${latest.version}) to review it.</p>` : "";
    return `<section class="card dz-task" aria-labelledby="dz-h-${esc(task.task_key)}">
      <div class="page-head" style="margin-bottom:8px"><div><h2 id="dz-h-${esc(task.task_key)}"><span class="mono">${esc(task.task_key)}</span> ${esc(task.title)}</h2>
        <div class="muted small">${esc(task.requirement_keys.join(", "))} · ${badge(task.state)}</div></div>${vpBar}</div>
      ${chips}
      <div class="dz-layout"><div class="dz-canvas">${canvas}</div>
        <aside class="dz-side">${actions}<div class="dz-spec">${specHtml(v)}</div></aside></div></section>`;
  }

  TAB.design = async function (d, rid) {
    cache = { rid, data: await api(`/api/runs/${rid}/designs`) };
    setTimeout(fit, 0);
    if (!cache.data.length) return `<div class="empty">This run has no design tasks.</div>`;
    return `<p class="muted small">Previews run in a sandbox with <strong>simulated data</strong>; they cannot reach POA or any backend. Approve one exact version per design before its UI is built.</p>
      ${cache.data.map((t) => taskHtml(t, rid)).join("")}`;
  };

  const rerender = (rid) => { delete lastData[`run:${rid}:design`]; return runPage(rid, "design", true).then(fit); };
  const baseClick = runClick;
  runClick = async function (e, rid, d) {
    const el = e.target.closest("[data-design-act]");
    if (!el || el.tagName === "SELECT") return baseClick(e, rid, d);
    const act = el.dataset.designAct, key = el.dataset.key;
    const task = cache.data.find((t) => t.task_key === key);
    try {
      if (act === "version") { ui.sel[key] = +el.dataset.v; return rerender(rid); }
      if (act === "viewport") { ui.vp[key] = el.dataset.vp; return rerender(rid); }
      if (act === "compare") {
        const vs = task.versions; ui.compare[key] = ui.compare[key] ? null : [vs[vs.length - 2].version, vs[vs.length - 1].version]; return rerender(rid);
      }
      if (act === "feedback") {
        const id = `dz-fb-${key}`, text = ($("#" + id).value || "").trim();
        if (!text) { toast("Describe the change you want.", "error"); return $("#" + id).focus(); }
        const regions = ($(`#${id}-regions`).value || "").split(",").map((x) => x.trim()).filter(Boolean);
        const r = await busy(el, () => post(`/api/runs/${rid}/designs/${key}/feedback`, { text, scope: $(`#${id}-scope`).value, regions }));
        $("#" + id).value = ""; $(`#${id}-regions`).value = "";
        toast(`Feedback on v${r.feedback_on_version} sent: the design agent is preparing v${r.feedback_on_version + 1}.`);
        return rerender(rid);
      }
      if (act === "approve") {
        const n = +el.dataset.v;
        const v = await ask({ title: `Approve design v${n}?`, lead: "The implementation agents will build exactly this version. A later change needs a new approval.",
          confirm: `Approve v${n}`, fields: [{ name: "reason", label: "Note (optional)", type: "textarea", placeholder: "e.g. Approved for the pilot" }] });
        if (!v) return;
        await post(`/api/runs/${rid}/tasks/${key}/accept`, { reason: v.reason.trim() || `design v${n} approved` });
        toast(`Design v${n} approved — implementation can start.`);
        return rerender(rid);
      }
      if (act === "reject") {
        const v = await ask({ title: "Reject this design?", lead: "The design task is cancelled and the UI work that depends on it is blocked. To try another direction instead, request a redesign.",
          confirm: "Reject design", danger: true, fields: [{ name: "reason", label: "Reason", type: "textarea", required: true }] });
        if (!v) return;
        await post(`/api/runs/${rid}/designs/${key}/reject`, { reason: v.reason });
        toast("Design rejected."); return rerender(rid);
      }
    } catch (err) { toast(err.message, "error"); }
  };
  document.addEventListener("change", (e) => {                 // comparison version pickers
    const el = e.target.closest("select[data-design-act]"); if (!el || !cache.rid) return;
    if (el.dataset.designAct === "state") {                    // switch the preview state without reloading it
      ui.state[el.dataset.key] = el.value;
      $$(`.dz-frame[data-task="${CSS.escape(el.dataset.key)}"] iframe`).forEach((f) => sendState(f, el.dataset.key));
      return;
    }
    const pair = ui.compare[el.dataset.key]; if (!pair) return;
    pair[el.dataset.designAct === "cmp-a" ? 0 : 1] = +el.value; rerender(cache.rid);
  });
})();
