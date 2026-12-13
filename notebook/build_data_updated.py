"""
Build static GeoJSON and statistics JSON files for the Lampung Agriculture &
Groundwater Basins (CAT) GIS web map.

Supports:
- Pineapple productivity & harvested area (Open Data Lampung)
- Paddy 2025 (`paddy_2025.csv`)
- Seasonal Horticulture harvested area 2025 (`seasonal_horticulture_era_2025.csv`)
- Seasonal Horticulture production 2025 (`seasonal_horticulture_prod_2025.csv`)
- Plantation / Sugarcane multi-header table (`sugarcane_2025.csv`)
- Groundwater basins (Cekungan Air Tanah, CAT) & 15 Lampung district boundaries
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
    "districts_fallback": (
        "https://raw.githubusercontent.com/dmxsan/indonesia-admin-boundaries/"
        "main/processed-data/simplified/03-districts/indonesia_districts.geojson"
    ),
    "cat_txt": (
        "https://sih3.lampungprov.go.id/berkas/uploads/"
        "pP7NzEOMXA0kboqLO7fstQJwjMOLdgto3wWjTJGf.txt"
    ),
}

METRIC_CRS = "EPSG:32748"
WGS84_CRS = "EPSG:4326"

MIN_OVERLAP_AREA_M2 = 50_000.0
MAX_FILE_BYTES = 1_900_000
COORD_DECIMALS = 5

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

PROVINCE_SUMMARY_KEYS = {"provinsi lampung", "lampung", "keterangan"}


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def normalize_district_name(raw_name: Any) -> str | None:
    """Normalize a raw district name using DISTRICT_NAME_LOOKUP."""
    if pd.isna(raw_name):
        return None
    cleaned = re.sub(r"[.\s_]+", " ", str(raw_name).strip().lower())
    if not cleaned or cleaned in PROVINCE_SUMMARY_KEYS or cleaned.startswith("kualitas produksi"):
        return "__PROVINCE_TOTAL__"
    return DISTRICT_NAME_LOOKUP.get(cleaned)


def clean_string_col(series: pd.Series) -> pd.Series:
    """Strip trailing null bytes and whitespace from shapefile string fields."""
    return series.astype(str).str.replace("\x00", "", regex=False).str.strip()


def parse_numeric_series(series: pd.Series) -> pd.Series:
    """Convert numeric strings with '-' or whitespace to float NaN safely."""
    cleaned = (
        series.astype(str)
        .str.strip()
        .replace({"": np.nan, "-": np.nan, "–": np.nan, "—": np.nan, "nan": np.nan, "None": np.nan})
        .str.replace(",", "", regex=False)
    )
    return pd.to_numeric(cleaned, errors="coerce")


def extract_year_columns(df: pd.DataFrame) -> dict[int, str]:
    """Detect year columns formatted either as '2025' or prefixed like 'prod_2025'."""
    year_map: dict[int, str] = {}
    for col in df.columns:
        m = re.match(r"^(?:[a-zA-Z]+_)?(20\d{2})$", str(col).strip())
        if m:
            year_map[int(m.group(1))] = col
    return year_map


def load_pineapple_csv(path_or_url: str) -> tuple[pd.DataFrame, dict[int, str]]:
    """Load a Lampung Open Data pineapple CSV and normalize district names."""
    df = pd.read_csv(path_or_url)
    name_col = next(
        (c for c in ["nama_kabupaten_kota", "kabupaten_kota", "Kabupaten/Kota", "Wilayah", "district", "WADMKK"] if c in df.columns),
        None,
    )
    if name_col is None:
        raise ValueError(f"Could not find district name column in {path_or_url}. Columns: {list(df.columns)}")

    df = df.copy()
    df["district_name"] = df[name_col].map(normalize_district_name)
    df = df[df["district_name"].notna() & (df["district_name"] != "__PROVINCE_TOTAL__")].copy()

    year_cols = extract_year_columns(df)
    for col in year_cols.values():
        df[col] = parse_numeric_series(df[col])

    return df, year_cols


def load_paddy_csv(path_or_url: str | Path) -> pd.DataFrame:
    """
    Parse paddy_2025.csv into a clean district-level table with:
      - paddy_harvested_area_ha
      - paddy_productivity_ku_ha
      - paddy_production_ton
    """
    df = pd.read_csv(path_or_url)
    name_col = next((c for c in ["Kabupaten/Kota", "Wilayah", "kabupaten_kota"] if c in df.columns), df.columns[0])
    df = df.copy()
    df["district_name"] = df[name_col].map(normalize_district_name)
    df = df[df["district_name"].notna() & (df["district_name"] != "__PROVINCE_TOTAL__")].copy()

    area_col = next((c for c in df.columns if "luas panen" in c.lower()), None)
    prod_rate_col = next((c for c in df.columns if "produktivitas" in c.lower()), None)
    total_prod_col = next((c for c in df.columns if "produksi" in c.lower() and "produktivitas" not in c.lower()), None)

    out = pd.DataFrame({"district_name": df["district_name"]})
    out["paddy_harvested_area_ha"] = parse_numeric_series(df[area_col]) if area_col else np.nan
    out["paddy_productivity_ku_ha"] = parse_numeric_series(df[prod_rate_col]) if prod_rate_col else np.nan
    out["paddy_production_ton"] = parse_numeric_series(df[total_prod_col]) if total_prod_col else np.nan
    return out


def _extract_crop_label(col_name: str, prefix_pattern: str) -> str:
    label = re.sub(prefix_pattern, "", col_name, flags=re.IGNORECASE).strip()
    label = re.sub(r"\s*\([^)]*\)\s*$", "", label).strip()
    label = re.sub(r"\s*\([^)]*\)\s*$", "", label).strip()
    return label


def load_horticulture_era_csv(path_or_url: str | Path) -> tuple[pd.DataFrame, dict[str, dict[str, Any]]]:
    """
    Parse seasonal_horticulture_era_2025.csv (harvested area per seasonal horticulture crop).
    Returns a district-level DataFrame and metadata dictionary per crop.
    """
    df = pd.read_csv(path_or_url)
    name_col = next((c for c in ["Kabupaten/Kota", "Wilayah"] if c in df.columns), df.columns[0])
    df = df.copy()
    df["district_name"] = df[name_col].map(normalize_district_name)
    df = df[df["district_name"].notna() & (df["district_name"] != "__PROVINCE_TOTAL__")].copy()

    out = pd.DataFrame({"district_name": df["district_name"]})
    crop_meta: dict[str, dict[str, Any]] = {}

    for col in df.columns:
        if col == name_col or col == "district_name":
            continue
        crop_name = _extract_crop_label(col, r"^luas\s+panen\s+")
        slug = re.sub(r"[^a-z0-9]+", "_", crop_name.lower()).strip("_")
        field_key = f"hort_area_{slug}"
        unit = "m2" if "(meter persegi)" in col.lower() or col.strip().endswith("(M2)") else "ha"
        out[field_key] = parse_numeric_series(df[col])
        crop_meta[slug] = {
            "crop_name": crop_name,
            "field_key": field_key,
            "unit": unit,
            "source_column": col,
        }

    return out, crop_meta


def load_horticulture_prod_csv(path_or_url: str | Path) -> tuple[pd.DataFrame, dict[str, dict[str, Any]]]:
    """
    Parse seasonal_horticulture_prod_2025.csv (production in kuintal / Kw per crop).
    Returns a district-level DataFrame and metadata dictionary per crop.
    """
    df = pd.read_csv(path_or_url)
    name_col = next((c for c in ["Kabupaten/Kota", "Wilayah"] if c in df.columns), df.columns[0])
    df = df.copy()
    df["district_name"] = df[name_col].map(normalize_district_name)
    df = df[df["district_name"].notna() & (df["district_name"] != "__PROVINCE_TOTAL__")].copy()

    out = pd.DataFrame({"district_name": df["district_name"]})
    crop_meta: dict[str, dict[str, Any]] = {}

    for col in df.columns:
        if col == name_col or col == "district_name":
            continue
        crop_name = _extract_crop_label(col, r"^produksi\s+")
        slug = re.sub(r"[^a-z0-9]+", "_", crop_name.lower()).strip("_")
        field_key = f"hort_prod_{slug}"
        out[field_key] = parse_numeric_series(df[col])
        crop_meta[slug] = {
            "crop_name": crop_name,
            "field_key": field_key,
            "unit": "kw",
            "source_column": col,
        }

    return out, crop_meta


def load_sugarcane_csv(path_or_url: str | Path) -> tuple[pd.DataFrame, dict[str, dict[str, Any]]]:
    """
    Parse sugarcane_2025.csv (multi-header plantation production table where row 1
    contains crop names like 'Tebu', 'Kopi Robusta', 'Kelapa Sawit', row 2 has year
    labels like '2022', and data rows start at row 3).
    """
    raw = pd.read_csv(path_or_url)
    if len(raw) < 4:
        raise ValueError(f"Unexpected multi-header structure in {path_or_url}")

    name_col = raw.columns[0]
    crop_row = raw.iloc[1]
    year_row = raw.iloc[2]
    data_rows = raw.iloc[3:].copy()

    data_rows["district_name"] = data_rows[name_col].map(normalize_district_name)
    data_rows = data_rows[data_rows["district_name"].notna() & (data_rows["district_name"] != "__PROVINCE_TOTAL__")].copy()

    out = pd.DataFrame({"district_name": data_rows["district_name"]})
    crop_meta: dict[str, dict[str, Any]] = {}

    for col in raw.columns[1:]:
        crop_label = str(crop_row[col]).strip() if pd.notna(crop_row[col]) else ""
        if not crop_label or crop_label.lower() == "nan":
            continue
        yr_label = str(year_row[col]).strip() if pd.notna(year_row[col]) else ""
        slug = re.sub(r"[^a-z0-9]+", "_", crop_label.lower()).strip("_")
        field_key = f"plantation_ton_{slug}"
        out[field_key] = parse_numeric_series(data_rows[col])
        crop_meta[slug] = {
            "crop_name": crop_label,
            "field_key": field_key,
            "unit": "ton",
            "source_year": yr_label,
            "source_column": col,
        }

    return out, crop_meta


def load_districts_gdf(local_path: Path | None) -> gpd.GeoDataFrame:
    """Load Lampung district boundaries from local file or fallback URLs."""
    gdf: gpd.GeoDataFrame | None = None
    if local_path and local_path.exists():
        gdf = gpd.read_file(local_path)
    else:
        import requests
        for key in ("districts_primary", "districts_fallback"):
            url = SOURCE_URLS[key]
            try:
                resp = requests.get(url, timeout=45)
                if resp.ok:
                    gdf = gpd.GeoDataFrame.from_features(resp.json()["features"], crs=WGS84_CRS)
                    break
            except requests.RequestException:
                continue

    if gdf is None:
        raise RuntimeError("Unable to load district boundaries. Pass --districts <path>.")
    if gdf.crs is None:
        gdf = gdf.set_crs(WGS84_CRS)

    prov_col = next((c for c in ["WADMPR", "PROVINSI", "province", "nama_provinsi"] if c in gdf.columns), None)
    if prov_col:
        gdf = gdf[gdf[prov_col].astype(str).str.strip().str.lower() == "lampung"].copy()

    name_col = next(
        (c for c in ["district_name", "WADMKK", "NAMOBJ", "district", "nama_kabupaten_kota", "NAME_2"] if c in gdf.columns),
        None,
    )
    if name_col is None:
        raise ValueError(f"Could not locate district name property in boundaries. Columns: {list(gdf.columns)}")

    gdf["district_name"] = gdf[name_col].map(normalize_district_name)
    gdf = gdf[gdf["district_name"].notna() & (gdf["district_name"] != "__PROVINCE_TOTAL__")].copy()
    gdf["geometry"] = gdf["geometry"].buffer(0)
    return gdf


def load_cat_gdf(local_path: Path | None) -> gpd.GeoDataFrame:
    """Load CAT groundwater basins from local file or fallback URL."""
    gdf: gpd.GeoDataFrame | None = None
    if local_path and local_path.exists():
        if local_path.suffix.lower() == ".txt":
            data = json.loads(local_path.read_text(encoding="utf-8"))
            gdf = gpd.GeoDataFrame.from_features(data["features"], crs=WGS84_CRS)
        elif local_path.suffix.lower() == ".zip":
            gdf = gpd.read_file(f"zip://{local_path}")
        else:
            gdf = gpd.read_file(local_path)
    else:
        import requests
        resp = requests.get(SOURCE_URLS["cat_txt"], headers={"User-Agent": "Mozilla/5.0"}, timeout=45)
        if not resp.ok:
            raise RuntimeError(f"CAT URL returned HTTP {resp.status_code}. Pass --cat <path>.")
        gdf = gpd.GeoDataFrame.from_features(resp.json()["features"], crs=WGS84_CRS)

    if gdf.crs is None:
        gdf = gdf.set_crs(WGS84_CRS)

    for col in ["kategori", "NAMOBJ", "WADMPR"]:
        if col in gdf.columns:
            gdf[col] = clean_string_col(gdf[col])
    for col in ["luas", "q1", "q2"]:
        if col in gdf.columns:
            gdf[col] = parse_numeric_series(gdf[col])

    gdf["geometry"] = gdf["geometry"].buffer(0)
    return gdf


def round_coords(geom_dict: dict[str, Any], decimals: int = COORD_DECIMALS) -> dict[str, Any]:
    """Recursively round GeoJSON coordinate arrays."""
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
    """Reproject to EPSG:4326, simplify topology-preservingly, round coords, and write GeoJSON."""
    gdf_wgs = gdf.to_crs(WGS84_CRS).copy()
    tolerance = initial_tolerance_deg

    for attempt in range(8):
        candidate = gdf_wgs.copy()
        if tolerance > 0:
            candidate["geometry"] = candidate["geometry"].simplify(tolerance, preserve_topology=True)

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
                elif pd.isna(val) if not isinstance(val, (list, dict, tuple)) else False:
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


def compute_spearman(
    df: pd.DataFrame,
    x_col: str,
    y_col: str,
    pair_id: str,
    label: str,
    x_label: str,
    y_label: str,
    x_unit: str,
    y_unit: str,
) -> dict[str, Any]:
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


def build(
    area_src: str | None,
    prod_src: str | None,
    cat_path: Path | None,
    districts_path: Path | None,
    out_dir: Path,
    paddy_path: Path | None = None,
    hort_era_path: Path | None = None,
    hort_prod_path: Path | None = None,
    sugarcane_path: Path | None = None,
) -> dict[str, Any]:
    """Run spatial overlay, attribute join across all implemented datasets, correlations, and export."""
    districts_gdf = load_districts_gdf(districts_path)
    cat_gdf = load_cat_gdf(cat_path)
    cat_gdf["is_cross_district"] = cat_gdf["kategori"].str.lower().str.contains("lintas", na=False)

    dist_utm = districts_gdf.to_crs(METRIC_CRS).copy()
    cat_utm = cat_gdf.to_crs(METRIC_CRS).copy()
    dist_utm["district_area_km2"] = (dist_utm.geometry.area / 1e6).round(2)

    inter = gpd.overlay(
        dist_utm[["district_name", "district_area_km2", "geometry"]],
        cat_utm[["NAMOBJ", "kategori", "is_cross_district", "luas", "q1", "q2", "geometry"]],
        how="intersection",
        keep_geom_type=False,
    )
    inter["overlap_m2"] = inter.geometry.area
    inter = inter[inter["overlap_m2"] >= MIN_OVERLAP_AREA_M2].copy()

    grouped = (
        inter.groupby(["district_name", "NAMOBJ", "kategori", "is_cross_district"], as_index=False)
        .agg({"overlap_m2": "sum"})
    )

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
    preexisting_basin_cols = [
    c for c in ["basin_count", "basin_coverage_share", "shared_basin_share", "basins", "basin_names"]
    if c in dist_utm.columns
    ]
    if preexisting_basin_cols:
        dist_utm = dist_utm.drop(columns=preexisting_basin_cols)
    dist_merged = dist_utm.merge(pd.DataFrame(district_metrics), on="district_name", how="left")
    common_years: list[int] = [2025]
    latest_year = 2025

    if area_src and prod_src and Path(area_src).exists() and Path(prod_src).exists():
        area_df, area_years = load_pineapple_csv(area_src)
        prod_df, prod_years = load_pineapple_csv(prod_src)
        common_years = sorted(set(area_years) & set(prod_years)) or [2025]
        latest_year = max(common_years)

        area_latest_col = area_years[latest_year]
        prod_latest_col = prod_years[latest_year]

        history_map: dict[str, dict[str, dict[str, float | None]]] = {}
        area_idx = area_df.set_index("district_name")
        prod_idx = prod_df.set_index("district_name")
        for dname in dist_utm["district_name"]:
            a_hist, p_hist = {}, {}
            for y in common_years:
                a_val = area_idx.at[dname, area_years[y]] if dname in area_idx.index else np.nan
                p_val = prod_idx.at[dname, prod_years[y]] if dname in prod_idx.index else np.nan
                a_hist[str(y)] = None if pd.isna(a_val) else float(a_val)
                p_hist[str(y)] = None if pd.isna(p_val) else round(float(p_val), 6)
            history_map[dname] = {"harvested_area": a_hist, "productivity": p_hist}

        dist_merged = (
            dist_merged.merge(
                area_df[["district_name", area_latest_col]].rename(columns={area_latest_col: "harvested_area"}),
                on="district_name",
                how="left",
            )
            .merge(
                prod_df[["district_name", prod_latest_col]].rename(columns={prod_latest_col: "productivity"}),
                on="district_name",
                how="left",
            )
        )
        dist_merged["history"] = dist_merged["district_name"].map(history_map)

    implemented_datasets: dict[str, Any] = {}

    if paddy_path and Path(paddy_path).exists():
        paddy_df = load_paddy_csv(paddy_path)
        dist_merged = dist_merged.merge(paddy_df, on="district_name", how="left")
        implemented_datasets["paddy_2025"] = {
            "source_file": str(paddy_path),
            "columns": ["paddy_harvested_area_ha", "paddy_productivity_ku_ha", "paddy_production_ton"],
            "units": {"harvested_area": "ha", "productivity": "ku/ha", "production": "ton"},
        }

    if hort_era_path and Path(hort_era_path).exists():
        hort_era_df, hort_era_meta = load_horticulture_era_csv(hort_era_path)
        dist_merged = dist_merged.merge(hort_era_df, on="district_name", how="left")
        implemented_datasets["seasonal_horticulture_area_2025"] = {
            "source_file": str(hort_era_path),
            "crop_count": len(hort_era_meta),
            "crops": hort_era_meta,
        }

    if hort_prod_path and Path(hort_prod_path).exists():
        hort_prod_df, hort_prod_meta = load_horticulture_prod_csv(hort_prod_path)
        dist_merged = dist_merged.merge(hort_prod_df, on="district_name", how="left")
        implemented_datasets["seasonal_horticulture_prod_2025"] = {
            "source_file": str(hort_prod_path),
            "crop_count": len(hort_prod_meta),
            "crops": hort_prod_meta,
        }

    if sugarcane_path and Path(sugarcane_path).exists():
        sugar_df, sugar_meta = load_sugarcane_csv(sugarcane_path)
        dist_merged = dist_merged.merge(sugar_df, on="district_name", how="left")
        implemented_datasets["sugarcane_plantation"] = {
            "source_file": str(sugarcane_path),
            "primary_crop_field": "plantation_ton_tebu",
            "crop_count": len(sugar_meta),
            "crops": sugar_meta,
        }

    dist_merged["year"] = latest_year
    dist_merged["basin_names"] = dist_merged["basins"].apply(
        lambda bs: ", ".join(b["name"] for b in bs) if isinstance(bs, list) and bs else "None"
    )


    basin_districts_map: dict[str, list[str]] = {}
    for namobj, grp in grouped.groupby("NAMOBJ"):
        basin_districts_map[namobj] = grp.sort_values("overlap_m2", ascending=False)["district_name"].tolist()

    cat_out = cat_utm.copy()
    cat_out["districts_crossed"] = cat_out["NAMOBJ"].map(lambda n: basin_districts_map.get(n, []))
    cat_out["district_count"] = cat_out["districts_crossed"].apply(len)

    out_dir.mkdir(parents=True, exist_ok=True)

    dist_keep = [
    "district_name", "WADMKK", "KDPKAB", "district_area_km2",
    "year", "harvested_area", "productivity",
    "basin_count", "basin_coverage_share", "shared_basin_share",
    "basin_names", "basins", "history",
    # Optional new fields from the 4 CSVs:
    "paddy_harvested_area_ha", "paddy_productivity_ku_ha", "paddy_production_ton",
    "plantation_ton_tebu",
    "geometry",
    ]
    dist_keep = [c for c in dist_keep if c in dist_merged.columns]

    cat_keep = [
        "objectid", "NAMOBJ", "kategori", "is_cross_district",
        "luas", "q1", "q2", "WADMPR", "districts_crossed", "district_count",
        "geometry",
    ]
    cat_keep = [c for c in cat_keep if c in cat_out.columns]

    export_simplified_geojson(dist_merged[dist_keep], out_dir / "districts.geojson", initial_tolerance_deg=0.001)
    export_simplified_geojson(cat_out[cat_keep], out_dir / "cat.geojson", initial_tolerance_deg=0.001)


    stats_df = dist_merged.drop(columns=["geometry"]).copy()
    correlations: list[dict[str, Any]] = []

    if "harvested_area" in stats_df.columns and "productivity" in stats_df.columns:
        correlations.extend([
            compute_spearman(
                stats_df, "shared_basin_share", "harvested_area",
                "area_vs_shared_basin", "Pineapple harvested area vs. cross-district basin share",
                "Cross-district CAT share", "Harvested area", "%", "clumps",
            ),
            compute_spearman(
                stats_df, "shared_basin_share", "productivity",
                "productivity_vs_shared_basin", "Pineapple productivity vs. cross-district basin share",
                "Cross-district CAT share", "Productivity", "%", "ton/tree",
            ),
            compute_spearman(
                stats_df, "harvested_area", "productivity",
                "area_vs_productivity", "Pineapple harvested area vs. productivity",
                "Harvested area", "Productivity", "clumps", "ton/tree",
            ),
        ])

    if "paddy_harvested_area_ha" in stats_df.columns:
        correlations.append(
            compute_spearman(
                stats_df, "shared_basin_share", "paddy_harvested_area_ha",
                "paddy_area_vs_shared_basin", "Paddy harvested area (2025) vs. cross-district basin share",
                "Cross-district CAT share", "Paddy harvested area", "%", "ha",
            )
        )
    if "paddy_production_ton" in stats_df.columns:
        correlations.append(
            compute_spearman(
                stats_df, "shared_basin_share", "paddy_production_ton",
                "paddy_prod_vs_shared_basin", "Paddy production (2025) vs. cross-district basin share",
                "Cross-district CAT share", "Paddy production", "%", "ton",
            )
        )
    if "plantation_ton_tebu" in stats_df.columns:
        correlations.append(
            compute_spearman(
                stats_df, "shared_basin_share", "plantation_ton_tebu",
                "sugarcane_tebu_vs_shared_basin", "Sugarcane / Tebu production vs. cross-district basin share",
                "Cross-district CAT share", "Sugarcane (Tebu) production", "%", "ton",
            )
        )

    district_records = []
    for _, r in stats_df.sort_values("district_name").iterrows():
        rec: dict[str, Any] = {
            "district_name": r["district_name"],
            "district_area_km2": float(r["district_area_km2"]),
            "year": int(latest_year),
            "basin_count": int(r["basin_count"]),
            "basin_coverage_share": float(r["basin_coverage_share"]),
            "shared_basin_share": float(r["shared_basin_share"]),
            "basins": r["basins"],
        }
        for extra_col in [
            "harvested_area", "productivity",
            "paddy_harvested_area_ha", "paddy_productivity_ku_ha", "paddy_production_ton",
            "plantation_ton_tebu", "plantation_ton_kelapa_sawit", "plantation_ton_kopi_robusta",
        ]:
            if extra_col in stats_df.columns:
                val = r[extra_col]
                rec[extra_col] = None if pd.isna(val) else round(float(val), 4)
        district_records.append(rec)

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
            "implemented_datasets": implemented_datasets,
        },
        "correlations": correlations,
        "districts": district_records,
    }

    stats_path = out_dir / "stats.json"
    stats_path.write_text(json.dumps(stats_payload, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"[OK] Wrote {stats_path} ({stats_path.stat().st_size / 1024:.1f} KB)")
    return stats_payload


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Build Lampung agriculture + CAT web map datasets.")
    parser.add_argument("--area", default=str(DEFAULT_RAW_DIR / "luas_panen_nanas.csv"))
    parser.add_argument("--prod", default=str(DEFAULT_RAW_DIR / "produktivitas_nanas.csv"))
    parser.add_argument("--cat", default="cat.geojson")
    parser.add_argument("--districts", default="districts.geojson")
    parser.add_argument("--paddy", default="paddy_2025.csv")
    parser.add_argument("--hort-era", default="seasonal_horticulture_era_2025.csv")
    parser.add_argument("--hort-prod", default="seasonal_horticulture_prod_2025.csv")
    parser.add_argument("--sugarcane", default="sugarcane_2025.csv")
    parser.add_argument("--out", default="output_data")
    return parser.parse_args()


if __name__ == "__main__":
    args = parse_args()
    build(
        area_src=args.area,
        prod_src=args.prod,
        cat_path=Path(args.cat) if args.cat and Path(args.cat).exists() else None,
        districts_path=Path(args.districts) if args.districts and Path(args.districts).exists() else None,
        out_dir=Path(args.out),
        paddy_path=Path(args.paddy) if args.paddy and Path(args.paddy).exists() else None,
        hort_era_path=Path(args.hort_era) if args.hort_era and Path(args.hort_era).exists() else None,
        hort_prod_path=Path(args.hort_prod) if args.hort_prod and Path(args.hort_prod).exists() else None,
        sugarcane_path=Path(args.sugarcane) if args.sugarcane and Path(args.sugarcane).exists() else None,
    )
