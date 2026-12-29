import React, { useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../../contract';
import { PageHeader } from '../../shell/ui';
import { Icon } from '../../components/Icon';
import {
  useV3Store, computeUsageForRange, computeRequestStats, computeHourlyUsage, filterRequests,
  deptOfGrant, deptOfGuarantee, deptOfDemand, deptOfRequest, deptOfUsageRow,
} from '../../mock';
import { deptScopeIds, allowedServiceIds, filterRequestsForIdentity } from '../../permissions';
import type { UsageFilter } from '../../mock';
import { addDays, parseMs, shParts, toShDay, toShIso } from '../../mock/time';
import { fmtInt, fmtTokens, fmtPercent, fmtMs } from '../../format';
import {
  PeriodTabs, SegToggle, Legend, TrendChart, parsePeriod, rangeOf, periodRangeText, periodCutoffText,
  daysInRange, type Period, type ChartSeries,
} from './shared';
import './analytics.css';

const C = {
  input: '#2f6bff',
  hit: '#7c5cff',
  output: '#00b578',
};

interface ServiceAgg {
  serviceId: string;
  name: string;
  depts: string[];
  input: number;
  hit: number;
  output: number;
  total: number;
  accepted: number;
  success: number;
  hitRate: number | null;
  successRate: number | null;
}

interface DeptAgg {
  dept: string;
  services: string[];
  input: number;
  hit: number;
  output: number;
  total: number;
  accepted: number;
  success: number;
  hitRate: number | null;
  successRate: number | null;
}

interface DetailRow {
  dept: string;
  serviceId: string;
  name: string;
  input: number;
  hit: number;
  output: number;
  total: number;
  accepted: number;
  success: number;
  hitRate: number | null;
  successRate: number | null;
}

interface ChartPoint {
  label: string;
  input: number;
  hit: number;
  output: number;
  total: number;
  accepted: number;
}

function serviceLabel(services: { id: string; name?: string; displayName?: string }[], serviceId: string): string {
  const svc = services.find((s) => s.id === serviceId);
  if (!svc) return serviceId;
  return `${svc.id} ${svc.displayName || svc.name || ''}`.trim();
}

export default function UsagePage({ query, navigate }: PageProps) {
  const { state, identity } = useV3Store();
  const qPeriod = parsePeriod(query, 'yesterday');
  const [period, setPeriod] = useState<Period>(qPeriod);
  const [dept, setDept] = useState(query.get('dept') || 'all');
  const [serviceId, setServiceId] = useState(query.get('service') || 'all');
  const [granularity, setGranularity] = useState<'hour' | 'day'>(qPeriod === '7d' || qPeriod === '30d' ? 'day' : 'hour');
  const [selectedService, setSelectedService] = useState<string | null>(query.get('service') || null);
  const [selectedDept, setSelectedDept] = useState<string | null>(null);

  useEffect(() => { setPeriod(qPeriod); }, [qPeriod]);

  /* ---------- 权限范围：所有行、汇总、图表、排行与下钻均经同一套 helper 过滤 ---------- */
  const scopeDepts = deptScopeIds(state, identity); // operator: null; appowner: ['客服部']
  const allowedSvcs = allowedServiceIds(state, identity); // operator: null; appowner: 动态授权服务
  const serviceOptions = useMemo(
    () => (allowedSvcs === null ? state.services : state.services.filter((s) => allowedSvcs.includes(s.id))),
    [state.services, allowedSvcs],
  );

  const deptOptions = useMemo(() => {
    if (scopeDepts) return [...scopeDepts];
    const set = new Set<string>();
    for (const day of Object.values(state.usageDays)) {
      for (const r of day.rows) set.add(deptOfUsageRow(r, state.apps));
    }
    for (const g of state.grants) set.add(deptOfGrant(g, state.apps));
    for (const g of state.guarantees) set.add(deptOfGuarantee(g, state.apps));
    for (const d of state.demands) set.add(deptOfDemand(d, state.apps));
    for (const r of state.requests) set.add(deptOfRequest(r, state.apps));
    for (const u of state.users) if (u.dept && u.roles.includes('app_owner') && u.scope !== 'all') set.add(u.dept);
    set.delete('未分配部门');
    return [...set].filter(Boolean);
  }, [state, scopeDepts]);

  const activeDept = dept !== 'all' && deptOptions.includes(dept) ? dept : 'all';
  const activeService = serviceId !== 'all' && serviceOptions.some((s) => s.id === serviceId) ? serviceId : 'all';

  const { fromMs, toMs } = useMemo(() => rangeOf(state, period), [state, period]);

  const effectiveDepts = useMemo(() => {
    if (scopeDepts) return activeDept !== 'all' ? [activeDept] : [...scopeDepts];
    return activeDept !== 'all' ? [activeDept] : undefined;
  }, [scopeDepts, activeDept]);
  const effectiveServiceIds = useMemo(
    () => (activeService !== 'all' ? [activeService] : undefined),
    [activeService],
  );

  const usageFilter: UsageFilter = useMemo(
    () => ({ depts: effectiveDepts, serviceIds: effectiveServiceIds }),
    [effectiveDepts, effectiveServiceIds],
  );

  const inScope = (row: { dept?: string; serviceId: string }): boolean => {
    const d = row.dept || '未分配部门';
    if (scopeDepts && !scopeDepts.includes(d)) return false;
    if (effectiveDepts && !effectiveDepts.includes(d)) return false;
    if (effectiveServiceIds && !effectiveServiceIds.includes(row.serviceId)) return false;
    return true;
  };

  const summary = useMemo(
    () => computeUsageForRange(state, fromMs, toMs, usageFilter),
    [state, fromMs, toMs, usageFilter],
  );
  const stats = useMemo(
    () => computeRequestStats(state, fromMs, toMs, usageFilter),
    [state, fromMs, toMs, usageFilter],
  );
  /** 防御性二次过滤：与权限 helper 完全一致的请求范围（用于下钻提示与校验）。 */
  const scopedRequests = useMemo(() => {
    const base = filterRequests(state, {
      fromMs, toMs, depts: effectiveDepts, serviceIds: effectiveServiceIds,
    });
    return filterRequestsForIdentity(state, identity, base);
  }, [state, identity, fromMs, toMs, effectiveDepts, effectiveServiceIds]);

  const scopedRows = useMemo(
    () => summary.rows.filter((r) => inScope(r)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [summary.rows, scopeDepts, effectiveDepts, effectiveServiceIds],
  );

  /* ---------- 图表数据（小时 / 日） ---------- */
  const chartData = useMemo(() => {
    const today = toShDay(parseMs(state.clock));
    const yday = addDays(today, -1);
    const points: ChartPoint[] = [];
    const notes: string[] = [];
    if (granularity === 'hour') {
      if (period === 'today' || period === 'yesterday') {
        const day = period === 'today' ? today : yday;
        const res = computeHourlyUsage(state, day, usageFilter);
        const curH = period === 'today' ? shParts(parseMs(state.clock)).h : 23;
        for (const p of res.points) {
          if (period === 'today' && p.hour > curH) continue;
          points.push({
            label: `${String(p.hour).padStart(2, '0')}:00`,
            input: p.input, hit: p.hit, output: p.output, total: p.total, accepted: p.accepted,
          });
          notes.push(period === 'today'
            ? '今日实时请求样本'
            : `${res.simulated ? '历史模拟/汇总' : '昨日汇总底稿样本（历史）'}`);
        }
        return { points, notes, granularityLabel: '按小时' };
      }
      const days = daysInRange(fromMs, toMs);
      const acc = Array.from({ length: 24 }, (_, hour) => ({ hour, input: 0, hit: 0, output: 0, total: 0, accepted: 0 }));
      let anySim = false;
      for (const day of days) {
        const res = computeHourlyUsage(state, day, usageFilter);
        if (res.simulated) anySim = true;
        for (const p of res.points) {
          acc[p.hour].input += p.input; acc[p.hour].hit += p.hit; acc[p.hour].output += p.output;
          acc[p.hour].total += p.total; acc[p.hour].accepted += p.accepted;
        }
      }
      for (const p of acc) {
        points.push({ label: `${String(p.hour).padStart(2, '0')}:00`, input: p.input, hit: p.hit, output: p.output, total: p.total, accepted: p.accepted });
        notes.push(`所选期间同一小时汇总${anySim ? '（含历史模拟数据）' : '（今日实时样本）'}`);
      }
      return { points, notes, granularityLabel: '按小时（跨日同时段汇总）' };
    }
    // 按天
    const dayMap = new Map<string, { input: number; hit: number; output: number; accepted: number }>();
    for (const r of scopedRows) {
      const cur = dayMap.get(r.day) || { input: 0, hit: 0, output: 0, accepted: 0 };
      cur.input += r.input; cur.hit += r.hit; cur.output += r.output; cur.accepted += r.accepted;
      dayMap.set(r.day, cur);
    }
    const days = daysInRange(fromMs, toMs);
    for (const day of days) {
      const v = dayMap.get(day) || { input: 0, hit: 0, output: 0, accepted: 0 };
      points.push({
        label: day.slice(5), input: v.input, hit: v.hit, output: v.output, total: v.input + v.output, accepted: v.accepted,
      });
      notes.push(day === today
        ? '今日实时请求样本'
        : day === yday
          ? '昨日汇总底稿样本（历史）'
          : '历史模拟数据（确定性生成）');
    }
    return { points, notes, granularityLabel: '按天' };
  }, [state, period, fromMs, toMs, granularity, usageFilter, scopedRows]);

  const chartEmpty = !chartData.points.some((p) => p.input + p.output > 0 || p.accepted > 0);
  const chartSeries: ChartSeries[] = [
    { key: 'input', label: '输入（含命中）', color: C.input, values: chartData.points.map((p) => p.input) },
    { key: 'hit', label: '命中', color: C.hit, values: chartData.points.map((p) => p.hit) },
    { key: 'output', label: '输出', color: C.output, values: chartData.points.map((p) => p.output) },
  ];

  /* ---------- 服务排行 ---------- */
  const serviceRanking = useMemo<ServiceAgg[]>(() => {
    const map = new Map<string, ServiceAgg>();
    for (const row of scopedRows) {
      const rowDept = row.dept || '未分配部门';
      const cur = map.get(row.serviceId) || {
        serviceId: row.serviceId,
        name: serviceLabel(state.services, row.serviceId),
        depts: [],
        input: 0, hit: 0, output: 0, total: 0, accepted: 0, success: 0,
        hitRate: null, successRate: null,
      };
      cur.input += row.input; cur.hit += row.hit; cur.output += row.output; cur.total += row.input + row.output;
      cur.accepted += row.accepted; cur.success += row.success;
      if (!cur.depts.includes(rowDept)) cur.depts.push(rowDept);
      map.set(row.serviceId, cur);
    }
    const list = [...map.values()].map((s) => ({
      ...s,
      hitRate: s.input > 0 ? s.hit / s.input : null,
      successRate: s.accepted > 0 ? s.success / s.accepted : null,
      depts: s.depts.sort(),
    }));
    list.sort((a, b) => b.total - a.total || b.input - a.input || a.serviceId.localeCompare(b.serviceId));
    return list;
  }, [scopedRows, state.services]);

  /* ---------- 部门排行 ---------- */
  const deptRanking = useMemo<DeptAgg[]>(() => {
    const map = new Map<string, DeptAgg>();
    for (const row of scopedRows) {
      const rowDept = row.dept || '未分配部门';
      const cur = map.get(rowDept) || {
        dept: rowDept, services: [],
        input: 0, hit: 0, output: 0, total: 0, accepted: 0, success: 0,
        hitRate: null, successRate: null,
      };
      cur.input += row.input; cur.hit += row.hit; cur.output += row.output; cur.total += row.input + row.output;
      cur.accepted += row.accepted; cur.success += row.success;
      if (!cur.services.includes(row.serviceId)) cur.services.push(row.serviceId);
      map.set(rowDept, cur);
    }
    const list = [...map.values()].map((d) => ({
      ...d,
      hitRate: d.input > 0 ? d.hit / d.input : null,
      successRate: d.accepted > 0 ? d.success / d.accepted : null,
      services: d.services.sort(),
    }));
    list.sort((a, b) => b.total - a.total || b.accepted - a.accepted || a.dept.localeCompare(b.dept));
    return list;
  }, [scopedRows]);

  /* ---------- 服务 / 部门明细 ---------- */
  const activeDetailService = useMemo(() => {
    if (selectedService && serviceOptions.some((s) => s.id === selectedService)) return selectedService;
    if (serviceRanking.length > 0) return serviceRanking[0].serviceId;
    if (activeService !== 'all') return activeService;
    return '';
  }, [selectedService, serviceOptions, serviceRanking, activeService]);

  const detailRows = useMemo<DetailRow[]>(() => {
    if (!activeDetailService) return [];
    return scopedRows
      .filter((r) => r.serviceId === activeDetailService)
      .map((r) => ({
        dept: r.dept || '未分配部门',
        serviceId: r.serviceId,
        name: serviceLabel(state.services, r.serviceId),
        input: r.input, hit: r.hit, output: r.output, total: r.input + r.output,
        accepted: r.accepted, success: r.success,
        hitRate: r.input > 0 ? r.hit / r.input : null,
        successRate: r.accepted > 0 ? r.success / r.accepted : null,
      }))
      .sort((a, b) => b.total - a.total || a.dept.localeCompare(b.dept));
  }, [scopedRows, activeDetailService, state.services]);

  const activeDetailDept = selectedDept && detailRows.some((r) => r.dept === selectedDept) ? selectedDept : '';
  const detailTotals = useMemo(() => {
    const rows = activeDetailDept ? detailRows.filter((r) => r.dept === activeDetailDept) : detailRows;
    const input = rows.reduce((a, r) => a + r.input, 0);
    const hit = rows.reduce((a, r) => a + r.hit, 0);
    const output = rows.reduce((a, r) => a + r.output, 0);
    const accepted = rows.reduce((a, r) => a + r.accepted, 0);
    const success = rows.reduce((a, r) => a + r.success, 0);
    return {
      input, hit, output, total: input + output, accepted, success,
      hitRate: input > 0 ? hit / input : null,
      successRate: accepted > 0 ? success / accepted : null,
    };
  }, [detailRows, activeDetailDept]);

  const drillService = activeDetailService || (activeService !== 'all' ? activeService : (serviceOptions.length === 1 ? serviceOptions[0].id : ''));
  const drillDept = activeDetailDept
    || (activeDept !== 'all' ? activeDept : (effectiveDepts && effectiveDepts.length === 1 ? effectiveDepts[0] : ''));
  const requestsParams = new URLSearchParams();
  if (drillService) requestsParams.set('service', drillService);
  if (drillDept) requestsParams.set('dept', drillDept);
  requestsParams.set('from', toShIso(fromMs));
  requestsParams.set('to', toShIso(toMs));
  requestsParams.set('period', period);
  const requestsHref = `/services/requests?${requestsParams.toString()}`;

  const successRate = summary.successRate ?? stats.successRate;
  const peakText = stats.accepted > 0 ? fmtInt(stats.peakConcurrency) : '—';
  const firstTokenText = stats.firstTokenSamples > 0 ? fmtMs(stats.avgFirstTokenLatencyMs) : '—';

  const hasFilter = activeDept !== 'all' || activeService !== 'all';
  const clearFilters = () => {
    setDept('all'); setServiceId('all'); setSelectedService(null); setSelectedDept(null);
  };
  const isDeptOwner = identity !== 'operator';
  const scopeText = isDeptOwner
    ? `仅显示本部门（${(scopeDepts || []).join('、') || '—'}）数据${serviceOptions.length > 0 ? ` · 已授权服务 ${serviceOptions.map((s) => s.id).join('、')}` : ' · 当前无有效服务授权'}`
    : '综合操作员：全部部门与模型服务';

  return (
    <div className="v3-page" data-testid="page-P16">
      <PageHeader
        title="用量分析"
        subtitle={(
          <span>
            {periodRangeText(state, period)} · 数据截至 {periodCutoffText(state, period)} · 产量合计 <strong data-testid="usage-total-production">{fmtTokens(summary.total)}</strong> Token · 按部门与模型服务追踪 · 仅统计用量与质量，不含任何计费字段
            <span className="v3x-scope-tag" data-testid="usage-scope-note"> · {scopeText}</span>
          </span>
        )}
        actions={<PeriodTabs value={period} onChange={setPeriod} prefix="period" />}
      />

      <div className="v3-card">
        <div className="v3-card-b">
          <div className="v3x-filter-grid">
            <div className="v3x-filter-field">
              <label htmlFor="p16-dept">部门</label>
              <select id="p16-dept" className="v3-select" value={activeDept} onChange={(e) => { setDept(e.target.value); setSelectedDept(null); }} data-testid="usage-dept-filter">
                <option value="all">{scopeDepts ? '本部门（全部可见）' : '全部部门'}</option>
                {deptOptions.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </div>
            <div className="v3x-filter-field">
              <label htmlFor="p16-service">模型服务</label>
              <select
                id="p16-service"
                className="v3-select"
                value={activeService}
                onChange={(e) => { setServiceId(e.target.value); setSelectedService(e.target.value === 'all' ? null : e.target.value); setSelectedDept(null); }}
                data-testid="usage-filter-service"
                disabled={serviceOptions.length === 0}
                title={serviceOptions.length === 0 ? '当前身份没有有效服务授权' : undefined}
              >
                <option value="all">{serviceOptions.length === 0 ? '无有效服务授权' : '全部可见服务'}</option>
                {serviceOptions.map((s) => <option key={s.id} value={s.id}>{s.id} {s.displayName || s.name}</option>)}
              </select>
            </div>
            <div className="v3x-filter-field">
              <label>图表粒度</label>
              <SegToggle
                options={[
                  { key: 'hour', label: '小时' },
                  { key: 'day', label: '日' },
                ]}
                value={granularity}
                onChange={(k) => setGranularity(k as 'hour' | 'day')}
                testIdPrefix="usage-gran"
              />
            </div>
            <div className="v3x-filter-field" style={{ justifyContent: 'flex-end' }}>
              <label>&nbsp;</label>
              <button className="v3-btn sm ghost" onClick={clearFilters} disabled={!hasFilter} data-testid="usage-filter-clear">
                清除筛选
              </button>
            </div>
          </div>
          {isDeptOwner && allowedSvcs !== null && allowedSvcs.length === 0 && (
            <div className="v3-alert warn" style={{ marginBottom: 0 }}>
              <Icon name="lock" size={16} />
              <div>当前部门没有有效的模型服务授权：服务筛选受限，仅可查看本部门历史用量与请求记录，不会展示其他部门或服务的数据。</div>
            </div>
          )}
        </div>
      </div>

      {/* KPI：仅用量与质量 */}
      <div className="v3x-kpi7" data-testid="usage-kpis">
        <div className="v3-metric" data-testid="usage-kpi-input">
          <div className="v3-metric-label">输入 Token</div>
          <div className="v3-metric-value">{fmtTokens(summary.input)}</div>
          <div className="v3-metric-sub">{fmtInt(summary.input)} Token · 含命中</div>
        </div>
        <div className="v3-metric" data-testid="usage-kpi-hit">
          <div className="v3-metric-label">命中 Token</div>
          <div className="v3-metric-value">{fmtTokens(summary.hit)}</div>
          <div className="v3-metric-sub">命中率 {fmtPercent(summary.hitRate, 2)}</div>
        </div>
        <div className="v3-metric" data-testid="usage-kpi-output">
          <div className="v3-metric-label">输出 Token</div>
          <div className="v3-metric-value">{fmtTokens(summary.output)}</div>
          <div className="v3-metric-sub">{fmtInt(summary.output)} Token</div>
        </div>
        <div className="v3-metric" data-testid="usage-kpi-requests">
          <div className="v3-metric-label">请求量（受理结束）</div>
          <div className="v3-metric-value">{fmtInt(summary.accepted)}</div>
          <div className="v3-metric-sub">成功 {fmtInt(summary.success)} · 拒绝 {fmtInt(summary.rejected)} · 执行中 {fmtInt(summary.running)}</div>
        </div>
        <div className="v3-metric" data-testid="usage-kpi-concurrency">
          <div className="v3-metric-label">峰值并发</div>
          <div className="v3-metric-value">{peakText}</div>
          <div className="v3-metric-sub">首 Token 均值 {firstTokenText}</div>
        </div>
        <div className="v3-metric" data-testid="usage-kpi-success">
          <div className="v3-metric-label">请求成功率</div>
          <div className="v3-metric-value">{fmtPercent(successRate, 2)}</div>
          <div className="v3-metric-sub">成功 {fmtInt(summary.success)} / 受理 {fmtInt(summary.accepted)}</div>
        </div>
        <div className="v3-metric" data-testid="usage-kpi-hitrate">
          <div className="v3-metric-label">命中率</div>
          <div className="v3-metric-value">{fmtPercent(summary.hitRate, 2)}</div>
          <div className="v3-metric-sub">总命中 ÷ 总输入{summary.input === 0 ? '（零输入无样本）' : ''}</div>
        </div>
      </div>

      {/* 趋势图 */}
      <div className="v3-card" data-testid="usage-chart-card">
        <div className="v3-card-h">
          <div>
            <div className="v3-card-title">用量趋势（{chartData.granularityLabel}）</div>
            <div className="v3-card-desc">
              {period === 'yesterday' ? '昨日为汇总底稿（00–08 20% / 08–16 50% / 16–24 30%，段内均分）' : period === 'today' ? '今日按真实请求小时聚合' : '早于昨日为确定性模拟历史数据'}
              {' · '}悬停查看输入 / 命中 / 输出与请求量
            </div>
          </div>
          <div className="v3-card-actions">
            <Legend items={[
              { label: '输入（含命中）', color: C.input },
              { label: '命中', color: C.hit },
              { label: '输出', color: C.output },
            ]} />
          </div>
        </div>
        <div className="v3-card-b">
          <TrendChart
            testId="usage-chart"
            ariaLabel="用量趋势"
            labels={chartData.points.map((p) => p.label)}
            series={chartSeries}
            step={granularity === 'hour'}
            height={220}
            formatValue={(n) => fmtTokens(n)}
            formatAxis={(n) => fmtTokens(n)}
            pointNotes={chartData.notes}
            extraRows={(i) => {
              const p = chartData.points[i];
              if (!p) return [];
              return [
                { label: '请求量（受理结束）', value: fmtInt(p.accepted) },
                { label: '命中率', value: p.input > 0 ? fmtPercent(p.hit / p.input, 2) : '—' },
                { label: '产量（输入+输出）', value: fmtTokens(p.total) },
              ];
            }}
            empty={chartEmpty}
            emptyText="所选范围暂无用量样本"
          />
        </div>
      </div>

      {/* 服务排行 + 明细 */}
      <div className="v3x-usage-grid">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="v3-card" data-testid="usage-ranking-card">
            <div className="v3-card-h">
              <div className="v3-card-title">服务排行</div>
              <div className="v3-card-desc">{scopeDepts ? `本部门（${scopeDepts.join('、')}）数据（受权限过滤）` : '全部部门与模型服务'} · 按产量（输入+输出）排序</div>
            </div>
            <div className="v3-card-b np" style={{ paddingTop: 10 }}>
              <div className="v3-table-wrap" style={{ borderLeft: 0, borderRight: 0, borderRadius: 0 }} data-testid="usage-ranking-table">
                <table className="v3-table v3x-wide-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>服务</th>
                      <th>部门</th>
                      <th className="num">输入（Token）</th>
                      <th className="num">命中（Token）</th>
                      <th className="num">输出（Token）</th>
                      <th className="num">产量（Token）</th>
                      <th className="num">请求量</th>
                      <th className="num">命中率</th>
                      <th className="num">成功率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {serviceRanking.length === 0 ? (
                      <tr>
                        <td colSpan={10}>
                          <div className="v3x-empty-line">所选范围暂无服务用量数据</div>
                        </td>
                      </tr>
                    ) : serviceRanking.map((r, i) => (
                      <tr
                        key={r.serviceId}
                        className={`v3x-table-link-row ${activeDetailService === r.serviceId ? 'v3x-row-selected' : ''}`}
                        data-testid={`usage-service-row-${r.serviceId}`}
                        onClick={() => { setSelectedService(r.serviceId); setSelectedDept(null); }}
                        aria-selected={activeDetailService === r.serviceId}
                      >
                        <td>{i + 1}</td>
                        <td><strong>{r.name}</strong></td>
                        <td>{r.depts.join('、')}</td>
                        <td className="num">{fmtTokens(r.input)}</td>
                        <td className="num">{fmtTokens(r.hit)}</td>
                        <td className="num">{fmtTokens(r.output)}</td>
                        <td className="num"><strong>{fmtTokens(r.total)}</strong></td>
                        <td className="num">{fmtInt(r.accepted)}</td>
                        <td className="num">{fmtPercent(r.hitRate, 2)}</td>
                        <td className="num">{fmtPercent(r.successRate, 2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            {serviceRanking.length > 0 && (
              <div className="v3x-ov-table-note" style={{ paddingTop: 10 }}>
                命中包含在输入内；产量 = 输入 + 输出；命中率 = 同期命中 ÷ 输入（零输入无样本显示「—」）。
              </div>
            )}
          </div>

          <div className="v3-card" data-testid="usage-dept-ranking-card">
            <div className="v3-card-h">
              <div className="v3-card-title">部门排行</div>
              <div className="v3-card-desc">按部门聚合产量与质量，点击可筛选该部门</div>
            </div>
            <div className="v3-card-b np" style={{ paddingTop: 10 }}>
              <div className="v3-table-wrap" style={{ borderLeft: 0, borderRight: 0, borderRadius: 0 }} data-testid="usage-dept-ranking-table">
                <table className="v3-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>部门</th>
                      <th>服务</th>
                      <th className="num">输入（Token）</th>
                      <th className="num">命中（Token）</th>
                      <th className="num">输出（Token）</th>
                      <th className="num">产量（Token）</th>
                      <th className="num">请求量</th>
                      <th className="num">命中率</th>
                      <th className="num">成功率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {deptRanking.length === 0 ? (
                      <tr>
                        <td colSpan={10}>
                          <div className="v3x-empty-line">所选范围暂无部门用量数据</div>
                        </td>
                      </tr>
                    ) : deptRanking.map((r, i) => (
                      <tr
                        key={r.dept}
                        className={`v3x-table-link-row ${activeDept === r.dept ? 'v3x-row-selected' : ''}`}
                        data-testid={`usage-dept-row-${r.dept}`}
                        onClick={() => { setDept(r.dept); setSelectedDept(null); }}
                        aria-selected={activeDept === r.dept}
                      >
                        <td>{i + 1}</td>
                        <td><strong>{r.dept}</strong></td>
                        <td>{r.services.join('、')}</td>
                        <td className="num">{fmtTokens(r.input)}</td>
                        <td className="num">{fmtTokens(r.hit)}</td>
                        <td className="num">{fmtTokens(r.output)}</td>
                        <td className="num"><strong>{fmtTokens(r.total)}</strong></td>
                        <td className="num">{fmtInt(r.accepted)}</td>
                        <td className="num">{fmtPercent(r.hitRate, 2)}</td>
                        <td className="num">{fmtPercent(r.successRate, 2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>

        <div className="v3-card" data-testid="usage-service-detail" style={{ marginBottom: 0 }}>
          <div className="v3-card-h">
            <div>
              <div className="v3-card-title">服务与部门明细</div>
              <div className="v3-card-desc">
                {activeDetailService
                  ? `${serviceLabel(state.services, activeDetailService)}${activeDetailDept ? ` · 部门 ${activeDetailDept}` : ''} · ${periodRangeText(state, period)}`
                  : '点击左侧服务查看同范围明细与请求记录'}
              </div>
            </div>
          </div>
          <div className="v3-card-b">
            {!activeDetailService ? (
              <div className="v3x-empty-line">当前没有可查看的模型服务</div>
            ) : (
              <>
                <div className="v3x-detail-metrics">
                  <div><span>输入 Token</span><b>{fmtTokens(detailTotals.input)}</b></div>
                  <div><span>命中 Token</span><b>{fmtTokens(detailTotals.hit)}</b></div>
                  <div><span>输出 Token</span><b>{fmtTokens(detailTotals.output)}</b></div>
                  <div><span>产量 Token</span><b>{fmtTokens(detailTotals.total)}</b></div>
                  <div><span>请求量</span><b>{fmtInt(detailTotals.accepted)}</b></div>
                  <div><span>命中率</span><b>{fmtPercent(detailTotals.hitRate, 2)}</b></div>
                  <div><span>成功率</span><b>{fmtPercent(detailTotals.successRate, 2)}</b></div>
                </div>
                {detailRows.length === 0 ? (
                  <div className="v3x-empty-line">所选期间该服务暂无用量样本（零输入无样本，命中率显示「—」）</div>
                ) : (
                  <>
                    <div className="v3-table-wrap" data-testid="usage-detail-table">
                      <table className="v3-table">
                        <thead>
                          <tr>
                            <th>部门</th>
                            <th>服务</th>
                            <th className="num">输入（Token）</th>
                            <th className="num">命中（Token）</th>
                            <th className="num">输出（Token）</th>
                            <th className="num">产量（Token）</th>
                            <th className="num">请求量</th>
                            <th className="num">命中率</th>
                            <th className="num">成功率</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detailRows.map((s) => (
                            <tr
                              key={`${s.dept}-${s.serviceId}`}
                              className={`v3x-table-link-row ${activeDetailDept === s.dept ? 'v3x-row-selected' : ''}`}
                              data-testid={`usage-detail-row-${s.dept}-${s.serviceId}`}
                              onClick={() => setSelectedDept(activeDetailDept === s.dept ? '' : s.dept)}
                              aria-selected={activeDetailDept === s.dept}
                            >
                              <td><strong>{s.dept}</strong></td>
                              <td>{s.name}</td>
                              <td className="num">{fmtTokens(s.input)}</td>
                              <td className="num">{fmtTokens(s.hit)}</td>
                              <td className="num">{fmtTokens(s.output)}</td>
                              <td className="num"><strong>{fmtTokens(s.total)}</strong></td>
                              <td className="num">{fmtInt(s.accepted)}</td>
                              <td className="num">{fmtPercent(s.hitRate, 2)}</td>
                              <td className="num">{fmtPercent(s.successRate, 2)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="v3x-note v3-mt-8">
                      当前查看服务：{serviceLabel(state.services, activeDetailService)} · 部门 {activeDetailDept || '全部'} · 输入 {fmtTokens(detailTotals.input)} · 命中 {fmtTokens(detailTotals.hit)} · 输出 {fmtTokens(detailTotals.output)} · 产量 {fmtTokens(detailTotals.total)} · 命中率 {fmtPercent(detailTotals.hitRate, 2)}
                    </div>
                  </>
                )}
                <div className="v3x-app-detail-foot">
                  <div className="v3x-note">
                    相同范围请求记录：服务 {drillService || '—'} · 部门 {drillDept || '全部'} · 同范围真实请求 {fmtInt(scopedRequests.length)} 条 · {periodRangeText(state, period)}
                  </div>
                  <button
                    className="v3-btn primary sm"
                    onClick={() => navigate(requestsHref)}
                    data-testid="usage-detail-requests"
                  >
                    查看请求记录 P14 <Icon name="arrow-right" size={14} />
                  </button>
                </div>
                <div className="v3x-note v3-mt-8">下钻请求记录带 service / dept / from / to 查询参数，与当前筛选范围一致；用量分析仅展示用量与质量，不展示计费信息。</div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}