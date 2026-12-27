// M2 经营与商务：客户、商机、需求录入与标准化、报价模拟与草稿、价格基础。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, Field, KpiCard, Modal, StatusTag } from '../components/ui';
import { genIdempotencyKey } from '../api';
import { m2List, m2Simulate, m2Write, buildQuery, SIM_NOTE } from './client';
import { M2Head, EmptyBox, ErrorBox, SimTag, DualSpec, specSummary, sourceText, kindLabel, GuardedAmount, useM1Write } from './common';
import { isConflict, isForbidden, isValidation, isRateLimited, isUnavailable, errText } from '../m1/client';
import type { Customer, Opportunity, QuoteScenario, PriceBase, PriceRule, RequirementInput, ServiceSpec } from './types';

/* ==================== 客户与销售 ==================== */

export function CustomerPage({ notify }: PageProps) {
  const [items, setItems] = useState<Customer[] | null>(null);
  const [err, setErr] = useState('');
  const [channel, setChannel] = useState('');
  const [salesId, setSalesId] = useState('');
  const form = useRef({ name: '', channel: '外部企业', department: '', salesId: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');

  const load = useCallback(() => {
    setErr('');
    m2List<Customer>('/api/v2/customers' + buildQuery({ channel, salesId, limit: 50 }))
      .then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, [channel, salesId]);
  useEffect(() => { load(); }, [load]);

  const create = async () => {
    const f = form.current;
    if (!f.name.trim() || !f.reason.trim()) { notify('名称与原因必填', 'warn'); return; }
    setBusy(true);
    try {
      await m2Write<Customer>('/api/v2/customers', {
        name: f.name, channel: f.channel, department: f.department, salesId: f.salesId, reason: f.reason,
      }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = '';
      notify(`已创建客户「${f.name}」`, 'ok'); load();
    } catch (e) { notify(errText(e) + (isConflict(e) ? '（已保留草稿，可重试）' : ''), isConflict(e) ? 'warn' : 'err'); }
    finally { setBusy(false); }
  };
  const setF = (p: Partial<typeof form.current>) => { form.current = { ...form.current, ...p }; };

  return (
    <>
      <M2Head title="客户" desc="客户渠道、归属与销售本人过滤 · /api/v2/customers · customer.read" />
      <Card title="新建客户" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 180 }} placeholder="客户名称" onChange={e => setF({ name: e.target.value })} />
          <select className="inp" value={form.current.channel} onChange={e => setF({ channel: e.target.value })}>
            <option value="外部企业">外部企业</option><option value="内部业务">内部业务</option><option value="开放平台">开放平台</option>
          </select>
          <input className="inp" style={{ width: 140 }} placeholder="部门" onChange={e => setF({ department: e.target.value })} />
          <input className="inp" style={{ width: 160 }} placeholder="归属销售 salesId" onChange={e => setF({ salesId: e.target.value })} />
          <input className="inp" style={{ width: 140 }} placeholder="原因" onChange={e => setF({ reason: e.target.value })} />
          <button className="btn pri" disabled={busy} onClick={create}>创建</button>
        </div>
      </Card>
      <Card title="客户列表" desc="本人客户过滤（salesId 归属）· 渠道筛选" noPad>
        <div className="flex gap8 wrap" style={{ padding: '10px 14px' }}>
          <input className="inp" style={{ width: 140 }} placeholder="渠道" value={channel} onChange={e => setChannel(e.target.value)} />
          <input className="inp" style={{ width: 160 }} placeholder="归属销售" value={salesId} onChange={e => setSalesId(e.target.value)} />
        </div>
        <ErrorBox err={err} />
        {items && items.length === 0 && !err && <EmptyBox icon="👥" title="暂无客户" desc="创建首个客户，或调整筛选条件" />}
        {items && items.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>名称</th><th>渠道</th><th>部门</th><th>归属销售</th><th>租户</th><th>状态</th></tr></thead>
            <tbody>{items.map(c => (
              <tr key={c.id}><td className="cell-main">{c.name}</td><td>{c.channel}</td><td className="sub">{c.department || '-'}</td><td className="mono">{c.salesId || '-'}</td><td className="mono">{c.tenantId}</td><td><StatusTag status={c.status} /></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
    </>
  );
}

export function OpportunityPage({ notify }: PageProps) {
  const [items, setItems] = useState<Opportunity[] | null>(null);
  const [err, setErr] = useState('');
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ customerId: '', salesId: '', modelId: '', concurrency: '', inputPeakTps: '', outputPeakTps: '', serviceWindowStart: '', serviceWindowEnd: '', growthHint: '', isolation: '', ttft: '', outputSpeed: '', probability: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');

  const load = useCallback(() => {
    setErr('');
    m2List<Opportunity>('/api/v2/opportunities' + buildQuery({ status, limit: 50 })).then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, [status]);
  useEffect(() => { load(); }, [load]);

  const create = async () => {
    if (!f.customerId.trim() || !f.reason.trim()) { notify('客户与原因必填', 'warn'); return; }
    setBusy(true);
    try {
      await m2Write<Opportunity>('/api/v2/opportunities', {
        customerId: f.customerId, salesId: f.salesId, modelId: f.modelId,
        concurrency: Number(f.concurrency) || undefined, inputPeakTps: Number(f.inputPeakTps) || 0,
        outputPeakTps: Number(f.outputPeakTps) || 0, serviceWindowStart: f.serviceWindowStart, serviceWindowEnd: f.serviceWindowEnd,
        growthHint: f.growthHint, isolation: f.isolation, ttft: f.ttft, outputSpeed: f.outputSpeed,
        probability: f.probability || undefined, reason: f.reason,
      }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('已创建商机（P01 收集完成）', 'ok'); setOpen(false); load();
    } catch (e) { notify(errText(e) + (isConflict(e) ? '（可重试）' : ''), isConflict(e) ? 'warn' : 'err'); }
    finally { setBusy(false); }
  };
  const P = (p: Partial<typeof f>) => setF(s => ({ ...s, ...p }));

  return (
    <>
      <M2Head title="商机" desc="P01 收集：并发/上下文/峰值/时窗/隔离/模型/TTFT/输出速度/增长 · /api/v2/opportunities · opportunity.read" actions={<button className="btn pri" onClick={() => setOpen(true)}>＋ 新建商机</button>} />
      <Card title="商机列表" desc="按状态筛选" noPad>
        <div className="flex gap8 wrap" style={{ padding: '10px 14px' }}>
          <select className="inp" value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">全部状态</option>
            {['draft', 'qualified', 'quoted', 'won', 'lost'].map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <ErrorBox err={err} />
        {items && items.length === 0 && !err && <EmptyBox icon="🎯" title="暂无商机" desc="点击「新建商机」录入 P01 收集项" />}
        {items && items.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>客户</th><th>模型</th><th className="num">峰值</th><th>时窗</th><th>隔离</th><th>TTFT/输出速度</th><th>概率</th><th>状态</th></tr></thead>
            <tbody>{items.map(o => (
              <tr key={o.id}><td className="mono">{o.customerId}</td><td className="mono">{o.modelId || '-'}</td><td><DualSpec inputTps={o.inputPeakTps} outputTps={o.outputPeakTps} compact /></td><td className="sub">{o.serviceWindowStart ? new Date(o.serviceWindowStart).toLocaleDateString('zh-CN') : '-'}~{o.serviceWindowEnd ? new Date(o.serviceWindowEnd).toLocaleDateString('zh-CN') : '-'}</td><td className="sub">{o.isolation || '-'}</td><td className="sub">{o.ttft || '-'} / {o.outputSpeed || '-'}</td><td className="sub">{o.probability ? (Number(o.probability) * 100).toFixed(0) + '%' : '-'}</td><td><StatusTag status={o.status} /></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
      <Modal open={open} title="新建商机（P01 收集项）" size="lg" onClose={() => setOpen(false)} footer={<><button className="btn" onClick={() => setOpen(false)}>取消</button><button className="btn pri" disabled={busy} onClick={create}>创建</button></>}>
        <div className="grid2">
          <Field label="客户 customerId" req><input className="inp w-full" value={f.customerId} onChange={e => P({ customerId: e.target.value })} /></Field>
          <Field label="归属销售 salesId"><input className="inp w-full" value={f.salesId} onChange={e => P({ salesId: e.target.value })} /></Field>
          <Field label="模型 modelId"><input className="inp w-full" value={f.modelId} onChange={e => P({ modelId: e.target.value })} /></Field>
          <Field label="并发 concurrency"><input className="inp w-full" type="number" value={f.concurrency} onChange={e => P({ concurrency: e.target.value })} /></Field>
          <Field label="输入峰值 inputPeakTps"><input className="inp w-full" type="number" value={f.inputPeakTps} onChange={e => P({ inputPeakTps: e.target.value })} /></Field>
          <Field label="输出峰值 outputPeakTps"><input className="inp w-full" type="number" value={f.outputPeakTps} onChange={e => P({ outputPeakTps: e.target.value })} /></Field>
          <Field label="服务窗开始"><input className="inp w-full" placeholder="RFC3339" value={f.serviceWindowStart} onChange={e => P({ serviceWindowStart: e.target.value })} /></Field>
          <Field label="服务窗结束"><input className="inp w-full" placeholder="RFC3339" value={f.serviceWindowEnd} onChange={e => P({ serviceWindowEnd: e.target.value })} /></Field>
          <Field label="增长提示"><input className="inp w-full" value={f.growthHint} onChange={e => P({ growthHint: e.target.value })} /></Field>
          <Field label="隔离级别"><input className="inp w-full" value={f.isolation} onChange={e => P({ isolation: e.target.value })} /></Field>
          <Field label="TTFT"><input className="inp w-full" value={f.ttft} onChange={e => P({ ttft: e.target.value })} /></Field>
          <Field label="单请求输出速度"><input className="inp w-full" value={f.outputSpeed} onChange={e => P({ outputSpeed: e.target.value })} /></Field>
          <Field label="概率 (0..1)"><input className="inp w-full" value={f.probability} onChange={e => P({ probability: e.target.value })} /></Field>
          <Field label="原因 reason" req><input className="inp w-full" value={f.reason} onChange={e => P({ reason: e.target.value })} /></Field>
        </div>
      </Modal>
    </>
  );
}

/* ---------- 需求录入与标准化 ---------- */

/** T01 标准化规则：三种输入 → 相同双维。derivation 记录来源，ruleVersion 记录规则版本。 */
function normalize(src: RequirementInput): ServiceSpec {
  let inputTps = 0, outputTps = 0;
  if (src.kind === 'independent') { inputTps = src.inputTps || 0; outputTps = src.outputTps || 0; }
  else if (src.kind === 'ratio') {
    outputTps = src.outputTps || 0;
    const m = /^(\d+):(\d+)$/.exec(src.ioRatio || '');
    inputTps = m ? Math.round(outputTps * (Number(m[1]) / Number(m[2]))) : outputTps;
  } else {
    inputTps = (src.units || 0) * (src.unitInputTps || 0);
    outputTps = (src.units || 0) * (src.unitOutputTps || 0);
  }
  return { inputTps, outputTps, derivation: src.kind, ruleVersion: 'M2-T01-v1' };
}

export function RequirementPage({ notify, go }: PageProps) {
  const [items, setItems] = useState<{ id: string; customerId: string; source: RequirementInput; spec: ServiceSpec; status: string }[] | null>(null);
  const [err, setErr] = useState('');
  const [kind, setKind] = useState<'independent' | 'ratio' | 'units'>('independent');
  const [src, setSrc] = useState<RequirementInput>({ kind: 'independent', inputTps: 50000, outputTps: 10000 });
  const [customerId, setCustomerId] = useState('');
  const [reason, setReason] = useState('');
  const [spec, setSpec] = useState<ServiceSpec | null>(null);
  const [saveSim, setSaveSim] = useState(false);
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');

  const load = useCallback(() => {
    setErr('');
    m2List<any>('/api/v2/requirements' + buildQuery({ limit: 50 })).then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, []);
  useEffect(() => { load(); }, [load]);

  const setS = (p: Partial<RequirementInput>) => {
    // 切换 kind 时给三种规格预填默认用例（独立 50k/10k、比例 5:1、10×5k/1k）。
    const next = { ...src, ...p };
    if (p.kind && p.kind !== src.kind) {
      if (p.kind === 'independent') next.inputTps = 50000, next.outputTps = 10000;
      else if (p.kind === 'ratio') { next.outputTps = 10000; next.ioRatio = '5:1'; }
      else { next.units = 10; next.unitInputTps = 5000; next.unitOutputTps = 1000; }
    }
    setSrc(next);
  };

  const preview = () => {
    const s = normalize(src);
    setSpec(s);
    // 尝试后端标准化（只读模拟），未接线时回退本地折算预览。
    m2Simulate<ServiceSpec>('/api/v2/requirements/normalize', { source: src })
      .then(remote => { setSpec(remote || s); setSaveSim(false); })
      .catch(() => { setSpec(s); setSaveSim(true); });
  };

  const save = async () => {
    if (!customerId.trim() || !reason.trim()) { notify('客户与原因必填', 'warn'); return; }
    const s = spec || normalize(src);
    setBusy(true);
    try {
      await m2Write('/api/v2/requirements', { customerId, source: src, spec: s, reason }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('需求已录入（标准化双维）', 'ok'); load();
    } catch (e) { notify(errText(e) + (isConflict(e) ? '（可重试）' : ''), isConflict(e) ? 'warn' : 'err'); }
    finally { setBusy(false); }
  };

  return (
    <>
      <M2Head title="需求录入与标准化" desc="三种商务规格 → 相同双维（独立 50k/10k · 比例 5:1 · 10×5k/1k），保留原始规格与折算来源/规则版本 · /api/v2/requirements · requirement.read" />
      <Card title="需求录入（三规格其一）" className="mb16">
        <div className="flex-c gap8" style={{ marginBottom: 12 }}>
          <button className={`btn sm ${kind === 'independent' ? 'pri' : ''}`} onClick={() => setS({ kind: 'independent' })}>独立吞吐</button>
          <button className={`btn sm ${kind === 'ratio' ? 'pri' : ''}`} onClick={() => setS({ kind: 'ratio' })}>输入:输出比例</button>
          <button className={`btn sm ${kind === 'units' ? 'pri' : ''}`} onClick={() => setS({ kind: 'units' })}>标准单元</button>
        </div>
        <div className="flex gap8 wrap">
          {kind === 'independent' && (<>
            <input className="inp" type="number" style={{ width: 160 }} placeholder="输入 Token/s" value={src.inputTps || ''} onChange={e => setS({ inputTps: Number(e.target.value) })} />
            <input className="inp" type="number" style={{ width: 160 }} placeholder="输出 Token/s" value={src.outputTps || ''} onChange={e => setS({ outputTps: Number(e.target.value) })} />
          </>)}
          {kind === 'ratio' && (<>
            <input className="inp" style={{ width: 120 }} placeholder="比例 5:1" value={src.ioRatio || ''} onChange={e => setS({ ioRatio: e.target.value })} />
            <input className="inp" type="number" style={{ width: 160 }} placeholder="输出 Token/s" value={src.outputTps || ''} onChange={e => setS({ outputTps: Number(e.target.value) })} />
          </>)}
          {kind === 'units' && (<>
            <input className="inp" type="number" style={{ width: 100 }} placeholder="单元数" value={src.units || ''} onChange={e => setS({ units: Number(e.target.value) })} />
            <input className="inp" type="number" style={{ width: 160 }} placeholder="每单元输入" value={src.unitInputTps || ''} onChange={e => setS({ unitInputTps: Number(e.target.value) })} />
            <input className="inp" type="number" style={{ width: 160 }} placeholder="每单元输出" value={src.unitOutputTps || ''} onChange={e => setS({ unitOutputTps: Number(e.target.value) })} />
          </>)}
          <button className="btn" onClick={preview}>标准化预览</button>
          <span className="sp" style={{ flex: 1 }} />
          <input className="inp" style={{ width: 180 }} placeholder="客户 customerId" value={customerId} onChange={e => setCustomerId(e.target.value)} />
          <input className="inp" style={{ width: 140 }} placeholder="原因" value={reason} onChange={e => setReason(e.target.value)} />
          <button className="btn pri" disabled={busy} onClick={save}>保存需求</button>
        </div>
      </Card>

      {saveSim && <div className="alert warn"><span className="ai">⚠️</span><div>后端未接线，以下为<b>本地折算预览</b>（规则 vM2-T01-v1），仅用于交互演示，不落库。</div></div>}

      {spec && (
        <Card title="标准化预览（双维）" className="mb16">
          <div className="flex-c gap8 mb12"><SimTag /><span className="sub">三种输入折算为同一双维，保留来源与规则版本</span></div>
          <div className="kpi-grid mb12">
            <KpiCard label="输入" value={spec.inputTps.toLocaleString()} unit="Token/s" />
            <KpiCard label="输出" value={spec.outputTps.toLocaleString()} unit="Token/s" />
            <KpiCard label="折算来源" value={kindLabel(spec.derivation || '')} unit={`规则 v${spec.ruleVersion}`} />
          </div>
          <div className="dl">
            <dt>原始规格</dt><dd className="mono">{sourceText(src)}</dd>
            <dt>标准化</dt><dd className="mono">{specSummary(spec)}</dd>
          </div>
        </Card>
      )}

      <Card title="需求列表" noPad>
        <ErrorBox err={err} />
        {items && items.length === 0 && !err && <EmptyBox icon="📐" title="暂无需求" desc="录入三种商务规格之一并保存" />}
        {items && items.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>客户</th><th>原始规格</th><th>标准化双维</th><th>来源/规则</th><th>状态</th></tr></thead>
            <tbody>{items.map(r => (
              <tr key={r.id}><td className="mono">{r.customerId}</td><td className="sub">{sourceText(r.source)}</td><td><DualSpec inputTps={r.spec.inputTps} outputTps={r.spec.outputTps} compact /></td><td className="sub">{kindLabel(r.spec.derivation || '')} · v{r.spec.ruleVersion}</td><td><StatusTag status={r.status} /></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
    </>
  );
}

/* ---------- 报价模拟与草稿 ---------- */

const SCENARIO_KIND: Record<string, string> = { economic: '经济（历史加权均值）', conservative: '保守（低位实测）', stress: '压力（最差合同负载/零命中）' };

export function QuotePage({ notify }: PageProps) {
  const [requirementId, setRequirementId] = useState('');
  const [priceBaseId, setPriceBaseId] = useState('');
  const [scenarios, setScenarios] = useState<QuoteScenario[] | null>(null);
  const [sim, setSim] = useState(false);
  const [saved, setSaved] = useState<{ id: string; version: string; scenarios: QuoteScenario[]; status: string }[] | null>(null);
  const [canSeeFinance, setCanSeeFinance] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');

  const loadSaved = useCallback(() => {
    m2List<any>('/api/v2/quotes' + buildQuery({ limit: 50 })).then(r => setSaved(r.items)).catch(() => setSaved(null));
  }, []);
  useEffect(() => { loadSaved(); }, [loadSaved]);

  const simulate = async () => {
    if (!requirementId.trim()) { notify('请输入需求 requirementId', 'warn'); return; }
    setErr('');
    try {
      const r = await m2Simulate<{ scenarios: QuoteScenario[] }>('/api/v2/quotes/simulate', { requirementId, priceBaseId });
      setScenarios(r.scenarios || []); setSim(true);
    } catch (e) { setErr(errText(e)); setScenarios(null); }
  };

  const saveDraft = async () => {
    if (!requirementId.trim() || !priceBaseId.trim()) { notify('需求与价格版本必填', 'warn'); return; }
    setBusy(true);
    try {
      await m2Write('/api/v2/quotes', { requirementId, priceBaseId, reason: '报价草稿保存' }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('报价草稿已保存', 'ok'); loadSaved();
    } catch (e) { notify(errText(e) + (isConflict(e) ? '（可重试）' : ''), isConflict(e) ? 'warn' : 'err'); }
    finally { setBusy(false); }
  };

  return (
    <>
      <M2Head title="报价模拟与草稿" desc={`三种缓存情景（交期/成本/毛利/假设/缺口/有效期）· ${SIM_NOTE} · /api/v2/quotes · quote.read（成本/毛利单独授权）`}
        actions={<label className="chk-row" style={{ margin: 0 }}><input type="checkbox" checked={canSeeFinance} onChange={e => setCanSeeFinance(e.target.checked)} /> 显示成本/毛利（已获财务分授）</label>} />
      <Card title="报价模拟" desc="输入需求与价格版本，输出三种缓存情景；只读模拟不占用产能、不落业务态" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 240 }} placeholder="需求 requirementId" value={requirementId} onChange={e => setRequirementId(e.target.value)} />
          <input className="inp" style={{ width: 220 }} placeholder="价格版本 priceBaseId" value={priceBaseId} onChange={e => setPriceBaseId(e.target.value)} />
          <button className="btn pri" onClick={simulate}>模拟</button>
          <button className="btn" disabled={busy} onClick={saveDraft}>保存报价草稿</button>
        </div>
        <div className="sub mt8">模拟不改变业务状态；缺必填条款（时窗/规格/价格版本/保底/SLA）将 422 禁止正式生效。</div>
      </Card>

      <ErrorBox err={err} />
      {sim && scenarios && <div className="alert info"><span className="ai">ℹ️</span><div><SimTag /> 以下报价为<b>缓存情景投影</b>，未占用产能、未落业务态。</div></div>}

      {scenarios && scenarios.length === 0 && <EmptyBox icon="🧮" title="无可行情景" desc="三种缓存情景均无解（可查看缺口 shortfall）" />}

      {scenarios && scenarios.length > 0 && (
        <div className="grid3">
          {scenarios.map(s => (
            <Card key={s.kind} title={SCENARIO_KIND[s.kind] || s.kind} desc={`命中率 ${s.hitRatio ? (Number(s.hitRatio) * 100).toFixed(0) + '%' : '-'}`}>
              <div className="dl">
                <dt>交期</dt><dd className="sub">{s.leadTimeDays != null ? `${s.leadTimeDays} 天` : '-'}</dd>
                <dt>最早交付</dt><dd className="sub">{s.earliestDelivery ? new Date(s.earliestDelivery).toLocaleDateString('zh-CN') : '-'}</dd>
                <dt>成本</dt><dd><GuardedAmount canSee={canSeeFinance} value={s.cost} unit=" 元" /></dd>
                <dt>毛利</dt><dd><GuardedAmount canSee={canSeeFinance} value={s.profit} unit=" 元" /></dd>
                {s.shortfall && <><dt>缺口</dt><dd className="mono" style={{ color: 'var(--err)' }}>{s.shortfall}</dd></>}
                <dt>有效期</dt><dd className="sub">{s.validUntil ? new Date(s.validUntil).toLocaleString('zh-CN') : '-'}</dd>
                <dt>假设</dt><dd className="sub">{s.assumptions || '-'}</dd>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Card title="已保存报价草稿" className="mt16" noPad>
        {saved && saved.length === 0 && <EmptyBox icon="📄" title="暂无报价草稿" desc="保存模拟结果后在此查看" />}
        {saved && saved.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>ID</th><th>版本</th><th>情景数</th><th>状态</th><th></th></tr></thead>
            <tbody>{saved.map(q => (
              <tr key={q.id}><td className="mono">{q.id}</td><td className="mono">{q.version}</td><td className="num">{q.scenarios?.length || 0}</td><td><StatusTag status={q.status} /></td><td><button className="btn sm" onClick={() => { setScenarios(q.scenarios); setSim(false); }}>查看情景</button></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
    </>
  );
}

/* ---------- 价格基础 ---------- */

const RULE_KIND: Record<string, string> = { standard: '标准价', contractFixed: '固定成交价', agreement: '协议价', discount: '折扣', timeOfUse: '分时价(留M3)', tier: '阶梯价(留M3)' };

export function PricePage({ notify }: PageProps) {
  const [items, setItems] = useState<PriceBase[] | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ skuCode: '', version: 'v1', ruleKind: 'standard', inputRate: '', hitRate: '', outputRate: '', factor: '', discount: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');
  const load = useCallback(() => {
    setErr('');
    m2List<PriceBase>('/api/v2/prices' + buildQuery({ limit: 50 })).then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, []);
  useEffect(() => { load(); }, [load]);
  const P = (p: Partial<typeof f>) => setF(s => ({ ...s, ...p }));
  const isFixed = f.ruleKind === 'contractFixed';

  const create = async () => {
    if (!f.skuCode.trim() || !f.reason.trim()) { notify('SKU 与原因必填', 'warn'); return; }
    const rules: PriceRule[] = [{ kind: f.ruleKind, inputRate: f.inputRate || undefined, hitRate: f.hitRate || undefined, outputRate: f.outputRate || undefined, factor: f.factor || undefined, discount: isFixed ? undefined : f.discount || undefined }];
    setBusy(true);
    try {
      await m2Write<PriceBase>('/api/v2/prices', { skuCode: f.skuCode, version: f.version, scope: { factoryId: 'factory-default', tenantId: '', projectId: '', resourceId: '' }, rules, reason: f.reason }, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('价格基础已发布（草稿）', 'ok'); setOpen(false); load();
    } catch (e) { notify(errText(e) + (isConflict(e) ? '（可重试）' : ''), isConflict(e) ? 'warn' : 'err'); }
    finally { setBusy(false); }
  };

  return (
    <>
      <M2Head title="价格基础" desc="SKU 价格基础版本与 rules（固定价关闭额外折扣）· 定时生效/阶梯执行留 M3 · /api/v2/prices · price.read" actions={<button className="btn pri" onClick={() => setOpen(true)}>＋ 新建价格基础</button>} />
      <Card title="价格基础列表" noPad>
        <ErrorBox err={err} />
        {items && items.length === 0 && !err && <EmptyBox icon="💰" title="暂无价格基础" desc="创建 SKU 价格版本（price.read 授权）" />}
        {items && items.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>SKU</th><th>版本</th><th>规则</th><th className="num">输入价</th><th className="num">命中价</th><th className="num">输出价</th><th>待定(M3)</th><th>状态</th></tr></thead>
            <tbody>{items.map(p => (
              <tr key={p.id}>
                <td className="cell-main">{p.skuCode}</td><td className="mono">{p.version}</td>
                <td className="sub">{p.rules.map(r => RULE_KIND[r.kind] || r.kind).join('、')}</td>
                <td className="num">{p.rules[0]?.inputRate || '-'}</td><td className="num">{p.rules[0]?.hitRate || '-'}</td><td className="num">{p.rules[0]?.outputRate || '-'}</td>
                <td className="sub">{p.rules.some(r => r.kind === 'timeOfUse' || r.kind === 'tier' || r.effectiveAt || r.stepFrom) ? (<span className="tag warn">留 M3</span>) : '-'}</td>
                <td><StatusTag status={p.status} /></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
      <Modal open={open} title="新建价格基础（rules）" size="lg" onClose={() => setOpen(false)} footer={<><button className="btn" onClick={() => setOpen(false)}>取消</button><button className="btn pri" disabled={busy} onClick={create}>创建</button></>}>
        <div className="grid2">
          <Field label="SKU 代码" req><input className="inp w-full" value={f.skuCode} onChange={e => P({ skuCode: e.target.value })} /></Field>
          <Field label="版本"><input className="inp w-full" value={f.version} onChange={e => P({ version: e.target.value })} /></Field>
          <Field label="规则类型" req>
            <select className="inp w-full" value={f.ruleKind} onChange={e => P({ ruleKind: e.target.value })}>
              {Object.keys(RULE_KIND).map(k => <option key={k} value={k}>{RULE_KIND[k]}</option>)}
            </select>
          </Field>
          <Field label="输入价 inputRate (元/百万)"><input className="inp w-full" value={f.inputRate} onChange={e => P({ inputRate: e.target.value })} /></Field>
          <Field label="命中价 hitRate"><input className="inp w-full" value={f.hitRate} onChange={e => P({ hitRate: e.target.value })} /></Field>
          <Field label="输出价 outputRate"><input className="inp w-full" value={f.outputRate} onChange={e => P({ outputRate: e.target.value })} /></Field>
          <Field label="系数 factor (缺省 1)"><input className="inp w-full" value={f.factor} onChange={e => P({ factor: e.target.value })} /></Field>
          <Field label="折扣 discount" hint={isFixed ? '固定成交价关闭额外折扣' : undefined}><input className="inp w-full" disabled={isFixed} value={f.discount} onChange={e => P({ discount: e.target.value })} /></Field>
          <Field label="原因 reason" req><input className="inp w-full" value={f.reason} onChange={e => P({ reason: e.target.value })} /></Field>
        </div>
        {isFixed && <div className="alert warn"><span className="ai">⚠️</span><div>固定成交价（contractFixed）将<b>关闭额外折扣</b>。</div></div>}
        <div className="sub mt8">定时生效（effectiveAt）、分时（timeOfUse）、阶梯执行（stepFrom）字段已预留，执行留 M3；M2 仅做报价/合同价格基础与权限动作底座。</div>
      </Modal>
    </>
  );
}