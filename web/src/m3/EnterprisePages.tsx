// 企业账户与用量入口：账户、用量、费用、对账入口与服务支持。
import React, { useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, KpiCard } from '../components/ui';
import { Icon } from '../components/Icon';
import { m3List, errText } from './client';
import { M3Head, M4BoundaryNote, StreamFaultNote } from './common';

export function EntConsolePage({ go, notify, can, canAccess }: PageProps) {
  const [lookupId, setLookupId] = useState('');
  const [supportStats, setSupportStats] = useState('');

  const entry: { title: string; desc: string; route: string; ic: string }[] = [
    { title: '商品市场', desc: '浏览、对比与采购标准化 Token 商品', route: 'ent-market', ic: 'shopping-cart' },
    { title: '我的订单', desc: '查看订单、支付开通与续费', route: 'ent-order', ic: 'file-text' },
    { title: 'API Key 管理', desc: '创建、重置与停用调用密钥', route: 'ent-key', ic: 'key' },
    { title: '用量分析', desc: '按模型、商品、项目、API Key、部门查看用量与预算', route: 'ent-usage', ic: 'bar-chart' },
    { title: '账单与充值', desc: '账单、费用明细、三方对账与账户充值', route: 'ent-bill', ic: 'receipt' },
    { title: '企业月结账单', desc: '月结账单、保底进度、应付与支付/开票记录', route: 'm4-ent-bill', ic: 'receipt' },
  ].filter(e => !canAccess || canAccess(e.route));

  const canTrack = !can || can('routing.trace');

  const track = async () => {
    if (!lookupId.trim()) { notify('请输入请求 ID 进行错误追踪', 'warn'); return; }
    // 服务支持：关联请求 ID 追踪错误（routing.trace）。
    try {
      const r = await m3List<any>(`/api/v2/requests/${encodeURIComponent(lookupId)}/trace`, { depth: 'attempts' }, { allowForbidden: true });
      if (r && (r as any).request) { setSupportStats('已定位请求（可追踪尝试/用量/失败原因）'); }
      else setSupportStats('未找到该请求追踪记录，请核对请求 ID');
    } catch (e) { setSupportStats(errText(e)); }
  };

  return (
    <>
      <M3Head title="企业账户与用量" desc="按当前企业身份查看可用的控制台入口与服务支持" />
      <M4BoundaryNote />

      <div className="kpi-grid mb16">
        <KpiCard label="可用入口" value={entry.length} unit="个" extra={<span className="up">按当前角色授权展示</span>} />
        <KpiCard label="可核对数据" value="账户与流水" extra="账户余额/预占/扣款/流水" />
        <KpiCard label="月结账单" value={canAccess && canAccess('m4-ent-bill') ? '可查看' : '按授权'} extra="企业月结账单" />
      </div>

      <Card title="服务入口" className="mb16" noPad>
        {entry.length === 0 ? (
          <div className="empty">当前角色暂无可用的企业控制台入口</div>
        ) : (
          <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 12, padding: 16 }}>
            {entry.map(e => (
              <button key={e.route} className="card entry-card" style={{ textAlign: 'left', padding: 14, cursor: 'pointer', border: '1px solid var(--line)' }} onClick={() => go(e.route)}>
                <span className="entry-card-ic"><Icon name={e.ic} size={20} /></span>
                <div className="cell-main mt8">{e.title}</div>
                <div className="sub mt4">{e.desc}</div>
              </button>
            ))}
          </div>
        )}
      </Card>

      <Card title="服务支持 · 错误可追踪" className="mb16">
        {canTrack ? (
          <>
            <div className="flex gap8 wrap">
              <input className="inp" style={{ width: 320 }} placeholder="关联请求 ID（流式中断/失败重试）" value={lookupId} onChange={e => setLookupId(e.target.value)} />
              <button className="btn pri" onClick={track}>追踪</button>
            </div>
            {supportStats && <div className="sub mt8">{supportStats}</div>}
          </>
        ) : (
          <div className="sub">当前角色无请求追踪权限；如需定位请求，请联系企业管理员或使用具备追踪权限的账号。</div>
        )}
        <div className="sub mt8">流式中断显示请求 ID、已交付状态及核对入口；重试幂等（同一请求重放返回原结果、不重复扣费）。提交工单关联请求 ID、合同与时间。</div>
        <StreamFaultNote requestId={lookupId || undefined} />
      </Card>
    </>
  );
}
