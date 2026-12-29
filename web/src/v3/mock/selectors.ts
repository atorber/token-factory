import type {
  DemandEvalResult, DemandEvalWindow, DemandRecord, GuaranteeRecord, ImageVersion,
  LineRecord, ModelCategory, ModelRecord, NodeRecord, PolicyType, RecipeRecord, RecipeTemplate, RoutingPolicy, V3State,
} from './types';
import { computeCostBreakdown, type CostBreakdown } from './costing';
import { computeHourlyUsage, computeUsageForRange } from './usage';
import { DAY_MS, addDays, dayMinutes, dayEndMs, dayStartMs, parseMs, shParts, toShDay } from './time';
import { borrowerDeptOf, deptOfGrant, deptOfGuarantee, deptOfRequest, lenderDeptOf, normalizeChipModel, normalizeEngine, normalizeVendor, resolveDept } from './depts';
import { deriveFromImage, imageMatchesChip, imageMatchesRecipe, type RecipeLike } from './image-utils';

export const STATUS_LABEL: Record<string, string> = {
  draft: '草稿', pending_eval: '待评测', approved: '已通过', published: '已发布', disabled: '已停用',
  pending: '待处理', valid: '可用', invalid: '校验失败', replaced: '已替换', offline: '已下线',
  running: '运行中', stopped: '已停止', failed: '失败', deploying: '部署中', prewarming: '预热中',
  maintenance: '维护中', ready: '就绪', initializing: '初始化中', planned: '规划中', destroyed: '已注销',
  enabled: '已启用', active: '生效中', expired: '已过期', released: '已释放', revoked: '已撤销',
  open: '未处理', ack: '已确认', closed: '已关闭', gap: '有缺口', deliverable: '可交付',
  pending_activation: '待开通', ended: '已结束', success: '成功', rejected: '已拒绝', accepted: '已受理',
  returning: '回收中', reclaiming: '回收中', returned: '已归还',
};

export function labelStatus(s: string): string {
  return STATUS_LABEL[s] || s;
}

/* ---------- 模型类别与范围准入 ---------- */

/** 模型类别白名单（顺序与中文 label 固定）。 */
export const MODEL_CATEGORIES: ReadonlyArray<{ value: ModelCategory; label: string }> = [
  { value: 'text_generation', label: '文本生成' },
  { value: 'image_generation', label: '图像生成' },
  { value: 'video_generation', label: '视频生成' },
  { value: 'speech_synthesis', label: '语音合成' },
  { value: 'speech_recognition', label: '语音识别' },
  { value: 'embedding', label: '向量嵌入' },
  { value: 'rerank', label: '重排序' },
  { value: 'other', label: '其他' },
];

export const MODEL_CATEGORY_VALUES: ModelCategory[] = MODEL_CATEGORIES.map((c) => c.value);

/** 非文本生成类模型的统一范围提示。 */
export const MODEL_SCOPE_HINT = '当前仅支持登记与权重版本管理；生产配方、QA 与在线推理投产仅支持文本生成类模型';

/** 归一模型类别：缺失/空 → text_generation（旧数据兼容）；未知值 → other；合法值原样返回。 */
export function normalizeModelCategory(value: unknown): ModelCategory {
  if (value === undefined || value === null || value === '') return 'text_generation';
  const v = String(value);
  return (MODEL_CATEGORY_VALUES as string[]).includes(v) ? (v as ModelCategory) : 'other';
}

export function labelModelCategory(value: unknown): string {
  const v = normalizeModelCategory(value);
  return MODEL_CATEGORIES.find((c) => c.value === v)?.label || '其他';
}

/** 是否文本生成类模型（仅此类别可进入生产配方/QA/在线推理投产）。 */
export function isTextGenerationModel(model: Pick<ModelRecord, 'category'> | null | undefined): boolean {
  return normalizeModelCategory(model?.category) === 'text_generation';
}

/** 是否具备进入生产配方/QA/投产的资格（仅 category === 'text_generation'）。 */
export function isRecipeEligibleModel(model: Pick<ModelRecord, 'category'> | null | undefined): boolean {
  return isTextGenerationModel(model);
}

/** 非文本生成类模型的配方/QA/投产拒绝原因（可读）。 */
export function recipeScopeError(model: Pick<ModelRecord, 'category'> | null | undefined): string {
  const label = labelModelCategory(model?.category);
  return `仅文本生成类模型支持生产配方、QA 与在线推理投产；当前类别「${label}」仅支持登记与权重版本管理`;
}

/* ---------- 推理镜像选择器 ---------- */

export function imageVersionById(state: V3State, imageVersionId?: string | null): ImageVersion | null {
  if (!imageVersionId) return null;
  return (state.imageVersions || []).find((x) => x.id === imageVersionId) || null;
}

/**
 * 可匹配已启用镜像：只返 status==='enabled' 且匹配的镜像版本。
 * 配方草稿只提供机型（vendor+chipModel）时返回该机型全部已启用镜像（供“先选机型再选镜像”下拉）；
 * 若同时提供 engine/engineVersion（已选镜像或校验场景），则按推理框架名+版本进一步匹配。
 */
export function compatibleImages(state: V3State, recipeDraftOrRecipe: RecipeLike | RecipeRecord | RecipeTemplate): ImageVersion[] {
  const draft = (recipeDraftOrRecipe || {}) as RecipeLike;
  if (!draft.vendor || !draft.chipModel) return [];
  const hasEngine = !!(draft.engine && draft.engine.trim());
  const hasEngineVersion = !!(draft.engineVersion && draft.engineVersion.trim());
  return (state.imageVersions || []).filter((img) => {
    if (!img || img.status !== 'enabled') return false;
    if (!imageMatchesChip(img, draft)) return false;
    if (hasEngine && normalizeEngine(img.engine) !== normalizeEngine(draft.engine)) return false;
    if (hasEngine && hasEngineVersion && img.engineVersion.trim() !== draft.engineVersion!.trim()) return false;
    return true;
  });
}

export interface ImageVersionFilter {
  q?: string;
  engine?: string;
  engineVersion?: string;
  vendor?: string;
  chipModel?: string;
  runtime?: string;
  status?: string;
}

/** 推理镜像列表筛选：支持推理框架名称/版本、厂商、具体加速卡型号、运行环境、状态与关键词。 */
export function filterImageVersions(state: V3State, filter: ImageVersionFilter = {}): ImageVersion[] {
  const q = (filter.q || '').trim().toLowerCase();
  return (state.imageVersions || []).filter((img) => {
    if (!img) return false;
    if (filter.status && img.status !== filter.status) return false;
    if (filter.engine && normalizeEngine(img.engine) !== normalizeEngine(filter.engine)) return false;
    if (filter.engineVersion && img.engineVersion.trim() !== filter.engineVersion.trim()) return false;
    if (filter.vendor && normalizeVendor(img.vendor) !== normalizeVendor(filter.vendor)) return false;
    if (filter.chipModel && normalizeChipModel(img.chipModel) !== normalizeChipModel(filter.chipModel)) return false;
    if (filter.runtime && img.runtime.toUpperCase() !== filter.runtime.toUpperCase()) return false;
    if (q) {
      const hay = `${img.id} ${img.name} ${img.repoUrl} ${img.tag} ${img.version} ${img.vendor} ${img.chipModel} ${img.engine} ${img.engineVersion} ${img.runtime} ${img.runtimeVersion} ${img.status}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function imageVersionRelatedRecipes(state: V3State, imageVersionId: string): Array<{
  id: string; version: number; name: string; status: string; activeLineCount: number; runningLineCount: number;
}> {
  const out: Array<{ id: string; version: number; name: string; status: string; activeLineCount: number; runningLineCount: number }> = [];
  for (const r of state.recipes || []) {
    if (r.imageVersionId !== imageVersionId) continue;
    const lines = (state.lines || []).filter((l) => l.recipeId === r.id && l.recipeVersion === r.version && l.status !== 'offline' && l.status !== 'draft' && l.status !== 'failed');
    out.push({
      id: r.id, version: r.version, name: r.name, status: r.status,
      activeLineCount: lines.length,
      runningLineCount: lines.filter((l) => l.status === 'running').length,
    });
  }
  return out;
}

export function imageVersionUsageLines(state: V3State, imageVersionId: string): Array<{
  lineId: string; name: string; status: string; recipeId: string; recipeVersion: number; serviceId: string | null; schedulable: boolean; reason: string;
}> {
  const out: Array<{ lineId: string; name: string; status: string; recipeId: string; recipeVersion: number; serviceId: string | null; schedulable: boolean; reason: string }> = [];
  for (const line of state.lines || []) {
    const recipe = (state.recipes || []).find((r) => r.id === line.recipeId);
    if (!recipe || recipe.imageVersionId !== imageVersionId) continue;
    const cap = computeLineCapacity(state, line.id);
    out.push({
      lineId: line.id, name: line.name, status: line.status, recipeId: line.recipeId, recipeVersion: line.recipeVersion,
      serviceId: line.serviceId, schedulable: cap.schedulable, reason: cap.reason,
    });
  }
  return out;
}

/** 校验配方关联镜像：必须存在、已启用且匹配当前配方机型/推理框架/运行环境。 */
export function validateRecipeImage(state: V3State, recipe: Partial<RecipeRecord | RecipeTemplate> | null | undefined): { ok: boolean; reason: string } {
  if (!recipe) return { ok: false, reason: '配方不存在，无法校验推理镜像' };
  if (!recipe.imageVersionId) return { ok: false, reason: '未选择推理镜像（无匹配推理镜像，请先登记并启用镜像版本）' };
  const img = (state.imageVersions || []).find((x) => x.id === recipe.imageVersionId);
  if (!img) return { ok: false, reason: `未找到推理镜像版本 ${recipe.imageVersionId}，请重新选择或登记` };
  if (img.status === 'disabled') return { ok: false, reason: `镜像版本已停用，请启用或改选镜像（${img.id} ${img.name}；基于此版本新建版本后重新校验启用）` };
  if (img.status !== 'enabled') {
    const label = img.status === 'draft' ? '草稿未校验' : img.status === 'invalid' ? '模拟校验失败' : '已校验未启用';
    return { ok: false, reason: `镜像版本未启用（${img.id} ${img.name}，${label}），请先校验并启用` };
  }
  if (normalizeVendor(img.vendor) !== normalizeVendor(recipe.vendor)) return { ok: false, reason: '镜像与机型/引擎不匹配（厂商不一致）' };
  if (normalizeChipModel(img.chipModel) !== normalizeChipModel(recipe.chipModel)) return { ok: false, reason: '镜像与机型/引擎不匹配（加速卡型号不一致）' };
  if (recipe.engine && normalizeEngine(img.engine) !== normalizeEngine(recipe.engine)) return { ok: false, reason: '镜像与机型/引擎不匹配（推理框架不一致）' };
  if (recipe.engineVersion && img.engineVersion.trim() !== recipe.engineVersion.trim()) return { ok: false, reason: '镜像与机型/引擎不匹配（推理框架版本不一致）' };
  if (recipe.runtime && img.runtime !== recipe.runtime) return { ok: false, reason: '镜像与运行环境不匹配（CUDA/CANN 不一致）' };
  if (recipe.runtimeVersion && img.runtimeVersion !== recipe.runtimeVersion) return { ok: false, reason: '镜像与运行环境不匹配（运行环境版本不一致）' };
  return { ok: true, reason: '' };
}

export function recipeDerivedFromImage(image: ImageVersion): ReturnType<typeof deriveFromImage> {
  return deriveFromImage(image);
}

export function isLeaseCovering(node: NodeRecord, atMs: number): boolean {
  return parseMs(node.leaseStart) <= atMs && atMs <= parseMs(node.leaseEnd);
}

export function activeOccupancyForNode(state: V3State, nodeId: string) {
  return state.occupancy.find((o) => o.nodeId === nodeId && o.end === null) || null;
}

export interface NodePoolInfo {
  category: 'unassigned' | 'occupied' | 'unschedulable' | 'available' | 'in_cluster_ungrouped' | 'idle_in_group';
  label: string;
  tags: { healthy: boolean; fault: boolean; leaseExpired: boolean; leaseNearExpiry: boolean; isolated: boolean };
  activeLineId: string | null;
  activeRole: string | null;
}

export function nodePoolInfo(state: V3State, node: NodeRecord): NodePoolInfo {
  const now = parseMs(state.clock);
  const occ = activeOccupancyForNode(state, node.id);
  const leaseExpired = now > parseMs(node.leaseEnd) || now < parseMs(node.leaseStart);
  const remainingDays = (parseMs(node.leaseEnd) - now) / DAY_MS;
  const tags = {
    healthy: node.health === 'healthy' && !node.fault && !node.isolated,
    fault: node.health === 'fault' || !!node.fault,
    leaseExpired,
    leaseNearExpiry: !leaseExpired && remainingDays <= 7,
    isolated: !!node.isolated,
  };
  if (!node.factoryId) {
    return { category: 'unassigned', label: '未分配', tags, activeLineId: null, activeRole: null };
  }
  if (occ && occ.lineId) {
    return { category: 'occupied', label: '已占用', tags, activeLineId: occ.lineId, activeRole: occ.role || null };
  }
  if (node.isolated || node.maintenance || tags.fault || leaseExpired) {
    return { category: 'unschedulable', label: '未占用且不可调度', tags, activeLineId: null, activeRole: null };
  }
  if (!node.clusterId) {
    return { category: 'available', label: '可用未入群', tags, activeLineId: null, activeRole: null };
  }
  if (!node.groupId) {
    return { category: 'in_cluster_ungrouped', label: '入群未分组', tags, activeLineId: null, activeRole: null };
  }
  return { category: 'idle_in_group', label: '组内空闲', tags, activeLineId: null, activeRole: null };
}

export function clusterReady(state: V3State, clusterId: string): boolean {
  const c = state.clusters.find((x) => x.id === clusterId);
  return !!c && c.status === 'ready';
}

export function lineFaultInfo(state: V3State, line: LineRecord): { faulted: boolean; reason: string } {
  if (line.id === 'L02' && state.faults.l02Fault) return { faulted: true, reason: '节点故障（L02）' };
  if (line.status !== 'running') return { faulted: true, reason: `产线${labelStatus(line.status)}` };
  if (!clusterReady(state, line.clusterId)) return { faulted: true, reason: '集群未就绪' };
  const recipe = state.recipes.find((r) => r.id === line.recipeId);
  if (recipe && recipe.status === 'disabled') return { faulted: true, reason: '配方已停用（失去资格）' };
  return { faulted: false, reason: '' };
}

export function lineEndpointHealthy(state: V3State, line: LineRecord): boolean {
  if (line.id === 'L01' && state.faults.endpointFail) return false;
  return line.endpoints.some((e) => e.status === 'healthy');
}

export function nodeUsableForLine(state: V3State, line: LineRecord, nodeId: string): boolean {
  const node = state.nodes.find((n) => n.id === nodeId);
  if (!node) return false;
  if (!node.factoryId) return false;
  if (node.clusterId !== line.clusterId) return false;
  if (node.health !== 'healthy' || node.fault || node.isolated || node.maintenance) return false;
  if (!isLeaseCovering(node, parseMs(state.clock))) return false;
  return true;
}

export interface LineCapacity {
  lineId: string;
  eligible: boolean;
  schedulable: boolean;
  status: 'ok' | 'unavailable' | 'pending_confirm';
  reason: string;
  baselineInput: number | null;
  baselineOutput: number | null;
  efficiency: number;
  configuredUnits: number;
  availableUnits: number;
  standardInput: number;
  standardOutput: number;
  availableInput: number;
  availableOutput: number;
  endpointHealthy: boolean;
  breakdown: {
    completeP: number; completeD: number; kvSupportedUnits: number; confirmedUnits: number; validNodes: number;
  };
}

function recipeUnitsPerGroup(state: V3State, line: LineRecord): { pPer: number; dPer: number; kvSupported: number; confirmed: number } {
  const recipe = state.recipes.find((r) => r.id === line.recipeId);
  const pd = recipe?.roleSpec.pd;
  const kvSupported = pd?.kvSupportedUnits ?? 1;
  const confirmed = (pd as unknown as { confirmedUnits?: number } | undefined)?.confirmedUnits ?? kvSupported;
  return {
    pPer: Math.max(1, pd?.prefill?.nodesPerUnit ?? 1),
    dPer: Math.max(1, pd?.decode?.nodesPerUnit ?? 1),
    kvSupported,
    confirmed,
  };
}

export function computeLineCapacity(state: V3State, lineId: string): LineCapacity {
  const line = state.lines.find((l) => l.id === lineId);
  const empty: LineCapacity = {
    lineId, eligible: false, schedulable: false, status: 'pending_confirm', reason: '产线不存在',
    baselineInput: null, baselineOutput: null, efficiency: state.config.extensionEfficiency,
    configuredUnits: 0, availableUnits: 0, standardInput: 0, standardOutput: 0, availableInput: 0, availableOutput: 0,
    endpointHealthy: false,
    breakdown: { completeP: 0, completeD: 0, kvSupportedUnits: 0, confirmedUnits: 0, validNodes: 0 },
  };
  if (!line) return empty;
  const fault = lineFaultInfo(state, line);
  const endpointHealthy = lineEndpointHealthy(state, line);
  const b = line.baselineSnapshot;
  if (!b) {
    return { ...empty, eligible: false, reason: '基线缺失，待确认', endpointHealthy };
  }
  const eff = state.config.extensionEfficiency;
  const usedAssignments = line.assignments;
  let configuredUnits = 0;
  let availableUnits = 0;
  let completeP = 0, completeD = 0;
  const { pPer, dPer, kvSupported, confirmed } = recipeUnitsPerGroup(state, line);
  let validNodes = 0;
  if (line.topology === 'mixed') {
    const recipe = state.recipes.find((r) => r.id === line.recipeId);
    const per = Math.max(1, recipe?.roleSpec.mixed?.nodesPerUnit ?? 1);
    configuredUnits = Math.floor(usedAssignments.filter((a) => a.role === 'mixed').length / per);
    const valid = usedAssignments.filter((a) => a.role === 'mixed' && nodeUsableForLine(state, line, a.nodeId));
    validNodes = valid.length;
    availableUnits = Math.floor(valid.length / per);
  } else {
    const pAll = usedAssignments.filter((a) => a.role === 'prefill').length;
    const dAll = usedAssignments.filter((a) => a.role === 'decode').length;
    configuredUnits = Math.min(Math.floor(pAll / pPer), Math.floor(dAll / dPer));
    completeP = Math.floor(usedAssignments.filter((a) => a.role === 'prefill' && nodeUsableForLine(state, line, a.nodeId)).length / pPer);
    completeD = Math.floor(usedAssignments.filter((a) => a.role === 'decode' && nodeUsableForLine(state, line, a.nodeId)).length / dPer);
    validNodes = usedAssignments.filter((a) => nodeUsableForLine(state, line, a.nodeId)).length;
    availableUnits = Math.min(completeP, completeD, kvSupported, confirmed);
  }
  const standardInput = b.inputThroughput * configuredUnits * eff;
  const standardOutput = b.outputThroughput * configuredUnits * eff;
  const eligible = !fault.faulted;
  const schedulable = eligible && endpointHealthy && availableUnits > 0;
  const availableInput = eligible ? b.inputThroughput * availableUnits * eff : 0;
  const availableOutput = eligible ? b.outputThroughput * availableUnits * eff : 0;
  let reason = fault.reason;
  if (!reason && !endpointHealthy) reason = '端点异常（已从调度候选排除）';
  if (!reason && availableUnits === 0) reason = '无可用完整单元';
  return {
    lineId,
    eligible,
    schedulable,
    status: eligible ? (schedulable ? 'ok' : 'unavailable') : 'unavailable',
    reason,
    baselineInput: b.inputThroughput,
    baselineOutput: b.outputThroughput,
    efficiency: eff,
    configuredUnits,
    availableUnits,
    standardInput,
    standardOutput,
    availableInput,
    availableOutput,
    endpointHealthy,
    breakdown: { completeP, completeD, kvSupportedUnits: kvSupported, confirmedUnits: confirmed, validNodes },
  };
}

export interface ServiceCapacity {
  serviceId: string;
  status: 'ok' | 'unavailable' | 'pending_confirm';
  standardInput: number;
  standardOutput: number;
  availableInput: number;
  availableOutput: number;
  schedulableLineIds: string[];
  lines: LineCapacity[];
}

export function computeServiceCapacity(state: V3State, serviceId: string): ServiceCapacity {
  const svc = state.services.find((s) => s.id === serviceId);
  if (!svc) {
    return { serviceId, status: 'unavailable', standardInput: 0, standardOutput: 0, availableInput: 0, availableOutput: 0, schedulableLineIds: [], lines: [] };
  }
  const lines = svc.lineIds.map((id) => computeLineCapacity(state, id));
  let standardInput = 0, standardOutput = 0, availableInput = 0, availableOutput = 0;
  const schedulableLineIds: string[] = [];
  let pendingConfirm = false;
  for (const l of lines) {
    const line = state.lines.find((x) => x.id === l.lineId);
    if (line && line.status !== 'offline' && line.status !== 'draft') {
      standardInput += l.standardInput;
      standardOutput += l.standardOutput;
    }
    if (l.status === 'pending_confirm') pendingConfirm = true;
    if (l.schedulable) {
      schedulableLineIds.push(l.lineId);
      availableInput += l.availableInput;
      availableOutput += l.availableOutput;
    }
  }
  // 同一物理分配经多端点只计一次：line 集合按 id 去重（lineIds 已唯一）。
  const status = pendingConfirm ? 'pending_confirm' : schedulableLineIds.length > 0 ? 'ok' : 'unavailable';
  return { serviceId, status, standardInput, standardOutput, availableInput, availableOutput, schedulableLineIds, lines };
}

export interface LedgerWindow {
  from: string;
  to: string;
  date: string;
  start: string;
  end: string;
  cInput: number;
  cOutput: number;
  lInput: number;
  lOutput: number;
  sInput: number;
  sOutput: number;
  gInput: number;
  gOutput: number;
  activeGuaranteeIds: string[];
}

export interface LedgerResult {
  serviceId: string;
  from: string;
  to: string;
  windows: LedgerWindow[];
  current: LedgerWindow | null;
  totalGInput: number;
  totalGOutput: number;
  totalLInput: number;
  totalLOutput: number;
  guarantees: GuaranteeRecord[];
  borrows: V3State['borrows'];
  lines: LineCapacity[];
}

export function guaranteeCoversAt(g: GuaranteeRecord, tMs: number): boolean {
  if (g.status !== 'active' && g.status !== 'pending') return false;
  const day = toShDay(tMs);
  if (g.startDate > day) return false;
  if (g.endDate && day > g.endDate) return false;
  if (g.allDay) return true;
  const p = shParts(tMs);
  const mins = p.h * 60 + p.min + p.s / 60;
  return mins >= dayMinutes(g.dailyStart) && mins < dayMinutes(g.dailyEnd);
}

export function guaranteeCoversWindow(g: GuaranteeRecord, aMs: number, bMs: number): boolean {
  // 窗口由切点保证在保障边界内；检查窗口起点与终点前 1ms 均覆盖（跨边界窗口不会出现）。
  if (bMs <= aMs) return false;
  const day = toShDay(aMs);
  if (g.startDate > day) return false;
  if (g.endDate && day > g.endDate) return false;
  if (g.allDay) return true;
  const s = shParts(aMs);
  const startMin = dayMinutes(g.dailyStart);
  const endMin = Math.min(1440, dayMinutes(g.dailyEnd));
  const aMin = s.h * 60 + s.min + s.s / 60;
  const bEndRel = aMin + (bMs - aMs) / 60000;
  return aMin >= startMin - 1e-6 && bEndRel <= endMin + 1e-6 && toShDay(aMs) === toShDay(bMs - 1);
}

function buildTimePoints(state: V3State, serviceId: string, fromMs: number, toMs: number): number[] {
  const pts = new Set<number>([fromMs, toMs]);
  const add = (v: number) => { if (v > fromMs && v < toMs) pts.add(v); };
  let day = toShDay(fromMs);
  const lastDay = toShDay(toMs - 1);
  let guard = 0;
  while (day <= lastDay && guard < 80) {
    guard += 1;
    const ds = dayStartMs(day);
    if (ds > fromMs && ds < toMs) pts.add(ds);
    const de = dayEndMs(day);
    if (de > fromMs && de < toMs) pts.add(de);
    for (const g of state.guarantees) {
      if (g.serviceId !== serviceId) continue;
      if (g.status !== 'active' && g.status !== 'pending') continue;
      if (g.startDate === day) add(dayStartMs(g.startDate));
      if (g.endDate && g.endDate === day) add(dayEndMs(g.endDate));
      if (!g.allDay) {
        const sMin = dayMinutes(g.dailyStart);
        const eMin = Math.min(1440, dayMinutes(g.dailyEnd));
        add(ds + sMin * 60000);
        add(ds + eMin * 60000);
      }
    }
    day = addDays(day, 1);
  }
  return [...pts].sort((a, b) => a - b);
}

export function computeLedger(
  state: V3State,
  opts: { serviceId: string; fromMs?: number; toMs?: number; excludeGuaranteeId?: string | null; lineId?: string },
): LedgerResult {
  const svc = state.services.find((s) => s.id === opts.serviceId);
  const now = parseMs(state.clock);
  const fromMs = opts.fromMs ?? dayStartMs(toShDay(now));
  const toMs = opts.toMs ?? dayEndMs(toShDay(now));
  const guarantees = state.guarantees.filter((g) => g.serviceId === opts.serviceId && g.id !== (opts.excludeGuaranteeId || ''));
  const cap = computeServiceCapacity(state, opts.serviceId);
  const lineFiltered = opts.lineId ? cap.lines.find((l) => l.lineId === opts.lineId) : null;
  const cInput = lineFiltered ? lineFiltered.availableInput : cap.availableInput;
  const cOutput = lineFiltered ? lineFiltered.availableOutput : cap.availableOutput;
  const pts = buildTimePoints(state, opts.serviceId, fromMs, toMs);
  const windows: LedgerWindow[] = [];
  for (let i = 0; i < pts.length - 1 && i < 600; i++) {
    const a = pts[i], b = pts[i + 1];
    if (b <= a) continue;
    let lInput = 0, lOutput = 0;
    const activeIds: string[] = [];
    for (const g of guarantees) {
      if (guaranteeCoversWindow(g, a, b)) {
        lInput += g.input; lOutput += g.output; activeIds.push(g.id);
      }
    }
    const sInput = Math.max(cInput - lInput, 0);
    const sOutput = Math.max(cOutput - lOutput, 0);
    const gInput = Math.max(lInput - cInput, 0);
    const gOutput = Math.max(lOutput - cOutput, 0);
    const pa = shParts(a);
    const pb = shParts(b);
    windows.push({
      from: toShIsoSafe(new Date(a).toISOString()),
      to: toShIsoSafe(new Date(b).toISOString()),
      date: pa.date,
      start: pa.time.slice(0, 5),
      end: pb.time === '00:00:00' ? '24:00' : pb.time.slice(0, 5),
      cInput, cOutput, lInput, lOutput, sInput, sOutput, gInput, gOutput, activeGuaranteeIds: activeIds,
    });
  }
  // ISO with +08:00 for display consistency
  const current = windows.find((w) => parseMs(w.from) <= now && now < parseMs(w.to)) || windows[windows.length - 1] || null;
  const totalGInput = windows.reduce((m, w) => Math.max(m, w.gInput), 0);
  const totalGOutput = windows.reduce((m, w) => Math.max(m, w.gOutput), 0);
  const totalLInput = windows.length ? Math.max(...windows.map((w) => w.lInput)) : 0;
  const totalLOutput = windows.length ? Math.max(...windows.map((w) => w.lOutput)) : 0;
  return {
    serviceId: opts.serviceId,
    from: toShIsoSafe(new Date(fromMs).toISOString()),
    to: toShIsoSafe(new Date(toMs).toISOString()),
    windows,
    current,
    totalGInput,
    totalGOutput,
    totalLInput,
    totalLOutput,
    guarantees,
    borrows: state.borrows.filter((b) => b.serviceId === opts.serviceId),
    lines: svc ? cap.lines : [],
  };
}

function toShIsoSafe(iso: string): string {
  const ms = parseMs(iso);
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 19) + '+08:00';
}

export interface BorrowCapInfo {
  appId: string;
  dept: string;
  serviceId: string;
  guaranteeId: string | null;
  allowBorrow: boolean;
  guaranteeInput: number;
  guaranteeOutput: number;
  usedInput: number;
  usedOutput: number;
  unusedInput: number;
  unusedOutput: number;
  activeBorrowInput: number;
  activeBorrowOutput: number;
  reclaimingInput: number;
  reclaimingOutput: number;
  serviceGapInput: number;
  serviceGapOutput: number;
  serviceRemainingInput: number;
  serviceRemainingOutput: number;
  maxBorrowInput: number;
  maxBorrowOutput: number;
  availableNowInput: number;
  availableNowOutput: number;
  stopNewBorrow: boolean;
  reason: string;
}

export function computeBorrowCap(state: V3State, deptOrAppId: string, serviceId: string): BorrowCapInfo {
  const dept = resolveDept(deptOrAppId, state.apps);
  const grant = state.grants.find((g) => g.serviceId === serviceId && g.status === 'active' && deptOfGrant(g, state.apps) === dept);
  const guar = state.guarantees.find((g) => g.serviceId === serviceId && g.status === 'active' && deptOfGuarantee(g, state.apps) === dept);
  const usage = state.realtimeUsage[dept] || state.realtimeUsage[deptOrAppId] || state.realtimeUsage[guar?.appId || ''] || { input: 0, output: 0 };
  const guaranteeInput = guar?.input ?? 0;
  const guaranteeOutput = guar?.output ?? 0;
  const usedInput = usage.input;
  const usedOutput = usage.output;
  const unusedInput = Math.max(guaranteeInput - usedInput, 0);
  const unusedOutput = Math.max(guaranteeOutput - usedOutput, 0);
  const active = state.borrows.filter((b) => b.serviceId === serviceId && lenderDeptOf(b, state.apps) === dept && b.status === 'active');
  const reclaiming = state.borrows.filter((b) => b.serviceId === serviceId && lenderDeptOf(b, state.apps) === dept && b.status === 'reclaiming');
  const activeBorrowInput = active.reduce((a, b) => a + b.input, 0);
  const activeBorrowOutput = active.reduce((a, b) => a + b.output, 0);
  const reclaimingInput = reclaiming.reduce((a, b) => a + b.input, 0);
  const reclaimingOutput = reclaiming.reduce((a, b) => a + b.output, 0);
  const ledger = computeLedger(state, { serviceId });
  const cur = ledger.current;
  const serviceGapInput = cur?.gInput ?? 0;
  const serviceGapOutput = cur?.gOutput ?? 0;
  const serviceRemainingInput = cur?.sInput ?? 0;
  const serviceRemainingOutput = cur?.sOutput ?? 0;
  const allowBorrow = !!(grant?.allowBorrow && guar?.allowBorrow);
  const stopNewBorrow = reclaiming.length > 0 || (state.faults.guaranteeRecover && dept === '客服部');
  const maxBorrowInput = allowBorrow && !stopNewBorrow && serviceGapInput === 0 && serviceGapOutput === 0 ? Math.min(unusedInput, serviceRemainingInput) : 0;
  const maxBorrowOutput = allowBorrow && !stopNewBorrow && serviceGapInput === 0 && serviceGapOutput === 0 ? Math.min(unusedOutput, serviceRemainingOutput) : 0;
  const availableNowInput = Math.max(maxBorrowInput - activeBorrowInput - reclaimingInput, 0);
  const availableNowOutput = Math.max(maxBorrowOutput - activeBorrowOutput - reclaimingOutput, 0);
  let reason = '可借用（未使用保障部分，受可用余量约束）';
  if (!grant) reason = '部门未授权该服务';
  else if (!guar) reason = '无生效保障，不支持借用';
  else if (!allowBorrow) reason = '原部门未开启借用许可';
  else if (stopNewBorrow) reason = '原部门需求回升：已停止新增借用，借用回收中';
  else if (serviceGapInput > 0 || serviceGapOutput > 0) reason = '服务存在保障缺口，暂停借用';
  else if (unusedInput === 0 || unusedOutput === 0) reason = '原保障无未使用余量';
  return {
    appId: guar?.appId || '', dept, serviceId, guaranteeId: guar?.id ?? null, allowBorrow,
    guaranteeInput, guaranteeOutput, usedInput, usedOutput, unusedInput, unusedOutput,
    activeBorrowInput, activeBorrowOutput, reclaimingInput, reclaimingOutput,
    serviceGapInput, serviceGapOutput, serviceRemainingInput, serviceRemainingOutput,
    maxBorrowInput, maxBorrowOutput, availableNowInput, availableNowOutput, stopNewBorrow, reason,
  };
}

export interface DemandDraft {
  appId?: string;
  dept?: string;
  modelId: string;
  versionId: string;
  serviceId: string;
  input: number;
  output: number;
  hitRatePct: number;
  startDate: string;
  endDate: string;
  dailyStart: string;
  dailyEnd: string;
}

export function evaluateDemand(
  state: V3State,
  draft: DemandDraft,
  excludeGuaranteeId?: string | null,
): DemandEvalResult {
  const svc = state.services.find((s) => s.id === draft.serviceId);
  const fromMs = dayStartMs(draft.startDate);
  const toMs = dayEndMs(draft.endDate);
  if (!svc || toMs <= fromMs || draft.endDate < draft.startDate) {
    return {
      evaluatedAt: state.clock, serviceId: draft.serviceId, windows: [], gapInput: 0, gapOutput: 0, feasible: false,
      summary: !svc ? '未找到对应模型服务，无法评估' : '保障周期不合法',
    };
  }
  const cap = computeServiceCapacity(state, draft.serviceId);
  const cInput = cap.availableInput;
  const cOutput = cap.availableOutput;
  const guarantees = state.guarantees.filter((g) => g.serviceId === draft.serviceId && g.id !== (excludeGuaranteeId || '') && (g.status === 'active' || g.status === 'pending'));
  const ptsSet = new Set<number>(buildTimePoints(state, draft.serviceId, fromMs, toMs));
  {
    const dStartMin = dayMinutes(draft.dailyStart);
    const dEndMin = Math.min(1440, dayMinutes(draft.dailyEnd));
    let day = toShDay(fromMs);
    const lastDay = toShDay(toMs - 1);
    let guard = 0;
    while (day <= lastDay && guard < 80) {
      guard += 1;
      const ds = dayStartMs(day);
      const a1 = ds + dStartMin * 60000;
      const a2 = ds + dEndMin * 60000;
      if (a1 > fromMs && a1 < toMs) ptsSet.add(a1);
      if (a2 > fromMs && a2 < toMs) ptsSet.add(a2);
      day = addDays(day, 1);
    }
  }
  const pts = [...ptsSet].sort((a, b) => a - b);
  const windows: DemandEvalWindow[] = [];
  for (let i = 0; i < pts.length - 1 && i < 600; i++) {
    const a = pts[i], b = pts[i + 1];
    if (b <= a) continue;
    // 仅评估落在需求每日时段内的窗口
    const pa = shParts(a);
    const aMin = pa.h * 60 + pa.min + pa.s / 60;
    const bEndMin = aMin + (b - a) / 60000;
    const dStart = dayMinutes(draft.dailyStart);
    const dEnd = Math.min(1440, dayMinutes(draft.dailyEnd));
    if (aMin < dStart - 1e-6 || bEndMin > dEnd + 1e-6) continue;
    let lOtherInput = 0, lOtherOutput = 0;
    for (const g of guarantees) {
      if (guaranteeCoversWindow(g, a, b)) { lOtherInput += g.input; lOtherOutput += g.output; }
    }
    const sInput = Math.max(cInput - lOtherInput, 0);
    const sOutput = Math.max(cOutput - lOtherOutput, 0);
    const gapInput = Math.max(draft.input - sInput, 0);
    const gapOutput = Math.max(draft.output - sOutput, 0);
    const pb = shParts(b);
    windows.push({
      date: pa.date,
      start: pa.time.slice(0, 5),
      end: pb.time === '00:00:00' ? '24:00' : pb.time.slice(0, 5),
      cInput, cOutput, lOtherInput, lOtherOutput, sInput, sOutput, gapInput, gapOutput,
      bottleneck: gapInput > 0 && gapOutput > 0 ? 'both' : gapInput > 0 ? 'input' : gapOutput > 0 ? 'output' : null,
    });
  }
  const gapInput = windows.reduce((m, w) => Math.max(m, w.gapInput), 0);
  const gapOutput = windows.reduce((m, w) => Math.max(m, w.gapOutput), 0);
  const feasible = windows.length > 0 && gapInput === 0 && gapOutput === 0;
  const maxSInput = windows.length ? Math.min(...windows.map((w) => w.sInput)) : Math.max(cInput, 0);
  const maxSOutput = windows.length ? Math.min(...windows.map((w) => w.sOutput)) : Math.max(cOutput, 0);
  const summary = windows.length === 0
    ? '所选时段内没有可评估窗口'
    : feasible
      ? `可分配 ${fmtInt(maxSInput)} / ${fmtInt(maxSOutput)}，需求可交付`
      : `可分配 ${fmtInt(maxSInput)} / ${fmtInt(maxSOutput)}，缺口 ${fmtInt(gapInput)} / ${fmtInt(gapOutput)}`;
  return { evaluatedAt: state.clock, serviceId: draft.serviceId, windows, gapInput, gapOutput, feasible, summary };
}

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export function evaluateDemandRecord(state: V3State, d: DemandRecord): DemandEvalResult {
  return evaluateDemand(state, d, d.guaranteeId);
}

/* ---------- 路由策略预览 ---------- */

export interface PolicyPreviewRow {
  lineId: string;
  chipLabel: string;
  healthy: boolean;
  reason: string;
  availableInput: number;
  availableOutput: number;
  weight: number;
  proportion: number;
  percentLabel: string;
}

export interface PolicyPreview {
  serviceId: string;
  type: PolicyType;
  rows: PolicyPreviewRow[];
  totalWeight: number;
  proportions: Record<string, number>;
  warnings: string[];
  healthyLineIds: string[];
}

export function previewPolicy(
  state: V3State,
  serviceId: string,
  draft?: Partial<RoutingPolicy> & { type?: PolicyType },
): PolicyPreview {
  const svc = state.services.find((s) => s.id === serviceId);
  const warnings: string[] = [];
  if (!svc) return { serviceId, type: 'capacity', rows: [], totalWeight: 0, proportions: {}, warnings: ['服务不存在'], healthyLineIds: [] };
  const type: PolicyType = draft?.type || svc.policy.type;
  const weights = draft?.weights || svc.policy.weights || {};
  const pinned = draft?.pinnedLineId !== undefined ? draft.pinnedLineId : svc.policy.pinnedLineId;
  const sample = state.config.sampleRequest;
  const cap = computeServiceCapacity(state, serviceId);
  const raw = cap.lines.map((lc) => {
    const line = state.lines.find((l) => l.id === lc.lineId);
    const healthy = lc.schedulable && lc.availableInput > 0 && lc.availableOutput > 0;
    let weight = 0;
    if (healthy) {
      if (type === 'round_robin') weight = 1;
      else if (type === 'weighted') {
        const w = Number(weights[lc.lineId]);
        if (Number.isInteger(w) && w > 0) weight = w;
        else warnings.push(`产线 ${lc.lineId} 未填写正整数权重`);
      } else if (type === 'capacity') {
        const wi = lc.availableInput / sample.inputTokens;
        const wo = lc.availableOutput / sample.outputTokens;
        weight = Math.min(wi, wo);
        if (weight <= 0) warnings.push(`产线 ${lc.lineId} 产能不足以按 5:1 请求配比分配`);
      } else if (type === 'pinned') {
        weight = pinned === lc.lineId ? 1 : 0;
      }
    }
    return { lc, line, healthy, weight };
  });
  if (type === 'weighted') {
    const healthyIds = raw.filter((r) => r.healthy).map((r) => r.lc.lineId);
    for (const id of healthyIds) {
      const w = Number(weights[id]);
      if (!Number.isInteger(w) || w <= 0) raw.find((r) => r.lc.lineId === id)!.weight = 0;
    }
  }
  if (type === 'pinned') {
    if (!pinned) warnings.push('请选择指定产线');
    else {
      const target = raw.find((r) => r.lc.lineId === pinned);
      if (!target) warnings.push(`指定产线 ${pinned} 未绑定到当前服务`);
      else if (!target.healthy) {
        const why = !target.lc.eligible ? target.lc.reason : !target.lc.endpointHealthy ? '端点异常' : '可用产能为 0';
        warnings.push(`指定产线 ${pinned} 当前不可用（${why || '不可调度'}），请求将明确失败`);
      }
    }
  }
  if (raw.every((r) => !r.healthy)) warnings.push('当前无健康端点，启用后请求将返回“无健康端点”');
  const totalWeight = raw.reduce((a, r) => a + r.weight, 0);
  const proportions: Record<string, number> = {};
  const rows: PolicyPreviewRow[] = raw.map((r) => {
    const proportion = totalWeight > 0 ? r.weight / totalWeight : 0;
    proportions[r.lc.lineId] = proportion;
    return {
      lineId: r.lc.lineId,
      chipLabel: r.line ? (state.clusters.find((c) => c.id === r.line!.clusterId)?.chipLabel || '') : '',
      healthy: r.healthy,
      reason: r.healthy ? '' : (r.lc.reason || (r.lc.availableUnits === 0 ? '不可调度' : '')),
      availableInput: r.lc.availableInput,
      availableOutput: r.lc.availableOutput,
      weight: r.weight,
      proportion,
      percentLabel: totalWeight > 0 ? `${(proportion * 100).toFixed(2)}%` : '—',
    };
  });
  return { serviceId, type, rows, totalWeight, proportions, warnings, healthyLineIds: raw.filter((r) => r.healthy).map((r) => r.lc.lineId) };
}

/** 将策略应用到新请求时使用的确定性权重调度游标（平滑加权轮询）。 */
export function pickLineForPolicy(
  preview: PolicyPreview,
  cursor: { current: Record<string, number>; rrIndex: number; count: number; lineKey?: string },
): { lineId: string | null; nextCursor: { current: Record<string, number>; rrIndex: number; count: number; lineKey?: string }; error?: string } {
  const healthy = preview.rows.filter((r) => r.weight > 0);
  if (healthy.length === 0) {
    return {
      lineId: null,
      nextCursor: { ...cursor, count: cursor.count + 1 },
      error: preview.type === 'pinned' ? '指定产线当前不可用' : '无健康端点',
    };
  }
  if (preview.type === 'round_robin') {
    const idx = cursor.rrIndex % healthy.length;
    return { lineId: healthy[idx].lineId, nextCursor: { ...cursor, rrIndex: cursor.rrIndex + 1, count: cursor.count + 1 } };
  }
  if (preview.type === 'pinned') {
    return { lineId: healthy[0].lineId, nextCursor: { ...cursor, count: cursor.count + 1 } };
  }
  // 加权（含按产能）：平滑加权轮询，健康候选权重自动归一。
  const total = healthy.reduce((a, r) => a + r.weight, 0);
  const cur: Record<string, number> = { ...cursor.current };
  for (const r of healthy) cur[r.lineId] = (cur[r.lineId] || 0) + r.weight;
  let best = healthy[0].lineId;
  let bestVal = -Infinity;
  for (const r of healthy) {
    const v = cur[r.lineId] || 0;
    if (v > bestVal) { bestVal = v; best = r.lineId; }
  }
  cur[best] = (cur[best] || 0) - total;
  return { lineId: best, nextCursor: { ...cursor, current: cur, count: cursor.count + 1 } };
}

/** 按产能分配的 9 次请求样例（5:4）用于自检与预览。 */
export function capacitySampleSequence(state: V3State, serviceId: string, n = 9): string[] {
  const preview = previewPolicy(state, serviceId, { type: 'capacity' });
  let cursor = { current: {} as Record<string, number>, rrIndex: 0, count: 0 };
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const pick = pickLineForPolicy(preview, cursor);
    cursor = pick.nextCursor;
    if (pick.lineId) out.push(pick.lineId);
  }
  return out;
}

/* ---------- 告警影响 ---------- */

export interface AlertImpact {
  serviceId?: string;
  gapInput: number;
  gapOutput: number;
  affectedAppIds: string[];
  /** 受影响部门（新口径；页面展示部门）。 */
  affectedDepts: string[];
  note: string;
}

export function computeAlertImpact(state: V3State, alert: V3State['alerts'][number]): AlertImpact {
  let serviceId = alert.impact?.serviceId;
  if (alert.type === 'node_fault' && alert.resourceId === 'L02') serviceId = 'S01';
  if (alert.type === 'endpoint' && alert.resourceId === 'L01') serviceId = 'S01';
  if (alert.type === 'gap' && !serviceId) serviceId = alert.resourceId;
  if (serviceId && state.services.some((s) => s.id === serviceId)) {
    const ledger = computeLedger(state, { serviceId });
    const cur = ledger.current;
    const activeGuarantees = cur?.activeGuaranteeIds || [];
    const activeGuaranteeRecs = state.guarantees.filter((g) => activeGuarantees.includes(g.id));
    const affectedAppIds = activeGuaranteeRecs.map((g) => g.appId).filter(Boolean);
    const affectedDepts = [...new Set(activeGuaranteeRecs.map((g) => deptOfGuarantee(g, state.apps)))];
    let note = '';
    if (alert.type === 'node_fault') {
      note = '故障占用继续计费，已保障流量出现缺口时需等待复检恢复。';
    } else if (alert.type === 'endpoint') {
      note = '网关已排除异常端点，流量切换到剩余健康端点。';
    } else if (alert.type === 'gap') {
      note = cur && (cur.gInput > 0 || cur.gOutput > 0) ? '当前窗口可用产能低于已保障量，请扩产或调整保障。' : '当前窗口保障缺口已消除。';
    }
    const liveGap = cur ? { input: cur.gInput, output: cur.gOutput } : { input: 0, output: 0 };
    if (alert.type === 'node_fault' || alert.type === 'endpoint' || alert.type === 'gap') {
      return { serviceId, gapInput: liveGap.input, gapOutput: liveGap.output, affectedAppIds, affectedDepts, note };
    }
    return { serviceId, gapInput: alert.impact?.gapInput ?? 0, gapOutput: alert.impact?.gapOutput ?? 0, affectedAppIds, affectedDepts, note };
  }
  if (alert.type === 'borrow_reclaim') {
    const svcId = alert.impact?.serviceId || alert.resourceId;
    const active = state.borrows.filter((b) => b.serviceId === svcId && (b.status === 'reclaiming' || b.status === 'active'));
    return {
      serviceId: svcId,
      gapInput: alert.impact?.gapInput ?? 0,
      gapOutput: alert.impact?.gapOutput ?? 0,
      affectedAppIds: [...new Set(active.map((b) => b.lenderAppId).concat(active.map((b) => b.borrowerAppId)))].filter(Boolean),
      affectedDepts: [...new Set(active.map((b) => lenderDeptOf(b, state.apps)).concat(active.map((b) => borrowerDeptOf(b, state.apps))))],
      note: active.some((b) => b.status === 'reclaiming')
        ? '原部门需求回升：已停止新增借用、收紧共享新请求；在途流式请求完成后归还，未归还量显示“回收中”。'
        : '借用已归还，原保障恢复正常。',
    };
  }
  return {
    serviceId,
    gapInput: alert.impact?.gapInput ?? 0,
    gapOutput: alert.impact?.gapOutput ?? 0,
    affectedAppIds: alert.impact?.appIds || [],
    affectedDepts: [],
    note: alert.impact?.note || '',
  };
}

/* ---------- 利用率与资源占用率 ---------- */

function capacityAtTime(state: V3State, serviceId: string, tMs: number): { input: number; output: number } {
  const svc = state.services.find((s) => s.id === serviceId);
  if (!svc) return { input: 0, output: 0 };
  let totalIn = 0, totalOut = 0;
  for (const lineId of svc.lineIds) {
    const line = state.lines.find((l) => l.id === lineId);
    if (!line) continue;
    const lc = computeLineCapacity(state, lineId);
    if (!lc.eligible || lc.baselineInput === null || lc.baselineOutput === null) continue;
    const occAt = state.occupancy.filter((o) => {
      if (o.lineId !== lineId) return false;
      return parseMs(o.start) <= tMs && (o.end === null || tMs < parseMs(o.end));
    });
    const nodesOk = occAt.filter((o) => nodeUsableForLine(state, line, o.nodeId));
    let units = 0;
    if (line.topology === 'mixed') {
      const recipe = state.recipes.find((r) => r.id === line.recipeId);
      const per = Math.max(1, recipe?.roleSpec.mixed?.nodesPerUnit ?? 1);
      units = Math.floor(nodesOk.filter((o) => o.role === 'mixed').length / per);
    } else {
      const { pPer, dPer, kvSupported, confirmed } = recipeUnitsPerGroup(state, line);
      const p = Math.floor(nodesOk.filter((o) => o.role === 'prefill').length / pPer);
      const d = Math.floor(nodesOk.filter((o) => o.role === 'decode').length / dPer);
      units = Math.min(p, d, kvSupported, confirmed);
    }
    totalIn += lc.baselineInput * units * state.config.extensionEfficiency;
    totalOut += lc.baselineOutput * units * state.config.extensionEfficiency;
  }
  return { input: totalIn, output: totalOut };
}

export interface UtilizationResult {
  serviceId: string;
  from: string;
  to: string;
  actualInput: number;
  actualOutput: number;
  capacityInputSeconds: number;
  capacityOutputSeconds: number;
  utilizationInput: number | null;
  utilizationOutput: number | null;
  timeline: Array<{ from: string; to: string; input: number; output: number }>;
}

export function computeUtilization(state: V3State, serviceId: string, fromMs: number, toMs: number, depts?: string[]): UtilizationResult {
  const pts = new Set<number>([fromMs, toMs]);
  for (const o of state.occupancy) {
    const s = parseMs(o.start);
    if (s > fromMs && s < toMs) pts.add(s);
    if (o.end) {
      const e = parseMs(o.end);
      if (e > fromMs && e < toMs) pts.add(e);
    }
  }
  const sorted = [...pts].sort((a, b) => a - b);
  const timeline: UtilizationResult['timeline'] = [];
  let capInSec = 0, capOutSec = 0;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (b <= a) continue;
    const cap = capacityAtTime(state, serviceId, a);
    capInSec += cap.input * ((b - a) / 1000);
    capOutSec += cap.output * ((b - a) / 1000);
    timeline.push({ from: toShIsoSafe(new Date(a).toISOString()), to: toShIsoSafe(new Date(b).toISOString()), input: cap.input, output: cap.output });
  }
  const resolvedDepts = depts ? depts.map((d) => resolveDept(d, state.apps)) : undefined;
  const usage = computeUsageForRange(state, fromMs, toMs, { serviceIds: [serviceId], depts: resolvedDepts });
  return {
    serviceId,
    from: toShIsoSafe(new Date(fromMs).toISOString()),
    to: toShIsoSafe(new Date(toMs).toISOString()),
    actualInput: usage.input,
    actualOutput: usage.output,
    capacityInputSeconds: capInSec,
    capacityOutputSeconds: capOutSec,
    utilizationInput: capInSec > 0 ? usage.input / capInSec : null,
    utilizationOutput: capOutSec > 0 ? usage.output / capOutSec : null,
    timeline,
  };
}

export function resourceOccupancyRate(state: V3State, fromMs: number, toMs: number): number | null {
  const cost = computeCostBreakdown(state, fromMs, toMs);
  const totalCh = cost.cardHours.deployed + cost.cardHours.idle;
  return totalCh > 0 ? cost.cardHours.deployed / totalCh : null;
}

/* ---------- 总览汇总 ---------- */

export type OverviewPeriod = 'today' | 'yesterday' | '7d' | '30d';

export interface OverviewMetrics {
  period: OverviewPeriod;
  from: string;
  to: string;
  dataAsOf: string;
  usage: ReturnType<typeof computeUsageForRange>;
  cost: CostBreakdown;
  snapshot: {
    factoryName: string;
    nodeCount: number;
    cardCount: number;
    runningLineCount: number;
    availableServiceCount: number;
    deployedCards: number;
    idleCards: number;
    groupedIdleCards: number;
    ungroupedCards: number;
    deployedCardHours: number;
    resourceOccupancyRate: number | null;
    byChip: Array<{ chipLabel: string; total: number; deployed: number; idle: number }>;
  };
  capacityByService: Array<{
    serviceId: string; name: string; modelName: string; modelId: string;
    standardInput: number; standardOutput: number; availableInput: number; availableOutput: number;
    guaranteedInput: number; guaranteedOutput: number; remainingInput: number; remainingOutput: number;
    gapInput: number; gapOutput: number;
  }>;
  trend: {
    granularity: 'hour' | 'day';
    points: Array<{ key: string; label: string; input: number; hit: number; output: number; total: number; simulated?: boolean }>;
  };
  openAlerts: number;
  pendingAlerts: number;
}

export function overviewRange(state: V3State, period: OverviewPeriod): { from: number; to: number } {
  const now = parseMs(state.clock);
  const today = toShDay(now);
  if (period === 'yesterday') {
    const y = addDays(today, -1);
    return { from: dayStartMs(y), to: dayEndMs(y) };
  }
  if (period === 'today') return { from: dayStartMs(today), to: Math.max(dayStartMs(today), now) };
  const days = period === '7d' ? 6 : 29;
  return { from: dayStartMs(addDays(today, -days)), to: Math.max(dayStartMs(today), now) };
}

export function computeOverview(state: V3State, period: OverviewPeriod = 'yesterday'): OverviewMetrics {
  const { from, to } = overviewRange(state, period);
  const usage = computeUsageForRange(state, from, to);
  const cost = computeCostBreakdown(state, from, to);
  const now = parseMs(state.clock);
  const factoryNodes = state.nodes.filter((n) => n.factoryId && (!state.factory || n.factoryId === state.factory.id));
  let deployedCards = 0, idleCards = 0, groupedIdleCards = 0, ungroupedCards = 0;
  const chipMap = new Map<string, { chipLabel: string; total: number; deployed: number; idle: number }>();
  for (const n of factoryNodes) {
    const occ = activeOccupancyForNode(state, n.id);
    const chip = chipMap.get(n.chipLabel) || { chipLabel: n.chipLabel, total: 0, deployed: 0, idle: 0 };
    chip.total += n.cards;
    if (occ && occ.lineId) { deployedCards += n.cards; chip.deployed += n.cards; }
    else {
      idleCards += n.cards; chip.idle += n.cards;
      if (!n.clusterId) ungroupedCards += n.cards;
      else if (n.groupId) groupedIdleCards += n.cards;
    }
    chipMap.set(n.chipLabel, chip);
  }
  const runningLineCount = state.lines.filter((l) => l.status === 'running' && !lineFaultInfo(state, l).faulted).length;
  const availableServiceCount = state.services.filter((s) => s.status === 'enabled' && computeServiceCapacity(state, s.id).schedulableLineIds.length > 0).length;
  const capacityByService: OverviewMetrics['capacityByService'] = [];
  for (const svc of state.services) {
    if (svc.status === 'disabled') continue;
    const cap = computeServiceCapacity(state, svc.id);
    const ledger = computeLedger(state, { serviceId: svc.id });
    const cur = ledger.current;
    const model = state.models.find((m) => m.id === svc.modelId);
    capacityByService.push({
      serviceId: svc.id, name: svc.displayName || svc.name, modelName: model?.name || svc.modelId, modelId: svc.modelId,
      standardInput: cap.standardInput, standardOutput: cap.standardOutput,
      availableInput: cap.availableInput, availableOutput: cap.availableOutput,
      guaranteedInput: cur?.lInput ?? 0, guaranteedOutput: cur?.lOutput ?? 0,
      remainingInput: cur?.sInput ?? 0, remainingOutput: cur?.sOutput ?? 0,
      gapInput: cur?.gInput ?? 0, gapOutput: cur?.gOutput ?? 0,
    });
  }
  let trend: OverviewMetrics['trend'];
  if (period === 'today' || period === 'yesterday') {
    const day = period === 'today' ? toShDay(now) : addDays(toShDay(now), -1);
    const useSeedDay = period === 'yesterday' && state.usageDays['2027-01-01'] && addDays(toShDay(now), -1) === '2027-01-01' ? '2027-01-01' : day;
    const hourly = computeHourlyUsage(state, useSeedDay);
    trend = {
      granularity: 'hour',
      points: hourly.points.map((p) => ({ key: String(p.hour).padStart(2, '0'), label: `${String(p.hour).padStart(2, '0')}:00`, input: p.input, hit: p.hit, output: p.output, total: p.total, simulated: hourly.simulated })),
    };
  } else {
    const dayMap = new Map<string, { input: number; hit: number; output: number; simulated: boolean }>();
    for (const r of usage.rows) {
      const cur = dayMap.get(r.day) || { input: 0, hit: 0, output: 0, simulated: r.simulated };
      cur.input += r.input; cur.hit += r.hit; cur.output += r.output; cur.simulated = cur.simulated || r.simulated;
      dayMap.set(r.day, cur);
    }
    trend = {
      granularity: 'day',
      points: [...dayMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([day, v]) => ({
        key: day, label: day.slice(5), input: v.input, hit: v.hit, output: v.output, total: v.input + v.output, simulated: v.simulated,
      })),
    };
  }
  const openAlerts = state.alerts.filter((a) => a.status !== 'closed').length;
  return {
    period,
    from: toShIsoSafe(new Date(from).toISOString()),
    to: toShIsoSafe(new Date(to).toISOString()),
    dataAsOf: period === 'today' ? state.clock : toShIsoSafe(new Date(to).toISOString()),
    usage, cost,
    snapshot: {
      factoryName: state.factory?.name || '未建厂',
      nodeCount: factoryNodes.length,
      cardCount: factoryNodes.reduce((a, n) => a + n.cards, 0),
      runningLineCount,
      availableServiceCount,
      deployedCards,
      idleCards,
      groupedIdleCards,
      ungroupedCards,
      deployedCardHours: cost.cardHours.deployed,
      resourceOccupancyRate: cost.cardHours.deployed + cost.cardHours.idle > 0 ? cost.cardHours.deployed / (cost.cardHours.deployed + cost.cardHours.idle) : null,
      byChip: [...chipMap.values()],
    },
    capacityByService,
    trend,
    openAlerts,
    pendingAlerts: state.alerts.filter((a) => a.status !== 'closed' && !a.recoveredAt).length,
  };
}

/* ---------- 导览步骤 ---------- */

export interface GuideStep {
  key: string;
  script: 'fresh' | 'ops';
  title: string;
  detail: string;
  path: string;
  done: boolean;
  visitKey?: string;
}

export function guideSteps(state: V3State, scenario: 'fresh' | 'ops'): GuideStep[] {
  const visited = (k: string) => !!state.guide.completed[k];
  const today = toShDay(parseMs(state.clock));
  const realReqs = state.requests.filter((r) => !r.isSample && !r.inAggregate);
  if (scenario === 'fresh') {
    return [
      { key: 'fresh-center', script: 'fresh', title: '登记算力中心并新建工厂', detail: 'P02 登记 DC01 与 F01，出现唯一空池', path: '/compute/centers', done: state.centers.length > 0 && !!state.factory },
      { key: 'fresh-nodes', script: 'fresh', title: '登记节点并分配给工厂', detail: '登记两台 H800 与一台 910B，勾选分配给 F01', path: '/compute/centers?tab=nodes', done: state.nodes.length >= 3 && state.nodes.some((n) => n.factoryId === state.factory?.id) },
      { key: 'fresh-cluster', script: 'fresh', title: '建集群并将 H800 整机入组', detail: 'P04 选择 H800 建集群，异构 910B 禁选；P05 创建 G-A', path: '/compute/groups', done: state.clusters.some((c) => c.status === 'ready') && state.groups.some((g) => state.nodes.some((n) => n.clusterId === g.clusterId && n.groupId === g.id && n.model === 'H800')) },
      { key: 'fresh-model', script: 'fresh', title: '登记模型 M01 V1 并校验权重地址', detail: 'P06 登记模型版本，模拟校验通过', path: '/models/repository', done: state.models.some((m) => m.versions.some((v) => v.status === 'valid')) },
      { key: 'fresh-image', script: 'fresh', title: '确认推理镜像（H800 / 910B）已启用', detail: 'P22 查看预置镜像（推理框架 vLLM 0.7.2 / MindIE 2.0.RC1）已启用', path: '/models/images', done: (state.imageVersions || []).some((img) => img.status === 'enabled') },
      { key: 'fresh-recipe', script: 'fresh', title: '选择机型与已启用镜像复制 R01 模板', detail: 'P07 先选机型 H800、再选匹配镜像复制预置模板，配方为待评测', path: '/models/recipes', done: state.recipes.length > 0 },
      { key: 'fresh-baseline', script: 'fresh', title: '录入并发布 QA 基线及配方', detail: 'P08 输入 1 台 8 卡、50,000、70%、10,000，发布基线及配方', path: '/models/baselines', done: state.baselines.some((b) => b.status === 'published') && state.recipes.some((r) => r.status === 'published') },
      { key: 'fresh-line', script: 'fresh', title: '选择 G-A 中 NV-01 部署产线', detail: 'P11 部署并完成任务，8 卡占用，部署 80 元/小时', path: '/production-line/lines', done: state.lines.some((l) => l.status === 'running') },
      { key: 'fresh-service', script: 'fresh', title: '创建模型服务并绑定启用', detail: 'P12 创建 S01，绑定产线并启用', path: '/services/bindings', done: state.services.some((s) => s.status === 'enabled' && s.lineIds.length > 0) },
      { key: 'fresh-request', script: 'fresh', title: '从模型服务在线体验直接调用', detail: 'P12 在线体验直接按服务调用（无需创建应用），返回 1,000 / 700 / 200，可在 P14 查到追踪号', path: '/services/requests', done: realReqs.some((r) => r.status === 'success' || r.status === 'failed') },
      { key: 'fresh-advance', script: 'fresh', title: '保持部署推进 1 小时', detail: '推进模拟时间 1 小时，查看租金与服务成本变化', path: '/analytics/cost', done: parseMs(state.clock) >= parseMs('2027-01-02T09:00:00+08:00') },
    ];
  }
  const l02 = state.lines.find((l) => l.id === 'L02');
  const officeDemand = state.demands.find((d) => (d.dept === '办公室' || d.appId === 'A03') && d.serviceId === 'S01');
  const officeGuar = state.guarantees.find((g) => g.demandId && deptOfGuarantee(g, state.apps) === '办公室' && g.status === 'active');
  const faultRecovered = state.alerts.some((a) => (a.code === 'L02-FAULT' || a.dedupeKey === 'L02-FAULT') && !!a.recoveredAt) || visited('ops-fault-handled');
  const opsSteps: GuideStep[] = [
    { key: 'ops-overview', script: 'ops', title: '查看昨日生产总览', detail: '确认 8 台 / 64 卡、3 条产线、2 个服务、86.4 亿、¥12,480、99.98%', path: '/overview?period=yesterday', done: visited('ops-overview'), visitKey: '/overview' },
    { key: 'ops-ledger', script: 'ops', title: '查看 S01 产能台账', detail: 'S01 剩余 100,000 / 20,000；客服部可借上限 30,000 / 6,000', path: '/capacity/ledger', done: visited('ops-ledger'), visitKey: '/capacity/ledger' },
    { key: 'ops-demand', script: 'ops', title: '为办公室新建 S01 保障需求', detail: '今天 09:00–18:00，输入 120,000、命中 70%、输出 24,000', path: '/planning/demands', done: !!officeDemand },
    { key: 'ops-eval-gap', script: 'ops', title: '评估需求发现缺口', detail: '缺口 20,000 / 4,000；点击“去扩产”', path: '/planning/demands', done: !!officeDemand?.evalResult && officeDemand.evalResult.gapInput > 0 },
    { key: 'ops-scale-l02', script: 'ops', title: '扩产 L02：G-D 加入 AS-03', detail: 'L02 变为 3 台 / 24 卡，S01 可用 220,000 / 44,000，分流比例 5:6', path: '/production-line/lines', done: !!l02 && l02.assignments.length >= 3 },
    { key: 'ops-activate', script: 'ops', title: '重新评估并确认开通保障', detail: '推进到 09:00：S01 保障 200,000 / 40,000，剩余 20,000 / 4,000', path: '/planning/demands', done: !!officeGuar },
    { key: 'ops-trial', script: 'ops', title: '办公室在线体验并查看用量', detail: '从模型服务在线体验直接调用 S01，进入 P14、P16；新增请求计入今日用量', path: '/services/requests', done: realReqs.some((r) => deptOfRequest(r, state.apps) === '办公室') },
    { key: 'ops-fault', script: 'ops', title: '注入 L02 故障并复检恢复', detail: '注入后缺口 100,000 / 20,000，告警同步 P01/P20；复检恢复后可关闭', path: '/system/alerts', done: faultRecovered },
    { key: 'ops-18', script: 'ops', title: '推进至 18:00 验证释放', detail: '18:00 后办公室时段保障失效，回到 80,000 / 16,000 保障', path: '/capacity/ledger', done: parseMs(state.clock) >= parseMs(`${today}T18:00:00+08:00`) },
  ];
  return opsSteps;
}

/* ---------- 搜索索引 ---------- */

export interface SearchHit {
  type: string;
  id: string;
  label: string;
  sub: string;
  path: string;
}

export function searchObjects(state: V3State, q: string): SearchHit[] {
  const query = q.trim().toLowerCase();
  if (!query) return [];
  const match = (...vals: Array<string | null | undefined>) => vals.some((v) => (v || '').toLowerCase().includes(query));
  const hits: SearchHit[] = [];
  const add = (type: string, id: string, label: string, sub: string, path: string) => { if (match(label, id, sub)) hits.push({ type, id, label, sub, path }); };
  for (const c of state.centers) add('算力中心', c.id, c.name, `${c.code} · ${c.region}`, `/compute/centers?id=${c.id}`);
  for (const n of state.nodes) add('节点', n.id, n.name, `${n.chipLabel} · ${n.ip}`, `/compute/pool?id=${n.id}`);
  for (const c of state.clusters) add('计算集群', c.id, c.name, `${c.id} · ${c.chipLabel}`, `/compute/clusters?id=${c.id}`);
  for (const g of state.groups) add('资源组', g.id, g.name, `${g.clusterId}`, `/compute/groups?id=${g.id}`);
  for (const m of state.models) add('模型', m.id, m.name, `${m.provider} · ${m.params} · ${labelModelCategory(m.category)}`, `/models/repository?id=${m.id}`);
  for (const r of state.recipes) add('配方', r.id, r.name, `${r.id} · ${r.chipLabel} · ${r.engine}`, `/models/recipes?id=${r.id}`);
  for (const b of state.baselines) add('QA 基线', b.id, `${b.code}`, `${b.id} · ${b.testScale.label}`, `/models/baselines?id=${b.id}`);
  for (const iv of state.imageVersions || []) {
    add('推理镜像', iv.id, iv.name, `${iv.id} · ${iv.repoUrl}:${iv.tag} · v${iv.version} · ${iv.vendor} ${iv.chipModel} · ${iv.engine} ${iv.engineVersion} · ${iv.runtime} ${iv.runtimeVersion} · ${iv.status}`, `/models/images?id=${iv.id}`);
  }
  for (const l of state.lines) add('产线', l.id, l.name, `${l.modelId} ${l.versionId} · ${l.status}`, `/production-line/lines?id=${l.id}`);
  for (const s of state.services) add('模型服务', s.id, s.displayName, `${s.callId} · ${s.status}`, `/services/bindings?id=${s.id}`);
  for (const d of state.demands) add('生产需求', d.id, d.name, `${d.dept || '—'} · ${d.serviceId} · ${d.status}`, `/planning/demands?id=${d.id}`);
  for (const r of state.requests) {
    if (r.isSample) continue;
    add('请求', r.id, r.requestNo, `${deptOfRequest(r, state.apps)} → ${r.serviceId} · ${r.status}`, `/services/requests?id=${r.id}`);
  }
  for (const al of state.alerts) add('告警', al.id, al.title, `${al.level} · ${al.status}`, `/system/alerts?id=${al.id}`);
  for (const u of state.users) add('用户', u.id, u.name, `${u.dept} · ${u.roles.join('/')}`, `/system/users?id=${u.id}`);
  return hits.slice(0, 40);
}