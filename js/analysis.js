/** Utilization section of analysis.html: summary cards and tables from data/detail.json. */
(function () {
  "use strict";
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const nf = (v, d = 0) => { const n = num(v); return n === null ? "n/a" : n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }); };
  const BADGE = { "Over-utilized": "b-over", "Near limit": "b-near", "Low pressure": "b-low", "Under-utilized": "b-under", "No CAT mapped": "b-none", "Urban": "b-urban" };
  const ORDER = ["Over-utilized", "Near limit", "Low pressure", "Under-utilized", "Urban", "No CAT mapped"];
  const badge = (c) => `<span class="badge ${BADGE[c] || "b-none"}">${esc(c)}</span>`;

  function render(d) {
    document.querySelectorAll("[data-meta]").forEach((el) => {
      const v = d.meta[el.dataset.meta];
      if (v !== undefined) el.textContent = v;
    });
    const dist = Object.entries(d.districts);
    const counts = {};
    dist.forEach(([, v]) => { counts[v.util.class] = (counts[v.util.class] || 0) + 1; });
    const names = (c) => dist.filter(([, v]) => v.util.class === c).map(([n]) => n).join(", ");
    const sum = document.getElementById("util-summary");
    if (sum) {
      sum.innerHTML = ORDER.filter((c) => counts[c]).map((c) => `
        <div class="sum-card">${badge(c)}<div class="n">${counts[c]}</div><div class="who">${esc(names(c))}</div></div>`).join("");
    }
    const dt = document.querySelector("#util-district-table tbody");
    if (dt) {
      dt.innerHTML = dist.slice().sort((a, b) => (b[1].water.stress ?? -1) - (a[1].water.stress ?? -1)).map(([n, v]) => `
        <tr class="click-row" tabindex="0" data-district="${esc(n)}">
          <td>${esc(n)}</td><td>${badge(v.util.class)}</td>
          <td class="num">${nf(v.water.stress, 2)}</td><td class="num">${nf(v.util.crop_share_pct, 1)}</td>
          <td class="num">${nf(v.water.gw_mm3, 0)}</td><td class="num">${nf(v.water.demand_mm3, 0)}</td>
          <td class="num">${nf(v.util.open_in_headroom_km2, 0)}</td>
          <td>${v.util.wc_mismatch ? '<span class="flag">check data</span>' : ""}</td></tr>`).join("");
    }
    const bt = document.querySelector("#util-basin-table tbody");
    if (bt) {
      bt.innerHTML = Object.entries(d.basins).sort((a, b) => (b[1].stress ?? -1) - (a[1].stress ?? -1)).map(([n, v]) => `
        <tr class="click-row" tabindex="0" data-basin="${esc(n)}">
          <td>${esc(n)}</td><td>${badge(v.class)}</td>
          <td class="num">${nf(v.stress, 2)}</td><td class="num">${nf(v.crop_share_pct, 1)}</td>
          <td class="num">${nf(v.gw_mm3, 0)}</td><td class="num">${nf(v.demand_mm3, 0)}</td>
          <td class="num">${nf(v.area_km2, 0)}</td></tr>`).join("");
    }
    document.querySelectorAll("tr.click-row").forEach((tr) => {
      const go = () => {
        const dn = tr.dataset.district, bn = tr.dataset.basin;
        window.location.href = "index.html#" + (dn ? "district=" + encodeURIComponent(dn) : "basin=" + encodeURIComponent(bn));
      };
      tr.addEventListener("click", go);
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    });
  }

  function setMode(m) {
    document.body.dataset.mode = m;
    document.querySelectorAll(".mode-btn").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === m)));
    try { localStorage.setItem("analysisMode", m); } catch (e) { /* ignore */ }
    window.dispatchEvent(new Event("resize")); // let charts re-measure after being shown
  }

  // Hover / focus tooltips for table headers (th[data-tip])
  function initHeaderTips() {
    const tip = document.createElement("div");
    tip.className = "th-tip"; tip.setAttribute("role", "tooltip"); tip.hidden = true;
    document.body.appendChild(tip);
    const show = (th) => {
      tip.textContent = th.dataset.tip; tip.hidden = false;
      const r = th.getBoundingClientRect(), w = tip.offsetWidth;
      tip.style.left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 8)) + "px";
      tip.style.top = r.bottom + 6 + "px";
    };
    document.querySelectorAll("th[data-tip]").forEach((th) => {
      th.addEventListener("mouseenter", () => show(th));
      th.addEventListener("focus", () => show(th));
      th.addEventListener("mouseleave", () => { tip.hidden = true; });
      th.addEventListener("blur", () => { tip.hidden = true; });
    });
    window.addEventListener("scroll", () => { tip.hidden = true; }, { passive: true });
  }

  document.addEventListener("DOMContentLoaded", () => {
    initHeaderTips();
    let m = "easy"; try { m = localStorage.getItem("analysisMode") || "easy"; } catch (e) { /* ignore */ }
    setMode(m);
    document.querySelectorAll(".mode-btn").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
    fetch("data/detail.json").then((r) => { if (!r.ok) throw new Error("detail.json " + r.status); return r.json(); })
      .then(render).catch((e) => {
        console.error(e);
        const b = document.getElementById("status-banner");
        if (b) { b.textContent = "Could not load data/detail.json. Serve this folder with python -m http.server."; b.hidden = false; }
      });
  });
})();
