// 资源组管理 /compute/groups：集群/用途/隔离/机型/已分卡/部署占用/空闲/租约上限；
// 选卡、调配、冻结、排空、归档。切换集群清空选卡；冲突定位到设备与时窗。
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { safeGet, v21Write, friendlyError, newIdem } from './client';
import { ClusterGroup, Placement, AssignResult } from './types';
import {
  C21Head, C21Empty, C21Error, V21Tag, SimNote, purposeLabel, isolationLabel,
  stickyNameStyle, stickyActStyle, statusInfo, FilterDrawer, fmtTime,
} from './common';

const ACTIVE_PLACEMENT = new Set(['pending', 'occupied', 'deploying', 'running', 'releasing']);

interface GroupRows {
  group: ClusterGroup;
  members: string[];
  candidates: string[];
  placements: number;
}

function machineOf(group: ClusterGroup): string {
  for (const sel of group.selector || []) {
    if (sel.startsWith('machine:')) return sel.slice('machine:'.length);
  }
  return '—';
}

export function ComputeGroupsPage({ notify, can }: PageProps) {
  const canManage = !can || can('clusterGroup.manage');

  const [clusters, setClusters] = useState<{ id: string; name: string; clusterUid: string }[]>([]);
  const [placements, setPlacements] = useState<Placement[]>([]);
  const [rows, setRows] = useState<GroupRows[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [fCluster, setFCluster] = useState('');
  const [fStatus, setFStatus] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [managedId, setManagedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    const [g, cl, pl] = await Promise.all([
      safeGet<{ items: ClusterGroup[] }>('/api/v2/cluster-groups'),
      safeGet<{ items: { id: string; name: string; clusterUid: string }[] }>('/api/v2/compute-clusters'),
      safeGet<{ items: Placement[] }>('/api/v2/placements'),
    ]);
    if (!g.ok && g.status > 0) setErr('资源组未接线或当前无访问权限（' + g.status + '）');
    const groups = g.ok && Array.isArray(g.data?.items) ? g.data.items : [];
    const clusterList = cl.ok && Array.isArray(cl.data?.items) ? cl.data.items : [];
    const placementList = pl.ok && Array.isArray(pl.data?.items) ? pl.data.items : [];
    setClusters(clusterList);
    setPlacements(placementList);

    // 逐组读取已分卡与候选卡（组数量有限，垂直切片内并行拉取即可）。
    const devs = await Promise.all(groups.map(grp => safeGet<{ members: string[]; candidates: string[] }>(`/api/v2/cluster-groups/${grp.id}/devices`)));
    setRows(groups.map((grp, i) => {
      const d = devs[i];
      const pcount = placementList.filter(p => p.clusterGroupId === grp.id && ACTIVE_PLACEMENT.has(p.state)).length;
      return {
        group: grp,
        members: d.ok && Array.isArray(d.data?.members) ? d.data.members : [],
        candidates: d.ok && Array.isArray(d.data?.candidates) ? d.data.candidates : [],
        placements: pcount,
      };
    }));
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const clusterName = useMemo(() => {
    const m: Record<string, string> = {};
    for (const c of clusters) m[c.id] = c.name || c.clusterUid || c.id;
    return m;
  }, [clusters]);

  const filtered = useMemo(() => rows.filter(r => {
    if (q.trim() && !(`${r.group.name || ''} ${r.group.id || ''}`.toLowerCase().includes(q.trim().toLowerCase()))) return false;
    if (fCluster && r.group.clusterId !== fCluster) return false;
    if (fStatus && r.group.status !== fStatus) return false;
    return true;
  }), [rows, q, fCluster, fStatus]);

  const doAction = async (id: string, action: 'freeze' | 'drain' | 'archive', label: string) => {
    try {
      await v21Write(`/api/v2/cluster-groups/${id}/${action}`, {}, { idempotencyKey: newIdem() });
      notify(`${label}已提交`, 'ok');
      await load();
    } catch (e) { notify(friendlyError(e), 'err'); }
  };

  return (
    <div>
      <C21Head
        title="资源组管理"
        desc="在集群内按用途/隔离/机型选卡形成资源组；候选卡只由选择器产生，实际成员单独落账。"
        actions={
          <button type="button" className="btn pri" disabled={!canManage} onClick={() => setCreateOpen(true)}
            title={canManage ? '' : '需要 clusterGroup.manage 权限'}>新建资源组</button>
        }
      />

      <div className="toolbar">
        <input className="inp" style={{ minWidth: 220 }} placeholder="搜索资源组 / 名称" value={q} onChange={e => setQ(e.target.value)} aria-label="搜索资源组" />
        <span className="sp" />
        <button type="button" className="btn" onClick={() => setFilterOpen(true)}>筛选</button>
        <button type="button" className="btn" onClick={() => void load()}>刷新</button>
      </div>

      {err && <C21Error err={err} onRetry={() => void load()} />}

      <div className="card">
        <div className="card-b np">
          {loading ? <C21Empty title="正在加载…" />
            : filtered.length === 0 ? (
              <C21Empty
                title={err ? '资源组数据未接入' : '暂无资源组'}
                desc={err ? '后端 /cluster-groups 未接线，已降级为空态。' : '集群就绪后可新建资源组并选卡。'}
                action={!err ? <button type="button" className="btn" disabled={!canManage} onClick={() => setCreateOpen(true)}>新建资源组</button> : undefined}
              />
            ) : (
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th style={stickyNameStyle}>资源组</th>
                      <th>集群</th>
                      <th>用途</th>
                      <th>隔离</th>
                      <th>机型</th>
                      <th className="num">已分卡</th>
                      <th className="num">部署占用</th>
                      <th className="num">空闲</th>
                      <th className="num">租约上限</th>
                      <th>状态</th>
                      <th style={stickyActStyle}>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map(({ group: grp, members, candidates, placements: pc }) => (
                      <tr key={grp.id}>
                        <td style={stickyNameStyle}>{grp.name || '—'}<div className="sub">{grp.id}</div></td>
                        <td>{clusterName[grp.clusterId] || grp.clusterId || '—'}</td>
                        <td>{purposeLabel(grp.purpose)}</td>
                        <td>{isolationLabel(grp.isolation)}</td>
                        <td>{machineOf(grp)}</td>
                        <td className="num">{members.length}</td>
                        <td className="num">{pc}</td>
                        <td className="num">{Math.max(0, candidates.length - members.length)}</td>
                        <td className="num">{grp.quota || '—'}</td>
                        <td><V21Tag status={grp.status} /></td>
                        <td style={stickyActStyle}>
                          {canManage && grp.status !== 'archived' && (
                            <button type="button" className="link" onClick={() => setManagedId(grp.id)}>选卡/调配</button>
                          )}
                          {canManage && grp.status === 'available' && <button type="button" className="link" onClick={() => doAction(grp.id, 'freeze', '冻结')}>冻结</button>}
                          {canManage && (grp.status === 'available' || grp.status === 'frozen') && <button type="button" className="link" onClick={() => doAction(grp.id, 'drain', '排空')}>排空</button>}
                          {canManage && grp.status !== 'archived' && <button type="button" className="link danger" onClick={() => doAction(grp.id, 'archive', '归档')}>归档</button>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </div>
      </div>

      <FilterDrawer open={filterOpen} title="筛选" onClose={() => setFilterOpen(false)}
        onReset={() => { setFCluster(''); setFStatus(''); setQ(''); }}>
        <div className="sub mb8">集群</div>
        <select className="inp w-full" style={{ marginBottom: 12 }} value={fCluster} onChange={e => setFCluster(e.target.value)} aria-label="按集群筛选">
          <option value="">全部集群</option>
          {clusters.map(c => <option key={c.id} value={c.id}>{c.name || c.clusterUid || c.id}</option>)}
        </select>
        <div className="sub mb8">状态</div>
        <select className="inp w-full" value={fStatus} onChange={e => setFStatus(e.target.value)} aria-label="按状态筛选">
          <option value="">全部状态</option>
          {['draft', 'available', 'frozen', 'draining', 'archived'].map(s => <option key={s} value={s}>{statusInfo(s).label}</option>)}
        </select>
      </FilterDrawer>

      <CreateGroupModal open={createOpen} clusters={clusters} notify={notify} can={canManage}
        onClose={() => setCreateOpen(false)} onDone={() => { setCreateOpen(false); void load(); }} />
      {managedId && (
        <GroupManageDrawer groupId={managedId} clusterName={clusterName[rows.find(r => r.group.id === managedId)?.group.clusterId || ''] || '—'}
          notify={notify} can={canManage} onClose={() => setManagedId(null)} onDone={() => void load()} />
      )}
      <SimNote />
    </div>
  );
}

/* ==================== 新建资源组 ==================== */

function CreateGroupModal({ open, clusters, notify, can, onClose, onDone }: {
  open: boolean; clusters: { id: string; name: string; clusterUid: string }[];
  notify: PageProps['notify']; can: boolean; onClose: () => void; onDone: () => void;
}) {
  const [form, setForm] = useState({ clusterId: '', name: '', purpose: 'inference', isolation: 'shared', tenantRef: '', selector: '', quota: 0 });
  const [busy, setBusy] = useState(false);

  // 切换集群清空选择（选卡/选择器上下文随集群变化）。
  const setCluster = (clusterId: string) => setForm(f => ({ ...f, clusterId, selector: '' }));

  const submit = async () => {
    if (!form.clusterId || !form.name.trim()) { notify('集群与名称必填', 'warn'); return; }
    setBusy(true);
    try {
      await v21Write('/api/v2/cluster-groups', {
        clusterId: form.clusterId,
        name: form.name.trim(),
        purpose: form.purpose,
        isolation: form.isolation,
        tenantRef: form.tenantRef.trim() || undefined,
        selector: form.selector.split(',').map(s => s.trim()).filter(Boolean),
        quota: form.quota || 0,
      }, { idempotencyKey: newIdem() });
      notify('资源组已保存（草稿）', 'ok');
      setForm({ clusterId: '', name: '', purpose: 'inference', isolation: 'shared', tenantRef: '', selector: '', quota: 0 });
      onDone();
    } catch (e) { notify(friendlyError(e), 'err'); } finally { setBusy(false); }
  };

  if (!open) return null;
  return (
    <div className="mask" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-h"><span className="mt">新建资源组</span><button className="mx" onClick={onClose}>✕</button></div>
        <div className="modal-b">
          <div className="form-grid">
            <div><div className="sub mb8">所属集群</div>
              <select className="inp w-full" value={form.clusterId} onChange={e => setCluster(e.target.value)} aria-label="选择集群">
                <option value="">选择集群</option>
                {clusters.map(c => <option key={c.id} value={c.id}>{c.name || c.clusterUid || c.id}</option>)}
              </select>
            </div>
            <div><div className="sub mb8">组名</div><input className="inp w-full" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="如 推理-共享-A" /></div>
            <div><div className="sub mb8">用途</div>
              <select className="inp w-full" value={form.purpose} onChange={e => setForm({ ...form, purpose: e.target.value })}>
                {[['inference', '推理'], ['trial_rent', '试租'], ['control_plane', '控制面'], ['storage', '存储']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div><div className="sub mb8">隔离粒度</div>
              <select className="inp w-full" value={form.isolation} onChange={e => setForm({ ...form, isolation: e.target.value })}>
                {[['shared', '共享'], ['tenant', '专属'], ['exclusive', '专属部署']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div><div className="sub mb8">租户引用（专属时填写）</div><input className="inp w-full" value={form.tenantRef} onChange={e => setForm({ ...form, tenantRef: e.target.value })} placeholder="如 tenant-1" /></div>
            <div><div className="sub mb8">租约上限（卡数，0 为不设限）</div><input className="inp w-full" type="number" value={form.quota || ''} onChange={e => setForm({ ...form, quota: Number(e.target.value) || 0 })} /></div>
            <div style={{ gridColumn: '1 / -1' }}><div className="sub mb8">选卡选择器（node:xxx / machine:xxx / 设备ID，逗号分隔；切换集群已清空）</div>
              <input className="inp w-full" value={form.selector} onChange={e => setForm({ ...form, selector: e.target.value })} placeholder="machine:A100" />
            </div>
          </div>
        </div>
        <div className="modal-f">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn pri" disabled={busy || !can} onClick={submit}>{busy ? '提交中…' : '保存'}</button>
        </div>
      </div>
    </div>
  );
}

/* ==================== 组管理抽屉（选卡 / 调配） ==================== */

function GroupManageDrawer({ groupId, clusterName, notify, can, onClose, onDone }: {
  groupId: string; clusterName: string; notify: PageProps['notify']; can: boolean; onClose: () => void; onDone: () => void;
}) {
  const [group, setGroup] = useState<ClusterGroup | null>(null);
  const [members, setMembers] = useState<string[]>([]);
  const [candidates, setCandidates] = useState<string[]>([]);
  const [selectedCards, setSelectedCards] = useState<string[]>([]);
  const [selectedMembers, setSelectedMembers] = useState<string[]>([]);
  const [from, setFrom] = useState('2027-01-01T00:00:00Z');
  const [to, setTo] = useState('2027-12-31T00:00:00Z');
  const [results, setResults] = useState<AssignResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const [g, d] = await Promise.all([
      safeGet<ClusterGroup>(`/api/v2/cluster-groups/${groupId}`),
      safeGet<{ members: string[]; candidates: string[] }>(`/api/v2/cluster-groups/${groupId}/devices`),
    ]);
    if (g.ok && g.data) setGroup(g.data);
    if (d.ok && d.data) { setMembers(d.data.members || []); setCandidates(d.data.candidates || []); }
    setLoading(false);
  }, [groupId]);

  useEffect(() => { void load(); }, [load]);

  const toggle = (arr: string[], setArr: React.Dispatch<React.SetStateAction<string[]>>, id: string) =>
    setArr(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);

  const assign = async () => {
    if (!selectedCards.length) { notify('请先选择候选卡', 'warn'); return; }
    setBusy(true);
    try {
      const res = await v21Write<{ items: AssignResult[] }>(`/api/v2/cluster-groups/${groupId}/assign`,
        { deviceIds: selectedCards, from, to }, { idempotencyKey: newIdem() });
      setResults(res?.items || []);
      setSelectedCards([]);
      notify('已提交选卡分配', 'ok');
      await load();
    } catch (e) { notify(friendlyError(e), 'err'); } finally { setBusy(false); }
  };

  const unassign = async () => {
    if (!selectedMembers.length) { notify('请先选择要移出的卡', 'warn'); return; }
    setBusy(true);
    try {
      const res = await v21Write<{ items: AssignResult[] }>(`/api/v2/cluster-groups/${groupId}/unassign`,
        { deviceIds: selectedMembers }, { idempotencyKey: newIdem() });
      setResults(res?.items || []);
      setSelectedMembers([]);
      notify('已提交移卡', 'ok');
      await load();
    } catch (e) { notify(friendlyError(e), 'err'); } finally { setBusy(false); }
  };

  return (
    <div className="drawer-mask" onClick={onClose}>
      <aside className="drawer" onClick={e => e.stopPropagation()}>
        <div className="drawer-h">
          <span className="mt">选卡 / 调配</span>
          <button type="button" className="mx" onClick={onClose}>✕</button>
        </div>
        <div className="drawer-b">
          {loading ? <C21Empty title="正在加载…" /> : !group ? (
            <C21Empty title="资源组未接入" desc="后端 /cluster-groups/{id} 未接线，已降级为空态。" />
          ) : (
            <>
              <div className="sub" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 12px', fontSize: 13, marginBottom: 16 }}>
                <span>组名</span><span>{group.name || '—'}</span>
                <span>集群</span><span>{clusterName}</span>
                <span>用途 / 隔离</span><span>{purposeLabel(group.purpose)} / {isolationLabel(group.isolation)}</span>
                <span>状态</span><V21Tag status={group.status} />
                <span>租约上限</span><span>{group.quota || '—'}</span>
              </div>

              {results && results.length > 0 && (
                <div className="card mb12" style={{ borderColor: 'var(--warn)' }}>
                  <div className="card-h"><span className="ct">分配结果</span></div>
                  <div className="card-b">
                    {results.map(r => (
                      <div key={r.deviceId} className="sub" style={{ marginBottom: 6 }}>
                        <span className={`tag ${r.ok ? 'ok' : 'err'}`} style={{ marginRight: 8 }}><i className="dot" />{r.ok ? '成功' : '冲突'}</span>
                        设备 {r.deviceId}
                        {!r.ok && r.reason ? `：${r.reason}${r.from && r.to ? `（时窗 ${fmtTime(r.from)} → ${fmtTime(r.to)}）` : ''}` : (r.from && r.to ? `（时窗 ${fmtTime(r.from)} → ${fmtTime(r.to)}）` : '')}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="card mb12">
                <div className="card-h"><span className="ct">已分卡（{members.length}）</span></div>
                <div className="card-b">
                  {members.length ? (
                    <div>
                      <div className="flex-c" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                        {members.map(d => (
                          <button key={d} type="button" className={`btn ${selectedMembers.includes(d) ? 'pri' : ''}`} style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => toggle(selectedMembers, setSelectedMembers, d)}>{d}</button>
                        ))}
                      </div>
                      <button type="button" className="btn" disabled={!can || !selectedMembers.length || busy} onClick={unassign}>移出所选卡（调配）</button>
                    </div>
                  ) : <C21Empty title="暂无已分卡" desc="从下方候选卡选卡分配。" />}
                </div>
              </div>

              <div className="card mb12">
                <div className="card-h"><span className="ct">候选卡（{candidates.length}）</span></div>
                <div className="card-b">
                  {candidates.length ? (
                    <div>
                      <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr', marginBottom: 8 }}>
                        <div><div className="sub mb4">生效起</div><input className="inp w-full" value={from} onChange={e => setFrom(e.target.value)} /></div>
                        <div><div className="sub mb4">生效止</div><input className="inp w-full" value={to} onChange={e => setTo(e.target.value)} /></div>
                      </div>
                      <div className="flex-c" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                        {candidates.map(d => (
                          <button key={d} type="button" className={`btn ${selectedCards.includes(d) ? 'pri' : ''}`} style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => toggle(selectedCards, setSelectedCards, d)}>{d}</button>
                        ))}
                      </div>
                      <button type="button" className="btn pri" disabled={!can || !selectedCards.length || busy} onClick={assign}>选卡分配</button>
                    </div>
                  ) : <C21Empty title="无可选候选卡" desc="候选卡由选择器在集群就绪后产生。" />}
                </div>
              </div>
            </>
          )}
        </div>
        <div className="drawer-f">
          <button type="button" className="btn" onClick={() => { onClose(); onDone(); }}>关闭</button>
        </div>
      </aside>
    </div>
  );
}