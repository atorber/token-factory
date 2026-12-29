import React from 'react';
import type { PageProps } from '../../contract';
import ProductionPage from './production';
import UsagePage from './usage';
import CostPage from './cost';

export const pages: Record<string, React.ComponentType<PageProps>> = {
  '/analytics/production': ProductionPage,
  '/analytics/usage': UsagePage,
  '/analytics/cost': CostPage,
};