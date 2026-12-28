// 集群管理 /compute/clusters：列表（版本/成员/就绪率/网络/风险）与详情
// （拓扑/节点/组件/组/产线/事件）；建群/扩缩/升级/排空/注销/预览影响/漂移检测。
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { v21Write, safeGet, friendlyError, newIdem } from './client';
import {
  ComputeCluster, ClusterGroup, ClusterDetail, ImpactPreview,
} from './types';
import {
  C21Head, C21Empty, C21Error, V21Tag, RoleTag, SimNote, fmtTime,
  stickyNameStyle, stickyActStyle, statusInfo, FilterDrawer,
} from './common';

const GATES: { key: keyof ComputeCluster; label: string }[] = [
  { key: 'networkOk', label: '网络' },
  { key: 'dnsOk', label: 'DNS' },
  { key: 'imageOk', label: '镜像' },
  { key: 'storageOk', label: '存储' },
  { key: 'timeSyncOk', label: '时钟同步' },
  { key: 'devicePluginOk', label: '设备插件' },
  { key: 'schedProbeOk', label: '调度探测' },
];

function gatePass(c: ComputeCluster): number {
  let n = 0;
  for (const g of GATES) if (c[g.key] === true) n++;
  return n;
}

function gateFailures(c: ComputeCluster): string[] {
  const out: string[] = [];
  for (const g of GATES) if (c[g.key] === false) out.push(g.label);
  return out;
}

function riskChips(c: ComputeCluster): string[] {
  const out: string[] = [];
  if (c.drift && c.drift.differences?.length) out.push(`漂移 ${c.drift.differences.length}`);
  if (c.skippedNodes?.length) out.push(`跳过 ${c.skippedNodes.length}`);
  for (const f of gateFailures(c)) out.push(`${f}未过`);
  if (c.faults?.length) out.push(...c.faults);
  return out;
}

export function ComputeClustersPage({ notify, can }: PageProps) {
  const canManage = !can || can('cluster.manage');
  const canReconcile = !can || can('cluster.reconcile');

  const [items, setItems] = useState<ComputeCluster[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const [fStatus, setFStatus] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    const r = await safeGet<{ items: ComputeCluster[] }>('/api/v2/compute-clusters');
    if (r.ok) setItems(Array.isArray(r.data?.items) ? r.data.items : []);
    else if (r.status > 0) setErr('集群列表未接线或当前无访问权限（' + r.status + '）');
    else setErr(friendlyError(new Error('network')));
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const filtered = useMemo(() => items.filter((c) => {
    if (q.trim() && !(`${c.name || ''} ${c.clusterUid || ''} ${c.id || ''}`.toLowerCase().includes(q.trim().toLowerCase()))) return false;
    if (fStatus && c.status !== fStatus) return false;
    return true;
  }), [items, q, fStatus]);

  const closeDetail = () => { setSelectedId(null); void load(); };

  return (
    <div>
      <C21Head
        title="集群管理"
        desc="管理计算集群生命周期：建群、扩缩、升级、排空与注销；就绪门禁通过后才可承载资源组与部署。"
        actions={
          <button type="button" className="btn pri" disabled={!canManage} onClick={() => setCreateOpen(true)}
            title={canManage ? '' : '需要 cluster.manage 权限'}>建群</button>
        }
      />

      {selectedId ? (
        <ClusterDetailView
          clusterId={selectedId}
          back={closeDetail}
          notify={notify}
          canManage={canManage}
          canReconcile={canReconcile}
        />
      ) : (
        <>
          <div className="toolbar">
            <input className="inp" style={{ minWidth: 220 }} placeholder="搜索集群名称 / UID" value={q} onChange={e => setQ(e.target.value)} aria-label="搜索集群" />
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
                    title={err ? '集群数据未接入' : '暂无集群'}
                    desc={err ? '后端 /compute-clusters 未接线，已降级为空态。' : '可点击右上角「建群」创建首个集群。'}
                    action={!err ? <button type="button" className="btn" disabled={!canManage} onClick={() => setCreateOpen(true)}>建群</button> : undefined}
                  />
                ) : (
                  <div className="tbl-wrap">
                    <table className="tbl">
                      <thead>
                        <tr>
                          <th style={stickyNameStyle}>集群</th>
                          <th>版本</th>
                          <th className="num">成员</th>
                          <th className="num">就绪率</th>
                          <th>卡型分布</th>
                          <th>网络</th>
                          <th>风险</th>
                          <th>状态</th>
                          <th style={stickyActStyle}>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filtered.map((c) => {
                          const pass = gatePass(c);
                          const risks = riskChips(c);
                          return (
                            <tr key={c.id}>
                              <td style={{ ...stickyNameStyle, cursor: 'pointer' }} onClick={() => setSelectedId(c.id)}>
                                <div>{c.name || '—'}</div>
                                <div className="sub">{c.clusterUid || c.id}</div>
                              </td>
                              <td>{c.k8sVersion || '—'}</td>
                              <td className="num">{c.nodeRefs?.length ?? '—'}</td>
                              <td className="num">{c.nodeRefs ? `${Math.round((pass / GATES.length) * 100)}%` : '—'}</td>
                              <td>—</td>
                              <td>{c.networkRef || '—'}</td>
                              <td>{risks.length ? risks.map(r => <span key={r} className="tag warn" style={{ marginRight: 4 }}>{r}</span>) : <span className="sub">—</span>}</td>
                              <td><V21Tag status={c.status} /></td>
                              <td style={stickyActStyle}>
                                <button type="button" className="link" onClick={() => setSelectedId(c.id)}>详情</button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
            </div>
          </div>
          <SimNote />
        </>
      )}

      <FilterDrawer open={filterOpen} title="筛选" onClose={() => setFilterOpen(false)}
        onReset={() => { setFStatus(''); setQ(''); }}>
        <div className="sub mb8">集群状态</div>
        <select className="inp w-full" value={fStatus} onChange={e => setFStatus(e.target.value)} aria-label="按状态筛选">
          <option value="">全部状态</option>
          {['planning', 'building', 'ready', 'degraded', 'draining', 'retired'].map(s => (
            <option key={s} value={s}>{statusInfo(s).label}</option>
          ))}
        </select>
      </FilterDrawer>

      <CreateClusterModal open={createOpen} onClose={() => setCreateOpen(false)} notify={notify} can={canManage} onDone={() => { setCreateOpen(false); void load(); }} />
    </div>
  );
}

/* ==================== 集群详情 ==================== */

function ClusterDetailView({
  clusterId, back, notify, canManage, canReconcile,
}: {
  clusterId: string;
  back: () => void;
  notify: PageProps['notify'];
  canManage: boolean;
  canReconcile: boolean;
}) {
  const [detail, setDetail] = useState<ClusterDetail | null>(null);
  const [groups, setGroups] = useState<ClusterGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [drainNode, setDrainNode] = useState<string | null>(null);
  const [joinOpen, setJoinOpen] = useState(false);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [impactOpen, setImpactOpen] = useState(false);
  const [retiring, setRetiring] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setErr('');
    const [d, g] = await Promise.all([
      safeGet<ClusterDetail>(`/api/v2/compute-clusters/${clusterId}`),
      safeGet<{ items: ClusterGroup[] }>('/api/v2/cluster-groups'),
    ]);
    if (d.ok && d.data) setDetail({ cluster: d.data.cluster, members: Array.isArray(d.data.members) ? d.data.members : [] });
    else if (d.status > 0) setErr('集群详情未接线或当前无访问权限（' + d.status + '）');
    if (g.ok) setGroups((g.data?.items || []).filter(x => x.clusterId === clusterId));
    setLoading(false);
  }, [clusterId]);

  useEffect(() => { void load(); }, [load]);

  const c = detail?.cluster || null;
  const members = detail?.members || [];

  const controlMembers = members.filter(m => m.role === 'control');
  const workerMembers = members.filter(m => m.role !== 'control');

  const doDrain = async (nodeId: string) => {
    try {
      await v21Write(`/api/v2/compute-clusters/${clusterId}/drain`, { nodeId }, { idempotencyKey: newIdem() });
      notify('已提交节点排空', 'ok');
      setDrainNode(null);
      void load();
    } catch (e) { notify(friendlyError(e), 'err'); }
  };

  const doLeave = async (nodeId: string) => {
    try {
      await v21Write(`/api/v2/compute-clusters/${clusterId}/leave`, { nodeId }, { idempotencyKey: newIdem() });
      notify('已提交节点退群', 'ok');
      void load();
    } catch (e) { notify(friendlyError(e), 'err'); }
  };

  const doRetire = async () => {
    setRetiring(true);
    try {
      await v21Write(`/api/v2/compute-clusters/${clusterId}/retire`, {}, { idempotencyKey: newIdem() });
      notify('集群已注销', 'ok');
      back();
    } catch (e) { notify(friendlyError(e), 'err'); } finally { setRetiring(false); }
  };

  const doReconcile = async () => {
    try {
      await v21Write(`/api/v2/compute-clusters/${clusterId}/reconcile`, {}, { idempotencyKey: newIdem() });
      notify('已触发核对', 'ok');
      void load();
    } catch (e) { notify(friendlyError(e), 'err'); }
  };

  return (
    <div>
      <div className="toolbar" style={{ marginBottom: 12 }}>
        <button type="button" className="btn" onClick={back}>← 返回列表</button>
        <span className="sp" />
        <button type="button" className="btn" disabled={!canReconcile} onClick={doReconcile}>核对</button>
        <button type="button" className="btn" disabled={!canManage} onClick={() => setImpactOpen(true)}>预览影响</button>
        <button type="button" className="btn" disabled={!canManage} onClick={() => setUpgradeOpen(true)}>升级</button>
        <button type="button" className="btn" disabled={!canManage} onClick={() => setJoinOpen(true)}>扩缩</button>
        <button type="button" className="btn danger" disabled={!canManage || retiring} onClick={doRetire}>{retiring ? '注销中…' : '注销集群'}</button>
      </div>

      {err && <C21Error err={err} onRetry={() => void load()} />}
      {loading ? <C21Empty title="正在加载…" /> : !c ? (
        <C21Empty title="集群详情未接入" desc={err || '后端 /compute-clusters/{id} 未接线，已降级为空态。'} />
      ) : (
        <>
          <div className="grid2" style={{ gap: 12, alignItems: 'stretch' }}>
            <div className="card">
              <div className="card-h"><span className="ct">集群信息</span></div>
              <div className="card-b">
                <div className="flex-c" style={{ gap: 8, marginBottom: 12 }}>
                  <span className="cell-main">{c.name || '—'}</span>
                  <V21Tag status={c.status} />
                </div>
                <div className="sub" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 12px', fontSize: 13 }}>
                  <span>集群 UID</span><span>{c.clusterUid || '—'}</span>
                  <span>K8s 版本</span><span>{c.k8sVersion || '—'}</span>
                  <span>网络引用</span><span>{c.networkRef || '—'}</span>
                  <span>Pod/Service CIDR</span><span>{c.podCidr || '—'} / {c.serviceCidr || '—'}</span>
                  <span>更新</span><span>{fmtTime(c.updatedAt)}</span>
                </div>
              </div>
            </div>
            <div className="card">
              <div className="card-h"><span className="ct">就绪门禁（组件）</span></div>
              <div className="card-b">
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 8 }}>
                  {GATES.map(g => {
                    const okVal = c[g.key] === true;
                    const isSet = c[g.key] === true || c[g.key] === false;
                    return (
                      <div key={g.key} className="flex-c" style={{ gap: 8 }}>
                        <span className="sub" style={{ flex: 1 }}>{g.label}</span>
                        <span className={`tag ${!isSet ? 'ghost' : okVal ? 'ok' : 'warn'}`}>
                          <i className="dot" />{!isSet ? '—' : okVal ? '通过' : '未过'}
                        </span>
                      </div>
                    );
                  })}
                </div>
                {(c.faults?.length || c.skippedNodes?.length) ? (
                  <div className="sub" style={{ marginTop: 12 }}>故障：{(c.faults || []).join('、') || '—'}{c.skippedNodes?.length ? `；跳过节点：${c.skippedNodes.join('、')}` : ''}</div>
                ) : null}
              </div>
            </div>
          </div>

          <div className="grid2" style={{ gap: 12, marginTop: 12 }}>
            {/* 拓扑 */}
            <div className="card">
              <div className="card-h"><span className="ct">拓扑</span><span className="cd">控制面 / 工作节点</span></div>
              <div className="card-b">
                {controlMembers.length ? (
                  <div style={{ marginBottom: 8 }}>
                    <span className="sub">控制面（{controlMembers.length}）</span>
                    <div className="flex-c" style={{ flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                      {controlMembers.map(m => <span key={m.id} className="tag info">{m.nodeId || '—'}</span>)}
                    </div>
                  </div>
                ) : null}
                <div>
                  <span className="sub">工作节点（{workerMembers.length}）</span>
                  <div className="flex-c" style={{ flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                    {workerMembers.map(m => <span key={m.id} className="tag ghost">{m.nodeId || '—'} ×{m.cards?.length ?? 0}卡</span>)}
                  </div>
                </div>
                {!members.length && <C21Empty title="暂无成员" desc="集群成员加入后在此展示拓扑。" />}
              </div>
            </div>

            {/* 节点（成员） */}
            <div className="card">
              <div className="card-h"><span className="ct">节点（成员）</span></div>
              <div className="card-b np">
                {members.length ? (
                  <div className="tbl-wrap">
                    <table className="tbl">
                      <thead>
                        <tr>
                          <th style={stickyNameStyle}>节点</th>
                          <th>角色</th>
                          <th>状态</th>
                          <th className="num">卡 / 缺卡</th>
                          <th>就绪</th>
                          <th style={stickyActStyle}>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {members.map(m => (
                          <tr key={m.id}>
                            <td style={stickyNameStyle}>{m.nodeId || '—'}<div className="sub">{m.observedUid || m.id}</div></td>
                            <td><RoleTag role={m.role} /></td>
                            <td><V21Tag status={m.state} /></td>
                            <td className="num">{m.cards?.length ?? '—'} / {m.missingCards?.length ? m.missingCards.length : 0}</td>
                            <td><span className={`tag ${m.ready ? 'ok' : 'ghost'}`}><i className="dot" />{m.ready ? '就绪' : '未就绪'}</span></td>
                            <td style={stickyActStyle}>
                              {canManage && m.state !== 'draining' && <button type="button" className="link" onClick={() => setDrainNode(m.nodeId)}>排空</button>}
                              {canManage && m.state !== 'leaving' && <button type="button" className="link" onClick={() => doLeave(m.nodeId)}>退群</button>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : <C21Empty title="暂无节点" desc="扩缩加入节点后在此展示成员明细。" />}
              </div>
            </div>
          </div>

          {/* 资源组 */}
          <div className="card" style={{ marginTop: 12 }}>
            <div className="card-h"><span className="ct">资源组</span><span className="cd">同集群下的资源组</span></div>
            <div className="card-b np">
              {groups.length ? (
                <div className="tbl-wrap">
                  <table className="tbl">
                    <thead><tr><th style={stickyNameStyle}>名称</th><th>用途</th><th>隔离</th><th className="num">配额</th><th>状态</th></tr></thead>
                    <tbody>
                      {groups.map(g => (
                        <tr key={g.id}>
                          <td style={stickyNameStyle}>{g.name || '—'}<div className="sub">{g.id}</div></td>
                          <td>{g.purpose || '—'}</td>
                          <td>{g.isolation || '—'}</td>
                          <td className="num">{g.quota || '—'}</td>
                          <td><V21Tag status={g.status} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <C21Empty title="暂无资源组" desc="资源组在「资源组管理」页创建后在此联动展示。" />}
            </div>
          </div>

          {/* 产线 */}
          <div className="card" style={{ marginTop: 12 }}>
            <div className="card-h"><span className="ct">产线</span><span className="cd">产线版本集群选址</span></div>
            <div className="card-b">
              <C21Empty title="暂无产线" desc="产线选址映射（LinePlacementExt）待 D/E 集成后在此联动展示。" />
            </div>
          </div>

          {/* 事件 */}
          <div className="card" style={{ marginTop: 12 }}>
            <div className="card-h"><span className="ct">事件</span><span className="cd">漂移与生命周期</span></div>
            <div className="card-b">
              {c.drift?.differences?.length ? (
                <div>
                  <div className="sub mb8">漂移快照（{fmtTime(c.drift.observedAt)}）</div>
                  <div className="tbl-wrap">
                    <table className="tbl">
                      <thead><tr><th>节点</th><th>类型</th><th>期望</th><th>实际</th></tr></thead>
                      <tbody>
                        {c.drift.differences.map((d, i) => (
                          <tr key={i}><td>{d.nodeId}</td><td>{d.kind === 'member' ? '成员' : '设备'}</td><td>{d.expected}</td><td>{d.observed}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : <C21Empty title="暂无事件" desc="漂移检测或生命周期变更后在此展示。" />}
            </div>
          </div>

          <SimNote />
        </>
      )}

      {/* 节点排空确认 */}
      {drainNode && (
        <div className="mask" onClick={() => setDrainNode(null)}>
          <div className="modal sm" onClick={e => e.stopPropagation()}>
            <div className="modal-h"><span className="mt">排空节点</span><button className="mx" onClick={() => setDrainNode(null)}>✕</button></div>
            <div className="modal-b">
              <div className="cell-main mb8">{drainNode}</div>
              <div className="sub">排空将停止向该节点新增调度并引导既有负载迁移；正在排空/待核对的集群会阻断升级。</div>
            </div>
            <div className="modal-f">
              <button className="btn" onClick={() => setDrainNode(null)}>取消</button>
              <button className="btn danger" onClick={() => doDrain(drainNode)}>确认排空</button>
            </div>
          </div>
        </div>
      )}

      <JoinLeaveModal open={joinOpen} clusterId={clusterId} notify={notify} onClose={() => setJoinOpen(false)} onDone={load} />
      <UpgradeModal open={upgradeOpen} clusterId={clusterId} notify={notify} onClose={() => setUpgradeOpen(false)} onDone={load} />
      <ImpactModal open={impactOpen} clusterId={clusterId} notify={notify} onClose={() => setImpactOpen(false)} />
    </div>
  );
}

/* ==================== 建群 ==================== */

function CreateClusterModal({ open, onClose, notify, can, onDone }: {
  open: boolean; onClose: () => void; notify: PageProps['notify']; can: boolean; onDone: () => void;
}) {
  const [form, setForm] = useState({ name: '', k8sVersion: '', controlNodeIds: '', workerNodeIds: '', podCidr: '', serviceCidr: '' });
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!form.name.trim() || !form.controlNodeIds.trim()) { notify('集群名与控制节点必填', 'warn'); return; }
    setBusy(true);
    try {
      await v21Write('/api/v2/compute-clusters', {
        name: form.name.trim(),
        k8sVersion: form.k8sVersion.trim() || undefined,
        podCidr: form.podCidr.trim() || undefined,
        serviceCidr: form.serviceCidr.trim() || undefined,
        controlNodeIds: form.controlNodeIds.split(',').map(s => s.trim()).filter(Boolean),
        workerNodeIds: form.workerNodeIds.split(',').map(s => s.trim()).filter(Boolean),
      }, { idempotencyKey: newIdem() });
      notify('建群已提交（未就绪前不可分组）', 'ok');
      setForm({ name: '', k8sVersion: '', controlNodeIds: '', workerNodeIds: '', podCidr: '', serviceCidr: '' });
      onDone();
    } catch (e) { notify(friendlyError(e), 'err'); } finally { setBusy(false); }
  };

  if (!open) return null;
  return (
    <div className="mask" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-h"><span className="mt">建群</span><button className="mx" onClick={onClose}>✕</button></div>
        <div className="modal-b">
          <div className="form-grid">
            <div><div className="sub mb8">集群名称</div><input className="inp w-full" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="如 训练-A" /></div>
            <div><div className="sub mb8">K8s 版本</div><input className="inp w-full" value={form.k8sVersion} onChange={e => setForm({ ...form, k8sVersion: e.target.value })} placeholder="如 1.30" /></div>
            <div><div className="sub mb8">控制节点（逗号分隔）</div><input className="inp w-full" value={form.controlNodeIds} onChange={e => setForm({ ...form, controlNodeIds: e.target.value })} placeholder="如 node-c0,node-c1" /></div>
            <div><div className="sub mb8">工作节点（逗号分隔）</div><input className="inp w-full" value={form.workerNodeIds} onChange={e => setForm({ ...form, workerNodeIds: e.target.value })} placeholder="如 node-n1,node-n2" /></div>
            <div><div className="sub mb8">Pod CIDR（可选）</div><input className="inp w-full" value={form.podCidr} onChange={e => setForm({ ...form, podCidr: e.target.value })} /></div>
            <div><div className="sub mb8">Service CIDR（可选）</div><input className="inp w-full" value={form.serviceCidr} onChange={e => setForm({ ...form, serviceCidr: e.target.value })} /></div>
          </div>
        </div>
        <div className="modal-f">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn pri" disabled={busy || !can} onClick={submit}>{busy ? '提交中…' : '建群'}</button>
        </div>
      </div>
    </div>
  );
}

/* ==================== 扩缩（join / leave） 弹窗 ==================== */

function JoinLeaveModal({ open, clusterId, notify, onClose, onDone }: {
  open: boolean; clusterId: string; notify: PageProps['notify']; onClose: () => void; onDone: () => void;
}) {
  const [nodeIds, setNodeIds] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const ids = nodeIds.split(',').map(s => s.trim()).filter(Boolean);
    if (!ids.length) { notify('请填写要加入的节点', 'warn'); return; }
    setBusy(true);
    try {
      await v21Write(`/api/v2/compute-clusters/${clusterId}/join`, { nodeIds: ids }, { idempotencyKey: newIdem() });
      notify('已提交扩缩（加入节点）', 'ok');
      setNodeIds('');
      onDone();
      onClose();
    } catch (e) { notify(friendlyError(e), 'err'); } finally { setBusy(false); }
  };

  if (!open) return null;
  return (
    <div className="mask" onClick={onClose}>
      <div className="modal sm" onClick={e => e.stopPropagation()}>
        <div className="modal-h"><span className="mt">扩缩 · 加入节点</span><button className="mx" onClick={onClose}>✕</button></div>
        <div className="modal-b">
          <div className="sub mb8">节点 ID（逗号分隔）</div>
          <input className="inp w-full" value={nodeIds} onChange={e => setNodeIds(e.target.value)} placeholder="如 node-n3" />
          <div className="sub mt8">加入失败的节点会进入「跳过」并阻断就绪；退群/排空请在「节点」表逐节点操作。</div>
        </div>
        <div className="modal-f">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn pri" disabled={busy} onClick={submit}>{busy ? '提交中…' : '加入'}</button>
        </div>
      </div>
    </div>
  );
}

/* ==================== 升级 ==================== */

function UpgradeModal({ open, clusterId, notify, onClose, onDone }: {
  open: boolean; clusterId: string; notify: PageProps['notify']; onClose: () => void; onDone: () => void;
}) {
  const [version, setVersion] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!version.trim()) { notify('请填写目标版本', 'warn'); return; }
    setBusy(true);
    try {
      await v21Write(`/api/v2/compute-clusters/${clusterId}/upgrade`, { version: version.trim() }, { idempotencyKey: newIdem() });
      notify('已提交升级', 'ok');
      setVersion('');
      onDone();
      onClose();
    } catch (e) { notify(friendlyError(e), 'err'); } finally { setBusy(false); }
  };

  if (!open) return null;
  return (
    <div className="mask" onClick={onClose}>
      <div className="modal sm" onClick={e => e.stopPropagation()}>
        <div className="modal-h"><span className="mt">升级集群</span><button className="mx" onClick={onClose}>✕</button></div>
        <div className="modal-b">
          <div className="sub mb8">目标版本</div>
          <input className="inp w-full" value={version} onChange={e => setVersion(e.target.value)} placeholder="如 1.31" />
          <div className="sub mt8">存在成员排空/待核对时升级会被阻断。</div>
        </div>
        <div className="modal-f">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn pri" disabled={busy} onClick={submit}>{busy ? '提交中…' : '升级'}</button>
        </div>
      </div>
    </div>
  );
}

/* ==================== 预览影响 ==================== */

function ImpactModal({ open, clusterId, notify, onClose }: {
  open: boolean; clusterId: string; notify: PageProps['notify']; onClose: () => void;
}) {
  const [action, setAction] = useState('upgrade');
  const [preview, setPreview] = useState<ImpactPreview | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      const res = await v21Write<ImpactPreview>(`/api/v2/compute-clusters/${clusterId}/preview-impact`, { action }, { idempotencyKey: newIdem(), ifMatch: undefined });
      setPreview(res || null);
    } catch (e) { notify(friendlyError(e), 'err'); } finally { setBusy(false); }
  };

  if (!open) return null;
  return (
    <div className="mask" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-h"><span className="mt">预览影响</span><button className="mx" onClick={onClose}>✕</button></div>
        <div className="modal-b">
          <div className="flex-c gap8 mb12">
            <select className="inp" style={{ minWidth: 160 }} value={action} onChange={e => setAction(e.target.value)} aria-label="选择动作">
              {['upgrade', 'leave', 'retire'].map(a => <option key={a} value={a}>{a === 'upgrade' ? '升级' : a === 'leave' ? '退群' : '注销'}</option>)}
            </select>
            <button type="button" className="btn pri" disabled={busy} onClick={submit}>{busy ? '计算中…' : '计算影响'}</button>
          </div>

          {preview && (
            <div>
              <div className="flex-c gap8 mb12">
                <span className={`tag ${preview.safe ? 'ok' : 'err'}`}><i className="dot" />{preview.safe ? '可执行' : '不安全·会阻断'}</span>
                {preview.activePlacements > 0 && <span className="tag warn">活跃分配 {preview.activePlacements}</span>}
              </div>
              <div className="sub mb8">受影响节点（{preview.affectedNodes?.length ?? 0}）</div>
              <div className="mb8">{preview.affectedNodes?.length ? preview.affectedNodes.join('、') : '—'}</div>
              <div className="sub mb8">受影响端点 / 设备（{preview.affectedDevices?.length ?? 0}）</div>
              <div className="mb8" style={{ wordBreak: 'break-all' }}>{preview.affectedDevices?.length ? preview.affectedDevices.join('、') : '—'}</div>
              <div className="sub mb8">回退条件（阻断原因）</div>
              <ul style={{ paddingLeft: 18, fontSize: 13, lineHeight: 1.7, color: 'var(--t2)' }}>
                {preview.reasons?.length ? preview.reasons.map((r, i) => <li key={i}>{r}</li>) : <li>无阻断条件</li>}
              </ul>
              <div className="sub" style={{ marginTop: 8 }}>端点/供给缺口跨模块联动（D/E）未接线时此处仅展示集群侧影响。</div>
            </div>
          )}
        </div>
        <div className="modal-f"><button className="btn" onClick={onClose}>关闭</button></div>
      </div>
    </div>
  );
}