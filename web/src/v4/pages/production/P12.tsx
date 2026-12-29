import { useEffect, useMemo, useState } from 'react';
import { PageHeader, Panel, Btn, Tabs, Badge, StatusBadge, EmptyState, Field, Modal, Metric } from '../../components/ui';
import { productionActions, productionSelectors } from '../../mock/production';
import { navigate, withQuery } from '../../router';
import { fmtClock, fmtMonthDayTime, formatInt, formatMs, formatPercent, formatVec } from '../../format';
import {
  canWrite,
  ErrorList,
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

export default function P12Page() {
  const { state, role } = usePageState();
  const query = useQuery();
  const writable = canWrite(role);
  const { notice, setNotice, clear, run } = useActionNotice();
  const [selectedId, setSelectedId] = useState(query.get('customer') || query.get('focus') || '');
  const [tab, setTab] = useState('basic');
  const [keyword, setKeyword] = useState('');
  const [modal, setModal] = useState<'create' | 'edit' | null>(null);
  const [disableOpen, setDisableOpen] = useState(false);
  const [disableReason, setDisableReason] = useState('');
  const [form, setForm] = useState({
    code: '',
    name: '',
    type: '外部客户' as '外部客户' | '内部客户',
    source: '人工登记',
    externalId: '',
    note: '',
    authorizedProductLines: ['*'] as string[],
  });

  const qid = query.get('customer') || query.get('focus') || '';
  useEffect(() => {
    if (qid) setSelectedId(qid);
  }, [qid]);

  const views = useMemo(() => productionSelectors.customerViews(state), [state]);
  const filtered = useMemo(() => {
    const k = keyword.trim().toLowerCase();
    if (!k) return views;
    return views.filter((v) => `${v.customer.code} ${v.customer.name} ${v.customer.type} ${v.customer.source} ${v.customer.externalId || ''} ${v.customer.status}`.toLowerCase().includes(k));
  }, [views, keyword]);
  const selected = selectedId ? productionSelectors.customerView(state, selectedId) : null;
  const plOptions = state.productLines;

  const openCreate = () => {
    setForm({ code: '', name: '', type: '外部客户', source: '人工登记', externalId: '', note: '', authorizedProductLines: ['*'] });
    setModal('create');
  };
  const openEdit = () => {
    if (!selected) return;
    setForm({
      code: selected.customer.code,
      name: selected.customer.name,
      type: selected.customer.type,
      source: selected.customer.source,
      externalId: selected.customer.externalId || '',
      note: selected.customer.note || '',
      authorizedProductLines: selected.authorizedProductLines.length ? [...selected.authorizedProductLines] : ['*'],
    });
    setModal('edit');
  };
  const dedupe = useMemo(() => {
    if (!form.externalId.trim()) return null;
    return productionSelectors.customerDedupCheck(state, form.source.trim() || '人工登记', form.externalId.trim(), modal === 'edit' ? selected?.customer.id : undefined);
  }, [state, form.source, form.externalId, modal, selected]);

  const submitForm = () => {
    const auth = form.authorizedProductLines.includes('*') ? ['*'] : form.authorizedProductLines.filter((x) => x !== '*');
    const payload = {
      name: form.name.trim(),
      type: form.type,
      source: form.source.trim() || '人工登记',
      externalId: form.externalId.trim() || undefined,
      note: form.note.trim() || undefined,
      authorizedProductLines: auth,
    };
    if (modal === 'create') {
      const r = run(() => productionActions.createCustomer({ ...payload, code: form.code.trim() || undefined }), (c) => `客户 ${c.code} ${c.name} 已创建`);
      if (r) {
        setModal(null);
        setSelectedId(r.id);
        navigate(withQuery('/production/customers', { customer: r.id }));
      }
    } else if (selected) {
      const r = run(() => productionActions.updateCustomer(selected.customer.id, payload), (c) => `客户 ${c.code} 已更新`);
      if (r) setModal(null);
    }
  };

  const doDisable = () => {
    if (!selected) return;
    const r = run(() => productionActions.disableCustomer(selected.customer.id, disableReason.trim() || undefined), (c) => `客户 ${c.code} 已停用`);
    if (r) {
      setDisableOpen(false);
      setDisableReason('');
    }
  };

  return (
    <div className="v4-page" data-testid="page-P12">
      <PageHeader
        title="客户管理"
        subtitle="P12 · 生产管理"
        description="轻量客户档案；客户是保障主体。按来源 + 外部 ID 去重；停用前需处理生效中及未来保障；无客户租金分摊或销售金额。"
        actions={
          <div className="v4-row">
            <Badge tone="blue">客户 {views.length}</Badge>
            {writable ? (
              <Btn variant="primary" data-testid="p12-create" onClick={openCreate}>
                新增客户
              </Btn>
            ) : (
              <Badge tone="gray">查看者只读</Badge>
            )}
          </div>
        }
      />
      <NoticeBanner notice={notice} onClose={clear} />

      {views.length === 0 ? (
        <Panel title="暂无客户">
          <EmptyState
            title="还没有客户档案"
            description="手工登记客户以作为保障主体：填写编码、名称、类型、来源与外部 ID（同来源下外部 ID 唯一）。"
            action={writable ? <Btn variant="primary" onClick={openCreate}>新增客户</Btn> : undefined}
          />
        </Panel>
      ) : (
        <Panel
          title="客户列表"
          actions={
            <input className="v4-input" style={{ width: 220 }} placeholder="搜索编码/名称/来源/外部ID/状态" value={keyword} onChange={(e) => setKeyword(e.target.value)} data-testid="p12-search" />
          }
          padded={false}
        >
          <div className="v4-table-wrap" style={{ border: 0 }}>
            <table className="v4-table" data-testid="p12-table">
              <thead>
                <tr>
                  <th className="th-left">编码</th>
                  <th className="th-left">名称</th>
                  <th className="th-left">类型</th>
                  <th className="th-left">来源 / 外部 ID</th>
                  <th>状态</th>
                  <th>需求数</th>
                  <th>保障（生效/未来）</th>
                  <th className="th-left">处理量 / 成功率</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((v) => (
                  <tr
                    key={v.customer.id}
                    className={`is-clickable ${selectedId === v.customer.id ? 'is-selected' : ''}`}
                    data-testid={`p12-row-${v.customer.id}`}
                    onClick={() => {
                      setSelectedId(v.customer.id);
                      setTab('basic');
                      navigate(withQuery('/production/customers', { customer: v.customer.id }), { replace: true });
                    }}
                  >
                    <td className="td-left"><strong>{v.customer.code}</strong></td>
                    <td className="td-left">{v.customer.name}</td>
                    <td className="td-left">{v.customer.type}</td>
                    <td className="td-left">
                      {v.customer.source}
                      <div className="v4-muted v4-small">{v.customer.externalId || '—'}</div>
                    </td>
                    <td><StatusBadge status={v.customer.status} /></td>
                    <td className="num">{v.demands.length}</td>
                    <td className="num">
                      {v.reservations.filter((r) => r.derivedStatus === '生效').length} / {v.reservations.filter((r) => r.derivedStatus === '未来生效').length}
                      {v.activeFutureGuarantees.length > 0 ? <div className="v4-small v4-muted">待处理 {v.activeFutureGuarantees.length}</div> : null}
                    </td>
                    <td className="td-left">
                      {formatInt(v.stats.processed)} Token · {v.stats.successRate != null ? formatPercent(v.stats.successRate) : '—'}
                    </td>
                    <td>
                      <div className="cell-actions">
                        <Btn size="sm" data-testid={`p12-detail-${v.customer.id}`} onClick={(e) => { e.stopPropagation(); setSelectedId(v.customer.id); setTab('basic'); }}>
                          详情
                        </Btn>
                        {writable ? (
                          <Btn
                            size="sm"
                            data-testid={`p12-demand-${v.customer.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              navigate(withQuery('/production/demands', { customer: v.customer.id }));
                            }}
                          >
                            发起需求
                          </Btn>
                        ) : null}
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
        <div className="v4-detail-panel" data-testid="p12-detail">
          <div className="v4-detail-head">
            <div>
              <div className="v4-detail-title">
                {selected.customer.code} · {selected.customer.name} <StatusBadge status={selected.customer.status} />
                <Badge tone="blue">{selected.customer.type}</Badge>
                <Badge tone="gray">保障主体</Badge>
              </div>
              <div className="v4-muted v4-small">
                来源 {selected.customer.source} · 外部 ID {selected.customer.externalId || '—'} · 创建 {fmtClock(selected.customer.createdAt)}
              </div>
            </div>
            <div className="v4-row">
              {writable ? (
                <>
                  <Btn data-testid="p12-edit" onClick={openEdit}>编辑</Btn>
                  <Btn variant="primary" data-testid="p12-start-demand" onClick={() => navigate(withQuery('/production/demands', { customer: selected.customer.id }))}>
                    发起需求（沿用客户上下文）
                  </Btn>
                  {selected.customer.status === '正常' ? (
                    <Btn variant="danger" data-testid="p12-disable" onClick={() => { setDisableReason(''); setDisableOpen(true); }}>
                      停用
                    </Btn>
                  ) : (
                    <Btn variant="primary" data-testid="p12-enable" onClick={() => run(() => productionActions.enableCustomer(selected.customer.id), '客户已重新启用')}>
                      重新启用
                    </Btn>
                  )}
                </>
              ) : (
                <Badge tone="gray">查看者只读</Badge>
              )}
            </div>
          </div>

          <Tabs
            value={tab}
            onChange={setTab}
            items={[
              { key: 'basic', label: '基本信息' },
              { key: 'demands', label: '生产需求', count: selected.demands.length },
              { key: 'guarantees', label: '产能保障', count: selected.reservations.length },
              { key: 'stats', label: '生产统计' },
              { key: 'quality', label: '质量统计' },
            ]}
          />

          {tab === 'basic' ? (
            <div data-testid="p12-tab-basic">
              <KVGrid cols={3}>
                <KV label="客户编码 / 名称">{selected.customer.code} · {selected.customer.name}</KV>
                <KV label="类型 / 状态">{selected.customer.type} · {selected.customer.status}</KV>
                <KV label="来源 / 外部 ID">{selected.customer.source} · {selected.customer.externalId || '—'}</KV>
                <KV label="授权访问产品线">
                  {selected.authorizedProductLines.includes('*') ? '全部产品线（默认）' : selected.authorizedProductLines.map((id) => state.productLines.find((p) => p.id === id)?.code || id).join('、') || '无（模拟调用将被越权拒绝）'}
                </KV>
                <KV label="需求 / 保障">需求 {selected.demands.length} 条 · 保障记录 {selected.reservations.length} 条</KV>
                <KV label="备注">{selected.customer.note || '—'}</KV>
              </KVGrid>
              {selected.dedupeConflict ? (
                <div className="v4-warn-box">检测到来源 + 外部 ID 冲突：与 {selected.dedupeConflict.code} {selected.dedupeConflict.name} 重复，请修正来源或外部 ID。</div>
              ) : null}
              <div className="v4-subtle-box" style={{ marginTop: 8 }}>
                客户是保障主体；租金分摊与销售金额不在本首期范围（按客户及产品线汇总生产记录，消费账单由 MaaS 解释）。
              </div>
            </div>
          ) : null}

          {tab === 'demands' ? (
            <div data-testid="p12-tab-demands">
              {selected.demands.length === 0 ? (
                <div className="v4-subtle-box">暂无生产需求。<button type="button" className="v4-linkbtn" onClick={() => navigate(withQuery('/production/demands', { customer: selected.customer.id }))}>发起需求</button></div>
              ) : (
                <div className="v4-table-wrap">
                  <table className="v4-table">
                    <thead>
                      <tr>
                        <th className="th-left">需求</th>
                        <th className="th-left">产品线</th>
                        <th>模式</th>
                        <th>申请（输入/输出）</th>
                        <th className="th-left">时段</th>
                        <th>状态</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selected.demands.map((d) => (
                        <tr key={d.demand.id}>
                          <td className="td-left"><strong>{d.demand.id}</strong><div className="v4-muted v4-small">{d.demand.date} {d.demand.startTime}–{d.demand.endTime}</div></td>
                          <td className="td-left">{d.productLineCode}</td>
                          <td>{d.modeLabel}</td>
                          <td className="num"><VecInline v={d.demand.evaluated ?? d.demand.requested} /></td>
                          <td className="td-left">{d.effectiveSchedule || `${d.demand.date} ${d.demand.startTime}–${d.demand.endTime}`}</td>
                          <td>
                            <StatusBadge status={d.statusKey} label={d.displayStatus} tone={d.statusTone} />
                            {d.riskFlag ? <div><RiskBadge label={d.riskFlag} /></div> : null}
                          </td>
                          <td>
                            <Btn size="sm" onClick={() => navigate(withQuery('/production/demands', { demand: d.demand.id }))}>查看需求</Btn>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}

          {tab === 'guarantees' ? (
            <div data-testid="p12-tab-guarantees">
              {selected.reservations.length === 0 ? (
                <div className="v4-subtle-box">暂无保障记录。</div>
              ) : (
                <div className="v4-table-wrap">
                  <table className="v4-table">
                    <thead>
                      <tr>
                        <th className="th-left">保障记录</th>
                        <th className="th-left">产品线</th>
                        <th>保障（输入/输出）</th>
                        <th className="th-left">时段（左闭右开）</th>
                        <th>状态</th>
                        <th className="th-left">供给依据 / 变更释放</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selected.reservations.map((r) => (
                        <tr key={r.id}>
                          <td className="td-left"><strong>{r.id}</strong><div className="v4-muted v4-small">需求 {r.demandId}</div></td>
                          <td className="td-left">{r.productLineCode}</td>
                          <td className="num"><VecInline v={r.guaranteed} /></td>
                          <td className="td-left">[{fmtMonthDayTime(r.startIso)}, {fmtMonthDayTime(r.endIso)})</td>
                          <td><StatusBadge status={r.derivedStatus} /></td>
                          <td className="td-left wrap">
                            {r.supplyBasis}
                            {r.releaseReason ? <div className="v4-small v4-muted">释放原因：{r.releaseReason}{r.releasedFromIso ? `（自 ${fmtMonthDayTime(r.releasedFromIso)} 起）` : ''}</div> : null}
                            {r.changeCount > 0 ? <div className="v4-small v4-muted">已变更 {r.changeCount} 次</div> : null}
                          </td>
                          <td>
                            <Btn size="sm" onClick={() => navigate(withQuery('/production/ledger', { productLine: r.productLineId }))}>台账</Btn>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="v4-subtle-box" style={{ marginTop: 8 }}>
                已预留不代表运行时保供：已预留，网关未启用客户优先调度；基础网关不执行客户级抢占、优先调度或严格吞吐兜底。
              </div>
            </div>
          ) : null}

          {tab === 'stats' ? (
            <div data-testid="p12-tab-stats">
              <div className="v4-metric-grid" style={{ marginBottom: 10 }}>
                <Metric label="请求数（统计口径）" value={<span className="v4-big-num">{formatInt(selected.stats.requests)}</span>} sub="按客户汇总用量与请求样本" />
                <Metric label="Token 处理量（输入+输出）" value={<span className="v4-big-num">{formatInt(selected.stats.processed)}</span>} sub={`输入 ${formatInt(selected.stats.input)}（命中 ${formatInt(selected.stats.hit)} / 未命中 ${formatInt(selected.stats.missInput)}）· 输出 ${formatInt(selected.stats.output)}`} />
                <Metric label="成功率" value={<span className="v4-big-num">{selected.stats.successRate != null ? formatPercent(selected.stats.successRate) : '—'}</span>} sub={`成功 ${formatInt(selected.stats.success)} · 失败 ${formatInt(selected.stats.failed)}`} />
                <Metric label="平均 TTFT / TPOT" value={<span className="v4-big-num">{formatMs(selected.stats.avgTtftMs)}</span>} sub={`TPOT ${formatMs(selected.stats.avgTpotMs)} · 无样本显示 —`} />
              </div>
              <div className="v4-subtle-box">
                生产统计含已知失败/重试工作量（按请求、尝试与片段去重）；客户交付视图仅列确认交付。客户不参与租金分摊或销售金额核算。
              </div>
            </div>
          ) : null}

          {tab === 'quality' ? (
            <div data-testid="p12-tab-quality">
              <KVGrid cols={4}>
                <KV label="成功率（样本）">{selected.quality.successRate != null ? formatPercent(selected.quality.successRate) : '—'}（{selected.quality.samples} 次请求）</KV>
                <KV label="超时率">{selected.quality.timeoutRate != null ? formatPercent(selected.quality.timeoutRate) : '—'}</KV>
                <KV label="异常中断率">{selected.quality.interruptedRate != null ? formatPercent(selected.quality.interruptedRate) : '—'}</KV>
                <KV label="平均 TTFT / TPOT">{formatMs(selected.quality.avgTtftMs)} / {formatMs(selected.quality.avgTpotMs)}</KV>
              </KVGrid>
              <div className="v4-subtle-box" style={{ marginTop: 8 }}>
                质量统计基于该客户请求样本（成功/失败/超时/中断与延迟）；模型效果评测结论见 P09/P26。无样本时指标显示“—”，不以零替代。
              </div>
              <div className="v4-row" style={{ marginTop: 8 }}>
                <Btn onClick={() => navigate(withQuery('/scheduling/requests', { customer: selected.customer.id }))}>查看该客户请求记录（P17）</Btn>
                <Btn onClick={() => navigate(withQuery('/analytics/customers', { customer: selected.customer.id }))}>客户分析（P28）</Btn>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <Modal
        open={!!modal}
        title={modal === 'create' ? '新增客户' : '编辑客户'}
        width={620}
        onClose={() => setModal(null)}
        testId="p12-form-modal"
        footer={
          <div className="v4-row">
            <Btn onClick={() => setModal(null)}>取消</Btn>
            <Btn variant="primary" data-testid="p12-form-submit" disabled={!form.name.trim() || !!dedupe} onClick={submitForm}>
              {modal === 'create' ? '保存客户' : '保存修改'}
            </Btn>
          </div>
        }
      >
        <div className="v4-form-grid">
          <Field label="客户编码" hint={modal === 'create' ? '留空自动生成 Cxx' : '编码创建后不可修改'}>
            <input className="v4-input" value={form.code} disabled={modal === 'edit'} onChange={(e) => setForm({ ...form, code: e.target.value })} data-testid="p12-form-code" placeholder="自动" />
          </Field>
          <Field label="客户名称" required>
            <input className="v4-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} data-testid="p12-form-name" />
          </Field>
          <Field label="客户类型">
            <select className="v4-select" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as '外部客户' | '内部客户' })} data-testid="p12-form-type">
              <option value="外部客户">外部客户</option>
              <option value="内部客户">内部客户</option>
            </select>
          </Field>
          <Field label="来源" hint="按来源 + 外部 ID 去重">
            <input className="v4-input" value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} data-testid="p12-form-source" />
          </Field>
          <Field label="外部 ID" error={dedupe ? `来源 + 外部 ID 重复：已存在客户 ${dedupe.code} ${dedupe.name}` : undefined} className="span-2">
            <input className="v4-input" value={form.externalId} onChange={(e) => setForm({ ...form, externalId: e.target.value })} placeholder="如 mvs-c-1003（可空）" data-testid="p12-form-external" />
          </Field>
          <Field label="授权访问产品线" hint="默认全部产品线；取消勾选全部可模拟越权拒绝" className="span-2">
            <div className="v4-chip-row">
              <label className="v4-check">
                <input
                  type="checkbox"
                  checked={form.authorizedProductLines.includes('*')}
                  onChange={(e) => setForm({ ...form, authorizedProductLines: e.target.checked ? ['*'] : (plOptions[0] ? [plOptions[0].id] : []) })}
                />
                全部产品线
              </label>
              {!form.authorizedProductLines.includes('*')
                ? plOptions.map((p) => (
                    <label key={p.id} className="v4-check">
                      <input
                        type="checkbox"
                        checked={form.authorizedProductLines.includes(p.id)}
                        onChange={(e) => setForm({ ...form, authorizedProductLines: e.target.checked ? [...form.authorizedProductLines, p.id] : form.authorizedProductLines.filter((x) => x !== p.id) })}
                      />
                      {p.code} {p.name}
                    </label>
                  ))
                : null}
            </div>
          </Field>
          <Field label="备注" className="span-2">
            <textarea className="v4-textarea" rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={disableOpen}
        title={`停用客户 ${selected?.customer.code || ''}`}
        width={560}
        onClose={() => setDisableOpen(false)}
        testId="p12-disable-modal"
        footer={
          <div className="v4-row">
            <Btn onClick={() => setDisableOpen(false)}>取消</Btn>
            <Btn variant="danger" data-testid="p12-disable-confirm" disabled={!!selected && selected.activeFutureGuarantees.length > 0} onClick={doDisable}>
              确认停用
            </Btn>
          </div>
        }
      >
        {selected && selected.activeFutureGuarantees.length > 0 ? (
          <div className="v4-warn-box" style={{ marginBottom: 10 }} data-testid="p12-disable-blockers">
            <strong>停用前需先处理生效中及未来保障：</strong>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {selected.activeFutureGuarantees.map((r) => (
                <li key={r.id}>
                  {r.id} · {r.productLineCode} · [{fmtMonthDayTime(r.startIso)}, {fmtMonthDayTime(r.endIso)}) · <VecInline v={r.guaranteed} /> · {r.derivedStatus}{' '}
                  <button type="button" className="v4-linkbtn" onClick={() => { setDisableOpen(false); navigate(withQuery('/production/ledger', { productLine: r.productLineId })); }}>
                    去台账变更/释放
                  </button>{' '}
                  <button type="button" className="v4-linkbtn" onClick={() => { setDisableOpen(false); navigate(withQuery('/production/demands', { demand: r.demandId })); }}>
                    去需求处理
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className="v4-subtle-box" style={{ marginBottom: 10 }}>该客户没有生效或未来的保障，可停用。停用后模拟调用将被拒绝并记录可追踪请求。</div>
        )}
        <Field label="停用原因">
          <input className="v4-input" value={disableReason} onChange={(e) => setDisableReason(e.target.value)} placeholder="如：合作终止 / 客户合并" data-testid="p12-disable-reason" />
        </Field>
        <ErrorList errors={[]} />
      </Modal>
    </div>
  );
}