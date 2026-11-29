import React, { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import TimeSeriesChart from '../components/TimeSeriesChart';
import { METRICS, SERIES_COLORS } from '../registry/metrics';
import { fmtCurrency, fmtPct, fmtNumber } from '../utils/mortgage';
import { loadNeighborhoodBatch } from '../services/dataClient';
import { aggregateLiveListings, appendLivePoint } from '../utils/liveAggregator';

const TREND_METRICS = [
  'medianSalePrice',
  'salePpsf',
  'homesSold',
  'activeListings',
  'turnoverRate',
  'monthsOfSupply',
  'medianDom',
];

export default function TrendsView({
  market,
  summary,
  neighborhoods,
  liveDb,
  modeledLiveListings = [],
  onInspectListing,
  propertyType,
  horizonMonths,
  assumptions,
  initialSlug,
}) {
  const marketId = market?.id || 'sf';
  const regionNoun = market?.regionNoun || 'Neighborhood';
  const benchmarkLabel = market?.benchmarkLabel || 'SF Citywide';
  const defaultSlugs = market?.defaultTrendSlugs || ['noe-valley', 'glen-park', 'bernal-heights', 'st-marys-park'];

  const [selectedSlugs, setSelectedSlugs] = useState(() =>
    initialSlug
      ? [initialSlug, ...defaultSlugs]
          .filter((v, i, a) => a.indexOf(v) === i)
          .slice(0, 4)
      : defaultSlugs
  );
  const [includeCity, setIncludeCity] = useState(true);
  const [metricId, setMetricId] = useState('medianSalePrice');
  const [indexed, setIndexed] = useState(false);
  const [liveDotMode, setLiveDotMode] = useState('close'); // 'close' | 'ask' | 'off'
  const [addSlug, setAddSlug] = useState('');
  const [detailsMap, setDetailsMap] = useState({});
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (initialSlug && !selectedSlugs.includes(initialSlug)) {
      setSelectedSlugs((prev) => [initialSlug, ...prev].slice(0, 5));
    }
  }, [initialSlug]);

  useEffect(() => {
    if (!neighborhoods?.length) return;
    const validSet = new Set(neighborhoods.map((n) => n.slug));
    const filtered = selectedSlugs.filter((s) => validSet.has(s));
    if (!filtered.length) {
      setSelectedSlugs(neighborhoods.slice(0, 4).map((n) => n.slug));
    } else if (filtered.length !== selectedSlugs.length) {
      setSelectedSlugs(filtered);
    }
  }, [neighborhoods]);

  useEffect(() => {
    const missing = selectedSlugs.filter((s) => !detailsMap[s]);
    if (!missing.length) return;
    let active = true;
    setLoading(true);
    loadNeighborhoodBatch(missing, marketId)
      .then((items) => {
        if (!active) return;
        setDetailsMap((prev) => {
          const next = { ...prev };
          for (const n of items) next[n.slug] = n;
          return next;
        });
      })
      .catch(() => {})
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [selectedSlugs, detailsMap, marketId]);

  const latestRate = liveDb?.dbStats?.rate30 || summary?.mortgageRates?.latest30 || 7.21;
  const liveDate = liveDb?.dbStats?.lastRunDate || '2026-11-29';
  const metric = METRICS[metricId] || METRICS.medianSalePrice;
  const ctx = useMemo(() => ({ latestRate, propertyType, assumptions }), [latestRate, propertyType, assumptions]);

  const sliceHorizon = (arr) => (horizonMonths >= 900 ? arr : arr.slice(-horizonMonths));

  const toChartSeries = (rawSeries, mObj, normalize100 = false, liveValue = null) => {
    const sliced = sliceHorizon(rawSeries || []);
    let pts = sliced.map((d) => ({ date: d.date, value: mObj.accessor(d, ctx) })).filter((p) => p.value != null);
    if (liveValue != null && pts.length) {
      pts = appendLivePoint(pts, liveDate, liveValue);
    }
    if (!normalize100 || !pts.length) return pts;
    const base = pts[0].value;
    if (!base) return pts;
    return pts.map((p) => ({ ...p, value: (p.value / base) * 100 }));
  };

  // Precompute live DB aggregate per selected area (+ regional benchmark when DB covers the full market)
  const isTargetScoped = marketId === 'sf' && (liveDb?.dbStats?.targetNeighborhoods?.length || 0) > 0;
  const liveAggBySlug = useMemo(() => {
    const out = {};
    if (!modeledLiveListings.length) return out;
    if (!isTargetScoped) {
      out.SF_CITY = aggregateLiveListings(modeledLiveListings, { propertyType, slug: 'SF_CITY', liveDate });
    }
    for (const slug of selectedSlugs) {
      out[slug] = aggregateLiveListings(modeledLiveListings, { propertyType, slug, liveDate });
    }
    return out;
  }, [modeledLiveListings, propertyType, selectedSlugs, liveDate, isTargetScoped]);

  const pickLiveMetricValue = (agg, isCity = false) => {
    if (!agg) return null;
    if (metricId === 'medianSalePrice') return liveDotMode === 'ask' ? agg.medianListPrice : agg.medianSalePrice;
    if (metricId === 'salePpsf') return liveDotMode === 'ask' ? agg.listPpsf : agg.salePpsf;
    if (metricId === 'medianDom') return agg.medianDom;
    if (metricId === 'activeListings' && !isCity) return agg.activeListings;
    return null;
  };

  // Build clickable live listing scatter points matching the selected neighborhoods & property type
  const matchingLive = useMemo(() => {
    if (liveDotMode === 'off' || !modeledLiveListings.length) return [];
    const slugColor = new Map(selectedSlugs.map((s, i) => [s, SERIES_COLORS[i % SERIES_COLORS.length]]));
    return modeledLiveListings
      .filter((l) => {
        if (propertyType !== 'All Residential' && l.propertyType !== propertyType) return false;
        return l.matchedSlug && slugColor.has(l.matchedSlug);
      })
      .map((l) => ({
        listing: l,
        color: slugColor.get(l.matchedSlug),
      }));
  }, [liveDotMode, modeledLiveListings, selectedSlugs, propertyType]);

  const makeScatterPoints = (valuePicker) => {
    if (indexed || liveDotMode === 'off') return [];
    return matchingLive
      .map(({ listing: l, color }) => {
        const val = valuePicker(l);
        if (val == null || Number.isNaN(val)) return null;
        return {
          id: l.id,
          value: val,
          color,
          hollow: liveDotMode === 'ask',
          dom: l.dom,
          label: l.address,
          sublabel: `${l.matchedNeighborhoodName}${l.beds ? ` · ${l.beds}bd/${l.baths || '?'}ba` : ''}${l.sqft ? ` · ${fmtNumber(l.sqft)}sf` : ''}`,
          detail: `Ask ${fmtCurrency(l.listPrice, true)} → Close ${fmtCurrency(l.likelyClosingPrice, true)} · ${l.dom ?? 0}d DOM · ${l.signal}`,
          listing: l,
        };
      })
      .filter(Boolean);
  };

  const primaryScatter = useMemo(() => {
    if (metricId === 'medianSalePrice') {
      return makeScatterPoints((l) => (liveDotMode === 'ask' ? l.listPrice : l.likelyClosingPrice));
    }
    if (metricId === 'salePpsf') {
      return makeScatterPoints((l) => (liveDotMode === 'ask' ? l.listingPpsf : l.likelyClosePpsf));
    }
    if (metricId === 'medianDom') {
      return makeScatterPoints((l) => l.dom);
    }
    return [];
  }, [metricId, matchingLive, indexed, liveDotMode]);

  const zhviScatter = useMemo(
    () => makeScatterPoints((l) => (liveDotMode === 'ask' ? l.listPrice : l.likelyClosingPrice)),
    [matchingLive, indexed, liveDotMode]
  );

  // Primary chart series + Historical -> Live crossover date
  const { primarySeries, primaryCrossoverDate } = useMemo(() => {
    const out = [];
    let maxHistDate = '';
    const recordHistDate = (raw) => {
      const sl = sliceHorizon(raw || []);
      if (sl.length && sl[sl.length - 1].date > maxHistDate) {
        maxHistDate = sl[sl.length - 1].date;
      }
    };

    if (includeCity) {
      const cityRaw = summary?.city?.byType?.[propertyType]?.series || summary?.city?.byType?.['All Residential']?.series || [];
      recordHistDate(cityRaw);
      out.push({
        id: 'sf-city',
        label: benchmarkLabel,
        color: '#141a21',
        dashed: true,
        data: toChartSeries(cityRaw, metric, indexed, pickLiveMetricValue(liveAggBySlug.SF_CITY, true)),
      });
    }
    selectedSlugs.forEach((slug, i) => {
      const nh = detailsMap[slug];
      if (!nh) return;
      const raw = nh.byType?.[propertyType]?.series || [];
      recordHistDate(raw);
      out.push({
        id: slug,
        label: nh.name,
        color: SERIES_COLORS[i % SERIES_COLORS.length],
        data: toChartSeries(raw, metric, indexed, pickLiveMetricValue(liveAggBySlug[slug], false)),
      });
    });
    return {
      primarySeries: out,
      primaryCrossoverDate: maxHistDate || summary?.meta?.latestRedfinPeriod || null,
    };
  }, [includeCity, summary, propertyType, selectedSlugs, detailsMap, metric, metricId, indexed, horizonMonths, ctx, liveAggBySlug, liveDotMode, liveDate, benchmarkLabel]);

  // Secondary panel: Zillow ZHVI long-horizon bridged into live DB
  const zhviKey = propertyType === 'Single Family Residential' ? 'sfr' : propertyType === 'Condo/Co-op' ? 'condo' : 'all';
  const { zhviSeries, zhviCrossoverDate } = useMemo(() => {
    const out = [];
    let maxZhviDate = '';
    selectedSlugs.forEach((slug, i) => {
      const nh = detailsMap[slug];
      const arr = nh?.zhviSeries?.[zhviKey] || nh?.zhviSeries?.all || [];
      if (!arr.length) return;
      const sliced = sliceHorizon(arr);
      if (sliced.length && sliced[sliced.length - 1].date > maxZhviDate) {
        maxZhviDate = sliced[sliced.length - 1].date;
      }
      const agg = liveAggBySlug[slug];
      const liveVal = agg ? (liveDotMode === 'ask' ? agg.medianListPrice : agg.medianSalePrice) : null;
      const withLive = liveVal != null ? appendLivePoint(sliced, liveDate, liveVal) : sliced;
      const pts = indexed && withLive.length && withLive[0].value
        ? withLive.map((d) => ({ ...d, value: (d.value / withLive[0].value) * 100 }))
        : withLive;
      out.push({
        id: `zhvi-${slug}`,
        label: `${nh.name} (ZHVI)`,
        color: SERIES_COLORS[i % SERIES_COLORS.length],
        data: pts,
      });
    });
    return { zhviSeries: out, zhviCrossoverDate: maxZhviDate || null };
  }, [selectedSlugs, detailsMap, zhviKey, horizonMonths, indexed, liveAggBySlug, liveDotMode, liveDate]);

  const volumeSeries = useMemo(() => {
    return selectedSlugs.map((slug, i) => {
      const nh = detailsMap[slug];
      const raw = nh?.byType?.[propertyType]?.series || [];
      return {
        id: `vol-${slug}`,
        label: nh?.name || slug,
        color: SERIES_COLORS[i % SERIES_COLORS.length],
        data: toChartSeries(raw, METRICS.homesSold, false),
      };
    });
  }, [selectedSlugs, detailsMap, propertyType, horizonMonths]);

  const turnoverSeries = useMemo(() => {
    return selectedSlugs.map((slug, i) => {
      const nh = detailsMap[slug];
      const raw = nh?.byType?.[propertyType]?.series || [];
      return {
        id: `turn-${slug}`,
        label: nh?.name || slug,
        color: SERIES_COLORS[i % SERIES_COLORS.length],
        data: toChartSeries(raw, METRICS.turnoverRate, false),
      };
    });
  }, [selectedSlugs, detailsMap, propertyType, horizonMonths]);

  const handleAdd = (slug) => {
    if (!slug || selectedSlugs.includes(slug) || selectedSlugs.length >= 6) return;
    setSelectedSlugs((prev) => [...prev, slug]);
    setAddSlug('');
  };

  const handleRemove = (slug) => {
    if (selectedSlugs.length <= 1) return;
    setSelectedSlugs((prev) => prev.filter((s) => s !== slug));
  };

  return (
    <div className="stack-lg">
      {/* Region Comparison Picker */}
      <section className="card">
        <div className="card-header" style={{ marginBottom: 12 }}>
          <div>
            <h2 className="card-title">{regionNoun} Comparison</h2>
          </div>
          <div className="filter-group">
            <select
              id="add-neighborhood-select"
              className="select"
              value={addSlug}
              onChange={(e) => handleAdd(e.target.value)}
            >
              <option value="">+ Add {regionNoun.toLowerCase()}...</option>
              {(neighborhoods || [])
                .filter((n) => !selectedSlugs.includes(n.slug))
                .map((n) => (
                  <option key={n.slug} value={n.slug}>
                    {n.name}
                  </option>
                ))}
            </select>
            <div className="segmented" role="group" aria-label="Live Listing Dots">
              <button type="button" className={liveDotMode === 'close' ? 'active' : ''} onClick={() => setLiveDotMode('close')}>
                Dots: Likely Close
              </button>
              <button type="button" className={liveDotMode === 'ask' ? 'active' : ''} onClick={() => setLiveDotMode('ask')}>
                Ask
              </button>
              <button type="button" className={liveDotMode === 'off' ? 'active' : ''} onClick={() => setLiveDotMode('off')}>
                Off
              </button>
            </div>
            <button
              type="button"
              className={`btn btn-sm ${includeCity ? 'btn-ink' : ''}`}
              onClick={() => setIncludeCity((v) => !v)}
            >
              {includeCity ? `✓ ${benchmarkLabel}` : `+ ${benchmarkLabel}`}
            </button>
            <button
              type="button"
              className={`btn btn-sm ${indexed ? 'btn-primary' : ''}`}
              onClick={() => setIndexed((v) => !v)}
            >
              {indexed ? 'Indexed (Start = 100)' : 'Index to 100'}
            </button>
          </div>
        </div>

        <div className="chip-list">
          {selectedSlugs.map((slug, i) => {
            const nh = neighborhoods?.find((n) => n.slug === slug);
            return (
              <span key={slug} className="nhood-chip" onClick={() => handleRemove(slug)} title="Click to remove">
                <span className="swatch" style={{ background: SERIES_COLORS[i % SERIES_COLORS.length] }} />
                {nh?.name || slug}
                {selectedSlugs.length > 1 && <X size={12} style={{ color: 'var(--ink-muted)' }} />}
              </span>
            );
          })}
          {loading && <span style={{ fontSize: 12, color: 'var(--ink-muted)', alignSelf: 'center' }}>Loading...</span>}
        </div>
      </section>

      {/* Main Metric Chart */}
      <section className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              {metric.label} {indexed ? '(Indexed = 100)' : ''}
            </h3>
            <p className="card-subtitle">
              {propertyType}{primaryScatter.length > 0 ? ` · ${primaryScatter.length} live listings plotted` : ''}
            </p>
          </div>
          <div className="segmented" role="group" aria-label="Primary Metric">
            {TREND_METRICS.map((id) => (
              <button
                key={id}
                type="button"
                className={metricId === id ? 'active' : ''}
                onClick={() => setMetricId(id)}
              >
                {METRICS[id].shortLabel}
              </button>
            ))}
          </div>
        </div>

        <TimeSeriesChart
          series={primarySeries}
          crossoverDate={primaryCrossoverDate}
          scatterPoints={primaryScatter}
          onScatterClick={(pt) => pt.listing && onInspectListing?.(pt.listing)}
          height={340}
          yFormat={(v) => (indexed ? `${v.toFixed(0)}` : metric.format(v))}
          referenceLines={indexed ? [{ value: 100, label: 'Start = 100', color: '#76808e' }] : []}
        />
      </section>

      {/* Volume & Turnover Dual Row */}
      <section className="grid-2">
        <div className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title">Sales Volume (3M)</h3>
            </div>
          </div>
          <TimeSeriesChart
            series={volumeSeries}
            height={250}
            yFormat={(v) => fmtNumber(v, 0)}
          />
        </div>

        <div className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title">Turnover Rate (Sold / Active %)</h3>
            </div>
          </div>
          <TimeSeriesChart
            series={turnoverSeries}
            height={250}
            yFormat={(v) => fmtPct(v, false, 0)}
          />
        </div>
      </section>

      {/* Zillow ZHVI Cross-Reference */}
      <section className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">Zillow Home Value Index (ZHVI · {zhviKey.toUpperCase()})</h3>
          </div>
        </div>
        <TimeSeriesChart
          series={zhviSeries}
          crossoverDate={zhviCrossoverDate}
          scatterPoints={zhviScatter}
          onScatterClick={(pt) => pt.listing && onInspectListing?.(pt.listing)}
          height={270}
          yFormat={(v) => (indexed ? `${v.toFixed(0)}` : fmtCurrency(v, true))}
          referenceLines={indexed ? [{ value: 100, label: 'Start = 100', color: '#76808e' }] : []}
          emptyMessage="Zillow ZHVI series unavailable for the selected property type in these neighborhoods."
        />
      </section>
    </div>
  );
}
