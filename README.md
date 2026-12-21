# Lampung: Cropland Utilization and Groundwater Basins

A static, two-page web project for a GIS course. It estimates how much groundwater Lampung Province's cropland may demand compared with the groundwater potential of its basins (*Cekungan Air Tanah*, CAT), for all 15 districts (*kabupaten/kota*), and shows the result on an interactive map.

The stress ratio is **crop water demand / groundwater potential**. It is a screening estimate, not measured extraction.

## Pages

- **`index.html`: full-screen map (Leaflet)**
  - Search for a district or groundwater basin.
  - Click a district or basin to open a detail panel (cropland share, basin coverage, water demand vs. potential, plain-language verdict). Use "Pick district / Pick basin" to choose what a click selects.
  - Layers menu: colour districts by a metric (including cropland share from ESA WorldCover), toggle the CAT overlay and its opacity, toggle the ~5.5 km hotspot grid.
  - Quick bar: "Basins only", "Show basins" and a utilization-class highlight (other classes fade).
  - Deep links: `#district=Name` and `#basin=CAT NAME`.
- **`analysis.html`: analysis and methods**
  - Summary cards, district and basin utilization tables (click a row to open it on the map; hover a column header for its meaning).
  - Utilization maps figure, data sources, methods and limitations.
  - Simple / Advanced switch for the explanatory text.

## Project structure

```text
.
├── index.html                 # Map page
├── analysis.html              # Analysis page
├── css/
│   ├── style.css              # Analysis page + shared styles
│   └── map-page.css           # Map page styles
├── js/
│   ├── fullmap.js             # Map page logic
│   ├── common.js              # Shared helpers
│   ├── analysis.js            # Analysis page: summary, tables, header tooltips, mode switch
│   └── charts.js              # Legacy Chart.js scatter plots (no longer loaded by any page)
├── data/
│   ├── districts.geojson      # District polygons + attributes
│   ├── cat.geojson            # CAT basin polygons
│   ├── stats.json             # Legacy pineapple correlation stats (not shown on the pages)
│   ├── detail.json            # Per-district and per-basin utilization detail (web)
│   └── hotspot_grid.geojson   # ~5.5 km hotspot grid (web)
├── img/utilization_maps.png   # Figure used on the analysis page
├── raw/                       # Source CSVs (paddy, horticulture, sugarcane, pineapple, ...)
├── results/                   # Notebook outputs (CSVs, GeoJSON, figure)
└── notebook/
    ├── install_world_cover.ipynb    # Downloads the ESA WorldCover tiles
    ├── utilization_analysis.ipynb   # Computes utilization; writes results/
    ├── build_web_data.py            # results/ -> data/detail.json, hotspot grid, figure
    ├── build_data.py                # Original district/CAT data build
    └── build_data_updated.py        # Updated build with 2025 paddy, horticulture, sugarcane
```

## Run locally

The pages load JSON, so serve the folder over HTTP:

```bash
python -m http.server 8000
```

Open http://localhost:8000. Internet access is needed for map tiles and the Leaflet CDN. The site is plain HTML/CSS/JS with no build step, so it can be hosted on GitHub Pages or Vercel as a static site.

## Regenerate the data

1. Run `notebook/install_world_cover.ipynb` once to fetch the WorldCover tiles.
2. Run `notebook/utilization_analysis.ipynb` (writes `results/`).
3. Run `python notebook/build_web_data.py` (writes `data/detail.json`, `data/hotspot_grid.geojson`, `img/utilization_maps.png`).

To rebuild the district and basin layers from the raw CSVs and CAT shapefile, use `notebook/build_data_updated.py` (or the original `build_data.py`). Dependencies: `pandas geopandas scipy requests shapely pyproj`.

## Data sources

| Dataset | Provider |
| --- | --- |
| Crop harvested area (paddy, vegetables, pineapple, sugarcane) | Open Data Provinsi Lampung (BPS), https://opendata.lampungprov.go.id/ |
| Groundwater basins (CAT) and potential | SIH3 Provinsi Lampung, https://sih3.lampungprov.go.id/ |
| District boundaries | BIG via https://github.com/dmxsan/indonesia-admin-boundaries |
| Land cover | ESA WorldCover 2021 (CC BY 4.0) |

## Limitations

- Water need per hectare and the q1/q2 units are **assumptions** (see the notebook parameters), so the stress ratio ranks districts rather than measuring real extraction.
- Cropland share comes from 2021 land cover; crop statistics are from 2025.
- Open land in cells with headroom is a candidate screen only; check it is not protected or forest.
- Some districts have no mapped CAT or are urban, and are classified separately.
