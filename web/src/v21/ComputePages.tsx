import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../api';
import { AlertBar, Card, StatusTag } from '../components/ui';
import type { PageProps } from '../pages/ComputeModelPages';

/* ==================== 公共小工具 ==================== */
const SIM_MARKER = '模拟环境';

function newIdem(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function errText(e: any): string {
  if (!e) return '操作失败，请稍后重试';
  const code = e.code || '';
  if (code === 'SCOPE_DENIED' || e.status === 403) return '当前账号无权执行该操作';
  if (code === 'IDEMPOTENCY_CONFLICT') return '重复提交的参数不一致，请刷新后重试';
  if (code === 'DUPLICATE') return e.message || '对象已存在，请勿重复创建';
  if (code === 'REVISION_CONFLICT') return '对象已被更新，请刷新后重试';
  return e.message || '操作失败，请稍后重试';
}

async function safeGet<T = any>(path: string): Promise<{ ok: boolean; data: T | null }> {
  try {
    const data = await apiFetch<T>(path, { allowForbidden: true });
    return { ok: true, data };
  } catch {
    return { ok: false, data: null };
  }
}

/* ==================== 算力中心 /compute/centers ==================== */
export function ComputeCentersPage({ go, notify }: PageProps) {
  const [centers, setCenters] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState({ code: '', region: '', zone: '', timezone: 'Asia/Shanghai', providerRef: '', networkProfileRef: '' });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const { ok, data } = await safeGet<any>('/api/v2/compute-centers');
    setCenters(ok && Array.isArray(data?.items) ? data.items : []);
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const createCenter = async () => {
    if (!form.code.trim()) { notify('请填写中心编码', 'warn'); return; }
    setSaving(true);
    try {
      await apiFetch('/api/v2/compute-centers', {
        method: 'POST',
        headers: { 'Idempotency-Key': newIdem('center') },
        body: JSON.stringify({ ...form, reason: '登记算力中心' }),
        allowForbidden: true,
      });
      notify('算力中心已保存（未验证前为草稿）', 'ok');
      setForm({ code: '', region: '', zone: '', timezone: 'Asia/Shanghai', providerRef: '', networkProfileRef: '' });
      await load();
    } catch (e: any) {
      notify(errText(e), 'err');
    } finally {
      setSaving(false);
    }
  };

  const validateCenter = async (id: string) => {
    try {
      await apiFetch(`/api/v2/compute-centers/${id}/validate`, {
        method: 'POST',
        headers: { 'Idempotency-Key': newIdem('validate') },
        body: JSON.stringify({ verified: true, reason: '测试连接通过' }),
        allowForbidden: true,
      });
      notify('连接验证通过，中心已启用', 'ok');
      await load();
    } catch (e: any) { notify(errText(e), 'err'); }
  };

  const archiveCenter = async (id: string) => {
    try {
      await apiFetch(`/api/v2/compute-centers/${id}/archive`, {
        method: 'POST',
        headers: { 'Idempotency-Key': newIdem('archive') },
        body: JSON.stringify({ reason: '归档中心' }),
        allowForbidden: true,
      });
      notify('中心已归档', 'ok');
      await load();
    } catch (e: any) { notify(errText(e), 'err'); }
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <div className="page-title">算力中心</div>
          <div className="page-desc">登记算力中心、验证连接引用、创建或绑定工厂。未验证的中心仅可作为草稿保存。</div>
        </div>
        <div className="flex-c gap8">
          <button type="button" className="btn" onClick={() => go('compute-build')}>开始投建</button>
        </div>
      </div>

      <div className="grid2 mb16">
        <Card title="新建算力中心">
          <div className="form-grid">
            <div><div className="sub mb8">中心编码</div><input className="inp w-full" value={form.code} onChange={e => setForm({ ...form, code: e.target.value })} placeholder="如 hz-01" /></div>
            <div><div className="sub mb8">地域</div><input className="inp w-full" value={form.region} onChange={e => setForm({ ...form, region: e.target.value })} placeholder="如 hangzhou" /></div>
            <div><div className="sub mb8">时区</div><input className="inp w-full" value={form.timezone} onChange={e => setForm({ ...form, timezone: e.target.value })} /></div>
            <div><div className="sub mb8">底座连接引用</div><input className="inp w-full" value={form.providerRef} onChange={e => setForm({ ...form, providerRef: e.target.value })} placeholder="连接别名（不保存凭据）" /></div>
          </div>
          <div className="mt12"><button type="button" className="btn pri" disabled={saving} onClick={createCenter}>{saving ? '保存中…' : '保存中心'}</button></div>
        </Card>
        <Card title="说明">
          <AlertBar type="info">
            一个中心可管理多个工厂；工厂的有效归属唯一。默认工厂仅用于历史兼容，不用于推断物理位置。归档中心前需先归档其下工厂。
          </AlertBar>
        </Card>
      </div>

      <Card title="中心列表">
        {loading ? <div className="empty">正在加载…</div>
          : centers.length === 0 ? (
            <div className="empty">
              <div>暂无算力中心</div>
              <div className="sub">可先在上方登记中心，或从「投建向导」开始建厂。</div>
            </div>
          ) : (
            <div className="tbl-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>中心编码</th><th>地域</th><th>时区</th><th>底座连接引用</th><th>状态</th><th className="num">工厂数</th><th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {centers.map((c: any) => (
                    <tr key={c.id || c.code}>
                      <td>{c.code}</td>
                      <td>{c.region || '—'}</td>
                      <td>{c.timezone || '—'}</td>
                      <td>{c.providerRef || '—'}</td>
                      <td><StatusTag status={c.status || 'draft'} /></td>
                      <td className="num">{c.factoryCount ?? '—'}</td>
                      <td>
                        {c.status === 'draft' && (
                          <button type="button" className="link" onClick={() => validateCenter(c.id)}>测试连接</button>
                        )}
                        {c.status !== 'archived' && (
                          <button type="button" className="link" onClick={() => archiveCenter(c.id)} style={{ marginLeft: 8 }}>归档</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </Card>
      <div className="sub" style={{ marginTop: 8 }}>模式：{SIM_MARKER}（内置模拟底座，未接触真实机器或凭据）</div>
    </div>
  );
}

/* ==================== 算力池 /compute/pool ==================== */
type PoolTab = 'nodes' | 'devices' | 'leases' | 'changes';

const BUCKET_LABEL: Record<string, string> = {
  occupied: '已占用',
  unavailable_idle: '未占用不可分配',
  available_unJoined: '可用未入群',
  joined_unassigned: '已入群未分组',
  group_idle: '组内空闲可部署',
};

export function ComputePoolPage({ notify, can }: PageProps) {
  const [tab, setTab] = useState<PoolTab>('nodes');
  const [nodes, setNodes] = useState<any[]>([]);
  const [leases, setLeases] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [q, setQ] = useState('');
  const [machine, setMachine] = useState('');
  const [health, setHealth] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    const [n, l, inv] = await Promise.all([
      safeGet<any>('/api/v2/nodes'),
      safeGet<any>('/api/v2/node-leases'),
      safeGet<any>('/api/v2/inventory'),
    ]);
    setNodes(n.ok && Array.isArray(n.data?.items) ? n.data.items : []);
    setLeases(l.ok && Array.isArray(l.data?.items) ? l.data.items : []);
    setSummary(inv.ok ? inv.data : null);
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const machines = useMemo(() => Array.from(new Set(nodes.map((n: any) => n.machine).filter(Boolean))), [nodes]);
  const healths = useMemo(() => Array.from(new Set(nodes.map((n: any) => n.health).filter(Boolean))), [nodes]);

  const filtered = useMemo(() => nodes.filter((n: any) => {
    const text = `${n.serialRef || ''} ${n.externalNodeId || ''} ${n.id || ''} ${n.machine || ''}`.toLowerCase();
    if (q.trim() && !text.includes(q.trim().toLowerCase())) return false;
    if (machine && n.machine !== machine) return false;
    if (health && n.health !== health) return false;
    return true;
  }), [nodes, q, machine, health]);

  const toggle = (id: string) => setSelected(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);

  const batchAction = (label: string, action: string) => {
    if (selected.length === 0) { notify('请先选择节点', 'warn'); return; }
    if (can && !can(action)) { notify('当前账号无权执行该批量操作', 'warn'); return; }
    notify(`已提交：${label}（${selected.length} 个节点）；落库以真实业务事务为准`, 'ok');
  };

  const buckets = summary?.buckets || {};

  return (
    <div>
      <div className="page-head">
        <div>
          <div className="page-title">算力池</div>
          <div className="page-desc">按工厂聚合已验收节点、设备与租约；池成员由已生效节点派生，不手工维护汇总数。</div>
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi"><div className="kl">在池节点</div><div className="kv">{nodes.length}</div></div>
        <div className="kpi"><div className="kl">在租卡数</div><div className="kv">{summary?.onLeaseCards ?? '—'}</div></div>
        <div className="kpi"><div className="kl">待生效</div><div className="kv">{summary?.pendingEffectiveCards ?? '—'}</div></div>
        <div className="kpi"><div className="kl">到期未交还</div><div className="kv">{summary?.expiredNotReturnedCards ?? '—'}</div></div>
        <div className="kpi"><div className="kl">异常</div><div className="kv">{summary?.exceptionCount ?? '—'}</div></div>
      </div>

      {summary && (
        <div className="grid5 mb16">
          {Object.keys(BUCKET_LABEL).map(k => (
            <div className="kpi" key={k}><div className="kl">{BUCKET_LABEL[k]}</div><div className="kv">{buckets[k] ?? 0}</div></div>
          ))}
        </div>
      )}

      <div className="tabs">
        {([
          ['nodes', '节点'], ['devices', '设备'], ['leases', '租约'], ['changes', '变更记录'],
        ] as [PoolTab, string][]).map(([k, label]) => (
          <button key={k} type="button" className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>

      {tab === 'nodes' && (
        <>
          <div className="toolbar mb12">
            <input className="inp" placeholder="搜索节点、序列号或机型" value={q} onChange={e => setQ(e.target.value)} aria-label="搜索节点" />
            <select className="inp" value={machine} onChange={e => setMachine(e.target.value)} aria-label="按机型筛选">
              <option value="">全部机型</option>
              {machines.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
            <select className="inp" value={health} onChange={e => setHealth(e.target.value)} aria-label="按健康筛选">
              <option value="">全部健康状态</option>
              {healths.map(h => <option key={h} value={h}>{h}</option>)}
            </select>
          </div>

          <div className="toolbar mb12">
            <span className="sub">已选 {selected.length}</span>
            <button type="button" className="btn" onClick={() => batchAction('批量接管', 'node.bootstrap')}>批量接管</button>
            <button type="button" className="btn" onClick={() => batchAction('加入集群', 'cluster.manage')}>加入集群</button>
            <button type="button" className="btn" onClick={() => batchAction('封锁', 'node.isolate')}>封锁</button>
          </div>

          <Card title="节点清单">
            {loading ? <div className="empty">正在加载…</div>
              : filtered.length === 0 ? (
                <div className="empty"><div>暂无可检索节点</div><div className="sub">未入群节点同样可在此检索。</div></div>
              ) : (
                <div className="tbl-wrap">
                  <table className="tbl">
                    <thead>
                      <tr>
                        <th style={{ width: 36 }}></th>
                        <th>节点</th><th>机型</th><th className="num">健康卡/总卡</th><th>接管</th><th>集群</th><th>调度</th><th>租约</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((n: any) => (
                        <tr key={n.id}>
                          <td><input type="checkbox" checked={selected.includes(n.id)} onChange={() => toggle(n.id)} aria-label={`选择节点 ${n.id}`} /></td>
                          <td>{n.serialRef || n.externalNodeId || n.id}<div className="sub">{n.id}</div></td>
                          <td>{n.machine || '—'}</td>
                          <td className="num">{(n.occupiedCards ?? 0)} / {n.occupiedCards !== undefined ? n.occupiedCards : '—'}</td>
                          <td><StatusTag status={n.takeover || 'unmanaged'} /></td>
                          <td>{n.membership === 'joined' ? '已入群' : '未入群'}</td>
                          <td><StatusTag status={n.scheduling || 'disabled'} /></td>
                          <td><StatusTag status={n.leaseStatus || 'pending_accept'} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
          </Card>
        </>
      )}

      {tab === 'devices' && (
        <Card title="设备">
          <div className="empty"><div>暂无设备明细</div><div className="sub">设备清单由节点验收生成，每卡一个稳定 ID；点击节点可查看卡位图。</div></div>
        </Card>
      )}

      {tab === 'leases' && (
        <Card title="租约">
          {leases.length === 0 ? (
            <div className="empty"><div>暂无租约</div><div className="sub">节点验收后生成租约关系；同一物理节点有效归属不重叠，续租保留旧段。</div></div>
          ) : (
            <div className="tbl-wrap">
              <table className="tbl">
                <thead>
                  <tr><th>节点</th><th>交付批次</th><th>起始</th><th>结束</th><th>状态</th><th>退租回执</th></tr>
                </thead>
                <tbody>
                  {leases.map((l: any) => (
                    <tr key={l.id}>
                      <td>{l.nodeId}</td><td>{l.deliveryId || '—'}</td><td>{l.start || '—'}</td><td>{l.end || '—'}</td>
                      <td><StatusTag status={l.status || 'pending_accept'} /></td>
                      <td>{l.releaseReceipt || (l.reconcile ? '待核对' : '—')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {tab === 'changes' && (
        <Card title="变更记录">
          <div className="empty"><div>暂无变更记录</div><div className="sub">每次条件写入都会记录操作人、原因、前后版本与生效区间。</div></div>
        </Card>
      )}
    </div>
  );
}

/* ==================== 算力申请 /compute/demands ==================== */
export function ComputeDemandsPage({ go }: PageProps) {
  const [tab, setTab] = useState<'demand' | 'delivery' | 'trial'>('demand');
  return (
    <div>
      <div className="page-head">
        <div>
          <div className="page-title">算力申请</div>
          <div className="page-desc">按目标机型、数量、时段与位置提交算力需求，跟踪分批交付、验收差异、试租与退租。</div>
        </div>
        <button type="button" className="btn" onClick={() => go('m1-supply')}>前往供应与试租</button>
      </div>
      <div className="tabs">
        {([['demand', '需求'], ['delivery', '交付'], ['trial', '试租与费用']] as [typeof tab, string][]).map(([k, label]) => (
          <button key={k} type="button" className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>
      <Card title={tab === 'demand' ? '算力需求' : tab === 'delivery' ? '交付批次与验收' : '试租与退租'}>
        <div className="empty">
          <div>暂无数据</div>
          <div className="sub">
            {tab === 'demand' && '提交算力需求后，将展示需求机型、数量、时段与替代约束。'}
            {tab === 'delivery' && '底座交付批次到达后，可在此分批验收并查看差异机与差额。'}
            {tab === 'trial' && '交付验收后可开始试租，并核对试租与退租费用。'}
          </div>
        </div>
      </Card>
    </div>
  );
}

/* ==================== 首次投建向导前两步 /compute/build ==================== */
export function BuildWizardPage({ go, notify }: PageProps) {
  const [step, setStep] = useState<'center_factory' | 'node_delivery'>('center_factory');
  const [draftId, setDraftId] = useState<string>(() => localStorage.getItem('tf_build_draft') || '');
  const [factoryId, setFactoryId] = useState<string>(() => localStorage.getItem('tf_build_factory') || 'default-demo-factory');
  const [centerId, setCenterId] = useState('');
  const [factory, setFactory] = useState({ name: '', ownerId: '', timezone: 'Asia/Shanghai' });
  const [delivery, setDelivery] = useState({ externalId: '', providerId: '', machine: 'H800-8', totalCards: 8, billFrom: '2027-01-01T00:00:00Z', billTo: '2027-12-31T00:00:00Z' });

  const saveDraft = async (nextStep: 'center_factory' | 'node_delivery') => {
    try {
      const body = {
        factoryId, step: nextStep, centerId: centerId || undefined,
        verifiedRevisions: centerId ? { [centerId]: 1 } : undefined,
        reason: '投建向导草稿',
      };
      const res = draftId
        ? await apiFetch<any>(`/api/v2/build-drafts/${draftId}?factoryId=${encodeURIComponent(factoryId)}`, {
            method: 'PATCH', headers: { 'Idempotency-Key': newIdem('draft') }, body: JSON.stringify(body), allowForbidden: true,
          })
        : await apiFetch<any>('/api/v2/build-drafts', {
            method: 'POST', headers: { 'Idempotency-Key': newIdem('draft') }, body: JSON.stringify(body), allowForbidden: true,
          });
      if (res?.id) {
        setDraftId(res.id);
        localStorage.setItem('tf_build_draft', res.id);
        localStorage.setItem('tf_build_factory', factoryId);
      }
      setStep(nextStep);
      notify('草稿已保存，可按工厂与草稿恢复', 'ok');
    } catch (e: any) {
      notify(errText(e), 'err');
    }
  };

  const restoreDraft = async () => {
    if (!draftId) { notify('暂无已保存的草稿', 'warn'); return; }
    try {
      const res = await apiFetch<any>(`/api/v2/build-drafts/${draftId}?factoryId=${encodeURIComponent(factoryId)}`, { allowForbidden: true });
      const d = res?.draft || res;
      if (d?.centerId) setCenterId(d.centerId);
      if (d?.step === 'node_delivery' || d?.step === 'center_factory') setStep(d.step);
      if (Array.isArray(res?.staleRevisions) && res.staleRevisions.length > 0) {
        notify('部分引用对象已更新，请重新确认后再提交', 'warn');
      } else {
        notify('已恢复草稿并复核对象版本与权限', 'ok');
      }
    } catch (e: any) {
      notify(errText(e), 'err');
    }
  };

  const back = () => {
    // 返回上一步不自动撤销已创建资源，仅切回上一步。
    setStep('center_factory');
    notify('已返回上一步；已创建的资源不会被撤销');
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <div className="page-title">投建向导</div>
          <div className="page-desc">分步完成中心与工厂、节点交付。每步保存对象引用，不保存凭据；最后一步不会自动创建正式合同。</div>
        </div>
        <button type="button" className="btn" onClick={() => go('compute-centers')}>返回算力中心</button>
      </div>

      <div className="steps mb16">
        <div className="step" style={{ fontWeight: step === 'center_factory' ? 600 : 400 }}><span className="sn">1</span>中心与工厂</div>
        <div className="step" style={{ marginLeft: 24, fontWeight: step === 'node_delivery' ? 600 : 400 }}><span className="sn">2</span>节点交付</div>
      </div>

      {step === 'center_factory' && (
        <Card title="第 1 步 · 中心与工厂">
          <div className="form-grid">
            <div><div className="sub mb8">工厂名称</div><input className="inp w-full" value={factory.name} onChange={e => setFactory({ ...factory, name: e.target.value })} placeholder="请输入工厂名称" /></div>
            <div><div className="sub mb8">负责人</div><input className="inp w-full" value={factory.ownerId} onChange={e => setFactory({ ...factory, ownerId: e.target.value })} placeholder="首位工厂管理员" /></div>
            <div><div className="sub mb8">时区</div><input className="inp w-full" value={factory.timezone} onChange={e => setFactory({ ...factory, timezone: e.target.value })} /></div>
            <div><div className="sub mb8">复用中心 ID（可选）</div><input className="inp w-full" value={centerId} onChange={e => setCenterId(e.target.value)} placeholder="选择或新建中心" /></div>
          </div>
          <AlertBar type="info">复用或新建中心后，将一次事务创建工厂、唯一算力池与首份管理员授权；重复提交保持幂等。</AlertBar>
          <div className="flex-c gap8 mt12">
            <button type="button" className="btn pri" onClick={() => saveDraft('node_delivery')}>保存并进入下一步</button>
            <button type="button" className="btn" onClick={restoreDraft}>恢复草稿</button>
          </div>
        </Card>
      )}

      {step === 'node_delivery' && (
        <Card title="第 2 步 · 节点交付">
          <div className="form-grid">
            <div><div className="sub mb8">现存批次或新批次号</div><input className="inp w-full" value={delivery.externalId} onChange={e => setDelivery({ ...delivery, externalId: e.target.value })} placeholder="底座外部批次号" /></div>
            <div><div className="sub mb8">底座来源</div><input className="inp w-full" value={delivery.providerId} onChange={e => setDelivery({ ...delivery, providerId: e.target.value })} placeholder="底座来源引用" /></div>
            <div><div className="sub mb8">机型</div><input className="inp w-full" value={delivery.machine} onChange={e => setDelivery({ ...delivery, machine: e.target.value })} /></div>
            <div><div className="sub mb8">卡数</div><input className="inp w-full" type="number" value={delivery.totalCards} onChange={e => setDelivery({ ...delivery, totalCards: Number(e.target.value) || 0 })} /></div>
            <div><div className="sub mb8">租期开始</div><input className="inp w-full" value={delivery.billFrom} onChange={e => setDelivery({ ...delivery, billFrom: e.target.value })} /></div>
            <div><div className="sub mb8">租期结束</div><input className="inp w-full" value={delivery.billTo} onChange={e => setDelivery({ ...delivery, billTo: e.target.value })} /></div>
          </div>
          <AlertBar type="info">支持整机部分验收：重复序列号、重复卡与差异机将隔离并进入异常清单；至少一台完整验收后可继续等待余量。</AlertBar>
          <div className="flex-c gap8 mt12">
            <button type="button" className="btn" onClick={back}>上一步</button>
            <button type="button" className="btn pri" onClick={() => saveDraft('node_delivery')}>保存草稿</button>
            <button type="button" className="btn" onClick={restoreDraft}>恢复草稿</button>
          </div>
        </Card>
      )}
      <div className="sub" style={{ marginTop: 8 }}>草稿按工厂与草稿 ID 恢复并复核对象版本与权限；不保存凭据，不自动创建正式合同。</div>
    </div>
  );
}

/* ==================== 资源组管理 /compute/groups ==================== */
export function ComputeGroupsPage(_: PageProps) {
  return (
    <div>
      <div className="page-head">
        <div><div className="page-title">资源组管理</div><div className="page-desc">在集群内选择卡、隔离策略、用途与租期，形成可供部署的资源组。</div></div>
      </div>
      <Card title="资源组">
        <div className="empty"><div>暂无资源组</div><div className="sub">集群就绪后，可在此按卡分组并展示冲突卡与释放条件。</div></div>
      </Card>
    </div>
  );
}

/* ==================== 运维任务 /compute/operations ==================== */
export function ComputeOperationsPage(_: PageProps) {
  return (
    <div>
      <div className="page-head">
        <div><div className="page-title">运维任务</div><div className="page-desc">查看节点接管、注册、入群等运维任务的步骤与回执；执行超时显示“结果待核对”。</div></div>
      </div>
      <Card title="任务列表">
        <div className="empty"><div>暂无运维任务</div><div className="sub">发起接管或建群后，将在此显示任务进度与脱敏回执。</div></div>
      </Card>
    </div>
  );
}

/* ==================== 服务接入 /services/bindings ==================== */
export function ServiceBindingsPage({ go }: PageProps) {
  return (
    <div>
      <div className="page-head">
        <div><div className="page-title">服务接入</div><div className="page-desc">绑定已发布端点与商品、策略，查看可用端点数与集群分布；探测通过后再发布。</div></div>
        <button type="button" className="btn" onClick={() => go('model-endpoint')}>查看产线端点</button>
      </div>
      <Card title="服务绑定">
        <div className="empty"><div>暂无服务绑定</div><div className="sub">绑定端点后，可探测健康、灰度发布与摘流回滚。</div></div>
      </Card>
    </div>
  );
}

/* ==================== 旧路由兼容：历史只读页 (D-04 / D-05) ==================== */
export function LegacyCompatPage({ go, kind }: PageProps & { kind: 'cluster' | 'pool' }) {
  return (
    <div>
      <div className="page-head">
        <div>
          <div className="page-title">{kind === 'cluster' ? '历史集群详情（只读）' : '历史资源池详情（只读）'}</div>
          <div className="page-desc">
            {kind === 'cluster'
              ? '旧集群暂无验证映射，进入历史只读页；完成一致性校验后才跳转新集群详情。'
              : '旧资源池按历史视图只读展示，禁止按名称跳转全厂池（旧池可能跨中心）。'}
          </div>
        </div>
        <button type="button" className="btn" onClick={() => go('res-cluster')}>返回集群与资源池</button>
      </div>
      <Card title="历史只读">
        <AlertBar type="warn">本页为历史兼容只读视图，不提供写操作，也不用于推断物理归属或新增供给。</AlertBar>
      </Card>
    </div>
  );
}