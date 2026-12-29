import { useMemo, useState } from 'react';
import { PageHeader, Panel, Metric, Badge, StatusBadge, Btn, EmptyState, Tabs } from '../../components/ui';
import { useV4Store } from '../../mock/store';
import {
  resolveMonitorWindow,
  productLineMonitorRows,
  productLineMonitorDetail,
} from '../../mock/ops';
import { formatDecimal, formatInt, formatPercent, fmtTime as formatTime } from '../../format';
import { RangeBar, MissingValue, useMonitoringRange, go, monoTime } from './shared';

export default function P21Page() {
  const state = useV4Store();
  const { range, setRange, query } = useMonitoringRange('15m');
  const resolved = useMemo(() => resolveMonitorWindow(state, range.kind, { startIso: range.startIso, endIso: range.endIso }), [state, range]);
  const startIso = resolved.startIso;
  const endIso = resolved.endIso;
  const rows = useMemo(() => productLineMonitorRows(state, startIso, endIso), [state, startIso, endIso]);
  const focusPl = query.get('productLine') || '';
  const [selectedId, setSelectedId] = useState(focusPl || rows[0]?.productLineId || '');
  const selected = rows.find((r) => r.productLineId === selectedId) || rows[0] || null;
  const detail = useMemo(
    () => (selected ? productLineMonitorDetail(state, selected.productLineId, startIso, endIso) : null),
    [state, selected, startIso, endIso],
  );
  const [tab, setTab] = useState<'ledger' | 'customers' | 'lines' | 'alerts'>('ledger');

  if (state.productLines.length === 0) {
    return (
      <div className="v4-page" data-testid="page-P21">
        <PageHeader title="产品线监控" subtitle="P21 · 生产监控" description="有效与实时可持续产能、负载、保障风险、客户流量与质量。" />
        <EmptyState
          title="当前场景尚无产品线"
          description="从零建厂场景需先建设生产线并在 P10 创建/接入产品线后查看监控。"
          action={<Btn variant="primary" onClick={() => go('/production/products')}>前往产品线</Btn>}
        />
      </div>
    );
  }

  const totalEffective = rows.reduce((acc, r) => ({ in: acc.in + r.effective.in, out: acc.out + r.effective.out }), { in: 0, out: 0 });
  const totalGuaranteed = rows.reduce((acc, r) => ({ in: acc.in + r.guaranteed.in, out: acc.out + r.guaranteed.out }), { in: 0, out: 0 });
  const totalGap = rows.reduce((acc, r) => ({ in: acc.in + r.gap.in, out: acc.out + r.gap.out }), { in: 0, out: 0 });
  const affectedCustomers = Array.from(new Set(rows.flatMap((r) => r.riskWindows.flatMap((w) => w.customerIds))));
  const abnormalCount = rows.filter((r) => r.abnormal).length;
  const evaluatedCount = rows.filter((r) => r.realtime != null).length;

  return (
    <div className="v4-page" data-testid="page-P21">
      <PageHeader
        title="产品线监控"
        subtitle={`P21 · 生产监控 · ${state.factory?.name || '—'}`}
        description="有效与实时可持续产能、负载、保障风险、客户流量与质量；实时可持续产能 R 待评估，禁止用未知作零推导全厂。"
        actions={
          <>
            <Badge tone="blue" dot>实时快照 {formatTime(state.clock)}</Badge>
            <Badge tone={abnormalCount > 0 ? 'red' : 'green'}>异常产品线 {abnormalCount} / {rows.length}</Badge>
          </>
        }
      />
      <RangeBar range={range} onChange={setRange} resolved={resolved} clockIso={state.clock} />

      <div className="ma-warn" data-testid="p21-realtime-note">
        实时可持续产能 <strong>R 待评估</strong>：已评估 {evaluatedCount} / {rows.length} 条产品线，覆盖不全，禁止以未知项作零推导全厂风险。实时负载率（实际吞吐 ÷ R）与实时风险缺口均显示“待评估”；以下有效台账（基于标准有效产能 E）与保障缺口单独列示。
        {affectedCustomers.length > 0 ? ` 当前受影响客户（按时窗并集）：${affectedCustomers.map((id) => state.customers.find((c) => c.id === id)?.name || id).join('、')}；受影响客户列表不等于逐客户违约结论。` : ''}
      </div>

      <div className="v4-metric-grid">
        <Metric label="全厂有效产能 E" value={`${formatInt(totalEffective.in)} / ${formatInt(totalEffective.out)}`} unit="Token/s" tone="blue" sub={`实时可持续产能 R：待评估（${evaluatedCount}/${rows.length} 已评估，部分汇总）`} hint={`快照 ${formatTime(state.clock)}`} />
        <Metric label="已保障 G（当前）" value={`${formatInt(totalGuaranteed.in)} / ${formatInt(totalGuaranteed.out)}`} unit="Token/s" sub="按当前时刻生效保障汇总，不含未确认需求" />
        <Metric label="有效台账保障缺口" value={`${formatInt(totalGap.in)} / ${formatInt(totalGap.out)}`} unit="Token/s" tone={totalGap.in + totalGap.out > 0 ? 'red' : 'green'} sub="逐产品线分别计算后汇总，不以其他产品线余额抵消；实时风险缺口另列待评估" />
        <Metric label="异常产品线 / 风险时窗" value={`${abnormalCount} / ${rows.reduce((a, r) => a + r.riskWindows.length, 0)}`} unit="条/窗" tone={abnormalCount > 0 ? 'amber' : 'green'} sub={abnormalCount > 0 ? rows.filter((r) => r.abnormal).map((r) => r.code).join('、') : '当前无明显异常'} />
      </div>

      <Panel title="产品线监控列表" description="有效产能、保障缺口与实时能力分列；点击进入台账时窗、客户流量或产线故障明细。" padded={false}>
        <div style={{ overflowX: 'auto' }}>
          <table className="v4-table" data-testid="p21-product-table">
            <thead>
              <tr>
                <th>产品线</th>
                <th>状态 / 健康</th>
                <th className="num">标准 / 有效产能</th>
                <th>实时可持续产能 R</th>
                <th className="num">实际吞吐</th>
                <th className="num">有效产能利用率（输入/输出）</th>
                <th>实时负载率</th>
                <th className="num">保障 / 剩余</th>
                <th className="num">保障缺口（有效台账）</th>
                <th className="num">待满足需求 / 需求缺口</th>
                <th>实时风险缺口</th>
                <th>保障风险时窗</th>
                <th>客户流量</th>
                <th>质量</th>
                <th>异常原因</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={r.productLineId}
                  className={`ma-row-clickable ${selected?.productLineId === r.productLineId ? 'ma-row-focus' : ''}`.trim()}
                  onClick={() => setSelectedId(r.productLineId)}
                  data-testid={`p21-product-row-${r.productLineId}`}
                >
                  <td><span className="ma-cell-main">{r.code}</span><div className="ma-cell-sub">{r.name}</div></td>
                  <td><StatusBadge status={r.status} /><StatusBadge status={r.health} /></td>
                  <td className="num">
                    {formatInt(r.standard.in)} / {formatInt(r.standard.out)}
                    <div className="ma-cell-sub">有效 {formatInt(r.effective.in)} / {formatInt(r.effective.out)}</div>
                  </td>
                  <td><Badge tone="amber">待评估</Badge><div className="ma-cell-sub">未以未知作零推导</div></td>
                  <td className="num">
                    {r.actualThroughputIn != null ? `${formatInt(r.actualThroughputIn)} / ${formatInt(r.actualThroughputOut || 0)}` : <MissingValue reason="窗口内无用量样本" />}
                  </td>
                  <td className="num">
                    {r.utilizationEffectiveIn != null ? (
                      <>
                        <span className={r.utilizationEffectiveIn > 1 ? 'ma-cell-main' : ''}>{formatPercent(r.utilizationEffectiveIn)}</span> /{' '}
                        <span className={r.utilizationEffectiveOut != null && r.utilizationEffectiveOut > 1 ? 'ma-cell-main' : ''}>{formatPercent(r.utilizationEffectiveOut)}</span>
                        {(r.utilizationEffectiveIn > 1 || (r.utilizationEffectiveOut != null && r.utilizationEffectiveOut > 1)) ? <div className="ma-cell-sub">保留实际值 &gt;100%，请检查场景/基线</div> : null}
                      </>
                    ) : (
                      <MissingValue reason="无用量样本或有效产能为零" />
                    )}
                  </td>
                  <td><MissingValue reason="R 待评估，实时负载率不可计算" /></td>
                  <td className="num">{formatInt(r.guaranteed.in)} / {formatInt(r.guaranteed.out)}<div className="ma-cell-sub">剩余 {formatInt(r.remaining.in)} / {formatInt(r.remaining.out)}</div></td>
                  <td className="num" data-testid={`p21-gap-${r.productLineId}`}>
                    {formatInt(r.gap.in)} / {formatInt(r.gap.out)}
                    {r.gap.in + r.gap.out > 0 ? <div className="ma-cell-sub"><Badge tone="red">保障缺口</Badge></div> : null}
                  </td>
                  <td className="num">
                    {formatInt(r.pendingDemand.in)} / {formatInt(r.pendingDemand.out)}
                    <div className="ma-cell-sub">缺口 {formatInt(r.demandGap.in)} / {formatInt(r.demandGap.out)}</div>
                  </td>
                  <td><MissingValue reason="实时可持续产能 R 待评估" /><div className="ma-cell-sub">有效台账缺口见左列，分列</div></td>
                  <td>
                    {r.riskWindows.length === 0 ? (
                      <Badge tone="green">无</Badge>
                    ) : (
                      r.riskWindows.slice(0, 2).map((w, idx) => (
                        <div key={idx}>
                          <Badge tone="red">{monoTime(w.startIso)}–{monoTime(w.endIso)}</Badge>
                          <div className="ma-cell-sub">缺口 {formatInt(w.gap.in)}/{formatInt(w.gap.out)} · 客户 {w.customerIds.join('、') || '—'}</div>
                        </div>
                      ))
                    )}
                    {r.riskWindows.length > 2 ? <div className="ma-cell-sub">共 {r.riskWindows.length} 个风险时窗</div> : null}
                  </td>
                  <td>
                    {r.customers.length === 0 ? <span className="v4-muted">无</span> : r.customers.map((c) => (
                      <div key={c.customerId}>
                        {c.name}：{c.missing ? <MissingValue reason="无用量样本" /> : `${formatInt(c.throughputIn)} / ${formatInt(c.throughputOut)} Token/s`}
                      </div>
                    ))}
                  </td>
                  <td>
                    命中率 {r.hitRate != null ? formatPercent(r.hitRate) : <MissingValue reason="无输入样本" />}
                    <div className="ma-cell-sub">成功率 {r.successRate != null ? formatPercent(r.successRate) : '—'}</div>
                  </td>
                  <td>{r.abnormal ? <Badge tone="red">{r.abnormalReason}</Badge> : <span className="v4-muted">正常</span>}</td>
                  <td>
                    <button type="button" className="v4-link-btn" onClick={(e) => { e.stopPropagation(); setSelectedId(r.productLineId); }}>
                      下钻 →
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {selected && detail ? (
        <Panel
          title={`产品线详情 · ${selected.code} ${selected.name}`}
          description={`${selected.realtimeNote}；${selected.abnormal ? selected.abnormalReason : '运行正常'}${selected.riskWindows.length ? `；风险时窗 ${selected.riskWindows.length} 个` : '；有效台账保障缺口为 0'}`}
          actions={
            <Tabs
              items={[
                { key: 'ledger', label: '保障风险与台账时窗', count: detail.ledgerWindows.length },
                { key: 'customers', label: '客户流量', count: selected.customers.length },
                { key: 'lines', label: '关联产线', count: selected.lines.length },
                { key: 'alerts', label: '关联告警', count: detail.alerts.length },
              ]}
              value={tab}
              onChange={(k) => setTab(k as typeof tab)}
            />
          }
        >
          {selected.gap.in + selected.gap.out > 0 ? (
            <div className="ma-danger" data-testid="p21-gap-banner">
              有效台账保障缺口 <strong>{formatInt(selected.gap.in)} / {formatInt(selected.gap.out)} Token/s</strong>：有效产能 {formatInt(selected.effective.in)} / {formatInt(selected.effective.out)}，已保障 {formatInt(selected.guaranteed.in)} / {formatInt(selected.guaranteed.out)}；受影响客户 {detail.affectedCustomerIds.map((id) => state.customers.find((c) => c.id === id)?.name || id).join('、') || '—'}（列表不等于逐客户违约结论）。
              <div className="ma-inline-actions" style={{ marginTop: 6 }}>
                <Btn size="sm" variant="primary" onClick={() => go('/production/ledger', { productLine: selected.productLineId, window: selected.riskWindows[0]?.startIso || state.clock })} data-testid="p21-goto-ledger">
                  进入受影响保障时窗（P14 台账）→
                </Btn>
              </div>
            </div>
          ) : (
            <div className="ma-hint" data-testid="p21-gap-clear">
              有效台账保障缺口为 0 / 0（{selected.riskWindows.length === 0 ? '故障恢复复验后已清除' : '仍存在其他风险时窗待核查'}）。
            </div>
          )}
          <div className="ma-warn">
            实时风险缺口：<strong>待评估</strong>（{selected.realtimeGapNote}）。实时可持续产能 R 未建模，不以 R 未知作零推导；有效台账缺口与实时风险缺口分列。
          </div>

          {tab === 'ledger' ? (
            <div>
              <table className="v4-table" data-testid="p21-ledger-table">
                <thead>
                  <tr>
                    <th>时窗</th>
                    <th className="num">标准产能</th>
                    <th className="num">有效产能 E</th>
                    <th className="num">已保障 G</th>
                    <th className="num">剩余 max(E-G,0)</th>
                    <th className="num">保障缺口 max(G-E,0)</th>
                    <th className="num">待满足需求 D</th>
                    <th className="num">新增需求缺口</th>
                    <th>受影响客户</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.ledgerWindows.map((w) => {
                    const hasGap = w.gap.in + w.gap.out > 0;
                    return (
                      <tr key={`${w.startIso}-${w.endIso}`} className={hasGap ? 'ma-row-focus' : ''}>
                        <td>{monoTime(w.startIso)} – {monoTime(w.endIso)}</td>
                        <td className="num">{formatInt(w.standard.in)} / {formatInt(w.standard.out)}</td>
                        <td className="num">{formatInt(w.effective.in)} / {formatInt(w.effective.out)}</td>
                        <td className="num">{formatInt(w.guaranteed.in)} / {formatInt(w.guaranteed.out)}</td>
                        <td className="num">{formatInt(w.remaining.in)} / {formatInt(w.remaining.out)}</td>
                        <td className="num">{hasGap ? <Badge tone="red">{formatInt(w.gap.in)} / {formatInt(w.gap.out)}</Badge> : '0 / 0'}</td>
                        <td className="num">{formatInt(w.pendingDemand.in)} / {formatInt(w.pendingDemand.out)}</td>
                        <td className="num">{formatInt(w.demandGap.in)} / {formatInt(w.demandGap.out)}</td>
                        <td>{w.customers.map((c) => c.name).join('、') || '—'}</td>
                        <td>
                          <button type="button" className="v4-link-btn" onClick={() => go('/production/ledger', { productLine: selected.productLineId, window: w.startIso })}>
                            P14 台账 →
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="ma-hint">{selected.realtimeGapNote}</div>
            </div>
          ) : null}

          {tab === 'customers' ? (
            <div>
              <table className="v4-table" data-testid="p21-customer-table">
                <thead>
                  <tr>
                    <th>客户</th>
                    <th className="num">保障额</th>
                    <th className="num">实际吞吐（窗口）</th>
                    <th className="num">处理量</th>
                    <th>用量覆盖</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.customers.map((c) => (
                    <tr key={c.customerId}>
                      <td>{c.name}<div className="ma-cell-sub">{c.customerId}</div></td>
                      <td className="num">{formatInt(c.guaranteed.in)} / {formatInt(c.guaranteed.out)}</td>
                      <td className="num">{c.missing ? <MissingValue reason="窗口内无该客户用量桶" /> : `${formatInt(c.throughputIn)} / ${formatInt(c.throughputOut)}`}</td>
                      <td className="num">{c.missing ? <MissingValue reason="无用量桶" /> : formatInt(c.processed)}</td>
                      <td>{c.missing ? '无客户级用量样本（历史日仅工厂汇总，不回填）' : `窗口内用量桶折合`}</td>
                    </tr>
                  ))}
                  {selected.customers.length === 0 ? (
                    <tr><td colSpan={5}><MissingValue reason="该产品线暂无客户流量或保障记录" /></td></tr>
                  ) : null}
                </tbody>
              </table>
              <div className="ma-detail-box">
                <strong>保障记录（含未来/历史状态）</strong>
                <table className="v4-table" style={{ marginTop: 6 }}>
                  <thead>
                    <tr>
                      <th>保障 ID</th>
                      <th>客户</th>
                      <th className="num">保障额</th>
                      <th>时段</th>
                      <th>状态</th>
                      <th>备注</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.customersAll.map((c) => (
                      <tr key={c.reservationId}>
                        <td>{c.reservationId}</td>
                        <td>{c.name}</td>
                        <td className="num">{formatInt(c.guaranteed.in)} / {formatInt(c.guaranteed.out)}</td>
                        <td>{monoTime(c.startIso)} – {monoTime(c.endIso)}</td>
                        <td><StatusBadge status={c.status} /></td>
                        <td>{c.note || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {tab === 'lines' ? (
            <table className="v4-table" data-testid="p21-line-table">
              <thead>
                <tr>
                  <th>生产线</th>
                  <th>健康</th>
                  <th className="num">标准产能</th>
                  <th className="num">有效产能</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {selected.lines.map((l) => (
                  <tr key={l.lineId} className={l.faulted ? 'ma-row-focus' : ''}>
                    <td><span className="ma-cell-main">{l.code}</span><div className="ma-cell-sub">{l.name}</div></td>
                    <td><StatusBadge status={l.healthy ? '健康' : '故障'} /></td>
                    <td className="num">{formatInt(l.standard.in)} / {formatInt(l.standard.out)}</td>
                    <td className="num">{formatInt(l.effective.in)} / {formatInt(l.effective.out)}</td>
                    <td>
                      {l.faulted ? <Badge tone="red">故障影响</Badge> : null}
                      {l.paused ? <Badge tone="amber">暂停/停产</Badge> : null}
                      {l.preheating ? <Badge tone="amber">扩容预热</Badge> : null}
                      {!l.faulted && !l.paused && !l.preheating ? <Badge tone="green">生产中</Badge> : null}
                    </td>
                    <td>
                      <div className="ma-inline-actions">
                        <button type="button" className="v4-link-btn" onClick={() => go('/monitoring/lines', { line: l.lineId, mrange: range.kind })}>P20 产线监控 →</button>
                        <button type="button" className="v4-link-btn" onClick={() => go('/production/lines', { focus: l.lineId })}>P11 生产线 →</button>
                        {l.faulted ? <button type="button" className="v4-link-btn" onClick={() => go('/monitoring/compute', { node: state.productionLines.find((x) => x.id === l.lineId)?.nodeIds[0], mrange: range.kind })}>P18 设备定位 →</button> : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}

          {tab === 'alerts' ? (
            detail.alerts.length === 0 ? (
              <EmptyState title="暂无关联告警" description="该产品线及关联产线当前无告警记录。" />
            ) : (
              <table className="v4-table">
                <thead>
                  <tr>
                    <th>告警</th>
                    <th>等级</th>
                    <th>状态</th>
                    <th>开始</th>
                    <th>次数</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.alerts.map((a) => (
                    <tr key={a.id}>
                      <td>{a.title}<div className="ma-cell-sub">{a.id}</div></td>
                      <td><Badge tone={a.level === '紧急' || a.level === '严重' ? 'red' : 'amber'}>{a.level}</Badge></td>
                      <td><StatusBadge status={a.status} /></td>
                      <td>{monoTime(a.startedAt)}</td>
                      <td className="num">{a.count}</td>
                      <td>
                        <button type="button" className="v4-link-btn" onClick={() => go('/monitoring/alerts', { focus: a.id })}>
                          P23 告警详情 →
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          ) : null}
        </Panel>
      ) : null}
    </div>
  );
}