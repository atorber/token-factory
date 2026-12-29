import { useMemo, useState } from 'react';
import { PageHeader, Panel, Metric, Badge, Tabs, EmptyState, Btn } from '../../components/ui';
import { useV4Store, getRole } from '../../mock/store';
import {
  resolveAnalyticsWindow,
  qualityAnalytics,
  type LatencySummary,
  type QualityRow,
} from '../../mock/ops';
import { formatInt, formatMs, formatPercent, fmtTime as formatTime } from '../../format';
import {
  AnalyticsRangeBar,
  MissingCell,
  CompareHint,
  ExportControls,
  useAnalyticsRange,
  goAnalytics,
  shortTime,
} from './shared';

function LatencyCells({ s }: { s: LatencySummary }) {
  return (
    <>
      <td className="num">{s.mean != null ? formatMs(s.mean) : <MissingCell reason={s.note} />}</td>
      <td className="num">{s.p50 != null ? formatMs(s.p50) : <MissingCell reason={s.note} />}</td>
      <td className="num">{s.p95 != null ? formatMs(s.p95) : <MissingCell reason={s.note} />}</td>
      <td className="num">{s.p99 != null ? formatMs(s.p99) : <MissingCell reason={s.note} />}</td>
      <td className="num">{s.sampleCount}</td>
      <td>{s.note}</td>
    </>
  );
}

export default function P26Page() {
  const state = useV4Store();
  const role = getRole();
  const { range, setRange } = useAnalyticsRange('day');
  const resolved = useMemo(() => resolveAnalyticsWindow(state, range.kind, { startIso: range.startIso, endIso: range.endIso }), [state, range]);
  const [productLineId, setProductLineId] = useState('');
  const [lineId, setLineId] = useState('');
  const [recipeId, setRecipeId] = useState('');
  const [nodeModel, setNodeModel] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [tab, setTab] = useState<'productLine' | 'line' | 'recipe' | 'customer'>('productLine');
  const filter = useMemo(
    () => ({
      productLineId: productLineId || undefined,
      lineId: lineId || undefined,
      recipeId: recipeId || undefined,
      nodeModel: nodeModel || undefined,
      customerId: customerId || undefined,
    }),
    [productLineId, lineId, recipeId, nodeModel, customerId],
  );
  const data = useMemo(
    () => qualityAnalytics(state, range.kind, { startIso: range.startIso, endIso: range.endIso }, filter),
    [state, range, filter],
  );
  const rows: QualityRow[] = tab === 'productLine' ? data.byProductLine : tab === 'line' ? data.byLine : tab === 'recipe' ? data.byRecipe : data.byCustomer;

  if (state.productLines.length === 0 && state.qaRecords.length === 0) {
    return (
      <div className="v4-page" data-testid="page-P26">
        <PageHeader title="质量分析" subtitle="P26 · 运营分析" description="投产前模型效果评测、TTFT、TPOT、成功/超时/中断与产品线可用率。" />
        <EmptyState
          title="当前场景尚无质量数据"
          description="从零建厂场景在 P09 录入 QA 评测并发布基线、产生请求后，质量分析将展示评测结论与在线质量指标。"
          action={<Btn variant="primary" onClick={() => goAnalytics('/models/qa')}>前往 QA 评测</Btn>}
        />
      </div>
    );
  }

  const o = data.overall;
  const exportRows = rows.flatMap((r) => {
    const base = [
      r.code,
      r.name,
      r.kind,
      r.extra || '—',
      r.requests,
      r.success.accepted,
      r.success.ended,
      r.success.successRate != null ? formatPercent(r.success.successRate) : '—',
      r.success.timeoutRate != null ? formatPercent(r.success.timeoutRate) : '—',
      r.success.interruptRate != null ? formatPercent(r.success.interruptRate) : '—',
      r.success.canceled,
      r.success.rejected,
      r.ttft.mean != null ? formatMs(r.ttft.mean) : '—',
      r.ttft.p95 != null ? formatMs(r.ttft.p95) : '—',
      r.ttft.sampleCount,
      r.tpot.mean != null ? formatMs(r.tpot.mean) : '—',
      r.tpot.p95 != null ? formatMs(r.tpot.p95) : '—',
      r.tpot.sampleCount,
      r.genSpeed.mean != null ? `${r.genSpeed.mean.toFixed(1)} Token/s` : '—',
      r.e2eSuccess.mean != null ? formatMs(r.e2eSuccess.mean) : '—',
      r.availability != null ? formatPercent(r.availability) : '—',
      r.missingCoverage != null ? formatPercent(r.missingCoverage) : '—',
      r.coverageNote,
      r.missingReason || '—',
    ];
    return [base];
  });

  return (
    <div className="v4-page" data-testid="page-P26">
      <PageHeader
        title="质量分析"
        subtitle={`P26 · 运营分析 · ${state.factory?.name || '—'}`}
        description="投产前模型效果评测、TTFT、TPOT（少于 2 个输出或时间戳缺失为空）、单请求生成速度、端到端时延、成功率/超时率/异常中断率与产品线可用率；按产品线/配方版本/产线/机型/客户。"
        actions={
          <>
            <Badge tone="blue" dot>时钟 {formatTime(state.clock)}</Badge>
            <ExportControls
              filenameBase="p26-quality"
              role={role}
              filters={`维度=${tab}; 产品线=${productLineId || '全部'}; 产线=${lineId || '全部'}; 配方=${recipeId || '全部'}; 机型=${nodeModel || '全部'}; 客户=${customerId || '全部'}`}
              unit="时延=ms；成功率/超时率/中断率/可用率=%；生成速度=Token/s"
              timeText={state.clock}
              coverage={o.coverageNote}
              headers={['编码', '名称', '维度', '备注', '请求数', '受理', '已结束', '成功率', '超时率', '异常中断率', '主动取消', '鉴权拒绝', 'TTFT均值', 'TTFT P95', 'TTFT样本', 'TPOT均值', 'TPOT P95', 'TPOT样本', '生成速度均值', '端到端成功均值', '可用率', '缺测占比', '样本覆盖', '缺测原因']}
              rows={exportRows}
              testIdPrefix="p26-export"
            />
          </>
        }
      />

      <AnalyticsRangeBar range={range} onChange={setRange} resolved={resolved} clockIso={state.clock} />

      <div className="an-filter-bar">
        <label>
          产品线
          <select className="an-filter-select" value={productLineId} onChange={(e) => setProductLineId(e.target.value)} data-testid="p26-filter-pl">
            <option value="">全部</option>
            {state.productLines.map((pl) => (
              <option key={pl.id} value={pl.id}>{pl.code} {pl.name}</option>
            ))}
          </select>
        </label>
        <label>
          生产线
          <select className="an-filter-select" value={lineId} onChange={(e) => setLineId(e.target.value)} data-testid="p26-filter-line">
            <option value="">全部</option>
            {state.productionLines.map((l) => (
              <option key={l.id} value={l.id}>{l.code} {l.name}</option>
            ))}
          </select>
        </label>
        <label>
          配方版本
          <select className="an-filter-select" value={recipeId} onChange={(e) => setRecipeId(e.target.value)} data-testid="p26-filter-recipe">
            <option value="">全部</option>
            {state.recipes.map((r) => (
              <option key={r.id} value={r.id}>{r.code} {r.name}</option>
            ))}
          </select>
        </label>
        <label>
          机型
          <select className="an-filter-select" value={nodeModel} onChange={(e) => setNodeModel(e.target.value)} data-testid="p26-filter-model">
            <option value="">全部</option>
            {Array.from(new Set(state.recipes.map((r) => r.nodeModel))).map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </label>
        <label>
          客户
          <select className="an-filter-select" value={customerId} onChange={(e) => setCustomerId(e.target.value)} data-testid="p26-filter-customer">
            <option value="">全部</option>
            {state.customers.map((c) => (
              <option key={c.id} value={c.id}>{c.code} {c.name}</option>
            ))}
          </select>
        </label>
      </div>

      <CompareHint>{data.comparisonNote}</CompareHint>
      <div className="an-cov-note" data-testid="p26-coverage">
        窗口 {shortTime(data.window.startIso)}–{shortTime(data.window.endIso)}（{data.window.label}）· 覆盖：{o.coverageNote} · 监控覆盖 {data.monitorCoverage.sampleCount} 条样本
        {data.monitorCoverage.missing ? `（${data.monitorCoverage.missingReason}）` : ''}
      </div>

      <div className="v4-metric-grid">
        <Metric
          label="请求成功率"
          value={o.success.successRate != null ? formatPercent(o.success.successRate) : '—'}
          sub={o.success.successRate != null ? `分母 ${formatInt(o.success.ended)}（已受理且结束唯一请求）· 成功 ${formatInt(o.success.success)} · 失败 ${formatInt(o.success.failed + o.success.timeout + o.success.interrupted)}` : '窗口内无已受理且结束请求样本'}
          tone="green"
          hint={`主动取消 ${o.success.canceled}（单列）· 鉴权拒绝 ${o.success.rejected}（不入分母）`}
        />
        <Metric
          label="超时率 / 异常中断率"
          value={o.success.timeoutRate != null ? `${formatPercent(o.success.timeoutRate)} / ${formatPercent(o.success.interruptRate)}` : '—'}
          sub={o.success.timeoutRate == null ? '无已结束请求样本，保持为空' : `超时 ${formatInt(o.success.timeout)} · 中断 ${formatInt(o.success.interrupted)} · 失败 ${formatInt(o.success.failed)}`}
          tone="amber"
        />
        <Metric
          label="TTFT（均值 / P95）"
          value={o.ttft.mean != null ? `${formatMs(o.ttft.mean)} / ${o.ttft.p95 != null ? formatMs(o.ttft.p95) : '—'}` : '—'}
          sub={o.ttft.mean != null ? `样本 ${o.ttft.sampleCount} 条 · 网关受理至首输出 Token，含排队` : o.ttft.note}
          hint={o.usageTtftAvgMs != null ? `用量桶加权均值 ${formatMs(o.usageTtftAvgMs)}` : undefined}
        />
        <Metric
          label="TPOT（均值 / P95）"
          value={o.tpot.mean != null ? `${formatMs(o.tpot.mean)} / ${o.tpot.p95 != null ? formatMs(o.tpot.p95) : '—'}` : '—'}
          sub={o.tpot.mean != null ? `样本 ${o.tpot.sampleCount} 条 · 少于 2 个输出或时间戳缺失为空` : o.tpot.note}
          hint={o.usageTpotAvgMs != null ? `用量桶加权均值 ${formatMs(o.usageTpotAvgMs)}` : undefined}
        />
      </div>

      <Panel
        title="时延与生成速度明细"
        description="时延提供均值 / P50 / P95 / P99 与样本量；TPOT = 首末输出 Token 间隔 ÷ (已观测输出数 − 1)；少于 2 个输出或时间戳缺失为空；无请求/无样本显示空值。"
        padded={false}
      >
        <div style={{ overflowX: 'auto' }}>
          <table className="v4-table" data-testid="p26-latency-table">
            <thead>
              <tr>
                <th>指标</th>
                <th className="num">均值</th>
                <th className="num">P50</th>
                <th className="num">P95</th>
                <th className="num">P99</th>
                <th className="num">样本量</th>
                <th>说明</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>TTFT（网关受理至首个输出 Token，含排队）</td>
                <LatencyCells s={o.ttft} />
              </tr>
              <tr>
                <td>TPOT（首末输出间隔 ÷ (输出数-1)）</td>
                <LatencyCells s={o.tpot} />
              </tr>
              <tr>
                <td>单请求生成速度（后续输出 Token ÷ 首末间隔秒）</td>
                <LatencyCells s={o.genSpeed} />
              </tr>
              <tr>
                <td>端到端时延 · 成功请求</td>
                <LatencyCells s={o.e2eSuccess} />
              </tr>
              <tr>
                <td>端到端时延 · 失败/超时/中断请求</td>
                <LatencyCells s={o.e2eFailed} />
              </tr>
              <tr>
                <td>用量桶加权均值（TTFT / TPOT）</td>
                <td className="num" colSpan={2}>{o.usageTtftAvgMs != null ? formatMs(o.usageTtftAvgMs) : <MissingCell reason="无用量样本" />}</td>
                <td className="num" colSpan={2}>{o.usageTpotAvgMs != null ? formatMs(o.usageTpotAvgMs) : <MissingCell reason="无用量样本" />}</td>
                <td className="num">{o.requests}</td>
                <td>仅均值（用量桶无逐请求分位样本）；分位数从同口径请求样本重新计算</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel
        title="维度质量明细"
        description="成功率分母为已受理且结束的唯一业务请求；主动取消单列；鉴权拒绝不进入分母；无请求/无样本显示空值。"
        actions={
          <Tabs
            items={[
              { key: 'productLine', label: '产品线', count: data.byProductLine.length },
              { key: 'line', label: '产线', count: data.byLine.length },
              { key: 'recipe', label: '配方版本', count: data.byRecipe.length },
              { key: 'customer', label: '客户', count: data.byCustomer.length },
            ]}
            value={tab}
            onChange={(k) => setTab(k as typeof tab)}
          />
        }
        padded={false}
      >
        <div style={{ overflowX: 'auto' }}>
          <table className="v4-table" data-testid="p26-dim-table">
            <thead>
              <tr>
                <th>对象</th>
                <th className="num">请求数</th>
                <th className="num">受理 / 已结束</th>
                <th className="num">成功率</th>
                <th className="num">超时率</th>
                <th className="num">异常中断率</th>
                <th className="num">主动取消</th>
                <th className="num">鉴权拒绝</th>
                <th className="num">TTFT 均值/P95</th>
                <th className="num">TPOT 均值/P95</th>
                <th className="num">生成速度</th>
                <th className="num">端到端时延（成功）</th>
                <th className="num">可用率</th>
                <th className="num">缺测占比</th>
                <th>覆盖 / 缺测原因</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} data-testid={`p26-row-${r.id}`}>
                  <td>
                    <span className="an-cell-main">{r.code}</span>
                    <div className="an-cell-sub">{r.name}{r.extra ? ` · ${r.extra}` : ''}</div>
                  </td>
                  <td className="num">{r.requests > 0 ? formatInt(r.requests) : <MissingCell reason={r.missingReason || '窗口内无请求/无样本'} />}</td>
                  <td className="num">{r.requests > 0 ? `${formatInt(r.success.accepted)} / ${formatInt(r.success.ended)}` : '—'}</td>
                  <td className="num">{r.success.successRate != null ? formatPercent(r.success.successRate) : <MissingCell reason="无已结束请求样本" />}</td>
                  <td className="num">{r.success.timeoutRate != null ? formatPercent(r.success.timeoutRate) : <MissingCell reason="无已结束请求样本" />}</td>
                  <td className="num">{r.success.interruptRate != null ? formatPercent(r.success.interruptRate) : <MissingCell reason="无已结束请求样本" />}</td>
                  <td className="num">{r.requests > 0 ? r.success.canceled : '—'}</td>
                  <td className="num">{r.requests > 0 ? r.success.rejected : '—'}</td>
                  <td className="num">
                    {r.ttft.mean != null ? `${formatMs(r.ttft.mean)} / ${r.ttft.p95 != null ? formatMs(r.ttft.p95) : '仅均值'}` : <MissingCell reason={r.ttft.note} />}
                  </td>
                  <td className="num">
                    {r.tpot.mean != null ? `${formatMs(r.tpot.mean)} / ${r.tpot.p95 != null ? formatMs(r.tpot.p95) : '仅均值'}` : <MissingCell reason={r.tpot.note} />}
                  </td>
                  <td className="num">{r.genSpeed.mean != null ? `${r.genSpeed.mean.toFixed(1)} Token/s` : <MissingCell reason={r.genSpeed.note} />}</td>
                  <td className="num">{r.e2eSuccess.mean != null ? formatMs(r.e2eSuccess.mean) : <MissingCell reason={r.e2eSuccess.note} />}</td>
                  <td className="num">{r.availability != null ? formatPercent(r.availability) : <MissingCell reason="未绑定/无可用性判定窗口" />}</td>
                  <td className="num">{r.missingCoverage != null ? formatPercent(r.missingCoverage) : '—'}</td>
                  <td>{r.coverageNote}{r.missingReason ? <div className="an-cell-sub">缺测：{r.missingReason}</div> : null}</td>
                </tr>
              ))}
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={16}><EmptyState title="当前筛选下无质量对象" description="调整筛选条件或时间范围；无请求/无样本时指标保持为空。" /></td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <div className="an-cov-note" style={{ margin: '10px 12px' }}>
          成功率分母说明：已受理且结束的唯一业务请求；主动取消单列；鉴权拒绝不进入分母。用量桶口径：failed 含超时，超时率 = timeout ÷ 已结束请求；异常中断在无逐请求样本时不伪造。
        </div>
      </Panel>

      <Panel title="产品线 / 产线可用率" description="计划交付窗口内通过可用性检查的秒数 ÷ 可判定的计划交付秒数；另列缺测占比；无请求时使用健康探测/有效产能判定。">
        <div className="an-grid-2">
          <div>
            <div className="an-cell-sub" style={{ marginBottom: 4 }}>产品线可用率</div>
            <table className="v4-table" data-testid="p26-pl-availability">
              <thead>
                <tr>
                  <th>产品线</th>
                  <th className="num">可用率</th>
                  <th className="num">缺测占比</th>
                  <th>说明</th>
                </tr>
              </thead>
              <tbody>
                {data.productLineAvailability.map((p) => (
                  <tr key={p.productLineId}>
                    <td>{p.code}</td>
                    <td className="num">{p.availability != null ? formatPercent(p.availability) : <MissingCell reason="无绑定产线" />}</td>
                    <td className="num">{p.missingCoverage != null ? formatPercent(p.missingCoverage) : '—'}</td>
                    <td>{p.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div>
            <div className="an-cell-sub" style={{ marginBottom: 4 }}>生产线可用率</div>
            <table className="v4-table" data-testid="p26-line-availability">
              <thead>
                <tr>
                  <th>生产线</th>
                  <th className="num">可用率</th>
                  <th className="num">缺测占比</th>
                  <th>说明</th>
                </tr>
              </thead>
              <tbody>
                {data.availability.map((a) => (
                  <tr key={a.lineId}>
                    <td>{a.code}</td>
                    <td className="num">{a.availability != null ? formatPercent(a.availability) : <MissingCell reason="无非零计划窗口" />}</td>
                    <td className="num">{a.missingCoverage != null ? formatPercent(a.missingCoverage) : '—'}</td>
                    <td>{a.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Panel>

      <Panel title="投产前模型效果评测（QA）" description="模型效果仅为投产前评测，注明环境、负载、得分与结论；同一数据集版本和方法下比较。" padded={false}>
        {data.qaRecords.length === 0 ? (
          <EmptyState title="暂无 QA 评测记录" description="在 P09 录入评测与标准基线后展示。" />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="v4-table" data-testid="p26-qa-table">
              <thead>
                <tr>
                  <th>评测</th>
                  <th>配方 / 机型</th>
                  <th>环境 / 规模</th>
                  <th>场景 / 负载</th>
                  <th className="num">联合吞吐（输入/输出）</th>
                  <th className="num">命中率</th>
                  <th>质量结论</th>
                  <th>稳定性</th>
                  <th>结论</th>
                  <th>测试时间 / 人员</th>
                </tr>
              </thead>
              <tbody>
                {data.qaRecords.map((q) => (
                  <tr key={q.id}>
                    <td>{q.id}</td>
                    <td>{q.recipeCode}<div className="an-cell-sub">{q.nodeModel}</div></td>
                    <td>{q.environment}<div className="an-cell-sub">{q.scale}</div></td>
                    <td>{q.scene}<div className="an-cell-sub">{q.load}</div></td>
                    <td className="num">{formatInt(q.throughput.in)} / {formatInt(q.throughput.out)}</td>
                    <td className="num">{q.hitRate}%</td>
                    <td>{q.quality}</td>
                    <td>{q.stability}</td>
                    <td><Badge tone={q.conclusion === '通过' ? 'green' : q.conclusion === '不通过' ? 'red' : 'amber'}>{q.conclusion}</Badge></td>
                    <td>{shortTime(q.testedAt)}<div className="an-cell-sub">{q.reviewer}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <Panel title="基线（标准 / 场景）" description="场景基线不叠加到标准基线；历史按原版本。" padded={false}>
        <div style={{ overflowX: 'auto' }}>
          <table className="v4-table" data-testid="p26-baseline-table">
            <thead>
              <tr>
                <th>基线</th>
                <th>配方</th>
                <th>类型</th>
                <th>状态</th>
                <th>基线点（规模/卡数）</th>
                <th className="num">联合吞吐</th>
                <th className="num">命中率</th>
                <th>方法</th>
              </tr>
            </thead>
            <tbody>
              {data.baselines.map((b) => (
                <tr key={b.id}>
                  <td>{b.id} {b.name}</td>
                  <td>{b.recipeVersionId}</td>
                  <td>{b.kind === 'standard' ? '标准基线' : '场景基线'}</td>
                  <td><Badge tone={b.status === '生效' ? 'green' : 'gray'}>{b.status}</Badge></td>
                  <td>
                    {b.points.map((p) => (
                      <div key={p.id}>{p.scaleNodes} 节点 / {p.cards} 卡</div>
                    ))}
                  </td>
                  <td className="num">
                    {b.points.map((p) => (
                      <div key={p.id}>{formatInt(p.throughput.in)} / {formatInt(p.throughput.out)}</div>
                    ))}
                  </td>
                  <td className="num">
                    {b.points.map((p) => (
                      <div key={p.id}>{p.hitRate}%</div>
                    ))}
                  </td>
                  <td>
                    {b.points.map((p) => (
                      <div key={p.id}>{p.method}</div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="口径与说明">
        <ul className="an-note-list">
          {data.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
          <li>TTFT = 网关受理到首个输出 Token 的毫秒数（含排队）；TPOT = 首末输出 Token 间隔 ÷ (已观测输出数 − 1)；单请求生成速度 = 后续输出 Token 数 ÷ 首末间隔秒数。</li>
          <li>端到端时延 = 网关接收至响应结束（含排队及传输可观测部分），成功与失败分列。</li>
          <li>产品线可用率 = 计划交付窗口内通过可用性检查的秒数 ÷ 可判定计划交付秒数，另列缺测占比；无请求时使用健康探测。</li>
        </ul>
      </Panel>
    </div>
  );
}