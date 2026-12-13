# Lampung: cropland utilization, pineapple and groundwater basins

## Structure (two pages)
- `index.html` - full-screen map (Leaflet). Click a district or groundwater basin for a detail panel; switch the colouring in the layers menu; optional 5.5 km hotspot grid. Links: `#district=Name`, `#basin=CAT NAME`.
- `analysis.html` - utilization summary and tables, pineapple correlation charts, data sources, methods, limitations.
- `js/fullmap.js` (map), `js/common.js` + `js/charts.js` + `js/analysis.js` (analysis page), `css/map-page.css`, `css/style.css`.
- `data/` - `districts.geojson`, `cat.geojson`, `stats.json`, `detail.json`, `hotspot_grid.geojson`.

## Run
The pages load JSON, so serve the folder: `python -m http.server 8000`, then open http://localhost:8000. Internet is needed for map tiles and the Leaflet/Chart.js CDNs.

## Regenerate the utilization data
1. Run `notebook/utilization_analysis.ipynb` (needs the WorldCover tiles; writes `results/`).
2. Run `python notebook/build_web_data.py` (writes `data/detail.json`, `data/hotspot_grid.geojson`, `img/utilization_maps.png`).

Water needs per hectare and the q1/q2 units are assumptions (see the notebook parameters); WorldCover: ESA WorldCover 2021, CC BY 4.0.

---

(Earlier README follows.)

# Pineapple Production and Groundwater Basins in Lampung Province, Indonesia

A static, single-page interactive web map and statistical summary built for a GIS course project. It overlays district-level pineapple cultivation (harvested area and productivity) with groundwater basin (*Cekungan Air Tanah*, CAT) polygons across all 15 districts (*kabupaten/kota*) of Lampung Province, Indonesia, and evaluates monotonic associations using Spearman rank correlation.

## Project Structure

```text
.
├── index.html             # Single-page layout (header, map + panel, findings, data & methods, footer)
├── css/
│   └── style.css          # Responsive cartographic styling (desktop 65/35 split, mobile stacked)
├── js/
│   ├── map.js             # DATA_CONFIG + Leaflet map, 5-quantile choropleth, CAT overlay, popups
│   └── charts.js          # Chart.js scatter plots with district labels, correlation & district tables
├── data/
│   ├── districts.geojson  # Simplified 15 Lampung district polygons + joined pineapple & CAT attributes
│   ├── cat.geojson        # Simplified CAT MultiPolygons + crossed districts metadata
│   └── stats.json         # Per-district summary table and Spearman correlation results
├── notebook/
│   └── build_data.py      # Reproducible Python (pandas + geopandas + scipy) data pipeline
└── README.md
```

## Data Sources

| Dataset | Provider | Link |
| --- | --- | --- |
| Pineapple Productivity (`ton/pohon`) | Open Data Provinsi Lampung | https://opendata.lampungprov.go.id/dataset/produktivitas-nanas-tonpohon |
| Pineapple Harvested Area (`rumpun`) | Open Data Provinsi Lampung | https://opendata.lampungprov.go.id/dataset/luas-panen-nanas-rumpun |
| Groundwater Basins (CAT) | SIH3 Provinsi Lampung | https://sih3.lampungprov.go.id/berkas/uploads/pP7NzEOMXA0kboqLO7fstQJwjMOLdgto3wWjTJGf.txt |
| District Boundaries | BIG via `dmxsan/indonesia-admin-boundaries` | https://github.com/dmxsan/indonesia-admin-boundaries |

## Running Locally

Because browsers block `fetch()` calls over `file://`, serve the repository with any static HTTP server:

```bash
python -m http.server 8000
```

Then open `http://localhost:8000` in your browser.

## Deploying to GitHub Pages or Vercel

This project uses plain HTML, CSS, and vanilla JavaScript with pinned CDN versions of Leaflet (`1.9.4`) and Chart.js (`4.4.4`)—no build step or backend is required.

- **GitHub Pages:** Push the repository to GitHub and enable Pages from the `main` branch root (`/`).
- **Vercel:** Import the repository as a static site with no build command and output directory `.`.

## Rebuilding `/data` with `notebook/build_data.py`

1. Install Python dependencies:
   ```bash
   pip install pandas geopandas scipy requests shapely pyproj
   ```
2. Place your raw source files in a `raw/` folder (or pass explicit CLI paths). Note that SIH3 may block automated HTTP requests with `403`, so downloading the CAT `.txt` or `.zip` shapefile locally first is recommended:
   ```bash
   python notebook/build_data.py \
     --area raw/luas_panen_nanas.csv \
     --prod raw/produktivitas_nanas.csv \
     --cat raw/CAT.zip \
     --out data
   ```
   Optional `--districts raw/Lampung.geojson` may also be passed; otherwise the script fetches Lampung's 15 districts automatically from `dmxsan/indonesia-admin-boundaries`.

3. What `build_data.py` does:
   - Excludes the provincial total row (`Provinsi Lampung`) and normalizes district names via `DISTRICT_NAME_LOOKUP`, printing any unmatched names.
   - Automatically selects the latest year common to both pineapple tables (`2025` in the provided datasets) while preserving multi-year series (`2020–2025`).
   - Reprojects both layers to **EPSG:32748** (WGS 84 / UTM Zone 48S) to compute accurate polygon intersections, filtering out border slivers `< 0.05 km²`.
   - Computes per-district CAT basin count, overall CAT coverage share (`%`), and cross-district CAT coverage share (`%`, basins whose `kategori` contains `lintas`).
   - Computes two-sided Spearman rank correlations (`scipy.stats.spearmanr`) on non-null pairs.
   - Simplifies geometries preserving topology, rounds coordinates to 5 decimal places, keeps files well under 2 MB (`districts.geojson` ~184 KB, `cat.geojson` ~40 KB, `stats.json` ~12 KB), and exports in **EPSG:4326**.

## Customizing Property Names & Written Findings

- **GeoJSON/JSON property names:** Edit the `DATA_CONFIG` object at the top of `js/map.js`.
- **Written interpretation:** Edit the paragraphs inside `<div id="interpretation-editable">` in `index.html`.
- **Authors:** Replace `[Partner Name]` in the `<footer>` of `index.html`.
