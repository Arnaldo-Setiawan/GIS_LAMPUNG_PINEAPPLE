/**
 * Shared helpers for the analysis page. Provides the small API that charts.js expects
 * (window.DATA_CONFIG, window.LampungGIS) without needing the Leaflet map.
 * Clicking a district in a chart or table opens it on the map page.
 */
window.DATA_CONFIG = {
  districtProps: {
    name: ["district_name", "WADMKK", "NAMOBJ", "nama_kabupaten_kota", "district"],
    areaKm2: ["district_area_km2", "area_km2", "luas_km2"],
    year: ["year"],
    harvestedArea: ["harvested_area"],
    productivity: ["productivity"],
    basinCount: ["basin_count"],
    basinCoverageShare: ["basin_coverage_share"],
    sharedBasinShare: ["shared_basin_share"],
    basinsList: ["basins"],
  },
  statsKeys: { metadata: "metadata", correlations: "correlations", districts: "districts" },
};

(function () {
  "use strict";
  const state = { statsData: null, callbacks: [] };

  function getProp(props, candidates) {
    if (!props) return null;
    for (const key of candidates) {
      if (Object.prototype.hasOwnProperty.call(props, key)) {
        const v = props[key];
        if (v !== undefined && v !== null && v !== "") return v;
      }
    }
    return null;
  }
  function toFiniteNumber(v) {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  function formatNumber(v, d = 0) {
    const n = toFiniteNumber(v);
    return n === null ? "no data" : n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function selectDistrict(name) {
    window.location.href = "index.html#district=" + encodeURIComponent(name);
  }

  window.LampungGIS = {
    getProp, toFiniteNumber, formatNumber, selectDistrict,
    onDataReady(cb) {
      if (state.statsData) cb({ statsData: state.statsData });
      else state.callbacks.push(cb);
    },
  };

  document.addEventListener("DOMContentLoaded", () => {
    fetch("data/stats.json")
      .then((r) => { if (!r.ok) throw new Error("stats.json " + r.status); return r.json(); })
      .then((statsData) => { state.statsData = statsData; state.callbacks.splice(0).forEach((cb) => cb({ statsData })); })
      .catch((err) => {
        console.error(err);
        const b = document.getElementById("status-banner");
        if (b) { b.textContent = "Could not load data files. Serve this folder with a local web server (python -m http.server)."; b.hidden = false; }
      });
  });
})();
