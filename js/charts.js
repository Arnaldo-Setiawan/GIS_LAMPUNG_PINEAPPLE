/**
 * Chart.js scatter plots (with district labels), correlation table,
 * and per-district summary table synchronized with js/map.js.
 */

(function () {
  "use strict";

  const chartInstances = [];
  let currentAreaScale = "linear"; // "linear" | "logarithmic"
  let highlightedDistrict = null;
  let cachedStats = null;

  // -------------------------------------------------------------------------
  // Custom Chart.js Plugin: District Labels beside Scatter Points
  // -------------------------------------------------------------------------

  const districtLabelPlugin = {
    id: "districtLabels",
    afterDatasetsDraw(chart) {
      const { ctx, chartArea } = chart;
      const meta = chart.getDatasetMeta(0);
      const dataset = chart.data.datasets[0];
      if (!meta || !dataset || !Array.isArray(dataset.data)) return;

      ctx.save();
      ctx.textBaseline = "middle";

      meta.data.forEach((element, idx) => {
        const pt = dataset.data[idx];
        if (!pt || !pt.district) return;

        const isSelected = pt.district === highlightedDistrict;
        const pos = element.getProps(["x", "y"], true);
        if (
          pos.x < chartArea.left - 5 ||
          pos.x > chartArea.right + 5 ||
          pos.y < chartArea.top - 5 ||
          pos.y > chartArea.bottom + 5
        ) {
          return;
        }

        ctx.font = isSelected
          ? "700 11px system-ui, -apple-system, sans-serif"
          : "500 10px system-ui, -apple-system, sans-serif";

        // Flip label left if close to right edge of plot area
        const placeLeft = pos.x > chartArea.right - 72;
        ctx.textAlign = placeLeft ? "right" : "left";
        const offsetX = placeLeft ? -8 : 8;
        const offsetY = idx % 2 === 0 ? -6 : 6;

        const labelX = pos.x + offsetX;
        const labelY = Math.min(
          Math.max(pos.y + offsetY, chartArea.top + 8),
          chartArea.bottom - 8
        );

        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
        ctx.strokeText(pt.district, labelX, labelY);

        ctx.fillStyle = isSelected ? "#9a3412" : "#334155";
        ctx.fillText(pt.district, labelX, labelY);
      });

      ctx.restore();
    },
  };

  // -------------------------------------------------------------------------
  // Formatting & Helpers
  // -------------------------------------------------------------------------

  function fmt(val, decimals = 0) {
    return window.LampungGIS.formatNumber(val, decimals);
  }

  function toNum(val) {
    return window.LampungGIS.toFiniteNumber(val);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function formatAxisTick(value, isAreaAxis, isProdAxis) {
    const num = Number(value);
    if (!Number.isFinite(num)) return "";
    if (isProdAxis) return num.toFixed(3);
    if (isAreaAxis) {
      if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(num >= 10_000_000 ? 0 : 1)}M`;
      if (num >= 1_000) return `${(num / 1_000).toFixed(0)}k`;
      return String(num);
    }
    return `${num}%`;
  }

  // -------------------------------------------------------------------------
  // Scatter Plot Rendering
  // -------------------------------------------------------------------------

  function getDistrictName(d) {
    return window.LampungGIS.getProp(d, window.DATA_CONFIG.districtProps.name) || "Unknown";
  }

  function buildScatterConfig(corrMeta, districts, canvasId) {
    const xKey = corrMeta.x_key;
    const yKey = corrMeta.y_key;
    const xIsArea = xKey === "harvested_area";
    const yIsArea = yKey === "harvested_area";
    const xIsProd = xKey === "productivity";
    const yIsProd = yKey === "productivity";

    const xDecimals = xIsProd ? 4 : xIsArea ? 0 : 2;
    const yDecimals = yIsProd ? 4 : yIsArea ? 0 : 2;

    const points = [];
    for (const d of districts) {
      const xv = toNum(d[xKey]);
      const yv = toNum(d[yKey]);
      if (xv === null || yv === null) continue;
      if (currentAreaScale === "logarithmic" && ((xIsArea && xv <= 0) || (yIsArea && yv <= 0))) {
        continue;
      }
      points.push({
        x: xv,
        y: yv,
        district: getDistrictName(d),
      });
    }

    const pointColors = points.map((p) =>
      p.district === highlightedDistrict ? "#ea580c" : "#0284c7"
    );
    const pointBorders = points.map((p) =>
      p.district === highlightedDistrict ? "#7c2d12" : "#0c4a6e"
    );
    const pointRadii = points.map((p) =>
      p.district === highlightedDistrict ? 8.5 : 5
    );

    const xAxisType = xIsArea ? currentAreaScale : "linear";
    const yAxisType = yIsArea ? currentAreaScale : "linear";

    return {
      type: "scatter",
      data: {
        datasets: [
          {
            label: corrMeta.label,
            data: points,
            backgroundColor: pointColors,
            borderColor: pointBorders,
            borderWidth: 1.6,
            pointRadius: pointRadii,
            pointHoverRadius: 9,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: {
          padding: { top: 10, right: 16, bottom: 4, left: 4 },
        },
        onClick: (_evt, elements) => {
          if (!elements || elements.length === 0) return;
          const idx = elements[0].index;
          const pt = points[idx];
          if (pt && pt.district && window.LampungGIS) {
            window.LampungGIS.selectDistrict(pt.district, { openPopup: true, zoom: false });
          }
        },
        onHover: (evt, elements) => {
          if (evt.native && evt.native.target) {
            evt.native.target.style.cursor = elements.length > 0 ? "pointer" : "default";
          }
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            callbacks: {
              title: (items) => {
                const raw = items[0] && items[0].raw;
                return raw ? raw.district : "";
              },
              label: (item) => {
                const raw = item.raw;
                return [
                  `${corrMeta.x_label}: ${fmt(raw.x, xDecimals)} ${corrMeta.x_unit}`,
                  `${corrMeta.y_label}: ${fmt(raw.y, yDecimals)} ${corrMeta.y_unit}`,
                ];
              },
            },
          },
        },
        scales: {
          x: {
            type: xAxisType,
            title: {
              display: true,
              text: `${corrMeta.x_label} (${corrMeta.x_unit})${xIsArea && xAxisType === "logarithmic" ? " [log]" : ""}`,
              font: { size: 11, weight: "600" },
              color: "#334155",
            },
            ticks: {
              font: { size: 10 },
              callback: (v) => formatAxisTick(v, xIsArea, xIsProd),
            },
            grid: { color: "rgba(148, 163, 184, 0.25)" },
          },
          y: {
            type: yAxisType,
            title: {
              display: true,
              text: `${corrMeta.y_label} (${corrMeta.y_unit})${yIsArea && yAxisType === "logarithmic" ? " [log]" : ""}`,
              font: { size: 11, weight: "600" },
              color: "#334155",
            },
            ticks: {
              font: { size: 10 },
              callback: (v) => formatAxisTick(v, yIsArea, yIsProd),
            },
            grid: { color: "rgba(148, 163, 184, 0.25)" },
          },
        },
      },
      plugins: [districtLabelPlugin],
      _canvasId: canvasId,
      _corrMeta: corrMeta,
    };
  }

  function renderAllCharts() {
    if (!cachedStats) return;

    while (chartInstances.length > 0) {
      const inst = chartInstances.pop();
      inst.destroy();
    }

    const keys = window.DATA_CONFIG.statsKeys;
    const correlations = cachedStats[keys.correlations] || [];
    const districts = cachedStats[keys.districts] || [];

    const canvasMapping = [
      { corrIndex: 0, canvasId: "chart-area-basin", metaId: "meta-chart-0" },
      { corrIndex: 1, canvasId: "chart-prod-basin", metaId: "meta-chart-1" },
      { corrIndex: 2, canvasId: "chart-area-prod", metaId: "meta-chart-2" },
    ];

    canvasMapping.forEach(({ corrIndex, canvasId, metaId }) => {
      const corr = correlations[corrIndex];
      const canvas = document.getElementById(canvasId);
      const metaEl = document.getElementById(metaId);
      if (!corr || !canvas) return;

      if (metaEl) {
        const rhoStr = corr.rho === null ? "no data" : corr.rho.toFixed(4);
        const pStr = corr.p_value === null ? "no data" : corr.p_value.toFixed(4);
        metaEl.textContent = `Spearman \u03C1 = ${rhoStr} \u00B7 p = ${pStr} \u00B7 n = ${corr.n} districts`;
      }

      const cfg = buildScatterConfig(corr, districts, canvasId);
      const chart = new window.Chart(canvas.getContext("2d"), cfg);
      chartInstances.push(chart);
    });
  }

  function highlightDistrict(districtName) {
    highlightedDistrict = districtName || null;
    chartInstances.forEach((chart) => {
      const ds = chart.data.datasets[0];
      if (!ds) return;
      ds.backgroundColor = ds.data.map((p) =>
        p.district === highlightedDistrict ? "#ea580c" : "#0284c7"
      );
      ds.borderColor = ds.data.map((p) =>
        p.district === highlightedDistrict ? "#7c2d12" : "#0c4a6e"
      );
      ds.pointRadius = ds.data.map((p) =>
        p.district === highlightedDistrict ? 8.5 : 5
      );
      chart.update("none");
    });
  }

  // -------------------------------------------------------------------------
  // Correlation & Per-District Tables
  // -------------------------------------------------------------------------

  function renderCorrelationTable(correlations) {
    const tbody = document.querySelector("#correlation-table tbody");
    if (!tbody) return;

    if (!Array.isArray(correlations) || correlations.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5">no data</td></tr>`;
      return;
    }

    tbody.innerHTML = correlations
      .map((c) => {
        const rho = c.rho === null ? "no data" : c.rho.toFixed(4);
        const pVal = c.p_value === null ? "no data" : c.p_value.toFixed(4);
        const isSig = c.p_value !== null && c.p_value < 0.05;
        const signal =
          c.p_value === null
            ? "Insufficient data"
            : isSig
            ? "Significant (p < 0.05)"
            : "Not significant (p \u2265 0.05)";

        return `
          <tr>
            <td>${escapeHtml(c.label)}</td>
            <td class="num">${rho}</td>
            <td class="num">${pVal}</td>
            <td class="num">${c.n}</td>
            <td><span class="signal-pill ${isSig ? "is-sig" : ""}">${signal}</span></td>
          </tr>
        `;
      })
      .join("");
  }

  function renderDistrictTable(districts) {
    const tbody = document.querySelector("#district-table tbody");
    if (!tbody) return;

    if (!Array.isArray(districts) || districts.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6">no data</td></tr>`;
      return;
    }

    const dp = window.DATA_CONFIG.districtProps;
    const getP = window.LampungGIS.getProp;

    const sorted = [...districts].sort((a, b) => {
      const av = toNum(getP(a, dp.harvestedArea));
      const bv = toNum(getP(b, dp.harvestedArea));
      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      return bv - av;
    });

    tbody.innerHTML = sorted
      .map((d) => {
        const name = getDistrictName(d);
        const area = toNum(getP(d, dp.harvestedArea));
        const prod = toNum(getP(d, dp.productivity));
        const basins = toNum(getP(d, dp.basinCount));
        const share = toNum(getP(d, dp.sharedBasinShare));
        const areaKm2 = toNum(getP(d, dp.areaKm2));

        return `
          <tr data-district="${escapeHtml(name)}">
            <td>${escapeHtml(name)}</td>
            <td class="num">${area === null ? "no data" : `${fmt(area, 0)} clumps`}</td>
            <td class="num">${prod === null ? "no data" : `${fmt(prod, 4)} ton/tree`}</td>
            <td class="num">${basins === null ? "no data" : `${fmt(basins, 0)}`}</td>
            <td class="num">${share === null ? "no data" : `${fmt(share, 2)}%`}</td>
            <td class="num">${areaKm2 === null ? "no data" : `${fmt(areaKm2, 2)} km\u00B2`}</td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("tr").forEach((tr) => {
      tr.addEventListener("click", () => {
        const name = tr.dataset.district;
        if (name && window.LampungGIS) {
          window.LampungGIS.selectDistrict(name, { openPopup: true, zoom: true });
        }
      });
    });
  }

  // -------------------------------------------------------------------------
  // Scale Toggle & Bootstrapping
  // -------------------------------------------------------------------------

  function bindScaleControls() {
    document.querySelectorAll("[data-area-scale]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextScale = btn.dataset.areaScale;
        if (!nextScale || nextScale === currentAreaScale) return;
        currentAreaScale = nextScale;

        document.querySelectorAll("[data-area-scale]").forEach((b) => {
          b.classList.toggle("active", b.dataset.areaScale === currentAreaScale);
        });
        renderAllCharts();
      });
    });
  }

  window.LampungCharts = {
    highlightDistrict,
  };

  document.addEventListener("DOMContentLoaded", () => {
    bindScaleControls();
    if (window.LampungGIS) {
      window.LampungGIS.onDataReady(({ statsData }) => {
        cachedStats = statsData;
        const keys = window.DATA_CONFIG.statsKeys;
        renderAllCharts();
        renderCorrelationTable(statsData[keys.correlations]);
        renderDistrictTable(statsData[keys.districts]);
      });
    }
  });
})();
