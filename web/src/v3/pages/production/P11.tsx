import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { PageProps } from '../../contract';
import type { LineRecord, V3State } from '../../mock/types';
import { useV3Store, getState } from '../../mock/store';
import { dayStartMs, formatShDateTime, parseMs } from '../../mock/time';
import { fmtInt, fmtPercent, fmtPercentRaw, fmtRmbInt } from '../../format';
import {
  AlertBar, ConfirmDialog, Drawer, EmptyState, FilterBar, KeyValue, LoadingButton, PageHeader, Tag,
} from '../../shell/ui';
import { Icon } from '../../components/Icon';
import {
  StatusTag, capacityRatio, chipLabelOfLine, costText, guaranteeDept, imageFrameworkText, imageRuntimeText,
  lineImageSnapshot, lineModelLabel, modelVersionLabel, recipeImageSnapshot, serviceShort, todayOf,
} from './shared';
import { CreateLineWizard } from './P11Wizard';
import { ScaleLineDrawer, type ScaleContext, type ScaleRetryPlan } from './P11Scale';

type BusyKind = 'stop' | 'offline' | 'deploy' | 'start' | 'restart' | 'cleanup' | 'retry' | null;

function roleText(role: string): string {
  return role === 'mixed' ? '混合' : role === 'prefill' ? 'Prefill' : role === 'decode' ? 'Decode' : role;
}

function deriveRetryPlan(state: V3State, line: LineRecord, nodeIds: string[]): ScaleRetryPlan {
  const roles: Record<string, 'mixed' | 'prefill' | 'decode'> = {};
  const p = line.assignments.filter((a) => a.role === 'prefill').length;
  const d = line.assignments.filter((a) => a.role === 'decode').length;
  const fallback: 'prefill' | 'decode' = d <= p ? 'decode' : 'prefill';
  for (const id of nodeIds) {
    if (line.topology === 'mixed') { roles[id] = 'mixed'; continue; }
    const segs = state.occupancy.filter((o) => o.nodeId === id && o.lineId === line.id).sort((a, b) => b.start.localeCompare(a.start));
    const r = segs[0]?.role;
    roles[id] = r === 'prefill' || r === 'decode' ? r : fallback;
  }
  return { nodeIds, roles };
}

function reconstructAssignments(state: V3State, line: LineRecord): LineRecord['assignments'] {
  const segs = state.occupancy
    .filter((o) => o.lineId === line.id)
    .slice()
    .sort((a, b) => a.start.localeCompare(b.start));
  const byNode = new Map<string, 'mixed' | 'prefill' | 'decode'>();
  for (const o of segs) {
    if (o.role) byNode.set(o.nodeId, o.role);
  }
  if (!byNode.size) {
    for (const h of line.scaleHistory || []) {
      for (const id of h.nodeIds) {
        const n = state.nodes.find((x) => x.id === id);
        if (!n) continue;
        byNode.set(id, line.topology === 'mixed' ? 'mixed' : (line.assignments.find((a) => a.nodeId === id)?.role || (line.topology === 'pd' ? 'decode' : 'mixed')));
      }
    }
  }
  const out: LineRecord['assignments'] = [];
  for (const [nodeId, role] of byNode.entries()) {
    const node = state.nodes.find((n) => n.id === nodeId);
    if (!node) continue;
    out.push({ nodeId, role, groupId: node.groupId || '' });
  }
  return out;
}

/* ==================== 详情抽屉 ==================== */

function LineDetailDrawer({
  lineId, navigate, notify, onClose, onOpenScale, onStop, onOffline, onStart, onRestart, onDeploy, onCleanup, onRetry,
  actionBusy, retryPlan, actionError,
}: {
  lineId: string;
  navigate: PageProps['navigate'];
  notify: PageProps['notify'];
  onClose: () => void;
  onOpenScale: (lineId: string) => void;
  onStop: (lineId: string) => void;
  onOffline: (lineId: string) => void;
  onStart: (lineId: string) => void;
  onRestart: (lineId: string) => void;
  onDeploy: (lineId: string) => void;
  onCleanup: (lineId: string) => void;
  onRetry: (lineId: string) => void;
  actionBusy: BusyKind;
  retryPlan: ScaleRetryPlan | null;
  actionError: { kind: string; message: string } | null;
}) {
  const { state, selectors } = useV3Store();
  const line = state.lines.find((l) => l.id === lineId) || null;
  if (!line) return null;
  const recipe = state.recipes.find((r) => r.id === line.recipeId) || null;
  const imgSnap = lineImageSnapshot(state, line);
  const imgCheck = selectors.validateRecipeImage(state, recipe);
  const model = state.models.find((m) => m.id === line.modelId);
  const cluster = state.clusters.find((c) => c.id === line.clusterId);
  const svc = line.serviceId ? state.services.find((s) => s.id === line.serviceId) || null : null;
  const cap = selectors.computeLineCapacity(state, line.id) as ReturnType<typeof import('../../mock/selectors').computeLineCapacity>;
  const fault = selectors.lineFaultInfo(state, line);
  const endpointOk = selectors.lineEndpointHealthy(state, line);
  const cards = line.assignments.reduce((s, a) => s + (state.nodes.find((n) => n.id === a.nodeId)?.cards || 0), 0);
  const hourly = line.assignments.reduce((s, a) => s + (state.nodes.find((n) => n.id === a.nodeId)?.hourlyRate || 0), 0);
  const today = todayOf(state);
  const costAll = selectors.computeCostBreakdown(state, dayStartMs(today), parseMs(state.clock)) as {
    byLine: Array<{ lineId: string | null; serviceId: string | null; cardHours: number; cost: number }>;
    byService: Array<{ serviceId: string; cost: number; cardHours: number }>;
  };
  const lineCost = costAll.byLine.find((l) => l.lineId === line.id);
  const svcCost = svc ? costAll.byService.find((s) => s.serviceId === svc.id) : null;
  const svcCap = svc ? selectors.computeServiceCapacity(state, svc.id) as { availableInput: number; availableOutput: number; standardInput: number; standardOutput: number } : null;
  const ratio = svc ? capacityRatio(state, svc.id) : null;
  const tasks = state.tasks.filter((t) => t.targetType === 'line' && t.targetId === line.id).slice().reverse();
  const latestTask = tasks[0] || null;
  const occupancy = state.occupancy.filter((o) => o.lineId === line.id).slice().sort((a, b) => b.start.localeCompare(a.start));
  const busy = actionBusy !== null;
  const hasPending = !!line.pendingScale;
  const hasDeployFailure = !!line.failure;
  const showScaleRetry = !hasPending && !hasDeployFailure && !!retryPlan && line.status === 'running';
  const failureNodeIds = line.pendingScale?.nodeIds || line.failure?.addedNodeIds || (showScaleRetry ? retryPlan!.nodeIds : []);
  const failureError = line.pendingScale?.error || line.failure?.error || '';
  const failureTaskId = line.pendingScale?.taskId || line.failure?.taskId || (showScaleRetry ? latestTask?.id : null) || null;
  const failureTask = failureTaskId ? state.tasks.find((t) => t.id === failureTaskId) : null;

  return (
    <Drawer
      open
      title={<span>{line.name} <StatusTag status={line.status} label={({ running: '运行中', stopped: '已停止', draft: '草稿', failed: '失败', offline: '已下线' } as Record<string, string>)[line.status] || line.status} /></span>}
      subtitle={`${line.id} · ${modelVersionLabel(state, line.modelId, line.versionId)} · ${recipe?.chipLabel || chipLabelOfLine(state, line)} · ${line.topology === 'pd' ? 'PD 分离' : '混合'} · 集群 ${line.clusterId} · 配方 ${line.recipeId} v${line.recipeVersion} · 镜像 ${imgSnap.imageId}（${imageFrameworkText(imgSnap)} / ${imageRuntimeText(imgSnap)}） · 基线 ${line.baselineSnapshot?.code || '—'}`}
      onClose={onClose}
      width={760}
      testId="line-detail-drawer"
      footer={(
        <>
          <button className="v3-btn ghost" onClick={() => onOpenScale(line.id)} disabled={busy || line.status !== 'running' || hasPending} data-testid="btn-scale-line" title={line.status !== 'running' ? '仅运行中产线可扩缩容' : hasPending ? '请先清理失败占用' : ''}>
            扩缩容
          </button>
          {line.status === 'running' && (
            <>
              <button className="v3-btn ghost" onClick={() => onStop(line.id)} disabled={busy} data-testid="btn-stop-line">停止</button>
              <button className="v3-btn ghost" onClick={() => onRestart(line.id)} disabled={busy} data-testid="btn-restart-line">重启</button>
            </>
          )}
          {line.status === 'stopped' && (
            <>
              <button className="v3-btn primary" onClick={() => onStart(line.id)} disabled={busy} data-testid="btn-start-line">启动</button>
              <button className="v3-btn ghost" onClick={() => onRestart(line.id)} disabled={busy} data-testid="btn-restart-line">重启</button>
            </>
          )}
          {line.status === 'draft' && !hasDeployFailure && (
            <>
              {line.assignments.length > 0 && <button className="v3-btn primary" onClick={() => onDeploy(line.id)} disabled={busy} data-testid="btn-deploy-line-row">部署</button>}
              <button className="v3-btn ghost" onClick={() => onRetry(line.id)} disabled={busy} data-testid="btn-retry-line">部署 / 重试</button>
            </>
          )}
          {line.status !== 'offline' && line.status !== 'failed' && (
            <button className="v3-btn ghost" onClick={() => onOffline(line.id)} disabled={busy} data-testid="btn-offline-line">下线</button>
          )}
        </>
      )}
    >
      {actionError && (
        <div data-testid="line-action-error"><AlertBar tone="err"><strong>操作被拒绝：</strong>{actionError.message}</AlertBar></div>
      )}
      {fault.faulted && line.status === 'running' && (
        <div data-testid="line-fault-alert"><AlertBar tone="err"><strong>产线故障/不可用：</strong>{fault.reason}。占用继续计费，可用吞吐为 0；当前服务缺口按台账实时计算。</AlertBar></div>
      )}
      {line.status === 'running' && !imgCheck.ok && (
        <div data-testid="line-image-check"><AlertBar tone="warn"><strong>镜像复核未通过：</strong>{imgCheck.reason}。运行中产线继续运行、可服务、可计费；新部署与扩容新增节点会被底座拒绝并给出原因；缩容、停止、下线不受影响。</AlertBar></div>
      )}
      {line.status === 'running' && !endpointOk && <AlertBar tone="warn"><strong>端点异常：</strong>端点已从服务调度候选中排除；{line.id === 'L01' ? '演示开关：端点失效' : '请检查端点健康'}。</AlertBar>}
      {line.status === 'stopped' && (
        <AlertBar tone="warn"><strong>已停止：</strong>保留节点 {line.assignments.map((a) => a.nodeId).join('、') || '—'} 与占用，继续按 {fmtRmbInt(hourly)}/h 计费；端点停用，可用吞吐为 0。启动/重启可恢复。</AlertBar>
      )}
      {line.status === 'offline' && (
        <AlertBar tone="info">产线已下线：节点已释放转闲置，停止该线部署计费（费用转入工厂闲置）；不可再扩缩容或启动。</AlertBar>
      )}
      {(hasPending || hasDeployFailure || showScaleRetry) && (
        <div data-testid="line-failure-box">
          <AlertBar tone="err">
            <strong>{hasDeployFailure ? '部署失败' : '扩容失败'}（{hasPending || hasDeployFailure ? '失败占用待清理' : '已清理，可重试'}）：</strong>
            {failureError || (showScaleRetry ? '上次扩容失败占用已清理，可重试' : '任务失败')}
            <div>失败节点：{failureNodeIds.map((id) => `${id}（${state.nodes.find((n) => n.id === id)?.name || id}）`).join('、') || '—'}</div>
            <div className="v3-help">
              {hasPending || hasDeployFailure
                ? '未清理前不得重试；当前原供给保持不变。清理会关闭失败/扩容新增占用段（计费至清理时刻）并释放节点。'
                : '重试将重新占用上述节点并执行加载 → 预热 → 健康检查；如演示开关仍开启会再次失败并保留原供给。'}
            </div>
          </AlertBar>
          {failureTask && (
            <div className="v3-card" style={{ marginBottom: 10 }}>
              <div className="v3-card-h"><div className="v3-card-title">失败任务 {failureTask.id} · {failureTask.title}</div><div className="v3-card-desc">{failureTask.error || failureTask.errorCode || ''}</div></div>
              <div className="v3-card-b" data-testid="task-steps-failure">
                {failureTask.steps.map((s, i) => (
                  <div key={i} className="v3-flex" style={{ alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <Tag tone={s.status === 'success' ? 'ok' : s.status === 'failed' ? 'err' : s.status === 'running' ? 'info' : 'ghost'}>{s.name}</Tag>
                    <span className={s.status === 'failed' ? 'v3-error-text' : 'v3-muted v3-small'}>{s.status === 'failed' ? (s.note || failureTask.error || '失败') : s.status === 'success' ? '完成' : '待执行'}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className="v3-btn-row" style={{ marginBottom: 12 }}>
            {(hasPending || hasDeployFailure) && (
              <LoadingButton busy={actionBusy === 'cleanup'} className="v3-btn ghost" onClick={() => onCleanup(line.id)} disabled={busy && actionBusy !== 'cleanup'} data-testid="btn-cleanup-line">清理失败占用</LoadingButton>
            )}
            <LoadingButton busy={actionBusy === 'retry'} className="v3-btn primary" onClick={() => onRetry(line.id)} disabled={(hasPending || hasDeployFailure) || (busy && actionBusy !== 'retry') || !(showScaleRetry || line.status === 'draft' || hasDeployFailure)} data-testid="btn-retry-line">重试</LoadingButton>
            {(hasPending || hasDeployFailure) && <span className="v3-help">未清理前不得重试</span>}
          </div>
        </div>
      )}
      {line.status === 'running' && (
        <AlertBar tone="ok">
          部署任务已投产：端点 {line.endpoints.map((e) => e.url).join('、') || '—'}；标准吞吐 {fmtInt(cap.standardInput)} / {fmtInt(cap.standardOutput)}，可用 {fmtInt(cap.availableInput)} / {fmtInt(cap.availableOutput)} Token/s。
          <div style={{ marginTop: 6 }}>
            <button className="v3-link" onClick={() => { navigate(`/services/bindings?lineId=${line.id}${line.serviceId ? `&service=${line.serviceId}` : ''}`); notify('已跳转模型服务 P12：可查看/接入该产线', 'ok'); }} data-testid="btn-add-line-to-service">
              {line.serviceId ? `接入/查看模型服务（已绑定 ${line.serviceId}）` : '接入模型服务'} →
            </button>
          </div>
        </AlertBar>
      )}

      <div className="v3-section-title">配方与镜像引用快照（投产时锁定）</div>
      <div className="v3-card" style={{ marginBottom: 12 }}>
        <div className="v3-card-b" data-testid="line-image-ref">
          <KeyValue
            items={[
              { label: '配方 / 版本', value: `${line.recipeId} v${line.recipeVersion}${recipe ? ` · ${recipe.name}` : ''}` },
              { label: '机型', value: imgSnap.chipLabel },
              { label: '推理镜像版本', value: imgSnap.imageId === '—' ? '未选择' : imgSnap.imageId },
              { label: '镜像名称 / tag', value: imgSnap.image ? `${imgSnap.image.name} · ${imgSnap.image.repoUrl}:${imgSnap.image.tag}（镜像版本 ${imgSnap.image.version}）` : imgSnap.imageRef },
              { label: '推理框架（名称 + 版本）', value: imageFrameworkText(imgSnap) },
              { label: '运行环境', value: imageRuntimeText(imgSnap) },
              { label: '镜像当前状态', value: <StatusTag status={imgSnap.status === 'enabled' ? 'enabled' : imgSnap.status === 'disabled' ? 'disabled' : 'invalid'} label={imgSnap.statusLabel} /> },
              { label: '快照说明', value: imgSnap.image && imgSnap.status === 'disabled' ? '镜像已停用不改变本产线快照；仅阻止新部署/扩容新增节点' : '历史引用锁定：不随配方改版或镜像停用变化' },
            ]}
          />
        </div>
      </div>

      <div className="v3-section-title">节点分配</div>
      {line.assignments.length === 0 ? (
        <div className="v3-muted" style={{ marginBottom: 12 }}>尚未分配节点{line.status === 'draft' ? '（草稿：请在创建向导弹上选择节点并部署）' : ''}。</div>
      ) : (
        <div className="v3-table-wrap" style={{ marginBottom: 12 }}>
          <table className="v3-table" data-testid="line-assignments-table">
            <thead><tr><th>资源组</th><th>角色</th><th>节点</th><th>型号</th><th className="num">加速卡</th><th className="num">小时租金</th><th>占用状态</th></tr></thead>
            <tbody>
              {line.assignments.map((a) => {
                const n = state.nodes.find((x) => x.id === a.nodeId);
                const occ = state.occupancy.find((o) => o.nodeId === a.nodeId && o.lineId === line.id && o.end === null);
                return (
                  <tr key={a.nodeId}>
                    <td>{a.groupId || n?.groupId || '—'}</td>
                    <td>{roleText(a.role)}</td>
                    <td className="v3-strong">{n?.name || a.nodeId}</td>
                    <td>{n?.chipLabel || '—'}</td>
                    <td className="num">{n?.cards ?? '—'}</td>
                    <td className="num">{n ? `${fmtRmbInt(n.hourlyRate)}/h` : '—'}</td>
                    <td>{occ ? <Tag tone="info">占用中 · 自 {formatShDateTime(occ.start)}</Tag> : <Tag tone="ghost">无活动占用</Tag>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="v3-section-title">端点</div>
      {line.endpoints.length === 0 ? (
        <div className="v3-muted" style={{ marginBottom: 12 }}>尚未生成端点（部署成功后生成 mock://endpoint/{line.id}）。</div>
      ) : (
        <div className="v3-table-wrap" style={{ marginBottom: 12 }}>
          <table className="v3-table">
            <thead><tr><th>端点 ID</th><th>地址</th><th>状态</th><th>服务归属</th></tr></thead>
            <tbody>
              {line.endpoints.map((e) => (
                <tr key={e.id}>
                  <td>{e.id}</td>
                  <td className="mono">{e.url}</td>
                  <td>{line.status === 'running' && endpointOk ? <Tag tone="ok" dot>healthy</Tag> : <Tag tone="err" dot>unhealthy</Tag>}{line.id === 'L01' && state.faults.endpointFail ? '（端点失效开关）' : ''}</td>
                  <td>{svc ? serviceShort(state, svc.id) : '待归属（未绑定服务）'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="v3-section-title">指标（Token/s）</div>
      <KeyValue
        items={[
          { label: '标准输入 / 输出', value: `${fmtInt(cap.standardInput)} / ${fmtInt(cap.standardOutput)}` },
          { label: '可用输入 / 输出', value: `${fmtInt(cap.availableInput)} / ${fmtInt(cap.availableOutput)}` },
          { label: '完整单元（配置 / 可用）', value: `${cap.configuredUnits} / ${cap.availableUnits}` },
          { label: '状态 / 原因', value: cap.schedulable ? <Tag tone="ok">可调度</Tag> : <Tag tone="err">{cap.reason || fault.reason || '不可调度'}</Tag> },
          { label: '单元明细', value: line.topology === 'pd' ? `P=${cap.breakdown.completeP} D=${cap.breakdown.completeD} KV=${cap.breakdown.kvSupportedUnits} 联测=${cap.breakdown.confirmedUnits}` : `有效节点 ${cap.breakdown.validNodes} 台` },
          { label: '可用率（可用/标准）', value: cap.standardInput > 0 ? fmtPercent(cap.availableInput / cap.standardInput, 1) : '—' },
        ]}
      />
      <div style={{ height: 10 }} />
      {svc && (
        <div className="v3-card" style={{ marginBottom: 10 }}>
          <div className="v3-card-b">
            <div className="v3-flex-between" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div>
                <div className="v3-strong">服务归属：{svc.id} · {svc.callId}（{svc.status === 'enabled' ? '已启用' : svc.status}）</div>
                <div className="v3-muted v3-small">
                  {svc.displayName} 可用 <strong>{fmtInt(svcCap?.availableInput ?? 0)} / {fmtInt(svcCap?.availableOutput ?? 0)}</strong> Token/s · 标准 {fmtInt(svcCap?.standardInput ?? 0)} / {fmtInt(svcCap?.standardOutput ?? 0)}
                  {ratio?.type === 'capacity' ? ` · 调度比例 ${ratio.ratio}（${ratio.text}）` : ` · 调度策略 ${svc.policy.type}`}
                </div>
              </div>
              <button className="v3-btn ghost sm" onClick={() => navigate(`/services/bindings?service=${svc.id}&lineId=${line.id}`)}>前往模型服务</button>
            </div>
          </div>
        </div>
      )}

      <div className="v3-section-title">成本（今日 {today} 起至模拟当前时刻）</div>
      <KeyValue
        items={[
          { label: '当前卡时（本线）', value: lineCost ? `${lineCost.cardHours.toFixed(2)} 卡时` : '0 卡时' },
          { label: '小时成本', value: `${fmtRmbInt(hourly)}/h（卡时单价 ¥${cards > 0 ? (hourly / cards).toFixed(2) : '—'}/卡时）` },
          { label: '今日累计成本（本线）', value: lineCost ? fmtRmbInt(lineCost.cost) : '¥0' },
          { label: '服务归属 / 累计', value: svc ? `${svc.id}${svcCost ? ` · ${fmtRmbInt(svcCost.cost)}` : ''}` : '待归属部署成本（未绑定模型服务）' },
          { label: '计费口径', value: line.status === 'stopped' ? '停止保留节点与租金，继续计费' : line.status === 'offline' ? '已释放节点，停止该线计费（转闲置）' : '部署占用期间计费（含预热/故障占用）' },
        ]}
      />

      <div style={{ height: 14 }} />
      <div className="v3-section-title">任务记录</div>
      {tasks.length === 0 ? (
        <div className="v3-muted" style={{ marginBottom: 12 }}>暂无任务记录。</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 12 }}>
          {tasks.map((t, idx) => (
            <div key={t.id} className="v3-card" style={{ marginBottom: 0 }} data-testid={`line-task-${t.id}`}>
              <div className="v3-card-b">
                <div className="v3-flex-between" style={{ flexWrap: 'wrap', gap: 8 }}>
                  <div>
                    <span className="v3-strong">{t.title}</span> <StatusTag status={t.status} label={t.status === 'failed' ? '失败' : t.status === 'success' ? '成功' : t.status === 'running' ? '执行中' : '待处理'} />
                    <div className="v3-muted v3-small">{t.type} · 开始 {formatShDateTime(t.startedAt)} {t.finishedAt ? `· 结束 ${formatShDateTime(t.finishedAt)}` : ''} {t.errorCode ? `· ${t.errorCode}` : ''}</div>
                  </div>
                </div>
                {t.error && <AlertBar tone="err">{t.error}</AlertBar>}
                <div data-testid={idx === 0 ? 'task-steps' : `task-steps-${t.id}`} style={{ marginTop: 6 }}>
                  {t.steps.map((s, i) => (
                    <div key={i} className="v3-flex" style={{ alignItems: 'center', gap: 8, marginBottom: 4 }}>
                      <Tag tone={s.status === 'success' ? 'ok' : s.status === 'failed' ? 'err' : s.status === 'running' ? 'info' : 'ghost'}>{s.name}</Tag>
                      <span className={s.status === 'failed' ? 'v3-error-text' : 'v3-muted v3-small'}>{s.status === 'failed' ? (s.note || t.error || '失败') : s.status === 'success' ? '完成' : '待执行'}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="v3-section-title">占用区间</div>
      {occupancy.length === 0 ? (
        <div className="v3-muted">暂无占用记录（从未部署或已释放）。</div>
      ) : (
        <div className="v3-table-wrap">
          <table className="v3-table" data-testid="line-occupancy-table">
            <thead><tr><th>节点</th><th>角色</th><th>占用开始</th><th>占用结束</th><th>状态</th></tr></thead>
            <tbody>
              {occupancy.map((o) => (
                <tr key={o.id}>
                  <td>{state.nodes.find((n) => n.id === o.nodeId)?.name || o.nodeId}</td>
                  <td>{roleText(o.role || 'mixed')}</td>
                  <td>{formatShDateTime(o.start)}</td>
                  <td>{o.end ? formatShDateTime(o.end) : '至今'}</td>
                  <td>{o.end ? <Tag tone="ghost">已释放</Tag> : <Tag tone="info">占用中</Tag>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Drawer>
  );
}

/* ==================== 页面 ==================== */

export default function ProductionLinesPage({ navigate, notify, query }: PageProps) {
  const { state, actions, selectors, tx } = useV3Store();
  const [modelFilter, setModelFilter] = useState('');
  const [clusterFilter, setClusterFilter] = useState('');
  const [topologyFilter, setTopologyFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [detailId, setDetailId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createKey, setCreateKey] = useState(0);
  const [createGroupId, setCreateGroupId] = useState('');
  const [scaleLineId, setScaleLineId] = useState<string | null>(null);
  const [scaleContext, setScaleContext] = useState<ScaleContext>({});
  const [scaleRetry, setScaleRetry] = useState<Record<string, ScaleRetryPlan>>({});

  const [confirmAction, setConfirmAction] = useState<{ kind: 'stop' | 'offline'; lineId: string } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  const confirmBusyRef = useRef(false);

  const [actionBusy, setActionBusy] = useState<BusyKind>(null);
  const actionBusyRef = useRef(false);
  const [actionError, setActionError] = useState<{ lineId: string; kind: string; message: string } | null>(null);
  const showActionError = (lineId: string, kind: string, message: string) => setActionError({ lineId, kind, message });
  const clearActionError = (lineId?: string) => setActionError((prev) => (!prev || !lineId || prev.lineId === lineId ? null : prev));

  const qstr = query.toString();
  const lastQ = useRef('');
  const openCreate = (groupId = '') => {
    setCreateGroupId(groupId);
    setCreateKey((k) => k + 1);
    setCreateOpen(true);
  };
  const openScale = (lineId: string, ctx: ScaleContext = {}) => {
    setScaleContext(ctx);
    setScaleLineId(lineId);
  };
  const clearQueryIfNeeded = () => {
    if (qstr) navigate('/production-line/lines', { replace: true });
  };

  useEffect(() => {
    if (!qstr) {
      lastQ.current = '';
      return;
    }
    if (lastQ.current === qstr) return;
    lastQ.current = qstr;
    const id = query.get('id');
    if (id) {
      if (state.lines.some((l) => l.id === id)) setDetailId(id);
      else notify(`未找到产线 ${id}，已返回生产线列表`, 'warn');
    }
    if (query.get('create') === '1') {
      openCreate(query.get('groupId') || '');
    }
    const sc = query.get('scale');
    const ex = query.get('expand');
    const raw = sc && sc !== '1' ? sc : ex && ex !== '1' ? ex : '';
    const fallback = (sc === '1' || ex === '1') ? (query.get('lineId') || '') : '';
    const lid = raw || fallback;
    if (lid) {
      if (state.lines.some((l) => l.id === lid)) {
        openScale(lid, {
          service: query.get('service') || undefined,
          model: query.get('model') || undefined,
          demand: query.get('demand') || undefined,
          groupId: query.get('groupId') || undefined,
        });
      } else {
        notify(`未找到产线 ${lid}`, 'warn');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qstr]);

  const lineModels = useMemo(() => Array.from(new Set(state.lines.map((l) => l.modelId))), [state.lines]);
  const clusters = useMemo(() => Array.from(new Set(state.lines.map((l) => l.clusterId))), [state.lines]);
  const statuses = useMemo(() => Array.from(new Set(state.lines.map((l) => l.status))), [state.lines]);
  const filteredLines = useMemo(() => state.lines.filter((l) => {
    if (modelFilter && l.modelId !== modelFilter) return false;
    if (clusterFilter && l.clusterId !== clusterFilter) return false;
    if (topologyFilter && l.topology !== topologyFilter) return false;
    if (statusFilter && l.status !== statusFilter) return false;
    return true;
  }), [state.lines, modelFilter, clusterFilter, topologyFilter, statusFilter]);

  // 行数据（标准/可用/服务/故障）
  const rows = useMemo(() => filteredLines.map((line) => {
    const cap = selectors.computeLineCapacity(state, line.id) as ReturnType<typeof import('../../mock/selectors').computeLineCapacity>;
    const fault = selectors.lineFaultInfo(state, line);
    const endpointOk = selectors.lineEndpointHealthy(state, line);
    const svc = line.serviceId ? state.services.find((s) => s.id === line.serviceId) || null : null;
    const svcCap = svc ? selectors.computeServiceCapacity(state, svc.id) as { availableInput: number; availableOutput: number } : null;
    const cards = line.assignments.reduce((s, a) => s + (state.nodes.find((n) => n.id === a.nodeId)?.cards || 0), 0);
    const imgSnap = lineImageSnapshot(state, line);
    return { line, cap, fault, endpointOk, svc, svcCap, cards, imgSnap };
  }), [filteredLines, state, selectors]);

  // ===== 生命周期 =====
  const openConfirm = (kind: 'stop' | 'offline', lineId: string) => {
    setConfirmError('');
    setConfirmAction({ kind, lineId });
  };

  const doConfirm = () => {
    if (!confirmAction || confirmBusyRef.current) return;
    confirmBusyRef.current = true;
    setConfirmBusy(true);
    setConfirmError('');
    const line = state.lines.find((l) => l.id === confirmAction.lineId);
    if (!line) { setConfirmError('产线不存在'); setConfirmBusy(false); confirmBusyRef.current = false; return; }
    const res = confirmAction.kind === 'stop'
      ? actions.stopLine({ lineId: line.id })
      : actions.offlineLine({ lineId: line.id });
    confirmBusyRef.current = false;
    setConfirmBusy(false);
    if (!res.ok) {
      setConfirmError(res.error || '操作失败');
      showActionError(line.id, confirmAction.kind, res.error || '操作失败');
      notify(res.error || '操作失败', 'err');
      return;
    }
    clearActionError(line.id);
    const hourly = line.assignments.reduce((s, a) => s + (state.nodes.find((n) => n.id === a.nodeId)?.hourlyRate || 0), 0);
    if (confirmAction.kind === 'stop') {
      notify(`已停止产线 ${line.id}：保留节点 ${line.assignments.map((a) => a.nodeId).join('、') || '—'} 与占用，继续计费 ${fmtRmbInt(hourly)}/h；端点已停用、可用吞吐为 0`, 'ok');
    } else {
      notify(`已下线产线 ${line.id}：释放节点 ${line.assignments.map((a) => a.nodeId).join('、') || '（无）'} 转闲置，停止该线计费`, 'ok');
    }
    setConfirmAction(null);
  };

  const runSimple = (kind: 'start' | 'restart' | 'deploy', lineId: string) => {
    if (actionBusyRef.current) return;
    const line = state.lines.find((l) => l.id === lineId);
    if (!line) return;
    actionBusyRef.current = true;
    setActionBusy(kind);
    let res: { ok: boolean; error?: string; data?: any };
    if (kind === 'start') res = actions.startLine({ lineId });
    else if (kind === 'restart') res = actions.restartLine({ lineId });
    else res = actions.deployLine({ lineId });
    actionBusyRef.current = false;
    setActionBusy(null);
    if (!res.ok) {
      showActionError(line.id, kind, res.error || '操作失败');
      notify(res.error || '操作失败', 'err');
      return;
    }
    clearActionError(line.id);
    if (kind === 'deploy') {
      const data = res.data as { line: LineRecord; task: { status?: string } | null; warning?: string };
      if (data.warning || data.line?.status === 'failed') {
        showActionError(line.id, 'deploy', data.warning || '预热失败');
        notify(`部署失败：${data.warning || '预热失败'}；新增节点占用中，请清理后重试`, 'err');
      } else {
        notify(`部署成功：${line.id} 已运行，端点已更新；请接入模型服务`, 'ok');
      }
    } else {
      notify(kind === 'start' ? `已启动产线 ${line.id}：端点恢复、可用吞吐恢复` : `已重启产线 ${line.id}：重新预热与健康检查通过`, 'ok');
    }
  };

  const doCleanup = (lineId: string) => {
    if (actionBusyRef.current) return;
    const line = state.lines.find((l) => l.id === lineId);
    if (!line) return;
    if (!line.pendingScale && !line.failure) {
      notify('当前没有待清理的失败占用', 'warn');
      return;
    }
    const pendingNodes = line.pendingScale?.nodeIds || [];
    const plan = pendingNodes.length ? deriveRetryPlan(state, line, pendingNodes) : null;
    actionBusyRef.current = true;
    setActionBusy('cleanup');
    const res = actions.cleanupFailedDeployment({ lineId });
    actionBusyRef.current = false;
    setActionBusy(null);
    if (!res.ok) {
      showActionError(lineId, 'cleanup', res.error || '清理失败');
      notify(res.error || '清理失败', 'err');
      return;
    }
    clearActionError(lineId);
    const data = res.data as { line: LineRecord; releasedNodes: string[] };
    if (plan) {
      setScaleRetry((prev) => ({ ...prev, [lineId]: plan }));
      notify(`已清理失败占用：释放新增节点 ${data.releasedNodes.join('、') || plan.nodeIds.join('、')}（计费至清理时刻）；原供给不变，可重试扩容`, 'ok');
    } else {
      notify(`已清理失败占用：释放节点 ${data.releasedNodes.join('、') || '（无）'} 并回闲置；产线回到草稿，可重试部署`, 'ok');
    }
  };

  const doRetry = (lineId: string) => {
    if (actionBusyRef.current) return;
    const line = state.lines.find((l) => l.id === lineId);
    if (!line) return;
    if (line.pendingScale) {
      notify('存在未清理的失败占用，请先执行“清理失败占用”', 'err');
      return;
    }
    if (line.failure) {
      notify('存在未清理的失败占用，请先执行“清理失败占用”', 'err');
      return;
    }
    actionBusyRef.current = true;
    setActionBusy('retry');
    try {
      // 扩容失败清理后重试扩容
      const plan = scaleRetry[lineId];
      if (plan && line.status === 'running') {
        const res = actions.scaleLine({ lineId, addNodeIds: plan.nodeIds, roles: line.topology === 'pd' ? plan.roles : undefined });
        if (!res.ok) {
          showActionError(lineId, 'retry', res.error || '重试扩容失败');
          notify(res.error || '重试扩容失败', 'err');
          return;
        }
        const data = res.data as { line: LineRecord; task: { id?: string; status?: string } | null; warning?: string; failed?: boolean };
        if (data.failed || data.warning || data.line.pendingScale) {
          showActionError(lineId, 'retry', data.line.pendingScale?.error || data.warning || '重试仍失败');
          notify(`${data.warning || data.line.pendingScale?.error || '重试仍失败'}；原供给不变，请关闭演示开关并清理后重试`, 'err');
          return;
        }
        clearActionError(lineId);
        setScaleRetry((prev) => { const n = { ...prev }; delete n[lineId]; return n; });
        const fresh = getState();
        const freshLine = fresh.lines.find((l) => l.id === lineId);
        const svc = line.serviceId ? fresh.services.find((s) => s.id === line.serviceId) : null;
        const cap = selectors.computeLineCapacity(fresh, lineId);
        const svcCap = svc ? selectors.computeServiceCapacity(fresh, svc.id) : null;
        const ratio = svc ? capacityRatio(fresh, svc.id) : null;
        notify(`重试扩容成功：${lineId} 现有 ${freshLine?.assignments.length || 0} 台；标准吞吐 ${fmtInt(cap.standardInput)} / ${fmtInt(cap.standardOutput)}${svcCap ? `；${svc?.id} 可用 ${fmtInt(svcCap.availableInput)} / ${fmtInt(svcCap.availableOutput)}；调度比例 ${ratio?.ratio || '—'}` : ''}`, 'ok');
        return;
      }
      // 初次部署失败清理后重试：底座 cleanup 会移除 assignments，若为空则从占用段/历史恢复草稿节点后再重试
      if (line.status === 'draft' || line.status === 'failed' || line.status === 'stopped') {
        if (line.assignments.length === 0) {
          const restored = reconstructAssignments(state, line);
          if (!restored.length) {
            notify('没有可重试的节点分配，请重新创建产线并选择节点', 'err');
            return;
          }
          const patch = tx((draft) => {
            const l = draft.lines.find((x) => x.id === lineId);
            if (!l) return { ok: false as const, error: '产线不存在' };
            l.assignments = restored;
            return { ok: true as const };
          }, { action: 'line.retry.restore_assignments', actionLabel: '恢复重试部署节点分配', objectType: 'line', objectId: lineId, objectName: line.name, after: { nodeIds: restored.map((a) => a.nodeId) } });
          if (!patch.ok) {
            notify(patch.error || '恢复节点分配失败', 'err');
            return;
          }
        }
        const res = actions.retryDeployLine({ lineId });
        if (!res.ok) {
          showActionError(lineId, 'retry', res.error || '重试部署失败');
          notify(res.error || '重试部署失败', 'err');
          return;
        }
        const data = res.data as { line: LineRecord; task: { status?: string } | null; warning?: string };
        if (data.warning || data.line?.status === 'failed') {
          showActionError(lineId, 'retry', data.warning || '预热失败');
          notify(`重试部署失败：${data.warning || '预热失败'}；请清理后重试`, 'err');
        } else {
          clearActionError(lineId);
          notify(`重试部署成功：${lineId} 已运行，端点已更新；请接入模型服务`, 'ok');
        }
        return;
      }
      notify('当前没有可重试的失败任务', 'warn');
    } finally {
      actionBusyRef.current = false;
      setActionBusy(null);
    }
  };

  const onWizardCreated = (lineId: string, deployed: boolean, warning?: string) => {
    setCreateOpen(false);
    setDetailId(lineId);
    navigate(`/production-line/lines?id=${lineId}`, { replace: true });
    if (!deployed && warning) {
      // 失败任务已由详情展示；此处保持 toast 由向导触发
    }
  };

  const confirmLine = confirmAction ? state.lines.find((l) => l.id === confirmAction.lineId) || null : null;

  // 状态停止/下线影响
  const confirmImpact = useMemo(() => {
    if (!confirmLine) return null;
    const nodes = confirmLine.assignments.map((a) => a.nodeId);
    const hourly = confirmLine.assignments.reduce((s, a) => s + (state.nodes.find((n) => n.id === a.nodeId)?.hourlyRate || 0), 0);
    const svc = confirmLine.serviceId ? state.services.find((s) => s.id === confirmLine.serviceId) : null;
    if (!svc) return {
      nodes, hourly, svc: null,
      capBefore: 0, capBeforeOut: 0, capAfter: 0, capAfterOut: 0,
      gapBefore: 0, gapBeforeOut: 0, gapAfter: 0, gapAfterOut: 0,
      guarantees: [] as Array<{ id: string; dept: string }>, L: 0, Lout: 0,
    };
    const capSvc = selectors.computeServiceCapacity(state, svc.id);
    const ledger = selectors.computeLedger(state, { serviceId: svc.id });
    const cur = ledger.current;
    const L = (cur?.lInput ?? ledger.totalLInput) || 0;
    const Lout = (cur?.lOutput ?? ledger.totalLOutput) || 0;
    const otherCap = capSvc.lines.filter((l) => l.lineId !== confirmLine.id && l.schedulable);
    const afterIn = otherCap.reduce((s, l) => s + l.availableInput, 0);
    const afterOut = otherCap.reduce((s, l) => s + l.availableOutput, 0);
    const gs = state.guarantees.filter((g) => g.serviceId === svc.id && (g.status === 'active' || g.status === 'pending')).map((g) => ({ id: g.id, dept: guaranteeDept(state, g) }));
    return {
      nodes, hourly, svc,
      capBefore: capSvc.availableInput, capBeforeOut: capSvc.availableOutput,
      capAfter: afterIn, capAfterOut: afterOut,
      gapBefore: Math.max(L - capSvc.availableInput, 0), gapBeforeOut: Math.max(Lout - capSvc.availableOutput, 0),
      gapAfter: Math.max(L - afterIn, 0), gapAfterOut: Math.max(Lout - afterOut, 0),
      guarantees: gs, L, Lout,
    };
  }, [confirmLine, state, selectors]);

  return (
    <div className="v3-page" data-testid="page-P11">
      <PageHeader
        title="生产线"
        subtitle={(
          <span>
            P11 · 创建/部署/预热/启停/扩缩容/下线 · 当前模拟时间 {state.clock.replace('T', ' ').replace('+08:00', '')} · {state.factory ? `工厂 ${state.factory.id} ${state.factory.name}` : '尚未建厂'}
          </span>
        )}
        actions={(
          <>
            <button className="v3-btn ghost" onClick={() => navigate('/capacity/ledger')} data-testid="btn-line-ledger">查看产能台账</button>
            <button className="v3-btn primary" onClick={() => openCreate('')} data-testid="btn-create-line"><Icon name="plus" size={16} />创建生产线</button>
          </>
        )}
      />

      {actionError && (
        <div data-testid="line-action-error">
          <AlertBar tone="err">
            <strong>操作被拒绝（{actionError.lineId} · {actionError.kind}）：</strong>{actionError.message}
            <button className="v3-link" onClick={() => clearActionError()} style={{ marginLeft: 8 }}>关闭提示</button>
          </AlertBar>
        </div>
      )}

      {!state.factory && (
        <AlertBar tone="warn">
          当前场景尚未建厂：请先到 <button className="v3-link" onClick={() => navigate('/compute/centers')}>算力中心 P02</button> 登记中心并建厂，分配节点、创建集群和资源组后，再回到本页创建产线。
        </AlertBar>
      )}

      <div className="v3-card" style={{ marginTop: 12 }}>
        <div className="v3-card-b">
          <FilterBar
            actions={<button className="v3-btn ghost sm" onClick={() => { setModelFilter(''); setClusterFilter(''); setTopologyFilter(''); setStatusFilter(''); }}>清除筛选</button>}
          >
            <select className="v3-select" aria-label="按模型筛选" data-testid="filter-line-model" value={modelFilter} onChange={(e) => setModelFilter(e.target.value)}>
              <option value="">全部模型</option>
              {lineModels.map((id) => <option key={id} value={id}>{modelVersionLabel(state, id, state.lines.find((l) => l.modelId === id)?.versionId || '')}</option>)}
            </select>
            <select className="v3-select" aria-label="按集群筛选" data-testid="filter-line-cluster" value={clusterFilter} onChange={(e) => setClusterFilter(e.target.value)}>
              <option value="">全部集群</option>
              {clusters.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <select className="v3-select" aria-label="按拓扑筛选" data-testid="filter-line-topology" value={topologyFilter} onChange={(e) => setTopologyFilter(e.target.value)}>
              <option value="">全部拓扑</option>
              <option value="mixed">混合部署</option>
              <option value="pd">PD 分离</option>
            </select>
            <select className="v3-select" aria-label="按状态筛选" data-testid="filter-line-status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">全部状态</option>
              {statuses.map((s) => <option key={s} value={s}>{({ running: '运行中', stopped: '已停止', draft: '草稿', failed: '失败', offline: '已下线', deploying: '部署中', prewarming: '预热中' } as Record<string, string>)[s] || s}</option>)}
            </select>
          </FilterBar>

          {state.lines.length === 0 ? (
            <EmptyState
              icon="factory"
              title={state.factory ? '还没有生产线' : '尚未建厂，暂无生产线'}
              desc={state.factory
                ? <span>创建第一条生产线：选择模型版本与已发布配方（有效基线）、同厂就绪集群与空闲节点，确认部署后按“占用 → 加载 → 预热 → 健康检查 → 投产”执行。<br />演示二扩产请在 P09 需求详情点“去扩产”，或直接在本页选择运行中产线扩缩容。</span>
                : '完成建厂、分配节点、创建集群后才能创建生产线。'}
              action={state.factory
                ? <button className="v3-btn primary" onClick={() => openCreate('')}><Icon name="plus" size={16} />创建生产线</button>
                : <button className="v3-btn primary" onClick={() => navigate('/compute/centers')}>前往算力中心</button>}
            />
          ) : filteredLines.length === 0 ? (
            <EmptyState icon="search" title="没有符合筛选条件的产线" desc="调整模型、集群、拓扑或状态筛选，或清除条件查看全部产线。" action={<button className="v3-btn ghost" onClick={() => { setModelFilter(''); setClusterFilter(''); setTopologyFilter(''); setStatusFilter(''); }}>清除筛选</button>} />
          ) : (
            <div className="v3-table-wrap">
              <table className="v3-table" data-testid="line-table">
                <thead>
                  <tr>
                    <th>产线 / 模型</th>
                    <th>配方 / 基线</th>
                    <th>镜像 / 推理框架 / 运行环境</th>
                    <th>集群 / 拓扑</th>
                    <th className="num">节点数</th>
                    <th className="num">卡数</th>
                    <th className="num">标准吞吐 输入/输出</th>
                    <th className="num">当前/可用吞吐 输入/输出</th>
                    <th>服务（可用 / 调度比例）</th>
                    <th>状态</th>
                    <th className="num">利用率</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ line, cap, fault, endpointOk, svc, svcCap, cards, imgSnap }) => {
                    const recipe = state.recipes.find((r) => r.id === line.recipeId);
                    const util = cap.standardInput > 0 ? cap.availableInput / cap.standardInput : null;
                    const pending = !!line.pendingScale;
                    const busy = actionBusy !== null;
                    const hasFailure = pending || !!line.failure;
                    const ratio = svc ? capacityRatio(state, svc.id) : null;
                    return (
                      <tr key={line.id} data-testid={`line-row-${line.id}`}>
                        <td>
                          <div className="v3-strong">{line.name}</div>
                          <div className="v3-muted v3-small">{modelVersionLabel(state, line.modelId, line.versionId)} · {chipLabelOfLine(state, line)}</div>
                        </td>
                        <td>
                          <div>{recipe?.name || line.recipeId}</div>
                          <div className="v3-muted v3-small">{line.recipeId} v{line.recipeVersion} · 基线 {line.baselineSnapshot?.code || '—'}</div>
                        </td>
                        <td data-testid="line-image-ref" data-line-id={line.id}>
                          <div className="v3-strong">{imgSnap.imageId} · {imageFrameworkText(imgSnap)}</div>
                          <div className="v3-muted v3-small">{line.recipeId} v{line.recipeVersion} · {imageRuntimeText(imgSnap)} · tag {imgSnap.imageTag}</div>
                          <div className="v3-muted v3-small">{imgSnap.image ? `${imgSnap.image.name} · 镜像版本 ${imgSnap.imageVersion}` : '未选择推理镜像'}</div>
                          <div style={{ marginTop: 2 }}>
                            <Tag tone={imgSnap.status === 'enabled' ? 'ok' : imgSnap.status === 'disabled' ? 'warn' : 'err'}>{imgSnap.statusLabel}{imgSnap.status === 'disabled' ? '（运行中不受影响）' : ''}</Tag>
                          </div>
                        </td>
                        <td>
                          <div>{line.clusterId}</div>
                          <div className="v3-muted v3-small">{line.topology === 'pd' ? 'PD 分离' : '混合部署'}</div>
                        </td>
                        <td className="num">{line.assignments.length}</td>
                        <td className="num">{cards}</td>
                        <td className="num">{fmtInt(cap.standardInput)} / {fmtInt(cap.standardOutput)}</td>
                        <td className="num">{fmtInt(cap.availableInput)} / {fmtInt(cap.availableOutput)}</td>
                        <td>
                          {svc ? (
                            <>
                              <div>{svc.id} · {svc.callId}</div>
                              <div className="v3-muted v3-small">{fmtInt(svcCap?.availableInput ?? 0)} / {fmtInt(svcCap?.availableOutput ?? 0)}{ratio ? ` · ${ratio.ratio}` : ''}</div>
                            </>
                          ) : <Tag tone="ghost">未绑定服务</Tag>}
                        </td>
                        <td>
                          <StatusTag status={line.status} label={({ running: '运行中', stopped: '已停止', draft: '草稿', failed: '失败', offline: '已下线' } as Record<string, string>)[line.status] || line.status} />
                          {fault.faulted && line.status === 'running' && <div className="v3-error-text v3-small">{fault.reason}</div>}
                          {line.status === 'running' && !endpointOk && <div className="v3-error-text v3-small">端点异常</div>}
                          {line.status === 'stopped' && <div className="v3-muted v3-small">保留节点继续计费</div>}
                          {pending && <div className="v3-error-text v3-small">扩容失败待清理</div>}
                          {line.failure && <div className="v3-error-text v3-small">部署失败待清理</div>}
                        </td>
                        <td className="num">{util === null ? '—' : fmtPercent(util, 1)}<div className="v3-muted v3-small">可用/标准</div></td>
                        <td>
                          <div className="v3-row-actions">
                            <button className="v3-btn ghost sm" onClick={() => setDetailId(line.id)} data-testid={`btn-detail-${line.id}`}>详情</button>
                            <button
                              className="v3-btn ghost sm"
                              disabled={line.status !== 'running' || pending || busy}
                              onClick={() => openScale(line.id)}
                              data-testid={line.id === 'L02' && !detailId ? 'btn-scale-line' : `btn-scale-line-${line.id}`}
                              title={line.status !== 'running' ? '仅运行中产线可扩缩容' : pending ? '请先清理失败占用' : ''}
                            >扩缩容</button>
                            {line.status === 'running' && (
                              <button className="v3-btn ghost sm" onClick={() => openConfirm('stop', line.id)} disabled={busy} data-testid={line.id === 'L02' && !detailId ? 'btn-stop-line' : `btn-stop-line-${line.id}`}>停止</button>
                            )}
                            {line.status === 'stopped' && (
                              <button className="v3-btn primary sm" onClick={() => runSimple('start', line.id)} disabled={busy} data-testid={`btn-start-line-${line.id}`}>{actionBusy === 'start' ? '提交中…' : '启动'}</button>
                            )}
                            {(line.status === 'running' || line.status === 'stopped') && (
                              <button className="v3-btn ghost sm" onClick={() => runSimple('restart', line.id)} disabled={busy} data-testid={`btn-restart-line-${line.id}`}>重启</button>
                            )}
                            {line.status === 'draft' && line.assignments.length > 0 && (
                              <button className="v3-btn primary sm" onClick={() => runSimple('deploy', line.id)} disabled={busy} data-testid={`btn-deploy-line-${line.id}`}>部署</button>
                            )}
                            {hasFailure && (
                              <>
                                <button className="v3-btn ghost sm" onClick={() => doCleanup(line.id)} disabled={busy} data-testid={line.id === 'L02' && !detailId ? 'btn-cleanup-line' : `btn-cleanup-line-${line.id}`}>{actionBusy === 'cleanup' ? '提交中…' : '清理'}</button>
                                <button className="v3-btn ghost sm" onClick={() => doRetry(line.id)} disabled={busy || pending || !!line.failure} data-testid={line.id === 'L02' && !detailId ? 'btn-retry-line' : `btn-retry-line-${line.id}`}>重试</button>
                              </>
                            )}
                            {line.status !== 'offline' && line.status !== 'failed' && (
                              <button className="v3-btn ghost sm" onClick={() => openConfirm('offline', line.id)} disabled={busy} data-testid={line.id === 'L02' && !detailId ? 'btn-offline-line' : `btn-offline-line-${line.id}`}>下线</button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {filteredLines.length > 0 && (
            <div className="v3-help" style={{ marginTop: 10 }}>
              流水线操作说明：扩缩容/启停/下线等动作在行内与详情均可执行；扩缩容成功后会同步更新节点数、标准与可用吞吐及服务调度比例（如 L02 扩至 3 台 → S01 可用 220,000/44,000，比例 5:6）。停止保留节点与租金；下线需先摘除服务绑定并释放/迁移保障，释放后节点转闲置并停止该线计费。
            </div>
          )}
        </div>
      </div>

      {/* 详情抽屉 */}
      {detailId && state.lines.some((l) => l.id === detailId) && (
        <LineDetailDrawer
          lineId={detailId}
          navigate={navigate}
          notify={notify}
          onClose={() => { setDetailId(null); clearQueryIfNeeded(); }}
          onOpenScale={(lid) => openScale(lid, { service: state.lines.find((l) => l.id === lid)?.serviceId || undefined })}
          onStop={(lid) => openConfirm('stop', lid)}
          onOffline={(lid) => openConfirm('offline', lid)}
          onStart={(lid) => runSimple('start', lid)}
          onRestart={(lid) => runSimple('restart', lid)}
          onDeploy={(lid) => runSimple('deploy', lid)}
          onCleanup={(lid) => doCleanup(lid)}
          onRetry={(lid) => doRetry(lid)}
          actionBusy={actionBusy}
          retryPlan={scaleRetry[detailId] || null}
          actionError={actionError && actionError.lineId === detailId ? { kind: actionError.kind, message: actionError.message } : null}
        />
      )}

      {/* 创建向导弹窗 */}
      {createOpen && (
        <CreateLineWizard
          key={createKey}
          onClose={() => { setCreateOpen(false); clearQueryIfNeeded(); }}
          onCreated={onWizardCreated}
          notify={notify}
          navigate={navigate}
          initialGroupId={createGroupId || undefined}
        />
      )}

      {/* 扩缩容抽屉 */}
      {scaleLineId && state.lines.some((l) => l.id === scaleLineId) && (
        <ScaleLineDrawer
          key={`${scaleLineId}:${scaleContext.demand || ''}`}
          lineId={scaleLineId}
          context={scaleContext}
          notify={notify}
          navigate={navigate}
          onClose={() => { setScaleLineId(null); setScaleContext({}); clearQueryIfNeeded(); }}
          retryPlan={scaleRetry[scaleLineId] || null}
          onSaveRetryPlan={(lid, plan) => setScaleRetry((prev) => {
            const next = { ...prev };
            if (plan) next[lid] = plan; else delete next[lid];
            return next;
          })}
        />
      )}

      {/* 停止 / 下线确认 */}
      <ConfirmDialog
        open={!!confirmLine && !!confirmAction}
        title={confirmAction?.kind === 'stop' ? `确认停止产线 ${confirmLine?.id || ''}` : `确认下线产线 ${confirmLine?.id || ''}`}
        confirmLabel={confirmBusy ? '提交中…' : confirmAction?.kind === 'stop' ? '确认停止（保留节点计费）' : '确认下线（释放节点转闲置）'}
        cancelLabel="取消"
        tone={confirmAction?.kind === 'offline' ? 'danger' : 'brand'}
        busy={confirmBusy}
        onCancel={() => { if (!confirmBusy) { setConfirmAction(null); setConfirmError(''); } }}
        onConfirm={doConfirm}
        testId={confirmAction?.kind === 'stop' ? 'confirm-stop-line' : 'confirm-offline-line'}
        confirmTestId="btn-confirm-line-action"
      >
        {confirmLine && confirmAction && confirmImpact && (
          <>
            {confirmError && <AlertBar tone="err">{confirmError}</AlertBar>}
            <KeyValue
              items={[
                { label: '影响对象', value: `${confirmLine.id} ${confirmLine.name} · ${modelVersionLabel(state, confirmLine.modelId, confirmLine.versionId)}` },
                { label: '节点 / 资源', value: `${confirmLine.assignments.length} 台 / ${confirmLine.assignments.reduce((s, a) => s + (state.nodes.find((n) => n.id === a.nodeId)?.cards || 0), 0)} 卡（${confirmImpact.nodes.join('、') || '无'}）` },
                { label: '成本变化', value: confirmAction.kind === 'stop' ? `保留节点与占用，继续按 ${fmtRmbInt(confirmImpact.hourly)}/h 计费（不释放）` : `释放节点后转为工厂闲置计费，停止 ${confirmLine.id} 部署计费（${fmtRmbInt(confirmImpact.hourly)}/h 转闲置）` },
                { label: '保障 / 服务影响', value: confirmImpact.svc ? `${confirmImpact.svc.id} 可用 ${fmtInt(confirmImpact.capBefore)} / ${fmtInt(confirmImpact.capBeforeOut)} → ${fmtInt(confirmImpact.capAfter)} / ${fmtInt(confirmImpact.capAfterOut)}；当日最大已保障 L=${fmtInt(confirmImpact.L)} / ${fmtInt(confirmImpact.Lout)}，缺口 ${fmtInt(confirmImpact.gapBefore)} / ${fmtInt(confirmImpact.gapBeforeOut)} → ${fmtInt(confirmImpact.gapAfter)} / ${fmtInt(confirmImpact.gapAfterOut)} Token/s` : '未绑定模型服务：无服务保障影响' },
              ]}
            />
            {confirmAction.kind === 'offline' && confirmLine.serviceId && (
              <AlertBar tone="warn">
                下线前需先摘除服务绑定并释放/迁移受影响保障：本线仍绑定 <strong>{confirmLine.serviceId}</strong>{confirmImpact.guarantees.length ? `（关联保障 ${confirmImpact.guarantees.map((g) => `${g.id}·${g.dept}`).join('、')}）` : ''}。底座将拒绝下线并返回可处理原因；确认后错误会显示在此。
                <div className="v3-btn-row" style={{ marginTop: 6 }}>
                  <button className="v3-link" onClick={() => { setConfirmAction(null); navigate(`/services/bindings?service=${confirmLine.serviceId}&lineId=${confirmLine.id}`); }}>前往模型服务摘除绑定 →</button>
                  <button className="v3-link" onClick={() => { setConfirmAction(null); navigate(`/capacity/ledger?service=${confirmLine.serviceId}&lineId=${confirmLine.id}&tab=guarantees`); }}>前往产能台账释放/迁移保障 →</button>
                </div>
              </AlertBar>
            )}
            {confirmAction.kind === 'offline' && confirmError && (
              <div className="v3-help">处理建议：在 P12 模型服务摘除 {confirmLine.id} 绑定，并在 P09/P10 释放或迁移关联保障（依据上一步错误提示），然后回到本页重新下线。</div>
            )}
            {confirmAction.kind === 'stop' && (
              <div className="v3-help">停止保留节点与租金（继续计费），端点停用并置不可用；启动/重启可恢复；停止后不可扩缩容。</div>
            )}
            {confirmAction.kind === 'offline' && !confirmLine.serviceId && (
              <div className="v3-help">下线将释放全部节点占用段（转闲置计费）并置产线 offline；停止该线计费，不可再启动或扩缩容。</div>
            )}
          </>
        )}
      </ConfirmDialog>
    </div>
  );
}