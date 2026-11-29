#!/usr/bin/env python3
"""
Daily San Francisco Housing Sync Job (1 API Call / Day)
-------------------------------------------------------
Designed for daily GitHub Actions cron execution (or local manual runs):
  1. Fetches latest FRED 30Y & 15Y fixed mortgage rates (free, unlimited).
  2. Makes AT MOST 1 RentCast API call per day to fetch up to 500 active SF listings
     (strictly capped at 45 calls/month in SQLite to stay inside the 50-call free tier).
  3. Upserts active listings into `data/sf_housing.db`, detects price drops & off-market
     transitions, and exports `public/data/live_listings.json` + updates `public/data/sf_summary.json`.

Environment variables:
  RENTCAST_API_KEY       - Your RentCast X-Api-Key (stored as a GitHub Actions Secret)
  TARGET_NEIGHBORHOODS   - Optional comma-separated neighborhood filter (e.g. "Noe Valley,Mission,Inner Sunset")
                           Leave blank to store all active SF listings from the single citywide call.
"""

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
    prune_non_target_listings,
    upsert_mortgage_rate,
)

PUBLIC_DATA_DIR = "public/data"
SERVER_DATA_DIR = "server/data"
DEFAULT_TARGET_NEIGHBORHOODS = "Glen Park,Noe Valley,Bernal Heights,St. Marys Park"


def normalize_name(s: str | None) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()


def resolve_target_neighborhoods(polys: list[tuple[str, list]]) -> list[str]:
    raw = os.environ.get("TARGET_NEIGHBORHOODS", "").strip()
    if raw.upper() == "ALL":
        return []
    raw = raw or DEFAULT_TARGET_NEIGHBORHOODS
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
    with urllib.request.urlopen(req, timeout=30) as resp:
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


def load_sf_polygons(geo_path: str = "public/data/sf_geo.json") -> list[tuple[str, list]]:
    if not os.path.exists(geo_path):
        return []
    geo = json.load(open(geo_path, encoding="utf-8"))
    polys = []
    for feat in geo.get("features", []):
        name = (feat.get("properties") or {}).get("name")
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


def locate_sf_neighborhood(lat: float | None, lng: float | None, polys: list) -> str | None:
    if lat is None or lng is None:
        return None
    for name, rings in polys:
        for ring in rings:
            if _point_in_ring(float(lng), float(lat), ring):
                return name
    return None


def fetch_rentcast_sf(
    api_key: str,
    polys: list[tuple[str, list]],
    target_names: list[str],
    limit: int = 500,
) -> tuple[list[dict], dict]:
    circle = compute_target_circle(polys, target_names)
    if circle:
        clat, clng, radius = circle
        url = (
            f"https://api.rentcast.io/v1/listings/sale"
            f"?latitude={clat}&longitude={clng}&radius={radius}"
            f"&status=Active&limit={min(limit, 500)}&includeTotalCount=true"
        )
        query_desc = f"radius {radius}mi @ ({clat}, {clng})"
    else:
        url = (
            f"https://api.rentcast.io/v1/listings/sale"
            f"?city=San+Francisco&state=CA&status=Active&limit={min(limit, 500)}&includeTotalCount=true"
        )
        query_desc = "San Francisco citywide"

    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "X-Api-Key": api_key,
            "User-Agent": "sf-housing-ledger/1.0",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        total_hdr = resp.headers.get("X-Total-Count")
        items = json.loads(resp.read().decode("utf-8"))

    target_norms = [normalize_name(t) for t in target_names]
    raw_count = len(items) if isinstance(items, list) else 0
    normalized = []
    for i, it in enumerate(items if isinstance(items, list) else []):
        price = it.get("price")
        raw_pt = str(it.get("propertyType") or "").lower()
        # Exclude vacant land, parking spots, and fractional timeshares (<$250k in SF)
        if not price or float(price) < 250000 or "land" in raw_pt:
            continue
        lat, lng = it.get("latitude"), it.get("longitude")
        geo_nhood = locate_sf_neighborhood(lat, lng, polys)
        nhood = geo_nhood or it.get("subdivision") or it.get("neighborhood") or it.get("zipCode") or "San Francisco"
        if target_norms:
            nhood_norm = normalize_name(str(nhood))
            if not any(t == nhood_norm or t in nhood_norm or nhood_norm in t for t in target_norms):
                continue
        addr = it.get("addressLine1") or it.get("formattedAddress") or "San Francisco, CA"
        full_addr = it.get("formattedAddress") or f"{addr}, San Francisco, CA"
        hoa = (it.get("hoa") or {}).get("fee") if isinstance(it.get("hoa"), dict) else it.get("hoaFee")
        normalized.append({
            "id": str(it.get("id") or f"rc-{i}-{addr[:12]}"),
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
    meta = {
        "query_desc": query_desc,
        "raw_returned": raw_count,
        "x_total_count": int(total_hdr) if total_hdr and total_hdr.isdigit() else None,
    }
    return normalized, meta


def update_summary_rates(obs_date: str | None, rate30: float | None, rate15: float | None):
    if not rate30 or not obs_date:
        return
    for folder in (PUBLIC_DATA_DIR, SERVER_DATA_DIR):
        p = os.path.join(folder, "sf_summary.json")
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


def main():
    run_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    ym = run_date[:7]
    conn = get_conn(DEFAULT_DB_PATH)
    polys = load_sf_polygons()
    target_names = resolve_target_neighborhoods(polys)
    scope_label = ", ".join(target_names) if target_names else "SF Citywide"
    print(f"[Config] Target scope: {scope_label}", flush=True)

    # 1. Refresh FRED mortgage rates (free, unlimited)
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

    # 2. Fetch RentCast active SF listings (1 call/day max, hard capped at 45/month)
    api_key = os.environ.get("RENTCAST_API_KEY", "").strip()
    used_this_month = monthly_api_calls_used(conn, ym)

    if not api_key:
        # Seed DB with sample listings if completely empty so DB + UI work cleanly on Day 1
        existing_count = conn.execute("SELECT COUNT(*) FROM listings").fetchone()[0]
        sample_path = os.path.join(PUBLIC_DATA_DIR, "sample_listings.json")
        if existing_count == 0 and os.path.exists(sample_path):
            sample_items = json.load(open(sample_path, encoding="utf-8"))
            st = ingest_active_listings(conn, sample_items, run_date, "SF Benchmark Snapshot")
            log_run(
                conn,
                run_date=run_date,
                source="SF Benchmark Snapshot",
                status="seeded-demo",
                api_calls_used=0,
                stats=st,
                rate30=rate30,
                rate15=rate15,
                notes="Add RENTCAST_API_KEY in GitHub Repo Secrets to activate daily live MLS sync.",
            )
            print(f"[DB] Seeded {st['active_count']} demo listings (no RENTCAST_API_KEY set yet).", flush=True)
        else:
            log_run(
                conn,
                run_date=run_date,
                source="FRED Only",
                status="rates-only",
                api_calls_used=0,
                rate30=rate30,
                rate15=rate15,
                notes="RENTCAST_API_KEY secret not configured; refreshed FRED rates only.",
            )
            print("[RentCast] RENTCAST_API_KEY not set — skipped live listing fetch.", flush=True)
    elif used_this_month >= MONTHLY_RENTCAST_CAP:
        msg = f"Monthly safety cap reached ({used_this_month}/{MONTHLY_RENTCAST_CAP} calls in {ym}). Skipped to prevent overage charges."
        log_run(
            conn,
            run_date=run_date,
            source="RentCast Live MLS",
            status="cap-skipped",
            api_calls_used=0,
            rate30=rate30,
            rate15=rate15,
            notes=msg,
        )
        print(f"[RentCast] {msg}", flush=True)
    else:
        try:
            items, meta = fetch_rentcast_sf(api_key, polys, target_names, limit=500)
            pruned = prune_non_target_listings(conn, target_names) if target_names else 0
            stats = ingest_active_listings(conn, items, run_date, "RentCast Live MLS")
            total_str = (
                f"{meta['raw_returned']}/{meta['x_total_count']} in circle"
                if meta.get("x_total_count") is not None
                else f"{meta['raw_returned']} returned"
            )
            log_run(
                conn,
                run_date=run_date,
                source="RentCast Live MLS",
                status="ok",
                api_calls_used=1,
                stats=stats,
                rate30=rate30,
                rate15=rate15,
                notes=(
                    f"[{scope_label}] Synced {stats['active_count']} active ({total_str}; "
                    f"new={stats['new_count']}, drops={stats['price_drop_count']}, off={stats['off_market_count']})."
                ),
            )
            print(
                f"[RentCast] {meta['query_desc']} -> {total_str} -> kept {stats['active_count']} in target neighborhoods "
                f"(pruned={pruned}, new={stats['new_count']}, drops={stats['price_drop_count']}, off={stats['off_market_count']}). "
                f"Monthly calls: {used_this_month + 1}/{MONTHLY_RENTCAST_CAP}.",
                flush=True,
            )
        except Exception as exc:
            log_run(
                conn,
                run_date=run_date,
                source="RentCast Live MLS",
                status="error",
                api_calls_used=0,
                rate30=rate30,
                rate15=rate15,
                notes=str(exc)[:240],
            )
            print(f"[RentCast] Error: {exc}", file=sys.stderr, flush=True)

    # 3. Export SQLite DB to static JSON for GitHub Pages
    out_public = os.path.join(PUBLIC_DATA_DIR, "live_listings.json")
    payload = export_live_json(
        conn,
        out_public,
        os.path.join(PUBLIC_DATA_DIR, "sample_listings.json"),
        target_neighborhoods=target_names,
    )
    print(
        f"[Export] Wrote {out_public}: mode={payload['dbStats']['mode']}, "
        f"active={payload['dbStats']['activeCount']}, offMarket={payload['dbStats']['offMarketCount']}, "
        f"drops={payload['dbStats']['priceDropCount']}",
        flush=True,
    )


if __name__ == "__main__":
    main()
