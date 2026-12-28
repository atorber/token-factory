// 计量与结算：用量查询、费用明细、账户、对账差异与导出。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, Field, Modal, KpiCard } from '../components/ui';
import { genIdempotencyKey, fmt, fmtTokens, yuan } from '../api';
import { m3List, m3Write, m3WriteRouted, m3Download, buildQuery, errText, isConflict, EXPORT_NOTE } from './client';
import {
  M3Head, EmptyBox, ErrorBox, RiskModal, UsageSourceTag, ChargeStatusTag, ChannelTag, MoneyCell,
  hitRatio, M3Status, M4BoundaryNote,
} from './common';
import type { Usage, Charge, Account, AccountLedgerEntry, Reconciliation } from './types';

/* ==================== 用量查询（实测/估计/待核对挂账） ==================== */

export function UsagePage({ notify }: PageProps) {
  const [items, setItems] = useState<Usage[] | null>(null);
  const [err, setErr] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [requestId, setRequestId] = useState('');
  const [source, setSource] = useState('');
  const [canSeeFinance, setCanSeeFinance] = useState(false);

  const load = useCallback(() => {
    setErr('');
    m3List<Usage>('/api/v2/usage' + buildQuery({ tenantId: tenantId || undefined, requestId: requestId || undefined, source: source || undefined, limit: 50 }))
      .then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, [tenantId, requestId, source]);
  useEffect(() => { load(); }, [load]);

  const pendingCount = items?.filter(u => u.source === 'pending').length || 0;

  return (
    <>
      <M3Head title="用量查询" desc="实测/估计/待核对挂账标签、缺失/无样本展示；受限字段按授权展示" />
      <Card title="查询用量" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 200 }} placeholder="租户 tenantId" value={tenantId} onChange={e => setTenantId(e.target.value)} />
          <input className="inp" style={{ width: 240 }} placeholder="请求 requestId" value={requestId} onChange={e => setRequestId(e.target.value)} />
          <select className="inp" value={source} onChange={e => setSource(e.target.value)}>
            <option value="">全部来源</option>
            <option value="measured">实测</option>
            <option value="estimated">估计</option>
            <option value="pending">待核对挂账</option>
          </select>
          <button className="btn pri" onClick={load}>查询</button>
        </div>
        <div className="sub mt8">计量来源记录实测/估计/待核对；缺少必要实测字段时暂估并挂账，待核对后结清。零命中展示「无样本」。</div>
        {pendingCount > 0 && <div className="alert warn mt8"><span className="ai">⚠️</span><div>{pendingCount} 条未知用量挂账（同一记录不重复挂账，可核对后结清）</div></div>}
        <ErrorBox err={err} />
        {items && items.length === 0 && !err && <EmptyBox icon="📉" title="无用样本" desc="无匹配用量记录（零样本/无数据），请调整筛选条件。" />}
        {items && items.length > 0 && (
          <div className="tbl-wrap mt8"><table className="tbl">
            <thead><tr><th>请求</th><th className="num">#</th><th className="num">输入</th><th className="num">命中</th><th>命中率</th><th className="num">输出</th><th>来源</th><th>记录时间</th></tr></thead>
            <tbody>{items.map(u => (
              <tr key={u.usageKey}>
                <td className="mono">{u.requestId}</td>
                <td className="num">{u.attemptNo}</td>
                <td className="num">{fmt(u.inputTokens)}</td>
                <td className="num">{fmt(u.hitTokens)}</td>
                <td>{hitRatio(u.hitTokens, u.inputTokens)}</td>
                <td className="num">{fmt(u.outputTokens)}</td>
                <td><UsageSourceTag source={u.source} /></td>
                <td className="sub">{new Date(u.recordedAt).toLocaleString('zh-CN')}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
    </>
  );
}

/* ==================== 费用明细（待入账/已入账/已冲正、冲正引用、尾差） ==================== */

export function ChargePage({ notify, can }: PageProps) {
  const canToggleFinance = !can || can('billing.read') || can('charge.read');
  const [items, setItems] = useState<Charge[] | null>(null);
  const [err, setErr] = useState('');
  const [requestId, setRequestId] = useState('');
  const [status, setStatus] = useState('');
  const [canSeeFinance, setCanSeeFinance] = useState(false);

  const load = useCallback(() => {
    setErr('');
    m3List<Charge>('/api/v2/charges' + buildQuery({ requestId: requestId || undefined, status: status || undefined, limit: 50 }))
      .then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, [requestId, status]);
  useEffect(() => { load(); }, [load]);

  return (
    <>
      <M3Head title="费用明细" desc="待入账/已入账/已冲正、冲正引用原行（不改原价）、舍入尾差单列；金额按授权展示" />
      <Card title="查询费用明细" className="mb16" actions={canToggleFinance ? <label className="chk-row" style={{ margin: 0 }}><input type="checkbox" checked={canSeeFinance} onChange={e => setCanSeeFinance(e.target.checked)} /> 显示金额（已获财务分授）</label> : undefined}>
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 240 }} placeholder="请求 requestId" value={requestId} onChange={e => setRequestId(e.target.value)} />
          <select className="inp" value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">全部状态</option>
            <option value="pending">待入账</option>
            <option value="posted">已入账</option>
            <option value="reversed">已冲正</option>
          </select>
          <button className="btn pri" onClick={load}>查询</button>
        </div>
        <div className="sub mt8">金额公式：(U×未命中价 + H×命中价 + O×输出价)/1,000,000 再乘分时/阶梯系数与授权折扣；按计费行汇总后在币种最小单位四舍五入，尾差单列（roundingDebit）；负向冲正 reversedRef 引用原行、不改原价。</div>
        <ErrorBox err={err} />
        {items && items.length === 0 && !err && <EmptyBox icon="🧾" title="暂无费用明细" desc="按请求/状态查询费用明细；成本/金额仅授权可见。" />}
        {items && items.length > 0 && (
          <div className="tbl-wrap mt8"><table className="tbl">
            <thead><tr><th>业务键</th><th>请求</th><th>价格版本</th><th className="num">金额</th><th className="num">尾差</th><th>状态</th><th>冲正引用</th><th className="num">rev</th></tr></thead>
            <tbody>{items.map(c => (
              <tr key={c.businessKey}>
                <td className="mono" title={c.businessKey}>{c.businessKey}</td>
                <td className="mono">{c.requestId}</td>
                <td className="mono">{c.priceSnapshot?.priceBaseVersion || '-'}</td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={c.amount} currency={c.currency} /></td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={c.roundingDebit} currency={c.currency} /></td>
                <td><ChargeStatusTag status={c.status} /></td>
                <td className="mono">{c.reversedRef || '-'}</td>
                <td className="num">{c.revision}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
    </>
  );
}

/* ==================== 账户（三渠道/余额/信用/预算/预占/可用/充值/预占/扣款/释放/冲正/流水） ==================== */

const ACCOUNT_CHANNELS = ['', 'open', 'internal', 'enterprise'];

const RISK_TEMPLATES: Record<string, { action: string; impacts: string[]; confirmLabel: string }> = {
  recharge: { action: '充值（余额/流水）', impacts: ['写入账户余额与账本流水', '金额以币种最小单位四舍五入', '操作留痕，需操作人确认与原因'], confirmLabel: '确认充值' },
  hold: { action: '预占', impacts: ['预占金额进入 hold，可用 = 余额 + 信用 − 预占', '预占用 requestId 追踪，可释放/扣款', '操作留痕，需操作人确认与原因'], confirmLabel: '确认预占' },
  debit: { action: '扣款（费用结算）', impacts: ['按费用明细扣减余额并写入账本', '金额按授权展示', '操作留痕，需操作人确认与原因'], confirmLabel: '确认扣款' },
  release: { action: '冲正/释放', impacts: ['按 requestId 释放预占/冲正', '负向冲正引用原行、不改原价', '操作留痕，需操作人确认与原因'], confirmLabel: '确认释放' },
};

export function AccountPage({ notify, can }: PageProps) {
  const canToggleFinance = !can || can('account.read') || can('account.manage');
  const [items, setItems] = useState<Account[] | null>(null);
  const [err, setErr] = useState('');
  const [channel, setChannel] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [cf, setCf] = useState({ channel: 'open', tenantId: '', costCenterId: '', enterpriseId: '', currency: 'CNY', reason: '' });
  const [detail, setDetail] = useState<Account | null>(null);
  const [ledger, setLedger] = useState<AccountLedgerEntry[] | null>(null);
  const [canSeeFinance, setCanSeeFinance] = useState(false);
  const [op, setOp] = useState<string | null>(null);
  const [opF, setOpF] = useState({ amount: '', requestId: '', chargeId: '' });
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');

  const load = useCallback(() => {
    setErr('');
    // 账户列表读取；无数据时显示空态。
    m3List<Account>('/api/v2/accounts' + buildQuery({ channel: channel || undefined, limit: 50 }))
      .then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, [channel]);
  useEffect(() => { load(); }, [load]);

  const create = async () => {
    if (!cf.channel.trim() || !cf.reason.trim()) { notify('渠道与原因必填', 'warn'); return; }
    setBusy(true);
    try {
      await m3Write<Account>('/api/v2/accounts', {
        channel: cf.channel, tenantId: cf.tenantId || undefined, costCenterId: cf.costCenterId || undefined,
        enterpriseId: cf.enterpriseId || undefined, currency: cf.currency || 'CNY', reason: cf.reason,
      }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('账户已创建（active）', 'ok'); setCreateOpen(false); load();
    } catch (e) { notify(errText(e), 'err'); }
    finally { setBusy(false); }
  };

  const openDetail = async (a: Account) => {
    setDetail(a); setLedger(null);
    try {
      const r = await m3List<AccountLedgerEntry>(`/api/v2/accounts/${a.id}/ledger` + buildQuery({ limit: 50 }));
      setLedger(r.items);
    } catch (e) { setLedger([]); notify(errText(e), 'warn'); }
  };

  const confirmOp = async (r: string) => {
    if (!detail) return;
    if (!opF.amount.trim() || Number.isNaN(Number(opF.amount))) { notify('金额需为合法数字（保留币种精度）', 'warn'); return; }
    if (!r.trim()) { notify('操作原因必填', 'warn'); return; }
    setBusy(true);
    try {
      const path = `/api/v2/accounts/${detail.id}/${op}`;
      const body = op === 'recharge' ? { amount: opF.amount, channel: detail.channel, reason: r }
        : op === 'hold' ? { amount: opF.amount, requestId: opF.requestId, reason: r }
        : op === 'debit' ? { amount: opF.amount, chargeId: opF.chargeId, reason: r }
        : { amount: opF.amount, requestId: opF.requestId, reason: r };
      await m3Write(path, body, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; setOp(null); setReason(''); setOpF({ amount: '', requestId: '', chargeId: '' });
      notify('操作成功（已写入账本流水）', 'ok'); load(); if (detail) openDetail(detail);
    } catch (e) { notify(errText(e), 'err'); setOp(null); }
    finally { setBusy(false); }
  };

  return (
    <>
      <M3Head title="账户（三渠道）" desc="开放平台/内部/企业三渠道独立 · 余额/信用/预算/预占/可用 · 充值/预占/扣款/释放/冲正 · 流水（渠道追踪）；金额按授权展示" />
      <Card title="账户列表" className="mb16" actions={canToggleFinance ? <label className="chk-row" style={{ margin: 0 }}><input type="checkbox" checked={canSeeFinance} onChange={e => setCanSeeFinance(e.target.checked)} /> 显示金额（已获财务分授）</label> : undefined}>
        <div className="flex gap8 wrap">
          <select className="inp" value={channel} onChange={e => setChannel(e.target.value)}>
            {ACCOUNT_CHANNELS.map(c => <option key={c} value={c}>{c ? ({ open: 'open 开放平台', internal: 'internal 内部成本中心', enterprise: 'enterprise 企业月结' } as any)[c] : '全部渠道'}</option>)}
          </select>
          <button className="btn" onClick={load}>查询</button>
          <button className="btn pri" onClick={() => setCreateOpen(true)}>创建账户</button>
        </div>
        <div className="sub mt8">三渠道账户独立可追踪；内部收入在合并报表中抵消。可用 = 余额 + 信用 − 预占。</div>
        <ErrorBox err={err} />
        {items && items.length === 0 && !err && <EmptyBox icon="🏦" title="暂无账户" desc="暂无账户数据；创建账户后在此管理。" />}
        {items && items.length > 0 && (
          <div className="tbl-wrap mt8"><table className="tbl">
            <thead><tr><th>渠道</th><th>租户/成本中心/企业</th><th className="num">余额</th><th className="num">信用</th><th className="num">预算</th><th className="num">预占</th><th className="num">可用</th><th>状态</th><th></th></tr></thead>
            <tbody>{items.map(a => (
              <tr key={a.id}>
                <td><ChannelTag channel={a.channel} /></td>
                <td className="mono">{a.tenantId || a.costCenterId || a.enterpriseId || '-'}</td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={a.balance} currency={a.currency} /></td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={a.credit} currency={a.currency} /></td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={a.budget} currency={a.currency} /></td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={a.hold} currency={a.currency} /></td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={a.available} currency={a.currency} /></td>
                <td><M3Status status={a.status} /></td>
                <td><button className="btn sm" onClick={() => openDetail(a)}>操作/流水</button></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>

      {detail && (
        <Card title={`账户操作 · ${detail.channel} · ${detail.tenantId || detail.costCenterId || detail.enterpriseId || detail.id}`} className="mb16">
          <div className="flex gap8 wrap">
            {[
              ['recharge', '充值', 'account.recharge'],
              ['hold', '预占', 'account.write'],
              ['debit', '扣款', 'account.write'],
              ['release', '冲正/释放', 'account.reverse'],
            ].map(([k, label, act]) => (
              <button key={k} className="btn" title={act} onClick={() => setOp(k)}>{label}</button>
            ))}
            <span className="sub">高风险操作需确认（金额精度：币种最小单位四舍五入）。</span>
          </div>
          {ledger && ledger.length === 0 && <div className="sub mt8">暂无账本流水（流水不可变，businessKey 唯一）。</div>}
          {ledger && ledger.length > 0 && (
            <div className="tbl-wrap mt8"><table className="tbl">
              <thead><tr><th>业务键</th><th>类型</th><th className="num">金额</th><th>引用原行</th><th>请求/费用</th><th>traceId</th><th>状态</th></tr></thead>
              <tbody>{ledger.map(l => (
                <tr key={l.businessKey}>
                  <td className="mono" title={l.businessKey}>{l.businessKey}</td>
                  <td><span className="tag ghost"><i className="dot" />{l.kind}</span></td>
                  <td className="num"><MoneyCell canSee={canSeeFinance} value={l.amount} /></td>
                  <td className="mono">{l.refEntryId || '-'}</td>
                  <td className="mono">{l.requestId || l.chargeId || '-'}</td>
                  <td className="mono" title={l.traceId}>{l.traceId.slice(0, 10)}…</td>
                  <td><M3Status status={l.status} /></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Card>
      )}

      <RiskModal
        open={!!op}
        risk={op ? RISK_TEMPLATES[op] : null}
        reason={reason}
        busy={busy}
        onReason={setReason}
        onClose={() => { setOp(null); setReason(''); }}
        onConfirm={(r) => confirmOp(r)}
      />

      <Modal open={createOpen} title="创建账户" size="sm" onClose={() => setCreateOpen(false)} footer={<>
        <button className="btn" onClick={() => setCreateOpen(false)}>取消</button>
        <button className="btn pri" disabled={busy} onClick={create}>创建</button>
      </>}>
        <Field label="渠道 channel" req>
          <select className="inp w-full" value={cf.channel} onChange={e => setCf({ ...cf, channel: e.target.value })}>
            <option value="open">open 开放平台（充值余额）</option>
            <option value="internal">internal 内部成本中心（预算）</option>
            <option value="enterprise">enterprise 企业月结（信用）</option>
          </select>
        </Field>
        <Field label="租户/成本中心/企业（按渠道）" hint="open→tenantId；internal→costCenterId；enterprise→enterpriseId">
          <div className="flex gap8 wrap">
            <input className="inp" style={{ width: 140 }} placeholder="tenantId" value={cf.tenantId} onChange={e => setCf({ ...cf, tenantId: e.target.value })} />
            <input className="inp" style={{ width: 140 }} placeholder="costCenterId" value={cf.costCenterId} onChange={e => setCf({ ...cf, costCenterId: e.target.value })} />
            <input className="inp" style={{ width: 140 }} placeholder="enterpriseId" value={cf.enterpriseId} onChange={e => setCf({ ...cf, enterpriseId: e.target.value })} />
          </div>
        </Field>
        <Field label="操作原因" req><textarea className="inp w-full" rows={2} value={cf.reason} onChange={e => setCf({ ...cf, reason: e.target.value })} /></Field>
      </Modal>
    </>
  );
}

/* ==================== 对账差异（含内部收入抵消数据） ==================== */

export function ReconciliationPage({ notify, can }: PageProps) {
  const canToggleFinance = !can || can('billing.read') || can('usage.read');
  const [items, setItems] = useState<Reconciliation[] | null>(null);
  const [err, setErr] = useState('');
  const [channel, setChannel] = useState('');
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  const [canSeeFinance, setCanSeeFinance] = useState(false);

  const load = useCallback(() => {
    setErr('');
    m3List<Reconciliation>('/api/v2/reconciliations' + buildQuery({
      channel: channel || undefined, periodStart: periodStart || undefined, periodEnd: periodEnd || undefined, limit: 50,
    })).then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, [channel, periodStart, periodEnd]);
  useEffect(() => { load(); }, [load]);

  return (
    <>
      <M3Head title="对账差异" desc="对账/差异项（含内部收入抵消数据）；金额按授权展示" />
      <Card title="查询对账" className="mb16" actions={canToggleFinance ? <label className="chk-row" style={{ margin: 0 }}><input type="checkbox" checked={canSeeFinance} onChange={e => setCanSeeFinance(e.target.checked)} /> 显示金额（已获财务分授）</label> : undefined}>
        <div className="flex gap8 wrap">
          <select className="inp" value={channel} onChange={e => setChannel(e.target.value)}>
            {ACCOUNT_CHANNELS.map(c => <option key={c} value={c}>{c ? ({ open: 'open', internal: 'internal', enterprise: 'enterprise' } as any)[c] : '全部渠道'}</option>)}
          </select>
          <input className="inp" style={{ width: 200 }} type="datetime-local" title="periodStart" value={periodStart} onChange={e => setPeriodStart(e.target.value)} />
          <input className="inp" style={{ width: 200 }} type="datetime-local" title="periodEnd" value={periodEnd} onChange={e => setPeriodEnd(e.target.value)} />
          <button className="btn pri" onClick={load}>查询</button>
        </div>
        <div className="sub mt8">三渠道对账（usage/charge/ledger/pending 差异项）；内部成本中心消费在合并报表中抵消，Reconciliation 记录抵消数据。</div>
        <ErrorBox err={err} />
        {items && items.length === 0 && !err && <EmptyBox icon="⚖️" title="暂无对账" desc="按渠道/期间查询对账差异；未解决差异可导出追踪清单。" />}
        {items && items.length > 0 && items.map(r => (
          <Card title={`${r.channel} · ${new Date(r.periodStart).toLocaleDateString('zh-CN')}~${new Date(r.periodEnd).toLocaleDateString('zh-CN')}`} key={r.id} className="mt8" noPad>
            <div className="flex-c gap8" style={{ padding: '10px 14px' }}>
              <ChannelTag channel={r.channel} />
              <M3Status status={r.status} />
              {r.status === 'unbalanced' && <span className="sub" style={{ color: 'var(--err)' }}>存在差异（未解决差异可导出追踪清单）</span>}
            </div>
            {r.items && r.items.length > 0 && (
              <div className="tbl-wrap"><table className="tbl">
                <thead><tr><th>类型</th><th>差异项</th><th className="num">金额</th><th className="num">差异 diff</th></tr></thead>
                <tbody>{r.items.map((it, i) => (
                  <tr key={i}><td><span className="tag ghost">{it.kind}</span></td><td className="mono">{it.itemKey}</td><td className="num"><MoneyCell canSee={canSeeFinance} value={it.amount} /></td><td className="num"><MoneyCell canSee={canSeeFinance} value={it.diff} /></td></tr>
                ))}</tbody>
              </table></div>
            )}
          </Card>
        ))}
      </Card>
    </>
  );
}

/* ==================== 导出（无密钥/正文，权限控制） ==================== */

export function ExportPage({ notify }: PageProps) {
  const [kind, setKind] = useState('usage');
  const [channel, setChannel] = useState('');

  const doExport = () => {
    m3Download('/api/v2/export', { kind, channel: channel || undefined }, notify);
  };

  return (
    <>
      <M3Head title="导出" desc="用量/费用/账本导出（无密钥与正文，按权限控制）" />
      <Card title="导出配置" className="mb16">
        <div className="flex gap8 wrap">
          <select className="inp" value={kind} onChange={e => setKind(e.target.value)}>
            <option value="usage">用量明细</option>
            <option value="charges">费用明细</option>
            <option value="ledger">账本流水</option>
          </select>
          <select className="inp" value={channel} onChange={e => setChannel(e.target.value)}>
            {ACCOUNT_CHANNELS.map(c => <option key={c} value={c}>{c ? ({ open: 'open', internal: 'internal', enterprise: 'enterprise' } as any)[c] : '全部渠道'}</option>)}
          </select>
          <button className="btn pri" onClick={doExport}>导出</button>
        </div>
        <div className="sub mt8">{EXPORT_NOTE}</div>
      </Card>

      <Card title="额度/套餐抵扣入口" className="mb16">
        <div className="sub">套餐抵扣（先套餐后阶梯）与额度查看请前往「套餐与额度」；账单请前往「账单与对账」。</div>
        <M4BoundaryNote />
      </Card>
    </>
  );
}