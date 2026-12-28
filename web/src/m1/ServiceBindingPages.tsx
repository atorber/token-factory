// D-track 页面（Token 服务·服务接入 / 产线选址与联合验收 / 端点技术视图）。
// 归属 D：本文件只新增页面组件，不改 web/src/nav.ts、App.tsx。接线需求见
// backend/acceptance/d/WIRING.md（前端路由接线清单）：集成/B 在 nav.ts 增加
// 「service-bindings」「line-placement」「endpoint-tech」三个 tab，并在 App.tsx
// switch 中挂这三个组件。
//
// 浅色风格沿用 styles.css 变量；权限字段裁剪用 PageProps.can(...) 决定写按钮是否
// 渲染；模拟环境标识用 M1Tag(mock)。组件复用 m1/client 与 common 的读写钩子，
// 只调用 D 阶段后端 /api/v2/... 冻结路径。
import React, { useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, Field, KpiCard, Modal, StatusTag } from '../components/ui';
import { genIdempotencyKey } from '../api';
import { m1Write, errText } from './client';
import { usePagedList, useM1Write, M1Head, M1Tag, EmptyBox, ErrorBox, writeRouted } from './common';

/* ==================== 类型（与后端 D 契约一致） ==================== */

interface BindingRow {
  id: string;
  serviceId: string;
  lineRevisionId: string;
  endpointId: string;
  policyVersion: string;
  weight: number;
  status: string;
  revision: number;
  supplyId?: string;
  bottleneckId?: string;
  publishedCount?: number;
  totalWeight?: number;
}

interface PlacementRow {
  id: string;
  lineRevisionId: string;
  clusterId: string;
  placementVersion: number;
  acceptanceRef?: string;
  revision: number;
  assignments?: { resourceGroupId: string; clusterGroupId: string; role: string }[];
  exclusions?: { resourceGroupId: string; reason: string; detail: string }[];
}

interface EndpointRow {
  id: string;
  lineId: string;
  lineRevisionId: string;
  url: string;
  protocol: string;
  status: string;
  revision: number;
}

const BINDING_STATE: Record<string, string> = {
  pending_verify: '待验证', available: '已发布', draining: '摘流中', offline: '离线',
};

/* ==================== 服务接入 /services/bindings ==================== */

export function ServiceBindingPage({ notify, can }: PageProps) {
  const bindings = usePagedList<BindingRow>('/api/v2/service-bindings');
  const write = useM1Write();
  const [form, setForm] = useState({ serviceId: '', lineRevisionId: '', endpointId: '', weight: '10', reason: '' });
  const set = (p: Partial<typeof form>) => setForm(f => ({ ...f, ...p }));
  const canManage = can?.('binding.manage') ?? false;

  const create = async () => {
    if (!form.serviceId.trim() || !form.lineRevisionId.trim() || !form.endpointId.trim() || !form.reason.trim()) {
      notify('服务、产线版本、端点与原因必填', 'warn');
      return;
    }
    await write.run(async (key) => {
      const res = await writeRouted<BindingRow>('/api/v2/service-bindings', {
        serviceId: form.serviceId.trim(), lineRevisionId: form.lineRevisionId.trim(),
        endpointId: form.endpointId.trim(), policyVersion: 'p1', weight: Number(form.weight) || 0,
        reason: form.reason.trim(),
      }, { slot: { get: () => key } }, notify);
      if (res) { bindings.reload(); setForm(f => ({ ...f, reason: '' })); }
    });
  };

  const transition = async (b: BindingRow, op: 'probe' | 'publish' | 'drain' | 'rollback', healthy?: boolean) => {
    await write.run(async (key) => {
      const body = op === 'probe' ? { healthy: !!healthy, reason: healthy ? '健康复检通过' : '健康检查失败' } : {};
      const res = await writeRouted<BindingRow>(`/api/v2/service-bindings/${b.id}/${op}`, body,
        { slot: { get: () => key }, ifMatch: b.revision }, notify, () => bindings.reload());
      if (res) bindings.reload();
    });
  };

  const items = bindings.items ?? [];
  const published = items.filter(b => b.status === 'available' && b.weight > 0);
  const clusters = new Set(published.map(b => b.supplyId?.split(':')[0]).filter(s => !!s));

  return (
    <div>
      <M1Head title="服务接入" desc="服务 → 产线端点绑定、发布与健康摘流（网关只接已发布端点）"
        actions={canManage ? <button className="btn pri" disabled={write.busy} onClick={create}>新增绑定</button> : undefined} />
      <div className="kpis">
        <KpiCard label="绑定总数" value={items.length} />
        <KpiCard label="已发布端点" value={`${published.length} / ${items.length}`} />
        <KpiCard label="集群分布" value={clusters.size || 0} extra={<span className="sub">跨集群同服务</span>} />
        <KpiCard label="发布权重合计" value={published.reduce((s, b) => s + b.weight, 0)} />
      </div>
      <div className="mb12"><M1Tag kind="mock" text="模拟环境" /> <M1Tag kind="info" text="稳定供给去重" /></div>

      {canManage && (
        <Card title="新增服务绑定" className="mb12">
          <div className="grid2">
            <Field label="服务标识"><input className="inp w-full" value={form.serviceId} onChange={e => set({ serviceId: e.target.value })} placeholder="svc-…" /></Field>
            <Field label="产线版本"><input className="inp w-full" value={form.lineRevisionId} onChange={e => set({ lineRevisionId: e.target.value })} placeholder="rev-…" /></Field>
            <Field label="端点"><input className="inp w-full" value={form.endpointId} onChange={e => set({ endpointId: e.target.value })} placeholder="ep-…" /></Field>
            <Field label="灰度权重"><input className="inp w-full" type="number" value={form.weight} onChange={e => set({ weight: e.target.value })} /></Field>
          </div>
          <Field label="接入原因（审计必填）"><input className="inp w-full" value={form.reason} onChange={e => set({ reason: e.target.value })} /></Field>
        </Card>
      )}

      <ErrorBox err={bindings.err} retry onRetry={bindings.reload} />
      {bindings.loading && items.length === 0 ? <div className="empty">正在读取…</div> :
        items.length === 0 ? <EmptyBox icon="🔌" title="暂无服务绑定" desc="创建绑定并发布后，网关方可将流量接入" /> : (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>服务</th><th>端点</th><th>稳定供给</th><th>权重 / 状态</th><th>操作</th></tr></thead>
              <tbody>
                {items.map(b => (
                  <tr key={b.id}>
                    <td className="mono">{b.serviceId}</td>
                    <td className="mono">{b.endpointId}</td>
                    <td className="mono">{b.supplyId || '—'}</td>
                    <td>{b.weight} · <StatusTag status={BINDING_STATE[b.status] || b.status} />{b.weight === 0 && b.status === 'available' ? <span className="sub">（权重 0 不接新请求）</span> : null}</td>
                    <td>
                      {canManage && (<>
                        <button className="btn sm" disabled={write.busy} onClick={() => transition(b, 'probe', true)}>探活</button>{' '}
                        <button className="btn sm" disabled={write.busy} onClick={() => transition(b, 'publish')}>发布</button>{' '}
                        <button className="btn sm" disabled={write.busy} onClick={() => transition(b, 'drain')}>摘流</button>{' '}
                        <button className="btn sm warn" disabled={write.busy} onClick={() => transition(b, 'rollback')}>回退</button>
                      </>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {bindings.hasMore && <button className="btn" onClick={bindings.loadMore} disabled={bindings.loading}>加载更多</button>}
    </div>
  );
}

/* ==================== 产线选址与联合验收 ==================== */

export function LinePlacementPage({ notify, can }: PageProps) {
  const placements = usePagedList<PlacementRow>('/api/v2/line-placements');
  const write = useM1Write();
  const [form, setForm] = useState({ lineRevisionId: '', clusterId: '', deviceIds: '', reason: '' });
  const [preview, setPreview] = useState<{ assignments: { resourceGroupId: string; clusterGroupId: string; role: string }[]; exclusions: { resourceGroupId: string; reason: string; detail: string }[] } | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const canManage = can?.('placement.manage') ?? false;
  const set = (p: Partial<typeof form>) => setForm(f => ({ ...f, ...p }));

  const create = async () => {
    if (!form.lineRevisionId.trim() || !form.clusterId.trim() || !form.reason.trim()) { notify('产线版本、集群与原因必填', 'warn'); return; }
    await write.run(async (key) => {
      const res = await writeRouted<PlacementRow>('/api/v2/line-placements', {
        lineRevisionId: form.lineRevisionId.trim(), clusterId: form.clusterId.trim(),
        placementVersion: 1, deviceIds: form.deviceIds.split(',').map(s => s.trim()).filter(Boolean),
        reason: form.reason.trim(),
      }, { slot: { get: () => key } }, notify);
      if (res) { placements.reload(); setForm(f => ({ ...f, reason: '' })); }
    });
  };

  const accept = async (p: PlacementRow) => {
    await write.run(async (key) => {
      const res = await writeRouted<PlacementRow>(`/api/v2/line-placements/${p.id}/accept`,
        { acceptanceRef: `qa-${Date.now()}`, reason: '联合验收通过' }, { slot: { get: () => key }, ifMatch: p.revision }, notify, () => placements.reload());
      if (res) placements.reload();
    });
  };

  const previewGuard = async () => {
    try {
      const res = await m1Write<{ assignments: { resourceGroupId: string; clusterGroupId: string; role: string }[]; exclusions: { resourceGroupId: string; reason: string; detail: string }[] }>(
        '/api/v2/line-placements/preview', {
          lineRevisionId: form.lineRevisionId.trim() || 'rev-1', tenant: 't-me',
          groups: [{ resourceGroupId: 'rg-full', clusterGroupId: 'cg-a', role: 'full', cardsPerReplica: 8, replicas: 1 }],
          machines: [{ nodeId: 'n1', cardsPerNode: 8, freeCards: 4 }, { nodeId: 'n2', cardsPerNode: 8, freeCards: 8 }],
        }, { idempotencyKey: genIdempotencyKey() });
      setPreview(res);
      setPreviewOpen(true);
    } catch (e) {
      notify(errText(e), 'err');
    }
  };

  const items = placements.items ?? [];
  return (
    <div>
      <M1Head title="产线选址与联合验收" desc="产线版本限定单集群；跨集群迁移 = 新版本 + 切流 + 排空旧版（D-14）"
        actions={canManage ? (<><button className="btn" onClick={previewGuard}>V21-11 卡位预览</button>{' '}<button className="btn pri" disabled={write.busy} onClick={create}>新建选址</button></>) : undefined} />
      <div className="mb12"><M1Tag kind="mock" text="模拟环境" /></div>
      {canManage && (
        <Card title="新建选址" className="mb12">
          <div className="grid2">
            <Field label="产线版本"><input className="inp w-full" value={form.lineRevisionId} onChange={e => set({ lineRevisionId: e.target.value })} placeholder="rev-…" /></Field>
            <Field label="目标集群"><input className="inp w-full" value={form.clusterId} onChange={e => set({ clusterId: e.target.value })} placeholder="cluster-…" /></Field>
          </div>
          <Field label="设备（逗号分隔，可选）"><input className="inp w-full" value={form.deviceIds} onChange={e => set({ deviceIds: e.target.value })} /></Field>
          <Field label="选址原因（审计必填）"><input className="inp w-full" value={form.reason} onChange={e => set({ reason: e.target.value })} /></Field>
        </Card>
      )}
      <ErrorBox err={placements.err} retry onRetry={placements.reload} />
      {placements.loading && items.length === 0 ? <div className="empty">正在读取…</div> :
        items.length === 0 ? <EmptyBox icon="🏭" title="暂无选址记录" desc="为产线版本选择目标集群并完成联合验收" /> : (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>产线版本</th><th>集群</th><th>分配版本</th><th>验收</th><th>操作</th></tr></thead>
              <tbody>
                {items.map(p => (
                  <tr key={p.id}>
                    <td className="mono">{p.lineRevisionId}</td>
                    <td className="mono">{p.clusterId}</td>
                    <td>{p.placementVersion}</td>
                    <td>{p.acceptanceRef ? <M1Tag kind="fresh" text="已验收" /> : <M1Tag kind="missing" text="未验收" />}</td>
                    <td>{canManage && !p.acceptanceRef ? <button className="btn sm" disabled={write.busy} onClick={() => accept(p)}>联合验收</button> : <span className="sub">已验收</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {placements.hasMore && <button className="btn" onClick={placements.loadMore} disabled={placements.loading}>加载更多</button>}

      <Modal open={previewOpen} title="V21-11 卡位预览（只读）" onClose={() => setPreviewOpen(false)}>
        {preview && (<>
          <div className="sub mb8">建议分配</div>
          {preview.assignments.map(a => <div key={a.resourceGroupId} className="cell-main mb8">{a.resourceGroupId} → {a.clusterGroupId}（{a.role}）</div>)}
          <div className="sub mb8">排除原因</div>
          {preview.exclusions.map(x => <div key={x.resourceGroupId + x.reason} className="alert warn mb8"><span className="ai">⛔</span><div><b>{x.resourceGroupId}</b>：{x.detail}</div></div>)}
        </>)}
      </Modal>
    </div>
  );
}

/* ==================== 端点技术视图 ==================== */

export function EndpointTechPage({ notify, can }: PageProps) {
  const endpoints = usePagedList<EndpointRow>('/api/v2/line-endpoints');
  const write = useM1Write();
  const canManage = can?.('placement.manage') ?? false;

  const withdraw = async (e: EndpointRow) => {
    await write.run(async (key) => {
      const res = await writeRouted<EndpointRow>(`/api/v2/line-endpoints/${e.id}/withdraw?reason=摘流`,
        {}, { slot: { get: () => key }, ifMatch: e.revision }, notify, () => endpoints.reload());
      if (res) endpoints.reload();
    });
  };

  const items = endpoints.items ?? [];
  return (
    <div>
      <M1Head title="端点技术视图" desc="已发布端点的技术地址、协议与摘流状态" />
      <div className="mb12"><M1Tag kind="mock" text="模拟环境" /></div>
      <ErrorBox err={endpoints.err} retry onRetry={endpoints.reload} />
      {endpoints.loading && items.length === 0 ? <div className="empty">正在读取…</div> :
        items.length === 0 ? <EmptyBox icon="🌐" title="暂无端点" desc="端点由产线部署命令产出并登记于此" /> : (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>端点</th><th>产线版本</th><th>地址</th><th>协议</th><th>状态</th><th>操作</th></tr></thead>
              <tbody>
                {items.map(e => (
                  <tr key={e.id}>
                    <td className="mono">{e.id}</td>
                    <td className="mono">{e.lineRevisionId}</td>
                    <td className="mono" style={{ maxWidth: 240, overflow: 'hidden', textOverflow: 'ellipsis' }}>{e.url || '—'}</td>
                    <td>{e.protocol}</td>
                    <td><StatusTag status={e.status} /></td>
                    <td>{canManage && e.status !== 'offline' ? <button className="btn sm warn" disabled={write.busy} onClick={() => withdraw(e)}>摘流</button> : <span className="sub">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      {endpoints.hasMore && <button className="btn" onClick={endpoints.loadMore} disabled={endpoints.loading}>加载更多</button>}
    </div>
  );
}