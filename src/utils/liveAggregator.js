/**
 * Aggregates live RentCast SQLite listings into neighborhood / citywide medians
 * so every historical line graph can bridge seamlessly across the Historical -> Live crossover.
 */

export function medianOf(nums) {
  const valid = nums
    .filter((v) => v !== null && v !== undefined && !Number.isNaN(Number(v)))
    .map(Number)
    .sort((a, b) => a - b);
  if (!valid.length) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 1 ? valid[mid] : (valid[mid - 1] + valid[mid]) / 2;
}

/**
 * Compute live aggregate snapshot for a subset of modeled live listings.
 */
export function aggregateLiveListings(modeledListings = [], { propertyType = 'All Residential', slug = null, liveDate = null, mortgageRate = null } = {}) {
  const matched = modeledListings.filter((l) => {
    if (propertyType !== 'All Residential' && l.propertyType !== propertyType) return false;
    if (slug && slug !== 'SF_CITY' && l.matchedSlug !== slug) return false;
    return true;
  });

  if (!matched.length) return null;

  const date = liveDate || matched[0].lastSeenAt || new Date().toISOString().slice(0, 10);
  return {
    date,
    isLive: true,
    count: matched.length,
    medianListPrice: Math.round(medianOf(matched.map((l) => l.listPrice)) || 0) || null,
    medianSalePrice: Math.round(medianOf(matched.map((l) => l.likelyClosingPrice)) || 0) || null,
    salePpsf: medianOf(matched.map((l) => l.likelyClosePpsf)),
    listPpsf: medianOf(matched.map((l) => l.listingPpsf)),
    medianDom: medianOf(matched.map((l) => l.dom)),
    activeListings: matched.length,
    pitiTotal: Math.round(medianOf(matched.map((l) => l.monthlyAtClose?.total)) || 0) || null,
    pitiPi: Math.round(medianOf(matched.map((l) => l.monthlyAtClose?.pi)) || 0) || null,
    rateNorm: Math.round(medianOf(matched.map((l) => l.rateNormalizedClose)) || 0) || null,
    mortgageRate: mortgageRate ?? null,
    listings: matched,
  };
}

/**
 * Append a live aggregate point onto a historical { date, value } array if valid.
 */
export function appendLivePoint(histPoints = [], liveDate, liveValue) {
  if (!liveDate || liveValue === null || liveValue === undefined || Number.isNaN(Number(liveValue))) {
    return histPoints;
  }
  // Ensure liveDate sorts strictly after the last historical date
  const lastHist = histPoints.length ? histPoints[histPoints.length - 1].date : '';
  const safeDate = liveDate > lastHist ? liveDate : `${lastHist.slice(0, 7)}-32`;
  return [...histPoints, { date: safeDate, value: Number(liveValue), isLive: true }];
}

/**
 * Evenly sample up to `maxCount` listings across the price distribution
 * while always prioritizing any listings from `prioritySlug`.
 */
export function sampleEvenly(listings = [], maxCount = 80, prioritySlug = null) {
  if (!listings.length || listings.length <= maxCount) return listings;
  const prioritized = prioritySlug ? listings.filter((l) => l.matchedSlug === prioritySlug) : [];
  const prioIds = new Set(prioritized.map((l) => l.id));
  const rest = listings
    .filter((l) => !prioIds.has(l.id))
    .sort((a, b) => (a.listPrice || 0) - (b.listPrice || 0));

  const remainingSlots = Math.max(0, maxCount - prioritized.length);
  if (!remainingSlots) return prioritized.slice(0, maxCount);
  if (rest.length <= remainingSlots) return [...rest, ...prioritized];

  const sampled = [];
  const step = (rest.length - 1) / Math.max(1, remainingSlots - 1);
  for (let i = 0; i < remainingSlots; i++) {
    sampled.push(rest[Math.round(i * step)]);
  }
  return [...sampled, ...prioritized];
}

