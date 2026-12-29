import React, { useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../../contract';
import {
  useV3Store, labelStatus, type Cluster, type NodeRecord, type TaskRecord,
} from '../../mock';
import { Icon } from '../../components/Icon';
import {
  AlertBar, ConfirmDialog, EmptyState, FilterBar, Modal, PageHeader, Tabs, Tag,
} from '../../shell/ui';
import {
  ClusterNodePicker, CreateClusterModal, ErrorLines, FooterLinkButtons, clusterStatusTone, fmtTime,
  groupStats, leaseInfo, nodeOwnership, roleLabel, simulatedUtilization, useActionLock,
} from './shared';

function clusterAnchor(c: Cluster) {
  return { vendor: c.vendor, model: c.model, chipLabel: c.chipLabel };
}

export default function P04Page({ navigate, notify, query }: PageProps) {
  const { state, actions } = useV3Store();

  const [selectedClusterId, setSelectedClusterId] = useState<string>(() => {
    const qid = query.get('id');
    return qid && state.clusters.some((c) => c.id === qid) ? qid : '';
  });
  const [tab, setTab] = useState('members');
  const [search, setSearch] = useState('');
  const [modelFilter, setModelFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');

  const [createOpen, setCreateOpen] = useState(false);
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [addSelected, setAddSelected] = useState<string[]>([]);
  const [addError, setAddError] = useState('');

  const [memberSelected, setMemberSelected] = useState<string[]>([]);
  const [removeError, setRemoveError] = useState('');

  const [taskError, setTaskError] = useState('');
  const [destroyOpen, setDestroyOpen] = useState(false);
  const [destroyError, setDestroyError] = useState('');

  const { locked, run } = useActionLock();

  useEffect(() => {
    const qid = query.get('id');
    if (qid && state.clusters.some((c) => c.id === qid)) {
      if (qid !== selectedClusterId) {
        setSelectedClusterId(qid);
        setTab('members');
        setMemberSelected([]);
        setRemoveError('');
        setTaskError('');
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.toString()]);

  const clusters = state.clusters;
  const cluster = clusters.find((c) => c.id === selectedClusterId) || null;
  const members = useMemo(
    () => (cluster ? state.nodes.filter((n) => n.clusterId === cluster.id) : []),
    [state.nodes, cluster],
  );
  const groups = useMemo(
    () => (cluster ? state.groups.filter((g) => g.clusterId === cluster.id) : []),
    [state.groups, cluster],
  );
  const lines = useMemo(
    () => (cluster ? state.lines.filter((l) => l.clusterId === cluster.id) : []),
    [state.lines, cluster],
  );
  const clusterTasks = useMemo(() => {
    if (!cluster) return [];
    return state.tasks
      .filter((t) => (t.type === 'cluster_init' || t.type === 'cluster_init_retry') && t.targetId === cluster.id)
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  }, [state.tasks, cluster]);

  useEffect(() => {
    setMemberSelected((prev) => prev.filter((id) => members.some((n) => n.id === id)));
  }, [members]);

  const filterModels = useMemo(() => [...new Set(clusters.map((c) => c.model))], [clusters]);

  const filteredClusters = useMemo(() => {
    const q = search.trim().toLowerCase();
    return clusters.filter((c) => {
      if (q && !c.id.toLowerCase().includes(q) && !c.name.toLowerCase().includes(q) && !c.chipLabel.toLowerCase().includes(q)) return false;
      if (modelFilter !== 'all' && c.model !== modelFilter) return false;
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      return true;
    });
  }, [clusters, search, modelFilter, statusFilter]);

  const listStats = useMemo(() => {
    const ready = clusters.filter((c) => c.status === 'ready').length;
    const nodeCount = clusters.reduce((a, c) => a + state.nodes.filter((n) => n.clusterId === c.id).length, 0);
    const cards = clusters.reduce((a, c) => a + state.nodes.filter((n) => n.clusterId === c.id).reduce((b, n) => b + n.cards, 0), 0);
    return { total: clusters.length, ready, nodeCount, cards };
  }, [clusters, state.nodes]);

  /* ---------- 打开详情 ---------- */

  const openCluster = (id: string) => {
    setSelectedClusterId(id);
    setTab('members');
    setMemberSelected([]);
    setRemoveError('');
    setTaskError('');
  };

  const closeDetail = () => {
    setSelectedClusterId('');
    setMemberSelected([]);
    setRemoveError('');
    setTaskError('');
  };

  /* ---------- 添加成员 ---------- */

  const openAddMember = () => {
    setAddSelected([]);
    setAddError('');
    setAddMemberOpen(true);
  };

  const submitAddMember = () => {
    if (!cluster) return;
    setAddError('');
    if (!addSelected.length) {
      setAddError('请至少选择一台同厂同型号、未占用且未入群节点');
      return;
    }
    const res = actions.addClusterMembers({ clusterId: cluster.id, nodeIds: addSelected });
    if (!res.ok) {
      const msg = res.error || '添加成员失败';
      setAddError(msg);
      notify(msg, 'err');
      return;
    }
    setAddMemberOpen(false);
    setAddSelected([]);
    notify(`已将 ${addSelected.length} 台节点加入集群 ${cluster.id}`, 'ok');
  };

  /* ---------- 移除成员 ---------- */

  const removeOne = (node: NodeRecord) => {
    if (!cluster) return;
    run(() => {
      setRemoveError('');
      const res = actions.removeClusterMember({ clusterId: cluster.id, nodeId: node.id });
      if (!res.ok) {
        const msg = res.error || `移除节点 ${node.name} 失败`;
        setRemoveError(msg);
        notify(msg, 'err');
        return;
      }
      setMemberSelected((prev) => prev.filter((id) => id !== node.id));
      notify(`节点 ${node.name} 已退出集群 ${cluster.id}，仍在工厂池“可用未入群”`, 'ok');
    });
  };

  const removeSelectedMembers = () => {
    if (!cluster) return;
    if (!memberSelected.length) {
      setRemoveError('请先勾选要移除的成员节点（点击成员行或复选框），再点击“移除所选成员”');
      notify('请先选择要移除的成员节点', 'warn');
      return;
    }
    run(() => {
      setRemoveError('');
      const errors: string[] = [];
      const okIds: string[] = [];
      for (const id of memberSelected) {
        const n = state.nodes.find((x) => x.id === id);
        if (!n) continue;
        const res = actions.removeClusterMember({ clusterId: cluster.id, nodeId: id });
        if (res.ok) okIds.push(id);
        else errors.push(`节点 ${n.name}：${res.error || '移除失败'}`);
      }
      const remaining = memberSelected.filter((id) => !okIds.includes(id));
      setMemberSelected(remaining);
      if (errors.length) {
        const msg = errors.join('；');
        setRemoveError(msg);
        notify(msg, 'err');
        return;
      }
      notify(`已将 ${okIds.length} 台节点移出集群 ${cluster.id}，节点仍在工厂池“可用未入群”`, 'ok');
    });
  };

  /* ---------- 重试初始化 / 销毁 ---------- */

  const retryInit = () => {
    if (!cluster) return;
    run(() => {
      setTaskError('');
      const res = actions.retryClusterInit({ clusterId: cluster.id });
      if (!res.ok) {
        const msg = res.error || '重试初始化失败';
        setTaskError(msg);
        notify(msg, 'err');
        return;
      }
      const c2 = res.data?.cluster as Cluster | undefined;
      const task = res.data?.task as TaskRecord | undefined;
      if (c2?.status === 'ready') {
        notify(`集群 ${cluster.id} 已就绪${task?.steps?.length ? '（初始化任务完成）' : '（已就绪，重试幂等）'}`, 'ok');
      } else {
        notify(`已重试初始化集群 ${cluster.id}，当前状态：${labelStatus(c2?.status || 'ready')}`, 'ok');
      }
    });
  };

  const openDestroy = () => {
    setDestroyError('');
    setDestroyOpen(true);
  };

  const doDestroy = () => {
    if (!cluster) return;
    run(() => {
      setDestroyError('');
      const res = actions.destroyCluster({ clusterId: cluster.id });
      if (!res.ok) {
        const msg = res.error || '销毁集群失败';
        setDestroyError(msg);
        notify(msg, 'err');
        return;
      }
      setDestroyOpen(false);
      notify(`集群 ${cluster.id} 已销毁`, 'ok');
      closeDetail();
    });
  };

  /* ---------- 列表视图 ---------- */

  const renderList = () => (
    <>
      <PageHeader
        title="计算集群"
        subtitle={<span>同厂同型号节点组成集群；默认创建后模拟初始化（环境准备 → 加入节点 → 健康检查）并置为就绪 · 模拟数据</span>}
        actions={(
          <>
            <button className="v3-btn ghost" onClick={() => navigate('/compute/pool')}>算力池 P03</button>
            <button className="v3-btn primary" data-testid="btn-create-cluster" onClick={() => setCreateOpen(true)}>
              <Icon name="plus" size={15} />创建集群
            </button>
          </>
        )}
      />

      <div className="v3-grid-4 v3-mb-16">
        <div className="v3c-metric-card">
          <div className="v3-metric-label">集群总数</div>
          <div className="v3-metric-value">{listStats.total} <small>个</small></div>
          <div className="v3-metric-sub">已就绪 {listStats.ready} 个</div>
        </div>
        <div className="v3c-metric-card">
          <div className="v3-metric-label">集群成员节点</div>
          <div className="v3-metric-value">{listStats.nodeCount} <small>台</small></div>
          <div className="v3-metric-sub">同厂同型号整机</div>
        </div>
        <div className="v3c-metric-card">
          <div className="v3-metric-label">集群总卡数</div>
          <div className="v3-metric-value">{listStats.cards} <small>卡</small></div>
          <div className="v3-metric-sub">实际节点卡数之和</div>
        </div>
        <div className="v3c-metric-card">
          <div className="v3-metric-label">未分组节点</div>
          <div className="v3-metric-value">{clusters.reduce((a, c) => a + state.nodes.filter((n) => n.clusterId === c.id && !n.groupId).length, 0)} <small>台</small></div>
          <div className="v3-metric-sub">可入群后在 P05 整机入组</div>
        </div>
      </div>

      {clusters.length === 0 ? (
        <div className="v3-card">
          <div className="v3-card-b">
            <EmptyState
              icon="layers"
              title="尚未创建计算集群"
              desc={<span>先到 P02 建厂并分配节点，再在 P03 或本页选择同厂同型号节点创建集群。集群初始化就绪后，可在 P05 基于集群创建资源组。</span>}
              action={(
                <div className="v3-btn-row">
                  <button className="v3-btn primary" onClick={() => setCreateOpen(true)}>创建集群</button>
                  <button className="v3-btn ghost" onClick={() => navigate('/compute/centers?tab=nodes')}>前往 P02 登记/分配节点</button>
                </div>
              )}
            />
          </div>
        </div>
      ) : (
        <>
          <FilterBar
            actions={(
              <button
                className="v3-btn ghost sm"
                onClick={() => { setSearch(''); setModelFilter('all'); setStatusFilter('all'); }}
                disabled={!search && modelFilter === 'all' && statusFilter === 'all'}
              >清除筛选</button>
            )}
          >
            <input
              className="v3-input"
              style={{ minWidth: 190 }}
              placeholder="搜索集群名称 / ID / 型号"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="搜索集群"
            />
            <select className="v3-select" value={modelFilter} onChange={(e) => setModelFilter(e.target.value)} aria-label="型号筛选">
              <option value="all">型号：全部</option>
              {filterModels.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            <select className="v3-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="状态筛选">
              <option value="all">状态：全部</option>
              <option value="ready">就绪</option>
              <option value="planned">规划中</option>
              <option value="initializing">初始化中</option>
              <option value="failed">失败</option>
              <option value="maintenance">维护中</option>
              <option value="destroyed">已注销</option>
            </select>
          </FilterBar>
          <div className="v3-table-wrap">
            <table className="v3-table">
              <thead>
                <tr>
                  <th>集群</th>
                  <th>型号 / 厂商</th>
                  <th>节点 / 总卡数</th>
                  <th>未分组节点</th>
                  <th>资源组</th>
                  <th>关联产线</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredClusters.map((c) => {
                  const mem = state.nodes.filter((n) => n.clusterId === c.id);
                  const grp = state.groups.filter((g) => g.clusterId === c.id);
                  const lns = state.lines.filter((l) => l.clusterId === c.id);
                  return (
                    <tr
                      key={c.id}
                      data-testid={`cluster-row-${c.id}`}
                      className="v3c-click-row"
                      onClick={() => openCluster(c.id)}
                    >
                      <td>
                        <button
                          type="button"
                          className="v3-link v3c-node-link"
                          onClick={(e) => { e.stopPropagation(); openCluster(c.id); }}
                        >
                          <strong>{c.name}</strong>
                        </button>
                        <div className="v3-help"><span className="v3-code">{c.id}</span> · 工厂 {c.factoryId}</div>
                      </td>
                      <td>
                        <div>{c.model}</div>
                        <div className="v3-help">{c.chipLabel} · {c.envTemplate}</div>
                      </td>
                      <td>
                        <div>{mem.length} 台 / {mem.reduce((a, n) => a + n.cards, 0)} 卡</div>
                        <div className="v3-help">每台 {mem[0]?.cards ?? 0} 卡</div>
                      </td>
                      <td>
                        {mem.filter((n) => !n.groupId).length > 0
                          ? <Tag tone="warn">{mem.filter((n) => !n.groupId).length} 台待入组</Tag>
                          : <span className="v3-muted">0 台</span>}
                      </td>
                      <td>{grp.length} 个 <span className="v3-help">{grp.map((g) => g.id).join('、')}</span></td>
                      <td>{lns.filter((l) => l.status !== 'offline').length} 条 <span className="v3-help">{lns.map((l) => l.id).join('、')}</span></td>
                      <td><Tag tone={clusterStatusTone(c.status)}>{labelStatus(c.status)}</Tag></td>
                      <td>
                        <button
                          type="button"
                          className="v3-btn ghost sm"
                          onClick={(e) => { e.stopPropagation(); openCluster(c.id); }}
                        >
                          查看详情
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {filteredClusters.length === 0 && (
                  <tr>
                    <td colSpan={8}>
                      <EmptyState
                        icon="search"
                        title="没有符合筛选条件的集群"
                        desc="调整名称、型号或状态筛选，或清除条件查看全部集群。"
                        action={<button className="v3-btn sm" onClick={() => { setSearch(''); setModelFilter('all'); setStatusFilter('all'); }}>清除条件</button>}
                      />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );

  /* ---------- 详情视图 ---------- */

  const renderDetail = (c: Cluster) => {
    const cards = members.reduce((a, n) => a + n.cards, 0);
    const ungrouped = members.filter((n) => !n.groupId);
    const activeLines = lines.filter((l) => l.status !== 'offline');
    const problemNodes = members.filter((n) => n.isolated || n.health === 'fault' || n.fault || !leaseInfo(state, n).covering);
    const failedSteps = (c.initSteps || []).some((s) => s.status === 'failed') || clusterTasks.some((t) => t.status === 'failed');
    const hasFailure = c.status === 'failed' || failedSteps || problemNodes.length > 0;
    const failedNodeList = problemNodes.length ? problemNodes : (hasFailure ? members : []);

    const tabs = [
      { key: 'members', label: '成员节点', count: members.length },
      { key: 'groups', label: '资源组', count: groups.length },
      { key: 'lines', label: '关联产线', count: lines.length },
      { key: 'tasks', label: '运维任务', count: clusterTasks.length },
    ];

    return (
      <>
        <PageHeader
          back={{ label: '计算集群', onClick: closeDetail }}
          title={(
            <span className="v3-flex v3-wrap">
              {c.name}
              <Tag tone={clusterStatusTone(c.status)}>{labelStatus(c.status)}</Tag>
              <span className="v3-code">{c.id}</span>
            </span>
          )}
          subtitle={<span>{c.chipLabel}（{c.vendor} {c.model}） · 工厂 {c.factoryId} · 环境模板：{c.envTemplate}</span>}
          actions={(
            <>
              <button className="v3-btn primary" data-testid="btn-add-member" onClick={openAddMember}>
                <Icon name="plus" size={15} />添加节点
              </button>
              <button className="v3-btn ghost" data-testid="btn-retry-cluster" onClick={retryInit} disabled={locked}>
                <Icon name="refresh" size={15} />{locked ? '提交中…' : '重试初始化'}
              </button>
              <button className="v3-btn danger" data-testid="btn-destroy-cluster" onClick={openDestroy}>
                <Icon name="trash" size={15} />销毁集群
              </button>
            </>
          )}
        />

        <div className="v3-grid-4 v3-mb-16">
          <div className="v3c-metric-card">
            <div className="v3-metric-label">节点数</div>
            <div className="v3-metric-value">{members.length} <small>台</small></div>
            <div className="v3-metric-sub">未分组 {ungrouped.length} 台</div>
          </div>
          <div className="v3c-metric-card">
            <div className="v3-metric-label">加速卡数</div>
            <div className="v3-metric-value">{cards} <small>张</small></div>
            <div className="v3-metric-sub">同厂同型号整机</div>
          </div>
          <div className="v3c-metric-card">
            <div className="v3-metric-label">资源组数</div>
            <div className="v3-metric-value">{groups.length} <small>个</small></div>
            <div className="v3-metric-sub">{groups.map((g) => g.id).join('、') || '尚未创建'}</div>
          </div>
          <div className="v3c-metric-card">
            <div className="v3-metric-label">关联产线数</div>
            <div className="v3-metric-value">{activeLines.length} <small>条</small></div>
            <div className="v3-metric-sub">{activeLines.map((l) => l.id).join('、') || '尚未关联'}</div>
          </div>
        </div>

        {hasFailure && (
          <AlertBar tone="err" icon="alert-triangle">
            <div className="v3-flex-between">
              <div>
                <strong>{c.status === 'failed' || failedSteps ? '集群初始化/健康检查失败' : '健康检查发现异常节点'}</strong>
                ：{failedNodeList.length ? failedNodeList.map((n) => `${n.name}（${n.isolated ? '已隔离' : n.fault || n.health === 'fault' ? '故障' : '租期不覆盖'}）`).join('、') : '未列出具体节点'}
                {c.initError ? ` · ${c.initError}` : ''}
              </div>
              <button className="v3-btn sm" onClick={retryInit} disabled={locked} data-testid="btn-retry-inline">
                <Icon name="refresh" size={14} />重试初始化
              </button>
            </div>
          </AlertBar>
        )}

        <div className="v3-card">
          <div className="v3-card-h">
            <div className="v3-card-title">资源组拓扑</div>
            <div className="v3-card-desc">整机入组；同一资源组内可由不同产线各占不同节点</div>
            <div className="v3-card-actions">
              <button className="v3-btn ghost sm" onClick={() => navigate('/compute/groups')}>资源组管理 P05</button>
            </div>
          </div>
          <div className="v3-card-b">
            {groups.length === 0 ? (
              <div className="v3c-mini-empty">
                集群 {c.id} 尚无资源组。{c.status === 'ready' ? '可在 P05 基于本集群创建资源组（整机入组）。' : '集群就绪后才可创建资源组。'}
                <div className="v3-mt-8">
                  <button className="v3-btn sm" onClick={() => navigate('/compute/groups')}>前往 P05 新建资源组</button>
                </div>
              </div>
            ) : (
              <div className="v3c-group-cards">
                {groups.map((g) => {
                  const stats = groupStats(state, g);
                  return (
                    <button
                      key={g.id}
                      type="button"
                      className="v3c-group-card"
                      onClick={() => navigate(`/compute/groups?id=${g.id}`)}
                    >
                      <div className="v3-flex-between">
                        <div className="v3-flex">
                          <span className="v3c-group-card-ic"><Icon name="layers" size={18} /></span>
                          <strong>{g.id}</strong>
                          <Tag tone={stats.statusTone}>{stats.statusLabel}</Tag>
                        </div>
                        <span className="v3-help">{stats.memberCount} 台 / {stats.cards} 卡</span>
                      </div>
                      <div className="v3c-group-card-nodes">
                        {stats.members.length === 0 && <div className="v3-help">暂无成员节点（空组）</div>}
                        {stats.members.map((m) => (
                          <div key={m.node.id} className="v3c-group-node-chip">
                            <span className="v3-mono">{m.node.id}</span>
                            {m.occupied && m.lineId ? (
                              <>
                                <Tag tone="info">{m.lineId}</Tag>
                                <span className="v3-small">{roleLabel(m.role)}</span>
                              </>
                            ) : (
                              <Tag tone="ghost">空闲</Tag>
                            )}
                          </div>
                        ))}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="v3-card">
          <div className="v3c-tabs-wrap">
            <Tabs tabs={tabs} value={tab} onChange={(k) => { setTab(k); setRemoveError(''); }} testIdPrefix="cluster-tab" />
          </div>
          <div className="v3-card-b">
            {tab === 'members' && (
              <>
                <div className="v3-flex-between v3-mb-12">
                  <div className="v3-help">
                    勾选成员节点后移出集群；同厂同型号约束在添加时校验；已入资源组或被产线占用的节点不可移除并给出关联原因。
                  </div>
                  <div className="v3-btn-row">
                    {memberSelected.length > 0 && (
                      <button className="v3-btn ghost sm" onClick={() => setMemberSelected([])}>取消选择</button>
                    )}
                    <button
                      className="v3-btn ghost"
                      data-testid="btn-remove-member"
                      disabled={locked}
                      onClick={removeSelectedMembers}
                    >
                      移除所选成员{memberSelected.length ? `（${memberSelected.length}）` : ''}
                    </button>
                  </div>
                </div>
                {removeError && (
                  <div className="v3-alert err" data-testid="cluster-remove-error">
                    <Icon name="alert-triangle" size={16} />
                    <div>
                      <ErrorLines message={removeError} />
                      <FooterLinkButtons state={state} message={removeError} navigate={navigate} />
                    </div>
                  </div>
                )}
                {members.length === 0 ? (
                  <EmptyState
                    icon="server"
                    title="集群暂无成员节点"
                    desc="点击右上角“添加节点”选择同厂同型号、未占用且未入群节点加入集群。"
                    action={<button className="v3-btn primary" onClick={openAddMember}>添加节点</button>}
                  />
                ) : (
                  <div className="v3-table-wrap">
                    <table className="v3-table">
                      <thead>
                        <tr>
                          <th style={{ width: 40 }}>选</th>
                          <th>节点名称</th>
                          <th>加速卡型号</th>
                          <th className="num">卡数</th>
                          <th>所属资源组</th>
                          <th>所属产线</th>
                          <th>健康状态</th>
                          <th>利用率（模拟）</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {members.map((n) => {
                          const own = nodeOwnership(state, n);
                          const util = simulatedUtilization(state, n);
                          const checked = memberSelected.includes(n.id);
                          const blockers: string[] = [];
                          if (n.groupId) blockers.push(`仍在资源组 ${n.groupId}`);
                          if (own.occ) blockers.push(`被产线 ${own.lineId} 占用`);
                          return (
                            <tr
                              key={n.id}
                              data-testid={`cluster-member-${n.id}`}
                              className={`v3c-click-row ${checked ? 'v3c-row-selected' : ''}`}
                              onClick={() => setMemberSelected((prev) => (prev.includes(n.id) ? prev.filter((x) => x !== n.id) : [...prev, n.id]))}
                            >
                              <td>
                                <input
                                  type="checkbox"
                                  aria-label={`选择成员 ${n.name}`}
                                  checked={checked}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={() => setMemberSelected((prev) => (prev.includes(n.id) ? prev.filter((x) => x !== n.id) : [...prev, n.id]))}
                                />
                              </td>
                              <td>
                                <strong>{n.name}</strong>
                                <div className="v3-help mono">{n.ip}</div>
                              </td>
                              <td>{n.chipLabel}</td>
                              <td className="num">{n.cards}</td>
                              <td>{n.groupId ? <Tag tone={n.groupId ? 'info' : 'ghost'}>{n.groupId}</Tag> : <span className="v3-muted">未分组</span>}</td>
                              <td>
                                {own.lineId ? (
                                  <button
                                    type="button"
                                    className="v3-link"
                                    onClick={(e) => { e.stopPropagation(); navigate(`/production-line/lines?id=${own.lineId}`); }}
                                  >
                                    {own.lineId} · {roleLabel(own.role)}
                                  </button>
                                ) : <span className="v3-muted">空闲</span>}
                              </td>
                              <td>
                                {n.isolated ? <Tag tone="err">已隔离</Tag>
                                  : n.fault || n.health === 'fault' ? <Tag tone="err">故障</Tag>
                                  : <Tag tone="ok">健康</Tag>}
                              </td>
                              <td>
                                <div className="v3c-util">
                                  <div className="v3-progress"><i style={{ width: `${util}%` }} /></div>
                                  <span className="v3-small v3-num">{util}%</span>
                                </div>
                              </td>
                              <td>
                                <div className="v3-row-actions">
                                  <button
                                    type="button"
                                    className="v3-link"
                                    onClick={(e) => { e.stopPropagation(); navigate(`/compute/pool?id=${n.id}`); }}
                                  >
                                    详情
                                  </button>
                                  <button
                                    type="button"
                                    className="v3-link v3-text-err"
                                    data-testid={`remove-member-${n.id}`}
                                    disabled={locked}
                                    onClick={(e) => { e.stopPropagation(); removeOne(n); }}
                                  >
                                    移出
                                  </button>
                                </div>
                                {blockers.length > 0 && (
                                  <div className="v3-help v3-text-warn" data-testid={`member-blocker-${n.id}`}>
                                    移除受阻：{blockers.join('；')}
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                <div className="v3-help v3-mt-8">
                  <Icon name="info" size={13} /> 移除成员仅解除节点与集群的归属，节点仍在工厂池“可用未入群”；若节点仍属于资源组或被产线占用，请先在 P05/P11 移出或释放。
                </div>
              </>
            )}

            {tab === 'groups' && (
              groups.length === 0 ? (
                <EmptyState
                  icon="layers"
                  title="该集群暂无资源组"
                  desc={c.status === 'ready' ? '集群已就绪，可前往 P05 新建资源组并选择未分组、未占用的同集群节点整机入组。' : '集群就绪后才能创建资源组，请先等待/重试初始化完成。'}
                  action={<button className="v3-btn primary" onClick={() => navigate('/compute/groups')}>前往资源组 P05</button>}
                />
              ) : (
                <div className="v3-table-wrap">
                  <table className="v3-table">
                    <thead>
                      <tr>
                        <th>资源组</th>
                        <th>状态</th>
                        <th className="num">成员数</th>
                        <th className="num">已占用</th>
                        <th className="num">空闲</th>
                        <th>关联产线</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {groups.map((g) => {
                        const stats = groupStats(state, g);
                        return (
                          <tr key={g.id}>
                            <td><strong>{g.id}</strong> <span className="v3-help">工厂 {c.factoryId}</span></td>
                            <td><Tag tone={stats.statusTone}>{stats.statusLabel}</Tag></td>
                            <td className="num">{stats.memberCount}</td>
                            <td className="num">{stats.occupiedCount}</td>
                            <td className="num">{stats.idleCount}</td>
                            <td>{stats.lines.length ? stats.lines.map((l) => `${l.lineId}（${l.nodes.map((x) => `${x.nodeId} ${roleLabel(x.role)}`).join('、')}）`).join('；') : '—'}</td>
                            <td>
                              <button type="button" className="v3-link" onClick={() => navigate(`/compute/groups?id=${g.id}`)}>查看资源组</button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {tab === 'lines' && (
              lines.length === 0 ? (
                <EmptyState
                  icon="route"
                  title="该集群暂无关联产线"
                  desc="在 P11 创建产线时选择该集群与对应资源组空闲节点，即可创建并占用整机。"
                  action={<button className="v3-btn primary" onClick={() => navigate(`/production-line/lines?create=1&cluster=${c.id}`)}>前往 P11 创建产线</button>}
                />
              ) : (
                <div className="v3-table-wrap">
                  <table className="v3-table">
                    <thead>
                      <tr>
                        <th>产线</th>
                        <th>模型版本</th>
                        <th>拓扑</th>
                        <th>状态</th>
                        <th>节点 / 角色</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lines.map((l) => (
                        <tr key={l.id}>
                          <td><strong>{l.name}</strong></td>
                          <td>{l.modelId} · {l.versionId}</td>
                          <td>{l.topology === 'pd' ? 'PD 分离' : '混合'}</td>
                          <td><Tag tone={l.status === 'running' ? 'ok' : l.status === 'failed' ? 'err' : 'ghost'}>{labelStatus(l.status)}</Tag></td>
                          <td>{l.assignments.map((a) => `${a.nodeId} ${roleLabel(a.role)}${a.groupId ? `（${a.groupId}）` : ''}`).join('、') || '—'}</td>
                          <td>
                            <button type="button" className="v3-link" onClick={() => navigate(`/production-line/lines?id=${l.id}`)}>查看产线 P11</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {tab === 'tasks' && (
              <>
                {taskError && (
                  <div className="v3-alert err" data-testid="cluster-task-error">
                    <Icon name="alert-triangle" size={16} /><div>{taskError}</div>
                  </div>
                )}
                {hasFailure && (
                  <AlertBar tone="err">
                    <div className="v3-flex-between">
                      <div>
                        失败节点：{failedNodeList.map((n) => n.name).join('、') || '—'}；可关闭故障/恢复节点后重试初始化。
                      </div>
                      <button className="v3-btn sm" onClick={retryInit} disabled={locked}>重试初始化</button>
                    </div>
                  </AlertBar>
                )}
                {clusterTasks.length === 0 && !(c.initSteps || []).length ? (
                  <EmptyState
                    icon="clipboard"
                    title="暂无集群任务"
                    desc="创建集群并模拟初始化后会生成运维任务，展示“环境准备 → 加入节点 → 健康检查”步骤与状态；失败时列出失败节点和重试入口。"
                    action={<button className="v3-btn primary" onClick={retryInit} disabled={locked}>执行初始化</button>}
                  />
                ) : (
                  <div className="v3-flex-col">
                    {clusterTasks.map((t) => (
                      <div key={t.id} className="v3c-task-card" data-testid={`cluster-task-${t.id}`}>
                        <div className="v3-flex-between">
                          <div className="v3-flex v3-wrap">
                            <strong>{t.title}</strong>
                            <Tag tone={t.status === 'success' ? 'ok' : t.status === 'failed' ? 'err' : 'warn'}>{labelStatus(t.status)}</Tag>
                            <span className="v3-code">{t.id}</span>
                          </div>
                          <span className="v3-help">开始 {fmtTime(t.startedAt)}{t.finishedAt ? ` · 结束 ${fmtTime(t.finishedAt)}` : ''}</span>
                        </div>
                        {t.error && <div className="v3-error-text v3-mt-4">失败原因：{t.error}</div>}
                        <div className="v3c-task-steps">
                          {(t.steps || []).map((s, i) => (
                            <div key={i} className={`v3c-task-step ${s.status}`}>
                              <span className="v3c-step-dot">
                                {s.status === 'success' ? <Icon name="check" size={12} /> : s.status === 'failed' ? <Icon name="x" size={12} /> : i + 1}
                              </span>
                              <div>
                                <div className="v3-small v3-strong">{s.name}</div>
                                <div className="v3-help">{s.status === 'success' ? '完成' : s.status === 'failed' ? '失败' : s.status === 'running' ? '进行中' : '待处理'}{s.note ? ` · ${s.note}` : ''}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                        {t.status === 'failed' && (
                          <div className="v3-flex-between v3-mt-8">
                            <div className="v3-small v3-text-err">
                              失败节点：{failedNodeList.length ? failedNodeList.map((n) => n.name).join('、') : '未记录节点'}（请检查节点隔离/故障后重试）
                            </div>
                            <button className="v3-btn sm" onClick={retryInit} disabled={locked}>重试初始化</button>
                          </div>
                        )}
                      </div>
                    ))}
                    {clusterTasks.length === 0 && (c.initSteps || []).length > 0 && (
                      <div className="v3c-task-card">
                        <div className="v3-flex-between">
                          <div className="v3-flex">
                            <strong>集群初始化步骤</strong>
                            <Tag tone={clusterStatusTone(c.status)}>{labelStatus(c.status)}</Tag>
                            <span className="v3-code">{c.id}</span>
                          </div>
                          <span className="v3-help">初始化时间 {fmtTime(c.initializedAt || c.createdAt)}</span>
                        </div>
                        <div className="v3c-task-steps">
                          {(c.initSteps || []).map((s, i) => (
                            <div key={i} className={`v3c-task-step ${s.status}`}>
                              <span className="v3c-step-dot">
                                {s.status === 'success' ? <Icon name="check" size={12} /> : s.status === 'failed' ? <Icon name="x" size={12} /> : i + 1}
                              </span>
                              <div>
                                <div className="v3-small v3-strong">{s.name}</div>
                                <div className="v3-help">{s.status === 'success' ? '完成' : s.status === 'failed' ? '失败' : '待处理'}{s.note ? ` · ${s.note}` : ''}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </>
    );
  };

  return (
    <div className="v3-page" data-testid="page-P04">
      {cluster ? renderDetail(cluster) : renderList()}

      <CreateClusterModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        state={state}
        seedNodeIds={[]}
        notify={notify}
        navigate={navigate}
        actions={actions}
        onCreated={(id) => {
          setCreateOpen(false);
          openCluster(id);
        }}
      />

      {/* 添加集群成员 */}
      <Modal
        open={addMemberOpen && !!cluster}
        onClose={() => { setAddMemberOpen(false); setAddError(''); }}
        title={`添加成员到集群 ${cluster?.id || ''}`}
        width={720}
        testId="modal-add-cluster-member"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => { setAddMemberOpen(false); setAddError(''); }} disabled={locked}>取消</button>
            <button className="v3-btn primary" data-testid="btn-confirm-add-member" onClick={() => run(submitAddMember)} disabled={locked}>
              {locked ? '提交中…' : `加入集群（${addSelected.length} 台）`}
            </button>
          </>
        )}
      >
        {cluster && (
          <>
            <div className="v3-alert info">
              <Icon name="info" size={16} />
              <div>
                集群 {cluster.id} 为 {cluster.chipLabel}（{cluster.vendor} {cluster.model}）。仅同厂同型号、未占用且未入群节点可加入；异构、已占用、已在集群的节点置灰并显示原因。
              </div>
            </div>
            <ClusterNodePicker
              state={state}
              anchor={clusterAnchor(cluster)}
              mode="join"
              targetClusterId={cluster.id}
              selected={addSelected}
              onToggle={(nodeId, checked) => {
                setAddError('');
                setAddSelected((prev) => (checked ? (prev.includes(nodeId) ? prev : [...prev, nodeId]) : prev.filter((x) => x !== nodeId)));
              }}
            />
            {addSelected.length > 0 && (
              <div className="v3-help v3-mt-8">
                已选 {addSelected.length} 台 / {addSelected.reduce((a, id) => a + (state.nodes.find((n) => n.id === id)?.cards || 0), 0)} 卡；提交后节点归属集群 {cluster.id}，状态变为“入群未分组”。
              </div>
            )}
            {addError && (
              <div className="v3-alert err" data-testid="add-member-error">
                <Icon name="alert-triangle" size={16} />
                <div><ErrorLines message={addError} /></div>
              </div>
            )}
          </>
        )}
      </Modal>

      {/* 销毁确认 */}
      <ConfirmDialog
        open={destroyOpen && !!cluster}
        title={`确认销毁集群 ${cluster?.id || ''}`}
        confirmLabel="确认销毁"
        confirmTestId="confirm-destroy-cluster"
        testId="dialog-destroy-cluster"
        tone="danger"
        busy={locked}
        onCancel={() => { if (!locked) { setDestroyOpen(false); setDestroyError(''); } }}
        onConfirm={doDestroy}
        impact={(
          <div>
            <div>销毁后集群标记为“已注销”，不可再初始化或创建资源组。</div>
            <div>校验：仍存在成员节点 {members.length} 台、资源组 {groups.length} 个、未下线产线 {lines.filter((l) => l.status !== 'offline').length} 条时将拒绝销毁并说明关联对象。</div>
          </div>
        )}
      >
        {cluster && (
          <>
            <div className="v3c-confirm-summary">
              <div><span className="v3-muted">集群</span> <strong>{cluster.id} · {cluster.name}</strong></div>
              <div><span className="v3-muted">当前成员</span> <strong>{members.length} 台 / {members.reduce((a, n) => a + n.cards, 0)} 卡</strong></div>
              <div><span className="v3-muted">资源组</span> <strong>{groups.length} 个 {groups.length ? `（${groups.map((g) => g.id).join('、')}）` : ''}</strong></div>
              <div><span className="v3-muted">关联产线</span> <strong>{lines.length ? lines.map((l) => `${l.id}（${labelStatus(l.status)}）`).join('、') : '无'}</strong></div>
            </div>
            {members.length > 0 && (
              <div className="v3-alert warn v3-mt-12">
                <Icon name="alert-triangle" size={16} />
                <div>当前仍有成员节点，销毁将被拒绝：需先移除成员（若仍属于资源组或被产线占用，还需先移出资源组/释放产线）。</div>
              </div>
            )}
            {destroyError && (
              <div className="v3-alert err v3-mt-12" data-testid="destroy-cluster-error">
                <Icon name="alert-triangle" size={16} />
                <div><ErrorLines message={destroyError} /></div>
              </div>
            )}
          </>
        )}
      </ConfirmDialog>
    </div>
  );
}