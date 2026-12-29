import { useMemo, useState } from 'react';
import { useV4Store } from '../../mock/store';
import { overviewSummary, plantCapacityAt } from '../../mock/core';
import {
  formatInt,
  formatMoneyShort,
  formatPercent,
  formatTokens,
  formatUnitCost,
  formatVec,
  fmtMonthDayTime,
} from '../../format';
import { navigate, withQuery } from '../../router';
import { Badge, Btn, Drawer, EmptyState, Panel, ProgressBar, StateNotice, Tabs } from '../../components/ui';
import { BarTrendChart, DonutChart, TrendChart } from '../../components/charts';
import { NavIcon } from '../../shell/icons';
import {
  buildCardDistribution,
  buildFreshStepStatuses,
  buildModelBreakdown,
  buildOverviewSeries,
  buildOverviewTasks,
  buildProductLineRows,
  dateStrRangeToIso,
  defaultCustomDates,
  formatCapacityPair,
  periodQueryParam,
  type PeriodKind,
  type ProductLineOpRow,
} from './selectors';

function fmtCompactTokens(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  if (Math.abs(n) >= 100_000_000) return `${(n / 100_000_000).toFixed(2)} 亿`;
  if (Math.abs(n) >= 10_000) {
    const w = n / 10_000;
    return `${w >= 100 ? Math.round(w).toLocaleString('en-US') : w.toFixed(w % 1 === 0 ? 0 : 1)} 万`;
  }
  return formatInt(n);
}

const PERIOD_ITEMS: Array<{ key: PeriodKind; label: string; testId: string }> = [
  { key: 'today', label: '今日', testId: 'period-today' },
  { key: 'yesterday', label: '昨日', testId: 'period-yesterday' },
  { key: 'last7', label: '近 7 日', testId: 'period-last7' },
  { key: 'last30', label: '近 30 日', testId: 'period-last30' },
  { key: 'custom', label: '自定义', testId: 'period-custom' },
];

type TrendTab = 'in' | 'out' | 'util' | 'volume';

export default function OverviewPage() {
  const state = useV4Store();
  const [period, setPeriod] = useState<PeriodKind>('today');
  const [trendTab, setTrendTab] = useState<TrendTab>('in');
  const [utilDim, setUtilDim] = useState<'in' | 'out'>('in');
  const [customDraft, setCustomDraft] = useState(() => defaultCustomDates(state));
  const [customApplied, setCustomApplied] = useState<{ startIso: string; endIso: string } | null>(null);
  const [tasksOpen, setTasksOpen] = useState(false);

  const customParam = period === 'custom' && customApplied ? customApplied : undefined;
  const summary = useMemo(() => overviewSummary(state, period, customParam), [state, period, customParam]);
  const capacity = useMemo(() => plantCapacityAt(state, state.clock), [state]);
  const series = useMemo(() => buildOverviewSeries(state, summary.range), [state, summary.range]);
  const cardDist = useMemo(() => buildCardDistribution(state), [state]);
  const modelRows = useMemo(() => buildModelBreakdown(state), [state]);
  const plRows = useMemo(() => buildProductLineRows(state, summary.range), [state, summary.range]);
  const tasks = useMemo(() => buildOverviewTasks(state), [state]);

  /* ---------------- fresh 从零建厂 ---------------- */
  if (summary.empty) {
    const steps = buildFreshStepStatuses(state);
    const doneCount = steps.filter((s) => s.state === 'done').length;
    return (
      <div className="v4-page" data-testid="overview-fresh">
        <div className="v4-ov-top">
          <div className="v4-ov-title-row">
            <h1 className="v4-page-title">生产总览</h1>
            <small className="v4-muted">{fmtMonthDayTime(state.clock)} · 从零建厂</small>
          </div>
          <Badge tone="amber" dot>
            空厂 · 待投建
          </Badge>
        </div>

        <Panel>
          <div className="v4-ov-fresh-hero">
            <div>
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>欢迎启动新工厂</h2>
              <p className="v4-muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
                当前未登记算力与生产线，不展示模拟历史数据。按以下 9 个步骤即可完成从建厂到首笔推理调用与成本核对。
              </p>
            </div>
            <div className="v4-ov-fresh-stats">
              <div className="v4-ov-fresh-stat">
                <b>
                  {doneCount} / {steps.length}
                </b>
                <small>已完成步骤</small>
              </div>
              <div className="v4-ov-fresh-stat">
                <b>0</b>
                <small>加速卡</small>
              </div>
              <div className="v4-ov-fresh-stat">
                <b>—</b>
                <small>有效产能</small>
              </div>
            </div>
          </div>
          <div style={{ marginTop: 14 }}>
            <ProgressBar value={(doneCount / steps.length) * 100} color="#2366e8" height={6} label="投建进度" />
          </div>
        </Panel>

        <Panel title="投建指引" description="按顺序完成节点接管、模型配方与 QA 标准基线后，即可创建生产线并开放推理服务。">
          <ol className="v4-guide-list">
            {steps.map((s) => (
              <li key={s.step} className={`v4-guide-item ${s.state === 'done' ? 'is-done' : s.state === 'current' ? 'is-current' : ''}`.trim()}>
                <span className="v4-guide-step">{s.state === 'done' ? <NavIcon name="check" size={14} /> : s.step}</span>
                <div className="v4-guide-body">
                  <div className="v4-guide-title">
                    {s.title}
                    {s.state === 'done' ? <Badge tone="green">已完成</Badge> : s.state === 'current' ? <Badge tone="blue">建议下一步</Badge> : null}
                  </div>
                  <div className="v4-guide-desc">{s.desc}</div>
                </div>
                <Btn size="sm" variant={s.state === 'current' ? 'primary' : 'default'} onClick={() => navigate(s.path)} data-testid={`fresh-step-${s.step}`}>
                  前往
                  <NavIcon name="right" size={13} />
                </Btn>
              </li>
            ))}
          </ol>
        </Panel>

        <Panel title="预置机型目录" description="已提供机型参数参考，登记节点时可直接选用。">
          <div className="v4-ov-catalog-grid">
            {state.catalog.machineModels.map((m) => (
              <div key={m.model} className="v4-ov-catalog-card">
                <strong>{m.model}</strong>
                <p>
                  {m.vendor} · {m.cardsPerNode} 卡/台 · {m.memoryGbPerCard} GB/卡 · 参考租金 ¥{m.suggestedHourlyPrice}/时
                </p>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    );
  }

  /* ---------------- ops / 已建厂运营总览 ---------------- */
  const isToday = period === 'today';
  const periodParam = periodQueryParam(period);
  const analyticsQuery = {
    period: periodParam,
    ...(customParam ? { from: customParam.startIso, to: customParam.endIso } : {}),
  };

  const ch = summary.currentHour;
  const capFmt = formatCapacityPair(capacity.effective);

  // 快照利用率：严格取最近一个已实现小时桶
  const curUtilIn =
    capacity.effective.in > 0 && series.mode === 'hourly' && series.utilInPoints.length > 0
      ? [...series.utilInPoints].reverse().find((p) => p.value != null)?.value ?? null
      : null;
  const curUtilOut =
    capacity.effective.out > 0 && series.mode === 'hourly' && series.utilOutPoints.length > 0
      ? [...series.utilOutPoints].reverse().find((p) => p.value != null)?.value ?? null
      : null;

  // 成本与单位成本主值：严格与 Token 处理量同一 overviewSummary 周期；小时费率单独副展示
  const costMain = formatMoneyShort(summary.productionCost);
  const costSub = isToday
    ? `总租 ${formatMoneyShort(summary.totalCost)} · 费率 ${formatMoneyShort(ch.productionCost)}/时`
    : `总租金 ${formatMoneyShort(summary.totalCost)}`;

  const unitCostSub =
    summary.productionUnitCost == null
      ? summary.processed === 0
        ? '所选周期无处理量'
        : '—'
      : `工厂综合 ${formatUnitCost(summary.totalUnitCost)}`;

  const ioPoints = trendTab === 'out' ? series.outputPoints : series.inputPoints;
  const trendUseWan = ioPoints.some((p) => (p.value ?? 0) >= 10_000 || (p.refValue ?? 0) >= 10_000);
  const trendUnit = trendUseWan ? '万 Token/s' : 'Token/s';
  const fmtCapTick = (v: number) => (trendUseWan ? String(+(v / 10_000).toFixed(1)) : formatInt(v));
  const fmtCapVal = (v: number) => (trendUseWan ? (v / 10_000).toFixed(2) : formatInt(v));

  const utilPoints = utilDim === 'in' ? series.utilInPoints : series.utilOutPoints;

  const urgentCount = tasks.filter((t) => t.severity === 'high').length;
  const displayTasks = tasks.slice(0, 3);
  const riskLine = plRows.find((r) => r.status === '保供风险' || r.status === '需求缺口');
  const latestRealizedLabel = plRows.find((r) => r.throughputInterval)?.throughputInterval || series.latestBucketInterval;

  const openLineDetail = (row: ProductLineOpRow) => {
    navigate(withQuery('/production/products', { line: row.id }));
  };

  const openLineLedger = (row: ProductLineOpRow) => {
    navigate(
      withQuery('/production/ledger', {
        productLine: row.id,
        from: row.riskWindowStart,
        to: row.riskWindowEnd,
      }),
    );
  };

  const applyCustom = () => {
    if (!customDraft.startDate || !customDraft.endDate) return;
    if (customDraft.startDate > customDraft.endDate) {
      setCustomApplied(dateStrRangeToIso(customDraft.endDate, customDraft.startDate));
    } else {
      setCustomApplied(dateStrRangeToIso(customDraft.startDate, customDraft.endDate));
    }
  };

  const donutSegments = [
    { key: 'deployed', label: '已部署', value: cardDist.deployed, color: '#306fee' },
    { key: 'idle', label: '空闲', value: cardDist.idle, color: '#9ac6ff' },
    { key: 'fault', label: '故障', value: cardDist.fault, color: '#f39b48' },
    { key: 'maintenance', label: '维护', value: cardDist.maintenance, color: '#b3bdd0' },
  ];

  const isGuaranteeGap = Boolean(riskLine && (riskLine.gap.in > 0 || riskLine.gap.out > 0));

  return (
    <div className="v4-page v4-ov-page" data-testid="overview-ops">
      {/* 顶行：标题 + 周期切换 + 待办 */}
      <div className="v4-ov-top">
        <div className="v4-ov-title-row">
          <h1 className="v4-page-title">生产总览</h1>
          <small className="v4-muted" data-testid="overview-updated-at">
            {fmtMonthDayTime(state.clock)} 更新
          </small>
        </div>
        <div className="v4-ov-controls">
          <Tabs
            variant="segmented"
            items={PERIOD_ITEMS.map((it) => ({ key: it.key, label: it.label, testId: it.testId }))}
            value={period}
            onChange={(k) => {
              const next = k as PeriodKind;
              setPeriod(next);
              if (next === 'custom' && !customApplied) {
                const defs = defaultCustomDates(state);
                setCustomDraft(defs);
                setCustomApplied(dateStrRangeToIso(defs.startDate, defs.endDate));
              }
            }}
          />
          <Btn size="md" data-testid="overview-todo-btn" onClick={() => setTasksOpen(true)}>
            <NavIcon name="todo" size={16} />
            待办事项 <b className={urgentCount > 0 ? 'v4-bad' : 'v4-muted'}>{tasks.length}</b>
          </Btn>
        </div>
      </div>

      {/* 自定义日期选择条 */}
      {period === 'custom' ? (
        <div className="v4-ov-custom-bar" data-testid="overview-custom-bar">
          <label>
            起始日期
            <input
              type="date"
              value={customDraft.startDate}
              onChange={(e) => setCustomDraft((prev) => ({ ...prev, startDate: e.target.value }))}
            />
          </label>
          <label>
            结束日期
            <input
              type="date"
              value={customDraft.endDate}
              onChange={(e) => setCustomDraft((prev) => ({ ...prev, endDate: e.target.value }))}
            />
          </label>
          <Btn size="sm" variant="primary" onClick={applyCustom} data-testid="overview-custom-apply">
            应用
          </Btn>
          <span className="v4-muted">当前范围：{summary.range.startIso.slice(0, 10)} 至 {summary.range.endIso.slice(0, 10)}</span>
        </div>
      ) : null}

      {/* 6 核心指标卡（成本与单位成本严格与处理量同周期，小时费率另标） */}
      <section className="v4-panel v4-ov-metrics" data-testid="overview-metrics">
        <button type="button" className="v4-ov-metric" data-testid="metric-cards" onClick={() => navigate('/compute/pool')}>
          <div className="v4-ov-metric-label">加速卡总数</div>
          <div className="v4-ov-metric-num">
            {formatInt(summary.cardCount)}
            <span>卡</span>
          </div>
          <div className="v4-ov-metric-sub">
            {state.nodes.length} 台节点 · 空闲 {formatInt(summary.idleCards)} 卡
          </div>
        </button>

        <button type="button" className="v4-ov-metric" data-testid="metric-capacity" onClick={() => navigate('/production/products')}>
          <div className="v4-ov-metric-label">
            有效产能 · 输入 / 输出
            <span className="v4-ov-metric-scope">实时</span>
          </div>
          <div className="v4-ov-metric-num">
            {capFmt.mainIn}
            <em>/</em>
            {capFmt.mainOut}
            <span>{capFmt.unit}</span>
          </div>
          <div className="v4-ov-metric-sub">
            {series.mode === 'hourly' && latestRealizedLabel ? `${latestRealizedLabel} 利用率 ` : '当前利用率 '}
            {curUtilIn == null ? '—' : `${Math.round(curUtilIn)}%`} / {curUtilOut == null ? '—' : `${Math.round(curUtilOut)}%`}
          </div>
        </button>

        <button
          type="button"
          className="v4-ov-metric"
          data-testid="metric-tokens"
          onClick={() => navigate(withQuery('/analytics/production', analyticsQuery))}
        >
          <div className="v4-ov-metric-label">Token 处理量</div>
          <div className="v4-ov-metric-num">{summary.processed > 0 ? formatTokens(summary.processed) : '0'}</div>
          <div className="v4-ov-metric-sub">
            输入 {fmtCompactTokens(summary.input)} · 输出 {fmtCompactTokens(summary.output)}
          </div>
        </button>

        <button
          type="button"
          className="v4-ov-metric"
          data-testid="metric-cost"
          onClick={() => navigate(withQuery('/analytics/cost', analyticsQuery))}
        >
          <div className="v4-ov-metric-label">生产成本</div>
          <div className="v4-ov-metric-num">{costMain}</div>
          <div className="v4-ov-metric-sub" title={isToday ? `当前小时费率：生产 ${formatMoneyShort(ch.productionCost)}/时 · 闲置 ${formatMoneyShort(ch.idleCost)}/时 · 总租 ${formatMoneyShort(ch.totalCost)}/时` : undefined}>
            {costSub}
          </div>
        </button>

        <button
          type="button"
          className="v4-ov-metric"
          data-testid="metric-unit-cost"
          onClick={() => navigate(withQuery('/analytics/cost', analyticsQuery))}
        >
          <div className="v4-ov-metric-label">单位成本</div>
          <div className="v4-ov-metric-num">
            {formatUnitCost(summary.productionUnitCost)}
            {summary.productionUnitCost != null ? <span>/ 百万 Token</span> : null}
          </div>
          <div className="v4-ov-metric-sub">{unitCostSub}</div>
        </button>

        <button
          type="button"
          className="v4-ov-metric"
          data-testid="metric-success-rate"
          onClick={() => navigate(withQuery('/analytics/quality', analyticsQuery))}
        >
          <div className="v4-ov-metric-label">请求成功率</div>
          <div className="v4-ov-metric-num">
            {summary.successRate == null ? '—' : `${(summary.successRate * 100).toFixed(2)}`}
            {summary.successRate != null ? <span>%</span> : null}
          </div>
          <div className="v4-ov-metric-sub">
            {summary.requests > 0 ? `请求总量 ${formatInt(summary.requests)} 次` : '暂无已结束请求'}
          </div>
        </button>
      </section>

      {/* 首屏主行：生产趋势（输入/输出/利用率/处理量 内聚切换） + 算力资源环形图与机型分布 */}
      <div className="v4-ov-hero-grid">
        <section className="v4-panel v4-ov-card-pad" data-testid="overview-trend-panel">
          <div className="v4-ov-card-head">
            <h2>生产趋势</h2>
            <Tabs
              variant="segmented"
              items={[
                { key: 'in', label: '输入', testId: 'trend-tab-in' },
                { key: 'out', label: '输出', testId: 'trend-tab-out' },
                { key: 'util', label: '利用率', testId: 'trend-tab-util' },
                { key: 'volume', label: '处理量', testId: 'trend-tab-volume' },
              ]}
              value={trendTab}
              onChange={(k) => setTrendTab(k as TrendTab)}
            />
          </div>

          {trendTab === 'in' || trendTab === 'out' ? (
            <>
              <div className="v4-ov-legend">
                <span>
                  <i />
                  实际吞吐
                </span>
                <span>
                  <i className="is-dash" />
                  有效产能
                </span>
                {series.coveredCount < series.totalCount ? (
                  <span>
                    <i className="is-miss" />
                    缺测时段
                  </span>
                ) : null}
                <small style={{ marginLeft: 'auto' }}>{trendUnit}</small>
              </div>
              {series.totalCount === 0 ? (
                <StateNotice kind="missing" compact title="尚无已结束小时桶" description={series.coverageNote} />
              ) : (
                <TrendChart
                  points={ioPoints}
                  height={186}
                  unit={trendUnit}
                  primaryLabel={trendTab === 'in' ? '实际输入吞吐' : '实际输出吞吐'}
                  refLabel={trendTab === 'in' ? '有效输入产能' : '有效输出产能'}
                  formatTick={fmtCapTick}
                  formatValue={fmtCapVal}
                  testId="overview-trend-chart"
                />
              )}
            </>
          ) : trendTab === 'util' ? (
            <>
              <div className="v4-ov-legend">
                <span>
                  <i style={{ borderColor: '#1ab59a' }} />
                  {utilDim === 'in' ? '输入利用率' : '输出利用率'}
                </span>
                <span>
                  <i className="is-dash" />
                  满载线 (100%)
                </span>
                <div className="v4-ov-mini-switch">
                  <button
                    type="button"
                    data-testid="util-dim-in"
                    className={utilDim === 'in' ? 'is-active' : ''}
                    onClick={() => setUtilDim('in')}
                  >
                    输入
                  </button>
                  <button
                    type="button"
                    data-testid="util-dim-out"
                    className={utilDim === 'out' ? 'is-active' : ''}
                    onClick={() => setUtilDim('out')}
                  >
                    输出
                  </button>
                </div>
                <small style={{ marginLeft: 'auto' }}>%</small>
              </div>
              {series.totalCount === 0 ? (
                <StateNotice kind="missing" compact title="尚无已结束小时桶" description={series.coverageNote} />
              ) : (
                <TrendChart
                  points={utilPoints}
                  height={186}
                  unit="%"
                  primaryLabel={utilDim === 'in' ? '输入利用率' : '输出利用率'}
                  refLabel="满载线"
                  strokeColor="#1ab59a"
                  yMaxOverride={100}
                  formatTick={(v) => `${Math.round(v)}`}
                  formatValue={(v) => v.toFixed(1)}
                  testId="overview-trend-chart"
                />
              )}
            </>
          ) : (
            <>
              <div className="v4-ov-legend">
                <span>
                  <i className="is-bar" />
                  Token 处理量
                </span>
                <span>
                  <i className="is-bar-soft" />
                  缓存命中输入
                </span>
                <small style={{ marginLeft: 'auto' }}>
                  累计 {formatTokens(series.totalProcessed)} · 命中率 {series.hitRate == null ? '—' : formatPercent(series.hitRate, 1)}
                </small>
              </div>
              {series.totalCount === 0 ? (
                <StateNotice kind="missing" compact title="尚无已结束小时桶" description={series.coverageNote} />
              ) : (
                <BarTrendChart
                  points={series.volumePoints}
                  height={186}
                  primaryLabel="Token 处理量"
                  secondaryLabel="缓存命中输入"
                  unit="Token"
                  formatValue={(v) => formatTokens(v)}
                  testId="overview-trend-chart"
                />
              )}
            </>
          )}

          <div className="v4-muted" style={{ fontSize: 11, marginTop: 2 }} data-testid="overview-coverage-note">
            {series.coverageNote}
          </div>
        </section>

        <section className="v4-panel v4-ov-card-pad" data-testid="overview-resource-panel">
          <div className="v4-ov-card-head">
            <h2>算力资源</h2>
            <button type="button" className="v4-link-btn" onClick={() => navigate('/compute/pool')}>
              资源详情 <NavIcon name="right" size={14} />
            </button>
          </div>
          <DonutChart
            segments={donutSegments}
            size={116}
            centerValue={cardDist.deployRate == null ? '—' : `${Math.round(cardDist.deployRate)}%`}
            centerLabel="资源部署率"
            onSegmentClick={(key) => navigate(withQuery('/compute/pool', { status: key }))}
            testId="overview-donut"
          />
          <div className="v4-ov-gpu-grid">
            {modelRows.map((m) => (
              <button
                key={m.model}
                type="button"
                className="v4-ov-gpu-item"
                data-testid={`gpu-model-${m.model}`}
                onClick={() => navigate(withQuery('/compute/pool', { model: m.model }))}
              >
                <div className="v4-ov-gpu-top">
                  <small>{m.label}</small>
                  <b>{m.computeUtil == null ? '—' : `${Math.round(m.computeUtil)}%`}</b>
                </div>
                <div className="v4-ov-gpu-bar">
                  <ProgressBar value={m.computeUtil} color={m.color} label={`${m.label} 计算利用率`} />
                </div>
                <div className="v4-ov-gpu-meta">
                  {m.nodes} 台 {m.cards} 卡 · 闲置 {m.idleCards} · 故障 {m.faultCards}
                </div>
              </button>
            ))}
          </div>
        </section>
      </div>

      {/* 产品线运营表（紧随趋势，1440×900 首屏可见） */}
      <section className="v4-panel" data-testid="overview-product-lines">
        <div className="v4-ov-table-head">
          <div className="v4-ov-table-title">
            <h2>产品线运营</h2>
            <small className="v4-hide-sm">
              输入 / 输出 · Token/s{latestRealizedLabel ? ` · 吞吐取最近已实现桶 ${latestRealizedLabel}` : ''}
            </small>
          </div>
          <button type="button" className="v4-link-btn" onClick={() => navigate('/production/products')}>
            查看全部 <NavIcon name="right" size={14} />
          </button>
        </div>

        {plRows.length === 0 ? (
          <EmptyState title="暂无产品线" description="请先在产品线管理页创建并关联已验收的生产线。" action={<Btn onClick={() => navigate('/production/products')}>前往产品线</Btn>} />
        ) : (
          <div className="v4-table-scroll">
            <table className="v4-compact-table">
              <thead>
                <tr>
                  <th>产品线</th>
                  <th className="num">有效产能</th>
                  <th className="num">实时吞吐</th>
                  <th className="num">输入利用率</th>
                  <th className="num">Token 处理量</th>
                  <th className="num">生产成本</th>
                  <th className="num">成功率</th>
                  <th style={{ textAlign: 'right' }}>保障状态</th>
                </tr>
              </thead>
              <tbody>
                {plRows.map((row) => (
                  <tr
                    key={row.id}
                    className="is-clickable"
                    data-testid={`product-row-${row.id}`}
                    onClick={() => openLineDetail(row)}
                  >
                    <td>
                      <span className="v4-ov-line-name">{row.name}</span>
                      <span className="v4-ov-line-sub">{row.precision}</span>
                    </td>
                    <td className="num">{formatVec(row.effective, false)}</td>
                    <td className="num" title={row.throughputInterval ? `已实现小时桶：${row.throughputInterval}` : '暂无已实现小时桶'}>
                      {row.hasMissingThroughput ? (
                        <span className="v4-muted">—</span>
                      ) : (
                        formatVec(row.throughput, false)
                      )}
                    </td>
                    <td className="num">
                      {row.utilIn == null ? (
                        <span className="v4-muted">—</span>
                      ) : (
                        <div className="v4-ov-util-cell">
                          <ProgressBar
                            value={row.utilIn}
                            color={row.status === '保供风险' ? '#f49944' : '#4687fa'}
                            label={`${row.name} 输入利用率`}
                          />
                          <span>{row.utilIn}%</span>
                        </div>
                      )}
                    </td>
                    <td className="num">{row.processedTokens == null ? '—' : formatTokens(row.processedTokens)}</td>
                    <td className="num">
                      {row.prodCost == null ? (
                        '—'
                      ) : (
                        <span>
                          {formatMoneyShort(row.prodCost)}
                          {row.hourlyProdRate != null ? (
                            <small className="v4-ov-rate-sub" title="当前小时生产费率（独立于周期累计）">
                              费率 ¥{Math.round(row.hourlyProdRate)}/时
                            </small>
                          ) : null}
                        </span>
                      )}
                    </td>
                    <td className="num">{row.successRate == null ? '—' : `${(row.successRate * 100).toFixed(2)}%`}</td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        type="button"
                        className="v4-ov-status-btn"
                        data-testid={`product-status-${row.id}`}
                        title={row.status === '保供风险' || row.status === '需求缺口' ? '点击跳转产能台账查看对应时间窗' : '查看产品线详情'}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (row.status === '保供风险' || row.status === '需求缺口') openLineLedger(row);
                          else openLineDetail(row);
                        }}
                      >
                        <Badge tone={row.statusTone}>{row.status}</Badge>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {riskLine ? (
          <div className="v4-ov-ledger-note" data-testid="overview-risk-banner">
            <span>
              <strong>{riskLine.name}</strong>：
              {isGuaranteeGap ? (
                <>
                  已保障 {formatVec(riskLine.guaranteed)}，当前有效 {formatVec(riskLine.effective)}，保障缺口 {formatVec(riskLine.gap)}
                  {riskLine.guaranteedCustomers.length > 0
                    ? ` · 已保障客户（${riskLine.guaranteedCustomers.length}）：${riskLine.guaranteedCustomers.join('、')}`
                    : ''}
                </>
              ) : (
                <>
                  待满足需求缺口 {formatVec(riskLine.demandGap)}（当前剩余 {formatVec(riskLine.remaining)}）
                  {riskLine.unmetDemandCustomers.length > 0
                    ? ` · 未满足需求客户（${riskLine.unmetDemandCustomers.length}）：${riskLine.unmetDemandCustomers.join('、')}`
                    : ''}
                </>
              )}
            </span>
            <button type="button" className="v4-link-btn" onClick={() => openLineLedger(riskLine)} data-testid="risk-ledger-link">
              查看台账时间窗 <NavIcon name="right" size={13} />
            </button>
          </div>
        ) : null}
      </section>

      {/* 异常与待办 */}
      <section className="v4-panel" data-testid="overview-tasks">
        <div className="v4-ov-table-head">
          <h2>异常与待办</h2>
          <button type="button" className="v4-link-btn" onClick={() => setTasksOpen(true)}>
            查看详情（{tasks.length}） <NavIcon name="right" size={14} />
          </button>
        </div>

        {displayTasks.length === 0 ? (
          <div style={{ padding: '0 21px 16px' }}>
            <StateNotice kind="empty" compact title="当前无异常或待办" description="保障额度充足，所有在线节点与生产线健康运行。" />
          </div>
        ) : (
          <div className="v4-ov-tasks">
            {displayTasks.map((t) => (
              <button
                key={t.id}
                type="button"
                className="v4-ov-task-btn"
                data-testid={`overview-task-${t.id}`}
                onClick={() => navigate(t.targetUrl)}
              >
                <Badge tone={t.tone}>{t.tag}</Badge>
                <span className="v4-ov-task-text" title={t.detail}>
                  {t.title}
                </span>
                {t.affectedCount > 0 ? <span className="v4-ov-task-meta" title={t.affectedLabel}>{t.affectedCount} 客户</span> : null}
                <NavIcon name="right" size={14} />
              </button>
            ))}
          </div>
        )}
      </section>

      {/* 待办与风险抽屉 */}
      <Drawer open={tasksOpen} title={`异常与待办（${tasks.length}）`} onClose={() => setTasksOpen(false)} width={500} testId="overview-tasks-drawer">
        {tasks.length === 0 ? (
          <EmptyState title="暂无异常与待办" description="当前无保障风险、故障、告警或待评估需求。" />
        ) : (
          <ul className="v4-risk-list">
            {tasks.map((t) => (
              <li key={t.id} className="v4-risk-row">
                <Badge tone={t.tone}>{t.tag}</Badge>
                <div className="v4-risk-main">
                  <div className="v4-risk-title">
                    {t.title}
                    {t.affectedCount > 0 ? (
                      <span className="v4-muted" style={{ fontWeight: 400, marginLeft: 8 }}>
                        {t.affectedLabel} {t.affectedCount} 个
                      </span>
                    ) : null}
                  </div>
                  <div className="v4-risk-detail">{t.detail}</div>
                </div>
                <button
                  type="button"
                  className="v4-link-btn"
                  onClick={() => {
                    setTasksOpen(false);
                    navigate(t.targetUrl);
                  }}
                >
                  处置 <NavIcon name="right" size={13} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Drawer>
    </div>
  );
}
