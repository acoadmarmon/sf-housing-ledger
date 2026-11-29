/**
 * Declarative Metric Registry
 * ---------------------------
 * Extend the dashboard with any new housing metric by adding a single definition here.
 * Every map choropleth, time-series chart, and leaderboard consumes this registry.
 */

import { fmtCurrency, fmtNumber, fmtPct, calcMonthlyPITI, calcRateNormalizedPrice } from '../utils/mortgage';

export const PROPERTY_TYPES = [
  { id: 'All Residential', short: 'All Types' },
  { id: 'Single Family Residential', short: 'Single Family' },
  { id: 'Condo/Co-op', short: 'Condo / Co-op' },
  { id: 'Townhouse', short: 'Townhouse' },
  { id: 'Multi-Family (2-4 Units)', short: 'Multi-Family (2–4)' },
];

export const TIME_HORIZONS = [
  { id: '2Y', label: '2Y', months: 24 },
  { id: '5Y', label: '5Y', months: 60 },
  { id: '10Y', label: '10Y', months: 120 },
  { id: 'MAX', label: 'All (2012+)', months: 999 },
];

export const SERIES_COLORS = [
  '#c84b31',
  '#1b6b73',
  '#32547d',
  '#b27016',
  '#2b6e4e',
  '#7c4d6b',
];

export const METRICS = {
  medianSalePrice: {
    id: 'medianSalePrice',
    label: 'Median Closing Price',
    shortLabel: 'Closing Price',
    group: 'Prices',
    unit: '$',
    format: (v) => fmtCurrency(v, true),
    formatFull: (v) => fmtCurrency(v, false),
    accessor: (pt) => pt?.medianSalePrice ?? null,
    palette: ['#f4efe6', '#ecd4bf', '#df9b7a', '#cf6746', '#9e2f1c'],
    description: 'Redfin rolling 3-month median closed sale price.',
  },
  salePriceYoy: {
    id: 'salePriceYoy',
    label: 'Price Change (YoY %)',
    shortLabel: 'Price YoY %',
    group: 'Prices',
    unit: '%',
    format: (v) => fmtPct(v, true, 1),
    formatFull: (v) => fmtPct(v, true, 1),
    accessor: (pt) => pt?.salePriceYoy ?? null,
    palette: ['#1b6b73', '#78b0b3', '#efeae0', '#e19070', '#b42318'],
    description: 'Year-over-year percentage change in median closed sale price.',
  },
  saleToList: {
    id: 'saleToList',
    label: 'Sale-to-List Ratio',
    shortLabel: 'Sale / List %',
    group: 'Bidding',
    unit: '%',
    format: (v) => fmtPct(v, false, 1),
    formatFull: (v) => fmtPct(v, false, 1),
    accessor: (pt) => pt?.saleToList ?? null,
    palette: ['#2b6e4e', '#8bbca2', '#efeae0', '#e08d6c', '#b42318'],
    description: 'Average closing price divided by final listing price (>100% means over-asking bidding wars).',
  },
  pctAboveList: {
    id: 'pctAboveList',
    label: 'Share Sold Above List',
    shortLabel: '% Over Ask',
    group: 'Bidding',
    unit: '%',
    format: (v) => fmtPct(v, false, 0),
    formatFull: (v) => fmtPct(v, false, 1),
    accessor: (pt) => pt?.pctAboveList ?? null,
    palette: ['#e9f1ee', '#b6d4c7', '#e9c89b', '#dc7e58', '#a82c1a'],
    description: 'Percentage of homes closing strictly above their original listing price.',
  },
  effectiveMonthly: {
    id: 'effectiveMonthly',
    label: 'Effective Monthly Payment',
    shortLabel: 'Monthly PITI',
    group: 'Affordability',
    unit: '$/mo',
    format: (v) => (v != null ? `${fmtCurrency(v, false)}/mo` : '—'),
    formatFull: (v) => (v != null ? `${fmtCurrency(v, false)}/mo` : '—'),
    accessor: (pt, ctx) => {
      if (!pt?.medianSalePrice) return null;
      const rate = pt.mortgageRate || ctx?.latestRate || 7.21;
      const piti = calcMonthlyPITI(pt.medianSalePrice, rate, ctx?.propertyType, ctx?.assumptions);
      return piti?.total ?? null;
    },
    palette: ['#edf4f4', '#b4d2d4', '#e3b888', '#d46d49', '#992818'],
    description: 'Estimated monthly P&I + SF property tax + insurance + HOA at prevailing mortgage rates.',
  },
  rateNormalizedPrice: {
    id: 'rateNormalizedPrice',
    label: 'Rate-Normalized Effective Price',
    shortLabel: 'Rate-Adj. Price',
    group: 'Affordability',
    unit: '$',
    format: (v) => fmtCurrency(v, true),
    formatFull: (v) => fmtCurrency(v, false),
    accessor: (pt, ctx) => {
      if (!pt?.medianSalePrice) return null;
      const rate = pt.mortgageRate || ctx?.latestRate || 7.21;
      return calcRateNormalizedPrice(pt.medianSalePrice, rate, ctx?.assumptions);
    },
    palette: ['#f2ede4', '#e6c9ab', '#db8f6c', '#c84b31', '#882012'],
    description: 'Equivalent home price at your baseline mortgage rate that yields the same monthly P&I payment.',
  },
  medianListPrice: {
    id: 'medianListPrice',
    label: 'Median Listing Price',
    shortLabel: 'List Price',
    group: 'Prices',
    unit: '$',
    format: (v) => fmtCurrency(v, true),
    formatFull: (v) => fmtCurrency(v, false),
    accessor: (pt) => pt?.medianListPrice ?? null,
    palette: ['#f4efe6', '#e9d3b8', '#db9a74', '#c55f3f', '#8e2816'],
    description: 'Redfin median new listing asking price.',
  },
  salePpsf: {
    id: 'salePpsf',
    label: 'Closing Price / Sq.Ft.',
    shortLabel: 'Sale $/SqFt',
    group: 'Prices',
    unit: '$/sf',
    format: (v) => (v != null ? `$${Math.round(v).toLocaleString()}/sf` : '—'),
    formatFull: (v) => (v != null ? `$${Math.round(v).toLocaleString()}/sqft` : '—'),
    accessor: (pt) => pt?.salePpsf ?? null,
    palette: ['#f2f0ea', '#d5dfc8', '#89b4a8', '#2a7b84', '#164652'],
    description: 'Median closed sale price per square foot.',
  },
  homesSold: {
    id: 'homesSold',
    label: 'Sales Volume (3M)',
    shortLabel: 'Homes Sold',
    group: 'Volume',
    unit: 'homes',
    format: (v) => fmtNumber(v, 0),
    formatFull: (v) => `${fmtNumber(v, 0)} homes`,
    accessor: (pt) => pt?.homesSold ?? null,
    palette: ['#edf2f6', '#c1d6e5', '#7da7c7', '#3f76a3', '#1f4469'],
    description: 'Number of closed sales in the rolling 3-month period.',
  },
  activeListings: {
    id: 'activeListings',
    label: 'Active Listings',
    shortLabel: 'Active Supply',
    group: 'Volume',
    unit: 'listings',
    format: (v) => fmtNumber(v, 0),
    formatFull: (v) => `${fmtNumber(v, 0)} listings`,
    accessor: (pt) => pt?.activeListings ?? null,
    palette: ['#edf4f0', '#bddac9', '#7bb396', '#3d8665', '#1d513b'],
    description: 'Total active listings during the period.',
  },
  turnoverRate: {
    id: 'turnoverRate',
    label: 'Absorption / Turnover Rate',
    shortLabel: 'Turnover %',
    group: 'Velocity',
    unit: '%',
    format: (v) => fmtPct(v, false, 1),
    formatFull: (v) => fmtPct(v, false, 1),
    accessor: (pt) => pt?.turnoverRate ?? null,
    palette: ['#edf4f4', '#b8d7d9', '#e8be8b', '#da7852', '#a82a19'],
    description: 'Homes Sold divided by Active Listings (higher = faster market clearing & absorption).',
  },
  medianDom: {
    id: 'medianDom',
    label: 'Median Days on Market',
    shortLabel: 'Days on Mkt',
    group: 'Velocity',
    unit: 'days',
    format: (v) => (v != null ? `${Math.round(v)}d` : '—'),
    formatFull: (v) => (v != null ? `${Math.round(v)} days` : '—'),
    accessor: (pt) => pt?.medianDom ?? null,
    palette: ['#b42318', '#e18e6b', '#efeae0', '#84b4b6', '#1b6b73'],
    description: 'Median days from listing date to pending/off-market contract.',
  },
  monthsOfSupply: {
    id: 'monthsOfSupply',
    label: 'Months of Supply',
    shortLabel: 'Months Supply',
    group: 'Velocity',
    unit: 'mo',
    format: (v) => (v != null ? `${Number(v).toFixed(1)} mo` : '—'),
    formatFull: (v) => (v != null ? `${Number(v).toFixed(1)} months` : '—'),
    accessor: (pt) => pt?.monthsOfSupply ?? null,
    palette: ['#b42318', '#e18e6b', '#efeae0', '#84b4b6', '#1b6b73'],
    description: 'Months required to clear current inventory at the current sales pace (<3 mo = strong seller market).',
  },
};

export const METRIC_LIST = Object.values(METRICS);
