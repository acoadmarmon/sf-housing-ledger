/**
 * Unified Data Client (Static GitHub Pages + Local Dev)
 * Reads directly from `./data/*.json` exported by scripts/build_dataset.py & scripts/daily_sync.py.
 * Caches per-neighborhood JSON files in memory for instant repeat switching.
 */

const BASE = (import.meta.env.BASE_URL || './').replace(/\/?$/, '/');
const dataUrl = (rel) => `${BASE}data/${rel}`;

const nhoodCache = new Map();

async function fetchJson(relPath) {
  const resp = await fetch(dataUrl(relPath), { cache: 'no-cache' });
  if (!resp.ok) {
    throw new Error(`Failed to load ${relPath} (HTTP ${resp.status})`);
  }
  return resp.json();
}

export async function loadSummary() {
  return fetchJson('sf_summary.json');
}

export async function loadNeighborhoodsIndex() {
  return fetchJson('sf_neighborhoods_index.json');
}

export async function loadGeo() {
  return fetchJson('sf_geo.json');
}

export async function loadLiveListingsDb() {
  return fetchJson('live_listings.json');
}

export async function loadNeighborhoodDetail(slug) {
  if (!slug) return null;
  if (nhoodCache.has(slug)) return nhoodCache.get(slug);
  const data = await fetchJson(`nhoods/${encodeURIComponent(slug)}.json`);
  nhoodCache.set(slug, data);
  return data;
}

export async function loadNeighborhoodBatch(slugs = []) {
  const unique = [...new Set(slugs.filter(Boolean))];
  const results = await Promise.all(
    unique.map((s) => loadNeighborhoodDetail(s).catch(() => null))
  );
  return results.filter(Boolean);
}
