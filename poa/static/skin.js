/* POA themes and the agent-network background. Twilight (default), Daylight network (light), Smoked glass (dark).
   The Theme button in the sidebar cycles them; "Network" turns the animated background off. Loaded after app.js. */
"use strict";

(function () {
  const SKINS = { twilight: ["☾ Twilight", "light"], light: ["☀ Light", "light"], dark: ["● Dark", "dark"] };
  const ORDER = ["twilight", "light", "dark"];
  const RM = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const get = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
  const put = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

  if (!document.querySelector('link[href*="family=Outfit"]')) {
    const l = document.createElement("link"); l.rel = "stylesheet";
    l.href = "https://fonts.googleapis.com/css2?family=Outfit:wght@400;500;600;700&family=DM+Mono:wght@400;500&display=swap";
    document.head.appendChild(l);
  }

  // ------------------------------------------------------------------ themes
  let skin = SKINS[get("poa-skin", "")] ? get("poa-skin", "") : "twilight";
  function apply(next) {
    skin = next;
    const root = document.documentElement;
    root.dataset.skin = skin; root.dataset.theme = SKINS[skin][1];
    put("poa-skin", skin); put("poa-theme", SKINS[skin][1]);
    const b = document.getElementById("theme");
    if (b) { b.textContent = SKINS[skin][0]; b.setAttribute("aria-label", `Theme: ${skin}. Switch to ${ORDER[(ORDER.indexOf(skin) + 1) % 3]}`); }
    net.colors();
  }

  // ------------------------------------------------------------------ the agent network (2D canvas, mission-control style)
  const net = (() => {
    const c = document.createElement("canvas"); c.id = "poa-net"; c.setAttribute("aria-hidden", "true");
    document.body.prepend(c);
    const g = c.getContext("2d");
    let W = 0, H = 0, dpr = 1, nodes = [], pulses = [], col = {}, raf = 0, last = 0, on = get("poa-net", "on") !== "off";
    const mouse = { x: .5, y: .5, sx: .5, sy: .5 };
    addEventListener("pointermove", (e) => { mouse.x = e.clientX / innerWidth; mouse.y = e.clientY / innerHeight; }, { passive: true });
    function size() {
      dpr = Math.min(devicePixelRatio || 1, 1.5); W = innerWidth; H = innerHeight;
      c.width = W * dpr; c.height = H * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const n = Math.max(40, Math.min(130, Math.round(W * H / 15000)));
      nodes = Array.from({ length: n }, () => ({ x: Math.random(), y: Math.random(), z: .35 + Math.random() * .65,
        vx: (Math.random() - .5) * .00012, vy: (Math.random() - .5) * .00012, big: Math.random() < .1 }));
      pulses = [];
    }
    function colors() {
      col = { twilight: { node: "255,196,107", line: "127,224,242", sig: "155,239,255", add: true, a: .9 },
        light: { node: "15,92,119", line: "19,119,150", sig: "212,130,28", add: false, a: .55 },
        dark: { node: "255,181,71", line: "76,201,240", sig: "76,201,240", add: true, a: .9 } }[skin];
      if (!on) { g.clearRect(0, 0, W, H); c.style.display = "none"; } else c.style.display = "block";
      if (RM && on) frame(performance.now(), true);
    }
    const P = (n) => [(n.x + (mouse.sx - .5) * .03 * n.z) * W, (n.y + (mouse.sy - .5) * .03 * n.z) * H];
    function frame(t, once) {
      if (!on) return;
      if (!once && t - last < 33) { raf = requestAnimationFrame(frame); return; }      // about 30 frames a second is enough
      last = t;
      mouse.sx += (mouse.x - mouse.sx) * .05; mouse.sy += (mouse.y - mouse.sy) * .05;
      g.clearRect(0, 0, W, H);
      g.globalCompositeOperation = col.add ? "lighter" : "source-over";
      const pts = nodes.map(P), maxD = Math.min(170, Math.max(110, W / 11));
      for (const n of nodes) { if (!RM) { n.x += n.vx; n.y += n.vy; if (n.x < -.05 || n.x > 1.05) n.vx *= -1; if (n.y < -.05 || n.y > 1.05) n.vy *= -1; } }
      const edges = [];
      g.lineWidth = 1;
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
        const dx = pts[i][0] - pts[j][0], dy = pts[i][1] - pts[j][1], d = Math.hypot(dx, dy);
        if (d < maxD) { edges.push([i, j]); g.strokeStyle = `rgba(${col.line},${(1 - d / maxD) * .32 * col.a * Math.min(nodes[i].z, nodes[j].z)})`;
          g.beginPath(); g.moveTo(pts[i][0], pts[i][1]); g.lineTo(pts[j][0], pts[j][1]); g.stroke(); }
      }
      for (let i = 0; i < pts.length; i++) {
        const n = nodes[i], r = (n.big ? 3.4 : 1.8) * (.6 + n.z * .7), [x, y] = pts[i];
        const grd = g.createRadialGradient(x, y, 0, x, y, r * 4);
        grd.addColorStop(0, `rgba(${col.node},${.95 * col.a})`); grd.addColorStop(.25, `rgba(${col.node},${.5 * col.a})`); grd.addColorStop(1, `rgba(${col.node},0)`);
        g.fillStyle = grd; g.beginPath(); g.arc(x, y, r * 4, 0, 6.283); g.fill();
      }
      if (!RM && edges.length) {
        while (pulses.length < 22) { const [a, b] = edges[(Math.random() * edges.length) | 0]; pulses.push({ a, b, t: 0, v: .006 + Math.random() * .01 }); }
        pulses = pulses.filter((p) => p.t <= 1 && p.a < pts.length && p.b < pts.length);
        for (const p of pulses) {
          p.t += p.v; const x = pts[p.a][0] + (pts[p.b][0] - pts[p.a][0]) * p.t, y = pts[p.a][1] + (pts[p.b][1] - pts[p.a][1]) * p.t;
          const grd = g.createRadialGradient(x, y, 0, x, y, 7);
          grd.addColorStop(0, `rgba(${col.sig},${col.a})`); grd.addColorStop(1, `rgba(${col.sig},0)`);
          g.fillStyle = grd; g.beginPath(); g.arc(x, y, 7, 0, 6.283); g.fill();
        }
      }
      g.globalCompositeOperation = "source-over";
      if (!once && !RM) raf = requestAnimationFrame(frame);
    }
    function start() { cancelAnimationFrame(raf); if (on) raf = requestAnimationFrame(frame); }
    addEventListener("resize", () => { size(); if (RM) frame(0, true); });
    document.addEventListener("visibilitychange", () => (document.hidden ? cancelAnimationFrame(raf) : start()));
    size();
    return { colors, start, toggle() { on = !on; put("poa-net", on ? "on" : "off"); colors(); start(); return on; }, get on() { return on; } };
  })();

  // ------------------------------------------------------------------ sidebar controls
  const themeBtn = document.getElementById("theme");
  if (themeBtn) {
    const row = document.createElement("div"); row.className = "skin-row";
    themeBtn.replaceWith(row);
    const b = themeBtn.cloneNode(false); b.id = "theme"; b.removeAttribute("aria-pressed");      // drop app.js's two-way toggle
    b.onclick = () => apply(ORDER[(ORDER.indexOf(skin) + 1) % 3]);
    const n = document.createElement("button"); n.type = "button"; n.className = "ghost"; n.id = "net-toggle";
    const label = () => { n.textContent = net.on ? "Network on" : "Network off"; n.setAttribute("aria-pressed", String(net.on)); };
    n.onclick = () => { net.toggle(); label(); };
    row.append(b, n); label();
  }
  apply(skin);
  net.start();
})();
