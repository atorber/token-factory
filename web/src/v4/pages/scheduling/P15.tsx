import { useMemo, useState } from 'react';
import { PageHeader, Panel, Btn, Badge, StatusBadge, Field, Metric, EmptyState } from '../../components/ui';
import { schedulingActions, schedulingSelectors, type CallResult } from '../../mock/scheduling';
import { navigate, withQuery } from '../../router';
import { fmtClock, fmtMonthDayTime, formatInt, formatMs, formatPercent, formatVec, strategyLabel } from '../../format';
import {
  BoundaryNotice,
  canWrite,
  KV,
  KVGrid,
  Muted,
  NoticeBanner,
  RiskBadge,
  useActionNotice,
  usePageState,
  VecInline,
} from '../production/shared';
import '../production/prod.css';

export default function P15Page() {
  const { state, role } = usePageState();
  const writable = canWrite(role);
  const { notice, setNotice, clear, run } = useActionNotice();
  const [customerId, setCustomerId] = useState('');
  const [productLineId, setProductLineId] = useState('');
  const [anomaly, setAnomaly] = useState<'none' | 'missing' | 'unauthorized'>('none');
  const [inputTokens, setInputTokens] = useState('1000');
  const [hitTokens, setHitTokens] = useState('600');
  const [outputTokens, setOutputTokens] = useState('200');
  const [note, setNote] = useState('');
  const [result, setResult] = useState<CallResult | null>(null);
  const [showChecks, setShowChecks] = useState(true);

  const gw = useMemo(() => schedulingSelectors.gatewayOverview(state), [state]);
  const firstCustomer = gw.enabledCustomers[0]?.id || state.customers[0]?.id || '';
  const firstPL = gw.productLines.find((p) => p.status !== '已停产')?.id || '';
  const custId = customerId || firstCustomer;
  const plId = productLineId || firstPL;

  const runCall = () => {
    if (!writable) return;
    const inp = Number(inputTokens);
    const hit = Number(hitTokens);
    const out = Number(outputTokens);
    const r = run(
      () =>
        schedulingActions.call(custId, plId, {
          input: Number.isFinite(inp) ? inp : 1000,
          hit: Number.isFinite(hit) ? hit : 600,
          output: Number.isFinite(out) ? out : 200,
          simulateMissingIdentity: anomaly === 'missing',
          simulateUnauthorized: anomaly === 'unauthorized',
          note: note.trim() || undefined,
        }),
      (res) =>
        res.ok
          ? res.request.status === '中断'
            ? `调用已受理并中断：追踪号 ${res.traceId}，保留已知处理量 ${formatInt(res.processed)}`
            : `调用成功：追踪号 ${res.traceId}，请求 ${res.requestId}，产线 ${res.lineId}，处理量 ${formatInt(res.processed)}，未命中输入 ${formatInt(res.missInput)}`
          : `调用被${res.unavailable ? '不可用' : '拒绝'}：${res.error || res.reasonCode}（追踪号 ${res.traceId}）${res.alertId ? `；已生成告警 ${res.alertId}` : ''}`,
    );
    if (r) setResult(r);
  };

  return (
    <div className="v4-page" data-testid="page-P15">
      <PageHeader
        title="推理网关"
        subtitle="P15 · 生产调度"
        description="入口状态、产品线、健康目标数、流量与错误；健康检查与摘除原因；选择已启用客户与产品线发起模拟体验并直达追踪（P17）。"
        actions={
          <div className="v4-row">
            <Btn onClick={() => navigate('/scheduling/policies')}>调度策略（P16）</Btn>
            <Btn onClick={() => navigate('/scheduling/requests')}>请求记录（P17）</Btn>
            <Btn onClick={() => navigate('/monitoring/gateway')}>网关监控（P22）</Btn>
          </div>
        }
      />
      <NoticeBanner notice={notice} onClose={clear} />

      <BoundaryNotice />
      <div className="v4-subtle-box" data-testid="p15-notice" style={{ marginBottom: 12 }}>
        {gw.notice}
      </div>

      {!gw.gateway && state.factory === null ? (
        <Panel title="网关未配置">
          <EmptyState title="尚未创建工厂与产品线" description="完成 fresh 投建（登记中心/工厂/节点/集群/组/模型/配方/基线 → 建线 → 产品线准入 → 发布策略 → 启用）后，推理网关可发起模拟调用。" />
        </Panel>
      ) : (
        <>
          <div className="v4-metric-grid" data-testid="p15-metrics">
            <Metric
              label="入口状态"
              value={<span className={`v4-big-num ${gw.entryTone === 'red' ? 'v4-err-text' : gw.entryTone === 'amber' ? '' : gw.entryTone === 'green' ? 'v4-ok-text' : ''}`}>{gw.entryStatus}</span>}
              sub={gw.entryNote}
              testId="p15-entry-status"
            />
            <Metric
              label="网关地址"
              value={<span style={{ fontSize: 14, fontWeight: 600 }}>{gw.gateway?.endpoint || '—'}</span>}
              sub={`${gw.gateway?.id || '—'} ${gw.gateway?.name || ''} · 模拟环境不接真实 /v1 后端`}
            />
            <Metric
              label="健康目标数（健康 / 策略目标）"
              value={
                <span className="v4-big-num">
                  {gw.lines.reduce((a, l) => a + l.healthyTargets, 0)} / {gw.lines.reduce((a, l) => a + l.totalTargets, 0)}
                </span>
              }
              sub={`产品线 ${gw.lines.length} 条（已启用 ${gw.lines.filter((l) => l.lifecycle === '已启用' || l.lifecycle === '降级').length}）`}
            />
            <Metric
              label="当前小时流量"
              value={<span className="v4-big-num">{formatInt(gw.traffic.requests)}</span>}
              unit="请求"
              sub={`QPS ${gw.traffic.qps.toFixed(2)} · RPM ${gw.traffic.rpm.toFixed(1)} · TPM ${formatInt(gw.traffic.tpm)} · 处理量 ${formatInt(gw.traffic.processed)}`}
            />
            <Metric
              label="今日错误（拒绝 / 失败 / 不可用）"
              value={<span className="v4-big-num">{gw.errors.rejected + gw.errors.failed}</span>}
              sub={`拒绝 ${gw.errors.rejected} · 失败 ${gw.errors.failed} · 无目标不可用 ${gw.errors.unavailable} · 错误率 ${gw.errors.rate != null ? formatPercent(gw.errors.rate) : '—'}`}
              tone={gw.errors.rejected + gw.errors.failed > 0 ? 'amber' : 'default'}
            />
          </div>

          <Panel title="产品线入口状态与健康目标" description="健康目标 = 生效策略目标中当前健康、已生效关联、生产中、有效产能 > 0 且未被暂停/故障的产线；异常自动摘除，复检通过后重新加入。" padded={false}>
            {gw.lines.length === 0 ? (
              <div className="v4-empty-gap"><EmptyState title="暂无产品线" description="请先在 P10 创建并启用产品线。" /></div>
            ) : (
              <div className="v4-table-wrap" style={{ border: 0 }}>
                <table className="v4-table" data-testid="p15-lines">
                  <thead>
                    <tr>
                      <th className="th-left">产品线</th>
                      <th className="th-left">生效策略</th>
                      <th>健康目标 / 目标总数</th>
                      <th className="th-left">目标与摘除原因</th>
                      <th className="th-left">当前小时流量</th>
                      <th className="th-left">今日错误</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {gw.lines.map((l) => (
                      <tr key={l.productLineId}>
                        <td className="td-left">
                          <strong>{l.productLineCode}</strong> {l.productLineName}
                          <div className="v4-muted v4-small">{l.lifecycle}</div>
                        </td>
                        <td className="td-left">
                          {l.policy ? (
                            <>
                              <Badge tone="blue">{strategyLabel(l.policy.strategy)} v{l.policy.version}</Badge>
                              <div className="v4-small v4-muted">
                                {l.policy.targets.map((t) => `${t.lineId}${l.policy?.strategy === 'weighted' ? `×${t.weight ?? 1}` : ''}`).join('、')}
                              </div>
                            </>
                          ) : (
                            <Badge tone="amber">未配置策略</Badge>
                          )}
                        </td>
                        <td className="num">
                          <strong>{l.healthyTargets}</strong> / {l.totalTargets}
                        </td>
                        <td className="td-left wrap">
                          {l.targets.length === 0 ? (
                            <span className="v4-muted">无策略目标</span>
                          ) : (
                            l.targets.map((t) => (
                              <div key={t.lineId} className="v4-small">
                                <Badge tone={t.available ? 'green' : 'red'} dot>{t.lineId}</Badge>{' '}
                                {t.available ? '可接流' : `已摘除：${t.reason || '不可用'}`}
                                {l.policy?.strategy === 'weighted' ? <span className="v4-muted"> · 权重 {t.weight ?? 1}（预期 {formatPercent(t.ratio ?? 0)}）</span> : null}
                              </div>
                            ))
                          )}
                          {l.lines.length > 0 ? (
                            <details style={{ marginTop: 4 }}>
                              <summary className="v4-small v4-muted">绑定产线健康（{l.lines.length}）</summary>
                              {l.lines.map((ln) => (
                                <div key={ln.lineId} className="v4-small">
                                  {ln.code}：{ln.available ? '健康' : `已摘除（${ln.reason || '不可用'}）`} · 有效 <VecInline v={ln.effective} />
                                </div>
                              ))}
                            </details>
                          ) : null}
                        </td>
                        <td className="td-left">
                          {formatInt(l.traffic.requests)} 请求 · {formatInt(l.traffic.processed)} Token
                          <div className="v4-muted v4-small">QPS {l.traffic.qps.toFixed(2)} · RPM {l.traffic.rpm.toFixed(1)} · TPM {formatInt(l.traffic.tpm)}</div>
                        </td>
                        <td className="td-left">
                          拒绝 {l.errors.rejected} · 失败 {l.errors.failed} · 不可用 {l.errors.unavailable}
                          <div className="v4-muted v4-small">错误率 {l.errors.rate != null ? formatPercent(l.errors.rate) : '—'}</div>
                        </td>
                        <td>
                          {l.unavailable ? <RiskBadge label="不可用" /> : l.healthyTargets < l.totalTargets ? <RiskBadge label="降级（部分摘除）" /> : <RiskBadge label="正常" />}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          <Panel
            title="模拟体验（选择已启用客户和产品线发起调用）"
            description="身份缺失、客户停用、目标越权将被拒绝并生成可追踪请求；无可用目标明确不可用并生成告警；指定生产线失效明确失败不静默换线。"
            actions={<Btn size="sm" onClick={() => navigate('/scheduling/policies')}>配置调度策略</Btn>}
          >
            {state.customers.length === 0 || state.productLines.length === 0 ? (
              <div className="v4-subtle-box" data-testid="p15-sim-empty">
                请先在 P12 创建客户、在 P10 创建并启用产品线，并发布调度策略后发起模拟调用。
                <div className="v4-row" style={{ marginTop: 8 }}>
                  <Btn size="sm" onClick={() => navigate('/production/customers')}>客户管理（P12）</Btn>
                  <Btn size="sm" onClick={() => navigate('/production/products')}>产品线（P10）</Btn>
                </div>
              </div>
            ) : (
              <>
                <div className="v4-form-grid cols-4">
                  <Field label="客户（已启用客户优先；停用客户可选以验证拒绝）">
                    <select className="v4-select" value={custId} onChange={(e) => setCustomerId(e.target.value)} data-testid="p15-sim-customer">
                      <option value="">（无客户身份）</option>
                      {state.customers.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code} {c.name} · {c.status}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="产品线">
                    <select className="v4-select" value={plId} onChange={(e) => setProductLineId(e.target.value)} data-testid="p15-sim-pl">
                      <option value="">请选择产品线</option>
                      {state.productLines.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.code} {p.name} · {p.status}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="异常模拟">
                    <select className="v4-select" value={anomaly} onChange={(e) => setAnomaly(e.target.value as 'none' | 'missing' | 'unauthorized')} data-testid="p15-sim-anomaly">
                      <option value="none">正常（按客户身份与授权）</option>
                      <option value="missing">模拟缺失客户身份</option>
                      <option value="unauthorized">模拟越权目标</option>
                    </select>
                  </Field>
                  <Field label="请求参数（默认等价首笔 1,000 / 600 / 200）">
                    <div className="v4-form-inline">
                      <span className="v4-muted v4-small">输入</span>
                      <input className="v4-input v4-inline-input" value={inputTokens} onChange={(e) => setInputTokens(e.target.value)} data-testid="p15-sim-input" />
                      <span className="v4-muted v4-small">命中</span>
                      <input className="v4-input v4-inline-input" value={hitTokens} onChange={(e) => setHitTokens(e.target.value)} data-testid="p15-sim-hit" />
                      <span className="v4-muted v4-small">输出</span>
                      <input className="v4-input v4-inline-input" value={outputTokens} onChange={(e) => setOutputTokens(e.target.value)} data-testid="p15-sim-output" />
                    </div>
                  </Field>
                  <Field label="备注（可选）" className="span-2">
                    <input className="v4-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：首笔验证 / 策略验证" />
                  </Field>
                </div>
                <div className="v4-form-actions">
                  {writable ? (
                    <Btn variant="primary" data-testid="p15-sim-run" onClick={runCall} disabled={!plId}>
                      发起模拟调用
                    </Btn>
                  ) : (
                    <Badge tone="gray">查看者只读：不可发起调用</Badge>
                  )}
                  <span className="v4-muted v4-small">
                    当前策略：{gw.lines.find((l) => l.productLineId === plId)?.strategyLabel || '—'} · 可接流目标 {gw.lines.find((l) => l.productLineId === plId)?.healthyTargets ?? 0}
                    ；调用将写入请求记录、尝试、计量片段与当前小时用量桶（不重复计量）。
                  </span>
                </div>
              </>
            )}
          </Panel>

          {result ? (
            <Panel title="模拟调用结果" description="返回追踪号并直达请求追踪（P17）；拒绝/不可用记录同样可追踪。">
              <div data-testid="p15-result">
              <KVGrid cols={4}>
                <KV label="追踪号"><span className="v4-trace-box" data-testid="p15-result-trace">{result.traceId}</span></KV>
                <KV label="请求号">{result.requestId}</KV>
                <KV label="结果">
                  <Badge tone={result.ok ? (result.request.status === '中断' ? 'amber' : 'green') : result.unavailable ? 'red' : 'red'} dot>
                    {result.ok ? result.request.status : result.unavailable ? '不可用' : result.request.status}
                  </Badge>
                  <span className="v4-muted v4-small"> · {result.reasonCode}</span>
                </KV>
                <KV label="命中产线">{result.lineId || '—'}</KV>
                <KV label="处理量（输入+输出）">
                  {result.ok ? `${formatInt(result.processed)} Token` : '0（拒绝/不可用不计量）'}
                  <div className="v4-muted v4-small">未命中输入 {result.ok ? formatInt(result.missInput) : '—'}</div>
                </KV>
                <KV label="错误 / 原因">{result.error || '—'}</KV>
                <KV label="告警">{result.alertId || '无'}</KV>
                <KV label="请求参数快照">
                  {result.request.input} / 命中 {result.request.hit} / 输出 {result.request.output}
                </KV>
              </KVGrid>
              <div className="v4-row" style={{ marginTop: 8 }}>
                <Btn variant="primary" data-testid="p15-goto-trace" onClick={() => navigate(withQuery('/scheduling/requests', { trace: result.traceId, id: result.request.id }))}>
                  直达追踪详情（P17）
                </Btn>
                <Btn onClick={() => navigate(withQuery('/production/ledger', { productLine: result.request.productLineId }))}>查看产能台账</Btn>
                {result.unavailable || result.request.status === '拒绝' ? <Btn onClick={() => navigate('/monitoring/alerts')}>查看告警中心（P23）</Btn> : null}
              </div>
              </div>
            </Panel>
          ) : null}

          <Panel
            title="健康检查与摘除原因"
            description="健康检查在每次状态变化后按当前时钟重新判定；异常目标自动摘除，不参与轮询/加权/指定；复检通过（故障恢复并复验）后自动重新加入。"
            actions={
              <Btn size="sm" onClick={() => setShowChecks(!showChecks)}>
                {showChecks ? '收起' : '展开'}
              </Btn>
            }
            padded={false}
          >
            {showChecks ? (
              <div style={{ padding: '0 14px 12px' }}>
                {gw.healthChecks.length === 0 ? (
                  <div className="v4-subtle-box">暂无已绑定产线可展示健康检查（产品线尚未接入生产线或未建线）。</div>
                ) : (
                  <div className="v4-table-wrap">
                    <table className="v4-table" data-testid="p15-health-checks">
                      <thead>
                        <tr>
                          <th className="th-left">检查时间</th>
                          <th className="th-left">产品线</th>
                          <th className="th-left">生产线</th>
                          <th>检查结果</th>
                          <th className="th-left">摘除 / 通过原因</th>
                        </tr>
                      </thead>
                      <tbody>
                        {gw.healthChecks.map((h, i) => (
                          <tr key={`${h.productLineId}-${h.lineId}-${i}`}>
                            <td className="td-left">{fmtClock(h.at)}</td>
                            <td className="td-left">{h.productLineCode}</td>
                            <td className="td-left"><strong>{h.lineCode}</strong></td>
                            <td>
                              <Badge tone={h.result === '健康' ? 'green' : 'red'} dot>{h.result}</Badge>
                            </td>
                            <td className="td-left wrap">{h.reason}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ) : null}
          </Panel>
        </>
      )}
    </div>
  );
}

void fmtMonthDayTime;
void formatVec;
void formatMs;
void StatusBadge;
void Muted;