/**
 * Shared mortgage & San Francisco closing-cost financial engine.
 * Used both on the backend (enriching live listings) and mirrored on the frontend.
 */

export const DEFAULT_MORTGAGE_ASSUMPTIONS = {
  downPaymentPct: 20,       // %
  loanTermYears: 30,        // 30 or 15
  baselineRatePct: 4.0,     // Baseline rate for rate-normalized effective price
  propertyTaxPct: 1.18,     // San Francisco effective property tax rate (~1.18%)
  insuranceAnnualPct: 0.35, // Annual homeowners insurance (% of value)
  condoHoaMonthly: 650,     // Default monthly HOA for Condo/Co-op & Townhouse
  sfrHoaMonthly: 0,         // Default monthly HOA for Single Family
  buyerClosingCostPct: 2.2, // Escrow, title, lender fees, prepaids (~2.0-2.5% in SF)
};

/**
 * Standard monthly principal & interest payment factor per $1 of loan principal.
 */
export function monthlyPaymentFactor(annualRatePct, termYears = 30) {
  const n = termYears * 12;
  const r = annualRatePct / 100 / 12;
  if (r <= 0) return 1 / n;
  const pow = Math.pow(1 + r, n);
  return (r * pow) / (pow - 1);
}

/**
 * Monthly P&I for a given purchase price, mortgage rate, down payment %, and term.
 */
export function calcMonthlyPI(price, annualRatePct, downPaymentPct = 20, termYears = 30) {
  if (!price || price <= 0) return 0;
  const principal = price * (1 - downPaymentPct / 100);
  return principal * monthlyPaymentFactor(annualRatePct, termYears);
}

/**
 * Full monthly carrying cost: Principal & Interest + SF Property Tax + Insurance + HOA.
 */
export function calcMonthlyPITI(price, annualRatePct, options = {}) {
  const cfg = { ...DEFAULT_MORTGAGE_ASSUMPTIONS, ...options };
  if (!price || price <= 0) {
    return { pi: 0, tax: 0, insurance: 0, hoa: 0, total: 0 };
  }
  const pi = calcMonthlyPI(price, annualRatePct, cfg.downPaymentPct, cfg.loanTermYears);
  const tax = (price * (cfg.propertyTaxPct / 100)) / 12;
  const insurance = (price * (cfg.insuranceAnnualPct / 100)) / 12;
  const hoa = cfg.hoaMonthly !== undefined ? cfg.hoaMonthly : 0;
  return {
    pi: Math.round(pi),
    tax: Math.round(tax),
    insurance: Math.round(insurance),
    hoa: Math.round(hoa),
    total: Math.round(pi + tax + insurance + hoa),
  };
}

/**
 * Rate-Normalized Effective Price:
 * Given a home sold at `price` when mortgage rates were `actualRatePct`,
 * what purchase price at `baselineRatePct` would yield the EXACT same monthly P&I payment?
 *
 * Example: $1.66M at 7.21% has the same monthly P&I as ~$2.37M at 4.00%.
 * This reveals true financing-adjusted affordability across rate cycles.
 */
export function calcRateNormalizedPrice(
  price,
  actualRatePct,
  baselineRatePct = 4.0,
  downPaymentPct = 20,
  termYears = 30
) {
  if (!price || price <= 0 || !actualRatePct) return null;
  const actualFactor = monthlyPaymentFactor(actualRatePct, termYears);
  const baselineFactor = monthlyPaymentFactor(baselineRatePct, termYears);
  // Down payment portion stays nominal; financed portion scales by payment factor ratio
  const dpFrac = downPaymentPct / 100;
  const loanFrac = 1 - dpFrac;
  const equivalentLoan = price * loanFrac * (actualFactor / baselineFactor);
  return Math.round(price * dpFrac + equivalentLoan);
}

/**
 * San Francisco Documentary Transfer Tax schedule (tiered by sale price).
 * Traditionally paid by seller in SF, but important for transaction awareness & negotiation.
 */
export function calcSfTransferTax(price) {
  if (!price || price <= 0) return 0;
  let ratePer1000 = 5.0; // <= $250k
  if (price > 25000000) ratePer1000 = 60.0;
  else if (price > 10000000) ratePer1000 = 55.0;
  else if (price > 5000000) ratePer1000 = 22.5;
  else if (price > 1000000) ratePer1000 = 7.5;
  else if (price > 250000) ratePer1000 = 6.8;
  return Math.round((price / 1000) * ratePer1000);
}

/**
 * Estimate a live listing's likely closing price, cash to close, monthly payment,
 * and comparison against its neighborhood's historical closing price trends.
 */
export function modelListingClosing(listing, neighborhoodData, cityFallback, mortgageRatePct, assumptions = {}) {
  const cfg = { ...DEFAULT_MORTGAGE_ASSUMPTIONS, ...assumptions };
  const listPrice = Number(listing.listPrice) || 0;
  const propType = listing.propertyType || 'Single Family Residential';

  // Select best historical sale-to-list benchmark: neighborhood × propertyType -> neighborhood All -> city × propertyType
  const typeSeries = neighborhoodData?.byType?.[propType];
  const allSeries = neighborhoodData?.byType?.['All Residential'];
  const cityTypeSeries = cityFallback?.byType?.[propType] || cityFallback?.byType?.['All Residential'];

  const latestType = typeSeries?.latest;
  const latestAll = allSeries?.latest;
  const latestCity = cityTypeSeries?.latest;

  const useTrailingType =
    latestType && (latestType.homesSold == null || latestType.homesSold < 8) && latestType.trailing12mSaleToList;
  const typeStl = useTrailingType ? latestType.trailing12mSaleToList : latestType?.saleToList;

  const rawRatio =
    listing.overrideSaleToListPct ||
    typeStl ||
    latestAll?.trailing12mSaleToList ||
    latestAll?.saleToList ||
    latestCity?.saleToList ||
    104.0;

  const benchmarkSource = listing.overrideSaleToListPct
    ? 'Custom Override'
    : useTrailingType
    ? `${neighborhoodData.name} (${propType}, 12M median)`
    : latestType?.saleToList
    ? `${neighborhoodData.name} (${propType})`
    : latestAll?.saleToList
    ? `${neighborhoodData.name} (All Types)`
    : `SF Citywide (${propType})`;

  const likelyClosingPrice = Math.round(listPrice * (rawRatio / 100));
  const expectedOverAsk = likelyClosingPrice - listPrice;
  const expectedOverAskPct = listPrice > 0 ? ((likelyClosingPrice / listPrice - 1) * 100) : 0;

  const buyerClosingCosts = Math.round(likelyClosingPrice * (cfg.buyerClosingCostPct / 100));
  const downPaymentDollars = Math.round(likelyClosingPrice * (cfg.downPaymentPct / 100));
  const totalCashToClose = downPaymentDollars + buyerClosingCosts;
  const sfTransferTax = calcSfTransferTax(likelyClosingPrice);

  const defaultHoa = propType.includes('Condo') || propType.includes('Townhouse')
    ? cfg.condoHoaMonthly
    : cfg.sfrHoaMonthly;
  const hoaMonthly = listing.hoaMonthly !== undefined && listing.hoaMonthly !== null
    ? Number(listing.hoaMonthly)
    : defaultHoa;

  const monthlyAtClose = calcMonthlyPITI(likelyClosingPrice, mortgageRatePct, {
    ...cfg,
    hoaMonthly,
  });
  const monthlyAtList = calcMonthlyPITI(listPrice, mortgageRatePct, {
    ...cfg,
    hoaMonthly,
  });

  const rateNormalizedClose = calcRateNormalizedPrice(
    likelyClosingPrice,
    mortgageRatePct,
    cfg.baselineRatePct,
    cfg.downPaymentPct,
    cfg.loanTermYears
  );

  // Compare against neighborhood historical closing median
  const nhoodMedianSale = latestType?.medianSalePrice || latestAll?.medianSalePrice || latestCity?.medianSalePrice || null;
  const nhoodMedianPpsf = latestType?.salePpsf || latestAll?.salePpsf || latestCity?.salePpsf || null;
  const vsNhoodMedianPct = nhoodMedianSale ? Number((((likelyClosingPrice / nhoodMedianSale) - 1) * 100).toFixed(1)) : null;

  const listingPpsf = listing.sqft > 0 ? Math.round(listPrice / listing.sqft) : null;
  const likelyClosePpsf = listing.sqft > 0 ? Math.round(likelyClosingPrice / listing.sqft) : null;
  const vsNhoodPpsfPct = nhoodMedianPpsf && likelyClosePpsf
    ? Number((((likelyClosePpsf / nhoodMedianPpsf) - 1) * 100).toFixed(1))
    : null;

  // Determine pricing signal
  let signal = 'Market Rate';
  if (vsNhoodPpsfPct !== null) {
    if (vsNhoodPpsfPct <= -8) signal = 'Below Comp $/SqFt';
    else if (vsNhoodPpsfPct >= 10) signal = 'Premium Pricing';
  } else if (vsNhoodMedianPct !== null) {
    if (vsNhoodMedianPct <= -10) signal = 'Value Entry';
    else if (vsNhoodMedianPct >= 15) signal = 'Above Median';
  }

  return {
    ...listing,
    hoaMonthly,
    benchmarkSource,
    saleToListRatioPct: Number(rawRatio.toFixed(1)),
    shareAboveListPct: latestType?.pctAboveList ?? latestAll?.pctAboveList ?? latestCity?.pctAboveList ?? null,
    nhoodMedianDom: latestType?.medianDom ?? latestAll?.medianDom ?? latestCity?.medianDom ?? null,
    likelyClosingPrice,
    expectedOverAsk,
    expectedOverAskPct: Number(expectedOverAskPct.toFixed(1)),
    buyerClosingCosts,
    downPaymentDollars,
    totalCashToClose,
    sfTransferTax,
    monthlyAtList,
    monthlyAtClose,
    rateNormalizedClose,
    nhoodMedianSale,
    nhoodMedianPpsf,
    listingPpsf,
    likelyClosePpsf,
    vsNhoodMedianPct,
    vsNhoodPpsfPct,
    signal,
  };
}
