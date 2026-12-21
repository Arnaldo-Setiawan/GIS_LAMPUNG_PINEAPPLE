/**
 * Full-screen map page: click a district (or basin) to open a detail sheet.
 * Data: data/districts.geojson, data/cat.geojson, data/detail.json, data/hotspot_grid.geojson
 */
(function () {
  "use strict";

  const FILES = { districts: "data/districts.geojson", cat: "data/cat.geojson", detail: "data/detail.json", grid: "data/hotspot_grid.geojson" };
  const CLASS_COLOR = { "Over-utilized": "#c0392b", "Near limit": "#e69f00", "Low pressure": "#7fb77e", "Under-utilized": "#2e86c1", "No CAT mapped": "#bdbdbd", "Urban": "#8e7cc3" };
  const CLASS_BADGE = { "Over-utilized": "b-over", "Near limit": "b-near", "Low pressure": "b-low", "Under-utilized": "b-under", "No CAT mapped": "b-none", "Urban": "b-urban" };
  const CLASS_ORDER = ["Over-utilized", "Near limit", "Low pressure", "Under-utilized", "Urban", "No CAT mapped"];
  const LAND = [["tree", "Tree cover", "#2e7d32"], ["crop", "Cropland", "#e0a458"], ["open", "Grass / shrub / bare", "#c9d27a"], ["built", "Built-up", "#8d6e63"], ["other", "Water / wetland / other", "#4fa3d1"]];
  const GRID = { 1: ["Low pressure / forest", "#d9ead3"], 2: ["Near limit", "#e69f00"], 3: ["Over-utilized", "#c0392b"], 4: ["Headroom + open land", "#2e86c1"] };
  const CAT_STYLE = {
    cross: { fillColor: "#0284c7", color: "#0c4a6e", dashArray: "6 3", weight: 1.8 },
    prov: { fillColor: "#6d28d9", color: "#4c1d95", dashArray: "2 4", weight: 1.8 },
    local: { fillColor: "#0d9488", color: "#115e59", dashArray: null, weight: 1.5 },
  };
  const YLORBR = ["#ffffd4", "#fed98e", "#fe9929", "#d95f0e", "#993404"];
  const YLGN = ["#ffffcc", "#c2e699", "#78c679", "#31a354", "#006837"];
  const STEP_COLORS = ["#7fb77e", "#f3c969", "#e0745f", "#c0392b"];

  const S = {
    pick: "district",
    filter: new Set(),
    map: null, base: {}, baseKey: "osm", dist: null, cat: null, detail: null, grid: null,
    layers: { dist: null, cat: null, grid: null, hi: null },
    byName: new Map(), catByName: new Map(), metricKey: "util", breaks: {}, selected: null,
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const nf = (v, d = 0) => { const n = num(v); return n === null ? "no data" : n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }); };
  const isMobile = () => window.matchMedia("(max-width: 760px)").matches;
  const D = (name) => (S.detail && S.detail.districts[name]) || null;
  const props = (name) => (S.byName.get(name) ? S.byName.get(name).feature.properties : null);

  function quantileBreaks(values, k = 5) {
    const v = values.map(num).filter((x) => x !== null).sort((a, b) => a - b);
    if (!v.length) return [];
    const out = [];
    for (let i = 0; i <= k; i++) {
      const pos = (i / k) * (v.length - 1), lo = Math.floor(pos), hi = Math.ceil(pos);
      out.push(v[lo] + (v[hi] - v[lo]) * (pos - lo));
    }
    return out;
  }
  function classIndex(val, br) {
    const n = num(val);
    if (n === null || br.length < 2) return -1;
    for (let i = 0; i < br.length - 1; i++) if (i === br.length - 2 || n <= br[i + 1]) return i;
    return br.length - 2;
  }

  const METRICS = {
    util: { label: "Groundwater utilization class", type: "cat", get: (n) => (D(n) ? D(n).util.class : null) },
    stress: { label: "Crop water demand / groundwater potential", type: "step", get: (n) => (D(n) ? D(n).water.stress : null), fmt: (v) => nf(v, 2) },
    crop: { label: "Cropland share of district (WorldCover)", type: "q", pal: YLGN, get: (n) => (D(n) ? D(n).util.crop_share_pct : null), fmt: (v) => nf(v, 1) + " %" },
    paddy: { label: "Paddy harvested area 2025", type: "q", pal: YLORBR, get: (n) => (D(n) ? D(n).paddy.ha : null), fmt: (v) => nf(v, 0) + " ha" },
    horti: { label: "Vegetable harvested area 2025", type: "q", pal: YLORBR, get: (n) => (D(n) ? D(n).horti.ha : null), fmt: (v) => nf(v, 0) + " ha" },
    pine: { label: "Pineapple harvested area (clumps)", type: "q", pal: YLORBR, get: (n) => (props(n) ? props(n).harvested_area : null), fmt: (v) => nf(v, 0) },
    pineprod: { label: "Pineapple productivity (ton/tree)", type: "q", pal: YLORBR, get: (n) => (props(n) ? props(n).productivity : null), fmt: (v) => nf(v, 4) },
  };
  function colorFor(name) {
    const m = METRICS[S.metricKey], v = m.get(name);
    if (v === null || v === undefined) return "#cbd5e1";
    if (m.type === "cat") return CLASS_COLOR[v] || "#cbd5e1";
    if (m.type === "step") { const t = S.detail.meta; return STEP_COLORS[v < 0.2 ? 0 : v < t.near ? 1 : v < t.over ? 2 : 3]; }
    const i = classIndex(v, S.breaks[S.metricKey]);
    return i < 0 ? "#cbd5e1" : m.pal[i];
  }
  function metricText(name) {
    const m = METRICS[S.metricKey], v = m.get(name);
    if (v === null || v === undefined) return "no data";
    return m.type === "cat" ? v : m.fmt(v);
  }

  function initMap() {
    const map = L.map("map", { zoomControl: false, zoomSnap: 0.25, minZoom: 7, maxZoom: 16 });
    L.control.zoom({ position: "bottomright" }).addTo(map);
    S.base.osm = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    });
    S.base.sat = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 18, attribution: "Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics",
    });
    S.base.osm.addTo(map);
    [["catPane", 410], ["gridPane", 420], ["hiPane", 440]].forEach(([n, z]) => { const p = map.createPane(n); p.style.zIndex = z; p.style.pointerEvents = "none"; });
    map.setView([-4.9, 105.0], 8);
    S.map = map;
  }
  function showStatus(msg) { const el = $("status"); el.textContent = msg; el.hidden = false; }

  function buildDistricts() {
    S.layers.dist = L.geoJSON(S.dist, {
      style: districtStyle,
      onEachFeature(f, layer) {
        const name = f.properties.district_name;
        S.byName.set(name, layer);
        layer.bindTooltip(() => `<div class="tt"><strong>${esc(name)}</strong><br>${esc(METRICS[S.metricKey].label)}:<br>${esc(metricText(name))}</div>`, { sticky: true, className: "tt-wrap", direction: "top" });
        layer.on({
          click: (e) => { if (S.pick === "basin") pickBasinAt(e.latlng); else selectDistrict(name); },
          mouseover: () => { if (S.pick === "district" && !isSel("district", name)) layer.setStyle({ weight: 2.5, color: "#111827" }); layer.bringToFront(); },
          mouseout: () => S.layers.dist.resetStyle(layer),
        });
      },
    }).addTo(S.map);
  }
  function districtStyle(f) {
    if (S.basinsOnly) return { fillColor: "#ffffff", fillOpacity: S.baseKey === "sat" ? 0.05 : 0.35, color: "#6b7280", weight: 1, opacity: 0.9 };
    if (S.filter.size) {
      const n = f.properties.district_name, cls = D(n) ? D(n).util.class : null;
      if (!S.filter.has(cls)) return { fillColor: "#e5e7eb", fillOpacity: 0.35, color: "#9ca3af", weight: 0.6, opacity: 0.8 };
      return { fillColor: colorFor(n), fillOpacity: 0.95, color: "#111827", weight: 2, opacity: 1 };
    }
    return { fillColor: colorFor(f.properties.district_name), fillOpacity: S.baseKey === "sat" ? 0.8 : 0.9, color: "#374151", weight: 1.2, opacity: 1 };
  }
  function syncFilterUi() {
    document.querySelectorAll("[data-fclass]").forEach((b) => b.classList.toggle("on", S.filter.has(b.dataset.fclass)));
    const qc = $("q-class");
    qc.value = S.filter.size === 0 ? "" : S.filter.size === 1 ? [...S.filter][0] : "__multi";
    qc.classList.toggle("on", S.filter.size > 0);
    $("q-clear").hidden = !S.filter.size;
    S.layers.dist.setStyle(districtStyle);
    if (S.filter.size) S.layers.dist.eachLayer((l) => { if (S.filter.has((D(l.feature.properties.district_name) || { util: {} }).util.class)) l.bringToFront(); });
  }
  function toggleCat(on) {
    $("toggle-cat").checked = on;
    if (on) { S.layers.cat.addTo(S.map); $("cat-opacity").value = 30; S.layers.cat.setStyle(catStyle); } else S.map.removeLayer(S.layers.cat);
    $("q-basins").classList.toggle("on", on); $("q-basins").setAttribute("aria-pressed", String(on));
    $("q-basins").textContent = on ? "Hide basins" : "Show basins";
    renderLegend();
  }
  function restyle() { S.layers.dist.setStyle(districtStyle); renderLegend(); }
  function catStyle(f) {
    const k = (f.properties.kategori || "").toLowerCase();
    const st = k.includes("provinsi") ? CAT_STYLE.prov : k.includes("lintas") ? CAT_STYLE.cross : CAT_STYLE.local;
    return Object.assign({ fillOpacity: Number($("cat-opacity").value) / 100, opacity: 0.95 }, st);
  }
  function buildCat() {
    S.layers.cat = L.geoJSON(S.cat, { pane: "catPane", interactive: false, style: catStyle, onEachFeature: (f, l) => S.catByName.set(f.properties.NAMOBJ, l) });
    if ($("toggle-cat").checked) S.layers.cat.addTo(S.map);
  }
  function buildGrid() {
    S.layers.grid = L.geoJSON(S.grid, { pane: "gridPane", interactive: false, style: (f) => ({ fillColor: GRID[f.properties.c][1], fillOpacity: 0.8, weight: 0.4, color: "#ffffff", opacity: 0.6 }) });
  }
  function ringHas(ring, x, y) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function polyHas(rings, x, y) { return ringHas(rings[0], x, y) && !rings.slice(1).some((r) => ringHas(r, x, y)); }
  function basinsAt(ll) {
    const hits = [];
    S.cat.features.forEach((f) => {
      const g = f.geometry; if (!g) return;
      const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
      if (polys.some((p) => polyHas(p, ll.lng, ll.lat))) hits.push(f.properties.NAMOBJ);
    });
    return hits.sort((a, b) => (S.catByName.get(a).feature.properties.luas || 0) - (S.catByName.get(b).feature.properties.luas || 0));
  }
  function pickBasinAt(ll) {
    const hits = basinsAt(ll);
    if (!hits.length) { showStatus("No mapped groundwater basin (CAT) at this point."); clearTimeout(S.stTimer); S.stTimer = setTimeout(() => { $("status").hidden = true; }, 2500); return; }
    S.hits = hits;
    selectBasin(hits[0], { fit: false });
  }
  function setBasinsOnly(on) {
    S.basinsOnly = on;
    $("q-only").classList.toggle("on", on); $("q-only").setAttribute("aria-pressed", String(on));
    if (on) { toggleCat(true); $("cat-opacity").value = 45; S.layers.cat.setStyle(catStyle); const r = document.querySelector('input[name="pick"][value="basin"]'); r.checked = true; setPick("basin"); }
    S.layers.dist.setStyle(districtStyle);
    renderLegend();
  }
  function setPick(m) {
    S.pick = m;
    if (m === "basin" && !$("toggle-cat").checked) toggleCat(true);
    S.map.getContainer().style.cursor = m === "basin" ? "crosshair" : "";
    S.layers.dist.setStyle(districtStyle);
  }
  function isSel(type, name) { return S.selected && S.selected.type === type && S.selected.name === name; }
  function setHighlight(geom, kind) {
    if (S.layers.hi) { S.map.removeLayer(S.layers.hi); S.layers.hi = null; }
    if (!geom) return;
    S.layers.hi = L.geoJSON(geom, {
      pane: "hiPane", interactive: false,
      style: kind === "basin" ? { color: "#0c4a6e", weight: 4, fillColor: "#0284c7", fillOpacity: 0.3, dashArray: "8 4" } : { color: "#111827", weight: 3.5, fill: false },
    }).addTo(S.map);
  }

  function fitTo(bounds) {
    const left = !isMobile() ? 420 : 20, bottom = isMobile() ? Math.round(window.innerHeight * 0.62) : 20;
    S.map.fitBounds(bounds, { paddingTopLeft: [left, 70], paddingBottomRight: [20, bottom], maxZoom: 11 });
  }
  function openSheet() { $("detail").hidden = false; requestAnimationFrame(() => $("detail").classList.add("open")); document.body.classList.add("sheet-open"); $("detail").scrollTop = 0; }
  function closeSheet() {
    S.selected = null;
    $("detail").classList.remove("open"); document.body.classList.remove("sheet-open");
    setTimeout(() => { if (!S.selected) $("detail").hidden = true; }, 260);
    setHighlight(null); S.layers.dist.setStyle(districtStyle);
    history.replaceState(null, "", location.pathname + location.search);
    S.map.fitBounds(S.layers.dist.getBounds(), { padding: [30, 30] });
  }
  function selectDistrict(name, opt = {}) {
    const layer = S.byName.get(name);
    if (!layer) return;
    S.selected = { type: "district", name }; S.hits = null;
    S.layers.dist.setStyle(districtStyle);
    setHighlight(layer.feature, "district");
    $("detail-body").innerHTML = districtHtml(name);
    bindDetail(); openSheet();
    if (opt.fit !== false) fitTo(layer.getBounds());
    history.replaceState(null, "", "#district=" + encodeURIComponent(name));
  }
  function selectBasin(name, opt = {}) {
    const layer = S.catByName.get(name);
    if (!layer) return;
    S.selected = { type: "basin", name };
    if (!S.map.hasLayer(S.layers.cat)) { $("toggle-cat").checked = true; S.layers.cat.addTo(S.map); renderLegend(); }
    setHighlight(layer.feature, "basin");
    $("detail-body").innerHTML = basinHtml(name);
    bindDetail(); openSheet();
    if (opt.fit !== false) fitTo(layer.getBounds());
    history.replaceState(null, "", "#basin=" + encodeURIComponent(name));
  }
  function bindDetail() {
    $("detail-body").querySelectorAll("[data-district]").forEach((b) => b.addEventListener("click", () => selectDistrict(b.dataset.district)));
    $("detail-body").querySelectorAll("[data-basin]").forEach((b) => b.addEventListener("click", () => selectBasin(b.dataset.basin)));
  }

  function gauge(stress) {
    if (stress === null || stress === undefined) return "";
    const max = 1.2, pos = Math.min(stress, max) / max * 100, t = S.detail.meta;
    return `<div class="gauge" role="img" aria-label="Stress ratio ${nf(stress, 2)} on a scale from 0 to ${max}">
      <div class="mark" style="left:${pos}%"><b>${nf(stress, 2)}</b></div>
      <span class="tick" style="left:${t.near / max * 100}%">${t.near}</span>
      <span class="tick" style="left:${t.over / max * 100}%">${t.over}</span>
      <span class="tick" style="left:0">0</span><span class="tick" style="left:100%">${stress > max ? "&ge;1.2" : "1.2"}</span></div>`;
  }
  function sparkline(hist) {
    const years = Object.keys(hist || {}).sort();
    const pts = years.map((y) => [Number(y), num(hist[y])]).filter((p) => p[1] !== null);
    if (pts.length < 2) return "";
    const W = 300, H = 56, pl = 4, pr = 4, pt = 8, pb = 16;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y1 = Math.max(...ys) || 1;
    const sx = (x) => pl + ((x - x0) / (x1 - x0 || 1)) * (W - pl - pr);
    const sy = (y) => pt + (1 - y / y1) * (H - pt - pb);
    const path = pts.map((p, i) => (i ? "L" : "M") + sx(p[0]).toFixed(1) + " " + sy(p[1]).toFixed(1)).join(" ");
    const last = pts[pts.length - 1];
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" role="img" aria-label="Pineapple harvested area ${x0} to ${x1}">
      <path d="${path}" fill="none" stroke="#d95f0e" stroke-width="2"/>
      <circle cx="${sx(last[0]).toFixed(1)}" cy="${sy(last[1]).toFixed(1)}" r="3" fill="#993404"/>
      <text x="${pl}" y="${H - 3}">${x0}</text><text x="${W - pr}" y="${H - 3}" text-anchor="end">${x1}</text></svg>`;
  }
  function verdict(name) {
    const d = D(name), u = d.util, w = d.water, t = S.detail.meta;
    const pct = w.stress === null ? null : Math.round(w.stress * 100);
    let txt;
    switch (u.class) {
      case "Over-utilized":
        txt = `Estimated crop water demand is about <strong>${pct}%</strong> of the groundwater potential of the basins under this district (ratio ${nf(w.stress, 2)}), above the ${t.over} screening threshold. A pressure hotspot, not measured extraction.`; break;
      case "Near limit":
        txt = `Estimated crop water demand is about <strong>${pct}%</strong> of the groundwater potential (ratio ${nf(w.stress, 2)}), between the ${t.near} and ${t.over} thresholds. Limited spare capacity if cropping expands.`;
        if (u.open_in_headroom_km2 > 20) txt += ` Some <strong>${nf(u.open_in_headroom_km2, 0)} km&sup2;</strong> of open land sits in grid cells that still have headroom (turn on the hotspot grid).`;
        break;
      case "Low pressure":
        txt = `Demand is only about <strong>${pct}%</strong> of groundwater potential (ratio ${nf(w.stress, 2)}) even though cropland already covers ${nf(u.crop_share_pct, 1)}% of the district.`; break;
      case "Under-utilized":
        txt = `Groundwater headroom is large: demand is about <strong>${pct}%</strong> of potential (ratio ${nf(w.stress, 2)}) and cropland covers just ${nf(u.crop_share_pct, 1)}% of the district. `
          + (u.open_km2 >= 40 ? `${nf(u.open_km2, 0)} km&sup2; of grass, shrub or bare land is mapped here.` : `Little non-forest open land remains (${nf(u.open_km2, 0)} km&sup2;), so more cropping would mean converting forest or tree-crop land.`);
        break;
      case "Urban":
        txt = `Mostly built-up (${nf(u.built_pct, 0)}% of the district), so the cropland-versus-groundwater comparison is not meaningful here.`; break;
      default:
        txt = `Almost none of this district's cropland lies over a mapped groundwater basin (CAT), so it cannot be compared with basin potential. Irrigation likely relies on rivers, swamps and rainfall.`;
    }
    let html = `<div class="verdict">${txt}</div>`;
    if (u.wc_mismatch) html += `<div class="verdict warn"><strong>Data check:</strong> harvested area in the statistics is ${nf(u.intensity, 2)}&times; the WorldCover cropland area, which usually means gardens or tree crops are mapped as tree cover. Treat these numbers with care.</div>`;
    return html;
  }
  function districtHtml(name) {
    const d = D(name), p = props(name);
    if (!d || !p) return `<div class="d-head"><h2>${esc(name)}</h2><p class="d-sub">No detail data.</p></div>`;
    const u = d.util, w = d.water;
    const landTotal = Object.values(d.land).reduce((a, b) => a + (b || 0), 0) || 1;
    const stack = LAND.map(([k, l, c]) => `<span title="${l}: ${nf(d.land[k], 0)} km2" style="width:${((d.land[k] || 0) / landTotal * 100).toFixed(2)}%;background:${c}"></span>`).join("");
    const legend = LAND.map(([k, l, c]) => `<div><i style="background:${c}"></i>${l}: <strong>${nf(d.land[k], 0)}</strong> km&sup2;</div>`).join("");
    const basins = (p.basins || []).slice().sort((a, b) => b.overlap_km2 - a.overlap_km2)
      .map((b) => `<button type="button" class="chip" data-basin="${esc(b.name)}">${esc(b.name.replace("CAT ", ""))} <small>${nf(b.share_pct, 0)}%</small></button>`).join("");
    const topH = d.horti.top.map(([n, v]) => `<li>${esc(n)} <small>${nf(v, 0)} ha</small></li>`).join("");
    const topP = d.plantation.top.map(([n, v]) => `<li>${esc(n)} <small>${nf(v, 0)} t</small></li>`).join("");
    return `
      <div class="d-head">
        <h2>${esc(name)}</h2>
        <p class="d-sub">${nf(p.district_area_km2 || d.area_km2, 0)} km&sup2; &middot; ${nf(p.basin_count, 0)} groundwater basin${p.basin_count === 1 ? "" : "s"} &middot; ${nf(u.crop_share_pct, 1)}% cropland</p>
        <span class="badge ${CLASS_BADGE[u.class] || "b-none"}">${esc(u.class)}</span>
      </div>
      ${verdict(name)}
      <div class="tiles">
        <div class="tile"><div class="k">Water stress ratio</div><div class="v">${w.stress === null ? "n/a" : nf(w.stress, 2)}</div></div>
        <div class="tile"><div class="k">Cropland share</div><div class="v">${nf(u.crop_share_pct, 1)}<span class="u"> %</span></div></div>
        <div class="tile"><div class="k">Groundwater potential</div><div class="v">${nf(w.gw_mm3, 0)}<span class="u"> Mm&sup3;/yr</span></div></div>
        <div class="tile"><div class="k">Crop water demand</div><div class="v">${nf(w.demand_mm3, 0)}<span class="u"> Mm&sup3;/yr</span></div></div>
      </div>
      ${w.stress === null ? "" : `<div class="d-sec" style="margin-top:0;border-top:none;padding-top:0">${gauge(w.stress)}</div>`}
      <div class="d-sec"><h3>Land cover (ESA WorldCover 2021)</h3>
        <div class="stack" role="img" aria-label="Land cover composition">${stack}</div>
        <div class="mini-legend">${legend}</div></div>
      <div class="d-sec"><h3>Groundwater basins (tap to open)</h3>
        <div class="chip-row">${basins || '<span class="d-sub">No mapped CAT basin overlaps this district.</span>'}</div>
        <div class="kv"><span>Share of district over a CAT</span><span>${nf(p.basin_coverage_share, 1)}%</span></div></div>
      <div class="d-sec"><h3>Pineapple ${nf(p.year, 0)}</h3>
        <div class="kv"><span>Harvested area</span><span>${nf(p.harvested_area, 0)} clumps</span></div>
        <div class="kv"><span>Productivity</span><span>${nf(p.productivity, 4)} ton/tree</span></div>
        ${sparkline(p.history && p.history.harvested_area)}</div>
      <div class="d-sec"><h3>Paddy ${S.detail.meta.crop_year}</h3>
        <div class="kv"><span>Harvested area</span><span>${nf(d.paddy.ha, 0)} ha</span></div>
        <div class="kv"><span>Yield</span><span>${nf(d.paddy.yield_kuha, 1)} ku/ha</span></div>
        <div class="kv"><span>Production</span><span>${nf(d.paddy.prod_t, 0)} t</span></div></div>
      <div class="d-sec"><h3>Vegetables ${S.detail.meta.crop_year}</h3>
        <div class="kv"><span>Total harvested area</span><span>${nf(d.horti.ha, 0)} ha</span></div>
        <ol class="toplist">${topH}</ol></div>
      <div class="d-sec"><h3>Plantation crops ${d.plantation.year}</h3>
        <div class="kv"><span>Total production</span><span>${nf(d.plantation.total_t, 0)} t</span></div>
        <ol class="toplist">${topP}</ol>
        <p class="d-sub">Tree crops are mapped as tree cover and are not in the water-demand estimate.</p></div>
      <p class="d-foot">Open land (grass, shrub, bare): ${nf(u.open_km2, 0)} km&sup2;. How this is calculated: <a href="analysis.html#utilization">analysis page</a>.</p>`;
  }
  function basinHtml(name) {
    const f = S.catByName.get(name).feature.properties, b = S.detail.basins[name] || {};
    const crossed = (f.districts_crossed || []).filter((n) => S.byName.has(n));
    const rows = crossed.map((n) => {
      const ov = ((props(n) || {}).basins || []).find((x) => x.name === name), cls = D(n) ? D(n).util.class : null;
      return { n, km: ov ? ov.overlap_km2 : null, sh: ov ? ov.share_pct : null, cls };
    }).sort((a, b) => (b.km || 0) - (a.km || 0)).map((r) => `
        <button type="button" class="dist-row" data-district="${esc(r.n)}"><span class="sw-dot" style="background:${CLASS_COLOR[r.cls] || "#cbd5e1"}"></span>
          <span class="dn">${esc(r.n)}</span><small>${r.km === null ? "" : nf(r.km, 0) + " km&sup2; &middot; " + nf(r.sh, 0) + "% of district"}</small></button>`).join("");
    const oth = (S.hits || []).filter((x) => x !== name && S.hits.includes(name));
    const others = oth.length ? `<div class="d-sec"><h3>Other basins at the clicked point</h3><div class="chip-row">${oth.map((n) => `<button type="button" class="chip" data-basin="${esc(n)}">${esc(n.replace("CAT ", ""))}</button>`).join("")}</div></div>` : "";
    return `
      <div class="d-head">
        <h2>${esc(name)}</h2>
        <p class="d-sub">${esc(f.kategori || "")} &middot; ${nf(f.luas, 0)} km&sup2;</p>
        <span class="badge ${CLASS_BADGE[b.class] || "b-none"}">${esc(b.class || "no data")}</span>
      </div>
      <div class="verdict">${b.stress === null || b.stress === undefined ? "No utilization estimate for this basin." :
        `Crop water demand over the part of this basin inside Lampung is about <strong>${Math.round(b.stress * 100)}%</strong> of its groundwater potential (ratio ${nf(b.stress, 2)}).`}</div>
      <div class="tiles">
        <div class="tile"><div class="k">Water stress ratio</div><div class="v">${nf(b.stress, 2)}</div></div>
        <div class="tile"><div class="k">Cropland share</div><div class="v">${nf(b.crop_share_pct, 1)}<span class="u"> %</span></div></div>
        <div class="tile"><div class="k">Groundwater potential</div><div class="v">${nf(b.gw_mm3, 0)}<span class="u"> Mm&sup3;/yr</span></div></div>
        <div class="tile"><div class="k">Crop water demand</div><div class="v">${nf(b.demand_mm3, 0)}<span class="u"> Mm&sup3;/yr</span></div></div>
      </div>
      <div class="d-sec" style="margin-top:0;border-top:none;padding-top:0">${gauge(b.stress)}</div>
      <div class="d-sec"><h3>Aquifer data (SIH3)</h3>
        <div class="kv"><span>q1</span><span>${nf(f.q1, 0)}</span></div>
        <div class="kv"><span>q2</span><span>${nf(f.q2, 0)}</span></div>
        <div class="kv"><span>Cropland inside Lampung</span><span>${nf(b.crop_km2, 0)} km&sup2;</span></div>
        <p class="d-sub">q1 and q2 are assumed to be million m&sup3; per year; confirm against the SIH3 metadata.</p></div>
      <div class="d-sec"><h3>Regions on top of this basin</h3>
        ${rows || '<span class="d-sub">No district list.</span>'}
        <p class="d-sub">Tap a region to open it. Overlap is the part of the district that lies over this basin.</p></div>${others}`;
  }

  function renderLegend() {
    const m = METRICS[S.metricKey], t = S.detail.meta;
    let rows = "";
    if (m.type === "cat") {
      const present = new Set(Object.values(S.detail.districts).map((d) => d.util.class));
      rows = CLASS_ORDER.filter((c) => present.has(c)).map((c) => `<div class="legend-row"><span class="sw" style="background:${CLASS_COLOR[c]}"></span>${c}</div>`).join("");
    } else if (m.type === "step") {
      const labels = ["&lt; 0.20 low", `0.20 - ${t.near}`, `${t.near} - ${t.over} near limit`, `&ge; ${t.over} over`];
      rows = labels.map((l, i) => `<div class="legend-row"><span class="sw" style="background:${STEP_COLORS[i]}"></span>${l}</div>`).join("");
    } else {
      const br = S.breaks[S.metricKey];
      for (let i = 0; i < br.length - 1; i++) rows += `<div class="legend-row"><span class="sw" style="background:${m.pal[i]}"></span>${esc(m.fmt(br[i]))} &ndash; ${esc(m.fmt(br[i + 1]))}</div>`;
    }
    rows += `<div class="legend-row"><span class="sw" style="background:#cbd5e1"></span>No data</div>`;
    let extra = "";
    if ($("toggle-cat").checked) extra += `<div class="legend-row"><span class="sw" style="background:rgba(2,132,199,.3);border:1.5px dashed #0c4a6e"></span>Groundwater basin (CAT)</div>`;
    if ($("toggle-grid").checked) extra += `<h4 style="margin-top:8px">Hotspot grid</h4>` + Object.values(GRID).map(([l, c]) => `<div class="legend-row"><span class="sw" style="background:${c}"></span>${l}</div>`).join("");
    if (S.basinsOnly) {
      const sw = (c, d, l) => `<div class="legend-row"><span class="sw" style="background:${c}33;border:2px ${d} ${c}"></span>${l}</div>`;
      $("legend").innerHTML = `<h4>Groundwater basins (CAT)</h4>${sw("#0c4a6e", "dashed", "Crosses province / regency")}${sw("#4c1d95", "dotted", "Provincial")}${sw("#115e59", "solid", "Within one regency")}<div class="legend-row d-sub">Click a basin to see the regions above it.</div>`;
      return;
    }
    $("legend").innerHTML = `<h4>${esc(m.label)}</h4>${rows}${extra}`;
  }

  function bindSearch() {
    const input = $("search-input"), list = $("search-results");
    let items = [], active = -1;
    const all = () => [...Object.keys(S.detail.districts).map((n) => ({ n, kind: "District" })), ...Object.keys(S.detail.basins).map((n) => ({ n, kind: "Basin" }))];
    const render = () => {
      list.innerHTML = items.map((it, i) => `<li role="option" data-i="${i}" class="${i === active ? "active" : ""}"><span>${esc(it.n)}</span><span class="kind">${it.kind}</span></li>`).join("");
      list.hidden = items.length === 0;
    };
    const choose = (it) => { list.hidden = true; input.value = it.n; input.blur(); it.kind === "District" ? selectDistrict(it.n) : selectBasin(it.n); };
    input.addEventListener("input", () => {
      const q = input.value.trim().toLowerCase();
      items = q ? all().filter((it) => it.n.toLowerCase().includes(q)).slice(0, 8) : [];
      active = items.length ? 0 : -1; render();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") { active = Math.min(active + 1, items.length - 1); render(); e.preventDefault(); }
      else if (e.key === "ArrowUp") { active = Math.max(active - 1, 0); render(); e.preventDefault(); }
      else if (e.key === "Enter" && items[active]) choose(items[active]);
      else if (e.key === "Escape") list.hidden = true;
    });
    list.addEventListener("mousedown", (e) => { const li = e.target.closest("li"); if (li) choose(items[Number(li.dataset.i)]); });
    document.addEventListener("click", (e) => { if (!e.target.closest(".top-left")) list.hidden = true; });
  }
  function bindControls() {
    const sel = $("metric-select");
    sel.innerHTML = Object.entries(METRICS).map(([k, m]) => `<option value="${k}">${esc(m.label)}</option>`).join("");
    sel.addEventListener("change", () => { S.metricKey = sel.value; restyle(); });
    $("layers-btn").addEventListener("click", () => { const p = $("layers-panel"), open = p.hidden; p.hidden = !open; $("layers-btn").setAttribute("aria-expanded", String(open)); });
    $("toggle-cat").addEventListener("change", (e) => toggleCat(e.target.checked));
    $("filter-chips").innerHTML = CLASS_ORDER.map((c) => `<button type="button" class="chip" data-fclass="${c}"><span class="sw-dot" style="background:${CLASS_COLOR[c]}"></span>${c}</button>`).join("");
    $("filter-chips").addEventListener("click", (e) => { const b = e.target.closest("[data-fclass]"); if (!b) return; S.filter.has(b.dataset.fclass) ? S.filter.delete(b.dataset.fclass) : S.filter.add(b.dataset.fclass); syncFilterUi(); });
    $("q-class").innerHTML = '<option value="">Highlight: all classes</option><option value="__multi" disabled hidden>Highlight: several</option>' + CLASS_ORDER.map((c) => `<option value="${c}">${c}</option>`).join("");
    $("q-class").addEventListener("change", (e) => { S.filter.clear(); if (e.target.value && e.target.value !== "__multi") S.filter.add(e.target.value); syncFilterUi(); });
    $("q-clear").addEventListener("click", () => { S.filter.clear(); syncFilterUi(); });
    $("q-only").addEventListener("click", () => setBasinsOnly(!S.basinsOnly));
    document.querySelectorAll('input[name="pick"]').forEach((r) => r.addEventListener("change", () => setPick(r.value)));
    $("q-basins").addEventListener("click", () => toggleCat(!$("toggle-cat").checked));
    { const on = $("toggle-cat").checked; $("q-basins").classList.toggle("on", on); $("q-basins").setAttribute("aria-pressed", String(on)); $("q-basins").textContent = on ? "Hide basins" : "Show basins"; }
    $("cat-opacity").addEventListener("input", () => S.layers.cat.setStyle(catStyle));
    $("toggle-grid").addEventListener("change", (e) => { e.target.checked ? S.layers.grid.addTo(S.map) : S.map.removeLayer(S.layers.grid); renderLegend(); });
    document.querySelectorAll('input[name="basemap"]').forEach((r) => r.addEventListener("change", () => {
      S.map.removeLayer(S.base[S.baseKey]); S.baseKey = r.value; S.base[S.baseKey].addTo(S.map).bringToBack(); restyle();
    }));
    $("basin-list").innerHTML = Object.keys(S.detail.basins).map((n) => `<button type="button" class="chip" data-basin="${esc(n)}">${esc(n.replace("CAT ", ""))}</button>`).join("");
    $("basin-list").addEventListener("click", (e) => { const b = e.target.closest("[data-basin]"); if (b) selectBasin(b.dataset.basin); });
    $("detail-close").addEventListener("click", closeSheet);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && S.selected) closeSheet(); });
    S.map.on("click", () => { $("search-results").hidden = true; });
    window.addEventListener("hashchange", applyHash);
    bindSearch();
  }
  function applyHash() {
    const m = location.hash.match(/^#(district|basin)=(.+)$/);
    if (!m) return;
    const name = decodeURIComponent(m[2]);
    if (m[1] === "district" && S.byName.has(name) && !isSel("district", name)) selectDistrict(name);
    if (m[1] === "basin" && S.catByName.has(name) && !isSel("basin", name)) selectBasin(name);
  }

  async function load() {
    const get = (u) => fetch(u).then((r) => { if (!r.ok) throw new Error(u + " " + r.status); return r.json(); });
    try {
      [S.dist, S.cat, S.detail, S.grid] = await Promise.all([get(FILES.districts), get(FILES.cat), get(FILES.detail), get(FILES.grid)]);
    } catch (err) {
      console.error(err);
      showStatus("Could not load the data files. Open this folder through a local web server (python -m http.server) instead of double-clicking index.html.");
      return;
    }
    const names = S.dist.features.map((f) => f.properties.district_name);
    buildDistricts();   // fills S.byName, which the pineapple metrics read from
    ["crop", "paddy", "horti", "pine", "pineprod"].forEach((k) => { S.breaks[k] = quantileBreaks(names.map((n) => METRICS[k].get(n))); });
    S.layers.dist.setStyle(districtStyle);
    buildCat(); buildGrid();
    S.map.fitBounds(S.layers.dist.getBounds(), { padding: [30, 30] });
    bindControls(); renderLegend(); applyHash();
  }
  document.addEventListener("DOMContentLoaded", () => { initMap(); load(); });
})();
