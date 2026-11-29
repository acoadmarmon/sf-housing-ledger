/**
 * Extensible View Registry
 * ------------------------
 * Register new analytical tabs/modules here. The App shell automatically renders
 * navigation tabs and injects shared filters (propertyType, horizonMonths, assumptions).
 */

import { Map, TrendingUp, Scale, Percent, Home } from 'lucide-react';
import OverviewView from '../views/OverviewView';
import TrendsView from '../views/TrendsView';
import ListVsCloseView from '../views/ListVsCloseView';
import EffectivePriceView from '../views/EffectivePriceView';
import LiveListingsView from '../views/LiveListingsView';

export const DASHBOARD_VIEWS = [
  {
    id: 'overview',
    label: 'Market Pulse & Map',
    icon: Map,
    component: OverviewView,
  },
  {
    id: 'trends',
    label: 'Neighborhood Trends',
    icon: TrendingUp,
    component: TrendsView,
  },
  {
    id: 'list-vs-close',
    label: 'List vs. Closing',
    icon: Scale,
    component: ListVsCloseView,
  },
  {
    id: 'effective-price',
    label: 'Mortgage & Effective Price',
    icon: Percent,
    component: EffectivePriceView,
  },
  {
    id: 'live-listings',
    label: 'Live Listings & Closing Cost',
    icon: Home,
    component: LiveListingsView,
  },
];
