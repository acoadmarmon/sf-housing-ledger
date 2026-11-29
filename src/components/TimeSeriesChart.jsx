import React, { useMemo, useRef, useState } from 'react';
import { fmtMonthShort } from '../utils/mortgage';

/**
 * Interactive SVG Time-Series Chart
 * Supports:
 *  - Multiple lines (neighborhoods or metrics)
 *  - Optional shaded spread band between series[0] and series[1] (e.g. Closing vs Listing or Effective vs Nominal)
 *  - Optional secondary right Y-axis (e.g. FRED 30Y Mortgage Rate overlay)
 *  - Optional horizontal reference line (e.g. 100% Sale-to-List parity or a live listing's price!)
 *  - Synchronized hover crosshair + rich tooltip
 */
export default function TimeSeriesChart({
  series = [], // [{ id, label, color, dashed, area, axis: 'left'|'right', data: [{ date, value }] }]
  height = 310,
  yFormat = (v) => String(v),
  yRightFormat = (v) => `${v}%`,
  yRightLabel = '',
  spreadBetween = null, // [indexA, indexB] to shade gap between two left-axis series
  referenceLines = [],  // [{ value, label, color, dashed }]
  markers = [],         // [{ date, value, label, color }] e.g. Live listing dot on historical curve
  emptyMessage = 'No historical observations for this filter combination.',
}) {
  const wrapRef = useRef(null);
  const [hoverIdx, setHoverIdx] = useState(null);

  const W = 780;
  const H = height;
  const hasRight = series.some((s) => s.axis === 'right' && s.data?.some((d) => d.value != null));
  const pad = { top: 20, right: hasRight ? 58 : 22, bottom: 32, left: 68 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const { dates, leftDomain, rightDomain, seriesMaps } = useMemo(() => {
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

    return {
      dates: sortedDates,
      leftDomain: [lMin, lMax],
      rightDomain: [rMin, rMax],
      seriesMaps: maps,
    };
  }, [series, referenceLines, markers]);

  const xOf = (i) =>
    dates.length <= 1 ? pad.left + plotW / 2 : pad.left + (i / (dates.length - 1)) * plotW;

  const yLeft = (v) =>
    pad.top + plotH - ((v - leftDomain[0]) / (leftDomain[1] - leftDomain[0] || 1)) * plotH;

  const yRight = (v) =>
    pad.top + plotH - ((v - rightDomain[0]) / (rightDomain[1] - rightDomain[0] || 1)) * plotH;

  // Optional spread polygon between two left-axis series (called unconditionally before early return)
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

  // X ticks (~6 labels, called unconditionally before early return)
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

  // Y ticks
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

  const handleMouseMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const clamped = Math.max(pad.left, Math.min(W - pad.right, relX));
    const idx = Math.round(((clamped - pad.left) / plotW) * (dates.length - 1));
    setHoverIdx(Math.max(0, Math.min(dates.length - 1, idx)));
  };

  const hoverDate = hoverIdx !== null ? dates[hoverIdx] : null;
  const hoverX = hoverIdx !== null ? xOf(hoverIdx) : 0;

  return (
    <div className="chart-box" ref={wrapRef}>
      <svg
        data-chart="time-series"
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: '100%', height: 'auto', display: 'block', overflow: 'visible' }}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <rect x={pad.left} y={pad.top} width={plotW} height={plotH} fill="transparent" />
        {/* Horizontal gridlines */}
        {yTicks.map((t, i) => (
          <g key={i}>
            <line
              x1={pad.left}
              x2={W - pad.right}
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
            x={W - pad.right + 8}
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
          <text
            x={W - 6}
            y={12}
            textAnchor="end"
            fill="#76808e"
            fontSize="10"
            fontWeight="600"
          >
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
        {spreadPath && (
          <path d={spreadPath} fill="rgba(200, 75, 49, 0.12)" stroke="none" />
        )}

        {/* Optional reference lines */}
        {referenceLines.map((ref, i) => {
          const y = yLeft(ref.value);
          return (
            <g key={i}>
              <line
                x1={pad.left}
                x2={W - pad.right}
                y1={y}
                y2={y}
                stroke={ref.color || '#76808e'}
                strokeWidth="1.25"
                strokeDasharray={ref.dashed === false ? undefined : '4,4'}
              />
              {ref.label && (
                <text
                  x={ref.align === 'left' ? pad.left + 6 : W - pad.right - 4}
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

        {/* Optional highlight markers (e.g. live listing plotted at latest period) */}
        {markers.map((mk, idx) => {
          const x = W - pad.right;
          const y = yLeft(mk.value);
          return (
            <g key={idx}>
              <circle
                cx={x}
                cy={y}
                r="6"
                fill={mk.color || '#c84b31'}
                stroke="#ffffff"
                strokeWidth="2"
              />
              <text
                x={x - 10}
                y={y + 4}
                textAnchor="end"
                fill={mk.color || '#c84b31'}
                fontSize="11"
                fontWeight="700"
              >
                {mk.label}
              </text>
            </g>
          );
        })}

        {/* Hover crosshair + points */}
        {hoverIdx !== null && (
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

      {/* Hover tooltip */}
      {hoverDate && (
        <div
          className="chart-tooltip"
          style={{
            top: 12,
            left: hoverX > W * 0.62 ? undefined : `${Math.min(72, (hoverX / W) * 100 + 2)}%`,
            right: hoverX > W * 0.62 ? `${Math.min(72, ((W - hoverX) / W) * 100 + 2)}%` : undefined,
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
      </div>
    </div>
  );
}
