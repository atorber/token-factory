import React, { useEffect, useMemo, useState } from 'react';
import type { PageProps } from '../../contract';
import { PageHeader, EmptyState, Tag } from '../../shell/ui';
import { Icon } from '../../components/Icon';
import {
  useV3Store, computeLineCapacity, computeServiceCapacity, computeUsageForRange, computeRequestStats,
  computeUtilization, lineFaultInfo, lineEndpointHealthy, labelStatus,
} from '../../mock';
import type { LineRecord, ServiceRecord, V3State } from '../../mock/types';
import type { LineCapacity } from '../../mock';
import { toShIso } from '../../mock/time';
import { fmtInt, fmtTokens, fmtPercent, fmtMs } from '../../format';
import {
  PeriodTabs, SegToggle, parsePeriod, rangeOf, periodRangeText, periodCutoffText,
  type Period,
} from './shared';
import './analytics.css';

interface ProdRow {
  service: ServiceRecord;
  line: LineRecord;
  lc: LineCapacity;
  modelName: string;
  versionId: string;
  chipLabel: string;
  topologyLabel: string;
  actualIn: number;
  actualOut: number;
  actualTokensIn: number;
  actualTokensOut: number;
  stdRatioIn: number | null;
  utilIn: number | null;
  utilOut: number | null;
  hitRate: number | null;
  hitDevPt: number | null;
  baselineHitPct: number | null;
  successRate: number | null;
  latencyMs: number | null;
  peakConcurrency: number | null;
  accepted: number;
  hasSamples: boolean;
  faultReason: string;
  endpointOk: boolean;
  pendingScale: boolean;
  serviceLevelQualityNote: string;
}

interface ServiceQualityRow {
  service: ServiceRecord;
  modelName: string;
  standardInput: number;
  standardOutput: number;
  availableInput: number;
  availableOutput: number;
  input: number;
  hit: number;
  output: number;
  total: number;
  accepted: number;
  success: number;
  rejected: number;
  successRate: number | null;
  hitRate: number | null;
  latencyMs: number | null;
  peakConcurrency: number | null;
  utilInput: number | null;
  utilOutput: number | null;
  hasSamples: boolean;
}

function lineHistoricalShares(state: V3State, service: ServiceRecord, line: LineRecord, lc: LineCapacity) {
  const svcLines = service.lineIds
    .map((id) => state.lines.find((l) => l.id === id))
    .filter((l): l is LineRecord => !!l);
  const caps = svcLines.map((l) => ({ l, cap: computeLineCapacity(state, l.id) }));
  const availIn = caps.reduce((a, c) => a + c.cap.availableInput, 0);
  const availOut = caps.reduce((a, c) => a + c.cap.availableOutput, 0);
  const stdIn = caps.reduce((a, c) => a + c.cap.standardInput, 0);
  const stdOut = caps.reduce((a, c) => a + c.cap.standardOutput, 0);
  // 可用产能合计 > 0 时按可用产能分摊（与 computeUtilization 的当前可用产能口径一致），否则退回标准产能占比
  const shareIn = availIn > 0 ? lc.availableInput / availIn : stdIn > 0 ? lc.standardInput / stdIn : 0;
  const shareOut = availOut > 0 ? lc.availableOutput / availOut : stdOut > 0 ? lc.standardOutput / stdOut : 0;
  return { shareIn, shareOut, usedAvailable: availIn > 0 };
}

function buildRows(
  state: V3State, period: Period, fromMs: number, toMs: number,
  filters: { model: string; service: string; chip: string; line: string },
): ProdRow[] {
  const windowSeconds = Math.max(1, (toMs - fromMs) / 1000);
  const out: ProdRow[] = [];
  for (const svc of state.services) {
    if (filters.service !== 'all' && svc.id !== filters.service) continue;
    if (filters.model !== 'all' && svc.modelId !== filters.model) continue;
    const svcUsage = computeUsageForRange(state, fromMs, toMs, { serviceIds: [svc.id] });
    const svcStats = computeRequestStats(state, fromMs, toMs, { serviceIds: [svc.id] });
    const model = state.models.find((m) => m.id === svc.modelId);
    for (const lineId of svc.lineIds) {
      const line = state.lines.find((l) => l.id === lineId);
      if (!line) continue;
      if (filters.line !== 'all' && line.id !== filters.line) continue;
      const cluster = state.clusters.find((c) => c.id === line.clusterId);
      const chipLabel = cluster?.chipLabel || state.nodes.find((n) => line.assignments.some((a) => a.nodeId === n.id))?.chipLabel || '—';
      if (filters.chip !== 'all' && chipLabel !== filters.chip) continue;
      const lc = computeLineCapacity(state, line.id);
      const fault = lineFaultInfo(state, line);
      const endpointOk = lineEndpointHealthy(state, line);
      const baselineHitPct = line.baselineSnapshot?.hitRatePct ?? null;
      let actualTokensIn = 0, actualTokensOut = 0;
      let hitRate: number | null = null;
      let successRate: number | null = null;
      let latencyMs: number | null = null;
      let peak: number | null = null;
      let accepted = 0;
      let hasSamples = false;
      let qualityNote = '';
      if (period === 'today') {
        const ls = computeRequestStats(state, fromMs, toMs, { serviceIds: [svc.id], lineId: line.id });
        actualTokensIn = ls.input;
        actualTokensOut = ls.output;
        hitRate = ls.hitRate;
        successRate = ls.successRate;
        latencyMs = ls.firstTokenSamples > 0 ? ls.avgFirstTokenLatencyMs : null;
        peak = ls.accepted > 0 ? ls.peakConcurrency : null;
        accepted = ls.accepted;
        hasSamples = ls.accepted > 0;
        qualityNote = '今日按请求实际产线归属';
      } else {
        const { shareIn, shareOut } = lineHistoricalShares(state, svc, line, lc);
        actualTokensIn = svcUsage.input * shareIn;
        actualTokensOut = svcUsage.output * shareOut;
        hitRate = svcUsage.hitRate;
        successRate = svcUsage.successRate;
        const hasFirstToken = svcStats.firstTokenSamples > 0;
        latencyMs = hasFirstToken ? svcStats.avgFirstTokenLatencyMs : null;
        peak = svcStats.accepted > 0 ? svcStats.peakConcurrency : null;
        accepted = Math.round(svcUsage.accepted * shareIn);
        hasSamples = svcUsage.accepted > 0;
        qualityNote = '历史汇总无产线维度：吞吐按当前可用产能占比分摊，命中率/成功率为服务汇总口径';
      }
      const actualIn = actualTokensIn / windowSeconds;
      const actualOut = actualTokensOut / windowSeconds;
      const utilIn = lc.availableInput > 0 ? actualTokensIn / (lc.availableInput * windowSeconds) : null;
      const utilOut = lc.availableOutput > 0 ? actualTokensOut / (lc.availableOutput * windowSeconds) : null;
      const hitDevPt = hitRate !== null && baselineHitPct !== null ? hitRate * 100 - baselineHitPct : null;
      out.push({
        service: svc,
        line,
        lc,
        modelName: model?.name || svc.modelId,
        versionId: svc.versionId,
        chipLabel,
        topologyLabel: line.topology === 'mixed' ? 'PD混合' : 'PD分离',
        actualIn,
        actualOut,
        actualTokensIn,
        actualTokensOut,
        stdRatioIn: lc.standardInput > 0 ? actualIn / lc.standardInput : null,
        utilIn,
        utilOut,
        hitRate,
        hitDevPt,
        baselineHitPct,
        successRate,
        latencyMs,
        peakConcurrency: peak,
        accepted,
        hasSamples,
        faultReason: fault.faulted ? fault.reason : '',
        endpointOk,
        pendingScale: !!line.pendingScale,
        serviceLevelQualityNote: qualityNote,
      });
    }
  }
  out.sort((a, b) => a.service.id.localeCompare(b.service.id) || a.line.id.localeCompare(b.line.id));
  return out;
}

function buildServiceQuality(state: V3State, serviceIds: string[], fromMs: number, toMs: number): ServiceQualityRow[] {
  const rows: ServiceQualityRow[] = [];
  for (const sid of serviceIds) {
    const svc = state.services.find((s) => s.id === sid);
    if (!svc) continue;
    const model = state.models.find((m) => m.id === svc.modelId);
    const usage = computeUsageForRange(state, fromMs, toMs, { serviceIds: [sid] });
    const stats = computeRequestStats(state, fromMs, toMs, { serviceIds: [sid] });
    const util = computeUtilization(state, sid, fromMs, toMs);
    const cap = computeServiceCapacity(state, sid);
    rows.push({
      service: svc,
      modelName: model?.name || svc.modelId,
      standardInput: cap.standardInput,
      standardOutput: cap.standardOutput,
      availableInput: cap.availableInput,
      availableOutput: cap.availableOutput,
      input: usage.input,
      hit: usage.hit,
      output: usage.output,
      total: usage.total,
      accepted: usage.accepted,
      success: usage.success,
      rejected: usage.rejected,
      successRate: usage.successRate ?? stats.successRate,
      hitRate: usage.hitRate,
      latencyMs: stats.firstTokenSamples > 0 ? stats.avgFirstTokenLatencyMs : null,
      peakConcurrency: stats.accepted > 0 ? stats.peakConcurrency : null,
      utilInput: util.utilizationInput,
      utilOutput: util.utilizationOutput,
      hasSamples: usage.accepted > 0 || stats.accepted > 0 || stats.rejected > 0,
    });
  }
  return rows;
}

function deviationText(r: ProdRow): string {
  if (r.faultReason) return r.faultReason;
  if (!r.endpointOk) return '端点异常（已排除调度候选）';
  if (r.pendingScale) return '扩容未完成（原供给不变）';
  if (!r.hasSamples) return '所选期间无请求样本';
  if (r.hitDevPt !== null && Math.abs(r.hitDevPt) >= 0.5) {
    return `命中率偏离 QA 基线 ${r.hitDevPt > 0 ? '+' : ''}${r.hitDevPt.toFixed(1)} pt`;
  }
  if (r.successRate !== null && r.successRate < 0.9999) return `成功率 ${fmtPercent(r.successRate, 2)}（低于 100%）`;
  return r.hitDevPt !== null ? '命中率与 QA 基线一致' : '正常';
}

export default function ProductionPage({ navigate, query }: PageProps) {
  const { state } = useV3Store();
  const qPeriod = parsePeriod(query, 'yesterday');
  const [period, setPeriod] = useState<Period>(qPeriod);
  const [modelId, setModelId] = useState(query.get('model') || 'all');
  const [serviceId, setServiceId] = useState(query.get('service') || 'all');
  const [chip, setChip] = useState(query.get('chip') || 'all');
  const [lineId, setLineId] = useState(query.get('line') || 'all');

  useEffect(() => {
    if (modelId !== 'all' && !state.models.some((m) => m.id === modelId)) setModelId('all');
    if (serviceId !== 'all' && !state.services.some((s) => s.id === serviceId)) setServiceId('all');
    if (lineId !== 'all' && !state.lines.some((l) => l.id === lineId)) setLineId('all');
  }, [state, modelId, serviceId, lineId]);

  const { fromMs, toMs } = useMemo(() => rangeOf(state, period), [state, period]);
  const chipOptions = useMemo(() => {
    const set = new Set<string>();
    for (const c of state.clusters) set.add(c.chipLabel);
    for (const n of state.nodes) set.add(n.chipLabel);
    for (const d of state.deviceCatalog) set.add(d.chipLabel);
    return [...set];
  }, [state.clusters, state.nodes, state.deviceCatalog]);

  const activeModel = modelId !== 'all' && state.models.some((m) => m.id === modelId) ? modelId : 'all';
  const activeService = serviceId !== 'all' && state.services.some((s) => s.id === serviceId) ? serviceId : 'all';
  const activeLine = lineId !== 'all' && state.lines.some((l) => l.id === lineId) ? lineId : 'all';
  const activeChip = chip !== 'all' && chipOptions.includes(chip) ? chip : 'all';
  const hasFilter = activeModel !== 'all' || activeService !== 'all' || activeLine !== 'all' || activeChip !== 'all';

  const rows = useMemo(
    () => buildRows(state, period, fromMs, toMs, { model: activeModel, service: activeService, chip: activeChip, line: activeLine }),
    [state, period, fromMs, toMs, activeModel, activeService, activeChip, activeLine],
  );
  const qualityRows = useMemo(() => {
    const ids = [...new Set(rows.map((r) => r.service.id))];
    return buildServiceQuality(state, ids, fromMs, toMs);
  }, [state, rows, fromMs, toMs]);

  const hasAnyLineSource = state.services.length > 0 && state.lines.length > 0;
  const clearFilters = () => {
    setModelId('all'); setServiceId('all'); setChip('all'); setLineId('all');
  };

  const drillParams = new URLSearchParams();
  drillParams.set('period', period);
  drillParams.set('from', toShIso(fromMs));
  drillParams.set('to', toShIso(toMs));
  if (activeService !== 'all') drillParams.set('service', activeService);
  if (activeLine !== 'all') drillParams.set('line', activeLine);
  if (activeModel !== 'all') drillParams.set('model', activeModel);
  const alertsParams = new URLSearchParams();
  alertsParams.set('period', period);
  if (activeService !== 'all') alertsParams.set('service', activeService);
  if (activeLine !== 'all') alertsParams.set('line', activeLine);
  const lineDrillHref = activeLine !== 'all'
    ? `/production-line/lines?id=${activeLine}&period=${period}`
    : `/production-line/lines?period=${period}`;

  return (
    <div className="v3-page" data-testid="page-P15">
      <PageHeader
        title="生产分析"
        subtitle={(
          <span>
            {periodRangeText(state, period)} · 数据截至 {periodCutoffText(state, period)} · 标准与实际双维吞吐、命中率、利用率、成功率与首 Token 时延；不同模型/场景分行比较，不相加
          </span>
        )}
        actions={<PeriodTabs value={period} onChange={setPeriod} prefix="period" />}
      />

      <div className="v3-card">
        <div className="v3-card-b">
          <div className="v3x-filter-grid">
            <div className="v3x-filter-field">
              <label htmlFor="p15-model">模型</label>
              <select id="p15-model" className="v3-select" value={activeModel} onChange={(e) => setModelId(e.target.value)} data-testid="p15-filter-model">
                <option value="all">全部模型</option>
                {state.models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </div>
            <div className="v3x-filter-field">
              <label htmlFor="p15-service">模型服务</label>
              <select id="p15-service" className="v3-select" value={activeService} onChange={(e) => setServiceId(e.target.value)} data-testid="p15-filter-service">
                <option value="all">全部服务</option>
                {state.services.map((s) => <option key={s.id} value={s.id}>{s.id} {s.displayName || s.name}</option>)}
              </select>
            </div>
            <div className="v3x-filter-field">
              <label htmlFor="p15-chip">机型</label>
              <select id="p15-chip" className="v3-select" value={activeChip} onChange={(e) => setChip(e.target.value)} data-testid="p15-filter-chip">
                <option value="all">全部机型</option>
                {chipOptions.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div className="v3x-filter-field">
              <label htmlFor="p15-line">产线</label>
              <select id="p15-line" className="v3-select" value={activeLine} onChange={(e) => setLineId(e.target.value)} data-testid="p15-filter-line">
                <option value="all">全部产线</option>
                {state.lines.map((l) => <option key={l.id} value={l.id}>{l.id}</option>)}
              </select>
            </div>
            <div className="v3x-filter-field" style={{ justifyContent: 'flex-end' }}>
              <label>&nbsp;</label>
              <button className="v3-btn sm ghost" onClick={clearFilters} disabled={!hasFilter} data-testid="p15-filter-clear">
                清除筛选
              </button>
            </div>
          </div>
          <div className="v3x-drill-row">
            <span className="v3x-note">下钻当前时间范围与筛选：</span>
            <button className="v3-btn sm ghost" onClick={() => navigate(lineDrillHref)} data-testid="production-drill-line">
              <Icon name="factory" size={14} /> 查看产线 P11
            </button>
            <button className="v3-btn sm ghost" onClick={() => navigate(`/system/alerts?${alertsParams.toString()}`)} data-testid="production-drill-alerts">
              <Icon name="alert-triangle" size={14} /> 查看异常 P20
            </button>
            <button className="v3-btn sm ghost" onClick={() => navigate(`/services/requests?${drillParams.toString()}`)} data-testid="production-drill-requests">
              <Icon name="list" size={14} /> 查看请求 P14
            </button>
            <span className="v3x-note">范围：{periodRangeText(state, period)}</span>
          </div>
        </div>
      </div>

      {/* 服务质量（按服务分行，不相加） */}
      <div className="v3-card" data-testid="production-quality-card">
        <div className="v3-card-h">
          <div className="v3-card-title">服务质量（按模型服务分行）</div>
          <div className="v3-card-desc">成功率 = 成功 / 已结束受理；峰值并发与首 Token 时延仅统计可追踪的真实请求样本</div>
        </div>
        <div className="v3-card-b np" style={{ paddingTop: 10 }}>
          <div className="v3-table-wrap" style={{ borderLeft: 0, borderRight: 0, borderRadius: 0 }} data-testid="production-services-table">
            <table className="v3-table">
              <thead>
                <tr>
                  <th>模型 / 服务</th>
                  <th className="num">标准输入 / 输出（Token/s）</th>
                  <th className="num">可用输入 / 输出（Token/s）</th>
                  <th className="num">输入（Token）</th>
                  <th className="num">输出（Token）</th>
                  <th className="num">请求量（受理 / 成功 / 拒绝）</th>
                  <th className="num">命中率</th>
                  <th className="num">成功率</th>
                  <th className="num">利用率 输入 / 输出</th>
                  <th className="num">首 Token 时延</th>
                  <th className="num">峰值并发</th>
                </tr>
              </thead>
              <tbody>
                {qualityRows.length === 0 ? (
                  <tr>
                    <td colSpan={11}>
                      <div className="v3x-empty-line">所选筛选暂无服务样本</div>
                    </td>
                  </tr>
                ) : qualityRows.map((q) => (
                  <tr key={q.service.id} data-testid={`production-service-row-${q.service.id}`}>
                    <td>
                      <strong>{q.modelName}</strong>
                      <div className="v3-small v3-muted">{q.service.id} {q.service.displayName || q.service.name} · {q.service.status === 'enabled' ? '已启用' : labelStatus(q.service.status)}</div>
                    </td>
                    <td className="num">{fmtInt(q.standardInput)} / {fmtInt(q.standardOutput)}</td>
                    <td className="num">{fmtInt(q.availableInput)} / {fmtInt(q.availableOutput)}</td>
                    <td className="num">{fmtTokens(q.input)}</td>
                    <td className="num">{fmtTokens(q.output)}</td>
                    <td className="num">{fmtInt(q.accepted)} / {fmtInt(q.success)} / {fmtInt(q.rejected)}</td>
                    <td className="num">{fmtPercent(q.hitRate, 2)}</td>
                    <td className="num">{fmtPercent(q.successRate, 2)}</td>
                    <td className="num">{fmtPercent(q.utilInput, 1)} / {fmtPercent(q.utilOutput, 1)}</td>
                    <td className="num">{q.latencyMs === null ? '—' : fmtMs(q.latencyMs)}</td>
                    <td className="num">{q.peakConcurrency === null ? '—' : fmtInt(q.peakConcurrency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div className="v3x-ov-table-note" style={{ paddingTop: 10 }}>
          零输入无样本时命中率显示「—」；昨日及多日历史为汇总底稿，无逐请求样本的服务峰值并发/首 Token 时延显示「—」；利用率按 occupy 段积分当前可用产能计算。
        </div>
      </div>

      {/* 产线维度双维吞吐对比 */}
      <div className="v3-card" data-testid="production-table-card">
        <div className="v3-card-h">
          <div className="v3-card-title">产线与场景吞吐对比（标准 vs 实际）</div>
          <div className="v3-card-desc">每一行独立比较，不同模型、机型与部署方式不相加</div>
        </div>
        <div className="v3-card-b np" style={{ paddingTop: 10 }} data-testid="production-table">
          {!hasAnyLineSource ? (
            <EmptyState
              icon="activity"
              title="暂无可分析的产线与服务"
              desc="当前工厂尚未部署产线和模型服务。完成建设后，这里会按模型、服务、机型与产线展示标准/实际双维吞吐、命中率、利用率与成功率。"
              action={<button className="v3-btn primary sm" onClick={() => navigate('/production-line/lines')}>去生产线</button>}
            />
          ) : rows.length === 0 ? (
            <EmptyState
              icon="filter"
              title="所选筛选暂无匹配产线"
              desc="当前模型/服务/机型/产线筛选组合下没有可比较的产线，可清除筛选或切换时间范围。"
              action={<button className="v3-btn ghost sm" onClick={clearFilters} data-testid="production-empty-clear">清除筛选</button>}
            />
          ) : (
            <div className="v3-table-wrap" style={{ borderLeft: 0, borderRight: 0, borderRadius: 0 }}>
              <table className="v3-table v3x-wide-table" data-testid="production-table-inner">
                <thead>
                  <tr>
                    <th>模型</th>
                    <th>服务</th>
                    <th>产线</th>
                    <th>机型</th>
                    <th>部署方式</th>
                    <th className="num">标准输入 / 输出（Token/s）</th>
                    <th className="num">实际输入 / 输出（Token/s）</th>
                    <th className="num">实际 / 标准（输入）</th>
                    <th className="num">命中率（偏差）</th>
                    <th className="num">利用率 输入 / 输出</th>
                    <th className="num">成功率</th>
                    <th className="num">首 Token 时延</th>
                    <th>状态 / 偏离</th>
                    <th>下钻</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const statusLabel = r.faultReason
                      ? (r.line.id === 'L02' && state.faults.l02Fault ? '故障' : r.faultReason)
                      : !r.endpointOk ? '端点异常' : r.pendingScale ? '扩容待处理' : labelStatus(r.line.status);
                    const tone = r.faultReason || !r.endpointOk ? 'err' : r.pendingScale ? 'warn' : r.line.status === 'running' ? 'ok' : 'ghost';
                    const dev = r.hitDevPt;
                    const devText = dev === null ? '' : Math.abs(dev) < 0.05 ? '持平' : `${dev > 0 ? '+' : ''}${dev.toFixed(1)} pt`;
                    const rowReqParams = new URLSearchParams();
                    rowReqParams.set('service', r.service.id);
                    rowReqParams.set('line', r.line.id);
                    rowReqParams.set('from', toShIso(fromMs));
                    rowReqParams.set('to', toShIso(toMs));
                    rowReqParams.set('period', period);
                    return (
                      <tr key={`${r.service.id}-${r.line.id}`} data-testid={`production-row-${r.line.id}`}>
                        <td>{r.modelName} <span className="v3x-num-muted">{r.versionId}</span></td>
                        <td>{r.service.id}</td>
                        <td><strong>{r.line.id}</strong></td>
                        <td>{r.chipLabel}</td>
                        <td>{r.topologyLabel}</td>
                        <td className="num">{fmtInt(r.lc.standardInput)} / {fmtInt(r.lc.standardOutput)}</td>
                        <td className="num" title={r.serviceLevelQualityNote}>{fmtInt(r.actualIn)} / {fmtInt(r.actualOut)}</td>
                        <td className="num">{fmtPercent(r.stdRatioIn, 1)}</td>
                        <td className="num" title={`QA 基线命中率 ${r.baselineHitPct === null ? '—' : `${r.baselineHitPct}%`}`}>
                          {fmtPercent(r.hitRate, 2)}{devText ? `（${devText}）` : ''}
                        </td>
                        <td className="num" title={`输入利用率 ${fmtPercent(r.utilIn, 1)} · 输出利用率 ${fmtPercent(r.utilOut, 1)}`}>
                          {fmtPercent(r.utilIn, 1)} / {fmtPercent(r.utilOut, 1)}
                        </td>
                        <td className="num">{fmtPercent(r.successRate, 2)}</td>
                        <td className="num">{r.latencyMs === null ? '—' : fmtMs(r.latencyMs)}</td>
                        <td>
                          <div className="v3x-status-cell">
                            <Tag tone={tone === 'err' ? 'err' : tone === 'warn' ? 'warn' : tone === 'ok' ? 'ok' : 'ghost'} dot>{statusLabel}</Tag>
                          </div>
                          <div className="v3-small v3-text-2" style={{ marginTop: 3 }}>{deviationText(r)}</div>
                        </td>
                        <td>
                          <div className="v3-flex v3-wrap" style={{ gap: 6 }}>
                            <button className="v3x-row-btn" onClick={() => navigate(`/production-line/lines?id=${r.line.id}&period=${period}`)}>产线</button>
                            <button className="v3x-row-btn" onClick={() => navigate(`/system/alerts?service=${r.service.id}&line=${r.line.id}&period=${period}`)}>异常</button>
                            <button className="v3x-row-btn" onClick={() => navigate(`/services/requests?${rowReqParams.toString()}`)}>请求</button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
        {rows.length > 0 && (
          <div className="v3x-ov-table-note" style={{ paddingTop: 10 }}>
            口径：标准/可用吞吐来自产线配方基线与当前可用单元（扩展效率 {state.config.extensionEfficiency}，模拟假设）；今日按真实请求的产线归属计算实际吞吐/命中率/成功率/首 Token 时延；
            昨日及多日历史汇总无产线维度，实际吞吐按当前可用产能占比分摊并标注样本来源，命中率/成功率为服务汇总口径。端点异常时网关排除该线，故障产线占用仍计租金但不计入可用供给。
          </div>
        )}
      </div>
    </div>
  );
}