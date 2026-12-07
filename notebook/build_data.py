"""
Build static GeoJSON and statistics JSON files for the Lampung Pineapple &
Groundwater Basins (CAT) GIS web map.

Sources:
1. Pineapple productivity (ton/tree):
   https://opendata.lampungprov.go.id/dataset/produktivitas-nanas-tonpohon
2. Pineapple harvested area (clumps / rumpun):
   https://opendata.lampungprov.go.id/dataset/luas-panen-nanas-rumpun
3. Groundwater basins (Cekungan Air Tanah, CAT):
   https://sih3.lampungprov.go.id/berkas/uploads/pP7NzEOMXA0kboqLO7fstQJwjMOLdgto3wWjTJGf.txt
4. District boundaries (15 kabupaten/kota in Lampung):
   https://github.com/dmxsan/indonesia-admin-boundaries/blob/main/processed-data/02-provinces/with-districts/Lampung.geojson

Usage:
    python notebook/build_data.py
    python notebook/build_data.py --area raw/luas_panen.csv --prod raw/produktivitas.csv --cat raw/CAT.zip
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import pandas as pd
import requests
from scipy.stats import spearmanr
from shapely.geometry import mapping
from shapely.ops import unary_union


# ---------------------------------------------------------------------------
# Configuration & Constants
# ---------------------------------------------------------------------------

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_RAW_DIR = PROJECT_ROOT / "raw"
DEFAULT_OUT_DIR = PROJECT_ROOT / "data"

SOURCE_URLS = {
    "districts_primary": (
        "https://raw.githubusercontent.com/dmxsan/indonesia-admin-boundaries/"
        "main/processed-data/02-provinces/with-districts/Lampung.geojson"
    ),
    # Fallback after repository restructuring into simplified/high-detail tiers
    "districts_fallback": (
        "https://raw.githubusercontent.com/dmxsan/indonesia-admin-boundaries/"
        "main/processed-data/simplified/03-districts/indonesia_districts.geojson"
    ),
    "cat_txt": (
        "https://sih3.lampungprov.go.id/berkas/uploads/"
        "pP7NzEOMXA0kboqLO7fstQJwjMOLdgto3wWjTJGf.txt"
    ),
    "productivity_page": (
        "https://opendata.lampungprov.go.id/dataset/produktivitas-nanas-tonpohon"
    ),
    "harvested_area_page": (
        "https://opendata.lampungprov.go.id/dataset/luas-panen-nanas-rumpun"
    ),
}

# UTM Zone 48S covers Lampung (~103.5E - 106E) in meters for accurate area math
METRIC_CRS = "EPSG:32748"
WGS84_CRS = "EPSG:4326"

# Minimum overlap to ignore topological sliver artifacts along shared borders
MIN_OVERLAP_AREA_M2 = 50_000.0  # 0.05 km^2
MAX_FILE_BYTES = 1_900_000      # Keep comfortably under ~2 MB per file
COORD_DECIMALS = 5

# Lookup table mapping raw variants -> canonical 15 Lampung district names
DISTRICT_NAME_LOOKUP: dict[str, str] = {
    "lampung barat": "Lampung Barat",
    "kab lampung barat": "Lampung Barat",
    "kabupaten lampung barat": "Lampung Barat",
    "tanggamus": "Tanggamus",
    "kab tanggamus": "Tanggamus",
    "kabupaten tanggamus": "Tanggamus",
    "lampung selatan": "Lampung Selatan",
    "kab lampung selatan": "Lampung Selatan",
    "kabupaten lampung selatan": "Lampung Selatan",
    "lampung timur": "Lampung Timur",
    "kab lampung timur": "Lampung Timur",
    "kabupaten lampung timur": "Lampung Timur",
    "lampung tengah": "Lampung Tengah",
    "kab lampung tengah": "Lampung Tengah",
    "kabupaten lampung tengah": "Lampung Tengah",
    "lampung utara": "Lampung Utara",
    "kab lampung utara": "Lampung Utara",
    "kabupaten lampung utara": "Lampung Utara",
    "way kanan": "Way Kanan",
    "kab way kanan": "Way Kanan",
    "kabupaten way kanan": "Way Kanan",
    "tulang bawang": "Tulang Bawang",
    "tulangbawang": "Tulang Bawang",
    "kab tulang bawang": "Tulang Bawang",
    "kabupaten tulang bawang": "Tulang Bawang",
    "pesawaran": "Pesawaran",
    "kab pesawaran": "Pesawaran",
    "kabupaten pesawaran": "Pesawaran",
    "pringsewu": "Pringsewu",
    "kab pringsewu": "Pringsewu",
    "kabupaten pringsewu": "Pringsewu",
    "mesuji": "Mesuji",
    "kab mesuji": "Mesuji",
    "kabupaten mesuji": "Mesuji",
    "tulang bawang barat": "Tulang Bawang Barat",
    "tulangbawang barat": "Tulang Bawang Barat",
    "kab tulang bawang barat": "Tulang Bawang Barat",
    "kabupaten tulang bawang barat": "Tulang Bawang Barat",
    "pesisir barat": "Pesisir Barat",
    "kab pesisir barat": "Pesisir Barat",
    "kabupaten pesisir barat": "Pesisir Barat",
    "bandar lampung": "Bandar Lampung",
    "kota bandar lampung": "Bandar Lampung",
    "bandarlampung": "Bandar Lampung",
    "kota bandarlampung": "Bandar Lampung",
    "metro": "Metro",
    "kota metro": "Metro",
}

PROVINCE_SUMMARY_KEYS = {"provinsi lampung", "lampung"}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def normalize_district_name(raw_name: Any) -> str | None:
    """Normalize a raw district name using DISTRICT_NAME_LOOKUP."""
    if pd.isna(raw_name):
        return None
    cleaned = re.sub(r"[.\s_]+", " ", str(raw_name).strip().lower())
    if cleaned in PROVINCE_SUMMARY_KEYS:
        return "__PROVINCE_TOTAL__"
    return DISTRICT_NAME_LOOKUP.get(cleaned)


def clean_string_col(series: pd.Series) -> pd.Series:
    """Strip trailing null bytes and whitespace from shapefile string fields."""
    return series.astype(str).str.replace("\x00", "", regex=False).str.strip()


def extract_year_columns(df: pd.DataFrame) -> dict[int, str]:
    """
    Detect year columns formatted either as '2025' or prefixed like 'prod_2025'
    or 'luas_2025'. Returns {year_int: column_name}.
    """
    year_map: dict[int, str] = {}
    for col in df.columns:
        m = re.match(r"^(?:[a-zA-Z]+_)?(20\d{2})$", str(col).strip())
        if m:
            year_map[int(m.group(1))] = col
    return year_map


def load_pineapple_csv(path_or_url: str) -> tuple[pd.DataFrame, dict[int, str]]:
    """
    Load a Lampung Open Data pineapple CSV, normalize district names, print any
    unmatched names, and return the cleaned DataFrame plus {year: col} mapping.
    """
    df = pd.read_csv(path_or_url)
    name_col = next(
        (c for c in ["nama_kabupaten_kota", "kabupaten_kota", "district", "WADMKK"] if c in df.columns),
        None,
    )
    if name_col is None:
        raise ValueError(f"Could not find district name column in {path_or_url}. Columns: {list(df.columns)}")

    df = df.copy()
    df["district_name"] = df[name_col].map(normalize_district_name)

    unmatched = df.loc[df["district_name"].isna(), name_col].dropna().tolist()
    if unmatched:
        print(f"[WARN] Unmatched district names in {path_or_url}: {unmatched}")

    # Drop provincial aggregate row and unmatched rows
    df = df[df["district_name"].notna() & (df["district_name"] != "__PROVINCE_TOTAL__")].copy()

    year_cols = extract_year_columns(df)
    for col in year_cols.values():
        df[col] = pd.to_numeric(df[col], errors="coerce")

    return df, year_cols


def load_districts_gdf(local_path: Path | None) -> gpd.GeoDataFrame:
    """
    Load Lampung district boundaries from local file or GitHub repository,
    filter to Lampung Province, normalize district names, and print unmatched.
    """
    gdf: gpd.GeoDataFrame | None = None

    if local_path and local_path.exists():
        print(f"[INFO] Loading district boundaries from local file: {local_path}")
        gdf = gpd.read_file(local_path)
    else:
        for key in ("districts_primary", "districts_fallback"):
            url = SOURCE_URLS[key]
            print(f"[INFO] Trying district boundaries URL: {url}")
            try:
                resp = requests.get(url, timeout=45)
                if resp.ok:
                    gdf = gpd.GeoDataFrame.from_features(resp.json()["features"], crs=WGS84_CRS)
                    break
                print(f"[INFO] URL returned HTTP {resp.status_code}, trying next...")
            except requests.RequestException as exc:
                print(f"[WARN] Failed fetching {url}: {exc}")

    if gdf is None:
        raise RuntimeError(
            "Unable to load district boundaries. Pass --districts <path-to-Lampung.geojson>."
        )

    if gdf.crs is None:
        gdf = gdf.set_crs(WGS84_CRS)

    # Filter to Lampung if national dataset was loaded
    prov_col = next((c for c in ["WADMPR", "PROVINSI", "province", "nama_provinsi"] if c in gdf.columns), None)
    if prov_col:
        gdf = gdf[gdf[prov_col].astype(str).str.strip().str.lower() == "lampung"].copy()

    name_col = next(
        (c for c in ["WADMKK", "NAMOBJ", "district", "nama_kabupaten_kota", "NAME_2"] if c in gdf.columns),
        None,
    )
    if name_col is None:
        raise ValueError(f"Could not locate district name property in boundaries. Columns: {list(gdf.columns)}")

    gdf["district_name"] = gdf[name_col].map(normalize_district_name)
    unmatched = gdf.loc[gdf["district_name"].isna(), name_col].dropna().tolist()
    if unmatched:
        print(f"[WARN] Unmatched district names in boundaries: {unmatched}")

    gdf = gdf[gdf["district_name"].notna() & (gdf["district_name"] != "__PROVINCE_TOTAL__")].copy()
    gdf["geometry"] = gdf["geometry"].buffer(0)
    return gdf


def load_cat_gdf(local_path: Path | None) -> gpd.GeoDataFrame:
    """
    Load CAT groundwater basins from a local .zip/.shp/.geojson/.txt file or
    from the SIH3 Lampung URL.
    """
    gdf: gpd.GeoDataFrame | None = None

    if local_path and local_path.exists():
        print(f"[INFO] Loading CAT basins from local file: {local_path}")
        if local_path.suffix.lower() == ".txt":
            data = json.loads(local_path.read_text(encoding="utf-8"))
            gdf = gpd.GeoDataFrame.from_features(data["features"], crs=WGS84_CRS)
        elif local_path.suffix.lower() == ".zip":
            gdf = gpd.read_file(f"zip://{local_path}")
        else:
            gdf = gpd.read_file(local_path)
    else:
        url = SOURCE_URLS["cat_txt"]
        print(f"[INFO] Fetching CAT basins from {url}")
        resp = requests.get(
            url,
            headers={"User-Agent": "Mozilla/5.0"},
            timeout=45,
        )
        if not resp.ok:
            raise RuntimeError(
                f"CAT URL returned HTTP {resp.status_code}. "
                "Download the CAT GeoJSON/Shapefile manually and pass --cat <path>."
            )
        data = resp.json()
        gdf = gpd.GeoDataFrame.from_features(data["features"], crs=WGS84_CRS)

    if gdf.crs is None:
        gdf = gdf.set_crs(WGS84_CRS)

    for col in ["kategori", "NAMOBJ", "WADMPR"]:
        if col in gdf.columns:
            gdf[col] = clean_string_col(gdf[col])

    for col in ["luas", "q1", "q2"]:
        if col in gdf.columns:
            gdf[col] = pd.to_numeric(gdf[col], errors="coerce")

    gdf["geometry"] = gdf["geometry"].buffer(0)
    return gdf


def round_coords(geom_dict: dict[str, Any], decimals: int = COORD_DECIMALS) -> dict[str, Any]:
    """Recursively round GeoJSON coordinate arrays to `decimals` decimal places."""
    def _round_seq(seq: Any) -> Any:
        if isinstance(seq, (list, tuple)):
            if seq and isinstance(seq[0], (int, float)):
                return [round(float(seq[0]), decimals), round(float(seq[1]), decimals)]
            return [_round_seq(item) for item in seq]
        return seq

    out = dict(geom_dict)
    if "coordinates" in out:
        out["coordinates"] = _round_seq(out["coordinates"])
    return out


def export_simplified_geojson(
    gdf: gpd.GeoDataFrame,
    out_path: Path,
    initial_tolerance_deg: float = 0.0005,
    max_bytes: int = MAX_FILE_BYTES,
) -> int:
    """
    Reproject to EPSG:4326, simplify topology-preservingly until file size is
    below `max_bytes`, round coordinates to 5 decimals, and write GeoJSON.
    """
    gdf_wgs = gdf.to_crs(WGS84_CRS).copy()
    tolerance = initial_tolerance_deg

    for attempt in range(8):
        candidate = gdf_wgs.copy()
        if tolerance > 0:
            candidate["geometry"] = candidate["geometry"].simplify(
                tolerance, preserve_topology=True
            )

        features = []
        for _, row in candidate.iterrows():
            props = {}
            for col in candidate.columns:
                if col == "geometry":
                    continue
                val = row[col]
                if isinstance(val, (np.integer,)):
                    val = int(val)
                elif isinstance(val, (np.floating,)):
                    val = None if np.isnan(val) else float(val)
                elif pd.isna(val) if not isinstance(val, (list, dict)) else False:
                    val = None
                props[col] = val

            features.append({
                "type": "Feature",
                "properties": props,
                "geometry": round_coords(mapping(row.geometry), COORD_DECIMALS),
            })

        payload = json.dumps(
            {"type": "FeatureCollection", "features": features},
            ensure_ascii=False,
            separators=(",", ":"),
        )
        size_bytes = len(payload.encode("utf-8"))
        if size_bytes <= max_bytes or attempt == 7:
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_text(payload, encoding="utf-8")
            print(f"[OK] Wrote {out_path} ({size_bytes / 1024:.1f} KB, tol={tolerance:.5f} deg)")
            return size_bytes

        tolerance *= 1.8

    return 0


def compute_spearman(df: pd.DataFrame, x_col: str, y_col: str, pair_id: str,
                     label: str, x_label: str, y_label: str,
                     x_unit: str, y_unit: str) -> dict[str, Any]:
    """Compute Spearman rank correlation on non-null pairs."""
    valid = df[[x_col, y_col]].dropna()
    n = int(len(valid))
    if n < 3:
        rho, p_val = None, None
    else:
        res = spearmanr(valid[x_col], valid[y_col])
        rho = None if np.isnan(res.statistic) else round(float(res.statistic), 4)
        p_val = None if np.isnan(res.pvalue) else round(float(res.pvalue), 4)

    return {
        "id": pair_id,
        "label": label,
        "x_key": x_col,
        "y_key": y_col,
        "x_label": x_label,
        "y_label": y_label,
        "x_unit": x_unit,
        "y_unit": y_unit,
        "rho": rho,
        "p_value": p_val,
        "n": n,
    }


# ---------------------------------------------------------------------------
# Main Pipeline
# ---------------------------------------------------------------------------

def build(area_src: str, prod_src: str, cat_path: Path | None,
          districts_path: Path | None, out_dir: Path) -> None:
    """Run the full spatial overlay, attribute join, correlation, and export pipeline."""
    area_df, area_years = load_pineapple_csv(area_src)
    prod_df, prod_years = load_pineapple_csv(prod_src)

    common_years = sorted(set(area_years) & set(prod_years))
    if not common_years:
        raise ValueError("No overlapping years found between harvested area and productivity CSVs.")
    latest_year = max(common_years)
    print(f"[INFO] Common years: {common_years} -> using latest year: {latest_year}")

    districts_gdf = load_districts_gdf(districts_path)
    cat_gdf = load_cat_gdf(cat_path)

    # Ensure CAT has explicit cross-district boolean for clarity:
    # "CAT lintas kabupaten/kota" (cross-district) and "CAT lintas provinsi" (cross-province)
    # both span beyond a single district, while "CAT dalam kabupaten/kota" is single-district.
    cat_gdf["is_cross_district"] = (
        cat_gdf["kategori"].str.lower().str.contains("lintas", na=False)
    )

    # Reproject to EPSG:32748 (UTM 48S) for accurate metric area calculations
    dist_utm = districts_gdf.to_crs(METRIC_CRS).copy()
    cat_utm = cat_gdf.to_crs(METRIC_CRS).copy()

    dist_utm["district_area_km2"] = (dist_utm.geometry.area / 1e6).round(2)

    # Spatial intersection in UTM 48S
    inter = gpd.overlay(
        dist_utm[["district_name", "district_area_km2", "geometry"]],
        cat_utm[["NAMOBJ", "kategori", "is_cross_district", "luas", "q1", "q2", "geometry"]],
        how="intersection",
        keep_geom_type=False,
    )
    inter["overlap_m2"] = inter.geometry.area
    inter = inter[inter["overlap_m2"] >= MIN_OVERLAP_AREA_M2].copy()

    # Aggregate overlap area per (district, basin)
    grouped = (
        inter.groupby(["district_name", "NAMOBJ", "kategori", "is_cross_district"], as_index=False)
        .agg({"overlap_m2": "sum"})
    )

    dist_area_map = dist_utm.set_index("district_name")["district_area_km2"].to_dict()

    # Compute per-district basin summary (using geometric union to avoid double counting)
    district_metrics: list[dict[str, Any]] = []
    for _, drow in dist_utm.iterrows():
        dname = drow["district_name"]
        d_area_m2 = float(drow.geometry.area)
        sub_inter = inter[inter["district_name"] == dname]
        sub_grp = grouped[grouped["district_name"] == dname].sort_values("overlap_m2", ascending=False)

        if sub_inter.empty:
            any_cat_pct = 0.0
            cross_cat_pct = 0.0
            basin_list = []
        else:
            any_union = unary_union(sub_inter.geometry.tolist())
            any_cat_pct = round(min(100.0, (any_union.area / d_area_m2) * 100.0), 2)

            cross_geoms = sub_inter.loc[sub_inter["is_cross_district"], "geometry"].tolist()
            if cross_geoms:
                cross_union = unary_union(cross_geoms)
                cross_cat_pct = round(min(100.0, (cross_union.area / d_area_m2) * 100.0), 2)
            else:
                cross_cat_pct = 0.0

            basin_list = [
                {
                    "name": r["NAMOBJ"],
                    "kategori": r["kategori"],
                    "is_cross_district": bool(r["is_cross_district"]),
                    "overlap_km2": round(float(r["overlap_m2"]) / 1e6, 2),
                    "share_pct": round((float(r["overlap_m2"]) / d_area_m2) * 100.0, 2),
                }
                for _, r in sub_grp.iterrows()
            ]

        district_metrics.append({
            "district_name": dname,
            "basin_count": len(basin_list),
            "basin_coverage_share": any_cat_pct,
            "shared_basin_share": cross_cat_pct,
            "basins": basin_list,
        })

    metrics_df = pd.DataFrame(district_metrics)

    # Join latest year + multi-year history from pineapple CSVs
    area_latest_col = area_years[latest_year]
    prod_latest_col = prod_years[latest_year]

    area_sub = area_df[["district_name", area_latest_col]].rename(
        columns={area_latest_col: "harvested_area"}
    )
    prod_sub = prod_df[["district_name", prod_latest_col]].rename(
        columns={prod_latest_col: "productivity"}
    )

    # Preserve multi-year series per district
    history_map: dict[str, dict[str, dict[str, float | None]]] = {}
    area_idx = area_df.set_index("district_name")
    prod_idx = prod_df.set_index("district_name")
    for dname in dist_utm["district_name"]:
        a_hist = {}
        p_hist = {}
        for y in common_years:
            a_val = area_idx.at[dname, area_years[y]] if dname in area_idx.index else np.nan
            p_val = prod_idx.at[dname, prod_years[y]] if dname in prod_idx.index else np.nan
            a_hist[str(y)] = None if pd.isna(a_val) else float(a_val)
            p_hist[str(y)] = None if pd.isna(p_val) else round(float(p_val), 6)
        history_map[dname] = {"harvested_area": a_hist, "productivity": p_hist}

    dist_merged = (
        dist_utm.merge(area_sub, on="district_name", how="left")
        .merge(prod_sub, on="district_name", how="left")
        .merge(metrics_df, on="district_name", how="left")
    )
    dist_merged["year"] = latest_year
    dist_merged["basin_names"] = dist_merged["basins"].apply(
        lambda bs: ", ".join(b["name"] for b in bs) if isinstance(bs, list) and bs else "None"
    )
    dist_merged["history"] = dist_merged["district_name"].map(history_map)

    # Attach districts crossed to each CAT basin feature
    basin_districts_map: dict[str, list[str]] = {}
    for namobj, grp in grouped.groupby("NAMOBJ"):
        ordered = grp.sort_values("overlap_m2", ascending=False)["district_name"].tolist()
        basin_districts_map[namobj] = ordered

    cat_out = cat_utm.copy()
    cat_out["districts_crossed"] = cat_out["NAMOBJ"].map(
        lambda n: basin_districts_map.get(n, [])
    )
    cat_out["district_count"] = cat_out["districts_crossed"].apply(len)

    # Select clean fields for GeoJSON exports
    dist_keep = [
        "district_name", "WADMKK", "KDPKAB", "district_area_km2",
        "year", "harvested_area", "productivity",
        "basin_count", "basin_coverage_share", "shared_basin_share",
        "basin_names", "basins", "history", "geometry",
    ]
    dist_keep = [c for c in dist_keep if c in dist_merged.columns]
    cat_keep = [
        "objectid", "NAMOBJ", "kategori", "is_cross_district",
        "luas", "q1", "q2", "WADMPR", "districts_crossed", "district_count", "geometry",
    ]
    cat_keep = [c for c in cat_keep if c in cat_out.columns]

    out_dir.mkdir(parents=True, exist_ok=True)
    export_simplified_geojson(dist_merged[dist_keep], out_dir / "districts.geojson", initial_tolerance_deg=0.001)
    export_simplified_geojson(cat_out[cat_keep], out_dir / "cat.geojson", initial_tolerance_deg=0.001)

    # Compute Spearman correlations on the 15 districts
    stats_df = dist_merged.drop(columns=["geometry"]).copy()
    correlations = [
        compute_spearman(
            stats_df,
            x_col="shared_basin_share",
            y_col="harvested_area",
            pair_id="area_vs_shared_basin",
            label="Harvested area vs. cross-district basin share",
            x_label="Cross-district CAT share",
            y_label="Harvested area",
            x_unit="%",
            y_unit="clumps",
        ),
        compute_spearman(
            stats_df,
            x_col="shared_basin_share",
            y_col="productivity",
            pair_id="productivity_vs_shared_basin",
            label="Productivity vs. cross-district basin share",
            x_label="Cross-district CAT share",
            y_label="Productivity",
            x_unit="%",
            y_unit="ton/tree",
        ),
        compute_spearman(
            stats_df,
            x_col="harvested_area",
            y_col="productivity",
            pair_id="area_vs_productivity",
            label="Harvested area vs. productivity",
            x_label="Harvested area",
            y_label="Productivity",
            x_unit="clumps",
            y_unit="ton/tree",
        ),
    ]

    district_records = []
    for _, r in stats_df.sort_values("district_name").iterrows():
        district_records.append({
            "district_name": r["district_name"],
            "district_area_km2": float(r["district_area_km2"]),
            "year": int(latest_year),
            "harvested_area": None if pd.isna(r["harvested_area"]) else float(r["harvested_area"]),
            "productivity": None if pd.isna(r["productivity"]) else round(float(r["productivity"]), 4),
            "basin_count": int(r["basin_count"]),
            "basin_coverage_share": float(r["basin_coverage_share"]),
            "shared_basin_share": float(r["shared_basin_share"]),
            "basins": r["basins"],
        })

    stats_payload = {
        "metadata": {
            "province": "Lampung",
            "year": int(latest_year),
            "available_years": common_years,
            "n_districts": len(district_records),
            "metric_crs": METRIC_CRS,
            "export_crs": WGS84_CRS,
            "correlation_method": "Spearman rank correlation (scipy.stats.spearmanr)",
            "cross_district_definition": (
                "CAT basins with kategori containing 'lintas' "
                "(CAT lintas kabupaten/kota and CAT lintas provinsi)"
            ),
        },
        "correlations": correlations,
        "districts": district_records,
    }

    stats_path = out_dir / "stats.json"
    stats_path.write_text(json.dumps(stats_payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[OK] Wrote {stats_path} ({stats_path.stat().st_size / 1024:.1f} KB)")

    print("\n--- Spearman Correlation Summary ---")
    for c in correlations:
        print(f"  {c['label']}: rho = {c['rho']}, p = {c['p_value']}, n = {c['n']}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Build Lampung pineapple + CAT web map datasets.")
    parser.add_argument(
        "--area",
        default=str(DEFAULT_RAW_DIR / "luas_panen_nanas.csv"),
        help="Path or URL to pineapple harvested area CSV (clumps/rumpun).",
    )
    parser.add_argument(
        "--prod",
        default=str(DEFAULT_RAW_DIR / "produktivitas_nanas.csv"),
        help="Path or URL to pineapple productivity CSV (ton/tree).",
    )
    parser.add_argument(
        "--cat",
        default=str(DEFAULT_RAW_DIR / "CAT.zip"),
        help="Path to CAT GeoJSON/.txt or Shapefile .zip (falls back to SIH3 URL if missing).",
    )
    parser.add_argument(
        "--districts",
        default=str(DEFAULT_RAW_DIR / "Lampung.geojson"),
        help="Optional local Lampung district GeoJSON (fetches from GitHub if missing).",
    )
    parser.add_argument(
        "--out",
        default=str(DEFAULT_OUT_DIR),
        help="Output directory for districts.geojson, cat.geojson, and stats.json.",
    )
    return parser.parse_args()


if __name__ == "__main__":
    args = parse_args()
    cat_p = Path(args.cat) if args.cat and Path(args.cat).exists() else None
    dist_p = Path(args.districts) if args.districts and Path(args.districts).exists() else None
    build(
        area_src=args.area,
        prod_src=args.prod,
        cat_path=cat_p,
        districts_path=dist_p,
        out_dir=Path(args.out),
    )
