import React, { useEffect, useMemo, useState } from 'react';
import TimeSeriesChart from '../components/TimeSeriesChart';
import {
  calcMonthlyPITI,
  calcRateNormalizedPrice,
  fmtCurrency,
  fmtPct,
} from '../utils/mortgage';
import { loadNeighborhoodDetail } from '../services/dataClient';
import { aggregateLiveListings, appendLivePoint, sampleEvenly } from '../utils/liveAggregator';

const SENSITIVITY_RATES = [4.0, 5.0, 5.5, 6.0, 6.5, 7.0, 7.21, 7.5, 8.0];

export default function EffectivePriceView({
  market,
  summary,
  neighborhoods,
  liveDb,
  modeledLiveListings = [],
  onInspectListing,
  propertyType,
  horizonMonths,
  assumptions,
  onUpdateAssumptions,
  selectedSlug,
  onSelectNeighborhood,
}) {
  const marketId = market?.id || 'sf';
  const benchmarkFull = market?.benchmarkFull || 'San Francisco Citywide';

  const [focusSlug, setFocusSlug] = useState(selectedSlug || 'SF_CITY');
  const [nhoodDetail, setNhoodDetail] = useState(null);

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

  const latestRate = liveDb?.dbStats?.rate30 || summary?.mortgageRates?.latest30 || 7.21;
  const rateByMonth = summary?.mortgageRates?.monthly30 || {};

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

  const enrichedSeries = useMemo(() => {
    const raw = activeBlock.block?.series || [];
    const sliced = horizonMonths >= 900 ? raw : raw.slice(-horizonMonths);
    return sliced.map((d) => {
      const ym = d.date.slice(0, 7);
      const rate = d.mortgageRate || rateByMonth[ym] || latestRate;
      const piti = d.medianSalePrice
        ? calcMonthlyPITI(d.medianSalePrice, rate, propertyType, assumptions)
        : null;
      const rateNorm = d.medianSalePrice
        ? calcRateNormalizedPrice(d.medianSalePrice, rate, assumptions)
        : null;
      return {
        ...d,
        rate,
        pitiTotal: piti?.total ?? null,
        pitiPi: piti?.pi ?? null,
        pitiTaxInsHoa: piti ? piti.tax + piti.insurance + piti.hoa : null,
        rateNorm,
      };
    });
  }, [activeBlock, horizonMonths, rateByMonth, latestRate, propertyType, assumptions]);

  const latestPoint = enrichedSeries[enrichedSeries.length - 1] || {};
  const crossoverDate = latestPoint.date || summary?.meta?.latestRedfinPeriod;
  const liveDate = liveDb?.dbStats?.lastRunDate || '2026-11-29';

  const isTargetScoped = marketId === 'sf' && (liveDb?.dbStats?.targetNeighborhoods?.length || 0) > 0;
  const liveAgg = useMemo(() => {
    const agg = aggregateLiveListings(modeledLiveListings, {
      propertyType,
      slug: focusSlug,
      liveDate,
      mortgageRate: latestRate,
    });
    if (!agg) return null;
    if (focusSlug === 'SF_CITY' && isTargetScoped) {
      return { ...agg, medianSalePrice: null, rateNorm: null, pitiTotal: null, pitiPi: null };
    }
    return agg;
  }, [modeledLiveListings, propertyType, focusSlug, liveDate, latestRate, isTargetScoped]);

  const latestPrice = latestPoint.medianSalePrice || 0;
  const latestPiti = latestPrice ? calcMonthlyPITI(latestPrice, latestRate, propertyType, assumptions) : null;
  const latestRateNorm = latestPrice ? calcRateNormalizedPrice(latestPrice, latestRate, assumptions) : null;

  const era2021 = enrichedSeries.find((d) => d.date.startsWith('2021-06')) || enrichedSeries.find((d) => d.date.startsWith('2021-'));
  const monthlyJumpVs2021 =
    latestPoint.pitiTotal && era2021?.pitiTotal
      ? ((latestPoint.pitiTotal / era2021.pitiTotal - 1) * 100)
      : null;

  const nominalVsEffectiveSeries = useMemo(() => {
    const hNorm = enrichedSeries.map((d) => ({ date: d.date, value: d.rateNorm }));
    const hNom = enrichedSeries.map((d) => ({ date: d.date, value: d.medianSalePrice }));
    const hRate = enrichedSeries.map((d) => ({ date: d.date, value: d.rate }));
    return [
      {
        id: 'rate-norm',
        label: `Rate-Normalized (@${assumptions.baselineRatePct}%)`,
        color: '#c84b31',
        data: liveAgg ? appendLivePoint(hNorm, liveAgg.date, liveAgg.rateNorm) : hNorm,
      },
      {
        id: 'nominal',
        label: 'Nominal Closing (Live = Modeled)',
        color: '#1b6b73',
        dashed: true,
        data: liveAgg ? appendLivePoint(hNom, liveAgg.date, liveAgg.medianSalePrice) : hNom,
      },
      {
        id: 'fred-rate',
        label: 'FRED 30Y Fixed (%)',
        color: '#b27016',
        axis: 'right',
        strokeWidth: 1.6,
        data: liveAgg ? appendLivePoint(hRate, liveAgg.date, latestRate) : hRate,
      },
    ];
  }, [enrichedSeries, assumptions.baselineRatePct, liveAgg, latestRate]);

  const monthlySeries = useMemo(() => {
    const hTot = enrichedSeries.map((d) => ({ date: d.date, value: d.pitiTotal }));
    const hPi = enrichedSeries.map((d) => ({ date: d.date, value: d.pitiPi }));
    const hRate = enrichedSeries.map((d) => ({ date: d.date, value: d.rate }));
    return [
      {
        id: 'piti-total',
        label: 'All-In Monthly (PITI + HOA)',
        color: '#c84b31',
        data: liveAgg ? appendLivePoint(hTot, liveAgg.date, liveAgg.pitiTotal) : hTot,
      },
      {
        id: 'piti-pi',
        label: 'P&I Only',
        color: '#32547d',
        dashed: true,
        data: liveAgg ? appendLivePoint(hPi, liveAgg.date, liveAgg.pitiPi) : hPi,
      },
      {
        id: 'rate-r',
        label: 'FRED 30Y Rate (%)',
        color: '#b27016',
        axis: 'right',
        strokeWidth: 1.5,
        data: liveAgg ? appendLivePoint(hRate, liveAgg.date, latestRate) : hRate,
      },
    ];
  }, [enrichedSeries, liveAgg, latestRate]);

  // Rate sensitivity matrix for current median home
  const sensitivityRows = useMemo(() => {
    const rates = Array.from(new Set([...SENSITIVITY_RATES, Number(latestRate.toFixed(2))])).sort((a, b) => a - b);
    const currentPiti = latestPrice ? calcMonthlyPITI(latestPrice, latestRate, propertyType, assumptions)?.total : 0;
    return rates.map((r) => {
      const piti = calcMonthlyPITI(latestPrice, r, propertyType, assumptions);
      const normPrice = calcRateNormalizedPrice(latestPrice, r, assumptions);
      const incomeNeeded = piti ? Math.round((piti.total * 12) / 0.28) : 0;
      const isCurrent = Math.abs(r - latestRate) < 0.03;
      return {
        rate: r,
        isCurrent,
        pi: piti?.pi ?? 0,
        total: piti?.total ?? 0,
        deltaMonthly: piti ? piti.total - currentPiti : 0,
        normPrice,
        incomeNeeded,
      };
    });
  }, [latestPrice, latestRate, propertyType, assumptions]);

  return (
    <div className="stack-lg">
      {/* Header + Interactive Sliders */}
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Mortgage-Adjusted Effective Price</h2>
            <p className="card-subtitle">{activeBlock.label} · {propertyType}</p>
          </div>
          <select
            id="eff-neighborhood-select"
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

        {/* Inline quick-tune sliders */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
            gap: 16,
            padding: '14px 16px',
            background: 'var(--bg-well)',
            borderRadius: 'var(--radius-md)',
            marginBottom: 16,
          }}
        >
          <div className="field">
            <label>
              <span>Baseline Reference Rate</span>
              <span className="mono">{assumptions.baselineRatePct.toFixed(1)}%</span>
            </label>
            <input
              type="range"
              min="2.5"
              max="7.0"
              step="0.25"
              value={assumptions.baselineRatePct}
              onChange={(e) => onUpdateAssumptions({ baselineRatePct: Number(e.target.value) })}
            />
          </div>
          <div className="field">
            <label>
              <span>Down Payment</span>
              <span className="mono">{assumptions.downPaymentPct}%</span>
            </label>
            <input
              type="range"
              min="5"
              max="50"
              step="5"
              value={assumptions.downPaymentPct}
              onChange={(e) => onUpdateAssumptions({ downPaymentPct: Number(e.target.value) })}
            />
          </div>
          <div className="field">
            <label>
              <span>Condo / TH Monthly HOA</span>
              <span className="mono">{fmtCurrency(assumptions.condoHoaMonthly)}</span>
            </label>
            <input
              type="range"
              min="0"
              max="1800"
              step="50"
              value={assumptions.condoHoaMonthly}
              onChange={(e) => onUpdateAssumptions({ condoHoaMonthly: Number(e.target.value) })}
            />
          </div>
          <div className="field">
            <label>
              <span>Loan Term</span>
              <span className="mono">{assumptions.loanTermYears} Years</span>
            </label>
            <div className="segmented" style={{ width: 'fit-content' }}>
              <button
                type="button"
                className={assumptions.loanTermYears === 30 ? 'active' : ''}
                onClick={() => onUpdateAssumptions({ loanTermYears: 30 })}
              >
                30-Yr Fixed
              </button>
              <button
                type="button"
                className={assumptions.loanTermYears === 15 ? 'active' : ''}
                onClick={() => onUpdateAssumptions({ loanTermYears: 15 })}
              >
                15-Yr Fixed
              </button>
            </div>
          </div>
        </div>

        {/* Summary KPI cards */}
        <div className="kpi-grid" style={{ marginBottom: 0 }}>
          <div className="kpi-card">
            <div className="kpi-label">Nominal Closing Price</div>
            <div className="kpi-value">{fmtCurrency(latestPrice)}</div>
            <div className="kpi-footer"><span>{activeBlock.label}</span></div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">
              <span>Rate-Normalized Price</span>
              <span className="badge badge-hot">@ {assumptions.baselineRatePct}%</span>
            </div>
            <div className="kpi-value">{fmtCurrency(latestRateNorm)}</div>
            <div className="kpi-footer">
              <span>Rate delta:</span>
              <strong className="delta-up mono">
                {latestPrice && latestRateNorm ? `+${fmtCurrency(latestRateNorm - latestPrice, true)}` : '—'}
              </strong>
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">
              <span>Monthly All-In (PITI+HOA)</span>
              {monthlyJumpVs2021 != null && (
                <span className="badge badge-hot">{fmtPct(monthlyJumpVs2021, true, 0)} vs 2021</span>
              )}
            </div>
            <div className="kpi-value">{latestPiti ? `${fmtCurrency(latestPiti.total)}/mo` : '—'}</div>
            <div className="kpi-footer">
              <span>P&amp;I {fmtCurrency(latestPiti?.pi)} · Tax {fmtCurrency(latestPiti?.tax)}</span>
            </div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">Income Needed (28% DTI)</div>
            <div className="kpi-value">
              {latestPiti ? `${fmtCurrency(Math.round((latestPiti.total * 12) / 0.28), true)}/yr` : '—'}
            </div>
            <div className="kpi-footer">
              <span>Down ({assumptions.downPaymentPct}%):</span>
              <strong className="mono">{fmtCurrency(latestPrice * (assumptions.downPaymentPct / 100), true)}</strong>
            </div>
          </div>
        </div>
      </section>

      {/* Main Dual Charts */}
      <section className="grid-2">
        <div className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title">Rate-Normalized ({assumptions.baselineRatePct}%) vs. Nominal Price</h3>
            </div>
          </div>
          <TimeSeriesChart
            series={nominalVsEffectiveSeries}
            spreadBetween={[0, 1]}
            crossoverDate={crossoverDate}
            referenceLines={
              latestPrice
                ? [{ value: latestPrice, label: `Last Hist. Close: ${fmtCurrency(latestPrice, true)}`, align: 'left', color: '#1b6b73', dotted: true }]
                : []
            }
            scatterPoints={sampleEvenly(
              (liveAgg?.listings || []).filter((l) => l.rateNormalizedClose != null),
              80
            ).map((l) => ({
                id: l.id,
                value: l.rateNormalizedClose,
                color: '#c84b31',
                dom: l.dom,
                label: l.address,
                sublabel: `${l.matchedNeighborhoodName}${l.beds ? ` · ${l.beds}bd/${l.baths || '?'}ba` : ''}`,
                detail: `Nominal Close ${fmtCurrency(l.likelyClosingPrice, true)} · Equiv @${assumptions.baselineRatePct}% ${fmtCurrency(l.rateNormalizedClose, true)}`,
                listing: l,
              }))}
            onScatterClick={(pt) => pt.listing && onInspectListing?.(pt.listing)}
            height={300}
            yFormat={(v) => fmtCurrency(v, true)}
            yRightFormat={(v) => `${v.toFixed(1)}%`}
            yRightLabel="30Y Rate"
          />
        </div>

        <div className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title">Monthly Payment (PITI + HOA)</h3>
              <p className="card-subtitle">
                {assumptions.downPaymentPct}% down · {assumptions.propertyTaxPct}% tax · {assumptions.insuranceAnnualPct}% ins
              </p>
            </div>
          </div>
          <TimeSeriesChart
            series={monthlySeries}
            crossoverDate={crossoverDate}
            referenceLines={
              latestPiti?.total
                ? [{ value: latestPiti.total, label: `Last Hist. PITI: ${fmtCurrency(latestPiti.total)}/m`, align: 'left', color: '#c84b31', dotted: true }]
                : []
            }
            scatterPoints={sampleEvenly(
              (liveAgg?.listings || []).filter((l) => l.monthlyAtClose?.total != null),
              80
            ).map((l) => ({
                id: l.id,
                value: l.monthlyAtClose.total,
                color: '#c84b31',
                dom: l.dom,
                label: l.address,
                sublabel: `${l.matchedNeighborhoodName}${l.beds ? ` · ${l.beds}bd/${l.baths || '?'}ba` : ''}`,
                detail: `Likely Close ${fmtCurrency(l.likelyClosingPrice, true)} · ${fmtCurrency(l.monthlyAtClose.total)}/mo`,
                listing: l,
              }))}
            onScatterClick={(pt) => pt.listing && onInspectListing?.(pt.listing)}
            height={300}
            yFormat={(v) => `${fmtCurrency(v, true)}/m`}
            yRightFormat={(v) => `${v.toFixed(1)}%`}
            yRightLabel="30Y Rate"
          />
        </div>
      </section>

      {/* Rate Sensitivity Matrix */}
      <section className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">
              Rate Sensitivity — {activeBlock.label} ({fmtCurrency(latestPrice, true)})
            </h3>
          </div>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>30Y Fixed Rate</th>
                <th className="num">Monthly P&amp;I</th>
                <th className="num">Total Monthly (PITI+HOA)</th>
                <th className="num">vs. Today ({latestRate.toFixed(2)}%)</th>
                <th className="num">Rate-Adj. Price ({assumptions.baselineRatePct}% base)</th>
                <th className="num">Gross Income (28% DTI)</th>
              </tr>
            </thead>
            <tbody>
              {sensitivityRows.map((row) => (
                <tr key={row.rate} className={row.isCurrent ? 'selected-row' : ''}>
                  <td style={{ fontWeight: row.isCurrent ? 700 : 500 }}>
                    <span className="mono">{row.rate.toFixed(2)}%</span>{' '}
                    {row.isCurrent && <span className="badge badge-hot" style={{ marginLeft: 6 }}>Current FRED</span>}
                  </td>
                  <td className="num">{fmtCurrency(row.pi)}</td>
                  <td className="num" style={{ fontWeight: 600 }}>{fmtCurrency(row.total)}/mo</td>
                  <td className="num">
                    {row.isCurrent ? (
                      'Baseline'
                    ) : (
                      <span className={row.deltaMonthly > 0 ? 'delta-up' : 'delta-down'}>
                        {row.deltaMonthly > 0 ? '+' : ''}
                        {fmtCurrency(row.deltaMonthly)}/mo
                      </span>
                    )}
                  </td>
                  <td className="num">{fmtCurrency(row.normPrice)}</td>
                  <td className="num">{fmtCurrency(row.incomeNeeded)}/yr</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
