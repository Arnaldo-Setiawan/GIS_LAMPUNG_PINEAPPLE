"""
Build the extra web data used by the map page (index.html) and analysis page (analysis.html).

Run AFTER notebook/utilization_analysis.ipynb has produced the files in results/.

Reads : raw/*.csv, results/district_utilization.csv, results/basin_utilization.csv,
        results/hotspot_grid.geojson, data/districts.geojson
Writes: data/detail.json, data/hotspot_grid.geojson, img/utilization_maps.png
"""
import json, re, shutil
from pathlib import Path
import numpy as np, pandas as pd

ROOT = Path(__file__).resolve().parent.parent
RAW, RES, DATA = ROOT / "raw", ROOT / "results", ROOT / "data"
(ROOT / "img").mkdir(exist_ok=True)

OVER, NEAR, LOW_CROP_SHARE = 0.60, 0.35, 10
PADDY_M3_HA, HORTI_M3_HA = 10_000, 4_000

norm = lambda s: re.sub(r"[^a-z]", "", str(s).lower().replace("kota", ""))
num = lambda df: df.replace("-", np.nan).apply(pd.to_numeric, errors="coerce").fillna(0)

districts = json.load(open(DATA / "districts.geojson", encoding="utf-8"))
names = {norm(f["properties"]["district_name"]): f["properties"]["district_name"] for f in districts["features"]}

paddy = pd.read_csv(RAW / "paddy_2025.csv", encoding="utf-8-sig").iloc[:15]
paddy["k"] = paddy.iloc[:, 0].map(norm)

hort = pd.read_csv(RAW / "seasonal_horticulture_area_2025.csv", encoding="utf-8-sig").iloc[:15]
hort["k"] = hort.iloc[:, 0].map(norm)
hcols = [c for c in hort.columns if "(Ha)" in c and "jamur" not in c.lower()]
hnames = {c: re.sub(r"^Luas Panen\s+|\s*\(hektar\).*$", "", c).strip() for c in hcols}
hnum = num(hort[hcols])

raw_pl = pd.read_csv(RAW / "sugarcane_2025.csv", encoding="utf-8-sig", header=None)
pl_names = raw_pl.iloc[2, 1:].tolist()
pl_year = int(raw_pl.iloc[3, 1])
pl = raw_pl.iloc[4:19].copy()
pl["k"] = pl[0].map(norm)
pnum = num(pl.iloc[:, 1:len(pl_names) + 1])

du = pd.read_csv(RES / "district_utilization.csv").set_index("district")
bu = pd.read_csv(RES / "basin_utilization.csv").set_index("basin")
cand = pd.read_csv(RES / "candidate_open_land_by_district.csv", index_col=0).iloc[:, 0]

def nz(v, nd=2):
    return None if v is None or (isinstance(v, float) and not np.isfinite(v)) else round(float(v), nd)

out = {"districts": {}, "basins": {}}
for k, name in names.items():
    r = du.loc[name]
    pr = paddy[paddy.k == k].iloc[0]
    hi = hort.index[hort.k == k][0]
    top_h = hnum.loc[hi].rename(index=hnames).sort_values(ascending=False)
    top_h = [[n, nz(v, 1)] for n, v in top_h.items() if v > 0][:4]
    pi = pl.index[pl.k == k][0]
    pser = pd.Series(pnum.loc[pi].values, index=pl_names).sort_values(ascending=False)
    top_p = [[n, nz(v, 0)] for n, v in pser.items() if v > 0][:4]
    other = max(r.km2 - r.tree_km2 - r.crop_km2 - r.built_km2 - r.open_km2, 0)
    out["districts"][name] = {
        "area_km2": nz(r.km2, 1),
        "land": {"tree": nz(r.tree_km2, 1), "crop": nz(r.crop_km2, 1), "built": nz(r.built_km2, 1),
                 "open": nz(r.open_km2, 1), "other": nz(other, 1)},
        "paddy": {"ha": nz(pr.iloc[1], 0), "yield_kuha": nz(pr.iloc[2], 2), "prod_t": nz(pr.iloc[3], 0)},
        "horti": {"ha": nz(r.horti_ha, 1), "top": top_h},
        "plantation": {"year": pl_year, "total_t": nz(pser.sum(), 0), "top": top_p},
        "water": {"gw_mm3": nz(r.gw_mm3, 1), "demand_mm3": nz(r.demand_in_cat_mm3, 1), "stress": nz(r.stress, 3),
                  "crop_in_cat_frac": nz(r.crop_in_cat_frac, 3)},
        "util": {"class": r["class"], "crop_share_pct": nz(r.crop_share_pct, 1), "built_pct": nz(r.built_pct, 1),
                 "open_km2": nz(r.open_km2, 1), "open_in_headroom_km2": nz(cand.get(name, 0), 1),
                 "intensity": nz(r.intensity, 2), "wc_mismatch": bool(r.wc_mismatch)},
    }
for b, r in bu.iterrows():
    out["basins"][b] = {"area_km2": nz(r.area_km2, 1), "crop_km2": nz(r.crop_km2, 1), "crop_share_pct": nz(r.crop_share_pct, 1),
                        "gw_mm3": nz(r.gw_mm3, 1), "demand_mm3": nz(r.demand_mm3, 1), "stress": nz(r.stress, 3), "class": r["class"]}
out["meta"] = {"over": OVER, "near": NEAR, "low_crop_share": LOW_CROP_SHARE, "paddy_m3_ha": PADDY_M3_HA,
               "horti_m3_ha": HORTI_M3_HA, "worldcover": "ESA WorldCover 10 m v200 (2021)", "crop_year": 2025, "plantation_year": pl_year}

json.dump(out, open(DATA / "detail.json", "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
shutil.copy(RES / "hotspot_grid.geojson", DATA / "hotspot_grid.geojson")
shutil.copy(RES / "utilization_maps.png", ROOT / "img" / "utilization_maps.png")
print("wrote data/detail.json, data/hotspot_grid.geojson, img/utilization_maps.png")
