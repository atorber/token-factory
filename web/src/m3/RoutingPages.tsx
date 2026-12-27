// M3 生产调度：请求追踪、批量任务、策略版本、路由回放（R4/T09/T10/T11/T12）。
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, Field, KpiCard, Modal, StatusTag, ProgressBar, copyToClipboard } from '../components/ui';
import { genIdempotencyKey, fmt, fmtTokens } from '../api';
import { m3List, m3Write, m3WriteRouted, m3Simulate, m3Download, buildQuery, errText, isConflict } from './client';
import {
  M3Head, EmptyBox, ErrorBox, RiskModal, SimTag, IdemNote, UsageSourceTag, OutcomeTag, CoverageNote,
  MoneyCell, hitRatio, M3Status, StreamFaultNote,
} from './common';
import type { RequestTrace, BatchTask, BatchRow, PolicyVersion, ReplayInput, ReplayResult, Attempt } from './types';

/* ==================== 请求追踪（实时/请求 ID/尝试/延迟/用量/价格/成本） ==================== */

export function TracePage({ notify }: PageProps) {
  const [requestId, setRequestId] = useState('');
  const [trace, setTrace] = useState<RequestTrace | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [canSeeFinance, setCanSeeFinance] = useState(false);

  const load = useCallback(async (id: string) => {
    if (!id.trim()) { notify('请输入请求 ID', 'warn'); return; }
    setLoading(true); setErr(''); setTrace(null);
    try {
      const r = await m3List<RequestTrace>(`/api/v2/requests/${encodeURIComponent(id)}/trace`, { depth: 'attempts' });
      // 追踪接口可能返回单对象或含 items 的列表信封，向下兼容。
      const t: any = (r as any).request ? r : (r as any).items?.[0];
      setTrace(t || null);
      if (!t) notify('未找到该请求（后端未接线或请求不存在）', 'warn');
    } catch (e) { setErr(errText(e)); }
    finally { setLoading(false); }
  }, [notify]);

  useEffect(() => {
    // 最近实时请求：以 usage 列表首条为入口（后端未接线时为空态）。
    m3List<any>('/api/v2/usage', { limit: 1 }).then(r => {
      const key = r.items?.[0]?.requestId;
      if (key) setRequestId(key);
    }).catch(() => {});
  }, []);

  const r = trace?.request;
  const attempts = trace?.attempts || [];
  const decision = trace?.decision;

  return (
    <>
      <M3Head title="请求追踪（实时）" desc="按请求 ID 追踪受理→路由→尝试→用量→价格→成本 · GET /api/v2/requests/{id}/trace?depth=attempts · routing.trace / request.read（越权字段按权限隐藏）" />
      <Card title="查询请求" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 340 }} placeholder="请求 ID（requestId）" value={requestId} onChange={e => setRequestId(e.target.value)} />
          <button className="btn pri" disabled={loading} onClick={() => load(requestId)}>{loading ? '追踪中…' : '追踪'}</button>
          {requestId && <button className="btn ghost sm" onClick={() => copyToClipboard(requestId, notify)}>复制 ID</button>}
        </div>
        {requestId && <div className="sub mt8">流式中断显示请求 ID、已交付状态及核对入口。重试/重放不重复输出、不重复扣费（requestId 幂等）。</div>}
      </Card>

      <ErrorBox err={err} />
      {!trace && !err && !loading && <EmptyBox icon="🔎" title="输入请求 ID 追踪" desc="路由决策、各次尝试（延迟/用量/价格/成本）、失败/重试/部分交付标签；成本字段仅授权可见。" />}

      {r && (
        <Card title={`请求 · ${r.requestId}`} className="mb16" noPad>
          <div className="dl" style={{ padding: '14px' }}>
            <dt>状态</dt><dd><M3Status status={r.status} />{r.status === 'partial' && <span className="sub"> · 部分交付</span>}</dd>
            <dt>商品</dt><dd className="mono">{r.productId || '-'}</dd>
            <dt>服务项</dt><dd className="mono">{r.serviceItemId || '-'}</dd>
            <dt>项目</dt><dd className="mono">{r.projectId || '-'}</dd>
            <dt>受理时间</dt><dd className="sub">{r.acceptedAt ? new Date(r.acceptedAt).toLocaleString('zh-CN') : '-'}</dd>
            <dt>预算预占</dt><dd><MoneyCell canSee={canSeeFinance} value={r.budgetHold} /></dd>
          </div>
        </Card>
      )}

      {attempts.length > 0 && (
        <Card title="尝试与用量（成本追到每次尝试）" className="mb16" noPad>
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>#</th><th>结果</th><th className="num">TTFT</th><th className="num">TPOT</th><th className="num">输入</th><th className="num">命中</th><th className="num">输出</th><th>用量来源</th><th className="num">成本</th><th>失败原因</th></tr></thead>
            <tbody>{attempts.map((a: Attempt) => (
              <tr key={`${a.requestId}-${a.attemptNo}`}>
                <td className="num">{a.attemptNo}</td>
                <td><OutcomeTag outcome={a.outcome} partial={a.partialDelivered} /></td>
                <td className="num sub">{a.ttft ?? '-'}</td>
                <td className="num sub">{a.tpot ?? '-'}</td>
                <td className="num">{a.usage ? fmt(a.usage.inputTokens) : '-'}</td>
                <td className="num">{a.usage ? fmt(a.usage.hitTokens) : '-'} {a.usage?.inputTokens ? <span className="sub">({((a.usage.hitTokens / a.usage.inputTokens) * 100).toFixed(1)}%)</span> : null}</td>
                <td className="num">{a.usage ? fmt(a.usage.outputTokens) : '-'}</td>
                <td>{a.usage ? <UsageSourceTag source={a.usage.source} /> : '-'}</td>
                <td className="num"><MoneyCell canSee={canSeeFinance} value={a.cost} /></td>
                <td className="sub">{a.failureReason || (a.outcome === 'failed' ? '失败尝试成本保留' : '-')}</td>
              </tr>
            ))}</tbody>
          </table></div>
          <div className="sub" style={{ padding: '0 14px 14px' }}>失败/重试/部分交付以标签标注；流式已交付后失败不拼另一模型回答，失败尝试成本保留。成本/金额列按财务分授显示（admin 无隐式财务权）。</div>
        </Card>
      )}

      {decision && (
        <Card title="路由决策（筛选依据与排除原因）" className="mb16" noPad>
          <div className="dl" style={{ padding: '14px' }}>
            <dt>策略版本</dt><dd className="mono">{decision.policyVersion}</dd>
            <dt>选定组</dt><dd className="mono">{decision.chosenGroup || '-'}</dd>
            <dt>备选组</dt><dd className="mono">{decision.alternateGroups?.length ? decision.alternateGroups.join(', ') : '-'}</dd>
            <dt>缓存估算</dt><dd className="mono">{decision.cacheEstimate || '-'}</dd>
          </div>
          {decision.candidates?.length > 0 && (
            <div className="tbl-wrap"><table className="tbl">
              <thead><tr><th>候选</th><th className="num">归一分值</th><th className="num">缓存估算</th></tr></thead>
              <tbody>{decision.candidates.map((c, i) => (
                <tr key={i}><td className="mono">{c.lineId || c.groupId || '-'}</td><td className="num">{c.normalizedScore}</td><td className="num">{c.cacheEstimate ?? '-'}</td></tr>
              ))}</tbody>
            </table></div>
          )}
          {decision.exclusions?.length > 0 && (
            <div className="sub" style={{ padding: '0 14px 14px' }}>
              排除原因：{decision.exclusions.map((x, i) => <span key={i} className="tag ghost" style={{ marginRight: 6 }}>{x.stage}: {x.reason}</span>)}
            </div>
          )}
        </Card>
      )}

      {r && r.status === 'partial' && <StreamFaultNote requestId={r.requestId} />}
    </>
  );
}

/* ==================== 批量任务（提交/列表/重试/取消/下载） ==================== */

const BATCH_STATUS = ['', 'validating', 'queued', 'running', 'completed', 'partialFailed', 'cancelled'];

export function BatchPage({ notify }: PageProps) {
  const [items, setItems] = useState<BatchTask[] | null>(null);
  const [err, setErr] = useState('');
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ inputFileRef: '', windowEnd: '', tenantId: '', projectId: '', reason: '' });
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<BatchTask | null>(null);
  const [rows, setRows] = useState<BatchRow[] | null>(null);
  const keyRef = useRef('');

  const load = useCallback(() => {
    setErr('');
    m3List<BatchTask>('/api/v2/batches' + buildQuery({ status: status || undefined, limit: 50 })).then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, [status]);
  useEffect(() => { load(); }, [load]);

  const submit = async () => {
    if (!f.inputFileRef.trim() || !f.tenantId.trim() || !f.reason.trim()) { notify('输入文件引用、租户与原因必填', 'warn'); return; }
    setBusy(true);
    try {
      await m3Write<{ taskId: string; status: string }>('/api/v2/batches',
        { inputFileRef: f.inputFileRef, windowEnd: f.windowEnd || undefined, tenantId: f.tenantId, projectId: f.projectId || undefined, reason: f.reason },
        { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('批量任务已受理（queued）', 'ok'); setOpen(false); load();
    } catch (e) { notify(errText(e) + (isConflict(e) ? '（保留业务键可重试）' : ''), isConflict(e) ? 'warn' : 'err'); }
    finally { setBusy(false); }
  };

  const openDetail = async (t: BatchTask) => {
    setDetail(t); setRows(null);
    try {
      // 行级检查点列表（接口未冻结时降级为空态）。
      const r = await m3List<BatchRow>(`/api/v2/batches/${t.id}/rows`);
      setRows(r.items);
    } catch { setRows([]); }
  };

  const act = async (id: string, path: string, body: unknown, ok: string) => {
    setBusy(true);
    try {
      await m3Write(path, body, { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify(ok, 'ok'); load(); if (detail) openDetail(detail);
    } catch (e) { notify(errText(e), 'err'); }
    finally { setBusy(false); }
  };

  const download = (t: BatchTask) => {
    m3Download(`/api/v2/batches/${t.id}/output`, {}, notify);
  };

  return (
    <>
      <M3Head title="批量任务" desc="提交输入文件/窗口、列表/状态/成功失败行、重启/重试失败行/取消余行、结果下载按权限 · /api/v2/batches · batch.write / batch.read" />
      <Card title="提交批量任务" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 240 }} placeholder="输入文件引用 inputFileRef" value={f.inputFileRef} onChange={e => setF({ ...f, inputFileRef: e.target.value })} />
          <input className="inp" style={{ width: 160 }} placeholder="租户 tenantId" value={f.tenantId} onChange={e => setF({ ...f, tenantId: e.target.value })} />
          <input className="inp" style={{ width: 160 }} placeholder="项目 projectId（可选）" value={f.projectId} onChange={e => setF({ ...f, projectId: e.target.value })} />
          <input className="inp" style={{ width: 200 }} type="datetime-local" title="窗口截止 windowEnd" value={f.windowEnd} onChange={e => setF({ ...f, windowEnd: e.target.value })} />
          <button className="btn pri" onClick={() => setOpen(true)}>提交</button>
        </div>
        <IdemNote />
      </Card>

      <Card title="任务列表" desc="按状态筛选" noPad>
        <div className="flex gap8 wrap" style={{ padding: '10px 14px' }}>
          <select className="inp" value={status} onChange={e => setStatus(e.target.value)}>
            {BATCH_STATUS.map(s => <option key={s} value={s}>{s || '全部状态'}</option>)}
          </select>
          <button className="btn ghost" onClick={load}>刷新</button>
        </div>
        <ErrorBox err={err} />
        {items && items.length === 0 && !err && <EmptyBox icon="📦" title="暂无批量任务" desc="提交输入文件与窗口截止时间创建批量任务。" />}
        {items && items.length > 0 && (
          <div className="tbl-wrap"><table className="tbl">
            <thead><tr><th>任务</th><th>状态</th><th className="num">总行</th><th className="num">完成</th><th className="num">失败</th><th>进度</th><th></th></tr></thead>
            <tbody>{items.map(t => (
              <tr key={t.id}>
                <td><span className="mono">{t.businessKey}</span><div className="sub">{t.inputFileRef}</div></td>
                <td><M3Status status={t.status} /></td>
                <td className="num">{fmt(t.totalRows)}</td>
                <td className="num">{fmt(t.doneRows)}</td>
                <td className="num" style={{ color: t.failedRows ? 'var(--err)' : undefined }}>{fmt(t.failedRows)}</td>
                <td style={{ width: 160 }}><ProgressBar value={t.totalRows ? t.doneRows / t.totalRows : 0} /></td>
                <td className="act">
                  <button className="link" onClick={() => openDetail(t)}>行状态</button>
                  {(t.status === 'partialFailed' || t.status === 'failed') && <button className="link" onClick={() => act(t.id, `/api/v2/batches/${t.id}/retry?failedOnly=true`, { reason: '重试失败行' }, '已提交重试（成功行复用不重复生产）')}>重试失败行</button>}
                  {['validating', 'queued', 'running'].includes(t.status) && <button className="link" onClick={() => act(t.id, `/api/v2/batches/${t.id}/cancel`, { reason: '取消余行' }, '已取消余行（仅未执行行）')}>取消余行</button>}
                  {t.status === 'completed' || t.status === 'partialFailed' ? <button className="link" onClick={() => download(t)}>结果下载</button> : null}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>

      {detail && (
        <Card title={`任务行状态 · ${detail.businessKey}`} className="mt16" noPad>
          <div className="sub" style={{ padding: '14px 14px 0' }}>
            行级检查点（BatchRow.idempotencyKey）：成功行复用结果不重复生产；取消仅停未执行行；已完成行费用保留。
          </div>
          {rows && rows.length === 0 && <EmptyBox icon="📄" title="行列表接口未接线" desc="后端 batch 行级查询未接时为空态。" />}
          {rows && rows.length > 0 && (
            <div className="tbl-wrap"><table className="tbl">
              <thead><tr><th className="num">行号</th><th>状态</th><th className="num">重试次数</th><th>请求 ID</th><th>失败原因</th></tr></thead>
              <tbody>{rows.map(rw => (
                <tr key={`${rw.batchTaskId}-${rw.rowNo}`}>
                  <td className="num">{rw.rowNo}</td><td><M3Status status={rw.status} /></td>
                  <td className="num">{rw.retryCount}</td><td className="mono">{rw.requestId || '-'}</td><td className="sub">{rw.failureReason || '-'}</td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </Card>
      )}

      <Modal open={open} title="提交批量任务" size="sm" onClose={() => setOpen(false)} footer={<>
        <button className="btn" onClick={() => setOpen(false)}>取消</button>
        <button className="btn pri" disabled={busy} onClick={submit}>提交</button>
      </>}>
        <Field label="输入文件引用" req><input className="inp w-full" value={f.inputFileRef} onChange={e => setF({ ...f, inputFileRef: e.target.value })} /></Field>
        <Field label="租户" req><input className="inp w-full" value={f.tenantId} onChange={e => setF({ ...f, tenantId: e.target.value })} /></Field>
        <Field label="窗口截止" hint="按每行实际受理时间锁价；缺省沿用契约约定"><input className="inp w-full" type="datetime-local" value={f.windowEnd} onChange={e => setF({ ...f, windowEnd: e.target.value })} /></Field>
        <Field label="操作原因（审计必填）" req><textarea className="inp w-full" rows={2} value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /></Field>
      </Modal>
    </>
  );
}

/* ==================== 策略版本（发布/版本/摘要/权重/界/熔断/回滚） ==================== */

export function PolicyPage({ notify }: PageProps) {
  const [items, setItems] = useState<PolicyVersion[] | null>(null);
  const [err, setErr] = useState('');
  const [version, setVersion] = useState('');
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ version: '', digest: '', scoreWeights: '{"quality":0.4,"cost":0.3,"latency":0.3}', reason: '' });
  const [busy, setBusy] = useState(false);
  const keyRef = useRef('');

  const load = useCallback(() => {
    setErr('');
    m3List<PolicyVersion>('/api/v2/policies' + buildQuery({ version: version || undefined, limit: 50 })).then(r => setItems(r.items)).catch(e => setErr(errText(e)));
  }, [version]);
  useEffect(() => { load(); }, [load]);

  const publish = async () => {
    if (!f.version.trim() || !f.digest.trim() || !f.reason.trim()) { notify('版本、摘要与原因必填', 'warn'); return; }
    let weights: unknown = {};
    try { weights = JSON.parse(f.scoreWeights); } catch { notify('scoreWeights 需为合法 JSON 对象', 'warn'); return; }
    setBusy(true);
    try {
      await m3Write<PolicyVersion>('/api/v2/policies/publish',
        { version: f.version, digest: f.digest, scoreWeights: weights, reason: f.reason },
        { idempotencyKey: keyRef.current || (keyRef.current = genIdempotencyKey()) });
      keyRef.current = ''; notify('策略版本已发布（版本追加不可变，回滚产生新版本）', 'ok'); setOpen(false); load();
    } catch (e) { notify(errText(e), 'err'); }
    finally { setBusy(false); }
  };

  return (
    <>
      <M3Head title="策略版本" desc="发布/版本/摘要/权重/界/熔断/回滚新版本、审计留痕、无审批任务 · /api/v2/policies(+publish) · routing.policy" />
      <Card title="策略列表" className="mb16">
        <div className="flex gap8 wrap">
          <input className="inp" style={{ width: 220 }} placeholder="版本 version" value={version} onChange={e => setVersion(e.target.value)} />
          <button className="btn" onClick={load}>查询</button>
          <button className="btn pri" onClick={() => setOpen(true)}>发布新版本</button>
        </div>
        <div className="sub mt8">策略版本追加不可变：digest 发布一致性摘要；回滚产生新版本、不改旧版。发布留痕（actorId/reason/traceId 同提交）。无审批任务。</div>
        <ErrorBox err={err} />
        {items && items.length === 0 && !err && <EmptyBox icon="🎛️" title="暂无策略版本" desc="发布路由策略（候选/评分/缓存亲和/熔断）后在此查看。" />}
        {items && items.length > 0 && (
          <div className="tbl-wrap mt8"><table className="tbl">
            <thead><tr><th>版本</th><th>摘要</th><th>评分权重</th><th className="num">熔断窗口</th><th className="num">半开探测</th><th>状态</th><th className="num">rev</th></tr></thead>
            <tbody>{items.map(p => (
              <tr key={p.id}>
                <td className="mono">{p.version}</td>
                <td className="mono" title={p.digest}>{p.digest.slice(0, 16)}…</td>
                <td className="sub">{Object.entries(p.scoreWeights || {}).map(([k, v]) => `${k}:${v}`).join(' ')}</td>
                <td className="num sub">{p.circuitWindow || '-'}</td>
                <td className="num">{p.halfOpenProbe ?? '-'}</td>
                <td><M3Status status={p.status} /></td>
                <td className="num">{p.revision}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>

      <Modal open={open} title="发布策略版本" size="lg" onClose={() => setOpen(false)} footer={<>
        <button className="btn" onClick={() => setOpen(false)}>取消</button>
        <button className="btn pri" disabled={busy} onClick={publish}>发布</button>
      </>}>
        <Field label="版本 version" req><input className="inp w-full" placeholder="v1.0.0" value={f.version} onChange={e => setF({ ...f, version: e.target.value })} /></Field>
        <Field label="摘要 digest" req hint="发布一致性摘要（权重/界/熔断等内容指纹）"><input className="inp w-full" placeholder="sha256:…" value={f.digest} onChange={e => setF({ ...f, digest: e.target.value })} /></Field>
        <Field label="评分权重 scoreWeights（JSON）" req hint="每项按策略版本固定上下界归一，缺测剔除后归一；全缺测回退静态权重 staticFallback"><textarea className="inp w-full" rows={3} value={f.scoreWeights} onChange={e => setF({ ...f, scoreWeights: e.target.value })} /></Field>
        <Field label="操作原因（审计必填）" req><textarea className="inp w-full" rows={2} value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /></Field>
      </Modal>
    </>
  );
}

/* ==================== 路由回放（脱敏样本/隔离/只读/不扣费/不占产能） ==================== */

const DEFAULT_SAMPLE = JSON.stringify({ service: 'chat', modelHint: 'smart', appId: 'app-sandbox' }, null, 2);

export function ReplayPage({ notify }: PageProps) {
  const [sample, setSample] = useState(DEFAULT_SAMPLE);
  const [oldPolicy, setOldPolicy] = useState('');
  const [newPolicy, setNewPolicy] = useState('');
  const [result, setResult] = useState<ReplayResult | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);

  const replay = async () => {
    let parsed: unknown;
    try { parsed = JSON.parse(sample); } catch { notify('脱敏样本需为合法 JSON 对象', 'warn'); return; }
    setLoading(true); setErr(''); setResult(null);
    try {
      const input: ReplayInput = {
        sample: parsed as Record<string, unknown>,
        oldPolicyVersion: oldPolicy || undefined,
        candidatePolicyVersion: newPolicy || undefined,
      };
      const r = await m3Simulate<ReplayResult>('/api/v2/routing/replay', input);
      setResult(r);
      notify('回放完成（隔离数据：不发真实推理/不扣费/不占产能）', 'ok');
    } catch (e) { setErr(errText(e)); }
    finally { setLoading(false); }
  };

  return (
    <>
      <M3Head title="路由回放" desc="脱敏样本、隔离/只读/不扣费/不占产能 · 候选/排除原因/评分/差异/覆盖率 · POST /api/v2/routing/replay · routing.replay" />
      <Card title="回放输入" className="mb16">
        <div className="flex gap8 wrap mb8">
          <input className="inp" style={{ width: 200 }} placeholder="旧策略版本（可选）" value={oldPolicy} onChange={e => setOldPolicy(e.target.value)} />
          <input className="inp" style={{ width: 200 }} placeholder="候选策略版本（可选）" value={newPolicy} onChange={e => setNewPolicy(e.target.value)} />
          <button className="btn pri" disabled={loading} onClick={replay}>{loading ? '回放中…' : '回放'}</button>
          <SimTag />
        </div>
        <Field label="脱敏样本特征（JSON，禁止密钥/正文键）" req>
          <textarea className="inp w-full" rows={5} value={sample} onChange={e => setSample(e.target.value)} />
        </Field>
        <div className="sub mt8">回放使用隔离数据，禁止真实推理、扣费和占用产能；不 emit 业务事件。缺少历史指标时标记样本覆盖率。</div>
      </Card>

      <ErrorBox err={err} />
      {!result && !err && !loading && <EmptyBox icon="🔁" title="输入脱敏样本并回放" desc="逐层展示排除原因、归一分值、缓存估算、最终资源组与备选顺序。" />}

      {result && (
        <>
          <Card title="回放结果" className="mb16" noPad>
            <div className="dl" style={{ padding: '14px' }}>
              <dt>策略版本</dt><dd className="mono">{result.policyVersion || '-'}</dd>
              <dt>选定组</dt><dd className="mono">{result.chosenGroup || '-'}</dd>
              <dt>备选顺序</dt><dd className="mono">{result.alternateGroups?.length ? result.alternateGroups.join(' > ') : '-'}</dd>
              <dt>缓存估算</dt><dd className="mono">{result.cacheEstimate || '-'}</dd>
              <dt>样本覆盖率</dt><dd><CoverageNote hits={result.coverageHits} total={result.coverageTotal} /></dd>
            </div>
            {result.candidates?.length > 0 && (
              <div className="tbl-wrap"><table className="tbl">
                <thead><tr><th>候选</th><th className="num">归一分值</th><th className="num">缓存估算</th></tr></thead>
                <tbody>{result.candidates.map((c, i) => (
                  <tr key={i}><td className="mono">{c.lineId || c.groupId || '-'}</td><td className="num">{c.normalizedScore}</td><td className="num">{c.cacheEstimate ?? '-'}</td></tr>
                ))}</tbody>
              </table></div>
            )}
            {result.exclusions?.length > 0 && (
              <div className="sub" style={{ padding: '0 14px 14px' }}>
                排除原因：{result.exclusions.map((x, i) => <span key={i} className="tag ghost" style={{ marginRight: 6 }}>{x.stage}: {x.reason}</span>)}
              </div>
            )}
            {result.diff && <div className="sub" style={{ padding: '0 14px 14px' }}>策略差异：<span className="mono">{JSON.stringify(result.diff)}</span></div>}
          </Card>
          {result.coverageTotal ? null : <CoverageNote />}
        </>
      )}
    </>
  );
}