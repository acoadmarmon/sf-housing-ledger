import React, { useMemo, useState } from 'react';

/**
 * Interactive San Francisco Neighborhood Choropleth Map (pure SVG from DataSF GeoJSON).
 * Zero external map-tile dependencies — crisp, instant, responsive.
 */
function interpolateColor(t, palette) {
  const clamped = Math.max(0, Math.min(1, t));
  const scaled = clamped * (palette.length - 1);
  const idx = Math.floor(scaled);
  const frac = scaled - idx;
  const c1 = palette[idx];
  const c2 = palette[Math.min(palette.length - 1, idx + 1)];
  const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const [r1, g1, b1] = hex(c1);
  const [r2, g2, b2] = hex(c2);
  const r = Math.round(r1 + (r2 - r1) * frac);
  const g = Math.round(g1 + (g2 - g1) * frac);
  const b = Math.round(b1 + (b2 - b1) * frac);
  return `rgb(${r}, ${g}, ${b})`;
}

export default function SFMap({
  geo,
  valuesBySlug = {}, // { slug: number | null }
  metric,
  selectedSlug,
  onSelect,
}) {
  const [hoverInfo, setHoverInfo] = useState(null);

  const W = 580;
  const H = 500;
  const PAD = 18;

  const { paths, minVal, maxVal } = useMemo(() => {
    if (!geo?.features?.length) return { paths: [], minVal: 0, maxVal: 1 };

    // Bounding box for San Francisco mainland + Treasure Island (skip Farallon Islands if any)
    let minLon = -122.518;
    let maxLon = -122.356;
    let minLat = 37.705;
    let maxLat = 37.835;

    const lonSpan = maxLon - minLon;
    const latSpan = maxLat - minLat;
    // Correct for cos(37.77 deg) aspect ratio
    const cosLat = Math.cos((37.77 * Math.PI) / 180);
    const scaleX = (W - PAD * 2) / (lonSpan * cosLat);
    const scaleY = (H - PAD * 2) / latSpan;
    const scale = Math.min(scaleX, scaleY);
    const offsetX = (W - lonSpan * cosLat * scale) / 2;
    const offsetY = (H - latSpan * scale) / 2;

    const project = ([lon, lat]) => {
      const x = offsetX + (lon - minLon) * cosLat * scale;
      const y = H - offsetY - (lat - minLat) * scale;
      return [x, y];
    };

    const ringToPath = (ring) =>
      ring
        .map((pt, i) => {
          const [x, y] = project(pt);
          return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join('') + 'Z';

    const geomToPath = (geom) => {
      if (!geom) return '';
      if (geom.type === 'Polygon') {
        return geom.coordinates.map(ringToPath).join(' ');
      }
      if (geom.type === 'MultiPolygon') {
        return geom.coordinates.map((poly) => poly.map(ringToPath).join(' ')).join(' ');
      }
      return '';
    };

    const vals = [];
    const built = geo.features.map((feat, idx) => {
      const props = feat.properties || {};
      const slug = props.slug || `feat-${idx}`;
      const val = valuesBySlug[slug];
      if (val !== null && val !== undefined && !Number.isNaN(val)) {
        vals.push(val);
      }
      return {
        key: `${slug}-${idx}`,
        slug,
        name: props.name || props.rawName || 'San Francisco',
        matched: Boolean(props.matched),
        d: geomToPath(feat.geometry),
        val: val ?? null,
      };
    });

    // Use 5th / 95th percentile clamping for crisp visual contrast without single-outlier washout
    vals.sort((a, b) => a - b);
    const p5 = vals.length ? vals[Math.floor(vals.length * 0.05)] : 0;
    const p95 = vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.95))] : 1;
    const lo = p5 === p95 ? (vals[0] ?? 0) : p5;
    const hi = p5 === p95 ? (vals[vals.length - 1] ?? 1) : p95;

    return { paths: built, minVal: lo, maxVal: hi };
  }, [geo, valuesBySlug]);

  const palette = metric?.palette || ['#f4efe6', '#ecd4bf', '#df9b7a', '#cf6746', '#9e2f1c'];

  const handleMove = (e, item) => {
    const rect = e.currentTarget.closest('.sf-map-container').getBoundingClientRect();
    setHoverInfo({
      ...item,
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    });
  };

  return (
    <div className="sf-map-container">
      <svg viewBox={`0 0 ${W} ${H}`} className="sf-map-svg" role="img" aria-label="San Francisco Neighborhoods Map">
        {/* Subtle water label */}
        <text x={W - 22} y={H - 22} textAnchor="end" fill="#9fb2bc" fontSize="11" fontWeight="600" letterSpacing="0.12em">
          SAN FRANCISCO BAY
        </text>
        <text x={22} y={32} textAnchor="start" fill="#9fb2bc" fontSize="11" fontWeight="600" letterSpacing="0.12em">
          PACIFIC OCEAN
        </text>

        {paths.map((item) => {
          const hasData = item.val !== null && item.val !== undefined;
          const t = hasData ? (item.val - minVal) / (maxVal - minVal || 1) : 0;
          const fill = hasData ? interpolateColor(t, palette) : '#e2dfd7';
          const isSelected = selectedSlug && item.slug === selectedSlug;
          return (
            <path
              key={item.key}
              d={item.d}
              fill={fill}
              className={`sf-map-poly ${isSelected ? 'selected' : ''}`}
              onMouseMove={(e) => handleMove(e, item)}
              onMouseLeave={() => setHoverInfo(null)}
              onClick={() => item.matched && onSelect?.(item.slug)}
            />
          );
        })}
      </svg>

      {hoverInfo && (
        <div
          className="map-tooltip"
          style={{
            left: Math.min(hoverInfo.x + 14, 340),
            top: Math.max(8, hoverInfo.y - 12),
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 2 }}>{hoverInfo.name}</div>
          <div className="mono" style={{ fontSize: 13, color: '#f8fafc' }}>
            {hoverInfo.val !== null ? metric?.formatFull(hoverInfo.val) : 'Insufficient recent sales'}
          </div>
          <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
            {hoverInfo.matched ? 'Click to inspect neighborhood history' : 'Park / non-residential area'}
          </div>
        </div>
      )}

      <div className="map-legend">
        <span className="mono">{metric?.format(minVal)}</span>
        <div
          className="legend-bar"
          style={{
            background: `linear-gradient(90deg, ${palette.join(', ')})`,
          }}
        />
        <span className="mono">{metric?.format(maxVal)}</span>
        <span style={{ color: 'var(--ink-muted)', marginLeft: 8 }}>Gray = no sales</span>
      </div>
    </div>
  );
}
