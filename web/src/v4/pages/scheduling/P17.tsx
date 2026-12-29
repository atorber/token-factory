import { useEffect, useMemo, useState } from 'react';
import { PageHeader, Panel, Btn, Badge, StatusBadge, EmptyState, Field } from '../../components/ui';
import { schedulingSelectors, type RequestDetail } from '../../mock/scheduling';
import { navigate, withQuery } from '../../router';
import { beijingParts, parseTime } from '../../mock/time';
import { fmtClock, fmtMonthDayTime, formatInt, formatMs, formatPercent, formatVec, strategyLabel } from '../../format';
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
} from '../production/shared';
import '../production/prod.css';

function toLocalInput(iso: string): string {
  const p = beijingParts(iso);
  return `${p.dateStr}T${p.timeStr}`;
}
function fromLocalInput(v: string): string | undefined {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(v.trim());
  if (!m) return undefined;
  return `${m[1]}T${m[2]}:00+08:00`;
}

function resultTone(status: string): 'green' | 'amber' | 'red' | 'gray' | 'blue' {
  if (status === '成功') return 'green';
  if (status === '中断' || status === '超时') return 'amber';
  if (status === '失败' || status === '拒绝' || status === '不可用') return 'red';
  return 'gray';
}

export default function P17Page() {
  const { state, role } = usePageState();
  const query = useQuery();
  const writable = canWrite(role);
  const { notice, clear } = useActionNotice();
  const [selectedKey, setSelectedKey] = useState(query.get('trace') || query.get('id') || query.get('focus') || '');
  const [keyword, setKeyword] = useState('');
  const [filterCustomer, setFilterCustomer] = useState('');
  const [filterPL, setFilterPL] = useState('');
  const [filterLine, setFilterLine] = useState('');
  const [filterResult, setFilterResult] = useState('');
  const [fromVal, setFromVal] = useState('');
  const [toVal, setToVal] = useState('');
  const [customerView, setCustomerView] = useState(false);

  const qKey = query.get('trace') || query.get('id') || query.get('focus') || '';
  useEffect(() => {
    if (qKey) setSelectedKey(qKey);
  }, [qKey]);

  const list = useMemo(
    () =>
      schedulingSelectors.requestList(state, {
        keyword,
        customerId: filterCustomer || undefined,
        productLineId: filterPL || undefined,
        lineId: filterLine || undefined,
        status: filterResult || undefined,
        from: fromLocalInput(fromVal),
        to: fromLocalInput(toVal),
      }),
    [state, keyword, filterCustomer, filterPL, filterLine, filterResult, fromVal, toVal],
  );
  const detail: RequestDetail | null = selectedKey ? schedulingSelectors.requestDetail(state, selectedKey) : null;
  const lineOptions = state.productionLines;

  return (
    <div className="v4-page" data-testid="page-P17">
      <PageHeader
        title="请求记录"
        subtitle="P17 · 生产调度"
        description="按请求号、追踪号、客户、产品线、生产线、时间、结果查询；详情查看调度依据、各次尝试、阶段实例、处理量（输入/命中/输出/未命中/中断前已知量）、耗时、错误与当时部署版本。"
        actions={
          <div className="v4-row">
            <Btn onClick={() => navigate('/scheduling/gateway')}>推理网关（P15）</Btn>
            <Btn onClick={() => navigate('/scheduling/policies')}>调度策略（P16）</Btn>
          </div>
        }
      />
      <NoticeBanner notice={notice} onClose={clear} />

      <Panel title="查询筛选">
        <div className="v4-form-inline">
          <Field label="请求号 / 追踪号 / 客户 / 产线关键词">
            <input className="v4-input" style={{ width: 220 }} value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="如 TR-… / REQ-… / C02 / L01" data-testid="p17-keyword" />
          </Field>
          <Field label="客户">
            <select className="v4-select" value={filterCustomer} onChange={(e) => setFilterCustomer(e.target.value)} data-testid="p17-customer">
              <option value="">全部客户</option>
              {state.customers.map((c) => (
                <option key={c.id} value={c.id}>{c.code} {c.name}</option>
              ))}
            </select>
          </Field>
          <Field label="产品线">
            <select className="v4-select" value={filterPL} onChange={(e) => setFilterPL(e.target.value)} data-testid="p17-pl">
              <option value="">全部产品线</option>
              {state.productLines.map((p) => (
                <option key={p.id} value={p.id}>{p.code} {p.name}</option>
              ))}
            </select>
          </Field>
          <Field label="生产线">
            <select className="v4-select" value={filterLine} onChange={(e) => setFilterLine(e.target.value)} data-testid="p17-line">
              <option value="">全部生产线</option>
              {lineOptions.map((l) => (
                <option key={l.id} value={l.id}>{l.code} {l.name}</option>
              ))}
            </select>
          </Field>
          <Field label="时间起（含）">
            <input className="v4-input" type="datetime-local" value={fromVal} onChange={(e) => setFromVal(e.target.value)} data-testid="p17-from" />
          </Field>
          <Field label="时间止（不含）">
            <input className="v4-input" type="datetime-local" value={toVal} onChange={(e) => setToVal(e.target.value)} data-testid="p17-to" />
          </Field>
          <Field label="结果">
            <select className="v4-select" value={filterResult} onChange={(e) => setFilterResult(e.target.value)} data-testid="p17-result">
              <option value="">全部结果</option>
              <option value="成功">成功</option>
              <option value="失败">失败（含指定产线失效）</option>
              <option value="拒绝">拒绝（身份/越权/停用/无目标）</option>
              <option value="不可用">不可用（无可用目标）</option>
              <option value="中断">中断</option>
              <option value="超时">超时</option>
            </select>
          </Field>
        </div>
        <div className="v4-muted v4-small" style={{ marginTop: 6 }}>
          共 {list.length} 条（请求唯一、尝试分列；重试/中断/用量缺失/重复片段上报不重复计量；重看详情不增加处理量）。
        </div>
      </Panel>

      <Panel title="请求列表" padded={false}>
        {list.length === 0 ? (
          <div className="v4-empty-gap">
            <EmptyState
              title="暂无匹配的请求记录"
              description={
                state.requests.length === 0
                  ? '当前场景还没有请求。可在 P15 推理网关选择客户与产品线发起模拟调用，返回追踪号后在此查询。'
                  : '可调整筛选条件，或清空关键词/时间范围。'
              }
              action={<Btn variant="primary" onClick={() => navigate('/scheduling/gateway')}>前往推理网关（P15）发起模拟调用</Btn>}
            />
          </div>
        ) : (
          <div className="v4-table-wrap" style={{ border: 0 }}>
            <table className="v4-table" data-testid="p17-table">
              <thead>
                <tr>
                  <th className="th-left">请求号</th>
                  <th className="th-left">追踪号</th>
                  <th className="th-left">时间</th>
                  <th className="th-left">客户 / 产品线</th>
                  <th className="th-left">策略 / 版本</th>
                  <th>最终产线</th>
                  <th>结果</th>
                  <th>输入 / 命中 / 输出 / 未命中</th>
                  <th>处理量</th>
                  <th>耗时</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {list.map((r) => {
                  const meta = schedulingSelectors.requestDetail(state, r.id)?.meta;
                  const resultLabel = meta?.reasonCode === 'NO_TARGET' ? '不可用' : r.status;
                  const selected = detail?.request.id === r.id;
                  return (
                    <tr
                      key={r.id}
                      className={`is-clickable ${selected ? 'is-selected' : ''}`}
                      data-testid={`p17-row-${r.id}`}
                      onClick={() => {
                        setSelectedKey(r.id);
                        navigate(withQuery('/scheduling/requests', { id: r.id }), { replace: true });
                      }}
                    >
                      <td className="td-left"><strong>{r.requestId}</strong><div className="v4-muted v4-small">{r.id}</div></td>
                      <td className="td-left"><span className="v4-trace-box">{r.traceId}</span></td>
                      <td className="td-left">{fmtMonthDayTime(r.createdAt)}</td>
                      <td className="td-left">
                        {state.customers.find((c) => c.id === r.customerId)?.code || r.customerId} · {state.productLines.find((p) => p.id === r.productLineId)?.code || r.productLineId}
                      </td>
                      <td className="td-left">
                        {r.strategy ? `${strategyLabel(r.strategy)} v${r.policyVersion ?? '—'}` : '—'}
                        <div className="v4-muted v4-small">尝试 {r.attempts.length} 次</div>
                      </td>
                      <td>{r.policyResult || '—'}</td>
                      <td><Badge tone={resultTone(resultLabel)} dot>{resultLabel}</Badge></td>
                      <td className="num">
                        {formatInt(r.input)} / {formatInt(r.hit)} / {formatInt(r.output)} / {formatInt(r.missInput)}
                      </td>
                      <td className="num">{formatInt(r.processed)}</td>
                      <td className="num">{formatMs(r.latencyMs)}</td>
                      <td>
                        <Btn size="sm" data-testid={`p17-detail-${r.id}`} onClick={(e) => { e.stopPropagation(); setSelectedKey(r.id); }}>
                          详情
                        </Btn>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {detail ? (
        <div className="v4-detail-panel" data-testid="p17-detail">
          <div className="v4-detail-head">
            <div>
              <div className="v4-detail-title">
                请求 {detail.request.requestId}{' '}
                <Badge tone={resultTone(detail.resultLabel)} dot>{detail.resultLabel}</Badge>
                {detail.basis.strategy ? <Badge tone="blue">{detail.basis.strategyLabel} v{detail.basis.policyVersion ?? '—'}</Badge> : null}
                {detail.request.attempts.length > 1 ? <Badge tone="amber">重试 · 尝试 {detail.request.attempts.length} 次</Badge> : null}
                {detail.meta.usageMissing ? <Badge tone="red">用量缺失</Badge> : null}
                {detail.meta.interrupted ? <Badge tone="amber">中断</Badge> : null}
              </div>
              <div className="v4-muted v4-small">
                追踪号 <span className="v4-trace-box" data-testid="p17-trace">{detail.request.traceId}</span> · 客户 {detail.customerCode} {detail.customerName} · 产品线 {detail.productLineCode} {detail.productLineName} · 创建 {fmtClock(detail.request.createdAt)}
              </div>
            </div>
            <div className="v4-row">
              {detail.deploymentLinks.map((d) => (
                <Btn key={`${d.lineId}-${d.version}`} variant="primary" data-testid={`p17-goto-deployment-${d.lineId}-${d.version}`} onClick={() => navigate(d.path)}>
                  跳转当时部署版本 {d.lineCode} {d.version}
                </Btn>
              ))}
              <Btn data-testid="p17-toggle-customer-view" onClick={() => setCustomerView(!customerView)}>
                {customerView ? '切回生产统计视图' : '切换客户交付视图（仅确认交付）'}
              </Btn>
            </div>
          </div>

          {detail.basis.reasonCode !== 'OK' ? (
            <div className="v4-warn-box" style={{ marginBottom: 8 }} data-testid="p17-reason">
              <strong>结果原因（{detail.basis.reasonCode}）：</strong>
              {detail.basis.reason || detail.request.error || '—'}
              <div className="v4-small">
                拒绝/不可用/指定失效均保留唯一请求与追踪号；不写入业务处理量；指定生产线失效明确失败，不静默换线或换模型。
              </div>
            </div>
          ) : null}

          <div className="v4-form-grid cols-2" style={{ gridTemplateColumns: '1.15fr 1fr' }}>
            <div>
              <h3 className="v4-h3">调度依据</h3>
              <KVGrid cols={2}>
                <KV label="策略与版本">
                  {detail.basis.strategyLabel} · v{detail.basis.policyVersion ?? '—'}
                  {detail.basis.policyId ? `（${detail.basis.policyId}${detail.basis.policyStatus ? `，当前 ${detail.basis.policyStatus}` : ''}）` : ''}
                  <div className="v4-muted v4-small">{detail.basis.reason}</div>
                </KV>
                <KV label="选中产线 / 客户身份">
                  最终 {detail.basis.chosenLineCode || '—'}
                  <div className="v4-muted v4-small">客户身份与调度优先级相互独立；身份缺失/停用/越权拒绝可追踪</div>
                </KV>
              </KVGrid>
              {detail.basis.candidates.length > 0 ? (
                <div className="v4-table-wrap" style={{ marginTop: 6 }}>
                  <table className="v4-table">
                    <thead>
                      <tr>
                        <th className="th-left">候选目标</th>
                        <th>权重</th>
                        <th>当时可用性</th>
                        <th className="th-left">原因 / 选中</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.basis.candidates.map((c) => (
                        <tr key={c.lineId}>
                          <td className="td-left">
                            <strong>{c.code || c.lineId}</strong>
                          </td>
                          <td className="num">{c.weight ?? 1}</td>
                          <td>{c.available ? <Badge tone="green" dot>可选</Badge> : <Badge tone="red" dot>不可选</Badge>}</td>
                          <td className="td-left wrap">
                            {c.lineId === detail.basis.chosenLineId ? <strong>已选中</strong> : c.reason || '未被策略选中（轮询/权重轮转）'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="v4-subtle-box" style={{ marginTop: 6 }}>{detail.basis.notes[0]}</div>
              )}
              <div className="v4-subtle-box" style={{ marginTop: 6 }}>
                {detail.basis.notes.map((n, i) => (
                  <div key={i}>· {n}</div>
                ))}
              </div>
            </div>

            <div>
              <h3 className="v4-h3">{customerView ? '客户交付视图（仅确认交付）' : '生产处理量（含已知失败/重试/中断工作量）'}</h3>
              <KVGrid cols={2}>
                {customerView ? (
                  <>
                    <KV label="确认交付输入 / 命中 / 未命中">
                      {formatInt(detail.confirmedDelivery.input)} / {formatInt(detail.confirmedDelivery.hit)} / {formatInt(detail.confirmedDelivery.missInput)}
                    </KV>
                    <KV label="确认交付输出 / 处理量">
                      {formatInt(detail.confirmedDelivery.output)} / <strong>{formatInt(detail.confirmedDelivery.processed)}</strong>
                    </KV>
                  </>
                ) : (
                  <>
                    <KV label="输入（含命中）/ 未命中输入">
                      {detail.productionUsage.unknown ? <span className="v4-muted">—（未知留空）</span> : `${formatInt(detail.productionUsage.input)} / ${formatInt(detail.productionUsage.missInput)}`}
                      <div className="v4-muted v4-small">命中 {detail.productionUsage.unknown ? '—' : formatInt(detail.productionUsage.hit)}（输入子集，不重复相加）</div>
                    </KV>
                    <KV label="输出 / 处理量（输入+输出）">
                      {detail.productionUsage.unknown ? (
                        <span className="v4-muted">—（未知留空）</span>
                      ) : (
                        <>
                          {formatInt(detail.productionUsage.output)} / <strong>{formatInt(detail.productionUsage.processed)}</strong>
                        </>
                      )}
                      {detail.productionUsage.knownBeforeInterrupt != null ? <div className="v4-small">中断前已知量 {formatInt(detail.productionUsage.knownBeforeInterrupt)}</div> : null}
                    </KV>
                  </>
                )}
                <KV label="请求级耗时 / TTFT / TPOT">{formatMs(detail.request.latencyMs)} / {formatMs(detail.request.ttftMs)} / {formatMs(detail.request.tpotMs)}</KV>
                <KV label="结果 / 错误">{detail.resultLabel} · {detail.request.error || '—'}</KV>
              </KVGrid>
              <div className="v4-subtle-box" style={{ marginTop: 6 }} data-testid="p17-view-note">
                {customerView ? detail.confirmedDelivery.note : '按请求、尝试与计量片段去重；失败/超时/重试尝试工作量单列，不重复计入成功交付；客户视图仅列确认交付。重看详情不增加处理量。'}
              </div>
            </div>
          </div>

          <div style={{ marginTop: 12 }}>
            <h3 className="v4-h3">各次尝试（请求唯一、尝试分列）</h3>
            {detail.attempts.length === 0 ? (
              <div className="v4-subtle-box" data-testid="p17-no-attempts">被拒绝的请求未进入执行，无尝试记录；拒绝原因可追踪。</div>
            ) : (
              <div className="v4-table-wrap" style={{ marginTop: 6 }}>
                <table className="v4-table" data-testid="p17-attempts">
                  <thead>
                    <tr>
                      <th className="th-left">尝试 #</th>
                      <th>产线</th>
                      <th className="th-left">阶段 / 实例 / 部署版本</th>
                      <th>状态</th>
                      <th>输入 / 命中 / 未命中</th>
                      <th>输出 / 中断前已知</th>
                      <th>耗时</th>
                      <th className="th-left">错误 / 说明</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.attempts.map((row) => (
                      <tr key={row.attempt.id} data-testid={`p17-attempt-${row.attemptNo}`}>
                        <td className="td-left">
                          <strong>尝试 {row.attemptNo}</strong>
                          <div className="v4-muted v4-small">{row.attempt.id}</div>
                          {row.attemptNo > 1 ? <Badge tone="amber">重试</Badge> : null}
                        </td>
                        <td>{row.lineCode}</td>
                        <td className="td-left">
                          {row.stages.map((st, i) => (
                            <div key={i} className="v4-small">
                              <Badge tone="blue">{st.role || row.role}</Badge> 实例 {st.instanceId || '—'}（{st.nodeCode || '—'}）· 部署版本 <strong>{st.deploymentVersion || row.deploymentVersion}</strong>
                              {st.knownBeforeInterrupt != null ? ` · 中断前已知 ${formatInt(st.knownBeforeInterrupt)}` : ''}
                              {st.unknown ? ' · 用量未知' : ''}
                            </div>
                          ))}
                        </td>
                        <td>
                          <Badge tone={resultTone(row.attempt.status)} dot>{row.attempt.status}</Badge>
                        </td>
                        <td className="num">
                          {row.unknownUsage ? <Muted>— / — / —</Muted> : `${formatInt(row.attempt.input)} / ${formatInt(row.attempt.hit)} / ${formatInt(row.attempt.missInput ?? (row.attempt.input || 0) - (row.attempt.hit || 0))}`}
                        </td>
                        <td className="num">
                          {row.unknownUsage ? <Muted>—</Muted> : formatInt(row.attempt.output)}
                          {row.knownBeforeInterrupt != null ? <span className="v4-muted"> （已知 {formatInt(row.knownBeforeInterrupt)}）</span> : null}
                        </td>
                        <td className="num">{formatMs(row.attempt.latencyMs)}</td>
                        <td className="td-left wrap">
                          {row.attempt.error || '—'}
                          {row.failureWork ? (
                            <div className="v4-small v4-muted">失败工作量单列：输入 {formatInt(row.failureWork.input)} / 输出 {formatInt(row.failureWork.output)}</div>
                          ) : null}
                          {row.segments.length > 0 ? (
                            <div className="v4-small v4-muted">计量片段：{row.segments.map((s) => `${s.segmentId}${s.kind ? `(${s.kind})` : ''}`).join('、')}（重复上报同片段不重复计量）</div>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="v4-subtle-box" style={{ marginTop: 6 }}>
              处理量一致性：请求级处理量 {detail.requestUsageMatchesAttempts ? '与各尝试合计数一致（去重后不重复计量）' : '与各尝试合计存在差异（请核对）'}；请求 {detail.request.requestId} 唯一，重看详情不增加处理量。
              {detail.request.note ? ` 备注：${detail.request.note}` : ''}
            </div>
          </div>

          <div className="v4-row" style={{ marginTop: 10 }}>
            <span className="v4-muted v4-small">当时部署版本跳转：</span>
            {detail.deploymentLinks.length === 0 ? <span className="v4-muted v4-small">无（未执行请求）</span> : null}
            {detail.deploymentLinks.map((d) => (
              <button key={`${d.lineId}-${d.version}-link`} type="button" className="v4-linkbtn" onClick={() => navigate(d.path)}>
                {d.lineCode} · {d.version}（查看部署记录）
              </button>
            ))}
            <Btn size="sm" onClick={() => navigate(withQuery('/production/ledger', { productLine: detail.request.productLineId }))}>查看产能台账</Btn>
            <Btn size="sm" onClick={() => navigate(withQuery('/monitoring/alerts', { request: detail.request.requestId }))}>告警中心（P23）</Btn>
          </div>
        </div>
      ) : (
        <div className="v4-detail-panel" data-testid="p17-no-detail">
          <div className="v4-subtle-box">
            {state.requests.length > 0 ? '从上方列表选择一条请求查看详情（调度依据、各次尝试、阶段实例、处理量与当时部署版本）。' : '当前场景暂无请求；在 P15 推理网关模拟调用后将生成请求与追踪号。'}
          </div>
        </div>
      )}
      {!writable ? <div className="v4-muted v4-small" style={{ marginTop: 8 }}>当前为查看者只读角色：仅查询与查看，不提供任何写操作入口。</div> : null}
    </div>
  );
}

void formatPercent;
void formatVec;
void formatInt;
void parseTime;
void RiskBadge;
void KV;
void VecInline;
void StatusBadge;