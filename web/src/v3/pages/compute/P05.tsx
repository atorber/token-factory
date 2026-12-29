import React, { useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../../contract';
import {
  useV3Store, activeOccupancyForNode, type Cluster, type NodeRecord, type ResourceGroup,
} from '../../mock';
import { Icon } from '../../components/Icon';
import {
  AlertBar, ConfirmDialog, EmptyState, FilterBar, KeyValue, Modal, PageHeader, Tag,
} from '../../shell/ui';
import {
  ErrorLines, FooterLinkButtons, fmtTime, groupStats, nextGroupLetter, roleLabel,
  type GroupStats, useActionLock,
} from './shared';

interface GroupNodeEligibility {
  disabled: boolean;
  reason: string | null;
  warning: string | null;
}

export default function P05Page({ navigate, notify, query }: PageProps) {
  const { state, actions } = useV3Store();
  const groups = state.groups;
  const clusters = state.clusters;

  const [clusterFilter, setClusterFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');

  const [selectedGroupId, setSelectedGroupId] = useState<string>(() => {
    const qid = query.get('id');
    if (qid && groups.some((g) => g.id === qid)) return qid;
    return groups[0]?.id || '';
  });
  const [memberSelected, setMemberSelected] = useState<string[]>([]);
  const [removeError, setRemoveError] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [createClusterId, setCreateClusterId] = useState('');
  const [createName, setCreateName] = useState('');
  const [createSelected, setCreateSelected] = useState<string[]>([]);
  const [createError, setCreateError] = useState('');

  const [renameOpen, setRenameOpen] = useState(false);
  const [renameName, setRenameName] = useState('');
  const [renameError, setRenameError] = useState('');

  const [moveOpen, setMoveOpen] = useState(false);
  const [moveSelected, setMoveSelected] = useState<string[]>([]);
  const [moveError, setMoveError] = useState('');

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const { locked, run } = useActionLock();

  // 组列表实时统计
  const statsMap = useMemo(() => {
    const map = new Map<string, GroupStats>();
    for (const g of groups) map.set(g.id, groupStats(state, g));
    return map;
  }, [groups, state]);

  // query 同步
  useEffect(() => {
    const qid = query.get('id');
    if (qid && groups.some((g) => g.id === qid) && qid !== selectedGroupId) {
      setSelectedGroupId(qid);
      setMemberSelected([]);
      setRemoveError('');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query.toString()]);

  // 自动选中第一个组
  useEffect(() => {
    if (groups.length === 0) {
      if (selectedGroupId) setSelectedGroupId('');
      return;
    }
    if (!groups.some((g) => g.id === selectedGroupId)) {
      setSelectedGroupId(groups[0].id);
      setMemberSelected([]);
      setRemoveError('');
    }
  }, [groups, selectedGroupId]);

  const selectedGroup = groups.find((g) => g.id === selectedGroupId) || null;
  const selectedStats = selectedGroup ? statsMap.get(selectedGroup.id) || groupStats(state, selectedGroup) : null;

  useEffect(() => {
    setMemberSelected((prev) => prev.filter((id) => {
      const n = state.nodes.find((x) => x.id === id);
      return !!n && n.groupId === selectedGroupId;
    }));
  }, [state.nodes, selectedGroupId]);

  const readyClusters = useMemo(() => clusters.filter((c) => c.status === 'ready'), [clusters]);
  const clusterOptions = useMemo(() => [...new Set(groups.map((g) => g.clusterId))], [groups]);

  const filteredStats = useMemo(() => {
    const q = search.trim().toLowerCase();
    return groups
      .map((g) => statsMap.get(g.id)!)
      .filter((st) => {
        if (clusterFilter !== 'all' && st.group.clusterId !== clusterFilter) return false;
        if (statusFilter !== 'all' && st.statusKey !== statusFilter) return false;
        if (q) {
          const hay = `${st.group.id} ${st.group.name} ${st.group.clusterId}`.toLowerCase();
          const nodeNames = st.members.map((m) => m.node.name).join(' ').toLowerCase();
          if (!hay.includes(q) && !nodeNames.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => a.group.id.localeCompare(b.group.id));
  }, [groups, statsMap, clusterFilter, statusFilter, search]);

  const totals = useMemo(() => {
    let members = 0; let cards = 0; let occupied = 0; let idle = 0;
    for (const st of statsMap.values()) {
      members += st.memberCount; cards += st.cards; occupied += st.occupiedCount; idle += st.idleCount;
    }
    return { groups: groups.length, members, cards, occupied, idle };
  }, [groups.length, statsMap]);

  /* ---------- 新建资源组 ---------- */

  const openCreate = () => {
    const defaultCluster = clusters.find((c) => c.status === 'ready')?.id || clusters[0]?.id || '';
    setCreateClusterId(defaultCluster);
    setCreateName('');
    setCreateSelected([]);
    setCreateError('');
    setCreateOpen(true);
  };

  const createCluster = clusters.find((c) => c.id === createClusterId) || null;

  const createEligibility = (node: NodeRecord, cluster: Cluster | null): GroupNodeEligibility => {
    if (!cluster) return { disabled: true, reason: '请先选择集群', warning: null };
    if (node.clusterId !== cluster.id) return { disabled: true, reason: `属于集群 ${node.clusterId || '未入群'}，不能加入 ${cluster.id} 的资源组`, warning: null };
    if (node.groupId) return { disabled: true, reason: `已在资源组 ${node.groupId}，同一节点不能同时入两个组`, warning: null };
    const occ = activeOccupancyForNode(state, node.id);
    if (occ) return { disabled: true, reason: `已被产线 ${occ.lineId} 占用，不可入组`, warning: null };
    if (node.isolated || node.health === 'fault' || node.fault) return { disabled: true, reason: node.isolated ? '已隔离' : '健康异常（故障）', warning: null };
    if (cluster.status !== 'ready') return { disabled: true, reason: `集群 ${cluster.id} 未就绪，不能创建资源组`, warning: null };
    return { disabled: false, reason: null, warning: null };
  };

  const createCandidateNodes = useMemo(() => {
    if (!createCluster) return [];
    if (!state.factory) return [];
    return state.nodes.filter((n) => n.factoryId === state.factory?.id && n.clusterId === createCluster.id);
  }, [state.nodes, state.factory, createCluster]);

  const createSelectedNodes = state.nodes.filter((n) => createSelected.includes(n.id));
  const createSelectedCards = createSelectedNodes.reduce((a, n) => a + n.cards, 0);

  const toggleCreateNode = (node: NodeRecord, checked: boolean) => {
    setCreateError('');
    setCreateSelected((prev) => (checked ? (prev.includes(node.id) ? prev : [...prev, node.id]) : prev.filter((x) => x !== node.id)));
  };

  const submitCreate = () => {
    setCreateError('');
    if (!createCluster) { setCreateError('请选择所属集群'); return; }
    if (createCluster.status !== 'ready') {
      setCreateError(`集群 ${createCluster.id} 尚未就绪，无法创建资源组；请先在 P04 完成初始化`);
      return;
    }
    const name = createName.trim();
    if (name && groups.some((g) => g.id === name)) {
      setCreateError(`资源组名称/编码 ${name} 已存在，请更换`);
      return;
    }
    const res = actions.createGroup({
      clusterId: createCluster.id,
      name: name || undefined,
      nodeIds: createSelected,
    });
    if (!res.ok) {
      const msg = res.error || '新建资源组失败';
      setCreateError(msg);
      notify(msg, 'err');
      return;
    }
    const group = res.data as ResourceGroup;
    setCreateOpen(false);
    setClusterFilter('all');
    setStatusFilter('all');
    setSearch('');
    setSelectedGroupId(group.id);
    setMemberSelected([]);
    setRemoveError('');
    notify(
      `已新建资源组 ${group.id}（集群 ${group.clusterId}）${createSelected.length ? `，整机入组 ${createSelected.length} 台 / ${createSelectedCards} 卡` : '（空组）'}`,
      'ok',
    );
  };

  /* ---------- 改名 ---------- */

  const openRename = () => {
    if (!selectedGroup) return;
    setRenameName(selectedGroup.id);
    setRenameError('');
    setRenameOpen(true);
  };

  const submitRename = () => {
    if (!selectedGroup) return;
    setRenameError('');
    const name = renameName.trim();
    if (!name) { setRenameError('资源组名称不能为空'); return; }
    if (groups.some((g) => g.id === name && g.id !== selectedGroup.id)) {
      setRenameError(`资源组名称 ${name} 已存在`);
      return;
    }
    const oldId = selectedGroup.id;
    const res = actions.renameGroup({ groupId: oldId, name });
    if (!res.ok) {
      const msg = res.error || '改名失败';
      setRenameError(msg);
      notify(msg, 'err');
      return;
    }
    const g = res.data as ResourceGroup;
    setRenameOpen(false);
    setSelectedGroupId(g.id);
    notify(`资源组 ${oldId} 已改名为 ${g.id}，节点与产线引用已同步更新`, 'ok');
  };

  /* ---------- 移入节点 ---------- */

  const openMove = () => {
    if (!selectedGroup) return;
    setMoveSelected([]);
    setMoveError('');
    setMoveOpen(true);
  };

  const moveCluster = selectedGroup ? clusters.find((c) => c.id === selectedGroup.clusterId) || null : null;

  const moveEligibility = (node: NodeRecord): GroupNodeEligibility => {
    if (!selectedGroup) return { disabled: true, reason: '未选择资源组', warning: null };
    if (!state.factory || node.factoryId !== state.factory.id) return { disabled: true, reason: '尚未分配给当前工厂', warning: null };
    if (node.clusterId !== selectedGroup.clusterId) {
      return { disabled: true, reason: `属于集群 ${node.clusterId || '未入群'}，不能移入 ${selectedGroup.clusterId} 的资源组`, warning: null };
    }
    if (node.groupId === selectedGroup.id) return { disabled: true, reason: `已在资源组 ${selectedGroup.id}`, warning: null };
    if (node.isolated || node.health === 'fault' || node.fault) return { disabled: true, reason: node.isolated ? '已隔离' : '健康异常（故障）', warning: null };
    if (moveCluster && moveCluster.status !== 'ready') return { disabled: true, reason: `集群 ${moveCluster.id} 未就绪`, warning: null };
    const occ = activeOccupancyForNode(state, node.id);
    if (occ) {
      const line = state.lines.find((l) => l.id === occ.lineId);
      return {
        disabled: false,
        reason: null,
        warning: `被产线 ${occ.lineId}${line ? `（${line.name}）` : ''} 占用，跨组/移入将被拒绝；需先在 P11 释放占用`,
      };
    }
    if (node.groupId) {
      return { disabled: false, reason: null, warning: `当前在资源组 ${node.groupId}，移入后将自动从 ${node.groupId} 移出（跨组调整）` };
    }
    return { disabled: false, reason: null, warning: null };
  };

  const moveCandidates = useMemo(() => {
    if (!state.factory) return [];
    return state.nodes.filter((n) => n.factoryId === state.factory?.id);
  }, [state.nodes, state.factory]);

  const moveSelectedNodes = state.nodes.filter((n) => moveSelected.includes(n.id));
  const toggleMoveNode = (nodeId: string, checked: boolean) => {
    setMoveError('');
    setMoveSelected((prev) => (checked ? (prev.includes(nodeId) ? prev : [...prev, nodeId]) : prev.filter((x) => x !== nodeId)));
  };

  const submitMove = () => {
    if (!selectedGroup) return;
    setMoveError('');
    if (!moveSelected.length) {
      setMoveError('请选择要移入的整机节点');
      return;
    }
    const res = actions.moveNodesToGroup({ nodeIds: moveSelected, groupId: selectedGroup.id });
    if (!res.ok) {
      const msg = res.error || '移入资源组失败';
      setMoveError(msg);
      notify(msg, 'err');
      return;
    }
    const moved = (res.data as { moved?: string[] })?.moved || moveSelected;
    setMoveOpen(false);
    setMoveSelected([]);
    notify(`已将 ${moved.length} 台整机移入资源组 ${selectedGroup.id}`, 'ok');
  };

  /* ---------- 移出节点 ---------- */

  const toggleMember = (nodeId: string) => {
    setMemberSelected((prev) => (prev.includes(nodeId) ? prev.filter((x) => x !== nodeId) : [...prev, nodeId]));
  };

  const removeNodes = (ids: string[]) => {
    if (!selectedGroup) return;
    if (!ids.length) {
      setRemoveError('请先勾选或点击要移出的成员节点，再点击“移出所选节点”');
      notify('请先选择要移出的节点', 'warn');
      return;
    }
    run(() => {
      setRemoveError('');
      const errors: string[] = [];
      const removed: string[] = [];
      for (const id of ids) {
        const res = actions.removeNodeFromGroup({ nodeId: id });
        if (res.ok) removed.push(id);
        else errors.push(res.error || `节点 ${id} 移出失败`);
      }
      if (errors.length) {
        const msg = errors.join('；');
        setRemoveError(msg);
        notify(msg, 'err');
      }
      if (removed.length) {
        setMemberSelected((prev) => prev.filter((id) => !removed.includes(id)));
        notify(`已将 ${removed.length} 台节点移出资源组 ${selectedGroup.id}，仍在集群 ${selectedGroup.clusterId} 未分组`, 'ok');
      }
    });
  };

  /* ---------- 删除资源组 ---------- */

  const openDelete = () => {
    setDeleteError('');
    setDeleteOpen(true);
  };

  const doDelete = () => {
    if (!selectedGroup) return;
    const gid = selectedGroup.id;
    run(() => {
      setDeleteError('');
      const res = actions.deleteGroup({ groupId: gid });
      if (!res.ok) {
        const msg = res.error || '删除资源组失败';
        setDeleteError(msg);
        notify(msg, 'err');
        return;
      }
      setDeleteOpen(false);
      setSelectedGroupId('');
      setMemberSelected([]);
      setRemoveError('');
      notify(`资源组 ${gid} 已删除`, 'ok');
    });
  };

  const useGroupForLine = (groupId: string) => {
    navigate(`/production-line/lines?create=1&groupId=${encodeURIComponent(groupId)}&group=${encodeURIComponent(groupId)}`);
  };

  /* ---------- 渲染 ---------- */

  const renderGroupCard = (st: GroupStats) => {
    const g = st.group;
    const active = selectedGroupId === g.id;
    return (
      <div
        key={g.id}
        role="button"
        tabIndex={0}
        className={`v3c-group-list-card ${active ? 'active' : ''}`}
        data-testid={`group-row-${g.id}`}
        onClick={() => { setSelectedGroupId(g.id); setMemberSelected([]); setRemoveError(''); }}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedGroupId(g.id); setMemberSelected([]); setRemoveError(''); } }}
      >
        <div className="v3-flex-between">
          <div className="v3-flex v3-wrap">
            <span className="v3c-group-card-ic"><Icon name="box" size={17} /></span>
            <strong>{g.id}</strong>
            <Tag tone="ghost">集群 {g.clusterId}</Tag>
            <Tag tone={st.statusTone}>{st.statusLabel}</Tag>
            {active && <Tag tone="brand">当前查看</Tag>}
          </div>
          <span className="v3-code">{st.memberCount} 台 · {st.cards} 卡</span>
        </div>
        <div className="v3c-group-card-stats">
          <span>成员 <strong>{st.memberCount}</strong></span>
          <span>已占用 <strong>{st.occupiedCount}</strong></span>
          <span>空闲 <strong>{st.idleCount}</strong></span>
          <span>关联产线 <strong>{st.lines.length}</strong></span>
        </div>
        <div className="v3c-group-card-nodes">
          {st.members.length === 0 && <span className="v3-help">空组：可移入同集群未分组节点，或直接建线/删除。</span>}
          {st.members.map((m) => (
            <div key={m.node.id} className="v3c-group-node-chip">
              <span className="v3-mono">{m.node.id}</span>
              {m.occupied && m.lineId ? (
                <>
                  <Tag tone="info">{m.lineId}</Tag>
                  <span className="v3-small">{roleLabel(m.role)}</span>
                </>
              ) : (
                <Tag tone="ok">空闲 · 可用于扩产</Tag>
              )}
            </div>
          ))}
        </div>
        {st.lines.length > 0 && (
          <div className="v3-help v3-mt-8">
            产线占用：{st.lines.map((l) => `${l.lineId}（${l.nodes.map((x) => `${x.nodeId} ${roleLabel(x.role)}`).join('、')}）`).join('；')}
          </div>
        )}
        <div className="v3c-group-card-actions">
          <button
            type="button"
            className="v3-btn ghost sm"
            data-testid={`btn-select-group-${g.id}`}
            onClick={(e) => { e.stopPropagation(); setSelectedGroupId(g.id); setMemberSelected([]); setRemoveError(''); }}
          >
            查看成员
          </button>
          <button
            type="button"
            className="v3-btn primary sm"
            data-testid={`btn-use-group-${g.id}`}
            onClick={(e) => { e.stopPropagation(); useGroupForLine(g.id); }}
          >
            <Icon name="route" size={14} />使用所选组建产线
          </button>
        </div>
      </div>
    );
  };

  const renderDetail = (g: ResourceGroup, st: GroupStats) => {
    const cluster = st.cluster;
    const members = st.members;
    const allSelected = members.length > 0 && members.every((m) => memberSelected.includes(m.node.id));
    const toggleAll = () => {
      if (allSelected) setMemberSelected([]);
      else setMemberSelected(members.map((m) => m.node.id));
    };
    return (
      <div className="v3-card" data-testid="group-detail">
        <div className="v3-card-h">
          <div>
            <div className="v3-flex v3-wrap">
              <span className="v3-card-title">资源组 {g.id}</span>
              <Tag tone="ghost">集群 {g.clusterId}</Tag>
              <Tag tone={st.statusTone}>{st.statusLabel}</Tag>
              {cluster && <Tag tone={cluster.status === 'ready' ? 'ok' : 'warn'}>集群{cluster.status === 'ready' ? '就绪' : '未就绪'}</Tag>}
            </div>
            <div className="v3-card-desc v3-mt-4">
              创建于 {fmtTime(g.createdAt)} · 整机入组 · 同一资源组可被多条产线各占不同节点 · 节点整机独占
            </div>
          </div>
          <div className="v3-card-actions">
            <button className="v3-btn ghost sm" data-testid="btn-rename-group" onClick={openRename}>
              <Icon name="edit" size={14} />改名
            </button>
            <button className="v3-btn ghost sm" data-testid="btn-move-nodes" onClick={openMove}>
              <Icon name="plus" size={14} />移入节点
            </button>
            <button className="v3-btn ghost sm" data-testid="btn-use-selected-group" onClick={() => useGroupForLine(g.id)}>
              <Icon name="route" size={14} />使用所选组建产线
            </button>
            <button className="v3-btn ghost sm v3-text-err" data-testid="btn-delete-group" onClick={openDelete}>
              <Icon name="trash" size={14} />删除资源组
            </button>
          </div>
        </div>
        <div className="v3-card-b">
          {cluster && cluster.status !== 'ready' && (
            <AlertBar tone="warn">
              集群 {cluster.id} 未就绪（{cluster.status}），暂不可向该组移入节点；请先在 P04 初始化集群。
            </AlertBar>
          )}
          <KeyValue
            cols={4}
            items={[
              {
                label: '所属集群',
                value: cluster ? (
                  <button className="v3-link" onClick={() => navigate(`/compute/clusters?id=${cluster.id}`)}>
                    {cluster.id} · {cluster.name} <Icon name="arrow-right" size={13} />
                  </button>
                ) : g.clusterId,
              },
              { label: '成员节点 / 总卡数', value: `${st.memberCount} 台 / ${st.cards} 卡` },
              { label: '已占用 / 空闲', value: `${st.occupiedCount} 台已占用 · ${st.idleCount} 台空闲（整机）` },
              {
                label: '关联产线',
                value: st.lines.length ? (
                  <span className="v3-flex v3-wrap">
                    {st.lines.map((l) => (
                      <button key={l.lineId} className="v3-link" onClick={() => navigate(`/production-line/lines?id=${l.lineId}`)}>
                        {l.lineId}（{l.nodes.map((x) => `${x.nodeId} ${roleLabel(x.role)}`).join('、')}）
                      </button>
                    ))}
                  </span>
                ) : '暂无关联产线',
              },
            ]}
          />

          <div className="v3-flex-between v3-mt-16 v3-mb-8">
            <div className="v3-section-title v3-mb-4">成员节点与角色（整机）</div>
            <div className="v3-btn-row">
              {memberSelected.length > 0 && (
                <button className="v3-btn ghost sm" onClick={() => setMemberSelected([])}>取消选择</button>
              )}
              <button
                className="v3-btn ghost"
                data-testid="btn-remove-node"
                disabled={locked}
                onClick={() => removeNodes(memberSelected)}
              >
                <Icon name="trash" size={14} />移出所选节点{memberSelected.length ? `（${memberSelected.length}）` : ''}
              </button>
            </div>
          </div>

          {removeError && (
            <div className="v3-alert err" data-testid="group-remove-error">
              <Icon name="alert-triangle" size={16} />
              <div>
                <ErrorLines message={removeError} />
                <FooterLinkButtons state={state} message={removeError} navigate={navigate} />
                <div className="v3-help v3-mt-4">占用中节点需先到 P11 生产线停止并下线释放占用，再回到本页移出整机。</div>
              </div>
            </div>
          )}

          {members.length === 0 ? (
            <div className="v3c-mini-empty v3c-empty-group">
              <div><strong>资源组为空</strong></div>
              <div className="v3-help">资源组可空：可移入同集群未分组未占用节点（整机入组），也可删除该空组；若关联未下线产线，删除将被拒绝。</div>
              <div className="v3-btn-row v3-mt-8">
                <button className="v3-btn sm" onClick={openMove}>移入节点</button>
                <button className="v3-btn sm" onClick={() => useGroupForLine(g.id)}>使用该组建产线</button>
              </div>
            </div>
          ) : (
            <div className="v3-table-wrap">
              <table className="v3-table">
                <thead>
                  <tr>
                    <th style={{ width: 40 }}>
                      <input type="checkbox" aria-label="全选成员" checked={allSelected} onChange={toggleAll} />
                    </th>
                    <th>节点（整机）</th>
                    <th className="num">卡数</th>
                    <th>角色 / 所属产线</th>
                    <th>占用状态</th>
                    <th>关联产线 / 查看占用</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((m) => {
                    const n = m.node;
                    const checked = memberSelected.includes(n.id);
                    return (
                      <tr
                        key={n.id}
                        data-testid={`group-member-${n.id}`}
                        className={`v3c-click-row ${checked ? 'v3c-row-selected' : ''}`}
                        onClick={() => toggleMember(n.id)}
                      >
                        <td>
                          <input
                            type="checkbox"
                            aria-label={`选择成员 ${n.id}`}
                            checked={checked}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => toggleMember(n.id)}
                          />
                        </td>
                        <td>
                          <strong>{n.name}</strong>
                          <div className="v3-help">{n.chipLabel} · {n.cards} 卡 · {n.ip}</div>
                        </td>
                        <td className="num">{n.cards}</td>
                        <td>
                          {m.occupied && m.lineId ? (
                            <span className="v3-flex v3-wrap">
                              <Tag tone="info">{m.lineId}</Tag>
                              <span>{roleLabel(m.role)}</span>
                            </span>
                          ) : (
                            <span className="v3-muted">空闲（未分配角色）</span>
                          )}
                        </td>
                        <td>
                          {m.occupied ? <Tag tone="info">已占用</Tag> : <Tag tone="ok">空闲</Tag>}
                          {m.occupied && m.lineId && (
                            <div className="v3-help v3-mt-4">占用中，移出将被拒绝；请先释放产线</div>
                          )}
                        </td>
                        <td>
                          {m.lineId ? (
                            <button
                              type="button"
                              className="v3-link"
                              data-testid={`group-view-occupied-${n.id}`}
                              onClick={(e) => { e.stopPropagation(); navigate(`/production-line/lines?id=${m.lineId}`); }}
                            >
                              查看占用 {m.lineId} <Icon name="arrow-right" size={13} />
                            </button>
                          ) : <span className="v3-muted">—</span>}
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
                              data-testid={`remove-node-${n.id}`}
                              disabled={locked}
                              onClick={(e) => { e.stopPropagation(); removeNodes([n.id]); }}
                            >
                              移出
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <div className="v3-help v3-mt-8">
            <Icon name="info" size={13} /> 移出节点仅解除节点与资源组的归属，节点仍在集群 {g.clusterId}（转为“入群未分组”）；同一节点不能同时属于两个资源组。
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="v3-page" data-testid="page-P05">
      <PageHeader
        title="资源组"
        subtitle={<span>整机入组；资源组与产线多对多，同一组可被多条产线分别占用不同节点 · 模拟数据</span>}
        actions={(
          <>
            <button className="v3-btn ghost" onClick={() => navigate('/compute/clusters')}>计算集群 P04</button>
            <button className="v3-btn primary" data-testid="btn-create-group" onClick={openCreate}>
              <Icon name="plus" size={15} />新建资源组
            </button>
          </>
        )}
      />

      <div className="v3-grid-4 v3-mb-16">
        <div className="v3c-metric-card">
          <div className="v3-metric-label">资源组</div>
          <div className="v3-metric-value">{totals.groups} <small>个</small></div>
          <div className="v3-metric-sub">可空组；需属于就绪集群</div>
        </div>
        <div className="v3c-metric-card">
          <div className="v3-metric-label">成员节点 / 卡数</div>
          <div className="v3-metric-value">{totals.members} <small>台 · {totals.cards} 卡</small></div>
          <div className="v3-metric-sub">整机入组，按整机独占</div>
        </div>
        <div className="v3c-metric-card">
          <div className="v3-metric-label">已占用节点</div>
          <div className="v3-metric-value">{totals.occupied} <small>台</small></div>
          <div className="v3-metric-sub">被产线占用，占用中不可移出/跨组</div>
        </div>
        <div className="v3c-metric-card">
          <div className="v3-metric-label">空闲节点</div>
          <div className="v3-metric-value">{totals.idle} <small>台</small></div>
          <div className="v3-metric-sub">可用于建线 / 扩产</div>
        </div>
      </div>

      {groups.length === 0 ? (
        <div className="v3-card">
          <div className="v3-card-b">
            <EmptyState
              icon="box"
              title="尚未创建资源组"
              desc={(
                <span>
                  {readyClusters.length === 0
                    ? '当前没有就绪的计算集群。请先到 P04 创建并初始化集群（同厂同型号），再回到本页新建资源组。'
                    : `已有 ${readyClusters.length} 个就绪集群（${readyClusters.map((c) => c.id).join('、')}）。点击“新建资源组”选择集群与未分组未占用节点整机入组；也可创建空组。`}
                </span>
              )}
              action={(
                <div className="v3-btn-row">
                  <button className="v3-btn primary" onClick={openCreate}>新建资源组</button>
                  {readyClusters.length === 0 && (
                    <button className="v3-btn ghost" onClick={() => navigate('/compute/clusters')}>前往计算集群 P04</button>
                  )}
                </div>
              )}
            />
          </div>
        </div>
      ) : (
        <>
          <div className="v3-card">
            <div className="v3-card-h">
              <div className="v3-card-title">资源组列表</div>
              <div className="v3-card-desc">按集群 / 状态筛选；点击卡片查看成员与角色，或直接“使用所选组建产线”</div>
            </div>
            <div className="v3-card-b">
              <FilterBar
                actions={(
                  <button
                    className="v3-btn ghost sm"
                    onClick={() => { setSearch(''); setClusterFilter('all'); setStatusFilter('all'); }}
                    disabled={!search && clusterFilter === 'all' && statusFilter === 'all'}
                  >清除筛选</button>
                )}
              >
                <input
                  className="v3-input"
                  style={{ minWidth: 180 }}
                  placeholder="搜索资源组 / 节点名称"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  aria-label="搜索资源组"
                />
                <select className="v3-select" value={clusterFilter} onChange={(e) => setClusterFilter(e.target.value)} aria-label="集群筛选">
                  <option value="all">集群：全部</option>
                  {clusterOptions.map((cid) => <option key={cid} value={cid}>集群 {cid}</option>)}
                </select>
                <select className="v3-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="状态筛选">
                  <option value="all">状态：全部</option>
                  <option value="idle">全部空闲</option>
                  <option value="partial">部分占用</option>
                  <option value="full">全部占用</option>
                  <option value="empty">空组</option>
                </select>
              </FilterBar>
              {filteredStats.length === 0 ? (
                <EmptyState
                  icon="search"
                  title="没有符合筛选条件的资源组"
                  desc="调整集群、状态或搜索关键词，或清除条件查看全部资源组。"
                  action={<button className="v3-btn sm" onClick={() => { setSearch(''); setClusterFilter('all'); setStatusFilter('all'); }}>清除条件</button>}
                />
              ) : (
                <div className="v3c-group-list">
                  {filteredStats.map((st) => renderGroupCard(st))}
                </div>
              )}
            </div>
          </div>

          {selectedGroup && selectedStats ? renderDetail(selectedGroup, selectedStats) : (
            <div className="v3-card">
              <div className="v3-card-b">
                <EmptyState icon="box" title="请选择一个资源组" desc="点击上方资源组卡片查看成员、节点角色与关联产线。" />
              </div>
            </div>
          )}
        </>
      )}

      {/* 新建资源组 */}
      <Modal
        open={createOpen}
        onClose={() => { setCreateOpen(false); setCreateError(''); }}
        title="新建资源组"
        width={720}
        testId="modal-create-group"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => { setCreateOpen(false); setCreateError(''); }} disabled={locked}>取消</button>
            <button className="v3-btn primary" data-testid="btn-confirm-create-group" onClick={() => run(submitCreate)} disabled={locked}>
              {locked ? '提交中…' : `创建资源组${createSelected.length ? `（整机 ${createSelected.length} 台）` : '（空组）'}`}
            </button>
          </>
        )}
      >
        {readyClusters.length === 0 && (
          <AlertBar tone="warn">
            <div className="v3-flex-between">
              <span>当前没有就绪集群，无法创建资源组。请先创建/初始化集群（同厂同型号）。</span>
              <button className="v3-btn sm" onClick={() => { setCreateOpen(false); navigate('/compute/clusters'); }}>前往 P04 计算集群</button>
            </div>
          </AlertBar>
        )}
        <div className="v3-form-grid">
          <div className="v3-field">
            <label className="v3-label" htmlFor="group-cluster">所属集群<span className="req">*</span></label>
            <select id="group-cluster" className="v3-select" value={createClusterId} onChange={(e) => { setCreateClusterId(e.target.value); setCreateSelected([]); setCreateError(''); }}>
              <option value="">请选择就绪集群</option>
              {clusters.map((c) => (
                <option key={c.id} value={c.id} disabled={c.status !== 'ready'}>
                  {c.id} · {c.name} · {c.chipLabel}{c.status !== 'ready' ? `（${c.status}，未就绪不可建组）` : ''}
                </option>
              ))}
            </select>
            <span className="v3-help">仅集群状态为“就绪”时可创建资源组。</span>
          </div>
          <div className="v3-field">
            <label className="v3-label" htmlFor="group-name">资源组名称 / 编码</label>
            <input
              id="group-name"
              className="v3-input"
              value={createName}
              onChange={(e) => { setCreateName(e.target.value); setCreateError(''); }}
              placeholder={`留空自动分配（如 ${nextGroupLetter(state)}）`}
            />
            <span className="v3-help">名称同时作为资源组 ID；同名将拒绝。</span>
          </div>
        </div>
        <div className="v3-mt-12">
          <div className="v3-flex-between v3-mb-8">
            <div className="v3-section-title v3-mb-4">选择未分组未占用节点（整机入组，可留空创建空组）</div>
            <div className="v3-flex v3-wrap">
              {createCluster && <Tag tone="info">集群 {createCluster.id} · {createCluster.chipLabel}</Tag>}
              <Tag tone="ghost">已选 {createSelectedNodes.length} 台 / {createSelectedCards} 卡</Tag>
            </div>
          </div>
          {!createCluster ? (
            <div className="v3c-mini-empty">请先选择所属集群。</div>
          ) : createCandidateNodes.length === 0 ? (
            <div className="v3c-mini-empty">该集群暂无成员节点；可创建空资源组（后续从 P04 添加集群成员或本页移入）。</div>
          ) : (
            <div className="v3c-pick-list">
              {createCandidateNodes.map((n) => {
                const elig = createEligibility(n, createCluster);
                const checked = createSelected.includes(n.id) && !elig.disabled;
                return (
                  <label key={n.id} className={`v3c-pick-row ${elig.disabled ? 'disabled' : ''} ${checked ? 'selected' : ''}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={elig.disabled}
                      data-testid={`group-pick-${n.id}`}
                      onChange={(e) => toggleCreateNode(n, e.target.checked)}
                    />
                    <span className="v3c-pick-main">
                      <span className="v3c-pick-name">{n.name}</span>
                      <span className="v3c-pick-meta">{n.chipLabel} · {n.cards} 卡 · {n.ip}</span>
                      {elig.disabled && <span className="v3c-pick-reason v3-text-warn" data-testid={`group-pick-reason-${n.id}`}>{elig.reason}</span>}
                    </span>
                    <span className="v3c-pick-tags">
                      {n.groupId && <Tag tone="ghost">组 {n.groupId}</Tag>}
                      {!n.groupId && !elig.disabled && <Tag tone="ok">未分组</Tag>}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
          <div className="v3-help v3-mt-8">
            已选节点卡数自动汇总：{createSelectedNodes.map((n) => n.name).join('、') || '未选择节点'}；{createSelectedCards ? `共 ${createSelectedCards} 卡。` : '将创建空资源组。'}
          </div>
        </div>
        {createError && (
          <div className="v3-alert err" data-testid="create-group-error">
            <Icon name="alert-triangle" size={16} />
            <div><ErrorLines message={createError} /></div>
          </div>
        )}
      </Modal>

      {/* 改名 */}
      <Modal
        open={renameOpen && !!selectedGroup}
        onClose={() => { setRenameOpen(false); setRenameError(''); }}
        title={`改名资源组 ${selectedGroup?.id || ''}`}
        width={480}
        testId="modal-rename-group"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => { setRenameOpen(false); setRenameError(''); }} disabled={locked}>取消</button>
            <button className="v3-btn primary" data-testid="btn-confirm-rename-group" onClick={() => run(submitRename)} disabled={locked}>
              {locked ? '提交中…' : '保存新名称'}
            </button>
          </>
        )}
      >
        <div className="v3-field">
          <label className="v3-label" htmlFor="group-rename">新名称 / 编码<span className="req">*</span></label>
          <input
            id="group-rename"
            className="v3-input"
            value={renameName}
            onChange={(e) => { setRenameName(e.target.value); setRenameError(''); }}
            placeholder="如 G-A-核心"
          />
          <span className="v3-help">改名会同步更新成员节点的资源组引用与产线分配中的 groupId；重名将被拒绝。</span>
        </div>
        {renameError && (
          <div className="v3-alert err" data-testid="rename-group-error">
            <Icon name="alert-triangle" size={16} /><div>{renameError}</div>
          </div>
        )}
      </Modal>

      {/* 移入节点 */}
      <Modal
        open={moveOpen && !!selectedGroup}
        onClose={() => { setMoveOpen(false); setMoveError(''); }}
        title={`移入整机到资源组 ${selectedGroup?.id || ''}`}
        width={720}
        testId="modal-move-nodes"
        footer={(
          <>
            <button className="v3-btn ghost" onClick={() => { setMoveOpen(false); setMoveError(''); }} disabled={locked}>取消</button>
            <button className="v3-btn primary" data-testid="btn-confirm-move-nodes" onClick={() => run(submitMove)} disabled={locked}>
              {locked ? '提交中…' : `移入所选节点（${moveSelectedNodes.length} 台）`}
            </button>
          </>
        )}
      >
        {selectedGroup && (
          <>
            <div className="v3-alert info">
              <Icon name="info" size={16} />
              <div>
                仅同集群节点可移入 {selectedGroup.clusterId} 的资源组 {selectedGroup.id}；跨组调整先检查占用，占用中节点将被拒绝并展示关联产线；同一节点不能同时属于两个资源组。
              </div>
            </div>
            <div className="v3-flex-between v3-mb-8">
              <div className="v3-section-title v3-mb-4">选择整机节点</div>
              <Tag tone="ghost">已选 {moveSelectedNodes.length} 台 / {moveSelectedNodes.reduce((a, n) => a + n.cards, 0)} 卡</Tag>
            </div>
            {moveCandidates.length === 0 ? (
              <div className="v3c-mini-empty">工厂池暂无节点，请先到 P02 登记并分配节点。</div>
            ) : (
              <div className="v3c-pick-list">
                {moveCandidates.map((n) => {
                  const elig = moveEligibility(n);
                  const checked = moveSelected.includes(n.id) && !elig.disabled;
                  return (
                    <label key={n.id} className={`v3c-pick-row ${elig.disabled ? 'disabled' : ''} ${checked ? 'selected' : ''}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={elig.disabled}
                        data-testid={`move-pick-${n.id}`}
                        onChange={(e) => toggleMoveNode(n.id, e.target.checked)}
                      />
                      <span className="v3c-pick-main">
                        <span className="v3c-pick-name">{n.name}</span>
                        <span className="v3c-pick-meta">{n.chipLabel} · {n.cards} 卡 · IP {n.ip}</span>
                        {elig.disabled && <span className="v3c-pick-reason v3-text-warn">{elig.reason}</span>}
                        {!elig.disabled && elig.warning && <span className="v3c-pick-reason v3-text-warn">{elig.warning}</span>}
                      </span>
                      <span className="v3c-pick-tags">
                        {n.groupId && <Tag tone="ghost">当前 {n.groupId}</Tag>}
                        {n.clusterId && <Tag tone="ghost">集群 {n.clusterId}</Tag>}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
            {moveError && (
              <div className="v3-alert err" data-testid="move-nodes-error">
                <Icon name="alert-triangle" size={16} />
                <div>
                  <ErrorLines message={moveError} />
                  <FooterLinkButtons state={state} message={moveError} navigate={navigate} />
                </div>
              </div>
            )}
          </>
        )}
      </Modal>

      {/* 删除确认 */}
      <ConfirmDialog
        open={deleteOpen && !!selectedGroup}
        title={`确认删除资源组 ${selectedGroup?.id || ''}`}
        confirmLabel="确认删除"
        confirmTestId="confirm-delete-group"
        testId="dialog-delete-group"
        tone="danger"
        busy={locked}
        onCancel={() => { if (!locked) { setDeleteOpen(false); setDeleteError(''); } }}
        onConfirm={doDelete}
        impact={(
          <div>
            <div>删除后资源组从列表移除；仅空组且无未下线关联产线时可删除。</div>
            <div>仍有成员节点关联产线时将被拒绝并列出具体对象，请先移出节点或下线产线。</div>
          </div>
        )}
      >
        {selectedGroup && selectedStats && (
          <>
            <div className="v3c-confirm-summary">
              <div><span className="v3-muted">资源组</span> <strong>{selectedGroup.id} · 集群 {selectedGroup.clusterId}</strong></div>
              <div><span className="v3-muted">成员节点</span> <strong>{selectedStats.memberCount} 台{selectedStats.memberCount ? `（${selectedStats.members.map((m) => m.node.id).join('、')}）` : '（空组）'}</strong></div>
              <div><span className="v3-muted">关联产线</span> <strong>{selectedStats.lines.length ? selectedStats.lines.map((l) => l.lineId).join('、') : '无'}</strong></div>
            </div>
            {selectedStats.memberCount > 0 && (
              <div className="v3-alert warn v3-mt-12">
                <Icon name="alert-triangle" size={16} />
                <div>当前仍有成员节点，直接删除将被拒绝：请先移出全部成员节点。</div>
              </div>
            )}
            {deleteError && (
              <div className="v3-alert err v3-mt-12" data-testid="delete-group-error">
                <Icon name="alert-triangle" size={16} />
                <div><ErrorLines message={deleteError} /></div>
              </div>
            )}
          </>
        )}
      </ConfirmDialog>
    </div>
  );
}