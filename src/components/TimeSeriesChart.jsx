import React, { useMemo, useRef, useState } from 'react';
import { fmtMonthShort } from '../utils/mortgage';

/**
 * Interactive SVG Time-Series Chart with clickable live listing scatter overlay.
 * Supports:
 *  - Multiple trend lines (neighborhoods or metrics)
 *  - Optional shaded spread band between series[0] and series[1]
 *  - Optional secondary right Y-axis (e.g. FRED 30Y Mortgage Rate)
 *  - Optional horizontal reference lines
 *  - Optional clickable `scatterPoints` plotted in a dedicated right-hand LIVE band
 *    so individual active houses can be inspected directly against historical curves
 */
export default function TimeSeriesChart({
  series = [],
  height = 310,
  yFormat = (v) => String(v),
  yRightFormat = (v) => `${v}%`,
  yRightLabel = '',
  spreadBetween = null,
  referenceLines = [],
  markers = [],
  scatterPoints = [], // [{ id, value, color, label, sublabel, dom, selected, listing }]
  onScatterClick = null,
  emptyMessage = 'No historical observations for this filter combination.',
}) {
  const wrapRef = useRef(null);
  const [hoverIdx, setHoverIdx] = useState(null);
  const [hoverPoint, setHoverPoint] = useState(null);

  const hasScatter = scatterPoints && scatterPoints.length > 0;
  const W = 780;
  const H = height;
  const hasRight = series.some((s) => s.axis === 'right' && s.data?.some((d) => d.value != null));
  const liveBandW = hasScatter ? 66 : 0;
  const pad = { top: 22, right: (hasRight ? 58 : 20) + liveBandW, bottom: 32, left: 68 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const { dates, leftDomain, rightDomain, seriesMaps, positionedScatter } = useMemo(() => {
    const dateSet = new Set();
    const maps = series.map((s) => {
      const m = new Map();
      for (const pt of s.data || []) {
        if (pt.date && pt.value !== null && pt.value !== undefined && !Number.isNaN(pt.value)) {
          dateSet.add(pt.date);
          m.set(pt.date, Number(pt.value));
        }
      }
      return m;
    });
    const sortedDates = Array.from(dateSet).sort();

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

    // Expand Y domain to fit normal scatter points cleanly without letting a $25M outlier crush the trend lines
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

    // Position scatter points inside the right-hand LIVE band (spread by DOM + deterministic hash jitter)
    const bandStart = pad.left + plotW + 10;
    const bandInnerW = Math.max(24, liveBandW - 18);
    const positioned = (scatterPoints || [])
      .filter((sp) => sp.value != null && !Number.isNaN(sp.value))
      .map((sp, i) => {
        const v = Number(sp.value);
        const cappedHigh = v > lMax;
        const cappedLow = v < lMin;
        const clampedV = Math.max(lMin, Math.min(lMax, v));
        const cy = pad.top + plotH - ((clampedV - lMin) / (lMax - lMin || 1)) * plotH;
        // Deterministic spread using DOM (newer listings right, older slightly left) + subtle jitter
        const domFrac = sp.dom != null ? Math.min(1, Number(sp.dom) / 90) : ((i * 37) % 100) / 100;
        const hash = ((i * 2654435761) >>> 0) % 100 / 100;
        const xFrac = Math.max(0.06, Math.min(0.94, (1 - domFrac) * 0.72 + hash * 0.28));
        const cx = bandStart + xFrac * bandInnerW;
        return { ...sp, v, cx, cy, cappedHigh, cappedLow };
      });

    return {
      dates: sortedDates,
      leftDomain: [lMin, lMax],
      rightDomain: [rMin, rMax],
      seriesMaps: maps,
      positionedScatter: positioned,
    };
  }, [series, referenceLines, markers, scatterPoints, pad.left, pad.top, plotW, plotH, liveBandW]);

  const xOf = (i) =>
    dates.length <= 1 ? pad.left + plotW / 2 : pad.left + (i / (dates.length - 1)) * plotW;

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
        const x = (dates.length <= 1 ? pad.left + plotW / 2 : pad.left + (i / (dates.length - 1)) * plotW).toFixed(1);
        const yA = (pad.top + plotH - ((va - leftDomain[0]) / (leftDomain[1] - leftDomain[0] || 1)) * plotH).toFixed(1);
        const yB = (pad.top + plotH - ((vb - leftDomain[0]) / (leftDomain[1] - leftDomain[0] || 1)) * plotH).toFixed(1);
        topPts.push(`${x},${yA}`);
        botPts.push(`${x},${yB}`);
      }
    });
    if (topPts.length < 2) return null;
    return `M${topPts.join('L')}L${botPts.reverse().join('L')}Z`;
  }, [spreadBetween, seriesMaps, dates, leftDomain, pad.left, pad.top, plotW, plotH]);

  const xTickIndices = useMemo(() => {
    if (!dates.length) return [];
    const count = Math.min(6, dates.length);
    if (count <= 1) return [0];
    const out = [];
    for (let k = 0; k < count; k++) {
      out.push(Math.round((k / (count - 1)) * (dates.length - 1)));
    }
    return [...new Set(out)];
  }, [dates]);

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

  const buildPath = (map, yFn) => {
    let d = '';
    let drawing = false;
    dates.forEach((dt, i) => {
      const val = map.get(dt);
      if (val === undefined) {
        drawing = false;
        return;
      }
      const x = xOf(i).toFixed(1);
      const y = yFn(val).toFixed(1);
      d += drawing ? `L${x},${y}` : `M${x},${y}`;
      drawing = true;
    });
    return d;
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

  const rightAxisX = pad.left + plotW + liveBandW;

  const handleMouseMove = (e) => {
    if (hoverPoint) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    if (relX > pad.left + plotW + 4) {
      setHoverIdx(null);
      return;
    }
    const clamped = Math.max(pad.left, Math.min(pad.left + plotW, relX));
    const idx = Math.round(((clamped - pad.left) / plotW) * (dates.length - 1));
    setHoverIdx(Math.max(0, Math.min(dates.length - 1, idx)));
  };

  const hoverDate = !hoverPoint && hoverIdx !== null ? dates[hoverIdx] : null;
  const hoverX = hoverIdx !== null ? xOf(hoverIdx) : 0;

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

        {/* Dedicated LIVE scatter band on the right */}
        {hasScatter && (
          <g>
            <rect
              x={pad.left + plotW + 4}
              y={pad.top}
              width={liveBandW - 4}
              height={plotH}
              rx="4"
              fill="rgba(200, 75, 49, 0.045)"
            />
            <line
              x1={pad.left + plotW + 4}
              x2={pad.left + plotW + 4}
              y1={pad.top}
              y2={H - pad.bottom}
              stroke="#cfc7b8"
              strokeWidth="1"
              strokeDasharray="3,3"
            />
            <text
              x={pad.left + plotW + 4 + (liveBandW - 4) / 2}
              y={13}
              textAnchor="middle"
              fill="#c84b31"
              fontSize="10"
              fontWeight="700"
              letterSpacing="0.06em"
            >
              LIVE ({positionedScatter.length})
            </text>
            <text
              x={pad.left + plotW + 4 + (liveBandW - 4) / 2}
              y={H - 8}
              textAnchor="middle"
              fill="#c84b31"
              fontSize="10.5"
              fontWeight="600"
              fontFamily="JetBrains Mono, monospace"
            >
              Today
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

        {/* X axis ticks */}
        {xTickIndices.map((idx) => (
          <text
            key={idx}
            x={xOf(idx)}
            y={H - 8}
            textAnchor="middle"
            fill="#76808e"
            fontSize="11"
            fontFamily="JetBrains Mono, monospace"
          >
            {fmtMonthShort(dates[idx])}
          </text>
        ))}

        {/* Optional spread shading */}
        {spreadPath && <path d={spreadPath} fill="rgba(200, 75, 49, 0.12)" stroke="none" />}

        {/* Optional reference lines */}
        {referenceLines.map((ref, i) => {
          const y = yLeft(ref.value);
          return (
            <g key={i}>
              <line
                x1={pad.left}
                x2={rightAxisX}
                y1={y}
                y2={y}
                stroke={ref.color || '#76808e'}
                strokeWidth="1.25"
                strokeDasharray={ref.dashed === false ? undefined : '4,4'}
              />
              {ref.label && (
                <text
                  x={ref.align === 'left' ? pad.left + 6 : pad.left + plotW - 4}
                  y={y - 5}
                  textAnchor={ref.align === 'left' ? 'start' : 'end'}
                  fill={ref.color || '#4e5968'}
                  fontSize="11"
                  fontWeight="600"
                >
                  {ref.label}
                </text>
              )}
            </g>
          );
        })}

        {/* Series paths */}
        {series.map((s, idx) => {
          const yFn = s.axis === 'right' ? yRight : yLeft;
          const d = buildPath(seriesMaps[idx], yFn);
          if (!d) return null;
          return (
            <path
              key={s.id || idx}
              d={d}
              fill="none"
              stroke={s.color || '#c84b31'}
              strokeWidth={s.strokeWidth || (s.axis === 'right' ? 1.8 : 2.3)}
              strokeDasharray={s.dashed ? '5,4' : undefined}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          );
        })}

        {/* Optional single markers */}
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
          const r = isHov ? 6.5 : isSel ? 6 : 4.3;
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
                  fill={pt.color || '#c84b31'}
                  fillOpacity={isHov || isSel ? 1 : 0.8}
                  stroke={isHov || isSel ? '#141a21' : '#ffffff'}
                  strokeWidth={isHov || isSel ? 1.8 : 1}
                />
              ) : (
                <circle
                  cx={pt.cx}
                  cy={pt.cy}
                  r={r}
                  fill={pt.color || '#c84b31'}
                  fillOpacity={isHov || isSel ? 1 : 0.72}
                  stroke={isHov || isSel ? '#141a21' : '#ffffff'}
                  strokeWidth={isHov || isSel ? 2 : 1.1}
                />
              )}
            </g>
          );
        })}

        {/* Hover crosshair for historical series */}
        {hoverDate && (
          <g>
            <line
              x1={hoverX}
              x2={hoverX}
              y1={pad.top}
              y2={H - pad.bottom}
              stroke="#141a21"
              strokeWidth="1"
              strokeOpacity="0.35"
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
            top: Math.max(8, Math.min(H - 110, (hoverPoint.cy / H) * height - 20)),
            right: `${Math.max(4, ((W - hoverPoint.cx) / W) * 100 + 2.5)}%`,
            maxWidth: 250,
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

      {/* Hover tooltip for historical line */}
      {hoverDate && (
        <div
          className="chart-tooltip"
          style={{
            top: 12,
            left: hoverX > W * 0.56 ? undefined : `${Math.min(68, (hoverX / W) * 100 + 2)}%`,
            right: hoverX > W * 0.56 ? `${Math.min(68, ((W - hoverX) / W) * 100 + 2)}%` : undefined,
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 5, fontFamily: 'JetBrains Mono, monospace', fontSize: 11.5, color: '#cbd5e1' }}>
            {fmtMonthShort(hoverDate)}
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
        {hasScatter && (
          <span className="chart-legend-item" style={{ color: 'var(--accent-primary)', fontWeight: 600 }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#c84b31', display: 'inline-block' }} />
            Live listings (click to inspect)
          </span>
        )}
      </div>
    </div>
  );
}
