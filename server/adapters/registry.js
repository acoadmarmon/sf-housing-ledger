/**
 * Pluggable Live Listing Adapter Registry
 * ---------------------------------------
 * Add new live listing providers (MLS/Bridge, ATTOM, Realtor, custom scrapers, etc.)
 * by registering an adapter with { id, name, description, requiresApiKey, fetchListings }.
 */

import fs from 'fs';
import path from 'path';

/**
 * Normalize raw property type strings from Redfin CSV / RentCast / RapidAPI
 * into our canonical Redfin Data Center property type buckets.
 */
export function normalizePropertyType(raw) {
  if (!raw) return 'Single Family Residential';
  const s = String(raw).toLowerCase();
  if (s.includes('condo') || s.includes('co-op') || s.includes('coop') || s.includes('apartment')) {
    return 'Condo/Co-op';
  }
  if (s.includes('townhouse') || s.includes('townhome')) {
    return 'Townhouse';
  }
  if (s.includes('multi') || s.includes('duplex') || s.includes('triplex') || s.includes('fourplex') || s.includes('2-4')) {
    return 'Multi-Family (2-4 Units)';
  }
  return 'Single Family Residential';
}

/**
 * Parse a Redfin official "Download All" CSV export into normalized listings.
 * Redfin CSV headers typically include:
 *   SALE TYPE, PROPERTY TYPE, ADDRESS, CITY, STATE OR PROVINCE, ZIP OR POSTAL CODE,
 *   PRICE, BEDS, BATHS, LOCATION, SQUARE FEET, LOT SIZE, YEAR BUILT, DAYS ON MARKET,
 *   $/SQUARE FEET, HOA/MONTH, STATUS, URL (SEE https://www.redfin.com/...)
 */
export function parseRedfinCsv(csvText) {
  const rows = [];
  const lines = csvText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter(Boolean);
  if (lines.length < 2) return [];

  const splitCsvLine = (line) => {
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = splitCsvLine(lines[0]).map((h) => h.toUpperCase());
  const idx = (patterns) =>
    headers.findIndex((h) => patterns.some((p) => h === p || h.includes(p)));

  const iAddr = idx(['ADDRESS']);
  const iLoc = idx(['LOCATION', 'NEIGHBORHOOD']);
  const iProp = idx(['PROPERTY TYPE', 'HOME TYPE']);
  const iPrice = idx(['PRICE', 'LIST PRICE']);
  const iBeds = idx(['BEDS', 'BEDROOMS']);
  const iBaths = idx(['BATHS', 'BATHROOMS']);
  const iSqft = idx(['SQUARE FEET', 'SQFT']);
  const iDom = idx(['DAYS ON MARKET', 'DOM']);
  const iHoa = idx(['HOA/MONTH', 'HOA']);
  const iZip = idx(['ZIP', 'POSTAL']);
  const iYear = idx(['YEAR BUILT']);
  const iUrl = idx(['URL']);
  const iLat = idx(['LATITUDE']);
  const iLng = idx(['LONGITUDE']);

  for (let r = 1; r < lines.length; r++) {
    const cols = splitCsvLine(lines[r]);
    if (cols.length < 4) continue;
    const price = Number(String(cols[iPrice] || '').replace(/[^0-9.]/g, ''));
    const address = cols[iAddr] || '';
    if (!price || !address) continue;
    // Skip Redfin disclaimer line
    if (address.toLowerCase().includes('accordance with local mls')) continue;

    rows.push({
      id: `redfin-csv-${r}-${address.slice(0, 12).replace(/\W+/g, '')}`,
      source: 'Redfin CSV Import',
      address,
      neighborhood: (iLoc >= 0 && cols[iLoc]) || 'San Francisco',
      zip: iZip >= 0 ? cols[iZip] : '',
      propertyType: normalizePropertyType(iProp >= 0 ? cols[iProp] : ''),
      listPrice: price,
      beds: iBeds >= 0 ? Number(cols[iBeds]) || null : null,
      baths: iBaths >= 0 ? Number(cols[iBaths]) || null : null,
      sqft: iSqft >= 0 ? Number(String(cols[iSqft] || '').replace(/[^0-9.]/g, '')) || null : null,
      dom: iDom >= 0 ? Number(cols[iDom]) || 0 : 0,
      hoaMonthly: iHoa >= 0 && cols[iHoa] ? Number(String(cols[iHoa]).replace(/[^0-9.]/g, '')) || 0 : null,
      yearBuilt: iYear >= 0 ? Number(cols[iYear]) || null : null,
      url: iUrl >= 0 ? cols[iUrl] : '',
      lat: iLat >= 0 ? Number(cols[iLat]) || null : null,
      lng: iLng >= 0 ? Number(cols[iLng]) || null : null,
    });
  }
  return rows;
}

/**
 * Adapter 1: Preloaded SF Market Sample Listings (always works offline/without keys)
 */
const sampleAdapter = {
  id: 'sample',
  name: 'SF Benchmark Snapshot (Demo)',
  badge: 'Demo Data',
  description: 'Curated San Francisco listings grounded in late-2026 neighborhood pricing so you can test the closing-cost & historical comparison engine immediately.',
  requiresApiKey: false,
  async fetchListings({ dataDir }) {
    const file = path.join(dataDir, 'sample_listings.json');
    if (!fs.existsSync(file)) return [];
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  },
};

/**
 * Adapter 2: Uploaded Redfin Official CSV Export ("Download All")
 */
const redfinCsvAdapter = {
  id: 'redfin-csv',
  name: 'Redfin Official CSV Export',
  badge: 'Live CSV',
  description: 'Uses listings imported from Redfin.com\'s built-in "Download All" button (free, up to 350 live SF listings per export).',
  requiresApiKey: false,
  async fetchListings({ uploadedListings }) {
    return uploadedListings || [];
  },
};

/**
 * Adapter 3: RentCast Live Sale Listings API (free tier: 50 requests/month)
 * Docs: https://developers.rentcast.io/reference/sale-listings
 */
const rentcastAdapter = {
  id: 'rentcast',
  name: 'RentCast Live MLS API',
  badge: 'Live API',
  description: 'Fetches active San Francisco for-sale listings directly via RentCast (free tier available at app.rentcast.io).',
  requiresApiKey: true,
  envKey: 'RENTCAST_API_KEY',
  keyPlaceholder: 'RentCast X-Api-Key',
  async fetchListings({ apiKey, limit = 50 }) {
    const key = apiKey || process.env.RENTCAST_API_KEY;
    if (!key) {
      throw new Error('RentCast API key required. Set RENTCAST_API_KEY or enter it in the Live Sources panel.');
    }
    const url = `https://api.rentcast.io/v1/listings/sale?city=San+Francisco&state=CA&status=Active&limit=${Math.min(limit, 100)}`;
    const resp = await fetch(url, {
      headers: { Accept: 'application/json', 'X-Api-Key': key },
    });
    if (!resp.ok) {
      const txt = await resp.text();
      throw new Error(`RentCast API error (${resp.status}): ${txt.slice(0, 180)}`);
    }
    const items = await resp.json();
    return (Array.isArray(items) ? items : []).map((it, i) => ({
      id: it.id || `rentcast-${i}`,
      source: 'RentCast Live MLS',
      address: it.addressLine1 || it.formattedAddress || 'San Francisco, CA',
      neighborhood: it.subdivision || it.neighborhood || it.zipCode || 'San Francisco',
      zip: it.zipCode || '',
      propertyType: normalizePropertyType(it.propertyType),
      listPrice: Number(it.price) || 0,
      beds: it.bedrooms ?? null,
      baths: it.bathrooms ?? null,
      sqft: it.squareFootage ?? null,
      dom: it.daysOnMarket ?? 0,
      hoaMonthly: it.hoa?.fee ?? null,
      yearBuilt: it.yearBuilt ?? null,
      url: `https://www.zillow.com/homes/${encodeURIComponent(it.formattedAddress || it.addressLine1 || '')}_rb/`,
      lat: it.latitude ?? null,
      lng: it.longitude ?? null,
    })).filter((x) => x.listPrice > 0);
  },
};

/**
 * Adapter 4: RapidAPI (Zillow / Redfin Real-Time Real Estate Data)
 * Compatible with OpenWeb Ninja Real-Time Real Estate Data or Zillow-com1 on RapidAPI.
 */
const rapidApiAdapter = {
  id: 'rapidapi',
  name: 'RapidAPI (Zillow & Redfin Live)',
  badge: 'Live API',
  description: 'Connects to RapidAPI\'s Real-Time Real Estate Data API (Zillow & Redfin live San Francisco search).',
  requiresApiKey: true,
  envKey: 'RAPIDAPI_KEY',
  keyPlaceholder: 'X-RapidAPI-Key',
  async fetchListings({ apiKey, host }) {
    const key = apiKey || process.env.RAPIDAPI_KEY;
    const rapidHost = host || process.env.RAPIDAPI_HOST || 'real-time-real-estate-data.p.rapidapi.com';
    if (!key) {
      throw new Error('RapidAPI key required. Set RAPIDAPI_KEY or paste your X-RapidAPI-Key in Live Sources.');
    }
    const url = `https://${rapidHost}/search?location=San%20Francisco%2C%20CA&status=forSale&sort=newest`;
    const resp = await fetch(url, {
      headers: {
        'x-rapidapi-key': key,
        'x-rapidapi-host': rapidHost,
      },
    });
    if (!resp.ok) {
      const txt = await resp.text();
      throw new Error(`RapidAPI error (${resp.status}): ${txt.slice(0, 180)}`);
    }
    const payload = await resp.json();
    const list = payload?.data || payload?.props || payload?.results || [];
    return (Array.isArray(list) ? list : []).slice(0, 80).map((it, i) => ({
      id: String(it.zpid || it.property_id || `rapid-${i}`),
      source: 'RapidAPI Zillow/Redfin',
      address: it.address || it.streetAddress || 'San Francisco, CA',
      neighborhood: it.neighborhood || it.subdivision || it.zipcode || 'San Francisco',
      zip: String(it.zipcode || it.zip || ''),
      propertyType: normalizePropertyType(it.propertyType || it.homeType),
      listPrice: Number(it.price || it.listPrice) || 0,
      beds: it.bedrooms ?? it.beds ?? null,
      baths: it.bathrooms ?? it.baths ?? null,
      sqft: it.livingArea ?? it.sqft ?? null,
      dom: it.daysOnZillow ?? it.daysOnMarket ?? 0,
      hoaMonthly: it.monthlyHoaFee ?? null,
      yearBuilt: it.yearBuilt ?? null,
      url: it.detailUrl ? (it.detailUrl.startsWith('http') ? it.detailUrl : `https://www.zillow.com${it.detailUrl}`) : '',
      lat: it.latitude ?? null,
      lng: it.longitude ?? null,
    })).filter((x) => x.listPrice > 0);
  },
};

export const ADAPTERS = [sampleAdapter, redfinCsvAdapter, rentcastAdapter, rapidApiAdapter];

export function getAdapter(id) {
  return ADAPTERS.find((a) => a.id === id) || sampleAdapter;
}

export function listAdaptersMetadata(uploadedCount = 0) {
  return ADAPTERS.map((a) => ({
    id: a.id,
    name: a.name,
    badge: a.badge,
    description: a.description,
    requiresApiKey: a.requiresApiKey,
    keyPlaceholder: a.keyPlaceholder || '',
    configured:
      a.id === 'sample'
        ? true
        : a.id === 'redfin-csv'
        ? uploadedCount > 0
        : Boolean(a.envKey && process.env[a.envKey]),
    uploadedCount: a.id === 'redfin-csv' ? uploadedCount : undefined,
  }));
}
