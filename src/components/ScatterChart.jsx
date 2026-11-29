import React, { useMemo, useState } from 'react';

/**
 * Interactive SVG Bubble Scatter Plot (e.g., Sale-to-List Ratio vs Days on Market)
 */
export default function ScatterChart({
  points = [], // [{ id, label, x, y, size, color, meta }]
  xLabel = 'Median Days on Market',
  yLabel = 'Average Sale-to-List Ratio (%)',
  xFormat = (v) => `${Math.round(v)}d`,
  yFormat = (v) => `${v.toFixed(1)}%`,
  refY = 100,
  height = 330,
  onSelect,
}) {
  const [hovered, setHovered] = useState(null);
  const W = 740;
  const H = height;
  const pad = { top: 20, right: 24, bottom: 42, left: 60 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const { xDom, yDom, maxSize } = useMemo(() => {
    const valid = points.filter((p) => p.x != null && p.y != null);
    if (!valid.length) return { xDom: [0, 60], yDom: [95, 115], maxSize: 1 };
    const xs = valid.map((p) => p.x);
    const ys = valid.map((p) => p.y);
    const xMin = Math.max(0, Math.min(...xs) - 4);
    const xMax = Math.max(...xs) + 6;
    const yMin = Math.min(refY ?? Infinity, ...ys) - 2;
    const yMax = Math.max(refY ?? -Infinity, ...ys) + 2;
    const mSize = Math.max(...valid.map((p) => p.size || 1), 1);
    return { xDom: [xMin, xMax], yDom: [yMin, yMax], maxSize: mSize };
  }, [points, refY]);

  const xOf = (v) => pad.left + ((v - xDom[0]) / (xDom[1] - xDom[0] || 1)) * plotW;
  const yOf = (v) => pad.top + plotH - ((v - yDom[0]) / (yDom[1] - yDom[0] || 1)) * plotH;

  const xTicks = Array.from({ length: 5 }, (_, i) => xDom[0] + (i / 4) * (xDom[1] - xDom[0]));
  const yTicks = Array.from({ length: 5 }, (_, i) => yDom[0] + (i / 4) * (yDom[1] - yDom[0]));

  return (
    <div className="chart-box">
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
        {/* Grid */}
        {yTicks.map((v, i) => (
          <g key={i}>
            <line x1={pad.left} x2={W - pad.right} y1={yOf(v)} y2={yOf(v)} stroke="#e5e0d5" strokeDasharray="2,3" />
            <text x={pad.left - 8} y={yOf(v) + 4} textAnchor="end" fill="#76808e" fontSize="11" fontFamily="JetBrains Mono, monospace">
              {yFormat(v)}
            </text>
          </g>
        ))}
        {xTicks.map((v, i) => (
          <g key={i}>
            <line x1={xOf(v)} x2={xOf(v)} y1={pad.top} y2={H - pad.bottom} stroke="#efeae0" />
            <text x={xOf(v)} y={H - pad.bottom + 16} textAnchor="middle" fill="#76808e" fontSize="11" fontFamily="JetBrains Mono, monospace">
              {xFormat(v)}
            </text>
          </g>
        ))}

        {/* Axis labels */}
        <text x={pad.left + plotW / 2} y={H - 4} textAnchor="middle" fill="#4e5968" fontSize="11.5" fontWeight="600">
          {xLabel}
        </text>
        <text
          transform={`translate(14, ${pad.top + plotH / 2}) rotate(-90)`}
          textAnchor="middle"
          fill="#4e5968"
          fontSize="11.5"
          fontWeight="600"
        >
          {yLabel}
        </text>

        {/* Reference line at 100% */}
        {refY != null && (
          <g>
            <line
              x1={pad.left}
              x2={W - pad.right}
              y1={yOf(refY)}
              y2={yOf(refY)}
              stroke="#141a21"
              strokeWidth="1.2"
              strokeDasharray="4,4"
              strokeOpacity="0.55"
            />
            <text x={W - pad.right - 4} y={yOf(refY) - 5} textAnchor="end" fill="#4e5968" fontSize="11" fontWeight="600">
              100% Ask Parity (Above = Bidding Wars)
            </text>
          </g>
        )}

        {/* Bubbles */}
        {points.map((pt) => {
          const cx = xOf(pt.x);
          const cy = yOf(pt.y);
          const r = 5 + Math.sqrt((pt.size || 1) / maxSize) * 12;
          const isHov = hovered?.id === pt.id;
          return (
            <g
              key={pt.id}
              style={{ cursor: onSelect ? 'pointer' : 'default' }}
              onMouseEnter={() => setHovered({ ...pt, cx, cy })}
              onMouseLeave={() => setHovered(null)}
              onClick={() => onSelect?.(pt.id)}
            >
              <circle
                cx={cx}
                cy={cy}
                r={isHov ? r + 2 : r}
                fill={pt.color || (pt.y >= 105 ? '#c84b31' : pt.y >= 100 ? '#b27016' : '#1b6b73')}
                fillOpacity={isHov ? 0.92 : 0.7}
                stroke={isHov ? '#141a21' : '#ffffff'}
                strokeWidth={isHov ? 2 : 1.2}
              />
              {(r >= 11 || isHov) && (
                <text
                  x={cx}
                  y={cy - r - 4}
                  textAnchor="middle"
                  fill="#141a21"
                  fontSize="10.5"
                  fontWeight={isHov ? '700' : '600'}
                  style={{ pointerEvents: 'none' }}
                >
                  {pt.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {hovered && (
        <div
          className="chart-tooltip"
          style={{
            top: Math.max(8, Math.min(H - 100, (hovered.cy / H) * height - 10)),
            left: hovered.cx > W * 0.6 ? undefined : `${(hovered.cx / W) * 100 + 3}%`,
            right: hovered.cx > W * 0.6 ? `${((W - hovered.cx) / W) * 100 + 3}%` : undefined,
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 4 }}>{hovered.label}</div>
          <div className="mono" style={{ fontSize: 11.5, color: '#e2e8f0' }}>
            Sale/List: <strong>{yFormat(hovered.y)}</strong>
          </div>
          <div className="mono" style={{ fontSize: 11.5, color: '#e2e8f0' }}>
            Days on Mkt: <strong>{xFormat(hovered.x)}</strong>
          </div>
          {hovered.meta && (
            <div style={{ fontSize: 11, color: '#cbd5e1', marginTop: 3 }}>{hovered.meta}</div>
          )}
        </div>
      )}
    </div>
  );
}
