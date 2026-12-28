// M3 企业控制台入口：账户/用量/费用/账单入口（月结账单留 M4）、服务支持与错误可追踪提示。
import React, { useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, KpiCard } from '../components/ui';
import { m3List, buildQuery, errText } from './client';
import { M3Head, M4BoundaryNote, StreamFaultNote } from './common';

export function EntConsolePage({ go, notify }: PageProps) {
  const [lookupId, setLookupId] = useState('');
  const [supportStats, setSupportStats] = useState('');

  const entry: { title: string; desc: string; route: string; ic: string }[] = [
    { title: '账户', desc: '三渠道账户（开放平台余额/内部成本中心/企业月结信用）与账本流水', route: 'm3-account', ic: '🏦' },
    { title: '用量', desc: '按项目/请求/时段查用量（实测/估计/待核对挂账）', route: 'm3-usage', ic: '📉' },
    { title: '费用行', desc: 'pending/posted/reversed 费用行与冲正引用/尾差', route: 'm3-charge', ic: '🧾' },
    { title: '账单入口（M4）', desc: '企业月结账单生成/保底补差留 M4，此处不伪造数据', route: 'm3-reconcile', ic: '🧾' },
    { title: '套餐与额度抵扣', desc: '套餐抵扣（先套餐后阶梯）与 M2 Quota 额度', route: 'm3-package', ic: '🎁' },
    { title: '导出', desc: '用量/费用/账本导出（无密钥与正文，按权限）', route: 'm3-export', ic: '📤' },
  ];

  const track = async () => {
    if (!lookupId.trim()) { notify('请输入请求 ID 进行错误追踪', 'warn'); return; }
    // 服务支持：关联请求 ID 追踪错误（routing.trace）。
    try {
      const r = await m3List<any>(`/api/v2/requests/${encodeURIComponent(lookupId)}/trace`, { depth: 'attempts' });
      if (r && (r as any).request) { setSupportStats('已定位请求（可追踪尝试/用量/失败原因）'); }
      else setSupportStats('未找到该请求追踪记录（后端未接线或请求不存在）');
    } catch (e) { setSupportStats(errText(e)); }
  };

  return (
    <>
      <M3Head title="企业控制台（账户/用量/费用）" desc="账户、用量、费用、账单入口 · 服务支持与错误可追踪提示 · 复用 usage.read / billing.read / account.read（按企业租户范围）" />
      <M4BoundaryNote />

      <div className="kpi-grid mb16">
        <KpiCard label="入口" value={entry.length} unit="个" extra={<span className="up">账户/用量/费用/导出</span>} />
        <KpiCard label="可核对数据" value="M3 已交付" extra="账户余额/预占/扣款/流水" />
        <KpiCard label="月结账单" value="M4" extra="不伪造账单数据" />
      </div>

      <Card title="服务入口" className="mb16" noPad>
        <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 12, padding: 16 }}>
          {entry.map(e => (
            <button key={e.route} className="card" style={{ textAlign: 'left', padding: 14, cursor: 'pointer', border: '1px solid var(--line)' }} onClick={() => go(e.route)}>
              <div style={{ fontSize: 22 }}>{e.ic}</div>
              <div className="cell-main mt8">{e.title}</div>
              <div className="sub mt4">{e.desc}</div>
            </button>
          ))}
        </div>
      </Card>

      <Card title="服务支持 · 错误可追踪" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 320 }} placeholder="关联请求 ID（流式中断/失败重试）" value={lookupId} onChange={e => setLookupId(e.target.value)} />
          <button className="btn pri" onClick={track}>追踪</button>
        </div>
        {supportStats && <div className="sub mt8">{supportStats}</div>}
        <div className="sub mt8">流式中断显示请求 ID、已交付状态及核对入口；重试幂等（requestId/usageKey/businessKey 三重幂等，重放返回原响应、不重复扣费）。提交工单关联请求 ID、合同与时间。</div>
        <StreamFaultNote requestId={lookupId || undefined} />
      </Card>
    </>
  );
}