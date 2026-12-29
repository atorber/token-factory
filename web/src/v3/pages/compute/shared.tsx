import React, { useCallback, useRef, useState } from 'react';
import {
  DAY_MS, activeOccupancyForNode, formatShDateTime, labelStatus, nodePoolInfo, parseMs,
  type ActionResult, type Cluster, type LineRecord, type NodeRecord, type OccupancySegment,
  type ResourceGroup, type V3State,
} from '../../mock';
import { Icon } from '../../components/Icon';
import { Modal, Tag } from '../../shell/ui';

export type NavigateFn = (path: string, opts?: { replace?: boolean }) => void;
export type NotifyFn = (msg: string, tone?: 'ok' | 'err' | 'warn' | '') => void;

/* ---------- 动作锁：同步执行变更，短暂锁定按钮防止重复提交 ---------- */

export function useActionLock() {
  const lockRef = useRef(false);
  const [locked, setLocked] = useState(false);
  const run = useCallback((fn: () => void) => {
    if (lockRef.current) return;
    lockRef.current = true;
    setLocked(true);
    try {
      fn();
    } finally {
      window.setTimeout(() => {
        lockRef.current = false;
        setLocked(false);
      }, 80);
    }
  }, []);
  return { locked, run };
}

/* ---------- 节点口径（模拟监控/租期） ---------- */

export const VRAM_PER_CARD: Record<string, number> = { H800: 80, '910B': 64, A100: 80 };

export function nodeVramSpec(node: NodeRecord): { perCard: number; total: number } {
  const perCard = VRAM_PER_CARD[node.model] || 0;
  return { perCard, total: perCard * node.cards };
}

export function simulatedUtilization(state: V3State, node: NodeRecord): number {
  const occ = activeOccupancyForNode(state, node.id);
  if (!occ) return 0;
  const line = state.lines.find((l) => l.id === occ.lineId);
  if (!line || line.status === 'stopped' || line.status === 'offline' || line.status === 'draft') return 0;
  const s = `${node.id}:${occ.lineId}:${occ.role || 'mixed'}`;
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 997;
  return 40 + (h % 46);
}

export function simulatedVramUsedGb(state: V3State, node: NodeRecord): number {
  const { total } = nodeVramSpec(node);
  const pct = simulatedUtilization(state, node) / 100;
  return Math.round(total * pct);
}

export interface LeaseInfo {
  covering: boolean;
  expired: boolean;
  near: boolean;
  daysLeft: number;
}

export function leaseInfo(state: V3State, node: NodeRecord): LeaseInfo {
  const now = parseMs(state.clock);
  const start = parseMs(node.leaseStart);
  const end = parseMs(node.leaseEnd);
  const covering = now >= start && now <= end;
  const daysLeft = Math.max(0, Math.floor((end - now) / DAY_MS));
  return { covering, expired: !covering, near: covering && daysLeft <= 7, daysLeft };
}

export function shortDate(iso?: string | null): string {
  if (!iso) return '—';
  return iso.slice(0, 10);
}

export function fmtTime(iso?: string | null): string {
  if (!iso) return '—';
  const ms = parseMs(iso);
  if (!Number.isFinite(ms)) return iso;
  return formatShDateTime(ms);
}

export const ROLE_LABEL: Record<string, string> = {
  mixed: '混合',
  prefill: 'Prefill',
  decode: 'Decode',
};

export function roleLabel(role?: string | null): string {
  if (!role) return '—';
  return ROLE_LABEL[role] || role;
}

export interface NodeOwnershipInfo {
  occ: OccupancySegment | null;
  line: LineRecord | null;
  lineId: string | null;
  role: string | null;
  clusterId: string | null;
  groupId: string | null;
}

export function nodeOwnership(state: V3State, node: NodeRecord): NodeOwnershipInfo {
  const occ = activeOccupancyForNode(state, node.id);
  let lineId = occ?.lineId || null;
  let role = occ?.role || null;
  if (!lineId) {
    const line = state.lines.find((l) => l.status !== 'offline' && l.assignments.some((a) => a.nodeId === node.id));
    if (line) {
      const a = line.assignments.find((x) => x.nodeId === node.id);
      lineId = line.id;
      role = a?.role || null;
    }
  }
  const line = lineId ? state.lines.find((l) => l.id === lineId) || null : null;
  return { occ, line, lineId, role, clusterId: node.clusterId, groupId: node.groupId };
}

export function reclaimBlockers(state: V3State, node: NodeRecord): string[] {
  const out: string[] = [];
  if (!node.factoryId) return out;
  const occ = activeOccupancyForNode(state, node.id);
  if (occ) out.push(`被产线 ${occ.lineId} 占用（需先下线释放）`);
  if (node.clusterId) out.push(`仍在集群 ${node.clusterId}（需先退出集群）`);
  if (node.groupId) out.push(`仍在资源组 ${node.groupId}（需先移出资源组）`);
  return out;
}

export interface ModelRentRow {
  model: string;
  vendor: string;
  chipLabel: string;
  count: number;
  cards: number;
  rent: number;
}

export function summarizeByModel(nodes: NodeRecord[]): ModelRentRow[] {
  const map = new Map<string, ModelRentRow>();
  for (const n of nodes) {
    const key = `${n.vendor}:${n.model}`;
    const cur = map.get(key) || { model: n.model, vendor: n.vendor, chipLabel: n.chipLabel, count: 0, cards: 0, rent: 0 };
    cur.count += 1;
    cur.cards += n.cards;
    cur.rent += n.hourlyRate;
    map.set(key, cur);
  }
  return [...map.values()];
}

export function categoryTone(category: string): 'ok' | 'err' | 'warn' | 'info' | 'brand' | 'ghost' {
  switch (category) {
    case 'occupied': return 'info';
    case 'unschedulable': return 'err';
    case 'available': return 'brand';
    case 'in_cluster_ungrouped': return 'warn';
    case 'idle_in_group': return 'ok';
    default: return 'ghost';
  }
}

export function clusterStatusTone(status: string): 'ok' | 'err' | 'warn' | 'info' | 'brand' | 'ghost' {
  switch (status) {
    case 'ready': return 'ok';
    case 'failed': return 'err';
    case 'initializing':
    case 'planned': return 'warn';
    case 'maintenance': return 'info';
    default: return 'ghost';
  }
}

/* ---------- 资源组口径 ---------- */

export interface GroupNodeInfo {
  node: NodeRecord;
  occupied: boolean;
  line: LineRecord | null;
  lineId: string | null;
  role: string | null;
}

export interface GroupStats {
  group: ResourceGroup;
  cluster: Cluster | null;
  members: GroupNodeInfo[];
  memberCount: number;
  cards: number;
  occupiedCount: number;
  idleCount: number;
  /** 关联产线（基于组内节点分配/占用） */
  lines: Array<{ lineId: string; lineName: string; status: string; nodes: Array<{ nodeId: string; role: string }> }>;
  lineIds: string[];
  statusKey: 'empty' | 'idle' | 'partial' | 'full';
  statusLabel: string;
  statusTone: 'ok' | 'err' | 'warn' | 'info' | 'brand' | 'ghost';
}

export function groupStats(state: V3State, group: ResourceGroup): GroupStats {
  const cluster = state.clusters.find((c) => c.id === group.clusterId) || null;
  const nodes = state.nodes.filter((n) => n.groupId === group.id);
  const members: GroupNodeInfo[] = nodes.map((node) => {
    const own = nodeOwnership(state, node);
    return { node, occupied: !!own.occ, line: own.line, lineId: own.lineId, role: own.role };
  });
  const lineMap = new Map<string, { lineId: string; lineName: string; status: string; nodes: Array<{ nodeId: string; role: string }> }>();
  for (const m of members) {
    if (!m.lineId) continue;
    const line = m.line || state.lines.find((l) => l.id === m.lineId) || null;
    const cur = lineMap.get(m.lineId) || { lineId: m.lineId, lineName: line?.name || m.lineId, status: line?.status || 'unknown', nodes: [] };
    if (!cur.nodes.some((x) => x.nodeId === m.node.id)) cur.nodes.push({ nodeId: m.node.id, role: m.role || '—' });
    lineMap.set(m.lineId, cur);
  }
  // 也纳入产线分配中引用该组但节点已不在组的异常引用（重命名后仍能展示关联）
  for (const line of state.lines) {
    if (line.status === 'offline') continue;
    for (const a of line.assignments) {
      if (a.groupId === group.id && !lineMap.get(line.id)?.nodes.some((x) => x.nodeId === a.nodeId)) {
        const cur = lineMap.get(line.id) || { lineId: line.id, lineName: line.name, status: line.status, nodes: [] };
        if (!nodes.some((n) => n.id === a.nodeId)) cur.nodes.push({ nodeId: a.nodeId, role: a.role });
        lineMap.set(line.id, cur);
      }
    }
  }
  const lines = [...lineMap.values()];
  const memberCount = members.length;
  const occupiedCount = members.filter((m) => m.occupied).length;
  const idleCount = memberCount - occupiedCount;
  let statusKey: GroupStats['statusKey'];
  let statusLabel: string;
  let statusTone: GroupStats['statusTone'];
  if (memberCount === 0) { statusKey = 'empty'; statusLabel = '空组'; statusTone = 'ghost'; }
  else if (occupiedCount === 0) { statusKey = 'idle'; statusLabel = '全部空闲'; statusTone = 'ok'; }
  else if (occupiedCount === memberCount) { statusKey = 'full'; statusLabel = '全部占用'; statusTone = 'info'; }
  else { statusKey = 'partial'; statusLabel = '部分占用'; statusTone = 'warn'; }
  return {
    group, cluster, members, memberCount,
    cards: nodes.reduce((a, n) => a + n.cards, 0),
    occupiedCount, idleCount, lines, lineIds: lines.map((l) => l.lineId),
    statusKey, statusLabel, statusTone,
  };
}

export function nextGroupLetter(state: V3State): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  for (let i = 0; i < 26; i++) {
    const id = `G-${letters[i]}`;
    if (!state.groups.some((g) => g.id === id)) return id;
  }
  return `G-${state.groups.length + 1}`;
}

export function findLinesInMessage(state: V3State, message: string): LineRecord[] {
  const out: LineRecord[] = [];
  for (const l of state.lines) {
    const re = new RegExp(`(^|[^A-Za-z0-9-])${l.id.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}([^A-Za-z0-9-]|$)`);
    if (re.test(message) && !out.some((x) => x.id === l.id)) out.push(l);
  }
  return out;
}

/* ---------- 集群资格（同厂同型号/占用/已入群） ---------- */

export interface ClusterAnchor { vendor: string; model: string; chipLabel: string }

export interface ClusterEligibility {
  disabled: boolean;
  reason: string | null;
  warning: string | null;
}

export function clusterEligibility(
  state: V3State,
  node: NodeRecord,
  anchor: ClusterAnchor | null,
  mode: 'create' | 'join',
  targetClusterId?: string | null,
): ClusterEligibility {
  if (!state.factory || node.factoryId !== state.factory.id) {
    return { disabled: true, reason: '尚未分配给当前工厂', warning: null };
  }
  if (mode === 'join') {
    if (node.clusterId === targetClusterId) return { disabled: true, reason: `已在集群 ${targetClusterId}`, warning: null };
    if (node.clusterId) return { disabled: true, reason: `已在其他集群 ${node.clusterId}`, warning: null };
  } else if (node.clusterId) {
    return { disabled: true, reason: `已在集群 ${node.clusterId}`, warning: null };
  }
  const occ = activeOccupancyForNode(state, node.id);
  if (occ) return { disabled: true, reason: `已被产线 ${occ.lineId} 占用`, warning: null };
  if (node.isolated || node.health === 'fault' || node.fault) {
    return { disabled: true, reason: node.isolated ? '已隔离' : '健康异常（故障）', warning: null };
  }
  if (anchor && (node.vendor !== anchor.vendor || node.model !== anchor.model)) {
    return { disabled: true, reason: `异构：${node.chipLabel} 与 ${anchor.chipLabel} 不同，同集群须同厂同型号`, warning: null };
  }
  const lease = leaseInfo(state, node);
  if (lease.expired) return { disabled: false, reason: null, warning: '租约不覆盖当前模拟时间，可能影响后续部署' };
  return { disabled: false, reason: null, warning: null };
}

export function defaultEnvTemplate(vendor: string): string {
  return vendor === 'Ascend' ? 'CANN 8.0 · MindIE 1.0 模拟环境' : 'CUDA 12.4 · vLLM 0.6 模拟环境';
}

/* ---------- 共享小组件 ---------- */

export function NodeStatusTags({ state, node }: { state: V3State; node: NodeRecord }) {
  const info = nodePoolInfo(state, node);
  const tags: React.ReactNode[] = [];
  tags.push(<Tag key="pool" tone={categoryTone(info.category)}>{info.label}</Tag>);
  if (info.tags.isolated) tags.push(<Tag key="iso" tone="err">已隔离</Tag>);
  else if (info.tags.fault) tags.push(<Tag key="fault" tone="err">故障</Tag>);
  else tags.push(<Tag key="ok" tone="ok">健康</Tag>);
  if (info.tags.leaseExpired) tags.push(<Tag key="lease" tone="err">租期不覆盖</Tag>);
  else if (info.tags.leaseNearExpiry) tags.push(<Tag key="lease" tone="warn">租期≤7天</Tag>);
  return <span className="v3c-tags">{tags}</span>;
}


export function ModelPreviewPanel({ nodes, factoryName }: { nodes: NodeRecord[]; factoryName?: string | null }) {
  const rows = summarizeByModel(nodes);
  const totalCount = nodes.length;
  const totalCards = nodes.reduce((a, n) => a + n.cards, 0);
  const totalRent = nodes.reduce((a, n) => a + n.hourlyRate, 0);
  return (
    <div className="v3c-preview-box" data-testid="allocate-preview">
      <div className="v3c-preview-title">分配预览</div>
      <div className="v3c-preview-item">
        <div className="v3c-preview-k">目标工厂</div>
        <div className="v3c-preview-v">{factoryName || '尚未建厂'}</div>
      </div>
      {rows.map((r) => (
        <div key={`${r.vendor}-${r.model}`} className="v3c-preview-item">
          <div className="v3c-preview-k">{r.chipLabel}</div>
          <div className="v3c-preview-v">{r.count} 台 · {r.cards} 卡 · ¥{r.rent}/小时</div>
        </div>
      ))}
      <div className="v3c-preview-item">
        <div className="v3c-preview-k">合计</div>
        <div className="v3c-preview-v">{totalCount} 台 · {totalCards} 卡 · ¥{totalRent}/小时</div>
      </div>
    </div>
  );
}

export function ErrorLines({ message }: { message: string }) {
  const parts = message.split(/[；;]/).map((s) => s.trim()).filter(Boolean);
  if (parts.length <= 1) return <span>{message}</span>;
  return (
    <ul className="v3c-error-list">
      {parts.map((p, i) => <li key={i}>{p}</li>)}
    </ul>
  );
}

export function FooterLinkButtons({ state, message, navigate }: { state: V3State; message: string; navigate: NavigateFn }) {
  const lines = findLinesInMessage(state, message);
  if (!lines.length) return null;
  return (
    <div className="v3c-inline-links">
      {lines.map((l) => (
        <button key={l.id} className="v3-link" onClick={() => navigate(`/production-line/lines?id=${l.id}`)}>
          查看占用 {l.id} <Icon name="arrow-right" size={13} />
        </button>
      ))}
    </div>
  );
}

/* ---------- 集群节点选择器（P03/P04 复用） ---------- */

export function ClusterNodePicker({
  state, anchor, mode, targetClusterId, selected, onToggle, showAllIneligible = true,
}: {
  state: V3State;
  anchor: ClusterAnchor | null;
  mode: 'create' | 'join';
  targetClusterId?: string | null;
  selected: string[];
  onToggle: (nodeId: string, checked: boolean) => void;
  showAllIneligible?: boolean;
}) {
  const factoryNodes = state.nodes.filter((n) => n.factoryId && (!state.factory || n.factoryId === state.factory.id));
  if (!factoryNodes.length) {
    return <div className="v3c-mini-empty">工厂池暂无节点，请先到 P02 登记并分配节点。</div>;
  }
  return (
    <div className="v3c-pick-list">
      {factoryNodes.map((n) => {
        const elig = clusterEligibility(state, n, anchor, mode, targetClusterId);
        const checked = selected.includes(n.id) && !elig.disabled;
        const occ = activeOccupancyForNode(state, n.id);
        return (
          <label key={n.id} className={`v3c-pick-row ${elig.disabled ? 'disabled' : ''} ${checked ? 'selected' : ''}`}>
            <input
              type="checkbox"
              checked={checked}
              disabled={elig.disabled}
              onChange={(e) => onToggle(n.id, e.target.checked)}
              data-testid={`cluster-pick-${n.id}`}
            />
            <span className="v3c-pick-main">
              <span className="v3c-pick-name">{n.name}</span>
              <span className="v3c-pick-meta">{n.chipLabel} · {n.cards} 卡 · {n.ip}</span>
              {elig.disabled && <span className="v3c-pick-reason v3-text-warn" data-testid={`cluster-pick-reason-${n.id}`}>{elig.reason}</span>}
              {!elig.disabled && elig.warning && <span className="v3c-pick-reason v3-text-warn">{elig.warning}</span>}
              {!elig.disabled && occ && <span className="v3c-pick-reason v3-text-warn">已被产线 {occ.lineId} 占用</span>}
            </span>
            <span className="v3c-pick-tags">
              {n.clusterId && <Tag tone="ghost">集群 {n.clusterId}</Tag>}
              {n.groupId && <Tag tone="ghost">组 {n.groupId}</Tag>}
            </span>
          </label>
        );
      })}
      {!showAllIneligible && null}
    </div>
  );
}

export interface CreateClusterModalProps {
  open: boolean;
  onClose: () => void;
  state: V3State;
  seedNodeIds: string[];
  notify: NotifyFn;
  navigate: NavigateFn;
  actions: Record<string, (payload?: any) => ActionResult<any>>;
  allowJoin?: boolean;
  onCreated?: (clusterId: string) => void;
}

export function CreateClusterModal({
  open, onClose, state, seedNodeIds, notify, navigate, actions, allowJoin = false, onCreated,
}: CreateClusterModalProps) {
  const [mode, setMode] = React.useState<'create' | 'join'>('create');
  const [joinClusterId, setJoinClusterId] = React.useState('');
  const [selected, setSelected] = React.useState<string[]>([]);
  const [name, setName] = React.useState('');
  const [envTemplate, setEnvTemplate] = React.useState('');
  const [autoInit, setAutoInit] = React.useState(true);
  const [error, setError] = React.useState('');
  const [createdId, setCreatedId] = React.useState('');
  const [createdMsg, setCreatedMsg] = React.useState('');
  const [initialized, setInitialized] = React.useState(true);
  const { locked, run } = useActionLock();

  const clusterOptions = state.clusters.filter((c) => c.status !== 'destroyed');

  React.useEffect(() => {
    if (!open) return;
    setMode('create');
    setJoinClusterId(clusterOptions[0]?.id || '');
    setCreatedId('');
    setCreatedMsg('');
    setError('');
    setName('');
    setEnvTemplate('');
    setAutoInit(true);
    // 预选时按第一个节点型号过滤，异构节点不进入新建集群的已选列表
    const nodes = seedNodeIds
      .map((id) => state.nodes.find((n) => n.id === id))
      .filter((n): n is NodeRecord => !!n);
    const picked: string[] = [];
    let seedAnchor: ClusterAnchor | null = null;
    for (const n of nodes) {
      const a: ClusterAnchor = seedAnchor || { vendor: n.vendor, model: n.model, chipLabel: n.chipLabel };
      const elig = clusterEligibility(state, n, a, 'create');
      if (elig.disabled) continue;
      picked.push(n.id);
      seedAnchor = a;
    }
    setSelected(picked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const joinCluster: Cluster | null = mode === 'join'
    ? clusterOptions.find((c) => c.id === joinClusterId) || null
    : null;
  const joinAnchor: ClusterAnchor | null = joinCluster
    ? { vendor: joinCluster.vendor, model: joinCluster.model, chipLabel: joinCluster.chipLabel }
    : null;

  const anchor: ClusterAnchor | null = mode === 'join'
    ? joinAnchor
    : (() => {
      const first = selected.map((id) => state.nodes.find((n) => n.id === id)).find((n): n is NodeRecord => !!n);
      return first ? { vendor: first.vendor, model: first.model, chipLabel: first.chipLabel } : null;
    })();

  const filterForJoin = (ids: string[], target: Cluster | null): string[] => {
    if (!target) return [];
    const a: ClusterAnchor = { vendor: target.vendor, model: target.model, chipLabel: target.chipLabel };
    return ids.filter((id) => {
      const n = state.nodes.find((x) => x.id === id);
      if (!n) return false;
      return !clusterEligibility(state, n, a, 'join', target.id).disabled;
    });
  };

  const switchMode = (next: 'create' | 'join') => {
    setError('');
    setMode(next);
    if (next === 'join') {
      const target = clusterOptions.find((c) => c.id === joinClusterId) || clusterOptions[0] || null;
      if (target) {
        setJoinClusterId(target.id);
        setSelected((prev) => filterForJoin(prev, target));
      } else {
        setSelected([]);
      }
    }
  };

  const changeJoinCluster = (cid: string) => {
    setError('');
    setJoinClusterId(cid);
    setSelected((prev) => filterForJoin(prev, clusterOptions.find((c) => c.id === cid) || null));
  };

  const handleToggle = (nodeId: string, checked: boolean) => {
    setError('');
    if (checked) {
      setSelected((prev) => (prev.includes(nodeId) ? prev : [...prev, nodeId]));
    } else {
      setSelected((prev) => prev.filter((id) => id !== nodeId));
    }
  };

  const submit = () => {
    setError('');
    if (!selected.length) {
      setError(mode === 'join' ? '请至少选择一台同厂同型号、未占用且未入群节点' : '请至少选择一台同厂同型号节点加入集群');
      return;
    }
    if (mode === 'join') {
      if (!joinCluster) {
        setError('请选择要加入的已有集群；若暂无集群请切换为“新建集群”');
        return;
      }
      const res = actions.addClusterMembers({ clusterId: joinCluster.id, nodeIds: selected });
      if (!res.ok) {
        const msg = res.error || '加入集群失败';
        setError(msg);
        notify(msg, 'err');
        return;
      }
      setCreatedId(joinCluster.id);
      setInitialized(false);
      setCreatedMsg(`已将 ${selected.length} 台节点加入集群 ${joinCluster.id}（${joinCluster.name}），节点状态为“入群未分组”，可在 P05 整机入组。`);
      notify(`已将 ${selected.length} 台节点加入集群 ${joinCluster.id}`, 'ok');
      onCreated?.(joinCluster.id);
      return;
    }
    const res = actions.createCluster({
      name: name.trim() || undefined,
      nodeIds: selected,
      envTemplate: envTemplate.trim() || undefined,
      autoInit,
    });
    if (!res.ok) {
      const msg = res.error || '创建集群失败';
      setError(msg);
      notify(msg, 'err');
      return;
    }
    const cluster = res.data as Cluster;
    setCreatedId(cluster.id);
    setInitialized(cluster.status === 'ready');
    setCreatedMsg(`集群 ${cluster.id} 已创建${cluster.status === 'ready' ? '并初始化就绪' : `（${labelStatus(cluster.status)}）`}；成员节点已从“可用未入群”转为集群成员，P03 归属已更新。`);
    notify(`已创建集群 ${cluster.id}（${cluster.status === 'ready' ? '初始化就绪' : labelStatus(cluster.status)}），节点归属已更新`, 'ok');
    onCreated?.(cluster.id);
  };

  return (
    <Modal
      open={open}
      onClose={() => { setError(''); setCreatedId(''); setCreatedMsg(''); onClose(); }}
      title={allowJoin && mode === 'join' ? '将所选节点加入已有计算集群' : '用所选节点新建计算集群'}
      width={720}
      testId="modal-create-cluster-pool"
      footer={createdId ? (
        <>
          <button className="v3-btn ghost" onClick={() => { setCreatedId(''); setCreatedMsg(''); onClose(); }}>留在此页</button>
          <button className="v3-btn primary" onClick={() => navigate(`/compute/clusters?id=${createdId}`)}>查看集群 P04</button>
          <button className="v3-btn primary" onClick={() => navigate('/compute/groups')}>前往资源组 P05</button>
        </>
      ) : (
        <>
          <button className="v3-btn ghost" onClick={onClose} disabled={locked}>取消</button>
          <button className="v3-btn primary" data-testid="btn-confirm-create-cluster" onClick={() => run(submit)} disabled={locked}>
            {locked ? '提交中…' : mode === 'join' ? `加入集群（${selected.length} 台）` : autoInit ? '创建并初始化集群' : '创建集群'}
          </button>
        </>
      )}
    >
      {createdId ? (
        <div>
          <div className="v3-alert ok">
            <Icon name="check" size={16} />
            <div>{createdMsg || `集群 ${createdId} 已就绪，节点归属已更新。`}</div>
          </div>
          <div className="v3-help">下一步：前往 P04 查看成员/任务，或前往 P05 基于就绪集群创建资源组（整机入组）。</div>
        </div>
      ) : (
        <>
          {allowJoin && (
            <div className="v3c-mode-switch v3-mb-12">
              <button
                type="button"
                className={`v3-btn sm ${mode === 'create' ? 'primary' : 'ghost'}`}
                data-testid="btn-cluster-mode-create"
                onClick={() => switchMode('create')}
              >
                新建集群
              </button>
              <button
                type="button"
                className={`v3-btn sm ${mode === 'join' ? 'primary' : 'ghost'}`}
                data-testid="btn-cluster-mode-join"
                onClick={() => switchMode('join')}
              >
                加入已有集群
              </button>
            </div>
          )}
          {mode === 'join' ? (
            <>
              <div className="v3-alert info">
                <Icon name="info" size={16} />
                <div>仅同厂同型号、未占用且未入群（或未在其他集群）的节点可加入已有集群；节点加入后状态为“入群未分组”。异构/已占用/已在集群的节点将置灰并说明原因。</div>
              </div>
              {clusterOptions.length === 0 ? (
                <div className="v3-callout warn v3c-soft-warn">
                  <Icon name="alert-triangle" size={16} />
                  <span>暂无可加入的集群，请切换为“新建集群”创建首个集群。</span>
                </div>
              ) : (
                <div className="v3-field">
                  <label className="v3-label" htmlFor="p03-join-cluster">目标集群<span className="req">*</span></label>
                  <select
                    id="p03-join-cluster"
                    className="v3-select"
                    value={joinClusterId}
                    onChange={(e) => changeJoinCluster(e.target.value)}
                    data-testid="select-join-cluster"
                  >
                    {clusterOptions.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.id} · {c.name} · {c.chipLabel} · {labelStatus(c.status)}
                      </option>
                    ))}
                  </select>
                  {joinCluster && (
                    <span className="v3-help">
                      目标集群 {joinCluster.id} 型号：{joinCluster.chipLabel}（{joinCluster.vendor} {joinCluster.model}）；当前成员 {state.nodes.filter((n) => n.clusterId === joinCluster.id).length} 台。
                    </span>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              <div className="v3-alert info">
                <Icon name="info" size={16} />
                <div>同集群须同厂同型号；已占用、健康异常或已在集群中的节点不可加入。先勾选一台节点确定集群型号，其他型号将置灰并说明原因。</div>
              </div>
              <div className="v3-form-grid">
                <div className="v3-field">
                  <label className="v3-label" htmlFor="p03-cluster-name">集群名称</label>
                  <input id="p03-cluster-name" className="v3-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="留空则按型号自动命名（如 NVIDIA 推理集群）" />
                  <span className="v3-help">ID 按型号自动生成：H800 → K-NV，910B → K-AS。</span>
                </div>
                <div className="v3-field">
                  <label className="v3-label" htmlFor="p03-cluster-env">环境模板</label>
                  <input
                    id="p03-cluster-env"
                    className="v3-input"
                    value={envTemplate}
                    onChange={(e) => setEnvTemplate(e.target.value)}
                    placeholder={anchor ? `默认：${defaultEnvTemplate(anchor.vendor)}` : '默认按所选型号填充模拟环境'}
                  />
                  <span className="v3-help">模拟环境，不连接真实集群。</span>
                </div>
              </div>
            </>
          )}
          <div className="v3-mt-12">
            <div className="v3-flex-between v3-mb-8">
              <div className="v3-section-title v3-mb-4">
                {mode === 'join' ? '可加入节点（同厂同型号）' : '可加入节点（同厂同型号）'}
              </div>
              <div className="v3-flex v3-wrap">
                {anchor ? <Tag tone="info">目标型号：{anchor.chipLabel}</Tag> : <Tag tone="warn">尚未选定型号</Tag>}
                <Tag tone="ghost">已选 {selected.length} 台 / {selected.reduce((a, id) => a + (state.nodes.find((n) => n.id === id)?.cards || 0), 0)} 卡</Tag>
              </div>
            </div>
            <ClusterNodePicker
              state={state}
              anchor={anchor}
              mode={mode}
              targetClusterId={joinCluster?.id}
              selected={selected}
              onToggle={handleToggle}
            />
            {mode === 'create' && anchor && state.nodes.some((n) => n.factoryId === state.factory?.id && !n.clusterId && (n.vendor !== anchor.vendor || n.model !== anchor.model)) && (
              <div className="v3-help v3-mt-8">异构节点已置灰：同集群节点的厂商及型号必须一致，可先为另一型号单独创建集群（如 K-AS）。</div>
            )}
          </div>
          {mode === 'create' && (
            <label className="v3-checkbox-row v3-mt-12">
              <input type="checkbox" checked={autoInit} onChange={(e) => setAutoInit(e.target.checked)} />
              <span>创建后立即模拟初始化（环境准备 → 加入节点 → 健康检查），默认直接就绪</span>
            </label>
          )}
          {error && (
            <div className="v3-alert err" data-testid="cluster-pool-error">
              <Icon name="alert-triangle" size={16} />
              <div>{error}</div>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
