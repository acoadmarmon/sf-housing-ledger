#!/usr/bin/env python3
"""
Builds compact, aligned JSON datasets for the SF Housing Ledger dashboard from raw CSV/GeoJSON files:
  - server/data/sf_summary.json
  - server/data/sf_neighborhoods.json
  - server/data/sf_geo.json
  - server/data/sample_listings.json
"""

import csv
import json
import os
import re
from collections import defaultdict

RAW_DIR = "data/raw"
OUT_DIR = "server/data"

PROPERTY_TYPES = [
    "All Residential",
    "Single Family Residential",
    "Condo/Co-op",
    "Townhouse",
    "Multi-Family (2-4 Units)",
]

# Explicit alias mappings from Redfin / GeoJSON / Zillow variations -> canonical SF neighborhood name
CANONICAL_ALIAS_MAP = {
    "mission district": "Mission District",
    "mission": "Mission District",
    "marina district": "Marina District",
    "marina": "Marina District",
    "haight-ashbury": "Haight-Ashbury",
    "haight ashbury": "Haight-Ashbury",
    "haight": "Haight-Ashbury",
    "sea cliff": "Sea Cliff",
    "seacliff": "Sea Cliff",
    "laurel heights-jordan park": "Laurel Heights",
    "laurel heights / jordan park": "Laurel Heights",
    "laurel heights": "Laurel Heights",
    "jordan park": "Laurel Heights",
    "downtown san francisco-union square": "Downtown / Union Square",
    "downtown / union square": "Downtown / Union Square",
    "union square": "Downtown / Union Square",
    "mount davidson manor": "Mt. Davidson Manor",
    "mt. davidson manor": "Mt. Davidson Manor",
    "south of market": "South of Market",
    "soma": "South of Market",
    "central waterfront": "Central Waterfront / Dogpatch",
    "dogpatch": "Central Waterfront / Dogpatch",
    "fishermans wharf": "Fisherman's Wharf",
    "fisherman's wharf": "Fisherman's Wharf",
    "st. francis wood": "St. Francis Wood",
    "st francis wood": "St. Francis Wood",
    "west of twin peaks": "Westwood Park",
}

# Broad SF district grouping for clean UI subtitles
DISTRICT_HINTS = {
    "pacific heights": "North",
    "presidio heights": "North",
    "cow hollow": "North",
    "marina district": "North",
    "russian hill": "North",
    "nob hill": "North",
    "lower nob hill": "North",
    "north beach": "North",
    "telegraph hill": "North",
    "chinatown": "North",
    "fisherman's wharf": "North",
    "lower pacific heights": "North",
    "laurel heights": "North",
    "inner richmond": "Northwest",
    "outer richmond": "Northwest",
    "sea cliff": "Northwest",
    "lone mountain": "Northwest",
    "anza vista": "Northwest",
    "lake street": "Northwest",
    "inner sunset": "West",
    "outer sunset": "West",
    "parkside": "West",
    "golden gate heights": "West",
    "forest hill": "West",
    "st. francis wood": "West",
    "west portal": "West",
    "merced manor": "West",
    "parkmerced": "West",
    "lakeshore": "West",
    "stonestown": "West",
    "noe valley": "Central",
    "castro": "Central",
    "mission district": "Central",
    "mission dolores": "Central",
    "hayes valley": "Central",
    "alamo square": "Central",
    "haight-ashbury": "Central",
    "lower haight": "Central",
    "cole valley": "Central",
    "duboce triangle": "Central",
    "corona heights": "Central",
    "buena vista": "Central",
    "twin peaks": "Central",
    "diamond heights": "Central",
    "glen park": "Central",
    "ashbury heights": "Central",
    "western addition": "Central",
    "japantown": "Central",
    "cathedral hill": "Central",
    "civic center": "Downtown / East",
    "tenderloin": "Downtown / East",
    "downtown / union square": "Downtown / East",
    "financial district": "Downtown / East",
    "south of market": "Downtown / East",
    "south beach": "Downtown / East",
    "mission bay": "Downtown / East",
    "potrero hill": "East",
    "central waterfront / dogpatch": "East",
    "bernal heights": "South",
    "sunnyside": "South",
    "excelsior": "South",
    "outer mission": "South",
    "mission terrace": "South",
    "ingleside": "South",
    "ingleside heights": "South",
    "oceanview": "South",
    "crocker amazon": "South",
    "visitacion valley": "South",
    "portola": "South",
    "bayview": "Southeast",
    "hunters point": "Southeast",
    "silver terrace": "Southeast",
    "balboa terrace": "West",
    "mt. davidson manor": "West",
    "miraloma park": "Central",
    "westwood park": "West",
    "westwood highlands": "West",
    "monterey heights": "West",
    "sherwood forest": "West",
    "sunnyside": "South",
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

    m30, l30, d30 = parse_file(os.path.join(RAW_DIR, "mortgage30us.csv"))
    m15, l15, d15 = parse_file(os.path.join(RAW_DIR, "mortgage15us.csv"))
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

    return {
        "date": date,
        "medianSalePrice": round(sale_price) if sale_price is not None else None,
        "salePriceYoy": round(to_float(row.get("MEDIAN SALE PRICE NSA YOY (%)")), 2)
        if to_float(row.get("MEDIAN SALE PRICE NSA YOY (%)")) is not None
        else None,
        "medianListPrice": round(list_price) if list_price is not None else None,
        "salePpsf": round(to_float(row.get("MEDIAN SALE PRICE PER SQ.FT. ($)")), 1)
        if to_float(row.get("MEDIAN SALE PRICE PER SQ.FT. ($)")) is not None
        else None,
        "listPpsf": round(to_float(row.get("MEDIAN NEW LISTING PRICE PER SQ.FT. ($)")), 1)
        if to_float(row.get("MEDIAN NEW LISTING PRICE PER SQ.FT. ($)")) is not None
        else None,
        "saleToList": round(to_float(row.get("AVERAGE SALE TO LIST RATIO (%)")), 2)
        if to_float(row.get("AVERAGE SALE TO LIST RATIO (%)")) is not None
        else None,
        "pctAboveList": round(to_float(row.get("SHARE SOLD ABOVE ORIGINAL LIST (%)")), 1)
        if to_float(row.get("SHARE SOLD ABOVE ORIGINAL LIST (%)")) is not None
        else None,
        "homesSold": round(homes_sold) if homes_sold is not None else None,
        "newListings": round(new_listings) if new_listings is not None else None,
        "activeListings": round(active) if active is not None else None,
        "inventory": round(inventory) if inventory is not None else None,
        "pendingSales": round(pending) if pending is not None else None,
        "monthsOfSupply": round(to_float(row.get("MONTHS OF SUPPLY")), 1)
        if to_float(row.get("MONTHS OF SUPPLY")) is not None
        else None,
        "medianDom": round(to_float(row.get("MEDIAN DAYS ON MARKET (DAYS)")))
        if to_float(row.get("MEDIAN DAYS ON MARKET (DAYS)")) is not None
        else None,
        "pctOffIn2Weeks": round(to_float(row.get("PERCENT OFF MARKET IN TWO WEEKS (%)")), 1)
        if to_float(row.get("PERCENT OFF MARKET IN TWO WEEKS (%)")) is not None
        else None,
        "turnoverRate": turnover,
        "mortgageRate": monthly30.get(date[:7]),
    }


EXCLUDE_REGION_IDS = {"114451", "764788", "762897"}  # Non-SF suburbs sharing SF neighborhood names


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
    # Compute robust trailing 12-month median Sale-to-List to protect against low-N single-month outliers
    recent_stls = sorted([p["saleToList"] for p in series[-12:] if p.get("saleToList") is not None])
    if recent_stls:
        picked["trailing12mSaleToList"] = recent_stls[len(recent_stls) // 2]
    return picked


def load_city_redfin(monthly30):
    by_type = defaultdict(dict)  # pt -> date -> point

    # All Residential from redfin_sf_city.csv
    with open(os.path.join(RAW_DIR, "redfin_sf_city.csv"), encoding="utf-8") as f:
        for row in csv.DictReader(f):
            if row.get("REGION NAME") != "San Francisco, CA":
                continue
            if str(row.get("IS SEASONALLY ADJUSTED", "")).lower() == "true":
                continue
            pt = extract_redfin_point(row, monthly30)
            if pt:
                by_type["All Residential"][pt["date"]] = pt

    # Property type splits from redfin_sf_city_by_type.csv
    city_pt_path = os.path.join(RAW_DIR, "redfin_sf_city_by_type.csv")
    if os.path.exists(city_pt_path):
        with open(city_pt_path, encoding="utf-8") as f:
            for row in csv.DictReader(f):
                if row.get("REGION NAME") != "San Francisco, CA":
                    continue
                if str(row.get("IS SEASONALLY ADJUSTED", "")).lower() == "true":
                    continue
                prop_type = row.get("PROPERTY TYPE")
                if prop_type not in PROPERTY_TYPES:
                    continue
                pt = extract_redfin_point(row, monthly30)
                if pt:
                    by_type[prop_type][pt["date"]] = pt

    result = {}
    for pt_name in PROPERTY_TYPES:
        arr = [by_type[pt_name][d] for d in sorted(by_type[pt_name].keys())]
        result[pt_name] = {
            "latest": latest_non_empty(arr),
            "series": arr,
        }
    return result


def build_sf_whitelist_and_geo():
    geo_raw = json.load(open(os.path.join(RAW_DIR, "sf_find2.geojson"), encoding="utf-8"))
    geo_names = set()
    for feat in geo_raw.get("features", []):
        nm = (feat.get("properties") or {}).get("name")
        if nm:
            geo_names.add(nm)

    zillow_names = set()
    for kind in ("all", "sfr", "condo"):
        p = os.path.join(RAW_DIR, f"zillow_zhvi_{kind}.csv")
        if os.path.exists(p):
            with open(p, encoding="utf-8") as f:
                for row in csv.DictReader(f):
                    if row.get("RegionName"):
                        zillow_names.add(row["RegionName"])

    # Canonical SF neighborhood names
    sf_allowed_lower = {}
    for nm in geo_names | zillow_names:
        low = nm.lower().strip()
        canon = CANONICAL_ALIAS_MAP.get(low, nm)
        sf_allowed_lower[low] = canon
        sf_allowed_lower[canon.lower()] = canon
    for k, v in CANONICAL_ALIAS_MAP.items():
        sf_allowed_lower[k] = v

    return sf_allowed_lower, geo_raw


def load_zillow_zhvi(sf_allowed_lower):
    zhvi_by_canon = defaultdict(lambda: {"all": [], "sfr": [], "condo": []})
    for kind in ("all", "sfr", "condo"):
        p = os.path.join(RAW_DIR, f"zillow_zhvi_{kind}.csv")
        if not os.path.exists(p):
            continue
        with open(p, encoding="utf-8") as f:
            reader = csv.DictReader(f)
            date_cols = [c for c in reader.fieldnames if re.match(r"^20\d\d-\d\d-\d\d$", c)]
            # Keep from 2010 onward for compact, snappy payload (16+ years!)
            date_cols = [c for c in date_cols if c >= "2010-01-01"]
            for row in reader:
                raw_name = (row.get("RegionName") or "").strip()
                canon = sf_allowed_lower.get(raw_name.lower())
                if not canon:
                    continue
                pts = []
                for dc in date_cols:
                    v = to_float(row.get(dc))
                    if v is not None:
                        pts.append({"date": dc, "value": round(v)})
                if pts:
                    zhvi_by_canon[canon][kind] = pts
    return zhvi_by_canon


def load_redfin_neighborhoods(sf_allowed_lower, monthly30):
    # canon -> prop_type -> date -> point
    data = defaultdict(lambda: defaultdict(dict))
    aliases_seen = defaultdict(set)

    # 1. All Residential
    all_path = os.path.join(RAW_DIR, "redfin_sf_neighborhoods_all.csv")
    with open(all_path, encoding="utf-8", errors="replace") as f:
        for row in csv.DictReader(f):
            if str(row.get("IS SEASONALLY ADJUSTED", "")).lower() == "true":
                continue
            if str(row.get("REGION ID", "")).strip() in EXCLUDE_REGION_IDS:
                continue
            raw_name = (row.get("REGION NAME") or "").strip()
            canon = sf_allowed_lower.get(raw_name.lower())
            if not canon:
                continue
            pt = extract_redfin_point(row, monthly30)
            if pt:
                data[canon]["All Residential"][pt["date"]] = pt
                aliases_seen[canon].add(raw_name)

    # 2. By Property Type
    type_path = os.path.join(RAW_DIR, "redfin_sf_neighborhoods_by_type.csv")
    with open(type_path, encoding="utf-8", errors="replace") as f:
        for row in csv.DictReader(f):
            if str(row.get("IS SEASONALLY ADJUSTED", "")).lower() == "true":
                continue
            if str(row.get("REGION ID", "")).strip() in EXCLUDE_REGION_IDS:
                continue
            prop_type = row.get("PROPERTY TYPE")
            if prop_type not in PROPERTY_TYPES:
                continue
            raw_name = (row.get("REGION NAME") or "").strip()
            canon = sf_allowed_lower.get(raw_name.lower())
            if not canon:
                continue
            pt = extract_redfin_point(row, monthly30)
            if pt:
                data[canon][prop_type][pt["date"]] = pt
                aliases_seen[canon].add(raw_name)

    return data, aliases_seen


def round_coords(coords):
    if isinstance(coords[0], (int, float)):
        return [round(coords[0], 4), round(coords[1], 4)]
    return [round_coords(c) for c in coords]


def build_sample_listings(nhoods_by_name):
    """Create 16 realistic late-2026 SF listings grounded in actual Oct 2026 neighborhood list prices."""
    specs = [
        ("428 Jersey St", "Noe Valley", "Single Family Residential", 3, 2.5, 2040, 9, 0, 0.96),
        ("2640 Broadway #4", "Pacific Heights", "Condo/Co-op", 2, 2, 1480, 21, 980, 1.02),
        ("3155 Jackson St", "Pacific Heights", "Single Family Residential", 4, 3.5, 3420, 14, 0, 0.94),
        ("1042 Alabama St", "Mission District", "Single Family Residential", 3, 2, 1790, 11, 0, 0.95),
        ("780 Valencia St #304", "Mission District", "Condo/Co-op", 2, 2, 1160, 29, 720, 0.98),
        ("1348 9th Ave", "Inner Sunset", "Single Family Residential", 3, 2, 1860, 8, 0, 0.93),
        ("3420 Broderick St #201", "Marina District", "Condo/Co-op", 2, 2, 1340, 18, 840, 1.01),
        ("512 Linden St #3B", "Hayes Valley", "Condo/Co-op", 2, 2, 1120, 26, 760, 0.99),
        ("918 Carolina St", "Potrero Hill", "Single Family Residential", 3, 2.5, 2150, 12, 0, 0.97),
        ("333 Main St #18H", "South of Market", "Condo/Co-op", 2, 2, 1210, 44, 1180, 0.96),
        ("284 Cortland Ave", "Bernal Heights", "Single Family Residential", 3, 2, 1680, 10, 0, 0.92),
        ("1840 Vallejo St #502", "Russian Hill", "Condo/Co-op", 2, 2, 1390, 24, 910, 1.00),
        ("622 27th Ave", "Outer Richmond", "Single Family Residential", 3, 2, 1920, 13, 0, 0.95),
        ("455 Chenery St", "Glen Park", "Single Family Residential", 3, 2, 1760, 11, 0, 0.94),
        ("2150 42nd Ave", "Outer Sunset", "Single Family Residential", 3, 2, 1690, 9, 0, 0.96),
        ("1422 Sanchez St", "Noe Valley", "Multi-Family (2-4 Units)", 4, 3, 2740, 17, 0, 0.98),
    ]

    listings = []
    for i, (addr, nh_name, pt, beds, baths, sqft, dom, hoa, price_factor) in enumerate(specs):
        nh = nhoods_by_name.get(nh_name)
        latest_pt = nh["byType"].get(pt, {}).get("latest") if nh else None
        latest_all = nh["byType"].get("All Residential", {}).get("latest") if nh else None
        ref_list = (latest_pt or {}).get("medianListPrice") or (latest_pt or {}).get("medianSalePrice") or (latest_all or {}).get("medianListPrice") or 1450000
        # Round realistically to $995,000 / $1,495,000 style asking price
        raw_ask = ref_list * price_factor
        ask = int(round(raw_ask / 25000.0) * 25000) - 5000
        ask = max(595000, ask)
        listings.append({
            "id": f"sf-demo-{i+1}",
            "source": "SF Benchmark Snapshot",
            "address": addr,
            "neighborhood": nh_name,
            "propertyType": pt,
            "listPrice": ask,
            "beds": beds,
            "baths": baths,
            "sqft": sqft,
            "dom": dom,
            "hoaMonthly": hoa,
            "url": f"https://www.redfin.com/city/17151/CA/San-Francisco",
        })
    return listings


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    print("Loading FRED mortgage rates...", flush=True)
    rates = load_fred_rates()

    print("Loading Redfin SF citywide series...", flush=True)
    city_by_type = load_city_redfin(rates["monthly30"])

    print("Building SF neighborhood whitelist & DataSF GeoJSON...", flush=True)
    sf_allowed_lower, geo_raw = build_sf_whitelist_and_geo()

    print("Loading Zillow SF neighborhood ZHVI...", flush=True)
    zhvi_by_canon = load_zillow_zhvi(sf_allowed_lower)

    print("Loading Redfin SF neighborhood series (all + by property type)...", flush=True)
    rf_data, aliases_seen = load_redfin_neighborhoods(sf_allowed_lower, rates["monthly30"])

    # Combine all SF neighborhoods that have Redfin or Zillow data
    all_canon = sorted(set(rf_data.keys()) | set(zhvi_by_canon.keys()))
    nhoods_list = []
    nhoods_by_name = {}
    slug_by_canon = {}

    for canon in all_canon:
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
        zhvi_latest = {
            k: (zhvi[k][-1]["value"] if zhvi.get(k) else None)
            for k in ("all", "sfr", "condo")
        } if has_zillow else None

        # Skip neighborhoods with almost no data
        if not has_redfin and not has_zillow:
            continue

        # Build aliases list
        aliases = sorted({a for a in aliases_seen.get(canon, set()) if a.lower() != canon.lower()})
        for k, v in CANONICAL_ALIAS_MAP.items():
            if v == canon and k != canon.lower():
                aliases.append(k)

        record = {
            "slug": slug,
            "name": canon,
            "district": DISTRICT_HINTS.get(canon.lower(), "San Francisco"),
            "aliases": sorted(set(aliases)),
            "hasRedfin": has_redfin,
            "hasZillow": has_zillow,
            "byType": by_type,
            "zhviLatest": zhvi_latest,
            "zhviSeries": {k: zhvi.get(k, []) for k in ("all", "sfr", "condo")} if has_zillow else {},
        }
        nhoods_list.append(record)
        nhoods_by_name[canon] = record

    # Build simplified GeoJSON aligned to our neighborhood slugs
    geo_features = []
    matched_geo_count = 0
    for feat in geo_raw.get("features", []):
        geom = feat.get("geometry")
        props = feat.get("properties") or {}
        raw_nm = (props.get("name") or "").strip()
        if not geom or not raw_nm:
            continue
        canon = sf_allowed_lower.get(raw_nm.lower(), raw_nm)
        matched = canon in nhoods_by_name
        if matched:
            matched_geo_count += 1
        geo_features.append({
            "type": "Feature",
            "properties": {
                "rawName": raw_nm,
                "name": canon,
                "slug": slug_by_canon.get(canon, slugify(canon)),
                "matched": matched,
            },
            "geometry": {
                "type": geom["type"],
                "coordinates": round_coords(geom["coordinates"]),
            },
        })

    latest_redfin_period = (
        city_by_type.get("All Residential", {}).get("latest", {}) or {}
    ).get("date", "2026-10-31")

    summary_payload = {
        "meta": {
            "city": "San Francisco, CA",
            "latestRedfinPeriod": latest_redfin_period,
            "neighborhoodCount": len(nhoods_list),
            "geoMatchedCount": matched_geo_count,
            "propertyTypes": PROPERTY_TYPES,
        },
        "mortgageRates": rates,
        "city": {
            "name": "San Francisco, CA",
            "byType": city_by_type,
        },
    }

    nhoods_payload = {
        "propertyTypes": PROPERTY_TYPES,
        "count": len(nhoods_list),
        "list": nhoods_list,
    }

    geo_payload = {
        "type": "FeatureCollection",
        "features": geo_features,
    }

    sample_listings = build_sample_listings(nhoods_by_name)

    with open(os.path.join(OUT_DIR, "sf_summary.json"), "w", encoding="utf-8") as f:
        json.dump(summary_payload, f, separators=(",", ":"))
    with open(os.path.join(OUT_DIR, "sf_neighborhoods.json"), "w", encoding="utf-8") as f:
        json.dump(nhoods_payload, f, separators=(",", ":"))
    with open(os.path.join(OUT_DIR, "sf_geo.json"), "w", encoding="utf-8") as f:
        json.dump(geo_payload, f, separators=(",", ":"))
    with open(os.path.join(OUT_DIR, "sample_listings.json"), "w", encoding="utf-8") as f:
        json.dump(sample_listings, f, indent=2)

    # Emit static GitHub Pages-ready split files into public/data/
    pub_dir = "public/data"
    pub_nhoods_dir = os.path.join(pub_dir, "nhoods")
    os.makedirs(pub_nhoods_dir, exist_ok=True)

    compact_index = {
        "propertyTypes": PROPERTY_TYPES,
        "count": len(nhoods_list),
        "neighborhoods": [
            {
                "slug": n["slug"],
                "name": n["name"],
                "district": n["district"],
                "aliases": n.get("aliases", []),
                "hasRedfin": n["hasRedfin"],
                "hasZillow": n["hasZillow"],
                "latestByType": {pt: val["latest"] for pt, val in (n.get("byType") or {}).items()},
                "zhviLatest": n.get("zhviLatest"),
            }
            for n in nhoods_list
        ],
    }

    with open(os.path.join(pub_dir, "sf_summary.json"), "w", encoding="utf-8") as f:
        json.dump(summary_payload, f, separators=(",", ":"))
    with open(os.path.join(pub_dir, "sf_neighborhoods_index.json"), "w", encoding="utf-8") as f:
        json.dump(compact_index, f, separators=(",", ":"))
    with open(os.path.join(pub_dir, "sf_geo.json"), "w", encoding="utf-8") as f:
        json.dump(geo_payload, f, separators=(",", ":"))
    with open(os.path.join(pub_dir, "sample_listings.json"), "w", encoding="utf-8") as f:
        json.dump(sample_listings, f, indent=2)
    for n in nhoods_list:
        with open(os.path.join(pub_nhoods_dir, f"{n['slug']}.json"), "w", encoding="utf-8") as f:
            json.dump(n, f, separators=(",", ":"))

    print(f"Done! Built {len(nhoods_list)} SF neighborhoods ({matched_geo_count}/{len(geo_features)} GeoJSON polygons matched).")
    for fn in ("sf_summary.json", "sf_neighborhoods_index.json", "sf_geo.json", "sample_listings.json"):
        sz = os.path.getsize(os.path.join(pub_dir, fn)) / 1024
        print(f"  public/data/{fn:28s} -> {sz:8.1f} KB")
    print(f"  public/data/nhoods/*.json            -> {len(nhoods_list)} split files")


if __name__ == "__main__":
    main()
