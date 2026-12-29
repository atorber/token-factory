import React from 'react';
import { Tag } from '../../shell/ui';
import type {
  GrantRecord, GuaranteeRecord, LineRecord, PolicyType, RequestRecord,
  RoutingPolicy, ServiceRecord, V3State,
} from '../../mock';
import { formatShDateTime, formatShDate, parseMs, toShDay } from '../../mock';

export type Tone = 'ok' | 'err' | 'warn' | 'info' | 'brand' | 'ghost';

export const POLICY_LABELS: Record<PolicyType, string> = {
  round_robin: '轮询',
  weighted: '加权轮询',
  capacity: '按产能分配',
  pinned: '指定产线',
};

export const POLICY_DESCS: Record<PolicyType, string> = {
  round_robin: '按稳定产线顺序循环，跳过不可用产线',
  weighted: '正整数权重按周期分配请求数，健康候选重新归一',
  capacity: '按样例请求 1000/200（5:1）计算 min(可用输入/1000, 可用输出/200) 权重',
  pinned: '固定到目标运行产线；目标不可用时明确失败',
};

export function policyLabel(p: Partial<RoutingPolicy> | null | undefined): string {
  if (!p) return '—';
  const base = POLICY_LABELS[p.type || 'capacity'] || p.type || '—';
  if (p.type === 'pinned' && p.pinnedLineId) return `${base} · ${p.pinnedLineId}`;
  if (p.type === 'weighted') {
    const parts = Object.entries(p.weights || {})
      .filter(([, v]) => Number(v) > 0)
      .map(([k, v]) => `${k}=${v}`);
    if (parts.length) return `${base}（${parts.join(' / ')}）`;
  }
  return base;
}

export function statusTone(status: string | null | undefined): Tone {
  const s = status || '';
  if (['enabled', 'success', 'active', 'running', 'valid', 'ready', 'published', 'healthy'].includes(s)) return 'ok';
  if (['failed', 'rejected', 'invalid', 'revoked', 'expired', 'disabled', 'offline', 'destroyed'].includes(s)) return 'err';
  if (['draft', 'pending', 'pending_eval', 'approved', 'accepted', 'stopped', 'maintenance', 'reclaiming', 'returned', 'pending_activation'].includes(s)) return 'warn';
  return 'ghost';
}

export function serviceStatusLabel(status: string): string {
  if (status === 'enabled') return '已启用';
  if (status === 'disabled') return '已停用';
  if (status === 'draft') return '草稿';
  return status;
}

export function grantModeLabel(mode: string): string {
  return mode === 'guarantee' ? '保障授权' : '共享授权';
}

export function requestStatusMeta(r: RequestRecord): { label: string; tone: Tone; isSample: boolean; isRunning: boolean } {
  const isSample = !!r.isSample || !!r.inAggregate;
  if (isSample) return { label: '汇总样本', tone: 'info', isSample: true, isRunning: false };
  if (r.status === 'success') return { label: '成功', tone: 'ok', isSample: false, isRunning: false };
  if (r.status === 'failed') return { label: r.streamingInterrupted ? '失败（流式中断）' : '失败', tone: 'err', isSample: false, isRunning: false };
  if (r.status === 'rejected') return { label: '已拒绝', tone: 'warn', isSample: false, isRunning: false };
  if (r.status === 'running' || r.status === 'accepted') return { label: '执行中', tone: 'info', isSample: false, isRunning: true };
  return { label: r.status, tone: 'ghost', isSample: false, isRunning: false };
}

export function serviceModelText(state: V3State, svc: Pick<ServiceRecord, 'modelId' | 'versionId'>): string {
  const model = state.models.find((m) => m.id === svc.modelId);
  const ver = model?.versions.find((v) => v.id === svc.versionId);
  return `${model?.name || svc.modelId} ${ver?.version || svc.versionId}`;
}

export function serviceModelShort(state: V3State, svc: Pick<ServiceRecord, 'modelId' | 'versionId'>): string {
  return `${svc.modelId} ${svc.versionId}`;
}

export function lineModelText(state: V3State, line: Pick<LineRecord, 'modelId' | 'versionId'>): string {
  const model = state.models.find((m) => m.id === line.modelId);
  const ver = model?.versions.find((v) => v.id === line.versionId);
  return `${model?.name || line.modelId} ${ver?.version || line.versionId}`;
}

export function lineChipLabel(state: V3State, line: LineRecord): string {
  return state.clusters.find((c) => c.id === line.clusterId)?.chipLabel || '—';
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = parseMs(iso);
  if (!Number.isFinite(ms)) return iso;
  return formatShDateTime(ms);
}

export function fmtDateOnly(iso: string | null | undefined): string {
  if (!iso) return '长期有效';
  const ms = parseMs(iso);
  if (!Number.isFinite(ms)) return iso;
  return formatShDate(ms);
}

export function fmtDateRange(fromIso: string, toIso: string | null): string {
  return `${fmtDateOnly(fromIso)} ~ ${toIso ? fmtDateOnly(toIso) : '长期'}`;
}

export function validPeriodText(g: Pick<GrantRecord, 'validFrom' | 'validTo'>, state?: V3State): string {
  const from = fmtDateOnly(g.validFrom);
  const to = g.validTo ? fmtDateOnly(g.validTo) : '长期';
  void state;
  return `${from} ~ ${to}`;
}

export function todayOf(state: V3State): string {
  return toShDay(parseMs(state.clock));
}

export function serviceShortName(state: V3State, serviceId: string): string {
  const s = state.services.find((x) => x.id === serviceId);
  return s ? `${s.id} ${s.callId}` : serviceId;
}

export function serviceDisplayName(state: V3State, serviceId: string): string {
  const s = state.services.find((x) => x.id === serviceId);
  return s ? `${s.displayName || s.callId}` : serviceId;
}

export function findActiveGuarantee(state: V3State, grant: GrantRecord): GuaranteeRecord | undefined {
  return state.guarantees.find((g) => g.grantId === grant.id && g.status === 'active');
}

export function findGrantGuarantees(state: V3State, grant: GrantRecord): GuaranteeRecord[] {
  return state.guarantees.filter((g) => g.grantId === grant.id);
}

export function copyText(text: string): Promise<boolean> {
  const fallback = (): boolean => {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  };
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => fallback());
  }
  return Promise.resolve(fallback());
}

/** 纯函数：判断产线是否可绑定到服务，返回失败原因（用于页面提示；最终仍以 action 校验为准）。 */
export function lineBindCheck(state: V3State, svc: Pick<ServiceRecord, 'id' | 'modelId' | 'versionId' | 'lineIds'>, line: LineRecord): { ok: boolean; reason: string } {
  if (svc.lineIds.includes(line.id) || line.serviceId === svc.id) return { ok: true, reason: '已绑定当前服务' };
  if (line.modelId !== svc.modelId || line.versionId !== svc.versionId) {
    return { ok: false, reason: `模型版本不一致（产线 ${line.modelId} ${line.versionId}，服务 ${svc.modelId} ${svc.versionId}）` };
  }
  if (line.status !== 'running') {
    const map: Record<string, string> = {
      draft: '草稿', stopped: '已停止', failed: '失败', offline: '已下线', deploying: '部署中', prewarming: '预热中', maintenance: '维护中',
    };
    return { ok: false, reason: `产线${map[line.status] || line.status}，仅运行中产线可绑定` };
  }
  if (line.id === 'L02' && state.faults.l02Fault) return { ok: false, reason: '产线故障（L02 故障注入）' };
  if (line.pendingScale) return { ok: false, reason: '存在扩容失败待清理占用' };
  if (line.serviceId && line.serviceId !== svc.id) {
    return { ok: false, reason: `已绑定其他服务 ${line.serviceId}，同一时刻一条产线至多归属一个服务` };
  }
  return { ok: true, reason: '可绑定' };
}

/** 产线关联配方的推理镜像与框架信息（只读展示）。 */
export function lineImageInfo(state: V3State, line: Pick<LineRecord, 'recipeId'>): { imageId: string; imageName: string; engine: string; engineVersion: string; runtime: string; runtimeVersion: string } {
  const recipe = state.recipes.find((r) => r.id === line.recipeId);
  const iv = recipe?.imageVersionId
    ? (state.imageVersions || []).find((x) => x.id === recipe.imageVersionId)
    : undefined;
  return {
    imageId: iv?.id || recipe?.imageVersionId || '—',
    imageName: iv?.name || '',
    engine: iv?.engine || recipe?.engine || '—',
    engineVersion: iv?.engineVersion || recipe?.engineVersion || '',
    runtime: iv?.runtime || recipe?.runtime || '—',
    runtimeVersion: iv?.runtimeVersion || recipe?.runtimeVersion || '',
  };
}

/** 服务首条绑定产线（无则按服务模型版本匹配任一配方）的镜像/推理框架信息。 */
export function serviceImageInfo(state: V3State, svc: ServiceRecord): { imageId: string; imageName: string; engine: string; engineVersion: string; runtime: string; runtimeVersion: string } | null {
  const line = svc.lineIds.map((id) => state.lines.find((l) => l.id === id)).find(Boolean);
  if (line) return lineImageInfo(state, line);
  const recipe = state.recipes.find((r) => r.modelId === svc.modelId && r.versionId === svc.versionId && r.imageVersionId);
  if (!recipe) return null;
  return lineImageInfo(state, { recipeId: recipe.id });
}

export function Field({
  label, required, help, error, full, children,
}: {
  label: React.ReactNode; required?: boolean; help?: React.ReactNode; error?: React.ReactNode;
  full?: boolean; children: React.ReactNode;
}) {
  return (
    <div className={`v3-field ${full ? 'full' : ''}`}>
      <div className="v3-label">{label}{required && <span className="req">*</span>}</div>
      {children}
      {help && <div className="v3-help">{help}</div>}
      {error && <div className="v3-error-text">{error}</div>}
    </div>
  );
}

export function Divider() {
  return <div className="v3-divider" />;
}

/** 底座兼容：seed 中对象已有编号但 seq 计数器从 0 开始时，创建动作会生成重复 ID。
 *  通过受控 tx 在创建前把 seq[key] 对齐到已有最大编号（不修改共享文件）。 */
type TxLike = (fn: (draft: V3State) => void, meta?: { audit?: boolean }) => unknown;

export function syncSeqCounter(state: V3State, tx: TxLike, key: string, ids: string[], re: RegExp): void {
  const maxUsed = Math.max(0, ...ids.map((id) => {
    const m = re.exec(id);
    return m ? Number(m[1]) : 0;
  }));
  if ((state.seq[key] || 0) < maxUsed) {
    tx((draft) => {
      draft.seq[key] = maxUsed;
    }, { audit: false });
  }
}
