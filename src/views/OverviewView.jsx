import React, { useMemo, useState } from 'react';
import { ArrowUpRight, ArrowDownRight, Search, MapPin, TrendingUp } from 'lucide-react';
import SFMap from '../components/SFMap';
import TimeSeriesChart from '../components/TimeSeriesChart';
import { METRICS, METRIC_LIST } from '../registry/metrics';
import { fmtCurrency, fmtMonth, fmtPct, fmtNumber, calcMonthlyPITI, calcRateNormalizedPrice } from '../utils/mortgage';
import { aggregateLiveListings, appendLivePoint, sampleEvenly } from '../utils/liveAggregator';

export default function OverviewView({
  market,
  summary,
  neighborhoods,
  geo,
  liveDb,
  modeledLiveListings = [],
  onInspectListing,
  propertyType,
  horizonMonths,
  assumptions,
  selectedSlug,
  onSelectNeighborhood,
  onOpenTrends,
}) {
  const isSf = !market || market.id === 'sf';
  const regionNoun = market?.regionNoun || 'Neighborhood';
  const regionPlural = market?.regionPlural || 'Neighborhoods';
  const [mapMetricId, setMapMetricId] = useState('medianSalePrice');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState({ key: 'medianSalePrice', dir: 'desc' });

  const latestRate = summary?.mortgageRates?.latest30 || 7.21;
  const mapMetric = METRICS[mapMetricId] || METRICS.medianSalePrice;

  const cityTypeBlock = summary?.city?.byType?.[propertyType] || summary?.city?.byType?.['All Residential'];
  const cityLatest = cityTypeBlock?.latest || {};
  const citySfrLatest = summary?.city?.byType?.['Single Family Residential']?.latest || {};
  const cityCondoLatest = summary?.city?.byType?.['Condo/Co-op']?.latest || {};

  const metricCtx = useMemo(
    () => ({ latestRate, propertyType, assumptions }),
    [latestRate, propertyType, assumptions]
  );

  const { valuesBySlug, tableRows } = useMemo(() => {
    const vals = {};
    const rows = [];
    for (const n of neighborhoods || []) {
      const latest = n.latestByType?.[propertyType] || null;
      const v = latest ? mapMetric.accessor(latest, metricCtx) : null;
      vals[n.slug] = v;

      if (latest || n.zhviLatest) {
        const effMonthly = latest?.medianSalePrice
          ? calcMonthlyPITI(latest.medianSalePrice, latestRate, propertyType, assumptions)?.total
          : null;
        const rateAdj = latest?.medianSalePrice
          ? calcRateNormalizedPrice(latest.medianSalePrice, latestRate, assumptions)
          : null;
        rows.push({
          slug: n.slug,
          name: n.name,
          district: n.district,
          medianSalePrice: latest?.medianSalePrice ?? null,
          medianListPrice: latest?.medianListPrice ?? null,
          salePriceYoy: latest?.salePriceYoy ?? null,
          saleToList: latest?.saleToList ?? null,
          pctAboveList: latest?.pctAboveList ?? null,
          homesSold: latest?.homesSold ?? null,
          activeListings: latest?.activeListings ?? null,
          turnoverRate: latest?.turnoverRate ?? null,
          medianDom: latest?.medianDom ?? null,
          monthsOfSupply: latest?.monthsOfSupply ?? null,
          effectiveMonthly: effMonthly,
          rateNormalizedPrice: rateAdj,
          zhvi: n.zhviLatest?.all ?? null,
        });
      }
    }
    return { valuesBySlug: vals, tableRows: rows };
  }, [neighborhoods, propertyType, mapMetric, metricCtx, latestRate, assumptions]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q
      ? tableRows.filter((r) => r.name.toLowerCase().includes(q) || (r.district || '').toLowerCase().includes(q))
      : tableRows;

    return [...list].sort((a, b) => {
      const av = a[sortBy.key];
      const bv = b[sortBy.key];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === 'string') return sortBy.dir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av);
      return sortBy.dir === 'asc' ? av - bv : bv - av;
    });
  }, [tableRows, search, sortBy]);

  const toggleSort = (key) => {
    setSortBy((prev) =>
      prev.key === key ? { key, dir: prev.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: 'desc' }
    );
  };

  const liveDate = liveDb?.dbStats?.lastRunDate || '2026-11-29';
  const isTargetScoped = isSf && (liveDb?.dbStats?.targetNeighborhoods?.length || 0) > 0;
  const cityLiveAgg = useMemo(
    () => (isTargetScoped ? null : aggregateLiveListings(modeledLiveListings, { propertyType, slug: 'SF_CITY', liveDate })),
    [modeledLiveListings, propertyType, liveDate, isTargetScoped]
  );

  const { cityTrendSeries, cityCrossoverDate } = useMemo(() => {
    const raw = cityTypeBlock?.series || [];
    const sliced = horizonMonths >= 900 ? raw : raw.slice(-horizonMonths);
    const cDate = sliced.length ? sliced[sliced.length - 1].date : summary?.meta?.latestRedfinPeriod;
    const histClose = sliced.map((d) => ({ date: d.date, value: d.medianSalePrice }));
    const histList = sliced.map((d) => ({ date: d.date, value: d.medianListPrice }));
    return {
      cityCrossoverDate: cDate,
      cityTrendSeries: [
        {
          id: 'city-sale',
          label: 'Closing (Live = Modeled)',
          color: '#c84b31',
          data: cityLiveAgg ? appendLivePoint(histClose, cityLiveAgg.date, cityLiveAgg.medianSalePrice) : histClose,
        },
        {
          id: 'city-list',
          label: 'Listing (Live = Active Ask)',
          color: '#1b6b73',
          dashed: true,
          data: cityLiveAgg ? appendLivePoint(histList, cityLiveAgg.date, cityLiveAgg.medianListPrice) : histList,
        },
      ],
    };
  }, [cityTypeBlock, horizonMonths, cityLiveAgg, summary]);

  // Selected neighborhood quick card
  const selectedRow = useMemo(
    () => tableRows.find((r) => r.slug === selectedSlug) || tableRows[0] || null,
    [tableRows, selectedSlug]
  );

  const cityMonthly = cityLatest.medianSalePrice
    ? calcMonthlyPITI(cityLatest.medianSalePrice, latestRate, propertyType, assumptions)
    : null;
  const cityRateAdj = cityLatest.medianSalePrice
    ? calcRateNormalizedPrice(cityLatest.medianSalePrice, latestRate, assumptions)
    : null;

  return (
    <div className="stack-lg">
      {/* Citywide KPI Strip for active property type */}
      <section className="kpi-grid" style={{ marginBottom: 0 }} aria-label="Key Market Metrics">
        <div className="kpi-card">
          <div className="kpi-label">
            <span>Median Closing ({propertyType === 'All Residential' ? 'All' : propertyType.replace(' Residential', '')})</span>
            <span className={`badge ${(cityLatest.salePriceYoy || 0) >= 0 ? 'badge-hot' : 'badge-good'}`}>
              {fmtPct(cityLatest.salePriceYoy, true)} YoY
            </span>
          </div>
          <div className="kpi-value">{fmtCurrency(cityLatest.medianSalePrice)}</div>
          <div className="kpi-footer">
            <span>List: {fmtCurrency(cityLatest.medianListPrice)}</span>
            <span className="mono">{cityLatest.salePpsf ? `$${Math.round(cityLatest.salePpsf)}/sf` : ''}</span>
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Avg Sale-to-List</span>
            <span className={`badge ${(cityLatest.saleToList || 0) > 102 ? 'badge-hot' : 'badge-teal'}`}>
              {fmtPct(cityLatest.pctAboveList, false, 1)} &gt; Ask
            </span>
          </div>
          <div className="kpi-value">{fmtPct(cityLatest.saleToList, false, 1)}</div>
          <div className="kpi-footer">
            <span>SFR: {fmtPct(citySfrLatest.saleToList, false, 1)}</span>
            <span className="mono">Condo: {fmtPct(cityCondoLatest.saleToList, false, 1)}</span>
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>Monthly PITI + HOA</span>
            <span className="badge badge-amber">{latestRate.toFixed(2)}% 30Y</span>
          </div>
          <div className="kpi-value">{cityMonthly ? `${fmtCurrency(cityMonthly.total)}/mo` : '—'}</div>
          <div className="kpi-footer">
            <span>Equiv @ {assumptions.baselineRatePct}%:</span>
            <strong className="mono">{fmtCurrency(cityRateAdj, true)}</strong>
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">
            <span>3M Volume &amp; Turnover</span>
            <span className="badge badge-neutral">
              {cityLatest.monthsOfSupply != null ? `${cityLatest.monthsOfSupply.toFixed(1)} mo supply` : '—'}
            </span>
          </div>
          <div className="kpi-value">{fmtNumber(cityLatest.homesSold)} sold</div>
          <div className="kpi-footer">
            <span>Active: {fmtNumber(cityLatest.activeListings)} · {cityLatest.medianDom ?? '—'}d DOM</span>
            <span className="mono">{fmtPct(cityLatest.turnoverRate, false, 1)}</span>
          </div>
        </div>
      </section>

      {/* Interactive Map + Right Inspector Column */}
      <section className="grid-map-layout">
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">{regionNoun} Map</h2>
              <p className="card-subtitle">
                {fmtMonth(summary?.meta?.latestRedfinPeriod)} · {propertyType}
              </p>
            </div>
            <select
              id="map-metric-select"
              className="select"
              value={mapMetricId}
              onChange={(e) => setMapMetricId(e.target.value)}
              aria-label="Map Metric"
            >
              {METRIC_LIST.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.group}: {m.label}
                </option>
              ))}
            </select>
          </div>

          <SFMap
            market={market}
            geo={geo}
            valuesBySlug={valuesBySlug}
            metric={mapMetric}
            selectedSlug={selectedSlug}
            onSelect={onSelectNeighborhood}
          />
        </div>

        <div className="stack-lg">
          {/* Selected Region Spotlight */}
          {selectedRow && (
            <div className="card">
              <div className="card-header" style={{ marginBottom: 12 }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--accent-primary)', fontSize: 11.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                    <MapPin size={13} /> {selectedRow.district || market?.shortLabel || 'San Francisco'}
                  </div>
                  <h3 className="card-title" style={{ marginTop: 2 }}>{selectedRow.name}</h3>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => onOpenTrends(selectedRow.slug)}
                >
                  <TrendingUp size={13} /> History
                </button>
              </div>

              <div className="verdict-split-grid">
                <div className="verdict-stat">
                  <div className="verdict-stat-label">Median Closing</div>
                  <div className="verdict-stat-val">{fmtCurrency(selectedRow.medianSalePrice, true)}</div>
                  <div className="verdict-stat-sub">
                    {selectedRow.salePriceYoy != null ? (
                      <span className={selectedRow.salePriceYoy >= 0 ? 'delta-up' : 'delta-down'}>
                        {fmtPct(selectedRow.salePriceYoy, true)} YoY
                      </span>
                    ) : (
                      '—'
                    )}
                  </div>
                </div>
                <div className="verdict-stat">
                  <div className="verdict-stat-label">Sale / List</div>
                  <div className="verdict-stat-val">{fmtPct(selectedRow.saleToList, false, 1)}</div>
                  <div className="verdict-stat-sub">
                    {fmtPct(selectedRow.pctAboveList, false, 0)} &gt; ask · {selectedRow.medianDom ?? '—'}d DOM
                  </div>
                </div>
                <div className="verdict-stat">
                  <div className="verdict-stat-label">Monthly PITI</div>
                  <div className="verdict-stat-val">{fmtCurrency(selectedRow.effectiveMonthly)}</div>
                  <div className="verdict-stat-sub">
                    Rate-adj: {fmtCurrency(selectedRow.rateNormalizedPrice, true)}
                  </div>
                </div>
                <div className="verdict-stat">
                  <div className="verdict-stat-label">Turnover &amp; Vol</div>
                  <div className="verdict-stat-val">{fmtPct(selectedRow.turnoverRate, false, 1)}</div>
                  <div className="verdict-stat-sub">
                    {fmtNumber(selectedRow.homesSold)} sold / {fmtNumber(selectedRow.activeListings)} active
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Market Benchmark Listing vs Closing Mini Chart */}
          <div className="card">
            <div className="card-header" style={{ marginBottom: 10 }}>
              <div>
                <h3 className="card-title">{market?.benchmarkLabel || 'Citywide'} Closing vs. New Listing</h3>
                <p className="card-subtitle">{propertyType}</p>
              </div>
            </div>
            <TimeSeriesChart
              series={cityTrendSeries}
              spreadBetween={[0, 1]}
              crossoverDate={cityCrossoverDate}
              referenceLines={
                cityLatest.medianSalePrice
                  ? [{ value: cityLatest.medianSalePrice, label: `Last Close: ${fmtCurrency(cityLatest.medianSalePrice, true)}`, align: 'left', color: '#c84b31', dotted: true }]
                  : []
              }
              scatterPoints={sampleEvenly(
                modeledLiveListings.filter((l) => propertyType === 'All Residential' || l.propertyType === propertyType),
                75,
                selectedSlug
              ).map((l) => ({
                  id: l.id,
                  value: l.likelyClosingPrice,
                  color: l.matchedSlug === selectedSlug ? '#c84b31' : '#1b6b73',
                  selected: l.matchedSlug === selectedSlug,
                  dom: l.dom,
                  label: l.address,
                  sublabel: `${l.matchedNeighborhoodName}${l.beds ? ` · ${l.beds}bd/${l.baths || '?'}ba` : ''}`,
                  detail: `Ask ${fmtCurrency(l.listPrice, true)} → Close ${fmtCurrency(l.likelyClosingPrice, true)} · ${l.dom ?? 0}d DOM`,
                  listing: l,
                }))}
              onScatterClick={(pt) => pt.listing && onInspectListing?.(pt.listing)}
              height={240}
              yFormat={(v) => fmtCurrency(v, true)}
            />
          </div>
        </div>
      </section>

      {/* Full Region Directory Table */}
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">{regionPlural} ({filteredRows.length})</h2>
          </div>
          <div style={{ position: 'relative' }}>
            <Search
              size={14}
              style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--ink-muted)' }}
            />
            <input
              id="neighborhood-search"
              className="input"
              style={{ paddingLeft: 30, minWidth: 230 }}
              placeholder={market?.searchPlaceholder || 'Filter neighborhoods...'}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th onClick={() => toggleSort('name')}>{regionNoun}</th>
                <th className="num" onClick={() => toggleSort('medianSalePrice')}>Closing Price</th>
                <th className="num" onClick={() => toggleSort('salePriceYoy')}>YoY %</th>
                <th className="num" onClick={() => toggleSort('saleToList')}>Sale / List</th>
                <th className="num" onClick={() => toggleSort('effectiveMonthly')}>Est. Monthly PITI</th>
                <th className="num" onClick={() => toggleSort('rateNormalizedPrice')}>Rate-Adj. Price</th>
                <th className="num" onClick={() => toggleSort('homesSold')}>Sold (3M)</th>
                <th className="num" onClick={() => toggleSort('turnoverRate')}>Turnover</th>
                <th className="num" onClick={() => toggleSort('medianDom')}>DOM</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.slice(0, 60).map((row) => (
                <tr
                  key={row.slug}
                  className={row.slug === selectedSlug ? 'selected-row' : ''}
                  style={{ cursor: 'pointer' }}
                  onClick={() => onSelectNeighborhood(row.slug)}
                >
                  <td>
                    <div style={{ fontWeight: 600 }}>{row.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--ink-muted)' }}>{row.district}</div>
                  </td>
                  <td className="num" style={{ fontWeight: 600 }}>{fmtCurrency(row.medianSalePrice, true)}</td>
                  <td className="num">
                    {row.salePriceYoy != null ? (
                      <span className={row.salePriceYoy >= 0 ? 'delta-up' : 'delta-down'} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                        {row.salePriceYoy >= 0 ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}
                        {fmtPct(row.salePriceYoy, true)}
                      </span>
                    ) : '—'}
                  </td>
                  <td className="num">
                    {row.saleToList != null ? (
                      <span className={`badge ${row.saleToList >= 108 ? 'badge-hot' : row.saleToList >= 100 ? 'badge-amber' : 'badge-good'}`}>
                        {fmtPct(row.saleToList, false, 1)}
                      </span>
                    ) : '—'}
                  </td>
                  <td className="num">{fmtCurrency(row.effectiveMonthly)}</td>
                  <td className="num">{fmtCurrency(row.rateNormalizedPrice, true)}</td>
                  <td className="num">{fmtNumber(row.homesSold)}</td>
                  <td className="num">{fmtPct(row.turnoverRate, false, 1)}</td>
                  <td className="num">{row.medianDom != null ? `${Math.round(row.medianDom)}d` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
