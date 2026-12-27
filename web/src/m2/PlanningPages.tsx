// M2 生产计划：计划列表/创建、模拟（候选方案/缺口/成本毛利）、供需表、低命中压力。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, Field, KpiCard, Modal, StatusTag } from '../components/ui';
import { genIdempotencyKey } from '../api';
import { m2List, m2Write, m2Simulate, buildQuery, SIM_NOTE } from './client';
import { M2Head, EmptyBox, ErrorBox, SimTag, DualSpec, GuardedAmount, hitRatioText } from './common';
import { isConflict, errText } from '../m1/client';
import type { Plan, SupplyDemand, LowHitStress } from './types';
import { pct } from '../api';

/* ---------------- 低命中压力：T08 70%→40% 未命中 15k→30k ---------------- */

function lowHitCompute(inputTps: number, targetRatio: number, measuredRatio: number) {
  const targetHit = Math.round(inputTps * targetRatio);
  const measuredHit = Math.round(inputTps * measuredRatio);
  const missBaseline = inputTps - Math.round(inputTps * 0.7);
  const missActual = inputTps - measuredHit;
  return { targetHit, measuredHit, missBaseline, missActual };
}

export function PlanPage({ notify }: PageProps) {
  const [items, setItems] = useState<Plan[] | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: '', scenario: 'economic', windowStart: '', windowEnd: '', reason: '' });
  const [sim, setSim] = useState<any[] | null>(null);
  const [sd, setSd] = useState<SupplyDemand[] | null>(null);
  const [sdPlan, setSdPlan] = useState('');
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');

  const load = useCallback(() => {
    setErr('');
    m2List<Plan>('/api/v2/plans' + buildQuery({ limit: 50 })).then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, []);
  useEffect(() => { load(); }, [load]);

  const create = async () => {
    if (!f.name.trim() || !f.reason.trim()) { notify('名称与原因必填', 'warn'); return; }
    setBusy(true);
    try {
      await m2Write<Plan>('/api/v2/plans', f, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('计划已创建（draft）', 'ok'); setOpen(false); load();
    } catch (e) { notify(errText(e) + (isConflict(e) ? '（可重试）' : ''), isConflict(e) ? 'warn' : 'err'); }
    finally { setBusy(false); }
  };

  const simulate = async () => {
    setErr('');
    try {
      const r = await m2Simulate<any>('/api/v2/plans/simulate', { load: 'customer-service-items', priceBaseId: '' });
      setSim(r.candidates || r.scenarios || r);
      notify('已返回只读模拟结果（后端未接线时为空态）', 'warn');
    } catch (e) { setErr(errText(e)); setSim(null); }
  };

  const loadSd = async () => {
    if (!sdPlan.trim()) { notify('请输入计划 ID', 'warn'); return; }
    setErr('');
    try { const r = await m2List<SupplyDemand>(`/api/v2/plans/${sdPlan}/supply-demand`); setSd(r.items); }
    catch (e) { setErr(errText(e)); setSd(null); }
  };

  return (
    <>
      <M2Head title="生产计划" desc="计划列表/创建、模拟（候选方案/缺口/成本毛利）、供需表 · /api/v2/plans · plan.read（隐藏客户合同价格）"
        actions={<button className="btn pri" onClick={() => setOpen(true)}>＋ 新建计划</button>} />

      <Card title="计划模拟（只读）" desc={`候选方案、缺口、成本及毛利；${SIM_NOTE}`} className="mb16">
        <div className="flex gap8 wrap"><button className="btn pri" onClick={simulate}>运行模拟</button><span className="sub" style={{ alignSelf: 'center' }}>模拟不占产能、不改变业务状态</span></div>
        <ErrorBox err={err} />
        {sim && <div className="alert info"><span className="ai">ℹ️</span><div><SimTag /> 模拟结果仅作比对，不落业务态。</div></div>}
        {sim && Array.isArray(sim) && sim.length === 0 && <EmptyBox icon="🔮" title="暂无候选方案" desc="候选模拟无解（可查看缺口）" />}
        {sim && Array.isArray(sim) && sim.length > 0 && (
          <div className="tbl-wrap mt12"><table className="tbl">
            <thead><tr><th>候选方案</th><th className="num">输入</th><th className="num">输出</th><th>缺口</th><th>成本/毛利</th></tr></thead>
            <tbody>{sim.map((s: any, i: number) => (
              <tr key={i}><td className="cell-main">{s.name || `候选 ${i + 1}`}</td><td className="num">{s.inputTps?.toLocaleString?.() ?? s.inputTps ?? '-'}</td><td className="num">{s.outputTps?.toLocaleString?.() ?? s.outputTps ?? '-'}</td><td className="sub">{s.shortfall || s.gap || '-'}</td><td className="sub"><GuardedAmount canSee value={s.cost} /> / <GuardedAmount canSee value={s.profit} /></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>

      <Card title="供需表" desc="在产/确定/未确认分列，输入输出分算；已签保障取 max(保障, 同口径预测)" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 240 }} placeholder="计划 ID" value={sdPlan} onChange={e => setSdPlan(e.target.value)} />
          <button className="btn pri" onClick={loadSd}>查询供需</button>
        </div>
        {sd && sd.length === 0 && <EmptyBox icon="⚖️" title="暂无供需数据" />}
        {sd && sd.length > 0 && (
          <div className="tbl-wrap mt12"><table className="tbl">
            <thead><tr><th>时窗</th><th>口径</th><th className="num">保障(输入)</th><th className="num">开放(输入)</th><th className="num">概率(输入)</th><th className="num">在产(输入)</th><th className="num">确定(输入)</th><th className="num">未确认(输入)</th><th className="num">保障(输出)</th><th className="num">在产(输出)</th></tr></thead>
            <tbody>{sd.map(r => (
              <tr key={r.id}>
                <td className="sub">{new Date(r.windowStart).toLocaleDateString('zh-CN')}~{new Date(r.windowEnd).toLocaleDateString('zh-CN')}</td>
                <td className="sub">{r.loadType || '-'}</td>
                <td className="num">{r.protectedInputTps.toLocaleString()}</td><td className="num">{r.openInputTps.toLocaleString()}</td><td className="num">{r.probInputTps.toLocaleString()}</td>
                <td className="num">{r.servingInputTps.toLocaleString()}</td><td className="num">{r.confirmedInputTps.toLocaleString()}</td><td className="num">{r.unconfirmedInputTps.toLocaleString()}</td>
                <td className="num">{r.protectedOutputTps.toLocaleString()}</td><td className="num">{r.servingOutputTps.toLocaleString()}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        <div className="sub mt8">已签保障取较大值提示：protected = max(已签保障, 同口径预测)。</div>
      </Card>

      <Card title="计划列表" noPad>
        {items && items.length === 0 && !err && <EmptyBox icon="📅" title="暂无计划" desc="创建生产计划（draft→approved→stale）" />}
        {items && items.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>名称</th><th>场景</th><th>时窗</th><th>状态</th><th></th></tr></thead>
            <tbody>{items.map(p => (
              <tr key={p.id}><td className="cell-main">{p.name}</td><td className="sub">{p.scenario}</td><td className="sub">{p.windowStart ? new Date(p.windowStart).toLocaleDateString('zh-CN') : '-'}~{p.windowEnd ? new Date(p.windowEnd).toLocaleDateString('zh-CN') : '-'}</td><td><StatusTag status={p.status} /></td><td><button className="btn sm" onClick={() => { setSdPlan(p.id); loadSd(); }}>供需</button></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>

      <Modal open={open} title="新建计划" onClose={() => setOpen(false)} footer={<><button className="btn" onClick={() => setOpen(false)}>取消</button><button className="btn pri" disabled={busy} onClick={create}>创建</button></>}>
        <div className="grid2">
          <Field label="名称" req><input className="inp w-full" value={f.name} onChange={e => setF(v => ({ ...v, name: e.target.value }))} /></Field>
          <Field label="场景">
            <select className="inp w-full" value={f.scenario} onChange={e => setF(v => ({ ...v, scenario: e.target.value }))}>
              <option value="economic">economic · 历史加权均值</option><option value="conservative">conservative · 低位实测</option><option value="stress">stress · 最差负载</option>
            </select>
          </Field>
          <Field label="窗开始"><input className="inp w-full" placeholder="RFC3339" value={f.windowStart} onChange={e => setF(v => ({ ...v, windowStart: e.target.value }))} /></Field>
          <Field label="窗结束"><input className="inp w-full" placeholder="RFC3339" value={f.windowEnd} onChange={e => setF(v => ({ ...v, windowEnd: e.target.value }))} /></Field>
          <Field label="原因 reason" req><input className="inp w-full" value={f.reason} onChange={e => setF(v => ({ ...v, reason: e.target.value }))} /></Field>
        </div>
      </Modal>
    </>
  );
}

export function LowHitPage({ notify }: PageProps) {
  const [planId, setPlanId] = useState('');
  const [inputTps, setInputTps] = useState('50000');
  const [targetRatio, setTargetRatio] = useState('0.70');
  const [measuredRatio, setMeasuredRatio] = useState('0.40');
  const [result, setResult] = useState<ReturnType<typeof lowHitCompute> | null>(null);
  const [records, setRecords] = useState<LowHitStress[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');

  const load = useCallback(() => {
    setErr('');
    m2List<LowHitStress>('/api/v2/capacity/low-hit-stress' + buildQuery({ planId, limit: 50 })).then(r => setRecords(r.items)).catch(e => setErr(errText(e)));
  }, [planId]);
  useEffect(() => { load(); }, [load]);

  const compute = () => {
    const r = lowHitCompute(Number(inputTps) || 0, Number(targetRatio) || 0, Number(measuredRatio) || 0);
    setResult(r);
  };

  const record = async () => {
    if (!planId.trim()) { notify('计划 ID 必填', 'warn'); return; }
    compute();
    setBusy(true);
    try {
      await m2Write('/api/v2/capacity/low-hit-stress', { planId, inputTps: Number(inputTps), targetHitRatio: targetRatio, measuredHitRatio: measuredRatio, reason: '低命中压力记录' }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('低命中压力已记录', 'ok'); load();
    } catch (e) { notify(errText(e), 'err'); }
    finally { setBusy(false); }
  };

  return (
    <>
      <M2Head title="低命中压力" desc="T08 命中偏差：70%→40% 未命中 15000→30000；额外成本工厂承担，无风险费/保障不下调/不追溯改价 · /api/v2/capacity/low-hit-stress · capacity.read" />
      <Card title="输入与目标/实测命中率" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" type="number" style={{ width: 160 }} placeholder="输入 Token/s" value={inputTps} onChange={e => setInputTps(e.target.value)} />
          <input className="inp" style={{ width: 120 }} placeholder="目标命中率" value={targetRatio} onChange={e => setTargetRatio(e.target.value)} />
          <input className="inp" style={{ width: 120 }} placeholder="实测命中率" value={measuredRatio} onChange={e => setMeasuredRatio(e.target.value)} />
          <button className="btn" onClick={compute}>计算</button>
          <button className="btn pri" disabled={busy} onClick={record}>记录偏差</button>
        </div>
        <div className="sub mt8">miss 基线 15,000（70%）→ 30,000（40%）：未命中 = 输入 × (1 − 命中率)。</div>
      </Card>

      {result && (
        <Card title="命中偏差与保供动作" className="mb16">
          <div className="kpi-grid mb12">
            <KpiCard label="实测命中率" value={pct(Number(measuredRatio))} />
            <KpiCard label="实测命中量" value={result.measuredHit.toLocaleString()} unit="Token/s" />
            <KpiCard label="未命中基线(70%)" value={result.missBaseline.toLocaleString()} unit="Token/s" />
            <KpiCard label="未命中实测" value={result.missActual.toLocaleString()} unit="Token/s" extra={<span className="sub" style={{ color: 'var(--err)' }}>额外 {result.missActual - result.missBaseline}</span>} />
          </div>
          <div className="alert warn"><span className="ai">⚠️</span><div>额外生产成本<b>由工厂承担</b>：无风险附加费、保障量不下调、不追溯改价。成本基于 M1 实测基线/可行点，命中已含影响不再放大。</div></div>
        </Card>
      )}

      <Card title="偏差记录列表" desc="阈值/样本口径、保供动作可查" noPad>
        <ErrorBox err={err} />
        {records && records.length === 0 && !err && <EmptyBox icon="📉" title="暂无低命中记录" desc="记录一次命中偏差后可查" />}
        {records && records.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>计划</th><th className="num">输入</th><th>目标/实测命中率</th><th className="num">未命中基线</th><th className="num">未命中实测</th><th>保供动作</th><th>状态</th></tr></thead>
            <tbody>{records.map(r => (
              <tr key={r.id}><td className="mono">{r.planId}</td><td className="num">{r.inputTps.toLocaleString()}</td><td>{pct(Number(r.targetHitRatio))} / {pct(Number(r.measuredHitRatio))}</td><td className="num">{r.missTpsBaseline.toLocaleString()}</td><td className="num">{r.missTpsActual.toLocaleString()}</td><td className="sub">{r.ensureAction || '-'}</td><td><StatusTag status={r.status} /></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
    </>
  );
}