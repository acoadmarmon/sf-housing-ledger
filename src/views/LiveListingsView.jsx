import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Database,
  Upload,
  PlusCircle,
  ExternalLink,
  Trash2,
  AlertCircle,
  CheckCircle2,
  Search,
  TrendingDown,
  X,
} from 'lucide-react';
import TimeSeriesChart from '../components/TimeSeriesChart';
import { PROPERTY_TYPES } from '../registry/metrics';
import { fmtCurrency, fmtPct, fmtNumber } from '../utils/mortgage';
import {
  attachClosingZScores,
  buildNeighborhoodLookup,
  fmtZScore,
  matchNeighborhood,
  modelListingClosing,
  parseRedfinCsv,
} from '../utils/closingModel';
import { loadNeighborhoodDetail } from '../services/dataClient';
import { aggregateLiveListings, appendLivePoint } from '../utils/liveAggregator';

const STORAGE_CUSTOM_KEY = 'sf_housing_custom_listings_v1';

const PRICE_PRESETS = [
  { id: 'any', label: 'Any', min: '', max: '' },
  { id: 'u1m', label: '< $1M', min: '', max: '1000000' },
  { id: '1-1.5m', label: '$1M–$1.5M', min: '1000000', max: '1500000' },
  { id: '1.5-2m', label: '$1.5M–$2M', min: '1500000', max: '2000000' },
  { id: '2-3m', label: '$2M–$3M', min: '2000000', max: '3000000' },
  { id: '3m+', label: '$3M+', min: '3000000', max: '' },
];

function parsePriceInput(raw) {
  if (raw == null) return null;
  const s = String(raw).trim().toLowerCase().replace(/[$,\s]/g, '');
  if (!s) return null;
  let mult = 1;
  let numStr = s;
  if (s.endsWith('m')) {
    mult = 1_000_000;
    numStr = s.slice(0, -1);
  } else if (s.endsWith('k')) {
    mult = 1_000;
    numStr = s.slice(0, -1);
  }
  const n = Number(numStr);
  return Number.isFinite(n) && n >= 0 ? n * mult : null;
}

export default function LiveListingsView({
  market,
  summary,
  neighborhoods,
  liveDb,
  focusedListingId,
  propertyType,
  assumptions,
}) {
  const marketId = market?.id || 'sf';
  const regionNoun = market?.regionNoun || 'Neighborhood';
  const regionPlural = market?.regionPlural || 'Neighborhoods';
  const regionShort = marketId === 'sf' ? 'Nhood' : 'Area';
  const storageKey = marketId === 'sf' ? STORAGE_CUSTOM_KEY : `${STORAGE_CUSTOM_KEY}_${marketId}`;

  const [sourceMode, setSourceMode] = useState('db-active'); // 'db-active' | 'db-drops' | 'db-off' | 'csv'
  const [nhoodFilter, setNhoodFilter] = useState('ALL');
  const [searchText, setSearchText] = useState('');
  const [priceMetric, setPriceMetric] = useState('close'); // 'close' | 'list'
  const [minPrice, setMinPrice] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [sortBy, setSortBy] = useState({ key: 'dom', dir: 'asc' });

  const [csvListings, setCsvListings] = useState([]);
  const [customListings, setCustomListings] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem(storageKey) || '[]');
    } catch {
      return [];
    }
  });
  const [uploadMsg, setUploadMsg] = useState('');
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);

  const [selectedListingId, setSelectedListingId] = useState(focusedListingId || null);
  useEffect(() => {
    if (focusedListingId) {
      setSourceMode('db-active');
      setNhoodFilter('ALL');
      setSearchText('');
      setMinPrice('');
      setMaxPrice('');
      setSelectedListingId(focusedListingId);
    }
  }, [focusedListingId]);
  const [selectedNhoodHistory, setSelectedNhoodHistory] = useState(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [form, setForm] = useState({
    address: '',
    neighborhood: market?.defaultManualNeighborhood || 'Noe Valley',
    propertyType: 'Single Family Residential',
    listPrice: marketId === 'tahoe' ? '1250000' : '1850000',
    beds: '3',
    baths: '2.5',
    sqft: '1900',
    hoaMonthly: '',
    overrideSaleToListPct: '',
    url: '',
  });

  const fileInputRef = useRef(null);
  const latestRate = liveDb?.dbStats?.rate30 || summary?.mortgageRates?.latest30 || 7.21;

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(customListings));
    } catch {}
  }, [storageKey, customListings]);

  const nhoodLookup = useMemo(() => buildNeighborhoodLookup(neighborhoods), [neighborhoods]);

  // Select source dataset and run closing-cost modeling + peer z-scores across all rows
  const modeledListings = useMemo(() => {
    let raw = [];
    if (sourceMode === 'csv') {
      raw = [...customListings, ...csvListings];
    } else if (sourceMode === 'db-off') {
      raw = liveDb?.offMarketRecent || [];
    } else {
      const dbActive = liveDb?.listings || [];
      raw = [...customListings, ...dbActive];
    }

    const enriched = attachClosingZScores(
      raw.map((item) => {
        const matched = matchNeighborhood(item.neighborhood, item.zip, nhoodLookup);
        return modelListingClosing(item, matched, summary?.city, latestRate, assumptions, market);
      }),
      market?.cityShort || 'SF'
    );

    if (sourceMode === 'db-drops') {
      return enriched.filter((x) => (x.priceDropAmount || 0) > 0);
    }
    return enriched;
  }, [sourceMode, csvListings, customListings, liveDb, nhoodLookup, summary, latestRate, assumptions, market]);

  // Distinct matched regions present in current listings (filtered by property type)
  const availableNhoods = useMemo(() => {
    const counts = new Map();
    for (const l of modeledListings) {
      if (propertyType !== 'All Residential' && l.propertyType !== propertyType) continue;
      const nm = l.matchedNeighborhoodName || market?.shortLabel || 'San Francisco';
      counts.set(nm, (counts.get(nm) || 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [modeledListings, propertyType, market]);

  // Quick-select neighborhood pills: if user is typing a neighborhood name, surface matching neighborhoods; otherwise top 10
  const quickNhoodChips = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (q) {
      const matching = availableNhoods.filter(([name]) => name.toLowerCase().includes(q));
      if (matching.length) return matching.slice(0, 10);
    }
    const top = availableNhoods.slice(0, 10);
    if (nhoodFilter !== 'ALL' && !top.some(([n]) => n === nhoodFilter)) {
      const found = availableNhoods.find(([n]) => n === nhoodFilter);
      if (found) return [found, ...top.slice(0, 9)];
    }
    return top;
  }, [availableNhoods, searchText, nhoodFilter]);

  const parsedMinPrice = parsePriceInput(minPrice);
  const parsedMaxPrice = parsePriceInput(maxPrice);

  const visibleListings = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const list = modeledListings.filter((l) => {
      if (propertyType !== 'All Residential' && l.propertyType !== propertyType) return false;
      if (nhoodFilter !== 'ALL' && l.matchedNeighborhoodName !== nhoodFilter) return false;
      const priceVal = priceMetric === 'list' ? l.listPrice : l.likelyClosingPrice;
      if (parsedMinPrice != null && (priceVal == null || priceVal < parsedMinPrice)) return false;
      if (parsedMaxPrice != null && (priceVal == null || priceVal > parsedMaxPrice)) return false;
      if (
        q &&
        !(l.address || '').toLowerCase().includes(q) &&
        !(l.matchedNeighborhoodName || '').toLowerCase().includes(q) &&
        !(l.neighborhood || '').toLowerCase().includes(q) &&
        !(l.matchedDistrict || '').toLowerCase().includes(q) &&
        !(l.zip || '').includes(q)
      ) {
        return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      const av = a[sortBy.key];
      const bv = b[sortBy.key];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      return sortBy.dir === 'asc' ? av - bv : bv - av;
    });
  }, [modeledListings, propertyType, nhoodFilter, searchText, priceMetric, parsedMinPrice, parsedMaxPrice, sortBy]);

  const visibleStats = useMemo(() => {
    const vals = visibleListings.map((l) => l.likelyClosingPrice).filter((v) => v != null && Number.isFinite(v));
    if (!vals.length) return null;
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const std =
      vals.length >= 2
        ? Math.sqrt(vals.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (vals.length - 1))
        : null;
    return { count: vals.length, meanClose: Math.round(mean), stdClose: std ? Math.round(std) : null };
  }, [visibleListings]);

  const selectedListing = useMemo(
    () => visibleListings.find((l) => l.id === selectedListingId) || visibleListings[0] || null,
    [visibleListings, selectedListingId]
  );

  // Lazy-load selected listing's region 5Y closing price curve
  useEffect(() => {
    const slug = selectedListing?.matchedSlug;
    if (!slug) {
      setSelectedNhoodHistory(null);
      return;
    }
    let active = true;
    loadNeighborhoodDetail(slug, marketId)
      .then((d) => active && setSelectedNhoodHistory(d))
      .catch(() => active && setSelectedNhoodHistory(null));
    return () => {
      active = false;
    };
  }, [selectedListing?.matchedSlug, marketId]);

  const handleCsvFile = async (file) => {
    if (!file) return;
    setError('');
    setUploadMsg('');
    try {
      const parsed = parseRedfinCsv(await file.text());
      if (!parsed.length) {
        throw new Error('No valid listings found. Ensure this is a Redfin "Download All" CSV export.');
      }
      setCsvListings(parsed);
      setSourceMode('csv');
      setSelectedListingId(parsed[0].id);
      setUploadMsg(`Imported ${parsed.length} live listings from "${file.name}".`);
    } catch (err) {
      setError(err.message);
    }
  };

  const handleManualSubmit = (e) => {
    e.preventDefault();
    const item = {
      id: `custom-${Date.now()}`,
      source: 'Manual Entry',
      address: form.address.trim() || `Custom ${market?.cityShort || 'SF'} Listing`,
      neighborhood: form.neighborhood,
      propertyType: form.propertyType,
      listPrice: Number(form.listPrice),
      beds: form.beds ? Number(form.beds) : null,
      baths: form.baths ? Number(form.baths) : null,
      sqft: form.sqft ? Number(form.sqft) : null,
      dom: 0,
      hoaMonthly: form.hoaMonthly !== '' ? Number(form.hoaMonthly) : null,
      overrideSaleToListPct: form.overrideSaleToListPct !== '' ? Number(form.overrideSaleToListPct) : null,
      url: form.url.trim(),
      status: 'Active',
    };
    setCustomListings((prev) => [item, ...prev].slice(0, 30));
    setSelectedListingId(item.id);
    setShowAddForm(false);
    setNhoodFilter('ALL');
  };

  const toggleSort = (key) => {
    setSortBy((prev) =>
      prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }
    );
  };

  const listingHistoryChart = useMemo(() => {
    if (!selectedListing) return null;
    const pt = selectedListing.propertyType || 'Single Family Residential';
    const rawSeries =
      selectedNhoodHistory?.byType?.[pt]?.series ||
      selectedNhoodHistory?.byType?.['All Residential']?.series ||
      summary?.city?.byType?.[pt]?.series ||
      [];
    const sliced = rawSeries.slice(-60);
    const crossoverDate = sliced.length ? sliced[sliced.length - 1].date : summary?.meta?.latestRedfinPeriod;
    const liveDate = liveDb?.dbStats?.lastRunDate || '2026-11-29';
    const nhoodLiveAgg =
      aggregateLiveListings(modeledListings, { propertyType: pt, slug: selectedListing.matchedSlug, liveDate }) ||
      aggregateLiveListings(modeledListings, { propertyType: 'All Residential', slug: selectedListing.matchedSlug, liveDate });

    const histClose = sliced.map((d) => ({ date: d.date, value: d.medianSalePrice }));
    const histList = sliced.map((d) => ({ date: d.date, value: d.medianListPrice }));
    const lastHistClose = [...sliced].reverse().find((d) => d.medianSalePrice != null)?.medianSalePrice ?? null;

    const referenceLines = [
      {
        value: selectedListing.likelyClosingPrice,
        label: `Likely Close: ${fmtCurrency(selectedListing.likelyClosingPrice, true)}`,
        align: 'right',
        color: '#c84b31',
        dashed: false,
      },
      {
        value: selectedListing.listPrice,
        label: `Ask: ${fmtCurrency(selectedListing.listPrice, true)}`,
        align: 'left',
        color: '#32547d',
        dashed: true,
      },
    ];
    if (lastHistClose != null) {
      referenceLines.push({
        value: lastHistClose,
        label: `Last Hist. Close: ${fmtCurrency(lastHistClose, true)}`,
        align: 'center',
        color: '#1b6b73',
        dotted: true,
      });
    }

    return {
      crossoverDate,
      series: [
        {
          id: 'nhood-close',
          label: `${selectedListing.matchedNeighborhoodName} Closing (Live = Modeled)`,
          color: '#1b6b73',
          data: nhoodLiveAgg ? appendLivePoint(histClose, nhoodLiveAgg.date, nhoodLiveAgg.medianSalePrice) : histClose,
        },
        {
          id: 'nhood-list',
          label: `${regionNoun} List (Live = Active Ask)`,
          color: '#76808e',
          dashed: true,
          data: nhoodLiveAgg ? appendLivePoint(histList, nhoodLiveAgg.date, nhoodLiveAgg.medianListPrice) : histList,
        },
      ],
      referenceLines,
      markers: [
        {
          value: selectedListing.likelyClosingPrice,
          label: '',
          color: '#c84b31',
        },
      ],
    };
  }, [selectedListing, selectedNhoodHistory, summary, liveDb, modeledListings, regionNoun]);

  const dbStats = liveDb?.dbStats;

  return (
    <div className="stack-lg">
      {/* Live Daily SQLite Database Header */}
      <section className="card">
        <div className="card-header" style={{ marginBottom: 14 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <span className={`badge ${dbStats?.mode === 'live-db' ? 'badge-good' : 'badge-amber'}`}>
                <Database size={11} />{' '}
                {dbStats?.mode === 'live-db' ? 'RentCast MLS DB' : 'Seeded'}
              </span>
              {dbStats?.lastRunDate && (
                <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                  Synced <strong className="mono">{dbStats.lastRunDate}</strong> · {latestRate.toFixed(2)}% 30Y
                </span>
              )}
            </div>
            <h2 className="card-title">{market?.liveSectionTitle || 'Live Listings & Closing Cost Model'}</h2>
          </div>
          <button
            type="button"
            id="btn-add-manual-listing"
            className="btn btn-primary"
            onClick={() => setShowAddForm((v) => !v)}
          >
            <PlusCircle size={14} /> {showAddForm ? 'Close' : '+ Add Listing'}
          </button>
        </div>

        {/* DB Stats KPI Strip */}
        {dbStats && (
          <div className="kpi-grid" style={{ marginBottom: 14 }}>
            <div className="kpi-card">
              <div className="kpi-label">Active Listings in DB</div>
              <div className="kpi-value">{fmtNumber(dbStats.activeCount)}</div>
              <div className="kpi-footer">
                <span>New today: {fmtNumber(dbStats.newTodayCount)}</span>
                <span
                  className="mono"
                  title={
                    marketId === 'sf' && dbStats.targetNeighborhoods?.length
                      ? `1.58 mi radius around ${dbStats.targetNeighborhoods.join(', ')}`
                      : market?.liveScopeLabel || 'Marketwide'
                  }
                >
                  {marketId === 'sf' && dbStats.targetNeighborhoods?.length
                    ? 'South-Central Radius'
                    : market?.liveScopeLabel || 'Marketwide'}
                </span>
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Price Drops Tracked</div>
              <div className="kpi-value">{fmtNumber(dbStats.priceDropCount)}</div>
              <div className="kpi-footer"><span>Accumulates across daily snapshots</span></div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Recently Off-Market</div>
              <div className="kpi-value">{fmtNumber(dbStats.offMarketCount)}</div>
              <div className="kpi-footer"><span>Listings removed / went pending</span></div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">
                <span>Monthly Free API Quota</span>
                <span className="badge badge-teal">Hard Capped</span>
              </div>
              <div className="kpi-value">
                {dbStats.monthlyApiCallsUsed} / {dbStats.monthlyApiCallCap}
              </div>
              <div className="kpi-footer"><span>1 call/day (alternates SF &amp; Tahoe) · 50 free/mo</span></div>
            </div>
          </div>
        )}

        {/* Source / View Mode Tabs + Filters */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div className="segmented" role="group" aria-label="Listing Dataset">
            <button
              type="button"
              className={sourceMode === 'db-active' ? 'active' : ''}
              onClick={() => setSourceMode('db-active')}
            >
              Active DB ({fmtNumber((liveDb?.listings?.length || 0) + customListings.length)})
            </button>
            <button
              type="button"
              className={sourceMode === 'db-drops' ? 'active' : ''}
              onClick={() => setSourceMode('db-drops')}
            >
              Price Drops ({fmtNumber(dbStats?.priceDropCount || 0)})
            </button>
            <button
              type="button"
              className={sourceMode === 'db-off' ? 'active' : ''}
              onClick={() => setSourceMode('db-off')}
            >
              Off-Market ({fmtNumber(dbStats?.offMarketCount || 0)})
            </button>
            <button
              type="button"
              className={sourceMode === 'csv' ? 'active' : ''}
              onClick={() => setSourceMode('csv')}
            >
              Redfin CSV Upload ({csvListings.length})
            </button>
          </div>

          <div className="filter-group" style={{ flex: '1 1 320px', justifyContent: 'flex-end' }}>
            <select
              id="live-nhood-select"
              className="select"
              value={nhoodFilter}
              onChange={(e) => setNhoodFilter(e.target.value)}
              aria-label={`Filter by ${regionNoun.toLowerCase()}`}
              style={{ flex: '1 1 170px', minWidth: 0 }}
            >
              <option value="ALL">All {regionPlural} ({availableNhoods.reduce((a, [, c]) => a + c, 0)})</option>
              {availableNhoods.map(([name, cnt]) => (
                <option key={name} value={name}>
                  {name} ({cnt})
                </option>
              ))}
            </select>
            <div style={{ position: 'relative', flex: '1 1 220px', minWidth: 0, maxWidth: '100%' }}>
              <Search
                size={13}
                style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--ink-muted)' }}
              />
              <input
                id="live-listing-search"
                className="input"
                style={{ paddingLeft: 28, paddingRight: searchText ? 28 : 10, width: '100%' }}
                placeholder={`Search ${regionNoun.toLowerCase()}, address, ZIP...`}
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
              />
              {searchText && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearchText('')}
                  style={{
                    position: 'absolute',
                    right: 6,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--ink-muted)',
                    cursor: 'pointer',
                    padding: 2,
                    display: 'inline-flex',
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Quick Neighborhood Filter Pills + Filtered Mean / Std Dev Strip */}
        {quickNhoodChips.length > 0 && (
          <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className={`btn btn-sm ${nhoodFilter === 'ALL' ? 'btn-ink' : ''}`}
              onClick={() => setNhoodFilter('ALL')}
            >
              All ({availableNhoods.reduce((a, [, c]) => a + c, 0)})
            </button>
            {quickNhoodChips.map(([name, cnt]) => (
              <button
                key={name}
                type="button"
                className={`btn btn-sm ${nhoodFilter === name ? 'btn-primary' : ''}`}
                onClick={() => setNhoodFilter(nhoodFilter === name ? 'ALL' : name)}
              >
                {name} ({cnt})
              </button>
            ))}
            {(nhoodFilter !== 'ALL' || searchText || minPrice || maxPrice) && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setNhoodFilter('ALL');
                  setSearchText('');
                  setMinPrice('');
                  setMaxPrice('');
                }}
              >
                <X size={12} /> Reset
              </button>
            )}
          </div>
        )}

        {/* Price Filter Row (Likely Close vs. List Price + Quick Presets + Min/Max) */}
        <div
          style={{
            marginTop: 10,
            paddingTop: 10,
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <span className="filter-label" style={{ marginRight: 0 }}>Price</span>
          <div className="segmented" role="group" aria-label="Price Filter Basis">
            <button
              type="button"
              className={priceMetric === 'close' ? 'active' : ''}
              onClick={() => setPriceMetric('close')}
            >
              Likely Close
            </button>
            <button
              type="button"
              className={priceMetric === 'list' ? 'active' : ''}
              onClick={() => setPriceMetric('list')}
            >
              List Price
            </button>
          </div>

          <div className="segmented" role="group" aria-label="Price Range Presets">
            {PRICE_PRESETS.map((p) => {
              const isActive = minPrice === p.min && maxPrice === p.max;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={isActive ? 'active' : ''}
                  onClick={() => {
                    setMinPrice(p.min);
                    setMaxPrice(p.max);
                  }}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 210px', minWidth: 0, maxWidth: 260 }}>
            <input
              id="live-min-price"
              className="input mono"
              style={{ width: '100%', minWidth: 0, padding: '5px 8px', fontSize: 12 }}
              placeholder="Min (e.g. 1M)"
              aria-label="Minimum price"
              value={minPrice}
              onChange={(e) => setMinPrice(e.target.value)}
            />
            <span style={{ color: 'var(--ink-muted)', fontSize: 12 }}>–</span>
            <input
              id="live-max-price"
              className="input mono"
              style={{ width: '100%', minWidth: 0, padding: '5px 8px', fontSize: 12 }}
              placeholder="Max (e.g. 2.5M)"
              aria-label="Maximum price"
              value={maxPrice}
              onChange={(e) => setMaxPrice(e.target.value)}
            />
          </div>
        </div>

        {visibleStats && (
          <div
            style={{
              marginTop: 10,
              padding: '8px 12px',
              background: 'var(--bg-well)',
              borderRadius: 'var(--radius-sm)',
              display: 'flex',
              flexWrap: 'wrap',
              gap: '6px 16px',
              fontSize: 12,
              color: 'var(--ink-secondary)',
            }}
          >
            <span>
              Filtered: <strong className="mono">{fmtNumber(visibleStats.count)}</strong>
              {nhoodFilter !== 'ALL' ? ` in ${nhoodFilter}` : ''}
              {(parsedMinPrice != null || parsedMaxPrice != null)
                ? ` (${priceMetric === 'list' ? 'List' : 'Likely Close'} ${parsedMinPrice != null ? fmtCurrency(parsedMinPrice, true) : '$0'}–${parsedMaxPrice != null ? fmtCurrency(parsedMaxPrice, true) : '∞'})`
                : ''}
            </span>
            <span>
              Mean Likely Close: <strong className="mono">{fmtCurrency(visibleStats.meanClose, true)}</strong>
            </span>
            {visibleStats.stdClose != null && (
              <span>
                Std Dev (σ): <strong className="mono">{fmtCurrency(visibleStats.stdClose, true)}</strong>
              </span>
            )}
          </div>
        )}

        {/* Redfin CSV Dropzone */}
        {sourceMode === 'csv' && (
          <div
            className={`dropzone ${dragging ? 'dragging' : ''}`}
            style={{ marginTop: 14 }}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              handleCsvFile(e.dataTransfer.files?.[0]);
            }}
            onClick={() => fileInputRef.current?.click()}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              style={{ display: 'none' }}
              onChange={(e) => handleCsvFile(e.target.files?.[0])}
            />
            <Upload size={20} style={{ color: 'var(--accent-primary)', marginBottom: 6 }} />
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>
              {market?.csvHint || 'Drop a Redfin "Download All" CSV here (or click to browse)'}
            </div>
            <div style={{ fontSize: 12, color: 'var(--ink-secondary)', marginTop: 4 }}>
              Parsed 100% locally in your browser — supports up to 350 listings per Redfin export.
            </div>
          </div>
        )}

        {uploadMsg && (
          <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 6, color: 'var(--accent-forest)', fontSize: 12.5, fontWeight: 600 }}>
            <CheckCircle2 size={15} /> {uploadMsg}
          </div>
        )}
        {error && (
          <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 6, color: 'var(--accent-crimson)', fontSize: 12.5, fontWeight: 600 }}>
            <AlertCircle size={15} /> {error}
          </div>
        )}

        {/* Manual Quick-Add Form */}
        {showAddForm && (
          <form
            onSubmit={handleManualSubmit}
            style={{
              marginTop: 14,
              padding: 16,
              background: 'var(--bg-well)',
              borderRadius: 'var(--radius-md)',
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(165px, 1fr))',
              gap: 12,
              alignItems: 'end',
            }}
          >
            <div className="field">
              <label>Address</label>
              <input
                className="input"
                required
                placeholder={market?.manualAddressPlaceholder || 'e.g. 428 Jersey St'}
                value={form.address}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
              />
            </div>
            <div className="field">
              <label>{regionNoun}</label>
              <select
                className="select"
                value={form.neighborhood}
                onChange={(e) => setForm({ ...form, neighborhood: e.target.value })}
              >
                {(neighborhoods || []).map((n) => (
                  <option key={n.slug} value={n.name}>
                    {n.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Property Type</label>
              <select
                className="select"
                value={form.propertyType}
                onChange={(e) => setForm({ ...form, propertyType: e.target.value })}
              >
                {PROPERTY_TYPES.filter((p) => p.id !== 'All Residential').map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.short}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>List Price ($)</label>
              <input
                type="number"
                className="input mono"
                required
                value={form.listPrice}
                onChange={(e) => setForm({ ...form, listPrice: e.target.value })}
              />
            </div>
            <div className="field">
              <label>Sq.Ft.</label>
              <input
                type="number"
                className="input mono"
                value={form.sqft}
                onChange={(e) => setForm({ ...form, sqft: e.target.value })}
              />
            </div>
            <div className="field">
              <label>HOA/mo (opt)</label>
              <input
                type="number"
                className="input mono"
                placeholder="Auto"
                value={form.hoaMonthly}
                onChange={(e) => setForm({ ...form, hoaMonthly: e.target.value })}
              />
            </div>
            <div className="field">
              <label>Custom S/L % (opt)</label>
              <input
                type="number"
                step="0.5"
                className="input mono"
                placeholder="Auto Redfin"
                value={form.overrideSaleToListPct}
                onChange={(e) => setForm({ ...form, overrideSaleToListPct: e.target.value })}
              />
            </div>
            <button type="submit" className="btn btn-primary">
              Calculate &amp; Add
            </button>
          </form>
        )}
      </section>

      {/* Selected Listing Deep Closing-Cost Breakdown + Historical Overlay */}
      {selectedListing && (
        <section className="grid-map-layout">
          <div className="card">
            <div className="card-header" style={{ marginBottom: 12 }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                  <span className="badge badge-teal">{selectedListing.source}</span>
                  <span className="badge badge-neutral">{selectedListing.propertyType}</span>
                  <span
                    className={`badge ${
                      selectedListing.signal.includes('Below') || selectedListing.signal.includes('Value')
                        ? 'badge-good'
                        : selectedListing.signal.includes('Premium') || selectedListing.signal.includes('Above')
                        ? 'badge-hot'
                        : 'badge-amber'
                    }`}
                  >
                    {selectedListing.signal}
                  </span>
                  {selectedListing.zScore != null && (
                    <span
                      className={`badge ${
                        selectedListing.zScore <= -0.5
                          ? 'badge-good'
                          : selectedListing.zScore >= 0.75
                          ? 'badge-hot'
                          : 'badge-neutral'
                      }`}
                      title={`Peer mean ${fmtCurrency(selectedListing.peerMeanClose, true)}, std dev ${fmtCurrency(selectedListing.peerStdClose, true)} (${selectedListing.zScoreScope})`}
                    >
                      {fmtZScore(selectedListing.zScore)} vs mean
                    </span>
                  )}
                  {(selectedListing.priceDropAmount || 0) > 0 && (
                    <span className="badge badge-good">
                      <TrendingDown size={11} /> -{fmtCurrency(selectedListing.priceDropAmount, true)} drop
                    </span>
                  )}
                </div>
                <h3 className="card-title">{selectedListing.address}</h3>
                <p className="card-subtitle">
                  {selectedListing.matchedNeighborhoodName}
                  {selectedListing.zip ? ` (${selectedListing.zip})` : ''}
                  {selectedListing.beds ? ` · ${selectedListing.beds} bd` : ''}
                  {selectedListing.baths ? ` / ${selectedListing.baths} ba` : ''}
                  {selectedListing.sqft ? ` · ${fmtNumber(selectedListing.sqft)} sqft` : ''}
                  {selectedListing.dom != null ? ` · ${selectedListing.dom}d on market` : ''}
                </p>
              </div>
              {selectedListing.url && (
                <a
                  href={selectedListing.url}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-primary btn-sm"
                  style={{ textDecoration: 'none' }}
                >
                  {selectedListing.url.includes('redfin.com') ? 'Open in Redfin' : 'Open in Zillow'} <ExternalLink size={12} />
                </a>
              )}
            </div>

            {listingHistoryChart && (
              <TimeSeriesChart
                series={listingHistoryChart.series}
                crossoverDate={listingHistoryChart.crossoverDate}
                referenceLines={listingHistoryChart.referenceLines}
                scatterPoints={modeledListings
                  .filter(
                    (l) =>
                      l.matchedSlug === selectedListing.matchedSlug &&
                      (propertyType === 'All Residential' || l.propertyType === propertyType)
                  )
                  .slice(0, 60)
                  .map((l) => ({
                    id: l.id,
                    value: l.likelyClosingPrice,
                    color: l.id === selectedListing.id ? '#c84b31' : '#32547d',
                    selected: l.id === selectedListing.id,
                    dom: l.dom,
                    label: l.address,
                    sublabel: `${l.propertyType.replace(' Residential', '')}${l.beds ? ` · ${l.beds}bd/${l.baths || '?'}ba` : ''}${l.sqft ? ` · ${fmtNumber(l.sqft)}sf` : ''}`,
                    detail: `Ask ${fmtCurrency(l.listPrice, true)} → Close ${fmtCurrency(l.likelyClosingPrice, true)}${l.zScore != null ? ` (${fmtZScore(l.zScore)})` : ''} · ${l.dom ?? 0}d DOM`,
                    listing: l,
                  }))}
                onScatterClick={(pt) => pt.listing && setSelectedListingId(pt.listing.id)}
                height={270}
                yFormat={(v) => fmtCurrency(v, true)}
              />
            )}
          </div>

          <div className="card">
            <div className="card-header" style={{ marginBottom: 12 }}>
              <div>
                <h3 className="card-title">Likely Closing Cost Breakdown</h3>
                <p className="card-subtitle">
                  Modeled using <strong>{selectedListing.benchmarkSource}</strong> ({fmtPct(selectedListing.saleToListRatioPct, false, 1)} avg S/L).
                </p>
              </div>
            </div>

            <div className="verdict-split-grid" style={{ marginBottom: 14 }}>
              <div className="verdict-stat">
                <div className="verdict-stat-label">Asking List Price</div>
                <div className="verdict-stat-val">{fmtCurrency(selectedListing.listPrice)}</div>
                <div className="verdict-stat-sub">
                  {selectedListing.listingPpsf ? `$${selectedListing.listingPpsf}/sf` : 'Current ask'}
                </div>
              </div>
              <div className="verdict-stat" style={{ background: 'var(--accent-primary-soft)' }}>
                <div className="verdict-stat-label" style={{ color: 'var(--accent-primary)' }}>
                  Likely Closing Price
                </div>
                <div className="verdict-stat-val" style={{ color: 'var(--accent-primary)' }}>
                  {fmtCurrency(selectedListing.likelyClosingPrice)}
                </div>
                <div className="verdict-stat-sub">
                  {selectedListing.expectedOverAsk >= 0 ? '+' : ''}
                  {fmtCurrency(selectedListing.expectedOverAsk, true)} ({fmtPct(selectedListing.expectedOverAskPct, true)})
                  {selectedListing.zScore != null ? ` · ${fmtZScore(selectedListing.zScore)}` : ''}
                </div>
              </div>
              <div className="verdict-stat">
                <div className="verdict-stat-label">Total Cash to Close</div>
                <div className="verdict-stat-val">{fmtCurrency(selectedListing.totalCashToClose)}</div>
                <div className="verdict-stat-sub">
                  {assumptions.downPaymentPct}% down + {fmtCurrency(selectedListing.buyerClosingCosts, true)} fees
                </div>
              </div>
              <div className="verdict-stat">
                <div className="verdict-stat-label">Monthly PITI at Close</div>
                <div className="verdict-stat-val">{fmtCurrency(selectedListing.monthlyAtClose?.total)}/mo</div>
                <div className="verdict-stat-sub">
                  P&amp;I {fmtCurrency(selectedListing.monthlyAtClose?.pi)} + Tax/Ins/HOA
                </div>
              </div>
            </div>

            <div style={{ fontSize: 12.5, color: 'var(--ink-secondary)', borderTop: '1px solid var(--border-subtle)', paddingTop: 10, display: 'flex', flexDirection: 'column', gap: 5 }}>
              {selectedListing.zScore != null && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                  <span>Std Dev from Mean ({selectedListing.zScoreScope}):</span>
                  <strong className={`mono ${selectedListing.zScore <= 0 ? 'delta-down' : 'delta-up'}`} style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {fmtZScore(selectedListing.zScore)} (μ {fmtCurrency(selectedListing.peerMeanClose, true)} · σ {fmtCurrency(selectedListing.peerStdClose, true)})
                  </strong>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                <span>{regionNoun} Median Closing ({selectedListing.matchedNeighborhoodName}):</span>
                <strong className="mono">{fmtCurrency(selectedListing.nhoodMedianSale)}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                <span>Likely Close vs. {regionNoun} Median:</span>
                <strong className={`mono ${(selectedListing.vsNhoodMedianPct || 0) <= 0 ? 'delta-down' : 'delta-up'}`}>
                  {fmtPct(selectedListing.vsNhoodMedianPct, true)}
                </strong>
              </div>
              {selectedListing.likelyClosePpsf && selectedListing.nhoodMedianPpsf && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                  <span>Likely Close $/SqFt vs. {regionShort} (${Math.round(selectedListing.nhoodMedianPpsf)}/sf):</span>
                  <strong className={`mono ${(selectedListing.vsNhoodPpsfPct || 0) <= 0 ? 'delta-down' : 'delta-up'}`}>
                    ${selectedListing.likelyClosePpsf}/sf ({fmtPct(selectedListing.vsNhoodPpsfPct, true)})
                  </strong>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                <span>Rate-Normalized Price ({assumptions.baselineRatePct}% baseline):</span>
                <strong className="mono">{fmtCurrency(selectedListing.rateNormalizedClose)}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                <span>{market?.transferTaxLabel || 'Transfer Tax'}:</span>
                <span className="mono">{fmtCurrency(selectedListing.sfTransferTax)}</span>
              </div>
              {selectedListing.firstSeenAt && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                  <span>Tracked in SQLite DB since:</span>
                  <span className="mono">{selectedListing.firstSeenAt}</span>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Listings Table */}
      <section className="card">
        <div className="card-header" style={{ marginBottom: 10 }}>
          <div>
            <h3 className="card-title">
              Listings ({Math.min(visibleListings.length, 100)} / {fmtNumber(visibleListings.length)})
            </h3>
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Address &amp; {regionNoun}</th>
                <th>Type</th>
                <th className="num" onClick={() => toggleSort('listPrice')}>List Price</th>
                <th className="num" onClick={() => toggleSort('saleToListRatioPct')}>{regionShort} S/L</th>
                <th className="num" onClick={() => toggleSort('likelyClosingPrice')}>Likely Close</th>
                <th className="num" onClick={() => toggleSort('zScore')}>vs Mean (<span style={{ textTransform: 'none' }}>σ</span>)</th>
                <th className="num" onClick={() => toggleSort('totalCashToClose')}>Cash to Close</th>
                <th className="num" onClick={() => toggleSort('dom')}>DOM</th>
                <th className="num" onClick={() => toggleSort('vsNhoodMedianPct')}>vs Median</th>
                <th>Signal</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {visibleListings.slice(0, 100).map((item) => (
                <tr
                  key={item.id}
                  className={selectedListing?.id === item.id ? 'selected-row' : ''}
                  style={{ cursor: 'pointer' }}
                  onClick={() => setSelectedListingId(item.id)}
                >
                  <td>
                    <div style={{ fontWeight: 600 }}>{item.address}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                      {item.matchedNeighborhoodName}
                      {item.beds ? ` · ${item.beds}bd/${item.baths || '?'}ba` : ''}
                      {item.sqft ? ` · ${fmtNumber(item.sqft)}sf` : ''}
                    </div>
                  </td>
                  <td style={{ fontSize: 12 }}>{item.propertyType.replace(' Residential', '')}</td>
                  <td className="num">{fmtCurrency(item.listPrice, true)}</td>
                  <td className="num">
                    <span className={`badge ${item.saleToListRatioPct >= 108 ? 'badge-hot' : item.saleToListRatioPct >= 100 ? 'badge-amber' : 'badge-good'}`}>
                      {fmtPct(item.saleToListRatioPct, false, 1)}
                    </span>
                  </td>
                  <td className="num" style={{ fontWeight: 700, color: 'var(--accent-primary)' }}>
                    {fmtCurrency(item.likelyClosingPrice, true)}
                  </td>
                  <td
                    className="num"
                    title={
                      item.zScore != null
                        ? `${item.zScoreScope} · Mean ${fmtCurrency(item.peerMeanClose, true)} · σ ${fmtCurrency(item.peerStdClose, true)}`
                        : ''
                    }
                  >
                    {item.zScore != null ? (
                      <span
                        className={`badge ${
                          item.zScore <= -0.5 ? 'badge-good' : item.zScore >= 0.75 ? 'badge-hot' : 'badge-neutral'
                        }`}
                      >
                        {fmtZScore(item.zScore)}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="num">{fmtCurrency(item.totalCashToClose, true)}</td>
                  <td className="num">{item.dom != null ? `${item.dom}d` : '—'}</td>
                  <td className="num">
                    <span className={(item.vsNhoodMedianPct || 0) <= 0 ? 'delta-down' : 'delta-up'}>
                      {fmtPct(item.vsNhoodMedianPct, true)}
                    </span>
                  </td>
                  <td>
                    <span
                      className={`badge ${
                        item.signal.includes('Below') || item.signal.includes('Value')
                          ? 'badge-good'
                          : item.signal.includes('Premium') || item.signal.includes('Above')
                          ? 'badge-hot'
                          : 'badge-neutral'
                      }`}
                    >
                      {item.signal}
                    </span>
                  </td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      {item.url && (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          className="btn btn-sm"
                          style={{ textDecoration: 'none', padding: '4px 8px', fontSize: 11.5 }}
                          onClick={(e) => e.stopPropagation()}
                          title={item.url.includes('redfin.com') ? 'Open listing in Redfin' : 'Open listing in Zillow'}
                        >
                          {item.url.includes('redfin.com') ? 'Redfin' : 'Zillow'} <ExternalLink size={11} />
                        </a>
                      )}
                      {item.id.startsWith('custom-') && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          title="Remove custom listing"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCustomListings((prev) => prev.filter((x) => x.id !== item.id));
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {!visibleListings.length && (
                <tr>
                  <td colSpan={11} style={{ textAlign: 'center', padding: 28, color: 'var(--ink-muted)' }}>
                    {sourceMode === 'db-drops'
                      ? 'No price drops detected yet — price drops will appear automatically as daily snapshots accumulate.'
                      : sourceMode === 'db-off'
                      ? 'No off-market transitions yet — listings that disappear between daily runs will show up here.'
                      : 'No listings match the current filters.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
