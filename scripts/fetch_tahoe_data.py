#!/usr/bin/env python3
"""
Lake Tahoe, Truckee & Surrounding Regions Historical Data Fetcher
-----------------------------------------------------------------
Streams official public datasets into `data/raw/tahoe/`:
  1. Redfin Data Center (S3):
     - ZIP-level monthly metrics (All Residential + Property Types) for 19 Tahoe/Truckee/Surrounding ZIPs
     - Neighborhood-level monthly metrics for iconic Truckee/North Tahoe communities
       (Tahoe Donner, Northstar, Martis Camp, Donner Lake, Gray's Crossing, Old Greenwood, Lahontan, Prosser)
     - City-level monthly metrics for basin sub-towns (Meyers, Dollar Point, Kingsbury, Round Hill Village, Skyland)
  2. Zillow Research (CSV): ZIP-level ZHVI (All Homes, Single-Family, Condo/Co-op)
  3. FRED (St. Louis Fed): 30-Year & 15-Year fixed mortgage rates (reuses existing if fresh)
  4. US Census TIGERweb REST API: 19 ZCTA polygons + Lake Tahoe hydrography water polygon

Usage:
  python3 scripts/fetch_tahoe_data.py [--out-dir data/raw/tahoe]
"""

import argparse
import concurrent.futures
import json
import os
import subprocess
import time
import urllib.parse
import urllib.request

REDFIN_BASE = "https://redfin-public-data.s3.us-west-2.amazonaws.com/redfin_data_center"
ZILLOW_BASE = "https://files.zillowstatic.com/research/public_csvs/zhvi"

# 19 contiguous ZCTAs covering Lake Tahoe Basin, Truckee, Donner Summit, Sierra Valley, Alpine & Carson Valley
TAHOE_ZIPS = [
    "96161",  # Truckee
    "95728",  # Soda Springs / Donner Summit
    "96146",  # Olympic Valley
    "96145",  # Tahoe City
    "96140",  # Carnelian Bay
    "96148",  # Tahoe Vista
    "96143",  # Kings Beach
    "96141",  # Homewood
    "96142",  # Tahoma
    "96150",  # South Lake Tahoe
    "89451",  # Incline Village (NV)
    "89402",  # Crystal Bay (NV)
    "89413",  # Glenbrook (NV)
    "89448",  # Zephyr Cove (NV)
    "89449",  # Stateline (NV)
    "96126",  # Sierraville / Sierra Valley
    "96120",  # Markleeville / Kirkwood
    "89423",  # Minden (NV)
    "89460",  # Gardnerville (NV)
]

# Extra Redfin city-level sub-towns inside/adjacent to the basin
TAHOE_SUBCITIES = [
    "Meyers, CA",
    "Dollar Point, CA",
    "Kingsbury, NV",
    "Round Hill Village, NV",
    "Skyland, NV",
]

# Iconic Truckee/Tahoe neighborhoods in Redfin all_neighborhoods.csv (matched by exact REGION ID)
TAHOE_NHOOD_IDS = [
    "56403",   # Tahoe Donner
    "213999",  # Martis Camp
    "215621",  # Northstar
    "308759",  # Northstar (alt ID)
    "498242",  # Donner Lake
    "497581",  # Gray's Crossing
    "498063",  # Old Greenwood
    "56687",   # Lahontan
    "498246",  # Prosser
    "498248",  # Downtown Truckee
    "317808",  # Downtown Tahoe City
]

ZILLOW_ZIP_JOBS = [
    ("zillow_zip_all.csv", f"{ZILLOW_BASE}/Zip_zhvi_uc_sfrcondo_tier_0.33_0.67_sm_sa_month.csv"),
    ("zillow_zip_sfr.csv", f"{ZILLOW_BASE}/Zip_zhvi_uc_sfr_tier_0.33_0.67_sm_sa_month.csv"),
    ("zillow_zip_condo.csv", f"{ZILLOW_BASE}/Zip_zhvi_uc_condo_tier_0.33_0.67_sm_sa_month.csv"),
]


def fetch_tiger_geo(out_dir: str):
    t0 = time.time()
    where = "ZCTA5 IN (" + ",".join(f"'{z}'" for z in TAHOE_ZIPS) + ")"
    qs = urllib.parse.urlencode({
        "where": where,
        "outFields": "ZCTA5,BASENAME,CENTLAT,CENTLON",
        "f": "geojson",
        "outSR": "4326",
        "maxAllowableOffset": "0.002",
    })
    zcta_url = f"https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/PUMA_TAD_TAZ_UGA_ZCTA/MapServer/1/query?{qs}"
    print("Fetching US Census TIGERweb ZCTA polygons (19 Tahoe/Truckee areas)...", flush=True)
    zcta_gj = json.loads(urllib.request.urlopen(zcta_url, timeout=45).read().decode("utf-8"))
    with open(os.path.join(out_dir, "tahoe_zctas.geojson"), "w", encoding="utf-8") as f:
        json.dump(zcta_gj, f, separators=(",", ":"))
    print(f"  -> {len(zcta_gj.get('features', []))} ZCTA polygons saved in {time.time() - t0:.1f}s", flush=True)

    t1 = time.time()
    qs_lake = urllib.parse.urlencode({
        "where": "NAME = 'Lk Tahoe'",
        "geometry": "-120.25,38.88,-119.85,39.30",
        "geometryType": "esriGeometryEnvelope",
        "inSR": "4326",
        "spatialRel": "esriSpatialRelIntersects",
        "outFields": "NAME,AREAWATER",
        "f": "geojson",
        "outSR": "4326",
        "maxAllowableOffset": "0.0015",
    })
    lake_url = f"https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Hydro/MapServer/1/query?{qs_lake}"
    print("Fetching Lake Tahoe hydrography water polygons...", flush=True)
    lake_gj = json.loads(urllib.request.urlopen(lake_url, timeout=45).read().decode("utf-8"))
    with open(os.path.join(out_dir, "lake_tahoe_water.geojson"), "w", encoding="utf-8") as f:
        json.dump(lake_gj, f, separators=(",", ":"))
    print(f"  -> {len(lake_gj.get('features', []))} Lake Tahoe water polygons saved in {time.time() - t1:.1f}s", flush=True)


def fetch_fred(out_dir: str):
    for fn, sid in [("mortgage30us.csv", "MORTGAGE30US"), ("mortgage15us.csv", "MORTGAGE15US")]:
        dest = os.path.join(out_dir, fn)
        fallback = os.path.join("data/raw", fn)
        try:
            url = f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={sid}"
            req = urllib.request.Request(url, headers={"User-Agent": "sf-housing-ledger/1.0"})
            with urllib.request.urlopen(req, timeout=25) as resp:
                data = resp.read()
            with open(dest, "wb") as f:
                f.write(data)
            print(f"[FRED] Downloaded {fn} ({len(data)/1024:.1f} KB)", flush=True)
        except Exception as exc:
            if os.path.exists(fallback):
                with open(fallback, "rb") as src, open(dest, "wb") as dst:
                    dst.write(src.read())
                print(f"[FRED] Reused local {fallback} (live fetch failed: {exc})", flush=True)
            else:
                print(f"[FRED] Warning: could not fetch {fn}: {exc}", flush=True)


def fetch_zillow_zips(out_dir: str):
    zip_set = set(TAHOE_ZIPS)
    for fn, url in ZILLOW_ZIP_JOBS:
        t0 = time.time()
        dest = os.path.join(out_dir, fn)
        print(f"Streaming Zillow {fn}...", flush=True)
        count = 0
        with urllib.request.urlopen(url, timeout=45) as resp:
            lines = (raw.decode("utf-8", errors="replace") for raw in resp)
            header = next(lines)
            with open(dest, "w", encoding="utf-8") as f:
                f.write(header)
                for line in lines:
                    parts = line.split(",", 4)
                    if len(parts) >= 3 and parts[2].strip('"') in zip_set:
                        f.write(line)
                        count += 1
        print(f"  -> {count} Tahoe/Truckee ZIPs saved in {time.time() - t0:.1f}s", flush=True)


def _stream_redfin_job(job: tuple[str, str, str, str, bool]):
    filename, url, regex_pattern, out_dir, resume = job
    dest = os.path.join(out_dir, filename)
    if resume and os.path.exists(dest) and os.path.getsize(dest) > 1024:
        with open(dest, "r", encoding="utf-8", errors="replace") as f:
            n = sum(1 for _ in f)
        print(f"[Redfin] Reusing existing {filename} ({n:,} lines)", flush=True)
        return filename, n

    tmp = dest + ".tmp"
    t0 = time.time()
    print(f"[Redfin] Streaming {filename}...", flush=True)
    # Use rg (SIMD regex) if available, else LC_ALL=C grep -E — 10-20x faster than awk on multi-GB streams
    matcher = f"rg --no-line-number -e '{regex_pattern}'" if subprocess.run(["which", "rg"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0 else f"LC_ALL=C grep -E '{regex_pattern}'"
    cmd = (
        f'set -o pipefail; curl -sS "{url}" | '
        f'{{ IFS= read -r hdr; printf "%s\\n" "$hdr"; {matcher} || true; }} > "{tmp}" && mv "{tmp}" "{dest}"'
    )
    subprocess.run(["bash", "-lc", cmd], check=True)
    with open(dest, "r", encoding="utf-8", errors="replace") as f:
        n = sum(1 for _ in f)
    print(f"[Redfin] -> {filename}: {n:,} lines in {time.time() - t0:.1f}s", flush=True)
    return filename, n


def fetch_redfin_tahoe(out_dir: str, resume: bool = False):
    zip_re = '"Zip","(' + "|".join(TAHOE_ZIPS) + ')"'
    city_re = '"City","(' + "|".join(TAHOE_SUBCITIES) + ')"'
    nhood_re = ',(' + "|".join(TAHOE_NHOOD_IDS) + '),"Neighborhood",'

    jobs = [
        ("redfin_tahoe_zips_all.csv", f"{REDFIN_BASE}/housing_market/monthly/all_zips.csv", zip_re, out_dir, resume),
        ("redfin_tahoe_zips_by_type.csv", f"{REDFIN_BASE}/property_types/monthly/all_zips.csv", zip_re, out_dir, resume),
        ("redfin_tahoe_subcities_all.csv", f"{REDFIN_BASE}/housing_market/monthly/all_cities.csv", city_re, out_dir, resume),
        ("redfin_tahoe_subcities_by_type.csv", f"{REDFIN_BASE}/property_types/monthly/all_cities.csv", city_re, out_dir, resume),
        ("redfin_tahoe_nhoods_all.csv", f"{REDFIN_BASE}/housing_market/monthly/all_neighborhoods.csv", nhood_re, out_dir, resume),
        ("redfin_tahoe_nhoods_by_type.csv", f"{REDFIN_BASE}/property_types/monthly/all_neighborhoods.csv", nhood_re, out_dir, resume),
    ]
    # Run up to 3 concurrent streams for speed without saturating bandwidth/memory
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        futs = [pool.submit(_stream_redfin_job, j) for j in jobs]
        for fut in concurrent.futures.as_completed(futs):
            fut.result()


def main():
    parser = argparse.ArgumentParser(description="Fetch Tahoe & Truckee historical housing datasets")
    parser.add_argument("--out-dir", default="data/raw/tahoe")
    parser.add_argument("--skip-redfin", action="store_true")
    parser.add_argument("--resume", action="store_true", help="Skip already-downloaded non-empty files")
    args = parser.parse_args()

    os.makedirs(args.out_dir, exist_ok=True)
    if not (args.resume and os.path.exists(os.path.join(args.out_dir, "tahoe_zctas.geojson")) and os.path.exists(os.path.join(args.out_dir, "lake_tahoe_water.geojson"))):
        fetch_tiger_geo(args.out_dir)
    if not (args.resume and os.path.exists(os.path.join(args.out_dir, "mortgage30us.csv"))):
        fetch_fred(args.out_dir)
    if not (args.resume and os.path.exists(os.path.join(args.out_dir, "zillow_zip_condo.csv"))):
        fetch_zillow_zips(args.out_dir)
    if not args.skip_redfin:
        fetch_redfin_tahoe(args.out_dir, resume=args.resume)
    print("All Tahoe & Truckee raw datasets fetched successfully.")


if __name__ == "__main__":
    main()
