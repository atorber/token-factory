import { useMemo, useState } from 'react';
import { PageHeader, Panel, Metric, Badge, StatusBadge, Btn, EmptyState } from '../../components/ui';
import { useV4Store } from '../../mock/store';
import {
  resolveMonitorWindow,
  gatewayMonitorData,
} from '../../mock/ops';
import { formatInt, formatMs, formatPercent, fmtTime as formatTime } from '../../format';
import { RangeBar, MissingValue, useMonitoringRange, go, monoTime } from './shared';

export default function P22Page() {
  const state = useV4Store();
  const { range, setRange } = useMonitoringRange('5m');
  const resolved = useMemo(() => resolveMonitorWindow(state, range.kind, { startIso: range.startIso, endIso: range.endIso }), [state, range]);
  const startIso = resolved.startIso;
  const endIso = resolved.endIso;
  const data = useMemo(() => gatewayMonitorData(state, startIso, endIso), [state, startIso, endIso]);
  const [plFilter, setPlFilter] = useState('');
  const filteredPl = plFilter ? data.byProductLine.filter((p) => p.productLineId === plFilter) : data.byProductLine;
  const filteredErrors = plFilter ? data.errors.filter((e) => !e.productLineId || e.productLineId === plFilter) : data.errors;

  if (state.gateways.length === 0) {
    return (
      <div className="v4-page" data-testid="page-P22">
        <PageHeader title="网关监控" subtitle="P22 · 生产监控" description="QPS、RPM、TPM、并发、延迟分位数与错误分布。" />
        <EmptyState
          title="当前场景尚无推理网关"
          description="从零建厂场景需完成产品线与调度策略后，网关才有流量与健康目标可监控。"
          action={<Btn variant="primary" onClick={() => go('/scheduling/gateway')}>前往推理网关</Btn>}
        />
      </div>
    );
  }

  const reqQuery = (extra?: Record<string, string | undefined>): Record<string, string | undefined> => {
    const params: Record<string, string | undefined> = {
      from: startIso,
      to: endIso,
      productLine: plFilter || undefined,
      ...extra,
    };
    return params;
  };

  return (
    <div className="v4-page" data-testid="page-P22">
      <PageHeader
        title="网关监控"
        subtitle={`P22 · 生产监控 · ${state.factory?.name || '—'}`}
        description="QPS、RPM、TPM、并发、延迟分位数（均值/P50/P95/P99、样本量）与错误分布；按产品线/错误类型下钻 P17 请求记录并携带筛选 query。"
        actions={
          <>
            <Badge tone="blue" dot>实时快照 {formatTime(state.clock)}</Badge>
            <Badge tone={data.gatewayStatus === '运行中' ? 'green' : data.gatewayStatus === '降级' ? 'amber' : 'red'}>
              网关 {data.gatewayStatus}
            </Badge>
          </>
        }
      />
      <RangeBar range={range} onChange={setRange} resolved={resolved} clockIso={state.clock} />

      <div className="ma-hint" data-testid="p22-snapshot-note">
        {data.snapshot.note}（快照时刻 {formatTime(data.snapshot.at)}）：QPS {data.snapshot.qps ?? '—'} · RPM {data.snapshot.rpm ?? '—'} · TPM {data.snapshot.tpm ?? '—'} · 错误率{' '}
        {data.snapshot.errorRate != null ? `${data.snapshot.errorRate}%` : '—'}（{data.snapshot.errorCount ?? '—'} 条）。网关健康目标 {data.healthyTargets} / {data.totalTargets}
        {data.availableTargets.length > 0 ? `（可接流：${data.availableTargets.join('、')}）` : '（无可接流健康目标）'}
        {data.totalTargets > 0 && data.healthyTargets < data.totalTargets ? ' — 存在被摘除/故障目标，首期基础网关不执行客户级抢占或严格吞吐兜底。' : ''}
      </div>

      <div className="v4-metric-grid">
        <Metric label="时间窗 QPS / RPM" value={data.usage.hasData ? `${data.usage.qps?.toFixed(2)} / ${formatInt(data.usage.rpm)}` : '—'} sub={data.usage.hasData ? `到达 ${formatInt(data.usage.requests)} 请求 · 受理 ${formatInt(data.usage.accepted)}` : data.usage.missingReason} tone="blue" hint={`窗口 ${formatTime(startIso)}–${formatTime(endIso)}`} />
        <Metric label="时间窗 TPM（处理量/分）" value={data.usage.hasData && data.usage.tpm != null ? formatInt(data.usage.tpm) : '—'} unit={data.usage.hasData ? 'Token/min' : undefined} sub={data.usage.hasData ? `Token 处理量 ${formatInt(data.usage.tokens)}` : data.usage.missingReason} />
        <Metric label="并发" value="—" sub="无实时并发采样（首期模拟未采集执行中/等待队列瞬时计数）" hint={`快照 ${formatTime(state.clock)}`} />
        <Metric
          label="错误数与错误率"
          value={data.errors.length > 0 ? formatInt(data.errors.reduce((a, e) => a + e.count, 0)) : data.usage.hasData ? '0' : '—'}
          sub={
            data.usage.hasData
              ? `时间窗请求 ${formatInt(data.usage.requests)} · 失败 ${formatInt(data.usage.failed)} · 超时 ${formatInt(data.usage.timeout)}`
              : data.usage.missingReason
          }
          tone={data.errors.length > 0 ? 'red' : 'default'}
        />
      </div>

      <Panel
        title="延迟分位数"
        description="延迟单位 ms；提供均值 / P50 / P95 / P99 与样本量。无样本或时间戳缺失显示 “—” 与原因，不以零值替代。"
        padded={false}
      >
        <div style={{ overflowX: 'auto' }}>
          <table className="v4-table" data-testid="p22-latency-table">
            <thead>
              <tr>
                <th>指标</th>
                <th className="num">均值</th>
                <th className="num">P50</th>
                <th className="num">P95</th>
                <th className="num">P99</th>
                <th className="num">样本量</th>
                <th>说明 / 缺测原因</th>
              </tr>
            </thead>
            <tbody>
              {[
                { key: 'e2e', label: '端到端时延（网关接收至响应结束）', s: data.latency.e2e },
                { key: 'ttft', label: 'TTFT（受理至首个输出 Token，含排队）', s: data.latency.ttft },
                { key: 'tpot', label: 'TPOT（首末输出间隔 ÷ (输出数-1)）', s: data.latency.tpot },
              ].map((row) => (
                <tr key={row.key} data-testid={`p22-latency-${row.key}`}>
                  <td>{row.label}</td>
                  <td className="num">{row.s.mean != null ? formatMs(row.s.mean) : <MissingValue reason={row.s.note} />}</td>
                  <td className="num">{row.s.p50 != null ? formatMs(row.s.p50) : <MissingValue reason={row.s.note} />}</td>
                  <td className="num">{row.s.p95 != null ? formatMs(row.s.p95) : <MissingValue reason={row.s.note} />}</td>
                  <td className="num">{row.s.p99 != null ? formatMs(row.s.p99) : <MissingValue reason={row.s.note} />}</td>
                  <td className="num">{row.s.sampleCount}</td>
                  <td>{row.s.note}</td>
                </tr>
              ))}
              <tr>
                <td>用量桶均值（TTFT / TPOT）</td>
                <td className="num" colSpan={2}>
                  {data.latency.usageTtftAvgMs != null ? `TTFT ${formatMs(data.latency.usageTtftAvgMs)}` : <MissingValue reason={data.usage.hasData ? '用量桶无 TTFT 均值' : data.usage.missingReason} />}
                </td>
                <td className="num" colSpan={2}>
                  {data.latency.usageTpotAvgMs != null ? `TPOT ${formatMs(data.latency.usageTpotAvgMs)}` : <MissingValue reason={data.usage.hasData ? '用量桶无 TPOT 均值' : data.usage.missingReason} />}
                </td>
                <td className="num">{data.latency.usageSampleRequests}</td>
                <td>桶内加权均值，无逐请求分位样本；分位数从同口径请求样本重新计算</td>
              </tr>
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel
        title="错误分布"
        description="按错误类型与产品线聚合；点击进入 P17 请求记录并携带产品线/错误类型/时间筛选 query。"
        padded={false}
        actions={
          <label className="ma-switch">
            产品线
            <select className="v4-select" style={{ height: 28, fontSize: 12 }} value={plFilter} onChange={(e) => setPlFilter(e.target.value)} data-testid="p22-pl-filter">
              <option value="">全部</option>
              {data.byProductLine.map((p) => (
                <option key={p.productLineId} value={p.productLineId}>{p.code} {p.name}</option>
              ))}
            </select>
          </label>
        }
      >
        {filteredErrors.length === 0 ? (
          <EmptyState
            title="当前窗口无错误样本"
            description={data.usage.hasData ? '窗口内请求均成功，无超时/失败/中断/拒绝样本。' : `${data.usage.missingReason}；无可统计错误分布。`}
          />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="v4-table" data-testid="p22-error-table">
              <thead>
                <tr>
                  <th>错误类型</th>
                  <th>错误描述</th>
                  <th className="num">次数</th>
                  <th className="num">占比</th>
                  <th>产品线</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredErrors.map((e, idx) => (
                  <tr key={`${e.key}-${e.productLineId || 'all'}-${e.status || ''}-${idx}`}>
                    <td><Badge tone="red">{e.key}</Badge></td>
                    <td>{e.label}</td>
                    <td className="num">{formatInt(e.count)}</td>
                    <td className="num">{e.rate != null ? formatPercent(e.rate) : <MissingValue reason="无受理请求样本" />}</td>
                    <td>{e.productLineId ? `${state.productLines.find((p) => p.id === e.productLineId)?.code || e.productLineId}` : '全部'}</td>
                    <td>
                      <button
                        type="button"
                        className="v4-link-btn"
                        data-testid={`p22-error-drill-${e.key}`}
                        onClick={() => go('/scheduling/requests', reqQuery({ error: e.key, status: e.status, productLine: e.productLineId || plFilter || undefined }))}
                      >
                        进入 P17 请求记录（带筛选）→
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="ma-coverage-note" style={{ margin: '10px 12px' }}>{data.coverageNote}</div>
      </Panel>

      <Panel
        title="按产品线流量"
        description="QPS/RPM/TPM 按产品线分别列示；窗口内无用量的产品线显示 “—” 与原因。"
        padded={false}
      >
        <div style={{ overflowX: 'auto' }}>
          <table className="v4-table" data-testid="p22-pl-table">
            <thead>
              <tr>
                <th>产品线</th>
                <th className="num">到达请求</th>
                <th className="num">受理</th>
                <th className="num">成功</th>
                <th className="num">失败</th>
                <th className="num">超时</th>
                <th className="num">Token 处理量</th>
                <th className="num">QPS</th>
                <th className="num">RPM</th>
                <th className="num">TPM</th>
                <th className="num">错误 / 错误率</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {filteredPl.map((p) => {
                const has = p.qps != null;
                return (
                  <tr key={p.productLineId}>
                    <td><span className="ma-cell-main">{p.code}</span><div className="ma-cell-sub">{p.name}</div></td>
                    <td className="num">{has ? formatInt(p.requests) : <MissingValue reason={data.usage.missingReason} />}</td>
                    <td className="num">{has ? formatInt(p.accepted) : '—'}</td>
                    <td className="num">{has ? formatInt(p.success) : '—'}</td>
                    <td className="num">{has ? formatInt(p.failed) : '—'}</td>
                    <td className="num">{has ? formatInt(p.timeout) : '—'}</td>
                    <td className="num">{has ? formatInt(p.tokens) : <MissingValue reason={data.usage.missingReason} />}</td>
                    <td className="num">{has && p.qps != null ? p.qps.toFixed(2) : <MissingValue reason={data.usage.missingReason} />}</td>
                    <td className="num">{has && p.rpm != null ? formatInt(p.rpm) : <MissingValue reason={data.usage.missingReason} />}</td>
                    <td className="num">{has && p.tpm != null ? formatInt(p.tpm) : <MissingValue reason={data.usage.missingReason} />}</td>
                    <td className="num">
                      {has ? `${formatInt(p.errors)} / ${p.errorRate != null ? formatPercent(p.errorRate) : '—'}` : '—'}
                    </td>
                    <td>
                      <div className="ma-inline-actions">
                        <button type="button" className="v4-link-btn" data-testid={`p22-pl-drill-${p.productLineId}`} onClick={() => go('/scheduling/requests', reqQuery({ productLine: p.productLineId }))}>
                          P17 请求记录（产品线筛选）→
                        </button>
                        <StatusBadge status={state.productLines.find((x) => x.id === p.productLineId)?.status || '—'} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}