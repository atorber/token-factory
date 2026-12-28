// V2.1 C 阶段（接管与集群）前端出口，由集成侧在 App.tsx 挂载路由。
// 页面组件遵循 pages/ComputeModelPages 的 PageProps 约定（go/notify/liveTick/can/canAccess）。
export { ComputeClustersPage } from './ClusterPages';
export { ComputeGroupsPage } from './GroupPages';
export { ComputeOperationsPage } from './OperationPages';
export { NodeTakeoverPanel, NodeTakeoverView, TakeoverStateTag, takeoverStateOf } from './NodeTakeover';
export * from './types';
export { statusInfo, V21Tag, purposeLabel, isolationLabel, kindLabel, SimNote, SIM_MARKER } from './common';