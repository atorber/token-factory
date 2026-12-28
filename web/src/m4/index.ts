// M4（核算批次）页面出口，由 App.tsx 挂载路由。
export { BillingPage } from './SettlementBillPages';
export { ReconciliationPage } from './ReconciliationPages';
export { CostPage, ProfitPage } from './CostProfitPages';
export { EntConsolePage } from './EnterpriseConsolePages';
export * from './types';
export {
  m4List, m4Get, m4Write, m4WriteRouted, m4ReadOnlyPost, m4SubmitTask, m4Task,
  financeGuard, buildQuery, errText,
  isAuthError, isForbidden, isNotFound, isConflict, isValidation, isRateLimited, isUnavailable,
} from './client';