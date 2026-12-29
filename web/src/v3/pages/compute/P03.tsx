import React, { useMemo, useState } from 'react';
import type { PageProps } from '../../contract';
import { useV3Store, nodePoolInfo, type NodeRecord, type V3State } from '../../mock';
import { Icon } from '../../components/Icon';
import {
  AlertBar, Drawer, EmptyState, FilterBar, KeyValue, PageHeader, Tag,
} from '../../shell/ui';
import { fmtRmb, fmtRmbInt } from '../../format';
import { canViewCost } from '../../permissions';
import {
  CreateClusterModal, ModelPreviewPanel, categoryTone, fmtTime, leaseInfo, nodeOwnership, nodeVramSpec,
  reclaimBlockers, roleLabel, shortDate, simulatedUtilization, simulatedVramUsedGb, useActionLock,
} from './shared';

function poolCategoryTag(state: V3State, node: NodeRecord) {
  const info = nodePoolInfo(state, node);
  return <Tag tone={categoryTone(info.category)}>{info.label}</Tag>;
}

export default function P03Page({ navigate, notify, query }: PageProps) {
  const { state, selectors, identity, actions } = useV3Store();
  const showCost = canViewCost(identity);

  const factoryId = state.factory?.id || '';
  const poolNodes = useMemo(
    () => state.nodes.filter((n) => !!factoryId && n.factoryId === factoryId),
    [state.nodes, factoryId],
  );

  const [modelFilter, setModelFilter] = useState('all');
  const [clusterFilter, setClusterFilter] = useState('all');
  const [healthFilter, setHealthFilter] = useState('all');
  const [leaseFilter, setLeaseFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [clusterModalOpen, setClusterModalOpen] = useState(false);
  const [detailNodeId, setDetailNodeId] = useState<string>(query.get('id') || '');
  const [drawerError, setDrawerError] = useState('');
  const { locked, run } = useActionLock();

  // query id 同步（存在才打开，否则列表）
  React.useEffect(() => {
    const qid = query.get('id');
    if (qid) {
      if (state.nodes.some((n) => n.id === qid)) setDetailNodeId(qid);
      else setDetailNodeId('');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.toString()]);

  React.useEffect(() => {
    setSelectedIds((prev) => prev.filter((id) => poolNodes.some((n) => n.id === id)));
  }, [poolNodes]);

  const models = useMemo(() => [...new Set(poolNodes.map((n) => n.model))], [poolNodes]);
  const clusters = useMemo(() => state.clusters.filter((c) => c.status !== 'destroyed'), [state.clusters]);

  const filteredNodes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return poolNodes.filter((n) => {
      if (q && !n.name.toLowerCase().includes(q) && !n.ip.toLowerCase().includes(q)) return false;
      if (modelFilter !== 'all' && n.model !== modelFilter) return false;
      if (clusterFilter === 'none' && n.clusterId) return false;
      if (clusterFilter === 'ungrouped' && (!n.clusterId || n.groupId)) return false;
      if (clusterFilter !== 'all' && clusterFilter !== 'none' && clusterFilter !== 'ungrouped' && n.clusterId !== clusterFilter) return false;
      const info = nodePoolInfo(state, n);
      if (healthFilter === 'healthy' && !info.tags.healthy) return false;
      if (healthFilter === 'fault' && !info.tags.fault && !info.tags.isolated) return false;
      if (healthFilter === 'isolated' && !info.tags.isolated) return false;
      if (healthFilter === 'lease_expired' && !info.tags.leaseExpired) return false;
      const lease = leaseInfo(state, n);
      if (leaseFilter === 'covering' && !lease.covering) return false;
      if (leaseFilter === 'near' && !lease.near) return false;
      if (leaseFilter === 'expired' && !lease.expired) return false;
      return true;
    });
  }, [poolNodes, search, modelFilter, clusterFilter, healthFilter, leaseFilter, state]);

  const snapshot = useMemo(() => selectors.computeOverview(state, 'today').snapshot, [state, selectors]);

  const counts = useMemo(() => {
    const byCat: Record<string, { nodes: number; cards: number }> = {
      occupied: { nodes: 0, cards: 0 },
      unschedulable: { nodes: 0, cards: 0 },
      available: { nodes: 0, cards: 0 },
      in_cluster_ungrouped: { nodes: 0, cards: 0 },
      idle_in_group: { nodes: 0, cards: 0 },
    };
    for (const n of poolNodes) {
      const info = nodePoolInfo(state, n);
      const cur = byCat[info.category] || { nodes: 0, cards: 0 };
      cur.nodes += 1;
      cur.cards += n.cards;
      byCat[info.category] = cur;
    }
    return byCat;
  }, [poolNodes, state]);

  const selectedNodes = useMemo(() => poolNodes.filter((n) => selectedIds.includes(n.id)), [poolNodes, selectedIds]);
  const selectedCards = selectedNodes.reduce((a, n) => a + n.cards, 0);

  const detailNode = detailNodeId ? state.nodes.find((n) => n.id === detailNodeId) || null : null;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAllFiltered = () => {
    const ids = filteredNodes.map((n) => n.id);
    const all = ids.length > 0 && ids.every((id) => selectedIds.includes(id));
    if (all) setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
    else setSelectedIds((prev) => [...new Set([...prev, ...ids])]);
  };

  const openCreateCluster = () => {
    setClusterModalOpen(true);
  };

  const doIsolate = (node: NodeRecord) => {
    run(() => {
      setDrawerError('');
      const res = actions.isolateNode({ nodeId: node.id, isolated: true, note: '人工隔离（运维处理）' });
      if (!res.ok) {
        const msg = res.error || '隔离失败';
        setDrawerError(msg);
        notify(msg, 'err');
        return;
      }
      notify(`已隔离节点 ${node.name}，状态转为“未占用且不可调度”`, 'ok');
    });
  };

  const doRecheck = (node: NodeRecord) => {
    run(() => {
      setDrawerError('');
      const res = actions.isolateNode({ nodeId: node.id, isolated: false });
      if (!res.ok) {
        const msg = res.error || '复检失败';
        setDrawerError(msg);
        notify(msg, 'err');
        return;
      }
      notify(`节点 ${node.name} 复检通过，恢复可调度`, 'ok');
    });
  };

  const renderDrawer = () => {
    if (!detailNode) return null;
    const n = detailNode;
    const info = nodePoolInfo(state, n);
    const lease = leaseInfo(state, n);
    const own = nodeOwnership(state, n);
    const util = simulatedUtilization(state, n);
    const vram = nodeVramSpec(n);
    const vramUsed = simulatedVramUsedGb(state, n);
    const history = [...n.history].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const blockers = reclaimBlockers(state, n);
    const canRecheck = !!n.isolated || n.health === 'fault' || !!n.fault;

    return (
      <Drawer
        open={!!detailNode}
        title={<span>节点详情 · {n.name}</span>}
        subtitle={`${n.chipLabel} · ${n.cards} 卡 · 管理 IP ${n.ip}`}
        onClose={() => { setDetailNodeId(''); setDrawerError(''); }}
        width={620}
        testId="pool-node-detail"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => { setDetailNodeId(''); setDrawerError(''); }}>关闭</button>
            {canRecheck ? (
              <button
                className="v3-btn primary"
                data-testid="btn-recheck-node"
                disabled={locked}
                onClick={() => doRecheck(n)}
              >
                <Icon name="refresh" size={15} />{locked ? '提交中…' : '复检恢复'}
              </button>
            ) : (
              <button
                className="v3-btn danger"
                data-testid="btn-isolate-node"
                disabled={locked}
                onClick={() => doIsolate(n)}
              >
                <Icon name="lock" size={15} />{locked ? '提交中…' : '隔离节点'}
              </button>
            )}
          </>
        )}
      >
        {drawerError && (
          <div className="v3-alert err" data-testid="pool-drawer-error">
            <Icon name="alert-triangle" size={16} />
            <div>{drawerError}</div>
          </div>
        )}
        <div className="v3-grid-4 v3-mb-12">
          <div className="v3c-metric-card">
            <div className="v3-metric-label">池状态</div>
            <div className="v3-mt-4">{poolCategoryTag(state, n)}</div>
            <div className="v3-metric-sub">{info.activeLineId ? `占用产线 ${info.activeLineId}` : '无活动占用'}</div>
          </div>
          <div className="v3c-metric-card">
            <div className="v3-metric-label">卡数</div>
            <div className="v3-metric-value">{n.cards} <small>卡</small></div>
            <div className="v3-metric-sub">{n.vendor} {n.model}</div>
          </div>
          <div className="v3c-metric-card">
            <div className="v3-metric-label">整机小时租金</div>
            <div className="v3-metric-value">{fmtRmbInt(n.hourlyRate)}</div>
            <div className="v3-metric-sub">{fmtRmb(n.hourlyRate / n.cards)} / 卡·小时（模拟）</div>
          </div>
          <div className="v3c-metric-card">
            <div className="v3-metric-label">租期剩余</div>
            <div className="v3-metric-value">{lease.covering ? `${lease.daysLeft} 天` : '不覆盖'}</div>
            <div className="v3-metric-sub">{shortDate(n.leaseStart)} ~ {shortDate(n.leaseEnd)}</div>
          </div>
        </div>

        <div className="v3-flex v3-wrap v3-mb-12">
          {info.tags.isolated && <Tag tone="err">已隔离</Tag>}
          {!info.tags.isolated && info.tags.fault && <Tag tone="err">故障</Tag>}
          {info.tags.healthy && <Tag tone="ok">健康</Tag>}
          {info.tags.leaseExpired && <Tag tone="err">租期不覆盖当前模拟时间</Tag>}
          {info.tags.leaseNearExpiry && <Tag tone="warn">租期 ≤ 7 天</Tag>}
          {own.occ && <Tag tone="info">占用中 · {own.lineId}（{roleLabel(own.role)}）</Tag>}
        </div>

        {own.occ && (
          <AlertBar tone="warn">
            <div className="v3-flex-between">
              <span>节点当前被产线 {own.lineId}（{roleLabel(own.role)}）占用，占用中拒绝隔离；如需隔离请先到生产线停止并下线释放。</span>
              <button className="v3-btn sm" onClick={() => navigate(`/production-line/lines?id=${own.lineId}`)}>查看占用 P11</button>
            </div>
          </AlertBar>
        )}
        {!own.occ && blockers.length > 0 && (
          <AlertBar tone="info">
            <div>节点当前空闲，但仍在 {blockers.join('；')}；回收前需先退出集群 / 移出资源组。</div>
          </AlertBar>
        )}

        <KeyValue
          cols={2}
          items={[
            { label: '所属工厂', value: state.factory ? `${state.factory.code} ${state.factory.name}` : '—' },
            { label: '归属中心', value: n.centerId },
            { label: '节点状态（五类池）', value: info.label },
            { label: '健康 / 故障标签', value: info.tags.isolated ? '已隔离（不可调度）' : info.tags.fault ? '故障' : '健康' },
            {
              label: '所属集群',
              value: n.clusterId ? (
                <button className="v3-link" onClick={() => navigate(`/compute/clusters?id=${n.clusterId}`)}>
                  {n.clusterId} · 查看集群 P04 <Icon name="arrow-right" size={13} />
                </button>
              ) : '未入群',
            },
            {
              label: '所属资源组',
              value: n.groupId ? (
                <button className="v3-link" onClick={() => navigate(`/compute/groups?id=${n.groupId}`)}>
                  {n.groupId} · 查看资源组 P05 <Icon name="arrow-right" size={13} />
                </button>
              ) : '未分组',
            },
            {
              label: '所属产线',
              value: own.lineId ? (
                <button className="v3-link" onClick={() => navigate(`/production-line/lines?id=${own.lineId}`)}>
                  {own.lineId}{own.role ? ` · ${roleLabel(own.role)}` : ''} · 查看产线 P11 <Icon name="arrow-right" size={13} />
                </button>
              ) : '空闲（未分配给产线）',
            },
            { label: '仿真利用率', value: `${util}%（模拟监控口径）` },
            { label: '显存', value: `${vramUsed} / ${vram.total} GB（${n.cards} × ${vram.perCard} GB，模拟）` },
            { label: '故障 / 隔离备注', value: n.faultNote || '—' },
          ]}
        />

        <div className="v3-section-title v3-mt-16">变更记录</div>
        {history.length === 0 ? (
          <div className="v3c-mini-empty">暂无变更记录</div>
        ) : (
          <div className="v3-table-wrap">
            <table className="v3-table" style={{ minWidth: 460 }}>
              <thead>
                <tr><th>时间</th><th>动作</th><th>说明</th><th>操作人</th></tr>
              </thead>
              <tbody>
                {history.map((h, i) => (
                  <tr key={`${h.at}-${i}`}>
                    <td className="v3-num">{fmtTime(h.at)}</td>
                    <td><Tag tone={h.action.includes('隔离') ? 'warn' : h.action.includes('复检') ? 'ok' : 'ghost'}>{h.action}</Tag></td>
                    <td>{h.detail}</td>
                    <td>{h.actor || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Drawer>
    );
  };

  /* ---------- 空态 ---------- */

  if (!state.factory) {
    return (
      <div className="v3-page" data-testid="page-P03">
        <PageHeader title="算力池" subtitle={<span>工厂已获节点 · 五类池状态与独立健康/故障/到期标签 · 模拟数据</span>} />
        <div className="v3-card">
          <div className="v3-card-b">
            <EmptyState
              icon="cpu"
              title="尚未建厂，算力池为空"
              desc={<span>请先到 P02 算力中心登记中心、新建工厂，登记节点后勾选“分配给工厂”，节点才会进入工厂池。</span>}
              action={<button className="v3-btn primary" onClick={() => navigate('/compute/centers')}>前往算力中心 P02</button>}
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="v3-page" data-testid="page-P03">
      <PageHeader
        title="算力池"
        subtitle={<span>{state.factory.code} {state.factory.name} · 工厂已获节点 · 池状态由归属/占用/健康/租期派生 · 利用率/显存为模拟监控口径</span>}
        actions={(
          <>
            <button className="v3-btn ghost" onClick={() => navigate('/compute/centers?tab=nodes')}>
              <Icon name="server" size={15} />去 P02 登记/分配
            </button>
            <button
              className="v3-btn primary"
              data-testid="btn-create-cluster-from-pool"
              onClick={openCreateCluster}
            >
              <Icon name="layers" size={15} />新建 / 加入集群
            </button>
          </>
        )}
      />

      <div className="v3-kpi-grid" data-testid="pool-kpis">
        <div className="v3-kpi">
          <div className="v3-kpi-label">工厂节点</div>
          <div className="v3-kpi-value">{snapshot.nodeCount} <small>台</small></div>
          <div className="v3-kpi-extra">共 {snapshot.cardCount} 卡 · {state.factory.id}</div>
        </div>
        <div className="v3-kpi">
          <div className="v3-kpi-label">已占用</div>
          <div className="v3-kpi-value">{counts.occupied.nodes} <small>台</small></div>
          <div className="v3-kpi-extra">已部署 {snapshot.deployedCards} 卡</div>
        </div>
        <div className="v3-kpi">
          <div className="v3-kpi-label">可用未入群</div>
          <div className="v3-kpi-value">{counts.available.nodes} <small>台</small></div>
          <div className="v3-kpi-extra">{counts.available.cards} 卡可建集群</div>
        </div>
        <div className="v3-kpi">
          <div className="v3-kpi-label">入群未分组</div>
          <div className="v3-kpi-value">{counts.in_cluster_ungrouped.nodes} <small>台</small></div>
          <div className="v3-kpi-extra">{counts.in_cluster_ungrouped.cards} 卡待入组</div>
        </div>
        <div className="v3-kpi">
          <div className="v3-kpi-label">组内空闲</div>
          <div className="v3-kpi-value">{counts.idle_in_group.nodes} <small>台</small></div>
          <div className="v3-kpi-extra">{snapshot.groupedIdleCards} 卡可用于建线/扩产</div>
        </div>
        <div className="v3-kpi">
          <div className="v3-kpi-label">不可调度</div>
          <div className="v3-kpi-value">{counts.unschedulable.nodes} <small>台</small></div>
          <div className="v3-kpi-extra">故障 / 隔离 / 租期不覆盖</div>
        </div>
      </div>

      <div className="v3c-summary-strip" data-testid="pool-summary">
        <span><strong>分配与闲置（当前快照）：</strong></span>
        <span>已部署 <strong>{snapshot.deployedCards}</strong> 卡</span>
        <span>闲置 <strong>{snapshot.idleCards}</strong> 卡</span>
        <span>其中组内空闲 <strong>{snapshot.groupedIdleCards}</strong> 卡</span>
        <span>未分组/未入群 <strong>{snapshot.ungroupedCards}</strong> 卡</span>
        <span className="v3-muted">五类池：已占用 / 可用未入群 / 入群未分组 / 组内空闲 / 不可调度</span>
      </div>

      {poolNodes.length === 0 ? (
        <div className="v3-card">
          <div className="v3-card-b">
            <EmptyState
              icon="cpu"
              title="工厂算力池为空（节点数 0）"
              desc={<span>工厂 {state.factory.code} 已建但尚无节点。前往 P02“登记节点”后勾选并分配给工厂；分配后节点进入“可用未入群”，中心已分配数与工厂池数按节点 ID 对账。</span>}
              action={<button className="v3-btn primary" onClick={() => navigate('/compute/centers?tab=nodes')}>前往 P02 登记/分配节点</button>}
            />
          </div>
        </div>
      ) : (
        <>
          <FilterBar
            actions={(
              <button
                className="v3-btn ghost sm"
                onClick={() => { setSearch(''); setModelFilter('all'); setClusterFilter('all'); setHealthFilter('all'); setLeaseFilter('all'); }}
                disabled={!search && modelFilter === 'all' && clusterFilter === 'all' && healthFilter === 'all' && leaseFilter === 'all'}
              >清除筛选</button>
            )}
          >
            <input
              className="v3-input"
              style={{ minWidth: 180 }}
              placeholder="搜索节点名称 / IP"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="搜索节点"
            />
            <select className="v3-select" value={modelFilter} onChange={(e) => setModelFilter(e.target.value)} aria-label="机型筛选">
              <option value="all">机型：全部</option>
              {models.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
            <select className="v3-select" value={clusterFilter} onChange={(e) => setClusterFilter(e.target.value)} aria-label="集群筛选">
              <option value="all">集群：全部</option>
              <option value="none">未入群</option>
              <option value="ungrouped">入群未分组</option>
              {clusters.map((c) => <option key={c.id} value={c.id}>集群 {c.id}</option>)}
            </select>
            <select className="v3-select" value={healthFilter} onChange={(e) => setHealthFilter(e.target.value)} aria-label="健康筛选">
              <option value="all">健康：全部</option>
              <option value="healthy">健康</option>
              <option value="fault">故障 / 隔离</option>
              <option value="isolated">已隔离</option>
              <option value="lease_expired">租期不覆盖</option>
            </select>
            <select className="v3-select" value={leaseFilter} onChange={(e) => setLeaseFilter(e.target.value)} aria-label="租期筛选">
              <option value="all">租期：全部</option>
              <option value="covering">覆盖当前时间</option>
              <option value="near">剩余 ≤ 7 天</option>
              <option value="expired">已到期 / 未生效</option>
            </select>
          </FilterBar>

          {selectedNodes.length > 0 && (
            <div className="v3c-select-bar v3-mb-12">
              <div>
                <strong>已选 {selectedNodes.length} 台 / {selectedCards} 卡</strong>
                <div className="v3-help">可加入已有集群或新建集群（同厂同型号）；不同型号将置灰并说明原因。</div>
              </div>
              <div className="v3-btn-row">
                <button className="v3-btn ghost sm" onClick={() => setSelectedIds([])}>取消选择</button>
                <button className="v3-btn primary" onClick={openCreateCluster}>
                  <Icon name="layers" size={15} />用所选节点创建集群
                </button>
              </div>
              <ModelPreviewPanel nodes={selectedNodes} factoryName="加入计算集群 / 新建集群" />
            </div>
          )}

          <div className="v3-table-wrap">
            <table className="v3-table">
              <thead>
                <tr>
                  <th style={{ width: 40 }}>
                    <input
                      type="checkbox"
                      aria-label="全选筛选结果"
                      checked={filteredNodes.length > 0 && filteredNodes.every((n) => selectedIds.includes(n.id))}
                      onChange={toggleAllFiltered}
                    />
                  </th>
                  <th>节点名称</th>
                  <th className="num">卡数</th>
                  <th>池状态 / 标签</th>
                  <th>归属（集群 / 资源组 / 产线）</th>
                  <th>租期</th>
                  <th>利用率（模拟）</th>
                  <th>显存（模拟）</th>
                  {showCost && <th className="num">成本 / 租金</th>}
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredNodes.map((n) => {
                  const info = nodePoolInfo(state, n);
                  const own = nodeOwnership(state, n);
                  const util = simulatedUtilization(state, n);
                  const vram = nodeVramSpec(n);
                  const vramUsed = simulatedVramUsedGb(state, n);
                  const lease = leaseInfo(state, n);
                  return (
                    <tr key={n.id} data-testid={`pool-row-${n.id}`}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`选择节点 ${n.name}`}
                          data-testid={`pool-check-${n.id}`}
                          checked={selectedIds.includes(n.id)}
                          onChange={() => toggleSelect(n.id)}
                        />
                      </td>
                      <td>
                        <button
                          type="button"
                          className="v3-link v3c-node-link"
                          data-testid={`pool-node-${n.id}`}
                          onClick={() => { setDrawerError(''); setDetailNodeId(n.id); }}
                        >
                          <strong>{n.name}</strong>
                        </button>
                        <div className="v3-help mono">{n.ip} · {n.chipLabel}</div>
                      </td>
                      <td className="num">{n.cards}</td>
                      <td>
                        <div className="v3-flex v3-wrap">
                          {poolCategoryTag(state, n)}
                          {info.tags.isolated ? <Tag tone="err">已隔离</Tag>
                            : info.tags.fault ? <Tag tone="err">故障</Tag>
                            : <Tag tone="ok">健康</Tag>}
                          {info.tags.leaseExpired ? <Tag tone="err">租期不覆盖</Tag>
                            : info.tags.leaseNearExpiry ? <Tag tone="warn">租期≤7天</Tag> : null}
                        </div>
                        {info.activeLineId && <div className="v3-help v3-mt-4">占用：{info.activeLineId}（{roleLabel(info.activeRole)}）</div>}
                      </td>
                      <td>
                        <div className="v3-small">
                          {n.clusterId ? <span>集群 <strong>{n.clusterId}</strong></span> : <span className="v3-muted">未入群</span>}
                          {n.groupId ? <span> · 资源组 <strong>{n.groupId}</strong></span> : <span className="v3-muted"> · 未分组</span>}
                        </div>
                        <div className="v3-small">
                          {own.lineId ? <span>产线 <strong>{own.lineId}</strong>（{roleLabel(own.role)}）</span> : <span className="v3-muted">空闲 · 未分配产线</span>}
                        </div>
                      </td>
                      <td>
                        <div className="v3-small">{shortDate(n.leaseStart)} ~ {shortDate(n.leaseEnd)}</div>
                        <div className="v3-help">{lease.covering ? `剩余 ${lease.daysLeft} 天` : '不覆盖当前模拟时间'}</div>
                      </td>
                      <td>
                        <div className="v3c-util">
                          <div className="v3-progress"><i style={{ width: `${util}%` }} /></div>
                          <span className="v3-small v3-num">{util}%</span>
                        </div>
                      </td>
                      <td>
                        <div className="v3-small">{vramUsed} / {vram.total} GB</div>
                        <div className="v3-help">{n.cards} × {vram.perCard} GB</div>
                      </td>
                      {showCost && (
                        <td className="num v3c-cost-cell">
                          <div>{fmtRmbInt(n.hourlyRate)}/小时</div>
                          <div className="v3-help">{fmtRmb(n.hourlyRate / n.cards)}/卡·小时</div>
                        </td>
                      )}
                      <td>
                        <button
                          type="button"
                          className="v3-btn ghost sm"
                          onClick={() => { setDrawerError(''); setDetailNodeId(n.id); }}
                        >
                          详情
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {filteredNodes.length === 0 && (
                  <tr>
                    <td colSpan={showCost ? 10 : 9}>
                      <EmptyState
                        icon="search"
                        title="没有符合筛选条件的节点"
                        desc="调整机型、集群、健康或租期筛选，或清除条件查看工厂池全部节点。"
                        action={<button className="v3-btn sm" onClick={() => { setSearch(''); setModelFilter('all'); setClusterFilter('all'); setHealthFilter('all'); setLeaseFilter('all'); }}>清除条件</button>}
                      />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="v3-help v3-mt-8">
            <Icon name="info" size={13} /> 成本口径：仅整机租赁；单卡小时租金 = 整机小时租金 ÷ 卡数（人民币保留两位小数）；利用率与显存为模拟监控采样，不代表真实硬件。
          </div>
        </>
      )}

      {renderDrawer()}

      <CreateClusterModal
        open={clusterModalOpen}
        onClose={() => { setClusterModalOpen(false); }}
        state={state}
        seedNodeIds={selectedIds}
        allowJoin
        notify={notify}
        navigate={navigate}
        actions={actions}
        onCreated={() => setSelectedIds([])}
      />
    </div>
  );
}