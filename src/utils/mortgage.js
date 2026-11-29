/**
 * Frontend Mortgage, Effective Price & Formatting Utilities
 */

export const DEFAULT_ASSUMPTIONS = {
  downPaymentPct: 20,
  loanTermYears: 30,
  baselineRatePct: 4.0,
  propertyTaxPct: 1.18,
  insuranceAnnualPct: 0.35,
  condoHoaMonthly: 650,
  sfrHoaMonthly: 0,
  buyerClosingCostPct: 2.2,
};

export function monthlyPaymentFactor(annualRatePct, termYears = 30) {
  const n = termYears * 12;
  const r = annualRatePct / 100 / 12;
  if (r <= 0) return 1 / n;
  const pow = Math.pow(1 + r, n);
  return (r * pow) / (pow - 1);
}

export function calcMonthlyPI(price, annualRatePct, downPaymentPct = 20, termYears = 30) {
  if (!price || price <= 0 || !annualRatePct) return null;
  const principal = price * (1 - downPaymentPct / 100);
  return Math.round(principal * monthlyPaymentFactor(annualRatePct, termYears));
}

export function calcMonthlyPITI(price, annualRatePct, propertyType, assumptions = DEFAULT_ASSUMPTIONS) {
  if (!price || price <= 0 || !annualRatePct) return null;
  const cfg = { ...DEFAULT_ASSUMPTIONS, ...assumptions };
  const pi = calcMonthlyPI(price, annualRatePct, cfg.downPaymentPct, cfg.loanTermYears);
  const tax = Math.round((price * (cfg.propertyTaxPct / 100)) / 12);
  const insurance = Math.round((price * (cfg.insuranceAnnualPct / 100)) / 12);
  const isCondo = String(propertyType || '').includes('Condo') || String(propertyType || '').includes('Townhouse');
  const hoa = isCondo ? cfg.condoHoaMonthly : cfg.sfrHoaMonthly;
  return {
    pi,
    tax,
    insurance,
    hoa,
    total: pi + tax + insurance + hoa,
  };
}

export function calcRateNormalizedPrice(price, actualRatePct, assumptions = DEFAULT_ASSUMPTIONS) {
  if (!price || price <= 0 || !actualRatePct) return null;
  const cfg = { ...DEFAULT_ASSUMPTIONS, ...assumptions };
  const actualFactor = monthlyPaymentFactor(actualRatePct, cfg.loanTermYears);
  const baselineFactor = monthlyPaymentFactor(cfg.baselineRatePct, cfg.loanTermYears);
  const dpFrac = cfg.downPaymentPct / 100;
  const loanFrac = 1 - dpFrac;
  return Math.round(price * dpFrac + price * loanFrac * (actualFactor / baselineFactor));
}

export function fmtCurrency(val, compact = false) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
  const n = Number(val);
  if (compact) {
    if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
    if (Math.abs(n) >= 1_000) return `$${Math.round(n / 1_000)}K`;
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(n);
}

export function fmtPct(val, showSign = false, decimals = 1) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
  const n = Number(val);
  const sign = showSign && n > 0 ? '+' : '';
  return `${sign}${n.toFixed(decimals)}%`;
}

export function fmtNumber(val, decimals = 0) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
  return new Intl.NumberFormat('en-US', {
    maximumFractionDigits: decimals,
    minimumFractionDigits: decimals,
  }).format(Number(val));
}

export function fmtMonth(isoDate) {
  if (!isoDate) return '';
  const [y, m] = isoDate.split('-');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[Number(m) - 1] || m} ${y}`;
}

export function fmtMonthShort(isoDate) {
  if (!isoDate) return '';
  const [y, m] = isoDate.split('-');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[Number(m) - 1] || m} '${String(y).slice(2)}`;
}
