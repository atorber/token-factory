import { useMemo, useState } from 'react';
import { PageHeader, Panel, Metric, Badge, StatusBadge, Tabs, EmptyState, Btn } from '../../components/ui';
import { useV4Store, getRole } from '../../mock/store';
import {
  resolveAnalyticsWindow,
  customerAnalytics,
} from '../../mock/ops';
import { formatDuration, formatInt, formatPercent, fmtTime as formatTime } from '../../format';
import {
  AnalyticsRangeBar,
  MissingCell,
  CompareHint,
  ExportControls,
  useAnalyticsRange,
  goAnalytics,
  shortTime,
} from './shared';

function UsageBar({ rate, label }: { rate: number | null; label: string }) {
  if (rate == null) return <MissingCell reason="保障或用量样本不足，使用率为空" />;
  const over = rate > 1;
  return (
    <div>
      <div className="an-cell-sub">
        {label} {formatPercent(rate)}{over ? '（超过 100%，超额流量单列）' : ''}
      </div>
      <div className="an-progress">
        <div className={`an-progress-fill ${over ? 'is-over' : ''}`.trim()} style={{ width: `${Math.min(100, Math.max(0, rate * 100))}%` }} />
      </div>
    </div>
  );
}

export default function P28Page() {
  const state = useV4Store();
  const role = getRole();
  const { range, setRange } = useAnalyticsRange('day');
  const resolved = useMemo(() => resolveAnalyticsWindow(state, range.kind, { startIso: range.startIso, endIso: range.endIso }), [state, range]);
  const [customerId, setCustomerId] = useState('');
  const [productLineId, setProductLineId] = useState('');
  const [tab, setTab] = useState<'summary' | 'risk'>('summary');
  const filter = useMemo(() => ({ customerId: customerId || undefined, productLineId: productLineId || undefined }), [customerId, productLineId]);
  const data = useMemo(
    () => customerAnalytics(state, range.kind, { startIso: range.startIso, endIso: range.endIso }, filter),
    [state, range, filter],
  );
  const [selectedId, setSelectedId] = useState(customerId || data.rows[0]?.customerId || '');
  const selected = data.rows.find((r) => r.customerId === selectedId) || data.rows[0] || null;

  if (state.customers.length === 0) {
    return (
      <div className="v4-page" data-testid="page-P28">
        <PageHeader title="客户分析" subtitle="P28 · 运营分析" description="需求峰值、保障额、使用率、处理量、质量与风险时长。" />
        <EmptyState
          title="当前场景尚无客户"
          description="从零建厂场景需在 P12 登记客户、录入需求并确认保障后查看客户分析。"
          action={<Btn variant="primary" onClick={() => goAnalytics('/production/customers')}>前往客户管理</Btn>}
        />
      </div>
    );
  }

  const totalDemandPeak = data.rows.reduce((acc, r) => (r.demandPeak ? { in: acc.in + r.demandPeak.in, out: acc.out + r.demandPeak.out } : acc), { in: 0, out: 0 });
  const totalGuaranteed = data.rows.reduce((acc, r) => ({ in: acc.in + r.guaranteedNow.in, out: acc.out + r.guaranteedNow.out }), { in: 0, out: 0 });
  const totalRiskSec = data.riskUnion.merged.reduce((a, m) => a + m.seconds, 0);
  const exportRows = data.rows.map((r) => [
    r.code,
    r.name,
    r.type,
    r.status,
    r.demandPeak ? `${formatInt(r.demandPeak.in)}/${formatInt(r.demandPeak.out)}` : '—',
    `${formatInt(r.guaranteedNow.in)}/${formatInt(r.guaranteedNow.out)}`,
    `${formatInt(r.reservedTotal.in)}/${formatInt(r.reservedTotal.out)}`,
    r.actualThroughputIn != null ? `${formatInt(r.actualThroughputIn)}/${formatInt(r.actualThroughputOut || 0)}` : '—',
    r.usageMissing ? '—' : formatInt(r.processed),
    r.hitRate != null ? formatPercent(r.hitRate) : '—',
    r.usageRateIn != null ? formatPercent(r.usageRateIn) : '—',
    r.usageRateOut != null ? formatPercent(r.usageRateOut) : '—',
    r.excessTokens,
    r.quality.successRate != null ? formatPercent(r.quality.successRate) : '—',
    r.quality.timeoutRate != null ? formatPercent(r.quality.timeoutRate) : '—',
    r.quality.requests,
    formatDuration(r.riskDurationSec),
    r.coverageNote,
    r.usageMissingReason || '—',
  ]);

  return (
    <div className="v4-page" data-testid="page-P28">
      <PageHeader
        title="客户分析"
        subtitle={`P28 · 运营分析 · ${state.factory?.name || '—'}`}
        description="需求峰值、保障额、使用率、处理量、质量与风险时长；按客户/产品线/时段；无客户租金分摊或销售金额；已确认预留、实际使用与运行风险并列。"
        actions={
          <>
            <Badge tone="blue" dot>时钟 {formatTime(state.clock)}</Badge>
            <ExportControls
              filenameBase="p28-customers"
              role={role}
              filters={`客户=${customerId || '全部'}; 产品线=${productLineId || '全部'}`}
              unit="需求/保障/吞吐=Token/s；处理量=Token；使用率/成功率=%；风险时长=秒"
              timeText={state.clock}
              coverage={data.coverage}
              headers={['编码', '名称', '类型', '状态', '需求峰值(输入/输出)', '当前保障', '已预留(全部)', '实际吞吐(输入/输出)', '处理量', '命中率', '保障使用率(输入)', '保障使用率(输出)', '超额Token', '成功率', '超时率', '请求数', '保障风险时长', '覆盖', '缺测原因']}
              rows={exportRows}
              testIdPrefix="p28-export"
            />
          </>
        }
      />

      <AnalyticsRangeBar range={range} onChange={setRange} resolved={resolved} clockIso={state.clock} />

      <div className="an-filter-bar">
        <label>
          客户
          <select className="an-filter-select" value={customerId} onChange={(e) => { setCustomerId(e.target.value); if (e.target.value) setSelectedId(e.target.value); }} data-testid="p28-filter-customer">
            <option value="">全部</option>
            {state.customers.map((c) => (
              <option key={c.id} value={c.id}>{c.code} {c.name}</option>
            ))}
          </select>
        </label>
        <label>
          产品线
          <select className="an-filter-select" value={productLineId} onChange={(e) => setProductLineId(e.target.value)} data-testid="p28-filter-pl">
            <option value="">全部</option>
            {state.productLines.map((pl) => (
              <option key={pl.id} value={pl.id}>{pl.code} {pl.name}</option>
            ))}
          </select>
        </label>
        <span className="v4-muted">切换时间范围与筛选保留；已确认预留 / 实际使用 / 运行风险并列展示</span>
      </div>

      <CompareHint>{data.comparisonNote}</CompareHint>
      <div className="an-warn" data-testid="p28-gateway-note">
        {data.gatewayPriorityNote}。首期不推断调度优先级或商业 SLA 是否履约；客户、应用和请求均不分摊租金，本页不展示销售金额；受影响客户列表不等于逐客户违约结论。
      </div>
      <div className="an-cov-note" data-testid="p28-coverage">
        窗口 {shortTime(data.window.startIso)}–{shortTime(data.window.endIso)}（{data.window.label}）· 覆盖：{data.coverage} · {data.historyCustomerNote}
      </div>

      <div className="v4-metric-grid">
        <Metric label="客户需求峰值合计" value={`${formatInt(totalDemandPeak.in)} / ${formatInt(totalDemandPeak.out)}`} unit="输入/输出 Token/s" sub={`${data.rows.length} 家客户 · 含待满足/草稿需求峰值参考`} />
        <Metric label="当前已确认保障" value={`${formatInt(totalGuaranteed.in)} / ${formatInt(totalGuaranteed.out)}`} unit="输入/输出 Token/s" tone="blue" sub="仅当前时钟生效的已确认预留；未来生效/已到期单列于详情" hint="已预留，网关未启用客户优先调度" />
        <Metric label="保障风险时长（并集）" value={formatDuration(totalRiskSec)} tone={totalRiskSec > 0 ? 'red' : 'green'} sub={`多个事件交叠取并集 · 受影响客户 ${data.affectedCustomers.length} 家（列表不等于逐客户违约结论）`} />
        <Metric label="实时运行风险" value="待评估" sub="实时可持续产能 R 未建模；实时风险缺口与有效台账缺口分列，禁止以未知作零推导" tone="amber" />
      </div>

      <Tabs
        items={[
          { key: 'summary', label: '客户分析列表', count: data.rows.length },
          { key: 'risk', label: '保障风险时窗（并集）', count: data.riskUnion.merged.length },
        ]}
        value={tab}
        onChange={(k) => setTab(k as typeof tab)}
      />

      {tab === 'summary' ? (
        <Panel
          title="客户指标（预留 / 使用 / 风险并列）"
          description="需求峰值、保障额、使用率、处理量、质量、风险时长；保障使用率 = Σ min(实际吞吐, 保障额) × 时长 ÷ Σ 保障额 × 时长；超额流量单列。"
          padded={false}
        >
          <div style={{ overflowX: 'auto' }}>
            <table className="v4-table" data-testid="p28-customer-table">
              <thead>
                <tr>
                  <th>客户</th>
                  <th className="num">需求峰值（输入/输出）</th>
                  <th className="num">已确认预留</th>
                  <th className="num">实际使用（窗口吞吐）</th>
                  <th className="num">处理量 / 命中率</th>
                  <th className="num">保障使用率（输入 / 输出）</th>
                  <th className="num">超额流量</th>
                  <th className="num">质量（成功率 / 超时率）</th>
                  <th className="num">确定保障风险时长</th>
                  <th className="num">实时运行风险</th>
                  <th>覆盖 / 缺测</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr
                    key={r.customerId}
                    className={`${selected?.customerId === r.customerId ? 'ma-row-focus' : ''}`.trim()}
                    onClick={() => setSelectedId(r.customerId)}
                    style={{ cursor: 'pointer' }}
                    data-testid={`p28-row-${r.customerId}`}
                  >
                    <td>
                      <span className="an-cell-main">{r.code} {r.name}</span>
                      <div className="an-cell-sub">{r.type} · {r.status}</div>
                    </td>
                    <td className="num">
                      {r.demandPeak ? `${formatInt(r.demandPeak.in)} / ${formatInt(r.demandPeak.out)}` : <MissingCell reason="无需求记录" />}
                      <div className="an-cell-sub">{r.demandDetail.map((d) => `${d.mode === 'guaranteed' ? '保障' : '共享'}·${d.status}`).join(' / ') || '—'}</div>
                    </td>
                    <td className="num">
                      {formatInt(r.guaranteedNow.in)} / {formatInt(r.guaranteedNow.out)}
                      <div className="an-cell-sub">全部有效预留 {formatInt(r.reservedTotal.in)} / {formatInt(r.reservedTotal.out)}</div>
                    </td>
                    <td className="num">
                      {r.actualThroughputIn != null ? `${formatInt(r.actualThroughputIn)} / ${formatInt(r.actualThroughputOut || 0)}` : <MissingCell reason={r.usageMissingReason} />}
                    </td>
                    <td className="num">
                      {r.usageMissing ? <MissingCell reason="无客户级用量样本" /> : `${formatInt(r.processed)} / ${r.hitRate != null ? formatPercent(r.hitRate) : '—'}`}
                    </td>
                    <td className="num">
                      <UsageBar rate={r.usageRateIn} label="输入" />
                      <UsageBar rate={r.usageRateOut} label="输出" />
                    </td>
                    <td className="num">
                      {r.usageMissing ? <MissingCell reason="无用量样本" /> : `${formatInt(r.excessTokens)} Token`}
                      {r.excessThroughputIn != null || r.excessThroughputOut != null ? (
                        <div className="an-cell-sub">峰值超额 {formatInt(r.excessThroughputIn ?? 0)} / {formatInt(r.excessThroughputOut ?? 0)} Token/s</div>
                      ) : null}
                    </td>
                    <td className="num">
                      {r.quality.successRate != null ? formatPercent(r.quality.successRate) : <MissingCell reason="无请求/无样本" />}
                      {' / '}
                      {r.quality.timeoutRate != null ? formatPercent(r.quality.timeoutRate) : '—'}
                      <div className="an-cell-sub">{r.quality.sampleNote}</div>
                    </td>
                    <td className="num">
                      {r.riskDurationSec > 0 ? <Badge tone="red">{formatDuration(r.riskDurationSec)}</Badge> : formatDuration(0)}
                      {r.riskWindows.length > 0 ? <div className="an-cell-sub">{r.riskWindows.length} 个风险时窗</div> : null}
                    </td>
                    <td className="num"><MissingCell reason={r.realtimeRiskNote} /></td>
                    <td>{r.coverageNote}{r.usageMissing ? <div className="an-cell-sub">缺测：{r.usageMissingReason}</div> : null}</td>
                    <td>
                      <button type="button" className="v4-link-btn" onClick={(e) => { e.stopPropagation(); setSelectedId(r.customerId); }} data-testid={`p28-view-${r.customerId}`}>
                        详情 →
                      </button>
                    </td>
                  </tr>
                ))}
                {data.rows.length === 0 ? (
                  <tr>
                    <td colSpan={12}><EmptyState title="当前筛选下无客户" description="调整客户/产品线筛选或时间范围。" /></td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </Panel>
      ) : null}

      {tab === 'risk' ? (
        <Panel
          title="保障风险时窗与受影响客户"
          description="有效台账保障缺口高于 0 的时段；多个事件交叠时间取并集；受影响客户列表不等于逐客户违约结论；实时风险缺口另列待评估。"
          padded={false}
        >
          {data.riskUnion.merged.length === 0 ? (
            <EmptyState title="当前窗口无保障缺口风险时窗" description="已保障能力未超过有效台账产能；实时可持续产能 R 待评估，不纳入零推导。" />
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="v4-table" data-testid="p28-risk-table">
                <thead>
                  <tr>
                    <th>风险时窗（并集）</th>
                    <th className="num">时长</th>
                    <th>产品线（并集）</th>
                    <th className="num">最大缺口（输入/输出）</th>
                    <th>受影响客户列表</th>
                    <th>说明</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {data.riskUnion.merged.map((m, idx) => (
                    <tr key={idx} data-testid={`p28-risk-union-${idx}`}>
                      <td>{shortTime(m.startIso)} – {shortTime(m.endIso)}</td>
                      <td className="num">{formatDuration(m.seconds)}</td>
                      <td>{m.productLineIds.join('、')}</td>
                      <td className="num">{formatInt(m.maxGap.in)} / {formatInt(m.maxGap.out)}</td>
                      <td>
                        {m.customerIds.map((id) => state.customers.find((c) => c.id === id)?.name || id).join('、') || '—'}
                        <div className="an-cell-sub">列表为受影响客户，不等于逐客户违约结论</div>
                      </td>
                      <td>多个事件交叠取并集；已确认预留、实际使用与实时风险分列；实时可持续产能 R 待评估</td>
                      <td>
                        <button type="button" className="v4-link-btn" onClick={() => goAnalytics('/production/ledger', { productLine: m.productLineIds[0], window: m.startIso })}>
                          P14 台账时窗 →
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div style={{ padding: '10px 12px' }}>
            <div className="an-cell-sub" style={{ marginBottom: 4 }}>原始风险事件（未并集，按产品线逐窗）</div>
            {data.riskUnion.entries.length === 0 ? (
              <MissingCell reason="无风险事件" />
            ) : (
              <table className="v4-table">
                <thead>
                  <tr>
                    <th>时窗</th>
                    <th>产品线</th>
                    <th className="num">缺口</th>
                    <th>受影响客户</th>
                  </tr>
                </thead>
                <tbody>
                  {data.riskUnion.entries.map((e, idx) => (
                    <tr key={idx}>
                      <td>{shortTime(e.startIso)} – {shortTime(e.endIso)}</td>
                      <td>{e.productLineId}</td>
                      <td className="num">{formatInt(e.gap.in)} / {formatInt(e.gap.out)}</td>
                      <td>{e.customerIds.map((id) => state.customers.find((c) => c.id === id)?.name || id).join('、') || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Panel>
      ) : null}

      {selected ? (
        <Panel
          title={`客户详情 · ${selected.code} ${selected.name}`}
          description={`${selected.type} · ${selected.status} · 已确认预留 / 实际使用 / 运行风险并列；无客户租金分摊或销售金额`}
          actions={<Badge tone={selected.riskDurationSec > 0 ? 'red' : 'green'}>确定风险时长 {formatDuration(selected.riskDurationSec)}</Badge>}
        >
          <div className="an-grid-2">
            <div>
              <dl className="an-kv">
                <dt>需求峰值与明细</dt>
                <dd>
                  {selected.demandDetail.length === 0 ? '无需求记录' : selected.demandDetail.map((d) => (
                    <div key={d.demandId}>
                      {d.demandId} · {d.mode === 'guaranteed' ? '保障' : '共享'} · {d.status} · 申请 {formatInt(d.requested.in)}/{formatInt(d.requested.out)} · 评估 {d.evaluated ? `${formatInt(d.evaluated.in)}/${formatInt(d.evaluated.out)}` : '—'} · {shortTime(d.startIso)}–{shortTime(d.endIso)}
                    </div>
                  ))}
                </dd>
                <dt>已确认预留</dt>
                <dd>
                  {selected.reservations.length === 0 ? '无' : selected.reservations.map((r) => (
                    <div key={r.id}>
                      {r.id} · {r.status} · {formatInt(r.guaranteed.in)}/{formatInt(r.guaranteed.out)} · {shortTime(r.startIso)}–{shortTime(r.endIso)} · {r.note || '—'}
                    </div>
                  ))}
                </dd>
                <dt>实际使用</dt>
                <dd>
                  {selected.usageMissing
                    ? `—（${selected.usageMissingReason}）`
                    : `吞吐 ${formatInt(selected.actualThroughputIn || 0)}/${formatInt(selected.actualThroughputOut || 0)} Token/s · 处理量 ${formatInt(selected.processed)}（输入 ${formatInt(selected.input)} / 命中 ${formatInt(selected.hit)} / 输出 ${formatInt(selected.output)}）· 命中率 ${selected.hitRate != null ? formatPercent(selected.hitRate) : '—'}`}
                </dd>
                <dt>保障使用率</dt>
                <dd>
                  输入 {selected.usageRateIn != null ? formatPercent(selected.usageRateIn) : '—'} · 输出 {selected.usageRateOut != null ? formatPercent(selected.usageRateOut) : '—'}
                  （Σ min(实际吞吐, 保障额) × 时长 ÷ Σ 保障额 × 时长）；超额流量 {formatInt(selected.excessTokens)} Token 单列
                </dd>
                <dt>运行风险</dt>
                <dd>
                  确定风险时长 {formatDuration(selected.riskDurationSec)}（有效台账缺口并集）
                  {selected.riskWindows.length > 0 ? `；时窗 ${selected.riskWindows.map((w) => `${shortTime(w.startIso)}–${shortTime(w.endIso)}（缺口 ${formatInt(w.gap.in)}/${formatInt(w.gap.out)}）`).join('、')}` : ''}
                  <div className="an-cell-sub">{selected.realtimeRiskNote}</div>
                </dd>
                <dt>基础网关提示</dt>
                <dd>{data.gatewayPriorityNote}</dd>
              </dl>
            </div>
            <div>
              <div className="an-card">
                <div className="an-card-head">
                  <strong>已确认预留 / 实际使用 / 运行风险（并列）</strong>
                  <StatusBadge status={selected.status} />
                </div>
                <table className="v4-table">
                  <thead>
                    <tr>
                      <th>维度</th>
                      <th className="num">已确认预留（当前）</th>
                      <th className="num">实际使用（窗口）</th>
                      <th className="num">确定风险时长</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>输入</td>
                      <td className="num">{formatInt(selected.guaranteedNow.in)} Token/s</td>
                      <td className="num">{selected.actualThroughputIn != null ? `${formatInt(selected.actualThroughputIn)} Token/s` : '—'}</td>
                      <td className="num">{formatDuration(selected.riskDurationSec)}</td>
                    </tr>
                    <tr>
                      <td>输出</td>
                      <td className="num">{formatInt(selected.guaranteedNow.out)} Token/s</td>
                      <td className="num">{selected.actualThroughputOut != null ? `${formatInt(selected.actualThroughputOut)} Token/s` : '—'}</td>
                      <td className="num">{formatDuration(selected.riskDurationSec)}</td>
                    </tr>
                    <tr>
                      <td>实时可持续产能风险</td>
                      <td className="num" colSpan={3}><MissingCell reason="实时可持续产能 R 待评估；不以未知作零推导" /></td>
                    </tr>
                  </tbody>
                </table>
                <div className="an-hint" style={{ marginTop: 8 }}>
                  质量：成功率 {selected.quality.successRate != null ? formatPercent(selected.quality.successRate) : '—'} · 超时率 {selected.quality.timeoutRate != null ? formatPercent(selected.quality.timeoutRate) : '—'} · 请求 {selected.quality.requests} · TTFT {selected.quality.ttftAvgMs != null ? `${Math.round(selected.quality.ttftAvgMs)} ms` : '—'} · TPOT {selected.quality.tpotAvgMs != null ? `${Math.round(selected.quality.tpotAvgMs)} ms` : '—'}
                  <div className="an-cell-sub">{selected.quality.sampleNote}</div>
                </div>
              </div>
              <div className="an-inline-actions" style={{ marginTop: 8 }}>
                <Btn size="sm" onClick={() => goAnalytics('/production/customers', { focus: selected.customerId })}>P12 客户管理 →</Btn>
                <Btn size="sm" variant="ghost" onClick={() => goAnalytics('/production/ledger', { productLine: productLineId || state.productLines[0]?.id || '', window: state.clock })}>P14 产能台账 →</Btn>
                <Btn size="sm" variant="ghost" onClick={() => goAnalytics('/monitoring/alerts')}>P23 告警中心 →</Btn>
              </div>
            </div>
          </div>
        </Panel>
      ) : null}

      <Panel title="口径与边界说明">
        <ul className="an-note-list">
          {data.notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
          <li>需求峰值取客户各需求记录中评估值（无评估取申请值）的最大值；共享需求只参与流量分析、不锁定预留。</li>
          <li>保障使用率按客户当前有效预留逐用量桶计算 min(实际吞吐, 保障额)；超额流量单列；无法区分来源时仅按用量桶估算。</li>
          <li>保障风险时长按已保障超过有效产能的时段并集统计（多个事件交叠取并集）；受影响客户列表不等于逐客户违约结论。</li>
          <li>基础网关无运行时客户优先调度提示；首期不推断调度优先级或商业 SLA 履约；无客户租金分摊或销售金额。</li>
        </ul>
      </Panel>
    </div>
  );
}