#!/usr/bin/env python3
"""
San Francisco Housing Market Data Refresh Pipeline
--------------------------------------------------
Streams and filters official public datasets for San Francisco:
  1. Redfin Data Center (S3): Citywide + Neighborhood monthly metrics & property-type splits
  2. Zillow Research (CSV): Neighborhood ZHVI (All Homes, Single-Family, Condo/Co-op)
  3. FRED (St. Louis Fed): 30-Year (MORTGAGE30US) and 15-Year (MORTGAGE15US) fixed mortgage rates
  4. DataSF (data.sf.gov): SF Find Neighborhoods (117 polygons) & Analysis Neighborhoods GeoJSON

Usage:
  python3 scripts/fetch_data.py [--skip-redfin] [--out-dir data/raw]
"""

import argparse
import os
import subprocess
import sys
import time
import urllib.request

REDFIN_BASE = "https://redfin-public-data.s3.us-west-2.amazonaws.com/redfin_data_center"
ZILLOW_BASE = "https://files.zillowstatic.com/research/public_csvs/zhvi"

REDFIN_JOBS = [
    ("redfin_sf_city.csv", f"{REDFIN_BASE}/housing_market/monthly/all_cities.csv", "San Francisco, CA"),
    ("redfin_sf_city_by_type.csv", f"{REDFIN_BASE}/property_types/monthly/all_cities.csv", "San Francisco, CA"),
    ("redfin_sf_neighborhoods_all.csv", f"{REDFIN_BASE}/housing_market/monthly/all_neighborhoods.csv", "San Francisco, CA metro area"),
    ("redfin_sf_neighborhoods_by_type.csv", f"{REDFIN_BASE}/property_types/monthly/all_neighborhoods.csv", "San Francisco, CA metro area"),
]

ZILLOW_JOBS = [
    ("zillow_zhvi_all.csv", f"{ZILLOW_BASE}/Neighborhood_zhvi_uc_sfrcondo_tier_0.33_0.67_sm_sa_month.csv"),
    ("zillow_zhvi_sfr.csv", f"{ZILLOW_BASE}/Neighborhood_zhvi_uc_sfr_tier_0.33_0.67_sm_sa_month.csv"),
    ("zillow_zhvi_condo.csv", f"{ZILLOW_BASE}/Neighborhood_zhvi_uc_condo_tier_0.33_0.67_sm_sa_month.csv"),
]

SIMPLE_DOWNLOADS = [
    ("mortgage30us.csv", "https://fred.stlouisfed.org/graph/fredgraph.csv?id=MORTGAGE30US"),
    ("mortgage15us.csv", "https://fred.stlouisfed.org/graph/fredgraph.csv?id=MORTGAGE15US"),
    ("sf_find2.geojson", "https://data.sf.gov/resource/gfpk-269f.geojson?$limit=200"),
    ("sf_analysis2.geojson", "https://data.sf.gov/resource/ajp5-b2md.geojson?$limit=200"),
]


def download_simple(out_dir: str):
    for filename, url in SIMPLE_DOWNLOADS:
        dest = os.path.join(out_dir, filename)
        t0 = time.time()
        print(f"Downloading {filename} ...", flush=True)
        urllib.request.urlretrieve(url, dest)
        size_kb = os.path.getsize(dest) / 1024
        print(f"  -> {dest} ({size_kb:.1f} KB in {time.time() - t0:.1f}s)", flush=True)


def stream_zillow(out_dir: str):
    for filename, url in ZILLOW_JOBS:
        dest = os.path.join(out_dir, filename)
        t0 = time.time()
        print(f"Streaming {filename} (San Francisco, CA) ...", flush=True)
        with urllib.request.urlopen(url) as resp:
            lines = (raw.decode("utf-8", errors="replace") for raw in resp)
            header = next(lines)
            count = 0
            with open(dest, "w", encoding="utf-8") as f:
                f.write(header)
                for line in lines:
                    if ",San Francisco," in line and ",CA," in line:
                        f.write(line)
                        count += 1
        print(f"  -> {count} SF neighborhoods saved in {time.time() - t0:.1f}s", flush=True)


def stream_redfin(out_dir: str):
    for filename, url, needle in REDFIN_JOBS:
        dest = os.path.join(out_dir, filename)
        t0 = time.time()
        print(f"Streaming {filename} (filter: '{needle}') ...", flush=True)
        cmd = [
            "bash",
            "-lc",
            f'curl -sS "{url}" | awk -v needle="{needle}" \'NR==1 || index($0, needle)\' > "{dest}"',
        ]
        subprocess.run(cmd, check=True)
        with open(dest, "r", encoding="utf-8", errors="replace") as f:
            line_count = sum(1 for _ in f)
        print(f"  -> {line_count:,} lines saved in {time.time() - t0:.1f}s", flush=True)


def main():
    parser = argparse.ArgumentParser(description="Fetch latest SF housing market datasets")
    parser.add_argument("--out-dir", default="data/raw", help="Directory for raw downloaded CSV/GeoJSON files")
    parser.add_argument("--skip-redfin", action="store_true", help="Skip large Redfin S3 streams (refresh FRED/Zillow only)")
    args = parser.parse_args()

    os.makedirs(args.out_dir, exist_ok=True)
    download_simple(args.out_dir)
    stream_zillow(args.out_dir)
    if not args.skip_redfin:
        stream_redfin(args.out_dir)
    print("All raw datasets fetched successfully.")


if __name__ == "__main__":
    main()
