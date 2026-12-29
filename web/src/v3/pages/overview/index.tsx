import React, { useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../../contract';
import { PageHeader, EmptyState, Tag } from '../../shell/ui';
import { Icon } from '../../components/Icon';
import {
  useV3Store, computeOverview, computeLedger, computeLineCapacity, computeRequestStats,
  computeUsageForRange, computeCostBreakdown, computeHourlyUsage, lineFaultInfo, lineEndpointHealthy, labelStatus,
  computeAlertImpact, deptOfGuarantee,
} from '../../mock';
import type { LineRecord, V3State } from '../../mock/types';
import { parseMs, shParts, formatShDateTime, toShDay, addDays, dayStartMs } from '../../mock/time';
import { fmtInt, fmtRmbInt, fmtTokens, fmtPercent, fmtUnitCost } from '../../format';
import {
  PeriodTabs, SegToggle, Legend, TrendChart, parsePeriod, rangeOf, periodCutoffText, periodRangeText,
  daysInRange, dayRange, type Period, type ChartSeries,
} from '../analytics/shared';
import './overview.css';

const C = {
  input: '#2f6bff',
  output: '#00b578',
  hit: '#7c5cff',
  deployed: '#2f6bff',
  pending: '#ff9a3c',
  idle: '#d9dde4',
  gap: '#ff7d00',
};

function chipColor(chip: string): string {
  if (chip.includes('H800')) return '#2f6bff';
  if (chip.includes('910B')) return '#00b578';
  if (chip.includes('A100')) return '#7c5cff';
  return '#2f6bff';
}

function safeRatio(num: number, den: number): number | null {
  return den > 0 ? num / den : null;
}

function fmtPctOf(value: number, base: number): string {
  if (!(base > 0)) return '—';
  return `${Math.round((value / base) * 100)}%`;
}

interface CostTrendBucket {
  label: string;
  rangeLabel: string;
  serviceDeployed: number;
  pending: number;
  idle: number;
  total: number;
  cardHours: number;
  production: number;
  unitCost: number | null;
}

/** 成本趋势：今日/昨日按小时，近 7/30 天按天；每桶来自同一 computeCostBreakdown 明细。 */
function buildCostTrend(state: V3State, period: Period, fromMs: number, toMs: number): CostTrendBucket[] {
  const out: CostTrendBucket[] = [];
  if (period === 'today' || period === 'yesterday') {
    const day = period === 'today' ? toShDay(parseMs(state.clock)) : addDays(toShDay(parseMs(state.clock)), -1);
    const ds = dayStartMs(day);
    const limit = period === 'today' ? Math.max(1, Math.ceil((toMs - ds) / 3600000)) : 24;
    const hourly = period === 'yesterday' ? computeHourlyUsage(state, day) : null;
    for (let h = 0; h < limit && h < 24; h++) {
      const a = ds + h * 3600000;
      const b = period === 'today' ? Math.min(toMs, a + 3600000) : a + 3600000;
      if (b <= a) continue;
      const cb = computeCostBreakdown(state, a, b);
      const production = period === 'today'
        ? computeUsageForRange(state, a, b).total
        : (hourly ? hourly.points[h]?.total || 0 : 0);
      const hh = String(h).padStart(2, '0');
      const endHh = String(Math.min(24, h + 1)).padStart(2, '0');
      out.push({
        label: `${hh}:00`,
        rangeLabel: `${day.slice(5)} ${hh}:00–${endHh === '24' ? '24:00' : `${endHh}:00`}${period === 'today' && b < a + 3600000 ? '（截至当前）' : ''}`,
        serviceDeployed: Math.max(0, cb.deployed - cb.pendingService),
        pending: cb.pendingService,
        idle: cb.idle,
        total: cb.total,
        cardHours: cb.cardHours.total,
        production,
        unitCost: production > 0 ? (cb.total * 1_000_000) / production : null,
      });
    }
    return out;
  }
  for (const day of daysInRange(fromMs, toMs)) {
    const a = dayStartMs(day);
    const b = Math.min(a + 86400000, toMs);
    if (b <= a) continue;
    const cb = computeCostBreakdown(state, a, b);
    const production = computeUsageForRange(state, a, b).total;
    const isToday = day === toShDay(parseMs(state.clock));
    out.push({
      label: day.slice(5),
      rangeLabel: `${day}${isToday ? '（截至当前）' : ''}`,
      serviceDeployed: Math.max(0, cb.deployed - cb.pendingService),
      pending: cb.pendingService,
      idle: cb.idle,
      total: cb.total,
      cardHours: cb.cardHours.total,
      production,
      unitCost: production > 0 ? (cb.total * 1_000_000) / production : null,
    });
  }
  return out;
}

interface LineRowMetrics {
  tputIn: number;
  tputOut: number;
  utilIn: number | null;
  utilOut: number | null;
  hitRate: number | null;
  hasSamples: boolean;
}

/** 产线当前吞吐/利用率：今日按真实请求产线归属；历史汇总无产线维度，按标准产能占比分摊。 */
function lineMetrics(
  state: V3State, line: LineRecord, serviceId: string | null, period: Period, fromMs: number, toMs: number,
): LineRowMetrics {
  const windowSeconds = Math.max(1, (toMs - fromMs) / 1000);
  const lc = computeLineCapacity(state, line.id);
  let tokensIn = 0, tokensOut = 0, hit = 0;
  let hasSamples = false;
  let hitRate: number | null = null;
  if (period === 'today') {
    const stats = computeRequestStats(state, fromMs, toMs, { serviceIds: serviceId ? [serviceId] : undefined, lineId: line.id });
    tokensIn = stats.input; tokensOut = stats.output; hit = stats.hit;
    hasSamples = stats.accepted > 0;
    hitRate = stats.hitRate;
  } else if (serviceId) {
    const usage = computeUsageForRange(state, fromMs, toMs, { serviceIds: [serviceId] });
    const svc = state.services.find((s) => s.id === serviceId);
    const svcLines = (svc ? svc.lineIds : [line.id])
      .map((id) => state.lines.find((l) => l.id === id))
      .filter((l): l is LineRecord => !!l);
    const caps = svcLines.map((l) => ({ l, cap: computeLineCapacity(state, l.id) }));
    const availIn = caps.reduce((a, c) => a + c.cap.availableInput, 0);
    const availOut = caps.reduce((a, c) => a + c.cap.availableOutput, 0);
    const totStdIn = caps.reduce((a, c) => a + c.cap.standardInput, 0);
    const totStdOut = caps.reduce((a, c) => a + c.cap.standardOutput, 0);
    const shareIn = availIn > 0 ? lc.availableInput / availIn : totStdIn > 0 ? lc.standardInput / totStdIn : 0;
    const shareOut = availOut > 0 ? lc.availableOutput / availOut : totStdOut > 0 ? lc.standardOutput / totStdOut : 0;
    tokensIn = usage.input * shareIn;
    tokensOut = usage.output * shareOut;
    hit = usage.hit * shareIn;
    hasSamples = usage.accepted > 0;
    hitRate = usage.hitRate;
  }
  const tputIn = tokensIn / windowSeconds;
  const tputOut = tokensOut / windowSeconds;
  const utilIn = lc.availableInput > 0 ? tokensIn / (lc.availableInput * windowSeconds) : null;
  const utilOut = lc.availableOutput > 0 ? tokensOut / (lc.availableOutput * windowSeconds) : null;
  return { tputIn, tputOut, utilIn, utilOut, hitRate: hasSamples ? hitRate : null, hasSamples };
}

const FRESH_STEPS: Array<{ title: string; desc: string; path: string; label: string }> = [
  { title: '登记算力中心并新建工厂', desc: '在算力中心登记 DC01，创建杭州一厂 F01', path: '/compute/centers', label: '去算力中心' },
  { title: '登记节点并分配给工厂', desc: '录入 H800 / 910B 节点与租期，整机分配给工厂', path: '/compute/pool', label: '去算力池' },
  { title: '组建集群与资源组', desc: '同型号建集群并初始化，把整机划入资源组', path: '/compute/clusters', label: '去计算集群' },
  { title: '登记模型、配方与 QA 基线', desc: '登记模型版本并校验权重，复制配方、录入并发布基线', path: '/models/repository', label: '去模型仓库' },
  { title: '部署产线并接入模型服务', desc: '选择节点部署运行产线，创建并绑定启用模型服务', path: '/production-line/lines', label: '去生产线' },
  { title: '按部门授权模型服务并发起首次调用', desc: '选择部门授权模型服务，在模型服务页直接在线体验，在请求记录验证', path: '/services/bindings', label: '去模型服务' },
];

export default function OverviewPage({ navigate, query }: PageProps) {
  const { state, identity } = useV3Store();
  const queryPeriod = parsePeriod(query, 'yesterday');
  const [period, setPeriod] = useState<Period>(queryPeriod);
  const [trendMode, setTrendMode] = useState<'throughput' | 'hit'>('throughput');
  const [capModelId, setCapModelId] = useState<string>('M01');
  const [allocMode, setAllocMode] = useState<'occupied' | 'idle'>('occupied');
  const [costMode, setCostMode] = useState<'rent' | 'unit'>('rent');
  const [pinnedIdx, setPinnedIdx] = useState<number | null>(null);

  useEffect(() => { setPeriod(queryPeriod); }, [queryPeriod]);
  useEffect(() => { setPinnedIdx(null); }, [period]);
  useEffect(() => {
    if (state.models.length > 0 && !state.models.some((m) => m.id === capModelId)) {
      setCapModelId(state.models[0].id);
    }
  }, [state.models, capModelId]);

  const overview = useMemo(() => computeOverview(state, period), [state, period]);
  const { fromMs, toMs } = useMemo(() => rangeOf(state, period), [state, period]);

  const costTrend = useMemo(() => buildCostTrend(state, period, fromMs, toMs), [state, period, fromMs, toMs]);
  const lineRows = useMemo(() => {
    return state.lines.map((line) => {
      const lc = computeLineCapacity(state, line.id);
      const cluster = state.clusters.find((c) => c.id === line.clusterId);
      const model = state.models.find((m) => m.id === line.modelId);
      const serviceId = line.serviceId || state.services.find((s) => s.lineIds.includes(line.id))?.id || null;
      const metrics = lineMetrics(state, line, serviceId, period, fromMs, toMs);
      const fault = lineFaultInfo(state, line);
      const endpointOk = lineEndpointHealthy(state, line);
      return { line, lc, cluster, model, serviceId, metrics, fault, endpointOk };
    });
  }, [state, period, fromMs, toMs]);

  const gapServices = overview.capacityByService.filter((c) => c.gapInput > 0 || c.gapOutput > 0);
  const activeAlerts = useMemo(() => {
    return state.alerts
      .filter((a) => a.status !== 'closed')
      .slice()
      .sort((a, b) => {
        const rank = (s: string) => (s === 'open' ? 0 : 1);
        return rank(a.status) - rank(b.status) || parseMs(b.createdAt) - parseMs(a.createdAt);
      });
  }, [state.alerts]);

  const changePeriod = (p: Period) => {
    setPeriod(p);
    navigate(`/overview?period=${p}`, { replace: true });
  };

  /* ---------- 未建厂：从零建厂引导 ---------- */
  if (!state.factory) {
    return (
      <div className="v3-page" data-testid="page-P01">
        <PageHeader
          title="生产总览"
          subtitle={<span>当前场景：从零建厂 · 全部数据为浏览器本地模拟，不调用后端或登录</span>}
        />
        <div className="v3-card v3x-setup-card" data-testid="overview-setup-card">
          <div className="v3-card-b">
            <EmptyState
              icon="rocket"
              title="尚未建设工厂"
              desc={<span>当前场景没有算力中心与工厂。从零完成建设后，生产总览会自动展示节点、产线、产量、成本与质量；也可以随时在顶栏「演示控制」切换到日常运营场景。</span>}
              action={(
                <button className="v3-btn primary" onClick={() => navigate('/compute/centers')} data-testid="overview-start-build">
                  开始建设
                </button>
              )}
            />
            <div className="v3x-setup-steps">
              {FRESH_STEPS.map((s, i) => (
                <div className="v3x-setup-step" key={s.path}>
                  <span className="v3x-setup-num">{i + 1}</span>
                  <div>
                    <div className="v3-strong">{s.title}</div>
                    <div className="v3-small v3-text-2">{s.desc}</div>
                    <button className="v3x-card-link" onClick={() => navigate(s.path)}>
                      {s.label} <Icon name="chevronRight" size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  const setupChecks = [
    {
      key: 'nodes',
      title: '节点已分配给工厂',
      desc: `当前 ${fmtInt(overview.snapshot.nodeCount)} 台 / ${fmtInt(overview.snapshot.cardCount)} 卡`,
      done: overview.snapshot.nodeCount > 0,
      path: state.nodes.length > 0 ? '/compute/pool' : '/compute/centers',
      action: state.nodes.length > 0 ? '去算力池' : '登记节点',
    },
    {
      key: 'model',
      title: '模型版本可用',
      desc: state.models.some((m) => m.versions.some((v) => v.status === 'valid')) ? '已有校验通过的模型版本' : '需要登记模型并校验权重地址',
      done: state.models.some((m) => m.versions.some((v) => v.status === 'valid')),
      path: '/models/repository',
      action: '去模型仓库',
    },
    {
      key: 'recipe',
      title: '生产配方已发布',
      desc: state.recipes.some((r) => r.status === 'published') ? '已有已发布配方' : '需要创建/复制配方并完成评测发布',
      done: state.recipes.some((r) => r.status === 'published'),
      path: '/models/recipes',
      action: '去生产配方',
    },
    {
      key: 'baseline',
      title: 'QA 基线已发布',
      desc: state.baselines.some((b) => b.status === 'published') ? '已有有效基线' : '需要录入并发布 QA 基线',
      done: state.baselines.some((b) => b.status === 'published'),
      path: '/models/baselines',
      action: '去 QA 基线',
    },
    {
      key: 'line',
      title: '产线已部署运行',
      desc: state.lines.length > 0 ? `已有 ${state.lines.length} 条产线` : '尚未创建产线',
      done: state.lines.length > 0,
      path: '/production-line/lines',
      action: '去生产线',
    },
    {
      key: 'service',
      title: '模型服务已启用',
      desc: state.services.some((s) => s.status === 'enabled') ? '已有已启用服务' : '尚未创建或启用模型服务',
      done: state.services.some((s) => s.status === 'enabled'),
      path: '/services/bindings',
      action: '去模型服务',
    },
  ];
  const showSetupChecklist = state.lines.length === 0;

  /* ---------- 趋势数据 ---------- */
  let trendPts = overview.trend.points;
  if (period === 'today' && overview.trend.granularity === 'hour') {
    const curH = shParts(parseMs(state.clock)).h;
    trendPts = trendPts.slice(0, Math.min(24, curH + 1));
  }
  const trendIsHour = overview.trend.granularity === 'hour';
  const secPerBucket = trendIsHour ? 3600 : 86400;
  const trendSourceNote = (p: typeof trendPts[number]) => {
    if (period === 'today') return '今日实时请求样本';
    if (period === 'yesterday') return '昨日汇总底稿样本（历史）';
    return p.simulated ? '历史模拟数据（早于昨日）' : '今日实时请求样本';
  };
  const trendEmpty = !trendPts.some((p) => p.input + p.output > 0);
  const trendLabels = trendPts.map((p) => p.label);
  const trendSeries: ChartSeries[] = trendMode === 'throughput'
    ? [
      { key: 'input', label: '输入吞吐', color: C.input, values: trendPts.map((p) => p.input / secPerBucket) },
      { key: 'output', label: '输出吞吐', color: C.output, values: trendPts.map((p) => p.output / secPerBucket) },
    ]
    : [
      { key: 'hitRate', label: '命中率', color: C.hit, values: trendPts.map((p) => (p.input > 0 ? (p.hit / p.input) * 100 : 0)) },
    ];
  const trendSeriesNotes = trendMode === 'throughput' ? ['输入', '输出'] : ['%'];
  const trendPointNotes = trendPts.map((p) => `${trendSourceNote(p)}${p.input === 0 ? ' · 输入为 0，命中率无样本' : ''}`);
  const trendExtraRows = (i: number) => {
    const p = trendPts[i];
    if (!p) return [];
    if (trendMode === 'throughput') {
      return [
        { label: '输入 / 输出 Token', value: `${fmtTokens(p.input)} / ${fmtTokens(p.output)}` },
        { label: '命中率', value: p.input > 0 ? fmtPercent(p.hit / p.input, 2) : '—' },
      ];
    }
    return [
      { label: '输入 / 命中 / 输出', value: `${fmtTokens(p.input)} / ${fmtTokens(p.hit)} / ${fmtTokens(p.output)}` },
      { label: '命中 / 输入', value: p.input > 0 ? fmtPercent(p.hit / p.input, 2) : '—' },
    ];
  };
  const pinnedPoint = pinnedIdx !== null ? trendPts[pinnedIdx] : null;

  /* ---------- 产能分配 ---------- */
  const modelOptions = state.models;
  const capRows = overview.capacityByService.filter((c) => c.modelId === capModelId);
  const capRow = capRows[0] || null;

  /* ---------- 算力分布 ---------- */
  const byChip = overview.snapshot.byChip;

  /* ---------- 成本趋势图数据 ---------- */
  const costTrendLabels = costTrend.map((b) => b.label);
  const costTrendLabelsNote = costTrend.map((b) => b.rangeLabel);
  const costRentSeries: ChartSeries[] = [
    { key: 'serviceDeployed', label: '部署（已归属服务）', color: C.deployed, values: costTrend.map((b) => b.serviceDeployed) },
    { key: 'pending', label: '待归属部署', color: C.pending, values: costTrend.map((b) => b.pending) },
    { key: 'idle', label: '闲置', color: C.idle, values: costTrend.map((b) => b.idle) },
  ];
  const costUnitSeries: ChartSeries[] = [
    { key: 'unit', label: '每百万 Token 成本', color: '#7c5cff', values: costTrend.map((b) => b.unitCost ?? 0) },
  ];
  const costTrendHasData = costTrend.some((b) => b.total > 0);
  const costTrendExtra = (i: number) => {
    const b = costTrend[i];
    if (!b) return [];
    return [
      { label: '合计租金', value: fmtRmbInt(b.total) },
      { label: '累计卡时', value: fmtInt(b.cardHours) },
      { label: '产量', value: fmtTokens(b.production) },
      { label: '单位成本', value: fmtUnitCost(b.unitCost) },
    ];
  };

  const costTotal = overview.cost.total;
  const deployedShare = safeRatio(overview.cost.deployed, costTotal);
  const idleShare = safeRatio(overview.cost.idle, costTotal);

  return (
    <div className="v3-page" data-testid="page-P01">
      <PageHeader
        title="生产总览"
        subtitle={(
          <div className="v3x-ov-meta">
            <span className="v3x-ov-meta-item"><Icon name="clock" size={14} /> 数据期间：{periodRangeText(state, period)}</span>
            <span className="v3x-ov-meta-item">数据截至：{periodCutoffText(state, period)}</span>
            <span className="v3x-ov-meta-item v3x-ov-meta-note">资源与运行状态快照：{formatShDateTime(state.clock)}（模拟时钟）</span>
            {period === '7d' || period === '30d' ? <span className="v3x-ov-meta-note">早于昨日的日期为确定性模拟数据</span> : null}
          </div>
        )}
        actions={<PeriodTabs value={period} onChange={changePeriod} prefix="period" />}
      />

      {/* 当前保障缺口横幅 */}
      {gapServices.length > 0 && (
        <div className="v3x-gap-banner" data-testid="overview-gap-banner" role="alert">
          <span className="v3x-gap-ic"><Icon name="alert-triangle" size={20} /></span>
          <div className="v3x-gap-banner-body">
            <div className="v3x-gap-banner-title">当前保障缺口</div>
            {gapServices.map((g) => {
              const ledger = computeLedger(state, { serviceId: g.serviceId });
              const activeIds = ledger.current?.activeGuaranteeIds || [];
              const affectedDepts = [...new Set(state.guarantees.filter((x) => activeIds.includes(x.id))
                .map((x) => deptOfGuarantee(x, state.apps)))];
              const faultLines = state.lines
                .filter((l) => l.serviceId === g.serviceId)
                .map((l) => ({ l, f: lineFaultInfo(state, l) }))
                .filter((x) => x.f.faulted);
              return (
                <div key={g.serviceId}>
                  受影响服务 <strong>{g.serviceId} {g.name}</strong>
                  {affectedDepts.length > 0 ? <> · 受影响部门：{affectedDepts.join('、')}</> : null}
                  {' '}· 输入缺口 <strong>{fmtInt(g.gapInput)}</strong> Token/s · 输出缺口 <strong>{fmtInt(g.gapOutput)}</strong> Token/s
                  {faultLines.length > 0 ? `（原因：${faultLines.map((x) => `${x.l.id} ${x.f.reason}`).join('；')}）` : ''}
                </div>
              );
            })}
          </div>
          <div className="v3x-gap-banner-actions">
            <button className="v3-btn primary" onClick={() => navigate(`/capacity/ledger?service=${gapServices[0].serviceId}&period=today`)} data-testid="overview-gap-action">
              处理缺口
            </button>
            <button className="v3-btn ghost" onClick={() => navigate('/planning/demands')}>
              查看需求
            </button>
          </div>
        </div>
      )}

      {/* KPI 一行 6 项 */}
      <div className="v3-kpi-grid" data-testid="overview-kpis">
        <button className="v3-kpi v3x-kpi-link" data-testid="kpi-nodes" onClick={() => navigate(`/compute/pool?period=${period}`)} title="查看算力池">
          <div className="v3-kpi-label">算力节点 <span className="v3x-kpi-click-hint"><Icon name="chevronRight" size={12} /></span></div>
          <div className="v3-kpi-value">{fmtInt(overview.snapshot.nodeCount)} 台 / {fmtInt(overview.snapshot.cardCount)} 卡</div>
        </button>
        <button className="v3-kpi v3x-kpi-link" data-testid="kpi-lines" onClick={() => navigate(`/production-line/lines?period=${period}&status=running`)} title="查看在产产线">
          <div className="v3-kpi-label">在产产线 <span className="v3x-kpi-click-hint"><Icon name="chevronRight" size={12} /></span></div>
          <div className="v3-kpi-value">{fmtInt(overview.snapshot.runningLineCount)} 条</div>
        </button>
        <button className="v3-kpi v3x-kpi-link" data-testid="kpi-services" onClick={() => navigate(`/services/bindings?period=${period}`)} title="查看模型服务">
          <div className="v3-kpi-label">模型服务 <span className="v3x-kpi-click-hint"><Icon name="chevronRight" size={12} /></span></div>
          <div className="v3-kpi-value">{fmtInt(overview.snapshot.availableServiceCount)} 个</div>
        </button>
        <button className="v3-kpi v3x-kpi-link" data-testid="kpi-output" onClick={() => navigate(`/analytics/usage?period=${period}`)} title="查看用量分析">
          <div className="v3-kpi-label">Token 产量 <span className="v3x-kpi-click-hint"><Icon name="chevronRight" size={12} /></span></div>
          <div className="v3-kpi-value">{fmtTokens(overview.usage.total)}</div>
        </button>
        <button className="v3-kpi v3x-kpi-link" data-testid="kpi-cost" onClick={() => navigate(`/analytics/cost?period=${period}`)} title="查看成本分析">
          <div className="v3-kpi-label">算力成本 <span className="v3x-kpi-click-hint"><Icon name="chevronRight" size={12} /></span></div>
          <div className="v3-kpi-value">{fmtRmbInt(overview.cost.total)}</div>
        </button>
        <button className="v3-kpi v3x-kpi-link" data-testid="kpi-success" onClick={() => navigate(`/analytics/production?period=${period}`)} title="查看生产分析">
          <div className="v3-kpi-label">请求成功率 <span className="v3x-kpi-click-hint"><Icon name="chevronRight" size={12} /></span></div>
          <div className="v3-kpi-value">{fmtPercent(overview.usage.successRate, 2)}</div>
        </button>
      </div>

      {/* 已建厂但无产线：建设清单 */}
      {showSetupChecklist && (
        <div className="v3-card v3x-setup-card" data-testid="overview-setup-card">
          <div className="v3-card-h">
            <div className="v3-card-title">开始生产前的检查清单</div>
            <div className="v3-card-desc">已建厂但尚无产线，请补齐缺少的节点、模型、配方、基线并部署产线</div>
          </div>
          <div className="v3-card-b">
            {(() => {
              const missing = setupChecks.filter((c) => !c.done);
              const doneCount = setupChecks.length - missing.length;
              return (
                <>
                  <div className="v3-small v3-text-2">已完成 {doneCount}/{setupChecks.length} 项{missing.length > 0 ? `，缺少：${missing.map((m) => m.title).join('、')}` : '，可以开始部署产线'}</div>
                  <div className="v3x-checklist">
                    {setupChecks.map((c) => (
                      <div className={`v3x-check-row ${c.done ? 'done' : ''}`} key={c.key} data-testid={`setup-check-${c.key}`}>
                        <span className="v3x-check-ic">{c.done ? <Icon name="check" size={13} /> : <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#c9cdd4', display: 'inline-block' }} />}</span>
                        <div className="v3x-check-main">
                          <div className="v3x-check-title">{c.title} <Tag tone={c.done ? 'ok' : 'warn'}>{c.done ? '已完成' : '待完成'}</Tag></div>
                          <div className="v3x-check-desc">{c.desc}</div>
                        </div>
                        <button className="v3-btn sm ghost" onClick={() => navigate(c.path)}>{c.action}</button>
                      </div>
                    ))}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* 第一行：生产趋势 + 产能分析 */}
      <div className="v3x-ov-grid-main">
        <div className="v3-card" data-testid="overview-trend-card">
          <div className="v3-card-h">
            <div>
              <div className="v3-card-title">生产趋势</div>
              <div className="v3-card-desc">
                {trendIsHour ? `按小时展示${period === 'yesterday' ? '昨日（00–08 20% / 08–16 50% / 16–24 30% 汇总底稿）' : period === 'today' ? '今日截至模拟当前时刻' : '所选期间按小时汇总'}` : '按天展示所选期间'}
                {' · '}悬停或点击时间点查看样本
              </div>
            </div>
            <div className="v3-card-actions v3x-chart-toolbar">
              <SegToggle
                options={[
                  { key: 'throughput', label: '输入/输出' },
                  { key: 'hit', label: '命中率' },
                ]}
                value={trendMode}
                onChange={(k) => { setTrendMode(k as 'throughput' | 'hit'); setPinnedIdx(null); }}
                testIdPrefix="trend"
              />
            </div>
          </div>
          <div className="v3-card-b">
            <div className="v3-flex-between v3-mb-8">
              <Legend
                items={trendMode === 'throughput'
                  ? [
                    { label: '输入吞吐（Token/s）', color: C.input },
                    { label: '输出吞吐（Token/s）', color: C.output },
                  ]
                  : [{ label: '命中率（%）', color: C.hit }]}
              />
              <span className="v3x-note">{period === 'yesterday' ? '历史汇总样本（非当前实时）' : period === 'today' ? '当前实时样本' : '含历史模拟与今日实时样本'}</span>
            </div>
            <TrendChart
              testId="overview-trend-chart"
              ariaLabel="生产趋势"
              labels={trendLabels}
              series={trendSeries}
              step={trendIsHour}
              height={230}
              formatValue={trendMode === 'throughput' ? (n) => fmtInt(n) : (n) => `${n.toFixed(0)}%`}
              formatAxis={trendMode === 'throughput' ? (n) => fmtInt(n) : (n) => `${n.toFixed(0)}%`}
              seriesNotes={trendSeriesNotes}
              pointNotes={trendPointNotes}
              extraRows={trendExtraRows}
              empty={trendEmpty}
              emptyText="所选期间暂无请求样本"
              onPointClick={(i) => setPinnedIdx(i)}
            />
            {pinnedPoint && (
              <div className="v3x-chart-pinned" data-testid="trend-pinned-point">
                <strong>已选时间点 {pinnedPoint.label}</strong>
                <span>（{trendSourceNote(pinnedPoint)}）</span>
                <span>输入吞吐 {fmtInt(pinnedPoint.input / secPerBucket)} Token/s</span>
                <span>输出吞吐 {fmtInt(pinnedPoint.output / secPerBucket)} Token/s</span>
                <span>命中率 {pinnedPoint.input > 0 ? fmtPercent(pinnedPoint.hit / pinnedPoint.input, 2) : '—'}</span>
                <button className="v3x-row-btn" onClick={() => setPinnedIdx(null)}>清除</button>
              </div>
            )}
          </div>
        </div>

        <div className="v3-card" data-testid="overview-capacity-card">
          <div className="v3-card-h">
            <div>
              <div className="v3-card-title">产能分析</div>
              <div className="v3-card-desc">按模型查看当前标准、已保障与剩余可用（Token/s）</div>
            </div>
            <div className="v3-card-actions">
              <select
                className="v3-select"
                style={{ width: 'auto', minWidth: 140 }}
                value={capModelId}
                onChange={(e) => setCapModelId(e.target.value)}
                data-testid="capacity-model-select"
                aria-label="选择模型"
              >
                {modelOptions.length === 0 && <option value="">暂无模型</option>}
                {modelOptions.map((m) => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="v3-card-b">
            {!capRow ? (
              <div className="v3x-cap-empty">
                {modelOptions.length === 0
                  ? '暂无模型，请先在模型仓库登记模型与配方。'
                  : `${state.models.find((m) => m.id === capModelId)?.name || '所选模型'} 尚未部署可用模型服务（标准 0 / 可用 0）。`}
              </div>
            ) : (
              <>
                <div className="v3x-cap-topline">
                  <strong>{capRow.serviceId} {capRow.name}</strong>
                  <span>可用（实际）<strong>{fmtInt(capRow.availableInput)} / {fmtInt(capRow.availableOutput)}</strong></span>
                  <span className="v3x-note">快照 {formatShDateTime(state.clock)}</span>
                </div>
                <Legend items={[
                  { label: '已保障', color: C.input, rect: true },
                  { label: '剩余可用', color: '#dbe8ff', rect: true },
                  ...(capRow.gapInput > 0 || capRow.gapOutput > 0 ? [{ label: '缺口', color: C.gap, rect: true }] : []),
                ]} />
                {([
                  { key: 'input', label: '输入 Token/s', std: capRow.standardInput, avail: capRow.availableInput, guar: capRow.guaranteedInput, rem: capRow.remainingInput, gap: capRow.gapInput },
                  { key: 'output', label: '输出 Token/s', std: capRow.standardOutput, avail: capRow.availableOutput, guar: capRow.guaranteedOutput, rem: capRow.remainingOutput, gap: capRow.gapOutput },
                ] as const).map((dim) => {
                  const base = Math.max(dim.std, dim.guar + dim.rem, dim.avail);
                  const gPct = base > 0 ? Math.min(100, (dim.guar / base) * 100) : 0;
                  const rPct = base > 0 ? Math.min(100 - gPct, (dim.rem / base) * 100) : 0;
                  return (
                    <div className="v3x-cap-dim" key={dim.key} data-testid={`capacity-${dim.key}`}>
                      <div className="v3x-cap-dim-label">
                        <span>{dim.label}</span>
                        <span className="v3x-cap-dim-nums">
                          <strong>{fmtInt(dim.guar)}</strong> / {fmtInt(dim.std)} · 剩余 {fmtInt(dim.rem)}
                        </span>
                      </div>
                      <div className="v3x-cap-bar" role="img" aria-label={`${dim.label} 已保障 ${fmtPctOf(dim.guar, base)} 剩余 ${fmtPctOf(dim.rem, base)}`}>
                        {gPct > 0 && (
                          <div className="v3x-cap-seg guaranteed" style={{ width: `${gPct}%` }}>
                            <span className="v3x-cap-seg-label">{fmtPctOf(dim.guar, base)}</span>
                          </div>
                        )}
                        {rPct > 0 && (
                          <div className="v3x-cap-seg remaining" style={{ width: `${rPct}%` }}>
                            <span className="v3x-cap-seg-label">{fmtPctOf(dim.rem, base)}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
                {(capRow.gapInput > 0 || capRow.gapOutput > 0) && (
                  <div className="v3x-cap-gap-line">
                    <Icon name="alert-triangle" size={14} />
                    当前缺口：输入 {fmtInt(capRow.gapInput)} · 输出 {fmtInt(capRow.gapOutput)} Token/s
                    <button className="v3x-row-btn" onClick={() => navigate(`/capacity/ledger?service=${capRow.serviceId}&period=today`)}>处理缺口</button>
                  </div>
                )}
                {capRow.availableInput < capRow.standardInput && capRow.gapInput === 0 && capRow.gapOutput === 0 && (
                  <div className="v3x-note v3-mt-8">可用产能低于标准（存在故障/停机/端点异常或未就绪部分），已保障未超出可用。</div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* 第二行：算力分布 + 成本构成 */}
      <div className="v3x-ov-grid-two">
        <div className="v3-card" data-testid="overview-alloc-card">
          <div className="v3-card-h">
            <div>
              <div className="v3-card-title">算力分布</div>
              <div className="v3-card-desc">按机型查看节点卡数占用与空闲</div>
            </div>
            <div className="v3-card-actions">
              <SegToggle
                options={[
                  { key: 'occupied', label: '占用' },
                  { key: 'idle', label: '空闲' },
                ]}
                value={allocMode}
                onChange={(k) => setAllocMode(k as 'occupied' | 'idle')}
                testIdPrefix="alloc-mode"
              />
            </div>
          </div>
          <div className="v3-card-b">
            <div className="v3x-alloc-summary">
              已部署 <b>{fmtInt(overview.snapshot.deployedCards)}</b> 卡 · 空闲 <b>{fmtInt(overview.snapshot.idleCards)}</b> 卡（组内空闲 {fmtInt(overview.snapshot.groupedIdleCards)} · 未分组 {fmtInt(overview.snapshot.ungroupedCards)}）
            </div>
            {byChip.length === 0 ? (
              <div className="v3x-empty-line">暂无已分配节点</div>
            ) : byChip.map((c) => {
              const value = allocMode === 'occupied' ? c.deployed : c.idle;
              const ratio = safeRatio(value, c.total);
              const pct = ratio === null ? null : ratio * 100;
              const color = chipColor(c.chipLabel);
              return (
                <div className="v3x-alloc-row" key={c.chipLabel} data-testid={`alloc-row-${c.chipLabel.replace(/\s+/g, '-')}`}>
                  <div className="v3x-alloc-name">{c.chipLabel}</div>
                  <div className="v3x-alloc-mid">
                    <div className="v3x-alloc-nums">
                      <strong>{fmtInt(value)}</strong> / {fmtInt(c.total)}（{allocMode === 'occupied' ? '已占用' : '空闲'}）
                      <span className="v3x-num-muted"> · 占用/空闲 {fmtInt(c.deployed)} / {fmtInt(c.idle)}</span>
                    </div>
                    <div className="v3x-alloc-track">
                      <div className="v3x-alloc-fill" style={{ width: `${pct ?? 0}%`, background: color }} />
                    </div>
                  </div>
                  <div className="v3x-alloc-pct">{pct === null ? '—' : `${Math.round(pct)}%`}</div>
                </div>
              );
            })}
            <div className="v3x-snap-note">
              快照时间：{formatShDateTime(state.clock)}（与所选期间用量分开统计；整机占用变化后刷新）
            </div>
          </div>
        </div>

        <div className="v3-card" data-testid="overview-cost-card">
          <div className="v3-card-h">
            <div>
              <div className="v3-card-title">成本构成</div>
              <div className="v3-card-desc">期间成本趋势 · 按所选期间</div>
            </div>
            <div className="v3-card-actions">
              <SegToggle
                options={[
                  { key: 'rent', label: '租金' },
                  { key: 'unit', label: '单位成本' },
                ]}
                value={costMode}
                onChange={(k) => setCostMode(k as 'rent' | 'unit')}
                testIdPrefix="cost-mode"
              />
            </div>
          </div>
          <div className="v3-card-b">
            {costMode === 'rent' ? (
              <>
                {costTotal > 0 ? (
                  <>
                    <div
                      className="v3x-cost-stack"
                      role="img"
                      aria-label={`成本构成 部署 ${fmtRmbInt(overview.cost.deployed)} 闲置 ${fmtRmbInt(overview.cost.idle)}`}
                      onClick={() => navigate(`/analytics/cost?period=${period}`)}
                      title="点击进入成本分析"
                      data-testid="overview-cost-stack"
                    >
                      {deployedShare !== null && deployedShare > 0 && (
                        <div className="v3x-cap-seg deployed" style={{ width: `${deployedShare * 100}%` }}>
                          <span className="v3x-cap-seg-label">{Math.round(deployedShare * 100)}%</span>
                        </div>
                      )}
                      {idleShare !== null && idleShare > 0 && (
                        <div className="v3x-cap-seg idle" style={{ width: `${idleShare * 100}%` }}>
                          <span className="v3x-cap-seg-label">{Math.round(idleShare * 100)}%</span>
                        </div>
                      )}
                    </div>
                    <div className="v3x-cost-legend">
                      <span className="v3x-cost-legend-item"><i style={{ background: C.deployed }} /> 部署 <b>{fmtRmbInt(overview.cost.deployed)}</b></span>
                      <span className="v3x-cost-legend-item"><i style={{ background: C.idle }} /> 闲置 <b>{fmtRmbInt(overview.cost.idle)}</b></span>
                    </div>
                    {overview.cost.pendingService > 0 && (
                      <div className="v3x-note v3-mt-8">
                        其中待归属部署成本 {fmtRmbInt(overview.cost.pendingService)}（已占用未绑定服务，单列于成本分析）
                      </div>
                    )}
                  </>
                ) : (
                  <div className="v3x-empty-line">所选期间暂无成本数据</div>
                )}
                <div className="v3x-cost-trend-label">
                  <span>成本趋势（{period === 'today' || period === 'yesterday' ? '按小时' : '按天'}）</span>
                  <span>累计 {fmtRmbInt(costTotal)} · {fmtInt(overview.cost.cardHours.total)} 卡时</span>
                </div>
                <TrendChart
                  testId="overview-cost-trend"
                  ariaLabel="成本趋势"
                  labels={costTrendLabels}
                  series={costRentSeries}
                  stacked
                  height={132}
                  formatValue={(n) => fmtRmbInt(n)}
                  formatAxis={(n) => fmtRmbInt(n)}
                  pointNotes={costTrendLabelsNote}
                  extraRows={costTrendExtra}
                  empty={!costTrendHasData}
                  emptyText="所选期间暂无成本数据"
                />
              </>
            ) : (
              <>
                <div className="v3x-cost-unit-list">
                  <div className="v3x-cost-unit-row">
                    <span>工厂综合单位成本（含闲置）</span>
                    <b data-testid="overview-unit-cost">{fmtUnitCost(overview.cost.factoryCostPerMillion)}<span className="v3-small v3-muted"> / 百万 Token</span></b>
                  </div>
                  {overview.cost.byService.length === 0 ? (
                    <div className="v3x-empty-line">所选期间暂无服务产量样本</div>
                  ) : overview.cost.byService.map((s) => (
                    <div className="v3x-cost-unit-row" key={s.serviceId}>
                      <span>
                        {s.serviceId} {s.name}
                        <span className="v3-small v3-muted"> · 产量 {fmtTokens(s.production)} · 成本 {fmtRmbInt(s.cost)}</span>
                      </span>
                      <b>{fmtUnitCost(s.costPerMillion)}<span className="v3-small v3-muted"> / 百万 Token</span></b>
                    </div>
                  ))}
                </div>
                <div className="v3x-cost-trend-label">
                  <span>单位成本趋势（{period === 'today' || period === 'yesterday' ? '按小时' : '按天'}）</span>
                  <span>零产量桶单位成本显示 —</span>
                </div>
                <TrendChart
                  testId="overview-unit-trend"
                  ariaLabel="单位成本趋势"
                  labels={costTrendLabels}
                  series={costUnitSeries}
                  height={126}
                  formatValue={(n) => fmtUnitCost(n)}
                  formatAxis={(n) => `¥${n.toFixed(2)}`}
                  pointNotes={costTrendLabelsNote}
                  extraRows={(i) => {
                    const b = costTrend[i];
                    if (!b) return [];
                    return [
                      { label: '租金 / 产量', value: `${fmtRmbInt(b.total)} / ${fmtTokens(b.production)}` },
                      { label: '单位成本', value: fmtUnitCost(b.unitCost) },
                    ];
                  }}
                  empty={!costTrend.some((b) => b.unitCost !== null)}
                  emptyText="所选期间暂无产量样本，单位成本显示 —"
                />
              </>
            )}
            <div className="v3x-cost-card-foot">
              <span className="v3x-note">仅整机租赁成本；工厂租金 = 闲置 + 部署</span>
              <button className="v3x-card-link" onClick={() => navigate(`/analytics/cost?period=${period}`)} data-testid="overview-cost-drill">
                进入成本分析 <Icon name="chevronRight" size={13} />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 产线运行状态 */}
      <div className="v3-card v3x-overview-table-card" data-testid="overview-lines-card">
        <div className="v3-card-h">
          <div className="v3-card-title">产线运行状态</div>
          <div className="v3-card-actions">
            <button className="v3x-card-link" onClick={() => navigate('/production-line/lines')} data-testid="overview-lines-all">
              查看全部 <Icon name="chevronRight" size={13} />
            </button>
          </div>
        </div>
        <div className="v3-card-b np" style={{ paddingTop: 12 }}>
          {lineRows.length === 0 ? (
            <EmptyState
              icon="factory"
              title="暂无产线"
              desc="尚未部署生产线。完成节点、模型、配方与基线后，在生产线页面创建并部署首条产线。"
              action={<button className="v3-btn primary sm" onClick={() => navigate('/production-line/lines')}>去创建产线</button>}
            />
          ) : (
            <div className="v3-table-wrap" style={{ borderLeft: 0, borderRight: 0, borderRadius: 0 }}>
              <table className="v3-table" data-testid="overview-lines-table">
                <thead>
                  <tr>
                    <th>产线</th>
                    <th>模型</th>
                    <th>机型</th>
                    <th>部署方式</th>
                    <th className="num">节点（台）</th>
                    <th className="num">标准输入 / 输出（Token/s）</th>
                    <th className="num">当前吞吐 输入 / 输出（Token/s）</th>
                    <th className="num">利用率（输入）</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {lineRows.map(({ line, lc, cluster, model, metrics, fault, endpointOk }) => {
                    const statusLabel = fault.faulted
                      ? (line.id === 'L02' && state.faults.l02Fault ? '故障' : fault.reason || labelStatus(line.status))
                      : !endpointOk ? '端点异常' : line.pendingScale ? '扩容待处理' : labelStatus(line.status);
                    const tone = fault.faulted || !endpointOk ? 'err' : line.pendingScale ? 'warn' : line.status === 'running' ? 'ok' : 'ghost';
                    return (
                      <tr
                        key={line.id}
                        className="v3x-table-link-row"
                        data-testid={`overview-line-row-${line.id}`}
                        onClick={() => navigate(`/production-line/lines?id=${line.id}`)}
                      >
                        <td><strong>{line.id}</strong> <span className="v3x-num-muted">{line.name !== line.id ? line.name : ''}</span></td>
                        <td>{model ? model.name : line.modelId} <span className="v3x-num-muted">{line.versionId}</span></td>
                        <td>{cluster?.chipLabel || '—'}</td>
                        <td>{line.topology === 'mixed' ? 'PD混合' : 'PD分离'}</td>
                        <td className="num">{line.assignments.length}</td>
                        <td className="num">{fmtInt(lc.standardInput)} / {fmtInt(lc.standardOutput)}</td>
                        <td className="num">{fmtInt(metrics.tputIn)} / {fmtInt(metrics.tputOut)}</td>
                        <td className="num" title={`输入利用率 ${fmtPercent(metrics.utilIn, 1)} · 输出利用率 ${fmtPercent(metrics.utilOut, 1)}`}>
                          {fmtPercent(metrics.utilIn, 1)}
                        </td>
                        <td>
                          <span className="v3x-status-cell">
                            {tone === 'ok' ? (
                              <span className="v3x-pill ok"><i className="v3-dot" /> {statusLabel}</span>
                            ) : (
                              <Tag tone={tone === 'err' ? 'err' : tone === 'warn' ? 'warn' : 'ghost'} dot>{statusLabel}</Tag>
                            )}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
        {lineRows.length > 0 && (
          <div className="v3x-ov-table-note">
            当前吞吐与利用率口径：今日按真实请求的产线归属计算；昨日及多日历史汇总不含产线维度，按各产线标准产能占比分摊（已标注历史样本）。
            {overview.snapshot.runningLineCount === 0 && state.lines.length > 0 ? ' 当前无运行中产线（在产产线为 0）。' : ''}
          </div>
        )}
      </div>

      {/* 异常告警 */}
      <div className="v3-card v3x-alerts-card" data-testid="overview-alerts-card">
        <div className="v3-card-h">
          <div className="v3-card-title">异常告警</div>
          <div className="v3-card-actions">
            <button className="v3x-card-link" onClick={() => navigate('/system/alerts')} data-testid="overview-alerts-all">
              全部告警 <Icon name="chevronRight" size={13} />
            </button>
          </div>
        </div>
        <div className="v3-card-b">
          {activeAlerts.length === 0 ? (
            <div className="v3x-alerts-ok" data-testid="overview-alerts-empty">
              <span className="v3x-alerts-ok-ic"><Icon name="check" size={14} /></span>
              <span>暂无异常</span>
            </div>
          ) : (
            <>
              {activeAlerts.slice(0, 3).map((a) => {
                const levelLabel = a.level === 'critical' ? '严重' : a.level === 'warning' ? '警告' : '提示';
                const levelTone = a.level === 'critical' ? 'err' : a.level === 'warning' ? 'warn' : 'info';
                const impact = computeAlertImpact(state, a);
                return (
                  <div
                    className="v3x-alert-row"
                    key={a.id}
                    data-testid={`overview-alert-${a.id}`}
                    onClick={() => navigate(`/system/alerts?id=${a.id}`)}
                  >
                    <div className="v3x-alert-main">
                      <div className="v3x-alert-title">{a.title}</div>
                      <div className="v3x-alert-desc">{a.desc}</div>
                      <div className="v3x-alert-excerpt">
                        对象：{a.resourceType} {a.resourceId} · {formatShDateTime(a.createdAt)}
                        {impact.affectedDepts.length > 0 ? ` · 受影响部门：${impact.affectedDepts.join('、')}` : ''}
                      </div>
                    </div>
                    <div className="v3x-alert-side">
                      <Tag tone={levelTone}>{levelLabel}</Tag>
                      <Tag tone={a.status === 'open' ? 'warn' : 'ghost'}>{labelStatus(a.status)}</Tag>
                      {a.recoveredAt ? <Tag tone="ok">已恢复</Tag> : null}
                      <Icon name="chevronRight" size={14} />
                    </div>
                  </div>
                );
              })}
              {activeAlerts.length > 3 && (
                <div className="v3x-note v3-mt-8">另有 {activeAlerts.length - 3} 条未关闭告警，请在告警中心查看。</div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export const pages: Record<string, React.ComponentType<PageProps>> = {
  '/overview': OverviewPage,
};