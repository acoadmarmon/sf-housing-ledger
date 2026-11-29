# San Francisco Housing Ledger

An interactive, extensible San Francisco neighborhood housing market intelligence dashboard — powered by a **daily 1-call RentCast MLS → SQLite database pipeline** via GitHub Actions and hosted live on **GitHub Pages**.

## Architecture

1. **Historical Neighborhood Market Data (`public/data/`)**:
   - **Redfin Data Center (MLS, 2012–present)**: Monthly closing prices, asking prices, sale-to-list ratios, % sold above ask, volume, active inventory, days on market, months of supply, and turnover/absorption rate across **117 SF neighborhoods × 5 property types**.
   - **Zillow Research ZHVI**: Smoothed, seasonally adjusted neighborhood home value index cross-reference.
   - **FRED Mortgage Rates**: 30-Year (`MORTGAGE30US`) & 15-Year (`MORTGAGE15US`) fixed rates for modeling Monthly All-In PITI+HOA and Rate-Normalized Effective Price.
   - **DataSF Neighborhood Boundaries**: Official 117-neighborhood GeoJSON rendered as an interactive SVG choropleth map.
   - Auto-refreshed monthly via `.github/workflows/monthly-historical.yml`.

2. **Daily Live Listings Database (`data/sf_housing.db`)**:
   - SQLite database with 4 tables: `listings`, `listing_price_history`, `daily_runs`, and `mortgage_rates`.
   - Updated once daily via `.github/workflows/daily-sync.yml` using **1 RentCast API call/day** (`~30 calls/month`, safely inside RentCast's 50-call free tier with a **hard 45-call/month guard** built into `scripts/db.py`).
   - Tracks newly listed properties, **daily price drops**, and **recently off-market / pending transitions** over time, then exports `public/data/live_listings.json` and redeploys GitHub Pages automatically.

3. **Static GitHub Pages Frontend (`src/`)**:
   - Zero backend server required in production — reads split JSON payloads directly from `public/data/`.
   - Includes a client-side **Likely Closing Cost Engine** (`src/utils/closingModel.js`), **Redfin Official CSV Drag-and-Drop Importer**, and **Manual Zillow/Redfin Listing Analyzer**.

## Configuration (GitHub Secrets & Variables)

- **Secret `RENTCAST_API_KEY`**: Required for the daily automated live MLS sync (Settings → Secrets and variables → Actions → Secrets).
- **Optional Variable `TARGET_NEIGHBORHOODS`**: Comma-separated filter (e.g. `Noe Valley,Mission,Inner Sunset`). Leave blank to store all 500 active SF listings returned by the single daily call.

## Extending the Dashboard

- **Add a new dashboard view/tab**: Create a React view in `src/views/` and register it in `src/registry/views.js`.
- **Add a new metric** (auto-wired to the map & trend charts): Add one entry in `src/registry/metrics.js`.
- **Run locally**:
  ```bash
  npm install
  npm run dev
  ```
- **Run a manual daily DB sync locally**:
  ```bash
  RENTCAST_API_KEY=your_key python3 scripts/daily_sync.py
  ```
