#!/usr/bin/env python3
"""
SQLite Database Layer for San Francisco Housing Ledger
------------------------------------------------------
Stores daily active listing snapshots, tracks price drops & off-market transitions,
logs FRED mortgage rates, and enforces a strict monthly API call safety cap so
RentCast's 50-call/month free tier is never exceeded.
"""

import json
import os
import sqlite3
from datetime import datetime, timezone

DEFAULT_DB_PATH = "data/sf_housing.db"
MONTHLY_RENTCAST_CAP = 45  # Safe cushion under RentCast's 50 free calls/month


def get_conn(db_path: str = DEFAULT_DB_PATH) -> sqlite3.Connection:
    os.makedirs(os.path.dirname(db_path) or ".", exist_ok=True)
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    init_schema(conn)
    return conn


def init_schema(conn: sqlite3.Connection):
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS daily_runs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            market TEXT NOT NULL DEFAULT 'sf',
            run_date TEXT NOT NULL,
            ran_at TEXT NOT NULL,
            source TEXT NOT NULL,
            status TEXT NOT NULL,
            api_calls_used INTEGER DEFAULT 0,
            active_count INTEGER DEFAULT 0,
            new_count INTEGER DEFAULT 0,
            price_drop_count INTEGER DEFAULT 0,
            off_market_count INTEGER DEFAULT 0,
            rate30 REAL,
            rate15 REAL,
            notes TEXT
        );

        CREATE TABLE IF NOT EXISTS listings (
            listing_id TEXT PRIMARY KEY,
            market TEXT NOT NULL DEFAULT 'sf',
            source TEXT NOT NULL,
            address TEXT NOT NULL,
            neighborhood TEXT,
            zip TEXT,
            property_type TEXT,
            beds REAL,
            baths REAL,
            sqft INTEGER,
            hoa_monthly INTEGER,
            year_built INTEGER,
            lat REAL,
            lng REAL,
            url TEXT,
            initial_price INTEGER NOT NULL,
            current_price INTEGER NOT NULL,
            price_drop_count INTEGER DEFAULT 0,
            dom INTEGER DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'Active',
            first_seen_at TEXT NOT NULL,
            last_seen_at TEXT NOT NULL,
            off_market_at TEXT
        );

        CREATE TABLE IF NOT EXISTS listing_price_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            listing_id TEXT NOT NULL,
            observed_date TEXT NOT NULL,
            price INTEGER NOT NULL,
            dom INTEGER,
            status TEXT NOT NULL DEFAULT 'Active',
            UNIQUE(listing_id, observed_date)
        );

        CREATE TABLE IF NOT EXISTS mortgage_rates (
            observation_date TEXT PRIMARY KEY,
            rate30 REAL,
            rate15 REAL
        );

        CREATE INDEX IF NOT EXISTS idx_listings_status ON listings(status);
        CREATE INDEX IF NOT EXISTS idx_listings_neighborhood ON listings(neighborhood);
        CREATE INDEX IF NOT EXISTS idx_history_listing ON listing_price_history(listing_id);
        """
    )
    for tbl in ("listings", "daily_runs"):
        cols = {r["name"] for r in conn.execute(f"PRAGMA table_info({tbl})").fetchall()}
        if "market" not in cols:
            conn.execute(f"ALTER TABLE {tbl} ADD COLUMN market TEXT NOT NULL DEFAULT 'sf'")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_listings_market ON listings(market, status)")
    conn.commit()


def monthly_api_calls_used(conn: sqlite3.Connection, year_month: str | None = None) -> int:
    ym = year_month or datetime.now(timezone.utc).strftime("%Y-%m")
    row = conn.execute(
        "SELECT COALESCE(SUM(api_calls_used), 0) AS used FROM daily_runs WHERE substr(run_date, 1, 7) = ?",
        (ym,),
    ).fetchone()
    return int(row["used"]) if row else 0


def upsert_mortgage_rate(conn: sqlite3.Connection, obs_date: str, rate30: float | None, rate15: float | None):
    if not obs_date:
        return
    conn.execute(
        """
        INSERT INTO mortgage_rates (observation_date, rate30, rate15)
        VALUES (?, ?, ?)
        ON CONFLICT(observation_date) DO UPDATE SET
            rate30 = COALESCE(excluded.rate30, mortgage_rates.rate30),
            rate15 = COALESCE(excluded.rate15, mortgage_rates.rate15)
        """,
        (obs_date, rate30, rate15),
    )
    conn.commit()


def ingest_active_listings(
    conn: sqlite3.Connection,
    items: list[dict],
    run_date: str,
    source: str,
    market: str = "sf",
) -> dict:
    """
    Upsert today's active listings for a specific market, log price history & price drops,
    and mark previously active listings from the same market + source that disappeared as Off-Market.
    """
    seen_ids = set()
    new_count = 0
    price_drop_count = 0

    for it in items:
        lid = str(it["id"])
        price = int(round(float(it["listPrice"])))
        if price <= 0:
            continue
        seen_ids.add(lid)
        dom = int(it.get("dom") or 0)

        existing = conn.execute(
            "SELECT current_price, initial_price, price_drop_count, first_seen_at FROM listings WHERE listing_id = ?",
            (lid,),
        ).fetchone()

        if existing is None:
            new_count += 1
            conn.execute(
                """
                INSERT INTO listings (
                    listing_id, market, source, address, neighborhood, zip, property_type,
                    beds, baths, sqft, hoa_monthly, year_built, lat, lng, url,
                    initial_price, current_price, price_drop_count, dom,
                    status, first_seen_at, last_seen_at, off_market_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'Active', ?, ?, NULL)
                """,
                (
                    lid, market, source, it.get("address", ""), it.get("neighborhood", ""),
                    it.get("zip", ""), it.get("propertyType", "Single Family Residential"),
                    it.get("beds"), it.get("baths"), it.get("sqft"), it.get("hoaMonthly"),
                    it.get("yearBuilt"), it.get("lat"), it.get("lng"), it.get("url", ""),
                    price, price, dom, run_date, run_date,
                ),
            )
        else:
            drops = int(existing["price_drop_count"] or 0)
            if price < int(existing["current_price"]):
                drops += 1
                price_drop_count += 1
            conn.execute(
                """
                UPDATE listings SET
                    market = ?, address = ?, neighborhood = ?, zip = ?, property_type = ?,
                    beds = COALESCE(?, beds), baths = COALESCE(?, baths),
                    sqft = COALESCE(?, sqft), hoa_monthly = COALESCE(?, hoa_monthly),
                    url = COALESCE(NULLIF(?, ''), url),
                    current_price = ?, price_drop_count = ?, dom = ?,
                    status = 'Active', last_seen_at = ?, off_market_at = NULL
                WHERE listing_id = ?
                """,
                (
                    market, it.get("address", ""), it.get("neighborhood", ""),
                    it.get("zip", ""), it.get("propertyType", "Single Family Residential"),
                    it.get("beds"), it.get("baths"), it.get("sqft"), it.get("hoaMonthly"),
                    it.get("url", ""), price, drops, dom, run_date, lid,
                ),
            )

        conn.execute(
            """
            INSERT INTO listing_price_history (listing_id, observed_date, price, dom, status)
            VALUES (?, ?, ?, ?, 'Active')
            ON CONFLICT(listing_id, observed_date) DO UPDATE SET
                price = excluded.price, dom = excluded.dom, status = 'Active'
            """,
            (lid, run_date, price, dom),
        )

    # Mark previously active listings from this market + source that didn't appear today as Off-Market
    off_market_count = 0
    if seen_ids:
        prev_active = conn.execute(
            "SELECT listing_id FROM listings WHERE market = ? AND source = ? AND status = 'Active'",
            (market, source),
        ).fetchall()
        missing = [r["listing_id"] for r in prev_active if r["listing_id"] not in seen_ids]
        for mid in missing:
            conn.execute(
                "UPDATE listings SET status = 'Off-Market', off_market_at = ? WHERE listing_id = ?",
                (run_date, mid),
            )
            off_market_count += 1

    conn.commit()
    return {
        "active_count": len(seen_ids),
        "new_count": new_count,
        "price_drop_count": price_drop_count,
        "off_market_count": off_market_count,
    }


def prune_non_target_listings(conn: sqlite3.Connection, allowed_names: list[str], market: str = "sf") -> int:
    """Remove listings outside the configured target neighborhoods within a market."""
    if not allowed_names:
        return 0
    allowed_set = {n.strip().lower() for n in allowed_names if n.strip()}
    rows = conn.execute("SELECT listing_id, neighborhood FROM listings WHERE market = ?", (market,)).fetchall()
    to_remove = [
        r["listing_id"]
        for r in rows
        if (r["neighborhood"] or "").strip().lower() not in allowed_set
    ]
    if not to_remove:
        return 0
    for lid in to_remove:
        conn.execute("DELETE FROM listing_price_history WHERE listing_id = ?", (lid,))
        conn.execute("DELETE FROM listings WHERE listing_id = ?", (lid,))
    conn.commit()
    return len(to_remove)


def log_run(conn: sqlite3.Connection, *, run_date: str, source: str, status: str,
            market: str = "sf", api_calls_used: int = 0, stats: dict | None = None,
            rate30: float | None = None, rate15: float | None = None, notes: str = ""):
    st = stats or {}
    conn.execute(
        """
        INSERT INTO daily_runs (
            market, run_date, ran_at, source, status, api_calls_used,
            active_count, new_count, price_drop_count, off_market_count,
            rate30, rate15, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            market,
            run_date,
            datetime.now(timezone.utc).isoformat(),
            source,
            status,
            api_calls_used,
            st.get("active_count", 0),
            st.get("new_count", 0),
            st.get("price_drop_count", 0),
            st.get("off_market_count", 0),
            rate30,
            rate15,
            notes,
        ),
    )
    conn.commit()


def export_live_json(
    conn: sqlite3.Connection,
    out_path: str,
    fallback_sample_path: str | None = None,
    target_neighborhoods: list[str] | None = None,
    market: str = "sf",
):
    """Export SQLite database contents for a single market into a compact static JSON payload."""
    ym = datetime.now(timezone.utc).strftime("%Y-%m")
    used_month = monthly_api_calls_used(conn, ym)

    latest_rate_row = conn.execute(
        "SELECT observation_date, rate30, rate15 FROM mortgage_rates ORDER BY observation_date DESC LIMIT 1"
    ).fetchone()

    recent_runs = [
        dict(r)
        for r in conn.execute(
            "SELECT market, run_date, ran_at, source, status, api_calls_used, active_count, new_count, price_drop_count, off_market_count, rate30, notes FROM daily_runs WHERE market = ? ORDER BY id DESC LIMIT 14",
            (market,),
        ).fetchall()
    ]

    live_active = conn.execute(
        "SELECT * FROM listings WHERE market = ? AND source != 'SF Benchmark Snapshot' AND status = 'Active' ORDER BY last_seen_at DESC, current_price ASC LIMIT 500",
        (market,),
    ).fetchall()
    live_off = conn.execute(
        "SELECT * FROM listings WHERE market = ? AND source != 'SF Benchmark Snapshot' AND status = 'Off-Market' ORDER BY off_market_at DESC LIMIT 60",
        (market,),
    ).fetchall()

    mode = "live-db" if live_active else "demo-seed"

    def hydrate(rows):
        out = []
        for r in rows:
            hist = [
                {"date": h["observed_date"], "price": h["price"]}
                for h in conn.execute(
                    "SELECT observed_date, price FROM listing_price_history WHERE listing_id = ? ORDER BY observed_date ASC",
                    (r["listing_id"],),
                ).fetchall()
            ]
            price_drop_amt = int(r["initial_price"]) - int(r["current_price"])
            out.append({
                "id": r["listing_id"],
                "market": r["market"],
                "source": r["source"],
                "address": r["address"],
                "neighborhood": r["neighborhood"],
                "zip": r["zip"] or "",
                "propertyType": r["property_type"],
                "listPrice": int(r["current_price"]),
                "initialPrice": int(r["initial_price"]),
                "priceDropAmount": price_drop_amt if price_drop_amt > 0 else 0,
                "priceDropCount": int(r["price_drop_count"] or 0),
                "beds": r["beds"],
                "baths": r["baths"],
                "sqft": r["sqft"],
                "hoaMonthly": r["hoa_monthly"],
                "yearBuilt": r["year_built"],
                "dom": r["dom"],
                "url": r["url"] or "",
                "status": r["status"],
                "firstSeenAt": r["first_seen_at"],
                "lastSeenAt": r["last_seen_at"],
                "offMarketAt": r["off_market_at"],
                "priceHistory": hist,
            })
        return out

    if mode == "live-db":
        listings_out = hydrate(live_active)
        off_market_out = hydrate(live_off)
    else:
        demo_rows = conn.execute(
            "SELECT * FROM listings WHERE market = ? AND status = 'Active' ORDER BY current_price ASC",
            (market,),
        ).fetchall()
        if demo_rows:
            listings_out = hydrate(demo_rows)
        elif fallback_sample_path and os.path.exists(fallback_sample_path):
            listings_out = json.load(open(fallback_sample_path, encoding="utf-8"))
        else:
            listings_out = []
        off_market_out = []

    price_drops_total = sum(1 for x in listings_out if (x.get("priceDropAmount") or 0) > 0)
    last_run = recent_runs[0] if recent_runs else None

    payload = {
        "dbStats": {
            "market": market,
            "mode": mode,
            "targetNeighborhoods": target_neighborhoods or [],
            "lastRunAt": last_run["ran_at"] if last_run else datetime.now(timezone.utc).isoformat(),
            "lastRunDate": last_run["run_date"] if last_run else datetime.now(timezone.utc).strftime("%Y-%m-%d"),
            "lastRunStatus": last_run["status"] if last_run else "seeded",
            "totalRuns": len(recent_runs),
            "monthlyApiCallsUsed": used_month,
            "monthlyApiCallCap": MONTHLY_RENTCAST_CAP,
            "activeCount": len(listings_out),
            "offMarketCount": len(off_market_out),
            "priceDropCount": price_drops_total,
            "newTodayCount": last_run["new_count"] if last_run else 0,
            "rate30": latest_rate_row["rate30"] if latest_rate_row else None,
            "rate30Date": latest_rate_row["observation_date"] if latest_rate_row else None,
            "rate15": latest_rate_row["rate15"] if latest_rate_row else None,
        },
        "recentRuns": recent_runs,
        "listings": listings_out,
        "offMarketRecent": off_market_out,
    }

    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))
    return payload
