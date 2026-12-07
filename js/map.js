/**
 * Interactive Leaflet map for Lampung Province Pineapple Production & CAT Basins.
 * All external dataset property names, colors, and labels live in DATA_CONFIG.
 */

const DATA_CONFIG = {
  files: {
    districts: "data/districts.geojson",
    cat: "data/cat.geojson",
    stats: "data/stats.json",
  },
  districtProps: {
    name: ["district_name", "WADMKK", "NAMOBJ", "nama_kabupaten_kota", "district"],
    areaKm2: ["district_area_km2", "area_km2", "luas_km2"],
    year: ["year"],
    harvestedArea: ["harvested_area", "luas_panen", "rumpun", "2025"],
    productivity: ["productivity", "produktivitas", "prod_2025"],
    basinCount: ["basin_count", "jumlah_cat"],
    basinCoverageShare: ["basin_coverage_share", "cat_coverage_pct"],
    sharedBasinShare: ["shared_basin_share", "cross_basin_share", "lintas_share_pct"],
    basinsList: ["basins"],
    basinNames: ["basin_names"],
  },
  catProps: {
    name: ["NAMOBJ", "name", "basin_name"],
    category: ["kategori", "category"],
    luasKm2: ["luas", "area_km2"],
    q1: ["q1", "Q1"],
    q2: ["q2", "Q2"],
    districtsCrossed: ["districts_crossed", "districts"],
    crossDistrictKeywords: ["lintas"],
  },
  statsKeys: {
    metadata: "metadata",
    correlations: "correlations",
    districts: "districts",
  },
  metrics: {
    harvested_area: {
      label: "Harvested Area",
      unit: "clumps (rumpun)",
      shortUnit: "clumps",
      decimals: 0,
    },
    productivity: {
      label: "Productivity",
      unit: "ton/tree",
      shortUnit: "ton/tree",
      decimals: 4,
    },
    shared_basin_share: {
      label: "Cross-District CAT Share",
      unit: "%",
      shortUnit: "%",
      decimals: 2,
    },
  },
  // Colorblind-safe 5-class ColorBrewer YlOrBr palette
  choroplethPalette: ["#ffffd4", "#fed98e", "#fe9929", "#d95f0e", "#993404"],
  noDataColor: "#cbd5e1",
  catStyles: {
    crossDistrict: {
      key: "crossDistrict",
      label: "Cross-district basin (CAT lintas kabupaten/kota)",
      fillColor: "#0284c7",
      color: "#0c4a6e",
      weight: 2.2,
      dashArray: "6 3",
      swatchClass: "swatch-cat-cross-district",
    },
    crossProvince: {
      key: "crossProvince",
      label: "Cross-province basin (CAT lintas provinsi)",
      fillColor: "#6d28d9",
      color: "#4c1d95",
      weight: 2.0,
      dashArray: "2 4",
      swatchClass: "swatch-cat-cross-province",
    },
    local: {
      key: "local",
      label: "Single-district basin (CAT dalam kabupaten/kota)",
      fillColor: "#0d9488",
      color: "#115e59",
      weight: 1.6,
      dashArray: null,
      swatchClass: "swatch-cat-local",
    },
  },
};

// Expose config & shared coordination API for charts.js
window.DATA_CONFIG = DATA_CONFIG;

(function () {
  "use strict";

  const state = {
    map: null,
    lampungBounds: null,
    districtsData: null,
    catData: null,
    statsData: null,
    activeMetric: "harvested_area",
    showDistricts: true,
    showCat: true,
    catOpacity: 0.45,
    quantileBreaks: [],
    selectedDistrict: null,
    hoveredDistrict: null,
    layers: {
      choropleth: null,
      cat: null,
      borders: null,
      highlight: null,
    },
    districtLayerByName: new Map(),
    readyCallbacks: [],
  };

  // -------------------------------------------------------------------------
  // Property & Formatting Utilities
  // -------------------------------------------------------------------------

  function getProp(props, candidates) {
    if (!props) return null;
    for (const key of candidates) {
      if (Object.prototype.hasOwnProperty.call(props, key)) {
        const val = props[key];
        if (val !== undefined && val !== null && val !== "") return val;
      }
    }
    return null;
  }

  function toFiniteNumber(val) {
    if (val === null || val === undefined || val === "") return null;
    const num = Number(val);
    return Number.isFinite(num) ? num : null;
  }

  function formatNumber(val, decimals = 0) {
    const num = toFiniteNumber(val);
    if (num === null) return "no data";
    return num.toLocaleString("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }

  function formatMetricValue(val, metricKey) {
    const num = toFiniteNumber(val);
    if (num === null) return "no data";
    const meta = DATA_CONFIG.metrics[metricKey];
    if (!meta) return formatNumber(num, 2);
    return `${formatNumber(num, meta.decimals)} ${meta.shortUnit}`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // -------------------------------------------------------------------------
  // Quantile Classification (5 classes, ignoring missing values)
  // -------------------------------------------------------------------------

  function computeQuantiles(values, numClasses = 5) {
    const valid = values
      .map(toFiniteNumber)
      .filter((v) => v !== null)
      .sort((a, b) => a - b);

    if (valid.length === 0) return [];

    const breaks = [];
    for (let i = 0; i <= numClasses; i++) {
      const pos = (i / numClasses) * (valid.length - 1);
      const lo = Math.floor(pos);
      const hi = Math.ceil(pos);
      const frac = pos - lo;
      const val = valid[lo] + (valid[hi] - valid[lo]) * frac;
      breaks.push(val);
    }
    return breaks;
  }

  function getQuantileClassIndex(val, breaks) {
    const num = toFiniteNumber(val);
    if (num === null || breaks.length < 2) return -1;
    const nClasses = breaks.length - 1;
    for (let i = 0; i < nClasses; i++) {
      if (i === nClasses - 1) return i;
      if (num <= breaks[i + 1]) return i;
    }
    return nClasses - 1;
  }

  function getDistrictMetricRaw(feature, metricKey) {
    const props = feature.properties || {};
    if (metricKey === "harvested_area") {
      return toFiniteNumber(getProp(props, DATA_CONFIG.districtProps.harvestedArea));
    }
    if (metricKey === "productivity") {
      return toFiniteNumber(getProp(props, DATA_CONFIG.districtProps.productivity));
    }
    if (metricKey === "shared_basin_share") {
      return toFiniteNumber(getProp(props, DATA_CONFIG.districtProps.sharedBasinShare));
    }
    return null;
  }

  function getDistrictFillColor(feature) {
    if (!state.showDistricts) return "transparent";
    const val = getDistrictMetricRaw(feature, state.activeMetric);
    const idx = getQuantileClassIndex(val, state.quantileBreaks);
    if (idx < 0) return DATA_CONFIG.noDataColor;
    return DATA_CONFIG.choroplethPalette[idx];
  }

  // -------------------------------------------------------------------------
  // CAT Basin Styling & Spatial Helpers
  // -------------------------------------------------------------------------

  function classifyCatStyle(props) {
    const rawCat = String(getProp(props, DATA_CONFIG.catProps.category) || "").toLowerCase();
    if (rawCat.includes("provinsi")) {
      return DATA_CONFIG.catStyles.crossProvince;
    }
    if (DATA_CONFIG.catProps.crossDistrictKeywords.some((kw) => rawCat.includes(kw))) {
      return DATA_CONFIG.catStyles.crossDistrict;
    }
    return DATA_CONFIG.catStyles.local;
  }

  // Point-in-ring (ray casting) for fallback district lookup beneath CAT basins
  function pointInRing(lon, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      const intersect =
        yi > lat !== yj > lat &&
        lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function pointInGeometry(lon, lat, geom) {
    if (!geom) return false;
    if (geom.type === "Polygon") {
      if (!pointInRing(lon, lat, geom.coordinates[0])) return false;
      for (let h = 1; h < geom.coordinates.length; h++) {
        if (pointInRing(lon, lat, geom.coordinates[h])) return false;
      }
      return true;
    }
    if (geom.type === "MultiPolygon") {
      for (const poly of geom.coordinates) {
        if (pointInRing(lon, lat, poly[0])) {
          let inHole = false;
          for (let h = 1; h < poly.length; h++) {
            if (pointInRing(lon, lat, poly[h])) {
              inHole = true;
              break;
            }
          }
          if (!inHole) return true;
        }
      }
    }
    return false;
  }

  function findDistrictAtLatLng(latlng) {
    if (!state.districtsData) return null;
    for (const feat of state.districtsData.features) {
      if (pointInGeometry(latlng.lng, latlng.lat, feat.geometry)) {
        return getProp(feat.properties, DATA_CONFIG.districtProps.name);
      }
    }
    return null;
  }

  function getBasinCrossedDistricts(catFeature) {
    const props = catFeature.properties || {};
    const precomputed = getProp(props, DATA_CONFIG.catProps.districtsCrossed);
    if (Array.isArray(precomputed) && precomputed.length > 0) {
      return precomputed;
    }
    // Fallback: sample vertices / bounding overlap if external cat.geojson lacks list
    if (!state.districtsData) return [];
    const basinBbox = L.geoJSON(catFeature).getBounds();
    const matched = [];
    for (const dFeat of state.districtsData.features) {
      const dBounds = L.geoJSON(dFeat).getBounds();
      if (basinBbox.intersects(dBounds)) {
        const center = dBounds.getCenter();
        if (pointInGeometry(center.lng, center.lat, catFeature.geometry)) {
          matched.push(getProp(dFeat.properties, DATA_CONFIG.districtProps.name));
        }
      }
    }
    return matched;
  }

  function getFeatureVisualCenter(layer) {
    const bounds = layer.getBounds();
    const center = bounds.getCenter();
    if (layer.feature && pointInGeometry(center.lng, center.lat, layer.feature.geometry)) {
      return center;
    }
    return center;
  }

  // -------------------------------------------------------------------------
  // Map Initialization & Layer Rendering
  // -------------------------------------------------------------------------

  function initMap() {
    state.map = L.map("map", {
      center: [-4.85, 105.05],
      zoom: 8,
      minZoom: 7,
      maxZoom: 14,
      zoomControl: true,
    });

    // Explicit z-index panes guarantee: OSM < choropleth < CAT < borders < highlight
    state.map.createPane("choroplethPane").style.zIndex = "410";
    state.map.createPane("catPane").style.zIndex = "420";
    state.map.createPane("districtBordersPane").style.zIndex = "430";
    state.map.createPane("highlightPane").style.zIndex = "440";

    // Make district borders pane non-interactive so clicks pass cleanly underneath
    state.map.getPane("districtBordersPane").style.pointerEvents = "none";
    state.map.getPane("highlightPane").style.pointerEvents = "none";

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(state.map);

    // Track cursor across CAT basins too so district hover readout stays responsive
    state.map.on("mousemove", (e) => {
      const name = findDistrictAtLatLng(e.latlng);
      if (name !== state.hoveredDistrict) {
        state.hoveredDistrict = name;
        updateHoverReadout(name);
        if (!state.selectedDistrict) {
          renderHighlightRing(name);
        }
      }
    });

    state.map.on("mouseout", () => {
      state.hoveredDistrict = null;
      updateHoverReadout(null);
      if (!state.selectedDistrict) {
        renderHighlightRing(null);
      }
    });
  }

  function renderDistrictLayers() {
    if (!state.districtsData) return;

    const values = state.districtsData.features.map((f) =>
      getDistrictMetricRaw(f, state.activeMetric)
    );
    state.quantileBreaks = computeQuantiles(values, 5);

    if (state.layers.choropleth) state.map.removeLayer(state.layers.choropleth);
    if (state.layers.borders) state.map.removeLayer(state.layers.borders);
    state.districtLayerByName.clear();

    // 1. District Choropleth Fill Layer
    state.layers.choropleth = L.geoJSON(state.districtsData, {
      pane: "choroplethPane",
      style: (feature) => ({
        fillColor: getDistrictFillColor(feature),
        fillOpacity: state.showDistricts ? 0.8 : 0,
        color: "#64748b",
        weight: 0.6,
        opacity: 0.4,
      }),
      onEachFeature: (feature, layer) => {
        const dName = getProp(feature.properties, DATA_CONFIG.districtProps.name);
        if (dName) {
          state.districtLayerByName.set(dName, layer);
        }

        layer.on({
          mouseover: () => {
            state.hoveredDistrict = dName;
            updateHoverReadout(dName);
            if (!state.selectedDistrict) renderHighlightRing(dName);
          },
          click: (e) => {
            L.DomEvent.stopPropagation(e);
            selectDistrict(dName, { openPopup: true, latlng: e.latlng });
          },
        });
      },
    }).addTo(state.map);

    // 2. District Borders Always on Top (non-interactive outline layer)
    state.layers.borders = L.geoJSON(state.districtsData, {
      pane: "districtBordersPane",
      interactive: false,
      style: {
        fill: false,
        color: "#1e293b",
        weight: 1.5,
        opacity: 0.9,
      },
    }).addTo(state.map);

    state.lampungBounds = state.layers.borders.getBounds();
    updateChoroplethLegend();
  }

  function renderCatLayer() {
    if (!state.catData) return;

    if (state.layers.cat) {
      state.map.removeLayer(state.layers.cat);
    }

    state.layers.cat = L.geoJSON(state.catData, {
      pane: "catPane",
      style: (feature) => {
        const catStyle = classifyCatStyle(feature.properties);
        return {
          fillColor: catStyle.fillColor,
          fillOpacity: state.showCat ? state.catOpacity : 0,
          color: catStyle.color,
          weight: state.showCat ? catStyle.weight : 0,
          opacity: state.showCat ? 0.92 : 0,
          dashArray: catStyle.dashArray,
        };
      },
      onEachFeature: (feature, layer) => {
        layer.on("click", (e) => {
          if (!state.showCat) return;
          L.DomEvent.stopPropagation(e);
          openBasinPopup(feature, e.latlng);
        });
      },
    });

    if (state.showCat) {
      state.layers.cat.addTo(state.map);
    }

    updateCatLegend();
  }

  function renderHighlightRing(districtName) {
    if (state.layers.highlight) {
      state.map.removeLayer(state.layers.highlight);
      state.layers.highlight = null;
    }
    if (!districtName || !state.districtLayerByName.has(districtName)) return;

    const target = state.districtLayerByName.get(districtName);
    state.layers.highlight = L.geoJSON(target.feature, {
      pane: "highlightPane",
      interactive: false,
      style: {
        fill: false,
        color: "#f59e0b",
        weight: 4,
        opacity: 1,
      },
    }).addTo(state.map);
  }

  // -------------------------------------------------------------------------
  // Popups & Selection State
  // -------------------------------------------------------------------------

  function buildDistrictMetrics(feature) {
    const p = feature.properties || {};
    const name = getProp(p, DATA_CONFIG.districtProps.name) || "Unknown District";
    const year = getProp(p, DATA_CONFIG.districtProps.year);
    const area = toFiniteNumber(getProp(p, DATA_CONFIG.districtProps.harvestedArea));
    const prod = toFiniteNumber(getProp(p, DATA_CONFIG.districtProps.productivity));
    const basinCount = toFiniteNumber(getProp(p, DATA_CONFIG.districtProps.basinCount));
    const sharedShare = toFiniteNumber(getProp(p, DATA_CONFIG.districtProps.sharedBasinShare));
    const totalShare = toFiniteNumber(getProp(p, DATA_CONFIG.districtProps.basinCoverageShare));
    const areaKm2 = toFiniteNumber(getProp(p, DATA_CONFIG.districtProps.areaKm2));
    const basins = getProp(p, DATA_CONFIG.districtProps.basinsList);
    return { name, year, area, prod, basinCount, sharedShare, totalShare, areaKm2, basins };
  }

  function openDistrictPopup(districtName, customLatLng = null) {
    const layer = state.districtLayerByName.get(districtName);
    if (!layer) return;

    const m = buildDistrictMetrics(layer.feature);
    const latlng = customLatLng || getFeatureVisualCenter(layer);

    const html = `
      <div class="map-popup">
        <h4>${escapeHtml(m.name)}</h4>
        <span class="popup-tag">District${m.year ? ` &middot; ${escapeHtml(m.year)}` : ""}</span>
        <table class="popup-table">
          <tr>
            <th>Harvested area</th>
            <td>${m.area === null ? "no data" : `${formatNumber(m.area, 0)} clumps`}</td>
          </tr>
          <tr>
            <th>Productivity</th>
            <td>${m.prod === null ? "no data" : `${formatNumber(m.prod, 4)} ton/tree`}</td>
          </tr>
          <tr>
            <th>Basins beneath district</th>
            <td>${m.basinCount === null ? "no data" : `${formatNumber(m.basinCount, 0)}`}</td>
          </tr>
          <tr>
            <th>Shared-basin share</th>
            <td>${m.sharedShare === null ? "no data" : `${formatNumber(m.sharedShare, 2)}%`}</td>
          </tr>
        </table>
      </div>
    `;

    L.popup({ maxWidth: 300 })
      .setLatLng(latlng)
      .setContent(html)
      .openOn(state.map);
  }

  function openBasinPopup(feature, latlng) {
    const p = feature.properties || {};
    const name = getProp(p, DATA_CONFIG.catProps.name) || "Unnamed CAT Basin";
    const category = getProp(p, DATA_CONFIG.catProps.category) || "no data";
    const luas = toFiniteNumber(getProp(p, DATA_CONFIG.catProps.luasKm2));
    const q1 = toFiniteNumber(getProp(p, DATA_CONFIG.catProps.q1));
    const q2 = toFiniteNumber(getProp(p, DATA_CONFIG.catProps.q2));
    const crossed = getBasinCrossedDistricts(feature);
    const underlyingDistrict = findDistrictAtLatLng(latlng);

    const crossedHtml =
      crossed.length > 0
        ? `<ul class="popup-sublist">${crossed
            .map((d) => `<li>${escapeHtml(d)}</li>`)
            .join("")}</ul>`
        : `<p style="margin:0.3rem 0 0;font-size:0.8rem;">No intersecting Lampung districts found.</p>`;

    const container = document.createElement("div");
    container.className = "map-popup";
    container.innerHTML = `
      <h4>${escapeHtml(name)}</h4>
      <span class="popup-tag">${escapeHtml(category)}</span>
      <table class="popup-table">
        <tr>
          <th>Reported basin area</th>
          <td>${luas === null ? "no data" : `${formatNumber(luas, 0)} km&sup2;`}</td>
        </tr>
        <tr>
          <th>Unconfined potential (Q1)</th>
          <td>${q1 === null ? "no data" : `${formatNumber(q1, 0)} Mm&sup3;/yr`}</td>
        </tr>
        <tr>
          <th>Confined potential (Q2)</th>
          <td>${q2 === null ? "no data" : `${formatNumber(q2, 0)} Mm&sup3;/yr`}</td>
        </tr>
      </table>
      <div style="margin-top:0.45rem;font-size:0.82rem;">
        <strong>Districts crossed (${crossed.length}):</strong>
        ${crossedHtml}
      </div>
    `;

    if (underlyingDistrict) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn-popup";
      btn.textContent = `Inspect district beneath cursor: ${underlyingDistrict}`;
      btn.addEventListener("click", () => {
        selectDistrict(underlyingDistrict, { openPopup: true, latlng });
      });
      container.appendChild(btn);
    }

    updateSelectionCardForBasin({ name, category, luas, q1, q2, crossed });

    L.popup({ maxWidth: 320 })
      .setLatLng(latlng)
      .setContent(container)
      .openOn(state.map);
  }

  function updateHoverReadout(districtName) {
    const el = document.getElementById("hover-readout");
    if (!el) return;
    if (!districtName || !state.districtLayerByName.has(districtName)) {
      el.textContent = "Hover or tap a district to inspect pineapple and basin metrics";
      return;
    }
    const m = buildDistrictMetrics(state.districtLayerByName.get(districtName).feature);
    const activeVal =
      state.activeMetric === "harvested_area"
        ? m.area === null
          ? "no data"
          : `${formatNumber(m.area, 0)} clumps`
        : m.prod === null
        ? "no data"
        : `${formatNumber(m.prod, 4)} ton/tree`;
    const shareText = m.sharedShare === null ? "no data" : `${formatNumber(m.sharedShare, 2)}% cross-district CAT`;
    el.innerHTML = `<strong>${escapeHtml(m.name)}</strong> &middot; ${activeVal} &middot; ${shareText}`;
  }

  function updateSelectionCardForDistrict(m) {
    const box = document.getElementById("selection-details");
    const clearBtn = document.getElementById("clear-selection-btn");
    if (!box) return;
    clearBtn.hidden = false;

    const basinListText =
      Array.isArray(m.basins) && m.basins.length > 0
        ? m.basins.map((b) => `${b.name} (${formatNumber(b.share_pct, 1)}%)`).join(", ")
        : "None";

    box.innerHTML = `
      <strong style="font-size:0.96rem;color:#1a232a;">${escapeHtml(m.name)}</strong>
      <dl class="selection-kv">
        <dt>Harvested area</dt>
        <dd>${m.area === null ? "no data" : `${formatNumber(m.area, 0)} clumps`}</dd>
        <dt>Productivity</dt>
        <dd>${m.prod === null ? "no data" : `${formatNumber(m.prod, 4)} ton/tree`}</dd>
        <dt>Basins beneath</dt>
        <dd>${m.basinCount === null ? "no data" : formatNumber(m.basinCount, 0)}</dd>
        <dt>Shared-basin share</dt>
        <dd>${m.sharedShare === null ? "no data" : `${formatNumber(m.sharedShare, 2)}%`}</dd>
        <dt>All-CAT coverage</dt>
        <dd>${m.totalShare === null ? "no data" : `${formatNumber(m.totalShare, 2)}%`}</dd>
        <dt>District area</dt>
        <dd>${m.areaKm2 === null ? "no data" : `${formatNumber(m.areaKm2, 1)} km&sup2;`}</dd>
      </dl>
      <p style="margin:0.55rem 0 0;font-size:0.79rem;">
        <strong>Intersecting CAT:</strong> ${escapeHtml(basinListText)}
      </p>
    `;
  }

  function updateSelectionCardForBasin(b) {
    const box = document.getElementById("selection-details");
    const clearBtn = document.getElementById("clear-selection-btn");
    if (!box) return;
    clearBtn.hidden = false;

    box.innerHTML = `
      <strong style="font-size:0.96rem;color:#1a232a;">${escapeHtml(b.name)}</strong>
      <div class="popup-tag" style="margin-top:0.25rem;">${escapeHtml(b.category)}</div>
      <dl class="selection-kv">
        <dt>Reported area</dt>
        <dd>${b.luas === null ? "no data" : `${formatNumber(b.luas, 0)} km&sup2;`}</dd>
        <dt>Q1 potential</dt>
        <dd>${b.q1 === null ? "no data" : `${formatNumber(b.q1, 0)} Mm&sup3;/yr`}</dd>
        <dt>Q2 potential</dt>
        <dd>${b.q2 === null ? "no data" : `${formatNumber(b.q2, 0)} Mm&sup3;/yr`}</dd>
        <dt>Districts crossed</dt>
        <dd>${b.crossed.length}</dd>
      </dl>
      <p style="margin:0.5rem 0 0;font-size:0.79rem;">
        ${escapeHtml(b.crossed.join(", ") || "None")}
      </p>
    `;
  }

  function selectDistrict(districtName, opts = {}) {
    const { openPopup = true, zoom = false, latlng = null } = opts;
    if (!districtName || !state.districtLayerByName.has(districtName)) return;

    state.selectedDistrict = districtName;
    const layer = state.districtLayerByName.get(districtName);
    renderHighlightRing(districtName);
    updateSelectionCardForDistrict(buildDistrictMetrics(layer.feature));

    if (zoom) {
      state.map.fitBounds(layer.getBounds(), { padding: [36, 36], maxZoom: 10 });
    }
    if (openPopup) {
      openDistrictPopup(districtName, latlng);
    }

    // Sync table row highlight
    document.querySelectorAll("#district-table tbody tr").forEach((tr) => {
      tr.classList.toggle("is-selected", tr.dataset.district === districtName);
    });

    // Sync scatter plots
    if (window.LampungCharts && typeof window.LampungCharts.highlightDistrict === "function") {
      window.LampungCharts.highlightDistrict(districtName);
    }
  }

  function clearSelection() {
    state.selectedDistrict = null;
    renderHighlightRing(null);
    if (state.map) state.map.closePopup();

    const box = document.getElementById("selection-details");
    const clearBtn = document.getElementById("clear-selection-btn");
    if (clearBtn) clearBtn.hidden = true;
    if (box) {
      box.textContent =
        "Click a district or groundwater basin on the map, or click any scatter plot point below, to inspect its metrics.";
    }

    document.querySelectorAll("#district-table tbody tr").forEach((tr) => {
      tr.classList.remove("is-selected");
    });

    if (window.LampungCharts && typeof window.LampungCharts.highlightDistrict === "function") {
      window.LampungCharts.highlightDistrict(null);
    }
  }

  // -------------------------------------------------------------------------
  // Legends
  // -------------------------------------------------------------------------

  function updateChoroplethLegend() {
    const container = document.getElementById("legend-choropleth");
    if (!container) return;

    const meta = DATA_CONFIG.metrics[state.activeMetric];
    if (!state.showDistricts) {
      container.innerHTML = `<p class="legend-title">${escapeHtml(meta.label)} (hidden)</p>`;
      return;
    }

    const breaks = state.quantileBreaks;
    if (breaks.length < 2) {
      container.innerHTML = `<p class="legend-title">${escapeHtml(meta.label)} — no data</p>`;
      return;
    }

    const items = DATA_CONFIG.choroplethPalette
      .map((color, i) => {
        const lo = formatNumber(breaks[i], meta.decimals);
        const hi = formatNumber(breaks[i + 1], meta.decimals);
        const prefix = i === 0 ? "" : "> ";
        return `
          <li class="legend-item">
            <span class="legend-swatch" style="background:${color};"></span>
            <span class="legend-rank">Q${i + 1}</span>
            <span>${prefix}${lo} &ndash; ${hi} ${escapeHtml(meta.shortUnit)}</span>
          </li>
        `;
      })
      .join("");

    container.innerHTML = `
      <p class="legend-title">${escapeHtml(meta.label)} (${escapeHtml(meta.unit)})</p>
      <ul class="legend-list">
        ${items}
        <li class="legend-item">
          <span class="legend-swatch swatch-nodata"></span>
          <span class="legend-rank">N/A</span>
          <span>no data</span>
        </li>
      </ul>
    `;
  }

  function updateCatLegend() {
    const container = document.getElementById("legend-cat");
    if (!container) return;

    const styles = [
      DATA_CONFIG.catStyles.crossDistrict,
      DATA_CONFIG.catStyles.crossProvince,
      DATA_CONFIG.catStyles.local,
    ];

    container.innerHTML = `
      <p class="legend-title">Groundwater Basins &amp; Boundaries${state.showCat ? "" : " (CAT hidden)"}</p>
      <ul class="legend-list">
        ${styles
          .map(
            (s) => `
          <li class="legend-item" style="opacity:${state.showCat ? 1 : 0.45};">
            <span class="legend-swatch ${s.swatchClass}"></span>
            <span>${escapeHtml(s.label)}</span>
          </li>
        `
          )
          .join("")}
        <li class="legend-item">
          <span class="legend-swatch swatch-district-border"></span>
          <span>District border (always on top)</span>
        </li>
      </ul>
    `;
  }

  // -------------------------------------------------------------------------
  // Controls & Data Loading
  // -------------------------------------------------------------------------

  function bindControls() {
    document.querySelectorAll('input[name="choropleth-metric"]').forEach((radio) => {
      radio.addEventListener("change", (e) => {
        state.activeMetric = e.target.value;
        renderDistrictLayers();
        if (state.selectedDistrict) {
          renderHighlightRing(state.selectedDistrict);
        }
        updateHoverReadout(state.hoveredDistrict);
      });
    });

    const toggleDistrictsEl = document.getElementById("toggle-districts");
    toggleDistrictsEl.addEventListener("change", (e) => {
      state.showDistricts = e.target.checked;
      if (state.layers.choropleth) {
        state.layers.choropleth.setStyle((feature) => ({
          fillColor: getDistrictFillColor(feature),
          fillOpacity: state.showDistricts ? 0.8 : 0,
        }));
      }
      updateChoroplethLegend();
    });

    const toggleCatEl = document.getElementById("toggle-cat");
    toggleCatEl.addEventListener("change", (e) => {
      state.showCat = e.target.checked;
      if (state.layers.cat) {
        if (state.showCat) {
          state.layers.cat.addTo(state.map);
          state.layers.cat.setStyle((feature) => {
            const s = classifyCatStyle(feature.properties);
            return {
              fillColor: s.fillColor,
              fillOpacity: state.catOpacity,
              color: s.color,
              weight: s.weight,
              opacity: 0.92,
              dashArray: s.dashArray,
            };
          });
        } else {
          state.map.removeLayer(state.layers.cat);
        }
      }
      updateCatLegend();
    });

    const opacitySlider = document.getElementById("cat-opacity-slider");
    const opacityLabel = document.getElementById("cat-opacity-value");
    opacitySlider.addEventListener("input", (e) => {
      const pct = Number(e.target.value);
      state.catOpacity = pct / 100;
      opacityLabel.textContent = `${pct}%`;
      if (state.layers.cat && state.showCat) {
        state.layers.cat.setStyle({ fillOpacity: state.catOpacity });
      }
    });

    document.getElementById("reset-view-btn").addEventListener("click", () => {
      if (state.lampungBounds) {
        state.map.fitBounds(state.lampungBounds, { padding: [18, 18] });
      }
    });

    document.getElementById("clear-selection-btn").addEventListener("click", clearSelection);
  }

  function showStatusError(msg) {
    const banner = document.getElementById("status-banner");
    if (!banner) return;
    banner.hidden = false;
    banner.textContent = msg;
  }

  async function loadAllData() {
    try {
      const [distRes, catRes, statsRes] = await Promise.all([
        fetch(DATA_CONFIG.files.districts),
        fetch(DATA_CONFIG.files.cat),
        fetch(DATA_CONFIG.files.stats),
      ]);

      if (!distRes.ok || !catRes.ok || !statsRes.ok) {
        throw new Error(
          `HTTP error loading data files (districts: ${distRes.status}, cat: ${catRes.status}, stats: ${statsRes.status})`
        );
      }

      const [districtsData, catData, statsData] = await Promise.all([
        distRes.json(),
        catRes.json(),
        statsRes.json(),
      ]);

      state.districtsData = districtsData;
      state.catData = catData;
      state.statsData = statsData;

      const meta = statsData[DATA_CONFIG.statsKeys.metadata] || {};
      const yearEl = document.getElementById("active-year-label");
      if (yearEl) {
        yearEl.textContent = meta.year
          ? `Showing ${meta.year} pineapple data (${meta.n_districts || 15} districts)`
          : "15 Lampung districts";
      }

      renderDistrictLayers();
      renderCatLayer();

      if (state.lampungBounds) {
        state.map.fitBounds(state.lampungBounds, { padding: [18, 18] });
      }

      for (const cb of state.readyCallbacks) {
        cb({ districtsData, catData, statsData });
      }
    } catch (err) {
      console.error(err);
      showStatusError(
        "Unable to load /data files. Serve this folder via a local HTTP server (e.g., python -m http.server) or verify data/districts.geojson, data/cat.geojson, and data/stats.json exist."
      );
    }
  }

  window.LampungGIS = {
    selectDistrict,
    clearSelection,
    formatNumber,
    formatMetricValue,
    toFiniteNumber,
    getProp,
    onDataReady(cb) {
      if (state.statsData) {
        cb({
          districtsData: state.districtsData,
          catData: state.catData,
          statsData: state.statsData,
        });
      } else {
        state.readyCallbacks.push(cb);
      }
    },
  };

  document.addEventListener("DOMContentLoaded", () => {
    initMap();
    bindControls();
    loadAllData();
  });
})();
