/**
 * Multi-Market Unified Data Client (Static GitHub Pages + Local Dev)
 * Loads isolated market datasets from `./data/...` per market registry config
 * and caches per-region detail JSONs keyed by `${marketId}:${slug}`.
 */

import { MARKETS } from '../registry/markets';

const BASE = (import.meta.env.BASE_URL || './').replace(/\/?$/, '/');
const assetUrl = (rel) => `${BASE}${rel.replace(/^\/+/, '')}`;

const detailCache = new Map();

async function fetchJson(relPath) {
  const resp = await fetch(assetUrl(relPath), { cache: 'no-cache' });
  if (!resp.ok) {
    throw new Error(`Failed to load ${relPath} (HTTP ${resp.status})`);
  }
  return resp.json();
}

function getMarketFiles(marketId = 'sf') {
  return (MARKETS[marketId] || MARKETS.sf).files;
}

export async function loadSummary(marketId = 'sf') {
  return fetchJson(getMarketFiles(marketId).summary);
}

export async function loadNeighborhoodsIndex(marketId = 'sf') {
  return fetchJson(getMarketFiles(marketId).index);
}

export async function loadGeo(marketId = 'sf') {
  return fetchJson(getMarketFiles(marketId).geo);
}

export async function loadLiveListingsDb(marketId = 'sf') {
  return fetchJson(getMarketFiles(marketId).live);
}

export async function loadNeighborhoodDetail(slug, marketId = 'sf') {
  if (!slug) return null;
  const key = `${marketId}:${slug}`;
  if (detailCache.has(key)) return detailCache.get(key);
  const dir = getMarketFiles(marketId).nhoodDir;
  const data = await fetchJson(`${dir}/${encodeURIComponent(slug)}.json`);
  detailCache.set(key, data);
  return data;
}

export async function loadNeighborhoodBatch(slugs = [], marketId = 'sf') {
  const unique = [...new Set(slugs.filter(Boolean))];
  const results = await Promise.all(
    unique.map((s) => loadNeighborhoodDetail(s, marketId).catch(() => null))
  );
  return results.filter(Boolean);
}
