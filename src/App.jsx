import React, { Component, useEffect, useMemo, useState } from 'react';
import { SlidersHorizontal, Database } from 'lucide-react';
import { DASHBOARD_VIEWS } from './registry/views';
import { PROPERTY_TYPES, TIME_HORIZONS } from './registry/metrics';
import { DEFAULT_ASSUMPTIONS } from './utils/mortgage';
import {
  attachClosingZScores,
  buildNeighborhoodLookup,
  matchNeighborhood,
  modelListingClosing,
} from './utils/closingModel';
import ListingModal from './components/ListingModal';
import {
  loadSummary,
  loadNeighborhoodsIndex,
  loadGeo,
  loadLiveListingsDb,
} from './services/dataClient';

class ViewErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidUpdate(prevProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }
  render() {
    if (this.state.error) {
      return (
        <div className="card" style={{ padding: 24, color: 'var(--accent-crimson)' }}>
          <strong>View Error:</strong> {String(this.state.error?.message || this.state.error)}
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [activeViewId, setActiveViewId] = useState('overview');
  const [propertyType, setPropertyType] = useState('All Residential');
  const [horizonId, setHorizonId] = useState('5Y');
  const [assumptions, setAssumptions] = useState(DEFAULT_ASSUMPTIONS);
  const [showAssumptions, setShowAssumptions] = useState(false);

  const [summary, setSummary] = useState(null);
  const [neighborhoods, setNeighborhoods] = useState([]);
  const [geo, setGeo] = useState(null);
  const [liveDb, setLiveDb] = useState(null);
  const [selectedSlug, setSelectedSlug] = useState('noe-valley');
  const [inspectedListing, setInspectedListing] = useState(null);
  const [focusedListingId, setFocusedListingId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let active = true;
    Promise.all([
      loadSummary(),
      loadNeighborhoodsIndex(),
      loadGeo(),
      loadLiveListingsDb().catch(() => null),
    ])
      .then(([sumData, nhData, geoData, liveData]) => {
        if (!active) return;
        setSummary(sumData);
        setNeighborhoods(nhData.neighborhoods || []);
        setGeo(geoData);
        setLiveDb(liveData);
        if (nhData.neighborhoods?.length && !nhData.neighborhoods.some((n) => n.slug === 'noe-valley')) {
          setSelectedSlug(nhData.neighborhoods[0].slug);
        }
      })
      .catch((err) => active && setLoadError(err.message))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, []);

  const updateAssumptions = (patch) => {
    setAssumptions((prev) => ({ ...prev, ...patch }));
  };

  // Pre-model all active live DB listings once so every chart view can scatter clickable house dots
  const modeledLiveListings = useMemo(() => {
    const raw = liveDb?.listings || [];
    if (!raw.length || !neighborhoods.length) return [];
    const lookup = buildNeighborhoodLookup(neighborhoods);
    const rate = liveDb?.dbStats?.rate30 || summary?.mortgageRates?.latest30 || 7.21;
    return attachClosingZScores(
      raw.map((item) => {
        const matched = matchNeighborhood(item.neighborhood, item.zip, lookup);
        return modelListingClosing(item, matched, summary?.city, rate, assumptions);
      })
    );
  }, [liveDb, neighborhoods, summary, assumptions]);

  const horizonMonths = TIME_HORIZONS.find((h) => h.id === horizonId)?.months || 60;
  const activeView = DASHBOARD_VIEWS.find((v) => v.id === activeViewId) || DASHBOARD_VIEWS[0];
  const ViewComponent = activeView.component;

  return (
    <div className="app-shell">
      {/* Top Masthead & Navigation */}
      <header className="topbar">
        <div className="topbar-inner">
          <div className="topbar-row">
            <div className="brand">
              <span className="brand-mark" aria-hidden="true">SF</span>
              <div>
                <div className="brand-title">San Francisco Housing Ledger</div>
                <div className="brand-sub">
                  Neighborhood Market Intelligence · Redfin MLS, Zillow ZHVI &amp; FRED Rates
                </div>
              </div>
            </div>

            <div className="topbar-meta">
              {liveDb?.dbStats && (
                <div className="rate-chip" title="Daily SQLite sync via GitHub Actions">
                  <Database size={12} />
                  <span>{liveDb.dbStats.mode === 'live-db' ? 'Live DB' : 'DB Seeded'}</span>
                  <strong>{liveDb.dbStats.activeCount} active</strong>
                </div>
              )}
              {summary?.mortgageRates && (
                <div className="rate-chip">
                  <span>FRED 30Y Fixed</span>
                  <strong>{summary.mortgageRates.latest30?.toFixed(2)}%</strong>
                </div>
              )}
              <button
                type="button"
                id="toggle-assumptions-btn"
                className={`btn btn-sm ${showAssumptions ? 'btn-ink' : ''}`}
                onClick={() => setShowAssumptions((v) => !v)}
              >
                <SlidersHorizontal size={13} /> Mortgage Assumptions
              </button>
            </div>
          </div>

          <nav className="nav-tabs" aria-label="Dashboard Views">
            {DASHBOARD_VIEWS.map((view) => {
              const Icon = view.icon;
              return (
                <button
                  key={view.id}
                  id={`tab-${view.id}`}
                  type="button"
                  className={`nav-tab ${activeViewId === view.id ? 'active' : ''}`}
                  onClick={() => setActiveViewId(view.id)}
                >
                  <Icon size={14} />
                  {view.label}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      {/* Global Persistent Filter Strip */}
      <div className="filter-strip">
        <div className="filter-strip-inner">
          <div className="filter-group">
            <span className="filter-label">Home Type</span>
            <div className="segmented" role="group" aria-label="Property Type Filter">
              {PROPERTY_TYPES.map((pt) => (
                <button
                  key={pt.id}
                  type="button"
                  className={propertyType === pt.id ? 'active' : ''}
                  onClick={() => setPropertyType(pt.id)}
                >
                  {pt.short}
                </button>
              ))}
            </div>
          </div>

          <div className="filter-group">
            <span className="filter-label">Horizon</span>
            <div className="segmented" role="group" aria-label="Time Horizon">
              {TIME_HORIZONS.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  className={horizonId === h.id ? 'active' : ''}
                  onClick={() => setHorizonId(h.id)}
                >
                  {h.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Collapsible Global Mortgage & Closing Cost Assumptions */}
      {showAssumptions && (
        <div className="assumptions-panel">
          <div className="assumptions-inner">
            <div className="field">
              <label>
                <span>Down Payment</span>
                <span className="mono">{assumptions.downPaymentPct}%</span>
              </label>
              <input
                type="number"
                className="input mono"
                min="3"
                max="80"
                value={assumptions.downPaymentPct}
                onChange={(e) => updateAssumptions({ downPaymentPct: Number(e.target.value) || 20 })}
              />
            </div>
            <div className="field">
              <label>
                <span>Baseline Rate (Norm. Price)</span>
                <span className="mono">{assumptions.baselineRatePct}%</span>
              </label>
              <input
                type="number"
                step="0.25"
                className="input mono"
                min="2"
                max="8"
                value={assumptions.baselineRatePct}
                onChange={(e) => updateAssumptions({ baselineRatePct: Number(e.target.value) || 4.0 })}
              />
            </div>
            <div className="field">
              <label>
                <span>SF Property Tax</span>
                <span className="mono">{assumptions.propertyTaxPct}%</span>
              </label>
              <input
                type="number"
                step="0.02"
                className="input mono"
                value={assumptions.propertyTaxPct}
                onChange={(e) => updateAssumptions({ propertyTaxPct: Number(e.target.value) || 1.18 })}
              />
            </div>
            <div className="field">
              <label>
                <span>Condo HOA / Month</span>
                <span className="mono">${assumptions.condoHoaMonthly}</span>
              </label>
              <input
                type="number"
                step="50"
                className="input mono"
                value={assumptions.condoHoaMonthly}
                onChange={(e) => updateAssumptions({ condoHoaMonthly: Number(e.target.value) || 0 })}
              />
            </div>
            <div className="field">
              <label>
                <span>Buyer Closing Fees</span>
                <span className="mono">{assumptions.buyerClosingCostPct}%</span>
              </label>
              <input
                type="number"
                step="0.1"
                className="input mono"
                value={assumptions.buyerClosingCostPct}
                onChange={(e) => updateAssumptions({ buyerClosingCostPct: Number(e.target.value) || 2.2 })}
              />
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setAssumptions(DEFAULT_ASSUMPTIONS)}
            >
              Reset Defaults
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="main-content">
        {loading ? (
          <div className="card" style={{ textAlign: 'center', padding: 48, color: 'var(--ink-secondary)' }}>
            Loading San Francisco neighborhood market datasets...
          </div>
        ) : loadError ? (
          <div className="card" style={{ padding: 28, color: 'var(--accent-crimson)' }}>
            <strong>Dataset Error:</strong> {loadError}
          </div>
        ) : (
          <ViewErrorBoundary resetKey={activeViewId}>
            <ViewComponent
              summary={summary}
              neighborhoods={neighborhoods}
              geo={geo}
              liveDb={liveDb}
              modeledLiveListings={modeledLiveListings}
              onInspectListing={setInspectedListing}
              focusedListingId={focusedListingId}
              propertyType={propertyType}
              horizonMonths={horizonMonths}
              assumptions={assumptions}
              onUpdateAssumptions={updateAssumptions}
              selectedSlug={selectedSlug}
              onSelectNeighborhood={setSelectedSlug}
              initialSlug={selectedSlug}
              onOpenTrends={(slug) => {
                setSelectedSlug(slug);
                setActiveViewId('trends');
              }}
            />
          </ViewErrorBoundary>
        )}
      </main>

      <ListingModal
        listing={inspectedListing}
        assumptions={assumptions}
        onClose={() => setInspectedListing(null)}
        onOpenInLiveTab={(listing) => {
          setFocusedListingId(listing.id);
          setInspectedListing(null);
          setActiveViewId('live-listings');
        }}
      />

      <footer className="app-footer">
        <div className="app-footer-inner">
          <span>
            Redfin Data Center ({summary?.meta?.latestRedfinPeriod || '2026-10-31'}) · Zillow ZHVI · FRED MORTGAGE30US · DataSF · RentCast MLS
          </span>
          <span className="mono" style={{ color: 'var(--ink-secondary)', fontWeight: 500 }}>
            Built by Neon :)
          </span>
        </div>
      </footer>
    </div>
  );
}
