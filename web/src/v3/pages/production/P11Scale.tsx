import React, { useMemo, useRef, useState } from 'react';
import type { PageProps } from '../../contract';
import type { LineRecord, V3State } from '../../mock/types';
import { useV3Store, getState } from '../../mock/store';
import { computeLineCapacity, computeServiceCapacity, lineFaultInfo, lineEndpointHealthy } from '../../mock/selectors';
import { fmtInt, fmtRmbInt } from '../../format';
import { AlertBar, Drawer, EmptyState, KeyValue, LoadingButton, Tag } from '../../shell/ui';
import { Icon } from '../../components/Icon';
import {
  capacityRatio, chipLabelOfLine, demandDept, guaranteeDept, imageFrameworkText, imageRuntimeText,
  lineImageSnapshot, lineModelLabel, modelVersionLabel,
  projectLine, serviceCapacityWithLine, serviceLabel, serviceShort,
} from './shared';

export interface ScaleContext {
  service?: string;
  model?: string;
  demand?: string;
  groupId?: string;
}

export interface ScaleRetryPlan {
  nodeIds: string[];
  roles: Record<string, 'mixed' | 'prefill' | 'decode'>;
}

export interface ScaleLineDrawerProps {
  lineId: string;
  context: ScaleContext;
  notify: PageProps['notify'];
  navigate: PageProps['navigate'];
  onClose: () => void;
  retryPlan?: ScaleRetryPlan | null;
  onSaveRetryPlan: (lineId: string, plan: ScaleRetryPlan | null) => void;
}

function defaultPdRole(line: LineRecord): 'prefill' | 'decode' {
  const p = line.assignments.filter((a) => a.role === 'prefill').length;
  const d = line.assignments.filter((a) => a.role === 'decode').length;
  return d <= p ? 'decode' : 'prefill';
}

function deriveRoles(state: V3State, line: LineRecord, nodeIds: string[]): Record<string, 'mixed' | 'prefill' | 'decode'> {
  const out: Record<string, 'mixed' | 'prefill' | 'decode'> = {};
  for (const id of nodeIds) {
    if (line.topology === 'mixed') { out[id] = 'mixed'; continue; }
    const segs = state.occupancy.filter((o) => o.nodeId === id && o.lineId === line.id).sort((a, b) => b.start.localeCompare(a.start));
    const role = segs[0]?.role;
    out[id] = role === 'prefill' || role === 'decode' ? role : defaultPdRole(line);
  }
  return out;
}

interface FailedState {
  nodeIds: string[];
  roles: Record<string, 'mixed' | 'prefill' | 'decode'>;
  taskId: string | null;
  error: string;
  cleaned: boolean;
}

export function ScaleLineDrawer({ lineId, context, notify, navigate, onClose, retryPlan, onSaveRetryPlan }: ScaleLineDrawerProps) {
  const { state, actions, selectors } = useV3Store();
  const line = state.lines.find((l) => l.id === lineId) || null;
  const recipe = line ? state.recipes.find((r) => r.id === line.recipeId) || null : null;
  const svc = line?.serviceId ? state.services.find((s) => s.id === line.serviceId) || null : null;
  const demand = context.demand ? state.demands.find((d) => d.id === context.demand) || null : null;
  const imgSnap = line ? lineImageSnapshot(state, line) : null;
  const imgCheck = recipe ? selectors.validateRecipeImage(state, recipe) : { ok: false, reason: '配方不存在' };

  const [dir, setDir] = useState<'add' | 'remove'>('add');
  const [selectedAdd, setSelectedAdd] = useState<string[]>([]);
  const [roles, setRoles] = useState<Record<string, 'prefill' | 'decode'>>({});
  const [selectedRemove, setSelectedRemove] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState<{ mode: 'add' | 'remove'; nodeIds: string[] } | null>(null);
  const [failed, setFailed] = useState<FailedState | null>(() => {
    if (line?.pendingScale) {
      return {
        nodeIds: line.pendingScale.nodeIds,
        roles: deriveRoles(state, line, line.pendingScale.nodeIds),
        taskId: line.pendingScale.taskId,
        error: line.pendingScale.error,
        cleaned: false,
      };
    }
    if (retryPlan) {
      return { nodeIds: retryPlan.nodeIds, roles: retryPlan.roles, taskId: null, error: '', cleaned: true };
    }
    return null;
  });

  if (!line) {
    return (
      <Drawer open title="产线扩缩容" onClose={onClose} width={600} testId="scale-line-drawer">
        <EmptyState icon="factory" title="产线不存在" desc={`未找到产线 ${lineId}`} action={<button className="v3-btn primary" onClick={onClose}>关闭</button>} />
      </Drawer>
    );
  }

  const lineCap = selectors.computeLineCapacity(state, line.id) as ReturnType<typeof computeLineCapacity>;
  const fault = lineFaultInfo(state, line);
  const endpointOk = lineEndpointHealthy(state, line);
  const canScale = line.status === 'running' && !line.pendingScale;
  const hasFailure = !success && (!!line.pendingScale || !!failed);
  const pending = hasFailure;
  const perMixed = Math.max(1, recipe?.roleSpec.mixed?.nodesPerUnit ?? 1);
  const perP = Math.max(1, recipe?.roleSpec.pd?.prefill.nodesPerUnit ?? 1);
  const perD = Math.max(1, recipe?.roleSpec.pd?.decode.nodesPerUnit ?? 1);

  // 同集群候选节点（未在产线内）
  const assignedIds = new Set(line.assignments.map((a) => a.nodeId));
  const clusterNodes = state.nodes.filter((n) => n.clusterId === line.clusterId && (!state.factory || n.factoryId === state.factory.id) && !assignedIds.has(n.id));
  const candidateRows = clusterNodes.map((n) => ({
    node: n,
    elig: (() => {
      if (!n.groupId) return { ok: false, reason: '尚未入资源组' };
      const active = state.occupancy.find((o) => o.nodeId === n.id && o.end === null);
      if (active) return { ok: false, reason: `已被产线 ${active.lineId || '—'} 占用` };
      if (recipe && (n.vendor !== recipe.vendor || n.model !== recipe.chipModel)) return { ok: false, reason: `型号 ${n.chipLabel} 与配方 ${recipe.chipLabel} 不匹配` };
      if (n.health !== 'healthy' || n.fault || n.isolated || n.maintenance) return { ok: false, reason: '健康异常/已隔离/维护中' };
      const now = Date.parse(state.clock);
      if (Date.parse(n.leaseStart) > now || Date.parse(n.leaseEnd) < now) return { ok: false, reason: '租约不覆盖当前时间' };
      return { ok: true, reason: '' };
    })(),
  }));
  const eligibleCandidates = candidateRows.filter((c) => c.elig.ok);
  const groups = Array.from(new Set(candidateRows.map((c) => c.node.groupId || '未分组')));

  const roleFor = (nodeId: string): 'prefill' | 'decode' => roles[nodeId] || (line.topology === 'pd' ? defaultPdRole(line) : 'decode');
  const addAssignments = line.topology === 'pd'
    ? selectedAdd.map((id) => ({ nodeId: id, role: roleFor(id) }))
    : selectedAdd.map((id) => ({ nodeId: id, role: 'mixed' as const }));
  const projection = useMemo(() => projectLine(state, line, dir === 'add' ? addAssignments : [], dir === 'remove' ? selectedRemove : []), [state, line, dir, selectedAdd, selectedRemove, roles]);
  const currentHourly = line.assignments.reduce((s, a) => s + (state.nodes.find((n) => n.id === a.nodeId)?.hourlyRate || 0), 0);
  const currentCards = line.assignments.reduce((s, a) => s + (state.nodes.find((n) => n.id === a.nodeId)?.cards || 0), 0);
  const currentCardHour = currentCards > 0 ? currentHourly / currentCards : 0;

  // 服务影响与保障缺口
  const svcId = line.serviceId || context.service || '';
  const svcForImpact = svc || (svcId ? state.services.find((s) => s.id === svcId) || null : null);
  const willSched = line.status === 'running' && !fault.faulted && endpointOk && projection.availableUnits > 0;
  const svcImpact = svcForImpact ? serviceCapacityWithLine(state, svcForImpact.id, line.id, projection, willSched) : null;
  const ledgerForSvc = svcForImpact ? selectors.computeLedger(state, { serviceId: svcForImpact.id }) as { totalLInput: number; totalLOutput: number; guarantees: Array<{ id: string; appId: string; dept?: string; status: string }> } : null;
  const gapBeforeIn = ledgerForSvc && svcImpact ? Math.max(ledgerForSvc.totalLInput - svcImpact.beforeInput, 0) : 0;
  const gapBeforeOut = ledgerForSvc && svcImpact ? Math.max(ledgerForSvc.totalLOutput - svcImpact.beforeOutput, 0) : 0;
  const gapAfterIn = ledgerForSvc && svcImpact ? Math.max(ledgerForSvc.totalLInput - svcImpact.afterInput, 0) : 0;
  const gapAfterOut = ledgerForSvc && svcImpact ? Math.max(ledgerForSvc.totalLOutput - svcImpact.afterOutput, 0) : 0;
  const ratioBefore = svcForImpact ? capacityRatio(state, svcForImpact.id) : null;
  const ratioAfter = svcForImpact ? capacityRatio(state, svcForImpact.id, {
    lineId: line.id, availInput: projection.availableInput, availOutput: projection.availableOutput, schedulable: willSched,
  }) : null;
  const activeGuarantees = (ledgerForSvc?.guarantees || []).filter((g) => g.status === 'active' || g.status === 'pending');

  // 校验
  const blocking: string[] = [];
  if (state.faults.warmupFail || state.faults.weightUnreachable) {
    blocking.push('演示开关已开启（预热失败/权重不可达）：确认后会失败并保留原供给；可在失败后清理并关闭开关再重试。');
  }
  if (!canScale && !pending) blocking.push(line.status === 'stopped' ? '产线已停止，请先启动后再扩缩容' : line.status === 'running' ? '' : `当前状态 ${line.status} 不可扩缩容`);
  if (dir === 'add') {
    if (selectedAdd.length === 0) blocking.push('请选择要扩容的同集群空闲节点');
    if (line.topology === 'mixed') {
      if (selectedAdd.length > 0 && (selectedAdd.length < perMixed || selectedAdd.length % perMixed !== 0)) {
        blocking.push(`混合部署需要完整的 ${perMixed} 台/单元，当前新增 ${selectedAdd.length} 台`);
      }
    } else {
      const p = addAssignments.filter((a) => a.role === 'prefill').length;
      const d = addAssignments.filter((a) => a.role === 'decode').length;
      if (p > 0 && p < perP) blocking.push(`Prefill 至少需要 ${perP} 台完整单元，当前 ${p} 台`);
      if (d > 0 && d < perD) blocking.push(`Decode 至少需要 ${perD} 台完整单元，当前 ${d} 台`);
      if (p % perP !== 0) blocking.push(`Prefill 节点数须为 ${perP} 的整数倍`);
      if (d % perD !== 0) blocking.push(`Decode 节点数须为 ${perD} 的整数倍`);
      if (selectedAdd.length === 0) blocking.push('请至少选择 Prefill 或 Decode 节点');
    }
  } else {
    if (selectedRemove.length === 0) blocking.push('请选择要缩容的节点');
    const remaining = line.assignments.filter((a) => !selectedRemove.includes(a.nodeId));
    if (remaining.length > 0) {
      if (line.topology === 'mixed' && remaining.length % perMixed !== 0) blocking.push(`缩容后混合节点数须为 ${perMixed} 的整数倍，保持原分配`);
      if (line.topology === 'pd') {
        const p = remaining.filter((a) => a.role === 'prefill').length;
        const d = remaining.filter((a) => a.role === 'decode').length;
        if (p < 1 || d < 1) blocking.push('缩容后分离产线缺少完整 Prefill/Decode 单元，保持原分配');
      }
    }
  }
  const hardBlock = blocking.filter((b) => b && (b.includes('不可扩缩容') || b.includes('请先启动') || b.includes('请选择要扩容') || b.includes('混合部署需要') || b.includes('至少需要') || b.includes('整数倍') || b.includes('请至少选择') || b.includes('请选择要缩容') || b.includes('保持原分配')));
  const canConfirm = canScale && !pending && !success && hardBlock.length === 0;

  const toggleAdd = (nodeId: string) => {
    setError('');
    setSelectedAdd((prev) => {
      if (prev.includes(nodeId)) return prev.filter((x) => x !== nodeId);
      return [...prev, nodeId];
    });
    if (line.topology === 'pd' && !roles[nodeId]) {
      setRoles((prev) => ({ ...prev, [nodeId]: defaultPdRole(line) }));
    }
  };
  const toggleRemove = (nodeId: string) => {
    setError('');
    setSelectedRemove((prev) => prev.includes(nodeId) ? prev.filter((x) => x !== nodeId) : [...prev, nodeId]);
  };

  const applyScaleFailure = (data: { line: LineRecord; task: { id: string } | null; warning?: string; failed?: boolean }, addIds: string[], planRoles: Record<string, 'mixed' | 'prefill' | 'decode'>) => {
    const err = data.warning || data.line.pendingScale?.error || '扩容失败';
    const taskId = data.task?.id || data.line.pendingScale?.taskId || null;
    setFailed({ nodeIds: addIds, roles: planRoles, taskId, error: err, cleaned: false });
    onSaveRetryPlan(line.id, { nodeIds: addIds, roles: planRoles });
    notify(`${err}；原供给保持不变，失败节点：${addIds.join('、')}。请先清理失败占用再重试`, 'err');
  };

  const doScaleConfirm = () => {
    if (busyRef.current || !canConfirm) return;
    setError('');
    busyRef.current = true;
    setBusy(true);
    const payloadRoles: Record<string, 'mixed' | 'prefill' | 'decode'> = {};
    if (dir === 'add') {
      for (const id of selectedAdd) payloadRoles[id] = line.topology === 'pd' ? roleFor(id) : 'mixed';
    }
    const res = dir === 'add'
      ? actions.scaleLine({ lineId: line.id, addNodeIds: selectedAdd, roles: line.topology === 'pd' ? payloadRoles : undefined })
      : actions.scaleLine({ lineId: line.id, removeNodeIds: selectedRemove });
    busyRef.current = false;
    setBusy(false);
    if (!res.ok) {
      setError(res.error || '扩缩容失败');
      notify(res.error || '扩缩容失败', 'err');
      return;
    }
    const data = res.data as { line: LineRecord; task: { id: string } | null; warning?: string; failed?: boolean };
    if (data.failed || data.warning || data.line.pendingScale) {
      applyScaleFailure(data, selectedAdd, payloadRoles);
      return;
    }
    const fresh = getState();
    const freshLine = fresh.lines.find((l) => l.id === line.id);
    const freshSvc = line.serviceId ? fresh.services.find((s) => s.id === line.serviceId) : null;
    const freshCap = computeLineCapacity(fresh, line.id);
    const freshSvcCap = freshSvc ? computeServiceCapacity(fresh, freshSvc.id) : null;
    const freshRatio = freshSvc ? capacityRatio(fresh, freshSvc.id) : null;
    const addedNames = dir === 'add' ? selectedAdd.join('、') : selectedRemove.join('、');
    const toast = dir === 'add'
      ? `扩容成功：${line.id} 新增 ${addedNames}，现有 ${freshLine?.assignments.length || 0} 台；标准吞吐 ${fmtInt(freshCap.standardInput)} / ${fmtInt(freshCap.standardOutput)}${freshSvcCap ? `；${freshSvc?.id} 可用 ${fmtInt(freshSvcCap.availableInput)} / ${fmtInt(freshSvcCap.availableOutput)}；调度比例 ${freshRatio?.ratio || '—'}` : ''}`
      : `缩容成功：${line.id} 移出 ${addedNames}，现有 ${freshLine?.assignments.length || 0} 台，节点转闲置计费`;
    notify(toast, 'ok');
    setSuccess({ mode: dir, nodeIds: dir === 'add' ? [...selectedAdd] : [...selectedRemove] });
    setSelectedAdd([]);
    setRoles({});
    setSelectedRemove([]);
    setFailed(null);
    onSaveRetryPlan(line.id, null);
  };

  const doCleanup = () => {
    if (busyRef.current) return;
    setError('');
    busyRef.current = true;
    setBusy(true);
    const ps = line.pendingScale;
    const planNodeIds = ps?.nodeIds || failed?.nodeIds || [];
    const planRoles = ps ? deriveRoles(state, line, ps.nodeIds) : (failed?.roles || {});
    const res = actions.cleanupFailedDeployment({ lineId: line.id });
    busyRef.current = false;
    setBusy(false);
    if (!res.ok) {
      setError(res.error || '清理失败');
      notify(res.error || '清理失败', 'err');
      return;
    }
    const data = res.data as { line: LineRecord; releasedNodes: string[] };
    setFailed({ nodeIds: planNodeIds, roles: planRoles, taskId: failed?.taskId || ps?.taskId || null, error: failed?.error || ps?.error || '', cleaned: true });
    onSaveRetryPlan(line.id, { nodeIds: planNodeIds, roles: planRoles });
    notify(`已清理失败占用：释放新增节点 ${data.releasedNodes.join('、') || planNodeIds.join('、')}（计费至清理时刻）；原供给未变，可重试${line.topology === 'pd' ? '（关闭预热失败开关后）' : ''}`, 'ok');
  };

  const doRetry = () => {
    if (busyRef.current) return;
    if (line.pendingScale) {
      notify('存在未清理的失败占用，请先执行“清理失败占用”', 'err');
      return;
    }
    const plan = failed?.cleaned
      ? { nodeIds: failed.nodeIds, roles: failed.roles }
      : retryPlan;
    if (!plan || !plan.nodeIds.length) {
      notify('没有可重试的扩容计划，请重新选择节点', 'warn');
      return;
    }
    setError('');
    busyRef.current = true;
    setBusy(true);
    const res = actions.scaleLine({ lineId: line.id, addNodeIds: plan.nodeIds, roles: line.topology === 'pd' ? plan.roles : undefined });
    busyRef.current = false;
    setBusy(false);
    if (!res.ok) {
      setError(res.error || '重试失败');
      notify(res.error || '重试失败', 'err');
      return;
    }
    const data = res.data as { line: LineRecord; task: { id: string } | null; warning?: string; failed?: boolean };
    if (data.failed || data.warning || data.line.pendingScale) {
      setError(data.warning || data.line.pendingScale?.error || '重试仍失败');
      applyScaleFailure(data, plan.nodeIds, plan.roles);
      return;
    }
    const fresh = getState();
    const freshLine = fresh.lines.find((l) => l.id === line.id);
    const freshSvc = line.serviceId ? fresh.services.find((s) => s.id === line.serviceId) : null;
    const freshCap = computeLineCapacity(fresh, line.id);
    const freshSvcCap = freshSvc ? computeServiceCapacity(fresh, freshSvc.id) : null;
    const freshRatio = freshSvc ? capacityRatio(fresh, freshSvc.id) : null;
    notify(`重试扩容成功：${line.id} 现有 ${freshLine?.assignments.length || 0} 台；标准吞吐 ${fmtInt(freshCap.standardInput)} / ${fmtInt(freshCap.standardOutput)}${freshSvcCap ? `；${freshSvc?.id} 可用 ${fmtInt(freshSvcCap.availableInput)} / ${fmtInt(freshSvcCap.availableOutput)}；调度比例 ${freshRatio?.ratio || '—'}` : ''}`, 'ok');
    setSuccess({ mode: 'add', nodeIds: plan.nodeIds });
    setFailed(null);
    setSelectedAdd([]);
    onSaveRetryPlan(line.id, null);
  };

  // 成功摘要（基于最新 state）
  const afterLineCap = selectors.computeLineCapacity(state, line.id) as ReturnType<typeof computeLineCapacity>;
  const afterSvcCap = svcForImpact ? computeServiceCapacity(state, svcForImpact.id) : null;
  const afterRatio = svcForImpact ? capacityRatio(state, svcForImpact.id) : null;
  const taskForFailure = failed?.taskId ? state.tasks.find((t) => t.id === failed.taskId) : (line.pendingScale ? state.tasks.find((t) => t.id === line.pendingScale!.taskId) : null);

  const footer = (
    <>
      {success ? (
        <>
          <button className="v3-btn ghost" onClick={() => { navigate(`/production-line/lines?id=${line.id}`, { replace: true }); onClose(); }} data-testid="btn-scale-view-detail">查看产线详情</button>
          <button className="v3-btn primary" onClick={onClose} data-testid="btn-scale-close">完成</button>
        </>
      ) : (
        <>
          <button className="v3-btn ghost" onClick={onClose} disabled={busy}>取消</button>
          <LoadingButton busy={busy} onClick={doScaleConfirm} disabled={!canConfirm} data-testid="btn-scale-confirm">
            {dir === 'add' ? '确认扩容' : '确认缩容'}
          </LoadingButton>
        </>
      )}
    </>
  );

  return (
    <Drawer
      open
      title="产线扩缩容"
      subtitle={`${line.id} · ${modelVersionLabel(state, line.modelId, line.versionId)} · ${recipe?.chipLabel || chipLabelOfLine(state, line)} · ${line.topology === 'pd' ? 'PD 分离' : '混合'} · 集群 ${line.clusterId}${imgSnap ? ` · 镜像 ${imgSnap.imageId}（${imageFrameworkText(imgSnap)} / ${imageRuntimeText(imgSnap)}）` : ''}`}
      onClose={() => { if (!busy) onClose(); }}
      width={650}
      testId="scale-line-drawer"
      footer={footer}
    >
      {(context.demand || context.service || context.model) && (
        <div data-testid="scale-context">
          <AlertBar tone="info">
            {demand
              ? <>来自需求 <button className="v3-link" onClick={() => { onClose(); navigate(`/planning/demands?demand=${demand.id}`); }}>{demand.id} {demand.name}</button>（部门 {demandDept(state, demand)}）的扩产请求：模型 {modelVersionLabel(state, demand.modelId, demand.versionId)} · 服务 {serviceShort(state, demand.serviceId)} · 需求 {fmtInt(demand.input)} / {fmtInt(demand.output)} Token/s，待解除缺口后返回需求重新评估并开通。</>
              : <>跳转上下文：服务 {context.service || '—'} · 模型 {context.model || '—'}{context.demand ? ` · 需求 ${context.demand}` : ''}。</>}
          </AlertBar>
        </div>
      )}

      {success && (
        <div data-testid="scale-success">
          <AlertBar tone="ok">
            <strong>{success.mode === 'add' ? '扩容' : '缩容'}成功：</strong>{line.id} 现有 {line.assignments.length} 台 / {line.assignments.reduce((s, a) => s + (state.nodes.find((n) => n.id === a.nodeId)?.cards || 0), 0)} 卡 · 标准吞吐 {fmtInt(afterLineCap.standardInput)} / {fmtInt(afterLineCap.standardOutput)} Token/s · 可用吞吐 {fmtInt(afterLineCap.availableInput)} / {fmtInt(afterLineCap.availableOutput)} Token/s
            {afterSvcCap && svcForImpact && (
              <div style={{ marginTop: 4 }}>
                {serviceLabel(state, svcForImpact.id)} 当前可用 <strong>{fmtInt(afterSvcCap.availableInput)} / {fmtInt(afterSvcCap.availableOutput)}</strong> Token/s · 调度比例 <strong>{afterRatio?.ratio || '—'}</strong>（{afterRatio?.text || '—'}）
              </div>
            )}
            {success.mode === 'add' && <div style={{ marginTop: 4 }}>新增节点：{success.nodeIds.join('、')}；端点保持 {line.endpoints.map((e) => e.url).join('、') || '—'}</div>}
          </AlertBar>
        </div>
      )}

      {error && <div data-testid="scale-error"><AlertBar tone="err">{error}</AlertBar></div>}
      {!success && dir === 'add' && !imgCheck.ok && (
        <div data-testid="scale-image-warning">
          <AlertBar tone="warn">
            <strong>镜像复核未通过：</strong>{imgCheck.reason}。扩容新增节点将被底座拒绝并保持原供给不变；缩容、停止、下线不受影响，可改选其他配方的产线或先启用/改选镜像。
          </AlertBar>
        </div>
      )}
      {dir === 'remove' && !imgCheck.ok && (
        <AlertBar tone="info">当前配方镜像复核未通过（{imgCheck.reason}），但缩容不校验镜像：仍可移出节点转闲置，原运行状态不受影响。</AlertBar>
      )}
      {!success && !pending && (state.faults.warmupFail || state.faults.weightUnreachable) && (
        <AlertBar tone="warn">演示开关已开启（{state.faults.warmupFail ? '预热失败' : '权重地址不可用'}）：确认扩容会在对应步骤失败并保留原供给；失败后可“清理失败占用”，关闭开关后重试成功。</AlertBar>
      )}
      {!canScale && !pending && (
        <AlertBar tone="warn">{line.status === 'stopped' ? '产线已停止：保留节点与租金继续计费，可用吞吐为 0；请先启动后再扩缩容。' : `仅运行中产线可扩缩容（当前：${line.status}）。`}</AlertBar>
      )}
      {fault.faulted && line.status === 'running' && <AlertBar tone="warn">当前故障/不可用：{fault.reason}；扩缩容不会消除故障，可用吞吐仍为 0，恢复后生效。</AlertBar>}

      {pending && !success && (
        <div data-testid="scale-failure">
          <AlertBar tone="err">
            <strong>扩容失败（原供给不变）：</strong>{failed?.error || line.pendingScale?.error || '上次扩容失败占用已清理'} · 失败节点：{(line.pendingScale?.nodeIds || failed?.nodeIds || []).map((id) => `${id}（${state.nodes.find((n) => n.id === id)?.name || id}）`).join('、')}
            <div className="v3-help">{failed?.cleaned ? '失败占用已清理（节点已释放并停止计费），可重试扩容。' : '新增节点占用尚未清理，清理前不得重试；当前可用产能保持原值。'}</div>
          </AlertBar>
          {taskForFailure && (
            <div className="v3-card" style={{ marginBottom: 12 }}>
              <div className="v3-card-h"><div className="v3-card-title">任务 {taskForFailure.id} · {taskForFailure.status === 'failed' ? '失败' : taskForFailure.status === 'success' ? '成功' : taskForFailure.status}</div></div>
              <div className="v3-card-b" data-testid="scale-task-steps">
                {taskForFailure.steps.map((s, i) => (
                  <div key={i} className="v3-flex" style={{ alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <Tag tone={s.status === 'success' ? 'ok' : s.status === 'failed' ? 'err' : s.status === 'running' ? 'info' : 'ghost'}>{s.name}</Tag>
                    <span className="v3-muted v3-small">{s.status === 'failed' ? (s.note || taskForFailure.error || '失败') : s.status === 'success' ? '完成' : '待执行'}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="v3-btn-row" style={{ marginBottom: 14 }}>
            {!failed?.cleaned && (line.pendingScale || failed) && (
              <LoadingButton busy={busy} className="v3-btn ghost" onClick={doCleanup} data-testid="btn-cleanup-line">清理失败占用</LoadingButton>
            )}
            <LoadingButton busy={busy} className="v3-btn primary" onClick={doRetry} disabled={!!line.pendingScale || !(failed?.cleaned || retryPlan)} data-testid="btn-retry-line">重试扩容</LoadingButton>
            {line.pendingScale && !failed?.cleaned && <span className="v3-help">未清理前不得重试</span>}
          </div>
        </div>
      )}

      {!success && !pending && (
        <>
          <div className="v3-seg" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <button type="button" className={`v3-seg-btn ${dir === 'add' ? 'active' : ''}`} onClick={() => { setDir('add'); setError(''); }} disabled={!canScale} data-testid="scale-mode-add">扩容（加空闲节点）</button>
            <button type="button" className={`v3-seg-btn ${dir === 'remove' ? 'active' : ''}`} onClick={() => { setDir('remove'); setError(''); }} disabled={!canScale} data-testid="scale-mode-remove">缩容（移出节点转闲置）</button>
          </div>

          {dir === 'add' ? (
            <div className="v3-card" style={{ marginBottom: 14 }}>
              <div className="v3-card-h">
                <div>
                  <div className="v3-card-title">选择空闲节点</div>
                  <div className="v3-card-desc">集群 {line.clusterId} 同集群空闲节点；仅空闲、健康、租期覆盖且型号匹配的节点可选；已占用节点给出原因并禁用。</div>
                </div>
              </div>
              <div className="v3-card-b">
                {candidateRows.length === 0 ? (
                  <EmptyState icon="server" title="集群内没有可扩容节点" desc={`集群 ${line.clusterId} 的全部节点均已在产线 ${line.id} 中，或当前工厂无更多同集群节点。请先在 P03/P04 分配并加入同型号节点。`} />
                ) : (
                  groups.map((gid) => {
                    const rows = candidateRows.filter((c) => (c.node.groupId || '未分组') === gid);
                    if (!rows.length) return null;
                    return (
                      <div key={gid} style={{ marginBottom: 12 }}>
                        <div className="v3-section-title" style={{ marginBottom: 6 }}>{gid} 组 <span className="v3-muted v3-small">· 来自资源组 {gid}</span></div>
                        <div className="v3-card" style={{ marginBottom: 0 }}>
                          <div className="v3-card-b" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {rows.map(({ node, elig }) => {
                              const checked = selectedAdd.includes(node.id);
                              return (
                                <label key={node.id} className="v3-checkbox-row" style={{ opacity: elig.ok ? 1 : 0.58, cursor: elig.ok && canScale ? 'pointer' : 'not-allowed' }} data-testid={`scale-node-row-${node.id}`}>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={!elig.ok || !canScale || busy}
                                    onChange={() => toggleAdd(node.id)}
                                    data-testid={elig.ok ? 'scale-add-node' : `scale-add-node-disabled-${node.id}`}
                                    data-node-id={node.id}
                                  />
                                  <span className="v3-strong">{node.name}</span>
                                  <span className="v3-muted">{node.chipLabel} · {node.cards} 卡 · {fmtRmbInt(node.hourlyRate)}/h</span>
                                  {elig.ok ? <Tag tone={checked ? 'brand' : 'ghost'}>{checked ? '已选' : '空闲可选'}</Tag> : <Tag tone="warn">{elig.reason}</Tag>}
                                  {checked && line.topology === 'pd' && (
                                    <span className="v3-btn-row" style={{ marginLeft: 'auto' }} onClick={(e) => e.preventDefault()}>
                                      <button type="button" className={`v3-btn sm ${roleFor(node.id) === 'prefill' ? 'primary' : 'ghost'}`} onClick={() => setRoles((prev) => ({ ...prev, [node.id]: 'prefill' }))} data-testid={`scale-role-prefill-${node.id}`}>Prefill</button>
                                      <button type="button" className={`v3-btn sm ${roleFor(node.id) === 'decode' ? 'primary' : 'ghost'}`} onClick={() => setRoles((prev) => ({ ...prev, [node.id]: 'decode' }))} data-testid={`scale-role-decode-${node.id}`}>Decode</button>
                                    </span>
                                  )}
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <div className="v3-card" style={{ marginBottom: 14 }}>
              <div className="v3-card-h">
                <div>
                  <div className="v3-card-title">选择要缩容移出的节点</div>
                  <div className="v3-card-desc">移出后占用段结束，节点转闲置计费；角色不足或单元不完整时底座拒绝并保持原分配。</div>
                </div>
              </div>
              <div className="v3-card-b" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {line.assignments.map((a) => {
                  const n = state.nodes.find((x) => x.id === a.nodeId);
                  const checked = selectedRemove.includes(a.nodeId);
                  return (
                    <label key={a.nodeId} className="v3-checkbox-row" style={{ cursor: canScale ? 'pointer' : 'not-allowed' }}>
                      <input type="checkbox" checked={checked} disabled={!canScale || busy} onChange={() => toggleRemove(a.nodeId)} data-testid={`scale-remove-node-${a.nodeId}`} />
                      <span className="v3-strong">{n?.name || a.nodeId}</span>
                      <span className="v3-muted">{a.groupId || n?.groupId || '—'} · {a.role === 'mixed' ? '混合' : a.role === 'prefill' ? 'Prefill' : 'Decode'} · {n?.cards ?? '—'} 卡 · {n ? `${fmtRmbInt(n.hourlyRate)}/h` : '—'}</span>
                      {checked && <Tag tone="warn">将移出并转闲置</Tag>}
                    </label>
                  );
                })}
                {line.assignments.length === 0 && <EmptyState icon="server" title="产线没有节点" desc="当前产线未分配节点，无法缩容。" />}
              </div>
            </div>
          )}

          {hardBlock.length > 0 && <AlertBar tone="warn">{hardBlock[0]}</AlertBar>}

          <div className="v3-card" style={{ marginBottom: 14 }}>
            <div className="v3-card-h">
              <div>
                <div className="v3-card-title">变更预览（当前 → {dir === 'add' ? '扩容后' : '缩容后'}）</div>
                <div className="v3-card-desc">{projection.note}{projection.bottleneck ? ` · ${projection.bottleneck}` : ''}</div>
              </div>
            </div>
            <div className="v3-card-b">
              <div className="v3-table-wrap">
                <table className="v3-table" data-testid="scale-preview-table">
                  <thead><tr><th>指标</th><th className="num">当前</th><th className="num">{dir === 'add' ? '扩容后' : '缩容后'}</th></tr></thead>
                  <tbody>
                    <tr><td>节点数</td><td className="num">{line.assignments.length}</td><td className="num v3-strong">{projection.nodes}</td></tr>
                    <tr><td>加速卡</td><td className="num">{currentCards}</td><td className="num v3-strong">{projection.cards}</td></tr>
                    <tr><td>卡时单价</td><td className="num">¥{currentCardHour.toFixed(2)}/卡时</td><td className="num v3-strong">¥{projection.cardHourRate.toFixed(2)}/卡时</td></tr>
                    <tr><td>部署成本</td><td className="num">{fmtRmbInt(currentHourly)}/h</td><td className="num v3-strong">{fmtRmbInt(projection.hourlyRate)}/h</td></tr>
                    <tr><td>标准吞吐（输入 / 输出 Token/s）</td><td className="num">{fmtInt(lineCap.standardInput)} / {fmtInt(lineCap.standardOutput)}</td><td className="num v3-strong">{fmtInt(projection.standardInput)} / {fmtInt(projection.standardOutput)}</td></tr>
                    <tr><td>预计可用吞吐（输入 / 输出 Token/s）</td><td className="num">{fmtInt(lineCap.availableInput)} / {fmtInt(lineCap.availableOutput)}</td><td className="num v3-strong">{fmtInt(projection.availableInput)} / {fmtInt(projection.availableOutput)}</td></tr>
                    <tr>
                      <td>保障缺口（当日最大，输入 / 输出）</td>
                      <td className="num" style={{ color: gapBeforeIn + gapBeforeOut > 0 ? 'var(--v3-red)' : undefined }}>{fmtInt(gapBeforeIn)} / {fmtInt(gapBeforeOut)}</td>
                      <td className="num v3-strong" style={{ color: gapAfterIn + gapAfterOut > 0 ? 'var(--v3-red)' : 'var(--v3-green)' }}>{fmtInt(gapAfterIn)} / {fmtInt(gapAfterOut)}</td>
                    </tr>
                    <tr>
                      <td>调度比例</td>
                      <td className="num">{ratioBefore ? ratioBefore.ratio : '—'}</td>
                      <td className="num v3-strong">{ratioAfter ? ratioAfter.ratio : '—'}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              {svcForImpact && (
                <div className="v3-help" style={{ marginTop: 8 }}>
                  {serviceLabel(state, svcForImpact.id)} 可用：{fmtInt(svcImpact?.beforeInput ?? 0)} / {fmtInt(svcImpact?.beforeOutput ?? 0)} → <strong>{fmtInt(svcImpact?.afterInput ?? 0)} / {fmtInt(svcImpact?.afterOutput ?? 0)}</strong> Token/s。
                  {activeGuarantees.length > 0 ? ` 受影响保障：${activeGuarantees.map((g) => `${g.id}（${guaranteeDept(state, g)}）`).join('、')}；当日最大已保障 L = ${fmtInt(ledgerForSvc?.totalLInput ?? 0)} / ${fmtInt(ledgerForSvc?.totalLOutput ?? 0)}，缺口 ${fmtInt(gapBeforeIn)} / ${fmtInt(gapBeforeOut)} → ${fmtInt(gapAfterIn)} / ${fmtInt(gapAfterOut)}。` : ' 当前服务暂无生效保障。'}
                  {ratioBefore && ratioAfter && ratioBefore.type === 'capacity' && (
                    <div>按产能分配比例：{ratioBefore.ratio} → {ratioAfter.ratio}（当前 {ratioBefore.text}；变更后 {ratioAfter.text}）</div>
                  )}
                  {ratioBefore && ratioBefore.type !== 'capacity' && (
                    <div>调度策略为 {ratioBefore.ratio}（非按产能比例），保存后按新可用吞吐重新计算候选。</div>
                  )}
                  {line.topology === 'pd' && projection.units <= Math.min(
                    Math.floor(line.assignments.filter((a) => a.role === 'prefill').length / perP),
                    Math.floor(line.assignments.filter((a) => a.role === 'decode').length / perD),
                  ) && dir === 'add' && (
                    <div style={{ marginTop: 4, color: '#a35300' }}>分离线仅增单侧角色时联合校验：其他瓶颈未解除，预计可用产能保持原值（{fmtInt(projection.availableInput)} / {fmtInt(projection.availableOutput)}）；{projection.bottleneck}。</div>
                  )}
                </div>
              )}
              {!svcForImpact && <div className="v3-help" style={{ marginTop: 8 }}>产线未绑定模型服务：扩缩容只影响本线节点、成本与标准吞吐，无服务保障影响。</div>}
              <div className="v3-help" style={{ marginTop: 6 }}>
                确认前展示保障影响：变更将更新节点数、标准/可用吞吐与服务调度比例（{svcForImpact ? `${svcForImpact.id} ${fmtInt(svcImpact?.afterInput ?? 0)} / ${fmtInt(svcImpact?.afterOutput ?? 0)}` : '无服务'}）；执行中提交按钮锁定，防重复提交。
              </div>
            </div>
          </div>
        </>
      )}
    </Drawer>
  );
}