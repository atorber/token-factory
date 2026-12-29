import { useEffect, useMemo, useState } from 'react';
import { PageHeader, Panel, Btn, Badge, StatusBadge, EmptyState, Field, Modal, Metric } from '../../components/ui';
import { productionActions, productionSelectors, validateDemandSpec, DEMAND_SAMPLE_C02, demandWindowList } from '../../mock/production';
import type { DemandRawSpec, Demand } from '../../mock/types';
import { beijingParts } from '../../mock/time';
import { navigate, withQuery } from '../../router';
import { fmtClock, fmtMonthDayTime, formatInt, formatVec, strategyLabel } from '../../format';
import {
  BoundaryNotice,
  canWrite,
  ErrorList,
  GATEWAY_BOUNDARY_NOTICE,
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

type RawType = DemandRawSpec['type'];

const RAW_TYPES: Array<{ key: RawType; label: string }> = [
  { key: 'token_per_s', label: 'Token/s（直接输入/输出）' },
  { key: 'rpm', label: 'RPM（每分钟请求数 × 平均 I/O）' },
  { key: 'tpm', label: 'TPM（每分钟总 Token × 比例）' },
  { key: 'concurrency', label: '并发请求数（并发 ÷ 平均持续秒数）' },
  { key: 'daily_tokens', label: '日均 Token 处理量（÷ 业务秒数 × 峰值系数）' },
];

interface FormState {
  customerId: string;
  productLineId: string;
  mode: 'guaranteed' | 'shared';
  date: string;
  endDate: string;
  startTime: string;
  endTime: string;
  rawType: RawType;
  input: string;
  output: string;
  rpm: string;
  inputPerReq: string;
  outputPerReq: string;
  tpm: string;
  inputRatio: string;
  outputRatio: string;
  concurrency: string;
  avgDurationSec: string;
  dailyTokens: string;
  businessSecondsPerDay: string;
  peakFactor: string;
  hitRate: string;
  supplyKey: string;
  qualityReq: string;
  note: string;
}

function defaults(state: ReturnType<typeof usePageState>['state']): FormState {
  const date = beijingParts(state.clock).dateStr;
  return {
    customerId: '',
    productLineId: state.productLines.find((p) => p.status !== '已停产')?.id || '',
    mode: 'guaranteed',
    date,
    endDate: '',
    startTime: '09:00',
    endTime: '18:00',
    rawType: 'rpm',
    input: '50000',
    output: '10000',
    rpm: '600',
    inputPerReq: '5000',
    outputPerReq: '1000',
    tpm: '3600000',
    inputRatio: '5',
    outputRatio: '1',
    concurrency: '20',
    avgDurationSec: '2',
    dailyTokens: '864000000',
    businessSecondsPerDay: '28800',
    peakFactor: '2',
    hitRate: '60',
    supplyKey: '',
    qualityReq: '效果评测通过；BF16；上下文 32K',
    note: '',
  };
}

function buildRawSpec(f: FormState): DemandRawSpec {
  const num = (s: string): number | undefined => {
    if (s.trim() === '') return undefined;
    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  };
  const hitRate = f.hitRate.trim() === '' ? undefined : Number(f.hitRate);
  switch (f.rawType) {
    case 'token_per_s':
      return { type: 'token_per_s', input: num(f.input), output: num(f.output) };
    case 'rpm':
      return { type: 'rpm', rpm: num(f.rpm), inputPerReq: num(f.inputPerReq), outputPerReq: num(f.outputPerReq), hitRate };
    case 'tpm':
      return { type: 'tpm', tpm: num(f.tpm), inputRatio: num(f.inputRatio), outputRatio: num(f.outputRatio), hitRate };
    case 'concurrency':
      return { type: 'concurrency', concurrency: num(f.concurrency), avgDurationSec: num(f.avgDurationSec), inputPerReq: num(f.inputPerReq), outputPerReq: num(f.outputPerReq), hitRate };
    case 'daily_tokens':
      return {
        type: 'daily_tokens',
        dailyTokens: num(f.dailyTokens),
        businessSecondsPerDay: num(f.businessSecondsPerDay),
        peakFactor: num(f.peakFactor),
        inputRatio: num(f.inputRatio),
        outputRatio: num(f.outputRatio),
        hitRate,
      };
    default:
      return { type: 'token_per_s', input: 0, output: 0 };
  }
}

function formFromDemand(state: ReturnType<typeof usePageState>['state'], d: Demand): FormState {
  const base = defaults(state);
  const r = d.rawSpec || { type: 'rpm' };
  const ext = productionSelectors.demandView(state, d.id)?.ext || {};
  return {
    ...base,
    customerId: d.customerId,
    productLineId: d.productLineId,
    mode: d.mode,
    date: d.date,
    endDate: ext.endDate || '',
    startTime: ext.startTime || d.startTime,
    endTime: ext.endTime || d.endTime,
    rawType: r.type || 'rpm',
    input: r.input != null ? String(r.input) : base.input,
    output: r.output != null ? String(r.output) : base.output,
    rpm: r.rpm != null ? String(r.rpm) : base.rpm,
    inputPerReq: r.inputPerReq != null ? String(r.inputPerReq) : (r.input != null ? String(r.input) : base.inputPerReq),
    outputPerReq: r.outputPerReq != null ? String(r.outputPerReq) : (r.output != null ? String(r.output) : base.outputPerReq),
    tpm: r.tpm != null ? String(r.tpm) : base.tpm,
    inputRatio: r.inputRatio != null ? String(r.inputRatio) : base.inputRatio,
    outputRatio: r.outputRatio != null ? String(r.outputRatio) : base.outputRatio,
    concurrency: r.concurrency != null ? String(r.concurrency) : base.concurrency,
    avgDurationSec: r.avgDurationSec != null ? String(r.avgDurationSec) : base.avgDurationSec,
    dailyTokens: r.dailyTokens != null ? String(r.dailyTokens) : base.dailyTokens,
    businessSecondsPerDay: r.businessSecondsPerDay != null ? String(r.businessSecondsPerDay) : base.businessSecondsPerDay,
    peakFactor: r.peakFactor != null ? String(r.peakFactor) : base.peakFactor,
    hitRate: r.hitRate != null ? String(r.hitRate) : base.hitRate,
    supplyKey: ext.supplyKey || '',
    qualityReq: d.qualityReq || base.qualityReq,
    note: d.note || '',
  };
}

export default function P13Page() {
  const { state, role } = usePageState();
  const query = useQuery();
  const writable = canWrite(role);
  const { notice, setNotice, clear, run } = useActionNotice();
  const [selectedId, setSelectedId] = useState(query.get('demand') || query.get('focus') || '');
  const [filterCustomer, setFilterCustomer] = useState(query.get('customer') || '');
  const [filterPL, setFilterPL] = useState(query.get('productLine') || '');
  const [filterMode, setFilterMode] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterKeyword, setFilterKeyword] = useState('');
  const [modal, setModal] = useState<{ kind: 'create' | 'change'; demandId?: string } | null>(null);
  const [form, setForm] = useState<FormState>(() => defaults(state));
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [ack, setAck] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');

  const views = useMemo(() => productionSelectors.demandViews(state), [state]);
  const qDemand = query.get('demand') || query.get('focus') || '';
  const qCustomer = query.get('customer') || '';
  const qPL = query.get('productLine') || '';
  useEffect(() => {
    if (qDemand) setSelectedId(qDemand);
  }, [qDemand]);
  useEffect(() => {
    if (qCustomer) {
      setFilterCustomer(qCustomer);
      if (!qDemand && state.customers.some((c) => c.id === qCustomer || c.code === qCustomer)) {
        const base = defaults(state);
        const c = state.customers.find((x) => x.id === qCustomer || x.code === qCustomer);
        setForm({ ...base, customerId: c?.id || '', productLineId: qPL || state.productLines.find((p) => p.status !== '已停产')?.id || '' });
        setModal({ kind: 'create' });
      }
    }
    if (qPL) setFilterPL(qPL);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qCustomer, qPL, qDemand]);

  const filtered = useMemo(() => {
    const k = filterKeyword.trim().toLowerCase();
    return views.filter((v) => {
      if (filterCustomer && v.demand.customerId !== filterCustomer && v.customerCode !== filterCustomer) return false;
      if (filterPL && v.demand.productLineId !== filterPL && v.productLineCode !== filterPL) return false;
      if (filterMode && v.demand.mode !== filterMode) return false;
      if (filterStatus) {
        if (filterStatus === '已到期') {
          if (v.statusKey !== '已到期' && v.statusKey !== '已失效') return false;
        } else if (v.statusKey !== filterStatus) return false;
      }
      if (k && !`${v.demand.id} ${v.customerCode} ${v.customerName} ${v.productLineCode}`.toLowerCase().includes(k)) return false;
      return true;
    });
  }, [views, filterCustomer, filterPL, filterMode, filterStatus, filterKeyword]);
  const selected = selectedId ? productionSelectors.demandView(state, selectedId) : null;

  const rawSpec = useMemo(() => buildRawSpec(form), [form]);
  const validation = useMemo(() => validateDemandSpec(rawSpec), [rawSpec]);
  const draftEval = useMemo(
    () =>
      productionSelectors.demandEvaluation(state, {
        demandId: modal?.kind === 'change' ? modal.demandId : undefined,
        customerId: form.customerId,
        productLineId: form.productLineId,
        mode: form.mode,
        date: form.date,
        endDate: form.endDate.trim() || undefined,
        startTime: form.startTime,
        endTime: form.endTime,
        rawSpec,
      }),
    [state, form, rawSpec, modal],
  );
  const sample = useMemo(() => productionSelectors.demandSample(state), [state]);
  const formBlocked = draftEval.errors.length > 0 || !validation.ok;

  const openCreate = (prefill?: Partial<FormState>) => {
    const base = { ...defaults(state), productLineId: filterPL || state.productLines.find((p) => p.status !== '已停产')?.id || '', customerId: filterCustomer || state.customers.find((c) => c.status === '正常')?.id || '', ...prefill };
    setForm(base);
    setModal({ kind: 'create' });
  };
  const openChange = () => {
    if (!selected) return;
    setForm(formFromDemand(state, selected.demand));
    setModal({ kind: 'change', demandId: selected.demand.id });
  };
  const fillSample = () => {
    if (!sample) return;
    setForm({
      ...form,
      customerId: sample.customerId,
      productLineId: sample.productLineId,
      mode: 'guaranteed',
      date: beijingParts(state.clock).dateStr,
      endDate: '',
      startTime: '09:00',
      endTime: '18:00',
      rawType: 'rpm',
      rpm: '1440',
      inputPerReq: '5000',
      outputPerReq: '1000',
      hitRate: '60',
      qualityReq: sample.qualityReq,
    });
  };
  const fillEquivalent = (kind: 'direct' | 'rpm' | 'tpm' | 'concurrency' | 'daily') => {
    const patch: Partial<FormState> = {};
    if (kind === 'direct') Object.assign(patch, { rawType: 'token_per_s', input: '50000', output: '10000' });
    if (kind === 'rpm') Object.assign(patch, { rawType: 'rpm', rpm: '600', inputPerReq: '5000', outputPerReq: '1000' });
    if (kind === 'tpm') Object.assign(patch, { rawType: 'tpm', tpm: '3600000', inputRatio: '5', outputRatio: '1' });
    if (kind === 'concurrency') Object.assign(patch, { rawType: 'concurrency', concurrency: '20', avgDurationSec: '2', inputPerReq: '5000', outputPerReq: '1000' });
    if (kind === 'daily') Object.assign(patch, { rawType: 'daily_tokens', dailyTokens: '864000000', businessSecondsPerDay: '28800', peakFactor: '2', inputRatio: '5', outputRatio: '1' });
    setForm({ ...form, hitRate: '60', ...patch });
  };

  const saveDraft = () => {
    const payload = {
      customerId: form.customerId,
      productLineId: form.productLineId,
      mode: form.mode,
      date: form.date,
      endDate: form.endDate.trim() || undefined,
      startTime: form.startTime,
      endTime: form.endTime,
      rawSpec,
      supplyKey: form.supplyKey.trim() || undefined,
      qualityReq: form.qualityReq.trim() || undefined,
      note: form.note.trim() || undefined,
      draft: true,
    };
    const r = run(() => productionActions.createDemand(payload), (d) => `需求 ${d.id} 已保存为草稿（可稍后补充/修正后再提交评估）`);
    if (r) {
      setModal(null);
      setSelectedId(r.id);
      navigate(withQuery('/production/demands', { demand: r.id }));
    }
  };

  const submitDemand = () => {
    if (formBlocked) return;
    const payload = {
      customerId: form.customerId,
      productLineId: form.productLineId,
      mode: form.mode,
      date: form.date,
      endDate: form.endDate.trim() || undefined,
      startTime: form.startTime,
      endTime: form.endTime,
      rawSpec,
      supplyKey: form.supplyKey.trim() || undefined,
      qualityReq: form.qualityReq.trim() || undefined,
      note: form.note.trim() || undefined,
    };
    if (modal?.kind === 'change' && modal.demandId) {
      const r = run(
        () =>
          productionActions.changeDemand(modal.demandId as string, {
            mode: form.mode,
            date: form.date,
            endDate: form.endDate.trim() || undefined,
            startTime: form.startTime,
            endTime: form.endTime,
            rawSpec,
            supplyKey: form.supplyKey.trim() || undefined,
            qualityReq: form.qualityReq.trim() || undefined,
            note: form.note.trim() || undefined,
            reason: '按变更后净占用复核',
          }),
        (d) => `需求 ${d.id} 已按净占用复核并更新（${d.status}）`,
      );
      if (r) {
        setModal(null);
        setSelectedId(r.id);
      }
      return;
    }
    try {
      const d = productionActions.createDemand(payload);
      setSelectedId(d.id);
      let ev: Demand | null = null;
      try {
        ev = productionActions.evaluateDemand(d.id);
      } catch (e2) {
        setModal(null);
        navigate(withQuery('/production/demands', { demand: d.id }));
        setNotice({ tone: 'err', text: `需求 ${d.id} 已保存为草稿，但评估失败：${e2 instanceof Error ? e2.message : String(e2)}` });
        return;
      }
      setModal(null);
      navigate(withQuery('/production/demands', { demand: d.id }));
      setNotice({
        tone: ev.status === '可确认' ? 'ok' : 'info',
        text:
          ev.status === '可确认'
            ? `需求 ${d.id} 评估通过（可确认）：${ev.evaluation?.note || ''}`
            : ev.status === '待评估'
              ? `共享需求 ${d.id} 已评估：${ev.evaluation?.note || ''}`
              : `需求 ${d.id} 评估为待满足：${ev.evaluation?.note || ''}`,
      });
    } catch (e) {
      setNotice({ tone: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  };

  const doConfirm = () => {
    if (!selected || !ack || !writable) return;
    const r = run(
      () => productionActions.confirmDemand(selected.demand.id),
      (res) => `已确认保障 ${res.id}：${formatVec(res.guaranteed)}，生效日程 ${fmtMonthDayTime(res.startIso)}–${fmtMonthDayTime(res.endIso)}；已预留，网关未启用客户优先调度`,
    );
    if (r) {
      setConfirmOpen(false);
      setAck(false);
    }
  };
  const doCancel = () => {
    if (!selected) return;
    const r = run(() => productionActions.cancelDemand(selected.demand.id, cancelReason.trim() || undefined), (d) => `需求 ${d.id} 已取消：仅释放对应未来时段，不追溯历史`);
    if (r) {
      setCancelOpen(false);
      setCancelReason('');
    }
  };
  const doReevaluate = () => {
    if (!selected) return;
    const r = run(() => productionActions.reevaluateDemand(selected.demand.id), (d) => `复评完成：${d.status}（${d.evaluation?.note || ''}）`);
    if (r) setSelectedId(r.id);
  };

  // 由需求评估入口路径跳转
  const goEntry = (e: { kind: string; path?: string; demandId?: string }) => {
    if (e.kind === 'reevaluate' && e.demandId) {
      const r = run(() => productionActions.reevaluateDemand(e.demandId as string), (d) => `复评完成：${d.status}（${d.evaluation?.note || ''}）`);
      if (r) setSelectedId(r.id);
      return;
    }
    if (e.kind === 'confirm') {
      if (e.demandId) setSelectedId(e.demandId);
      setAck(false);
      setConfirmOpen(true);
      return;
    }
    if (e.path) navigate(e.path);
  };

  return (
    <div className="v4-page" data-testid="page-P13">
      <PageHeader
        title="生产需求"
        subtitle="P13 · 生产管理"
        description="需求录入（五类规格双维折算）、保存草稿、逐窗评估、扩产后回原需求复评、确认保障、变更/取消与保障生效。共享需求不扣减、不锁定；保障不足进入待满足。"
        actions={
          <div className="v4-row">
            <Badge tone="blue">需求 {views.length}</Badge>
            {writable ? (
              <Btn variant="primary" data-testid="p13-create" onClick={() => openCreate()}>
                新建需求
              </Btn>
            ) : (
              <Badge tone="gray">查看者只读</Badge>
            )}
          </div>
        }
      />
      <NoticeBanner notice={notice} onClose={clear} />

      <Panel title="筛选">
        <div className="v4-form-inline">
          <Field label="客户">
            <select className="v4-select" value={filterCustomer} onChange={(e) => setFilterCustomer(e.target.value)} data-testid="p13-filter-customer">
              <option value="">全部客户</option>
              {state.customers.map((c) => (
                <option key={c.id} value={c.id}>{c.code} {c.name}</option>
              ))}
            </select>
          </Field>
          <Field label="产品线">
            <select className="v4-select" value={filterPL} onChange={(e) => setFilterPL(e.target.value)} data-testid="p13-filter-pl">
              <option value="">全部产品线</option>
              {state.productLines.map((p) => (
                <option key={p.id} value={p.id}>{p.code} {p.name}</option>
              ))}
            </select>
          </Field>
          <Field label="模式">
            <select className="v4-select" value={filterMode} onChange={(e) => setFilterMode(e.target.value)}>
              <option value="">全部模式</option>
              <option value="guaranteed">保障</option>
              <option value="shared">共享</option>
            </select>
          </Field>
          <Field label="状态">
            <select className="v4-select" value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)} data-testid="p13-filter-status">
              <option value="">全部状态</option>
              <option value="草稿">草稿</option>
              <option value="待评估">待评估</option>
              <option value="待满足">待满足</option>
              <option value="可确认">可确认</option>
              <option value="已确认">已确认（含生效/未生效）</option>
              <option value="已到期">已到期 / 已失效</option>
              <option value="已取消">已取消</option>
            </select>
          </Field>
          <Field label="关键词">
            <input className="v4-input" style={{ width: 150 }} value={filterKeyword} onChange={(e) => setFilterKeyword(e.target.value)} placeholder="需求ID/客户" />
          </Field>
        </div>
      </Panel>

      <Panel title="需求列表" description="逐窗评估显示最早冲突、最严重缺口与可执行入口；故障风险另行标识，不把原已确认需求改成未确认。" padded={false}>
        {filtered.length === 0 ? (
          <div className="v4-empty-gap">
            <EmptyState
              title="暂无匹配的需求"
              description="可新建需求：选择客户与产品线，录入原始规格（Token/s、RPM、TPM、并发、日均 Token 处理量），系统实时折算并逐窗评估。"
              action={writable ? <Btn variant="primary" onClick={() => openCreate()}>新建需求</Btn> : undefined}
            />
          </div>
        ) : (
          <div className="v4-table-wrap" style={{ border: 0 }}>
            <table className="v4-table" data-testid="p13-table">
              <thead>
                <tr>
                  <th className="th-left">需求编号</th>
                  <th className="th-left">客户 / 产品线</th>
                  <th>模式</th>
                  <th className="th-left">时段（每日）</th>
                  <th className="th-left">原始规格</th>
                  <th>折算（输入 / 输出）</th>
                  <th className="th-left">评估摘要</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((v) => (
                  <tr
                    key={v.demand.id}
                    className={`is-clickable ${selectedId === v.demand.id ? 'is-selected' : ''}`}
                    data-testid={`p13-row-${v.demand.id}`}
                    onClick={() => {
                      setSelectedId(v.demand.id);
                      navigate(withQuery('/production/demands', { demand: v.demand.id }), { replace: true });
                    }}
                  >
                    <td className="td-left">
                      <strong>{v.demand.id}</strong>
                      {v.riskFlag ? <div><RiskBadge label={v.riskFlag} /></div> : null}
                    </td>
                    <td className="td-left">
                      {v.customerCode} {v.customerName}
                      <div className="v4-muted v4-small">{v.productLineCode} {v.productLineName}</div>
                    </td>
                    <td>{v.modeLabel}</td>
                    <td className="td-left">
                      {v.demand.date}
                      <div className="v4-muted v4-small">{v.ext.startTime || v.demand.startTime}–{v.ext.endTime || v.demand.endTime}{v.ext.endDate ? `（至 ${v.ext.endDate}）` : ''}</div>
                    </td>
                    <td className="td-left wrap">
                      {specText(v.demand.rawSpec)}
                      <div className="v4-muted v4-small">{v.ext.basis || v.demand.conversion.formula}</div>
                    </td>
                    <td className="num">
                      <VecInline v={v.demand.evaluated ?? v.demand.requested} />
                      <div className="v4-muted v4-small">Token/s（向上取整）</div>
                    </td>
                    <td className="td-left wrap">
                      {v.statusKey === '已确认' || v.statusKey === '已到期' ? (
                        <span>{v.statusKey === '已到期' ? '保障已到期' : v.riskFlag ? '保障生效中出现保供风险（另标）' : `已确认保障 ${formatVec(v.demand.evaluated ?? v.demand.requested)}`}</span>
                      ) : v.detail ? (
                        <span>
                          {v.detail.earliestConflict ? `最早冲突 ${fmtMonthDayTime(v.detail.earliestConflict)}；` : ''}
                          {v.detail.worstGap.in + v.detail.worstGap.out > 0 ? `最严重缺口 ${formatVec(v.detail.worstGap)}` : '全部窗口满足'}
                          <div className="v4-muted v4-small">{v.detail.reason}</div>
                        </span>
                      ) : v.statusKey === '草稿' ? (
                        <span className="v4-muted">{v.validation.ok ? '草稿（可折算，未提交评估）' : `草稿（参数未完成：${v.validation.errors[0] || ''}）`}</span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      <StatusBadge status={v.statusKey} label={v.displayStatus} tone={v.statusTone} />
                    </td>
                    <td>
                      <div className="cell-actions">
                        <Btn size="sm" data-testid={`p13-detail-${v.demand.id}`} onClick={(e) => { e.stopPropagation(); setSelectedId(v.demand.id); }}>
                          详情
                        </Btn>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      {selected ? (
        <div className="v4-detail-panel" data-testid="p13-detail">
          <div className="v4-detail-head">
            <div>
              <div className="v4-detail-title">
                需求 {selected.demand.id}{' '}
                <StatusBadge status={selected.statusKey} label={selected.displayStatus} tone={selected.statusTone} />
                <Badge tone={selected.demand.mode === 'guaranteed' ? 'blue' : 'gray'}>{selected.modeLabel}</Badge>
                {selected.riskFlag ? <RiskBadge label={selected.riskFlag} /> : null}
              </div>
              <div className="v4-muted v4-small">
                客户 {selected.customerCode} {selected.customerName} · 产品线 {selected.productLineCode} {selected.productLineName} · 创建 {fmtClock(selected.demand.createdAt)} · 更新 {fmtClock(selected.demand.updatedAt)}
              </div>
            </div>
            <div className="v4-row">
              {writable ? (
                <>
                  {selected.canReevaluate ? (
                    <Btn data-testid="p13-reevaluate" onClick={doReevaluate}>
                      复评
                    </Btn>
                  ) : null}
                  {selected.canConfirm ? (
                    <Btn variant="primary" data-testid="p13-confirm" onClick={() => { setAck(false); setConfirmOpen(true); }}>
                      确认保障
                    </Btn>
                  ) : null}
                  {selected.canChange ? (
                    <Btn data-testid="p13-change" onClick={openChange}>
                      变更
                    </Btn>
                  ) : null}
                  {selected.canCancel ? (
                    <Btn variant="danger" data-testid="p13-cancel" onClick={() => { setCancelReason(''); setCancelOpen(true); }}>
                      取消需求
                    </Btn>
                  ) : null}
                </>
              ) : (
                <Badge tone="gray">查看者只读</Badge>
              )}
              <Btn onClick={() => navigate(withQuery('/production/ledger', { productLine: selected.demand.productLineId, from: selected.windows[0]?.startIso, to: selected.windows[selected.windows.length - 1]?.endIso }))}>
                查看台账
              </Btn>
            </div>
          </div>

          {selected.riskFlag ? (
            <div className="v4-warn-box" data-testid="p13-risk-flag" style={{ marginBottom: 8 }}>
              <strong>故障/实时风险另行标识：</strong>
              {selected.riskNote}（原需求仍为已确认，不会自动改为未确认；由故障恢复复验或显式变更/释放处理）
            </div>
          ) : null}

          <KVGrid cols={4}>
            <KV label="原始规格">
              {specText(selected.demand.rawSpec)}
              <div className="v4-muted v4-small">规则版本 {selected.demand.conversion.ruleVersion || 'v4-01'}</div>
            </KV>
            <KV label="折算依据（Token/s，中间保留精度）">
              {selected.ext.basis || selected.demand.conversion.formula}
              <div className="v4-muted v4-small">{selected.ext.assumptions?.slice(0, 2).join('；')}</div>
            </KV>
            <KV label="申请量（逐维向上取整）">
              <VecInline v={selected.demand.evaluated ?? selected.demand.requested} /> Token/s
              {selected.validation.hit != null ? (
                <div className="v4-muted v4-small">
                  命中率 {selected.validation.hitRate}%：命中 {formatInt(selected.validation.hit)} / 未命中 {formatInt(selected.validation.miss)}
                </div>
              ) : null}
            </KV>
            <KV label="生效窗口（左闭右开）">
              {selected.windows.map((w) => `[${fmtMonthDayTime(w.startIso)}, ${fmtMonthDayTime(w.endIso)})`).join('；')}
              {selected.effectiveSchedule ? <div className="v4-small">已确认日程：{selected.effectiveSchedule}</div> : null}
            </KV>
            <KV label="质量要求">{selected.demand.qualityReq || '—'}</KV>
            <KV label="物理供给标识（去重）">{selected.ext.supplyKey || '—'}</KV>
            <KV label="保障生效日程 / 已满足">
              {selected.demand.status === '已确认'
                ? `已满足：${formatVec(selected.demand.evaluated ?? selected.demand.requested)}；日程 ${selected.effectiveSchedule}（当前 ${selected.statusKey === '已到期' ? '已到期' : '已确认'}）`
                : selected.demand.mode === 'shared'
                  ? '共享需求不锁定、不生成保障'
                  : '尚未确认保障'}
            </KV>
            <KV label="保障记录">
              {selected.reservations.length === 0 ? '—' : selected.reservations.map((r) => `${r.id}（${r.derivedStatus}）`).join('、')}
            </KV>
            <KV label="备注 / 取消原因">
              {selected.demand.note || '—'}
              {selected.ext.cancelReason ? <div className="v4-small v4-err-text">取消：{selected.ext.cancelReason}（{selected.ext.cancelledAt ? fmtMonthDayTime(selected.ext.cancelledAt) : '—'}）</div> : null}
            </KV>
          </KVGrid>

          <BoundaryNotice compact />

          {selected.demand.status === '已确认' ? (
            <div className="v4-ok-box" data-testid="p13-confirmed-box" style={{ marginBottom: 8 }}>
              <strong>已满足并确认保障：</strong>
              {selected.demand.evaluation?.note || `已确认保障 ${formatVec(selected.demand.evaluated ?? selected.demand.requested)}`}
              <div>
                保障记录：
                {selected.reservations.map((r) => (
                  <span key={r.id} style={{ marginRight: 10 }}>
                    {r.id} · [{fmtMonthDayTime(r.startIso)}, {fmtMonthDayTime(r.endIso)}) · <VecInline v={r.guaranteed} /> · {r.derivedStatus}
                    {r.releaseReason ? `（${r.releaseReason}）` : ''}
                  </span>
                ))}
              </div>
              <div>已预留，网关未启用客户优先调度；基础网关不执行客户级抢占、优先调度或严格吞吐兜底（已预留不等于运行时保供）。</div>
            </div>
          ) : null}

          {selected.detail && selected.demand.mode === 'guaranteed' && selected.demand.status !== '已确认' ? (
            <div className="v4-stack" data-testid="p13-eval">
              <div className={`${selected.detail.resolved ? 'v4-ok-box' : 'v4-warn-box'}`}>
                <div>
                  <strong>{selected.detail.resolved ? '评估满足' : '评估不满足'}：</strong>
                  {selected.detail.reason}
                </div>
                {selected.detail.earliestConflict ? <div>最早冲突：{fmtMonthDayTime(selected.detail.earliestConflict)}</div> : null}
                {selected.detail.worstGap.in + selected.detail.worstGap.out > 0 ? (
                  <div>
                    最严重缺口：<VecInline v={selected.detail.worstGap} /> Token/s
                    {selected.detail.worstWindow ? `（${fmtMonthDayTime(selected.detail.worstWindow.startIso)}–${fmtMonthDayTime(selected.detail.worstWindow.endIso)}）` : ''}
                  </div>
                ) : null}
              </div>
              {selected.detail.entries.length > 0 ? (
                <div className="v4-quicklinks" data-testid="p13-entries">
                  <span className="v4-muted v4-small">可执行入口：</span>
                  {selected.detail.entries.map((e, i) => (
                    <button key={i} type="button" className="v4-linkbtn" data-testid={`p13-entry-${e.kind}`} onClick={() => goEntry(e)}>
                      {e.label}
                    </button>
                  ))}
                </div>
              ) : null}
              {selected.detail.windows.length > 0 ? (
                <div className="v4-table-wrap">
                  <table className="v4-table">
                    <thead>
                      <tr>
                        <th className="th-left">评估窗口（左闭右开）</th>
                        <th>有效产能 E</th>
                        <th>已保障 G</th>
                        <th>剩余 E−G</th>
                        <th>申请（输入/输出）</th>
                        <th>缺口</th>
                        <th>联合可行点</th>
                        <th className="th-left">说明</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selected.detail.windows.map((w, i) => (
                        <tr key={i}>
                          <td className="td-left">[{fmtMonthDayTime(w.startIso)}, {fmtMonthDayTime(w.endIso)})</td>
                          <td className="num"><VecInline v={w.effective} /></td>
                          <td className="num"><VecInline v={w.guaranteed} /></td>
                          <td className="num"><VecInline v={w.remaining} /></td>
                          <td className="num"><VecInline v={w.requested} /></td>
                          <td className="num"><VecInline v={w.gap} /></td>
                          <td>{w.jointOk ? <Badge tone="green">可行</Badge> : <Badge tone="red">不可行</Badge>}</td>
                          <td className="td-left wrap">{w.note || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          ) : null}

          {selected.demand.mode === 'shared' && selected.detail ? (
            <div className="v4-subtle-box" data-testid="p13-shared-box" style={{ marginBottom: 8 }}>
              <strong>共享需求（仅参考）：</strong>
              {selected.detail.reason}
            </div>
          ) : null}

          {selected.changeHistory.length > 0 ? (
            <div className="v4-subtle-box" style={{ marginBottom: 8 }}>
              <strong>变更历史：</strong>
              {selected.changeHistory.map((c, i) => (
                <div key={i}>
                  {fmtMonthDayTime(c.at)}：{c.before} → {c.after}
                  {c.reason ? `（${c.reason}）` : ''}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 创建 / 变更表单 */}
      <Modal
        open={!!modal}
        title={modal?.kind === 'change' ? `变更需求 ${modal.demandId || ''}` : '新建生产需求'}
        width={880}
        onClose={() => setModal(null)}
        testId="p13-form-modal"
        footer={
          <div className="v4-row" style={{ width: '100%', justifyContent: 'space-between' }}>
            <div className="v4-row">
              {modal?.kind === 'create' && sample ? (
                <Btn data-testid="p13-fill-sample" onClick={fillSample}>
                  填入 06 ops 样例（C02，09:00–18:00，1,440 RPM，5,000/1,000）
                </Btn>
              ) : null}
              {modal?.kind === 'change' ? <span className="v4-muted v4-small">变更按替换后净占用复核；失败保留旧保障</span> : null}
            </div>
            <div className="v4-row">
              <Btn onClick={() => setModal(null)}>取消</Btn>
              {modal?.kind === 'create' ? (
                <Btn data-testid="p13-save-draft" disabled={!form.customerId || !form.productLineId} onClick={saveDraft}>
                  保存草稿
                </Btn>
              ) : null}
              <Btn variant="primary" data-testid="p13-submit" disabled={formBlocked || !writable} onClick={submitDemand}>
                {modal?.kind === 'change' ? '按净占用复核并保存' : form.mode === 'shared' ? '提交并评估（共享参考）' : '提交并评估'}
              </Btn>
            </div>
          </div>
        }
      >
        <div className="v4-form-grid cols-3">
          <Field label="客户" required>
            <select className="v4-select" value={form.customerId} disabled={modal?.kind === 'change'} onChange={(e) => setForm({ ...form, customerId: e.target.value })} data-testid="p13-form-customer">
              <option value="">请选择客户（仅正常状态）</option>
              {state.customers.map((c) => (
                <option key={c.id} value={c.id} disabled={c.status !== '正常'}>{c.code} {c.name}{c.status !== '正常' ? '（停用）' : ''}</option>
              ))}
            </select>
          </Field>
          <Field label="产品线" required>
            <select className="v4-select" value={form.productLineId} disabled={modal?.kind === 'change'} onChange={(e) => setForm({ ...form, productLineId: e.target.value })} data-testid="p13-form-pl">
              <option value="">请选择产品线</option>
              {state.productLines.map((p) => (
                <option key={p.id} value={p.id}>{p.code} {p.name}（{p.status}）</option>
              ))}
            </select>
          </Field>
          <Field label="模式" hint="共享不扣减、不锁定；保障按时段预留">
            <select className="v4-select" value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value as 'guaranteed' | 'shared' })} data-testid="p13-form-mode">
              <option value="guaranteed">保障（按时段预留）</option>
              <option value="shared">共享（仅流量参考）</option>
            </select>
          </Field>
          <Field label="日期" required>
            <input className="v4-input" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} data-testid="p13-form-date" />
          </Field>
          <Field label="多日结束日期（可选）" hint="每日重复同一时段；跨午夜自动拆段">
            <input className="v4-input" type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} data-testid="p13-form-enddate" />
          </Field>
          <Field label="每日时段（左闭右开）" hint="结束 24:00 表示当日结束；结束早于开始视为跨午夜次日">
            <div className="v4-form-inline">
              <input className="v4-input" style={{ width: 92 }} value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} placeholder="09:00" data-testid="p13-form-start" />
              <span className="v4-muted">—</span>
              <input className="v4-input" style={{ width: 92 }} value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} placeholder="18:00" data-testid="p13-form-end" />
            </div>
          </Field>
        </div>

        <div style={{ marginTop: 10 }}>
          <div className="v4-between">
            <h3 className="v4-h3">原始规格与负载参数（五种录入方式）</h3>
            <div className="v4-chip-row">
              <span className="v4-muted v4-small">等价样例：</span>
              <button type="button" className="v4-linkbtn" onClick={() => fillEquivalent('direct')}>Token/s</button>
              <button type="button" className="v4-linkbtn" onClick={() => fillEquivalent('rpm')}>600 RPM</button>
              <button type="button" className="v4-linkbtn" onClick={() => fillEquivalent('tpm')}>TPM 3.6M</button>
              <button type="button" className="v4-linkbtn" onClick={() => fillEquivalent('concurrency')}>并发 20×2s</button>
              <button type="button" className="v4-linkbtn" onClick={() => fillEquivalent('daily')}>日总量 864M</button>
            </div>
          </div>
          <div className="v4-form-grid cols-3" style={{ marginTop: 6 }}>
            <Field label="录入方式">
              <select className="v4-select" value={form.rawType} onChange={(e) => setForm({ ...form, rawType: e.target.value as RawType })} data-testid="p13-form-rawtype">
                {RAW_TYPES.map((t) => (
                  <option key={t.key} value={t.key}>{t.label}</option>
                ))}
              </select>
            </Field>
            {form.rawType === 'token_per_s' ? (
              <>
                <Field label="输入 Token/s" required>
                  <input className="v4-input" value={form.input} onChange={(e) => setForm({ ...form, input: e.target.value })} data-testid="p13-form-input" />
                </Field>
                <Field label="输出 Token/s" required>
                  <input className="v4-input" value={form.output} onChange={(e) => setForm({ ...form, output: e.target.value })} data-testid="p13-form-output" />
                </Field>
              </>
            ) : null}
            {form.rawType === 'rpm' ? (
              <>
                <Field label="RPM（每分钟请求数）" required>
                  <input className="v4-input" value={form.rpm} onChange={(e) => setForm({ ...form, rpm: e.target.value })} data-testid="p13-form-rpm" />
                </Field>
                <Field label="平均输入长度 I（Token/请求）" required>
                  <input className="v4-input" value={form.inputPerReq} onChange={(e) => setForm({ ...form, inputPerReq: e.target.value })} data-testid="p13-form-inlen" />
                </Field>
                <Field label="平均输出长度 O（Token/请求）" required>
                  <input className="v4-input" value={form.outputPerReq} onChange={(e) => setForm({ ...form, outputPerReq: e.target.value })} data-testid="p13-form-outlen" />
                </Field>
              </>
            ) : null}
            {form.rawType === 'tpm' ? (
              <>
                <Field label="总 TPM（每分钟 Token）" required>
                  <input className="v4-input" value={form.tpm} onChange={(e) => setForm({ ...form, tpm: e.target.value })} data-testid="p13-form-tpm" />
                </Field>
                <Field label="输入比例" required hint="与输出比例之和须为正">
                  <input className="v4-input" value={form.inputRatio} onChange={(e) => setForm({ ...form, inputRatio: e.target.value })} data-testid="p13-form-iratio" />
                </Field>
                <Field label="输出比例" required>
                  <input className="v4-input" value={form.outputRatio} onChange={(e) => setForm({ ...form, outputRatio: e.target.value })} data-testid="p13-form-oratio" />
                </Field>
              </>
            ) : null}
            {form.rawType === 'concurrency' ? (
              <>
                <Field label="稳态并发请求数" required>
                  <input className="v4-input" value={form.concurrency} onChange={(e) => setForm({ ...form, concurrency: e.target.value })} data-testid="p13-form-concurrency" />
                </Field>
                <Field label="平均请求持续秒数" required hint="必须为正">
                  <input className="v4-input" value={form.avgDurationSec} onChange={(e) => setForm({ ...form, avgDurationSec: e.target.value })} data-testid="p13-form-duration" />
                </Field>
                <Field label="平均输入 I" required>
                  <input className="v4-input" value={form.inputPerReq} onChange={(e) => setForm({ ...form, inputPerReq: e.target.value })} data-testid="p13-form-inlen" />
                </Field>
                <Field label="平均输出 O" required>
                  <input className="v4-input" value={form.outputPerReq} onChange={(e) => setForm({ ...form, outputPerReq: e.target.value })} data-testid="p13-form-outlen" />
                </Field>
              </>
            ) : null}
            {form.rawType === 'daily_tokens' ? (
              <>
                <Field label="日均 Token 处理量" required>
                  <input className="v4-input" value={form.dailyTokens} onChange={(e) => setForm({ ...form, dailyTokens: e.target.value })} data-testid="p13-form-daily" />
                </Field>
                <Field label="每日业务秒数" required hint="8h = 28,800；必须为正">
                  <input className="v4-input" value={form.businessSecondsPerDay} onChange={(e) => setForm({ ...form, businessSecondsPerDay: e.target.value })} data-testid="p13-form-bizsec" />
                </Field>
                <Field label="峰值系数" required hint="不小于 1">
                  <input className="v4-input" value={form.peakFactor} onChange={(e) => setForm({ ...form, peakFactor: e.target.value })} data-testid="p13-form-peak" />
                </Field>
                <Field label="输入比例" required>
                  <input className="v4-input" value={form.inputRatio} onChange={(e) => setForm({ ...form, inputRatio: e.target.value })} data-testid="p13-form-iratio" />
                </Field>
                <Field label="输出比例" required>
                  <input className="v4-input" value={form.outputRatio} onChange={(e) => setForm({ ...form, outputRatio: e.target.value })} data-testid="p13-form-oratio" />
                </Field>
              </>
            ) : null}
            <Field label="命中率 %（可选，0–100）" hint="命中是输入子集；保障输入仍按输入总量">
              <input className="v4-input" value={form.hitRate} onChange={(e) => setForm({ ...form, hitRate: e.target.value })} data-testid="p13-form-hitrate" />
            </Field>
            <Field label="物理供给标识（可选，用于端点去重）" hint="重复端点不可叠加新增保障产能">
              <input className="v4-input" value={form.supplyKey} onChange={(e) => setForm({ ...form, supplyKey: e.target.value })} placeholder="如 ENDPOINT-A" data-testid="p13-form-supplykey" />
            </Field>
            <Field label="质量要求" className="span-2">
              <input className="v4-input" value={form.qualityReq} onChange={(e) => setForm({ ...form, qualityReq: e.target.value })} />
            </Field>
            <Field label="备注">
              <input className="v4-input" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="可选" />
            </Field>
          </div>
        </div>

        <div className="v4-detail-panel" data-testid="p13-form-preview">
          <div className="v4-detail-title" style={{ fontSize: 13.5, marginBottom: 6 }}>折算与逐窗评估（实时）</div>
          {draftEval.errors.length > 0 ? (
            <div className="v4-notice v4-notice-err" style={{ margin: '4px 0' }} data-testid="p13-form-errors">
              <div>
                <strong>不能确认（参数非法/缺失）：</strong>
                <ErrorList errors={draftEval.errors} />
              </div>
            </div>
          ) : null}
          <KVGrid cols={3}>
            <KV label="双维折算结果（输入 / 输出）">
              {validation.ok ? (
                <>
                  <VecInline v={{ in: Math.ceil(validation.vec.in - 1e-9), out: Math.ceil(validation.vec.out - 1e-9) }} /> Token/s
                  <div className="v4-muted v4-small">换算中间保留精度，预留需求逐维向上取整</div>
                </>
              ) : (
                <Muted>参数不合法，无法折算</Muted>
              )}
            </KV>
            <KV label="折算公式 / 依据">{validation.basis || '—'}</KV>
            <KV label="负载假设与命中">
              {validation.assumptions.length > 0 ? validation.assumptions.map((a, i) => <div key={i} className="v4-small">{a}</div>) : '—'}
            </KV>
          </KVGrid>
          {draftEval.detail ? (
            <>
              <div className={`${draftEval.detail.resolved ? 'v4-ok-box' : 'v4-warn-box'}`} data-testid="p13-form-eval">
                <div>
                  <strong>{form.mode === 'shared' ? '共享参考' : draftEval.detail.resolved ? '评估满足（可确认）' : '评估不满足（待满足）'}：</strong>
                  {draftEval.detail.reason}
                </div>
                {draftEval.detail.earliestConflict ? <div>最早冲突：{fmtMonthDayTime(draftEval.detail.earliestConflict)}</div> : null}
                {draftEval.detail.worstGap.in + draftEval.detail.worstGap.out > 0 ? (
                  <div>
                    最严重缺口：<VecInline v={draftEval.detail.worstGap} />
                    {draftEval.detail.worstWindow ? `（${fmtMonthDayTime(draftEval.detail.worstWindow.startIso)}–${fmtMonthDayTime(draftEval.detail.worstWindow.endIso)}）` : ''}
                  </div>
                ) : null}
              </div>
              {draftEval.detail.entries.length > 0 ? (
                <div className="v4-quicklinks" style={{ marginTop: 6 }}>
                  <span className="v4-muted v4-small">可执行入口：</span>
                  {draftEval.detail.entries.map((e, i) => (
                    <span key={i} className="v4-small">{e.label}</span>
                  ))}
                </div>
              ) : null}
              {draftEval.detail.windows.length > 0 ? (
                <div className="v4-table-wrap" style={{ marginTop: 6 }}>
                  <table className="v4-table">
                    <thead>
                      <tr>
                        <th className="th-left">窗口</th>
                        <th>有效 E</th>
                        <th>已保障 G</th>
                        <th>剩余</th>
                        <th>缺口</th>
                        <th>联合可行</th>
                      </tr>
                    </thead>
                    <tbody>
                      {draftEval.detail.windows.slice(0, 8).map((w, i) => (
                        <tr key={i}>
                          <td className="td-left">[{fmtMonthDayTime(w.startIso)}, {fmtMonthDayTime(w.endIso)})</td>
                          <td className="num"><VecInline v={w.effective} /></td>
                          <td className="num"><VecInline v={w.guaranteed} /></td>
                          <td className="num"><VecInline v={w.remaining} /></td>
                          <td className="num"><VecInline v={w.gap} /></td>
                          <td>{w.jointOk ? '可行' : '不可行'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </>
          ) : (
            <div className="v4-subtle-box">填写合法参数后显示逐窗评估（有效产能、已保障、剩余、新增需求缺口、联合可行点、共享预算）。</div>
          )}
        </div>
      </Modal>

      {/* 确认保障 */}
      <Modal
        open={confirmOpen}
        title={`确认保障 · 需求 ${selected?.demand.id || ''}`}
        width={620}
        onClose={() => setConfirmOpen(false)}
        testId="p13-confirm-modal"
        footer={
          <div className="v4-row">
            <Btn onClick={() => setConfirmOpen(false)}>取消</Btn>
            <Btn variant="primary" data-testid="p13-confirm-submit" disabled={!ack || !writable} onClick={doConfirm}>
              确认保障（已预留）
            </Btn>
          </div>
        }
      >
        {selected ? (
          <>
            <KVGrid cols={2}>
              <KV label="客户 / 产品线">{selected.customerCode} {selected.customerName} · {selected.productLineCode}</KV>
              <KV label="保障量（输入 / 输出）"><VecInline v={selected.demand.evaluated ?? selected.demand.requested} /> Token/s</KV>
              <KV label="保障生效日程（已满足）">{selected.windows.map((w) => `[${fmtMonthDayTime(w.startIso)}, ${fmtMonthDayTime(w.endIso)})`).join('；')}</KV>
              <KV label="供给依据">复评满足：全部生效窗口有效产能扣除已保障后充足，联合可行点校验通过</KV>
            </KVGrid>
            <BoundaryNotice />
            <label className="v4-check" style={{ marginTop: 8 }}>
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} data-testid="p13-confirm-ack" />
              我已知晓：已预留，网关未启用客户优先调度；基础网关不执行客户级抢占、优先调度或严格吞吐兜底（已预留不等于运行时保供）。
            </label>
            <div className="v4-subtle-box" style={{ marginTop: 8 }}>
              确认将按替换/新增净占用逐窗复核并生成保障记录；失败不部分开通；重复确认不重复预留；到期/取消只释放未来时段，不追溯历史。
            </div>
          </>
        ) : null}
      </Modal>

      {/* 取消需求 */}
      <Modal
        open={cancelOpen}
        title={`取消需求 ${selected?.demand.id || ''}`}
        width={520}
        onClose={() => setCancelOpen(false)}
        testId="p13-cancel-modal"
        footer={
          <div className="v4-row">
            <Btn onClick={() => setCancelOpen(false)}>取消</Btn>
            <Btn variant="danger" data-testid="p13-cancel-confirm" onClick={doCancel}>
              确认取消（仅释放未来时段）
            </Btn>
          </div>
        }
      >
        <div className="v4-warn-box" style={{ marginBottom: 10 }}>
          取消只释放对应未来时段，不追溯修改历史：未开始的保障取消未来段；已开始的保障截断到当前时刻，历史时段保留可查。失效/取消记录保留。
        </div>
        <Field label="取消原因">
          <input className="v4-input" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="如：客户需求撤回" data-testid="p13-cancel-reason" />
        </Field>
      </Modal>
    </div>
  );
}

function specText(r: DemandRawSpec | null | undefined): string {
  if (!r) return '—';
  switch (r.type) {
    case 'token_per_s':
      return `Token/s ${formatInt(r.input)} / ${formatInt(r.output)}`;
    case 'rpm':
      return `${formatInt(r.rpm)} RPM × (${formatInt(r.inputPerReq)}, ${formatInt(r.outputPerReq)})`;
    case 'tpm':
      return `${formatInt(r.tpm)} TPM 比例 ${r.inputRatio ?? 1}:${r.outputRatio ?? 1}`;
    case 'concurrency':
      return `并发 ${formatInt(r.concurrency)} ÷ ${r.avgDurationSec ?? 0}s × (${formatInt(r.inputPerReq)}, ${formatInt(r.outputPerReq)})`;
    case 'daily_tokens':
      return `日总量 ${formatInt(r.dailyTokens)} ÷ ${formatInt(r.businessSecondsPerDay)}s × 峰值 ${r.peakFactor ?? 1}，比例 ${r.inputRatio ?? 1}:${r.outputRatio ?? 1}`;
    default:
      return '—';
  }
}

void DEMAND_SAMPLE_C02;
void demandWindowList;
void strategyLabel;
void Metric;