/**
 * 调度域 Mock（基线 stub，由「生产与调度」Track 替换扩展）。
 * 当前最小实现：策略可用目标解析（故障时仅剩健康产线）、轮询/加权/指定产线与模拟调用、用量写入。
 */
import type { RequestAttempt, RequestRecord, SchedulingPolicy, V4State } from './types';
import {
  activeReservationsAt,
  bindingsAt,
  currentActor,
  lineCapacityDetailAt,
  vIsZero,
} from './core';
import { addHours, hourStartIso, parseTime, toBeijingIso } from './time';
import { getRole, tx } from './store';

export interface PolicyTargetStatus {
  lineId: string;
  code?: string;
  weight: number;
  available: boolean;
  reason?: string;
}

export const schedulingSelectors = {
  gateway: (s: V4State) => s.gateways[0] || null,
  gateways: (s: V4State) => s.gateways,
  policies: (s: V4State) => s.policies,
  requests: (s: V4State) => s.requests,
  activePolicyOf: (s: V4State, productLineId: string): SchedulingPolicy | null => {
    const list = s.policies.filter((p) => p.productLineId === productLineId && p.status === '生效');
    return list.sort((a, b) => b.version - a.version)[0] || null;
  },
  /** 各策略目标在当前时刻的可用性（健康、绑定、有效产能 > 0 且未故障）。 */
  policyTargetsAt: (s: V4State, productLineId: string, atIso?: string): PolicyTargetStatus[] => {
    const at = atIso || s.clock;
    const policy = schedulingSelectors.activePolicyOf(s, productLineId);
    if (!policy) return [];
    return policy.targets.map((t) => {
      const line = s.productionLines.find((l) => l.id === t.lineId || l.code === t.lineId);
      if (!line) return { lineId: t.lineId, weight: t.weight ?? 1, available: false, reason: '生产线不存在' };
      const bound = bindingsAt(s, productLineId, at).some((b) => b.line.id === line.id);
      if (!bound) return { lineId: line.id, code: line.code, weight: t.weight ?? 1, available: false, reason: '未生效关联到该产品线' };
      if (line.status !== '生产中') return { lineId: line.id, code: line.code, weight: t.weight ?? 1, available: false, reason: `生产线状态：${line.status}` };
      if (line.health !== '健康') return { lineId: line.id, code: line.code, weight: t.weight ?? 1, available: false, reason: `健康状态：${line.health}` };
      const cap = lineCapacityDetailAt(s, line, at);
      if (cap.faulted || vIsZero(cap.effective)) return { lineId: line.id, code: line.code, weight: t.weight ?? 1, available: false, reason: '故障或有效产能为零' };
      return { lineId: line.id, code: line.code, weight: t.weight ?? 1, available: true };
    });
  },
  /** 当前策略下可接流的产线（轮询仅可选健康目标）。 */
  availablePolicyTargets: (s: V4State, productLineId: string, atIso?: string): string[] => {
    const rows = schedulingSelectors.policyTargetsAt(s, productLineId, atIso);
    const policy = schedulingSelectors.activePolicyOf(s, productLineId);
    if (!policy) return [];
    if (policy.strategy === 'pinned') {
      const first = rows[0];
      return first && first.available ? [first.lineId] : [];
    }
    return rows.filter((r) => r.available && (policy.strategy !== 'weighted' || r.weight > 0)).map((r) => r.lineId);
  },
  requestById: (s: V4State, id: string) => s.requests.find((r) => r.id === id || r.requestId === id || r.traceId === id) || null,
  requestsOfCustomer: (s: V4State, customerId: string) => s.requests.filter((r) => r.customerId === customerId),
};

export interface CallResult {
  request: RequestRecord;
  attempt: RequestAttempt;
  traceId: string;
  requestId: string;
  lineId: string;
  processed: number;
  missInput: number;
}

export interface CallOptions {
  input?: number;
  hitRate?: number;
  output?: number;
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
  // round_robin
  const ext = (state.ext.rr || {}) as Record<string, number>;
  const cursor = (ext[policy.productLineId] || 0) % available.length;
  return available[cursor];
}

/**
 * 模拟调用：校验客户/产品线/策略，按策略选线生成请求、尝试、用量与追踪号。
 * 默认输入 1,000、命中率 60%、输出 200 → 处理量 1,200、未命中输入 400。
 */
export function call(customerId: string, productLineId: string, opts: CallOptions = {}): CallResult {
  const role = getRole();
  return tx(
    (draft) => {
      const customer = draft.customers.find((c) => c.id === customerId || c.code === customerId);
      if (!customer) throw new Error(`客户身份缺失或不存在：${customerId}`);
      if (customer.status !== '正常') throw new Error(`客户已停用：${customer.name}`);
      const pl = draft.productLines.find((p) => p.id === productLineId || p.code === productLineId);
      if (!pl) throw new Error(`目标产品线不存在：${productLineId}`);
      if (pl.status !== '已启用') throw new Error(`目标产品线未启用：${pl.status}`);
      const policy = schedulingSelectors.activePolicyOf(draft, pl.id);
      if (!policy) throw new Error('产品线缺少生效调度策略');
      // 策略目标需要与状态一致（使用 draft 内部计算）
      const targets = schedulingSelectors.policyTargetsAt(draft, pl.id, draft.clock);
      const availIds = policy.strategy === 'pinned'
        ? (targets[0] && targets[0].available ? [targets[0].lineId] : [])
        : targets.filter((t) => t.available && (policy.strategy !== 'weighted' || t.weight > 0)).map((t) => t.lineId);
      if (availIds.length === 0) {
        throw new Error('无可用目标：网关返回不可用（所有目标均被摘除或故障）');
      }
      const lineId = pickTarget(draft, policy, availIds);
      const line = draft.productionLines.find((l) => l.id === lineId);
      if (!line) throw new Error(`目标生产线不存在：${lineId}`);
      const inst = draft.instances.find((i) => i.lineId === line.id && i.status === '运行中');
      const input = Math.max(0, Math.round(opts.input ?? 1000));
      const hitRate = Math.min(1, Math.max(0, opts.hitRate ?? 0.6));
      const hit = Math.round(input * hitRate);
      const output = Math.max(0, Math.round(opts.output ?? 200));
      if (input === 0 && output === 0) throw new Error('输入输出不能同时为零');
      const ttft = line.id === 'L01' ? 286 : 342;
      const tpot = line.id === 'L01' ? 41 : 47;
      const latency = ttft + output * tpot;
      const seq = draft.requests.length + 1;
      const stamp = draft.clock.replace(/[^0-9]/g, '').slice(0, 12);
      const requestId = `REQ-${stamp}-${String(seq).padStart(3, '0')}`;
      const traceId = `TR-${stamp}-${String(draft.seq + 1).padStart(4, '0')}`;
      const request: RequestRecord = {
        id: `RQ-${String(seq).padStart(3, '0')}`,
        requestId,
        traceId,
        customerId: customer.id,
        productLineId: pl.id,
        policyVersion: policy.version,
        policyResult: line.id,
        strategy: policy.strategy,
        status: '成功',
        createdAt: draft.clock,
        attempts: [],
        input,
        hit,
        missInput: input - hit,
        output,
        processed: input + output,
        ttftMs: ttft,
        tpotMs: tpot,
        latencyMs: latency,
      };
      const attempt: RequestAttempt = {
        id: `ATT-${String(seq).padStart(3, '0')}-1`,
        requestId,
        lineId: line.id,
        instanceId: inst?.id,
        deploymentVersion: inst?.deploymentVersion || 'v1',
        status: '成功',
        input,
        hit,
        output,
        missInput: input - hit,
        ttftMs: ttft,
        tpotMs: tpot,
        latencyMs: latency,
      };
      request.attempts = [attempt];
      draft.requests.unshift(request);

      // 轮询/加权游标推进
      if (policy.strategy === 'round_robin') {
        const ext = (draft.ext.rr || {}) as Record<string, number>;
        ext[pl.id] = (ext[pl.id] || 0) + 1;
        draft.ext.rr = ext;
      } else if (policy.strategy === 'weighted') {
        const ext = (draft.ext.rr || {}) as Record<string, number>;
        ext[pl.id] = (ext[pl.id] || 0) + 1;
        draft.ext.rr = ext;
      }

      // 写入当前小时用量桶
      const bucketStart = hourStartIso(draft.clock);
      const bucketEnd = addHours(bucketStart, 1);
      let bucket = draft.usage.find(
        (u) => u.bucketStart === bucketStart && u.lineId === line.id && u.productLineId === pl.id && u.customerId === customer.id,
      );
      if (!bucket) {
        bucket = {
          id: `USE-${stamp}-${line.id}-${customer.id}`,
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
          input: 0,
          hit: 0,
          output: 0,
          ttftAvgMs: ttft,
          tpotAvgMs: tpot,
        };
        draft.usage.push(bucket);
      }
      const prevReq = bucket.requests;
      bucket.requests += 1;
      bucket.accepted = (bucket.accepted || 0) + 1;
      bucket.success += 1;
      bucket.input += input;
      bucket.hit += hit;
      bucket.output += output;
      bucket.ttftAvgMs = prevReq > 0 && bucket.ttftAvgMs != null ? (bucket.ttftAvgMs * prevReq + ttft) / (prevReq + 1) : ttft;
      const prevOut = bucket.output - output;
      bucket.tpotAvgMs = prevOut > 0 && bucket.tpotAvgMs != null ? (bucket.tpotAvgMs * prevOut + tpot * output) / (prevOut + output) : tpot;

      return {
        request,
        attempt,
        traceId,
        requestId,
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
      reason: `客户 ${customerId} → 产品线 ${productLineId}（角色 ${role}）`,
      after: '生成请求、尝试与用量记录',
    },
  );
}

export const schedulingActions = {
  call,
  callSimulated: call,
};

export const schedulingStubsNote = 'scheduling.ts 为基线最小实现，后续由生产与调度 Track 扩展（策略发布/预览/健康摘除等）。';

void activeReservationsAt;
void currentActor;
void parseTime;
void toBeijingIso;