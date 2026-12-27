import React, { useCallback, useState } from 'react';
import type { PageProps } from '../pages/ComputeModelPages';
import { Card, Drawer, Field, Modal, StatusTag } from '../components/ui';
import { m1Get, errText } from './client';
import {
  usePagedList, useM1Write, M1Head, M1Tag, EmptyBox, ErrorBox, hitRatioText, RiskModal, StatusSteps, writeRouted,
} from './common';
import type { RecipeVersion, BaselineRun, Baseline, GroupSpec, FeasiblePoint } from './types';

type Tab = 'recipes' | 'tests' | 'baselines';

const emptyGroup = (): GroupSpec => ({ role: 'full', machine: '', cardsPerReplica: 8, replicas: 1, precision: 'bf16' });

const RECIPE_STEPS: { key: string; label: string }[] = [
  { key: 'draft', label: '草稿' }, { key: 'testing', label: '测试中' }, { key: 'certified', label: '已认证' }, { key: 'retired', label: '已停用' },
];

export function QualityPage({ notify }: PageProps) {
  const [tab, setTab] = useState<Tab>('recipes');

  // 配方
  const [rq, setRq] = useState({ modelDigest: '', status: '' });
  const [arq, setArq] = useState({ modelDigest: '', status: '' });
  const recipes = usePagedList<RecipeVersion>('/api/v2/recipes', arq);
  const [createOpen, setCreateOpen] = useState(false);
  const [recipeForm, setRecipeForm] = useState({
    modelDigest: '', engineDigest: '', imageRef: '', tokenizerRef: '', topology: 'mixed',
    precision: 'bf16', parallelism: '1', reason: '',
  });
  const [groups, setGroups] = useState<GroupSpec[]>([emptyGroup()]);
  const recipeWrite = useM1Write();
  const [detail, setDetail] = useState<RecipeVersion | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  // 测试运行
  const [recipeId, setRecipeId] = useState('');
  const [runId, setRunId] = useState('');
  const [run, setRun] = useState<BaselineRun | null>(null);
  const [runErr, setRunErr] = useState('');
  const [runOpen, setRunOpen] = useState(false);
  const [runForm, setRunForm] = useState({
    scenario: '', modelVersion: '', tokenizerVersion: '', engineDigest: '', machine: '',
    cardCount: '', precision: 'bf16', parallel: '1', ioRatio: '', concurrency: '', warmup: '',
    observedWindow: '', repetitions: '1', errorRate: '', qualityResult: 'pass',
    latencyP50: '', latencyP95: '', latencyP99: '', targetHitRatio: '', reason: '',
  });
  const runWrite = useM1Write();

  // 基线
  const [bq, setBq] = useState({ scenario: '', status: '', recipeVersionId: '' });
  const [abq, setAbq] = useState({ scenario: '', status: '', recipeVersionId: '' });
  const baselines = usePagedList<Baseline>('/api/v2/baselines', abq);
  const [risk, setRisk] = useState<{ action: string; impacts: string[]; confirmLabel: string; exec: (reason: string) => Promise<void> } | null>(null);
  const [riskReason, setRiskReason] = useState('');
  const baseWrite = useM1Write();

  const loadRun = useCallback(async (id: string) => {
    if (!id.trim()) return;
    setRunErr('');
    try { setRun(await m1Get<BaselineRun>(`/api/v2/baseline-runs/${id.trim()}`)); }
    catch (e) { setRunErr(errText(e)); setRun(null); }
  }, []);

  const openDetail = async (r: RecipeVersion) => {
    setDetail(r);
    setDetailOpen(true);
    try { setDetail(await m1Get<RecipeVersion>(`/api/v2/recipes/${r.id}`)); } catch { /* 列表行即详情，忽略刷新失败 */ }
  };

  const setRecipeField = (p: Partial<typeof recipeForm>) => setRecipeForm(f => ({ ...f, ...p }));
  const setRunField = (p: Partial<typeof runForm>) => setRunForm(f => ({ ...f, ...p }));
  const setGroup = (i: number, p: Partial<GroupSpec>) => setGroups(gs => gs.map((g, j) => j === i ? { ...g, ...p } : g));

  const doCreateRecipe = async () => {
    if (!recipeForm.modelDigest.trim() || !recipeForm.engineDigest.trim() || !recipeForm.imageRef.trim() || !recipeForm.reason.trim()) {
      notify('模型摘要、引擎摘要、镜像与原因必填', 'warn');
      return;
    }
    if (recipeForm.topology === 'split' && groups.filter(g => g.role === 'p').length === 0 && groups.filter(g => g.role === 'd').length === 0) {
      notify('分离配方需同时配置 P 与 D 组', 'warn');
      return;
    }
    await recipeWrite.run(async (key) => {
      const res = await writeRouted<RecipeVersion>('/api/v2/recipes', {
        ...recipeForm,
        groupSpecs: groups.filter(g => g.machine.trim()),
        reason: recipeForm.reason.trim(),
      }, { slot: { get: () => key } }, notify);
      if (res) { setCreateOpen(false); recipes.reload(); }
    });
  };

  const doRunRecipe = async () => {
    if (!recipeId.trim() || !runForm.scenario.trim() || !runForm.machine.trim() || !runForm.reason.trim()) {
      notify('配方 ID、场景、机型与原因必填', 'warn');
      return;
    }
    await runWrite.run(async (key) => {
      const res = await writeRouted<{ taskId?: string; baselineRunId?: string; baselineRun?: BaselineRun }>(
        `/api/v2/recipes/${recipeId.trim()}/baseline-runs`,
        {
          ...runForm,
          cardCount: Number(runForm.cardCount) || 1,
          parallel: Number(runForm.parallel) || 1,
          concurrency: Number(runForm.concurrency) || 1,
          repetitions: Number(runForm.repetitions) || 1,
        },
        { slot: { get: () => key } }, notify
      );
      if (res) {
        setRunOpen(false);
        const id = res.baselineRunId || res.baselineRun?.id;
        if (id) { setRunId(id); void loadRun(id); }
        if (res.taskId) notify(`已发起压测，任务号 ${res.taskId}，可离页追踪`, 'ok');
      }
    });
  };

  const baselineAction = (b: Baseline, kind: 'publish' | 'retire') => {
    if (kind === 'publish') {
      setRisk({
        action: `发布基线 ${b.scenario}（配方 ${b.recipeVersionId}）为认证版本`,
        impacts: ['发布后证据（BaselineEvidence）不可变', '认证产能计入可售供给，需由同一窗口可行点覆盖', '旧同场景基线将失效，在用产线进入复核'],
        confirmLabel: '确认发布',
        exec: async (reason) => {
          await baseWrite.run(async (key) => {
            const res = await writeRouted<Baseline>(`/api/v2/baselines/${b.id}/publish`, {
              evidence: b.evidence || {}, thresholds: b.thresholds || {}, reason,
            }, { slot: { get: () => key } }, notify);
            if (res) { setRisk(null); setRiskReason(''); baselines.reload(); }
          });
        },
      });
    } else {
      setRisk({
        action: `停用基线 ${b.scenario}（配方 ${b.recipeVersionId}）`,
        impacts: ['历史证据保留，仅停用标记', '旧基线失效，需复测后方可重新认证', '在用产线将收到复核任务'],
        confirmLabel: '确认停用',
        exec: async (reason) => {
          await baseWrite.run(async (key) => {
            const res = await writeRouted<Baseline>(`/api/v2/baselines/${b.id}/retire`, { reason }, { slot: { get: () => key } }, notify);
            if (res) { setRisk(null); setRiskReason(''); baselines.reload(); }
          });
        },
      });
    }
    setRiskReason('');
  };

  return (
    <>
      <M1Head title="配方与 QA 基线" desc="配方版本、测试运行与报告、基线矩阵与发布/停用 · /api/v2/recipes · /api/v2/baseline-runs · /api/v2/baselines" />
      <div className="tabs">
        {([['recipes', '配方版本'], ['tests', '测试运行'], ['baselines', '基线矩阵']] as [Tab, string][]).map(([k, t]) => (
          <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{t}</button>
        ))}
      </div>

      {tab === 'recipes' && (
        <>
          <Card title="配方筛选" className="mb16">
            <div className="flex gap8 wrap">
              <input className="inp" style={{ width: 240 }} placeholder="模型摘要 modelDigest" value={rq.modelDigest} onChange={e => setRq(q => ({ ...q, modelDigest: e.target.value }))} />
              <select className="inp" value={rq.status} onChange={e => setRq(q => ({ ...q, status: e.target.value }))}>
                <option value="">全部状态</option>
                {['draft', 'testing', 'certified', 'retired'].map(s => <option key={s} value={s}>{s}</option>)}
              </select>
              <button className="btn pri" onClick={() => setArq(rq)}>查询</button>
              <button className="btn" onClick={() => { setRq({ modelDigest: '', status: '' }); setArq({ modelDigest: '', status: '' }); }}>清空</button>
              <span className="sp" style={{ flex: 1 }} />
              <button className="btn pri" onClick={() => setCreateOpen(true)}>＋ 新建配方版本</button>
            </div>
          </Card>
          <ErrorBox err={recipes.err} retry onRetry={recipes.reload} />
          <Card title={`配方版本${recipes.items ? `（${recipes.items.length}）` : ''}`} noPad>
            {recipes.items && recipes.items.length === 0 && (
              <EmptyBox icon="🧪" title="暂无配方" desc="保留模型摘要/引擎/镜像后可创建首版本" action={<button className="btn pri" onClick={() => setCreateOpen(true)}>＋ 新建配方版本</button>} />
            )}
            {recipes.items && recipes.items.length > 0 && (
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead><tr><th>模型摘要</th><th>引擎摘要</th><th>拓扑</th><th>精度</th><th>并行</th><th>组规格</th><th>状态</th><th></th></tr></thead>
                  <tbody>
                    {recipes.items.map(r => (
                      <tr key={r.id}>
                        <td className="mono cell-main" title={r.modelDigest}>{r.modelDigest.slice(0, 14)}</td>
                        <td className="mono" title={r.engineDigest}>{r.engineDigest.slice(0, 12)}</td>
                        <td>{r.topology === 'split' ? <M1Tag kind="brand" text="分离" /> : <M1Tag kind="info" text="混合" />}</td>
                        <td className="mono">{r.precision}</td>
                        <td className="num">{r.parallelism}</td>
                        <td className="sub">{(r.groupSpecs || []).map(g => `${g.role}:${g.machine}`).join('，') || '-'}</td>
                        <td><StatusTag status={r.status} /></td>
                        <td><button className="btn sm" onClick={() => openDetail(r)}>详情</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}

      {tab === 'tests' && (
        <>
          <div className="grid-sb" style={{ gridTemplateColumns: '1fr 340px' }}>
            <div>
              <ErrorBox err={runErr} />
              {run ? (
                <Card title="压测报告" desc={`${run.scenario} · ${run.status}`}>
                  <div className="mb12"><StatusTag status={run.status} /> {run.status === 'passed' ? <M1Tag kind="fresh" /> : run.status === 'failed' ? <M1Tag kind="err" text="未通过" /> : null}</div>
                  <div className="dl">
                    <dt>模型版本</dt><dd className="mono">{run.modelVersion || '-'}</dd>
                    <dt>Tokenizer</dt><dd className="mono">{run.tokenizerVersion || '-'}</dd>
                    <dt>引擎摘要</dt><dd className="mono">{run.engineDigest || '-'}</dd>
                    <dt>机型 / 卡数</dt><dd>{run.machine} × {run.cardCount}</dd>
                    <dt>精度 / 并行</dt><dd className="mono">{run.precision} · tp{run.parallel}</dd>
                    <dt>输入输出比</dt><dd className="mono">{run.ioRatio || '-'}</dd>
                    <dt>并发 / 重复</dt><dd>{run.concurrency} · ×{run.repetitions}</dd>
                    <dt>预热 / 观察窗</dt><dd className="sub">{run.warmup || '-'} / {run.observedWindow || '-'}</dd>
                    <dt>错误率</dt><dd className="mono">{run.errorRate || '0'}</dd>
                    <dt>时延 P50/P95/P99</dt><dd className="mono">{run.latencyP50}/{run.latencyP95}/{run.latencyP99}</dd>
                    <dt>目标 / 实测命中率</dt>
                    <dd className="flex gap8">{run.targetHitRatio ? `${(Number(run.targetHitRatio) * 100).toFixed(1)}%` : '-'} → {hitRatioText(run.measuredHitRatio, (run.feasiblePoints || []).reduce((a, p) => a + p.inputTps, 0) === 0)}</dd>
                    <dt>质量结果</dt><dd className="mono">{run.qualityResult || '-'}</dd>
                  </div>
                  <div className="hr" />
                  <div className="sub mb8">同一压测窗口可行点（inputTps / hitTps / outputTps；分离线含 P/D/KV 联测带宽）</div>
                  {(run.feasiblePoints || []).length === 0 ? (
                    <EmptyBox icon="∅" title="无样本" desc="零输入或未产生可行点，禁止跨场拼接销售" />
                  ) : (
                    <div className="tbl-wrap">
                      <table className="tbl">
                        <thead><tr><th className="num">inputTps</th><th className="num">hitTps</th><th className="num">outputTps</th><th>窗口起</th><th>窗口止</th></tr></thead>
                        <tbody>
                          {(run.feasiblePoints as FeasiblePoint[]).map((p, i) => (
                            <tr key={i}>
                              <td className="num">{p.inputTps}</td>
                              <td className="num">{p.hitTps}</td>
                              <td className="num">{p.outputTps}</td>
                              <td className="sub">{p.windowStart?.slice(11, 19) || p.windowStart}</td>
                              <td className="sub">{p.windowEnd?.slice(11, 19) || p.windowEnd}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Card>
              ) : (
                <EmptyBox icon="📐" title="尚未选择报告" desc="输入测试运行 ID 查看报告，或从右侧发起新压测" />
              )}
            </div>
            <div>
              <Card title="发起压测" desc="必填字段为契约冻结项">
                <input className="inp w-full mb8" placeholder="配方版本 ID recipeVersionId" value={recipeId} onChange={e => setRecipeId(e.target.value)} />
                <input className="inp w-full mb8" placeholder="报告 ID（已有则直接查询）" value={runId} onChange={e => setRunId(e.target.value)} />
                <div className="flex gap8">
                  <button className="btn" onClick={() => loadRun(runId)}>查询报告</button>
                  <button className="btn pri" onClick={() => setRunOpen(true)}>＋ 新建压测</button>
                </div>
              </Card>
            </div>
          </div>
        </>
      )}

      {tab === 'baselines' && (
        <>
          <Card title="基线矩阵筛选" className="mb16">
            <div className="flex gap8 wrap">
              <input className="inp" style={{ width: 170 }} placeholder="场景 scenario" value={bq.scenario} onChange={e => setBq(q => ({ ...q, scenario: e.target.value }))} />
              <input className="inp" style={{ width: 200 }} placeholder="配方版本 recipeVersionId" value={bq.recipeVersionId} onChange={e => setBq(q => ({ ...q, recipeVersionId: e.target.value }))} />
              <select className="inp" value={bq.status} onChange={e => setBq(q => ({ ...q, status: e.target.value }))}>
                <option value="">全部状态</option>
                {['draft', 'testing', 'certified', 'retired'].map(s => <option key={s} value={s}>{s}</option>)}
              </select>
              <button className="btn pri" onClick={() => setAbq(bq)}>查询</button>
              <button className="btn" onClick={() => { setBq({ scenario: '', status: '', recipeVersionId: '' }); setAbq({ scenario: '', status: '', recipeVersionId: '' }); }}>清空</button>
            </div>
          </Card>
          <ErrorBox err={baselines.err} retry onRetry={baselines.reload} />
          <Card title={`基线矩阵${baselines.items ? `（${baselines.items.length}）` : ''}`} noPad>
            {baselines.items && baselines.items.length === 0 && (
              <EmptyBox icon="📊" title="暂无基线" desc="在「测试运行」发起压测并发布后进入矩阵" />
            )}
            {baselines.items && baselines.items.length > 0 && (
              <div className="tbl-wrap">
                <table className="tbl">
                  <thead><tr><th>场景</th><th>配方</th><th>模型</th><th>引擎</th><th>拓扑</th><th>状态</th><th>停用原因</th><th></th></tr></thead>
                  <tbody>
                    {baselines.items.map(b => (
                      <tr key={b.id}>
                        <td className="cell-main">{b.scenario}</td>
                        <td className="mono">{b.recipeVersionId.slice(0, 12)}</td>
                        <td className="mono">{b.modelDigest?.slice(0, 12)}</td>
                        <td className="mono">{b.engineDigest?.slice(0, 10)}</td>
                        <td>{b.topology === 'split' ? <M1Tag kind="brand" text="分离" /> : <M1Tag kind="info" text="混合" />}</td>
                        <td><StatusTag status={b.status} /></td>
                        <td className="sub">{b.retireReason || '-'}</td>
                        <td>
                          <div className="flex gap6">
                            {b.status === 'certified' ? <button className="btn sm danger" onClick={() => baselineAction(b, 'retire')}>停用</button> : b.status !== 'retired' ? <button className="btn sm pri" onClick={() => baselineAction(b, 'publish')}>发布</button> : <span className="sub">已停用</span>}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}

      {/* 配方详情 */}
      <Drawer open={detailOpen} title="配方版本详情" sub={detail?.id} onClose={() => setDetailOpen(false)}>
        {detail && (
          <>
            <div className="mb12"><StatusSteps steps={RECIPE_STEPS} current={detail.status} /></div>
            <div className="dl">
              <dt>模型摘要</dt><dd className="mono">{detail.modelDigest}</dd>
              <dt>引擎摘要</dt><dd className="mono">{detail.engineDigest}</dd>
              <dt>镜像</dt><dd className="mono">{detail.imageRef}</dd>
              <dt>Tokenizer</dt><dd className="mono">{detail.tokenizerRef}</dd>
              <dt>拓扑</dt><dd>{detail.topology === 'split' ? '分离 (P/D/KV)' : '混合 (full)'}</dd>
              <dt>精度 / 并行</dt><dd className="mono">{detail.precision} · tp{detail.parallelism}</dd>
              <dt>缓存 / 上下文</dt><dd className="mono">{JSON.stringify(detail.cacheConfig ?? {})} / {JSON.stringify(detail.contextConfig ?? {})}</dd>
            </div>
            <div className="hr" />
            <div className="sub mb8">组规格（运行副本数由产线修订记录）</div>
            {(detail.groupSpecs || []).map((g, i) => (
              <div key={i} className="list-row">
                <span className="li-t"><span className="t">{g.role === 'full' ? '混合' : g.role.toUpperCase()}</span><span className="d">{g.machine}</span></span>
                <span className="li-r">{g.cardsPerReplica} 卡/副本 × {g.replicas} · {g.precision}</span>
              </div>
            ))}
          </>
        )}
      </Drawer>

      {/* 新建配方 */}
      <Modal open={createOpen} title="新建配方版本" size="lg" onClose={() => setCreateOpen(false)}
        footer={<><button className="btn" onClick={() => setCreateOpen(false)}>取消</button><button className="btn pri" disabled={recipeWrite.busy} onClick={doCreateRecipe}>创建配方</button></>}>
        <div className="grid2">
          <Field label="模型摘要 modelDigest" req><input className="inp w-full mono" value={recipeForm.modelDigest} onChange={e => setRecipeField({ modelDigest: e.target.value })} /></Field>
          <Field label="引擎摘要 engineDigest" req><input className="inp w-full mono" value={recipeForm.engineDigest} onChange={e => setRecipeField({ engineDigest: e.target.value })} /></Field>
          <Field label="镜像 imageRef" req><input className="inp w-full mono" value={recipeForm.imageRef} onChange={e => setRecipeField({ imageRef: e.target.value })} /></Field>
          <Field label="Tokenizer tokenizerRef"><input className="inp w-full mono" value={recipeForm.tokenizerRef} onChange={e => setRecipeField({ tokenizerRef: e.target.value })} /></Field>
          <Field label="拓扑" req>
            <select className="inp w-full" value={recipeForm.topology} onChange={e => setRecipeField({ topology: e.target.value })}>
              <option value="mixed">混合 (full 组)</option>
              <option value="split">分离 (P/D/KV 组)</option>
            </select>
          </Field>
          <Field label="精度 / 并行" req>
            <div className="flex gap8">
              <input className="inp f1" value={recipeForm.precision} onChange={e => setRecipeField({ precision: e.target.value })} />
              <input className="inp" style={{ width: 90 }} value={recipeForm.parallelism} onChange={e => setRecipeField({ parallelism: e.target.value })} />
            </div>
          </Field>
        </div>
        <div className="sub mb8 mt12">组规格组（分离线至少含 P 与 D）</div>
        {groups.map((g, i) => (
          <div key={i} className="flex gap8 wrap mb8">
            <select className="inp" style={{ width: 90 }} value={g.role} onChange={e => setGroup(i, { role: e.target.value })}>
              {['full', 'p', 'd', 'kv'].map(r => <option key={r} value={r}>{r}</option>)}
            </select>
            <input className="inp f1" placeholder="机型" value={g.machine} onChange={e => setGroup(i, { machine: e.target.value })} />
            <input className="inp" style={{ width: 90 }} type="number" placeholder="卡/副本" value={g.cardsPerReplica} onChange={e => setGroup(i, { cardsPerReplica: Number(e.target.value) })} />
            <input className="inp" style={{ width: 70 }} type="number" placeholder="副本" value={g.replicas} onChange={e => setGroup(i, { replicas: Number(e.target.value) })} />
            <select className="inp" style={{ width: 110 }} value={g.precision} onChange={e => setGroup(i, { precision: e.target.value })}>
              {['bf16', 'fp16', 'fp8', 'int8', 'int4'].map(p => <option key={p} value={p}>{p}</option>)}
            </select>
            {groups.length > 1 && <button className="btn sm danger" onClick={() => setGroups(gs => gs.filter((_, j) => j !== i))}>✕</button>}
          </div>
        ))}
        <button className="btn sm" onClick={() => setGroups(gs => [...gs, emptyGroup()])}>＋ 加一组</button>
        <Field label="原因 reason" req hint="必填，写入审计"><textarea className="inp w-full" rows={2} value={recipeForm.reason} onChange={e => setRecipeField({ reason: e.target.value })} /></Field>
      </Modal>

      {/* 新建压测 */}
      <Modal open={runOpen} title="发起压测" size="lg" onClose={() => setRunOpen(false)}
        footer={<><button className="btn" onClick={() => setRunOpen(false)}>取消</button><button className="btn pri" disabled={runWrite.busy} onClick={doRunRecipe}>发起压测</button></>}>
        <div className="sub mb8">目标：同一压测窗口内同时达标的输入/命中/输出点；分离线保留 P/D/KV 传输带宽。</div>
        <div className="grid2">
          <Field label="场景 scenario" req><input className="inp w-full" value={runForm.scenario} onChange={e => setRunField({ scenario: e.target.value })} /></Field>
          <Field label="模型版本" req><input className="inp w-full mono" value={runForm.modelVersion} onChange={e => setRunField({ modelVersion: e.target.value })} /></Field>
          <Field label="Tokenizer 版本"><input className="inp w-full mono" value={runForm.tokenizerVersion} onChange={e => setRunField({ tokenizerVersion: e.target.value })} /></Field>
          <Field label="引擎摘要"><input className="inp w-full mono" value={runForm.engineDigest} onChange={e => setRunField({ engineDigest: e.target.value })} /></Field>
          <Field label="机型" req><input className="inp w-full" value={runForm.machine} onChange={e => setRunField({ machine: e.target.value })} /></Field>
          <Field label="卡数 / 精度"><div className="flex gap8"><input className="inp f1" type="number" value={runForm.cardCount} onChange={e => setRunField({ cardCount: e.target.value })} /><input className="inp" style={{ width: 100 }} value={runForm.precision} onChange={e => setRunField({ precision: e.target.value })} /></div></Field>
          <Field label="并行 / 并发"><div className="flex gap8"><input className="inp f1" value={runForm.parallel} onChange={e => setRunField({ parallel: e.target.value })} /><input className="inp f1" value={runForm.concurrency} onChange={e => setRunField({ concurrency: e.target.value })} /></div></Field>
          <Field label="输入输出比 ioRatio"><input className="inp w-full" placeholder="如 1.5" value={runForm.ioRatio} onChange={e => setRunField({ ioRatio: e.target.value })} /></Field>
          <Field label="预热 / 观察窗"><div className="flex gap8"><input className="inp f1" placeholder="warmup" value={runForm.warmup} onChange={e => setRunField({ warmup: e.target.value })} /><input className="inp f1" placeholder="observedWindow" value={runForm.observedWindow} onChange={e => setRunField({ observedWindow: e.target.value })} /></div></Field>
          <Field label="重复次数 / 错误率"><div className="flex gap8"><input className="inp f1" type="number" value={runForm.repetitions} onChange={e => setRunField({ repetitions: e.target.value })} /><input className="inp f1" placeholder="errorRate" value={runForm.errorRate} onChange={e => setRunField({ errorRate: e.target.value })} /></div></Field>
          <Field label="目标命中率"><input className="inp w-full" placeholder="如 0.70" value={runForm.targetHitRatio} onChange={e => setRunField({ targetHitRatio: e.target.value })} /></Field>
          <Field label="时延 P50/P95/P99"><input className="inp w-full" placeholder="如 120/180/240(ms)" value={runForm.latencyP50} onChange={e => setRunField({ latencyP50: e.target.value })} /></Field>
          <Field label="质量结果"><input className="inp w-full" value={runForm.qualityResult} onChange={e => setRunField({ qualityResult: e.target.value })} /></Field>
        </div>
        <Field label="原因 reason" req><textarea className="inp w-full" rows={2} value={runForm.reason} onChange={e => setRunField({ reason: e.target.value })} /></Field>
      </Modal>

      <RiskModal
        open={!!risk}
        risk={risk ? { action: risk.action, impacts: risk.impacts, confirmLabel: risk.confirmLabel } : null}
        reason={riskReason}
        busy={baseWrite.busy}
        onReason={setRiskReason}
        onClose={() => { setRisk(null); setRiskReason(''); }}
        onConfirm={(reason) => { if (risk) void risk.exec(reason); }}
      />
    </>
  );
}