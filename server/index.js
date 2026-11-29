import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getAdapter, listAdaptersMetadata, parseRedfinCsv } from './adapters/registry.js';
import { DEFAULT_MORTGAGE_ASSUMPTIONS, modelListingClosing } from './utils/mortgage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'server', 'data');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.text({ type: 'text/csv', limit: '10mb' }));

// In-memory store for user-uploaded Redfin CSV listings & live-refreshed FRED rates
let uploadedCsvListings = [];
let customAnalyzedListings = [];
let liveRateOverride = null;

// Cached dataset loader
let cache = null;
function loadDataset() {
  if (cache) return cache;
  const summaryPath = path.join(DATA_DIR, 'sf_summary.json');
  const nhoodsPath = path.join(DATA_DIR, 'sf_neighborhoods.json');
  const geoPath = path.join(DATA_DIR, 'sf_geo.json');
  if (!fs.existsSync(summaryPath) || !fs.existsSync(nhoodsPath)) {
    throw new Error('Processed dataset not found in server/data/. Run `npm run build:data` first.');
  }
  const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf-8'));
  const neighborhoods = JSON.parse(fs.readFileSync(nhoodsPath, 'utf-8'));
  const geo = fs.existsSync(geoPath) ? JSON.parse(fs.readFileSync(geoPath, 'utf-8')) : null;

  // Build quick lookup map (slug, lowercase name, alias -> neighborhood)
  const nhoodByKey = new Map();
  for (const n of neighborhoods.list) {
    nhoodByKey.set(n.slug, n);
    nhoodByKey.set(n.name.toLowerCase(), n);
    for (const alias of n.aliases || []) {
      nhoodByKey.set(alias.toLowerCase(), n);
    }
  }
  cache = { summary, neighborhoods, geo, nhoodByKey };
  return cache;
}

function matchNeighborhood(rawName, nhoodByKey) {
  if (!rawName) return null;
  const clean = String(rawName).trim().toLowerCase();
  if (nhoodByKey.has(clean)) return nhoodByKey.get(clean);
  // Fuzzy substring fallback
  for (const [k, v] of nhoodByKey.entries()) {
    if (k.length >= 4 && (clean.includes(k) || k.includes(clean))) {
      return v;
    }
  }
  return null;
}

function getLatestMortgageRate(summary) {
  if (liveRateOverride?.rate30) return liveRateOverride.rate30;
  return summary?.mortgageRates?.latest30 || 7.21;
}

// ---------------------------------------------------------------------------
// Market Historical Data API
// ---------------------------------------------------------------------------
app.get('/api/health', (_req, res) => {
  try {
    const ds = loadDataset();
    res.json({
      ok: true,
      neighborhoods: ds.neighborhoods.list.length,
      latestPeriod: ds.summary.meta.latestRedfinPeriod,
      latestMortgageRate30: getLatestMortgageRate(ds.summary),
    });
  } catch (err) {
    res.status(503).json({ ok: false, error: err.message });
  }
});

app.get('/api/market/summary', (_req, res) => {
  try {
    const { summary } = loadDataset();
    const out = liveRateOverride
      ? {
          ...summary,
          mortgageRates: {
            ...summary.mortgageRates,
            latest30: liveRateOverride.rate30,
            latest30Date: liveRateOverride.date30,
            latest15: liveRateOverride.rate15 ?? summary.mortgageRates.latest15,
            liveRefreshedAt: liveRateOverride.refreshedAt,
          },
        }
      : summary;
    res.json(out);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/market/neighborhoods', (_req, res) => {
  try {
    const { neighborhoods } = loadDataset();
    // Return lightweight index (latest snapshot + metadata) for fast map & table rendering
    const compact = neighborhoods.list.map((n) => ({
      slug: n.slug,
      name: n.name,
      district: n.district,
      hasRedfin: n.hasRedfin,
      hasZillow: n.hasZillow,
      latestByType: Object.fromEntries(
        Object.entries(n.byType || {}).map(([pt, val]) => [pt, val.latest])
      ),
      zhviLatest: n.zhviLatest || null,
    }));
    res.json({
      propertyTypes: neighborhoods.propertyTypes,
      count: compact.length,
      neighborhoods: compact,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/market/neighborhood/:slug', (req, res) => {
  try {
    const { nhoodByKey } = loadDataset();
    const nhood = nhoodByKey.get(req.params.slug) || nhoodByKey.get(req.params.slug.toLowerCase());
    if (!nhood) return res.status(404).json({ error: 'Neighborhood not found' });
    res.json(nhood);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/market/batch', (req, res) => {
  try {
    const { nhoodByKey } = loadDataset();
    const slugs = String(req.query.slugs || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 12);
    const items = slugs.map((s) => nhoodByKey.get(s)).filter(Boolean);
    res.json({ neighborhoods: items });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/market/geo', (_req, res) => {
  try {
    const { geo } = loadDataset();
    if (!geo) return res.status(404).json({ error: 'GeoJSON not available' });
    res.json(geo);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Live FRED Mortgage Rate Refresh
// ---------------------------------------------------------------------------
app.post('/api/refresh/rates', async (_req, res) => {
  try {
    const fetchSeries = async (id) => {
      const resp = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}`);
      if (!resp.ok) throw new Error(`FRED ${id} HTTP ${resp.status}`);
      const text = await resp.text();
      const lines = text.trim().split('\n');
      for (let i = lines.length - 1; i >= 1; i--) {
        const [d, v] = lines[i].split(',');
        const num = Number(v);
        if (!Number.isNaN(num) && num > 0) return { date: d, value: num };
      }
      return null;
    };
    const [r30, r15] = await Promise.all([fetchSeries('MORTGAGE30US'), fetchSeries('MORTGAGE15US')]);
    if (!r30) throw new Error('Could not parse FRED MORTGAGE30US');
    liveRateOverride = {
      rate30: r30.value,
      date30: r30.date,
      rate15: r15?.value ?? null,
      date15: r15?.date ?? null,
      refreshedAt: new Date().toISOString(),
    };
    res.json({ ok: true, ...liveRateOverride });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Live Listings & Likely Closing Cost API (Pluggable Adapters)
// ---------------------------------------------------------------------------
app.get('/api/adapters', (_req, res) => {
  res.json({ adapters: listAdaptersMetadata(uploadedCsvListings.length) });
});

app.post('/api/listings/query', async (req, res) => {
  try {
    const ds = loadDataset();
    const {
      adapterId = 'sample',
      apiKey,
      rapidHost,
      assumptions = {},
      includeCustom = true,
    } = req.body || {};

    const adapter = getAdapter(adapterId);
    const rawListings = await adapter.fetchListings({
      dataDir: DATA_DIR,
      uploadedListings: uploadedCsvListings,
      apiKey,
      host: rapidHost,
    });

    const combined = includeCustom ? [...customAnalyzedListings, ...rawListings] : rawListings;
    const ratePct = assumptions.mortgageRatePct || getLatestMortgageRate(ds.summary);
    const mergedAssumptions = { ...DEFAULT_MORTGAGE_ASSUMPTIONS, ...assumptions };

    const enriched = combined.map((item) => {
      const matched = matchNeighborhood(item.neighborhood, ds.nhoodByKey);
      const modeled = modelListingClosing(
        item,
        matched,
        ds.summary.city,
        ratePct,
        mergedAssumptions
      );
      return {
        ...modeled,
        matchedSlug: matched?.slug || null,
        matchedNeighborhoodName: matched?.name || item.neighborhood,
      };
    });

    res.json({
      adapter: { id: adapter.id, name: adapter.name, badge: adapter.badge },
      mortgageRatePct: ratePct,
      count: enriched.length,
      listings: enriched,
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/listings/import-csv', (req, res) => {
  try {
    const csvText = typeof req.body === 'string' ? req.body : req.body?.csvText || '';
    if (!csvText.trim()) {
      return res.status(400).json({ error: 'CSV content is empty' });
    }
    const parsed = parseRedfinCsv(csvText);
    if (!parsed.length) {
      return res.status(400).json({
        error: 'No valid listings parsed. Ensure this is a Redfin "Download All" CSV export with ADDRESS and PRICE columns.',
      });
    }
    uploadedCsvListings = parsed;
    res.json({ ok: true, count: parsed.length, sample: parsed.slice(0, 3) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/listings/analyze', (req, res) => {
  try {
    const ds = loadDataset();
    const { listing, assumptions = {}, saveToList = true } = req.body || {};
    if (!listing || !listing.listPrice) {
      return res.status(400).json({ error: 'listing.listPrice is required' });
    }
    const cleanListing = {
      id: `custom-${Date.now()}`,
      source: listing.source || 'Manual Entry',
      address: listing.address || 'Custom SF Listing',
      neighborhood: listing.neighborhood || 'Noe Valley',
      propertyType: listing.propertyType || 'Single Family Residential',
      listPrice: Number(listing.listPrice),
      beds: listing.beds ? Number(listing.beds) : null,
      baths: listing.baths ? Number(listing.baths) : null,
      sqft: listing.sqft ? Number(listing.sqft) : null,
      dom: listing.dom ? Number(listing.dom) : 0,
      hoaMonthly: listing.hoaMonthly !== '' && listing.hoaMonthly !== undefined ? Number(listing.hoaMonthly) : null,
      overrideSaleToListPct: listing.overrideSaleToListPct ? Number(listing.overrideSaleToListPct) : null,
      url: listing.url || '',
    };

    if (saveToList) {
      customAnalyzedListings = [cleanListing, ...customAnalyzedListings].slice(0, 30);
    }

    const matched = matchNeighborhood(cleanListing.neighborhood, ds.nhoodByKey);
    const ratePct = assumptions.mortgageRatePct || getLatestMortgageRate(ds.summary);
    const modeled = modelListingClosing(
      cleanListing,
      matched,
      ds.summary.city,
      ratePct,
      { ...DEFAULT_MORTGAGE_ASSUMPTIONS, ...assumptions }
    );

    res.json({
      ok: true,
      listing: {
        ...modeled,
        matchedSlug: matched?.slug || null,
        matchedNeighborhoodName: matched?.name || cleanListing.neighborhood,
      },
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.delete('/api/listings/custom/:id', (req, res) => {
  customAnalyzedListings = customAnalyzedListings.filter((x) => x.id !== req.params.id);
  res.json({ ok: true });
});

// Serve production frontend if built
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

const PORT = Number(process.env.PORT || 3001);
app.listen(PORT, '0.0.0.0', () => {
  console.log(`SF Housing Intelligence API listening on http://localhost:${PORT}`);
});
