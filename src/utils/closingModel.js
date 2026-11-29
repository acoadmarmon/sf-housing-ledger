/**
 * Client-side Likely Closing Cost Engine, SF Neighborhood Matcher & Redfin CSV Parser
 * Works identically on static GitHub Pages hosting with zero backend required.
 */

import {
  DEFAULT_ASSUMPTIONS,
  calcMonthlyPITI,
  calcRateNormalizedPrice,
} from './mortgage';

// SF ZIP-to-primary-neighborhood fallback for RentCast MLS records that omit subdivision
const SF_ZIP_FALLBACK = {
  '94102': 'Hayes Valley',
  '94103': 'South of Market',
  '94104': 'Financial District',
  '94105': 'South Beach',
  '94107': 'Potrero Hill',
  '94108': 'Nob Hill',
  '94109': 'Russian Hill',
  '94110': 'Mission District',
  '94111': 'Financial District',
  '94112': 'Excelsior',
  '94114': 'Noe Valley',
  '94115': 'Pacific Heights',
  '94116': 'Parkside',
  '94117': 'Haight-Ashbury',
  '94118': 'Inner Richmond',
  '94121': 'Outer Richmond',
  '94122': 'Inner Sunset',
  '94123': 'Marina District',
  '94124': 'Bayview',
  '94127': 'West Portal',
  '94131': 'Glen Park',
  '94132': 'Lakeshore',
  '94133': 'North Beach',
  '94134': 'Visitacion Valley',
  '94158': 'Mission Bay',
};

const ALIAS_MAP = {
  mission: 'mission district',
  marina: 'marina district',
  soma: 'south of market',
  seacliff: 'sea cliff',
  dogpatch: 'central waterfront / dogpatch',
  haight: 'haight-ashbury',
  'haight ashbury': 'haight-ashbury',
  'noe': 'noe valley',
  'pac heights': 'pacific heights',
  'bernal': 'bernal heights',
  'potrero': 'potrero hill',
  'rincon hill': 'south beach',
};

export function normalizePropertyType(raw) {
  if (!raw) return 'Single Family Residential';
  const s = String(raw).toLowerCase();
  if (s.includes('condo') || s.includes('co-op') || s.includes('coop') || s.includes('apartment')) {
    return 'Condo/Co-op';
  }
  if (s.includes('townhouse') || s.includes('townhome')) return 'Townhouse';
  if (s.includes('multi') || s.includes('duplex') || s.includes('triplex') || s.includes('fourplex') || s.includes('2-4')) {
    return 'Multi-Family (2-4 Units)';
  }
  return 'Single Family Residential';
}

export function calcSfTransferTax(price) {
  if (!price || price <= 0) return 0;
  let ratePer1000 = 5.0;
  if (price > 25000000) ratePer1000 = 60.0;
  else if (price > 10000000) ratePer1000 = 55.0;
  else if (price > 5000000) ratePer1000 = 22.5;
  else if (price > 1000000) ratePer1000 = 7.5;
  else if (price > 250000) ratePer1000 = 6.8;
  return Math.round((price / 1000) * ratePer1000);
}

export function buildNeighborhoodLookup(neighborhoods = []) {
  const byKey = new Map();
  for (const n of neighborhoods) {
    byKey.set(n.slug, n);
    byKey.set(n.name.toLowerCase(), n);
    for (const a of n.aliases || []) {
      byKey.set(String(a).toLowerCase(), n);
    }
  }
  return byKey;
}

export function matchNeighborhood(rawName, zip, byKey) {
  const tryMatch = (candidate) => {
    if (!candidate) return null;
    const clean = String(candidate).trim().toLowerCase();
    if (byKey.has(clean)) return byKey.get(clean);
    if (ALIAS_MAP[clean] && byKey.has(ALIAS_MAP[clean])) return byKey.get(ALIAS_MAP[clean]);
    for (const [k, v] of byKey.entries()) {
      if (k.length >= 4 && (clean.includes(k) || k.includes(clean))) return v;
    }
    return null;
  };

  // Try raw neighborhood name first, then ZIP fallback
  const direct = tryMatch(rawName);
  if (direct) return direct;
  const zipClean = String(zip || '').slice(0, 5);
  if (SF_ZIP_FALLBACK[zipClean]) {
    return tryMatch(SF_ZIP_FALLBACK[zipClean]);
  }
  return null;
}

export function modelListingClosing(listing, matchedNhood, cityFallback, mortgageRatePct, assumptions = {}) {
  const cfg = { ...DEFAULT_ASSUMPTIONS, ...assumptions };
  const listPrice = Number(listing.listPrice) || 0;
  const propType = normalizePropertyType(listing.propertyType);

  const latestType = matchedNhood?.latestByType?.[propType];
  const latestAll = matchedNhood?.latestByType?.['All Residential'];
  const latestCity =
    cityFallback?.byType?.[propType]?.latest ||
    cityFallback?.byType?.['All Residential']?.latest;

  const useTrailingType =
    latestType &&
    (latestType.homesSold == null || latestType.homesSold < 8) &&
    latestType.trailing12mSaleToList;
  const typeStl = useTrailingType ? latestType.trailing12mSaleToList : latestType?.saleToList;

  const rawRatio =
    Number(listing.overrideSaleToListPct) ||
    typeStl ||
    latestAll?.trailing12mSaleToList ||
    latestAll?.saleToList ||
    latestCity?.saleToList ||
    104.0;

  const benchmarkSource = listing.overrideSaleToListPct
    ? 'Custom Override'
    : useTrailingType
    ? `${matchedNhood.name} (${propType.replace(' Residential', '')}, 12M median)`
    : latestType?.saleToList
    ? `${matchedNhood.name} (${propType.replace(' Residential', '')})`
    : latestAll?.saleToList
    ? `${matchedNhood.name} (All Types)`
    : `SF Citywide (${propType.replace(' Residential', '')})`;

  const likelyClosingPrice = Math.round(listPrice * (rawRatio / 100));
  const expectedOverAsk = likelyClosingPrice - listPrice;
  const expectedOverAskPct = listPrice > 0 ? (likelyClosingPrice / listPrice - 1) * 100 : 0;

  const buyerClosingCosts = Math.round(likelyClosingPrice * (cfg.buyerClosingCostPct / 100));
  const downPaymentDollars = Math.round(likelyClosingPrice * (cfg.downPaymentPct / 100));
  const totalCashToClose = downPaymentDollars + buyerClosingCosts;
  const sfTransferTax = calcSfTransferTax(likelyClosingPrice);

  const isCondo = propType.includes('Condo') || propType.includes('Townhouse');
  const hoaMonthly =
    listing.hoaMonthly !== undefined && listing.hoaMonthly !== null && listing.hoaMonthly !== ''
      ? Number(listing.hoaMonthly)
      : isCondo
      ? cfg.condoHoaMonthly
      : cfg.sfrHoaMonthly;

  const customAssump = {
    ...cfg,
    condoHoaMonthly: hoaMonthly,
    sfrHoaMonthly: hoaMonthly,
  };
  const monthlyAtClose = calcMonthlyPITI(likelyClosingPrice, mortgageRatePct, propType, customAssump);
  const rateNormalizedClose = calcRateNormalizedPrice(likelyClosingPrice, mortgageRatePct, cfg);

  const nhoodMedianSale = latestType?.medianSalePrice || latestAll?.medianSalePrice || latestCity?.medianSalePrice || null;
  const nhoodMedianPpsf = latestType?.salePpsf || latestAll?.salePpsf || latestCity?.salePpsf || null;
  const vsNhoodMedianPct = nhoodMedianSale
    ? Number(((likelyClosingPrice / nhoodMedianSale - 1) * 100).toFixed(1))
    : null;

  const listingPpsf = listing.sqft > 0 ? Math.round(listPrice / listing.sqft) : null;
  const likelyClosePpsf = listing.sqft > 0 ? Math.round(likelyClosingPrice / listing.sqft) : null;
  const vsNhoodPpsfPct =
    nhoodMedianPpsf && likelyClosePpsf
      ? Number(((likelyClosePpsf / nhoodMedianPpsf - 1) * 100).toFixed(1))
      : null;

  let signal = 'Market Rate';
  if (vsNhoodPpsfPct !== null) {
    if (vsNhoodPpsfPct <= -8) signal = 'Below Comp $/SqFt';
    else if (vsNhoodPpsfPct >= 10) signal = 'Premium Pricing';
  } else if (vsNhoodMedianPct !== null) {
    if (vsNhoodMedianPct <= -10) signal = 'Value Entry';
    else if (vsNhoodMedianPct >= 15) signal = 'Above Median';
  }

  return {
    ...listing,
    propertyType: propType,
    hoaMonthly,
    matchedSlug: matchedNhood?.slug || null,
    matchedNeighborhoodName: matchedNhood?.name || listing.neighborhood || 'San Francisco',
    matchedDistrict: matchedNhood?.district || '',
    benchmarkSource,
    saleToListRatioPct: Number(rawRatio.toFixed(1)),
    likelyClosingPrice,
    expectedOverAsk,
    expectedOverAskPct: Number(expectedOverAskPct.toFixed(1)),
    buyerClosingCosts,
    downPaymentDollars,
    totalCashToClose,
    sfTransferTax,
    monthlyAtClose,
    rateNormalizedClose,
    nhoodMedianSale,
    nhoodMedianPpsf,
    listingPpsf,
    likelyClosePpsf,
    vsNhoodMedianPct,
    vsNhoodPpsfPct,
    signal,
  };
}

function calcMeanStd(values) {
  const valid = values.filter((v) => v != null && Number.isFinite(Number(v))).map(Number);
  const n = valid.length;
  if (n < 2) return null;
  const mean = valid.reduce((a, b) => a + b, 0) / n;
  const variance = valid.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1);
  const std = Math.sqrt(variance);
  if (!std || !Number.isFinite(std)) return null;
  return { mean, std, n };
}

/**
 * Compute how many standard deviations each listing's likelyClosingPrice sits
 * from its peer mean (Neighborhood + Type if n>=3 -> Neighborhood All if n>=3 -> SF Type -> SF All).
 */
export function attachClosingZScores(listings = []) {
  if (!listings.length) return [];

  const byNhoodType = new Map();
  const byNhood = new Map();
  const byType = new Map();
  const allVals = [];

  for (const l of listings) {
    const v = l.likelyClosingPrice;
    if (v == null || !Number.isFinite(v)) continue;
    allVals.push(v);
    const slug = l.matchedSlug || l.matchedNeighborhoodName || 'sf';
    const pt = l.propertyType || 'All Residential';
    const ntKey = `${slug}::${pt}`;
    if (!byNhoodType.has(ntKey)) byNhoodType.set(ntKey, []);
    byNhoodType.get(ntKey).push(v);
    if (!byNhood.has(slug)) byNhood.set(slug, []);
    byNhood.get(slug).push(v);
    if (!byType.has(pt)) byType.set(pt, []);
    byType.get(pt).push(v);
  }

  const statsNT = new Map();
  for (const [k, vals] of byNhoodType.entries()) {
    if (vals.length >= 3) {
      const s = calcMeanStd(vals);
      if (s) statsNT.set(k, s);
    }
  }
  const statsN = new Map();
  for (const [k, vals] of byNhood.entries()) {
    if (vals.length >= 3) {
      const s = calcMeanStd(vals);
      if (s) statsN.set(k, s);
    }
  }
  const statsT = new Map();
  for (const [k, vals] of byType.entries()) {
    if (vals.length >= 3) {
      const s = calcMeanStd(vals);
      if (s) statsT.set(k, s);
    }
  }
  const statsAll = calcMeanStd(allVals);

  return listings.map((l) => {
    const v = l.likelyClosingPrice;
    if (v == null || !Number.isFinite(v)) {
      return { ...l, zScore: null, peerMeanClose: null, peerStdClose: null, peerCount: 0, zScoreScope: '' };
    }
    const slug = l.matchedSlug || l.matchedNeighborhoodName || 'sf';
    const pt = l.propertyType || 'All Residential';
    const shortPt = pt.replace(' Residential', '');
    const nhoodName = l.matchedNeighborhoodName || 'San Francisco';

    let stats = statsNT.get(`${slug}::${pt}`);
    let scope = stats ? `${nhoodName} · ${shortPt} (n=${stats.n})` : '';
    if (!stats) {
      stats = statsN.get(slug);
      scope = stats ? `${nhoodName} · All (n=${stats.n})` : '';
    }
    if (!stats) {
      stats = statsT.get(pt);
      scope = stats ? `SF ${shortPt} (n=${stats.n})` : '';
    }
    if (!stats && statsAll) {
      stats = statsAll;
      scope = `SF All (n=${stats.n})`;
    }

    if (!stats) {
      return { ...l, zScore: null, peerMeanClose: null, peerStdClose: null, peerCount: 0, zScoreScope: '' };
    }

    const z = Number(((v - stats.mean) / stats.std).toFixed(2));
    return {
      ...l,
      zScore: z,
      peerMeanClose: Math.round(stats.mean),
      peerStdClose: Math.round(stats.std),
      peerCount: stats.n,
      zScoreScope: scope,
    };
  });
}

export function fmtZScore(z) {
  if (z === null || z === undefined || Number.isNaN(Number(z))) return '—';
  const n = Number(z);
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}σ`;
}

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
  const idx = (patterns) => headers.findIndex((h) => patterns.some((p) => h === p || h.includes(p)));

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
  const iUrl = idx(['URL']);

  for (let r = 1; r < lines.length; r++) {
    const cols = splitCsvLine(lines[r]);
    if (cols.length < 4) continue;
    const price = Number(String(cols[iPrice] || '').replace(/[^0-9.]/g, ''));
    const address = cols[iAddr] || '';
    if (!price || !address) continue;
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
      url: iUrl >= 0 ? cols[iUrl] : '',
      status: 'Active',
    });
  }
  return rows;
}
