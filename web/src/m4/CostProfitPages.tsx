// 成本与利润：
// - 成本页：费用导入（POST /api/v2/costs/import，sourceId 去重/重复导入返回 status=deduplicated）、
//   成本期间（GET /api/v2/cost-periods，预估→已导入→已分摊→已核对→已关账）、费用桶与 L1/L2/L3
//   （费用条目与成本期间）。分摊规则与分摊结果按汇总展示。
// - 利润/下钻页：GET /api/v2/profits 与 GET /api/v2/profits/drill 均为**单对象**（非 {items} 分页），
//   缓存偏差内嵌于下钻结果；末期调整无独立清单时显示空态。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, Field, Modal } from '../components/ui';
import { genIdempotencyKey } from '../api';
import { m4List, m4Get, m4WriteRouted, buildQuery, errText } from './client';
import {
  M4Head, EmptyBox, ErrorBox, RiskModal, MoneyCell, M4Status, BucketTag, LayerBar,
  UnallocatedTag, AnalysisOnlyNote, COST_PERIOD_STEPS, M1Tag,
} from './common';
import type {
  CostEntry, CostPeriod, DrillPayload, ProfitPayload,
} from './types';

// 后端 analytics.dimensionKey 实际支持：bucket | resourceBatch | resourceGroup。
// 其余分析维度（时间/客户/合同/销售/渠道/商品/模型/机型/产线/策略/峰谷）
// 暂未提供时默认回退为按费用桶聚合。
const DRILL_DIMENSIONS = [
  { v: '', label: '默认（bucket 费用桶）' },
  { v: 'bucket', label: 'bucket 费用桶' },
  { v: 'resourceBatch', label: 'resourceBatch 资源批次' },
  { v: 'resourceGroup', label: 'resourceGroup 资源组' },
];

/* ==================== 费用导入与成本期间/分摊 ==================== */

export function CostPage({ notify, can }: PageProps) {
  const canImport = !can || can('cost.import');
  const canClose = !can || can('period.close');
  const [entries, setEntries] = useState<CostEntry[] | null>(null);
  const [periods, setPeriods] = useState<CostPeriod[] | null>(null);
  const [err, setErr] = useState('');
  const [bucket, setBucket] = useState('');
  const [stage, setStage] = useState('');
  const [canSeeFinance, setCanSeeFinance] = useState(false);

  // 导入表单
  const [impOpen, setImpOpen] = useState(false);
  const [impF, setImpF] = useState({ sourceId: '', amount: '', periodStart: '', periodEnd: '', reason: '' });
  // 关账/分摊表单
  const [op, setOp] = useState<string | null>(null);
  const [opF, setOpF] = useState({ costPeriodId: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');
  const slot = { get: () => keyRef.current || (keyRef.current = genIdempotencyKey()) };

  const load = useCallback(() => {
    setErr('');
    // 后端仅暴露 GET /api/v2/costs 与 GET /api/v2/cost-periods（均为 {items,nextCursor} 分页）。
    // 分摊规则（allocation-rules）与分摊结果（cost-allocations）无独立 GET 端点，不在此伪造。
    Promise.allSettled([
      m4List<CostEntry>('/api/v2/costs' + buildQuery({ bucket: bucket || undefined, stage: stage || undefined, limit: 100 })),
      m4List<CostPeriod>('/api/v2/cost-periods' + buildQuery({ limit: 50 })),
    ]).then(([e, p]) => {
      setEntries(e.status === 'fulfilled' ? e.value.items : []);
      setPeriods(p.status === 'fulfilled' ? p.value.items : []);
    }).catch(e => setErr(errText(e)));
  }, [bucket, stage]);
  useEffect(() => { load(); }, [load]);

  const doImport = async (r: string) => {
    setBusy(true);
    try {
      // 响应形如 {status:"imported"|"deduplicated", sourceId, added:bool, ...}；重复导入不新增。
      const res = await m4WriteRouted<{ status?: string; added?: boolean }>('/api/v2/costs/import', {
        sourceId: impF.sourceId, amount: impF.amount || undefined, periodStart: impF.periodStart || undefined,
        periodEnd: impF.periodEnd || undefined, reason: r,
      }, { slot }, notify);
      if (res) {
        keyRef.current = '';
        notify(res.status === 'deduplicated' ? '重复单据：该单据已导入，未新增记录' : '费用导入成功', res.status === 'deduplicated' ? 'warn' : 'ok');
        setImpOpen(false); setImpF({ ...impF, reason: '' }); load();
      }
    } finally { setBusy(false); }
  };

  const doClose = async (r: string) => {
    setBusy(true);
    try {
      await m4WriteRouted(`/api/v2/cost-periods/${opF.costPeriodId}/close`, { reason: r }, { slot }, notify);
      keyRef.current = ''; setOp(null); setOpF({ ...opF, reason: '' }); load();
    } catch (e) { notify(errText(e), 'err'); setOp(null); }
    finally { setBusy(false); }
  };

  return (
    <>
      <M4Head title="成本核算" desc="费用导入（单据去重）、成本期间（预估→已导入→已分摊→已核对→已关账、零产量单位成本空/闲置保留/未归属异常池）、费用桶与 L1/L2/L3" />
      <Card title="费用导入（单据去重）" className="mb16" actions={<>
        <label className="chk-row" style={{ margin: 0 }}><input type="checkbox" checked={canSeeFinance} onChange={e => setCanSeeFinance(e.target.checked)} /> 显示成本（已获财务分授）</label>
        {canImport && <button className="btn pri" onClick={() => setImpOpen(true)}>导入费用</button>}
      </>}>
        <div className="sub mb8">同一单据号重复导入不会新增记录；缺费用按「暂估」展示，缺成本显示「未知」且不填零。</div>
        <ErrorBox err={err} />
      </Card>

      <Card title="费用桶与 L1/L2/L3 层次" className="mb16">
        <div className="flex gap8 wrap mb8">
          <select className="inp" value={bucket} onChange={e => setBucket(e.target.value)}>
            <option value="">全部桶</option>
            {['production', 'reserve', 'idle', 'fault', 'failureLoss', 'test', 'build', 'abnormal'].map(b => <option key={b} value={b}>{b}</option>)}
          </select>
          <select className="inp" value={stage} onChange={e => setStage(e.target.value)}>
            <option value="">全部层级</option>
            {['L1', 'L2', 'L3'].map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <button className="btn" onClick={load}>查询</button>
        </div>
        <div className="sub mb8">每个资源时间份额只归一个桶（未归属进异常池）；L1/L2/L3 累计展示，禁止跨层相加。</div>
        {entries && entries.length === 0 && !err && <EmptyBox icon="🧮" title="暂无费用条目" desc="暂无费用条目；导入费用后按批次/资源组/重叠时间拆分归集。" />}
        {entries && entries.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>层级</th><th>费用桶</th><th>单据</th><th className="num">金额</th><th>资源批次/组</th><th>状态</th></tr></thead>
            <tbody>{entries.map(en => (
              <tr key={en.id}><td><span className="tag ghost">{en.stage}</span></td><td><BucketTag bucket={en.bucket} /></td><td className="mono" title={en.sourceId}>{en.sourceId}</td><td className="num"><MoneyCell canSee={canSeeFinance} value={en.amount} currency={en.currency} /></td><td className="mono">{en.resourceBatchId || en.resourceGroupId || '-'}</td><td><M4Status status={en.status} /></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>

      <Card title="成本期间（预估→已导入→已分摊→已核对→已关账）" className="mb16">
        <div className="flex gap8 wrap mb8">
          <span className="sub">零产量单位成本为空（unitCost 空）、整笔费用仍归属（闲置保留 idle）；关账后差额入调整期（末期调整，不改历史关账）。</span>
        </div>
        {periods && periods.length === 0 && <div className="sub">暂无成本期间数据。</div>}
        {periods && periods.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>期间</th><th className="num">开始</th><th className="num">结束</th><th className="num">单位成本</th><th>状态机</th><th></th></tr></thead>
            <tbody>{periods.map(p => (
              <tr key={p.id}>
                <td className="mono">{p.period}</td>
                <td className="sub">{new Date(p.startAt).toLocaleString('zh-CN')}</td>
                <td className="sub">{new Date(p.endAt).toLocaleString('zh-CN')}</td>
                <td className="num">{p.unitCost === undefined || p.unitCost === '' ? <span className="tag ghost" title="零产量：单位成本为空">空（零产量）</span> : <MoneyCell canSee={canSeeFinance} value={p.unitCost} />}</td>
                <td>
                  <div className="steps">
                    {COST_PERIOD_STEPS.map((s, i) => {
                      const cur = COST_PERIOD_STEPS.findIndex(x => x.key === p.status);
                      const done = cur >= i;
                      return <React.Fragment key={s.key}><span className={`step ${done ? 'done' : ''}`}><span className="sn">{done ? '✓' : i + 1}</span>{s.label}</span></React.Fragment>;
                    })}
                  </div>
                </td>
                <td>{canClose && ['estimated', 'imported', 'allocated'].includes(p.status) && <button className="btn sm" onClick={() => { setOpF({ ...opF, costPeriodId: p.id }); setOp('close'); }}>关账</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        <div className="sub mt8">请求权重分摊 w = U×a + H×b + O×c（U=未命中、H=命中、O=输出 Token），同池分摊 = 可分费用 × w/Σw；分摊结果按批次与期间汇总展示。</div>
      </Card>

      <RiskModal
        open={!!op}
        risk={{ action: `成本期间关账（${opF.costPeriodId}）`, impacts: ['关账后差额入调整期（末期调整，不改历史关账）', '重关按已存在分摊结果幂等', '操作留痕，需操作人确认与原因'], confirmLabel: '确认关账' }}
        reason={opF.reason}
        busy={busy}
        onReason={v => setOpF({ ...opF, reason: v })}
        onClose={() => { setOp(null); setOpF({ ...opF, reason: '' }); keyRef.current = ''; }}
        onConfirm={(r) => doClose(r)}
      />

      <Modal open={impOpen} title="导入费用 · 单据去重" size="sm" onClose={() => setImpOpen(false)} footer={<>
        <button className="btn" onClick={() => setImpOpen(false)}>取消</button>
        <button className="btn pri" disabled={busy || !impF.sourceId.trim()} onClick={() => doImport(impF.reason || '用户导入')}>导入</button>
      </>}>
        <Field label="单据号（去重锚点）" req hint="同一单据号重复导入不会新增记录">
          <input className="inp w-full" value={impF.sourceId} onChange={e => setImpF({ ...impF, sourceId: e.target.value })} placeholder="如 INV-2026-12001" />
        </Field>
        <Field label="总额（留空表示暂估）" req><input className="inp w-full" value={impF.amount} onChange={e => setImpF({ ...impF, amount: e.target.value })} placeholder="300" /></Field>
        <Field label="费用期间（左闭右开，可选）">
          <div className="flex gap8">
            <input className="inp" style={{ width: 180 }} type="datetime-local" value={impF.periodStart} onChange={e => setImpF({ ...impF, periodStart: e.target.value })} />
            <input className="inp" style={{ width: 180 }} type="datetime-local" value={impF.periodEnd} onChange={e => setImpF({ ...impF, periodEnd: e.target.value })} />
          </div>
        </Field>
        <Field label="操作原因"><textarea className="inp w-full" rows={2} value={impF.reason} onChange={e => setImpF({ ...impF, reason: e.target.value })} /></Field>
      </Modal>
    </>
  );
}

/* ==================== 利润视图 / 多维下钻 / 缓存偏差 / 末期调整 ==================== */

export function ProfitPage({ notify }: PageProps) {
  const [prof, setProf] = useState<ProfitPayload | null>(null);
  const [drill, setDrill] = useState<DrillPayload | null>(null);
  const [err, setErr] = useState('');
  const [period, setPeriod] = useState('');
  const [dimension, setDimension] = useState('');
  const [canSeeFinance, setCanSeeFinance] = useState(false);

  const load = useCallback(() => {
    setErr('');
    // GET /api/v2/profits 与 /api/v2/profits/drill 均为单对象（非分页）。
    Promise.allSettled([
      m4Get<ProfitPayload>('/api/v2/profits' + buildQuery({ period: period || undefined })),
      m4Get<DrillPayload>('/api/v2/profits/drill' + buildQuery({ period: period || undefined, dimension: dimension || undefined })),
    ]).then(([p, d]) => {
      if (p.status === 'fulfilled') setProf(p.value);
      if (d.status === 'fulfilled') setDrill(d.value);
    }).catch(e => setErr(errText(e)));
  }, [period, dimension]);
  useEffect(() => { load(); }, [load]);

  // 利润率（decimal：0.25 → 25%）；缺少（收入为零）→ 利润率空。
  const marginPct = (m: string | undefined): React.ReactNode => {
    if (m === undefined || m === '' || prof === undefined) return <M1Tag kind="empty" text="利润率空" />;
    const n = Number(m);
    return Number.isNaN(n) ? <M1Tag kind="empty" text="利润率空" /> : <span className="mono">{(n * 100).toFixed(1)}%</span>;
  };

  const layerValues = prof ? [prof.l1Cost, prof.l2Cost, prof.l3Cost] : undefined;
  const totals = drill?.totals;
  const rows = drill?.rows || [];
  const deviations = drill?.cacheDeviations || [];

  return (
    <>
      <M4Head title="利润分析" desc="收入/L1/L2/L3/生产毛利/完全成本利润（收入为零利润率空）· 多维分析（未归属/未分配明示，含非请求项回到总额）· 缓存偏差仅分析" />
      <Card title="经营视图" className="mb16" actions={<label className="chk-row" style={{ margin: 0 }}><input type="checkbox" checked={canSeeFinance} onChange={e => setCanSeeFinance(e.target.checked)} /> 显示成本/利润（已获财务分授）</label>}>
        <div className="flex gap8 wrap mb8">
          <input className="inp" style={{ width: 140 }} placeholder="期间 period" value={period} onChange={e => setPeriod(e.target.value)} />
          <button className="btn pri" onClick={load}>查询</button>
        </div>
        <ErrorBox err={err} />
        {prof ? (
          <>
            <div className="kpis-wrap" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(160px,1fr))', gap: 12 }}>
              <div className="kpi"><div className="kl">确认收入</div><div className="kv"><MoneyCell canSee={canSeeFinance} value={prof.revenue} /></div></div>
              <div className="kpi"><div className="kl">生产毛利（收入−L2）</div><div className="kv"><MoneyCell canSee={canSeeFinance} value={prof.grossProfit} /></div></div>
              <div className="kpi"><div className="kl">完全成本利润（收入−L3）</div><div className="kv"><MoneyCell canSee={canSeeFinance} value={prof.fullCostProfit} /></div></div>
              <div className="kpi"><div className="kl">生产毛利率</div><div className="kv">{marginPct(prof.grossMargin)}</div><div className="kx">收入为零 → 利润率空</div></div>
              <div className="kpi"><div className="kl">完全成本利润率</div><div className="kv">{marginPct(prof.fullCostMargin)}</div></div>
            </div>
            <div className="mt12"><div className="sub mb8">成本层级（L1/L2/L3 累计展示，禁止跨层相加）</div>{layerValues && <LayerBar l1={layerValues[0]} l2={layerValues[1]} l3={layerValues[2]} />}</div>
            {prof.internalEliminated !== '' && Number(prof.internalEliminated) !== 0 && <div className="sub mt8">内部收入抵消：<MoneyCell canSee={canSeeFinance} value={prof.internalEliminated} /></div>}
          </>
        ) : !err && <EmptyBox icon="📊" title="暂无利润视图" desc="暂无利润数据（零样本/无数据）。" />}
      </Card>

      <Card title="多维下钻" className="mb16">
        <div className="flex gap8 wrap mb8">
          <select className="inp" value={dimension} onChange={e => setDimension(e.target.value)}>
            {DRILL_DIMENSIONS.map(d => <option key={d.v} value={d.v}>{d.label}</option>)}
          </select>
          <button className="btn" onClick={load}>下钻</button>
          <span className="sub">每维含非请求项后须回到工厂总额（守恒核对）；未归属/未分配单独标注。</span>
        </div>
        {totals && (
          <div className="alert info mb8"><span className="ai">🧮</span>
            <div>守恒核对（工厂总额）：收入 <MoneyCell canSee={canSeeFinance} value={totals.revenue} /> · L1 <MoneyCell canSee={canSeeFinance} value={totals.l1Cost} /> · L2 <MoneyCell canSee={canSeeFinance} value={totals.l2Cost} /> · L3 <MoneyCell canSee={canSeeFinance} value={totals.l3Cost} />{Number(totals.internalEliminated) !== 0 && <> · 内部抵消 <MoneyCell canSee={canSeeFinance} value={totals.internalEliminated} /></>}</div>
          </div>
        )}
        {rows.length === 0 && !err && <EmptyBox icon="📐" title="暂无多维下钻数据" desc="暂无可下钻数据；导入费用后按维度聚合。" />}
        {rows.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>维度</th><th>值</th><th className="num">收入</th><th className="num">L1</th><th className="num">L2</th><th className="num">L3</th><th className="num">生产毛利</th><th className="num">完全成本利润</th><th>未归属</th></tr></thead>
            <tbody>{rows.map(d => (
              <tr key={`${d.dimension}:${d.dimensionValue}:${d.id || ''}`}>
                <td><span className="tag ghost">{d.dimension}</span></td>
                <td className="mono">{d.dimensionValue}</td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={d.revenue} /></td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={d.l1Cost} /></td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={d.l2Cost} /></td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={d.l3Cost} /></td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={d.grossProfit} /></td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={d.fullCostProfit} /></td>
                <td><UnallocatedTag unallocated={d.unallocated} /></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
        <Card title="缓存偏差（仅分析指标、不入账 · 内嵌 drill）">
          <AnalysisOnlyNote />
          {deviations.length === 0 && <div className="sub">暂无缓存偏差（同流量/同机型/同租价计划与实际对比）。</div>}
          {deviations.length > 0 && (
            <div className="tbl-wrap"><table className="tbl">
              <thead><tr><th>机型</th><th className="num">计划成本</th><th className="num">实际成本</th><th className="num">偏差</th><th>状态</th></tr></thead>
              <tbody>{deviations.map(c => (
                <tr key={c.id || `${c.machineModel || ''}:${c.period}`}><td className="mono">{c.machineModel || '-'}</td><td className="num"><MoneyCell canSee={canSeeFinance} value={c.plannedCost} /></td><td className="num"><MoneyCell canSee={canSeeFinance} value={c.actualCost} /></td><td className="num"><MoneyCell canSee={canSeeFinance} value={c.deviation} /></td><td><M4Status status={c.status} /></td></tr>
              ))}</tbody>
            </table></div>
          )}
        </Card>
        <Card title="末期调整 / 亏损保留（引用原行、不改历史关账）">
          <div className="sub">末期调整、迟到用量与退款请在「账单结算 · 账单与保底月结」详情内处理（引用原行，不改历史关账）。</div>
          <div className="sub mt8">下钻口径：请求/非请求分录、分摊来源、成本层级（L1/L2/L3）、缓存偏差、闲置、末期调整（不改历史关账）。</div>
        </Card>
      </div>
    </>
  );
}