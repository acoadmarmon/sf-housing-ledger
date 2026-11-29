import React, { useEffect } from 'react';
import { X, ExternalLink, ArrowRight, TrendingDown } from 'lucide-react';
import { fmtCurrency, fmtPct, fmtNumber } from '../utils/mortgage';
import { fmtZScore } from '../utils/closingModel';

export default function ListingModal({
  listing,
  assumptions,
  market,
  onClose,
  onOpenInLiveTab,
}) {
  useEffect(() => {
    if (!listing) return;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [listing, onClose]);

  if (!listing) return null;
  const regionNoun = market?.regionNoun || 'Neighborhood';
  const transferTaxLabel = market?.transferTaxLabel || 'SF Transfer Tax (seller-paid norm)';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Listing details for ${listing.address}`}
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100,
        background: 'rgba(20, 26, 33, 0.48)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        className="card"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 560,
          maxHeight: '90vh',
          overflowY: 'auto',
          boxShadow: 'var(--shadow-elevated)',
          padding: '22px 24px',
        }}
      >
        <div className="card-header" style={{ marginBottom: 14 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
              <span className="badge badge-teal">{listing.propertyType}</span>
              <span
                className={`badge ${
                  listing.signal.includes('Below') || listing.signal.includes('Value')
                    ? 'badge-good'
                    : listing.signal.includes('Premium') || listing.signal.includes('Above')
                    ? 'badge-hot'
                    : 'badge-amber'
                }`}
              >
                {listing.signal}
              </span>
              {listing.zScore != null && (
                <span
                  className={`badge ${
                    listing.zScore <= -0.5 ? 'badge-good' : listing.zScore >= 0.75 ? 'badge-hot' : 'badge-neutral'
                  }`}
                >
                  {fmtZScore(listing.zScore)} vs mean
                </span>
              )}
              {(listing.priceDropAmount || 0) > 0 && (
                <span className="badge badge-good">
                  <TrendingDown size={11} /> -{fmtCurrency(listing.priceDropAmount, true)}
                </span>
              )}
            </div>
            <h2 className="card-title" style={{ fontSize: 22 }}>{listing.address}</h2>
            <p className="card-subtitle">
              {listing.matchedNeighborhoodName}
              {listing.zip ? ` (${listing.zip})` : ''}
              {listing.beds ? ` · ${listing.beds} bd` : ''}
              {listing.baths ? ` / ${listing.baths} ba` : ''}
              {listing.sqft ? ` · ${fmtNumber(listing.sqft)} sqft` : ''}
              {listing.dom != null ? ` · ${listing.dom}d DOM` : ''}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={onClose}
            aria-label="Close listing details"
          >
            <X size={15} />
          </button>
        </div>

        <div className="verdict-split-grid" style={{ marginBottom: 16 }}>
          <div className="verdict-stat">
            <div className="verdict-stat-label">List Price</div>
            <div className="verdict-stat-val">{fmtCurrency(listing.listPrice)}</div>
            <div className="verdict-stat-sub">
              {listing.listingPpsf ? `$${listing.listingPpsf}/sf` : 'Current ask'}
            </div>
          </div>
          <div className="verdict-stat" style={{ background: 'var(--accent-primary-soft)' }}>
            <div className="verdict-stat-label" style={{ color: 'var(--accent-primary)' }}>
              Likely Closing Price
            </div>
            <div className="verdict-stat-val" style={{ color: 'var(--accent-primary)' }}>
              {fmtCurrency(listing.likelyClosingPrice)}
            </div>
            <div className="verdict-stat-sub">
              {listing.expectedOverAsk >= 0 ? '+' : ''}
              {fmtCurrency(listing.expectedOverAsk, true)} ({fmtPct(listing.expectedOverAskPct, true)})
            </div>
          </div>
          <div className="verdict-stat">
            <div className="verdict-stat-label">Cash to Close</div>
            <div className="verdict-stat-val">{fmtCurrency(listing.totalCashToClose)}</div>
            <div className="verdict-stat-sub">
              {assumptions.downPaymentPct}% down + {fmtCurrency(listing.buyerClosingCosts, true)} fees
            </div>
          </div>
          <div className="verdict-stat">
            <div className="verdict-stat-label">Monthly PITI + HOA</div>
            <div className="verdict-stat-val">{fmtCurrency(listing.monthlyAtClose?.total)}/mo</div>
            <div className="verdict-stat-sub">
              P&amp;I {fmtCurrency(listing.monthlyAtClose?.pi)} · Tax {fmtCurrency(listing.monthlyAtClose?.tax)}
              {listing.hoaMonthly ? ` · HOA ${fmtCurrency(listing.hoaMonthly)}` : ''}
            </div>
          </div>
        </div>

        <div
          style={{
            fontSize: 12.5,
            color: 'var(--ink-secondary)',
            borderTop: '1px solid var(--border-subtle)',
            paddingTop: 12,
            marginBottom: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
            <span>Sale-to-List Benchmark ({listing.benchmarkSource}):</span>
            <strong className="mono">{fmtPct(listing.saleToListRatioPct, false, 1)}</strong>
          </div>
          {listing.zScore != null && (
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
              <span>Std Dev from Mean ({listing.zScoreScope}):</span>
              <strong className={`mono ${listing.zScore <= 0 ? 'delta-down' : 'delta-up'}`}>
                {fmtZScore(listing.zScore)} (μ {fmtCurrency(listing.peerMeanClose, true)} · σ {fmtCurrency(listing.peerStdClose, true)})
              </strong>
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
            <span>{regionNoun} Median Closing ({listing.matchedNeighborhoodName}):</span>
            <strong className="mono">{fmtCurrency(listing.nhoodMedianSale)}</strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
            <span>Likely Close vs. {regionNoun} Median:</span>
            <strong className={`mono ${(listing.vsNhoodMedianPct || 0) <= 0 ? 'delta-down' : 'delta-up'}`}>
              {fmtPct(listing.vsNhoodMedianPct, true)}
            </strong>
          </div>
          {listing.likelyClosePpsf && listing.nhoodMedianPpsf && (
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
              <span>Likely Close $/SqFt vs. {regionNoun} (${Math.round(listing.nhoodMedianPpsf)}/sf):</span>
              <strong className={`mono ${(listing.vsNhoodPpsfPct || 0) <= 0 ? 'delta-down' : 'delta-up'}`}>
                ${listing.likelyClosePpsf}/sf ({fmtPct(listing.vsNhoodPpsfPct, true)})
              </strong>
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
            <span>Rate-Normalized Price ({assumptions.baselineRatePct}% base):</span>
            <strong className="mono">{fmtCurrency(listing.rateNormalizedClose)}</strong>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
            <span>{transferTaxLabel}:</span>
            <span className="mono">{fmtCurrency(listing.sfTransferTax)}</span>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {listing.url ? (
            <a
              href={listing.url}
              target="_blank"
              rel="noreferrer"
              className="btn btn-primary"
              style={{ textDecoration: 'none' }}
            >
              {listing.url.includes('redfin.com') ? 'Open in Redfin' : 'Open in Zillow'} <ExternalLink size={13} />
            </a>
          ) : (
            <span />
          )}
          {onOpenInLiveTab && (
            <button
              type="button"
              className="btn"
              onClick={() => onOpenInLiveTab(listing)}
            >
              Open in Live Listings <ArrowRight size={13} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
