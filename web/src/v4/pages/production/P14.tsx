import { useMemo, useState } from 'react';
import { PageHeader, Panel, Btn, Tabs, Badge, StatusBadge, EmptyState, Field, Modal } from '../../components/ui';
import { productionActions, productionSelectors } from '../../mock/production';
import { beijingParts, dayEndIso, dayStartIso, hourStartIso, addHours, parseTime } from '../../mock/time';
import { navigate, withQuery } from '../../router';
import { fmtClock, fmtMonthDayTime, formatInt, formatMoney, formatPercent, formatVec } from '../../format';
import {
  canWrite,
  KV,
  KVGrid,
  Muted,
  NoticeBanner,
  RiskBadge,
  useActionNotice,
  usePageState,
  useQuery,
  VecInline,
} from './shared';
import './prod.css';

function toLocalInput(iso: string): string {
  const p = beijingParts(iso);
  return `${p.dateStr}T${p.timeStr}`;
}
function fromLocalInput(v: string): string | null {
  if (!v.trim()) return null;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(v.trim());
  if (!m) return null;
  return `${m[1]}T${m[2]}:00+08:00`;
}

export default function P14Page() {
  const { state, role } = usePageState();
  const query = useQuery();
  const writable = canWrite(role);
  const { notice, setNotice, clear, run } = useActionNotice();
  const defaultPL = query.get('productLine') || state.productLines[0]?.id || '';
  const [productLineId, setProductLineId] = useState(defaultPL);
  const winParam = query.get('window') || '';
  const initialFrom = query.get('from') || winParam || hourStartIso(state.clock);
  const initialTo = query.get('to') || (winParam ? addHours(winParam, 1) : dayEndIso(state.clock));
  const [fromVal, setFromVal] = useState(toLocalInput(initialFrom));
  const [toVal, setToVal] = useState(toLocalInput(initialTo));
  const [tab, setTab] = useState('lines');
  const [releaseTarget, setReleaseTarget] = useState<string | null>(null);
  const [releaseReason, setReleaseReason] = useState('');
  const [expandedBasis, setExpandedBasis] = useState(false);

  const fromIso = fromLocalInput(fromVal) || hourStartIso(state.clock);
  const toIso = fromLocalInput(toVal) || dayEndIso(state.clock);
  const validRange = (() => {
    try {
      return parseTime(toIso) > parseTime(fromIso);
    } catch {
      return false;
    }
  })();

  const detail = useMemo(
    () => (productLineId && validRange ? productionSelectors.ledgerDetail(state, productLineId, fromIso, toIso) : null),
    [state, productLineId, fromIso, toIso, validRange],
  );
  const plant = useMemo(() => (validRange ? productionSelectors.plantLedgerOverview(state, fromIso, toIso) : null), [state, fromIso, toIso, validRange]);
  const reservations = useMemo(
    () => productionSelectors.reservationViews(state, productLineId ? { productLineId } : undefined),
    [state, productLineId],
  );
  const releaseView = releaseTarget ? reservations.find((r) => r.id === releaseTarget) || null : null;

  const applyPreset = (kind: 'hour' | 'today' | 'c02' | 'full') => {
    const p = beijingParts(state.clock);
    if (kind === 'hour') {
      setFromVal(toLocalInput(hourStartIso(state.clock)));
      setToVal(toLocalInput(addHours(hourStartIso(state.clock), 1)));
    } else if (kind === 'today') {
      setFromVal(toLocalInput(hourStartIso(state.clock)));
      setToVal(toLocalInput(dayEndIso(state.clock)));
    } else if (kind === 'c02') {
      setFromVal(`${p.dateStr}T08:00`);
      setToVal(`${p.dateStr}T19:00`);
    } else {
      setFromVal(`${p.dateStr}T08:00`);
      setToVal(toLocalInput(dayEndIso(state.clock)));
    }
  };

  const doRelease = () => {
    if (!releaseTarget) return;
    const r = run(() => productionActions.releaseReservation(releaseTarget, { reason: releaseReason.trim() }), (res) => `保障 ${res.id} 已释放未来时段（原因：${releaseReason.trim()}）；历史时段保留`);
    if (r) {
      setReleaseTarget(null);
      setReleaseReason('');
    }
  };

  return (
    <div className="v4-page" data-testid="page-P14">
      <PageHeader
        title="产能台账"
        subtitle="P14 · 生产管理"
        description="按产品线与时间窗逐窗计算有效、已保障、剩余、待满足需求、新增/保障缺口与共享参考；左闭右开、跨午夜拆段、相邻窗口不冲突；不同时段速率不相加；未知与零分开（实时可持续产能 R 待评估）。"
        actions={
          <div className="v4-row">
            <Btn onClick={() => navigate(withQuery('/production/demands', { productLine: productLineId || undefined }))}>需求（P13）</Btn>
            {writable ? <Badge tone="green">可释放未来保障</Badge> : <Badge tone="gray">查看者只读</Badge>}
          </div>
        }
      />
      <NoticeBanner notice={notice} onClose={clear} />

      {state.productLines.length === 0 ? (
        <Panel title="暂无产品线">
          <EmptyState
            title="产能台账为空"
            description="请先在 P10 创建产品线并接入健康生产线，发布调度策略并启用后，台账按有效产能逐窗计算。"
            action={<Btn variant="primary" onClick={() => navigate('/production/products')}>前往产品线（P10）</Btn>}
          />
        </Panel>
      ) : (
        <>
          <Panel title="选择产品线与时间窗">
            <div className="v4-form-inline">
              <Field label="产品线">
                <select
                  className="v4-select"
                  value={productLineId}
                  onChange={(e) => {
                    setProductLineId(e.target.value);
                    navigate(withQuery('/production/ledger', { productLine: e.target.value, from: fromIso, to: toIso }), { replace: true });
                  }}
                  data-testid="p14-productline"
                >
                  {state.productLines.map((p) => (
                    <option key={p.id} value={p.id}>{p.code} {p.name}（{p.status}）</option>
                  ))}
                </select>
              </Field>
              <Field label="开始时间（含，北京时间）">
                <input className="v4-input" type="datetime-local" value={fromVal} onChange={(e) => setFromVal(e.target.value)} data-testid="p14-from" />
              </Field>
              <Field label="结束时间（不含）">
                <input className="v4-input" type="datetime-local" value={toVal} onChange={(e) => setToVal(e.target.value)} data-testid="p14-to" />
              </Field>
              <div className="v4-row">
                <Btn size="sm" onClick={() => applyPreset('hour')}>当前小时</Btn>
                <Btn size="sm" onClick={() => applyPreset('today')}>当前至今日结束</Btn>
                <Btn size="sm" onClick={() => applyPreset('c02')}>08:00–19:00</Btn>
                <Btn size="sm" onClick={() => applyPreset('full')}>08:00–24:00</Btn>
              </div>
            </div>
            <div className="v4-muted v4-small" style={{ marginTop: 6 }}>
              时间窗为左闭右开 [from, to)；查询参数支持 productLine / from / to / window（点击风险下钻自动定位）。
              {!validRange ? <span className="v4-err-text"> 结束时间必须晚于开始时间。</span> : null}
            </div>
          </Panel>

          {detail && detail.windows.length === 0 ? (
            <Panel title="时间窗无效或不覆盖任何切分点">
              <div className="v4-subtle-box">{detail.note}</div>
            </Panel>
          ) : null}

          {detail && detail.windows.length > 0 ? (
            <>
              <Panel title={`台账总览 · ${detail.productLine?.code || productLineId} ${detail.productLine?.name || ''}`} description="顶部按输入 / 输出分别展示有效 E、已保障 G、剩余 max(E−G,0)、缺口（保障缺口 max(G−E,0) / 新增需求缺口 max(D−剩余,0)）。参考窗口为时钟所在窗口或首个窗口。">
                <div className="v4-form-grid cols-4">
                  <SummaryCard
                    label="有效产能 E"
                    inputVal={detail.summary.effective.in}
                    outputVal={detail.summary.effective.out}
                    sub={`标准 ${formatVec(detail.summary.effective, false)}（有效按当前健康/验收/关联）`}
                    testId="p14-summary-effective"
                  />
                  <SummaryCard
                    label="已保障 G"
                    inputVal={detail.summary.guaranteed.in}
                    outputVal={detail.summary.guaranteed.out}
                    sub={`已确认客户保障净值 · 参考窗口 ${fmtMonthDayTime(detail.summary.atIso)}`}
                    testId="p14-summary-guaranteed"
                  />
                  <SummaryCard
                    label="剩余共享能力 max(E−G,0)"
                    inputVal={detail.summary.remaining.in}
                    outputVal={detail.summary.remaining.out}
                    sub="不得再加上未用保障额度；共享需求不扣减"
                    tone={detail.summary.remaining.in + detail.summary.remaining.out === 0 ? 'amber' : 'green'}
                    testId="p14-summary-remaining"
                  />
                  <SummaryCard
                    label="缺口：保障缺口 max(G−E,0) / 新增需求缺口"
                    inputVal={detail.summary.gap.in}
                    outputVal={detail.summary.gap.out}
                    sub={`新增需求缺口 ${formatVec(detail.summary.demandGap, false)} · 待满足 D ${formatVec(detail.summary.pendingDemand, false)}`}
                    tone={detail.summary.gap.in + detail.summary.gap.out > 0 ? 'red' : detail.summary.demandGap.in + detail.summary.demandGap.out > 0 ? 'amber' : 'green'}
                    testId="p14-summary-gap"
                  />
                </div>
                <KVGrid cols={4}>
                  <KV label="实时可持续产能 R / 实时风险缺口">
                    <span className="v4-muted">待评估</span>
                    <div className="v4-muted v4-small">{detail.summary.realtimeNote}</div>
                  </KV>
                  <KV label="共享需求参考（不扣减、不锁定）"><VecInline v={detail.summary.sharedRef} /> Token/s</KV>
                  <KV label="最小余量实际时刻">
                    {detail.minRemainingAt ? (
                      <>
                        [{fmtMonthDayTime(detail.minRemainingAt.startIso)}, {fmtMonthDayTime(detail.minRemainingAt.endIso)}) · <VecInline v={detail.minRemainingAt.remaining} />
                      </>
                    ) : (
                      '—'
                    )}
                  </KV>
                  <KV label="最大缺口实际时刻（保障 / 需求）">
                    {detail.maxGapAt && (detail.maxGapAt.gap.in + detail.maxGapAt.gap.out > 0) ? (
                      <div>
                        保障缺口 [{fmtMonthDayTime(detail.maxGapAt.startIso)}, {fmtMonthDayTime(detail.maxGapAt.endIso)}) · <VecInline v={detail.maxGapAt.gap} />
                      </div>
                    ) : (
                      <div>保障缺口 0</div>
                    )}
                    {detail.maxDemandGapAt && (detail.maxDemandGapAt.gap.in + detail.maxDemandGapAt.gap.out > 0) ? (
                      <div>
                        需求缺口 [{fmtMonthDayTime(detail.maxDemandGapAt.startIso)}, {fmtMonthDayTime(detail.maxDemandGapAt.endIso)}) · <VecInline v={detail.maxDemandGapAt.gap} />
                      </div>
                    ) : (
                      <div>需求缺口 0</div>
                    )}
                  </KV>
                </KVGrid>
              </Panel>

              <Panel title="产能台账明细" padded={false}>
                <div style={{ padding: '8px 14px 0' }}>
                  <Tabs
                    value={tab}
                    onChange={setTab}
                    items={[
                      { key: 'lines', label: '产线明细', count: detail.windows.length },
                      { key: 'customers', label: '客户保障', count: reservations.length },
                      { key: 'trends', label: '变化趋势', count: detail.windows.length },
                    ]}
                  />
                </div>

                {tab === 'lines' ? (
                  <div style={{ padding: '0 14px 14px' }} data-testid="p14-tab-lines">
                    <div className="v4-table-wrap">
                      <table className="v4-table" data-testid="p14-windows">
                        <thead>
                          <tr>
                            <th className="th-left">窗口（左闭右开）</th>
                            <th>有效 E（入/出）</th>
                            <th>已保障 G（入/出）</th>
                            <th>剩余（入/出）</th>
                            <th>待满足 D</th>
                            <th>新增需求缺口</th>
                            <th>保障缺口</th>
                            <th>实时风险缺口</th>
                            <th>共享参考</th>
                            <th className="th-left">风险 / 受影响客户</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.windows.map((w) => {
                            const isMin = detail.minRemainingAt && detail.minRemainingAt.startIso === w.startIso;
                            const isMaxGap = detail.maxGapAt && detail.maxGapAt.startIso === w.startIso && (w.gap.in + w.gap.out > 0);
                            const isMaxDemand = detail.maxDemandGapAt && detail.maxDemandGapAt.startIso === w.startIso && (w.demandGap.in + w.demandGap.out > 0);
                            return (
                              <tr key={w.startIso}>
                                <td className="td-left">
                                  <strong>[{fmtMonthDayTime(w.startIso)}, {fmtMonthDayTime(w.endIso)})</strong>
                                  <div className="v4-chip-row" style={{ marginTop: 2 }}>
                                    {isMin ? <span className="v4-chip is-on">最小余量时刻</span> : null}
                                    {isMaxGap ? <span className="v4-chip" style={{ background: 'var(--v4-red-weak)', color: '#a52a2a' }}>最大保障缺口时刻</span> : null}
                                    {isMaxDemand ? <span className="v4-chip" style={{ background: 'var(--v4-amber-weak)', color: '#7a5300' }}>最大需求缺口时刻</span> : null}
                                  </div>
                                </td>
                                <td className="num"><VecInline v={w.effective} /></td>
                                <td className="num"><VecInline v={w.guaranteed} /></td>
                                <td className="num"><VecInline v={w.remaining} /></td>
                                <td className="num"><VecInline v={w.pendingDemand} /></td>
                                <td className="num">{w.demandGap.in + w.demandGap.out > 0 ? <span className="v4-err-text"><VecInline v={w.demandGap} /></span> : <VecInline v={w.demandGap} />}</td>
                                <td className="num">{w.gap.in + w.gap.out > 0 ? <span className="v4-err-text"><VecInline v={w.gap} /></span> : <VecInline v={w.gap} />}</td>
                                <td className="num"><span className="v4-muted" title={w.realtimeNote}>待评估</span></td>
                                <td className="num"><VecInline v={w.sharedRef} /></td>
                                <td className="td-left wrap">
                                  {w.risk === '正常' ? (
                                    <Badge tone="green">正常</Badge>
                                  ) : (
                                    <>
                                      <RiskBadge label={w.risk} />
                                      {w.customers.length > 0 ? <div className="v4-small">保障客户：{w.customers.map((c) => `${c.name}(${formatVec(c.guaranteed, false)})`).join('、')}</div> : null}
                                      {w.pendingCustomers.length > 0 ? <div className="v4-small">待满足客户：{w.pendingCustomers.map((c) => c.name).join('、')}</div> : null}
                                    </>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <div className="v4-row" style={{ marginTop: 8 }}>
                      <Btn size="sm" onClick={() => setExpandedBasis(!expandedBasis)} data-testid="p14-toggle-basis">
                        {expandedBasis ? '收起逐窗计算依据' : '展开逐窗计算依据'}
                      </Btn>
                      <span className="v4-muted v4-small">{detail.note}</span>
                    </div>
                    {expandedBasis ? (
                      <div className="v4-table-wrap" style={{ marginTop: 8 }} data-testid="p14-basis">
                        <table className="v4-table">
                          <thead>
                            <tr>
                              <th className="th-left">窗口</th>
                              <th className="th-left">E 产线依据</th>
                              <th className="th-left">G 保障依据</th>
                              <th className="th-left">D 待满足 / 新增缺口依据</th>
                              <th className="th-left">共享参考</th>
                              <th className="th-left">实时风险</th>
                            </tr>
                          </thead>
                          <tbody>
                            {detail.windows.map((w) => (
                              <tr key={w.startIso}>
                                <td className="td-left">[{fmtMonthDayTime(w.startIso)}, {fmtMonthDayTime(w.endIso)})</td>
                                <td className="td-left wrap">{w.basis.effective}</td>
                                <td className="td-left wrap">{w.basis.guaranteed}</td>
                                <td className="td-left wrap">{w.basis.pending}</td>
                                <td className="td-left wrap">{w.basis.shared}</td>
                                <td className="td-left wrap">{w.realtimeNote}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : null}
                    {detail.risks.length > 0 ? (
                      <div className="v4-warn-box" style={{ marginTop: 8 }} data-testid="p14-risks">
                        <strong>风险与受影响客户（{detail.risks.length} 个窗口）：</strong>
                        {detail.risks.map((r, i) => (
                          <div key={i}>
                            [{fmtMonthDayTime(r.startIso)}, {fmtMonthDayTime(r.endIso)}) · {r.note} · 受影响：{r.affectedCustomers.join('、') || '—'}
                          </div>
                        ))}
                        {detail.affectedCustomers.length > 0 ? (
                          <div className="v4-small" style={{ marginTop: 4 }}>
                            受影响客户列表（不等于逐客户违约结论）：
                            {Array.from(new Map(detail.affectedCustomers.map((c) => [c.customerId, c.name])).values()).join('、')}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {tab === 'customers' ? (
                  <div style={{ padding: '0 14px 14px' }} data-testid="p14-tab-customers">
                    {reservations.length === 0 ? (
                      <div className="v4-subtle-box">该产品线暂无保障记录。</div>
                    ) : (
                      <div className="v4-table-wrap">
                        <table className="v4-table">
                          <thead>
                            <tr>
                              <th className="th-left">保障记录</th>
                              <th className="th-left">客户 / 需求</th>
                              <th>保障（输入 / 输出）</th>
                              <th className="th-left">时段（左闭右开）</th>
                              <th>状态（按当前时钟）</th>
                              <th className="th-left">供给依据 / 版本</th>
                              <th>操作（变更 / 释放）</th>
                            </tr>
                          </thead>
                          <tbody>
                            {reservations.map((r) => (
                              <tr key={r.id}>
                                <td className="td-left"><strong>{r.id}</strong></td>
                                <td className="td-left">
                                  {r.customerCode} {r.customerName}
                                  <div className="v4-muted v4-small">需求 {r.demandId}</div>
                                </td>
                                <td className="num"><VecInline v={r.guaranteed} /></td>
                                <td className="td-left">[{fmtMonthDayTime(r.startIso)}, {fmtMonthDayTime(r.endIso)})</td>
                                <td><StatusBadge status={r.derivedStatus} /></td>
                                <td className="td-left wrap">
                                  {r.supplyBasis}
                                  {r.changeCount > 0 ? <div className="v4-small v4-muted">变更 {r.changeCount} 次</div> : null}
                                  {r.releaseReason ? <div className="v4-small v4-err-text">释放：{r.releaseReason}{r.releasedFromIso ? `（自 ${fmtMonthDayTime(r.releasedFromIso)}）` : ''}</div> : null}
                                </td>
                                <td>
                                  <div className="cell-actions">
                                    <Btn size="sm" disabled={!r.canChange} data-testid={`p14-change-${r.id}`} onClick={() => navigate(withQuery('/production/demands', { demand: r.demandId }))}>
                                      变更（去需求）
                                    </Btn>
                                    {writable ? (
                                      <Btn size="sm" variant="danger" disabled={!r.canRelease} data-testid={`p14-release-${r.id}`} onClick={() => { setReleaseTarget(r.id); setReleaseReason(''); }}>
                                        释放未来时段
                                      </Btn>
                                    ) : null}
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    <div className="v4-subtle-box" style={{ marginTop: 8 }}>
                      释放/变更只影响未来时段，不追溯历史：已开始保障截断至当前时刻保留历史；未开始保障取消未来段；原因写入保障记录与审计。已预留，网关未启用客户优先调度。
                    </div>
                  </div>
                ) : null}

                {tab === 'trends' ? (
                  <div style={{ padding: '0 14px 14px' }} data-testid="p14-tab-trends">
                    <div className="v4-subtle-box" style={{ marginBottom: 8 }}>
                      按切分窗口展示（左闭右开、跨午夜拆段、相邻窗口不冲突）；速率图为各窗口速率，不跨窗口相加。窗口数 {detail.windows.length}。
                    </div>
                    {detail.windows.map((w) => {
                      const base = Math.max(w.effective.in, w.guaranteed.in, 1);
                      const pct = (v: number) => Math.min(100, Math.max(0, (v / base) * 100));
                      return (
                        <div key={w.startIso} className="v4-trend-block">
                          <div className="v4-row" style={{ justifyContent: 'space-between' }}>
                            <strong>[{fmtMonthDayTime(w.startIso)}, {fmtMonthDayTime(w.endIso)})</strong>
                            <span className="v4-muted v4-small">
                              E <VecInline v={w.effective} /> · G <VecInline v={w.guaranteed} /> · 剩余 <VecInline v={w.remaining} /> · 缺口 <VecInline v={w.gap} /> · 需求缺口 <VecInline v={w.demandGap} /> · 实时风险 待评估
                            </span>
                          </div>
                          <div className="v4-progress" style={{ height: 8, marginTop: 4 }}>
                            <i style={{ width: `${pct(w.guaranteed.in)}%`, background: '#2f8f6b' }} />
                          </div>
                          <div className="v4-progress" style={{ height: 4, marginTop: 2 }}>
                            <i style={{ width: `${pct(w.remaining.in)}%`, background: '#2366e8' }} />
                          </div>
                          <div className="v4-progress" style={{ height: 4, marginTop: 2 }}>
                            <i style={{ width: `${pct(w.gap.in)}%`, background: '#d64545' }} />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </Panel>

              {plant && plant.rows.length > 0 ? (
                <Panel title="全厂各产品线分别保留剩余与缺口（不相互抵消）" description={plant.note}>
                  <div className="v4-table-wrap">
                    <table className="v4-table" data-testid="p14-plant-table">
                      <thead>
                        <tr>
                          <th className="th-left">产品线</th>
                          <th>交付状态</th>
                          <th>有效 E</th>
                          <th>已保障 G</th>
                          <th>剩余（各自 max(E−G,0) 求和）</th>
                          <th>保障缺口（各自 max(G−E,0) 求和）</th>
                          <th>待满足 D</th>
                          <th>新增需求缺口</th>
                          <th>共享参考</th>
                        </tr>
                      </thead>
                      <tbody>
                        {plant.rows.map((r) => (
                          <tr
                            key={r.productLineId}
                            className={r.productLineId === productLineId ? 'is-selected' : ''}
                            style={{ cursor: 'pointer' }}
                            onClick={() => setProductLineId(r.productLineId)}
                          >
                            <td className="td-left"><strong>{r.code}</strong> {r.name}<div className="v4-muted v4-small">{r.windowLabel}</div></td>
                            <td><RiskBadge label={r.delivery} /></td>
                            <td className="num"><VecInline v={r.effective} /></td>
                            <td className="num"><VecInline v={r.guaranteed} /></td>
                            <td className="num"><VecInline v={r.remaining} /></td>
                            <td className="num"><VecInline v={r.gap} /></td>
                            <td className="num"><VecInline v={r.pendingDemand} /></td>
                            <td className="num"><VecInline v={r.demandGap} /></td>
                            <td className="num"><VecInline v={r.sharedRef} /></td>
                          </tr>
                        ))}
                        <tr>
                          <td className="td-left"><strong>全厂分别汇总</strong></td>
                          <td>—</td>
                          <td className="num"><VecInline v={plant.totals.effective} /></td>
                          <td className="num"><VecInline v={plant.totals.guaranteed} /></td>
                          <td className="num"><VecInline v={plant.totals.remaining} /></td>
                          <td className="num"><VecInline v={plant.totals.gap} /></td>
                          <td className="num"><VecInline v={plant.totals.pendingDemand} /></td>
                          <td className="num"><VecInline v={plant.totals.demandGap} /></td>
                          <td className="num"><VecInline v={plant.totals.sharedRef} /></td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </Panel>
              ) : null}
              <Panel
                title="共享传输预算（04 规则）"
                description="发现共享瓶颈但无预算依据时，标为「待依据」可暂停该产品线新增保障；按输入/输出上限 joint 扣减。"
              >
                <SharedBudgetControl state={state} productLineId={productLineId} writable={writable} />
              </Panel>
            </>
          ) : null}
        </>
      )}

      <Modal
        open={!!releaseTarget}
        title={`释放保障未来时段 · ${releaseTarget || ''}`}
        width={560}
        onClose={() => setReleaseTarget(null)}
        testId="p14-release-modal"
        footer={
          <div className="v4-row">
            <Btn onClick={() => setReleaseTarget(null)}>取消</Btn>
            <Btn variant="danger" data-testid="p14-release-confirm" disabled={!releaseReason.trim() || !writable} onClick={doRelease}>
              确认释放未来时段
            </Btn>
          </div>
        }
      >
        {releaseView ? (
          <>
            <KVGrid cols={2}>
              <KV label="客户 / 产品线">{releaseView.customerCode} {releaseView.customerName} · {releaseView.productLineCode}</KV>
              <KV label="保障（输入 / 输出）"><VecInline v={releaseView.guaranteed} /> Token/s</KV>
              <KV label="原时段">[{fmtMonthDayTime(releaseView.startIso)}, {fmtMonthDayTime(releaseView.endIso)})</KV>
              <KV label="释放规则">仅释放 {fmtMonthDayTime(state.clock)} 之后的未来时段；已发生的历史保障保留，不追溯修改</KV>
            </KVGrid>
            <Field label="释放原因" required>
              <input className="v4-input" value={releaseReason} onChange={(e) => setReleaseReason(e.target.value)} placeholder="如：客户调整时段 / 补充供给后显式释放" data-testid="p14-release-reason" />
            </Field>
          </>
        ) : (
          <div className="v4-subtle-box">保障记录不存在或已不可释放。</div>
        )}
      </Modal>
    </div>
  );
}

function SummaryCard({
  label,
  inputVal,
  outputVal,
  sub,
  tone = 'default',
  testId,
}: {
  label: string;
  inputVal: number;
  outputVal: number;
  sub?: string;
  tone?: 'default' | 'green' | 'amber' | 'red';
  testId?: string;
}) {
  const color = tone === 'red' ? 'var(--v4-red)' : tone === 'amber' ? 'var(--v4-amber)' : tone === 'green' ? 'var(--v4-green)' : 'var(--v4-text)';
  return (
    <div className="v4-metric-mini" data-testid={testId}>
      <div className="l">{label}</div>
      <div className="v" style={{ display: 'flex', gap: 14, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <span style={{ color }}>输入 <span className="v4-big-num" style={{ color }}>{formatInt(inputVal)}</span></span>
        <span style={{ color }}>输出 <span className="v4-big-num" style={{ color }}>{formatInt(outputVal)}</span></span>
      </div>
      <div className="v4-muted v4-small" style={{ marginTop: 2 }}>{sub}</div>
    </div>
  );
}

function SharedBudgetControl({
  state,
  productLineId,
  writable,
}: {
  state: ReturnType<typeof usePageState>['state'];
  productLineId: string;
  writable: boolean;
}) {
  const prodExt = (state.ext?.production || {}) as {
    sharedBudget?: Record<string, { in: number; out: number } | null>;
    sharedBudgetPending?: Record<string, boolean>;
  };
  const current = prodExt.sharedBudget?.[productLineId] || null;
  const pending = Boolean(prodExt.sharedBudgetPending?.[productLineId]);
  const [inVal, setInVal] = useState(current ? String(current.in) : '');
  const [outVal, setOutVal] = useState(current ? String(current.out) : '');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  const applyBudget = () => {
    const i = Number(inVal);
    const o = Number(outVal);
    if (!Number.isFinite(i) || !Number.isFinite(o) || i < 0 || o < 0) {
      setMsg({ tone: 'err', text: '输入/输出预算须为非负数字' });
      return;
    }
    try {
      productionActions.setSharedBudget(productLineId, { in: i, out: o });
      setMsg({ tone: 'ok', text: `已设置共享传输预算：${formatInt(i)} / ${formatInt(o)} Token/s` });
    } catch (e) {
      setMsg({ tone: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  };

  return (
    <div className="v4-stack" data-testid="p14-shared-budget">
      <div className="v4-row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <span className="v4-small">
          当前状态：
          {pending ? (
            <strong>共享瓶颈待依据（暂停新增保障）</strong>
          ) : current ? (
            <strong>
              已配置 <VecInline v={current} /> Token/s
            </strong>
          ) : (
            <span className="v4-muted">未配置独立共享传输上限</span>
          )}
        </span>
        {writable ? (
          <>
            <input
              className="v4-input"
              style={{ width: 120 }}
              placeholder="输入 Token/s"
              value={inVal}
              onChange={(e) => setInVal(e.target.value)}
              data-testid="p14-budget-in"
            />
            <input
              className="v4-input"
              style={{ width: 120 }}
              placeholder="输出 Token/s"
              value={outVal}
              onChange={(e) => setOutVal(e.target.value)}
              data-testid="p14-budget-out"
            />
            <Btn size="sm" variant="primary" data-testid="p14-budget-save" onClick={applyBudget}>
              应用预算
            </Btn>
            <Btn
              size="sm"
              data-testid="p14-budget-pending"
              onClick={() => {
                productionActions.setSharedBudget(productLineId, { pending: true });
                setMsg({ tone: 'ok', text: '已标记为「待依据」，暂停新增保障确认' });
              }}
            >
              标为待依据
            </Btn>
            <Btn
              size="sm"
              variant="ghost"
              data-testid="p14-budget-clear"
              onClick={() => {
                productionActions.setSharedBudget(productLineId, null);
                setInVal('');
                setOutVal('');
                setMsg({ tone: 'ok', text: '已清除共享传输预算限制' });
              }}
            >
              清除
            </Btn>
          </>
        ) : null}
      </div>
      {msg ? (
        <div className={msg.tone === 'ok' ? 'v4-ok-box' : 'v4-notice v4-notice-err'} style={{ padding: '4px 10px' }}>
          {msg.text}
        </div>
      ) : null}
    </div>
  );
}

void fmtClock;
void formatMoney;
void formatPercent;
