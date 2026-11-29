import React, { useEffect, useMemo, useState } from 'react';
import TimeSeriesChart from '../components/TimeSeriesChart';
import ScatterChart from '../components/ScatterChart';
import { fmtCurrency, fmtPct, fmtNumber } from '../utils/mortgage';
import { loadNeighborhoodDetail } from '../services/dataClient';
import { aggregateLiveListings, appendLivePoint, sampleEvenly } from '../utils/liveAggregator';

export default function ListVsCloseView({
  market,
  summary,
  neighborhoods,
  liveDb,
  modeledLiveListings = [],
  onInspectListing,
  propertyType,
  horizonMonths,
  selectedSlug,
  onSelectNeighborhood,
}) {
  const marketId = market?.id || 'sf';
  const benchmarkFull = market?.benchmarkFull || 'San Francisco Citywide';
  const regionNoun = market?.regionNoun || 'Neighborhood';
  const regionPlural = market?.regionPlural || 'Neighborhoods';

  const [focusSlug, setFocusSlug] = useState(selectedSlug || 'SF_CITY');
  const [nhoodDetail, setNhoodDetail] = useState(null);
  const [dotMode, setDotMode] = useState('both'); // 'both' | 'close' | 'ask'

  useEffect(() => {
    if (selectedSlug) setFocusSlug(selectedSlug);
  }, [selectedSlug]);

  useEffect(() => {
    if (!focusSlug || focusSlug === 'SF_CITY') {
      setNhoodDetail(null);
      return;
    }
    let active = true;
    loadNeighborhoodDetail(focusSlug, marketId)
      .then((data) => active && setNhoodDetail(data))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [focusSlug, marketId]);

  const activeBlock = useMemo(() => {
    if (focusSlug === 'SF_CITY' || !nhoodDetail) {
      return {
        label: benchmarkFull,
        block: summary?.city?.byType?.[propertyType] || summary?.city?.byType?.['All Residential'],
      };
    }
    return {
      label: nhoodDetail.name,
      block: nhoodDetail.byType?.[propertyType] || nhoodDetail.byType?.['All Residential'],
    };
  }, [focusSlug, nhoodDetail, summary, propertyType, benchmarkFull]);

  const sliced = useMemo(() => {
    const arr = activeBlock.block?.series || [];
    return horizonMonths >= 900 ? arr : arr.slice(-horizonMonths);
  }, [activeBlock, horizonMonths]);

  const latest = activeBlock.block?.latest || {};
  const crossoverDate = sliced.length ? sliced[sliced.length - 1].date : summary?.meta?.latestRedfinPeriod;
  const liveDate = liveDb?.dbStats?.lastRunDate || '2026-11-29';

  const isTargetScoped = marketId === 'sf' && (liveDb?.dbStats?.targetNeighborhoods?.length || 0) > 0;
  const liveAgg = useMemo(() => {
    const agg = aggregateLiveListings(modeledLiveListings, {
      propertyType,
      slug: focusSlug,
      liveDate,
    });
    if (!agg) return null;
    if (focusSlug === 'SF_CITY' && isTargetScoped) {
      return { ...agg, medianListPrice: null, medianSalePrice: null, medianDom: null };
    }
    return agg;
  }, [modeledLiveListings, propertyType, focusSlug, liveDate, isTargetScoped]);

  const spreadDollars =
    latest.medianSalePrice && latest.medianListPrice
      ? latest.medianSalePrice - latest.medianListPrice
      : null;

  // Extend both Closing (modeled likely close) and Listing (actual live ask) across the Historical | Live crossover
  const priceSeries = useMemo(() => {
    const histClose = sliced.map((d) => ({ date: d.date, value: d.medianSalePrice }));
    const histList = sliced.map((d) => ({ date: d.date, value: d.medianListPrice }));
    return [
      {
        id: 'closing',
        label: 'Closing Price (Live = Modeled)',
        color: '#c84b31',
        data: liveAgg ? appendLivePoint(histClose, liveAgg.date, liveAgg.medianSalePrice) : histClose,
      },
      {
        id: 'listing',
        label: 'Listing Price (Live = Active Ask)',
        color: '#1b6b73',
        dashed: true,
        data: liveAgg ? appendLivePoint(histList, liveAgg.date, liveAgg.medianListPrice) : histList,
      },
    ];
  }, [sliced, liveAgg]);

  const priceRefLines = useMemo(() => {
    if (!latest.medianSalePrice) return [];
    return [
      {
        value: latest.medianSalePrice,
        label: `Last Hist. Close: ${fmtCurrency(latest.medianSalePrice, true)}`,
        align: 'left',
        color: '#c84b31',
        dotted: true,
      },
    ];
  }, [latest.medianSalePrice]);

  const livePriceScatter = useMemo(() => {
    const matched = sampleEvenly(liveAgg?.listings || [], 70);
    const out = [];
    for (const l of matched) {
      if (dotMode === 'ask' || dotMode === 'both') {
        out.push({
          id: `${l.id}-ask`,
          value: l.listPrice,
          color: '#1b6b73',
          hollow: true,
          dom: l.dom,
          label: `${l.address} (Live Ask)`,
          sublabel: `${l.matchedNeighborhoodName}${l.beds ? ` · ${l.beds}bd/${l.baths || '?'}ba` : ''}${l.sqft ? ` · ${fmtNumber(l.sqft)}sf` : ''}`,
          detail: `Ask ${fmtCurrency(l.listPrice, true)} → Likely Close ${fmtCurrency(l.likelyClosingPrice, true)} (${fmtPct(l.saleToListRatioPct, false, 1)})`,
          listing: l,
        });
      }
      if (dotMode === 'close' || dotMode === 'both') {
        out.push({
          id: `${l.id}-close`,
          value: l.likelyClosingPrice,
          color: '#c84b31',
          hollow: false,
          dom: l.dom,
          label: `${l.address} (Likely Close)`,
          sublabel: `${l.matchedNeighborhoodName}${l.beds ? ` · ${l.beds}bd/${l.baths || '?'}ba` : ''}${l.sqft ? ` · ${fmtNumber(l.sqft)}sf` : ''}`,
          detail: `Ask ${fmtCurrency(l.listPrice, true)} → Likely Close ${fmtCurrency(l.likelyClosingPrice, true)} (${fmtPct(l.saleToListRatioPct, false, 1)})`,
          listing: l,
        });
      }
    }
    return out;
  }, [liveAgg, dotMode]);

  const ratioSeries = useMemo(
    () => [
      {
        id: 'stl',
        label: 'Avg Sale-to-List Ratio (%)',
        color: '#c84b31',
        data: sliced.map((d) => ({ date: d.date, value: d.saleToList })),
      },
      {
        id: 'above',
        label: 'Share Sold Above Original List (%)',
        color: '#32547d',
        axis: 'right',
        data: sliced.map((d) => ({ date: d.date, value: d.pctAboveList })),
      },
    ],
    [sliced]
  );

  const scatterPoints = useMemo(() => {
    return (neighborhoods || [])
      .map((n) => {
        const lt = n.latestByType?.[propertyType];
        if (!lt || lt.saleToList == null || lt.medianDom == null) return null;
        return {
          id: n.slug,
          label: n.name,
          x: lt.medianDom,
          y: lt.saleToList,
          size: lt.homesSold || 5,
          meta: `${fmtNumber(lt.homesSold)} sold · ${fmtPct(lt.pctAboveList, false, 0)} above ask · Median ${fmtCurrency(lt.medianSalePrice, true)}`,
        };
      })
      .filter(Boolean);
  }, [neighborhoods, propertyType]);

  const rankedByStl = useMemo(() => {
    return (neighborhoods || [])
      .map((n) => {
        const lt = n.latestByType?.[propertyType];
        if (!lt || lt.saleToList == null) return null;
        return { slug: n.slug, name: n.name, ...lt };
      })
      .filter(Boolean)
      .sort((a, b) => b.saleToList - a.saleToList);
  }, [neighborhoods, propertyType]);

  return (
    <div className="stack-lg">
      {/* Selector + Summary KPIs */}
      <section className="card">
        <div className="card-header" style={{ marginBottom: 14 }}>
          <div>
            <h2 className="card-title">Listing vs. Closing Price</h2>
            <p className="card-subtitle">
              {activeBlock.label} · {propertyType}
              {liveAgg ? ` · ${liveAgg.count} live listings` : ''}
            </p>
          </div>
          <select
            id="lvc-neighborhood-select"
            className="select"
            value={focusSlug}
            onChange={(e) => {
              setFocusSlug(e.target.value);
              if (e.target.value !== 'SF_CITY') onSelectNeighborhood?.(e.target.value);
            }}
          >
            <option value="SF_CITY">{benchmarkFull}</option>
            {(neighborhoods || []).map((n) => (
              <option key={n.slug} value={n.slug}>
                {n.name}
              </option>
            ))}
          </select>
        </div>

        <div className="kpi-grid" style={{ marginBottom: 0 }}>
          <div className="kpi-card">
            <div className="kpi-label">Live Median Ask</div>
            <div className="kpi-value">{fmtCurrency(liveAgg?.medianListPrice || latest.medianListPrice)}</div>
            <div className="kpi-footer">
              <span>Hist. List: {fmtCurrency(latest.medianListPrice, true)}</span>
              {liveAgg && <span className="mono">{liveAgg.count} live</span>}
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Last Hist. Closing</div>
            <div className="kpi-value">{fmtCurrency(latest.medianSalePrice)}</div>
            <div className="kpi-footer">
              <span>Live Modeled Close:</span>
              <strong className="mono">{fmtCurrency(liveAgg?.medianSalePrice, true)}</strong>
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Avg Sale-to-List Ratio</div>
            <div className="kpi-value">{fmtPct(latest.saleToList, false, 1)}</div>
            <div className="kpi-footer">
              <span>Hist. Spread:</span>
              <strong className={spreadDollars >= 0 ? 'delta-up mono' : 'delta-down mono'}>
                {spreadDollars != null ? `${spreadDollars >= 0 ? '+' : ''}${fmtCurrency(spreadDollars, true)}` : '—'}
              </strong>
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Sold Above Original Ask</div>
            <div className="kpi-value">{fmtPct(latest.pctAboveList, false, 1)}</div>
            <div className="kpi-footer">
              <span>Hist DOM {latest.medianDom ?? '—'}d</span>
              {liveAgg?.medianDom != null && <strong className="mono">Live {Math.round(liveAgg.medianDom)}d</strong>}
            </div>
          </div>
        </div>
      </section>

      {/* Dual Historical + Live Charts */}
      <section className="grid-2">
        <div className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title">Closing vs. Listing — {activeBlock.label}</h3>
            </div>
            <div className="segmented" role="group" aria-label="Live dots filter">
              <button type="button" className={dotMode === 'both' ? 'active' : ''} onClick={() => setDotMode('both')}>Both</button>
              <button type="button" className={dotMode === 'ask' ? 'active' : ''} onClick={() => setDotMode('ask')}>Live Ask</button>
              <button type="button" className={dotMode === 'close' ? 'active' : ''} onClick={() => setDotMode('close')}>Likely Close</button>
            </div>
          </div>
          <TimeSeriesChart
            series={priceSeries}
            spreadBetween={[0, 1]}
            crossoverDate={crossoverDate}
            referenceLines={priceRefLines}
            scatterPoints={livePriceScatter}
            onScatterClick={(pt) => pt.listing && onInspectListing?.(pt.listing)}
            height={295}
            yFormat={(v) => fmtCurrency(v, true)}
          />
        </div>

        <div className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title">Sale-to-List % &amp; Share Above Ask</h3>
            </div>
          </div>
          <TimeSeriesChart
            series={ratioSeries}
            height={290}
            yFormat={(v) => `${v.toFixed(0)}%`}
            yRightFormat={(v) => `${v.toFixed(0)}%`}
            yRightLabel="% Over Ask"
            referenceLines={[{ value: 100, label: '100% Parity', color: '#4e5968' }]}
          />
        </div>
      </section>

      {/* Region Bidding Heat Scatter */}
      <section className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">Sale-to-List % vs. Median Days on Market</h3>
            <p className="card-subtitle">Bubble size = 3M sales volume · {propertyType}</p>
          </div>
        </div>
        <ScatterChart
          points={scatterPoints}
          height={340}
          onSelect={(slug) => {
            setFocusSlug(slug);
            onSelectNeighborhood?.(slug);
          }}
        />
      </section>

      {/* Hottest vs Softest Tables */}
      <section className="grid-2">
        <div className="card">
          <div className="card-header" style={{ marginBottom: 10 }}>
            <div>
              <h3 className="card-title">Fiercest Over-Asking {regionPlural}</h3>
              <p className="card-subtitle">Highest average Sale-to-List Ratio ({propertyType}).</p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{regionNoun}</th>
                  <th className="num">Sale / List</th>
                  <th className="num">% Over Ask</th>
                  <th className="num">DOM</th>
                </tr>
              </thead>
              <tbody>
                {rankedByStl.slice(0, 10).map((r) => (
                  <tr key={r.slug} style={{ cursor: 'pointer' }} onClick={() => setFocusSlug(r.slug)}>
                    <td style={{ fontWeight: 600 }}>{r.name}</td>
                    <td className="num"><span className="badge badge-hot">{fmtPct(r.saleToList, false, 1)}</span></td>
                    <td className="num">{fmtPct(r.pctAboveList, false, 0)}</td>
                    <td className="num">{r.medianDom != null ? `${Math.round(r.medianDom)}d` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card">
          <div className="card-header" style={{ marginBottom: 10 }}>
            <div>
              <h3 className="card-title">Most Negotiable {regionPlural}</h3>
              <p className="card-subtitle">Lowest average Sale-to-List Ratio ({propertyType}).</p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{regionNoun}</th>
                  <th className="num">Sale / List</th>
                  <th className="num">% Over Ask</th>
                  <th className="num">DOM</th>
                </tr>
              </thead>
              <tbody>
                {[...rankedByStl].reverse().slice(0, 10).map((r) => (
                  <tr key={r.slug} style={{ cursor: 'pointer' }} onClick={() => setFocusSlug(r.slug)}>
                    <td style={{ fontWeight: 600 }}>{r.name}</td>
                    <td className="num"><span className={`badge ${r.saleToList <= 100 ? 'badge-good' : 'badge-teal'}`}>{fmtPct(r.saleToList, false, 1)}</span></td>
                    <td className="num">{fmtPct(r.pctAboveList, false, 0)}</td>
                    <td className="num">{r.medianDom != null ? `${Math.round(r.medianDom)}d` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}
