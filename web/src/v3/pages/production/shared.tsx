import React from 'react';
import type { BorrowRecord, DemandEvalResult, DemandEvalWindow, DemandRecord, GuaranteeRecord, GrantRecord, ImageVersion, LineRecord, NodeRecord, RecipeRecord, V3State } from '../../mock/types';
import { computeLineCapacity, computeServiceCapacity, imageVersionById, lineFaultInfo, previewPolicy } from '../../mock/selectors';
import { borrowerDeptOf, deptOfDemand, deptOfGrant, deptOfGuarantee, lenderDeptOf, resolveDept } from '../../mock/depts';
import { parseMs, toShDay, addDays } from '../../mock/time';
import { fmtInt, fmtRmbInt } from '../../format';
import { Tag } from '../../shell/ui';

export function todayOf(state: V3State): string {
  return toShDay(parseMs(state.clock));
}

export function yesterdayOf(state: V3State): string {
  return addDays(todayOf(state), -1);
}

export function statusTone(status: string): 'ok' | 'err' | 'warn' | 'info' | 'brand' | 'ghost' {
  if (['running', 'active', 'deliverable', 'enabled', 'ok', 'success', 'valid', 'ready', 'healthy'].includes(status)) return 'ok';
  if (['failed', 'gap', 'invalid', 'revoked', 'expired'].includes(status)) return 'err';
  if (['stopped', 'pending', 'pending_eval', 'pending_activation', 'reclaiming', 'deploying', 'prewarming', 'maintenance', 'warn'].includes(status)) return 'warn';
  if (['draft', 'ended', 'released', 'offline', 'returned', 'closed', 'disabled'].includes(status)) return 'ghost';
  return 'info';
}

export function modelVersionLabel(state: V3State, modelId: string, versionId: string): string {
  const m = state.models.find((x) => x.id === modelId);
  if (!m) return `${modelId} ${versionId}`;
  const v = m.versions.find((x) => x.id === versionId);
  return `${m.name} ${v?.version || versionId}`;
}

export function demandDept(state: V3State, d: { dept?: string; appId?: string }): string {
  return deptOfDemand(d as DemandRecord, state.apps);
}

export function guaranteeDept(state: V3State, g: { dept?: string; appId?: string }): string {
  return deptOfGuarantee(g as GuaranteeRecord, state.apps);
}

export function grantDept(state: V3State, g: { dept?: string; appId?: string }): string {
  return deptOfGrant(g as GrantRecord, state.apps);
}

export function lenderDept(state: V3State, b: { lenderDept?: string; lenderAppId?: string }): string {
  return lenderDeptOf(b as BorrowRecord, state.apps);
}

export function borrowerDept(state: V3State, b: { borrowerDept?: string; borrowerAppId?: string }): string {
  return borrowerDeptOf(b as BorrowRecord, state.apps);
}

/** 部门（或旧 appId）在指定服务上的有效授权。 */
export function grantForServiceDept(state: V3State, deptOrAppId: string, serviceId: string) {
  const dept = resolveDept(deptOrAppId, state.apps);
  return state.grants.find((g) => g.status === 'active' && g.serviceId === serviceId && deptOfGrant(g, state.apps) === dept) || null;
}

export const IMAGE_STATUS_LABEL: Record<string, string> = {
  draft: '草稿', valid: '已校验', invalid: '校验失败', enabled: '已启用', disabled: '已停用', missing: '未选择',
};

export interface RecipeImageSnapshot {
  recipeId: string;
  recipeVersion: string;
  chipLabel: string;
  imageId: string;
  imageName: string;
  imageTag: string;
  imageVersion: string;
  repoUrl: string;
  framework: string;
  frameworkVersion: string;
  runtime: string;
  runtimeVersion: string;
  imageRef: string;
  status: string;
  statusLabel: string;
  image: ImageVersion | null;
}

function imageLabelText(image: ImageVersion | null, recipe?: Partial<RecipeRecord> | null): string {
  if (image) return `${image.id} · ${image.name} · ${image.repoUrl}:${image.tag}（镜像版本 ${image.version}）`;
  if (recipe?.imageRef) return `${recipe.imageVersionId || '—'} · ${recipe.imageRef}`;
  return '未选择推理镜像';
}

/** 配方/产线镜像快照：优先取配方已锁定的镜像引用与派生字段；镜像记录仅用于展示名称、tag 与当前状态。 */
export function recipeImageSnapshot(state: V3State, recipe: Partial<RecipeRecord> | null | undefined, recipeVersionOverride?: number): RecipeImageSnapshot {
  const image = imageVersionById(state, recipe?.imageVersionId);
  const status = image?.status || (recipe?.imageVersionId ? 'missing' : 'missing');
  return {
    recipeId: recipe?.id || '—',
    recipeVersion: String(recipeVersionOverride ?? recipe?.version ?? '—'),
    chipLabel: recipe?.chipLabel || '—',
    imageId: recipe?.imageVersionId || '—',
    imageName: image?.name || (recipe?.imageRef || '未选择推理镜像'),
    imageTag: image?.tag || (recipe?.imageRef || '—'),
    imageVersion: recipe?.imageVersionId ? (image?.version || '—') : '—',
    repoUrl: image?.repoUrl || '—',
    framework: recipe?.engine || image?.engine || '—',
    frameworkVersion: recipe?.engineVersion || image?.engineVersion || '',
    runtime: recipe?.runtime || image?.runtime || '—',
    runtimeVersion: recipe?.runtimeVersion || image?.runtimeVersion || '',
    imageRef: image ? `${image.id} · ${image.name} · ${image.repoUrl}:${image.tag}（镜像版本 ${image.version}）` : imageLabelText(image, recipe),
    status,
    statusLabel: IMAGE_STATUS_LABEL[status] || (image ? image.status : '未选择'),
    image,
  };
}

export function lineImageSnapshot(state: V3State, line: Pick<LineRecord, 'recipeId' | 'recipeVersion'>): RecipeImageSnapshot {
  const recipe = state.recipes.find((r) => r.id === line.recipeId) || null;
  return recipeImageSnapshot(state, recipe, line.recipeVersion);
}

/** 旧兼容授权 ID 仅按部门展示，避免界面出现旧编号。 */
export function formatGrantId(state: V3State, grantId: string | null | undefined, dept?: string): string {
  if (!grantId) return '—';
  const m = /^GR-A0\d-(.+)$/.exec(grantId);
  if (!m) return grantId;
  let d = dept || '';
  if (!d) {
    for (const a of state.apps) if (grantId.includes(`-${a.id}-`)) { d = a.dept || ''; break; }
  }
  return d ? `GR-${d}-${m[1]}` : grantId;
}

export function imageFrameworkText(s: Pick<RecipeImageSnapshot, 'framework' | 'frameworkVersion'>): string {
  return `${s.framework || '—'}${s.frameworkVersion ? ` ${s.frameworkVersion}` : ''}`;
}

export function imageRuntimeText(s: Pick<RecipeImageSnapshot, 'runtime' | 'runtimeVersion'>): string {
  return `${s.runtime || '—'}${s.runtimeVersion ? ` ${s.runtimeVersion}` : ''}`;
}

/** 点击别名包裹：外层带新 testid，内层保留原 testid；el.click() 外层时转发到内层按钮。 */
export function TestAlias({ aliasTestId, children }: { aliasTestId: string; children: React.ReactNode }) {
  return (
    <span
      data-testid={aliasTestId}
      style={{ display: 'inline-flex' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const child = e.currentTarget.firstElementChild as HTMLElement | null;
          if (child) child.click();
        }
      }}
    >{children}</span>
  );
}

export function serviceLabel(state: V3State, serviceId: string): string {
  const s = state.services.find((x) => x.id === serviceId);
  return s ? `${s.displayName}（${s.id} / ${s.callId}）` : serviceId;
}

export function serviceShort(state: V3State, serviceId: string | null | undefined): string {
  if (!serviceId) return '未绑定';
  const s = state.services.find((x) => x.id === serviceId);
  return s ? `${s.id} · ${s.callId}` : serviceId;
}

export function lineModelLabel(state: V3State, line: LineRecord): string {
  const m = state.models.find((x) => x.id === line.modelId);
  return `${m?.name || line.modelId} ${line.versionId}`;
}

export function chipLabelOfLine(state: V3State, line: LineRecord): string {
  const recipe = state.recipes.find((r) => r.id === line.recipeId);
  return recipe?.chipLabel || '—';
}

export function grantForDemand(state: V3State, deptOrAppId: string, serviceId: string) {
  return grantForServiceDept(state, deptOrAppId, serviceId);
}

export function guaranteesForDemand(state: V3State, demandId: string): GuaranteeRecord[] {
  return state.guarantees.filter((g) => g.demandId === demandId);
}

export function guaranteePeriodLabel(g: Pick<GuaranteeRecord, 'startDate' | 'endDate' | 'dailyStart' | 'dailyEnd' | 'allDay'>): string {
  const dates = g.endDate ? `${g.startDate} 至 ${g.endDate}` : `${g.startDate} 起长期`;
  const daily = g.allDay ? '全天' : `${g.dailyStart}–${g.dailyEnd}`;
  return `${dates} · 每日 ${daily}`;
}

export function evalTightest(evalResult: DemandEvalResult | null, input: number, output: number): { win: DemandEvalWindow | null; reason: string } {
  if (!evalResult || !evalResult.windows.length) return { win: null, reason: '—' };
  const inN = Math.max(1, input);
  const outN = Math.max(1, output);
  let best: DemandEvalWindow | null = null;
  let bestScore = -1;
  let reason = '';
  for (const w of evalResult.windows) {
    const gapRatio = Math.max(w.gapInput / inN, w.gapOutput / outN);
    const allocRatio = Math.min(w.sInput / inN, w.sOutput / outN);
    const score = gapRatio > 0 ? gapRatio : 1 - allocRatio;
    if (score > bestScore) {
      bestScore = score;
      best = w;
      if (gapRatio > 0) {
        reason = `最紧窗口缺口 ${fmtInt(w.gapInput)} / ${fmtInt(w.gapOutput)}，瓶颈：${w.bottleneck === 'both' ? '输入与输出' : w.bottleneck === 'input' ? '输入' : w.bottleneck === 'output' ? '输出' : '无'}`;
      } else {
        reason = `最紧窗口可分配 ${fmtInt(w.sInput)} / ${fmtInt(w.sOutput)}，余量最紧`;
      }
    }
  }
  return { win: best, reason };
}

export function minAllocatable(evalResult: DemandEvalResult | null): { sInput: number; sOutput: number; feasible: boolean; gapInput: number; gapOutput: number } {
  if (!evalResult || !evalResult.windows.length) {
    return { sInput: 0, sOutput: 0, feasible: false, gapInput: 0, gapOutput: 0 };
  }
  return {
    sInput: Math.min(...evalResult.windows.map((w) => w.sInput)),
    sOutput: Math.min(...evalResult.windows.map((w) => w.sOutput)),
    feasible: evalResult.feasible,
    gapInput: evalResult.gapInput,
    gapOutput: evalResult.gapOutput,
  };
}

export function supplyStatus(state: V3State, serviceId: string): { pendingConfirm: boolean; reasons: string[] } {
  const cap = computeServiceCapacity(state, serviceId);
  const reasons: string[] = [];
  for (const l of cap.lines) {
    if (l.status === 'pending_confirm') reasons.push(`${l.lineId}：${l.reason || '基线缺失，待确认'}`);
  }
  if (cap.status === 'pending_confirm' && !reasons.length) reasons.push('共享上限/基线待确认');
  return { pendingConfirm: cap.status === 'pending_confirm' || reasons.length > 0, reasons };
}

/** 节点针对某条产线的可用性原因（页面纯函数，与底座校验口径一致）。 */
export function lineNodeEligibility(state: V3State, line: LineRecord, nodeId: string): { ok: boolean; reason: string } {
  const node = state.nodes.find((n) => n.id === nodeId);
  if (!node) return { ok: false, reason: '节点不存在' };
  const recipe = state.recipes.find((r) => r.id === line.recipeId);
  if (!state.factory || node.factoryId !== state.factory.id) return { ok: false, reason: '节点尚未分配给当前工厂' };
  if (line.assignments.some((a) => a.nodeId === node.id)) return { ok: false, reason: `已在产线 ${line.id} 中` };
  if (node.clusterId !== line.clusterId) return { ok: false, reason: `属于集群 ${node.clusterId || '—'}（跨集群，产线为 ${line.clusterId}）` };
  if (!node.groupId) return { ok: false, reason: '尚未入资源组' };
  const active = state.occupancy.find((o) => o.nodeId === node.id && o.end === null);
  if (active) return { ok: false, reason: `已被产线 ${active.lineId || '—'} 占用（已占用）` };
  if (recipe && (node.vendor !== recipe.vendor || node.model !== recipe.chipModel)) {
    return { ok: false, reason: `型号 ${node.chipLabel} 与配方 ${recipe.chipLabel} 不匹配` };
  }
  if (node.health !== 'healthy' || node.fault || node.isolated || node.maintenance) return { ok: false, reason: '健康异常/已隔离/维护中' };
  const now = parseMs(state.clock);
  if (parseMs(node.leaseStart) > now || parseMs(node.leaseEnd) < now) return { ok: false, reason: '租约不覆盖当前时间' };
  return { ok: true, reason: '' };
}

export function freeNodeIdsForLine(state: V3State, line: LineRecord): string[] {
  return state.nodes.filter((n) => lineNodeEligibility(state, line, n.id).ok).map((n) => n.id);
}

export interface LineProjection {
  nodes: number;
  cards: number;
  hourlyRate: number;
  cardHourRate: number;
  standardInput: number;
  standardOutput: number;
  availableInput: number;
  availableOutput: number;
  units: number;
  availableUnits: number;
  bottleneck: string;
  note: string;
}

/** 预测产线扩缩容后的节点、成本与产能（沿用底座混合/分离单元规则；新增节点按健康可调度估算）。 */
export function projectLine(
  state: V3State,
  line: LineRecord,
  add: Array<{ nodeId: string; role: 'mixed' | 'prefill' | 'decode' }> = [],
  removeNodeIds: string[] = [],
): LineProjection {
  const recipe = state.recipes.find((r) => r.id === line.recipeId);
  const b = line.baselineSnapshot;
  const eff = state.config.extensionEfficiency;
  const keepExisting = line.assignments.filter((a) => !removeNodeIds.includes(a.nodeId));
  const allAssignments = [
    ...keepExisting.map((a) => ({ nodeId: a.nodeId, role: a.role })),
    ...add.map((a) => ({ nodeId: a.nodeId, role: a.role })),
  ];
  const nodeOf = (id: string) => state.nodes.find((n) => n.id === id);
  const cards = allAssignments.reduce((s, a) => s + (nodeOf(a.nodeId)?.cards || 0), 0);
  const hourlyRate = allAssignments.reduce((s, a) => s + (nodeOf(a.nodeId)?.hourlyRate || 0), 0);
  const cardHourRate = cards > 0 ? hourlyRate / cards : 0;
  const fault = lineFaultInfo(state, line);
  const eligible = line.status === 'running' && !fault.faulted && line.endpoints.some((e) => e.status === 'healthy');
  let units = 0;
  let availUnits = 0;
  let bottleneck = '';
  let note = '';
  if (line.topology === 'mixed') {
    const per = Math.max(1, recipe?.roleSpec.mixed?.nodesPerUnit ?? 1);
    units = Math.floor(allAssignments.length / per);
    const assignedIds = new Set(allAssignments.map((a) => a.nodeId));
    const validExisting = keepExisting.filter((a) => {
      const node = nodeOf(a.nodeId);
      if (!node) return false;
      const now = parseMs(state.clock);
      return node.health === 'healthy' && !node.fault && !node.isolated && !node.maintenance && parseMs(node.leaseStart) <= now && now <= parseMs(node.leaseEnd);
    }).length;
    const validNew = allAssignments.filter((a) => !keepExisting.some((k) => k.nodeId === a.nodeId) && assignedIds.has(a.nodeId)).length;
    availUnits = Math.floor((validExisting + validNew) / per);
    bottleneck = allAssignments.length % per !== 0 ? `需为 ${per} 台/单元的整数倍` : '';
    note = `混合部署 ${allAssignments.length} 台 / 每单元 ${per} 台 → ${units} 个完整单元`;
  } else {
    const perP = Math.max(1, recipe?.roleSpec.pd?.prefill.nodesPerUnit ?? 1);
    const perD = Math.max(1, recipe?.roleSpec.pd?.decode.nodesPerUnit ?? 1);
    const kv = recipe?.roleSpec.pd?.kvSupportedUnits ?? 1;
    const confirmed = (recipe?.roleSpec.pd as unknown as { confirmedUnits?: number } | undefined)?.confirmedUnits ?? kv;
    const pCount = allAssignments.filter((a) => a.role === 'prefill').length;
    const dCount = allAssignments.filter((a) => a.role === 'decode').length;
    const cp = Math.floor(pCount / perP);
    const cd = Math.floor(dCount / perD);
    units = Math.min(cp, cd);
    const usable = (a: { nodeId: string }) => {
      const node = nodeOf(a.nodeId);
      if (!node) return false;
      const now = parseMs(state.clock);
      return node.health === 'healthy' && !node.fault && !node.isolated && !node.maintenance && parseMs(node.leaseStart) <= now && now <= parseMs(node.leaseEnd);
    };
    // 新增节点视为健康可用（失败会在确认后回滚）
    const newIds = new Set(add.map((a) => a.nodeId));
    const validP = allAssignments.filter((a) => a.role === 'prefill' && (newIds.has(a.nodeId) || usable(a))).length;
    const validD = allAssignments.filter((a) => a.role === 'decode' && (newIds.has(a.nodeId) || usable(a))).length;
    const completeP = Math.floor(validP / perP);
    const completeD = Math.floor(validD / perD);
    availUnits = Math.min(completeP, completeD, kv, confirmed);
    const parts: Array<{ k: string; v: number }> = [
      { k: `Prefill ${pCount}`, v: cp },
      { k: `Decode ${dCount}`, v: cd },
      { k: `KV 支持 ${kv}`, v: kv },
      { k: `联测确认 ${confirmed}`, v: confirmed },
    ];
    const minVal = Math.min(...parts.map((p) => p.v));
    const mins = parts.filter((p) => p.v === minVal);
    bottleneck = mins.length === parts.length && parts.every((p) => p.v >= 1)
      ? `联合上限 ${minVal} 单元`
      : `瓶颈：${mins.map((m) => m.k).join(' / ')}（各角色/上限 ${parts.map((p) => p.k).join('、')}）`;
    if (line.topology === 'pd' && add.length > 0 && units <= Math.min(
      Math.floor(line.assignments.filter((a) => a.role === 'prefill').length / perP),
      Math.floor(line.assignments.filter((a) => a.role === 'decode').length / perD),
      kv,
      confirmed,
    )) {
      bottleneck = `其他瓶颈未解除：${bottleneck}`;
    }
    note = `分离部署 ${pCount}P + ${dCount}D → 完整单元 ${units}`;
  }
  const standardInput = b ? b.inputThroughput * units * eff : 0;
  const standardOutput = b ? b.outputThroughput * units * eff : 0;
  return {
    nodes: allAssignments.length,
    cards,
    hourlyRate,
    cardHourRate,
    standardInput,
    standardOutput,
    availableInput: eligible && b ? b.inputThroughput * availUnits * eff : 0,
    availableOutput: eligible && b ? b.outputThroughput * availUnits * eff : 0,
    units,
    availableUnits: eligible ? availUnits : 0,
    bottleneck,
    note,
  };
}

export function ratioFromWeights(weights: Array<{ lineId: string; w: number }>): { ratio: string; parts: Array<{ lineId: string; percent: number }>; text: string } {
  const active = weights.filter((x) => x.w > 0);
  const total = active.reduce((s, x) => s + x.w, 0);
  if (!active.length || total <= 0) return { ratio: '—', parts: [], text: '无可调度产线' };
  const parts = active.map((x) => ({ lineId: x.lineId, percent: (x.w / total) * 100 }));
  const text = parts.map((p) => `${p.lineId} ${p.percent.toFixed(2).replace(/\.?0+$/, '')}%`).join(' / ');
  const scaled = active.map((x) => Math.round(x.w * 1000));
  function gcd(a: number, b: number): number { return b === 0 ? a : gcd(b, a % b); }
  let g = scaled.reduce((acc, v) => gcd(acc, v), 0);
  if (g <= 0 || scaled.some((v) => v <= 0)) return { ratio: text, parts, text };
  const ints = scaled.map((v) => v / g);
  const max = Math.max(...ints);
  if (max > 1000) return { ratio: text, parts, text };
  return { ratio: ints.join(':'), parts, text };
}

export function serviceCapacityWithLine(
  state: V3State,
  serviceId: string,
  lineId: string,
  projected: LineProjection,
  lineWillBeSchedulable: boolean,
): { beforeInput: number; beforeOutput: number; afterInput: number; afterOutput: number } {
  const cap = computeServiceCapacity(state, serviceId);
  const curLine = cap.lines.find((l) => l.lineId === lineId);
  const wasSched = !!curLine?.schedulable;
  const beforeInput = cap.availableInput;
  const beforeOutput = cap.availableOutput;
  const afterInput = Math.max(0, cap.availableInput - (wasSched ? curLine!.availableInput : 0) + (lineWillBeSchedulable ? projected.availableInput : 0));
  const afterOutput = Math.max(0, cap.availableOutput - (wasSched ? curLine!.availableOutput : 0) + (lineWillBeSchedulable ? projected.availableOutput : 0));
  return { beforeInput, beforeOutput, afterInput, afterOutput };
}

export function capacityRatio(state: V3State, serviceId: string, overrideLine?: { lineId: string; availInput: number; availOutput: number; schedulable: boolean }) {
  const svc = state.services.find((s) => s.id === serviceId);
  if (!svc) return { type: '', ratio: '—', text: '服务不存在' };
  if (svc.policy.type !== 'capacity') {
    const p = previewPolicy(state, serviceId);
    return { type: svc.policy.type, ratio: p.type, text: p.rows.filter((r) => r.healthy).map((r) => `${r.lineId} 权重 ${r.percentLabel}`).join(' / ') || '—' };
  }
  const sample = state.config.sampleRequest;
  const cap = computeServiceCapacity(state, serviceId);
  const rows = cap.lines.filter((l) => l.lineId !== 'offline').map((l) => {
    let aIn = l.availableInput;
    let aOut = l.availableOutput;
    let healthy = l.schedulable;
    if (overrideLine && l.lineId === overrideLine.lineId) {
      aIn = overrideLine.availInput;
      aOut = overrideLine.availOutput;
      healthy = overrideLine.schedulable;
    }
    const w = healthy && aIn > 0 && aOut > 0 ? Math.min(aIn / sample.inputTokens, aOut / sample.outputTokens) : 0;
    return { lineId: l.lineId, w };
  });
  const r = ratioFromWeights(rows);
  return { type: 'capacity', ratio: r.ratio, text: r.text };
}

export function costHourlyForNodes(state: V3State, nodeIds: string[]): { hourly: number; cards: number; perCard: number } {
  let hourly = 0;
  let cards = 0;
  for (const id of nodeIds) {
    const n = state.nodes.find((x) => x.id === id);
    if (n) { hourly += n.hourlyRate; cards += n.cards; }
  }
  return { hourly, cards, perCard: cards > 0 ? hourly / cards : 0 };
}

export function StatusTag({ status, label }: { status: string; label?: string }) {
  return <Tag tone={statusTone(status)} dot>{label || status}</Tag>;
}

export function KvMini({ label, value, tone }: { label: React.ReactNode; value: React.ReactNode; tone?: 'warn' | 'err' | 'ok' }) {
  return (
    <div className="v3-kv-item">
      <div className="v3-kv-label">{label}</div>
      <div className={`v3-kv-value${tone === 'err' ? ' v3-text-err' : tone === 'warn' ? ' v3-text-warn' : tone === 'ok' ? ' v3-text-ok' : ''}`}>{value}</div>
    </div>
  );
}

export function costText(hourly: number): string {
  return `${fmtRmbInt(hourly)}/h`;
}