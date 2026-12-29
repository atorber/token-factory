/**
 * V4 Mock 引擎统一出口（契约冻结版）。
 * 域 Track 请从各自拥有的域文件扩展动作/选择器，并在文件内导出；本文件只做汇总。
 */
export * from './types';
export * from './time';
export * from './seed';
export {
  STORAGE_PREFIX,
  STORAGE_KEYS,
  KEY_SCENARIO_FRESH,
  KEY_SCENARIO_OPS,
  KEY_ACTIVE_SCENARIO,
  KEY_ROLE,
  isValidState,
  normalizeState,
  subscribeStore,
  getState,
  getScenario,
  switchScenario,
  resetScenario,
  reloadFromStorage,
  getRole,
  setRole,
  tx,
  TxPermissionError,
  advanceClock,
  setClock,
  injectFault,
  recoverFault,
  setFaultInjection,
  restoreLine,
  clearFaultsSilently,
  storageSnapshot,
  restoreStorageSnapshot,
  useV4,
  useV4Store,
} from './store';
export type { TxMeta, FaultTarget } from './store';

import {
  aggregateUsageAndHistory,
  classifyNodeAt,
  costForWindow,
  costRateAt,
  currentActor,
  factoryDisplayName,
  fmtVec,
  formatInt,
  hourlyBucketsInRange,
  isUsageBucketRealized,
  ledgerAt,
  lineCapacityDetailAt,
  overviewSummary,
  plantCapacityAt,
  productLineCapacityAt,
  productLineLedger,
  requestStatsInWindow,
  resolveRange,
  riskItems,
  searchObjects,
  todoItems,
  unitCostsForWindow,
  usageInWindow,
  activeReservationsAt,
  pendingGuaranteedDemandsAt,
  HOURLY_MISSING_REASON,
} from './core';
export type { HourlyBucketSlot, UsageAggregate } from './core';
import { computeSelectors, computeActions } from './compute';
import { modelsSelectors, modelsActions } from './models';
import { productionSelectors, productionActions, convertDemandSpec } from './production';
import { schedulingSelectors, schedulingActions, call } from './scheduling';
import { opsSelectors, opsActions } from './ops';
import { systemSelectors, systemActions } from './system';
import {
  advanceClock,
  injectFault,
  recoverFault,
  resetScenario,
  restoreLine,
  setClock,
  setFaultInjection,
  setRole,
  switchScenario,
  tx,
} from './store';

/** 核心选择器（纯函数，第一个参数为 state）。 */
export const coreSelectors = {
  overview: overviewSummary,
  overviewSummary,
  resolveRange,
  plantCapacityAt,
  productLineCapacityAt,
  lineCapacityDetailAt,
  ledgerAt,
  productLineLedger,
  activeReservationsAt,
  pendingGuaranteedDemandsAt,
  costForWindow,
  costRateAt,
  unitCostsForWindow,
  usageInWindow,
  isUsageBucketRealized,
  aggregateUsageAndHistory,
  hourlyBucketsInRange,
  HOURLY_MISSING_REASON,
  requestStats: requestStatsInWindow,
  requestStatsInWindow,
  riskItems,
  todoItems,
  searchObjects,
  classifyNodeAt,
  currentActor,
  factoryDisplayName,
  fmtVec,
  formatInt,
};

/** 全量选择器（纯函数；域 Track 在各自文件中扩展后会体现在各自对象上）。 */
export const selectors = {
  ...coreSelectors,
  ...computeSelectors,
  ...modelsSelectors,
  ...productionSelectors,
  ...schedulingSelectors,
  ...opsSelectors,
  ...systemSelectors,
};

/** 全量动作（写操作经 tx 做权限校验、审计与持久化）。 */
export const actions = {
  ...computeActions,
  ...modelsActions,
  ...productionActions,
  ...schedulingActions,
  ...opsActions,
  ...systemActions,
  convertDemandSpec,
  // 演示与基础设施动作
  advanceClock,
  setClock,
  injectFault,
  recoverFault,
  setFaultInjection,
  restoreLine,
  resetScenario,
  switchScenario,
  setRole,
  tx,
};

export { call };
export { runSelfCheck } from './selfcheck';
export type { SelfCheckResult, SelfCheckItem } from './selfcheck';

export const mockVersion = '4.0.0-foundation';