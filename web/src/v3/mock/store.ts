import { useSyncExternalStore } from 'react';
import type { ActionResult, Identity, ScenarioKey, V3State } from './types';
import { ACTIVE_SCENARIO_KEY, IDENTITY_STORAGE_KEY, SCENARIO_STORAGE_KEYS, STORAGE_PREFIX, createSeed, deepClone } from './seed';
import { pushAudit, syncSeq } from './actions-utils';
import type { ActionContext } from './actions-utils';
import { reconcileState } from './reconcile';
import * as infra from './actions-infra';
import * as flow from './actions-flow';
import * as imagesActions from './actions-images';
import { migrateState } from './migrate';
import {
  computeAlertImpact, computeBorrowCap, computeLedger, computeLineCapacity, computeServiceCapacity,
  evaluateDemand, evaluateDemandRecord, guideSteps, nodePoolInfo, lineFaultInfo, lineEndpointHealthy,
  labelStatus, previewPolicy, capacitySampleSequence, computeUtilization, resourceOccupancyRate,
  overviewRange, computeOverview, searchObjects, compatibleImages, filterImageVersions, imageVersionById,
  imageVersionRelatedRecipes, imageVersionUsageLines, validateRecipeImage,
} from './selectors';
import { computeCostBreakdown } from './costing';
import {
  clockDay, computeDayUsage, computeHourlyUsage, computeRequestStats, computeUsageForRange,
  filterRequests, yesterdayHourly,
} from './usage';
import { IDENTITY_META } from '../permissions';

/* ==================== 持久化 ==================== */

const scenarioLabel: Record<ScenarioKey, string> = { ops: '日常运营', fresh: '从零建厂' };

function readStorage(key: string): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, value);
  } catch {
    persistWarning = '本地存储写入失败（可能是浏览器禁用存储或空间不足），当前变更仅保留在内存中。';
  }
}

let persistWarning: string | null = null;

function isValidState(x: unknown, scenario: ScenarioKey): x is V3State {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  if (o.version !== 1 && o.version !== 2 && o.version !== 3) return false;
  if (o.scenario !== scenario) return false;
  for (const k of ['centers', 'nodes', 'clusters', 'groups', 'models', 'recipes', 'baselines', 'lines', 'services', 'apps', 'grants', 'guarantees', 'demands', 'requests', 'occupancy', 'lineBindings', 'alerts', 'users', 'audit', 'tasks']) {
    if (!Array.isArray(o[k])) return false;
  }
  if (!o.faults || typeof o.faults !== 'object') return false;
  if (!o.settings || typeof o.settings !== 'object') return false;
  if (!o.guide || typeof o.guide !== 'object') return false;
  if (typeof o.clock !== 'string' || !Number.isFinite(Date.parse(o.clock))) return false;
  if (!o.deviceCatalog || !Array.isArray(o.deviceCatalog)) return false;
  if (!o.recipeTemplates || !Array.isArray(o.recipeTemplates)) return false;
  if (!o.usageDays || typeof o.usageDays !== 'object') return false;
  if (!o.config || typeof o.config !== 'object') return false;
  if (!o.seq || typeof o.seq !== 'object') return false;
  if (!o.routeCursors || typeof o.routeCursors !== 'object') return false;
  return true;
}

function loadScenario(scenario: ScenarioKey): V3State {
  const key = SCENARIO_STORAGE_KEYS[scenario];
  const raw = readStorage(key);
  if (!raw) return createSeed(scenario);
  try {
    const parsed = JSON.parse(raw);
    if (isValidState(parsed, scenario)) {
      // 补齐新字段（向后兼容增量开发/旧 v1 快照），再执行纯函数迁移（不重置用户数据）。
      const seed = createSeed(scenario);
      for (const k of Object.keys(seed) as Array<keyof V3State>) {
        if (k === 'images' || k === 'imageVersions') continue; // 交给 migrateState 处理（保留已有 images，避免覆盖用户镜像）
        if (parsed[k] === undefined) (parsed as unknown as Record<string, unknown>)[k] = (seed as unknown as Record<string, unknown>)[k];
      }
      const migrated = migrateState(parsed as V3State);
      // 迁移结果写回本地（幂等；保留旧数据与进度）。
      writeStorage(key, JSON.stringify(migrated));
      return migrated;
    }
    persistWarning = `本地存储中「${scenarioLabel[scenario]}」场景数据无法解析，已回退到初始数据。`;
  } catch {
    persistWarning = `本地存储中「${scenarioLabel[scenario]}」场景数据解析失败，已回退到初始数据。`;
  }
  const seed = createSeed(scenario);
  writeStorage(key, JSON.stringify(seed));
  return seed;
}

function loadActive(): ScenarioKey {
  const raw = readStorage(ACTIVE_SCENARIO_KEY);
  if (raw === 'ops' || raw === 'fresh') return raw;
  if (raw != null) persistWarning = '本地存储中的当前场景无效，已默认使用「日常运营」。';
  return 'ops';
}

function loadIdentity(): Identity {
  const raw = readStorage(IDENTITY_STORAGE_KEY);
  if (raw === 'operator' || raw === 'appowner') return raw;
  return 'operator';
}

/* ==================== 外部 Store ==================== */

interface Snapshot {
  state: V3State;
  scenario: ScenarioKey;
  identity: Identity;
  identityEpoch: number;
}

let states: Record<ScenarioKey, V3State> = { ops: loadScenario('ops'), fresh: loadScenario('fresh') };
let activeScenario: ScenarioKey = loadActive();
let identity: Identity = loadIdentity();
let identityEpoch = 0;
let snapshot: Snapshot = { state: states[activeScenario], scenario: activeScenario, identity, identityEpoch };
const listeners = new Set<() => void>();

function emit() {
  snapshot = { state: states[activeScenario], scenario: activeScenario, identity, identityEpoch };
  for (const l of listeners) {
    try { l(); } catch { /* noop */ }
  }
}

function persist(scenario: ScenarioKey) {
  writeStorage(SCENARIO_STORAGE_KEYS[scenario], JSON.stringify(states[scenario]));
}

export function subscribeStore(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getSnapshot(): Snapshot {
  return snapshot;
}

export function getState(): V3State {
  return states[activeScenario];
}

export function getIdentity(): Identity {
  return identity;
}

export function getScenario(): ScenarioKey {
  return activeScenario;
}

export function consumePersistWarning(): string | null {
  const w = persistWarning;
  persistWarning = null;
  return w;
}

/* ==================== Action 注册 ==================== */

const rawActions: Record<string, (state: V3State, payload: any, ctx: ActionContext) => ActionResult<any>> = {
  // 算力中心 / 工厂 / 节点 / 集群 / 资源组
  registerCenter: (st, p, c) => infra.registerCenter(st, p, c),
  updateCenter: (st, p, c) => infra.updateCenter(st, p, c),
  createFactory: (st, p, c) => infra.createFactory(st, p, c),
  updateFactorySettings: (st, p, c) => infra.updateFactorySettings(st, p, c),
  registerNodes: (st, p, c) => infra.registerNodes(st, p, c),
  allocateNodes: (st, p, c) => infra.allocateNodes(st, p, c),
  reclaimNodes: (st, p, c) => infra.reclaimNodes(st, p, c),
  isolateNode: (st, p, c) => infra.isolateNode(st, p, c),
  createCluster: (st, p, c) => infra.createCluster(st, p, c),
  initCluster: (st, p, c) => infra.initCluster(st, p, c),
  retryClusterInit: (st, p, c) => infra.retryClusterInit(st, p, c),
  addClusterMembers: (st, p, c) => infra.addClusterMembers(st, p, c),
  removeClusterMember: (st, p, c) => infra.removeClusterMember(st, p, c),
  destroyCluster: (st, p, c) => infra.destroyCluster(st, p, c),
  createGroup: (st, p, c) => infra.createGroup(st, p, c),
  renameGroup: (st, p, c) => infra.renameGroup(st, p, c),
  moveNodesToGroup: (st, p, c) => infra.moveNodesToGroup(st, p, c),
  removeNodeFromGroup: (st, p, c) => infra.removeNodeFromGroup(st, p, c),
  deleteGroup: (st, p, c) => infra.deleteGroup(st, p, c),
  // 模型 / 配方 / 基线
  createModel: (st, p, c) => infra.createModel(st, p, c),
  addModelVersion: (st, p, c) => infra.addModelVersion(st, p, c),
  editModelVersion: (st, p, c) => infra.editModelVersion(st, p, c),
  validateModelVersion: (st, p, c) => infra.validateModelVersion(st, p, c),
  toggleModelVersion: (st, p, c) => infra.toggleModelVersion(st, p, c),
  createRecipeFromTemplate: (st, p, c) => infra.createRecipeFromTemplate(st, p, c),
  createRecipe: (st, p, c) => infra.createRecipe(st, p, c),
  copyRecipe: (st, p, c) => infra.copyRecipe(st, p, c),
  submitRecipeEval: (st, p, c) => infra.submitRecipeEval(st, p, c),
  approveRecipe: (st, p, c) => infra.approveRecipe(st, p, c),
  publishRecipe: (st, p, c) => infra.publishRecipe(st, p, c),
  disableRecipe: (st, p, c) => infra.disableRecipe(st, p, c),
  reviseRecipe: (st, p, c) => infra.reviseRecipe(st, p, c),
  updateRecipe: (st, p, c) => infra.updateRecipe(st, p, c),
  // 推理镜像版本
  registerImageVersion: (st, p, c) => imagesActions.registerImageVersion(st, p, c),
  updateImageVersionDraft: (st, p, c) => imagesActions.updateImageVersionDraft(st, p, c),
  createImageVersionFrom: (st, p, c) => imagesActions.createImageVersionFrom(st, p, c),
  validateImageVersion: (st, p, c) => imagesActions.validateImageVersion(st, p, c),
  enableImageVersion: (st, p, c) => imagesActions.enableImageVersion(st, p, c),
  disableImageVersion: (st, p, c) => imagesActions.disableImageVersion(st, p, c),
  deleteImageVersionDraft: (st, p, c) => imagesActions.deleteImageVersionDraft(st, p, c),
  saveBaselineDraft: (st, p, c) => infra.saveBaselineDraft(st, p, c),
  publishBaseline: (st, p, c) => infra.publishBaseline(st, p, c),
  replaceBaseline: (st, p, c) => infra.replaceBaseline(st, p, c),
  disableBaseline: (st, p, c) => infra.disableBaseline(st, p, c),
  // 需求 / 保障
  createDemand: (st, p, c) => flow.createDemand(st, p, c),
  evaluateDemand: (st, p, c) => flow.evaluateDemandAction(st, p, c),
  changeDemand: (st, p, c) => flow.changeDemand(st, p, c),
  activateDemand: (st, p, c) => flow.activateDemand(st, p, c),
  endDemand: (st, p, c) => flow.endDemand(st, p, c),
  releaseGuarantee: (st, p, c) => flow.releaseGuarantee(st, p, c),
  adjustGuarantee: (st, p, c) => flow.adjustGuarantee(st, p, c),
  createGuarantee: (st, p, c) => flow.createGuarantee(st, p, c),
  // 产线
  createLine: (st, p, c) => flow.createLine(st, p, c),
  deployLine: (st, p, c) => flow.deployLine(st, p, c),
  cleanupFailedDeployment: (st, p, c) => flow.cleanupFailedDeployment(st, p, c),
  retryDeployLine: (st, p, c) => flow.retryDeployLine(st, p, c),
  scaleLine: (st, p, c) => flow.scaleLine(st, p, c),
  stopLine: (st, p, c) => flow.stopLine(st, p, c),
  startLine: (st, p, c) => flow.startLine(st, p, c),
  restartLine: (st, p, c) => flow.restartLine(st, p, c),
  offlineLine: (st, p, c) => flow.offlineLine(st, p, c),
  // 模型服务
  createService: (st, p, c) => flow.createService(st, p, c),
  bindServiceLine: (st, p, c) => flow.bindServiceLine(st, p, c),
  unbindServiceLine: (st, p, c) => flow.unbindServiceLine(st, p, c),
  publishService: (st, p, c) => flow.publishService(st, p, c),
  toggleServiceStatus: (st, p, c) => flow.toggleServiceStatus(st, p, c),
  setServicePolicy: (st, p, c) => flow.setServicePolicy(st, p, c),
  setPolicy: (st, p, c) => flow.setServicePolicy(st, p, c),
  previewPolicy: (st, p) => ({ ok: true, data: flow.previewPolicyAction(st, p) }),
  // 业务应用 / 授权 / Key / 调用
  createApp: (st, p, c) => flow.createApp(st, p, c),
  updateApp: (st, p, c) => flow.updateApp(st, p, c),
  toggleAppStatus: (st, p, c) => flow.toggleAppStatus(st, p, c),
  grantServiceAccess: (st, p, c) => flow.grantServiceAccess(st, p, c),
  updateGrant: (st, p, c) => flow.updateGrant(st, p, c),
  revokeGrant: (st, p, c) => flow.revokeGrant(st, p, c),
  setBorrowPolicy: (st, p, c) => flow.setBorrowPolicy(st, p, c),
  issueApiKey: (st, p, c) => flow.issueApiKey(st, p, c),
  rotateApiKey: (st, p, c) => flow.rotateApiKey(st, p, c),
  disableApiKey: (st, p, c) => flow.disableApiKey(st, p, c),
  simulateCall: (st, p, c) => flow.simulateCall(st, p, c),
  onlineTrial: (st, p, c) => flow.onlineTrial(st, p, c),
  // 用户 / 告警 / 时钟 / 故障 / 导览
  createUser: (st, p, c) => infra.createUser(st, p, c),
  updateUser: (st, p, c) => infra.updateUser(st, p, c),
  grantRole: (st, p, c) => infra.grantRole(st, p, c),
  revokeRole: (st, p, c) => infra.revokeRole(st, p, c),
  toggleUserStatus: (st, p, c) => infra.toggleUserStatus(st, p, c),
  ackAlert: (st, p, c) => infra.ackAlert(st, p, c),
  recheckAlert: (st, p, c) => infra.recheckAlert(st, p, c),
  closeAlert: (st, p, c) => infra.closeAlert(st, p, c),
  advanceClock: (st, p, c) => infra.advanceClock(st, p, c),
  jumpClock: (st, p, c) => infra.jumpClock(st, p, c),
  setFault: (st, p, c) => infra.setFault(st, p, c),
  recoverL02: (st, _p, c) => infra.setFault(st, { fault: 'l02Fault', on: false }, c),
  injectL02Fault: (st, _p, c) => infra.setFault(st, { fault: 'l02Fault', on: true }, c),
  setGuide: (st, p, c) => infra.setGuide(st, p, c),
};

const ACTION_LABELS: Record<string, string> = {
  registerCenter: '登记算力中心', updateCenter: '修改算力中心', createFactory: '新建工厂', updateFactorySettings: '修改工厂设置',
  registerNodes: '登记节点', allocateNodes: '分配节点给工厂', reclaimNodes: '回收节点', isolateNode: '隔离/复检节点',
  createCluster: '创建计算集群', initCluster: '初始化集群', retryClusterInit: '重试集群初始化', addClusterMembers: '添加集群成员',
  removeClusterMember: '移除集群成员', destroyCluster: '销毁集群', createGroup: '新建资源组', renameGroup: '改名资源组',
  moveNodesToGroup: '移入资源组', removeNodeFromGroup: '移出资源组', deleteGroup: '删除资源组', createModel: '新增模型',
  addModelVersion: '录入模型版本', editModelVersion: '修改模型版本', validateModelVersion: '校验模型版本', toggleModelVersion: '启停模型版本',
  createRecipeFromTemplate: '复制配方模板', createRecipe: '新建配方', copyRecipe: '复制配方', submitRecipeEval: '提交配方评测',
  approveRecipe: '模拟评测通过', publishRecipe: '发布配方', disableRecipe: '停用配方', reviseRecipe: '配方改版', updateRecipe: '编辑配方草稿',
  registerImageVersion: '登记推理镜像版本', updateImageVersionDraft: '编辑推理镜像草稿', createImageVersionFrom: '基于镜像新建版本',
  validateImageVersion: '校验推理镜像版本', enableImageVersion: '启用推理镜像版本', disableImageVersion: '停用推理镜像版本', deleteImageVersionDraft: '删除推理镜像草稿',
  saveBaselineDraft: '保存 QA 基线草稿', publishBaseline: '发布 QA 基线', replaceBaseline: '替换 QA 基线', disableBaseline: '停用 QA 基线',
  createUser: '新增用户', updateUser: '修改用户', grantRole: '授予角色', revokeRole: '撤销角色', toggleUserStatus: '启停用户',
  ackAlert: '确认告警', recheckAlert: '告警复检', closeAlert: '关闭告警', advanceClock: '推进模拟时间', jumpClock: '跳转模拟时间',
  setFault: '演示开关', setGuide: '演示指引设置', createDemand: '新建生产需求', evaluateDemand: '评估生产需求',
  changeDemand: '变更生产需求', activateDemand: '开通生产需求保障', endDemand: '结束生产需求', releaseGuarantee: '释放保障',
  adjustGuarantee: '调整保障', createGuarantee: '开通保障', createLine: '创建生产线', deployLine: '部署产线',
  cleanupFailedDeployment: '清理失败占用', retryDeployLine: '重试部署产线', scaleLine: '扩缩容产线', stopLine: '停止产线',
  startLine: '启动产线', restartLine: '重启产线', offlineLine: '下线产线', createService: '新建模型服务',
  bindServiceLine: '绑定产线', unbindServiceLine: '摘除产线', publishService: '发布模型服务', toggleServiceStatus: '启停模型服务',
  setServicePolicy: '保存调度策略', createApp: '创建业务应用', updateApp: '修改业务应用', toggleAppStatus: '启停业务应用',
  grantServiceAccess: '授权服务', updateGrant: '修改服务授权', revokeGrant: '撤销服务授权', setBorrowPolicy: '配置借用策略',
  issueApiKey: '发放 API Key', rotateApiKey: '轮换 API Key', disableApiKey: '禁用 API Key', simulateCall: '网关模拟调用',
  onlineTrial: '在线体验调用', recoverL02: '恢复 L02（复检）', injectL02Fault: '注入 L02 故障', setPolicy: '保存调度策略', previewPolicy: '预览调度策略',
};

const DEFAULT_AUDIT_META: Record<string, { objectType: string }> = {
  advanceClock: { objectType: 'clock' }, jumpClock: { objectType: 'clock' }, setFault: { objectType: 'fault' },
  recoverL02: { objectType: 'line' }, injectL02Fault: { objectType: 'line' },
};

export function call<K extends string = string>(name: K, payload?: any): ActionResult<any> {
  const fn = rawActions[name];
  if (!fn) return { ok: false, error: `未知动作：${name}` };
  const ctx: ActionContext = {
    actor: IDENTITY_META[identity].name,
    role: IDENTITY_META[identity].roleLabel,
    identity,
  };
  const current = states[activeScenario];
  const draft = deepClone(current);
  let res: ActionResult<any>;
  try {
    res = fn(draft, payload ?? {}, ctx);
  } catch (e) {
    res = { ok: false, error: `操作异常：${e instanceof Error ? e.message : String(e)}`, code: 'EXCEPTION' };
  }
  if (res.ok) {
    if (payload?.__rawMutate) { /* reserved */ }
    try { reconcileState(draft); } catch { /* reconcile 失败不阻断业务动作 */ }
    draft.updatedAt = draft.clock;
    states[activeScenario] = draft;
    persist(activeScenario);
    emit();
    return res;
  }
  // 失败：保留原状态（除追加一条失败审计外不产生任何变更）
  const failDraft = deepClone(current);
  const meta = res.audit || {};
  pushAudit(failDraft, ctx, {
    action: name,
    actionLabel: meta.actionLabel || ACTION_LABELS[name] || name,
    objectType: meta.objectType || DEFAULT_AUDIT_META[name]?.objectType || 'unknown',
    objectId: meta.objectId || '',
    objectName: meta.objectName || '',
    result: 'fail',
    taskId: meta.taskId ?? null,
    before: meta.before,
    after: meta.after,
    reason: res.error || null,
  });
  states[activeScenario] = failDraft;
  persist(activeScenario);
  emit();
  return res;
}

/* ==================== 受控通用事务 tx ==================== */

export interface TxMeta {
  action?: string;
  actionLabel?: string;
  objectType?: string;
  objectId?: string;
  objectName?: string;
  audit?: boolean;
  reconcile?: boolean;
  before?: unknown;
  after?: unknown;
  result?: 'ok' | 'fail';
  reason?: string | null;
  taskId?: string | null;
}

/**
 * 受控通用事务：对当前场景草案深拷贝执行 fn，成功后自动核对派生告警、持久化、通知订阅者并按 meta 记审计。
 * fn 返回 { ok: false, error } 或抛错时回滚并返回 { ok:false }；坐标 Track 可用它补充未内置的动作。
 */
export function tx(fn: (draft: V3State) => void | { ok: false; error: string; code?: string } | { ok: true; data?: unknown }, meta: TxMeta = {}): ActionResult {
  const ctx: ActionContext = { actor: IDENTITY_META[identity].name, role: IDENTITY_META[identity].roleLabel, identity };
  const current = states[activeScenario];
  const draft = deepClone(current);
  let out: void | { ok: boolean; error?: string; code?: string; data?: unknown };
  try {
    out = fn(draft);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    const failDraft = deepClone(current);
    if (meta.audit !== false) pushAudit(failDraft, ctx, { action: meta.action || 'tx', actionLabel: meta.actionLabel || meta.action || '通用事务', objectType: meta.objectType || 'unknown', objectId: meta.objectId || '', objectName: meta.objectName || '', result: 'fail', taskId: meta.taskId ?? null, before: meta.before, after: meta.after, reason: error });
    states[activeScenario] = failDraft;
    persist(activeScenario);
    emit();
    return { ok: false, error, code: 'EXCEPTION' };
  }
  if (out && out.ok === false) {
    const error = out.error || '事务校验失败';
    const failDraft = deepClone(current);
    if (meta.audit !== false) pushAudit(failDraft, ctx, { action: meta.action || 'tx', actionLabel: meta.actionLabel || meta.action || '通用事务', objectType: meta.objectType || 'unknown', objectId: meta.objectId || '', objectName: meta.objectName || '', result: 'fail', taskId: meta.taskId ?? null, before: meta.before, after: meta.after, reason: error });
    states[activeScenario] = failDraft;
    persist(activeScenario);
    emit();
    return { ok: false, error, code: out.code || 'TX_FAILED' };
  }
  if (meta.reconcile !== false) {
    try { reconcileState(draft); } catch { /* noop */ }
  }
  if (meta.audit !== false && (meta.action || meta.actionLabel)) {
    pushAudit(draft, ctx, {
      action: meta.action || 'tx',
      actionLabel: meta.actionLabel || meta.action || '通用事务',
      objectType: meta.objectType || 'draft',
      objectId: meta.objectId || '',
      objectName: meta.objectName || '',
      result: meta.result || 'ok',
      taskId: meta.taskId ?? null,
      before: meta.before,
      after: meta.after,
      reason: meta.reason ?? null,
    });
  }
  draft.updatedAt = draft.clock;
  states[activeScenario] = draft;
  persist(activeScenario);
  emit();
  return { ok: true, data: out && 'data' in out ? out.data : undefined };
}

/* ==================== 场景 / 身份 ==================== */

export function setIdentity(next: Identity): ActionResult {
  if (next !== 'operator' && next !== 'appowner') return { ok: false, error: '未知身份' };
  if (identity === next) return { ok: true };
  identity = next;
  identityEpoch += 1;
  writeStorage(IDENTITY_STORAGE_KEY, identity);
  emit();
  return { ok: true };
}

export function switchScenario(next: ScenarioKey): ActionResult<{ scenario: ScenarioKey }> {
  if (next !== 'ops' && next !== 'fresh') return { ok: false, error: '未知场景' };
  if (activeScenario === next) return { ok: true, data: { scenario: next } };
  persist(activeScenario);
  activeScenario = next;
  writeStorage(ACTIVE_SCENARIO_KEY, activeScenario);
  emit();
  return { ok: true, data: { scenario: next } };
}

export function resetScenario(): ActionResult<{ scenario: ScenarioKey }> {
  const seed = createSeed(activeScenario);
  states[activeScenario] = seed;
  persist(activeScenario);
  emit();
  return { ok: true, data: { scenario: activeScenario } };
}

/** 导览访问记录（幂等、不写审计，仅标记访问类步骤）。 */
export function guideVisit(path: string): void {
  const cur = states[activeScenario];
  const before = JSON.stringify(cur.guide.completed);
  const draft = deepClone(cur);
  infra.guideVisit(draft, path);
  if (JSON.stringify(draft.guide.completed) !== before) {
    states[activeScenario] = draft;
    persist(activeScenario);
    emit();
  }
}

/* ==================== React hooks ==================== */

export function useV3Snapshot(): Snapshot {
  return useSyncExternalStore(subscribeStore, getSnapshot, getSnapshot);
}

/** 当前场景状态（任何 action/时钟/tx 后触发重渲染）。 */
export function useV3(): V3State {
  return useV3Snapshot().state;
}

export const selectors = {
  computeLineCapacity, computeServiceCapacity, computeLedger, computeBorrowCap, evaluateDemand, evaluateDemandRecord,
  previewPolicy, capacitySampleSequence, computeAlertImpact, computeUtilization, resourceOccupancyRate,
  overviewRange, computeOverview, guideSteps, searchObjects, computeCostBreakdown,
  clockDay, computeDayUsage, computeHourlyUsage, computeRequestStats, computeUsageForRange, filterRequests, yesterdayHourly,
  nodePoolInfo, lineFaultInfo, lineEndpointHealthy, labelStatus, compareRecipes: flow.compareRecipes,
  previewDemandChange: flow.previewDemandChange,
  compatibleImages, filterImageVersions, imageVersionById, imageVersionRelatedRecipes, imageVersionUsageLines, validateRecipeImage,
};

export const actions = Object.fromEntries(
  Object.keys(rawActions).map((name) => [name, (payload?: any) => call(name, payload)]),
) as { [K in keyof typeof rawActions]: (payload?: any) => ActionResult<any> };

/** 组合 hook：状态 + 场景/身份 + actions + selectors + tx。 */
export function useV3Store() {
  const snap = useV3Snapshot();
  const info = IDENTITY_META[snap.identity];
  return {
    state: snap.state,
    scenario: snap.scenario,
    identity: snap.identity,
    identityInfo: info,
    identityEpoch: snap.identityEpoch,
    actions,
    call,
    selectors,
    tx,
    setIdentity,
    switchScenario,
    resetScenario,
    guideVisit,
  };
}

export { rawActions, STORAGE_PREFIX };
export type { Identity, ScenarioKey, V3State, ActionResult };