#!/usr/bin/env python3
"""
Builds compact, aligned JSON datasets for the Tahoe & Truckee market from `data/raw/tahoe/`:
  - public/data/tahoe/summary.json
  - public/data/tahoe/regions_index.json
  - public/data/tahoe/geo.json        (19 ZCTA polygons + Lake Tahoe water body)
  - public/data/tahoe/nhoods/*.json   (per-region historical Redfin + Zillow series)
  - public/data/tahoe/sample_listings.json
"""

import csv
import json
import os
import re
from collections import defaultdict

RAW_DIR = "data/raw/tahoe"
PUB_DIR = "public/data/tahoe"

PROPERTY_TYPES = [
    "All Residential",
    "Single Family Residential",
    "Condo/Co-op",
    "Townhouse",
    "Multi-Family (2-4 Units)",
]

# 19 ZCTA map regions: zip -> (Canonical Name, District, State, Core Basin?, Aliases)
ZIP_META = {
    "96161": ("Truckee", "Truckee / Donner (CA)", "CA", True, ["96161", "96160", "96162", "Truckee, CA"]),
    "95728": ("Soda Springs / Donner Summit", "Donner Summit (CA)", "CA", True, ["95728", "Soda Springs", "Norden", "Serene Lakes", "Sugar Bowl"]),
    "96146": ("Olympic Valley", "Palisades / Ski Corridor (CA)", "CA", True, ["96146", "Squaw Valley", "Palisades Tahoe"]),
    "96145": ("Tahoe City", "North & West Shore (CA)", "CA", True, ["96145", "Sunnyside-Tahoe City", "Alpine Meadows", "Tahoe City, CA"]),
    "96140": ("Carnelian Bay", "North Shore (CA)", "CA", True, ["96140", "Carnelian Bay, CA"]),
    "96148": ("Tahoe Vista", "North Shore (CA)", "CA", True, ["96148", "Tahoe Vista, CA"]),
    "96143": ("Kings Beach", "North Shore (CA)", "CA", True, ["96143", "Kings Beach, CA", "Brockway"]),
    "96141": ("Homewood", "West Shore (CA)", "CA", True, ["96141", "Homewood, CA", "Chambers Landing"]),
    "96142": ("Tahoma", "West Shore (CA)", "CA", True, ["96142", "Tahoma, CA", "Meeks Bay"]),
    "96150": ("South Lake Tahoe", "South Shore (CA)", "CA", True, ["96150", "96151", "96155", "96158", "South Lake Tahoe, CA", "Tahoe Keys", "Al Tahoe", "Fallen Leaf"]),
    "89451": ("Incline Village", "North Shore (NV)", "NV", True, ["89451", "89450", "Incline Village, NV"]),
    "89402": ("Crystal Bay", "North Shore (NV)", "NV", True, ["89402", "Crystal Bay, NV"]),
    "89413": ("Glenbrook", "East Shore (NV)", "NV", True, ["89413", "Glenbrook, NV"]),
    "89448": ("Zephyr Cove", "East Shore (NV)", "NV", True, ["89448", "Zephyr Cove, NV"]),
    "89449": ("Stateline", "South Shore (NV)", "NV", True, ["89449", "Stateline, NV"]),
    "96126": ("Sierraville", "Sierra Valley (CA)", "CA", False, ["96126", "Sierraville, CA", "Sierra Valley"]),
    "96120": ("Markleeville / Kirkwood", "Alpine County (CA)", "CA", False, ["96120", "Markleeville", "Kirkwood", "Woodfords"]),
    "89423": ("Minden", "Carson Valley (NV)", "NV", False, ["89423", "Minden, NV"]),
    "89460": ("Gardnerville", "Carson Valley (NV)", "NV", False, ["89460", "89410", "Gardnerville, NV", "Gardnerville Ranchos"]),
}

SUBCITY_META = {
    "Meyers, CA": ("Meyers", "South Shore (CA)", "CA", ["Meyers", "Meyers, CA"]),
    "Dollar Point, CA": ("Dollar Point", "North Shore (CA)", "CA", ["Dollar Point", "Dollar Point, CA"]),
    "Kingsbury, NV": ("Kingsbury", "South Shore (NV)", "NV", ["Kingsbury", "Kingsbury Grade", "Kingsbury, NV"]),
    "Round Hill Village, NV": ("Round Hill Village", "East Shore (NV)", "NV", ["Round Hill", "Round Hill Village"]),
    "Skyland, NV": ("Skyland", "East Shore (NV)", "NV", ["Skyland", "Skyland, NV"]),
}

NHOOD_ID_META = {
    "56403": ("Tahoe Donner", "Truckee Communities (CA)", "CA", ["Tahoe Donner"]),
    "213999": ("Martis Camp", "Truckee Communities (CA)", "CA", ["Martis Camp"]),
    "215621": ("Northstar", "Truckee / Ski Resorts (CA)", "CA", ["Northstar", "Northstar-at-Tahoe"]),
    "308759": ("Northstar", "Truckee / Ski Resorts (CA)", "CA", ["Northstar", "Northstar-at-Tahoe"]),
    "498242": ("Donner Lake", "Truckee Communities (CA)", "CA", ["Donner Lake"]),
    "497581": ("Gray's Crossing", "Truckee Communities (CA)", "CA", ["Grays Crossing", "Gray's Crossing"]),
    "56687": ("Lahontan", "Truckee Communities (CA)", "CA", ["Lahontan"]),
    "498246": ("Prosser", "Truckee Communities (CA)", "CA", ["Prosser", "Prosser Lakeview"]),
    "498248": ("Downtown Truckee", "Truckee Communities (CA)", "CA", ["Downtown Truckee"]),
}


def slugify(name: str) -> str:
    s = name.lower().replace("&", "and")
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return s


def to_float(val):
    if val is None:
        return None
    s = str(val).strip()
    if not s or s.upper() == "NA":
        return None
    try:
        return float(s)
    except ValueError:
        return None


def load_fred_rates():
    def parse_file(path):
        monthly_buckets = defaultdict(list)
        latest_val, latest_date = None, None
        with open(path, encoding="utf-8") as f:
            for row in csv.DictReader(f):
                dt = row.get("observation_date") or row.get("DATE")
                vals = [v for k, v in row.items() if k not in ("observation_date", "DATE")]
                v = to_float(vals[0]) if vals else None
                if dt and v is not None:
                    monthly_buckets[dt[:7]].append(v)
                    latest_val, latest_date = v, dt
        monthly = {ym: round(sum(vs) / len(vs), 2) for ym, vs in sorted(monthly_buckets.items())}
        return monthly, latest_val, latest_date

    p30 = os.path.join(RAW_DIR, "mortgage30us.csv")
    p15 = os.path.join(RAW_DIR, "mortgage15us.csv")
    if not os.path.exists(p30):
        p30 = os.path.join("data/raw", "mortgage30us.csv")
        p15 = os.path.join("data/raw", "mortgage15us.csv")
    m30, l30, d30 = parse_file(p30)
    m15, l15, d15 = parse_file(p15)
    return {
        "latest30": l30,
        "latest30Date": d30,
        "latest15": l15,
        "latest15Date": d15,
        "monthly30": m30,
        "monthly15": m15,
    }


def extract_redfin_point(row, monthly30):
    date = row.get("PERIOD END")
    if not date or len(date) < 10:
        return None
    homes_sold = to_float(row.get("HOMES SOLD"))
    active = to_float(row.get("ACTIVE LISTINGS"))
    inventory = to_float(row.get("INVENTORY"))
    new_listings = to_float(row.get("NEW LISTINGS"))
    pending = to_float(row.get("PENDING SALES"))
    sale_price = to_float(row.get("MEDIAN SALE PRICE NSA ($)"))
    list_price = to_float(row.get("MEDIAN NEW LISTING PRICE ($)"))

    turnover = None
    if homes_sold is not None and active and active > 0:
        turnover = round((homes_sold / active) * 100.0, 1)

    def rfloat(col, digits=1):
        v = to_float(row.get(col))
        return round(v, digits) if v is not None else None

    return {
        "date": date,
        "medianSalePrice": round(sale_price) if sale_price is not None else None,
        "salePriceYoy": rfloat("MEDIAN SALE PRICE NSA YOY (%)", 2),
        "medianListPrice": round(list_price) if list_price is not None else None,
        "salePpsf": rfloat("MEDIAN SALE PRICE PER SQ.FT. ($)", 1),
        "listPpsf": rfloat("MEDIAN NEW LISTING PRICE PER SQ.FT. ($)", 1),
        "saleToList": rfloat("AVERAGE SALE TO LIST RATIO (%)", 2),
        "pctAboveList": rfloat("SHARE SOLD ABOVE ORIGINAL LIST (%)", 1),
        "homesSold": round(homes_sold) if homes_sold is not None else None,
        "newListings": round(new_listings) if new_listings is not None else None,
        "activeListings": round(active) if active is not None else None,
        "inventory": round(inventory) if inventory is not None else None,
        "pendingSales": round(pending) if pending is not None else None,
        "monthsOfSupply": rfloat("MONTHS OF SUPPLY", 1),
        "medianDom": round(to_float(row.get("MEDIAN DAYS ON MARKET (DAYS)")))
        if to_float(row.get("MEDIAN DAYS ON MARKET (DAYS)")) is not None
        else None,
        "pctOffIn2Weeks": rfloat("PERCENT OFF MARKET IN TWO WEEKS (%)", 1),
        "turnoverRate": turnover,
        "mortgageRate": monthly30.get(date[:7]),
    }


def latest_non_empty(series):
    if not series:
        return None
    picked = None
    for pt in reversed(series[-3:]):
        if pt.get("medianSalePrice") is not None:
            picked = dict(pt)
            break
    if picked is None:
        picked = dict(series[-1])
    recent_stls = sorted([p["saleToList"] for p in series[-12:] if p.get("saleToList") is not None])
    if recent_stls:
        picked["trailing12mSaleToList"] = recent_stls[len(recent_stls) // 2]
    return picked


def weighted_avg(pairs):
    valid = [(v, w if (w is not None and w > 0) else 1.0) for v, w in pairs if v is not None]
    if not valid:
        return None
    tot_w = sum(w for _, w in valid)
    return sum(v * w for v, w in valid) / tot_w if tot_w > 0 else None


def build_basin_benchmark(rf_data, core_names, monthly30):
    """Aggregate the 15 core Tahoe & Truckee Basin areas into a volume-weighted regional series."""
    by_type = {}
    for pt_name in PROPERTY_TYPES:
        date_bucket = defaultdict(list)
        for name in core_names:
            for dt, pt in rf_data.get(name, {}).get(pt_name, {}).items():
                date_bucket[dt].append(pt)

        series = []
        price_by_date = {}
        for dt in sorted(date_bucket.keys()):
            pts = date_bucket[dt]
            sale_price = weighted_avg([(p.get("medianSalePrice"), p.get("homesSold")) for p in pts])
            list_price = weighted_avg([(p.get("medianListPrice"), p.get("newListings") or p.get("homesSold")) for p in pts])
            sale_ppsf = weighted_avg([(p.get("salePpsf"), p.get("homesSold")) for p in pts])
            list_ppsf = weighted_avg([(p.get("listPpsf"), p.get("newListings") or p.get("homesSold")) for p in pts])
            stl = weighted_avg([(p.get("saleToList"), p.get("homesSold")) for p in pts])
            above = weighted_avg([(p.get("pctAboveList"), p.get("homesSold")) for p in pts])
            dom = weighted_avg([(p.get("medianDom"), p.get("homesSold")) for p in pts])
            mos = weighted_avg([(p.get("monthsOfSupply"), p.get("activeListings") or p.get("homesSold")) for p in pts])
            off2w = weighted_avg([(p.get("pctOffIn2Weeks"), p.get("homesSold")) for p in pts])

            def sum_field(k):
                vals = [p[k] for p in pts if p.get(k) is not None]
                return sum(vals) if vals else None

            sold_sum = sum_field("homesSold")
            active_sum = sum_field("activeListings")
            turnover = round((sold_sum / active_sum) * 100.0, 1) if (sold_sum is not None and active_sum and active_sum > 0) else None

            if sale_price is not None:
                price_by_date[dt[:7]] = sale_price

            # Compute YoY vs 12 months prior
            yr, mo = int(dt[:4]), int(dt[5:7])
            prev_key = f"{yr - 1:04d}-{mo:02d}"
            prev_p = price_by_date.get(prev_key)
            yoy = round(((sale_price / prev_p) - 1.0) * 100.0, 2) if (sale_price and prev_p) else None

            if sale_price is None and sold_sum is None:
                continue

            series.append({
                "date": dt,
                "medianSalePrice": round(sale_price) if sale_price is not None else None,
                "salePriceYoy": yoy,
                "medianListPrice": round(list_price) if list_price is not None else None,
                "salePpsf": round(sale_ppsf, 1) if sale_ppsf is not None else None,
                "listPpsf": round(list_ppsf, 1) if list_ppsf is not None else None,
                "saleToList": round(stl, 2) if stl is not None else None,
                "pctAboveList": round(above, 1) if above is not None else None,
                "homesSold": round(sold_sum) if sold_sum is not None else None,
                "newListings": round(sum_field("newListings")) if sum_field("newListings") is not None else None,
                "activeListings": round(active_sum) if active_sum is not None else None,
                "inventory": round(sum_field("inventory")) if sum_field("inventory") is not None else None,
                "pendingSales": round(sum_field("pendingSales")) if sum_field("pendingSales") is not None else None,
                "monthsOfSupply": round(mos, 1) if mos is not None else None,
                "medianDom": round(dom) if dom is not None else None,
                "pctOffIn2Weeks": round(off2w, 1) if off2w is not None else None,
                "turnoverRate": turnover,
                "mortgageRate": monthly30.get(dt[:7]),
            })

        by_type[pt_name] = {
            "latest": latest_non_empty(series),
            "series": series,
        }
    return by_type


def load_zillow_zips():
    zhvi_by_canon = defaultdict(lambda: {"all": [], "sfr": [], "condo": []})
    for kind in ("all", "sfr", "condo"):
        p = os.path.join(RAW_DIR, f"zillow_zip_{kind}.csv")
        if not os.path.exists(p):
            continue
        with open(p, encoding="utf-8") as f:
            reader = csv.DictReader(f)
            date_cols = [c for c in (reader.fieldnames or []) if re.match(r"^20\d\d-\d\d-\d\d$", c) and c >= "2010-01-01"]
            for row in reader:
                z = (row.get("RegionName") or "").strip()
                if z not in ZIP_META:
                    continue
                canon = ZIP_META[z][0]
                pts = []
                for dc in date_cols:
                    v = to_float(row.get(dc))
                    if v is not None:
                        pts.append({"date": dc, "value": round(v)})
                if pts:
                    zhvi_by_canon[canon][kind] = pts
    return zhvi_by_canon


def load_redfin_all(monthly30):
    rf_data = defaultdict(lambda: defaultdict(dict))  # canon -> prop_type -> date -> point

    def ingest_csv(path, key_resolver, is_by_type=False):
        if not os.path.exists(path):
            return
        with open(path, encoding="utf-8", errors="replace") as f:
            for row in csv.DictReader(f):
                if str(row.get("IS SEASONALLY ADJUSTED", "")).lower() == "true":
                    continue
                canon = key_resolver(row)
                if not canon:
                    continue
                pt_name = row.get("PROPERTY TYPE") if is_by_type else "All Residential"
                if pt_name not in PROPERTY_TYPES:
                    continue
                pt = extract_redfin_point(row, monthly30)
                if not pt:
                    continue
                # If duplicate IDs map to same canon (e.g. Northstar), prefer row with larger homesSold
                existing = rf_data[canon][pt_name].get(pt["date"])
                if existing is None or (pt.get("homesSold") or 0) >= (existing.get("homesSold") or 0):
                    rf_data[canon][pt_name][pt["date"]] = pt

    ingest_csv(
        os.path.join(RAW_DIR, "redfin_tahoe_zips_all.csv"),
        lambda r: ZIP_META.get((r.get("REGION NAME") or "").strip(), (None,))[0],
        is_by_type=False,
    )
    ingest_csv(
        os.path.join(RAW_DIR, "redfin_tahoe_zips_by_type.csv"),
        lambda r: ZIP_META.get((r.get("REGION NAME") or "").strip(), (None,))[0],
        is_by_type=True,
    )
    ingest_csv(
        os.path.join(RAW_DIR, "redfin_tahoe_subcities_all.csv"),
        lambda r: SUBCITY_META.get((r.get("REGION NAME") or "").strip(), (None,))[0],
        is_by_type=False,
    )
    ingest_csv(
        os.path.join(RAW_DIR, "redfin_tahoe_subcities_by_type.csv"),
        lambda r: SUBCITY_META.get((r.get("REGION NAME") or "").strip(), (None,))[0],
        is_by_type=True,
    )
    ingest_csv(
        os.path.join(RAW_DIR, "redfin_tahoe_nhoods_all.csv"),
        lambda r: NHOOD_ID_META.get(str(r.get("REGION ID") or "").strip(), (None,))[0],
        is_by_type=False,
    )
    ingest_csv(
        os.path.join(RAW_DIR, "redfin_tahoe_nhoods_by_type.csv"),
        lambda r: NHOOD_ID_META.get(str(r.get("REGION ID") or "").strip(), (None,))[0],
        is_by_type=True,
    )
    return rf_data


def round_coords(coords):
    if isinstance(coords[0], (int, float)):
        return [round(coords[0], 4), round(coords[1], 4)]
    return [round_coords(c) for c in coords]


def main():
    os.makedirs(os.path.join(PUB_DIR, "nhoods"), exist_ok=True)
    print("Loading FRED mortgage rates...", flush=True)
    rates = load_fred_rates()

    print("Loading Zillow Tahoe/Truckee ZIP ZHVI...", flush=True)
    zhvi_by_canon = load_zillow_zips()

    print("Loading Redfin Tahoe/Truckee ZIP, sub-city & community series...", flush=True)
    rf_data = load_redfin_all(rates["monthly30"])

    # Build canonical metadata table for all regions
    meta_by_canon = {}
    core_names = []
    for z, (canon, dist, st, is_core, aliases) in ZIP_META.items():
        meta_by_canon[canon] = {"district": dist, "state": st, "zip": z, "aliases": aliases}
        if is_core:
            core_names.append(canon)
    for _, (canon, dist, st, aliases) in SUBCITY_META.items():
        meta_by_canon.setdefault(canon, {"district": dist, "state": st, "zip": "", "aliases": aliases})
    for _, (canon, dist, st, aliases) in NHOOD_ID_META.items():
        meta_by_canon.setdefault(canon, {"district": dist, "state": st, "zip": "", "aliases": aliases})

    print("Computing Tahoe & Truckee Basin regional benchmark...", flush=True)
    basin_by_type = build_basin_benchmark(rf_data, core_names, rates["monthly30"])

    regions_list = []
    regions_by_name = {}
    slug_by_canon = {}

    for canon in sorted(set(rf_data.keys()) | set(zhvi_by_canon.keys())):
        slug = slugify(canon)
        slug_by_canon[canon] = slug
        by_type = {}
        has_redfin = False
        for pt_name in PROPERTY_TYPES:
            dmap = rf_data[canon].get(pt_name, {})
            if dmap:
                has_redfin = True
                arr = [dmap[d] for d in sorted(dmap.keys())]
                by_type[pt_name] = {
                    "latest": latest_non_empty(arr),
                    "series": arr,
                }
        zhvi = zhvi_by_canon.get(canon, {})
        has_zillow = any(bool(zhvi.get(k)) for k in ("all", "sfr", "condo"))
        zhvi_latest = (
            {k: (zhvi[k][-1]["value"] if zhvi.get(k) else None) for k in ("all", "sfr", "condo")}
            if has_zillow
            else None
        )
        if not has_redfin and not has_zillow:
            continue

        m = meta_by_canon.get(canon, {"district": "Tahoe Basin", "state": "CA", "zip": "", "aliases": []})
        rec = {
            "slug": slug,
            "name": canon,
            "district": m["district"],
            "state": m["state"],
            "zip": m["zip"],
            "aliases": sorted(set(m["aliases"])),
            "hasRedfin": has_redfin,
            "hasZillow": has_zillow,
            "byType": by_type,
            "zhviLatest": zhvi_latest,
            "zhviSeries": {k: zhvi.get(k, []) for k in ("all", "sfr", "condo")} if has_zillow else {},
        }
        regions_list.append(rec)
        regions_by_name[canon] = rec

    # Build GeoJSON: 19 ZCTA polygons + Lake Tahoe water body overlay
    geo_features = []
    matched_geo_count = 0
    zcta_path = os.path.join(RAW_DIR, "tahoe_zctas.geojson")
    if os.path.exists(zcta_path):
        raw_gj = json.load(open(zcta_path, encoding="utf-8"))
        for feat in raw_gj.get("features", []):
            geom = feat.get("geometry")
            z = str((feat.get("properties") or {}).get("ZCTA5") or "").strip()
            if not geom or z not in ZIP_META:
                continue
            canon, dist, st, _, _ = ZIP_META[z]
            matched = canon in regions_by_name
            if matched:
                matched_geo_count += 1
            geo_features.append({
                "type": "Feature",
                "properties": {
                    "rawName": z,
                    "zip": z,
                    "name": canon,
                    "district": dist,
                    "state": st,
                    "slug": slug_by_canon.get(canon, slugify(canon)),
                    "matched": matched,
                    "isWater": False,
                },
                "geometry": {
                    "type": geom["type"],
                    "coordinates": round_coords(geom["coordinates"]),
                },
            })

    def coords_in_tahoe_bbox(coords):
        if isinstance(coords[0], (int, float)):
            lon, lat = coords[0], coords[1]
            return -120.30 <= lon <= -119.80 and 38.80 <= lat <= 39.35
        return all(coords_in_tahoe_bbox(c) for c in coords)

    lake_path = os.path.join(RAW_DIR, "lake_tahoe_water.geojson")
    if os.path.exists(lake_path):
        lake_gj = json.load(open(lake_path, encoding="utf-8"))
        for i, feat in enumerate(lake_gj.get("features", [])):
            geom = feat.get("geometry")
            if not geom or not coords_in_tahoe_bbox(geom["coordinates"]):
                continue
            geo_features.append({
                "type": "Feature",
                "properties": {
                    "name": "Lake Tahoe",
                    "slug": f"lake-tahoe-water-{i}",
                    "matched": False,
                    "isWater": True,
                },
                "geometry": {
                    "type": geom["type"],
                    "coordinates": round_coords(geom["coordinates"]),
                },
            })

    latest_redfin_period = (
        basin_by_type.get("All Residential", {}).get("latest", {}) or {}
    ).get("date", "2026-10-31")

    summary_payload = {
        "meta": {
            "city": "Lake Tahoe & Truckee",
            "latestRedfinPeriod": latest_redfin_period,
            "neighborhoodCount": len(regions_list),
            "geoMatchedCount": matched_geo_count,
            "propertyTypes": PROPERTY_TYPES,
        },
        "mortgageRates": rates,
        "city": {
            "name": "Tahoe & Truckee Basin",
            "byType": basin_by_type,
        },
    }

    compact_index = {
        "propertyTypes": PROPERTY_TYPES,
        "count": len(regions_list),
        "neighborhoods": [
            {
                "slug": n["slug"],
                "name": n["name"],
                "district": n["district"],
                "state": n["state"],
                "zip": n["zip"],
                "aliases": n["aliases"],
                "hasRedfin": n["hasRedfin"],
                "hasZillow": n["hasZillow"],
                "latestByType": {pt: val["latest"] for pt, val in (n.get("byType") or {}).items()},
                "zhviLatest": n.get("zhviLatest"),
            }
            for n in regions_list
        ],
    }

    geo_payload = {
        "type": "FeatureCollection",
        "features": geo_features,
    }

    with open(os.path.join(PUB_DIR, "summary.json"), "w", encoding="utf-8") as f:
        json.dump(summary_payload, f, separators=(",", ":"))
    with open(os.path.join(PUB_DIR, "regions_index.json"), "w", encoding="utf-8") as f:
        json.dump(compact_index, f, separators=(",", ":"))
    with open(os.path.join(PUB_DIR, "geo.json"), "w", encoding="utf-8") as f:
        json.dump(geo_payload, f, separators=(",", ":"))
    with open(os.path.join(PUB_DIR, "sample_listings.json"), "w", encoding="utf-8") as f:
        json.dump([], f)
    for n in regions_list:
        with open(os.path.join(PUB_DIR, "nhoods", f"{n['slug']}.json"), "w", encoding="utf-8") as f:
            json.dump(n, f, separators=(",", ":"))

    print(f"Done! Built {len(regions_list)} Tahoe & Truckee regions ({matched_geo_count} ZCTA polygons + Lake Tahoe water).")
    for fn in ("summary.json", "regions_index.json", "geo.json"):
        sz = os.path.getsize(os.path.join(PUB_DIR, fn)) / 1024
        print(f"  public/data/tahoe/{fn:22s} -> {sz:8.1f} KB")
    print(f"  public/data/tahoe/nhoods/*.json       -> {len(regions_list)} split files")


if __name__ == "__main__":
    main()
