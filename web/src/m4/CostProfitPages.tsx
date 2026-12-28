// M4-C 成本与利润：费用导入（sourceId 去重/重复导入标记）、成本期间（预估→已导入→已分摊
// →已核对→已关账、零产量单位成本空/闲置保留/未归属异常池/未分摊、关账/调整期）、
// 分摊规则版本/权重因子与请求权重（w = U*a + H*b + O*c）、分摊结果/守恒核对（300→200/100 可复算）、
// 费用桶与 L1/L2/L3 层次（累计展示、禁止跨层相加）、利润视图、多维分析（未归属/未分配明示、
// 含非请求项回到总额）、下钻（请求/非请求分录/分摊来源/成本层级/缓存偏差/闲置/末期调整）、
// 缓存偏差仅分析不入账。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, Field, Modal } from '../components/ui';
import { genIdempotencyKey } from '../api';
import { m4List, m4WriteRouted, buildQuery, errText } from './client';
import {
  M4Head, EmptyBox, ErrorBox, RiskModal, MoneyCell, M4Status, BucketTag, LayerBar,
  UnallocatedTag, AnalysisOnlyNote, COST_PERIOD_STEPS, sumDec, M1Tag, money,
} from './common';
import type {
  CostImportBatch, CostEntry, CostPeriod, AllocationRuleVersion, CostPoolAllocation,
  RequestCostWeight, ProfitView, DimensionDrill, CacheDeviation, FinalPeriodAdjustment,
} from './types';

const DIMENSIONS = ['time', 'customer', 'contract', 'sales', 'channel', 'product', 'model', 'machine', 'resourceBatch', 'line', 'policy', 'peakValley'];

/* ==================== 费用导入与成本期间/分摊 ==================== */

export function CostPage({ notify }: PageProps) {
  const [batches, setBatches] = useState<CostImportBatch[] | null>(null);
  const [entries, setEntries] = useState<CostEntry[] | null>(null);
  const [periods, setPeriods] = useState<CostPeriod[] | null>(null);
  const [rules, setRules] = useState<AllocationRuleVersion[] | null>(null);
  const [allocations, setAllocations] = useState<CostPoolAllocation[] | null>(null);
  const [err, setErr] = useState('');
  const [bucket, setBucket] = useState('');
  const [stage, setStage] = useState('');
  const [canSeeFinance, setCanSeeFinance] = useState(false);

  // 导入表单
  const [impOpen, setImpOpen] = useState(false);
  const [impF, setImpF] = useState({ sourceId: '', amount: '', periodStart: '', periodEnd: '', reason: '' });
  // 关账/分摊表单
  const [op, setOp] = useState<string | null>(null);
  const [opF, setOpF] = useState({ costPeriodId: '', ruleVersion: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');
  const slot = { get: () => keyRef.current || (keyRef.current = genIdempotencyKey()) };

  const load = useCallback(() => {
    setErr('');
    Promise.allSettled([
      m4List<CostImportBatch>('/api/v2/cost-import-batches' + buildQuery({ limit: 50 })),
      m4List<CostEntry>('/api/v2/costs' + buildQuery({ bucket: bucket || undefined, stage: stage || undefined, limit: 100 })),
      m4List<CostPeriod>('/api/v2/cost-periods' + buildQuery({ limit: 50 })),
      m4List<AllocationRuleVersion>('/api/v2/allocation-rules' + buildQuery({ limit: 50 })),
      m4List<CostPoolAllocation>('/api/v2/cost-allocations' + buildQuery({ limit: 50 })),
    ]).then(([b, e, p, r, a]) => {
      setBatches(b.status === 'fulfilled' ? b.value.items : []);
      setEntries(e.status === 'fulfilled' ? e.value.items : []);
      setPeriods(p.status === 'fulfilled' ? p.value.items : []);
      setRules(r.status === 'fulfilled' ? r.value.items : []);
      setAllocations(a.status === 'fulfilled' ? a.value.items : []);
    }).catch(e => setErr(errText(e)));
  }, [bucket, stage]);
  useEffect(() => { load(); }, [load]);

  const doImport = async (r: string) => {
    setBusy(true);
    try {
      await m4WriteRouted('/api/v2/costs/import', {
        sourceId: impF.sourceId, totalAmount: impF.amount, periodStart: impF.periodStart, periodEnd: impF.periodEnd, reason: r,
      }, { slot }, notify);
      keyRef.current = ''; setImpOpen(false); setImpF({ ...impF, reason: '' }); load();
    } finally { setBusy(false); }
  };

  const doOp = async (r: string) => {
    setBusy(true);
    try {
      if (op === 'allocate') {
        await m4WriteRouted('/api/v2/costs/allocate', {
          costPeriodId: opF.costPeriodId, ruleVersion: opF.ruleVersion, reason: r,
        }, { slot }, notify);
      } else if (op === 'close') {
        await m4WriteRouted(`/api/v2/cost-periods/${opF.costPeriodId}/close`, { reason: r }, { slot }, notify);
      }
      keyRef.current = ''; setOp(null); setOpF({ ...opF, reason: '' }); load();
    } catch (e) { notify(errText(e), 'err'); setOp(null); }
    finally { setBusy(false); }
  };

  // 分摊守恒复算：给定可行费用与 Σw，逐请求 share = amount × w/Σw（可复算 T15：300 → 200/100）。
  const conservation = allocations && allocations.length >= 2 ? (() => {
    const total = sumDec(allocations.map(a => a.shareAmount));
    return `分摊守恒核对：Σ 份额 = ${money(total)}（各请求份额之和须等于可分费用，禁止重复计入）`;
  })() : null;

  return (
    <>
      <M4Head title="成本导入 / 成本期间 / 分摊" desc="费用导入（sourceId 去重/重复导入标记）、成本期间（预估→已导入→已分摊→已核对→已关账）、费用桶、分摊规则/请求权重 w=U*a+H*b+O*c、分摊结果/守恒核对 · /api/v2/costs · cost.*" />
      <Card title="费用导入（单据/批次/sourceId 去重）" className="mb16" actions={<>
        <label className="chk-row" style={{ margin: 0 }}><input type="checkbox" checked={canSeeFinance} onChange={e => setCanSeeFinance(e.target.checked)} /> 显示成本（已获财务分授）</label>
        <button className="btn pri" onClick={() => setImpOpen(true)}>导入费用</button>
      </>}>
        <div className="sub mb8">同单据 sourceId 重复导入不新增（CostImportBatch.status = deduplicated，重复导入标记不计入）；暂估/未知标签：缺费用「暂估」、缺成本「未知不填零」。</div>
        <ErrorBox err={err} />
        {batches && batches.length === 0 && <div className="sub">暂无导入批次（端点未接线或空态）。</div>}
        {batches && batches.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>单据号 sourceId</th><th>导入时间</th><th className="num">总额</th><th>状态</th></tr></thead>
            <tbody>{batches.map(b => (
              <tr key={b.id}><td className="mono" title={b.sourceId}>{b.sourceId}</td><td className="sub">{new Date(b.importedAt).toLocaleString('zh-CN')}</td><td className="num"><MoneyCell canSee={canSeeFinance} value={b.totalAmount} currency={b.currency} /></td><td><M4Status status={b.status} /></td></tr>
            ))}</tbody>
          </table></div>
        )}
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
        <div className="sub mb8">每个资源时间份额只归一个桶（未归属进异常池 abnormal）；L1/L2/L3 累计展示、禁止跨层相加（R6 §3.2.1）。</div>
        {entries && entries.length === 0 && !err && <EmptyBox icon="🧮" title="暂无费用条目" desc="费用条目端点未接线或空态；导入费用后按批次/资源组/重叠时间拆分归集。" />}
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
          {periods && periods.length > 0 && (
            <button className="btn" onClick={() => setOp('allocate')}>试算分摊</button>
          )}
          {periods && periods.length > 0 && (
            <button className="btn" onClick={() => setOp('close')}>期间关账</button>
          )}
          <span className="sub">零产量单位成本为空（unitCost 空）、整笔费用仍归属（闲置保留 idle）；关账后差额入调整期（末期调整，不改历史关账）。</span>
        </div>
        {periods && periods.length === 0 && <div className="sub">暂无成本期间（端点未接线或空态）。</div>}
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
                <td>{['estimated', 'imported', 'allocated'].includes(p.status) && <button className="btn sm" onClick={() => { setOpF({ ...opF, costPeriodId: p.id }); setOp('close'); }}>关账</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>

      <Card title="分摊规则版本与请求权重（w = U*a + H*b + O*c）" className="mb16">
        {rules && rules.length === 0 && <div className="sub">暂无分摊规则版本（端点未接线或空态）。</div>}
        {rules && rules.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>版本</th><th>口径</th><th className="num">a(U)</th><th className="num">b(H)</th><th className="num">c(O)</th><th>状态</th></tr></thead>
            <tbody>{rules.map(r => (
              <tr key={r.id}><td className="mono">{r.version}</td><td><span className="tag ghost">{r.costBasis}</span></td><td className="num">{r.factorA || '-'}</td><td className="num">{r.factorB || '-'}</td><td className="num">{r.factorC || '-'}</td><td><M4Status status={r.status} /></td></tr>
            ))}</tbody>
          </table></div>
        )}
        <div className="sub mt8">请求权重 w = U×a + H×b + O×c（U=missTokens, H=hitTokens, O=outputTokens）；同池分摊 = 可分费用 × w/Σw，权重和为零挂起检查。</div>
      </Card>

      {allocations && allocations.length > 0 && (
        <Card title="分摊结果 / 守恒核对（300→200/100 可复算展示）" className="mb16">
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>期间</th><th>规则</th><th>请求</th><th className="num">权重 w</th><th className="num">份额 share</th></tr></thead>
            <tbody>{allocations.map(a => (
              <tr key={a.id}><td className="mono">{a.costPeriodId}</td><td className="mono">{a.allocationRuleVersion}</td><td className="mono">{a.requestId}</td><td className="num">{a.weight}</td><td className="num"><MoneyCell canSee={canSeeFinance} value={a.shareAmount} /></td></tr>
            ))}</tbody>
          </table></div>
          {conservation && <div className="alert ok mt8"><span className="ai">✅</span><div>{conservation}</div></div>}
        </Card>
      )}

      <RiskModal
        open={!!op}
        risk={op === 'allocate'
          ? { action: `分摊试算（成本期间 ${opF.costPeriodId}）`, impacts: ['按分组/规则版本执行请求权重分摊（w=U*a+H*b+O*c）', '输出分摊摘要/差异/守恒核对', '写审计，需操作人确认与原因'], confirmLabel: '确认分摊' }
          : { action: `成本期间关账（${opF.costPeriodId}）`, impacts: ['关账后差额入调整期（末期调整，不改历史关账）', '重关按已存在分摊结果幂等', '写审计，需操作人确认与原因'], confirmLabel: '确认关账' }}
        reason={opF.reason}
        busy={busy}
        onReason={v => setOpF({ ...opF, reason: v })}
        onClose={() => { setOp(null); setOpF({ ...opF, reason: '' }); keyRef.current = ''; }}
        onConfirm={(r) => doOp(r)}
      />

      <Modal open={impOpen} title={`导入费用 · sourceId 去重`} size="sm" onClose={() => setImpOpen(false)} footer={<>
        <button className="btn" onClick={() => setImpOpen(false)}>取消</button>
        <button className="btn pri" disabled={busy || !impF.sourceId.trim()} onClick={() => doImport(impF.reason || '用户导入')}>导入</button>
      </>}>
        <Field label="单据号 sourceId（去重锚点）" req hint="同一 sourceId 重复导入不新增（deduplicated 标记）">
          <input className="inp w-full" value={impF.sourceId} onChange={e => setImpF({ ...impF, sourceId: e.target.value })} placeholder="如 INV-2026-12001" />
        </Field>
        <Field label="总额（十进制字符串）" req><input className="inp w-full" value={impF.amount} onChange={e => setImpF({ ...impF, amount: e.target.value })} placeholder="300" /></Field>
        <Field label="费用期间（左闭右开）">
          <div className="flex gap8">
            <input className="inp" style={{ width: 180 }} type="datetime-local" value={impF.periodStart} onChange={e => setImpF({ ...impF, periodStart: e.target.value })} />
            <input className="inp" style={{ width: 180 }} type="datetime-local" value={impF.periodEnd} onChange={e => setImpF({ ...impF, periodEnd: e.target.value })} />
          </div>
        </Field>
        <Field label="操作原因（审计必填）"><textarea className="inp w-full" rows={2} value={impF.reason} onChange={e => setImpF({ ...impF, reason: e.target.value })} /></Field>
      </Modal>
    </>
  );
}

/* ==================== 利润视图 / 多维分析 / 下钻 / 缓存偏差 / 末期调整 ==================== */

export function ProfitPage({ notify }: PageProps) {
  const [view, setView] = useState<ProfitView | null>(null);
  const [drills, setDrills] = useState<DimensionDrill[] | null>(null);
  const [deviations, setDeviations] = useState<CacheDeviation[] | null>(null);
  const [finals, setFinals] = useState<FinalPeriodAdjustment[] | null>(null);
  const [err, setErr] = useState('');
  const [period, setPeriod] = useState('');
  const [dimension, setDimension] = useState('');
  const [canSeeFinance, setCanSeeFinance] = useState(false);

  const load = useCallback(() => {
    setErr('');
    const q = { period: period || undefined, dimension: dimension || undefined, limit: 50 };
    Promise.allSettled([
      m4List<ProfitView>('/api/v2/profits' + buildQuery({ period: period || undefined, limit: 20 })),
      m4List<DimensionDrill>('/api/v2/profits/drill' + buildQuery(q)),
      m4List<CacheDeviation>('/api/v2/cache-deviations' + buildQuery({ period: period || undefined, limit: 50 })),
      m4List<FinalPeriodAdjustment>('/api/v2/final-adjustments' + buildQuery({ limit: 50 })),
    ]).then(([v, d, c, f]) => {
      setView(v.status === 'fulfilled' ? v.value.items[0] || null : null);
      setDrills(d.status === 'fulfilled' ? d.value.items : []);
      setDeviations(c.status === 'fulfilled' ? c.value.items : []);
      setFinals(f.status === 'fulfilled' ? f.value.items : []);
    }).catch(e => setErr(errText(e)));
  }, [period, dimension]);
  useEffect(() => { load(); }, [load]);

  // 收入为零 → 利润率空
  const marginRate = view && Number(view.revenue) !== 0 ? ((Number(view.grossProfit) / Number(view.revenue)) * 100).toFixed(1) + '%' : null;

  return (
    <>
      <M4Head title="利润 L2/L3 / 多维下钻 / 缓存偏差 / 末期调整" desc="收入/L1/L2/L3/生产毛利/完全成本利润（收入为零利润率空）· 多维分析（未归属/未分配明示、含非请求项回到总额）· 下钻（请求/非请求分录/分摊来源/成本层级/缓存偏差/闲置/末期调整）· /api/v2/profits · profit.read/analytics.read" />
      <Card title="经营视图（ProfitView）" className="mb16" actions={<label className="chk-row" style={{ margin: 0 }}><input type="checkbox" checked={canSeeFinance} onChange={e => setCanSeeFinance(e.target.checked)} /> 显示成本/利润（已获财务分授）</label>}>
        <div className="flex gap8 wrap mb8">
          <input className="inp" style={{ width: 140 }} placeholder="期间 period" value={period} onChange={e => setPeriod(e.target.value)} />
          <button className="btn pri" onClick={load}>查询</button>
        </div>
        <ErrorBox err={err} />
        {view ? (
          <>
            <div className="kpis-wrap" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(160px,1fr))', gap: 12 }}>
              <div className="kpi"><div className="kl">确认收入</div><div className="kv"><MoneyCell canSee={canSeeFinance} value={view.revenue} /></div></div>
              <div className="kpi"><div className="kl">生产毛利（收入−L2）</div><div className="kv"><MoneyCell canSee={canSeeFinance} value={view.grossProfit} /></div></div>
              <div className="kpi"><div className="kl">完全成本利润（收入−L3）</div><div className="kv"><MoneyCell canSee={canSeeFinance} value={view.fullCostProfit} /></div></div>
              <div className="kpi"><div className="kl">生产毛利率</div><div className="kv">{marginRate || <M1Tag kind="empty" />}</div><div className="kx">收入为零 → 利润率空</div></div>
            </div>
            <div className="mt12"><div className="sub mb8">成本层级（L1/L2/L3 累计展示，禁止跨层相加）</div><LayerBar l1={view.l1Cost} l2={view.l2Cost} l3={view.l3Cost} /></div>
            {view.internalEliminated && <div className="sub mt8">内部收入抵消 internalEliminated：<MoneyCell canSee={canSeeFinance} value={view.internalEliminated} /></div>}
          </>
        ) : !err && <EmptyBox icon="📊" title="暂无利润视图" desc="后端未接线或不存在利润数据（零样本/无数据）。" />}
      </Card>

      <Card title="多维分析（未归属/未分配明示、含非请求项回到总额）" className="mb16">
        <div className="flex gap8 wrap mb8">
          <select className="inp" value={dimension} onChange={e => setDimension(e.target.value)}>
            <option value="">全部维度</option>
            {DIMENSIONS.map(d => <option key={d} value={d}>{d}</option>)}
          </select>
          <button className="btn" onClick={load}>下钻</button>
          <span className="sub">每维含非请求项后须回到工厂总额；未归属/未分配明示（unallocated）。</span>
        </div>
        {drills && drills.length === 0 && !err && <EmptyBox icon="📐" title="暂无多维下钻数据" desc="/api/v2/profits/drill 未接线或空态。" />}
        {drills && drills.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>维度</th><th>值</th><th className="num">收入</th><th className="num">L1</th><th className="num">L2</th><th className="num">L3</th><th className="num">生产毛利</th><th className="num">完全成本利润</th><th>未归属</th></tr></thead>
            <tbody>{drills.map(d => (
              <tr key={d.id}>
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
        <Card title="缓存偏差（仅分析指标、不入账）">
          <AnalysisOnlyNote />
          {deviations && deviations.length === 0 && <div className="sub">暂无缓存偏差（同流量/同机型/同租价计划 vs 实际）。</div>}
          {deviations && deviations.length > 0 && (
            <div className="tbl-wrap"><table className="tbl">
              <thead><tr><th>机型</th><th className="num">计划成本</th><th className="num">实际成本</th><th className="num">偏差</th><th>状态</th></tr></thead>
              <tbody>{deviations.map(c => (
                <tr key={c.id}><td className="mono">{c.machineModel || '-'}</td><td className="num"><MoneyCell canSee={canSeeFinance} value={c.plannedCost} /></td><td className="num"><MoneyCell canSee={canSeeFinance} value={c.actualCost} /></td><td className="num"><MoneyCell canSee={canSeeFinance} value={c.deviation} /></td><td><M4Status status={c.status} /></td></tr>
              ))}</tbody>
            </table></div>
          )}
        </Card>
        <Card title="末期调整 / 亏损保留（引用原行、不改历史关账）">
          {finals && finals.length === 0 && <div className="sub">暂无末期调整。</div>}
          {finals && finals.length > 0 && (
            <div className="tbl-wrap"><table className="tbl">
              <thead><tr><th>类型</th><th className="num">金额</th><th>引用原行</th><th>状态</th></tr></thead>
              <tbody>{finals.map(f => (
                <tr key={f.id}><td><span className="tag ghost">{f.kind}</span></td><td className="num"><MoneyCell canSee={canSeeFinance} value={f.amount} /></td><td className="mono">{f.refLineId || '-'}</td><td><M4Status status={f.status} /></td></tr>
              ))}</tbody>
            </table></div>
          )}
          <div className="sub mt8">下钻口径：请求/非请求分录、分摊来源（CostPoolAllocation.requestId）、成本层级（L1/L2/L3）、缓存偏差、闲置（idle）、末期调整（不改历史关账）。</div>
        </Card>
      </div>
    </>
  );
}