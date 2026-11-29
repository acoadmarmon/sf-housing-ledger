import React, { useMemo, useRef, useState } from 'react';
import { fmtMonthShort } from '../utils/mortgage';

/**
 * Interactive SVG Time-Series Chart with explicit Historical -> Live Data Crossover
 * and clickable individual live house scatter points.
 *
 * Key visual language:
 *  - Solid lines up to `crossoverDate` = Historical MLS data (Redfin / Zillow)
 *  - Vertical divider at `crossoverDate` with shaded right-hand `LIVE` zone
 *  - Dotted continuation segments + ring endpoints past `crossoverDate` = Live DB aggregates
 *  - Individual clickable dots (`scatterPoints`) plotted in the `LIVE` zone
 */
export default function TimeSeriesChart({
  series = [], // [{ id, label, color, dashed, liveDotted, axis: 'left'|'right', data: [{ date, value, isLive? }] }]
  height = 310,
  yFormat = (v) => String(v),
  yRightFormat = (v) => `${v}%`,
  yRightLabel = '',
  spreadBetween = null,
  referenceLines = [], // [{ value, label, align: 'left'|'right', color, dashed, dotted }]
  markers = [],
  scatterPoints = [],  // [{ id, value, color, hollow, label, sublabel, detail, dom, selected, listing }]
  onScatterClick = null,
  crossoverDate = null, // Last historical date (e.g. '2026-10-31'). Points strictly after render in LIVE zone!
  emptyMessage = 'No historical observations for this filter combination.',
}) {
  const wrapRef = useRef(null);
  const [hoverIdx, setHoverIdx] = useState(null);
  const [hoverPoint, setHoverPoint] = useState(null);

  const hasScatter = scatterPoints && scatterPoints.length > 0;
  const W = 780;
  const H = height;
  const hasRight = series.some((s) => s.axis === 'right' && s.data?.some((d) => d.value != null));

  // Reserve a right-hand scatter padding inside the LIVE zone when scatter dots are present
  const liveScatterPad = hasScatter ? 52 : 0;
  const pad = { top: 24, right: (hasRight ? 58 : 20) + liveScatterPad, bottom: 32, left: 68 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const {
    dates,
    leftDomain,
    rightDomain,
    seriesMaps,
    crossoverIdx,
    hasLiveDates,
    positionedScatter,
  } = useMemo(() => {
    const dateSet = new Set();
    const liveDateSet = new Set();
    const maps = series.map((s) => {
      const m = new Map();
      for (const pt of s.data || []) {
        if (pt.date && pt.value !== null && pt.value !== undefined && !Number.isNaN(pt.value)) {
          dateSet.add(pt.date);
          if (pt.isLive || (crossoverDate && pt.date > crossoverDate)) {
            liveDateSet.add(pt.date);
          }
          m.set(pt.date, Number(pt.value));
        }
      }
      return m;
    });
    const sortedDates = Array.from(dateSet).sort();

    // Find index of the last historical date <= crossoverDate
    let cIdx = -1;
    if (crossoverDate && sortedDates.length) {
      for (let i = sortedDates.length - 1; i >= 0; i--) {
        if (sortedDates[i] <= crossoverDate) {
          cIdx = i;
          break;
        }
      }
    }
    const livePresent = liveDateSet.size > 0;

    let lMin = Infinity;
    let lMax = -Infinity;
    let rMin = Infinity;
    let rMax = -Infinity;

    series.forEach((s, idx) => {
      for (const v of maps[idx].values()) {
        if (s.axis === 'right') {
          if (v < rMin) rMin = v;
          if (v > rMax) rMax = v;
        } else {
          if (v < lMin) lMin = v;
          if (v > lMax) lMax = v;
        }
      }
    });

    for (const ref of referenceLines) {
      if (ref.value != null) {
        if (ref.value < lMin) lMin = ref.value;
        if (ref.value > lMax) lMax = ref.value;
      }
    }
    for (const mk of markers) {
      if (mk.value != null) {
        if (mk.value < lMin) lMin = mk.value;
        if (mk.value > lMax) lMax = mk.value;
      }
    }

    // Soft-expand Y domain to include normal live scatter dots while clamping extreme outliers
    const baseMax = Number.isFinite(lMax) ? lMax : 0;
    const baseMin = Number.isFinite(lMin) ? lMin : 0;
    const softCap = baseMax > 0 ? baseMax * 1.55 : Infinity;
    const softFloor = baseMin > 0 ? baseMin * 0.45 : -Infinity;

    for (const sp of scatterPoints || []) {
      if (sp.value != null && !Number.isNaN(sp.value)) {
        const v = Number(sp.value);
        if (v <= softCap && v > lMax) lMax = v;
        if (v >= softFloor && v < lMin) lMin = v;
      }
    }

    if (!Number.isFinite(lMin)) {
      lMin = 0;
      lMax = 100;
    } else if (lMin === lMax) {
      lMin = lMin * 0.9;
      lMax = lMax * 1.1 || 1;
    } else {
      const span = lMax - lMin;
      lMin = lMin - span * 0.08;
      lMax = lMax + span * 0.08;
      if (lMin < 0 && !series.some((s) => [...(s.data || [])].some((d) => d.value < 0))) {
        lMin = 0;
      }
    }

    if (!Number.isFinite(rMin)) {
      rMin = 2;
      rMax = 8;
    } else {
      const span = rMax - rMin || 1;
      rMin = Math.max(0, rMin - span * 0.12);
      rMax = rMax + span * 0.12;
    }

    // Position scatter points neatly in the right-hand LIVE strip
    const bandStart = pad.left + plotW + 6;
    const bandInnerW = Math.max(22, liveScatterPad - 12);
    const positioned = (scatterPoints || [])
      .filter((sp) => sp.value != null && !Number.isNaN(sp.value))
      .map((sp, i) => {
        const v = Number(sp.value);
        const cappedHigh = v > lMax;
        const cappedLow = v < lMin;
        const clampedV = Math.max(lMin, Math.min(lMax, v));
        const cy = pad.top + plotH - ((clampedV - lMin) / (lMax - lMin || 1)) * plotH;
        const domFrac = sp.dom != null ? Math.min(1, Number(sp.dom) / 90) : ((i * 37) % 100) / 100;
        const hash = (((i * 2654435761) >>> 0) % 100) / 100;
        const xFrac = Math.max(0.06, Math.min(0.94, (1 - domFrac) * 0.72 + hash * 0.28));
        const cx = bandStart + xFrac * bandInnerW;
        return { ...sp, v, cx, cy, cappedHigh, cappedLow };
      });

    return {
      dates: sortedDates,
      leftDomain: [lMin, lMax],
      rightDomain: [rMin, rMax],
      seriesMaps: maps,
      crossoverIdx: cIdx,
      hasLiveDates: livePresent,
      positionedScatter: positioned,
    };
  }, [series, referenceLines, markers, scatterPoints, crossoverDate, pad.left, pad.top, plotW, plotH, liveScatterPad]);

  // Give live continuation points past crossoverIdx a dedicated readable horizontal step
  // so the dotted transition never collapses to 3px on 10Y/All horizons.
  const hasSplitStep = hasLiveDates && crossoverIdx >= 0 && crossoverIdx < dates.length - 1;
  const liveStepW = hasSplitStep ? Math.min(42, Math.max(28, plotW * 0.065)) : 0;
  const histPlotW = plotW - liveStepW;

  const xOf = (i) => {
    if (dates.length <= 1) return pad.left + plotW / 2;
    if (!hasSplitStep) return pad.left + (i / (dates.length - 1)) * plotW;
    if (i <= crossoverIdx) {
      return crossoverIdx === 0 ? pad.left : pad.left + (i / crossoverIdx) * histPlotW;
    }
    const liveSpan = dates.length - 1 - crossoverIdx;
    return pad.left + histPlotW + ((i - crossoverIdx) / liveSpan) * liveStepW;
  };

  const yLeft = (v) =>
    pad.top + plotH - ((v - leftDomain[0]) / (leftDomain[1] - leftDomain[0] || 1)) * plotH;

  const yRight = (v) =>
    pad.top + plotH - ((v - rightDomain[0]) / (rightDomain[1] - rightDomain[0] || 1)) * plotH;

  const spreadPath = useMemo(() => {
    if (!dates.length || !spreadBetween || spreadBetween.length !== 2) return null;
    const [aIdx, bIdx] = spreadBetween;
    const mapA = seriesMaps[aIdx];
    const mapB = seriesMaps[bIdx];
    if (!mapA || !mapB) return null;
    const topPts = [];
    const botPts = [];
    dates.forEach((dt, i) => {
      const va = mapA.get(dt);
      const vb = mapB.get(dt);
      if (va !== undefined && vb !== undefined) {
        const x = xOf(i).toFixed(1);
        const yA = (pad.top + plotH - ((va - leftDomain[0]) / (leftDomain[1] - leftDomain[0] || 1)) * plotH).toFixed(1);
        const yB = (pad.top + plotH - ((vb - leftDomain[0]) / (leftDomain[1] - leftDomain[0] || 1)) * plotH).toFixed(1);
        topPts.push(`${x},${yA}`);
        botPts.push(`${x},${yB}`);
      }
    });
    if (topPts.length < 2) return null;
    return `M${topPts.join('L')}L${botPts.reverse().join('L')}Z`;
  }, [spreadBetween, seriesMaps, dates, leftDomain, pad.left, pad.top, plotW, plotH, hasSplitStep, crossoverIdx, histPlotW, liveStepW]);

  const xTickIndices = useMemo(() => {
    if (!dates.length) return [];
    const endHist = hasLiveDates && crossoverIdx >= 0 ? crossoverIdx : dates.length - 1;
    const count = Math.min(5, endHist + 1);
    if (count <= 1) return [0];
    const out = [];
    for (let k = 0; k < count; k++) {
      out.push(Math.round((k / (count - 1)) * endHist));
    }
    return [...new Set(out)];
  }, [dates, hasLiveDates, crossoverIdx]);

  if (!dates.length) {
    return (
      <div
        style={{
          height,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'var(--ink-muted)',
          background: 'var(--bg-well)',
          borderRadius: 'var(--radius-md)',
          fontSize: 13,
        }}
      >
        {emptyMessage}
      </div>
    );
  }

  // Split path into Historical (<= crossoverIdx) and Live (>= crossoverIdx) so crossover is unmistakable!
  const buildSplitPaths = (map, yFn) => {
    let histD = '';
    let liveD = '';
    let histOpen = false;
    let liveOpen = false;
    const liveEndpoints = [];

    const splitAt = hasLiveDates && crossoverIdx >= 0 ? crossoverIdx : dates.length - 1;

    dates.forEach((dt, i) => {
      const val = map.get(dt);
      if (val === undefined) {
        histOpen = false;
        liveOpen = false;
        return;
      }
      const x = xOf(i).toFixed(1);
      const y = yFn(val).toFixed(1);

      if (i <= splitAt) {
        histD += histOpen ? `L${x},${y}` : `M${x},${y}`;
        histOpen = true;
        if (i === splitAt && hasLiveDates) {
          liveD = `M${x},${y}`;
          liveOpen = true;
        }
      } else {
        liveD += liveOpen ? `L${x},${y}` : `M${x},${y}`;
        liveOpen = true;
        liveEndpoints.push({ x: Number(x), y: Number(y), val, date: dt });
      }
    });

    return { histD, liveD, liveEndpoints };
  };

  const yTicks = Array.from({ length: 5 }, (_, i) => {
    const frac = i / 4;
    const val = leftDomain[0] + frac * (leftDomain[1] - leftDomain[0]);
    return { val, y: yLeft(val) };
  });

  const rTicks = hasRight
    ? Array.from({ length: 5 }, (_, i) => {
        const frac = i / 4;
        const val = rightDomain[0] + frac * (rightDomain[1] - rightDomain[0]);
        return { val, y: yRight(val) };
      })
    : [];

  const rightAxisX = pad.left + plotW + liveScatterPad;
  const showLiveZone = hasLiveDates || hasScatter;
  const crossoverX =
    hasLiveDates && crossoverIdx >= 0
      ? xOf(crossoverIdx)
      : hasScatter
      ? pad.left + plotW + 2
      : null;

  const handleMouseMove = (e) => {
    if (hoverPoint) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    if (relX > pad.left + plotW + 6) {
      setHoverIdx(null);
      return;
    }
    const clamped = Math.max(pad.left, Math.min(pad.left + plotW, relX));
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < dates.length; i++) {
      const d = Math.abs(xOf(i) - clamped);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    setHoverIdx(bestIdx);
  };

  const hoverDate = !hoverPoint && hoverIdx !== null ? dates[hoverIdx] : null;
  const hoverIsLive = hoverDate && crossoverDate && hoverDate > crossoverDate;
  const hoverX = hoverIdx !== null ? xOf(hoverIdx) : 0;

  // Pre-compute non-overlapping reference line label Y coordinates
  const refLabelLayouts = (() => {
    const usedByAlign = { left: [], center: [], right: [] };
    return referenceLines.map((ref) => {
      const y = yLeft(ref.value);
      const align = ref.align || 'right';
      let ly = y - 5 < pad.top + 10 ? y + 12 : y - 5;
      const bucket = usedByAlign[align] || usedByAlign.right;
      for (const prevY of bucket) {
        if (Math.abs(ly - prevY) < 13) {
          ly = ly === y - 5 ? y + 13 : y - 6;
        }
      }
      bucket.push(ly);
      return { y, ly, align };
    });
  })();

  return (
    <div className="chart-box" ref={wrapRef}>
      <svg
        data-chart="time-series"
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: '100%', height: 'auto', display: 'block', overflow: 'visible' }}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => {
          setHoverIdx(null);
          setHoverPoint(null);
        }}
      >
        <rect x={pad.left} y={pad.top} width={plotW} height={plotH} fill="transparent" />

        {/* Shaded LIVE zone + unmistakable Historical | Live crossover divider */}
        {showLiveZone && crossoverX !== null && (
          <g data-crossover-band="1">
            <rect
              x={crossoverX}
              y={pad.top}
              width={Math.max(12, rightAxisX - crossoverX)}
              height={plotH}
              rx="3"
              fill="rgba(200, 75, 49, 0.055)"
            />
            <line
              x1={crossoverX}
              x2={crossoverX}
              y1={pad.top - 4}
              y2={H - pad.bottom}
              stroke="#c84b31"
              strokeOpacity="0.65"
              strokeWidth="1.2"
              strokeDasharray="3,3"
            />
            <text
              x={crossoverX - 6}
              y={13}
              textAnchor="end"
              fill="#76808e"
              fontSize="9.5"
              fontWeight="700"
              letterSpacing="0.06em"
            >
              HISTORICAL
            </text>
            <text
              x={crossoverX + 6}
              y={13}
              textAnchor="start"
              fill="#c84b31"
              fontSize="9.5"
              fontWeight="700"
              letterSpacing="0.06em"
            >
              LIVE{hasScatter ? ` (${positionedScatter.length})` : ''}
            </text>
            <text
              x={crossoverX + (rightAxisX - crossoverX) / 2}
              y={H - 8}
              textAnchor="middle"
              fill="#c84b31"
              fontSize="10.5"
              fontWeight="700"
              fontFamily="JetBrains Mono, monospace"
            >
              Live
            </text>
          </g>
        )}

        {/* Horizontal gridlines */}
        {yTicks.map((t, i) => (
          <g key={i}>
            <line
              x1={pad.left}
              x2={rightAxisX}
              y1={t.y}
              y2={t.y}
              stroke="#e5e0d5"
              strokeWidth="1"
              strokeDasharray={i === 0 ? undefined : '2,3'}
            />
            <text
              x={pad.left - 8}
              y={t.y + 4}
              textAnchor="end"
              fill="#76808e"
              fontSize="11"
              fontFamily="JetBrains Mono, monospace"
            >
              {yFormat(t.val)}
            </text>
          </g>
        ))}

        {/* Right axis ticks */}
        {rTicks.map((t, i) => (
          <text
            key={i}
            x={rightAxisX + 8}
            y={t.y + 4}
            textAnchor="start"
            fill="#76808e"
            fontSize="11"
            fontFamily="JetBrains Mono, monospace"
          >
            {yRightFormat(t.val)}
          </text>
        ))}

        {yRightLabel && hasRight && (
          <text x={W - 4} y={13} textAnchor="end" fill="#76808e" fontSize="10" fontWeight="600">
            {yRightLabel}
          </text>
        )}

        {/* X axis ticks (historical dates) */}
        {xTickIndices.map((idx, ti) => {
          const isLastHistTick = showLiveZone && ti === xTickIndices.length - 1;
          return (
            <text
              key={idx}
              x={isLastHistTick ? xOf(idx) - 4 : xOf(idx)}
              y={H - 8}
              textAnchor={isLastHistTick ? 'end' : 'middle'}
              fill="#76808e"
              fontSize="11"
              fontFamily="JetBrains Mono, monospace"
            >
              {fmtMonthShort(dates[idx])}
            </text>
          );
        })}

        {/* Optional spread shading */}
        {spreadPath && <path d={spreadPath} fill="rgba(200, 75, 49, 0.11)" stroke="none" />}

        {/* Optional horizontal reference lines (e.g. dotted line at last historical closing price) */}
        {referenceLines.map((ref, i) => {
          const { y, ly, align } = refLabelLayouts[i];
          const rightEdge = crossoverX ? crossoverX - 8 : pad.left + plotW - 4;
          const lx =
            align === 'left'
              ? pad.left + 6
              : align === 'center'
              ? (pad.left + rightEdge) / 2
              : rightEdge;
          const anchor = align === 'left' ? 'start' : align === 'center' ? 'middle' : 'end';
          return (
            <g key={i}>
              <line
                x1={pad.left}
                x2={rightAxisX}
                y1={y}
                y2={y}
                stroke={ref.color || '#76808e'}
                strokeWidth="1.3"
                strokeDasharray={ref.dotted ? '2,3' : ref.dashed === false ? undefined : '5,4'}
              />
              {ref.label && (
                <text
                  x={lx}
                  y={ly}
                  textAnchor={anchor}
                  fill={ref.color || '#4e5968'}
                  fontSize="10.5"
                  fontWeight="700"
                  style={{ paintOrder: 'stroke', stroke: '#ffffff', strokeWidth: 3.2, strokeLinejoin: 'round' }}
                >
                  {ref.label}
                </text>
              )}
            </g>
          );
        })}

        {/* Historical & Live continuation series paths */}
        {series.map((s, idx) => {
          const yFn = s.axis === 'right' ? yRight : yLeft;
          const { histD, liveD, liveEndpoints } = buildSplitPaths(seriesMaps[idx], yFn);
          const col = s.color || '#c84b31';
          const sw = s.strokeWidth || (s.axis === 'right' ? 1.8 : 2.3);
          return (
            <g key={s.id || idx}>
              {histD && (
                <path
                  d={histD}
                  fill="none"
                  stroke={col}
                  strokeWidth={sw}
                  strokeDasharray={s.dashed ? '5,4' : undefined}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              {liveD && (
                <path
                  d={liveD}
                  fill="none"
                  stroke={col}
                  strokeWidth={sw}
                  strokeDasharray="2.5,3.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              {liveEndpoints.map((ep, ei) => (
                <circle
                  key={ei}
                  cx={ep.x}
                  cy={ep.y}
                  r="4.2"
                  fill="#ffffff"
                  stroke={col}
                  strokeWidth="2.2"
                />
              ))}
            </g>
          );
        })}

        {/* Optional markers */}
        {markers.map((mk, idx) => {
          const x = pad.left + plotW;
          const y = yLeft(mk.value);
          return (
            <g key={idx}>
              <circle cx={x} cy={y} r="6" fill={mk.color || '#c84b31'} stroke="#ffffff" strokeWidth="2" />
              {mk.label && (
                <text x={x - 10} y={y + 4} textAnchor="end" fill={mk.color || '#c84b31'} fontSize="11" fontWeight="700">
                  {mk.label}
                </text>
              )}
            </g>
          );
        })}

        {/* Clickable Live Listing Scatter Points */}
        {positionedScatter.map((pt) => {
          const isHov = hoverPoint?.id === pt.id;
          const isSel = Boolean(pt.selected);
          const r = isHov ? 6.5 : isSel ? 6 : 4.2;
          const fillCol = pt.hollow ? '#ffffff' : pt.color || '#c84b31';
          const strokeCol = isHov || isSel ? '#141a21' : pt.hollow ? pt.color || '#1b6b73' : '#ffffff';
          return (
            <g
              key={pt.id}
              data-scatter-point="1"
              style={{ cursor: onScatterClick ? 'pointer' : 'default' }}
              onMouseEnter={() => {
                setHoverIdx(null);
                setHoverPoint(pt);
              }}
              onMouseLeave={() => setHoverPoint(null)}
              onClick={(e) => {
                e.stopPropagation();
                onScatterClick?.(pt);
              }}
            >
              {pt.cappedHigh ? (
                <polygon
                  points={`${pt.cx},${pt.cy - 6} ${pt.cx - 5},${pt.cy + 4} ${pt.cx + 5},${pt.cy + 4}`}
                  fill={fillCol}
                  fillOpacity={isHov || isSel ? 1 : 0.82}
                  stroke={strokeCol}
                  strokeWidth={isHov || isSel ? 1.8 : 1.2}
                />
              ) : (
                <circle
                  cx={pt.cx}
                  cy={pt.cy}
                  r={r}
                  fill={fillCol}
                  fillOpacity={pt.hollow ? 0.95 : isHov || isSel ? 1 : 0.74}
                  stroke={strokeCol}
                  strokeWidth={isHov || isSel ? 2 : pt.hollow ? 1.6 : 1.1}
                />
              )}
            </g>
          );
        })}

        {/* Hover crosshair */}
        {hoverDate && (
          <g>
            <line
              x1={hoverX}
              x2={hoverX}
              y1={pad.top}
              y2={H - pad.bottom}
              stroke={hoverIsLive ? '#c84b31' : '#141a21'}
              strokeWidth="1"
              strokeOpacity="0.45"
              strokeDasharray="3,3"
            />
            {series.map((s, idx) => {
              const val = seriesMaps[idx].get(hoverDate);
              if (val === undefined) return null;
              const y = s.axis === 'right' ? yRight(val) : yLeft(val);
              return (
                <circle
                  key={s.id || idx}
                  cx={hoverX}
                  cy={y}
                  r="4.2"
                  fill={s.color || '#c84b31'}
                  stroke="#ffffff"
                  strokeWidth="1.8"
                />
              );
            })}
          </g>
        )}
      </svg>

      {/* Hover tooltip for scattered live house dot */}
      {hoverPoint && (
        <div
          className="chart-tooltip"
          style={{
            top: Math.max(8, Math.min(H - 115, (hoverPoint.cy / H) * height - 20)),
            right: `${Math.max(4, ((W - hoverPoint.cx) / W) * 100 + 2.5)}%`,
            maxWidth: 255,
          }}
        >
          <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 2 }}>{hoverPoint.label}</div>
          {hoverPoint.sublabel && (
            <div style={{ fontSize: 11, color: '#cbd5e1', marginBottom: 5 }}>{hoverPoint.sublabel}</div>
          )}
          <div className="mono" style={{ fontSize: 12.5, fontWeight: 700, color: '#ffffff' }}>
            {yFormat(hoverPoint.v)}
            {hoverPoint.cappedHigh ? ' (above chart max)' : ''}
          </div>
          {hoverPoint.detail && (
            <div style={{ fontSize: 11, color: '#e2e8f0', marginTop: 3 }}>{hoverPoint.detail}</div>
          )}
          {onScatterClick && (
            <div style={{ fontSize: 10.5, color: '#fca5a5', marginTop: 5, fontWeight: 600 }}>
              Click dot to inspect house →
            </div>
          )}
        </div>
      )}

      {/* Hover tooltip for historical / live-aggregate series */}
      {hoverDate && (
        <div
          className="chart-tooltip"
          style={{
            top: 12,
            left: hoverX > W * 0.56 ? undefined : `${Math.min(68, (hoverX / W) * 100 + 2)}%`,
            right: hoverX > W * 0.56 ? `${Math.min(68, ((W - hoverX) / W) * 100 + 2)}%` : undefined,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5 }}>
            <span style={{ fontWeight: 700, fontFamily: 'JetBrains Mono, monospace', fontSize: 11.5, color: '#cbd5e1' }}>
              {hoverIsLive ? `Live (${hoverDate.slice(0, 10)})` : fmtMonthShort(hoverDate)}
            </span>
            {hoverIsLive && (
              <span style={{ fontSize: 9.5, fontWeight: 700, background: '#c84b31', color: '#fff', padding: '1px 5px', borderRadius: 4 }}>
                LIVE DB
              </span>
            )}
          </div>
          {series.map((s, idx) => {
            const val = seriesMaps[idx].get(hoverDate);
            if (val === undefined) return null;
            return (
              <div
                key={s.id || idx}
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginTop: 2 }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11.5 }}>
                  <span style={{ width: 8, height: 8, borderRadius: '50%', background: s.color || '#c84b31' }} />
                  {s.label}
                </span>
                <span className="mono" style={{ fontWeight: 600 }}>
                  {s.axis === 'right' ? yRightFormat(val) : yFormat(val)}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Legend */}
      <div className="chart-legend">
        {series.map((s, idx) => (
          <span key={s.id || idx} className="chart-legend-item">
            <span
              className="chart-legend-dot"
              style={{
                background: s.dashed ? 'transparent' : s.color || '#c84b31',
                borderTop: s.dashed ? `2px dashed ${s.color || '#c84b31'}` : undefined,
              }}
            />
            {s.label}
          </span>
        ))}
        {hasLiveDates && (
          <span className="chart-legend-item" style={{ color: '#c84b31', fontWeight: 600 }}>
            <span style={{ width: 12, borderTop: '2px dotted #c84b31', display: 'inline-block' }} />
            Dotted = Live DB median
          </span>
        )}
        {hasScatter && (
          <span className="chart-legend-item" style={{ color: 'var(--ink-secondary)', fontWeight: 600 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#c84b31', display: 'inline-block' }} />
            Dots = Active listings (click)
          </span>
        )}
      </div>
    </div>
  );
}
