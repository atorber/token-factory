// M2（经营批次）页面出口，由 App.tsx 挂载路由。
export { CustomerPage, OpportunityPage, RequirementPage, QuotePage, PricePage } from './CustomerSalesPages';
export { ContractPage, ProjectPage } from './ContractPages';
export { PlanPage, LowHitPage } from './PlanningPages';
export { CapacityLedgerPage, ReservationPage } from './CapacityPages';
export * from './types';
export { m2List, m2Get, m2Write, m2Simulate, parseConflict, buildQuery, SIM_NOTE } from './client';