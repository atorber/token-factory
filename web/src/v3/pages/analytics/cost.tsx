import React, { useMemo, useState } from 'react';
import type { PageProps } from '../../contract';
import { PageHeader, EmptyState, Tag } from '../../shell/ui';
import { Icon } from '../../components/Icon';
import {
  useV3Store, computeCostBreakdown, computeUsageForRange, computeLineCapacity, computeServiceCapacity,
} from '../../mock';
import type { CostNodeSegment } from '../../mock';
import type { V3State } from '../../mock/types';
import { parseMs, dayStartMs, toShDay, formatShDateTime } from '../../mock/time';
import { fmtInt, fmtRmbInt, fmtTokens, fmtUnitCost } from '../../format';
import { canViewCost } from '../../permissions';
import {
  PeriodTabs, TrendChart, parsePeriod, rangeOf, periodRangeText, periodCutoffText, fmtInterval,
  fmtDurationSeconds, daysInRange, type Period, type ChartSeries,
} from './shared';
import './analytics.css';

interface Dims {
  chip: string;
  cluster: string;
  line: string;
  service: string;
}

const C = {
  deployed: '#2f6bff',
  pending: '#ff9a3c',
  idle: '#d9dde4',
};

function matchSeg(seg: CostNodeSegment, d: Dims, ignoreService = false): boolean {
  if (seg.category === 'unassigned') return false;
  if (d.chip !== 'all' && seg.chipLabel !== d.chip) return false;
  if (d.cluster !== 'all' && seg.clusterId !== d.cluster) return false;
  if (d.line !== 'all' && seg.lineId !== d.line) return false;
  if (!ignoreService && d.service !== 'all' && seg.serviceId !== d.service) return false;
  return true;
}

interface Agg {
  deployed: number;
  idle: number;
  total: number;
  pending: number;
  cardHours: { total: number; deployed: number; idle: number; pending: number };
}

function aggSegs(segs: CostNodeSegment[]): Agg {
  let deployed = 0, idle = 0, pending = 0;
  let chDeployed = 0, chIdle = 0, chPending = 0, chTotal = 0;
  for (const s of segs) {
    if (s.category === 'unassigned') continue;
    if (s.category === 'idle') {
      idle += s.cost; chIdle += s.cardHours;
    } else {
      deployed += s.cost; chDeployed += s.cardHours;
    }
    if (s.category === 'pending_service') {
      pending += s.cost; chPending += s.cardHours;
    }
    chTotal += s.cardHours;
  }
  return {
    deployed, idle, total: deployed + idle, pending,
    cardHours: { total: chTotal, deployed: chDeployed, idle: chIdle, pending: chPending },
  };
}

interface CostBucket {
  label: string;
  rangeLabel: string;
  serviceDeployed: number;
  pending: number;
  idle: number;
  total: number;
  cardHours: number;
}

/** 成本趋势：今日/昨日按小时，近 7/30 天按天；每桶均从 computeCostBreakdown 明细按同一筛选聚合。 */
function buildCostBuckets(
  state: V3State, period: Period, fromMs: number, toMs: number, dims: Dims,
): CostBucket[] {
  const slices: Array<{ a: number; b: number; label: string; rangeLabel: string }> = [];
  if (period === 'today' || period === 'yesterday') {
    const today = toShDay(parseMs(state.clock));
    const day = period === 'today' ? today : toShDay(fromMs);
    const ds = dayStartMs(day);
    const limit = period === 'today' ? Math.max(1, Math.ceil((toMs - ds) / 3600000)) : 24;
    for (let h = 0; h < limit && h < 24; h++) {
      const a = ds + h * 3600000;
      const b = period === 'today' ? Math.min(toMs, a + 3600000) : a + 3600000;
      if (b <= a) continue;
      const hh = String(h).padStart(2, '0');
      const end = String(Math.min(24, h + 1)).padStart(2, '0');
      slices.push({
        a, b,
        label: `${hh}:00`,
        rangeLabel: `${day.slice(5)} ${hh}:00–${end === '24' ? '24:00' : `${end}:00`}${period === 'today' && b < a + 3600000 ? '（截至当前）' : ''}`,
      });
    }
  } else {
    for (const day of daysInRange(fromMs, toMs)) {
      const a = dayStartMs(day);
      const b = Math.min(a + 86400000, toMs);
      if (b <= a) continue;
      slices.push({
        a, b,
        label: day.slice(5),
        rangeLabel: `${day}${day === toShDay(parseMs(state.clock)) ? '（截至当前）' : ''}`,
      });
    }
  }
  return slices.map(({ a, b, label, rangeLabel }) => {
    const cb = computeCostBreakdown(state, a, b);
    const segs = cb.byNode.filter((s) => matchSeg(s, dims));
    const ag = aggSegs(segs);
    return {
      label,
      rangeLabel,
      serviceDeployed: Math.max(0, ag.deployed - ag.pending),
      pending: ag.pending,
      idle: ag.idle,
      total: ag.total,
      cardHours: ag.cardHours.total,
    };
  });
}

function CostDenied({ navigate }: { navigate: PageProps['navigate'] }) {
  return (
    <div className="v3-page" data-testid="page-P17">
      <PageHeader title="成本分析" subtitle="P17 · 运营分析" actions={<Tag tone="warn">无权限</Tag>} />
      <div className="v3-card">
        <div className="v3-card-b">
          <EmptyState
            icon="lock"
            title="无权查看成本数据"
            desc={<span>成本与单位成本仅对综合操作员开放；应用负责人不可见任何成本入口与数据。应用负责人可在用量分析查看授权应用自身的用量与质量。</span>}
            action={<button className="v3-btn primary sm" onClick={() => navigate('/analytics/usage')}>前往用量分析</button>}
          />
        </div>
      </div>
    </div>
  );
}

function CostBody({ navigate, query }: PageProps) {
  const { state } = useV3Store();
  const qPeriod = parsePeriod(query, 'yesterday');
  const [period, setPeriod] = useState<Period>(qPeriod);
  const [chip, setChip] = useState(query.get('chip') || 'all');
  const [clusterId, setClusterId] = useState(query.get('cluster') || 'all');
  const [lineId, setLineId] = useState(query.get('line') || 'all');
  const [serviceId, setServiceId] = useState(query.get('service') || 'all');
  const [expandedService, setExpandedService] = useState<string | null>(null);
  const [expandedLineKey, setExpandedLineKey] = useState<string | null>(null);

  const chipOptions = useMemo(() => {
    const set = new Set<string>();
    for (const c of state.clusters) set.add(c.chipLabel);
    for (const n of state.nodes) set.add(n.chipLabel);
    for (const d of state.deviceCatalog) set.add(d.chipLabel);
    return [...set];
  }, [state.clusters, state.nodes, state.deviceCatalog]);

  const activeChip = chip !== 'all' && chipOptions.includes(chip) ? chip : 'all';
  const activeCluster = clusterId !== 'all' && state.clusters.some((c) => c.id === clusterId) ? clusterId : 'all';
  const activeLine = lineId !== 'all' && state.lines.some((l) => l.id === lineId) ? lineId : 'all';
  const activeService = serviceId !== 'all' && state.services.some((s) => s.id === serviceId) ? serviceId : 'all';
  const dims: Dims = { chip: activeChip, cluster: activeCluster, line: activeLine, service: activeService };
  const hasDimFilter = activeChip !== 'all' || activeCluster !== 'all' || activeLine !== 'all' || activeService !== 'all';

  const { fromMs, toMs } = useMemo(() => rangeOf(state, period), [state, period]);
  const cost = useMemo(() => computeCostBreakdown(state, fromMs, toMs), [state, fromMs, toMs]);

  const filteredSegs = useMemo(
    () => cost.byNode.filter((s) => matchSeg(s, dims)),
    [cost, activeChip, activeCluster, activeLine, activeService],
  );
  const unboundSegs = useMemo(
    () => cost.byNode.filter((s) => s.category === 'pending_service' && matchSeg(s, dims, true)),
    [cost, activeChip, activeCluster, activeLine],
  );

  const agg: Agg = useMemo(() => {
    if (!hasDimFilter) {
      return {
        deployed: cost.deployed,
        idle: cost.idle,
        total: cost.total,
        pending: cost.pendingService,
        cardHours: {
          total: cost.cardHours.total,
          deployed: cost.cardHours.deployed,
          idle: cost.cardHours.idle,
          pending: cost.cardHours.pendingService,
        },
      };
    }
    return aggSegs(filteredSegs);
  }, [hasDimFilter, cost, filteredSegs]);

  const buckets = useMemo(
    () => buildCostBuckets(state, period, fromMs, toMs, dims),
    [state, period, fromMs, toMs, activeChip, activeCluster, activeLine, activeService],
  );

  const chipOrClusterFilter = activeChip !== 'all' || activeCluster !== 'all';
  let scopeUnit: number | null = null;
  let scopeProduction: number | null = null;
  let unitNote = '';
  if (!hasDimFilter) {
    scopeProduction = cost.productionTotal;
    scopeUnit = cost.factoryCostPerMillion;
    unitNote = '工厂口径（工厂总租金 ÷ 总产量，含闲置）';
  } else if (chipOrClusterFilter) {
    scopeUnit = null;
    unitNote = '机型/集群维度仅展示成本明细，不折算单位成本';
  } else if (activeService !== 'all') {
    const u = computeUsageForRange(state, fromMs, toMs, { serviceIds: [activeService] });
    scopeProduction = u.total;
    scopeUnit = scopeProduction > 0 ? (agg.total * 1_000_000) / scopeProduction : null;
    unitNote = `${activeService} 服务口径（服务部署成本 ÷ 同期服务产量）`;
  } else if (activeLine !== 'all') {
    const line = state.lines.find((l) => l.id === activeLine);
    const svcId = line?.serviceId || state.services.find((s) => s.lineIds.includes(activeLine))?.id || null;
    if (svcId) {
      const u = computeUsageForRange(state, fromMs, toMs, { serviceIds: [svcId] });
      const cap = line ? computeLineCapacity(state, line.id) : null;
      const svcCap = computeServiceCapacity(state, svcId);
      const share = svcCap.standardInput > 0 && cap ? cap.standardInput / svcCap.standardInput : 0;
      scopeProduction = u.total * share;
      scopeUnit = scopeProduction > 0 ? (agg.total * 1_000_000) / scopeProduction : null;
      unitNote = `产线按所属服务 ${svcId} 标准产能占比分摊`;
    } else {
      scopeUnit = null;
      unitNote = '产线未绑定服务，无产量口径';
    }
  }
  if (hasDimFilter && scopeUnit === null && scopeProduction !== null && scopeProduction === 0 && agg.total > 0) {
    unitNote += ' · 零产量保留成本，单位成本显示 —';
  }

  /* ---------- 服务 → 产线 → 节点分段 ---------- */
  const serviceRows = useMemo(() => {
    const ids = new Set<string>();
    for (const s of filteredSegs) if (s.serviceId) ids.add(s.serviceId);
    if (!hasDimFilter) for (const b of cost.byService) ids.add(b.serviceId);
    if (activeService !== 'all') ids.add(activeService);
    const rows = [...ids].map((sid) => {
      const svc = state.services.find((s) => s.id === sid);
      const segs = filteredSegs.filter((s) => s.serviceId === sid);
      const ag = aggSegs(segs);
      const usage = computeUsageForRange(state, fromMs, toMs, { serviceIds: [sid] });
      let production = usage.total;
      if (activeLine !== 'all') {
        const line = state.lines.find((l) => l.id === activeLine);
        const cap = line ? computeLineCapacity(state, line.id) : null;
        const svcCap = computeServiceCapacity(state, sid);
        const share = svcCap.standardInput > 0 && cap ? cap.standardInput / svcCap.standardInput : 0;
        production = production * share;
      }
      // 机型/集群筛选无法归属产量，单位成本显示“—”
      const unit = chipOrClusterFilter ? null : production > 0 ? (ag.total * 1_000_000) / production : null;
      const lineMap = new Map<string, { lineId: string; cost: number; cardHours: number; segs: CostNodeSegment[] }>();
      for (const s of segs) {
        if (!s.lineId) continue;
        const cur = lineMap.get(s.lineId) || { lineId: s.lineId, cost: 0, cardHours: 0, segs: [] };
        cur.cost += s.cost; cur.cardHours += s.cardHours; cur.segs.push(s);
        lineMap.set(s.lineId, cur);
      }
      const lines = [...lineMap.values()].sort((a, b) => a.lineId.localeCompare(b.lineId));
      return {
        serviceId: sid,
        name: svc ? `${svc.id} ${svc.displayName || svc.name}` : sid,
        callId: svc?.callId || '',
        cost: ag.total,
        cardHours: ag.cardHours.total,
        deployed: ag.deployed,
        pending: ag.pending,
        production,
        unit,
        unitBlocked: chipOrClusterFilter,
        lines,
      };
    });
    rows.sort((a, b) => b.cost - a.cost || a.serviceId.localeCompare(b.serviceId));
    return rows;
  }, [filteredSegs, cost.byService, state, fromMs, toMs, activeLine, activeService, hasDimFilter, chipOrClusterFilter]);

  const unboundCost = unboundSegs.reduce((a, s) => a + s.cost, 0);
  const unboundCardHours = unboundSegs.reduce((a, s) => a + s.cardHours, 0);

  const trendLabels = buckets.map((b) => b.label);
  const trendNotes = buckets.map((b) => b.rangeLabel);
  const trendSeries: ChartSeries[] = [
    { key: 'serviceDeployed', label: '部署（已归属服务）', color: C.deployed, values: buckets.map((b) => b.serviceDeployed) },
    { key: 'pending', label: '待归属部署', color: C.pending, values: buckets.map((b) => b.pending) },
    { key: 'idle', label: '闲置', color: C.idle, values: buckets.map((b) => b.idle) },
  ];
  const trendEmpty = !buckets.some((b) => b.total > 0);

  const clearFilters = () => {
    setChip('all'); setClusterId('all'); setLineId('all'); setServiceId('all');
    setExpandedService(null); setExpandedLineKey(null);
  };
  const noNodes = state.nodes.length === 0;

  return (
    <div className="v3-page" data-testid="page-P17">
      <PageHeader
        title="成本分析"
        subtitle={(
          <span>
            {periodRangeText(state, period)} · 数据截至 {periodCutoffText(state, period)} · 仅整机租赁成本，按服务 → 产线 → 节点与占用区间切段归属；工厂总计只计明细一次
          </span>
        )}
        actions={<PeriodTabs value={period} onChange={setPeriod} prefix="period" />}
      />

      <div className="v3-card">
        <div className="v3-card-b">
          <div className="v3x-filter-grid">
            <div className="v3x-filter-field">
              <label htmlFor="p17-chip">机型</label>
              <select id="p17-chip" className="v3-select" value={activeChip} onChange={(e) => setChip(e.target.value)} data-testid="p17-filter-chip">
                <option value="all">全部机型</option>
                {chipOptions.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div className="v3x-filter-field">
              <label htmlFor="p17-cluster">集群</label>
              <select id="p17-cluster" className="v3-select" value={activeCluster} onChange={(e) => setClusterId(e.target.value)} data-testid="p17-filter-cluster">
                <option value="all">全部集群</option>
                {state.clusters.map((c) => <option key={c.id} value={c.id}>{c.id} {c.chipLabel}</option>)}
              </select>
            </div>
            <div className="v3x-filter-field">
              <label htmlFor="p17-line">产线</label>
              <select id="p17-line" className="v3-select" value={activeLine} onChange={(e) => setLineId(e.target.value)} data-testid="p17-filter-line">
                <option value="all">全部产线</option>
                {state.lines.map((l) => <option key={l.id} value={l.id}>{l.id}</option>)}
              </select>
            </div>
            <div className="v3x-filter-field">
              <label htmlFor="p17-service">模型服务</label>
              <select id="p17-service" className="v3-select" value={activeService} onChange={(e) => setServiceId(e.target.value)} data-testid="p17-filter-service">
                <option value="all">全部模型服务</option>
                {state.services.map((s) => <option key={s.id} value={s.id}>{s.id} {s.displayName || s.name}</option>)}
              </select>
            </div>
            <div className="v3x-filter-field" style={{ justifyContent: 'flex-end' }}>
              <label>&nbsp;</label>
              <button className="v3-btn sm ghost" onClick={clearFilters} disabled={!hasDimFilter} data-testid="p17-filter-clear">
                清除筛选
              </button>
            </div>
          </div>
          {hasDimFilter && (
            <div className="v3-note v3-mt-8">
              当前为筛选范围小计：同一占用分段只计入一次，不逐层相加；未筛选时展示工厂总计（闲置 + 部署）。
            </div>
          )}
        </div>
      </div>

      {/* KPI */}
      <div className="v3-kpi-grid" data-testid="cost-kpis">
        <div className="v3-kpi" data-testid="cost-kpi-total">
          <div className="v3-kpi-label">租金合计</div>
          <div className="v3-kpi-value">{fmtRmbInt(agg.total)}</div>
          <div className="v3-kpi-extra">{hasDimFilter ? '筛选范围小计' : '工厂总计（闲置 + 部署）'}</div>
        </div>
        <div className="v3-kpi" data-testid="cost-kpi-deployed">
          <div className="v3-kpi-label">部署成本</div>
          <div className="v3-kpi-value">{fmtRmbInt(agg.deployed)}</div>
          <div className="v3-kpi-extra">已归属 {fmtRmbInt(agg.deployed - agg.pending)} · 待归属 {fmtRmbInt(agg.pending)}</div>
        </div>
        <div className="v3-kpi" data-testid="cost-kpi-idle">
          <div className="v3-kpi-label">闲置成本</div>
          <div className="v3-kpi-value">{fmtRmbInt(agg.idle)}</div>
          <div className="v3-kpi-extra">闲置 {fmtInt(agg.cardHours.idle)} 卡时</div>
        </div>
        <div className="v3-kpi" data-testid="cost-kpi-pending">
          <div className="v3-kpi-label">待归属部署成本</div>
          <div className="v3-kpi-value">{fmtRmbInt(agg.pending)}</div>
          <div className="v3-kpi-extra">未绑定服务 {fmtInt(agg.cardHours.pending)} 卡时</div>
        </div>
        <div className="v3-kpi" data-testid="cost-kpi-cardhours">
          <div className="v3-kpi-label">累计卡时</div>
          <div className="v3-kpi-value">{fmtInt(agg.cardHours.total)} 卡时</div>
          <div className="v3-kpi-extra">部署 {fmtInt(agg.cardHours.deployed)} · 闲置 {fmtInt(agg.cardHours.idle)}</div>
        </div>
        <div className="v3-kpi" data-testid="cost-kpi-unit">
          <div className="v3-kpi-label">每百万 Token 成本</div>
          <div className="v3-kpi-value">{fmtUnitCost(scopeUnit)}</div>
          <div className="v3-kpi-extra">元 / 百万 Token · {unitNote}</div>
        </div>
      </div>

      {noNodes ? (
        <div className="v3-card">
          <div className="v3-card-b">
            <EmptyState
              icon="calculator"
              title="暂无成本数据"
              desc="当前尚未建厂或未分配任何算力节点，因此没有租赁占用与成本明细。请先在算力中心建厂并登记、分配节点。"
              action={<button className="v3-btn primary sm" onClick={() => navigate('/compute/centers')}>去算力中心</button>}
            />
          </div>
        </div>
      ) : (
        <>
          {/* 成本趋势 */}
          <div className="v3-card" data-testid="cost-trend-card">
            <div className="v3-card-h">
              <div>
                <div className="v3-card-title">成本趋势</div>
                <div className="v3-card-desc">
                  {period === 'today' || period === 'yesterday' ? '按小时' : '按天'} · 部署（已归属服务）+ 待归属部署 + 闲置 = 租金合计
                  {' · '}工厂总计只计明细一次
                </div>
              </div>
              <div className="v3-card-actions v3x-legend">
                {trendSeries.map((s) => (
                  <span className="v3x-legend-item" key={s.key}>
                    <i className="v3x-legend-swatch rect" style={{ background: s.color }} />
                    {s.label}
                  </span>
                ))}
              </div>
            </div>
            <div className="v3-card-b">
              <TrendChart
                testId="cost-trend-chart"
                ariaLabel="成本趋势"
                labels={trendLabels}
                series={trendSeries}
                stacked
                height={200}
                formatValue={(n) => fmtRmbInt(n)}
                formatAxis={(n) => fmtRmbInt(n)}
                pointNotes={trendNotes}
                extraRows={(i) => {
                  const b = buckets[i];
                  if (!b) return [];
                  return [
                    { label: '租金合计', value: fmtRmbInt(b.total) },
                    { label: '累计卡时', value: `${fmtInt(b.cardHours)} 卡时` },
                  ];
                }}
                empty={trendEmpty}
                emptyText="所选期间暂无成本数据"
              />
            </div>
          </div>

          {/* 服务 → 产线 → 节点分段明细 */}
          <div className="v3-card" data-testid="cost-services-card">
            <div className="v3-card-h">
              <div>
                <div className="v3-card-title">服务成本与下钻</div>
                <div className="v3-card-desc">点击服务展开产线，再点击产线查看节点 / 整机租价 / 占用区间 / 分段金额；每笔分段只归属一次</div>
              </div>
            </div>
            <div className="v3-card-b np" style={{ paddingTop: 10 }}>
              <div className="v3-table-wrap" style={{ borderLeft: 0, borderRight: 0, borderRadius: 0 }} data-testid="cost-services-table">
                <table className="v3-table v3x-wide-table">
                  <thead>
                    <tr>
                      <th>模型服务</th>
                      <th>期间绑定产线</th>
                      <th className="num">卡时</th>
                      <th className="num">租金（元）</th>
                      <th className="num">同期产量（Token）</th>
                      <th className="num">每百万 Token 成本</th>
                      <th>明细</th>
                    </tr>
                  </thead>
                  <tbody>
                    {serviceRows.length === 0 ? (
                      <tr>
                        <td colSpan={7}>
                          <div className="v3x-empty-line">所选筛选范围内暂无已归属模型服务的部署成本明细</div>
                        </td>
                      </tr>
                    ) : serviceRows.map((r) => {
                      const open = expandedService === r.serviceId;
                      return (
                        <React.Fragment key={r.serviceId}>
                          <tr
                            className="v3x-table-link-row"
                            data-testid={`cost-service-${r.serviceId}`}
                            onClick={() => { setExpandedService(open ? null : r.serviceId); setExpandedLineKey(null); }}
                            aria-expanded={open}
                          >
                            <td>
                              <strong>{r.name}</strong>
                              <div className="v3-small v3-muted">{r.serviceId}{r.callId ? ` · ${r.callId}` : ''}</div>
                            </td>
                            <td>{r.lines.length > 0 ? r.lines.map((l) => l.lineId).join('、') : '—'}</td>
                            <td className="num">{fmtInt(r.cardHours)}</td>
                            <td className="num"><strong>{fmtRmbInt(r.cost)}</strong></td>
                            <td className="num">{fmtTokens(r.production)}</td>
                            <td className="num" title={r.unitBlocked ? '机型/集群筛选下不折算单位成本' : r.production === 0 && r.cost > 0 ? '零产量保留成本，单位成本显示 —' : undefined}>
                              {fmtUnitCost(r.unit)}
                              {r.unitBlocked ? <span className="v3x-num-muted"> *</span> : null}
                            </td>
                            <td>
                              <button className="v3x-row-btn" onClick={(e) => { e.stopPropagation(); setExpandedService(open ? null : r.serviceId); setExpandedLineKey(null); }}>
                                {open ? '收起' : '展开产线'}
                              </button>
                            </td>
                          </tr>
                          {open && (
                            <tr>
                              <td colSpan={7} style={{ background: '#fafbfc', padding: '10px 14px 14px' }}>
                                <div className="v3-small v3-text-2 v3-mb-8">
                                  {r.serviceId} 服务：部署成本 {fmtRmbInt(r.deployed)}（其中待归属 {fmtRmbInt(r.pending)}）· 卡时 {fmtInt(r.cardHours)} · 产量 {fmtTokens(r.production)} · 每百万 Token 成本 {fmtUnitCost(r.unit)}
                                </div>
                                {r.lines.length === 0 ? (
                                  <div className="v3x-empty-line" style={{ padding: '10px 0' }}>所选期间该服务无部署占用分段（可能未绑定运行产线或已下线）</div>
                                ) : (
                                  <div className="v3-table-wrap" data-testid={`cost-lines-${r.serviceId}`}>
                                    <table className="v3x-detail-table">
                                      <thead>
                                        <tr>
                                          <th>产线</th>
                                          <th>机型 / 节点</th>
                                          <th className="num">卡时</th>
                                          <th className="num">分段金额（¥）</th>
                                          <th className="num">分段数</th>
                                          <th>节点明细</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {r.lines.map((ln) => {
                                          const key = `${r.serviceId}|${ln.lineId}`;
                                          const lineOpen = expandedLineKey === key;
                                          const chips = [...new Set(ln.segs.map((s) => s.chipLabel))].join(' / ') || '—';
                                          const nodesCount = new Set(ln.segs.map((s) => s.nodeId)).size;
                                          return (
                                            <React.Fragment key={ln.lineId}>
                                              <tr
                                                className="v3x-table-link-row"
                                                data-testid={`cost-line-${r.serviceId}-${ln.lineId}`}
                                                onClick={() => setExpandedLineKey(lineOpen ? null : key)}
                                                aria-expanded={lineOpen}
                                              >
                                                <td><strong>{ln.lineId}</strong></td>
                                                <td>{chips} · {nodesCount} 台</td>
                                                <td className="num">{fmtInt(ln.cardHours)}</td>
                                                <td className="num"><strong>{fmtRmbInt(ln.cost)}</strong></td>
                                                <td className="num">{ln.segs.length}</td>
                                                <td>
                                                  <button className="v3x-row-btn" onClick={(e) => { e.stopPropagation(); setExpandedLineKey(lineOpen ? null : key); }}>
                                                    {lineOpen ? '收起节点' : '展开节点 / 租价 / 占用区间'}
                                                  </button>
                                                </td>
                                              </tr>
                                              {lineOpen && (
                                                <tr>
                                                  <td colSpan={6} style={{ padding: '8px 10px 12px' }}>
                                                    <div className="v3-table-wrap" data-testid={`cost-segments-${r.serviceId}-${ln.lineId}`}>
                                                      <table className="v3x-detail-table">
                                                        <thead>
                                                          <tr>
                                                            <th>节点</th>
                                                            <th>机型</th>
                                                            <th>集群 / 资源组</th>
                                                            <th>产线</th>
                                                            <th>归属</th>
                                                            <th className="num">整机租价（¥/h）</th>
                                                            <th className="num">卡数</th>
                                                            <th>占用区间</th>
                                                            <th className="num">时长（h）</th>
                                                            <th className="num">卡时</th>
                                                            <th className="num">分段金额（¥）</th>
                                                          </tr>
                                                        </thead>
                                                        <tbody>
                                                          {ln.segs.map((seg, idx) => (
                                                            <tr key={`${seg.nodeId}-${seg.from}-${idx}`} data-testid={`cost-segment-${seg.nodeId}-${idx}`}>
                                                              <td><strong>{seg.nodeName}</strong> <span className="v3x-num-muted">{seg.nodeId}</span></td>
                                                              <td>{seg.chipLabel}</td>
                                                              <td>{seg.clusterId || '—'} / {seg.groupId || '—'}</td>
                                                              <td>{seg.lineId || '—'}</td>
                                                              <td>
                                                                {seg.category === 'pending_service'
                                                                  ? <Tag tone="warn">待归属部署</Tag>
                                                                  : seg.category === 'idle'
                                                                    ? <Tag tone="ghost">闲置</Tag>
                                                                    : <span>{seg.serviceId}</span>}
                                                              </td>
                                                              <td className="num">{fmtRmbInt(seg.hourlyRate)}</td>
                                                              <td className="num">{seg.cards}</td>
                                                              <td title={`${formatShDateTime(seg.from)} → ${formatShDateTime(seg.to)}（${fmtDurationSeconds(seg.seconds)}）`}>
                                                                {fmtInterval(seg.from, seg.to)}
                                                              </td>
                                                              <td className="num">{(seg.seconds / 3600).toFixed(2)}</td>
                                                              <td className="num">{fmtInt(seg.cardHours)}</td>
                                                              <td className="num"><strong>{fmtRmbInt(seg.cost)}</strong></td>
                                                            </tr>
                                                          ))}
                                                        </tbody>
                                                      </table>
                                                    </div>
                                                  </td>
                                                </tr>
                                              )}
                                            </React.Fragment>
                                          );
                                        })}
                                      </tbody>
                                    </table>
                                  </div>
                                )}
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="v3x-ov-table-note" style={{ paddingTop: 10 }}>
              服务成本 = 该服务绑定产线在期间内的占用分段金额之和；服务下钻到产线、节点与占用区间，展示整机租价、卡数、时长、卡时与分段金额。
              零产量服务保留成本且每百万 Token 成本显示「—」；机型/集群筛选下不折算单位成本（标 *）。
            </div>
          </div>

          {/* 未绑定服务 / 待归属部署成本 单列 */}
          <div className="v3-card" data-testid="cost-unbound">
            <div className="v3-card-h">
              <div>
                <div className="v3-card-title">未绑定服务成本明细（待归属部署成本）</div>
                <div className="v3-card-desc">节点已占用但产线未绑定模型服务的期间单列于此处，不计入任何模型服务成本；绑定/解绑变更按时间切段</div>
              </div>
              <div className="v3-card-actions">
                <span className="v3x-pill warn">待归属 {fmtRmbInt(unboundCost)} · {fmtInt(unboundCardHours)} 卡时</span>
              </div>
            </div>
            <div className="v3-card-b" style={{ paddingTop: 10 }}>
              <div className="v3-flex-between v3-mb-8">
                <span className="v3x-note">待归属部署成本合计：<strong data-testid="cost-unbound-total">{fmtRmbInt(unboundCost)}</strong>（{fmtInt(unboundCardHours)} 卡时 · {unboundSegs.length} 个分段）</span>
                <span className="v3x-note">已包含在工厂「部署成本 / 租金合计」中，只计一次</span>
              </div>
              {unboundSegs.length === 0 ? (
                <div className="v3x-empty-line" data-testid="cost-unbound-empty">所选期间无待归属部署成本（所有占用节点均已绑定模型服务）</div>
              ) : (
                <div className="v3-table-wrap" data-testid="cost-unbound-table">
                  <table className="v3x-detail-table">
                    <thead>
                      <tr>
                        <th>节点</th>
                        <th>机型</th>
                        <th>集群 / 资源组</th>
                        <th>产线</th>
                        <th className="num">整机租价（¥/h）</th>
                        <th className="num">卡数</th>
                        <th>占用区间</th>
                        <th className="num">时长（h）</th>
                        <th className="num">卡时</th>
                        <th className="num">分段金额（¥）</th>
                      </tr>
                    </thead>
                    <tbody>
                      {unboundSegs.map((seg, idx) => (
                        <tr key={`${seg.nodeId}-${seg.from}-${idx}`} data-testid={`cost-unbound-segment-${seg.nodeId}-${idx}`}>
                          <td><strong>{seg.nodeName}</strong></td>
                          <td>{seg.chipLabel}</td>
                          <td>{seg.clusterId || '—'} / {seg.groupId || '—'}</td>
                          <td>{seg.lineId || '—'}</td>
                          <td className="num">{fmtRmbInt(seg.hourlyRate)}</td>
                          <td className="num">{seg.cards}</td>
                          <td>{fmtInterval(seg.from, seg.to)}</td>
                          <td className="num">{(seg.seconds / 3600).toFixed(2)}</td>
                          <td className="num">{fmtInt(seg.cardHours)}</td>
                          <td className="num"><strong>{fmtRmbInt(seg.cost)}</strong></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* 模拟口径说明 */}
      <div className="v3-card" data-testid="cost-assumptions">
        <div className="v3-card-h">
          <div className="v3-card-title">模拟租价与口径说明</div>
        </div>
        <div className="v3-card-b">
          <ul className="v3x-note-list">
            <li><strong>模拟租价假设：</strong>{state.deviceCatalog.map((d) => `${d.chipLabel} 整机 ¥${d.hourlyRate}/台·小时（${d.cards} 卡 → ¥${(d.hourlyRate / d.cards).toFixed(2)}/卡·小时）`).join('；')}。仅整机租赁为唯一费用来源，单机只用部分卡也按独占整机计费。</li>
            <li><strong>扩展效率 {state.config.extensionEfficiency}（模拟假设）：</strong>标准产能 = QA 基线双维吞吐 × 完整单元数 × 扩展效率；首版演示扩展效率取 1。</li>
            <li><strong>切段与归属：</strong>按租约、工厂分配、占用开始/释放、绑定/解绑变更切分占用区间，精确到秒；预热、停止保留与故障占用期间仍计部署租金，释放后转闲置。同一物理占用同一时刻只归属一个模型服务。</li>
            <li><strong>不重复相加：</strong>工厂租金 = 闲置成本 + 部署成本；部署成本 = 已归属模型服务成本合计 + 待归属部署成本（未绑定服务单列）；工厂总计只计明细一次，机型/集群/资源组/产线与服务是同一笔费用的不同切面。</li>
            <li><strong>单位成本：</strong>服务每百万 Token 成本 = 同期服务部署成本 × 1,000,000 ÷ 同期服务总产量；无产量保留实际成本并显示「—」。工厂综合单位成本以工厂总租金（含闲置）为分子、总产量为分母。</li>
            <li><strong>维度边界：</strong>成本仅按机型、集群、产线、模型服务与节点归属分析；用量与质量统计仅在用量分析查看，不分摊也不计入任何成本维度。</li>
          </ul>
        </div>
      </div>
    </div>
  );
}

export default function CostPage(props: PageProps) {
  const { identity } = useV3Store();
  if (!canViewCost(identity)) return <CostDenied navigate={props.navigate} />;
  return <CostBody {...props} />;
}