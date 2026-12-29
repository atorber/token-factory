import { useEffect, useMemo, useState } from 'react';
import { PageHeader, Panel, Btn, Tabs, Badge, StatusBadge, EmptyState, Field, Modal, Metric } from '../../components/ui';
import { productionActions, productionSelectors } from '../../mock/production';
import { navigate, withQuery } from '../../router';
import { fmtClock, fmtMonthDayTime, formatInt, formatMoney, formatPercent, formatVec, strategyLabel } from '../../format';
import {
  canWrite,
  ErrorList,
  KV,
  KVGrid,
  Muted,
  NoticeBanner,
  PassBadge,
  RiskBadge,
  useActionNotice,
  usePageState,
  useQuery,
  VecInline,
} from './shared';
import './prod.css';

export default function P10Page() {
  const { state, role } = usePageState();
  const query = useQuery();
  const writable = canWrite(role);
  const { notice, setNotice, clear, run } = useActionNotice();
  const [tab, setTab] = useState('admission');
  const [createOpen, setCreateOpen] = useState(false);
  const [unbindLineId, setUnbindLineId] = useState<string | null>(null);
  const [unbindReason, setUnbindReason] = useState('');
  const [stopOpen, setStopOpen] = useState(false);
  const [stopReason, setStopReason] = useState('');
  const [form, setForm] = useState({
    code: '',
    name: '',
    modelVersionId: '',
    precision: 'BF16',
    maxContext: '32768',
    maxOutput: '8192',
    capabilities: '',
    qualityThreshold: '效果评测通过；TTFT P95 ≤ 800ms；TPOT P95 ≤ 80ms',
    notes: '',
  });

  const views = useMemo(() => productionSelectors.productLineViews(state), [state]);
  const queryId = query.get('line') || query.get('focus') || query.get('productLine') || '';
  const [selectedId, setSelectedId] = useState<string>(queryId);
  useEffect(() => {
    if (queryId) setSelectedId(queryId);
  }, [queryId]);
  const selected = selectedId ? productionSelectors.productLineView(state, selectedId) : null;

  const textModelVersions = useMemo(() => {
    return state.modelVersions.filter((mv) => state.models.find((m) => m.id === mv.modelId)?.category === '文本生成');
  }, [state]);

  const openCreate = () => {
    const mv = textModelVersions[0];
    const weight = mv ? state.weights.find((w) => w.modelVersionId === mv.id) : undefined;
    setForm({
      code: '',
      name: '',
      modelVersionId: mv?.id || '',
      precision: weight?.precision || 'BF16',
      maxContext: String(mv?.maxContext || 32768),
      maxOutput: String(mv?.maxOutput || 8192),
      capabilities: (mv?.capabilities || []).join('、'),
      qualityThreshold: '效果评测通过；TTFT P95 ≤ 800ms；TPOT P95 ≤ 80ms',
      notes: '',
    });
    setCreateOpen(true);
  };

  const submitCreate = () => {
    const r = run(
      () =>
        productionActions.createProductLine({
          code: form.code.trim() || undefined,
          name: form.name.trim(),
          modelVersionId: form.modelVersionId,
          precision: form.precision.trim() || 'BF16',
          maxContext: Number(form.maxContext),
          maxOutput: Number(form.maxOutput),
          capabilities: form.capabilities.split(/[、,，\s]+/).map((s) => s.trim()).filter(Boolean),
          qualityThreshold: form.qualityThreshold.trim(),
          notes: form.notes.trim() || undefined,
        }),
      (pl) => `产品线 ${pl.code} ${pl.name} 已创建（待投产）`,
    );
    if (r) {
      setCreateOpen(false);
      setSelectedId(r.id);
      navigate(withQuery('/production/products', { line: r.id }));
    }
  };

  const doUnbind = () => {
    if (!selected || !unbindLineId) return;
    const r = run(
      () => productionActions.unbindLine(selected.productLine.id, unbindLineId, unbindReason.trim() || undefined),
      '已移出产线：关联结束，历史时间段保留',
    );
    if (r) {
      setUnbindLineId(null);
      setUnbindReason('');
    }
  };

  const doStop = () => {
    if (!selected) return;
    const r = run(
      () => productionActions.stopProductLine(selected.productLine.id, stopReason.trim() || undefined),
      (pl) => `产品线 ${pl.code} 已停止交付`,
    );
    if (r) {
      setStopOpen(false);
      setStopReason('');
    }
  };

  return (
    <div className="v4-page" data-testid="page-P10">
      <PageHeader
        title="产品线"
        subtitle="P10 · 生产管理"
        description="产品规格、准入、产线聚合、交付状态与客户保障风险。产品线聚合生产线，二者严格分开；同一生产线任一时刻最多关联一条产品线。"
        actions={
          <div className="v4-row">
            <Badge tone="blue">产品线 {views.length}</Badge>
            {writable ? (
              <Btn variant="primary" data-testid="p10-create" onClick={openCreate}>
                新建产品线
              </Btn>
            ) : (
              <Badge tone="gray">查看者只读</Badge>
            )}
          </div>
        }
      />
      <NoticeBanner notice={notice} onClose={clear} />

      {views.length === 0 ? (
        <Panel title="暂无产品线">
          <EmptyState
            title="还没有产品线"
            description="创建产品线后，把满足同一模型版本、权重精度、上下文/输出、能力与质量标准的健康生产线接入，并发布调度策略后启用。"
            action={
              writable ? (
                <Btn variant="primary" onClick={openCreate}>
                  新建产品线
                </Btn>
              ) : undefined
            }
          />
        </Panel>
      ) : (
        <Panel title="产品线列表" description="输入 / 输出单位 Token/s；健康产线数按当前有效关联生产线实时计算；部分失效显示降级，全部失效显示不可用并告警。" padded={false}>
          <div className="v4-table-wrap" style={{ border: 0 }}>
            <table className="v4-table" data-testid="p10-table">
              <thead>
                <tr>
                  <th className="th-left">产品线</th>
                  <th className="th-left">模型版本</th>
                  <th className="th-left">规格（精度 / 上下文 / 输出 / 能力）</th>
                  <th className="th-left">质量阈值</th>
                  <th>状态</th>
                  <th>健康</th>
                  <th>健康产线</th>
                  <th>标准产能</th>
                  <th>有效产能</th>
                  <th>负载</th>
                  <th>保障风险</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {views.map((v) => (
                  <tr
                    key={v.productLine.id}
                    className={`is-clickable ${selectedId === v.productLine.id ? 'is-selected' : ''}`}
                    data-testid={`p10-row-${v.productLine.id}`}
                    onClick={() => {
                      setSelectedId(v.productLine.id);
                      setTab('admission');
                      navigate(withQuery('/production/products', { line: v.productLine.id }), { replace: true });
                    }}
                  >
                    <td className="td-left">
                      <strong>{v.productLine.code}</strong> {v.productLine.name}
                    </td>
                    <td className="td-left">{v.modelVersionLabel}</td>
                    <td className="td-left wrap">
                      {v.productLine.precision} · {formatInt(v.productLine.maxContext)} · {formatInt(v.productLine.maxOutput)} · {v.productLine.capabilities.join('/')}
                    </td>
                    <td className="td-left wrap">{v.productLine.qualityThreshold}</td>
                    <td>
                      <StatusBadge status={v.lifecycle} label={v.deliveryLabel} tone={v.deliveryLabel === '正常' ? 'green' : v.deliveryLabel === '降级' || v.deliveryLabel === '待投产' ? 'amber' : v.deliveryLabel === '不可用' ? 'red' : 'gray'} />
                    </td>
                    <td>
                      <RiskBadge label={v.healthLabel} />
                    </td>
                    <td>
                      {v.healthyLineCount} / {v.boundLineCount}
                    </td>
                    <td className="num">
                      <VecInline v={v.standard} />
                    </td>
                    <td className="num">
                      <VecInline v={v.effective} />
                    </td>
                    <td className="num">
                      {v.load.inputRate != null ? (
                        <span title={`当前小时 ${v.load.bucketStart || ''} 最新用量桶速率`}>
                          {formatInt(v.load.inputRate)} / {formatInt(v.load.outputRate)} · {formatPercent(v.load.utilization)}
                        </span>
                      ) : (
                        <span className="v4-muted">—</span>
                      )}
                    </td>
                    <td>
                      {v.risk.label === '正常' ? (
                        <Badge tone="green" dot>正常</Badge>
                      ) : (
                        <div className="v4-gap-8" style={{ alignItems: 'flex-end' }}>
                          <RiskBadge label={v.risk.label} />
                          {v.risk.gap.in + v.risk.gap.out > 0 ? <span className="v4-err-text v4-small">缺口 <VecInline v={v.risk.gap} /></span> : null}
                          {v.risk.demandGap.in + v.risk.demandGap.out > 0 ? <span className="v4-small">需求缺口 <VecInline v={v.risk.demandGap} /></span> : null}
                        </div>
                      )}
                    </td>
                    <td>
                      <div className="cell-actions">
                        <Btn size="sm" onClick={(e) => { e.stopPropagation(); setSelectedId(v.productLine.id); setTab('admission'); }} data-testid={`p10-detail-${v.productLine.id}`}>
                          详情
                        </Btn>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {selected ? (
        <div className="v4-detail-panel" data-testid="p10-detail">
          <div className="v4-detail-head">
            <div>
              <div className="v4-detail-title">
                {selected.productLine.code} · {selected.productLine.name}{' '}
                <StatusBadge status={selected.lifecycle} label={selected.deliveryLabel} tone={selected.deliveryLabel === '正常' ? 'green' : selected.deliveryLabel === '降级' || selected.deliveryLabel === '待投产' ? 'amber' : selected.deliveryLabel === '不可用' ? 'red' : 'gray'} />
                <RiskBadge label={`健康：${selected.healthLabel}`} />
              </div>
              <div className="v4-muted v4-small">
                模型版本 {selected.modelVersionLabel} · 精度 {selected.productLine.precision} · 上下文 {formatInt(selected.productLine.maxContext)} · 最大输出 {formatInt(selected.productLine.maxOutput)} · 更新 {fmtClock(selected.productLine.updatedAt)}
              </div>
            </div>
            <div className="v4-row">
              {writable && selected.lifecycle === '待投产' ? (
                <Btn
                  variant="primary"
                  data-testid="p10-enable"
                  onClick={() => run(() => productionActions.enableProductLine(selected.productLine.id), (pl) => `产品线 ${pl.code} 已启用`)}
                >
                  启用产品线
                </Btn>
              ) : null}
              {writable && selected.lifecycle !== '待投产' && selected.lifecycle !== '已停产' ? (
                <Btn variant="danger" data-testid="p10-stop" onClick={() => setStopOpen(true)}>
                  停止交付
                </Btn>
              ) : null}
              <Btn onClick={() => navigate(withQuery('/production/demands', { productLine: selected.productLine.id }))}>查看需求</Btn>
              <Btn onClick={() => navigate(withQuery('/production/ledger', { productLine: selected.productLine.id }))}>产能台账</Btn>
              <Btn onClick={() => navigate(withQuery('/scheduling/policies', { productLine: selected.productLine.id }))}>调度策略</Btn>
            </div>
          </div>

          {selected.deliveryLabel === '不可用' ? (
            <div className="v4-warn-box" data-testid="p10-unavailable">
              <strong>不可用：</strong>全部关联生产线失效（故障/暂停/未验收），产品线无法交付；已生成告警。请恢复健康产线或停止交付。
            </div>
          ) : null}
          {selected.deliveryLabel === '降级' ? (
            <div className="v4-warn-box" data-testid="p10-degraded">
              <strong>降级：</strong>部分关联产线失效或降级（健康产线 {selected.healthyLineCount}/{selected.boundLineCount}），仍按健康产线提供有效产能。
            </div>
          ) : null}

          <KVGrid cols={4}>
            <KV label="状态 / 健康">生命周期 {selected.lifecycle} · 交付 {selected.deliveryLabel} · 健康 {selected.healthLabel}</KV>
            <KV label="关联产线">健康 {selected.healthyLineCount} / 有效关联 {selected.boundLineCount}</KV>
            <KV label="标准 / 有效产能（输入 / 输出）">标准 <VecInline v={selected.standard} /> · 有效 <VecInline v={selected.effective} /></KV>
            <KV label="当前保障风险">
              {selected.risk.label === '正常' ? '正常' : `${selected.risk.label}：缺口 `}<VecInline v={selected.risk.gap} /> · 剩余 <VecInline v={selected.risk.remaining} /> · 需求缺口 <VecInline v={selected.risk.demandGap} />
            </KV>
          </KVGrid>

          <Tabs
            value={tab}
            onChange={setTab}
            items={[
              { key: 'admission', label: '准入与产线' },
              { key: 'customers', label: '客户与保障', count: selected.customers.length },
              { key: 'policy', label: '调度' },
              { key: 'monitor', label: '监控' },
              { key: 'cost', label: '成本' },
            ]}
          />

          {tab === 'admission' ? (
            <div className="v4-stack" data-testid="p10-tab-admission">
              <div>
                <h3 className="v4-h3">已关联产线（{selected.lines.length}）</h3>
                {selected.lines.length === 0 ? (
                  <div className="v4-subtle-box">暂无有效关联生产线。请从下方候选产线接入。</div>
                ) : (
                  <div className="v4-table-wrap">
                    <table className="v4-table">
                      <thead>
                        <tr>
                          <th className="th-left">生产线</th>
                          <th className="th-left">生效时间 / 依据</th>
                          <th className="th-left">准入复核（逐条）</th>
                          <th>标准 / 有效</th>
                          <th>健康</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selected.lines.map((row) => (
                          <tr key={row.line.id}>
                            <td className="td-left">
                              <strong>{row.line.code}</strong> {row.line.name}
                              <div className="v4-muted v4-small">{row.line.nodeModel} · 集群 {row.line.clusterId} · 组 {row.line.groupIds.join('/')}</div>
                            </td>
                            <td className="td-left wrap">
                              {fmtMonthDayTime(row.binding?.effectiveFrom || row.line.createdAt)}
                              <div className="v4-muted v4-small">{row.binding?.basis || '—'}</div>
                            </td>
                            <td className="td-left wrap">
                              <div className="v4-chip-row">
                                {row.admission.checks.map((c) => (
                                  <span key={c.key} className={`v4-chip ${c.pass ? 'is-on' : ''}`} title={c.reason} style={!c.pass ? { background: 'var(--v4-red-weak)', color: '#a52a2a', borderColor: '#f0bcbc' } : undefined}>
                                    {c.pass ? '✓' : '✗'} {c.label}
                                  </span>
                                ))}
                              </div>
                              {row.admission.failures.length > 0 ? <ErrorList errors={row.admission.failures} /> : null}
                            </td>
                            <td className="num">
                              <VecInline v={row.standard} />
                              <div className="v4-small v4-muted">有效 <VecInline v={row.effective} /></div>
                            </td>
                            <td>{row.healthy ? <Badge tone="green" dot>健康</Badge> : <Badge tone="red" dot>{row.line.health}</Badge>}</td>
                            <td>
                              <div className="cell-actions">
                                <Btn size="sm" onClick={() => navigate(withQuery('/production/lines', { line: row.line.id }))}>
                                  查看产线
                                </Btn>
                                {writable ? (
                                  <Btn size="sm" variant="danger" data-testid={`p10-unbind-${row.line.id}`} onClick={() => { setUnbindLineId(row.line.id); setUnbindReason(''); }}>
                                    移出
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
              </div>

              <div>
                <h3 className="v4-h3">候选生产线准入检查（逐条说明不符原因）</h3>
                <div className="v4-muted v4-small" style={{ marginBottom: 6 }}>
                  同一生产线不能同时关联两条产品线；准入核对：权重精度、上下文、输出、能力集、质量报告、标准基线、健康与验收、镜像与配方发布。
                </div>
                {selected.candidates.length === 0 ? (
                  <div className="v4-subtle-box">暂无候选生产线（所有生产线均已关联或已归档）。可前往 P11 生产线 新建产线。</div>
                ) : (
                  <div className="v4-table-wrap">
                    <table className="v4-table" data-testid="p10-candidates">
                      <thead>
                        <tr>
                          <th className="th-left">候选生产线</th>
                          <th className="th-left">准入检查</th>
                          <th className="th-left">不符原因</th>
                          <th>操作</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selected.candidates.map(({ line, admission }) => (
                          <tr key={line.id}>
                            <td className="td-left">
                              <strong>{line.code}</strong> {line.name}
                              <div className="v4-muted v4-small">{line.nodeModel} · {line.status} / {line.health} · 配方 {line.recipeVersionId}</div>
                            </td>
                            <td className="td-left wrap">
                              {admission.checks.map((c) => (
                                <div key={c.key} className="v4-small" style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                                  <PassBadge pass={c.pass}>{c.pass ? '通过' : '不符'}</PassBadge>
                                  <span style={{ color: c.pass ? undefined : 'var(--v4-red)' }}>
                                    <strong>{c.label}</strong>：{c.reason}
                                  </span>
                                </div>
                              ))}
                            </td>
                            <td className="td-left wrap">
                              {admission.failures.length === 0 ? (
                                <span className="v4-ok-text">全部准入项通过，可接入</span>
                              ) : (
                                <ErrorList errors={admission.failures} />
                              )}
                            </td>
                            <td>
                              <div className="cell-actions">
                                {writable ? (
                                  <Btn
                                    size="sm"
                                    variant={admission.ok ? 'primary' : 'default'}
                                    disabled={!admission.ok}
                                    data-testid={`p10-bind-${line.id}`}
                                    onClick={() => run(() => productionActions.bindLineToProductLine(selected.productLine.id, line.id, { reason: '产品线准入检查通过' }), (b) => `已接入 ${line.code}（关联 ${b.id}）`)}
                                  >
                                    接入产线
                                  </Btn>
                                ) : null}
                                <Btn size="sm" onClick={() => navigate(withQuery('/production/lines', { line: line.id }))}>
                                  查看产线
                                </Btn>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {selected.bindingsHistory.some((b) => b.status === 'ended') ? (
                <div>
                  <h3 className="v4-h3">历史关联（保留时间段与原因）</h3>
                  <div className="v4-subtle-box">
                    {selected.bindingsHistory
                      .filter((b) => b.status === 'ended')
                      .map((b) => (
                        <div key={b.id}>
                          {b.productionLineId} · {fmtMonthDayTime(b.effectiveFrom)} → {b.effectiveTo ? fmtMonthDayTime(b.effectiveTo) : '—'} · 原因：{b.endedReason || '—'} · {b.basis}
                        </div>
                      ))}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {tab === 'customers' ? (
            <div className="v4-stack" data-testid="p10-tab-customers">
              <div className="v4-subtle-box">客户是保障主体。以下为已确认/未来保障（按时段预留输入/输出能力）；无客户租金分摊或销售金额。</div>
              {selected.customers.length === 0 ? (
                <div className="v4-subtle-box">暂无生效/未来保障记录。</div>
              ) : (
                <div className="v4-table-wrap">
                  <table className="v4-table">
                    <thead>
                      <tr>
                        <th className="th-left">客户</th>
                        <th>保障输入 / 输出（Token/s）</th>
                        <th>状态</th>
                        <th className="th-left">时段</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selected.customers.map((c) => (
                        <tr key={`${c.customerId}-${c.startIso}-${c.endIso}`}>
                          <td className="td-left">
                            <strong>{c.code}</strong> {c.name}
                          </td>
                          <td className="num">
                            <VecInline v={c.guaranteed} />
                          </td>
                          <td>
                            <StatusBadge status={c.status} />
                          </td>
                          <td className="td-left">
                            {fmtMonthDayTime(c.startIso)} – {fmtMonthDayTime(c.endIso)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="v4-row">
                <Btn onClick={() => navigate(withQuery('/production/demands', { productLine: selected.productLine.id }))}>查看该产品线需求（{selected.demands.length}）</Btn>
                <Btn onClick={() => navigate(withQuery('/production/ledger', { productLine: selected.productLine.id }))}>查看产能台账</Btn>
              </div>
            </div>
          ) : null}

          {tab === 'policy' ? (
            <div className="v4-stack" data-testid="p10-tab-policy">
              {selected.policy ? (
                <div className="v4-subtle-box">
                  <div>
                    <strong>生效策略</strong>：{strategyLabel(selected.policy.strategy)} · v{selected.policy.version} · 更新 {fmtMonthDayTime(selected.policy.updatedAt)}（{selected.policy.updatedBy}）
                  </div>
                  <div>
                    目标生产线：
                    {selected.policy.targets.map((t) => `${t.lineId}${selected.policy?.strategy === 'weighted' ? `×${t.weight ?? 1}` : ''}`).join('、')}
                  </div>
                </div>
              ) : (
                <div className="v4-warn-box">未配置生效调度策略。发布策略并至少有一个健康可接流目标后方可启用产品线。</div>
              )}
              <div className="v4-row">
                <Btn onClick={() => navigate(withQuery('/scheduling/policies', { productLine: selected.productLine.id }))}>配置 / 查看调度策略（P16）</Btn>
                <Btn onClick={() => navigate('/scheduling/gateway')}>推理网关（P15）</Btn>
              </div>
            </div>
          ) : null}

          {tab === 'monitor' ? (
            <div className="v4-stack" data-testid="p10-tab-monitor">
              <KVGrid cols={3}>
                <KV label="有效产能（标准条件）"><VecInline v={selected.effective} /> Token/s</KV>
                <KV label="当前负载（最新用量桶）">
                  {selected.load.inputRate != null ? (
                    <>
                      输入 {formatInt(selected.load.inputRate)} / 输出 {formatInt(selected.load.outputRate)} Token/s · 利用率 {formatPercent(selected.load.utilization)}
                    </>
                  ) : (
                    <Muted>—（当前小时无用量样本）</Muted>
                  )}
                </KV>
                <KV label="实时可持续产能 R">待评估（首期未建模；实时风险缺口待评估）</KV>
              </KVGrid>
              <div className="v4-row">
                <Btn onClick={() => navigate(withQuery('/monitoring/products', { productLine: selected.productLine.id }))}>产品线监控（P21）</Btn>
                <Btn onClick={() => navigate(withQuery('/production/lines', { productLine: selected.productLine.id }))}>查看生产线</Btn>
              </div>
              {selected.lines.some((l) => !l.healthy) ? (
                <div className="v4-warn-box">
                  失效产线：
                  {selected.lines.filter((l) => !l.healthy).map((l) => `${l.line.code}（${l.line.status}/${l.line.health}）`).join('、')}
                </div>
              ) : null}
            </div>
          ) : null}

          {tab === 'cost' ? (
            <ProductLineCostTab state={state} lines={selected.lines.map((l) => l.line.id)} />
          ) : null}
        </div>
      ) : null}

      <Modal
        open={createOpen}
        title="新建产品线"
        width={640}
        onClose={() => setCreateOpen(false)}
        testId="p10-create-modal"
        footer={
          <div className="v4-row">
            <Btn onClick={() => setCreateOpen(false)}>取消</Btn>
            <Btn variant="primary" data-testid="p10-create-submit" onClick={submitCreate}>
              创建（待投产）
            </Btn>
          </div>
        }
      >
        <div className="v4-form-grid">
          <Field label="产品线编码" hint="留空自动生成 PLxx">
            <input className="v4-input" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="自动" data-testid="p10-form-code" />
          </Field>
          <Field label="名称" required>
            <input className="v4-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="如：通用文本生成产品线" data-testid="p10-form-name" />
          </Field>
          <Field label="模型版本" required>
            <select className="v4-select" value={form.modelVersionId} onChange={(e) => {
              const mv = textModelVersions.find((x) => x.id === e.target.value);
              const w = mv ? state.weights.find((x) => x.modelVersionId === mv.id) : undefined;
              setForm({
                ...form,
                modelVersionId: e.target.value,
                precision: w?.precision || form.precision,
                maxContext: String(mv?.maxContext || form.maxContext),
                maxOutput: String(mv?.maxOutput || form.maxOutput),
                capabilities: (mv?.capabilities || []).join('、'),
              });
            }} data-testid="p10-form-mv">
              <option value="">请选择文本生成模型版本</option>
              {textModelVersions.map((mv) => {
                const m = state.models.find((x) => x.id === mv.modelId);
                return (
                  <option key={mv.id} value={mv.id}>
                    {mv.id} · {m?.name || mv.modelId} {mv.version}
                  </option>
                );
              })}
            </select>
          </Field>
          <Field label="权重精度要求" hint="如 BF16 / FP8">
            <input className="v4-input" value={form.precision} onChange={(e) => setForm({ ...form, precision: e.target.value })} data-testid="p10-form-precision" />
          </Field>
          <Field label="最大上下文" hint="正整数 Token">
            <input className="v4-input" value={form.maxContext} onChange={(e) => setForm({ ...form, maxContext: e.target.value })} />
          </Field>
          <Field label="最大输出" hint="正整数 Token">
            <input className="v4-input" value={form.maxOutput} onChange={(e) => setForm({ ...form, maxOutput: e.target.value })} />
          </Field>
          <Field label="能力集" hint="用、或逗号分隔" className="span-2">
            <input className="v4-input" value={form.capabilities} onChange={(e) => setForm({ ...form, capabilities: e.target.value })} />
          </Field>
          <Field label="质量阈值" className="span-2">
            <input className="v4-input" value={form.qualityThreshold} onChange={(e) => setForm({ ...form, qualityThreshold: e.target.value })} />
          </Field>
          <Field label="备注" className="span-2">
            <input className="v4-input" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </Field>
        </div>
        <div className="v4-subtle-box" style={{ marginTop: 10 }}>
          产品线创建后为「待投产」。需接入至少一条准入合格的生产线，并在 P16 发布有效调度策略后启用；启用前不贡献全厂有效产能。
        </div>
      </Modal>

      <Modal
        open={!!unbindLineId}
        title="移出产线"
        width={520}
        onClose={() => setUnbindLineId(null)}
        testId="p10-unbind-modal"
        footer={
          <div className="v4-row">
            <Btn onClick={() => setUnbindLineId(null)}>取消</Btn>
            <Btn variant="danger" data-testid="p10-unbind-confirm" onClick={doUnbind}>
              确认移出
            </Btn>
          </div>
        }
      >
        <div className="v4-subtle-box" style={{ marginBottom: 10 }}>
          移出前逐窗复算已确认保障：若会新增或扩大已确认缺口，将阻止操作并提示受影响客户与窗口；需先补充供给或显式调整/释放保障。移出后保留历史时间段与成本归属。
        </div>
        <Field label="移出原因">
          <input className="v4-input" value={unbindReason} onChange={(e) => setUnbindReason(e.target.value)} placeholder="如：调整产品线聚合" data-testid="p10-unbind-reason" />
        </Field>
      </Modal>

      <Modal
        open={stopOpen}
        title="停止产品线交付"
        width={520}
        onClose={() => setStopOpen(false)}
        testId="p10-stop-modal"
        footer={
          <div className="v4-row">
            <Btn onClick={() => setStopOpen(false)}>取消</Btn>
            <Btn variant="danger" data-testid="p10-stop-confirm" onClick={doStop}>
              确认停止交付
            </Btn>
          </div>
        }
      >
        <div className="v4-warn-box" style={{ marginBottom: 10 }}>
          停止交付前将逐窗复算已确认保障；存在生效/未来保障导致缺口时阻止操作。停止后产品线状态为「已停产」，关联历史保留，需重新接入并启用才能恢复。
        </div>
        <Field label="停止原因">
          <input className="v4-input" value={stopReason} onChange={(e) => setStopReason(e.target.value)} placeholder="如：业务下线 / 规格变更重评" data-testid="p10-stop-reason" />
        </Field>
      </Modal>
    </div>
  );
}

function ProductLineCostTab({ state, lines }: { state: ReturnType<typeof usePageState>['state']; lines: string[] }) {
  const costs = lines
    .map((id) => ({ id, cost: productionSelectors.lineCost(state, id) }))
    .filter((x): x is { id: string; cost: NonNullable<ReturnType<typeof productionSelectors.lineCost>> } => !!x.cost);
  const total = costs.reduce(
    (acc, x) => ({
      production: acc.production + x.cost.production,
      fault: acc.fault + x.cost.fault,
      idle: acc.idle + x.cost.idle,
      maintenance: acc.maintenance + x.cost.maintenance,
      qa: acc.qa + x.cost.qa,
      total: acc.total + x.cost.total,
      cardHours: acc.cardHours + x.cost.cardHours,
    }),
    { production: 0, fault: 0, idle: 0, maintenance: 0, qa: 0, total: 0, cardHours: 0 },
  );
  return (
    <div className="v4-stack" data-testid="p10-tab-cost">
      <div className="v4-subtle-box">产品线成本 = 关联期间生产线的生产成本之和（唯一来源在租节点租金）。未关联生产线不归属产品线；客户/请求不摊租金。</div>
      {costs.length === 0 ? (
        <div className="v4-subtle-box">暂无关联产线的成本归集。</div>
      ) : (
        <div className="v4-table-wrap">
          <table className="v4-table">
            <thead>
              <tr>
                <th className="th-left">生产线</th>
                <th>当前小时租金</th>
                <th>生产成本</th>
                <th>故障成本</th>
                <th>闲置 / 维护 / 评测</th>
                <th>卡时</th>
              </tr>
            </thead>
            <tbody>
              {costs.map(({ id, cost }) => (
                <tr key={id}>
                  <td className="td-left">
                    <strong>{id}</strong>
                  </td>
                  <td className="num">{formatMoney(cost.hourlyRent)}</td>
                  <td className="num">{formatMoney(cost.production)}</td>
                  <td className="num">{formatMoney(cost.fault)}</td>
                  <td className="num">{formatMoney(cost.idle + cost.maintenance + cost.qa)}</td>
                  <td className="num">{cost.cardHours.toFixed(1)} 卡时</td>
                </tr>
              ))}
              <tr>
                <td className="td-left">
                  <strong>合计（当前小时）</strong>
                </td>
                <td className="num">{formatMoney(costs.reduce((a, x) => a + x.cost.hourlyRent, 0))}</td>
                <td className="num">{formatMoney(total.production)}</td>
                <td className="num">{formatMoney(total.fault)}</td>
                <td className="num">{formatMoney(total.idle + total.maintenance + total.qa)}</td>
                <td className="num">{total.cardHours.toFixed(1)} 卡时</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      <div className="v4-row">
        <Btn onClick={() => navigate(withQuery('/analytics/cost', { productLine: lines[0] || '' }))}>成本分析（P27）</Btn>
        <span className="v4-muted v4-small">时窗 {fmtClock(costs[0]?.cost.windowStart || state.clock)} 起 1 小时；单位成本见 P14/P27。</span>
      </div>
    </div>
  );
}