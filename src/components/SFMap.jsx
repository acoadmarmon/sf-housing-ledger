import React, { useMemo, useState } from 'react';

/**
 * Interactive Regional Choropleth Map (pure SVG from GeoJSON).
 * Supports both San Francisco (DataSF polygons) and Lake Tahoe & Truckee
 * (Census ZCTA polygons + Lake Tahoe hydrography water overlay).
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

function collectCoords(geom, out) {
  if (!geom?.coordinates) return;
  const walk = (arr) => {
    if (typeof arr[0] === 'number' && typeof arr[1] === 'number') {
      out.push(arr);
    } else if (Array.isArray(arr)) {
      for (const c of arr) walk(c);
    }
  };
  walk(geom.coordinates);
}

export default function SFMap({
  geo,
  valuesBySlug = {}, // { slug: number | null }
  metric,
  selectedSlug,
  onSelect,
  market,
}) {
  const [hoverInfo, setHoverInfo] = useState(null);
  const isSf = !market || market.id === 'sf';

  const W = 580;
  const H = 500;
  const PAD = 18;

  const { landPaths, waterPaths, waterCenter, minVal, maxVal } = useMemo(() => {
    if (!geo?.features?.length) {
      return { landPaths: [], waterPaths: [], waterCenter: null, minVal: 0, maxVal: 1 };
    }

    let minLon, maxLon, minLat, maxLat;
    if (isSf) {
      // Crisp bounding box for San Francisco mainland + Treasure Island (skip Farallon Islands)
      minLon = -122.518;
      maxLon = -122.356;
      minLat = 37.705;
      maxLat = 37.835;
    } else {
      minLon = Infinity;
      maxLon = -Infinity;
      minLat = Infinity;
      maxLat = -Infinity;
      const pts = [];
      for (const feat of geo.features) collectCoords(feat.geometry, pts);
      for (const [lon, lat] of pts) {
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
      if (!Number.isFinite(minLon)) {
        minLon = -120.5;
        maxLon = -119.7;
        minLat = 38.7;
        maxLat = 39.6;
      }
    }

    const lonSpan = maxLon - minLon || 0.1;
    const latSpan = maxLat - minLat || 0.1;
    const midLat = (minLat + maxLat) / 2;
    const cosLat = Math.cos((midLat * Math.PI) / 180);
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
    const land = [];
    const water = [];
    const waterPts = [];

    geo.features.forEach((feat, idx) => {
      const props = feat.properties || {};
      const slug = props.slug || `feat-${idx}`;
      const d = geomToPath(feat.geometry);
      if (props.isWater) {
        water.push({ key: `${slug}-${idx}`, name: props.name || 'Water', d });
        collectCoords(feat.geometry, waterPts);
        return;
      }
      const val = valuesBySlug[slug];
      if (val !== null && val !== undefined && !Number.isNaN(val)) {
        vals.push(val);
      }
      land.push({
        key: `${slug}-${idx}`,
        slug,
        name: props.name || props.rawName || (market?.shortLabel || 'Region'),
        zip: props.zip || '',
        state: props.state || '',
        matched: Boolean(props.matched),
        d,
        val: val ?? null,
      });
    });

    let wCenter = null;
    if (waterPts.length) {
      let wMinLon = Infinity, wMaxLon = -Infinity, wMinLat = Infinity, wMaxLat = -Infinity;
      for (const [lon, lat] of waterPts) {
        if (lon < wMinLon) wMinLon = lon;
        if (lon > wMaxLon) wMaxLon = lon;
        if (lat < wMinLat) wMinLat = lat;
        if (lat > wMaxLat) wMaxLat = lat;
      }
      const [cx, cy] = project([(wMinLon + wMaxLon) / 2, (wMinLat + wMaxLat) / 2]);
      wCenter = { x: cx, y: cy };
    }

    vals.sort((a, b) => a - b);
    const upperQuantile = vals.length <= 25 ? 0.85 : 0.95;
    const p5 = vals.length ? vals[Math.floor(vals.length * 0.05)] : 0;
    const pHi = vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * upperQuantile))] : 1;
    const lo = p5 === pHi ? (vals[0] ?? 0) : p5;
    const hi = p5 === pHi ? (vals[vals.length - 1] ?? 1) : pHi;

    return { landPaths: land, waterPaths: water, waterCenter: wCenter, minVal: lo, maxVal: hi };
  }, [geo, valuesBySlug, isSf, market?.shortLabel]);

  const palette = metric?.palette || ['#f4efe6', '#ecd4bf', '#df9b7a', '#cf6746', '#9e2f1c'];
  const regionNoun = (market?.regionNoun || 'Neighborhood').toLowerCase();

  const handleMove = (e, item) => {
    const rect = e.currentTarget.closest('.sf-map-container').getBoundingClientRect();
    setHoverInfo({
      ...item,
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    });
  };

  return (
    <div className="sf-map-container" style={{ background: isSf ? '#edf2f4' : '#f3f1eb' }}>
      <svg viewBox={`0 0 ${W} ${H}`} className="sf-map-svg" role="img" aria-label={`${market?.shortLabel || 'Regional'} Map`}>
        {isSf && (
          <>
            <text x={W - 22} y={H - 22} textAnchor="end" fill="#9fb2bc" fontSize="11" fontWeight="600" letterSpacing="0.12em">
              SAN FRANCISCO BAY
            </text>
            <text x={22} y={32} textAnchor="start" fill="#9fb2bc" fontSize="11" fontWeight="600" letterSpacing="0.12em">
              PACIFIC OCEAN
            </text>
          </>
        )}

        {landPaths.map((item) => {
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

        {/* Alpine Lake Tahoe water overlay (outer shoreline halo + seamless interior fill) */}
        {waterPaths.length > 0 && (
          <g style={{ pointerEvents: 'none' }}>
            {waterPaths.map((wp) => (
              <path
                key={`${wp.key}-halo`}
                d={wp.d}
                fill="#c2dff0"
                stroke="#7aaed1"
                strokeWidth="2.0"
                strokeLinejoin="round"
              />
            ))}
            {waterPaths.map((wp) => (
              <path
                key={wp.key}
                d={wp.d}
                fill="#c2dff0"
                stroke="#c2dff0"
                strokeWidth="1.2"
                strokeLinejoin="round"
              />
            ))}
            {waterCenter && (
              <text
                x={waterCenter.x}
                y={waterCenter.y - 3}
                textAnchor="middle"
                fill="#245778"
                fontSize="8.8"
                fontWeight="700"
                letterSpacing="0.1em"
              >
                <tspan x={waterCenter.x} dy="0">LAKE</tspan>
                <tspan x={waterCenter.x} dy="11">TAHOE</tspan>
              </text>
            )}
          </g>
        )}
      </svg>

      {hoverInfo && (
        <div
          className="map-tooltip"
          style={{
            left: Math.min(hoverInfo.x + 14, 340),
            top: Math.max(8, hoverInfo.y - 12),
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 2 }}>
            {hoverInfo.name}
            {hoverInfo.zip ? ` (${hoverInfo.zip})` : ''}
          </div>
          <div className="mono" style={{ fontSize: 13, color: '#f8fafc' }}>
            {hoverInfo.val !== null ? metric?.formatFull(hoverInfo.val) : 'Insufficient recent sales'}
          </div>
          <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>
            {hoverInfo.matched ? `Click to inspect ${regionNoun} history` : 'Non-residential area'}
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
