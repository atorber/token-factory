import { useMemo, useState } from 'react';
import { PageHeader, Panel, Metric, Badge, StatusBadge, Btn, EmptyState, Tabs } from '../../components/ui';
import { useV4Store } from '../../mock/store';
import {
  resolveMonitorWindow,
  clusterMonitorRows,
  monitorCoverage,
} from '../../mock/ops';
import { lineCapacityDetailAt } from '../../mock/core';
import { formatInt, fmtTime as formatTime } from '../../format';
import { RangeBar, MissingValue, MissingBanner, useMonitoringRange, go, monoTime } from './shared';

export default function P19Page() {
  const state = useV4Store();
  const { range, setRange, query } = useMonitoringRange('15m');
  const resolved = useMemo(() => resolveMonitorWindow(state, range.kind, { startIso: range.startIso, endIso: range.endIso }), [state, range]);
  const startIso = resolved.startIso;
  const endIso = resolved.endIso;
  const clusters = useMemo(() => clusterMonitorRows(state, startIso, endIso), [state, startIso, endIso]);
  const coverage = useMemo(() => monitorCoverage(state, startIso, endIso), [state, startIso, endIso]);
  const focusCluster = query.get('cluster') || '';
  const [selectedId, setSelectedId] = useState(focusCluster || (clusters[0]?.clusterId || ''));
  const [tab, setTab] = useState<'members' | 'groups' | 'tasks' | 'faults'>('members');

  if (state.clusters.length === 0) {
    return (
      <div className="v4-page" data-testid="page-P19">
        <PageHeader title="集群监控" subtitle="P19 · 生产监控" description="节点健康、分组占用、资源余量与调度任务。" />
        <EmptyState
          title="当前场景尚无集群"
          description="从零建厂场景需先在 P03 接管节点，并在 P04 创建同构集群后查看集群监控。"
          action={<Btn variant="primary" onClick={() => go('/compute/clusters')}>前往计算集群</Btn>}
        />
      </div>
    );
  }

  const selected = clusters.find((c) => c.clusterId === selectedId) || clusters[0];
  const totalNodes = clusters.reduce((a, c) => a + c.nodeIds.length, 0);
  const totalHealthy = clusters.reduce((a, c) => a + c.healthyNodes, 0);
  const totalCards = clusters.reduce((a, c) => a + c.totalCards, 0);
  const occupiedCards = clusters.reduce((a, c) => a + c.occupiedCards, 0);
  const freeNodes = clusters.reduce((a, c) => a + c.freeNodes, 0);
  const scheduleFailures = clusters.reduce((a, c) => a + c.schedulingFailures.length, 0);
  const clusterNodes = selected ? state.nodes.filter((n) => selected.nodeIds.includes(n.id)) : [];
  const clusterLines = selected ? state.productionLines.filter((l) => selected.lineIds.includes(l.id)) : [];
  const clusterTasks = selected ? (state.clusters.find((c) => c.id === selected.clusterId)?.tasks || []) : [];

  return (
    <div className="v4-page" data-testid="page-P19">
      <PageHeader
        title="集群监控"
        subtitle={`P19 · 生产监控 · ${state.factory?.name || '—'}`}
        description="节点健康、分组占用、资源余量、调度失败与工作负载；下钻定位异常成员、资源组与任务。"
        actions={
          <>
            <Badge tone="blue" dot>实时快照 {formatTime(state.clock)}</Badge>
            <Badge tone={scheduleFailures > 0 || totalHealthy < totalNodes ? 'red' : 'green'}>
              异常节点 {totalNodes - totalHealthy} · 调度失败 {scheduleFailures}
            </Badge>
          </>
        }
      />
      <RangeBar range={range} onChange={setRange} resolved={resolved} clockIso={state.clock} />
      <MissingBanner coverage={coverage} />

      <div className="v4-metric-grid">
        <Metric label="集群" value={formatInt(clusters.length)} unit="个" sub={`${totalNodes} 台节点 · ${selected?.nodeModel || '同构'} 独立 Kubernetes 集群`} />
        <Metric label="节点健康" value={`${totalHealthy} / ${totalNodes}`} unit="台" tone={totalHealthy < totalNodes ? 'red' : 'green'} sub={`异常 ${totalNodes - totalHealthy} 台`} hint={`快照 ${formatTime(state.clock)}`} />
        <Metric label="分组占用卡数" value={`${occupiedCards} / ${totalCards}`} unit="卡" tone="blue" sub={`部署率 ${totalCards > 0 ? ((occupiedCards / totalCards) * 100).toFixed(1) : '—'}% · 可调度空闲节点 ${freeNodes} 台`} />
        <Metric label="调度失败 / 工作负载" value={formatInt(scheduleFailures)} unit="项" tone={scheduleFailures > 0 ? 'red' : 'default'} sub={`运行产线 ${selected ? selected.lineIds.length : 0} 条 · 实例 ${selected ? selected.instanceCount : 0} 个`} />
      </div>

      <Panel title="集群总览" description="节点健康、分组占用、资源余量、调度失败与工作负载；点击行下钻异常成员、资源组和任务。" padded={false}>
        <div style={{ overflowX: 'auto' }}>
          <table className="v4-table" data-testid="p19-cluster-table">
            <thead>
              <tr>
                <th>集群</th>
                <th>机型</th>
                <th>健康 / 状态</th>
                <th className="num">节点健康</th>
                <th className="num">分组占用</th>
                <th className="num">分组空闲节点</th>
                <th className="num">资源余量（Token/s）</th>
                <th>工作负载</th>
                <th className="num">调度失败</th>
                <th>异常成员</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {clusters.map((c) => (
                <tr
                  key={c.clusterId}
                  className={`ma-row-clickable ${selected?.clusterId === c.clusterId ? 'ma-row-focus' : ''}`.trim()}
                  onClick={() => setSelectedId(c.clusterId)}
                  data-testid={`p19-cluster-row-${c.clusterId}`}
                >
                  <td>
                    <div className="ma-cell-main">{c.code}</div>
                    <div className="ma-cell-sub">{c.name}</div>
                  </td>
                  <td>{c.nodeModel}</td>
                  <td><StatusBadge status={c.health} /><span className="ma-cell-sub"> {c.status}</span></td>
                  <td className="num">{c.healthyNodes} / {c.nodeIds.length}</td>
                  <td className="num">
                    {c.groupRows.reduce((a, g) => a + g.occupiedNodes, 0)} / {c.nodeIds.length} 台
                    <div className="ma-cell-sub">{c.occupiedCards}/{c.totalCards} 卡</div>
                  </td>
                  <td className="num">{c.freeNodes} 台</td>
                  <td className="num">{formatInt(c.remainingCapacity.in)} / {formatInt(c.remainingCapacity.out)}</td>
                  <td>
                    {c.lineIds.length} 条产线 · {c.instanceCount} 实例
                    {c.ungroupedNodes.length > 0 ? <div className="ma-cell-sub">未分组 {c.ungroupedNodes.length} 台（不可调度）</div> : null}
                  </td>
                  <td className="num">{c.schedulingFailures.length > 0 ? <Badge tone="red">{c.schedulingFailures.length}</Badge> : '0'}</td>
                  <td>
                    {c.abnormalMembers.length === 0 ? (
                      <span className="v4-muted">无</span>
                    ) : (
                      c.abnormalMembers.slice(0, 2).map((m) => (
                        <div key={`${m.kind}-${m.id}`}>
                          <Badge tone={m.kind === 'node' ? 'red' : 'amber'}>{m.kind === 'node' ? '节点' : m.kind === 'group' ? '资源组' : '任务'}</Badge>{' '}
                          <span className="ma-cell-sub">{m.detail}</span>
                        </div>
                      ))
                    )}
                    {c.abnormalMembers.length > 2 ? <div className="ma-cell-sub">等 {c.abnormalMembers.length} 项</div> : null}
                  </td>
                  <td>
                    <button type="button" className="v4-link-btn" onClick={(e) => { e.stopPropagation(); setSelectedId(c.clusterId); }}>
                      下钻 →
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {selected ? (
        <Panel
          title={`集群详情 · ${selected.code} ${selected.name}`}
          description={`${selected.nodeModel} · 健康节点 ${selected.healthyNodes}/${selected.nodeIds.length} · 调度失败 ${selected.schedulingFailures.length} · 异常成员 ${selected.abnormalMembers.length}`}
          actions={
            <Tabs
              items={[
                { key: 'members', label: '成员节点', count: clusterNodes.length },
                { key: 'groups', label: '资源组占用', count: selected.groupRows.length },
                { key: 'tasks', label: '调度任务/失败', count: clusterTasks.length + selected.schedulingFailures.length },
                { key: 'faults', label: '故障与告警', count: selected.activeFaults.length },
              ]}
              value={tab}
              onChange={(k) => setTab(k as typeof tab)}
            />
          }
        >
          {selected.abnormalMembers.length > 0 ? (
            <div className="ma-warn" data-testid="p19-abnormal-members">
              <strong>异常成员定位：</strong>
              {selected.abnormalMembers.map((m) => (
                <span key={`${m.kind}-${m.id}`} style={{ marginRight: 10 }}>
                  [{m.kind === 'node' ? '节点' : m.kind === 'group' ? '资源组' : '任务'}] {m.detail}
                </span>
              ))}
            </div>
          ) : (
            <div className="ma-hint">当前集群无异常成员；未分组节点 {selected.ungroupedNodes.length} 台（不可调度）。</div>
          )}

          {tab === 'members' ? (
            <div style={{ overflowX: 'auto' }}>
              <table className="v4-table" data-testid="p19-member-table">
                <thead>
                  <tr>
                    <th>节点</th>
                    <th>机型</th>
                    <th>健康</th>
                    <th>使用状态</th>
                    <th>资源组</th>
                    <th>所属产线</th>
                    <th className="num">卡数</th>
                    <th>占用实例</th>
                    <th>故障</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {clusterNodes.map((n) => {
                    const grp = state.groups.find((g) => g.id === n.groupId);
                    const line = clusterLines.find((l) => l.nodeIds.includes(n.id));
                    const fault = state.faults.find((f) => f.status === 'active' && ((f.targetType === 'node' && f.targetId === n.id) || (f.targetType === 'card' && state.cards.find((c) => c.id === f.targetId)?.nodeId === n.id)));
                    const insts = state.instances.filter((i) => i.nodeId === n.id);
                    const nHealthy = !fault && n.health === '健康';
                    return (
                      <tr key={n.id} className={!nHealthy ? 'ma-row-focus' : ''}>
                        <td><span className="ma-cell-main">{n.code}</span><div className="ma-cell-sub">{n.id}</div></td>
                        <td>{n.nodeModel}</td>
                        <td><StatusBadge status={fault ? '故障' : n.health} /></td>
                        <td>{n.usage}</td>
                        <td>{grp ? `${grp.code} ${grp.name}` : <Badge tone="amber">未分组（不可调度）</Badge>}</td>
                        <td>{line ? `${line.code} · ${line.status}` : '未占用'}</td>
                        <td className="num">{n.cards}</td>
                        <td>{insts.length ? insts.map((i) => `${i.id}（${i.status}）`).join('、') : '—'}</td>
                        <td>{fault ? <Badge tone="red">{fault.reason}</Badge> : <span className="v4-muted">无</span>}</td>
                        <td>
                          <button type="button" className="v4-link-btn" onClick={() => go('/monitoring/compute', { node: n.id, mrange: range.kind })}>
                            P18 算力监控 →
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}

          {tab === 'groups' ? (
            <div style={{ overflowX: 'auto' }}>
              <table className="v4-table" data-testid="p19-group-table">
                <thead>
                  <tr>
                    <th>资源组</th>
                    <th>用途</th>
                    <th className="num">节点数</th>
                    <th className="num">已占用</th>
                    <th className="num">空闲</th>
                    <th>关联生产线</th>
                    <th>允许角色 / 策略</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.groupRows.map((g) => {
                    const raw = state.groups.find((x) => x.id === g.groupId);
                    return (
                      <tr key={g.groupId}>
                        <td><span className="ma-cell-main">{g.code}</span><div className="ma-cell-sub">{g.name}</div></td>
                        <td>{g.purpose}</td>
                        <td className="num">{g.nodeCount}</td>
                        <td className="num">{g.occupiedNodes}</td>
                        <td className="num">{g.idleNodes}</td>
                        <td>{g.linkedLineIds.length ? g.linkedLineIds.join('、') : <Badge tone="amber">未关联生产线</Badge>}</td>
                        <td>{raw ? `${raw.allowedRoles.join('/')} · ${raw.isolation ? '隔离' : '共享'}` : '—'}</td>
                        <td>
                          <button type="button" className="v4-link-btn" onClick={() => go('/compute/groups', { focus: g.groupId })}>
                            P05 资源组 →
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {selected.ungroupedNodes.length > 0 ? (
                    <tr>
                      <td colSpan={8}>
                        <Badge tone="amber">未分组节点</Badge> {selected.ungroupedNodes.join('、')}（不可调度，需在 P05 整机划组）
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          ) : null}

          {tab === 'tasks' ? (
            <div>
              {selected.schedulingFailures.length > 0 ? (
                <div className="ma-danger" data-testid="p19-schedule-failures">
                  <strong>调度失败 {selected.schedulingFailures.length} 项：</strong>
                  <ul className="ma-window-list" style={{ marginTop: 6 }}>
                    {selected.schedulingFailures.map((f) => (
                      <li key={f.id} className="ma-window-item">
                        <Badge tone="red">失败</Badge>
                        <span>{f.name}</span>
                        <span className="v4-muted">{monoTime(f.at)} · {f.reason}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="ma-hint">暂无调度失败任务；未分组/异构/已占用节点会在调度时被过滤，推理节点同机型整机加入。</div>
              )}
              <table className="v4-table" data-testid="p19-task-table">
                <thead>
                  <tr>
                    <th>任务 ID</th>
                    <th>任务</th>
                    <th>状态</th>
                    <th>时间</th>
                  </tr>
                </thead>
                <tbody>
                  {clusterTasks.map((t) => (
                    <tr key={t.id}>
                      <td>{t.id}</td>
                      <td>{t.name}</td>
                      <td><StatusBadge status={t.status} /></td>
                      <td>{monoTime(t.at)}</td>
                    </tr>
                  ))}
                  {clusterTasks.length === 0 ? (
                    <tr>
                      <td colSpan={4}><EmptyState title="暂无集群任务记录" description="当前集群没有初始化/变更任务。" /></td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
              <div className="ma-detail-box">
                <strong>工作负载与资源余量</strong>
                <table className="v4-table" style={{ marginTop: 6 }}>
                  <thead>
                    <tr>
                      <th>生产线</th>
                      <th>状态 / 健康</th>
                      <th className="num">规模</th>
                      <th className="num">节点</th>
                      <th className="num">标准/有效产能 Token/s</th>
                      <th>节点列表</th>
                    </tr>
                  </thead>
                  <tbody>
                    {clusterLines.map((l) => {
                      const d = lineCapacityDetailAt(state, l, state.clock);
                      return (
                        <tr key={l.id}>
                          <td>{l.code} {l.name}</td>
                          <td><StatusBadge status={l.status} /> {d.faulted ? <Badge tone="red">故障影响</Badge> : null}</td>
                          <td className="num">{l.scale} / {l.targetScale}（待 {l.pendingScale || 0}）</td>
                          <td className="num">{l.nodeIds.length}</td>
                          <td className="num">
                            {formatInt(d.standard.in)}/{formatInt(d.standard.out)} · {formatInt(d.effective.in)}/{formatInt(d.effective.out)}
                          </td>
                          <td>{l.nodeIds.join('、')}</td>
                        </tr>
                      );
                    })}
                    {clusterLines.length === 0 ? (
                      <tr>
                        <td colSpan={6}><MissingValue reason="该集群尚未承载生产线" /></td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {tab === 'faults' ? (
            <div>
              {selected.activeFaults.length === 0 ? (
                <EmptyState title="当前集群无活动故障" description="窗口内无故障事件；可在 P18 模拟单卡故障或在顶部注入故障。" />
              ) : (
                <table className="v4-table">
                  <thead>
                    <tr>
                      <th>故障 ID</th>
                      <th>对象</th>
                      <th>开始</th>
                      <th>原因</th>
                      <th>影响</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selected.activeFaults.map((f) => (
                      <tr key={f.id}>
                        <td>{f.id}</td>
                        <td>{f.targetType === 'line' ? '生产线' : f.targetType === 'node' ? '节点' : '加速卡'} {f.targetId}</td>
                        <td>{monoTime(f.startedAt)}</td>
                        <td>{f.reason}</td>
                        <td>{f.impact}</td>
                        <td>
                          <button type="button" className="v4-link-btn" onClick={() => go('/monitoring/compute', { node: f.targetType === 'node' ? f.targetId : undefined, card: f.targetType === 'card' ? f.targetId : undefined, mrange: range.kind })}>
                            P18 定位设备 →
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ) : null}
        </Panel>
      ) : null}
    </div>
  );
}