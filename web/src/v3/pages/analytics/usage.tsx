import React, { useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../../contract';
import { PageHeader } from '../../shell/ui';
import { Icon } from '../../components/Icon';
import {
  useV3Store, computeUsageForRange, computeRequestStats, computeHourlyUsage,
} from '../../mock';
import { appScopeIds as permAppScopeIds, allowedServiceIds as permAllowedServiceIds, filterAppsForIdentity as permFilterApps } from '../../permissions';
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

interface AppAgg {
  appId: string;
  name: string;
  dept: string;
  owner: string;
  input: number;
  hit: number;
  output: number;
  total: number;
  accepted: number;
  success: number;
  hitRate: number | null;
  successRate: number | null;
  services: string[];
}

interface ChartPoint {
  label: string;
  input: number;
  hit: number;
  output: number;
  total: number;
  accepted: number;
}

export default function UsagePage({ query, navigate }: PageProps) {
  const { state, identity, identityInfo } = useV3Store();
  const qPeriod = parsePeriod(query, 'yesterday');
  const [period, setPeriod] = useState<Period>(qPeriod);
  const [dept, setDept] = useState(query.get('dept') || 'all');
  const [appId, setAppId] = useState(query.get('app') || 'all');
  const [serviceId, setServiceId] = useState(query.get('service') || 'all');
  const [granularity, setGranularity] = useState<'hour' | 'day'>(qPeriod === '7d' || qPeriod === '30d' ? 'day' : 'hour');
  const [selectedApp, setSelectedApp] = useState<string | null>(null);
  const [detailService, setDetailService] = useState<string>('');

  useEffect(() => { setPeriod(qPeriod); }, [qPeriod]);

  /* ---------- 权限范围（所有行、汇总、图表、下钻均经同一套 helper 过滤） ---------- */
  const scopeIds = permAppScopeIds(state, identity); // operator: null; appowner: ['A01'] 等
  const visibleApps = permFilterApps(state, identity, state.apps); // filterAppsForIdentity
  const allowedSvcs = permAllowedServiceIds(state, identity); // operator: null; appowner: 动态授权服务
  const serviceOptions = allowedSvcs === null
    ? state.services
    : state.services.filter((s) => allowedSvcs.includes(s.id));

  const deptOptions = useMemo(() => [...new Set(visibleApps.map((a) => a.dept))], [visibleApps]);
  const activeDept = dept !== 'all' && deptOptions.includes(dept) ? dept : 'all';
  const activeApp = appId !== 'all' && visibleApps.some((a) => a.id === appId) ? appId : 'all';
  const activeService = serviceId !== 'all' && serviceOptions.some((s) => s.id === serviceId) ? serviceId : 'all';

  const { fromMs, toMs } = useMemo(() => rangeOf(state, period), [state, period]);

  const usageFilter: UsageFilter = useMemo(() => {
    const matched = visibleApps.filter(
      (a) => (activeDept === 'all' || a.dept === activeDept) && (activeApp === 'all' || a.id === activeApp),
    );
    let appIds: string[] | undefined;
    if (identity === 'operator' && activeDept === 'all' && activeApp === 'all') {
      appIds = undefined;
    } else {
      appIds = matched.map((a) => a.id);
    }
    // 应用负责人：即使列表为空（无可见应用）也必须以空集合过滤，不能退化为“全部”
    if (scopeIds && (appIds === undefined || appIds.length === visibleApps.length)) {
      // 保持可见应用集合；若 activeDept/activeApp 无进一步收窄则等价于 scopeIds
      appIds = visibleApps.map((a) => a.id);
    }
    const serviceIds = activeService !== 'all' ? [activeService] : undefined;
    return { appIds, serviceIds };
  }, [visibleApps, activeDept, activeApp, activeService, identity, scopeIds]);

  const summary = useMemo(
    () => computeUsageForRange(state, fromMs, toMs, usageFilter),
    [state, fromMs, toMs, usageFilter],
  );
  const stats = useMemo(
    () => computeRequestStats(state, fromMs, toMs, usageFilter),
    [state, fromMs, toMs, usageFilter],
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
    const dayMap = new Map<string, { input: number; hit: number; output: number; accepted: number; simulated: boolean }>();
    for (const r of summary.rows) {
      const cur = dayMap.get(r.day) || { input: 0, hit: 0, output: 0, accepted: 0, simulated: false };
      cur.input += r.input; cur.hit += r.hit; cur.output += r.output; cur.accepted += r.accepted;
      cur.simulated = cur.simulated || r.simulated;
      dayMap.set(r.day, cur);
    }
    const days = daysInRange(fromMs, toMs);
    for (const day of days) {
      const v = dayMap.get(day) || { input: 0, hit: 0, output: 0, accepted: 0, simulated: false };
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
  }, [state, period, fromMs, toMs, granularity, usageFilter]);

  const chartEmpty = !chartData.points.some((p) => p.input + p.output > 0 || p.accepted > 0);
  const chartSeries: ChartSeries[] = [
    { key: 'input', label: '输入（含命中）', color: C.input, values: chartData.points.map((p) => p.input) },
    { key: 'hit', label: '命中', color: C.hit, values: chartData.points.map((p) => p.hit) },
    { key: 'output', label: '输出', color: C.output, values: chartData.points.map((p) => p.output) },
  ];

  /* ---------- 应用排行 ---------- */
  const ranking: AppAgg[] = useMemo(() => {
    const map = new Map<string, AppAgg>();
    for (const row of summary.rows) {
      // 防御性再次校验范围：应用负责人绝不泄露其他应用
      if (scopeIds && !scopeIds.includes(row.appId)) continue;
      const app = visibleApps.find((a) => a.id === row.appId);
      if (scopeIds && !app) continue;
      const cur = map.get(row.appId) || {
        appId: row.appId,
        name: app?.name || row.appId,
        dept: app?.dept || '—',
        owner: app?.owner || '—',
        input: 0, hit: 0, output: 0, total: 0, accepted: 0, success: 0,
        hitRate: null, successRate: null, services: [],
      };
      cur.input += row.input; cur.hit += row.hit; cur.output += row.output; cur.total += row.input + row.output;
      cur.accepted += row.accepted; cur.success += row.success;
      if (!cur.services.includes(row.serviceId)) cur.services.push(row.serviceId);
      map.set(row.appId, cur);
    }
    const list = [...map.values()].map((a) => ({
      ...a,
      hitRate: a.input > 0 ? a.hit / a.input : null,
      successRate: a.accepted > 0 ? a.success / a.accepted : null,
      services: a.services.sort(),
    }));
    list.sort((a, b) => b.total - a.total || b.input - a.input || a.appId.localeCompare(b.appId));
    return list;
  }, [summary.rows, visibleApps, scopeIds]);

  const activeDetailAppId = useMemo(() => {
    if (selectedApp && ranking.some((r) => r.appId === selectedApp)) return selectedApp;
    if (ranking.length > 0) return ranking[0].appId;
    if (visibleApps.length === 1) return visibleApps[0].id;
    return null;
  }, [selectedApp, ranking, visibleApps]);

  const detailApp = activeDetailAppId ? state.apps.find((a) => a.id === activeDetailAppId) || null : null;
  const detailRows = useMemo(() => {
    if (!activeDetailAppId) return [];
    return summary.rows.filter((r) => r.appId === activeDetailAppId);
  }, [summary.rows, activeDetailAppId]);
  const detailServices = useMemo(() => {
    const map = new Map<string, { serviceId: string; name: string; input: number; hit: number; output: number; total: number; accepted: number; success: number; hitRate: number | null; successRate: number | null }>();
    for (const r of detailRows) {
      const svc = state.services.find((s) => s.id === r.serviceId);
      const cur = map.get(r.serviceId) || {
        serviceId: r.serviceId,
        name: svc ? `${svc.id} ${svc.displayName || svc.name}` : r.serviceId,
        input: 0, hit: 0, output: 0, total: 0, accepted: 0, success: 0, hitRate: null, successRate: null,
      };
      cur.input += r.input; cur.hit += r.hit; cur.output += r.output; cur.total += r.input + r.output;
      cur.accepted += r.accepted; cur.success += r.success;
      map.set(r.serviceId, cur);
    }
    return [...map.values()].map((s) => ({
      ...s,
      hitRate: s.input > 0 ? s.hit / s.input : null,
      successRate: s.accepted > 0 ? s.success / s.accepted : null,
    })).sort((a, b) => b.total - a.total || a.serviceId.localeCompare(b.serviceId));
  }, [detailRows, state.services]);

  const activeDetailService = detailServices.some((s) => s.serviceId === detailService)
    ? detailService
    : (detailServices[0]?.serviceId || '');
  const detailAgg = detailServices.find((s) => s.serviceId === activeDetailService);
  const appTotals = useMemo(() => {
    const input = detailRows.reduce((a, r) => a + r.input, 0);
    const hit = detailRows.reduce((a, r) => a + r.hit, 0);
    const output = detailRows.reduce((a, r) => a + r.output, 0);
    const accepted = detailRows.reduce((a, r) => a + r.accepted, 0);
    const success = detailRows.reduce((a, r) => a + r.success, 0);
    return {
      input, hit, output, total: input + output, accepted, success,
      hitRate: input > 0 ? hit / input : null,
      successRate: accepted > 0 ? success / accepted : null,
    };
  }, [detailRows]);

  const detailLinkService = activeDetailService
    || (activeService !== 'all' ? activeService : (serviceOptions[0]?.id || ''));
  const requestsParams = new URLSearchParams();
  if (activeDetailAppId) requestsParams.set('app', activeDetailAppId);
  if (detailLinkService) requestsParams.set('service', detailLinkService);
  requestsParams.set('from', toShIso(fromMs));
  requestsParams.set('to', toShIso(toMs));
  requestsParams.set('period', period);
  const requestsHref = `/services/requests?${requestsParams.toString()}`;

  const successRate = summary.successRate ?? stats.successRate;
  const peakText = stats.accepted > 0 ? fmtInt(stats.peakConcurrency) : '—';
  const firstTokenText = stats.firstTokenSamples > 0 ? fmtMs(stats.avgFirstTokenLatencyMs) : '—';

  const hasFilter = activeDept !== 'all' || activeApp !== 'all' || activeService !== 'all';
  const clearFilters = () => {
    setDept('all'); setAppId('all'); setServiceId('all');
  };
  const appOwner = identity !== 'operator';
  const scopeText = appOwner
    ? `仅显示授权应用：${visibleApps.length > 0 ? visibleApps.map((a) => `${a.id} ${a.name}`).join('、') : '无'}${allowedSvcs !== null && allowedSvcs.length === 0 ? ' · 当前无有效服务授权（服务筛选受限）' : ''}`
    : '综合操作员：全部应用与模型服务';

  return (
    <div className="v3-page" data-testid="page-P16">
      <PageHeader
        title="用量分析"
        subtitle={(
          <span>
            {periodRangeText(state, period)} · 数据截至 {periodCutoffText(state, period)} · 仅展示用量与质量，应用仅统计用量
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
              <select id="p16-dept" className="v3-select" value={activeDept} onChange={(e) => setDept(e.target.value)} data-testid="usage-filter-dept">
                <option value="all">全部部门</option>
                {deptOptions.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            </div>
            <div className="v3x-filter-field">
              <label htmlFor="p16-app">应用</label>
              <select id="p16-app" className="v3-select" value={activeApp} onChange={(e) => setAppId(e.target.value)} data-testid="usage-filter-app">
                <option value="all">全部可见应用</option>
                {visibleApps.filter((a) => activeDept === 'all' || a.dept === activeDept).map((a) => (
                  <option key={a.id} value={a.id}>{a.id} {a.name}</option>
                ))}
              </select>
            </div>
            <div className="v3x-filter-field">
              <label htmlFor="p16-service">模型服务</label>
              <select
                id="p16-service"
                className="v3-select"
                value={activeService}
                onChange={(e) => setServiceId(e.target.value)}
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
          {appOwner && allowedSvcs !== null && allowedSvcs.length === 0 && (
            <div className="v3-alert warn" style={{ marginBottom: 0 }}>
              <Icon name="lock" size={16} />
              <div>当前应用没有有效的模型服务授权：服务筛选受限，仅可查看授权应用自身的历史用量与请求记录，不会展示其他应用或服务的数据。</div>
            </div>
          )}
        </div>
      </div>

      {/* KPI */}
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

      {/* 应用排行 + 应用明细 */}
      <div className="v3x-usage-grid">
        <div className="v3-card" data-testid="usage-ranking-card">
          <div className="v3-card-h">
            <div className="v3-card-title">应用排行</div>
            <div className="v3-card-desc">{scopeIds ? '仅授权应用（受权限过滤）' : '全部应用'} · 按产量（输入+输出）排序</div>
          </div>
          <div className="v3-card-b np" style={{ paddingTop: 10 }}>
            <div className="v3-table-wrap" style={{ borderLeft: 0, borderRight: 0, borderRadius: 0 }} data-testid="usage-ranking-table">
              <table className="v3-table v3x-wide-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>应用</th>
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
                  {ranking.length === 0 ? (
                    <tr>
                      <td colSpan={11}>
                        <div className="v3x-empty-line">所选范围暂无应用用量数据</div>
                      </td>
                    </tr>
                  ) : ranking.map((r, i) => (
                    <tr
                      key={r.appId}
                      className={`v3x-table-link-row ${activeDetailAppId === r.appId ? 'v3x-row-selected' : ''}`}
                      data-testid={`usage-app-row-${r.appId}`}
                      onClick={() => { setSelectedApp(r.appId); setDetailService(''); }}
                      aria-selected={activeDetailAppId === r.appId}
                    >
                      <td>{i + 1}</td>
                      <td><strong>{r.appId} {r.name}</strong></td>
                      <td>{r.dept}</td>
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
          {ranking.length > 0 && (
            <div className="v3x-ov-table-note" style={{ paddingTop: 10 }}>
              命中包含在输入内；产量 = 输入 + 输出；命中率 = 同期命中 ÷ 输入（零输入无样本显示「—」）。
            </div>
          )}
        </div>

        <div className="v3-card" data-testid="usage-app-detail">
          <div className="v3-card-h">
            <div>
              <div className="v3-card-title">应用明细</div>
              <div className="v3-card-desc">
                {detailApp
                  ? `${detailApp.id} ${detailApp.name} · ${detailApp.dept} · 负责人 ${detailApp.owner} · ${periodRangeText(state, period)}`
                  : '点击左侧应用查看同范围明细与请求记录'}
              </div>
            </div>
          </div>
          <div className="v3-card-b">
            {!detailApp ? (
              <div className="v3x-empty-line">当前没有可查看的应用</div>
            ) : (
              <>
                <div className="v3x-detail-metrics">
                  <div><span>输入 Token</span><b>{fmtTokens(appTotals.input)}</b></div>
                  <div><span>命中 Token</span><b>{fmtTokens(appTotals.hit)}</b></div>
                  <div><span>输出 Token</span><b>{fmtTokens(appTotals.output)}</b></div>
                  <div><span>产量 Token</span><b>{fmtTokens(appTotals.total)}</b></div>
                  <div><span>请求量</span><b>{fmtInt(appTotals.accepted)}</b></div>
                  <div><span>命中率</span><b>{fmtPercent(appTotals.hitRate, 2)}</b></div>
                  <div><span>成功率</span><b>{fmtPercent(appTotals.successRate, 2)}</b></div>
                </div>
                {detailServices.length === 0 ? (
                  <div className="v3x-empty-line">所选期间该应用暂无用量样本（零输入无样本，命中率显示「—」）</div>
                ) : (
                  <>
                    <div className="v3-table-wrap" data-testid="usage-detail-services">
                      <table className="v3-table">
                        <thead>
                          <tr>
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
                          {detailServices.map((s) => (
                            <tr
                              key={s.serviceId}
                              className={`v3x-table-link-row ${activeDetailService === s.serviceId ? 'v3x-row-selected' : ''}`}
                              data-testid={`usage-detail-service-${s.serviceId}`}
                              onClick={() => setDetailService(s.serviceId)}
                              aria-selected={activeDetailService === s.serviceId}
                            >
                              <td><strong>{s.name}</strong></td>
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
                    {detailAgg && (
                      <div className="v3x-note v3-mt-8">
                        当前查看服务：{detailAgg.name} · 输入 {fmtTokens(detailAgg.input)} · 命中 {fmtTokens(detailAgg.hit)} · 输出 {fmtTokens(detailAgg.output)} · 产量 {fmtTokens(detailAgg.total)} · 命中率 {fmtPercent(detailAgg.hitRate, 2)}
                      </div>
                    )}
                  </>
                )}
                <div className="v3x-app-detail-foot">
                  <div className="v3x-note">
                    相同范围请求记录：应用 {activeDetailAppId} · 服务 {detailLinkService || '—'} · {periodRangeText(state, period)}
                  </div>
                  <button
                    className="v3-btn primary sm"
                    onClick={() => navigate(requestsHref)}
                    data-testid="usage-app-detail-requests"
                  >
                    查看请求记录 P14 <Icon name="arrow-right" size={14} />
                  </button>
                </div>
                <div className="v3x-note v3-mt-8">下钻请求记录带 app / service / from / to 查询参数，与当前筛选范围一致；应用仅展示用量与质量，不含任何费用信息。</div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}