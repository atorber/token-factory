import type { ComponentType } from 'react';
import type { PageId } from '../nav';
import OverviewPage from './overview';
import P02Page from './compute/P02';
import P03Page from './compute/P03';
import P04Page from './compute/P04';
import P05Page from './compute/P05';
import P06Page from './models/P06';
import P07Page from './models/P07';
import P08Page from './models/P08';
import P09Page from './models/P09';
import P10Page from './production/P10';
import P11Page from './production/P11';
import P12Page from './production/P12';
import P13Page from './production/P13';
import P14Page from './production/P14';
import P15Page from './scheduling/P15';
import P16Page from './scheduling/P16';
import P17Page from './scheduling/P17';
import P18Page from './monitoring/P18';
import P19Page from './monitoring/P19';
import P20Page from './monitoring/P20';
import P21Page from './monitoring/P21';
import P22Page from './monitoring/P22';
import P23Page from './monitoring/P23';
import P24Page from './analytics/P24';
import P25Page from './analytics/P25';
import P26Page from './analytics/P26';
import P27Page from './analytics/P27';
import P28Page from './analytics/P28';
import P29Page from './system/P29';
import P30Page from './system/P30';
import P31Page from './system/P31';

/** PageId → 页面组件（31 页） */
export const PAGE_COMPONENTS: Record<PageId, ComponentType> = {
  'overview': OverviewPage,
  'compute-centers': P02Page,
  'compute-pool': P03Page,
  'compute-clusters': P04Page,
  'compute-groups': P05Page,
  'models-repository': P06Page,
  'models-images': P07Page,
  'models-recipes': P08Page,
  'models-qa': P09Page,
  'production-products': P10Page,
  'production-lines': P11Page,
  'production-customers': P12Page,
  'production-demands': P13Page,
  'production-ledger': P14Page,
  'scheduling-gateway': P15Page,
  'scheduling-policies': P16Page,
  'scheduling-requests': P17Page,
  'monitoring-compute': P18Page,
  'monitoring-clusters': P19Page,
  'monitoring-lines': P20Page,
  'monitoring-products': P21Page,
  'monitoring-gateway': P22Page,
  'monitoring-alerts': P23Page,
  'analytics-production': P24Page,
  'analytics-efficiency': P25Page,
  'analytics-quality': P26Page,
  'analytics-cost': P27Page,
  'analytics-customers': P28Page,
  'system-factory': P29Page,
  'system-users': P30Page,
  'system-audit': P31Page,
};

export function pageComponentOf(id: PageId): ComponentType | null {
  return PAGE_COMPONENTS[id] || null;
}
