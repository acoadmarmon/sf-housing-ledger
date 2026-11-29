#!/usr/bin/env python3
"""
Multi-Market Daily Housing Sync Job (1 API Call / Day Free-Tier Safe)
---------------------------------------------------------------------
Supports two isolated markets sharing a single RentCast free-tier budget (45 calls/mo cap):
  - `sf`    : South-Central San Francisco radius (1.58 mi around Glen Park, Noe Valley, Bernal Heights, St. Marys Park)
  - `tahoe` : Lake Tahoe, Truckee & Surrounding Regions (28 mi radius covering Truckee, Donner Summit, North/West/South/East Shore CA+NV, Sierra & Carson Valleys)

Schedule modes (`--market` or `SYNC_MARKET` env):
  - `auto`  (default for daily cron): 1 API call/day alternating SF (odd UTC days) and Tahoe (even UTC days) -> ~30 calls/month total ($0/mo!)
  - `sf`    : Sync San Francisco only (1 call)
  - `tahoe` : Sync Tahoe & Truckee only (1 call)
  - `both`  : Sync both markets in one run (2 calls; manual use)
"""

import argparse
import json
import math
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

from db import (
    DEFAULT_DB_PATH,
    MONTHLY_RENTCAST_CAP,
    export_live_json,
    get_conn,
    ingest_active_listings,
    log_run,
    monthly_api_calls_used,
    upsert_mortgage_rate,
)

PUBLIC_DATA_DIR = "public/data"
TAHOE_PUBLIC_DIR = "public/data/tahoe"
SERVER_DATA_DIR = "server/data"

DEFAULT_SF_TARGETS = "Glen Park,Noe Valley,Bernal Heights,St. Marys Park"

# 19 Tahoe / Truckee / Surrounding ZIPs -> canonical area name
TAHOE_ZIP_NAMES = {
    "96161": "Truckee",
    "96160": "Truckee",
    "96162": "Truckee",
    "95728": "Soda Springs / Donner Summit",
    "96146": "Olympic Valley",
    "96145": "Tahoe City",
    "96140": "Carnelian Bay",
    "96148": "Tahoe Vista",
    "96143": "Kings Beach",
    "96141": "Homewood",
    "96142": "Tahoma",
    "96150": "South Lake Tahoe",
    "96151": "South Lake Tahoe",
    "96155": "South Lake Tahoe",
    "96158": "South Lake Tahoe",
    "89451": "Incline Village",
    "89450": "Incline Village",
    "89402": "Crystal Bay",
    "89413": "Glenbrook",
    "89448": "Zephyr Cove",
    "89449": "Stateline",
    "96126": "Sierraville",
    "96120": "Markleeville / Kirkwood",
    "89423": "Minden",
    "89460": "Gardnerville",
    "89410": "Gardnerville",
}


def normalize_name(s: str | None) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()


def resolve_sf_targets(polys: list[tuple[str, list]]) -> list[str]:
    raw = os.environ.get("TARGET_NEIGHBORHOODS", "").strip()
    if raw.upper() == "ALL":
        return []
    raw = raw or DEFAULT_SF_TARGETS
    wanted = [normalize_name(t) for t in raw.split(",") if t.strip()]
    if not wanted:
        return []
    matched = []
    for name, _ in polys:
        norm = normalize_name(name)
        if any(w == norm or w in norm or norm in w for w in wanted):
            if name not in matched:
                matched.append(name)
    return matched


def _haversine_mi(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 3958.8
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def compute_target_circle(polys: list[tuple[str, list]], target_names: list[str]) -> tuple[float, float, float] | None:
    if not target_names:
        return None
    target_set = {t.lower() for t in target_names}
    lats, lngs = [], []
    for name, rings in polys:
        if name.lower() in target_set:
            for ring in rings:
                for pt in ring:
                    lngs.append(float(pt[0]))
                    lats.append(float(pt[1]))
    if not lats:
        return None
    clat = (min(lats) + max(lats)) / 2
    clng = (min(lngs) + max(lngs)) / 2
    max_d = max(_haversine_mi(clat, clng, la, lo) for la, lo in zip(lats, lngs))
    radius = round(max_d + 0.25, 2)
    return round(clat, 5), round(clng, 5), radius


def normalize_property_type(raw: str | None) -> str:
    s = (raw or "").lower()
    if any(k in s for k in ("condo", "co-op", "coop", "apartment")):
        return "Condo/Co-op"
    if "townhouse" in s or "townhome" in s:
        return "Townhouse"
    if any(k in s for k in ("multi", "duplex", "triplex", "fourplex", "2-4")):
        return "Multi-Family (2-4 Units)"
    return "Single Family Residential"


def fetch_latest_fred_series(series_id: str) -> tuple[str | None, float | None]:
    url = f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={series_id}"
    req = urllib.request.Request(url, headers={"User-Agent": "sf-housing-ledger/1.0"})
    with urllib.request.urlopen(req, timeout=25) as resp:
        text = resp.read().decode("utf-8", errors="replace")
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    for ln in reversed(lines[1:]):
        parts = ln.split(",")
        if len(parts) >= 2:
            try:
                val = float(parts[1])
                if val > 0:
                    return parts[0], round(val, 2)
            except ValueError:
                continue
    return None, None


def _point_in_ring(x: float, y: float, ring: list) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def load_polygons(geo_path: str) -> list[tuple[str, list]]:
    if not os.path.exists(geo_path):
        return []
    geo = json.load(open(geo_path, encoding="utf-8"))
    polys = []
    for feat in geo.get("features", []):
        props = feat.get("properties") or {}
        if props.get("isWater"):
            continue
        name = props.get("name")
        geom = feat.get("geometry") or {}
        gtype = geom.get("type")
        coords = geom.get("coordinates") or []
        if not name or not coords:
            continue
        rings = []
        if gtype == "Polygon":
            rings.append(coords[0])
        elif gtype == "MultiPolygon":
            for poly in coords:
                if poly:
                    rings.append(poly[0])
        if rings:
            polys.append((name, rings))
    return polys


def locate_region(lat: float | None, lng: float | None, polys: list) -> str | None:
    if lat is None or lng is None:
        return None
    for name, rings in polys:
        for ring in rings:
            if _point_in_ring(float(lng), float(lat), ring):
                return name
    return None


def _call_rentcast(url: str, api_key: str) -> tuple[list, int | None]:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "X-Api-Key": api_key,
            "User-Agent": "sf-housing-ledger/1.0",
        },
    )
    with urllib.request.urlopen(req, timeout=35) as resp:
        total_hdr = resp.headers.get("X-Total-Count")
        items = json.loads(resp.read().decode("utf-8"))
    total = int(total_hdr) if total_hdr and total_hdr.isdigit() else None
    return (items if isinstance(items, list) else []), total


def fetch_rentcast_sf(api_key: str, polys: list[tuple[str, list]], target_names: list[str], limit: int = 500) -> tuple[list[dict], dict]:
    circle = compute_target_circle(polys, target_names)
    if circle:
        clat, clng, radius = circle
        url = (
            f"https://api.rentcast.io/v1/listings/sale"
            f"?latitude={clat}&longitude={clng}&radius={radius}"
            f"&status=Active&limit={min(limit, 500)}&includeTotalCount=true"
        )
        query_desc = f"SF radius {radius}mi @ ({clat}, {clng})"
    else:
        url = (
            f"https://api.rentcast.io/v1/listings/sale"
            f"?city=San+Francisco&state=CA&status=Active&limit={min(limit, 500)}&includeTotalCount=true"
        )
        query_desc = "San Francisco citywide"

    items, x_total = _call_rentcast(url, api_key)
    normalized = []
    for i, it in enumerate(items):
        price = it.get("price")
        raw_pt = str(it.get("propertyType") or "").lower()
        if not price or float(price) < 250000 or "land" in raw_pt:
            continue
        lat, lng = it.get("latitude"), it.get("longitude")
        geo_nhood = locate_region(lat, lng, polys)
        if circle and not geo_nhood and str(it.get("city") or "").lower() != "san francisco":
            continue
        nhood = geo_nhood or it.get("subdivision") or it.get("neighborhood") or it.get("zipCode") or "San Francisco"
        addr = it.get("addressLine1") or it.get("formattedAddress") or "San Francisco, CA"
        full_addr = it.get("formattedAddress") or f"{addr}, San Francisco, CA"
        hoa = (it.get("hoa") or {}).get("fee") if isinstance(it.get("hoa"), dict) else it.get("hoaFee")
        normalized.append({
            "id": str(it.get("id") or f"rc-sf-{i}-{addr[:12]}"),
            "address": addr,
            "neighborhood": str(nhood),
            "zip": str(it.get("zipCode") or ""),
            "propertyType": normalize_property_type(it.get("propertyType")),
            "listPrice": int(round(float(price))),
            "beds": it.get("bedrooms"),
            "baths": it.get("bathrooms"),
            "sqft": int(it["squareFootage"]) if it.get("squareFootage") else None,
            "hoaMonthly": int(round(float(hoa))) if hoa else None,
            "yearBuilt": it.get("yearBuilt"),
            "dom": int(it.get("daysOnMarket") or 0),
            "lat": lat,
            "lng": lng,
            "url": f"https://www.zillow.com/homes/{urllib.parse.quote(full_addr)}_rb/",
        })
    return normalized, {"query_desc": query_desc, "raw_returned": len(items), "x_total_count": x_total}


TAHOE_SUBCOMMUNITY_PATTERNS = [
    ("tahoe donner", "Tahoe Donner"),
    ("martis camp", "Martis Camp"),
    ("northstar", "Northstar"),
    ("donner lake", "Donner Lake"),
    ("gray s crossing", "Gray's Crossing"),
    ("grays crossing", "Gray's Crossing"),
    ("lahontan", "Lahontan"),
    ("prosser", "Prosser"),
    ("meyers", "Meyers"),
    ("dollar point", "Dollar Point"),
    ("kingsbury", "Kingsbury"),
    ("round hill", "Round Hill Village"),
    ("skyland", "Skyland"),
]


# GPS bounding boxes (min_lat, max_lat, min_lng, max_lng, canonical_name) for iconic Truckee/Tahoe communities
TAHOE_SUBCOMMUNITY_BOXES = [
    (39.276, 39.307, -120.180, -120.138, "Martis Camp"),
    (39.265, 39.296, -120.138, -120.105, "Northstar"),
    (39.338, 39.382, -120.305, -120.215, "Tahoe Donner"),
    (39.314, 39.337, -120.305, -120.220, "Donner Lake"),
    (39.332, 39.365, -120.175, -120.130, "Gray's Crossing"),
    (39.295, 39.318, -120.355, -120.315, "Soda Springs / Donner Summit"),
]


def match_tahoe_subcommunity(it: dict, lat: float | None = None, lng: float | None = None) -> str | None:
    haystack = " ".join(
        normalize_name(str(it.get(k) or ""))
        for k in ("subdivision", "neighborhood", "city", "addressLine1")
    )
    if haystack.strip():
        for needle, canon in TAHOE_SUBCOMMUNITY_PATTERNS:
            if needle in haystack:
                return canon
    if lat is not None and lng is not None:
        fla, flo = float(lat), float(lng)
        for min_la, max_la, min_lo, max_lo, canon in TAHOE_SUBCOMMUNITY_BOXES:
            if min_la <= fla <= max_la and min_lo <= flo <= max_lo:
                return canon
    return None


def fetch_rentcast_tahoe(api_key: str, polys: list[tuple[str, list]], limit: int = 500) -> tuple[list[dict], dict]:
    # 25-mile radius centered at (39.18, -120.13) balances Truckee/Tahoe Donner/Donner Summit,
    # Olympic Valley, Northstar/Martis Camp, North/West/East Shore (CA+NV), and South Lake Tahoe
    clat, clng, radius = 39.18, -120.13, 25
    url = (
        f"https://api.rentcast.io/v1/listings/sale"
        f"?latitude={clat}&longitude={clng}&radius={radius}"
        f"&status=Active&limit={min(limit, 500)}&includeTotalCount=true"
    )
    query_desc = f"Tahoe/Truckee radius {radius}mi @ ({clat}, {clng})"
    items, x_total = _call_rentcast(url, api_key)

    normalized = []
    for i, it in enumerate(items):
        price = it.get("price")
        raw_pt = str(it.get("propertyType") or "").lower()
        # Exclude vacant land and sub-$150k fractional timeshares
        if not price or float(price) < 150000 or "land" in raw_pt or "manufactured" in raw_pt:
            continue
        lat, lng = it.get("latitude"), it.get("longitude")
        zip_clean = str(it.get("zipCode") or "").strip()[:5]
        geo_area = locate_region(lat, lng, polys)
        zip_area = TAHOE_ZIP_NAMES.get(zip_clean)
        base_area = geo_area or zip_area
        # Keep only listings inside our 19 Tahoe / Truckee / Surrounding regions
        if not base_area:
            continue
        area = match_tahoe_subcommunity(it, lat=lat, lng=lng) or base_area

        addr = it.get("addressLine1") or it.get("formattedAddress") or f"{area}"
        city_nm = it.get("city") or area
        state_nm = it.get("state") or ("NV" if zip_clean.startswith("89") else "CA")
        full_addr = it.get("formattedAddress") or f"{addr}, {city_nm}, {state_nm} {zip_clean}".strip()
        hoa = (it.get("hoa") or {}).get("fee") if isinstance(it.get("hoa"), dict) else it.get("hoaFee")
        normalized.append({
            "id": str(it.get("id") or f"rc-tahoe-{i}-{addr[:12]}"),
            "address": addr,
            "neighborhood": str(area),
            "zip": zip_clean,
            "propertyType": normalize_property_type(it.get("propertyType")),
            "listPrice": int(round(float(price))),
            "beds": it.get("bedrooms"),
            "baths": it.get("bathrooms"),
            "sqft": int(it["squareFootage"]) if it.get("squareFootage") else None,
            "hoaMonthly": int(round(float(hoa))) if hoa else None,
            "yearBuilt": it.get("yearBuilt"),
            "dom": int(it.get("daysOnMarket") or 0),
            "lat": lat,
            "lng": lng,
            "url": f"https://www.zillow.com/homes/{urllib.parse.quote(full_addr)}_rb/",
        })
    return normalized, {"query_desc": query_desc, "raw_returned": len(items), "x_total_count": x_total}


def update_summary_rates(obs_date: str | None, rate30: float | None, rate15: float | None):
    if not rate30 or not obs_date:
        return
    targets = [
        os.path.join(PUBLIC_DATA_DIR, "sf_summary.json"),
        os.path.join(SERVER_DATA_DIR, "sf_summary.json"),
        os.path.join(TAHOE_PUBLIC_DIR, "summary.json"),
    ]
    for p in targets:
        if not os.path.exists(p):
            continue
        data = json.load(open(p, encoding="utf-8"))
        mr = data.setdefault("mortgageRates", {})
        mr["latest30"] = rate30
        mr["latest30Date"] = obs_date
        if rate15:
            mr["latest15"] = rate15
        mr.setdefault("monthly30", {})[obs_date[:7]] = rate30
        with open(p, "w", encoding="utf-8") as f:
            json.dump(data, f, separators=(",", ":"))


def sync_single_market(conn, market: str, api_key: str, run_date: str, ym: str, rate30, rate15, sf_polys, sf_targets, tahoe_polys):
    used = monthly_api_calls_used(conn, ym)
    if not api_key:
        print(f"[{market.upper()}] RENTCAST_API_KEY not set — skipped live listing fetch.", flush=True)
        return
    if used >= MONTHLY_RENTCAST_CAP:
        msg = f"Monthly safety cap reached ({used}/{MONTHLY_RENTCAST_CAP} calls in {ym}). Skipped to prevent overage charges."
        log_run(conn, market=market, run_date=run_date, source="RentCast Live MLS", status="cap-skipped", api_calls_used=0, rate30=rate30, rate15=rate15, notes=msg)
        print(f"[{market.upper()}] {msg}", flush=True)
        return

    try:
        if market == "tahoe":
            items, meta = fetch_rentcast_tahoe(api_key, tahoe_polys, limit=500)
        else:
            items, meta = fetch_rentcast_sf(api_key, sf_polys, sf_targets, limit=500)

        stats = ingest_active_listings(conn, items, run_date, "RentCast Live MLS", market=market)
        total_str = (
            f"{meta['raw_returned']}/{meta['x_total_count']} in circle"
            if meta.get("x_total_count") is not None
            else f"{meta['raw_returned']} returned"
        )
        log_run(
            conn,
            market=market,
            run_date=run_date,
            source="RentCast Live MLS",
            status="ok",
            api_calls_used=1,
            stats=stats,
            rate30=rate30,
            rate15=rate15,
            notes=(
                f"[{meta['query_desc']}] Synced {stats['active_count']} active ({total_str}; "
                f"new={stats['new_count']}, drops={stats['price_drop_count']}, off={stats['off_market_count']})."
            ),
        )
        print(
            f"[RentCast:{market.upper()}] {meta['query_desc']} -> {total_str} -> saved {stats['active_count']} listings "
            f"(new={stats['new_count']}, drops={stats['price_drop_count']}, off={stats['off_market_count']}). "
            f"Monthly calls: {used + 1}/{MONTHLY_RENTCAST_CAP}.",
            flush=True,
        )
    except Exception as exc:
        log_run(conn, market=market, run_date=run_date, source="RentCast Live MLS", status="error", api_calls_used=0, rate30=rate30, rate15=rate15, notes=str(exc)[:240])
        print(f"[RentCast:{market.upper()}] Error: {exc}", file=sys.stderr, flush=True)


def main():
    parser = argparse.ArgumentParser(description="Daily SF & Tahoe/Truckee Live Listings + FRED Sync")
    parser.add_argument(
        "--market",
        default=os.environ.get("SYNC_MARKET", "auto").strip().lower() or "auto",
        choices=["auto", "sf", "tahoe", "both", "export-only"],
        help="Which market to refresh via RentCast (auto alternates 1 call/day between SF and Tahoe)",
    )
    args = parser.parse_args()

    now_utc = datetime.now(timezone.utc)
    run_date = now_utc.strftime("%Y-%m-%d")
    ym = run_date[:7]
    conn = get_conn(DEFAULT_DB_PATH)

    sf_polys = load_polygons(os.path.join(PUBLIC_DATA_DIR, "sf_geo.json"))
    sf_targets = resolve_sf_targets(sf_polys)
    tahoe_polys = load_polygons(os.path.join(TAHOE_PUBLIC_DIR, "geo.json"))

    # 1. Refresh FRED mortgage rates (free, unlimited, shared across both markets)
    rate30_date, rate30, rate15 = None, None, None
    try:
        rate30_date, rate30 = fetch_latest_fred_series("MORTGAGE30US")
        _, rate15 = fetch_latest_fred_series("MORTGAGE15US")
        if rate30_date and rate30:
            upsert_mortgage_rate(conn, rate30_date, rate30, rate15)
            update_summary_rates(rate30_date, rate30, rate15)
            print(f"[FRED] Updated 30Y={rate30}% (15Y={rate15}%) as of {rate30_date}", flush=True)
    except Exception as exc:
        print(f"[FRED] Warning: could not refresh FRED rates: {exc}", flush=True)

    # 2. Decide which market(s) to hit RentCast for today
    api_key = os.environ.get("RENTCAST_API_KEY", "").strip()
    if args.market == "auto":
        # 1 API call/day alternating odd/even UTC days -> ~15 SF + ~15 Tahoe = 30 calls/mo ($0/mo!)
        chosen = ["sf"] if (now_utc.day % 2 == 1) else ["tahoe"]
        print(f"[Schedule] auto mode (UTC day {now_utc.day}) -> syncing {chosen[0].upper()} today", flush=True)
    elif args.market == "both":
        chosen = ["sf", "tahoe"]
    elif args.market == "export-only":
        chosen = []
    else:
        chosen = [args.market]

    for m in chosen:
        sync_single_market(conn, m, api_key, run_date, ym, rate30, rate15, sf_polys, sf_targets, tahoe_polys)

    # 3. Export both markets' live_listings.json so shared monthly quota & FRED rate stay aligned
    sf_out = os.path.join(PUBLIC_DATA_DIR, "live_listings.json")
    sf_payload = export_live_json(
        conn,
        sf_out,
        os.path.join(PUBLIC_DATA_DIR, "sample_listings.json"),
        target_neighborhoods=sf_targets,
        market="sf",
    )
    print(
        f"[Export:SF] {sf_out}: active={sf_payload['dbStats']['activeCount']}, "
        f"offMarket={sf_payload['dbStats']['offMarketCount']}, drops={sf_payload['dbStats']['priceDropCount']}",
        flush=True,
    )

    if os.path.exists(TAHOE_PUBLIC_DIR):
        tahoe_out = os.path.join(TAHOE_PUBLIC_DIR, "live_listings.json")
        tahoe_payload = export_live_json(
            conn,
            tahoe_out,
            os.path.join(TAHOE_PUBLIC_DIR, "sample_listings.json"),
            target_neighborhoods=None,
            market="tahoe",
        )
        print(
            f"[Export:TAHOE] {tahoe_out}: active={tahoe_payload['dbStats']['activeCount']}, "
            f"offMarket={tahoe_payload['dbStats']['offMarketCount']}, drops={tahoe_payload['dbStats']['priceDropCount']}",
            flush=True,
        )


if __name__ == "__main__":
    main()
