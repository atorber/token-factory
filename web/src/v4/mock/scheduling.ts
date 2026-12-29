/**
 * 调度域 Mock（归属：生产与调度 Track）—— P15 推理网关 / P16 调度策略 / P17 请求记录。
 * 保留基线导出兼容：schedulingSelectors、schedulingActions、call / callSimulated 与既有选择器。
 */
import type {
  Alert,
  Customer,
  Gateway,
  PolicyStrategy,
  PolicyTarget,
  ProductLine,
  ProductionLine,
  RequestAttempt,
  RequestRecord,
  SchedulingPolicy,
  UsageRecord,
  V4State,
  Vec,
} from './types';
import {
  bindingsAt,
  currentActor,
  formatInt,
  lineCapacityDetailAt,
  vIsZero,
} from './core';
import { addHours, atBeijingTime, beijingParts, hourStartIso, parseTime } from './time';
import { getRole, getState, tx } from './store';
import { isCustomerAuthorized } from './production';

export interface PolicyTargetStatus {
  lineId: string;
  code?: string;
  weight: number;
  available: boolean;
  reason?: string;
  configured?: boolean;
  bound?: boolean;
  ratio?: number;
  availableRatio?: number;
}

export interface PolicyPreview {
  ok: boolean;
  productLineId: string;
  strategy: PolicyStrategy;
  errors: string[];
  targets: PolicyTargetStatus[];
  eligible: string[];
  unavailableReasons: Array<{ lineId: string; code?: string; reason: string }>;
  expectedRatios: Array<{ lineId: string; code?: string; weight: number; ratio: number }>;
  availableRatios: Array<{ lineId: string; code?: string; weight: number; ratio: number }>;
  notes: string[];
}

export interface PolicyCandidate {
  lineId: string;
  code: string;
  name: string;
  nodeModel: string;
  bound: boolean;
  available: boolean;
  reason?: string;
  effective: Vec;
  standard: Vec;
  status: string;
  health: string;
}

export interface PolicyHistoryRow {
  policy: SchedulingPolicy;
  preview: PolicyPreview | null;
  isActive: boolean;
  restorable: boolean;
  restoredFrom?: number;
}

export interface GatewayLineView {
  lineId: string;
  code: string;
  name: string;
  nodeModel: string;
  bound: boolean;
  inPolicy: boolean;
  weight?: number;
  available: boolean;
  reason: string;
  effective: Vec;
  status: string;
  health: string;
  healthyCheck: '健康' | '已摘除';
}

export interface GatewayLineOverview {
  productLineId: string;
  productLineCode: string;
  productLineName: string;
  lifecycle: string;
  policy: SchedulingPolicy | null;
  strategyLabel: string;
  healthyTargets: number;
  totalTargets: number;
  targets: PolicyTargetStatus[];
  lines: GatewayLineView[];
  traffic: { requests: number; qps: number; rpm: number; tpm: number; processed: number };
  errors: { rejected: number; failed: number; unavailable: number; rate: number | null };
  unavailable: boolean;
}

export interface GatewayOverview {
  gateway: Gateway | null;
  entryStatus: '运行中' | '降级' | '不可用' | '未配置';
  entryTone: 'green' | 'amber' | 'red' | 'gray';
  entryNote: string;
  notice: string;
  lines: GatewayLineOverview[];
  healthChecks: Array<{ at: string; productLineId: string; productLineCode: string; lineId: string; lineCode: string; result: '健康' | '已摘除'; reason: string }>;
  traffic: { requests: number; qps: number; rpm: number; tpm: number; processed: number };
  errors: { rejected: number; failed: number; unavailable: number; rate: number | null; storedRate?: number; storedCount?: number };
  enabledCustomers: Customer[];
  productLines: ProductLine[];
}

/* ---------------- ext 持久化 ---------------- */

export interface RequestMeta {
  policyId?: string;
  policyVersion?: number;
  strategy?: PolicyStrategy;
  eligibleTargets?: PolicyTargetStatus[];
  allTargets?: PolicyTargetStatus[];
  chosenLineId?: string;
  lineCode?: string;
  reasonCode: string;
  error?: string;
  rejected?: boolean;
  unavailable?: boolean;
  simulatedAnomaly?: string;
  customerCode?: string;
  productLineCode?: string;
  clientRequestId?: string;
  usageMissing?: boolean;
  interrupted?: boolean;
  note?: string;
}

export interface AttemptStage {
  role: '混合' | 'P' | 'D';
  instanceId?: string;
  deploymentVersion?: string;
  nodeCode?: string;
  input?: number;
  hit?: number;
  output?: number;
  knownBeforeInterrupt?: number;
  unknown?: boolean;
  latencyMs?: number | null;
  status?: string;
  lineId?: string;
}

export interface AttemptSegment {
  segmentId: string;
  kind?: string;
  input?: number;
  hit?: number;
  output?: number;
  reportedAt?: string;
}

export interface AttemptMeta {
  role?: '混合' | 'P' | 'D';
  stages?: AttemptStage[];
  segments?: AttemptSegment[];
  knownBeforeInterrupt?: number;
  unknownUsage?: boolean;
  failureWork?: { input: number; hit: number; output: number };
  retryOfAttemptId?: string;
  interruptNote?: string;
}

export interface SchedulingExt {
  requestMeta?: Record<string, RequestMeta>;
  attemptMeta?: Record<string, AttemptMeta>;
  policyPreview?: Record<string, PolicyPreview>;
  policyMeta?: Record<string, { restoredFrom?: number; reason?: string }>;
  segments?: Record<string, Record<string, AttemptSegment>>;
}

function readSchedExt(s: V4State): SchedulingExt {
  const ext = s.ext as Record<string, unknown> | undefined;
  const sch = ext && typeof ext.scheduling === 'object' && ext.scheduling ? (ext.scheduling as SchedulingExt) : null;
  return sch || {};
}

function ensureSchedExt(s: V4State): SchedulingExt {
  if (!s.ext || typeof s.ext !== 'object') s.ext = {};
  if (!s.ext.scheduling || typeof s.ext.scheduling !== 'object') s.ext.scheduling = {};
  return s.ext.scheduling as SchedulingExt;
}

function usageBucketCounted(state: V4State, u: { bucketEnd?: string; live?: boolean }): boolean {
  // live 增量（模拟调用）立即计入；种子小时桶仅在 bucketEnd <= 当前时钟时计入（与 core 已实现小时桶口径一致）
  if (u.live === true) return true;
  if (!u.bucketEnd) return false;
  return parseTime(u.bucketEnd) <= parseTime(state.clock);
}

function strategyText(s: string | undefined): string {
  if (s === 'round_robin') return '轮询';
  if (s === 'weighted') return '加权轮询';
  if (s === 'pinned') return '指定生产线';
  return s || '—';
}

function findProductLine(s: V4State, idOrCode: string): ProductLine | null {
  return s.productLines.find((p) => p.id === idOrCode || p.code === idOrCode) || null;
}

function findLine(s: V4State, idOrCode: string): ProductionLine | null {
  return s.productionLines.find((l) => l.id === idOrCode || l.code === idOrCode) || null;
}

function findCustomer(s: V4State, idOrCode: string): Customer | null {
  return s.customers.find((c) => c.id === idOrCode || c.code === idOrCode) || null;
}

function lineEligibility(
  s: V4State,
  productLineId: string,
  line: ProductionLine,
  atIso: string,
  strategy?: PolicyStrategy,
  weight?: number,
): { available: boolean; reason?: string } {
  const at = parseTime(atIso);
  const bound = bindingsAt(s, productLineId, atIso).some((b) => b.line.id === line.id);
  if (!bound) return { available: false, reason: '未生效关联到该产品线' };
  if (line.status !== '生产中') {
    if (line.status === '预热中' || line.status === '部署中' || line.status === '待部署') return { available: false, reason: `待验收/预热中（${line.status}）：未通过联验不计有效产能，已摘除` };
    if (line.status === '已暂停') return { available: false, reason: '已暂停：有效产能为零，已摘除' };
    if (line.status === '已停产') return { available: false, reason: '已停产：已摘除' };
    if (line.status === '已归档') return { available: false, reason: '已归档' };
    return { available: false, reason: `生产线状态：${line.status}` };
  }
  if (line.health !== '健康') return { available: false, reason: `健康检查未通过：${line.health}，已摘除` };
  const det = lineCapacityDetailAt(s, line, atIso);
  if (det.faulted) return { available: false, reason: '健康检查失败/故障：已摘除' };
  if (det.paused) return { available: false, reason: '已暂停：已摘除' };
  if (vIsZero(det.effective)) return { available: false, reason: '有效产能为零（未验收/无健康实例），已摘除' };
  if (strategy === 'weighted' && (weight ?? 0) <= 0) return { available: false, reason: '权重非正，不参与加权分配' };
  void at;
  return { available: true };
}

function computePolicyPreview(
  state: V4State,
  input: { productLineId: string; strategy: PolicyStrategy; targets: PolicyTarget[]; atIso?: string },
): PolicyPreview {
  const at = input.atIso || state.clock;
  const pl = findProductLine(state, input.productLineId);
  const errors: string[] = [];
  const targetsOut: PolicyTargetStatus[] = [];
  const eligible: string[] = [];
  const unavailableReasons: Array<{ lineId: string; code?: string; reason: string }> = [];
  const notes: string[] = ['健康异常自动摘除、复检通过后自动重新加入', '不跨产品线；不按成本、客户、负载、语义或实时产能动态选线'];
  const strategies: PolicyStrategy[] = ['round_robin', 'weighted', 'pinned'];
  if (!pl) {
    return {
      ok: false,
      productLineId: input.productLineId,
      strategy: input.strategy,
      errors: ['产品线不存在'],
      targets: [],
      eligible: [],
      unavailableReasons: [],
      expectedRatios: [],
      availableRatios: [],
      notes,
    };
  }
  if (!strategies.includes(input.strategy)) errors.push(`未知策略类型：${String(input.strategy)}`);
  const rawTargets = Array.isArray(input.targets) ? input.targets : [];
  if (rawTargets.length === 0) errors.push('至少配置一个目标生产线');
  const seen = new Set<string>();
  const positiveWeights: Array<{ lineId: string; code?: string; weight: number }> = [];
  rawTargets.forEach((t) => {
    if (seen.has(t.lineId)) {
      errors.push(`目标生产线重复：${t.lineId}`);
      return;
    }
    seen.add(t.lineId);
    const line = findLine(state, t.lineId);
    if (!line) {
      errors.push(`生产线不存在：${t.lineId}`);
      targetsOut.push({ lineId: t.lineId, weight: t.weight ?? 1, available: false, reason: '生产线不存在', configured: true, bound: false });
      unavailableReasons.push({ lineId: t.lineId, reason: '生产线不存在' });
      return;
    }
    const activeBinding = bindingsAt(state, pl.id, at).find((b) => b.line.id === line.id);
    if (!activeBinding) {
      const other = state.lineBindings.find(
        (b) => b.status === 'active' && b.productionLineId === line.id && b.productLineId !== pl.id && (!b.effectiveTo || parseTime(b.effectiveTo) > parseTime(at)),
      );
      if (other) {
        const otherPl = findProductLine(state, other.productLineId);
        errors.push(`不跨产品线：${line.code} 已关联到 ${otherPl?.code || other.productLineId}`);
        targetsOut.push({ lineId: line.id, code: line.code, weight: t.weight ?? 1, available: false, reason: `不跨产品线：属于 ${otherPl?.code || other.productLineId}`, configured: true, bound: false });
        unavailableReasons.push({ lineId: line.id, code: line.code, reason: `不跨产品线：属于 ${otherPl?.code || other.productLineId}` });
        return;
      }
      errors.push(`${line.code} 未关联到本产品线`);
      targetsOut.push({ lineId: line.id, code: line.code, weight: t.weight ?? 1, available: false, reason: '未生效关联到该产品线', configured: true, bound: false });
      unavailableReasons.push({ lineId: line.id, code: line.code, reason: '未生效关联到该产品线' });
      return;
    }
    let weight = t.weight ?? 1;
    if (input.strategy === 'weighted') {
      if (!Number.isFinite(weight)) {
        errors.push(`${line.code} 权重非法`);
        weight = 0;
      } else if (weight < 0) {
        errors.push(`${line.code} 权重不能为负`);
      }
    } else {
      weight = 1;
    }
    const elig = lineEligibility(state, pl.id, line, at, input.strategy, weight);
    const status: PolicyTargetStatus = {
      lineId: line.id,
      code: line.code,
      weight,
      available: elig.available,
      reason: elig.reason,
      configured: true,
      bound: true,
    };
    targetsOut.push(status);
    if (elig.available) eligible.push(line.id);
    else if (elig.reason) unavailableReasons.push({ lineId: line.id, code: line.code, reason: elig.reason });
    if (input.strategy === 'weighted' && weight > 0 && Number.isFinite(weight)) positiveWeights.push({ lineId: line.id, code: line.code, weight });
  });
  if (pl.status === '已停产') errors.push('产品线已停产，不能配置调度策略');
  if (input.strategy === 'pinned') {
    if (rawTargets.length !== 1) errors.push('指定生产线策略只能配置 1 条目标生产线');
    const first = targetsOut[0];
    if (first && !first.available) {
      errors.push(`指定生产线当前不可选：${first.code || first.lineId}（${first.reason || '不可用'}）；不静默换线或换模型`);
    }
  } else if (input.strategy === 'weighted') {
    const sum = positiveWeights.reduce((a, w) => a + w.weight, 0);
    if (positiveWeights.length === 0) errors.push('加权轮询至少需要一个正权重目标');
    if (sum <= 0) errors.push('加权轮询权重之和必须为正');
    const availPos = positiveWeights.filter((w) => eligible.includes(w.lineId));
    if (availPos.length === 0) errors.push('加权轮询至少需要一个正权重的可接流健康目标');
  } else if (input.strategy === 'round_robin') {
    if (eligible.length === 0) errors.push('至少需要一个可接流的健康目标');
  }
  // 预期比例（按配置正权重；可用目标单独列出）
  const totalW = positiveWeights.reduce((a, w) => a + w.weight, 0);
  const expectedRatios = totalW > 0 ? positiveWeights.map((w) => ({ lineId: w.lineId, code: w.code, weight: w.weight, ratio: w.weight / totalW })) : [];
  const availPos = positiveWeights.filter((w) => eligible.includes(w.lineId));
  const totalAvailW = availPos.reduce((a, w) => a + w.weight, 0);
  const availableRatios = totalAvailW > 0 ? availPos.map((w) => ({ lineId: w.lineId, code: w.code, weight: w.weight, ratio: w.weight / totalAvailW })) : [];
  const ratioMap = new Map(expectedRatios.map((r) => [r.lineId, r.ratio]));
  const availRatioMap = new Map(availableRatios.map((r) => [r.lineId, r.ratio]));
  targetsOut.forEach((t) => {
    t.ratio = ratioMap.get(t.lineId);
    t.availableRatio = availRatioMap.get(t.lineId);
  });
  return {
    ok: errors.length === 0,
    productLineId: pl.id,
    strategy: input.strategy,
    errors,
    targets: targetsOut,
    eligible,
    unavailableReasons,
    expectedRatios,
    availableRatios,
    notes,
  };
}

/* ---------------- Selectors ---------------- */

export const schedulingSelectors = {
  gateway: (s: V4State) => s.gateways[0] || null,
  gateways: (s: V4State) => s.gateways,
  policies: (s: V4State) => s.policies,
  requests: (s: V4State) => s.requests,
  activePolicyOf: (s: V4State, productLineId: string): SchedulingPolicy | null => {
    const pl = findProductLine(s, productLineId);
    const key = pl ? pl.id : productLineId;
    const list = s.policies.filter((p) => p.productLineId === key && p.status === '生效');
    return list.sort((a, b) => b.version - a.version)[0] || null;
  },
  /** 各策略目标在当前时刻的可用性（健康、绑定、有效产能 > 0 且未故障/暂停/未验收）。 */
  policyTargetsAt: (s: V4State, productLineId: string, atIso?: string): PolicyTargetStatus[] => {
    const pl = findProductLine(s, productLineId);
    const key = pl ? pl.id : productLineId;
    const at = atIso || s.clock;
    const policy = schedulingSelectors.activePolicyOf(s, key);
    if (!policy) return [];
    return policy.targets.map((t) => {
      const line = findLine(s, t.lineId);
      if (!line) return { lineId: t.lineId, weight: t.weight ?? 1, available: false, reason: '生产线不存在', configured: true, bound: false };
      const elig = lineEligibility(s, key, line, at, policy.strategy, t.weight ?? 1);
      return { lineId: line.id, code: line.code, weight: t.weight ?? 1, available: elig.available, reason: elig.reason, configured: true, bound: !!bindingsAt(s, key, at).find((b) => b.line.id === line.id) };
    });
  },
  /** 当前策略下可接流的产线（轮询仅可选健康目标）。 */
  availablePolicyTargets: (s: V4State, productLineId: string, atIso?: string): string[] => {
    const pl = findProductLine(s, productLineId);
    const key = pl ? pl.id : productLineId;
    const rows = schedulingSelectors.policyTargetsAt(s, key, atIso);
    const policy = schedulingSelectors.activePolicyOf(s, key);
    if (!policy) return [];
    if (policy.strategy === 'pinned') {
      const first = rows[0];
      return first && first.available ? [first.lineId] : [];
    }
    return rows.filter((r) => r.available && (policy.strategy !== 'weighted' || (r.weight ?? 0) > 0)).map((r) => r.lineId);
  },
  policyCandidates: (s: V4State, productLineId: string): PolicyCandidate[] => {
    const pl = findProductLine(s, productLineId);
    if (!pl) return [];
    return bindingsAt(s, pl.id, s.clock).map(({ line }) => {
      const elig = lineEligibility(s, pl.id, line, s.clock);
      const det = lineCapacityDetailAt(s, line, s.clock);
      return {
        lineId: line.id,
        code: line.code,
        name: line.name,
        nodeModel: line.nodeModel,
        bound: true,
        available: elig.available,
        reason: elig.reason,
        effective: det.effective,
        standard: det.standard,
        status: line.status,
        health: line.health,
      };
    });
  },
  policyPreview: (s: V4State, input: { productLineId: string; strategy: PolicyStrategy; targets: PolicyTarget[] }) => computePolicyPreview(s, input),
  policyPreviewById: (s: V4State, policyId: string) => {
    const p = s.policies.find((x) => x.id === policyId);
    if (!p) return null;
    return computePolicyPreview(s, { productLineId: p.productLineId, strategy: p.strategy, targets: p.targets });
  },
  policyHistory: (s: V4State, productLineId: string): PolicyHistoryRow[] => {
    const pl = findProductLine(s, productLineId);
    const key = pl ? pl.id : productLineId;
    const ext = readSchedExt(s);
    const rows = s.policies.filter((p) => p.productLineId === key).sort((a, b) => b.version - a.version);
    return rows.map((policy) => ({
      policy,
      preview: ext.policyPreview?.[policy.id] || null,
      isActive: policy.status === '生效',
      restorable: policy.status !== '生效',
      restoredFrom: ext.policyMeta?.[policy.id]?.restoredFrom,
    }));
  },
  policyList: (s: V4State) =>
    s.productLines.map((pl) => {
      const active = schedulingSelectors.activePolicyOf(s, pl.id);
      const preview = active ? computePolicyPreview(s, { productLineId: pl.id, strategy: active.strategy, targets: active.targets }) : null;
      const history = schedulingSelectors.policyHistory(s, pl.id);
      const candidates = schedulingSelectors.policyCandidates(s, pl.id);
      return { productLine: pl, active, preview, history, candidates };
    }),
  requestById: (s: V4State, id: string) => s.requests.find((r) => r.id === id || r.requestId === id || r.traceId === id) || null,
  requestsOfCustomer: (s: V4State, customerId: string) => s.requests.filter((r) => r.customerId === customerId),
  requestList: (
    s: V4State,
    filters?: { keyword?: string; customerId?: string; productLineId?: string; lineId?: string; from?: string; to?: string; status?: string; result?: string },
  ): RequestRecord[] => {
    const kw = (filters?.keyword || '').trim().toLowerCase();
    const fromMs = filters?.from ? parseTime(filters.from) : null;
    const toMs = filters?.to ? parseTime(filters.to) : null;
    const custKey = filters?.customerId ? findCustomer(s, filters.customerId)?.id || filters.customerId : '';
    const plKey = filters?.productLineId ? findProductLine(s, filters.productLineId)?.id || filters.productLineId : '';
    return s.requests
      .filter((r) => {
        if (custKey && r.customerId !== custKey) return false;
        if (plKey && r.productLineId !== plKey) return false;
        if (filters?.lineId) {
          const want = filters.lineId;
          const hitLine = r.policyResult === want || r.attempts.some((a) => a.lineId === want);
          if (!hitLine) return false;
        }
        if (fromMs != null && parseTime(r.createdAt) < fromMs) return false;
        if (toMs != null && parseTime(r.createdAt) >= toMs) return false;
        if (filters?.status || filters?.result) {
          const want = filters.status || filters.result;
          if (want !== r.status && want !== '不可用') return false;
          if (want === '不可用') {
            const meta = readSchedExt(s).requestMeta?.[r.id];
            if (meta?.reasonCode !== 'NO_TARGET') return false;
          }
        }
        if (kw) {
          const c = findCustomer(s, r.customerId);
          const pl = findProductLine(s, r.productLineId);
          const lineCodes = [r.policyResult, ...r.attempts.map((a) => a.lineId)].filter(Boolean).join(' ');
          const hay = `${r.requestId} ${r.traceId} ${r.id} ${c?.code || ''} ${c?.name || ''} ${pl?.code || ''} ${pl?.name || ''} ${lineCodes} ${r.status}`.toLowerCase();
          if (!hay.includes(kw)) return false;
        }
        return true;
      })
      .sort((a, b) => parseTime(b.createdAt) - parseTime(a.createdAt));
  },
  requestByTrace: (s: V4State, traceId: string) => s.requests.find((r) => r.traceId === traceId) || null,
  requestDetail: (s: V4State, idOrTrace: string) => buildRequestDetail(s, idOrTrace),
  gatewayNotice: '基础网关不执行客户级抢占、优先调度或严格吞吐兜底；已预留不等于运行时保供。',
  gatewayOverview: (s: V4State) => buildGatewayOverview(s),
};

export interface RequestDetailAttempt {
  attempt: RequestAttempt;
  attemptNo: number;
  meta: AttemptMeta | null;
  lineCode: string;
  instanceLabel: string;
  role: string;
  deploymentVersion: string;
  stages: AttemptStage[];
  segments: AttemptSegment[];
  knownBeforeInterrupt?: number;
  unknownUsage: boolean;
  failureWork?: { input: number; hit: number; output: number };
}

export interface RequestDetail {
  request: RequestRecord;
  meta: RequestMeta;
  customerCode: string;
  customerName: string;
  productLineCode: string;
  productLineName: string;
  lineCode: string;
  resultLabel: string;
  basis: {
    strategy?: PolicyStrategy;
    strategyLabel: string;
    policyId?: string;
    policyVersion?: number;
    policyStatus?: string;
    chosenLineId?: string;
    chosenLineCode?: string;
    candidates: PolicyTargetStatus[];
    reason: string;
    reasonCode: string;
    notes: string[];
  };
  attempts: RequestDetailAttempt[];
  productionUsage: { input: number | null; hit: number | null; missInput: number | null; output: number | null; processed: number | null; knownBeforeInterrupt: number | null; unknown: boolean };
  confirmedDelivery: { input: number; hit: number; missInput: number; output: number; processed: number; note: string };
  requestUsageMatchesAttempts: boolean;
  deploymentLinks: Array<{ lineId: string; lineCode: string; version: string; path: string }>;
  attemptsList: RequestDetailAttempt[];
}

function sumAttempts(attempts: RequestAttempt[]): { input: number; hit: number; output: number; processed: number } {
  let input = 0;
  let hit = 0;
  let output = 0;
  attempts.forEach((a) => {
    input += a.input || 0;
    hit += a.hit || 0;
    output += a.output || 0;
  });
  return { input, hit, output, processed: input + output };
}

export function buildRequestDetail(state: V4State, idOrTrace: string): RequestDetail | null {
  const request = schedulingSelectors.requestById(state, idOrTrace);
  if (!request) return null;
  const ext = readSchedExt(state);
  const meta: RequestMeta = ext.requestMeta?.[request.id] || {
    reasonCode: request.status === '拒绝' ? 'REJECTED' : 'OK',
    strategy: request.strategy,
    policyVersion: request.policyVersion,
    chosenLineId: request.policyResult,
    error: request.error,
  };
  const customer = findCustomer(state, request.customerId);
  const pl = findProductLine(state, request.productLineId);
  const lineCode = (lineId?: string) => {
    const l = findLine(state, lineId || '');
    return l?.code || lineId || '—';
  };
  // 策略版本快照（历史版本保留在 state.policies）
  const policySnapshot = state.policies.find((p) => p.productLineId === request.productLineId && p.version === (meta.policyVersion ?? request.policyVersion));
  const candidates: PolicyTargetStatus[] =
    meta.allTargets ||
    meta.eligibleTargets ||
    (policySnapshot
      ? computePolicyPreview(state, { productLineId: policySnapshot.productLineId, strategy: policySnapshot.strategy, targets: policySnapshot.targets, atIso: request.createdAt }).targets
      : []);
  const strategy = meta.strategy || request.strategy || policySnapshot?.strategy;
  const attempts: RequestDetailAttempt[] = request.attempts.map((a, idx) => {
    const am = ext.attemptMeta?.[a.id] || null;
    const inst = a.instanceId ? state.instances.find((i) => i.id === a.instanceId) : undefined;
    const role = am?.role || inst?.role || '混合';
    const stages: AttemptStage[] =
      am?.stages && am.stages.length > 0
        ? am.stages
        : [
            {
              role,
              instanceId: a.instanceId,
              deploymentVersion: a.deploymentVersion || inst?.deploymentVersion || 'v1',
              nodeCode: inst ? state.nodes.find((n) => n.id === inst.nodeId)?.code : undefined,
              input: a.input,
              hit: a.hit,
              output: a.output,
              knownBeforeInterrupt: am?.knownBeforeInterrupt ?? (a.status === '中断' ? a.output : undefined),
              unknown: am?.unknownUsage || false,
              latencyMs: a.latencyMs,
              status: a.status,
              lineId: a.lineId,
            },
          ];
    const segments: AttemptSegment[] = am?.segments || ext.segments?.[request.id] && Object.values(ext.segments[request.id]) || [];
    return {
      attempt: a,
      attemptNo: idx + 1,
      meta: am,
      lineCode: lineCode(a.lineId),
      instanceLabel: a.instanceId || '—',
      role,
      deploymentVersion: a.deploymentVersion || inst?.deploymentVersion || 'v1',
      stages,
      segments,
      knownBeforeInterrupt: am?.knownBeforeInterrupt,
      unknownUsage: !!am?.unknownUsage || !!meta.usageMissing,
      failureWork: am?.failureWork,
    };
  });
  const productionUnknown = !!meta.usageMissing;
  const prodSum = sumAttempts(request.attempts);
  let productionUsage: RequestDetail['productionUsage'];
  if (productionUnknown) {
    productionUsage = { input: null, hit: null, missInput: null, output: null, processed: null, knownBeforeInterrupt: null, unknown: true };
  } else {
    const input = prodSum.input || request.input;
    const hit = Math.min(input, Math.max(0, prodSum.hit || request.hit));
    const output = prodSum.output || request.output;
    const knownBefore = attempts.some((a) => a.attempt.status === '中断') ? output : null;
    productionUsage = { input, hit, missInput: Math.max(0, input - hit), output, processed: input + output, knownBeforeInterrupt: knownBefore, unknown: false };
  }
  // 客户交付视图：仅确认交付（成功尝试的用量；失败/重试/中断已知量单列）
  const okAttempts = request.attempts.filter((a) => a.status === '成功');
  const okSum = sumAttempts(okAttempts);
  const confirmedDelivery =
    okAttempts.length > 0 && !productionUnknown
      ? {
          input: okSum.input,
          hit: Math.min(okSum.input, okSum.hit),
          missInput: Math.max(0, okSum.input - Math.min(okSum.input, okSum.hit)),
          output: okSum.output,
          processed: okSum.input + okSum.output,
          note: request.attempts.length > 1 ? '客户交付视图仅列成功尝试的确认交付；失败/超时尝试工作量单列，不重复计入' : '客户交付视图：确认交付量（生产统计含已知失败工作量）',
        }
      : {
          input: 0,
          hit: 0,
          missInput: 0,
          output: 0,
          processed: 0,
          note: productionUnknown ? '用量上报缺失：未知留空，不计入确认交付' : '无成功尝试，无可确认交付',
        };
  const reasonCode = meta.reasonCode || 'OK';
  let reason = meta.error || request.error || '';
  if (!reason) {
    if (reasonCode === 'OK') {
      reason = strategy === 'pinned'
        ? `指定生产线策略 v${meta.policyVersion ?? request.policyVersion}：选中 ${lineCode(meta.chosenLineId || request.policyResult)}（不静默换线/换模型）`
        : `${strategyText(strategy)} v${meta.policyVersion ?? request.policyVersion}：在可接流健康目标中选中 ${lineCode(meta.chosenLineId || request.policyResult)}`;
    } else {
      reason = reasonCode;
    }
  }
  const resultLabel = reasonCode === 'NO_TARGET' ? '不可用' : request.status;
  const expected = Math.max(request.input, request.hit) + request.output;
  const requestUsageMatchesAttempts = productionUnknown || attempts.length === 0 || Math.abs((prodSum.input + prodSum.output) - (request.input + request.output)) < 1e-6;
  const deploymentLinks: RequestDetail['deploymentLinks'] = [];
  const seen = new Set<string>();
  attempts.forEach((a) => {
    const lid = a.attempt.lineId;
    if (!lid) return;
    const key = `${lid}:${a.deploymentVersion}`;
    if (seen.has(key)) return;
    seen.add(key);
    deploymentLinks.push({
      lineId: lid,
      lineCode: a.lineCode,
      version: a.deploymentVersion,
      path: `/production/lines?line=${encodeURIComponent(lid)}&deployment=${encodeURIComponent(a.deploymentVersion)}`,
    });
  });
  void expected;
  return {
    request,
    meta,
    customerCode: customer?.code || request.customerId,
    customerName: customer?.name || request.customerId,
    productLineCode: pl?.code || request.productLineId,
    productLineName: pl?.name || request.productLineId,
    lineCode: lineCode(meta.chosenLineId || request.policyResult),
    resultLabel,
    basis: {
      strategy,
      strategyLabel: strategyText(strategy),
      policyId: meta.policyId || policySnapshot?.id,
      policyVersion: meta.policyVersion ?? request.policyVersion,
      policyStatus: policySnapshot ? policySnapshot.status : undefined,
      chosenLineId: meta.chosenLineId || request.policyResult,
      chosenLineCode: lineCode(meta.chosenLineId || request.policyResult),
      candidates,
      reason,
      reasonCode,
      notes: [
        '调度仅按策略：轮询 / 加权轮询 / 指定生产线；不按成本、客户、负载、语义或实时产能动态选线',
        '健康检查异常自动摘除，复检通过后重新加入；指定生产线失效明确失败，不静默换线或换模型',
      ],
    },
    attempts,
    attemptsList: attempts,
    productionUsage,
    confirmedDelivery,
    requestUsageMatchesAttempts,
    deploymentLinks,
  };
}

export function buildGatewayOverview(state: V4State): GatewayOverview {
  const gw = state.gateways[0] || null;
  const ext = readSchedExt(state);
  const pls = state.productLines;
  const nowHour = hourStartIso(state.clock);
  const bucket = state.usage.filter(
    (u) =>
      u.bucketStart === nowHour &&
      usageBucketCounted(state, u as typeof u & { live?: boolean }) &&
      (!gw || gw.productLineIds.length === 0 || gw.productLineIds.includes(u.productLineId || '')),
  );
  const reqCount = bucket.reduce((a, u) => a + (u.requests || 0), 0);
  const processed = bucket.reduce((a, u) => a + (u.input || 0) + (u.output || 0), 0);
  const traffic = {
    requests: reqCount,
    qps: reqCount / 3600,
    rpm: reqCount / 60,
    tpm: processed / 60,
    processed,
  };
  const todayStart = atBeijingTime(beijingParts(state.clock).dateStr, '00:00');
  const todayReqs = state.requests.filter((r) => parseTime(r.createdAt) >= parseTime(todayStart));
  let rejected = 0;
  let failed = 0;
  let unavailable = 0;
  todayReqs.forEach((r) => {
    const meta = ext.requestMeta?.[r.id];
    if (r.status === '拒绝') rejected += 1;
    if (r.status === '失败') failed += 1;
    if (meta?.reasonCode === 'NO_TARGET') unavailable += 1;
  });
  const errors = {
    rejected,
    failed,
    unavailable,
    rate: todayReqs.length > 0 ? (rejected + failed) / todayReqs.length : null,
    storedRate: gw?.errors?.rate,
    storedCount: gw?.errors?.count,
  };
  const lines: GatewayLineOverview[] = [];
  const healthChecks: GatewayOverview['healthChecks'] = [];
  pls.forEach((pl) => {
    const policy = schedulingSelectors.activePolicyOf(state, pl.id);
    let targets: PolicyTargetStatus[] = [];
    if (policy) {
      targets = schedulingSelectors.policyTargetsAt(state, pl.id, state.clock);
    }
    const bound = bindingsAt(state, pl.id, state.clock);
    const lineRows: GatewayLineView[] = bound.map(({ line }) => {
      const elig = lineEligibility(state, pl.id, line, state.clock, policy?.strategy, policy?.targets.find((t) => t.lineId === line.id)?.weight ?? 1);
      const det = lineCapacityDetailAt(state, line, state.clock);
      const target = policy?.targets.find((t) => t.lineId === line.id);
      return {
        lineId: line.id,
        code: line.code,
        name: line.name,
        nodeModel: line.nodeModel,
        bound: true,
        inPolicy: !!target,
        weight: target ? target.weight ?? 1 : undefined,
        available: elig.available && (!target || policy?.strategy !== 'weighted' || (target.weight ?? 0) > 0),
        reason: elig.reason || (target ? '' : '未纳入生效策略目标'),
        effective: det.effective,
        status: line.status,
        health: line.health,
        healthyCheck: elig.available ? '健康' : '已摘除',
      };
    });
    lineRows.forEach((row) => {
      healthChecks.push({
        at: state.clock,
        productLineId: pl.id,
        productLineCode: pl.code,
        lineId: row.lineId,
        lineCode: row.code,
        result: row.healthyCheck,
        reason: row.available ? '健康检查通过，可接流' : row.reason || '已摘除',
      });
    });
    const healthyTargets = targets.filter((t) => t.available && (policy?.strategy !== 'weighted' || (t.weight ?? 0) > 0)).length;
    const plReqs = state.usage.filter((u) => u.bucketStart === nowHour && u.productLineId === pl.id && usageBucketCounted(state, u as typeof u & { live?: boolean }));
    const plReqCount = plReqs.reduce((a, u) => a + (u.requests || 0), 0);
    const plProcessed = plReqs.reduce((a, u) => a + (u.input || 0) + (u.output || 0), 0);
    const plToday = todayReqs.filter((r) => r.productLineId === pl.id);
    const plRej = plToday.filter((r) => r.status === '拒绝').length;
    const plFail = plToday.filter((r) => r.status === '失败').length;
    const plUnavail = plToday.filter((r) => ext.requestMeta?.[r.id]?.reasonCode === 'NO_TARGET').length;
    lines.push({
      productLineId: pl.id,
      productLineCode: pl.code,
      productLineName: pl.name,
      lifecycle: pl.status,
      policy,
      strategyLabel: policy ? strategyText(policy.strategy) : '未配置',
      healthyTargets,
      totalTargets: policy ? policy.targets.length : 0,
      targets,
      lines: lineRows,
      traffic: { requests: plReqCount, qps: plReqCount / 3600, rpm: plReqCount / 60, tpm: plProcessed / 60, processed: plProcessed },
      errors: { rejected: plRej, failed: plFail, unavailable: plUnavail, rate: plToday.length > 0 ? (plRej + plFail) / plToday.length : null },
      unavailable: pl.status !== '已停产' && pl.status !== '待投产' && (healthyTargets === 0 || !policy),
    });
  });
  const enabled = lines.filter((l) => l.lifecycle === '已启用' || l.lifecycle === '降级');
  let entryStatus: GatewayOverview['entryStatus'];
  let entryTone: GatewayOverview['entryTone'];
  let entryNote: string;
  if (!gw || pls.length === 0) {
    entryStatus = '未配置';
    entryTone = 'gray';
    entryNote = state.factory ? '尚未创建产品线/网关入口' : '尚未创建工厂';
  } else if (enabled.length === 0) {
    entryStatus = '未配置';
    entryTone = 'gray';
    entryNote = '没有已启用产品线';
  } else {
    const anyAvail = enabled.some((l) => l.healthyTargets > 0);
    const allAvail = enabled.every((l) => l.healthyTargets > 0);
    const anyRemoved = enabled.some((l) => l.lines.some((x) => !x.available));
    if (!anyAvail) {
      entryStatus = '不可用';
      entryTone = 'red';
      entryNote = '无可用目标：所有已启用产品线的健康目标均被摘除或缺失，网关返回不可用并告警';
    } else if (!allAvail || anyRemoved) {
      entryStatus = '降级';
      entryTone = 'amber';
      entryNote = '部分目标被摘除：仍按生效策略在健康可接流目标间调度';
    } else {
      entryStatus = '运行中';
      entryTone = 'green';
      entryNote = '健康目标可接流';
    }
  }
  return {
    gateway: gw,
    entryStatus,
    entryTone,
    entryNote,
    notice: '基础网关不执行客户级抢占、优先调度或严格吞吐兜底；已预留不等于运行时保供。确认保障仅记录按时段预留的输入/输出能力，不改变运行时调度优先级。',
    lines,
    healthChecks,
    traffic,
    errors,
    enabledCustomers: state.customers.filter((c) => c.status === '正常'),
    productLines: pls,
  };
}

/* ================================================================== */
/* Actions：策略发布/恢复与模拟调用                                     */
/* ================================================================== */

export interface CallOptions {
  input?: number;
  hitRate?: number;
  hit?: number;
  output?: number;
  clientRequestId?: string;
  simulateMissingIdentity?: boolean;
  simulateUnauthorized?: boolean;
  simulateInterrupt?: boolean;
  simulateUsageMissing?: boolean;
  note?: string;
}

export interface CallResult {
  ok: boolean;
  rejected?: boolean;
  unavailable?: boolean;
  error?: string;
  reasonCode: string;
  request: RequestRecord;
  attempt: RequestAttempt | null;
  traceId: string;
  requestId: string;
  lineId: string;
  processed: number;
  missInput: number;
  alertId?: string;
  idempotent?: boolean;
}

function pickTarget(state: V4State, policy: SchedulingPolicy, available: string[]): string {
  if (available.length === 0) throw new Error('无可用目标：网关返回不可用（缺少健康可接流产线）');
  if (policy.strategy === 'pinned') {
    const wanted = policy.targets[0]?.lineId;
    if (!wanted || !available.includes(wanted)) throw new Error('指定生产线失效：不静默换线或换模型');
    return wanted;
  }
  if (policy.strategy === 'weighted') {
    const rows = policy.targets
      .filter((t) => available.includes(t.lineId) && (t.weight ?? 0) > 0)
      .map((t) => ({ lineId: t.lineId, weight: t.weight ?? 1 }));
    if (rows.length === 0) throw new Error('加权轮询策略无可选正权重目标');
    const ext = (state.ext.rr || {}) as Record<string, number>;
    const cursor = (ext[policy.productLineId] || 0) % rows.reduce((s, r) => s + Math.max(1, Math.round(r.weight)), 0);
    let acc = 0;
    let chosen = rows[0].lineId;
    for (const r of rows) {
      acc += Math.max(1, Math.round(r.weight));
      if (cursor < acc) {
        chosen = r.lineId;
        break;
      }
    }
    return chosen;
  }
  const ext = (state.ext.rr || {}) as Record<string, number>;
  const cursor = (ext[policy.productLineId] || 0) % available.length;
  return available[cursor];
}

function advanceCursor(draft: V4State, productLineId: string): void {
  const ext = (draft.ext.rr || {}) as Record<string, number>;
  ext[productLineId] = (ext[productLineId] || 0) + 1;
  draft.ext.rr = ext;
}

function syncGatewayState(draft: V4State): void {
  const gw = draft.gateways[0];
  if (!gw) return;
  const pls = draft.productLines.filter((p) => gw.productLineIds.includes(p.id));
  let healthyTotal = 0;
  let boundTotal = 0;
  const activeFlags: boolean[] = [];
  pls.forEach((pl) => {
    const bound = bindingsAt(draft, pl.id, draft.clock);
    const policy = schedulingSelectors.activePolicyOf(draft, pl.id);
    const rows = policy ? schedulingSelectors.policyTargetsAt(draft, pl.id, draft.clock) : [];
    const healthyTargets = rows.filter((r) => r.available && (policy?.strategy !== 'weighted' || (r.weight ?? 0) > 0)).length;
    const healthyLines = bound.filter(({ line }) => {
      const det = lineCapacityDetailAt(draft, line, draft.clock);
      return line.status === '生产中' && line.health === '健康' && !det.faulted && !det.paused && !vIsZero(det.effective);
    }).length;
    healthyTotal += healthyLines;
    boundTotal += bound.length;
    if (pl.status === '已启用' || pl.status === '降级') activeFlags.push(healthyTargets > 0);
  });
  gw.healthyTargets = healthyTotal;
  gw.totalTargets = boundTotal;
  if (!pls.some((p) => p.status === '已启用' || p.status === '降级')) {
    gw.status = '停用';
  } else if (activeFlags.every((x) => x)) {
    gw.status = healthyTotal === boundTotal ? '运行中' : '降级';
  } else {
    gw.status = activeFlags.some((x) => x) ? '降级' : '停用';
  }
}

function ensureNoTargetAlert(draft: V4State, pl: ProductLine, error: string): string {
  const gw = draft.gateways[0];
  const active = draft.alerts.find(
    (a) => a.ruleId === 'R-GW-NO-TARGET' && a.productLineId === pl.id && a.status !== '已恢复' && a.status !== '已关闭',
  );
  if (active) {
    active.count += 1;
    active.timeline.push({ at: draft.clock, action: '重复触发', note: error });
    return active.id;
  }
  const custIds = Array.from(
    new Set(
      draft.reservations
        .filter(
          (r) =>
            r.productLineId === pl.id &&
            r.status !== '已释放' &&
            r.status !== '已取消' &&
            parseTime(r.startIso) <= parseTime(draft.clock) &&
            parseTime(draft.clock) < parseTime(r.endIso),
        )
        .map((r) => r.customerId),
    ),
  );
  const seq = draft.seq + 1;
  const id = `AL-${draft.clock.replace(/[^0-9]/g, '').slice(0, 12)}-${String(seq).padStart(2, '0')}-${pl.code}`;
  const alert: Alert = {
    id,
    ruleId: 'R-GW-NO-TARGET',
    level: '紧急',
    status: '待确认',
    title: `网关无可用目标（${pl.code}）`,
    objectType: 'gateway',
    objectId: gw?.id || 'GW01',
    objectName: gw?.name || '推理网关',
    productLineId: pl.id,
    startedAt: draft.clock,
    recoveredAt: null,
    closedAt: null,
    count: 1,
    assignee: null,
    impactCustomers: custIds,
    impact: `${pl.code} 无健康可接流目标；网关返回不可用，已预留不等于运行时保供`,
    timeline: [{ at: draft.clock, action: '触发', note: error }],
  };
  draft.alerts.unshift(alert);
  return id;
}

function nextRequestIdentifiers(state: V4State, opts: CallOptions): { id: string; requestId: string; traceId: string } {
  const stamp = state.clock.replace(/[^0-9]/g, '').slice(0, 12);
  const usedIds = new Set(state.requests.map((r) => r.id));
  const usedReqIds = new Set(state.requests.map((r) => r.requestId));
  const usedTraces = new Set(state.requests.map((r) => r.traceId));
  let seq = state.requests.length + 1;
  let id = '';
  do {
    id = `RQ-${String(seq).padStart(3, '0')}`;
    seq += 1;
  } while (usedIds.has(id));
  let requestId = opts.clientRequestId ? opts.clientRequestId : `REQ-${stamp}-${String(state.requests.length + 1).padStart(3, '0')}`;
  if (!opts.clientRequestId) {
    let n = state.requests.length + 1;
    while (usedReqIds.has(requestId)) {
      n += 1;
      requestId = `REQ-${stamp}-${String(n).padStart(3, '0')}`;
    }
  }
  let traceId = `TR-${stamp}-${String(state.seq + 1).padStart(4, '0')}`;
  let t = state.seq + 1;
  while (usedTraces.has(traceId)) {
    t += 1;
    traceId = `TR-${stamp}-${String(t).padStart(4, '0')}`;
  }
  return { id, requestId, traceId };
}

function resultFromExisting(state: V4State, existing: RequestRecord): CallResult {
  const meta = readSchedExt(state).requestMeta?.[existing.id] || { reasonCode: existing.status === '拒绝' ? 'REJECTED' : 'OK' };
  return {
    ok: existing.status === '成功',
    rejected: existing.status === '拒绝' || existing.status === '失败',
    unavailable: meta.reasonCode === 'NO_TARGET',
    error: existing.error,
    reasonCode: meta.reasonCode || 'OK',
    request: existing,
    attempt: existing.attempts[0] || null,
    traceId: existing.traceId,
    requestId: existing.requestId,
    lineId: existing.policyResult || existing.attempts[0]?.lineId || '',
    processed: existing.processed,
    missInput: existing.missInput,
    idempotent: true,
  };
}

/**
 * 模拟调用：校验客户/产品线/授权/策略，按策略选线生成请求、尝试、用量与追踪号。
 * 默认输入 1,000、命中率 60%、输出 200 → 处理量 1,200、未命中输入 400。
 * 身份缺失/客户停用/越权/无可用目标/指定失效均落可追踪请求记录（不抛业务异常）；
 * 无可用目标同时生成网关告警。
 */
export function call(customerId: string, productLineId: string, opts: CallOptions = {}): CallResult {
  const role = getRole();
  return tx(
    (draft) => {
      const ext = ensureSchedExt(draft);
      if (opts.clientRequestId) {
        const dup = draft.requests.find((r) => r.requestId === opts.clientRequestId || ext.requestMeta?.[r.id]?.clientRequestId === opts.clientRequestId);
        if (dup) return resultFromExisting(draft, dup);
      }
      const ids = nextRequestIdentifiers(draft, opts);
      const simulatedAnomaly = opts.simulateMissingIdentity ? '缺失客户身份' : opts.simulateUnauthorized ? '越权目标' : undefined;
      const custInput = (customerId || '').trim();
      const customer = !opts.simulateMissingIdentity && custInput ? findCustomer(draft, custInput) : null;
      const pl = findProductLine(draft, productLineId || '');
      const policy = pl ? schedulingSelectors.activePolicyOf(draft, pl.id) : null;
      const targets = pl && policy ? schedulingSelectors.policyTargetsAt(draft, pl.id, draft.clock) : [];
      const availIds = policy
        ? policy.strategy === 'pinned'
          ? targets[0] && targets[0].available
            ? [targets[0].lineId]
            : []
          : targets.filter((t) => t.available && (policy.strategy !== 'weighted' || (t.weight ?? 0) > 0)).map((t) => t.lineId)
        : [];
      const reject = (
        reasonCode: string,
        error: string,
        status: RequestRecord['status'],
        failedAttempt?: RequestAttempt,
      ): CallResult => {
        const record: RequestRecord = {
          id: ids.id,
          requestId: ids.requestId,
          traceId: ids.traceId,
          customerId: customer?.id || custInput || '—',
          productLineId: pl?.id || productLineId || '—',
          policyVersion: policy?.version,
          policyResult: failedAttempt?.lineId || '',
          strategy: policy?.strategy,
          status,
          createdAt: draft.clock,
          attempts: failedAttempt ? [failedAttempt] : [],
          input: 0,
          hit: 0,
          missInput: 0,
          output: 0,
          processed: 0,
          ttftMs: null,
          tpotMs: null,
          latencyMs: failedAttempt?.latencyMs ?? null,
          error,
          note: '拒绝/不可用记录可追踪；不写入用量与处理量',
        };
        draft.requests.unshift(record);
        if (!ext.requestMeta) ext.requestMeta = {};
        ext.requestMeta[record.id] = {
          policyId: policy?.id,
          policyVersion: policy?.version,
          strategy: policy?.strategy,
          eligibleTargets: targets,
          allTargets: targets,
          chosenLineId: failedAttempt?.lineId,
          lineCode: failedAttempt?.lineId ? findLine(draft, failedAttempt.lineId)?.code : undefined,
          reasonCode,
          error,
          rejected: true,
          unavailable: reasonCode === 'NO_TARGET',
          simulatedAnomaly,
          customerCode: customer?.code,
          productLineCode: pl?.code,
          clientRequestId: opts.clientRequestId,
        };
        if (failedAttempt && !ext.attemptMeta) ext.attemptMeta = {};
        if (failedAttempt) {
          ext.attemptMeta![failedAttempt.id] = { role: '混合', stages: [], segments: [], unknownUsage: false, interruptNote: error };
        }
        let alertId: string | undefined;
        if (reasonCode === 'NO_TARGET' && pl) alertId = ensureNoTargetAlert(draft, pl, error);
        syncGatewayState(draft);
        return {
          ok: false,
          rejected: true,
          unavailable: reasonCode === 'NO_TARGET',
          error,
          reasonCode,
          request: record,
          attempt: failedAttempt || null,
          traceId: ids.traceId,
          requestId: ids.requestId,
          lineId: failedAttempt?.lineId || '',
          processed: 0,
          missInput: 0,
          alertId,
        };
      };
      if (!custInput || opts.simulateMissingIdentity || !customer) {
        return reject('MISSING_IDENTITY', '客户身份缺失，拒绝调用（身份可追踪）', '拒绝');
      }
      if (customer.status !== '正常') {
        return reject('CUSTOMER_DISABLED', `客户已停用：${customer.name}（${customer.code}），拒绝调用`, '拒绝');
      }
      if (!pl) return reject('INVALID_REQUEST', `目标产品线不存在：${productLineId}`, '拒绝');
      if (pl.status !== '已启用' && pl.status !== '降级') {
        return reject('PRODUCT_LINE_DISABLED', `目标产品线未启用：${pl.code}（${pl.status}）`, '拒绝');
      }
      if (opts.simulateUnauthorized || !isCustomerAuthorized(draft, customer.id, pl.id)) {
        return reject('UNAUTHORIZED', `目标越权：客户 ${customer.code} 未获授权访问产品线 ${pl.code}，拒绝调用`, '拒绝');
      }
      if (!policy) return reject('NO_POLICY', `产品线 ${pl.code} 缺少生效调度策略`, '拒绝');
      if (availIds.length === 0) {
        if (policy.strategy === 'pinned') {
          const wanted = policy.targets[0]?.lineId || '';
          const tStatus = targets[0];
          const line = findLine(draft, wanted);
          const reasonText = tStatus?.reason || '目标不可用';
          const err = `指定生产线失效：${line?.code || wanted}（${reasonText}）；不静默换线或换模型`;
          const failedAttempt: RequestAttempt = {
            id: `ATT-${String(draft.requests.length + 1).padStart(3, '0')}-1`,
            requestId: ids.requestId,
            lineId: wanted,
            deploymentVersion: currentDeploymentVersionOfLine(draft, line),
            status: '失败',
            input: 0,
            hit: 0,
            output: 0,
            missInput: 0,
            latencyMs: 0,
            error: err,
          };
          return reject('PINNED_FAILED', err, '失败', failedAttempt);
        }
        return reject('NO_TARGET', '无可用目标：网关返回不可用（缺少健康可接流产线）；已生成告警', '拒绝');
      }
      // 参数校验
      const input = opts.input ?? 1000;
      const output = opts.output ?? 200;
      if (!Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) {
        return reject('INVALID_REQUEST', '输入/输出用量必须为非负数值', '拒绝');
      }
      if (input === 0 && output === 0) return reject('INVALID_REQUEST', '输入输出不能同时为零', '拒绝');
      const hitRate = opts.hitRate ?? 0.6;
      if (!Number.isFinite(hitRate) || hitRate < 0 || hitRate > 1) {
        return reject('INVALID_REQUEST', '命中率必须在 0%–100% 之间', '拒绝');
      }
      let hit = opts.hit != null ? Math.round(opts.hit) : Math.round(input * hitRate);
      if (!Number.isFinite(hit) || hit < 0) return reject('INVALID_REQUEST', '命中量必须为非负数值', '拒绝');
      hit = Math.min(input, hit);
      const lineId = pickTarget(draft, policy, availIds);
      const line = findLine(draft, lineId);
      if (!line) return reject('INVALID_REQUEST', `目标生产线不存在：${lineId}`, '拒绝');
      const running = draft.instances.filter((i) => i.lineId === line.id && i.status === '运行中');
      const nonStopped = draft.instances.filter((i) => i.lineId === line.id && i.status !== '已停止');
      const inst = running.length > 0 ? running[draft.requests.length % running.length] : nonStopped[0];
      const ttft = line.id === 'L01' || line.nodeModel === 'H800' ? 286 : 342;
      const tpot = line.id === 'L01' || line.nodeModel === 'H800' ? 41 : 47;
      const latency = ttft + output * tpot;
      const interrupted = !!opts.simulateInterrupt;
      const usageMissing = !!opts.simulateUsageMissing;
      const attemptId = `ATT-${String(draft.requests.length + 1).padStart(3, '0')}-1`;
      const attempt: RequestAttempt = {
        id: attemptId,
        requestId: ids.requestId,
        lineId: line.id,
        instanceId: inst?.id,
        deploymentVersion: inst?.deploymentVersion || currentDeploymentVersionOfLine(draft, line),
        status: usageMissing ? (interrupted ? '中断' : '成功') : interrupted ? '中断' : '成功',
        input: usageMissing ? 0 : input,
        hit: usageMissing ? 0 : hit,
        output: usageMissing ? 0 : output,
        missInput: usageMissing ? 0 : input - hit,
        ttftMs: usageMissing ? null : ttft,
        tpotMs: usageMissing ? null : tpot,
        latencyMs: usageMissing ? null : interrupted ? ttft + Math.round(output * tpot * 0.5) : latency,
        error: usageMissing ? '用量上报缺失：未知留空' : interrupted ? '流式响应中断：保留中断前已知处理量，不拼接其他响应' : undefined,
      };
      const request: RequestRecord = {
        id: ids.id,
        requestId: ids.requestId,
        traceId: ids.traceId,
        customerId: customer.id,
        productLineId: pl.id,
        policyVersion: policy.version,
        policyResult: line.id,
        strategy: policy.strategy,
        status: attempt.status === '中断' ? '中断' : '成功',
        createdAt: draft.clock,
        attempts: [attempt],
        input: attempt.input || 0,
        hit: attempt.hit || 0,
        missInput: attempt.missInput || 0,
        output: attempt.output || 0,
        processed: (attempt.input || 0) + (attempt.output || 0),
        ttftMs: attempt.ttftMs ?? null,
        tpotMs: attempt.tpotMs ?? null,
        latencyMs: attempt.latencyMs ?? null,
        error: attempt.error,
        note: usageMissing
          ? '用量缺失：未知留空，不计入处理量'
          : interrupted
            ? '流式响应中断：保留已知处理量，不拼接其他响应'
            : opts.note,
      };
      draft.requests.unshift(request);
      if (!ext.requestMeta) ext.requestMeta = {};
      ext.requestMeta[request.id] = {
        policyId: policy.id,
        policyVersion: policy.version,
        strategy: policy.strategy,
        eligibleTargets: targets,
        allTargets: targets,
        chosenLineId: line.id,
        lineCode: line.code,
        reasonCode: 'OK',
        customerCode: customer.code,
        productLineCode: pl.code,
        clientRequestId: opts.clientRequestId,
        usageMissing,
        interrupted,
        note: opts.note,
      };
      if (!ext.attemptMeta) ext.attemptMeta = {};
      ext.attemptMeta[attemptId] = {
        role: inst?.role || '混合',
        stages: [
          {
            role: inst?.role || '混合',
            instanceId: inst?.id,
            deploymentVersion: attempt.deploymentVersion,
            nodeCode: inst ? draft.nodes.find((n) => n.id === inst.nodeId)?.code : undefined,
            input: attempt.input,
            hit: attempt.hit,
            output: attempt.output,
            knownBeforeInterrupt: interrupted ? attempt.output : undefined,
            unknown: usageMissing,
            latencyMs: attempt.latencyMs,
            status: attempt.status,
            lineId: line.id,
          },
        ],
        segments: usageMissing
          ? []
          : [{ segmentId: `${attemptId}:S1`, kind: '主计量', input: attempt.input, hit: attempt.hit, output: attempt.output, reportedAt: draft.clock }],
        knownBeforeInterrupt: interrupted ? attempt.output : undefined,
        unknownUsage: usageMissing,
        interruptNote: interrupted ? '流式响应中断：保留中断前已知的处理量，禁止拼接其他响应' : undefined,
      };
      if (usageMissing) {
        syncGatewayState(draft);
        return {
          ok: true,
          reasonCode: 'OK',
          request,
          attempt,
          traceId: ids.traceId,
          requestId: ids.requestId,
          lineId: line.id,
          processed: 0,
          missInput: 0,
        };
      }
      if (policy.strategy === 'round_robin' || policy.strategy === 'weighted') advanceCursor(draft, pl.id);
      // 写入当前小时用量桶
      const bucketStart = hourStartIso(draft.clock);
      const bucketEnd = addHours(bucketStart, 1);
      let bucket = draft.usage.find(
        (u) =>
          (u as typeof u & { live?: boolean }).live === true &&
          u.bucketStart === bucketStart &&
          u.lineId === line.id &&
          u.productLineId === pl.id &&
          u.customerId === customer.id,
      );
      if (!bucket) {
        bucket = {
          id: `USE-LIVE-${draft.clock.replace(/[^0-9]/g, '').slice(0, 12)}-${line.id}-${customer.id}`,
          bucketStart,
          bucketEnd,
          productLineId: pl.id,
          lineId: line.id,
          customerId: customer.id,
          requests: 0,
          accepted: 0,
          success: 0,
          failed: 0,
          timeout: 0,
          interrupted: 0,
          input: 0,
          hit: 0,
          output: 0,
          ttftAvgMs: ttft,
          tpotAvgMs: tpot,
          live: true,
        } as UsageRecord & { live?: boolean };
        draft.usage.push(bucket);
      }
      const prevReq = bucket.requests;
      bucket.requests += 1;
      bucket.accepted = (bucket.accepted || 0) + 1;
      if (interrupted) bucket.interrupted = (bucket.interrupted || 0) + 1;
      else bucket.success += 1;
      bucket.input += input;
      bucket.hit += hit;
      bucket.output += output;
      bucket.ttftAvgMs = prevReq > 0 && bucket.ttftAvgMs != null ? (bucket.ttftAvgMs * prevReq + ttft) / (prevReq + 1) : ttft;
      const prevOut = bucket.output - output;
      bucket.tpotAvgMs = prevOut > 0 && bucket.tpotAvgMs != null ? (bucket.tpotAvgMs * prevOut + tpot * output) / (prevOut + output) : tpot;
      syncGatewayState(draft);
      return {
        ok: true,
        reasonCode: 'OK',
        request,
        attempt,
        traceId: ids.traceId,
        requestId: ids.requestId,
        lineId: line.id,
        processed: input + output,
        missInput: input - hit,
      };
    },
    {
      action: '模拟调用',
      objectType: 'request',
      objectId: 'new',
      objectName: '推理网关模拟调用',
      reason: `客户 ${customerId || '（缺失）'} → 产品线 ${productLineId || '（缺失）'}（角色 ${role}）`,
      after: '生成请求、尝试与用量记录（或可追踪拒绝/不可用记录）',
    },
  );
}

function currentDeploymentVersionOfLine(state: V4State, line: ProductionLine | null): string {
  if (!line) return 'v1';
  const insts = state.instances.filter((i) => i.lineId === line.id && i.status !== '已停止');
  if (insts.length === 0) return 'v1';
  const versions = insts.map((i) => i.deploymentVersion || 'v1');
  versions.sort((a, b) => (parseInt(a.replace(/\D/g, ''), 10) || 0) - (parseInt(b.replace(/\D/g, ''), 10) || 0));
  return versions[versions.length - 1];
}

function publishPolicyInDraft(
  draft: V4State,
  payload: { productLineId: string; strategy: PolicyStrategy; targets: PolicyTarget[]; note?: string; reason?: string },
  extra?: { restoredFrom?: number; note?: string },
): SchedulingPolicy {
  const pv = computePolicyPreview(draft, { productLineId: payload.productLineId, strategy: payload.strategy, targets: payload.targets });
  if (!pv.ok) throw new Error(`策略校验未通过：${pv.errors.join('；')}`);
  const pl = findProductLine(draft, payload.productLineId);
  if (!pl) throw new Error(`产品线不存在：${payload.productLineId}`);
  const existing = draft.policies.filter((p) => p.productLineId === pl.id);
  const nextVersion = Math.max(0, ...existing.map((p) => p.version)) + 1;
  existing.forEach((p) => {
    if (p.status === '生效') p.status = '历史';
  });
  const usedIds = new Set(draft.policies.map((p) => p.id));
  let n = draft.policies.length + 1;
  let id = `POL-${String(n).padStart(2, '0')}`;
  while (usedIds.has(id)) {
    n += 1;
    id = `POL-${String(n).padStart(2, '0')}`;
  }
  const normalizedTargets: PolicyTarget[] = payload.targets.map((t) => ({
    lineId: findLine(draft, t.lineId)?.id || t.lineId,
    weight: payload.strategy === 'weighted' ? Number(t.weight ?? 1) : 1,
  }));
  const policy: SchedulingPolicy = {
    id,
    productLineId: pl.id,
    strategy: payload.strategy,
    targets: normalizedTargets,
    version: nextVersion,
    status: '生效',
    updatedAt: draft.clock,
    updatedBy: currentActor(draft, getRole()).name,
    note: extra?.note || payload.note || `${strategyText(payload.strategy)} ${normalizedTargets.map((t) => (payload.strategy === 'weighted' ? `${findLine(draft, t.lineId)?.code || t.lineId}×${t.weight}` : findLine(draft, t.lineId)?.code || t.lineId)).join('、')}`,
  };
  draft.policies.push(policy);
  const ext = ensureSchedExt(draft);
  if (!ext.policyPreview) ext.policyPreview = {};
  ext.policyPreview[policy.id] = pv;
  if (extra?.restoredFrom != null) {
    if (!ext.policyMeta) ext.policyMeta = {};
    ext.policyMeta[policy.id] = { restoredFrom: extra.restoredFrom, reason: payload.reason };
  }
  const prev = existing.filter((p) => p.status === '历史').sort((a, b) => b.version - a.version)[0];
  return policy;
}

export const schedulingActions = {
  call,
  callSimulated: call,
  simulateGatewayCall: call,

  /** 发布调度策略：先校验（至少一个可接流健康目标 / 不跨产品线 / 权重合法），保留历史版本。 */
  publishPolicy(payload: { productLineId: string; strategy: PolicyStrategy; targets: PolicyTarget[]; note?: string; reason?: string }): SchedulingPolicy {
    return tx(
      (draft) => {
        const pl = findProductLine(draft, payload?.productLineId);
        if (!pl) throw new Error(`产品线不存在：${payload?.productLineId}`);
        const before = draft.policies.filter((p) => p.productLineId === pl.id && p.status === '生效').map((p) => `v${p.version} ${strategyText(p.strategy)}`).join('、') || '无生效策略';
        const policy = publishPolicyInDraft(draft, payload);
        // 审计 after 通过 meta 固定，无法在 tx 中改 meta；写入 after 由调用方查看 policy.version
        void before;
        return policy;
      },
      {
        action: '发布调度策略',
        objectType: 'policy',
        objectName: `${findProductLine(getState(), payload?.productLineId)?.code || payload?.productLineId || ''} 策略`,
        reason: payload?.reason || '发布前校验通过',
        after: `发布 ${strategyText(payload?.strategy)} v${Math.max(1, ...getState().policies.filter((p) => p.productLineId === payload?.productLineId).map((p) => p.version)) + 1}`,
      },
    );
  },

  /** 恢复历史配置：以当前状态重新校验（至少一个可接流健康目标）；通过后作为新版本发布，旧历史保留。 */
  restorePolicyVersion(policyIdOr: string | { policyId?: string; productLineId?: string; version?: number }): SchedulingPolicy {
    return tx(
      (draft) => {
        let target: SchedulingPolicy | undefined;
        if (typeof policyIdOr === 'string') target = draft.policies.find((p) => p.id === policyIdOr);
        else {
          const pl = policyIdOr.productLineId ? findProductLine(draft, policyIdOr.productLineId) : null;
          const plKey = pl ? pl.id : policyIdOr.productLineId;
          target = draft.policies.find((p) => p.productLineId === plKey && p.version === policyIdOr.version);
        }
        if (!target) throw new Error('历史策略版本不存在');
        if (target.status === '生效') throw new Error(`v${target.version} 已是当前生效版本，无需恢复`);
        const pv = computePolicyPreview(draft, { productLineId: target.productLineId, strategy: target.strategy, targets: target.targets });
        if (!pv.ok) throw new Error(`恢复历史配置 v${target.version} 未通过重验：${pv.errors.join('；')}`);
        return publishPolicyInDraft(
          draft,
          {
            productLineId: target.productLineId,
            strategy: target.strategy,
            targets: target.targets,
            note: `恢复自 v${target.version}（重验通过）`,
            reason: `恢复历史配置 v${target.version}`,
          },
          { restoredFrom: target.version, note: `恢复自 v${target.version}（重验通过）：${strategyText(target.strategy)} ${target.targets.map((t) => findLine(draft, t.lineId)?.code || t.lineId).join('、')}` },
        );
      },
      { action: '恢复历史策略配置', objectType: 'policy', objectId: typeof policyIdOr === 'string' ? policyIdOr : String(policyIdOr?.version || ''), reason: '恢复前重验通过', after: '生成新的生效版本，历史版本保留' },
    );
  },

  /** 片段上报：同一请求内同一 segmentId 重报不累加；新片段只计一次。 */
  reportUsageSegment(requestId: string, payload: { attemptId?: string; segmentId: string; kind?: string; input?: number; hit?: number; output?: number }): { unchanged: boolean; duplicate: boolean; request: RequestRecord; segmentId: string } {
    return tx(
      (draft) => {
        const request = schedulingSelectors.requestById(draft, requestId);
        if (!request) throw new Error(`请求不存在：${requestId}`);
        const segmentId = (payload?.segmentId || '').trim();
        if (!segmentId) throw new Error('segmentId 必填');
        const ext = ensureSchedExt(draft);
        if (!ext.segments) ext.segments = {};
        const map = ext.segments[request.id] || {};
        if (map[segmentId]) {
          return { unchanged: true, duplicate: true, request, segmentId };
        }
        const seg: AttemptSegment = {
          segmentId,
          kind: payload.kind || '补充片段',
          input: Math.max(0, payload.input || 0),
          hit: Math.max(0, payload.hit || 0),
          output: Math.max(0, payload.output || 0),
          reportedAt: draft.clock,
        };
        if ((seg.input || 0) === 0 && (seg.output || 0) === 0) throw new Error('片段用量不能为空');
        seg.hit = Math.min(seg.input || 0, seg.hit || 0);
        map[segmentId] = seg;
        ext.segments[request.id] = map;
        if (!ext.attemptMeta) ext.attemptMeta = {};
        const attempt = request.attempts.find((a) => a.id === payload.attemptId) || request.attempts[0];
        const metaRef = ext.requestMeta?.[request.id];
        const wasMissing = !!metaRef?.usageMissing;
        if (attempt) {
          const am = ext.attemptMeta[attempt.id] || { role: '混合', stages: [], segments: [] };
          am.segments = [...(am.segments || []), seg];
          if (wasMissing) {
            attempt.input = seg.input;
            attempt.hit = seg.hit;
            attempt.output = seg.output;
            attempt.missInput = Math.max(0, (seg.input || 0) - (seg.hit || 0));
            am.unknownUsage = false;
          } else {
            attempt.input = (attempt.input || 0) + (seg.input || 0);
            attempt.hit = (attempt.hit || 0) + (seg.hit || 0);
            attempt.output = (attempt.output || 0) + (seg.output || 0);
            attempt.missInput = Math.max(0, (attempt.input || 0) - (attempt.hit || 0));
          }
          ext.attemptMeta[attempt.id] = am;
        }
        if (wasMissing) {
          request.input = seg.input || 0;
          request.hit = seg.hit || 0;
          request.output = seg.output || 0;
          if (metaRef) metaRef.usageMissing = false;
        } else {
          request.input += seg.input || 0;
          request.hit = Math.min(request.input, request.hit + (seg.hit || 0));
          request.output += seg.output || 0;
        }
        request.missInput = Math.max(0, request.input - request.hit);
        request.processed = request.input + request.output;
        request.note = `${request.note || ''}；补充计量片段 ${segmentId}（去重）`.replace(/^；/, '');
        // 写入对应小时用量桶（仅一次）
        const bucketStart = hourStartIso(request.createdAt);
        const bucketEnd = addHours(bucketStart, 1);
        const lineId = attempt?.lineId || request.policyResult;
        let bucket = draft.usage.find(
          (u) =>
            (u as typeof u & { live?: boolean }).live === true &&
            u.bucketStart === bucketStart &&
            u.lineId === lineId &&
            u.customerId === request.customerId,
        );
        if (!bucket) {
          const productLineId = request.productLineId;
          bucket = {
            id: `USE-LIVE-${request.createdAt.replace(/[^0-9]/g, '').slice(0, 12)}-${lineId || 'X'}-${request.customerId}`,
            bucketStart,
            bucketEnd,
            productLineId,
            lineId,
            customerId: request.customerId,
            requests: 0,
            accepted: 0,
            success: 0,
            failed: 0,
            timeout: 0,
            input: 0,
            hit: 0,
            output: 0,
            live: true,
          } as UsageRecord & { live?: boolean };
          draft.usage.push(bucket);
        }
        bucket.input += seg.input || 0;
        bucket.hit += seg.hit || 0;
        bucket.output += seg.output || 0;
        return { unchanged: false, duplicate: false, request, segmentId };
      },
      { action: '上报计量片段', objectType: 'request', objectId: requestId, reason: `片段 ${payload?.segmentId || ''}（重复上报不重复计量）`, after: '按片段去重计量' },
    );
  },
};